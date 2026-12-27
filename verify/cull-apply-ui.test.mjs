// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for runCullApply in app/src/background.ts: applying state
// lifecycle, cull-apply-progress listener reuse and updates, listener failure
// tolerance, and guaranteed cleanup on error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
const listeners = new Map();
let listenCount = 0;
let failListen = false;

globalThis.__listen = async (event, handler) => {
  listenCount++;
  if (failListen) throw new Error('listen failed');
  let list = listeners.get(event);
  if (!list) listeners.set(event, list = []);
  list.push(handler);
  return () => {};
};
globalThis.__invoke = async () => ({});

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=(e,h)=>globalThis.__listen(e,h);', shortCircuit: true };
    if (spec === '@tauri-apps/api/window') return { url: 'data:text/javascript,export const UserAttentionType={Informational:1};export const getCurrentWindow=()=>({isFocused:async()=>true,requestUserAttention:async()=>{}});', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-notification') return { url: 'data:text/javascript,export const isPermissionGranted=async()=>false;export const sendNotification=()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { runCullApply } = await import('../app/src/background.ts');
const { createCullBarActions } = await import('../app/src/cullBarActions.ts');
const { cullState, showPlan, updatePlan } = await import('../app/src/cullStore.ts');

function emit(event, payload) {
  for (const fn of listeners.get(event) ?? []) fn({ payload });
}

test('runCullApply sets applying state, streams progress events, reuses listener, and clears on completion', async () => {
  let release;
  const pending = runCullApply(42, 'apply', () => new Promise((r) => { release = () => r({ rejected: 3 }); }));
  assert.equal(cullState().applying?.session, 42);
  assert.equal(cullState().applying?.kind, 'apply');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(listenCount, 1, 'registers cull-apply-progress listener');

  // Matching session progress updates applying; another session is ignored
  emit('cull-apply-progress', { session: 42, kind: 'apply', stage: 'write', done: 4, total: 10 });
  assert.equal(cullState().applying?.done, 4);
  assert.equal(cullState().applying?.total, 10);
  emit('cull-apply-progress', { session: 99, kind: 'apply', stage: 'write', done: 9, total: 10 });
  assert.equal(cullState().applying?.done, 4, 'other session progress must be ignored');

  release();
  const res = await pending;
  assert.deepEqual(res, { rejected: 3 });
  assert.equal(cullState().applying, null, 'applying cleared after completion');

  // Second run reuses the existing listener
  const res2 = await runCullApply(42, 'undo', async () => ({ restored: 3 }));
  assert.deepEqual(res2, { restored: 3 });
  assert.equal(listenCount, 1, 'listener is registered only once');
  assert.equal(cullState().applying, null);
});

test('runCullApply clears applying state and rethrows when the backend call fails', async () => {
  await assert.rejects(
    () => runCullApply(7, 'apply', async () => {
      assert.equal(cullState().applying?.session, 7);
      throw new Error('disk full');
    }),
    /disk full/,
  );
  assert.equal(cullState().applying, null, 'applying must be cleared even when call rejects');
});

test('createCullBarActions apply persists defaults, reports changes/skipped/plan, and formats byYou vs highlights', async () => {
  let busy = false;
  const notes = [];
  const changesSeen = [];
  const stored = [];
  const updatedPlans = [];
  const applyOpts = [];
  const refreshedPlan = { session: { id: 11, state: 'applied' }, decisions: [], sets: [] };

  const actions = createCullBarActions({
    sessionId: 11,
    isBusy: () => busy,
    setBusy: (b) => { busy = b; },
    setNote: (n) => { notes.push(n); },
    onChanges: (c) => { changesSeen.push(c); },
    loadDefaults: () => ({ mode: 'quick', highlightRating: 0, highlightLabel: 0 }),
    storeDefaults: (d) => { stored.push(d); },
    runApply: (_id, _kind, work) => work(),
    cullApply: async (_id, opts) => {
      applyOpts.push(opts);
      return {
        rejected: 4,
        highlighted: 2,
        byYou: 0,
        restored: 0,
        changes: [{ target: { path: '/a.jpg', version: 0 }, state: { rating: 0, rejected: true, labels: 0 } }],
        skipped: [{ path: 'C:\\photos\\locked.raw', error: 'file-missing' }],
      };
    },
    cullUndo: async () => { throw new Error('unused'); },
    cullSession: async (id) => (id === 11 ? refreshedPlan : null),
    updatePlan: (p) => { updatedPlans.push(p); },
    editsDone: async () => {}, isOpen: () => true, announce: () => {},
  });

  await actions.apply(5, 0);
  assert.equal(busy, false);
  assert.deepEqual(stored, [{ mode: 'quick', highlightRating: 5, highlightLabel: 0, tagSets: false, colorSets: false }]);
  assert.deepEqual(applyOpts, [{ reject: true, highlightRating: 5, highlightLabel: null, tagSets: false, colorSets: false }]);
  assert.equal(changesSeen.length, 1);
  assert.deepEqual(updatedPlans, [refreshedPlan]);
  const finalNote = notes.at(-1);
  assert.equal(finalNote.kind, 'applied');
  assert.match(finalNote.text, /4/);
  assert.match(finalNote.text, /1 skipped/i);
  assert.equal(finalNote.skipped.length, 1);
  assert.ok(finalNote.skipped[0].startsWith('locked.raw: '), `expected basename in skipped: ${finalNote.skipped[0]}`);

  await actions.apply(0, 4, true, true);
  assert.deepEqual(stored.at(-1), { mode: 'quick', highlightRating: 0, highlightLabel: 4, tagSets: true, colorSets: true });
  assert.deepEqual(applyOpts.at(-1), { reject: true, highlightRating: null, highlightLabel: 4, tagSets: true, colorSets: true });
});

test('createCullBarActions undo restores, respects busy guard, and surfaces failure messages', async () => {
  let busy = true;
  let called = 0;
  const notes = [];
  const actions = createCullBarActions({
    sessionId: 12,
    isBusy: () => busy,
    setBusy: (b) => { busy = b; },
    setNote: (n) => { notes.push(n); },
    onChanges: () => {},
    loadDefaults: () => ({ mode: 'quick', highlightRating: 0, highlightLabel: 0 }),
    storeDefaults: () => {},
    runApply: (_id, _kind, work) => work(),
    cullApply: async () => { called++; throw new Error('disk full'); },
    cullUndo: async () => { called++; return { rejected: 0, highlighted: 0, byYou: 0, restored: 3, changes: [], skipped: [] }; },
    cullSession: async () => null,
    updatePlan: () => {},
    editsDone: async () => {}, isOpen: () => true, announce: () => {},
  });

  // Busy guard ignores re-entrant calls
  await actions.apply(3, 1);
  await actions.undo();
  assert.equal(called, 0);

  // Undo succeeds and clears busy
  busy = false;
  await actions.undo();
  assert.equal(busy, false);
  assert.equal(called, 1);
  assert.equal(notes.at(-1).kind, 'undone');
  assert.match(notes.at(-1).text, /3/);

  // Apply failure records error note and still clears busy
  await actions.apply(3, 1);
  assert.equal(busy, false);
  assert.equal(notes.at(-1).kind, 'error');
  assert.match(notes.at(-1).text, /disk full/);
});

test('an Apply that ends after its review was closed does not bring the review back, and still reports trouble', async () => {
  const plan = (id) => ({ session: { id, state: 'planned' }, decisions: [], sets: [], history: { cursor: 0, entries: [] } });
  const result = { rejected: 1, highlighted: 0, byYou: 0, restored: 0, changes: [], skipped: [] };
  for (const after of [null, plan(21)]) {
    for (const [work, says] of [
      [async () => result, null],
      [async () => ({ ...result, skipped: [{ path: '/a/locked.raw', error: 'x' }] }), /locked\.raw/],
      [async () => { throw new Error('disk full'); }, /disk full/],
    ]) {
      showPlan(plan(20));
      const notes = [], announced = [];
      const actions = createCullBarActions({
        sessionId: 20, isBusy: () => false, setBusy: () => {}, setNote: (n) => { if (n) notes.push(n); }, onChanges: () => {},
        loadDefaults: () => ({}), storeDefaults: () => {}, runApply: (_id, _kind, run) => run(),
        cullApply: async () => { showPlan(after); return work(); },
        cullUndo: async () => result, cullSession: async (id) => plan(id), updatePlan,
        editsDone: async () => {}, isOpen: () => cullState().plan?.session.id === 20, announce: (text) => announced.push(text),
      });
      await actions.apply(0, 0);
      assert.equal(cullState().plan?.session.id ?? null, after?.session.id ?? null, 'the review on show stays');
      assert.deepEqual(notes, [], 'no note on a bar that shows another review');
      if (says) { assert.equal(announced.length, 1); assert.match(announced[0], says); } else assert.deepEqual(announced, []);
    }
  }
  showPlan(null);
});

test('an Undo waits for the review edits still being written', async () => {
  const order = [];
  let written;
  const edit = new Promise((r) => { written = () => { order.push('edit'); r(); }; });
  const actions = createCullBarActions({
    sessionId: 1, isBusy: () => false, setBusy: () => {}, setNote: () => {}, onChanges: () => {}, loadDefaults: () => ({}), storeDefaults: () => {},
    runApply: (_id, _kind, run) => run(), cullApply: async () => ({}), cullSession: async () => null, updatePlan: () => {},
    cullUndo: async () => { order.push('undo'); return { restored: 1, changes: [], skipped: [] }; },
    editsDone: () => edit, isOpen: () => true, announce: () => {},
  });
  const undone = actions.undo();
  await new Promise((r) => setTimeout(r, 5));
  written();
  await undone;
  assert.deepEqual(order, ['edit', 'undo']);
});
