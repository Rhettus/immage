// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Lightroom-style panels, in Lightroom's order, and how their controls map
// onto darktable modules. this file, not darktable, decides names, order and
// visibility.
//
// a ModuleMap translates between control values and one module's params,
// both ways. several maps may share a module (color balance rgb serves Basic
// and Color Grading); their params are merged into one edit. a control
// resets to `neutral` when it has one, else to what its module's own
// defaults for this image read back as, so Temp resets to "as shot"

import type { LucideIcon } from "lucide-react";
import type { ModuleEdit } from "./bindings";
import { Contrast, Sun } from "lucide-react";
import { localIlluminant, readLocalIlluminant, readWB, writeWB, ILLUMINANT_CUSTOM, TEMP_MAX, TEMP_MIN, NEGATIVE_WB_RANGE } from "./wb";
import { channelPointsFromLinear, channelPointsToLinear, fromParams as readCurve, isIdentity, MAX_NODES,
         nodeFields, paramsToPoints, pointsToParams, toParams as writeCurve, type Parametric,
         type Point } from "./tonecurve";
import { autoCrop } from "./transform";
import { BALLS, colorbalanceOn, colorbalanceParams, colorequalOn, colorequalParams, curveOn, hasRecord,
         MOOD_C985, MOOD_IDS, MOOD_L22, MOOD_L50, MOOD_MASK, MOOD_OWN, MOOD_SUBJECT, hueId, moodNeutral, muteOn,
         muteParams, RANGE, readRecord, harmonyParams, harmonyOn, HARM_HUE, rgbcurveFields, rgbcurveParams, subjectEv, surroundEv } from "./moodModel";
import { clampStrength, lookAdds, lookXFromClarity, lookYFromExposure, STRENGTH_MAX, STRENGTH_MIN } from "./lookPadModel";
import { CZ_CATMULL_ROM, CZ_HUE, CZ_MAX_NODES, czDefaultPoints, czMinNodes, type CzPage } from "./colorzones";
import { fromNodes, toNodes } from "./colorequal";
import { cbHueTrack, displayHue } from "./colorgrading";
import { FILM_BW, FILM_COLOR, NEG_RANGES } from "./negadoctor";
import { DIFFUSION_FILTERS, filmPackValues, SF_FIELDS, SF_PACK_FIELDS, sfId } from "./spektrafilm";
import { PLACE_BOOST, PLACE_FIELDS, PLACE_FIRST, PLACE_MAX, PLACEMENT_OP, ROMAN, ZONE_GRAY,
         placeIds } from "./zones";

export type Values = Record<string, number>;
export type Params = Record<string, number>;

// what geometry mappings need to know about the open image. ashift works on
// the sensor frame before flip; orientation is darktable's
// dt_image_orientation_t bits (flip y 1, flip x 2, swap xy 4); camera is
// the one the camera recorded, which flip's -1 stands for
// sensor: the engine's "bayer", "xtrans", "bayer4" or "mono" for a raw
export type ImageContext = { sensorWidth: number; sensorHeight: number; orientation: number; camera: number;
                             sensor?: string | null };

const swapsAxes = (ctx: ImageContext) => (ctx.orientation & 4) !== 0;
// an odd number of reflections mirrors the image, which reverses a rotation
export const mirrored = (ctx: ImageContext) =>
  ((ctx.orientation & 1) + ((ctx.orientation >> 1) & 1) + ((ctx.orientation >> 2) & 1)) % 2 === 1;
export const displayed = (ctx: ImageContext) => swapsAxes(ctx)
  ? { w: ctx.sensorHeight, h: ctx.sensorWidth } : { w: ctx.sensorWidth, h: ctx.sensorHeight };

export type Control = {
  id: string;
  label: string;
  kind?: "slider" | "toggle" | "choice";
  // a choice's options, shown as a segmented control: [label, value]
  options?: [string, number][];
  // in place of `options`, the open photo's own (Demosaic's, by its sensor)
  optionsFor?: (ctx: ImageContext, value: number) => [string, number][];
  // a choice's options as their buttons show them, when shorter
  optionLabels?: Record<number, string>;
  optionIcons?: Record<number, LucideIcon>;
  // the control sits beside its label on one row (Treatment)
  inline?: boolean;
  wide?: boolean;     // the track under the label even when the label is short, like its neighbors
  // a choice too long for a segmented row, as a drop-down
  menu?: boolean;
  // the drop-down's options under headings, in place of `options`
  optionGroups?: [string, [string, number][]][];
  // a last menu entry that opens the loader of darktable's AgX presets (value LOAD_PRESET)
  loadPreset?: boolean;
  // needs the raw's detail mask (darktable makes it in demosaic)
  rawOnly?: boolean;
  // what ⌥-dragging it shows, as Lightroom's sharpening sliders do: the
  // module's mask, or the photo in grayscale
  optionPreview?: "mask" | "gray";
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  // typing a value: the shown number is value * factor + offset, and it may
  // go past the track to the hard limits. absent, the track's own numbers
  typed?: { factor?: number; offset?: number; min?: number; max?: number };
  neutral?: number;
  note?: string;     // tooltip, e.g. a known limitation
  // CSS background for the slider track, showing what moving the slider
  // does; a function when it follows other sliders (Color Grading's hue)
  track?: string | ((v: Values) => string);
  // a non-linear track: the input works in positions, the value is derived
  slider?: { min: number; max: number; step: number; toPos: (v: number) => number;
             fromPos: (p: number) => number };
  // a control other than a slider read back past min and max rather than
  // clamped, as every slider is (session.ts, snap)
  readsPast?: boolean;
  // set by a tool, not by the user (Mood's measurements of the photo):
  // never listed as a slider, to assistants or to keyboard adjust
  internal?: boolean;
};

// the text the value editor opens with, in the units the readout shows
export const editorText = (c: Control, value: number): string =>
  String(+(value * (c.typed?.factor ?? 1) + (c.typed?.offset ?? 0)).toFixed(4));

// the parsing the number fields share: a decimal comma counts as a point
export const decimalPoint = (text: string): string => text.replace(",", ".");
// the number in the value editor's text, whatever unit or sign stands beside it
export const typedNumber = (text: string): number => parseFloat(decimalPoint(text).replace(/[^0-9.+-]/g, ""));

// what leaving the value editor sets, with `opened` the text it opened with; null for nothing.
// text left alone sets nothing: the value can be finer than its text, or past the slider's range
export function editedValue(c: Control, opened: string, text: string): number | null {
  const typed = typedNumber(text);
  return text !== opened && Number.isFinite(typed) ? typedValue(c, typed) : null;
}

// the value a typed number sets: back from shown units, on the step, and
// within the hard limits when the control has them
export function typedValue(c: Control, shown: number): number {
  const v = (shown - (c.typed?.offset ?? 0)) / (c.typed?.factor ?? 1);
  return Math.min(c.typed?.max ?? c.max, Math.max(c.typed?.min ?? c.min, Math.round(v / c.step) * c.step));
}

export type ModuleMap = {
  op: string;
  controls: string[];
  fields: string[];
  // darktable keeps this module on for every image (exposure, the tone
  // mapper, color calibration); any other is on only while a control is moved
  keepOn: boolean;
  // `v`, when the session reads a photo, holds the values read so far from
  // the maps ahead of this one
  read: (p: Params, defaults: Params, ctx: ImageContext, v?: Values) => Values;
  write: (v: Values, defaults: Params, ctx: ImageContext) => Params;
  // a switch control (a conversion's flag) that turns this module on or
  // off: the module is written again when it changes
  gate?: string;
  // overrides "on while moved", for a switch such as Enable Profile Corrections
  enabled?: (v: Values) => boolean;
  // one of a tool's modules (MODULE_CHOICES): on only while the photo's
  // choice control holds this value. an unchosen map is written with its
  // controls at neutral, so it adds nothing to a module other maps share
  choice?: { control: string; value: number };
  // overrides `choice` for when the map is on, as color balance rgb's
  // Saturation is for a photo on sigmoid, which has none of its own
  active?: (v: Values) => boolean;
  // the module is moved to run after this one, if it runs earlier
  after?: string;
  // or before this one, if it runs later
  before?: string;
  // reads the orientation. a "sensor" module runs ahead of flip, so a turn
  // keeps its params and reads them again; a "shown" one runs after it, so
  // a turn writes its values again for the new frame
  frame?: "sensor" | "shown";
  // a local map whose masks share instances (localMerge.ts) rather than
  // each running the module on an instance of its own
  merge?: boolean;
  // the controls of a merged map that a mask's strength cannot scale (a
  // hue, a pivot): masks share an instance only when these are equal
  fixed?: string[];
  // runs on a mask's area (Mood's light on its subject): the mask by name,
  // inverted for its surroundings, with this instance's own refinement.
  // null leaves the instance on the whole photo
  mask?: (v: Values) => { name: string; invert: boolean; refine?: { feather: number; blur: number } } | null;
  // read while the module is off too: it holds settings that are not
  // rendered (Mood's record, kept by the engine's _holds_named_instance)
  readOff?: boolean;
};

export type ControlPreset = { label: string; values: Values; swatch?: string };
// a section's presets show under its heading, as a panel's do above them
export type Section = {
  title: string; controls: Control[]; presets?: ControlPreset[];
  // sections sharing a group fold together under its name, each in its
  // own box headed by `subtitle` (or its title)
  group?: string; subtitle?: string; tag?: string;
};
export type Panel = {
  id: string;
  title: string;
  sections: Section[];
  tabs?: boolean;          // sections are shown one at a time
  hidden?: boolean;        // edited by a tool rather than listed (crop)
  // shown only for these values (the B&W Mix stands in for HSL in black and
  // white); Advanced shows every group whatever the photo's values
  showIf?: (v: Values) => boolean;
  // the group's title in Advanced, where it holds modules rather than one mix
  advancedTitle?: string;
  // buttons that set several controls at once, such as the B&W filters
  // a preset with a swatch shows as a colored circle, its label as a tooltip
  presets?: ControlPreset[];
  // a drawing above the controls, or for color grading, wheels that can
  // stand in for its sliders
  graph?: "tonecurve" | "colorwheels" | "zones";
};

const signed = (digits: number, unit = "") => (v: number) =>
  `${v > 0 && Math.abs(v) >= 0.5 * 10 ** -digits ? "+" : ""}${v.toFixed(digits)}${unit}`;
const plain = (digits: number, unit = "") => (v: number) => `${v.toFixed(digits)}${unit}`;

// a Lightroom ±100 slider: 0 is no change, whatever the module's own
// defaults. shadows and highlights defaults to shadows +50 and highlights
// -50, which as the neutral showed every untouched image at -50/+50
const lr = (id: string, label: string, extra: Partial<Control> = {}): Control => ({
  id, label, min: -100, max: 100, step: 1, neutral: 0, format: signed(0), ...extra,
});
const toggle = (id: string, label: string, neutral: number): Control => ({
  id, label, kind: "toggle", min: 0, max: 1, step: 1, neutral, format: (v) => (v ? "on" : "off"),
});

// control value v is `base + v * scale` in the field; base is the image's
// default for that field, or a fixed number
type Linear = { id: string; field: string; scale: number; base: "default" | number };

const linear = (op: string, keepOn: boolean, items: Linear[]): ModuleMap => {
  const base = (i: Linear, d: Params) => (i.base === "default" ? d[i.field] : i.base);
  return {
    op, keepOn,
    controls: items.map((i) => i.id),
    fields: items.map((i) => i.field),
    read: (p, d) => Object.fromEntries(items.map((i) => [i.id, (p[i.field] - base(i, d)) / i.scale])),
    write: (v, d) => Object.fromEntries(items.map((i) => [i.field, base(i, d) + v[i.id] * i.scale])),
  };
};

// Blacks is exposure's black level, subtracted in linear light where
// shadows sit around 0.01, so linear, nearly all of its effect was in the
// first few units. squared, ±100 is still darktable's soft range of ±0.1
// (exposure.c), and 10 is 0.001
export const BLACKS_POWER = 2;
const BLACKS_SCALE = -0.001;
const bend = (v: number, power: number) => 100 * Math.sign(v) * (Math.abs(v) / 100) ** power;

// exposure.c subtracts the black level before the exposure's gain
// ((in - black) / (white - black)), so at +3 EV every Blacks step was 8x
// larger. it is divided by the gain of the Exposure control, so Blacks does
// the same at any exposure
const exposureMap = (keepOn: boolean, exposure: string, blacks: string, base: (d: Params) => Params) => ({
  op: "exposure", keepOn,
  controls: [exposure, blacks],
  fields: ["exposure", "black"],
  read: (p, d) => {
    const b = base(d), ev = p.exposure - b.exposure;
    return { [exposure]: ev, [blacks]: bend(((p.black - b.black) * 2 ** ev) / BLACKS_SCALE, 1 / BLACKS_POWER) };
  },
  write: (v, d) => {
    const b = base(d);
    return { exposure: b.exposure + v[exposure],
             black: b.black + bend(v[blacks], BLACKS_POWER) * BLACKS_SCALE * 2 ** -v[exposure] };
  },
}) satisfies ModuleMap;

// a Blacks value from before the bend, set with Exposure at ev, as the same
// black level
export const blacksFromLinear = (v: number, ev = 0) => bend(v * 2 ** ev, 1 / BLACKS_POWER);

// the engine's name for a module's details threshold (blend params)
export const BLEND_DETAILS = "blend.details";
// how much of a module's result is mixed in, 0-100 (session.c)
const BLEND_OPACITY = "blend.opacity";

// denoiseprofile's band curves (denoiseprofile.c): channels Y0 and U0V0
// of y[channel][band], over its 7 bands
const NR_Y0 = 4, NR_U0V0 = 5;
const NR_BANDS = [0, 1, 2, 3, 4, 5, 6];
const nrForce = (v: number) => 0.5 * Math.sqrt(Math.max(0, v) / 50);
const nrRead = (p: Params, ch: number) => {
  const ys = NR_BANDS.map((k) => p[`y[${ch}][${k}]`]).filter(Number.isFinite);
  const y = ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0.5;
  return Math.round(50 * p.strength * (y / 0.5) ** 2);
};

// ---------------------------------------------------------------- Basic

// Temp moves evenly in mireds, as perceived warmth does, not in kelvin
const MIRED_MIN = 1e6 / TEMP_MAX;
const MIRED_MAX = 1e6 / TEMP_MIN;
const tempControl: Control = {
  id: "temp", label: "Temp", min: TEMP_MIN, max: TEMP_MAX, step: 1,
  format: (v) => `${Math.round(v / 10) * 10}`,
  track: "linear-gradient(90deg, #4f7fd6, #e8e3d0, #e0a640)",
  slider: {
    min: 0, max: 1000, step: 1,
    toPos: (k) => (1000 * (MIRED_MAX - 1e6 / k)) / (MIRED_MAX - MIRED_MIN),
    fromPos: (p) => 1e6 / (MIRED_MAX - (p / 1000) * (MIRED_MAX - MIRED_MIN)),
  },
};

// Whites: the tone mapper's display white target, in stops, so that +100
// brightens the top end by 0.6 EV and -100 dims it by as much
const WHITES_STOPS = 0.6;
// and on AgX, color balance rgb's highlights brilliance, which a mask's
// Whites (and non-RAW Whites without a tone mapper) moves twice as far: the
// shoulder alone reshapes the top end but leaves where AgX clips, and more
// dims the midtones at -100
const WHITES_BRILLIANCE = 0.002;
const LOCAL_WHITES_BRILLIANCE = 0.004;
// Highlight Brilliance: the share of that brilliance Whites adds, in percent
const WHITES_BRILLIANCE_MAX = 200;

// Contrast on the tone mapper: AgX's contrast, or sigmoid's, ±100 doubling
// or halving it from the photo's default
const AGX_CONTRAST_STOPS = 1;
const SIGMOID_CONTRAST_STOPS = 0.5;
// Blacks on AgX: its lift, which the AgX workflow moves the darkest tones
// with. its toe power barely reaches them with the range Auto sets
const AGX_LIFT = 0.2;
// on sigmoid: its display black target, 0.0152% by default; +100 lifts it
// to about 2%, -100 takes it to 0
const SIGMOID_BLACK_LIFT = 2;
const sigmoidBlackWrite = (v: number, d: number) => (v >= 0 ? d + SIGMOID_BLACK_LIFT * (v / 100) ** 2 : d * (1 + v / 100));
const sigmoidBlackRead = (p: number, d: number) =>
  p >= d ? 100 * Math.sqrt((p - d) / SIGMOID_BLACK_LIFT) : 100 * (p / d - 1);

// Highlights and Shadows on the tone equalizer: its nine nodes, -8 EV to
// 0 EV of its mask (toneequal.c), each moved by a share of the slider's EV
const TONE_NODES = ["noise", "ultra_deep_blacks", "deep_blacks", "blacks", "shadows", "midtones",
                    "highlights", "whites", "speculars"];
const TONE_SHADOWS = [0.5, 0.9, 1, 0.6, 0.15, 0, 0, 0, 0];
const TONE_HIGHLIGHTS = [0, 0, 0, 0, 0, 0.3, 0.8, 1, 0.8];
const TONE_EV = 1.5;   // at a slider's full ±100, where its share is 1
// each slider reads back from a node the other leaves alone
const TONE_SHADOWS_NODE = 2, TONE_HIGHLIGHTS_NODE = 7;
const toneNodes = (shadows: number, highlights: number): Params => Object.fromEntries(TONE_NODES.map((f, k) =>
  [f, ((shadows * TONE_SHADOWS[k] + highlights * TONE_HIGHLIGHTS[k]) * TONE_EV) / 100]));
// null for curves these sliders did not draw, such as one made in darktable
const toneRead = (p: Params) => {
  const shadows = (100 * p[TONE_NODES[TONE_SHADOWS_NODE]]) / TONE_EV;
  const highlights = (100 * p[TONE_NODES[TONE_HIGHLIGHTS_NODE]]) / TONE_EV;
  const fit = toneNodes(shadows, highlights);
  return TONE_NODES.every((f) => Math.abs(p[f] - fit[f]) < 1e-3) ? { shadows, highlights } : null;
};
// the mask's exposure compensation, which the AgX workflow sets before the
// nodes: middle gray on the -4 EV node, toneequal.c's contrast fulcrum,
// so the nodes span 4 EV either side of it, a stop each. the equalizer's
// default estimator, the RGB norm, takes a gray as sqrt 3 times its
// luminance. its contrast compensation stays at 0
const TONE_MASK = { exposure_boost: -4 - Math.log2(0.18 * Math.sqrt(3)), contrast_boost: 0 };

// black and white by color calibration: a second instance, after the color
// equalizer so the B&W Mix still finds the hues it lightens or darkens.
// darktable's "monochrome | luminance-based" preset (channelmixerrgb.c):
// no white balance of its own (the pipeline's D50, XYZ), gray from Y
const D50 = [0.34567, 0.3585];
const BW_FIELDS: Params = {
  illuminant: 0, adaptation: 3, x: D50[0], y: D50[1], gamut: 0, clip: 1,
  ...Object.fromEntries(["red", "green", "blue"].flatMap((ch, i) => [0, 1, 2].map((k) => [`${ch}[${k}]`, i === k ? 1 : 0]))),
  ...Object.fromEntries(["saturation", "lightness"].flatMap((ch) => [0, 1, 2].map((k) => [`${ch}[${k}]`, 0]))),
  "grey[0]": 0, "grey[1]": 1, "grey[2]": 0, normalize_grey: 1,
};
// the color equalizer's own black and white: every band desaturated
const desaturated = (p: Params) => BANDS.every(([b]) => Math.abs(p[`sat_${b}`]) < 1e-6);

// local Defringe on chromatic aberrations: 100 is strength 2, so 25 is its
// default 0.5 (cacorrectrgb.c)
const CA_STRENGTH = 2;

// one of a tool's modules (MODULE_CHOICES) for a map of the main panel's,
// which reads back as that choice
const chosen = (m: ModuleMap, control: string, value: number, extra: Partial<ModuleMap> = {}): ModuleMap => ({
  ...m, ...extra, choice: { control, value }, controls: [...m.controls, control],
  read: (p, d, c, v) => ({ ...m.read(p, d, c, v), [control]: value }),
});

// Texture: darktable's "local contrast | fine" diffusion preset
// (diffuse.c), its four speeds scaled by the slider; negative values run the
// diffusion the other way and smooth instead. the preset's 5 iterations run
// as 3 at 5/3 the speed: the frame cannot be told apart and diffuse costs
// 3/5 (measured with benchmarking/bench.py). edits made with 5 read back the same
const TEXTURE_SPEEDS = { first: 0.0065, second: -0.25, third: -0.25, fourth: -0.2774 };
const TEXTURE_PRESET_ITERATIONS = 5;
const TEXTURE_ITERATIONS = 3;
const TEXTURE_FIXED = {
  iterations: TEXTURE_ITERATIONS, radius_center: 0, radius: 3,
  anisotropy_first: 1, anisotropy_second: 1, anisotropy_third: 1, anisotropy_fourth: 1,
  sharpness: 0, regularization: 2.15, variance_threshold: 0.22, threshold: 0,
};
const textureRead = (p: Params) =>
  (100 * p.second * Math.max(1, p.iterations)) / (TEXTURE_SPEEDS.second * TEXTURE_PRESET_ITERATIONS);
const textureWrite = (texture: number) => ({
  ...TEXTURE_FIXED,
  ...Object.fromEntries(Object.entries(TEXTURE_SPEEDS).map(([k, s]) =>
    [k, (s * texture * TEXTURE_PRESET_ITERATIONS) / (100 * TEXTURE_ITERATIONS)])),
});

// Clarity: local contrast's detail. its shadows and highlights default to
// 50%, which halves contrast past the midtone range
// (locallaplacian.c, curve_scalar), so at ±1 the module switching on
// flattened the photo more than +10 did. they follow the slider from 100%,
// neutral, to that 50% at ±100. an edit made in darktable reads by its
// detail alone
const clarityMap = (id: string): ModuleMap => ({
  op: "bilat", keepOn: false,
  controls: [id],
  fields: ["detail", "sigma_s", "sigma_r"],
  read: (p) => ({ [id]: 100 * p.detail }),
  write: (v) => {
    const slope = 1 - (0.5 * Math.abs(v[id])) / 100;
    return { detail: v[id] / 100, sigma_s: slope, sigma_r: slope };
  },
});

const DETAIL_FIELDS = [
  ["gain_coarse", "Coarse details", -1, 5, 0, 0.01],
  ["gain_medium", "Medium details", -1, 5, 0, 0.01],
  ["gain_fine", "Fine details", -1, 5, 0, 0.01],
  ["detail_level", "Base detail level", 1, 15, 5, 0.01],
  ["halo_control", "Halo control", -10, 10, 0, 0.01],
  ["noise_bias", "Noise bias", 0, 1, 0.001, 0.0001],
  ["gain_shadows", "Shadows", -5, 5, 0, 0.01],
  ["gain_highlights", "Highlights", -5, 5, 0, 0.01],
] as const;
// the control keeps its id, which saved app state and looks refer to, when
// darktable renames the field behind it
const detailParam = (field: string) => (field === "detail_level" ? "base_detail_level" : field);
export const detailControlIds = (prefix: string) => DETAIL_FIELDS.map(([field]) => `${prefix}_${field}`);
const detailControls = (prefix: string, label: string): Control[] =>
  DETAIL_FIELDS.map(([field, name, min, max, neutral, step]) => ({
    id: `${prefix}_${field}`, label: `${label}: ${name}`, min, max, neutral, step,
    format: plain(field === "noise_bias" ? 4 : 2),
  }));

