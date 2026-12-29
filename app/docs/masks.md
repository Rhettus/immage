# Masks

Masks adjust part of a photo: brighten a face, darken a sky, or warm the
foreground. Command+click (macOS) or Ctrl+click (Windows/Linux) any slider
row in the Masks panel whose darktable module is active opens, scrolls to, and
highlights that mask module card in Advanced mode.

**If you've used another editor:** Immage includes AI selections (Subject,
Sky, Background, People, Face, Select Object), shapes (brush, linear and radial
gradients), and ranges (color, luminance, depth). Keys: `K` brush, `M` linear,
`⇧M` radial, `⇧J` color range, `⇧Q` luminance range, `O` overlay.

Open **Masks** on the rail or press a tool key.

![A linear gradient mask from the top of the photo with its overlay on, and the Masks panel with the mask's Exposure at -0.70](images/masks-panel.png)
<!-- screenshot: Masks mode, a mask selected, overlay on, local sliders visible -->

## Creating a mask

1. Open **Masks** on the rail and select **Create New Mask**.
2. Choose an AI tool (**Subject**, **Sky**, etc.) or shape (**Brush**,
   **Linear Gradient**, **Radial Gradient**).
3. Check the red overlay on the photo and add or subtract shapes if needed.
4. Adjust **Exposure** or other local controls.

| Group | Tools |
| --- | --- |
| AI | **Subject**, **Sky**, **Background**, **People**, **Face** (parts of all faces, or of the faces you pick), **Landscape** ▸ (**Sky**, **Water**, **Vegetation**, **Mountains**, **Natural Ground**, **Architecture**, **Artificial Ground**), **Select Object** |
| Shapes | **Brush** (`K`), **Linear Gradient** (`M`), **Radial Gradient** (`⇧M`) |
| Ranges | **Color Range** (`⇧J`), **Luminance Range** (`⇧Q`), **Parametric**, **Depth Range** |

- **AI**: automated selections. First use downloads models, except **Face**,
  which needs its model from Preferences (see [Mask faces](#mask-faces)).
  **Select Object**: click or drag a box over the object. **Background**:
  inverted subject outline.
- **Brush**: paint; hold `⌥` to erase.
- **Linear Gradient**: drag across the photo. To follow a hill or a curved
  horizon, [bend it](#bend-a-linear-gradient).
- **Radial Gradient**: drag an ellipse or click for a circle.
- **Ranges**: click the photo on the target color, brightness, or distance.

New masks are named by kind (e.g., **Sky**, **Radial 1**, **Radial 2**).

## Mask faces

Select the skin, eyes, lips, hair or other parts of the faces in a photo.

1. Open **Preferences › General › AI models**. Under **Face masks**, read the
   license and select **Download**, then **Agree and download**. You only do
   this once.
2. Open **Masks** and select **Create New Mask**, then **Face**. The **Face
   mask** card opens, and Immage outlines the faces it finds in the photo.
3. Under **Parts**, select the parts you want, for example **Facial skin**. You
   can select more than one part.
4. Under **Faces**, keep **All faces**. To mask only some people, select **Pick
   faces**, then click those faces in the photo. Click a face again to leave it
   out. If the photo has one face, there is nothing to choose.
5. Select **Create mask**. The overlay shows the parts on the faces you chose.

Press `Esc` to close the card without making a mask. To add a face to a mask you
already have, select **Add** on that mask, then **Face**.

| Part | What it selects |
| --- | --- |
| **Whole face** | Skin, eyebrows, eyes, nose, lips, mouth, ears and glasses, without hair and neck |
| **Facial skin** | The skin of the face, without eyebrows, eyes, nose and lips |
| **Eyebrows**, **Eyes**, **Nose**, **Lips**, **Ears**, **Hair**, **Neck** | That part only |
| **Inner mouth** | Teeth and the inside of the mouth, between the lips |

Faces must be large enough in the photo: a face less than about 1% of the
photo's long edge is left out. Eyes behind glasses are often not selected,
because the model sees the glasses there. If no face is found, the **Face
mask** card tells you.

When you copy a face mask to other photos, the same parts are selected on
every face of each destination photo. The model is not downloaded during a
paste.

## Copying AI masks between photos

When **Masks** is ticked in **Copy Settings**, Paste and Previous settings
recalculate AI selections from each destination photo. Subject, Background,
People, Face, and landscape selections find matching areas; Select Object uses
relative positions. Depth Range recalculates its near/far band. Each
destination keeps its own soft edges in a `.dtdata` file beside the photo.

Adjustments, inversion, opacity, visibility, and add/subtract parts are
preserved. If a selection finds nothing or AI fails, the paste rolls back.
Older AI masks require manual recreation before copying.

## Soft edges and the .dtdata file

One-click AI tools and Select Object keep soft edges (hair, fur, foliage)
stored in a `.dtdata` file beside the photo's XMP sidecar. **Feather** starts
at 0 and adds extra blur.

If the drive is offline, AI masks cannot be created, but existing ones remain.
When a subject stands before a plain, vivid background, **Fit to Background**
(on by default) stops selection spill at the backdrop color. Turn it off to
use the model's raw edge.

Darktable AI objects and raster masks appear in the list as "(darktable)"
without handles and are excluded from Copy Settings. If you delete one, Undo
brings it back while the photo is open.

## Shaping a mask

Select a mask and click **+** or **−** to add or subtract tools. Under **+**,
**Intersect** ranges narrow the mask (e.g., add a Sky mask, then intersect a
Luminance Range for bright clouds). Drag a part's `×` to delete it.

Drag shape handles to move, resize, rotate, or feather. Handles stay visible
outside the photo border. Dragging a gradient center past the border snaps it
back on release.

## Bend a linear gradient

Curve a **Linear Gradient** to follow a hill, a curved horizon or the edge of
a light.

1. Select the mask. If it has several parts, select its **Linear** part.
2. Drag the gray handle on the dashed middle line. The line and the fade bend
   together.
3. To set an exact amount, use **Curvature** under the mask's settings. It goes
   from -100 to 100. At 0 the gradient is straight.

Double-click the gray handle, or the **Curvature** slider, to make the gradient
straight again.

## The mask list

- Selected masks expand to show shapes and **Add** / **Subtract** buttons.
- The eye toggles the mask's adjustments.
- Hover a name to highlight the mask in red; double-click to rename.
- The **…** menu offers **Duplicate Mask**, **Duplicate Mask Only**,
  **Duplicate and Invert Mask**, **Duplicate and Invert Mask Only**,
  **Reset Mask Adjustments**, **Rename Mask**, and **Delete Mask**.
- `O` (or the panel eye) toggles the red overlay. Overlays stay visible
  briefly after adding tools or AI creation, or until you move a slider.

## Mask settings

Select a range component and hover over controls to preview the mask.

- **Invert**: adjusts everything except the mask.
- **Opacity**: 0–100% strength.
- **Refine**: **Edge Aware**, **Blur**, **Detail** (raws), **Contrast**.
- Part settings: **Feather**, **Curvature** (Linear Gradient), Depth (**Near**, **Far**, **Feather**),
  Luminance (**Low (EV)**, **High (EV)**, **Smoothness**), Color (**Hue**,
  **Hue Range**, **Minimum Chroma**, **Smoothness**).

## The brush

**Size** (0.5–40%), **Feather** (0–100), **Density** (1–100), **Erase (hold `⌥`)**.

| Key | Action |
| --- | --- |
| `[` and `]` | brush size |
| Scroll | brush size; `⇧`-scroll feather |
| `⌥`-drag | erase |
| `Esc` | put brush down |

## Parametric

**Parametric** selects by darktable channels (gray, red, green, blue,
lightness, chroma, hue). Adjust channel markers or drag a box on the photo.
**Boost** raises highlights; **Invert Polarities** flips channels. Double-click
a channel to reset.

## Adjusting inside a mask

Simple mode provides six local slider groups:

- **White Balance**: **Temp**, **Tint**
- **Tone**: **Exposure** (±4), **Contrast**, **Highlights**, **Shadows**,
  **Whites**, **Blacks**
- **Presence**: **Texture**, **Clarity**, **Dehaze**, **Hue**, **Saturation**
- **HSL**: **Hue**, **Saturation**, **Luminance**, **Custom**
- **Color Grading**: **3-Way**, **Global**, **Sliders**
- **Detail**: **Sharpening**, **Noise**, **Defringe**

Overlapping masks add their adjustments up to slider limits. Configure mask
modules independently under [Preferences › Modules › Masks](preferences.md#modules).

## Advanced mode

Switch to [Advanced mode](advanced-mode.md) using the stacked-cards header
button to edit darktable module cards for the selected mask. Click **Add
module** to add supported modules. Use **darktable presets** to apply presets
while preserving mask shapes. Switch back to Simple mode anytime; an **N advanced edits** badge indicates edits hidden in Simple mode.

## Keys

| Key | Action |
| --- | --- |
| `K` | Brush |
| `M` | Linear gradient |
| `⇧M` | Radial gradient |
| `⇧J` | Color range |
| `⇧Q` | Luminance range |
| `[ ]` | Brush size |
| `O` | Toggle overlay |
| `Esc` | Put tool down |
| `Space-drag` | Pan photo without painting |

## Reporting an AI model loading error on Linux

If an AI tool repeatedly fails to load its model on Linux:

1. Close Immage. Copy `app/scripts/diagnose_ai_appimage.sh` beside your AppImage.
2. Run:

   ```sh
   sh diagnose_ai_appimage.sh ./Immage.AppImage
   ```

3. Try an Object mask, close Immage, and share the generated `immage-ai-report.*.tar.gz` file.

## Adjusting a color range

Select a color component after picking a color to adjust **Hue**, **Hue Range**,
**Smoothness**, and **Minimum Chroma**. The overlay appears automatically during
adjustment.

**Minimum Chroma** leaves out grays and weak colors. Raise it to keep only
stronger colors. Most colors in a photo are below 10, so the low values take up
most of the slider. Double-click the number to type an exact value.
