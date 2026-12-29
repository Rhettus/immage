// SPDX-License-Identifier: GPL-3.0-or-later
// PresetMenu: stale-load guard, built-in vs user preset items, save duplicate
// and trim validation, delete flow, and .dtpreset import size/error handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.document ??= { body: { nodeType: 1 }, activeElement: null, documentElement: { lang: '', dir: '' } };

let slots = [], cursor = 0, rerender = null, hooksReady = false;
function sameDeps(a, b) { return a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])); }
function state(init) {
  const idx = cursor++;
  if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
  return [slots[idx], (v) => {
    const next = typeof v === 'function' ? v(slots[idx]) : v;
    if (!Object.is(next, slots[idx])) { slots[idx] = next; if (rerender) rerender(); }
  }];
}
function ref(init) { const idx = cursor++; if (!(idx in slots)) slots[idx] = { current: init }; return slots[idx]; }

const reactStub = {
  useState: state, useRef: ref,
  useEffect: (fn, deps) => {
    const idx = cursor++, prev = slots[idx];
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

let menuAt = null;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'react-dom') return { url: 'stub:react-dom', shortCircuit: true };
    if (spec === 'lucide-react') return { url: 'stub:lucide', shortCircuit: true };
    if (spec === './cardMenu') return { url: 'stub:cardMenu', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:react-dom') return { format: 'module', shortCircuit: true, source: 'export const createPortal = (el) => el;' };
    if (url === 'stub:lucide') return { format: 'module', shortCircuit: true, source: 'export const AlignLeft = () => null; export const Trash2 = () => null;' };
    if (url === 'stub:cardMenu') return { format: 'module', shortCircuit: true, source: 'export const menuKeys = () => {}; export const useCardMenu = () => globalThis.__cardMenu();' };
    return next(url, ctx);
  },
});

globalThis.__react = reactStub;
globalThis.__cardMenu = () => ({
  at: menuAt,
  close: () => { menuAt = null; if (rerender) rerender(); },
  toggle: () => { menuAt = menuAt ? null : { x: 10, y: 20 }; if (rerender) rerender(); return !!menuAt; },
  box: { current: null },
  menu: { current: null },
});
hooksReady = true;

