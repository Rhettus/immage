# Preferences

Select the gear at the bottom of the tool rail to open **Preferences** (Mac: ⌘,). Select **Done** to close. Changes apply immediately unless a restart is needed.

Type in **Search preferences…** at the top of the window (or press Cmd+F / Ctrl+F) to find a setting across all tabs. Select a result to jump straight to that setting. Press Escape to clear the search.

Hover over **?** or focus with Tab for help (Escape to close).

![Preferences open to the General tab](images/preferences-general.png)

## Where settings are kept

Use [Backup](#backup) to move settings. To copy manually, close Immage first.

| System | Settings file |
| --- | --- |
| Linux | `~/.local/share/app.immage/settings.json`, or `$XDG_DATA_HOME/app.immage/settings.json` if set |
| macOS | `~/Library/Application Support/app.immage/settings.json` |
| Windows | `%APPDATA%\app.immage\settings.json` |

This file also stores library folders, panel layout, and export/print settings. If damaged, Immage saves a `.corrupt-<time>` backup and starts with defaults. See [Resetting settings](troubleshooting.md#resetting-settings).

### Folders Immage uses

| Folder | Linux | macOS | Windows |
| --- | --- | --- | --- |
| Data | `~/.local/share/app.immage` | `~/Library/Application Support/app.immage` | `%APPDATA%\app.immage` |
| Cache | `~/.cache/app.immage` | `~/Library/Caches/app.immage` | `%LOCALAPPDATA%\app.immage` |
| Window | `~/.config/app.immage` | Same as Data | Same as Data |

- **Data**: Settings, presets, looks, keywords, Auto Cull reviews, search data, models, and logs.
- **Cache**: Thumbnails, previews, and map images. Recreated as needed. Immich downloads are also here. A download with an edit, or with results saved beside it, is kept.
- **Window**: Window size and position.

Photo edits live in XMP sidecars beside your photos.

## Use Immage on more than one computer

Move edits with photos, settings with a backup.

1. Copy or sync photo folders including XMP files.
2. On the first computer, use [Backup](#backup) to save a ZIP file.
3. On the other computer, open **General › Backup**, select **Restore…**, and choose the ZIP file.
4. Re-enter API keys and check library folder paths.

Do not sync the Data folder with file sync services while Immage runs.

Select **Apply** in Auto Cull before switching computers to save ratings and labels to XMP files. Backups omit unapplied reviews, AgX presets, ICC profiles, and watermarks.

## General

### Choose an editing mode or language

- **Editing mode**: Choose **Simple** or **Advanced** for more darktable modules. Existing edits remain in place.
- **Language**: Choose your language and select **Relaunch**. Untranslated text defaults to English.
- **Quick start guide**: Controls the opening tour.

### Change the workspace

| Setting | What it changes |
| --- | --- |
| **Theme** | Interface color swatch (**Dark** default). |
| **Filled sliders** | Fill slider knobs and mark 0 on the track (off by default). |
| **Canvas** | Background behind photo (**Dark**, **Neutral Gray**, **White**; press L to cycle). |
| **Overlay color** | Mask overlays and heal brush strokes. |
| **Overlay opacity** | Fully selected area opacity (10%–100%, default 55%). |
| **Guide color** | Crop, straighten, Transform, vignette, and mask guide lines. |
| **Focus mode** | Open one panel or card at a time (default on; hold Option/Alt for multiple). |
| **Auto-hide panels** | Hide panels when pointer moves away (pin to keep open). |
| **Scroll adjusts sliders** | Use mouse wheel on sliders (off by default). **Scroll amount** sets step size. |

Use **Import theme…**, **Export**, or **Delete** (built-in themes stay). See [theme example](themes/example.json) and [JSON Schema](themes/schema.json).

### Choose how generated photos open

- **Open generated photos**: Opens HDR merge, panorama, AI Denoise, positive export, or first plugin result for editing.
- **AI Denoise and Generative remove**: **DNG file** (default) saves the result in a new file. **In place** denoises, and removes objects from a RAW, as edits on the photo, with no new file. darktable and other apps do not show these edits, so Immage asks first. See [Denoise in place](adjustments.md#denoise-in-place) and [Remove in place](heal.md#remove-in-place).
- **Generated positive format**: Choose lossless 16-bit float DNG (default) or 32-bit float TIFF for **Export to Library** in Negative and Film Simulation.
- **Warn before converting a negative**: Shows Basic tools turned off by conversion.

### Stack photos or search the map

- **Stack RAW, JPEG and DNG versions as one photo**: Groups a RAW with its JPEG, HEIF or OM System ORI and its denoised and removal files, with the finished DNG on top. Click the format badge in the grid or filmstrip to expand or collapse. See [Stacks](library.md#rawjpeg-pairs).
- **Place search**: Finds any place by name in [Map](map.md#go-to-a-place) and on the Location map (requires Geoapify key). Place pin and select **Apply** to save. See [Keep the camera's aspect ratio](crop.md#keep-the-cameras-aspect-ratio).

### Set up Smart search

Use **Download or repair** in **Smart search (CLIP)** to get the local model (~608 MB). Without a model or connected service, Find searches file names. **Model check** tests the local model.

Immage uses Accelerator (if available), then Immich, then the local model.

To pause local analysis or clear saved embeddings, open **General › Library Index**. See [Library Index](library-index.md).

### Set up optional models

To get every model at once:

1. Open **Preferences › General** and find **AI models**.
2. Select **Agree & Download all models…**. A list shows the size and license of
   each missing model. Select a license to read it.
3. Select **Agree & Download**. You can keep working while the models download.

To get one model, use the download button on its card:

| Model | Download size | What it does |
| --- | --- | --- |
| **Faces (YuNet + SFace)** | ~39 MB | Finds faces for [People](people.md), **Subject focus** and **Closed eyes**. |
| **Select Subject (BiRefNet lite)** | ~224 MB | Finds main subject for masks and **Subject focus**. |
| **Generative removal (LaMa)** | ~208 MB | Fills objects/brushes in **Heal** (non-commercial/educational use only). |
| **Face masks (face parsing)** | ~56 MB | Selects faces and face parts for **Face** masks (non-commercial use only). |
| **Eye state (OCEC)** | ~0.5 MB | Checks eye state for **Closed eyes** (requires Faces pack). |

Use **Check files**, **Repair**, or **Show folder** as needed. Removing packs keeps cull results.
All downloaded models are kept in the `models` folder inside Immage's data folder.

### Reindex after a model download

When the **Smart search** or **Faces** model finishes downloading, Immage asks
whether to reindex your library. Select **Reindex** to check your indexed folders
for new and changed photos and use the model on them. Select **Not now** to do it
later from the folder icon: see [Library Index](library-index.md#what-indexing-does).
The other models work on a photo when you ask for them, so Immage does not ask.

### Auto Cull merge confirmation

**Confirm merging dragged sets** (on by default) asks before merging when you drop one Auto Cull set on another. When it is off, the sharper of the two bests becomes the best. A merge of three or more sets always asks.

### Auto Cull learning (experimental)

Turn on **Learn from my reviews** to let Auto Cull learn from reviewed sets (keeps numbers only, no photos/names/paths). After 40 reviewed sets, learned ranking applies within look-alike sets to propose **Best**. Select **Forget** to clear history.

### Let an AI assistant edit the open photo

Turn on **Let an assistant edit the open photo** in the **AI assistant** card to
let an assistant that supports MCP, such as Claude Code, change the photo open
in the Immage window. The switch is off by default. While an
assistant is connected, the card shows its name. Another Immage window may
already serve assistants. The card then says so, and you can turn the switch off
there. See [Let the assistant edit the open
photo](ai-assistant.md#let-the-assistant-edit-the-open-photo).

Turn on **Let assistants see your library** to let an assistant look through
one folder and make and change [books](books.md). Immage asks you to choose the
folder, then asks whether to allow it; only **Allow** turns the switch on. The
assistant sees that folder and its subfolders and nothing else; **Change…**
below the switch shares another folder instead. It
sees stars, picks, labels and the photos as edited, and changes none of them.
The switch is off by default and works whether Immage is open or not. See
[Make a photo book](ai-assistant.md#make-a-photo-book).

**Connect AI apps** lists the AI apps found on this computer, such as Claude
Desktop, Claude Code, ChatGPT Codex, Google Antigravity, Gemini CLI, Cursor,
Windsurf, LM Studio and VS Code. Select **Connect** to add Immage to an app's
settings, then restart the app; if **Let assistants see your library** is off,
connecting asks you for its folder too. **Disconnect** takes Immage out again, and **Update** points an
app at this copy of Immage after you moved it. Apps not on this computer are
named in one line below. For any other app, **Show the command** has the
terminal command. See [Connect your assistant to
Immage](ai-assistant.md#connect-your-assistant-to-immage).

## Backup

1. Open **General › Backup** and select **Back Up…**.
2. Select components to include (preferences, library settings, Auto Cull learning, presets, looks, plugins, keywords/darktable data, books, People & face data). Every available part starts selected except **People & face data**.
3. Save the ZIP file.

To restore, select **Restore…** and choose parts. Immage keeps the three newest pre-restore copies in `backups/`. Re-enter API keys after restoring. Books are merged: a restored book keeps the one it replaces as a version, and books made since the backup stay. A restore never turns on **Let assistants see your library** or changes its folder: those stay as they are on this computer.

**People & face data** holds the names you gave people and the face data,
which is biometric. Tick it only when you want it in the backup, and keep a
ZIP that holds it as carefully as your photos. Restoring it replaces your
current people and face data; Immage keeps a copy of what it replaced with
its pre-restore copies.

To save or restore backups in a script, see [Use Immage from the command line](command-line.md#save-a-backup).

## Performance

### GPU

- **Edit on the GPU**: Uses supported graphics card for editing (restart required).
  The row names the card and how Immage uses it, such as **Using Apple M4 (OpenCL).**
  Some editing steps still run on the CPU.
  If the graphics driver stops Immage's engine, Immage edits on the CPU until you
  quit and reopen Immage, and this row says why. See
  [The engine keeps restarting](troubleshooting.md#the-engine-keeps-restarting).
- **AI upscaling** and **Device**: Choose card for export AI upscaling (**Automatic** default). Linux runs AI on CPU.
- **Window renderer** (Linux): Choose **Automatic**, **Mesa**, or **NVIDIA** (relaunch required).
  With an NVIDIA graphics card, see also
  [The window stops responding on Linux with NVIDIA](troubleshooting.md#the-window-stops-responding-on-linux-with-nvidia).

### Choose a preview profile

| **Performance profile** | Preview while you drag |
| --- | --- |
| **Quality** | 100% detail. |
| **Balanced** (default) | 75% detail. When Immage edits on the CPU, a slow slider's preview gets smaller while you drag, down to 50%. |
| **Performance** | 50% detail (smaller drafts and **Detail loupe** on). |

In **Advanced**, adjust draft settings or use the **Detail loupe** at 100% zoom.

### Memory and read ahead

- **Memory**: How much memory Immage may use to render photos: **Small** (about ⅛ of system memory), **Default** (about half) or **Large** (about two thirds). The setting also limits the recent views and thumbnails kept ready: up to 384 MB with **Small**, 768 MB with **Default** and 1.5 GB with **Large**. Choose **Large** if you often scroll back and forth in large folders. Select **Relaunch** to apply the change.
- **Read ahead**: Prepares upcoming photos (default 1). **Read ahead both ways** also prepares preceding photos.
- **Library workers**: Concurrent thumbnails/metadata tasks (1–8, default 2).

### Cache

The **Cache** bar shows disk use (default limit 11.5 GB). The limit covers your thumbnails, edited previews, Immich files, and the Immage Accelerator thumbnails that download while you browse. When the cache is full, Immage removes what you have not used for the longest time. Thumbnails from **Sync thumbnails for offline browsing** do not count toward the limit. Immage shows their size below the cache use, not in the bar. **Clear** removes cached thumbnails and previews, and Immich downloads you have not edited. A download stays if it has an edit, or if a result is saved beside it: an HDR or panorama merge, an export to the same folder or a subfolder, or an **Edit In** file. Immage stops caching when free disk space drops below 5 GB.

**AI Denoise** shows the space taken by photos prepared for [AI Denoise in place](adjustments.md#denoise-in-place) (default limit 20 GB; the least recently used go first). **Clear** removes them; each is prepared again the next time it is opened with AI Denoise on.

### Measuring

- **Performance overlay**: Shows response timings.
- **GUI benchmark**: Tests editing and zoom speed.
- **GPU check**: Tests CPU and GPU results.
- **Performance tuner**: Recommends preview settings.

<span id="native-linux-diagnostic-benchmark"></span>
<span id="mac-cpu-profiling-alongside-a-benchmark"></span>

See [Linux preview timing notes](dev/performance-tracing.md) and [Mac CPU profiling guide](../../benchmarking/MACOS_PROFILING.md).

## New Photos

| Setting | What it changes |
| --- | --- |
| **Profile** | Starting RAW color look (**AgX Default**). [**Match Camera**](adjustments.md#match-the-cameras-jpeg) matches each new RAW photo to its camera JPEG just after it opens. |
| **Lens correction method** | **Lensfun database** (default) or **Embedded metadata**. |
| **Crop like the camera JPEG** | Crops new RAW to camera JPEG aspect ratio (default on). |
| **Undo camera exposure bias** | Reverses exposure compensation set on the camera (off by default). See [Camera exposure compensation](#camera-exposure-compensation). |
| **Starting exposure** | Adds a fixed amount, from -3 to +3 EV, to every new RAW photo (off by default). It is separate from the exposure compensation set on the camera. |
| **Apply Auto** | Run Basic **Auto** on new RAW (off by default). |
| **Apply preset** | Starting edits (default adds lens corrections). |
| **Also apply to JPEGs** | Apply preset to non-RAW formats. |
| **Save current settings…** | Save open photo settings as preset. |
| **Keywords for edited photos** | Add keywords on edit. |
| **Language of suggested keywords** | The language of the words Immage suggests from the picture. **Same as Immage** by default. |
| **Copyright** and **Creator** | Fill empty metadata fields on edit (`{year}` for capture year). |

### Camera exposure compensation

A new RAW photo keeps the exposure compensation you set on the camera. A photo
shot at -1 EV opens darker. A photo shot at +1 EV opens brighter.

Turn on **Undo camera exposure bias** to reverse that amount when a photo opens
for the first time. This can help in these cases:

- You overexpose on purpose to record more shadow detail, and want a normal
  brightness to start from.
- You underexpose only to protect the highlights.
- You want bracketed photos to open at a similar brightness.

The setting applies to RAW photos without an edit. Edited photos keep their
look. To change one photo, open **Exposure** in Advanced mode and use
**Compensate camera exposure**.

Before version 0.54.0, Immage always reversed the camera's exposure
compensation. If you used an earlier version, a message appears on the first
photo this change affects. Choose **Keep** to keep the camera's exposure. Choose
**Undo for new photos** to turn on **Undo camera exposure bias**. The open photo
changes too.

## Modules

Choose **Custom** to pick the darktable module behind a tool. **Global** and **Masks** have separate choices. **Reset all** restores defaults.

| Global tool | Modules |
| --- | --- |
| **Black & White** | color calibration, color equalizer |
| **Contrast** | AgX or sigmoid, color balance rgb, contrast equalizer |
| **Highlights and Shadows** | tone equalizer, shadows and highlights |
| **Blacks** | exposure (default), AgX or sigmoid |
| **Texture** | contrast & texture, diffuse or sharpen |
| **Clarity** | contrast & texture, local contrast |
| **Saturation** | AgX or sigmoid, color balance rgb, saturation curve |
| **Sharpening** | sharpen, diffuse or sharpen |

In **Advanced modules**, hide/pin modules, save workspace presets, or set **3D LUT folder**. See [Advanced mode](advanced-mode.md#hiding-pinning-and-workspace-presets).

## Immage Accelerator

Set server address, key, and matching folder. Enable **Sync thumbnails for offline browsing** as needed. **Share thumbnails of edited photos** is on by default. Use **Rescan library now** and **NAS activity**. See [Immage Accelerator](immage-accelerator.md).

## Tethering

Enable **Experimental tethering** to show camera icon. Choose **Wi-Fi** or **USB**. Use **Save pairing**, **Use for this session**, or **Forget pairing**. See [Tethering](tethering.md).

## Immich

Set server address, API key, and matching folder. See [Connect to Immich](immich.md).

## Faces

Preferences > Faces (between Tethering and Plugins) holds everything about [People](people.md) that is not naming people.

- **People** switch: off stops scanning and keeps the data. Turning it on for the first time opens the People view, whose
  card asks what to scan and for your consent; turning it on again later asks once and uses what you kept. It is disabled
  until the model is installed. Below it: the face recognizer in use (SFace; an ArcFace test build is named only when
  one is installed locally, and there is no switch for it) and how many network folders are left out of the scan. **Open People** goes to the view.
- **Recognition**:
  - **Same person strictness** (Looser groups, Balanced, Stricter groups): looser puts more faces under one person (and may mix
    people), stricter keeps people apart (and may split one person). It applies at once and nothing is re-scanned.
  - **Scan thoroughness**: *Balanced (default)* is the fastest. *Thorough* also scans in tiles to find small faces, for example in
    group photos: about 33% more faces found, but about 4 times slower (measured on a family photo sample). Changing it says that
    Thorough scanning takes about 4 times longer and that your photos will be scanned again in the background, with the names and
    groups you made kept, and waits for you to confirm.
  - **Face matching model**: shown only when an ArcFace test build is installed locally. SFace is the default and licence-clean;
    ArcFace has a non-commercial licence and is not part of Immage releases. Switching asks first, re-processes all photos and
    keeps the names and groups you made. Without the ArcFace file the row is a plain line saying SFace is in use.
  - **Reprocess all faces...** re-scans every photo with the current settings after a confirmation: names are kept where the same
    face is found again, and a face the scan no longer finds loses its name. The People toolbar shows the progress.
- **Model**: the Faces model's own card, with the same download (and its consent), check and remove states as under AI models.
- **Data**: photos scanned, faces, people, groups to review, photos that could not be read (**Show** lists them), the size of
  the face database and of the face picture cache, refreshed while the page is open. **Delete all face data...** says how
  many people and faces and how much space, then removes every person, face, group and face picture, turns Faces off, and
  leaves your photos alone.

## Plugins

Configure **Edit In** programs. Use **Default action** or hold Option/Alt for chooser.

- **PhotoCraft**: **Edit Original** requires writable TIFF.
- **DxO PureRAW**: Set results folder and DNG adjustments.

Use **+ Add Program** to add applications. See [Edit In](edit-in.md).

## About

View app version, license, source code, and links. Use **Updates** to check or install updates.

If an export or other work is still running, Immage asks before it restarts for
an update or a setting. Select **Keep Immage open** to let the work finish.

## Dropdown menus

Click dropdowns (or focus and press Space/Alt+Down), use arrow keys, Home, End, Enter to choose, or Escape to close. Checked option is current.
