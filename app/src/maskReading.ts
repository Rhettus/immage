// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What a drawn mask covers, so a paste can make it again on each photo
// instead of copying the shapes to the same place. Pure: the maps come from
// the caller (App's readCopyMasks: the AI models' areas and the scene
// luminance of the source photo, on a small grid), and so does each shape's
// coverage (masks.ts, shapeCoverage).
//
// A mask drawn with brushes and hard-edged ellipses is compared with every
// description the maps allow: an area (Sky, Subject, ...), the tones below
// or above a level, or the dark or bright part of an area. The simplest that
// covers it wins, if it covers it well enough; a loose brush spills past
// what it means and a careful one stops short of it, so each description is
// also tried spread a little, and an area shrunk a little or as an ellipse
// would cover it. Otherwise the mask stays a shape in
// place. Gradients and feathered ellipses keep their falloff only in place,
// so a mask with one is not read; a brush's density goes across as the
// mask's opacity. A stroke away from what the rest of the mask was read as
// stays in place beside the area it found.
// An AI mask's brush fixes are read in context: what a stroke changed in the
// mask, against what each description would change. A stroke that adds or
// takes away an area goes as that area; one that matches nothing may be a fix
// of the model's mistake on this photo, and the copy dialog lets it be left
// out. Without any area to read against, an AI mask's strokes stay in place.
// benchmarking/mask-reading/ measures the threshold and the choices.
import type { Drawn, LuminanceRange, Mask, ObjectShape, Shape } from "./masks";
import { isPixel, isRange } from "./masks";

export type Grid = { w: number; h: number };
export type Scene = Grid & {
  // each AI area's coverage, 0-1, by engine kind (sky, subject, ...)
  areas: Record<string, Float32Array>;
  // each point's scene luminance in EV, as luminance ranges read it; null
  // when it could not be had
  ev: Float32Array | null;
  // the AI areas' outlines, for the object shapes a reading becomes
  paths?: Record<string, ObjectShape["paths"]>;
};
export type Desc =
  | { kind: "area"; area: string }
  | { kind: "tone"; lo: number | null; hi: number | null; feather: number }
  | { kind: "combo"; area: string; lo: number | null; hi: number | null; feather: number };
// `cand`: the description's candidate, for where it reaches
export type Reading = { desc: Desc | null; score: number; cand?: Cand };

// how well a description must cover a mask to stand for it
// (benchmarking/mask-reading/README.md has the measurements)
export const THRESHOLD = 0.65;
// a looser reading costs a little, so a tight one wins a tie; a part of an
// area costs more than an area or a tone alone
const LOOSER = 0.03, COMBO = 0.04;
// a loose brush's spill, as shares of the grid's width
const SPREAD = [0.02, 0.04];
// the luminance range a tone reading becomes: its soft edge in EV, a quarter
// of the source's spread of tones (5% to 95%) up to this: a fixed edge of
// 1 EV took in most of a photo whose tones span little more than that
export const TONE_FEATHER = 1;
const TONE_FEATHERS = [0.1, 0.25, 0.5, 1];
export function toneFeather(ev: Float32Array): number {
  const sorted = Float32Array.from(ev).sort(), q = (p: number) => sorted[Math.floor(p * (sorted.length - 1))];
  return Math.min(TONE_FEATHER, Math.max(0.1, Math.round(((q(0.95) - q(0.05)) / 4) * 20) / 20));
}
// areas smaller than this share of the photo are not offered
const MIN_AREA = 0.03;
// a tone that takes in more of the photo than this, or less than this, is
// not offered: a brush over nearly everything is not "the shadows", and a
// sliver of tones means something else on another photo
const TONE_SHARE = [0.03, 0.8];
// a mask covering this much of the photo is the same in place on any photo
const WHOLE = 0.85;
// an ellipse feathered over more than this share of its radius is soft
const SOFT_FEATHER = 0.1;
const PATH_SOFT_FEATHER = 0.02;
// a stroke with less than this share inside what the mask was read as is
// away from it
const INSIDE = 0.5;
// a subtract that later strokes painted back, but for this share of what it
// took, is undone; a later stroke that gave back less than this share of it
// only grazes it
const UNDONE = 0.2, GRAZE = 0.1;
// a reading this good stands whatever other areas a model could add: the
// Subject model, by far the slowest, runs only for masks read less surely
const SURE = 0.8;