// separate instances let Clarity and Texture choose their modules independently
const detailMap = (prefix: string, texture: boolean): ModuleMap => ({
  op: texture ? "contrastntexture#texture" : "contrastntexture",
  keepOn: false,
  controls: detailControlIds(prefix),
  fields: DETAIL_FIELDS.map(([field]) => detailParam(field)),
  read: (p) => Object.fromEntries(DETAIL_FIELDS.map(([field]) => [`${prefix}_${field}`, p[detailParam(field)]])),
  write: (v) => Object.fromEntries(DETAIL_FIELDS.map(([field, , , , neutral]) =>
    [detailParam(field), v[`${prefix}_${field}`] ?? neutral])),
  enabled: (v) => DETAIL_FIELDS.some(([field]) => field.startsWith("gain_") && (v[`${prefix}_${field}`] ?? 0) !== 0),
});

// Native contrast equalizer: five channels with six spatial-frequency bands.
export const EQ_CHANNELS = ["Luminance", "Chroma", "Edges", "Luminance noise", "Chroma noise"];
export const EQ_IDS = EQ_CHANNELS.flatMap((_, c) => Array.from({ length: 6 }, (_, k) => `ce_${c}_${k}`));
const equalizerControls: Control[] = EQ_IDS.map((id, i) => ({
  id, label: "Contrast equalizer", min: 0, max: 1, step: 0.001,
  neutral: Math.floor(i / 6) < 3 ? 0.5 : 0, format: plain(3),
}));
export const equalizerMap: ModuleMap = {
  op: "atrous", keepOn: false,
  controls: EQ_IDS,
  enabled: (v) => EQ_IDS.some((id, i) => Math.abs((v[id] ?? (i < 18 ? 0.5 : 0)) - (i < 18 ? 0.5 : 0)) > 1e-6),
  fields: EQ_IDS.map((_, i) => `y[${Math.floor(i / 6)}][${i % 6}]`),
  read: (p) => Object.fromEntries(EQ_IDS.map((id, i) => [id, p[`y[${Math.floor(i / 6)}][${i % 6}]`]])),
  write: (v) => Object.fromEntries(EQ_IDS.map((id, i) =>
    [`y[${Math.floor(i / 6)}][${i % 6}]`, v[id] ?? (i < 18 ? 0.5 : 0)])),
};

// Sharpening: darktable's "sharpness | normal" diffusion preset
// (diffuse.c) but for the iterations, radius span and edge sensitivity,
// which the sliders set
const SHARPEN_MAX_ITERATIONS = 5;
const SHARPEN_RADIUS = 3;
const SHARPEN_SENSITIVITY = 2.94;
const SHARPEN_FIXED = {
  radius_center: 0, first: 0.0065, second: -0.25, third: -0.25, fourth: -0.2774,
  anisotropy_first: 1, anisotropy_second: 1, anisotropy_third: 1, anisotropy_fourth: 1,
  sharpness: 0, variance_threshold: 0, threshold: 0,
};
// or darktable's sharpen, an unsharp mask: Amount 0-100 as its amount 0-2,
// so 25 is its default 0.5; Threshold 0-100 as its threshold 0-10
const USM_AMOUNT = 50;
const USM_THRESHOLD = 10;
const USM_RADIUS = 2;

// ---------------------------------------------- Saturation curve (satcurvergb)
// darktable's saturation and brilliance curves, edited on a graph: x is the
// pixel's saturation, y half the factor it gets (satcurvergb.c,
// curve_to_factor), so a curve flat at 0.5 changes nothing. channel 0's
// points are sc_pn and sc_p<k>x/y, channel 1's (brilliance) sb_
export const SAT_CHANNELS = ["Saturation", "Brilliance"] as const;
export type SatChannel = 0 | 1;
const SAT_PREFIXES = ["sc_", "sb_"] as const;
const SAT_FLAT = 0.5;
const satIds = (pre: string) =>
  [`${pre}pn`, ...Array.from({ length: MAX_NODES }, (_, k) => [`${pre}p${k}x`, `${pre}p${k}y`]).flat()];
export const SATCURVE_IDS = SAT_PREFIXES.flatMap(satIds);
export const satPointsOf = (v: Values, ch: SatChannel): Point[] => {
  const pre = SAT_PREFIXES[ch];
  return Array.from({ length: Math.max(2, Math.min(MAX_NODES, v[`${pre}pn`] ?? 2)) },
                    (_, k) => [v[`${pre}p${k}x`] ?? (k ? 1 : 0), v[`${pre}p${k}y`] ?? SAT_FLAT] as Point);
};
export const satPointValues = (points: Point[], ch: SatChannel): Values => {
  const pre = SAT_PREFIXES[ch];
  const out: Values = { [`${pre}pn`]: points.length };
  for (let k = 0; k < MAX_NODES; k++) {
    // unused slots hold the flat curve's end, so they never read as a change
    const [x, y] = points[k] ?? [1, SAT_FLAT];
    out[`${pre}p${k}x`] = x;
    out[`${pre}p${k}y`] = y;
  }
  return out;
};
const SAT_FLAT_POINTS: Point[] = [[0, SAT_FLAT], [1, SAT_FLAT]];
export const SATCURVE_NEUTRAL: Values = { ...satPointValues(SAT_FLAT_POINTS, 0), ...satPointValues(SAT_FLAT_POINTS, 1) };
const satcurveControls: Control[] = SATCURVE_IDS.map((id) => id.endsWith("pn")
  ? { id, label: "Saturation curve", min: 2, max: MAX_NODES, step: 1, neutral: 2, format: plain(0) }
  : { id, label: "Saturation curve", min: 0, max: 1, step: 0.0001, neutral: SATCURVE_NEUTRAL[id], format: plain(4) });
const satField = (ch: number, k: number, a: "x" | "y") => `channel[${ch}].curve[${k}].${a}`;
export const satcurveMap: ModuleMap = {
  op: "satcurvergb", keepOn: false,
  controls: SATCURVE_IDS,
  fields: [0, 1].flatMap((ch) => [`channel[${ch}].curve_num_nodes`,
    ...Array.from({ length: MAX_NODES }, (_, k) => [satField(ch, k, "x"), satField(ch, k, "y")]).flat()]),
  read: (p) => Object.assign({}, ...([0, 1] as const).map((ch) => {
    const n = Math.max(2, Math.min(MAX_NODES, p[`channel[${ch}].curve_num_nodes`] ?? 2));
    return satPointValues(Array.from({ length: n }, (_, k): Point =>
      [p[satField(ch, k, "x")] ?? (k ? 1 : 0), p[satField(ch, k, "y")] ?? SAT_FLAT]), ch);
  })),
  // the slots past the last point are zeroed, as darktable's own params
  // leave them (satcurvergb.c, reset_channel_curve)
  write: (v) => Object.assign({}, ...([0, 1] as const).map((ch) => {
    const points = satPointsOf(v, ch);
    const out: Params = { [`channel[${ch}].curve_num_nodes`]: points.length };
    for (let k = 0; k < MAX_NODES; k++) {
      const [x, y] = points[k] ?? [0, 0];
      out[satField(ch, k, "x")] = x;
      out[satField(ch, k, "y")] = y;
    }
    return out;
  })),
  enabled: (v) => SATCURVE_IDS.some((id) => Math.abs((v[id] ?? SATCURVE_NEUTRAL[id]) - SATCURVE_NEUTRAL[id]) > 1e-6),
};

// satcurvergb.c protect_center_width_to_from_to / protect_from_to_to_center_width
export function satProtectToFromTo(center: number, width: number): { gf_protect_from: number; gf_protect_to: number } {
  const half = Math.max(width, 0) * 0.5;
  const from = Math.min(0.5, Math.max(0, center - half));
  const to = Math.max(from, Math.min(0.5, Math.max(0, center + half)));
  return { gf_protect_from: from, gf_protect_to: to };
}

export function satProtectFromTo(from: number, to: number): { center: number; width: number } {
  return { center: 0.5 * (from + to), width: Math.max(0, to - from) };
}

// ---------------------------------------------------- Color zones (colorzones)
// darktable's three curves (lightness, chroma, hue), each over the "select by"
// axis. the keys are cz<page>n (node count), cz<page>t (interpolation),
// cz<page>p<k>x and y (the wrap is the select-by channel's, on every page); cz_channel and cz_version (splines_version) are read
// only: the graph needs them, and the map never writes them, so a V1 history
// keeps its splines_version as read
const czKey = (ch: number, k: number, a: "x" | "y") => `cz${ch}p${k}${a}`;
const czField = (ch: number, k: number, a: "x" | "y") => `curve[${ch}][${k}].${a}`;
const CZ_PAGE_IDS = [0, 1, 2] as const;
export const czPointsOf = (v: Values, ch: CzPage): Point[] => {
  const flat = czDefaultPoints(v.cz_version ?? 1, (v.cz_channel ?? CZ_HUE) === CZ_HUE);
  const n = Math.max(czMinNodes(v.cz_version ?? 1), Math.min(CZ_MAX_NODES, v[`cz${ch}n`] ?? flat.length));
  return Array.from({ length: n }, (_, k): Point => [v[czKey(ch, k, "x")] ?? flat[k]?.[0] ?? 1, v[czKey(ch, k, "y")] ?? 0.5]);
};
export const czPointValues = (points: Point[], ch: CzPage, type?: number): Values => {
  const out: Values = { [`cz${ch}n`]: points.length };
  if (type !== undefined) out[`cz${ch}t`] = type;
  for (let k = 0; k < CZ_MAX_NODES; k++) {
    const [x, y] = points[k] ?? [0, 0];
    out[czKey(ch, k, "x")] = x;
    out[czKey(ch, k, "y")] = y;
  }
  return out;
};
export const colorzonesMap: ModuleMap = {
  op: "colorzones", keepOn: false,
  controls: [],
  fields: ["channel", "splines_version",
    ...CZ_PAGE_IDS.flatMap((ch) => [`curve_num_nodes[${ch}]`, `curve_type[${ch}]`,
      ...Array.from({ length: CZ_MAX_NODES }, (_, k) => [czField(ch, k, "x"), czField(ch, k, "y")]).flat()])],
  read: (p) => {
    const version = p.splines_version ?? 1;
    const out: Values = { cz_channel: p.channel ?? CZ_HUE, cz_version: version };
    // the select-by channel, not the page, makes the x axis wrap (colorzones.c, p->channel == h)
    const flat = czDefaultPoints(version, out.cz_channel === CZ_HUE);
    for (const ch of CZ_PAGE_IDS) {
      const n = Math.max(czMinNodes(version), Math.min(CZ_MAX_NODES, p[`curve_num_nodes[${ch}]`] ?? flat.length));
      Object.assign(out, czPointValues(Array.from({ length: n }, (_, k): Point =>
        [p[czField(ch, k, "x")] ?? flat[k]?.[0] ?? 1, p[czField(ch, k, "y")] ?? 0.5]), ch,
        p[`curve_type[${ch}]`] ?? CZ_CATMULL_ROM));
    }
    return out;
  },
  // the slots past the last node are zeroed, as darktable's _delete_node leaves them
  write: (v) => Object.assign({}, ...CZ_PAGE_IDS.map((ch) => {
    const points = czPointsOf(v, ch);
    const out: Params = { [`curve_num_nodes[${ch}]`]: points.length, [`curve_type[${ch}]`]: v[`cz${ch}t`] ?? CZ_CATMULL_ROM };
    for (let k = 0; k < CZ_MAX_NODES; k++) {
      const [x, y] = points[k] ?? [0, 0];
      out[czField(ch, k, "x")] = x;
      out[czField(ch, k, "y")] = y;
    }
    return out;
  })),
};

// ------------------------------------------------------- module choices
// a tool darktable can do with more than one module. the photo's choice
// control says which it uses: the module it already has on, or for a tool
// it has not used yet, the one Preferences picks (moduleChoice.ts). each
// option brings its own sliders, and the panels show only the photo's
// Preferences' Default picks each tool's `preferred` module, the one
// darktable's AgX workflow uses (avidandrew.com/agx-workflow.html), except
// that Blacks takes exposure and Clarity and Texture take contrast & texture
export type ModuleOption = {
  value: number; op: string; name: string;
  preferred: boolean;         // what Preferences' Default picks
  controls: string[];         // its own sliders in the main panel
  localControls: string[];    // and in a mask's
};
// `covers`: the controls whose module the choice decides, where its
// options share the same sliders
export type ModuleChoice = { id: string; label: string; control: string; options: ModuleOption[];
                             covers?: string[] };
const MOD_SHARPEN = 0, MOD_DIFFUSE = 1;
const MOD_TONEEQ = 0, MOD_SHADHI = 1;
// the tone mapper (AgX, or sigmoid on a photo started under it), or another module
export const TM_SIGMOID = 0;
export const TM_AGX = 1;
// how a raw's exposure starts, which corrects the camera rather than adjusting
// the photo: Reset and the Before view keep it
export const isExposureStart = (id: string) => id === "exp_comp" || id === "exp_bias";
export const TM_NONE = 2;
export const TONE_MAPPER_OPS = new Set(["agx", "sigmoid", "filmicrgb", "basecurve"]);
export const TONE_MAPPER_ALL_OPS = new Set(["agx", "sigmoid", "filmicrgb", "filmic", "basecurve"]);
const MOD_TM = 0, MOD_CBRGB = 1, MOD_EXPOSURE = 1;
const MOD_SATCURVE = 2;
export const NO_TM_CHOICES: Record<string, number> = {
  mod_contrast: MOD_CBRGB,
  mod_blacks: MOD_EXPOSURE,
  mod_saturation: MOD_CBRGB,
};
// choices for a photo with no tone mapper (non-RAW / LDR or TM_NONE): same
// non-tone-mapper modules as masks (color balance rgb and exposure). made once
// for each choice: a new object would draw its slider again at every render
const nonTmChoices = new WeakMap<ModuleChoice, ModuleChoice>();
export const nonTmModuleChoice = (c: ModuleChoice): ModuleChoice => {
  if (!(c.control in NO_TM_CHOICES)) return c;
  let made = nonTmChoices.get(c);
  if (!made) {
    const fallback = NO_TM_CHOICES[c.control];
    made = {
      ...c,
      options: c.options.filter((o) => o.value !== MOD_TM)
        .map((o) => ({ ...o, preferred: o.value === fallback })),
    };
    nonTmChoices.set(c, made);
  }
  return made;
};
const MOD_BW_CALIBRATION = 0, MOD_BW_EQUALIZER = 1;
const shared = (value: number, op: string, name: string, preferred: boolean): ModuleOption =>
  ({ value, op, name, preferred, controls: [], localControls: [] });
export const MODULE_CHOICES: ModuleChoice[] = [
  {
    id: "contrast", label: "Contrast", control: "mod_contrast", covers: ["contrast", ...EQ_IDS],
    options: [shared(MOD_TM, "agx", "AgX", true), shared(MOD_CBRGB, "colorbalancergb", "color balance rgb", false),
      { ...shared(2, "atrous", "contrast equalizer", false), controls: EQ_IDS }],
  },
  {
    id: "tone_regions", label: "Highlights and Shadows", control: "mod_tone",
    covers: ["highlights", "shadows", "l_highlights", "l_shadows"],
    options: [shared(MOD_TONEEQ, "toneequal", "tone equalizer", true),
              shared(MOD_SHADHI, "shadhi", "shadows and highlights", false)],
  },
  {
    id: "blacks", label: "Blacks", control: "mod_blacks", covers: ["blacks"],
    options: [shared(MOD_TM, "agx", "AgX", false), shared(MOD_EXPOSURE, "exposure", "exposure", true)],
  },
  {
    id: "saturation", label: "Saturation", control: "mod_saturation", covers: ["saturation", ...SATCURVE_IDS],
    options: [shared(MOD_TM, "agx", "AgX", true), shared(MOD_CBRGB, "colorbalancergb", "color balance rgb", false),
      { ...shared(MOD_SATCURVE, "satcurvergb", "saturation curve", false), controls: SATCURVE_IDS }],
  },
  {
    id: "bw", label: "Black & White", control: "mod_bw", covers: ["bw_mode"],
    options: [shared(MOD_BW_CALIBRATION, "channelmixerrgb#bw", "color calibration", true),
              shared(MOD_BW_EQUALIZER, "colorequal", "color equalizer", false)],
  },
  {
    id: "clarity", label: "Clarity", control: "mod_clarity",
    options: [
      { ...shared(0, "bilat", "local contrast", false), controls: ["clarity"], localControls: ["l_clarity"] },
      { ...shared(1, "contrastntexture", "contrast & texture", true),
        controls: detailControlIds("detail_clarity"), localControls: detailControlIds("l_detail_clarity") },
    ],
  },
  {
    id: "texture", label: "Texture", control: "mod_texture",
    options: [
      { ...shared(0, "diffuse", "diffuse or sharpen", false), controls: ["texture"], localControls: ["l_texture"] },
      { ...shared(1, "contrastntexture#texture", "contrast & texture", true),
        controls: detailControlIds("detail_texture"), localControls: detailControlIds("l_detail_texture") },
    ],
  },
  {
    id: "sharpening", label: "Sharpening", control: "mod_sharpening",
    options: [
      { value: MOD_SHARPEN, op: "sharpen", name: "sharpen", preferred: true,
        controls: ["usm_amount", "usm_radius", "usm_threshold"], localControls: ["l_usm"] },
      { value: MOD_DIFFUSE, op: "diffuse#sharpen", name: "diffuse or sharpen", preferred: false,
        controls: ["sharp_amount", "sharp_radius", "sharp_sensitivity"], localControls: ["l_sharpness"] },
    ],
  },
];
// the tools a converted negative runs after negadoctor rather than on a
// module NEG_OFF turns off, as darktable's negative workflow does
export const NEG_CHOICES: Record<string, number> = { mod_contrast: MOD_CBRGB, mod_saturation: MOD_CBRGB,
                                                     mod_tone: MOD_SHADHI };
// which modules the photo runs on, the tone mapper's too: its own, not an
// adjustment, so reset, presets and the Before view leave them be
export const isModuleSetting = (id: string) => id === "tm_mode" || MODULE_CHOICES.some((c) => c.control === id);
export const preferredChoice = (c: ModuleChoice) => (c.options.find((o) => o.preferred) ?? c.options[0]).value;
// the controls whose module a choice decides
export const choiceCovers = (c: ModuleChoice) =>
  c.covers ?? c.options.flatMap((o) => [...o.controls, ...o.localControls]);
// the same, less the curve editors (contrast equalizer, saturation curve)
// that stand in for a slider: what places a choice among the sliders
const EDITOR_IDS = new Set([...EQ_IDS, ...SATCURVE_IDS]);
const sliderCovers = (c: ModuleChoice) => choiceCovers(c).filter((id) => !EDITOR_IDS.has(id));
const optionOf = new Map(MODULE_CHOICES.flatMap((c) => c.options.flatMap((o) =>
  [...o.controls, ...o.localControls].map((id) => [id, { choice: c, option: o }] as const))));
// whether a slider is one of the photo's modules' (or belongs to no choice)
export const choiceShows = (id: string, v: Values) => {
  const at = optionOf.get(id);
  if (id === "contrast" && v.mod_contrast === 2) return false;
  if (id === "saturation" && v.mod_saturation === MOD_SATCURVE) return false;
  return !at || v[at.choice.control] === at.option.value;
};
export const choiceOn = (m: ModuleMap, v: Values) =>
  m.active ? m.active(v) : !m.choice || v[m.choice.control] === m.choice.value;

// ------------------------------------------------------------ slider tracks

const hsl = (h: number, s = 75, l = 50) => `hsl(${((h % 360) + 360) % 360}, ${s}%, ${l}%)`;
// a hue slider's track: the colors the band moves through
const hueRamp = (h: number, span: number) =>
  `linear-gradient(90deg, ${[-1, -0.5, 0, 0.5, 1].map((k) => hsl(h + k * span)).join(", ")})`;
const satRamp = (h: number) => `linear-gradient(90deg, ${hsl(h, 0)}, ${hsl(h, 45)}, ${hsl(h, 90)})`;
const lumRamp = (h: number) => `linear-gradient(90deg, ${hsl(h, 60, 15)}, ${hsl(h, 60, 50)}, ${hsl(h, 60, 85)})`;
const GLOBAL_SAT_TRACK =
  `linear-gradient(90deg, ${hsl(0, 0)}, ${hsl(200, 35)} 50%, ${hsl(140, 70)} 75%, ${hsl(330, 85)})`;

// ----------------------------------------------------- HSL / Color (colorequal)

// Lightroom's eight bands, with the color equalizer's node names in the
// same order and Lightroom's hue for each (HSL). the nodes sit elsewhere:
// each slider sets a mix of them (colorequal.ts)
export const BANDS: [string, string, number][] = [
  ["red", "Red", 0], ["orange", "Orange", 30], ["yellow", "Yellow", 60], ["green", "Green", 120],
  ["cyan", "Aqua", 180], ["blue", "Blue", 240], ["lavender", "Purple", 270], ["magenta", "Magenta", 300],
];
// Lightroom's ±100 as ±30° of hue, and as the node's saturation and
// brightness factors. colorequal.c doubles a saturation factor's distance
// from 1 (SAT_EFFECT), so -100 is 0.5, exactly gray; 0.01 made -50 gray
// already and -100 gray a wide hue range around it. brightness changes by
// 8 × the pixel's saturation × the factor's distance from 1
// (BRIGHT_EFFECT): at 0.0025 -100 takes a saturated red down about 2 EV,
// where 0.005 turned it black
const HSL_HUE_DEG = 0.3;
const HSL_SAT = 0.005;
const HSL_LUM = 0.0025;
// the B&W Mix's ±100 as a brightness factor of 2^±0.5: at 2^±1, -100
// turned a saturated red black, as Luminance did
const BW_SCALE = 200;

const HSL_IDS = BANDS.flatMap(([b]) => [`hsl_hue_${b}`, `hsl_sat_${b}`, `hsl_lum_${b}`]);
// one tab's eight sliders, "hsl" for the main panel's and "l_hsl" for a mask's
export const HSL_TABS = ["Hue", "Saturation", "Luminance"] as const;
export const hslControls = (prefix: string, t: typeof HSL_TABS[number]): Control[] =>
  BANDS.map(([band, label, h]) =>
    lr(`${prefix}_${t === "Hue" ? "hue" : t === "Saturation" ? "sat" : "lum"}_${band}`, label, {
      track: t === "Hue" ? hueRamp(h, 100 * HSL_HUE_DEG) : t === "Saturation" ? satRamp(h) : lumRamp(h),
    }));
const BW_IDS = BANDS.map(([b]) => `bw_${b}`);

// the sliders' effects on one of the color equalizer's per-band fields
// (hue, sat, bright), red to magenta, and back
const nodesOf = (p: Params, field: string, base: number) => fromNodes(BANDS.map(([b]) => p[`${field}_${b}`] - base));
const fieldsOf = (field: string, base: number, effects: number[]): [string, number][] =>
  toNodes(effects).map((x, k) => [`${field}_${BANDS[k][0]}`, base + x]);
