# Pinning darktable

Immage builds one exact darktable commit: the one the `darktable/`
submodule points at. CI, releases and every developer build that commit
and nothing else, so darktable never changes under Immage by accident.
This page is how to move the pin, what breaks when it moves, and how to
check the result.

## Where it is pinned

- **The submodule commit** is the pin. `git submodule status darktable`
  shows it, and `git -C darktable describe --tags --match 'release-*'`
  names it (`release-5.7.0-1793-g879067695e` is master, 1,793 commits
  past the 5.7.0 tag).
- **[patches/darktable-engine.patch](../../../patches/darktable-engine.patch)**
  is the only change to darktable. It adds the engine to darktable's
  `src/CMakeLists.txt` when `IMMAGE_ROOT` is set, and lets a pipe without
  a GUI keep its GPU results in the pipe cache
  (`src/develop/pixelpipe_hb.c`, `important_input`), and has exiv2 and
  libtiff read photos rather than memory-map them, so a network share
  dropping fails a read instead of killing the engine
  (`src/common/exif.cc`, `_open_read`; `src/imageio/imageio_tiff.c`).
  The AgX module exposes its SDR pivot-picker calculation to the headless
  engine (`src/iop/agx.c`, `immage_agx_pick_pivot`), samples the SDR curve,
  and reads the metadata-based levels using the pinned Exposure accessor
  (`src/iop/exposure.c`, `immage_effective_exposure`). Exposure exposes its
  area mapping and automatic exposure calculations and camera highlight bias
  to the headless engine.
  Retouch exposes the existing CPU wavelet display
  (`src/iop/retouch.c`, `immage_retouch_display_scale`) via a per-piece
  setting on the diagnostic follower.
  Tone equalizer exposes its existing luminance mask display and histogram
  calculation (`src/iop/toneequal.c`) to the headless engine. Mask display
  uses the CPU path on the diagnostic follower. Filmic RGB exposes the
  pinned spline and scene picker calculations, and its CPU highlight
  reconstruction mask for the diagnostic follower. Color equalizer exposes
  its existing guided-filter diagnostic through the same CPU follower
  (`src/iop/colorequal.c`, `immage_colorequal_display_mask`). Color balance RGB
  takes the mask range and checkerboard settings from the diagnostic follower
  and uses darktable's existing CPU mask compositing
  (`src/iop/colorbalancergb.c`, `immage_colorbalancergb_display_mask`).
  Folder metadata, the tag check of raw loads
  (`dt_exif_img_check_additional_tags`) and the preview fallback of sized
  thumbnails also use `_read_metadata`: it grows TIFF prefixes while
  Exiv2 reports missing metadata, ignoring missing pixel strips, then falls
  back to a heap-backed read that reuses the prefix. A Fujifilm RAF has its
  metadata in an embedded JPEG and at the head of the TIFF block that also
  holds the sensor data, and Exiv2 reads both whole: `_read_raf_prefix` gives
  it the start of each, with the block's length cut to match, so about 0.6 MB
  is read instead of the file (`verify/raf-metadata.cc` compares every field
  with a whole read). `dt_exif_open_metadata` hands the same reader to the
  engine (`strip.cc`). For TIFF, ORF and RW2
  signatures that whole-file read is done before darktable's global
  `exiv2_threadsafe` lock is taken, so only the parse holds it and one large
  file does not stall other photos' metadata (`verify/exiv2-lock.py`). CRW
  and EPS, which exiv2 also maps, are left out as rare.
  JPEG and other seekable metadata readers use file I/O with the same
  heap-backed mapping fallback.
  Sized thumbnails use `_read_jpeg_thumbnail` to read absolute JPEG ranges
  or reuse previews already in metadata; unsupported layouts retain Exiv2's
  full-file preview loader, which reads the rest of the file through the
  prefix parse's `ReadFileIo` only when a preview exists. The mipmap cache
  passes its requested size to `dt_imageio_thumbnail`, which uses JPEG
  scaled decoding. Existing full-size thumbnail entry points retain their
  behavior.
  `dt_cache_try_remove` (`src/common/cache.c`) removes a cache entry
  unless it is locked, without `dt_cache_remove`'s wait, so the engine can
  drop the pixels of a photo saved over by another program
  (`library_refresh_changed`) without waiting on a reader of them.
  The display gamma module gets an OpenCL `process_cl`
  (`src/iop/gamma.c`, kernel `gamma_copy_alpha` in
  `data/kernels/basic.cl`): without one, every GPU frame was read back to
  the host before gamma, the slowest step of a drag. Mask and channel views
  still run gamma on the CPU.
  On Windows, darktable's lock check (`src/common/database.c`,
  `pid_is_alive`) counts only a running `darktable.exe` as the holder of
  `data.db.lock`; the patch also accepts `darktable-engine.exe`, so a
  second Immage's engine finds the lock held, as it does on Linux and
  macOS, instead of taking it over and sharing the first one's database.
  Distorting a details or raster mask through the geometric modules
  (`dt_dev_distort_detail_mask`, `dt_dev_get_raster_mask`) checks with
  `_mask_input_fits` that each module's `processed_roi_in` fits the
  buffer the previous one wrote, and gives up the mask for that render
  otherwise. Upstream sets those rois only when a module processes, so
  after a pipe cache hit they can be an older render's, and Lens
  Corrections' `_distort_mask_md` then read past the buffer and crashed.
  The check changes nothing when the rois fit. Drop it once upstream
  keeps the rois current.
  [scripts/patch_darktable.sh](../../../scripts/patch_darktable.sh) applies
  it once (`scripts/build.sh` calls it), and `.gitmodules` sets
  `ignore = dirty`, so the patched submodule does not show as changed.

