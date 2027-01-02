// SPDX-License-Identifier: GPL-3.0-or-later
// maskReading.ts: what a drawn mask covers, and an AI mask's brush strokes
// read by what they changed, on a small synthetic scene.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const data = (source) => 'data:text/javascript,' + encodeURIComponent(source);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './manifest') return { url: data('export const LOCAL_CONTROLS=[];'), shortCircuit: true };
    if (spec.startsWith('.') && !/\.[jt]sx?$/.test(spec)) for (const ext of ['.ts', '.tsx']) {
      const u = new URL(spec + ext, ctx.parentURL); if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, ctx);
    return { format: 'module', source: transformSync(fileURLToPath(url), readFileSync(fileURLToPath(url), 'utf8')).code, shortCircuit: true };
  },
});
const R = await import('../app/src/maskReading.ts');
const { shapeCoverage } = await import('../app/src/masks.ts');

// 96 x 64: sky over the top 40%, a subject in the lower middle, ground below
// the horizon around it; the sky bright, brighter to the right, the ground dark
const w = 96, h = 64, g = { w, h };
const grid = (f) => { const a = new Float32Array(w * h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) a[j * w + i] = f(i / w, j / h); return a; };
const subject = grid((x, y) => (((x - 0.5) / 0.15) ** 2 + ((y - 0.68) / 0.2) ** 2 <= 1 ? 1 : 0));
const sky = grid((x, y) => (y < 0.4 ? 1 : 0));
const ground = grid((x, y) => (y >= 0.4 ? 1 : 0)).map((v, i) => v * (1 - subject[i]));
const ev = grid((x, y) => (y < 0.4 ? 1 + 3 * x : -5 + 2 * x));
for (let i = 0; i < w * h; i++) if (subject[i]) ev[i] = -2;
const paths = { sky: [{ hole: false, points: [[0, 0, 0, 0, 0, 0], [1, 0, 1, 0, 1, 0], [1, 0.4, 1, 0.4, 1, 0.4], [0, 0.4, 0, 0.4, 0, 0.4]] }] };
const scene = { w, h, areas: { sky, ground, subject }, ev, paths };
// a loose brush over a region: grown a little and soft-edged
const brush = (a, r = 3) => R.box(R.box(R.box(a, g, r).map((v) => (v > 1e-6 ? 1 : 0)), g, r), g, r);

test('a loose brush over the sky reads as the sky', () => {
  const r = R.readDrawn(brush(sky), scene);
  assert.deepEqual(r.desc, { kind: 'area', area: 'sky' });
  assert.ok(r.score >= R.THRESHOLD);
});

test('a radial on a spot of ground stays a shape', () => {
  const cov = shapeCoverage({ type: 'ellipse', x: 0.15, y: 0.75, rx: 0.06, ry: 0.06, angle: 0, feather: 0.3 }, w, h, w, h);
  assert.equal(R.readDrawn(cov, scene).desc, null);
});

test('the dark tones read as the shadows, and the bright part of the sky as that', () => {
  const dark = R.readDrawn(R.toneBand(ev, null, -4), scene).desc;
  assert.equal(dark.kind, 'tone');
  assert.equal(dark.lo, null);
  const bright = R.readDrawn(sky.map((v, i) => v * (ev[i] > 2.5 ? 1 : 0)), scene).desc;
  assert.ok(bright.kind === 'combo' && bright.area === 'sky' && bright.lo !== null || bright.kind === 'tone' && bright.lo !== null, JSON.stringify(bright));
});

const stroke = (o = {}) => ({ type: 'brush', points: [[0.1, 0.2], [0.9, 0.2]], size: 0.5, hardness: 0.5, density: 1, ...o });
test('a drawn mask read as an area becomes that AI area, with its outline', () => {
  const m = { name: 'Brush 1', invert: false, values: {}, shapes: [stroke()] };
  const plan = R.planOf(m);
  assert.equal(plan.kind, 'drawn');
  const meaning = R.meaningOf(plan, [brush(sky)], scene);
  assert.deepEqual(R.shapesOf(meaning, true), [{ type: 'object', paths: paths.sky, ai: { kind: 'sky', inset: false, backdrop: false } }]);
  assert.equal(meaning.ai, false);
  assert.equal(meaning.opacity, 1);
});