// HSL sliders, the main panel's ("hsl") or a mask's ("l_hsl"), as the
// color equalizer's params and back
const writeHSL = (prefix: string, v: Values): Params => Object.fromEntries([
  ...fieldsOf("hue", 0, BANDS.map(([b]) => v[`${prefix}_hue_${b}`] * HSL_HUE_DEG)),
  ...fieldsOf("sat", 1, BANDS.map(([b]) => v[`${prefix}_sat_${b}`] * HSL_SAT)),
  ...fieldsOf("bright", 1, BANDS.map(([b]) => v[`${prefix}_lum_${b}`] * HSL_LUM)),
]);
const readHSL = (prefix: string, p: Params): Values => {
  const hue = nodesOf(p, "hue", 0), sat = nodesOf(p, "sat", 1), lum = nodesOf(p, "bright", 1);
  return Object.fromEntries(BANDS.flatMap(([b], k) => [[`${prefix}_hue_${b}`, hue[k] / HSL_HUE_DEG],
    [`${prefix}_sat_${b}`, sat[k] / HSL_SAT], [`${prefix}_lum_${b}`, lum[k] / HSL_LUM]]));
};

// the classic contrast filters of black and white film, as B&W Mix
// settings: a filter lightens its own color and darkens its complement.
// doubled when BW_SCALE halved the mix's strength
const BW_FILTERS: [string, string, number[]][] = [
  // red, orange, yellow, green, aqua, blue, purple, magenta
  ["None", "linear-gradient(135deg, #eee 50%, #222 50%)", [0, 0, 0, 0, 0, 0, 0, 0]],
  ["Red", "#e5484d", [80, 60, 20, -40, -60, -80, -40, 20]],
  ["Orange", "#f08c2e", [60, 80, 40, -20, -60, -80, -60, 0]],
  ["Yellow", "#f5c518", [20, 40, 60, 20, -20, -60, -40, 0]],
  ["Green", "#46a758", [-60, -20, 20, 80, 20, -20, -20, -40]],
  ["Blue", "#3e7bfa", [-60, -60, -40, -20, 40, 80, 40, 0]],
];

// ------------------------------------------ Color Grading (color balance rgb)

export const RANGES: [string, string][] = [
  ["shadows", "Shadows"], ["midtones", "Midtones"], ["highlights", "Highlights"], ["global", "Global"],
];

const CG_CHROMA = 0.002;   // saturation 100 -> chroma 0.2, already a strong split tone
const CG_LUMA = 0.005;     // luminance ±100 -> ±0.5
// one range's sliders, "cg" for the main panel's and "l_cg" for a mask's
const gradingControls = (prefix: string, r: string): Control[] => [
  { id: `${prefix}_${r}_hue`, label: "Hue", min: 0, max: 359, step: 1, format: plain(0, "°"), track: cbHueTrack() },
  { id: `${prefix}_${r}_sat`, label: "Saturation", min: 0, max: 100, step: 1, format: plain(0),
    track: (v: Values) => `linear-gradient(90deg, ${hsl(displayHue(v[`${prefix}_${r}_hue`] ?? 0), 0)}, ${hsl(displayHue(v[`${prefix}_${r}_hue`] ?? 0), 90)})` },
  lr(`${prefix}_${r}_lum`, "Luminance", { track: "linear-gradient(90deg, #111, #777, #eee)" }),
];
const gradingFields = (prefix: string): Linear[] => RANGES.flatMap(([r]) => [
  { id: `${prefix}_${r}_hue`, field: `${r}_H`, scale: 1, base: 0 },
  { id: `${prefix}_${r}_sat`, field: `${r}_C`, scale: CG_CHROMA, base: 0 },
  { id: `${prefix}_${r}_lum`, field: `${r}_Y`, scale: CG_LUMA, base: 0 },
]);

// the Profile: AgX's own presets, or darktable's "basic colorfulness"
// presets of color balance rgb (colorbalancergb.c, init_presets), on an
// instance of their own so Saturation still starts at 0. saturation_formula
// 0 is JzAzBz, 1 darktable UCS
const PROFILE_FIELDS = ["saturation_formula", "chroma_global", "saturation_global",
                        "saturation_shadows", "saturation_midtones", "saturation_highlights"] as const;
export const PROFILES: { value: number; label: string; params: number[] }[] = [
  { value: 1, label: "Standard", params: [1, 0, 0.2, 0.25, 0, -0.25] },
  { value: 2, label: "Natural Skin", params: [1, 0, 0.2, 0.3, 0, -0.5] },
  { value: 3, label: "Vibrant Colors", params: [1, 0, 0.2, 0.5, 0, -0.25] },
  { value: 4, label: "Legacy", params: [0, 0.2, 0, 0.1, 0.05, -0.05] },
];

// AgX's presets (agx.c, init_presets): its primaries, which set how colors
// move toward white as they brighten, and its look and curve. 0 is the
// scene-referred default, darktable's own defaults for AgX, which adds
// nothing; on a photo on sigmoid it is no profile at all
const AGX_PRIMARY_FIELDS = ["base_primaries", "disable_primaries_adjustments", "completely_reverse_primaries",
  "red_inset", "green_inset", "blue_inset", "red_rotation", "green_rotation", "blue_rotation",
  "master_outset_ratio", "master_unrotation_ratio", "red_outset", "green_outset", "blue_outset",
  "red_unrotation", "green_unrotation", "blue_unrotation"];
// the fields a profile sets that no slider moves, which say which it is
const AGX_LOOK_FIELDS = ["look_brightness", "look_original_hue_mix_ratio", "curve_gamma", "curve_toe_power"];
// and those the sliders move from the profile's value: Contrast, Whites, Saturation
const AGX_SLIDER_FIELDS = ["curve_contrast_around_pivot", "curve_shoulder_power", "look_saturation"];
const AGX_REC2020 = 2, AGX_WORK_PROFILE = 1;
const rad = (deg: number) => (deg * Math.PI) / 180;
const agxPrimaries = (base: number, inset: number[], rotation: number[], outsetRatio: number,
                      unrotationRatio: number, outset: number[]): Params => ({
  base_primaries: base, disable_primaries_adjustments: 0, completely_reverse_primaries: 0,
  red_inset: inset[0], green_inset: inset[1], blue_inset: inset[2],
  red_rotation: rotation[0], green_rotation: rotation[1], blue_rotation: rotation[2],
  master_outset_ratio: outsetRatio, master_unrotation_ratio: unrotationRatio,
  red_outset: outset[0], green_outset: outset[1], blue_outset: outset[2],
  red_unrotation: rotation[0], green_unrotation: rotation[1], blue_unrotation: rotation[2],
});
const BLENDER_PRIMARIES = agxPrimaries(AGX_REC2020, [0.29462451, 0.25861925, 0.14641371],
  [0.03540329, -0.02108586, -0.06305724], 1, 0, [0.290776401758, 0.263155400753, 0.045810721815]);
const UNMODIFIED_PRIMARIES = { ...agxPrimaries(AGX_REC2020, [0, 0, 0], [0, 0, 0], 1, 1, [0, 0, 0]),
                               red_unrotation: 0, green_unrotation: 0, blue_unrotation: 0 };
const SMOOTH_PRIMARIES = agxPrimaries(AGX_WORK_PROFILE, [0.1, 0.1, 0.15], [rad(2), rad(-1), rad(-3)], 0, 1,
  [0.1, 0.1, 0.15]);
const AGX_LOOK: Params = { look_brightness: 1, look_original_hue_mix_ratio: 0.6, curve_gamma: 2.2, curve_toe_power: 1.5,
                           curve_contrast_around_pivot: 3, curve_shoulder_power: 3.3, look_saturation: 1 };
// Blender's contrast of 2.4 at its gamma of 2.4, as agx.c compensates it to
// the curve's gamma of 2.2 (_set_blenderlike_params)
const BLENDER_LOOK = { ...AGX_LOOK, curve_gamma: 2.4, curve_toe_power: 1.5, curve_shoulder_power: 1.5,
                       curve_contrast_around_pivot: 2.4535247 };
export const AGX_PROFILE_DEFAULT = 0;
export const LOAD_PRESET = -1;
export const DELETE_PRESET = -2;
export const AGX_PROFILES: UserProfile[] = [
  { value: AGX_PROFILE_DEFAULT, label: "AgX Default", params: { ...AGX_LOOK, ...BLENDER_PRIMARIES } },
  { value: 11, label: "Unmodified Primaries", params: { ...AGX_LOOK, ...UNMODIFIED_PRIMARIES } },
  { value: 12, label: "Blender", params: { ...BLENDER_LOOK, ...BLENDER_PRIMARIES } },
  // Blender's punchy look: power 1.35 as darktable's brightness, more saturation
  { value: 13, label: "Blender Punchy",
    params: { ...BLENDER_LOOK, ...BLENDER_PRIMARIES, look_brightness: 1 / 1.35 ** 2, look_saturation: 1.4 } },
  { value: 14, label: "Sigmoid-like",
    params: { ...AGX_LOOK, ...BLENDER_PRIMARIES, look_original_hue_mix_ratio: 1, curve_contrast_around_pivot: 3.07,
              curve_toe_power: 1.4, curve_shoulder_power: 3.71 } },
  { value: 15, label: "Sigmoid-like Smooth",
    params: { ...AGX_LOOK, ...SMOOTH_PRIMARIES, look_original_hue_mix_ratio: 0, curve_contrast_around_pivot: 2.98,
              curve_toe_power: 1.61, curve_shoulder_power: 3.02 } },
  { value: 16, label: "Smooth", params: { ...AGX_LOOK, ...SMOOTH_PRIMARIES } },
];
// Match Camera: AgX fitted to the photo's own camera JPEG (the engine's
// match_camera), so its settings are the photo's and not a list's
export const PROFILE_MATCH = 20;
const AGX_PROFILE_FIELDS = [...AGX_PRIMARY_FIELDS, ...AGX_LOOK_FIELDS, ...AGX_SLIDER_FIELDS];
// a slider's field under the photo's profile: AgX's, or the image's
// default for a color balance rgb profile, which leaves AgX at its own
const agxBase = (field: string, v: Values | undefined, d: Params) => profileParams(v)?.[field] ?? d[field];
const profileParams = (v: Values | undefined): Params | undefined => v?.profile === PROFILE_MATCH ? cameraParams(v)
  : AGX_PROFILES.find((pr) => pr.value === v?.profile && pr.value !== AGX_PROFILE_DEFAULT)?.params;

// the Profile menu: AgX's, then color balance rgb's
export const PROFILE_GROUPS: [string, [string, number][]][] = [
  ["AgX", [...AGX_PROFILES.map((p): [string, number] => [p.label, p.value]), ["Match Camera", PROFILE_MATCH]]],
  ["Color Balance RGB", PROFILES.map((p) => [p.label, p.value])],
];
export const PROFILE_OPTIONS: [string, number][] = PROFILE_GROUPS.flatMap(([, o]) => o);
export const NON_RAW_PROFILE_OPTIONS: [string, number][] = [
  ["None", 0], ...PROFILES.map((p): [string, number] => [p.label, p.value]),
];
export const NON_RAW_PROFILE_GROUPS: [string, [string, number][]][] = [
  ["Color Balance RGB", NON_RAW_PROFILE_OPTIONS],
];
export const isColorBalanceProfile = (v: number) => PROFILES.some((p) => p.value === v);
export const isAgxProfile = (v: number) => v !== 0 && !isColorBalanceProfile(v);
export const profileLabel = (v: number, toneMappable = true) => {
  if (!toneMappable) return NON_RAW_PROFILE_OPTIONS.find(([, x]) => x === v)?.[0] ?? "None";
  return PROFILE_OPTIONS.find(([, x]) => x === v)?.[0]
    ?? (AGX_PROFILES.find((p) => p.value === v)?.deleted
      ? `${AGX_PROFILES.find((p) => p.value === v)!.label} (deleted)` : "AgX Default");
};

// AgX presets the user loaded or saved in Advanced mode (agxProfiles.ts), after the
// built-in ones in AGX_PROFILES and as a last Profile group; the list is
// replaced in place, as the menu, the photo's profile match (the AgX map's
// read) and the sliders' bases (agxBase) all look at these arrays
export const AGX_USER_FIRST = 100;
export const AGX_FIELDS = [...AGX_PROFILE_FIELDS, "look_lift", "look_slope", "dynamic_range_scaling",
  "range_black_relative_ev", "range_white_relative_ev", "curve_pivot_x", "curve_pivot_y_linear_output",
  "curve_linear_ratio_below_pivot", "curve_linear_ratio_above_pivot", "auto_gamma",
  "curve_target_display_black_ratio", "curve_target_display_white_ratio", "target_white_from_output", "hdr_purity"];
export type UserProfile = { value: number; label: string; params: Params; deleted?: boolean; preset?: string };
// the fitted settings, kept with the photo: as values, so that undo, a
// virtual copy and the sliders' bases have them, and in the sidecar in an AgX
// instance named "match" that is never on (the map below; masks.c hides it
// from the module lists). Lift is not fitted, and holds the mark that tells a
// record from an instance's defaults
const CAMERA_MARK = 0.7071;
const CAMERA_FIELDS = AGX_FIELDS.filter((f) => f !== "look_lift");
const cameraId = (field: string) => `cam_${field}`;
export const CAMERA_IDS = CAMERA_FIELDS.map(cameraId);
export const cameraControls: Control[] = CAMERA_FIELDS.map((f) => ({
  id: cameraId(f), label: "Match Camera", min: -100, max: 100, step: 1e-6, neutral: 0, internal: true, format: plain(4),
}));
// the curve's gamma is never 0 once fitted
const hasCameraLook = (v: Values | undefined) => !!v?.[cameraId("curve_gamma")];
function cameraParams(v: Values): Params | undefined {
  if (!hasCameraLook(v)) return undefined;
  const p = Object.fromEntries(CAMERA_FIELDS.map((f) => [f, v[cameraId(f)]]));
  // a gray JPEG's record: the gray is Treatment's, and turned back to Color
  // the photo has AgX's own saturation
  if (!p.look_saturation) delete p.look_saturation;
  return p;
}
// what picking Match Camera sets, from the engine's fit
export function cameraLook(params: Params, gray: boolean): Values {
  const range = (f: string) => Math.round(params[f] * 100) / 100;
  const black = range("range_black_relative_ev"), white = range("range_white_relative_ev");
  const fitted: Params = { ...params, range_black_relative_ev: black, range_white_relative_ev: white, ...(gray ? { look_saturation: 0 } : {}) };
  return { ...Object.fromEntries(CAMERA_FIELDS.map((f) => [cameraId(f), fitted[f]])),
           profile: PROFILE_MATCH, tm_mode: TM_AGX, agx_black: black, agx_white: white, ...(gray ? { bw_mode: 1 } : {}) };
}
// the same from the photo's record, once it has one
export const heldCameraLook = (v: Values): Values | null => !hasCameraLook(v) ? null
  : cameraLook(Object.fromEntries(CAMERA_FIELDS.map((f) => [f, v[cameraId(f)]])), !v[cameraId("look_saturation")]);
// a clip's or preset's values with the photo's own match laid over. a Treatment
// they name is the user's choice, over the one a gray JPEG sets
export const withCameraLook = (values: Values, look: Values): Values =>
  ({ ...values, ...look, ...("bw_mode" in values ? { bw_mode: values.bw_mode } : {}) });
// how far Black and White Relative Exposure were moved from the match
export const cameraRangeShift = (v: Values): [number, number] => {
  const held = heldCameraLook(v);
  return held ? [v.agx_black - held.agx_black, v.agx_white - held.agx_white] : [0, 0];
};
// what a slider, or the range's two, writes: these carry its rounding
export const agxSliderField = (f: string) => AGX_SLIDER_FIELDS.includes(f) || f.startsWith("range_") || f === "curve_pivot_x";
// whether AgX settings no profile says are the photo's match with a few
// changed: most of what was fitted, apart from what sliders move, is still there
export const builtOnCamera = (p: Params, d: Params, v: Values): boolean => {
  if (!hasCameraLook(v)) return false;
  const fitted = CAMERA_FIELDS.filter((f) => !agxSliderField(f)
    && Math.abs(v[cameraId(f)] - d[f]) > 1e-3);
  return fitted.length > 0 && 2 * fitted.filter((f) => Math.abs(p[f] - v[cameraId(f)]) < 1e-3).length >= fitted.length;
};
// what the engine says of a photo with no JPEG it can match
export const noCameraMatch = (e: unknown) => /no camera JPEG|the camera JPEG does not match/.test(String(e));
// under Match Camera, Auto keeps the fitted range, which carries the match's
// brightness, and takes that brightness off the exposure it finds. null: Auto measures the range
export const cameraRange = (v: Values, d: number = -10): { range: [string, number][]; shift: number } | null => {
  const p = v.profile === PROFILE_MATCH ? cameraParams(v) : undefined;
  return p ? { range: [["agx_black", p.range_black_relative_ev], ["agx_white", p.range_white_relative_ev]],
               shift: d - p.range_black_relative_ev } : null;
};
const AGX_BUILTIN = AGX_PROFILES.length;
export function setUserProfiles(list: UserProfile[]) {
  AGX_PROFILES.length = AGX_BUILTIN;
  AGX_PROFILES.push(...list);
  PROFILE_GROUPS.length = 2;
  const active = list.filter((p) => !p.deleted);
  if (active.length) PROFILE_GROUPS.push(["My Presets", active.map((p) => [p.label, p.value])]);
  PROFILE_OPTIONS.length = 0;
  PROFILE_OPTIONS.push(...PROFILE_GROUPS.flatMap(([, o]) => o));
}

// Selection is shared by the viewer and new-photo defaults, including batch paste.
export function profileSelection(value: number, toneMappable = true): Values {
  if (!toneMappable) return { profile: isColorBalanceProfile(value) ? value : 0 };
  const p = value >= AGX_USER_FIRST ? AGX_PROFILES.find((p) => p.value === value)?.params : undefined;
  return p ? { profile: value, tm_mode: TM_AGX, agx_black: p.range_black_relative_ev,
    agx_white: p.range_white_relative_ev } : { profile: value };
}

// ------------------------------------------------- Transform (ashift)

// Lightroom's -Vertical widens the top and -Horizontal the left side;
// ashift's negative lens shift narrows them, in the sensor frame, so the
// signs flip, and again for each flip of the axis the shift lands on
// (measured on a grid, build/spike: orientations 0, 5 and 6)
const keystoneSigns = (ctx: ImageContext): [number, number] => {
  const o = ctx.orientation, swap = (o & 4) !== 0, fy = (o & 1) !== 0, fx = (o & 2) !== 0;
  return [(swap ? fx : fy) ? 1 : -1, (swap ? fy : fx) ? 1 : -1];
};

// Upright's modes, as tf_upright holds them
export const UPRIGHT_MODES = ["Off", "Auto", "Guided", "Level", "Vertical", "Full"] as const;
export const UPRIGHT_GUIDED = 2;
// the guides Guided keeps at most, as Lightroom's
export const MAX_GUIDES = 4;
export const GUIDE_IDS = Array.from({ length: 4 * MAX_GUIDES }, (_, i) => `tf_g${i}`);

// Upright's fit and mode go in ashift's last_quad_lines, which darktable
// reads only for its rectangle tool, after this tag: the Manual sliders
// adjust on top of the fit, so it has to be kept apart from them. the fit
// is in ashift's own units, which a turn of the photo leaves as they are.
// Guided's guides go in last_drawn_lines, in the input image's pixels as
// darktable keeps its drawn lines (taken here at the sensor's size)
const UPRIGHT_TAG = 2718.25;
const QUAD = (i: number) => `last_quad_lines[${i}]`;
// Aspect as ashift's aspect adjust, 0.5-2, a stretch across the sensor frame
export const uprightAspect = (v: Values, ctx: ImageContext) =>
  2 ** (((swapsAxes(ctx) ? -1 : 1) * (v.tf_aspect ?? 0)) / 100);
// ashift's rotation as the Rotate slider shows it, on top of the Upright
// fit's own rotation (base)
export const rotateOf = (rotation: number, base: number, ctx: ImageContext) =>
  (mirrored(ctx) ? 1 : -1) * (rotation - base);
// the guides kept, as x1, y1, x2, y2 in the input image (0-1)
export const guidesOf = (v: Values): [number, number, number, number][] =>
  Array.from({ length: Math.min(MAX_GUIDES, v.tf_gn ?? 0) }, (_, k) =>
    [0, 1, 2, 3].map((j) => v[GUIDE_IDS[4 * k + j]] ?? 0) as [number, number, number, number]);
const DRAWN = (i: number) => `last_drawn_lines[${i}]`;

// darktable's positive rotation turns the picture counter-clockwise;
// Lightroom's turns it clockwise. a vertical keystone on a portrait shot is a
// horizontal one in the sensor frame ashift works in, as is Aspect's
// stretch. the "specific" lens model with darktable's generic 28 mm, crop
// factor 1 and no lens dependence renders as "generic" does, which ignores
// the aspect (ashift.c, commit_params)
// Shear runs -100..100 over ashift's manual range of -0.5..0.5
// (SHEAR_RANGE_SOFT, ashift.c). the matrix [[1, s], [s, 1]] is the same
// under a transpose (swapsAxes) but changes sign under each mirror of one
// axis, so only the two flip bits matter, not the turn of the photo
const SHEAR_MAX = 0.5, SHEAR_SCALE = 100 / SHEAR_MAX;
const shearSign = (ctx: ImageContext): number =>
  ((ctx.orientation & 1) !== 0) !== ((ctx.orientation & 2) !== 0) ? -1 : 1;
