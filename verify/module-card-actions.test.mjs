// SPDX-License-Identifier: GPL-3.0-or-later
// ModuleRasterFile, ModuleClusters, and ModuleChecker: stale-reply guards,
// import/clear/acquire/measure flows, and error handling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.document ??= { body: { nodeType: 1 }, activeElement: null, documentElement: { lang: '', dir: '' } };

let slots = [], cursor = 0, rerender = null, idSeq = 0;
const contexts = new Map();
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
  useId: () => { const idx = cursor++; if (!(idx in slots)) slots[idx] = `:r${++idSeq}:`; return slots[idx]; },
  useEffect: (fn, deps) => {
    const idx = cursor++, prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      prev?.clean?.();
      const rec = { deps, clean: undefined };
      slots[idx] = rec;
      rec.clean = fn();
    }
  },
  createContext: (def) => { const ctx = { _def: def }; contexts.set(ctx, def); return ctx; },
  useContext: (ctx) => contexts.get(ctx),
  Fragment: Symbol.for('react.fragment'),
};

await import('./load-app-ts.mjs');

const cmdMock = {
  rasterfileInfo: async () => ({ has_source: false, kind: 'none', entry: '', folder_file: '', width: 0, height: 0, bpc: 0, present: false }),
  colormappingAcquire: async () => ({ hash: 0 }),
  checkerAnalyze: async () => ({ centers: [0.5, 0.5], radius: 0.1, ratio: 1 }),
};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'react-dom') return { url: 'stub:react-dom', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './icons') return { url: 'stub:icons', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useId, useEffect, createContext, useContext, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:react-dom') return { format: 'module', shortCircuit: true, source: 'export const createPortal = (el) => el;' };
    if (url === 'stub:commands') return { format: 'module', shortCircuit: true, source: 'export const commands = globalThis.__commands;' };
    if (url === 'stub:icons') return { format: 'module', shortCircuit: true, source: 'export const PipetteIcon = () => null;' };
    return next(url, ctx);
  },
});
globalThis.__react = reactStub;
globalThis.__commands = cmdMock;

const { ModuleRasterFile } = await import('../app/src/ModuleRasterFile.tsx');
const { ModuleClusters } = await import('../app/src/ModuleClusters.tsx');
const { ModuleChecker, CheckerViewer } = await import('../app/src/ModuleChecker.tsx');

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

function mount(fn, initialProps) {
  slots = [];
  let props = initialProps, tree = null;
  const render = () => { cursor = 0; tree = fn(props); return tree; };
  rerender = render;
  render();
  return {
    get tree() { return tree; },
    setProps(next) { props = next; render(); },
    unmount() {
      for (const s of slots) s?.clean?.();
      rerender = null;
    },
  };
}

test('ModuleRasterFile drops stale rasterfileInfo replies and handles import/clear/errors', async () => {
  const pending = [];
  cmdMock.rasterfileInfo = (priority) => new Promise((resolve, reject) => pending.push({ priority, resolve, reject }));
  const edits = [];
  const baseState = { enabled: true, params: {}, defaults: {} };
  const photo = { path: '/a.orf' };
  const m = mount(ModuleRasterFile, {
    priority: 1, photo, revision: 1, state: baseState, disabled: false,
    onEdit: async (action) => {
      edits.push(action);
      if (action === 'import') return { has_source: true, kind: 'entry', entry: '0-abcdef123456', folder_file: '', width: 100, height: 80, bpc: 8, present: false };
      throw new Error('cannot clear');
    },
  });
  await flush();
  // Bump revision before first rasterfileInfo finishes.
  m.setProps({ priority: 1, photo, revision: 2, state: baseState, disabled: false, onEdit: m.tree && (async (a) => { edits.push(a); return null; }) });
  await flush();
  assert.equal(pending.length, 2);

  // Stale reply #1 must be ignored; reply #2 takes effect.
  pending[0].resolve({ has_source: true, kind: 'folder', entry: '', folder_file: 'stale.png', width: 0, height: 0, bpc: 0, present: true });
  await flush();
  assert.equal(findAll(m.tree, (n) => n.props?.['data-raster-kind'])[0].props['data-raster-kind'], 'none');

  pending[1].resolve({ has_source: true, kind: 'folder', entry: '', folder_file: 'fresh.png', width: 0, height: 0, bpc: 0, present: true });
  await flush();
  const status = () => findAll(m.tree, (n) => n.props?.['data-raster-kind'])[0];
  assert.equal(status().props['data-raster-kind'], 'folder');
  assert.match(textOf(status()), /fresh\.png/);

  // Import returning missing entry shows warn class and Clear button; Clear error strips "Error: ".
  m.setProps({
    priority: 1, photo, revision: 2, state: baseState, disabled: false,
    onEdit: async (action) => {
      edits.push(action);
      if (action === 'import') return { has_source: true, kind: 'entry', entry: '0-abcdef123456', folder_file: '', width: 100, height: 80, bpc: 8, present: false };
      throw new Error('cannot clear');
    },
  });
  await findAll(m.tree, (n) => n.props?.['data-control-id'] === 'adv:rasterfile-import')[0].props.onClick();
  assert.equal(status().props['data-raster-kind'], 'entry');
  assert.equal(status().props['data-raster-present'], 'false');
  assert.match(status().props.className, /warn/);
  assert.match(textOf(status()), /abcdef12/);

  await findAll(m.tree, (n) => n.props?.['data-control-id'] === 'adv:rasterfile-clear')[0].props.onClick();
  assert.deepEqual(edits, ['import', 'clear']);
  assert.equal(textOf(findAll(m.tree, (n) => n.props?.role === 'status')[0]), 'cannot clear');
  m.unmount();
});

