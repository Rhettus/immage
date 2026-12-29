// SPDX-License-Identifier: GPL-3.0-or-later
// cullModel.ts: the scope, options, chips, grid order and status of Auto Cull.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeKey, runView, addMark, badgeOf, chipCounts, chipsFor, decisionKey, inChip, parseDefaults, planIsOf, samePlace, restorable, statusOf, toSettings,
  runSettings, DEFAULT_SETTINGS, GENRE_DEFAULTS, SHOOT_TYPES, genreOf, genreVisibility, canReset, optionsChanged, showRowsFor, changesToLose, nextChip, canApply, reviewOrder, scopeFor, withEdit, byKey, BLUR_NAMES, SIMILARITY_NAMES, SIMILARITY_DISPLAY_NAMES, flipStep, STEP_DEFAULT, STEP_COUNT, stepIndex, stepValue,
  exifSeconds, spanOf, spanIsRange, scopeSource, TIERS, DEFAULT_TIER, effectiveTier, clipExtra, clipHintKey, groupingNote, applyStart, applyNext, applyView,
  parseView, hasSets, viewFor, setsOf, sectionSummary, arrange, chunkRows, groupedRows, groupedGeometry, displayedIds, defaultCollapsed, toggleCollapsed,
  setAll, arrowTarget, nextSet, spotOf, reasonOf, lightboxScopes, lightboxOrder, headerDetail, anchorAt, scrollFor, BAND_HEIGHT,
  arrangeCompact, compactRows, dockedRows, dockInsets, SECTIONS_FOLDED, toggleSection } from '../app/src/cullModel.ts';
import { canOpenCull, daysAgo, orderUnfinished, ringOf, shownUnfinished, unfinishedRings, unfinishedState } from '../app/src/cullModel.ts';
import { barStage, firstToReview, applyBreakdown, reviewProgress, reviewStops, stopAfterSet, blurStopOf, BLUR } from '../app/src/cullModel.ts';

const d = (id, path, o = {}) => ({ id, sessionId: 1, path, version: 0, backing: [], proposed: 'keep', finalStatus: null, status: 'keep',
  reason: 'unique', group: null, bestPath: null, best: false, highlight: false, merit: 1, factors: [], softSpot: null,
  reading: {}, fileSize: 1, fileModifiedMs: 1, applied: false, ...o });
const img = (imgid, path, o = {}) => ({ imgid, path, filename: path, ...o });
// the plan after an edit whose reply carries these changed decisions (the backend sends the old best too)
const withDecision = (plan, ...changed) => withEdit({ sets: [], history: { entries: [], cursor: 0 }, ...plan },
  { decisions: changed, sets: [], removedSets: [], history: { entries: [], cursor: 0 } });

test('scope is two or more selected, else every local photo; stacked JPEGs go as backing', () => {
  const a = img(1, 'a.raf', { version: 2 }), b = img(2, 'b.raf'), r = img(3, 'r.jpg', { remote: {} });
  const partners = new Map([[1, [img(9, 'a.jpg', { version: 1 })]]]);
  let s = scopeFor([a, b, r], new Set(), partners);
  assert.equal(s.selected, false);
  assert.deepEqual(s.items, [{ path: 'a.raf', version: 2, backing: [{ path: 'a.jpg', version: 1 }] }, { path: 'b.raf', version: 0 }]);
  s = scopeFor([a, b, r], new Set([2, 3]), partners);   // one local photo selected: only the grid's cursor
  assert.deepEqual([s.selected, s.items.map((i) => i.path)], [false, ['a.raf', 'b.raf']]);
  s = scopeFor([a, b, r], new Set([1, 2, 3]), partners);
  assert.deepEqual([s.selected, s.items.map((i) => i.path)], [true, ['a.raf', 'b.raf']]);
});

test('compact sets pack into cards and place one continuous drawer after its card row', () => {
  const photos = ['a', 'b', 'c', 'd', 'e'].map((p, n) => img(n + 1, p));
  const ds = [d(1, 'a', { group: 1, best: true, merit: 1, captured: 10 }), d(2, 'b', { group: 1, merit: 5, captured: 0 }),
    d(3, 'c', { group: 1, status: 'reject', proposed: 'reject', reason: 'duplicateOf', merit: 3 }),
    d(4, 'd', { group: 2, best: true }), d(5, 'e', { group: 2, best: true })];
  const decisionMap = byKey({ session: {}, decisions: ds });
  const blocks = arrangeCompact(photos, decisionMap, 'all', new Set(), (i) => i.imgid, { open: 1, sets: new Map() });
  const cards = blocks.find((r) => r.kind === 'cards');
  assert.deepEqual(cards.cards.map((c) => [c.header.set, c.image, c.header.collapsed]), [[1, 1, false], [2, 4, true]]);
  assert.deepEqual(compactRows(blocks, 1).filter((r) => r.kind === 'photos' && r.key.includes(':drawer:')).map((r) => r.ids), [[1], [2], [3]]);
  assert.deepEqual(compactRows(blocks, 2).filter((r) => r.kind === 'cards').map((r) => r.cards.length), [2]);
  const rows = compactRows(blocks, 2);
  assert.deepEqual(arrowTarget(rows, { row: rows.findIndex((r) => r.kind === 'cards'), col: 0 }, 'ArrowRight'),
    { row: rows.findIndex((r) => r.kind === 'cards'), col: 1 });
  assert.deepEqual(new Set(displayedIds(rows)), new Set([1, 2, 3, 4]));
  assert.deepEqual(new Set(displayedIds(blocks)), new Set([1, 2, 3, 4]));
  const geo = groupedGeometry(rows, { cols: 2, cell: 100, column: 100, gap: 6, width: 230, compact: true });
  assert.deepEqual(geo.ids, [1, 2, 3]);
  assert.equal(geo.columnWidth, 112);
  assert.deepEqual([...geo.x], [0, 118, 0]);
  assert.ok(geo.bands.includes(rows.findIndex((r) => r.kind === 'cards')));
  assert.equal(rows[spotOf(rows, 1).row].kind, 'photos');

  const review = { open: 1, sets: new Map() };
  const byTime = arrangeCompact(photos, decisionMap, 'all', new Set(), undefined, review, 'time');
  assert.deepEqual(byTime.find((r) => r.kind === 'cards').cards[0].ids, [2, 3, 1]);
  const rejectsHidden = new Set(['drawer-rej:1']);
  const withoutRejects = arrangeCompact(photos, decisionMap, 'all', rejectsHidden, undefined, review);
  const hiddenCard = withoutRejects.find((r) => r.kind === 'cards').cards[0];
  assert.equal(hiddenCard.header.rejects.open, false);
  assert.deepEqual(hiddenCard.ids, [1, 2]);
  const rejectsOnly = arrangeCompact(photos, decisionMap, 'rejected', rejectsHidden, undefined, review);
  const rejectCard = rejectsOnly.find((r) => r.kind === 'cards').cards[0];
  assert.equal(rejectCard.header.rejects, undefined);
  assert.deepEqual(rejectCard.ids, [3]);
});

test('a RAW and its JPEG are one photo, stacked or not', () => {
  const raw = img(1, '/a/DSC1.ARW', { version: 2 }), jpg = img(2, '/a/dsc1.jpg', { version: 1 });
  const other = img(3, '/a/DSC2.ARW'), solo = img(4, '/a/x.jpg'), lone = img(5, '/a/y.arw');
  const all = [raw, jpg, other, solo, lone];
  const pairs = new Map([[1, [jpg]]]);
  // stacking off or expanded: both cells are listed, one photo comes out
  let s = scopeFor(all, new Set(), new Map(), pairs, all);
  assert.deepEqual(s.items.map((i) => i.path), ['/a/DSC1.ARW', '/a/DSC2.ARW', '/a/x.jpg', '/a/y.arw']);
  assert.deepEqual(s.items[0].backing, [{ path: '/a/dsc1.jpg', version: 1 }]);
  assert.equal(s.pairs, 1);
  // collapsed (the JPEG is not listed, the partner map has it) gives the same
  s = scopeFor([raw, other, solo, lone], new Set(), pairs, pairs, all);
  assert.deepEqual([s.items.length, s.pairs, s.items[0].backing.length], [4, 1, 1]);
  // both cells of one pair selected is one photo: only the cursor
  s = scopeFor(all, new Set([1, 2]), new Map(), pairs, all);
  assert.deepEqual([s.selected, s.items.length], [false, 4]);
  // the pair and one more: two photos
  s = scopeFor(all, new Set([1, 2, 4]), new Map(), pairs, all);
  assert.deepEqual([s.selected, s.items.map((i) => i.path)], [true, ['/a/DSC1.ARW', '/a/x.jpg']]);
  // only the JPEG selected with another photo: it stands for its RAW
  s = scopeFor(all, new Set([2, 3]), new Map(), pairs, all);
  assert.deepEqual(s.items.map((i) => i.path), ['/a/DSC1.ARW', '/a/DSC2.ARW']);
  // the JPEG alone is listed (filter hid the RAW): the RAW is still the photo
  s = scopeFor([jpg, solo], new Set(), new Map(), pairs, all);
  assert.deepEqual(s.items.map((i) => i.path), ['/a/DSC1.ARW', '/a/x.jpg']);
  // an ambiguous name (two RAWs, nothing paired) and no pairs at all: separate photos
  s = scopeFor(all, new Set(), new Map(), new Map(), all);
  assert.deepEqual([s.items.length, s.pairs], [5, 0]);
  // a remote companion never goes as backing
  s = scopeFor([raw], new Set(), new Map(), new Map([[1, [img(9, 'r.jpg', { remote: {} })]]]), [raw]);
  assert.deepEqual([s.items[0].backing, s.pairs], [undefined, 0]);
});

test('the Show list: counts, subsets and badges', () => {
  const ds = [d(1, 'a', { best: true, group: 1, highlight: true, reason: 'bestInGroup' }),
    d(2, 'b', { status: 'reject', proposed: 'reject', reason: 'duplicateOf', group: 1 }),
    d(3, 'c', { status: 'reject', proposed: 'reject', reason: 'blurry' }),
    d(4, 'e', { status: 'reject', proposed: 'keep', finalStatus: 'reject' }),
    d(5, 'f')];
  assert.deepEqual(chipCounts(ds), { all: 5, keep: 2, highlights: 1, rejected: 3, blurry: 1, closedEyes: 0, duplicateOf: 1, duplicates: 2 });
  const c = chipCounts(ds);
  assert.equal(c.keep + c.rejected, c.all);
  assert.ok(c.highlights <= c.keep && c.blurry + c.duplicateOf <= c.rejected);
  assert.ok(!inChip(d(6, 'x', { highlight: true, status: 'reject' }), 'highlights'));
  assert.ok(inChip(d(7, 'y', { status: 'keep', finalStatus: 'keep', proposed: 'reject' }), 'keep'), 'an override counts where it now is');
  assert.deepEqual(ds.map(badgeOf), ['best', 'reject', 'reject', 'reject', 'keep']);
});