const transformMap: ModuleMap = {
  op: "ashift", keepOn: false, frame: "sensor",
  controls: ["tf_vertical", "tf_horizontal", "tf_shear", "tf_rotate", "tf_aspect", "tf_constrain",
             "tf_upright", "tf_base_r", "tf_base_v", "tf_base_h", "tf_base_s", "tf_gn", ...GUIDE_IDS],
  fields: ["rotation", "lensshift_v", "lensshift_h", "shear", "cropmode", "cl", "cr", "ct", "cb",
           "mode", "f_length", "crop_factor", "orthocorr", "aspect", "last_drawn_lines_count",
           ...[0, 1, 2, 3, 4, 5].map(QUAD), ...GUIDE_IDS.map((_, i) => DRAWN(i))],
  enabled: (v) =>
    (v.tf_vertical ?? 0) !== 0 || (v.tf_horizontal ?? 0) !== 0 || (v.tf_shear ?? 0) !== 0 || (v.tf_rotate ?? 0) !== 0
    || (v.tf_aspect ?? 0) !== 0 || (v.tf_upright ?? 0) !== 0
    || (v.tf_base_r ?? 0) !== 0 || (v.tf_base_v ?? 0) !== 0
    || (v.tf_base_h ?? 0) !== 0 || (v.tf_base_s ?? 0) !== 0
    || (v.tf_gn ?? 0) !== 0,
  read: (p, _d, ctx) => {
    const tagged = p[QUAD(0)] === UPRIGHT_TAG;
    const [br, bv, bh] = tagged ? [p[QUAD(2)], p[QUAD(3)], p[QUAD(4)]] : [0, 0, 0];
    const bs = tagged ? (p[QUAD(5)] ?? 0) : 0;
    // what the Shear slider shows: the total less the Upright fit's share;
    // an untagged photo's shear (from darktable) is all the slider's
    const shear = (p.shear ?? 0) - bs;
    const [lv, lh] = [p.lensshift_v - bv, p.lensshift_h - bh];
    const [v, h] = swapsAxes(ctx) ? [lh, lv] : [lv, lh];
    const [vs, hs] = keystoneSigns(ctx);
    const aspect = p.mode === 1 && p.aspect > 0 ? p.aspect : 1;
    const gn = tagged ? Math.min(MAX_GUIDES, Math.max(0, Math.round(p.last_drawn_lines_count))) : 0;
    const guides = Object.fromEntries(GUIDE_IDS.map((id, i) => [id, i < 4 * gn
      ? p[DRAWN(i)] / (i % 2 ? ctx.sensorHeight : ctx.sensorWidth) : 0]));
    return { tf_rotate: rotateOf(p.rotation, br, ctx), tf_vertical: vs * v * 100, tf_horizontal: hs * h * 100,
             tf_shear: shearSign(ctx) * shear * SHEAR_SCALE,
             tf_aspect: (swapsAxes(ctx) ? -100 : 100) * Math.log2(aspect),
             tf_constrain: p.cropmode === 0 ? 0 : 1,
             tf_upright: tagged ? p[QUAD(1)] : 0, tf_base_r: br, tf_base_v: bv, tf_base_h: bh, tf_base_s: bs,
             tf_gn: gn, ...guides };
  },
  write: (v, _d, ctx) => {
    const rotation = (v.tf_base_r ?? 0) + (mirrored(ctx) ? 1 : -1) * v.tf_rotate;
    const [vs, hs] = keystoneSigns(ctx);
    const dv = (vs * v.tf_vertical) / 100, dh = (hs * v.tf_horizontal) / 100;
    const [sv, sh] = swapsAxes(ctx) ? [dh, dv] : [dv, dh];
    const lensshift_v = (v.tf_base_v ?? 0) + sv, lensshift_h = (v.tf_base_h ?? 0) + sh;
    const base = v.tf_base_s ?? 0;
    const shear = Math.max(-SHEAR_MAX, Math.min(SHEAR_MAX,
      base + (shearSign(ctx) * (v.tf_shear ?? 0)) / SHEAR_SCALE));
    const aspect = uprightAspect(v, ctx);
    const constrain = (v.tf_constrain ?? 1) !== 0;
    const crop = constrain
      ? autoCrop(rotation, lensshift_v, lensshift_h, ctx.sensorWidth, ctx.sensorHeight, aspect, shear)
      : { cl: 0, cr: 1, ct: 0, cb: 1 };
    const mode = v.tf_upright ?? 0, gn = mode ? v.tf_gn ?? 0 : 0;
    const quad = mode ? [UPRIGHT_TAG, mode, v.tf_base_r ?? 0, v.tf_base_v ?? 0, v.tf_base_h ?? 0, base] : [0, 0, 0, 0, 0, 0];
    return {
      rotation, lensshift_v, lensshift_h, shear, mode: 1, f_length: 28, crop_factor: 1, orthocorr: 0, aspect,
      cropmode: constrain ? 2 : 0,
      ...crop,
      ...Object.fromEntries(quad.map((x, i) => [QUAD(i), x])),
      last_drawn_lines_count: gn,
      ...Object.fromEntries(GUIDE_IDS.map((id, i) => [DRAWN(i), i < 4 * gn
        ? (v[id] ?? 0) * (i % 2 ? ctx.sensorHeight : ctx.sensorWidth) : 0])),
    };
  },
};

// --------------------------------------------------- Effects (vignette, grain)

// Midpoint places the middle of the transition and Feather sets its width,
// both in vignette's own radius units (1 is the frame's edge, the corners of
// an aspect-shaped vignette sit at sqrt 2). Roundness 0 follows the frame's
// aspect, +100 is a circle (whratio 1), and negative values square it off
// through the superellipse exponent 2/shape (vignette.c). the center, set
// by dragging it on the image, runs -1..1 across the frame.
//
// dithering is switched on for its side effect: vignette.c applies the
// cosine ease of its fall-off only inside the dithering branch, and without
// it the fall-off is a linear ramp whose corners show as a hard edge.
// 16-bit dithering adds noise of 1/65536, nothing visible
export const VIG_MID = (m: number) => 0.3 + m / 100;             // 0.3 .. 1.3
export const VIG_WIDTH = (f: number) => 0.05 + (1.35 * f) / 100; // 0.05 .. 1.4
const DITHER_16BIT = 2;

export const vignetteMap: ModuleMap = {
  op: "vignette", keepOn: false, frame: "shown",
  controls: ["vig_amount", "vig_midpoint", "vig_roundness", "vig_feather", "vig_cx", "vig_cy"],
  fields: ["brightness", "saturation", "scale", "falloff_scale", "autoratio", "whratio", "shape",
           "dithering", "center.x", "center.y"],
  read: (p, _d, ctx) => {
    const { w, h } = displayed(ctx);
    const f = Math.max(w, h) / Math.min(w, h);
    const r0 = w >= h ? 2 - 1 / f : 1 / f;
    const roundness = p.autoratio ? 0
      : p.shape < 1 ? (-100 * (1 - p.shape)) / 0.8
      : (100 * (p.whratio - r0)) / (1 - r0);
    // a transition clipped at the center reads back with its full width
    const width = p.falloff_scale / 100;
    const mid = p.scale / 100 + width / 2;
    return { vig_amount: p.brightness * 100, vig_midpoint: (mid - 0.3) * 100,
             vig_roundness: roundness, vig_feather: ((width - 0.05) * 100) / 1.35,
             vig_cx: p["center.x"], vig_cy: p["center.y"] };
  },
  write: (v, _d, ctx) => {
    const { w, h } = displayed(ctx);
    const f = Math.max(w, h) / Math.min(w, h);
    const r0 = w >= h ? 2 - 1 / f : 1 / f;
    const t = Math.max(0, v.vig_roundness) / 100;
    const mid = VIG_MID(v.vig_midpoint);
    const half = VIG_WIDTH(v.vig_feather) / 2;
    // a transition that would start before the center starts at it instead
    const start = Math.max(0, mid - half);
    return {
      brightness: v.vig_amount / 100,
      saturation: 0, // Lightroom's vignette does not desaturate; darktable's default does
      scale: 100 * start,
      falloff_scale: 100 * (mid + half - start),
      autoratio: v.vig_roundness === 0 ? 1 : 0,
      whratio: r0 + t * (1 - r0),
      shape: v.vig_roundness < 0 ? 1 - (0.8 * -v.vig_roundness) / 100 : 1,
      dithering: DITHER_16BIT,
      "center.x": v.vig_cx ?? 0,
      "center.y": v.vig_cy ?? 0,
    };
  },
  enabled: (v) => v.vig_amount !== 0,
};

// Size spans grain's coarseness logarithmically from ISO 200 to 6400
// (coarseness is stored divided by GRAIN_SCALE_FACTOR, grain.c); Amount 50 is
// darktable's default strength 25
const GRAIN_SCALE_FACTOR = 213.2;
const grainMap: ModuleMap = {
  op: "grain", keepOn: false,
  controls: ["grain_amount", "grain_size"],
  fields: ["strength", "scale"],
  read: (p) => ({
    grain_amount: p.strength * 2,
    grain_size: (100 * Math.log((p.scale * GRAIN_SCALE_FACTOR) / 200)) / Math.log(32),
  }),
  write: (v) => ({
    strength: v.grain_amount / 2,
    scale: (200 * 32 ** (v.grain_size / 100)) / GRAIN_SCALE_FACTOR,
  }),
  enabled: (v) => v.grain_amount > 0,
};

// a swatch of real noise, finer and fainter at a higher frequency
const noiseSwatch = (freq: number, alpha: number) => `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='36' height='36'><filter id='g'>"
  + `<feTurbulence type='fractalNoise' baseFrequency='${freq}' numOctaves='2' seed='3'/>`
  + "<feColorMatrix type='saturate' values='0'/>"
  + `<feComponentTransfer><feFuncA type='linear' slope='${alpha}'/></feComponentTransfer>`
  + "</filter><rect width='36' height='36' filter='url(#g)'/></svg>")}") center / cover, #7a7a7a`;
// tuned on a full-size render, each a clear step from the last; None
// leaves Size as it was
const GRAIN_PRESETS: ControlPreset[] = [
  { label: "None", swatch: "linear-gradient(135deg, #7a7a7a 44%, #eee 44% 56%, #7a7a7a 56%)",
    values: { grain_amount: 0 } },
  { label: "Low", swatch: noiseSwatch(1.1, 0.7), values: { grain_amount: 30, grain_size: 15 } },
  { label: "Medium", swatch: noiseSwatch(0.6, 1.2), values: { grain_amount: 55, grain_size: 30 } },
  { label: "Heavy", swatch: noiseSwatch(0.3, 1.8), values: { grain_amount: 85, grain_size: 50 } },
];

// ------------------------------------------------ Tone Curve parametric

// the parametric curve's settings from control values; a control a photo
// has not read yet takes its neutral value
export const parametricOf = (v: Values): Parametric => ({
  highlights: v.tc_highlights ?? 0, lights: v.tc_lights ?? 0, darks: v.tc_darks ?? 0,
  shadows: v.tc_shadows ?? 0, midtones: v.tc_midtones ?? 0,
  split1: v.tc_split1 ?? 25, split2: v.tc_split2 ?? 50, split3: v.tc_split3 ?? 75,
});

// ------------------------------------------------ Tone Curve point curve

// a point curve's points as control values: <prefix>pn of them,
// <prefix>p<k>x/y. the master curve's prefix is "tc_", the channels'
// "tc_r_", "tc_g_" and "tc_b_"
export type CurveChannel = "rgb" | "r" | "g" | "b";
export const curvePrefix = (c: CurveChannel) => (c === "rgb" ? "tc_" : `tc_${c}_`);
const pointIds = (pre: string) =>
  [`${pre}pn`, ...Array.from({ length: MAX_NODES }, (_, k) => [`${pre}p${k}x`, `${pre}p${k}y`]).flat()];
export const POINT_IDS = pointIds("tc_").slice(1);
export const pointsOf = (v: Values, c: CurveChannel = "rgb"): Point[] => {
  const pre = curvePrefix(c);
  return Array.from({ length: Math.max(2, Math.min(MAX_NODES, v[`${pre}pn`] ?? 2)) },
                    (_, k) => [v[`${pre}p${k}x`] ?? 0, v[`${pre}p${k}y`] ?? 0] as Point);
};
export const pointValues = (points: Point[], c: CurveChannel = "rgb"): Values => {
  const pre = curvePrefix(c);
  const out: Values = { [`${pre}pn`]: points.length };
  for (let k = 0; k < MAX_NODES; k++) {
    // unused slots hold the line's end, so they never read as a change
    const [x, y] = points[k] ?? [1, 1];
    out[`${pre}p${k}x`] = x;
    out[`${pre}p${k}y`] = y;
  }
  return out;
};
const LINEAR = pointValues([[0, 0], [1, 1]]);

// the R, G and B curves as rgbcurve's independent channels (0, 1, 2)
const CHANNELS = ["r", "g", "b"] as const;
const rgbcurveMap: ModuleMap = {
  // after the tone mapper, whichever it is: AgX runs just after sigmoid
  op: "rgbcurve", keepOn: false, after: "agx",
  controls: CHANNELS.flatMap((c) => pointIds(curvePrefix(c))),
  fields: ["curve_autoscale", ...CHANNELS.flatMap((_, ch) => [`curve_num_nodes[${ch}]`,
    ...Array.from({ length: MAX_NODES }, (_, k) => [`curve_nodes[${ch}][${k}].x`, `curve_nodes[${ch}][${k}].y`]).flat()])],
  // linked channels are a single curve drawn in darktable: not ours to show
  read: (p): Values => p.curve_autoscale !== 1 ? {} : Object.assign({}, ...CHANNELS.map((c, ch) => {
    const n = Math.max(2, Math.min(MAX_NODES, p[`curve_num_nodes[${ch}]`] ?? 2));
    const lin = Array.from({ length: n }, (_, k) =>
      [p[`curve_nodes[${ch}][${k}].x`], p[`curve_nodes[${ch}][${k}].y`]] as Point);
    return pointValues(channelPointsFromLinear(lin), c);
  })),
  write: (v) => {
    const out: Values = { curve_autoscale: 1 };
    CHANNELS.forEach((c, ch) => {
      const pts = channelPointsToLinear(pointsOf(v, c));
      out[`curve_num_nodes[${ch}]`] = pts.length;
      pts.forEach(([x, y], k) => {
        out[`curve_nodes[${ch}][${k}].x`] = x;
        out[`curve_nodes[${ch}][${k}].y`] = y;
      });
    });
    return out;
  },
  enabled: (v) => CHANNELS.some((c) => !isIdentity(pointsOf(v, c))),
};

// ------------------------------------------------------------------ Crop

// crop's left, top, right and bottom as fractions of its input, which is
// the image after rotate and perspective, in the orientation it is shown.
// the crop tool keeps the aspect while dragging; the ratio is stored too, as
// darktable's ratio_d:ratio_n, for its exact export sizes (crop.c): 0:0 is
// free, 1:0 the image's own
const cropMap: ModuleMap = {
  op: "crop", keepOn: false,
  controls: ["crop_l", "crop_t", "crop_r", "crop_b", "crop_rd", "crop_rn"],
  fields: ["cx", "cy", "cw", "ch", "ratio_d", "ratio_n"],
  read: (p) => ({ crop_l: p.cx, crop_t: p.cy, crop_r: p.cw, crop_b: p.ch,
                  crop_rd: p.ratio_d, crop_rn: p.ratio_n }),
  write: (v) => ({ cx: v.crop_l, cy: v.crop_t, cw: v.crop_r, ch: v.crop_b,
                   ratio_d: v.crop_rd, ratio_n: v.crop_rn }),
  enabled: (v) => v.crop_l > 0 || v.crop_t > 0 || v.crop_r < 1 || v.crop_b < 1,
};

// ------------------------------------------------------ Rotate and flip

// darktable's flip, which runs after rotate and perspective and before crop
const flipMap: ModuleMap = {
  op: "flip", keepOn: true,
  controls: ["orient"],
  fields: ["orientation"],
  read: (p, _d, ctx) => ({ orient: p.orientation >= 0 ? p.orientation : ctx.camera }),
  write: (v) => ({ orientation: v.orient }),
};

export type Turn = "ccw" | "cw" | "h" | "v";

// the orientation after a turn, as flip.c's do_rotate(), _flip_h() and
// _flip_v() work it out: a mirror of the shown image is the other axis of
// the sensor while the axes are swapped
export function turnOrientation(o: number, how: Turn): number {
  const swap = (o & 4) !== 0;
  if (how === "h") return o ^ (swap ? 1 : 2);
  if (how === "v") return o ^ (swap ? 2 : 1);
  return (o ^ ((how === "cw") === swap ? 2 : 1)) ^ 4;
}

// a crop rectangle carried along with the picture, as crop.c's
// _crop_handle_flip() moves it
export function turnRect(r: { l: number; t: number; r: number; b: number }, how: Turn) {
  if (how === "h") return { l: 1 - r.r, t: r.t, r: 1 - r.l, b: r.b };
  if (how === "v") return { l: r.l, t: 1 - r.b, r: r.r, b: 1 - r.t };
  if (how === "cw") return { l: 1 - r.b, t: r.l, r: 1 - r.t, b: r.r };
  return { l: r.t, t: 1 - r.r, r: r.b, b: 1 - r.l };
}

// the fewest turns from one orientation to another, as an undo in the
// crop tool turns its guide back: two at most, of the eight orientations
export function turnPath(from: number, to: number): Turn[] {
  const turns: Turn[] = ["cw", "ccw", "h", "v"];
  let paths: [number, Turn[]][] = [[from, []]];
  for (let depth = 0; depth < 3; depth++) {
    const found = paths.find(([o]) => o === to);
    if (found) return found[1];
    paths = paths.flatMap(([o, p]) => turns.map((h): [number, Turn[]] => [turnOrientation(o, h), [...p, h]]));
  }
  return [];
}

// negadoctor's three RGB params, by the controls' names for them
const NEG_RGB = ["dmin", "wbl", "wbh"] as const;
const NEG_FIELD: Record<typeof NEG_RGB[number], string> = { dmin: "Dmin", wbl: "wb_low", wbh: "wb_high" };

// --------------------------------------------------------------- the maps

// the Look pad's share (lookPadModel.ts), in instances of its own named "look",
// after the photo's: the user's sliders keep their values, and the pad's
// position reads back from the two anchors, exposure (look_y alone) and
// contrast & texture (look_x alone). the others follow both axes and read
// the position the anchors gave. they work as a mask's sliders do over the
// whole photo (localMaps), on modules a second instance can run: the tone
// mapper cannot run twice. at the center every one is neutral, so off
// Strength scales every amount. it is kept in the exposure instance's
// deflicker percentile, which manual mode does not use, as half the percent
// (25..100 in a 0..100 field); that instance is on whenever the pad is or
// Strength is not 100%, so
// the strength reads back first and the contrast & texture anchor divides
// by it. an instance from before Strength holds the default 50: 100%
const lookStrength = (v?: Values) => clampStrength(v?.look_strength);
const lookOf = (v: Values) => lookAdds(v.look_x ?? 0, v.look_y ?? 0, lookStrength(v));
const lookOn = (v: Values) => (v.look_x ?? 0) !== 0 || (v.look_y ?? 0) !== 0;
const lookRead = (_p: Params, _d: Params, _c: ImageContext, v?: Values): Values =>
  ({ look_x: v?.look_x ?? 0, look_y: v?.look_y ?? 0, look_strength: lookStrength(v) });
const CNT_NEUTRAL = { gain_coarse: 0, base_detail_level: 5, halo_control: 0, noise_bias: 0.001,
                      gain_shadows: 0, gain_highlights: 0 };
export const LOOK_OPS = ["exposure#look", "contrastntexture#look", "colorbalancergb#look", "toneequal#look",
                         "hazeremoval#look", "vignette#look"];
const lookMaps: ModuleMap[] = [
  {
    // a new instance takes a raw's defaults (+0.7 EV, a black level, the
    // camera's bias compensated), so every field is written, as
    // Exposure Compensation's is. Blacks as the Blacks slider on exposure
    op: "exposure#look", keepOn: false, after: "exposure",
    controls: ["look_y", "look_strength"],
    fields: ["mode", "exposure", "black", "compensate_exposure_bias", "deflicker_percentile"],
    read: (p) => {
      const strength = clampStrength(2 * (p.deflicker_percentile ?? 50));
      return { look_y: lookYFromExposure(p.exposure, strength), look_strength: strength };
    },
    write: (v) => {
      const a = lookAdds(0, v.look_y ?? 0, lookStrength(v));
      return { mode: 0, exposure: a.exposure, compensate_exposure_bias: 0, deflicker_percentile: lookStrength(v) / 2,
               black: bend(a.blacks, BLACKS_POWER) * BLACKS_SCALE * 2 ** -a.exposure };
    },
    // on with the pad, at 0 EV when only x moved, and with the dot at the
    // center if Strength is not 100% (then neutral): it holds the strength
    enabled: (v) => lookOn(v) || lookStrength(v) !== 100,
  },
  {
    // Clarity and Texture as contrast & texture's medium and fine details
    op: "contrastntexture#look", keepOn: false,
    controls: ["look_x", "look_strength"],
    fields: ["gain_medium", "gain_fine", ...Object.keys(CNT_NEUTRAL)],
    read: (p, _d, _c, v) => ({ look_x: lookXFromClarity(100 * p.gain_medium, lookStrength(v)),
                               look_strength: lookStrength(v) }),
    write: (v) => {
      const a = lookAdds(v.look_x ?? 0, 0, lookStrength(v));
      return { ...CNT_NEUTRAL, gain_medium: a.clarity / 100, gain_fine: a.texture / 100 };
    },
    enabled: (v) => (v.look_x ?? 0) !== 0,
  },
  {
    // Contrast, Whites, Vibrance and Saturation as a mask's on color balance rgb
    op: "colorbalancergb#look", keepOn: false,
    controls: ["look_x", "look_y", "look_strength"],
    fields: ["contrast", "vibrance", "saturation_global", "brilliance_highlights"],
    read: lookRead,
    write: (v) => {
      const a = lookOf(v);
      return { contrast: a.contrast / 100, vibrance: a.vibrance / 100, saturation_global: a.saturation / 100,
               brilliance_highlights: a.whites * LOCAL_WHITES_BRILLIANCE };
    },
    enabled: lookOn,
  },
  {
    // Highlights and Shadows as the tone equalizer's
    op: "toneequal#look", keepOn: false,
    controls: ["look_x", "look_y", "look_strength"],
    fields: [...TONE_NODES, "exposure_boost", "contrast_boost"],
    read: lookRead,
    write: (v) => {
      const a = lookOf(v);
      return { ...toneNodes(a.shadows, a.highlights), ...TONE_MASK };
    },
    enabled: (v) => lookOf(v).shadows !== 0 || lookOf(v).highlights !== 0,
  },
  {
    op: "hazeremoval#look", keepOn: false,
    controls: ["look_x", "look_y", "look_strength"],
    fields: ["strength"],
    read: lookRead,
    write: (v) => ({ strength: lookOf(v).dehaze / 100 }),
    enabled: (v) => lookOf(v).dehaze !== 0,
  },
  {
    // Dark's vignette, as Effects' Amount at its default shape
    op: "vignette#look", keepOn: false, frame: "shown",
    controls: ["look_x", "look_y", "look_strength"],
    fields: vignetteMap.fields,
    read: lookRead,
    write: (v, d, ctx) => vignetteMap.write({ vig_amount: lookOf(v).vignette, vig_midpoint: 50, vig_roundness: 0,
                                              vig_feather: 50, vig_cx: 0, vig_cy: 0 }, d, ctx),
    enabled: (v) => lookOf(v).vignette !== 0,
  },
];

// AI Denoise's Color noise: the color half of darktable's profiled denoise, on
// an instance of its own, so Profiled Denoise's sliders stay the photo's. on a
// photo the network has denoised, the module's thresholds come from what little
// noise is left, and any force at all takes all of it out: how much is
// set by the module's opacity instead. it runs after the network, which was
// trained on noise as the sensor makes it and leaves grain in a raw whose
// colors were smoothed first
const colorNoiseParams = (amount: number): Params => ({
  strength: 1,
  ...Object.fromEntries(NR_BANDS.map((k) => [`y[${NR_Y0}][${k}]`, 0])),
  ...Object.fromEntries(NR_BANDS.map((k) => [`y[${NR_U0V0}][${k}]`, nrForce(100)])),
  [BLEND_OPACITY]: amount > 0 ? amount : 100,
});
const COLOR_NOISE: ModuleMap = {
  op: "denoiseprofile#color", keepOn: false,
  controls: ["cn_amount"],
  fields: ["strength", ...NR_BANDS.map((k) => `y[${NR_Y0}][${k}]`), ...NR_BANDS.map((k) => `y[${NR_U0V0}][${k}]`),
           BLEND_OPACITY],
  read: (p) => ({ cn_amount: p[BLEND_OPACITY] }),
  write: (v) => colorNoiseParams(v.cn_amount),
  enabled: (v) => v.cn_amount > 0,
};
// its edit without a session, to try on a photo that is not open
export const colorNoiseEdit = (amount: number): ModuleEdit => ({
  op: "denoiseprofile", instance: "color", params: colorNoiseParams(amount), enabled: amount > 0,
});

