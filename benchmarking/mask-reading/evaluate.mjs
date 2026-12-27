// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// How well maskReading.ts reads masks, on the scenes scenes.mjs saved: masks
// simulated on each photo's own areas and tones, whose meaning is known, read
// as the copy reads them. No engine; the same --seed gives the same masks.
//   node benchmarking/mask-reading/evaluate.mjs --scenes <dir> [--json out.json] [--seed 1]
// Reports, over a sweep of thresholds: areas read right and wrong, tones read
// right, shapes that meant nothing read as something; then at the shipped
// threshold the review's cases (a dab beside an area, a whole-photo brush),
// how often the Subject model can be skipped, how long a reading takes, and,
// for pairs of photos with the same area, how often matching ends further
// from that photo's area than copying in place.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import '../../verify/paste-fixture.mjs';
const R = await import('../../app/src/maskReading.ts');
const { shapeCoverage } = await import('../../app/src/masks.ts');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const dir = arg('scenes'), jsonOut = arg('json', null), seed = +arg('seed', 1);
if (!dir) { console.error('--scenes <dir>'); process.exit(2); }
let state = seed >>> 0;
const rand = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const between = (a, b) => a + (b - a) * rand();

// ------------------------------------------------------------ scenes
const scenes = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => +f.slice(0, -5)).sort((a, b) => a - b).map((n) => {
  const meta = JSON.parse(readFileSync(join(dir, `${n}.json`), 'utf8'));
  const buf = readFileSync(join(dir, `${n}.bin`)), len = meta.w * meta.h;
  const at = (k) => new Float32Array(buf.buffer.slice(buf.byteOffset + k * len * 4, buf.byteOffset + (k + 1) * len * 4));
  const areas = Object.fromEntries(meta.kinds.map((k, i) => [k, at(i)]));
  return { n, w: meta.w, h: meta.h, areas, ev: at(meta.kinds.length), times: meta.times };
});
const share = (a) => { let n = 0; for (const v of a) if (v > 0.5) n++; return n / a.length; };
const map = (a, f) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = f(a[i], i); return o; };
const grow = (a, g, r) => map(R.box(map(a, (v) => (v > 0.5 ? 1 : 0)), g, r), (v) => (v > 1e-6 ? 1 : 0));
const shrink = (a, g, r) => map(R.box(map(a, (v) => (v > 0.5 ? 1 : 0)), g, r), (v) => (v > 1 - 1e-6 ? 1 : 0));
const soften = (a, g, r) => map(R.box(R.box(a, g, r), g, r), (v) => Math.min(1, Math.max(0, v)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ------------------------------------------------------------ simulated masks
// an area brushed over by hand: past its edge (loose) or short of it (tight),
// with a soft brush edge
const brushed = (a, g, loose) => {
  const r = Math.max(1, Math.round(g.w * between(0.005, 0.035)));
  return soften(loose ? grow(a, g, r) : shrink(a, g, r), g, Math.max(1, Math.round(r / 2)));
};
const brush = (points, size) => ({ type: 'brush', points, size, hardness: between(0.3, 0.8), density: 1 });
// a stroke or a spot that follows nothing on the photo
const nothing = (g) => {
  const k = Math.floor(rand() * 3);
  if (k === 0) {
    const pts = Array.from({ length: 2 + Math.floor(rand() * 3) }, () => [between(0.1, 0.9), between(0.1, 0.9)]);
    return shapeCoverage(brush(pts, between(0.04, 0.15)), g.w, g.h, g.w, g.h);
  }
  if (k === 1) return shapeCoverage({ type: 'ellipse', x: between(0.2, 0.8), y: between(0.2, 0.8), rx: between(0.05, 0.2), ry: between(0.05, 0.2), angle: between(0, 180), feather: 0.05 }, g.w, g.h, g.w, g.h);
  const a = shapeCoverage(brush([[between(0.1, 0.9), between(0.1, 0.9)]], between(0.03, 0.08)), g.w, g.h, g.w, g.h);
  const b = shapeCoverage(brush([[between(0.1, 0.9), between(0.1, 0.9)]], between(0.03, 0.08)), g.w, g.h, g.w, g.h);
  return map(a, (v, i) => Math.max(v, b[i]));
};
// a dab away from an area: a point outside it, far from its edge
function dabAway(a, g) {
  const far = map(grow(a, g, Math.round(g.w * 0.12)), (v) => 1 - v);
  const spots = [];
  for (let i = 0; i < far.length; i++) if (far[i]) spots.push(i);
  if (!spots.length) return null;
  const i = spots[Math.floor(rand() * spots.length)];
  return shapeCoverage(brush([[(i % g.w + 0.5) / g.w, (Math.floor(i / g.w) + 0.5) / g.h]], between(0.03, 0.06)), g.w, g.h, g.w, g.h);
}

const masks = [];
for (const s of scenes) {
  const g = { w: s.w, h: s.h };
  for (const [kind, a] of Object.entries(s.areas)) {
    const f = share(a);
    if (f < 0.03 || f > 0.7) continue;
    masks.push({ s, kind: 'area', want: { kind: 'area', area: kind }, cov: brushed(a, g, true) });
    masks.push({ s, kind: 'area', want: { kind: 'area', area: kind }, cov: brushed(a, g, false) });
    const dab = dabAway(a, g);
    if (dab) masks.push({ s, kind: 'dab', want: { kind: 'area', area: kind }, cov: brushed(a, g, true), dab });
  }
  const sorted = Float32Array.from(s.ev).sort(), q = (p) => sorted[Math.floor(p * (sorted.length - 1))];
  for (const [p, dark] of [[0.15, true], [0.25, true], [0.8, false], [0.9, false]]) {
    const level = q(p), band = map(s.ev, (v) => (dark ? v < level : v > level) ? 1 : 0);
    if (share(band) < 0.05 || share(band) > 0.6) continue;
    masks.push({ s, kind: 'tone', dark, cov: soften(band, g, 1) });
  }
  for (let k = 0; k < 4; k++) masks.push({ s, kind: 'nothing', cov: nothing(g) });
  masks.push({ s, kind: 'whole', cov: new Float32Array(s.w * s.h).fill(1) });
}

// ------------------------------------------------------------ reading
const sceneOf = (s, skip = []) => ({ w: s.w, h: s.h, ev: s.ev, areas: Object.fromEntries(Object.entries(s.areas).filter(([k]) => !skip.includes(k))) });
const full = new Map(), noSubject = new Map();
const readMs = [];
for (const m of masks) {
  if (m.kind === 'whole' || m.kind === 'dab') continue;
  if (!full.has(m.s)) full.set(m.s, sceneOf(m.s));
  if (!noSubject.has(m.s)) noSubject.set(m.s, sceneOf(m.s, ['subject']));
  const t = performance.now();
  m.best = R.bestReading(m.cov, full.get(m.s));
  readMs.push(performance.now() - t);
  // as maskScene.ts does it: without the Subject model first, with it only when unsure
  const first = R.bestReading(m.cov, noSubject.get(m.s));
  m.twoStep = first.score >= 0.8 ? first : m.best;
  m.skipsSubject = first.score >= 0.8;
}
const THRESHOLDS = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8];
const at = (r, t) => (r.score >= t ? r.desc : null);
const of = (kind) => masks.filter((m) => m.kind === kind && m.best);
const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
const sweep = THRESHOLDS.map((t) => {
  const areas = of('area'), tones = of('tone'), none = of('nothing');
  return {
    threshold: t,
    areaRight: pct(areas.filter((m) => same(at(m.best, t), m.want)).length, areas.length),
    areaWrong: pct(areas.filter((m) => at(m.best, t) && !same(at(m.best, t), m.want)).length, areas.length),
    toneRight: pct(tones.filter((m) => { const d = at(m.best, t); return d?.kind === 'tone' && (d.lo === null) === m.dark; }).length, tones.length),
    nothingRead: pct(none.filter((m) => at(m.best, t)).length, none.length),
  };
});

// the review's cases, through meaningOf at the shipped threshold
const plan = (n) => ({ kind: 'drawn', density: 1, shapes: Array.from({ length: n }, () => ({ type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1 })) });
const dabs = masks.filter((m) => m.kind === 'dab').map((m) => R.meaningOf(plan(2), [m.cov, m.dab], full.get(m.s) ?? sceneOf(m.s)));
const dabWants = masks.filter((m) => m.kind === 'dab').map((m) => m.want);
const wholes = masks.filter((m) => m.kind === 'whole').map((m) => R.meaningOf(plan(1), [m.cov], sceneOf(m.s)));
const cases = {
  dabs: dabs.length,
  dabKeptBesideArea: pct(dabs.filter((r, i) => R.isMeaning(r) && R.keptOf(r) === 1 && same(r.read[0].desc, dabWants[i])).length, dabs.length),
  dabCopiedInPlace: pct(dabs.filter((r) => !R.isMeaning(r)).length, dabs.length),
  dabLost: pct(dabs.filter((r) => R.isMeaning(r) && R.keptOf(r) === 0).length, dabs.length),
  wholeInPlace: pct(wholes.filter((r) => r.none === 'whole').length, wholes.length),
};

// pairs: a brushed area pasted on another photo with that area
const resample = (a, from, to) => {
  const o = new Float32Array(to.w * to.h);
  for (let j = 0; j < to.h; j++) for (let i = 0; i < to.w; i++)
    o[j * to.w + i] = a[Math.min(from.h - 1, Math.floor(((j + 0.5) / to.h) * from.h)) * from.w + Math.min(from.w - 1, Math.floor(((i + 0.5) / to.w) * from.w))];
  return o;
};
const pasted = (d, q) => !d ? null : d.kind === 'area' ? q.areas[d.area] ?? new Float32Array(q.w * q.h)
  : d.kind === 'tone' ? R.toneBand(q.ev, d.lo, d.hi, d.feather) : (() => { const b = R.toneBand(q.ev, d.lo, d.hi, d.feather); return map(q.areas[d.area] ?? new Float32Array(q.w * q.h), (v, i) => v * b[i]); })();
let pairs = 0, worse = 0, better = 0, sumIn = 0, sumMatched = 0;
for (const m of of('area')) {
  const d = at(m.twoStep, R.THRESHOLD);
  const others = scenes.filter((q) => q !== m.s && share(q.areas[m.want.area] ?? []) >= 0.03).slice(0, 12);
  for (const q of others) {
    const truth = q.areas[m.want.area], inPlace = resample(m.cov, m.s, q);
    const a = R.iou(inPlace, truth), b = R.iou(pasted(d, q) ?? inPlace, truth);
    pairs++; sumIn += a; sumMatched += b;
    if (b < a - 0.05) worse++;
    if (b > a + 0.05) better++;
  }
}
const sorted = readMs.slice().sort((a, b) => a - b);
const results = {
  photos: scenes.length,
  masks: Object.fromEntries(['area', 'tone', 'nothing', 'dab', 'whole'].map((k) => [k, masks.filter((m) => m.kind === k).length])),
  sweep, cases,
  subject: {
    skipped: pct(of('area').concat(of('tone')).filter((m) => m.skipsSubject).length, of('area').length + of('tone').length),
    changedByTwoSteps: pct(masks.filter((m) => m.best && !same(at(m.best, R.THRESHOLD), at(m.twoStep, R.THRESHOLD))).length, masks.filter((m) => m.best).length),
  },
  pairs: { count: pairs, matchedWorse: pct(worse, pairs), matchedBetter: pct(better, pairs),
           meanIouInPlace: Math.round((1000 * sumIn) / pairs) / 1000, meanIouMatched: Math.round((1000 * sumMatched) / pairs) / 1000 },
  readingMs: { median: +sorted[Math.floor(sorted.length / 2)].toFixed(1), p95: +sorted[Math.floor(sorted.length * 0.95)].toFixed(1), first: +readMs[0].toFixed(1) },
  // medians per photo: the Subject model's area, the landscape model's
  // slowest area (its one run), and the luminance maps
  modelMs: Object.fromEntries([['subject', (t) => t.subject], ['landscape', (t) => Math.max(...Object.entries(t).filter(([k]) => R.AREA_KINDS[k] === 'scene').map(([, v]) => v))],
                               ['luminance', (t) => t.luminance]].map(([k, f]) => {
    const v = scenes.map((s) => f(s.times)).sort((a, b) => a - b);
    return [k, v[Math.floor(v.length / 2)]];
  })),
};
console.log(JSON.stringify(results, null, 2));
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 2) + '\n');
