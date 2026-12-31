// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Look pad (Basic > Look): one position, x Soft (-100) .. Crisp (+100)
// and y Dark (-100) .. Bright (+100), as amounts of Basic's controls. the
// one source for the pad's own instances (manifest.ts, the "#look" maps),
// the sliders' layer markers, the live map and the tests. pure: no React,
// no session
export const LOOK_X = "look_x";
export const LOOK_Y = "look_y";
// how far the whole pad reaches, in percent: 100 is the table below, and
// every amount scales with it. kept with the photo in the pad's exposure
// instance (manifest.ts), so the anchors read the position back through it
export const LOOK_STRENGTH = "look_strength";
export const STRENGTH_MIN = 50, STRENGTH_MAX = 200;
// the pad's position while it is off center: Auto (App.tsx, pasteDefaults.ts)
// sets the pad to the center while it measures, as it does the sliders, and
// puts these back afterwards, so the look stays on top of what Auto chose
// rather than being measured as part of the photo
export const lookHeld = (v: Record<string, number | undefined>): [string, number][] =>
  (v[LOOK_X] ?? 0) !== 0 || (v[LOOK_Y] ?? 0) !== 0 ? [[LOOK_X, v[LOOK_X] ?? 0], [LOOK_Y, v[LOOK_Y] ?? 0]] : [];
export const lookCentered = (held: [string, number][]): [string, number][] => held.map(([id]) => [id, 0]);
export const clampStrength = (v: number | undefined) =>
  Math.max(STRENGTH_MIN, Math.min(STRENGTH_MAX, Number.isFinite(v) ? v! : 100));

// gentle at the center, strong at the edges
const EASE = 1.35;
export const ease = (v: number) => Math.sign(v) * Math.abs(v) ** EASE;
const unease = (v: number) => Math.sign(v) * Math.abs(v) ** (1 / EASE);

// what the pad adds, in each control's own units: exposure in EV, the rest
// as their ±100 sliders. clarity and texture are the pad's contrast &
// texture instance's medium and fine details, as hundredths of a gain
export type LookAdds = {
  exposure: number; contrast: number; highlights: number; shadows: number; whites: number; blacks: number;
  clarity: number; texture: number; dehaze: number; vibrance: number; saturation: number; vignette: number;
};
export const LOOK_ADD_KEYS = ["exposure", "contrast", "highlights", "shadows", "whites", "blacks", "clarity",
  "texture", "dehaze", "vibrance", "saturation", "vignette"] as const;

// each control's amount at a full corner of each side: Bright (b), Dark (d),
// Crisp (c), Soft (s). exposure follows y alone and clarity x alone, so
// either reads the pad's position back (lookYFromExposure, lookXFromClarity)
// tuned on engine renders of a backlit landscape RAW: Bright lifts mostly
// through the shadows and color, not exposure; Dark keeps some shadow detail
export const LOOK_TABLE: Record<keyof LookAdds, { b?: number; d?: number; c?: number; s?: number }> = {
  exposure: { b: 0.42, d: -0.4 },
  contrast: { b: 0, d: 18, c: 14, s: -14 },
  highlights: { b: -22, d: -28 },
  shadows: { b: 55, d: -24 },
  whites: { b: 24, d: -10 },
  blacks: { b: 8, d: -24 },
  clarity: { c: 48, s: -36 },
  texture: { c: 32, s: -22 },
  dehaze: { c: 22, s: -16 },
  vibrance: { b: 32, d: -8, c: 16 },
  saturation: { b: 8, d: -14, s: -6 },
  vignette: { d: -30 },
};

// the pad's amounts at (x, y), each -100..100, at a strength in percent
export function lookAdds(x: number, y: number, strength = 100): LookAdds {
  const Y = ease(clampLook(y) / 100), X = ease(clampLook(x) / 100);
  const k = clampStrength(strength) / 100;
  const b = Math.max(Y, 0) * k, d = Math.max(-Y, 0) * k, c = Math.max(X, 0) * k, s = Math.max(-X, 0) * k;
  const out = {} as LookAdds;
  for (const k of LOOK_ADD_KEYS) {
    const r = LOOK_TABLE[k];
    // a table entry is the amount at its side's edge: Dark's are negative
    // where they darken, so the side's weight multiplies the signed amount
    out[k] = (r.b ?? 0) * b + (r.d ?? 0) * d + (r.c ?? 0) * c + (r.s ?? 0) * s;
  }
  return out;
}

export const clampLook = (v: number) => Math.max(-100, Math.min(100, Number.isFinite(v) ? v : 0));

// the anchors: the position on one axis from the instance that depends on
// it alone. a value past the table's ends reads as the end
const anchor = (v: number, up: number, down: number) => {
  const k = Math.min(1, v / (v >= 0 ? up : down));
  return (v >= 0 ? 100 : -100) * unease(k);
};
export const lookYFromExposure = (ev: number, strength = 100) =>
  anchor(ev / (clampStrength(strength) / 100), LOOK_TABLE.exposure.b!, LOOK_TABLE.exposure.d!);
