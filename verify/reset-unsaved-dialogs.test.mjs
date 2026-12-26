// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for ResetPhotosDialog.tsx and UnsavedPhotoDialog.tsx:
// modal lifecycle (showModal/close/focus), sidecar & skipConfirmation options,
// onCancel interception, and Leave/Stay answer routing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

await import('./load-app-ts.mjs');

const appSrc = new URL('../app/src/', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL?.startsWith(appSrc)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=async()=>({});export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

const { ResetPhotosDialog } = await import('../app/src/ResetPhotosDialog.tsx');
const { UnsavedPhotoDialog } = await import('../app/src/UnsavedPhotoDialog.tsx');

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mount(Component, props) {
  const slots = [];
  let tree = [];
  const dialogEl = { shown: 0, closed: 0, showModal() { this.shown++; }, close() { this.closed++; } };
  const focusBtn = { focused: 0, focus() { this.focused++; } };
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const render = () => {
    let i = 0;
    const pending = [];
    globalThis.__hooks = {
      state(init) {
        const idx = i++;
        if (slots[idx] === undefined) slots[idx] = typeof init === 'function' ? init() : init;
        return [slots[idx], (v) => {
          const next = typeof v === 'function' ? v(slots[idx]) : v;
          if (Object.is(next, slots[idx])) return;
          slots[idx] = next;
          render();
        }];
      },
      ref(init) { const idx = i++; if (slots[idx] === undefined) slots[idx] = { current: init }; return slots[idx]; },
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || deps === undefined || !same(prev.deps, deps)) {
          pending.push(() => { prev?.clean?.(); const rec = { deps, clean: undefined }; slots[idx] = rec; rec.clean = fn(); });
        }
      },
    };
    tree = nodes(Component(props));
    for (const n of tree) {
      if (n.type === 'dialog' && n.props?.ref) n.props.ref.current = dialogEl;
      if (n.type === 'button' && n.props?.ref) n.props.ref.current = focusBtn;
    }
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    dialogEl,
    focusBtn,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    dialog: () => tree.find((n) => n.type === 'dialog'),
    checkboxes: () => tree.filter((n) => n.type === 'input' && n.props?.type === 'checkbox'),
    dangerBtn: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn danger'),
    cancelBtn: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn'),
  };
}

test('ResetPhotosDialog handles sidecar options, skipConfirmation, onCancel, and modal cleanup', () => {
  const confirmed = [];
  let closed = 0;

  // Single photo with sidecar available
  const ui = mount(ResetPhotosDialog, {
    count: 3,
    sidecar: true,
    onClose: () => { closed++; },
    onConfirm: (skip, del) => confirmed.push([skip, del]),
  });
  assert.equal(ui.dialogEl.shown, 1);
  assert.equal(ui.focusBtn.focused, 1);
  assert.equal(ui.checkboxes().length, 2);
  assert.equal(ui.checkboxes()[0].props.disabled, false);
  assert.equal(ui.checkboxes()[0].props.checked, false);

  const noteBefore = textOf(ui.all().find((n) => n.props?.id === 'reset-photos-sidecar'));
  ui.checkboxes()[0].props.onChange({ target: { checked: true } });
  const noteAfter = textOf(ui.all().find((n) => n.props?.id === 'reset-photos-sidecar'));
  assert.notEqual(noteBefore, noteAfter, 'sidecar live note must change when deleteSidecar toggles');

  ui.checkboxes()[1].props.onChange({ target: { checked: true } });
  ui.dangerBtn().props.onClick();
  assert.deepEqual(confirmed, [[true, true]]);

  let prevented = 0;
  ui.dialog().props.onCancel({ preventDefault: () => { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(closed, 1);
  ui.unmount();
  assert.equal(ui.dialogEl.closed, 1);

  // Sidecar unavailable disables the sidecar checkbox; count undefined omits it entirely
  const uiNoSidecar = mount(ResetPhotosDialog, { count: 1, sidecar: false, onClose: () => {}, onConfirm: () => {} });
  assert.equal(uiNoSidecar.checkboxes()[0].props.disabled, true);
  uiNoSidecar.unmount();

  const uiResetAll = mount(ResetPhotosDialog, { onClose: () => {}, onConfirm: () => {} });
  assert.equal(uiResetAll.checkboxes().length, 1, 'count=undefined omits sidecar checkbox');
  uiResetAll.unmount();
});

test('UnsavedPhotoDialog shows name/error, focuses Stay, and maps Leave/Stay/onCancel to answer()', () => {
  const answers = [];
  const ui = mount(UnsavedPhotoDialog, {
    name: 'DSC0001.ARW',
    error: 'Disk full',
    answer: (leave) => answers.push(leave),
  });

  assert.equal(ui.dialogEl.shown, 1);
  assert.equal(ui.focusBtn.focused, 1);
  const body = ui.all().filter((n) => n.type === 'p').map(textOf).join('\n');
  assert.match(body, /DSC0001\.ARW/);
  assert.match(body, /Disk full/);

  ui.dangerBtn().props.onClick();
  ui.cancelBtn().props.onClick();
  let prevented = 0;
  ui.dialog().props.onCancel({ preventDefault: () => { prevented++; } });
  assert.equal(prevented, 1);
  assert.deepEqual(answers, [true, false, false]);

  ui.unmount();
  assert.equal(ui.dialogEl.closed, 1);
});