// ------------------------------------------------------------ map helpers
// a box blur of radius r, separable, edges clamped
export function box(a: Float32Array, g: Grid, r: number): Float32Array {
  if (r < 1) return a;
  const { w, h } = g, tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = 2 * r + 1;
  for (let j = 0; j < h; j++) {
    const row = j * w;
    let s = 0;
    for (let k = -r; k <= r; k++) s += a[row + Math.min(w - 1, Math.max(0, k))];
    for (let i = 0; i < w; i++) {
      tmp[row + i] = s / n;
      s += a[row + Math.min(w - 1, i + r + 1)] - a[row + Math.max(0, i - r)];
    }
  }
  for (let i = 0; i < w; i++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + i];
    for (let j = 0; j < h; j++) {
      out[j * w + i] = s / n;
      s += tmp[Math.min(h - 1, j + r + 1) * w + i] - tmp[Math.max(0, j - r) * w + i];
    }
  }
  return out;
}

const map = (a: Float32Array, f: (v: number, i: number) => number) => {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = f(a[i], i);
  return out;
};
// grown by r: any point within reach of the region
const dilate = (a: Float32Array, g: Grid, r: number) => map(box(map(a, (v) => (v > 0.5 ? 1 : 0)), g, r), (v) => (v > 1e-6 ? 1 : 0));
// shrunk by r: the points at least r inside the region
const erode = (a: Float32Array, g: Grid, r: number) => map(box(map(a, (v) => (v > 0.5 ? 1 : 0)), g, r), (v) => (v > 1 - 1e-6 ? 1 : 0));
// a feathered edge, as a brush's soft edge gives
const soft = (a: Float32Array, g: Grid, r: number) => map(box(box(a, g, r), g, r), (v) => Math.min(1, Math.max(0, v)));

// soft intersection over union of two 0-1 maps
export function iou(a: Float32Array, b: Float32Array): number {
  let lo = 0, hi = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x < y) { lo += x; hi += y; } else { lo += y; hi += x; }
  }
  return hi > 0 ? lo / hi : 1;
}

const share = (a: Float32Array) => { let n = 0; for (const v of a) if (v > 0.5) n++; return n / a.length; };

// the luminance range { lo, hi, feather f } on the scene, as the engine
// draws it: whole from lo up to hi, fading linearly in scene luminance over
// f EV beyond each end (masks.ts, rangeChannels)
const linear = new WeakMap<Float32Array, Float32Array>();
export function toneBand(ev: Float32Array, lo: number | null, hi: number | null, f = TONE_FEATHER): Float32Array {
  let y = linear.get(ev);
  if (!y) { y = map(ev, (x) => 2 ** x); linear.set(ev, y); }
  const ramp = (v: number, a: number, b: number) => Math.min(1, Math.max(0, (v - a) / (b - a)));
  const l0 = lo === null ? 0 : 2 ** (lo - f), l1 = lo === null ? 0 : 2 ** lo;
  const h0 = hi === null ? 0 : 2 ** hi, h1 = hi === null ? 0 : 2 ** (hi + f);
  return map(y, (v) => Math.min(lo === null ? 1 : ramp(v, l0, l1), hi === null ? 1 : 1 - ramp(v, h0, h1)));
}

// ------------------------------------------------------------ candidates
type Loose = { map: Float32Array; cost: number };
type Cand = { desc: Desc; map: Float32Array; cost: number; loose?: Loose[] };

