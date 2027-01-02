# Masks in darktable's pipe

How a mask with its local sliders becomes darktable history, and why it is
built that way. The [diagram](diagrams/masks.svg) shows the same for one
mask. The [code map](code-map.md) says where each part lives; the comments
beside the code hold the details this page leaves out.

A mask in Immage works the way masks do in most photo editors: one mask, and every local
slider on it. darktable has no such thing. There, a mask belongs to a module
instance, so a darktable user who wants exposure and warmth in the sky makes
two instances and gives each the same mask. Immage builds exactly that, for
every slider the mask uses, out of ordinary darktable parts:

- the mask's shapes are a darktable **flexi mask group**
- each module a slider sets gets an **instance named after the mask**, with
  that group as its mask
- Immage places those instances in the pipe, after one fixed module, the
  [mask anchor](#where-the-instances-run), in an order the user cannot
  change

Everything is ordinary history, saved in the XMP sidecar. darktable opens the
photo with the same instances and masks and renders it the same.
The [XMP conventions inventory](xmp-conventions.md) records Immage's naming
and recipe encodings and their compatibility contract.

## The shapes: one mask group

The engine's `mask` command (`_mask` in [main.c](../../../engine/main.c))
turns a mask's shapes into a darktable flexi group named `immage: <mask>`
(darktable's `dev-doc/masks_data_model.md`). A flexi group's first point
is a marker saying how its members combine. Runs of added shapes go into a
group whose members fold by maximum; a subtracted shape is taken away by a
flexi difference group. An instance using flexi groups has `mask_mode`
`DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI`. darktable converts the classic
groups it finds in older edits (`src/develop/masks/migrate_legacy.c`) when it
loads them, moving subtraction from each member's state to a marker, so
the engine writes flexi groups itself, which loading leaves alone. Its
readers (`_flatten`, `_shape_json`) walk any flexi tree back to the panel's
list of added and subtracted shapes, so an edit saved under the earlier
pin, which darktable migrates on load, reopens with the shapes it was made
with. Brush, path,
linear and radial gradients become darktable's brush, path, gradient and ellipse
forms. Hand-drawn paths (`Path` in `masks.ts`, geometry in `pathModel.ts`) are
named `#k` (so `masks_masks` does not mistake them for AI object paths `#k.i`),
keep darktable's per-point `NORMAL`/`USER` state (`smooth`) and uneven borders
(`borders`) across round trips, and feather outward only as darktable renders
them. A `DT_MASKS_CIRCLE` added in darktable to an Immage mask is read back as
an equal-radius ellipse (`_shape_json`). A linear gradient's `curvature` and `fade` are darktable's `curvature`
and `state`; both are left out at their defaults. The bend is a length over a
length squared in shown-image diagonals, so the engine scales it by the inverse
of the width's factor (`_shape`, `_shape_json`), and a crop can take it past
darktable's own limit of 2. The page's `coverage` (`masks.ts`) draws the same
curve and soft fade for the overlay (`verify/curved-gradient.test.mjs`). The
panel's Curvature slider is 50 times the stored value; the bend handle
(`bendAt` in `MaskOverlay.tsx`) keeps a fixed place along the edge and moves
only across it. The soft fade has no control and is only carried. Positions go
between the page and darktable through `session_distort` (`engine/session.c`),
at the photo's full size: darktable's flip mirrors about the last pixel of its
last render, which moved a turned photo's shapes. AI selections (Object, Subject, Sky, Depth Range and the rest) are
traced into path forms, so the model is needed only when the selection is
made, never to render. A Subject, People or Object selection over a plain,
colorful background is built so its feather stops at that color; see
[Selections over a plain background](#selections-over-a-plain-background).

Color and luminance ranges are not drawn shapes. The engine builds them as
darktable converts a classic parametric mask, in a flexi product group named
`immage ranges: <mask>` (`_set_ranges_group`). Its members are the mask's shapes
group, when it has shapes, and a **channels group** (`immage channels: <mask>`,
a product group too) holding one parametric element per channel, so the ranges
stay r = hue x chroma x ... The group's value is S x r. The instances that blend
in scene-referred RGB, where the ranges were measured, take that group; the
rest take the shapes alone (`_apply_ranges`). The refinements
(feather, blur, detail, contrast) are blend parameters in the same way. The
mask's Opacity slider is each instance's opacity.

**Invert.** Without ranges (and on modules that drop them) an inverted mask
sets `DEVELOP_COMBINE_MASKS_POS`, giving 1 - S. With ranges that would give
1 - S x r, which turns a shape shown as taking away into everything outside it
(the page shows an inverted mask's shape modes flipped, `flipMode`, which is
exact for 1 - S). So `_apply_ranges` instead sets `DT_MASKS_STATE_INVERSE` on both
members of the ranges group: (1 - S) x (1 - r), the shapes as shown inside the
inverted range. `maskAt` and `overlayPixels` in masks.ts compute the same.
`_instance_inverted` reads the new form, and an older edit's flat channel members
with `MASKS_POS`; the next `masks` call rebuilds those to the new layout.
`masks_attach_mask` invalidates the pipe caches, as the members' state is
not in a piece's cache hash. `verify/mask-invert-ranges.py` checks the formulas.

## Selections over a plain background

darktable feathers a path outward only. An AI selection's outline is
therefore traced half a feather inside the subject's edge (`_trace_json`
in [main.c](../../../engine/main.c)), so the feather fades out about half
a feather beyond it. Lift that by a stop and the fade shows on the
background as a halo, worst over water or sky.

Where the background is one plain, vivid color that the subject's edge
stands clear of, the engine builds the selection so the feather stops at
that color instead:

```
Subject, People or Object, adding to a mask
│
├─ not the mask's first shape (the app asks only when it starts one),
│  or taking away from a mask ──────────────────────► default outline
├─ Fit to Background turned off ───────────────────► default outline
│
└─ _backdrop() looks at a ring 0.3-1.2% of the long side outside it
   │
   ├─ under 75% of the ring colorful (Cz/Jz ≥ 0.1) and near
   │  one hue ─────────────────────────────────────────► default outline
   ├─ the ring's median Cz/Jz under 0.25 (pale)  ──────► default outline
   ├─ over 10% of the band just outside the edge dull
   │  or near the window's ends (unclear) ─────────────► default outline
   ├─ the hue window crosses hz 0/1 ───────────────────► default outline
   │
   └─ otherwise ───────────────────────────────────────► backdrop mask
```

The **default outline** is the outline half a feather inside the edge, as
before.

The **backdrop mask** is three members in darktable's group, folded in
order (`_object_shapes`):

1. the outline on the edge, so its feather goes over the edge
2. ∩ a parametric shape that takes the background's hue window out
   (`_backdrop_shape`), so that feather stops at the color
3. ∪ the outline a whole feather inside the edge, whose feather ends at the
   edge, so the subject keeps its mask wherever its own colors match the
   background (a blue-shaded white chest over blue water)

That is max(inset, min(edge, not background)). It is never below the
inset outline, so the hue cannot cut holes in the subject, and outside the
edge it is the edge outline's feather less the background color.

The app keeps the edge outline, the window and the default outline on
the object shape as `backdrop` (`ObjectShape` in
[masks.ts](../../src/masks.ts)), and the engine reads them back from the
shapes' names (`#k.i~` for the edge paths, `#k~` for the hue shape,
`#k.i^` for the default outline). The shape's Feather section has a
**Fit to Background** switch, on by default: off, the engine uses the
default outline and names the hue shape `#k~off`. Whichever members are
not in use are kept with darktable's disabled state, which its group
passes over, so the switch, or moving the shape first in its mask, comes
back to them after the photo is opened again.

The models' results, SAM's encoding, the faces and the guide are kept under one
key (`_ai_key_t`): photo, size and `geometry`, darktable's hash of the enabled
distort modules (`dt_dev_hash_distort_plus`), as a flip or a moved crop keeps
the size.

darktable's own pixel and raster shapes reach the page as an id only, so the
engine keeps each one that a write or a delete has seen, with its member
settings, for the open photo (`_keep_members`, `_kept_member`); an Undo that
names the id puts it back. `masks_mask` builds the new members beside the old
ones: a refused shape restores the mask and adds no history.

A selection stored as pixels (the usual case: `pixels` beside `backdrop`
in the reply, `_trace_json` in ai.c) builds the same fold from the one
stored entry instead of paths (`_object_pixels`):

1. the matte grown: element refinement blur `_BACKDROP_GROW` (0.4% of the
   shorter side) lifted by mask brightness `_BACKDROP_LIFT` (0.8), named
   `#k~` (a `DT_MASKS_OBJECT`)
2. ∩ the same hue shape `#k~`
3. ∪ the matte eased inside its own soft edge: mask brightness
   −`_BACKDROP_EASE` (−0.4), named `#k`; the user's feather is this
   member's blur

The model's matte is made at about 1024 pixels, so on a full-size photo
its edge is soft over many pixels and lands partly on the backdrop. The
color, read at full size, cuts that spill and takes in strands the grown
matte reaches. On a synthetic subject before flat blue, against the path
version: the mask 1-3 px outside 0.08 (0.13), strands outside the outline
0.14 (0.01), a backdrop-colored part inside 0.12 (0.08), the rim 1-3 px
inside 0.93 (0.93). Off, or not the mask's first shape, members 1 and 2
are disabled and `#k` is the plain matte with the feather blur. `masks`
reads the pixel object back with `backdrop` {range, off} and empty
`paths`; `#k~` objects are passed over there.

The app's own overlay drawn from the paths would show the inset outline
alone, missing the rim and any part thinner than two feathers, such as a
beak, and for pixel masks would show only the coarse trace instead of the
`.dtdata` matte. Masks that use a backdrop (`readsBackdrop`), carry stored
pixels (`hasPixels`), or are refined (`isRefined`) therefore show the
engine's `mask_map`. When a mask has no module instance yet, `masks_mask_map`
temporarily attaches the mask's group (or ranges group, honoring `invert`)
to an unused scene-referred module on `_s.ppipe` and restores that node's
parameters, enabled state, and cache before returning, leaving history and
subsequent renders untouched.

Each limit stands for a failure seen on a test photo:

| Limit | What fails without it |
|---|---|
| cover 75% | a busy background: the edge outline's wider feather goes through wherever the ring is another color |
| vivid 0.25 | a child before a cream wall: the faint hue drops in and out of the window with the noise, speckling the edge |
| clear 10% | a face before green leaves, hair over pale bokeh: the same speckle, from the pixels at the window's ends |

On a stilt over water, the mask 1-3 px outside the edge fell from 49% to
31% and 4-10 px from 16% to 11%, while the rim 1-3 px inside rose from 70%
to 80%. Blurring or feathering the hue shape cleared the speckle but gave
the halo back, which is why the limits keep such photos out instead.

darktable evaluates the hue shape with the module's own blend parameters
(`masks/parametric.c`), which `_apply_ranges` never inverts, so its own channel
takes the color out.

## The adjustments: one instance per module

Each local slider maps to a module in `localMaps` in
[manifest.ts](../../src/manifest.ts). Sliders on the same module share an
instance:

| Local sliders | Instance of |
|---|---|
| Temp, Tint | color calibration |
| Exposure, Blacks | exposure |
| Contrast | color balance rgb, or contrast equalizer (`atrous`) |
| Whites, Saturation, Hue, Color Grading | color balance rgb; Saturation, or the saturation curve (`satcurvergb`) |
| HSL | color equalizer |
| Highlights, Shadows | tone equalizer, or shadows and highlights |
| Texture | diffuse or sharpen, or contrast & texture (`<mask>#texture`) |
| Clarity | local contrast, or contrast & texture |
| Dehaze | haze removal |
| Noise | denoise (profiled) |
| Defringe | chromatic aberrations |
| Sharpening | sharpen, or a second diffuse or sharpen (`<mask>#sharpen`) |

Where a tool has alternatives, Preferences › Modules › Masks chooses them
independently from Global. `MASK_MODULE_CHOICES` lists the supported local
options; the default masked Contrast is color balance rgb, since AgX cannot
run inside a mask. Session initializes new masks from these scoped preferences
and infers loaded masks' choices from their instances. Each mask stores its
`mod_*` selections in `Mask.values`; rendering and sharing resolve those
before the photo's global values. Used adjustments keep their modules when
Preferences closes, while unused tools take the current mask preferences.

For masked contrast equalizer, `mod_contrast = 2` shows ContrastEqualizer in
the mask's Tone group. `equalizerMap` maps the same 30 `ce_*` controls as the
global graph to the mask's own atrous instance. Its first three channels are
neutral at 0.5 and the two noise channels at 0; enablement uses those defaults,
and reload keeps the values' 0.001 precision. Atrous instances are not merged.
Color balance rgb still carries the other local controls, with its Contrast
written at neutral when the mask selects atrous.

Masked saturation curve works the same way: `mod_saturation = 2` shows
SaturationCurve in the mask's Presence group (not in black and white), the
same `sc_*`/`sb_*` controls as the global curve go to the mask's own
satcurvergb instance, which is not merged, and color balance rgb writes the
mask's Saturation at neutral. Reload keeps the points unrounded.

Local Whites is color balance rgb's highlights brilliance, not the tone
mapper's white point: AgX and sigmoid apply to the whole image and cannot be
masked. The `localMaps` comments give the reasons for the other mappings.

An instance is made when its first slider moves, starts from the module's
defaults for the photo rather than from the global instance's settings, and
is switched off, keeping its settings, when the mask is hidden or the Before
view is on.

## Where the instances run

The **mask anchor** is the usual place in the pipe where masks' instances
run: just after the photo's own **color
balance rgb** (`_MASK_ANCHOR` in main.c). In darktable's v5.0 module order
that is the last scene-referred color module before the tone mapper.
`_named_instance` moves each new mask instance there, and a color or
luminance range is sampled from the anchor's output (`sample`,
`_STAGE_ANCHOR`). Running there means:

