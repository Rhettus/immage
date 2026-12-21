# Library Index

The **Library Index** stores folder lists, photo counts, and camera details read once by Immage. Indexed folders remain browsable in the **Folders** card when their drive or NAS is offline.

Indexing is optional per folder. Temporary folders like memory cards or downloads work as before without leaving index entries.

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
- **Stop**: Cancel the task.
- **Check for changes**: Manually scan for new, modified, or deleted files. Immage does not auto-check.

Errors appear in plain text without marking files missing. Click **Try again** to retry.

Progress also appears in the **Folders** card title when collapsed.

## Offline drives

Offline folders appear dimmed under their drive name with preserved counts and subfolders. Click for last-checked timestamps, or click **Check again** to reconnect. Photos cannot be opened or viewed in the grid until the drive reconnects.

## Remove a folder

- Click the icon or right-click the folder and choose **Remove from Library Index…** to keep the folder in your **Folders** list.
- Choose **Remove from List** to remove it from both the list and the index. 

Files, sidecars, and edits are unaffected.

## Immage Accelerator and Immich

- **Immage Accelerator:** When active, its folder is indexed automatically using the local Accelerator index. It is removed when the Accelerator is disabled. Nested or parent folders cannot be added separately, but other folders can.
- **Immich:** Not part of the Library Index. Search via [Find](library.md) with **Search in** set to **Immich** or **Both**.

## Preferences

- **Preferences › General › Library Index:** View index stats, disk usage, and **Rebuild the Library Index…** (re-reads all indexed file info after confirmation; disabled while indexing runs).
- **Preferences › Performance › Local photo cache:** Separate cache used by Find.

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

- **Smart** search for unanalyzed photos (index contains file info, not visual content).
- Grid display of photos from offline folders.
- Automatic background change checking.
