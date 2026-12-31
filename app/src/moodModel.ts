// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Mood (Color Grading > Mood): one pad, x Rich (-100) .. Muted (+100) and
// y Airy (-100) .. Deep (+100), the photo's own colors as balls, Black and
// White, and a light on a picked subject. this is the look as numbers: the
// target formula, the module parameters that render it, the photo's
// measurements and the record Mood keeps in its curve instance. pure: no
// React, no session. notes/mood/engine-proof/mood.py is the reference the
// formula and the mapping were fitted with
import type { Params, Values } from "./manifest";
import { displayHue } from "./colorgrading";

export const MOOD_X = "mood_x", MOOD_Y = "mood_y";
export const MOOD_L22 = "mood_l22", MOOD_L50 = "mood_l50", MOOD_C985 = "mood_c985";
export const MOOD_LIGHT = "mood_light", MOOD_OWN = "mood_own";
// 1 while the photo has a Mood subject (the mask MOOD_MASK): set by Pick and Clear, never pasted
export const MOOD_SUBJECT = "mood_subject";
export const MOOD_MASK = "mood subject";
export const isMoodMask = (name: string) => name === MOOD_MASK;
export const MOOD_BLACK = "mood_black", MOOD_WHITE = "mood_white";
export const MOOD_BLACK_WARM = "mood_black_warm", MOOD_WHITE_WARM = "mood_white_warm";
export const BALLS = 5;                    // four of the photo's hues and one vivid accent
export const ACCENT = 4;
export const KEEPS = 2;
export const hueId = (k: number) => `mood_hue${k}`;
export const strId = (k: number) => `mood_str${k}`;
export const tintId = (k: number) => `mood_tint${k}`;
export const keepId = (k: number) => `mood_keep${k}`;
export const NONE = -1;                    // an unset hue or measurement
// Color harmony: a primary color, a rule that places its partner colors
// (complementary, split, analogous), their balance and the amount
export const HARM_RULE = "mood_harm_rule", HARM_HUE = "mood_harm_hue", HARM_SPREAD = "mood_harm_spread";
export const HARM_SHIFT = "mood_harm_shift", HARM_BAL = "mood_harm_bal", HARM_AMT = "mood_harm_amt";
export const RULE_OFF = 0, RULE_COMPLEMENTARY = 1, RULE_SPLIT = 2, RULE_ANALOGOUS = 3;

// every Mood value, in the order the record keeps them (section 5 of the
// design note): never reorder, append
export const MOOD_IDS: string[] = [
  MOOD_X, MOOD_Y, MOOD_L22, MOOD_L50, MOOD_C985,
  ...Array.from({ length: BALLS }, (_, k) => hueId(k)),
  ...Array.from({ length: BALLS }, (_, k) => strId(k)),
  ...Array.from({ length: BALLS }, (_, k) => tintId(k)),
  MOOD_BLACK, MOOD_WHITE, MOOD_BLACK_WARM, MOOD_WHITE_WARM,
  ...Array.from({ length: KEEPS }, (_, k) => keepId(k)),
  MOOD_LIGHT, MOOD_OWN, MOOD_SUBJECT,
  HARM_RULE, HARM_HUE, HARM_SPREAD, HARM_SHIFT, HARM_BAL, HARM_AMT,
];
// the photo's own facts, measured once: not the user's settings
export const MEASURED_IDS = new Set([MOOD_SUBJECT, MOOD_L22, MOOD_L50, MOOD_C985, ...Array.from({ length: BALLS }, (_, k) => hueId(k))]);

export const moodNeutral = (id: string): number =>
  id === MOOD_OWN ? 1 : MEASURED_IDS.has(id) || id.startsWith("mood_keep") || id === HARM_HUE ? NONE : 0;

// the user's settings at their neutral: measurements and ball hues do not
// count, they only describe the photo
export function moodOn(v: Values): boolean {
  for (const id of MOOD_IDS) {
    if (MEASURED_IDS.has(id)) continue;
    if ((v[id] ?? moodNeutral(id)) !== moodNeutral(id)) return true;
  }
  return false;
}
// what changes the picture, as opposed to what only waits for a subject:
// Light and Keeps-own-color do nothing without one
export const padOf = (v: Values) => ({ x: clamp1((v[MOOD_X] ?? 0) / 100), y: clamp1((v[MOOD_Y] ?? 0) / 100) });
const clamp1 = (n: number) => Math.max(-1, Math.min(1, Number.isFinite(n) ? n : 0));
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

