# Film Simulation

Film Simulation renders a photo the way a film would. The photo's light
exposes a film stock, which is developed, then either printed on a paper
or scanned directly. It uses darktable's spektrafilm module by Andrea
Volpato. The module works from measured data of real films and papers, so
it produces their color, contrast, grain and halation, not just an
imitation of their look.

Open it from the right-hand rail with the film canister icon, below the
Zone System.

![The Film Simulation panel, with its steps listed and one open](images/film-simulation.png)

## The film data

The film and paper measurements are not part of Immage. If they are not on
your computer yet, the panel's first step, **Convert**, holds **Download Film
Data**. The step shows its
progress, with **Cancel** while it runs and **Try Again** if it fails. The
data is saved in darktable's own data folder
(`~/.local/share/darktable/spektrafilm` on Linux), so darktable on the same
computer uses the same copy, and so does a copy you installed there by hand.

If data is already installed, choose **Check for Film Data Updates** at the
bottom of the Film Simulation panel. If a newer compatible pack is available,
the button offers it for download. It installs beside your existing packs.
New edits use the newest downloaded pack by default. A manually installed
pack or a configured default takes priority.

New edits record the data pack they use. When you reopen an edit, the film
and paper lists follow the pack darktable resolves for that edit. If the
original pack is missing, darktable can render with a substitute while keeping
the original pack identity in the edit. The built-in presets are offered
when the pack for new edits has their films. Applying one starts on that
pack. **Copy Settings** and **Previous** carry
the source edit's pack and table when Film Simulation is selected.

The data comes from the darktable-spektrafilm repository and is licensed
under CC BY-SA 4.0. The download needs HTTPS access to
`raw.githubusercontent.com`. On Windows, the Immage installer includes
the certificates the downloader uses to verify GitHub's connection.

## Add more films

