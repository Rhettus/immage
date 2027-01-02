// SPDX-License-Identifier: GPL-3.0-or-later
// The assistant's mask tools (app/src/mcp/masks.ts) on the app's own Session
// mask methods, with the engine left out: validation refuses a whole call, a
// call that changes nothing leaves the photo alone, names are numbered as the
// panel numbers them, modes read as shown on an inverted mask, components the
// tools cannot edit and Advanced modules stay. Engine-free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const shim = new URL('./shim.mjs', import.meta.url).href;
const data = (source) => 'data:text/javascript,' + encodeURIComponent(source);

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '../commands' && ctx.parentURL?.endsWith('/mcp/masks.ts'))
      return { url: data('export const commands = { sample: (...a) => globalThis.sample(...a) };'), shortCircuit: true };
    if (spec.startsWith('@tauri-apps/') || spec === '@immporter/api') return next(shim, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const source = transformSync(path, withNodeLocales(url, readFileSync(path, 'utf8')), { jsx: { runtime: 'automatic' } }).code;
    return { format: 'module', source, shortCircuit: true };
  },
});
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);

const { Session } = await import('../app/src/session.ts');
const { addMask, editMask, deleteMask, listMasks, maskStepName, overlayMask } = await import('../app/src/mcp/masks.ts');
const { followMaskSelection, sampledRange } = await import('../app/src/masks.ts');

// the real Session's mask methods, on a photo no engine holds
function photo() {
  const s = Object.create(Session.prototype);
  Object.assign(s, {
    masks: [], values: { bw_mode: 0, tm_mode: 1 }, neutral: {}, raw: true, ctx: { sensorWidth: 1, sensorHeight: 1, orientation: 0, camera: 0 },
    maskOps: new Map(), dirtyShapes: new Set(), dirtyLocal: new Map(), dirtySimple: new Map(), maskStatesPending: new Map(),
    maskStatesSource: new Map(), maskResetPending: new Set(), customHslDirty: new Set(), deletedMasks: [], renames: [],
    sentMasks: new Set(), instances: [], lifted: null, size: () => ({ draft: false }), pump: async () => {}, baselines: 0,
    endBaseline() { this.baselines++; },
  });
  const log = { mutations: 0, touched: 0 };
  const ctx = { s, step: async () => {}, mutate: (f) => { log.mutations++; return f(); }, touched: () => { log.touched++; } };
  return { s, ctx, log };
}
const radial = { type: 'ellipse', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2 };
const linear = { type: 'gradient', x: 0.5, y: 0.5 };
const names = (s) => s.masks.map((m) => m.name);
const refused = async (p, ...words) => {
  const e = await p.then(() => assert.fail('not refused'), (x) => x);
  assert.match(e.message, /^nothing was changed; rejected: /);
  for (const w of words) assert.ok(e.message.includes(w), `${w} in ${e.message}`);
};

test('a faulty call lists every fault and changes nothing', async () => {
  const { s, ctx, log } = photo();
  await refused(addMask(ctx, { parts: [{ type: 'ellipse', x: 0.5, y: 9, rx: 0.2, ry: NaN, colour: 1 }], opacity: 120,
    values: { l_nope: 1, l_exposure: 99 }, extra: true }),
    'extra: no such argument', 'parts[0].y', 'parts[0].ry', 'parts[0].colour', 'opacity', 'l_nope', 'l_exposure');
  await refused(addMask(ctx, { parts: [{ type: 'bogus' }] }), 'type is one of');
  await refused(addMask(ctx, { parts: [] }), 'parts is a list');
  await refused(addMask(ctx, { parts: [{ type: 'luminance', lo: 2, hi: -1 }] }), 'lo is above hi');
  await refused(addMask(ctx, { parts: [{ type: 'color', hue: 0.2 }, { type: 'color', hue: 0.4 }] }), 'one color range');
  await refused(editMask(ctx, { mask: 'Sky', opacity: 1 }), 'no mask "Sky"', 'masks: none');
  await refused(deleteMask(ctx, { mask: 'Sky' }), 'no mask');
  assert.deepEqual([s.masks, log.mutations, log.touched, s.baselines], [[], 0, 0, 0]);
});

