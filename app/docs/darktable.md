# Working with darktable

Immage saves photo edits in darktable XMP sidecars. You can open those photos
in darktable and continue editing there. Panorama Merge creates a new DNG,
which you can edit in either application.

## Compatibility

As of 0.52.0, Immage follows the latest stable darktable release (currently
darktable 5.8). Both applications share the same darktable modules. Immage AI
masks use a format that darktable cannot read directly. If you use both
applications, try Immage on copies first and keep unfamiliar sidecar entries.

## AI Denoise in place

[AI Denoise in place](adjustments.md#denoise-in-place) is an edit that only Immage
can show. It is off until you turn it on.

darktable opens a photo with this edit, says that a module is missing, and shows
the photo with its noise. When darktable saves the photo, it removes AI Denoise
from the edits. To use a denoised photo in darktable, save a
[denoised DNG](adjustments.md#ai-denoise) instead. DNG is the default.

[Generative removals made in place](heal.md#remove-in-place) are the same:
darktable shows the photo with the removed objects, and drops the removals when
it saves the photo.

## Immage information in sidecars

Immage stores settings in XMP sidecars. Keep unfamiliar sidecar entries when
you edit the same photo in both applications.

## Tool and module reference

Immage edits use darktable modules. The table shows which darktable tool
corresponds to each Immage control.

Immage keeps the full darktable edit, including modules it does not control.
You can change only the controls listed below. If a module has settings that
Immage cannot show, its values stay as saved until you change one of its
Immage controls.

Use **Preferences › Modules** to choose the module for new edits. The default
uses AgX choices for most tools, Exposure for **Blacks**, and Contrast &
Texture for **Clarity** and **Texture**. Existing photos keep their current
module. Tools with alternatives have
a module menu beside their name; choose **Set as default** there to update the
preference. Global and mask tools can use different module choices. See
[Module preferences](preferences.md#modules).

| Immage control | darktable tool |
|---|---|
| Treatment, White Balance | Color Calibration or Color Equalizer |
| Exposure | Exposure |
| Blacks | Exposure, AgX or Sigmoid |
| Contrast, Highlights, Shadows, Whites | AgX, Sigmoid, Color Balance RGB, Tone Equalizer or Shadows and Highlights |
| Vibrance, Saturation, Color Grading | Color Balance RGB or Color Equalizer |
| Clarity, Texture, Sharpening | Contrast & Texture, Local Contrast, Sharpen or Diffuse or Sharpen |
| Dehaze | Haze Removal |
| Tone Curve | Tone Curve or RGB Curve |
| HSL / Color, B&W Mix | Color Equalizer |
| Noise Reduction | Denoise (profiled) |
| Lens Corrections, Defringe, Hot Pixels | Lens Correction, Chromatic Aberrations, Hot Pixels |
| Transform, Crop, Straighten | Rotate and Perspective, Crop |
| Masks | darktable drawn masks, parametric masks and Immage AI selections saved as paths |
| Heal and Clone | Retouch |
| HDR Merge | darktable HDR merge |
| Panorama Merge | Creates a DNG panorama |
| Negative | Input Color Profile and Negadoctor |
| Film Simulation | Film Simulation |
| Looks | darktable styles |
| Export borders | Framing |
| Print and Soft Proof | Print and Output Color Profile |
| Keywords | darktable tags |
