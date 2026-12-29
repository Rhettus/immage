// SPDX-License-Identifier: GPL-3.0-or-later
// Editing an Auto Cull's sets by hand, the page's side: cullModel.ts (the review arrangement, numbers, progress,
// summaries, move targets, the plan after an edit), cullKeys.ts's table and cullEdits.ts's runs against a
// scripted backend. The rules themselves are the backend's (cull_review.rs); these check what the page does with
// what it is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
// the Tauri bridge, scripted: a test sets globalThis.__invoke to answer the commands cullEdits.ts calls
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
const M = await import('../app/src/cullModel.ts');
const K = await import('../app/src/cullKeys.ts');
const E = await import('../app/src/cullEdits.ts');
const S = await import('../app/src/cullStore.ts');

// a decision: frames of a set are 10 s apart from `at`
const d = (id, path, o = {}) => ({ id, sessionId: 1, path, version: 0, backing: [], proposed: 'keep', finalStatus: null, status: 'keep',
  reason: 'unique', group: null, bestPath: null, best: false, highlight: false, merit: 1, factors: [], softSpot: null,
  reading: {}, fileSize: 1, fileModifiedMs: 1000 * id, applied: false, proposedGroup: null, proposedBest: false, edited: false,
  captured: 1000 + id * 10, ...o });
const img = (imgid, path) => ({ imgid, path, filename: path.split('/').pop() });
const set = (id, o = {}) => ({ id, origin: 'auto', min: null, max: null, reviewed: false, edited: 0, ...o });
const hist = (n = 0, entries = n) => ({ cursor: n, entries: Array.from({ length: entries }, (_, i) => ({ seq: i + 1, at: 1, label: { key: 'cull.history.keep_one', args: { name: `f${i}.jpg`, n: '1' } } })) });
const session = (o = {}) => ({ id: 1, scopeLabel: 'x', state: 'planned', settings: { groupLookAlikes: true }, totalCount: 0, keepCount: 0, rejectCount: 0,
  highlightCount: 0, groupCount: 0, createdAt: 1, updatedAt: 1, failed: [], editCount: 0, reviewedCount: 0, editedCount: 0, ...o });

// sets 7 (frames 1-4: best 1, keeper 2, rejects 3 and 4), 3 (frames 5-6) and 9 (frames 7-9), singles 10 and 11;
// in time order the sets are 7, 3, 9, which is also the folder order the grid lists them in
function fixture() {
  const decisions = [
    d(1, '/a/1.jpg', { group: 7, best: true, proposedGroup: 7, proposedBest: true, reason: 'bestInGroup' }),
    d(2, '/a/2.jpg', { group: 7, proposedGroup: 7 }),
    d(3, '/a/3.jpg', { group: 7, proposedGroup: 7, status: 'reject', proposed: 'reject', reason: 'duplicateOf' }),
    d(4, '/a/4.jpg', { group: 7, proposedGroup: 7, status: 'reject', proposed: 'reject', reason: 'duplicateOf' }),
    d(5, '/a/5.jpg', { group: 3, best: true, proposedGroup: 3, proposedBest: true, captured: 2000 }),
    d(6, '/a/6.jpg', { group: 3, proposedGroup: 3, status: 'reject', proposed: 'reject', reason: 'duplicateOf', captured: 2010 }),
    d(7, '/a/7.jpg', { group: 9, best: true, proposedGroup: 9, proposedBest: true, captured: 3000 }),
    d(8, '/a/8.jpg', { group: 9, proposedGroup: 9, captured: 3010 }),
    d(9, '/a/9.jpg', { group: 9, proposedGroup: 9, captured: 3020 }),
    d(10, '/a/10.jpg'), d(11, '/a/11.jpg'),
  ];
  const sets = [set(3), set(7), set(9, { reviewed: true })];
  const items = decisions.map((x) => img(x.id, x.path));
  return { decisions, sets, items, map: M.byKey({ decisions }), plan: { session: session({ totalCount: 11 }), decisions, sets, history: hist() } };
}
const kinds = (rows) => rows.map((r) => r.kind === 'photos' ? `p${r.ids.join(',')}${r.tile ? '+tile' : ''}` : r.kind === 'label' ? `label:${r.key}` : `${r.kind}:${r.key}`);
const time = (i) => M.exifSeconds ? null : null;

test('set numbers are the rank by first frame time, not the id', () => {
  const { decisions } = fixture();
  // set 7 starts at 1010, set 3 at 2000, set 9 at 3000
  assert.deepEqual([...M.setNumbers(decisions)], [[7, 1], [3, 2], [9, 3]]);
  // a merge renumbers: set 3's frames join set 9, which then starts at 2000 and is second
  const moved = decisions.map((x) => x.id === 5 || x.id === 6 ? { ...x, group: 9 } : x);
  assert.deepEqual([...M.setNumbers(moved)], [[7, 1], [9, 2]]);
  // frames without a capture time sort by their file's time
  const loose = decisions.map((x) => x.group === 3 ? { ...x, captured: null, fileModifiedMs: 99_000_000 } : x);
  assert.deepEqual([...M.setNumbers(loose)], [[7, 1], [9, 2], [3, 3]]);
});

test('arrange with a review: join bands, the open set', () => {
  const { items, map, sets } = fixture();
  const review = { open: null, sets: new Map(sets.map((s) => [s.id, s])) };
  const plain = M.arrange(items, map, 'all', new Set(), undefined, review);
  assert.deepEqual(kinds(plain).filter((k) => k.startsWith('join')), ['join:join:7:3', 'join:join:3:9']);
  const h = plain.filter((r) => r.kind === 'header' && r.id === 'set');
  assert.deepEqual(h.map((r) => [r.set, r.number, r.reviewed]), [[7, 1, false], [3, 2, false], [9, 3, true]]);
  // no review argument: no join bands, as before
  assert.ok(!kinds(M.arrange(items, map, 'all', new Set())).some((k) => k.startsWith('join')));
  // a Show chip hides the join bands (a filter hides neighbors)
  assert.ok(!kinds(M.arrange(items, map, 'keep', new Set(), undefined, review)).some((k) => k.startsWith('join')));
});

test('the open set changes nothing in the arrangement: no viewer row, its rejects folded as the others', () => {
  const { items, map, sets } = fixture();
  const review = { open: 7, sets: new Map(sets.map((s) => [s.id, s])) };
  const closed = M.arrange(items, map, 'all', M.defaultCollapsed([...map.values()]), undefined, { ...review, open: null });
  const rows = M.arrange(items, map, 'all', M.defaultCollapsed([...map.values()]), undefined, review);
  assert.deepEqual(kinds(rows), kinds(closed));
  assert.ok(rows.some((r) => r.kind === 'photos' && r.set === 7 && r.tile));
  // a folded set stays folded when it is the open one
  const folded = M.arrange(items, map, 'all', new Set(['set:7']), undefined, review);
  assert.equal(folded.find((r) => r.key === 'set:7').collapsed, true);
});

