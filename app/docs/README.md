# Immage user guide

Immage is a photo editor for people who know the mainstream raw editors.
It has their familiar panels, slider names and shortcuts, and runs on
darktable's raw processing underneath.

- **Every edit is a darktable module.** Immage adds no image processing of
  its own, so darktable opens an Immage edit and renders it the same.
- **Edits live beside your photos**, in an XMP sidecar next to each file.
  The photo itself is never changed, and there is nothing to save.
- **No catalog.** You open folders directly. For a library you can search,
  Immage works with [Immich](immich.md): imports check against it, the
  Library panel searches it, and exports can go straight into an album.

On Windows, download and run the `-setup.exe` installer. Choose installation
for **Just for me** or **Everyone on this computer**. Just for me installs
under `%LOCALAPPDATA%\Programs\Immage` without administrator permissions.
Everyone installs under Windows' Program Files folder and asks for administrator
permission after you select it. Cancelling that request returns to the choice.
Updates keep the existing location and scope; uninstalling an all-users copy
also requires administrator permission. Existing per-user installations keep
their location when updated. When switching to Everyone, setup removes your
earlier per-user copy while keeping your settings and caches. If setup cannot remove an older copy, uninstall that copy first and run setup
again; older uninstallers may still require administrator permission.
If Installed apps lists an Immage whose uninstaller is missing, run setup:
it removes the leftover entry and installs normally.
Windows downloads are provided as `.exe` installers only. For scripted setup,
use `/CurrentUser` or `/AllUsers` to select the scope and `/S` to hide the
wizard. All-users setup still requires Windows administrator permission.

New to Immage? Start with [Getting started](getting-started.md). This guide
is also on the [Immage website](https://immage.photo/guide/).

<a href="images/workspace.png"><img src="images/workspace.png" width="960" alt="Immage editing a photo"></a>

## Contents

**Start here**

- [Getting started](getting-started.md): first launch, a five-minute
  walk-through, and familiar terms in Immage
- [The workspace](workspace.md): the parts of the window, zooming, before
  and after, compare, histogram and scopes

**Library**

- [Library](library.md): folders, the filmstrip and grid, rating and
  filtering, virtual copies, metadata and keywords
- [Import](import.md): copying photos off a card, verified, without
  duplicates
- [Tethering (Experimental)](tethering.md): shooting from a tethered digital
  camera with live view, capture review, shooting sessions, and folder watch
- [Immage Accelerator (Experimental)](immage-accelerator.md): browse and filter photos on a
  mapped network share using the NAS index.
- [Immich](immich.md): connecting your server, searching it, exporting to
  albums

**Editing**

- [Adjustments](adjustments.md): Basic, Tone Curve, HSL / Color, B&W Mix,
  Color Grading, Detail, Lens Corrections, Transform and Effects
- [Advanced mode](advanced-mode.md): the Editing mode preference and darktable's
  modules in Adjustments and inside masks
- [Crop](crop.md): crop, straighten, rotate and flip
- [Masks](masks.md): AI selections, brushes, gradients and ranges, and the
  adjustments inside them
- [Heal, clone, fill and blur](heal.md): removing spots and distractions, evening out color
- [Film Simulation](film-simulation.md): a photo rendered as a film stock,
  printed on a paper or scanned, from darktable's spektrafilm
- [Film negatives](negative.md): converting a photo of a film negative,
  color or black and white, and calibrating a whole color roll at once
- [HDR Merge](library.md#hdr-merge) and
  [Panorama Merge](library.md#panorama-merge): bracketed or overlapping
  raws into one new DNG
- [AI Denoise](adjustments.md#detail): a raw denoised into a new DNG
- [Zone System](zone-system.md): see a black and white photo's tones as
  zones 0-X, place them where you want them, and fine-tune any band of
  tones
- [Presets and looks](presets-and-looks.md): presets with live previews,
  and 53 film looks
- [History, undo and copying settings](history-and-sync.md): undo, the
  History card, and copying an edit to other photos

**Sharing**

- [Export](export.md): to a folder or an Immich album, with file names,
  borders and captions
- [Print and soft proofing](print.md): printing or saving a PDF with a
  printer profile, and seeing the print on screen first
- [Edit In](edit-in.md): send photos to DxO PureRAW, Macro Studio, Helicon
  Focus, or PhotoCraft.

**Reference**

- [Working with darktable](darktable.md): compatibility and the tool/module reference.
- [Credits and licenses](credits.md): acknowledgments, source availability and map attribution.


- [Preferences](preferences.md): every setting
- [Keyboard shortcuts](shortcuts.md)
- [Troubleshooting and reporting issues](troubleshooting.md): what to include,
  performance benchmarks and crash logs

Working on Immage's code? See the [developer docs](dev/README.md).

## About this guide

This is a first pass, written from the app's own labels and hints.

**Screenshots.** Each page marks where a screenshot belongs, with a note
in the page source saying what to capture. Until the file is in `images/`,
it shows as a missing image. To list the ones still to take:

```sh
python3 -I app/docs/check_images.py
```

**To check in the app.** Things this pass describes from the code and has
not yet confirmed by hand:

- Dropping a photo on Immage's Dock icon, and whether Immage appears in
  Finder's **Open With** menu ([Library](library.md)).
- The menu path to API keys in Immich's web page ([Immich](immich.md)).
- How long AI features take on your machine: the guide quotes the app's
  own estimates.

Windows and Linux: the guide shows Mac keys. Use Ctrl for ⌘, Alt for ⌥.


## Design system preview

Open [the design system](../../design-system/index.html) in a browser to try
Immage controls with sample data. Use the **Theme** menu to compare Dark,
Light, and Darktable Grey. Use the contents list to find the editor shell,
Preferences, the tour, and dialog examples. Each example includes its HTML.
In **Film Simulation and Film Negative**, use **Next** to advance in the
Negative example. Select **Film border picked** to unlock the conversion
steps. In **Preferences**, the Theme row shows all eight themes. Use the arrow
keys to move through the themes and apply each one as you select it.
Open **Advanced** under **Performance**, or expand **Global**, **Masks**, and
**Advanced modules** on the **Modules** tab to see additional settings. In the
Performance example, **Reset** becomes available after you change a setting
under **Advanced**. **New Photos** shows the profile, exposure, and Auto Tone
defaults. **About** shows license and map attribution information.

The preview works offline. It uses sample photos represented by CSS gradients.
Dialogs and controls change the example state in the browser.

The design system shows the current app. The **Cleanup list** describes
proposed changes and the components they affect.
The folder demo includes recommended tree keyboard navigation. Select a folder
with Enter, then press Tab to reach its Add subfolder demo action. Connection
tests, plugin pickers, and folder actions use sample states.
In the Advanced example, **Search modules** opens results after two characters.
Open a group to try **Add module** and the module-card controls.
