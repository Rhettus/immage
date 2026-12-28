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

// up to `max` main colors of a frame (RGBA, display-referred), the most
// weight first: each a 50 degree window of hues, so a color spread over
// neighbors (red-brown leaves) counts whole, and the next at least 50
// degrees from it. Single pass: accumulates per-bin counts and chroma-squared
// weighted RGB directly in typed arrays so each swatch window is summed in O(1).
export function extractPalette(px: Uint8ClampedArray, max = 3): Swatch[] {
  const bins = new Float64Array(BINS);
  const binR = new Float64Array(BINS);
  const binG = new Float64Array(BINS);
  const binB = new Float64Array(BINS);
  const binW = new Float64Array(BINS);
  const inv255 = 1 / 255;
  const binScale = BINS / 360;
  let total = 0;

  for (let i = 0; i < px.length; i += 4) {
    const r8 = px[i], g8 = px[i + 1], b8 = px[i + 2];
    const max8 = r8 > g8 ? (r8 > b8 ? r8 : b8) : (g8 > b8 ? g8 : b8);
    const min8 = r8 < g8 ? (r8 < b8 ? r8 : b8) : (g8 < b8 ? g8 : b8);
    const d8 = max8 - min8;
    if (d8 === 0) continue;
    const sum8 = max8 + min8;
    const l = sum8 * (0.5 * inv255);
    if (l < 0.06 || l > 0.96) continue;
    const s = l > 0.5 ? d8 / (510 - sum8) : d8 / sum8;
    if (s < NEUTRAL_SAT) continue;
    const h = (max8 === r8
      ? (g8 - b8) / d8 + (g8 < b8 ? 6 : 0)
      : max8 === g8
      ? (b8 - r8) / d8 + 2
      : (r8 - g8) / d8 + 4) * 60;
    const b = Math.floor(h * binScale) % BINS;
    bins[b] += 1;
    total += 1;
    const chroma = d8 * inv255;
    const w = chroma * chroma;
    binR[b] += w * r8;
    binG[b] += w * g8;
    binB[b] += w * b8;
    binW[b] += w;
  }
  if (!total) return [];
  const win = new Float64Array(BINS);
  for (let i = 0; i < BINS; i++) {
    let s = 0;
    for (let k = -WINDOW; k <= WINDOW; k++) s += bins[(i + k + BINS) % BINS];
    win[i] = s;
  }
  const used = new Uint8Array(BINS), out: Swatch[] = [];
  while (out.length < max) {
    let best = -1;
    for (let i = 0; i < BINS; i++) if (!used[i] && (best < 0 || win[i] > win[best])) best = i;
    if (best < 0 || win[best] < total * MIN_SHARE) break;
    for (let k = -2 * WINDOW - 1; k <= 2 * WINDOW + 1; k++) used[(best + k + BINS) % BINS] = 1;
    let r = 0, g = 0, b = 0, n = 0;
    for (let k = -WINDOW; k <= WINDOW; k++) {
      const j = (best + k + BINS) % BINS;
      r += binR[j]; g += binG[j]; b += binB[j]; n += binW[j];
    }
    if (!n) {
      out.push({ hue: (best + 0.5) * (360 / BINS), rgb: [128, 128, 128] });
    } else {
      const rgb: RGB = [r / n, g / n, b / n];
      out.push({ hue: hsl(rgb[0] * inv255, rgb[1] * inv255, rgb[2] * inv255)[0], rgb });
    }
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
