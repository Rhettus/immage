// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests of the Look pad (lookPadModel.ts, its "#look" maps in
// manifest.ts) and the Colors squares (palette.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@tauri-apps/')) return { url: 'data:text/javascript,export const invoke=async()=>({});export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(path, 'utf8'));
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});
const L = await import('../app/src/lookPadModel.ts');
const M = await import('../app/src/manifest.ts');
const P = await import('../app/src/palette.ts');

const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const lookMaps = M.modules.filter((m) => m.op.endsWith('#look'));
const ctx = { sensorWidth: 6000, sensorHeight: 4000, orientation: 0, camera: 0, sensor: 'bayer' };

test('the pad adds nothing at its center, and every instance is off there', () => {
  const a = L.lookAdds(0, 0);
  for (const k of L.LOOK_ADD_KEYS) assert.equal(Math.abs(a[k]), 0, k);
  assert.deepEqual(lookMaps.map((m) => m.op).sort(), [...M.LOOK_OPS].sort());
  for (const m of lookMaps) assert.equal(m.enabled({ look_x: 0, look_y: 0 }), false, m.op);
  for (const id of Object.keys(L.LOOK_LAYER)) assert.equal(L.lookLayer(id, 0, 0, 1), 0, id);
});

test('the corners are the table, gentle toward the center', () => {
  const t = L.LOOK_TABLE;
  const corner = (x, y) => L.lookAdds(x, y);
  for (const k of L.LOOK_ADD_KEYS) {
    near(corner(100, 100)[k], (t[k].b ?? 0) + (t[k].c ?? 0), 1e-9, `Bright+Crisp ${k}`);
    near(corner(-100, -100)[k], (t[k].d ?? 0) + (t[k].s ?? 0), 1e-9, `Dark+Soft ${k}`);
    near(corner(100, -100)[k], (t[k].d ?? 0) + (t[k].c ?? 0), 1e-9, `Dark+Crisp ${k}`);
    near(corner(-100, 100)[k], (t[k].b ?? 0) + (t[k].s ?? 0), 1e-9, `Bright+Soft ${k}`);
  }
  // halfway is well under half: the ease
  assert.ok(L.lookAdds(0, 50).shadows < t.shadows.b / 2);
  // past the edge is the edge
  assert.deepEqual(L.lookAdds(250, -400), L.lookAdds(100, -100));
});

test('each anchor reads its axis back, and moves one way', () => {
  let prevE = -Infinity, prevC = -Infinity;
  for (let v = -100; v <= 100; v += 1) {
    const e = L.lookAdds(37, v).exposure, c = L.lookAdds(v, -61).clarity;
    near(L.lookYFromExposure(e), v, 1e-6, `y ${v}`);
    near(L.lookXFromClarity(c), v, 1e-6, `x ${v}`);
    assert.equal(e, L.lookAdds(-80, v).exposure, 'exposure follows y alone');
    assert.equal(c, L.lookAdds(v, 90).clarity, 'clarity follows x alone');
    assert.ok(e > prevE && c > prevC, `monotonic at ${v}`);
    prevE = e; prevC = c;
  }
  // the instances' own params read back as the anchors do
  const exp = lookMaps.find((m) => m.op === 'exposure#look');
  const cnt = lookMaps.find((m) => m.op === 'contrastntexture#look');
  for (const [x, y] of [[0, 0], [30, -45], [-100, 100], [77, 12], [-3, -99]]) {
    const v = { look_x: x, look_y: y };
    near(exp.read(exp.write(v, {}, ctx), {}, ctx).look_y, y, 1e-6, 'exposure#look');
    near(cnt.read(cnt.write(v, {}, ctx), {}, ctx).look_x, x, 1e-6, 'contrastntexture#look');
  }
  // the others read the position the anchors gave, so none is taken as foreign
  for (const m of lookMaps.filter((m) => m !== exp && m !== cnt))
    assert.deepEqual(m.read({}, {}, ctx, { look_x: 12, look_y: -7, look_strength: 150 }),
      { look_x: 12, look_y: -7, look_strength: 150 }, m.op);
  // anchors are read first
  const order = M.modules.map((m) => m.op);
  for (const m of lookMaps.filter((m) => m !== exp && m !== cnt))
    assert.ok(order.indexOf(m.op) > order.indexOf('exposure#look') && order.indexOf(m.op) > order.indexOf('contrastntexture#look'));
});

