# People

People finds the faces in your photos, groups the ones that look alike, and lets you name
them. It is **off until you turn it on**. Face data is biometric: Immage keeps it on this
computer, in a local database, never uploads it, and you can delete all of it in one click.
Nothing is written to your photos or their sidecars.

People is a **Preview**: it works, but how it groups faces and its screens may
still change. A **Preview** tag beside it in the People view and in
**Preferences › Faces** says so.

Open it with the **People** button on the rail at the right, **View > People (Preview)**, or **Shift+P**. It takes the
grid's place; press Shift+P again, G, or Esc from the main page to go back to the grid.

## Turning it on

Until it is on, the People view is one card with three steps.

1. **Model.** The Faces model (YuNet and SFace, about 39 MB). The step shows its state and
   the same Download button as Preferences > General > AI models. A model that is already
   installed there is already done here.
2. **What to scan.** Only the open folder (the default while a folder is open, and then nothing else is scanned), or the whole library: the folders in the Folders card (the default when no folder is open). Folders on a network share are left out unless you allow them or connect an [Immage Accelerator](immage-accelerator.md#optional-face-detection) with Face detection enabled (in which case Immage syncs NAS faces and face pictures from the server into this computer's database while keeping names and review decisions local). With only the open folder, photos added to it later are scanned when Immage reads the folder again: when you open it, or refresh the Folders card.
3. **Start.** Tick *I understand this stores face data on this computer*, then **Turn on
   People**. The box is your consent and is recorded on this computer. The button says why
   it waits (no model, box not ticked) in the line above it.

## The view

The toolbar has three sections, a search, the scan's progress, the face size and the options button.

| Section | What it holds |
|---|---|
| **People** | everyone found in your photos: the people you named first, then the groups with no name yet, largest first |
| **Single faces** | faces that match no other face |
| **Hidden** | people you hid, faces you marked **Not a face**, and unlikely faces, dimmed |

A group is a set of faces that look alike. While there are many larger groups, groups of two faces wait behind
**Show N small groups** at the end of People. New people are added at the end while you look at the grid, and
nothing moves under your pointer: updates wait until the pointer leaves the grid.

The size slider sets the face size, and *Find a person* filters the names. The People button on the rail shows a dot
while there are faces to look at.

### The scan

The toolbar shows the scan: *Finding faces: 1,204 of 48,210 photos - about 2 h left* (the time appears once photos have been timed; for a folder scan the total is the folder's photo count).
The scan slows down while you open or edit photos, and speeds up again when you stop. Names and groups are renewed from time to time during a long scan.

Open the options button at the end of the toolbar for the rest. A dot on the button means there is a note to read.

- What the scan covers: *Library* or *Folder: name*.
- **Pause the scan** and **Resume the scan**. Only People pauses: Smart search and other background work carry on, and what has been found is kept. **Stop** in the activity area under the photo also pauses the scan. A folder you ask for while the scan is paused waits until you resume. Turning People off and on again also ends the pause.
- *N photos could not be read - Show* lists the photos, with **Try again**.
- *N folders offline*: their faces are kept, and scanning resumes when the drive is back.
- *N network folders not scanned*: network folders are left out until you allow them.
- **Turn off People...** and **Delete all face data...** ([Turning off and deleting](#turning-off-and-deleting)).

A problem that stops the scan shows in the toolbar with **Try again**.

### Unlikely faces

Immage sets a face aside as an **Unlikely face** when it is not sure of the face and Smart search sees
few signs of people in the photo, for example an animal, a statue or a wheel. Photos that Smart search
has not analyzed are not affected. Select the face in **Hidden** and choose **Unhide** to bring it
back. Immage does not set that face aside again. A face that looks like someone you named is never set aside.

## Name a person

Give a group a name to see all of that person's photos together.

1. Click **Add a name** under the face.
2. Type the name. People you already named appear below the field: choose one with **Up** and **Down**, or click it.
3. Press **Enter**. The person moves to **Named**. Press **Tab** instead to go straight on to the next group.

**Esc** closes the field and changes nothing. A name that exists is used, never made twice. Typing part of a name
makes a new person unless you choose one from the list.

You can also select a group and just start typing, or press **N** or **F2**. To use only the keyboard, press
**Shift+P**, **Tab** to the grid, the arrow keys to a group, type *Dad*, then **Enter**.

To name only some faces of a group, double-click the group. Its faces open, and **Back** returns.

### Rename a person

Click the name under the face, type the new name and press **Enter**. If the name belongs to someone else, Immage
offers to merge the two people.

## Answer "Same person?"

At the top of People, cards ask about faces that look alike. Nothing is done until you answer.

- **Are these 12 faces Maya?** **Yes** names the faces Maya.
- **Is this Maya?** **Yes** gives the whole group to Maya.
- **Are these two the same?** **Yes** makes two groups one.
- **Are Maya and Sam the same?** **Yes** opens the merge window.

**No** is remembered, and the pair is not offered again. Click the faces on a card to look closer first. The
**X** puts the card away until you start Immage again. After you name or confirm faces, new cards can appear within about a second.

## Merge people

1. Right-click a person and choose **Merge with...**.
2. Choose the other person. The list shows up to 60 people. Type a name to find anyone else.
3. Check who keeps the name, then confirm. The person with more photos is offered first.

To merge several at once, select them and choose **Merge...** in the bar at the bottom. Groups with no name merge at
once: the largest takes the others in.

## Hide a person

Right-click a person or group you do not want to see and choose **Hide**. To bring one back, open **Hidden**, right-click it and
choose **Unhide**. For something that is not a face, such as a pattern, select the face and choose **Not a face**.

To look at a group before you hide it, double-click the group. Its faces open. Click **Hide** at the top to hide all of
them and go back to People. On the page of a person you named, **Hide** is in the **...** menu.

## Selecting, menus and Undo

Click a face to select it and double-click to open it. The round check in a tile's corner adds the tile to the selection.
**Cmd/Ctrl-click** adds or removes, **Shift-click** selects a run, and a drag on empty space draws a rectangle.
**Cmd/Ctrl+A** selects all. **Esc** clears the selection, then goes back one step. The arrow keys, Home, End, Page Up and Page Down move; hold
**Shift** to extend. A bar at the bottom shows how many are selected and what you can do with them.

Right-click a tile, or click its **...** button, for its actions. With several selected, the menu acts on all of them.

| Key | Action |
|---|---|
| Enter | Open the person or group |
| N, F2 or a letter | Name a group or face |
| F2 | Rename a person |
| M | Merge a person |
| C | Change a person's cover |
| H | Hide a person; in **Hidden**, unhide |
| Backspace | Mark a group or face as not a face |

Every change shows **Undo** for five seconds (eight when it touched more than 20 faces) at the bottom ("Named 12 faces Dad."). Further
changes of the same kind join the line; Undo takes all of them back. The line waits while the
pointer or the keyboard is on it. **Ctrl/Cmd+Z** in People takes back the latest change even after the line is gone
(outside a text field; the edit history keeps Ctrl/Cmd+Z everywhere else).

## Faces on the photo

With People on, **Shift+F** (or **View > Show faces on photo**, or the switch in the Library column's **People** card)
draws a box around each face on the open photo in the editor. The boxes follow the picture as you zoom and pan, and
the edit's crop, straighten and rotation; a face the crop leaves out has no box. A solid
outline is a named face, dashed a suggestion, dotted a face nobody has a name for. A named face (and a suggestion) always shows its name above the box; "Unnamed face" shows on hover or keyboard
focus (Tab moves from face to face, left to right). Click a face to name it or give it to someone else in the name box,
or say **Not Maya** or **Not a face**; each is undoable for a few seconds like the rest of People. The boxes are never
part of the photo or an export, and nothing is drawn while People is off.

The **People** card in the Library column (shut until you open it, and absent while People is off) lists the open
photo's faces as chips with a small crop and the name or "Unnamed face". Clicking a chip selects that face's box and
turns the boxes on.

## A person's page

Double-click a person, or press **Enter**, to open their page. Click the name at the top to rename them. The **...** button
has **Rename**, **Change cover...**, **Merge with...** and **Hide**.

The **Photos** tab shows their photos; a click opens the photo in the editor. **Open in Grid** returns to the Grid with
Find's People filter set to this person, shown as a chip you can remove.

The **Faces** tab lists their faces, the suggested ones with a dashed outline. Select faces and choose **Confirm** for a suggestion,
**Move to another person...**, **Not Maya** (remembered) or **Not a face**. Right-click one face and choose **Use as cover** to
make it the person's picture. **Esc** or the back arrow returns to People.

## Finding photos by person

Find has one **People** row, in the Photo group. It lists the people you named here while People is on, and
Immich's people once Find searches Immich; when it lists both, each name says where it is from. Type to add
people: each becomes a chip, and the chip's button flips it between *include* and *leave out*.
**Any of them** keeps photos with at least one of the people, **All together** only photos with all of
them. **No people** keeps photos without faces, **Unnamed faces** photos with a face still to name (both for
this computer's photos only). The row counts as one filter, is cleared by Clear all, and is kept in saved filters:
a saved filter keeps meaning the same person after a rename, a merge or a restore.

Each source shows only photos it can vouch for. A person named here is found in this computer's photos, an
Immich person in Immich's; a person you removed is in no photo. To find someone in both places, set Find to search
both, add the person from each source and keep **Any of them**. **All together** with people from different sources
finds nothing, because no source knows them all. Immich is not yet asked to leave people out
or to find photos without people, so a filter that does either shows no Immich photos.

Preferences > Faces ([Preferences](preferences.md#faces)) has the same switch and deletion, how strictly faces are grouped
as one person, how thoroughly photos are scanned, Reprocess all faces, the model, and the numbers the face store holds.

## Names when photos move

Names stay with your photos when you move or rename them in Immage, also into an
[Immage Accelerator](immage-accelerator.md) folder.

If a later scan misses a face you named, or a photo is missing for a while, Immage keeps the name. It is
back when the face or the photo is found again. **Delete all face data** removes these kept names too.

Move and rename your photos in Immage, not in another program. Immage does not follow a photo that another program
moves, so its faces are found again without names. A photo in an Immage Accelerator folder keeps its names if its file
name stays the same.

If you change the Immage Accelerator folders in Preferences, for example because the share has a new place on this
computer, your names move with the photos. Immage reads the faces from the server again.

## Turning off and deleting

*Turn off People...* stops scanning and keeps your data; no folder stays waiting to be scanned. *Delete all face
data...* removes every person, face, group and crop, and the copies of face data kept from earlier restores, and
turns People off. A scan in progress stops, and the photo it was on is not saved. Your photos are not changed, and
backup files you saved yourself are not touched: delete any that hold People & face data separately. It cannot be
undone.

If a face picture or a kept copy cannot be removed, Immage says which.

Restoring a backup on this computer never turns People on or starts a scan: People's switch, your consent and the
folder to scan stay as they are here, and no folder from the backup is queued.
