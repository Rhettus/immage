// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Copy Settings' rows for the photo's Advanced modules (#176): which modules
// are listed, what a click ticks, and what the clip then holds. Engine-free
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import './load-app-ts.mjs';
// CopyDialog's hooks are the test's own, so it runs without a page
const dialog = new URL('../app/src/CopySettings.tsx', import.meta.url).href;
registerHooks({ resolve(spec, ctx, next) {
  if (ctx.parentURL !== dialog) return next(spec, ctx);
  if (spec === 'react') return { url: 'data:text/javascript,' + encodeURIComponent(
    'const h=()=>globalThis.__hooks;export const useState=(v)=>h().state(v),useRef=(v)=>h().ref(v),useEffect=(f,d)=>h().effect(f,d);'), shortCircuit: true };
  if (spec === './useDialogFocus') return { url: 'data:text/javascript,export const useDialogFocus=()=>({current:null});', shortCircuit: true };
  return next(spec, ctx);
} });
const { copyModules } = await import('../app/src/advancedEdits.ts');
const { CopyDialog, copiesModule, copiesModules, makeClip, masksToRead, readCopyGroups, toggleCopyModule, writeCopyGroups } = await import('../app/src/CopySettings.tsx');
const { settings } = await import('../app/src/settings.ts');

const inst = (op, more = {}) => ({ op, priority: 0, name: '', hand_edited: false, label: '', enabled: true, default_enabled: false,
  changed: true, copyable: true, masked: false, switchable: true, in_history: true, iop_order: 1, owner: null, ...more });
const whole = (op, priority = 0) => ({ op, priority, name: '', state: { enabled: true, params: '', blend: null } });

test('the list holds one row for each kind of module, and says what stays', () => {
  const rows = copyModules([
    inst('denoiseprofile'), inst('lowpass'), inst('lowpass', { owner: 'mask' }), inst('highpass', { changed: false }),
    inst('exposure'), inst('exposure', { priority: 1, label: '1' }), inst('exposure', { priority: 2, label: 'lift', name: 'lift', hand_edited: true }),
    inst('exposure', { priority: 3, label: '3', masked: true }), inst('rawprepare', { copyable: false }), inst('temperature', { copyable: false }),
  ]);
  assert.deepEqual(rows.map((r) => [r.op, r.labels, r.blocked]), [
    ['lowpass', [], undefined], ['exposure', ['1', 'lift'], undefined], ['exposure', ['3'], 'masked'], ['rawprepare', [], 'camera']]);
});

test('a click takes one module out, is remembered, and leaves the group', () => {
  const on = toggleCopyModule(new Set(['advanced']), 'lowpass', ['lowpass', 'highpass']);
  assert.equal(copiesModule(on, 'lowpass'), false);
  const saved = readCopyGroups(writeCopyGroups(on));
  assert.equal(copiesModule(saved, 'lowpass'), false);
  assert.equal(copiesModule(saved, 'bloom'), true, 'a kind not seen before is copied');
  const copies = [whole('lowpass'), whole('highpass')];
  assert.deepEqual(makeClip(saved, {}, undefined, [], copies).advanced.map((c) => c.op), ['highpass']);
  assert.equal(copiesModule(toggleCopyModule(saved, 'lowpass', ['lowpass', 'highpass']), 'lowpass'), true);
});

test('with the group off, a click on a module copies that one alone', () => {
  const on = toggleCopyModule(new Set(), 'lowpass', ['lowpass', 'highpass']);
  assert.deepEqual([copiesModule(on, 'lowpass'), copiesModule(on, 'highpass')], [true, false]);
});

test('module settings are read only for groups that carry them', () => {
  assert.equal(copiesModules(new Set(['masks', 'crop', 'look', 'skip:lowpass'])), false);
  assert.equal(copiesModules(new Set(['detail:Profiled Denoise'])), true);
});

test('the channel mixer goes with White Balance or with Advanced modules', () => {
  const copy = { ...whole('channelmixerrgb'), fields: { 'red[0]': 1.2 } };
  for (const g of ['advanced', 'basic:White Balance'])
    assert.deepEqual(makeClip(new Set([g]), {}, undefined, [], [copy]).advanced?.[0].fields, copy.fields, g);
  assert.equal(makeClip(new Set(['basic:Tone']), {}, undefined, [], [copy]).advanced, undefined);
});

test('a shared module switched off is copied so only with every one of its groups', () => {
  const off = { ...whole('colorbalancergb'), state: { enabled: false, params: '', blend: null }, fields: { white_fulcrum: 1, shadows_C: 0.4 } };
  const clip = (...groups) => makeClip(new Set(groups), {}, undefined, [], [off]).advanced;
  assert.equal(clip('basic:Presence'), undefined);
  assert.deepEqual(clip('basic:Presence', 'basic:Tone', 'colorgrading')[0].fields, off.fields);
  off.state.enabled = true;
  assert.deepEqual(clip('basic:Presence')[0].fields, { white_fulcrum: 1 }, "Color Grading's own setting stays");
});