test('arrow keys, Home and End move to the next row that has photos', () => {
  const shown = chipsFor({ rejectBlurry: true, groupLookAlikes: true });
  const counts = { all: 9, keep: 5, highlights: 0, rejected: 4, blurry: 0, duplicateOf: 4, duplicates: 6 };
  assert.equal(nextChip(shown, counts, 'all', 'ArrowDown'), 'keep');
  assert.equal(nextChip(shown, counts, 'keep', 'ArrowDown'), 'rejected', 'Highlights has none and is skipped');
  assert.equal(nextChip(shown, counts, 'rejected', 'ArrowRight'), 'duplicateOf', 'Blurry has none and is skipped');
  assert.equal(nextChip(shown, counts, 'rejected', 'ArrowUp'), 'keep');
  assert.equal(nextChip(shown, counts, 'all', 'ArrowUp'), 'all', 'stays at the start');
  assert.equal(nextChip(shown, counts, 'duplicates', 'ArrowDown'), 'duplicates', 'stays at the end');
  assert.equal(nextChip(shown, counts, 'keep', 'End'), 'duplicates');
  assert.equal(nextChip(shown, counts, 'keep', 'Home'), 'all');
  assert.equal(nextChip(shown, counts, 'keep', 'a'), 'keep');
  // a selected row that has since emptied still steps on
  assert.equal(nextChip(shown, counts, 'blurry', 'ArrowDown'), 'duplicateOf');
  assert.equal(nextChip(shown, counts, 'blurry', 'ArrowUp'), 'rejected');
});

test('Apply needs rejects to flag or a rating or color for the highlights', () => {
  assert.ok(canApply(3, 0, 0, false));
  assert.ok(!canApply(0, 0, 0, false), 'nothing to reject');
  assert.ok(canApply(0, 4, 0, false) && canApply(0, 0, 4, false));
  assert.ok(!canApply(3, 4, 4, true), 'already applied');
});

test('review order groups a set with its best first and filters by chip', () => {
  const photos = ['a', 'b', 'c', 'e', 'f'].map((p, n) => img(n + 1, p));
  const m = byKey({ session: {}, decisions: [d(1, 'a', { group: 1 }), d(2, 'b'), d(3, 'c', { group: 1, best: true }),
    d(4, 'e', { group: 2, best: true }), d(5, 'f', { group: 1, status: 'reject' })] });
  assert.deepEqual(reviewOrder(photos, m, 'all').map((i) => i.path), ['c', 'a', 'f', 'b', 'e']);
  assert.deepEqual(reviewOrder(photos, m, 'duplicates').map((i) => i.path), ['c', 'a', 'f', 'e']);
  assert.deepEqual(reviewOrder(photos, m, 'rejected').map((i) => i.path), ['f']);
  // a photo the cull never saw shows only under All
  assert.deepEqual(reviewOrder([...photos, img(9, 'new')], m, 'all').at(-1).path, 'new');
  assert.ok(!reviewOrder([img(9, 'new')], m, 'blurry').length);
  assert.equal(decisionKey('a', undefined), decisionKey('a', 0));
});

test('an edit keeps the counts in step with the decisions it changed', () => {
  const plan = { session: { keepCount: 2, rejectCount: 0, highlightCount: 0 },
    decisions: [d(1, 'a', { group: 1, best: true }), d(2, 'b', { group: 1 })] };
  const next = withDecision(plan, d(2, 'b', { group: 1, best: true, finalStatus: 'keep' }), d(1, 'a', { group: 1, best: false }));
  assert.deepEqual(next.decisions.map((x) => x.best), [false, true]);
  const rej = withDecision(next, d(1, 'a', { group: 1, status: 'reject', finalStatus: 'reject' }));
  assert.deepEqual([rej.session.keepCount, rej.session.rejectCount], [1, 1]);
});

test('stored defaults keep only valid values', () => {
  assert.deepEqual(parseDefaults(null), DEFAULT_SETTINGS);
  assert.deepEqual(parseDefaults('nope'), DEFAULT_SETTINGS);
  const p = parseDefaults(JSON.stringify({ shootType: 'wildlife', duplicateRatio: 'x', highlightPercent: 250, blurStep: 6,
    highlightRating: 4, highlightLabel: 3, useFaces: false }));
  assert.deepEqual([p.shootType, p.duplicateRatio, p.highlightPercent, p.blurStep, p.highlightRating, p.highlightLabel],
    ['wildlife', 'moderate', 15, 6, 4, 0]);
  assert.ok(!('useFaces' in p), 'no faces option exists');
  // a stored cull that looked for nothing is the full cull
  const none = parseDefaults(JSON.stringify({ rejectBlurry: false, groupLookAlikes: false }));
  assert.deepEqual([none.rejectBlurry, none.groupLookAlikes], [true, true]);
  assert.deepEqual(parseDefaults(JSON.stringify({ rejectBlurry: false })).groupLookAlikes, true);
});

test('one run always rejects blurry photos and groups look-alikes', () => {
  const v = parseDefaults(null);
  const s = runSettings({ ...v, rejectBlurry: false, groupLookAlikes: false });
  assert.deepEqual([s.rejectBlurry, s.groupLookAlikes, s.duplicateRatio], [true, true, 'moderate']);
  // the planner gets exactly its own settings, with no faces fields
  assert.deepEqual(Object.keys(s).sort(), ['blurStep', 'duplicateRatio', 'eyesDown', 'groupLookAlikes', 'highlightPercent', 'lookAlikeStep',
    'rejectBlurry', 'rejectClosedEyes', 'shootType', 'similarityMode', 'subjectFocus']);
});

test('Quick cull uses whole-photo blur, Accurate grouping, and no eye check', () => {
  const saved = { ...GENRE_DEFAULTS.portrait, blurStep: 6, lookAlikeStep: 2, rejectClosedEyes: true, eyesDown: true,
    subjectFocus: 'all', similarityMode: 'clip' };
  const quick = runSettings({ ...saved, shootType: 'quick' }, true);
  assert.deepEqual([quick.rejectBlurry, quick.groupLookAlikes, quick.subjectFocus, quick.similarityMode,
    quick.rejectClosedEyes, quick.eyesDown], [true, true, 'off', 'layout', false, false]);
  assert.equal(parseDefaults(JSON.stringify(GENRE_DEFAULTS.quick)).shootType, 'quick');
  assert.deepEqual([quick.blurStep, quick.lookAlikeStep, quick.duplicateRatio], [6, 2, 'moderate']);
  assert.deepEqual([saved.subjectFocus, saved.similarityMode, saved.rejectClosedEyes, saved.eyesDown], ['all', 'clip', true, true]);
});

test('the subject check is remembered, and anything else it could be is the default', () => {
  assert.equal(parseDefaults(null).subjectFocus, 'rescue');
  for (const k of ['off', 'rescue', 'all']) assert.equal(parseDefaults(JSON.stringify({ subjectFocus: k })).subjectFocus, k);
  assert.equal(parseDefaults(JSON.stringify({ subjectFocus: 'everything' })).subjectFocus, 'rescue');
  assert.equal(toSettings(parseDefaults(JSON.stringify({ subjectFocus: 'all' }))).subjectFocus, 'all');
});

test('the chips a plan shows are fixed by what it looked for', () => {
  const all = ['all', 'keep', 'highlights', 'rejected', 'blurry', 'duplicateOf', 'duplicates'];
  assert.deepEqual(chipsFor({ rejectBlurry: true, groupLookAlikes: true }), all);
  assert.deepEqual(chipsFor({ rejectBlurry: false, groupLookAlikes: true }), ['all', 'keep', 'highlights', 'rejected', 'duplicateOf', 'duplicates']);
  assert.deepEqual(chipsFor({ rejectBlurry: true, groupLookAlikes: false }), ['all', 'keep', 'highlights', 'rejected', 'blurry']);
  // settings from a session made before the options existed show everything
  assert.deepEqual(chipsFor({}), all);
});

test('the card status slot: empty idle, then running, to review, applied', () => {
  const plan = (state, rejectCount) => ({ session: { state, rejectCount }, decisions: [] });
  assert.deepEqual(statusOf(false, null), { kind: 'none' });
  assert.deepEqual(statusOf(true, plan('planned', 3)), { kind: 'running' });
  assert.deepEqual(statusOf(false, plan('planned', 3)), { kind: 'review', n: 3 });
  assert.deepEqual(statusOf(false, plan('undone', 2)), { kind: 'review', n: 2 });
  assert.deepEqual(statusOf(false, plan('applied', 3)), { kind: 'applied' });
});

test('two folders with one name are two scopes; a selection is its photos, in any order', () => {
  const it = (...p) => p.map((path) => ({ path, version: 0 }));
  assert.notEqual(scopeKey('/a/trip', false, []), scopeKey('/b/trip', false, []));
  assert.equal(scopeKey('/a/trip/', false, []), scopeKey('/a/trip', false, []));
  assert.equal(scopeKey('/a/trip', true, it('/x', '/y')), scopeKey(null, true, it('/y', '/x')), 'a selection ignores the folder and the order');
  assert.notEqual(scopeKey(null, true, it('/x', '/y')), scopeKey(null, true, it('/x', '/z')));
  // restoring: by key first, and a session from before the key by its name
  const s = (id, scopeLabel, scopeKey = '') => ({ id, scopeLabel, scopeKey });
  assert.equal(restorable([s(7, 'trip', 'folder:/b/trip'), s(6, 'trip', 'folder:/a/trip')], '/a/trip').id, 6, 'not the other folder called trip');
  assert.equal(restorable([s(7, 'trip', 'folder:/b/trip')], '/a/trip'), null);
  assert.equal(restorable([s(3, 'trip')], '/a/trip').id, 3, 'a session from before the key');
});

test('a reopened folder gets back its newest cull, and only a plan of its own photos', () => {
  const s = (id, scopeLabel) => ({ id, scopeLabel });
  assert.equal(restorable([s(5, 'Selection'), s(4, 'trip'), s(2, 'trip')], '/home/me/trip').id, 4);
  assert.equal(restorable([s(5, 'Selection')], '/home/me/trip'), null);
  assert.equal(restorable([s(1, 'trip')], 'C:\\photos\\trip\\').id, 1);
  const plan = (...paths) => ({ session: {}, decisions: paths.map((p, n) => d(n + 1, p)) });
  assert.ok(planIsOf(plan('/home/me/trip/a.jpg', '/home/me/trip/b.jpg'), '/home/me/trip'));
  assert.ok(!planIsOf(plan('/other/trip/a.jpg'), '/home/me/trip'));
  assert.ok(!planIsOf(plan('/home/me/trip/a.jpg', '/home/me/trip2/b.jpg'), '/home/me/trip'));
  assert.ok(!planIsOf(plan(), '/home/me/trip'));
});