// Mood (moodModel.ts), Color Grading's pad, balls and subject light, in
// instances of its own named "mood…", so the wheels and HSL keep their
// values. the curve instance holds every Mood value as a record in its
// unrendered channels and is read first, off or on; the rest read the values
// it gave. every instance is on only while it has work: with every value at
// neutral the photo renders as it does without Mood
const moodRead = (_p: Params, _d: Params, _c: ImageContext, v?: Values): Values =>
  Object.fromEntries(MOOD_IDS.map((id) => [id, v?.[id] ?? moodNeutral(id)]));
const CE_FIELDS = ["threshold", "use_filter", "contrast", "smoothing_hue", "hue_shift",
  ...["red", "orange", "yellow", "green", "cyan", "blue", "lavender", "magenta"].flatMap((n) => [`sat_${n}`, `hue_${n}`, `bright_${n}`])];
const moodExposure = (ev: number) => ({ mode: 0, exposure: ev, black: 0, compensate_exposure_bias: 0 });
export const MOOD_OPS = ["rgbcurve#mood", "colorequal#mood", "colorbalancergb#mood", "colorequal#moodmute",
                         "exposure#moodlight", "exposure#mooddark", "colorbalancergb#moodharm"];
const moodMaps: ModuleMap[] = [
  {
    // the record, and Deep, Airy, Black and White as one curve after the tone mapper
    op: "rgbcurve#mood", keepOn: false, after: "agx", readOff: true,
    controls: MOOD_IDS, fields: rgbcurveFields(),
    // a curve of that name without Mood's record is someone else's: its
    // values read as neutral and it is left alone until Start over (MoodPanel)
    read: (p) => readRecord(p),
    write: (v) => rgbcurveParams(v),
    enabled: curveOn,
  },
  {
    // Muted, kept colors, Rich's skin and the balls, per hue
    op: "colorequal#mood", keepOn: false, after: "agx",
    controls: MOOD_IDS, fields: CE_FIELDS,
    read: moodRead, write: (v) => colorequalParams(v), enabled: colorequalOn,
  },
  {
    // Rich, and Black's and White's warmth
    op: "colorbalancergb#mood", keepOn: false, after: "agx",
    controls: MOOD_IDS,
    fields: ["vibrance", "chroma_global", "saturation_global", "contrast", "shadows_H", "shadows_C",
             "highlights_H", "highlights_C"],
    read: moodRead, write: (v) => colorbalanceParams(v), enabled: colorbalanceOn,
  },
  {
    // Color harmony's tint: the surroundings only while there is a subject,
    // so the subject's skin keeps its color
    op: "colorbalancergb#moodharm", keepOn: false, after: "agx",
    controls: MOOD_IDS,
    fields: ["vibrance", "chroma_global", "saturation_global", "contrast", "shadows_H", "shadows_C",
             "midtones_H", "midtones_C", "highlights_H", "highlights_C"],
    read: moodRead, write: (v) => harmonyParams(v), enabled: harmonyOn,
    mask: (v) => (v[MOOD_SUBJECT] ?? 0) > 0 ? { name: MOOD_MASK, invert: true } : null,
  },
  {
    // the muting the subject skips while it keeps its own color: the surroundings only
    op: "colorequal#moodmute", keepOn: false, after: "agx",
    controls: MOOD_IDS, fields: CE_FIELDS,
    read: moodRead, write: (v) => muteParams(v), enabled: muteOn,
    mask: (v) => (v[MOOD_SUBJECT] ?? 0) > 0 ? { name: MOOD_MASK, invert: true } : null,
  },
  {
    // Light on the subject, on its scene light, beside Exposure
    op: "exposure#moodlight", keepOn: false, after: "exposure",
    controls: MOOD_IDS, fields: ["mode", "exposure", "black", "compensate_exposure_bias"],
    read: moodRead, write: (v) => moodExposure(subjectEv(v)), enabled: (v) => subjectEv(v) !== 0,
    mask: (v) => (v[MOOD_SUBJECT] ?? 0) > 0 ? { name: MOOD_MASK, invert: false } : null,
  },
  {
    // and the surroundings down. the feather follows the subject's edge; a blur
    // on this inverted mask would spread the subject's undarkened area outward,
    // as a bright halo around hands and sleeves against a darker background
    op: "exposure#mooddark", keepOn: false, after: "exposure",
    controls: MOOD_IDS, fields: ["mode", "exposure", "black", "compensate_exposure_bias"],
    read: moodRead, write: (v) => moodExposure(surroundEv(v)), enabled: (v) => surroundEv(v) !== 0,
    mask: (v) => (v[MOOD_SUBJECT] ?? 0) > 0 ? { name: MOOD_MASK, invert: true, refine: { feather: 40, blur: 0 } } : null,
  },
];
export const moodRecordFound = hasRecord;
// Mood's values as controls: the pad and the balls draw them (MoodPanel.tsx)
const MOOD_STEP: Record<string, number> = { [MOOD_L22]: 0.0001, [MOOD_L50]: 0.0001, [MOOD_C985]: 0.0001 };
const MOOD_MEASURED = new Set([MOOD_L22, MOOD_L50, MOOD_C985, MOOD_SUBJECT,
                               ...Array.from({ length: BALLS }, (_, k) => hueId(k))]);
// the names History, the assistant and Copy Settings show; the balls are numbered
// as the panel shows them, left to right
const moodLabel = (id: string): string => {
  const fixed: Record<string, string> = { mood_x: "Mood Rich / Muted", mood_y: "Mood Airy / Deep", mood_black: "Mood Black",
    mood_white: "Mood White", mood_black_warm: "Mood Black warmth", mood_white_warm: "Mood White warmth",
    mood_light: "Light on subject", mood_own: "Subject keeps its own color", mood_subject: "Mood subject",
    mood_harm_rule: "Mood harmony rule", mood_harm_hue: "Mood harmony primary color",
    mood_harm_spread: "Mood harmony spread", mood_harm_shift: "Mood harmony partner turn",
    mood_harm_bal: "Mood harmony balance", mood_harm_amt: "Mood harmony amount" };
  const n = /(\d)$/.exec(id)?.[1];
  if (fixed[id]) return fixed[id];
  if (id.startsWith("mood_str")) return `Mood color ${Number(n) + 1} strength`;
  if (id.startsWith("mood_tint")) return `Mood color ${Number(n) + 1} tint`;
  if (id.startsWith("mood_keep")) return `Mood kept color ${Number(n) + 1}`;
  return id;
};
export const moodControls: Control[] = MOOD_IDS.map((id) => ({
  id, label: moodLabel(id), min: RANGE[id][0], max: RANGE[id][1], step: MOOD_STEP[id] ?? (id.startsWith("mood_hue") || id.startsWith("mood_keep") || id === HARM_HUE ? 0.1 : 1),
  neutral: moodNeutral(id), format: plain(0), ...(MOOD_MEASURED.has(id) ? { internal: true } : {}),
  ...(id === MOOD_OWN || id === MOOD_SUBJECT ? { kind: "toggle" as const } : {}),
}));