test('the sliders draw the instances\' own amounts', () => {
  const a = L.lookAdds(60, 80);
  const cb = lookMaps.find((m) => m.op === 'colorbalancergb#look').write({ look_x: 60, look_y: 80 }, {}, ctx);
  near(cb.contrast * 100, L.lookLayer('contrast', 60, 80, 1), 1e-9, 'contrast');
  near(cb.vibrance * 100, L.lookLayer('vibrance', 60, 80, 1), 1e-9, 'vibrance');
  near(L.lookLayer('detail_clarity_gain_medium', 60, 80, 0.01), a.clarity / 100, 1e-9, 'clarity gain');
  assert.equal(L.lookLayer('tint', 60, 80, 1), 0, 'a control the pad leaves alone');
  // under half a step it does not show
  assert.equal(L.lookLayer('exposure', 0, 1, 0.01), 0);
  // the pad's controls exist in Basic's Look section, at 0
  const look = M.panels.find((p) => p.id === 'basic').sections.find((s) => s.title === 'Look');
  assert.deepEqual(look.controls.map((c) => [c.id, c.neutral, c.min, c.max]),
    [['look_x', 0, -100, 100], ['look_y', 0, -100, 100], ['look_strength', 100, 50, 200]]);
  assert.ok(M.NEG_GREYED.has('look_x') && M.NEG_GREYED.has('look_y') && M.NEG_GREYED.has('look_strength'));
  for (const op of M.LOOK_OPS) assert.ok(M.NEG_OFF.has(op), op);
});

test('Strength scales every amount and reads back with the position', () => {
  const a = L.lookAdds(40, -70), b = L.lookAdds(40, -70, 150), h = L.lookAdds(40, -70, 50);
  for (const k of L.LOOK_ADD_KEYS) {
    near(b[k], a[k] * 1.5, 1e-9, `150% ${k}`);
    near(h[k], a[k] * 0.5, 1e-9, `50% ${k}`);
  }
  // out of range reads as its end; missing is 100%
  assert.deepEqual(L.lookAdds(40, -70, 900), L.lookAdds(40, -70, 200));
  assert.deepEqual(L.lookAdds(40, -70, undefined), a);
  near(L.lookLayer('shadows', 40, -70, 1, 200), a.shadows * 2, 1e-9, 'the layer at 200%');
  const exp = lookMaps.find((m) => m.op === 'exposure#look');
  const cnt = lookMaps.find((m) => m.op === 'contrastntexture#look');
  for (const strength of [50, 75, 100, 150, 200]) for (const [x, y] of [[30, -45], [-100, 100], [77, 0], [0, -99]]) {
    const v = { look_x: x, look_y: y, look_strength: strength };
    const e = exp.read(exp.write(v, {}, ctx), {}, ctx);
    near(e.look_strength, strength, 1e-6, `strength ${strength}`);
    near(e.look_y, y, 1e-6, `y at ${strength}`);
    near(cnt.read(cnt.write(v, {}, ctx), {}, ctx, { look_strength: e.look_strength }).look_x, x, 1e-6, `x at ${strength}`);
    // the exposure instance holds the strength whenever the pad is off center
    assert.equal(exp.enabled(v), true, `exposure#look on at ${x}, ${y}`);
  }
  // an instance from before Strength (the default percentile) is 100%
  assert.equal(exp.read({ mode: 0, exposure: 0.2, deflicker_percentile: 50 }, {}, ctx).look_strength, 100);
  assert.equal(exp.enabled({ look_x: 0, look_y: 0, look_strength: 100 }), false, 'off at the center at 100%');
  // a strength set with the dot at the center is kept, at no change
  const center = { look_x: 0, look_y: 0, look_strength: 150 };
  assert.equal(exp.enabled(center), true, 'on at the center to keep 150%');
  const w = exp.write(center, {}, ctx);
  near(w.exposure, 0, 1e-12, 'no exposure'); near(w.black, 0, 1e-12, 'no black');
  near(exp.read(w, {}, ctx).look_strength, 150, 1e-6, 'read back at the center');
});