test('masks already pasted by what they are are not read', () => {
  const ai = { type: 'object', paths: [], ai: { kind: 'sky', inset: false, backdrop: false } };
  assert.equal(R.planOf({ shapes: [ai] }), null, 'an AI mask alone');
  assert.equal(R.planOf({ shapes: [{ type: 'luminance', lo: 0, hi: null, feather: 1 }, { type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1 }] }), null, 'with a range');
  assert.equal(R.planOf({ shapes: [{ ...ai, depth: [0, 0.5] }, { type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1 }] }), null, 'a depth range');
  assert.equal(R.planOf({ shapes: [{ type: 'object', paths: [], ai: { kind: 'object', inset: false, backdrop: false } }, { type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1 }] }), null, 'a selected object');
  assert.equal(R.planOf({ shapes: [ai, { type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1 }] }).kind, 'ai');
});

test('an AI mask\'s fix of a missed piece is a fix the copy may leave out; adding an area or taking away the brightest tones goes by meaning', () => {
  // the sky as the model gave it, missing a piece near the right edge
  const hole = grid((x, y) => ((x - 0.85) ** 2 + (y - 0.2) ** 2 < 0.012 ? 1 : 0));
  const got = sky.map((v, i) => v * (1 - hole[i]));
  const fix = brush(hole, 2), addGround = brush(ground), bright = brush(sky.map((v, i) => (v && ev[i] > 3.2 ? 1 : 0)), 1);
  const base = { type: 'object', paths: [], ai: { kind: 'sky', inset: false, backdrop: false } };
  const b = (mode) => ({ type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1, ...(mode && { mode }) });
  const plan = R.planOf({ shapes: [base, b(), b(), b('subtract')] });
  const meaning = R.meaningOf(plan, [got, fix, addGround, bright], scene);
  assert.equal(R.fixesOf(meaning), 1, 'the missed piece is this photo\'s alone');
  assert.deepEqual(meaning.read.map((r) => [r.desc.kind, r.desc.area ?? null, r.subtract]), [['area', 'ground', false], [meaning.read[1].desc.kind, meaning.read[1].desc.area ?? null, true]]);
  assert.ok(meaning.read[1].desc.lo !== null, 'the bright end was taken away');
  assert.deepEqual(R.shapesOf(meaning, false).map((s) => s.type), ['object', 'object', 'luminance'], 'the fix left out');
  assert.deepEqual(R.shapesOf(meaning, true).map((s) => s.type), ['object', 'brush', 'object', 'luminance'], 'the fix kept in its place');
  const range = R.shapesOf(meaning, false)[2];
  assert.equal(range.lo, null, 'the mask narrowed to below the bright tones');
  assert.ok(range.hi < meaning.read[1].desc.lo);
});

test('combine follows maskAt: a mask starting with a subtract starts whole', () => {
  const a = new Float32Array([1, 0]), b = new Float32Array([0.5, 1]);
  assert.deepEqual([...R.combine([a, b], [false, true])], [0.5, 0]);
  assert.deepEqual([...R.combine([b], [true])], [0.5, 0]);
});

test('an inverted mask is pasted as it is: a range on it would mean something else', () => {
  assert.equal(R.planOf({ invert: true, shapes: [{ type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1 }] }), null);
});

test('a tone taken away before an add is left out, as it would narrow the add too', () => {
  const base = { type: 'object', paths: [], ai: { kind: 'sky', inset: false, backdrop: false } };
  const b = (mode) => ({ type: 'brush', points: [[0, 0]], size: 0.1, hardness: 1, density: 1, ...(mode && { mode }) });
  const bright = brush(sky.map((v, i) => (v && ev[i] > 3.2 ? 1 : 0)), 1);
  const meaning = R.meaningOf(R.planOf({ shapes: [base, b('subtract'), b()] }), [sky, bright, brush(ground)], scene);
  assert.ok(R.shapesOf(meaning, true).every((s) => s.type !== 'luminance'));
  assert.equal(R.fixesOf(meaning), 1);
  assert.deepEqual(meaning.read.map((r) => r.desc.area), ['ground']);
});

