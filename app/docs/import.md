# Import

Copy photos from a card, camera, or folder into your library. Immage checks each
copy, marks files already in your library or Immich, and opens the new photos
when the import finishes. The source is never changed, and existing files are
never overwritten.

Open **Import** on the rail or press **Shift+Command+I**. Import fills the
window. Select **×** to return to editing. Open Import again, or trigger the
shortcut while it is open, to refresh the current source.

<!-- screenshot: Import with an SD card source, some tiles "In library", destination template visible -->

## 1. Choose a source

1. Select a card to browse its **DCIM** folder, or choose a folder in its tree.
   Immage opens the first card's DCIM folder automatically. Select **▸** to
   expand or fold a folder.
2. To use another folder, select **Choose folder…**.
3. On Linux, connect and turn on a supported USB camera. Select its name in the
   source list. Immage shows supported GVfs/gPhoto2 cameras and USB storage
   cameras, such as Panasonic Lumix, by camera name. Card space appears when
   the camera reports it.
4. Set the source options:

| Option | What it includes |
| --- | --- |
| **Include subfolders** | Photos in folders below the selected folder. On by default. |
| **Skip _Rejected folders** | Skips folders named `_Rejected`. Useful with FastRawViewer's `_Selected` folder. |
| **Include videos** | Copies videos too. Play and cull them in the Library after import. |

The grid fills as Immage checks the source. Camera previews are used for photo
tiles where possible. A JPEG without a usable preview is read from the image.
A RAW and its JPEG appear as one tile.

## 2. Choose what to import

New photos are checked automatically. Existing photos are dimmed and labeled
**In library**. With Immich configured, photos found there are labeled
**In Immich**.

- Select a checkbox to include or skip a photo. **Check all** and **Uncheck
  all** apply to every photo shown.
- Select a tile to highlight it. Shift-click highlights a range; Command-click
  adds or removes one photo. Checking a highlighted photo, or pressing Space,
  changes the whole highlighted group.
- Press **Command+A** to highlight all shown photos. Press **Command+D**,
  **Escape**, or select empty space to clear the highlight.
- To skip photos imported by another program, highlight them, right-click a
  highlighted tile, and choose **Mark as imported**. Immage remembers the mark
  for both files in a RAW+JPEG pair. Choose **Clear imported mark** to restore
  duplicate checking. Marked photos appear under **Duplicates** on later scans.
- Choose **All**, **New**, or **Duplicates**, or hide duplicates. Sort by
  capture time, file name, or folder.

An imported mark stores file name, size, capture details, and modification
time. It does not read or hash the full file. Existing hash-based marks remain
valid.

<a id="3-choose-where-they-go"></a>
## 3. Choose where the photos go

Set **Destination** to the top folder of your library. Choose **Browse…** to
select a folder; Immage remembers your 16 most recent destinations. On macOS,
you can choose a writable NAS share mounted in Finder. Immage reads only from
the sources you select and writes only to the destination you choose.

Use the folder template to sort photos into subfolders. The default creates
folders by year and month, such as `2026/October`. A slash starts a new folder.
Available folder tokens include `{YYYY}`, `{MMMM}`, `{MM}`, `{DD}`, `{make}`,
`{camera}`, `{lens}`, `{focal_length}`, `{aperture}`, `{speed}`, and
`{original}`.

Use the file name template to rename imported files. RAW+JPEG pairs get the
same name. Type `{` in a template field to find tokens; keep typing to filter
the list, then use the arrow keys and press Enter or Tab to insert a token.

| Token | Result |
| --- | --- |
| `{filename}`, `{year}`, `{month}`, `{day}` | Original name or capture date parts. |
| `{datecaptured}`, `{timecaptured}` | Capture date and time. Defaults are `YYYY-MM-DD` and `HHmmss`; add a format, such as `{datecaptured:YYYYMMDD}`. |
| `{lens}`, `{focal_length}`, `{aperture}`, `{speed}` | Exposure details from the photo. |
| `{999}`, `{9999}` | Last three or four digits of the original name. For `IMG_1234.CR2`, `{9999}` gives `1234`. |
| `{seq}` | Starts at `0001` for each import batch, in capture order. |
| `{counter}` | Continues across imports from `0001` to `9999`, then starts again at `0001`. |

If two files would have the same name, Immage adds `_1`, then `_2`, and so
on. Dates come from when the photo was taken.

**Paranoid verification** is on by default. It reads the card a second time
to check the copy.

<a id="backup-copy"></a>
### Keep a backup copy on a second drive

Copy every imported photo to a second folder, such as another drive, while you import.

1. Under **Destination**, turn on **Also copy to a backup folder**.
2. Choose the backup folder from the list, or select the folder button to
   browse for one. Immage remembers it with your other destinations.
3. Select **Import**.

Immage copies each photo to the same subfolder and file name under the backup
folder, after the photo is checked in the destination. It checks the backup
copy the same way. An existing file in the backup folder is never overwritten.

The backup folder must not be the destination, inside it, or contain it, and it
cannot be on the card you import from. Your library is only the destination:
duplicate checks and import history never look at the backup folder.

If a backup copy fails, for example because the drive is disconnected or full,
the photo stays imported in your library. The summary shows how many files
could not be copied to the backup folder and lists each file with the reason.
The backup is only made when a photo is imported, so copy those files to the
backup folder yourself after you fix the drive.

<a id="4-import"></a>
## 4. Import the photos

Select **Import**. Immage copies each file, flushes it to disk, reads it back,
and checks it against the source. A failed copy is retried. The summary shows
the number of photos **Imported**, **Already there**, **Skipped**, and
**Failed**. With a [backup folder](#backup-copy), it also shows how many files
were copied there.

Select **Show in Immage** to close Import and open the first new photo. The
destination is added to **Folders**.

## Duplicates

Immage checks local duplicates by exact file contents. It first compares file
names and sizes, then uses capture time to narrow possible matches. A file
hash confirms a duplicate. Saved library hashes are reused while file size and
modification time still match. Immage checks smaller cards photo by photo and
groups ready photos on larger cards.

To also check Immich, turn on **Use Immich** in **Preferences → Immich**.
Immage looks up the file name, size, and capture time. An Immich problem does
not stop the import. See [Immich](immich.md) to set up the connection.

<a id="notes"></a>
## Import history

Immage keeps its import history separately from the standalone Immporter app.
Updating Immage preserves that history, so you do not need to import the same
photos again. Import uses the Immich settings in **Preferences → Immich** and
the same API key.
