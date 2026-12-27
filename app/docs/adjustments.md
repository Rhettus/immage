# Adjustments

The **Adjustments** panel holds develop controls in standard order. Sliders drive darktable modules; hover over a row to see which ("darktable: …").

<a href="images/adjustments-basic.png"><img src="images/adjustments-basic.png" width="280" alt="The Adjustments panel with the histogram and expanded Basic controls for Profile, Treatment, White Balance, Tone and Presence"></a>

## Working with sliders

- **Drag** a slider or click its track to set a value. Hold **Shift** (or right-click) for fine adjustment.
- To fill the slider knobs and mark 0 on the track, turn on [**Filled sliders**](preferences.md#change-the-workspace).
- **Ctrl+click** (Windows/Linux) or **Command+click** (macOS) on an active slider row switches to Advanced mode and highlights that module.
- **Double-click** a slider or its name to reset it. Double-click the number to type an exact value (`Enter` to set, `Esc` to cancel).
- **Scroll** over a slider to nudge it (enable **Scroll adjusts sliders** in **Preferences › General**).
- **Hold ⌥ while dragging** sharpening or noise sliders to view the mask in grayscale.
- Photos render at half-resolution while dragging for speed, sharpening on release. **Preview** in Preferences sets quality vs. performance.

**Panels:** Click a title to open. **Focus mode** (default) closes others; ⌥-click opens multiple. Use the title buttons to collapse, expand, or **Reset all** (restores default adjustments; `⌘Z` undoes). See [Reset all](history-and-sync.md#reset-all).

**Preset rows:** Hover over a swatch (such as B&W filters or grain amounts) to preview at full resolution; click to apply.

## Adjust mode

Adjust mode lets you change main sliders via keyboard and mouse wheel while viewing the photo in Simple editing.

- Press `` ` `` (backquote) or click the sliders button in the right toolbar to toggle.
- **Pick a slider** with a single letter: **E** Exposure, **C** Contrast, **H** Highlights, **S** Shadows, **W** Whites, **B** Blacks, **T** Temp, **N** Tint, **V** Vibrance, **A** Saturation, **L** Clarity, **X** Texture, **D** Dehaze.
- **Change value** with the mouse wheel or Up/Down arrows (0.1 EV for Exposure, 5 for others, 0.01 for Temp). Hold **Shift** for tenths; `Page Up` / `Page Down` move 10 steps. Type digits to set exact values (`Backspace` resets, `Esc` cancels).
- Unavailable sliders show "not available for this photo".
- Turns off when opening crop, heal, masks, zones, compare, full-screen preview, white balance picker, grid, or Advanced mode.

## Denoise

The first panel, as noise is best removed before everything else: AI Denoise works on the RAW data itself, and turning it on first lets its model run while you edit the rest of the photo. Enable **Detail loupe** in **Preferences › General › Workspace** for a 100% preview while you adjust.

- **AI Denoise**: denoises the RAW itself, before demosaic, or a JPEG as decoded. See [AI Denoise](#ai-denoise).
- **Profiled Denoise**: **Luminance**, **Color**, **Detail** controls (Detail on raws only), using darktable's noise profile for the camera.

### AI Denoise

AI Denoise on a RAW works in one of two ways, for all photos:

- **DNG file** (the default): writes a denoised copy beside the RAW, about twice the photo's megapixels in MB (65 MB for a 32 MP photo), which other apps can open. See [Denoised DNG for other apps](#denoised-dng-for-other-apps).
- **In place**: writes no file. The denoising is an edit on the photo, described below.

The first time you open **Denoise › AI Denoise** with a RAW, it asks which you want, with **New DNG file** marked as the default. After that, a **DNG file | In place** switch at the top of the section changes it, as does **AI Denoise on raws** in Preferences › General. Each time a DNG is written, the section offers to switch to **In place**; **Don't show again** stops the offer. The section shows only the chosen way: DNG mode has just **Denoise to DNG…**, and In place mode has the switch and sliders. An in-place edit already on a photo stays on in DNG mode; switch to **In place** to see or change it. JPEGs and other non-raw photos have no DNG, so they are always denoised in place.

With **AI Denoise…** on photos selected in the grid, DNG mode writes a DNG beside each raw; In place mode puts the edit on each photo, JPEGs included, and each is prepared when you open it, or when you export it.

#### In place

An in-place AI Denoise is an edit like any other: it is saved with the photo's edits, copied and pasted with them, and undone from History. Nothing is written beside the RAW, and the photo keeps its full resolution.

1. Open a photo and turn on **Denoise › AI Denoise › Enable**.
2. The line under the switch shows the photo's state: briefly, while Immage looks for a copy prepared earlier, a sliding bar; then **Waiting to prepare**, **Preparing… 42%** with a progress bar, then **Ready**. Preparing runs the AI model once for the photo, in the background, when the photo is open with the switch on; it takes from under a minute for a 32 MP raw with a GPU to a few minutes on the CPU. You can keep editing meanwhile.
   - If you are zoomed in when you turn it on, the part of the photo in view is denoised first, in a few seconds, so you can judge the result straight away; the rest follows. Until then, the rest of the photo shows without AI Denoise: pan away, or zoom out, and the denoised area fades into the rest.
   - Thumbnails use AI Denoise once the whole photo is ready. An export, print, Edit In, film or negative positive, or `immage process` run never leaves it out: a photo with AI Denoise on that is not prepared yet, such as one given the edit from the grid and never opened, or one whose prepared copy was removed to stay under the cache limit, is prepared first. The export's progress line shows **preparing AI Denoise** with its percentage, and **Stop** stops it; when printing, the **Print** button shows it. A photo already being prepared in the editor is waited for, not prepared twice. The Export dialog starts preparing the photo it previews, says so over the preview, and shows the denoised preview once it is ready. This takes the same time as preparing it in the editor.
3. Adjust:
   - **Amount** (0–100, default 100): how much of the denoising to apply. Lower it to keep some grain.
   - **Detail** (0–100, default 50): gives back fine texture, such as fabric and hair, that the model smoothed, without bringing its noise back. Higher values keep more texture.

Both sliders change the photo at once: the model does not run again.

- **JPEGs**, PNGs, TIFFs and other non-raw photos are denoised as decoded, before any other adjustment, with darktable's RGB model, a 55 MB download the first time. A raw denoises better: by the time a JPEG is written, the camera has sharpened and compressed its noise, which is then harder to tell from detail. HDR files (EXR, floating-point TIFF) are not supported, and a non-raw photo has no denoised DNG.
- **Bayer** raws are denoised on the sensor data. **Fujifilm X-Trans** raws are denoised with [RawForge](https://github.com/rymuelle/RawForge)'s X-Trans model, a 10 MB download the first time you denoise a Fujifilm raw, then put back on the X-Trans pattern; it takes about twice as long as a Bayer raw. Without it (offline, say), they use the RawNIND model for demosaiced raws. Other sensors (monochrome, Foveon, linear DNGs) show **Not available for this camera's sensor**.
- If **Profiled Denoise** is also on, the section says so. Turn it off unless you want both.
- For a denoised DNG instead, switch the section to **DNG file**. See [Denoised DNG for other apps](#denoised-dng-for-other-apps).
- The prepared data is kept in Immage's cache, about 80 MB for a 40 MP photo. Set its limit or clear it in **Preferences › Performance › Cache**; a cleared photo is prepared again the next time it is opened with AI Denoise on.

### Denoised DNG for other apps

To use the denoised photo in another app, write it to a DNG beside the original.

1. Open the RAW and choose **Denoise to DNG…** under **Denoise › AI Denoise**, in DNG mode.
2. Move the preview to a noisy area. Adjust **Amount**, then hold the
   preview to compare it with the original.
3. Click **Denoise**. Find the DNG beside the RAW or on top of its
   [stack](library.md#rawjpeg-pairs). Denoising may wait for exports to finish.

For Bayer and Fujifilm X-Trans RAWs, AI Denoise and
[generative removal](heal.md#generative-removal) use the same
`<name>-enhanced.dng`. The first enhancement copies the RAW’s
edits to the DNG. Later enhancements keep the DNG’s own edits, masks and
rating. Other supported RAWs keep their separate denoised DNGs.

### Change or undo AI Denoise

1. Open the enhanced DNG and choose **Change denoise…** under **Denoise › AI Denoise**, in either mode. The dialog
   shows the saved **Amount**.
2. Set a new **Amount** and click **Denoise**, or click **Undo Denoise**.
   Immage updates the DNG and reapplies any existing removals. Keep the
   original beside the DNG for this step.
3. If denoise is the last enhancement, Immage offers to move the DNG and
   its edits to the Trash. Cancel to keep the DNG as it is.

## Basic

### Make a first tonal adjustment

1. Open **Adjustments** and expand **Basic**.
2. Select **Auto** in **Tone** for a baseline exposure.
3. Refine **Exposure**, **Highlights**, **Shadows**, **Whites**, or **Blacks**.
4. Set **Treatment** to **B&W** for monochrome or adjust **Presets** / **Presence** for color.

**Profile**: Sets the raw starting look. AgX looks (**AgX Default**, **Unmodified Primaries**, **Blender**, **Blender Punchy**, **Sigmoid-like**, **Sigmoid-like Smooth**, **Smooth**) manage tone curves and bright color rendering. Color Balance RGB looks (**Standard**, **Natural Skin**, **Vibrant Colors**, **Legacy**) add colorfulness. Non-raw files (JPEGs, TIFFs) show Color Balance RGB looks only.
- **My Presets**: Your own AgX presets. A preset you save from the **AgX** module's preset menu in Advanced mode appears here automatically after you open a photo. If you change or delete that preset in Advanced mode, **My Presets** follows.
- **Load AgX Preset**: Import custom `.dtpreset` or `.dtstyle` AgX presets from darktable or file. They also appear in the **AgX** module's preset menu in Advanced mode.
- **Delete AgX Preset**: Remove presets you loaded with **Load AgX Preset**. Delete a preset saved in Advanced mode from the **AgX** module's preset menu.

If you delete the preset that new raw photos use, new raw photos go back to **AgX Default**. Photos already edited with a deleted preset keep their look.

**Treatment**: **Color** or **B&W** (swaps HSL for **B&W Mix**).

**Look**: A pad that sets the photo's overall character in one move. See [Give a photo more punch with the Look pad](#give-a-photo-more-punch-with-the-look-pad).

**White Balance**:
- **Temp** (2000–25000 K) and **Tint** (-150 to +150). Starts **As Shot**.
- Pipette (W) eyedropper picks neutral gray points.
- Presets: **As Shot**, **Auto**, **Daylight**, **Cloudy**, **Shade**, **Tungsten**, **Fluorescent**, **Flash**.
- **Auto on Paste**: Batch apply auto white balance via [Copy Settings](history-and-sync.md#copying-settings-to-other-photos).

**Tone**:
- **Auto**: Balances exposure, contrast, and tonal range intelligently without clipping.
- **Exposure** (-5 to +5 EV), **Contrast**, **Highlights**, **Shadows**, **Whites**, **Blacks** (-100 to +100).
- **Highlight Brilliance** (AgX only, 0–200%): Controls white clipping limits.

**Presence**:
- **Texture**, **Clarity**, **Dehaze**, **Vibrance**, **Saturation**.
- Click **More controls** (sliders icon) in panel titles to reveal advanced settings (Coarse/Fine details, Base detail level, Halo control, Noise bias, Shadows/Highlights).
- Hold the title eye icon to preview default values without changing edits.
- **Main colors**: The photo's main colors as small squares. See [Make one color lighter or richer](#make-one-color-lighter-or-richer).

### Give a photo more punch with the Look pad

Set the photo's overall look by moving one dot, instead of several sliders.

1. Open **Adjustments**, expand **Basic**, and select the **Look** tab at the top of it. The **Look** pad is under **Treatment**.
2. Look at the pad. It shows your photo divided into nine parts, and each part has the look that part of the pad gives. The top left part is the brightest and softest, and the bottom right part is the darkest and sharpest. The pad fills in a few seconds after you open a photo, starting with the parts around the dot. While it fills in, **Preparing live preview** at the bottom of the pad counts the nine looks. Moving a slider does not fill the pad in again, so the pad's pictures can differ a little from the photo after you change other sliders. A new crop, rotation, **Treatment** or **Strength** fills it in again.
3. Drag the dot toward the look you want. Up is **Bright**, down is **Dark**, right is **Sharp** and left is **Soft**. For a bright, clear landscape, drag up and to the right. Once the pad's surface has filled in, the photo follows the dot while you drag. After you move another slider, the photo updates at each move of the dot instead, which can be slower on a computer without a GPU. When you release the dot, Immage renders the photo with the exact look.
4. Check the photo. A line from the center of the pad to the dot shows how far you pulled, and the dashed lines mark the center. The labels around the pad show the amount, for example **Bright 62** and **Sharp 30**.
5. If the corners are too strong or not strong enough for this photo, drag **Strength** under the pad. At 100% the pad has its normal effect. Lower it toward 50% for a gentler look, or raise it up to 200% for a bolder one. The pad's surface fills in again at the new strength.

Moves near the center are subtle, and the corners are strong. Hold **⌥** (Option) while you drag to move the dot a fifth as far. With the pad selected, the arrow keys move the dot by 1, and **Shift**+arrow keys by 10. Double-click the pad, or press **Delete**, to go back to the center. To undo the whole look, click **Reset** under the pad. **Reset** moves the dot back to the center, sets **Strength** back to 100%, and sets the **Main colors** squares back to where they were before you changed them. A color slider you changed yourself afterwards, in **HSL / Color** or by resetting the photo, stays as it is.

The **Sliders** tab shows Basic without the pad and **Main colors**. The pad's edit still applies there: a note at the top names it, and **Show** opens the **Look** tab. Immage remembers the tab you last used.

The pad works on top of your sliders. It keeps your own values. **Auto** sets the sliders for the photo without the pad, and the pad's look stays on top of the result. A slider that the pad changes has an orange knob at the value the photo gets, with an orange bar from 0 to the knob. The number beside the slider shows that value in orange. Point at the slider's track or number to see your own value and the pad's part. The pad affects **Exposure**, **Contrast**, **Highlights**, **Shadows**, **Whites**, **Blacks**, the **Clarity** and **Texture** details, **Dehaze**, **Vibrance**, **Saturation**, and, toward **Dark**, a vignette.

You can still set every slider yourself. Drag the orange knob like any slider. The pad's part stays the same, and your own value changes. Double-click the track to set your own value back to its default. The pad's part stays. The track can reach past the slider's usual end to make room for the pad's part.

The pad position is saved with the photo. **Copy Settings** copies it as **Look pad**, and presets can include it. The pad is not available on a converted negative.

### Make one color lighter or richer

Change one color of the photo, such as a sky that should stand out, without changing the rest.

1. Expand **Basic** and select the **Look** tab. Under the pad, **Main colors** shows the main colors of the photo as squares.
2. Drag in a square. Up makes that color lighter and down darker. Right makes it richer and left more muted.
3. To add a color that is not shown, click **+**, then click that color on the photo. You can have up to five squares. To remove a square, hold the pointer over it and click the **×** on its corner.

The squares are another view of the [HSL / Color](#hsl--color) panel. A square sets the **Luminance** and **Saturation** sliders of the color bands nearest its color, so you can refine the result there. Double-click a square to set its bands back to 0. **Main colors** is hidden when **Treatment** is **B&W**.

## Contrast equalizer

Adjusts detail by spatial scale rather than tonal range (select in **Preferences › Modules**).
- Channels: **Luminance**, **Chroma**, **Edges**, **Luminance noise**, **Chroma noise**.
- Drag six points from **Coarse** to **Fine** vertically to boost or reduce.

## Saturation curve

Changes colors by existing saturation (select in **Preferences › Modules**).
- Graph ranges from **Muted** (left) to **Saturated** (right).
- Switch between **Saturation** and **Brilliance**. Click to add points (up to 20), drag to shape, double-click to remove.

## Tone Curve

- **Point**: Click to add points (up to 20), drag to adjust. Channels: **RGB**, **R**, **G**, **B**.
- **Parametric**: Sliders for **Whites**, **Highlights**, **Midtones**, **Shadows**, **Blacks** with adjustable split points. Histogram shown in background.

![The point curve with a gentle S and the probe marker](images/tone-curve.png)
<!-- screenshot: Tone Curve in Point mode, RGB, an S curve, pointer over the photo showing the probe chip -->

## HSL / Color

- **Hue**, **Saturation**, **Luminance** tabs across eight color bands (**Red**, **Orange**, **Yellow**, **Green**, **Aqua**, **Blue**, **Purple**, **Magenta**).
- **Custom** tab: Click **+** to sample custom colors from the photo with independent Hue, Saturation, Lightness, and Uniformity controls plus range overlay (`Shift+O`).

## B&W Mix

Appears when **Treatment** is **B&W**. Sets grayscale brightness per color band. Includes **Auto** mix and color filter swatches (**None**, **Red**, **Orange**, **Yellow**, **Green**, **Blue**). See [Zone System](zone-system.md).

## Color Grading

Adjust **Hue** (0–359°), **Saturation** (0–100), and **Luminance** for **Shadows**, **Midtones**, **Highlights**, and **Global**. Switch between **3-Way**, **Global**, and **Sliders** views. Double-click wheels to reset saturation.

![Color Grading, 3-Way view, with the shadows toward teal and the highlights toward orange](images/color-grading.png)
<!-- screenshot: Color Grading, 3-Way view, warm highlights and cool shadows set -->

## Detail

Enable **Detail loupe** in **Preferences › General › Workspace** for 100% preview during adjustments.
- **Sharpening**: **Amount**, **Radius**, **Threshold** (or **Amount**, **Radius**, **Sensitivity** for diffuse or sharpen). **Masking** isolates edges (`⌥-drag` to preview).

Noise reduction is in the [Denoise](#denoise) panel.

## Lens Corrections

- **Demosaic**: Sensor-specific algorithms (e.g., Markesteijn for Fujifilm, RCD/AMaZE for Bayer).
- **Defringe**: **Amount** and **Radius** to remove color fringes.
- **Enable Profile Corrections**: Automatic lens distortion and vignetting correction via lensfun database.
- **Correction method**: **Lensfun database** or **Embedded metadata**.
- **Lens**: **Auto** detection or manual selection.
- **Remove Chromatic Aberration**: Enabled by default.
- **Hot Pixels**: **Strength** and **Threshold** to clean long-exposure/high-ISO stuck pixels.

### Use a profile made for another mount

1. Open **Lens Corrections** and enable **Enable Profile Corrections**.
2. Open the **Lens** dropdown and search.
3. Select a lens under **Other mounts** (uses generic crop factor).
4. Choose **Auto** to revert.

## Transform

Moved to the [Crop & Geometry panel](crop.md).
- **Upright**: **Auto**, **Level**, **Vertical**, **Full**, **Guided** perspective correction.
- **Manual**: **Vertical**, **Horizontal**, **Shear**, **Rotate**, **Aspect**, **Constrain crop**.
- **Straighten**: Draw a horizon line to rotate.

## Effects

- **Post-Crop Vignetting**: **Amount**, **Midpoint**, **Roundness**, **Feather** (visual guides shown while open).
- **Grain**: **Amount**, **Size** with preview swatches.

## Tone mapper

Managed automatically via **AgX** or **Sigmoid** profiles. See [Preferences](preferences.md).
