# Catalog

The **Catalog** keeps what Immage reads from a folder once, so the folder's
photos can be counted and browsed later, even when the drive or NAS they are on
is away. It sits beside your **Folders**, not in place of them: the Folders card
works exactly as before, and you can use either, or both.

Immage only reads. Indexing reads file headers and sidecars on your computer. It
never changes, moves or deletes your photos or their sidecars, and it writes
nothing next to them.

## Folders and the Catalog

| | Folders | Catalog |
|---|---|---|
| What it is | A folder you opened | A folder Immage has indexed (a **source**) |
| Needs the drive | Always | Only to index and to open originals |
| Shows | Photos as they are on disk | Photos Immage has read: counts and cached details |
| Where | **Library** panel, **Folders** card | **Library** panel, **Catalog** card |

A folder can be in both lists. Adding a folder to the Catalog does not take it
off the Folders list.

## Immage Accelerator and Immich

The Catalog is one place for your indexed photos, whoever indexed them.

- With [Immage Accelerator](immage-accelerator.md) set up, its folder is added
  to the Catalog by itself, as its first source, under **Immage Accelerator**
  and marked **Accelerator**. Its folder tree and photo counts come from the
  Accelerator's index, which Immage keeps on this computer, so they can be
  browsed while the server or the share is away. Immage never indexes that
  folder itself: it has no **Index now**, **Pause** or **Remove from
  Catalog**. Click it, or press **…**, to see what the Accelerator's index
  says (syncing, ready with its number of photos, or a problem). It leaves the
  Catalog when you turn the Accelerator off, and follows it when you change
  its folder.
- A folder inside the Accelerator's folder, or one that holds it, cannot be
  added as a source; the dialog says why. If you set up the Accelerator after
  adding such a folder, the source stays in the list but is not scanned, and
  the Accelerator's card says how many sources it covers.
- This holds while the Accelerator's server is away: its folder stays the
  Accelerator's, so the same photos are never indexed twice.
- Other folders, on this computer, a drive or another NAS, are added as usual,
  also while the Accelerator is on, and Immage indexes them itself. Adding one
  is your choice, and the index reads only file headers and sidecars with its
  own time limits.
- [Immich](immich.md) is not part of the Catalog: its photos are found through
  Find, as before. A folder that Immich also knows can be a source.

## Adding a folder

- Click **+** in the Catalog card, or **+ Add folder to Catalog…**, and choose
  a folder in Immage's folder browser (below).
- Or right-click a folder in **Folders** and choose **Add to Catalog…**.

A dialog says what the folder is (a network share with its host and share, a
drive, or a folder on this computer) and repeats that Immage only reads. Click
**Add and index**. A folder that is already inside a source, or that contains
one, is refused with the reason. A share that is asleep is woken by adding it.
A folder whose drive is not connected cannot be added yet.

### The folder browser

**Add to Catalog** opens Immage's own folder browser, in the app's theme.

- **Places** on the left: your home folder and its Pictures, Desktop and
  Documents folders, the computer's root, each drive and network share that is
  mounted (a share that is not answering is marked **Offline**), and the
  folders already in the Catalog.
- The bar above the list shows where you are as a path of folders; click one to
  go there. Click the pencil, press Ctrl+L or type `/` to type or paste a path
  instead, and press Enter.
- The list shows folders only, never files. Tick **Show hidden folders** to see
  those starting with a dot.
- A slow or disconnected share never freezes the window: the list shows
  "Reading folder…" and then a message with **Retry**.
- **Select this folder** chooses the folder being shown; double-click a folder
  or press Enter on it to go into it. Arrow keys move, Backspace or Alt+Left
  goes up a folder, Ctrl+Enter selects, Esc cancels.

The browser only reads folder names; it never creates, renames or deletes
anything.

## The index

The first index of a source runs in two steps, shown in the Catalog card under
the list:

1. **Finding photos**: listing the folders. The count rises until the whole
   folder has been seen.
2. **Reading metadata**: camera, lens, exposure, time, size, location, rating,
   labels and keywords from each file's header and sidecar.

Hidden folders (names starting with a dot) and a drive's own system folders
(`lost+found`, `System Volume Information`, `$RECYCLE.BIN`) are skipped.

