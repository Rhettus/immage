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
