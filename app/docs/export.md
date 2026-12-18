# Export

Export finished photos to a folder or an Immich album. Choose the file size,
format and name, and add borders or captions when you need them.

Open it with **Export** on the rail, or ⇧⌘E.

![The Export dialog: presets, sections and preview](images/export-dialog.png)

The dialog has three columns: presets on the left, settings in the middle,
and a preview of the first photo on the right, which updates as you change
things. Each section folds to a one-line summary.

## Presets

- **Built-in**:
  - **Full Size JPEG**: quality 90, the original size
  - **Web 2048**: quality 85, 2048 px on the long edge, location removed
  - **Frame with EXIF**: 2048 px with a white border, wider at the bottom,
    and captions for the title, the date and the camera settings
  - **Fixed Ratio 4:5**: every photo, landscape or portrait, on a white
    1638 x 2048 canvas, as Instagram shows them, with a thin white edge
    around the photo; location removed
- **My Presets**: your own.
  - **+** saves the settings as they are now as a new preset.
  - **Save** keeps changes to the chosen preset; " (edited)" shows when it
    has some.
  - Double-click a preset to rename it; click its icon to choose another.
  - Drag a preset up or down to change its order. A line shows where it will
    land. Press **Esc** while dragging to cancel. You can also select a preset
    and press **Alt+Up** or **Alt+Down** to move it one place. The built-in
    presets stay where they are.
  - **Share** saves a preset as a file; **Import** reads one. Shared
    presets leave out your folder and album.

## Destination

**Save to**: **Folder** or **Immich album**.

For a folder, choose a destination from the **Folder** dropdown:

- **Same folder as original** saves each export beside its original photo.
- **Subfolder beside original** creates a subfolder beside each original.
- **Chosen folder** saves all exports to the folder selected in **Path**.
- **Subfolder in a chosen folder** creates subfolders under the folder
  selected in **Path**.

Saved presets keep their folder and subfolder settings. A preset saved with
an original-folder option uses the location of each photo at export time.

