# Film negatives

The Negative panel turns a photo of a film negative, taken with a camera
or a scanner, into a positive. It runs darktable's negadoctor module,
which inverts the film by its densities and then simulates printing it on
paper. Open it with the film strip button on the right-hand rail.

To convert a whole roll of camera-scanned color negatives with one set of
values, see [Converting a color negative roll](#converting-a-color-negative-roll).

When scanning film with a tethered [digital camera](tethering.md),
turn on **Film scanning** in the **Session** card to keep capture review open
until you choose an action and keep your work inside the **Film scan** card in
the **Tethering** panel. Without a named session, capture review's primary
action is **Open in Negative**, which stops live view and opens the captured RAW
in the **Film scan** card. In a named session with no reference frame set yet,
the primary action is **Set as reference** instead. Once you set a reference
frame on the session, every new tethered shot arrives already converted and
cropped, and capture review offers **Next frame** as its primary action
alongside **Open in Negative** and **Open in editor**. The Negative panel on
the right rail is unchanged and still handles negatives outside a tethered
session.

### Reuse a reference conversion across a roll

Start or resume a named tethered shooting session for the roll with **Film
scanning** turned on. Take a shot with some unexposed film border and choose
**Set as reference** in capture review to open it in the **Film scan** card.
Convert the photo and complete its setup: pick the **Film Border** and **Photo
Area**, crop the frame to the picture in **Crop & Straighten**, and dial in any
settings you want (profiles, film type, Film Base, Color, Tone, Adjust, and Fine
Color).

In the **Film scan** card, select **Use as reference**. Until the open shot is
converted with a picked film border, a picked photo area, and a crop smaller than
the full frame, **Use as reference** stays disabled and the card lists what is
still missing. When you select **Use as reference**, Immage saves the reference
conversion and crop with the session.

Immage automatically converts every later tethered shot in that session (over
USB or Wi-Fi) with the reference frame's exact settings and saves the conversion
as an editable edit on the RAW. If a crop guide is set in live view, Immage
uses that guide as the shot's crop; otherwise it uses the reference frame's
crop. Clear the live-view crop guide if you want shots to use the reference
crop. Each frame keeps its own editable conversion.

The **Session** card shows the current reference frame with **Open reference**
to reopen it and **Clear reference** (which asks to confirm) to stop converting
new shots until you set another reference; shots already converted keep their
edits. For an earlier capture in the session (or to reapply an updated
reference), open it in Negative or the **Film scan** card and select **Apply
roll calibration**. Calibrations saved before reference frames were added still
work with **Apply roll calibration** on demand, but do not automatically
convert new shots; replace an older calibration by setting a new reference
frame.

Keep the camera exposure, white balance, and light source consistent across the
roll. If the setup or look changes, adjust any converted frame with a picked
border, photo area, and crop and select **Use as reference** again. Setting a
new reference leaves earlier conversions as you edited them. For a roll that is
already scanned as ordinary files, see
[Converting a color negative roll](#converting-a-color-negative-roll).

## Before you start

- **Photograph the whole frame, with some of the border.** The unexposed
  film around the picture (the orange or clear edge, not the black
  frame gap) is what the conversion measures first. On a camera scan of
  35 mm film, the widest unexposed film is the outer edge of the strip,
  outside the sprocket holes; the holes show bare light.
- **Keep the light even and the negative clean.** Dust and scratches
  read as the darkest or brightest parts of the film and throw the
  automatic values off.
- **Expose the scan to the right.** Make the film border as bright as it
  goes without clipping. A color negative's orange mask lets little blue
  through, and an underexposed scan's blue sinks into the sensor's noise
  in the film's densest parts, the scene's highlights, which shows as
  noisy, cast shadows in the print.
- **Convert first, then edit.** Converting changes what Basic's tools
  work on, so do it before the rest of the edit.

## What converting turns off

Opening the panel on a photo that is not yet converted warns you what
changes. Some of Basic's tools work on the light before the negative is
inverted, or do the job the print now does, so a converted negative turns
them off:

- Exposure, Blacks and Profile (exposure and the tone mapper, AgX or sigmoid)

They are greyed out, marked "set in Negative". The panel's own Exposure,
White Point, Blacks and Neutral Highlights stand in for them.

Basic's Temp, Tint, Whites and Dehaze keep working, but on the converted
picture: while a photo is converted, those four sliders show and edit the
Adjust step's own Temp, Tint, Whites and Dehaze (the same values, with the
converted picture's ranges), and Basic's Auto and eyedropper balance the converted
picture. The Kelvin white balance presets are not offered. Converting resets
Basic's Whites to 0, so a value set before converting does not stay on,
unseen; Turn Off Conversion does not bring it back, but Undo does. Copying
Basic's White Balance, Tone or Presence from a converted photo copies the
negative's values, and pasting Basic's values onto a converted photo sets the
negative's Whites and Dehaze and leaves its Temp and Tint alone.

Contrast and Saturation keep working, on color balance rgb, and
Highlights and Shadows on shadows and highlights: modules that run after
the conversion. Everything else (the tone curve, HSL, color grading,
detail, effects, masks, crop) works as on any photo.

The warning has a "Don't warn me again" box; Preferences › General ›
Warn before converting a negative turns it back on.

## The steps

The Negative panel is a list of numbered steps. One step is open at a time,
and the others fold to a line that shows their current values. Click a
folded step to open it. The open step has **Back** and **Next**, and
**Done** on the last one, which folds them all. A step you have been through
shows a check mark. Immage remembers the open step, so the panel opens where
you left it.

The steps are:

1. **Profiles**: Input Profile and Working Profile, described below.
2. **Border & Photo Area**: Film Type, **Pick Film Border** and **Pick Photo
   Area**. Picking the film border converts the photo.
3. **Crop & Straighten**: a button that opens the Crop tool, with its aspect
   presets, Rotate and Auto level. Its summary shows whether the photo is
   cropped, and the angle when it is not zero.
4. **Film Base**: White Point and Black Point.
5. **Color**: Neutral Shadows, Neutral Highlights and **Reset Color**. It is
   listed only for color film.
6. **Tone**: Exposure, Contrast, Blacks and Highlight Roll-off.
7. **Adjust**: post-conversion tools, in three sub-sections. **White
   Balance** has Temp and Tint sliders, an **Auto** button and an
   eyedropper, described below. **Tone** has Highlights, Shadows and Whites,
   and **Presence** has Contrast, Dehaze, Saturation and Vibrance. Dehaze
   works on the converted picture after its white balance: positive values
   add depth and color, with darker shadows, and negative values soften the
   print with a light haze. Highlights,
   Shadows, Contrast, Saturation and Vibrance are Basic's own sliders: a
   change here shows in Basic and the other way round. The summary lists
   what you have changed, or "As converted".
8. **Fine Color**: Border Color, Shadow Tint and Highlights White
   Balance (the film's own, as red, green and blue sliders), locked until the photo is converted.
   Its summary ends with "changed" when any of these has been edited.
9. **Export Positive**: **Export to Library**, its DNG and TIFF buttons, and
   **Turn Off Conversion**.

Steps 3 to 9 are locked until the film border is picked in step 2, and their
summaries say so. Profiles and Border & Photo Area are always open.

## Color management

Choose **Input Profile** and **Working Profile** in the Profiles step, the
first step of Negative, before picking the film border. These are darktable's input color profile settings;
they affect the whole photo, including when conversion is off.

- **Input Profile** describes the RGB supplied by your camera or scanner.
  Camera Standard Matrix and Camera Enhanced Matrix are intended for camera
  raw files, as described in the
  [darktable negadoctor guide](https://docs.darktable.org/usermanual/development/en/module-reference/processing-modules/negadoctor/).
  For rendered scans, use the embedded/default profile, the
  scanner's ICC profile, or the color space the scanner exported, such as
  sRGB or Adobe RGB. A photo that carries its own profile lists it first,
  as darktable does: **Embedded ICC profile** for a JPEG or TIFF with one,
  and a DNG's **Embedded matrix**, **DNG forward matrix** or **DNG embedded
  look**. You can return to it after trying another profile.
- **Working Profile** is the RGB space in which negadoctor measures and
  converts film densities. Linear Rec2020 is a useful starting point; a
  suitable matrix ICC profile of the film emulsion is another option.
- **Default for Photo** restores darktable's default for that setting on this
  photo and names it, for example **Default for Photo (linear Rec2020 RGB)**.
  Raw files and rendered scans can have different input defaults.

The menus list only profiles that suit a film negative. negadoctor works on
the logarithm of the working space's values, so a working space with a curved
tone response (sRGB, Adobe RGB, Rec709, Display P3, and the PQ and HLG
spaces) bends the film densities and crushes the shadows. The Working
Profile menu therefore lists linear Rec709, linear Rec2020, linear ProPhoto
and ICC file profiles. The Input Profile menu leaves out the Lab, XYZ,
infrared, BRG and HDR (PQ and HLG) profiles, which are not scans or test
spaces, and lists the camera matrices only for camera raw files. A photo
that is already on a profile the menu would hide still shows it, so opening
a photo never changes its profile. **Advanced** editing mode's Input color
profile card still lists every profile.

Until you choose a profile in a menu, a conversion sets **linear Rec2020 RGB**
as Working Profile, and for camera raw scans as Input Profile too: there a
camera matrix leaves color film with a green or magenta cast that Temp and
Tint cannot fully correct. A JPEG or TIFF scan keeps its own input profile.
Immage remembers the last profile you chose in each menu. When Pick Film
Border converts a photo whose profile is still its default, that profile is
set first, as part of the same undo step, so a roll scanned with one setup
needs its profiles chosen only once. A photo with a profile already set
keeps it, as does any photo you only open or view in Negative. Calibrate roll
gives every frame the open photo's two profiles, whatever they had. Choosing
**Default for Photo** is remembered too, and stops the earlier choice being
applied. A remembered profile that is no longer installed, or that the menu does
not list, is skipped.

Linear Rec2020 in both menus is the default because, on camera raw scans of
Mission color negatives, it gave the most natural color of every combination
tried, while the sRGB, Adobe RGB, Rec709 and Display P3 working profiles
crushed shadows. Users in the
[Input color profile to use for negatives discussion](https://discuss.pixls.us/t/input-color-profile-to-use-for-negatives/20271)
and its [comparison thread](https://discuss.pixls.us/t/negatives-and-color-profiles/20293)
found the same with some scanning lights, while others preferred a camera
matrix: choose one in the Input Profile menu, and Immage uses it from then on.

There is no single profile pair that suits every scanning setup. Changing
either profile changes the RGB values measured by the film pickers: pick
**Film Border**, then **Photo Area**, and redo neutral shadow/highlight picks
as needed after changing profiles. Existing conversion values stay in place
until you pick again. Undo restores a profile change; Reset all restores
both profiles along with the other adjustments; Undo after Reset all restores
the conversion and profiles together. Turn Off Conversion leaves the selected
profiles in place.

To install ICC files, put `.icc` or `.icm` files under Immage's engine
configuration directory: `color/in` for Input Profile and `color/out` for
Working Profile, then restart Immage. The configuration directory is:

- Linux: `~/.local/share/app.immage/config` (or `$XDG_DATA_HOME/app.immage/config`).
- macOS: `~/Library/Application Support/app.immage/config`.
- Windows: `%APPDATA%/app.immage/config`.

A development build uses `build/app-runtime/config` in the checkout.
These directories are separate from standalone darktable's configuration.
Working profiles must be RGB matrix profiles; installing an
unsupported profile does not make it appear in that menu.

Select **Negative** in Copy Settings to copy both profiles with the conversion.
The New Preset dialog also offers a Negative group, unchecked by default.
ICC files themselves are not bundled in copied settings, presets or sidecars;
install the same named files on the destination computer.

## Converting a negative

1. **Film Type**, in the Border & Photo Area step. Choose Color or Black &
   White. Black & White also sets Basic's Treatment to Black & White.
2. **Pick Film Border**, in the same step. Click it, then drag a box along
   the film's outer edge, outside the sprocket holes and clear of the holes,
   any pre-exposed edge and printed numbers. The strip between the holes and
   the picture is very thin, and a box there easily catches the bright edge
   of a hole, which tints the whole conversion green. Immage reads the box in
   slices and ignores the few that catch something much brighter, but a box
   on clean film edge is still best. This converts the photo. Its border color
   shows in the swatch beside the button.
3. **Pick Photo Area**, in the same step. Drag a box over the picture inside
   the border, clear of dust. White Point, Black Point, Blacks and Exposure
   are set from it. Until you pick one, the conversion reads the whole frame
   bar a thin edge, and the step's note tells you to crop to the picture or
   pick the photo area before judging color.

While an eyedropper waits for a box, the photo shows uncropped, so the
film border can be reached; your crop comes back once the pick is read.
Crop the border out in the Crop & Straighten step, which follows the border
pick, when you are done. If you did not pick a photo area, applying a crop
on the converted photo makes the crop the photo area: White Point, Black Point,
Blacks and Exposure are set again from the cropped picture, and, while Temp and
Tint are still at 0, Auto white balance runs once on it, all in the same undo
step as the crop. A photo area you picked is left as it is. Without a crop or
a picked area the conversion reads the whole frame, sprocket holes and gaps
included, which fogs the print and flattens its contrast, so crop to the
picture or pick the area before judging color.

To convert a whole roll with one set of values, see
[Converting a color negative roll](#converting-a-color-negative-roll).

## The controls

The eyedropper beside a conversion control sets that control alone
from a box you drag. The tooltips give darktable's own names, to match
its manual and tutorials.

| Control | What it does | Where to pick |
|---|---|---|
| White Point | the film's densest part, which becomes white: left brightens the highlights, right darkens them | the brightest part of the scene |
| Black Point | where the scan's darkest tones sit: left brightens the shadows, right darkens them | the film border, or the whole photo |
| Neutral Shadows | takes a color cast out of the shadows (color film) | the film border, or a shadow that should be neutral |
| Neutral Highlights | the white balance (color film) | something white or gray |
| Exposure | the print's overall brightness; picked, as bright as it goes without clipping | the brightest part of the photo |
| Contrast | the print's contrast | |
| Blacks | how deep the blacks go; picked, what should be pure black | the film border, or a dark part of the photo |
| Highlight Roll-off | where the brightest tones start to compress: lower is gentler | |

Set Neutral Shadows before Neutral Highlights: the shadows' correction
moves the highlights too. Reset Color sets both back. The Fine Color step holds
Border Color, Shadow Tint and Highlights White Balance as red, green and blue sliders.

## White balance of the print

The Adjust step's **Temp** and **Tint** set the white balance of the
converted picture, as Basic's do on an ordinary photo, which a converted
negative cannot use. Both run from -150 to +150, and 0 leaves the picture as
converted. Temp warms the picture to the right and cools it to the left; Tint
moves it toward magenta to the right and green to the left.

- **Auto** sets both from the brightest parts of the photo, as Basic's Auto
  does, and it can take several passes on strongly masked film. It works on
  the cropped photo, so crop the film border and sprocket holes out first
  with Crop & Straighten. On a photo that is not cropped, Auto reads the
  photo area you picked in Border & Photo Area; if none was picked, the
  status line suggests cropping first and Auto runs on the whole frame. If
  there is nothing usable to read, the status line says so.
- The **eyedropper** sets them from a spot you click on something that should
  be neutral, white or gray. Escape cancels it.

This is the step to use instead of exporting the positive and balancing it
as a photo. The settings are part of the edit: they are copied with the
Negative group of Copy Settings, reset with Reset all, and undone like any
other. Turn Off Conversion switches them off with the rest of the conversion
and keeps them for when you convert again.

Turn Off Conversion, in the Export Positive step, takes the photo back to the
negative, with Basic's tools as they were. Undo does the same.

A photo is either a converted negative or a
[film simulation](film-simulation.md), not both. Converting a photo that
has a film simulation asks first, then turns the simulation off.

## Converting a color negative roll

**Calibrate roll** converts every selected frame of a roll with one
conversion and one white balance, measured across the whole roll, rather
than balancing each frame on its own. The film border is picked once, on the
open photo, and used for every frame; each frame's photo area is measured.
It suits color negatives scanned with a camera under the same light. To use
it:

1. **Before scanning**, make every frame match: the same light source,
   exposure, white balance and holder position. Include some unexposed
   border in every frame, and expose to the right. See
   [Before you start](#before-you-start).
2. **Import the roll** and open a typical, well-exposed frame, not the
   darkest or the most colorful one.
3. **Profiles**: choose the **Input Profile** and **Working Profile** (see
   [Color management](#color-management)). For a camera raw scan, keep the
   default linear Rec2020 in both. Every frame gets the open photo's two
   profiles, whatever it had before.
4. **Film Type**, in the Border & Photo Area step: choose **Color**.
5. **Pick Film Border**: drag a box on unexposed film, best along the film's
   outer edge, outside the sprocket holes, clear of the edge printing. The
   border is read on this photo only, and its film base, with anything you
   then set by hand in the Negative steps, is used for the whole roll. Then
   either crop the frame to the
   picture in **Crop & Straighten**, or click **Pick Photo Area** and drag
   a box a little inside the picture. If the open photo is cropped, its crop
   is used as the photo area.
6. **Select the roll's frames** in the filmstrip or the grid. The open photo
   is one of them.
7. **Press Calibrate roll (N photos)**, with N the number of selected photos.
   The button is in the Border & Photo Area step. It stays greyed until the
   open photo is converted and more than one photo is selected; hover over
   it, or click it, to see which of the two is still missing. The activity
   bar shows the
   progress: "Measuring frame 3 of 24", then "Balancing
   color, frame 24 of 24", then "Applying to frame 9 of 24". Wait for it to
   finish, or press **Stop**, which puts every photo back as it was.
8. **Check the frames.** The status line reports how many frames were
   calibrated. One Undo puts every photo back as it was before the
   calibration. A frame whose photo area gives no usable reading is left out
   of the measurement, and the status line counts it, but it still gets the
   roll's settings, so look at it too.
9. **If the whole roll needs a different look**, such as warmer or more
   contrast, adjust one frame: Temp and Tint in **Adjust**, or Contrast,
   White Point and the other controls. Then choose **Copy…** in the
   right-hand panel with **Negative** ticked, and paste onto the other
   frames with **Auto on Paste** off, so every frame keeps the same balance.
10. **Crop each frame.** Frames sit slightly differently in a camera scan,
    so check each crop in **Crop & Straighten**.
11. **Export** the frames, or use **Export to Library** in the Export
    Positive step.

If the status line asks you to pick the film border on the open photo before
calibrating the roll, convert that photo first: the roll takes its film base
from it.

### Why the whole roll at once

Balancing each frame on its own is fooled by a scene dominated by one color,
such as a yellow wall, green grass or a dark green backdrop: the balance
takes the scene's own color for a cast and removes it, so the wall turns gray
and the grass magenta. One
balance for the whole roll is not fooled that way, as long as the roll was
scanned under the same light. The roll's values come from the middle values
of the frames' photo areas, so a few unusual frames do not pull them off.
The film base is the open photo's alone: frames sit differently in a camera
scan, so a border box on one frame can land on the gap or the picture of the
next. It works best
when the selected frames show varied scenes: if most of them share one color,
such as a roll of foliage, the roll's balance leans against it too, so check
Temp and Tint in **Adjust** afterwards and paste a correction as in step 9.

### When to calibrate separately

Calibrate a group of frames on its own when they differ from the rest of the
roll: a different light, film or holder, a frame exposed very differently, or
a one-off frame that does not belong with the roll. Select only that group
and press **Calibrate roll**, or convert the single frame as described in
[Converting a negative](#converting-a-negative).

### If the roll is not calibrated

The status line says "Roll not calibrated: no frame gave a usable reading of
its photo area. Check the photo area or the crop on this photo. Nothing was
changed." The photo area is read at the same place on every frame, so it has
to lie inside the picture on all of them: pick it, or crop, a little inside
the picture on the open photo, then press **Calibrate roll** again. The
message stays on the status line for a few seconds after the run.

### Copy and paste instead

You can also convert one well-exposed frame and copy its settings to the rest
of the roll: Copy… in the right-hand panel, tick **Negative** (it starts
unticked), and paste onto the other frames. Each one is converted and its
modules turned off as if you had converted it. A frame exposed very
differently may need its own picks.

Tick **Auto on Paste**, which appears under Negative, to measure each frame's
Temp and Tint instead of copying the first frame's. It reads the cropped
picture, so crop the frames first or tick Crop too; an uncropped frame keeps
its balance and the status line counts it. Auto on Paste balances each frame
on its own, so it has the scene-color problem described above; for a color
roll, use **Calibrate roll**. Frames sit differently in a camera scan, so
check each frame's crop after pasting.

## Export a positive to the library

**Export to Library**, in the Export Positive step, writes a separate positive
beside the original, with the conversion and current edits baked in. It
opens with normal editing tools available, so you can continue editing
without the negative workflow's restrictions. The original keeps its
conversion edit. The **DNG** and **TIFF** buttons beside it choose
losslessly compressed **DNG (16-bit float)**, the default, or **TIFF (32-bit
float)**, the same setting as Preferences › General › Workspace ›
**Generated positive format**.
The result opens automatically unless **Open generated photos** is off.

## In darktable

The edit is darktable's negadoctor module, with the modules above
switched off, so darktable of the same version opens it the same. In
darktable the controls are in negadoctor's three tabs, under the names
the tooltips give.