test('the map renders the center, then the corners, then the edges', () => {
  const order = L.mapOrder();
  assert.equal(order.length, 9);
  assert.equal(new Set(order.map(([i, j]) => L.gridKey(i, j))).size, 9);
  assert.deepEqual(L.gridLook(...order[0]), { x: 0, y: 0 }, 'the center first');
  assert.deepEqual(order.slice(1, 5).map(([i, j]) => L.gridLook(i, j)),
    [{ x: -100, y: 100 }, { x: 100, y: 100 }, { x: -100, y: -100 }, { x: 100, y: -100 }], 'then the corners');
});

test('a drag blends the four frames around it, in the pad\'s eased units', () => {
  assert.deepEqual(L.blendAt(0, 0), { i: 1, j: 1, fx: 0, fy: 0 }, 'the center frame alone');
  assert.deepEqual(L.blendAt(-100, 100), { i: 0, j: 0, fx: 0, fy: 0 }, 'Bright and Soft: the top-start frame');
  assert.deepEqual(L.blendAt(100, -100), { i: 1, j: 1, fx: 1, fy: 1 }, 'Dark and Crisp: the bottom-end frame');
  const half = L.blendAt(50, 0);
  assert.equal(half.i, 1);
  assert.ok(Math.abs(half.fx - L.ease(0.5)) < 1e-9, 'halfway to Crisp weighs as the pad eases');
});

test('a square splits onto its two bands and reads back its own values', () => {
  for (const hue of [0, 15, 29, 45, 100, 150, 200, 215, 240, 255, 285, 330, 359]) {
    for (const [light, rich] of [[40, -25], [-100, 100], [0, 0], [7, 63]]) {
      const entries = P.squareWrite(hue, light, rich);
      const values = Object.fromEntries(entries);
      assert.deepEqual(P.squareRead(hue, values), { light, rich }, `hue ${hue}`);
      // the second band takes no more than the first
      for (const [id, v] of entries) assert.ok(Math.abs(v) <= Math.max(Math.abs(light), Math.abs(rich)), id);
    }
  }
  // a sky blue between Aqua (180) and Blue (240), nearer Blue
  const e = Object.fromEntries(P.squareWrite(220, 30, 60));
  assert.equal(e.hsl_lum_blue, 30);
  assert.equal(e.hsl_sat_blue, 60);
  assert.equal(e.hsl_lum_cyan, Math.round((30 * (1 / 3)) / (2 / 3)));
  assert.equal(P.squareName(220), 'Blue');
});

test('the main colors of a synthetic photo, the largest first', () => {
  const w = 100, h = 100, px = new Uint8ClampedArray(w * h * 4);
  const fill = (y0, y1, rgb, x1 = w) => {
    for (let y = y0; y < y1; y++) for (let x = 0; x < x1; x++) px.set([...rgb, 255], (y * w + x) * 4);
  };
  fill(0, 55, [70, 130, 210]);    // sky
  fill(55, 80, [140, 60, 40]);    // red-brown leaves
  fill(80, 100, [128, 128, 128]); // gray: no color
  fill(99, 100, [20, 200, 20], 40); // a sliver of green, under the share that counts
  const found = P.extractPalette(px);
  assert.equal(found.length, 2);
  near(found[0].hue, 214, 1, 'sky first');
  assert.equal(P.squareName(found[0].hue), 'Blue');
  near(found[1].hue, 12, 1, 'then the leaves');
  assert.deepEqual(found[0].rgb.map(Math.round), [70, 130, 210]);
  // a pick: a gray spot names no color, a colored one does
  assert.equal(P.pickSwatch(px, w, h, 0.5, 0.9), null);
  const leaf = P.pickSwatch(px, w, h, 0.5, 0.7);
  assert.equal(P.findSwatch(found, leaf.hue), 1, 'the leaves are already a square');
  assert.deepEqual(P.extractPalette(new Uint8ClampedArray(16).fill(128)), []);
});

