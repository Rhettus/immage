// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Library Index controls: what a folder's right-click menu offers (FolderMenu.tsx), Preferences' automatic indexing and
// excluded folders (CatalogPrefs.tsx), and what the store asks of the backend (catalogStore.ts). Engine-free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const calls = [], replies = {};
globalThis.__invoke = async (cmd, args) => { calls.push([cmd, args]); const r = replies[cmd]; if (r instanceof Error) throw r; return typeof r === 'function' ? r(args) : r; };
registerHooks({ resolve(spec, ctx, next) {
  if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(...a)=>globalThis.__invoke(...a);export class Channel{}', shortCircuit: true };
  if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};export const emit=async()=>{}', shortCircuit: true };
  return next(spec, ctx);
} });
await import('./load-app-ts.mjs');
const { IndexMenuItems } = await import('../app/src/FolderMenu.tsx');
const { CatalogPrefsView } = await import('../app/src/CatalogPrefs.tsx');
const store = await import('../app/src/catalogStore.ts');
const M = await import('../app/src/catalogModel.ts');
const { IndexCard } = await import('../app/src/IndexCard.tsx');
const { indexTitle } = await import('../app/src/IndexPopover.tsx');
const { rowIndex } = await import('../app/src/catalogTree.ts');
globalThis.DOMRect ??= class { constructor(...a) { this.a = a; } };

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const EXCLUDE = 'Exclude from Library Index', INCLUDE = 'Include in Library Index', ADD = 'Add to Library Index…', REMOVE = 'Remove from Library Index…';
function menu(row, more = {}) {
  const asked = [];
  const index = { row: () => row, isExcluded: () => false, isAncestorExcluded: () => false, isAcceleratorPath: () => false,
    setExcluded: (...a) => asked.push(a), add() {}, show() {}, showInside() {}, remove() {}, ...more };
  const items = nodes(IndexMenuItems({ path: '/p/Trip', listed: true, offline: false, x: 0, y: 0, index, go: (f) => f }))
    .filter((n) => n.type === 'button').map((n) => n.props);
  return { asked, labels: items.map((i) => i.children), click: (label) => items.find((i) => i.children === label).onClick() };
}
const IN = { kind: 'in', source: {}, accelerator: false };

test('a folder can be excluded wherever it is: not indexed, indexed, or inside an indexed one', () => {
  assert.deepEqual(menu({ kind: 'add' }).labels, [ADD, EXCLUDE]);
  assert.deepEqual(menu({ kind: 'under' }).labels, [EXCLUDE]);
  const m = menu(IN);
  assert.ok(m.labels.includes(REMOVE) && m.labels.includes(EXCLUDE));
  m.click(EXCLUDE);
  assert.deepEqual(m.asked, [['/p/Trip', true]]);
});
test('an excluded folder offers Include and not Add', () => {
  for (const kind of ['add', 'under']) {
    const m = menu({ kind }, { isExcluded: () => true });
    assert.deepEqual(m.labels, [INCLUDE]);
    m.click(INCLUDE);
    assert.deepEqual(m.asked, [['/p/Trip', false]]);
  }
});
test('a folder inside an excluded one, and the Accelerator\'s, offer neither', () => {
  assert.deepEqual(menu({ kind: 'add' }, { isAncestorExcluded: () => true }).labels, []);
  assert.deepEqual(menu({ kind: 'under' }, { isAncestorExcluded: () => true }).labels, []);
  assert.deepEqual(menu({ kind: 'under' }, { isAcceleratorPath: () => true }).labels, []);
  const accel = menu({ ...IN, accelerator: true }).labels;
  assert.ok(![EXCLUDE, INCLUDE, REMOVE].some((l) => accel.includes(l)));
});

