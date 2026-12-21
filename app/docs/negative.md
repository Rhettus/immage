# Film negatives

Turn a camera scan or scanner photo of a film negative into a positive with
the **Negative** panel (film strip button on the right-hand rail). It runs
darktable's `negadoctor` module.

To convert a whole color roll at once, see [Converting a color negative roll](#converting-a-color-negative-roll).

When scanning with a tethered [digital camera](tethering.md), turn on **Film scanning**
in the **Session** card to keep capture review open and work in the **Film scan** card.
Without a named session, capture review's action is **Open in Negative**. In a named
session without a reference frame, it is **Prepare reference**. Once set, tethered shots
arrive converted and cropped, and capture review offers **Next frame**.

### Reuse a reference conversion across a roll

1. Start a named tethered session, turn on **Film scanning**, and keep lighting consistent.
2. Capture unexposed film. In capture review, select **Prepare reference** to open **Film scan**.
3. Open **Border & Photo Area**. Select **Pick Film Border** and drag a box on the unexposed border;
   select **Pick Photo Area** and drag inside the picture.
4. Crop to the picture in **Crop & Straighten** and select **Done**. Adjust the conversion as needed.
5. Select **Save reference** in **Film scan** and verify **Reference saved**.
6. Advance film and shoot. Captured shots appear positive.

The **Session** card shows **Open reference** and **Clear reference**. Clearing stops automatic
conversion but leaves existing shots unchanged.

## Before you start

- **Photograph the whole frame with border:** Include unexposed orange or clear film around the picture,
  outside sprocket holes.
- **Keep light even and film clean:** Dust and scratches throw off automatic values.
- **Expose to the right:** Make the film border as bright as possible without clipping to avoid noise in shadows.
- **Convert first:** Conversion changes how Basic tools work, so do it before editing.

## What converting turns off

Converting a negative grays out Exposure, Blacks, and Profile (AgX or sigmoid), marking them
"set in Negative". The panel's own controls stand in for them.

Basic's Temp, Tint, Whites, and Dehaze edit the Adjust step's values. Auto and eyedropper balance
the converted picture. Converting resets Whites to 0. Contrast, Saturation, Highlights, and Shadows
stay active. All other modules work normally.

Preferences › General › **Warn before converting a negative** controls the warning prompt.

## The steps

Numbered steps in the **Negative** panel fold to show current values. Click a step to open it.

1. **Profiles**: Input Profile and Working Profile.
2. **Border & Photo Area**: Film Type, **Pick Film Border**, and **Pick Photo Area**.
3. **Crop & Straighten**: Crop tool with aspect presets, rotate, and auto level.
4. **Film Base**: White Point and Black Point.
5. **Color**: Neutral Shadows, Neutral Highlights, and **Reset Color** (color film only).
6. **Tone**: Exposure, Contrast, Blacks, and Highlight Roll-off.
7. **Adjust**: White Balance, Tone, and Presence sub-sections.
8. **Fine Color**: Border Color, Shadow Tint, and Highlights White Balance.
9. **Export Positive**: **Export to Library**, DNG/TIFF buttons, and **Turn Off Conversion**.

## Color management

Choose **Input Profile** and **Working Profile** in the first step before picking the film border.
negadoctor measures densities in a linear working space.
Available working profiles include linear Rec709, Rec2020, ProPhoto, and matrix ICC profiles.
Input profiles list camera matrices for RAWs and scanner/embedded profiles for rendered scans.

Put custom `.icc` or `.icm` files in Immage's engine configuration directory (`color/in` and `color/out`), then restart:
- Linux: `~/.local/share/app.immage/config`
- macOS: `~/Library/Application Support/app.immage/config`
- Windows: `%APPDATA%/app.immage/config`

## Converting a negative

1. **Film Type**: Choose Color or Black & White in **Border & Photo Area**.
2. **Pick Film Border**: Drag a box along the outer unexposed film edge, clear of holes and numbers.
3. **Pick Photo Area**: Drag a box inside the picture.

## The controls

| Control | What it does | Where to pick |
|---|---|---|
| White Point | Densest film part (becomes white) | Brightest scene part |
| Black Point | Darkest tone position | Film border or whole photo |
| Neutral Shadows | Removes shadow color cast | Film border or neutral shadow |
| Neutral Highlights | White balance | White or gray object |
| Exposure | Overall print brightness | Brightest photo part |
| Contrast | Print contrast | |
| Blacks | Deepest black level | Film border or dark part |
| Highlight Roll-off | Highlight compression start | |

## White balance of the print

Use the Adjust step's **Temp** and **Tint** to set white balance.
- **Auto**: Sets both from brightest parts (requires cropping border first).
- **Eyedropper**: Click neutral parts repeatedly. Press `Esc` to stop.

**Turn Off Conversion** reverts the photo to the negative.

## Converting a color negative roll

**Calibrate roll** converts all selected frames using one measurement across the roll.

1. Keep lighting, exposure, and white balance consistent. Include unexposed border.
2. Import the roll and open a well-exposed frame.
3. Choose profiles in **Profiles**.
4. Choose **Color** in **Border & Photo Area**, pick film border, and set photo area or crop.
5. Select all roll frames in the filmstrip or grid.
6. Click **Calibrate roll (N photos)**.
7. Check frames and adjust as needed.

## Export a positive to the library

**Export to Library** writes a separate positive beside the original with edits baked in.
Choose **DNG (16-bit float)** or **TIFF (32-bit float)**.

## In darktable

The edit uses darktable's `negadoctor` module.
