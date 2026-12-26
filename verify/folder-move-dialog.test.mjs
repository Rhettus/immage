// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for FolderMoveDialog.tsx: instant vs copy mode,
// per-conflict overwrite selection and byte accounting, low-space guard,
// error state, and Escape/backdrop close.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const component = new URL('../app/src/FolderMoveDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>({});export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { FolderMoveDialog } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mount(initialProps) {
  const slots = [];
  let props = initialProps;
  let tree = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const render = () => {
    let i = 0;
    const pending = [];
    globalThis.__hooks = {
      state(init) {
        const idx = i++;
        if (slots[idx] === undefined) slots[idx] = typeof init === 'function' ? init() : init;
        return [slots[idx], (v) => { slots[idx] = typeof v === 'function' ? v(slots[idx]) : v; render(); }];
      },
      ref(init) { const idx = i++; if (slots[idx] === undefined) slots[idx] = { current: init }; return slots[idx]; },
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || !same(prev.deps, deps)) pending.push(() => { prev?.clean?.(); slots[idx] = { deps, clean: fn() }; });
      },
    };
    tree = nodes(FolderMoveDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    button: (cls) => tree.find((n) => n.type === 'button' && n.props?.className === cls),
    checkbox: () => tree.find((n) => n.type === 'input' && n.props?.type === 'checkbox'),
    segments: () => tree.filter((n) => typeof n.type === 'function' && n.type.name === 'SegmentedControl'),
    alerts: () => tree.filter((n) => n.props?.role === 'alert').map(textOf),
    backdrop: () => tree.find((n) => n.props?.className === 'modal-backdrop'),
    rerender(next) { props = next; render(); },
  };
}

const basePlan = (overrides = {}) => ({
  source: '/photos/2025',
  target: '/archive/2025',
  photos: 10,
  files: 14,
  subfolders: 2,
  bytes: 1_000_000,
  free: 5_000_000,
  instant: true,
  network: false,
  merge: false,
  identical: 0,
  links: 0,
  conflicts: [],
  ...overrides,
});

test('instant move switches to copy mode when Keep originals is toggled and confirms with copy flag', () => {
  const confirmed = [];
  const view = mount({
    plan: basePlan({ instant: true, bytes: 2_000_000, free: 1_000_000 }),
    error: null,
    copy: false,
    onClose: () => {},
    onConfirm: (copy, overwrite) => confirmed.push({ copy, overwrite }),
  });

  // Instant move ignores low free space because it is a rename on the same drive.
  assert.equal(view.alerts().length, 0);
  assert.equal(view.button('btn primary').props.disabled, false);

  // Toggling Keep originals turns it into a copy, which now needs 2 MB > 1 MB free.
  view.checkbox().props.onChange({ target: { checked: true } });
  assert.equal(view.alerts().length, 1);
  assert.equal(view.button('btn primary').props.disabled, true);

  // Toggling back re-enables confirm and passes copy=false.
  view.checkbox().props.onChange({ target: { checked: false } });
  assert.equal(view.button('btn primary').props.disabled, false);
  view.button('btn primary').props.onClick();
  assert.deepEqual(confirmed, [{ copy: false, overwrite: [] }]);
});

test('selecting overwrite conflicts adds their bytes, triggers low-space guard, and passes only selected conflicts', () => {
  const c1 = { path: 'a.jpg', bytes: 600_000 };
  const c2 = { path: 'b.jpg', bytes: 900_000 };
  const confirmed = [];
  const view = mount({
    plan: basePlan({ instant: false, bytes: 1_000_000, free: 1_800_000, conflicts: [c1, c2] }),
    error: null,
    copy: false,
    onClose: () => {},
    onConfirm: (copy, overwrite) => confirmed.push({ copy, overwrite }),
  });

  assert.equal(view.segments().length, 2);
  assert.equal(view.alerts().length, 0);
  assert.equal(view.button('btn primary').props.disabled, false);

  // Overwriting c1 brings total to 1.6 MB <= 1.8 MB: still enabled.
  view.segments()[0].props.onChange('overwrite');
  assert.equal(view.alerts().length, 0);
  assert.equal(view.button('btn primary').props.disabled, false);

  // Overwriting c2 as well brings total to 2.5 MB > 1.8 MB: low-space alert disables confirm.
  view.segments()[1].props.onChange('overwrite');
  assert.equal(view.alerts().length, 1);
  assert.equal(view.button('btn primary').props.disabled, true);

  // Switching c2 back to skip re-enables confirm and sends only [c1].
  view.segments()[1].props.onChange('skip');
  assert.equal(view.alerts().length, 0);
  assert.equal(view.button('btn primary').props.disabled, false);
  view.button('btn primary').props.onClick();
  assert.deepEqual(confirmed, [{ copy: false, overwrite: [c1] }]);
});

test('error state disables confirm, and Escape or backdrop click closes the dialog', () => {
  let closed = 0;
  const view = mount({
    plan: null,
    error: 'Destination is inside source',
    copy: false,
    onClose: () => { closed++; },
    onConfirm: () => {},
  });

  assert.deepEqual(view.alerts(), ['Destination is inside source']);
  assert.equal(view.button('btn primary').props.disabled, true);

  let prevented = false;
  let stopped = false;
  view.backdrop().props.onKeyDown({
    key: 'Escape',
    preventDefault: () => { prevented = true; },
    stopPropagation: () => { stopped = true; },
  });
  assert.equal(closed, 1);
  assert.equal(prevented, true);
  assert.equal(stopped, true);

  // Clicking on the backdrop itself closes; clicking a child element does not.
  const bd = view.backdrop();
  bd.props.onPointerDown({ target: bd, currentTarget: bd });
  assert.equal(closed, 2);
  bd.props.onPointerDown({ target: {}, currentTarget: bd });
  assert.equal(closed, 2);
});
