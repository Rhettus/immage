// SPDX-License-Identifier: GPL-3.0-or-later
// Page-side rules for AI masks stored as pixels, with no engine: Copy Settings
// leaves a pixel object's stored mask behind, a duplicate keeps its own pixel
// object but not darktable's pixel references, isPixel, and the places the
// page tells the engine to sweep the sidecar. The engine half is
// verify/pixel-masks.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const shim = new URL('./shim.mjs', import.meta.url).href;
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    let source = readFileSync(path, 'utf8');
    if (path === join(root, 'app/src/i18n.ts')) {
      const english = readFileSync(join(root, 'app/src/locales/en.json'), 'utf8');
      source = source.replace('import.meta.glob<Dict>("./locales/*.json", { eager: true, import: "default" })',
        `{ "./locales/en.json": ${english} }`);
    }
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
  resolve(spec, ctx, next) {
    if (spec.startsWith('@tauri-apps/') || spec === '@immporter/api') return next(shim, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});
globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { hasPixels, isPixel } = await import('../app/src/masks.ts');
const { makeClip } = await import('../app/src/CopySettings.tsx');
const { Session } = await import('../app/src/session.ts');

const pixels = { entry: 'mask-abc.png', width: 800, height: 600, bpc: 8, producer: 'mask-object-sam21-small' };
const outline = [{ hole: false, points: [[0.1, 0.1, 0.1, 0.1, 0.1, 0.1], [0.9, 0.1, 0.9, 0.1, 0.9, 0.1], [0.5, 0.9, 0.5, 0.9, 0.5, 0.9]] }];
const ai = { kind: 'object', points: [[0.5, 0.5, 1]], inset: true, backdrop: false };
const pixelObject = { type: 'object', mode: 'add', feather: 0.02, pixels, missing: false, paths: outline, ai };
const tracedObject = { type: 'object', mode: 'subtract', feather: 0.01, paths: outline, ai };
const darktablePixel = { type: 'pixel', id: 77, name: 'AI object', mode: 'add' };
const raster = { type: 'raster', id: 78, mode: 'subtract' };
const ellipse = { type: 'ellipse', mode: 'add', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, feather: 0.1 };
const mask = shapes => ({ name: 'Subject', invert: false, opacity: 100, values: {}, shapes });

test('isPixel is darktable\'s own pixel and raster members, not an Immage pixel object', () => {
  assert.equal(isPixel(darktablePixel), true);
  assert.equal(isPixel(raster), true);
  assert.equal(isPixel(pixelObject), false, 'an object with pixels is still an object shape');
  assert.equal(isPixel(tracedObject), false);
  assert.equal(isPixel(ellipse), false);
});

test('hasPixels recognizes AI object pixels as well as darktable pixel and raster members', () => {
  assert.equal(hasPixels(mask([pixelObject])), true);
  assert.equal(hasPixels(mask([darktablePixel])), true);
  assert.equal(hasPixels(mask([raster])), true);
  assert.equal(hasPixels(mask([ellipse, pixelObject])), true);
  assert.equal(hasPixels(mask([tracedObject])), false);
  assert.equal(hasPixels(mask([{ ...pixelObject, pixels: null }])), false);
  assert.equal(hasPixels(mask([ellipse])), false);
  assert.equal(hasPixels(mask([])), false);
});

test('Copy Settings strips the stored pixels of an AI object and darktable pixel references', () => {
  const masks = [mask([ellipse, pixelObject, darktablePixel, raster, tracedObject])];
  const before = structuredClone(masks);
  const clip = makeClip(new Set(['masks']), {}, undefined, masks);
  assert.deepEqual(masks, before, 'the source masks are not changed');
  const shapes = clip.masks[0].shapes;
  assert.deepEqual(shapes.map(s => s.type), ['ellipse', 'object', 'object'], 'darktable pixel and raster members are left out');
  const copied = shapes[1];
  assert.equal(copied.pixels, null, 'no sidecar entry travels; null marks that one was there');
  assert.equal('missing' in copied, false);
  assert.equal(copied.feather, 0.02, 'the feather the owner chose for the stored mask travels');
  assert.deepEqual(copied.ai, ai, 'the recipe travels so the paste can run the model again');
  assert.deepEqual(copied.paths, outline);
  assert.equal(copied.mode, 'add');
  assert.deepEqual(shapes[2], tracedObject, 'a traced object is copied whole');
});

