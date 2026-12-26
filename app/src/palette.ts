// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Colors squares (Basic > Look, under the pad): the photo's main colors, and each
// square as two of the HSL panel's sliders, Luminance and Saturation, of
// the bands its hue falls between. a view of those sliders, not settings of
// its own: a square writes them and reads them back. pure: no React
import { BANDS, type Values } from "./manifest";
import { type RGB, hsl, hueBandWeights, NEUTRAL_SAT, pixelAt } from "./probe";

// a square's color: its hue (HSL, as bandWeights reads one) and the mean
// display color of the photo's pixels around it, 0-255
export type Swatch = { hue: number; rgb: RGB };

export const MAX_SWATCHES = 5;
const BINS = 36;              // 10 degrees each
const WINDOW = 2;             // bins either side: a 50 degree window
const MIN_SHARE = 0.015;      // of the photo's colorful weight
const SAME_HUE = 20;          // degrees: a pick this near a square is that square

export const hueDistance = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

// a pixel's hue and its weight as a color: chroma, 0 for one too gray,
// too dark or too light to say which color it is (HSL's saturation is high
// for any near-black pixel)
function colorOf(r: number, g: number, b: number): { h: number; w: number } {
  const [h, s, l] = hsl(r / 255, g / 255, b / 255);
  if (s < NEUTRAL_SAT || l < 0.06 || l > 0.96) return { h, w: 0 };
  // each colorful pixel counts once, however vivid: weighting by chroma let a
  // large, slightly colored background (a blue sky behind a bird) bury a
  // small subject's color (a hummingbird's orange throat, 3% of the colorful
  // pixels but under 1% of the chroma)
  return { h, w: 1 };
}

// the color of the pixels within half a window of `hue`, the vivid ones
// counting most (by chroma squared): a plain mean of a bird's orange throat
// and its brown feathers is a dark brown nobody sees in the photo
function swatchAt(px: Uint8ClampedArray, hue: number): Swatch {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) {
    const c = colorOf(px[i], px[i + 1], px[i + 2]);
    if (!c.w || hueDistance(c.h, hue) > (WINDOW + 0.5) * (360 / BINS)) continue;
    const chroma = (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2])) / 255;
    const w = chroma * chroma;
    r += w * px[i]; g += w * px[i + 1]; b += w * px[i + 2]; n += w;
  }
  if (!n) return { hue, rgb: [128, 128, 128] };
  const rgb: RGB = [r / n, g / n, b / n];
  return { hue: hsl(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255)[0], rgb };
}

// up to `max` main colors of a frame (RGBA, display-referred), the most
// weight first: each a 50 degree window of hues, so a color spread over
// neighbors (red-brown leaves) counts whole, and the next at least 50
// degrees from it
export function extractPalette(px: Uint8ClampedArray, max = 3): Swatch[] {
  const bins = new Float64Array(BINS);
  for (let i = 0; i < px.length; i += 4) {
    const c = colorOf(px[i], px[i + 1], px[i + 2]);
    if (c.w) bins[Math.floor(c.h / (360 / BINS)) % BINS] += c.w;
  }
  const total = bins.reduce((a, b) => a + b, 0);
  if (!total) return [];
  const win = Array.from(bins, (_, i) => {
    let s = 0;
    for (let k = -WINDOW; k <= WINDOW; k++) s += bins[(i + k + BINS) % BINS];
    return s;
  });
  const used = new Array(BINS).fill(false), out: Swatch[] = [];
  while (out.length < max) {
    let best = -1;
    for (let i = 0; i < BINS; i++) if (!used[i] && (best < 0 || win[i] > win[best])) best = i;
    if (best < 0 || win[best] < total * MIN_SHARE) break;
    for (let k = -2 * WINDOW - 1; k <= 2 * WINDOW + 1; k++) used[(best + k + BINS) % BINS] = true;
    out.push(swatchAt(px, (best + 0.5) * (360 / BINS)));
  }
  return out;
}