// ------------------------------------------------------------------ color

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const LIN8 = Float32Array.from({ length: 256 }, (_, i) => lin(i / 255));

// OKLab of a linear sRGB color
export function oklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
// an sRGB hex color for an OKLab lightness, chroma and hue, clipped: the balls' faces
export function oklchHex(L: number, C: number, hDeg: number): string {
  const h = (hDeg * Math.PI) / 180, a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
               -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
               -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  return "#" + rgb.map((c) => {
    const v = clamp(c, 0, 1);
    const e = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(e * 255).toString(16).padStart(2, "0");
  }).join("");
}

export const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
export const hueDist = (a: number, b: number) => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
};

// ------------------------------------------------------------ measurements

export type Measure = { l22: number; l50: number; c985: number };
export type Ball = { hue: number; chroma: number; lightness: number; share: number };

// L22, L50 and chroma98.5 of the photo before Mood, and its balls: the
// main hues of a chroma-weighted hue histogram, and one small vivid accent
export function measure(px: Uint8ClampedArray | Uint8Array, channels = 4): { meas: Measure; balls: Ball[] } {
  const n = Math.floor(px.length / channels);
  const L = new Float32Array(n), C = new Float32Array(n), H = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * channels;
    const [l, a, b] = oklab(LIN8[px[o]], LIN8[px[o + 1]], LIN8[px[o + 2]]);
    L[i] = l; C[i] = Math.hypot(a, b); H[i] = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  }
  const pct = (arr: Float32Array, p: number) => {
    if (!arr.length) return 0;
    const s = Float32Array.from(arr).sort();
    return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
  };
  const meas = { l22: pct(L, 22), l50: pct(L, 50), c985: pct(C, 98.5) };
  return { meas, balls: findBalls(L, C, H) };
}

const BINS = 72;
function findBalls(L: Float32Array, C: Float32Array, H: Float32Array): Ball[] {
  const hist = new Float64Array(BINS), lsum = new Float64Array(BINS), csum = new Float64Array(BINS);
  let total = 0;
  for (let i = 0; i < L.length; i++) {
    if (C[i] <= 0.03) continue;
    const k = Math.min(BINS - 1, Math.floor(H[i] / (360 / BINS)));
    hist[k] += C[i]; lsum[k] += L[i] * C[i]; csum[k] += C[i] * C[i]; total += C[i];
  }
  if (total <= 0) return [];
  // smoothed over 5 bins (25°), around the circle
  const sm = Array.from({ length: BINS }, (_, k) => {
    let s = 0;
    for (let d = -2; d <= 2; d++) s += hist[(k + d + BINS) % BINS];
    return s / 5;
  });
  const at = (k: number): Ball => {
    let w = 0, l = 0, c = 0;
    for (let d = -2; d <= 2; d++) { const j = (k + d + BINS) % BINS; w += hist[j]; l += lsum[j]; c += csum[j]; }
    return { hue: (k + 0.5) * (360 / BINS), chroma: w ? c / w : 0, lightness: w ? l / w : 0.5, share: w / total };
  };
  const peaks: number[] = [];
  for (let k = 0; k < BINS; k++) {
    const v = sm[k];
    if (v >= sm[(k + 1) % BINS] && v > sm[(k - 1 + BINS) % BINS]) peaks.push(k);
  }
  peaks.sort((a, b) => sm[b] - sm[a]);
  const out: Ball[] = [];
  for (const k of peaks) {
    const b = at(k);
    if (b.share < 0.04 || out.some((o) => hueDist(o.hue, b.hue) < 25)) continue;
    out.push(b);
    if (out.length === ACCENT) break;
  }
  out.sort((a, b) => a.hue - b.hue);
  // the accent: the most saturated small cluster, away from the main hues
  const vivid = new Float64Array(BINS);
  let n = 0;
  for (let i = 0; i < L.length; i++) {
    if (C[i] < 0.12) continue;
    vivid[Math.min(BINS - 1, Math.floor(H[i] / (360 / BINS)))]++; n++;
  }
  let best = -1, bestC = 0;
  for (let k = 0; k < BINS && n; k++) {
    let cnt = 0;
    for (let d = -1; d <= 1; d++) cnt += vivid[(k + d + BINS) % BINS];
    const share = cnt / L.length, hue = (k + 0.5) * (360 / BINS);
    if (share < 0.002 || share > 0.03 || out.some((o) => hueDist(o.hue, hue) < 30)) continue;
    const c = at(k).chroma;
    if (c > bestC) { bestC = c; best = k; }
  }
  if (best >= 0) {
    const b = at(best);
    out[ACCENT] = b;
  }
  return out;
}

