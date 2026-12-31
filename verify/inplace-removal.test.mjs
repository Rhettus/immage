// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Generative removal in place, the page's side, engine-free: what routes to it,
// the History step Session.removalEdit makes, when a reply is dropped, that
// no copy, paste or assistant tool carries the removals, and the list in Heal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';

let handlers = {}, calls = [];
globalThis.__invoke = async (cmd, args) => { calls.push([cmd, args]); return handlers[cmd]?.(args) ?? null; };
globalThis.window ??= globalThis;
globalThis.document ??= { documentElement: { lang: '', dir: '' } };
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');
// only the Masks panel's icons are used, and it brings most of the app along
registerHooks({
  resolve: (spec, ctx, next) => (spec === './MasksPanel'
    ? { url: 'data:text/javascript,export const TOOL_ICONS={};', shortCircuit: true } : next(spec, ctx)),
});
const { Session } = await import('../app/src/session.ts');
const { removesInPlace } = await import('../app/src/denoiseMode.ts');
const { outputErrorText } = await import('../app/src/exportResult.ts');
const { advancedCopies, basicCopies, copyModules } = await import('../app/src/advancedEdits.ts');
const { moduleSchema, setModule } = await import('../app/src/mcp/modules.ts');

const state = (params, enabled = true) => ({ enabled, params, blend: null });
const NONE = state('none', false), ONE = state('one'), TWO = state('two');

test('supported photos (RAW and JPEG) in place mode remove in place', () => {
  assert.equal(removesInPlace('inplace', true), true);
  assert.equal(removesInPlace('inplace', false), false, 'an unsupported format keeps its preview and copy');
  assert.equal(removesInPlace('dng', true), false);
  assert.equal(removesInPlace('dng', false), false);
  // removals already there: the next ones join them, whatever the setting
  assert.equal(removesInPlace('dng', true, true), true);
  assert.equal(removesInPlace('dng', false, true), false);
});

test('a photo has removals as its history left them, then as they were last changed', () => {
  const s = session(NONE);
  s.history = [];
  assert.equal(s.hasRemovals, false);
  s.history = [{ op: 'airemove', enabled: false }, { op: 'exposure', enabled: true }, { op: 'airemove', enabled: true }];
  assert.equal(s.hasRemovals, true);
  s.moduleStates.set('airemove#0', NONE);
  assert.equal(s.hasRemovals, false, 'undone here');
});

test('missing pixels read as such wherever the engine says so', () => {
  assert.match(outputErrorText('removal_missing'), /\.dtdata/);
  assert.equal(outputErrorText('stopped'), 'stopped', 'background.ts words a Stop itself');
});

// a Session with the engine's airemove instance and nothing else
function session(start) {
  const s = Object.create(Session.prototype);
  Object.assign(s, { directs: 0, touched: new Set(), modulesOpened: new Map(), moduleStates: new Map(), imgid: 7,
    flushed: 0, changes: 0, saves: 0, removals: 0, engine: start,
    flushEdits() { this.flushed++; }, async settled() {}, changed() { this.changes++; }, async pump() {},
    markUnsaved() { this.saves++; } });
  s.onRemoval = () => { s.removals++; };
  handlers = {
    module_state: ({ op, priority, restore }) => {
      assert.equal(op, 'airemove');
      assert.equal(priority, 0);
      const was = s.engine;
      if (restore) s.engine = restore;
      return { was, now: s.engine };
    },
  };
  calls = [];
  return s;
}
const restores = () => calls.filter(([c, a]) => c === 'module_state' && a.restore);

test('a removal is restored on the photo as one History step, and undo has the state before it', async () => {
  const s = session(NONE);
  let at;
  const applied = await s.removalEdit(async () => ({ was: '', state: ONE, count: 1 }), () => true,
    () => { at = s.moduleStates.get('airemove#0'); });
  assert.equal(applied, true);
  assert.deepEqual(s.engine, ONE);
  assert.deepEqual(at, NONE, 'the step records the state before the removal: undo restores it');
  assert.deepEqual(s.moduleStates.get('airemove#0'), ONE, 'and redo has the one after');
  assert.deepEqual(s.modulesOpened.get('airemove#0'), NONE);
  assert.ok(s.touched.has('airemove#0'));
  assert.equal(s.saves, 1);
  assert.equal(s.removals, 1);

  // a second one, then taking it out: the step before each, the state opened with kept
  await s.removalEdit(async () => ({ was: 'one', state: TWO, count: 2 }), () => true, () => {});
  await s.removalEdit(async () => ({ was: 'two', state: ONE, count: 1 }), () => true,
    () => { at = s.moduleStates.get('airemove#0'); });
  assert.deepEqual(at, TWO);
  assert.deepEqual(s.engine, ONE);
  assert.deepEqual(s.modulesOpened.get('airemove#0'), NONE);
});

test('the job holds up no other edit of the photo', async () => {
  const s = session(NONE);
  let during;
  await s.removalEdit(async () => { during = s.directs; return { was: '', state: ONE, count: 1 }; }, () => true);
  assert.equal(during, 0);
});

