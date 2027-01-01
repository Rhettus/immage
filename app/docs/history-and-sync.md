# History, undo and copying settings

Undo edits, return to an earlier point in the current session, or copy chosen
settings to other photos.

## Undo and redo

⌘Z undoes the last edit; ⇧⌘Z redoes it. The undo and redo buttons in the
toolbar under the filmstrip do the same, including inside the crop tool. A
continuous slider drag counts as one step.

## The History card

The **History** card in the left panel shows this session's edits above
the history the photo opened with. The card appears while you edit a photo,
not in the Library grid. Click a session step to return to it.
Later steps turn gray; use redo to restore them. The eye button hides modules
that are switched off.

When an [AI assistant edits the open photo](ai-assistant.md#let-the-assistant-edit-the-open-photo),
each of its changes is one step labeled **Assistant:** and the name of the
change, such as **Assistant: Exposure**. If you or Immage stop it before it
finishes, the label ends with **(stopped)**. Undo and redo work on these steps
as on your own.

Hover over an opening-history row to see its controls. Use **switch** to turn
an unfamiliar module on or off, **delete** to remove it, or **reset** to return
a module controlled by Immage sliders to its starting values. Some required
modules have no controls. Removing a darktable default module restores its
default settings.

**Compress history** folds this session's edits into the saved history and
drops steps you already undid. You can no longer undo past the compressed
point. Immage saves history in this compact form when you close a photo.

To discard steps after a chosen point, click that step, then Ctrl-click
**Compress history** (⌘-click on Mac). Later steps are removed and cannot be
redone.

To go back beyond the current session, use [Start over](#start-over).

### Start over

Choose **Start over** in the History card or **Photo › Discard History** to
remove the full edit and apply your **New Photos** defaults. This also removes
the photo's tone mapper, exposure compensation, orientation and modules added
in darktable. Undo restores the history as one step.

**Photo › Discard History** is not available in Library Grid view. There,
right-click edited photos and choose **Adjustments › Reset Adjustments**.
Immage asks for confirmation. You can skip future prompts
for grid resets and **Reset all** by checking **Don’t show this confirmation
again**. Unedited photos in a mixed selection are skipped.

**Start over** and **Reset Adjustments** keep the photo's rating, color labels,
keywords and other metadata. If the XMP sidecar held only the edit, Immage
removes the sidecar. The **Copyright**, **Creator** and keywords that Immage
adds to edited photos from **Preferences** do not keep the sidecar. Immage keeps
the sidecar when it holds anything else, or when the photo has virtual copies.
Undo writes the sidecar again.

If Immage cannot read a metadata field, it checks every selected photo before
resetting any of them. The error names each field to replace in the **Metadata**
panel. No history is removed when this check fails.

### Reset a photo and delete its sidecar

Return a photo to how it came from the camera, without your ratings or
keywords.

1. In Library Grid view, right-click the edited photo and choose
   **Adjustments › Reset Adjustments**. For several photos, select them first.
2. Check **Also delete the sidecar**. This also deletes the rating, color
   labels, keywords and other metadata you added. Metadata from the camera
   stays.
3. Select **Reset**. The photo is unedited and its sidecar is gone. Undo
   restores the edit, the metadata and the sidecar.

A photo with virtual copies keeps its sidecar and metadata. The option is off
each time the confirmation opens. If you chose not to show the confirmation,
Immage resets the edit only.

![The History card: one snapshot at the top, then the slider moves and the steps the photo opened with](images/history.png)
<!-- screenshot: Library panel, History card open, several steps above the opening stack -->

## Compare snapshots of an edit

Try another look and compare it with an earlier stage of the same edit.

1. Open your photo and edit it to a stage you want to remember.
2. In the **History** card, select the camera button, **Take snapshot**. A row
   appears under **Snapshots**, named after the current History step.
3. Keep editing.
4. Select the snapshot. The before/after view opens. The snapshot is on the
   before side, labeled with its name. The after side is your current edit.
5. Move a slider to see your edit change. The snapshot stays as it was.
6. Press **Y** to change the layout. To stop comparing, select the snapshot
   again or press **Esc**.

To manage a snapshot, select the **⋯** button on its row, or right-click the
row:

- **Restore** brings the snapshot's edit back. It is one History step, so undo
  returns the edit you had before.
- **Rename** changes its name.
- **Delete** removes it. Immage does not ask first.

Snapshots last until Immage closes. They are not written to the XMP sidecar.
Each photo can have 10. They stay with the photo when you open other photos,
undo, **Compress history**, **Start over** or reset it. Removing, moving or
renaming the photo discards them. So does a restart of the editing engine, and
Immage tells you when that happens.

A snapshot with a different crop or rotation does not line up with your current
edit.

### Snapshot or virtual copy

Use a snapshot to compare or go back while you work. Use a
[virtual copy](library.md#create-virtual-copies) to keep a version: it stays after you close Immage,
has its own place in the Library, and can be exported.

## Reset all

Choose **Reset all** at the top of Adjustments and confirm. This resets the
sliders, crop, look, masks and spots, removes the New Photos preset, and turns
Capture Sharpening off. It keeps the tone mapper, starting exposure,
orientation and modules added in darktable. Undo restores the edit. To remove
those too, use [Start over](#start-over).

## Copying settings to other photos

Use the buttons at the bottom of the right panel in the editor or Grid view:

1. Choose **Copy…** (⇧⌘C), select the settings to copy, then copy them from the
   open photo or selected grid photo.
2. Select the target photos and choose **Paste** (⇧⌘V). With no selection,
   Paste applies to the open photo. **Previous** (⌥⌘V) applies the chosen
   settings from the previous photo to the open or selected photo.

In Library Grid view you can also use the right-click menu:

1. Right-click the photo to copy from and choose **Adjustments › Copy
   Adjustments…**. The photo does not have to be selected. Select the settings
   to copy, then select **Copy**.
2. Right-click a photo, or one photo of a selection, and choose **Adjustments ›
   Paste Adjustments**. The adjustments go on that photo, or on every selected
   photo. **Paste Adjustments** is unavailable until you copy adjustments.

Copy Settings includes profile, treatment, white balance, tone, presence,
curves, color, detail, lens corrections, transform, effects, crop, look, masks
and advanced modules. **Crop** and **Masks** start unchecked. Your choices are
remembered. Only checked groups change; other edits stay as they are.
[Removals made in place](heal.md#remove-in-place) are never copied: they belong
to one photo.

- **Profile** copies the Basic profile and tone mapper where supported. If you
  changed AgX in Advanced mode, all of its settings are copied.
- **Tone** also copies whether the camera's exposure compensation is
  [kept or reversed](preferences.md#camera-exposure-compensation), between RAW
  photos.
- **White Balance › Auto on Paste** calculates temperature and tint for each
  target. It skips black-and-white photos and photos without usable colors.
- **Negative** copies the conversion. If combined with Auto on Paste, each
  converted target is balanced after the paste. Include the crop or crop the
  targets first; uncropped negatives are skipped.
- **Look** copies the saved style and amount. The style file must still be
  available.
- **Masks** replaces the target's masks and recalculates AI selections for
  each photo. See [Copying AI masks](masks.md#copying-ai-masks-between-photos).
  Drawn masks are copied to the same place. Check a listed mask to find what
  it covers, such as the sky, again on each photo instead. See
  [Copy drawn masks by what they cover](masks.md#copy-drawn-masks-by-what-they-cover).
- **Advanced modules** copies the modules you changed in Advanced mode that
  Basic does not show, and whether they are on. The dialog lists them. Clear a
  module to leave it out. Immage remembers this for each kind of module.
  Modules with drawn masks and camera-specific modules are listed but cannot be
  copied.
- Each group also copies the
  [settings changed in Advanced mode](#settings-changed-in-advanced-mode) on its
  modules.

### Settings changed in Advanced mode

Each group copies the Advanced mode settings of its modules. For example,
**Profiled Denoise** copies the mode, strength and curves you set on the
**Denoise (profiled)** card. You do not need to check **Advanced modules**.

- Some modules belong to several groups. Color balance rgb is used by **Tone**,
  **Presence** and **Color Grading**. Checking any of these groups copies the
  settings that Basic does not show. Sliders in unchecked groups stay as they
  are on the other photo.
- The channel mixer in Color calibration is copied with **White Balance** or
  **Advanced modules**.
- Sigmoid settings are copied with **Profile**.
- Lens data and white balance measured from the photo stay with each photo.

### What a paste changes

A photo without an edit gets its New Photos defaults before the copied settings
are applied. Virtual copies are separate targets. RAW/JPEG partners are not
included unless selected. Remote results not yet opened into the local library
are skipped.

Each paste is one undo step. Paste is unavailable while cropping; **Previous**
applies to one photo. A progress bar appears during batch paste. If a target
fails, Immage tries to restore the batch. Undo and redo do not overwrite an edit
that changed outside the batch.
