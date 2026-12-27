// SPDX-License-Identifier: GPL-3.0-or-later
// AgxPresetLoader/AgxPresetDialog (load, delete-default replacement gate,
// syncOwnAgxPresets) and SnapshotList (compare, context menu, rename, Escape).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const listeners = new Map();
globalThis.window ??= globalThis;
window.addEventListener = (ev, fn) => { (listeners.get(ev) ?? listeners.set(ev, new Set()).get(ev)).add(fn); };
window.removeEventListener = (ev, fn) => { listeners.get(ev)?.delete(fn); };
const fireWindow = (ev) => { for (const fn of [...(listeners.get(ev) ?? [])]) fn(); };
globalThis.document ??= { body: { nodeType: 1 }, activeElement: null, documentElement: { lang: '', dir: '' } };

// Isolated per-component hook instances so parent+child (AgxPresetLoader -> AgxPresetDialog,
// SnapshotList -> SnapshotRow) don't collide on hook slots.
let activeSlots = null, cursor = 0, rerender = null;
function sameDeps(a, b) { return a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])); }
function state(init) {
  const slots = activeSlots, idx = cursor++;
  if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
  return [slots[idx], (v) => {
    const next = typeof v === 'function' ? v(slots[idx]) : v;
    if (!Object.is(next, slots[idx])) { slots[idx] = next; if (rerender) rerender(); }
  }];
}
function ref(init) { const slots = activeSlots, idx = cursor++; if (!(idx in slots)) slots[idx] = { current: init }; return slots[idx]; }
const reactStub = {
  useState: state, useRef: ref,
  useEffect: (fn, deps) => {
    const slots = activeSlots, idx = cursor++, prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      prev?.clean?.();
      const rec = { deps, clean: undefined };
      slots[idx] = rec;
      rec.clean = fn();
    }
  },
  Fragment: Symbol.for('react.fragment'),
};

await import('./load-app-ts.mjs');

const agxMock = {
  imported: [],
  found: [],
  added: [],
  deleted: [],
  syncLost: [],
  defaultProfile: 100,
};
let rowMenuAt = new Map();

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'react-dom') return { url: 'stub:react-dom', shortCircuit: true };
    if (spec === 'lucide-react') return { url: 'stub:lucide', shortCircuit: true };
    if (spec === './manifest') return { url: 'stub:manifest', shortCircuit: true };
    if (spec === './profileDefault') return { url: 'stub:profileDefault', shortCircuit: true };
    if (spec === './agxProfiles') return { url: 'stub:agxProfiles', shortCircuit: true };
    if (spec === './cardMenu') return { url: 'stub:cardMenu', shortCircuit: true };
    if (spec === './GroupHeading') return { url: 'stub:GroupHeading', shortCircuit: true };
    if (spec === './MasksPanel') return { url: 'stub:MasksPanel', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:react-dom') return { format: 'module', shortCircuit: true, source: 'export const createPortal = (el) => el;' };
    if (url === 'stub:lucide') return { format: 'module', shortCircuit: true, source: 'export const MoreHorizontal = () => null;' };
    if (url === 'stub:manifest') return { format: 'module', shortCircuit: true, source: 'export const PROFILE_GROUPS = [["Standard", [["AgX Base", 1], ["Custom One", 100], ["Custom Two", 101]]]];' };
    if (url === 'stub:profileDefault') return { format: 'module', shortCircuit: true, source: 'export const loadNewPhotosProfile = () => globalThis.__agxMock.defaultProfile;' };
    if (url === 'stub:agxProfiles') return {
      format: 'module', shortCircuit: true,
      source: `
        export const LOAD_AGX_PRESET_EVENT = "immage:load-agx";
        export const DELETE_AGX_PRESET_EVENT = "immage:delete-agx";
        export const useAgxProfiles = () => {};
        export const importedProfiles = () => globalThis.__agxMock.imported;
        export const findAgxPresets = async (pick) => globalThis.__agxMock.found;
        export const addAgxProfiles = async (items) => { globalThis.__agxMock.added.push(items); return [200]; };
        export const deleteAgxProfiles = async (vals, rep) => { globalThis.__agxMock.deleted.push({ vals, rep }); };
        export const syncOwnAgxPresets = async () => globalThis.__agxMock.syncLost;
      `,
    };
    if (url === 'stub:cardMenu') return { format: 'module', shortCircuit: true, source: 'export const menuKeys = () => {}; export const useCardMenu = () => globalThis.__cardMenu();' };
    if (url === 'stub:GroupHeading') return { format: 'module', shortCircuit: true, source: 'export const GroupHeading = (p) => ({ type: "group-heading", props: p });' };
    if (url === 'stub:MasksPanel') return { format: 'module', shortCircuit: true, source: 'export const NameEdit = (p) => ({ type: "name-edit", props: p });' };
    return next(url, ctx);
  },
});