// a ball's name, from its hue and color: the key under fields.mood.ball
export function ballName(b: { hue: number; chroma: number; lightness: number }): string {
  const h = b.hue;
  if (h >= 40 && h < 80 && b.chroma < 0.09) return b.lightness > 0.7 ? "beiges" : "browns";
  if (h < 15 || h >= 345) return "reds";
  if (h < 40) return "reds";
  if (h < 80) return "oranges";
  if (h < 125) return "yellows";
  if (h < 175) return "greens";
  if (h < 215) return "teals";
  if (h < 275) return "blues";
  if (h < 320) return "purples";
  return "pinks";
}

// ------------------------------------------------------------- the target

const SKIN: [number, number] = [45, 65];
export const MUTE_MAX = 0.78;
export const skinBand = (h: number) =>
  smoothstep(SKIN[0] - 10, SKIN[0], h) * (1 - smoothstep(SKIN[1], SKIN[1] + 10, h));
export const keptWeight = (h: number, kept: number[]) =>
  kept.length ? 1 - smoothstep(26, 52, Math.min(...kept.map((k) => hueDist(h, k)))) : 0;
export const boostOf = (c985: number) => 0.35 * clamp((0.18 - c985) / 0.1, 0, 1);

// the pad's share of a hue's color, before the balls: 1 leaves it, 0.22 is
// full Muted. `muteHere` false leaves muting out (the subject keeps its color)
export function padStrength(h: number, x: number, kept: number[], c985: number, muteHere = true): number {
  const mute = muteHere ? Math.max(0, x) : 0;
  const k = keptWeight(h, kept);
  return 1 - MUTE_MAX * mute * (1 - k) + mute * k * boostOf(c985);
}

// Deep: a black point at half of L22 with a soft toe as wide, then a mild
// S-curve; Airy: the brief's lift and gamma. both at L, OKLab lightness
export function deepCurve(L: number, deep: number, m: Measure): number {
  if (deep <= 0) return L;
  const bp = 0.5 * deep * clamp(m.l22, 0.09, 0.34);
  const w = Math.max(bp, 1e-6);
  const g = (v: number) => 0.5 * ((v - bp) + Math.sqrt((v - bp) ** 2 + w * w));
  const out = (g(L) - g(0)) / (g(1) - g(0));
  const a = 0.6 * deep;
  return out + a * out * (1 - out) * (2 * out - 1);
}
export function airCurve(L: number, air: number, m: Measure): number {
  if (air <= 0) return L;
  let l = L + 0.24 * air * clamp(1.15 - 0.8 * m.l50, 0.45, 1) * (1 - L) ** 2;
  l = clamp(l, 0, 1);
  return l ** (2 ** (-air * clamp(1.5 * (0.78 - m.l50), 0, 0.7)));
}
// Black and White, -1..1: Black + deeper (a black point), - lifted; White +
// brighter highlights, - softer ones
export function endsCurve(L: number, black: number, white: number): number {
  let l = L;
  if (black > 0) {
    const bp = 0.06 * black, w = bp;
    const g = (v: number) => 0.5 * ((v - bp) + Math.sqrt((v - bp) ** 2 + w * w));
    l = (g(l) - g(0)) / (g(1) - g(0));
  } else if (black < 0) {
    l = -0.06 * black + l * (1 + 0.06 * black);
  }
  if (white > 0) l = l + (l ** (1 / (1 + 0.25 * white)) - l) * smoothstep(0.3, 0.9, l);
  else if (white < 0) l = l + 0.08 * white * smoothstep(0.5, 1, l) * l;
  return clamp(l, 0, 1);
}
export function toneCurve(L: number, v: Values, m: Measure): number {
  const { y } = padOf(v);
  const t = airCurve(deepCurve(L, Math.max(0, y), m), Math.max(0, -y), m);
  return endsCurve(t, clamp1((v[MOOD_BLACK] ?? 0) / 100), clamp1((v[MOOD_WHITE] ?? 0) / 100));
}