export const modules: ModuleMap[] = [
  {
    op: "channelmixerrgb", keepOn: true,
    controls: ["temp", "tint"],
    fields: ["illuminant", "x", "y", "temperature", "wb_x", "wb_y"],
    read: (p) => readWB(p),
    write: (v, d) => writeWB({ temp: v.temp, tint: v.tint }, d),
  },
  {
    op: "exposure", keepOn: true,
    controls: ["exposure"],
    fields: ["exposure"],
    read: (p, d) => ({ exposure: p.exposure - d.exposure }),
    write: (v, d) => ({ exposure: d.exposure + v.exposure }),
  },
  // whether the exposure compensation dialed in on the camera is undone, as
  // darktable does on a raw's first instance (exposure.c, reload_defaults).
  // a new raw starts without it (Preferences' Undo camera exposure bias)
  {
    op: "exposure", keepOn: true,
    controls: ["exp_bias"],
    fields: ["compensate_exposure_bias"],
    read: (p) => ({ exp_bias: p.compensate_exposure_bias }),
    write: (v): Params => (v.exp_bias === undefined ? {} : { compensate_exposure_bias: v.exp_bias }),
  },
  // Preferences' exposure compensation for new photos, on an instance of
  // its own so Exposure still starts at 0 and the photo keeps its amount.
  // a new instance takes a raw's defaults (+0.7 EV, a black level and the
  // camera's bias compensated, exposure.c), which the first one has already
  {
    op: "exposure#compensation", keepOn: false, after: "exposure",
    controls: ["exp_comp"],
    fields: ["mode", "exposure", "black", "compensate_exposure_bias"],
    read: (p) => ({ exp_comp: p.exposure }),
    write: (v) => ({ mode: 0, exposure: v.exp_comp, black: 0, compensate_exposure_bias: 0 }),
  },
  // Blacks as exposure's black level, one of its modules. Exposure's map
  // shares the module, so a new Exposure sends it again for the new gain
  {
    op: "exposure", keepOn: false, choice: { control: "mod_blacks", value: MOD_EXPOSURE },
    controls: ["blacks", "mod_blacks"],
    fields: ["black"],
    read: (p, d) => ({
      mod_blacks: MOD_EXPOSURE,
      blacks: bend(((p.black - d.black) * 2 ** (p.exposure - d.exposure)) / BLACKS_SCALE, 1 / BLACKS_POWER),
    }),
    write: (v, d) => ({ black: d.black + bend(v.blacks, BLACKS_POWER) * BLACKS_SCALE * 2 ** -v.exposure }),
  },
  chosen(equalizerMap, "mod_contrast", 2),
  linear("colorbalancergb", false, [{ id: "vibrance", field: "vibrance", scale: 0.01, base: 0 }]),
  chosen(linear("colorbalancergb", false, [{ id: "contrast", field: "contrast", scale: 0.01, base: 0 }]),
         "mod_contrast", MOD_CBRGB),
  // a photo on sigmoid or without a tone mapper keeps this one
  chosen(linear("colorbalancergb", false, [{ id: "saturation", field: "saturation_global", scale: 0.01, base: 0 }]),
         "mod_saturation", MOD_CBRGB,
         { active: (v) => v.mod_saturation === MOD_CBRGB || (v.mod_saturation === MOD_TM && v.tm_mode !== TM_AGX) }),
  chosen(satcurveMap, "mod_saturation", MOD_SATCURVE),
  chosen(linear("shadhi", false, [
    { id: "highlights", field: "highlights", scale: 1, base: 0 },
    { id: "shadows", field: "shadows", scale: 1, base: 0 },
  ]), "mod_tone", MOD_SHADHI),
  {
    // the darktable instance, ahead of color calibration where the AgX
    // workflow puts it; the Zone System's placement is another one
    op: "toneequal", keepOn: false, choice: { control: "mod_tone", value: MOD_TONEEQ },
    controls: ["highlights", "shadows", "mod_tone"],
    fields: [...TONE_NODES, "exposure_boost", "contrast_boost"],
    read: (p): Values => {
      const t = toneRead(p);
      return t ? { highlights: t.highlights, shadows: t.shadows, mod_tone: MOD_TONEEQ } : {};
    },
    write: (v) => ({ ...toneNodes(v.shadows, v.highlights), ...TONE_MASK }),
  },
  // Match Camera's record, ahead of the profile, which is known by it
  {
    op: "agx#match", keepOn: false, after: "agx", readOff: true,
    controls: CAMERA_IDS, fields: AGX_FIELDS,
    read: (p): Values => Math.abs(p.look_lift - CAMERA_MARK) < 1e-3
      ? Object.fromEntries(CAMERA_FIELDS.map((f) => [cameraId(f), p[f]])) : Object.fromEntries(CAMERA_IDS.map((id) => [id, 0])),
    write: (v, d) => hasCameraLook(v)
      ? { look_lift: CAMERA_MARK, ...Object.fromEntries(CAMERA_FIELDS.map((f) => [f, v[cameraId(f)]])) }
      : Object.fromEntries(AGX_FIELDS.map((f) => [f, d[f]])),
    enabled: () => false,
  },
  // an AgX profile, ahead of the maps whose sliders move from its values.
  // a color balance rgb profile, read after it, leaves AgX at the image's
  // defaults
  {
    op: "agx", keepOn: false,
    controls: ["profile"],
    fields: AGX_FIELDS,
    read: (p, d, _c, v): Values => {
      const same = (want: Params) => [...AGX_PRIMARY_FIELDS, ...AGX_LOOK_FIELDS,
        ...AGX_FIELDS.filter((f) => !AGX_PROFILE_FIELDS.includes(f) && !["look_lift", "range_black_relative_ev", "range_white_relative_ev", "curve_pivot_x"].includes(f))]
        .every((f) => Math.abs(p[f] - (want[f] ?? d[f])) < 1e-4);
      const camera = v && cameraParams(v);
      if (camera && same(camera)) return { profile: PROFILE_MATCH };
      const candidates = AGX_PROFILES.filter((x) => x.value !== AGX_PROFILE_DEFAULT && same(x.params));
      const pr = candidates.find((x) => AGX_FIELDS.every((f) => Math.abs(p[f] - (x.params[f] ?? d[f])) < 1e-4))
        ?? candidates[0];
      return pr ? { profile: pr.value } : same(d) ? { profile: AGX_PROFILE_DEFAULT } : {};
    },
    // the sliders' fields at the profile's, which their own maps then move
    write: (v, d) => {
      const pr = profileParams(v);
      return Object.fromEntries(AGX_FIELDS.map((f) => [f, pr?.[f] ?? d[f]]));
    },
    enabled: (v) => v.tm_mode === TM_AGX,
  },
  // the tone mapper: AgX, which new raw photos get, sigmoid on photos started
  // under it, or none (TM_NONE) on already tone-mapped formats (JPEG/TIFF/PNG)
  // or photos using an unmapped darktable tone mapper.
  // Whites moves the top end: sigmoid's white target, AgX's shoulder power
  // plus brilliance, or color balance rgb's highlights brilliance alone
  // (matching masks) when no tone mapper runs.
  {
    op: "sigmoid", keepOn: false,
    controls: ["whites", "tm_mode"],
    fields: ["display_white_target"],
    read: (p, d) => ({ tm_mode: TM_SIGMOID,
                       whites: (100 * Math.log2(p.display_white_target / d.display_white_target)) / WHITES_STOPS }),
    write: (v, d) => ({ display_white_target: d.display_white_target * 2 ** ((v.whites / 100) * WHITES_STOPS) }),
    enabled: (v) => v.tm_mode === TM_SIGMOID,
  },
  {
    op: "agx", keepOn: false,
    controls: ["whites", "tm_mode"],
    fields: ["curve_shoulder_power"],
    read: (p, d, _c, v) => ({ tm_mode: TM_AGX,
                              whites: 100 * Math.log2(p.curve_shoulder_power / agxBase("curve_shoulder_power", v, d)) }),
    write: (v, d) => ({ curve_shoulder_power: agxBase("curve_shoulder_power", v, d) * 2 ** (v.whites / 100) }),
    enabled: (v) => v.tm_mode === TM_AGX,
  },
  // Whites on color balance rgb: on AgX, Highlight Brilliance percent of its
  // brilliance share; when no tone mapper runs (TM_NONE), the full mask-scale
  // highlights brilliance (LOCAL_WHITES_BRILLIANCE) alone
  {
    op: "colorbalancergb", keepOn: false,
    controls: ["whites", "whites_brilliance"],
    fields: ["brilliance_highlights"],
    read: (p, _d, _c, v) => {
      if (v?.tm_mode === TM_NONE || v?.tm_mode === undefined) {
        return { whites: p.brilliance_highlights / LOCAL_WHITES_BRILLIANCE, whites_brilliance: 100 };
      }
      const whites = v.whites ?? 0;
      const share = v.tm_mode === TM_AGX && Math.abs(whites) > 1e-6
        ? (100 * p.brilliance_highlights) / (whites * WHITES_BRILLIANCE) : 100;
      return { whites, whites_brilliance: Math.min(Math.max(share, 0), WHITES_BRILLIANCE_MAX) };
    },
    write: (v) => ({
      brilliance_highlights: v.tm_mode === TM_NONE
        ? v.whites * LOCAL_WHITES_BRILLIANCE
        : (v.whites * WHITES_BRILLIANCE * (v.whites_brilliance ?? 100)) / 100,
    }),
    active: (v) => v.tm_mode === TM_AGX || v.tm_mode === TM_NONE,
    enabled: (v) => v.whites !== 0,
  },
  // Contrast, Blacks and Saturation on the tone mapper, the modules the AgX
  // workflow sets them with; sigmoid has no saturation
  chosen({
    op: "sigmoid", keepOn: false,
    controls: ["contrast", "tm_mode"],
    fields: ["middle_grey_contrast"],
    read: (p, d) => ({ tm_mode: TM_SIGMOID,
                       contrast: (100 * Math.log2(p.middle_grey_contrast / d.middle_grey_contrast)) / SIGMOID_CONTRAST_STOPS }),
    write: (v, d) => ({ middle_grey_contrast: d.middle_grey_contrast * 2 ** ((v.contrast / 100) * SIGMOID_CONTRAST_STOPS) }),
    enabled: (v) => v.tm_mode === TM_SIGMOID,
  }, "mod_contrast", MOD_TM, { active: (v) => v.mod_contrast === MOD_TM && v.tm_mode === TM_SIGMOID }),
  chosen({
    op: "agx", keepOn: false,
    controls: ["contrast", "tm_mode"],
    fields: ["curve_contrast_around_pivot"],
    read: (p, d, _c, v) => ({ tm_mode: TM_AGX,
      contrast: (100 * Math.log2(p.curve_contrast_around_pivot / agxBase("curve_contrast_around_pivot", v, d)))
        / AGX_CONTRAST_STOPS }),
    write: (v, d) => ({ curve_contrast_around_pivot:
      agxBase("curve_contrast_around_pivot", v, d) * 2 ** ((v.contrast / 100) * AGX_CONTRAST_STOPS) }),
    enabled: (v) => v.tm_mode === TM_AGX,
  }, "mod_contrast", MOD_TM, { active: (v) => v.mod_contrast === MOD_TM && v.tm_mode === TM_AGX }),
  chosen({
    op: "sigmoid", keepOn: false,
    controls: ["blacks", "tm_mode"],
    fields: ["display_black_target"],
    read: (p, d) => ({ tm_mode: TM_SIGMOID, blacks: sigmoidBlackRead(p.display_black_target, d.display_black_target) }),
    write: (v, d) => ({ display_black_target: sigmoidBlackWrite(v.blacks, d.display_black_target) }),
    enabled: (v) => v.tm_mode === TM_SIGMOID,
  }, "mod_blacks", MOD_TM, { active: (v) => v.mod_blacks === MOD_TM && v.tm_mode === TM_SIGMOID }),
  chosen({
    op: "agx", keepOn: false,
    controls: ["blacks", "tm_mode"],
    fields: ["look_lift"],
    read: (p, d, _c, v) => ({ tm_mode: TM_AGX, blacks: (100 * (p.look_lift - agxBase("look_lift", v, d))) / AGX_LIFT }),
    write: (v, d) => ({ look_lift: agxBase("look_lift", v, d) + (AGX_LIFT * v.blacks) / 100 }),
    enabled: (v) => v.tm_mode === TM_AGX,
  }, "mod_blacks", MOD_TM, { active: (v) => v.mod_blacks === MOD_TM && v.tm_mode === TM_AGX }),
  // AgX's saturation, from gray to twice the profile's, as Lightroom's -100..+100
  chosen({
    op: "agx", keepOn: false,
    controls: ["saturation", "tm_mode"],
    fields: ["look_saturation"],
    read: (p, d, _c, v) => ({ tm_mode: TM_AGX, saturation: (p.look_saturation / agxBase("look_saturation", v, d) - 1) * 100 }),
    write: (v, d) => ({ look_saturation: agxBase("look_saturation", v, d) * (1 + v.saturation / 100) }),
    enabled: (v) => v.tm_mode === TM_AGX,
  }, "mod_saturation", MOD_TM, { active: (v) => v.mod_saturation === MOD_TM && v.tm_mode === TM_AGX }),
  // AgX's black and white relative exposure, set by Auto from darktable's
  // "auto tune levels" (the engine's agx_auto). the pivot keeps its
  // exposure inside the new range, as agx.c's _update_pivot_x does
  {
    op: "agx", keepOn: false,
    controls: ["agx_black", "agx_white", "tm_mode"],
    fields: ["range_black_relative_ev", "range_white_relative_ev", "curve_pivot_x"],
    read: (p) => ({ tm_mode: TM_AGX, agx_black: p.range_black_relative_ev, agx_white: p.range_white_relative_ev }),
    write: (v, d) => {
      const pivot = agxBase("range_black_relative_ev", v, d) + agxBase("curve_pivot_x", v, d)
        * (agxBase("range_white_relative_ev", v, d) - agxBase("range_black_relative_ev", v, d));
      const at = Math.min(Math.max(pivot, v.agx_black), v.agx_white);
      return { range_black_relative_ev: v.agx_black, range_white_relative_ev: v.agx_white,
               curve_pivot_x: (at - v.agx_black) / (v.agx_white - v.agx_black) };
    },
    enabled: (v) => v.tm_mode === TM_AGX,
  },
  {
    op: "diffuse", keepOn: false, choice: { control: "mod_texture", value: 0 },
    controls: ["texture", "mod_texture"],
    fields: [...Object.keys(TEXTURE_SPEEDS), ...Object.keys(TEXTURE_FIXED)],
    read: (p) => ({ texture: textureRead(p), mod_texture: 0 }),
    write: (v) => textureWrite(v.texture),
  },
  chosen(clarityMap("clarity"), "mod_clarity", 0),
  chosen(detailMap("detail_clarity", false), "mod_clarity", 1),
  chosen(detailMap("detail_texture", true), "mod_texture", 1),
  linear("hazeremoval", false, [{ id: "dehaze", field: "strength", scale: 0.01, base: 0 }]),

  {
    // the curve is either parametric (Lightroom's region sliders) or a point
    // curve; tc_mode says which. a curve that is not one of the parametric
    // ones, drawn in darktable for instance, opens as points
    op: "tonecurve", keepOn: false,
    controls: ["tc_mode", "tc_highlights", "tc_lights", "tc_darks", "tc_shadows", "tc_midtones", "tc_split1",
               "tc_split2", "tc_split3", "tc_pn", ...POINT_IDS],
    fields: nodeFields(),
    read: (p): Values => {
      const c = readCurve(p);
      // every control gets a value, the other mode's at neutral. a flat
      // curve opens as points, the default mode
      if (c && [c.highlights, c.lights, c.darks, c.shadows, c.midtones].some((x) => x !== 0)) return { tc_mode: 0, tc_highlights: c.highlights, tc_lights: c.lights, tc_darks: c.darks,
                      tc_shadows: c.shadows, tc_midtones: c.midtones, tc_split1: c.split1, tc_split2: c.split2,
                      tc_split3: c.split3, ...LINEAR };
      return { tc_mode: 1, tc_highlights: 0, tc_lights: 0, tc_darks: 0, tc_shadows: 0, tc_midtones: 0,
               tc_split1: 25, tc_split2: 50, tc_split3: 75, ...pointValues(paramsToPoints(p)) };
    },
    write: (v) => v.tc_mode === 1 ? pointsToParams(pointsOf(v)) : writeCurve(parametricOf(v)),
    enabled: (v) => v.tc_mode === 1 ? !isIdentity(pointsOf(v))
      : [v.tc_highlights, v.tc_lights, v.tc_darks, v.tc_shadows, v.tc_midtones].some((x) => x !== 0),
  },

  // Black & White's two modules: color calibration's gray, which runs after
  // the color equalizer, or the color equalizer desaturating every band.
  // both are read ahead of the color equalizer's own map, which needs to
  // know whether its brightness is the B&W Mix
  {
    op: "channelmixerrgb#bw", keepOn: false, choice: { control: "mod_bw", value: MOD_BW_CALIBRATION },
    after: "colorequal",
    controls: ["bw_mode", "mod_bw"],
    fields: Object.keys(BW_FIELDS),
    read: () => ({ bw_mode: 1, mod_bw: MOD_BW_CALIBRATION }),
    write: () => BW_FIELDS,
    enabled: (v) => v.bw_mode === 1,
  },
  {
    // the color equalizer's own black and white: the map only marks it as
    // the photo's, the color equalizer's map below doing the work
    op: "colorequal", keepOn: false, choice: { control: "mod_bw", value: MOD_BW_EQUALIZER },
    controls: ["mod_bw"],
    fields: [],
    read: (p) => ({ mod_bw: MOD_BW_EQUALIZER, ...(desaturated(p) ? { bw_mode: 1 } : {}) }),
    write: () => ({}),
    enabled: () => false,
  },
  {
    // HSL in color; in black and white the B&W Mix sets how light each hue
    // renders in gray, as Lightroom's treatment does. under color
    // calibration's gray the bands keep their color for it; under the color
    // equalizer's own, every band's saturation goes to 0, and an image whose
    // bands are all desaturated reads as black and white
    op: "colorequal", keepOn: false,
    controls: ["bw_mode", ...HSL_IDS, ...BW_IDS],
    fields: BANDS.flatMap(([b]) => [`hue_${b}`, `sat_${b}`, `bright_${b}`]),
    read: (p, _d, _c, v): Values => {
      const zero = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, 0]));
      if (!desaturated(p) && v?.bw_mode !== 1) return { bw_mode: 0, ...readHSL("hsl", p), ...zero(BW_IDS) };
      const mix = nodesOf(p, "bright", 1);
      return { bw_mode: 1, ...zero(HSL_IDS),
               ...Object.fromEntries(BW_IDS.map((id, k) => [id, BW_SCALE * Math.log2(Math.max(1e-3, 1 + mix[k]))])) };
    },
    write: (v) => v.bw_mode === 1
      ? Object.fromEntries([
          ...BANDS.flatMap(([b]) => [[`hue_${b}`, 0], [`sat_${b}`, v.mod_bw === MOD_BW_EQUALIZER ? 0 : 1]]),
          ...fieldsOf("bright", 1, BW_IDS.map((id) => 2 ** (v[id] / BW_SCALE) - 1))])
      : writeHSL("hsl", v),
    enabled: (v) => v.bw_mode === 1 ? v.mod_bw === MOD_BW_EQUALIZER || BW_IDS.some((id) => v[id] !== 0)
      : HSL_IDS.some((id) => v[id] !== 0),
  },

  {
    // the Zone System's placement (zones.ts): a tone equalizer on the black
    // and white image ahead of the mask anchor, its nodes on zones II-X, as a
    // plain luminance curve (no detail preservation, the RGB average, which
    // on gray is the luminance)
    // after the color equalizer and color calibration's gray, which may
    // each come last
    op: PLACEMENT_OP, keepOn: false, after: "colorequal,channelmixerrgb#bw", before: "colorbalancergb",
    controls: placeIds,
    fields: [...PLACE_FIELDS, "method", "details", "exposure_boost"],
    read: (p) => Object.fromEntries(placeIds.map((id, i) => [id, p[PLACE_FIELDS[i]]])),
    write: (v) => ({
      ...Object.fromEntries(PLACE_FIELDS.map((f, i) => [f, v[placeIds[i]] ?? 0])),
      method: 0, details: 0, exposure_boost: PLACE_BOOST,
    }),
  },
  {
    op: "colorbalancergb#profile", keepOn: false,
    controls: ["profile"],
    fields: [...PROFILE_FIELDS],
    read: (p) => ({ profile: PROFILES.find((pr) =>
      PROFILE_FIELDS.every((f, i) => Math.abs(p[f] - pr.params[i]) < 1e-4))?.value ?? 0 }),
    write: (v) => {
      const pr = PROFILES.find((x) => x.value === v.profile);
      return Object.fromEntries(PROFILE_FIELDS.map((f, i) => [f, pr ? pr.params[i] : 0]));
    },
    enabled: (v) => PROFILES.some((p) => p.value === v.profile),
  },
  linear("colorbalancergb", false, gradingFields("cg")),

  {
    // diffuse or sharpen on an instance of its own, from darktable's
    // "sharpness | normal" preset: Amount is its iterations, 0 switching it
    // off; Radius its radius span, Sensitivity its edge sensitivity
    op: "diffuse#sharpen", keepOn: false, choice: { control: "mod_sharpening", value: MOD_DIFFUSE },
    // Masking keeps it to the raw's edges: darktable's details threshold
    // (the engine's blend.details), positive for detailed areas
    controls: ["sharp_amount", "sharp_radius", "sharp_sensitivity", "sharp_masking", "mod_sharpening"],
    fields: [...Object.keys(SHARPEN_FIXED), "iterations", "radius", "regularization", BLEND_DETAILS],
    read: (p) => ({ mod_sharpening: MOD_DIFFUSE, sharp_amount: p.iterations, sharp_radius: p.radius,
                    sharp_sensitivity: p.regularization, sharp_masking: p[BLEND_DETAILS] * 100 }),
    write: (v) => ({ ...SHARPEN_FIXED, iterations: Math.max(1, v.sharp_amount), radius: v.sharp_radius,
                     regularization: v.sharp_sensitivity, [BLEND_DETAILS]: v.sharp_masking / 100 }),
    enabled: (v) => v.sharp_amount > 0,
  },
  {
    // Sharpening on darktable's sharpen instead, the first instance, as
    // Immage's edits before diffuse used it. Masking as above
    op: "sharpen", keepOn: false, choice: { control: "mod_sharpening", value: MOD_SHARPEN },
    controls: ["usm_amount", "usm_radius", "usm_threshold", "sharp_masking", "mod_sharpening"],
    fields: ["amount", "radius", "threshold", BLEND_DETAILS],
    read: (p) => ({ mod_sharpening: MOD_SHARPEN, usm_amount: p.amount * USM_AMOUNT, usm_radius: p.radius,
                    usm_threshold: p.threshold * USM_THRESHOLD, sharp_masking: p[BLEND_DETAILS] * 100 }),
    write: (v) => ({ amount: v.usm_amount / USM_AMOUNT, radius: v.usm_radius, threshold: v.usm_threshold / USM_THRESHOLD,
                     [BLEND_DETAILS]: v.sharp_masking / 100 }),
    enabled: (v) => v.usm_amount > 0,
  },
  {
    // darktable's capture sharpening, in demosaic: it takes back the blur of
    // the lens and the sensor's filters before anything else runs. radius
    // and contrast threshold stay the photo's defaults, the threshold set
    // for its ISO and resolution by demosaic's reload_defaults(). a radius
    // of 0 would ask darktable to measure one, but only while the photo is
    // unedited (demosaic.c's autotune), so it is left at 0.5
    // the method too: a method of the other sensor type (a paste, a preset)
    // is written as the photo's default, which darktable would otherwise
    // put in its place in commit_params without saying so
    op: "demosaic", keepOn: true,
    controls: ["capture", "demosaic_method"],
    fields: ["cs_enabled", "demosaicing_method"],
    read: (p) => ({ capture: p.cs_enabled ? 1 : 0, demosaic_method: p.demosaicing_method }),
    write: (v, defaults, ctx) => ({
      cs_enabled: v.capture,
      demosaicing_method: methodFits(v.demosaic_method, ctx) ? v.demosaic_method : defaults.demosaicing_method,
    }),
  },
  {
    // in darktable's default Y0U0V0 mode each wavelet band's threshold is
    // scaled by 4 force², luma by curve Y0 and chroma by U0V0, the force
    // 0.5 at its default. Luminance and Color each set their own curve flat,
    // 50 at darktable's default and 100 at twice it, under strength 1. an
    // edit made when one slider drove strength reads back as both at it.
    // Detail keeps it off the raw's edges and texture: the details
    // threshold, negative for flat areas
    op: "denoiseprofile", keepOn: false,
    controls: ["nr_luminance", "nr_color", "nr_detail"],
    fields: ["strength", ...NR_BANDS.map((k) => `y[${NR_Y0}][${k}]`), ...NR_BANDS.map((k) => `y[${NR_U0V0}][${k}]`),
             BLEND_DETAILS],
    read: (p) => ({ nr_luminance: nrRead(p, NR_Y0), nr_color: nrRead(p, NR_U0V0),
                    nr_detail: Math.max(0, -p[BLEND_DETAILS] * 100) }),
    write: (v) => ({
      strength: 1,
      [BLEND_DETAILS]: -v.nr_detail / 100,
      ...Object.fromEntries(NR_BANDS.map((k) => [`y[${NR_Y0}][${k}]`, nrForce(v.nr_luminance)])),
      ...Object.fromEntries(NR_BANDS.map((k) => [`y[${NR_U0V0}][${k}]`, nrForce(v.nr_color)])),
    }),
    enabled: (v) => v.nr_luminance > 0 || v.nr_color > 0,
  },
  {
    // on with its switch; Amount and Detail are the module's own 0-100
    op: "aidenoise", keepOn: false,
    controls: ["aidn_on", "aidn_amount", "aidn_detail"],
    fields: ["amount", "detail"],
    read: (p) => ({ aidn_on: 1, aidn_amount: p.amount, aidn_detail: p.detail }),
    write: (v) => ({ amount: v.aidn_amount, detail: v.aidn_detail }),
    enabled: (v) => v.aidn_on === 1,
  },
  COLOR_NOISE,
  {
    op: "lens", keepOn: false,
    controls: ["lens_profile", "lens_ca", "lens_pick", "lens_method"],
    // lens_pick is the engine's own field: 0 for the lens matched from the
    // EXIF, else the hash of the Lensfun lens chosen in its place
    fields: ["modify_flags", "has_been_set", "lens_pick", "method", "lens_lensfun"],
    // flags: TCA 1, vignetting 2, distortion 4 (lens.cc). until has_been_set,
    // commit_params ignores the params for the defaults, as darktable's GUI
    // sets it on the first change. a lens module never set keeps darktable's
    // embedded default for a photo with correction data, but Immage prefers
    // the Lensfun profile when the database has one: Simple reads that as the
    // method, so its first write carries it. a module already set keeps the
    // method it stores, and an enabled one that was never set shows what it
    // renders (the defaults object is the photo's untouched module). embedded
    // metadata has no use for a database lens, so choosing it puts the pick
    // back to Auto
    read: (p, defaults) => ({ lens_profile: 1, lens_ca: p.modify_flags & 1 ? 1 : 0, lens_pick: p.lens_pick,
                              lens_method: lensMethodRead(p, p === defaults) }),
    write: (v) => ({ modify_flags: v.lens_ca ? 7 : 6, has_been_set: 1,
                     lens_pick: v.lens_method === LENS_EMBEDDED ? 0 : v.lens_pick,
                     ...(v.lens_method === undefined ? {} : { method: v.lens_method }) }),
    enabled: (v) => v.lens_profile === 1,
  },
  {
    op: "cacorrectrgb", keepOn: false,
    controls: ["defringe_amount", "defringe_radius"],
    fields: ["strength", "radius"],
    read: (p) => ({ defringe_amount: p.strength * 25, defringe_radius: p.radius }),
    write: (v) => ({ strength: v.defringe_amount / 25, radius: v.defringe_radius }),
    enabled: (v) => v.defringe_amount > 0,
  },
  {
    op: "hotpixels", keepOn: false,
    controls: ["hp_enable", "hp_strength", "hp_threshold"],
    fields: ["strength", "threshold"],
    read: (p) => ({ hp_enable: 1, hp_strength: p.strength * 100, hp_threshold: p.threshold * 100 }),
    write: (v) => ({ strength: v.hp_strength / 100, threshold: v.hp_threshold / 100 }),
    enabled: (v) => v.hp_enable === 1,
  },
  {
    op: "colorin", keepOn: true,
    controls: ["neg_input_profile", "neg_working_profile"],
    fields: ["input_profile", "working_profile"],
    read: (p) => ({ neg_input_profile: p.input_profile, neg_working_profile: p.working_profile }),
    write: (v) => ({ input_profile: v.neg_input_profile, working_profile: v.neg_working_profile }),
    enabled: () => true,
  },
  // the Negative panel's film negative conversion (NegativePanel.tsx,
  // negadoctor.ts); a converted photo has the modules of NEG_OFF off
  {
    op: "negadoctor", keepOn: false,
    controls: ["neg_on", "neg_film", ...NEG_RGB.flatMap((k) => ["r", "g", "b"].map((c) => `neg_${k}_${c}`)),
               "neg_dmax", "neg_offset", "neg_black", "neg_grade", "neg_gloss", "neg_exposure"],
    fields: ["film_stock", ...NEG_RGB.flatMap((k) => [0, 1, 2].map((i) => `${NEG_FIELD[k]}[${i}]`)),
             "D_max", "offset", "black", "gamma", "soft_clip", "exposure"],
    read: (p) => ({
      neg_on: 1, neg_film: p.film_stock,
      ...Object.fromEntries(NEG_RGB.flatMap((k) => ["r", "g", "b"].map((c, i) => [`neg_${k}_${c}`, p[`${NEG_FIELD[k]}[${i}]`]]))),
      neg_dmax: p.D_max, neg_offset: p.offset, neg_black: p.black, neg_grade: p.gamma, neg_gloss: p.soft_clip,
      neg_exposure: Math.log2(p.exposure),
    }),
    write: (v) => ({
      film_stock: v.neg_film,
      ...Object.fromEntries(NEG_RGB.flatMap((k) => ["r", "g", "b"].map((c, i) => [`${NEG_FIELD[k]}[${i}]`, v[`neg_${k}_${c}`]]))),
      D_max: v.neg_dmax, offset: v.neg_offset, black: v.neg_black, gamma: v.neg_grade, soft_clip: v.neg_gloss,
      exposure: 2 ** v.neg_exposure,
    }),
    enabled: (v) => v.neg_on === 1,
  },
  // the Negative panel's white balance (Adjust): a second color calibration
  // placed after negadoctor, so it adapts the positive, as a mask's does
  // (localMaps). the one ahead of negadoctor is off on a converted negative
  // (NEG_OFF). on only while the photo is converted; turning the conversion
  // off keeps the settings, switched off (`gate`, Session.conversionChanged)
  {
    op: "channelmixerrgb#negative", keepOn: false, after: "negadoctor", gate: "neg_on",
    controls: ["neg_temp", "neg_tint"],
    fields: ["illuminant", "x", "y"],
    read: (p) => {
      if (p.illuminant !== ILLUMINANT_CUSTOM) return { neg_temp: 0, neg_tint: 0 };
      const wb = readLocalIlluminant(p.x, p.y);
      return { neg_temp: wb.temp, neg_tint: wb.tint };
    },
    write: (v) => {
      const [x, y] = localIlluminant(v.neg_temp, v.neg_tint);
      return { illuminant: ILLUMINANT_CUSTOM, x, y };
    },
    enabled: (v) => v.neg_on === 1 && (v.neg_temp !== 0 || v.neg_tint !== 0),
  },
  // the Negative panel's Dehaze (Adjust): a haze removal instance after the
  // white balance's, so it estimates the haze on the balanced print. the one
  // ahead of negadoctor would work on the film (NEG_OFF). on only while the
  // photo is converted; turning the conversion off keeps the setting,
  // switched off (`gate`). `after` lists the white balance first, so the
  // order is the same whichever instance the photo gets first
  {
    op: "hazeremoval#negative", keepOn: false, after: "channelmixerrgb#negative,negadoctor", gate: "neg_on",
    controls: ["neg_dehaze"],
    fields: ["strength"],
    read: (p) => ({ neg_dehaze: p.strength / 0.01 }),
    write: (v): Params => ({ strength: v.neg_dehaze * 0.01 }),
    enabled: (v) => v.neg_on === 1 && v.neg_dehaze !== 0,
  },
  // the Negative panel's Whites (Adjust): highlights brilliance at the mask's
  // scale on a color balance rgb instance of its own, after the white
  // balance's, as a converted negative has no tone mapper for Basic's Whites.
  // the instance is separate so Basic's Whites keeps its own module and
  // setting. on only while the photo is converted; turning the conversion
  // off keeps the setting, switched off (`gate`)
  {
    op: "colorbalancergb#negative", keepOn: false, after: "hazeremoval#negative,channelmixerrgb#negative,negadoctor",
    gate: "neg_on",
    controls: ["neg_whites"],
    fields: ["brilliance_highlights"],
    read: (p) => ({ neg_whites: p.brilliance_highlights / LOCAL_WHITES_BRILLIANCE }),
    write: (v): Params => ({ brilliance_highlights: v.neg_whites * LOCAL_WHITES_BRILLIANCE }),
    enabled: (v) => v.neg_on === 1 && v.neg_whites !== 0,
  },
  // the Film Simulation panel's spektrafilm (FilmPanel.tsx, spektrafilm.ts),
  // each control one param; a simulated photo has the modules of SF_OFF off
  {
    op: "spektrafilm", keepOn: false,
    controls: ["sf_on", ...SF_FIELDS.map((x) => sfId(x.field))],
    fields: SF_FIELDS.map((x) => x.field),
    read: (p) => ({ sf_on: 1, ...Object.fromEntries(SF_FIELDS.map((x) => [sfId(x.field), p[x.field]])) }),
    write: (v) => Object.fromEntries(SF_FIELDS.map((x) => [x.field, v[sfId(x.field)]])),
    enabled: (v) => v.sf_on === 1,
  },
  // Read the pack identity even when Film Simulation is off.
  {
    op: "spektrafilm", keepOn: false, gate: "sf_on",
    controls: SF_PACK_FIELDS.map(sfId), fields: [...SF_PACK_FIELDS],
    read: filmPackValues,
    write: (v) => Object.fromEntries(SF_PACK_FIELDS.map((field) => [field, v[sfId(field)]])),
    enabled: () => false,
  },
  transformMap,
  flipMap,
  cropMap,
  rgbcurveMap,
  vignetteMap,
  grainMap,
  // read last: the anchors, then the maps that take the position they give
  ...lookMaps,
  // the record first, then the maps that read the values it gave
  ...moodMaps,
];

// a converted negative turns these off: modules ahead of negadoctor that
// would change the negative it inverts (color calibration's adaptation is
// a 3x3 matrix, which the film base cannot divide out; the tone equalizer
// works on scene light), and the tone mappers, whose part negadoctor's
// print takes, and the Look pad's, made for a positive. the photo keeps
// their settings for when it is turned back
export const NEG_OFF = new Set(["channelmixerrgb", "exposure", "exposure#compensation", "toneequal",
                                "hazeremoval", "agx", "sigmoid", ...LOOK_OPS]);
// tone mappers a photo from darktable may have, which no map covers
export const NEG_OFF_UNMAPPED = new Set(["filmicrgb", "basecurve"]);
// Basic's sliders on those modules, greyed on a negative; Contrast,
// Saturation, Highlights and Shadows move to modules after it (NEG_CHOICES)
export const NEG_GREYED = new Set(["exposure", "blacks", "profile", "look_x", "look_y", "look_strength"]);
// Basic's Temp, Tint, Whites and Dehaze edit the negative's own controls while the photo is
// converted (the Negative panel's Adjust step): same labels, the negative control's range and format
export const NEG_ROUTED: Record<string, string> = { temp: "neg_temp", tint: "neg_tint", whites: "neg_whites",
                                                    dehaze: "neg_dehaze" };

// a film simulation turns off the tone mappers, whose part spektrafilm's
// print and scan take; exposure and color calibration stay, as the film
// needs its middle gray placed (darktable's spektrafilm workflow)
export const SF_OFF = new Set(["agx", "sigmoid"]);
export const SF_OFF_UNMAPPED = NEG_OFF_UNMAPPED;
// Basic's sliders on the tone mappers alone, greyed while it is on;
// Contrast, Saturation and Blacks move to modules after it (SF_CHOICES)
export const SF_GREYED = new Set(["whites", "profile"]);
// the tools a film simulation runs on modules other than the tone mapper
export const SF_CHOICES: Record<string, number> = { mod_contrast: MOD_CBRGB, mod_saturation: MOD_CBRGB,
                                                    mod_blacks: MOD_EXPOSURE };

// a photo's conversion, which turns other modules off while its switch is
// on and keeps their settings for when it is turned back: a converted
// negative, or a film simulation (engine main.c, _held_for_mode())
export type Conversion = { flag: string; op: string; off: Set<string>; unmapped: Set<string>;
                           choices: Record<string, number>; greyed: Set<string> };
export const CONVERSIONS: Conversion[] = [
  { flag: "neg_on", op: "negadoctor", off: NEG_OFF, unmapped: NEG_OFF_UNMAPPED, choices: NEG_CHOICES,
    greyed: NEG_GREYED },
  { flag: "sf_on", op: "spektrafilm", off: SF_OFF, unmapped: SF_OFF_UNMAPPED, choices: SF_CHOICES,
    greyed: SF_GREYED },
];
export const conversionsOn = (v: Values) => CONVERSIONS.filter((c) => v[c.flag] === 1);
// AgX renders: the tone mapper is AgX and no film simulation or negative
// has turned it off, as they do (SF_OFF, NEG_OFF)
export const agxRuns = (v: Values) => v.tm_mode === 1 && !conversionsOn(v).some((c) => c.off.has("agx"));
// the module a conversion that is on runs a tool on, whatever the photo holds
export const forcedChoice = (v: Values, control: string): number | undefined =>
  conversionsOn(v).find((c) => control in c.choices)?.choices[control];

// --------------------------------------------------------------- the panels

