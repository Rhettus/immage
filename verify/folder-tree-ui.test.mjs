// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const realSetTimeout = globalThis.setTimeout;
globalThis.window = globalThis;
globalThis.innerWidth = 1200;
globalThis.innerHeight = 800;
globalThis.document = { documentElement: { lang: '', dir: '' } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const dispatchedEvents = [];
globalThis.dispatchEvent = (ev) => { dispatchedEvents.push(ev); return true; };

let activeSlots = null;
let cursor = 0;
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
};

const mockCommands = {
  listSubfolders: async () => [],
  createFolder: async () => {},
};
let cullRunning = false;
const revealed = [];

globalThis.__folderTreeMock = {
  react: reactStub,
  commands: mockCommands,
  cullStore: {
    useUnfinished: () => [],
    cullState: () => ({ running: cullRunning }),
  },
  revealItemInDir: async (p) => { revealed.push(p); },
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-opener') return { url: 'stub:opener', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './cullStore') return { url: 'stub:cullStore', shortCircuit: true };
    if (spec === './CullUnfinishedList') return { url: 'stub:cullUnfinished', shortCircuit: true };
    if (spec === './ExportDialog') return { url: 'stub:exportDialog', shortCircuit: true };
    if (spec === './FileMenu') return { url: 'stub:fileMenu', shortCircuit: true };
    if (spec === './MasksPanel') return { url: 'stub:masksPanel', shortCircuit: true };
    if (spec === './photoDrag') return { url: 'stub:photoDrag', shortCircuit: true };
    if (spec === './FolderMenu') return { url: 'stub:folderMenu', shortCircuit: true };
    if (spec === './RemoveButton') return { url: 'stub:removeButton', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const { useState, useRef, useCallback, useEffect } = globalThis.__folderTreeMock.react;`,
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
    if (url === 'stub:opener') {
      return { format: 'module', shortCircuit: true, source: `export const revealItemInDir = (p) => globalThis.__folderTreeMock.revealItemInDir(p);` };
    }
    if (url === 'stub:commands') {
      return { format: 'module', shortCircuit: true, source: `export const commands = globalThis.__folderTreeMock.commands;` };
    }
    if (url === 'stub:cullStore') {
      return { format: 'module', shortCircuit: true, source: `export const { useUnfinished, cullState } = globalThis.__folderTreeMock.cullStore;` };
    }
    if (url === 'stub:cullUnfinished') {
      return { format: 'module', shortCircuit: true, source: `export const unfinishedText = () => '';` };
    }
    if (url === 'stub:exportDialog') {
      return { format: 'module', shortCircuit: true, source: `export const FILE_MANAGER = 'Files';` };
    }
    if (url === 'stub:fileMenu') {
      return { format: 'module', shortCircuit: true, source: `export const useMenuClose = () => ({ current: null });` };
    }
    if (url === 'stub:masksPanel') {
      return { format: 'module', shortCircuit: true, source: `export const NameEdit = (props) => ({ type: 'NameEdit', props });` };
    }
    if (url === 'stub:photoDrag') {
      return { format: 'module', shortCircuit: true, source: `export const pressPhoto = () => {}; export const usePhotoDrag = () => null;` };
    }
    if (url === 'stub:folderMenu') {
      return { format: 'module', shortCircuit: true, source: `export const IndexMenuItems = () => null;` };
    }
    if (url === 'stub:removeButton') {
      return { format: 'module', shortCircuit: true, source: `export const RemoveButton = (props) => ({ type: 'button', props: { ...props, 'aria-label': props.label } });` };
    }
    return next(url, ctx);
  },
});

const { FolderTree, unfoldTarget } = await import('../app/src/FolderTree.tsx');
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
  const tree = expand({ type: FolderTree, props }, store, visited);
  for (const [k, slots] of [...store.entries()]) {
    if (!visited.has(k)) {
      for (const s of slots) s?.clean?.();
      store.delete(k);
    }
  }
  for (const eff of pendingEffects.splice(0)) eff();
  return tree;
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => realSetTimeout(r, 0));
  }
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

function makeIndex(overrides = {}) {
  return {
    kids: () => null,
    row: () => ({ kind: 'none', accelerator: false }),
    count: () => null,
    icon: (_idx, _name, _path, _off, fallback) => fallback,
    away: () => null,
    show: () => {},
    ...overrides,
  };
}

test('FolderTree: lazy subfolders, hidden filtering, compact counts, transfer busy, and offlineOpens', async () => {
  const store = new Map();
  const listedPaths = [];
  mockCommands.listSubfolders = async (p) => {
    listedPaths.push(p);
    if (p === '/photos') {
      return [
        { path: '/photos/2026', name: '2026', has_children: true },
        { path: '/photos/hidden', name: 'hidden', has_children: false },
      ];
    }
    return [];
  };

  const opened = [];
  const shownAway = [];
  const baseProps = {
    roots: ['/photos', '/offline-root'],
    volumes: new Map([
      ['/photos', { mount: '/', name: 'Disk', online: true, network: false, host: null }],
      ['/offline-root', { mount: '/', name: 'Disk', online: false, network: false, host: null }],
    ]),
    hostNames: {},
    folded: new Set(),
    current: '/photos',
    photo: '/photos/2026',
    expanded: new Set(['/photos']),
    hidden: new Set(['/photos/hidden']),
    refresh: 0,
    held: new Map(),
    icon: null,
    driveIcon: null,
    networkIcon: null,
    index: makeIndex({
      count: (p) => (p === '/photos' ? 125_000 : p === '/photos/2026' ? 42 : null),
      away: (p) => (p === '/offline-root' ? { reason: 'unmounted' } : null),
      show: (away) => shownAway.push(away),
    }),
    onToggle: () => {},
    onFold: () => {},
    onOpen: (p) => opened.push(p),
    onRemove: () => {},
    onRemoveDrive: () => {},
    onDropFolder: () => {},
    transfer: null,
    onRenameHost: () => {},
    onError: () => {},
    onStats: () => {},
    offlineOpens: false,
  };

  render(store, baseProps);
  await flush();
  let tree = render(store, baseProps);

  // Lazy listSubfolders ran for expanded root; hidden subfolder excluded; holdsPhoto dot shown on /photos/2026
  assert.deepEqual(listedPaths, ['/photos']);
  const rows = collect(tree, (n) => typeof n.props?.className === 'string' && n.props.className.startsWith('folder-row'));
  assert.deepEqual(rows.map((r) => r.props['data-folder-path']), ['/photos', '/photos/2026', '/offline-root']);
  assert.ok(find(rows[1], (n) => n.props?.className === 'photo-dot'));

  // Count > 99_999 formatted compactly (e.g. 125K); small count formatted whole
  assert.equal(textOf(find(rows[1], (n) => n.props?.className === 'idx-count')), '42');
  assert.match(textOf(find(rows[0], (n) => n.props?.className === 'idx-count')), /125/);

  // Clicking offline root with offlineOpens=false calls index.show(away) instead of onOpen
  rows[2].props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } });
  assert.equal(shownAway.length, 1);
  assert.equal(opened.length, 0);

  // With offlineOpens=true (Statistics view), clicking offline root calls onOpen
  tree = render(store, { ...baseProps, offlineOpens: true });
  const rowsOpen = collect(tree, (n) => typeof n.props?.className === 'string' && n.props.className.startsWith('folder-row'));
  rowsOpen[2].props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } });
  assert.deepEqual(opened, ['/offline-root']);

  // Active transfer marks target/source subtree busy (data-folder-refuse="1" and blocks onOpen)
  tree = render(store, { ...baseProps, transfer: { source: '/photos', target: '/dest' } });
  const busyRow = find(tree, (n) => n.props?.['data-folder-path'] === '/photos/2026');
  assert.equal(busyRow.props['data-folder-refuse'], '1');
  busyRow.props.onClick({ currentTarget: { getBoundingClientRect: () => ({}) } });
  assert.deepEqual(opened, ['/offline-root']);
});

test('FolderTree: folding the card away and back reads only what changed or is missing', async () => {
  const reads = [];
  const answers = {
    '/photos': [{ path: '/photos/2026', name: '2026', has_children: true }],
    '/photos/2026': [{ path: '/photos/2026/may', name: 'may', has_children: false }],
    '/away': [],
  };
  mockCommands.listSubfolders = async (p) => { reads.push(p); return answers[p]; };
  const props = {
    roots: ['/photos', '/away'], volumes: new Map(), hostNames: {}, folded: new Set(),
    current: null, photo: null, expanded: new Set(['/photos', '/photos/2026', '/away']), hidden: new Set(),
    refresh: 0, held: new Map(), icon: null, driveIcon: null, networkIcon: null, index: makeIndex(),
    onToggle: () => {}, onFold: () => {}, onOpen: () => {}, onRemove: () => {}, onRemoveDrive: () => {},
    onDropFolder: () => {}, transfer: null, onRenameHost: () => {}, onError: () => {}, onStats: () => {},
    offlineOpens: false,
  };
  const paths = (tree) => collect(tree, (n) => n.props?.['data-folder-path']).map((n) => n.props['data-folder-path']);
  // a new store is a new mount; folding cleans up the old one's effects
  const fold = (store) => { for (const slots of store.values()) for (const s of slots) s?.clean?.(); };

  let store = new Map();
  render(store, props);
  await flush();
  assert.deepEqual(reads.splice(0), ['/photos', '/photos/2026', '/away']);
  fold(store);

  // unfolded: every row at once, and only the folder with no list is asked about
  store = new Map();
  assert.deepEqual(paths(render(store, props)), ['/photos', '/photos/2026', '/photos/2026/may', '/away']);
  await flush();
  assert.deepEqual(reads.splice(0), ['/away']);
  fold(store);

  // refreshed while folded: all are read again
  store = new Map();
  const refreshed = { ...props, refresh: 1 };
  render(store, refreshed);
  await flush();
  assert.deepEqual(reads.splice(0), ['/photos', '/photos/2026', '/away']);

  // folded before a refresh answers: read at the next unfold
  const late = { ...props, refresh: 2 };
  render(store, late);
  fold(store);
  await flush();
  reads.length = 0;
  store = new Map();
  render(store, late);
  await flush();
  assert.deepEqual(reads.splice(0), ['/photos', '/photos/2026', '/away']);
  fold(store);
});

test('FolderTree: an unfolded card scrolls once, to the folder shown or the photo inside it', async () => {
  assert.equal(unfoldTarget('/p/a', null), '/p/a');
  assert.equal(unfoldTarget('/p', '/p/a'), '/p/a');
  assert.equal(unfoldTarget('/p/a', '/p/b'), '/p/a');
  assert.equal(unfoldTarget(null, '/p/b'), '/p/b');
  assert.equal(unfoldTarget(null, null), null);

  mockCommands.listSubfolders = async () => [
    { path: '/p/a', name: 'a', has_children: false }, { path: '/p/b', name: 'b', has_children: false },
  ];
  const base = {
    roots: ['/p'], volumes: new Map(), hostNames: {}, folded: new Set(), expanded: new Set(['/p']), hidden: new Set(),
    refresh: 0, icon: null, driveIcon: null, networkIcon: null, index: makeIndex(),
    onToggle: () => {}, onFold: () => {}, onOpen: () => {}, onRemove: () => {}, onRemoveDrive: () => {},
    onDropFolder: () => {}, transfer: null, onRenameHost: () => {}, onError: () => {}, onStats: () => {}, offlineOpens: false,
  };
  for (const [current, photo, want] of [['/p/a', null, '/p/a'], ['/p', '/p/b', '/p/b'], ['/p/a', '/p/b', '/p/a']]) {
    const store = new Map(), scrolled = [];
    const props = { ...base, current, photo, held: new Map() };
    const draw = () => {
      for (const row of collect(render(store, props), (n) => n.props?.['data-folder-path'])) {
        row.props.ref?.({ scrollIntoView: () => scrolled.push(row.props['data-folder-path']) });
      }
    };
    draw();
    await flush();
    draw();
    assert.deepEqual(scrolled, [], 'not while the card is still opening');
    await new Promise((r) => realSetTimeout(r, 330));
    draw();
    draw();
    assert.deepEqual(scrolled, [want]);
  }
});

test('FolderTree: multi-drive grouping, host rename, remove-drive dialog, context menu, and new folder', async () => {
  const store = new Map();
  const created = [];
  const errors = [];
  mockCommands.listSubfolders = async () => [];
  mockCommands.createFolder = async (parent, name) => {
    created.push({ parent, name });
    if (name === 'bad') throw 'exists';
  };
  cullRunning = true;

  const renamedHosts = [];
  const removedDrives = [];
  const toggled = [];
  const baseProps = {
    roots: ['/local/a', '/nas/b'],
    volumes: new Map([
      ['/local/a', { mount: '/', name: 'Internal', online: true, network: false, host: null }],
      ['/nas/b', { mount: '/nas', name: 'Photos', online: true, network: true, host: '192.168.1.5' }],
    ]),
    hostNames: { '192.168.1.5': 'Studio NAS' },
    folded: new Set(),
    current: null,
    photo: null,
    expanded: new Set(),
    hidden: new Set(),
    refresh: 0,
    held: new Map(),
    icon: null,
    driveIcon: null,
    networkIcon: null,
    index: makeIndex(),
    onToggle: (p) => toggled.push(p),
    onFold: () => {},
    onOpen: () => {},
    onRemove: () => {},
    onRemoveDrive: (roots) => removedDrives.push(roots),
    onDropFolder: () => {},
    transfer: null,
    onRenameHost: (host, name) => renamedHosts.push({ host, name }),
    onError: (msg) => errors.push(msg),
    onStats: () => {},
    offlineOpens: false,
  };

  let tree = render(store, baseProps);
  // Two drives -> renders 2 .folder-volume headers
  const headers = collect(tree, (n) => n.props?.className === 'folder-volume');
  assert.equal(headers.length, 2);

  // Double-clicking host label opens NameEdit; setting back to raw IP passes "" to reset custom name
  const hostSpan = find(headers[1], (n) => n.props?.className === 'host');
  assert.equal(textOf(hostSpan), 'Studio NAS');
  hostSpan.props.onDoubleClick({ stopPropagation() {} });
  tree = render(store, baseProps);
  const hostEdit = find(tree, (n) => n.type === 'NameEdit');
  hostEdit.props.onDone('192.168.1.5');
  tree = render(store, baseProps);
  assert.deepEqual(renamedHosts, [{ host: '192.168.1.5', name: '' }]);

  // Remove drive button opens RemoveDriveDialog; Confirm calls onRemoveDrive with drive's roots
  const removeDriveBtn = find(headers[1], (n) => n.type === 'button' && n.props?.className === 'remove');
  removeDriveBtn.props.onClick();
  tree = render(store, baseProps);
  const dlg = find(tree, (n) => n.type === 'dialog');
  assert.ok(dlg);
  find(dlg, (n) => n.type === 'button' && n.props?.className === 'btn primary').props.onClick();
  tree = render(store, baseProps);
  assert.deepEqual(removedDrives, [['/nas/b']]);

  // Context menu on /local/a: Auto Cull disabled because cullRunning=true; New Folder opens inline NameEdit
  const rowA = find(tree, (n) => n.props?.['data-folder-path'] === '/local/a');
  rowA.props.onContextMenu({ clientX: 50, clientY: 60, preventDefault() {}, stopPropagation() {} });
  tree = render(store, baseProps);
  const menu = find(tree, (n) => n.props?.className === 'context-menu');
  assert.ok(menu);
  const autoCullBtn = find(menu, (n) => n.type === 'button' && textOf(n) === t('library.folders.autoCullMenu'));
  assert.equal(autoCullBtn.props.disabled, true);

  const newFolderBtn = find(menu, (n) => n.type === 'button' && textOf(n) === t('library.folders.newFolderMenu'));
  newFolderBtn.props.onClick();
  tree = render(store, baseProps);
  assert.deepEqual(toggled, ['/local/a']);

  // Submitting NameEdit twice (Enter + blur) calls createFolder only once
  const folderEdit = find(tree, (n) => n.type === 'NameEdit');
  folderEdit.props.onDone('trip');
  folderEdit.props.onDone('trip');
  await flush();
  assert.deepEqual(created, [{ parent: '/local/a', name: 'trip' }]);

  // Failed createFolder surfaces error via onError
  tree = render(store, baseProps);
  find(tree, (n) => n.props?.['data-folder-path'] === '/local/a').props.onContextMenu({ clientX: 50, clientY: 60, preventDefault() {}, stopPropagation() {} });
  tree = render(store, baseProps);
  find(tree, (n) => n.type === 'button' && textOf(n) === t('library.folders.newFolderMenu')).props.onClick();
  tree = render(store, baseProps);
  find(tree, (n) => n.type === 'NameEdit').props.onDone('bad');
  await flush();
  assert.deepEqual(errors, ['New Folder: exists']);
});