export const measureOf = (v: Values): Measure => ({
  l22: (v[MOOD_L22] ?? NONE) >= 0 ? v[MOOD_L22] : 0.25,
  l50: (v[MOOD_L50] ?? NONE) >= 0 ? v[MOOD_L50] : 0.45,
  c985: (v[MOOD_C985] ?? NONE) >= 0 ? v[MOOD_C985] : 0.1,
});
export const measured = (v: Values) => (v[MOOD_L22] ?? NONE) >= 0;
export const keptOf = (v: Values) =>
  Array.from({ length: KEEPS }, (_, k) => v[keepId(k)] ?? NONE).filter((h) => h >= 0);
export type BallEdit = { hue: number; str: number; tint: number };
export const ballsOf = (v: Values): BallEdit[] =>
  Array.from({ length: BALLS }, (_, k) => ({ hue: v[hueId(k)] ?? NONE, str: (v[strId(k)] ?? 0) / 100,
                                              tint: v[tintId(k)] ?? 0 })).filter((b) => b.hue >= 0);

// ---------------------------------------------------------------- mapping
// colorequal's eight nodes, at their OKLab hues (mood.py, node_oklab_hues):
// the equalizer measures hue in darktable UCS, so OKLab degrees are mapped
// through the same eight sRGB anchors app/src/colorequal.ts uses
export const NODE_NAMES = ["red", "orange", "yellow", "green", "cyan", "blue", "lavender", "magenta"] as const;
export const NODE_OKLAB = [31.25, 68.25, 118.5, 158, 198.75, 235.5, 282.75, 346];
// UCS degrees per OKLab degree at each node: a tint in OKLab degrees,
// turned into the node's hue shift
const ANCHOR_OK = [29.23, 52.78, 109.77, 142.5, 194.77, 264.05, 293.77, 328.36];
const ANCHOR_UCS = [-3, 32, 80, 118, 175, 260, 276, 298];
export function ucsPerOklab(h: number): number {
  const n = ANCHOR_OK.length;
  for (let i = 0; i < n; i++) {
    const a = ANCHOR_OK[i], b = i + 1 < n ? ANCHOR_OK[i + 1] : ANCHOR_OK[0] + 360;
    const hh = h < ANCHOR_OK[0] ? h + 360 : h;
    if (hh >= a && hh < b) {
      const ua = ANCHOR_UCS[i], ub = i + 1 < n ? ANCHOR_UCS[i + 1] : ANCHOR_UCS[0] + 360;
      return (ub - ua) / (b - a);
    }
  }
  return 1;
}

const RICH_VIB = 0.7, RICH_CG = 0.15, SKIN_K = 0.2;
const BALL_SPREAD = 32;                    // degrees: a ball's change fades over its neighbors
export const ballWeight = (h: number, ball: number) => Math.exp(-((hueDist(h, ball) / BALL_SPREAD) ** 2));

// does the subject's surround carry the muting (a subject, and it keeps its color)?
export const hasSubject = (v: Values) => (v[MOOD_SUBJECT] ?? 0) > 0;
export const muteOnSurround = (v: Values) => hasSubject(v) && (v[MOOD_OWN] ?? 1) !== 0;

