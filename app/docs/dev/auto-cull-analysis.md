# Auto Cull analysis on the shared queue

A cull measures every photo in its scope (a sharpness and exposure reading,
a layout, a capture time and, for Very accurate, a CLIP embedding) before it
groups and decides. That work runs as jobs on the same queue as Smart
search's background analysis ([analysis_queue.rs](../../src-tauri/src/analysis_queue.rs)),
so the two share workers, the pause switch and their courtesy to the user.
The driver is [cull_queue.rs](../../src-tauri/src/cull_queue.rs); the work
for one photo is `gather` in [cull_cmds.rs](../../src-tauri/src/cull_cmds.rs).

The [model decision tree](diagrams/auto-cull.svg) ([editable Excalidraw scene](diagrams/auto-cull.excalidraw))
shows which settings ask for each model and what happens when it is unavailable.
The setup panel checks model availability when it opens, when Preferences
closes, and when a model operation from Preferences completes. While a model-dependent choice is unavailable, the panel shows Whole
photo or Off and disables the corresponding options while retaining the
saved choice. The run still checks availability to handle changes after
setup.
The Quick cull preset uses the standard Run Auto Cull action. `runSettings`
uses Layout matching with whole-photo sharpness and closed-eye detection off.

## How a run submits work

- One job per photo, submitted with `submit` (background priority), keyed
  `cull:<run>:<index>`. At most 16 (`WINDOW`) are queued or running at once;
  each finished job lets the driver submit the next.
- The queue's own worker count (the thumbnail thread setting, at most 8) is
  the concurrency limit, shared with Smart search. Only a running job holds
  pixels (one decoded preview, up to 1024 px, and one 224 px CLIP tensor), so
  memory is bounded by the worker count, not by the scope.
- Photos finish in any order. The driver collects every outcome and returns
  them in the scope's order; the plan is computed only when all have
  finished, so it does not depend on timing.

## Priority and giving way

- A cull is background work. Find's queries (foreground jobs) run before it,
  and the queue's pause stops it (below).
