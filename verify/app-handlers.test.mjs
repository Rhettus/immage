// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests of what App.tsx does with one gesture, its own source run
// with stand-ins: removing the open virtual copy, a drag of the Graduated
// density line and its undo step, a cull's photos in another folder, a new
// raw's camera JPEG crop set up by a paste, a slider's value editor, what
// puts Heal's eyedropper away, when a pad's blend leaves the photo, when the
// editor around the panels follows a slider's drag, and Add folder's one dialog.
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
const { geotagTargetPhoto, geotagIntrinsicSkip, cachedGeotagPhotoIndex, geotagTargetKey, geotagTargets, filterHiddenCount, countNotInView } = await import('../app/src/geotagModel.ts');
const { markScope } = await import('../app/src/photoMarks.ts');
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
    const v = { hidden: null, painted: 0, small: 0, waits: [], timers: new Map(), next: 0 };
    v.lookShow = run(source, 'lookShow', {
      hoverCanvas: { current: {} }, hoverToken: { current: 0 }, presetHoverBusy: { current: false },
      lookWait: { current: 0 }, hoverFrom: { current: null }, placeLayers() {},
      navigatorUpdates: { submit: () => { v.small++; } },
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
    assert.deepEqual([v.painted, v.small, v.hidden], [2, 2, false], 'the navigator follows the blend');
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
  assert.ok(/if \(!reload\) \{\s*lookShow\(null, true\);\s*beginPadOpening\(session\.current\);\s*showOpening\(/.test(app), 'opening a photo drops the blend');
});

const recoveryAt = app.indexOf('  const geotagRecoverySkip =');
const recoverySource = app.slice(recoveryAt, app.indexOf('\n  const scheduleGeotagRecovery', recoveryAt));
const recoveryTarget = (revision, path, outcome = { status: 'pending' }, epoch = 1, extra = {}) => ({
  revision, path, version: 0, imgid: revision, epoch, outcome, ...extra,
});

test('Geotag recovery re-reads returning rows, skips current ineligible rows and continues after failures', async () => {
  const photos = [
    { imgid: 1, path: '/a', version: 0, filename: 'a.jpg' },
    { imgid: 2, path: '/b', version: 0, filename: 'b.jpg' },
    { imgid: 3, path: '/c', version: 0, filename: 'c.jpg' },
    { imgid: 4, path: '/d', version: 0, filename: 'd.jpg' },
    { imgid: -1, path: '/remote', version: 0, filename: 'remote.jpg' },
    { imgid: -(2 ** 41) - 1, path: '/video', version: 0, filename: 'video.mov', media_kind: 'video' },
    { imgid: 9, path: '/returning', version: 0, filename: 'returning.jpg' },
    { imgid: 10, path: '/offline', version: 0, filename: 'offline.jpg' },
  ];
  const expected = { known: true, value: null };
  const state = {
    draft: { targets: [
      recoveryTarget(1, '/recorded', { status: 'skipped', category: 'video' }, 1, { expected }),
      recoveryTarget(2, '/remote', { status: 'pending' }, 1, { expected }),
      recoveryTarget(3, '/video', { status: 'pending' }, 1, { expected }),
      recoveryTarget(4, '/a', { status: 'pending' }, 1, { expected }),
      recoveryTarget(5, '/b', { status: 'unknown' }, 9, { expected }),
      recoveryTarget(6, '/missing', { status: 'pending' }, 1, { expected }),
      recoveryTarget(9, '/returning', { status: 'skipped', category: 'index-only' }, 1, { expected }),
      recoveryTarget(10, '/offline', { status: 'skipped', category: 'index-only' }, 1, { expected }),
      recoveryTarget(11, '/offline-missing', { status: 'skipped', category: 'index-only' }, 1, { expected }),
    ] },
    undo: { targets: [
      recoveryTarget(7, '/c', { status: 'pending' }),
      recoveryTarget(8, '/d', { status: 'unknown' }, 9),
    ] },
  };
  const calls = [], accepted = [], published = [], statuses = [];
  let finished = 0;
  const engine = { current: { epoch: 9 } };
  const recover = run(recoverySource, 'recoverGeotagAfterRestore', {
    imagesRef: { current: photos }, geotagTargetPhoto: () => { throw new Error('recovery used a linear folder scan'); },
    geotagIntrinsicSkip, cachedGeotagPhotoIndex, geotagTargetKey,
    geotagRecoveryRef: { current: { epoch: 9 } },
    isOffline: (path) => path.startsWith('/offline'), folderSourceRef: { current: null },
    geotagState: () => state, engine,
    readGeotagLocation: async (target) => {
      calls.push(target.path);
      if (target.path === '/a') throw new Error('read failed');
      return { path: target.path, version: 0, imgid: 99, epoch: 9, current: null };
    },
    acceptGeotagRead: (target) => { accepted.push(target.path); return true; },
    geotagPublication: () => ({
      queue: (reply) => published.push(reply.path),
      finish: () => { finished++; },
    }),
    setStatus: (status) => statuses.push(status), t: (key) => key,
  });
  await recover(9);
  assert.deepEqual(calls, ['/a', '/b', '/missing', '/returning', '/c', '/d'],
    'remote, mounted-video and currently offline rows skip; missing and newly writable index-only rows are read');
  assert.deepEqual(accepted, ['/b', '/missing', '/returning', '/c', '/d'], 'one failure does not abort later draft or Undo rows');
  assert.ok(!calls.includes('/offline') && !calls.includes('/offline-missing'),
    'offline dominates both present and missing rows');
  assert.ok(!calls.includes('/recorded') && !calls.includes('/remote') && !calls.includes('/video'));
  assert.deepEqual(published, accepted);
  assert.equal(statuses.length, 1, 'the per-photo failure is reported once');
  assert.equal(finished, 1);
});

test('Geotag recovery still aborts immediately when the engine epoch changes', async () => {
  const expected = { known: true, value: null };
  const state = { draft: { targets: [
    recoveryTarget(1, '/a', { status: 'pending' }, 1, { expected }),
    recoveryTarget(2, '/b', { status: 'pending' }, 1, { expected }),
  ] }, undo: { targets: [recoveryTarget(3, '/c', { status: 'pending' })] } };
  const engine = { current: { epoch: 9 } }, calls = [], statuses = [];
  let finished = 0;
  const recover = run(recoverySource, 'recoverGeotagAfterRestore', {
    imagesRef: { current: [] }, geotagTargetPhoto, geotagIntrinsicSkip, cachedGeotagPhotoIndex, geotagTargetKey,
    geotagRecoveryRef: { current: { epoch: 9 } },
    isOffline: () => false, folderSourceRef: { current: null },
    geotagState: () => state, engine,
    readGeotagLocation: async (target) => {
      calls.push(target.path); engine.current.epoch = 10;
      return { path: target.path, version: 0, imgid: 1, epoch: 10, current: null };
    },
    acceptGeotagRead: () => { throw new Error('stale reply accepted'); },
    geotagPublication: () => ({ queue: () => {}, finish: () => { finished++; } }),
    setStatus: (status) => statuses.push(status), t: (key) => key,
  });
  await recover(9);
  assert.deepEqual(calls, ['/a']);
  assert.deepEqual(statuses, [], 'a stale generation is not reported as a current-drive failure');
  assert.equal(finished, 1);
});

test('Geotag recovery stops when its ownership is revoked even if the epoch is unchanged', async () => {
  const expected = { known: true, value: null };
  const state = { draft: { targets: [
    recoveryTarget(1, '/a', { status: 'pending' }, 1, { expected }),
    recoveryTarget(2, '/b', { status: 'pending' }, 1, { expected }),
    recoveryTarget(3, '/c', { status: 'pending' }, 1, { expected }),
  ] }, undo: { targets: [] } };
  const engine = { current: { epoch: 9 } };
  const recoveryRef = { current: { epoch: 9 } };
  const calls = [], statuses = [];
  let finished = 0;
  const recover = run(recoverySource, 'recoverGeotagAfterRestore', {
    imagesRef: { current: [] }, geotagTargetPhoto, geotagIntrinsicSkip, cachedGeotagPhotoIndex, geotagTargetKey,
    geotagRecoveryRef: recoveryRef, isOffline: () => false, folderSourceRef: { current: null },
    geotagState: () => state, engine,
    readGeotagLocation: async (target) => {
      calls.push(target.path);
      recoveryRef.current = null; // engine down/failed revokes ownership without an epoch change
      throw new Error('engine down');
    },
    acceptGeotagRead: () => { throw new Error('stale reply accepted'); },
    geotagPublication: () => ({ queue: () => {}, finish: () => { finished++; } }),
    setStatus: (status) => statuses.push(status), t: (key) => key,
  });
  await recover(9);
  assert.deepEqual(calls, ['/a'], 'no later target is contacted after ownership is lost');
  assert.deepEqual(statuses, [], 'a revoked recovery does not publish a current-drive failure');
  assert.equal(finished, 1);
});

test('Geotag recovery rejects a late successful reply after ownership is revoked', async () => {
  const expected = { known: true, value: null };
  const state = { draft: { targets: [
    recoveryTarget(1, '/a', { status: 'pending' }, 1, { expected }),
    recoveryTarget(2, '/b', { status: 'pending' }, 1, { expected }),
  ] }, undo: { targets: [] } };
  const recoveryRef = { current: { epoch: 9 } }, calls = [], accepted = [], published = [], statuses = [];
  let finished = 0;
  const recover = run(recoverySource, 'recoverGeotagAfterRestore', {
    imagesRef: { current: [] }, geotagTargetPhoto, geotagIntrinsicSkip, cachedGeotagPhotoIndex, geotagTargetKey,
    geotagRecoveryRef: recoveryRef, isOffline: () => false, folderSourceRef: { current: null },
    geotagState: () => state, engine: { current: { epoch: 9 } },
    readGeotagLocation: async (target) => {
      calls.push(target.path);
      recoveryRef.current = null;
      return { path: target.path, version: 0, imgid: 1, epoch: 9, current: null };
    },
    acceptGeotagRead: (target) => { accepted.push(target.path); return true; },
    geotagPublication: () => ({ queue: (reply) => published.push(reply.path), finish: () => { finished++; } }),
    setStatus: (status) => statuses.push(status), t: (key) => key,
  });
  await recover(9);
  assert.deepEqual(calls, ['/a']);
  assert.deepEqual(accepted, [], 'a late success is not accepted after engine down/failed');
  assert.deepEqual(published, []);
  assert.deepEqual(statuses, []);
  assert.equal(finished, 1);
});

test('Geotag stack toggles preserve exact IDs while Places still retargets covers', () => {
  const stackAt = app.indexOf('  const toggleStack =');
  const stackSource = app.slice(stackAt, app.indexOf('\n  };', stackAt) + 5);
  const gridAt = app.indexOf('  const toggleStacking =');
  const gridSource = app.slice(gridAt, app.indexOf('\n  };', gridAt) + 5);
  const badge = { expanded: true, memberIds: [1, 2], headId: 1, key: 'stack' };
  const toggleStack = (mapMode) => {
    const calls = [], selectionRef = { current: new Set([2]) }, pickAnchor = { current: 2 };
    const toggle = run(stackSource, 'toggleStack', {
      mapOpen: true, mapMode, selectionRef, pickAnchor,
      selectionAfterCollapse: () => { calls.push('rewrite'); return { selection: new Set([1]), anchor: 1 }; },
      setSelection: (selection) => calls.push(['selection', ...selection]),
      setExpandedStacks: (update) => calls.push(['view', ...update(new Set())]),
      toggleStackKey: (previous, key) => new Set([...previous, key]),
    });
    toggle(badge);
    return { calls, anchor: pickAnchor.current, selection: [...selectionRef.current] };
  };
  const geotagStack = toggleStack('geotag');
  assert.deepEqual(geotagStack.calls.filter((call) => call === 'rewrite' || call[0] === 'selection'), [],
    'Geotag never rewrites the selected JPEG to the RAW cover');
  assert.equal(geotagStack.anchor, 2);
  assert.ok(geotagStack.calls.some((call) => call[0] === 'view'), 'the stack view still toggles');
  const placesStack = toggleStack('places');
  assert.ok(placesStack.calls.includes('rewrite'));
  assert.equal(placesStack.anchor, 1, 'ordinary Places keeps cover retargeting');

  const toggleGrid = (mapMode, stackPairs = false) => {
    const calls = [], selectionRef = { current: new Set([2]) }, pickAnchor = { current: 2 }, keyboardFocus = { current: 2 };
    const toggle = run(gridSource, 'toggleStacking', {
      stackPairs, mapOpen: true, mapMode, passingAlone: [2], images: [{ imgid: 1 }, { imgid: 2 }],
      stackGroups: () => [], coverPartners: () => { calls.push('partners'); return [[1, [{ imgid: 2 }]]]; },
      selectionRef, pickAnchor, keyboardFocus,
      setSelection: (selection) => calls.push(['selection', ...selection]),
      setExpandedStacks: () => calls.push('collapse'),
      setSplitFiltered: (value) => calls.push(['split', value]),
      setStackPairs: (value) => calls.push(['stack', value]),
      storeStackPairs: (value) => calls.push(['store', value]),
    });
    toggle();
    return { calls, anchor: pickAnchor.current, focus: keyboardFocus.current };
  };
  const geotagGrid = toggleGrid('geotag');
  assert.equal(geotagGrid.calls.includes('partners'), false, 'Geotag does not even compute cover replacements');
  assert.equal(geotagGrid.calls.some((call) => call[0] === 'selection'), false);
  assert.equal(geotagGrid.anchor, 2);
  assert.equal(geotagGrid.focus, 2);
  assert.ok(geotagGrid.calls.includes('collapse'));
  assert.ok(geotagGrid.calls.some((call) => call[0] === 'store' && call[1] === true), 'toolbar stacking choice is persisted');
  const placesGrid = toggleGrid('places');
  assert.ok(placesGrid.calls.some((call) => call[0] === 'selection' && call[1] === 1));
  assert.equal(placesGrid.anchor, 1);
  assert.equal(placesGrid.focus, 1);
  const unstack = toggleGrid('places', true);
  assert.ok(unstack.calls.some((call) => call[0] === 'stack' && call[1] === false));
  assert.ok(unstack.calls.some((call) => call[0] === 'store' && call[1] === false), 'unstacking choice is persisted');
  assert.ok(unstack.calls.some((call) => call[0] === 'split' && call[1] === true));
});

const ordinaryScopeAt = app.indexOf('  const ordinaryGeotagGrid =');
const ordinaryScopeSource = app.slice(ordinaryScopeAt, app.indexOf('\n\n  const showFileMenu', ordinaryScopeAt));
const ordinaryScope = (images, shown, { mapOpen = true, mapMode = 'geotag', grid = true } = {}) => {
  const env = {
    mapOpenRef: { current: mapOpen }, mapModeRef: { current: mapMode }, gridRef: { current: grid },
    imagesRef: { current: images }, shownRef: { current: shown }, markScope,
  };
  const [ordinaryGeotagGrid, ordinaryPhotoScope, ordinarySelectedPhotos, ordinaryTargetIds] = run(
    ordinaryScopeSource,
    '[ordinaryGeotagGrid, ordinaryPhotoScope, ordinarySelectedPhotos, ordinaryTargetIds]', env);
  return { env, ordinaryGeotagGrid, ordinaryPhotoScope, ordinarySelectedPhotos, ordinaryTargetIds };
};
const scopePhoto = (imgid, path = `/p/${imgid}.jpg`, extra = {}) =>
  ({ imgid, path, filename: `${imgid}.jpg`, version: 0, labels: 0, ...extra });
const photoIds = (photos) => photos.map((photo) => photo.imgid);

test('ordinary Geotag grid scope excludes hidden IDs without changing staging or other modes', () => {
  const a = scopePhoto(1), b = scopePhoto(2);
  const images = [a, b], selection = new Set([1, 2]);
  const scope = ordinaryScope(images, [a]);
  assert.equal(scope.ordinaryGeotagGrid(), true);
  assert.deepEqual(scope.ordinaryPhotoScope(), [a]);
  assert.deepEqual(photoIds(scope.ordinarySelectedPhotos({ selection })), [1]);
  assert.deepEqual(photoIds(scope.ordinarySelectedPhotos({ from: a, selection })), [1]);
  assert.deepEqual(scope.ordinarySelectedPhotos({ from: b, selection }), [],
    'a hidden open photo cannot retarget the command to another visible photo');
  assert.deepEqual(scope.ordinarySelectedPhotos({ selection: new Set(), fallback: [b] }), []);
  assert.deepEqual(photoIds(scope.ordinarySelectedPhotos({ selection: new Set(), fallback: [a] })), [1]);
  assert.deepEqual(scope.ordinarySelectedPhotos({ selection: new Set() }), []);
  assert.deepEqual(scope.ordinaryTargetIds([1, 2]), [1]);
  assert.deepEqual(photoIds(geotagTargets(null, images, selection)), [1, 2],
    'Geotag staging deliberately retains the full exact selection');

  for (const options of [{ mapMode: 'places' }, { grid: false }, { mapOpen: false }]) {
    const ordinary = ordinaryScope(images, [a], options);
    assert.equal(ordinary.ordinaryGeotagGrid(), false);
    assert.deepEqual(photoIds(ordinary.ordinarySelectedPhotos({ selection })), [1, 2]);
    assert.deepEqual(photoIds(ordinary.ordinarySelectedPhotos({ selection: new Set(), fallback: [b] })), [2]);
    assert.deepEqual(ordinary.ordinaryTargetIds([1, 2]), [1, 2]);
  }
});

test('ordinary scope intersects exact imgids, not paths shared by virtual copies', () => {
  const original = scopePhoto(1, '/p/same.ORF', { version: 0 });
  const copy = scopePhoto(2, '/p/same.ORF', { version: 1, copy: true });
  const scope = ordinaryScope([original, copy], [copy]);
  const chosen = scope.ordinarySelectedPhotos({ selection: new Set([1, 2]) });
  assert.deepEqual(chosen, [copy]);
  assert.equal(chosen[0].version, 1);
});

test('Geotag out-of-view counts use the displayed rows after a stack collapses', () => {
  assert.match(app, /geotag=\{<GeotagPanel photos=\{geotagImages\} view=\{shown\}/,
    'the panel receives displayed rows, not the pre-stack filtered list');
  const raw = scopePhoto(1, '/p/raw.ORF'), jpeg = scopePhoto(2, '/p/jpeg.jpg');
  const target = { imgid: 2, path: jpeg.path, version: 0 };
  assert.equal(filterHiddenCount(new Set([2]), [raw]), 1);
  assert.equal(countNotInView([target], [raw]), 1);
  assert.equal(filterHiddenCount(new Set([2]), [raw, jpeg]), 0);
  assert.equal(countNotInView([target], [raw, jpeg]), 0);
});

test('rating and menus scope base targets before partners and preserve explicit snapshots', () => {
  const a = scopePhoto(1), b = scopePhoto(2), partner = scopePhoto(3);
  const images = [a, b, partner], selection = new Set([1, 2]);
  const scope = ordinaryScope(images, [a]);
  const rateAt = app.indexOf('  const rateTargets =');
  const rateSource = app.slice(rateAt, app.indexOf('\n  const togglePickRef', rateAt));
  const writes = [];
  const rateSelection = run(rateSource, 'rateSelection', {
    canMark: () => true, ordinarySelectedPhotos: scope.ordinarySelectedPhotos,
    selectionRef: { current: selection }, withPartners: (list) => [...list, partner],
    setMeta: (imgid) => writes.push(imgid),
  });
  rateSelection(a, { rating: 4 });
  assert.deepEqual(writes, [1, 3], 'the hidden selected B is excluded before the intentional partner is added');

  writes.length = 0;
  scope.env.shownRef.current = [];
  rateSelection(a, { rating: 5 }, [a, b]);
  assert.deepEqual(writes, [1, 2], 'an explicit visible snapshot is not intersected again at write time');

  const menuScope = ordinaryScope(images, [a]);
  const menuAt = app.indexOf('  const showFileMenu =');
  const menuSource = app.slice(menuAt, app.indexOf('\n  };', menuAt) + 5);
  let captured = null;
  const showFileMenu = run(menuSource, 'showFileMenu', {
    imagesRef: menuScope.env.imagesRef, selectionRef: { current: selection },
    ordinarySelectedPhotos: menuScope.ordinarySelectedPhotos, withPartners: (list) => list,
    setFileMenu: (value) => { captured = value; },
  });
  showFileMenu({ preventDefault() {}, clientX: 10, clientY: 20 }, 1);
  assert.deepEqual(photoIds(captured.selected), [1]);
  assert.deepEqual(photoIds(captured.targets), [1]);
  menuScope.env.shownRef.current = [];
  assert.deepEqual(photoIds(captured.selected), [1], 'the menu keeps its captured target list');

  for (const options of [{ mapMode: 'places' }, { grid: false }]) {
    const ordinary = ordinaryScope(images, [a], options), ordinaryWrites = [];
    const rate = run(rateSource, 'rateSelection', {
      canMark: () => true, ordinarySelectedPhotos: ordinary.ordinarySelectedPhotos,
      selectionRef: { current: selection }, withPartners: (list) => list,
      setMeta: (imgid) => ordinaryWrites.push(imgid),
    });
    rate(a, { rating: 4 });
    assert.deepEqual(ordinaryWrites, [1, 2], 'Places and the editor keep their prior scope');
  }
});

test('drag and P targets use the same ordinary scope', () => {
  const a = scopePhoto(1), b = scopePhoto(2), selection = new Set([1, 2]);
  const scope = ordinaryScope([a, b], [a]);
  const dragAt = app.indexOf('  const dragSet =');
  const dragSource = app.slice(dragAt, app.indexOf('\n  };', dragAt) + 5);
  const dragSet = run(dragSource, 'dragSet', {
    ordinarySelectedPhotos: scope.ordinarySelectedPhotos, selectionRef: { current: selection },
    withPartners: (list) => list,
  });
  assert.deepEqual(photoIds(dragSet(a)), [1]);
  assert.deepEqual(dragSet(b), [], 'a hidden open/drag fallback produces no ordinary target');
});

test('hidden open fallbacks stay out of inspected panels and keyword writes', () => {
  const a = scopePhoto(1), b = scopePhoto(2);
  const scope = ordinaryScope([a, b], [a]);
  const inspectedAt = app.indexOf('  const ordinaryCurrentEntry =');
  const inspectedSource = app.slice(inspectedAt, app.indexOf('\n  // The photos the Metadata', inspectedAt));
  const inspectedRef = { current: null };
  const inspected = run(inspectedSource, 'inspectedEntry', {
    ordinarySelectedPhotos: scope.ordinarySelectedPhotos, currentEntry: b,
    grid: true, shown: [a], selection: new Set([1, 2]), pickAnchor: { current: null },
    gridActivePhoto: () => null, inspectedRef,
    useMemo: (fn) => fn(), mapOpen: true, mapMode: 'geotag',
  });
  assert.equal(inspected, null);
  assert.equal(inspectedRef.current, null);

  const ordinary = ordinaryScope([a, b], [a], { grid: false });
  const editorInspected = run(inspectedSource, 'inspectedEntry', {
    ordinarySelectedPhotos: ordinary.ordinarySelectedPhotos, currentEntry: b,
    grid: false, shown: [a], selection: new Set(), pickAnchor: { current: null },
    gridActivePhoto: () => null, inspectedRef: { current: null },
    useMemo: (fn) => fn(), mapOpen: true, mapMode: 'places',
  });
  assert.equal(editorInspected, b, 'the editor keeps its hidden open-photo identity');

  const keywordAt = app.indexOf('  const setPhotoKeywords =');
  const keywordSource = app.slice(keywordAt, app.indexOf('\n  };', keywordAt) + 5);
  const writes = [];
  const setPhotoKeywords = run(keywordSource, 'setPhotoKeywords', {
    inspectedId: 1, selectionRef: { current: new Set([1, 2]) },
    ordinaryTargetIds: scope.ordinaryTargetIds,
    entryOf: (id) => [a, b].find((photo) => photo.imgid === id), canMark: () => true,
    writeKeywords: (targets, add, remove) => writes.push({ targets, add, remove }),
  });
  setPhotoKeywords([], ['tag']);
  setPhotoKeywords(['tag'], []);
  assert.deepEqual(writes.map((write) => write.targets), [[1], [1]],
    'remove keeps its selection cardinality and add keeps its single-photo cardinality');
});

test('ordinary open fallback memoizes its visible intersection across progress-only renders', () => {
  const a = scopePhoto(1), b = scopePhoto(2);
  const scope = ordinaryScope([a, b], [a]);
  let computations = 0;
  const selected = scope.ordinarySelectedPhotos;
  const counting = (args) => { computations++; return selected(args); };
  const at = app.indexOf('  const ordinaryCurrentEntry =');
  const source = app.slice(at, app.indexOf('\n  // The photos the Metadata', at));
  let previous = null, value;
  const useMemo = (fn, deps) => {
    if (previous && previous.length === deps.length && previous.every((entry, index) => Object.is(entry, deps[index]))) {
      return value;
    }
    previous = deps; value = fn(); return value;
  };
  const env = {
    ordinarySelectedPhotos: counting, currentEntry: a, mapOpen: true, mapMode: 'geotag',
    grid: true, shown: [a], selection: new Set([1, 2]), pickAnchor: { current: null },
    gridActivePhoto: () => null, inspectedRef: { current: null }, useMemo,
  };
  const render = () => run(source, 'inspectedEntry', env);
  assert.equal(render(), a);
  assert.equal(render(), a);
  assert.equal(computations, 1, 'unchanged mode, listing and open-photo inputs reuse the memo');
  const nextShown = [a];
  scope.env.shownRef.current = nextShown;
  env.shown = nextShown;
  assert.equal(render(), a);
  assert.equal(computations, 2, 'a new displayed listing recomputes the intersection once');
});

test('ordinary action constructors share the scope while explicit paste and Export ordering stay intact', () => {
  for (const source of [
    'const base = list ?? ordinarySelectedPhotos(',
    'gridTurnTargetsFromBase(ordinarySelectedPhotos({ from, selection: selectionRef.current })',
    'const list = ordinarySelectedPhotos({',
    'const list = hdrBrackets(ordinarySelectedPhotos({ selection: sel }).map(originalOf))',
    'const list = panoFrames(ordinarySelectedPhotos({ selection: sel }))',
    'const base = ordinarySelectedPhotos({ from: inspectedEntry, selection: selectionRef.current })',
    'pasteTargets(ordinaryPhotoScope(), previousClip ? new Set<number>() : selectionRef.current, fallback,',
    'fallback: inspectedRef.current ? [inspectedRef.current] : [],',
    'current={inspectedEntry && localPhoto(inspectedEntry) ? inspectedEntry : ordinaryCurrentEntry}',
    'shown={oldestFirst.filter(localPhoto)}',
  ]) assert.ok(app.includes(source), source);
  assert.ok(app.includes('editingPreset ? { targets: editingPreset.targets, skipped: 0 }'),
    'editing-preset targets remain explicit snapshots');
  assert.ok(app.includes(': chosen ? pasteTargets(chosen, new Set(chosen.map((i) => i.imgid)), null,'),
    'chosen paste targets remain explicit snapshots');
  assert.ok(app.includes('geotagTargets(photo, imagesRef.current, selectionRef.current)'));
  assert.ok(app.includes('geotagTargets(null, imagesRef.current, selectionRef.current)'));
});

test('Geotag selection reconciles against all images and other modes keep the grid list', () => {
  const at = app.indexOf('  useEffect(() => {\n    const reconciliation =');
  const source = app.slice(at, app.indexOf('\n\n', at));
  const images = [{ imgid: 1, path: '/a', version: 0 }, { imgid: 2, path: '/b', version: 0 }];
  const shown = [images[0]];
  const reconcile = (mapMode) => {
    let listed = null;
    run(source, 'undefined', {
      mapOpen: true, mapMode, images, shown, selection: new Set(), selectionRef: { current: new Set() },
      pickAnchor: { current: null }, followed: { current: null },
      followSelection: (list) => { listed = list; return { changed: false, followed: null }; },
      setSelection: () => { throw new Error('unexpected selection change'); },
      useEffect: (effect) => effect(),
    });
    return listed;
  };
  assert.equal(reconcile('geotag'), images);
  assert.equal(reconcile('places'), shown);
});

test('App captures map-click targets before asynchronous resolution', () => {
  const at = app.indexOf('  const captureGeotagPoint =');
  const source = app.slice(at, app.indexOf('\n\n  // Queue identity', at));
  const first = [{ imgid: 1 }], second = [{ imgid: 2 }], calls = [];
  let current = first;
  const mapModeRef = { current: 'geotag' };
  const capture = run(source, 'captureGeotagPoint', {
    geotagTargets: () => current, imagesRef: { current: [] }, selectionRef: { current: new Set() }, mapModeRef,
    stageGeotagTargets: (coordinates, targets) => calls.push({ coordinates, targets }),
  });
  const commit = capture();
  current = second;
  commit({ coordinates: { latitude: 1, longitude: 2 }, approximate: false });
  assert.deepEqual(calls, [{ coordinates: { latitude: 1, longitude: 2 }, targets: first }]);
  mapModeRef.current = 'places';
  commit({ coordinates: { latitude: 3, longitude: 4 }, approximate: false });
  assert.equal(calls.length, 1, 'leaving Geotag invalidates the captured commit');
});

test('Geotag keeps mounted-video classification local and does not strongly retain a listing index', () => {
  const immich = readFileSync(new URL('../app/src/immich.ts', import.meta.url), 'utf8');
  assert.ok(immich.includes('export const isRemote = (i: ImageEntry) => i.imgid < 0;'),
    'the shared negative-ID predicate is unchanged for People, Cull and other consumers');
  assert.ok(app.includes('cachedGeotagPhotoIndex(imagesRef.current)'));
  assert.match(app, /if \(!mapOpen \|\| mapMode !== "geotag"\) clearCachedGeotagPhotoIndexes\(\);/,
    'leaving Geotag clears even the current listing index');
  assert.ok(!app.includes('geotagEligibilityIndex'), 'no strong source+index ref survives folder navigation');
});

// the values a drag shows: App's own `values` (published) and the panels' (live)
const { FrameUpdates, Snapshot } = await import('../app/src/uiUpdates.ts');
function sliderDrag() {
  const between = (from, to) => { const at = app.indexOf(from); assert.ok(at >= 0, from); return app.slice(at, app.indexOf(to, at)); };
  const published = [], timers = new Map(), env = {
    Snapshot, optPreview: null, dragging: { current: true }, DRAWN_OVER: /^(vig_|tf_|crop_)/, CATCH_UP_MS: 250,
    FrameUpdates: class extends FrameUpdates { constructor(publish) { super(publish, () => 1, () => {}); } },
    useState: (make) => [make()], useRef: (current) => ({ current }), publishValues: (v) => published.push(v),
    window: { setTimeout: (f) => { timers.set(timers.size + 1, f); return timers.size; }, clearTimeout: (id) => timers.delete(id) },
    change: (c, v) => env.api.valueUpdates.current.enqueue((old) => ({ ...old, [c.id]: v })),
  };
  env.api = run(between('  const [liveValues] = useState', '  useEffect(() => () => { valueUpdates.current?.dispose()')
    + between('  const panelChange = ', '\n\n'), '{ liveValues, panelDrag, catchUp, valueUpdates, setValues, panelChange }', env);
  const move = (id, v) => { env.api.panelChange({ id }, v); env.api.valueUpdates.current.flush(); };
  return { env, published, timers, move, ...env.api };
}

test("a panel slider's drag reaches the panels each frame and the editor on a catch-up and on release", () => {
  const d = sliderDrag();
  d.move('exposure', 1); d.move('exposure', 2);
  assert.deepEqual(d.liveValues.get(), { exposure: 2 });
  assert.deepEqual(d.published, []);
  assert.equal(d.timers.size, 1, 'one catch-up at a time');
  [...d.timers.values()][0]();
  assert.deepEqual(d.published, [{ exposure: 2 }]);
  d.move('exposure', 3);
  d.env.dragging.current = false; d.panelDrag.current = false; d.catchUp.current();
  assert.deepEqual(d.published.at(-1), { exposure: 3 });
  assert.equal(d.timers.size, 0);
});

test('sliders drawn over the photo and option-drag previews reach the editor every frame', () => {
  const d = sliderDrag();
  d.move('vig_amount', 5);
  assert.deepEqual(d.published, [{ vig_amount: 5 }]);
  d.env.optPreview = { kind: 'mask', op: 'sharpen' };
  d.move('sharp_masking', 7);
  assert.deepEqual(d.published.at(-1), { vig_amount: 5, sharp_masking: 7 });
});

test('another photo or an undo during a drag reaches the editor at once, with no late catch-up', () => {
  const d = sliderDrag();
  d.move('exposure', 1);
  d.panelChange({ id: 'exposure' }, 2);
  d.setValues({ contrast: 9 });
  assert.deepEqual(d.published.at(-1), { contrast: 9 });
  assert.deepEqual(d.liveValues.get(), { contrast: 9 });
  assert.equal(d.timers.size, 0);
});

test("a color range's preview waits for a panel slider's release", () => {
  const at = app.indexOf('async function readRange()', app.indexOf('const hslRangeSize ='));
  assert.match(app.slice(at, at + 500), /!s\.idle \|\| \(panelDrag\.current && dragging\.current\)/);
});

// Match Camera on a new photo, with Auto after it: `during` is what the user does while it runs
async function newMatch(during, answer = async () => ({ profile: 20 })) {
  const at = app.indexOf('  const matchNewPhoto = async'), source = app.slice(at, app.indexOf('\n  };\n', at) + 5);
  const log = [], profilePick = { current: 0 }, userEdits = { current: 0 };
  let base = [{ op: 'autotone' }], live = true;
  const s = { isBaseline: true, values: {}, matchCamera: async () => { during?.({ profilePick, userEdits, s, leave: () => { live = false; } }); return answer(); },
              setMany: () => log.push('match') };
  const matchNewPhoto = run(source, 'matchNewPhoto', {
    profilePick, userEdits, isLive: () => live, setValues: () => {}, setHistoryBase: (f) => { base = f(base); }, profileLabel: () => 'Match Camera',
    PROFILE_MATCH: 20, controlById, change: () => log.push('step'), setStatus: (m) => log.push(m), cameraMatchError: () => 'error',
    matchCanceled: (e) => /canceled/.test(String(e)), runAutoTone: () => log.push('auto'),
  });
  await matchNewPhoto(s, true);
  return { log, base: base.map((i) => i.op) };
}

test("a new photo's match and Auto never write over what the user did meanwhile", async () => {
  assert.deepEqual(await newMatch(), { log: ['match', 'auto'], base: ['autotone', 'profile'] });
  // a slider: the match is a step of its own, and Auto stays away
  assert.deepEqual(await newMatch(({ userEdits, s }) => { userEdits.current++; s.isBaseline = false; }), { log: ['step'], base: [] });
  // an undo, a reset or another look: neither
  assert.deepEqual(await newMatch(({ userEdits, profilePick }) => { userEdits.current++; profilePick.current++; }), { log: [], base: [] });
  assert.deepEqual((await newMatch(({ leave }) => leave())).log, []);
  assert.deepEqual((await newMatch(null, async () => { throw new Error('no camera JPEG'); })).log, ['error', 'auto']);
  assert.deepEqual((await newMatch(({ leave }) => leave(), async () => { throw new Error('canceled'); })).log, []);
});

test('an undo, a reset, a preset and a tone mapper drop a match still under way', () => {
  for (const [name, call] of [['restore', (f) => f({ values: {} })], ['resetAll', (f) => f()], ['stepHistory', (f) => f(true)],
    ['changeMany', (f) => f([['tm_mode', 1]])], ['changeMany', (f) => f([['profile', 3]])]]) {
    const at = app.indexOf(`  const ${name} = `), source = app.slice(at, app.indexOf('\n  };\n', at) + 5), profilePick = { current: 0 };
    const stop = () => { throw new Error('far enough'); };
    try {
      const out = call(run(source, name, { profilePick, userEdits: { current: 0 }, wbTarget: { current: null }, session: { current: { closing: false, values: {} } },
        isLive: () => true, pastingRef: { current: false }, undo: { current: { past: [1], future: [] } }, record: stop, leaveBefore: stop, baseStale: { current: false }, setValues: stop }));
      out?.catch?.(() => {});
    } catch (e) { assert.match(String(e), /far enough/, name); }
    assert.equal(profilePick.current, 1, name);
  }
});

test('Add folder opens one dialog at a time, and again once it is answered, canceled or fails', async () => {
  const at = app.indexOf('  const addFolderOpen = '), source = app.slice(at, app.indexOf('\n  };\n', at) + 5);
  const dialogs = [], added = [], noop = () => {};
  const addFolder = run(source, 'addFolder', {
    useRef: (current) => ({ current }), open: () => new Promise((resolve, reject) => dialogs.push({ resolve, reject })),
    folders: ['/a'], setFolders: (next) => added.push(next), saveLibrary: noop, unhide: noop, indexOnly: false,
    showIndexOnly: noop, showFolder: async () => {}, setGrid: noop,
  });
  const first = addFolder();
  void addFolder(); void addFolder();
  assert.equal(dialogs.length, 1, 'clicks while it is open');
  dialogs[0].resolve('/b'); await first;
  assert.deepEqual(added, [['/a', '/b']]);
  const second = addFolder();
  dialogs[1].resolve(null); await second;
  assert.equal(added.length, 1, 'canceled');
  const third = addFolder();
  dialogs[2].reject(Error('no dialog')); await assert.rejects(third);
  void addFolder();
  assert.equal(dialogs.length, 4, 'after a failure');
});