// the levels tones are cut at: the photo's own EV at every 5% of its points
function levels(ev: Float32Array): number[] {
  const sorted = Float32Array.from(ev).sort();
  const out: number[] = [];
  for (let q = 0.05; q < 0.96; q += 0.05) {
    const v = Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 100) / 100;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

// made once a scene and a set of areas left out: a mask's reading reuses
// another's candidates and their loosened maps
const made = new WeakMap<Scene, Map<string, Cand[]>>();
export function candidates(scene: Scene, skip: string[] = []): Cand[] {
  const key = [...skip].sort().join();
  const hit = made.get(scene)?.get(key);
  if (hit) return hit;
  const out = buildCandidates(scene, skip);
  if (!made.has(scene)) made.set(scene, new Map());
  made.get(scene)!.set(key, out);
  return out;
}
function buildCandidates(scene: Scene, skip: string[]): Cand[] {
  const out: Cand[] = [];
  const areas = Object.entries(scene.areas).filter(([k, a]) => !skip.includes(k) && share(a) > 0.002);
  for (const [k, a] of areas) out.push({ desc: { kind: "area", area: k }, map: a, cost: 0 });
  if (!scene.ev) return out;
  const qs = levels(scene.ev), feather = toneFeather(scene.ev);
  const bands = qs.flatMap((q) => [
    { lo: null, hi: q, map: toneBand(scene.ev!, null, q, feather) },
    { lo: q, hi: null, map: toneBand(scene.ev!, q, null, feather) },
  ]).filter((b) => { const f = share(b.map); return f >= TONE_SHARE[0] && f <= TONE_SHARE[1]; });
  // a tone alone may take any of a few soft edges, whichever fits
  for (const b of bands) out.push({ desc: { kind: "tone", lo: b.lo, hi: b.hi, feather }, map: b.map, cost: 0 });
  for (const f of TONE_FEATHERS) if (f !== feather) for (const b of bands) {
    const m = toneBand(scene.ev, b.lo, b.hi, f), part = share(m);
    if (part >= TONE_SHARE[0] && part <= TONE_SHARE[1]) out.push({ desc: { kind: "tone", lo: b.lo, hi: b.hi, feather: f }, map: m, cost: 0 });
  }
  for (const [k, a] of areas) {
    if (share(a) < MIN_AREA) continue;
    for (const b of bands)
      out.push({ desc: { kind: "combo", area: k, lo: b.lo, hi: b.hi, feather }, map: map(a, (v, i) => v * b.map[i]), cost: COMBO });
  }
  return out;
}

// a candidate as a loose brush covers it, spread by each SPREAD; an area
// also as a careful brush covers it, short of its edges by the same, and as an
// ellipse over it. each with what it costs, kept on the candidate
function loosened(c: Cand, g: Grid): Loose[] {
  if (c.loose) return c.loose;
  const out: Loose[] = [{ map: c.map, cost: 0 }];
  SPREAD.forEach((f, k) => {
    const r = Math.max(1, Math.round(g.w * f));
    out.push({ map: soft(dilate(c.map, g, r), g, r), cost: LOOSER * (k + 1) });
  });
  if (c.desc.kind === "area") {
    SPREAD.forEach((f, k) => {
      const r = Math.max(1, Math.round(g.w * f)), m = erode(c.map, g, r);
      // an area too small to brush inside is not offered so
      if (share(m) >= 0.01) out.push({ map: soft(m, g, Math.max(1, r >> 1)), cost: LOOSER * (k + 1) });
    });
    for (const m of toolFits(c.map, g)) out.push({ map: m, cost: LOOSER * 3 });
  }
  c.loose = out;
  return out;
}

// an ellipse over a region, as the experiment drew one
function ellipseMap(g: Grid, cx: number, cy: number, rx: number, ry: number, feather: number): Float32Array {
  const out = new Float32Array(g.w * g.h), f = feather / Math.max(rx, ry);
  for (let j = 0; j < g.h; j++)
    for (let i = 0; i < g.w; i++) {
      const d = Math.hypot((i / g.w - cx) / rx, (j / g.h - cy) / ry);
      out[j * g.w + i] = Math.min(1, Math.max(0, (1 + f - d) / (2 * f)));
    }
  return out;
}
function toolFits(a: Float32Array, g: Grid): Float32Array[] {
  const T = map(a, (v) => (v > 0.5 ? 1 : 0));
  if (share(T) < 0.01) return [];
  const out: Float32Array[] = [];
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0;
  for (let j = 0; j < g.h; j++)
    for (let i = 0; i < g.w; i++)
      if (T[j * g.w + i]) { const x = i / g.w, y = j / g.h; n++; sx += x; sy += y; sxx += x * x; syy += y * y; }
  const cx = sx / n, cy = sy / n;
  const e = ellipseMap(g, cx, cy, 2 * Math.sqrt(Math.max(0, sxx / n - cx * cx)) + 0.01,
                       2 * Math.sqrt(Math.max(0, syy / n - cy * cy)) + 0.01, 0.04);
  if (iou(e, T) >= 0.5) out.push(e);
  return out;
}

// ------------------------------------------------------------ reading
// the candidates worth loosening: the best by their exact cover. a
// description that spreads to cover a brush already covers most of it
const SHORTLIST = 24;
const shortlist = <T>(cands: T[], score: (c: T) => number) =>
  cands.map((c) => [score(c), c] as const).sort((a, b) => b[0] - a[0]).slice(0, SHORTLIST).map(([, c]) => c);

// the description that covers `drawn` best, or none under THRESHOLD
export function readDrawn(drawn: Float32Array, scene: Scene, cands = candidates(scene)): Reading {
  const best = bestReading(drawn, scene, cands);
  return best.score >= THRESHOLD ? best : { desc: null, score: best.score };
}
// the best description whatever its score (benchmarking/mask-reading/ sweeps
// the threshold over it)
export function bestReading(drawn: Float32Array, scene: Scene, cands = candidates(scene)): Reading {
  let best: Reading = { desc: null, score: -1 };
  for (const c of shortlist(cands, (c) => iou(drawn, c.map) - c.cost)) {
    let s = -Infinity;
    for (const l of loosened(c, scene)) s = Math.max(s, iou(drawn, l.map) - l.cost);
    s -= c.cost;
    if (s > best.score) best = { desc: c.desc, score: s, cand: c };
  }
  return best;
}

// everywhere a reading's description reaches, loosened as it was matched
export function reach(c: Cand, g: Grid): Float32Array {
  const all = loosened(c, g), out = new Float32Array(c.map.length);
  for (const { map: m } of all) for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], m[i]);
  return out;
}

