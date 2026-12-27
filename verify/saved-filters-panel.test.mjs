// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const realSetTimeout = globalThis.setTimeout;
let timerId = 1;
const timers = new Map();

globalThis.window = globalThis;
globalThis.innerWidth = 1200;
globalThis.innerHeight = 800;
globalThis.setTimeout = (fn, ms) => {
  const id = timerId++;
  timers.set(id, { fn, ms });
  return id;
};
globalThis.clearTimeout = (id) => { timers.delete(id); };
globalThis.requestAnimationFrame = (fn) => { fn(0); return 1; };
globalThis.document = {
  documentElement: { lang: '', dir: '' },
  elementFromPoint: () => null,
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

let activeSlots = null;
let cursor = 0;
let idSeq = 0;
let pendingEffects = [];

function sameDeps(a, b) {
  return a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

const reactStub = {
  useState(init) {
    const slots = activeSlots;
    const idx = cursor++;
    if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
    return [slots[idx], (v) => {
      slots[idx] = typeof v === 'function' ? v(slots[idx]) : v;
    }];
  },
  useRef(init) {
    const slots = activeSlots;
    const idx = cursor++;
    if (!(idx in slots)) slots[idx] = { current: init };
    return slots[idx];
  },
  useId() {
    const slots = activeSlots;
    const idx = cursor++;
    if (!(idx in slots)) slots[idx] = `id-${++idSeq}`;
    return slots[idx];
  },
  useCallback: (f) => f,
  useEffect(fn, deps) {
    const slots = activeSlots;
    const idx = cursor++;
    const prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      pendingEffects.push(() => {
        prev?.clean?.();
        const rec = { deps, clean: undefined };
        slots[idx] = rec;
        rec.clean = fn();
      });
    }
  },
  useLayoutEffect(fn, deps) {
    reactStub.useEffect(fn, deps);
  },
};

const mockSaved = {
  list: [],
  renames: [],
  updates: [],
  moves: [],
  deletes: [],
};
const mockCommands = {
  immichAlbums: async () => [],
};

globalThis.__sfpMock = {
  react: reactStub,
  commands: mockCommands,
  saved: {
    useSaved: () => mockSaved.list,
    loadSaved: () => mockSaved.list,
    renameSaved: (id, name) => {
      mockSaved.renames.push({ id, name });
      mockSaved.list = mockSaved.list.map((f) => (f.id === id ? { ...f, name } : f));
    },
    updateSaved: (id, state) => {
      mockSaved.updates.push({ id, state });
      mockSaved.list = mockSaved.list.map((f) => (f.id === id ? { ...f, state } : f));
    },
    moveSaved: (id, index) => {
      mockSaved.moves.push({ id, index });
      const from = mockSaved.list.findIndex((f) => f.id === id);
      if (from >= 0) {
        const next = [...mockSaved.list];
        const [item] = next.splice(from, 1);
        next.splice(index, 0, item);
        mockSaved.list = next;
      }
    },
    deleteSaved: (id) => {
      mockSaved.deletes.push(id);
      mockSaved.list = mockSaved.list.filter((f) => f.id !== id);
    },
  },
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'stub:immporter', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './savedFilters') return { url: 'stub:savedFilters', shortCircuit: true };
    if (spec === './Collapse') return { url: 'stub:collapse', shortCircuit: true };
    if (spec === './PanelCard') return { url: 'stub:panelCard', shortCircuit: true };
    if (spec === './GroupHeading') return { url: 'stub:groupHeading', shortCircuit: true };
    if (spec === './RemoveButton') return { url: 'stub:removeButton', shortCircuit: true };
    if (spec === './FileMenu') return { url: 'stub:fileMenu', shortCircuit: true };
    if (spec === './cardMenu') return { url: 'stub:cardMenu', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const { useState, useRef, useId, useCallback, useEffect, useLayoutEffect } = globalThis.__sfpMock.react;`,
      };
    }
    if (url === 'stub:jsx') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const Fragment = Symbol.for('react.fragment');
export const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
export const jsxs = jsx;`,
      };
    }
    if (url === 'stub:immporter') {
      return { format: 'module', shortCircuit: true, source: `export const api = {};` };
    }
    if (url === 'stub:commands') {
      return { format: 'module', shortCircuit: true, source: `export const commands = globalThis.__sfpMock.commands;` };
    }
    if (url === 'stub:savedFilters') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const { useSaved, loadSaved, renameSaved, updateSaved, moveSaved, deleteSaved } = globalThis.__sfpMock.saved;`,
      };
    }
    if (url === 'stub:collapse') {
      return { format: 'module', shortCircuit: true, source: `export const Collapse = ({ open, children }) => (open ? { type: 'div', props: { className: 'collapse', children } } : null);` };
    }
    if (url === 'stub:panelCard') {
      return { format: 'module', shortCircuit: true, source: `export const PanelHead = (props) => ({ type: 'PanelHead', props });` };
    }
    if (url === 'stub:groupHeading') {
      return { format: 'module', shortCircuit: true, source: `export const GroupHeading = (props) => ({ type: 'GroupHeading', props });` };
    }
    if (url === 'stub:removeButton') {
      return { format: 'module', shortCircuit: true, source: `export const RemoveButton = (props) => ({ type: 'button', props: { ...props, 'aria-label': props.label } });` };
    }
    if (url === 'stub:fileMenu') {
      return { format: 'module', shortCircuit: true, source: `export const useMenuClose = () => ({ current: { style: {}, getBoundingClientRect: () => ({ width: 120, height: 100 }), querySelector: () => ({ focus() {} }) } });` };
    }
    if (url === 'stub:cardMenu') {
      return { format: 'module', shortCircuit: true, source: `export const menuKeys = () => {};` };
    }
    return next(url, ctx);
  },
});

const { SavedFiltersPanel } = await import('../app/src/SavedFiltersPanel.tsx');
const { NO_FIND, immichAlbumFind } = await import('../app/src/findModel.ts');
const { t } = await import('../app/src/i18n.ts');

function expand(node, store, visited, path = 'root') {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, store, visited, `${path}[${c?.key ?? i}]`));
  if (typeof node.type === 'function') {
    const k = `${path}:${node.type.name}:${node.key ?? ''}`;
    visited.add(k);
    if (!store.has(k)) store.set(k, []);
    const prevSlots = activeSlots;
    const prevCursor = cursor;
    activeSlots = store.get(k);
    cursor = 0;
    const out = node.type(node.props ?? {});
    activeSlots = prevSlots;
    cursor = prevCursor;
    return expand(out, store, visited, k);
  }
  if (node.type === 'dialog' && node.props?.ref && !node.props.ref.current) {
    node.props.ref.current = { showModal() {}, close() {} };
  }
  if (node.props?.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, store, visited, path) } };
  }
  return node;
}

function render(store, props) {
  pendingEffects = [];
  const visited = new Set();
  const tree = expand({ type: SavedFiltersPanel, props }, store, visited);
  for (const [k, slots] of [...store.entries()]) {
    if (!visited.has(k)) {
      for (const s of slots) s?.clean?.();
      store.delete(k);
    }
  }
  for (const eff of pendingEffects.splice(0)) eff();
  return tree;
}

function collect(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const c of node) collect(c, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (node.props?.children !== undefined) collect(node.props.children, pred, out);
  return out;
}

function find(node, pred) {
  return collect(node, pred)[0];
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children);
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => realSetTimeout(r, 0));
  }
}

test('SavedFiltersPanel: click delay vs keyboard apply, double-click rename, context menu, and delete confirm', () => {
  const store = new Map();
  timers.clear();
  mockSaved.renames = [];
  mockSaved.updates = [];
  mockSaved.moves = [];
  mockSaved.deletes = [];
  const f1 = { id: 'f1', name: 'Five Star', state: { ...NO_FIND, filter: { ...NO_FIND.filter, minRating: 5 } } };
  const f2 = { id: 'f2', name: 'Portraits', state: { ...NO_FIND, search: { ...NO_FIND.search, query: 'portrait' } } };
  mockSaved.list = [f1, f2];

  const applied = [];
  const props = {
    current: null,
    open: true,
    onToggle: () => {},
    onApply: (f) => applied.push(f.id),
    immichServer: null,
    prefsOpen: false,
    find: NO_FIND,
    onAlbum: () => {},
  };

  let tree = render(store, props);
  const rowBtn = (name) => find(tree, (n) => n.type === 'button' && n.props?.className === 'saved-filter-name' && n.props.title === name);

  // Keyboard click (detail === 0) applies immediately without scheduling a timer
  rowBtn('Five Star').props.onClick({ detail: 0 });
  assert.deepEqual(applied, ['f1']);
  assert.equal(timers.size, 0);

  // Mouse single click (detail === 1) defers apply by CLICK_DELAY (500ms); double-click cancels it and opens rename
  rowBtn('Portraits').props.onClick({ detail: 1 });
  assert.equal(applied.length, 1);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 500);

  rowBtn('Portraits').props.onDoubleClick();
  assert.equal(timers.size, 0);
  tree = render(store, props);

  // Inline rename input: Escape cancels without renaming
  let nameInput = find(tree, (n) => n.type === 'input' && n.props?.className === 'saved-filter-input');
  assert.equal(nameInput.props.value, 'Portraits');
  nameInput.props.onChange({ target: { value: 'Studio' } });
  tree = render(store, props);
  nameInput = find(tree, (n) => n.type === 'input' && n.props?.className === 'saved-filter-input');
  nameInput.props.onKeyDown({ code: 'Escape', nativeEvent: { isComposing: false }, stopPropagation() {}, preventDefault() {} });
  tree = render(store, props);
  assert.equal(mockSaved.renames.length, 0);

  // F2 opens rename, Enter commits rename
  rowBtn('Portraits').props.onKeyDown({ code: 'F2', preventDefault() {}, stopPropagation() {} });
  tree = render(store, props);
  nameInput = find(tree, (n) => n.type === 'input' && n.props?.className === 'saved-filter-input');
  nameInput.props.onChange({ target: { value: 'Studio' } });
  tree = render(store, props);
  nameInput = find(tree, (n) => n.type === 'input' && n.props?.className === 'saved-filter-input');
  nameInput.props.onKeyDown({ code: 'Enter', nativeEvent: { isComposing: false }, stopPropagation() {}, preventDefault() {} });
  tree = render(store, props);
  assert.deepEqual(mockSaved.renames, [{ id: 'f2', name: 'Studio' }]);

  // Context menu on first row: Move up disabled, Move down enabled, Update from Find enabled (find !== f1.state)
  rowBtn('Five Star').props.onContextMenu({
    clientX: 100,
    clientY: 100,
    preventDefault() {},
    currentTarget: { getBoundingClientRect: () => ({ left: 10, bottom: 30 }) },
  });
  tree = render(store, props);
  const menuItem = (label) => find(tree, (n) => n.type === 'button' && n.props?.role === 'menuitem' && textOf(n) === label);
  assert.equal(menuItem(t('library.find.saved.moveUp')).props.disabled, true);
  assert.equal(menuItem(t('library.find.saved.moveDown')).props.disabled, false);
  assert.equal(menuItem(t('library.find.saved.updateFromFind')).props.disabled, false);

  // Move down reorders f1 to index 1
  menuItem(t('library.find.saved.moveDown')).props.onClick();
  tree = render(store, props);
  assert.deepEqual(mockSaved.moves, [{ id: 'f1', index: 1 }]);

  // Delete key opens confirmation dialog; confirming deletes the filter
  rowBtn('Five Star').props.onKeyDown({ code: 'Delete', preventDefault() {}, stopPropagation() {} });
  tree = render(store, props);
  const dialog = find(tree, (n) => n.type === 'dialog');
  assert.ok(dialog);
  const confirmBtn = find(dialog, (n) => n.type === 'button' && n.props?.className === 'btn primary');
  confirmBtn.props.onClick();
  tree = render(store, props);
  assert.deepEqual(mockSaved.deletes, ['f1']);
  assert.equal(find(tree, (n) => n.type === 'dialog'), undefined);
});

test('SavedFiltersPanel: Immich albums skip fetch while prefsOpen, render albums, active pressed state, and error', async () => {
  const store = new Map();
  mockSaved.list = [];
  let fetchCount = 0;
  let albumsToReturn = [
    { id: 'a1', name: 'Trips' },
    { id: 'a2', name: 'Family' },
  ];
  let shouldFail = false;
  mockCommands.immichAlbums = async () => {
    fetchCount++;
    if (shouldFail) throw new Error('network');
    return albumsToReturn;
  };

  const selected = [];
  const baseProps = {
    current: null,
    open: true,
    onToggle: () => {},
    onApply: () => {},
    immichServer: 'https://immich.local',
    prefsOpen: true,
    find: immichAlbumFind('a2'),
    onAlbum: (id) => selected.push(id),
  };

  // prefsOpen=true skips fetching albums and shows loading state
  let tree = render(store, baseProps);
  await flush();
  assert.equal(fetchCount, 0);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('library.collections.albumLoading')));

  // prefsOpen=false triggers fetch and renders albums with active pressed state on a2
  render(store, { ...baseProps, prefsOpen: false });
  await flush();
  tree = render(store, { ...baseProps, prefsOpen: false });
  assert.equal(fetchCount, 1);

  const tripsBtn = find(tree, (n) => n.type === 'button' && n.props?.title === 'Trips');
  const familyBtn = find(tree, (n) => n.type === 'button' && n.props?.title === 'Family');
  assert.equal(tripsBtn.props['aria-pressed'], false);
  assert.equal(familyBtn.props['aria-pressed'], true);
  tripsBtn.props.onClick();
  assert.deepEqual(selected, ['a1']);

  // Error path renders albumError status
  shouldFail = true;
  render(store, { ...baseProps, immichServer: 'https://immich-2.local', prefsOpen: false });
  await flush();
  tree = render(store, { ...baseProps, immichServer: 'https://immich-2.local', prefsOpen: false });
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('library.collections.albumError')));
});
