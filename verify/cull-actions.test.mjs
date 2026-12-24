// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull review: the one list of operations behind More, the frame menu and the
// "Ask for anything" search (cullActions.ts). Which items are off for the frame at the
// cursor, what each one sends to the backend, and how the search finds them.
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
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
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
globalThis.__invoke = async () => { throw new Error('no backend scripted'); };
const A = await import('../app/src/cullActions.ts');
const E = await import('../app/src/cullEdits.ts');
const S = await import('../app/src/cullStore.ts');

const d = (id, o = {}) => ({ id, sessionId: 1, path: `/a/${id}.jpg`, version: 0, backing: [], proposed: 'keep', finalStatus: null, status: 'keep',
  reason: 'unique', group: null, bestPath: null, best: false, highlight: false, merit: 1, factors: [], softSpot: null,
  reading: {}, fileSize: 1, fileModifiedMs: 1000 * id, applied: false, proposedGroup: null, proposedBest: false, edited: false,
  captured: 1000 + id * 10, ...o });
const set = (id, o = {}) => ({ id, origin: 'auto', min: null, max: null, reviewed: false, edited: 0, ...o });
const hist = (cursor = 0, n = cursor) => ({ cursor, entries: Array.from({ length: n }, (_, i) => ({ seq: i + 1, at: 1, label: { key: 'cull.history.keep_one', args: { name: 'f.jpg', n: '1' } } })) });

// set 7: frames 1 (best), 2; set 3: frames 5, 6; singles 10 and 11
function world({ history = hist(), applying = null } = {}) {
  const decisions = [
    d(1, { group: 7, best: true, proposedGroup: 7, proposedBest: true }),
    d(2, { group: 7, proposedGroup: 7 }),
    d(5, { group: 3, best: true, proposedGroup: 3, proposedBest: true, captured: 2000 }),
    d(6, { group: 3, proposedGroup: 3, captured: 2010, edited: true }),
    d(10), d(11),
  ];
  const plan = { session: { id: 1, scopeLabel: 'x', state: 'planned', settings: {}, totalCount: 6, keepCount: 6, rejectCount: 0, highlightCount: 0,
    groupCount: 2, createdAt: 1, updatedAt: 1, failed: [], editCount: 0, reviewedCount: 0, editedCount: 0 }, decisions, sets: [set(3), set(7, { reviewed: true })], history };
  S.showPlan(plan);
  S.setCull({ applying, open: null, dialog: null, menu: null, cheat: false });
  const calls = [];
  const grid = { selection: new Set(), cursor: null, order: decisions.map((x) => x.id) };
  E.setBridge({
    selection: () => grid.selection, cursor: () => grid.cursor,
    select: (ids, cursor) => { grid.selection = new Set(ids); grid.cursor = cursor ?? null; },
    decision: (id) => S.cullState().plan.decisions.find((x) => x.id === id),
    imgidOf: (x) => x.id, displayed: () => grid.order, onChanges: () => {}, tileRect: () => null,
  });
  globalThis.__invoke = async (cmd, args) => { calls.push([cmd, args]); return { decisions: [], sets: [], removedSets: [], notes: [], history, session: plan.session, changes: [] }; };
  const at = (id, selection = []) => { grid.cursor = id; grid.selection = new Set(selection); return A.actions(S.cullState().plan.decisions.find((x) => x.id === id)); };
  return { calls, grid, at };
}
const off = (list) => Object.fromEntries(list.map((a) => [a.id, a.off]));
const turn = () => new Promise((r) => setTimeout(r, 0));

test('every action has a unique id, a label and search words that include the label', () => {
  const list = world().at(2);
  assert.equal(new Set(list.map((a) => a.id)).size, list.length);
  for (const a of list) {
    assert.ok(a.label.length > 0, a.id);
    assert.ok(a.words.includes(a.label.toLowerCase()), a.id);
    assert.equal(typeof a.run, 'function');
  }
  assert.ok(list.length >= 20);
});

test('a middle frame of a set offers the frame, merge and split operations', () => {
  const o = off(world().at(2));
  for (const id of ['keep', 'reject', 'best', 'flip', 'remove', 'move', 'split', 'mergeNext', 'keepAll', 'limits', 'rules', 'compare', 'pickUp', 'confirm', 'keys']) {
    assert.equal(o[id], false, `${id} is on`);
  }
  // set 7 is first in time order: nothing to merge with before it; frame 2 is no first frame
  assert.equal(o.mergePrev, true);
  assert.equal(o.newSet, true, 'a new set needs two photos');
  assert.equal(o.revert, true, 'nothing of its own to undo');
  assert.equal(o.undo, true);
  assert.equal(o.redo, true);
});