test('header rows carry the reviewed flag, edited count, tags and limits', () => {
  const { items, map } = fixture();
  const many = Array.from({ length: 12 }, (_, i) => d(100 + i, `/b/${i}.jpg`, { group: 40, proposedGroup: 40, best: i === 0 }));
  const all = [...items, ...many.map((x) => img(x.id, x.path))];
  const dm = new Map([...map, ...M.byKey({ decisions: many })]);
  const sets = new Map([[40, set(40, { origin: 'merged', min: 2, max: null, edited: 3 })], [7, set(7, { origin: 'split' })]]);
  const rows = M.arrange(all, dm, 'all', new Set(), undefined, { open: null, sets });
  const h40 = rows.find((r) => r.key === 'set:40'), h7 = rows.find((r) => r.key === 'set:7');
  assert.deepEqual(h40.tags, ['merged', 'large', 'limits']);
  assert.deepEqual([h40.edited, h40.limits], [3, { min: 2, max: null }]);
  assert.deepEqual(h7.tags, ['split']);
  assert.equal(h7.limits, null);
});

test('the review arrangement keeps every band height constant and sums to the grid geometry', () => {
  const { items, map, sets } = fixture();
  const review = { open: 9, sets: new Map(sets.map((s) => [s.id, s])) };
  const g = M.groupedGeometry(M.groupedRows(items, map, 'all', new Set(), 3, review), { cols: 3, cell: 100, column: 100, gap: 6, width: 400 });
  for (const n of g.bands) assert.ok([44, 28, 36].includes(g.rowHeights[n]), String(g.rowHeights[n]));
});

test('review progress, next to review (wraps, null when none)', () => {
  const { decisions, sets } = fixture();
  const ordered = M.setsInOrder(decisions, sets);
  assert.deepEqual(ordered.map((s) => s.id), [7, 3, 9]);
  assert.deepEqual(M.reviewProgress(sets), { done: 1, total: 3 });
  assert.equal(M.nextToReview(ordered, 7), 3);
  assert.equal(M.nextToReview(ordered, 3), 7);          // 9 is reviewed: wraps
  assert.equal(M.nextToReview(ordered, null), 7);
  assert.equal(M.nextToReview(ordered.map((s) => ({ ...s, reviewed: true })), 7), null);
  assert.equal(M.nextToReview([], null), null);
  assert.equal(M.nextToReview(ordered.map((s) => (s.id === 7 ? s : { ...s, reviewed: true })), 7), null, 'only the current one is left');
});

test('edited photos, isEdited and the Apply summary', () => {
  const { decisions, sets } = fixture();
  const edited = decisions.map((x) => x.id === 2 ? { ...x, status: 'reject', edited: true } : x);
  assert.deepEqual(M.editedPhotos(edited).map((x) => x.id), [2]);
  assert.equal(M.isEdited(edited[1]), true);
  assert.equal(M.isEdited({ ...edited[0], edited: undefined }), false);
  const sum = M.editSummary({ decisions: edited.map((x) => x.group === 3 ? { ...x, best: false } : x), sets: [set(7, { origin: 'merged' }), set(9, { origin: 'split', reviewed: true }), set(3)] });
  assert.deepEqual(sum, { photos: 1, merges: 1, splits: 1, unreviewed: 2, noBest: 1 });
  assert.equal(M.editSummary({ decisions, sets }).noBest, 0);
});

test('move targets, and whether a drop would change anything', () => {
  const { decisions } = fixture();
  const t1 = M.moveTargets(decisions, [5]);
  assert.deepEqual(t1.sets.map((s) => [s.id, s.number, s.count, s.bestPath]), [[7, 1, 4, '/a/1.jpg'], [9, 3, 3, '/a/7.jpg']]);
  assert.equal(t1.canNew, false);
  assert.equal(t1.canSingle, true);
  const t2 = M.moveTargets(decisions, [10, 11]);
  assert.equal(t2.canNew, true);
  assert.equal(t2.canSingle, false);
  assert.equal(t2.sets.length, 3);
  assert.equal(M.alreadyThere(decisions, [5, 6], { type: 'set', set: 3 }), true);
  assert.equal(M.alreadyThere(decisions, [5, 7], { type: 'set', set: 3 }), false);
  assert.equal(M.alreadyThere(decisions, [10, 11], { type: 'single' }), true);
  assert.equal(M.alreadyThere(decisions, [10, 5], { type: 'single' }), false);
  assert.equal(M.alreadyThere(decisions, [10, 11], { type: 'newSet' }), false);
  assert.equal(M.alreadyThere(decisions, [], { type: 'single' }), false);
});

test('keep limits preview as the backend applies them: the best always counts', () => {
  const { decisions } = fixture();
  assert.deepEqual(M.limitsPreview(decisions, 9, null, 1), { kept: 1, total: 3 });
  assert.deepEqual(M.limitsPreview(decisions, 9, null, 0), { kept: 1, total: 3 });
  assert.deepEqual(M.limitsPreview(decisions, 7, 3, null), { kept: 3, total: 4 });
  assert.deepEqual(M.limitsPreview(decisions, 7, 9, null), { kept: 4, total: 4 });
  assert.deepEqual(M.limitsPreview(decisions, 9, null, null), { kept: 3, total: 3 });
});

test('withEdit: replaces decisions and sets, removes sets, recounts as the backend does', () => {
  const { plan } = fixture();
  const result = {
    decisions: [{ ...plan.decisions[1], status: 'reject', edited: true }, { ...plan.decisions[6], group: null, best: false, edited: true }, { ...plan.decisions[7], group: null, edited: true }, { ...plan.decisions[8], group: null, edited: true }],
    sets: [set(7, { edited: 1 })], removedSets: [9], history: hist(1), notes: [], session: session({ id: 1 }),
  };
  const next = M.withEdit(plan, result);
  assert.deepEqual(next.sets.map((s) => [s.id, s.edited]), [[3, 0], [7, 1]]);
  assert.equal(next.decisions[1].status, 'reject');
  assert.equal(next.decisions[0], plan.decisions[0], 'untouched decisions are the same objects');
  const keep = next.decisions.filter((x) => x.status === 'keep').length;
  assert.deepEqual([next.session.keepCount, next.session.rejectCount, next.session.groupCount], [keep, 11 - keep, 2]);
  assert.deepEqual([next.session.editCount, next.session.editedCount, next.session.reviewedCount], [1, 4, 0]);
  assert.deepEqual(next.history, hist(1));
  // an empty result changes nothing but the history
  assert.equal(M.withEdit(plan, { decisions: [], sets: [], removedSets: [], history: hist(), notes: [] }).decisions, plan.decisions);
  // a set that lost all its frames is not a set, even if the backend did not say so
  assert.deepEqual(M.withEdit(plan, { decisions: plan.decisions.filter((x) => x.group === 3).map((x) => ({ ...x, group: null })), sets: [], removedSets: [], history: hist(1), notes: [] }).sets.map((s) => s.id), [7, 9]);
});

