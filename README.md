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

- **Edit** with familiar tone, color, detail, and lens tools, or switch to
  [Advanced mode](app/docs/advanced-mode.md) for darktable's own modules.
- **Adjust locally** with brushes, gradients, range masks,
  [AI selections](app/docs/masks.md), and [Heal & generative removal](app/docs/heal.md).
- **Go further** with [film simulation](app/docs/film-simulation.md),
  [film looks and presets](app/docs/presets-and-looks.md), negative conversion,
  HDR and panorama merges, and [AI Denoise](app/docs/adjustments.md#ai-denoise).
- **Organize in folders**: browse, [import](app/docs/import.md), rate, tag,
  rename, move, and [find](app/docs/library.md#find) photos and videos, with
  optional Smart search, [Library Index](app/docs/library-index.md), and
  [Statistics](app/docs/statistics.md).
- **Cull faster** with [Auto Cull](app/docs/library.md#auto-cull) to detect
  sharpness, group bursts, and review side by side.
- **Work with your NAS and Immich** using
  [Immage Accelerator](app/docs/immage-accelerator.md) and
  [Immich integration](app/docs/immich.md).
- **Share your work**: [export](app/docs/export.md), [print](app/docs/print.md)
  with soft proofing, or open photos in other editors with
  [Edit In](app/docs/edit-in.md).
- **Make it yours** with built-in themes, seven languages, and one-file settings
  backup.

Your originals stay untouched. Edits are saved automatically in XMP sidecars
beside your photos. For a full comparison of what each app offers, see
[Immage and darktable: feature differences](app/docs/immage-vs-darktable.md).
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
| macOS | Apple silicon, macOS 15 or newer | `.dmg` |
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
