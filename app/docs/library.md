# Library

Browse folders in the grid or filmstrip, then rate, label, keyword, edit, and
organize photos. Immage does not copy files when you add a folder. Ratings,
labels, and keywords are saved in XMP sidecars beside writable photos.
The optional [Library Index](library-index.md) keeps what Immage reads from folders you
add to it, so they can be browsed while their drive is away.

Start with [Folders](#folders) to add a location, [Find](#find) to search, or
[Moving and copying photos](#moving-and-copying-photos) to organize files.
[Saved filters](#saved-filters) remember a search and its filters. For online
collections and remote search, connect [Immich](immich.md).

<a id="videos"></a>
## Work with videos

The Library grid lists supported photos and videos. Supported video extensions
are MOV, MP4, M4V, MTS, M2TS, AVI, WebM and MKV. Playback depends on the codecs
available to your operating system's media decoder.

On Linux, the AppImage brings its own GStreamer plugins for the videos
cameras and phones record: MP4 and MOV with H.264, HEVC or ProRes, AVCHD
(MTS, M2TS), AVI, MKV and WebM. Nothing needs installing.

With NVIDIA graphics under X11, Immage uses your system's WebKitGTK, and with
it your system's GStreamer. Install your distribution's GStreamer base, good
and libav plugins; on Arch Linux these are `gst-plugins-base`,
`gst-plugins-good` and `gst-libav`. Without the good plugins, Immage lists,
marks and filters videos but does not play them or draw their first frame:
tiles keep the video icon, and Culling Preview names the package to install.
Restart Immage after installing it.

Hover a video tile for a muted loop. Single-click to select the clip, or
double-click to open it in Culling Preview. Playback starts muted. Use the
player controls to pause, seek, or turn on audio.
Ratings, rejection, color labels, Pick and keywords work as they do for photos.
On mounted, writable folders, Immage saves these marks in
`<filename>.<ext>.xmp` beside the video. For Immich-only results or folders that
cannot be written, marks are kept in Immage's local catalog instead.

<a id="folders"></a>
## Add and browse folders

Add a folder to the **Folders** card with **+ Add folder…**, or drag it from
Finder or Explorer into Immage. Select a folder to open it; use its arrow to
show or hide subfolders. **Include subfolders** is off by default. Use the
refresh button after adding files outside Immage.

Right-click a folder for **New Folder…**, **Show in Finder** (Explorer on
Windows, the file manager on Linux), **Add to Library Index…** (see
[Library Index](library-index.md)), or **Remove from List** (files remain on
disk). New folders are created on disk. Removing a subfolder also excludes it
from **Include subfolders**. Remove all listed folders on a drive by hovering
its heading, selecting **×** and confirming. You can rename a network share's
heading by double-clicking its name or address.

Drive headings distinguish folders with the same name. Offline folders stay
listed and dimmed. Folders mapped to Immich or Immage Accelerator count as
network shares. Without Accelerator, a disconnected share cannot be browsed.
With Accelerator on, indexed photos can still appear from the local catalog;
offline thumbnails are available only when synced. Mount the share to open the
originals. See [offline browsing](immage-accelerator.md#offline-thumbnail-browsing).

Folder reads on a slow or unavailable share can take longer, but other folders,
local photos, and editing remain available. Immage prioritizes photos you open
or scroll to. A share that stops responding may leave placeholders until you
reopen the folder or scroll to a photo again. Editing takes priority over
background folder reads and thumbnails.

Imported folders join the list automatically. Immage remembers the folder,
scroll position, and last photo between launches, even if you exited from a
search. If the last folder is unavailable, it opens a recent folder instead.
The grid remains usable if the last photo is missing.

![The Folders card with one folder added and Include subfolders off](images/library-folders.png)
<!-- screenshot: Library panel, Folders card open, Include subfolders off, one folder added -->

### Experimental tethering

See [Tethering](tethering.md) for camera pairing, live view, capture review,
shooting sessions, film scanning, and folder watch.

<a id="cached-folder-metadata"></a>
### Folder details kept between visits

Immage keeps a rebuildable local copy of folder metadata, ratings, labels,
keywords, and camera details. It is not the editing library and contains no
originals or authoritative edits. Changed photos and sidecars are reread;
folders on disconnected drives are not treated as empty. A failed cache read
falls back to a normal folder read.

**Preferences > Performance > Local photo cache** shows cache and drive status,
pauses background checks, and clears or rebuilds the cache. Background local
Smart search is optional: choose its model in **Preferences > General > Smart
search (CLIP)**. It runs on the CPU and can slow Immage. Clearing the photo
cache does not remove the model. For network shares, [Immage
Accelerator](immage-accelerator.md) can supply folder listings, filter metadata,
and previews for unedited originals.

[Find](#find) searches local metadata without a server. Filename and metadata
filters do not need a model. Smart search needs the optional model and current
photo analysis. It searches photos as edited, including virtual copies. Photos
that cannot be decoded are omitted until they change or Immage is updated.
When available, **Show more like this** uses the clicked photo and the providers
that can search it: Accelerator, Immich, then local Smart search. The source
photo and its virtual copies are excluded. If no source can answer, Immage says
the photo has not been analyzed.

<a id="thumbnail-previews"></a>
### View photo previews

The grid and filmstrip use embedded JPEG or TIFF previews when available,
including TIFF previews inside DNGs. If Immage cannot decode an unedited photo,
it tries a smaller embedded preview. The preview may look softer and does not
enable editing an unsupported RAW format. Edited photos need a rendered
thumbnail that includes their edits.

<a id="metadata-reads-and-library-workers"></a>
### Metadata and worker settings

**Preferences > Performance > Memory > Library workers** sets how many
metadata reads, thumbnails, and file transfers run at once (2 by default).
Metadata is applied in file order. A photo that does not answer within 30
seconds is reported as unanswered.

## Moving and copying photos

Drag a thumbnail or selection onto a folder in **Folders** to move it. Hold
Alt (Option on Mac) to copy instead. A RAW+JPEG pair and all virtual copies
move together. To choose another or new destination, use **Photo > Move to
Folder…** or **Photo > Copy to Folder…**, or the same command in the right-click
menu. Nothing moves until you confirm.

The confirmation summarizes the photos, destination, free space, and conflicts.
Same-name files with different content can be skipped or kept with a new name.
Tick **Sort into subfolders** to create folders from capture date, camera, lens,
rating, and your text; `/` separates folder levels. The pattern is remembered.
**Include the stacked JPEG, HEIF or ORI files** controls whether collapsed
companions move with RAWs. Each photo travels with its XMP and mask sidecars.

Moves on the same drive rename files. Copies to another drive are verified
before the original is removed. If a copy fails, the original stays in place.
Use the progress bar and **Stop** to manage a transfer; completed photos remain
at the destination. Select **Show** when it finishes to open the destination.
Immage uses **Library workers** (2 by default) to transfer multiple photos.

### Troubleshooting macOS SMB transfers

If a transfer to an SMB share fails, launch Immage from Terminal and reproduce
it with a disposable photo or folder to capture the OS error:

```sh
/Applications/Immage.app/Contents/MacOS/immage 2>&1 | tee "$TMPDIR/immage-transfer.log"
```

Include the `immage transfer:` line and say whether you moved or copied photos
or a folder. You can redact personal path details.

## Dragging photos into other applications

Drag a thumbnail from the grid or the filmstrip out of Immage's window and
drop it into another application, such as a chat or an email, to share the
photo. The whole selection goes when the photo is part of one. What is
shared is the original file, not your edits: to share the edited result,
export it first. Photos on a server (Immich, for example) and videos are not
dragged out, and dropping the photos back onto Immage does nothing.

## Moving and copying folders

Drag a folder in **Folders** onto its destination. Hold Alt when dropping, or
choose **Keep the originals**, to copy it. Immage merges folders with the same
name. For file conflicts, choose **Skip** or **Overwrite**. Skipping a photo
or sidecar keeps that photo's files together at the source.

Photos, sidecars, other regular files, hidden files, and empty subfolders are
included. Symbolic links stay at the source. Copies are verified before a move
removes originals. If a transfer stops, use **Retry** or drag the folder again.
On completion, the Folders panel follows the new path. A same-drive move may
include `.DS_Store` and `Thumbs.db`; copies and cross-drive moves skip them.

<a id="the-filmstrip-and-the-grid"></a>
## Browse photos in the grid and filmstrip

Click the layout icon in the right-hand Library panel header above Culling
to switch between **Grid** and **Justified**. The icon shows the current
layout, and its tooltip describes the layout you can switch to. In the grid,
the left panel shows only library cards; the Navigator appears when you edit
a photo. When panel auto-hide is on, the left panel's pin sits at the top of
the panel and stays there while the cards scroll.
Grid uses fixed-size tiles. Justified arranges photos in rows that use the
available width while preserving each photo's displayed proportions. The last
row can end before the viewport edge. Panoramas can share a row with nearby
photos. A photo that starts a row and spans the available width at the target
height gets its own row. Immage remembers your choice across
restarts. Grid is the default. Videos remain available in both layouts.

When you return from the editor to the same folder or search, the Library
returns to where you left off in the grid. When you quit with a folder grid
open, Immage reopens that folder at the saved row and scroll position. If you
quit from the editor, Immage reopens the photo. Select **Library** to return
to the saved position in its folder. Find stays on **This folder** when you
resume browsing. Use **Show in Library** to jump directly to a photo.

In Justified, the thumbnail-size slider sets the target image height for
each row. Left and Right follow the current sort order. Up and Down move
to the closest photo horizontally in the adjacent row. Hold Shift to
extend the selection, or use Home, End, Page Up and Page Down to jump
through the collection. Switching layouts keeps the selection and keeps
the view near the selected or first visible photo.

As you scroll in Justified, Immage loads sharper thumbnails for visible
photos that need them, including wide panoramas and tiles on high-DPI
displays. The existing thumbnail stays visible while a larger one loads.
Larger thumbnails are cached automatically, so existing libraries need
no cache reset or rescan. Photos served by Immage Accelerator use larger previews
when the server supports them. Older servers and offline browsing can
continue to show the standard thumbnail. With offline thumbnail sync enabled,
Immage refreshes older RAW previews in the background to pick up corrected
orientation from Immage Accelerator.

In **Preferences → Performance → Cache**, hover over the Library thumbnails
bar to see the space used by standard thumbnails, edited photo previews
(teal), and synced Immage Accelerator thumbnails (purple).

The filmstrip under the photo shows the open folder, in the order the
photos were taken. Photos taken at the same moment, such as a raw and its
virtual copies, follow by file name. A photo whose camera recorded no
capture time, as one with a flat clock battery, is placed by the date its
file was last changed. Photos with neither come last. The Library grid uses
the same order. TIFF and DNG results tracked by Edit In follow their original
when the local folder includes it. Each thumbnail shows
the file name and type (**ARW**, **JPG**, ...), and a small sliders mark
beside the type once the photo is edited. Hover over it to see its rating,
labels and reject button. Once a photo is rated or rejected, those show all
the time.

Thumbnails load in the background and prioritize the photos currently visible
in the grid or filmstrip. Scrolling changes that priority; renders already
running finish before the newly visible photos use their slots.

A photo counts as edited once you change something yourself. What Immage
gives a photo the first time it opens (the **New Photos** settings in
[Preferences](preferences.md)) doesn't count, and undoing every change
makes it unedited again. Opening and viewing an unedited photo applies those
defaults in memory without writing an XMP sidecar or re-queuing Smart search
analysis until you make an edit. darktable uses the same rule, and the sidecar
carries it, so its lighttable shows the same photos as altered. Photos
opened in Immage before version 0.23.2 count their New Photos settings as
an edit until you reset them.

Press G, or click **Library** on the rail at the right edge, below
**Import**, for **Grid** view: the whole folder at once. Clicking a photo or
stepping with the Left/Right arrow keys in the grid selects it and updates
Metadata and Keywording without decoding or rendering the full photo in the
editor. Coming back to the grid scrolls it to the photo open in the editor,
even after stepping through others with the arrow keys, and while a large
folder is still being read. Double-click a photo, or press Enter, to open it in the editor. G, Esc
or the **Library** button also leaves the grid, opening the selected photo if
it differs from the one already open. The **Library** button is highlighted
while the grid shows.

In the grid the right-hand panel is **Find** (see below), locked in place: it
has the same width, resize handle, show and hide button, pin and auto-hide
behavior as the editing panel, and the grid narrows to make room for it
rather than sitting under it. The editing tools work on the open photo, which
the grid covers, so choosing one in the rail, such as Adjustments or Masks,
leaves the grid for the open photo and brings the editing panel back. Print
stays beside the grid, as its panel, so you can pick the photos for a sheet.

In the grid, the zoom slider at the bottom sets the thumbnails' size, from
smallest at the left to largest at the right; its label is the size against
the default, and a double-click goes back to the default. Pinch on a trackpad,
or scroll with ⌘ held, over the grid to resize them smoothly; the photo under
the pointer stays where it is. ⌘= and ⌘- make them larger or smaller in an
eased step while the grid shows (in the editor they zoom the photo). The size
is remembered.

Drag the top edge of the filmstrip to make it taller or shorter.

![Grid view with ratings and labels showing](images/library-grid.png)
<!-- screenshot: Grid view of a folder, some photos rated, one rejected, one with a label -->

<a id="selecting-photos"></a>
## Select photos

- Click a photo to open it.
- ⌘-click adds a photo to the selection, or takes it out, without opening
  it.
- ⇧-click selects the run from the photo you clicked last (else the open one) to the one you click.
- ⌘A selects every photo the filters leave showing.
- ← and → step through the photos.

Ratings, labels, rejecting, exporting, virtual copies and Edit In all act
on the whole selection. In the grid the keys follow the selection even when
the open photo is not part of it.

## Apply an editing preset to selected photos

Apply one preset to the photos you selected in the Library grid.

1. [Select photos in the grid](#select-photos).
2. Expand **Editing Presets** in the left panel and choose a preset.
3. Select **Review and apply…**. Check the photo count and the included
   adjustments or module presets, then select **Apply preset**.

The preset applies to the selected local photos. Use **Undo** to reverse the
batch as one action. If the preset includes a Lens name, choose whether to fill
missing names or replace existing ones in the review. See [editing presets](presets-and-looks.md#apply-presets-in-edit-and-the-library-grid)
for module compatibility and Lens options. Camera and format filters are
checked for each photo. Immage rolls the batch back if a module preset cannot
apply to one of the selected photos.

<a id="picks"></a>
## Mark picks

Press **P** or right-click a photo and choose **Pick** to shortlist it for
editing. The context menu shows **Clear pick** above **Reject** when the
photo is picked. Choose **Clear pick** or press **P** again to remove the
mark. In the grid and filmstrip, the action follows the photo selection and includes
collapsed file-stack companions. If any selected photo is unpicked, the
action picks them all. In the culling preview, **P** acts on the photo shown.

Open **Find → Rating & flags → Picked** to show your shortlist. Pick is independent
of star ratings, color labels and rejection. Immage uses the exact XMP
keyword `Pick` as the flag, so photos already carrying that keyword count
as picks.

<a id="rating-rejecting-and-labels"></a>
## Rate, reject, and label photos

| Key | Action |
| --- | --- |
| 1-5 | rate; 0 clears the rating |
| X | reject, or un-reject |
| 6, 7, 8, 9 | red, yellow, green or blue label (purple has no key) |

**Mark** in the bottom bar assigns stars, five color labels, Pick
and Reject to the selected local photos in the grid or editor. A dashed
outline means the selected photos have different values. Click a mark to
apply it to all selected photos, or click it again when they all have it to
clear it. Each color toggles independently. Rating clears rejection, and
Pick stays independent of rating and rejection. A rejected photo keeps its
stars: un-rejecting it gives them back. The controls are disabled
when the selection has no local photos. You can also set the inspected
photo’s rating and labels in the **Metadata** card.

Hover over a grid thumbnail or focus its marking controls to reveal its
stars, Pick flag, Reject and color palette. Assigned marks stay visible as
you move away. Small thumbnails put the marking actions in a single
**Mark photo** menu. A thumbnail action applies to its own tile without
changing the selection. Both sets of controls include the companions of a
collapsed file stack. Expand the stack to mark each member separately.
Immich-only results show their marks read-only.

Press **F6** in the grid to focus the selected tile’s marking controls.
With no selection, F6 goes to the first available tile. **Shift+F6** focuses
**Mark**. Use **Tab** to step through the controls, **Enter** or
**Space** to activate one, and **Esc** to close a marking menu.

You can mark photos as soon as their controls appear while the folder
continues loading. Active filters update as you mark, so a photo can leave
the grid when it no longer matches.

<a id="find"></a>
## Find photos

Open **Library** to find photos in the current folder, all folders, Immich, or
both local and remote libraries. Search by words with **Smart**, or by file
name with **Filename**. Smart search uses the first available provider for
each folder: Immage Accelerator, Immich, then local CLIP. Local Smart search
requires its optional model; filename and metadata searches do not.

### Search and filters

Type in Find's search box; results update after a short pause or when you press
Enter. Set **Search in** to **This folder** or **All folders**, which includes
the folders of the [Library Index](library-index.md#find). With Immich
configured, **Immich** and **Both** are also available. Choose a library in the
**Immich library** picker. The Analysis icon shows local Smart search progress
and pauses/resumes background analysis.

| Group | Filters |
| --- | --- |
| **Photo** | Rating & flags, Edit status, File type, Image dimensions, Keywords, Metadata text |
| **Camera** | Camera, Camera body, Lens, Exposure (ISO, aperture, focal length, shutter speed) |
| **When & where** | Captured date/time, GPS coordinates, Place |
| **Immich** | People, Albums, Favorites |

Select a filter row to open its choices. Active filters apply immediately and
show **✕** to clear that filter. The reset button clears the words and filters.
Rating, capture date, and RAW filters also continue to apply to local folders
after you restart Immage.
In **Both**, local-only fields (such as Camera body and Exposure) exclude
Immich results; Immich-only fields (People, Albums, Favorites, Place) exclude
local results. The row explains when a filter applies to only one source.

- **Rating & flags** sets a minimum star rating, colors, **Picked**, or rejected
  status. **Unrated** shows zero-star, non-rejected photos.
- **File type** lists extensions and includes **All RAW** and **Videos**.
- **Image dimensions** filters orientation, aspect ratio, pixel size, or
  megapixels. These use original dimensions before crop or rotation.
- **Keywords** can match a keyword and its children; **No keywords** finds
  photos without keywords.
- **Metadata text** searches title, description, creator, publisher, rights,
  notes, and version name. Choose one field to narrow the search.
- **Captured** filters by date or, for local photos, time. When a video has no
  capture date, date-only filters can use its file date.
- **GPS coordinates** finds photos with or without GPS data.
- **Camera, Lens, Camera body, and Exposure** list values in the current
  search. Camera body can distinguish physical cameras by serial number.

Filter lists reflect the search scope and other active filters. In **All
folders**, counts cover the full library; long lists can be searched. Choices
apply live. The footer shows the result count, saved filter controls, and
**Copy**, **Paste**, and **Previous**.

Local metadata changes update filters and results. Results from combined
searches load independently; an error from one source does not hide successful
results from another. The grid can load up to 250 results per source page and
loads more as you scroll. Immich trash items are not shown. A verified mapped
Immich path can merge with its matching local photo; virtual copies remain
separate.

[Saved filters](#saved-filters) store the words, mode, search scope, and filters.
A saved Immich search falls back to this computer and reports when Immich is
unavailable.

### Where Find appears

![The Find column in the grid, with a rating and a file type filter on](images/library-find.png)

Find is in the right-hand **Library** panel in Grid view. The **Library**
button opens the grid; use the right-panel icon to show or hide the sidebar.
Filters remain active when you hide the sidebar or leave the grid.

### Saved filters

Select **Save filter…** to name the current search. A **This folder** filter
works in any open folder. In the left sidebar, use **Collections** to open a
saved filter or Immich album. Select a filter to apply it; double-click its
name to rename it, or drag it to reorder. Hover a filter and select **×**, then
confirm, to delete it.

Right-click a saved filter for more choices:

- **Rename**: edit the name in place.
- **Update from current Find**: replace the filter's search with the one Find
  shows now. It is unavailable when they already match.
- **Move up** and **Move down**: change the order without dragging.
- **Delete**: asks before removing the filter.

On Windows and Linux, the menu key or Shift+F10 also opens this menu for the
focused filter.
You can also load filters from Find's **Load** menu or use Alt+1 to Alt+9
(Option+1 to Option+9 on Mac). If you change a loaded filter, choose **Update**
to replace it or **Save as new…** to keep both. Saved filters are included in
the Preferences & library backup.

<a id="rawjpeg-pairs"></a>
## Browse RAW+JPEG pairs

Turn on **Stack RAW+JPEG pairs as one photo** in **Preferences › General**
to show a raw and the JPEG, HEIF or OM System `.ORI` of the same name as a
single stacked thumbnail with a layered shadow behind it and a clickable
format badge (for example, **ARW+JPG ▸**) in both Grid view and the
filmstrip.

Click the badge to expand the stack in place and show the raw alongside its
companion JPEG, HEIF or `.ORI` so you can select, rate, reject or open either
file for editing. Click the badge on any expanded photo (for example,
**ARW ▾** or **JPG ▾**) to collapse the stack back into a single thumbnail.
While collapsed, rating, rejecting, labeling, moving, renaming or deleting
takes the whole pair; while expanded, each visible file acts independently.
Moving or copying a collapsed stack can leave its companions behind; see
[Moving and copying photos](#moving-and-copying-photos).

To group or separate all pairs in the current Grid view, click the
stacked-cards button just before **Before / after** in the bottom toolbar.
Immage remembers this Grid choice while the app is open, including when
you return from editing or change folders, searches, or filters. The next
time you open Immage, the Grid starts with your saved preference.

<a id="virtual-copies"></a>
## Create virtual copies

A virtual copy is a second edit of the same photo. Press
⌘', or right-click and choose **Create Virtual Copy**. The copy starts from
the photo's edit as it is, is listed after the original with a folded
corner, and opens. Each copy has its own sidecar.

To remove one, right-click it and choose **Remove Virtual Copy**. Its
sidecar goes to the Trash; the photo file stays.

<a id="generated-photos"></a>
## Work with generated photos

Generated photos open for editing automatically, including HDR and panorama
merges. Turn off **Open generated photos** in Preferences › General › Workspace
to stay on your current photo and use the completion notification's **Open**.
Successful notifications close after 30 seconds, or when Open or OK is selected.

## HDR Merge

HDR Merge combines bracketed raws, the same scene at different
exposures, into one photo with the range of them all, using darktable's
HDR merge. Select the brackets in the filmstrip or grid, then press ⌃H
or right-click and choose **HDR Merge…**. Turn on **Auto Align** for
brackets shot handheld, so that they line up before they merge; brackets
from a tripod don't need it. Click **Merge**.

Immage writes a new DNG beside the first bracket, named
`<name>-hdr.dng` (then `<name>-hdr_01.dng` and so on). It is merged in
the background while you go on editing, and **Open** at the bottom left
of the photo opens it. The DNG holds the raw data, not a finished
picture: it opens with the new-photo defaults and is edited like any
raw, with Exposure, Highlights and Shadows bringing the range in. The
brackets themselves aren't changed.

HDR DNGs are compressed as 16-bit floating-point files to save disk space
while keeping the merged dynamic range. They preserve their format
identification, color calibration and sensor pattern when copying the
brackets' EXIF, and retain the camera's orientation so portrait and rotated
brackets open upright in darktable and other photo applications. Like a
camera's raw, the DNG carries a preview of the merge as it first opens, so
its thumbnail appears at once, here and in other apps that show previews,
even on a slow drive. Editing the merge doesn't change that preview: Immage
draws an edited photo's thumbnail from the edit. Regenerate an older merge if
it shows a **?** thumbnail and cannot open.

The brackets must be raws from the same camera, of the same size and
orientation. Anything that moves between them, such as people or
leaves, shows as a ghost: Auto Align lines up the camera's movement,
not the subject's.

## Panorama Merge

Panorama Merge and its projection preview are supported on Windows, macOS and
Linux. Official Windows builds include the OpenCV stitching support needed for
both preview and merge. If the dialog says this build cannot stitch panoramas, its engine lacks
stitching support; install a build that includes it.

Panorama Merge stitches overlapping RAW or non-RAW photos, including mixed
selections, into one wide photo. Select the
photos in the filmstrip or grid, then press ⌃M or right-click and choose
**Panorama Merge…**. A preview of your selected photos appears above the
projection choices. Choose a projection to compare its effect:

- **Auto** picks one from how wide the panorama is
- **Spherical** suits very wide panoramas, and those of several rows
- **Cylindrical** suits wide panoramas, and keeps vertical lines straight
- **Perspective** keeps straight lines straight, for architecture, up to
  about 100° across

With **Auto**, the label below the preview shows the projection chosen.
**Auto Crop** cuts away the empty edges the photos leave; toggle it to compare
the crop immediately. With it off, empty edges appear as a checkerboard.

The preview takes a moment to build and updates when you change projection.
Previously viewed projections are kept while the panel is open. The preview
blends the overlapping photos at reduced resolution so you can check their
alignment and color. Both can differ in the full-resolution merge.
If some photos do not overlap, the panel shows how many the preview uses.
If the preview fails, try **Retry** or another projection. You can still click
**Merge** to attempt the full-resolution stitch. Closing the panel cancels
preview work. Previewing does not create a file or change your source photos.

Click **Merge** when you are happy with the projection and crop.

Immage writes a new DNG beside the first photo, named `<name>-pano.dng`
(then `<name>-pano_01.dng` and so on), and lists it after that photo. It
is stitched in the background while you go on editing, and **Open** at
the bottom left of the photo opens it. The DNG holds
linear image data with lens corrections already made. An all-RAW selection
opens with the new-photo defaults, white balance as shot and Lens Corrections
off. A selection containing non-RAW photos uses a common linear color space
and a neutral starting edit. The DNG is edited as one photo. The other edits
of the photos you merged aren't used, and the photos themselves aren't
changed.

Panorama DNGs can also be opened in darktable. RAW merges preserve the DNG's
format identification, camera color matrix and white balance when copying
the source photo's EXIF. Like an HDR merge, the DNG carries a preview of the
panorama as it first opens, so its thumbnail appears at once. If an older RAW
merge shows a **?** thumbnail and cannot open, merge the original photos
again with the updated version.

Before blending, Panorama Merge matches the photos' exposure and color, and
evens out the lens's vignetting (corners darker than the middle), from
the areas where the photos overlap. Photos shot at slightly different
exposures or white balances blend into an even sky, without bands at the
overlaps. It also keeps seams off single-frame borders (such as a dark film
holder or bright light table in camera-scanned film negatives) and prevents
discarded border pixels from bleeding across the seam. The preview uses the
same matching and blending.

The photos should overlap by a third or so. A photo that overlaps none of
the others is left out, and the activity line says so. Stitching runs on OpenCV rather than darktable,
which has no panorama tool. It takes from half a minute to a few
minutes, and a lot of memory for many photos.

<a id="deleting-rejected-photos"></a>
## Delete rejected photos

Immage only deletes photos you have rejected. Reject them with X, select
them (or show only rejected photos and press ⌘A), then right-click and
choose **Delete Rejected Photo…** (with several, **Delete 3 Rejected
Photos…**). They move to the Trash with their sidecars, after you
confirm. A network drive has no Trash, so photos stored on one are deleted
permanently instead; the confirmation says so and offers **Delete**.
Thumbnails disappear immediately while the files move in the background. If deletion fails, an error appears and the folder refreshes to
show any files still present.

<a id="the-right-click-menu"></a>
## Find photo actions in the right-click menu

Right-click a photo, or a selection, for:

- **Rating ›**: five stars down to one, or **No Rating**, with the key (5 to
  0) at the right. A check mark shows the rating every selected photo has.
- **Color Label ›**: Red, Yellow, Green, Blue (keys 6 to 9) or Purple. Choosing
  a label toggles it, as the keys do, and a check mark shows the labels every
  selected photo has.
- **Reject** (X), which reads **Unreject** when every selected photo is already
  rejected.
- **Keywords…** (K), in the grid.

  The first four items rate the photos the menu acts on: the one you
  right-clicked, or the whole selection when it includes that photo. They are
  hidden for Immich results, which keep Immich's ratings until opened.

- **Edit In ›**: send it to another application. See [Edit In](edit-in.md).
- **Move to Folder…** / **Copy to Folder…**: send the photos to a folder you
  choose. See [Moving and copying photos](#moving-and-copying-photos).
- **Create Virtual Copy** / **Remove Virtual Copy**
- **HDR Merge…**, for two raws or more
- **Panorama Merge…**, for two photos or more
- **Adjust Capture Time…** / **Undo Capture Time Adjustment…**
- **Transform ›**: in the grid, rotate clockwise, rotate counter-clockwise,
  flip horizontal, or flip vertical across a photo or selection. Thumbnails
  refresh after each transform.
- **Reset Photo** / **Reset N Photos…**, in the grid when at least one selected
  photo is edited. Confirm to discard the selected photos’ edits. Ratings,
  labels and keywords are kept, and an XMP sidecar that held only the edit is
  [removed](history-and-sync.md#start-over). Check
  **Don’t show this confirmation again** before choosing **Reset** to skip
  future prompts here and in Adjustments. Unedited photos are ignored and
  the item does not appear when none are edited.
- **Show in Library**: jumps to the photo's thumbnail in its folder view,
  expanding and scrolling to its folder in the left panel; useful after
  Smart/CLIP or **All folders** searches. It clears the filters, so every
  photo in the folder shows.
- **Show in Finder**
- **Import Parent Folder**, for an Immich result when Immich is configured and
  enabled in Preferences: add its locally mapped parent to Folders and browse
  its photos. Disabled when no local file is available. See [Immich](immich.md).
- **Show in Immich**, for a photo from an Immich search (hidden when Immich is
  not configured or disabled)
- **Show Results in Immich**, for searches that include Immich (hidden when
  Immich is not configured or disabled, and on local-only searches)
- **Delete Rejected Photo…**

<a id="metadata"></a>
## Read and change metadata

Long labels wrap within their column, leaving at least half of the available
column space for the values.

The **Metadata** card shows the open photo's:

- **File Name** and **Folder**
- **Title**, **Caption**, **Copyright** and **Creator**, which you can edit:
  type, then press Enter or click away. Esc puts back what was there.
- the rating and color label
- what the camera recorded: capture date, dimensions, focal length,
  aperture, shutter speed, ISO, exposure bias, flash, lens, camera and more

### Edit metadata for several photos

Set the same title, caption, copyright, creator, lens name, location, rating
or color label on several local photos at once.

1. In the Library grid, select local photos and open the **Metadata** card.
   The card shows a highlighted **Editing N photos** notice above **Title**.
2. Type in a text or **Lens** field, then press Enter or click away. Esc puts
   back what was there.
3. Confirm the change in the dialog to save it to every selected photo, or
   select **Cancel** to put back the previous value. Select **Don't ask again**
   to apply future batch text, lens and location edits without prompting.
4. Click a star or a color label to set it on every selected photo. A star
   that every selected photo already shows clears the rating. A color label
   that every selected photo has is removed from all of them; otherwise it is
   added to all of them.
5. To set a location, enter coordinates or place the pin under **Location**,
   then select **Apply to N photos**. **Remove location** clears the location
   on every selected photo. Both ask for confirmation first, as the text
   fields do.

If the selected photos have different values in a field, the field is empty
and shows **Mixed**. Leaving the field unchanged keeps each photo's own value.
Type in the field to replace every photo's value. The stars and labels show
only what all selected photos share. **Location** shows **Mixed** when the
photos have different locations, or when only some of them have one.

### Name a lens for JPEG export

Give a manual lens a name or correct the name that appears in exported JPEGs.

1. In the Library grid, select one or more local photos and open the
   **Metadata** card.
2. Enter the lens name in **Lens**, then press Enter or click away. With
   several photos selected, confirm the dialog to save the name to all of
   them. Clear the field to restore the detected name, if available.
3. Export a JPEG with **Camera and lens** enabled to include the name.

Immage saves your entry to the XMP sidecar. Lens Corrections continues to use
the camera's lens information and your chosen correction settings.

<a id="adjust-capture-time"></a>
### Adjust a photo’s capture time

Select photos, then choose **Adjust Capture Time…** in the context menu or
Metadata panel. Enter the correct time for the reference photo. The dialog
previews the offset and number of photos; confirm to shift them all by the
same amount, preserving relative timing. Photos without a valid recorded
time are skipped. Changes go to XMP sidecars; original files stay unchanged.
The context menu can undo the last batch after confirmation.

<a id="location"></a>
### Set a photo’s location

The Metadata panel's Location section accepts latitude and longitude in decimal
degrees (latitude first). **Show map** opens a compact map beside the location
controls. Choose **Expand** to cover the photo area; use the mouse wheel to
zoom, drag the map to pan, or place and drag the pin. Choose **Collapse** to
return to the compact map. Choose **Apply** in either view to save the pin's
coordinates to the photo's XMP sidecar. Moving a location clears the old altitude.
**Remove location** clears GPS coordinates
and altitude in Immage without changing the original photo. An Immage XMP marker
keeps removed camera GPS from returning on reopen; other photo software may
still show GPS embedded in the original. To set or remove the location of
several photos at once, see
[Edit metadata for several photos](#edit-metadata-for-several-photos).

Preferences and other dialogs open above the expanded map. Close a dialog
before using Escape to collapse the map.

Place-name search is optional and requires a Geoapify API key saved in
[Preferences › General › Map search](preferences.md#general). Search results
move the map to the matching place; they do not set the photo coordinates. Set
the pin and choose **Apply** to save a location. Map tiles and manual pin
placement need an internet connection but no search key. Coordinate editing
works offline.

<a id="keywords"></a>
## Add keywords

The **Keywording** card lists the open photo's keywords; click **×** on one
to remove it. When the card shows a photo in a multi-photo selection, **×**
removes the keyword from all selected photos. You can filter by a keyword in
**Find**, select all matching photos, and remove the keyword in one step.
Photos drop out of the filtered results as the removal takes effect.
To add some, type them separated by commas and press Enter.
Type a hierarchy as `Places > Paris`. Suggestions come from the keywords you
have used before. Click a keyword under **Recent keywords** to add it to the
photo or remove it from the photo. Click the **×** beside a recent keyword to
remove it from the saved recent list and hide it from autocomplete, including
in export and Preferences. It stays on any photos that already use it.
Type the full keyword in the **Keywording** card or **Keywords…** dialog and
press Enter to restore it to suggestions and the recent list.

<a id="opening-a-photo-or-folder-from-another-program"></a>
## Open a photo or folder from another app

Another application, or a terminal, can hand Immage a photo or a folder:

```sh
open -a Immage /path/to/photo.arw     # macOS
/path/to/Immage.AppImage /path/to/photo.arw     # Linux
/path/to/Immage.AppImage /path/to/folder
```

For a photo, Immage adds its folder to the library and opens the photo at
once, while the folder's other photos are read into the filmstrip. For a folder, Immage adds it to the library and shows it
as a grid; the photos stay where they are, nothing is copied. Dragging a
photo or folder from Finder or Explorer onto Immage's window does the same,
and so should dropping it on Immage's Dock icon. Only the first path is
used. A program that sends photos with **Open With**, such as digiKam,
works the same way: choose **Other Application** and give it the path to
Immage.
<!-- check: dropping a file on the Dock icon, and whether Immage appears in Finder's Open With menu -->


### Auto Cull

Use Auto Cull to review blur and look-alikes in the current folder. It proposes
keepers and rejects; nothing changes until you apply the result. You can undo
an applied cull.

![Auto Cull's result on a burst, arranged by set, with the Culling card open](images/auto-cull.png)
<!-- screenshot: outdated. Retake it: Auto Cull run on a burst, the review bar over the grid with Start review, and the grid in Folder order with keep and reject badges -->

#### Run a cull

1. Open **Culling** above Find. Choose a preset and review its options.
2. Select **Run Auto Cull**. Immage culls the selection when at least two
   photos are selected; otherwise it culls all photos in the grid. Immich-only
   results are not included. The original RAW, its JPEG, HEIF or ORI
   companions, and its AI Denoise DNGs count as one photo. Auto Cull measures
   the original RAW and gives every file in the stack the same decision. Keep
   AI Denoise DNGs beside the original with the filenames Immage gave them.
   If any file in the stack already has at least one star, Auto Cull proposes
   **Keep** for the whole stack. A starred photo on its own also gets **Keep**.
3. Wait for the activity line to finish. Select **Stop** to end early; no
   decisions are made from an incomplete run. Measured photos can make a later
   run faster.
4. When the run finishes, a review bar appears above the photos and the
   Culling card folds. The grid stays as it was. Follow [Review sets](#review-sets)
   to check the proposals, then apply them.

You can also open the card from **Photo > Auto Cull…** or the Folders
right-click menu. A folder command culls all photos in that folder. The card
shows the scope and progress. Your review, history, and reviewed-set marks
return when you reopen the folder with Culling open. If you closed the review
with **Keep review for later**, the Culling card shows **Review saved** with
**Resume review**.

#### Choose a preset and settings

Immage remembers the selected preset and its adjustments.

| Preset | Starting behavior |
| --- | --- |
| **Quick cull** | Whole-photo sharpness and Accurate look-alikes. Adjust blur and grouping settings here. |
| **General** | Balanced blur; check subject focus only when a photo looks blurry. Closed eyes off. |
| **Portrait** | Check subject focus on every photo; reject closed eyes. |
| **Wildlife** | Stricter blur; check subject focus on every photo; keep fewer look-alikes. |
| **Landscape** | Gentler whole-photo blur and looser grouping. Subject focus is hidden. Closed eyes is hidden for Landscape and Wildlife. |

| Option | What it changes |
| --- | --- |
| **Strictness** | How much blur is allowed. Seven steps range from **Only the worst** to **Very strict**; **Balanced** is the General default. **Outline the softest area** shows where a rejected photo is soft. |
| **Subject focus** | **Whole photo** judges the entire frame. **Check likely blur** checks a face or main subject when the frame looks soft. **Check every photo** checks the subject in every frame, and ranks a set's frames by the subject's sharpness; the frame's **Technical merit** line then names the subject. Requires **Faces** or **Select Subject** models. |
| **Closed eyes** | **Off**, **Reject closed eyes**, or **Reject closed or looking down**. Requires **Faces** and **Eye state** models. A missing, small, turned, or unreadable face is not rejected for eyes. |
| **Find look-alikes** | **Fast** compares light and dark patterns; **Accurate** compares colors and shapes; **Very accurate** also uses CLIP. The default is Very accurate when CLIP is installed, otherwise Accurate. |
| **How alike** | How similar frames must be to join a set. Seven steps range from **Loosely alike** to **Nearly identical only**; **Similar** is the default. |
| **Duplicates to reject** | **More** keeps only the best; **Moderate** also keeps clearly different frames; **Less** keeps more variety. The Best frame always stays. |
| **Highlights** | The share of keepers to mark as highlights, from 0% to 100%. |

AI-dependent settings are unavailable until their models are installed. Use
**Set up** beside the option to open **Preferences > General > AI models**.
Auto Cull never downloads models. If a model is unavailable, the run continues
without that check; the run summary says what was skipped. Very accurate falls
back to Accurate if CLIP cannot be used. It reuses matching results from Smart
search and previous culls. Capture time helps group similar frames, but photos
without a capture time can still be grouped by appearance; file modification
time is not used.

The **?** beside an option explains it. The blur and similarity sliders use
named steps; arrow keys move one step, Home and End go to the ends, and a
double-click restores the preset default. Use **Rules for every set** in the
review's **More** menu to set keep limits for all sets. These changes can be
undone.

#### Review sets

Check each set of look-alike photos, then write the result to your photos.
The review bar above the grid shows where you are and what to do next.

1. Read the bar. In one line it gives the number of sets of look-alikes, the
   blurry photos, and the photos Auto Cull suggests to reject. Hover over
   **Start review** to read how the review works. A warning icon next to the
   count, when it appears, lists notes about the run. Nothing changes on your
   photos until you apply.
2. Select **Start review**. The culling lightbox opens in **Compare** on the
   first set (2 splits by default). Drag the **Splits** slider in the top-right
   toolbar from **1** (Single view) up to **6** to view up to six photos side
   by side. In a set, the **Best** frame stays in the first pane and the other
   frames page beside or below it.
3. Click any pane (or step through every frame of the set with the left and right
   arrow keys) to make that photo active; the active pane has a highlighted
   border. Click the active pane to toggle Fit and **100%** zoom, or use
   **Keep**, **Reject**, or **Make best** (**K**, **X**, or **B**) on any
   pane. The keyboard shortcuts and inspector act on the active photo.
   Select **Full screen** in the top-right toolbar to expand the lightbox to
   fill the screen.
4. Select **Reviewed →** (**Ctrl+Enter**, or **Cmd+Enter** on Mac) to mark
   the set as checked and open the next set that is not checked.
5. If Auto Cull rejected photos for blur that are not in any set, the last
   stop is **Blurry photos**. At **2** splits, the active blurry photo sits
   beside the nearest kept frame; at **3** to **6** splits, blurry photos page
   together. Step through them with the arrow keys and choose **Keep** or
   **Reject** for each. Select **Reject all blurry** to reject every one at
   once. Select **Checked, back to grid** to mark the stop checked and close
   the lightbox. Without blurry photos, the lightbox closes after the last set.
6. When every set and the blurry photos are checked, the bar shows the photos to reject and to keep. Select **Apply…**. The dialog lists the flags Apply will set. Choose the
   rating and color for highlights, then select **Apply**.

In Compare, all displayed panes zoom and pan together, as in the editor's Compare
(see [Compare two photos up close](workspace.md#compare-two-photos-up-close)).
To line up a subject that moved between shots, drag with the middle mouse
button (or hold **Shift + Space** and drag) on one pane. See [Line up a
subject that moved](workspace.md#line-up-a-subject-that-moved).

The segments in the bar, and in the lightbox, show one set each. The wider
last segment, when there is one, is **Blurry photos**. A filled segment is a
set or stop you checked. Select a segment to open it in Compare. In the
lightbox, select **Previous** or press **[** to go back one set. From **Blurry
photos**, **Previous** goes to the last set.

If you stop part way, the bar offers **Resume**, which opens the first set or stop you did not
check. Hover over it to see which one. The checked state of **Blurry
photos** is kept until you quit Immage. **Apply…** is always available: sets you did not check keep Auto
Cull's suggestions, and the dialog says how many.

After you apply, the bar reads **Auto Cull applied** with the number of
rejected photos. Hold the pointer over that text to see the full result.
**Sets to review** leaves the bar, because no set is left to check. Select
**Undo** to restore
the flags the photos had before, or **Done** to close the review. **Undo**
restores photos that have not been changed since the cull.

**Show** chips in the bar filter the grid to **All**, **Sets to review**
(when the grid is arranged by set), **Keep**, **Highlights**, **Reject**,
**Blurry**, or **Duplicates**. **Blurry** and **Duplicates** show only the
photos rejected for that reason. They appear when the run checked for blur or
look-alikes. When the run checked for closed eyes, open the arrow on
**Reject** to show only photos rejected as **Closed eyes**. Filters in Find
continue to apply.

The **More** menu in the bar has:

- **Undo** and **Redo** for your review changes, and **History** to return to
  an earlier state.
- **Rules for every set** to set how many frames each set keeps.
- **Arrange**: **Folder order** keeps the grid as it was. **By set** groups
  the grid into cards in the order of each set's first photo. Open a card to
  see its frames, then use **Quality** or **Time** order, toggle rejects,
  or choose **Compare**.
- **Run Auto Cull again** opens the Culling card.

In a set, **K** keeps, **X** rejects or restores a keeper, and **B** makes
Best. Press **/** or **Ctrl+K** to open the set's **More** menu: move, split,
merge, and keep limits. Press **?** for the shortcut list. Press **Esc** to
close the lightbox. These choices change Auto Cull's suggestion, not the
photo's Pick or Reject flags. Changing set membership or the Best frame clears
the checked mark.

Select **X** at the right of the bar to close the review, or **Done** after
applying. Closing the review expands the **Culling** card. **Keep review for
later** closes it and keeps your changes; select **Resume review** in the
Culling card to continue. **Discard review** closes it and forgets it, so it
does not return when you reopen the folder. Your photos are not changed by
either choice, and a discarded review that was already applied keeps its flags.

Opening the **Find** card during or after a review keeps the open folder and
returns the grid to the position you had before the review. Opening **Find** or
switching to editing during a review also closes the review, as **Keep review
for later** does. Open the Culling card and select **Resume review** to
continue.

Your changes carry into a later cull of the same folder when the photos still
match. Apply writes Reject flags and the chosen highlight rating and label. It
does not move or delete files. A set without a Best frame is allowed, with a
warning. **Reset** in the Culling card clears the current review and restores
the selected preset's defaults; it asks before discarding your changes.

#### Learn from your reviews

Turn on **Learn from my reviews** in **Preferences > General > Auto Cull**
to let Auto Cull learn from the sets you mark reviewed. Confirming its choice
counts as a review. After enough reviews, Auto Cull can use what it learns to
choose the **Best** frame in future look-alike sets. Look for **Your reviews**
in the frame’s **Why** list. Highlights still use technical merit.

See [Auto Cull learning](preferences.md#auto-cull-learning-experimental) for
what Immage saves, when the ranking takes effect, and how to clear it.

### Grid culling shortcuts

Open **Library** from the right rail or press **G** to enter the grid.
The **Culling** card sits above **Find** in the Library sidebar. If the
sidebar is hidden, open it with the right-panel button in the bottom toolbar.
Click a card title or its chevron to expand or collapse it. Click the **Culling Preview** icon in the Culling card's header or press **F** to open the single-photo lightbox.
Expanding the Culling card keeps the grid and current photo selection active.
With **Focus mode** on, expanding one card collapses the others. Alt-click a
card title to keep the others expanded. Focus mode holds when Immage opens a card for you
too: the Library starts with one card open on each side, and **Show in
Library** opens Folders alone. When a cull from before comes back as you open
the Culling card, its review bar appears over the grid. With Focus mode off,
cards open and close on their own, and Alt-click leaves only the clicked one
open. [Auto Cull](#auto-cull) is below.

Press **K** in the grid to keyword selected photos, or the photo under the
pointer when nothing is selected. Shared keywords can be removed from every
target; new keywords are added to every target. Close the dialog before moving
to another selection.

You can also choose **View > Culling Preview**.
The menu command and panel action are available when the grid shows a local photo.
**View > Full Screen Preview** is available for an open photo in the editor.
The panel action and menu use the photo under the pointer, else the selected
photo, else the first photo in the grid; the thumbnail icon opens that thumbnail's photo.

When you leave an edited RAW photo, for another photo or for the grid, Immage
prepares its culling preview in the background, so culling it next opens at
once instead of rendering the edits again. Pasting settings onto RAW photos
does the same for each of them. It waits until the grid's thumbnails have
finished loading, including the fresh thumbnails of the photos you edited or
pasted onto, and until the photo you open next has appeared. It does not run
while culling is open: a photo you paste onto while culling has its preview
rendered again when culling shows it. This starts after you have opened
culling at least once (so the size is known), and is skipped while **Camera
previews** is on.
Opening culling or another folder cancels what is still waiting.

Press **F** over a photo to show a floating preview over the dimmed library,
in a fixed frame covering 90% of the window width and height, without opening it in the
editor. The frame and toolbar stay in place as you browse, zoom, and wait for
more preview detail. Click the dimmed area to close it. Otherwise the first
selected visible photo is used. Subtle triangle buttons outside the preview and the left and right
arrow keys browse the filtered grid; F or Escape returns. Number keys 0–5 set a
rating, X toggles rejection, and 6–9 toggle color labels. The top bar keeps
the filename and position together beside the preview controls. Press **K** or
click **Keywords** to open keywording over the lightbox for the displayed photo.
Click **×** to close the dialog and return to the preview.
To preview another file in a stack, open the filename menu above the photo
and select its JPEG, AI Denoise DNG or another companion. In **Compare**,
each pane has its own filename menu when it shows a stack. **Keep** and
**Reject** apply to the whole stack during Auto Cull review.

When a folder contains RAW+JPEG or RAW+HEIF pairs, the culling preview
toolbar shows a **RAW** / **JPEG** switch (**Pair format**) to show the RAW or
JPEG file first in pairs. Immage remembers your choice across sessions. Solo RAW
photos still show the RAW file, and the filename menu above a photo can still
override that photo on its own.

The grid selection is preserved. The lightbox bottom bar has the same star icons
and color swatches as the main grid bar. Click a star to rate (click the same
star again to clear), or click a swatch to toggle that color label. Rating
clears rejection, as it does elsewhere in the app. Purple is available by click.

Fit uses the largest compatible embedded camera preview for unedited RAWs.
It scales it down to fit the lightbox. Fit never enlarges a picture past its
own pixels: a camera preview or photo smaller than the lightbox is shown at its
own size, centered, and the grid thumbnail shown while the preview loads is
shown small too. The same holds in Compare. For unedited JPEGs, Fit decodes the main image at a size
suitable for the lightbox and applies its orientation. If the camera preview
is unavailable or a JPEG needs color management, Fit uses the render path.
Edited photos show previews made with their edits by default. An uncached
render can take time. Scroll over the photo to zoom smoothly toward **4:1**,
anchored under the pointer; Ctrl-scroll or a trackpad pinch zooms faster. Wheel zoom stops at
**100%** and **50%** when crossing them, as in the editor, and returns to Fit when zoomed out.
Zooming back out to Fit keeps the sharp photo on screen and eases down to it. Single-click the
photo or press **Z** to toggle Fit and **100%** detail. The centered bottom zoom slider
works like the editor’s. Fit is in the middle, with smaller sizes to the left
and up to **400%** to the right. Double-click the zoom control to toggle Fit
and **100%**.
Drag to pan while zoomed (holding **Space** works too); a drag does not toggle
zoom, only a click without moving does. For an unedited RAW, **100%** uses the camera's embedded
preview only when that preview has the full resolution of the photo. Otherwise Immage renders the
RAW, which can take a moment. Double-click opens the displayed photo in the editor.

The tag icon opens **Keywords** (also available with **K**), and the sliders
icon opens the photo in the editor.

Turn on **Camera previews** with the camera icon in the lightbox toolbar. The
icon is highlighted when the option is on. This uses embedded camera
previews for edited RAWs in Fit, including during read-ahead. The toggle
starts off when you open the Library grid. If a camera preview is unavailable,
Fit shows the edited render. **100%** still shows the edited image. Your saved
edits and ratings are unaffected.

### Move on after a rating

Turn on **Auto advance** with the skip icon in the lightbox toolbar to go to the
next photo after each decision.

1. Open a photo in the culling preview and select **Auto advance**. The icon
   is highlighted when the option is on.
2. Press a star rating key (**0** to **5**), a color label key (**6** to **9**),
   **P** to pick or **X** to reject. Immage applies the change and shows the
   next photo.

The next photo follows the last arrow key you pressed: after **Right arrow**
it is the following photo, after **Left arrow** the previous one. At the end
of the list the preview stays on the same photo. When you review an Auto Cull
by set, the preview also stays at the end of the set and does not move on to
the next set, as the arrow keys do. A rating key moves on even when the photo
already has that rating, so you can confirm a rating and continue. Clicking
the stars or the reject button does not move on, and neither does holding a
key down.
In **Compare**, Auto advance also steps through every frame in the set or blurry
stop after **K**, **X**, **B**, a rating, a color label, or **P**. After the
last frame going forward, it marks the set **Reviewed** and opens the next
unreviewed set. Auto advance is off until you turn it on, and Immage remembers
your choice.

The existing grid thumbnail appears immediately at Fit size while a larger preview loads,
so sharper pixels do not make the photo grow. Nearby screen previews stay in memory
while the lightbox is open and appear immediately when revisited.
Screen-sized previews are prepared one at a time in the background, in the last
arrow-navigation direction: the next three photos (or Preferences’ **Read ahead**
count, if larger) are kept ready in memory, and the twelve after them are rendered
into the preview cache, so they load quickly when you reach them. Reviewing an
Auto Cull by set, this continues into the next set's photos once the current set
runs out. Compare reads ahead the same way, at the size of its panes.
If the next photo in that direction is edited, read-ahead starts as soon as
the current Fit preview is ready. Otherwise it waits briefly for navigation
to settle.
Moving to a photo while its matching Fit preview is loading uses the same
request. A photo with an active editor session can load separately so culling
can prepare its current edits.
Enable **Read ahead both ways** to also keep the photos behind ready (the Read
ahead count, at least one). Native detail loads only when requested. Cached previews are reused until the
photo or its sidecars change. This prepares previews, not decoded RAWs for the editor.
More read-ahead can increase disk and rendering work; an already running native
preview must finish before another uncached preview can load. Fit scales the image
to the available viewport; 100% uses image pixels at screen scale and can be panned
inside the same frame. Keywording is also available from the grid photo's
context menu. With a multi-selection, right-clicking a selected photo keeps the
selection as the keyword target; right-clicking an unselected photo targets only
that photo and leaves the selection intact.

## Rename photos

In the Library grid or local Find results, right-click a photo and choose
**Rename…**. Right-click inside a selection to rename the selected photos
together. Immage keeps stacked RAW and JPEG partners on the same base name and
renames a file only once when its virtual copies are selected as well.

Type a new name or build one using the same photo info as the
[Export filename pattern](export.md#file-name). For example, `{caption}-{seq}`
combines the caption with a number in grid order, starting at `001`.
`{originalname}` and `{filename}` both give the existing name before the
extension. For a selection, the dialog shows how many photos are targeted.
The example shows the new filename for the first photo, and Immage checks
every proposed name before you confirm.

Files stay in their folders and keep their extensions. Immage renames their XMP
and edit-data sidecars too. If another file or sidecar already uses a proposed
name, change the pattern before confirming. Immage verifies the new photo and
sidecar paths before reporting success. If a rename fails partway through a
batch, the dialog shows which files were renamed and where it stopped. Find
results and thumbnails update to use the new paths.