// ------------------------------------------------------------ color harmony
// the primary and its partners in OKLab degrees, which reads as opposite in a
// photo (skin pairs with teal, red with cyan), not an artist's red-yellow-blue
// wheel. complementary: one partner opposite; split: two either side of the
// opposite; analogous: two neighbors. the spread and shift are the user's
// changes to the rule's angles, made by dragging a partner on the wheel
export const RULE_SPREAD = [0, 0, 30, 30];
const wrap = (h: number) => ((h % 360) + 360) % 360;
export const signedDist = (to: number, from: number) => ((((to - from) % 360) + 540) % 360) - 180;
export type Harmony = { rule: number; primary: number; partners: number[]; center: number; bal: number; amt: number };
export function harmonyGeometry(rule: number, primary: number, spread: number, shift: number) {
  const center = wrap(primary + (rule === RULE_ANALOGOUS ? 0 : 180) + shift);
  const s = rule === RULE_COMPLEMENTARY ? 0 : Math.max(5, RULE_SPREAD[rule] + spread);
  return { center, partners: rule === RULE_COMPLEMENTARY ? [center] : [wrap(center - s), wrap(center + s)] };
}
export function harmonyOf(v: Values): Harmony | null {
  const rule = Math.round(v[HARM_RULE] ?? 0), primary = v[HARM_HUE] ?? NONE;
  const amt = clamp((v[HARM_AMT] ?? 0) / 100, 0, 1);
  if (rule <= RULE_OFF || rule > RULE_ANALOGOUS || primary < 0 || amt <= 0) return null;
  const g = harmonyGeometry(rule, primary, v[HARM_SPREAD] ?? 0, v[HARM_SHIFT] ?? 0);
  return { rule, primary, ...g, bal: clamp1((v[HARM_BAL] ?? 0) / 100), amt };
}
const HARM_SPREAD_W = 34;                  // degrees: how far a harmony color's family reaches
const famW = (h: number, c: number) => Math.exp(-((hueDist(h, c) / HARM_SPREAD_W) ** 2));
// a hue's weights: its closeness to the primary, to the nearest partner, and to neither
export function harmonyWeights(h: number, g: Harmony) {
  const wp = famW(h, g.primary), wq = Math.max(...g.partners.map((q) => famW(h, q)));
  return { wp, wq, rest: 1 - Math.max(wp, wq) };
}
const HARM_GAIN = 0.4, HARM_MUTE = 0.55, HARM_PULL = 0.3;
// what harmony asks of a hue's strength: Balance moves weight between the
// primary's family and the partners' (+ the primary, - the partners), and
// the colors in neither are muted. `mute` false leaves the muting out (it
// goes to the surround when the subject keeps its color)
export function harmonySat(h: number, g: Harmony, mute = true): number {
  const { wp, wq, rest } = harmonyWeights(h, g);
  const lift = 1 + g.amt * HARM_GAIN * (g.bal * wp - g.bal * wq + 0.5 * (wp + wq) * (1 - Math.abs(g.bal)));
  return lift * (mute ? 1 - g.amt * HARM_MUTE * rest : 1);
}
// hues in neither family lean toward the nearest harmony color, up to 20 degrees
export function harmonyPull(h: number, g: Harmony): number {
  const { rest } = harmonyWeights(h, g);
  const near = [g.primary, ...g.partners].reduce((a, c) => (hueDist(h, c) < hueDist(h, a) ? c : a));
  return clamp(g.amt * HARM_PULL * rest * signedDist(near, h), -20, 20);
}
// a rule to start from, from the photo's main colors: two families about
// opposite already make a pair (orange earth, blue sky); otherwise the
// largest family and its neighbors. the primary: skin when the photo has it,
// else the largest family
export function suggestHarmony(balls: { hue: number; share: number }[]): { rule: number; primary: number } | null {
  const main = balls.slice(0, ACCENT).filter((b) => b && b.hue >= 0).sort((a, b) => b.share - a.share);
  if (!main.length) return null;
  const skin = main.find((b) => skinBand(b.hue) > 0.5);
  const primary = (skin ?? main[0]).hue;
  const opposite = main.some((b) => hueDist(b.hue, primary) > 140);
  return { rule: opposite ? RULE_COMPLEMENTARY : RULE_ANALOGOUS, primary: Math.round(primary) };
}