test('blur and look-alikes are 7 named steps whose default is the fourth', () => {
  assert.equal(STEP_COUNT, 7);
  assert.equal(BLUR_NAMES.length, 7);
  assert.equal(SIMILARITY_NAMES.length, 7);
  assert.equal(STEP_DEFAULT, 3);
  // stored steps are 1 to 7, the slider's index 0 to 6
  assert.equal(DEFAULT_SETTINGS.blurStep, STEP_DEFAULT + 1);
  assert.equal(DEFAULT_SETTINGS.lookAlikeStep, STEP_DEFAULT + 1);
  for (let i = 0; i < 7; i++) assert.equal(stepIndex(stepValue(i)), i);
  assert.equal(stepIndex(0), 0);
  assert.equal(stepIndex(99), 6);
});

test('the look-alike slider runs from loosely alike (left) to nearly identical (right)', () => {
  assert.equal(SIMILARITY_DISPLAY_NAMES[0], 'looselyAlike');
  assert.equal(SIMILARITY_DISPLAY_NAMES[6], 'nearlyIdentical');
  assert.equal(SIMILARITY_DISPLAY_NAMES[STEP_DEFAULT], 'similar');
  assert.equal(flipStep(STEP_DEFAULT), STEP_DEFAULT);
  for (let i = 0; i < 7; i++) {
    assert.equal(flipStep(flipStep(i)), i);
    assert.equal(SIMILARITY_DISPLAY_NAMES[flipStep(i)], SIMILARITY_NAMES[i]);
  }
  // the stored step of a displayed position: the right end is step 1, the strictest
  const shown = Array.from({ length: 7 }, (_, d) => stepValue(flipStep(d)));
  assert.deepEqual(shown, [7, 6, 5, 4, 3, 2, 1]);
});

test('a stored step out of range falls back to the default, and unknown keys are not read', () => {
  for (const bad of [0, 8, 2.5e9, -3, 'x', null]) {
    assert.equal(parseDefaults(JSON.stringify({ blurStep: bad })).blurStep, DEFAULT_SETTINGS.blurStep, String(bad));
    assert.equal(parseDefaults(JSON.stringify({ lookAlikeStep: bad })).lookAlikeStep, DEFAULT_SETTINGS.lookAlikeStep, String(bad));
  }
  assert.equal(parseDefaults(JSON.stringify({ blurStep: 2.4 })).blurStep, 2);
  // a stored object with other keys (an earlier build's, on another scale) is never reinterpreted
  const old = parseDefaults(JSON.stringify({ blur: 400, alike: 4 }));
  assert.deepEqual([old.blurStep, old.lookAlikeStep], [4, 4]);
});

test('a folder scope ignores the selection and lists every local photo', () => {
  const shown = [img(1, '/a/1.jpg'), img(2, '/a/2.jpg'), img(3, '/a/3.jpg', { remote: true })];
  const r = scopeFor(shown, new Set(), new Map());
  assert.equal(r.selected, false);
  assert.deepEqual(r.items.map((i) => i.path), ['/a/1.jpg', '/a/2.jpg']);
});

test('runView: starting, measuring with a time left, grouping', () => {
  const p = { job: 1, done: 0, total: 250, grouping: false, startedAt: 1000, stopping: false };
  assert.deepEqual(runView(p, 1500), { phase: 'starting', done: 0, total: 250, fraction: 0, leftSec: null });
  const m = runView({ ...p, done: 100 }, 51000);   // 100 photos in 50 s: 75 s for the other 150
  assert.deepEqual([m.phase, m.fraction, m.leftSec], ['measuring', 0.4, 75]);
  assert.equal(runView({ ...p, done: 2 }, 51000).leftSec, null);      // too few to guess
  assert.equal(runView({ ...p, done: 250 }, 51000).leftSec, null);
  const g = runView({ ...p, done: 250, grouping: true }, 60000);
  assert.deepEqual([g.phase, g.fraction, g.leftSec], ['grouping', 1, null]);
  assert.equal(runView({ ...p, total: 0 }, 2000).fraction, 0);         // an empty scope never divides by zero
  assert.equal(runView({ ...p, done: 999 }, 2000).done, 250);          // a count past the total is clamped
});

test('runView: the time left follows the recent pace, not the average of a run that began with cached photos', () => {
  const p = { job: 1, done: 0, total: 340, grouping: false, startedAt: 0, stopping: false };
  // 54 photos come from the cache in the first 2 s, then one every 3.5 s
  let marks = [[0, 0]];
  for (let i = 1; i <= 54; i++) marks = addMark(marks, i * 37, i);
  let done = 54;
  for (let t = 5500; t <= 125000; t += 3500) { done++; marks = addMark(marks, t, done); }
  const now = 125000;
  const v = runView({ ...p, done, marks }, now);
  const real = Math.round((340 - done) * 3.5);            // what is truly left
  assert.ok(Math.abs(v.leftSec - real) <= real * 0.1, `${v.leftSec} s against ${real} s`);
  // the whole-run average (what it said before) is far too low
  assert.ok(Math.round((now / 1000 / done) * (340 - done)) < real * 0.6);
  // a stall: nothing measured for the whole window says nothing, not the old pace
  assert.equal(runView({ ...p, done, marks }, now + 60000).leftSec, null);
  // too little of the window to tell
  assert.equal(runView({ ...p, done: 5, marks: [[0, 0], [1000, 5]] }, 3000).leftSec, null);
  // a repeated count keeps the first time it was seen, so the span is not shortened by a re-sent event
  assert.deepEqual(addMark([[0, 0], [1000, 5]], 2000, 5), [[0, 0], [1000, 5]]);
});

test('three tiers: the default, what a stored value or a missing model sends, and the time estimate', () => {
  assert.deepEqual([...TIERS], ['hash', 'layout', 'clip']);
  assert.equal(DEFAULT_TIER, 'layout');
  assert.equal(DEFAULT_SETTINGS.similarityMode, null);
  // an older stored value has no mode: the default tier; an unknown one too
  assert.equal(parseDefaults(JSON.stringify({ lookAlikeStep: 5 })).similarityMode, null);
  assert.equal(parseDefaults(JSON.stringify({ similarityMode: 'x' })).similarityMode, null);
  for (const m of TIERS) assert.equal(parseDefaults(JSON.stringify({ similarityMode: m })).similarityMode, m);
  // Very accurate needs the pack: without it the run is Accurate but fast, and the stored value is not rewritten
  assert.equal(effectiveTier(null, false), 'layout');
  assert.equal(effectiveTier(null, true), 'clip');
  assert.equal(effectiveTier('layout', true), 'layout');
  for (const defaults of Object.values(GENRE_DEFAULTS)) {
    assert.equal(runSettings(defaults, true).similarityMode, defaults.shootType === 'quick' ? 'layout' : 'clip');
    assert.equal(runSettings(defaults, false).similarityMode, 'layout');
    const remembered = parseDefaults(JSON.stringify({ ...defaults, similarityMode: 'layout' }), defaults);
    assert.equal(runSettings(remembered, true).similarityMode, 'layout');
  }
  assert.equal(effectiveTier('clip', false), 'layout');
  assert.equal(effectiveTier('clip', true), 'clip');
  assert.equal(effectiveTier('hash', false), 'hash');
  const v = parseDefaults(JSON.stringify({ similarityMode: 'clip' }));
  assert.equal(toSettings(v).similarityMode, 'layout');
  assert.equal(toSettings(v, true).similarityMode, 'clip');
  assert.equal(v.similarityMode, 'clip');
  // the step is the same ladder in every tier, so it picks the same strictness in each
  assert.equal(toSettings(v, true).lookAlikeStep, STEP_DEFAULT + 1);
  // the extra time of the AI model, never zero and rounded up
  assert.deepEqual(clipExtra(0), { unit: 's', n: 5 });
  assert.deepEqual(clipExtra(250), { unit: 's', n: 15 });
  assert.deepEqual(clipExtra(2000), { unit: 'min', n: 2 });
  assert.deepEqual(clipExtra(10000), { unit: 'min', n: 8 });
  // the hint: the worst case until the count is known, nothing to wait for when every photo has an embedding
  assert.equal(clipHintKey(null), 'cull.tier.clipHint');
  assert.equal(clipHintKey(0), 'cull.tier.clipHintNone');
  assert.equal(clipHintKey(12), 'cull.tier.clipHintSome');
});

test('the review says how a plan grouped, and a session saved before it was recorded reads its settings', () => {
  const session = (o) => ({ settings: { groupLookAlikes: true, similarityMode: 'layout' }, ...o });
  assert.equal(groupingNote(session({ settings: { groupLookAlikes: false } })), null);
  assert.deepEqual(groupingNote(session({ grouping: { requested: 'layout', used: 'layout', untimed: 3 } })),
    { used: 'layout', requested: 'layout', fellBack: false, untimed: 3 });
  assert.deepEqual(groupingNote(session({ grouping: { requested: 'clip', used: 'layout', untimed: 0 } })),
    { used: 'layout', requested: 'clip', fellBack: true, untimed: 0 });
  // the hash tier needs no time, so it never reports photos without one
  assert.equal(groupingNote(session({ grouping: { requested: 'hash', used: 'hash', untimed: 5 } })).untimed, 0);
  assert.deepEqual(groupingNote(session({ settings: { groupLookAlikes: true, similarityMode: 'hash' } })),
    { used: 'hash', requested: 'hash', fellBack: false, untimed: 0 });
  assert.equal(groupingNote({ settings: { groupLookAlikes: true } }).used, 'layout');
});

import { canReview, finishAfter, finishOf } from '../app/src/cullModel.ts';
import { notifyCullEnded, wantsAttention } from '../app/src/cullNotify.ts';

test('a finished run keeps its counts and has a review; a stop or failure has none', () => {
  const plan = { session: { keepCount: 125, rejectCount: 125, totalCount: 250 } };
  const d = finishOf('done', 'toast', plan, 1), s = finishOf('stopped', 'Auto Cull stopped', null, 2), f = finishOf('failed', 'Auto Cull failed: x', null, 3);
  assert.deepEqual([d.kept, d.rejected, canReview(d), canReview(s), canReview(f)], [125, 125, true, false, false]);
  assert.deepEqual([s.kept, f.rejected], [0, 0]);
});