test('Reset puts back only the sliders still at what a square wrote', async () => {
  const P = await import('../app/src/palette.ts');
  const mem = new Map();
  const photo = 7;
  // the photo had Orange's luminance at +10 before a square moved it
  let values = { hsl_lum_orange: 10, hsl_sat_orange: 0 };
  P.noteSquareWrite(mem, photo, [['hsl_lum_orange', 40], ['hsl_sat_orange', 20]], values);
  values = { hsl_lum_orange: 40, hsl_sat_orange: 20 };
  P.noteSquareWrite(mem, photo, [['hsl_lum_orange', 55], ['hsl_sat_orange', 30]], values);
  values = { hsl_lum_orange: 55, hsl_sat_orange: 30 };
  assert.deepEqual(P.squaresResetEntries(mem, photo, values), [['hsl_lum_orange', 10], ['hsl_sat_orange', 0]]);
  // Saturation changed by hand in the HSL panel since: left alone
  values = { hsl_lum_orange: 55, hsl_sat_orange: -15 };
  assert.deepEqual(P.squaresResetEntries(mem, photo, values), [['hsl_lum_orange', 10]]);
  // the photo reset: nothing is at what a square wrote, nothing comes back
  values = { hsl_lum_orange: 0, hsl_sat_orange: 0 };
  assert.deepEqual(P.squaresResetEntries(mem, photo, values), []);
  // a square used again after the reset starts from the reset values
  P.noteSquareWrite(mem, photo, [['hsl_lum_orange', 25]], values);
  values = { hsl_lum_orange: 25, hsl_sat_orange: 0 };
  assert.deepEqual(P.squaresResetEntries(mem, photo, values), [['hsl_lum_orange', 0]]);
  // another photo has nothing to put back
  assert.deepEqual(P.squaresResetEntries(mem, 8, values), []);
  assert.deepEqual(P.squaresResetEntries(mem, null, values), []);
});

test('Auto sets the pad to the center while it measures, then puts it back', () => {
  assert.deepEqual(L.lookHeld({ look_x: 0, look_y: 0 }), []);
  assert.deepEqual(L.lookHeld({}), []);
  const held = L.lookHeld({ look_x: -40, look_y: 75, look_strength: 150 });
  assert.deepEqual(held, [['look_x', -40], ['look_y', 75]]);
  assert.deepEqual(L.lookCentered(held), [['look_x', 0], ['look_y', 0]]);
  // centered, the pad adds nothing at any Strength: Auto measures the photo
  for (const v of Object.values(L.lookAdds(0, 0, 200))) assert.ok(Math.abs(v) < 1e-9);
  // App's Auto, the new-photo Auto and the assistant's use it
  for (const f of ['App.tsx', 'pasteDefaults.ts', 'mcp/tools.ts']) {
    const src = readFileSync(new URL(`../app/src/${f}`, import.meta.url), 'utf8');
    assert.match(src, /lookCentered\(look\)/, f);
  }
});

test('Auto stopped before it ends gives back what it had set, but not what changed since', async () => {
  const { AutoToneRun } = await import('../app/src/autoTone.ts');
  const s = { values: { contrast: 25, shadows: 0, exposure: 0.3, look_x: 40, look_y: -60 } };
  const set = (entries) => { for (const [id, v] of entries) s.values[id] = v; };
  const look = L.lookHeld(s.values);
  const run = new AutoToneRun(s);
  set(run.write([['contrast', 0], ['shadows', 0], ...L.lookCentered(look)]));
  set(run.write([['exposure', 1.59]]));
  s.values.exposure = Math.fround(1.59);   // as the engine reads it back
  assert.deepEqual(Object.fromEntries(run.undo()), { contrast: 25, shadows: 0, exposure: 0.3, look_x: 40, look_y: -60 });
  // the pad and Contrast moved by hand meanwhile: theirs stay
  set([['look_y', 20], ['contrast', 10]]);
  assert.deepEqual(run.own(look), [['look_x', 40]]);
  assert.deepEqual(Object.fromEntries(run.undo()), { shadows: 0, exposure: 0.3, look_x: 40 });
  // everywhere App leaves a photo and drops the B&W Mix's Auto, this one goes too
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const drops = app.split('autoPending.current.drop();').slice(1);
  assert.ok(drops.length >= 4);
  for (const after of drops) assert.match(after, /^\s*dropAutoTone\(\);/);
  // while the photo still takes edits: before the open holds it
  const open = app.slice(app.indexOf('const openFileNow = '));
  assert.ok(open.indexOf('dropAutoTone();') < open.indexOf('session.current?.hold();'));
});

