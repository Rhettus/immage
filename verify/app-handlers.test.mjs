// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests of what App.tsx does with one gesture, its own source run
// with stand-ins: removing the open virtual copy, a drag of the Graduated
// density line and its undo step, a cull's photos in another folder, a new
// raw's camera JPEG crop set up by a paste, a slider's value editor, what
// puts Heal's eyedropper away, and when a pad's blend leaves the photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.__invoke = async () => ({});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');
const { controlById, editedValue } = await import('../app/src/manifest.ts');
const { runCovers } = await import('../app/src/cullModel.ts');
const { preparePastePhoto } = await import('../app/src/pasteDefaults.ts');
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
// `source`, an expression or statements of App.tsx, with `env` for the names it uses
const run = (source, result, env) => new Function('env', `with(env) { ${transformSync('app.ts', source).code}; return ${result}; }`)(env);

const removeAt = app.indexOf('  const removeCopies = async');
const removeSource = app.slice(removeAt, app.indexOf('\n  };\n', removeAt) + 5);

function removal(images, current) {
  const calls = [], state = { current };
  const removeCopies = run(removeSource, 'removeCopies', {
    engineTurn: (f) => f(), currentRef: state, imagesRef: { current: images }, TRASH: 'trash',
    // as App's: the photo that is open is not opened again
    openFileNow: async (path, imgid = null) => {
      const id = imgid ?? images.find((i) => i.path === path && !i.copy)?.imgid ?? null;
      if (state.current?.path === path && (id === null || state.current.imgid === id)) return true;
      calls.push(['open', path, id]); state.current = { path, imgid: id }; return true;
    },
    closePhotoNow: async () => { calls.push(['close']); state.current = null; },
    leaveCrop: () => calls.push(['crop']), croppingRef: { current: false },
    commands: { removeVirtualCopy: async (id) => { calls.push(['remove', id]); return null; } },
    updateImages: (list) => calls.push(['list', list.map((i) => i.imgid)]), setStatus: () => {}, t: (k) => k,
  });
  return { removeCopies, calls, state };
}

test('removing the open virtual copy leaves it first, whether or not its original is listed', async () => {
  const original = { imgid: 1, path: '/p/a.orf', filename: 'a.orf', copy: false };
  const copy = { imgid: 2, path: '/p/a.orf', filename: 'a.orf', copy: true, version: 1 };
  const listed = removal([original, copy], { path: copy.path, imgid: 2 });
  await listed.removeCopies([copy]);
  assert.deepEqual(listed.calls, [['open', '/p/a.orf', 1], ['remove', 2], ['list', [1]]]);
  // a search found the copy alone
  const alone = removal([copy], { path: copy.path, imgid: 2 });
  await alone.removeCopies([copy]);
  assert.deepEqual(alone.calls, [['close'], ['remove', 2], ['list', []]]);
  assert.equal(alone.state.current, null);
  // another photo is open: it stays
  const other = removal([copy], { path: '/p/b.orf', imgid: 7 });
  await other.removeCopies([copy]);
  assert.deepEqual(other.calls, [['remove', 2], ['list', []]]);
});

