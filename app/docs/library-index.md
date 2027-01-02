# Library Index

The **Library Index** stores folder lists, photo counts, camera details, and Smart search analysis in one local index. Indexed folders remain browsable in the **Folders** card when their drive or NAS is offline.

Local folders in the **Folders** list are indexed automatically by default. Network drives stay manual until you add them. You can turn off automatic indexing in **Preferences › General › Library Index**, or exclude any folder or subfolder from its right-click menu.

Immage only reads headers and sidecars. It never modifies, moves, or deletes your photos, sidecars, or adjacent files.

## Folder icons and badges

Indexed folders show database or lightning badges in the **Folders** card. Hover for details:

| Icon | Meaning |
|---|---|
| Folder with solid database | Fully indexed and read by Immage |
| Folder with half-filled database | Partly indexed (some subfolders included) |
| Folder with lightning bolt | Indexed via [Immage Accelerator](immage-accelerator.md) |
| Ring around folder icon | Indexing in progress (dimmed when paused) |
| Yellow folder with database | Needs attention (hover for reason) |
| Dimmed folder with strike-through | Drive or share disconnected |
| Dimmed folder with outlined database | Added, pending index |
| Standard folder | Browsed only, not indexed |

Subfolders inherit parent icons. Total photo counts include subfolders; counts over 99,999 use abbreviations (e.g., 136.7K; hover for full number).

The header displays total indexed folders and photos. Toggle between **Index only** and **All folders** views.

## Add a folder

1. Hover over an unindexed folder and click the **+** folder icon, or right-click and choose **Add to Library Index…**.
2. Indexing starts immediately with progress shown in a small window.

Subfolders inside an indexed folder are covered automatically.

## Partly indexed folders

Folders with selected indexed subfolders show a half-filled icon and no photo count. 
- Click the icon to view subfolders.
- Choose **Index all of [Folder]** to index the entire parent folder. (Unavailable for folders containing the Immage Accelerator).

## What indexing does

1. **Finding photos:** Lists folders and counts photos as discovery completes.
2. **Reading metadata:** Extracts camera, lens, exposure, timestamps, size, location, rating, labels, and keywords.

Hidden folders (starting with `.`) and system directories (`lost+found`, `System Volume Information`, `$RECYCLE.BIN`) are skipped.

You can continue using Immage during indexing. Click a folder icon to view speed, time remaining, and controls:
- **Pause** / **Resume**: Pause or continue indexing.
- **Stop**: Cancel the task. If Immage has not found all photos yet, the folder shows as paused. Select **Resume** to scan the folder again.
- **Reindex**: Read the details of every photo in the folder again, for example when filters show wrong or missing details. Your files, ratings, and edits do not change. On a NAS, this can take a long time.
- **Check for changes**: Manually scan for new, modified, or deleted files. Immage does not auto-check.

Errors appear in plain text without marking files missing. Click **Try again** to retry.

Progress also appears in the **Folders** card title when collapsed.

## Offline drives

Offline folders appear dimmed under their drive name with preserved counts and subfolders. Click for last-checked timestamps, or click **Check again** to reconnect. Photos cannot be opened or viewed in the grid until the drive reconnects.

When you plug a drive in again, its folders come back online, even if the drive now has another name or place on your computer, such as **Extreme SSD 1**. Immage recognizes the drive by its identity and by the photos it found there before, with their sizes and dates. A different drive with the same name stays separate, and so does a camera card whose files have the same names as another card's. A folder with no photos indexed yet has nothing to be recognized by, so it stays offline. To bring it back, [remove the folder](#remove-a-folder) and [add it](#add-a-folder) again.

## Exclude a folder

1. Right-click a folder or subfolder in the **Folders** card and choose **Exclude from Library Index**.
2. Immage removes its entries from the index and skips it in future scans and visits.

To index it again later, right-click it and choose **Include in Library Index**, or remove it from **Excluded folders** in **Preferences › General › Library Index**. Hidden folders are always excluded.

## Remove a folder

- Click the icon or right-click the folder and choose **Remove from Library Index…** to keep the folder in your **Folders** list. Automatic indexing then skips this folder. To index it again, choose **Add to Library Index…**.
- Choose **Remove from List** to remove it from both the list and the index.
- The confirmation dialog shows the full folder path and how many indexed photo entries and Smart search analyses will be removed, then displays **Removing…** until the removal finishes. Your photo files, sidecars, and edits on disk are never touched.

Files, sidecars, and edits are unaffected.

## Smart search analysis

When [Smart search](preferences.md#set-up-smart-search) is set up, Immage analyzes the photos of indexed folders in the background. You do not need to open the folders first. Photos in folders that are not indexed are analyzed after you open the folder.

New subfolders are analyzed after you open them or index the folder again. The analysis of a photo is kept when you index a larger folder around it.

## Immage Accelerator and Immich

- **Immage Accelerator:** When active, its folder is indexed automatically using the local Accelerator index. It is removed when the Accelerator is disabled. Nested or parent folders cannot be added separately, but other folders can.
- **Immich:** Not part of the Library Index. Search via [Find](library.md) with **Search in** set to **Immich** or **Both**.

## Preferences

- **Preferences › General › Library Index:** Turn automatic local indexing on or off, view index stats and disk usage, pause or resume background Smart search analysis, **Clear embeddings**, manage **Excluded folders**, or **Rebuild the Library Index…** (re-reads all indexed file info after confirmation; disabled while indexing runs).

## Find

With **Search in** set to **All folders**, [Find](library.md) searches the Library Index across unopened and offline folders. 

- Matches file names and filters for rating, labels, keywords, type, camera, lens, exposure, size, date, and GPS.
- Opened photos reflect immediate edits/ratings before the next check.
- Unread file headers match by name and type.
- Titles, captions, and missing-attribute filters (e.g., **Unrated**) require opening the folder.
- **Search in › Both** combines [Immich](immich.md) results, showing Immich thumbnails that open offline (requires folder mapping).
- **Smart** search queries active **Folders** list folders only, excluding the index.

## Statistics

[Statistics](statistics.md) reads counts directly from the Library Index, supporting offline drives. View the **Library Index** tab for index status and scan coverage.

## Not in this version

- **Smart** search for photos that are not analyzed yet.
- Grid display of photos from offline folders.
- Automatic background change checking.
