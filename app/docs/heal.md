# Heal, clone, fill and blur

Remove dust spots, blemishes and distractions, even out a color blotch, or
soften part of a photo.

**If you've used another editor:** this is spot removal, Q to open it,
with a visualize-spots view on A. Immage picks the source for you, and you can move it.

Open it with **Heal** on the rail, or Q.

![Heal with one spot selected on a car's grille, its dashed source circle linked beside it](images/heal.png)
<!-- screenshot: Heal mode, one spot selected showing its source outline and link line -->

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

## Preview generative removal (experimental)

Preview an AI fill for one or more objects or a brushed area without changing
the photo's saved edit. Install the optional **Generative removal (LaMa)** model
first. When the model is missing, choose **Set up in Preferences** beside
**Generative remove** to open **Preferences › General › AI models** at the LaMa
card. The button disappears once the model is installed. Read its license and
select **Agree and download** only if you accept the non-commercial research
and educational terms. Heal never downloads this model automatically. The first AI
object removal may also download the object-detection model. If the removal
model is unavailable, Immage reports that nothing was removed. The existing
object-selection and brush icons appear beside **AI object** and **Remove
selected spots**. Hover over either button to see how that option works. Each
AI object click adds an outline to a counted selection. **Remove selected
objects** combines those outlines, expands them slightly to cover each whole
object's edge and uses the surrounding area to match the fill's color. Brushed
removal keeps the spots' painted shapes.

### Remove one or more objects with AI

1. Open **Heal** and find **Generative remove** in the panel.
2. Choose **AI object**.
3. Click each object, or drag a box around it. Immage adds each outline to the
   selection and updates the count on **Remove selected objects**. Detection
   does not remove anything yet.
4. Choose **Remove selected object** or **Remove selected objects** to preview
   the whole selection together.
5. Choose **Hide preview** to return to the unmodified photo while keeping the
   selection, so you can add another object. Choose **Cancel AI object** to
   clear the selection and return to the normal Heal brush.

### Remove a brushed area

1. Paint one or more spots with the normal Heal brush and select them under
   **Select spots**.
2. Choose **Remove selected spots** in **Generative remove**.
3. Inspect the preview, then choose **Hide preview** when you are done.

The preview does not change the photo, its spots, its sidecar, or a later
export. It follows the viewer's resolution, up to 2048 pixels on the long edge,
instead of enlarging a fixed small render. **Apply removal** uses the photo's
full resolution; small RAW objects use the same object-centered crop as the
preview. The filled area can look smoother than the surrounding texture.
Brushed removal uses the spots' shapes and feather at full strength;
their **Opacity** setting applies to normal Heal, not to this preview. Changing
the spots, their selection, the pending AI objects, or the photo's edit clears
the preview.

The model works in a limited color range. Saturated out-of-gamut colors and
very bright specular highlights can be clamped, shifting hue or brightness in
the filled area. This color clamp is confined to the masked fill.

### Apply the removal to a new file

1. Select one or more AI objects and choose **Remove selected objects**, or
   select painted spots and choose **Remove selected spots**.
2. Choose **Apply removal** and wait for the job to finish.
3. Find the new file beside the original. A RAW photo produces
   `<name>-removed.dng`; a JPEG produces `<name>-removed.jpg`. Multiple AI
   objects are applied together in this one file, not in separate files. A name
   suffix is added when that file already exists.
4. Immage opens the new file so you can continue editing. Its pixels contain
   the removal, and the original's complete edits, masks and metadata are
   copied so they remain editable. The original file is never modified.

RAW output currently supports uint16 Bayer sensors. X-Trans, linear or
4-color sensors, monochrome photos, and non-JPEG formats such as TIFF and PNG
are not supported. Apply also refuses RAW photos using **Flat field
correction**, rather than risking an incorrect fill. Immage reports the
unsupported format or edit before creating a file. JPEG output preserves the
embedded color profile and EXIF orientation.

If copying the edits or masks fails after the new file is created, the error
names that file and the failed step. Immage keeps the file for recovery and
does not claim that Apply succeeded. If the photo is edited while Apply runs,
Immage labels the new file as made from the earlier edit and does not open it
over the newer photo.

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
