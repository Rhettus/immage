// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// HSL <-> sRGB conversions matching darktable's common/colorspaces.h
// (`hsl2rgb` and `rgb2hsl`), plus CSS slider tracks for hue/saturation.

export const HUE_TRACK =
  "linear-gradient(to right, #ff0000 0%, #ffff00 16.6%, #00ff00 32.2%, #00ffff 49.8%, #0000ff 66.4%, #ff00ff 83%, #ff0000 100%)";

export const saturationTrack = (hue: number): string =>
  `linear-gradient(to right, rgb(51,51,51) 0%, hsl(${Math.round((((hue % 1) + 1) % 1) * 360)}, 100%, 50%) 100%)`;

export const splittoningBalanceTrack = (shadowHue: number, highlightHue: number): string =>
  `linear-gradient(to right, hsl(${Math.round((((shadowHue % 1) + 1) % 1) * 360)}, 100%, 50%) 0%, hsl(${Math.round((((highlightHue % 1) + 1) % 1) * 360)}, 100%, 50%) 100%)`;

const hue2rgb = (m1: number, m2: number, hue: number): number =>
  hue < 1 ? m1 + (m2 - m1) * hue
  : hue < 3 ? m2
  : hue < 4 ? m1 + (m2 - m1) * (4 - hue)
  : m1;

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 1) + 1) % 1;
  const sat = Math.min(1, Math.max(0, s));
  const lig = Math.min(1, Math.max(0, l));
  if (sat === 0) return [lig, lig, lig];
  const m2 = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const m1 = 2 * lig - m2;
  const h6 = hue * 6;
  return [
    hue2rgb(m1, m2, h6 < 4 ? h6 + 2 : h6 - 4),
    hue2rgb(m1, m2, h6),
    hue2rgb(m1, m2, h6 > 2 ? h6 - 2 : h6 + 4),
  ];
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const pmax = Math.max(r, g, b);
  const pmin = Math.min(r, g, b);
  const delta = pmax - pmin;
  let h = 0;
  let s = 0;
  const l = (pmin + pmax) / 2;
  if (delta !== 0) {
    s = l < 0.5
      ? delta / Math.max(pmax + pmin, 1.52587890625e-05)
      : delta / Math.max(2 - pmax - pmin, 1.52587890625e-05);
    if (pmax === r) h = (g - b) / delta;
    else if (pmax === g) h = 2 + (b - r) / delta;
    else h = 4 + (r - g) / delta;
    h /= 6;
    if (h < 0) h += 1;
    else if (h > 1) h -= 1;
  }
  return [h, Math.min(1, Math.max(0, s)), Math.min(1, Math.max(0, l))];
}