test('Copy Settings: a selection saved before the pad copies it, and the rows have their own names', async () => {
  const C = await import('../app/src/CopySettings.tsx');
  // a list saved before the pad: Basic's Look comes ticked
  const old = C.readCopyGroups(JSON.stringify(['basic:Exposure', 'basic:Presence', 'look']));
  assert.ok(old.has('basic:Look'));
  assert.ok(old.has('basic:Exposure'));
  // never a group that is off by default, and nothing unticked comes back
  assert.ok(!old.has('crop'));
  assert.ok(!old.has('masks'));
  // saved in the new form, an unticked pad stays unticked
  const now = new Set(['basic:Exposure']);
  const back = C.readCopyGroups(C.writeCopyGroups(now));
  assert.deepEqual([...back], ['basic:Exposure']);
  // a group the dialog gains later comes ticked
  const later = C.readCopyGroups(JSON.stringify({ on: ['basic:Exposure'], known: ['basic:Exposure', 'basic:Look'] }));
  assert.ok(later.has('tonecurve'));
  assert.ok(!later.has('basic:Look'));
  // nothing saved: the defaults, the pad among them
  assert.ok(C.readCopyGroups(null).has('basic:Look'));
  // two rows, two names
  const labels = C.COPY_GROUPS.map((g) => g.label);
  assert.equal(labels.filter((l) => l === 'Look').length, 1);
  assert.equal(C.COPY_GROUPS.find((g) => g.id === 'basic:Look').label, 'Look pad');
});

