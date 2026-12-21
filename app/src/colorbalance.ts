// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Advanced card's controls for the old Color balance module (colorbalance.c):
// the hue and saturation sliders darktable derives from each block's RGB
// factors, the neutralize and luma pickers, and the two auto optimizers.
// darktable computes them in the GUI from the picker's Lab statistics
// (self->picked_color, picked_color_min and picked_color_max), so the math
// is ported here and the engine only reads the Lab statistics
// (colorbalance_lgg_pick). ColorBalanceTools.tsx draws the controls
import { hslToRgb, rgbToHsl } from "./hsl";

export type Block = "lift" | "gamma" | "gain";
export const BLOCKS: readonly Block[] = ["lift", "gamma", "gain"];
type Vec3 = [number, number, number];
type Edit = Record<string, number>;
export type Params = (path: string) => number;
export type LabRange = { min: Vec3; mean: Vec3; max: Vec3 };

// the saturation slider's soft maximum of each block (ADD_BLOCK's satspan)
export const SAT_SOFT_MAX: Record<Block, number> = { lift: 5, gamma: 20, gain: 25 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// set_HSL_sliders: the hue (degrees) and saturation (percent) of a block's
// red, green and blue factors, which colorbalance.c keeps at 0 to 2
export function hueSaturation(rgb: Vec3): { hue: number; sat: number } {
  const [h, s] = rgbToHsl(rgb[0] / 2, rgb[1] / 2, rgb[2] / 2);
  return { hue: h * 360, sat: s * 100 };
}

// HSL_CALLBACK, set_RGB_sliders: the factors for a hue and saturation, at
// lightness 0.5 and doubled
export function blockFromHsl(block: Block, hue: number, sat: number): Edit {
  const rgb = hslToRgb(hue / 360, sat / 100, 0.5);
  return Object.fromEntries(rgb.map((v, c) => [`${block}[${c + 1}]`, v * 2]));
}

// update_saturation_slider_color: the saturation track runs from the hue's
// mid gray to its full color
export const saturationStops = (hue: number): [string, string] => {
  const css = (rgb: Vec3) => `rgb(${rgb.map((v) => Math.round(clamp(v, 0, 1) * 255)).join(",")})`;
  return [css(hslToRgb(hue / 360, 0, 0.5)), css(hslToRgb(hue / 360, 1, 0.5))];
};

// dt_Lab_to_XYZ (D50) and dt_XYZ_to_prophotorgb, dt_prophotorgb_to_XYZ
const D50: Vec3 = [0.9642, 1.0, 0.8249];
const labInv = (x: number) => (x > 0.20689655172413796 ? x * x * x : (116 * x - 16) / (24389 / 27));
export function labToXyz(lab: Vec3): Vec3 {
  const fy = (lab[0] + 16) / 116, fx = lab[1] / 500 + fy, fz = fy - lab[2] / 200;
  return [D50[0] * labInv(fx), D50[1] * labInv(fy), D50[2] * labInv(fz)];
}
const xyzToProphoto = (x: Vec3): Vec3 => [
  1.3459433 * x[0] - 0.2556075 * x[1] - 0.0511118 * x[2],
  -0.5445989 * x[0] + 1.5081673 * x[1] + 0.0205351 * x[2],
  1.2118128 * x[2],
];
const prophotoToXyz = (c: Vec3): Vec3 => [
  0.7976749 * c[0] + 0.1351917 * c[1] + 0.0313534 * c[2],
  0.2880402 * c[0] + 0.7118741 * c[1] + 0.0000857 * c[2],
  0.82521 * c[2],
];

// CDL: slope, offset and power, negatives cut first
const cdl = (x: number, slope: number, offset: number, power: number) =>
  Math.pow(Math.max(slope * x + offset, 0), power);

// the patches the pickers have taken, which the optimizers use and
// gui_reset forgets (INVALID, USER_SELECTED, AUTO_SELECTED)
export type Flag = "invalid" | "user" | "auto";
export type Patches = {
  color: Record<Block, Vec3>; colorFlags: Record<Block, Flag>;
  luma: Record<Block, number>; lumaFlags: Record<Block, Flag>;
};
export const freshPatches = (): Patches => ({
  color: { lift: [0, 0, 0], gamma: [0, 0, 0], gain: [0, 0, 0] },
  colorFlags: { lift: "invalid", gamma: "invalid", gain: "invalid" },
  luma: { lift: 0, gamma: 0, gain: 0 },
  lumaFlags: { lift: "invalid", gamma: "invalid", gain: "invalid" },
});

// _check_tuner_picker_labels: the optimizers say so once the three patches
// of each kind were picked by hand
export const lumaFromPatches = (p: Patches) => BLOCKS.every((b) => p.lumaFlags[b] === "user");
export const colorFromPatches = (p: Patches) => BLOCKS.every((b) => p.colorFlags[b] === "user");

const ch = (P: Params, name: Block, c: number) => P(`${name}[${c}]`);
const finite = (edit: Edit): Edit | null => Object.values(edit).every(Number.isFinite) ? edit : null;
const inRange = (edit: Edit): Edit =>
  Object.fromEntries(Object.entries(edit).map(([k, v]) => [k, k.startsWith("grey") ? clamp(v, 0.1, 100) : clamp(v, 0, 2)]));

// apply_lift_neutralize, apply_gamma_neutralize, apply_gain_neutralize: the
// block's red, green and blue factors that make the picked mean gray
export function neutralize(block: Block, range: LabRange, P: Params, patches: Patches): Edit | null {
  const XYZ = labToXyz(range.mean);
  const RGB = xyzToProphoto(XYZ);
  patches.color[block] = [...RGB];
  patches.colorFlags[block] = "user";
  const out: Edit = {};
  for (let c = 0; c < 3; c++) {
    const gamma = ch(P, "gamma", c + 1), gain = ch(P, "gain", c + 1), lift = ch(P, "lift", c + 1);
    if (block === "lift") out[`lift[${c + 1}]`] = Math.pow(XYZ[1], 1 / (2 - gamma)) - RGB[c] * gain + 1;
    else if (block === "gamma") {
      out[`gamma[${c + 1}]`] = clamp(2 - Math.log(XYZ[1]) / Math.log(RGB[c] * gain + lift - 1), 0.0001, 2);
    } else out[`gain[${c + 1}]`] = (Math.pow(XYZ[1], 1 / (2 - gamma)) - lift + 1) / Math.max(RGB[c], 0.000001);
  }
  const edit = finite(out);
  return edit && inRange(edit);
}

// apply_lift_auto, apply_gamma_auto, apply_gain_auto: a block's factor from
// the picked darkest (lift), mean (gamma) or brightest (gain) luminance
export function factorFromLuma(block: Block, range: LabRange, P: Params, patches: Patches): Edit | null {
  const Y = labToXyz(block === "lift" ? range.min : block === "gamma" ? range.mean : range.max)[1];
  patches.luma[block] = Y;
  patches.lumaFlags[block] = "user";
  const edit: Edit = block === "lift" ? { "lift[0]": -ch(P, "gain", 0) * Y + 1 }
    : block === "gamma" ? { "gamma[0]": 2 - Math.log(0.1842) / Math.log(Math.max(ch(P, "gain", 0) * Y + ch(P, "lift", 0) - 1, 0.000001)) }
    : { "gain[0]": ch(P, "lift", 0) / Y };
  const fin = finite(edit);
  return fin && inRange(fin);
}

// apply_autogrey: the contrast fulcrum from the picked mean, after the
// current lift, gamma and gain
export function contrastFulcrum(range: LabRange, P: Params): Edit | null {
  const rgb = xyzToProphoto(labToXyz(range.mean));
  const out = rgb.map((x, c) => clamp(cdl(
    x, ch(P, "gain", c + 1) * ch(P, "gain", 0),
    ch(P, "lift", c + 1) + ch(P, "lift", 0) - 2,
    2 - ch(P, "gamma", c + 1) * ch(P, "gamma", 0)), 0, 1)) as Vec3;
  const edit = finite({ grey: prophotoToXyz(out)[1] * 100 });
  return edit && inRange(edit);
}

// apply_autoluma: lift, gamma and gain factors that fit the luminance patches
// (the picked darkest, mean and brightest for the ones not picked by hand)
export function optimizeLuma(range: LabRange, P: Params, patches: Patches): Edit | null {
  if (patches.lumaFlags.lift === "invalid") { patches.luma.lift = labToXyz(range.min)[1]; patches.lumaFlags.lift = "auto"; }
  if (patches.lumaFlags.gamma === "invalid") { patches.luma.gamma = labToXyz(range.mean)[1]; patches.lumaFlags.gamma = "auto"; }
  if (patches.lumaFlags.gain === "invalid") { patches.luma.gain = labToXyz(range.max)[1]; patches.lumaFlags.gain = "auto"; }
  let lift = ch(P, "lift", 0), gamma = ch(P, "gamma", 0), gain = ch(P, "gain", 0);
  for (let run = 0; run < 100; run++) {
    gain = clamp(lift / patches.luma.gain, 0, 2);
    lift = clamp(-gain * patches.luma.lift + 1, 0, 2);
    gamma = clamp(2 - Math.log(0.1842) / Math.log(Math.max(gain * patches.luma.gamma + lift - 1, 0.000001)), 0, 2);
  }
  return finite({ "lift[0]": lift, "gamma[0]": gamma, "gain[0]": gain });
}

// apply_autocolor: red, green and blue factors that neutralize the three
// color patches (the picked mean for the ones not picked by hand), fitted
// over 1000 rounds and kept within a quarter of neutral
export function optimizeColor(range: LabRange, P: Params, patches: Patches): Edit | null {
  const fill = xyzToProphoto(labToXyz(range.mean));
  for (const b of BLOCKS) if (patches.colorFlags[b] === "invalid") { patches.color[b] = [...fill]; patches.colorFlags[b] = "auto"; }
  const factors = [ch(P, "gain", 0), ch(P, "lift", 0) - 1, 2 - ch(P, "gamma", 0)] as const;
  const sample = (b: Block) => patches.color[b].map((x) => cdl(x, factors[0], factors[1], factors[2]));
  const samples = { lift: sample("lift"), gamma: sample("gamma"), gain: sample("gain") };
  const greys = { lift: prophotoToXyz(samples.lift as Vec3)[1], gamma: prophotoToXyz(samples.gamma as Vec3)[1], gain: prophotoToXyz(samples.gain as Vec3)[1] };
  const lift = [1, 2, 3].map((c) => ch(P, "lift", c) - 1);
  const gamma = [1, 2, 3].map((c) => ch(P, "gamma", c));
  const gain = [1, 2, 3].map((c) => ch(P, "gain", c));
  for (let run = 0; run < 1000; run++) {
    for (let c = 0; c < 3; c++) {
      gain[c] = clamp((Math.pow(greys.gain, 1 / (2 - gamma[c])) - lift[c]) / Math.max(samples.gain[c], 0.000001), 0.75, 1.25);
    }
    for (let c = 0; c < 3; c++) {
      lift[c] = clamp(Math.pow(greys.lift, 1 / (2 - gamma[c])) - samples.lift[c] * gain[c], -0.025, 0.025);
    }
    for (let c = 0; c < 3; c++) {
      gamma[c] = 2 - clamp(Math.log(Math.max(greys.gamma, 0.000001)) / Math.log(Math.max(gain[c] * samples.gamma[c] + lift[c], 0.000001)), 0.75, 1.25);
    }
  }
  const out: Edit = {};
  for (let c = 0; c < 3; c++) {
    out[`lift[${c + 1}]`] = lift[c] + 1;
    out[`gamma[${c + 1}]`] = gamma[c];
    out[`gain[${c + 1}]`] = gain[c];
  }
  return finite(out);
}