test('a reply is dropped when the removals changed, or the photo was left', async () => {
  for (const [name, change, was] of [
    ['an undo while it ran', (s) => { s.engine = TWO; }, 'one'],
    ['the module switched off', (s) => { s.engine = state('one', false); }, 'one'],
    ['the job started from other removals', () => {}, 'two'],
    ['the job started while the removal was undone, and it was redone since', () => {}, ''],
  ]) {
    const s = session(ONE);
    const applied = await s.removalEdit(async () => { change(s); return { was, state: state('three'), count: 1 }; },
      () => true, () => assert.fail(name));
    assert.equal(applied, false, name);
    assert.equal(restores().length, 0, name);
    assert.equal(s.saves, 0, name);
  }
  let s = session(NONE), open = true;
  assert.equal(await s.removalEdit(async () => { open = false; return { was: '', state: ONE, count: 1 }; }, () => open), false);
  assert.equal(restores().length, 0, 'another photo is open');
  s = session(NONE);
  assert.equal(await s.removalEdit(async () => { s.over = true; return { was: '', state: ONE, count: 1 }; }, () => true), false);
  assert.equal(restores().length, 0, 'the photo was closed');
});

test('a failed job changes nothing', async () => {
  const s = session(NONE);
  await assert.rejects(s.removalEdit(async () => { throw 'stopped'; }, () => true, () => assert.fail()), /stopped/);
  assert.equal(restores().length, 0);
});

test('the list is read for the removals the photo has, none while it has none', async () => {
  const s = session(ONE);
  handlers.removal_masks = (a) => { assert.deepEqual(a, { imgid: 7, path: '/p/a.orf', params: 'one' }); return { removals: [{ box: [0, 0, 1, 1], mask: 'm' }] }; };
  assert.equal((await s.inPlaceRemovals('/p/a.orf')).length, 1);
  s.engine = NONE;
  calls = [];
  assert.deepEqual(await s.inPlaceRemovals('/p/a.orf'), []);
  assert.ok(!calls.some(([c]) => c === 'removal_masks'));
});

test('no copy, paste, preset or assistant tool carries or changes the removals', async () => {
  const instance = (op) => ({ op, priority: 0, name: '', label: '', hand_edited: false, enabled: true, changed: true,
    in_history: true, owner: null, masked: false, switchable: true, copyable: true });
  // even an engine calling it copyable: Copy Settings leaves it out
  const list = [instance('airemove')];
  assert.deepEqual(advancedCopies(list), []);
  assert.deepEqual(basicCopies(list), []);
  assert.deepEqual(copyModules(list), []);
  assert.deepEqual(copyModules([{ ...instance('airemove'), copyable: false }]), []);
  handlers = {};
  await assert.rejects(moduleSchema({ op: 'airemove' }), /cannot be edited/);
  await assert.rejects(setModule({ s: {} }, { op: 'airemove', enabled: false }), /cannot be edited/);
});

test('Heal lists the DNG\'s removals and the photo\'s own, numbered together', () => {
  const require = createRequire(new URL('../app/package.json', import.meta.url));
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  return Promise.all([import('../app/src/HealPanel.tsx'), import('../app/src/spots.ts')]).then(([{ HealPanel }, { DEFAULT_FILL }]) => {
    const noop = () => {};
    const tool = { mode: 'heal', size: 0.03, feather: 0.5, opacity: 1, fill_mode: 1, fill_color: null, fill_brightness: 0, blur_type: 0, blur_radius: 10 };
    const render = (props) => renderToStaticMarkup(createElement(HealPanel, {
      tool, spots: [], selection: [], show: 'always', showOverlay: true, visualize: null, disabled: false, fill: DEFAULT_FILL,
      layers: [DEFAULT_FILL], activeLayer: 0, generativeBusy: false, generativePreview: false, modelInstalled: true,
      removeTool: null, removeErase: false, hasRemoval: true, removalObjects: null, removeFinding: false, removalCopy: null,
      removalSaved: null, coveringSpots: 0, aiBusy: false, canApply: false, undoDisabled: false, generativeApplying: false,
      picking: null, rangePreviewPinned: false, fillHidden: false, renderSlider: () => null, onUndoRemoval: noop, ...props,
    }));
    const html = render({ inPlace: true, appliedRemovals: [{ id: 'a', box: [0, 0, 1, 1], mask: 'm' }],
      inPlaceRemovals: [{ box: [0, 0, 1, 1], mask: 'n' }] });
    assert.ok(html.includes('Removal 1') && html.includes('Removal 2'));
    assert.ok(html.includes('no new file is made'));
    assert.ok(!html.includes('The preview is not saved'));
    const dng = render({ inPlace: false });
    assert.ok(dng.includes('The preview is not saved') && !dng.includes('no new file is made'));
    // the busy button says Removing, not Saving
    assert.ok(!render({ inPlace: true, generativeBusy: true, generativeApplying: true }).includes('Saving'));
  });
});

test('a changed removal has the denoise plane asked for again, unless it was stopped', async () => {
  const Q = await import('../app/src/aidenoiseQueue.ts');
  handlers = { aidenoise_status: () => ({ photos: [{ state: 'ready' }] }) };
  await Q.want('open', 5, '/p/a.orf', true);
  assert.equal(Q.planeState(5).kind, 'ready');
  Q.renew(5);
  assert.equal(Q.planeState(5).kind, 'unknown', 'App asks for an unknown one again');
  handlers = { aidenoise_status: () => ({ photos: [{ state: 'missing' }] }) };
  Q.hold(true);
  await Q.want('open', 5, '/p/a.orf', true);
  Q.stop(5);
  Q.renew(5);
  assert.equal(Q.planeState(5).kind, 'stopped');
});