// the desired color strength at each node: what the pad and the balls ask
export function nodeStrengths(v: Values, muteHere: boolean): { sat: number[]; hue: number[] } {
  const { x } = padOf(v), rich = Math.max(0, -x);
  const m = measureOf(v), kept = keptOf(v), balls = ballsOf(v), harm = harmonyOf(v);
  const sat: number[] = [], hue: number[] = [];
  for (const h of NODE_OKLAB) {
    let d = padStrength(h, x, kept, m.c985, muteHere);
    if (rich > 0) d *= 1 - SKIN_K * rich * skinBand(h);
    let shift = 0;
    if (harm) { d *= harmonySat(h, harm, muteHere); shift += harmonyPull(h, harm); }
    for (const b of balls) {
      const w = ballWeight(h, b.hue);
      d *= 1 + b.str * w;
      shift += b.tint * w;
    }
    sat.push(clamp(1 + (Math.max(0, d) - 1) / 2, 0, 2));
    hue.push(clamp(shift * ucsPerOklab(h), -180, 180));
  }
  return { sat, hue };
}

// the muting alone, for the surround mask's color equalizer when the subject keeps its color
export function muteNodes(v: Values): number[] {
  const { x } = padOf(v), m = measureOf(v), kept = keptOf(v), harm = harmonyOf(v);
  return NODE_OKLAB.map((h) => {
    const d = padStrength(h, x, kept, m.c985) * (harm ? 1 - harm.amt * HARM_MUTE * harmonyWeights(h, harm).rest : 1);
    return clamp(1 + (d - 1) / 2, 0, 2);
  });
}

export function colorequalParams(v: Values): Params {
  const { sat, hue } = nodeStrengths(v, !muteOnSurround(v));
  const p: Params = { threshold: 0, use_filter: 0, contrast: 0, smoothing_hue: 1, hue_shift: 0 };
  NODE_NAMES.forEach((n, k) => { p[`sat_${n}`] = sat[k]; p[`hue_${n}`] = hue[k]; p[`bright_${n}`] = 1; });
  return p;
}
const ceNeutral = (p: Params) =>
  NODE_NAMES.every((n) => Math.abs(p[`sat_${n}`] - 1) <= 1e-6 && Math.abs(p[`hue_${n}`] ?? 0) <= 1e-6);
export const colorequalOn = (v: Values) => !ceNeutral(colorequalParams(v));

// the muting the subject skips: on the surround only (the mask inverted)
export function muteParams(v: Values): Params {
  const sat = muteOnSurround(v) ? muteNodes(v) : NODE_NAMES.map(() => 1);
  const p: Params = { threshold: 0, use_filter: 0, contrast: 0, smoothing_hue: 1, hue_shift: 0 };
  NODE_NAMES.forEach((n, k) => { p[`sat_${n}`] = sat[k]; p[`hue_${n}`] = 0; p[`bright_${n}`] = 1; });
  return p;
}
export const muteOn = (v: Values) => !ceNeutral(muteParams(v));

// warm and cool in color balance rgb's hue: 60 renders orange, 240 blue (colorgrading.ts, MEASURED)
const WARM_H = 60, COOL_H = 240, END_CHROMA = 0.12;
export function colorbalanceParams(v: Values): Params {
  const rich = Math.max(0, -padOf(v).x);
  const bw = clamp1((v[MOOD_BLACK_WARM] ?? 0) / 100), ww = clamp1((v[MOOD_WHITE_WARM] ?? 0) / 100);
  return {
    vibrance: RICH_VIB * rich, chroma_global: RICH_CG * rich, saturation_global: 0, contrast: 0,
    shadows_H: bw >= 0 ? WARM_H : COOL_H, shadows_C: END_CHROMA * Math.abs(bw),
    highlights_H: ww >= 0 ? WARM_H : COOL_H, highlights_C: END_CHROMA * Math.abs(ww),
  };
}
export const colorbalanceOn = (v: Values) => {
  const p = colorbalanceParams(v);
  return p.vibrance !== 0 || p.chroma_global !== 0 || p.shadows_C !== 0 || p.highlights_C !== 0;
};

