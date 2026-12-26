# Getting started

Open a photo, make a small edit, and export a JPEG. You can use your own
RAW photo or the photo in **Sample Photos**.

## First launch

Download Immage from the [website](https://immage.photo/#download).
On Windows, run the installer. Choose **Just for me** to install without
administrator permission. Choose **Everyone on this computer** to install
for all users. Windows asks for administrator permission for that option.
If you change the installation scope, Immage keeps your settings and caches.
If setup cannot remove an older copy, uninstall that copy and run setup again.

Immage opens a sample photo on the first launch. The quick start guide
points out the main tools. Press the right arrow to continue, or Escape to
close it. Select **Don't show on startup** to skip it next time. Select the
**?** at the bottom of the tool rail to open it again.

![The sample photo open with Library on the left and Adjustments on the right](images/first-launch.png)

## The five-minute tour

1. To use your own photo, open **Library › Folders** and select
   **+ Add folder…**. Choose a folder and double-click a photo in the grid.
   To use the sample photo, go to step 2.
2. Open **Adjustments › Basic** on the right. Move **Exposure** to brighten
   or darken the photo. Double-click the slider to reset it.
3. Press and hold the backslash key to see the photo before your edits.
   Release it to return to the edited photo.
4. Select **Export** in the tool rail. Choose **Full Size JPEG** or
   **Web 2048**. Choose a **Destination**, then select **Export**.

Your JPEG appears in the destination folder. Immage keeps the original
photo and its edit in their folder.

The middle of the title strip says where you are: in the grid, the folder's
full path and how many photos it lists; while editing, the photo's file name
and its folder. When the window is narrow, the start of a path gives way first.
The window's own title, shown in the taskbar and the window switcher, names the
folder or photo too.

## Where your edits go

Immage saves edits as you work. The XMP file beside the photo holds the
edit, rating, labels, title, caption, and keywords. For example,
`P9302114.ORF` has an XMP file named `P9302114.ORF.xmp`.

Keep the photo and its XMP file together when you move or back up a folder.
If a notice says Immage cannot save, check that you can write to the folder
and that the disk has free space. The next edit tries to save again.

When you quit, Immage saves your last edit before it closes. If that takes more
than a second, a message says what Immage is waiting for. Select **Quit anyway**
to close at once. If the edit cannot be saved, you can also select **Keep Immage
open**.

If you also edit in darktable, read [darktable
compatibility](darktable.md#compatibility) before sharing edits between
versions.

## If you've used another editor

| Elsewhere | In Immage |
| --- | --- |
| Catalog | Open folders directly. Immage keeps an XMP file beside each photo. The optional [Library Index](library-index.md) keeps the folders you add to it browsable while their drive is away. You can also connect an Immich library. |
| Import dialog | **Import** copies photos from a card, skips duplicates, and checks each copy. See [Import](import.md). |
| Library module | The **Library** panel on the left, the filmstrip and the grid, opened with **Library** on the rail (G). See [Library](library.md). |
| Develop module | Use [**Adjustments**](adjustments.md) on the right for tone, color, and detail. |
| Masking | **Masks**, including AI Subject, Sky, Background, People and Select Object. See [Masks](masks.md). |
| Spot Removal | **Heal** (Q). See [Heal and clone](heal.md). |
| Presets and Profiles | **Presets**, with live previews, plus 53 film looks. See [Presets and looks](presets-and-looks.md). |
| Export | **Export** (⇧⌘E), to a folder or straight into an Immich album. See [Export](export.md). |
| Edit In | Right-click › **Edit In** to open photos in an external editor. See [Edit In](edit-in.md). |

See [Keyboard shortcuts](shortcuts.md) for the full list.

## System requirements

| | Minimum | Recommended |
| --- | --- | --- |
| System | macOS 15 on Apple silicon or Intel; Windows 10 or 11 (x64), or Windows 11 on ARM (experimental); Linux with glibc 2.35 or newer (Ubuntu 22.04 and later) | the same |
| Memory | 8 GB | 16 GB; 32 GB for photos over 40 megapixels, panoramas and HDR merges |
| Processor | 4 cores | 8 cores or more |
| Graphics | any | a GPU with OpenCL that passes the [GPU check](preferences.md#performance); Apple silicon has one built in |
| Screen | 1280 x 800 | 1920 x 1080 or larger |
| Storage | 2 GB free for Immage and its caches | an SSD, with room for the AI models and the Immich cache if you use them |

Larger photos need more memory to render full-size previews and exports.
If you have 8 GB of memory, close other large programs before editing.
If the computer runs low on memory, try **Small** under [Preferences
› Performance](preferences.md#performance).

## What new photos start with

A photo with no prior edits starts with the **AgX** tone mapper, the
**AgX Default** profile, and the **Default** preset for lens corrections.
A RAW photo also keeps the [exposure compensation set on the
camera](preferences.md#camera-exposure-compensation).
Change the starting settings in [Preferences › New Photos](preferences.md#new-photos).
Photos with an existing edit keep their settings.

## Next

- [Copy photos from a card](import.md)
- [Browse and rate photos](library.md)
- [Crop, straighten and correct perspective](crop.md)
- [Find your way around the workspace](workspace.md)
