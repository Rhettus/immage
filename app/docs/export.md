# Export

Export finished photos to a folder or an Immich album. Choose the file size,
format and name, and add borders or captions when you need them.

Open it with **Export** on the rail, or ⇧⌘E.

![The Export dialog: presets, sections and preview](images/export-dialog.png)

The dialog has three columns: presets on the left, settings in the middle,
and a preview of the first photo on the right. Each section folds to a summary.

## Presets

- **Built-in**:
  - **Full Size JPEG**: quality 90, original size.
  - **Web 2048**: quality 85, 2048 px on the long edge, location removed.
  - **Frame with EXIF**: 2048 px with a white border, wider at the bottom,
    and captions for title, date, and camera settings.
  - **Fixed Ratio 4:5**: 1638 x 2048 canvas, thin white edge, location removed.
- **My Presets**:
  - **+** saves current settings as a new preset.
  - **Save** keeps changes to the chosen preset; "(edited)" shows modifications.
  - Double-click to rename; click an icon to switch.
  - Drag up or down or press **Alt+Up** / **Alt+Down** to reorder. **Esc** cancels a drag.
  - **Share** saves a preset to a file; **Import** reads one.
  - If Immage cannot read your presets, the dialog says so and saves no preset
    changes, so the presets already in the file stay as they are.

## Destination

**Save to**: **Folder** or **Immich album**.

For a folder, choose from **Folder**:

- **Same folder as original** saves each export beside its source.
- **Subfolder beside original** creates a subfolder beside each source.
- **Another folder** saves all exports to the folder you choose under **Path**.
- **Subfolder in another folder** creates subfolders under that folder.