test('a result stays until dismissed, reviewed or the next run; closing the review ends only a finished one', () => {
  const d = finishOf('done', '', { session: { keepCount: 1, rejectCount: 2 } }, 1), f = finishOf('failed', 'x', null, 2);
  for (const e of ['dismiss', 'review', 'start']) assert.equal(finishAfter(d, e), null);
  assert.equal(finishAfter(d, 'plan-closed'), null);
  assert.equal(finishAfter(f, 'plan-closed'), f);
  assert.equal(finishAfter(null, 'dismiss'), null);
});

test('attention is wanted only from a window that is not focused', () => {
  assert.deepEqual([wantsAttention(true), wantsAttention(false)], [false, true]);
});

const fakeApi = ({ focused = false, permitted = true, flash = true, send = true } = {}) => {
  const log = [];
  return { log, api: { isFocused: async () => focused,
    requestAttention: async () => { if (!flash) throw new Error('no'); log.push(['attention']); },
    permitted: async () => { if (permitted === 'throw') throw new Error('no'); return permitted; },
    send: async (t, b) => { if (!send) throw new Error('no daemon'); log.push(['send', t, b]); } } };
};

test('a focused window gets neither a flash nor a notification', async () => {
  const w = fakeApi({ focused: true });
  assert.equal(await notifyCullEnded(w.api, 'Auto Cull finished', 'x'), false);
  assert.deepEqual(w.log, []);
});

test('a background window is flashed and notified with the title and body given', async () => {
  for (const [t, b] of [['Auto Cull finished', '125 to keep, 125 to reject in birds_test'], ['Auto Cull stopped', 'Stopped in birds_test'], ['Auto Cull failed', 'Failed in birds_test']]) {
    const w = fakeApi();
    assert.equal(await notifyCullEnded(w.api, t, b), true);
    assert.deepEqual(w.log, [['attention'], ['send', t, b]]);
  }
});

test('the app icon path is passed to the notification; a failing lookup still notifies without it', async () => {
  let got;
  const w = fakeApi(); w.api.send = async (t, b, i) => { got = i; }; w.api.icon = async () => '/opt/immage/icon.png';
  assert.equal(await notifyCullEnded(w.api, 't', 'b'), true);
  assert.equal(got, '/opt/immage/icon.png');
  got = 'unset'; w.api.icon = async () => { throw new Error('no resource'); };
  assert.equal(await notifyCullEnded(w.api, 't', 'b'), true);
  assert.equal(got, undefined);
});

test('denied permission is silent; the flash still happens', async () => {
  const w = fakeApi({ permitted: false });
  assert.equal(await notifyCullEnded(w.api, 't', 'b'), true);
  assert.deepEqual(w.log, [['attention']]);
});

test('a plugin or window that throws never breaks the run', async () => {
  for (const o of [{ send: false }, { flash: false }, { permitted: 'throw' }, { flash: false, send: false }]) {
    const w = fakeApi(o);
    await assert.doesNotReject(notifyCullEnded(w.api, 't', 'b'));
  }
  assert.equal(await notifyCullEnded(fakeApi({ flash: false, send: false }).api, 't', 'b'), false);
  const bad = fakeApi(); bad.api.isFocused = async () => { throw new Error('no window'); };
  assert.equal(await notifyCullEnded(bad.api, 't', 'b'), false);
});

test('applyView: the stage, the count, a bar that restarts per stage, and a time left only once it is worth saying', () => {
  const t0 = 1000;
  let p = applyStart(7, 'apply', t0);
  // before the backend has spoken: the stage's name, no count, an empty bar, no division by zero
  let v = applyView(p, t0);
  assert.deepEqual([v.name, v.total, v.fraction, v.leftSec], ['cull.apply.stagePreparing', 0, 0, null]);
  p = applyNext(p, { session: 7, kind: 'apply', stage: 'prepare', done: 50, total: 242 }, t0 + 500);
  assert.equal(p.stageStartedAt, t0);                      // same stage: the clock is kept
  v = applyView(p, t0 + 5000);
  assert.deepEqual([v.count, v.done, v.total], ['cull.apply.preparing', 50, 242]);
  assert.equal(v.leftSec, Math.round((5 / 50) * 192));     // 5 s for 50 photos: 192 to go
  // writing starts: a new clock and a new bar; too early for a time
  p = applyNext(p, { session: 7, kind: 'apply', stage: 'write', done: 0, total: 242 }, t0 + 9000);
  assert.equal(p.stageStartedAt, t0 + 9000);
  v = applyView(p, t0 + 9100);
  assert.deepEqual([v.count, v.fraction, v.leftSec], ['cull.apply.applying', 0, null]);
  v = applyView({ ...p, done: 2 }, t0 + 12000);            // fewer than 3 photos: no guess
  assert.equal(v.leftSec, null);
  v = applyView({ ...p, done: 100 }, t0 + 9500);           // under 2 s: no guess
  assert.equal(v.leftSec, null);
  v = applyView({ ...p, done: 121 }, t0 + 19000);          // 10 s for 121 of 242: 10 s more
  assert.deepEqual([v.leftSec, Math.round(100 * v.fraction)], [10, 50]);
  assert.equal(applyView({ ...p, done: 242 }, t0 + 30000).leftSec, null);
  assert.equal(applyView({ ...p, done: 999 }, t0 + 30000).done, 242);   // clamped
  // undo has its own words
  const u = applyNext(applyStart(7, 'undo', t0), { session: 7, kind: 'undo', stage: 'write', done: 1, total: 5 }, t0);
  assert.equal(applyView(u, t0).count, 'cull.apply.undoing');
});

test('applyNext ignores events for another session or kind, and any after the run ended', () => {
  const p = applyStart(7, 'apply', 0);
  assert.equal(applyNext(p, { session: 8, kind: 'apply', stage: 'write', done: 1, total: 2 }, 5), p);
  assert.equal(applyNext(p, { session: 7, kind: 'undo', stage: 'write', done: 1, total: 2 }, 5), p);
  assert.equal(applyNext(null, { session: 7, kind: 'apply', stage: 'write', done: 1, total: 2 }, 5), null);
});

// ---- review by set -------------------------------------------------------------------------------

// photos 1..: set 1 = best 1, keeper 2, duplicate 3, blurry 4; set 2 = best 5, duplicate 6; singles 7 (kept, highlight), 8 (kept),
// 9 (blurry); set 3 = 10, 11 both rejected (no keeper); 12 never seen by the cull
const set = (id, path, o) => d(id, path, o);
const plan = [
  set(1, 'a', { group: 1, best: true, reason: 'bestInGroup' }), set(2, 'b', { group: 1, reason: 'keptInGroup' }),
  set(3, 'c', { group: 1, status: 'reject', proposed: 'reject', reason: 'duplicateOf' }),
  set(4, 'd', { group: 1, status: 'reject', proposed: 'reject', reason: 'blurry' }),
  set(5, 'e', { group: 2, best: true, reason: 'bestInGroup', highlight: true }),
  set(6, 'f', { group: 2, status: 'reject', proposed: 'reject', reason: 'duplicateOf' }),
  set(7, 'g', { highlight: true }), set(8, 'h'), set(9, 'i', { status: 'reject', proposed: 'reject', reason: 'blurry' }),
  set(10, 'j', { group: 3, status: 'reject', proposed: 'reject', reason: 'duplicateOf' }),
  set(11, 'k', { group: 3, status: 'reject', proposed: 'reject', reason: 'blurry' }),
];
const photos = [...plan.map((x) => img(x.id, x.path)), img(12, 'l')];
const dec = byKey({ session: {}, decisions: plan });
const kinds = (rows) => rows.map((r) => r.kind === 'photos' ? `p${r.ids.join(',')}${r.tile ? (r.tile.open ? '+hide' : '+tile') : ''}` : `${r.kind}:${r.key}`);

test('setsOf buckets by verdict then reason; set membership wins over blur', () => {
  const s = setsOf(photos, dec);
  assert.deepEqual(s.sets.map((x) => x.group), [1, 2, 3]);
  const one = s.sets[0];
  assert.deepEqual([one.best, one.kept, one.dups, one.blurry].map((l) => l.map((i) => i.imgid)), [[1], [2], [3], [4]]);
  assert.deepEqual([s.sets[0].hasKeeper, s.sets[2].hasKeeper], [true, false]);
  assert.deepEqual([s.singles, s.blurrySingles, s.added].map((l) => l.map((i) => i.imgid)), [[7, 8], [9], [12]]);
  // every photo is in exactly one place
  const n = s.sets.reduce((a, x) => a + x.best.length + x.kept.length + x.dups.length + x.blurry.length, 0) + 2 + 1 + 1;
  assert.equal(n, photos.length);
});

test('setsOf: the Show list narrows it, and sets go in folder order of their first frame', () => {
  const rev = [...photos].reverse();
  assert.deepEqual(setsOf(rev, dec).sets.map((x) => x.group), [3, 2, 1]);
  assert.deepEqual(setsOf(photos, dec, 'keep').sets.map((x) => [x.group, x.dups.length + x.blurry.length]), [[1, 0], [2, 0]]);
  assert.deepEqual(setsOf(photos, dec, 'highlights').sets.map((x) => x.group), [2]);
  assert.deepEqual(setsOf(photos, dec, 'blurry').sets.map((x) => [x.group, x.blurry.map((i) => i.imgid)]), [[1, [4]], [3, [11]]]);
  // a set with no keeper still knows it has none when the list hides nothing of its keepers
  assert.equal(setsOf(photos, dec, 'duplicateOf').sets.find((x) => x.group === 1).hasKeeper, true);
  assert.deepEqual(setsOf(photos, dec, 'rejected').added, []);   // a photo the cull never saw shows only under All
  assert.equal(chipCounts(plan).all, 11);
});

test('an override moves a photo: best -> keeper, keeper -> reject, single -> blurry singles', () => {
  const p = { session: { keepCount: 0, rejectCount: 0, highlightCount: 0 }, decisions: plan };
  // make 2 the best of set 1
  let next = withDecision(p, { ...plan[1], best: true, finalStatus: 'keep' }, { ...plan[0], best: false });
  let s = setsOf(photos, byKey(next));
  assert.deepEqual([s.sets[0].best.map((i) => i.imgid), s.sets[0].kept.map((i) => i.imgid)], [[2], [1]]);
  // reject keeper 1 (a user's reject is a duplicate row)
  next = withDecision(p, { ...plan[0], status: 'reject', finalStatus: 'reject', best: false });
  s = setsOf(photos, byKey(next));
  assert.deepEqual([s.sets[0].best.length, s.sets[0].dups.map((i) => i.imgid)], [0, [1, 3]]);
  // a single rejected lands in blurry singles
  next = withDecision(p, { ...plan[7], status: 'reject', finalStatus: 'reject' });
  s = setsOf(photos, byKey(next));
  assert.deepEqual([s.singles.map((i) => i.imgid), s.blurrySingles.map((i) => i.imgid)], [[7], [8, 9]]);
});