// Lens Corrections' Demosaic: darktable's methods for the photo's sensor
// (demosaic.c), its default first as reload_defaults() picks it. dual,
// passthrough and debug methods are Advanced's; a photo holding one shows it
// by name until another is chosen
const XTRANS_METHODS: [string, number][] = [
  ["Markesteijn 1-pass", 1025], ["Markesteijn 3-pass", 1026], ["Frequency domain chroma", 1028], ["VNG", 1024],
];
const BAYER_METHODS: [string, number][] = [
  ["RCD", 5], ["AMaZE", 1], ["LMMSE", 6], ["PPG", 0], ["VNG4", 2],
];
const OTHER_METHODS: [string, number][] = [
  ["RCD (dual)", 2053], ["AMaZE (dual)", 2049], ["Markesteijn 3-pass (dual)", 3074],
  ["Passthrough (monochrome)", 3], ["Photosite color (debug)", 4], ["Passthrough (monochrome)", 1027],
  ["Photosite color (debug)", 1029], ["Monochrome", 7],
];
const methodName = (v: number) =>
  [...XTRANS_METHODS, ...BAYER_METHODS, ...OTHER_METHODS].find(([, m]) => m === v)?.[0];
const demosaicLabel = (v: number) => methodName(v) ?? String(v);
// bayer4 and monochrome raws have one method, which darktable sets itself
const methodFits = (v: number, ctx: ImageContext) =>
  ctx.sensor === "xtrans" ? (v & 1024) !== 0 : ctx.sensor === "bayer" ? (v & 1024) === 0 : true;
function demosaicOptions(ctx: ImageContext, value: number): [string, number][] {
  if (!ctx.sensor) return [["Not a raw", value]];
  const list = ctx.sensor === "xtrans" ? XTRANS_METHODS : ctx.sensor === "bayer" ? BAYER_METHODS : [];
  return list.some(([, m]) => m === value) ? list
    : [...list, [`${methodName(value) ?? "Custom"}${list.length ? " (Advanced)" : ""}`, value]];
}

const LENS_EMBEDDED = 0;
const LENS_LENSFUN = 1;
export const lensMethodRead = (p: Params, untouched: boolean) =>
  untouched && !p.has_been_set && p.method === LENS_EMBEDDED && p.lens_lensfun ? LENS_LENSFUN : p.method;
const LENS_METHODS: [string, number][] = [["Embedded metadata", 0], ["Lensfun database", 1]];
const lensMethodLabel = (v: number) => LENS_METHODS.find(([, m]) => m === v)?.[0] ?? "Manual vignette only";
const lensMethodOptions = (_ctx: ImageContext, value: number): [string, number][] =>
  value === 2 ? [...LENS_METHODS, ["Manual vignette only", 2]] : LENS_METHODS;

export const panels: Panel[] = [
  {
    id: "basic", title: "Basic",
    sections: [
      {
        title: "Profile",
        controls: [{ id: "profile", label: "Profile", kind: "choice", min: 0, max: 99999, step: 1,
                     neutral: AGX_PROFILE_DEFAULT, inline: true, menu: true, options: PROFILE_OPTIONS,
                     optionGroups: PROFILE_GROUPS, loadPreset: true, format: profileLabel }],
      },
      {
        title: "Treatment",
        controls: [{ id: "bw_mode", label: "Treatment", kind: "choice", min: 0, max: 1, step: 1, neutral: 0, inline: true,
                     options: [["Color", 0], ["Black & White", 1]], optionLabels: { 1: "B&W" },
                     optionIcons: { 0: Sun, 1: Contrast },
                     format: (v) => (v ? "Black & White" : "Color") }],
      },
      {
        // the Look pad (LookPad.tsx) draws both; look_y has no row of its own
        title: "Look",
        // Strength, under the pad: how far the whole pad reaches
        controls: [lr("look_x", "Soft / Sharp"), lr("look_y", "Dark / Bright"),
                   { id: "look_strength", label: "Strength", min: STRENGTH_MIN, max: STRENGTH_MAX, step: 5, neutral: 100,
                     format: (v) => `${Math.round(v)}%` }],
      },
      {
        title: "White Balance",
        controls: [
          tempControl,
          { id: "tint", label: "Tint", min: -150, max: 150, step: 1, format: signed(0),
            track: "linear-gradient(90deg, #5fb85f, #e0e0e0, #c45fc4)" },
        ],
      },
      {
        title: "Tone",
        controls: [
          { id: "exposure", label: "Exposure", min: -5, max: 5, step: 0.01, format: signed(2) },
          lr("contrast", "Contrast"),
          ...equalizerControls,
          lr("highlights", "Highlights"),
          lr("shadows", "Shadows"),
          lr("whites", "Whites"),
          // under Whites: Advanced, on AgX
          { id: "whites_brilliance", label: "Highlight Brilliance", min: 0, max: WHITES_BRILLIANCE_MAX, step: 1,
            neutral: 100, format: (v) => `${Math.round(v)}%`,
            note: "darktable: color balance rgb — brilliance highlights, the share Whites adds on AgX" },
          lr("blacks", "Blacks"),
        ],
      },
      {
        title: "Presence",
        controls: [
          lr("texture", "Texture"),
          ...detailControls("detail_texture", "Texture"),
          lr("clarity", "Clarity"),
          ...detailControls("detail_clarity", "Clarity"),
          lr("dehaze", "Dehaze"),
          lr("vibrance", "Vibrance", { track: GLOBAL_SAT_TRACK }),
          lr("saturation", "Saturation", { track: GLOBAL_SAT_TRACK }),
          ...satcurveControls,
        ],
      },
    ],
  },
  {
    id: "tonecurve", title: "Tone Curve", graph: "tonecurve",
    sections: [
      {
        title: "Region",
        // named as Basic's Tone sliders, light to dark. the ids keep
        // Lightroom's region names, which presets and copied settings hold:
        // tc_highlights is Whites, tc_lights Highlights, tc_darks Shadows
        // and tc_shadows Blacks
        controls: [
          lr("tc_highlights", "Whites", { neutral: 0 }),
          lr("tc_lights", "Highlights", { neutral: 0 }),
          lr("tc_midtones", "Midtones", { neutral: 0 }),
          lr("tc_darks", "Shadows", { neutral: 0 }),
          lr("tc_shadows", "Blacks", { neutral: 0 }),
        ],
      },
      {
        title: "Split Points",
        controls: [
          { id: "tc_split1", label: "Blacks / Shadows", min: 10, max: 40, step: 5, neutral: 25, format: plain(0) },
          { id: "tc_split2", label: "Shadows / Highlights", min: 30, max: 70, step: 5, neutral: 50, format: plain(0) },
          { id: "tc_split3", label: "Highlights / Whites", min: 60, max: 90, step: 5, neutral: 75, format: plain(0) },
        ],
      },
    ],
  },
  {
    id: "hsl", title: "HSL / Color", tabs: true, showIf: (v) => v.bw_mode !== 1,
    sections: HSL_TABS.map((t) => ({ title: t, controls: hslControls("hsl", t) })),
  },
  {
    id: "bw", title: "B&W Mix", advancedTitle: "B&W", showIf: (v) => v.bw_mode === 1,
    presets: BW_FILTERS.map(([label, swatch, mix]) => ({
      label, swatch, values: Object.fromEntries(BANDS.map(([b], k) => [`bw_${b}`, mix[k]])),
    })),
    sections: [{
      title: "Black & White Mix",
      controls: BANDS.map(([band, label, h]) =>
        lr(`bw_${band}`, label, { neutral: 0, track: `linear-gradient(90deg, #111, ${hsl(h, 65, 45)})` })),
    }],
  },
  // Immage's own module: zones and zone masks, drawn by ZoneSystem.tsx
  {
    // shown in its own right-hand mode (the rail's Zone System), not with the adjustments
    id: "zones", title: "Zone System", hidden: true, graph: "zones",
    // each zone's placement in EV, edited in ZoneSystem.tsx rather than as sliders
    sections: [{
      title: "Placement",
      controls: placeIds.map((id, i) => ({
        id, label: `Zone ${ROMAN[PLACE_FIRST + i]}`, min: -PLACE_MAX, max: PLACE_MAX, step: 0.01, neutral: 0,
        format: signed(2, " EV"),
      })),
    }],
  },
  {
    id: "colorgrading", title: "Color Grading", graph: "colorwheels",
    // Mood's section is the Mood tab (MoodPanel.tsx), never a list of sliders
    sections: [...RANGES.map(([r, title]) => ({ title, controls: gradingControls("cg", r) })),
               { title: "Mood", controls: moodControls }],
  },
  {
    id: "detail", title: "Detail",
    sections: [
      // noise first, then sharpening: top down, as a photo is edited.
      //
      // darktable's aidenoise module, ahead of demosaic: it mixes in the
      // photo's prepared plane (aidenoiseQueue.ts). Detail gives back the
      // fine texture the network smoothed, without its noise. the status line
      // and the Denoise... button are App.tsx's denoiseTools; until the photo has
      // the edit there is only the button
      {
        title: "AI Denoise", tag: "AI",
        controls: [
          toggle("aidn_on", "Enable", 0),
          { id: "aidn_amount", label: "Amount", min: 0, max: 100, step: 1, neutral: 100, format: plain(0) },
          { id: "aidn_detail", label: "Detail", min: 0, max: 100, step: 1, neutral: 0, format: plain(0) },
          { id: "cn_amount", label: "Color noise", min: 0, max: 100, step: 1, neutral: 0, format: plain(0),
            note: "evens out the color blotches a denoise leaves" },
        ],
      },
      {
        title: "Profiled Denoise",
        controls: [
          { id: "nr_luminance", label: "Luminance", min: 0, max: 100, step: 1, neutral: 0, format: plain(0), optionPreview: "gray" },
          { id: "nr_color", label: "Color", min: 0, max: 100, step: 1, neutral: 0, format: plain(0) },
          { id: "nr_detail", label: "Detail", min: 0, max: 100, step: 1, neutral: 0, format: plain(0),
            rawOnly: true, optionPreview: "mask", note: "keeps edges and texture out of the noise reduction; ⌥-drag shows where it acts" },
        ],
      },
      {
        title: "Capture Sharpening",
        controls: [
          { ...toggle("capture", "Enable", 0), rawOnly: true,
            note: "restores the detail the lens and sensor soften, so less Sharpening is needed" },
        ],
      },
      {
        // each module's own sliders (MODULE_CHOICES); Masking is both's
        title: "Sharpening",
        controls: [
          { id: "usm_amount", label: "Amount", min: 0, max: 100, step: 1, neutral: 0,
            format: plain(0), optionPreview: "gray" },
          { id: "usm_radius", label: "Radius", min: 0.5, max: 3, step: 0.1, neutral: USM_RADIUS,
            format: plain(1, " px"), optionPreview: "gray" },
          { id: "usm_threshold", label: "Threshold", min: 0, max: 100, step: 1, neutral: 0.5 * USM_THRESHOLD,
            format: plain(0), optionPreview: "gray", note: "leaves differences smaller than this alone, such as noise" },
          { id: "sharp_amount", label: "Amount", min: 0, max: SHARPEN_MAX_ITERATIONS, step: 1, neutral: 0,
            format: plain(0), optionPreview: "gray" },
          { id: "sharp_radius", label: "Radius", min: 1, max: 12, step: 1, neutral: SHARPEN_RADIUS,
            format: plain(0, " px"), optionPreview: "gray" },
          { id: "sharp_sensitivity", label: "Sensitivity", min: 0, max: 4, step: 0.01,
            neutral: SHARPEN_SENSITIVITY, format: plain(2), optionPreview: "gray" },
          { id: "sharp_masking", label: "Masking", min: 0, max: 100, step: 1, neutral: 0, format: plain(0),
            rawOnly: true, optionPreview: "mask", note: "sharpens only the edges as it rises; ⌥-drag shows where" },
        ],
      },
    ],
  },
  {
    id: "lens", title: "Lens Corrections",
    sections: [
      {
        title: "Demosaic",
        controls: [
          { id: "demosaic_method", label: "Method", kind: "choice", menu: true, rawOnly: true,
            options: [], optionsFor: demosaicOptions, min: 0, max: 4095, step: 1, format: demosaicLabel,
            note: "how the raw's colors are filled in; the first is darktable's default for this sensor" },
        ],
      },
      {
        title: "Profile",
        controls: [
          { ...toggle("lens_profile", "Enable Profile Corrections", 0),
            note: "uses the lens darktable detects through lensfun" },
          // drawn by LensPicker, which lists the database's lenses
          { id: "lens_pick", label: "Lens", kind: "choice", options: [["Auto", 0]], menu: true, min: 0, max: 16777215,
            step: 1, neutral: 0, format: (v) => (v ? "chosen" : "auto"),
            note: "the lens whose profile corrects the photo; Auto uses the one the file names" },
          toggle("lens_ca", "Remove Chromatic Aberration", 1),
          // always shown, so the method in use is plain; a photo that
          // carries its own correction starts on embedded metadata in
          // darktable (the default method is the control's neutral)
          { id: "lens_method", label: "Correction method", kind: "choice", menu: true, options: [],
            optionsFor: lensMethodOptions, min: 0, max: 2, step: 1, format: lensMethodLabel,
            note: "the corrections the camera wrote into the file, or the Lensfun database's for the lens" },
        ],
      },
      {
        title: "Defringe",
        controls: [
          { id: "defringe_amount", label: "Amount", min: 0, max: 100, step: 1, neutral: 0,
            format: plain(0), note: "higher corrects more fringing but can wash out colors; zero switches correction off" },
          { id: "defringe_radius", label: "Radius", min: 1, max: 500, step: 1, neutral: 5,
            format: plain(0, " px"), note: "increase until the color fringes disappear" },
        ],
      },
      {
        // a pixel is hot when strength / 2 times it is above all four
        // neighbors of its color, and it is above threshold
        // (hotpixels.c). the sliders reset to darktable's 25 and 5
        title: "Hot Pixels",
        controls: [
          { ...toggle("hp_enable", "Remove Hot Pixels", 0), rawOnly: true,
            note: "for long exposures and high ISO" },
          { id: "hp_strength", label: "Strength", min: 0, max: 100, step: 1, format: plain(0), rawOnly: true },
          { id: "hp_threshold", label: "Threshold", min: 0, max: 100, step: 1, format: plain(0), rawOnly: true,
            note: "lower finds more hot pixels" },
        ],
      },
    ],
  },
  {
    id: "transform", title: "Transform",
    sections: [
      {
        title: "Manual",
        controls: [
          lr("tf_vertical", "Vertical", { neutral: 0 }),
          lr("tf_horizontal", "Horizontal", { neutral: 0 }),
          lr("tf_shear", "Shear", { neutral: 0 }),
          // Lightroom's crop Angle range, which the crop tool and Straighten share
          { id: "tf_rotate", label: "Rotate", min: -45, max: 45, step: 0.1, neutral: 0, format: signed(1, "°") },
          { ...lr("tf_aspect", "Aspect"), note: "darktable: rotate and perspective's aspect adjust, 0.5x to 2x" },
          { ...toggle("tf_constrain", "Constrain crop", 1), note: "automatically crop to avoid black edges" },
        ],
      },
    ],
  },
  // set by Crop's Upright buttons and Guided tool
  {
    id: "upright", title: "Upright", hidden: true,
    sections: [{
      title: "Upright",
      controls: [
        { id: "tf_upright", label: "Upright", min: 0, max: UPRIGHT_MODES.length - 1, step: 1, neutral: 0,
          format: (v) => UPRIGHT_MODES[v] ?? "Off" },
        // ashift's own range for its fit (ashift.c, ROTATION_RANGE_SOFT,
        // LENSSHIFT_RANGE_SOFT, and SHEAR_RANGE_SOFT)
        { id: "tf_base_r", label: "tf_base_r", min: -180, max: 180, step: 0.0001, neutral: 0, format: plain(4) },
        ...(["tf_base_v", "tf_base_h"] as const).map((id) => ({
          id, label: id, min: -2, max: 2, step: 0.00001, neutral: 0, format: plain(5) })),
        { id: "tf_base_s", label: "tf_base_s", min: -0.5, max: 0.5, step: 0.00001, neutral: 0, format: plain(5) },
        { id: "tf_gn", label: "tf_gn", min: 0, max: MAX_GUIDES, step: 1, neutral: 0, format: plain(0) },
        ...GUIDE_IDS.map((id) => ({ id, label: id, min: -1, max: 2, step: 0.00001, neutral: 0, format: plain(5) })),
      ],
    }],
  },
  {
    id: "effects", title: "Effects",
    sections: [
      {
        title: "Post-Crop Vignetting",
        controls: [
          lr("vig_amount", "Amount", { neutral: 0 }),
          { id: "vig_midpoint", label: "Midpoint", min: 0, max: 100, step: 1, neutral: 50, format: plain(0) },
          lr("vig_roundness", "Roundness", { neutral: 0 }),
          { id: "vig_feather", label: "Feather", min: 0, max: 100, step: 1, neutral: 50, format: plain(0) },
        ],
      },
      {
        title: "Grain", presets: GRAIN_PRESETS,
        controls: [
          { id: "grain_amount", label: "Amount", min: 0, max: 100, step: 1, neutral: 0, format: plain(0) },
          { id: "grain_size", label: "Size", min: 0, max: 100, step: 1, neutral: 25, format: plain(0) },
        ],
      },
    ],
  },
  {
    // the point curve's state, edited on the curve rather than with sliders
    id: "tonecurve-points", title: "Point Curve", hidden: true,
    sections: [{
      title: "Points",
      controls: [
        { id: "tc_mode", label: "mode", min: 0, max: 1, step: 1, neutral: 1, format: plain(0) },
        // the master curve's points, then each channel's
        ...(["rgb", ...CHANNELS] as const).flatMap((c) => {
          const pre = curvePrefix(c), lin = pointValues([[0, 0], [1, 1]], c);
          return [
            { id: `${pre}pn`, label: "points", min: 2, max: MAX_NODES, step: 1, neutral: 2, format: plain(0) },
            ...pointIds(pre).slice(1).map((id) => ({ id, label: id, min: 0, max: 1, step: 0.0001,
                                                     neutral: lin[id], format: plain(4) })),
          ];
        }),
      ],
    }],
  },
  {
    id: "crop", title: "Crop", hidden: true,
    sections: [{
      title: "Crop",
      controls: [
        ...(["crop_l", "crop_t"] as const).map((id) => ({
          id, label: id, min: 0, max: 1, step: 0.0001, neutral: 0, format: plain(4) })),
        ...(["crop_r", "crop_b"] as const).map((id) => ({
          id, label: id, min: 0, max: 1, step: 0.0001, neutral: 1, format: plain(4) })),
        // the ratio parts are whole numbers; -1 is the module's own default
        ...(["crop_rd", "crop_rn"] as const).map((id) => ({
          id, label: id, min: -1, max: 10000, step: 1, neutral: 0, format: plain(0) })),
      ],
    }],
  },
  // turned by the crop tool's buttons; darktable's dt_image_orientation_t
  {
    id: "orientation", title: "Orientation", hidden: true,
    sections: [{
      title: "Orientation",
      controls: [{ id: "orient", label: "Orientation", min: 0, max: 7, step: 1, format: plain(0) }],
    }],
  },
  // moved by dragging the vignette guides' center (VignetteOverlay)
  {
    id: "vignette-center", title: "Vignette Center", hidden: true,
    sections: [{
      title: "Vignette Center",
      controls: (["vig_cx", "vig_cy"] as const).map((id) => ({
        id, label: id, min: -1, max: 1, step: 0.001, neutral: 0, format: plain(3) })),
    }],
  },
  // what Preferences adds to a new raw's exposure; not a per-photo adjustment
  {
    id: "exposure-compensation", title: "Exposure Compensation", hidden: true,
    sections: [{
      title: "Exposure Compensation",
      controls: [{ id: "exp_comp", label: "Exposure Compensation", min: -3, max: 3, step: 0.01, neutral: 0,
                   format: signed(2, " EV") }],
    }],
  },
  // whether the camera's own exposure compensation is undone; how the photo
  // starts, not an adjustment. copied with Exposure (CopySettings.tsx)
  {
    id: "camera-exposure-bias", title: "Compensate camera exposure", hidden: true,
    sections: [{
      title: "Compensate camera exposure",
      controls: [{ id: "exp_bias", label: "Compensate camera exposure", min: 0, max: 1, step: 1, format: plain(0) }],
    }],
  },
  // how scene light is fitted to the screen: AgX, set on a new raw photo,
  // sigmoid on one started under it, or none on already tone-mapped formats.
  // not a per-photo adjustment
  {
    id: "tonemapper", title: "Tone Mapper", hidden: true,
    sections: [{
      title: "Tone Mapper",
      controls: [{ id: "tm_mode", label: "Tone Mapper", kind: "choice", min: 0, max: 2, step: 1, neutral: TM_NONE,
                   options: [["Sigmoid", TM_SIGMOID], ["AgX", TM_AGX], ["None", TM_NONE]],
                   format: (v) => (v === TM_AGX ? "AgX" : v === TM_SIGMOID ? "Sigmoid" : "None") },
                 // AgX's range, no neutral of its own: the image's defaults
                 { id: "agx_black", label: "Black Relative Exposure", min: -20, max: -0.1, step: 0.01, format: signed(2, " EV") },
                 { id: "agx_white", label: "White Relative Exposure", min: 0.1, max: 20, step: 0.01, format: signed(2, " EV") }],
    }],
  },
  // Match Camera's record: the photo's own, so in no Copy Settings group
  // (CopySettings.tsx); a paste of the profile fits each photo anew
  {
    id: "camera-match", title: "Match Camera", hidden: true,
    sections: [{ title: "Match Camera", controls: cameraControls }],
  },
  // the Negative panel's (NegativePanel.tsx); labels are what each does,
  // tooltips darktable's names. no neutral: negadoctor's defaults
  {
    id: "negative", title: "Negative", hidden: true,
    sections: [{
      title: "Negative",
      controls: [
        ...[ ["neg_input_profile", "Input Profile"], ["neg_working_profile", "Working Profile"] ].map(([id, label]): Control => ({
          id, label, kind: "choice", menu: true, min: 0, max: 4294967551, step: 1,
          options: [["Default for Photo", 0]], format: (v) => String(v),
          note: `darktable: input color profile — ${label.toLowerCase()}; choose before sampling the film`,
        })),
        toggle("neg_on", "Convert Negative", 0),
        { id: "neg_film", label: "Film Type", kind: "choice", min: 0, max: 1, step: 1, inline: true,
          options: [["Color", FILM_COLOR], ["Black & White", FILM_BW]],
          optionIcons: { [FILM_COLOR]: Sun, [FILM_BW]: Contrast },
          format: (v) => (v === FILM_BW ? "Black & White" : "Color"), note: "darktable: film stock" },
        ...NEG_RGB.flatMap((k) => (["r", "g", "b"] as const).map((c): Control => ({
          id: `neg_${k}_${c}`, label: { r: "Red", g: "Green", b: "Blue" }[c],
          min: NEG_RANGES[k][0], max: NEG_RANGES[k][1], step: 0.0001, format: plain(3),
          note: `darktable: ${{ dmin: "color of the film base (D min)", wbl: "shadows color cast",
                                wbh: "highlights white balance" }[k]}`,
        }))),
        { id: "neg_dmax", label: "White Point", min: NEG_RANGES.dmax[0], max: NEG_RANGES.dmax[1], step: 0.001,
          format: plain(3), note: "the film's densest part, which becomes white: left brightens the highlights, "
            + "right darkens them (darktable: D max)" },
        { id: "neg_offset", label: "Black Point", min: NEG_RANGES.offset[0], max: NEG_RANGES.offset[1], step: 0.001,
          format: signed(3), note: "where the scan's darkest tones sit: left brightens the shadows, right "
            + "darkens them (darktable: scan exposure bias)" },
        { id: "neg_exposure", label: "Exposure", min: NEG_RANGES.exposure[0], max: NEG_RANGES.exposure[1], step: 0.01,
          format: signed(2, " EV"), note: "overall brightness of the print (darktable: print exposure adjustment)" },
        { id: "neg_grade", label: "Contrast", min: NEG_RANGES.grade[0], max: NEG_RANGES.grade[1], step: 0.01,
          format: plain(2), note: "the print's contrast (darktable: paper grade)" },
        { id: "neg_black", label: "Blacks", min: NEG_RANGES.black[0], max: NEG_RANGES.black[1], step: 0.0001,
          format: (v) => `${(v * 100).toFixed(1)}%`, note: "how deep the blacks go (darktable: paper black)" },
        { id: "neg_gloss", label: "Highlight Roll-off", min: NEG_RANGES.gloss[0], max: NEG_RANGES.gloss[1], step: 0.0001,
          format: (v) => `${(v * 100).toFixed(0)}%`,
          note: "where the brightest tones start to compress: lower is gentler (darktable: paper gloss)" },
        // the white balance of the print, a color calibration after negadoctor
        { ...lr("neg_temp", "Temp", { min: -NEGATIVE_WB_RANGE, max: NEGATIVE_WB_RANGE }), track: "linear-gradient(90deg, #4f7fd6, #e8e3d0, #e0a640)" },
        { ...lr("neg_tint", "Tint", { min: -NEGATIVE_WB_RANGE, max: NEGATIVE_WB_RANGE }), track: "linear-gradient(90deg, #4caf50, #e8e3d0, #d05fd0)" },
        // Basic's Whites on a converted negative has no tone mapper to drive
        lr("neg_whites", "Whites"),
        // Basic's Dehaze on a converted negative: the one before negadoctor works on the film
        lr("neg_dehaze", "Dehaze"),
      ],
    }],
  },
  // the Film Simulation panel's (FilmPanel.tsx): spektrafilm's params, each
  // labelled for what it does, with darktable's name in the tooltip. no
  // neutral: the module's defaults
  {
    id: "film", title: "Film Simulation", hidden: true,
    sections: [{
      title: "Film Simulation",
      controls: [
        { id: "sf_on", label: "Film Simulation", kind: "toggle", min: 0, max: 1, step: 1, neutral: 0,
          format: (v) => (v ? "on" : "off") },
        ...SF_FIELDS.map((x): Control => x.bool
          ? { id: sfId(x.field), label: x.label, kind: "toggle", min: 0, max: 1, step: 1,
              format: (v) => (v ? "on" : "off"), note: x.note }
          : x.menu
          ? { id: sfId(x.field), label: x.label, kind: "choice", menu: true, min: 0, max: 3, step: 1,
              options: DIFFUSION_FILTERS, note: x.note,
              format: (v) => DIFFUSION_FILTERS.find(([, n]) => n === v)?.[0] ?? "" }
          : { id: sfId(x.field), label: x.label, min: x.min, max: x.max, step: x.step, note: x.note,
              readsPast: x.soft || x.field.endsWith("_hash"),
              format: (x.signed ? signed : plain)(x.digits, x.unit ?? "") }),
        ...SF_PACK_FIELDS.map((field): Control => ({
          id: sfId(field), label: field, min: 0, max: 0xffffffff, step: 1, neutral: 0, format: plain(0),
        })),
      ],
    }],
  },
  // which module each of MODULE_CHOICES' tools runs on for this photo. its
  // neutral is what Preferences picks, set when the photo opens
  {
    id: "modules", title: "Modules", hidden: true,
    sections: [{
      title: "Modules",
      controls: MODULE_CHOICES.map((c) => ({
        id: c.control, label: c.label, kind: "choice" as const, min: 0, max: c.options.length - 1, step: 1,
        neutral: preferredChoice(c), options: c.options.map((o) => [o.name, o.value] as [string, number]),
        format: (v: number) => c.options.find((o) => o.value === v)?.name ?? "",
      })),
    }],
  },
];

