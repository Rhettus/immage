# Advanced mode

Advanced mode is for working with darktable's own modules. Turn it on with
the **Advanced mode** button (stacked cards) at the top of any right-hand rail panel, including Masks, left of
expand/collapse all; it is highlighted while Advanced is on, and clicking it
again goes back to **Simple**. [Preferences](preferences.md#general) > General
> **Editing mode** sets the same choice. Switching does not change the photo or
its edits. To inspect a control in Advanced, Command-click (macOS) or
Ctrl-click (Windows/Linux) its active slider row in Adjustments or Masks.
Immage opens and highlights the matching module card. Hover over a slider to
see whether it links to a module.

Edits made in Advanced that Simple's sliders cannot show, such as a second
instance of a module or a module Simple has no sliders for, keep rendering in
Simple. The stacked-cards button shows a green dot when the photo has active
Advanced module edits that Simple cannot show. Hover over the button or focus
it with the keyboard to see the module names in either editing mode. At the end of each Adjustments group that holds such edits, Simple shows
**N advanced edits here keep rendering**. Click it to open Editing mode in
Preferences. Modules that darktable turns on by itself and that you have not
changed are not counted.

To copy these edits to other photos, tick **Advanced modules** in Copy
Settings (see [History and sync](history-and-sync.md)).

In Advanced, the **Adjustments** panel looks like this:

- A **Search modules** box at the top, described below.
- The same groups as Simple (Basic, Tone Curve, HSL / Color, B&W, Color
  Grading, Detail, Lens, Transform and Effects), in the same order. They fold
  open and shut as in Simple, follow Focus mode, and Alt-click opens one alone.
  HSL / Color and B&W both show whether or not the photo is black and white,
  where Simple shows one or the other.
- A **Technical** group at the end, which exists only in Advanced.
- No **More controls** sliders icon; that icon is only in Simple.

To enter an exact value, double-click the number beside a slider, type the new
number and press Enter. Use the same units as the number shown: type 60 for
60%. Some sliders accept typed numbers past the ends of the track.

Pick-from-image and automatic actions on a card are small icon buttons: a
pipette picks from the photo, a wand runs an automatic adjustment, and a
spinner shows while one runs. The black, gray and white point pickers carry
a dot of their tone on the pipette. Hover over a button to see its name; the
steps below give each button by the name its tooltip shows, such as **Pick
black point from image** or **Auto tune levels**.

## Search modules

### Find and open a module

1. Select **Advanced mode** in the right-hand panel.
2. Type at least two characters in **Search modules**. Search by module name
   or by a setting, such as `lowpass` or `radius`.
3. Select a result. Immage opens its group and scrolls to the module card. If
   the photo does not use that module yet, selecting it adds the module.

Use the module order control when you need to change how enabled modules run.
The sections below are a reference to layout, cards and the available modules.

Type two or more characters to list the modules whose name matches, then
those with a setting whose name matches (for example `lowpass`, or `radius`
for the modules with a radius). Each row shows the module, its group and, for
a setting, the matching setting. A module appears once, with the first setting
that matched, and the list stops at about a dozen rows.

Use the arrow keys and **Enter**, or click a row. Escape clears the box, and a
click elsewhere closes the list. The group opens as a click on its title would
(Focus mode closes the others). If the module's card is shown, it opens, flashes
and scrolls into view. If not, the module is added as **Add module** would add
it, at its place in the group. For the tone mappers, which share one card, the
card switches to the one you picked.

A module darktable cannot apply to this photo is greyed out and cannot be
picked, as in Add module. With no photo open, every row is greyed out.

## Module order

The **Module order** button (up and down arrows) at the end of the module search
box opens the order the photo's enabled modules run in, from the top down. Each
row shows its position, module name and any instance label. Modules without an
Advanced editing card use their darktable name, or their operation identifier
if a name is unavailable. Moving a module can change the result. The order is
saved with the photo in its sidecar, like other edits.

Drag a module by its grip to move it. While you drag, a line shows where it can
go, and rows it cannot pass are dimmed. Or select a row and press **Alt+Up** or
**Alt+Down** to move it one place. Locked rows, marked with a lock icon, cannot
move. darktable keeps some modules in place, and mask and look adjustments are
placed by the Masks and Looks tools, so their rows say which one manages them.

**Apply** sets the new order for this photo only, and is one step in Edit >
Undo and History. **Cancel** discards the changes. **Reset to default** asks
first, then puts every module back in darktable's default order for the photo.
If darktable cannot use an order, the dialog says so and shows the current
order again.

## Hiding, pinning, and workspace presets

**Preferences > Modules > Advanced modules** lists every Advanced module by
group, each with a switch and a pin button. Turn one off to hide it: it leaves Add module, the
module search and the tone mapper switch, so the lists you use hold only what you
want. A filter box narrows the list by name, **Show all** and **Hide all** act on
one group, and **Essentials only** hides every module without a Simple equivalent
(it keeps white balance, color calibration, exposure, the tone mappers, contrast
and texture tools, color balance rgb, the curves, denoise, lens correction, rotate
and perspective, vignetting, grain and the color profiles). A module that appears
in two groups, such as color balance rgb in Basic and Color Grading, hides in
each group on its own.

**Pinning a module:** Click the pin button beside a module in Preferences or select **Always show in Advanced** in a card's **...** menu. Pinned cards stay visible in their group on every applicable photo even when disabled and unedited, folded until you open them. Pinned cards show a small pin icon in their header, which you can click to unpin.

**Workspace presets:** Save, switch, rename, and delete custom layouts using named presets. Built-in presets include **All modules** and **Essentials**. Manage presets from the **Module layout presets** button beside **Module order** in Advanced mode or from **Preferences > Modules > Advanced modules**.

**Expanded groups:** Expanded adjustment groups are remembered across sessions.

Hiding never takes away an edit. A photo that uses a hidden module (it is on,
in its history, or was added) still shows its card, with a small **hidden** tag
beside the name, and the card works as any other. Changes apply as soon as you
close Preferences.

## Module cards

Each group shows a card for every darktable module this photo uses: the ones
that are on, and the ones its edit has changed, even if they are now off.
Each card sits in its own shaded box, a little apart from the next, so you
can see where one module's controls end. Cards keep a fixed order in each group, the order of Simple's sections, and a
module's instances sit together.

Click a card's header to fold or open it. Cards follow **Focus mode**
(Preferences > General), as the groups do. With it on, every card starts
folded and opening one folds the others in its group; Alt-click opens one
and leaves the others open. With it off, a card the photo's edit has
changed or switched on starts open and the rest start folded, and Alt-click
opens one alone. A card you fold or open stays that way when you leave its
group and come back, and on the next photo, until Immage quits.

Below the cards, **+ Add module** lists the group's modules. Choosing one
switches it on, opens its card and brings it into view, as one undo step. A
module already on the photo has a check mark; use its card's **...** menu to
add another instance. A module darktable cannot apply to this photo, such as
a raw-only module on a JPEG, is greyed out. Its card, where one shows, has its
switch greyed out too.

Where darktable splits a module's settings over pages, the card shows them as
tabs, and darktable's section headings appear above their settings. Long tab
labels wrap onto another row instead of overlapping neighboring tabs.

The Basic group has darktable's **exposure** module. Its card has:

- An on/off switch and the module's name. If the module has a name of its own,
  such as a second exposure instance, the name follows it.
- A **Module presets** button (three lines) beside the reset button. See
  [module presets](#module-presets).
- An instances menu (**...**) beside the reset button; see
  [Instances](#instances).
- A reset button that returns the module to darktable's defaults for this
  photo and leaves it on. These defaults can differ from how a new photo
  opens, since Immage's new-photo settings are not darktable's.
- A header you click to fold the card, as described under
  [Module cards](#module-cards).
- The module's settings. **Mode** is Manual or Automatic. In Manual, you see
  **Compensate camera exposure** and **Exposure** (in EV). **Compensate
  highlight preservation** appears when the camera reports a hidden exposure
  reduction. In Automatic, you see **Percentile**, **Target level**, and the
  calculated exposure correction when available. **Black level correction** is always
  shown.

Moving a setting switches the module on. Card changes are undone like any other
edit, with one undo step per slider drag, and they are saved with the photo.
Simple's Exposure and Blacks sliders change the same module, so a change made
on one side shows on the other.

### Match the brightness of an area

Use the same lit surface in a series of photos to match their exposure.

1. Open **Exposure** in the Basic group and select **Manual** mode.
2. In **Area exposure mapping**, select **Measure** and click the pipette
   button under **Exposure** (tooltip: **Pick color from image**).
3. Drag a rectangle over your reference area. **Input** shows the sampled
   lightness and **Lightness** shows the result of the current exposure
   correction. Measuring leaves the photo unchanged.
4. Select **Correction**. Set **Lightness** to the desired target.
5. Click the pipette button again and drag over the area to match. Exposure
   changes to bring the selected area to the target lightness.

Repeat the correction with the same target lightness on other photos.

## Basic modules

Besides exposure, the Basic group has these darktable modules:

- **White balance** and **Color calibration** show darktable's warnings when the
  two modules disagree, with the reason in the warning's tooltip.
- **White balance**: darktable's **Prepare data for color calibration**
  checkbox, hidden in camera reference, its **Settings** list (as shot, from image area,
  which picks a neutral area you drag over the photo, as the eyedropper button
  does, user modified, camera reference, and the white balance presets darktable has for
  your camera, such as Daylight or Cloudy; while color calibration adapts from
  its own illuminant, darktable locks the camera presets, Finetune and the
  sliders below, as they no longer decide the colors), a **Finetune**
  slider for a camera preset that has a range, its **Temperature** and **Tint**
  sliders, and the channel coefficients, **Red**, **Green** and **Blue**, and **Emerald** on
  cameras with a fourth color channel. Temperature and tint are computed from
  the coefficients and your camera's color matrix as darktable does, and
  setting either one sets the coefficients (a photo whose camera has no color
  matrix cannot show them). Choosing a setting writes its coefficients, and
  editing a slider or coefficient switches the list to User modified; Settings
  shows the entry that matches the current coefficients. darktable's From image
  area entry, which needs its color picker, is not offered, and a photo without
  presets for its camera (a JPEG, for one) lists only the first four entries.
  Simple's White Balance sliders set color calibration, not this module.
  When this module is on with a setting other than Camera reference or As shot
  to reference and color calibration is off, the card says "color calibration
  is off, so this module sets the white balance", and Simple's White Balance
  section carries a note to the same effect. Choosing Camera reference or As
  shot to reference here, or turning color calibration on, is darktable's usual
  setup (Temp and Tint in Simple turn color calibration on). darktable allows
  one instance.
- **Color calibration**: tabs as in darktable. **CAT** has the adaptation,
  a pipette button (tooltip: **Pick color from image**) to detect the illuminant from an area of the photo
  (switching **Illuminant** to **Custom**), the illuminant (with its
  fluorescent or LED source, a temperature for daylight and Planckian, or **Hue**
  and **Chroma** sliders for a custom illuminant) and gamut compression. A typed
  **Chroma** value can reach 300%; the 100% soft track expands to show it. **R**,
  **G** and **B** mix the input channels into each output channel;
  **Colorfulness**, **Brightness** and **Gray** set the input weights of each,
  all with **Normalize channels**. Not yet on the card: area color mapping.
  Simple's Black & White conversion uses an instance of its own, which shows in
  the B&W group rather than here.

  To profile a photographed chart, enable **Color calibration** and open
  **Calibrate with a color checker**. Select your Xrite, Calibrite, or Datacolor
  chart and drag the four overlay handles to its outer corners, starting at
  the top left and going clockwise. Fit the photo to see all four handles
  when the box first appears.
  Select **Optimize for** to prioritize specific colors or minimize color error.
  Adjust **Patch scale** so the outlined sampling areas stay within the patches
  and clear shadows or reflections. **Recompute** measures the chart at the
  module's input and shows the estimated illuminant, channel matrix, and average
  and maximum ΔE (color error) before and after correction. **Accept** applies
  the profile as one undoable edit. **Validate** measures the chart at the
  module's output so you can check the calibration after applying it. Immage
  saves the chart corners with the photo's Color calibration settings after a
  successful measurement, so you can return to the same alignment later.
  The report also suggests an exposure and black offset for normalization.
  Color calibration remains available when the report cannot suggest these
  settings, for example with a masked Exposure instance or automatic exposure.
  If a measurement is invalid, Immage stops the fit and leaves the current
  calibration in place.

- **Highlight reconstruction**: **Method** and **Clipping threshold**, then
  the settings of the method chosen: segmentation's combine, candidating and
  rebuild (with strength and noise level), or guided laplacians' noise level,
  iterations, flat color and diameter. The card lists every method; darktable
  offers only those that suit the photo's sensor and switches to inpaint
  opposed if one does not. darktable allows one instance.
- **Tone mapper**: one card for darktable's four tone mappers, **AgX**,
  **Sigmoid**, **Filmic rgb** and **Base curve**, showing the one that is on.
  The switch button (two arrows) beside the card's name lists them; choosing
  another switches the current one off and the chosen one on, as one undo
  step. The old one keeps its settings, so switching back restores them. With
  none on, the card shows each tone mapper the photo has used. Add module lists
  them too, checked while the card shows one. Simple's tone mapper follows a
  switch made here.
  - On already tone-mapped photos (JPEG, PNG, WebP, HEIC, 8/16-bit TIFF), tone
    mappers are disabled in Add module, the module search and the card switch.
    If an older sidecar already has a tone mapper enabled, you can still switch
    it off.
  - Enabling, editing or duplicating a second tone mapper while another is
    already enabled (including from the History panel) opens a warning dialog
    offering to **Switch to** the new tone mapper, **Enable anyway** or
    **Cancel**.
  - AgX: **Settings** (input exposure range, curve settings and look) and
    **Primaries** (before and after tone mapping). Two wand buttons sit under
    **Input exposure range**: **Auto tune levels** sets the white and black relative
    exposures from the photo as it enters this AgX instance, and **Read
    exposure** calculates them from the active Exposure module and camera
    exposure compensation. The curve graph shows how the current settings map
    input exposure to display brightness. Undo restores
    both values together. To set either level on its own, click the pipette
    button whose tooltip reads **Pick the black point** or **Pick the white
    point** and drag over a dark or bright
    area of the photo. The pivot stays at the same exposure when it fits
    within the new range. Under **Basic curve parameters**, click the pipette
    button (**Pick pivot exposure**) and drag over an area to move the pivot to that exposure.
    Click the pipette button (**Pick pivot and match brightness**) to also match the brightness
    that the current curve gives that exposure. Undo restores both pivot
    values together. In **Primaries**, choose **Reset primaries** to apply
    Blender-like, Smooth or Unmodified color adjustments. Select **Set from
    above** to copy the current attenuation and rotations into the reversal
    controls and restore purity and hue.
  - Sigmoid: contrast, skew, color processing and preserve hue, then the
    **Primaries** and **Display luminance** sections.
  - Filmic rgb: the tone mapping curve above **Scene**, **Reconstruct**,
    **Look**, **Display** and **Options** shows how the controls shape
    contrast. Choose **Look only** to see the contrast curve, **Look +
    mapping (lin)** or **Look + mapping (log)** to see the mapping to display
    luminance on linear or logarithmic axes, or **Dynamic range mapping**
    to see how scene exposure zones map to display levels. Turn axis labels
    on or off with **Toggle axis labels and values display**. In **Scene**,
    use the pipette buttons (**Pick the black point**, **Pick the white point**) to sample
    areas of the photo. Enable **Use custom middle-gray values** in
    **Options** to also pick middle gray. Click the wand button
    (**Auto tune levels**) to
    fit the levels to the photo. In **Reconstruct**, turn on **Display
    highlight reconstruction mask** to see the affected areas beside the
    edited photo.
  - Base curve has a point curve for adjusting the tonal response. Drag points
    to shape the curve, click to add points, and double-click a point to
    remove it. Choose an **Interpolation method** to change how the curve
    connects the points. **Preserve colors** and exposure **Fusion** are
    also available.
- **Contrast & texture**: **Base detail level**, **Highlights** and
  **Shadows**, then **Coarse**, **Medium** and **Fine details** under Local
  contrast and **Halo control** and **Noise bias** under Filter settings.
  Under **Base detail level** and each of the three detail sliders, a
  **Preview** switch shows what that slider adjusts beside the sliders: the
  size of the coarse, medium or fine details, or the low pass result used for
  shadows (blue) and highlights (yellow). One preview shows at a time. It
  turns on the module, never changes a setting or the exported photo, and
  closes when you turn it off, turn the module off, close the card or open
  another photo.

- **Local contrast**: **Mode** (bilateral grid or local laplacian filter) and
  **Detail**, then **Coarseness** and **Contrast** for the bilateral grid, or
  **Highlights**, **Shadows** and **Midtone range** for the local laplacian
  filter.
- **Haze removal**: **Strength** and **Distance**.
- **Diffuse or sharpen**: under Properties, **Iterations**, **Central radius**
  and **Radius span**; under Speed, the four orders of speed; under Direction,
  the four orders of anisotropy; under Edge management, **Sharpness**, **Edge
  sensitivity** and **Edge threshold**; and under Diffusion spatiality, the
  **Luminance masking threshold**. Simple's Texture uses the first instance; the
  instance Simple's Sharpening uses is on the Detail group's card instead.
- **Color balance rgb**: three tabs. Master has **Hue shift**, **Global
  vibrance** and **Contrast**, then linear chroma, perceptual saturation and
  perceptual brilliance grading, each with a global slider and shadows,
  mid-tones and highlights. 4 ways has luminance, hue and chroma for the global
  offset, shadows lift, highlights gain and power, each with a color wheel
  above its sliders. Drag the wheel to set the hue and chroma together;
  double-click it to set chroma to 0. The wheel's edge is the end of the
  chroma slider, and a larger chroma typed in shows at the edge. Masks has the **Saturation
  formula**, the shadows and highlights fall-off, the mask and contrast gray
  fulcrums and the **White fulcrum**. The **Luminance ranges** graph shows how
  the shadows, midtones and highlights overlap. Dark tones are on the left
  and bright tones are on the right.

### Sample a grading color or tonal reference

Use a color from the photo to set a color wheel or set the tonal references
for grading.

1. Open **Color balance rgb** in **Basic** or **Color Grading** and turn it on.
2. In **4 ways**, click the pipette button below the **Hue**
   slider for the wheel you want to set (tooltip: **Pick opposite color from photo**). Click or drag over a color to set
   the wheel to its opposite. Hold **Ctrl** (Windows/Linux) or **Command**
   (macOS) while sampling to use the color itself.
3. In **Masks**, click the pipette button below **White fulcrum**
   (tooltip: **Pick white point from image**) and drag over a bright area. Click the pipette button below **Contrast gray fulcrum**
   (tooltip: **Pick medium gray point from image**) and drag over the reference for contrast.

Each pick is one undo step.

### Preview a grading mask

See which areas of the photo fall within a tonal range while you grade.

1. Open **Color balance rgb** in **Basic** or **Color Grading** and turn it on.
2. Open **Masks**. Under **Mask preview**, choose **Shadows**, **Midtones** or
   **Highlights**. The preview appears in the card and the main photo stays
   visible. Areas where more of the photo shows through receive more of the
   grading adjustments for that tonal range.
3. Adjust **Checker color 1**, **Checker color 2** or **Checker size** to make
   the mask easier to see as you refine the luminance ranges.
4. Select **Off** to close the preview. The preview controls are temporary and
   have no effect on the edit or export.

## Tone Curve modules

The Tone Curve group has these darktable modules:

- **Tone curve**: a point curve with **L**, **a** and **b** tabs, a photo
  color picker button beside the tabs to sample an L/a/b point or area and
  show its vertical marker and range on the graph, an **Interpolation method**
  (cubic, centripetal or monotonic spline, set for all three curves at once),
  **Color space**, and **Preserve colors** for RGB, linked channels. Click the
  graph to add a point, drag to move one, double-click a point or drag it off
  the graph to remove it. The **a** and **b** curves can be changed only when
  **Color space** is Lab, independent channels; in the linked modes they are
  shown but darktable leaves them alone. The graph draws the curve as
  darktable applies it. Simple's Tone Curve edits the same module.
- **RGB curve**: **Mode** (linked or independent channels), a point curve with
  the same editing and **Interpolation method**, **Compensate middle gray**,
  and **Preserve colors** for linked channels. Linked channels have the one
  curve; **R**, **G** and **B** tabs appear in independent mode. A photo color
  picker button beside the tabs displays the sampled point or range marker on
  the graph, and a second pipette button (**Create curve**) builds curve nodes from a dragged photo
  area (flat on drag, positive on Ctrl+drag, negative on Shift+drag). Simple's
  R, G and B curves edit the same module.
- **RGB levels**: **Mode**, a levels graph and, for linked channels,
  **Preserve colors**. The graph has a black, a gray and a white handle, as in
  darktable: drag the one nearest the pointer, or scroll over the graph to
  nudge it (Shift for bigger steps, Ctrl for finer ones). Moving black or
  white carries gray along, they stay a small distance apart, and gray stays
  between them. Double-click puts the channel's handles back. In independent
  mode **R**, **G** and **B** tabs pick the channel. The graph shows no
  histogram. Use the pipette buttons below the graph — **Pick black point from
  image**, **Pick medium gray point from image**, **Pick white point from
  image** — and click the
  corresponding tone in the photo. Click the wand button (**Auto levels**) to set the active
  channel from the whole photo, or the pipette button (**Auto region**) and drag across an area
  to set levels from that area.
- **Color harmonizer**: Choose a **Harmony rule**, or click the wand button
  (**Auto detect**) to
  fit a rule and anchor hue to the photo. Adjust **Anchor hue** on the RYB wheel
  (or individual **Hue 1**–**Hue 4** sliders in **Custom** mode) and use the
  pipette button beside any hue slider to pick a hue directly from the photo.
  The swatches show the active harmony hues, and the **Saturation** section
  adjusts each node's saturation.
- **Graduated density**: When the card is open and enabled, a gradient line with
  two directional handles appears over the photo. Drag either handle to rotate
  and reposition the line, drag the line itself to shift the offset while
  keeping the angle, or right-drag on the photo to draw a new line. Use the
  pipette button under **Hue** (tooltip: **Pick color from image**) to sample both tint hue and saturation from
  the photo.
- **Tone equalizer**: **Simple** sets the nine bands from −8 EV to +0 EV.
  **Advanced** shows the same adjustment as a curve over the exposure mask
  histogram, with mask exposure
  and contrast compensation below it, each with a wand button. **Auto mask
  exposure** centers the
  mask across the curve. With **Guided filter** or **Exposure-independent
  guided filter**, **Auto mask contrast** adjusts how far the mask spreads
  across the curve. **Masking** controls how the module
  separates tones, with **Luminance estimator**, **Preserve details** and
  options for the selected filter. Basic's **Highlights** and **Shadows**
  also edit this module when you choose **Tone equalizer**.
- **Shadows and highlights**: **Shadows**, **Highlights**, **White point
  adjustment**, **Soften with**, **Radius**, **Compress** and the shadows and
  highlights color adjustments. Basic's Highlights and Shadows with shadows
  and highlights chosen edits the same module.

## HSL / Color modules

The HSL / Color group has these darktable modules:

- **Color equalizer**: the **Hue**, **Saturation** and **Brightness** tabs
  each show a curve with one point per color. **Node placement** shifts the
  colors that the points affect. The sliders below the graph adjust the same
  points. **Options** includes **White level** and the guided filter settings.
  The **Hue** tab also offers **Hue curve** to adjust transitions between
  colors. Simple's HSL / Color edits the same module.
- **Saturation curve**: a graph of the **Saturation** and **Brilliance**
  curves (pick one from the segmented control; click to add a point, drag to
  move one, double-click a point or drag it off the graph to remove it), a
  photo saturation picker button beside the tabs to show sampled saturation
  values on the graph, **Display saturation mask** to preview the saturation
  mask, **Saturation formula**, and under **Guided filter** its switch,
  radius, edge feathering, **Protect near-neutrals**, **Protection transition
  width** (shown when the guided filter is enabled), and noise protection.
  Simple's Saturation curve edits the same module.
- **Velvia**: **Strength** and **Mid-tones bias**.
- **Color contrast**: **Green-magenta contrast** and **Blue-yellow contrast**.
- **Color zones**: a graph with **Lightness**, **Chroma** and **Hue** pages,
  a photo color picker button beside the tabs to show sampled LCh markers on
  the graph, **Edit by area** (drag over the curve to pull nearby nodes with a
  scroll-adjustable radius; Ctrl+click adds a node), **Display selection** to
  preview the selection mask for the active page, then the interpolation menu,
  **Reset**, **Select by**, **Process mode** and **Mix**. Each page is a curve
  across the colors chosen by **Select by**, shown by the color strip under
  it. On **Lightness** and **Chroma**, raise a point to brighten or saturate
  those colors and lower it to darken or mute them; on **Hue**, move a point
  up or down to shift those colors toward neighboring hues. Click to add a point; double-click or drag a point off
  the graph to remove it. The interpolation menu sets the curve shape of the
  page shown, and **Reset** returns that page to flat. When selecting by hue,
  the curve wraps around from the right edge to the left. The same graph is on
  Color zones' mask card.
- **Color harmonizer**: **Harmony rule** (and **Nodes** for a custom rule),
  **Pull strength**, **Pull width**, **Neutral color protection** and
  **Smoothing**, then a saturation slider for each of the rule's hues. The

- **RGB primaries**: hue (in degrees) and purity of red, green and blue,
  then **Tint hue** and **Tint purity**.
- **Color correction**: a shadow/highlight color grid above **Saturation**. Drag
  the dark handle to tint shadows and the light handle to tint highlights,
  scroll over the grid to change **Saturation**, and double-click a handle (or
  the background) to reset it (or the whole module). Use the arrow keys on a
  focused handle to nudge it.
- **Color look up table**: on/off, reset and darktable's presets (such as
  its film emulations), and the patch grid. The grid shows the module's
  patches (24 in a 6 by 4 grid, more in 7 by 7) in the colors they match
  in the photo; a patch whose target differs has an outline, and hovering
  one shows its Lab values. Click a patch to select it (it gets a frame),
  double-click to put its target back, and right-click to delete it, which
  moves the later patches up as one undo step. Below the grid, **Patch**
  chooses the selected patch, **Lightness**, **Green-magenta offset**,
  **Blue-yellow offset** and **Saturation** change its target color, and
  **Target color** switches those sliders between offsets from the patch's
  own color (Relative) and absolute Lab values (Absolute). The pipette
  button beside **Patch** reads a color from the photo: drag over an area
  and the patch nearest that color is selected. While that color is held,
  Shift+click on a patch replaces its color with it, and Shift+click on an
  empty cell of the grid adds a patch (up to 49). Nothing changes when the
  color is nearly black on any Lab channel or is already a patch. One pick is
  one drag: use the pipette again for another color. The held color is
  forgotten when you open another photo.
- **LUT 3D**: **LUT file** (a folder button and a menu), **Application
  color space** and **Interpolation**. The button opens a file dialog in the
  **3D LUT folder** of Preferences > Modules > Advanced modules (your home
  folder until you choose one) and takes a png (hald CLUT), cube or 3dl file;
  a file outside that folder is refused. The photo keeps the file's path
  relative to the folder, not the LUT itself, so a LUT that is moved or
  deleted shows as `INVALID >>` with its path and the photo renders without
  it. The menu lists the LUT files in the chosen file's folder; it is empty
  until a file is chosen. darktable's compressed gmic LUTs (gmz) and their
  name list are not offered.
- **Color mapping**: transfers the color palette and tonal spread of one photo
  to another. Two previews show the **source clusters** and **target
  clusters**, each cluster a 3 x 3 patch of its average color and the spread
  around it. The pipette button (**acquire as source**) analyzes the open photo as it looks at this
  module's input (after the edits before it, at preview size) and stores its
  clusters as the source; the pipette button (**acquire as target**) does the same for the target.
  Each is one undo step and turns the module on. The mapping only applies once
  both are acquired. **Number of clusters** (1 to 5) is used when acquiring, and
  changing it discards the acquired source and target. **Color dominance** and
  **Histogram equalization** set how clusters are matched and how far the
  tones follow the source. The clusters start at random places, so acquiring
  again can give a slightly different result, and a cluster that starts with no
  pixels nearest to it stays empty (its swatches show gray): press the button
  again, or use fewer clusters. To use the source of one photo on another,
  acquire it there, then paste this module's settings with **Advanced
  modules** ticked in Copy Settings, and acquire the target on the second
  photo. Immage does not keep an acquired source for the next photo you open,
  as darktable does within one session. darktable allows one instance.

## B&W modules

The B&W group has these darktable modules:

- **Color calibration**: the instance Simple's Black & White conversion uses
  when its module is color calibration, with the same tabs as in Basic, but
  **Gray** first. Add module turns on Simple's Black & White with color
  calibration, as one undo step. Switching Black & White or its module in
  Simple sets this instance's settings again.
- **Color equalizer**: the same instance as the HSL / Color group's card,
  with **Brightness** first, since Simple's B&W Mix sliders set its
  brightness. A change on one card shows on the other.
- **Monochrome**: **Highlights**, how much to keep the highlights, and a **Virtual color filter**. Drag the filter toward a color to render that color lighter in black and white. Scroll over the filter to change its size, or double-click to reset it. With the filter focused, use the arrow keys to move it, Page Up or Page Down to resize it, and Home to reset it. To choose a color from the photo, click the pipette button (tooltip: **Pick color from image**) and drag over the area to sample.

## Color Grading modules

The Color Grading group has these darktable modules:

- **Color balance rgb**: the same instance as the Basic group's card, with
  **4 ways** first, since Simple's Color Grading wheels set its shadows lift,
  highlights gain, power and global offset. A change on one card shows on the
  other. One Undo restores the values from before a wheel drag.
- **Color balance**: the **Mode** (lift, gamma, gain or slope, offset, power
  in ProPhoto RGB, or lift, gamma, gain in sRGB), then **Master**, with input
  and output saturation, the contrast fulcrum and contrast (not in the sRGB
  mode), and for shadows, mid-tones and highlights a factor, hue and
  saturation, and red, green and blue. **Color control sliders** chooses
  **HSL** (hue and saturation only), **RGBL** (red, green and blue only) or
  **both**, which is the default here. Hue and saturation set the red,
  green and blue values together. A pipette beside each factor, hue and
  contrast fulcrum reads the photo: a factor from the darkest, average or
  brightest part of the area you drag over; a hue from the area's average
  color, which sets that block's red, green and blue to make the area gray;
  and the fulcrum from its tone. In the slope, offset, power mode,
  **Auto optimizers** has two pipette buttons, **Optimize luma** and **Neutralize
  colors** (hover to see which is which): click one, then drag
  over the part of the photo to fit (a patch you picked by hand for a block
  is kept, and the tooltip then says "from patches"). One pick is one drag.
  The patches are forgotten when you reset the card or open another photo.
- **Split-toning**: a hue and saturation for the shadows and for the
  highlights, with a color swatch and a pipette button (tooltip: **Pick color
  from image**) for
  each section, then **Balance** and **Compress**.
- **Colorize**: **Hue** (with a pipette button, tooltip **Pick color from
  image**, to sample hue
  and saturation from the photo), **Saturation**, **Lightness**, a color swatch
  over the combined tone, and **Source mix**, how much of the photo's own
  lightness to keep.

## Detail modules

The Detail group has these darktable modules:

- **Demosaic**: the **Method**, with every method darktable has for any
  sensor, then the settings the method uses (**Dual threshold**, **Edge
  threshold**, **LMMSE refine**, **Color smoothing**, **Match greens**), and
  **Capture sharpen**, the switch Simple's Capture Sharpening sets, with its
  controls under it while it is on. darktable lists only your camera's
  methods and changes one for another sensor type to its nearest. Simple's
  Lens Corrections > Demosaic sets the same Method, from your sensor's
  methods.
- **Retouch** appears for photos with an existing Retouch edit. Set
  **Scales** to choose how many levels of detail the edit separates, from
  0 to 15. Set **Merge from** to choose the first scale to combine with
  the higher scales. Set it to 0 to keep the scales separate. Lowering
  **Scales** also lowers **Merge from** if needed. Both controls preserve
  the saved shapes.
- **Sharpen**: **Radius**, **Amount** and **Threshold**. Simple's Sharpening
  with sharpen uses the first instance, so a change on one shows on the
  other.
- **Diffuse or sharpen**: the instance Simple's Sharpening uses when it is
  set to diffuse or sharpen, with the same settings as the Basic group's
  card, which shows the other instances. **Add module** makes it the way
  Simple does, at darktable's "sharpness | normal" preset.
- **Denoise (profiled)**: the **Mode** (non-local means or wavelets, each
  also auto), then the settings the mode uses and **Strength**. In the
  wavelets modes a curve graph sets how strongly each band of detail is
  denoised, from coarse on the left to fine on the right: **all**, **R**,
  **G** and **B** tabs, or **luma** and **chroma** tabs when **Color mode** is
  Y0U0V0. Drag over the graph to pull the curve toward the pointer (the
  highlighted area and circle show what moves), scroll to change how wide a
  pull is, Alt-scroll to switch tab, and double-click to put the channel's
  curve back. Simple's Profiled Denoise sets the same curves. The graph shows
  no histogram. **Profile** defaults to the noise profile found or interpolated
  for the photo’s camera and ISO. Choose another measured ISO profile for
  that camera, or return to the first entry to use the photo’s default.
  Photos without a matching profile use a generic profile or the noise
  profile embedded in a DNG. **Compensate highlight preservation** changes
  the automatic profile’s ISO when the camera records a highlight
  preservation setting.
- **Highpass**: **Sharpness** and **Contrast boost**.
- **Astrophoto denoise**: **Patch size**, **Strength**, **Luma** and
  **Chroma**.
- **Raw denoise**: the same wavelet curve graph (**all**, **R**, **G** and
  **B** tabs, five bands) above **Noise threshold**, dragged, scrolled and
  reset the same way.
- **Surface blur**: **Radius**, then **Red**, **Green** and **Blue**.
- **Contrast equalizer**: a graph with a menu for its curves (**Luminance**,
  **Chroma**, **Edges**, **Luminance noise** and **Chroma noise**), each of six
  bands from coarse to fine; drag a point up or down, or use the arrow keys on
  a focused one. Then **Mix**. The bands sit at fixed positions, as in
  Simple's Contrast, which edits the same module for the first instance when
  Preferences set it to contrast equalizer.
- **Lowpass**: **Radius**, **Soften with**, **Contrast**, **Brightness** and
  **Saturation**.

### Preview a Retouch wavelet layer

Inspect the detail or residual from an existing Retouch edit.

1. Open **Detail** in Advanced mode and expand **Retouch**.
2. Set **Scales** to at least 1 and turn on **Wavelet preview**.
3. Choose a numbered scale or **Residual** under **Wavelet layer**. The
   preview appears in the card alongside the edited photo.

### Move a Retouch shape to another wavelet layer

Apply an existing correction to a different level of detail.

1. Open **Detail** in Advanced mode and expand **Retouch**. For a photo
   without a Retouch edit, make a spot with **Heal** first.
2. Set **Scales** to at least 1. The number of scales determines the
   layers available in each **Shape** menu.
3. Find the numbered shape and choose its layer. Choose **Original image**
   for the full image, a numbered scale for its detail, or **Residual**
   for the broad tones left over after the detail is removed.
4. Check the photo. Use **Undo** to restore the previous layer assignment.

Basic **Heal** and **Clone** show circles and brush strokes assigned to
**Original image** on the main Retouch instance. Immage saves layer
assignments with the photo's other edits. If you delete a spot after moving
it to **Original image**, use **Undo** once to recover the spot and again to
restore its previous layer. If you lower **Scales** and an
assignment becomes inactive, raise **Scales** again or move the shape to
an available layer.

## Lens modules

The Lens Corrections group has these darktable modules:

- **Lens correction**: the **Correction method** (darktable's Lensfun
  database, the corrections the camera or raw converter wrote into the file,
  or only a manual vignette), **Corrections**, then the method's own
  settings: for Lensfun, **Target geometry**, **Scale**, **Mode** and the
  **TCA override**; for embedded metadata, its **Fine-tuning**. **Manual
  vignette correction** works under every method. With the Lensfun method the
  card has Simple's **Lens** picker (Auto, the lens matched from the file, or
  a search of Lensfun's lenses), which sets that instance's lens. Simple's
  Lens Corrections uses the first instance, shows its **Correction method**,
  and its Remove Chromatic
  Aberration sets **Corrections**; the card has no camera, focal length,
  aperture or distance menus. darktable offers embedded metadata only for a
  photo that has it. The card shows darktable's own method until Simple's Lens
  Corrections is first used: then a photo with a lensfun profile starts on
  Lensfun.
- **Chromatic aberrations**: **Guide**, **Radius** and **Strength**, then
  **Correction mode** and **Very large chromatic aberration**. Simple's
  Defringe uses the first instance.
- **Raw chromatic aberrations**: **Iterations** and **Avoid colorshift**.
  It works only on raw photos from cameras with a Bayer sensor.
- **Hot pixels**: **Threshold**, **Strength**, **Detect by 3 neighbors** and
  **Mark fixed pixels**, for raw photos. Simple's Hot Pixels sets the same
  module, with its sliders on a 0 to 100 scale.

## Transform modules

The Transform group has these darktable modules:

- **Rotate and perspective**: **Rotation**, then under **Manual
  perspective** the vertical and horizontal **Lens shift**, **Shear** and
  **Aspect adjust**. Simple's Transform panel sets the same module, so its
  Upright, Vertical, Horizontal, Rotate, Shear and Aspect move these sliders.
  As in Simple, each edit crops to the largest rectangle of the photo's own
  shape, with no black corners; the card has no lens model or automatic
  cropping settings. Upright's line detection stays in the Transform panel.
- **Orientation**: darktable's four buttons, rotate 90° left or right and
  flip horizontally or vertically. They turn the photo as the toolbar's
  buttons do, with the crop and masks. Reset puts back the orientation the
  camera recorded.
- **Scale pixels**: **Pixel aspect ratio**, for photos from cameras or
  scanners whose pixels are not square.
- **Enlarge canvas**: a border of plain color around the photo, as
  **Percent left**, **Percent right**, **Percent top** and **Percent
  bottom** of its width or height, and its **Color**.

## Effects modules

The Effects group has these darktable modules:

- **Vignetting**: **Fall-off start**, **Fall-off radius**, **Brightness**
  and **Saturation**, then under **Position / form** the **Horizontal
  center** and **Vertical center**, **Shape**, **Automatic ratio**,
  **Width/height ratio** (disabled when **Automatic ratio** is enabled) and
  **Dithering**. When the card is open and enabled, on-photo guides let you
  drag the center, inner/outer fall-off edges, midpoint, and (when
  **Automatic ratio** is off) width/height ratio handles directly on the photo.
  Simple's Post-Crop Vignetting sets the same module, so its sliders move
  these.
- **Grain**: **Coarseness** (as an ISO value), **Strength** and **Mid-tones
  bias**. Simple's Grain sets the same module.
- **Bloom**: **Size**, **Threshold** and **Strength**.
- **Soften**: **Size**, **Saturation**, **Brightness** and **Mix**.
- **Blurs**: **Blur radius** and **Blur type**. A lens blur adds
  **Diaphragm blades**, **Concavity**, **Linearity** and **Rotation**; a
  motion blur adds **Direction**, **Curvature** and **Offset**; a gaussian
  blur has no more settings. The card has no preview of the blur's shape.
- **Lowlight vision**: a six-node transition curve above **Blue shift**. Drag
  over the curve to blend between **day vision** (top) and **night vision**
  (bottom) from **dark** to **bright** tones, scroll to resize the pull radius,
  drag the bottom triangles to move inner nodes horizontally, and double-click
  to reset the curve. The initial pull radius is one-sixth of the graph width,
  matching darktable.
- **Graduated density**: **Density**, **Hardness**, **Rotation**, **Hue** and
  **Saturation**. The filter line stays through the photo's center.
- **Censorize**: **Input blur radius**, **Pixelization radius**, **Output
  blur radius** and **Noise level**. Use it with a mask to hide part of a
  photo.
- **Framing**: **Basis**, **Border size**, **Aspect ratio**,
  **Orientation**, **Horizontal offset** and **Vertical offset**, then the
  frame line's **Frame line size** and **Frame line offset**, then **Border
  color** and **Frame line color**, each with a color button that opens the
  color chooser and a photo color picker beside it. The frame line settings
  are grayed out, with the reason as a tooltip, until the border is wide
  enough and the photo sits inside it, as in darktable. **Aspect ratio**
  sets a custom ratio; by default the framed photo keeps its own.
- **Watermark**: **Marker** (a menu and a refresh button), **Color** (a
  color button with a photo color picker beside it, used by the marker's color
  tag), **Opacity**, then under
  **Placement** **Rotation**, **Scale**, **Scale on** (with **Scale marker
  to** and **Scale marker reference** for its advanced options),
  **Alignment**, **X offset** and **Y offset**. The menu lists the SVG and
  png files in darktable's watermarks folder and in the watermarks folder of
  Immage's settings (its tooltip names both); the refresh button reads them
  again after you add one. The photo keeps the marker's file name.
  **Alignment** is a nine-button grid for placing the marker at a corner,
  edge or center. The middle button is the default; offsets fine-tune placement.
- **Composite**: **Photo** shows a thumbnail and the file name of the photo
  placed over this one, or "No photo chosen". **Choose photo** opens a list
  of the photos in the folder you are browsing, with thumbnails; click one
  to place it, as darktable does by dragging a thumbnail onto the card.
  **Clear** takes the photo off again. The photo is shown as it is edited
  now, in the position and scale the other settings give it: **Opacity**,
  then under **Placement** **Rotation**, **Scale**, **Scale on** (with
  **Scale marker to** and **Scale marker reference**), **Alignment** (the
  same grid of nine buttons as Watermark), **X offset** and **Y offset**.
  A photo that itself composites this one, directly or through others, is
  refused with a message and the card keeps its photo, as in darktable.
  Placing a photo on itself is allowed; the copy is drawn without the
  Composite module. The photo is looked up in your library, so it needs
  to stay there; if it is gone the card shows "Photo" and its number
  without a thumbnail. The card has no switch to render the composite at
  lower precision, which darktable keeps for old edits.
- **Dither or posterize**: **Method**, and **Damping** for random dither.

## Technical modules

The Technical group, only in Advanced, has these darktable modules:

- **Raw black/white point**: **Black level 0** to **Black level 3**,
  **White point** and **Flat field correction**, for raw photos only. The
  card does not have darktable's raw crop margins, which darktable also
  hides unless a preference shows them.
- **Color reconstruction**: **Threshold**, **Spatial extent**, **Range
  extent** and **Precedence**, and **Hue** when the precedence is hue.
- **Input color profile**: **Input profile** and **Working profile**, each
  a list of the profiles this photo can use, and **Gamut clipping**. The
  Negative panel's profile menus set the same module.
- **Output color profile**: **Export profile**, from darktable's built-in
  profiles. Export always uses its own **Color space**, so this setting
  only matters when the photo's edits are opened in darktable.
- **Unbreak input profile**: **Mode**. Logarithmic shows **Middle gray
  luma**, **Black relative exposure**, **Dynamic range** and, under
  **Optimize automatically**, **Safety factor**, which scales both ranges
  as you change it. Gamma shows **Linear** and **Gamma**.

### Set logarithmic input levels from an area of the photo

Use parts of the photo as references for middle gray, black and white.

1. Open **Technical > Unbreak input profile** in Advanced mode, turn on
   the module and select **Logarithmic** under **Mode**.
2. Click the pipette button whose tooltip reads **Pick medium gray point from
   image** and drag over an area that
   should represent middle gray. **Middle gray luma** updates.
3. Click the pipette button (**Pick black point from image**) and drag over a dark area.
   **Black relative exposure** updates.
4. Click the pipette button (**Pick white point from image**) and drag over a bright area.
   **Dynamic range** updates using the current middle gray and black.

You can use any picker on its own. Click the wand button (**Auto tune levels**)
to set all
three levels together from the photo.

## Instances

A module can have several instances, each with its own settings. Open the
**...** menu beside a card's reset button to:

- **New instance**: add another instance right after this one, at darktable's
  defaults and switched on. Its card opens.
- **Duplicate**: the same, with this instance's settings.
- **Rename...**: edit the name in the card's title. Enter or clicking away keeps
  it, Escape cancels, and an empty name goes back to darktable's own label.
  Names that Immage uses for masks and looks cannot be used.
- **Move up in the pipe** and **Move down in the pipe**: swap this instance
  with its neighbour among the module's instances. They are greyed out at the
  ends.
- **Delete**: remove the instance.

Modules that darktable allows only once grey out New instance, Duplicate and
Rename. Duplicating an instance that has a drawn darktable mask is refused with
a message for now.

An instance without a name shows darktable's own label after the module name:
the name of a matching preset, such as "scene-referred default", or the
instance number. A module's cards sit together, in pipe order: the top card is
earlier in the pipe, so it is applied first.

The first instance is the one Simple's sliders change. You can switch it off
but not delete it, and while a module has more than one instance its card shows
a small **Simple** tag.

Every action is one undo step, and Undo and Redo bring instances back with
their settings, names and order. A deleted instance is gone from the photo's
saved edit the next time it is saved. Extra instances look in Immage just as
they do in darktable, and open there.

Mask-owned modules appear on their mask in the **Masks** panel, rather than in
global Adjustments. Select a mask to edit its cards or choose **Add module**.
Its cards offer the module presets menu, Reset and Remove from mask, with
one instance per module. See [Advanced masking](masks.md#advanced-mode).
Modules managed by looks do not get cards. Groups whose modules are not
available yet show "No darktable modules yet".

Heal, Zones, Film Simulation, Negative, Crop and Presets work as they do in
Simple. Switching modes preserves all edits, including a mask's module
settings; Simple shows a badge for mask edits its local sliders cannot show.

## Module presets

Open **Module presets** on a card to see the built-in darktable presets and
your saved presets for that module. A check mark identifies a matching preset.
A preset from an incompatible module version is greyed out. Camera, lens,
and file-format filters can limit which built-in presets appear.

- Click a preset to apply it to the current instance. On a global card this
  restores the adjustment and blend settings and the module’s on/off state.
  Applying a preset is one undo step. The instance may take the preset’s name
  unless you renamed the instance yourself.
- Choose **Save new preset…** and enter an unused name to save the current
  module’s settings. The preset is available on other photos and module
  instances. A global card with a drawn or raster mask must have that mask
  removed before its settings can be saved as a preset.
- Choose **Import darktable preset…** and select a `.dtpreset` exported
  from darktable for this module. The imported preset appears in the menu.
  Click it to apply it manually. The file needs a compatible version of the
  module settings and an unused name. Drawn and raster masks cannot be
  imported. Darktable’s auto-apply rules and camera filters are skipped.
- Click the trash icon beside a saved preset and confirm to delete it.
  Built-in presets are protected. Deleting a preset leaves edits already
  applied to photos intact.

Saved and imported module presets also appear in **Editing Presets** in the
left panel in Edit and Library. In the Library grid, select photos and review
the target count before applying one. Camera and format filters are checked
for each selected photo. If one target is incompatible, Immage rolls back the
batch.

Saving from a card in the Masks panel captures the module adjustments for
reuse. Applying a preset inside a mask updates the adjustments and keeps the
mask, blend settings, instance name and on/off state. Global cards carrying a
drawn mask refuse preset application, as do global applications of presets
that carry drawn or raster masks.

Saved presets live in Immage’s darktable data and are included in backups
that include that data.


## Adjust neighboring tones with Tone equalizer

Lighten or darken a range of tones with a smooth transition into neighboring tones.

1. Open **Tone equalizer** in Advanced mode and select its **Advanced** tab.
2. Drag up to lighten or down to darken. Drag on the left side for shadows
   or on the right side for highlights. The curve and the bands on the
   **Simple** tab change together. You can also focus a band on the curve
   and use the Up and Down arrow keys.
3. Adjust **Curve smoothing** to change how neighboring tones blend.
   Higher values give more gradual transitions. Lower the value if the
   curve develops unwanted waves.

Double-click the curve to reset the nine bands. **Curve smoothing** keeps
its value.

### See how Tone equalizer groups exposures

Use the exposure mask to see which parts of the photo respond to the same band.

1. Enable **Tone equalizer** and open **Masking**.
2. Turn on **Display exposure mask**. The grayscale preview shows which
   parts of the photo the module treats as shadows, midtones or highlights.
   The edited photo stays visible beside it.
3. Open **Advanced** to see how the mask's exposures are distributed across
   the curve. Use **Mask exposure compensation** to shift the distribution
   or **Mask contrast compensation** to change its spread when the selected
   filter supports it.

## Adjust a color range with Color equalizer

Change a color's hue, saturation or brightness while keeping nearby colors
blended smoothly.

1. Open **Color equalizer** in the **HSL / Color** or **B&W** group.
2. Select **Hue**, **Saturation** or **Brightness**. Use the color strip
   under the curve to find the point closest to the color you want to adjust.
   To locate a color in the photo, turn on the module, select **Show hue
   from photo**, then click or drag over the color. The graph marks the sampled hue range.
3. Drag the point up or down. The matching slider changes as you drag. You
   can also focus a point and use the Up and Down arrow keys.
4. Adjust **Node placement** if you need to center the points on different colors.

Double-click a point to reset it. Double-click the graph away from any point
to reset all points on the current tab.

### Set White level from the photo

Use a bright area of the photo to set the white level for brightness corrections.

1. Open **Color equalizer** in **HSL / Color** or **B&W** and turn on the module.
2. Under **Options**, click the pipette button whose tooltip reads **Pick
   white level from photo**.
3. Drag a box over a bright area. **White level** updates from the selection.

### Preview how the guided filter affects a color range

See where a Color equalizer adjustment applies while you refine it.

1. Turn on **Color equalizer** in **HSL / Color** or **B&W**. Select **Hue**,
   **Saturation** or **Brightness**.
2. Turn on **Use guided filter** under **Options**.
3. Select **Preview adjustment** to see changes for the selected tab.
   Red marks increases and blue marks decreases.
4. Select **Preview saturation weighting** to see where saturation allows
   the filter to apply the adjustment. On **Saturation** and **Brightness**,
   red marks areas where the filter allows more of the adjustment and blue
   marks areas where it allows less. The green curve shows how the weighting
   changes with saturation. On **Hue**, the preview shows the hue adjustment.
5. Select the active preview again to close it. The main photo shows the
   edited result throughout.
