# Presets and looks

**Editing Presets** saves adjustment groups, named darktable module presets,
and selected photo metadata in one recipe. **Looks** are film emulations and
darktable styles laid on top of your edit with their own strength.

**If you've used another editor:** presets work like develop presets
elsewhere, with an Amount slider. Looks are closer to creative profiles:
one at a time, with their own amount.

Click the **Editing Presets** title row in the left panel in Edit or Library
to expand the preset list. **Looks** stay on the right rail. The title row
holds **New preset…** (＋) and **Manage presets…** (the settings icon), which
opens the familiar preset and look management panel. Both are available in
Edit only. To save or import an individual Advanced
module preset, use its [Module presets](advanced-mode.md#module-presets) menu.

![Preset management panel with the Basics tiles previewing the photo, and the Film groups below](images/presets-panel.png)
<!-- screenshot: preset management panel, Basics expanded, live previews of the photo, the Film groups listed -->

## Save an editing preset

Save adjustment groups from the open photo, with an optional Lens name.

1. Open a photo and expand **Editing Presets** in the left panel.
2. Select **New preset…** (＋) in the card's title row. Enter a name and group. The adjustment
   groups start clear, so select each group you want the recipe to include.
3. To include the current Lens name, select **Include Lens metadata**. Open
   **Metadata** to choose rating, color labels, location, capture time, and
   text fields such as title and caption. Choose a darktable module preset for
   each module you want the recipe to include. Select one preset per module.
   Select **Create**. You can save metadata alone or combine it with
   adjustment groups and module presets.
4. Select the new one-line preset in **Editing Presets**. Below the list, the
   card shows the included adjustments, then the Lens name and metadata as
   label and value pairs. In the list, an aperture icon marks a preset with a
   Lens name and a tag icon marks one with metadata.

Crop is never included. Negative includes its conversion and both color
profiles. Film Simulation includes its on/off state, film, paper and panel
settings. The module preset choices list the installed presets for compatible
module versions across cameras. The list is not limited to the open photo's
camera. Save and import darktable presets in an Advanced module's
[Module presets](advanced-mode.md#module-presets) menu first.

## Apply presets in Edit and the Library grid

Apply a preset to the open photo or to an explicit selection in the grid.

1. Select a preset in **Editing Presets**. The card shows the settings it
   contains, and the current target under **Review and apply…**.
2. In Edit, select **Review and apply…** to apply it to the open photo. In the
   Library grid, select the photos first, then select **Review and apply…**.
3. Check the target count and the preset contents, then select **Apply preset**.
   Camera and format filters are checked for each selected photo. If a module
   preset cannot apply to a target, Immage rolls back the batch.

Grid batches use one undo step. Undo or redo with the grid's **Undo** and
**Redo** commands or the regular shortcuts. The action applies to the selected
photos only. It does not expand RAW+JPEG partners.

When a preset includes metadata, **Apply saved metadata** is unchecked.
Select it to apply the saved rating, labels, location, capture time, and text
fields. Lens is a separate option: **Apply saved lens name** is unchecked and
fills missing names, including **No Lens**. Select **Replace existing lens
names** separately to replace populated names too. Metadata and Lens changes
are saved in each photo's sidecar. For every darktable module preset in the
recipe, each target must have a compatible camera, module and version. Immage
checks this for each photo while applying the batch.

## Presets

Immage adjustment presets still appear as preview tiles in **Manage presets…**.
Point at an Immage or user preset in **Editing Presets** for a moment to see
it on the open photo. Move away, scroll or press Escape to return to your
edit; nothing changes until you apply it. Presets that include a lens or
darktable module presets, and darktable's own presets, show no preview.

The compact **Editing Presets** list shows one preset name per row. Type in
the search field at the top to find presets by name, contents or metadata.
User presets and
built-in Immage presets have separate alphabetical groups, and each group
heading shows how many presets it holds. Click a heading to fold or open the
group. Built-in darktable presets start folded; a search opens every group.

After you apply an adjustment preset to the open photo, **Amount** (0-200%)
sets how strongly: 50% goes half way from where the photo was, 200% goes twice
as far. Double-click it for 100%. In **Editing Presets**, **Amount** sits above
**Review and apply…** and stays dimmed until you apply the selected preset.

**Built-in presets**

- **Default** (Import): lens corrections and chromatic aberration removal,
  for raws. It adds no sharpening; add your own in **Detail**. New raws
  get it unless you choose otherwise in Preferences.
- **Basics**: **Vivid**, **Soft**, **Bright & Airy**, **Moody** and
  **B&W Contrast**.

**Your own presets**

To make a preset the starting point for new photos, tick **Use for new
photos** before selecting **Create**. The preset's **⋯** menu lets you rename
it, change whether new photos use it, update it from the current settings,
export it or delete it.

The **⋯** on one of your presets has **Rename**, **Apply to new photos**
(or **Stop applying**), **Update with current settings**, **Export…** and
**Delete**. An exported recipe includes the selected module names and versions.
The preset new photos get carries a **new photos** badge.

## Looks

Immage comes with 53 film looks from the
[t3mujinpack](https://github.com/t3mujinpack/t3mujinpack) collection,
created by João Almeida and shared under the MIT license. The looks are his
work; Immage only ships them. They come in three groups:

- **Film · Black and White** (12): AGFA APX, Fuji Neopan, Ilford Delta, FP4,
  HP5 and XP2, Kodak T-Max and Tri-X.
- **Film · Color Negative** (26): Agfa Vista, CineStill, Fuji Pro and
  Superia, Kodak ColorPlus, Ektar, Gold, Portra and Ultra Max.
- **Film · Color Slide** (15): Fuji Astia, Fortia, Provia, Sensia and
  Velvia, Kodak Ektachrome, Elite Chrome and Kodachrome.

Click a look to apply it, and again to take it off. One look applies at a
time. While one is on, the panel's head shows its name with **×** to remove
it, and **Look amount** (0-100) sets its strength.

A look sits on top of your edit: changing sliders afterwards still works.
Previewing another look leaves the applied look's masks and strength unchanged.
Masks carried by a
supported look are saved with the edit when you apply it, so they remain
when you reopen the photo.

Looks you import go in **My Looks**. Any darktable style (`.dtstyle`)
works as a look, though film emulations suit it best.

## Sharing presets and looks

The toolbar in **Manage presets…** works as the Export dialog's does, on the
tile you last clicked: **+** new preset, **Save** (update it with the current
settings), **Import**, **Share** and **Delete** (click twice).

**Share**, or **Export…** on a tile's **⋯**, saves it as a file to give
someone: a preset as a `.json` file, a look as its darktable style
(`.dtstyle`). A preset file stores darktable module preset references. The
recipient needs the referenced module presets in their darktable data.

**Import** adds presets and looks from files, several at once if you like:

- a preset file's presets join their own group. Settings this version of
  Immage doesn't have are left out.
- a `.dtstyle` file becomes a look in **My Looks**. Its **⋯** can export or
  delete it; the film looks Immage comes with can be exported but not
  deleted.

An imported preset or look whose name is taken gets a number:
**Warm (2)**. Deleting a look doesn't change photos that have it on.

An editing preset stores references to its darktable module presets. To back
up or move a recipe that uses saved or imported module presets, include both
**Edit presets** and **Keywords & darktable data** in Backup. The second
component contains darktable's module preset definitions. The applied Lens
name is stored with each photo, so back up the photo and its sidecar separately.

## Starting new photos from a preset

**Preferences › New Photos › Preset** chooses the preset every new photo
starts from. **Save current settings…** there makes one from the open
photo. See [Preferences](preferences.md).