test('the copy reads only the masks set to match, once each, and never again after a failed read', () => {
  const all = ['Brush 1', 'Brush 2', 'Brush 3'];
  assert.deepEqual(masksToRead(all, new Set(['Brush 2']), {}, new Set(), false), ['Brush 2'], 'not the unchecked ones');
  assert.deepEqual(masksToRead(all, new Set(['Brush 2', 'Brush 3']), { 'Brush 2': {} }, new Set(), false), ['Brush 3'], 'not one already read');
  assert.deepEqual(masksToRead(all, new Set(['Brush 3']), {}, new Set(), true), [], 'not while a read runs');
  assert.deepEqual(masksToRead(all, new Set(['Brush 1']), {}, new Set(['Brush 1']), false), [], 'a failed read is not retried');
});

test('Copy waits for a checked mask that is still behind the read of one unchecked meanwhile', async () => {
  const kept = [globalThis.window, globalThis.addEventListener, globalThis.removeEventListener];
  globalThis.window = globalThis;
  globalThis.addEventListener = globalThis.removeEventListener = () => {};
  settings.set('immage.copy.groups', writeCopyGroups(new Set(['masks'])));
  const slots = [], asked = [];
  let i, due, tree;
  const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
  const render = () => {
    do {
      i = 0; due = false;
      const effects = [];
      globalThis.__hooks = {
        state(v) { const k = i++; slots[k] ??= [typeof v === 'function' ? v() : v];
          return [slots[k][0], (n) => { const x = typeof n === 'function' ? n(slots[k][0]) : n; if (!Object.is(x, slots[k][0])) { slots[k][0] = x; due = true; } }]; },
        ref(v) { return slots[i++] ??= { current: v }; },
        effect(f, deps) { const k = i++; if (!slots[k] || !deps || deps.some((d, n) => !Object.is(d, slots[k].deps[n]))) effects.push(() => { slots[k] = { deps }; f(); }); },
      };
      tree = nodes(CopyDialog({ onCopy() {}, onClose() {}, inPlace: false,
        readModules: async () => ({ modules: [], masks: ['A', 'B'] }),
        readMasks: (names) => new Promise((done) => asked.push({ names, done })) }));
      for (const run of effects) run();
    } while (due);
  };
  const settle = async () => { for (let n = 0; n < 8; n++) await Promise.resolve(); render(); };
  const flip = (name) => { tree.find((n) => n.props?.['data-copy-mask'] === name).props.onChange(); render(); };
  const held = () => tree.find((n) => n.type === 'button' && String(n.props.className).includes('primary')).props.disabled;
  const note = () => tree.some((n) => n.props?.role === 'note');
  const busy = () => tree.some((n) => n.props?.role === 'status');
  const answer = async (k, low = false) => { asked[k].done({ results: Object.fromEntries(asked[k].names.map((n) => [n, { none: 'nothing', unsure: false }])), models: { subject: true, scene: true }, lowMemory: low }); await settle(); };
  try {
    render(); await settle();
    assert.ok(tree.some((n) => n.props?.['data-copy-mask'] === 'B'), 'the masks are listed');
    assert.equal(held(), false);
    flip('A');
    assert.deepEqual([held(), busy()], [true, true]);
    flip('A');
    assert.equal(held(), false, 'nothing is checked');
    flip('B');
    assert.deepEqual([asked.length, held(), busy()], [1, true, true], 'B waits behind the read of A');
    await answer(0);
    assert.deepEqual([asked[1].names, held()], [['B'], true]);
    assert.equal(note(), false);
    await answer(1, true);
    assert.deepEqual([held(), busy(), note()], [false, false, true], 'the Subject model left out is said');
  } finally { [globalThis.window, globalThis.addEventListener, globalThis.removeEventListener] = kept; }
});

test('the Subject model runs for an unsure mask only where there is memory for it', async () => {
  const { commands } = await import('../app/src/commands.ts');
  const { readMaskMeanings } = await import('../app/src/maskScene.ts');
  const own = ['aiModelStatus', 'aiMask', 'rangeMap', 'subjectModelFits'], kept = own.map((k) => commands[k]);
  const s = { masks: [{ name: 'A', shapes: [{ type: 'brush', points: [[0.3, 0.5], [0.6, 0.5]], size: 0.2, hardness: 1, density: 1 }] }],
              settled: async () => {}, preview: async () => ({ width: 96, height: 64 }) };
  let asked;
  commands.aiModelStatus = async () => ({ installed: true });
  commands.aiMask = async (kind) => { asked.push(kind); return []; };
  commands.rangeMap = async (_r, w, h) => new ArrayBuffer(8 + w * h);
  try {
    for (const [fits, runs] of [[async () => true, true], [async () => false, false], [async () => { throw Error('unread'); }, true]]) {
      asked = [];
      commands.subjectModelFits = fits;
      const read = await readMaskMeanings(s, ['A'], () => true);
      assert.ok(asked.includes('sky'), 'the landscape model always runs');
      assert.equal(asked.includes('subject'), runs);
      assert.equal(read.lowMemory, !runs);
      assert.ok(read.results.A, 'the mask is read either way');
    }
  } finally { own.forEach((k, n) => { commands[k] = kept[n]; }); }
});
