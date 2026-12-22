// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Advanced mode's module cards are generated from darktable's introspection,
// which says what a module's fields are but not how darktable's own GUI lays
// them out: the order, which fields are hidden, the soft slider ranges, the
// units and when a field shows. This is that part, written by hand from each
// module's gui_init and gui_changed, one entry per module.
import { autoCrop } from "./transform";
import type { Turn } from "./manifest";
import { getHarmonyNodes, nodeSatTrack } from "./colorharmonizer";
import { HUE_TRACK, saturationTrack, splittoningBalanceTrack } from "./hsl";

export type LayoutField = {
  path: string;    // a schema path, or "name[i]" for one element of an array
  label: string;
  tab?: string;      // darktable's notebook page the field is on
  section?: string;  // a section heading darktable shows above the field
  // the slider's range as darktable first shows it; typing a value or an
  // edit made elsewhere can go past it, up to the schema's min and max
  soft?: [number, number];
  unit?: string;
  digits?: number;
  // darktable's slider shows value * factor + offset (a 0..1 param as %)
  factor?: number;
  offset?: number;
  // the enum values darktable's combobox offers, when it leaves some out
  options?: number[];
  // an int field darktable shows as a combobox filled by hand
  // (dt_bauhaus_combobox_add), with these names and values; on an enum,
  // the names of the values offered, which darktable gives the menu itself
  choices?: [string, number][];
  // show an enum or choices control as a dropdown menu even with 3 or fewer options
  menu?: boolean;
  // input color profile's profile menus: the engine's own field over the
  // module's type and file name (session.c), with the profiles this photo
  // can use as its choices
  profiles?: "input" | "working";
  // white balance's Settings menu and Finetune slider: the engine's own
  // fields (wb.c), the menu filled with this photo's camera presets and the
  // slider ranged by the preset in use (ModuleCard)
  wb?: "setting" | "tune";
  // a file chooser (ModuleFile) over the engine's own field `path`, the
  // hash of the name the module stores: LUT 3D's file and Watermark's marker
  file?: "lut" | "marker";
  // the 3x3 alignment grid (ModuleAlign) over the int `alignment`, as
  // watermark.c and overlay.c draw it
  align?: true;
  // Composite's photo (ModulePhoto) over the int `imgid`: the engine's write
  // of it also sets the module's filename and checks for a cycle (files.c)
  photo?: true;
  // changing this field also writes these engine fields to 0 in the same
  // edit (color mapping's number of clusters, which discards the acquired
  // clusters as colormapping.c's gui_changed does)
  clears?: string[];
  // a color button over a 3-float array param (`path` is the array, its
  // elements `path[0..2]`): borders.c and watermark.c give darktable's
  // GtkColorButton the RGBA straight as the floats, 0..1 with no conversion
  rgb?: boolean;
  // darktable greys the widget (sensitive off) while this gives a reason; the
  // reason is its tooltip
  grey?: (params: Record<string, number>) => string | null;
  // darktable shows the field only for some settings of the others
  showIf?: (params: Record<string, number>) => boolean;
  // optional CSS gradient track for sliders
  track?: string | ((params: Record<string, number>) => string);
};

// the element paths a field reads and writes
export const rgbPaths = (path: string) => [0, 1, 2].map((k) => `${path}[${k}]`);
export const layoutPaths = (l: LayoutField) => l.rgb ? rgbPaths(l.path) : [l.path];

// borders.c gui_changed: the frame line is greyed out unless there is a border
// and the image sits strictly inside it
const frameReason = (p: Record<string, number>) =>
  p.size <= 0 ? "increase border size to enable the frame line"
  : p.pos_h <= 0 ? "increase horizontal offset to enable the frame line"
  : p.pos_h >= 1 ? "decrease horizontal offset to enable the frame line"
  : p.pos_v <= 0 ? "increase vertical offset to enable the frame line"
  : p.pos_v >= 1 ? "decrease vertical offset to enable the frame line" : null;

// one channel tab of the wavelet curve editor: its label, the channel it
// edits and the color of its curve
export type BandTab = { label: string; title?: string; ch: number; color: string };

export type ModuleLayout = {
  op: string;
  group: string;   // the panel (manifest.ts) whose Advanced group holds the card
  title: string;
  fields: LayoutField[];
  // An editor for instances already used by the photo, with no Add module entry.
  existingOnly?: boolean;
  // the card is for Immage's instance so named (Simple's B&W "bw"), which
  // the module's other cards leave out; Add module sets these Simple values,
  // which make it
  instance?: { name: string; add: [string, number][] };
  // fields every edit on the card also sets, as the module's gui_changed
  // does, except an edit of one of `except` (lens: darktable renders its
  // defaults until has_been_set is on, which the method alone leaves off)
  touch?: { set: [string, number][]; except?: string[] };
  // fields every edit recomputes from the module's params after it, as the
  // module's gui_changed does (ashift's crop box); `size` is the sensor's,
  // `before` the params before the edit (darktable's `previous`)
  derive?: (params: Record<string, number>, size: { width: number; height: number },
            before: Record<string, number>) => Record<string, number>;
  // buttons above the fields that turn the photo as the toolbar does, so the
  // crop and mask shapes turn with it (flip's darktable buttons)
  turns?: { label: string; how: Turn }[];
  // a color wheel above a section's hue and chroma fields, edited as both
  // (Immage's own, tier B: darktable shows only the sliders). the wheel's
  // edge is the chroma slider's soft end
  wheels?: { section: string; hue: string; chroma: string }[];
  // Simple's graph for the module (ModuleGraph), written through the
  // module's manifest map: the contrast equalizer's bands, the
  // saturation and brilliance curves or color zones' three curves
  graph?: "equalizer" | "satcurve" | "colorzones";
  // Simple's lens picker above the fields (LensPicker), for the Lensfun
  // method. `lens_pick` is the engine's own field, read and written per
  // instance like a param, so the card loads it with its other fields
  lensPick?: boolean;
  // a point curve above the fields (basecurve, tonecurve and rgbcurve; Immage's own
  // editor, ModuleCurves), one per channel, with the interpolation method
  // darktable's combobox sets on every channel at once. `count` and `node`
  // name a channel's node count and node x or y field, `type` its
  // interpolation field. `tabs` says whether the channel tabs show,
  // `editable` whether a channel's curve can be changed (darktable leaves
  // tonecurve's a and b curves alone while they are linked); `colored`
  // tints each channel's curve
  // the levels widget (ModuleLevels) for rgblevels: black, gray and white
  // handles over levels[c][0..2], R/G/B tabs for independent channels (autoscale 1),
  // drawn after the field `after`
  levels?: { after: string };
  // the patch grid editor (ModulePatches) for colorchecker: the source and
  // target Lab arrays and num_patches, edited by patch
  patches?: true;
  // color mapping's source and target cluster previews and acquire buttons
  // (ModuleClusters), over the engine's fields cm_source and cm_target
  clusters?: true;
  // External raster masks' PNG/PFM sidecar import and clear UI (ModuleRasterFile)
  raster?: true;
  // Liquify interactive path/warp controls (LiquifyControls + LiquifyOverlay)
  liquify?: true;
  // the wavelet curve editor (ModuleBands) over x[c][k] and y[c][k] for
  // `channels` channels of `count` bands, drawn before the field `before`.
  // `tabs` lists the channels to edit now, `show` whether the editor is on at all
  bands?: { before: string; channels: number; count: number; show: (p: Record<string, number>) => boolean;
            tabs: (p: Record<string, number>) => BandTab[] };
  curves?: {
    channels: string[];
    count: (ch: number) => string;
    node: (ch: number, k: number, axis: "x" | "y") => string;
    type: (ch: number) => string;
    tabs: (params: Record<string, number>) => boolean;
    editable: (params: Record<string, number>, ch: number) => boolean;
    colored?: boolean;
    movableEnds?: boolean;
  };
};

// dt_bauhaus_combobox_new_interpolation (develop/imageop_gui.c), by the
// curve type each writes (curve_tools.h)
export const INTERPOLATIONS: [string, number][] = [["Cubic spline", 0], ["Centripetal spline", 1], ["Monotonic spline", 2]];

// what an edit of `path` to `v` sends: the field, what the card's edits
// also set and what they recompute (`params`, the instance's before it)
export function editOf(l: ModuleLayout, path: string, v: number, params: Record<string, number>,
                       size: { width: number; height: number }): Record<string, number> {
  const also = l.touch && !l.touch.except?.includes(path) ? Object.fromEntries(l.touch.set) : {};
  const edit = { ...also, [path]: v };
  return { ...edit, ...l.derive?.({ ...params, ...edit }, size, params) };
}

// diffuse or sharpen's settings, shared by its Basic and Detail cards.
// diffuse.c gui_init, whose sections are the ones below; no gui_changed
// rule hides a field. all 15 parameters are on the card
const DIFFUSE: LayoutField[] = [
  { path: "iterations", label: "Iterations", section: "Properties", soft: [1, 128] },
  { path: "radius_center", label: "Central radius", section: "Properties", soft: [0, 512], unit: "px" },
  { path: "radius", label: "Radius span", section: "Properties", soft: [1, 512], unit: "px" },
  { path: "first", label: "1st order speed", section: "Speed (sharpen/diffuse)", digits: 2, unit: "%" },
  { path: "second", label: "2nd order speed", section: "Speed (sharpen/diffuse)", digits: 2, unit: "%" },
  { path: "third", label: "3rd order speed", section: "Speed (sharpen/diffuse)", digits: 2, unit: "%" },
  { path: "fourth", label: "4th order speed", section: "Speed (sharpen/diffuse)", digits: 2, unit: "%" },
  { path: "anisotropy_first", label: "1st order anisotropy", section: "Direction", digits: 2, unit: "%" },
  { path: "anisotropy_second", label: "2nd order anisotropy", section: "Direction", digits: 2, unit: "%" },
  { path: "anisotropy_third", label: "3rd order anisotropy", section: "Direction", digits: 2, unit: "%" },
  { path: "anisotropy_fourth", label: "4th order anisotropy", section: "Direction", digits: 2, unit: "%" },
  { path: "sharpness", label: "Sharpness", section: "Edge management", soft: [-0.25, 0.25], digits: 1, unit: "%" },
  { path: "regularization", label: "Edge sensitivity", section: "Edge management" },
  { path: "variance_threshold", label: "Edge threshold", section: "Edge management" },
  { path: "threshold", label: "Luminance masking threshold", section: "Diffusion spatiality", unit: "%" },
];

// demosaic's passthrough methods have no smoothing, green matching or
// capture sharpening; capture's controls show while it is on
const PASSING = (p: Record<string, number>) => [3, 4, 1027, 1029].includes(p.demosaicing_method);
const CAPTURE = (p: Record<string, number>) => p.cs_enabled === 1 && !PASSING(p);

// color calibration's settings, shared by its Basic and B&W cards
const CALIBRATION: LayoutField[] = [
  { path: "adaptation", label: "Adaptation", tab: "CAT", grey: (p) => [10, 11].includes(p.illuminant) ? "Set by the illuminant" : null },
  { path: "illuminant", label: "Illuminant", tab: "CAT", options: [0, 1, 2, 3, 4, 5, 6, 7, 10, 11], showIf: (p) => p.adaptation !== 4 },
  { path: "illum_fluo", label: "F source", tab: "CAT", showIf: (p) => p.adaptation !== 4 && p.illuminant === 4 },
  { path: "illum_led", label: "LED source", tab: "CAT", showIf: (p) => p.adaptation !== 4 && p.illuminant === 5 },
  { path: "temperature", label: "Temperature", tab: "CAT", soft: [3000, 7000], unit: "K", digits: 0, showIf: (p) => p.adaptation !== 4 && (p.illuminant === 2 || p.illuminant === 6) },
  { path: "gamut", label: "Gamut compression", tab: "CAT", soft: [0, 4] },
  { path: "clip", label: "Clip negative RGB from gamut", tab: "CAT" },
  { path: "red[0]", label: "Input R", tab: "R", digits: 3 },
  { path: "red[1]", label: "Input G", tab: "R", digits: 3 },
  { path: "red[2]", label: "Input B", tab: "R", digits: 3 },
  { path: "normalize_R", label: "Normalize channels", tab: "R" },
  { path: "green[0]", label: "Input R", tab: "G", digits: 3 },
  { path: "green[1]", label: "Input G", tab: "G", digits: 3 },
  { path: "green[2]", label: "Input B", tab: "G", digits: 3 },
  { path: "normalize_G", label: "Normalize channels", tab: "G" },
  { path: "blue[0]", label: "Input R", tab: "B", digits: 3 },
  { path: "blue[1]", label: "Input G", tab: "B", digits: 3 },
  { path: "blue[2]", label: "Input B", tab: "B", digits: 3 },
  { path: "normalize_B", label: "Normalize channels", tab: "B" },
  { path: "saturation[0]", label: "Input R", tab: "Colorfulness", digits: 3, soft: [-1, 1] },
  { path: "saturation[1]", label: "Input G", tab: "Colorfulness", digits: 3, soft: [-1, 1] },
  { path: "saturation[2]", label: "Input B", tab: "Colorfulness", digits: 3, soft: [-1, 1] },
  { path: "normalize_sat", label: "Normalize channels", tab: "Colorfulness" },
  { path: "version", label: "Saturation algorithm", tab: "Colorfulness" },
  { path: "lightness[0]", label: "Input R", tab: "Brightness", digits: 3, soft: [-1, 1] },
  { path: "lightness[1]", label: "Input G", tab: "Brightness", digits: 3, soft: [-1, 1] },
  { path: "lightness[2]", label: "Input B", tab: "Brightness", digits: 3, soft: [-1, 1] },
  { path: "normalize_light", label: "Normalize channels", tab: "Brightness" },
  { path: "grey[0]", label: "Input R", tab: "Gray", digits: 3, soft: [0, 1] },
  { path: "grey[1]", label: "Input G", tab: "Gray", digits: 3, soft: [0, 1] },
  { path: "grey[2]", label: "Input B", tab: "Gray", digits: 3, soft: [0, 1] },
  { path: "normalize_grey", label: "Normalize channels", tab: "Gray" },
];