test('arrange: sections in order, rejects folded by default, no-keeper sets open', () => {
  const folded = defaultCollapsed(plan);
  assert.deepEqual([...folded].sort(), ['rej:1', 'rej:2', 'sec:blurry', 'sec:eyes']);
  const rows = arrange(photos, dec, 'all', folded);
  assert.deepEqual(kinds(rows), [
    'header:sec:sets', 'header:set:1', 'p1,2+tile',
    'header:set:2', 'p5+tile',
    'header:set:3', 'label:set:3:dups', 'p10', 'label:set:3:blurry', 'p11+hide',
    'header:sec:singles', 'label:sec:singles:highlights', 'p7', 'label:sec:singles:others', 'p8',
    'header:sec:blurry', 'p+tile', 'label:sec:added', 'p12']);
  assert.equal(rows.find((r) => r.key === 'set:3').noKeeper, true);
  assert.equal(rows.find((r) => r.key === 'set:1').noKeeper, false);
  const sets = rows[0];
  assert.deepEqual([sets.sets, sets.counts.photos], [3, 8]);
  assert.deepEqual(rows.find((r) => r.key === 'set:1').counts, { photos: 4, best: 1, kept: 1, rejected: 2, dups: 1, blurry: 1, eyes: 0, highlights: 0 });
  // open set 1's rejects: duplicates then blurry, both dimmed
  const open = arrange(photos, dec, 'all', toggleCollapsed(folded, 'rej:1'));
  assert.deepEqual(kinds(open).slice(0, 9), ['header:sec:sets', 'header:set:1', 'p1,2', 'label:set:1:dups', 'p3', 'label:set:1:blurry', 'p4+hide', 'header:set:2', 'p5+tile']);
  assert.equal(open.find((r) => r.key === 'set:1:dups-photos').dim, true);
  // fold a whole set: its header is all that is left
  const one = arrange(photos, dec, 'all', new Set([...folded, 'set:1']));
  assert.deepEqual(kinds(one).slice(0, 3), ['header:sec:sets', 'header:set:1', 'header:set:2']);
  assert.deepEqual(displayedIds(one), [5, 10, 11, 7, 8, 12]);
});

test('arrange follows the Show list; a reject row opens when asked for', () => {
  const folded = defaultCollapsed(plan);
  assert.deepEqual(kinds(arrange(photos, dec, 'keep', folded)), [
    'header:sec:sets', 'header:set:1', 'p1,2', 'header:set:2', 'p5', 'header:sec:singles', 'label:sec:singles:highlights', 'p7', 'label:sec:singles:others', 'p8']);
  assert.deepEqual(kinds(arrange(photos, dec, 'highlights', folded)), ['header:sec:sets', 'header:set:2', 'p5', 'header:sec:singles', 'label:sec:singles:highlights', 'p7']);
  // Reject > Duplicate of a better frame: sets show only duplicates, open; singles hidden
  assert.deepEqual(kinds(arrange(photos, dec, 'duplicateOf', folded)).filter((k) => !k.startsWith('header:sec:sets')), [
    'header:set:1', 'label:set:1:dups', 'p3', 'header:set:2', 'label:set:2:dups', 'p6',
    'header:set:3', 'label:set:3:dups', 'p10']);
  // Reject opens the blurry singles too; All does not
  assert.ok(kinds(arrange(photos, dec, 'rejected', folded)).includes('p9'));
  assert.ok(!kinds(arrange(photos, dec, 'all', folded)).includes('p9'));
  assert.ok(kinds(arrange(photos, dec, 'all', new Set())).includes('p9+hide'));
  // "In sets of look-alikes" is sets only
  assert.ok(arrange(photos, dec, 'duplicates', folded).every((r) => r.key !== 'sec:singles' && r.key !== 'sec:blurry'));
  // Sections that become empty disappear, and a chip with nothing shows nothing
  assert.deepEqual(arrange([], dec, 'all', folded), []);
});

test('a single keeper without a highlight has no sub-labels; a set with no photos left is gone', () => {
  const plain = byKey({ decisions: [set(1, 'a', {}), set(2, 'b', {})] });
  assert.deepEqual(kinds(arrange([img(1, 'a'), img(2, 'b')], plain, 'all', new Set())), ['header:sec:singles', 'p1,2']);
});

test('the sections add up to the plan', () => {
  const rows = arrange(photos, dec, 'all', new Set());
  assert.equal(displayedIds(rows).length, photos.length);
  assert.equal(new Set(displayedIds(rows)).size, photos.length);
  // RAW+JPEG: the list App gives has the pair once (the twin is dropped before), so a photo counts once
  assert.equal(displayedIds(rows).filter((id) => id === 1).length, 1);
});