test('history helpers and the label text: plurals come from n, numbers are numbers', () => {
  assert.deepEqual([M.canUndoEdit(hist(0, 2)), M.canRedoEdit(hist(0, 2)), M.canUndoEdit(hist(2)), M.canRedoEdit(hist(2))], [false, true, true, false]);
  assert.equal(M.undoEntry(hist(2)).seq, 2);
  assert.equal(M.redoEntry(hist(1, 3)).seq, 2);
  assert.equal(M.undoEntry(hist(0)), null);
  const l = { key: 'cull.history.keep_one', args: { name: 'A.jpg', n: '1' } };
  assert.equal(M.labelKey(l), 'cull.history.keep');
  assert.deepEqual(M.labelVars({ key: 'cull.history.keep_other', args: { n: '12' } }), { n: 12 });
  assert.deepEqual(M.labelVars({ key: 'cull.history.best', args: { name: 'B.jpg' } }), { name: 'B.jpg' });
  assert.equal(E.labelText(l), 'Keep A.jpg');
  assert.equal(E.labelText({ key: 'cull.history.keep_other', args: { n: '12' } }), 'Keep 12 photos');
  assert.equal(E.labelText({ key: 'cull.history.limits', args: { set: '2', min: 'any', max: '3' } }), 'Set 2: keep any to 3');
  assert.equal(E.labelText({ key: 'cull.history.carried', args: { n: '4' } }), 'Carried over from the earlier cull');
  assert.equal(E.labelText({ key: 'cull.note.merged_one', args: { n: '1' } }), 'Merged: 1 frame. Review the best frame.');
});

