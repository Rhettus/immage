// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Color calibration (channelmixerrgb.c) custom illuminant LCh <-> CIE xyY
// conversions and Bauhaus slider track gradients, ported from
// darktable/src/common/colorspaces_inline_conversions.h and illuminants.h.

export const ILLUM_HUE_MAX = 360;
export const ILLUM_CHROMA_SOFT_MAX = 100;
export const ILLUM_CHROMA_HARD_MAX = 300;
export const ILLUM_CHROMA_STEP = 0.1;

// Range inputs need both value and max on their step. An x/y float32
// round-trip can land just below 300; off-grid values let WebKit sanitize the
// range down to 299.9 while the readout rounds to 300.0. Round the track up
// so the hard max stays reachable, and snap only the displayed value/neutral
// so engine writes and hue-edit derivations keep their unrounded chroma.
export function illuminantChromaTrackMax(chroma: number): number {
  const stepped = Math.ceil(chroma / ILLUM_CHROMA_STEP) * ILLUM_CHROMA_STEP;
  return Math.min(ILLUM_CHROMA_HARD_MAX, Math.max(ILLUM_CHROMA_SOFT_MAX, stepped));
}

export function snapIlluminantChroma(chroma: number): number {
  const stepped = Math.round(chroma / ILLUM_CHROMA_STEP) * ILLUM_CHROMA_STEP;
  return Math.min(ILLUM_CHROMA_HARD_MAX, Math.max(0, stepped));
}

const D50_UV: readonly [number, number] = [0.20915914598542354, 0.488075320769787];
const TWO_PI = Math.PI * 2;

// dt_xyY_to_Luv + dt_Luv_to_Lch at Y = 1 (L = 100)
export function xyYToLch(x: number, y: number): { hue: number; chroma: number } {
  const denom = -2 * x + 12 * y + 3;
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) return { hue: 0, chroma: 0 };
  const uPrime = (4 * x) / denom;
  const vPrime = (9 * y) / denom;
  const uStar = 1300 * (uPrime - D50_UV[0]);
  const vStar = 1300 * (vPrime - D50_UV[1]);
  const chroma = Math.hypot(uStar, vStar);
  let rad = Math.atan2(vStar, uStar);
  if (rad < 0) rad += TWO_PI;
  return { hue: (rad * 180) / Math.PI, chroma };
}

// dt_Lch_to_Luv + dt_Luv_to_xyY at L = 100
export function lchToXy(hueDeg: number, chroma: number): [number, number] {
  const rad = (hueDeg * Math.PI) / 180;
  const uStar = chroma * Math.cos(rad);
  const vStar = chroma * Math.sin(rad);
  const uPrime = uStar / 1300 + D50_UV[0];
  const vPrime = vStar / 1300 + D50_UV[1];
  const denom = 6 * uPrime - 16 * vPrime + 12;
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) return [0.3457, 0.3585];
  return [(9 * uPrime) / denom, (4 * vPrime) / denom];
}

// illuminant_xy_to_RGB (illuminants.h) using dt_XYZ_to_Rec709_D50
function illuminantXyToCss(x: number, y: number): string {
  const safeY = Math.abs(y) < 1e-6 ? 1e-6 : y;
  const X = x / safeY;
  const Y = 1;
  const Z = (1 - x - safeY) / safeY;
  const rLin = 3.1338561 * X - 1.6168667 * Y - 0.4906146 * Z;
  const gLin = -0.9787684 * X + 1.9161415 * Y + 0.0334540 * Z;
  const bLin = 0.0719453 * X - 0.2289914 * Y + 1.4052427 * Z;
  const maxRgb = Math.max(rLin, gLin, bLin, 1e-6);
  const gamma = (v: number) => {
    const c = Math.max(0, v / maxRgb);
    return Math.round(Math.min(1, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
  };
  return `rgb(${gamma(rLin)}, ${gamma(gLin)}, ${gamma(bLin)})`;
}

let cachedHueTrack: string | null = null;
export function illuminantHueTrack(): string {
  if (cachedHueTrack) return cachedHueTrack;
  const stops: string[] = [];
  for (let i = 0; i <= 12; i++) {
    const stop = i / 12;
    const [x, y] = lchToXy(stop * ILLUM_HUE_MAX, 50);
    stops.push(`${illuminantXyToCss(x, y)} ${(stop * 100).toFixed(1)}%`);
  }
  cachedHueTrack = `linear-gradient(to right, ${stops.join(", ")})`;
  return cachedHueTrack;
}

export function illuminantChromaTrack(hueDeg: number, maxChroma: number): string {
  const stops: string[] = [];
  for (let i = 0; i <= 8; i++) {
    const stop = i / 8;
    const [x, y] = lchToXy(hueDeg, stop * maxChroma);
    stops.push(`${illuminantXyToCss(x, y)} ${(stop * 100).toFixed(1)}%`);
  }
  return `linear-gradient(to right, ${stops.join(", ")})`;
}