test('a mask is named after its first component and numbered as the panel does', async () => {
  const { s, ctx } = photo();
  await addMask(ctx, { parts: [radial] });
  assert.deepEqual(names(s), ['Radial']);
  assert.equal(maskStepName(s, 'add_mask', { parts: [radial] }), 'Radial 2');
  const second = await addMask(ctx, { parts: [radial] });
  assert.deepEqual(names(s), ['Radial 1', 'Radial 2']);
  assert.deepEqual(second.also_changed, ['mask "Radial" renamed to "Radial 1"']);
  await refused(addMask(ctx, { parts: [linear], name: 'Radial 2' }), 'already exists');
  await refused(addMask(ctx, { parts: [linear], name: 'a#b' }), 'without #');
  await addMask(ctx, { parts: [linear], name: 'Sky' });
  assert.deepEqual(names(s), ['Radial 1', 'Radial 2', 'Sky']);
  assert.equal(followMaskSelection([{ name: 'Radial' }], s.masks.slice(0, 2), 'Radial'), 'Radial 1');
  assert.equal(followMaskSelection(s.masks, s.masks.slice(1), 'Radial 1'), 'Radial 2');
  assert.equal(followMaskSelection(s.masks, [], 'Sky'), null);
});

test('a call that changes nothing leaves the photo alone', async () => {
  const { s, ctx, log } = photo();
  await addMask(ctx, { parts: [radial, { ...radial, mode: 'subtract' }], name: 'A', values: { l_exposure: 1.004 } });
  assert.equal(s.masks[0].values.l_exposure, 1);
  Object.assign(log, { mutations: 0, touched: 0 });
  s.baselines = 0;
  const same = await editMask(ctx, { mask: 'A', invert: false, opacity: 100, hidden: false, rename: 'A', values: { l_exposure: 1 },
    replace_part: { index: 1, part: radial }, refine: { blur: 0 } });
  assert.equal(same.note, 'nothing to change');
  assert.deepEqual([log.mutations, log.touched, s.baselines], [0, 0, 0]);
  await editMask(ctx, { mask: 'A', values: { l_exposure: -1 } });
  assert.deepEqual([log.mutations, log.touched, s.baselines], [1, 1, 1]);
});

test('on an inverted mask, modes read as shown', async () => {
  const { s, ctx } = photo();
  await addMask(ctx, { parts: [radial], name: 'A', invert: true });
  assert.equal(s.masks[0].shapes[0].mode, undefined);
  const r = await editMask(ctx, { mask: 'A', add_parts: [radial, { ...linear, mode: 'subtract' }] });
  // adding to what shows takes away underneath, as the panel stores it
  assert.deepEqual(s.masks[0].shapes.map((p) => p.mode), [undefined, 'subtract', 'add']);
  assert.deepEqual(r.mask.parts.map((p) => p.mode), [undefined, 'add', 'subtract']);
  // a replaced component keeps its mode unless one is given
  await editMask(ctx, { mask: 'A', replace_part: { index: 1, part: linear } });
  assert.equal(s.masks[0].shapes[1].mode, 'subtract');
  // turned back, the mode given is the one shown afterwards
  await editMask(ctx, { mask: 'A', invert: false, replace_part: { index: 2, part: { ...linear, mode: 'subtract' } } });
  assert.equal(s.masks[0].shapes[2].mode, 'subtract');
});

test("a replaced gradient keeps its bend unless one is given, and darktable's soft fade", async () => {
  const { s, ctx } = photo();
  await addMask(ctx, { parts: [linear], name: 'A' });
  s.masks[0].shapes[0] = { ...s.masks[0].shapes[0], curvature: 0.8, fade: 'sigmoid' };
  const r = await editMask(ctx, { mask: 'A', replace_part: { index: 0, part: { ...linear, x: 0.2 } } });
  assert.deepEqual([r.mask.parts[0].x, r.mask.parts[0].curvature, r.mask.parts[0].fade], [0.2, 0.8, 'sigmoid']);
  assert.deepEqual([s.masks[0].shapes[0].curvature, s.masks[0].shapes[0].fade], [0.8, 'sigmoid']);
  await editMask(ctx, { mask: 'A', replace_part: { index: 0, part: { ...linear, curvature: -1.5 } } });
  assert.equal(s.masks[0].shapes[0].curvature, -1.5);
  await editMask(ctx, { mask: 'A', replace_part: { index: 0, part: { ...linear, curvature: 0 } } });
  assert.equal('curvature' in s.masks[0].shapes[0], false, 'straight says nothing');
  await refused(editMask(ctx, { mask: 'A', replace_part: { index: 0, part: { ...linear, curvature: 2.5 } } }), 'curvature');
});