// the color under a point of a frame (0-1 across it), or null for a spot
// too gray to name a color
export function pickSwatch(px: Uint8ClampedArray, width: number, height: number, ix: number, iy: number): Swatch | null {
  const rgb = pixelAt(px, width, height, ix, iy);
  if (!rgb) return null;
  const [h, s, l] = hsl(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
  if (s < NEUTRAL_SAT || l < 0.06 || l > 0.96) return null;
  return { hue: h, rgb };
}

export const findSwatch = (list: Swatch[], hue: number) => list.findIndex((s) => hueDistance(s.hue, hue) < SAME_HUE);

// the two HSL bands a hue falls between, the one it is nearer first
export function squareBands(hue: number): { bands: [number, number]; weights: [number, number] } {
  const w = hueBandWeights(hue);
  const ks = w.map((x, k) => [x, k] as const).filter(([x]) => x > 0).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const a = ks[0]?.[1] ?? 0, b = ks[1]?.[1] ?? a;
  return { bands: [a, b], weights: [w[a], a === b ? 0 : w[b]] };
}

const lumId = (k: number) => `hsl_lum_${BANDS[k][0]}`;
const satId = (k: number) => `hsl_sat_${BANDS[k][0]}`;

// a square at `hue` set to `light` (Luminance) and `rich` (Saturation),
// each -100..100: the nearer band takes the whole amount, the other its
// share by distance, as the band would move a color between them
export function squareWrite(hue: number, light: number, rich: number): [string, number][] {
  const { bands: [a, b], weights: [wa, wb] } = squareBands(hue);
  const clamp = (v: number) => Math.max(-100, Math.min(100, Math.round(v)));
  const out: [string, number][] = [[lumId(a), clamp(light)], [satId(a), clamp(rich)]];
  if (b !== a && wb > 0) out.push([lumId(b), clamp((light * wb) / wa)], [satId(b), clamp((rich * wb) / wa)]);
  return out;
}

// what a square shows: its nearer band's sliders, so the squares and the
// HSL panel never disagree
export function squareRead(hue: number, values: Values): { light: number; rich: number } {
  const a = squareBands(hue).bands[0];
  return { light: values[lumId(a)] ?? 0, rich: values[satId(a)] ?? 0 };
}

// what the squares changed of a photo's HSL sliders this session, for the
// Look section's Reset: each slider's value before a square first moved it
// and the value a square last wrote. Reset puts back only the sliders still
// at what a square wrote: one changed since by hand, by a reset of the
// photo, by undo or a paste is left as it is
export type SquareMemory = Map<number, Map<string, { was: number; wrote: number }>>;
const atWrote = (v: number | undefined, wrote: number) => Math.abs((v ?? 0) - wrote) < 0.5;
export function noteSquareWrite(memory: SquareMemory, photo: number, entries: [string, number][], values: Values) {
  const marks = memory.get(photo) ?? new Map<string, { was: number; wrote: number }>();
  for (const [id, v] of entries) {
    const mark = marks.get(id);
    // a slider moved away from what a square wrote starts again from its
    // value now
    const was = mark && atWrote(values[id], mark.wrote) ? mark.was : values[id] ?? 0;
    marks.set(id, { was, wrote: v });
  }
  memory.set(photo, marks);
}
export function squaresResetEntries(memory: SquareMemory, photo: number | null, values: Values): [string, number][] {
  const marks = photo !== null ? memory.get(photo) : undefined;
  if (!marks) return [];
  return [...marks].filter(([id, m]) => atWrote(values[id], m.wrote) && !atWrote(m.was, m.wrote))
    .map(([id, m]) => [id, m.was]);
}

// a square's name: its nearer band's (BANDS' label, for fieldText)
export const squareName = (hue: number) => BANDS[squareBands(hue).bands[0]][1];

// a square's color at (light, rich), each -100..100: how the photo's color
// would look, for painting the square and its handle. display 0-255
export function shade(rgb: RGB, light: number, rich: number): RGB {
  const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const ks = 1 + (rich / 100) * 0.9, kl = 2 ** ((light / 100) * 0.75);
  return rgb.map((v) => Math.max(0, Math.min(255, (y + (v - y) * ks) * kl))) as RGB;
}