const settings = (more) => ({ auto_index: true, excluded: [], effective_excluded: [], ...more });
function prefs(s, more = {}) {
  const asked = [];
  const tree = nodes(CatalogPrefsView({ status: null, sources: [], settings: s, confirming: false, busy: false, message: '', error: '',
    onToggleAutoIndex: (on) => asked.push(['auto', on]), onRemoveExcluded: (p) => asked.push(['include', p]),
    onAskRebuild() {}, onCancel() {}, onRebuild() {}, ...more }));
  return { asked, tree, row: (id) => tree.find((n) => n.props?.id === id)?.props };
}
test('Preferences show and change automatic indexing', () => {
  const p = prefs(settings({ auto_index: false }));
  const sw = p.row('Automatic indexing').children.props;
  assert.equal(sw.checked, false);
  sw.onChange(true);
  assert.deepEqual(p.asked, [['auto', true]]);
});
test('Preferences list the folders the user excluded, each with a way back', () => {
  assert.equal(prefs(settings()).row('Excluded folders').summary, 'None');
  assert.ok(!prefs(settings()).tree.some((n) => n.props?.className === 'cache-directories'));
  // a hidden folder is excluded too, but not from here
  const p = prefs(settings({ excluded: ['/p/A', '/p/B'], effective_excluded: ['/p/A', '/p/B', '/p/Hidden'] }));
  assert.equal(p.row('Excluded folders').summary, '2 excluded folders');
  assert.deepEqual(p.tree.filter((n) => n.props?.className === 'cache-directory-path').map((n) => n.props.children), ['/p/A', '/p/B']);
  p.tree.filter((n) => n.props?.label === INCLUDE)[1].props.onClick();
  assert.deepEqual(p.asked, [['include', '/p/B']]);
});

test('the store saves a change and shows what the backend answered', async () => {
  Object.assign(replies, { sources_list: [], catalog_status: { photos: 0 }, catalog_settings_get: () => replies.saved,
    catalog_set_excluded: ({ path, excluded }) => (replies.saved = settings({ excluded: excluded ? [path] : [] })),
    catalog_set_auto_index: ({ enabled }) => (replies.saved = settings({ auto_index: enabled })) });
  await store.setExcluded('/p/Exports', true);
  assert.deepEqual(calls.find(([c]) => c === 'catalog_set_excluded')[1], { path: '/p/Exports', excluded: true });
  assert.deepEqual(store.getCatalog().settings.excluded, ['/p/Exports']);
  await store.setExcluded('/p/Exports', false);
  assert.deepEqual(store.getCatalog().settings.excluded, []);
  await store.setAutoIndex(false);
  assert.equal(store.getCatalog().settings.auto_index, false);
});
test('a refused change is reported and changes nothing shown', async () => {
  replies.catalog_set_excluded = new Error('settings are read-only');
  const before = store.getCatalog().settings;
  await assert.rejects(store.setExcluded('/p/X', true), /read-only/);
  assert.equal(store.getCatalog().settings, before);
});

// a source as the backend lists it, after a scan that was stopped before its end
const stopped = (over = {}) => ({
  source: { id: 1, name: 'Trip', kind: 'local', mount_path: '/p', rel_root: 'Trip', host: null, state: 'paused', error: null, last_scan_start: 1, last_scan_end: 2, photos: 40, ...over },
  availability: { state: 'Online', detail: { mount_point: '/p', abs_root: '/p/Trip' } },
});

test('a source whose scan was stopped shows as paused, not as indexed', () => {
  assert.equal(M.sourceState(stopped(), undefined), 'paused');
  assert.equal(M.sourceState(stopped({ state: 'interrupted' }), undefined), 'paused');
  // stopped before it found a photo, too
  assert.equal(M.sourceState(stopped({ photos: 0 }), undefined), 'paused');
  assert.equal(M.sourceState(stopped({ state: 'online' }), undefined), 'online');
  assert.equal(M.sourceState({ ...stopped(), availability: { state: 'Offline', detail: { reason: '' } } }, undefined), 'offline');
  assert.equal(M.sourceState(stopped(), { pipeline: true }), 'indexing', 'a new scan counts first');
  assert.equal(indexTitle(stopped(), 'paused', undefined, null), 'Paused');
});

