# Library Index

The **Library Index** keeps what Immage reads from a folder once: its folders,
how many photos are in them and each photo's camera details. An indexed folder
stays browsable in the **Folders** card while the drive or NAS it is on is away.

It is optional, and chosen folder by folder. Folders you only look at for a
moment, such as a memory card or a download, work as before and leave nothing
behind in the index.

Immage only reads. Indexing reads file headers and sidecars. It never changes,
moves or deletes your photos or their sidecars, and it writes nothing next to
them.

## One list, with an icon

Every folder is in the **Folders** card. Indexed folders show a database or
lightning badge on their folder icon; rest the pointer on it for the same in
words:

| Icon | Meaning |
|---|---|
| Folder with solid database | In the Library Index, read by Immage |
| Folder with half-filled database | Partly indexed: some folders inside it are in the Library Index |
| Folder with lightning bolt | In the Library Index through [Immage Accelerator](immage-accelerator.md); half filled when only a folder inside is |
| Ring around the folder icon | Being indexed; the ring fills as photos are read. Dimmed: paused |
| Yellow folder with database | Needs attention; rest the pointer on it for the reason |
| Dimmed folder with database and a line through it | The drive or share is not connected |
| Dimmed folder with outlined database | Added, but not indexed yet |
| Standard folder | You are only browsing this folder |

Subfolders inside an indexed folder inherit its icon. Indexed folders also show
how many photos they hold, everything inside them included. Above 99,999 the
number is shortened (136.7K); rest the pointer on it for the whole one.

Above the list is the number of folders and photos in the index. **Index only**
lists just the indexed folders, and **All folders** goes back to the whole list.

## Add a folder

Rest the pointer on an unindexed folder and click its folder icon (with a **+**)
to add it. You can also right-click the folder and choose **Add to Library
Index…**. Indexing starts at once, and a small window shows its progress.

The grid of a folder that is not indexed has a line above it with the same
choice. Close the line and it stays away.

A folder inside an indexed one is already covered.

## Partly indexed folders

A folder with some indexed folders inside, such as **Pictures** with only
**Birds** added, has a half-filled icon, so you can tell while it is folded. A
ring around it means one of them is being indexed, and a yellow dot that one
needs attention. It shows no photo count, as only part of it has been read.

Click the icon for the list of those folders, and click one to open it. **Index
all of Pictures** indexes the whole folder instead: the folders inside become
part of it, and their photos are read again. This is not offered for a folder
that holds the Immage Accelerator's.

## What indexing does

1. **Finding photos** lists the folders. The count rises until the whole folder
   has been seen.
2. **Reading metadata** reads camera, lens, exposure, time, size, location,
   rating, labels and keywords from each file's header and sidecar.

Hidden folders (names starting with a dot) and a drive's own system folders
(`lost+found`, `System Volume Information`, `$RECYCLE.BIN`) are skipped.

You can keep using Immage while it runs. Click the folder's icon at any time to
see how far it is, the time left once the speed is steady, and:

- **Pause**, which keeps everything done, and **Resume**.
- **Stop**, which ends it. **Check for changes** starts again later.
- **Check for changes** on an indexed folder, which picks up new, changed and
  deleted photos. Immage does not check by itself.

If something goes wrong, the window says so in plain words and nothing is
marked missing. **Try again** starts it again.

With the **Folders** card folded, its title still shows the progress.

## When a drive is away

The folder is dimmed under its drive's name, with its count and its folders
still there to look through. Clicking it says when it was last checked;
**Check again** looks for the drive. Its photos cannot be opened or shown in the
grid until the drive is back.

## Take a folder out

Click the icon, or right-click the folder, and choose **Remove from Library
Index…**. The folder stays in your **Folders** list. **Remove from List** takes
an indexed folder off the list and out of the index together, after asking.
Your files, sidecars and edits are not touched either way.

## Immage Accelerator and Immich

With Immage Accelerator on, its folder is in the Library Index by itself. Its
folders and counts come from the Accelerator's index, which Immage keeps on this
computer, so Immage does not read that folder again. It leaves the index when
you turn the Accelerator off. A folder inside the Accelerator's folder, or one
that holds it, cannot be added as well. Other folders, on the same NAS or
elsewhere, can.

[Immich](immich.md) is not part of the Library Index. Its photos are found
through Find with **Search in** set to **Immich** or **Both**.

## Preferences

**Preferences › General › Library Index** shows how many folders and photos are
indexed, the disk space used, and **Rebuild the Library Index…**, which reads
every indexed photo's file information again after asking. It is refused while
indexing is running.

The **Local photo cache** under **Preferences › Performance**, which Find also
reads, is separate from the Library Index.

## Find

With **Search in** set to **All folders**, [Find](library.md) also searches the
Library Index, so it finds photos in folders you have never opened, and while
their drive is away. File names work, and so do the filters for rating, labels,
keywords, file type, camera, lens, exposure, size, date and GPS. The lists in
Find count these photos too. An indexed folder is searched even when it is not
in your **Folders** list.

- A photo you have opened in Immage is found by what Immage knows of it, so a
  new rating or edit counts at once, before the next **Check for changes**.
- A photo whose file information is not read yet is found by its name and type.
- The index does not hold titles and captions. The filters for them match only
  photos whose folder you have opened.
- A file whose header Immage cannot read is found by its name, its type and what
  its sidecar says. It is not listed under filters for something missing, such
  as **Unrated** or **No keywords**.
- With **Search in** set to **Both**, a photo that [Immich](immich.md) has too
  is listed once, as Immich's result: it shows Immich's thumbnail, and opens
  while the drive is away. This needs Immich's folder mapping.
- **Smart** search does not use the index: it searches the folders of your
  **Folders** list, as before.
- A result on a drive that is away is listed, but cannot be opened until the
  drive is back.

## Statistics

[Statistics](statistics.md) counts the photos of the Library Index from what it
already read, so it works while a drive is away. Its **Library Index** tab shows
what the index holds and how much of it is read.

## Not in this version

- **Smart** search of photos that Immage has not analyzed: the index holds file
  information, not what is in the picture.
- Showing the photos of a folder whose drive is away in the grid.
- Checking for changes automatically.