- the data is linear and scene-referred, so a local +1 EV is exposure's
  own +1 EV under the mask, and AgX or sigmoid tone-maps it with the rest of
  the photo
- every instance sees the same input, so the values a color or luminance
  range was sampled at (`sample`, read at the anchor's output) are right for
  all of them
- the global modules ahead of the tone mapper have run, so a mask adjusts
  the photo as the global sliders left it

Two modules stay where darktable normally runs them, ahead of the anchor:

- **denoise (profiled)**, because its noise profile describes the camera's
  data at that point and not the data after exposure and color calibration
- **haze removal**, because after the anchor its ambient light estimate goes
  negative and a positive strength has nothing to remove. On a converted
  negative that position is the film, before negadoctor inverts it, so while
  negadoctor is on the masks' haze removal instances run after the anchor,
  on the print, where the estimate holds. `masks_place_haze` (masks.c) moves
  them across from `session_changed` and on open, in pipe order, and back
  after the base instance when the conversion is turned off

Modules that already run after the anchor, such as local contrast, stay
where they are.

Advanced masking uses `MASK_MODULES` in `manifest.ts` to allow only blendable
modules suitable for local adjustments. Its `anchor` flag is sent as `anchored`
when creating the named instance. Early-stage modules can retain their natural
position; modules already later than the anchor stay later. Mask cards follow
the engine's processing order and cannot be reordered independently. In
darktable the user can move them like any instance.

## Advanced mask instances

The `instances` reply identifies a mask-owned instance with `owner: "mask"`
and its mask name in `mask`. Global Adjustments excludes these instances;
the selected mask's Advanced cards address them by operation and priority.
Delete and restore require the matching mask name. Other global instance
actions and presets remain unavailable on mask-owned instances.

The `masks` reply includes owned modules beyond those requested in
`localFields()`. Its `extra` flag identifies parameters outside the local
map that differ from defaults, or a module with no local map. Its `state`
contains the complete parameter blob and enabled flag, with `blend: null`;
restoring it preserves the destination's mask identifiers. `Mask.moduleStates`
retains these snapshots for duplication, copying and undo. The frontend keeps
explicit module on/off choices separately from temporary hiding and the
physical disabling of instances used by sharing. Editing a card refreshes the local
slider values; editing a local slider invalidates the corresponding card.
Hide and Before update every owned instance, including advanced-only modules.

## Sharing instances between masks

With an instance per mask, a frame costs a run of the module for every
mask: color balance rgb is some 30 ms a draft frame, so ten masks on it are
ten runs. Worse, each new instance went in right after the anchor, ahead of
the older ones, so a drag on the newest mask reran every older mask's
instance as well. At ten masks a draft frame took about 340 ms, and the
cost grew with every mask added.

Sharing makes the cost depend on how many *kinds* of adjustment the masks
make, not on how many masks there are. It rests on how darktable blends a
module into the image. With the normal blend mode an instance's output is

    out = in + m · (module(in) - in)

where `m` is its mask at that pixel, 0 to 1. The module runs over the whole
image once; the mask only decides how much of its change each pixel keeps.
So one instance set to a strength `S` stands in for a mask that wants
strength `s` wherever its mask counts `s / S`. For a module whose change
grows roughly in step with its strength, which over a slider's range color
balance rgb's does, that is close to the mask's own instance.

Many masks then fit on one instance: its mask is the sum of theirs, each
member counted at `s / S` times its own opacity. darktable already has such
a mask, a flexi group whose members add (`DT_MASKS_STATE_FLEXI_SUM`), and
drawing it is far cheaper than running the module once per member. Overlapping masks add
up.

In Immage, for the modules marked `merge` in `localMaps`, `planMerge` in
[localMerge.ts](../../src/localMerge.ts) does this (the
[sharing diagram](diagrams/mask-sharing.svg) shows four masks on two
shared instances):

- a shared instance, `immage local: <op> <n>`, runs once for several masks
- its drawn mask is a **combined mask**, `immage combined: <op> <n>`
  (`_combine` in main.c): the members' own groups, summed, each at an opacity
  that scales the shared instance's strength down to that member's own
- each mask keeps its own instance too, switched off, holding its settings
  so they can be read back

An operation listed in a mask's `extra` state never shares an instance:
`planMerge` leaves that mask's own instance active so its complete parameters
render. Other operations on the same mask can still share.

Only masks whose settings point the same way can share an instance, since
it has one set of params. Masks are grouped either by that direction, or one
group per slider and sign with the mask's other sliders at neutral,
whichever needs fewer instances. The second puts any number of masks with
the same ranges and refinements on at most two instances per slider. A
shared instance is set strong enough for where its members overlap most,
because the combined mask stops at 1, and never weaker than its strongest
member, which therefore renders exactly. The comments in `planMerge` give
the arithmetic.

Some masks cannot share (`canMerge`) and keep their own instance on: an
inverted mask with ranges (darktable inverts a drawn mask and its ranges as
a whole, which no member of a sum can be), a mask of ranges alone (no drawn
mask to be a member), and a mask with refine Contrast (it curves the mask
before the instance's opacity). Ranges and refinements are an instance's
blend parameters, so masks share only with masks that have the same ones,
which the shared instance carries.

While a mask is dragged, `Session.pump` lifts it out of the shared
instances onto its own (`Session.lifted`). Its own instances run after the
shared ones, so the drag frames rerun only those, and the others' combined
mask stays in darktable's cache. It joins the shared instances again before
the frame at release. `_combined_member_changed` keeps a combined mask
current when a member is reshaped or deleted.

What it bought, from the benchmark's masks table
([SUMMARY.md](../../../benchmarking/SUMMARY.md), median across photos,
CPU):

| Step | Instance per mask | Shared |
|---|---:|---:|
| 5 masks, drag on the newest, draft | 187 ms | 73 ms |
| 10 masks, drag on the newest, draft | 340 ms | 82 ms |
| 10 masks, drag on the newest, release | 1,377 ms | 409 ms |
| 10 masks, newest shape moved, draft | 358 ms | 99 ms |
| 10 masks, drag on the oldest, release | 192 ms | 396 ms |

The last row is the price: the oldest mask's instance used to run last, so
a change to it reran only that, where now its release reruns the shared
instance. The approximation is close: separate masks render within dE p99
of about 1 of 255 of their own instances, and where many masks overlap
within about 8.

A new darktable module could have done the same exactly, but would have
meant changing darktable (`src/common/iop_order.c`); sharing uses only
parts darktable already has, so the photo still opens and renders the same
there.

A photo whose masks were made before sharing keeps its own instances until a
mask is next edited; that edit sends every mask again, which moves the photo
over to shared instances.

## In darktable

Opened in darktable, a photo with a mask "Sky" shows:

- in the mask manager, the group `immage: Sky` with its shapes, a group
  `immage ranges: immage: Sky` when the mask has ranges, and a group
  `immage combined: ...` for each shared instance
- in the module list, the instances named `Sky` (and `Sky#sharpen`), and
  `immage local: ...` for the shared ones, each with its drawn mask, ranges
  and refinements in its blending panel
- the mask's own instances that a shared instance stands in for, switched
  off

Changes made there are kept by Immage, which finds a mask's instances by
name. An instance renamed in darktable is no longer one Immage recognizes as
the mask's, but it stays in the history and keeps rendering.

## Linux AppImage AI loading diagnostics

`app/scripts/diagnose_ai_appimage.sh` temporarily overrides `DT_ENGINE_BIN` with
a report-local shell wrapper. It resolves the packaged engine through `APPDIR`,
preserves its stdin/stdout protocol and arguments, adds `-d ai` after the core
arguments, and redirects native stderr into `engine-ai.log`. Native performance
lines also go there rather than through the app's performance parser for this
one diagnostic run. No application rebuild is needed, including for the
0.41.0-based launcher test image. The script collects launcher output, platform
and AppImage identity, and before/after Object model sizes/checksums/config,
then creates a tar.gz after the app exits. It does not gather arbitrary app
configuration or photos. Avoid Relaunch: a restarted process can outlive the
collector's original app process and continue writing after archiving.

The ordinary engine log only enables `-d perf`, so generic `cannot load` errors
can omit the ONNX session or segmentation failure. `withModel` reinstalls once
per request after that error; repeated downloads do not prove repeated network
failures. Check the native diagnostics before deleting models or changing the
runtime. Object requires `encoder.onnx` and `decoder.onnx`; Subject's independent
model success is not a complete Object load test.

Run `python3 -I scripts/test_ai_diagnostics.py` for command-line fixtures that
check wrapper argument preservation, AI logging, exit-status reporting, model
metadata and archive creation. These fixtures never start a GUI. The engine passes `--models` into core configuration as
`plugins/ai/models_path` and enables AI **before** `dt_init`, after incoming core
arguments. The global model registry and inference environment therefore inspect
the same folder, even with a stale saved path or an already-enabled profile.
Previously, Object loaded both ONNX files but checked the default darktable
folder for their version, reporting a valid model as incompatible version 0.0.
`_seg_ready` refreshes registry status alongside the inference environment before
loading, so downloads after startup are recognized. Minimum model version
validation remains enforced.

Run `python3 scripts/test_ai_model_path.py` with a built AI engine and the
cached model in `build/ai-models/mask-object-sam21-small`. The dev build's
engine has no ONNX Runtime in darktable's plugin folder, where a built app
carries it (`bundle_engine.py`), so this test and `verify/shim.mjs` set
`DT_ORT_LIBRARY` to the build's own `build/_deps/onnxruntime/lib` copy
unless it is already set. This headless regression uses isolated
profiles, copied configuration and read-only references to cached weights. It
checks enabled/disabled startup settings, a persisted enabled profile, conflicting
core model paths, paths with spaces, installation after startup, and rejection
of an incompatible version. It uses no GUI or downloads.

## AI recipes and paste

Object components carry an optional `ai` recipe containing the selection kind,
normalized object prompts, and the outline/backdrop options. Depth components
already carry their near/far range. The engine converts object prompts to input
coordinates when storing recipes and back to shown coordinates when reading them.

A face mask's recipe has kind `face`, its `parts`, and the `points` of the
faces picked in the Face card (their boxes' centers; none for all faces). Those points are shown-image
coordinates converted like an object's, but they are not darktable object
prompts. On paste the points are dropped and the parts are applied to every
face of the destination; its model is never downloaded there
(`withInstalledModel`).

Recipes live in disabled, marker-only mask groups named `immage-ai-v1:`, with
base64 JSON split into bounded name chunks by component and chunk number. These
groups have no rendered shapes; ordinary darktable mask history and XMP preserve
them with the mask, including virtual copies and paste snapshots. Renaming masks
does not affect recipe association. Replacing a mask's shapes replaces its recipe
groups too.

`runPaste` validates recipes before preparing targets, settles copied image
settings, then regenerates each AI component on the active destination engine
session before replacing its masks. Previous settings uses the same transaction
for its single target. Undo/redo restores generated results from snapshots.
Legacy object components without recipes are rejected rather than inferred from
editable mask names; legacy depth components remain regenerable.

Preset previews restore module topology after rendering, including removing
instances created only for a preview. This keeps module order out of the saved
edit and prevents preview tiles from invalidating paste snapshot hashes.

## Copying masks by meaning

Drawn masks are copied in place unless the copy asks to match them. The
Copy Settings dialog lists the masks `planOf` can read (`matchable` in
`maskScene.ts`, returned by App's `readCopyModules` from the session it
already opens) with a **match on each photo** box each. Nothing else runs
until one is checked: then `CopyDialog` calls App's `readCopyMasks` once, in
an engine turn, on the open photo or on a grid photo opened in the
background, for the checked masks not read yet (`masksToRead`), one read at a
time. Unchecking every mask or closing the dialog stops it before its next
step (a model already running finishes); Copy waits while a checked mask is
being read or is still to be read. A read that fails, or gives nothing while still wanted, marks
its masks as unreadable: they are copied in place, said so, and not read
again.

`maskScene.ts` gathers the source's maps on a grid of 256 pixels on the long
side: the landscape model's areas (`ai_mask` with no stored pixels, so nothing
is written beside the photo), the scene luminance in EV from thirteen
`range_map` luminance ranges two EV apart (each fades linearly in luminance
over the two EV below its level, so a point inside a fade gives its exact
level), and each shape's coverage (`shapeCoverage`). The readings run in
`maskReading.worker.ts` (inline under Node). The Subject model, several times
slower than the landscape model, runs only when a reading is `unsure` (under
`SURE`, 0.8), and those masks are read again with it. Its run peaks at about
6.5 GB and nobody asked for it by name, so `subject_model_fits`
(memory_budget.rs) is asked first: with under 7 GiB available, or under memory
pressure, the first readings stand and `lowMemory` makes the dialog say so.
Pasting a mask that is itself a Subject selection still runs the model.

`maskReading.ts` does the rest without the engine:

- `planOf` reads masks of brushes, hard ellipses and hard paths (`drawn`), and AI area
  masks that carry other shapes (`ai`). Masks with ranges, pixel or raster
  members, depth ranges, faces or Select Object are pasted as before. A
  drawn mask with a gradient, an ellipse feathered over more than 10% of its
  radius, or a path feathered over more than 2% of the photo's shorter side
  (`isSoft`), or with brushes of different densities, is copied in
  place; one shared density goes across as a share of the mask's opacity. A
  mask starting with a subtract starts whole at full strength, so a lighter
  brush on it counts as a second density.
- A drawn mask covering 85% of the photo or more stays in place (`whole`).
  Otherwise it is compared with every area, the tones below or above each 5%
  level of the source's EV, and each area's dark or bright part, by soft IoU.
  Tones taking in less than 3% or more than 80% of the photo are not offered.
  A tone's soft edge is tried at 0.1, 0.25, 0.5 and 1 EV; an area's dark or
  bright part uses a quarter of the source's 5-95% spread of tones
  (`toneFeather`). Each description is also tried spread by 2% and 4% of the
  width (a loose brush spills), an area also shrunk by the same (a careful
  brush stops short of its edges) and as an ellipse from its moments; each
  looser try costs 0.03 a step, and a part of an area 0.04. The best at
  `THRESHOLD` (0.65) or more stands for the mask.
- An add stroke with less than half its coverage where the reading reaches
  (`reach`: the description loosened as it was matched) is away from it. With
  an area reading, such strokes stay in place after the area as long as the
  rest still reads the same; with a tone, the mask stays in place (`strays`),
  since the range would narrow them. Kept brushes go at full density, since
  the opacity carries it.
- Every subtract that takes something away stays, in order: `kept` when half
  of it is inside the read area (a hole) or it cuts a kept stroke, `fix`
  otherwise (a trim of the brush's spill, which the area's own edge replaces;
  the dialog may leave it out). One that later adds painted back, all but 20%
  of what it took (`UNDONE`), is dropped. Of one painted back in part, the adds
  that gave back 10% or more (`GRAZE`) stay after it, with its kind.
- An AI mask's strokes are read in order, each by what it changed in the mask
  so far, against what each description would change from the same mask. The
  mask's own areas are not offered. An add can only be an area (a range only
  narrows a mask); a subtract can be an area or a tone, which becomes the
  mask's one luminance range. Soft and partial strokes stay in place. A stroke
  under the threshold is a `fix`: kept in place unless the dialog's **Leave
  out** box is checked (`shapesOf`); a mask whose strokes are all fixes is
  still a reading, so the box is offered. With no areas at all (models
  missing or failed) the mask stays in place (`noAreas`).

`meaningOf` returns the parts in order (`read`, `kept` or `fix`), what was
read, and the opacity share, or why the mask stays in place (`NoMeaning`).
The dialog shows a line for each (`meaningLine`); `matchedShapes` gives
`makeClip` the shapes of the matched ones as `byMeaning`.

On paste `recalculateAiMasks` finds each area on the target as for any AI
mask. A one-click area (Subject, Background or a landscape kind, with no
clicked points) that finds nothing counts as covering nothing
(`withoutAbsent`): the shapes that then change nothing go (an add over a
whole mask, a subtract from an empty one), and a mask left with no drawn
shape is the whole photo (`WHOLE_FRAME`, an ellipse past every corner) or
nothing. A non-inverted mask whose added area went, with no other area
added, is left out, as is one covering nothing, or an inverted one with a
range that would need an empty shape; the names go to the paste's result as
`maskSkips`, and `masksSkippedText` (`pasteMessages.ts`) adds them
to the status line. Select Object, a face or a depth range finding nothing
still fails the paste.

benchmarking/mask-reading/ measures the reading: `scenes.mjs` saves each
photo's areas and tones once, `evaluate.mjs` reads simulated masks against
them, and `timing.mjs` times a copy and a paste onto 20 photos. Its README has
the results.

## Assistant mask tools

The MCP server's `list_masks`, `add_mask`, `edit_mask` and `delete_mask`
([mcp/masks.ts](../../src/mcp/masks.ts)) run on both hosts and change masks
only through the Session methods the Masks panel uses. So the engine sees the
same `mask`, `set` and `mask_delete` requests as from the panel.

- A call is checked in full before its first change, including the engine
  `sample` calls of a range picked at a point (`sampledRange`, as the range
  tools' click). One fault refuses the whole call. A call that changes nothing
  does not end the photo's baseline or open a History step.
- Component modes are given and reported as shown (`flipMode` on an inverted
  mask). `add_mask` builds the components, then inverts.
- `edit_mask` applies `duplicate_as`, then components, then the mask's
  settings and Reset, then sliders and the new name. It waits for the engine
  after a copy and after a Reset, as those are sent after slider edits.
- Existing components other than radial, linear, brush, path, luminance and color are
  kept as they are (the same objects go back), and can only be removed. Sliders are
  written with `setLocalMany`, which sends only the changed fields, so Advanced
  settings on the mask stay.
- A module the user switched off on the mask stays off, as in the panel. Its
  sliders are listed with `module_off`.
- `render` with `mask` draws the engine's `mask_map` over the preview frame as
  red at half strength (`tint_mask` in `mcp.rs`). The page supplies the name
  and Invert, which the map needs for a mask with no adjustment yet. In the
  window, the preview and the map are asked under one hold of the engine lock,
  in the epoch the page settled in.
- In the window, each call is one History step, and the panel's selection
  follows a renamed mask (`followMaskSelection`).


### AI components

`add_mask` and `edit_mask` also take AI components. [aiSelect.ts](../../src/aiSelect.ts)
holds what the panel and the tools share: model and engine kind per choice, the
recipe and shape a result is kept as, the depth band, and the AI commands.

- The host passes `Ctx.ai` (`AiHost`). The window runs the commands with
  `pixels`, as the panel does. `immage mcp` runs them without: cli/host.ts
  builds each request from named fields, so it carries no `pixels` and no tag,
  the engine runs the model on its main loop, traces paths and writes nothing.
  A face mask needs a tagged request, so it is window only.
- Nothing downloads a model. Every model a call needs is checked first
  (`ai_model_status` in the window, `__model_installed` headless).
- Order: all other checks, then the model runs, then the first change. An empty
  result, a face error or a model that does not load refuses the call.
- The recipe, inset, backdrop (only on the component that starts a new mask),
  feather and a new mask's edge refinement follow the panel. Background is the
  engine's `background` kind as an ordinary component.
- In the window, a call that outlives the link's 120 s limit, or is cancelled,
  is answered at once; the model finishes, and the guard in `mutate` drops the
  result. A headless call has no limit, and a cancel is read only after it.
