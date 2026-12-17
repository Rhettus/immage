# Masks

Masks let you adjust one part of the photo: brighten a face, darken the
sky, warm the foreground. Each mask has its own set of sliders. Command+click
(macOS) or Ctrl+click (Windows/Linux) on any slider row in the Masks panel whose
darktable module is active on the mask switches to Advanced mode and opens,
scrolls to, and highlights that mask module card (hovering shows a tooltip
hint).

**If you've used another editor:** this is the usual masking panel. It
has the usual tools (AI Subject, Sky, Background, People, Select Object, brush,
linear and radial gradients, color, luminance and depth ranges) and the
same keys: K brush, M linear, ⇧M radial, ⇧J color range, ⇧Q luminance
range, O overlay.

Open it with **Masks** on the rail, or press one of the tool keys.

![A linear gradient mask from the top of the photo with its overlay on, and the Masks panel with the mask's Exposure at -0.70](images/masks-panel.png)
<!-- screenshot: Masks mode, a mask selected, overlay on, local sliders visible -->

## Creating a mask

### Brighten a face or darken a sky

1. Open **Masks** on the rail and select **Create New Mask**.
2. Choose **Subject** or **Sky** for an automatic selection. For a custom
   selection, choose **Brush**, **Linear Gradient**, or **Radial Gradient**.
3. Check the red overlay on the photo. Add or subtract shapes if needed.
4. Adjust **Exposure** or another local control. The change applies only
   inside the selected mask.

For a selection based on color, brightness or distance, choose a tool in
**Ranges**. The reference below describes each mask type and its controls.

Click **Create New Mask** and choose:

| Group | Tools |
| --- | --- |
| AI | **Subject**, **Sky**, **Background**, **People**, **Landscape** ▸ (**Sky**, **Water**, **Vegetation**, **Mountains**, **Natural Ground**, **Architecture**, **Artificial Ground**), **Select Object** |
| Shapes | **Brush** (K), **Linear Gradient** (M), **Radial Gradient** (⇧M) |
| Ranges | **Color Range** (⇧J), **Luminance Range** (⇧Q), **Parametric**, **Depth Range** |

- **AI** tools find the area for you. The first time you use one, its
  model downloads ("first use only"), which takes a moment. **Select
  Object**: click the object, or drag a box around it. **Background** is
  everything but the subject: a new Background mask is the subject's
  outline, inverted.
- **Brush**: paint; hold ⌥ to erase.
- **Linear Gradient**: drag across the photo where the change should
  happen.
- **Radial Gradient**: drag out an ellipse, or click for a circle.
- **Color Range**, **Luminance Range** and **Depth Range**: click the photo
  on the color, brightness or distance to select.

A new mask is named after its kind, such as **Sky** or **Radial**. Make a
second of the same kind and they become **Radial 1** and **Radial 2**.

## Copying AI masks between photos

When **Masks** is ticked in **Copy Settings**, Paste and Previous settings
recalculate AI selections from each destination photo. Subject, Background,
People and landscape selections find the corresponding area again. Select
Object uses the same relative clicks or box, so the intended object should be
in a similar position. Depth Range recalculates the saved near/far band.
Each destination keeps the same soft edges as a mask made there (see below),
stored in its own `.dtdata` file beside the photo; Depth Range is pasted as an
outline.

The mask's adjustments, inversion, opacity, visibility, refinement and
add/subtract parts are preserved. Manual brush, gradient and range parts keep
their copied settings. Fit to Background uses the destination's detected color.

The first use of a model may download it. Editing and navigation pause during
paste. If a selection finds nothing or AI fails, the whole paste is rolled
back; no source outline is substituted. Undo and redo restore the saved mask
results without running AI again.

Older AI masks lack the selection information needed for recalculation. Paste
explains which mask must be recreated once on the source photo before copying.
Older Depth Range masks already retain their range and can be recalculated.

## Soft edges and the .dtdata file

Select Object and the one-click AI tools (Subject, Background, Sky, People
and the Landscape kinds) keep the model's soft edge, so hair, fur and
foliage are not rounded into an outline. The mask is stored beside the photo
in a `.dtdata` file, named like its XMP sidecar, which moves, copies and
trashes with the photo. The overlay shows the stored pixels—including soft
hair, fur, and **Fit to Background** edges—rather than a coarse outline.
**Feather** starts at 0 for these masks, because the edge is already soft, and
adds a blur if you want more.

If the photo's drive is not answering, the AI tool says so and does not make
the mask; masks already made are kept. Depth Range is still made as an
outline. Copy Settings recalculates AI masks on each destination, as above.

When the subject stands in front of one plain, vivid color (a studio
backdrop, blue sky, open water), the selection also gets **Fit to
Background**, on by default, in its Feather section. The mask then reaches a
little past the model's edge to take in fine strands, but stops wherever the
photo shows the backdrop's color, so the adjustment does not spill onto the
backdrop as a halo. Parts of the subject in the backdrop's own color stay in
the mask. Turn the switch off to use the model's edge as it is. Fit to
Background applies only when the selection is the first part of a new mask
and adds to it.

An AI object made in darktable, or a raster mask taken from another module, is
kept when you edit the mask in Immage. It appears in the mask's list as "AI
object (darktable)" or "Raster mask (darktable)" with the usual add and
subtract toggle and a delete button, but has no handles, and Copy Settings
leaves it out because its pixels belong to the photo it was made on.

## Shaping a mask

Select a mask, then use **+** to add to it or **−** to subtract from it,
with any of the same tools. Under **+**, the ranges are listed under
**Intersect**: they narrow the mask to a color, brightness or depth within
it. For example, add a Sky mask, then intersect a Luminance Range to keep
only its bright clouds. **Background** works here too: subtract it from a
Radial Gradient to keep the change on the subject alone.

Each part of the mask is listed under it, with a **+** / **−** switch. Hover
a part to show **×**, which deletes it.

Drag a shape's handles to adjust it. Drag the center to move it, an edge
handle to resize it, the arrow to rotate it, or the feather handle to
adjust its feather. Handles stay visible over the photo and the empty
canvas around it, so you can grab them beyond the photo border. Move the
pointer over the panels to see the adjustment without the handles.
If you drag the center of a **Radial Gradient** or **Linear Gradient**
past the photo border, it snaps back to the border when you release it.

## The mask list

- The selected mask opens to its shapes and its **Add** and **Subtract**
  buttons. The chevron at the start of a row folds them away or opens them
  again; on another mask it selects that mask open. Each mask keeps its fold.
- The eye shows or hides the mask's adjustments, its **HSL › Custom** colors
  included.
- Hover over a name for a moment to see that mask in red.
- Double-click a name to rename it.
- The **…** menu has **Duplicate Mask**, **Duplicate Mask Only**,
  **Duplicate and Invert Mask**, **Duplicate and Invert Mask Only**,
  **Reset Mask Adjustments**, **Rename Mask** and **Delete Mask**.
  The **Only** copies keep the mask's shapes, Invert, Opacity and Refine
  but start with no adjustments. **Reset Mask Adjustments** returns every
  adjustment of the mask to neutral and keeps the mask itself; it is
  unavailable while the mask has no adjustments.
- O, or the eye in the panel's title, shows or hides the red overlay.
  While you add to or subtract from a mask, its overlay shows even with
  the toggle off; O hides it until you put the tool down, and moving one
  of the mask's sliders hides it until your next stroke. A mask an AI
  selection has just made shows its overlay too, so you can see what was
  selected, until you press O or move one of its sliders.

## Mask settings

Select a **Color Range**, **Luminance Range**, **Parametric** or **Depth Range**
component, then hover over its controls to preview the mask on the photo.
The overlay shows the combined selection, including any other components.
Press **O** or click the eye in the Masks panel title to show or hide it.
If you hide a hover preview, it stays off until you leave the controls or
turn the overlay back on.

- **Invert**: adjust everything except the mask. On a mask with a range (color,
  luminance or parametric) and drawn shapes, the range is inverted and the
  shapes are shown as you drew them: a shape taking away cuts its area out of
  the inverted range.
- **Opacity**: 0-100%, how strongly the mask's adjustments apply.
- **Refine**:
  - **Edge Aware**: softens the edge so it follows edges in the photo
  - **Blur**: softens the edge
  - **Detail**: keeps the mask to detailed areas, or flat ones (raws only)
  - **Contrast**: hardens or softens the mask's falloff
- A part's own settings: **Feather** for brushes, radial gradients and
  objects; **Near**, **Far** and **Feather** for depth; **Low (EV)**,
  **High (EV)** and **Smoothness** for luminance; **Hue**, **Hue Range**, **Minimum Chroma** and **Smoothness** for color.

## The brush

**Size** (0.5-40% of the photo), **Feather** (0-100), **Density** (1-100)
and **Erase (hold ⌥)**. Drag to paint a stroke, or click once to paint a
single dab, such as over an eye.

| Key | Action |
| --- | --- |
| [ and ] | brush size |
| Scroll | brush size; ⇧-scroll its feather |
| ⌥-drag | erase |
| Esc | put the brush down |

## Parametric

**Parametric** selects by darktable's blending channels: gray, red, green,
blue, and lightness, chroma and hue (Jz, Cz, hz). Each channel has a slider
with four markers that set the range and its soft edges, and a **+** / **−**
switch for inside or outside it. Drag a box on the photo to set a channel
from it. **Boost** raises the range for bright highlights, and **Invert
Polarities** flips every channel. Double-click a channel to reset it.

## Adjusting inside a mask

In Simple mode, the selected mask's sliders sit below its settings, in six groups:

- **White Balance**: **Temp**, **Tint**
- **Tone**: **Exposure** (±4), **Contrast**, **Highlights**, **Shadows**,
  **Whites**, **Blacks**
- **Presence**: **Texture**, **Clarity**, **Dehaze**, **Hue**,
  **Saturation**; with **Detail loupe** on in Preferences, the 100% loupe
  sits at the top, sharing the main panel's area and point picker
- **HSL**: **Hue**, **Saturation**, **Luminance**, and **Custom** tabs,
  including custom picked colors with independent adjustments and range settings
- **Color Grading**: **3-Way**, **Global** or **Sliders**, for shadows,
  midtones, highlights and global. One Undo restores the hue and saturation
  from before a wheel drag.
- **Detail**: **Sharpening**, **Noise**, **Defringe**

They work like the same sliders in [Adjustments](adjustments.md), only
inside the mask. A new mask opens its **Tone** group. Hover over a slider's
row to see which darktable module it drives ("darktable: …").

Choose mask modules independently of global adjustments under
[Preferences › Modules › Masks](preferences.md#modules). Alternatives are
available for Contrast, Highlights and Shadows, Clarity, Texture and
Sharpening. A mask's Defringe always uses chromatic aberrations. Used mask adjustments keep their modules when preferences change;
new masks and unused tools take the current mask choices.
**Whites** is the exception: the photo's Whites moves the top of the tone
mapper's curve, which can't run inside a mask, so a mask's Whites only
brightens or darkens its brightest tones, as the photo's Whites also does
under AgX.

Where masks overlap, their adjustments add up. **Contrast**,
**Saturation**, **Whites**, **Color Grading**, **HSL**, **Texture**,
**Noise** and **Defringe** add up only to the end of their own slider, so two masks at +80 Contrast give
+100 where they meet.

## Advanced mode

Use the stacked-cards button in the Masks header to switch between Simple and
Advanced. This is the same editing mode used by Adjustments. The header's
expand/collapse all button folds Mask settings, Brush and the adjustment groups;
in Advanced it folds the Adjustments section containing the module cards.

In [Advanced mode](advanced-mode.md), the selected mask has an **Adjustments**
list of darktable module cards in place of the local sliders. The mask's
shapes, invert, opacity, refinements and visibility controls remain above it.
The cards edit that mask's instances, independently of the photo's global
adjustments, and appear in processing order.

Choose **Add module** below the cards to add another adjustment. The menu offers
modules that support local blending; modules already on this mask are left
out. Raw processing, geometry, tone mappers, color profiles and modules owned
by other tools are excluded. There is one instance of each module per mask.

The available modules include:

| Kind | Modules |
| --- | --- |
| Tone and detail | Exposure, contrast & texture, local contrast, tone curve, rgb curve, rgb levels, tone equalizer, shadows and highlights, contrast equalizer, diffuse or sharpen, sharpen, highpass and lowpass |
| Color | Color calibration, color balance rgb, color balance, color equalizer, saturation curve, color zones, color harmonizer, color contrast, color correction, color look up table, LUT 3D, rgb primaries, colorize, split-toning, velvia and monochrome |
| Correction | Denoise (profiled), astrophoto denoise, surface blur, chromatic aberrations and haze removal |
| Effects | Bloom, blurs, censorize, graduated density, grain, lowlight vision, soften, vignetting, watermark, composite and dither or posterize |

Cards have the same settings as their global counterparts. Use the **darktable
presets** button beside Reset to apply a module preset to the selected mask.
It updates the module's adjustment settings and preserves the mask, its blend
settings and the module's on/off state. The instance menu offers **Reset** and
**Remove from mask**. Adding, removing and editing a module work with Undo and
Redo, including preset changes. Hiding a mask or viewing Before temporarily
switches off its adjustments while retaining their settings.

Switching back to Simple keeps every edit rendering. Where a local slider
exists, it edits the same settings as the card. An **N advanced edits** badge
identifies settings Simple cannot display. Copying or duplicating a mask with
its adjustments includes those edits too.

Modules that need an earlier processing stage, including noise reduction and
haze removal, keep their normal position in darktable's pipeline. On a
converted negative, a mask's Dehaze runs after the conversion instead, on the
positive picture, and moves back when the conversion is turned off. Other
eligible modules use the mask's adjustment position; modules later in the
pipeline keep their later position.

## Keys

| Key | Action |
| --- | --- |
| K | Brush |
| M | Linear gradient |
| ⇧M | Radial gradient |
| ⇧J | Color range |
| ⇧Q | Luminance range |
| [ ] | Brush size |
| O | Show or hide the overlay |
| Esc | Put the tool down |
| Space-drag | Pan a zoomed-in photo, without painting or moving a mask |

Clarity and Texture use **contrast & texture** by default, or local contrast
and diffuse or sharpen, chosen independently in
[Preferences › Modules](preferences.md#modules). Medium and Fine details stay
visible, in a shaded box headed Clarity or Texture as in the global panel; the More controls icon (sliders) in the panel's title row shows the remaining native
controls. Contrast equalizer
can also replace mask Contrast: select **Custom**, then **Masks › Contrast ›
contrast equalizer**. The mask's Tone group shows the same five-channel,
six-band graph described in [Adjustments](adjustments.md#contrast-equalizer),
applied only inside that mask. Global Contrast can still use AgX. Masked
equalizer instances run separately; the slider-based overlap limits described
above apply to color balance rgb Contrast. Likewise **Masks › Saturation ›
saturation curve** replaces the mask's Saturation slider, in its Presence
group, with the [saturation curve](adjustments.md#saturation-curve), on an
instance of its own per mask. A mask in black and white hides it, as it hides
Saturation.

Object selections use the same model folder as the other AI tools. A model
downloaded during the current session is available immediately; restarting the
app is unnecessary. Existing valid models are reused.

Each download is checked against the exact model file this version of Immage
expects. If the file on the download server has changed, the model is not
installed and the message says an update of Immage is needed; updating Immage
fixes it.

## Reporting an AI model loading error on Linux

If an AI tool repeatedly downloads its model and then says it cannot load it,
use the diagnostic script to capture the native loading error. Subject and
Select Object use different models, so one can work while another fails.

1. Close Immage. Copy `app/scripts/diagnose_ai_appimage.sh` from the source
   repository to the affected machine, beside your AppImage.
2. In a terminal in that folder, run:

   ```sh
   sh diagnose_ai_appimage.sh ./Immage.AppImage
   ```

   Replace the AppImage filename with yours.
3. Try one Object mask, wait for the error, then close Immage. Avoid in-app
   Relaunch during this diagnostic run.
4. Share the `immage-ai-report.*.tar.gz` file created in that folder.

The report contains AI and launcher logs, platform information and Object model
file sizes, checksums and configuration. It contains no photos or model weights.
Logs can include local file paths. The debug switch applies only to this launch;
the script does not change saved preferences or delete model files. The app's
normal automatic model recovery can still download the model during the test.

## Adjusting a color range

After picking a color, select its component in the mask to adjust **Hue**
(the center color), **Hue Range** (how many neighboring hues are included),
and **Smoothness** (the soft transition at the edges). Increase Hue Range
to expand the selection or lower it to narrow it. Hue wraps around the
color circle. Very broad ranges limit their effective soft edge to fit.

**Minimum Chroma** excludes nearly neutral pixels: lower it to include less
colorful areas, or raise it to restrict the mask to stronger colors. Its
scale represents scene chroma multiplied by 1000.

The selected mask overlay appears automatically while adjusting these controls,
including keyboard and numeric edits, and stays briefly afterward while the
preview catches up. Your normal overlay setting is preserved.
