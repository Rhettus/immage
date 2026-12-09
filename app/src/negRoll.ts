// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// calibrating a whole roll of camera-scanned negatives at once: each frame's
// pickers give a negadoctor set, and the roll's set is their median, so one
// specular point or one misplaced border box cannot move it. pure math; the
// batch that measures and applies lives elsewhere
import { autoArea, autoDmin, NEG_RANGES, type NegParams, type RGB, type Stats } from "./negadoctor";

// what one frame's border box and photo-area box read at negadoctor's input
export type FrameStats = { border: Stats; area: Stats };

// a frame whose Dmin is further than this (natural log, any channel) from the
// roll's median had its border box miss the film base
export const DMIN_OUTLIER = 0.25;

const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

// the middle value; the mean of the two middle ones for an even count
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const BORDER_SLICES = 8;

// the film border read in slices, each channel's median over them: a slice
// touching a sprocket hole reads bare light, and the median outvotes it
export async function robustBorder(
  sample: (box: [number, number, number, number]) => Promise<Stats>,
  box: [number, number, number, number],
  slices = BORDER_SLICES,
): Promise<Stats> {
  const [x0, y0, x1, y1] = box;
  const wide = x1 - x0 >= y1 - y0;
  const len = wide ? x1 - x0 : y1 - y0;
  const n = Math.max(1, Math.floor(slices));
  if (n === 1 || !(len > 0)) return sample(box);
  const got: Stats[] = [];
  for (let i = 0; i < n; i++) {
    const a = (wide ? x0 : y0) + (len * i) / n, b = (wide ? x0 : y0) + (len * (i + 1)) / n;
    got.push(await sample(wide ? [a, y0, b, y1] : [x0, a, x1, b]));
  }
  const pick = (k: "min" | "mean" | "max"): RGB =>
    [0, 1, 2].map((c) => median(got.map((g) => g[k][c]))) as unknown as RGB;
  return { min: pick("min"), mean: pick("mean"), max: pick("max") };
}

// the set the pickers would give this frame on its own
export function frameParams(preset: NegParams, s: FrameStats): NegParams {
  return autoArea(autoDmin(preset, s.border), s.area);
}

// toValues() would clamp or replace any of these; a frame that needs it
// measured something other than film
function usable(p: NegParams): boolean {
  const ev = Math.log2(p.exposure);
  const inRange = (k: string, x: number) => Number.isFinite(x) && x >= NEG_RANGES[k][0] && x <= NEG_RANGES[k][1];
  return p.dmin.every((x) => inRange("dmin", x)) && inRange("dmax", p.dmax) && inRange("offset", p.offset)
    && inRange("black", p.black) && inRange("exposure", ev);
}

// one set for the roll, or null when fewer than minFrames frames survive.
// kept and dropped index `frames`, ascending
export function poolRoll(preset: NegParams, frames: FrameStats[], minFrames = 3):
  { params: NegParams; kept: number[]; dropped: number[] } | null {
  const all = frames.map((f) => frameParams(preset, f));
  let kept = all.map((_, i) => i).filter((i) => usable(all[i]));
  if (kept.length) {
    const med = [0, 1, 2].map((c) => median(kept.map((i) => all[i].dmin[c])));
    kept = kept.filter((i) => [0, 1, 2].every((c) => Math.abs(Math.log(all[i].dmin[c] / med[c])) <= DMIN_OUTLIER));
  }
  if (kept.length < minFrames) return null;
  const dropped = all.map((_, i) => i).filter((i) => !kept.includes(i));
  const of = (f: (p: NegParams) => number) => median(kept.map((i) => f(all[i])));
  const params: NegParams = {
    ...preset,
    film: preset.film,
    dmin: [0, 1, 2].map((c) => of((p) => p.dmin[c])) as RGB,
    dmax: of((p) => p.dmax),
    offset: of((p) => p.offset),
    black: of((p) => p.black),
    exposure: of((p) => p.exposure),
  };
  return { params, kept, dropped };
}

// gray world over the photo area: the mean, in linear light, of the pixels
// that are neither clipped nor near black or white. returned as whitePatch
// (wb.ts) returns its estimate, scaled so the largest channel is 0.5 and
// sRGB-encoded, so neutralizeNegative takes it unchanged. null when no pixel
// qualifies. the box and stride handling are whitePatch's
export function areaMean(
  px: Uint8ClampedArray, width: number, height: number, box: [number, number, number, number],
): [number, number, number] | null {
  const x0 = Math.max(0, Math.floor(box[0] * width));
  const y0 = Math.max(0, Math.floor(box[1] * height));
  const x1 = Math.min(width, Math.ceil(box[2] * width));
  const y1 = Math.min(height, Math.ceil(box[3] * height));
  if (x1 <= x0 || y1 <= y0) return null;
  const n = (x1 - x0) * (y1 - y0), stride = Math.max(1, Math.floor(n / 200_000));
  const lut = new Float32Array(256);
  for (let v = 0; v < 256; v++) lut[v] = srgbToLinear(v / 255);
  const sum = [0, 0, 0];
  let k = 0;
  for (let j = 0; j < n; j += stride) {
    const i = (y0 + Math.floor(j / (x1 - x0))) * width + x0 + (j % (x1 - x0));
    const r = px[4 * i], g = px[4 * i + 1], b = px[4 * i + 2];
    // a clipped channel no longer says what color the light was
    if (r >= 250 || g >= 250 || b >= 250) continue;
    const y = 0.2126 * lut[r] + 0.7152 * lut[g] + 0.0722 * lut[b];
    if (y < 0.03 || y > 0.85) continue;
    sum[0] += lut[r]; sum[1] += lut[g]; sum[2] += lut[b];
    k++;
  }
  const top = Math.max(...sum);
  const enc = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  return k && top > 0 ? [enc((0.5 * sum[0]) / top), enc((0.5 * sum[1]) / top), enc((0.5 * sum[2]) / top)] : null;
}

// the roll's white balance: each field's median over the frames' own
export function rollBalance(points: { temp: number; tint: number }[]): { temp: number; tint: number } | null {
  if (!points.length) return null;
  return { temp: median(points.map((p) => p.temp)), tint: median(points.map((p) => p.tint)) };
}