// the review of #184: each case it found
test('a dab away from a brushed sky stays in place beside the sky', () => {
  const dab = grid((x, y) => ((x - 0.2) ** 2 + (y - 0.8) ** 2 < 0.003 ? 1 : 0));
  const plan = R.planOf({ shapes: [stroke(), stroke({ points: [[0.2, 0.8]], size: 0.08 })] });
  const meaning = R.meaningOf(plan, [brush(sky), brush(dab, 1)], scene);
  assert.deepEqual(meaning.read.map((r) => r.desc), [{ kind: 'area', area: 'sky' }]);
  assert.equal(R.keptOf(meaning), 1);
  assert.deepEqual(R.shapesOf(meaning, true).map((s) => s.type), ['object', 'brush']);
  assert.equal(R.shapesOf(meaning, true)[1].size, 0.08, 'the dab itself, where it was');
});

test('a dab away from what reads as a tone leaves the mask in place: a range would narrow it', () => {
  const dark = R.toneBand(ev, null, -4);
  const dab = grid((x, y) => ((x - 0.15) ** 2 + (y - 0.15) ** 2 < 0.003 ? 1 : 0));
  const plan = R.planOf({ shapes: [stroke(), stroke({ size: 0.08 })] });
  const r = R.meaningOf(plan, [dark, brush(dab, 1)], scene);
  assert.equal(r.none, 'strays');
});

test('gradients and feathered radials are copied in place, a hard radial may be read', () => {
  const brushShape = stroke();
  assert.equal(R.planOf({ shapes: [{ type: 'gradient', x: 0.5, y: 0.3, angle: 90, width: 0.3 }] }), null);
  assert.equal(R.planOf({ shapes: [{ type: 'ellipse', x: 0.5, y: 0.7, rx: 0.15, ry: 0.2, angle: 0, feather: 0.6 }] }), null);
  assert.equal(R.planOf({ shapes: [brushShape, { type: 'gradient', x: 0.5, y: 0.3, angle: 90, width: 0.3 }] }), null);
  assert.equal(R.planOf({ shapes: [{ type: 'ellipse', x: 0.5, y: 0.7, rx: 0.15, ry: 0.2, angle: 0, feather: 0.05 }] }).kind, 'drawn');
});

test('a brush\'s density goes across as the mask\'s opacity; mixed densities are copied in place', () => {
  const plan = R.planOf({ shapes: [stroke({ density: 0.9 })] });
  assert.equal(plan.density, 0.9);
  const meaning = R.meaningOf(plan, [brush(sky).map((v) => v * 0.9)], scene);
  assert.deepEqual(meaning.read[0].desc, { kind: 'area', area: 'sky' });
  assert.equal(meaning.opacity, 0.9);
  assert.equal(R.planOf({ shapes: [stroke({ density: 0.9 }), stroke({ density: 0.5 })] }), null);
});

test('a mask that starts whole is at full strength: a lighter brush on it keeps it in place', () => {
  const cut = stroke({ mode: 'subtract' });
  assert.equal(R.planOf({ shapes: [cut, stroke({ density: 0.5 })] }), null);
  assert.equal(R.planOf({ shapes: [cut, stroke()] }).density, 1, 'a full brush is still read');
  assert.equal(R.planOf({ shapes: [stroke({ density: 0.5 }), cut] }).density, 0.5, 'a later subtract changes nothing');
});

test('a brush over almost the whole photo is not the shadows: it stays in place', () => {
  const r = R.meaningOf(R.planOf({ shapes: [stroke()] }), [grid(() => 1)], scene);
  assert.equal(r.none, 'whole');
  // nor is a tone that takes in nearly everything offered at all
  for (const c of R.candidates(scene)) if (c.desc.kind === 'tone') {
    let n = 0; for (const v of c.map) if (v > 0.5) n++;
    assert.ok(n / c.map.length <= 0.8 + 1e-6, JSON.stringify(c.desc));
  }
});