test('its card offers Resume and claims nothing is finished', () => {
  const asked = [];
  const actions = Object.fromEntries(['onPause', 'onResume', 'onStop', 'onRetry', 'onOpen', 'onDismiss'].map((k) => [k, () => asked.push(k)]));
  const card = nodes(IndexCard({ source: stopped(), jobs: undefined, ended: undefined, actions }));
  assert.equal(card.find((n) => n.props['data-variant']).props['data-variant'], 'paused');
  const buttons = card.filter((n) => n.type === 'button' && n.props.className === 'btn small');
  assert.deepEqual(buttons.map((b) => b.props.children), ['Resume']);
  buttons[0].props.onClick();
  assert.deepEqual(asked, ['onResume']);
  assert.deepEqual(card.filter((n) => n.props?.p).map((n) => n.props.p.status), ['waiting', 'waiting']);
  assert.equal(card.find((n) => n.props.className === 'cat-foot-a').props.children, 'Paused');
});

test('it does not count in the progress of the others', () => {
  const other = { ...stopped({ id: 2, state: 'indexing' }) };
  const meta = { source_id: 2, job_id: 6, phase: 'reading', total: 200, done: 50, failed: 0, unparsed: 0, paused: false };
  const both = M.catalogSummary([stopped(), other], { 2: { meta } });
  assert.deepEqual([both.state, both.done, both.total, both.fraction], ['indexing', 50, 200, 0.25]);
  const alone = M.catalogSummary([stopped()], {});
  assert.deepEqual([alone.state, alone.total, alone.fraction], ['paused', null, null]);
});

test('when Resume cannot go on, the card, the row and the header give the reason', () => {
  const actions = Object.fromEntries(['onPause', 'onResume', 'onStop', 'onRetry', 'onOpen', 'onDismiss'].map((k) => [k, () => asked.push(k)]));
  let asked = [];
  const scan = (state, error = null) => ({ scan: { source_id: 1, state, elapsed_s: 0, found: 0, folders: 0, incomplete_dirs: [], error } });
  for (const [ended, why] of [
    [scan('offline'), /Lost the connection/],
    [scan('accelerator', 'The Accelerator has it'), /The Accelerator has it/],
    [scan('failed', 'no space'), /Indexing stopped: no space/],
  ]) {
    asked = [];
    const card = nodes(IndexCard({ source: stopped(), jobs: undefined, ended, actions }));
    assert.equal(card.find((n) => n.props['data-variant']).props['data-variant'], 'problem', ended.scan.state);
    assert.match(card.find((n) => n.props.className === 'cat-foot-a').props.children, why);
    const buttons = card.filter((n) => n.type === 'button' && n.props.className === 'btn small');
    assert.deepEqual(buttons.map((b) => b.props.children), ['Try again']);
    buttons[0].props.onClick();
    assert.deepEqual(asked, ['onRetry']);
    assert.deepEqual(card.filter((n) => n.props?.p).map((n) => n.props.p.status), ['waiting', 'waiting'], 'still nothing is finished');
    const row = rowIndex('/p/Trip', true, [stopped()], {}, { 1: ended });
    assert.equal(row.state, 'attention');
    assert.match(indexTitle(stopped(), row.state, undefined, null, ended), why);
    const sum = M.catalogSummary([stopped()], {}, { 1: ended });
    assert.deepEqual([sum.state, sum.attention], ['idle', 1]);
  }
  // stopping it again is no problem, and a new scan comes first
  assert.equal(M.sourceState(stopped(), undefined, scan('cancelled')), 'paused');
  assert.equal(M.sourceState(stopped(), { pipeline: true }, scan('offline')), 'indexing');
});