For either subfolder option, the default name is **Export**. The name can
use the tokens of a custom file name (see
[File Name](#file-name)), filled in from each photo, and each `/` starts a
folder inside the one before: `{year}/{month}/{day}` puts a photo taken on
18 November 2026 in `2026/11/18`, and photos from different days go into
their own folders in one export. `{datecaptured}` follows the chosen date
style. A part whose tokens are all empty, such as `{day}` on a photo with
no capture date, is left out, so that photo goes one level up. When the
name has tokens, the first photo's folder is shown under it.

- **If a file exists**: **Ask me**, **Add a number**, **Replace it** or
  **Skip it**. **Ask me** offers **Use Unique Name**, **Overwrite**, **Skip**
  or **Cancel**, and can apply your answer to every clash. An existing file
  is replaced only once the new one is complete, so an export that fails,
  such as on a full disk, leaves it as it was. If the destination folder is
  on a drive or share that is not answering, **Ask me** stops the export
  before anything is written. **Replace it** and **Skip it** apply to files
  that were there before the export: when two photos in one export get the
  same name, such as a raw and its JPEG or a virtual copy, the second gets
  a number so every photo has its own file. If an export beside the originals
  would replace a source photo in the batch, Immage adds a number to the
  export filename to preserve the original.
- **Show in Finder when done** opens the export location after export. The
  checkbox says **Explorer** on Windows and **File Manager** on Linux.

For Immich, choose an album, or **New album…**. A photo Immich already has
goes into the album without a second copy. See [Immich](immich.md).

## File Name

- **Same as original**
- **Custom name + number**: for example `Paris-001`, `Paris-002`
- **Built from photo info**: a pattern such as `{caption}-{datecaptured}`.
  Type `{` in the pattern to see all available tokens, then type more letters
  to narrow the list. Click a suggestion or use ↑ and ↓ to highlight it and
  press Enter or Tab to insert it at the cursor. Esc dismisses the suggestions.
  **Insert photo info…** also adds a field. **Date style** sets how dates look.

| Field | Gives |
| --- | --- |
| `{filename}` | the original name |
| `{title}`, `{caption}`, `{creator}`, `{copyright}` | from the Metadata card |
| `{datecaptured}`, `{timecaptured}` | when it was taken |
| `{year}`, `{month}`, `{day}` | parts of the date |
| `{camera}`, `{lens}`, `{iso}` | from the camera |
| `{rating}` | the star rating |
| `{seq}` | the photo's number in this export: 001, 002, … |

A date can take its own format: `{datecaptured:YYYY.MM}`. Characters a file
name can't hold become `_`. The example line shows what the first file will
be called.

## Format & Size

- **Format**: **JPEG**, **TIFF**, **PNG**, **WebP**, **JPEG XL**, **AVIF**,
  **HEIF**, **OpenEXR** or **DNG**. HEIF files use the `.heic` extension.
- **Quality**: 10-100 (JPEG, WebP, JPEG XL, AVIF and HEIF). For JPEG XL, 100
  is lossless.
- **Bit depth**: 8 or 16 bit (TIFF and PNG), 8, 10, 12 or 16 bit (JPEG XL),
  8, 10 or 12 bit (AVIF and HEIF), or 16 bit half float or 32 bit float
  (OpenEXR, which has no Quality setting).
  AVIF, HEIF and OpenEXR, and some bit depths, appear only when your system
  can write them. If HEIF is missing, or offers only 8 bit, your system has no
  encoder for the higher depths. A saved choice that is not available shows as
  JPEG.
- **Size**: **Original size**, **Fit long edge to…** a number of pixels,
  **Fixed canvas…**, or **AI upscale 2×** / **4×**.
- **Color space**: **sRGB**, **Adobe RGB (1998)**, **Display P3** or
  **ProPhoto RGB**. JPEG, PNG, TIFF, WebP and JPEG XL files carry the
  chosen space's color profile, so other apps show their colors correctly.
  DNG writes a compressed 16-bit floating-point linear DNG with your edits
  baked in, so Quality, Bit depth and Color space do not apply.

**Fixed canvas** makes every file exactly the width and height you give,
filled with the canvas color. Each photo, with any frame from Frame &
Captions, is fitted inside and centered. **Turn for landscape photos**
swaps the width and height for landscape photos. A photo smaller than
the canvas is not enlarged; it sits in the middle at its own size.

The long-edge and fixed-canvas fields accept 16 to 30,000 pixels. You can
type the full number before the field applies those limits when you press
Enter or leave it.

AI upscale is offered only on a computer with a supported GPU. It makes a
20 MP photo 80 MP (2×) or 320 MP (4×) and takes a few minutes for each
photo. Its model (55 MB) downloads the first time.

## Frame & Captions

Three kinds of item, each added with its own **+** button. They fold to a
summary and can be moved up or down.

Frame & Captions number fields also keep your entry while you type and
apply the field's limits when you press Enter or leave it.

- **Frame**: space added around the photo; nothing is cropped. The same
  width all round, or each side on its own (a wider bottom, for a
  gallery look). Widths are in pixels or a percentage of the short or long
  side.
- **Keyline**: a thin line on the photo's edge, or inset from it.
- **Captions**: text from each photo's info, in the border or on the
  photo, at one of nine positions. Choose the font, size and color; **More**
  adds an offset, opacity and a backdrop box.

Captions use the same fields as file names, and more: shooting info
(mm · f · s · ISO), camera make, focal length, aperture, shutter speed,
exposure compensation and subject distance. If a photo lacks a piece of
info, text after a comma stands in: `{lens, unknown lens}`.

![A photo exported with Frame with EXIF](images/export-frame.png)

## Keywords

Keywords typed here are added to every exported file, along with the
photo's own keywords, so a preset such as one for your website can mark
what it exports with `website`. Type them as in the **Keywording** card,
separated by commas, `Places > Paris` for a hierarchy; click **×** to take
one off. Presets keep them.

The originals are left alone unless you tick **Also add to the original
photos**: each photo exported then gets the keywords too, in Immage and
in its XMP sidecar.

## Metadata

What each exported file says about the photo. Each box adds its part to
the file; presets keep the boxes as they are.

- **Camera and lens**: the make, model, lens and exposure settings, and
  the camera's own notes. For JPEG, Immage writes the name you entered in
  **Lens**, or uses the source photo's lens model or the detected name when
  available. JPEGs also include the subject distance when Immage can read it
  from the photo. See
  [Name a lens for JPEG export](library.md#name-a-lens-for-jpeg-export).
- **Serial numbers and owner name**: the camera's, lens's and accessories'
  serial numbers, and an owner name set in the camera. Off by default, as
  they identify your gear (Flickr, for one, shows them to everyone).
- **Location (GPS)**: where the photo was taken.
- **Title, caption, creator, copyright**: the photo's text fields,
  including any another program wrote into the original.
- **Keywords**: the photo's keywords and those added above.
- **darktable edit history**: the edit itself, as darktable stores it.
  Off by default.

The date taken is always included.

## Which photos

Choose **Current image**, **Selected (N)**, or **All shown (N)** at the bottom.
With several photos selected, the dialog starts at **Selected**.

1. Choose the destination and file options.
2. Select the photos to export and click **Export**.
3. Check the progress message at the bottom left of the photo. Choose **Stop**
   to stop after the current photo. The export uses each photo's edit as it was
   when you started, even if you keep editing.

When export finishes, the message reports the result. It fades after 15 seconds.
Click the message to dismiss it sooner.