globalThis.__react = reactStub;
globalThis.__agxMock = agxMock;

const { AgxPresetLoader } = await import('../app/src/AgxPresetDialog.tsx');
const { SnapshotList } = await import('../app/src/SnapshotList.tsx');

// Expand function components with isolated hook slots keyed by path+key.
function expand(node, store, path = 'root') {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, store, `${path}[${c?.key ?? i}]`));
  if (typeof node.type === 'function') {
    const k = `${path}:${node.type.name}:${node.key ?? ''}`;
    if (!store.has(k)) store.set(k, []);
    const prevSlots = activeSlots, prevCursor = cursor;
    activeSlots = store.get(k);
    cursor = 0;
    const out = node.type(node.props);
    activeSlots = prevSlots;
    cursor = prevCursor;
    return expand(out, store, k);
  }
  if (node.props?.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, store, path) } };
  }
  return node;
}
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const c of node) walk(c, visit); return; }
  visit(node);
  if (node.props?.children !== undefined) walk(node.props.children, visit);
}
function findAll(tree, pred) { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; }
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children);
}
const flush = () => new Promise((r) => setTimeout(r, 0));

function mountTree(Comp, initialProps) {
  const store = new Map();
  let props = initialProps, tree = null;
  const render = () => {
    tree = expand({ type: Comp, props, key: null }, store);
    return tree;
  };
  rerender = render;
  render();
  return {
    get tree() { return tree; },
    setProps(p) { props = p; render(); },
    unmount() {
      for (const s of store.values()) for (const slot of s) slot?.clean?.();
      rerender = null;
    },
  };
}

test('AgxPresetLoader syncs own presets, loads darktable presets, and gates delete on replacement when deleting default', async () => {
  agxMock.syncLost = ['OldDefault'];
  agxMock.found = [{ name: '_builtin_Punchy', params: {} }];
  agxMock.imported = [
    { value: 100, label: 'Custom One', params: {} },
    { value: 101, label: 'Custom Two', params: {} },
  ];
  agxMock.added = [];
  agxMock.deleted = [];
  agxMock.defaultProfile = 100;

  const picked = [], statuses = [];
  const m = mountTree(AgxPresetLoader, { ready: true, photo: {}, onPick: (v) => picked.push(v), onStatus: (s) => statuses.push(s) });
  await flush();
  assert.equal(statuses.length, 1);
  assert.match(statuses[0], /OldDefault/);

  // Load event -> finds presets, strips _builtin_ prefix, Add calls addAgxProfiles & onPick(200)
  fireWindow('immage:load-agx');
  await flush();
  const labels = findAll(m.tree, (n) => n.type === 'label' && n.props.className === 'row');
  assert.equal(labels.length, 1);
  assert.match(textOf(labels[0]), /Punchy/);
  assert.doesNotMatch(textOf(labels[0]), /_builtin_/);

  const addBtn = findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0];
  await addBtn.props.onClick();
  assert.equal(agxMock.added.length, 1);
  assert.deepEqual(picked, [200]);
  assert.equal(m.tree, null, 'dialog closes after add');

  // Delete event -> selecting defaultProfile (100) requires replacement and excludes 100 from options.
  fireWindow('immage:delete-agx');
  await flush();
  const cbs = () => findAll(m.tree, (n) => n.type === 'input' && n.props.type === 'checkbox');
  const delBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0];
  assert.equal(delBtn().props.disabled, true);

  // Check Custom One (value 100, the current default).
  cbs()[0].props.onChange({ target: { checked: true } });
  const select = () => findAll(m.tree, (n) => n.props?.['data-action'] === 'agx-replacement-default')[0];
  assert.ok(select(), 'replacement selector must appear when deleting current default');
  assert.equal(delBtn().props.disabled, true, 'Delete stays disabled until replacement is chosen');
  const optVals = findAll(select(), (n) => n.type === 'option' && !n.props.disabled).map((o) => o.props.value);
  assert.deepEqual(optVals, [1, 101]);

  // Pick AgX Base (1) as replacement -> Delete enables and passes (deleting, 1).
  select().props.onChange({ target: { value: '1' } });
  assert.equal(delBtn().props.disabled, false);
  await delBtn().props.onClick();
  assert.deepEqual(agxMock.deleted, [{ vals: [100], rep: 1 }]);
  assert.equal(m.tree, null);
  m.unmount();
});

