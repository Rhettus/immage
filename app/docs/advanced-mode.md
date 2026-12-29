# Advanced mode

Advanced mode lets you work directly with darktable's underlying modules. 

<a href="images/advanced-mode.webp"><img src="images/advanced-mode.webp" width="960" alt="Immage in Advanced mode showing the stacked-cards toggle button, module search box, and darktable module groups"></a>

- Turn it on with the **Advanced mode** button (stacked cards) at the top of any right-hand rail panel or via [Preferences](preferences.md#general) > General > **Editing mode**.
- Command-click (macOS) or Ctrl-click (Windows/Linux) any slider to instantly open and highlight its module card.
- A green dot on the stacked-cards button indicates active Advanced edits that Simple cannot show. Click **N advanced edits here keep rendering** at the end of a group to open editing mode preferences.
- Copy Settings copies Advanced edits to other photos. Modules that Basic also controls are copied with their own group, and the others are listed under **Advanced modules** ([History and sync](history-and-sync.md#settings-changed-in-advanced-mode)).

The **Adjustments** panel includes a search box, standard groups, a **Technical** group at the end, and quick action buttons for sampling and auto-tuning. A pipette or wand sits on the row of the setting it changes. Buttons that set a whole section sit at the end of its heading. A pipette stays lit while it waits for you to click or drag on the photo. Click it again or press **Escape** to cancel. Double-click any slider number to type an exact value.

## Search modules

### Find and open a module

1. Select **Advanced mode** in the right-hand panel.
2. Type at least two characters in **Search modules** (by module name or setting, such as `lowpass` or `radius`).
3. Select a result to open its group, scroll to the module card, and add it if not already used.

Use Escape to clear search or arrow keys and **Enter** to select a result. Unavailable modules are greyed out.

## Module order

The **Module order** button (up and down arrows) shows the order enabled modules run in (top down).

- Drag a module by its grip or use **Alt+Up** / **Alt+Down** to move it. Locked rows cannot move.
- Click **Apply** to save the order in the photo's sidecar, **Cancel** to discard, or **Reset to default** to restore darktable's default order.

## Hiding, pinning, and workspace presets

Manage module visibility and layouts via **Preferences > Modules > Advanced modules** or the **Module layout presets** button in Advanced mode:

- **Hiding:** Turn off any module to hide it from search and cards. Hidden modules with active edits show a **hidden** tag. Use **Essentials only** to hide modules without Simple equivalents.
- **Pinning:** Click the pin icon in Preferences or select **Always show in Advanced** in a card's **...** menu to keep cards visible even when disabled.
- **Workspace presets:** Save, switch, rename, and delete custom layouts (including **All modules** and **Essentials**).

## Module cards

Each group displays cards for modules used by the photo.

- Click a card header to fold or open it. Cards follow **Focus mode** settings.
- Click **+ Add module** at the bottom of a group to add available modules. Use the card's **...** menu to add extra instances.
- Tabs appear when darktable splits settings across pages.

### Match the brightness of an area

1. Open **Exposure** in the Basic group and select **Manual**.
2. Under **Area exposure mapping**, select **Measure** and click the pipette (**Pick color from image**). Drag over your reference area.
3. Select **Correction**, set **Lightness** to your target, and click the pipette again to match another area.

## Basic modules

The Basic group includes:

- **White balance** & **Color calibration:** Show darktable discrepancy warnings. White balance offers camera presets, Finetune, Temperature, and Tint. Color calibration provides **CAT**, channel mixing, and chart calibration.
- **Highlight reconstruction:** Method and clipping threshold options.
- **Tone mapper:** Switch between **AgX**, **Sigmoid**, **Filmic rgb**, and **Base curve** using the arrow switch button.
- **Contrast & texture:** Local contrast, detail levels, and preview switches.
- **Haze removal:** Strength and distance sliders.
- **Diffuse or sharpen:** Iterations, speed, direction, edge management, and luminance masking.
- **Color balance rgb:** Master, 4 ways (color wheels), and Masks tabs.

### Sample a grading color or tonal reference

1. Open **Color balance rgb** in **Basic** or **Color Grading** and enable it.
2. In **4 ways**, click the pipette on the **Hue** row below a wheel (**Pick opposite color from photo**) and drag over a color (hold **Ctrl** / **Command** to use the color itself).
3. In **Masks**, use the **White fulcrum** and **Contrast gray fulcrum** pipettes to sample reference areas.

### Preview a grading mask

1. Open **Color balance rgb** and select **Masks**.
2. Under **Mask preview**, choose **Shadows**, **Midtones**, or **Highlights**. Adjust checker colors or size if needed.
3. Select **Off** to close the preview.

## Tone Curve modules

Includes:
- **Tone curve:** L, a, and b point curves with color picker and interpolation methods.
- **RGB curve:** Linked or independent channel curves with color picker and curve creation.
- **RGB levels:** Black, gray, and white handles with auto levels and picker buttons.
- **Color harmonizer:** Harmony rules, auto-detect, anchor hue, and saturation.
- **Graduated density:** On-photo gradient line and tint pickers.
- **Tone equalizer:** 9 bands or advanced curve with exposure masks.
- **Shadows and highlights:** Tonal adjustments, soften radius, and compression.

## HSL / Color modules

Includes:
- **Color equalizer:** Hue, saturation, and brightness curves with node placement and guided filter options.
- **Saturation curve:** Saturation and brilliance curves with mask preview.
- **Velvia:** Strength and mid-tones bias.
- **Color contrast:** Green-magenta and blue-yellow contrast.
- **Color zones:** Lightness, chroma, and hue pages with curves and area editing.
- **Color harmonizer:** Harmony rules and saturation controls.
- **RGB primaries:** Red, green, and blue adjustments.
- **Color correction:** Shadow/highlight color grid.
- **Color look up table:** Preset selection and interactive patch grid.
- **LUT 3D:** Load `.cube`, `.3dl`, or png hald CLUT files from your 3D LUT folder. Set the folder in **Preferences › Modules**. If you change the folder, a photo that uses a LUT looks for the same file name in the new folder.
- **Color mapping:** Transfer palette and tonal spread between photos using source/target cluster acquisition.

## B&W modules

Includes:
- **Color calibration:** B&W optimized instance.
- **Color equalizer:** Brightness-first instance shared with HSL.
- **Monochrome:** Highlights retention and virtual color filter.

## Color Grading modules

Includes:
- **Color balance rgb:** 4-ways-first instance shared with Basic.
- **Color balance:** Mode, master controls, color wheels, and optimizers.
- **Split-toning:** Shadows and highlights hue, saturation, balance, and compression.
- **Colorize:** Hue, saturation, lightness, and source mix.

## Detail modules

Includes:
- **Demosaic:** Methods, threshold settings, and capture sharpen.
- **Retouch:** Scale separation, merge options, and spot layer assignments.
- **Sharpen:** Radius, amount, and threshold.
- **Diffuse or sharpen:** Advanced sharpening and diffusion controls.
- **Denoise (profiled):** Non-local means or wavelets with profile selection.
- **Highpass:** Sharpness and contrast boost.
- **Astrophoto denoise:** Patch size, strength, luma, and chroma.
- **Raw denoise:** Wavelet curve graph and threshold.
- **Surface blur:** Radius and RGB controls.
- **Contrast equalizer:** Multi-band curve adjustment.
- **Lowpass:** Radius, soften, contrast, brightness, and saturation.

### Preview a Retouch wavelet layer

1. Expand **Retouch** in **Detail**.
2. Set **Scales** to at least 1 and enable **Wavelet preview**.
3. Choose a numbered scale or **Residual** under **Wavelet layer**.

### Move a Retouch shape to another wavelet layer

1. Expand **Retouch** and set **Scales** to at least 1.
2. Locate the shape and choose its target layer (**Original image**, a numbered scale, or **Residual**).
3. Use **Undo** to revert layer changes if needed.

## Lens modules

Includes:
- **Lens correction:** Lensfun database, embedded metadata, TCA override, and manual vignette correction.
- **Chromatic aberrations:** Guide, radius, strength, and correction mode.
- **Raw chromatic aberrations:** Iterations and avoid colorshift for raw Bayer sensors.
- **Hot pixels:** Threshold, strength, and detection settings for raw photos.

## Transform modules

Includes:
- **Rotate and perspective:** Rotation, lens shift, shear, and aspect adjustment.
- **Orientation:** Rotation and flip buttons.
- **Scale pixels:** Pixel aspect ratio for non-square pixels.
- **Enlarge canvas:** Color borders and percentage sizing.

## Effects modules

Includes:
- **Vignetting:** Fall-off, position, shape, and width/height ratio controls with on-photo guides.
- **Grain:** Coarseness (ISO), strength, and mid-tones bias.
- **Bloom:** Size, threshold, and strength.
- **Soften:** Size, saturation, brightness, and mix.
- **Blurs:** Radius, type, diaphragm, and motion controls.
- **Liquify:** Interactive point, line, and curve warps directly on the photo with Linear, Grow, and Shrink modes.
- **Censorize:** Blur and pixelization radii for masking.
- **Framing:** Basis, border size, aspect ratio, offsets, and frame line colors.
- **Watermark:** Marker selection, opacity, placement, scale, and alignment grid.
- **Composite:** Place and blend another library photo over the current one with position and opacity controls.
- **Dither or posterize:** Method and damping controls.

### Warp an area with Liquify

1. Open your photo, turn on **Advanced mode**, and expand **Effects**.
2. Select **+ Add module** and choose **Liquify**.
3. Choose **Point**, **Line**, or **Curve** in the **Liquify** card.
4. Click or drag on the photo to place warps or draw paths. In **Line** or **Curve** mode, right-click, press **Escape**, or select **Finish path** to complete the path.
5. Switch to **Edit** to drag node centers, radius rings, hardness handles, strength vectors, or Bezier control points. Right-click a node or path to delete it, or adjust **Warp**, **Node**, **Radius**, **Strength**, **Hardness inner**, and **Hardness outer** in the card. Use the scroll wheel over a node to resize its radius, **Shift+scroll** for strength, or **Ctrl+scroll** to rotate the warp direction.

## Technical modules

Available only in Advanced mode:
- **Raw black/white point:** Black levels, white point, and flat field correction.
- **Color reconstruction:** Threshold, spatial extent, range extent, and precedence.
- **Input color profile:** Input profile, working profile, and gamut clipping.
- **Unbreak input profile:** Gamma/logarithmic mapping and automatic optimization.
- **External raster masks:** Select which RGB channels to read, import a PNG or
  PFM mask into the photo's `.dtdata` sidecar, view its status, or clear it.
- **Output color profile:** Export profile settings.

### Import an external raster mask

1. Open your photo, turn on **Advanced mode**, and expand **Technical**.
2. Select **+ Add module** and choose **External raster masks**.
3. Choose **Mode** if you want specific RGB channels instead of all channels.
4. Select **Import…** and choose a PNG or PFM file. The mask is stored in the
   photo's `.dtdata` sidecar and the module enables automatically.
5. Select **Clear** to remove the mask reference from the module.

**Undo** reverses an import or brings back a cleared mask.

### Set logarithmic input levels from an area of the photo

1. Open **Technical > Unbreak input profile**, enable the module, and select **Logarithmic**.
2. Use the **Pick medium gray point from image**, **Pick black point from image**, and **Pick white point from image** pipettes on respective areas of the photo, or click the wand (**Auto tune levels**) on the **Optimize automatically** heading to set all three automatically.

## Instances

Manage multiple instances of a module via the **...** menu beside the reset button:

- **New instance:** Add a new instance at darktable defaults.
- **Duplicate:** Copy the current instance with its settings.
- **Rename...:** Customize the instance title in the card header.
- **Move up / down in the pipe:** Reorder instances.
- **Delete:** Remove the instance.

Mask-owned modules appear in the **Masks** panel rather than global adjustments.

## Module presets

Open **Module presets** on any card to manage presets:

- Click a preset to apply it.
- Choose **New name…** to save current settings.
- Choose **Import darktable preset…** to load `.dtpreset` files.
- Delete custom presets using the trash icon.

The **AgX** menu also lists presets you added with
[**Load AgX Preset**](adjustments.md#basic). To remove one, use **Delete AgX
Preset** in **Basic › Profile**.

Saved presets also appear in **Editing Presets** in the left panel.

## Adjust neighboring tones with Tone equalizer

1. Open **Tone equalizer** in Advanced mode and select **Advanced**.
2. Drag up or down on the curve or focus a band and use Up/Down arrow keys.
3. Adjust **Curve smoothing** for gradual transitions. Double-click the curve to reset.

### See how Tone equalizer groups exposures

1. Enable **Tone equalizer** and open **Masking**.
2. Turn on **Display exposure mask** to preview tonal distribution.
3. Use **Mask exposure compensation** or **Mask contrast compensation** to adjust distribution and spread.

## Adjust a color range with Color equalizer

1. Open **Color equalizer** in **HSL / Color** or **B&W**.
2. Select **Hue**, **Saturation**, or **Brightness**, and drag points or use arrow keys.
3. Adjust **Node placement** to shift target colors. Double-click a point to reset.

### Set White level from the photo

1. Under **Options** in **Color equalizer**, click **Pick white level from photo**.
2. Drag a box over a bright area to update **White level**.

### Preview how the guided filter affects a color range

1. Enable **Color equalizer** and turn on **Use guided filter** under **Options**.
2. Select **Preview adjustment** or **Preview saturation weighting** to inspect changes. Click again to close.
