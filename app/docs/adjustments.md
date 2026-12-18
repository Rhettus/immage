# Adjustments

The **Adjustments** panel holds the familiar develop panels, in their
usual order and with their usual slider names. Each slider drives one of darktable's
modules; hover over a slider's row to see which ("darktable: …").

**If you've used another editor:** the sliders behave as you expect, and
most have the usual range. Where Immage differs, this page says so. There
is no process version to choose: the tone mapper, AgX, plays that part.

<a href="images/adjustments-basic.png"><img src="images/adjustments-basic.png" width="280" alt="The Adjustments panel with the histogram and expanded Basic controls for Profile, Treatment, White Balance, Tone and Presence"></a>

## Working with sliders

- **Drag** a slider, or click on its track to jump it there; the photo
  follows either way. Hold **Shift** while dragging for fine adjustments at a
  tenth of normal speed, or drag with the right mouse button for the same
  fine adjustment, as in darktable.
- **Command+click (macOS) or Ctrl+click (Windows/Linux)** on any slider row whose
  darktable module is active on the photo switches to Advanced mode and opens,
  scrolls to, and highlights that module card. Hovering a slider whose module
  can be opened shows a tooltip hint.
- **Double-click** the slider or its name to reset it.
- **Double-click the number** to type a value; Enter sets it, Esc cancels.
- **Scroll** over a slider to nudge it, if **Scroll adjusts sliders** is
  on in **Preferences › General**. It is off by default, so scrolling just
  scrolls the panel.
- **Hold ⌥ while dragging** some sliders to see what they affect: the
  sharpening and noise sliders show the photo in gray, and
  their masking sliders show where they act.
- While you drag most sliders, the photo renders at half size so it can keep up, and
  sharpens when you let go. Grain, Texture and Sharpening also wait until
  you let go, unless they are what you are dragging. **Preview** in
  Preferences sets how far this goes: Quality turns it off, Performance
  goes further.

