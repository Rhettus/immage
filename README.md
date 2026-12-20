<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="app/docs/images/immage-logo-dark.webp">
    <img src="app/docs/images/immage-logo-light.webp" alt="Immage" width="480">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/Rhettus/immage/releases"><img alt="Immage alpha release" src="https://img.shields.io/github/v/release/Rhettus/immage?include_prereleases&amp;label=Immage%20alpha&amp;color=7c3aed"></a>
  <a href="https://github.com/Rhettus/immage/releases"><img alt="Platforms: macOS, Windows and Linux" src="https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-2563eb"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-2563eb"></a>
  <a href="https://github.com/Rhettus/immage/actions/workflows/build.yml?query=branch%3Amain+event%3Apush"><img alt="Build status on main" src="https://github.com/Rhettus/immage/actions/workflows/build.yml/badge.svg?branch=main&amp;event=push"></a>
</p>

Immage is a raw photo editor with familiar panels, sliders and shortcuts,
powered by [darktable](https://www.darktable.org/). It is for photographers
who want a straightforward editing workflow, sensible defaults and photos
organized in folders rather than an editor’s catalog.

A personal, non-commercial project, Immage is available for macOS, Windows
and Linux. **All builds are alpha; bugs are expected.**

[Website](https://immage.photo/) ·
[Download Immage](https://github.com/Rhettus/immage/releases) ·
[Getting started](app/docs/getting-started.md) ·
[User guide](app/docs/README.md) ·
[Release notes](RELEASE_NOTES.md)

<a href="app/docs/images/workspace.png"><img src="app/docs/images/workspace.png" width="960" alt="Immage editing a photo"></a>

## What you can do

- **Edit** with familiar tone, color, detail and lens tools, or switch to
  [Advanced mode](app/docs/advanced-mode.md) for darktable's own modules.
  Check black and white points with [RGB or luminance clipping warnings](app/docs/workspace.md#histogram-and-scopes).
- **Make local adjustments** with brushes, gradients, range masks and
  [AI selections](app/docs/masks.md), and [heal, clone and fill](app/docs/heal.md).
- **Go further** with [film simulation](app/docs/film-simulation.md) and its
  downloadable film and paper data packs, negative
  conversion, HDR and panorama merges, and [AI Denoise](app/docs/adjustments.md#ai-denoise).
- **Organize in your own folders**: browse, [import](app/docs/import.md), rate,
  label, pick, keyword, rename, move and [find](app/docs/library.md#find)
  photos and videos, with optional Smart search. Rotate or flip selected
  photos from the [grid's photo menu](app/docs/library.md). Immage remembers
  the last folder and grid position between launches. Import supports
  autocomplete for folder and file name templates and manual marks for photos
  you already imported, and can copy each photo to a second backup folder
  while importing. Manual marks reuse current file hashes when available. On Linux,
  supported USB cameras appear automatically as import sources through GVfs. The
  [Metadata panel](app/docs/library.md#metadata) shows camera settings and lets
  you edit photo details, including the lens name written to JPEG exports.
  JPEG exports can also include the subject distance recorded by your camera.
- **See how you shoot** in [Statistics](app/docs/statistics.md): your cameras,
  lenses, settings, hours and places, and your top images, over your folders
  and the Library Index, all read on your computer. Open Statistics from the
  chart button in the right-hand Library panel. Add folders to the Library
  Index from the **Folders** card.
- **Cull faster** with [Auto Cull](app/docs/library.md#auto-cull): it measures the
  photos in the grid, groups look-alikes, and proposes keepers and rejects to
  review, change by hand (mark sets reviewed, move frames, merge or split sets,
  with undo and redo), and apply or undo. It can judge focus on a photo's
  faces or subject, so a sharp bird against a smooth sky is kept, and reject
  closed eyes. Set up beside an unavailable option opens its model settings in
  Preferences. Choose General, Portrait, Wildlife or Landscape to recall the
  detection settings for that shoot type.
  With CLIP installed, look-alike matching starts at Very accurate unless you saved a tier.
  Quick cull is the initial preset, shown above the shoot types. Click Run
  Auto Cull to check whole-photo sharpness and group look-alikes with Accurate.
  You can also opt in to experimental learning from reviewed sets under
  Preferences > General > Auto Cull.
  Browse compact set cards and open Compare in Culling Preview to see each
  filename above its photo, switch between RAW, JPEG and AI Denoise files in a
  stack, and zoom into detail. A star on any file keeps the whole stack.
  See each photo's current
  decision in green for **Keep**, red for **Reject**, or yellow for **Make best**.
  Use **Previous** in Compare to go back a set. Use **Reviewed →** or
  **Cmd+Enter** (**Ctrl+Enter** outside macOS) in Single or Compare.
- **Work with your NAS and Immich**: browse Immich albums and search results.
  [Mount your Immich external library](app/docs/immich.md#recommended-workflow)
  to save editable adjustments beside your originals, or
  [save a local RAW with its edits](app/docs/immich.md#save-an-immich-raw-with-its-edits)
  from a downloaded Immich photo. Use
  [Immage Accelerator](app/docs/immage-accelerator.md) for fast browsing of network shares.
- **Edit metadata together**: [apply a caption or lens name](app/docs/library.md#read-and-change-metadata) to selected local photos in the Library grid.
- **Share your work**: [export beside originals, to a chosen folder, or to Immich](app/docs/export.md), [print](app/docs/print.md)
  with soft proofing, or hand photos to other editors and focus stackers
  with [Edit In](app/docs/edit-in.md). Preview the chooser on any program card
  in Preferences › Plugins.
  [Add a preset or set up a custom editor, RAW preprocessor, or focus stacker](app/docs/edit-in.md#add-a-program) in Preferences › Plugins.
  [Set a default, hide chooser options, or reset a preset](app/docs/edit-in.md#customize-a-preset).
  Send a focus bracket with the [Helicon Focus chooser or a saved default](app/docs/edit-in.md#stack-a-focus-bracket-in-helicon-focus).
  TIFF and DNG results stay beside their original in the default local folder order.
  Immage picks up saved TIFF changes and new photos from the handoff.
  With **Results folder** empty, custom RAW preprocessors can return DNGs
  beside the RAW or in its **DxO** subfolder.
  Choose how to open a RAW, TIFF, or selection in PhotoCraft. Immage asks before
  sending a large render as a .psb, even when you have a default action.
  Edit a TIFF in place when Immage can confirm it is writable and unshared.
  The chooser rechecks sharing and folder writability before launch and
  explains permission changes in place.
- **Reuse your edits** with **Editing Presets** in the left panel. Combine
  adjustments, optional photo metadata, and darktable module presets, or apply
  [film looks](app/docs/presets-and-looks.md) from the right rail.
  Apply a preset to selected photos in the grid, then undo the batch as one
  action.
- **Make it yours** with eight themes, seven languages (English, French,
  German, Italian, Japanese, Portuguese and Spanish) and one-file backup of your settings.

Your originals stay untouched. Edits are saved automatically in XMP sidecars
beside your photos. Simple mode offers a selected set of darktable’s tools in a
fixed workflow. Advanced mode adds darktable’s own modules, including a Tone
equalizer curve with an exposure histogram and mask preview, and Color
equalizer curves for hue,
saturation and brightness. Sample the photo to set the white level or
locate a hue range on the graph. Preview guided-filter adjustments and
saturation weighting beside the photo. Color balance rgb can sample grading colors
and tonal references from the photo, graph the luminance ranges and preview
shadows, midtones and highlights masks beside the photo. AgX can set exposure
levels and the curve pivot from areas of the photo, display the tone mapping
curve and reset its color primaries. Base curve includes an editable point curve. RGB levels offers photo point pickers and automatic levels. Filmic rgb can graph its tone curve,
show how scene exposure maps to display levels, sample scene levels and
preview the highlight reconstruction mask. Exposure can measure or match the
lightness of a selected photo area. In Technical, Unbreak input profile can
set logarithmic levels from areas of the photo. In Detail, you can adjust and
preview wavelet scales, move existing Retouch shapes between layers, and
select camera noise profiles in Denoise (profiled).
Photographers who need every pipeline
control can continue editing in a compatible version of darktable.

**Using darktable already?** Try Immage on copies first. Immage 0.50.1 uses
darktable development revision `b06f8befde`, and stable releases may not read its newer
module or mask formats. See [darktable compatibility](app/docs/darktable.md).
Immage-specific sidecar conventions are documented in the
[developer XMP inventory](app/docs/dev/xmp-conventions.md).

## Download and install

Choose your platform on the [Releases page](https://github.com/Rhettus/immage/releases):

| Platform | Requirements | Download |
| --- | --- | --- |
| macOS | Apple silicon or Intel, macOS 15 or newer | `.dmg` (`arm64` for Apple silicon, `x64` for Intel) |
| Windows | Windows 10 or 11, x64; Windows on ARM through x64 emulation | `-setup.exe` installer |
| Linux | x86-64 or ARM64, glibc 2.35 or newer (Ubuntu 22.04 and later, including Linux Mint 22.x) | AppImage |

Immage needs at least 8 GB of memory; 16 GB and a GPU with OpenCL are
recommended. See [System requirements](app/docs/getting-started.md#system-requirements).

The Windows installer offers **Just for me** (under
`%LOCALAPPDATA%\Programs\Immage`, without administrator permissions) or
**Everyone on this computer** (under Program Files, requesting permission after
selection). Updates preserve the installation's location and scope.

Builds are not yet signed with a developer certificate; the release page
explains how to open them the first time. Immage checks for updates daily;
you can install them through **Preferences › About › Updates**.

For Linux launch options, see [Linux setup and troubleshooting](app/docs/preferences.md#performance).
The AppImage includes Immage's C++ runtime; the host still supplies glibc and
system WebKitGTK dependencies when the system webview is selected.

## Learn more

- [User guide](app/docs/README.md) for getting started, editing tools, and settings. Open Culling Preview from the [Library grid](app/docs/library.md#grid-culling-shortcuts).
- [Experimental tethering](app/docs/tethering.md) with OM live view, autofocus, High Res RAW capture and guided reference setup for automatic conversion of tethered film scans. The OM-1 Mark II also has an unvalidated Windows 11 USB prototype that requires WinUSB. On macOS and Linux, other USB cameras can use the live view, focus, settings and remote capture controls their camera supports.
- [darktable compatibility and module reference](app/docs/darktable.md).
- [Troubleshooting and reporting issues](app/docs/troubleshooting.md): diagnostics, the support bundle and the bug report form.
- [Design system](design-system/index.html): offline component examples and theme previews.
- [Developer docs](app/docs/dev/README.md): building, architecture and contributing to the code.
- [Credits and licenses](app/docs/credits.md): projects, AI models and map attribution.

## License

Immage is GPL-3.0-or-later. Bundled third-party content keeps its own license.
See [license details and source availability](app/docs/credits.md#license).