export const lookXFromClarity = (clarity: number, strength = 100) =>
  anchor(clarity / (clampStrength(strength) / 100), LOOK_TABLE.clarity.c!, LOOK_TABLE.clarity.s!);

// the Basic (and Effects) controls the pad adds to, in their own units: the
// sliders draw this share as their layer. the detail controls are Clarity's
// and Texture's on contrast & texture, the pad's own module for them
export const LOOK_LAYER: Record<string, (a: LookAdds) => number> = {
  exposure: (a) => a.exposure,
  contrast: (a) => a.contrast,
  highlights: (a) => a.highlights,
  shadows: (a) => a.shadows,
  whites: (a) => a.whites,
  blacks: (a) => a.blacks,
  detail_clarity_gain_medium: (a) => a.clarity / 100,
  detail_texture_gain_fine: (a) => a.texture / 100,
  dehaze: (a) => a.dehaze,
  vibrance: (a) => a.vibrance,
  saturation: (a) => a.saturation,
  vig_amount: (a) => a.vignette,
};

// the share worth drawing, or 0: under half a step it would not show
export function lookLayer(id: string, x: number, y: number, step: number, strength = 100): number {
  const f = LOOK_LAYER[id];
  if (!f || (!x && !y)) return 0;
  const v = f(lookAdds(x, y, strength));
  return Math.abs(v) >= step / 2 ? v : 0;
}

// the pad's position as words, for its value text and the section's heading
export function lookParts(x: number, y: number): { side: "bright" | "dark" | "crisp" | "soft"; amount: number }[] {
  const out: { side: "bright" | "dark" | "crisp" | "soft"; amount: number }[] = [];
  const yy = Math.round(y), xx = Math.round(x);
  if (yy) out.push({ side: yy > 0 ? "bright" : "dark", amount: Math.abs(yy) });
  if (xx) out.push({ side: xx > 0 ? "crisp" : "soft", amount: Math.abs(xx) });
  return out;
}

// ------------------------------------------------------------- the live map

// the map's grid: 3 x 3 renders of the photo, i across (Soft, center,
// Crisp), j down (Bright, center, Dark). small ones fill the pad's surface;
// between those at the view's size the page blends the nearest four, in the
// pad's eased units, so a drag shows at once over the photo; the engine renders the
// exact look when the drag ends
export const MAP_GRID = 3;
export const gridLook = (i: number, j: number) => ({ x: -100 + 100 * i, y: 100 - 100 * j });
// the long side of a surface frame: enough for a photo of this aspect (width
// over height) shown whole inside a pad of w x h screen pixels, in steps of 50
export function surfaceSize(w: number, h: number, aspect: number): number {
  const a = aspect > 0 && Number.isFinite(aspect) ? aspect : 1.5;
  const across = Math.min(w, h * a);
  return Math.max(200, Math.ceil(Math.max(across, across / a) / 50) * 50);
}
export const gridKey = (i: number, j: number) => `${i},${j}`;

// the center first, then the corners, then the edges' middles
export const mapOrder = (): [number, number][] =>
  [[1, 1], [0, 0], [2, 0], [0, 2], [2, 2], [1, 0], [0, 1], [2, 1], [1, 2]];

// the frames around the dot at (x, y) first, nearest first, then the rest
// in mapOrder: after an edit the part of the pad the dot is on is the look
// in use, and the far parts can wait
export function mapOrderFrom(x: number, y: number): [number, number][] {
  const { i, j, fx, fy } = blendAt(x, y);
  const around: [[number, number], number][] = [
    [[i, j], (1 - fx) * (1 - fy)], [[i + 1, j], fx * (1 - fy)], [[i, j + 1], (1 - fx) * fy], [[i + 1, j + 1], fx * fy]];
  const first = around.sort((a, b) => b[1] - a[1]).map(([ij]) => ij);
  const has = (p: [number, number]) => first.some(([a, b]) => a === p[0] && b === p[1]);
  return [...first, ...mapOrder().filter((p) => !has(p))];
}

// which of the map's frames to render again: `edits` is the edit each was
// rendered with. a slider moved while they rendered leaves some with the edit
// before it and some with the one after, side by side; those not of the
// edit now are brought up to it. frames all of one edit stay, though sliders
// have moved since: the map does not follow each move
export function mixedFrames(edits: Map<string, string>, now: string): string[] {
  if (new Set(edits.values()).size < 2) return [];
  return [...edits].filter(([, e]) => e !== now).map(([k]) => k);
}

// the four frames around (x, y) and their weights: the top-start one is
// (i, j); fx toward i + 1, fy toward j + 1
export function blendAt(x: number, y: number): { i: number; j: number; fx: number; fy: number } {
  const gx = ease(clampLook(x) / 100) + 1, gy = 1 - ease(clampLook(y) / 100);
  const i = Math.min(1, Math.floor(gx)), j = Math.min(1, Math.floor(gy));
  return { i, j, fx: gx - i, fy: gy - j };
}
