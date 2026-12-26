// SPDX-License-Identifier: GPL-3.0-or-later
// ModuleOrderDialog: initial load/error, Alt+Arrow & pointer drag range limits,
// disabled-module preservation, Apply failure reload, and Reset confirmation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.document ??= { body: { nodeType: 1 }, activeElement: null, documentElement: { lang: '', dir: '' } };
globalThis.CSS ??= { escape: (s) => s };

let slots = [], cursor = 0, rerender = null;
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
function memo(fn, deps) {
  const idx = cursor++, prev = slots[idx];
  if (!prev || !deps || !sameDeps(prev.deps, deps)) { const val = fn(); slots[idx] = { deps, val }; return val; }
  return prev.val;
}
const reactStub = {
  useState: state, useRef: ref, useMemo: memo,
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

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === './icons') return { url: 'stub:icons', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useMemo, useEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:icons') return { format: 'module', shortCircuit: true, source: 'export const GripIcon = () => null; export const LockIcon = () => null;' };
    return next(url, ctx);
  },
});
globalThis.__react = reactStub;

const { ModuleOrderDialog } = await import('../app/src/ModuleOrderDialog.tsx');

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

function mount(props) {
  slots = [];
  let tree = null;
  const focused = [];
  const boxEl = { focus() { focused.push('box'); } };
  const rowRects = [
    { dataset: { key: 'exposure#0' }, getBoundingClientRect: () => ({ top: 0, height: 20 }) },
    { dataset: { key: 'colorbalancergb#0' }, getBoundingClientRect: () => ({ top: 20, height: 20 }) },
    { dataset: { key: 'sharpen#0' }, getBoundingClientRect: () => ({ top: 40, height: 20 }) },
  ];
  const listEl = {
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0, height: 60 }),
    querySelector: (sel) => ({ focus() { focused.push(sel); } }),
    querySelectorAll: () => rowRects,
  };
  const render = () => {
    cursor = 0;
    tree = ModuleOrderDialog(props);
    for (const n of findAll(tree, (x) => x.props?.ref)) {
      if (n.props.role === 'dialog') n.props.ref.current = boxEl;
      if (n.props.role === 'list') n.props.ref.current = listEl;
    }
    return tree;
  };
  rerender = render;
  render();
  return { get tree() { return tree; }, focused, unmount() { rerender = null; } };
}

const mod = (op, priority, extra = {}) => ({
  op, priority, name: op, label: '', enabled: true, locked: null, owner: null, lo: 0, hi: 3, ...extra,
});

