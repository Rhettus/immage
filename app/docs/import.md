# Import

The importer copies photos from a card, camera or folder into your library,
verifies every copy, and marks the photos you already have, on disk or in
Immich. When it is done, the new photos open in Immage.

**If you've used another editor:** it is an import dialog that copies.
The source is never written to, nothing is ever overwritten, and every copy
is checked byte for byte before it counts.

Open it with **Import** at the top of the rail, or ⇧⌘I (triggering **Import**
while it is already open refreshes the active card or folder). It fills the
window; the **×** close button goes back to editing. Reopening Import refreshes
the current card or folder so newly added photos and thumbnails appear.

![The importer with a card selected and duplicates grayed out](images/import-grid.png)
<!-- screenshot: Import with an SD card source, some tiles "In library", destination template visible -->

## 1. Choose a source

- Click a card to import its DCIM folder, or click one folder in its tree.
  Cards open with their folder tree expanded (such as `DCIM` and `100OMSYS`),
  and Import starts on the first card's `DCIM` folder automatically so your
  photos appear right away; **▸** opens or closes a folder.
- On Linux, connect and turn on a supported USB camera. Immage mounts
  GVfs/gPhoto2 cameras automatically and shows both GVfs/gPhoto2 cameras and
  USB mass-storage cameras (such as Panasonic Lumix) with their readable camera
  name and a camera icon instead of a raw device path like `/dev/sdb1`, complete
  with card space (used/total) when reported. Select the camera to browse its
  photos, or click **▸** to browse individual folders.
- **Choose folder…** imports from any accessible folder.
- **Include subfolders** (on by default), **Skip _Rejected folders** and
  **Include videos** narrow what is shown. If you cull in FastRawViewer first,
  pick its `_Selected` folder.

When **Include videos** is on, the importer copies videos into the destination
folder. Play and cull the copied clips in the Library grid after import.

The grid fills as the card is checked. For photo thumbnails, the importer
looks for a camera preview near the start of the file and reads farther
only when needed. A JPEG without a usable embedded preview is decoded
from the original image. A raw and its JPEG show as one tile.

## 2. Choose what to import

A checked photo will be imported. New photos are checked for you. Photos
already in your library are grayed out and marked **In library**; with
Immich set up, ones already on the server are marked **In Immich**.

- Click a photo's checkbox to check or uncheck it. **Check all** and
  **Uncheck all** change every photo shown.
- Clicking a photo highlights it; ⇧-click highlights a range and ⌘-click
  adds or removes one. Checking or unchecking any highlighted photo, or
  pressing Space, does the same to the whole group.
- ⌘A highlights every photo shown; ⌘D, Esc or a click on empty space
  clears the highlight.
- To skip photos you imported another way, highlight them and right-click a
  highlighted tile, then choose **Mark as imported**. Marked photos are
  unchecked and appear under **Duplicates** on later scans. Immage records
  lightweight file metadata (file name, size, capture metadata, and
  modification time) locally without reading or hashing full files over USB,
  so marking large batches finishes immediately without timing out or
  re-reading files. Existing hash-based marks continue to work. Choose
  **Clear imported mark** to restore normal duplicate checking. A mark applies
  to both files in a RAW+JPEG pair.
- Filter to **All**, **New** or **Duplicates**, or hide duplicates.
- Sort by capture time, file name or folder.

## 3. Choose where they go

- **Destination**: your library's top folder. Choose **Browse…** in the list to
  pick it; the list keeps the last 16 destinations you chose.
  The importer reads only from cards, drives and folders you chose, and
  writes only into a destination you chose.
  On macOS, you can browse to a writable NAS share mounted in Finder and
  import directly to it.
- The folder template sorts photos into dated folders. The default makes
  `2026/October`. Tokens include `{YYYY}`, `{MMMM}`, `{MM}`, `{DD}`,
  `{make}`, `{camera}`, `{lens}`, `{focal_length}`, `{aperture}`, `{speed}`,
  and `{original}`; a `/` makes a subfolder.
- A file name template can rename the files. A RAW and its JPEG get the
  same name. Type `{` in either template field to see tokens along with a
  short description beside each suggestion (including format examples for
  `{datecaptured}` and `{timecaptured}`). Keep typing to filter the
  suggestions, use the arrow keys to move through them, and press Enter or Tab
  to insert one.
- You can use the Export names `{filename}`, `{year}`, `{month}`, `{day}`,
  `{datecaptured}`, `{timecaptured}`, EXIF tokens (`{lens}`, `{focal_length}`,
  `{aperture}`, `{speed}`), and trailing-digit tokens `{999}` and `{9999}`
  (which keep the last 3 or 4 digits from the original filename, e.g.,
  `IMG_1234.CR2` gives `1234` or `234`, so `{datecaptured:YYMMDD}_{9999}`
  produces `261205_1234`). All of these appear in `{` autocomplete. The
  capture date defaults to `YYYY-MM-DD` and the capture time to `HHmmss`. Set
  a format inside a token with a pattern like `{datecaptured:YYYYMMDD}`. For
  numbering, `{seq}` starts at `0001` for each batch in capture order, while
  `{counter}` keeps a continuous sequence across imports from `0001` to `9999`
  before wrapping back to `0001`.
- **Paranoid verification** (on by default) reads the card a second time
  to check it.

Dates come from when the photo was taken. If two files would get the same
name, the second gets `_1`, and so on.

## 4. Import

Each file is copied, flushed to disk, read back and checked against the
card. A copy that fails is tried again. At the end, a summary shows how
many were **Imported**, **Already there**, **Skipped** and **Failed**.

Click **Show in Immage** to close the importer and open the first new
photo, in its folder. The destination joins your **Folders** list.

## Duplicates

Automatic local duplicate detection confirms an exact content match.
The importer looks up names and sizes in its local catalog. On larger
cards it groups ready photos into batches. On cards with 20 photos or
fewer it checks each photo as soon as it is ready. Capture time can
narrow down matches, and a file hash confirms duplicates. It reuses library hashes while the recorded file size and
modification time still match.

Turn on **Use Immich** in **Preferences › Immich** to also look up photos
on the server by file name, size and capture time. With the switch off,
card scans use only the local library. An Immich problem never stops an
import. See [Immich](immich.md) for setup.

## Notes

- The importer keeps its own record of what it has imported, apart from
  the standalone Immporter app if you have that too.
  Updating Immage preserves this import history; you do not need to import
  your photos again after an update.
- Its Immich settings are the same ones as in **Preferences › Immich**, so
  the same rules for the API key apply (see [Immich](immich.md)).