test('SnapshotList hides when empty, supports taking row, compare, context menu actions, rename, and Escape focus restore', () => {
  let menuOpen = false;
  globalThis.__cardMenu = () => ({
    at: menuOpen ? { x: 5, y: 10 } : null,
    close: () => { menuOpen = false; if (rerender) rerender(); },
    toggle: () => { menuOpen = !menuOpen; if (rerender) rerender(); return menuOpen; },
    box: { current: null },
    menu: { current: null },
  });

  const events = [];
  const baseActions = {
    onCompare: (s) => events.push(['compare', s.id]),
    onRestore: (s) => events.push(['restore', s.id]),
    onRename: (s, name) => events.push(['rename', s.id, name]),
    onDelete: (s) => events.push(['delete', s.id]),
  };

  // Empty & not taking -> returns null.
  const empty = mountTree(SnapshotList, { snapshots: [], taking: false, comparedId: null, disabled: false, ...baseActions });
  assert.equal(empty.tree, null);
  empty.unmount();

  const snap = { id: 7, name: 'Before crop', time: 1_700_000_000_000 };
  const m = mountTree(SnapshotList, { snapshots: [snap], taking: true, comparedId: 7, disabled: false, ...baseActions });
  const btnEl = { focused: 0, focus() { this.focused++; } };
  const attachRef = () => {
    const more = findAll(m.tree, (n) => n.props?.className === 'snapshot-more')[0];
    if (more?.props?.ref) more.props.ref.current = btnEl;
  };
  attachRef();

  assert.equal(findAll(m.tree, (n) => n.props?.className === 'pending' && n.props['aria-busy'] === 'true').length, 1);
  const mainBtn = findAll(m.tree, (n) => n.props?.className === 'snapshot-main')[0];
  assert.equal(mainBtn.props['aria-pressed'], true);
  mainBtn.props.onClick();
  assert.deepEqual(events, [['compare', 7]]);

  // Open menu via contextMenu, press Escape -> closes menu and restores focus to more button.
  const li = findAll(m.tree, (n) => n.props?.['data-snapshot'] === 7)[0];
  li.props.onContextMenu({ preventDefault() {} });
  attachRef();
  const menu = findAll(m.tree, (n) => n.props?.role === 'menu')[0];
  menu.props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  assert.equal(menuOpen, false);
  assert.equal(btnEl.focused, 1);

  // Open menu -> restore, rename (commit + cancel), delete.
  findAll(m.tree, (n) => n.props?.className === 'snapshot-more')[0].props.onClick({});
  findAll(m.tree, (n) => n.props?.['data-snapshot-action'] === 'restore')[0].props.onClick({ stopPropagation() {} });
  findAll(m.tree, (n) => n.props?.className === 'snapshot-more')[0].props.onClick({});
  findAll(m.tree, (n) => n.props?.['data-snapshot-action'] === 'rename')[0].props.onClick({ stopPropagation() {} });
  const edit = findAll(m.tree, (n) => n.type === 'name-edit')[0];
  edit.props.onDone('After crop');
  findAll(m.tree, (n) => n.props?.className === 'snapshot-more')[0].props.onClick({});
  findAll(m.tree, (n) => n.props?.['data-snapshot-action'] === 'delete')[0].props.onClick({ stopPropagation() {} });

  assert.deepEqual(events, [
    ['compare', 7],
    ['restore', 7],
    ['rename', 7, 'After crop'],
    ['delete', 7],
  ]);

  // Collapse heading hides list.
  findAll(m.tree, (n) => n.type === 'group-heading')[0].props.onToggle();
  assert.equal(findAll(m.tree, (n) => n.props?.className === 'snapshot-list').length, 0);
  m.unmount();
});
