# Presets and looks

**Editing Presets** saves adjustment groups, named darktable module presets,
and selected photo metadata in one recipe. **Looks** are film emulations and
darktable styles applied on top of your edit with their own strength.

Click the **Editing Presets** title row in the left panel in Edit or Library
to expand the preset list. **Looks** stay on the right rail. The title row
holds **New preset…** (＋) and **Manage presets…** (settings icon). To save
or import an individual Advanced module preset, use its
[Module presets](advanced-mode.md#module-presets) menu.

![Preset management panel with the Basics tiles previewing the photo, and the Film groups below](images/presets-panel.png)

## Save an editing preset

Save adjustment groups from the open photo, with an optional lens name and metadata.

1. Open a photo and expand **Editing Presets** in the left panel.
2. Click **New preset…** (＋), enter a name and group, and select the adjustment
   groups to include.
3. Select **Include Lens metadata** to store the lens name, and open **Metadata**
   to choose ratings, color labels, location, capture time, and text fields.
   Choose a darktable module preset for each module you want included.
4. Click **Create**.

Crop is never included. Negative includes its conversion and both color
profiles. Film Simulation includes its state, film, paper, and panel settings.
Save and import darktable presets in an Advanced module's
[Module presets](advanced-mode.md#module-presets) menu first.

## Apply presets in Edit and the Library grid

Apply a preset to the open photo or a selection in the grid.

- **In Edit:** Click a preset in **Editing Presets**. The open photo changes at
  once. The contents of the preset appear below the list. Use **Undo** to go back.
- **In the Library grid:** Select the photos, click a preset, and check its
  contents below the list. Then click **Apply to … photos**.

A preset with metadata or a lens name asks first. Choose what to include, then
click **Apply preset**. In the grid, click **Review and apply…** to see these
choices.

Grid batches use one undo step (Undo, Redo, or regular shortcuts). Camera and format
filters are checked for each photo.

**Clarity** and **Texture** can each use one of two darktable modules. If a
preset sets Clarity or Texture with a different module than the photo uses, the
photo switches to the preset's module, so the preset looks the same on every
photo. The module menu beside the slider shows which one is in use.

When a preset includes metadata, check **Apply saved metadata** to apply
stored ratings, labels, location, capture time, and text fields. Check
**Apply saved lens name** to fill missing lens names, or **Replace existing lens
names** to overwrite them. Metadata and lens changes are saved in each photo's
sidecar. For module presets, each target must have a compatible camera, module,
and version.

## Presets

Immage adjustment presets appear as preview tiles in **Manage presets…**.
Point at an Immage or user preset in **Editing Presets** to preview it on the
open photo. Move away, scroll, or press **Esc** to return to your edit.

- **Editing Presets list:** shows one preset name per row. Search by name,
  contents, or metadata using the search field at the top. Favorites, user
  presets, built-in Immage presets, and built-in darktable presets appear in
  separate collapsible groups with counts.
- **Favorites:** Click the star on any preset row to add it to **Favorites** at
  the top of the list. Click a filled star in **Favorites** or in the preset's
  original group to remove it.
- **Reorder presets:** Drag any preset row up or down within its group (or press
  **Alt+Up** / **Alt+Down** on a focused row) to set a custom order. Clear the
  search field before reordering.
- **Amount:** (0–200%) sets the strength of an applied adjustment preset.
  Double-click for 100%. Sits below the preset list and stays dimmed
  until you apply a preset.
- **Built-in presets:** **Default** (Import) for lens corrections and chromatic
  aberration on raws; **Basics** (**Vivid**, **Soft**, **Bright & Airy**, **Moody**,
  **B&W Contrast**).
- **Your own presets:** Tick **Use for new photos** before creating to make a
  preset the starting point for new photos. Use a preset's **⋯** menu to rename,
  toggle new photos, update, export, or delete.

## Looks

Immage includes 53 film looks from the
[t3mujinpack](https://github.com/t3mujinpack/t3mujinpack) collection
(João Almeida, MIT license) in three groups:

- **Film · Black and White** (12): AGFA APX, Fuji Neopan, Ilford Delta, FP4,
  HP5, XP2, Kodak T-Max, Tri-X.
- **Film · Color Negative** (26): Agfa Vista, CineStill, Fuji Pro, Superia,
  Kodak ColorPlus, Ektar, Gold, Portra, Ultra Max.
- **Film · Color Slide** (15): Fuji Astia, Fortia, Provia, Sensia, Velvia,
  Kodak Ektachrome, Elite Chrome, Kodachrome.

Click a look to apply it, and again to remove it. One look applies at a
time. **Look amount** (0–100) sets its strength. Masks carried by a supported
look are saved with the edit. Import darktable styles (`.dtstyle`) as looks
in **My Looks**.

## Sharing presets and looks

Use **Manage presets…** to manage, export, and import presets and looks.

- **Export:** Use **Share** or **Export…** on a tile's **⋯** to save a preset
  as a `.json` file or a look as a `.dtstyle` file.
- **Import:** Add presets and looks from files. Imported presets join their
  group; `.dtstyle` files become looks in **My Looks**. Name conflicts get a
  number (e.g., **Warm (2)**).
- **Backups:** Editing presets store references to darktable module presets,
  and favorite presets and custom ordering are saved with your preferences.
  Include **Preferences & library**, **Edit presets**, and **Keywords &
  darktable data** in Backup to preserve your recipes, favorites, and order.

If Immage cannot read your presets, it says so and saves no preset changes, so
the presets already in the file stay as they are. Restore the file from a
backup or update Immage, then restart it.

## Starting new photos from a preset

**Preferences › New Photos › Preset** chooses the preset every new photo
starts from. Click **Save current settings…** there to create one from the open
photo. See [Preferences](preferences.md).