## Which commits to pin

- Today Immage is pinned to **`release-5.8.0`**.
- From here, move only to 5.8.x release tags (bug fixes), until Immage
  moves to the next feature release on purpose.
- Odd minor versions (5.7, 5.9) are darktable's development cycles: never
  pin a release to a development tag once a stable one exists.

To see what is newer than the pin:

```sh
git -C darktable fetch origin --tags
git -C darktable tag -l 'release-*' | sort -V | tail -5
git -C darktable log --oneline HEAD..origin/master | wc -l
```

## Rendering compatibility

Immage follows the rendering of its pinned darktable revision, including upstream
migrations, legacy processing paths, quirks and bugs. Use the target revision as
the reference for both new and existing edits. Preserve parameter versions,
module order, masks, profiles and relevant processing settings through the engine.

Old/new render comparisons identify changes to investigate. A difference alone
is not an adoption blocker: compare Immage against target upstream with matching
history, profiles, dependencies, backend and render settings. Fix Immage-specific
deviations; follow intentional upstream changes. Do not add a historical renderer
or import policy solely to reproduce the previous pin. Any exception requires a
demonstrated integration regression and an explicit decision.

Upstream bugs are inherited, not patched. Do not fix a darktable bug in
[patches/darktable-engine.patch](../../../patches/darktable-engine.patch) or in
the submodule: Immage gets the fix when a pin move brings it. Report it upstream,
and handle the Immage side (a workaround in Immage's own engine code, a known
entry in a test, a note in the docs) instead.

One such workaround: Flip maps a drawn mask's points with the scale it last
processed at (`flip.c`, `_mirror`; darktable sets `processed_roi_out` only
when a piece runs). A pipe keeps its cache when darktable rebuilds its nodes
for an added, removed or moved instance (`dt_dev_pixelpipe_change`,
`DT_DEV_PIPE_REMOVE`), and a pipe drawn at several sizes keeps lines of each.
A run that starts from a cache line after Flip then mirrors the mask about
another axis, and on a turned photo the feather lands a fraction of a pixel
off, while an export or a reopened photo, on a fresh pipe, is right.
`session_flip_current` (`session.c`), called before each run of the open
photo's pipes, invalidates the cache from Flip on when Flip's processed scale
is not the run's, so Flip runs again. Drop it once upstream keeps Flip's
scale current.

The patch also carries changes that leave every pixel as upstream renders it
and only make the engine faster or stoppable. One is in `capture.c`: capture
sharpening checks the pipe's `shutdown` between passes and stops for
`DT_DEV_PIXELPIPE_STOP_NODES`, so a sharp frame a newer edit has made out of
date stops within one pass (`cancel_render`, architecture.md). With no stop,
the loop is unchanged; check that a pin move keeps `_module_pipe_stop`
dropping the module's output for that stopper.

