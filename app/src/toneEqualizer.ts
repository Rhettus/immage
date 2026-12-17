// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

export const TONE_BANDS = ["noise", "ultra_deep_blacks", "deep_blacks", "blacks", "shadows", "midtones",
                          "highlights", "whites", "speculars"] as const;
export const TONE_BAND_EV = TONE_BANDS.map((_, i) => i - 8);
export const TONE_SIGMA = Math.fround(Math.SQRT2);
export const smoothingPosition = (sigma: number) => 2 * Math.log2(sigma) - 1;
export const smoothingSigma = (position: number) => Math.fround(TONE_SIGMA ** Math.fround(Math.fround(position) + 1));

const f32 = Math.fround;
const centers = Array.from({ length: 8 }, (_, i) => f32((i - 7) * 8 / 7));
const denominator = (sigma: number) => f32(2 * sigma * sigma);
const gaussian = (distance: number, denom: number) =>
  f32(Math.exp(f32(-f32(distance * distance) / denom)));

// toneequal.c builds A in float. choleski.h solves A'A × x = A'y in double
// precision, then casts the weights back to float.
function fitGains(gains: number[], sigma: number): number[] | null {
  const denom = denominator(sigma);
  const a = TONE_BAND_EV.map((ev) => centers.map((center) => gaussian(f32(ev - center), denom)));
  const lower = centers.map(() => centers.map(() => 0));
  const forward = centers.map(() => 0);
  const weights = centers.map(() => 0);
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j <= i; j++) {
      const dot = a.reduce((sum, row) => sum + row[i] * row[j], 0);
      let product = 0;
      for (let k = 0; k < j; k++) product += lower[i][k] * lower[j][k];
      const pivot = dot - product;
      if (i === j && !(pivot > 0)) return null;
      lower[i][j] = i === j ? Math.sqrt(pivot) : pivot / lower[j][j];
    }
    let rhs = a.reduce((sum, row, k) => sum + row[i] * gains[k], 0);
    for (let j = 0; j < i; j++) rhs -= lower[i][j] * forward[j];
    forward[i] = rhs / lower[i][i];
  }
  for (let i = centers.length - 1; i >= 0; i--) {
    let rhs = forward[i];
    for (let j = centers.length - 1; j > i; j--) rhs -= lower[j][i] * weights[j];
    weights[i] = rhs / lower[i][i];
  }
  return weights.map(f32);
}

export const fitToneBands = (bands: number[], sigma: number) => fitGains(bands.map((ev) => f32(2 ** ev)), sigma);

export function toneCorrection(exposure: number, weights: number[], sigma: number): number {
  const ev = f32(Math.min(0, Math.max(-8, exposure)));
  const denom = denominator(sigma);
  const gain = centers.reduce((sum, center, i) =>
    f32(sum + f32(gaussian(f32(ev - center), denom) * weights[i])), 0);
  return f32(Math.log2(Math.min(4, Math.max(0.25, gain))));
}

// Dragging offsets all nine bands with a Gaussian around the pointer, then
// resamples the fitted correction at the fixed bands (toneequal.c).
export function dragToneBands(bands: number[], sigma: number, exposure: number, offset: number) {
  const blend = denominator(f32(f32(sigma * sigma) / 2));
  const gains = bands.map((ev, i) => f32(f32(2 ** ev) *
    f32(2 ** f32(gaussian(f32(TONE_BAND_EV[i] - exposure), blend) * offset))));
  const weights = fitGains(gains, sigma);
  return weights && TONE_BAND_EV.map((ev) => toneCorrection(ev, weights, sigma));
}