test('ModuleClusters settles before colormappingAcquire, clamps cluster count, and surfaces errors', async () => {
  const events = [];
  const fields = [];
  let fail = false;
  cmdMock.colormappingAcquire = async (side, n) => {
    events.push(`acquire:${side}:${n}`);
    if (fail) throw new Error('pipe busy');
    return { hash: side === 'source' ? 111 : 222 };
  };
  const m = mount(ModuleClusters, {
    state: { enabled: true, params: { n: 99 }, defaults: { n: 3 } },
    disabled: false,
    settle: async () => { events.push('settle'); },
    onFields: (edit, coalesce, id) => fields.push({ edit, coalesce, id }),
  });

  findAll(m.tree, (n) => n.props?.['data-control-id'] === 'adv:acquire-source')[0].props.onClick();
  await flush();
  assert.deepEqual(events, ['settle', 'acquire:source:5']);
  assert.deepEqual(fields, [{ edit: { cm_source: 111 }, coalesce: false, id: 'cm-source' }]);

  fail = true;
  findAll(m.tree, (n) => n.props?.['data-control-id'] === 'adv:acquire-target')[0].props.onClick();
  await flush();
  assert.equal(textOf(findAll(m.tree, (n) => n.props?.className === 'note module-file-note')[0]), 'pipe busy');
  assert.equal(findAll(m.tree, (n) => n.props?.['data-control-id'] === 'adv:acquire-target')[0].props.disabled, false);
  m.unmount();
});

test('ModuleChecker discards stale measure replies when settings change and applies accepted profile', async () => {
  let active = null;
  const host = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
  const setActive = (fn) => {
    active = typeof fn === 'function' ? fn(active) : fn;
    contexts.set(CheckerViewer, { host, active, setActive, photo: { path: '/p.orf', imgid: 42 } });
    if (rerender) rerender();
  };
  contexts.set(CheckerViewer, { host, active, setActive, photo: { path: '/p.orf', imgid: 42 } });

  const pending = [];
  cmdMock.checkerAnalyze = (...args) => new Promise((resolve, reject) => pending.push({ args, resolve, reject }));
  const fieldCalls = [];
  const props = {
    priority: 0,
    state: { enabled: true, params: {}, defaults: {} },
    settle: async () => {},
    onFields: (f, coalesce, id) => fieldCalls.push({ f, coalesce, id }),
  };

  // Render CheckerCard directly via ModuleChecker wrapper.
  slots = [];
  let tree = null;
  const render = () => {
    cursor = 0;
    const outer = ModuleChecker(props);
    tree = outer.type(outer.props);
    return tree;
  };
  rerender = render;
  render();

  // Open checker -> fetches chart layout.
  findAll(tree, (n) => n.props?.['data-control-id'] === 'adv:checker')[0].props.onClick();
  await flush();
  assert.equal(pending.length, 1);
  pending[0].resolve({ centers: [0.25, 0.25, 0.75, 0.75], radius: 0.05, ratio: 1 });
  await flush();

  // Start Recompute, then change scale before it finishes -> stale reply must be ignored.
  const recompute = () => findAll(tree, (n) => n.props?.['data-control-id'] === 'adv:checker-recompute')[0];
  const p1 = recompute().props.onClick();
  await flush();
  assert.equal(pending.length, 2);
  findAll(tree, (n) => n.type === 'input' && n.props.type === 'range')[0].props.onChange({ target: { valueAsNumber: 0.75 } });
  pending[1].resolve({ report: [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 0.2, 0.01, 5500], fields: { 'red[0]': 1, 'red[1]': 0, 'red[2]': 0, 'green[0]': 0, 'green[1]': 1, 'green[2]': 0, 'blue[0]': 0, 'blue[1]': 0, 'blue[2]': 1 } });
  await p1;
  assert.equal(fieldCalls.length, 0, 'stale measure reply must not call onFields');
  assert.equal(findAll(tree, (n) => n.props?.['data-control-id'] === 'adv:checker-accept')[0].props.disabled, true);

  // Fresh Recompute saves checker-box and enables Accept; Accept sends checker-profile.
  const p2 = recompute().props.onClick();
  await flush();
  assert.equal(pending.length, 3);
  const profileFields = { 'red[0]': 1.1, 'red[1]': 0, 'red[2]': 0, 'green[0]': 0, 'green[1]': 1, 'green[2]': 0, 'blue[0]': 0, 'blue[1]': 0, 'blue[2]': 0.9 };
  pending[2].resolve({ report: [1.0, 1.8, 2.1, 3.2, 1.5, 2.0, 0.1, 0.002, 5600], fields: profileFields });
  await p2;
  assert.equal(fieldCalls.length, 1);
  assert.equal(fieldCalls[0].id, 'checker-box');
  assert.equal(fieldCalls[0].f.checker_box_set, 1);

  const acceptBtn = findAll(tree, (n) => n.props?.['data-control-id'] === 'adv:checker-accept')[0];
  assert.equal(acceptBtn.props.disabled, false);
  acceptBtn.props.onClick();
  assert.equal(fieldCalls.length, 2);
  assert.equal(fieldCalls[1].id, 'checker-profile');
  assert.equal(fieldCalls[1].f['red[0]'], 1.1);
  rerender = null;
});