**Panels:** click a panel's title to open it. With **Focus mode** on (the
default), opening one closes the others; ⌥-click opens one alongside.
Opening a photo shows Adjustments with only Basic open. The buttons in the
panel's head collapse or expand them all. **Reset all** asks before restoring
the photo’s default adjustments (⌘Z undoes it). See [Reset all](history-and-sync.md#reset-all).

**Preset rows:** some sections have a row of swatches or buttons, such as
the B&W filters or the grain amounts. Hover over one to preview it on the
photo, rendered at the size the photo is shown (up to 3200 pixels on the
long edge) so grain previews as sharp as it will be; click to apply it.

## Adjust mode

Adjust mode lets you change the main sliders from the keyboard and mouse
wheel while you keep your eyes on the photo. It is available in Simple
editing, with a photo open.

Press `` ` `` (backquote), or click the sliders button in the right panel's
toolbar beside the fold-all and reset-all buttons, to turn it on or off. A
bar appears at the bottom edge of the photo showing the picked slider and
its value.

**Pick a slider** with a single letter: E Exposure, C Contrast, H
Highlights, S Shadows, W Whites, B Blacks, T Temp, N Tint, V Vibrance, A
Saturation, L Clarity, X Texture, D Dehaze. While the mode is on, these
letters replace their usual shortcuts; other keys keep working. The letters
cannot be reassigned. With the panel open, the picked slider is outlined
and scrolled into view.

**Change it** with the mouse wheel over the photo or the Up and Down
arrows, one step at a time: 0.1 EV for Exposure, 5 for the other sliders,
and for Temp a hundredth of its slider. Hold Shift for a tenth of a step;
Page Up and Page Down move ten steps. To set an exact value, type digits (with . or ,
and a leading - for a negative), then press Enter. Backspace resets the
slider to its default. Esc cancels a typed value; a second Esc leaves the
mode. A run of wheel or arrow changes is one step in Undo.

With no slider picked, the digits rate photos as usual. Left and Right
still move to the previous or next photo and keep the mode and the picked
slider. Ctrl-scroll and pinch still zoom.

A slider that does not apply to the photo, such as a raw-only slider on a
JPEG, or one handled by a Negative conversion or film simulation, shows
"not available for this photo".

The mode turns itself off when you open crop, heal, masks, zones, compare,
full screen preview, the white balance picker, the grid or Advanced editing
mode.

## Basic

### Make a first tonal adjustment

1. Open **Adjustments** and expand **Basic**.
2. Select **Auto** in **Tone** for a starting exposure and tonal range.
3. Refine **Exposure**, **Highlights**, **Shadows**, **Whites** or **Blacks**
   while watching the photo. Double-click a slider to reset it.
4. Set **Treatment** to **B&W** for a monochrome edit, or adjust **Presence**
   for color, texture and local contrast.

Use the sections below to look up what each control changes and where a tool
offers an alternate curve or module.

**Profile**: the color look a raw starts with. The first group is AgX's
own looks, which change how colors brighten toward white and the shape of
the tone curve: **AgX Default**, **Unmodified Primaries**, **Blender**,
**Blender Punchy**, **Sigmoid-like**, **Sigmoid-like Smooth** and
**Smooth**. Contrast, Whites and Saturation work from the look's own
values. The second group is darktable's color balance rgb: **Standard**,
**Natural Skin**, **Vibrant Colors** and **Legacy**, which add
colorfulness on top of AgX Default. New raws get the profile set in
Preferences (AgX Default unless you change it). Already tone-mapped photos
such as JPEGs, PNGs and 8/16-bit TIFFs do not enable AgX or any other tone
mapper: their Profile menu offers **None** and the Color Balance RGB looks
only.

In Simple mode, at most one tone mapper is active on a raw photo. Choosing
an AgX profile on a raw that uses Sigmoid, Filmic rgb or Base curve switches
to AgX and turns the previous tone mapper off.

Choose **Load AgX Preset** below the spacer at the bottom of Profile to bring in your own AgX
presets. Open a photo first. The dialog lists user presets from darktable's
standard configuration folder; **From darktable** refreshes that list.
Alternatively, choose **From file…** and open an exported darktable
`.dtpreset` or `.dtstyle` file. Only AgX settings are imported from a style;
other modules and blending settings are excluded. Compatible older AgX
presets are converted by the bundled darktable engine. Check the presets you want
and click **Add**. The first added preset is applied to the open photo.

Added presets appear under **My Presets** and remain available after restarting
Immage. Duplicate names get a numbered suffix. Selecting one switches to AgX,
loads its curve, color look and black/white relative exposure, and keeps your
other adjustments. Contrast, Whites, Blacks and Saturation work from the
preset's values. You can also choose an imported profile in Preferences as
the default for new raw photos. If darktable uses a custom configuration
folder, export the preset from darktable and use **From file…**.

**Delete AgX Preset**, directly below **Load AgX Preset**, opens a list of
presets you imported. Check the ones to remove and click **Delete**. Built-in
AgX and Color Balance RGB profiles cannot be deleted. The action is disabled
when there are no user-loaded presets. Deletion removes the entries from
**My Presets** and from the new-raw default choices, and leaves photos already
using them unchanged. An applied deleted preset is labelled **(deleted)** on
that photo. If a selected preset is the default for new raws, choose a replacement in the
delete dialog before **Delete** becomes available. Presets selected for deletion
are excluded from that menu. The replacement is saved for new raw photos.
Deleting a preset in Immage does not delete it from darktable or its source file.

**Treatment**: **Color** or **B&W**. Black and white swaps **HSL / Color**
for **B&W Mix**.

**White Balance** (darktable's color calibration)

- **Temp**: 2000-25000 K. **Tint**: -150 to +150. Both start **As Shot**,
  and double-click goes back to it.
- A note under the section, "white balance comes from the white balance
  module, with color calibration off", means the photo's white balance is set
  by the white balance module (as in Advanced mode, or an edit from darktable
  with a setting such as As shot or a camera preset) and not by color
  calibration. Temp and Tint turn color calibration on, which adapts the colors
  again on top of it. For darktable's usual setup, choose Camera reference or
  check Prepare data for color calibration in the Advanced white balance card,
  or turn color calibration on.
- The eyedropper (W) stays active for repeated picks: click something that
  should be gray, see the result, then try another spot. An approximate
  temperature follows the pointer, and the pointer becomes a pipette over the
  photo. It refuses a clipped or black spot. If you change another setting while
  a pick is still settling, the newer setting wins and the pick stops settling.
  Click the eyedropper again, click outside the photo, or press Esc to stop.
- The **WB** menu has **As Shot**, **Auto**, **Daylight**, **Cloudy**,
  **Shade**, **Tungsten**, **Fluorescent** and **Flash**.
- **Auto** judges the light by the brightest unclipped parts of the photo.
  When the camera set its own white balance, Auto trusts it and only nudges
  it, so a sunset or a field of green keeps its color.
- To run Auto on several photos, choose **Auto on Paste** in
  [Copy Settings](history-and-sync.md#copying-settings-to-other-photos), select
  the destinations, and paste.

**Tone**

- **Auto**: sets Exposure, then Contrast, Highlights, Shadows, Whites and
  Blacks from the photo. It brightens a dark photo only until its bright
  parts are well placed, and darkens a bright one only until its shadows
  are, so a night scene stays dark and snow or a sunny beach stays bright.
  Such a scene also keeps its shadows unlifted, or its highlights and
  blacks untouched. A photo with nothing dark in it, such as a plane
  against clear sky, keeps its blacks too, rather than its sky being
  darkened. A flat photo gets only a moderate Contrast boost, since
  Whites and Blacks already widen its tones. Under AgX it also sets AgX's
  range, except with Film Simulation or a converted negative, which turn
  AgX off.
- **Exposure**: -5 to +5 stops.
- **Contrast**, **Highlights**, **Shadows**, **Whites**, **Blacks**: -100 to
  +100. On raw photos with a tone mapper, Whites moves the top of the tone
  mapper's curve (and under AgX also brightens or darkens the brightest tones
  ahead of it). Blacks uses **exposure** by default to move the black point
  consistently across Exposure settings. You can choose AgX (or sigmoid)
  for Blacks in Preferences › Modules. On JPEGs, PNGs, 8/16-bit TIFFs and other photos without a tone
  mapper, Basic remaps these controls to the same non-tone-mapper modules used
  by masks: Contrast and Saturation use **color balance rgb** (with contrast
  equalizer and saturation curve still available), Whites uses **color balance
  rgb** highlights brilliance, and Blacks uses **exposure**. No Simple slider
  enables a tone mapper on an already tone-mapped photo.
- **Highlight Brilliance** (AgX only, among Basic's More controls),
  0% to 200%, sets how much of that brightening Whites adds; 100% is the
  usual amount.
  Lower it when bright areas such as snow or clouds clip as you raise
  Exposure or Whites: at 0% Whites only reshapes the top of the curve, so
  you can brighten further before anything reaches pure white.

**Presence**

- **Texture**: fine detail; negative values smooth it.
- **Clarity**: midtone contrast.
- **Dehaze**: removes haze; negative values add it.
- **Vibrance** and **Saturation**.

Clarity and Texture run on **contrast & texture** by default, where each
shows **Medium details** and **Fine details** (-1 to 5) instead of a single
slider; choose local contrast or diffuse or sharpen in Preferences › Modules
for the slider.
Each panel with more controls has a sliders icon, **More controls**, in its
title row. It is off by default and blends into the title; click it to show the
panel's extra settings inline, and click again to hide them. Each panel
remembers its setting. A dot on the icon means a hidden setting has been
changed. The icon is only in Simple [editing mode](advanced-mode.md).

To see what one panel does, press and hold the eye icon in its title row,
beside the arrow that folds the panel (and right of More controls, where the
panel has it):
the photo shows that panel's controls at their defaults, and letting go
brings your adjustments back. The sliders stay where they are, and nothing
changes in the photo's edit. Other panels, masks, healing and the look stay
on. With the icon focused, holding Space or Enter does the same. The eye is
dimmed while the panel has no adjustments, and it is only in Simple editing
mode. Tone Curve's eye includes the point curve, and the Effects eye includes
the vignette's center. Module choices and the crop are kept.
For Clarity and Texture these are Coarse details (-1 to 5), Base detail level
(1–15), Halo control (-10 to 10), Noise bias (0–1), and Shadows and Highlights
(-5 to 5). Clarity and Texture use separate instances, including on masks.
Each set of detail sliders sits in a shaded box headed Clarity or Texture,
with the sliders named without that prefix; Base detail level and the
settings after it are set a little apart from the three detail bands.

## Contrast equalizer

Choose **Custom**, then **Global › Contrast › contrast equalizer** in Preferences › Modules
for a photo whose Contrast has not been edited. In Basic, a graph replaces
the Contrast slider. It adjusts detail by spatial scale rather than tonal range.

Select **Luminance**, **Chroma**, **Edges**, **Luminance noise** or **Chroma
noise**. Each channel has six points, from **Coarse** on the left to **Fine**
on the right, each drawn whole even at the graph's edge. Click near a point
and drag vertically to change that band.
Pull up to boost, down to reduce; the noise channels set noise thresholds.
Click or Tab to a point and use Up/Down to adjust it, or Home to restore its neutral
value. **Reset** restores all five channels. To use the graph inside masks,
choose **Masks › Contrast › contrast equalizer** in the same preferences tab.
Global and mask choices are independent, so global Contrast can use AgX while
masks use the equalizer. Existing adjustments keep their selected module. A green dot on a tool's module icon means another module of that tool also holds adjustments, such as Contrast edited on AgX and then moved to the contrast equalizer, which hides that slider and leaves the edit behind. Open the menu: a green dot marks every module that has adjustments. Modules that share one slider, such as AgX and color balance rgb for Contrast, take the value with you when you switch, so they leave no dot.

## Saturation curve

Choose **Custom**, then **Global › Saturation › saturation curve** in
Preferences › Modules for a photo whose Saturation has not been edited. In
Basic's Presence, a curve replaces the Saturation slider. It changes colors
by how saturated they already are: across the graph, from **Muted** on the
left to **Saturated** on the right; up from the middle line adds,
down takes away. A curve that falls to the right lifts muted colors more
than vivid ones, much as Vibrance does; one that rises does the opposite.

Select **Saturation** or **Brilliance**. Saturation's curve sets how much
saturation each color gets, from none at the bottom to twice its own at the
top. Brilliance's lightens or darkens colors, by the same measure, while
keeping their saturation. Click to add a point (up to 20), drag to move one,
and double-click a point or drag it off the graph to remove it; the end
points stay. **Reset** flattens both curves. To use the curve inside masks,
choose **Masks › Saturation › saturation curve**. Uses darktable's
saturation curve module.

## Tone Curve

Two modes, switched at the top of the panel:

- **Point**: click the curve to add a point (up to 20), drag to move it,
  and double-click it or drag it off the graph to remove it. **RGB** is the
  main curve; **R**, **G** and **B** adjust one channel.
- **Parametric**: **Whites**, **Highlights**, **Midtones**, **Shadows**
  and **Blacks** sliders, named as in Basic, each bending the curve in its
  own band of tones. Three **Split Points** move the borders between the
  bands; Midtones spans the two around the middle split.

The graph shows the histogram behind the curve. Hover over the photo to
see where a pixel sits on the curve. A curve drawn in darktable shows a
note; moving a slider replaces it.

![The point curve with a gentle S and the probe marker](images/tone-curve.png)
<!-- screenshot: Tone Curve in Point mode, RGB, an S curve, pointer over the photo showing the probe chip -->

## HSL / Color

**Hue**, **Saturation**, **Luminance**, and **Custom** tabs.

- **Hue**, **Saturation**, and **Luminance** tabs, each with eight bands:
  **Red**, **Orange**, **Yellow**, **Green**, **Aqua**, **Blue**, **Purple**
  and **Magenta**. Hue moves each band up to 30° either way. Saturation at
  -100 turns its color gray. Luminance changes vivid colors the most and
  leaves pale ones nearly as they were.
- **Custom** tab: Click **+** to pick any number of colors directly from the
  photo by clicking a point or dragging a box to average an area. Each picked
  color has independent controls for **Hue** (±30° fine control),
  **Saturation**, **Lightness**, and **Uniformity** (which smooths hue and
  tonal variation within the color range, such as uneven sky blues or skin
  tones). Each picked color includes a **Range** section with a **Re-pick**
  eyedropper and a live yellow range overlay (hover over Range, click the eye
  icon, or press `Shift+O`), supporting Color mode (Hue, Hue Range, Minimum
  Chroma, and Smoothness sliders) or Custom parametric channels. Picked
  colors can be temporarily hidden for comparison, reset, or removed.

Each band acts most on its own color and fades out toward the bands
either side. Blue and Purple sit close together, so each
also reaches part of the other's colors.

A photo whose HSL was set in darktable, or in Immage before 0.37.0, can
open with a band's setting spread over its neighbors' sliders, or past
the end of a slider. It looks as it did; moving a slider carries on from
there. Custom colors are saved compatibly with darktable, included in
Undo/Redo, Copy/Paste Settings (under HSL and Masks), and Develop Presets,
and are automatically disabled in B&W mode.

Hover over the photo: the panel's title shows the color under the pointer,
and its band's sliders glow. Uses darktable's color equalizer.

## B&W Mix

Shown instead of HSL / Color when **Treatment** is **B&W**. The same eight
bands set how light each color turns in gray.

- **Auto** mixes from the photo's own colors, so colors that would merge
  into one gray stay apart.
- The filter swatches, **None**, **Red**, **Orange**, **Yellow**, **Green**
  and **Blue**, work like a colored filter on black and white film. Hover
  to preview.

For working on black and white tones as zones, see [Zone
System](zone-system.md).

## Color Grading

**Shadows**, **Midtones**, **Highlights** and **Global**, each with a
**Hue** (0-359°), **Saturation** (0-100) and **Luminance**. Switch the view
between **3-Way**, **Global** and **Sliders**.

On a wheel, the angle is the hue and the distance from the middle is the
saturation. Drag the dot to see the change as you move. Undo restores both
values from before the drag, and Redo reapplies the final values. Double-click
a wheel to take its saturation back to 0.

![Color Grading, 3-Way view, with the shadows toward teal and the highlights toward orange](images/color-grading.png)
<!-- screenshot: Color Grading, 3-Way view, warm highlights and cool shadows set -->

## Detail

Enable **Detail loupe** in Preferences › General › Workspace for compact
100% previews above Detail and Presence (a mask's Presence group shows one
too). Their point pickers select the same area. Detail, noise reduction,
sharpening, Dehaze and grain drags, a mask's included, preview that area
directly. With the loupe off they keep the visible image at full preview
resolution; at Fit that is the settled preview's resolution, so a drag shows
the detail you get on release. Release updates the full visible view. Tone and
contrast controls retain whole-image previews.

**Sharpening** (darktable's sharpen, or diffuse or sharpen)

Sharpen as your last step. New raws start with it off. It runs on
darktable's sharpen unless [Preferences › Modules](preferences.md#modules)
picks diffuse or sharpen, and each shows its own sliders:

- sharpen:
  - **Amount**: 0-100; 0 is off.
  - **Radius**: 0.5-3 px (2 by default).
  - **Threshold**: 0-100 (5 by default). Leaves differences smaller than
    this alone, such as noise.
- diffuse or sharpen, which is slow to render: while it is on, Exposure,
  Blacks, Temp, Tint and the lens corrections take longer to update the
  photo.
  - **Amount**: 0-5; 0 is off.
  - **Radius**: 1-12 px (3 by default).
  - **Sensitivity**: 0-4.
- **Masking**, on either: 0-100. Sharpens only the edges as it rises;
  ⌥-drag shows where. Raws only.

#### AI Denoise

Choose **Denoise…**, set **Amount** (1–100), and select **Denoise**. The
dialog previews a 1:1 crop; hold the preview to compare the original, or drag
the small photo to choose another area. The model downloads on first use.

Immage creates `<name>_raw-denoise.dng` beside the RAW and runs the job in the
background. You can keep editing; progress appears at the lower left. Select
**Open** when it finishes. The new photo uses the RAW's edit from when you
started, with Profiled Denoise Luminance and Color set to 0. The RAW is not
changed. Run it again on the RAW to create `<name>_raw-denoise_1.dng`.

The DNG keeps the lens correction data the camera recorded in the RAW, so
**Embedded metadata** in **Lens Corrections** corrects it as it corrects the
RAW. For Fujifilm RAWs, the DNG's correction can differ from the RAW's by
about one pixel near the edges.

To denoise a selection, select RAWs in the Library grid, right-click and
choose **AI Denoise…**. Set one Amount for the selection. Immage processes
photos one at a time and reports progress and failures; each DNG keeps its
source photo's edits.

AI Denoise saves its DNG beside the RAW. For a RAW downloaded from Immich,
select [**Save local copy…**](immich.md#save-an-immich-raw-with-its-edits) to save
the RAW with its edits and open the denoise dialog for the copy. For a RAW in
a mapped Immich folder, choose **Denoise…** directly.

The DNG retains raw identification,
color calibration, sensor layout and camera orientation. Its data is stored
without loss; X-Trans and other non-Bayer DNGs contain a demosaiced image and
are larger than the source RAW. Run Denoise again to replace an older result
that cannot open.

**Profiled Denoise** (darktable's profiled denoise)

- **Luminance**, **Color** and **Detail**, 0-100. Detail keeps edges and
  texture out of the noise reduction (raws only). New raws start with
  it off, as darktable's AgX workflow adds it only where a photo needs it.

Raw-only sliders are grayed out on a JPEG.

## Lens Corrections

**Demosaic** (raws only) picks how darktable rebuilds full color from the
sensor's single-color pixels. **Method** lists the methods for the photo's
sensor, with darktable's default for it first, which a new photo starts on:

- Fujifilm X-Trans: **Markesteijn 1-pass** (default), **Markesteijn 3-pass**
  (finer detail and fewer color artifacts, slower to render), **Frequency
  domain chroma** and **VNG**.
- Other color raws (Bayer): **RCD** (default), **AMaZE**, **LMMSE** (for
  high-ISO photos), **PPG** and **VNG4**.

Raws with a single method (monochrome sensors, four-color Bayer) show only
it. A method chosen in Advanced mode that Simple does not list (the dual
methods, passthrough) shows by name until you pick another. The method
follows the photo's edits, so undo, copy and paste, presets and Reset
include it; pasted onto a photo with the other kind of sensor, it becomes
that photo's default.

**Defringe** removes color fringes using darktable's chromatic aberrations:
**Amount** sets strength and **Radius** sets its reach. Amount 0 switches it
off. This is separate from Remove Chromatic Aberration. A mask's Defringe
uses the same module.

- **Enable Profile Corrections**: corrects distortion and vignetting for
  the lens darktable detects (through the lensfun database). Immage bundles
  a current snapshot of that database, so recent cameras, including fixed-lens
  compacts like the Sony ZV-1, have profiles. The Windows and macOS builds always use it; on Linux, as in darktable,
  a lensfun database installed on the system is used instead (update it with
  `lensfun-update-data`). A camera or lens still missing from the database
  gets no correction.
- **Correction method**: always shown, so you can see which correction is
  in use. For a photo whose file carries no correction data of its own it
  reads **Lensfun database**, including when Preferences asks for Embedded
  metadata and the photo falls back to the database. For a photo whose file
  carries its own correction data: when the lensfun database has a profile for the camera and
  lens, a photo you have not corrected yet starts on **Lensfun database**, and
  enabling Lens Corrections uses it; darktable alone would use **Embedded
  metadata**. Choose **Embedded metadata** to use the file's correction
  instead; it is kept for that photo. A photo you already corrected keeps its
  method, and a photo with no lensfun profile stays on embedded. It is the
  same setting as the Correction method in the Advanced mode's Lens
  correction card, so a change made in either place shows in the other.
  Choosing **Embedded metadata** puts the **Lens** picker back to Auto, and
  picking a lens switches the method to Lensfun. Reset returns to the
  preferred method.
- **Lens**: **Auto** uses the lens matched from the photo's EXIF, shown
  beside it. When the database knows that lens only for other mounts or
  cameras, Auto says **no profile for this camera** and no profile
  correction is applied. Open the drop-down to pick another from the lensfun lenses that
  fit the camera. Lenses lensfun lists only for other mounts follow under
  **Other mounts** (see [Use a profile made for another mount](#use-a-profile-made-for-another-mount)).
  A camera that is not in the database lists every lens under **Other mounts**
  when Immage has a generic camera of its crop factor, else under the main
  list. Type in
  the search box at its top to filter; every word you type must appear in
  the lens's maker or name, in any order, so `12-32` finds the Panasonic
  12-32mm and `pana 12-32` narrows it to Panasonic. Up and Down move, Enter
  chooses and Esc closes. Choosing a lens uses its lensfun profile, even on a
  raw whose own embedded correction Auto would use. The choice follows the photo's edits: undo, copy
  and paste, presets and Reset include it. It needs Enable Profile
  Corrections to be on.
- **Remove Chromatic Aberration**: on by default.

The **Default** preset that new raws get turns profile corrections on.

### Use a profile made for another mount

Correct a lens that lensfun lists only for other mounts, such as a lens
used on an adapter.

1. Select **Adjust** in the tool rail and open **Lens Corrections**. Turn on
   **Enable Profile Corrections**.
2. Open the **Lens** drop-down and type part of the lens name in the search
   box.
3. Choose the lens under the **Other mounts** heading. The drop-down shows
   the lens name with **(other mount)**, and the picture updates.
4. Choose **Auto** to go back to the lens matched from the file.

Immage uses the profile with a generic camera of your camera's crop factor.
**Other mounts** lists only lenses with a profile measured on a sensor the
same size as yours or larger. A profile measured on a smaller sensor does not
cover the corners of your photo, so lensfun does not apply it. For example, a
lens measured only on APS-C is not listed for a full-frame photo. When lensfun
has several profiles for the same lens, Immage lists the lens once and uses
the profile that best fits your sensor. If lensfun has no generic camera near
your crop factor, the lens cannot be used this way.

**Hot Pixels** (raws only) replaces pixels much brighter than their
neighbors, the stuck or hot pixels of long exposures and high ISO, with
the brightest of those neighbors. It is off until **Remove Hot Pixels**
is turned on.

- **Strength**: how much brighter than its neighbors a pixel must be to
  count as hot. At 25 it must be 8 times brighter, at 100 twice as
  bright; higher finds more.
- **Threshold**: how bright a pixel must be to be checked at all; lower
  finds hot pixels in darker areas.

## Transform

Transform controls are now in the [Crop & Geometry panel](crop.md), alongside
crop, rotation and flip. Lens Corrections remains in Adjustments. Open **Crop
& Geometry** to use **Perspective correction** (Upright), the manual
perspective controls and **Rotate**.

**Upright** corrects the photo from its own straight lines, using
darktable's line detection and fit from its rotate and perspective module:

- **Auto**: levels the photo and makes vertical lines plumb. It corrects
  horizontal lines too when the photo has enough of them.
- **Level**: rotation only. The crop tool's **Auto** uses the same fit
  but sets Rotate instead.
- **Vertical**: level, with vertical lines made plumb.
- **Full**: level, with vertical and horizontal lines both corrected.
- **Guided**: drag along two to four lines that should be plumb or level.
  The photo is corrected after each guide. Drag a guide's end to move it,
  or select a guide and press Delete to remove it. Press **Done** or
  Escape to finish.
- **Off**: removes the Upright correction.

Auto, Level, Vertical and Full set the Manual sliders, including **Shear**, back to 0.
These modes also work on cropped photos and portraits, including photos turned
upright by the camera's orientation metadata. Detection uses the available
photo region; a photo without enough straight lines may still need Guided.

**Manual** adjusts on top of Upright:

- **Vertical** and **Horizontal**: correct converging lines.
- **Shear**: slants the photo sideways along its vertical and horizontal
  directions, from -100 to +100. Use it with **Vertical** or **Horizontal**
  to fix a facade that leans after keystone correction, or a skewed scan. A
  shear from an **Upright** mode stays; **Shear** adjusts on top of it.
- **Rotate**: -45° to +45°.
- **Aspect**: stretches the photo wider or taller, 0.5× to 2×.
- **Constrain crop**: on by default, automatically trims empty edges pulled in
  by rotation or perspective correction. Turn it off to see the complete
  transformed image with black borders and crop it manually.

A grid shows over the photo while a Transform slider moves or Guided is on,
and the crop guide hides while straightening or dragging a slider. Reset in
the **Crop & Geometry** panel restores the camera orientation and clears these
corrections and guides along with the crop.

**Straighten**: press its button in **Crop & Geometry**, then drag along a
line that should be level or upright. A signed angle beside the line shows the
rotation you will apply when you release. Holding ⇧ and dragging on the photo,
or dragging with the right mouse button, does the same without the button. See [Crop](crop.md) for the complete crop
workflow.

## Effects

**Post-Crop Vignetting**: **Amount**, **Midpoint**, **Roundness** and
**Feather**. While Effects is open and Amount isn't 0, guides on the photo
show the vignette. Drag the midpoint to move it, an edge to change the
feather, or the center to move the whole vignette.

**Grain**: **Amount** and **Size**, with **None**, **Low**, **Medium** and
**Heavy** swatches that show a sample of the grain.

## Tone mapper

How the scene's light is fitted to the screen isn't a slider in this
panel. Immage gives a photo opened for the first time darktable's **AgX**,
which keeps bright colors from going garish. A photo started under
darktable's Sigmoid, in darktable or an earlier Immage, keeps it.

See [Preferences](preferences.md).

Loupe rendering pauses while selecting or browsing photos in grid view and
refreshes when you return to the photo view.
