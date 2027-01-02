// SPDX-License-Identifier: GPL-3.0-or-later
// RemoveSourceDialog (preview counts, busy guards, error surface, Escape/backdrop)
// and PackConsentDialog / PackRemoveDialog (license fetch/toggle/error, Escape, focus restore).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const docListeners = new Map();
globalThis.window ??= globalThis;
globalThis.document ??= {
  body: { nodeType: 1 },
  activeElement: null,
  documentElement: { lang: '', dir: '' },
  addEventListener: (ev, fn) => { (docListeners.get(ev) ?? docListeners.set(ev, new Set()).get(ev)).add(fn); },
  removeEventListener: (ev, fn) => { docListeners.get(ev)?.delete(fn); },
};
const fireDocKey = (e) => { for (const fn of [...(docListeners.get('keydown') ?? [])]) fn(e); };

let activeSlots = null, cursor = 0, rerender = null, pendingEffects = [];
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
  useState: state, useRef: ref, useCallback: (f) => f,
  useEffect: (fn, deps) => {
    const slots = activeSlots, idx = cursor++, prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      pendingEffects.push(() => {
        prev?.clean?.();
        const rec = { deps, clean: undefined };
        slots[idx] = rec;
        rec.clean = fn();
      });
    }
  },
  Fragment: Symbol.for('react.fragment'),
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'react-dom') return { url: 'stub:react-dom', shortCircuit: true };
    if (spec === './bindings') return { url: 'stub:bindings', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useCallback, useEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:react-dom') return { format: 'module', shortCircuit: true, source: 'export const createPortal = (el) => el;' };
    if (url === 'stub:bindings') return { format: 'module', shortCircuit: true, source: 'export const commands = { sourceRemove: async () => ({ photos: 0 }) };' };
    return next(url, ctx);
  },
});
globalThis.__react = reactStub;

const { RemoveSourceDialog } = await import('../app/src/CatalogDialogs.tsx');
const { PackConsentDialog, PackRemoveDialog } = await import('../app/src/PackDialogs.tsx');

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

function mount(Comp, initialProps) {
  const store = new Map();
  let props = initialProps, tree = null;
  const render = () => {
    pendingEffects = [];
    tree = expand({ type: Comp, props, key: null }, store);
    const effs = pendingEffects;
    pendingEffects = [];
    for (const run of effs) run();
    return tree;
  };
  rerender = render;
  render();
  return {
    get tree() { return tree; },
    unmount() { for (const s of store.values()) for (const slot of s) slot?.clean?.(); rerender = null; },
  };
}

test('RemoveSourceDialog disables Remove until preview resolves, guards busy state, and surfaces errors', async () => {
  let resolvePreview, rejectRemove;
  const preview = () => new Promise((r) => { resolvePreview = r; });
  let closed = 0, removedId = null;
  const source = { source: { id: 42, name: 'Trips', mount_path: '/photos', rel_root: 'Trips' }, availability: { state: 'Online', detail: { abs_root: '/photos/Trips' } } };
  const m = mount(RemoveSourceDialog, {
    source,
    andList: true,
    preview,
    onRemove: (id) => { removedId = id; return new Promise((_r, rej) => { rejectRemove = rej; }); },
    onClose: () => { closed++; },
  });

  const goBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn danger')[0];
  assert.equal(goBtn().props.disabled, true, 'Remove disabled while preview is pending');

  resolvePreview({ photos: 123 });
  await flush();
  assert.equal(goBtn().props.disabled, false);
  assert.match(textOf(m.tree), /123/);
  assert.match(textOf(m.tree), /\/photos\/Trips/, 'dialog displays the full folder path');

  // Start remove: busy blocks Escape and backdrop close, and shows progress status.
  const goPromise = goBtn().props.onClick();
  assert.equal(goBtn().props.disabled, true);
  assert.match(textOf(goBtn()), /Removing/i);
  assert.equal(findAll(m.tree, (n) => n.props?.role === 'status').length, 1);
  const backdrop = () => findAll(m.tree, (n) => n.props?.className === 'modal-backdrop')[0];
  backdrop().props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  backdrop().props.onMouseDown({ target: 'bg', currentTarget: 'bg' });
  assert.equal(closed, 0);

  // Failure surfaces role="alert" and re-enables controls; Escape now closes.
  rejectRemove(new Error('db busy'));
  await goPromise;
  await flush();
  assert.equal(removedId, 42);
  assert.equal(textOf(findAll(m.tree, (n) => n.props?.role === 'alert')[0]), 'db busy');
  backdrop().props.onKeyDown({ key: 'Escape', stopPropagation() {} });
  assert.equal(closed, 1);
  m.unmount();
});

test('PackConsentDialog fetches/toggles license, handles license error, and PackRemoveDialog handles Escape and confirm', async () => {
  const prevFocus = { focused: 0, focus() { this.focused++; } };
  document.activeElement = prevFocus;

  let failLicense = true, confirmed = 0, closed = 0;
  const info = { bytes: 50 * 1024 * 1024, free_bytes: 1024 * 1024 * 1024, bytes_on_disk: 48 * 1024 * 1024, source_host: 'models.immage.app', license: 'Apache-2.0' };
  const m = mount(PackConsentDialog, {
    info,
    name: 'Smart Search',
    what: 'CLIP embeddings',
    license: async () => { if (failLicense) throw new Error('offline'); return 'Apache License 2.0 text'; },
    onConfirm: () => { confirmed++; },
    onClose: () => { closed++; },
  });

  // License fetch error shows .pack-bad; retrying loads text; clicking again collapses it.
  const readBtn = () => findAll(m.tree, (n) => n.props?.className === 'pack-link')[0];
  readBtn().props.onClick();
  await flush();
  assert.equal(findAll(m.tree, (n) => n.props?.className === 'pack-bad').length, 1);

  failLicense = false;
  readBtn().props.onClick();
  await flush();
  assert.equal(textOf(findAll(m.tree, (n) => n.props?.className === 'pack-license')[0]), 'Apache License 2.0 text');
  readBtn().props.onClick();
  assert.equal(findAll(m.tree, (n) => n.props?.className === 'pack-license').length, 0);

  // Confirm button and document Escape both work; unmount restores previous focus.
  findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0].props.onClick();
  assert.equal(confirmed, 1);
  fireDocKey({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.equal(closed, 1);
  m.unmount();
  assert.equal(prevFocus.focused, 1);

  // PackRemoveDialog renders confirm & closes on backdrop click.
  let rmConfirmed = 0, rmClosed = 0;
  const rm = mount(PackRemoveDialog, {
    info, name: 'Smart Search', analysis: 'Smart search',
    onConfirm: () => { rmConfirmed++; },
    onClose: () => { rmClosed++; },
  });
  findAll(rm.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0].props.onClick();
  findAll(rm.tree, (n) => n.props?.className === 'modal-backdrop pack-backdrop')[0].props.onMouseDown({ target: 'x', currentTarget: 'x' });
  assert.equal(rmConfirmed, 1);
  assert.equal(rmClosed, 1);
  rm.unmount();
});
