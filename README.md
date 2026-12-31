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
  Drag the [Look](app/docs/adjustments.md#give-a-photo-more-punch-with-the-look-pad)
  or [Mood](app/docs/adjustments.md#set-the-mood-of-a-photo) dot to preview a change.
- **Adjust locally** with brushes, gradients, range masks,
  [AI selections](app/docs/masks.md), and [Heal & generative removal](app/docs/heal.md).
- **Go further** with [film simulation](app/docs/film-simulation.md),
  [film looks and presets](app/docs/presets-and-looks.md), negative conversion,
  HDR and panorama merges, and [AI Denoise](app/docs/adjustments.md#ai-denoise).
  AI Denoise and generative removal share one enhanced DNG per Bayer
  or X-Trans RAW.
- **Organize in folders**: browse, [import](app/docs/import.md), rate, tag,
  rename, move, and [find](app/docs/library.md#find) photos and videos, with
  optional Smart search, [Library Index](app/docs/library-index.md), and
  [Statistics](app/docs/statistics.md). Photos with
  [unreadable metadata](app/docs/library.md#metadata-reads-and-library-workers)
  stay in the grid; a save error names any field you need to replace.
- **See your trip on a [map](app/docs/map.md)**: find photos by place on a
  globe, play the way between them, and export it as a video.
- **Find the people in your photos** (Preview) with [People](app/docs/people.md):
  it finds and groups the faces on your computer, you name them, then find
  photos by who is in them. It is off until you turn it on, and the face data
  never leaves your computer.
- **Make photo books** in four bindings, with spreads you arrange and checks
  before you print: [Books](app/docs/books.md).
- **Cull faster** with [Auto Cull](app/docs/library.md#auto-cull) to detect
  sharpness, group bursts, and review side by side.
- **Work with your NAS and Immich** using
  [Immage Accelerator](app/docs/immage-accelerator.md) and
  [Immich integration](app/docs/immich.md).
- **Share your work**: [export](app/docs/export.md), [print](app/docs/print.md)
  with soft proofing, or open photos in other editors with
  [Edit In](app/docs/edit-in.md). Export with your presets from a script with
  the [command line](app/docs/command-line.md), or
  [edit photos with an AI assistant](app/docs/ai-assistant.md), also on the
  photo open in Immage.
- **Make it yours** with built-in themes, seven languages, and one-file settings
  backup, also from the [command line](app/docs/command-line.md).

Your originals stay untouched. Edits are saved automatically in XMP sidecars
beside your photos. For a full comparison of what each app offers, see
[Immage and darktable: feature differences](app/docs/immage-vs-darktable.md).

**Using darktable already?** As of 0.52.0, Immage follows the latest stable
darktable release (currently **darktable 5.8**) and shares its modules. Try
Immage on copies first if you use AI masks, and see
[darktable compatibility](app/docs/darktable.md). Immage-specific sidecar
conventions are documented in the
[developer XMP inventory](app/docs/dev/xmp-conventions.md).

## Download and install

Choose your platform on the [Releases page](https://github.com/Rhettus/immage/releases):

| Platform | Requirements | Download |
| --- | --- | --- |
| macOS | Apple silicon or Intel, macOS 15 or newer | `.dmg` (`arm64` for Apple silicon, `x64` for Intel) |
| Windows | Windows 10 or 11, x64; Windows 11 on ARM, natively (experimental) or through x64 emulation | `-setup.exe` installer (`x64`, or `arm64` for native ARM) |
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

- [User guide](app/docs/README.md) for getting started, editing tools, and settings. See the [Culling Preview keys](app/docs/shortcuts.md).
- [Experimental tethering](app/docs/tethering.md): live view, focus and remote capture for OM cameras, and for other USB cameras on macOS and Linux.
- [darktable compatibility and module reference](app/docs/darktable.md).
- [Troubleshooting and reporting issues](app/docs/troubleshooting.md): diagnostics, the support bundle and the bug report form.
- [Design system](design-system/index.html): offline component examples and theme previews.
- [Developer docs](app/docs/dev/README.md): building, architecture and contributing to the code.
- [Credits and licenses](app/docs/credits.md): projects, AI models and map attribution.

## License

Immage is GPL-3.0-or-later. Bundled third-party content keeps its own license.
See [license details and source availability](app/docs/credits.md#license).