export const allControls = panels.flatMap((p) => p.sections.flatMap((s) => s.controls));
export const controlById = new Map(allControls.map((c) => [c.id, c]));
export const mapOf = new Map(modules.flatMap((m) => m.controls.map((id) => [id, m] as const)));

// converting resets Basic's Whites: it runs after the conversion (color balance
// rgb brilliance), so a value set earlier would keep applying unseen, stacked on
// the negative's own Whites. The share (whites_brilliance) has no effect at 0
export const NEG_CONVERT_RESETS: [string, number][] = [["whites", 0]];

// A photo that ends up converted takes Basic's Temp, Tint, Whites and Dehaze as
// the negative's own: Kelvin Temp and Tint mean nothing there and are dropped,
// Whites and Dehaze move to neg_whites and neg_dehaze unless the clip carries them. Converting by paste also resets
// the base Whites, which would stack unseen on the negative's (NEG_CONVERT_RESETS).
export function routeForNegative(values: Values, wasConverted: boolean): Values {
  const converted = (values.neg_on ?? (wasConverted ? 1 : 0)) === 1;
  if (!converted) return values;
  const out = { ...values };
  if ("whites" in out && !("neg_whites" in out)) out.neg_whites = out.whites;
  if ("dehaze" in out && !("neg_dehaze" in out)) out.neg_dehaze = out.dehaze;
  delete out.temp; delete out.tint; delete out.whites; delete out.whites_brilliance; delete out.dehaze;
  if (!wasConverted) for (const [id, v] of NEG_CONVERT_RESETS) out[id] = v;
  return out;
}

// the control a Basic row shows and edits: the negative's own while converted
export const routedControl = (c: Control, values: Values): Control => {
  const id = values.neg_on === 1 ? NEG_ROUTED[c.id] : undefined;
  const r = id ? controlById.get(id) : undefined;
  return r ? { ...r, label: c.label } : c;
};

// whether a control can be edited for this photo: a converted negative or a
// film simulation owns some, the session maps others, rawOnly ones need a raw,
// and AI Denoise's sliders need its switch
export const controlUsable = (c: Control, values: Values, raw: boolean | undefined) =>
  !((values.neg_on === 1 && NEG_GREYED.has(c.id)) || (values.sf_on === 1 && SF_GREYED.has(c.id)))
  // AI Denoise's sliders stay in place, greyed, while its switch is off
  && !((c.id === "aidn_amount" || c.id === "aidn_detail") && values.aidn_on !== 1)
  && mapOf.has(routedControl(c, values).id) && !(routedControl(c, values).rawOnly && !raw);
export const mapsFor = (op: string) => modules.filter((m) => m.op === op);
// every map a control drives: most drive one, the tone mapper's two
export const mapsWith = (id: string) => modules.filter((m) => m.controls.includes(id));

// Immage's module holding a photo's removals made in place (engine/airemove).
// they are that photo's pixels: nothing carries them to another, and only the
// Heal panel changes them
export const REMOVAL_OP = "airemove";

// darktable's names for the modules, as its darkroom lists them
const MODULE_NAMES: Record<string, string> = {
  airemove: "generative remove",
  atrous: "contrast equalizer", agx: "AgX", ashift: "rotate and perspective", bilat: "local contrast", channelmixerrgb: "color calibration",
  cacorrectrgb: "chromatic aberrations", colorbalancergb: "color balance rgb", colorequal: "color equalizer",
  contrastntexture: "contrast & texture", crop: "crop", demosaic: "demosaic", negadoctor: "negadoctor", spektrafilm: "spektrafilm",
  aidenoise: "AI denoise", denoiseprofile: "denoise (profiled)", diffuse: "diffuse or sharpen", exposure: "exposure", flip: "orientation",
  grain: "grain", hazeremoval: "haze removal", hotpixels: "hot pixels", lens: "lens correction", rgbcurve: "rgb curve",
  shadhi: "shadows and highlights", sharpen: "sharpen", sigmoid: "sigmoid", tonecurve: "tone curve",
  toneequal: "tone equalizer", vignette: "vignetting",
};
export const moduleName = (op: string) => {
  const real = op.split("#")[0];
  return MODULE_NAMES[real] ?? real;
};

// what Preferences' Modules tab lists: each panel's tools with the modules
// they run on, and a row for each choice between modules; choices for
// masks' sliders alone, under Masks
export type ModuleTool = { title: string; modules: string[]; choice?: ModuleChoice };
export const moduleTools = (): { panel: string; tools: ModuleTool[] }[] => {
  const listed = new Set<ModuleChoice>();
  const out = panels.filter((p) => !p.hidden).map((p) => ({
    panel: p.title,
    tools: p.sections.flatMap((s): ModuleTool[] => {
      const ids = s.controls.map((c) => c.id);
      const choices = MODULE_CHOICES.filter((c) => choiceCovers(c).some((id) => ids.includes(id)));
      choices.forEach((c) => listed.add(c));
      const covered = new Set(choices.flatMap(choiceCovers));
      // sigmoid runs only on photos started under it; new ones get AgX
      const plain = ids.filter((id) => !covered.has(id))
        .filter((id) => mapsWith(id).some((m) => !m.choice && m.op !== "sigmoid"));
      const modules = [...new Set(plain
        .flatMap((id) => mapsWith(id).filter((m) => !m.choice && m.op !== "sigmoid").map((m) => moduleName(m.op))))];
      // in the order of the section's sliders: each tool at its first one
      const first = (cover: string[]) => Math.min(...cover.map((id) => ids.indexOf(id)).filter((i) => i >= 0));
      return [...(modules.length ? [{ at: first(plain), tool: { title: s.title, modules } }] : []),
              ...choices.map((c) => ({ at: first(sliderCovers(c)), tool: { title: c.label, modules: [], choice: c } }))]
        .sort((a, b) => a.at - b.at).map(({ tool }) => tool);
    }),
  })).filter((p) => p.tools.length);
  const masks = MODULE_CHOICES.filter((c) => !listed.has(c));
  if (masks.length) out.push({ panel: "Masks", tools: masks.map((c) => ({ title: c.label, modules: [], choice: c })) });
  return out;
};

// every mapped field, grouped by module, as the engine's `get` wants it
export const boundFields = (): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  for (const m of modules) out[m.op] = [...new Set([...(out[m.op] ?? []), ...m.fields])];
  return out;
};

// ------------------------------------------------------- mask adjustments
// Lightroom's local sliders. each mask drives its own instance of these
// modules, named after the mask, starting from neutral rather than the
// image's defaults: a local exposure of 0 must add nothing, where the
// image's own exposure instance starts at darktable's +0.7 EV

const withFulcrum = (m: ModuleMap): ModuleMap => ({
  ...m,
  controls: [...m.controls, "l_fulcrum"],
  fields: [...m.fields, "grey_fulcrum"],
  read: (p, d, c) => ({ ...m.read(p, d, c), l_fulcrum: Math.log2((p.grey_fulcrum || ZONE_GRAY) / ZONE_GRAY) }),
  write: (v, d, c) => ({ ...m.write(v, d, c), grey_fulcrum: ZONE_GRAY * 2 ** (v.l_fulcrum ?? 0) }),
});

export const LOCAL_CONTROLS: Control[] = [
  { ...lr("l_temp", "Temp"), track: "linear-gradient(90deg, #4f7fd6, #e8e3d0, #e0a640)" },
  { ...lr("l_tint", "Tint"), track: "linear-gradient(90deg, #4caf50, #e8e3d0, #d05fd0)" },
  { id: "l_exposure", label: "Exposure", min: -4, max: 4, step: 0.01, neutral: 0, format: signed(2) },
  lr("l_contrast", "Contrast"),
  ...equalizerControls,
  ...satcurveControls,
  { id: "l_fulcrum", label: "Contrast pivot", min: -6, max: 6, step: 0.1, neutral: 0, format: signed(1, " EV") },
  lr("l_highlights", "Highlights"),
  lr("l_shadows", "Shadows"),
  lr("l_whites", "Whites"),
  lr("l_blacks", "Blacks"),
  lr("l_texture", "Texture"),
  ...detailControls("l_detail_texture", "Texture"),
  lr("l_clarity", "Clarity"),
  ...detailControls("l_detail_clarity", "Clarity"),
  lr("l_dehaze", "Dehaze"),
  { ...lr("l_hue", "Hue"), track: hueRamp(0, 180) },
  lr("l_saturation", "Saturation"),
  // as the global Amount: diffuse's iterations, 0 off
  { ...lr("l_sharpness", "Sharpening"), min: 0, max: SHARPEN_MAX_ITERATIONS, format: plain(0) },
  // or as sharpen's Amount
  { ...lr("l_usm", "Sharpening"), min: 0, format: plain(0) },
  { ...lr("l_noise", "Noise"), min: 0 },
  { ...lr("l_defringe", "Defringe"), min: 0 },
  ...HSL_TABS.flatMap((t) => hslControls("l_hsl", t)),
  ...RANGES.flatMap(([r]) => gradingControls("l_cg", r)),
].map((c) => ({ neutral: 0, ...c }));

const localBalanceMap = withFulcrum(linear("colorbalancergb", false, [
  { id: "l_contrast", field: "contrast", scale: 0.01, base: 0 },
  { id: "l_saturation", field: "saturation_global", scale: 0.01, base: 0 },
  { id: "l_whites", field: "brilliance_highlights", scale: LOCAL_WHITES_BRILLIANCE, base: 0 },
  { id: "l_hue", field: "hue_angle", scale: 0.3, base: 0 },
  ...gradingFields("l_cg"),
]));

export const localMaps: ModuleMap[] = [
  { ...equalizerMap, choice: { control: "mod_contrast", value: 2 } },
  { ...satcurveMap, choice: { control: "mod_saturation", value: MOD_SATCURVE } },
  {
    op: "channelmixerrgb", keepOn: false,
    controls: ["l_temp", "l_tint"],
    fields: ["illuminant", "x", "y"],
    read: (p) => {
      if (p.illuminant !== ILLUMINANT_CUSTOM) return { l_temp: 0, l_tint: 0 };
      const wb = readLocalIlluminant(p.x, p.y);
      return { l_temp: wb.temp, l_tint: wb.tint };
    },
    write: (v) => {
      const [x, y] = localIlluminant(v.l_temp, v.l_tint);
      return { illuminant: ILLUMINANT_CUSTOM, x, y };
    },
  },
  exposureMap(false, "l_exposure", "l_blacks", () => ({ exposure: 0, black: 0 })),
  // Whites as the highlights' brilliance, as the global Whites has on AgX:
  // the tone mapper, which carries the rest of it, cannot run under a mask,
  // and the highlights' gain (highlights_Y) is Color Grading's. Hue turns
  // every hue by up to ±30 degrees
  // l_fulcrum, the contrast's pivot in EV from middle gray, has no slider:
  // a zone mask sets it to its zones' middle (ZoneSystem.tsx)
  // some 30 ms a mask's draft frame, so its masks share instances
  {
    ...localBalanceMap,
    write: (v, d, c) => localBalanceMap.write(
      { ...v, l_contrast: v.mod_contrast === 2 ? 0 : v.l_contrast,
        l_saturation: v.mod_saturation === MOD_SATCURVE ? 0 : v.l_saturation }, d, c),
    merge: true,
    fixed: ["l_hue", "l_fulcrum", ...RANGES.map(([r]) => `l_cg_${r}_hue`)],
  },
  // HSL as the main panel's in color, on the mask's own color equalizer
  // some 60 ms a mask's draft frame, so its masks share instances; a Hue
  // turns colors, which a mask's strength cannot scale
  {
    op: "colorequal", keepOn: false,
    controls: BANDS.flatMap(([b]) => [`l_hsl_hue_${b}`, `l_hsl_sat_${b}`, `l_hsl_lum_${b}`]),
    fields: BANDS.flatMap(([b]) => [`hue_${b}`, `sat_${b}`, `bright_${b}`]),
    read: (p) => readHSL("l_hsl", p),
    write: (v) => writeHSL("l_hsl", v),
    merge: true,
    fixed: BANDS.map(([b]) => `l_hsl_hue_${b}`),
  },
  // Highlights and Shadows on the mask's chosen tone equalizer, or
  // shadows and highlights
  {
    ...linear("shadhi", false, [
      { id: "l_highlights", field: "highlights", scale: 1, base: 0 },
      { id: "l_shadows", field: "shadows", scale: 1, base: 0 },
    ]),
    choice: { control: "mod_tone", value: MOD_SHADHI },
  },
  {
    op: "toneequal", keepOn: false, choice: { control: "mod_tone", value: MOD_TONEEQ },
    controls: ["l_highlights", "l_shadows"],
    fields: [...TONE_NODES, "exposure_boost", "contrast_boost"],
    read: (p) => ({ l_shadows: (100 * p[TONE_NODES[TONE_SHADOWS_NODE]]) / TONE_EV,
                    l_highlights: (100 * p[TONE_NODES[TONE_HIGHLIGHTS_NODE]]) / TONE_EV }),
    write: (v) => ({ ...toneNodes(v.l_shadows, v.l_highlights), ...TONE_MASK }),
  },
  // some 40 ms a mask's draft frame, so its masks share instances: the
  // speeds follow the slider in proportion, as a mask's strength scales them
  {
    op: "diffuse", keepOn: false, merge: true, choice: { control: "mod_texture", value: 0 },
    controls: ["l_texture"],
    fields: [...Object.keys(TEXTURE_SPEEDS), ...Object.keys(TEXTURE_FIXED)],
    read: (p) => ({ l_texture: textureRead(p) }),
    write: (v) => textureWrite(v.l_texture),
  },
  { ...clarityMap("l_clarity"), choice: { control: "mod_clarity", value: 0 } },
  { ...detailMap("l_detail_clarity", false), choice: { control: "mod_clarity", value: 1 } },
  { ...detailMap("l_detail_texture", true), choice: { control: "mod_texture", value: 1 } },
  linear("hazeremoval", false, [{ id: "l_dehaze", field: "strength", scale: 0.01, base: 0 }]),
  {
    // as the global Noise Reduction: darktable's strength 1.0 at 50. Some
    // 38 ms a mask's draft frame, so its masks share instances
    op: "denoiseprofile", keepOn: false, merge: true,
    controls: ["l_noise"],
    fields: ["strength"],
    // the module's least strength is what write() sends for 0
    read: (p) => ({ l_noise: p.strength <= 0.0011 ? 0 : p.strength * 50 }),
    write: (v) => ({ strength: Math.max(0.001, v.l_noise / 50) }),
  },
  {
    // Defringe on chromatic aberrations, as the AgX workflow corrects them
    // (darktable deprecates defringe for it). Some 18 ms a mask's draft
    // frame, so its masks share instances
    op: "cacorrectrgb", keepOn: false, merge: true,
    controls: ["l_defringe"],
    fields: ["strength"],
    read: (p) => ({ l_defringe: (100 * p.strength) / CA_STRENGTH }),
    write: (v) => ({ strength: (CA_STRENGTH * v.l_defringe) / 100 }),
  },
  {
    // as the global Sharpening, at its default radius and sensitivity, on a
    // second diffuse instance beside the mask's Texture one
    op: "diffuse#sharpen", keepOn: false, choice: { control: "mod_sharpening", value: MOD_DIFFUSE },
    controls: ["l_sharpness"],
    fields: [...Object.keys(SHARPEN_FIXED), "iterations", "radius", "regularization"],
    // the module is off at 0, but holds 1 iteration at least: no sensitivity
    // tells that from an amount of 1 when the photo is opened again
    read: (p) => ({ l_sharpness: p.regularization === 0 ? 0 : p.iterations }),
    write: (v) => ({ ...SHARPEN_FIXED, iterations: Math.max(1, v.l_sharpness), radius: SHARPEN_RADIUS,
                     regularization: v.l_sharpness > 0 ? SHARPEN_SENSITIVITY : 0 }),
  },
  {
    // or on sharpen, when the photo's Sharpening is, at its default radius
    // and threshold
    op: "sharpen", keepOn: false, choice: { control: "mod_sharpening", value: MOD_SHARPEN },
    controls: ["l_usm"],
    fields: ["amount", "radius", "threshold"],
    read: (p) => ({ l_usm: p.amount * USM_AMOUNT }),
    write: (v) => ({ amount: v.l_usm / USM_AMOUNT, radius: USM_RADIUS, threshold: 0.5 }),
  },
];

export const localControlById = new Map(LOCAL_CONTROLS.map((c) => [c.id, c]));
export const localMapOf = new Map(localMaps.flatMap((m) => m.controls.map((id) => [id, m] as const)));
export const moduleOpFor = (id: string, values: Values, scope: "global" | "masks" = "global"): string | undefined => {
  const primary = scope === "masks" ? localMaps : modules;
  const fallback = scope === "masks" ? modules : localMaps;
  const matching = primary.filter((m) => m.controls.includes(id));
  const list = matching.length ? matching : fallback.filter((m) => m.controls.includes(id));
  const found = list.find((m) => choiceOn(m, values)) ?? list[list.length - 1];
  return found?.op;
};
// the fields to read back from each mask's instances
export const localFields = () => Object.fromEntries(localMaps.map((m) => [m.op, m.fields]));

// Blendable modules which are safe to add under a mask. `anchor` is false
// for modules that darktable runs before the mask carrier; those stay at
// their native pipe position when the engine creates the named instance.
// Keep this curated: geometry, raw stage, tone mapping, color profiles and
// tools with Immage-owned data do not belong on mask cards.
export const MASK_MODULES: { op: string; anchor: boolean }[] = [
  ...["bilat", "bloom", "blurs", "censorize", "channelmixerrgb", "colorbalance", "colorbalancergb",
      "colorchecker", "colorcontrast", "colorcorrection", "colorequal", "colorharmonizer", "colorize",
      "colorzones", "contrastntexture", "diffuse", "dither", "exposure", "graduatednd",
      "grain", "highpass", "lowlight", "lowpass", "lut3d", "monochrome", "overlay", "primaries",
      "rgbcurve", "rgblevels", "satcurvergb", "shadhi", "soften", "splittoning", "tonecurve", "toneequal",
      "velvia", "vignette",
      "watermark"].map((op) => ({ op, anchor: true })),
  ...["atrous", "bilateral", "cacorrectrgb", "denoiseprofile", "hazeremoval",
      "nlmeans", "sharpen"].map((op) => ({ op, anchor: false })),
];

// Only modules that support local adjustments are offered for masks.
export const MASK_MODULE_CHOICES: ModuleChoice[] = MODULE_CHOICES.flatMap((c) => {
  // their color balance rgb option is the mask's shared instance
  // (localBalanceMap), which carries no choice of its own
  if (c.id === "contrast" || c.id === "saturation") return [{ ...c, options: c.options.filter((o) => o.value !== 0)
    .map((o) => ({ ...o, preferred: o.value === 1 })) }];
  const options = c.options.filter((o) => localMaps.some((m) =>
    m.choice?.control === c.control && m.choice.value === o.value));
  return options.length ? [{ ...c, options }] : [];
}).map((c) => {
  // listed in the order of the mask's sliders: a choice sits at its first
  const ids = new Set(sliderCovers(c).flatMap((id) => [id, `l_${id}`]));
  const at = LOCAL_CONTROLS.findIndex((l) => ids.has(l.id));
  return { c, at: at < 0 ? Infinity : at };
}).sort((a, b) => a.at - b.at).map(({ c }) => c);