test('ModuleOrderDialog enforces lo..hi bounds via Alt+Arrow and pointer drag, keeping disabled modules', async () => {
  const initial = [
    mod('rawprepare', 0, { locked: 'pipe', lo: 0, hi: 0 }),
    mod('exposure', 0, { lo: 1, hi: 3 }),
    mod('disabled_mid', 0, { enabled: false, lo: 0, hi: 3 }),
    mod('sharpen', 0, { lo: 1, hi: 3 }),
  ];
  const sent = [];
  let beforeApply = 0, closed = 0;
  const m = mount({
    session: {
      moduleOrder: async () => initial,
      setModuleOrder: async (arg) => { sent.push(arg); return null; },
    },
    onBeforeApply: () => { beforeApply++; },
    onClose: () => { closed++; },
  });
  await flush();

  // Only the 3 enabled modules are shown; Apply starts disabled.
  const rows = () => findAll(m.tree, (n) => n.props?.role === 'listitem');
  assert.deepEqual(rows().map((r) => r.props['data-key']), ['rawprepare#0', 'exposure#0', 'sharpen#0']);
  const applyBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0];
  assert.equal(applyBtn().props.disabled, true);

  // Locked module ignores Alt+ArrowDown; exposure cannot move to slot 0 (lo=1), can move down past sharpen.
  rows()[0].props.onKeyDown({ altKey: true, code: 'ArrowDown', preventDefault() {} });
  assert.deepEqual(rows().map((r) => r.props['data-key']), ['rawprepare#0', 'exposure#0', 'sharpen#0']);

  rows()[1].props.onKeyDown({ altKey: true, code: 'ArrowUp', preventDefault() {} });
  assert.deepEqual(rows().map((r) => r.props['data-key']), ['rawprepare#0', 'exposure#0', 'sharpen#0']);

  rows()[1].props.onKeyDown({ altKey: true, code: 'ArrowDown', preventDefault() {} });
  assert.deepEqual(rows().map((r) => r.props['data-key']), ['rawprepare#0', 'sharpen#0', 'exposure#0']);
  assert.equal(applyBtn().props.disabled, false);

  // Pointer drag of exposure toward top (y=-50) clamps to lo=1 (before sharpen, after rawprepare); Escape cancels drag without closing.
  const expGrip = () => findAll(rows()[2], (n) => n.props?.className === 'order-grip')[0];
  expGrip().props.onPointerDown({ button: 0, pointerId: 1, clientY: 45, preventDefault() {}, currentTarget: { setPointerCapture() {}, parentElement: { getBoundingClientRect: () => ({ top: 40 }) } } });
  expGrip().props.onPointerMove({ clientY: -50 });
  const backdrop = () => findAll(m.tree, (n) => n.props?.className === 'modal-backdrop')[0];
  backdrop().props.onKeyDown({ code: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.equal(closed, 0, 'Escape during drag cancels drag instead of closing dialog');

  // Apply sends all 4 modules (including disabled_mid) and closes.
  await applyBtn().props.onClick();
  assert.equal(beforeApply, 1);
  assert.equal(closed, 1);
  assert.deepEqual(sent, [[
    { op: 'rawprepare', priority: 0 },
    { op: 'disabled_mid', priority: 0 },
    { op: 'sharpen', priority: 0 },
    { op: 'exposure', priority: 0 },
  ]]);
  m.unmount();
});

test('ModuleOrderDialog reloads order on Apply failure, supports Reset confirm, and shows load failure', async () => {
  // 1. Load failure path
  const failed = mount({
    session: { moduleOrder: async () => { throw new Error('boom'); }, setModuleOrder: async () => null },
    onBeforeApply: () => {},
    onClose: () => {},
  });
  await flush();
  assert.equal(findAll(failed.tree, (n) => n.props?.role === 'alert').length, 1);
  failed.unmount();

  // 2. Apply failure reloads from session; Reset confirmation cancels on Escape and resets on confirm.
  let loads = 0, beforeApply = 0, closed = 0;
  const calls = [];
  const base = [mod('exposure', 0, { lo: 0, hi: 1 }), mod('sharpen', 0, { lo: 0, hi: 1 })];
  const m = mount({
    session: {
      moduleOrder: async () => { loads++; return base; },
      setModuleOrder: async (arg) => { calls.push(arg); return arg === 'reset' ? null : 'rejected'; },
    },
    onBeforeApply: () => { beforeApply++; },
    onClose: () => { closed++; },
  });
  await flush();
  assert.equal(loads, 1);

  const rows = () => findAll(m.tree, (n) => n.props?.role === 'listitem');
  rows()[0].props.onKeyDown({ altKey: true, code: 'ArrowDown', preventDefault() {} });
  const applyBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0];
  await applyBtn().props.onClick();
  await flush();
  assert.equal(loads, 2, 'Apply failure must reload order from session');
  assert.equal(closed, 0);
  assert.equal(findAll(m.tree, (n) => n.props?.role === 'alert').length, 1);
  assert.deepEqual(rows().map((r) => r.props['data-key']), ['exposure#0', 'sharpen#0']);

  // Reset confirmation: Escape dismisses confirm without closing; confirming calls setModuleOrder('reset').
  const resetBtn = findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn')[0];
  resetBtn.props.onClick();
  assert.equal(findAll(m.tree, (n) => n.props?.role === 'alertdialog').length, 1);
  findAll(m.tree, (n) => n.props?.className === 'modal-backdrop')[0].props.onKeyDown({ code: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.equal(findAll(m.tree, (n) => n.props?.role === 'alertdialog').length, 0);
  assert.equal(closed, 0);

  resetBtn.props.onClick();
  const confirmReset = findAll(m.tree, (n) => n.props?.role === 'alertdialog')[0];
  await findAll(confirmReset, (n) => n.type === 'button')[0].props.onClick();
  assert.equal(calls.at(-1), 'reset');
  assert.equal(beforeApply, 2);
  assert.equal(closed, 1);
  m.unmount();
});