// a stroke of an AI mask, by what it changed: `before` is the mask's
// coverage before it, `stroke` its own. adding a tone or part of an area
// cannot be pasted as a range, which only narrows a mask, so those are not
// offered for adds
export function readStroke(before: Float32Array, stroke: Float32Array, subtract: boolean, scene: Scene,
                           cands: Cand[]): Reading {
  const delta = map(stroke, (v, i) => (subtract ? before[i] * v : Math.max(0, v - before[i])));
  let sum = 0;
  for (const v of delta) sum += v;
  if (sum < 1) return { desc: null, score: 0 };
  const changes = (m: Float32Array) => map(m, (v, k) => (subtract ? v * before[k] : v * (1 - before[k])));
  const offered = cands.filter((c) => subtract || c.desc.kind === "area");
  let best: Reading = { desc: null, score: -1 };
  for (const c of shortlist(offered, (c) => iou(changes(c.map), delta) - c.cost)) {
    let s = -Infinity;
    for (const l of loosened(c, scene)) s = Math.max(s, iou(changes(l.map), delta) - l.cost);
    s -= c.cost;
    if (s > best.score) best = { desc: c.desc, score: s };
  }
  return best.score >= THRESHOLD ? best : { desc: null, score: best.score };
}

// ------------------------------------------------------------ masks
// a shape whose falloff a reading would lose: a gradient, a feathered ellipse or path
export const isSoft = (s: Drawn) => s.type === "gradient"
  || (s.type === "ellipse" && s.feather > SOFT_FEATHER)
  || (s.type === "path" && s.feather > PATH_SOFT_FEATHER);

