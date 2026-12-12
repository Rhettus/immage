# Preferences

Open **Preferences** with ⌘, or the gear at the bottom of the rail. Changes
apply as you make them; **Done** closes the window.

Rows use short descriptions. Hover over the **?** beside a setting or focus it
with Tab for the full explanation. Escape dismisses the help without closing
Preferences. Warnings, current values and restart notices stay visible.

![Preferences, General tab](images/preferences-general.png)
<!-- screenshot: Preferences > General -->

## Where settings are kept

Everything you set in Immage is saved in one file, `settings.json`, in the app
data folder:

| Platform | Location |
| --- | --- |
| Linux | `~/.local/share/app.immage/settings.json` (or `$XDG_DATA_HOME/app.immage/settings.json` when `XDG_DATA_HOME` is set) |
| macOS | `~/Library/Application Support/app.immage/settings.json` |
| Windows | `%APPDATA%\app.immage\settings.json` |

Development builds use `build/app-runtime/settings.json` in the checkout.

The file holds your preferences, library folders and the last photo in each,
panel layout and sizes, export and print settings, themes, the tour and splash
state, and the performance HUD. It is kept apart from the web view's own
storage, so it survives a reset of that storage. To keep it with your presets,
looks and keywords, use **Backup** under General (see [Backup](#backup)), or
copy the file while Immage is closed.

Immage loads this file before opening its windows, so saved preferences are
available on the first screen. Changes such as the interface language and the
Quick start guide's **Don't show again** choice are saved for the next launch.

On the first start of this version, Immage copies settings from the web view's
storage into `settings.json`. That storage is left as it was, so an older
version of Immage still finds its own settings.

Edit `settings.json` only with Immage closed. Immage writes its settings while
it runs and overwrites any change made to the file during that time. If the
file is damaged, Immage moves it aside as `settings.json.corrupt-<time>` and
starts with default settings. To start with defaults on purpose, see
[Troubleshooting](troubleshooting.md#resetting-settings).

## General

**Editing**

- **Editing mode**: **Simple** (the default) shows Immage's sliders.
  **Advanced** keeps Adjustments' groups and adds a Technical group and a
  module search, for darktable's own modules. Changing it does not change the
  photo or its edits. The Advanced mode button at the top of each right-hand rail panel
  switches the same setting. See [Advanced mode](advanced-mode.md).

**Workspace**

- **Language**: the interface language, or **System default**. Immage
  chooses the first supported language from the system’s language preferences
  at startup, with English as the fallback. Choosing a language explicitly
  overrides the system setting. Changes apply on the next launch; **Relaunch**
  saves the current photo and restarts Immage. English, French, German, Italian,
  Japanese, Portuguese and Spanish are bundled.
  Translations include menus, Preferences, editing fields, library tools,
  status messages, dialogs, export and print settings. Remaining untranslated text falls back to English. Advanced
  module terminology comes from the pinned darktable translation catalog.
- **Theme**: choose a built-in theme from the swatches, ordered by window
  background from darkest to lightest. The order is **Dark** (the default),
  **Graphite**, **Slate**, **Warm Ash**,
  **Darktable Grey** (the `darktable-elegant-grey` palette),
  **Classic Grey Balanced**, **Soft Grey** and **Light**. Imported themes
  appear after the built-in themes.
  Below the swatches, the selected theme name sits alongside aligned icon
  buttons for **Import theme…**, **Export**, and **Delete**. The
  interface changes immediately, including the cards around Texture, Clarity
  and Advanced modules, and remembers your choice. Editor dropdowns such as
  Profile and White Balance use the theme’s inset color. **Import theme…**
  loads a JSON theme and selects it after it is saved. An imported theme with
  the same name as an existing one is given a numbered name. **Export**
  saves the active theme (built-in or custom) as a JSON file, so you can back
  up a theme or use any built-in theme as a starting point. **Delete** removes
  the selected imported theme and returns the interface to Dark; for built-in
  themes, the delete button remains visible but disabled, as built-in themes
  cannot be deleted.

  A theme file is UTF-8 JSON no larger than 64 KiB. It must contain exactly
  these top-level fields: `version` (the number `1`), `name` (1–80 printable
  characters), `colorScheme` (`"dark"` or `"light"`) and `colors`. `colors`
  must contain every token below, each with a six-digit `#RRGGBB` color; extra
  fields or tokens, missing tokens, and other color formats are rejected.
  Immage does not check contrast, so choose colors that keep text and controls
  readable.

  Download the [JSON Schema](themes/schema.json) for editor validation or the
  [editable theme example](themes/example.json) to use as a starting point.

  ```json
  {
    "version": 1,
    "name": "My Theme",
    "colorScheme": "dark",
    "colors": {
      "window": "#0e0e0e",
      "panel": "#181818",
      "card": "#1f1f1f",
      "inset": "#262626",
      "hover": "#2a2a2a",
      "text": "#f0f0f0",
      "text-2": "#a3a3a3",
      "text-3": "#6b6b6b",
      "track": "#2e2e2e",
      "thumb": "#f5f5f5",
      "accent": "#ffffff",
      "border": "#333333",
      "on-accent": "#111111",
      "focus": "#a3a3a3",
      "error": "#ef7777",
      "success": "#78bb87",
      "graph-bg": "#181818",
      "graph-grid": "#262626"
    }
  }
  ```

- **Canvas**: what is behind the photo, in full screen preview too.
  **Dark**, **Neutral Gray** to judge tones without a dark surround, or
  **White** to see the photo as on a print. L steps through them.
- **Overlay color**: the color a mask's overlay and the heal brush's stroke
  are drawn in over the photo: **Yellow**, **Red** or a color of your own.
- **Overlay opacity**: how solid the overlay is where a mask is fully
  selected, from 10% to 100% (55% by default); a feathered edge fades out
  from there. **Reset** restores the default.
- **Guide color**: the color of the lines drawn over the photo: the crop
  frame and its grid, the straighten line, Transform's grid and guides,
  the vignette's guides and a mask shape's outline. **White**, **Yellow**,
  **Red** or a color of your own. Each line has a thin dark edge, so even
  white shows on a light photo or a White canvas.
- **Focus mode**: opening a panel closes the others; ⌥-click opens one
  alongside. On by default.
- **Auto-hide panels**: the side panels and filmstrip slide away when the
  pointer leaves them, and back at their edge: the rail, or the window's
  bottom edge below the toolbar. A pin keeps one open.
- **Scroll adjusts sliders**: off by default, so scrolling over the panels
  only scrolls them and an edit can't change by accident.
- **Scroll amount**: appears when scrolling adjusts sliders; sets how far each
  wheel click moves a slider as a percentage of its range.
- **Open generated photos**: automatically opens HDR merges, panoramas, AI
  denoise results, positive exports and the first plugin result for editing.
- **Generated positive format**: losslessly compressed DNG (16-bit float,
  default) or TIFF (32-bit float) for **Export to Library** in the Negative
  and Film Simulation panels. The DNG and TIFF buttons beside that button set
  the same thing.
- **Warn before converting a negative**: show which Basic tools a converted
  negative turns off when opening the Negative panel.

**Map search**

- **Place search**: optional Geoapify search for the Location map. Add a key
  here and choose **Save**; it is stored in the system keyring and never shown
  after saving. Enter and save another key to replace it, or choose **Remove**.
  Search results move the map but do not set photo coordinates. Place the pin
  and choose **Apply** to save a location. Map tiles and manual pin placement
  work without a search key.

**Library**

- **Stack RAW+JPEG pairs as one photo**: a raw and the JPEG, HEIF or OM
  System .ORI of the same name show as one. Stacked thumbnails can be
  expanded and collapsed from their format badge in Grid view or the filmstrip
  to inspect or edit either file.

**Smart search (CLIP)** (below Library)

The optional CLIP model that lets Find search by what is in a photo.

- **CLIP model (optional)** downloads about 608 MB of matched model and tokenizer
  files from Hugging Face only when you press **Download or repair**. Valid local
  files are checked and reused. **Cancel** stops further download work after the
  current network read returns; a stalled read times out after a minute.
  Until the model is downloaded (and without Immage Accelerator CLIP or an Immich
  connection), Find searches file names only and **Show more like this** is not
  offered; both appear when the download finishes or Preferences is closed.
- **Model check** tests both CPU inference towers using a test prompt and a
  synthetic image, with the time including model loading. It requires verified
  model files and resumed background work. It does not upload photos or test
  the relevance of search results. Model downloads have their own Cancel button
  and are independent of Pause.

Per-folder CLIP precedence is **Immage Accelerator**, then **Immich**, then **local CLIP**.
Folders already served by Immage Accelerator or Immich CLIP skip local CLIP background
analysis (including edited photos and virtual copies). Immich folders fall
through to local CLIP automatically if the Immich server stops answering.
While Immage Accelerator is set up, Immage never analyzes photos in the Immage Accelerator folder
or on any other network drive itself, even when the Immage Accelerator server is slow or
not answering. Their Smart search comes from the Immage Accelerator server, and photos
on drives in your computer are analyzed as before.

While CLIP analyses your photos in the background, Immage's performance is
impacted because the analysis uses the CPU. Pause background work under
Preferences > Performance > Local photo cache to stop it.

**AI models** (below Smart search)

The optional models Auto Cull's focus and eye checks use. They run on this
computer, nothing is uploaded, and nothing downloads until you press
**Download** and confirm. A summary line shows how many packs are installed and
the space they take (**Show folder** opens it).

- **Faces (YuNet + SFace)** (about 39 MB, Apache-2.0): finds the faces in a
  photo. A download opens a dialog naming what is fetched, from where, its size
  and license; the files are checked against known checksums. A pack can be
  **Cancel**led and **Resume**d, **Check files**d, **Repair**ed (only the failing
  files download again) or **Remove**d. Cancel stops a download while it is
  still preparing the files. If installation has already started, let it finish
  and then use **Remove**. Removing the model keeps your existing
  cull results. In the Faces download and removal dialogs, Tab stays in the
  dialog and Escape closes it. Auto Cull uses the model for **Subject focus**
  on faces and as the first step of **Closed eyes**.
- **Select Subject (BiRefNet lite)** (about 224 MB, MIT): outlines the main
  subject. It is the model of the editor's Select Subject and Select Background
  masks, which download it the first time you use them, and of **Subject focus**
  on photos without a face. Auto Cull never downloads it.
- **Eye state (OCEC)** (about 0.5 MB, MIT): tells whether the eyes of a face are
  open or closed. It is the other model **Closed eyes** needs.

**Auto Cull** (below AI models)

- **Learn from my reviews** (experimental, off by default): when you mark a set reviewed in
  the Auto Cull review, Auto Cull keeps the measurements of its frames (the
  sharpness numbers, tone and subject size) and which frame you left as best.
  It keeps numbers only, no photos, names or paths, on this computer, and
  running a folder again does not forget them. A set you looked at and changed
  nothing in counts as agreement; a set you did not mark reviewed teaches
  nothing. After 40 reviewed sets Auto Cull tries to rank the frames of a set
  the way you do, and uses that only if, on sets it was not trained on, it
  picked your best frame clearly more often than the built-in ranking. The line
  under the switch says where this stands, with those counts. A frame ranked
  this way says so in its **Why** list. **Forget** deletes what was kept; the
  switch turned off stops both keeping and learning.

**Startup**

- **Quick start guide**: the short tour when Immage opens.

### Backup

**Backup** in Preferences > General has two buttons. Both work on one .zip
file that you choose.

**Back Up…** saves the parts you choose, each listed with its size. Only the
parts that exist are offered:

- **Preferences & library**: all of your settings, the same as in
  `settings.json`, and your Find saved filters.
- **Edit presets** and **Export presets**: your Develop and export presets.
- **Looks**: the looks in your looks folder, counted with their size.
- **Edit In plugins**: your plugin list.
- **Keywords & darktable data**: keywords, saved Advanced module presets,
  and other darktable library data.

The file is named **Immage Backup YYYY-MM-DD.zip** by default. Photos and their
XMP sidecars are never included: they are your files, so back them up with your
photos. API keys for Immich, Immage Accelerator, and map search stay in the system
keychain and are not in a backup, so enter them again on another computer.

**Restore…** opens a backup. It shows the date and the version of Immage that
made it, and lists only the parts the backup holds. Choose the parts to
restore:

- The chosen parts **replace** the current ones; parts you do not choose are
  left alone.
- Before anything is replaced, Immage keeps copies of the current files in
  `backups/pre-restore-<date-time>/` in the app data folder (the same folder as
  `settings.json`). The three newest copies are kept, so you can undo a restore
  by putting the files back with Immage closed.
- A backup made by a newer Immage shows a warning. A backup in a format this
  version cannot read is refused with a message to update Immage.
- A backup that is damaged or holds unexpected files is refused, and nothing
  is changed.
- After a restore the window reloads. Restoring **Keywords & darktable data**
  also restarts the photo engine. Restored darktable memory and GPU settings
  take effect when the engine next starts.
- **Edit In plugins**: the programs the plugins open are not restored, so a
  backup cannot choose a program for Immage to run. A plugin that is already
  set up on this computer keeps its program. Any other plugin in the backup is
  listed without one, so choose its program again under Plugins (see
  [Edit In](edit-in.md)).

## Performance

How fast the photo responds while you edit, and the memory and disk
Immage keeps to make it so.

**GPU**

- **Edit on the GPU**: renders the photo on the graphics card while you
  edit. Exports and the whole-photo render behind the viewer use the
  graphics card either way; turned off, edits stay on the CPU. A change
  applies once Immage restarts. The line below the name says which graphics
  card photo processing is using, or that none was found and the CPU does
  the work. If the graphics card fails repeatedly, darktable stops using it
  until Immage restarts, and the line says so.
- **AI upscaling**: the graphics card AI upscaling at export runs on.
  **Automatic** picks the first one found. When there is none it can use,
  AI upscaling isn't offered. This list is separate from **Edit on the
  GPU**: AI has its own GPU support, and current Linux builds run AI on the
  CPU only, so the list is empty there even when edits and exports use the
  graphics card.
- **Device**: which graphics card AI upscaling uses, when there is more than
  one.

Photo processing uses the graphics card through OpenCL, from the drivers
installed on your computer. On Linux, if **Edit on the GPU** reports no
graphics card, check that the OpenCL loader and your card's OpenCL driver
are installed. On Ubuntu and Linux Mint with an NVIDIA card these are the
`ocl-icd-libopencl1` package and the `libnvidia-compute` package matching
your driver; `clinfo -l` should list the card. **GPU check**, below, also
names the graphics card it ran on.

On Linux with an AMD graphics card, Immage uses AMD's ROCm OpenCL driver
whenever it is installed, and leaves Mesa's RustiCL driver off so the card is
not claimed twice. Without ROCm, RustiCL is used when it is installed.


**Interface rendering** (Linux)

Official Linux AppImages bundle WebKitGTK and JavaScriptCore 2.54.2 and
keep the Ubuntu 22.04 runtime baseline, including Linux Mint 22.x. The bundled
webview retains video and audio support; MPEG-TS and WebRTC are not enabled. GUI benchmark
reports record the running WebKitGTK version; use a new build when comparing
renderer behavior after upgrading. On Wayland, **Drag drafts at the screen’s
scale** sizes reduced drag previews for the compositor’s actual fractional
scale (for example, 125%), and **Fit frames at the screen’s scale** does the
same for the settled Fit frame. GTK 3 still draws the window, and frames of a
zoomed-in photo, at the next integer scale (200% at 125% or 150%), which can
increase rendering and presentation time. Using 100% scaling or `GDK_BACKEND=x11` can reduce this overhead;
performance depends on the system.

The AppImage also carries private copies of `libstdc++.so.6` and
`libgcc_s.so.1` for Immage's photo-processing engine and bundled libraries.
Bundled WebKitGTK uses the same files through AppDir symlinks, without a second
copy. This lets the AppImage run on supported hosts whose system C++ runtime is
older. The AppImage still uses the host's glibc. When the launcher selects
system WebKitGTK, that webview and its dependencies come from the host.

Starting with 0.41.1, normal AppImage launch handles the resolved NVIDIA/X11
startup issue automatically: the launcher chooses the WebKitGTK installed by
your distribution when it detects X11 and a loaded NVIDIA driver. Wayland, other GPUs and uncertain
backend selections use WebKitGTK 2.54.2 included in the AppImage. The system
version depends on your installed packages; the launcher does not require or
select a particular older release such as 2.52. The host must provide compatible WebKitGTK,
JavaScriptCore, GTK dependencies and matching helper processes; automatic mode
falls back to the bundle if its startup checks fail. On the NVIDIA/X11 system
path, the launcher also disables WebKit's GBM rendering path by default. Manual
testing confirmed the updated automatic launcher works on the reported
Mint/X11/NVIDIA and Ubuntu/Wayland systems. The earlier Mint test also confirmed
fast launch with NVIDIA selected when GBM was disabled. Results on other
hardware may vary.
Replace `Immage.AppImage` below with your downloaded filename. Close Immage
between comparisons and keep the same photo and window-renderer preference.

**Mint / X11 / NVIDIA:** normal launch selects your installed WebKitGTK and disables GBM
when the host stack passes compatibility checks:

```bash
./Immage.AppImage
```

To force the combination confirmed to launch quickly on the affected Mint system:

```bash
IMMAGE_WEBKIT=system GDK_BACKEND=x11 WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1 ./Immage.AppImage
```

**Ubuntu / Wayland:** normal launch uses bundled WebKitGTK 2.54.2. To force that path:

```bash
IMMAGE_WEBKIT=bundled GDK_BACKEND=wayland ./Immage.AppImage
```

These rules follow the session and driver, rather than the distribution name.
For example, Ubuntu on X11 with NVIDIA follows the same rule as Mint/X11.

To compare either runtime without forcing a display backend:

```bash
IMMAGE_WEBKIT=system ./Immage.AppImage
IMMAGE_WEBKIT=bundled ./Immage.AppImage
```

The default is `IMMAGE_WEBKIT=auto`. Forced `system` mode stops with a message
if the host stack is unavailable or incompatible, rather than silently using
the bundle. The launcher prints its selected runtime and detected backend to
stderr. `GDK_BACKEND=x11` or `GDK_BACKEND=wayland` explicitly selects the backend;
backend lists keep the bundle in automatic mode. These switches select the UI
runtime, independently of the window renderer and photo-processing settings.
An NVIDIA driver detected on a hybrid system also qualifies for the experiment.

You can explicitly enable or disable WebKit's GBM path for comparison:

```bash
WEBKIT_DMABUF_RENDERER_DISABLE_GBM=0 ./Immage.AppImage  # enable GBM
WEBKIT_DMABUF_RENDERER_DISABLE_GBM=1 ./Immage.AppImage  # disable GBM
```

An explicit value takes precedence over the launcher's default. Leaving the
variable unset restores automatic behavior. Wayland, bundled mode, automatic
fallback to the bundle and other GPUs receive no GBM default from the launcher.
System mode prints `GBM-disable=1`, `0` or `unset` alongside its runtime selection.

For the published 0.41.0 release or forced bundled mode, X11 desktops with
NVIDIA can still have launch or rendering issues. If Immage fails to launch, run:

```bash
GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 ./Immage.AppImage
```

Replace the filename with your downloaded AppImage. Select **Mesa** under
**Preferences → Performance** and restart Immage. Once Mesa is selected,
normal launches no longer require these environment variables, as confirmed
on the reported Mint/X11 system. Ubuntu/Wayland testing showed improved NVIDIA
performance; results still vary by system.

- **Window renderer**: **Automatic** uses the system default renderer, including on NVIDIA;
  **Mesa** selects Mesa's EGL explicitly, and **NVIDIA** selects NVIDIA's.
  Only installed drivers can be selected. On NVIDIA, Mesa normally draws
  the interface on the CPU. This setting is separate from **Edit on the
  GPU**, which controls darktable's photo processing.
- The row shows the active EGL selection. **Relaunch** saves the photo and
  restarts Immage to apply a change. An explicit
  `__EGL_VENDOR_LIBRARY_FILENAMES` in the launch environment takes priority.
- For an A/B benchmark, select Mesa, relaunch, open the test photo and run
  the GUI benchmark. Repeat with NVIDIA on the same build, photo, window
  size and editing settings. The reports record the selected path,
  environment, WebKitGTK version and WebGL renderer.

**Previews**

- **Performance profile**: how much the photo gives up for speed while you
  edit, chosen by the kind of computer. Export is never affected. Each
  profile sets its defaults, which **Advanced** can change; **Reset** next to
  the profiles returns them to the selected profile's, and Advanced reads
  "(customized)" while they differ.
  - **Quality**, for high-end computers, drags at full size.
  - **Balanced**, the default, for decent modern computers, drags at 75%
    with automatic smaller drafts off.
  - **Performance**, for older computers, drags at 50%, lets slow sliders
    shrink the draft to 50%, and turns the detail loupe on.

  Quality and Balanced process settled Fit previews at up to 3072 pixels on
  the long edge before fitting them to the viewer, preserving more fine detail
  and sharpening at small display sizes. This uses more processing time and
  memory than Performance's viewer-sized previews. Small photos keep their
  native resolution. The screen-scale option below can reduce this limit.

  Every profile leaves Grain, Texture and Sharpening out of the photo
  while a slider, wheel or curve moves, until release, unless they are what
  you are dragging. A completed Fit frame also supplies the zoomed-out
  picture behind the photo, which the navigator and histogram read and you
  see at the edges while zooming and panning. When that picture needs a
  separate background render, expensive detail effects are omitted for speed.
  Performance renders it only at the viewer's size, so zooming in shows it
  softer until the sharp view arrives.
- **Advanced** (closed by default) holds the individual settings:
  - **Preview size while dragging**: 50%, 75% or 100%. At 100% automatic
    smaller drafts are disabled.
  - **Smaller drafts for slow sliders**: Off, 70% or 50%.
  - **Draft time**: how long a frame may take before the next is smaller.
  - **Detail loupe**: optional compact 100% previews above Detail and
    Presence, in Adjustments and in a mask's Presence group. Both show the
    same area. Use the point picker, then click the photo to choose it;
    Escape cancels. Turning it off stops loupe rendering.
  - **Shared-memory frames**, **Drag drafts at the screen's scale** and
    **Read ahead**, described below.
- **Shared-memory frames** (Windows and Linux): hands each frame to the
  window in memory both share, rather than copying it. On by default; turn
  it off only to compare the two in the GUI benchmark.
- **Drag drafts at the screen's scale** (Linux Wayland): appears when the
  detected screen scale is below the webview's pixel ratio, such as 125% on
  a window drawn at 200%. On by default, it reduces drag-preview pixels to
  match the screen, including full-size drag previews (100% Balanced, and
  the whole-view preview of Texture, Clarity, Luminance NR and Grain; Quality
  keeps every pixel). The settled Fit frame follows **Fit frames at the screen's
scale**; zoomed-in frames still use the full webview resolution.
  Turn it off to compare GUI benchmarks with the same photo, window size and
  preview settings. This does not change GTK's window-surface resolution.
  Benchmarks in a virtual machine give approximate comparisons within that
  setup; they do not predict native GPU performance.
- **Fit frames at the screen's scale** (same condition): on by default.
  Reduces the settled Fit processing dimensions by the screen-to-webview scale
  ratio, including the 3072-pixel limit in Quality and Balanced. Turn it off
  to retain more fine detail at the cost of processing time and memory. Zoomed
  and 1:1 frames are unaffected. It takes effect on the next frame.

**Memory**

- **Memory**: how much memory Immage's caches use in total, from this
  computer's memory: the render caches, the views of the photo already
  shown (so zooming back out or going back to a view seen before shows it
  at once, without a render) and the library's thumbnails (past their share,
  those scrolled out of sight longest are let go and read from the disk
  cache again). **Small** is about an eighth of the computer's memory, for
  working beside other large programs, though more of each edit is then
  worked out again; **Default** about half; **Large** about two thirds, for
  when Immage is the only large program running. A 32 GB computer
  therefore keeps more than an 8 GB one. Under the buttons the setting
  shows the sizes it gives views and thumbnails. Views and thumbnails
  follow a change at once; the render caches apply once Immage starts
  again: **Relaunch** saves the photo and restarts. Whatever the level,
  each render cache shrinks back to its limit as soon as a frame is done,
  and they are emptied only when the computer runs short of memory; a
  pause does not empty them, so the next edit takes about as
  long as one made without the pause. When the computer runs short of
  memory Immage also lets go of views already shown and of thumbnails
  scrolled out of sight (the photo on screen and the visible thumbnails
  stay); they are rendered or read again if you go back to them.
- **Read ahead**: how many photos have their raws decoded while you edit,
  in the direction you last stepped, so the arrow keys open them without
  waiting for the decode. Up to three are decoded at once. Each holds its
  raw in memory, about 50 MB for a 24-megapixel photo. One by default.
  Reading ahead pauses while an export runs and while the computer is
  short of memory. The grid's F lightbox reads further ahead on its own:
  at least three screen-sized previews (more if this count is higher) and
  twelve more into the preview cache; see Culling in the Library guide.
- **Read ahead both ways**: as many photos behind the open one too, for
  stepping back, including previews in the grid lightbox. Off by default.
- **Library workers**: how many library thumbnails, metadata tasks and
  photo transfers run at the same time, from 1 to 8. Two by default.
  These limits are separate, so this is not a shared total. Moves and copies
  keep each photo and its sidecars together, including downloads from Immich.
  More workers can help on fast disks or network drives (NAS); fewer may be
  quicker on a spinning disk or when the drive is busy. Changes apply to
  subsequent import batches and new move or copy jobs. A transfer job keeps
  the worker limit it started with.

**Cache**

The cache shows disk use against one shared size limit. The default is
11.5 GB. If you set individual limits in an earlier version, Immage uses
their sum. Hover over the usage bar to see the space used by each color.

- **Standard thumbnails** help previously viewed folders open quickly.
- **Edited previews** are kept longest when the cache is trimmed, up to half
  the limit. Older edited previews beyond that share are trimmed along with
  the other entries, oldest first.
- **Synced Immage Accelerator thumbnails** are downloaded when **Sync thumbnails for
  offline browsing** is enabled in **Immage Accelerator**. They are kept
  outside the shared limit. The cache’s **Clear** button and **Forget** in the
  Accelerator preferences both remove them. If syncing stays enabled after
  you clear the cache, the background sync downloads them again.
- **Immich thumbnails** are previews of browsed Immich results.
- **Immich originals** are photos opened from Immich. An original with a
  saved edit is kept so its edit stays with it.

**Clear** removes cached entries across these categories and keeps Immich
originals with saved edits. The cache skips writing new thumbnails while the
disk has under 5 GB free.

**Local photo cache** (below Cache)

The cache of what Immage knows about your photos, and the background analysis
that follows the optional CLIP model (see Smart search (CLIP) in General).

- **Metadata** shows cached photos, versions, metadata records and analyses.
  **Clear** removes these disposable records; browsing and later startup checks
  refill the cache. **Rebuild** clears these records together, then queues a
  fresh check of your saved folders. The counts refill as background work runs.
  Neither action changes your photos or sidecars. Model files are retained.
- **Pause / Resume** controls new background file checks and analysis. Active
  work finishes, and browsing remains available. The pause setting is remembered
  after relaunch. A rebuild remains queued while paused. The analysis icon at
  the end of Find's search box is the same pause: clicking it pauses or resumes
  here too.
- Each saved drive shows its last check state, including offline or incomplete
  checks. An offline drive is never treated as evidence that photos were deleted.

**CLIP analysis**, directly below **Background work**, shows the number of distinct
photos analysed and the total analyses. A photo counts once however many
analyses it has (older cache entries may include original analyses, which
Find no longer uses). Directory
status appears below in a fixed-height
scrollable box, with one row per path, a badge showing the active CLIP provider
(**Immage Accelerator**, **Immich**, or **Local**), and a right-aligned green (connected)
or red (offline) dot. Hover a truncated path to see it in full; hover its badge
or dot for CLIP provider or connection details. The list can also be focused
and scrolled with the keyboard.

After downloading the optional CLIP package, background CPU analysis fills
an embedding of each photo as edited in folders using local CLIP (folders served
by Immage Accelerator or Immich CLIP skip local CLIP analysis). Reconciled paths receive
bounded metadata imports before analysis, including folders you have not browsed.
Pause stops new jobs; active jobs can finish. Clear cancels old jobs and removes
their cached output. Rebuild checks your saved folders again before backfilling
metadata and analysis.

**Measuring**

- **Performance overlay**: shows, over the photo, the frame rate, the time
  from a slider moving to the photo changing, where that time went, and
  every darktable module instance in the last frame with its time. Its
  Session tab keeps the slowest response so far and each module
  instance's runs, last, average, slowest and total times, until Reset or
  quitting. × or ⇧⌘P closes it.
- **GUI benchmark**: see [reporting performance problems](troubleshooting.md#performance-problems)
  for collecting and sharing a report. **Run** drags the main sliders on the open photo and
  back, zooms in and out, and saves a timing report. Every slider ends where
  it started, but use a copy of a photo you care about.
  Resource readings are sampled: brief CPU spikes or short-lived helper
  processes can be missed. Compare reports made with the same build and
  measurement settings when assessing a settings change. When comparing app
  versions, repeat runs with the same photo, viewport and preview settings;
  compare completed frames and input latency, since time spent in individual
  processing stages can move between versions.
- **GPU check**: **Run** renders the open photo with darktable on the CPU
  and on the GPU (OpenCL), compares the two, then repeats with each of
  several modules turned on in turn: Exposure, both Shadows and Highlights
  modules, both Texture and both Clarity modules, Dehaze, luminance noise
  reduction, the lens profile, Sharpening, Vignette, Grain, Vibrance and
  White Balance. Last, it starts a GPU render, cancels it with an Exposure
  drag and compares the photo once more. The status bar shows how many cases
  passed and where the report was saved: a `gpu-<time>.json` file in the app
  data folder's `benchmarks` folder, beside the GUI benchmark's reports,
  with a `.png` of the difference for any case that failed. Send the report
  back to help test GPUs. A case passes when the GPU rendered it without
  falling back to the CPU, and 99% of its pixels are within ΔE 2 of the
  CPU's. A module darktable runs on the CPU anyway is noted, not failed.
  Cases the photo cannot show (a raw-only control on a JPEG) are skipped.
  Every control ends where it started, but the cases go into the photo's
  history, so use a copy. Without an OpenCL device the report still saves,
  saying none was found. The report names the computer and the photo's file.

Use the **Performance tuner** with a representative RAW and your usual window
size. Set FPS and latency targets, run it, review the recommendation, then
apply it and verify with another run. Export quality is unaffected.

The performance tuner defaults to an 80 ms latency target. It uses the median
of the middle 10–90% of measured frame intervals and input-to-paint latencies,
then tries 100%, followed by smaller preview sizes and drafts only
if the targets are missed. The first configuration
meeting both targets is recommended. 

## New Photos

What a photo starts with the first time it is opened, if it has no history
yet in Immage or darktable. A photo darktable has opened already keeps its
own settings, even if nothing was changed there. These settings are the
photo's starting point: they don't mark it as edited.

- **Profile**: the color look a raw starts with: one of AgX's looks
  (**AgX Default**, the default) or one of color balance rgb's
  (**Standard**, **Natural Skin**, **Vibrant Colors**, **Legacy**). JPEGs,
  PNGs, 8/16-bit TIFFs and other already tone-mapped formats keep the camera's
  look with no tone mapper enabled. It takes precedence over a profile saved
  in the **Apply preset** preset.
- **Lens correction method**: where a new raw's lens corrections take their
  data from: the **Lensfun database** (the default) or the **Embedded
  metadata** in the raw file. It is set after the preset, so it wins over a
  method the preset holds. If Lensfun has no lens for the photo, darktable's
  own choice stays; if **Embedded metadata** is chosen for a raw without
  embedded correction data, Immage falls back to **Lensfun database**. It only
  applies when the photo's lens corrections are on, and photos already edited
  keep their method.
- **Exposure compensation** and **Amount**: brightens or darkens every new
  raw by an amount in EV, for a camera whose raws come out too dark or too
  light; +1 is common. Exposure in Basic still starts at 0 and adds to it,
  so Exposure +0.5 makes +1.5 in all, and **Auto** allows for it. The
  photo keeps the amount it started with: changing the setting later
  leaves photos already opened alone. It isn't an adjustment, so **Reset
  all**, the Before view, Copy Settings and presets leave it as it is; to
  take it off one photo, reset or delete the **exposure • compensation**
  row in History once the photo has been opened again. JPEGs get none.
  Off by default; the amount starts at +1.
- **Apply Auto** (Auto Tone): runs Basic's **Auto** once a raw has
  rendered. Off by default.
- **Apply preset**: the starting edits for new raw photos. **Default** gives
  them lens corrections. Or **None**, or any preset. JPEGs, TIFFs and other
  non-raw photos get nothing, unless **Also apply to JPEGs** is on.
- **Also apply to JPEGs**: gives new non-raw photos the preset too, without
  its Lens Corrections, which the camera has done already, or settings that
  need a raw, such as Capture Sharpening and Remove Hot Pixels. You can still
  turn those on by hand. The built-in **Default** preset stays raw-only. Off
  by default. Both settings also apply when you paste settings onto photos
  not yet edited.
- **Save current settings…**: makes a preset from the open photo, with only
  the settings you tick.
- **Keywords for edited photos**: keywords a photo gets once you edit it,
  `immage` for instance. They go into the photo's sidecar, where Immich
  reads them, so its Tags filter finds what you edited in Immage. A photo
  reset or undone back to unedited loses them again, even if you had also
  added them yourself. Unlike the settings above, they apply to photos
  edited in darktable too, once you change something in Immage. None by
  default.
- **Copyright** and **Creator**: filled in once you edit a photo, like the
  keywords, but only where the photo has none yet. A copyright or artist
  the camera recorded, or one you typed in the Metadata panel, stays.
  `{year}` becomes the year the photo was taken, so `© {year} Your Name`
  reads `© 2026 Your Name`. Resetting the photo keeps them. Empty by
  default.

## Modules

Which darktable module each tool runs on. **Default** uses the module of
darktable's AgX workflow for most tools, exposure for Blacks, and contrast &
texture for Clarity and Texture. Default shows module names as plain text; **Custom**
shows dropdowns so you can pick one per tool,
under separate collapsible **Global** and **Masks** sections. For example,
use AgX for global Contrast and contrast equalizer for masks. With **Focus mode**
on, opening one section closes the other; Alt-click keeps both open. With it off,
sections open independently, and Alt-click opens one on its own. Tools are
listed by panel, in the order of their sliders. Global offers:

- **Black & White**: color calibration, or the color equalizer
- **Contrast**: AgX (or sigmoid on a photo started under it), color balance
  rgb, or contrast equalizer, which replaces the slider with a curve editor
- **Highlights and Shadows**: the tone equalizer, or shadows and
  highlights
- **Blacks**: exposure (default), or AgX (or sigmoid)
- **Texture**: contrast & texture, or diffuse or sharpen
- **Clarity**: contrast & texture, or local contrast
- **Saturation**: AgX (or sigmoid), color balance rgb, or saturation curve,
  which replaces the slider with saturation and brilliance curves
- **Sharpening**: sharpen, or diffuse or sharpen

**Masks** independently offers, in the order of a mask's sliders, Contrast
(color balance rgb or contrast equalizer), Highlights and Shadows, Texture,
Clarity, Saturation (color balance rgb or saturation curve) and Sharpening.
Modules without
alternatives are also listed. The same choice is available from the icon
beside each tool's name in the panels; its **Set as default** writes the
choice here (see [darktable modules](darktable.md)). Existing mask adjustments keep their modules;
unused tools and new masks take these choices.

A third **Advanced modules** section configures hidden modules, per-module **Pin** buttons to keep modules always visible in Advanced mode, and **Workspace presets** (built-in All modules and Essentials plus named custom presets: Save as, Update, Rename, Delete). A photo that uses a hidden module still shows its card. See
[Advanced mode](advanced-mode.md#hiding-pinning-and-workspace-presets).

The Advanced modules section also has the **3D LUT folder**: where the LUT 3D
card's file button opens and the only place it takes files from. A photo
keeps the LUT's path relative to this folder. Empty uses your home folder,
as darktable does.

Clarity and Texture use **contrast & texture** by default, in place of a
single slider: the module's Coarse, Medium and Fine details, Base detail
level, Halo control, Noise bias, Shadows and Highlights sliders, using
darktable's ranges and defaults. Medium and Fine details stay visible; expand
**Advanced** for the other controls. This also applies to masks. Clarity and
Texture use separate instances. It runs on the GPU with OpenCL, and faster
than diffuse or sharpen. Under Custom, choose local contrast for Clarity or
diffuse or sharpen for Texture to get the single slider back.

The tab also lists the module behind each of the other tools. A photo that
already uses one of a tool's modules keeps it, so its edit looks the same;
closing Preferences applies the choice to unused tools on the current photo
as well as photos opened later. **Reset all** puts every tool back on the
module chosen here. See [Adjustments](adjustments.md#contrast-equalizer)
for the equalizer graph. Defringe, global and in masks, always uses
chromatic aberrations: darktable deprecates its older defringe module.

## Immage Accelerator

Set the server URL, key, and path mapping for indexed photos and videos on a
network share. **Sync thumbnails for offline browsing** is off by default;
turn it on to save the preference immediately and download thumbnails for the
mapped catalog in the background. You can browse previously synced photos
when the share is disconnected.
Opening the original still requires the share. Use **Rescan library now** to
start a full scan on the NAS and expand **NAS activity** for catalog counts and
scan progress. The Immage Accelerator credit appears at the bottom of this tab. See
[Immage Accelerator](immage-accelerator.md) for setup and fallback behavior.

## Tethering

**Experimental tethering** is off by default. Enable it to show the camera
icon on the right rail. Turning off experimental tethering keeps any saved
pairing available for later. Create and resume shooting sessions from the
Tethering panel on the right rail.
[Tethering guide](tethering.md)

The **OM SYSTEM** card configures the connection and Wi-Fi pairing for the OM-1
Mark II:

- **Connection:** Choose **Wi-Fi** (supported on all platforms) or **USB**
  (supported on macOS and Linux). With **USB** selected, connect the
  camera over USB with **USB Mode** set to **PC Remote** (**PC Remote
  (RAW/Control)** / Tether); no Wi-Fi pairing is needed.
- **Pair over USB (macOS and Linux):** When setting up Wi-Fi, connect the camera over USB
  in **PC Remote (RAW/Control)** mode to check its four Wi-Fi pairing slots
  without needing OM Capture. Pick a computer name (up to 15 bytes) and pair
  into an empty slot, or replace or clear an existing slot with confirmation.
  Pairing writes a generated identity to the camera and fills in the paired
  computer name and PTP/IP GUID automatically; unplug USB, switch the camera to
  Wi-Fi PC Connection, select that slot, enter the camera’s local IPv4 address,
  and click **Save pairing** (or **Use for this session**).
- **Manual entry (Windows, or existing pairings):** For Wi-Fi, enter the
  camera’s local IPv4 address, paired computer name, and PTP/IP GUID here.
  **Save pairing** stores them in the system keychain, **Use for this session**
  applies the entered values until Immage quits, and **Forget pairing** clears
  the saved and active values.

## Immich

The server, API key, duplicate checking (Destination as Immich sees it) and
how search results open from this computer (External library path and Folder
on this computer, with warnings and an example). See
[Immich](immich.md) for setting it up step by step.

## Plugins

Applications a photo can be sent to with right-click › **Edit In**. See
[Edit In](edit-in.md).

## About

Versions, the license, and where the source is. Immage's version comes
with the commit it was built from, ten digits, with `-dirty` for a build
from a tree with uncommitted changes; the same commit shows under the
versions at the bottom of every tab, and in GUI benchmark, GPU check and
tuner reports. Below the versions, three icons open Immage's homepage
(immage.photo), its Discord server and its GitHub page in your browser.
Under **Updates**:

- **Check automatically**: once a day, Immage asks its releases on GitHub
  whether a newer version is out, and sends nothing else. On by default.
- **Check Now**: asks at once, and says what it found.

A newer version shows as a card in the bottom-left corner, with its
release notes. **Install and Relaunch** downloads it, saves the photo you
are editing, and opens the new version where you were. **Later** puts the
card away until Immage next starts; **Skip This Version** waits for the
one after. Updates are signed, and one whose signature does not match is
not installed.

Loupe rendering pauses while selecting or browsing photos in grid view and
refreshes when you return to the photo view.

### Native Linux diagnostic benchmark

Diagnostic builds include shared-frame write, reply and WebKit read durations in
GUI benchmark reports, plus engine allocation, pixel conversion, file output and
cleanup timings. These measurements help locate preview latency; they do
not change preview resolution or measure compositor presentation. On the native
machine, close the installed Immage, launch the diagnostic AppImage, open the
same copied photo and use **Preferences > Performance > Measuring > GUI benchmark**.
Keep the window size, preview size and other performance settings the
same. Collect one report at 100% and one at 125%, recording display scale and
refresh rate. Keep the app visible and do not resize it during either run.
Return both JSON reports from the benchmarks directory shown after completion.
The existing 0.41.1 reports remain the baseline; no further baseline run is needed.

### Mac CPU profiling alongside a benchmark

To investigate a busy CPU core, run the repository’s
[Mac CPU capture script](../../benchmarking/MACOS_PROFILING.md), wait for Time
Profiler to start recording, then run **Performance > Measuring > GUI benchmark**.
Save the benchmark JSON with the capture. Full Xcode is required. System-wide
capture includes other applications; the guide explains scope and sharing. Keep
the photo, window and performance settings fixed throughout the run.

Ctrl-C stops a Mac CPU recording early; allow the profiler to finish saving and
the script to export before closing the terminal.

## Dropdown menus

Every dropdown in Immage opens in the same dark menu as the right-click menus, on every system. Click it, or focus it and press Space or Alt+Down. Arrow keys, Home and End move, Enter chooses and Escape closes. The current choice has a check mark.