test('Copy Settings keeps a mask that held only pixel members out, but not one that was empty', () => {
  const clip = makeClip(new Set(['masks']), {}, undefined, [mask([darktablePixel, raster]), mask([])]);
  assert.equal(clip.masks.length, 1, 'a mask of only darktable pixel members is dropped, an empty one kept');
  assert.deepEqual(clip.masks[0].shapes, []);
});

// Session.duplicateMask only reads masks, mask() and a few maps, so a plain
// stand-in carries it without an engine
function duplicator(source) {
  const self = {
    masks: [source],
    maskStatesPending: new Map(), maskStatesSource: new Map(), dirtyShapes: new Set(),
    maskOps: new Map(), edited: false, needRender: false,
    mask(name) { return this.masks.find(m => m.name === name); },
    markLocal() {}, pump() {}, pumpEdit() {},
  };
  return self;
}

test('a duplicate keeps its pixel object (same entry, same photo) but not darktable\'s pixel members', () => {
  for (const adjustments of [true, false]) {
    const self = duplicator(mask([ellipse, pixelObject, darktablePixel, raster]));
    Session.prototype.duplicateMask.call(self, 'Subject', 'Copy', adjustments);
    const copy = self.masks.find(m => m.name === 'Copy');
    assert.ok(copy, `duplicated (adjustments ${adjustments})`);
    assert.deepEqual(copy.shapes.map(s => s.type), ['ellipse', 'object'], 'the darktable members stay with their own group');
    const obj = copy.shapes[1];
    assert.deepEqual(obj.pixels, pixels, 'the entry is shared: it lives in this photo\'s sidecar');
    assert.deepEqual(obj.ai, ai);
    assert.equal(obj.feather, 0.02);
    obj.pixels.entry = 'changed';
    assert.equal(self.masks[0].shapes[1].pixels.entry, 'mask-abc.png', 'the copy is deep');
    assert.ok(self.dirtyShapes.has('Copy'), 'the new mask is sent to the engine');
  }
});

// the page asks the engine to sweep once it drops its undo stack (a photo
// switch, Compress history), never on a save; App.tsx cannot be loaded here
test('dtdata_sweep is sent when the undo stack is dropped and not on a save', () => {
  const app = readFileSync(join(root, 'app/src/App.tsx'), 'utf8');
  const session = readFileSync(join(root, 'app/src/session.ts'), 'utf8');
  const calls = [...app.matchAll(/commands\.dtdataSweep\(([^)]*)\)/g)].map(m => m[1]);
  assert.deepEqual(calls.sort(), ['prevSession.imgid', 's.imgid'], 'the previous photo on a switch, the current one on Compress history');
  assert.doesNotMatch(session, /dtdataSweep|dtdata_sweep/, 'a save (session.ts) never sweeps');
  // each call sits right after the undo stack is emptied
  for (const at of [...app.matchAll(/commands\.dtdataSweep/g)].map(m => m.index)) {
    const near = app.slice(Math.max(0, at - 400), at);
    assert.match(near, /undo\.current = \{ past: \[\], future: \[\]/, 'the sweep follows dropping the undo stack');
  }
  const bindings = readFileSync(join(root, 'app/src/bindings.ts'), 'utf8');
  assert.match(bindings, /dtdataSweep: \(imgid: number\) => __TAURI_INVOKE<null>\("dtdata_sweep", \{ imgid \}\)/);
});
