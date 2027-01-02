# Visible-app GUI verification plan

The registry combines named workflows with generated control and module cases.
Use `--list` for the current matrix; declarations are not coverage passes. A run
covers only the cases it executes, with its recorded fixtures and environment.
Some scenarios require additional fixtures or native interactions outside this
suite. Follow local approval rules before each run and see `COVERAGE.md` for
limitations.

## Setup and execution (Linux)

Use Node.js 22 or newer, `flock`, a visible desktop, and a production Immage
binary built with `cd app && npx tauri build --no-bundle`. Plain `cargo build`
does not enable Tauri's production frontend configuration. Build the engine with
the normal project build instructions first. The runner does not build the app.

Install `tauri-driver` (`cargo install tauri-driver --version 2.1.0 --locked`)
and obtain a `WebKitWebDriver` matching the installed system WebKitGTK. On this
VM the matching driver was extracted from the distribution's WebKitGTK 6.0
package into `/tmp`; it drives the application's GTK3 webview through automation,
not a separate browser. No system package installation is required when an
extracted matching binary and its dependencies are available.

Copy `local.example.json` to ignored `local.json` and set the five absolute or
repository-relative paths. `binaryRevision` is an optional annotation, not proof
of the binary's identity: reports also record its SHA-256 and modification time.
Use the bundled sample JPEG or another suitable fixture. The source photo is
copied without its sidecar and never opened directly by the test app.

```sh
node verify/gui/run.mjs --config verify/gui/local.json --suite smoke
node verify/gui/run.mjs --config verify/gui/local.json --case startup
node verify/gui/run.mjs --config verify/gui/local.json --case exposure
node verify/gui/run.mjs --config verify/gui/local.json --case masks,panel-scroll
```

Run `--case color-balance-pickers` with a color photo to check the luminance
graph, white and gray picks, and a hue/chroma pick with undo. Run
`--case color-balance-masks` for the three checkerboard mask previews and
checker size.

Run `--case color-equalizer-pickers` with a fixture that has visible color
near its center. The case picks White level from the photo, undoes the edit,
and checks that a hue sample appears on the Color equalizer graph.
Run `--case color-equalizer-masks` to check guided-filter previews on the
three color tabs, including switching modes and closing the preview.

Run `--case exposure-area-mapping` to check area correction, undo, measurement
and the automatic exposure readout on a RAW fixture.

Run `--case wb-picker` with a color JPEG, then again with `--fixture negative`
for Negative WB. Both branches check repeated picks, the approximate live
Kelvin readout, fallback and pipette cursors, Undo/redo, and button, W, Escape,
viewer-margin and outside-tool dismissal. The compositor follower also has a
full hover-path assertion with unchanged photo pixels. Both branches passed at
HEAD 2e68bb78 in runs 2026-12-19T07-50-22.392Z_2e68bb78_d583edfd and
2026-12-19T07-53-23.464Z_2e68bb78_c6418ef4. Right-click is not driven because
WebKitWebDriver disturbs subsequent pointer input; native cursor appearance and
compositor trails remain manual checks.

Run `--case filmic-base-levels` with a fresh color RAW to exercise the Base
curve, Filmic RGB graph views, nonoverlapping range labels, scene pickers and
reconstruction mask, and RGB levels pickers and Auto levels.

Run `--case agx-diagnostics` with a RAW fixture to check graph refresh,
Read exposure, all three primaries configurations, Set from above and undo.
Run `--case profiled-denoise-profiles` with a RAW from a camera that has
measured noise profiles. It checks the camera profile menu, selecting a
measured profile, undo/redo and returning to the automatic profile.

The `ai-mask-paste` case needs an installed
`build/ai-models/mask-object-sam21-small/` model. The runner copies it into the
isolated test profile before launch; it exercises real Select Object inference,
batch paste, Previous, undo/redo and saved-mask reopening. When using a development
engine, set `DT_ORT_LIBRARY` to its installed ONNX Runtime library if that library
is outside the engine's normal search path. The report records this selection.

The `generative-remove`, `generative-remove-raw` and
`generative-remove-virtual-copy` cases cover the Heal **Generative remove**
spike in separate solo launches. The split keeps earlier brush/SAM inferences
from accumulating in one engine process and tripping the memory guards.

Final validation of the accumulated multi-object selection, explicit Remove
and per-tile RAW surround-exposure revision used app SHA-256
`6892247827df02012dc452903e7205fa05806b4738bbcdbef4994aab5a092bd4`, normal
engine SHA-256 `42296ec3fbd90b0f3af65d53a34f270f095c10de2131723ed2991e143a48b697`
and deployed engine SHA-256
`76ea7bc36a093b40a3930131f9c1d20a7f195e2ba5b453c447b7c5dac7bcae04` on Linux
ARM64 with system WebKitGTK 2.54.2. These solo runs passed startup and their
selected case, with zero runner errors or CSP violations and unchanged fixtures:

- `generative-remove`: run
  `2026-12-20T21-27-48.797Z_16f9aec0_cbc193dc`; counted AI selection, real
  1788×1005 brush/AI previews, Hide/restore with an identical mask,
  invalidation and stale-reply protection passed. JPEG Apply reused the exact
  1,798,728-cell retained mask, preserved the source bytes/sidecar and six
  History rows, and the opened derivative accepted a real Exposure edit.
- `generative-remove-raw`: formal run
  `2026-12-20T21-25-37.365Z_16f9aec0_5e09ee66`; two detector requests produced
  one combined 1657×1245 mask and one exact-mask Apply/DNG. Both whole-bird
  regions passed. Preview fill/surround RGB differences were at most 3.40 and
  reopened-final-DNG interior/local-ring differences at most 2.04 levels per
  channel, below the strict 12. The derivative opened automatically and the
  source RAW stayed byte-identical. Temporary single-bird control run
  `2026-12-20T21-24-08.968Z_16f9aec0_0c9ba210` also passed with unchanged
  assertions and identical pre-fix control preview RGB; the restored spec
  SHA-256 was verified as
  `07193ed35f9e8658345fe3a54ef0fa5524d10f745fe4db6dc9bb8e3a8c8158ed`.
- `generative-remove-virtual-copy`: run
  `2026-12-20T21-32-21.196Z_16f9aec0_724eded7`; source imgid 1 and copy imgid 3
  shared one path, completed and in-flight previews and pending selections
  stayed isolated, stale replies appeared on neither photo, and a real Exposure
  edit changed the copy. This case makes no Apply claim; Apply is covered by
  `generative-remove` and `generative-remove-raw`.

The earlier `ai-models-page` run
`2026-12-20T17-34-33.104Z_33aceb54_ecdb65a0` and earlier GUI/deep-driver passes
are historical and do not validate these final binaries. External
`darktable-cli` rendering was not available, so that compatibility check
remains unrun.

The `removal-inplace` case covers **Generative remove** in place on the RAW
itself. It runs alone, needs a configured Bayer RAW, `build/ai-models/lama`,
`build/ai-models/rawdenoise-nind` and ONNX Runtime, and stages its own second
copy of the photo. It passed a live run on 2026-12-27 (Canon CR2).

The JPEG cases require the exact `app/sample/stairs-to-mountain.jpg` fixture.
The RAW case requires the exact calibrated `PC160631.ORF` (SHA-256
`5fc43fcad2c871e43284fe0134acf91eae2525f1f898f5bc1da8ad1859aa702d`) and a
RAW-configured `local.json`; the revised case covers two birds at normalized
0.894, 0.397 and 0.824, 0.471, one combined preview and one GUI Apply producing
exactly one DNG. Other RAWs and brush removal are not covered. The runner stages
`build/ai-models/lama/`, `build/ai-models/mask-object-sam21-small/` and
`build/_deps/onnxruntime/lib/libonnxruntime.so` into the isolated profile unless
`DT_ORT_LIBRARY` explicitly selects another runtime. Missing models or runtime
block the run rather than skipping AI assertions. The JPEG Apply case also
stages pristine `generative-remove-stale.jpg` for its photo-switch check.

The initial panel must contain no instruction paragraph. The shared Masks
object-selection and brush icons must appear beside their visible labels, with
decorative SVG accessibility state and the label positioned next to the icon.
Real pointer hovers over **AI object**, **Brush** and **Remove** must expose button
titles: the two tools explain their own workflow, and **Remove** says that the
preview is not saved.

The case paints a normal Heal spot, which must not select anything to remove. A
**Brush** stroke over that spot must report the covering spot, and Undo must take
the stroke back without changing the spot or History. It then paints a clear
stroke, erases part of it and chooses **Remove**. It requires the actual `.lama-remove-preview` canvas
to be opaque, nonblank and meaningfully different from the ordinary sharp
canvas, then checks **Back to selection**. Across preview, back and invalidation it
requires the ordinary final render, spot/list geometry, History, engine edit
requests and saved XMP to remain unchanged. A second LaMa request is
interrupted by switching to the staged photo; its release is observed and the
stale pixels must appear on neither photo. Finally it arms **AI object**, clicks
the bundled photo's foreground stone, requires one selected shape and no LaMa
request, then chooses **Remove** and verifies real SAM+LaMa preview pixels.
**Back to selection** must keep the selection so that **Remove** recreates the
preview without another detection. A click on the selected object must take it
out without a detection, Undo must put it back, and **Clear selection** drops it
without creating a mask or retouch edit. Full-window and preview-canvas
screenshots, pixel metrics, engine requests and sidecar comparisons are retained.

The calibrated RAW case clicks two isolated birds through the real object
picker. Each detection must increase the pending count without sending
`lama_remove`. **Remove** then sends exactly one combined
request; region-specific mask and pixel checks cover both birds. One **Save
enhanced copy** must reuse that exact raster, report success and create exactly one
`PC160631-removed.dng` plus its sidecar while the source RAW stays unchanged.
The derivative must open automatically, clear the temporary preview, and pass
nonblank interior-versus-local-ring RGB checks within the same strict 12-level
limit at both birds in its final render.

The separate `generative-remove-virtual-copy` case independently paints and
selects a normal Heal spot, proves that it changes the render, and waits for its
saved XMP before starting the virtual-copy checks. It completes a brush preview,
uses the real **Photo > Create Virtual Copy** action, and requires the same path
with different real imgids. It checks completed-preview isolation in both
directions, applies a different real Exposure edit to the copy, and checks
busy/armed/reset and stale-reply behavior during SAM detection, the explicit
Remove action and in-flight LaMa AI. A fresh
initial engine open may use `imgid=-1`; the exact copied path comes from that
open request while the active filmstrip thumb supplies the real source imgid.

For a reproduction on a newly authorized build, recheck disk/RAM/swap and use
the authorized empty floating workspace-9 wrapper. The normal memory admission
and runtime guards still apply; any directed disk-space approval does not lower
them. Launch only after that authorization and a build-ready announcement:

