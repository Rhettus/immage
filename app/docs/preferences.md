# Preferences

Select the gear at the bottom of the tool rail to open **Preferences**.
On Mac, you can also press ⌘,. Select **Done** to close the window. Most
changes apply as you make them. Immage shows when a change needs a restart.

Hover over a **?** or focus it with Tab to read more about a setting.
Press Escape to close the help.

![Preferences open to the General tab](images/preferences-general.png)

## Where settings are kept

Use [Backup](#backup) to move your settings to another computer. To copy
the settings file by hand, close Immage first.

| System | Settings file |
| --- | --- |
| Linux | `~/.local/share/app.immage/settings.json`, or `$XDG_DATA_HOME/app.immage/settings.json` if set |
| macOS | `~/Library/Application Support/app.immage/settings.json` |
| Windows | `%APPDATA%\app.immage\settings.json` |

This file also keeps library folders, panel layout, and export and print
settings. If the file is damaged, Immage saves a copy with
`.corrupt-<time>` after the name and starts with defaults.
See [Resetting settings](troubleshooting.md#resetting-settings).

### Folders Immage uses

| Folder | Linux | macOS | Windows |
| --- | --- | --- | --- |
| Data | `~/.local/share/app.immage` | `~/Library/Application Support/app.immage` | `%APPDATA%\app.immage` |
| Cache | `~/.cache/app.immage` | `~/Library/Caches/app.immage` | `%LOCALAPPDATA%\app.immage` |
| Window | `~/.config/app.immage` | Same as Data | Same as Data |

- **Data** holds your settings, presets, looks, keywords and Auto Cull
  reviews. It also holds search data, downloaded models and logs.
- **Cache** holds thumbnails, previews and map images. Immage makes or
  downloads these again when needed. If you edit a photo that Immage
  downloaded from Immich, the downloaded copy and its edits are also here.
  Export the photo to keep the result elsewhere.
- **Window** holds the size and position of the Immage window.

Your photo edits are in XMP files beside your photos, not in these folders.

## Use Immage on more than one computer

Move your edits with your photos, and your settings with a backup.

1. Copy or sync your photo folders, including the XMP files.
2. On the first computer, use [Backup](#backup) to save a ZIP file.
3. On the other computer, open **General › Backup**, select **Restore…**
   and choose the ZIP file.
4. Enter your API keys again. Check that your library folders point to the
   right place on this computer.

Do not sync the Data folder with a file sync service. Immage keeps
databases open there, and syncing them while Immage runs can damage them.

Select **Apply** in Auto Cull before you change computers. Immage then saves
the ratings, flags and labels in the XMP files. The backup does not include
a review that you have not applied. It also leaves out AgX presets, ICC
profiles and watermarks that you added to Immage.

## General

### Choose an editing mode or language

- **Editing mode** starts on **Simple**. Choose **Advanced** for more
  darktable modules. Changing the mode leaves your existing edits in
  place. The editing mode button above each tool panel changes the same
  setting. See [Advanced mode](advanced-mode.md).
- **Language** starts on **System default**. Choose a language and select
  **Relaunch** to apply it. Immage offers English, French, German, Italian,
  Japanese, Portuguese, and Spanish. Text without a translation uses English.
- **Quick start guide** controls the tour that appears when Immage opens.

### Change the workspace

| Setting | What it changes |
| --- | --- |
| **Theme** | The interface colors. Choose a swatch. **Dark** is the default. |
| **Canvas** | The area behind the photo. Choose **Dark**, **Neutral Gray**, or **White**. Press L to cycle through them. |
| **Overlay color** | The color of mask overlays and heal brush strokes. |
| **Overlay opacity** | The opacity of a fully selected area. It ranges from 10% to 100%. The default is 55%. |
| **Guide color** | Crop, straighten, Transform, vignette, and mask guide lines. |
| **Focus mode** | Open one panel or card at a time. Hold Option or Alt while opening a second one. On by default. |
| **Auto-hide panels** | Hide panels when you move the pointer away. Use a pin to keep a panel open. |
| **Scroll adjusts sliders** | Use the wheel to change sliders. Off by default. **Scroll amount** sets how far one wheel click moves a slider. |

Use **Import theme…** to open a custom theme file. An imported copy with the
same name gets a number. **Export** saves the selected theme as a JSON file.
**Delete** removes an imported theme and switches to **Dark**. Built-in
themes stay in the list. See the [theme example](themes/example.json) and
[JSON Schema](themes/schema.json) if you want to make a theme.

### Choose how generated photos open

- **Open generated photos** opens an HDR merge, panorama, AI Denoise result,
  positive export, or the first plugin result for editing.
- **Generated positive format** sets the format for **Export to Library**
  in Negative and Film Simulation. Choose lossless 16-bit float DNG
  (default) or 32-bit float TIFF.
- **Warn before converting a negative** shows which Basic tools a
  conversion turns off.

### Stack photos or search the map

- **Stack RAW+JPEG pairs as one photo** groups a RAW with a JPEG, HEIF,
  or OM System ORI of the same name. Select the format badge in the grid
  or filmstrip to expand or collapse the stack.
- **Place search** enables place names on the Location map. Enter and
  save a Geoapify key to use it. Enter a new key to replace it, or select
  **Remove**. Search moves the map. Place the pin and select **Apply**
  to save a location. You can place a pin without a key.

### Set up Smart search

Use **Download or repair** in **Smart search (CLIP)** to get the local
model (about 608 MB). Without a model or a connected service that provides
photo search, Find searches file names. **Model check** tests the local
model on this computer without sending a photo.

Immage uses the Accelerator for folders it serves, then Immich for
covered folders, then the local model. If Immich goes offline, search
can use the local model. When Accelerator is set up, Immage leaves
analysis of network drives to the Accelerator.

To pause local analysis, open **Performance › Local photo cache** and
select **Pause**. See [Library](library.md) for using Find.

### Set up optional models

The optional models run on this computer. Select **Download** and
confirm before Immage downloads a model.

| Model | Download size | What it does |
| --- | --- | --- |
| **Faces (YuNet + SFace)** | About 39 MB | Finds faces for **Subject focus** and **Closed eyes**. |
| **Select Subject (BiRefNet lite)** | About 224 MB | Finds the main subject for masks and **Subject focus** without a face. Select Subject and Select Background can also download it on first use. |
| **Generative removal (LaMa)** | About 208 MB | Fills selected objects and brushed areas in the **Heal** panel. Its weights are only for non-commercial research and educational use. Heal never downloads it automatically. |
| **Eye state (OCEC)** | About 0.5 MB | Checks whether eyes are open. **Closed eyes** also needs the Faces pack. |

The card or download dialog lists the source and license. While LaMa is
missing, **Set up in Preferences** beside **Generative remove** in Heal opens
this page directly at the LaMa card; the button disappears after installation.
Read the LaMa terms and select **Agree and download** only if
you accept them. Use
**Check files** or **Repair** to check or repair an installed pack. Use
**Show folder** to find the files. Removing a pack keeps existing cull
results.

### Auto Cull learning (experimental)

**Learn from my reviews** is off by default. Turn it on to let Auto Cull learn
from sets you mark reviewed from then on. It keeps measurements and the frame
you left as best as numbers only, without photos, names, or paths. Reviews made
before you turn it on are not added later. A reviewed set counts even when you
leave its Best frame unchanged.

After 40 reviewed sets, Auto Cull uses the learned ranking only when it picks
your best frame more often than its built-in ranking on sets it has not seen.
The ranking applies within look-alike sets and can change which frame is
proposed as **Best**. The status line shows the number of reviewed sets and how
the learned ranking compares. A frame ranked this way says so in its **Why** list.
Select **Forget** to clear the learning history. Turning the switch off stops
collecting reviews and using the learned ranking, but keeps the history until
you select **Forget**.

### Backup

1. Open **General › Backup** and select **Back Up…**.
2. Choose what to include. You can save preferences and library settings,
   Auto Cull learning, edit and export presets, looks, Edit In plugins, and
   keywords and darktable data. Each available part starts selected; clear any
   part you do not want in the ZIP.
3. Save the ZIP file in a folder you back up.

**Auto Cull learning** saves the active learned examples. The on/off setting
stays with **Preferences & library**.

Editing presets that use saved or imported darktable module presets refer to
their definitions in **Keywords & darktable data**. Select both that component
and **Edit presets** when backing up or restoring those recipes. Lens names
applied from a recipe are saved in photo sidecars. Back up those files with
your photos.

Back up photos and XMP files with your library. The ZIP leaves those
files and saved API keys out.

To restore, select **Restore…**, open a backup, and choose which parts
to restore. The chosen parts replace their current data. Restoring **Auto Cull
learning** replaces the current learned examples. Immage keeps a copy of the
replaced examples with its pre-restore copies. It keeps the three newest
pre-restore copies in `backups/` beside the settings file. **Forget** clears the
live examples. Saved backups and pre-restore copies retain their examples.
If a backup needs a newer version of Immage, update the app first.

After a restore, re-enter your API keys. On another computer, check
which program each restored **Edit In** plugin opens.

## Performance

Preview settings affect editing speed and detail. Export quality stays
the same.

### GPU

- **Edit on the GPU** uses a supported graphics card for editing. Restart
  to apply a change. The row shows the graphics card or reports that
  Immage is using the CPU. Exports can use the graphics card even when
  this setting is off.
- **AI upscaling** and **Device** choose a graphics card for AI upscaling
  at export. **Automatic** uses the first supported card. This list has
  its own requirements. Linux builds run AI on the CPU.
- **Window renderer** (Linux) controls how the window is drawn.
  **Automatic** uses the system default. Choose **Mesa** or **NVIDIA**
  when the driver is available, then select **Relaunch**.

If the card is missing, check your OpenCL driver. See
[Troubleshooting](troubleshooting.md#performance-problems) for collecting
a support report.

### Choose a preview profile

| **Performance profile** | Preview while you drag |
| --- | --- |
| **Quality** | 100%. Use this for maximum preview detail. |
| **Balanced** (default) | 75%. Automatic smaller drafts are off. |
| **Performance** | 50%. Smaller drafts and the **Detail loupe** are on. |

In **Advanced**, change **Preview size while dragging**, **Smaller drafts
for slow sliders**, or **Draft time**. Select **Reset** by the profiles to
restore the chosen profile. Use the **Detail loupe** to check an area at
100%. Choose its point picker and click the photo. Press Escape to cancel.

Some fine details are reduced while a control moves. Release the control
to see the full effect. Use 100% zoom to judge sharpening, grain, or noise.

Leave **Shared-memory frames** on unless you are comparing performance
reports. On Linux Wayland, **Drag drafts at the screen’s scale** and
**Fit frames at the screen’s scale** can reduce preview work on a
fractionally scaled display. Turn off the Fit setting if you need more
detail in the fitted photo. Zoomed views keep their full size.

### Memory and read ahead

- **Memory** sets a shared budget for previews and thumbnails. Try
  **Small** if you use other large programs. **Default** uses about half
  the computer's memory for its budget. **Large** uses about two thirds.
  Select **Relaunch** to apply the full change.
- **Read ahead** prepares upcoming photos. The default is one. Larger
  values use more memory. **Read ahead both ways** also prepares photos
  behind the open one. It is off by default.
- **Library workers** sets how many thumbnails, metadata tasks, and photo
  transfers can run at once in each category. Choose 1 to 8. The default
  is 2. If a spinning disk or network share is busy, try a lower value.

### Cache

The **Cache** bar shows disk use. The shared limit starts at 11.5 GB.
Hover over the bar to see the space used by each type. Edited previews
are kept longest, up to half the limit.

**Clear** removes cached thumbnails and previews, including downloaded
Accelerator thumbnails. Immich originals with a saved edit are kept.
Accelerator thumbnails can download again if sync is still on. Immage
stops saving new thumbnails when the disk has less than 5 GB free.

### Local photo cache

- **Clear** removes cached photo information and analysis. **Rebuild**
  also schedules a fresh check of your folders. Both keep photos, XMP
  files, and model downloads.
- **Pause** stops new background checks and analysis. Work already
  running can finish. **Resume** continues the checks. The control in
  Find changes the same setting.
- **CLIP analysis** shows how many photos have been analyzed and which
  service analyzes each folder. Check the status beside the folder to
  see whether it is online.

### Measuring

- **Performance overlay** shows how quickly the photo responds and which
  adjustments take time. Its Session tab keeps timings until you reset it
  or close Immage.
- **GUI benchmark** tests editing and zoom speed on the current photo.
  Use a copy of the photo when collecting a report. See
  [Report a performance problem](troubleshooting.md#performance-problems).
- **GPU check** tests CPU and GPU results on the current photo. Use a
  copy because the checks add steps to History. Immage saves the report
  in its benchmarks folder and shows you where to find it.
- **Performance tuner** recommends preview settings. Open a typical RAW
  at your usual window size. Set the targets, run the tuner, and test
  the recommendation after you apply it.

<span id="native-linux-diagnostic-benchmark"></span>
<span id="mac-cpu-profiling-alongside-a-benchmark"></span>

For more detailed diagnostics, see the [Linux preview timing
notes](dev/performance-tracing.md) and the [Mac CPU profiling
guide](../../benchmarking/MACOS_PROFILING.md).

## New Photos

These settings apply when you open a photo without an edit. Photos that
already have an edit keep their settings.

| Setting | What it changes |
| --- | --- |
| **Profile** | The starting color look for RAW photos. **AgX Default** is the default. JPEGs and other tone-mapped formats keep their existing look. |
| **Lens correction method** | Use the **Lensfun database** (default) or **Embedded metadata** when lens corrections are on. Immage falls back to Lensfun when a RAW has no embedded correction data. |
| **Crop like the camera JPEG** | Crop a new RAW to the aspect ratio of its camera JPEG, such as XPAN or 16:9. Needs a JPEG of the same name beside the RAW. On by default. See [Keep the camera's aspect ratio](crop.md#keep-the-cameras-aspect-ratio). |
| **Exposure compensation** | Apply a starting exposure to RAW files. Basic **Exposure** adds to it. To remove it from one photo, reset or delete **exposure • compensation** in History. Off by default. |
| **Apply Auto** | Run Basic **Auto** on a new RAW. Off by default. |
| **Apply preset** | Apply starting edits. **Default** adds lens corrections to RAW photos. Choose **None** or another preset if you prefer. |
| **Also apply to JPEGs** | Apply the selected preset to other formats. Immage skips lens corrections and RAW-only settings. The built-in **Default** preset remains RAW-only. Off by default. |
| **Save current settings…** | Save the selected settings from the open photo as a preset. |
| **Keywords for edited photos** | Add keywords when you edit a photo. Resetting to the unedited state removes those keywords. |
| **Copyright** and **Creator** | Fill empty fields when you edit a photo. Use `{year}` for the year the photo was taken. Resetting the edit keeps these fields. |

## Modules

Choose **Custom** to pick the darktable module behind a tool. **Global**
and **Masks** have separate choices. A tool with an existing adjustment
keeps its module. The new default applies to unused tools, new photos,
and new masks. **Reset all** restores the defaults.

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

In **Advanced modules**, hide or pin modules, save workspace presets,
or set the **3D LUT folder**. The LUT 3D card loads files from that
folder. If the folder is blank, it uses your home folder. See
[Advanced mode](advanced-mode.md#hiding-pinning-and-workspace-presets).

## Immage Accelerator

Set the server address, key, and matching folder. Turn on **Sync
thumbnails for offline browsing** to browse downloaded thumbnails
when the share is disconnected. Opening an original still requires the
share. Use **Rescan library now** to scan again and **NAS activity** to
see progress. See [Immage Accelerator](immage-accelerator.md).

## Tethering

Turn on **Experimental tethering** to show the camera icon in the tool
rail. Turning it off keeps your saved pairing. Choose **Wi-Fi** or
**USB** in the OM SYSTEM card. Use **Save pairing** to keep a Wi-Fi
pairing, **Use for this session** to keep it until Immage closes, or
**Forget pairing** to remove it.

See [Tethering](tethering.md) for supported cameras and connection steps.

## Immich

Set the server address, API key, and matching folder. See
[Connect to Immich](immich.md) for setup and duplicate checking.

## Plugins

Choose which programs appear in **Edit In**. Use **Default action** on
a program card to choose what Immage does when you send a photo. Hold
Option or Alt to open the chooser. If the default cannot run, the chooser
explains why.

On the PhotoCraft card, **Edit Original** requires a writable TIFF at its
original path. Immage also checks whether another version shares the file.
The chooser opens when the default would create a PSB.

On the DxO PureRAW card, set the results folder and choose which adjustments
to turn off when a DNG returns. Turn off **Offer Process a RAW Copy** to
remove that action from the chooser and the default-action list.

Use **+ Add Program** to choose an application. Immage applies presets for
recognized software. For other apps, choose **Raster Editor**, **RAW
Preprocessor**, **Focus Stacker**, or **Generic**. On a custom card, changing
**Processing strategy** resets the options and **Default action**. Every
program card has a **Default action** drop-down and a **Preview Edit In ›**
link that opens the chooser with sample photos. See [Edit In](edit-in.md).

## About

Find the app version, license, source code, and links to Immage's website
and community.

In **Updates**, leave **Check automatically** on to check once a day,
or select **Check Now**. When an update appears, use **Install and
Relaunch** to save the current photo and restart in the new version.
Select **Later** to dismiss the notice until the next launch, or
**Skip This Version** to wait for a newer release.

## Dropdown menus

Click a dropdown, or focus it and press Space or Alt+Down. Use the arrow
keys, Home, or End to move. Press Enter to choose or Escape to close.
The current option has a check mark.
