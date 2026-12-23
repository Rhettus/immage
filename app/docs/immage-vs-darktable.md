# Immage and darktable: feature differences

Immage renders every photo with darktable's engine and saves edits in darktable
XMP sidecars. This matrix focuses on where the two applications differ.

For sidecar compatibility and the tool-to-module mapping, see
[Compatibility with darktable](darktable.md).

## Feature matrix

| Feature | Immage | darktable | Notes |
| --- | :---: | :---: | --- |
| **AI masking** | ✅ | ❌ | Subject, Sky, Background, People, and Select Object (local). |
| **AI Denoise** | ✅ | ❌ | One RAW or a batch into new DNGs with before/after preview. |
| **Generative removal** | ✅ | ❌ | Remove AI-selected objects or brushed spots to a new DNG or JPEG. |
| **Auto Cull** | ✅ | ❌ | Sharpness, subject focus, closed eyes, burst grouping, side-by-side review. |
| **Smart search** | ✅ | ❌ | Local, Immage Accelerator, or Immich. |
| **Lightroom-style panels** | ✅ | ❌ | Familiar **Basic**, **HSL / Color**, and **Color Grading** panels by default. |
| **53 built-in film looks** | ✅ | ❌ | Live hover previews and strength slider (t3mujinpack). |
| **Zone System panel** | ✅ | ❌ | Dedicated B&W zone histogram and placement curve. |
| **Guided film negative workflow** | ✅ | ❌ | Step-by-step **Negative** conversion and **Calibrate roll**. |
| **Panorama merge** | ✅ | ❌ | Stitches overlapping RAWs into a new DNG. |
| **Unified Heal tool** | ✅ | ❌ | Combines heal, clone, fill, and blur with multi-spot selection. |
| **Edit In integrations** | ✅ | ❌ | Built-in presets for PhotoCraft, Helicon Focus, Macro Studio, DxO PureRAW, and custom apps. |
| **Folder-first browsing** | ✅ | ❌ | Open any folder without importing into a database first. |
| **Library Index** | ✅ | ❌ | Browse folders, counts, and camera details when a drive or NAS is offline. |
| **Statistics** | ✅ | ❌ | Cameras, lenses, settings, shooting hours, locations, and keeper rates with click-to-filter. |
| **Video browsing** | ✅ | ❌ | Browse, hover-preview, and play videos beside photos. |
| **Immage Accelerator** | ✅ | ❌ | Shared index and cached previews for network shares with offline sync. |
| **Immich integration** | ✅ | ❌ | Browse Immich libraries/albums and export directly to albums. |
| **Auto advance & pair format** | ✅ | ❌ | Advance after rating/flagging; choose RAW or JPEG first for pairs. |
| **Pipeline & module order** | ✅ | ✅ | Shown by default in darktable; available in **Advanced mode** in Immage. |
| **Raster masks** | ✅ | ✅ | Immage imports PNG/PFM raster masks in **Advanced mode**, preserves and displays darktable raster masks, and excludes them from presets/sync. |
| **Snapshots** | ✅ | ✅ | Compare the edit with named snapshots and restore one, until the app closes. Immage lists only the open photo’s snapshots, up to 10. darktable can also use one on another photo. |
| **Lua scripting** | ❌ | ✅ | User scripts, custom workflows, and community plugins. |
| **Map & slideshow views** | ❌ | ✅ | Built-in map and slideshow views. |
| **Broad export targets** | ❌ | ✅ | Includes PFM and community export targets. |
| **Stable release compatibility** | ✅ | ✅ | As of 0.52.0, Immage follows the latest stable darktable release (currently 5.8). |
| **Wider translation coverage** | ❌ | ✅ | Extensive community-maintained interface languages. |