test('an AI mask\'s strokes stay in place when no area could be read', () => {
  const base = { type: 'object', paths: [], ai: { kind: 'sky', inset: false, backdrop: false } };
  const plan = R.planOf({ shapes: [base, stroke()] });
  assert.equal(R.meaningOf(plan, [sky, brush(ground)], { ...scene, areas: {} }).none, 'noAreas');
});

test('an AI mask\'s soft or partial strokes stay in place, unread', () => {
  const base = { type: 'object', paths: [], ai: { kind: 'sky', inset: false, backdrop: false } };
  const plan = R.planOf({ shapes: [base, stroke(), stroke({ density: 0.5 })] });
  const meaning = R.meaningOf(plan, [sky, brush(ground), brush(ground)], scene);
  assert.deepEqual(meaning.parts.map((p) => p.kind), ['read', 'read', 'kept']);
});

test('the worker\'s job reads every mask it is given', () => {
  const plan = R.planOf({ shapes: [stroke()] });
  const out = R.readAll({ scene, masks: [{ name: 'a', plan, covs: [brush(sky)] }, { name: 'b', plan, covs: [grid(() => 1)] }] });
  assert.ok(R.isMeaning(out.a));
  assert.equal(out.b.none, 'whole');
});

test('on a photo whose tones span little, a brushed shadow band still reads as the shadows, with a narrow edge', () => {
  // tones from -3.4 to -2.2 EV: a fixed 1 EV edge would take in most of it
  const flat = grid((x, y) => -3.4 + 1.2 * (0.7 * y + 0.3 * x));
  const s = { w, h, areas: {}, ev: flat };
  const band = flat.map((v) => (v < -3.1 ? 1 : 0));
  const r = R.readDrawn(band, s);
  assert.equal(r.desc?.kind, 'tone', JSON.stringify(r));
  assert.equal(r.desc.lo, null);
  assert.ok(r.desc.feather < R.TONE_FEATHER, JSON.stringify(r.desc));
  assert.ok(R.toneFeather(flat) <= 0.3);
});

// the second review of #184
test('a hole taken out of a brushed sky stays in place, and the dialog counts it', () => {
  for (const r of [0.05, 0.1, 0.15]) {
    const hole = grid((x, y) => (Math.hypot(x - 0.5, (y - 0.2) * h / w) < r ? 1 : 0));
    const plan = R.planOf({ shapes: [stroke(), stroke({ mode: 'subtract', points: [[0.5, 0.2]], size: r })] });
    const meaning = R.meaningOf(plan, [brush(sky), brush(hole, 1)], scene);
    assert.deepEqual(meaning.read.map((x) => x.desc), [{ kind: 'area', area: 'sky' }], `radius ${r}`);
    assert.equal(R.keptOf(meaning), 1, `radius ${r}`);
    assert.deepEqual(R.shapesOf(meaning, false).map((s) => [s.type, s.mode ?? 'add']), [['object', 'add'], ['brush', 'subtract']]);
  }
});

test('a hole painted back is not copied, and one painted back in part keeps the stroke that did it', () => {
  const disc = (cx, r) => grid((x, y) => (Math.hypot(x - cx, (y - 0.2) * h / w) < r ? 1 : 0));
  const read = (hole, back, extra = {}) => {
    const plan = R.planOf({ shapes: [stroke(extra), stroke({ mode: 'subtract' }), stroke(extra)] });
    const covs = [brush(sky), hole, back].map((c, k) => (k === 1 ? c : c.map((v) => v * (extra.density ?? 1))));
    const meaning = R.meaningOf(plan, covs, scene);
    assert.deepEqual(meaning.read.map((x) => x.desc), [{ kind: 'area', area: 'sky' }]);
    return R.shapesOf(meaning, true).map((s) => [s.type, s.mode ?? 'add', s.density ?? null]);
  };
  const area = ['object', 'add', null], cut = ['brush', 'subtract', 1], back = ['brush', 'add', 1];
  assert.deepEqual(read(disc(0.5, 0.1), disc(0.5, 0.15)), [area], 'all of it');
  assert.deepEqual(read(disc(0.5, 0.1), disc(0.5, 0.15), { density: 0.5 }), [area], 'at half density');
  assert.deepEqual(read(disc(0.5, 0.1), disc(0.58, 0.1)), [area, cut, back], 'part of it');
  assert.deepEqual(read(disc(0.5, 0.1), disc(0.58, 0.1), { density: 0.5 }), [area, cut, back], 'at full strength under the opacity');
  assert.deepEqual(read(disc(0.5, 0.1), disc(0.69, 0.1)), [area, cut], 'a graze');
});

