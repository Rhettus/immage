# Auto Cull analysis on the shared queue

A cull measures every photo in its scope (a sharpness and exposure reading,
a layout, a capture time and, for Very accurate, a CLIP embedding) before it
groups and decides. That work runs as jobs on the same queue as Smart
search's background analysis ([analysis_queue.rs](../../src-tauri/src/analysis_queue.rs)),
so the two share workers, the pause switch and their courtesy to the user.
The driver is [cull_queue.rs](../../src-tauri/src/cull_queue.rs); the work
for one photo is `gather` in [cull_cmds.rs](../../src-tauri/src/cull_cmds.rs).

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
after. A photo that fails (missing file, no preview) is listed in the
session's failures with its reason, as before, and the run goes on; a job
that panics is a failure of that photo, never a hang. The cull's own cache
(measurements and embeddings per file) stays.

## CLIP embeddings from Smart search

Smart search stores an embedding per photo in the search cache (`analyses`),
from the same 1024 px preview and the same model. A Very accurate run asks
for a stored vector first, then the cull's own cache, and only then computes
one ([search_cache.rs](../../src-tauri/src/search_cache.rs) `reusable_embedding`):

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