// the color equalizer's settings, shared by its HSL / Color and B&W cards
const COLOREQUAL: LayoutField[] = [
  { path: "hue_shift", label: "Node placement", unit: "°", digits: 0 },
  { path: "hue_red", label: "Red", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_orange", label: "Orange", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_yellow", label: "Yellow", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_green", label: "Green", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_cyan", label: "Cyan", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_blue", label: "Blue", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_lavender", label: "Lavender", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "hue_magenta", label: "Magenta", tab: "Hue", section: "Control sliders", unit: "°", digits: 2 },
  { path: "sat_red", label: "Red", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_orange", label: "Orange", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_yellow", label: "Yellow", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_green", label: "Green", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_cyan", label: "Cyan", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_blue", label: "Blue", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_lavender", label: "Lavender", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "sat_magenta", label: "Magenta", tab: "Saturation", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_red", label: "Red", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_orange", label: "Orange", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_yellow", label: "Yellow", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_green", label: "Green", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_cyan", label: "Cyan", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_blue", label: "Blue", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_lavender", label: "Lavender", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "bright_magenta", label: "Magenta", tab: "Brightness", section: "Control sliders", unit: "%", offset: -100, digits: 2 },
  { path: "white_level", label: "White level", section: "Options", soft: [-2, 2], unit: "EV" },
  { path: "smoothing_hue", label: "Hue curve", section: "Options" },
  { path: "use_filter", label: "Use guided filter", section: "Options" },
  { path: "chroma_size", label: "Hue analysis radius", section: "Options", unit: "px", digits: 1, showIf: (p) => !!p.use_filter },
  { path: "threshold", label: "Saturation threshold", section: "Options", unit: "%", digits: 3, showIf: (p) => !!p.use_filter },
  { path: "contrast", label: "Contrast", section: "Options", digits: 3, showIf: (p) => !!p.use_filter },
  { path: "param_size", label: "Effect radius", section: "Options", unit: "px", digits: 1, showIf: (p) => !!p.use_filter },
];

// color balance rgb's settings, shared by its Basic and Color Grading cards
const COLORBALANCERGB: LayoutField[] = [
  { path: "hue_angle", label: "Hue shift", tab: "Master", unit: "°" },
  { path: "vibrance", label: "Global vibrance", tab: "Master", soft: [-0.5, 0.5], digits: 2, unit: "%" },
  { path: "contrast", label: "Contrast", tab: "Master", soft: [-0.5, 0.5], digits: 2, unit: "%" },
  { path: "chroma_global", label: "Global chroma", tab: "Master", section: "Linear chroma grading", soft: [-0.5, 0.5], digits: 2, unit: "%" },
  { path: "chroma_shadows", label: "Shadows", tab: "Master", section: "Linear chroma grading", digits: 2, unit: "%" },
  { path: "chroma_midtones", label: "Mid-tones", tab: "Master", section: "Linear chroma grading", digits: 2, unit: "%" },
  { path: "chroma_highlights", label: "Highlights", tab: "Master", section: "Linear chroma grading", digits: 2, unit: "%" },
  { path: "saturation_global", label: "Global saturation", tab: "Master", section: "Perceptual saturation grading", digits: 2, unit: "%" },
  { path: "saturation_shadows", label: "Shadows", tab: "Master", section: "Perceptual saturation grading", digits: 2, unit: "%" },
  { path: "saturation_midtones", label: "Mid-tones", tab: "Master", section: "Perceptual saturation grading", digits: 2, unit: "%" },
  { path: "saturation_highlights", label: "Highlights", tab: "Master", section: "Perceptual saturation grading", digits: 2, unit: "%" },
  { path: "brilliance_global", label: "Global brilliance", tab: "Master", section: "Perceptual brilliance grading", digits: 2, unit: "%" },
  { path: "brilliance_shadows", label: "Shadows", tab: "Master", section: "Perceptual brilliance grading", digits: 2, unit: "%" },
  { path: "brilliance_midtones", label: "Mid-tones", tab: "Master", section: "Perceptual brilliance grading", digits: 2, unit: "%" },
  { path: "brilliance_highlights", label: "Highlights", tab: "Master", section: "Perceptual brilliance grading", digits: 2, unit: "%" },
  { path: "global_Y", label: "Luminance", tab: "4 ways", section: "Global offset", soft: [-0.05, 0.05], digits: 2, unit: "%" },
  { path: "global_H", label: "Hue", tab: "4 ways", section: "Global offset", unit: "°" },
  { path: "global_C", label: "Chroma", tab: "4 ways", section: "Global offset", soft: [0, 0.01], digits: 2, unit: "%" },
  { path: "shadows_Y", label: "Luminance", tab: "4 ways", section: "Shadows lift", soft: [-1, 1], digits: 2, unit: "%" },
  { path: "shadows_H", label: "Hue", tab: "4 ways", section: "Shadows lift", unit: "°" },
  { path: "shadows_C", label: "Chroma", tab: "4 ways", section: "Shadows lift", soft: [0, 0.5], digits: 2, unit: "%" },
  { path: "highlights_Y", label: "Luminance", tab: "4 ways", section: "Highlights gain", soft: [-0.5, 0.5], digits: 2, unit: "%" },
  { path: "highlights_H", label: "Hue", tab: "4 ways", section: "Highlights gain", unit: "°" },
  { path: "highlights_C", label: "Chroma", tab: "4 ways", section: "Highlights gain", soft: [0, 0.2], digits: 2, unit: "%" },
  { path: "midtones_Y", label: "Luminance", tab: "4 ways", section: "Power", soft: [-0.25, 0.25], digits: 2, unit: "%" },
  { path: "midtones_H", label: "Hue", tab: "4 ways", section: "Power", unit: "°" },
  { path: "midtones_C", label: "Chroma", tab: "4 ways", section: "Power", soft: [0, 0.1], digits: 2, unit: "%" },
  { path: "saturation_formula", label: "Saturation formula", tab: "Masks" },
  { path: "shadows_weight", label: "Shadows fall-off", tab: "Masks", section: "Luminance ranges", digits: 2, unit: "%" },
  { path: "mask_grey_fulcrum", label: "Mask middle-gray fulcrum", tab: "Masks", section: "Luminance ranges", digits: 2, unit: "%" },
  { path: "highlights_weight", label: "Highlights fall-off", tab: "Masks", section: "Luminance ranges", digits: 2, unit: "%" },
  { path: "white_fulcrum", label: "White fulcrum", tab: "Masks", section: "Threshold", soft: [-2, 2], unit: "EV" },
  { path: "grey_fulcrum", label: "Contrast gray fulcrum", tab: "Masks", section: "Threshold", soft: [0.1, 0.5], digits: 2, unit: "%" },
];

const CB_WHEELS = ["global", "shadows", "highlights", "midtones"].map((r) => {
  const f = COLORBALANCERGB.find((x) => x.path === `${r}_H`)!;
  return { section: f.section!, hue: `${r}_H`, chroma: `${r}_C` };
});

export const LAYOUTS: ModuleLayout[] = [
  {
    // temperature.c gui_init: its "scene illuminant temp" section (the
    // temperature and tint sliders) and its "channel coefficients" section
    // (red, green, blue, various at 3 digits). temp_k and tint are the
    // engine's own fields (wb.c), computed from the coefficients as darktable
    // does; an edit of either sets the coefficients and the card reads them
    // again; a raw with no color matrix reads 0 and hides them. the settings
    // combobox and finetune slider are engine fields too (wb.c): the menu is
    // as shot, from image area (a box dragged over the photo), user modified,
    // camera reference and this photo's camera presets; finetune shows
    // for a camera preset that has a range. camera reference ignores the
    // preparation for color calibration, and darktable hides its checkbox there
    op: "temperature", group: "basic", title: "White balance",
    fields: [
      { path: "late_correction", label: "Prepare data for color calibration", showIf: (p) => p.wb_setting !== 3 },
      { path: "wb_setting", label: "Settings", wb: "setting" },
      { path: "wb_tune", label: "Finetune", wb: "tune" },
      { path: "temp_k", label: "Temperature", section: "Scene illuminant temp", digits: 0, unit: "K", showIf: (p) => p.temp_k > 0 },
      { path: "tint", label: "Tint", section: "Scene illuminant temp", digits: 3, showIf: (p) => p.temp_k > 0 },
      { path: "red", label: "Red", section: "Channel coefficients", digits: 3 },
      { path: "green", label: "Green", section: "Channel coefficients", digits: 3 },
      { path: "blue", label: "Blue", section: "Channel coefficients", digits: 3 },
      // the fourth channel of a 4-color sensor (darktable labels it emerald
      // there); other sensors leave it at 0 and darktable hides it
      { path: "various", label: "Emerald", section: "Channel coefficients", digits: 3, showIf: (p) => p.various > 0 },
    ],
  },
  {
    // channelmixerrgb.c gui_init (its notebook pages, NOTEBOOK_PAGE with no
    // swap, so input R/G/B are elements 0/1/2) and _update_illuminants for
    // what the CAT page shows. Custom illuminant hue and chroma sliders
    // convert to x and y, and the CAT area picker sets the custom illuminant.
    // the auto-detect illuminants (8, 9) need AI_ACTIVATED, which
    // channelmixerrgb.c leaves undefined. left out: the CCT label and area
    // color mapping; an "as shot in camera" illuminant greys adaptation out,
    // which depends on the photo
    op: "channelmixerrgb", group: "basic", title: "Color calibration",
    fields: CALIBRATION,
  },
  {
    // exposure.c gui_init (the mode combobox over a manual and a deflicker
    // page, then black level); the mode stack is gui_changed's showIf
    op: "exposure", group: "basic", title: "Exposure",
    fields: [
      { path: "mode", label: "Mode" },
      { path: "compensate_exposure_bias", label: "Compensate camera exposure", showIf: (p) => p.mode !== 1 },
      { path: "compensate_hilite_pres", label: "Compensate highlight preservation", showIf: (p) => p.mode !== 1 },
      { path: "exposure", label: "Exposure", soft: [-3, 4], unit: "EV", digits: 3, showIf: (p) => p.mode !== 1 },
      { path: "deflicker_percentile", label: "Percentile", unit: "%", digits: 1, showIf: (p) => p.mode === 1 },
      { path: "deflicker_target_level", label: "Target level", unit: "EV", digits: 1, showIf: (p) => p.mode === 1 },
      { path: "black", label: "Black level correction", soft: [-0.1, 0.1], digits: 4 },
    ],
  },
  {
    // highlights.c gui_init (widget order) and gui_changed (visibility).
    // darktable builds the method list per sensor (a JPEG gets clip only,
    // guided laplacians needs a Bayer sensor) and falls back to inpaint
    // opposed for a method the sensor cannot use; the card lists them all
    op: "highlights", group: "basic", title: "Highlight reconstruction",
    fields: [
      { path: "mode", label: "Method" },
      { path: "clip", label: "Clipping threshold", digits: 3 },
      { path: "combine", label: "Combine", digits: 0, showIf: (p) => p.mode === 4 },
      { path: "candidating", label: "Candidating", unit: "%", factor: 100, digits: 0, showIf: (p) => p.mode === 4 },
      { path: "recovery", label: "Rebuild", showIf: (p) => p.mode === 4 },
      { path: "strength", label: "Strength", unit: "%", factor: 100, digits: 0, showIf: (p) => p.mode === 4 && p.recovery !== 0 },
      { path: "noise_level", label: "Noise level", showIf: (p) => p.mode === 3 || (p.mode === 4 && p.recovery !== 0) },
      { path: "iterations", label: "Iterations", showIf: (p) => p.mode === 3 },
      { path: "solid_color", label: "Inpaint a flat color", unit: "%", factor: 100, digits: 0, showIf: (p) => p.mode === 3 },
      { path: "scales", label: "Diameter of reconstruction", showIf: (p) => p.mode === 3 },
    ],
  },
  {
    // agx.c gui_init, _add_exposure_box, _create_basic_curve_controls_box, _create_advanced_box,
    // _add_look_box, _create_primaries_page, _update_redraw_dynamic_gui; default preferences, so
    // no Curve tab. The Settings graph, pickers and Primaries actions are in ModuleCard.
    // pivot x shows offset + x * range in EV from the
    // white and black params (_update_pivot_slider_settings), so only its hard range is static
    op: "agx", group: "basic", title: "AgX",
    fields: [
      { path: "range_white_relative_ev", label: "White relative exposure", tab: "Settings", section: "Input exposure range", soft: [1, 10], unit: "EV", digits: 2 },
      { path: "range_black_relative_ev", label: "Black relative exposure", tab: "Settings", section: "Input exposure range", soft: [-20, -1], unit: "EV", digits: 2 },
      { path: "dynamic_range_scaling", label: "Dynamic range scaling", tab: "Settings", section: "Input exposure range", soft: [-0.5, 0.5], unit: "%", digits: 2 },
      { path: "curve_pivot_x", label: "Pivot relative exposure", tab: "Settings", section: "Basic curve parameters", unit: "EV", digits: 2 },
      { path: "curve_pivot_y_linear_output", label: "Pivot target output", tab: "Settings", section: "Basic curve parameters", unit: "%", digits: 2 },
      { path: "curve_contrast_around_pivot", label: "Contrast", tab: "Settings", section: "Basic curve parameters", soft: [0.1, 5] },
      { path: "curve_shoulder_power", label: "Shoulder power", tab: "Settings", section: "Basic curve parameters", soft: [1, 5] },
      { path: "curve_toe_power", label: "Toe power", tab: "Settings", section: "Basic curve parameters", soft: [1, 5] },
      { path: "curve_linear_ratio_above_pivot", label: "Shoulder start", tab: "Settings", section: "Advanced curve parameters", unit: "%", digits: 2 },
      { path: "curve_target_display_white_ratio", label: "Target white", tab: "Settings", section: "Advanced curve parameters", soft: [0.5, 1], unit: "%", digits: 2 },
      { path: "target_white_from_output", label: "Follow output peak", tab: "Settings", section: "Advanced curve parameters", showIf: (p) => !p.target_white_from_output },
      { path: "hdr_purity", label: "HDR purity", tab: "Settings", section: "Advanced curve parameters", unit: "%", digits: 0, showIf: (p) => !!p.target_white_from_output },
      { path: "curve_linear_ratio_below_pivot", label: "Toe start", tab: "Settings", section: "Advanced curve parameters", unit: "%", digits: 2 },
      { path: "curve_target_display_black_ratio", label: "Target black", tab: "Settings", section: "Advanced curve parameters", soft: [0, 0.025], unit: "%", digits: 2 },
      { path: "auto_gamma", label: "Keep the pivot on the diagonal", tab: "Settings", section: "Advanced curve parameters" },
      { path: "curve_gamma", label: "Curve y gamma", tab: "Settings", section: "Advanced curve parameters", soft: [1, 5], showIf: (p) => !p.auto_gamma },
      { path: "look_slope", label: "Slope", tab: "Settings", section: "Look", soft: [0, 2] },
      { path: "look_lift", label: "Lift", tab: "Settings", section: "Look", soft: [-0.5, 0.5], digits: 2 },
      { path: "look_brightness", label: "Brightness", tab: "Settings", section: "Look", soft: [0, 2] },
      { path: "look_saturation", label: "Saturation", tab: "Settings", section: "Look", soft: [0, 2], unit: "%", digits: 2 },
      { path: "look_original_hue_mix_ratio", label: "Preserve hue", tab: "Settings", section: "Look", unit: "%", digits: 2 },
      { path: "base_primaries", label: "Base primaries", tab: "Primaries" },
      { path: "disable_primaries_adjustments", label: "Disable adjustments", tab: "Primaries" },
      // the two sections below and everything in them hide with disable_primaries_adjustments
      { path: "red_inset", label: "Red attenuation", tab: "Primaries", section: "Before tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments },
      { path: "red_rotation", label: "Red rotation", tab: "Primaries", section: "Before tone mapping", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => !p.disable_primaries_adjustments },
      { path: "green_inset", label: "Green attenuation", tab: "Primaries", section: "Before tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments },
      { path: "green_rotation", label: "Green rotation", tab: "Primaries", section: "Before tone mapping", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => !p.disable_primaries_adjustments },
      { path: "blue_inset", label: "Blue attenuation", tab: "Primaries", section: "Before tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments },
      { path: "blue_rotation", label: "Blue rotation", tab: "Primaries", section: "Before tone mapping", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => !p.disable_primaries_adjustments },
      { path: "completely_reverse_primaries", label: "Reverse all", tab: "Primaries", section: "After tone mapping", showIf: (p) => !p.disable_primaries_adjustments },
      { path: "master_outset_ratio", label: "Master purity boost", tab: "Primaries", section: "After tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "master_unrotation_ratio", label: "Master rotation reversal", tab: "Primaries", section: "After tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "red_outset", label: "Red purity boost", tab: "Primaries", section: "After tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "red_unrotation", label: "Red reverse rotation", tab: "Primaries", section: "After tone mapping", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "green_outset", label: "Green purity boost", tab: "Primaries", section: "After tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "green_unrotation", label: "Green reverse rotation", tab: "Primaries", section: "After tone mapping", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "blue_outset", label: "Blue purity boost", tab: "Primaries", section: "After tone mapping", unit: "%", digits: 2, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
      { path: "blue_unrotation", label: "Blue reverse rotation", tab: "Primaries", section: "After tone mapping", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => !p.disable_primaries_adjustments && !p.completely_reverse_primaries },
    ],
    // agx.c's _update_pivot_x keeps the pivot at the same exposure,
    // clamped to the new interval when an endpoint moves past it.
    derive: (p, _size, before): Record<string, number> => {
      const black = p.range_black_relative_ev, white = p.range_white_relative_ev;
      const oldBlack = before.range_black_relative_ev, oldWhite = before.range_white_relative_ev;
      if (black === oldBlack && white === oldWhite) return {};
      const pivot = oldBlack + before.curve_pivot_x * (oldWhite - oldBlack);
      if (!(white > black) || !Number.isFinite(pivot)) return {};
      return { curve_pivot_x: Math.min(1, Math.max(0, (pivot - black) / (white - black))) };
    },
  },
  {
    // sigmoid.c gui_init (look, color processing, collapsible primaries then display luminance
    // sections) and gui_changed (visibility); nothing is left out: every param has a widget
    // and no custom editor is needed. the percent sliders with hard max <= 10 get factor 100
    // from dt_bauhaus_slider_set_format, so it is not repeated
    op: "sigmoid", group: "basic", title: "Sigmoid",
    fields: [
      { path: "middle_grey_contrast", label: "Contrast", soft: [0.7, 3], digits: 3 },
      { path: "contrast_skewness", label: "Skew" },
      { path: "color_processing", label: "Color processing" },
      { path: "hue_preservation", label: "Preserve hue", unit: "%", showIf: (p) => p.color_processing === 0 },
      { path: "base_primaries", label: "Base primaries", section: "Primaries", showIf: (p) => p.color_processing === 0 },
      { path: "red_inset", label: "Red attenuation", section: "Primaries", soft: [0, 0.5], unit: "%", digits: 1, showIf: (p) => p.color_processing === 0 },
      { path: "red_rotation", label: "Red rotation", section: "Primaries", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => p.color_processing === 0 },
      { path: "green_inset", label: "Green attenuation", section: "Primaries", soft: [0, 0.5], unit: "%", digits: 1, showIf: (p) => p.color_processing === 0 },
      { path: "green_rotation", label: "Green rotation", section: "Primaries", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => p.color_processing === 0 },
      { path: "blue_inset", label: "Blue attenuation", section: "Primaries", soft: [0, 0.5], unit: "%", digits: 1, showIf: (p) => p.color_processing === 0 },
      { path: "blue_rotation", label: "Blue rotation", section: "Primaries", factor: 57.29578, unit: "°", digits: 1, showIf: (p) => p.color_processing === 0 },
      { path: "purity", label: "Recover purity", section: "Primaries", unit: "%", digits: 0, showIf: (p) => p.color_processing === 0 },
      { path: "display_black_target", label: "Target black", section: "Display luminance", soft: [0, 1], unit: "%", digits: 4 },
      { path: "display_white_target", label: "Target white", section: "Display luminance", soft: [50, 100], unit: "%" },
      { path: "white_target_from_output", label: "Follow output peak", section: "Display luminance", showIf: (p) => !p.white_target_from_output },
    ],
    // per channel hides hue_preservation and the whole primaries section; follow output peak
    // shows only for edits that predate HDR output (it is off there)
  },
  {
    // filmicrgb.c gui_init (graph over a notebook of five pages) and gui_changed (hardness,
    // custom gray, color science rules); "%" sliders get no factor because their hard max is
    // above 10. Graph, scene pickers and reconstruction mask are in ModuleCard.
    // compensate_icc_black and spline_version have no widget.
    op: "filmicrgb", group: "basic", title: "Filmic rgb",
    fields: [
      { path: "grey_point_source", label: "Middle gray luminance", tab: "Scene", soft: [0.1, 36], unit: "%", showIf: (p) => p.custom_grey === 1 },
      { path: "white_point_source", label: "White relative exposure", tab: "Scene", soft: [2, 8], unit: "EV" },
      { path: "black_point_source", label: "Black relative exposure", tab: "Scene", soft: [-14, -3], unit: "EV" },
      { path: "security_factor", label: "Dynamic range scaling", tab: "Scene", soft: [-50, 50], unit: "%" },
      { path: "enable_highlight_reconstruction", label: "Enable highlight reconstruction", tab: "Reconstruct", section: "Highlights clipping" },
      { path: "reconstruct_threshold", label: "Threshold", tab: "Reconstruct", section: "Highlights clipping", unit: "EV" },
      { path: "reconstruct_feather", label: "Transition", tab: "Reconstruct", section: "Highlights clipping", unit: "EV" },
      { path: "reconstruct_structure_vs_texture", label: "Structure ↔ texture", tab: "Reconstruct", section: "Balance", unit: "%" },
      { path: "reconstruct_bloom_vs_details", label: "Bloom ↔ reconstruct", tab: "Reconstruct", section: "Balance", unit: "%" },
      { path: "reconstruct_grey_vs_color", label: "Gray ↔ colorful details", tab: "Reconstruct", section: "Balance", unit: "%" },
      { path: "contrast", label: "Contrast", tab: "Look", soft: [0.5, 3], digits: 3 },
      { path: "output_power", label: "Hardness", tab: "Look", showIf: (p) => p.auto_hardness === 0 },
      { path: "latitude", label: "Linear region", tab: "Look", soft: [0.1, 90], unit: "%" },
      { path: "balance", label: "Shadows ↔ highlights balance", tab: "Look", unit: "%" },
      // label follows version (gui_changed): 0 and 3 extreme luminance saturation, 1 and 2
      // mid-tones saturation, 4 highlights saturation mix; the default version is 4
      { path: "saturation", label: "Highlights saturation mix", tab: "Look", soft: [-50, 50], unit: "%" },
      { path: "black_point_target", label: "Target black luminance", tab: "Display", digits: 4, unit: "%" },
      { path: "grey_point_target", label: "Target middle gray", tab: "Display", digits: 4, unit: "%", showIf: (p) => p.custom_grey === 1 },
      { path: "white_point_target", label: "Target white luminance", tab: "Display", soft: [0, 100], digits: 4, unit: "%" },
      { path: "version", label: "Color science", tab: "Options" },
      // hidden when color science is v7 (4); the legacy euclidean norm (4) is removed from the list
      { path: "preserve_color", label: "Preserve chrominance", tab: "Options", options: [0, 1, 2, 3, 5], showIf: (p) => p.version !== 4 },
      { path: "highlights", label: "Contrast in highlights", tab: "Options" },
      { path: "shadows", label: "Contrast in shadows", tab: "Options" },
      { path: "custom_grey", label: "Use custom middle-gray values", tab: "Options" },
      { path: "auto_hardness", label: "Auto adjust hardness", tab: "Options" },
      { path: "high_quality_reconstruction", label: "Iterations of high-quality reconstruction", tab: "Options" },
      { path: "noise_level", label: "Add noise in highlights", tab: "Options" },
      { path: "noise_distribution", label: "Type of noise", tab: "Options" },
    ],
    derive: (p, _size, before): Record<string, number> => {
      const edit: Record<string, number> = {};
      let black = p.black_point_source, white = p.white_point_source;
      if (p.security_factor !== before.security_factor) {
        const scale = (100 + p.security_factor) / (100 + before.security_factor);
        black *= scale;
        white *= scale;
      } else if (p.grey_point_source !== before.grey_point_source && p.grey_point_source > 0 && before.grey_point_source > 0) {
        const shift = Math.log2(before.grey_point_source / p.grey_point_source);
        black -= shift;
        white += shift;
      }
      if (black !== p.black_point_source) edit.black_point_source = black;
      if (white !== p.white_point_source) edit.white_point_source = white;
      if (p.auto_hardness && (p.auto_hardness !== before.auto_hardness || black !== before.black_point_source || white !== before.white_point_source)) {
        const power = Math.log(p.grey_point_target / 100) / Math.log(-black / (white - black));
        if (Number.isFinite(power)) edit.output_power = Math.min(10, Math.max(1, power));
      }
      if (p.reconstruct_threshold !== before.reconstruct_threshold || p.reconstruct_feather !== before.reconstruct_feather)
        edit.enable_highlight_reconstruction = 1;
      return edit;
    },
  },
  {
    // basecurve.c gui_init, gui_changed and gui_update (the two fusion sliders show only
    // while fusion is not none). The curve uses channel 0. Left out:
    // the scale for graph slider (a graph view setting, not a param).
    op: "basecurve", group: "basic", title: "Base curve",
    curves: {
      channels: ["RGB"],
      movableEnds: true,
      count: () => "basecurve_nodes[0]",
      node: (_, k, axis) => `basecurve[0][${k}].${axis}`,
      type: () => "basecurve_type[0]",
      tabs: () => false,
      editable: () => true,
    },
    fields: [
      { path: "preserve_colors", label: "Preserve colors" },
      { path: "exposure_fusion", label: "Fusion", choices: [["None", 0], ["Two exposures", 1], ["Three exposures", 2]] },
      { path: "exposure_stops", label: "Exposure shift", digits: 3, showIf: (p) => p.exposure_fusion !== 0 },
      // the slider's double-click default is set to 0 in gui_init though the param default is 1
      { path: "exposure_bias", label: "Exposure bias", digits: 3, showIf: (p) => p.exposure_fusion !== 0 },
    ],
  },
  {
    // contrastntexture.c gui_init; no gui_changed rule hides a field. the
    // mask preview buttons on detail level and the three gain sliders
    // (show_details_callback) are toggles under those sliders in ModuleCard:
    // they pick a display mode of the card, never a parameter, one at a time,
    // and end with the card's close, the module turning off or another photo
    op: "contrastntexture", group: "basic", title: "Contrast & texture",
    fields: [
      { path: "base_detail_level", label: "Base detail level", soft: [1, 10] },
      { path: "gain_highlights", label: "Highlights", soft: [-2, 2] },
      { path: "gain_shadows", label: "Shadows", soft: [-2, 2] },
      { path: "gain_coarse", label: "Coarse details", section: "Local contrast", soft: [-1, 1.5], unit: "%" },
      { path: "gain_medium", label: "Medium details", section: "Local contrast", soft: [-1, 1.5], unit: "%" },
      { path: "gain_fine", label: "Fine details", section: "Local contrast", soft: [-1, 1.5], unit: "%" },
      { path: "halo_control", label: "Halo control", section: "Filter settings", soft: [-5, 5], unit: "%" },
      { path: "noise_bias", label: "Noise bias", section: "Filter settings", soft: [0, 0.2], digits: 4 },
    ],
  },
  {
    // bilat.c gui_init and gui_changed: coarseness and contrast show for the
    // bilateral grid, highlights and shadows (the same sigma_s and sigma_r,
    // hard max 2 in gui_init, so a soft max here) and midtone range for the
    // local laplacian. gui_init also gives coarseness and contrast their own
    // hard min and default, which the card cannot express (soft min only)
    op: "bilat", group: "basic", title: "Local contrast",
    fields: [
      { path: "mode", label: "Mode" },
      { path: "detail", label: "Detail", unit: "%", offset: 100 },
      { path: "sigma_s", label: "Coarseness", soft: [3, 100], digits: 0, showIf: (p) => p.mode !== 1 },
      { path: "sigma_r", label: "Contrast", soft: [1, 100], digits: 0, showIf: (p) => p.mode !== 1 },
      { path: "sigma_r", label: "Highlights", soft: [0, 2], unit: "%", factor: 100, showIf: (p) => p.mode === 1 },
      { path: "sigma_s", label: "Shadows", soft: [0, 2], unit: "%", factor: 100, showIf: (p) => p.mode === 1 },
      { path: "midtone", label: "Midtone range", digits: 3, showIf: (p) => p.mode === 1 },
    ],
  },
  {
    // hazeremoval.c gui_init: strength, then distance. left out: the
    // compatibility mode and adaptive flags, which darktable never shows and
    // gui_changed resets whenever one of these sliders moves
    op: "hazeremoval", group: "basic", title: "Haze removal",
    fields: [
      { path: "strength", label: "Strength" },
      { path: "distance", label: "Distance", digits: 3 },
    ],
  },
  {
    // Simple's Texture drives its first instance
    op: "diffuse", group: "basic", title: "Diffuse or sharpen",
    fields: DIFFUSE,
  },
  {
    // colorbalancergb.c gui_init (a notebook of master, 4 ways and masks
    // pages); the Masks tab adds the checkerboard previews in ModuleCard.
    op: "colorbalancergb", group: "basic", title: "Color balance rgb",
    fields: COLORBALANCERGB, wheels: CB_WHEELS,
  },
  {
    // tonecurve.c gui_init and gui_changed (preserve colors shows only for
    // RGB, linked channels); the curve is ModuleCurves, whose a and b tabs
    // edit only in the manual Lab mode (tonecurve.c, where autoscale_ab
    // leaves those curves alone), with a photo color picker for L/a/b markers.
    // left out: the scale for graph slider
    op: "tonecurve", group: "tonecurve", title: "Tone curve",
    fields: [
      { path: "tonecurve_autoscale_ab", label: "Color space" },
      { path: "preserve_colors", label: "Preserve colors", showIf: (p) => p.tonecurve_autoscale_ab === 3 },
    ],
    curves: {
      channels: ["L", "a", "b"],
      count: (ch) => `tonecurve_nodes[${ch}]`,
      node: (ch, k, axis) => `tonecurve[${ch}][${k}].${axis}`,
      type: (ch) => `tonecurve_type[${ch}]`,
      tabs: () => true,
      editable: (p, ch) => ch === 0 || p.tonecurve_autoscale_ab === 0,
    },
  },
  {
    // rgbcurve.c gui_init and _rgbcurve_show_hide_controls (preserve colors
    // shows only for linked channels); the curve is ModuleCurves, with the
    // R, G and B tabs only in the independent mode, and both photo pickers
    // (show color marker and create curve from area).
    op: "rgbcurve", group: "tonecurve", title: "RGB curve",
    fields: [
      { path: "curve_autoscale", label: "Mode", menu: true },
      { path: "compensate_middle_grey", label: "Compensate middle gray" },
      { path: "preserve_colors", label: "Preserve colors", showIf: (p) => p.curve_autoscale === 0 },
    ],
    curves: {
      channels: ["R", "G", "B"],
      count: (ch) => `curve_num_nodes[${ch}]`,
      node: (ch, k, axis) => `curve_nodes[${ch}][${k}].${axis}`,
      type: (ch) => `curve_type[${ch}]`,
      tabs: (p) => p.curve_autoscale === 1,
      editable: () => true,
      colored: true,
    },
  },
  {
    // rgblevels.c gui_init and _rgblevels_show_hide_controls (preserve colors
    // shows only for linked channels); the levels widget (black, gray and white
    // handles, R, G and B tabs for independent channels) follows the mode.
    op: "rgblevels", group: "tonecurve", title: "RGB levels",
    levels: { after: "autoscale" },
    fields: [
      { path: "autoscale", label: "Mode" },
      { path: "preserve_colors", label: "Preserve colors", showIf: (p) => p.autoscale === 0 },
    ],
  },
  {
    // toneequal.c gui_init (the simple, advanced and masking pages) and
    // show_guiding_controls (the guided filter settings hide for no filter,
    // and mask contrast compensation shows only for the guided filter and
    // EIGF). The Advanced curve and its transformed smoothing slider share
    // the same bands as Simple. Mask display and histogram are readouts.
    op: "toneequal", group: "tonecurve", title: "Tone equalizer",
    fields: [
      // dt_bauhaus_widget_set_label names the simple page's bands by their EV
      { path: "noise", label: "-8 EV", tab: "Simple", unit: "EV" },
      { path: "ultra_deep_blacks", label: "-7 EV", tab: "Simple", unit: "EV" },
      { path: "deep_blacks", label: "-6 EV", tab: "Simple", unit: "EV" },
      { path: "blacks", label: "-5 EV", tab: "Simple", unit: "EV" },
      { path: "shadows", label: "-4 EV", tab: "Simple", unit: "EV" },
      { path: "midtones", label: "-3 EV", tab: "Simple", unit: "EV" },
      { path: "highlights", label: "-2 EV", tab: "Simple", unit: "EV" },
      { path: "whites", label: "-1 EV", tab: "Simple", unit: "EV" },
      { path: "speculars", label: "+0 EV", tab: "Simple", unit: "EV" },
      { path: "smoothing", label: "curve smoothing", tab: "Advanced" },
      { path: "exposure_boost", label: "Mask exposure compensation", tab: "Advanced", soft: [-4, 4], unit: "EV" },
      { path: "contrast_boost", label: "Mask contrast compensation", tab: "Advanced", soft: [-2, 2], unit: "EV",
        showIf: (p) => p.details === 2 || p.details === 4 },
      // DT_TONEEQ_LAST (7) closes the enum and is no estimator
      { path: "method", label: "Luminance estimator", tab: "Masking", options: [0, 1, 2, 3, 4, 5, 6] },
      { path: "details", label: "Preserve details", tab: "Masking" },
      { path: "iterations", label: "Filter diffusion", tab: "Masking", soft: [1, 5], showIf: (p) => p.details !== 0 },
      { path: "blending", label: "Smoothing diameter", tab: "Masking", soft: [1, 45], unit: "%", showIf: (p) => p.details !== 0 },
      { path: "feathering", label: "Edges refinement/feathering", tab: "Masking", soft: [0.1, 50], showIf: (p) => p.details !== 0 },
      { path: "quantization", label: "Mask quantization", tab: "Masking", unit: "EV", showIf: (p) => p.details !== 0 },
    ],
  },
  {
    // shadhi.c gui_init; nothing hides a field. left out: flags (the
    // unbounded and filter bits, no widget), order, reserved2 and
    // low_approximation (no widget either)
    op: "shadhi", group: "tonecurve", title: "Shadows and highlights",
    fields: [
      { path: "shadows", label: "Shadows" },
      { path: "highlights", label: "Highlights" },
      { path: "whitepoint", label: "White point adjustment" },
      { path: "shadhi_algo", label: "Soften with" },
      { path: "radius", label: "Radius" },
      { path: "compress", label: "Compress", unit: "%" },
      { path: "shadows_ccorrect", label: "Shadows color adjustment", unit: "%" },
      { path: "highlights_ccorrect", label: "Highlights color adjustment", unit: "%" },
    ],
  },
  {
    // colorequal.c gui_init, _init_sliders and gui_changed: node placement
    // under the graph, then the collapsible "control sliders" (a notebook of
    // hue, saturation and brightness pages, one slider per hue node) and the
    // collapsible "options". the percent sliders have a hard max <= 10, so
    // set_format gives them factor 100 (not repeated); _init_sliders offsets
    // saturation and brightness by -100 so 1.0 reads 0%. the four guided
    // filter sliders hide with use_filter. ModuleCard draws the active tab's
    // node graph and shows smoothing_hue on Hue. The color and white level
    // pickers sample the photo through the module input. The guided-filter
    // previews follow the active channel and appear while the filter is on.
    op: "colorequal", group: "hsl", title: "Color equalizer",
    fields: COLOREQUAL,
  },
  {
    // satcurvergb.c gui_init and gui_changed: the formula combobox, then the
    // collapsible "guided filter" section. gui_changed disables the guided filter
    // section when not using darktable UCS or when use_guided_filter is off.
    // The saturation and brilliance curves are ModuleGraph (SaturationCurve),
    // with a photo saturation picker and saturation mask preview. Derived
    // protect center and transition width sliders map to gf_protect_from and
    // gf_protect_to when use_guided_filter is enabled.
    op: "satcurvergb", group: "hsl", title: "Saturation curve", graph: "satcurve",
    fields: [
      { path: "formula", label: "Saturation formula" },
      { path: "use_guided_filter", label: "Use guided filter", section: "Guided filter" },
      { path: "gf_radius", label: "Filter radius", section: "Guided filter", unit: "px", digits: 1 },
      { path: "gf_feathering", label: "Edge feathering", section: "Guided filter", digits: 1 },
      { path: "noise_protection", label: "Noise protection", section: "Guided filter", unit: "%", digits: 2 },
    ],
  },
  {
    // velvia.c gui_init: two sliders, nothing hidden. strength has no
    // description in introspection; darktable labels it from its field name
    op: "velvia", group: "hsl", title: "Velvia",
    fields: [
      { path: "strength", label: "Strength", unit: "%" },
      { path: "bias", label: "Mid-tones bias" },
    ],
  },
  {
    // colorcontrast.c gui_init: the two steepness sliders. left out: a_offset,
    // b_offset and unbound, which have no widget
    op: "colorcontrast", group: "hsl", title: "Color contrast",
    fields: [
      { path: "a_steepness", label: "Green-magenta contrast" },
      { path: "b_steepness", label: "Blue-yellow contrast" },
    ],
  },
  {
    // colorzones.c gui_init: the three from_params widgets under the graph
    // (select by, process mode, mix); gui_changed hides nothing. the graph is
    // ModuleGraph's ColorZonesCurve: the lightness, chroma and hue pages,
    // node add, drag and remove, edit by area, photo LCh sample picker,
    // selection mask preview, and the interpolation combobox editing curve_type
    // of the shown page. splines_version (no widget) is kept as read.
    // left out: create curve from area picker. enum value 3 of channel has no
    // description and is not offered
    op: "colorzones", group: "hsl", title: "Color zones", graph: "colorzones",
    fields: [
      { path: "channel", label: "Select by", options: [0, 1, 2] },
      { path: "mode", label: "Process mode" },
      { path: "strength", label: "Mix", unit: "%" },
    ],
  },
  {
    // colorharmonizer.c gui_init and _update_visibility: rule, auto-detect,
    // RYB anchor/custom hue sliders + pickers, swatches, vectorscope sync,
    // pull sliders, and per-node saturation sliders.
    op: "colorharmonizer", group: "hsl", title: "Color harmonizer",
    derive: (params, _size, before) => {
      if (params.rule === 9 && (before.rule ?? 3) !== 9) {
        const nodes = getHarmonyNodes(before.rule ?? 3, before.anchor_hue ?? 0.1, [], 4);
        const n = Math.min(4, Math.max(2, nodes.length));
        const out: Record<string, number> = { num_custom_nodes: n };
        for (let i = 0; i < n; i++) out[`custom_hue[${i}]`] = nodes[i] ?? nodes[0] ?? 0;
        return out;
      }
      return {};
    },
    fields: [
      { path: "rule", label: "Harmony rule" },
      { path: "num_custom_nodes", label: "Nodes", digits: 0, showIf: (p) => p.rule === 9 },
      { path: "pull_strength", label: "Pull strength" },
      { path: "pull_width", label: "Pull width", digits: 2 },
      { path: "neutral_protection", label: "Neutral color protection", digits: 2 },
      { path: "smoothing", label: "Smoothing", digits: 2 },
      { path: "node_saturation[0]", label: "Hue 1", section: "Saturation", unit: "%", factor: 100, digits: 0,
        track: (p) => nodeSatTrack(getHarmonyNodes(p.rule ?? 3, p.anchor_hue ?? 0.1, [p["custom_hue[0]"] ?? 0, p["custom_hue[1]"] ?? 0.25, p["custom_hue[2]"] ?? 0.5, p["custom_hue[3]"] ?? 0.75], p.num_custom_nodes ?? 4)[0] ?? 0),
        showIf: (p) => (p.rule === 9 ? Math.min(4, Math.max(2, p.num_custom_nodes)) : [1, 3, 4, 2, 3, 2, 3, 4, 4][p.rule]) > 0 },
      { path: "node_saturation[1]", label: "Hue 2", section: "Saturation", unit: "%", factor: 100, digits: 0,
        track: (p) => nodeSatTrack(getHarmonyNodes(p.rule ?? 3, p.anchor_hue ?? 0.1, [p["custom_hue[0]"] ?? 0, p["custom_hue[1]"] ?? 0.25, p["custom_hue[2]"] ?? 0.5, p["custom_hue[3]"] ?? 0.75], p.num_custom_nodes ?? 4)[1] ?? 0),
        showIf: (p) => (p.rule === 9 ? Math.min(4, Math.max(2, p.num_custom_nodes)) : [1, 3, 4, 2, 3, 2, 3, 4, 4][p.rule]) > 1 },
      { path: "node_saturation[2]", label: "Hue 3", section: "Saturation", unit: "%", factor: 100, digits: 0,
        track: (p) => nodeSatTrack(getHarmonyNodes(p.rule ?? 3, p.anchor_hue ?? 0.1, [p["custom_hue[0]"] ?? 0, p["custom_hue[1]"] ?? 0.25, p["custom_hue[2]"] ?? 0.5, p["custom_hue[3]"] ?? 0.75], p.num_custom_nodes ?? 4)[2] ?? 0),
        showIf: (p) => (p.rule === 9 ? Math.min(4, Math.max(2, p.num_custom_nodes)) : [1, 3, 4, 2, 3, 2, 3, 4, 4][p.rule]) > 2 },
      { path: "node_saturation[3]", label: "Hue 4", section: "Saturation", unit: "%", factor: 100, digits: 0,
        track: (p) => nodeSatTrack(getHarmonyNodes(p.rule ?? 3, p.anchor_hue ?? 0.1, [p["custom_hue[0]"] ?? 0, p["custom_hue[1]"] ?? 0.25, p["custom_hue[2]"] ?? 0.5, p["custom_hue[3]"] ?? 0.75], p.num_custom_nodes ?? 4)[3] ?? 0),
        showIf: (p) => (p.rule === 9 ? Math.min(4, Math.max(2, p.num_custom_nodes)) : [1, 3, 4, 2, 3, 2, 3, 4, 4][p.rule]) > 3 },
    ],
  },
  {
    // primaries.c gui_init (_setup_hue_slider and _setup_purity_slider): hue
    // and purity per primary, then the achromatic tint. hues are stored in
    // radians and shown in degrees (RAD_2_DEG, 57.29578), their soft range is
    // +-20 degrees; purity is shown as an offset percentage (1.0 reads 0%).
    // gui_changed only repaints slider backgrounds. every param has a widget,
    // no custom editor needed
    op: "primaries", group: "hsl", title: "RGB primaries",
    fields: [
      { path: "red_hue", label: "Red hue", soft: [-0.349066, 0.349066], factor: 57.29578, unit: "°", digits: 1 },
      { path: "red_purity", label: "Red purity", soft: [0.5, 1.5], factor: 100, offset: -100, unit: "%", digits: 1 },
      { path: "green_hue", label: "Green hue", soft: [-0.349066, 0.349066], factor: 57.29578, unit: "°", digits: 1 },
      { path: "green_purity", label: "Green purity", soft: [0.5, 1.5], factor: 100, offset: -100, unit: "%", digits: 1 },
      { path: "blue_hue", label: "Blue hue", soft: [-0.349066, 0.349066], factor: 57.29578, unit: "°", digits: 1 },
      { path: "blue_purity", label: "Blue purity", soft: [0.5, 1.5], factor: 100, offset: -100, unit: "%", digits: 1 },
      { path: "achromatic_tint_hue", label: "Tint hue", factor: 57.29578, unit: "°", digits: 1 },
      { path: "achromatic_tint_purity", label: "Tint purity", soft: [0, 0.2], factor: 100, unit: "%", digits: 1 },
    ],
  },
  {
    // colorcorrection.c gui_init: the a/b grid (ColorCorrectionGrid over hia,
    // hib, loa and lob), then one saturation slider; the slider has no
    // description, darktable labels it from the field name
    op: "colorcorrection", group: "hsl", title: "Color correction",
    fields: [
      { path: "saturation", label: "Saturation" },
    ],
  },
  {
    // colorchecker.c gui_init: the patch grid, a patch combobox, lightness,
    // green-magenta, blue-yellow and saturation sliders for the selected
    // patch's target and a relative/absolute target combobox; ModulePatches
    // draws them over source_L/a/b, target_L/a/b and num_patches (a click
    // selects, a double-click resets and a right-click deletes a patch).
    // the picker button selects the patch nearest the picked Lab color
    // (color_picker_apply) and shift+click replaces or adds a patch with it
    // (checker_button_press). darktable keeps the picker on after a pick;
    // here one click on the photo is one pick, and its color is held for
    // shift+click until the photo changes or the card closes
    op: "colorchecker", group: "hsl", title: "Color look up table",
    patches: true,
    fields: [],
  },
  {
    // lut3d.c gui_init: file chooser button and file combobox, then (with
    // gmic) a LUT name entry and list, then the color space and interpolation
    // comboboxes. darktable hides the color space combobox when the module
    // sits outside the colorin to colorout stretch of the pipe (_show_hide_
    // colorspace, which depends on the module order, not on params), so it is
    // listed unconditionally. the file chooser is the engine's field `lut_file`
    // over filepath (files.c), in the folder of Preferences > Modules.
    // left out: lutname and the LUT name entry and list (gmic's compressed
    // LUTs; the engine is built without gmic), nb_keypoints and c_clut (the
    // compressed LUT data, no widget)
    op: "lut3d", group: "hsl", title: "LUT 3D",
    fields: [
      { path: "lut_file", label: "LUT file", file: "lut" },
      { path: "colorspace", label: "Application color space" },
      { path: "interpolation", label: "Interpolation" },
    ],
  },
  {
    // colormapping.c gui_init: source and target cluster previews and the
    // acquire buttons, then three sliders; gui_changed hides nothing (it only
    // clears the stored clusters when the cluster count moves, so changing
    // "number of clusters" discards an acquired source and target, `clears`).
    // the previews and buttons are ModuleClusters over the engine's fields
    // cm_source and cm_target (engine/cmapping.c), which carry flag and the
    // histograms, weights and deviations behind the previews. darktable
    // analyzes the preview pipe's copy of the module's input; the engine
    // analyzes its own preview-sized image of it. left out: the source that
    // darktable keeps for the next photo opened in the same session (the
    // module's flowback, held in the GUI and in /tmp/dt_colormapping_loaded and
    // applied to the defaults by reload_defaults); Copy Settings moves it
    op: "colormapping", group: "hsl", title: "Color mapping",
    clusters: true,
    fields: [
      { path: "n", label: "Number of clusters", digits: 0, clears: ["cm_source", "cm_target"] },
      { path: "dominance", label: "Color dominance", unit: "%" },
      { path: "equalization", label: "Histogram equalization", unit: "%" },
    ],
  },
  {
    // Simple's B&W conversion with color calibration: its own instance, a
    // gray mix, so darktable's Gray page comes first
    op: "channelmixerrgb", group: "bw", title: "Color calibration",
    instance: { name: "bw", add: [["bw_mode", 1], ["mod_bw", 0]] },
    fields: [...CALIBRATION.filter((f) => f.tab === "Gray"), ...CALIBRATION.filter((f) => f.tab !== "Gray")],
  },
  {
    // the color equalizer's first instance, which HSL / Color's card shows
    // too: Simple's B&W conversion with the color equalizer desaturates every
    // band, and its mix is the brightness page, so that page comes first
    op: "colorequal", group: "bw", title: "Color equalizer",
    fields: [...COLOREQUAL.filter((f) => !f.tab && !f.section), ...COLOREQUAL.filter((f) => f.tab === "Brightness"),
             ...COLOREQUAL.filter((f) => f.tab && f.tab !== "Brightness"), ...COLOREQUAL.filter((f) => !f.tab && f.section)],
  },
  {
    // monochrome.c gui_init: the highlights slider under the filter graph.
    // ModuleCard draws the virtual filter over a, b and size. The
    // photo picker reads this instance's input Lab.
    op: "monochrome", group: "bw", title: "Monochrome",
    fields: [
      { path: "highlights", label: "Highlights" },
    ],
  },
  {
    // the same instance as Basic's card: Simple's Color Grading wheels set
    // its 4 ways page, so that page comes first
    op: "colorbalancergb", group: "colorgrading", title: "Color balance rgb",
    fields: [...COLORBALANCERGB.filter((f) => f.tab === "4 ways"), ...COLORBALANCERGB.filter((f) => f.tab !== "4 ways")],
    wheels: CB_WHEELS,
  },
  {
    // colorbalance.c gui_init, set_visible_widgets and _configure_slider_blocks
    // (the list layout's section headings); the master section hides in the
    // legacy sRGB mode. index 0 of lift, gamma and gain is the factor, 1-3
    // red, green and blue (CHANNEL_*). ModuleCard adds, from
    // ColorBalanceTools, the color control sliders choice (a darktablerc
    // preference there, kept in Immage's settings; it starts at both, not
    // HSL, so the RGB sliders stay), each block's hue and saturation sliders,
    // the factor, neutralize and contrast fulcrum pickers and the auto
    // optimizers (slope, offset, power only), with the math in colorbalance.ts.
    // left out: the block layout preference (list, columns or tabs)
    op: "colorbalance", group: "colorgrading", title: "Color balance",
    fields: [
      { path: "mode", label: "Mode" },
      { path: "saturation", label: "Input saturation", section: "Master", soft: [0.5, 1.5], digits: 2, unit: "%", showIf: (p) => p.mode !== 2 },
      { path: "saturation_out", label: "Output saturation", section: "Master", soft: [0.5, 1.5], digits: 2, unit: "%", showIf: (p) => p.mode !== 2 },
      { path: "grey", label: "Contrast fulcrum", section: "Master", unit: "%", showIf: (p) => p.mode !== 2 },
      { path: "contrast", label: "Contrast", section: "Master", soft: [0.5, 1.5], factor: -100, offset: 100, digits: 2, unit: "%", showIf: (p) => p.mode !== 2 },
      { path: "lift[0]", label: "Factor", section: "Shadows: lift / offset", soft: [0.95, 1.05], factor: 100, offset: -100, digits: 2, unit: "%" },
      { path: "lift[1]", label: "Red", section: "Shadows: lift / offset", soft: [0.95, 1.05], offset: -1, digits: 5 },
      { path: "lift[2]", label: "Green", section: "Shadows: lift / offset", soft: [0.95, 1.05], offset: -1, digits: 5 },
      { path: "lift[3]", label: "Blue", section: "Shadows: lift / offset", soft: [0.95, 1.05], offset: -1, digits: 5 },
      { path: "gamma[0]", label: "Factor", section: "Mid-tones: gamma / power", soft: [0.5, 1.5], factor: 100, offset: -100, digits: 2, unit: "%" },
      { path: "gamma[1]", label: "Red", section: "Mid-tones: gamma / power", soft: [0.5, 1.5], offset: -1, digits: 5 },
      { path: "gamma[2]", label: "Green", section: "Mid-tones: gamma / power", soft: [0.5, 1.5], offset: -1, digits: 5 },
      { path: "gamma[3]", label: "Blue", section: "Mid-tones: gamma / power", soft: [0.5, 1.5], offset: -1, digits: 5 },
      { path: "gain[0]", label: "Factor", section: "Highlights: gain / slope", soft: [0.5, 1.5], factor: 100, offset: -100, digits: 2, unit: "%" },
      { path: "gain[1]", label: "Red", section: "Highlights: gain / slope", soft: [0.5, 1.5], offset: -1, digits: 5 },
      { path: "gain[2]", label: "Green", section: "Highlights: gain / slope", soft: [0.5, 1.5], offset: -1, digits: 5 },
      { path: "gain[3]", label: "Blue", section: "Highlights: gain / slope", soft: [0.5, 1.5], offset: -1, digits: 5 },
    ],
  },
  {
    // splittoning.c gui_init and gui_init_section: shadows and highlights,
    // each a hue in degrees, saturation, color swatch, and photo picker, then
    // the properties section.
    op: "splittoning", group: "colorgrading", title: "Split-toning",
    fields: [
      { path: "shadow_hue", label: "Hue", section: "Shadows", factor: 360, unit: "°", track: HUE_TRACK },
      { path: "shadow_saturation", label: "Saturation", section: "Shadows",
        track: (p) => saturationTrack(p.shadow_hue ?? 0) },
      { path: "highlight_hue", label: "Hue", section: "Highlights", factor: 360, unit: "°", track: HUE_TRACK },
      { path: "highlight_saturation", label: "Saturation", section: "Highlights",
        track: (p) => saturationTrack(p.highlight_hue ?? 0.2) },
      { path: "balance", label: "Balance", section: "Properties", factor: -100, offset: 100, digits: 4,
        track: (p) => splittoningBalanceTrack(p.shadow_hue ?? 0, p.highlight_hue ?? 0.2) },
      { path: "compress", label: "Compress", section: "Properties", unit: "%" },
    ],
  },
  {
    // colorize.c gui_init: four sliders, color swatch, and photo hue/saturation
    // picker. left out: version, which darktable keeps internally
    op: "colorize", group: "colorgrading", title: "Colorize",
    fields: [
      { path: "hue", label: "Hue", factor: 360, unit: "°", track: HUE_TRACK },
      { path: "saturation", label: "Saturation", unit: "%",
        track: (p) => saturationTrack(p.hue ?? 0) },
      { path: "lightness", label: "Lightness", unit: "%" },
      { path: "source_lightness_mix", label: "Source mix", unit: "%" },
    ],
  },
  {
    // demosaic.c gui_init and gui_changed. darktable shows one of four method
    // comboboxes over the one demosaicing_method param, by the photo's sensor
    // (bayer, bayer4, X-Trans, monochrome), so the card lists every method.
    // sensor rules that read the image are left out: bayer4 hides color
    // smoothing and capture sharpen, and darktable rewrites a method from the
    // other sensor type. 3, 4, 1027 and 1029 are the passthrough methods,
    // 1024 the X-Trans and 2048 the dual flag. left out: moire_thrs and
    // moire_mix, which have no widget, and the mask view and auto radius
    // buttons beside the sliders
    op: "demosaic", group: "detail", title: "Demosaic",
    fields: [
      { path: "demosaicing_method", label: "Method" },
      { path: "dual_thrs", label: "Dual threshold", digits: 2, showIf: (p) => (p.demosaicing_method & 2048) !== 0 },
      { path: "median_thrs", label: "Edge threshold", digits: 3, showIf: (p) => p.demosaicing_method === 0 },
      { path: "lmmse_refine", label: "LMMSE refine", showIf: (p) => p.demosaicing_method === 6 },
      { path: "color_smoothing", label: "Color smoothing",
        showIf: (p) => !PASSING(p) && (p.demosaicing_method & 2048) === 0 && p.demosaicing_method !== 7 },
      { path: "green_eq", label: "Match greens",
        showIf: (p) => !PASSING(p) && (p.demosaicing_method & 1024) === 0 && p.demosaicing_method !== 7 },
      { path: "cs_enabled", label: "Capture sharpen", showIf: (p) => !PASSING(p) },
      { path: "cs_iter", label: "Iterations", section: "Capture sharpen controls", showIf: (p) => CAPTURE(p) },
      { path: "cs_radius", label: "Radius", section: "Capture sharpen controls", unit: "px", digits: 2, showIf: (p) => CAPTURE(p) },
      { path: "cs_thrs", label: "Contrast sensitivity", section: "Capture sharpen controls", showIf: (p) => CAPTURE(p) },
      { path: "cs_boost", label: "Corner boost", section: "Capture sharpen controls", unit: "px", digits: 2, showIf: (p) => CAPTURE(p) },
      { path: "cs_center", label: "Sharp center", section: "Capture sharpen controls", unit: "%", digits: 0,
        showIf: (p) => CAPTURE(p) && p.cs_boost !== 0 },
    ],
  },
  {
    // retouch.c's wavelet bar limits the decomposition to 15 and updates
    // merge_from_scale in the same change when the scale count drops.
    op: "retouch", group: "detail", title: "Retouch", existingOnly: true,
    fields: [
      { path: "num_scales", label: "scales:", soft: [0, 15], digits: 0 },
      { path: "merge_from_scale", label: "merge from:", soft: [0, 15], digits: 0 },
    ],
    derive: (p) => {
      const num_scales = Math.max(0, Math.min(15, Math.round(p.num_scales)));
      const merge_from_scale = Math.max(0, Math.min(num_scales, Math.round(p.merge_from_scale)));
      return {
        ...(num_scales !== p.num_scales ? { num_scales } : {}),
        ...(merge_from_scale !== p.merge_from_scale ? { merge_from_scale } : {}),
      };
    },
  },
  {
    // sharpen.c gui_init: three sliders, no visibility rules. Simple's
    // Sharpening with sharpen drives the first instance
    op: "sharpen", group: "detail", title: "Sharpen",
    fields: [
      { path: "radius", label: "Radius", soft: [0, 8], digits: 3 },
      { path: "amount", label: "Amount", digits: 3 },
      { path: "threshold", label: "Threshold", digits: 3 },
    ],
  },
  {
    // Simple's Sharpening with diffuse or sharpen: its own instance, from
    // darktable's "sharpness | normal" preset; Add module makes it at that
    // preset's 3 iterations
    op: "diffuse", group: "detail", title: "Diffuse or sharpen",
    instance: { name: "sharpen", add: [["mod_sharpening", 1], ["sharp_amount", 3]] },
    fields: DIFFUSE,
  },
  {
    // denoiseprofile.c gui_init, gui_changed and gui_update: the toggles and
    // mode, the non-local means box, the wavelets box, then the sliders under
    // them. mode 2 (compute variance) is offered only with darktable's
    // show_compute_variance_mode preference, off by default; compensate
    // highlight preservation shows only for photos whose ISO shifts
    // highlight preservation (_get_iso_highlight_preservation_shift).
    // the wavelet curves (x and y) follow the wavelets modes (denoiseprofile.c
    // gui_changed): tabs all, R, G and B, or luma and chroma (Y0, U0V0) for
    // the Y0U0V0 color mode, which only the new transform offers.
    // The camera noise profile selector is rendered by ModuleCard.
    // Left out: the variance labels.
    op: "denoiseprofile", group: "detail", title: "Denoise (profiled)",
    bands: {
      before: "overshooting", channels: 6, count: 7,
      show: (p) => p.mode === 1 || p.mode === 4,
      tabs: (p) => p.wavelet_color_mode === 1 && p.use_new_vst === 1
        ? [{ label: "luma", title: "Y0", ch: 4, color: "rgb(179,179,179)" }, { label: "chroma", title: "U0V0", ch: 5, color: "rgb(204,102,0)" }]
        : [{ label: "all", ch: 0, color: "rgb(179,179,179)" }, { label: "R", ch: 1, color: "rgb(179,26,26)" },
           { label: "G", ch: 2, color: "rgb(26,179,26)" }, { label: "B", ch: 3, color: "rgb(26,26,179)" }],
    },
    fields: [
      { path: "compensate_hilite_pres", label: "Compensate highlight preservation" },
      { path: "wb_adaptive_anscombe", label: "Whitebalance-adaptive transform" },
      { path: "mode", label: "Mode", options: [0, 3, 1, 4] },
      { path: "radius", label: "Patch size", soft: [0, 8], digits: 0, showIf: (p) => p.mode === 0 },
      { path: "nbhood", label: "Search radius", digits: 0, showIf: (p) => p.mode === 0 },
      { path: "scattering", label: "Scattering", soft: [0, 1], showIf: (p) => p.mode === 0 },
      { path: "central_pixel_weight", label: "Central pixel weight", soft: [0, 1], showIf: (p) => p.mode === 0 || p.mode === 3 },
      { path: "wavelet_color_mode", label: "Color mode", showIf: (p) => (p.mode === 1 || p.mode === 4) && p.use_new_vst === 1 },
      { path: "overshooting", label: "Adjust autoset parameters", soft: [0.001, 4], showIf: (p) => p.mode === 3 || p.mode === 4 },
      { path: "strength", label: "Strength", soft: [0.001, 4], digits: 3 },
      { path: "shadows", label: "Preserve shadows", showIf: (p) => p.use_new_vst === 1 && p.mode !== 3 && p.mode !== 4 },
      { path: "bias", label: "Bias correction", soft: [-10, 10], showIf: (p) => p.use_new_vst === 1 && p.mode !== 3 && p.mode !== 4 },
      // old edits' upgrades, shown only while off
      { path: "fix_anscombe_and_nlmeans_norm", label: "Fix various bugs in algorithm", showIf: (p) => p.fix_anscombe_and_nlmeans_norm === 0 },
      { path: "use_new_vst", label: "Upgrade profiled transform", showIf: (p) => p.use_new_vst === 0 },
    ],
  },
  {
    // highpass.c gui_init. both sliders are "%" over 0-100, so darktable
    // shows them unscaled
    op: "highpass", group: "detail", title: "Highpass",
    fields: [
      { path: "sharpness", label: "Sharpness", unit: "%" },
      { path: "contrast", label: "Contrast boost", unit: "%" },
    ],
  },
  {
    // nlmeans.c gui_init: four sliders, no visibility rules. strength's max
    // is 100000, so its "%" shows it unscaled
    op: "nlmeans", group: "detail", title: "Astrophoto denoise",
    fields: [
      { path: "radius", label: "Patch size", soft: [0, 4], digits: 0 },
      { path: "strength", label: "Strength", soft: [0, 100], unit: "%", digits: 0 },
      { path: "luma", label: "Luma", unit: "%", digits: 0 },
      { path: "chroma", label: "Chroma", unit: "%", digits: 0 },
    ],
  },
  {
    // rawdenoise.c gui_init: the wavelet curves (x and y) behind the all, R,
    // G and B tabs, then the threshold
    op: "rawdenoise", group: "detail", title: "Raw denoise",
    bands: {
      before: "threshold", channels: 4, count: 5, show: () => true,
      tabs: () => [{ label: "all", ch: 0, color: "rgb(179,179,179)" }, { label: "R", ch: 1, color: "rgb(179,26,26)" },
                   { label: "G", ch: 2, color: "rgb(26,179,26)" }, { label: "B", ch: 3, color: "rgb(26,26,179)" }],
    },
    fields: [
      { path: "threshold", label: "Noise threshold", soft: [0, 0.1], digits: 3 },
    ],
  },
  {
    // bilateral.cc gui_init: four sliders, no visibility rules
    op: "bilateral", group: "detail", title: "Surface blur",
    fields: [
      { path: "radius", label: "Radius", soft: [1, 30] },
      { path: "red", label: "Red", soft: [0.0001, 0.1], digits: 4 },
      { path: "green", label: "Green", soft: [0.0001, 0.1], digits: 4 },
      { path: "blue", label: "Blue", soft: [0.0001, 0.1], digits: 4 },
    ],
  },
  {
    // atrous.c gui_init: a luma, chroma and edges notebook over the curve
    // graph, then mix. the graph is ModuleGraph (Simple's ContrastEqualizer,
    // which edits the band heights y; the node positions x stay as they
    // are). left out: octaves, which has no widget
    op: "atrous", group: "detail", title: "Contrast equalizer", graph: "equalizer",
    fields: [
      { path: "mix", label: "Mix" },
    ],
  },
  {
    // lowpass.c gui_init: five widgets, no visibility rules. left out: order
    // and unbound, which have no widget
    op: "lowpass", group: "detail", title: "Lowpass",
    fields: [
      { path: "radius", label: "Radius" },
      { path: "lowpass_algo", label: "Soften with" },
      { path: "contrast", label: "Contrast" },
      { path: "brightness", label: "Brightness" },
      { path: "saturation", label: "Saturation" },
    ],
  },
  {
    // lens.cc gui_init and gui_changed: the method picks one of three pages
    // (Lensfun, embedded metadata, only the manual vignette), the vignette
    // section is under all three. darktable lists embedded metadata only
    // for a photo that has it, and hides the TCA override for monochrome
    // and the fine-tuning of what a DNG lacks; those rules read the image
    // and are left out. left out too: the camera picker and the focal
    // length, aperture and distance menus, and "use latest algorithm", which
    // is not a param. the lens picker is Simple's (lensPick).
    // Simple drives the first instance. gui_changed sets has_been_set on
    // every edit but the method's: until it is on, darktable renders the
    // defaults
    op: "lens", group: "lens", title: "Lens correction", lensPick: true,
    touch: { set: [["has_been_set", 1]], except: ["method"] },
    fields: [
      { path: "method", label: "Correction method" },
      { path: "modify_flags", label: "Corrections", showIf: (p) => p.method !== 2 },
      { path: "target_geom", label: "Target geometry", options: [1, 2, 3, 4, 5, 6, 7, 8], showIf: (p) => p.method === 1 },
      { path: "scale", label: "Scale", digits: 3, showIf: (p) => p.method === 1 },
      { path: "inverse", label: "Mode", showIf: (p) => p.method === 1 },
      { path: "tca_override", label: "TCA override", showIf: (p) => p.method === 1 },
      { path: "tca_r", label: "TCA red", digits: 5, showIf: (p) => p.method === 1 && p.tca_override === 1 },
      { path: "tca_b", label: "TCA blue", digits: 5, showIf: (p) => p.method === 1 && p.tca_override === 1 },
      { path: "cor_dist_ft", label: "Distortion", section: "Fine-tuning", digits: 3, showIf: (p) => p.method === 0 },
      { path: "cor_vig_ft", label: "Vignetting", section: "Fine-tuning", digits: 3, showIf: (p) => p.method === 0 },
      // version 2 of the metadata algorithm, md_version 1
      { path: "cor_ca_r_ft", label: "TCA red", section: "Fine-tuning", digits: 3, showIf: (p) => p.method === 0 && p.md_version >= 1 },
      { path: "cor_ca_b_ft", label: "TCA blue", section: "Fine-tuning", digits: 3, showIf: (p) => p.method === 0 && p.md_version >= 1 },
      { path: "scale_md", label: "Image scale", section: "Fine-tuning", digits: 4, showIf: (p) => p.method === 0 },
      { path: "v_strength", label: "Strength", section: "Manual vignette correction", unit: "%", digits: 1 },
      { path: "v_radius", label: "Radius", section: "Manual vignette correction", unit: "%", digits: 1 },
      { path: "v_steepness", label: "Steepness", section: "Manual vignette correction", unit: "%", digits: 1 },
    ],
  },
  {
    // cacorrectrgb.c gui_init: no visibility rules. Simple's Defringe drives
    // the first instance
    op: "cacorrectrgb", group: "lens", title: "Chromatic aberrations",
    fields: [
      { path: "guide_channel", label: "Guide" },
      { path: "radius", label: "Radius" },
      { path: "strength", label: "Strength" },
      { path: "mode", label: "Correction mode", section: "Advanced parameters" },
      { path: "refine_manifolds", label: "Very large chromatic aberration", section: "Advanced parameters" },
    ],
  },
  {
    // cacorrect.c gui_init. darktable shows the two only for bayer raws,
    // a rule that reads the image and is left out
    op: "cacorrect", group: "lens", title: "Raw chromatic aberrations",
    fields: [
      { path: "iterations", label: "Iterations" },
      { path: "avoidshift", label: "Avoid colorshift" },
    ],
  },
  {
    // hotpixels.c gui_init, for raws only (a rule that reads the image).
    // left out: the count of pixels fixed beside the mark toggle. Simple's
    // Hot Pixels drives it, with the sliders times 100
    op: "hotpixels", group: "lens", title: "Hot pixels",
    fields: [
      { path: "threshold", label: "Threshold", digits: 4 },
      { path: "strength", label: "Strength", digits: 4 },
      { path: "permissive", label: "Detect by 3 neighbors" },
      { path: "markfixed", label: "Mark fixed pixels" },
    ],
  },
  {
    // ashift.c gui_init and gui_changed: rotation and the crop mode, then the
    // manual perspective section, whose lens model, focal length and crop
    // factor show for the specific model only. gui_changed refits the crop
    // box (do_crop) on every edit; derive does that with Simple's autoCrop,
    // which fits the photo's own aspect (darktable's "original format") and
    // knows no lens model, so the card leaves out the automatic cropping
    // menu and the lens model and sets Simple's: the specific model at
    // 28 mm, crop factor 1 and no lens dependence renders as generic does
    // and applies the aspect adjust. darktable names the lens shifts the
    // other way round for a photo turned a quarter, a rule that reads the
    // image. left out too: lens dependence (hidden in darktable), the
    // structure and fit buttons (Simple's Upright) and the crop box and drawn
    // lines. Simple's Transform panel drives the module
    op: "ashift", group: "transform", title: "Rotate and perspective",
    touch: { set: [["mode", 1], ["f_length", 28], ["crop_factor", 1], ["orthocorr", 0]] },
    derive: (p, size) => p.cropmode === 0
      ? { cl: 0, cr: 1, ct: 0, cb: 1 }
      : autoCrop(p.rotation, p.lensshift_v, p.lensshift_h, size.width, size.height, p.aspect, p.shear),
    fields: [
      { path: "rotation", label: "Rotation", soft: [-10, 10], factor: -1, unit: "°" },
      { path: "lensshift_v", label: "Lens shift (vertical)", section: "Manual perspective", soft: [-1, 1], digits: 3 },
      { path: "lensshift_h", label: "Lens shift (horizontal)", section: "Manual perspective", soft: [-1, 1], digits: 3 },
      { path: "shear", label: "Shear", section: "Manual perspective", soft: [-0.2, 0.2], digits: 3 },
      { path: "aspect", label: "Aspect adjust", section: "Manual perspective" },
    ],
  },
  {
    // flip.c gui_init: a reset label and four buttons, which set the
    // orientation; it is not a slider. the buttons run the toolbar's turn,
    // whose crop and mask shapes turn too
    op: "flip", group: "transform", title: "Orientation",
    turns: [
      { label: "Rotate 90 degrees CCW", how: "ccw" },
      { label: "Rotate 90 degrees CW", how: "cw" },
      { label: "Flip horizontally", how: "h" },
      { label: "Flip vertically", how: "v" },
    ],
    fields: [],
  },
  {
    // scalepixels.c gui_init, its one slider
    op: "scalepixels", group: "transform", title: "Scale pixels",
    fields: [
      { path: "pixel_aspect_ratio", label: "Pixel aspect ratio" },
    ],
  },
  {
    // enlargecanvas.c gui_init; "%" over a 0-100 range keeps the value as
    // it is. the color enum's count has no description and is not offered
    op: "enlargecanvas", group: "transform", title: "Enlarge canvas",
    fields: [
      { path: "percent_left", label: "Percent left", unit: "%" },
      { path: "percent_right", label: "Percent right", unit: "%" },
      { path: "percent_top", label: "Percent top", unit: "%" },
      { path: "percent_bottom", label: "Percent bottom", unit: "%" },
      { path: "color", label: "Color", options: [0, 1, 2, 3, 4] },
    ],
  },
  {
    // vignette.c gui_init (four sliders, a "position / form" section, then center, shape,
    // automatic ratio, ratio and dithering); gui_changed/gui_update grey out the
    // ratio slider while autoratio is on (insensitive, not hidden). On-photo handles
    // are wired via VignetteOverlay when the card is open and enabled.
    // omitted: unbound (no widget)
    op: "vignette", group: "effects", title: "Vignetting",
    fields: [
      { path: "scale", label: "Fall-off start", unit: "%" },
      { path: "falloff_scale", label: "Fall-off radius", unit: "%" },
      { path: "brightness", label: "Brightness", digits: 3 },
      { path: "saturation", label: "Saturation", digits: 3 },
      { path: "center.x", label: "Horizontal center", section: "Position / form", digits: 3 },
      { path: "center.y", label: "Vertical center", section: "Position / form", digits: 3 },
      { path: "shape", label: "Shape", section: "Position / form" },
      { path: "autoratio", label: "Automatic ratio", section: "Position / form" },
      { path: "whratio", label: "Width/height ratio", section: "Position / form", digits: 3,
        grey: (p) => p.autoratio ? "Set by Automatic ratio" : null },
      { path: "dithering", label: "Dithering", section: "Position / form" },
    ],
  },
  {
    // grain.c gui_init; the slider shows scale * GRAIN_SCALE_FACTOR (213.2) as ISO, 0 digits
    // omitted: channel (the enum has no widget in gui_init, it keeps its default)
    op: "grain", group: "effects", title: "Grain",
    fields: [
      { path: "scale", label: "Coarseness", factor: 213.2, unit: "ISO", digits: 0 },
      { path: "strength", label: "Strength", unit: "%" },
      { path: "midtones_bias", label: "Mid-tones bias", unit: "%" },
    ],
  },
  {
    // bloom.c gui_init
    op: "bloom", group: "effects", title: "Bloom",
    fields: [
      { path: "size", label: "Size", unit: "%" },
      { path: "threshold", label: "Threshold", unit: "%" },
      { path: "strength", label: "Strength", unit: "%" },
    ],
  },
  {
    // soften.c gui_init
    op: "soften", group: "effects", title: "Soften",
    fields: [
      { path: "size", label: "Size", unit: "%" },
      { path: "saturation", label: "Saturation", unit: "%" },
      { path: "brightness", label: "Brightness", unit: "EV" },
      { path: "amount", label: "Mix", unit: "%" },
    ],
  },
  {
    // blurs.c gui_init and gui_changed (the type combobox picks which sliders show; the
    // kernel preview drawing area above the sliders is not a param and is omitted)
    // radius has a soft max of 64 because run time grows with its square (gui_init comment)
    // rotation and angle display radians as degrees (RAD_2_DEG; angle is negated)
    op: "blurs", group: "effects", title: "Blurs",
    fields: [
      { path: "radius", label: "Blur radius", soft: [4, 64], unit: "px" },
      { path: "type", label: "Blur type" },
      { path: "blades", label: "Diaphragm blades", showIf: (p) => p.type === 0 },
      { path: "concavity", label: "Concavity", showIf: (p) => p.type === 0 },
      { path: "linearity", label: "Linearity", showIf: (p) => p.type === 0 },
      { path: "rotation", label: "Rotation", factor: 180 / Math.PI, unit: "°", showIf: (p) => p.type === 0 },
      { path: "angle", label: "Direction", factor: -180 / Math.PI, unit: "°", showIf: (p) => p.type === 1 },
      { path: "curvature", label: "Curvature", showIf: (p) => p.type === 1 },
      { path: "offset", label: "Offset", showIf: (p) => p.type === 1 },
    ],
  },
  {
    // lowlight.c gui_init: a six-node transition curve graph (LowlightCurve
    // over transition_x[6] and transition_y[6]), then the blueness slider
    op: "lowlight", group: "effects", title: "Lowlight vision",
    fields: [
      { path: "blueness", label: "Blue shift", unit: "%" },
    ],
  },
  {
    // graduatednd.c gui_init: density, hardness, rotation, hue (with picker),
    // saturation, plus on-photo line placement (offset has no slider widget).
    op: "graduatednd", group: "effects", title: "Graduated density",
    fields: [
      { path: "density", label: "Density", unit: "EV" },
      { path: "hardness", label: "Hardness", unit: "%" },
      { path: "rotation", label: "Rotation", factor: -1, unit: "°" },
      { path: "hue", label: "Hue", factor: 360, unit: "°",
        track: "linear-gradient(to right, #ff0000 0%, #ffff00 16.6%, #00ff00 32.2%, #00ffff 49.8%, #0000ff 66.4%, #ff00ff 83%, #ff0000 100%)" },
      { path: "saturation", label: "Saturation", unit: "%",
        track: (p) => `linear-gradient(to right, rgb(51,51,51) 0%, hsl(${Math.round((p.hue ?? 0) * 360)}, 100%, 50%) 100%)` },
    ],
  },
  {
    // censorize.c gui_init: four plain sliders, no units or digits set
    op: "censorize", group: "effects", title: "Censorize",
    fields: [
      { path: "radius_1", label: "Input blur radius" },
      { path: "pixelate", label: "Pixelization radius" },
      { path: "radius_2", label: "Output blur radius" },
      { path: "noise", label: "Noise level" },
    ],
  },
  {
    // borders.c gui_init and gui_changed
    // the aspect, horizontal position and vertical position comboboxes are presets (not
    // params): picking one writes aspect / pos_h / pos_v and moves the slider below it
    // (_aspect_changed, _position_h_changed, _position_v_changed); gui_changed moves the
    // combobox back to the matching preset, or to "custom...", when the slider is edited;
    // the aspect_text, pos_h_text and pos_v_text char arrays have no widget of their own;
    // the frame line widgets are greyed out (not hidden) unless size > 0 and 0 < pos_h < 1
    // and 0 < pos_v < 1 (frameReason), so there is no showIf
    // the color buttons are rgb fields with photo color pickers beside each.
    // omitted: max_border_size (no widget)
    op: "borders", group: "effects", title: "Framing",
    fields: [
      { path: "basis", label: "Basis" },
      { path: "size", label: "Border size", unit: "%", digits: 4 },
      { path: "aspect", label: "Aspect ratio" },
      { path: "aspect_orient", label: "Orientation" },
      { path: "pos_h", label: "Horizontal offset" },
      { path: "pos_v", label: "Vertical offset" },
      { path: "frame_size", label: "Frame line size", unit: "%", digits: 4, grey: frameReason },
      { path: "frame_offset", label: "Frame line offset", unit: "%", digits: 4, grey: frameReason },
      { path: "color", label: "Border color", rgb: true },
      { path: "frame_color", label: "Frame line color", rgb: true, grey: frameReason },
    ],
  },
  {
    // watermark.c gui_init and gui_changed: a marker/text/font/color grid, then opacity, a
    // "placement" section (rotate, scale, scale on, 3x3 alignment grid, offsets); the two
    // advanced scale combos only show for scale_base "advanced options" (gui_changed)
    // rotate displays negated (factor -1); scale has a soft max of 100
    // the color button is an rgb field with a photo color picker beside it
    // the marker menu and its refresh button are the engine's field `wm_marker` over
    // filename (files.c)
    // the alignment grid (ModuleAlign) sits after the scale combos, before the offsets
    // omitted: text (entry) and font (font button)
    op: "watermark", group: "effects", title: "Watermark",
    fields: [
      { path: "wm_marker", label: "Marker", file: "marker" },
      { path: "color", label: "Color", rgb: true },
      { path: "opacity", label: "Opacity", unit: "%" },
      { path: "rotate", label: "Rotation", section: "Placement", factor: -1, unit: "°" },
      { path: "scale", label: "Scale", section: "Placement", soft: [1, 100], unit: "%" },
      { path: "scale_base", label: "Scale on", section: "Placement" },
      { path: "scale_img", label: "Scale marker to", section: "Placement", showIf: (p) => p.scale_base === 4 },
      { path: "scale_svg", label: "Scale marker reference", section: "Placement", showIf: (p) => p.scale_base === 4 },
      { path: "alignment", label: "Alignment", section: "Placement", align: true },
      { path: "xoffset", label: "X offset", section: "Placement", digits: 3 },
      { path: "yoffset", label: "Y offset", section: "Placement", digits: 3 },
    ],
  },
  {
    // overlay.c gui_init and gui_changed: a source-photo drop area, then opacity, a
    // "placement" section (rotate, scale, scale on, 3x3 alignment grid, offsets); the two
    // advanced scale combos only show for scale_base "advanced options" (gui_changed)
    // rotate displays negated (factor -1); scale has a soft max of 100
    // the photo is darktable's drop area: a thumbnail of the chosen photo that takes a
    // thumbnail dragged from the lighttable. Immage has no lighttable beside the editor, so
    // the card shows the thumbnail and name with Choose photo (a picker of the folder's
    // photos) and Clear buttons (ModulePhoto); the engine's write of `imgid` is the drop
    // (files.c: refuses a photo that composites this one, records it, stores its path in
    // filename). Left out: dragging, the drop highlight and the tooltip for a photo missing
    // from the library (the card names it "Photo N"); the alignment grid is ModuleAlign
    // omitted: filename (the engine sets it with imgid) and compositing (no widget)
    op: "overlay", group: "effects", title: "Composite",
    fields: [
      { path: "imgid", label: "Photo", photo: true },
      { path: "opacity", label: "Opacity", unit: "%" },
      { path: "rotate", label: "Rotation", section: "Placement", factor: -1, unit: "°" },
      { path: "scale", label: "Scale", section: "Placement", soft: [1, 100], unit: "%" },
      { path: "scale_base", label: "Scale on", section: "Placement" },
      { path: "scale_img", label: "Scale marker to", section: "Placement", showIf: (p) => p.scale_base === 4 },
      { path: "scale_svg", label: "Scale marker reference", section: "Placement", showIf: (p) => p.scale_base === 4 },
      { path: "alignment", label: "Alignment", section: "Placement", align: true },
      { path: "xoffset", label: "X offset", section: "Placement", digits: 3 },
      { path: "yoffset", label: "Y offset", section: "Placement", digits: 3 },
    ],
  },
  {
    // liquify.c gui_init: interactive on-canvas points, lines, and curves
    // without introspected scalar params (`liquify_get`/`liquify_set`).
    // Placed in Effects alongside darktable's IOP_GROUP_EFFECTS.
    op: "liquify", group: "effects", title: "Liquify", fields: [], liquify: true,
  },
  {
    // dither.c gui_init and gui_changed: damping is added first, then the method combobox;
    // damping is only visible for the random method (value 0)
    // omitted: palette, random.radius, random.range[4] (their widgets are under #if 0)
    op: "dither", group: "effects", title: "Dither or posterize",
    fields: [
      { path: "random.damping", label: "Damping", unit: "dB", digits: 3, showIf: (p) => p.dither_type === 0 },
      { path: "dither_type", label: "Method" },
    ],
  },
  {
    // rawprepare.c gui_init: four black levels (labels from
    // dt_bauhaus_widget_set_label), the white point, flat field correction
    // image-dependent, not on the card: a monochrome sensor shows only black
    // level 0 and an sRaw hides black level 3 (gui_update); flat field shows
    // only when the photo has gain maps; a non-raw photo shows a note instead
    // left out: the crop margins, which gui_init adds only with the preference
    // plugins/darkroom/rawprepare/allow_editing_crop (off by default)
    op: "rawprepare", group: "technical", title: "Raw black/white point",
    fields: [
      { path: "raw_black_level_separate[0]", label: "Black level 0", soft: [0, 16384] },
      { path: "raw_black_level_separate[1]", label: "Black level 1", soft: [0, 16384] },
      { path: "raw_black_level_separate[2]", label: "Black level 2", soft: [0, 16384] },
      { path: "raw_black_level_separate[3]", label: "Black level 3", soft: [0, 16384] },
      { path: "raw_white_point", label: "White point", soft: [0, 16384] },
      { path: "flat_field", label: "Flat field correction" },
    ],
  },
  {
    // colorreconstruction.c gui_init and gui_changed/gui_update (hue is shown
    // only for the hue precedence); labels are the schema descriptions where
    // set (spatial extent, range extent), else the param name
    // image-dependent (not modeled): for monochrome images the card shows only
    // "not applicable" and hides the enable button
    // hue is drawn as a rainbow slider shown in degrees (factor 360)
    op: "colorreconstruct", group: "technical", title: "Color reconstruction",
    fields: [
      { path: "threshold", label: "Threshold" },
      { path: "spatial", label: "Spatial extent" },
      { path: "range", label: "Range extent" },
      { path: "precedence", label: "Precedence" },
      { path: "hue", label: "Hue", factor: 360, unit: "°", showIf: (p) => p.precedence === 2 },
    ],
  },
  {
    // colorin.c gui_init: the input profile and working profile comboboxes
    // (both built by hand from the profile lists, no params-bound widget), then
    // gamut clipping via dt_bauhaus_combobox_from_params("normalize")
    // input_profile and working_profile are Immage's virtual fields standing for
    // type plus filename and type_work plus filename_work (not in the schema)
    // omitted: type, filename, type_work, filename_work (replaced by the two
    // virtual fields above); intent and blue_mapping are not widgets in
    // gui_init (intent has no widget in colorin, blue_mapping is only applied
    // in processing), so they are not shown
    // image-dependent (not modeled): the input profile list holds the profiles
    // of this image (embedded, matrices, DNG look, ...) plus the built-in and
    // file profiles
    op: "colorin", group: "technical", title: "Input color profile",
    fields: [
      { path: "input_profile", label: "Input profile", profiles: "input" },
      { path: "working_profile", label: "Working profile", profiles: "working" },
      { path: "normalize", label: "Gamut clipping" },
    ],
  },
  {
    // colorout.c gui_init: the export profile combobox, filled from the
    // profiles colorspaces.c gives an out_pos (dt_colorspaces_init), with
    // their names; linear XYZ and Lab only with the preference
    // allow_lab_output, so not here
    // left out: profiles from files (type DT_COLORSPACE_FILE plus filename);
    // output intent, which gui_init hides unless the preference
    // plugins/lighttable/export/force_lcms2 is on
    op: "colorout", group: "technical", title: "Output color profile",
    fields: [
      { path: "type", label: "Export profile", choices: [
        ["sRGB (web-safe)", 1], ["Adobe RGB (compatible)", 2], ["Linear Rec709 RGB", 3], ["Rec709 RGB", 20],
        ["Linear Rec2020 RGB", 4], ["PQ Rec2020 RGB", 22], ["HLG Rec2020 RGB", 23], ["PQ P3 RGB", 24],
        ["HLG P3 RGB", 25], ["Display P3 RGB", 26], ["Linear ProPhoto RGB", 21], ["BRG (for testing)", 15]] },
    ],
  },
  {
    // profile_gamma.c gui_init, gui_changed: the mode combobox over a stack,
    // "gamma" (linear, gamma) or "log" (grey point, black relative exposure,
    // dynamic range, then the optimize automatically section)
    // the stack page is chosen by mode (gui_changed)
    // ModuleCard shows area pickers for the three logarithmic levels.
    // Changing security_factor rescales both ranges in gui_changed.
    // the label of security_factor and the three log sliders come from the
    // schema descriptions (middle gray luma, black relative exposure, dynamic
    // range, safety factor); linear and gamma have empty descriptions
    // derive: gui_changed scales both ranges by a safety factor edit
    op: "profile_gamma", group: "technical", title: "Unbreak input profile",
    fields: [
      { path: "mode", label: "Mode" },
      { path: "linear", label: "Linear", digits: 4, showIf: (p) => p.mode === 1 },
      { path: "gamma", label: "Gamma", digits: 4, showIf: (p) => p.mode === 1 },
      { path: "grey_point", label: "Middle gray luma", unit: "%", showIf: (p) => p.mode === 0 },
      { path: "shadows_range", label: "Black relative exposure", soft: [-16, 0], unit: "EV", showIf: (p) => p.mode === 0 },
      { path: "dynamic_range", label: "Dynamic range", soft: [0.5, 16], unit: "EV", showIf: (p) => p.mode === 0 },
      { path: "security_factor", label: "Safety factor", section: "Optimize automatically", unit: "%", showIf: (p) => p.mode === 0 },
    ],
    derive: (p, _size, before): Record<string, number> => {
      if (p.security_factor === before.security_factor) return {};
      const ratio = (p.security_factor - before.security_factor) / (before.security_factor + 100);
      const lo = p.shadows_range * (1 + ratio), hi = (p.dynamic_range + p.shadows_range) * (1 + ratio);
      return { dynamic_range: hi - lo, shadows_range: lo };
    },
  },
  {
    // rasterfile.c gui_init: mode combobox, import file button, status label
    // for the .dtdata sidecar entry or legacy folder file, and clear action
    // (ModuleRasterFile)
    op: "rasterfile", group: "technical", title: "External raster masks",
    fields: [{ path: "mode", label: "Mode" }],
    raster: true,
  },
];

export const layoutFor = (op: string, group: string) => LAYOUTS.find((l) => l.op === op && l.group === group);

// whether a group's card for `op` shows instance `i`: a named card only its
// instance, the others every instance no named card claims
export function shows(l: ModuleLayout, i: { op: string; name: string; hand_edited: boolean }) {
  const named = (n: string) => i.hand_edited && i.name === n;
  return l.instance ? named(l.instance.name) : !LAYOUTS.some((o) => o.op === i.op && o.instance && named(o.instance.name));
}

// a group's cards sit in LAYOUTS order (Simple's sections), not pipe order
export const layoutRank = (op: string, group: string) => LAYOUTS.findIndex((l) => l.op === op && l.group === group);
export const groupLayouts = (group: string) => LAYOUTS.filter((l) => l.group === group);

// the schema field a layout path reads: "red[2]" is an element of array "red"
export const fieldPath = (path: string) => path.replace(/\[\d+\]$/, "");