test('the best frame cannot be made best again, and a first frame cannot be split', () => {
  const o = off(world().at(1));
  assert.equal(o.best, true);
  assert.equal(o.split, true);
  assert.equal(o.keep, false);
});

test('a single photo is off for everything that needs a set', () => {
  const o = off(world().at(10));
  for (const id of ['remove', 'split', 'mergeNext', 'mergePrev', 'mergePick', 'keepAll', 'bestOnly', 'limits', 'compare', 'confirm', 'unreview', 'best']) {
    assert.equal(o[id], true, `${id} is off`);
  }
  assert.equal(o.keep, false);
  assert.equal(o.rules, false, 'rules for every set need no set');
});

test('merge is offered toward the neighbor set in time order', () => {
  const w = world();
  const list = w.at(5);                                  // set 3, second in time
  const o = off(list);
  assert.equal(o.mergeNext, true, 'set 3 is last');
  assert.equal(o.mergePrev, false);
  assert.equal(o.mergePick, false);
  assert.ok(list.find((a) => a.id === 'mergePrev').label.includes('1'), 'names set 1, the earlier one');
});

test('an edited frame can be reverted; a selection of two can become a new set; undo and redo follow the history', () => {
  const w = world({ history: hist(1, 2) });
  const o = off(w.at(6));
  assert.equal(o.revert, false);
  assert.equal(o.undo, false);
  assert.equal(o.redo, false);
  assert.equal(off(w.at(10, [10, 11])).newSet, false);
  assert.equal(off(w.at(10, [10])).newSet, true);
});

test('Unreview is on only for a reviewed set', () => {
  const w = world();
  assert.equal(off(w.at(1)).unreview, false, 'set 7 is reviewed');
  assert.equal(off(w.at(5)).unreview, true);
});

test('while an Apply runs every action is off', () => {
  const w = world({ applying: { session: 1, kind: 'apply', stage: 'write', done: 0, total: 6, stageStartedAt: 0 } });
  assert.ok(w.at(2).every((a) => a.off));
});

test('running an action sends the same edit as its key', async () => {
  const w = world();
  w.at(2).find((a) => a.id === 'keep').run();
  await turn();
  assert.deepEqual(w.calls.at(-1), ['cull_edit', { sessionId: 1, learnFromReviews: false, edit: { type: 'setStatus', decisionIds: [2], status: 'keep' } }]);
  w.at(2).find((a) => a.id === 'flip').run();
  await turn();
  assert.deepEqual(w.calls.at(-1)[1].edit, { type: 'flip', decisionIds: [2] });
  w.at(2).find((a) => a.id === 'best').run();
  await turn();
  assert.deepEqual(w.calls.at(-1)[1].edit, { type: 'makeBest', decisionId: 2 });
  const n = w.calls.length;
  w.at(2).find((a) => a.id === 'rules').run();
  assert.equal(S.cullState().dialog.kind, 'limits');
  assert.equal(S.cullState().dialog.set, null);
  assert.equal(w.calls.length, n, 'opening a dialog sends nothing');
  w.at(2).find((a) => a.id === 'mergeNext').run();
  assert.deepEqual([S.cullState().dialog.kind, S.cullState().dialog.a, S.cullState().dialog.b], ['merge', 7, 3]);
});

test('search needs every typed word, ignores case, and finds actions by their other words', () => {
  const list = world().at(2);
  const ids = (q) => A.search(list, q).map((a) => a.id);
  assert.equal(ids('').length, list.length);
  assert.equal(ids('   ').length, list.length);
  assert.ok(ids('DISCARD').includes('reject'));
  assert.deepEqual(ids('discard'), ['reject']);
  assert.deepEqual(ids('side by side'), ['compare']);
  assert.deepEqual(ids('zzzz'), []);
  assert.deepEqual(ids('original proposal'), ['revert']);
});

// ---- a set's own menu, picked sets and a set dropped on another (setActions, dropSets) ----
const D = await import('../app/src/cullDefaults.ts');
const edits = (w) => w.calls.filter(([c]) => c === 'cull_edit').map(([, a]) => a.edit);
// a third set, after set 3 in time
function threeSets() {
  const w = world();
  const plan = S.cullState().plan;
  S.updatePlan({ ...plan, sets: [...plan.sets, set(9)], decisions: [...plan.decisions,
    d(20, { group: 9, best: true, captured: 3000, reading: { crispness: 90 } }), d(21, { group: 9, status: 'reject', captured: 3010 })] });
  return w;
}
const menu = (...sets) => Object.fromEntries(A.setActions(sets).flat().map((a) => [a.id, a]));