const { PresetMenu } = await import('../app/src/PresetMenu.tsx');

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
function mount(props) {
  slots = [];
  menuAt = null;
  let tree = null;
  const triggerEl = { focused: 0, focus() { this.focused++; } };
  const fileEl = { clicked: 0, click() { this.clicked++; } };
  const render = () => {
    cursor = 0;
    tree = PresetMenu(props);
    for (const n of findAll(tree, (x) => x.props?.ref)) {
      if (n.type === 'button' && n.props['aria-haspopup'] === 'menu') n.props.ref.current = triggerEl;
      if (n.type === 'input' && n.props.type === 'file') n.props.ref.current = fileEl;
    }
    return tree;
  };
  rerender = render;
  render();
  return { get tree() { return tree; }, triggerEl, fileEl, unmount() { rerender = null; } };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const preset = (name, extra = {}) => ({ name, version: 0, description: '', builtin: false, active: false, applicable: true, ...extra });

test('PresetMenu ignores stale load replies and distinguishes builtin, user, inapplicable, and loaded presets', async () => {
  const pending = [];
  const picked = [];
  const loadedPicked = [];
  const m = mount({
    name: 'Exposure',
    load: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    importPreset: async () => [],
    onPick: (n) => picked.push(n),
    loaded: [{ value: 9, label: 'Custom AgX', active: true }],
    onLoaded: (v) => loadedPicked.push(v),
  });
  const trigger = () => findAll(m.tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu')[0];
  // Open #1, close, open #2: #1 resolves later and must be ignored.
  trigger().props.onClick({});
  trigger().props.onClick({});
  trigger().props.onClick({});
  assert.equal(pending.length, 2);
  pending[0].resolve([preset('Stale')]);
  await flush();
  assert.equal(findAll(m.tree, (n) => n.props?.['data-preset'] === 'Stale').length, 0);

  pending[1].resolve([
    preset('scene-referred', { builtin: true, active: true }),
    preset('My Warm', { version: 2 }),
    preset('Wrong Camera', { applicable: false }),
  ]);
  await flush();

  // Builtin has no delete button; user preset has one; inapplicable is disabled.
  const deletes = findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'module-preset-delete');
  assert.equal(deletes.length, 2);
  const wrong = findAll(m.tree, (n) => n.props?.['data-preset'] === 'Wrong Camera')[0];
  assert.equal(wrong.props.disabled, true);

  // Pick a loaded preset.
  const loadedBtn = findAll(m.tree, (n) => n.props?.['data-loaded-preset'] === 'Custom AgX')[0];
  loadedBtn.props.onClick({ stopPropagation() {} });
  assert.deepEqual(loadedPicked, [9]);
  assert.equal(menuAt, null);

  // Re-open and pick a module preset.
  trigger().props.onClick({});
  pending[2].resolve([preset('My Warm')]);
  await flush();
  findAll(m.tree, (n) => n.props?.['data-preset'] === 'My Warm')[0].props.onClick({ stopPropagation() {} });
  assert.deepEqual(picked, ['My Warm']);
  m.unmount();
});

test('PresetMenu save trims name, blocks duplicates, surfaces errors, and restores trigger focus', async () => {
  const changes = [];
  let failNext = true;
  const m = mount({
    name: 'Exposure',
    load: async (change) => {
      if (change) {
        changes.push(change);
        if (failNext) { failNext = false; throw new Error('disk full'); }
        return [preset('Existing'), preset(change.name)];
      }
      return [preset('Existing'), preset('OldInapplicable', { applicable: false })];
    },
    importPreset: async () => [],
    onPick: () => {},
  });
  findAll(m.tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu')[0].props.onClick({});
  await flush();
  // Click "Save new preset…"
  const saveBtn = findAll(m.tree, (n) => n.type === 'button' && n.props.role === 'menuitem').at(-1);
  saveBtn.props.onClick({ stopPropagation() {} });
  assert.equal(menuAt, null);

  const form = () => findAll(m.tree, (n) => n.type === 'form')[0];
  const input = () => findAll(m.tree, (n) => n.type === 'input' && n.props.className === 'field')[0];
  const submitBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.type === 'submit')[0];

  // Empty name disables submit.
  assert.equal(submitBtn().props.disabled, true);
  // Duplicate of an applicable preset shows alert and disables submit.
  input().props.onChange({ target: { value: '  Existing  ' } });
  assert.equal(submitBtn().props.disabled, true);
  assert.equal(findAll(m.tree, (n) => n.type === 'p' && n.props.role === 'alert').length, 1);

  // Same name as an inapplicable preset is allowed; first submit fails and stays open.
  input().props.onChange({ target: { value: '  OldInapplicable  ' } });
  assert.equal(submitBtn().props.disabled, false);
  await form().props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(changes, [{ action: 'save', name: 'OldInapplicable' }]);
  assert.ok(form(), 'dialog stays open on save failure');
  assert.match(textOf(findAll(m.tree, (n) => n.type === 'p' && n.props.role === 'alert')[0]), /disk full/);

  // Second submit succeeds, closes dialog, and focuses trigger.
  await form().props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.equal(form(), undefined);
  assert.equal(m.triggerEl.focused, 1);
  m.unmount();
});

test('PresetMenu delete submits version and import enforces 1 MiB limit and error handling', async () => {
  const changes = [];
  const imported = [];
  let failImport = false;
  const m = mount({
    name: 'Exposure',
    load: async (change) => {
      if (change) { changes.push(change); return []; }
      return [preset('User One', { version: 3 })];
    },
    importPreset: async (xml) => {
      imported.push(xml);
      if (failImport) throw new Error('bad xml');
      return [preset('Imported')];
    },
    onPick: () => {},
  });
  findAll(m.tree, (n) => n.type === 'button' && n.props['aria-haspopup'] === 'menu')[0].props.onClick({});
  await flush();

  // Oversized file (> 1 MiB) is rejected locally without calling importPreset and clears input.value.
  const fileInput = () => findAll(m.tree, (n) => n.type === 'input' && n.props.type === 'file')[0];
  const bigTarget = { files: [{ size: 1024 * 1024 + 1, text: async () => '<x/>' }], value: 'big.dtpreset' };
  await fileInput().props.onChange({ currentTarget: bigTarget });
  assert.equal(bigTarget.value, '');
  assert.equal(imported.length, 0);
  assert.equal(findAll(m.tree, (n) => n.props?.role === 'alert').length, 1);

  // Valid file calls importPreset and replaces list; failing import surfaces error.
  failImport = true;
  await fileInput().props.onChange({ currentTarget: { files: [{ size: 12, text: async () => '<bad/>' }], value: 'a' } });
  assert.deepEqual(imported, ['<bad/>']);
  assert.match(textOf(findAll(m.tree, (n) => n.props?.role === 'alert')[0]), /bad xml/);

  failImport = false;
  await fileInput().props.onChange({ currentTarget: { files: [{ size: 12, text: async () => '<ok/>' }], value: 'b' } });
  assert.equal(findAll(m.tree, (n) => n.props?.['data-preset'] === 'Imported').length, 1);

  // Delete opens confirmation dialog and passes { action: 'delete', name, version }.
  findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'module-preset-delete')[0].props.onClick({ stopPropagation() {} });
  await findAll(m.tree, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(changes, [{ action: 'delete', name: 'Imported', version: 0 }]);
  m.unmount();
});