// the shapes a mask is read from. a mask with ranges, pixels, a depth range
// or a face or object selection is left as it is: those are pasted by what
// they are already. so is a drawn mask with a soft shape, or with brushes of
// different densities: `density`, the one its strokes share, goes across as
// the mask's opacity. a mask starting with a subtract starts whole (combine),
// at full strength, so a lighter brush on it is a second density
export type MaskPlan =
  | { kind: "drawn"; shapes: Drawn[]; density: number }
  | { kind: "ai"; base: string[]; shapes: Drawn[] }
  | null;

export function planOf(m: Mask): MaskPlan {
  // an inverted mask with a range is (1 - shapes) * (1 - range) (masks.ts,
  // combineRanged), so a reading pasted as a range would mean something else
  if (m.invert || m.shapes.some((s) => isRange(s) || isPixel(s))) return null;
  const drawn = m.shapes as Drawn[];
  if (!drawn.length) return null;
  const objects = drawn.filter((s): s is ObjectShape => s.type === "object");
  if (!objects.length) {
    if (drawn.some(isSoft)) return null;
    const densities = new Set(drawn.filter((s) => s.mode !== "subtract").map((s) => (s.type === "brush" ? s.density : 1)));
    if (densities.size !== 1 || (drawn[0].mode === "subtract" && !densities.has(1))) return null;
    return { kind: "drawn", shapes: drawn, density: [...densities][0] };
  }
  // an AI mask with brush or other shapes on it
  if (objects.some((o) => o.depth || !o.ai || !(o.ai.kind in AREA_KINDS))) return null;
  if (objects.length === drawn.length) return null;
  return { kind: "ai", base: [...new Set(objects.map((o) => o.ai!.kind))], shapes: drawn };
}

// the AI areas a reading may name, and which model each comes from
export const AREA_KINDS: Record<string, "subject" | "scene"> = {
  subject: "subject", people: "scene", sky: "scene", water: "scene", vegetation: "scene", mountains: "scene",
  ground: "scene", architecture: "scene", artificial_ground: "scene",
};

// each shape's coverage over the grid, in the mask's order, as maskAt()
// combines them: a mask starting with a subtract starts whole
export function combine(covs: Float32Array[], subtract: boolean[], n = covs.length, use?: (k: number) => boolean): Float32Array {
  const len = covs[0]?.length ?? 0;
  const a = new Float32Array(len).fill(!covs.length || subtract[0] ? 1 : 0);
  for (let k = 0; k < n; k++) {
    if (use && !use(k)) continue;
    for (let i = 0; i < len; i++) a[i] = subtract[k] ? a[i] * (1 - covs[k][i]) : Math.max(a[i], covs[k][i]);
  }
  return a;
}

// what a mask becomes when pasted by meaning: its parts in order, each a
// shape to paste or a stroke kept in place; what it was read as (for the
// copy dialog); and the mask's opacity as a share of its own
export type Part = { shape: Shape; kind: "read" | "kept" | "fix" };
// `unsure`: another area could read it better (SURE)
export type MaskMeaning = {
  unsure: boolean;
  parts: Part[];
  // for a drawn mask, what it was read as; for an AI mask, what each read
  // stroke adds or takes away
  read: { desc: Desc; subtract: boolean }[];
  ai: boolean;
  opacity: number;
};
// why a mask that was asked to match is copied in place after all
export type NoMeaning = { none: "nothing" | "whole" | "strays" | "noAreas"; desc?: Desc; unsure: boolean };
export type MaskResult = MaskMeaning | NoMeaning;
export const isMeaning = (r: MaskResult | undefined): r is MaskMeaning => !!r && "parts" in r;
// strokes kept in place beside what was read, and strokes that matched
// nothing, which the copy may leave out
export const keptOf = (m: MaskMeaning) => m.parts.filter((p) => p.kind === "kept").length;
export const fixesOf = (m: MaskMeaning) => m.parts.filter((p) => p.kind === "fix").length;
// the mask's shapes, with or without the strokes that matched nothing
export const shapesOf = (m: MaskMeaning, keepFixes: boolean): Shape[] =>
  m.parts.filter((p) => p.kind !== "fix" || keepFixes).map((p) => p.shape);

