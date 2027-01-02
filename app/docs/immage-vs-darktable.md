# Immage and darktable: feature differences

Immage renders every photo with darktable's engine and saves edits in darktable
XMP sidecars. This matrix focuses on where the two applications differ.

For sidecar compatibility and the tool-to-module mapping, see
[Compatibility with darktable](darktable.md).

## Feature matrix

| Feature | Immage | darktable | Notes |
| --- | :---: | :---: | --- |
| **AI object masks** | ✅ | ✅ | Click an object to select it. Both run on your computer. |
| **One-click AI masks** | ✅ | ❌ | Immage finds the subject, sky, background, people, faces, and landscape areas for you. |
| **AI Denoise** | ✅ | ✅ | Immage saves a denoised DNG beside the RAW, shared with generative removal for Bayer and X-Trans RAWs. It can also denoise [in place](adjustments.md#denoise-in-place) as an edit, which darktable does not show. In darktable, use the **neural restore** module, which writes a new file. darktable’s AI features are off until you enable them in its preferences. |
| **AI upscaling** | ✅ | ✅ | Enlarge a photo 2× or 4×. Immage does this at export. darktable uses the **neural restore** module. |
| **Generative removal** | ✅ | ❌ | Remove AI-selected objects or areas you paint over and save the result to the enhanced DNG of a Bayer or X-Trans RAW or a new JPEG. |
| **Auto Cull** | ✅ | ❌ | Sharpness, subject focus, closed eyes, burst grouping, side-by-side review. |
| **Smart search** | ✅ | ❌ | Local, Immage Accelerator, or Immich. |
| **Simplified editing panels** | ✅ | ❌ | Familiar **Basic**, **HSL / Color**, and **Color Grading** panels by default. |
| **53 built-in film looks** | ✅ | ❌ | Live hover previews and strength slider (t3mujinpack). |
| **Zone System panel** | ✅ | ❌ | Dedicated B&W zone histogram and placement curve. |
| **Guided film negative workflow** | ✅ | ❌ | Step-by-step **Negative** conversion and **Calibrate roll**. |
| **Panorama merge** | ✅ | ❌ | Stitches overlapping RAWs into a new DNG. |
| **Heal, clone, fill, and blur** | ✅ | ✅ | One tool for all four in both: **Heal** in Immage, the **retouch** module in darktable. |
| **Edit In integrations** | ✅ | ❌ | Built-in presets for PhotoCraft, Helicon Focus, Macro Studio, DxO PureRAW, and custom apps. darktable needs a community Lua script to open other editors. |
| **Folder-first browsing** | ✅ | ❌ | Open any folder without importing into a database first. |
| **Offline library browsing** | ✅ | ✅ | See folders, photo counts, and camera details when a drive or NAS is offline. Immage uses the optional **Library Index**. darktable uses its library database. |
| **Statistics** | ✅ | ❌ | Cameras, lenses, settings, shooting hours, locations, and keeper rates with click-to-filter. |
| **Video browsing** | ✅ | ❌ | Browse, hover-preview, and play videos beside photos. |
| **Immage Accelerator** | ✅ | ❌ | Shared index and cached previews for network shares with offline sync. |
| **Immich integration** | ✅ | ❌ | Browse Immich libraries/albums and export directly to albums. darktable can upload to Immich with a community Lua script. |
| **Auto advance & pair format** | ✅ | ❌ | Advance after rating/flagging; choose RAW or JPEG first for pairs. |
| **Pipeline & module order** | ✅ | ✅ | Shown by default in darktable; available in **Advanced mode** in Immage. |
| **Raster masks** | ✅ | ✅ | Immage imports PNG/PFM raster masks in **Advanced mode**, preserves and displays darktable raster masks, and excludes them from presets/sync. |
| **Snapshots** | ✅ | ✅ | Compare the edit with named snapshots and restore one, until the app closes. Immage lists only the open photo’s snapshots, up to 10. darktable can also use one on another photo. |
| **Lua scripting** | ❌ | ✅ | User scripts, custom workflows, and community plugins. |
| **Photo map** | ✅ | ✅ | Immage has a [map of the open folder](map.md), which can also play a trip and export it as a video, and a map in **Statistics**. darktable has a separate map view. |
| **Slideshow view** | ❌ | ✅ | Play photos full screen, one after another. |
| **Broad export targets** | ❌ | ✅ | Includes PFM and community export targets. |
| **Stable release compatibility** | ✅ | ✅ | As of 0.52.0, Immage follows the latest stable darktable release (currently 5.8). |
| **Wider translation coverage** | ❌ | ✅ | Extensive community-maintained interface languages. |