test('chunkRows cuts runs into lines of the column count', () => {
  const rows = groupedRows(photos, dec, 'all', new Set(), 2);
  assert.deepEqual(kinds(rows).filter((k) => k.startsWith('p')), ['p1,2', 'p3', 'p4+hide', 'p5', 'p6+hide', 'p10', 'p11+hide', 'p7', 'p8', 'p9+hide', 'p12']);
  assert.equal(chunkRows(arrange(photos, dec, 'all', new Set()), 1).filter((r) => r.kind === 'photos').length, 16);   // 12 photos, plus a line of its own for each of the 4 open reject tiles at one column
  assert.equal(chunkRows([], 0).length, 0);
  // keys stay unique
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test('groupedGeometry: the row heights and gaps sum to the content height, cells sit in their columns', () => {
  const rows = groupedRows(photos, dec, 'all', defaultCollapsed(plan), 3);
  const g = groupedGeometry(rows, { cols: 3, cell: 200, column: 230, gap: 6, width: 800 });
  const sum = [...g.rowHeights].reduce((a, b) => a + b, 0) + 6 * (rows.length - 1);
  assert.equal(g.contentHeight, sum);
  assert.equal(g.ids.length, displayedIds(rows).length);
  // bands are the row kinds that are not photos, at their constant heights
  assert.deepEqual(g.bands.map((n) => rows[n].kind !== 'photos'), g.bands.map(() => true));
  for (const n of g.bands) assert.ok([BAND_HEIGHT.header, BAND_HEIGHT.label].includes(g.rowHeights[n]));
  // the first photo row: three columns centered in 800 px, left aligned
  const r = rows.findIndex((x) => x.kind === 'photos');
  const left = (800 - (3 * 230 + 2 * 6)) / 2;
  assert.deepEqual([g.x[g.rowStarts[r]], g.x[g.rowStarts[r] + 1]], [left, left + 236]);
  assert.equal(g.y[g.rowStarts[r]], g.rowTops[r]);
  // rows never overlap, and rowStarts of a band point at the next photo
  for (let n = 1; n < rows.length; n++) assert.equal(g.rowTops[n], g.rowTops[n - 1] + g.rowHeights[n - 1] + 6);
  assert.equal(groupedGeometry([], { cols: 3, cell: 200, column: 230, gap: 6, width: 800 }).contentHeight, 0);
});

test('arrowTarget: cells and a set header are stops; Left and Right walk the photos', () => {
  const rows = groupedRows(photos, dec, 'all', defaultCollapsed(plan), 3);   // three columns: each set's tile has room in its line
  // rows: 0 sets heading, 1 set1 header, 2 p1,2, 3 set2 header, 4 p5, 5 set3 header, 6 label...
  assert.equal(rows[1].key, 'set:1');
  const at = spotOf(rows, 2);
  assert.deepEqual(at, { row: 2, col: 1 });
  assert.deepEqual(arrowTarget(rows, at, 'ArrowDown'), { row: 3, col: 0 });          // set 2's header
  assert.deepEqual(arrowTarget(rows, { row: 3, col: 0 }, 'ArrowDown'), { row: 4, col: 0 });
  assert.deepEqual(arrowTarget(rows, { row: 2, col: 0 }, 'ArrowUp'), { row: 1, col: 0 });     // up to the header; the heading above is not a stop
  assert.equal(arrowTarget(rows, { row: 1, col: 0 }, 'ArrowUp'), null);
  assert.deepEqual(arrowTarget(rows, at, 'ArrowRight'), { row: 4, col: 0 });
  assert.deepEqual(arrowTarget(rows, { row: 4, col: 0 }, 'ArrowLeft'), { row: 2, col: 1 });
  assert.deepEqual(arrowTarget(rows, { row: 3, col: 0 }, 'ArrowRight'), { row: 4, col: 0 });  // from a band to the next photo
  assert.deepEqual(arrowTarget(rows, null, 'ArrowDown'), { row: 2, col: 0 });
  assert.deepEqual(arrowTarget(rows, at, 'Home'), { row: 2, col: 0 });
  const last = arrowTarget(rows, at, 'End');
  assert.equal(rows[last.row].ids.at(-1), 12);
  assert.equal(arrowTarget(rows, last, 'ArrowRight'), null);
  assert.equal(arrowTarget([], null, 'ArrowDown'), null);
  assert.deepEqual(arrowTarget(rows, { row: 2, col: 1 }, 'ArrowDown'), { row: 3, col: 0 });
});

test('nextSet and the section jump', () => {
  const rows = groupedRows(photos, dec, 'all', defaultCollapsed(plan), 2);
  const n1 = nextSet(rows, 0, 1);
  assert.equal(rows[n1.header].key, 'set:1');
  assert.deepEqual(n1.photo, { row: n1.header + 1, col: 0 });
  assert.equal(rows[nextSet(rows, n1.header, 1).header].key, 'set:2');
  assert.equal(nextSet(rows, n1.header, -1), null);
  assert.equal(nextSet(rows, rows.length - 1, 1), null);
  // sections: Sets, Single keepers, Blurry singles
  const sec = [];
  for (let at = -1, s; (s = nextSet(rows, at, 1, true)); at = s.header) sec.push(rows[s.header].key);
  assert.deepEqual(sec, ['sec:sets', 'sec:singles', 'sec:blurry']);
  // a set folded to its header has no photo to land on
  const folded = groupedRows(photos, dec, 'all', new Set([...defaultCollapsed(plan), 'set:1']), 2);
  assert.equal(nextSet(folded, 0, 1).photo, null);
});

test('the lightbox stays inside a set, rejects included even when folded', () => {
  const scope = lightboxScopes(photos, dec);
  assert.deepEqual(scope(2).list.map((i) => i.imgid), [1, 2, 3, 4]);
  assert.deepEqual([scope(2).group, scope(2).prev, scope(2).next], [1, null, 5]);
  assert.deepEqual([scope(6).prev, scope(6).next], [1, 10]);
  assert.deepEqual(scope(7).list.map((i) => i.imgid), [7, 8]);       // single keepers
  assert.deepEqual([scope(7).group, scope(7).prev, scope(7).next], [null, 10, null]);
  assert.deepEqual(scope(9).list.map((i) => i.imgid), [9]);          // blurry singles
  assert.deepEqual([scope(9).blur, scope(9).prev, scope(9).next], [true, 10, null]);   // the review's last stop, after the last set
  assert.equal(scope(7).blur, undefined);
  assert.equal(scope(12), null);                                      // never seen: no scope
  assert.deepEqual(lightboxOrder(photos, dec, 'all').map((i) => i.imgid), [1, 2, 3, 4, 5, 6, 10, 11, 7, 8, 9, 12]);
});

test('the view: remembered, and By set only for a plan with sets', () => {
  assert.deepEqual([parseView(null), parseView('folder'), parseView('set'), parseView('junk')], ['folder', 'folder', 'set', 'folder']);
  const p = (decisions, groupLookAlikes = true) => ({ session: { settings: { groupLookAlikes } }, decisions });
  assert.equal(hasSets(p(plan)), true);
  assert.equal(hasSets(p([set(1, 'a')])), false);
  assert.equal(hasSets(p(plan, false)), false);
  assert.equal(hasSets(null), false);
  assert.deepEqual([viewFor('set', p(plan)), viewFor('folder', p(plan)), viewFor('set', p([set(1, 'a')]))], ['set', 'folder', 'folder']);
  assert.deepEqual(['full', 'photos', 'name'], [headerDetail(600), headerDetail(400), headerDetail(300)]);
});

test('scroll anchor: a row keeps its place when rows above change', () => {
  const rows = groupedRows(photos, dec, 'all', defaultCollapsed(plan), 2);
  const g = groupedGeometry(rows, { cols: 2, cell: 100, column: 115, gap: 6, width: 400 });
  const k = rows.findIndex((r) => r.key === 'set:2:keep:0');
  const a = anchorAt(g, g.rowTops[k] + 10);
  assert.deepEqual([a.key, a.offset], [`p:${rows[k].ids[0]}`, -10]);
  // open set 1's rejects: rows come in above the anchor
  const more = groupedGeometry(groupedRows(photos, dec, 'all', toggleCollapsed(defaultCollapsed(plan), 'rej:1'), 2), { cols: 2, cell: 100, column: 115, gap: 6, width: 400 });
  const to = scrollFor(more, a, g);
  const n = more.rows.findIndex((r) => r.kind === 'photos' && r.ids[0] === rows[k].ids[0]);
  assert.equal(to, more.rowTops[n] + 10);
  assert.equal(scrollFor(more, { key: 'b:gone', offset: 0 }, g), null);
  assert.ok(setAll(new Set(), [1, 2], true).has('set:2'));
  assert.equal(setAll(new Set(['set:1']), [1], false).size, 0);
});

// guards against an arrangement that grows quadratic, which would take
// seconds: the best of five runs, as one run on a busy CI runner can take
// twice its usual time
test('performance: 5,000 photos in 600 sets arrange in well under 50 ms', () => {
  const list = [], ds = [];
  for (let i = 0; i < 5000; i++) {
    const group = i < 3000 ? Math.floor(i / 5) + 1 : null;
    const reject = group !== null && i % 5 > 1;
    ds.push(set(i + 1, `p${i}`, { group, best: group !== null && i % 5 === 0, status: reject ? 'reject' : 'keep', reason: reject ? 'duplicateOf' : 'unique' }));
    list.push(img(i + 1, `p${i}`));
  }
  const m = byKey({ decisions: ds });
  const folded = defaultCollapsed(ds);
  groupedRows(list, m, 'all', folded, 6);   // warm up
  let rows = [], ms = Infinity;
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now();
    rows = groupedRows(list, m, 'all', folded, 6);
    groupedGeometry(rows, { cols: 6, cell: 200, column: 230, gap: 6, width: 1500 });
    ms = Math.min(ms, performance.now() - t0);
  }
  assert.ok(ms < 50, `took ${ms.toFixed(1)} ms at best`);
  assert.ok(rows.length > 500 && rows.length < 4000);
});

test('a set costs its header and one photo row when its rejects are folded; the rejects are on the header', () => {
  const rows = arrange(photos, dec, 'all', defaultCollapsed(plan));
  const one = rows.find((r) => r.key === 'set:1');
  assert.deepEqual([one.rejects.key, one.rejects.open, one.rejects.ids], ['rej:1', false, [3, 4]]);
  assert.equal(rows.find((r) => r.key === 'set:3').rejects.open, true);   // no keeper: open
  assert.ok(rows.every((r) => r.kind !== 'summary'));
  const g = groupedGeometry(groupedRows(photos, dec, 'all', defaultCollapsed(plan), 3), { cols: 3, cell: 200, column: 230, gap: 6, width: 800 });
  const at = g.rows.findIndex((r) => r.key === 'set:2');
  assert.equal(g.rowTops[at + 1] - g.rowTops[at], BAND_HEIGHT.header + 6);       // header, then the photo row at once
  assert.equal(g.rowHeights[at + 1], 200);
  assert.equal(g.rows[at + 2].key, 'set:3');
  // a set with no rejects has no toggle
  assert.equal(arrange([img(1, 'a'), img(2, 'b')], byKey({ decisions: [set(1, 'a', { group: 1, best: true }), set(2, 'b', { group: 1, reason: 'keptInGroup' })] }), 'all', new Set()).find((r) => r.key === 'set:1').rejects, undefined);
});

test('a run is over the whole listing, not the review on screen', () => {
  const shown = [img(1, 'a')], listed = [img(1, 'a'), img(2, 'b'), img(3, 'c')];
  assert.deepEqual(scopeSource(shown, listed).map((i) => i.imgid), [1, 2, 3]);
  assert.deepEqual(scopeSource(shown, null).map((i) => i.imgid), [1]);
  // the arrangement hides folded rejects and filtered photos; the scope built from the listing keeps them
  const displayed = displayedIds(arrange(photos, dec, 'keep', defaultCollapsed(plan)));
  assert.ok(displayed.length < photos.length);
  const all = scopeFor(scopeSource(photos.filter((i) => displayed.includes(i.imgid)), photos), new Set(), new Map(), new Map(), photos);
  assert.equal(all.items.length, photos.length);
});

test('capture times: EXIF wall-clock seconds only, a set spans from its photos that have one', () => {
  assert.equal(exifSeconds('2026:03:14 09:41:12.250') - exifSeconds('2026:03:14 09:41:07'), 5);
  assert.equal(exifSeconds('0000:00:00 00:00:00'), null);
  assert.equal(exifSeconds(''), null);
  assert.equal(exifSeconds(undefined), null);
  assert.deepEqual(spanOf([null, 10, 14, null]), { from: 10, to: 14 });
  assert.equal(spanOf([null]), null);
  assert.deepEqual([spanIsRange({ from: 5, to: 6 }), spanIsRange({ from: 5, to: 9 })], [false, true]);
  const times = { a: 100, b: 107, c: null, d: 103 };
  const rows = arrange(photos, dec, 'all', new Set(), (i) => times[i.path] ?? null);
  assert.deepEqual(rows.find((r) => r.key === 'set:1').span, { from: 100, to: 107 });
  assert.equal(rows.find((r) => r.key === 'set:3').span, null);        // no time known: nothing shown
  assert.equal(arrange(photos, dec, 'all', new Set()).find((r) => r.key === 'set:1').span, null);
});

test('the folded-rejects tile is a cell: it takes the next free slot, or a line of its own, and is no photo', () => {
  const folded = defaultCollapsed(plan);
  // 3 columns: set 1 (two keepers) and set 2 (one) hold their tile in the same line
  let rows = groupedRows(photos, dec, 'all', folded, 3);
  const s1 = rows.findIndex((r) => r.key === 'set:1:keep:0');
  assert.deepEqual([rows[s1].ids, rows[s1].tile.count, rows[s1].tile.open, rows[s1].tile.toggle], [[1, 2], 2, false, 'rej:1']);
  let g = groupedGeometry(rows, { cols: 3, cell: 200, column: 230, gap: 6, width: 800 });
  const left = (800 - (3 * 230 + 2 * 6)) / 2;
  const t1 = g.tiles.find((x) => x.row === s1);
  assert.deepEqual([t1.x, t1.y, t1.w, t1.h], [left + 2 * 236, g.rowTops[s1], 230, 200]);
  assert.equal(g.ids.length, displayedIds(rows).length);                          // a tile is no photo: arrows and ranges skip it
  // 2 columns: the line is full, so the tile gets its own line, at the first column
  rows = groupedRows(photos, dec, 'all', folded, 2);
  const at = rows.findIndex((r) => r.key === 'set:1:keep:1');
  assert.deepEqual([rows[at].ids, rows[at].tile.toggle], [[], 'rej:1']);
  g = groupedGeometry(rows, { cols: 2, cell: 200, column: 230, gap: 6, width: 800 });
  assert.equal(g.tiles.find((x) => x.row === at).x, (800 - (2 * 230 + 6)) / 2);
  assert.equal(g.rowHeights[at], 200);
  // the empty line is no stop for the keyboard and no anchor
  assert.equal(arrowTarget(rows, spotOf(rows, 2), 'ArrowDown').row !== at, true);
  // the blurry singles, folded: the tile alone under the header; open: the tile ends the run
  const alone = rows.findIndex((r) => r.key === 'sec:blurry') + 1;
  assert.deepEqual([rows[alone].ids, rows[alone].tile.toggle, rows[alone].tile.count], [[], 'sec:blurry', 1]);
  rows = groupedRows(photos, dec, 'all', new Set(), 4);
  assert.equal(rows.find((r) => r.key.startsWith('sec:blurry:photos') && r.tile).tile.open, true);
  // a Show row that forces rejects open has no tile
  assert.ok(groupedRows(photos, dec, 'rejected', folded, 3).every((r) => r.kind !== 'photos' || !r.tile));
});

test('Reset needs something to clear and no run going', () => {
  assert.equal(optionsChanged(DEFAULT_SETTINGS), false);
  for (const g of SHOOT_TYPES) assert.equal(optionsChanged(GENRE_DEFAULTS[g]), false);
  assert.equal(optionsChanged({ ...GENRE_DEFAULTS.wildlife, blurStep: 1 }), true);
  assert.equal(optionsChanged({ ...GENRE_DEFAULTS.landscape, rejectClosedEyes: true, subjectFocus: 'all' }), false);
  assert.equal(optionsChanged({ ...DEFAULT_SETTINGS, blurStep: 1 }), true);
  assert.equal(canReset(false, null, null, false), false);
  assert.equal(canReset(false, {}, null, false), true);
  assert.equal(canReset(false, null, { kind: 'done' }, false), true);
  assert.equal(canReset(false, null, null, true), true);
  assert.equal(canReset(true, {}, {}, true), false);
});

test('Reset confirms only for the user\'s changes', () => {
  assert.equal(changesToLose(null), 0);
  assert.equal(changesToLose({}), 0);
  assert.equal(changesToLose({ editCount: 2, reviewedCount: 3 }), 5);
});

test('the review bar lists the Show rows without the look-alike sets row', () => {
  assert.deepEqual(showRowsFor({ rejectBlurry: true, groupLookAlikes: true }), ['all', 'keep', 'highlights', 'rejected', 'blurry', 'duplicateOf']);
  assert.deepEqual(showRowsFor({ rejectBlurry: false, groupLookAlikes: false }), ['all', 'keep', 'highlights', 'rejected']);
});

test('By set in review: To review, Reviewed and No look-alikes, each photo in one of them', () => {
  const photos = Array.from({ length: 9 }, (_, n) => img(n + 1, `p${n + 1}`));
  const ds = [d(1, 'p1', { group: 1, best: true }), d(2, 'p2', { group: 1, status: 'reject', reason: 'duplicateOf' }),
    d(3, 'p3', { group: 2, best: true }), d(4, 'p4', { group: 2 }), d(5, 'p5'), d(6, 'p6'),
    d(7, 'p7', { status: 'reject', reason: 'blurry' }), d(8, 'p8', { status: 'reject', reason: 'closedEyes' })];   // p9: added since
  const dec = byKey({ session: {}, decisions: ds });
  const set = (id, reviewed) => [id, { id, reviewed, edited: 0, min: null, max: null, origin: 'auto' }];
  const run = (o = {}) => arrangeCompact(photos, dec, o.chip ?? 'all', new Set(o.folded ?? SECTIONS_FOLDED), undefined, { open: null,
    sets: new Map(o.sets ?? [set(1, false), set(2, true)]), sections: { blurChecked: false, eyesChecked: false, ...o.checked } });
  const line = (rows) => rows.map((r) => r.kind === 'cards' ? `cards:${r.cards.map((c) => c.header.set)}` : r.kind === 'photos' ? `p${r.ids}` : r.key);
  const start = run();
  assert.deepEqual(line(start), ['sec:todo', 'cards:1', 'sec:todo:blurrySingles', 'p7', 'sec:todo:eyesSingles', 'p8', 'sec:done', 'sec:singles', 'sec:added', 'p9']);
  const head = (rows, key) => rows.find((r) => r.key === key);
  assert.deepEqual([head(start, 'sec:todo').sets, head(start, 'sec:todo').counts.blurry, head(start, 'sec:todo').counts.eyes], [1, 1, 1]);
  assert.deepEqual([head(start, 'sec:done').collapsed, head(start, 'sec:done').sets, head(start, 'sec:done').peek], [true, 1, [3]]);
  assert.deepEqual([head(start, 'sec:singles').counts.photos, head(start, 'sec:singles').peek], [2, [5, 6]]);
  // open, every photo but the closed sets' other frames shows, once
  const open = run({ folded: [] });
  assert.deepEqual([...displayedIds(open)].sort(), [1, 3, 5, 6, 7, 8, 9]);
  // checked photos join Reviewed
  assert.deepEqual(line(run({ folded: ['sec:singles'], checked: { blurChecked: true } })),
    ['sec:todo', 'cards:1', 'sec:todo:eyesSingles', 'p8', 'sec:done', 'cards:2', 'sec:done:blurrySingles', 'p7', 'sec:singles', 'sec:added', 'p9']);
  // nothing reviewed yet: Reviewed is there, empty, and does not fold
  const none = head(run({ sets: [set(1, false), set(2, false)] }), 'sec:done');
  assert.deepEqual([none.sets, none.collapsible, none.collapsed], [0, false, false]);
  // everything reviewed: To review stays to say so
  const all = head(run({ sets: [set(1, true), set(2, true)], checked: { blurChecked: true, eyesChecked: true } }), 'sec:todo');
  assert.deepEqual([all.sets, all.collapsible], [0, false]);
  // a Show chip opens the sections, and leaves empty ones out
  assert.deepEqual(line(run({ chip: 'blurry' })), ['sec:todo', 'sec:todo:blurrySingles', 'p7']);
  assert.ok(run({ chip: 'keep' }).filter((r) => r.level === 1).every((r) => !r.collapsed && !r.collapsible));
  // the headers that dock, and what they cover for a row
  assert.deepEqual(dockedRows(start), [0, 6, 7]);
  assert.deepEqual(dockInsets(start, 0), { top: 0, bottom: 88 });
  assert.deepEqual(dockInsets(start, 1), { top: 44, bottom: 88 });
  assert.deepEqual(dockInsets(start, 9), { top: 132, bottom: 0 });
  // an applied cull has no sections
  const applied = arrangeCompact(photos, dec, 'all', new Set(SECTIONS_FOLDED), undefined, { open: null, sets: new Map([set(1, false)]) });
  assert.equal(applied[0].key, 'sec:sets');
  assert.equal(dockedRows(applied).length, 0);
  assert.ok(displayedIds(applied).includes(5));
});

test('closed eyes are their own reason: a chip, a bucket in a set and a section for singles', () => {
  const ds = [d(1, 'a', { best: true, group: 1, reason: 'bestInGroup' }),
    d(2, 'b', { status: 'reject', proposed: 'reject', reason: 'closedEyes', group: 1 }),
    d(3, 'c', { status: 'reject', proposed: 'reject', reason: 'closedEyes' }),
    d(4, 'e', { status: 'reject', proposed: 'reject', reason: 'blurry' })];
  const c = chipCounts(ds);
  assert.deepEqual([c.closedEyes, c.blurry, c.duplicateOf, c.rejected], [2, 1, 0, 3]);
  assert.ok(inChip(ds[1], 'closedEyes') && !inChip(ds[1], 'blurry'));
  // the chip is listed only for a plan made with the check on
  assert.ok(!chipsFor({ rejectBlurry: true, groupLookAlikes: true }).includes('closedEyes'));
  assert.ok(chipsFor({ rejectBlurry: true, groupLookAlikes: true, rejectClosedEyes: true }).includes('closedEyes'));
  const items = ds.map((x) => ({ imgid: x.imgid, path: x.path }));
  const m = byKey({ session: {}, decisions: ds });
  const s = setsOf(items, m);
  assert.deepEqual([s.sets[0].eyes.length, s.sets[0].dups.length, s.sets[0].blurry.length], [1, 0, 0], 'a set\'s closed-eye frame is not a duplicate');
  assert.deepEqual([s.eyesSingles.length, s.blurrySingles.length], [1, 1], 'a single closed-eye frame is not under Blurry');
  const labels = arrange(items, m, 'all', new Set()).filter((r) => r.kind === 'label').map((r) => r.id);
  assert.ok(labels.includes('eyes') && !labels.includes('dups'));
  const heads = arrange(items, m, 'all', new Set()).filter((r) => r.kind === 'header').map((r) => r.id);
  assert.ok(heads.includes('eyesSingles') && heads.includes('blurrySingles'));
  assert.equal(reasonOf(ds[1]), 'closedEyes');
});

test('the closed-eyes pass has its own phase and reads its time left from its own start', () => {
  const run = { job: 1, done: 111, total: 111, grouping: false, startedAt: 0, stopping: false };
  // 111 photos measured in 20 s, then the eyes pass counts the 60 kept ones: 3 done in 6 s is 2 s each, 114 s left,
  // not the 0.18 s each the measuring rate would have said
  const v = runView({ ...run, done: 3, total: 60, eyes: 14000 }, 20000);
  assert.deepEqual([v.phase, v.done, v.total, v.leftSec], ['eyes', 3, 60, 114]);
  assert.equal(runView({ ...run, done: 3, total: 60 }, 20000).phase, 'measuring');
  assert.equal(runView({ ...run, done: 60, total: 60, eyes: 14000, grouping: true }, 90000).phase, 'grouping');
});

test('genres: defaults, visibility, parseDefaults, and runSettings stripping hidden checks', () => {
  assert.deepEqual([...SHOOT_TYPES], ['quick', 'general', 'portrait', 'wildlife', 'landscape']);
  assert.deepEqual(GENRE_DEFAULTS.general, DEFAULT_SETTINGS);
  assert.deepEqual(
    [GENRE_DEFAULTS.portrait.blurStep, GENRE_DEFAULTS.portrait.subjectFocus, GENRE_DEFAULTS.portrait.rejectClosedEyes],
    [4, 'all', true],
  );
  assert.deepEqual(
    [GENRE_DEFAULTS.wildlife.blurStep, GENRE_DEFAULTS.wildlife.subjectFocus, GENRE_DEFAULTS.wildlife.rejectClosedEyes, GENRE_DEFAULTS.wildlife.duplicateRatio],
    [5, 'all', false, 'more'],
  );
  assert.deepEqual(
    [GENRE_DEFAULTS.landscape.blurStep, GENRE_DEFAULTS.landscape.subjectFocus, GENRE_DEFAULTS.landscape.rejectClosedEyes, GENRE_DEFAULTS.landscape.lookAlikeStep],
    [2, 'off', false, 3],
  );
  assert.deepEqual(genreVisibility('general'), { subjectFocus: true, closedEyes: true });
  assert.deepEqual(genreVisibility('portrait'), { subjectFocus: true, closedEyes: true });
  assert.deepEqual(genreVisibility('wildlife'), { subjectFocus: true, closedEyes: false });
  assert.deepEqual(genreVisibility('landscape'), { subjectFocus: false, closedEyes: false });
  assert.equal(genreOf({ shootType: 'landscape' }), 'landscape');
  assert.equal(genreOf({ shootType: 'unknown' }), 'general');

  // parseDefaults accepts landscape and falls back to an explicit genre base when given
  assert.equal(parseDefaults(JSON.stringify({ shootType: 'landscape' })).shootType, 'landscape');
  assert.equal(parseDefaults(JSON.stringify({ blurStep: 99 }), GENRE_DEFAULTS.wildlife).blurStep, 5);

  // runSettings strips detections hidden in the active genre
  const wildlife = runSettings({ ...GENRE_DEFAULTS.wildlife, rejectClosedEyes: true, eyesDown: true, subjectFocus: 'rescue' });
  assert.deepEqual([wildlife.rejectClosedEyes, wildlife.eyesDown, wildlife.subjectFocus], [false, false, 'rescue']);
  const landscape = runSettings({ ...GENRE_DEFAULTS.landscape, rejectClosedEyes: true, eyesDown: true, subjectFocus: 'all' });
  assert.deepEqual([landscape.rejectClosedEyes, landscape.eyesDown, landscape.subjectFocus], [false, false, 'off']);
  const portrait = runSettings({ ...GENRE_DEFAULTS.portrait, rejectClosedEyes: true, eyesDown: true, subjectFocus: 'all' });
  assert.deepEqual([portrait.rejectClosedEyes, portrait.eyesDown, portrait.subjectFocus], [true, true, 'all']);
});

test('the review bar: its stage, the set to start on, and what Apply will flag', () => {
  const ds = [d(1, 'a', { group: 1, best: true, captured: 1 }), d(2, 'b', { group: 1, status: 'reject', reason: 'duplicateOf', captured: 2 }),
    d(3, 'c', { group: 2, best: true, captured: 5 }), d(4, 'e', { status: 'reject', reason: 'blurry' }), d(5, 'f', { highlight: true }), d(6, 'g')];
  const sets = (r1, r2) => [{ id: 1, origin: 'run', min: null, max: null, reviewed: r1, edited: 0 }, { id: 2, origin: 'run', min: null, max: null, reviewed: r2, edited: 0 }];
  const p = (state, ss, grouped = true) => ({ session: { state, settings: { groupLookAlikes: grouped } }, decisions: ds, sets: ss });
  assert.equal(barStage(p('review', sets(false, false))), 'start');
  assert.equal(barStage(p('review', sets(true, false))), 'progress');
  assert.equal(barStage(p('review', sets(true, true))), 'progress');   // the blurry photo in no set is one more stop
  assert.equal(barStage(p('review', sets(true, true)), true), 'reviewed');
  assert.equal(barStage(p('applied', sets(true, true))), 'applied');
  assert.equal(barStage(p('review', sets(false, false), false)), 'plain');
  assert.equal(barStage(p('review', [])), 'plain');
  assert.equal(firstToReview(p('review', sets(true, false))), 2);
  assert.equal(firstToReview(p('review', sets(false, false))), 1);
  assert.equal(firstToReview(p('review', sets(true, true))), 'blur');
  assert.equal(firstToReview(p('review', sets(true, true)), true), null);
  assert.deepEqual(applyBreakdown(ds), { reject: 2, duplicates: 1, blurry: 1, closedEyes: 0, highlights: 1, kept: 3 });
});

test('the Blurry photos stop: one more step after the sets, only with blurry photos in no set', () => {
  // 4 is blurry in a set, 5 a blurry single; 6 a single the user kept (still in the stop: the planner rejected it for blur)
  const ds = [d(1, 'a', { group: 1, best: true, captured: 1 }), d(2, 'b', { group: 1, status: 'reject', reason: 'duplicateOf', captured: 2 }),
    d(3, 'c', { group: 2, best: true, captured: 5 }), d(4, 'e', { group: 2, status: 'reject', reason: 'blurry', captured: 6 }),
    d(5, 'f', { status: 'reject', reason: 'blurry' }), d(6, 'g', { status: 'keep', reason: 'blurry' }), d(7, 'h')];
  const sets = (r1, r2) => [{ id: 1, origin: 'run', min: null, max: null, reviewed: r1, edited: 0 }, { id: 2, origin: 'run', min: null, max: null, reviewed: r2, edited: 0 }];
  const p = (ss, decisions = ds) => ({ session: { state: 'review', settings: { groupLookAlikes: true } }, decisions, sets: ss });
  assert.deepEqual(blurStopOf(ds).map((x) => x.id), [5, 6]);
  assert.deepEqual(reviewStops(p(sets(true, false)), false).map((s) => [s.id, s.reviewed]), [[1, true], [2, false], [BLUR, false]]);
  assert.deepEqual(reviewStops(p(sets(true, false), ds.slice(0, 4)), false).map((s) => s.id), [1, 2]);   // no blurry single: no stop
  // the stop counts as a step: every set checked is not the end until Blurry photos is
  assert.deepEqual(reviewProgress(sets(true, true).values(), false), { done: 2, total: 3 });
  assert.equal(barStage(p(sets(true, true)), false), 'progress');
  assert.equal(barStage(p(sets(true, true)), true), 'reviewed');
  assert.equal(barStage(p(sets(false, false)), true), 'progress');
  assert.equal(barStage(p(sets(true, true), ds.slice(0, 4)), false), 'reviewed');
  // Start and Resume
  assert.equal(firstToReview(p(sets(true, true)), false), BLUR);
  assert.equal(firstToReview(p(sets(true, true)), true), null);
  assert.equal(firstToReview(p(sets(true, false)), false), 2);
  // Reviewed: the next set, from the last set the Blurry photos, then back to an unchecked set, else the end
  assert.equal(stopAfterSet(p(sets(false, false)), 1, false), 2);
  assert.equal(stopAfterSet(p(sets(true, false)), 2, false), BLUR);
  assert.equal(stopAfterSet(p(sets(false, true)), 2, false), BLUR);
  assert.equal(stopAfterSet(p(sets(false, true)), 2, true), 1);
  assert.equal(stopAfterSet(p(sets(true, true)), 2, true), null);
  assert.equal(stopAfterSet(p(sets(true, true), ds.slice(0, 4)), 2, false), null);
});

test('unfinished culls: the status counts sets only', () => {
  const s = (setCount, reviewedCount, editCount = reviewedCount) => unfinishedState({ setCount, reviewedCount, editCount });
  assert.deepEqual(s(4, 4), { state: 'ready', share: 1 });
  assert.deepEqual(s(4, 0, 0), { state: 'new', share: null });
  assert.deepEqual(s(0, 0, 0), { state: 'new', share: null });
  assert.deepEqual(s(0, 0, 2), { state: 'progress', share: null });
  assert.deepEqual(s(4, 1), { state: 'sets', share: 0.25 });
  assert.deepEqual(s(4, 0, 3), { state: 'sets', share: 0 });
});

test('unfinished culls: the shown folder\'s own comes first, the rest stay as they came, four show', () => {
  const list = [1, 2, 3, 4, 5].map((id) => ({ id, key: id === 5 ? 'folder:/p/trip' : id === 2 ? 'set:a:2' : `folder:/p/${id}` }));
  const at = (folder) => { const o = orderUnfinished(list, folder); return [o.rows.map((c) => c.id), o.current]; };
  assert.deepEqual(at('/p/trip/'), [[5, 1, 2, 3, 4], 5]);
  assert.deepEqual(at('/p/other'), [[1, 2, 3, 4, 5], null]);
  assert.deepEqual(at(null), [[1, 2, 3, 4, 5], null]);
  assert.deepEqual(shownUnfinished(orderUnfinished(list, '/p/trip').rows, false).map((c) => c.id), [5, 1, 2, 3]);
  assert.equal(shownUnfinished(list, true).length, 5);
  // folded: only the shown folder's own cull, and nothing when it has none
  assert.deepEqual(shownUnfinished(orderUnfinished(list, '/p/trip').rows, true, false, 5).map((c) => c.id), [5]);
  assert.deepEqual(shownUnfinished(list, false, false, null), []);
});

test('unfinished culls: a selection opens only when its folder can show all of it', () => {
  const can = (key, folder, nested, includeSub = false, roots = ['/p']) => canOpenCull({ key, folder, nested }, includeSub, roots);
  assert.equal(can('folder:/q', '/q', true), true);
  assert.equal(can('set:a:2', null, false), false);
  assert.equal(can('set:a:2', '/q', false), true);
  assert.equal(can('set:a:2', '/p/a', true), false);
  assert.equal(can('set:a:2', '/p/a', true, true), true);
  assert.equal(can('', '/p', true, true, ['/p/']), true);
  assert.equal(can('set:a:2', '/pq', true, true), false);
  assert.equal(can('set:a:2', 'C:\\p\\a', true, true, ['C:\\p']), true);
});

test('unfinished culls: rings are on folder culls, newest first, whatever the trailing separator', () => {
  const rings = unfinishedRings([{ key: 'folder:/p/a', id: 2 }, { key: 'folder:/p/a', id: 1 }, { key: 'set:x:2', id: 3 }, { key: 'folder:', id: 4 }]);
  assert.equal(ringOf(rings, '/p/a/').id, 2);
  assert.equal(ringOf(rings, '/').id, 4);
  assert.equal(ringOf(rings, '/p'), undefined);
  assert.equal(rings.size, 2);
});

test('unfinished culls: days ago go by the calendar, not by 24 hours', () => {
  const at = new Date(2026, 2, 3, 23, 50).getTime();
  assert.equal(daysAgo(at, new Date(2026, 2, 3, 23, 59).getTime()), 0);
  assert.equal(daysAgo(at, new Date(2026, 2, 4, 0, 10).getTime()), 1);
  assert.equal(daysAgo(at, new Date(2026, 2, 6, 1, 0).getTime()), 3);
});

test('toggleSection: a click changes one section only, Alt opens it alone, and sets keep their folds', () => {
  const t = (folded, key, alt = false) => [...toggleSection(new Set(folded), key, alt)].sort();
  assert.deepEqual(t(['sec:done', 'sec:singles', 'drawer-rej:1'], 'sec:singles'), ['drawer-rej:1', 'sec:done'], 'To review stays open');
  assert.deepEqual(t(['sec:done', 'sec:singles'], 'sec:todo'), ['sec:done', 'sec:singles', 'sec:todo'], 'all three can be folded');
  assert.deepEqual(t([], 'sec:done'), ['sec:done']);
  assert.deepEqual(t(['drawer-rej:1'], 'sec:done', true), ['drawer-rej:1', 'sec:singles', 'sec:todo'], 'Alt opens it alone');
  assert.deepEqual(t(['sec:done', 'sec:todo'], 'sec:done', true), ['sec:singles', 'sec:todo']);
  assert.deepEqual(t(['sec:done', 'sec:todo'], 'sec:singles', true), ['sec:done', 'sec:singles', 'sec:todo'], 'Alt folds the one open alone');
});

test('a finished cull shows its review only where it was started', () => {
  const at = (o = {}) => ({ folder: '/a', immich: null, stats: null, ...o }), stats = {};
  assert.ok(samePlace(at(), at()));
  assert.ok(!samePlace(at(), at({ folder: '/b' })));
  assert.ok(!samePlace(at(), at({ immich: {} })), 'an Immich album over the folder');
  assert.ok(!samePlace(at(), at({ stats })), 'the photos of a statistic');
  assert.ok(samePlace(at({ stats }), at({ stats })));
});