test('PreviewCache: emptied while it waits for an idle session, it stops without an error', async () => {
  const { PreviewCache } = await import('../app/src/Presets.tsx');
  let idle = false, ran = 0, loaded = 0;
  const failures = [];
  const onRejection = (e) => failures.push(e);
  process.on('unhandledRejection', onRejection);
  try {
    globalThis.ImageData ??= class { constructor(p, w, h) { this.data = p; this.width = w; this.height = h; } };
    globalThis.createImageBitmap ??= async (img) => ({ width: img.width, height: img.height, close() {} });
    const frame = { pixels: new Uint8ClampedArray(4), width: 1, height: 1 };
    const cache = new PreviewCache(() => idle, () => loaded++);
    cache.request([{ key: 'a', run: async () => { ran++; return frame; } }]);
    await new Promise((r) => setTimeout(r, 30));
    cache.invalidate();
    idle = true;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(ran, 0);
    assert.deepEqual(failures, []);
    // and it renders the next request
    cache.request([{ key: 'b', run: async () => { ran++; return frame; } }]);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(ran, 1);
    assert.equal(loaded, 1);
    assert.ok(cache.isFresh('b'));
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('PreviewCache closes replaced bitmaps, but not the frames a drag still holds', async () => {
  const { PreviewCache } = await import('../app/src/Presets.tsx');
  const made = [];
  globalThis.ImageData ??= class { constructor(p, w, h) { this.data = p; this.width = w; this.height = h; } };
  const was = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (img) => {
    const b = { width: img.width, height: img.height, closed: false, close() { this.closed = true; } };
    made.push(b);
    return b;
  };
  try {
    const frame = { pixels: new Uint8ClampedArray(4), width: 1, height: 1 };
    const job = (key) => ({ key, run: async () => frame });
    const wait = () => new Promise((r) => setTimeout(r, 30));
    const cache = new PreviewCache(() => true, () => {});
    cache.request([job('a'), job('b')]);
    await wait();
    const [a1, b1] = [cache.get('a'), cache.get('b')];
    // a drag holds the frames, then an edit renders the map again
    const release = cache.hold([a1, b1]);
    cache.invalidate();
    cache.request([job('a'), job('b')]);
    await wait();
    assert.notEqual(cache.get('a'), a1);
    assert.equal(a1.closed, false);
    assert.equal(b1.closed, false);
    release();
    assert.equal(a1.closed, true);
    assert.equal(b1.closed, true);
    release();   // twice is harmless
    // not held: closed as soon as it is replaced
    const a2 = cache.get('a');
    cache.invalidate();
    cache.request([job('a')]);
    await wait();
    assert.equal(a2.closed, true);
    // clear() closes the rest, a held one when its hold ends
    const a3 = cache.get('a'), b2 = cache.get('b');
    const r2 = cache.hold([a3]);
    cache.clear();
    assert.equal(b2.closed, true);
    assert.equal(a3.closed, false);
    r2();
    assert.equal(a3.closed, true);
    assert.equal(made.filter((b) => !b.closed).length, 0);
  } finally {
    globalThis.createImageBitmap = was;
  }
});

test('after an edit the frames around the dot come first, nearest first, then the rest once each', () => {
  const key = ([i, j]) => `${i},${j}`;
  const all = L.mapOrder().map(key).sort();
  // at the center the center frame leads
  assert.equal(key(L.mapOrderFrom(0, 0)[0]), '1,1');
  // near the Bright and Sharp corner: the top right frame, then its neighbours
  const order = L.mapOrderFrom(90, 90);
  assert.equal(key(order[0]), '2,0');
  assert.deepEqual(order.slice(0, 4).map(key).sort(), ['1,0', '1,1', '2,0', '2,1']);
  for (const [x, y] of [[0, 0], [90, 90], [-40, 70], [100, -100]])
    assert.deepEqual(L.mapOrderFrom(x, y).map(key).sort(), all);
});

test('a surface frame shows the whole photo in the pad at its own pixels, whatever the photo\'s shape', () => {
  for (const [w, h] of [[270, 180], [540, 360], [244, 244]]) for (const a of [1.5, 4 / 3, 1, 2 / 3, 3]) {
    const long = L.surfaceSize(w, h, a);
    const fw = a >= 1 ? long : long * a, fh = a >= 1 ? long / a : long;
    // the frame fitted inside the pad meets its width or its height
    const fit = Math.min(w, h * a);
    assert.ok(fw >= fit - 1e-6 && fh >= fit / a - 1e-6, `${w}x${h} at ${a}: ${long}`);
    // and is no more than a step of 50 past that
    assert.ok(long < Math.max(200, Math.max(fit, fit / a) + 50), `${w}x${h} at ${a}: ${long} is larger than needed`);
  }
  // no size or shape known yet
  assert.equal(L.surfaceSize(0, 0, 0), 200);
  assert.equal(L.surfaceSize(270, 180, 1.5), 300);
});

test('frames of two edits are brought up to the edit now; frames of one edit stay', async () => {
  const edits = new Map([['0,0', 'a'], ['1,0', 'a'], ['0,1', 'b']]);
  assert.deepEqual(L.mixedFrames(edits, 'b'), ['0,0', '1,0']);
  // moved again since: none is of the edit now
  assert.deepEqual(L.mixedFrames(edits, 'c'), ['0,0', '1,0', '0,1']);
  assert.deepEqual(L.mixedFrames(new Map([['0,0', 'a'], ['1,0', 'a']]), 'c'), []);
  assert.deepEqual(L.mixedFrames(new Map(), 'c'), []);
});

test('an expired frame stays on show and renders again when asked for', async () => {
  const { PreviewCache } = await import('../app/src/Presets.tsx');
  const was = globalThis.createImageBitmap;
  globalThis.ImageData ??= class { constructor(p, w, h) { this.data = p; this.width = w; this.height = h; } };
  globalThis.createImageBitmap = async (img) => ({ width: img.width, height: img.height, close() {} });
  try {
    const runs = [];
    const job = (key) => ({ key, run: async () => { runs.push(key); return { pixels: new Uint8ClampedArray(4), width: 1, height: 1 }; } });
    const wait = () => new Promise((r) => setTimeout(r, 30));
    const cache = new PreviewCache(() => true, () => {});
    cache.request([job('a'), job('b')]);
    await wait();
    const a = cache.get('a');
    cache.expire(['a']);
    assert.equal(cache.isFresh('a'), false);
    assert.equal(cache.get('a'), a);
    cache.request([job('a'), job('b')]);
    await wait();
    assert.deepEqual(runs, ['a', 'b', 'a']);
    assert.ok(cache.isFresh('a') && cache.isFresh('b'));
  } finally {
    globalThis.createImageBitmap = was;
  }
});