test('a subtract trimming a loose brush past the sky\'s edge is a fix the copy may leave out', () => {
  // a loose sky brush, spilling onto the ground, trimmed back below the horizon
  const loose = brush(grid((x, y) => (y < 0.5 ? 1 : 0)), 1);
  const trim = grid((x, y) => (y >= 0.4 && y < 0.55 ? 1 : 0));
  const plan = R.planOf({ shapes: [stroke(), stroke({ mode: 'subtract' })] });
  const meaning = R.meaningOf(plan, [loose, trim], scene);
  assert.deepEqual(meaning.read.map((x) => x.desc), [{ kind: 'area', area: 'sky' }]);
  assert.equal(R.fixesOf(meaning), 1);
  assert.equal(R.keptOf(meaning), 0);
  assert.equal(R.shapesOf(meaning, false).length, 1, 'left out');
  assert.equal(R.shapesOf(meaning, true).length, 2, 'kept by default');
});

test('an AI mask whose only stroke matches nothing still offers to leave it out', () => {
  const piece = grid((x, y) => ((x - 0.85) ** 2 + (y - 0.2) ** 2 < 0.012 ? 1 : 0));
  const base = { type: 'object', paths: [], ai: { kind: 'sky', inset: false, backdrop: false } };
  const plan = R.planOf({ shapes: [base, stroke()] });
  const meaning = R.meaningOf(plan, [sky.map((v, i) => v * (1 - piece[i])), brush(piece, 2)], scene);
  assert.ok(R.isMeaning(meaning), JSON.stringify(meaning));
  assert.equal(meaning.read.length, 0);
  assert.equal(R.fixesOf(meaning), 1);
  assert.deepEqual(R.shapesOf(meaning, true).map((s) => s.type), ['object', 'brush']);
  assert.deepEqual(R.shapesOf(meaning, false).map((s) => s.type), ['object']);
});

test('the density goes across once: a kept dab is at full strength under the halved opacity', () => {
  const dab = grid((x, y) => ((x - 0.2) ** 2 + (y - 0.8) ** 2 < 0.003 ? 1 : 0));
  const plan = R.planOf({ shapes: [stroke({ density: 0.5 }), stroke({ points: [[0.2, 0.8]], size: 0.08, density: 0.5 })] });
  const meaning = R.meaningOf(plan, [brush(sky).map((v) => v * 0.5), brush(dab, 1).map((v) => v * 0.5)], scene);
  assert.equal(meaning.opacity, 0.5);
  assert.equal(R.keptOf(meaning), 1);
  assert.equal(R.shapesOf(meaning, true)[1].density, 1);
});

test('a hard-edged path reads like an ellipse, while a wide-feathered path is soft and stays in place', () => {
  const pts = [
    [0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    [1.0, 0.0, 1.0, 0.0, 1.0, 0.0],
    [1.0, 0.4, 1.0, 0.4, 1.0, 0.4],
    [0.0, 0.4, 0.0, 0.4, 0.0, 0.4],
  ];
  const hard = { type: 'path', points: pts, feather: 0.005 };
  const soft = { type: 'path', points: pts, feather: 0.05 };
  assert.equal(R.isSoft(hard), false);
  assert.equal(R.isSoft(soft), true);
  assert.equal(R.planOf({ shapes: [soft] }), null);
  const plan = R.planOf({ shapes: [hard] });
  assert.ok(plan && plan.kind === 'drawn');
  const meaning = R.meaningOf(plan, [sky], scene);
  assert.ok(R.isMeaning(meaning));
  assert.deepEqual(meaning.read, [{ desc: { kind: 'area', area: 'sky' }, subtract: false }]);
});