Add films that darktable's data does not have, such as CineStill 800T, Ilford
HP5 or Fujifilm Velvia 50. They come in a film pack that you make on the
[Spektrafilm Pack Creator](https://piratenpanda.github.io/spektrafilm-stock-repo/)
site. The site is not part of Immage.

1. Open **Film Simulation** and find **Film Packs** below the steps.
2. Select **Get More Films…**. The site opens in your browser. If you have
   darktable's film data, its films are already selected.
3. Select the films you want to add. Leave darktable's films selected, because
   new edits use one pack at a time.
4. Select **Download pack** on the site.
5. In Immage, select **Install Film Pack…** and choose the zip file. If your
   browser unpacked the zip file, choose `pack.json` in the unpacked folder.

The panel shows how many films and papers it installed. New edits use the new
pack.

Photos you already edited keep the pack they were made with. To use the new
films on one of them, open the photo and select **Use New Pack in This Photo**.
The look can change slightly, because the new pack can hold newer
measurements. The button is not shown when the new pack does not have the
photo's film or paper. Immage tells you so instead.

If you applied only a preset in an older version of Immage, the photo did not
record its pack. That photo follows the pack for new edits until you change
another film setting.

### Choose the pack for new edits

Choose a pack in **Films for new edits**. **darktable's films** goes back to
darktable's own data. The menu appears after you install a pack.

A note appears when a pack leaves out some of darktable's films. To get them
back, make a new pack that includes them, or choose **darktable's films**.

### Remove a film pack

1. Choose the pack in **Films for new edits**.
2. Select **Remove Film Pack…**, then **Remove**.

Photos that use the pack's films then look different, because other films
replace the missing ones. Install the same pack again to get the look back.
Immage removes only packs that you installed with **Install Film Pack…**.

### About the films

The films are licensed under CC BY-SA 4.0. The site marks some films as
approximate: they are fitted to look like the film, not measured from it.

Film packs go in the folder that darktable uses, so an edit made with one can
render in darktable on the same computer. To use the films for new edits in
darktable, follow the site's own instructions.

## Converting the photo

### Apply a film stock

Render a digital photo with the measured color, contrast, grain and halation of
a film and, optionally, a print paper.

1. Open **Film Simulation** from the rail. If film data is missing, select
   **Download Film Data** in the **Convert** step and wait for it to finish.
2. Select **Convert to Film**. Immage starts with Kodak Gold 200 and its
   matching paper. Use **Start from a preset…** when it is available to begin
   from a built-in darktable look.
3. Choose a film in **Stock**, then choose **Auto**, **None: scan the film**,
   or a paper in **Paper**. Hover over tiles to preview them on the photo.
4. Adjust **Exposure**, **Color**, and **Grain & Glow** in the steps that
   apply to your film and paper. Select **Done** when you finish.

Set exposure and white balance before conversion when possible. Film
Simulation replaces the tone mapper, so AgX, sigmoid, filmic rgb and base
curve switch off while it is on. Exposure, white balance and color calibration
remain active.

Until the photo is converted, the other steps are listed but locked. Once it
is converted, the Convert step goes away and **Stock** opens, and the **Frame
Size** slider appears at the top of the panel.

While Film Simulation is on, Basic's **Contrast** and **Saturation** run on
color balance rgb, and **Blacks** on exposure. **Whites** and **Profile**
are greyed out, because they belong to the tone mapper.

## The panel

The panel is a list of numbered steps. One step is open at a time, and the
others fold to a line that shows their current values. Click a folded step
to open it. The open step has **Back** and **Next**, and **Done** on the
last one, which folds them all. A step you have been through shows a check
mark. Immage remembers the open step, so the panel opens where you left it.

**Frame Size** sits above the steps, at the top of the panel, once the photo
is converted. It is the long edge of the film frame: a smaller frame enlarges
the grain and halation more.

The steps are:

- **Stock**: the **Preset** menu, which applies one of darktable's film and
  look presets. A preset sets every control below, including the film and
  paper, and the menu keeps showing the preset you applied last. Under it,
  a tile for each film stock, grouped as color negative, color slide, and
  black and white. Each tile shows a small render of the current photo with
  that film, refreshed as you edit. Hold the pointer over a tile, film or
  paper, to preview it over the photo at the size the photo is shown at, so
  grain and detail look as they will once chosen; moving away puts the photo
  back. Choosing a slide film scans it directly,
  with its black and white points fitted. Choosing a negative goes back to a
  print.
- **Paper**: tiles for **Auto**, which follows the film's own print stock and
  names it in its tile, and **None: scan the film**, which skips the print and
  shows the developed film. Below them, a tile for each paper, each rendered
  with the chosen film. A slide film has no print, so this step is listed but
  cannot be opened.
- **Exposure**: Film Exposure and Push / Pull for the film; and, for the
  print, Print Exposure, Auto Print Exposure and Print Contrast. Brightness
  is here too. The print controls are hidden while the film is scanned.
- **Color**: the enlarger's magenta and yellow filtration, the darkroom's way
  of correcting a print's color. It is hidden while the film is scanned.
- **Grain & Glow**: grain strength and size, the red glow halation puts
  around bright edges, and the lens **Diffusion Filter**: its type and
  strength, once it is on.
- **Darkroom**: the last step, always listed. It holds the rest of darktable's controls, in folds that follow its tabs:
  Development, DIR Couplers, Lens Diffusion (size and halo warmth), Print,
  Print Diffusion, Grain, Halation, Scanner and Color Science. The Print folds are hidden while the
  film is scanned. Each control's tooltip gives darktable's name for it. Its
  summary ends with "changed" when any of these settings has been edited.

Film Simulation is slow to render, especially with grain and halation on,
so sliders can lag behind your drags.

## Add a mist filter

Add a soft glow and softer highlights, as a diffusion filter on the lens does.

1. Open the **Grain & Glow** step and turn on **Diffusion Filter**.
2. Choose a type in **Filter Type**: **Black Pro-Mist**, **Glimmerglass**,
   **Pro-Mist**, or **CineBloom**. The photo changes as you choose.
3. Set **Diffusion Strength**. A higher value makes the glow stronger.
4. Check the step's line in the panel. It names the filter type and its
   strength, such as "Pro-Mist 0.18".

**Diffusion Size** and **Halo Warmth** are in **Darkroom › Lens
Diffusion**. They change the spread and color of the glow. They have no effect
while **Diffusion Filter** is off.

## Export a positive to the library

Below the panel, **Export to Library** saves a separate copy beside the
original, `<name>-film.dng` or `.tif`, with the simulation and your other
edits baked in. The copy opens with a neutral starting edit, so the
normal tools work on it without applying the film again. The **DNG** and
**TIFF** buttons choose the format. This is the same setting as
Preferences › **Generated positive format** and the Negative panel's
format. The copy opens automatically unless **Open generated photos** is
off.

**Turn Off Film Simulation**, below the panel, puts the photo back on its
tone mapper, with Basic's tools as they were. The film settings stay with the photo: turning
the simulation back on in the same session restores them.

## With negatives

A photo is either a film simulation or a converted
[negative](negative.md), not both. Turning one on while the other is on
asks first, then turns the other off.

## Copying to other photos

Copy… in the right-hand panel lists **Film Simulation**. It starts
unticked, like Negative and Crop. Pasting it onto other photos turns the
simulation on for them with the same settings.

## Saving it in a preset

The [New Preset](presets-and-looks.md#presets) dialog lists **Film
Simulation**, unticked to start. Tick it to keep the photo's film
simulation in the preset: whether it is on, the film and paper, and every
setting in the panel. Applying the preset turns the simulation on with
those settings, or off if it was off when you saved the preset, just as the
panel does. Applying it to a converted negative asks first. If an imported
preset enables both conversions, Film Simulation takes precedence. **Amount**
blends the film's sliders. The film and paper, and the switches, change
at any Amount above 0. The preset can also be applied to new photos, and
it keeps the film settings when you export and import it.

## In darktable

The edit is darktable's spektrafilm module with the tone mapper switched
off. darktable of the same version, with the same film data, opens it the
same way.