test('components that cannot be edited here are listed, kept as they are, or removed', async () => {
  const { s, ctx } = photo();
  const object = { type: 'object', paths: [{ hole: false, points: [[0, 0, 0, 0, 0, 0]] }], mode: 'add' };
  const pixel = { type: 'pixel', id: 7, name: 'depth', mode: 'add' };
  const parametric = { type: 'parametric', channels: {} };
  s.addMask('AI', [object, pixel, parametric]);
  const [listed] = (await listMasks(ctx, {})).masks;
  assert.deepEqual(listed.parts.map((p) => p.editable), [false, false, false]);
  assert.ok(listed.not_editable_here.length >= 3);
  await refused(editMask(ctx, { mask: 'AI', replace_part: { index: 0, part: radial } }), 'not replaced');
  await refused(editMask(ctx, { mask: 'AI', add_parts: [{ type: 'color', hue: 0.5 }] }), 'parametric');
  await refused(editMask(ctx, { mask: 'AI', remove_parts: [0, 1, 2] }), 'delete_mask');
  await refused(editMask(ctx, { mask: 'AI', remove_parts: [3] }), 'not a part index');
  const before = JSON.stringify(s.masks[0].shapes);
  await editMask(ctx, { mask: 'AI', add_parts: [radial] });
  const kept = s.masks[0].shapes;
  assert.equal(JSON.stringify(kept.slice(0, 3)), before);
  assert.ok(kept[0] === object && kept[1] === pixel && kept[2] === parametric);
  const copy = await editMask(ctx, { mask: 'AI', duplicate_as: 'Copy' });
  assert.equal(copy.mask.name, 'Copy');
  assert.equal(copy.not_copied.length, 1);
  assert.deepEqual(s.masks.map((m) => m.shapes.length), [4, 3]);
});

test('a slider edit sends only its own fields and leaves Advanced modules on the mask', async () => {
  const { s, ctx } = photo();
  await addMask(ctx, { parts: [radial], name: 'A' });
  s.masks = [{ ...s.masks[0], extra: ['diffuse'], enabledModules: ['diffuse'], moduleStates: { diffuse: { enabled: true } } }];
  s.dirtySimple = new Map();
  await editMask(ctx, { mask: 'A', values: { l_exposure: 0.5 } });
  const m = s.masks[0];
  assert.deepEqual([m.extra, m.enabledModules, Object.keys(m.moduleStates)], [['diffuse'], ['diffuse'], ['diffuse']]);
  assert.deepEqual([...s.dirtySimple.get('A').keys()], ['exposure']);
  const [listed] = (await listMasks(ctx, { mask: 'A' })).masks;
  assert.ok(listed.not_editable_here.some((x) => x.includes('diffuse')));
  assert.deepEqual(listed.adjustments.map((a) => [a.id, a.value]), [['l_exposure', 0.5]]);
});

test('a module the user switched off stays off, and the reply says so', async () => {
  const { s, ctx } = photo();
  await addMask(ctx, { parts: [radial], name: 'A', values: { l_exposure: 1 } });
  s.setMaskModuleFlags('A', ['exposure'], []);
  const r = await editMask(ctx, { mask: 'A', values: { l_exposure: 0.3 } });
  assert.deepEqual(s.masks[0].disabledModules, ['exposure']);
  assert.equal(r.mask.adjustments.find((a) => a.id === 'l_exposure').module_off, true);
});

test('a range picked at a point is the engine sample, taken before anything changes', async () => {
  const { s, ctx, log } = photo();
  globalThis.sample = async () => ({ ev: -2, hue: 0.6, chroma: 0.04 });
  await addMask(ctx, { parts: [{ type: 'luminance', at: [0.5, 0.5], half_width: 0.5 }, { type: 'color', at: [0.1, 0.1], width: 0.1 }] });
  assert.deepEqual(s.masks[0].shapes, [sampledRange('luminance', { ev: -2 }, 0.5),
    { ...sampledRange('color', { hue: 0.6, chroma: 0.04 }), width: 0.1 }]);
  globalThis.sample = async () => { throw new Error('off the photo'); };
  log.mutations = 0;
  await refused(addMask(ctx, { parts: [{ type: 'color', at: [0.5, 0.5] }] }), 'off the photo');
  assert.equal(log.mutations, 0);
});

test('delete, and the overlay names the masks when it does not know one', async () => {
  const { s, ctx } = photo();
  await addMask(ctx, { parts: [radial], name: 'A', invert: true });
  assert.deepEqual(overlayMask(s, 'A'), { name: 'A', invert: true });
  assert.throws(() => overlayMask(s, 'B'), /no mask "B"; masks: "A"/);
  assert.deepEqual(await deleteMask(ctx, { mask: 'A' }), { deleted: 'A', masks: [] });
});