Each step shows its numbers in place (for example "41,860 of 98,200 - 118 a
second"). The time left is a range ("About 9 min left (could be 6 min to 12
min)"), shown only once the speed is steady and never while paused. You can
keep using Immage while it runs.

- **Pause** stops after the work in flight and keeps everything done. **Resume**
  continues. **Stop** ends the index for good; a later **Check for changes**
  starts again from the folder.
- When it ends, the card says "is ready" with the number of photos, how many
  could not be read (they stay listed, nothing is hidden or removed) and
  **Open**.

If something goes wrong the card says so in plain words and nothing is marked
missing: the connection was lost, the disk is full, some folders could not be
read (no access, or they did not answer in time), the folder is indexed by Immage Accelerator, or the index stopped with
a reason. **Try again** starts it again.

## The Catalog card

Each source is a row with its photo count and one symbol. The symbol is also a
word in its tooltip, and the shape is different for every state:

| Symbol | State |
|---|---|
| Solid dot | Online |
| Ring that fills | Indexing (its fraction shows in the tooltip) |
| Two bars | Paused |
| Triangle | Needs attention (the tooltip says why) |
| Empty ring | Offline |
| Dotted ring | A share that is asleep, or not indexed yet |

Sources on the same drive or share are grouped under its name, with a word for
whether it is online. Each source is the top of its own folder tree: click the
arrow to open it into its folders, and click a folder to open it in the grid.
Right-click a source, or use the **…** button, for **Open in Library**, **Cull
this folder…**, **Pause** / **Resume** / **Stop**, **Check for changes** (or
**Index now** the first time), **Show in Folders**, **Show in the file
manager**, **Copy path** and **Remove from Catalog…**.

Removing a source says how many photos leave the Catalog. Your files, sidecars
and edits are not touched, and if the folder is in your Folders list it stays
there.

### Folders in the Catalog

Every folder of a source shows how many photos are in it: the photos in it and
in all its folders below it while **Include subfolders** is on, only the ones
directly in it while it is off, as the grid will show them. Counts come from
the Catalog, never from the drive, so the tree opens at once and works with a
NAS asleep or unplugged. Above 99,999 a count is abbreviated (1.2M); hover it
for the whole number. A folder that is gone from the disk disappears from the
tree unless photos of it are still in the Catalog; a folder with no photos
shows 0, dimmed. A folder the index could not read shows a triangle.

While a source is being indexed its tree grows as folders are found, and the
counts rise in place, refreshed about every two seconds. Nothing opens by
itself, and until the first folder is found the row under the source says
"Finding folders…".

The tree works from the keyboard: Up, Down, Left, Right, Home, End, Enter or
Space to open a folder, `*`, the Menu key or Shift+F10, and type-ahead. The
folders you have open are remembered between launches.

A folder opened from Folders is marked in the Catalog tree with a small dot
when the same folder is in both. A folder's menu in the Catalog has **Open**,
**Cull this folder…**, **Show in Folders**, **Show in the file manager**,
**Copy path**, and a grayed line saying which source it is part of. A folder
cannot be removed from the Catalog by itself: move photos in Folders and the
Catalog follows on its next check.

### Folding the card

Click the **Catalog** header (or focus it and press Enter or Space) to fold or
open the card; Alt-click folds the others. With **Focus mode** on, the Catalog
and **Folders** can stay open together: opening one keeps the other open when
it was, and opening any other Library card folds both. A folded card still shows the work in
its header: a ring and **Indexing 1,240 / 8,000** (or **Finding photos** while
the folders are still being listed), **Paused**, and a triangle when any source
needs attention. In a narrow panel the text shortens to the count, then to a
percent, then to the ring alone; hover it for the full line.

## A source that is offline

When a drive or share is not connected, its row is dimmed, with an empty ring.
Its photos stay counted in the Catalog and its whole folder tree stays
browsable. Clicking an offline folder selects it and shows a card with the
number of photos, when the source was last checked, and **Check again**, which
looks at the connections once more and opens the folder if its drive is back.
Its photos are not shown in the grid while it is away. Nothing is changed or
queued while it is away.

## Folder menu

Right-click a folder in **Folders**: **Add to Catalog…** for a folder that is
not in the Catalog. For one that is, **Show in Catalog** (which opens the
Catalog's tree to the folder) and, for a source's own folder, **Remove from
Catalog…** instead.

## Preferences

**Preferences > General > Catalog** shows how many sources and photos the
Catalog holds and how many are online, what the Catalog uses on disk, and
**Rebuild catalog**. Rebuild reads every photo's file information again. It
asks twice: the first click shows "Rebuild N photos?" with **Cancel** focused,
and only **Yes, rebuild** starts it. Your files and sidecars are not touched.
It is refused while an index is running.

The **Local photo cache** under Preferences > Performance, which Find reads, is
separate from the Catalog.

## Not in this version

- Statistics and Find over the Catalog, and thumbnails made by the Catalog.
- Showing an offline source's cached photos in the grid.
- Checking sources automatically when Immage starts.