- It shares the queue first come, first served with Smart search. A cull
  gets the share its 16 jobs earn against whatever Smart search has queued
  (one scan's rows at a time), and Smart search keeps running between a
  cull's jobs: neither starves the other. With nothing else queued the cull
  uses every worker.
- Before each photo a job waits while the user is at work (opening or
  rendering a photo, reading a folder: `Tagged::mark_active`), until
  `quiet_for` is 300 ms or 2 s have passed (`give_way`), the same terms as
  the engine's own background yield. After 2 s the photo goes ahead, so
  browsing slows a cull but cannot hold it.
- The cull no longer marks the user active itself (it did, when it read a
  preview), so its own work does not hold back its jobs or Smart search on a
  share. Previews of local photos are requested as `background`, which the
  engine ranks after the user's work and yields to renders; a photo on a
  network drive is read as before, as the user asked for it.

## Pause, cancel, reset

- When the queue is paused (the analysis switch in Find, Preferences >
  Performance) and no photo finishes within a poll (200 ms), the driver
  reports `waiting`; the page shows "waiting for analysis to resume" and the
  count does not move. Resuming continues the run. Nothing is lost.
- Stop, a new run or closing the review sets the run's cancel flag. The
  driver returns at once; jobs still queued find the flag when they start
  and do nothing, a running one stops at its next step. The queue cannot
  remove single jobs (only `cancel()`, which would also drop Smart search's),
  so up to 16 no-op jobs can sit in the queue until it is next unpaused.
- If the queue itself is cancelled under a run (clearing the search cache),
  `Job::cancelled()` turns true, the jobs end without publishing and the
  run fails with a message to run it again.
- If the queue stays full or stopped for 30 s with nothing of the run in
  flight, the run fails with a message instead of waiting for good.

## Progress and failures

`cull-run-progress` keeps its shape `{ job, stage, done, total, file }`.
`stage` is `analyzing` as before, `waiting` while paused, `grouping`
after, and `eyes` during the optional Closed eyes pass. A photo that fails (missing file, no preview) is listed in the
session's failures with its reason, as before, and the run goes on; a job
that panics is a failure of that photo, never a hang. The cull's own cache
(measurements and embeddings per file) stays.

## Cached analysis previews

When a missing measurement or embedding needs pixels, Auto Cull checks the
shared thumbnail disk cache for a source-confirmed 1024 px embedded RAW
frame or an original analysis JPEG. Their keys include the file and sidecar
stamps, version and preview recipe. The thumbnail command can seed the
embedded entry from an exact-size source preview before Auto Cull runs. On a
miss, Auto Cull tries the embedded camera JPEG and then an original analysis
render, saving compatible results under the existing thumbnail quota.
Concurrent producers publish complete entries with a first-writer-wins rename.
No queue, lock order or cancellation changes are needed.

The synced Accelerator grid thumbnails are smaller than the analysis input.
Larger Accelerator variants currently lack locally verifiable source stamps
and recipe identity, so Auto Cull leaves these on its existing fallback path.

## CLIP embeddings from Smart search

The UI stores an unset tier as `null` in `CullDefaults`. Both the displayed
tier and `runSettings` resolve it with `effectiveTier` in `cullModel.ts`.
An unset tier resolves to Clip when the pack is ready and Layout otherwise.
Existing saved tiers keep their meaning, and Reset restores the automatic
default. The planner receives a concrete tier.

Smart search stores an embedding per photo in the search cache (`analyses`),
from the same 1024 px preview and the same model. A Very accurate run asks
for a stored vector first, then the cull's own cache, and only then computes
one ([catalog_index.rs](../../src-tauri/src/catalog_index.rs) `reusable_embedding`):

- the file must still be the one the vector was made from (its stored
  fingerprint is the file's stamp now), with the pinned model revision and
  `ANALYSIS_VERSION`, and the vector must pass the same checks as a search
  (512 values, finite, unit length);
- an `original` analysis (the picture without edits) is used for any copy;
- an `edited` analysis stands for the original only when the copy is
  unedited by darktable's own test (no sidecar, or a sidecar whose history
  hash equals its basic hash, and no `.dtdata`) and is a plain JPEG or PNG.
  A RAW's edited preview includes the scene-referred defaults darktable
  applies on import, which the cull's unedited preview does not, so a RAW is
  read only from an `original` analysis. A copy with real edits, and each
  virtual copy by its own key, is never read from another copy's vector.

The other way round: a vector the cull has to compute is also stored in the
search cache (`share_embedding` in cull_cmds.rs), so Smart search does not
embed the photo again. This is done only for an unedited plain JPEG or PNG
that Smart search already knows, because Smart search keeps the `edited`
picture and that is the same picture for such a copy. A RAW, an edited copy
or an unknown photo is left to Smart search's own pass.

On this machine's search cache, with 40 photos embedded through the cull's own
path, the cosine between the two vectors had a median of 1.0 and a minimum of
0.994, so the strictness cut-offs of the Very accurate tier hold with a
reused vector.


## Diagnosing a slow run

Record the build, photo scope, file types, shoot type, effective look-alike
tier, Subject focus mode, Closed eyes mode, and installed model packs.
Note the elapsed time for Measuring, Grouping and Checking eyes separately.
Leave the analysis queue enabled and keep other activity, including Smart
search work, comparable. Measuring includes queue waits, preview and metadata
work, Subject focus, and any missing CLIP embeddings. Grouping starts after
those jobs finish.

Use the same scope and settings for each comparison, changing one control:

| Comparison | Work isolated |
| --- | --- |
| Accurate, Whole photo, eyes off. Compare first run and unchanged repeat. | Preview and measurement cache effects. A slow Measuring stage here calls for checking queue and preview work. A RAW may fall back to an engine-rendered preview. |
| Accurate, eyes off. Compare Whole photo with Check every photo. | Subject focus on photos without a saved subject reading. YuNet tries first when installed. BiRefNet runs on the CPU when no face can provide the reading and Select Subject is installed. |
| Whole photo, eyes off. Compare Accurate with Very accurate. | CLIP embedding lookup and inference during Measuring, plus CLIP scoring during Grouping. Cached vectors can make the Measuring difference small. |
| Same focus and tier. Compare Closed eyes off with it enabled in General or Portrait. | The eye pass after grouping, including preview loads, YuNet, OCEC and any replacement candidates. |

Do cache-cold comparisons with matching separate cache state. A prior run
can seed base measurements, subject readings or embeddings. CLIP can also
reuse Smart search embeddings, so clearing Auto Cull's cache alone does not
make a CLIP run cold. Compare a pre-change and post-change build on the same
machine, photos and settings to distinguish a default change from a slowdown
under equivalent settings.

If the stage timings and option comparisons leave Measuring unexplained,
instrument queue wait separately from per-photo work in `cull_queue.rs`
and `cull_cmds.rs`. Count cache hits, embedded-preview versus render fallback,
and model attempts. Time preview loading, metadata and feature extraction,
YuNet, BiRefNet and CLIP separately, plus the grouping and eye-pass wall
times. Engine-call elapsed time can include waiting for a worker. Per-photo
times overlap across workers, so compare their distributions alongside
whole-stage wall time.
