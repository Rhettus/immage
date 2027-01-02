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
- With **Capture Sharpening** on, on a large RAW, a change to the RAW's early processing (for example **Transform**, **Hot Pixels** or turning **Capture Sharpening** on) first shows a slightly softer photo, then the sharp photo when it is ready. On a large RAW without a GPU, the sharp photo can take several seconds. If you make another change during that time, Immage stops sharpening the earlier version and shows the new change.

**Panels:** Click a title to open. **Focus mode** (default) closes others; ⌥-click opens multiple. Use the title buttons to collapse, expand, or **Reset all** (restores default adjustments; `⌘Z` undoes). See [Reset all](history-and-sync.md#reset-all).

**Preset rows:** Hover over a swatch (such as B&W filters or grain amounts) to preview at full resolution; click to apply.

## Adjust mode

Adjust mode lets you change main sliders via keyboard and mouse wheel while viewing the photo in Simple editing.

- Press `` ` `` (backquote) or click the sliders button in the right toolbar to toggle.
- **Pick a slider** with a single letter: **E** Exposure, **C** Contrast, **H** Highlights, **S** Shadows, **W** Whites, **B** Blacks, **T** Temp, **N** Tint, **V** Vibrance, **A** Saturation, **L** Clarity, **X** Texture, **D** Dehaze.
- **Change value** with the mouse wheel or Up/Down arrows (0.1 EV for Exposure, 5 for others, 0.01 for Temp). Hold **Shift** for tenths; `Page Up` / `Page Down` move 10 steps. Type digits to set exact values (`Backspace` resets, `Esc` cancels).
- Unavailable sliders show "not available for this photo".
- Turns off when opening crop, heal, masks, zones, compare, full-screen preview, white balance picker, grid, or Advanced mode.

## Basic

### Make a first tonal adjustment

1. Open **Adjustments** and expand **Basic**.
2. Select **Auto** in **Tone** for a baseline exposure.
3. Refine **Exposure**, **Highlights**, **Shadows**, **Whites**, or **Blacks**.
4. Set **Treatment** to **B&W** for monochrome or adjust **Presets** / **Presence** for color.

**Profile**: Sets the raw starting look. AgX looks (**AgX Default**, **Unmodified Primaries**, **Blender**, **Blender Punchy**, **Sigmoid-like**, **Sigmoid-like Smooth**, **Smooth**) manage tone curves and bright color rendering. **Match Camera** copies the look of the camera's own JPEG: see [Match the camera's JPEG](#match-the-cameras-jpeg). Color Balance RGB looks (**Standard**, **Natural Skin**, **Vibrant Colors**, **Legacy**) add colorfulness. Non-raw files (JPEGs, TIFFs) show Color Balance RGB looks only.
- **My Presets**: Your own AgX presets. A preset you save from the **AgX** module's preset menu in Advanced mode appears here automatically after you open a photo. If you change or delete that preset in Advanced mode, **My Presets** follows.
- **Load AgX Preset**: Import custom `.dtpreset` or `.dtstyle` AgX presets from darktable or file. They also appear in the **AgX** module's preset menu in Advanced mode.
- **Delete AgX Preset**: Remove presets you loaded with **Load AgX Preset**. Delete a preset saved in Advanced mode from the **AgX** module's preset menu.

If you delete the preset that new raw photos use, new raw photos go back to **AgX Default**. Photos already edited with a deleted preset keep their look.

### Match the camera's JPEG

Start a RAW photo from the look the camera gave its own JPEG.

1. Open a RAW photo.
2. In **Basic**, set **Profile** to **Match Camera**. After a second or two, the
   photo takes on the brightness, contrast and colors of the camera's JPEG.
3. Adjust the photo as usual. The sliders do not move when you match, so each
   one starts from the matched look.

To leave the match, choose another profile. Your slider changes stay. The photo
remembers its match, so choosing **Match Camera** again brings back the same look.

- **Which JPEG:** Immage uses the JPEG beside the RAW when the camera saved both,
  such as `IMG_1.JPG` beside `IMG_1.ORF`. Otherwise it uses the preview inside
  the RAW. If neither shows the same picture, the photo does not change.
- **Copying to other photos:** Each photo is matched to its own JPEG. A change you
  made to AgX on top of the match is added to each photo's match. If you also copy
  **Treatment**, each photo gets the **Color** or **B&W** you copied. Presets do not
  keep changes to **Black Relative Exposure** and **White Relative Exposure**.
- **Black and white JPEGs:** Immage sets **Treatment** to **B&W** and matches the
  tones. Set **Treatment** back to **Color** to see the photo in color.
- **Highlights and shadows:** The RAW keeps its full range. Use **Highlights** and
  **Shadows** to bring back detail that the JPEG lost.
- **Auto:** **Auto** in **Tone** sets the sliders and keeps the matched look.
- **Several photos:** Copy **Profile** to other photos, or save it in a preset.
  Each photo is matched to its own JPEG. A photo without one keeps its profile.
- **New RAW photos:** To start each new RAW photo this way, set **Profile** in
  [Preferences › New Photos](preferences.md#new-photos).

The match is close, not exact. Effects that change only part of the picture, such
as the camera's shadow recovery, sharpening and vignetting, are not copied.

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

1. Open **Adjustments**, expand **Basic**, and select the **Look** tab under **Treatment**. The **Look** pad opens below the tab.
2. Look at the pad. It shows your whole photo, and each place on the pad has the look you get when the dot is there. A photo of another shape than the pad leaves empty bars, and you can drag the dot there too. The looks change gradually across the pad: the top left is the brightest and softest, and the bottom right is the darkest and sharpest. When you open a photo, the pad first shows the photo without the looks. The looks then fill in, starting with the parts around the dot. While it fills in, **Preparing live preview** at the bottom of the pad counts the nine looks. Moving a slider does not fill the pad in again, so the pad's pictures can differ a little from the photo after you change other sliders. A new crop, rotation, **Treatment**, **Profile** or **Strength** fills it in again.
3. Drag the dot toward the look you want. Up is **Bright**, down is **Dark**, right is **Sharp** and left is **Soft**. For a bright, clear landscape, drag up and to the right. A few seconds after the pad has filled in, the photo follows the dot smoothly as you drag. Before that, and after you move another slider, the photo updates at each move of the dot. This can be slower on a computer without a GPU. Release the dot to see the exact look. The preview stays in place until the finished photo is ready.
4. Check the photo. A line from the center of the pad to the dot shows how far you pulled, and the dashed lines mark the center. The labels around the pad show the amount, for example **Bright 62** and **Sharp 30**.
5. If the corners are too strong or not strong enough for this photo, drag **Strength** under the pad. At 100% the pad has its normal effect. Lower it toward 50% for a gentler look, or raise it up to 200% for a bolder one. The pad's surface fills in again at the new strength.

Moves near the center are subtle, and the corners are strong. Hold **⌥** (Option) while you drag to move the dot a fifth as far. With the pad selected, the arrow keys move the dot by 1, and **Shift**+arrow keys by 10. Double-click the pad, or press **Delete**, to go back to the center. To undo the whole look, click **Reset** under the pad. **Reset** moves the dot back to the center, sets **Strength** back to 100%, and sets the **Main colors** squares back to where they were before you changed them. A color slider you changed yourself afterwards, in **HSL / Color** or by resetting the photo, stays as it is.

The **Sliders** tab shows Basic without the pad and **Main colors**. The pad's edit still applies there: a note under the tabs names it, and **Show** opens the **Look** tab. Immage remembers the tab you last used.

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

Adjust **Hue** (0–359°), **Saturation** (0–100), and **Luminance** for **Shadows**, **Midtones**, **Highlights**, and **Global**. Switch between the **3-Way**, **Global**, **Sliders**, and **Mood** views. Double-click wheels to reset saturation. Immage remembers the view you last used.

![Color Grading, 3-Way view, with the shadows toward teal and the highlights toward orange](images/color-grading.png)
<!-- screenshot: Color Grading, 3-Way view, warm highlights and cool shadows set -->

### Set the mood of a photo

Make the colors of a photo richer or quieter, and its tones lighter or deeper, by moving one dot.

1. Expand **Color Grading** and select the **Mood** tab.
2. Look at the pad. Like the [Look pad](#give-a-photo-more-punch-with-the-look-pad), it shows your photo as each part of the pad would make it look. Left is **Rich**, right is **Muted**, up is **Airy** and down is **Deep**. The pad has the same shape as the Look pad. A landscape photo fills it, and a portrait photo sits in the center with empty bars at its sides. The bars are part of the pad, and you can drag the dot there too. The pad's picture stays still while you use the balls, the light and Color harmony. Watch the photo to see those changes.
3. Drag the dot toward the mood you want. For a quiet, film-like street photo, drag right and down. The dot snaps to the center lines, so you can move along one axis only.
4. Release the dot. The finished photo replaces the live preview as soon as it is ready. The text under the pad shows the amounts as you drag, for example **Muted 40 · Deep 20**.

The center of the pad changes nothing. **Rich** adds less color to skin tones, so faces stay natural. **Muted** never turns a color fully gray, but it mutes skin too. To keep a face's color while you mute, keep its color or pick the subject (see below). **Deep** darkens the shadows without crushing them to black. **Airy** lifts the shadows and softens the contrast.

With the pad selected, the arrow keys move the dot by 1, and **Shift**+arrow keys by 10. Double-click the pad to go back to the center. **Start over** removes the whole mood: the pad, the colors, **Black**, **White**, the color harmony and the subject.

The **3-Way**, **Global** and **Sliders** views show the wheels without the pad. The mood still applies there: a note names it, and **Show Mood** opens the **Mood** tab. A dot on the **Mood** tab shows that a mood is in use.

### Keep or change one color in the mood

Under the pad, the photo's five largest colors are shown as balls. Area counts most, and a saturated color counts a little more than a pale one of the same size. A color that covers less than about 2% of the photo gets no ball. Each ball's size shows how strong that color is in the current mood.

- **Change a color**: drag a ball up for a stronger color, or down for a weaker one. Drag it sideways to shift its tint.
- **Keep a color while muting**: click a ball. A ring marks a kept color. When the dot is in the left part of the pad, Immage moves it to **Muted 70**, so that the rest of the photo is muted and the kept color stands out. Click the ball again to let the color go. You can keep up to two colors.
- **Keep a color that has no ball**: click the target button at the end of the row, then click that color in the photo.
- **Black** and **White**: drag up to make the black or white point deeper or brighter, and sideways to make it warmer or cooler.

Double-click a ball to set it back. With a ball selected, the arrow keys change it, **Enter** keeps its color, and **Delete** sets it back.

### Match colors with a harmony rule

Choose one main color, and let Immage find the colors that go with it.

1. In the **Mood** tab, find **Color harmony** under the color balls.
2. Click **Match photo**. Immage chooses a rule and a primary color from the photo's own colors. To choose the primary color yourself, click the eyedropper, then click that color in the photo, for example a face or a red coat.
3. Choose a rule:
   - **Complementary**: the color opposite the primary color. Skin pairs with teal and blue, and red pairs with cyan.
   - **Split**: two colors on either side of the opposite color. This is softer than **Complementary**.
   - **Analogous**: the colors next to the primary color. The whole photo leans toward one warm or cool family.
4. Look at the wheel. The large dot is the primary color, and the small dots are its partner colors. Drag the large dot to turn all the colors together. Drag a small dot to move a partner color: for **Complementary** it turns the partner, for example from blue toward teal, and for **Split** and **Analogous** it opens or closes the pair.
5. Drag **Amount** to set how strong the harmony is. Drag **Balance** to the right to favor the primary color, or to the left to favor the partner colors. For example, in a desert photo with a blue sky, drag **Balance** to the left to make the orange earth quieter and keep the blue.

The partner colors tint the shadows and midtones, and the primary color tints the highlights. Colors that are in neither family are muted, and shift a little toward the nearest harmony color. When a subject is picked, the tint applies only to the area around the subject, so faces keep their color. Select **Off** to remove the harmony. With a dot selected, the arrow keys turn it by 2 degrees, and **Shift**+arrow keys by 10.

### Light the subject

Make the subject stand out by giving it more light than the area around it.

1. In the **Mood** tab, click **Pick subject**, then click the subject in the photo. An AI model finds the subject, and its outline shows for a moment. The first time, Immage asks to download the **Select Object** model.
2. If the selection is too small or too large, click **−** or **+**. Each click selects a smaller part, such as a face, or a larger piece, such as the whole person. To add another object, click **Add**, then click it in the photo.
3. Drag **Light on subject** to the right. The subject gets brighter, and the area around it gets a little darker.

When a subject is picked, **Subject keeps its own color** is on: muting applies to the area around the subject, and the subject keeps its colors. Turn it off to mute the whole photo. To remove the subject, click **×**. Clicking **Pick again** replaces the subject.

If a photo opens with **Pick subject** where you had picked one, its edit was saved without the subject: pick it again.

The subject is not listed in the **Masks** panel. **Copy Settings** does not copy it: pick the subject again on each photo.

### What to know about Mood

- Mood works after the tone mapper, on top of the wheels, **HSL / Color** and the sliders. It never changes their values.
- Mood measures the photo's colors and tones the first time you change it. If you later change the exposure or white balance a lot, click **Start over** to measure again.
- **Copy Settings** copies Mood as **Mood**. On each photo you paste to, Immage measures that photo again and gives each ball the strength of the copied ball nearest its color. The subject is not pasted.
- **Basic** › **Look** › **Main colors** is a separate tool. It changes the **HSL / Color** sliders, and Mood does not.

## Detail

Enable **Detail loupe** in **Preferences › General › Workspace** for 100% preview during adjustments.
- **AI Denoise**: removes noise with an AI model. See [AI Denoise](#ai-denoise).
- **Profiled Denoise**: **Luminance**, **Color**, **Detail** controls (Detail on raws only), using darktable's noise profile for the camera.
- **Sharpening**: **Amount**, **Radius**, **Threshold** (or **Amount**, **Radius**, **Sensitivity** for diffuse or sharpen). **Masking** isolates edges (`⌥-drag` to preview).

### AI Denoise

Reduce noise in a RAW photo and save the result beside the original.

1. Open the RAW and choose **Denoise…** in **Detail**.
2. Drag on the small photo to preview a noisy area. Adjust **Amount**, then
   hold the preview to compare it with the original, or choose **Split** below
   the preview and drag the divider.
3. If you see blotches of color, raise **Color noise** until they fade.
4. If fine texture looks too smooth, raise **Detail**. To adjust sharpening,
   open **Sharpening**. Immage remembers if it is open. See
   [Detail and Sharpening](#detail-and-sharpening).
5. Click **Denoise**. Find the DNG beside the RAW or on top of its
   [stack](library.md#rawjpeg-pairs). Denoising may wait for exports to finish.

For Bayer and Fujifilm X-Trans RAWs, AI Denoise and
[generative removal](heal.md#generative-removal) use the same
`<name>-enhanced.dng`. The first enhancement copies the RAW’s
edits to the DNG, with the **Color noise** and **Sharpening** you set here. Both
are also saved on the RAW. **Cancel** leaves the photo as it was. Later
enhancements keep the DNG’s own edits, masks and
rating. Other supported RAWs keep their separate denoised DNGs.

For a very noisy photo, such as ISO 12800 and up, start with **Amount** 100,
**Color noise** 50 and **Detail** 0. Lower **Amount** only if you want to keep
some grain.

<a id="more-controls"></a>

#### Detail and Sharpening

- **Detail** (0–100, default 0): gives back fine texture, such as fabric and
  hair. It also brings back noise, so keep it at or below 15 in very noisy
  photos.
- **Sharpening**: the same sliders as in the **Detail** panel. Hold ⌥ (Alt on
  Windows and Linux) while you drag **Masking** to see where the photo is sharpened. White
  areas are sharpened, and black areas are not. With the other sliders, ⌥ shows
  the preview in gray. Some cameras have no mask preview for a DNG file, and
  the dialog says so.

### When to denoise

For a noisy photo, such as one shot at high ISO, use AI Denoise before your
other edits. Sharpening, texture and brighter shadows are easier to judge when
the noise is gone.

- **DNG file** (the default): denoise first, then edit the DNG. The first
  enhancement copies the edits you already made on the RAW. After that, the RAW
  and the DNG have separate edits.
- **In place**: turn it on early and keep editing while Immage prepares the
  photo. The result is the same if you turn it on later.
- **Photo with removals in place**: use [Denoise in place](#denoise-in-place). A
  denoised DNG keeps the original grain in the filled areas.

Use **Profiled Denoise** at any time. Zoom to 100% to judge it together with
**Sharpening**.

### Change or undo AI Denoise

1. Open the enhanced DNG and choose **Denoise…** in **Detail**. The dialog
   shows the saved **Amount**, **Detail** and **Color noise**, with the same preview. Hold the
   preview to see the photo without the denoise.
2. Set a new **Amount** or **Detail** and click **Denoise**, or click **Undo Denoise**.
   Immage updates the DNG and reapplies any existing removals. Keep the
   original beside the DNG for this step.
3. If denoise is the last enhancement, Immage offers to move the DNG and
   its edits to the Trash. Cancel to keep the DNG as it is.

### Denoise in place

Remove noise as an edit on the photo, without a new file.

**darktable and other apps cannot show this edit.** They open the photo with
its noise. If you save the photo in darktable, AI Denoise is removed from its
edits. Use a DNG file for a photo you share with other apps.

1. In **Preferences › General › Workspace**, find **AI Denoise and Generative
   remove** and select **In place**. Read the message, then select **Turn on in
   place**. This applies to all photos until you select **DNG file** again, and
   to [Generative remove](heal.md#remove-in-place) too.
2. Open a photo and turn on **Enable** under **AI Denoise** in **Detail**, or
   choose **Denoise…** to set **Amount**, **Color noise** and the other sliders
   in the preview first, as for a [DNG file](#ai-denoise), and click **Denoise**.
3. Immage prepares the photo in the background, and you can keep editing. If you are
   zoomed in, the part in view is denoised first. The line under the switch says **Denoise applied** when the whole photo is done.
4. To change the result later, move **Amount**, **Detail** and **Color noise** in the panel. The
   photo changes at once. Turn **Enable** off and on again to compare or disable it.

Preparing runs once for each photo. It can take several minutes on a computer
without a fast graphics card. Select **Stop** to end it, and **Prepare** to start
it again. If you open another photo that needs preparing, Immage prepares that
one first.

#### In-place controls

- **Amount** (0–100, default 100): how much of the denoising to apply. Lower it to keep some grain.
- **Detail** (0–100, default 0): gives back fine texture, such as fabric and hair. In very noisy photos it also brings back noise.
- **Color noise** (0–100, default 0): evens out the color blotches left after the denoise. A denoised DNG has this slider in **Detail** too. darktable and other apps based on it show this part of the edit.
- **Profiled Denoise**: turn it off unless you want both.

#### What to know about in place

- The edit is saved, copied, pasted and undone like any other edit.
- **AI Denoise…** on photos selected in the grid opens the same preview, without **Sharpening**, and puts the edit on each photo.
- An export or print prepares the photo first if needed, so the denoise is never left out.
- While **DNG file** is selected, Immage asks before a paste or preset puts this
  edit on a photo. Select **Paste without it** to leave the edit out. A preset
  for new photos leaves it out without asking.
- A photo that already has the edit keeps it when you select **DNG file**. Its
  switch and sliders stay visible, so you can turn it off.
- JPEGs and other non-RAW photos can be denoised in place. A RAW gives a better
  result. Floating-point images are not supported.
- Bayer and Fujifilm X-Trans RAWs are supported. Other sensors show **Not
  available for this camera's sensor**.
- The first use downloads a model: 55 MB for non-RAW photos, 10 MB more for Fujifilm RAWs.
- Prepared photos use space in Immage's cache, about 80 MB for a 40 MP RAW
  and 240 MB for a 40 MP JPEG or other non-RAW photo. Set the limit in **Preferences › Performance › Cache**.

#### In place with other enhancements

- **Generative removal in place**: the photo keeps both edits. After a removal
  or its undo, Immage prepares the photo again.
- **Generative removal to a DNG**: the removal preview shows the photo without
  the in-place denoise. The DNG it saves keeps the edit, and Immage prepares the
  DNG when you open it.
- **Denoise to a DNG**: the DNG's own pixels are denoised, so Immage turns
  the in-place edit off on the DNG. The RAW keeps its edit. A DNG made from a
  photo with [removals in place](heal.md#remove-in-place) keeps the original
  grain in the filled areas.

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
