# Immage and darktable: feature differences

Immage renders every photo with darktable's engine and saves edits in darktable
XMP sidecars. Both produce the same image quality for shared darktable modules.
This page lists what each application has that the other does not.

For sidecar compatibility and the tool-to-module mapping, see
[Compatibility with darktable](darktable.md).

## What Immage has that darktable does not

### AI tools

All AI tools in Immage are optional and run locally on your device.

- **AI masking:** Subject, Sky, Background, People, and Select Object selections.
- **AI Denoise:** Denoise one RAW or a batch into new DNGs with a before/after preview.
- **Generative removal:** Remove AI-selected objects or brushed spots in **Heal** and save the result to a new DNG or JPEG.
- **Auto Cull:** Sharpness, subject focus, closed eyes, burst grouping, and side-by-side review (1 to 6 photos) with the **Best** frame pinned and **Full screen**.
- **Smart search:** Find photos by what they show, locally or via **Immage Accelerator** / **Immich**.

### Editing workflow

- **Lightroom-style panels:** Familiar controls (**Basic**, **HSL / Color**, **Color Grading**) by default, with darktable modules available in **Advanced mode**.
- **53 built-in film looks:** Live hover previews and strength adjustment (from t3mujinpack).
- **Zone System panel:** Dedicated black-and-white zone histogram and placement curve.
- **Guided film negative workflow:** Step-by-step **Negative** conversion and **Calibrate roll**.
- **Panorama merge:** Stitch overlapping RAWs into a new DNG you keep editing.
- **Unified Heal tool:** Combine heal, clone, fill, and blur with multi-spot selection.
- **Edit In integrations:** Built-in presets for PhotoCraft, Helicon Focus, Macro Studio, DxO PureRAW, and custom apps.

### Library, browsing, and integrations

- **Folder-first browsing:** Open any folder directly without importing it into a database first.
- **Library Index:** Optionally browse folders, counts, and camera details when a drive or NAS is disconnected.
- **Statistics:** Charts for cameras, lenses, settings, shooting hours, locations, and keeper rates, with click-to-filter.
- **Video browsing:** Browse, hover-preview, and play videos beside your photos.
- **Immage Accelerator:** Browse network shares from a shared index and cached previews with offline thumbnail sync.
- **Immich integration:** Browse Immich libraries and albums and export directly to albums.
- **Auto advance & pair format:** Culling options to move to the next photo automatically and choose RAW or JPEG first for pairs.

## What darktable has that Immage does not

### Interface and module defaults

- **Full module stack by default:** Every darktable module, instance, and pipeline order is always shown without switching into **Advanced mode**.
- **Native module parameters:** Controls in modules that Immage does not surface in its standard panels (see [Compatibility with darktable](darktable.md#tool-and-module-reference)).

### Automation and ecosystem

- **Lua scripting:** User scripts, custom workflows, and community plugins.
- **Mature community library features:** Map view, slideshow, and full database-driven collections/tags across very large catalogs.
- **Broad export format set:** Includes PFM and other specialized formats, plus community export targets.
- **Stable release compatibility:** Guaranteed sidecar compatibility with the stable darktable release on your computer (Immage may track a newer darktable development revision).
- **Wider translation coverage:** Extensive community-maintained interface languages.
