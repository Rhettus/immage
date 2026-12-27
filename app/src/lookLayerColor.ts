// SPDX-License-Identifier: GPL-3.0-or-later
// The Look pad's orange (--look-layer: a slider's knob ring, its bar and
// readout) in a shade each theme can read: the Dark theme's #f2a33a where it
// has 4.5:1 on both the panel and the card, else the orange of that hue
// with 4.5:1 nearest its lightness (darker on light themes), else, on mid
// grey panels where no orange has 4.5:1 on both, the one with the most
// contrast on the lower of the two. it stays between 25% and 80% lightness,
// so it still reads as the pad's orange, not as white or brown text (the
// mid grey themes' own text is 3.2 to 3.6:1 on their cards).
// applyTheme (themes.ts) sets it.

export const LOOK_LAYER = "#f2a33a";
const HUE = 36, SAT = 1, TARGET = 4.5;

function luminance(hex: string): number {
  const n = parseInt(hex.slice(1, 7), 16);
  const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

export function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function hsl(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return "#" + [0, 8, 4].map((n) => Math.round(f(n) * 255).toString(16).padStart(2, "0")).join("");
}

export function lookLayerColor(backgrounds: string[]): string {
  const score = (c: string) => Math.min(...backgrounds.map((b) => contrast(c, b)));
  if (score(LOOK_LAYER) >= TARGET) return LOOK_LAYER;
  const own = 0.59; // the lightness of #f2a33a
  let best = LOOK_LAYER, bestScore = score(LOOK_LAYER), bestGap = Infinity;
  for (let i = 25; i <= 80; i++) {
    const l = i / 100, c = hsl(HUE, SAT, l), sc = score(c), gap = Math.abs(l - own);
    const meets = sc >= TARGET, bestMeets = bestScore >= TARGET;
    if (meets ? !bestMeets || gap < bestGap : !bestMeets && sc > bestScore) {
      best = c; bestScore = sc; bestGap = gap;
    }
  }
  return best;
}