For subfolders, the default name is **Export**. Use file tokens (see
[File Name](#file-name)) and `/` for nested folders (`{year}/{month}/{day}`).
Empty tokens are omitted.

- **If a file exists**: **Ask me**, **Add a number**, **Replace it**, or **Skip it**.
  An existing file is replaced only once complete; locked or unresponsive shares
  stop exports beforehand.
- **When Immage adds a number**: with **Add a number**, when the file exists.
  With every choice, a photo also gets a number when another photo in the same
  export, or in an export that is still running, has the same name in the same
  folder. A **Replace it** or **Skip it** you choose when Immage asks about a
  photo applies to that photo. When you apply it to all the rest, a second photo
  with the same name still gets a number.
- **Your original is never replaced**: if you export into the photo's own
  folder with the same name and file type, the export gets a number, also with
  **Replace it**.
- **Show in Finder when done**: opens the export location each time (says
  **Explorer** on Windows, **File Manager** on Linux).

**Export** is available once the destination is set. Until then, a note beside
the button says what is missing, such as a folder.

When the export is done, a message under the photo names the folder. Select
**Show in Finder** in the message to see the files. The button is left out when
**Show in Finder when done** is on, because the folder opens by itself.

For Immich, choose an album or **New album…**. Existing photos join without duplicates.
See [Immich](immich.md).

## File Name

- **Same as original**
- **Custom name + number**: e.g., `Paris-001`. A character that a file name cannot
  hold, such as `/`, becomes `_`.
- **Built from photo info**: a pattern such as `{caption}-{datecaptured}`. Type
  `{` for tokens, use arrows and Enter/Tab to insert.

| Field | Gives |
| --- | --- |
| `{filename}` | original name |
| `{title}`, `{caption}`, `{creator}`, `{copyright}` | Metadata card fields |
| `{datecaptured}`, `{timecaptured}` | capture time |
| `{year}`, `{month}`, `{day}` | date parts |
| `{camera}`, `{lens}`, `{iso}` | camera info |
| `{rating}` | star rating |
| `{seq}` | sequence number |

Dates take formats like `{datecaptured:YYYY.MM}`. Unsupported characters become `_`.

## Format & Size

- **Format**: **JPEG**, **TIFF**, **PNG**, **WebP**, **JPEG XL**, **AVIF**,
  **HEIF**, **OpenEXR**, or **DNG** (`.heic` for HEIF).
- **Quality**: 10-100 (lossless at 100 for JPEG XL).
- **Bit depth**: 8 to 32 bit depending on format. Unavailable options or missing encoders fall back to JPEG.
- **Size**: **Original size**, **Fit long edge to…**, **Fixed canvas…**, or **AI upscale 2×** / **4×**.
- **HDR**: **Off**, **PQ**, or **HLG**. Shown for AVIF, HEIF, JPEG XL, and PNG.
  See [Export an HDR photo](#export-an-hdr-photo).
- **Color space**: **sRGB**, **Adobe RGB (1998)**, **Display P3**, or **ProPhoto RGB**.
  With HDR on: **Rec. 2020** or **Display P3**.
  DNG writes a linear floating-point file with edits baked in.

**Fixed canvas** centers photos on exact dimensions with a canvas color and optional
landscape rotation. Long-edge and canvas fields accept 16 to 30,000 pixels.

AI upscale requires a supported GPU, takes a few minutes per photo, and downloads a 55 MB model once.

### Export an HDR photo

Save a file with brighter highlights for HDR screens, such as recent phones,
tablets, and HDR monitors.

1. In **Format & Size**, set **Format** to **AVIF**, **HEIF**, **JPEG XL**, or **PNG**.
2. Set **HDR** to **PQ** or **HLG**. **Color space** now offers **Rec. 2020**
   and **Display P3**.
3. For **PQ**, set **Peak brightness** in nits. The default is 1000 nits.
   Choose a value close to the brightest screen that will show the photo.
4. Select **Export**.

Choose **PQ** for most HDR photos. **HLG** always peaks at 1000 nits and
shows more naturally on SDR screens that do not read HDR.

The highlights gain range only when the photo's tone mapper uses it. In
Advanced mode, **AgX** and **sigmoid** use the extra range when **Follow
output peak** is on. It is on when the tone mapper was added in Immage 0.52
or later. For an older edit, open the tone mapper's card in Advanced mode and
turn on **Follow output peak**. The switch is shown only while it is off.

HDR needs 10 bits or more: **8 bit** is not offered while HDR is on. HDR is
not offered with **AI upscale**. A screen without HDR shows the file with its
highlights compressed.

## Frame & Captions

Add items with **+**:

- **Frame**: border around the photo (uniform or per-side, in pixels or percentage).
- **Keyline**: thin edge line.
- **Captions**: metadata text in borders or over the photo in nine positions, with font, size, color, and advanced options.

Captions support file name tokens plus shooting info (`mm · f · s · ISO`) and fallbacks (`{lens, unknown lens}`).

![A photo exported with Frame with EXIF](images/export-frame.png)

## Keywords

Keywords added here merge with photo keywords for export.

- **Also add to the original photos**: writes keywords to source files and XMP sidecars.

## Metadata

Choose what data to include:

- **Camera and lens**: make, model, lens name, lens profile, and exposure.
- **Serial numbers and owner name**: gear identifiers (off by default).
- **Location (GPS)**: coordinates, and place names such as city and country.
- **Title, caption, creator, copyright**: also the creator's contact details.
- **Keywords**: also the names of people tagged in the photo.
- **darktable edit history**: stored edit data (off by default).

Capture date is always included.

An option that is off also leaves out what other programs saved in the photo,
such as IPTC fields.

**OpenEXR** files do not include any of this data, whichever options are on.

## Which photos

Choose **Current image**, **Selected (N)**, or **All shown (N)**.

1. Set destination and options.
2. Select photos and click **Export**.
3. Check the progress message or click **Stop** to cancel. Edits are locked at export start.

A photo with [AI Denoise](adjustments.md#ai-denoise) on that has not been prepared
yet is prepared before it exports, so it never exports without the denoise. The
progress message shows **preparing AI Denoise** and its percentage meanwhile:
from under a minute for a 32 MP raw with a GPU to a few minutes on the CPU. The
preview starts preparing its photo when the dialog opens, and shows the denoise
once it is ready.

A generative removal that you have not saved is not in the export. The dialog
shows a note when this applies to a photo you export. See
[Export a photo with a removal](heal.md#export-a-photo-with-a-removal).