test('a set\'s menu acts on that set, wherever the cursor is', async () => {
  const w = threeSets();
  w.at(1);                                             // the cursor is in set 7
  const m = menu(3);
  assert.deepEqual(Object.keys(m), ['compare', 'review', 'selectAll', 'keepAll', 'bestOnly', 'rejectAll', 'limits', 'mergePrev', 'mergeNext', 'mergePick', 'dissolve', 'revert']);
  assert.equal(m.keepAll.off, true, 'every frame is kept already');
  assert.equal(m.revert.off, false);
  for (const id of ['bestOnly', 'rejectAll', 'dissolve', 'revert', 'review']) { m[id].run(); await turn(); }
  assert.deepEqual(edits(w), [
    { type: 'bestOnly', set: 3 },
    { type: 'setStatus', decisionIds: [5, 6], status: 'reject' },
    { type: 'move', decisionIds: [5, 6], target: { type: 'single' } },
    { type: 'revert', decisionIds: [6] },
    { type: 'review', sets: [3], reviewed: true },
  ]);
  assert.ok(menu(7).unreview && !menu(7).review, 'set 7 is reviewed');
});

test('picked sets share one menu, and each action is one edit', async () => {
  const w = threeSets();
  w.at(1);
  E.togglePicked(9); E.togglePicked(3);
  assert.deepEqual(E.setTargets(9), [3, 9], 'in number order');
  assert.deepEqual(E.setTargets(7), [7], 'a set outside the pick is on its own');
  const m = menu(...E.setTargets(9));
  for (const id of ['compare', 'limits', 'mergePick', 'selectAll']) assert.equal(m[id], undefined, id);
  for (const id of ['keepAll', 'bestOnly', 'dissolve']) { m[id].run(); await turn(); }
  assert.deepEqual(edits(w), [
    { type: 'setStatus', decisionIds: [5, 6, 20, 21], status: 'keep' },
    { type: 'setStatus', decisionIds: [6], status: 'reject' },
    { type: 'move', decisionIds: [5, 6, 20, 21], target: { type: 'single' } },
  ]);
  assert.deepEqual(E.targetIds(), [5, 6, 20, 21], 'the keys act on the picked sets, not on the cursor photo');
  S.mirrorSelection(new Set([2]), 2);
  assert.equal(S.cullState().picked.size, 0, 'moving to another photo ends the pick');
});

test('a set dropped on another asks, and once told not to merges on the sharper best', async () => {
  const w = threeSets();
  D.storeMergeConfirm(true);
  await E.dropSets(9, '3');
  let dlg = S.cullState().dialog;
  assert.deepEqual([dlg.kind, dlg.a, dlg.b, dlg.more, dlg.drop], ['merge', 9, 3, [], true]);
  assert.equal(edits(w).length, 0);
  S.openDialog(null);
  D.storeMergeConfirm(false);
  await E.dropSets(3, '9');
  assert.equal(S.cullState().dialog, null);
  assert.deepEqual(edits(w), [{ type: 'merge', a: 3, b: 9, bestDecisionId: 20 }]);
  // more than two sets ask even so, and never offer to stop asking
  S.pickSets([3, 9]);
  await E.dropSets(3, '7');
  dlg = S.cullState().dialog;
  assert.deepEqual([dlg.a, dlg.b, dlg.more, dlg.drop], [3, 9, [7], false]);
  assert.equal(edits(w).length, 1);
  await E.mergeSets([3, 9, 7], 20);
  assert.deepEqual(edits(w).at(-1), { type: 'mergeMany', sets: [3, 9, 7], bestDecisionId: 20 });
  assert.equal(S.cullState().picked.size, 0, 'the pick ends with its merge');
  D.storeMergeConfirm(true);
});

test('a set dropped on the singles dissolves; on itself or its rejects it does nothing', async () => {
  const w = threeSets();
  assert.equal(E.setDropZone(3, '3'), null);
  assert.equal(E.setDropZone(3, 'reject:3'), null);
  assert.equal(E.setDropZone(3, 'reject:9'), '9');
  assert.equal(E.setDropZone(3, 'single'), 'single');
  await E.dropSets(3, '3');
  assert.equal(edits(w).length, 0);
  await E.dropSets(3, 'single');
  assert.deepEqual(edits(w), [{ type: 'move', decisionIds: [5, 6], target: { type: 'single' } }]);
});

test('while an Apply runs a set\'s menu is off and a drop does nothing', async () => {
  const w = world({ applying: { session: 1, kind: 'apply', stage: 'write', done: 0, total: 6, stageStartedAt: 0 } });
  assert.ok(A.setActions([3]).flat().every((a) => a.off));
  await E.dropSets(3, '7');
  E.openSetMenu(3, { x: 1, y: 1 });
  assert.deepEqual([S.cullState().dialog, S.cullState().menu, edits(w).length], [null, null, 0]);
});