test('every key the backend can put in a label or a note has a string in English', () => {
  const en = JSON.parse(readFileSync(new URL('../app/src/locales/en.json', import.meta.url), 'utf8'));
  const src = ['cull_review.rs', 'cull_review_carry.rs', 'cull_cmds.rs'].map((f) => readFileSync(new URL(`../app/src-tauri/src/${f}`, import.meta.url), 'utf8')).join('\n');
  const keys = new Set([...src.matchAll(/"(cull\.(?:history|note)\.[A-Za-z]+)(?:_\{[^"]*)?"/g)].map((m) => m[1]));
  // `plural(base, n)` and `format!("cull.note.merged_{}", ...)` build the suffixed keys
  for (const base of ['keep', 'reject', 'flip', 'remove', 'move', 'newSet', 'revert']) keys.add(`cull.history.${base}`);
  keys.add('cull.note.merged');
  assert.ok(keys.size >= 20, `found ${keys.size}`);
  const missing = [...keys].filter((k) => !(k in en) && !(`${k}_one` in en && `${k}_other` in en));
  assert.deepEqual(missing, []);
  const fr = JSON.parse(readFileSync(new URL('../app/src/locales/fr.json', import.meta.url), 'utf8'));
  assert.deepEqual([...keys].filter((k) => !(k in fr) && !(`${k}_one` in fr)), []);
});

test('one selection place, the cursor after its frame leaves, the open set after it goes', () => {
  const place = (id) => (id < 10 ? 'a' : id < 20 ? 'b' : null);
  assert.deepEqual(M.oneSelectionPlace([1, 12, 2], place, 12), [12]);
  assert.deepEqual(M.oneSelectionPlace([1, 12, 2], place, null), [1, 2]);
  // no anchor (a filter hid its photo): the open set's photos, when it has any
  assert.deepEqual(M.oneSelectionPlace([1, 12, 2], place, null, place(12)), [12]);
  assert.deepEqual(M.oneSelectionPlace([1, 12, 2], place, 1, place(12)), [1, 2]);
  assert.deepEqual(M.oneSelectionPlace([1, 2], place, null, place(12)), [1, 2]);
  assert.deepEqual(M.oneSelectionPlace([], place, null), []);
  const order = [1, 2, 3, 4, 5];
  assert.equal(M.cursorAfterLeave(order, 3, new Set([1, 2, 3])), 3);
  assert.equal(M.cursorAfterLeave(order, 3, new Set([1, 2, 5])), 2, 'the nearest, the earlier one first on a tie');
  assert.equal(M.cursorAfterLeave(order, 3, new Set([4, 5])), 4);
  assert.equal(M.cursorAfterLeave(order, 3, new Set()), null);
  assert.equal(M.cursorAfterLeave(order, 9, new Set([1])), null);
  assert.equal(M.openAfter(7, [3, 7, 9], [3, 7, 9]), 7);
  assert.equal(M.openAfter(7, [3, 9], [3, 7, 9]), 9, 'the set that took its index');
  assert.equal(M.openAfter(9, [3, 7], [3, 7, 9]), 7, 'the last one when the index is past the end');
  assert.equal(M.openAfter(7, [], [7]), null);
  assert.equal(M.openAfter(null, [3], [3]), null);
});

test('5,000 photos in 600 sets arrange in under 20 ms', () => {
  const decisions = [], items = [], sets = [];
  for (let s = 0; s < 600; s++) {
    sets.push(set(s + 1));
    for (let k = 0; k < 6; k++) { const id = s * 8 + k + 1; decisions.push(d(id, `/p/${id}.jpg`, { group: s + 1, best: k === 0, status: k < 2 ? 'keep' : 'reject', captured: id * 3 })); }
  }
  for (let k = 0; decisions.length < 5000; k++) decisions.push(d(100000 + k, `/p/s${k}.jpg`));
  for (const x of decisions) items.push(img(x.id, x.path));
  const map = M.byKey({ decisions });
  const review = { open: 300, sets: new Map(sets.map((s) => [s.id, s])) };
  const folded = M.defaultCollapsed(decisions);
  const run = () => { const t0 = performance.now(); const rows = M.arrange(items, map, 'all', folded, undefined, review); return [performance.now() - t0, rows.length]; };
  run();
  const best = Math.min(run()[0], run()[0], run()[0]);
  assert.ok(best < 20, `${best.toFixed(1)} ms`);
});

// ---- cullKeys: every row of the table ------------------------------------------------------------------------
const ev = (key, o = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
const ctx = (o = {}) => ({ mac: false, focus: true, typing: false, applying: false, sets: true, tray: 0, selected: 0, canUndo: true, canRedo: true, ...o });
const ck = (e, c) => K.cullKey(e, ctx(c));

test('cullKey: every row of the key table', () => {
  assert.equal(ck(ev('k')), 'keep');
  assert.equal(ck(ev('x')), 'flip');
  assert.equal(ck(ev('b')), 'best');
  assert.equal(ck(ev('e')), 'remove');
  assert.equal(ck(ev('v')), 'moveMenu');
  assert.equal(ck(ev('n'), { selected: 0 }), 'split');
  assert.equal(ck(ev('n'), { selected: 1 }), 'split');
  assert.equal(ck(ev('n'), { selected: 2 }), 'newSet');
  assert.equal(ck(ev('u')), 'mergeNext');
  assert.equal(ck(ev('U', { shiftKey: true })), 'mergePrev');
  assert.equal(ck(ev('c')), 'compare');
  assert.equal(ck(ev(']', { code: 'BracketRight' })), 'nextSet');
  assert.equal(ck(ev('[', { code: 'BracketLeft' })), 'prevSet');
  assert.equal(ck(ev(' ')), 'toggleSelect');
  assert.equal(ck(ev('ArrowRight', { shiftKey: true })), 'extend');
  assert.equal(ck(ev('End', { shiftKey: true })), 'extend');
  assert.equal(ck(ev('x', { ctrlKey: true })), 'pickUp');
  assert.equal(ck(ev('v', { ctrlKey: true }), { tray: 2 }), 'drop');
  assert.equal(ck(ev('Escape'), { tray: 2 }), 'putBack');
  assert.equal(ck(ev('Escape'), { selected: 3 }), 'clearSelection');
  assert.equal(ck(ev('Enter', { ctrlKey: true })), 'confirmNext');
  assert.equal(ck(ev('Enter', { ctrlKey: true, shiftKey: true })), 'unreview');
  assert.equal(ck(ev('z', { ctrlKey: true })), 'undoEdit');
  assert.equal(ck(ev('Z', { ctrlKey: true, shiftKey: true })), 'redoEdit');
  assert.equal(ck(ev('y', { ctrlKey: true })), 'redoEdit');
  assert.equal(ck(ev('?', { shiftKey: true })), 'cheatSheet');
  // the command key is Cmd on a Mac and Ctrl elsewhere
  assert.equal(ck(ev('x', { metaKey: true }), { mac: true }), 'pickUp');
  assert.equal(ck(ev('x', { ctrlKey: true }), { mac: true }), null);
  assert.equal(ck(ev('x', { metaKey: true })), null);
  assert.equal(ck(ev('Enter', { metaKey: true }), { mac: true }), 'confirmNext');
});

test('cullKey: Ctrl+Z falls through to the app when the review history does not allow it', () => {
  assert.equal(ck(ev('z', { ctrlKey: true }), { canUndo: false }), null);
  assert.equal(ck(ev('z', { ctrlKey: true, shiftKey: true }), { canRedo: false }), null);
  assert.equal(ck(ev('y', { ctrlKey: true }), { canRedo: false }), null);
  // the app's own paste (Ctrl+V needs Shift or Alt) is never taken, nor a drop with an empty tray
  assert.equal(ck(ev('V', { ctrlKey: true, shiftKey: true }), { tray: 3 }), null);
  assert.equal(ck(ev('v', { ctrlKey: true }), { tray: 0 }), null);
  assert.equal(ck(ev('v', { ctrlKey: true, altKey: true }), { tray: 3 }), null);
});

test('cullKey: Tab, plain Enter and the app\'s own letters are never taken', () => {
  for (const key of ['Tab', 'Enter', 'Delete', 'Backspace', 'a', 'd', 't', 'f', 'p', 'y', 'i', 'l', 'g', 'w', 'o', 'h', 's', 'j', 'm', 'r', 'q', 'z', '\\', ...'0123456789'.split(''), 'ArrowLeft', 'ArrowUp', 'Home', 'PageDown']) {
    assert.equal(ck(ev(key)), null, `plain ${key}`);
  }
  assert.equal(ck(ev('Tab', { shiftKey: true })), null);
  for (const key of ['k', 'x', 'b', 'e', 'n', 'u', 'v', ' ', 'Enter', 'z']) {
    assert.equal(ck(ev(key, { altKey: true })), null, `Alt+${key}`);
    assert.equal(ck(ev(key, { altKey: true, ctrlKey: true })), null, `Ctrl+Alt+${key}`);
  }
  // Shift with a letter that has no shifted meaning is the app's (Shift+J, Shift+M, Shift+H)
  for (const key of ['K', 'X', 'B', 'E', 'N', 'V', 'J', 'M', 'H', 'S']) assert.equal(ck(ev(key, { shiftKey: true })), null, `Shift+${key}`);
  assert.equal(ck(ev('x', { ctrlKey: true, shiftKey: true })), null);
  assert.equal(ck(ev('c', { ctrlKey: true })), null);
  assert.equal(ck(ev('a', { ctrlKey: true })), null, 'select all stays the app\'s');
});

test('cullKey: nothing while typing, in a dialog, applying, outside the area or with no sets', () => {
  for (const key of ['k', 'x', 'b', ' ', 'n', 'u', 'Escape', '?']) {
    assert.equal(ck(ev(key), { typing: true }), null, `typing ${key}`);
    assert.equal(ck(ev(key), { applying: true }), null, `applying ${key}`);
    assert.equal(ck(ev(key), { focus: false }), null, `outside ${key}`);
    assert.equal(ck(ev(key), { sets: false }), null, `no sets ${key}`);
  }
  assert.equal(ck(ev('z', { ctrlKey: true }), { typing: true }), null);
  assert.equal(ck({ ...ev('a'), isComposing: true }), null);
  // Escape with nothing to put back or clear is the app's (it leaves the grid)
  assert.equal(ck(ev('Escape'), { selected: 1, tray: 0 }), null);
});

// ---- cullEdits against a scripted backend ----------------------------------------------------------------------
function world(extra = {}) {
  const f = fixture();
  S.showPlan(f.plan);
  const calls = [];
  const grid = { selection: new Set([2]), cursor: 2, order: [1, 2, 3, 4], changes: [] };
  E.setBridge({
    selection: () => grid.selection, cursor: () => grid.cursor,
    select: (ids, cursor) => { grid.selection = new Set(ids); grid.cursor = cursor ?? null; },
    decision: (id) => S.cullState().plan.decisions.find((x) => x.id === id),
    imgidOf: (x) => x.id, displayed: () => grid.order, onChanges: (c) => grid.changes.push(...c), tileRect: () => null,
  });
  globalThis.__invoke = async (cmd, args) => { calls.push([cmd, args]); return (extra.reply ?? (() => { throw new Error('unscripted'); }))(cmd, args, f); };
  return { f, calls, grid };
}
const reply = (o = {}) => ({ decisions: [], sets: [], removedSets: [], notes: [], history: hist(1), session: session(), changes: [], ...o });

test('runEdit merges the reply into the plan, says what it did and offers Undo', async () => {
  const { f, calls, grid } = world({
    reply: (cmd, args, w) => reply({ decisions: [{ ...w.decisions[1], status: 'reject', edited: true }], sets: [set(7, { edited: 1 })],
      notes: [{ key: 'cull.note.single', args: { name: '9.jpg' } }], history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.reject_one', args: { name: '2.jpg', n: '1' } } }] } }),
  });
  const r = await E.runEdit({ type: 'setStatus', decisionIds: [2], status: 'reject' });
  assert.deepEqual(calls[0], ['cull_edit', { sessionId: 1, learnFromReviews: false, edit: { type: 'setStatus', decisionIds: [2], status: 'reject' } }]);
  assert.ok(r);
  const s = S.cullState();
  assert.equal(s.plan.decisions[1].status, 'reject');
  assert.equal(s.decisions.get(M.decisionKey('/a/2.jpg', 0)).edited, true);
  assert.equal(s.history.cursor, 1);
  assert.deepEqual(s.toast && [s.toast.text, s.toast.notes, s.toast.undo, s.toast.error], ['Reject 2.jpg', ['9.jpg was left alone, so it is now a single keeper.'], true, false]);
  assert.equal(s.live, 'Reject 2.jpg 9.jpg was left alone, so it is now a single keeper.');
  assert.deepEqual([...grid.selection], [2], 'a decision keeps the selection');
});

test('an edit that changes nothing leaves the plan, the history and the toast alone', async () => {
  const { calls } = world({ reply: () => reply({ history: hist() }) });
  const before = S.cullState().plan;
  assert.ok(await E.runEdit({ type: 'setStatus', decisionIds: [1], status: 'keep' }));
  assert.equal(calls.length, 1);
  assert.equal(S.cullState().plan, before);
  assert.equal(S.cullState().toast, null);
});

test('a refusal from the backend is shown, and the plan is left as it was', async () => {
  world({ reply: () => { throw 'nothing to split before that frame'; } });
  const before = S.cullState().plan;
  assert.equal(await E.runEdit({ type: 'split', set: 7, atDecisionId: 1 }), null);
  assert.equal(S.cullState().plan, before);
  assert.deepEqual(S.cullState().toast && [S.cullState().toast.text, S.cullState().toast.error], ['nothing to split before that frame', true]);
});

test('no edit runs while an Apply or Undo is in progress', async () => {
  const { calls } = world({ reply: () => reply() });
  S.setCull({ applying: { session: 1, kind: 'apply', stage: 'write', done: 0, total: 10, stageStartedAt: 0 } });
  assert.equal(await E.runEdit({ type: 'flip', decisionIds: [1] }), null);
  assert.equal(E.runKey('keep'), false);
  assert.equal(calls.length, 0);
  S.setCull({ applying: null });
});

test('moving frames out of a set takes the selection and puts the cursor on the nearest frame left', async () => {
  const { f, grid } = world({
    reply: (cmd, args, w) => reply({ decisions: [{ ...w.decisions[2], group: null, edited: true }, { ...w.decisions[1], group: null, edited: true }],
      sets: [set(7, { edited: 2 })], history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.remove_other', args: { n: '2' } } }] } }),
  });
  grid.selection = new Set([2, 3]); grid.cursor = 3;
  await E.runEdit({ type: 'move', decisionIds: [2, 3], target: { type: 'single' } });
  // frames 1 and 4 are still in set 7; the cursor frame 3 left, so the nearest of the old order is 4 (2 left as well)
  assert.equal(grid.cursor, 4);
  assert.deepEqual([...grid.selection], [4], 'the selection is dropped, the cursor is kept');
});

test('a split takes the cursor with the frame into the new set', async () => {
  const { grid } = world({
    reply: (cmd, args, w) => reply({ decisions: [{ ...w.decisions[2], group: 12 }, { ...w.decisions[3], group: 12 }], sets: [set(12, { origin: 'split' }), set(7, { origin: 'split' })],
      history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.split', args: { set: '1', name: '3.jpg' } } }] } }),
  });
  grid.selection = new Set([3]); grid.cursor = 3;
  await E.runEdit({ type: 'split', set: 7, atDecisionId: 3 });
  assert.equal(grid.cursor, 3);
});

test('undo, redo and jump say what they did, drop the tray and call the matching commands', async () => {
  const { calls } = world({ reply: (cmd, args, w) => reply({ decisions: [{ ...w.decisions[1], status: 'keep' }], history: cmd === 'cull_edit_undo' ? hist(0, 1) : hist(1) }) });
  S.setCull({ history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.reject_one', args: { name: '2.jpg', n: '1' } } }] }, tray: [4, 5] });
  await E.undoEdit();
  assert.deepEqual(calls[0], ['cull_edit_undo', { sessionId: 1 }]);
  assert.equal(S.cullState().toast.text, 'Undid: Reject 2.jpg');
  assert.deepEqual(S.cullState().tray, []);
  assert.equal(S.cullState().toast.undo, false);
  // nothing to undo is not asked
  S.setCull({ history: hist(0), plan: { ...S.cullState().plan, history: hist(0) } });
  const n = calls.length;
  await E.undoEdit();
  assert.equal(calls.length, n);
  S.setCull({ history: hist(0, 2) });
  await E.redoEdit();
  assert.equal(calls.at(-1)[0], 'cull_edit_redo');
  assert.match(S.cullState().toast.text, /^Redid: Keep f0\.jpg$/);
  S.setCull({ history: hist(2, 2) });
  await E.jumpEdit(0);
  assert.deepEqual(calls.at(-1), ['cull_edit_jump', { sessionId: 1, cursor: 0 }]);
  assert.match(S.cullState().toast.text, /^Undid: /);
});

test('a drop where every photo already is keeps the tray and says so', async () => {
  const { calls } = world({ reply: () => reply() });
  S.pickUp([5, 6]);
  await E.dropTray({ type: 'set', set: 3 });
  assert.equal(calls.length, 0);
  assert.deepEqual(S.cullState().tray, [5, 6]);
  assert.equal(S.cullState().toast.text, 'Those photos are already there. Pick another set.');
});

test('a drop moves the tray as one edit and empties it', async () => {
  const { calls } = world({ reply: (cmd, args, w) => reply({ decisions: [{ ...w.decisions[9], group: 9, edited: true }], sets: [set(9, { edited: 1 })], history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.move_one', args: { name: '10.jpg', set: '2', n: '1' } } }] } }) });
  S.pickUp([10]);
  await E.dropTray({ type: 'set', set: 9 });
  assert.deepEqual(calls[0][1].edit, { type: 'move', decisionIds: [10], target: { type: 'set', set: 9 } });
  assert.deepEqual(S.cullState().tray, []);
  assert.equal(S.cullState().toast.text, 'Move 10.jpg to set 2');
});

test('keys run edits on the selection, else the cursor photo', async () => {
  const { calls, grid } = world({ reply: () => reply() });
  grid.selection = new Set([2, 3]); grid.cursor = 3;
  assert.equal(E.runKey('keep'), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.at(-1)[1].edit, { type: 'setStatus', decisionIds: [2, 3], status: 'keep' });
  grid.selection = new Set(); grid.cursor = 4;
  E.runKey('flip');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.at(-1)[1].edit, { type: 'flip', decisionIds: [4] });
  E.runKey('best');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.at(-1)[1].edit, { type: 'makeBest', decisionId: 4 });
  // Remove from set only for set frames; a single has nothing to leave
  grid.cursor = 10; grid.order = [10, 11];
  const n = calls.length;
  assert.equal(E.runKey('remove'), false);
  assert.equal(calls.length, n);
  // New set needs two photos; Split is not offered on a set's first frame
  grid.selection = new Set([10]); assert.equal(E.runKey('newSet'), false);
  grid.cursor = 1; grid.selection = new Set([1]);
  assert.equal(E.runKey('split'), false);
});

test('Ctrl+X picks up the targets, Esc puts them back; the tray is not an edit', () => {
  const { calls, grid } = world({ reply: () => reply() });
  grid.selection = new Set([5, 6]); grid.cursor = 5; grid.order = [5, 6];
  assert.equal(E.runKey('pickUp'), true);
  assert.deepEqual(S.cullState().tray, [5, 6]);
  assert.equal(S.cullState().live, '2 photos in hand');
  assert.equal(E.runKey('putBack'), true);
  assert.deepEqual(S.cullState().tray, []);
  assert.equal(calls.length, 0);
});

test('merging asks first: U opens the dialog with the next set, and says when there is none', () => {
  const { grid } = world({ reply: () => reply() });
  grid.cursor = 1;   // set 7 is number 1; its next set by number is 3
  assert.equal(E.runKey('mergeNext'), true);
  assert.deepEqual(S.cullState().dialog, { kind: 'merge', a: 7, b: 3 });
  S.openDialog(null);
  assert.equal(E.runKey('mergePrev'), true);
  assert.equal(S.cullState().dialog, null);
  assert.equal(S.cullState().live, 'No set to merge with');
});

test('Confirm marks the set reviewed and goes to the next one to review, wrapping', async () => {
  const { f, grid } = world({
    reply: (cmd, args, w) => reply({ sets: [set(7, { reviewed: true })], history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.reviewed', args: { set: '1' } } }] } }),
  });
  grid.cursor = 1; S.openSet(7);
  await E.confirmNext();
  assert.equal(S.cullState().sets.get(7).reviewed, true);
  // set 9 was already reviewed, so the next set to review is 3
  assert.equal(S.cullState().open, 3);
  assert.equal(grid.cursor, 5, 'the cursor is on its best frame');
  assert.equal(S.cullState().toast.text, 'Reviewed. Next set');
  assert.match(S.cullState().live, /^Reviewed\. Next set\. 2 of 3 sets reviewed$/);
});

test('Confirm with every set reviewed says so', async () => {
  const { grid } = world({ reply: () => reply({ sets: [set(7, { reviewed: true }), set(3, { reviewed: true })], history: hist(1) }) });
  S.applyEdit(reply({ sets: [set(3, { reviewed: true })], history: hist(1) }));
  grid.cursor = 1; S.openSet(7);
  await E.confirmNext();
  assert.equal(S.cullState().toast.text, 'Every set is reviewed.');
});

test('the store: the open set moves to the nearest remaining one when it vanishes', () => {
  world({ reply: () => reply() });
  S.openSet(9);
  // set 9 merges into set 7
  S.applyEdit(reply({ decisions: S.cullState().plan.decisions.filter((x) => x.group === 9).map((x) => ({ ...x, group: 7 })), removedSets: [9], history: hist(1) }));
  assert.equal(S.cullState().open, 3, 'by index in the numbered order: [7, 9, 3] without 9 puts index 1 on 3');
  assert.deepEqual([...S.cullState().numbers], [[7, 1], [3, 2]]);
  S.showPlan(null);
  assert.deepEqual([S.cullState().open, S.cullState().sel.size, S.cullState().tray.length], [null, 0, 0]);
});

test('Left and Right stop at the ends of the open set; Home and End go to its first and last frame', () => {
  const ids = [5, 6, 7];
  const k = (key, o = {}) => K.frameStep({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o }, ids, o.cursor ?? 6);
  assert.equal(k('ArrowLeft'), null, 'in the middle the grid moves');
  assert.equal(k('ArrowRight'), null);
  assert.deepEqual(K.frameStep({ key: 'ArrowLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, ids, 5), { to: null });
  assert.deepEqual(K.frameStep({ key: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, ids, 7), { to: null });
  assert.equal(K.frameStep({ key: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, ids, 5), null);
  assert.deepEqual(k('Home'), { to: 5 });
  assert.deepEqual(k('End'), { to: 7 });
  assert.deepEqual(K.frameStep({ key: 'Home', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, ids, 5), { to: null });
  // Shift extends (the grid's), a chord is not ours, a cursor outside the set is not ours
  assert.equal(k('ArrowLeft', { shiftKey: true, cursor: 5 }), null);
  assert.equal(k('End', { ctrlKey: true }), null);
  assert.equal(K.frameStep({ key: 'Home', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, ids, 99), null);
  assert.equal(K.frameStep({ key: 'Home', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, ids, null), null);
});

test('arrangeProvisional: scenes by capture-time gap, untimed photos last, rows keyed by their first photo', () => {
  const at = { 1: 0, 2: 30, 3: 100, 4: 1000, 5: 1010, 6: null };
  const items = [1, 2, 3, 4, 5, 6].map((n) => ({ imgid: n, path: `/p/${n}.jpg`, filename: `${n}.jpg` }));
  const rows = M.arrangeProvisional(items, (i) => at[i.imgid]);
  assert.deepEqual(rows.map((r) => r.kind === 'scene' ? `${r.key}:${r.count}${r.untimed ? 'u' : ''}` : r.ids.join(',')), ['scene:1:3', '1,2,3', 'scene:4:2', '4,5', 'scene:6:1u', '6']);
  // out of order input: still capture time order, and a scene keeps its key when a photo is added after it
  const more = M.arrangeProvisional([...items, { imgid: 7, path: '/p/7', filename: '7' }], (i) => ({ ...at, 7: 1020 })[i.imgid]);
  assert.equal(more.find((r) => r.kind === 'scene' && r.key === 'scene:4').count, 3);
  assert.equal(M.arrangeProvisional([], () => 0).length, 0);
});

test('scrollFor holds a place when the anchor photo or scene header is gone after the plan arrives', () => {
  const geo = (rows) => M.groupedGeometry(rows, { cols: 3, cell: 100, column: 100, gap: 6, width: 400 });
  const scene = (k, ids) => [{ kind: 'scene', key: `scene:${k}`, n: 1, count: ids.length, span: null, untimed: false, h: 44 }, { kind: 'photos', key: `scene:${k}:photos`, ids, dim: false }];
  const prev = geo(M.chunkRows([...scene(1, [1, 2, 3]), ...scene(4, [4, 5, 6])], 3));
  // the plan: photo 4 is a folded reject, 5 and 6 are in a set under a header
  const next = geo(M.chunkRows([{ kind: 'header', key: 'set:1', id: 'set', level: 2, h: 44, set: 1, counts: {}, collapsed: false, collapsible: true, noKeeper: false, reviewed: false, edited: 0, tags: [], limits: null }, { kind: 'photos', key: 'a', ids: [5, 6], dim: false }], 3));
  // the anchor is scene 4's header at 20 px from the top: its first photo is gone, so photo 5 holds it
  const a = { key: 'b:scene:4', offset: 20 };
  const to = M.scrollFor(next, a, prev);
  const wasBelow = prev.rowTops[prev.rows.findIndex((r) => r.key === 'scene:4:photos:0')] - prev.rowTops[prev.rows.findIndex((r) => r.key === 'scene:4')];
  assert.equal(to, Math.max(0, next.rowTops[1] - (20 + wasBelow)));
});

// ---- the fill: which photos a cull-run-progress event ticks ----
const photos = [
  { imgid: 1, filename: 'IMG_0001.CR3', path: '/shoot/day1/IMG_0001.CR3' },
  { imgid: 2, filename: 'IMG_0001.CR3', path: '/shoot/day2/IMG_0001.CR3' },
  { imgid: 3, filename: 'IMG_0002.CR3', path: '/shoot/day1/IMG_0002.CR3' },
];
const measured = () => [...S.cullState().fill.measured].sort();

test('fill: an event with a path ticks that photo only, whatever its name', () => {
  S.startFill(photos);
  S.markMeasured('IMG_0001.CR3', '/shoot/day2/IMG_0001.CR3');
  assert.deepEqual(measured(), [2]);
  assert.equal(S.cullState().fill.last, 2);
  S.markMeasured('IMG_0001.CR3', '/shoot/day1/IMG_0001.CR3');
  assert.deepEqual(measured(), [1, 2]);
  S.markMeasured('IMG_0002.CR3', '/shoot/day1/IMG_0002.CR3');
  assert.deepEqual(measured(), [1, 2, 3]);
  S.endFill();
});

test('fill: the file name is the fallback: no path, or one the run does not know', () => {
  S.startFill(photos);
  S.markMeasured('IMG_0002.CR3');
  assert.deepEqual(measured(), [3]);
  S.markMeasured('IMG_0001.CR3', '/elsewhere/IMG_0001.CR3');
  assert.deepEqual(measured(), [1, 2, 3]);
  S.markMeasured('NOPE.CR3', '/x/NOPE.CR3');
  assert.deepEqual(measured(), [1, 2, 3]);
  S.endFill();
});

test('fill: negative control: matching by name alone ticks both same-named photos', () => {
  S.startFill(photos);
  S.markMeasured('IMG_0001.CR3');   // what the page did before events carried a path
  assert.deepEqual(measured(), [1, 2], 'the check above would fail on this behavior');
  S.endFill();
});

// ---- the Why list: factors worded on the page, from the planner's id, variant and arguments ----
const { factorText } = await import('../app/src/cullFactor.ts');
test('factors are worded from their id and arguments, with numbers formatted', () => {
  const dup = { id: 'duplicate', label: 'Near duplicate', detail: 'Very similar to ENGLISH', impact: 'reject', variant: '',
    args: { name: 'IMG_2.jpg', alikeKind: 'similarity', numAlike: '0.97', numOwn: '0.50', numNear: '0.62' } };
  assert.deepEqual(factorText(dup), { label: 'Near duplicate', detail: 'Very similar to IMG_2.jpg (similarity 0.97), which scores higher (0.62 against 0.50)' });
  const capped = { ...dup, variant: 'capped', args: { ...dup.args, alikeKind: 'colors', numAlike: '2', numCap: '2' } };
  assert.equal(factorText(capped).detail, 'Different enough, but the set keeps at most 2 and this frame scores lower (0.50) than IMG_2.jpg (0.62)');
  const soft = { id: 'crispness', label: 'Soft frame', detail: 'ENGLISH', impact: 'reject', variant: '', args: { numCrisp: '12', numLimit: '40' } };
  assert.equal(factorText(soft).detail, 'Crispness 12; frames below 40 are rejected at this setting');
});

test('a factor from a session stored before the arguments keeps the planner\'s text; an unknown one is shown as sent', () => {
  assert.deepEqual(factorText({ id: 'merit', label: 'Technical merit', detail: 'Score 0.5 from ...', impact: 'context' }), { label: 'Technical merit', detail: 'Score 0.5 from ...' });
  assert.deepEqual(factorText({ id: 'future', label: 'Something new', detail: 'its detail', impact: 'context', args: { a: '1' } }), { label: 'Something new', detail: 'its detail' });
});

const { errorText } = await import('../app/src/cullError.ts');
test('a refusal the backend names by key is worded here; any other error is shown as sent', () => {
  assert.equal(errorText('cull.error.alreadyApplied'), 'This cull is already applied. Undo it first.');
  assert.equal(errorText(new Error('cull.error.deleteApplied')), 'Error: cull.error.deleteApplied', 'only a bare key is a key');
  assert.equal(errorText('the engine said no'), 'the engine said no');
});

test('fill: an event of another run is ignored, and a burst of events is one notification', async () => {
  const many = Array.from({ length: 5000 }, (_, n) => ({ imgid: n + 1, filename: `p${n}.jpg`, path: `/f/p${n}.jpg` }));
  S.startFill(many, 0);
  S.setFillJob(5);
  S.markMeasured('p0.jpg', '/f/p0.jpg', 4);                 // a late event of a cancelled run
  assert.equal(S.cullState().fill.measured.size, 0, 'the other run did not tick it');
  const before = S.cullState();
  for (const p of many) S.markMeasured(p.filename, p.path, 5);
  assert.equal(S.cullState().fill.measured.size, 5000);
  assert.equal(S.cullState(), before, 'no notification per event: one Set.add each');
  await new Promise((r) => setTimeout(r, 60));
  assert.notEqual(S.cullState(), before, 'the page was told once the frame came');
  S.endFill();
});

test('an edit made while another is in flight waits its turn and is sent after it, not dropped', async () => {
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const { calls } = world({ reply: async (cmd, args) => {
    order.push(`start ${args.edit.decisionIds[0]}`);
    if (args.edit.decisionIds[0] === 1) await gate;      // the first is slow
    order.push(`end ${args.edit.decisionIds[0]}`);
    return reply({ history: hist() });
  } });
  const first = E.runEdit({ type: 'setStatus', decisionIds: [1], status: 'keep' });
  const second = E.runEdit({ type: 'setStatus', decisionIds: [2], status: 'keep' });   // asked while the first is in flight
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, ['start 1'], 'the second has not started: it reads the plan the first leaves');
  release();
  assert.ok(await first && await second, 'both ran');
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2']);
  assert.equal(calls.length, 2);
});

test('a library-failed note words a keyed error in the user\'s language', () => {
  const note = (error) => E.labelText({ key: 'cull.note.libraryFailed', args: { name: 'a.jpg', error } });
  assert.equal(note('cull.error.changedSince'), 'The library did not follow the change to a.jpg: It was changed after the cull, so it was left as it is.');
  assert.equal(note('the engine refused'), 'The library did not follow the change to a.jpg: the engine refused');
});

test('the frame guard lets a layout effect run a few times a frame, then defers the rest once', async () => {
  const { frameGuard } = await import('../app/src/loopGuard.ts');
  const frames = [];
  let later = 0;
  const g = frameGuard(3, () => later++, (cb) => frames.push(cb));
  const allowed = Array.from({ length: 60 }, () => g.allow());      // a runaway: 60 runs before the frame ends
  assert.deepEqual([allowed.filter(Boolean).length, allowed.slice(0, 3)], [3, [true, true, true]], 'at most 3 ran; the rest did not');
  assert.equal(frames.length, 1, 'one frame callback, not one per run');
  frames.shift()();
  assert.equal(later, 1, 'the skipped work is done once, a frame late');
  assert.equal(g.allow(), true, 'the next frame starts fresh');
  frames.shift()();
  assert.equal(later, 1, 'a frame that skipped nothing defers nothing');
});

test('mirrorSelection: a fresh empty selection is no change (outside By set the page sends one every render)', () => {
  S.mirrorSelection(new Set([1, 2]), 1);
  S.mirrorSelection(new Set(), null);
  const before = S.cullState();
  let notified = 0;
  const off = S.subscribeForTest ? S.subscribeForTest(() => notified++) : null;
  for (let i = 0; i < 50; i++) S.mirrorSelection(new Set(), null);
  assert.equal(S.cullState(), before, 'the state object must not be replaced by an equal empty selection');
  assert.equal(notified, 0);
  off?.();
  S.mirrorSelection(new Set([3]), 3);
  assert.notEqual(S.cullState(), before, 'a real change still notifies');
  S.mirrorSelection(new Set(), null);
});

test('the store: a review starts on To review, and going to a set in a folded section opens the section', () => {
  const { grid } = world({ reply: () => reply() });
  S.showPlan(fixture().plan);
  S.setCull({ view: 'set' });
  assert.ok(S.cullState().collapsed.has('sec:done') && S.cullState().collapsed.has('sec:singles'));
  assert.ok(!S.cullState().collapsed.has('sec:todo'));
  E.focusSet(7);
  assert.ok(S.cullState().collapsed.has('sec:done'), 'a set to review leaves Reviewed folded');
  E.focusSet(9);
  assert.ok(!S.cullState().collapsed.has('sec:done'), 'set 9 is reviewed: its section opens');
  assert.equal(S.cullState().open, 9);
  S.showPlan(null);
});

test('Undo takes the keywords back first, unless an edit was made since', async () => {
  const { calls } = world({ reply: (cmd, args, w) => reply({ decisions: [{ ...w.decisions[1], status: 'keep' }], history: hist(1, 2) }) });
  let undone = 0;
  const run = async () => { undone++; };
  S.setCull({ history: hist(1) });
  S.setKeywordUndo(run);
  assert.equal(S.keywordUndoNext(S.cullState()), true);
  await Promise.all([E.undoLast(), S.undoKeywords()]);
  assert.equal(undone, 1, 'a second press while it runs does nothing');
  assert.equal(S.cullState().keywordUndo, null);
  assert.equal(calls.length, 0, 'the review edit stays');

  S.setKeywordUndo(run);
  S.setCull({ history: hist(2) });
  await E.undoLast();
  assert.deepEqual([calls.at(-1)[0], undone], ['cull_edit_undo', 1], 'the later edit goes first');
  await E.undoLast();
  assert.equal(undone, 2, 'then the keywords');

  S.setKeywordUndo(run);
  S.clearToast();
  assert.ok(S.cullState().keywordUndo, 'it outlives the message');
  S.passKeywordUndo();
  assert.equal(S.keywordUndoNext(S.cullState()), false);
  assert.ok(S.cullState().keywordUndo, 'still in More');
  S.showPlan(null);
  assert.equal(S.cullState().keywordUndo, null, 'gone with the review');
});

test('carryOver: updates the active plan, reports kept/dropped counts, skips when closed or empty, and reports errors', async () => {
  const { f, calls } = world({
    reply: (cmd, args) => {
      if (cmd === 'cull_carry_edits') return { carried: 0, dropped: 0 };
      throw new Error(`unexpected ${cmd}`);
    },
  });
  await E.carryOver(10, 1);
  assert.equal(calls.length, 1, 'nothing carried or dropped does not reload the session');
  assert.equal(S.cullState().toast, null);

  const reloaded = { ...f.plan, session: session({ id: 1, editCount: 2 }), history: hist(1) };
  world({
    reply: (cmd, args) => {
      if (cmd === 'cull_carry_edits') return { carried: 2, dropped: 1 };
      if (cmd === 'cull_session') { assert.equal(args.sessionId, 1); return reloaded; }
      throw new Error(`unexpected ${cmd}`);
    },
  });
  await E.carryOver(10, 1);
  assert.equal(S.cullState().plan, reloaded);
  assert.equal(S.cullState().toast.undo, true);
  assert.equal(S.cullState().toast.notes.length, 1, 'dropped count is shown as a note');
  assert.equal(S.cullState().toast.error, false);

  // if the user switched away before cullSession resolves, carryOver does not overwrite the new plan
  const other = { ...f.plan, session: session({ id: 2 }) };
  let finishSession;
  world({
    reply: (cmd) => {
      if (cmd === 'cull_carry_edits') return { carried: 0, dropped: 2 };
      if (cmd === 'cull_session') return new Promise((r) => { finishSession = () => r(reloaded); });
      throw new Error(`unexpected ${cmd}`);
    },
  });
  const pending = E.carryOver(10, 1);
  await new Promise((r) => setTimeout(r, 0));
  S.showPlan(other);
  finishSession();
  await pending;
  assert.equal(S.cullState().plan.session.id, 2, 'stale carryOver reload must not replace the newer plan');
  assert.equal(S.cullState().toast.undo, false, 'nothing carried means no Undo');

  world({ reply: () => { throw 'carry failed'; } });
  await E.carryOver(10, 1);
  assert.deepEqual([S.cullState().toast.text, S.cullState().toast.error], ['carry failed', true]);
  S.showPlan(null);
});

test('applyEdit ignores a reply from another session, and loadUnfinished keeps only the latest reply', async () => {
  const { f } = world({ reply: () => reply() });
  const before = S.cullState().plan;
  S.applyEdit(reply({ decisions: [{ ...f.decisions[1], status: 'reject' }], session: session({ id: 99 }) }));
  assert.equal(S.cullState().plan, before, 'reply for session 99 must not touch session 1');

  let resolveFirst, resolveSecond;
  const p1 = S.loadUnfinished(() => new Promise((r) => { resolveFirst = r; }));
  const p2 = S.loadUnfinished(() => new Promise((r) => { resolveSecond = r; }));
  resolveSecond([{ id: 2, folder: '/b' }]);
  await p2;
  resolveFirst([{ id: 1, folder: '/a' }]);
  await p1;
  assert.deepEqual(S.cullState().unfinished, [{ id: 2, folder: '/b' }], 'stale unfinished reply is ignored');
  S.showPlan(null);
});

test('an edit or undo still waiting when another cull is shown is not sent to that one', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { f, calls } = world({ reply: async (cmd, args) => {
    if (args.edit?.decisionIds?.[0] === 1) await gate;
    return reply({ history: hist() });
  } });
  const first = E.runEdit({ type: 'setStatus', decisionIds: [1], status: 'keep' });
  const second = E.runEdit({ type: 'setStatus', decisionIds: [2], status: 'keep' });
  S.setCull({ history: { cursor: 1, entries: [{ seq: 1, at: 1, label: { key: 'cull.history.keep_one', args: { name: 'a.jpg', n: '1' } } }] } });
  const undo = E.undoEdit();
  await new Promise((r) => setTimeout(r, 10));
  S.showPlan({ ...f.plan, session: session({ id: 2 }) });
  release();
  await Promise.all([first, second, undo]);
  assert.equal(calls.length, 1, 'only the edit already on its way');
  S.showPlan(null);
});

test('a re-run carries what was changed while it ran, and says nothing when there was nothing', async () => {
  const order = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const { f } = world({ reply: async (cmd) => {
    order.push(cmd);
    if (cmd === 'cull_edit') { await gate; order.push('edit saved'); return reply({ history: hist() }); }
    if (cmd === 'cull_carry_edits') return { carried: 0, dropped: 0 };
    throw new Error(`unexpected ${cmd}`);
  } });
  // an edit of the earlier cull is still being saved when the new one is there
  const edit = E.runEdit({ type: 'setStatus', decisionIds: [1], status: 'keep' });
  await new Promise((r) => setTimeout(r, 0));
  const carried = E.carryOver(f.plan.session.id, 7);
  release();
  await Promise.all([edit, carried]);
  assert.deepEqual(order, ['cull_edit', 'edit saved', 'cull_carry_edits']);

  // the earlier cull was discarded meanwhile
  world({ reply: () => { throw 'no such cull session'; } });
  S.setCull({ toast: null });
  await E.carryOver(1, 7);
  assert.equal(S.cullState().toast, null);
  S.showPlan(null);
});