const objectOf = (area: string, scene: Scene, subtract: boolean): ObjectShape => ({
  type: "object", paths: structuredClone(scene.paths?.[area] ?? []), ai: { kind: area, inset: false, backdrop: false },
  ...(subtract && { mode: "subtract" as const }),
});
const rangeOf = (lo: number | null, hi: number | null, feather: number): LuminanceRange =>
  ({ type: "luminance", lo, hi, feather });
const sum = (a: Float32Array) => { let n = 0; for (const v of a) n += v; return n; };
const overlap = (a: Float32Array, b: Float32Array) => { let n = 0; for (let i = 0; i < a.length; i++) n += a[i] * b[i]; return n; };

// `covs`: each of plan.shapes' coverage on the scene's grid
export function meaningOf(plan: NonNullable<MaskPlan>, covs: Float32Array[], scene: Scene): MaskResult {
  const subtract = plan.shapes.map((s) => s.mode === "subtract");
  if (plan.kind === "drawn") return drawnMeaning(plan, covs, subtract, scene);
  // without an area to read against, every stroke would read as a fix: they
  // stay where they are
  if (!Object.keys(scene.areas).length) return { none: "noAreas", unsure: true };
  const cands = candidates(scene, plan.base);
  const parts: Part[] = [], read: MaskMeaning["read"] = [];
  let range: LuminanceRange | null = null, unsure = false;
  plan.shapes.forEach((s, k) => {
    // the mask's own AI area is found again on each photo, as it always is
    if (s.type === "object") { parts.push({ shape: s, kind: "read" }); return; }
    // a soft or partial stroke shapes the mask's edge on this photo
    if (isSoft(s) || (s.type === "brush" && s.density < 1)) { parts.push({ shape: s, kind: "kept" }); return; }
    const r = readStroke(combine(covs, subtract, k), covs[k], subtract[k], scene, cands);
    if (r.score < SURE) unsure = true;
    const d = r.desc;
    // a tone taken away narrows the whole mask, a range, so only as the
    // mask's one range with nothing adding after it; the dark or bright part
    // of an area taken away cannot be a range without cutting the rest too.
    // those, and strokes that read as nothing, may be fixes for this photo
    const later = plan.shapes.slice(k + 1).some((x) => x.mode !== "subtract");
    const carve = d?.kind === "tone" && subtract[k] && !range && !later;
    if (!d || (d.kind !== "area" && !carve)) { parts.push({ shape: s, kind: "fix" }); return; }
    read.push({ desc: d, subtract: subtract[k] });
    if (d.kind === "area") parts.push({ shape: objectOf(d.area, scene, subtract[k]), kind: "read" });
    else range = d.lo !== null ? rangeOf(null, d.lo - d.feather, d.feather) : rangeOf(d.hi! + d.feather, null, d.feather);
  });
  // strokes that match no area are still offered to leave out, even when
  // nothing else was read
  if (!read.length && !parts.some((p) => p.kind === "fix")) return { none: "nothing", unsure };
  if (range) parts.push({ shape: range, kind: "read" });
  return { parts, read, ai: true, opacity: 1, unsure };
}

