// SPDX-License-Identifier: GPL-3.0-or-later
// StopWorkDialog and QuitDialog: delayed show, immediate failed view,
// 500ms double-click guard, Escape/onCancel/onClose handling, and focus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

let nowMs = 1000;
let timers = [];
globalThis.window ??= globalThis;
window.setTimeout = (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; };
window.clearTimeout = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
globalThis.performance = { now: () => nowMs };
globalThis.document ??= { body: { nodeType: 1 }, activeElement: null, documentElement: { lang: '', dir: '' } };

let slots = [], cursor = 0, rerender = null, pendingEffects = [];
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
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    return next(url, ctx);
  },
});
globalThis.__react = reactStub;

const { StopWorkDialog, QuitDialog } = await import('../app/src/QuitDialog.tsx');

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

function mount(Comp, initialProps) {
  slots = [];
  timers = [];
  let props = initialProps, tree = null;
  const dialogEl = { open: false, shown: 0, closed: 0, showModal() { this.open = true; this.shown++; }, close() { this.open = false; this.closed++; } };
  const keepEl = { focused: 0, focus() { this.focused++; } };
  const render = () => {
    cursor = 0;
    pendingEffects = [];
    tree = Comp(props);
    for (const n of findAll(tree, (x) => x.props?.ref)) {
      if (n.type === 'dialog') n.props.ref.current = dialogEl;
      if (n.type === 'button') n.props.ref.current = keepEl;
    }
    const effects = pendingEffects;
    pendingEffects = [];
    for (const run of effects) run();
    return tree;
  };
  rerender = render;
  render();
  return {
    get tree() { return tree; },
    dialogEl,
    keepEl,
    setProps(p) { props = p; render(); },
    unmount() { for (const s of slots) s?.clean?.(); rerender = null; },
  };
}

test('StopWorkDialog lists running work, focuses Keep, and routes cancel/anyway answers', () => {
  const answers = [];
  const m = mount(StopWorkDialog, { work: ['Exporting 5 photos', 'Auto Cull'], answer: (go) => answers.push(go) });
  assert.equal(m.dialogEl.shown, 1);
  assert.equal(m.keepEl.focused, 1);
  const notes = findAll(m.tree, (n) => n.props?.className === 'note-plain').map(textOf);
  assert.deepEqual(notes, ['Exporting 5 photos', 'Auto Cull']);

  // onCancel prevents default and answers false.
  let prevented = false;
  m.tree.props.onCancel({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(answers, [false]);

  // Anyway answers true; unmount closes dialog.
  findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn danger')[0].props.onClick();
  assert.deepEqual(answers, [false, true]);
  m.unmount();
  assert.equal(m.dialogEl.closed, 1);
});

test('QuitDialog delays non-failed view by 1000ms, guards Anyway for 500ms, and re-opens on stray close', () => {
  nowMs = 1000;
  let anyway = 0, keep = 0;
  const m = mount(QuitDialog, { view: { why: 'saving' }, name: 'IMG_1.ORF', onAnyway: () => { anyway++; }, onKeep: () => { keep++; } });
  assert.equal(m.tree, null, 'non-failed quit stays hidden before 1000ms');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 1000);

  // Timer fires -> dialog appears; Escape does NOT call onKeep when not failed.
  nowMs = 2000;
  timers[0].fn();
  assert.ok(m.tree);
  assert.equal(m.dialogEl.shown, 1);
  m.tree.props.onKeyDown({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.equal(keep, 0);

  // Stray close while still quitting re-opens the modal (WebView2 double-Escape guard).
  m.dialogEl.open = false;
  m.tree.props.onClose();
  assert.equal(m.dialogEl.open, true);
  assert.equal(m.dialogEl.shown, 2);

  // Anyway within 500ms is ignored; after 500ms it fires.
  const anywayBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn danger')[0];
  nowMs = 2400;
  anywayBtn().props.onClick();
  assert.equal(anyway, 0);
  nowMs = 2600;
  anywayBtn().props.onClick();
  assert.equal(anyway, 1);
  m.unmount();
});

test('QuitDialog shows failed view immediately, focuses Keep, and routes Escape to onKeep', () => {
  nowMs = 5000;
  let anyway = 0, keep = 0;
  const m = mount(QuitDialog, { view: { why: 'failed', error: 'disk full' }, name: 'IMG_2.ORF', onAnyway: () => { anyway++; }, onKeep: () => { keep++; } });
  assert.ok(m.tree);
  assert.equal(m.keepEl.focused, 1);
  assert.match(textOf(m.tree), /disk full/);
  assert.match(textOf(m.tree), /IMG_2\.ORF/);

  m.tree.props.onKeyDown({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.equal(keep, 1);
  nowMs = 5600;
  findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn danger')[0].props.onClick();
  assert.equal(anyway, 1);
  m.unmount();
});