// harmony's tint, in its own color balance rgb instance (the surround only
// while there is a subject, so skin is never tinted): the partners' center
// in the shadows and midtones, the primary in the highlights; analogous
// tints all three toward the primary. Balance shifts the tint the same way
// it shifts the colors
const HARM_TINT = 0.045;
export function harmonyParams(v: Values): Params {
  const g = harmonyOf(v);
  const p: Params = { vibrance: 0, chroma_global: 0, saturation_global: 0, contrast: 0,
                      shadows_H: 0, shadows_C: 0, midtones_H: 0, midtones_C: 0, highlights_H: 0, highlights_C: 0 };
  if (!g) return p;
  const low = g.rule === RULE_ANALOGOUS ? g.primary : g.center;
  const wLow = 0.5 - 0.5 * g.bal, wHigh = 0.5 + 0.5 * g.bal;
  p.shadows_H = cbAngleOf(low); p.shadows_C = HARM_TINT * g.amt * (g.rule === RULE_ANALOGOUS ? 0.8 : 2 * wLow);
  // faces sit in the midtones: without a subject to keep them out, half the tint there
  p.midtones_H = cbAngleOf(low);
  p.midtones_C = (hasSubject(v) ? 0.6 : 0.3) * p.shadows_C;
  p.highlights_H = cbAngleOf(g.primary); p.highlights_C = 0.3 * HARM_TINT * g.amt * (g.rule === RULE_ANALOGOUS ? 1 : 2 * wHigh);
  return p;
}
export const harmonyOn = (v: Values) => harmonyOf(v) !== null;
// color balance rgb's angle whose tint shows an OKLab hue: through the
// display hue it renders (colorgrading.ts displayHue, measured)
const CB_TABLE = Array.from({ length: 720 }, (_, i) => displayHue(i / 2));
const hslHue = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d === 0) return 0;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return wrap(h * 60);
};
export function cbAngleOf(oklabHue: number): number {
  const target = hslHue(oklchHex(0.65, 0.1, oklabHue));
  let best = 0, gap = 1e9;
  CB_TABLE.forEach((d, i) => { const e = hueDist(d, target); if (e < gap) { gap = e; best = i / 2; } });
  return best;
}

// the curve: nodes at L³ to f(L)³ (a neutral's OKLab L is the cube root
// of its linear value), RGB linked
export const CURVE_L = [0, .05, .1, .15, .2, .25, .3, .35, .4, .45, .5, .55, .6, .65, .7, .75, .8, .87, .94, 1];
export const CURVE_NODES = CURVE_L.length;
export const curveOn = (v: Values) => {
  const { y } = padOf(v);
  return y !== 0 || (v[MOOD_BLACK] ?? 0) !== 0 || (v[MOOD_WHITE] ?? 0) !== 0;
};

// the record: Mood's values in the curve's green and blue channels, which
// darktable does not render in linked mode. x at k/19, so they stay valid
// curves; y each value scaled into 0..1 by its range below (the schema's
// range for a node), after RECORD_MAGIC, which marks record version 1
export const RECORD_MAGIC = 0.7071;
const SLOTS = 2 * CURVE_NODES;
// The record's last slot holds how many values it carries, so a value added
// to MOOD_IDS later reads as neutral from an older record rather than as the
// 0 its unused slot holds. A record without the count carries the first 29.
const COUNT_SLOT = SLOTS - 1, LEGACY_COUNT = 29;
export const RANGE: Record<string, [number, number]> = Object.fromEntries(MOOD_IDS.map((id) => [id,
  id === MOOD_X || id === MOOD_Y || id === HARM_BAL || id.startsWith("mood_black") || id.startsWith("mood_white") ? [-100, 100]
  : id === HARM_RULE ? [0, 3]
  : id === HARM_HUE ? [-1, 360]
  : id === HARM_SPREAD ? [-25, 60]
  : id === HARM_SHIFT ? [-60, 60]
  : id === HARM_AMT ? [0, 100]
  : id === MOOD_L22 || id === MOOD_L50 || id === MOOD_C985 ? [-1, 1]
  : id.startsWith("mood_hue") || id.startsWith("mood_keep") ? [-1, 360]
  : id.startsWith("mood_str") ? [-100, 120]
  : id.startsWith("mood_tint") ? [-60, 60]
  : id === MOOD_LIGHT ? [0, 100] : [0, 1]]));
const encode = (id: string, n: number) => { const [a, b] = RANGE[id]; return clamp((n - a) / (b - a), 0, 1); };
const decode = (id: string, n: number) => { const [a, b] = RANGE[id]; return a + clamp(n, 0, 1) * (b - a); };