test('a drag of the Graduated density line is one undo step, taken before its first change', async () => {
  const at = app.indexOf('onDragPoints={') + 'onDragPoints={'.length;
  const steps = [], params = { offset: 50, rotation: 0 };
  let last = null;
  const drag = run(`const drag = ${app.slice(at, app.indexOf('\n                    }}', at))}\n}`, 'drag', {
    gndActive: { op: 'graduatednd', priority: 0 }, userEdits: { current: 0 },
    record: (ids, label, gesture) => { if (gesture === undefined || gesture !== last) steps.push({ ...params }); last = gesture; },
    s: { graduatedndPoints: async (_i, _way, xa) => ({ offset: xa, rotation: 9 }), setFields: (_op, _p, edit) => Object.assign(params, edit) },
  });
  drag({ xa: 60 }, true, 1); drag({ xa: 70 }, true, 1);
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(params, { offset: 70, rotation: 0 });
  assert.deepEqual(steps, [{ offset: 50, rotation: 0 }]);
  drag({ xa: 80 }, false, 2);
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(steps, [{ offset: 50, rotation: 0 }, { offset: 70, rotation: 0 }]);
  // a press without a drag changes nothing, so it records nothing
  const overlay = app.slice(app.indexOf('<GraduatedNdOverlay'), app.indexOf('onWheelAdjust', app.indexOf('<GraduatedNdOverlay')));
  assert.equal(overlay.match(/record\(/g).length, 1, overlay);
});

test('a cull measuring in one folder leaves the grid of another alone', () => {
  const ids = new Set([1, 2]), folder = (...list) => list.map((imgid) => ({ imgid }));
  assert.equal(runCovers(ids, folder(3, 2)), true);
  assert.equal(runCovers(ids, folder(3, 4)), false);
  assert.equal(runCovers(undefined, folder(1)), false);
  assert.match(app, /const filling = grid && cull\.plan === null && cull\.fill !== null && cull\.fill\.shown && \w+;/);
});

test('a new raw set up by a paste gets the crop of its camera JPEG', async () => {
  const asked = [];
  globalThis.__invoke = async (cmd, args) => { if (cmd === 'paired_jpeg_size') { asked.push(args.path); return [6000, 2215]; } return {}; };
  const photo = (o = {}) => ({ raw: true, toneMappable: true, wasEdited: false, values: {}, neutral: {},
    context: { sensorWidth: 6000, sensorHeight: 4000, orientation: 0 },
    setMany(entries) { Object.assign(this.values, Object.fromEntries(entries)); }, async settled() {}, async flush() {}, ...o });
  const defaults = { profile: 0, compensation: 0, auto: false, preset: null };
  const s = photo();
  await preparePastePhoto(s, { ...defaults, jpegCrop: true }, '/p/a.orf');
  assert.deepEqual(asked, ['/p/a.orf']);
  assert.ok(Math.abs((s.values.crop_b - s.values.crop_t) * 4000 - 2215) < 1, JSON.stringify(s.values));
  assert.deepEqual([s.values.crop_l, s.values.crop_r], [0, 1]);
  // not with the preference off, for a JPEG, or for a photo already edited
  for (const [o, d] of [[{}, false], [{ raw: false }, true], [{ wasEdited: true }, true]]) {
    const other = photo(o);
    await preparePastePhoto(other, { ...defaults, jpegCrop: d }, '/p/a.orf');
    assert.equal(other.values.crop_b, undefined);
  }
  assert.equal(asked.length, 1);
});

test('a value editor left as it was opened changes nothing', () => {
  const exposure = controlById.get('exposure');
  assert.equal(editedValue(exposure, '0.6667', '0.6667'), null);
  assert.equal(editedValue(exposure, '0.6667', '0.67'), 0.67);
  assert.equal(editedValue(exposure, '0.6667', 'none'), null);
  assert.equal(editedValue(exposure, '9999', '9999'), null);
  const slider = readFileSync(new URL('../app/src/Controls.tsx', import.meta.url), 'utf8');
  assert.match(slider, /onBlur=\{\(e\) => \{\s*const v = editedValue\(shownControl\(c, layer\), e\.target\.defaultValue, e\.target\.value\);\s*if \(!cancel\.current && v !== null\) send\(ownValue\(v, layer\)\);/);
});

test("Heal's eyedropper: a right-click or a press off the photo puts it away, a pick or a pan does not", () => {
  const start = app.indexOf('    const cancel = (e: PointerEvent) => {', app.indexOf("Heal's eyedroppers are put away"));
  const source = app.slice(start, app.indexOf('\n    };\n', start) + 7);
  const press = ({ x = 0.5, button = 0, inside = true, picker = false } = {}) => {
    const seen = { cancelled: false, stopped: false };
    const cancel = run(source, 'cancel', {
      viewer: { current: { contains: () => inside } }, full: { current: {} }, viewZ: { current: 1 },
      paneXY: (cx, cy) => ({ sx: cx, sy: cy }), imageAt: (sx, sy) => ({ ix: sx, iy: sy }),
      setSpotPick: (v) => { assert.equal(v, null); seen.cancelled = true; },
    });
    cancel({ target: { closest: () => (picker ? {} : null) }, clientX: x, clientY: 0.5, button,
             preventDefault: () => {}, stopPropagation: () => { seen.stopped = true; } });
    return seen;
  };
  assert.deepEqual(press(), { cancelled: false, stopped: false }, 'a click on the photo picks');
  assert.deepEqual(press({ button: 1 }), { cancelled: false, stopped: false }, 'the middle button pans');
  assert.deepEqual(press({ button: 2 }), { cancelled: true, stopped: true }, 'a right-click cancels');
  assert.deepEqual(press({ x: 1.2 }), { cancelled: true, stopped: true }, 'a press beside the photo only cancels');
  assert.deepEqual(press({ inside: false }), { cancelled: true, stopped: false }, 'a press on a panel also does its action');
  assert.deepEqual(press({ inside: false, picker: true }), { cancelled: false, stopped: false }, "the eyedropper's own button toggles it");
});

test("a pad's blend stays until the edit it made is drawn, and goes at once when the drag was dropped", async () => {
  const from = app.indexOf('  const lookShow = (');
  const source = app.slice(from, app.indexOf('\n  };\n', from) + 5);
  const tick = () => new Promise((r) => setTimeout(r));
  const viewer = () => {
    const v = { hidden: null, painted: 0, waits: [], timers: new Map(), next: 0 };
    v.lookShow = run(source, 'lookShow', {
      hoverCanvas: { current: {} }, hoverToken: { current: 0 }, presetHoverBusy: { current: false },
      lookWait: { current: 0 }, hoverFrom: { current: null }, placeLayers() {},
      setHoverShown: (from) => { v.hidden = !from; },
      session: { current: { settled: (foreground) => {
        assert.equal(foreground, true, 'not held up by background copies');
        return new Promise((done, failed) => v.waits.push({ done, failed }));
      } } },
      window: { setTimeout: (f) => { v.timers.set(++v.next, f); return v.next; }, clearTimeout: (n) => v.timers.delete(n) },
    });
    v.paint = () => v.lookShow(() => v.painted++);
    return v;
  };
  // drawn, failed, or never answered: gone then, and not before
  for (const end of ['done', 'failed', 'timeout']) {
    const v = viewer();
    v.paint(); v.paint();
    assert.deepEqual([v.painted, v.hidden], [2, false]);
    v.lookShow(null);
    await tick();
    assert.equal(v.hidden, false, `${end}: the old frame is not shown first`);
    if (end === 'timeout') [...v.timers.values()].forEach((f) => f()); else v.waits[0][end](Error('x'));
    await tick();
    assert.equal(v.hidden, true, end);
    assert.equal(v.timers.size, 0, end);
  }
  // the next drag began meanwhile: the first one's end does not hide it
  const again = viewer();
  again.paint(); again.lookShow(null); again.paint();
  again.waits[0].done();
  await tick();
  assert.equal(again.hidden, false);
  assert.equal(again.timers.size, 0);
  const dropped = viewer();
  dropped.paint(); dropped.lookShow(null, true);
  assert.equal(dropped.hidden, true);
  assert.equal(dropped.waits.length, 0, 'the next photo is not waited for');
  // a dot held still sends the pad nothing: opening a photo hides the blend
  // before the next one's thumbnail is shown
  assert.ok(/if \(!reload\) \{\s*lookShow\(null, true\);\s*showOpening\(/.test(app), 'opening a photo drops the blend');
});