test('Reindex is offered for a folder that is indexed and answers, never for an empty, stopped or away one', () => {
  const asked = [];
  const actions = Object.fromEntries(['onPause', 'onResume', 'onStop', 'onRetry', 'onReindex', 'onOpen', 'onDismiss'].map((k) => [k, () => asked.push(k)]));
  const whole = (over = {}) => stopped({ photos: 12, state: 'online', ...over });
  const labels = (source, ended) => nodes(IndexCard({ source, jobs: undefined, ended, actions }))
    .filter((n) => n.type === 'button' && /^btn/.test(n.props.className)).map((b) => b.props);
  const done = { scan: { source_id: 1, state: 'done', elapsed_s: 1, found: 12, folders: 1, incomplete_dirs: [], error: null },
    meta: { source_id: 1, state: 'done', elapsed_s: 1, total: 12, done: 12, failed: 0, unparsed: 0, error: null } };
  const partial = { scan: { ...done.scan, state: 'done', incomplete_dirs: ['x'] } };
  for (const ended of [undefined, done, partial]) {
    const b = labels(whole(), ended).find((p) => p.children === 'Reindex');
    assert.ok(b, JSON.stringify(ended));
    b.onClick();
  }
  assert.deepEqual(asked, ['onReindex', 'onReindex', 'onReindex']);
  assert.ok(!labels(whole({ photos: 0 })).some((p) => p.children === 'Reindex'));
  assert.ok(!labels(whole(), { scan: { ...done.scan, state: 'failed', error: 'x' } }).some((p) => p.children === 'Reindex'));
  assert.ok(!labels({ ...whole(), availability: { state: 'Offline', detail: { reason: 'unmounted' } } }).some((p) => p.children === 'Reindex'));
});

test('catalogStore: indexSource failure records ended error, rebuild skips offline/Accelerator, remove clears jobs/ended', async () => {
  const onlineLocal = stopped({ id: 10, name: 'Local' });
  const offlineNas = { ...stopped({ id: 11, name: 'Offline' }), availability: { state: 'Offline', detail: { reason: 'unmounted' } } };
  const accelSrc = { ...stopped({ id: 12, name: 'Accel', kind: 'accelerator', volume_key: 'accelerator' }), availability: { state: 'Online', detail: { mount_point: '/p', abs_root: '/p/Accel' } } };

  calls.length = 0;
  Object.assign(replies, {
    sources_list: [onlineLocal, offlineNas, accelSrc],
    catalog_status: { photos: 40 },
    catalog_settings_get: settings(),
    scan_start: () => { throw new Error('drive asleep'); },
    catalog_rebuild: 40,
    source_remove: null,
  });

  await store.refresh();
  assert.equal(store.getCatalog().sources.length, 3);

  // indexSource failure records error, ends pipeline with failed scan, and leaves no active job
  await store.indexSource(10);
  assert.match(store.getCatalog().error, /drive asleep/);
  assert.equal(store.getCatalog().ended[10]?.scan?.state, 'failed');
  assert.equal(store.getCatalog().jobs[10], undefined);

  // rebuildCatalog indexes only online non-Accelerator sources
  const started = [];
  replies.scan_start = ({ sourceIds }) => { started.push(...sourceIds); return []; };
  const rebuilt = await store.rebuildCatalog();
  assert.equal(rebuilt, 40);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(started, [10], 'offline and Accelerator sources are skipped on rebuild');
  assert.equal(store.getCatalog().jobs[10]?.pipeline, true);

  // removeFromCatalog clears both jobs and ended for the removed source
  await store.removeFromCatalog(10);
  assert.equal(store.getCatalog().jobs[10], undefined);
  assert.equal(store.getCatalog().ended[10], undefined);
  assert.deepEqual(calls.find(([c]) => c === 'source_remove')[1], { id: 10, dryRun: false });

  // stale refresh reply does not overwrite a newer refresh
  let releaseFirst;
  let listCount = 0;
  replies.sources_list = () => {
    listCount++;
    if (listCount === 1) return new Promise((r) => { releaseFirst = () => r([offlineNas]); });
    return [onlineLocal];
  };
  const first = store.refresh();
  const second = store.refresh();
  await second;
  assert.deepEqual(store.getCatalog().sources.map((s) => s.source.id), [10]);
  releaseFirst();
  await first;
  assert.deepEqual(store.getCatalog().sources.map((s) => s.source.id), [10], 'older refresh reply ignored');
});