export function rgbcurveParams(v: Values): Params {
  const m = measureOf(v), { y } = padOf(v);
  const p: Params = { curve_autoscale: 0, compensate_middle_grey: 0, preserve_colors: y < 0 ? 0 : 1 };
  const record = [RECORD_MAGIC, ...MOOD_IDS.map((id) => encode(id, v[id] ?? moodNeutral(id)))];
  record[COUNT_SLOT] = MOOD_IDS.length / SLOTS;
  for (let ch = 0; ch < 3; ch++) {
    p[`curve_num_nodes[${ch}]`] = CURVE_NODES;
    p[`curve_type[${ch}]`] = 2;
    for (let k = 0; k < CURVE_NODES; k++) {
      const L = CURVE_L[k];
      p[`curve_nodes[${ch}][${k}].x`] = ch === 0 ? L ** 3 : k / (CURVE_NODES - 1);
      p[`curve_nodes[${ch}][${k}].y`] = ch === 0 ? Math.max(0, toneCurve(L, v, m)) ** 3
        : record[(ch - 1) * CURVE_NODES + k] ?? 0;
    }
  }
  return p;
}
export const rgbcurveFields = (): string[] => {
  const f = ["curve_autoscale", "compensate_middle_grey", "preserve_colors"];
  for (let ch = 0; ch < 3; ch++) {
    f.push(`curve_num_nodes[${ch}]`, `curve_type[${ch}]`);
    for (let k = 0; k < CURVE_NODES; k++) f.push(`curve_nodes[${ch}][${k}].x`, `curve_nodes[${ch}][${k}].y`);
  }
  return f;
};
// a float32 round trip leaves 7e-6 of noise: whole-step values come back whole
const round = (id: string, n: number) =>
  id === MOOD_L22 || id === MOOD_L50 || id === MOOD_C985 ? +n.toFixed(4) : Math.round(n * 10) / 10;
// is there a record (or a foreign instance of that name)?
export const hasRecord = (p: Params) => Math.abs((p["curve_nodes[1][0].y"] ?? 0) - RECORD_MAGIC) < 1e-3;
// the values back from the record; all neutral when there is none
export function readRecord(p: Params): Values {
  const out: Values = Object.fromEntries(MOOD_IDS.map((id) => [id, moodNeutral(id)]));
  const at = (i: number) => p[`curve_nodes[${1 + Math.floor(i / CURVE_NODES)}][${i % CURVE_NODES}].y`];
  if (Math.abs((at(0) ?? 0) - RECORD_MAGIC) > 1e-3) return out;
  const count = Math.round((at(COUNT_SLOT) ?? 0) * SLOTS) || LEGACY_COUNT;
  MOOD_IDS.forEach((id, i) => {
    if (i >= count || i + 1 >= COUNT_SLOT) return;
    const n = at(i + 1);
    if (Number.isFinite(n)) out[id] = round(id, decode(id, n));
  });
  return out;
}

// ------------------------------------------------------------ the subject
// Light on the subject: up to +1 EV on it with its highlights held back;
// down to -2.4 EV around it, only -0.9 EV when fully Airy
const lightOf = (v: Values) => hasSubject(v) ? clamp((v[MOOD_LIGHT] ?? 0) / 100, 0, 1) : 0;
export const subjectEv = (v: Values) => +(1.0 * lightOf(v)).toFixed(3);
export function surroundEv(v: Values): number {
  const air = Math.max(0, -padOf(v).y);
  return +(-(2.4 - 1.5 * air) * lightOf(v)).toFixed(3);
}

// the words for the pad's position: [side, amount] pairs, for "Muted 40 · Deep 20"
export function moodParts(v: Values): { side: "rich" | "muted" | "airy" | "deep"; amount: number }[] {
  const out: { side: "rich" | "muted" | "airy" | "deep"; amount: number }[] = [];
  const x = Math.round(v[MOOD_X] ?? 0), y = Math.round(v[MOOD_Y] ?? 0);
  if (x) out.push({ side: x > 0 ? "muted" : "rich", amount: Math.abs(x) });
  if (y) out.push({ side: y > 0 ? "deep" : "airy", amount: Math.abs(y) });
  return out;
}