Inspect upstream GUI changes alongside parameter declarations, defaults and
conversions. Update exposed controls' mappings, ranges, choices and visibility
where needed. A new upstream module does not automatically require an Immage UI.
Stop expanding equivalent diagnostic matrices once they no longer inform adoption.

## Moving the pin

1. Prepare: a clean tree, a benchmark baseline
   (`python3 -I benchmarking/bench.py --note "before darktable <new>"`),
   and a folder of edited reference photos with exported 16-bit TIFFs, to
   diagnose changes against. Also prepare an unpatched target-upstream reference
   for matching render comparisons before adopting the new pin.
2. Move the submodule, its own submodules, and re-apply the patch:

   ```sh
   git -C darktable apply --reverse "$PWD/patches/darktable-engine.patch"   # drop the old patch
   git -C darktable checkout release-5.8.0           # or a master commit
   git -C darktable submodule update --init src/external/rawspeed src/external/OpenCL \
       src/external/libxcf src/external/whereami src/external/LibRaw
   sh scripts/patch_darktable.sh
   ```

   `scripts/build.sh` takes the patch off and puts it back by itself, so
   once the new commit is staged (`git add darktable`) a plain
   `sh scripts/build.sh` does steps 2 and 3. Without staging, it checks
   the old pin out again.

   If the patch no longer applies, darktable moved the lines around it:
   apply it by hand at the same places (after the `add_subdirectory(mcp)`
   block in `src/CMakeLists.txt`, the `important_input` condition in
   `_dev_pixelpipe_process_rec`, exif.cc's `ImageFactory::open` calls
   that read a photo, and imageio_tiff.c's `TIFFOpen` modes), and
   regenerate it with
   `git -C darktable diff > patches/darktable-engine.patch`.
3. Rebuild: `cmake --build build`, a fresh configure if CMake asks. Then
   `(cd app && npm run build)` and `(cd app/src-tauri && cargo build && cargo test)`.
   Run `python3 -I scripts/pin_models.py --write` to update the AI model table
   in `ai_cmds.rs` for the new darktable version, then check the diff for new
   model ids and changed hashes.
   The daily "AI model pins" workflow (`.github/workflows/model-pins.yml`, or
   `python3 -I scripts/pin_models.py --check`) fails when darktable's model
   repository serves other models or hashes than this table, for instance
   after a republished nightly tag; until an app update carries the new table,
   first installs of AI features fail. Check the new models, run
   `--write`, and release.
4. Repair what broke (below), and run the checks under [Verify](#verify).
5. Commit the bump on its own, with the repairs in their own commits
   before it, so every commit builds:
   `darktable: pin to release-5.8.0`. Say in `RELEASE_NOTES.md` which
   darktable the next release carries.

To undo, check out the old commit in `darktable/` and commit that.

## Build breaks

| Symptom | Where to look | Repair |
| --- | --- | --- |
| `engine/main.c` no longer compiles: a darktable function was renamed, changed its arguments or vanished | `git -C darktable log -S<symbol> <old>..<new> -- src` finds the commit that changed it | Read how upstream's own callers changed in that commit. darktable-cli (`src/cli/main.c`) and, from 5.8 on, `src/mcp/` use the same develop, pixelpipe and export calls the engine does, and the engine was cloned from `src/mcp`. |
| AI calls (`dt_ai_*`, `dt_seg_*`, `dt_restore_*`, `dt_imageio_dng_*`) changed | `src/ai/`, `src/common/ai/` | Follow the new signatures; check `src/iop/` and `src/libs/` callers. The engine's `_ai_denoise` repeats `src/libs/neural_restore.c`'s raw denoise job, so diff that file between releases and carry its fixes over. |
| `engine/upright.c` no longer compiles, or Upright fits differently | `src/iop/ashift.c`, `ashift_lsd.c`, `ashift_nmsimplex.c` | upright.c copies ashift.c's line detection and fit at the revision its header names, and includes the other two files. Diff ashift.c from that revision and carry the changes over (`scripts/check_upstream_copies.py` lists it). |
| Windows link error about darktable's AI data | the engine used a *variable* from the AI backend | The engine may call only *functions* from darktable's AI backend, never use its data: the static `darktable_ai` library pulls in `dt_conf_*` (fixed once, in 0.9.8). |
| A `USE_AI=OFF` engine build fails | code outside `#ifdef HAVE_AI` | Wrap it; darktable's AGENTS.md wants both builds to work. |
| macOS: `<cstddef> tried including <stddef.h> but didn't find libc++'s <stddef.h>` (Xcode 26) | darktable's `src/external/LibRaw-cmake/CMakeLists.txt` adds `LIBXML2_INCLUDE_DIR`, which resolves into the SDK and reaches the compile as `-isystem <SDK>/usr/include`, hoisting the C headers above libc++ | Fixed in `scripts/build.sh`'s Darwin cmake call: `-I$(xcrun --show-sdk-path)/usr/include/c++/v1` in `CMAKE_CXX_FLAGS`/`CMAKE_OBJCXX_FLAGS` (-I searches before -isystem). Do not patch LibRaw-cmake; if a pin move changes the symptom, re-derive the flag order from the failing compile command. |

Commit each repair separately, with its reason in the message.

### Immage-owned LaMa wrapper

`engine/ort_lama.c` duplicates the pinned AI backend's ONNX Runtime discovery
because darktable does not expose the session memory options this preview
needs. It accepts ORT API 18 or newer, honors `plugins/ai/ort_library_path` and
`DT_ORT_LIBRARY`, lazy-loads the same library instance on Linux, and uses the
bundled link on Apple and Windows. When a pin move changes ORT headers,
versions, library names or discovery in `src/ai/backend_onnx.c` and
`src/ai/CMakeLists.txt`, repair both copies and `engine/CMakeLists.txt`; do not
patch the upstream backend solely for LaMa. Keep `DisableMemPattern` and
`DisableCpuMemArena` before `CreateSession`, and keep diagnostics on stderr so
they cannot corrupt the stdout protocol.

The LaMa export path also evicts an ephemeral snapshot's `DT_MIPMAP_FULL` and
`DT_MIPMAP_F` float buffers after its reader is released and before snapshot
removal. Ordinary image removal clears only 8-bit mip levels, so omitting this
Immage-side eviction retains a float mip per request. If a pin move changes
mipmap or snapshot ownership, revalidate this ordering rather than moving the
workaround into the darktable patch. The diagnostics-only
`[engine] lama snapshot float cache evicted` and
`[engine] lama idle sentinel queued` stderr markers let the memory and shutdown
drivers prove those paths ran; they are not rendering changes or protocol
replies.

### Copied code

`engine/upright.c` and `engine/hdrmerge.c` copy darktable code at a revision
their headers name. At each pin move run

```sh
python3 -I scripts/check_upstream_copies.py --pin NEW
```

(without `--pin` it checks the submodule's current commit). It prints OK or
CHANGED for each copy, with the upstream diff stat and the command that shows
the full diff, and exits 1 on any change or an unknown revision (fetch more
history). The script compares whole upstream files, so read the diff: carry
over changes to the copied functions (the header lists them) and leave the
rest, then update the revision in the file's header comment; that is the only bookkeeping, as the script
reads it from there. A new copy needs a header line in the same form and an
entry in the script's `COPIES` table.

## Things that build but go wrong

These break silently, and are the reason this page has a checklist:

- **A module's params changed.** A field was renamed or its meaning
  changed, which comes with a version bump. The app addresses fields by
  name (`app/src/manifest.ts`, through the engine's `get` and `set`). Find
  the changes:

  ```sh
  for f in $(git -C darktable diff --name-only OLD NEW -- src/iop); do
    git -C darktable diff OLD NEW -- "$f" | grep -q DT_MODULE_INTROSPECTION && echo "$f"
  done
  ```

  For each module Immage maps (the code map's tables), read its params
  struct, defaults, migration and GUI diffs; update `manifest.ts` where needed.
- **A module's defaults changed**, for example sigmoid's or AgX's. New
  photos look different.
- **A conf key was renamed.** The engine's `main()` sets
  `write_sidecar_files`, `plugins/ai/enabled`, `cache_disk_backend`,
  `cache_disk_backend_full`, `ui_last/import_initial_rating` and the
  metadata import flags. Check that each still exists in
  `darktable/data/darktableconfig.xml.in`.
- **GPU drags slow down again.** The `pixelpipe_hb.c` hunk keeps the
  input of the module last edited (the engine's `_set` names it in
  `history_last_module`) when darktable has no GUI. If upstream reworks
  `important_input` the patch may still apply but no longer work: each
  GPU drag frame then reruns from the raw. The `heavydrag` benchmark
  shows it, at about 10 ms a frame with the hunk and 100 or more without.
- **Drags spend time in `gamma` again.** With `-d perf`, a GPU drag
  frame shows `gamma` on the CPU when gamma.c lost its `process_cl` or
  `basic.cl` its `gamma_copy_alpha` kernel. A new kernel needs `cmake` re-run before it is in
  the build tree (`FILE(COPY)` happens at configure time).
- **The engine crashes when a share drops again.** A new
  `ImageFactory::open(path)` reading a photo in exif.cc, or a new
  `TIFFOpen` without `m`, maps the file again. The `fixes` check "a
  dropped share's photo" fails then.
- **A module is missing on Windows only.** A function the patch adds to
  a module for the engine to find with `g_module_symbol` (spektrafilm's
  `immage_spektra_*`, used by `engine/film.c`) must be exported inside
  `#pragma GCC visibility push(default)`, as `src/iop/iop_api.h` exports
  the module API, never with `G_MODULE_EXPORT`. On Windows that is a
  `dllexport`, and one of them stops MinGW exporting the rest of the DLL,
  so darktable finds no `dt_module_dt_version` and skips the module
  without a word. Every photo then fails to open with "module '...' not in
  the pipe" (#125). `app/scripts/bundle_engine_windows.sh` now fails the
  Windows build when a module exports no `dt_module_dt_version`.
- **AI Denoise or a removal in place renders nothing.** The `aidenoise`
  and `airemove` modules (`engine/aidenoise/`, `engine/airemove/`) are built
  against darktable's internal module API and loaded by `session_plugin_load`
  with `dt_iop_load_module_so`, which no header declares; `_order_add` in
  session.c inserts them in a photo's order. A changed module API fails the
  build; a changed loader or order list may fail only at run time, and
  then the engine log has "[aidenoise] cannot load" or "[airemove] cannot
  load", and photos with those edits are refused rather than lose them.
  `engine/removals.c` and `engine/lama_baseline.c` also read the start of
  rawprepare's piece data (margins, `sub`, `div`, `rdiv`): compare it with
  `dt_iop_rawprepare_data_t` in the new `src/iop/rawprepare.c`, and the
  arithmetic of its `process` with airemove.c's. Run
  `verify/aidenoise-inplace.py` and `verify/removal-inplace.py`. Then open a photo, turn AI Denoise on, prepare, save, close and reopen it, and check
  the render changes and the edit is still there.
- **Shared thumbnails show the old look.** Thumbnails of edits are shared
  through the Immage Accelerator with a renderer number, `RENDERER` in
  `app/src-tauri/src/edited_thumbs.rs`. Raise it by one when a pin move or an
  engine change alters how existing edits render, or other computers keep the
  thumbnails made before. A module that newly reads a file from the user's
  disk also needs its name in `_params_need_file` (`engine/files.c`).
- **Old edits load differently.** A newer darktable reads older params
  through each module's `legacy_params()`, so this direction is usually
  safe. Check migrations and compare with target upstream; investigate old/new
  differences without imposing an extra historical-rendering contract.

## Verify

- `git -C darktable describe --tags --match 'release-*'` names the new commit, and the
  app's About line shows it.
- The engine smoke test:
  `python3 -I benchmarking/bench.py --only sliders --opencl off --repeat 3 --images <one raw>`.
  It runs `get` and `set` on every field the app maps, so a missing field
  fails here.
- The integration tests, CPU:
  `git -C darktable submodule update --init src/tests/integration`, then
  `cd darktable/src/tests/integration && DARKTABLE_CLI=$PWD/../../../../build/bin/darktable-cli ./run --disable-opencl --no-deltae`
- The reference photos: each opens with its masks, spots and look, and the
  re-exported TIFFs match target upstream under equivalent settings. Old-pin
  references remain diagnostic evidence, not a universal pixel-identity gate.
- Look-mask ownership on a pin with `dt_develop_blend_params_read`:
  build `immage-look-check`, the IOP/imageio modules and `deploy`, then run
  `python3 -I verify/look-compat.py --build <candidate-build>`. This checks
  actual engine look and thumbnail paths headlessly. See the
  [current source audit](darktable-update-review.md) for scope and remaining
  image/platform gates.
- AI: each mask kind, upscale on export, Detail's Denoise… on a Bayer and an X-Trans raw. Models are picked by darktable's version, so a new version may
  download new models.
- Performance: `python3 -I benchmarking/bench.py`, then
  `python3 -I benchmarking/compare.py`.
- A GUI pass: every panel, crop, masks, heal, presets, looks, export,
  Immich, Edit In.
- OpenCL on each GPU machine: Preferences › Performance › Measuring ›
  **GPU check** on the same copied photo with the old pin's build and the
  candidate's, then `python3 -I benchmarking/gpucheck.py <reports>`. Look
  for cases that newly fail, a module newly on the CPU in the GPU pass (a
  kernel missing or not building: compare each device's `programs` and
  `kernels`), OpenCL errors, and the canceled-base case. Its last table puts
  each case's module time in the GPU pass side by side: a module newly on
  OpenCL (contrast & texture) should lose its `(CPU)` and its time. No agent
  is needed on the machine; the reports carry the device, driver and machine
  details.

## Log

| Date | darktable from → to | Breaks fixed | Time | Notes |
| --- | --- | --- | --- | --- |
| 2026-11-03 | master 2747ed2a0d → 879067695e | classic mask groups converted to flexi on load lost subtracted shapes on reopening: the engine builds and reads flexi groups; Windows lock check accepts `darktable-engine.exe` | | CPU renders byte-exact against unpatched target for previews, exports, masks, object masks and all 53 looks; [review](darktable-update-review.md) |
| 2026-12-18 | master b06f8befde → d4a74f5c73 (5.8 RC) | `engine/checker.c` carries upstream's CIEDE2000 delta-E fix (hue wrap, `H_avg_prime`, `R_T`); `verify/look-compat.c` passes `needs_decoded` (pre-existing drift from a3c55eaa); the working tree had drifted from the committed patch (spektrafilm `G_MODULE_EXPORT` variant), re-synced to the patch's pragma form | | patch applies cleanly; `_mask_input_fits` retained (the cache-hit stale-roi premise still holds at d4a74f5c73); sliders smoke test passed and look-compat byte-exact on all scenarios incl. legacy AgX/sigmoid; integration suite: patched and unpatched builds at d4a74f5c73 fail the same 104/193 against the stored references (fixture/flag mismatch, not pin- or patch-caused) with identical per-test diff counts — the patch changes no rendering; `doc/man` po4a targets failed on this machine's missing perl `Pod::Parser` during the move (pre-existing environment gap, newly triggered by upstream's manpage edit; resolved by installing `perl-pod-parser`, full build now clean) |
| 2026-12-21 | master d4a74f5c73 (5.8 RC) → release-5.8.0 (f3d053079a) | none (26 commits: translations, release prep, raw-space mask visualize disable, IOP_CS_RAW blend guard, X-Trans clip&zoom division guard, active-pipe preset visibility) | | patch applies cleanly with no conflicts; `check_upstream_copies.py` OK on all 3 copies; full build clean (580/580) and `look-compat.py` byte-exact on all scenarios; `darktable-org/darktable-ai` had not published its `release-5.8.0` assets at the time of the move, so Immage 0.52.0 shipped with `MODEL_RELEASES` pinning `5.8.0` to `nightly-5.7.0`; since 0.53.0 it pins `release-5.8.0` (same model files, repackaged) |
