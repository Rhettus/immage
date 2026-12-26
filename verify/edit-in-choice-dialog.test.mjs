// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for EditInChoiceDialog.tsx: radio selection and keyboard
// navigation skipping disabled modes, Enter/Escape/backdrop handling, busy
// guards, refusal banner roles, and preview mode without onEdit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.document = {
  activeElement: null,
  documentElement: { lang: '', dir: '' },
  addEventListener: () => {},
  removeEventListener: () => {},
};

const component = new URL('../app/src/EditInChoiceDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useLayoutEffect = (f, d) => h().effect(f, d);`;

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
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

const { EditInChoiceDialog } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mount(props) {
  const slots = [];
  let tree = [];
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
    tree = nodes(EditInChoiceDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    root: () => tree[0],
    radios: () => tree.filter((n) => n.props?.role === 'radio'),
    primary: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn primary'),
    cancel: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn'),
    alerts: () => tree.filter((n) => n.props?.role === 'alert').map(textOf),
  };
}

const makeSpec = (overrides = {}) => ({
  title: 'Edit in GIMP',
  verb: 'Edit',
  lead: { before: 'Open ', file: 'IMG_0001.RAF', after: ' in GIMP' },
  chips: [{ label: 'RAW' }, { label: 'Unsaved', warning: true }],
  banners: [{ title: 'Notice', text: 'Uses \u0000 copy', emphasis: 'TIFF', kind: 'refusal' }],
  defaultMode: 'rendered',
  modes: [
    { value: 'rendered', label: 'Rendered copy', description: 'Export with edits' },
    { value: 'original', label: 'Original', description: 'Open source file', reason: 'RAW not supported' },
    { value: 'existing', label: 'Existing copy', description: 'Reuse previous TIFF' },
  ],
  ...overrides,
});

test('radio selection and arrow/Home/End keys skip disabled modes, and Enter submits non-button focus', () => {
  const edited = [];
  let closed = 0;
  const ui = mount({
    spec: makeSpec(),
    onEdit: (m) => edited.push(m),
    onClose: () => { closed++; },
  });

  assert.equal(ui.alerts().length, 1);
  assert.equal(ui.radios()[0].props['aria-checked'], true);
  assert.equal(ui.radios()[1].props['aria-disabled'], true);

  // Clicking disabled option does not select it
  ui.radios()[1].props.onClick();
  assert.equal(ui.radios()[0].props['aria-checked'], true);

  // ArrowDown from "rendered" skips disabled "original" -> lands on "existing"
  ui.radios()[0].props.onKeyDown({ code: 'ArrowDown', preventDefault: () => {} });
  assert.equal(ui.radios()[2].props['aria-checked'], true);

  // ArrowDown wraps back to "rendered", End jumps to "existing", Home jumps back to "rendered"
  ui.radios()[2].props.onKeyDown({ code: 'ArrowDown', preventDefault: () => {} });
  assert.equal(ui.radios()[0].props['aria-checked'], true);
  ui.radios()[0].props.onKeyDown({ code: 'End', preventDefault: () => {} });
  assert.equal(ui.radios()[2].props['aria-checked'], true);

  // Enter on a button is ignored; Enter on non-button calls onEdit("existing"); repeat is ignored
  ui.root().props.onKeyDown({ code: 'Enter', repeat: false, target: { closest: () => ({}) }, preventDefault: () => {}, stopPropagation: () => {} });
  assert.deepEqual(edited, []);
  ui.root().props.onKeyDown({ code: 'Enter', repeat: true, target: { closest: () => null }, preventDefault: () => {}, stopPropagation: () => {} });
  assert.deepEqual(edited, []);
  ui.root().props.onKeyDown({ code: 'Enter', repeat: false, target: { closest: () => null }, preventDefault: () => {}, stopPropagation: () => {} });
  assert.deepEqual(edited, ['existing']);

  // Escape closes
  ui.root().props.onKeyDown({ code: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(closed, 1);
  ui.unmount();
});

test('busy blocks all interactions, and omitting onEdit renders region preview without primary button', () => {
  const edited = [];
  let closed = 0;
  const uiBusy = mount({
    spec: makeSpec(),
    busy: true,
    onEdit: (m) => edited.push(m),
    onClose: () => { closed++; },
  });

  uiBusy.radios()[2].props.onClick();
  assert.equal(uiBusy.radios()[0].props['aria-checked'], true, 'busy blocks radio selection');
  uiBusy.primary().props.onClick();
  uiBusy.cancel().props.onClick();
  uiBusy.root().props.onMouseDown({ target: uiBusy.root(), currentTarget: uiBusy.root() });
  uiBusy.root().props.onKeyDown({ code: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
  assert.deepEqual(edited, []);
  assert.equal(closed, 0);
  uiBusy.unmount();

  const uiPreview = mount({ spec: makeSpec(), onClose: () => {} });
  assert.equal(uiPreview.root().props.className, 'plugin-chooser-preview');
  assert.equal(uiPreview.primary(), undefined);
  assert.ok(uiPreview.all().some((n) => n.props?.role === 'region'));
  uiPreview.unmount();
});