// an AI host that records what it is asked, with traced replies
function aiHost(ctx, { missing = [], faces = true, traced = false, paths = [{ hole: false, points: [[0.1, 0.1]] }], fail } = {}) {
  const asked = [], stored = traced ? null : { entry: 'e', width: 1, height: 1, bpc: 8, producer: 'p' };
  ctx.ai = {
    faces, traced, installed: async (model) => !missing.includes(model),
    run: async (a) => {
      asked.push(a);
      if (fail) throw new Error(fail);
      if (a.ask === 'depthMap') return { width: 2, height: 1, data: [0, 128] };
      return stored && a.ask !== 'depth' ? { paths, backdrop: null, pixels: stored } : paths;
    },
  };
  return asked;
}

test('AI components: every other check comes before a model, and models before any change', async () => {
  const { s, ctx, log } = photo();
  const asked = aiHost(ctx);
  await refused(addMask(ctx, { parts: [{ type: 'sky' }], opacity: 300 }), 'opacity');
  await refused(addMask(ctx, { parts: [{ type: 'sky' }, { type: 'object' }, { type: 'face', parts: ['chin'] },
    { type: 'depth', near: 0.5, far: 0.2 }, { type: 'subject', x: 1 }] }), 'give points', 'parts[2].parts', 'near is below far', 'parts[4].x');
  assert.deepEqual(asked, []);
  aiHost(ctx, { missing: ['mask-scene-segformer-b2', 'mask-face-parsing'] });
  await refused(addMask(ctx, { parts: [{ type: 'subject' }, { type: 'sky' }, { type: 'face', parts: ['eyes'] }] }),
    "use Sky once in Immage's Masks panel", 'Preferences > General > AI models', 'license');
  aiHost(ctx, { faces: false });
  await refused(addMask(ctx, { parts: [{ type: 'face', parts: ['eyes'] }] }), 'only in the Immage window');
  aiHost(ctx, { paths: [] });
  await refused(addMask(ctx, { parts: [{ type: 'ellipse', x: 0.5, y: 0.5, rx: 0.1, ry: 0.1 }, { type: 'water' }] }), 'nothing was found for Water');
  for (const [fail, said] of [['no-face', 'no face was found'], ['face-too-small', 'too small'], ['no-face-here', 'no face at a point'],
    ["cannot load the 'mask-face-parsing' model from x", 'does not load'], ['boom', 'the Face selection failed: boom']]) {
    aiHost(ctx, { fail });
    await refused(addMask(ctx, { parts: [{ type: 'face', parts: ['eyes'] }] }), said);
  }
  delete ctx.ai;
  await refused(addMask(ctx, { parts: [{ type: 'sky' }] }), 'not available');
  assert.deepEqual([s.masks, log.mutations, log.touched, s.baselines], [[], 0, 0, 0]);
});

test('AI components carry the panel\'s recipe, inset, backdrop, feather and starting refinement', async () => {
  const { s, ctx } = photo();
  const asked = aiHost(ctx);
  const r = await addMask(ctx, { parts: [{ type: 'subject' }, { type: 'object', box: [0, 0, 1, 1], mode: 'subtract' }] });
  assert.deepEqual(asked, [{ ask: 'mask', kind: 'subject', inset: true, backdrop: true },
    { ask: 'object', points: [], box: [0, 0, 1, 1], inset: false, backdrop: false }]);
  assert.equal(r.mask.name, 'Subject');
  const [a, b] = s.masks[0].shapes;
  assert.deepEqual([a.ai, a.feather, a.pixels.entry, a.mode], [{ kind: 'subject', inset: true, backdrop: true }, 0, 'e', undefined]);
  assert.deepEqual([b.ai, b.mode], [{ kind: 'object', box: [0, 0, 1, 1], inset: false, backdrop: false }, 'subtract']);
  assert.equal(s.masks[0].refine, undefined);
  assert.equal(r.edges, undefined);

  const sky = await addMask(ctx, { parts: [{ type: 'sky' }] });
  assert.equal(s.masks[1].refine.feather, 50);
  assert.match(sky.also_changed[0], /edge_aware 20/);
  await addMask(ctx, { parts: [{ type: 'sky' }], refine: { blur: 2 }, name: 'Mine' });
  assert.deepEqual(s.masks[2].refine, { feather: 0, blur: 2, detail: 0, contrast: 0 });

  // background is the engine's kind, not a hidden invert; inverted, a part is taken away
  asked.length = 0;
  await addMask(ctx, { parts: [{ type: 'background' }], name: 'B' });
  await addMask(ctx, { parts: [{ type: 'subject' }], invert: true, name: 'I' });
  assert.deepEqual(asked, [{ ask: 'mask', kind: 'background', inset: true, backdrop: false },
    { ask: 'mask', kind: 'subject', inset: false, backdrop: false }]);
  assert.equal(s.masks[3].invert, false);

  // added to a mask: no backdrop; on an inverted one the mode is as shown
  asked.length = 0;
  await editMask(ctx, { mask: 'I', add_parts: [{ type: 'people' }, { type: 'ellipse', x: 0, y: 0, rx: 1, ry: 1, mode: 'subtract' }] });
  assert.deepEqual(asked.map((x) => [x.inset, x.backdrop]), [[true, false]]);
  assert.deepEqual(s.masks[4].shapes.slice(1).map((x) => x.mode), ['subtract', 'add']);
  // an existing AI component is not replaced
  asked.length = 0;
  await refused(editMask(ctx, { mask: 'I', replace_part: { index: 1, part: { type: 'water' } } }), 'not replaced');
  assert.deepEqual(asked, []);
  // a drawn one replaced by an AI one keeps the mode it showed, and its inset follows
  await editMask(ctx, { mask: 'I', replace_part: { index: 2, part: { type: 'water' } } });
  assert.deepEqual([asked[0].inset, s.masks[4].shapes[2].mode], [false, 'add']);
});