```sh
DT_ORT_LIBRARY="$PWD/build/_deps/onnxruntime/lib/libonnxruntime.so" \
  python3 /home/siftu/Documents/Git/immage/build/gui-tools/run-case-authorized.py generative-remove
```

Run the virtual-copy case separately, never in the same launch:

```sh
DT_ORT_LIBRARY="$PWD/build/_deps/onnxruntime/lib/libonnxruntime.so" \
  python3 /home/siftu/Documents/Git/immage/build/gui-tools/run-case-authorized.py generative-remove-virtual-copy
```

The `pixel-mask-select`, `pixel-mask-subtract`, `pixel-mask-persist` (suite
`pixel-masks`) and `pixel-mask-darktable` cases use the same model for AI masks
stored as pixels. `pixel-mask-select` passed on the final R5 binary in solo run
`2026-12-20T09-19-46.890Z_c4676f48_d47d0a65`: real initial and refined
`ai_object` requests used `pixels: true`, the overlay centre/corner alpha was
`[140,0]`, mask-anchored Exposure reached 1.0 at 100% opacity, a second object
was added, and the preserved XMP/`.dtdata` contains both objects and two
pixel-mask PNGs. The report has no errors, CSP violations, fixture change or
resource stop. The separate `pixel-mask-persist` case was not executed;
`pixel-mask-subtract` and `pixel-mask-darktable` also remain not yet run live.
`--fixture fur` is a synthetic body with fine strands for the soft-edge check.
For `pixel-mask-darktable` the runner writes, before launch, an XMP and `.dtdata`
beside a copy of the launch photo (`darktable-object.<ext>`) with
`verify/gui/support/pixel-object-fixture.py` (an object without an Immage
recipe, as darktable's own tool leaves it). The engine half is
`verify/pixel-masks.py`.

The `batch-denoise` case uses a configured Bayer RAW and the installed model in
`build/ai-models/rawdenoise-nind/`. It copies two RAWs and the bundled JPEG,
previews a RAW through the Library menu, and checks that batch progress and both
`<stem>-enhanced.dng` files appear in the Library while the JPEG is skipped.
The enhanced DNGs keep the RAW history, including the first photo's drawn mask,
and carry the denoise marker.

The `shared-enhance-raw` case uses one configured Bayer or X-Trans RAW. Run it
on a RAF too when the shared DNG or the CFA code changes. It creates the
enhanced DNG with AI Denoise, checks the saved Amount in the Denoise dialog,
changes that Amount on the same DNG, then applies a real Heal brush removal and
undoes it. The denoised DNG stays in place after the removal is undone.
**Undo Denoise** is checked but not clicked: with one enhancement left it asks
in a native dialog, which is a manual check. The runner stages the pinned
RawNIND and LaMa models in the isolated test profile.

Exposure includes startup as its prerequisite. A comma list runs several cases
in one launch, after startup. The runner launches a new driver and app, dismisses
the tour with Escape, and uses the app's supported file argument to open the copy.
XDG data/config/cache/state variables isolate the release app's storage and its
webview profile. A successful run also checks that `engine.log` was created in
that profile and verifies the original fixture's checksum. Any content security
policy violation the app logged to that profile's `webview.log` fails the run,
whatever its other outcome (`cspViolations` in the report). Use release binaries;
debug builds use shared development runtime paths and are blocked. Initially
only this checkout’s `app/src-tauri/target/release/immage` is accepted.

The smoke test measures the visible sharp canvas, waits for stable pixels and
its `data-render-quality="final"` marker, drags Exposure to approximately +1 and
-1 through pointer actions, compares brightness, and double-clicks the label to
reset. Reset must restore pixels within a mean difference of 1/255. It does not
use approved screenshot references yet; PNGs are diagnostic evidence.

Before launching on a tiling desktop, prepare an empty workspace and maximize
the test app so it gets sufficient space. Workspace switching and maximization
are outside the runner's app-only boundary; prepare them externally. Pass
`--viewport WIDTHxHEIGHT` when the run needs a particular logical viewport.
The runner waits for that size after launch and before its first test input, and
records the observed geometry. For a variable monitor size, an external
launcher can set `IMMAGE_GUI_NATIVE_GATE` to a JSON readiness file that it
publishes after maximizing the dedicated app. The runner waits for that
file and records the observed geometry without requiring an exact size.
The runner leaves compositor configuration untouched.

A kernel `flock` keyed by user and display serializes runs across worktrees.
Missing tools/display/config or a busy lock yield a blocked report and exit 1.
Failed assertions also exit 1. Signals clean up only the run's own process group;
reports and copied fixtures remain available. No automatic retries or reference
acceptance are provided.

## Editing Presets case

Run `--case editing-presets` with a JPEG fixture. The case opens the module
preset catalog, applies a built-in preset to the open photo with one click,
checks Amount and Undo, saves a Lens-only recipe, applies it to two selected photos
in the Library grid, and verifies both sidecars before and after Undo.

## Metadata layout case

Run `--case metadata-labels` on its own with a JPEG fixture and `exiftool`
available. The runner adds focal length tags to the disposable copy and starts
the isolated profile in French. It opens Metadata and checks that the French
35 mm equivalent focal length label wraps and the value has at least as much
column space as the label.

## Italian screens case

Run `--case startup,italian-screens` with any fixture. The runner starts the
isolated profile in Italian. The case checks the document language and menu
titles, then saves a screenshot of the editor, each menu, the Crop, Masks,
Heal, Presets and Print tools, the Export dialog, every Preferences tab and the
Library. For each it records English interface text still on screen and labels
cut off by their box, for review.

Run `--case startup,japanese-screens` or `--case startup,portuguese-screens` for
the same walk in Japanese (`ja`) or Portuguese (`pt`). Both share
`specs/language-screens.mjs` with the Italian case; the runner writes the
language into the isolated profile's settings, so run one language per launch.

## Export format, caption fit, preset menus and AI models

Four cases cover 0.51.0 interface changes and `export-hdr` covers 0.53.0. None
needs a native chooser. `export-hdr` has passed live; the other four have not (`liveValidated: false`).

- `export-dng`: in the Export dialog, Format and size lists DNG, and choosing
  it hides Quality, Bit depth and Color space and puts `.dng` on the file name
  example. The other formats show their own options and JPEG gets its own back.
  Nothing is exported, because a destination needs a native folder chooser.
- `export-hdr` (5a249973, passed live in run 2026-12-22T05-28-08.177Z_4ce5f458_8b958637; runs alone): in Export > Format and
  size, PNG shows an HDR row (Off, PQ, HLG) that JPEG lacks. PQ offers only
  Rec. 2020 and Display P3, a peak field (typed 2000 is kept) and no 8-bit depth;
  HLG hides the peak; JPEG restores the four SDR color spaces. It exports one PQ
  Rec. 2020 PNG into a destination seeded by the runner and parses the file
  in Node for 16 bits and a cICP chunk of primaries 9, transfer 16.
- `export-caption-fit`: adds a caption in Frame & Captions and checks that
  every control stays inside the caption card with More open and with a long
  caption typed. It removes the caption afterwards.
- `preset-tile-menu`: opens a Presets tile's ... menu in the first and last
  tile columns (and a look tile if there is one) and checks the menu lies inside
  the panel and window. It creates "GUI Menu n" presets when the panel has fewer
  than four user presets, and deletes them at the end.
- `ai-models-page`: checks the Faces, Select Subject, Generative removal and Eye
  state cards in Preferences > General > AI models, including wrapped
  title/license/size/status layout without overlap, clipping or overflow. It
  checks Heal's Set up shortcut only for a missing LaMa model and its direct
  navigation to the model card, opens the Faces card's Download (or Remove)
  dialog by keyboard, checks that Tab stays inside and that Escape returns focus,
  then follows Auto Cull's Set up link to the page. It never confirms a
  download; the Auto Cull part is blocked if the models are installed.

## 0.53.0 follow-up cases

Run on 0.53.0: all pass. Each seeds its own launch, so each runs alone.

- `find-ranges-exposure`: Find's Aperture, Shutter speed and Megapixels range
  sliders, dragged and typed, keep exactly the expected photos.
- `ai-models-moved`: SAM 2.1 and LaMa staged loose in the profile's `models`
  folder are moved to `models/darktable` as the same files, and the app takes
  them as installed.
- `marks-in-stack`: the bottom bar keeps the open JPEG's marks when its RAW+JPEG
  stack collapses around it. It needs a RAW: a configured RAW fixture or one in
  `benchmarking/corpus/`.
- `rasterfile-loaded`: External raster masks with a mask imported before launch
  by a headless engine; Clear and Undo.

## Reset Photo case

Run `--case reset-photo-sidecar` on its own. The runner seeds a copyright, a creator and a keyword for edited photos.
It checks when a reset in the grid (the photo menu's **Adjustments › Reset Adjustments**) removes the sidecar, with and without **Also delete the sidecar**, and its undo and
redo.

## Photo switch and grid cases

Run `--case mask-match` on its own, with `app/sample/stairs-to-mountain.jpg`.
It needs ImageMagick and the models `mask-subject-birefnet-lite` and
`mask-scene-segformer-b2` in `build/ai-models/`, and `DT_ORT_LIBRARY` set to
`build/_deps/onnxruntime/lib/libonnxruntime.so` for a development engine. It
paints a sky and matches it in Copy Settings on a mirrored copy and on a crop
without sky.

Run `--case photo-switch` and `--case grid-hidden-photo`, each on its own. The runner adds a copy of the fixture as a
second photo. The first makes the copied folder read-only and checks the question asked before an unsaved photo is
left. The second turns a photo in the grid beside the open one, and checks that Delete Rejected keeps a file with a
virtual copy.

## Quit case

Run `--case quit-saves` on its own with a JPEG fixture. The runner adds a copy of it as a second photo. It quits right
after an edit, quits while the second photo opens, and kills the app, and checks the edit after each restart. Then it
makes the folder read-only and checks the question asked before quitting. macOS and Windows are checked by hand.

## Snapshots case

Run `--case snapshots` on its own with a RAW fixture. The runner adds a copy of it as a second photo. It takes a
History snapshot, compares it while editing, renames, restores, undoes, switches photos and deletes it.

## Unfinished culls case

Run `--case auto-cull-resume` on its own with a photo ffmpeg can read. It culls the fixture folder and a selection in
a subfolder, then checks the Culling card's Unfinished culls and the folder tree's ring: resume from either folder,
Show folder without the review, and Discard with its confirmation, leaving sidecars unchanged.

## Video playback case

Run `--case library-video` with approval and `ffmpeg` available. The runner
generates a short H.264 MP4 in the copied fixture folder. The case checks muted
hover playback and cleanup, single-click selection, double-click playback
controls, rating persistence in a video sidecar, and navigation to a photo in
the same lightbox.

## Tethering preferences case

Run `--case tethering-preferences` on its own. The runner starts a private
D-Bus session and keychain, saves synthetic pairing values through the
Tethering tab, and restarts Immage to check that it reloads and forgets
them. It also checks the preference and rail button. No camera is needed.

## Shooting sessions case

Run `--case shooting-sessions` on its own. The case saves a named session
with the copied fixture's folder as its destination, restarts Immage,
resumes the watch, and checks the restored settings and the original
fixture's contents. It also checks that using a saved session as a preset
copies the setup and starts a new sequence. No camera is needed.

## OM Capture folder watch case

The case enables **Experimental tethering** under **Preferences → Tethering**
and opens the Tethering panel from the right rail.

To verify Immage's own **Take photo** button, set
`IMMAGE_GUI_NATIVE_CAPTURE=1` and supply `IMMAGE_CAMERA_ADDRESS`,
`IMMAGE_CAMERA_NAME`, and `IMMAGE_CAMERA_GUID` through the local environment.
Use a paired OM-1 Mark II in PC Connection mode with RAW and single-shot
drive enabled, and obtain approval for the visible run and its one shutter
release. The case enters the pairing in Preferences for the current session
without logging the values or writing the system keychain. It triggers one
capture and verifies that one ORF reaches the filmstrip and is reviewed in
the main viewer while the original photo remains active.

To verify the reported exposure mode, shutter speed, aperture, and ISO without
releasing the shutter, set `IMMAGE_GUI_NATIVE_EXPOSURE=1` and provide the same
pairing fields. This check reads settings, verifies the three-column layout,
and can be combined with preview. Add `IMMAGE_GUI_NATIVE_EXPOSURE_WRITE=1`
to confirm one change per setting and restore each original value. With
`IMMAGE_GUI_NATIVE_PREVIEW=1`, add `IMMAGE_GUI_NATIVE_EXPOSURE_RESUME=1`
to verify that a shutter speed change keeps the last frame visible and
automatically resumes live view, then restore the original speed.

For a preview-only run, set `IMMAGE_GUI_NATIVE_PREVIEW=1` and supply the
same local pairing fields. Obtain approval for the visible run. The case
starts live view, checks that the camera image updates in the main viewer, then stops and
waits for the controls to report readiness again. It leaves the shutter
untouched. Set both native flags to take one photo while live view is
running. The case checks that **Take photo** is the final panel control,
the last frame remains visible during capture, one RAW reaches the
filmstrip and capture review, and live view resumes with updating frames.
It then stops live view and verifies camera settings cleanup. That run
requires approval for the visible run and its one shutter release.

With both native capture and preview enabled, add
`IMMAGE_GUI_NATIVE_NEGATIVE=1` to open the review in Negative, pick a border,
and verify that live view stops. For a representative film conversion,
place an unexposed film border near the upper-left corner of the camera frame.

For a real Wi-Fi capture run, set `IMMAGE_GUI_WIFI_CAPTURE=1` and run the
case on its own. After the watch finishes taking its baseline, the case
creates `.wifi-watch-ready` in that run's isolated `fixtures` directory.
Use the separately operated camera client to download one fresh ORF and
atomically publish it there as `wifi-arrival.ORF`. The case waits up to
90 seconds and checks that one tile appears and the open photo stays active.

Run `--case capture-folder-watch` on its own with a complete OM-1 Mark II
ORF from OM Capture as the configured fixture. The runner stages a partial
copy beside the open photo, finishes the write, and checks that the new
capture appears once while the original stays open. It checks that another
ORF arriving after Stop stays outside the filmstrip.

## Library return and pair stacking case

Run `--case grid-return` with a photo fixture, a supported RAW in
`benchmarking/corpus/`, and `ffmpeg`. The case scrolls down in Grid and
Justified, opens a photo for editing, and checks that the same photos
are visible at the same scroll position on return. It also checks that
the stacked-cards choice lasts through editing. Restarting from the editor must
reopen the photo and restore the same row and offset on return to the grid.
Restarting from the grid must reopen the folder at the saved photo and use the
saved stacking preference.

## Local search and Find cases

Find exists only in the grid, in the right-hand column (`.find-pop` in `aside.right`,
`role="search"`), below the Culling card. The Library rail button enters the grid,
where the right-panel icon shows or hides both cards. Focus mode collapses the other
card when one expands. Leaving the grid removes the column and brings the Adjustments panel
back, and filters stay on. There is no popup, no Show N, no grip, and no Escape or
click-away close. Find's rows are `.fr-row` (`.on` when active, `aria-expanded` when
open), with `.fr-x`, `.fr-editor`, `.find-clear` and `.find-active`.

`--case local-search` (or `--suite search`) checks filename search without an Immich
server or CLIP model: Search in offers This folder and All folders only, Filename mode,
the words typed and Enter pressed (there is no Search button). It waits for a cached
local result and thumbnail, rates only the disposable copy, retains a rating filter,
and returns to its folder. It checks that reopening Find restores All folders
and that the choice survives an isolated app restart.

`--case find-folder-return` (also in `--suite search`) checks that the folder browsed in
Folders survives a trip through the editor: with Search in All folders it opens a
subfolder (`scope-a/`, beside `scope-b/`, three photos each, made by the runner), opens one
of its photos, presses G, and requires Search in to stay This folder with only that
folder's photos in the grid. It also restarts from the editor and checks the
same folder and scope again. Run it in a launch of its own.

`--case find-no-clip` (the `find` suite also runs it) checks the grid's Find column in
the isolated profile, which has no CLIP model: the Smart/Filename switch shown with
Smart unavailable (tooltip, no effect on click), the dimmed analysis indicator, the
file-name placeholder, narrowing by a file-name fragment, the CLIP tip (its Set up
button opens Preferences > General at the local photo cache card; dismissing hides it,
also after re-entering the grid), the head row's controls on one centre line, and no
Show more like this in the photo menu.

`--suite find` runs `find-live` (a filter narrows the grid as it is set; a filter row
turns on and its x turns it off; one editor is open at a time under its row; the Filters
title bar's reset icon (Clear search and filters) clears every filter and the search words, keeping Search in and the mode; the column is titled Find and, with auto-hide,
the shared Culling header pin; the Library button enters and leaves the grid; the Culling
panel opens the culling preview), `find-sizes` (Find only in the grid: no column in the
filmstrip view; Library enters the grid and shows Find in `aside.right`; Adjustments hides while Find shows; Find is not a floating popup and has
no grip or Show N; from the Print panel the same button brings Find back; leaving the
grid removes Find and restores Adjustments), `find-saved` (Save filter…, changed and
Update, Alt+1 after Clear, Manage) and `find-no-clip`. The `filters` and `camera-body`
cases open Find's rows and their inline editors. Whether each case has passed live is
recorded in `suites.mjs` (`liveValidated`) and its verification note.

Run `--case saved-filters-sidebar` on its own so it starts with an empty saved
list. It saves two filters, checks the sidebar and Find’s Load menu together,
renames inline, drags in both directions, verifies shortcut order, and restarts
the isolated app to check persistence before testing delete confirmation.

`--suite release-0490` runs the 0.49.0 cases written after the release review:
`heal-overlay` (Show overlay and O for Heal spots, kept across a restart),
`export-tokens` (file-name token completion in Export), `keyword-selection`
(removing a keyword from every selected photo, and a dismissed recent keyword
left out of autocomplete; the runner copies `kwsel-a` and `kwsel-b`),
`find-missing` (Unrated, No keywords, GPS and orientation; it uses the
`find-NN` copies), and the changed `library-menu-rate` (Pick and Clear pick),
`heal-range-hover` (Shift+O in Heal) and `advanced-module-order` (a name on
every row). `morfphoto-mirror` also checks Rescan and NAS activity counts; it
runs alone.

`grid-transform`, `batch-metadata`, `collections-menu` and `crop-rating-keys`
(in `specs/release-0510.mjs`, also in suite `release-0510`; written, not yet
run) cover 0.51.0 Library work. `grid-transform` rotates and flips two selected
grid photos from the right-click Transform submenu, checks that each thumbnail's
drawn picture changes after every step and returns to the original on the
reverse steps, and that the unselected copy never changes (runner copies
`tf-1` to `tf-3`). `batch-metadata` applies a Caption and a Lens name to two
selected photos, reads them back one photo at a time, and edits and clears one
photo's Lens (copies `bm-1` to `bm-3`). `collections-menu` drives the saved
filter right-click menu: Rename, Update from current Find, Move up and down,
Delete with its confirmation, and the hover-only delete cross.
`crop-rating-keys` checks grid ratings after leaving Crop, arrows after
double-clicking a middle photo, and editor ratings with Crop active or the
photo filtered out, on the thumbnail and in the bottom bar. It uses copies `cr-1` to `cr-3`.
Right-click cases may affect later drags in the same launch.

`--case photo-marks` checks single-tile and selection marking, Find result
counts and reset, compact thumbnails, keyboard focus, pointer isolation, and whether
marks persist after reopening the test folder.

`--case find-panel-memory` exercises the bottom toolbar's view-specific toggles,
drags both panel splitters to different widths, and checks that switching views
preserves each panel's width and open or closed state. With auto-hide on, it
opens Find from the toolbar, moves into the panel, then checks that the panel
hides when the pointer leaves and returns when the pointer rests over the rail.

## Color calibration chart

Run `--case advanced-checker --fixture checker` to check the chart overlay and
corner dragging, then compute, apply, validate and undo the profile on a
synthetic 24-patch target.

## Positive hot-pixel fixture

Ordinary RAW photos may have no visible hot pixels. Generate an isolated,
sample-derived Bayer DNG with known defective sensor sites for the hot-pixel
Strength and Threshold rendered-effect contracts (requires ImageMagick):

```sh
python3 verify/gui/hotpixels-fixture.py --output verify/results/gui-fixtures/hotpixel-positive.dng
```

Set a local GUI config's fixture to that DNG. Its JSON companion records the
source and output checksums, defect locations, and sensor values. This fixture
validates the controls on deliberately introduced defects; it does not establish
that any particular camera photo contains hot pixels. The source is read only.

## What a run must exercise

Launch the actual Tauri app on a visible desktop, with its real engine and
platform webview. Use WebDriver pointer and keyboard actions to click, drag,
scroll and type into the rendered controls. Do not replace those interactions
with calls to Session, React handlers, DOM value assignments or engine commands.
DOM inspection is allowed for finding controls and observing results.

Every case combines interaction assertions with visible evidence: displayed
values, computed CSS, element bounds, hit targets and screenshots. Photo-editing
cases also check the rendered photo. A changed value alone does not prove the
photo rendered; a screenshot alone does not prove the control received input.

Linux is the first implementation target, using Tauri WebDriver and a matching
WebKitWebDriver. Windows follows using WebView2 and Edge WebDriver. Record exact
app, engine and webview versions. The bundled WebKit build currently disables
its WebDriver executable; establish a matching driver and automation-capable
app build before claiming packaged-WebKit coverage. A system-webview run must
identify itself as such. macOS automation is a separate follow-up, not assumed
to work through the Linux driver or through Docker on a Mac.

A visible desktop is required. Missing display or driver support is a blocked
run, not a pass. Runs are local and opt-in; CI integration remains a follow-up. Reference: https://v2.tauri.app/develop/tests/webdriver/

## Files and results

| Path | Purpose | Git |
|---|---|---|
| `verify/gui/README.md` | Shared design, then setup and run instructions | tracked |
| `verify/gui/AGENTS.md` | Instructions for any agent working on this suite | tracked |
| `verify/gui/run.mjs` | Initial command-line runner | tracked |
| `verify/gui/specs/` | Smoke, controls and module-preference scenarios | tracked |
| `verify/gui/support/` | App launch, observations, waits, evidence and desktop lock | tracked |
| `verify/gui/local.example.json` | Documented machine-settings template | tracked |
| `verify/gui/local.json` | Binary, driver, display and fixture paths | ignored |
| `AGENTS.local.md` | Personal agent instructions and machine notes | ignored |
| `verify/results/gui/<run-id>/` | Reports, screenshots, logs, copied fixtures and isolated state | ignored |
| `verify/references/gui/<environment>/` | Locally approved screenshot references | ignored |

Run IDs include UTC time, Git commit and a random suffix. Reports record dirty
working-tree status and the actual binary's identity; the checkout commit alone
must not imply that an older executable contains the current source.

Each run writes `report.json` and a readable `report.md`, plus per-case input
steps, before/after screenshots, expected/actual/diff images when applicable,
computed-style and geometry observations, browser logs, engine logs and timings.
Record OS, architecture, backend (Wayland/X11), display scale, viewport, theme,
fonts, renderer/GPU, webview version, fixture checksums and reference identity.
Keep a failed case's evidence even if cleanup or a later case also fails.

## App-only interaction boundary

Only the dedicated test Immage window's main webview may receive automation.
Use the run's own WebDriver session and verify app/window identity before input.
No global desktop input, switching apps, clipboard access, native dialogs,
file-manager actions or desktop screenshots. Opening the fixture uses Immage's
normal launch-file argument; all subsequent edits use the visible controls.
Only screenshots scoped to the test application window, webview or elements
are captured. DOM/CSS/canvas inspection is
read-only and may not call Tauri APIs or change application state. Local config
contains data paths and settings, not arbitrary scripts or shell commands.
A case needing broader UI access is blocked; it does not expand its permissions.

These rules govern the suite and agent behavior. They are not an OS sandbox
that removes the coding agent's other tools. Enforced process/filesystem/network
isolation would require a separately restricted execution environment.

## Isolation and multiple agents

Each run uses copied fixtures and a fresh app profile, preferences, localStorage,
XMP sidecars and output directory. Prove the profile-isolation mechanism on each
platform before enabling editing tests. Do not open originals or reuse a user's
running app. Keep updater checks and external-service work out of the scenarios.

Acquire an exclusive desktop/display lock before launching or sending input.
Record owner, process ID, machine, checkout and run ID. A second agent must wait
or choose an independent desktop; it must never steal the lock or kill another
agent's app. Recover a stale lock only after verifying its owner is gone. Distinct
worktrees alone do not isolate mouse focus. Ports and app state must also be
unique. Cleanup stops only processes started by that run and releases its lock.

Agents can implement separate cases concurrently in separate worktrees. Actual
GUI execution on the same desktop is serialized. A failure report must contain
enough information for another agent to reproduce it without conversation history.

## First scenarios

| Case | Actions | Required observations |
|---|---|---|
| Startup | Launch, open a copied fixture through the UI | Main window visible, photo rendered, no error dialog |
| Exposure | Open panel, drag both directions, release, reset | Thumb/value agree, photo brightness changes in the expected direction and returns within tolerance |
| Slider input | Focus, arrow keys, wheel where enabled, double-click reset | Correct value changes, visible focus, no unintended page scrolling |
| Panels | Expand/collapse, scroll, resize to minimum supported size | Controls visible and clickable, labels/value text not clipped, no unexpected overlap |
| Rail tools | Hover and click Presets, Crop and Adjustments | Correct tool opens, tooltip/hover style visible, button and SVG hit targets work |
| Undo/redo | Edit with a real slider, undo, redo | Value, thumb and rendered photo return to the expected states |
| Theme/scale | Repeat key controls in supported themes and scales | Track/thumb contrast, focus and popup placement remain usable |
| Mask adjustment | Create a simple mask through the UI, drag Exposure | Masked region changes, control remains usable, outside region stays within tolerance |

Start with startup and Exposure. Add the remaining cases after the runner proves
that it can drive and observe the full app. Extend coverage from the manifest to
all applicable sliders later, with explicit prerequisites and suitable fixtures;
controls hidden by module choices must not silently count as tested.

The Windows pointer-over-icon regression cannot be fully verified by this
app-only suite: webview screenshots do not establish native cursor stacking.
Test DOM hit-testing and computed cursor style here, and leave the native-cursor
observation to a manual check by the user. Do not capture the desktop.

## Stable checks and references

Find controls by accessible role and name, with narrowly scoped stable test IDs
where needed. Resolve element geometry at interaction time; avoid fixed screen
coordinates. Keep app semantics intact when adding accessibility/test hooks.

Wait for observable state: photo loaded, control value published, final render
completed, fonts loaded and layout settled. Use bounded waits with diagnostics;
do not use long fixed sleeps to hide races. Do not accept an in-flight drag draft
as the final image. Optional read-only readiness hooks must be documented and
must not bypass the control or alter rendering behavior.

Check computed properties and relationships (visibility, clipping, bounding-box
containment, hit-testing) before pixel comparisons. Use region-specific screenshot
comparisons with explicit tolerances and masks for genuinely dynamic content.
Keep references separate by OS/webview/theme/scale/renderer. Do not compare Linux
pixels to a Windows reference or automatically bless images from a failed run.
A named person/agent must inspect and explicitly accept new references, recording
that decision. Expected results and thresholds remain in the checked-in cases.

Distinguish pass, failure, blocked prerequisite and unsupported/skipped coverage.
Skipped or blocked required cases make the selected suite incomplete. Capture
all failing evidence; do not retry until green and discard the first failure.

## Implementation order and acceptance

1. Implement configuration validation, the app-only input boundary, isolated
   app state, desktop lock and cleanup. Validate a blocked run leaves the user's app and photos untouched.
2. Launch the visible app with its native driver. Implement startup and Exposure
   pointer drag/reset using a copied fixture and real engine rendering.
3. Produce the report and screenshots. Deliberately break a control's CSS or
   interaction in a disposable checkout and demonstrate a diagnostic failure.
4. Add slider input, panels, rail tools and undo/redo. Repeat a clean smoke run
   three times to identify instability; retain reports for every attempt.
5. Add mask editing, themes/scales and Windows. Document exact prerequisites and
   coverage gaps, including the manual native-pointer check and packaged webview matching.
6. Consider desktop CI and broader manifest coverage after local runs are stable.

Current smoke interface:

```sh
node verify/gui/run.mjs --config verify/gui/local.json --suite smoke
node verify/gui/run.mjs --config verify/gui/local.json --case exposure
```

The runner should default to a visible window and return nonzero for failures or
blocked required cases. Any future reference-accept operation must explicitly name
the source run and environment. Before calling the broader suite ready, have another agent follow the
checked-in guide without private conversation context and complete the remaining
scenario matrix. Do not infer full coverage from the initial smoke test.

## Verified scope

The initial smoke suite passed three consecutive visible runs on the ARM64
Wayland development VM using system WebKitGTK 2.54.2, and then passed with the
app alone on an empty workspace. Reports retain the earlier development failures.
A deliberately occupied desktop lock was verified to produce a blocked report
without launching another app. The boundary checks run separately with
`node --test verify/gui/support.test.mjs`; they supplement the visible tests.

The rail and reachable-slider cases are now implemented but await live
verification. Expanded panel/branch/mask cases await live validation. Windows automation,
approved reference baselines and deliberate application CSS fault-injection
validation remain outstanding. A smoke pass does not establish those capabilities or verify the
CI AppImage's bundled webview. On this VM GTK reported software rendering;
performance and GPU-renderer coverage are not established by these passes.

## Expanded control and regression cases

See [COVERAGE.md](COVERAGE.md) for commit-linked regression targets, verification
status and the complete control-area backlog. The generated [inventory.json](inventory.json)
contains expanded manifest declarations, including conditional/RAW-only controls;
it is an inventory, not a pass list. Regenerate using Node >= 22.18:

```sh
node verify/gui/inventory.mjs
node verify/gui/inventory.mjs --check
node verify/gui/run.mjs --list
```

These commands do not launch or interact with a GUI. Following the
authorization rules in `AGENTS.local.md` (authorized for the directed
commit/change; explicit approval otherwise), a single run may select:

```sh
node verify/gui/run.mjs --config verify/gui/local.json --suite regressions
node verify/gui/run.mjs --config verify/gui/local.json --suite controls
node verify/gui/run.mjs --config verify/gui/local.json --case module-options
```

New cases are implemented and require a passing live run before being marked
validated. Build the production app again before
running: `data-panel-id` and `data-control-id` are read-only observation attributes
on manifest panels and range widgets. They never bypass UI interactions.
The range walker visits mounted sliders in available panels, records disabled
controls as blocked, and captures changes and reset frames. It does not reach
hidden tabs/sections/module branches or establish every slider's image effect.
Use `--failure-screenshots-only` for long control batches on a space-constrained
machine. Assertions, measurements, and action logs still run, and failed cases
retain their screenshots. Use the default capture mode for screenshot workflows.
Module-options exercises preference selection, not every engine implementation.
Diagnostic screenshots require review and are not approved visual baselines.

## Generated control prerequisites

Generated cases select the module that owns each control. Mask module defaults
apply to newly created masks, so module-specific local cases create a temporary
mask after selecting the default, then remove that mask and restore the prior
default. Ordinary range cases exercise pointer changes, keyboard limits and
steps, typed clamping, cancellation and reset.

Contrast Equalizer values are SVG graph points. Their per-band cases select the
channel, focus the point through its pointer action, use Home to restore its
neutral value, and check arrow-key adjustment and exact value/pixel restoration.
The point remains a separately reported case in both global and mask scope.

Choice cases restore their initial selection. Profile selection excludes the
Load/Delete command entries, whose flows belong to the dedicated AgX preset
case; it retains installed profile options. Cases explicitly open their required
tool before finding its panels, so a previous case can leave another tool open.

## Memory admission check

Before setup and again immediately before starting the driver/app, the Linux
runner reads `/proc/meminfo`. It requires at least **4 GiB MemAvailable** and
**no more than 50% swap used**. Swap is not counted as available RAM. A machine
without swap can qualify on RAM alone. Missing or inconsistent counters block
launch. Reports retain both snapshots, thresholds and any blocking reason;
blocked launches return exit 1. No configuration override lowers these limits.

This is a conservative preflight, not a guarantee against later memory growth.
The expanded slider run on 2026-11-01 was interrupted by systemd-oomd while
exercising Shadows; its final report could not be written. Keep its screenshots
and engine log as incomplete evidence. It is not a suite pass. Investigating
runtime memory growth and adding per-process monitoring remain follow-ups.
Do not stop unrelated apps, drop caches or change swap automatically to qualify.
Check resources before workspace preparation where practical; every actual GUI
run still requires authorization per `AGENTS.local.md`, an empty workspace and
restoration afterward per local instructions.

The read-only check can be exercised without launching any GUI:

```sh
node verify/gui/memory.test.mjs
node --input-type=module -e 'import { availableMemory } from "./verify/gui/support/memory.mjs"; console.log(await availableMemory())'
```

## Expanded selections and fixtures

List cases without starting an app with `node verify/gui/run.mjs --list`.
Suites are `smoke`, `controls`, `regressions`, `crop`, `workflows`, `search`, `find`, and `inventory`.
`--suite all` selects most declarations, including cases with incompatible
prerequisites. Run `startup-restore`, `dng-thumbnail`,
`edited-culling-preview`, and `morfphoto-mirror` separately. Group the
remaining cases by compatible fixtures and profile setup.

```sh
# GUI commands: follow AGENTS.local.md authorization and workspace rules.
node verify/gui/run.mjs --config verify/gui/local.json --case crop-portrait --fixture portrait
node verify/gui/run.mjs --config verify/gui/local.json --case histogram-endpoints --fixture endpoints
node verify/gui/run.mjs --config verify/gui/local.json --case negative --fixture negative
```

The default `configured` fixture copies the configured photo. Synthetic choices
are `landscape`, `portrait`, `endpoints`, `negative`, `camera-a`, `camera-b`, `hostile` (markup in the file name and metadata, for `hostile-text`), and
`camera-missing`; the runner generates TIFFs inside its own results directory
using Python 3's standard library. These do not replace RAW, overlapping panorama,
slow-folder or isolated service fixtures. Missing prerequisites block the case.

## Durable evidence and memory diagnostics

The runner fsyncs `events.jsonl` and atomically checkpoints `report.json` before
launch and during cases. Abrupt termination may prevent the final Markdown
report; surviving screenshots do not prove case success. Inspect a run offline:

```sh
node verify/gui/recover.mjs verify/results/gui/RUN_ID
```

Every two seconds, memory events sample the owned driver/app descendants and
system pressure, with the current case. RSS totals can double-count shared pages;
PSS is recorded when available. Short-lived children may be missed. The sampler
checks the root process start identity to avoid attributing a reused PID.
The runner attempts to stop its own tree if available RAM drops below 1 GiB or
swap use exceeds 85%. This is best effort and cannot guarantee OOM prevention
or identify a crash cause. Admission still requires 4 GiB / at most 50% swap.

## Offline screenshot comparison

Evidence PNGs have adjacent JSON environment metadata. Review an app screenshot
and obtain explicit authorization before accepting a reference:

```sh
node verify/gui/visual.mjs accept --source verify/results/gui/RUN_ID/CASE/IMAGE.png --destination verify/references/gui/ENV/IMAGE.png --reviewer NAME
node verify/gui/visual.mjs compare --reference verify/references/gui/ENV/IMAGE.png --actual verify/results/gui/RUN_ID/CASE/IMAGE.png
```

Use actual evidence paths from the run. These commands do not launch a GUI.
Acceptance refuses overwrite. Comparison requires matching environment metadata
and an approved reference; its policy defines channel tolerance, changed-pixel
fraction, optional region and exclusion rectangles. It writes a diff PNG and
JSON summary next to the actual image. No references have been accepted yet.
Synthetic pixel tests prove the comparator detects a moved region; they do not
prove the suite detects a CSS regression in the real application.

## Non-GUI checks

```sh
node verify/gui/infrastructure.test.mjs
node verify/gui/memory.test.mjs
node verify/gui/support.test.mjs
node verify/gui/benchmark.test.mjs
python3 verify/gui/fixtures.test.py
node verify/gui/inventory.mjs --check
cd app && npm run build
```

These checks do not approve or replace a visible-app run. Rebuild the native
production executable before a future approved run using the new observations.

## Batch settings paste

`--case batch-paste` and `--case shift-range` (both in `--suite regressions`) require a JPEG fixture.
`--case jpeg-preset` also needs a JPEG fixture; the runner copies it to `preset-jpeg-1.jpg` and `preset-jpeg-2.jpg`.
`--case space-pan` needs a photo larger than the viewer at 2:1.
Before launch the runner makes three more copies in its own fixture directory:
two targets and one unselected control. The case applies Kodak Gold 200 at 35%,
copies Tone and Look through Copy Settings, selects two targets with a guarded
modifier click, and exercises Paste, whole-batch Undo and Redo. It checks the
selection/active photo, Exposure, look/amount, rendered pixels and both saved
sidecars, then reopens the second target and the unselected photo. It also
enables Auto on Paste, checks that both destinations save an edit,
and verifies that Undo restores the previous render and sidecar edits.
Inspection is read-only and limited to the app and this run's fixture sidecars.
The case uses only controls in the Immage webview.

## Calibrate roll

`--case negative-roll` (run alone) checks the Negative panel's "Calibrate roll"
button on a real roll. It needs camera-scanned color negative RAWs: set the
optional key `negativeRoll` in `verify/gui/local.json` to an absolute folder
holding at least five (see `local.example.json`). The runner copies five of them,
spread across the sorted list, without sidecars into its own fixture folder as
`roll-1` to `roll-5` and launches with `roll-1`; the originals are never opened.
Without the key or the files the case is blocked.

```sh
# GUI command: follow AGENTS.local.md authorization and workspace rules.
node verify/gui/run.mjs --config verify/gui/local.json --case negative-roll
```

The case drags a box along the film's outer edge, outside the sprocket holes
(image-relative x 0.40-0.60, y 0.075-0.095 of the uncropped frame) and over the photo area (x 0.22-0.78,
y 0.23-0.78), selects all five photos with guarded modifier clicks, checks the
"Calibrate roll (5 photos)" button, clicks it, and checks the activity bar with
Stop and the "Calibrated 5 frames" status. It then reads the five sidecars (the
run's own copies only): each must carry an enabled negadoctor entry with the same
parameters. One Undo must return `roll-1` to its own conversion and the others to
unconverted. The box coordinates fit one roll's border position; adjust them in
`specs/negative-roll.mjs` for another.

0.51.0 addition (fe459df4, not yet run): once the roll is calibrated, the Negative
tool button stays active and its panel stays open (the bug switched away).

## Moving photos by drag

`--case move-photos,move-copy` works with any fixture. Before launch the runner
lays out the run's own fixture folder: `move-a`, `move-b` and `move-c` as copies
of the fixture, `dest/inner/` to drop into, and `clash/` with an identical
`move-c` and a `move-b` that has one byte more. `move-photos` covers the
following:

- spring-opening a shut folder under the drag
- Esc during a drag
- a refused drop on the photos' own folder
- Cancel in the confirmation
- a move into `dest/inner`, after which it checks the moved file's SHA-256,
  the rated sidecar, and that no part files remain

`move-copy` drops two selected photos with Alt held. It checks the copy
confirmation (identical and clashing photos), uses Keep both for all, and
checks the numbered copy. Everything stays inside the run's fixture folder.
The confirmation is drawn by the app, so no native dialog is involved.

### Move options

Three further cases cover the confirmation's newer options. They passed live
on Linux on 2026-11-24 (`move-companions,move-subfolders` in one launch,
`move-menu-items` alone). They need no `--fixture`; the runner builds its own
files beside the fixture:

- `move-companions` copies a RAW from `benchmarking/corpus/` (three `pair-*`
  copies, each with a same-named JPEG from `app/sample/`), seeds
  `immage.stackPairs` in the isolated profile's `settings.json` and sets the
  File type filter to All RAW through Find. The confirmation's "Include the
  stacked JPEG, HEIF or ORI file" box must be unticked and only the raw and its
  sidecar arrive; ticking it plans again and both arrive; without the filter it
  is ticked. The case is blocked when the corpus has no RAW.
- `move-subfolders` drops a JPEG with an injected Exif capture date (2021-03-14)
  with Alt held, ticks "Sort into subfolders", checks the default pattern,
  hint and "Into 1 folder: 2021/03/14" example, types a pattern (Confirm should
  be disabled during the 400 ms debounce; a miss is recorded, not failed), then
  copies and checks the file and rated sidecar in `sort-dest/2021/03/14`.
- `move-menu-items` checks that Move to Folder... and Copy to Folder... are in
  the photo right-click menu and the Photo menu. It never clicks them: they
  open a native folder picker, outside the app-only boundary, so the picker
  flow stays a manual check. Run it after the drag cases or in its own launch.

## Export subfolders

`--case export-subfolders` passed live on Linux on 2026-11-24 and needs no `--fixture`. The runner copies two JPEGs
with injected Exif capture dates (2021-03-14 and 2022-11-05) beside the default
fixture, which has no capture date, and seeds the export destination
(`export-dest/` in the run's fixture folder) into the isolated profile's saved
export settings with "If a file exists" set to a unique name, so the native
folder chooser is never operated. The case opens Export, ticks "Inside a new
folder", types `{year}/{month}/{day}`, checks the "First photo" example, exports
every shown photo and checks on disk that the dated photos are in
`YYYY/MM/DD/` folders (the fixture, which has no Exif date, gets the file's own
date from the library) with no date folder outside the destination. It then
exports with `{year}/{camera}/{month}`, where no photo has a camera model, and
checks that the empty part is dropped, and finally with the plain name `Export`,
checking that every photo lands in `export-dest/Export/`.

## Renaming photos in the Library grid

`--case rename-photos` uses three disposable copies of the launch fixture. It
checks that an existing filename blocks confirmation, then renames one photo
and checks its bytes and XMP rating. It selects two photos, checks the photo
count and one filename example, checks that selection follows the new
names, and finds one renamed photo by its new filename.

## Recent library and culling workflows

The focused cases added for the 0.46.0 library changes are `move-photos`,
`move-copy`, `photo-filter`, `dng-thumbnail`, `startup-restore`, and
`grid-culling`, and `library-workers`. They use copied fixtures and an isolated profile. The DNG case
generates an unsupported main-image compression with an embedded TIFF preview;
the photo-filter case adds non-photo decoys beside the copied image; the
startup-restore case seeds only the test profile with a saved folder and photo
and launches without a file argument. `grid-culling` creates three extra photo
copies and drives fitted and full-resolution previews, navigation, Space-drag
panning, rating/reject/label shortcuts, keyword selection and Recent keywords,
the selected-photo context action, and double-click editing through actual
WebDriver input. Its context-menu selection subcheck is recorded as a failure:
WebKitWebDriver right-clicks a selected tile, but the app opens keywording for
one photo. The report records the target and selection before and after the
secondary click; manual confirmation is needed to separate app behavior from
the system WebKit driver. `library-workers` checks the 2-worker default, saves
6→2→6, then the following move-copy case passes with six workers selected.
The headless DNG verifier covers all EXIF orientations and edited-photo
behavior; the GUI DNG case verifies the visible fallback thumbnail only.

`culling-panel` also checks the Culling card's layout: Blur and Duplicate
detection are always-visible option groups (`[data-cull-section]`, not
`.culling-action` rows) and the card header has a Reset button, disabled at start.
`auto-cull` drives the Auto Cull UI in that card. The runner copies the fixture to
`cull-sharp-01..03` and blurs it with ffmpeg (`gblur=sigma=12`, one copy flipped and one inverted so neither joins a set of look-alikes) into
`cull-soft-01..02.jpg` (blocked when ffmpeg cannot read the fixture; use a JPEG,
PNG or TIFF fixture then). Two copies of a generated test pattern form a
second set so the shortcut can be tested across sets. The case checks that both option groups are visible
together and stay inside the card unclipped; that
Very accurate is `aria-disabled` but focusable, the line under the tier control names
the missing model with a Set up button, and clicking it does not select it (the isolated
profile has no CLIP model). It selects the Quick cull preset, then uses the
card's one Run (blur and duplicates together)
and requires the blurred copies to be suggested rejects, opens one in the lightbox's Compare view (soft
reject with the softest-area outline beside the nearest kept frame, both panes
drawn), and checks that X and P change only the cull decision and never the
library reject flag. Reset must ask first (changes exist), Escape cancels, and
confirming clears the plan, the badges and the options. A second Fast run
must group the sharp copies into one set; Compare shows the best beside a
suggested reject. Both panes draw detail-sized images at 100% zoom and have
separate decision controls. B makes the opened photo best, Ctrl+Enter marks the
set reviewed and opens the next one, and the drawer opens the same preview. Single view also offers
the Reviewed button with a forward arrow. A final Reset clears again. Detection waits up to 180 s per run.
Passed live with culling-panel in run 2026-12-09T04-27-57.484Z_e4e80db9_156cd49f.

0.51.0 addition (77963e38, 526edd36, not yet run): in Culling Preview the
decision buttons use the cull colors when pressed (computed background compared
with `--cull-keep` green, `--cull-reject` red, `--cull-best` yellow). The case
checks the Single bottom bar after the bar's Keep, the Compare panes of a blur
reject, and the Compare panes of a set after Keep, Reject and B (Make best);
unpressed buttons must not carry a cull fill.

`auto-cull-grid-position` adds 80 filler copies so the grid scrolls. It
scrolls the grid down, runs Auto Cull and checks that the grid stays where it
was with the review bar over it and no set open. It then closes the review with
the bar's X and Keep review for later, and checks that the first photo in view,
and its offset, match the position before the run.

`auto-cull-apply` adds two unstarred and two starred RAW+JPEG pairs from one
corpus RAW. The first starred pair also gets a valid corpus DNG named
`cull-star-01_raw-denoise.dng`, matching Immage's generated filename. The case
switches files in Single view, checks the selector in Compare, and stars the
JPEG members before planning. It verifies that the starred stacks stay kept
and that the DNG shares the RAW's review tile.

The case makes review changes with K in the lightbox and X in the By-set grid,
then applies the decisions. It checks the library's reject marks after
Apply, after closing the review, and after relaunching. Apply must report every
reject and skip no photo. The case requires a RAW and a valid DNG in
`benchmarking/corpus/`. The engine write is also covered by
`verify/reject-stars.py`.

Passed in run 2026-12-13T21-35-35.114Z_30df88ae_e636c1e3 on Linux ARM64
with system WebKitGTK 2.54.2, maximized on workspace 9 at 1706×915.

`auto-cull-sets` makes three sets of look-alikes (copies of the fixture and of
two generated patterns) and one single photo. Arranged By set, it drags a set
card onto another (target mark, Cancel, Escape, Merge, toast Undo, Ctrl+Z, do
not show again and the Preferences switch), drops a card on Not in a set, opens
a set's menu by right-click and by its ... button, and picks sets with
Ctrl+click to drag or merge them together. It also checks that picked cards are
outlined and that a right-click does not open the set, while Enter on the card
afterwards does. Passed in run 2026-12-23T02-38-50.994Z_390b2e2b_79c43ca9 on
Linux aarch64 with system WebKitGTK, maximized on workspace 9 at 2556×1252.

`auto-cull-set-marks` uses the same photos for **Tag each set** and **Color-label
each set** in the Apply dialog. It reads the sidecars and the grid's color dots
after each Apply, a keep or reject after Apply, and each Undo, with an older set
keyword on one photo and another photo rated after Apply.

`auto-cull-keywords` uses the same photos for Keyword keepers. `run.mjs` stores a
shipped word vector as each photo's Auto Cull embedding, so words are offered
without a CLIP model. It checks the rows and their ticked words, applies ticked
and typed words, and reads the sidecars after each Apply. Undo is taken from the
message, from More once the message is closed, and with Ctrl+Z. It then sets
**Language of suggested keywords** to German and applies the German word.

`slider-right-click` and `slider-right-drag` check that a right-press on a slider
never leaves the web view's own menu (Reload) unblocked: a right-click without
moving leaves Exposure unchanged, and a right-drag moves it. WebKit's menu is native, so a listener added after the app's reads
whether each `contextmenu` event ended prevented. Run each in a launch of its
own: WebKitWebDriver drops later presses after a right-button action.

`edited-culling-preview` checks the render-ahead of an edited RAW's culling
preview. The feature is RAW-only, so the runner ignores the configured fixture
and copies a RAW from the local `benchmarking/corpus/` (`P6060404.ORF`, else any
ORF/ARW/CR2/RW2; the case is blocked when there is none) as `ecp-a`, `ecp-b` and `ecp-c`,
launching with `ecp-a`. The case opens culling once (which stores the preview
size), edits `ecp-a`'s Exposure in the editor, moves to `ecp-b`, and polls this
run's `cache/app.immage/thumbs` folder, read from the Node runner, for a new
`edit-` file (up to 30 s). It then culls `ecp-a` from the grid and requires a
non-blank preview within 3 s and no further `edit-` file. Last it edits `ecp-b`,
presses G before the autosave (the photo stays open behind the grid), and
requires `ecp-b`'s `edit-` file and the same quick cull. Then it moves
`ecp-a`'s Exposure to -1, copies its Tone settings and pastes them onto `ecp-b`
and `ecp-c` (unedited). It requires both grid thumbnails to darken, new `edit-`
files for both (up to 60 s), then, back in the grid, a new `edit-` file for the
open `ecp-a` (the paste saved it too), and quick culls with no further `edit-` file, with
`ecp-b`'s culling preview darker than before the paste. Timings are recorded.
It runs alone, after startup, and is left out of `all`:
`node verify/gui/run.mjs --config verify/gui/local.json --case edited-culling-preview`.

`morfphoto-mirror` checks the local copy of the morfPhoto catalog against an
in-process fake server (loopback, bearer key `gui-mirror-key`, every request
logged). It needs `/mnt/mac` to be a 9p mount (the host share stands in for the
network share) and otherwise reports Blocked. The runner makes
`/mnt/mac/.immage-gui-test-<run id>/photos/` (three copies of the fixture at the
root, two in `2024/`) and a plain local twin beside the run's fixtures, seeds
both as library folders, and removes that whole scratch tree afterwards, on
failure and on signals (only a path under that prefix is ever removed). It also
starts its own `dbus-daemon --session` on a socket in a private temp folder and
`gnome-keyring-daemon --foreground --components=secrets --unlock` (empty password
on stdin) as its own children, and hands the app only that
`DBUS_SESSION_BUS_ADDRESS`, so saving the API key never reaches the user's
keyring; either daemon failing to start makes the case Blocked.
`morfphoto-prefs` gets the same private bus and keychain whenever it is
selected (including in `all`), because leaving its API key field saves the
key. The mirror case waits
for the 60 s sync tick twice, so allow about five minutes. It runs alone, after
startup, and is left out of `all`:
`node verify/gui/run.mjs --config verify/gui/local.json --case morfphoto-mirror`.

For a floating Hyprland test window, maximize each newly opened ws9 app window
only when its client is not already maximized. The maximize dispatch is a
toggle; do not send it repeatedly to an already maximized window. Confirm the
window geometry before interacting. The automation wrapper should restore the
original workspace and ws9 layout on exit.

`grid-zoom` remains a separate case: Ctrl+- easing is covered, while Ctrl+wheel
is blocked by WebKitWebDriver dropping the modifier from its wheel action. Do
not count that skipped half as GUI coverage.

## Folder menu

`--case folder-menu` works with any fixture and needs no layout. It
right-clicks the fixture's row in Folders and checks the three items. It
creates `Picks` in the run's fixture folder and `Picks/Inner` inside it,
checks both on disk, has a second `Picks` refused, and removes `Inner` from
the list while it stays on disk. Show in the file manager is checked as
offered only: clicking it would open another application. The case
right-clicks, so run it after any drag case or in a launch of its own.

## Scaling benchmark collection

The generic case has approved Linux ARM64 VM passes at DPR 1 and 2, and both
fractional draft variants passed at 125%:

```sh
# Follow AGENTS.local.md authorization and workspace rules for each GUI run.
node verify/gui/run.mjs --config verify/gui/local.json --case gui-benchmark
node verify/gui/run.mjs --config verify/gui/local.json --case gui-benchmark-screen
node verify/gui/run.mjs --config verify/gui/local.json --case gui-benchmark-whole
```

Each includes startup, opens Preferences → Performance, tabs to GUI benchmark →
Run and presses Enter. The app runs its own existing scripted workload. This is not a test of
WebDriver drag latency. `gui-benchmark` uses the fresh profile's defaults;
the other cases set **Drag drafts at the screen's scale** on or off through
its real checkbox with keyboard focus/Space. They block if that option is absent, including at integer
scales. No case changes compositor settings. Prepare output scale separately.

Use `--viewport WIDTHxHEIGHT` to require an exact logical inner window size
after startup and before subsequent cases, for example `--viewport 1979x1171`. This is a read-only
gate with a 30-second timeout, not a resize command. External authorized setup
must size only the dedicated test app. The runner records the requirement and
blocks the measurement if it is not reached; display/compositor changes and
restoration stay outside the runner.
Startup completes the tour and first photo before external sizing begins.
On a preparation failure, the runner retains a DOM/geometry observation and
app screenshot only if the previously verified main URL and handle still match.
The deferred gate passed at DPR 1 in run
`2026-11-02T15-20-43.128Z_ee28973_46f49c76` at 1979x1171 logical pixels.
An earlier attempt to size before startup completed failed; keep its report
`2026-11-02T15-16-10.106Z_ee28973_860de160` as preparation failure evidence.

The runner waits up to ten minutes for the app's saved-report status or error,
copies the report only from its own profile's benchmark folder into the case's
`benchmark.json`, and validates schema, nonempty phases, frame dimensions and
timings, unchanged before/after viewport/DPR and recorded visibility. It checks
that final fit pixels return to baseline. Raw reports survive validation failure.
For fractional cases it also verifies the recorded setting and effective draft
scale. It does not establish that viewport geometry stayed fixed between endpoint
observations. Keep the window unchanged throughout each run.

Use `python3 -I benchmarking/diagnose.py PATH/benchmark.json` for offline
analysis. Compare like configurations and logical viewport dimensions across
display scales, separating native pipeline costs, drag frames and release
frames. See [the investigation procedure](../../app/docs/dev/performance-tracing.md#wayland-fractional-scale-investigation).
VM results are approximate comparisons within that VM; shared host resources,
software rendering and virtual display timing prevent predicting native GPU or
NVIDIA performance. Animation callbacks do not measure compositor presentation.

Two approved collection attempts on the ARM64 VM passed startup but could not
reach Run using repeated WebDriver wheel input; the scroll position remained
at 180 pixels. No benchmark ran in either attempt. Keyboard navigation replaces
that path and passed in run `2026-11-02T15-05-22.535Z_ee28973_5104c5ed`
on Linux ARM64, Wayland DPR 2, system WebKitGTK 2.54.2. The run retained 805
samples and restored the photo pixels. Retain both failed reports; neither
is a performance measurement or proof of a user-facing scrolling defect.

The screen-scale case passed at 125% in run
`2026-11-02T15-34-27.864Z_ee28973_66140df8`, with DPR 2 and draftScale 0.625.
Its 1979x1171 logical viewport matched the integer baselines. External setup
used supported 3840x2160@60 because the earlier custom mode did not accept
125%; therefore absolute timings are not a controlled comparison against the
integer runs' display mode. A drafts-off comparison must keep the same
fractional output mode, refresh rate and floating test-window setup.
The drafts-off counterpart passed in run
`2026-11-02T15-40-01.172Z_ee28973_e7cc09e0` with the same supported output
mode/rate and logical app size. It confirmed screenScale false and draftScale 1.
These are one VM run per configuration, not repeatability or native-GPU evidence.

## Demo clip

The `demo` case records the announcement clip: a scripted tour of the layout
(auto-hide with a pinned right column, focus mode), Basic sliders, masks, the
contrast equalizer, panorama and HDR merge, presets, Film Simulation, the Zone
System and Print. It is evidence capture, not a feature check: it asserts
nothing, and a segment it cannot reach is recorded as skipped.

```sh
DEMO_PHOTOS=benchmarking/corpus/a.ARW,benchmarking/corpus/b.ARW \
DEMO_SEGMENTS=sliders,masks \
node verify/gui/run.mjs --config verify/gui/local.json --case demo
node verify/gui/demo-assemble.mjs verify/results/gui/demo
```

`support/recorder.mjs` takes webview screenshots through the run's WebDriver
session and logs the scripted pointer's path; nothing is injected into the page
and no desktop capture is used. `demo-assemble.mjs` runs afterwards with ffmpeg:
it draws a cursor and a click ring from the log, adds each segment's caption and
writes `immage-demo.mp4` (`--width`, `--fps`). Setup a viewer would not enjoy (Preferences, module
choices) runs with recording paused and is cut. `DEMO_PHOTOS` copies extra
photos into the fixture folder for the merge segment; `DEMO_SEGMENTS` retakes
only the named segments (`layout`, `focus`, `sliders`, `masks`, `equalizer`,
`merge`, `presets`, `film`, `zones`, `print`). Output goes to the ignored
`verify/results/gui/demo/`. The Film segment needs the spektrafilm data pack and
Print needs no profile for the tour. Like every GUI run, it follows the
authorization, workspace, and memory preparation rules above.

## AgX preset import

`node verify/gui/run.mjs --config verify/gui/local.json --case agx-presets`
runs the visible Profile > Load AgX Preset workflow. Set the config fixture
to a RAW photo before running this case. Before
launch, `support/agx-fixture.py` generates an AgX v8 user preset and two rows
that must be excluded (a builtin and a different module) in the run's isolated
darktable `data.db`. It never reads or changes the user's darktable database.

The case checks checkbox/Add enablement, cancel without changing the photo,
import and visible rendering, duplicate names, switching to a builtin and back,
the action spacer and labels, user-only deletion without changing the photo,
and the saved menu entries and photo after restarting only the test app with
the same isolated profile. Restart waits for the previous test app's engine and webview processes to exit,
performs fresh memory admission checks, and requires the original viewport to be
restored before comparing pixels. Maximize each restarted window too.
Evidence stays in the usual run directory. The case **passed** on Linux ARM64,
system WebKitGTK 2.54.2, Wayland DPR 2, maximized 1276x660 viewport, with the
sample JPEG: run `2026-11-08T23-06-46.100Z_3890fc3_2fe8198f`. Startup and Exposure
also passed in that run. It covers refresh, cancel deletion and deletion of the
last preset. Earlier failed runs are retained; the final run includes the
viewport/restart cleanup and Exposure scrolling fixes. Use a release app and
engine built from this change.
Native `.dtpreset`/`.dtstyle` chooser interaction remains a manual check;
`verify/agx-presets.py` checks file decoding headlessly.

The default-replacement extension also passed in run
`2026-11-08T23-16-29.185Z_3c1857f_6d3f975a` (Linux ARM64/system-WebKit, maximized 1596x840 at DPR 2).
Through Preferences, the test makes an imported preset the new-raw default,
checks that deletion requires an explicit surviving replacement, verifies that
cancel leaves the old default intact, and verifies the chosen replacement after
restart. Deleting the last user preset explicitly selects AgX Default.

## Assistant edits the open window

The `assistant-window` suite (specs/assistant-window.mjs) checks the MCP assistant editing the photo
open in the test window. Run `--suite assistant-window` or one `assistant-*` case. Every case runs
alone: it turns the Preferences switch on through the real control, then starts `immage mcp` of the
same binary through the runner's `t.spawnMcp`. That child gets the test app's isolated XDG folders,
so the only `window.json` it can find is the test app's, and the first call checks that
`photo_info` names this run's copied fixture. `support/mcp-client.mjs` speaks MCP over its stdio
(`mcp-client.test.mjs` tests it against a stand-in server, without Immage). The cases assert on the
webview: the Exposure slider, History rows labelled "Assistant: ..." and "(stopped)", the toolbar
indicator and the switch. The runner copies the configured fixture twice (a second photo,
`assistant-second.*`) and ends every `immage mcp` child it started. Cases that act while a call runs
(Auto tone) wait for the assistant's own History row, then act, and are Blocked if the call always
finishes first. `assistant-hidden` uses WebDriver's Minimize Window and is Blocked when the
compositor does not hide the window. COVERAGE.md lists what stays manual.

`assistant-mask`, `assistant-mask-refused` and `assistant-mask-ai` (specs/assistant-masks.mjs, in the
same suite) check the mask tools. The last needs
`build/ai-models/mask-object-sam21-small`, which the runner copies into the test profile, and is
Blocked without it. `mask-reset-sliders` (specs/mask-menu.mjs, no assistant) moves a mask's sliders
again after Reset Mask Adjustments; it has not passed yet (its Undo check fails).

## Match Camera

`node verify/gui/run.mjs --config <config with a RAW fixture> --case match-camera`
picks **Basic › Profile › Match Camera**, checks that the picture changes and the
sliders stay, and takes it through undo, redo, an Exposure change and another
profile. It then sets Match Camera under **Preferences › New Photos › Profile**
and opens a second copy of the photo for the first time. Runs alone.

## AgX presets saved in Advanced mode

`node verify/gui/run.mjs --config <config with a RAW fixture> --case agx-own-presets`
checks issue #161 in the visible app. It saves an AgX preset (Contrast 4) from
the AgX card's preset menu in Advanced mode, then in Simple mode checks that
**Basic › Profile** lists it under **My Presets** with a user value and that
**Delete AgX Preset** stays disabled for it. It picks **AgX Default** and then
the preset, and compares the render with the look the preset was saved from.
Last, it deletes the preset from the card's menu and checks that the Profile
menu drops it, while the photo keeps its look and shows the preset as deleted.
The reset of a new-photos default whose preset was deleted is covered by
`verify/agx-profiles.test.mjs`.

## Running the whole registry

A full clean run is many launches, not one. Cases that leave app state behind
need their own launch or an ordering rule; a case that fails only after
another case in the same launch is an ordering effect, so rerun it alone:

- `menus` makes a virtual copy and leaves it open, so run it last or alone
  (`color-range` restarts the app on the original file and then finds no mask).
- `negative`, `negative-steps` and `negative-profile-memory` each leave the negative photo
  converted, so whichever runs second in a launch fails: give them a launch each.
- `panel-scroll` needs a launch of its own (it asserts Presets opens at its
  top the first time); `native-reset` must not follow `module-options`, which
  leaves another Contrast backend selected.
- `large-folder` (30,000 photos) and `grid-return-reading` (10,000, then
  20,000 more) each need a launch of their own: their folder slows every later
  case, and `grid-return-reading` looks for its photos at the end of the grid,
  where other cases' photos sort instead.
- `metadata-labels`, `italian-screens`, `japanese-screens` and
  `portuguese-screens` set the interface language for the whole launch, so
  give them a launch each.
- `splash` asserts the window keeps its 640x427 size, which a maximized test
  window on a tiling desktop does not; run it on a floating window.
- Fixture groups: the default JPEG; `--fixture portrait|negative|endpoints|camera-a|hostile`
  for `crop-portrait`, `negative`/`color-profiles`/`negative-profile-memory`,
  `histogram-endpoints`, `camera-body` and `hostile-text`; a raw as the config's
  `fixture` for `control-detail-*`, `control-lens-hp_enable`, `crop-auto-straighten`,
  `lens-pick` and `lens-profile`; the hot-pixel DNG for `control-lens-hp_strength`
  and `control-lens-hp_threshold`.
- 0.52.0 cases that must run alone (after startup): `edit-in-refresh`,
  `edit-in-plugin-prefs`, `edit-in-plugin-add`, `edit-in-program-choosers`,
  `library-index`, `local-search-index`, `thumbnail-backgrounds`,
  `preset-error-copy`, `job-notices`, `heal-native-forms`, `export-dng` and `export-hdr` —
  each seeds profile state, its own fixtures or time-dependent notices that
  other cases would disturb.
- `heal-eyedropper` runs alone (after startup): it ends with a right-click, after
  which WebKitWebDriver loses presses on the photo.
- Each launch writes about 8 MB per case; after confirming no test process is
  alive, clear finished runs' `fixtures/`, `profile/` and `home/` when disk is
  short. Keep reports, logs, events and screenshots.

## 0.51.0 additions to existing cases

All of these passed live on Linux on 2026-12-14 (77ace8d3).

- `advanced-named-instance` (49d7d444, new case in `specs/advanced-instances.mjs`,
  suite `release-0510`): in Advanced mode, delete B&W's Color calibration and
  Detail's Diffuse or sharpen cards, add each back with Add module and delete it
  again (Delete must be enabled and the card must go both times), then Undo. The
  same for a gradient mask's Exposure card with Remove from mask. Whether Delete
  is enabled on these first named instances is read from the commit message.
- `lens-pick` (120b8b69, `specs/lens.mjs`): the Correction method control
  (`lens_method`) is shown, and the Auto label is either `Auto` or `Auto: name`,
  with an optional "(no profile for this camera)" suffix. The raw fixture's camera
  has a profile, so the no-profile message itself is not forced.
- `engine-restart` (fe87f665, `specs/engine-restart.mjs`): after the existing
  checks, a gradient mask with a raised Exposure is made, saved, and the engine is
  killed again through the runner's `killEngine`; the photo must reopen with the
  mask listed, its Exposure kept, the canvas rendered with the masked edit, and no
  error status.

## 0.52.0 coverage integration

Run them with `node verify/gui/run.mjs --config verify/gui/local.json --case
<name>` (each alone case after `startup` only). `liveValidated` and the
verification text in `suites.mjs` record only retained passes; see `COVERAGE.md`
for current status and the retained 2026-12-19 app-side failures. The following
focused cases have passed: `edit-in-plugin-add`
(2026-12-23T01-05-39.647Z_4dc69a89_f34dc78e), `local-search-index`
(2026-12-19T05-21-56.361Z_70ec8fa1_4dee71b7), `preset-error-copy`
(2026-12-19T05-20-33.717Z_70ec8fa1_7ccfaef0), and `job-notices`
(2026-12-19T05-21-11.469Z_70ec8fa1_91d4a7a1). These focused passes are not a
full-matrix result.

### Edit In programs (specs/edit-in-plugin-prefs.mjs, specs/edit-in-program-choosers.mjs, specs/edit-in-refresh.mjs, specs/edit-in-choice.mjs)

- `--case edit-in-plugin-prefs` runs alone with an isolated HOME and profile:
  the case seeds the isolated profile's `plugins.json` between restarts and
  writes launch-recorder scripts into its own fixture folder, so any fixture
  works and application discovery never scans the real HOME. It covers the recognized
  PhotoCraft, Macro Studio and DxO PureRAW cards, defaults and offered modes,
  Reset to preset, the four custom strategies, chooser previews, persistence
  and removal. Native application/result folder choosers and real external
  editors are not driven; the Helicon preset card is unavailable on Linux.
- `--case edit-in-plugin-add` runs alone with an isolated HOME: the runner
  creates `<run>/home` and launches the app with `HOME` pointed at it (next to
  the XDG overrides), and the case fills `.local/bin` and `.local/share/applications`
  with a recognized `photocraft` executable and `.desktop` recorder candidates.
  Linux discovery only; without the isolated HOME the case reports Blocked.
  Passed in run 2026-12-23T01-05-39.647Z_4dc69a89_f34dc78e.
- `--case edit-in-program-choosers` runs alone: the runner calls
  `programChooserFixtures` (exported from the spec), which copies three
  distinct corpus RAWs plus a layered TIFF, writes four launch recorders and
  seeds eight programs in `plugins.json`; the case throws Blocked naming
  anything missing. An optional >268 MP photo copied as `huge.tif` enables the
  large-render confirmation section. Recorders stand in for real external
  editors; successful external rendering/return is not claimed.
- `--case edit-in-refresh` runs alone with the same layered-TIFF launcher
  fixtures as `edit-in-choice` (the runner now also makes `alias.tif`, a
  symlink, and `hardlink.tif`) and requires ImageMagick (`magick`) to build the
  atomically replaced result TIFF.
- `--case edit-in-choice` (expanded) uses those symlink/hardlink/read-only
  fixtures for the shared, symlinked, hardlinked and read-only TIFF refusals.
- `--case import-backup` (specs/import-backup.mjs) is toggle/select smoke
  coverage of Import > Destination > Also copy to a backup folder with any
  fixture: the native folder chooser, the actual backup copy and the canImport
  `backupRoot` term are not asserted (manual or headless).

### Library Index and Find over the index (specs/library-index.mjs, specs/local-search.mjs)

- `--case library-index` runs alone on a fresh catalog: the runner calls
  `libraryIndexFixtures`, which makes disposable small folders and 100,000 hard
  links in a second seeded root, and seeds `immage.library` with the fixture
  folders. Local indexing only; the Immich-mapping drive-away variant
  (`library-index-away`) is excluded from this integration and is not seeded.
- `--case local-search-index` runs alone with a JPEG fixture: the runner calls
  `libraryIndexSearchFixtures`, which makes the never-opened `index-only/`
  subfolder with one good copy and two corrupt-header copies judged by their
  valid XMP sidecars; the case adds the folder to the index through the Folders
  row UI itself. The Immich merge half of fe8202b0 is excluded. Passed in run
  2026-12-19T05-21-56.361Z_70ec8fa1_4dee71b7.

### Statistics (specs/statistics.mjs)

`--case statistics` with any JPEG: the runner calls `statisticsFixtures`, which
makes 12 varied-EXIF photos (requires `exiftool`) and 36 filler copies. Covers
the right-hand Library header button, chart rendering, maker cross-filtering,
Open N in grid, Back to Statistics, Done/Escape and the results-bar close
button, previous-folder restoration, and on-demand top-image thumbnails. The
Accelerator thumbnail path needs the morfphoto-mirror fake-server pattern and
is not covered.

### UI interaction cases (specs/ui-interactions.mjs)

Any fixture unless noted; Linux WebKitGTK only.

- `--case segmented-aria` (a8156d6f): SegmentedControl tablist/radiogroup
  roles, selected/checked states, aria-controls, roving tabindex and real
  arrow-key navigation in Tone Curve and Preferences.
- `--case focus-rings` (8c812b9c): the unified `:focus-visible` ring, computed
  2px outline and theme focus color inside the Preferences focus trap.
- `--case hit-targets` (8c812b9c): at least 24px computed hit areas and
  hit-testing throughout their computed shapes for the histogram clipping,
  module switch, Preferences help and Advanced card reset/menu icons, plus
  visible text-rectangle overlap checks through `support/formatting.mjs`.
  Passed at HEAD 2e68bb78 in run
  2026-12-19T07-44-24.640Z_2e68bb78_4f4d5e54. Rounded outside-shape samples and
  clipped Highlights/Advanced labels are recorded separately.
- `--case keyboard-readout` and `--case curve-keyboard` (c7ff144b): slider
  readout Enter/Space typed entry, rendered Exposure change, Delete/Backspace
  reset and Escape cancellation; point-curve focusable points, aria-valuetext,
  arrow and Shift+arrow movement, Delete removal and reset.
- `--case modal-focus-trap` (609e8740) and `--case tooltip-escape` (59eaee72):
  shared modal ARIA, initial focus, Tab trap, Escape close and focus
  restoration; tooltip-first Escape leaves Preferences open, a second Escape
  closes it.
- `--case thumbnail-backgrounds` (4e27afe5) runs alone (the runner makes three
  `thumb-bg-*` copies): distinct computed unselected/selected/active
  backgrounds and the selected inset ring.
- `--case preset-error-copy` (65a89a14) runs alone: the case makes the isolated
  runtime directory read-only to drive a real save failure and restores it in
  `finally`; it asserts the clarified "Could not save or load presets" status.
  Passed in run 2026-12-19T05-20-33.717Z_70ec8fa1_7ccfaef0 with `Permission
  denied (os error 13)`. The earlier malformed-load fixture was blocked because
  its notice expired during startup and is not claimed as passed.
- `--case job-notices` (b64120e5) runs alone: the runner seeds an isolated
  export destination; a real completed export must produce a role=status
  notice with no OK button that fades on the real timer and is removed after
  the 400 ms fade, and the exported file is verified. Passed in run
  2026-12-19T05-21-11.469Z_70ec8fa1_91d4a7a1.

### Advanced card cases (specs/lab-cards.mjs)

`--case colorcalibration-cat` and `--case lowlight-curve` (ef0fe43a) need a
color fixture and require no card-text overlap or clipping through
`support/formatting.mjs`. CAT passed at HEAD 2e68bb78 in run
2026-12-19T08-03-47.183Z_2e68bb78_a91b5071 with chroma 300 and
`overlaps: []` / `clipped: []` in both formatting states. Lowlight passed in run
2026-12-19T07-06-05.236Z_2e68bb78_da5dc933 with initial radius 1/6 and the same
empty formatting results. `--case colorcorrection-grid` checks grid editing and
rendering rather than tab formatting; it passed in run
2026-12-19T08-07-04.609Z_2e68bb78_19cecd2a. Clipped Highlights/Advanced labels
in other panels remain recorded separately.

### Export format probe (support/export-formats-probe.py)

`--case export-dng` runs alone and compares the visible formats/depths with the
exact engine `export_formats` reply. The runner starts an isolated headless
engine through `verify/gui/support/export-formats-probe.py` (bounded requests,
no GUI, no user photo). Two launches cover the distinct saved-settings
branches:

```sh
node verify/gui/run.mjs --config verify/gui/local.json --case export-dng --export-fallback format
node verify/gui/run.mjs --config verify/gui/local.json --case export-dng --export-fallback depth
```

The first proves an unavailable saved **format** falls back to JPEG; the second
proves an unavailable saved **depth** keeps its format and selects the first
offered depth. Saved settings are not rewritten. If the engine reply proves no
candidate for the explicitly requested branch, the run is Blocked rather than
claimed as passed. Settings only; no export is written.

### Heal native forms (specs/workflows.mjs)

`--case heal-native-forms --fixture retouch-native` runs alone. The runner
calls `verify/gui/support/retouch-native-fixture.py`, which generates a
1200×800 TIFF beside a darktable-native XMP with imported circle, brush,
ellipse and path Retouch forms. The generator headlessly verifies all four
forms, projection, write preservation and non-vacuous render regions before the
GUI case checks that Basic edits preserve the native sidecar forms. Fixture and
runner integration are complete; the GUI run is still pending and not passed.

### Scope exclusions

Tethering and Immich integrations are excluded from this integration, and
`library-index-away` (the Immich-mapping drive-away variant of the Library
Index case) is not in scope.