function drawnMeaning(plan: { shapes: Drawn[]; density: number }, raw: Float32Array[], subtract: boolean[],
                      scene: Scene): MaskResult {
  // read at full strength: the density goes across as the opacity
  const covs = raw.map((c, k) => (plan.density < 1 && !subtract[k] ? c.map((v) => Math.min(1, v / plan.density)) : c));
  const whole = combine(covs, subtract);
  if (share(whole) >= WHOLE) return { none: "whole", unsure: false };
  const r = readDrawn(whole, scene);
  const unsure = r.score < SURE;
  if (!r.desc || !r.cand) return { none: "nothing", unsure };
  // a stroke mostly outside where the reading reaches is something else: a
  // dab on a rock beside a brushed sky
  const near = reach(r.cand, scene);
  const away = new Set(covs.flatMap((c, k) => {
    const n = sum(c);
    return !subtract[k] && n >= 1 && overlap(c, near) / n < INSIDE ? [k] : [];
  }));
  if (away.size) {
    // the rest must still read the same without them, and a range would
    // narrow the strokes kept beside it
    if (r.desc.kind !== "area") return { none: "strays", desc: r.desc, unsure };
    const rest = readDrawn(combine(covs, subtract, covs.length, (k) => !away.has(k)), scene);
    if (JSON.stringify(rest.desc) !== JSON.stringify(r.desc)) return { none: "strays", desc: r.desc, unsure };
  }
  const d = r.desc;
  const read: Shape[] = d.kind === "tone" ? [rangeOf(d.lo, d.hi, d.feather)]
    : d.kind === "area" ? [objectOf(d.area, scene, false)] : [objectOf(d.area, scene, false), rangeOf(d.lo, d.hi, d.feather)];
  const parts: Part[] = read.map((shape) => ({ shape, kind: "read" }));
  // the strokes kept, in their order: those away from the reading, and every
  // subtract that takes something away. a hole inside the area is kept as it
  // is; one trimming the brush past the area's edge may only have suited this
  // photo, as the area brings its own edge, so it is a fix the copy may leave
  // out. one painted back over later is gone; one painted back in part keeps
  // the strokes that did it, as the area alone would leave the whole hole.
  // the opacity carries the density, so kept brushes go at full strength
  const strength = (s: Drawn): Drawn => (s.type === "brush" && s.mode !== "subtract" && plan.density < 1 ? { ...s, density: 1 } : s);
  const repaint = new Map<number, Part["kind"]>();
  plan.shapes.forEach((s, k) => {
    if (away.has(k)) { parts.push({ shape: strength(s), kind: "kept" }); return; }
    if (!subtract[k]) {
      const kind = repaint.get(k);
      if (kind) parts.push({ shape: strength(s), kind });
      return;
    }
    const n = sum(covs[k]), before = combine(covs, subtract, k), taken = map(covs[k], (v, i) => v * before[i]), lost = sum(taken);
    if (n < 1 || lost < 1) return;
    // what the later adds alone leave of it: another subtract keeps its own
    const adds = covs.flatMap((c, j) => (j > k && !subtract[j] ? [{ j, c }] : []));
    if (sum(map(taken, (v, i) => adds.reduce((left, { c }) => Math.min(left, 1 - c[i]), v))) / lost <= UNDONE) return;
    const inside = overlap(covs[k], r.cand!.map) / n >= INSIDE;
    const kind = inside || [...away].some((a) => a < k && overlap(covs[k], covs[a]) >= 1) ? "kept" : "fix";
    parts.push({ shape: s, kind });
    for (const { j, c } of adds)
      if (overlap(taken, c) / lost >= GRAZE && repaint.get(j) !== "kept") repaint.set(j, kind);
  });
  return { parts, read: [{ desc: d, subtract: false }], ai: false, opacity: plan.density, unsure };
}

// the masks maskScene.ts reads, as one message to maskReading.worker.ts
export type ReadJob = { scene: Scene; masks: { name: string; plan: NonNullable<MaskPlan>; covs: Float32Array[] }[] };
export function readAll(job: ReadJob): Record<string, MaskResult> {
  return Object.fromEntries(job.masks.map(({ name, plan, covs }) => [name, meaningOf(plan, covs, job.scene)]));
}
