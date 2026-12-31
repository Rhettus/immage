# Heal, clone, fill and blur

Remove dust spots, blemishes and distractions, even out a color blotch, or
soften part of a photo.

**If you've used another editor:** this is spot removal, Q to open it,
with a visualize-spots view on A. Immage picks the source for you, and you can move it.

Open it with **Heal** on the rail, or Q.

![Heal with one spot selected on a car's grille, its dashed source circle linked beside it](images/heal.png)
<!-- screenshot: Heal mode, one spot selected showing its source outline and link line -->

The panel has two sections. **Spots** holds the Heal, Clone, Fill and Blur tools
and their settings. **Generative remove** fills an area with AI. Click a heading
to fold or open its section. Immage remembers which sections are open.

## Removing a spot

### Remove dust or a blemish

1. Choose **Heal** in the tool rail, or press Q.
2. Set the brush size with **Size** or the `[` and `]` keys. Click a small
   spot, or drag along a line such as a wire.
3. Inspect the source outline. Drag the spot to move the repair, or drag its
   source to choose a different texture.
4. Press H to hide the spot pins and judge the result. Press H again to restore
   the pins.

Heal is the usual choice. Use **Clone** when you need an exact copy of the
source, **Fill** to replace an area with a flat color, or **Blur** to soften
it.

The pointer is the brush: its outer circle is the patch's size, the inner
circle where its feather starts, and the dot its center.

- **Click** a spot to cover it with a round patch.
- **Drag** along a line, such as a wire, to paint over it.

While you press and drag, the area being healed shows in the mask overlay
color, with the brush's outer circle guide following the pointer so you can
see the brush size while painting. After you release, **Show overlay**
keeps the visible spots’ coverage tinted. The outer circle continues to
follow the pointer over the photo.

Immage finds a source for the patch: the area that best matches the
spot's surroundings. With **Show overlay** on, it shows as an outline
linked to the spot.

- Drag the spot to move it.
- Drag the source to move just the source.

## Generative removal

Remove something from a photo and let AI fill the space it leaves. Generative
removal uses the optional **Generative removal (LaMa)** model. When the model is
missing, click **Set up in Preferences** beside **Generative remove** to open
**Preferences › General › AI models**. Accept the non-commercial
research/educational license before downloading. Immage never downloads the model
automatically.

A removal is saved in one of two ways. **DNG file**, the default, saves the
result in a new file. **In place** edits the photo itself, without a new file.
Choose the way with **AI Denoise and Generative remove** in
**Preferences › General**.

### Remove something with AI

![The removal brush in the Heal panel, with a painted area tinted on the grille and Remove selection ready](images/heal-remove.png)
<!-- screenshot: Heal mode, Generative remove Brush on, one stroke painted -->

1. Open the enhanced DNG if the photo already has one. Open **Heal**.
2. Under **Generative remove**, choose how to select what to remove:
   - **AI object:** click each object, or drag a box around it. Click a selected
     object to take it away.
   - **Brush:** paint over it. Set the brush with **Size** and **Feather**.
     Choose **Erase**, or hold Alt (⌥ on a Mac), to take part of the area away.

   The selected area is tinted. You can use both tools in one selection.
3. Click the bright button below the tools. The button says what it will remove,
   such as **Remove 3 objects** or **Remove selection**. The photo shows a
   preview, marked **Preview, not saved**.
With **In place**, a RAW or JPEG photo changes at once. See
[Remove in place](#remove-in-place). With **DNG file**, continue:

4. Click **Save enhanced copy** to save the full-resolution result in a new file.
   Your original does not change. The button is **Update enhanced copy** when the
   photo already has an enhanced DNG. Click **Back to selection** to change the
   selection instead.

Undo takes back the last change to the selection while a removal tool is in use.
The **Clear selection** button beside the **Generative remove** heading starts
again. Click the tool again, or press Esc, to return to the normal Heal brush.
Folding **Generative remove** also puts its tool away and keeps the selection.

The removal brush does not make a Heal spot. Previews run up to 2048 px on the
long edge and never modify your saved edit, sidecar, or original. Changing the
photo's edit clears the preview.

### Remove in place

Remove something from a RAW or JPEG photo as an edit, with no new file.

**darktable and other apps cannot show this edit.** They show the objects you
removed. If you save the photo in darktable, the removals are dropped from its
edits. Use a DNG file for a photo you share with other apps.

1. In **Preferences › General › Workspace**, find **AI Denoise and Generative
   remove** and select **In place**. Read the message, then select **Turn on in
   place**. This setting applies to AI Denoise too.
2. Open a RAW or JPEG photo. Open **Heal** and select what to remove, as above.
3. Click **Remove selection** or **Remove objects**. The photo changes when the
   fill is ready. There is no preview step. You can stop it while it runs.

To take a removal out again, undo, or find it under **Applied removals** and
click its **Undo removal** button. Hover over the row to see its mask. You can
do this after you close and reopen the photo. If a later removal overlaps the
one you undo, Immage fills the later one again, which needs the model.

- The removed areas are kept in a `.dtdata` file beside the photo. **Keep that
  file with the photo.** If it is lost, Immage says that the saved removal
  pixels are missing, and does not export the photo.
- Removals belong to one photo. **Copy Settings**, paste, presets and sync do
  not carry them.
- A photo that already has removals in place gets the next ones in place too,
  even after you select **DNG file**.
- An **AI Denoise** DNG made from a photo with removals in place keeps the
  original grain in the filled areas. Use
  [AI Denoise in place](adjustments.md#denoise-in-place) for such a photo.
- A photo can have up to 64 removals in place.
- In-place removal works on Bayer RAW, Fujifilm X-Trans RAW, and RGB JPEG
  photos. For other formats, **Remove** shows a preview, and **Save enhanced
  copy** saves a new file.
- If the photo's removals change, or you open another photo, while a removal
  runs, Immage drops the result and tells you.

### Export a photo with a removal

A removal made in place is part of the photo, so an export includes it.

With **DNG file**, an export does not include a preview. Save the removal first.

1. Click **Save enhanced copy** or **Update enhanced copy**.
2. Open the enhanced copy, if Immage does not open it for you.
3. Export the enhanced copy.

If you open **Export** while the preview shows, a note says that the export
leaves the removal out. The button beside the note saves the removal and closes
the **Export** dialog.

### Large areas

The saved photo has the same fill as the preview. AI fills a large area at a
lower resolution, so that it can follow the photo around the area. Immage then
copies fine detail and grain from similar places in the photo around the area.
Grass, stone and ground look sharp again at 100% zoom. A plain sky or wall stays
smooth and keeps the grain of the photo.

The result is best when the photo around the area shows what belongs in it.
A large fill can still look soft or repeat itself when it does not. A small spot
or a thin line, such as a wire, is filled at full resolution. The saved detail
of a long, thin line can differ slightly from its preview.

AI fills only the selected area. Select an object's shadow or reflection too, or
it stays in the photo.

If you select a large object and small objects together, all of them are filled
at the lower resolution. Remove the small objects on their own to keep their
detail.

### If a spot covers the area

Heal, Clone, Fill and Blur spots are drawn over a removal, so a spot in the same
place hides it. Immage tells you when a spot covers part of the selected area.
Click **Delete the spot** or **Delete these spots** below that message, then
remove the selection.

### Color limits

The model works in a limited color range. Saturated out-of-gamut colors and
very bright specular highlights can be clamped, shifting hue or brightness in
the filled area. This color clamp is confined to the masked fill.

### Find the saved removal

For a Bayer or Fujifilm X-Trans RAW, Immage creates or updates
`<name>-enhanced.dng` beside the original. It is the same file that
[AI Denoise](adjustments.md#ai-denoise) uses. The first enhancement copies
the RAW’s edits, masks and metadata. Later enhancements keep the DNG’s
own edits, masks and rating. Virtual copies of the DNG share its pixels,
so a removal is visible in every copy.

For a JPEG, **Save enhanced copy** saves a new `<name>-removed.jpg`.
Multiple selected objects are saved as one removal. If an unrelated file
already has the output name, Immage adds a number to the name. Older
`_raw-denoise.dng` and `-removed.dng` files stay as they are. Enhancing
one starts a shared DNG based on that file. For an X-Trans photo, an older
`_raw-denoise.dng` cannot be used this way. Open the original RAW instead.

With stacking on, the enhanced DNG appears on top of the original’s
[stack](library.md#rawjpeg-pairs). Expand the stack to reach the original.

### Undo a saved removal

1. Open the enhanced DNG and choose **Heal**.
2. Find the removal under **Applied removals**. Hover over its row or focus
   its undo button to see the mask.
3. Click the row’s **Undo removal** button to restore the area. Keep the
   original beside the DNG so Immage can restore its pixels. Overlapping
   removals may be reapplied.
4. If this is the last enhancement, Immage offers to move the DNG and its
   edits to the Trash. Cancel to keep the DNG as it is.

RAW output supports 16-bit files from Bayer and X-Trans sensors. Linear or
4-color sensors, monochrome photos, and non-JPEG formats such as TIFF and PNG
are not supported. Immage also refuses RAW photos using **Flat field
correction**, rather than risking an incorrect fill. Immage reports the
unsupported format or edit before creating a file. JPEG output preserves the
embedded color profile and EXIF orientation.

If copying the edits or masks fails after the new file is created, the error
names that file and the failed step. Immage keeps the file for recovery and
does not report a successful Apply. If you keep editing while a removal
runs, use **Open** in the activity result to see the saved removal.

## Heal, clone, fill or blur

- **Heal**: copies texture from the source, matched to the spot's color and
  light. Best for most spots.
- **Clone**: copies the source exactly as it is. Best where heal blends in
  the wrong tone, such as along an edge.
- **Fill**: paints the spot with a color or a flat tone, with no source.
  Used with **Color only** (below), it evens out redness or another color
  blotch on skin while keeping the light and texture of the photo.
- **Blur**: softens the spot, with no source.

## Settings

- **Size**: 0.2-20% of the photo.
- **Feather**: 0-100, how soft the patch's edge is.
- **Opacity**: 0-100.

Click a spot on the photo to select it, or check several under **Select
spots** in the Heal panel. Size, Feather and Opacity apply to the whole
selection in one Undo step per adjustment. The most recently selected spot
sets which controls are shown. Fill and Blur controls apply to the
selected spots of that type. Settings also become the brush's settings for
new spots. With Heal or Clone spots selected, the Heal and Clone buttons
switch them between the two. Any other mode button changes only the brush
for new spots and clears a selection of another mode, so choosing Blur
never turns a fill spot into a blur spot.
**Delete selected spots** removes the whole selection.

When you edit a Heal or Clone spot, other imported Heal and Clone spots keep
their original shape. Changing only the opacity also keeps the selected
spot's shape.

### Fill

- **Fill with**: **Color** paints the spot with a color. **Erase** paints a
  flat neutral tone, set by **Brightness**, not a transparent hole.
- **Color**: the swatch shows the stored replacement color. Activate the
  eyedropper and click the photo to sample a point, or drag a box to take
  its average color. The pick sets the color for selected Fill spots and
  for new strokes. A new spot made without a pick takes the average color
  from where you paint it. Sampling works within the visible crop.
  The pointer is an eyedropper until you pick. To stop without a pick,
  right-click the photo, click outside the photo, or press Esc.
- **Hue**: shifts the replacement color's hue up to 30° either way from
  the color you picked, so a skin tone can be nudged finely. It starts at 0
  after each pick or selection, and double-clicking it returns to the
  picked color. Hold Shift while dragging for a tenth of the movement.
- **Saturation**: sets the replacement color's saturation.
- Both keep the color's HSL lightness. With several Color Fill spots
  selected, Hue shifts each spot's own color by the same amount, and each
  spot keeps its own lightness and the setting you left untouched.
- **Brightness**: -100 to 100, added to the color.

### Blur

- **Type**: **Gaussian** is a plain blur; **Bilateral** keeps edges.
- **Radius (px)**: 0.1-200 pixels of the full-size photo.

## Layers

Fill and blur spots are grouped in layers. Each layer has its own
**Affects**, **Strength** and **Limit to color**, so you can even out
redness in one layer, a yellow cast in another, and blur in a third, each
set separately. The **Layers** list appears when Fill or Blur is chosen or
the photo has such a spot.

- Each row shows the layer's first fill color, whether it holds Fill or
  Blur spots, and how many. Click a row to select the layer. Its settings
  are shown below, and **Select spots** lists its spots.
- **+** adds an empty layer and selects it. A photo holds up to 8 layers.
- **×**, shown when you hover a layer, removes the layer and its spots.
- Selecting a fill or blur spot on the photo selects its layer.
- A new spot goes to the selected layer when that layer is empty or holds
  spots of the same mode. Otherwise it goes to the last layer of that mode,
  or to a new layer, so Fill and Blur spots never share settings by
  accident. Photos edited before layers keep their fill and blur spots
  together in Layer 1.

Layers apply in order, Layer 1 first. Heal and Clone spots stay apart from
them.

## Layer settings

These settings apply to every spot in the selected layer. They do not
change heal or clone spots or other layers.

- **Affects**: **Color only** changes the color and keeps the photo's light
  and texture, the default. **Color and tone** also changes the tone.
- **Strength**: 0-100, how much of the layer's fill or blur shows. Click the
  eye beside Strength to temporarily hide every Fill and Blur layer while
  comparing the photo. Click it again or leave Heal to show the effect. Heal and Clone
  stay visible, and the comparison leaves saved edits and exports intact.
- **Limit to color**: restricts the layer's spots to a range of color inside them.
  **Off** applies everywhere; **Range** takes a hue, a hue width, a minimum
  chroma and a smoothness, like a mask's color range, and the eyedropper sets
  them from the visible photo, including after cropping. **Custom** limits
  with darktable's parametric channels, as a mask's parametric component
  does (without its pickers).
- Hover over the **Limit to color** controls to see a yellow overlay across
  the photo. A stronger tint shows a stronger match. Click the eye to keep
  the overlay visible while you use the eyedropper or adjust the range.
  Press **Shift+O** to show or hide the color range overlay.
  The preview shows where the colors match, even outside your spots. The
  fill or blur itself still applies only inside the spots.

To even out skin redness: choose Fill, drag a circle over the blotch with
**Color** and a skin color picked beside it, leave **Affects** on **Color
only**, lower **Strength** to taste, and limit it to the red hues with
**Limit to color**.

Each layer is saved with the photo as a retouch module of its own:
Layer 1 is named "fill and blur", later layers "fill and blur 2" and so on,
which darktable shows beside the first retouch module.

**Delete spot** removes the selected spot; **Clear all** removes every
spot.

## Show Spots

**Show spots** chooses which spots appear on the photo:

- **Always**: every spot, each as a pin you can click to select.
- **Selected**: only the selected spots.
- **Never**: no spots, to judge the retouch, such as on skin.

H hides the spots, and pressing it again brings back your earlier choice.
A hidden spot can't be clicked, so clicking there heals a new spot. The
choice is remembered.

**Show overlay** is on by default. It shows the coverage tint and size
outlines for every spot under **Always**, or for each selected spot under
**Selected**. The active spot also shows its source and destination controls.
Press **O** to hide these overlays while keeping visible pins selectable. The brush cursor and painting preview stay visible.
**Show overlay** is unavailable while **Show spots** is set to **Never**.
Immage remembers your overlay setting and uses it when you show spots again.

## Visualize Spots

A, or **Visualize spots**, shows the photo as an edge map where dust stands
out. **Threshold** sets how much shows.

## Keys

| Key | Action |
| --- | --- |
| Q | Heal, clone, fill and blur |
| [ ] | Brush size |
| Scroll | Brush size; ⇧-scroll its feather |
| Space-drag | Pan a zoomed-in photo, without moving a spot |
| A | Visualize spots |
| H | Hide the spots, or show them again |
| O | Toggle the spot overlay |
| Shift+O | Toggle the Fill and Blur color range overlay |
| Delete | Remove the selected spots |
| Esc | Cancel the eyedropper or clear the selection |