test('face and depth components, and traced replies say so', async () => {
  const { s, ctx } = photo();
  let asked = aiHost(ctx);
  await addMask(ctx, { parts: [{ type: 'face', parts: ['lips', 'eyes'], points: [[0.2, 0.3]] }] });
  assert.equal(s.masks[0].name, 'Face');
  assert.deepEqual(asked, [{ ask: 'face', parts: ['eyes', 'lips'], points: [[0.2, 0.3]], inset: true }]);
  assert.deepEqual(s.masks[0].shapes[0].ai, { kind: 'face', parts: ['eyes', 'lips'], inset: true, backdrop: false, points: [[0.2, 0.3, 1]] });
  asked.length = 0;
  await addMask(ctx, { parts: [{ type: 'depth', at: [0.9, 0.5] }] });
  await addMask(ctx, { parts: [{ type: 'depth', near: 0, far: 0.25, feather: 4 }] });
  const d = 128 / 255;
  assert.deepEqual(asked, [{ ask: 'depthMap' }, { ask: 'depth', range: [d - 0.15, d + 0.15] }, { ask: 'depth', range: [0, 0.25] }]);
  assert.deepEqual([s.masks[1].shapes[0].depth, s.masks[1].shapes[0].feather, s.masks[2].shapes[0].feather],
    [[d - 0.15, d + 0.15], 0.01, 0.002]);
  asked = aiHost(ctx, { traced: true });
  const r = await addMask(ctx, { parts: [{ type: 'sky' }] });
  assert.match(r.edges, /traced outlines/);
  assert.equal(s.masks[3].shapes[0].pixels, undefined);
});

test('path components accept plain [x, y] points (auto curves) and 6-number Bézier points', async () => {
  const { s, ctx } = photo();
  // Plain [x, y] points -> Immage computes smooth Bézier curves
  const added = await addMask(ctx, {
    parts: [{ type: 'path', points: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]], feather: 0.01 }],
  });
  assert.equal(added.mask.name, 'Path');
  assert.equal(added.mask.parts[0].type, 'path');
  assert.equal(added.mask.parts[0].point_count, 4);
  assert.equal(added.mask.parts[0].feather, 0.01);
  const stored = s.masks[0].shapes[0];
  assert.equal(stored.type, 'path');
  assert.equal(stored.points.length, 4);
  assert.equal(stored.points[0].length, 6);
  assert.deepEqual(stored.smooth, [true, true, true, true]);
  // Auto handles are distinct from anchor corners
  assert.ok(Math.hypot(stored.points[0][4] - stored.points[0][0], stored.points[0][5] - stored.points[0][1]) > 0.05);

  // edit_mask replaces with explicit 6-number points and corner smooth flags
  await editMask(ctx, {
    mask: 'Path',
    replace_part: {
      index: 0,
      part: {
        type: 'path',
        points: [[0.1, 0.1, 0.1, 0.1, 0.1, 0.1], [0.9, 0.1, 0.9, 0.1, 0.9, 0.1], [0.5, 0.9, 0.5, 0.9, 0.5, 0.9]],
        smooth: [false, false, false],
        feather: 0.02,
      },
    },
  });
  assert.equal(s.masks[0].shapes[0].points.length, 3);
  assert.equal(s.masks[0].shapes[0].feather, 0.02);
  assert.equal(s.masks[0].shapes[0].smooth, undefined);

  // Fewer than 3 points is refused
  await refused(addMask(ctx, { parts: [{ type: 'path', points: [[0.1, 0.1], [0.9, 0.9]] }] }), '3 to');
});
