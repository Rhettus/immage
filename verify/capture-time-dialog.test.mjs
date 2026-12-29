// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for CaptureTimeDialog.tsx: eligible filtering, delta/entry
// calculation, 16-char datetime normalization, apply/error/done states, undo
// mode, and Escape/backdrop busy guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const component = new URL('../app/src/CaptureTimeDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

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

const { CaptureTimeDialog } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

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
    tree = nodes(CaptureTimeDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    input: () => tree.find((n) => n.type === 'input' && n.props?.type === 'datetime-local'),
    primary: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn primary'),
    cancel: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn'),
    backdrop: () => tree.find((n) => n.props?.className === 'modal-backdrop'),
    alerts: () => tree.filter((n) => n.props?.role === 'alert').map(textOf),
    statuses: () => tree.filter((n) => n.props?.role === 'status').map(textOf),
  };
}

const photo = (imgid, filename, datetime) => ({ imgid, filename, exif: { datetime } });

test('filters invalid targets, validates delta, preserves relative timing, and shows Done after apply', async () => {
  const ref = photo(1, 'A.RAF', '2025:06:15 10:00:00');
  const p2 = photo(2, 'B.RAF', '2025:06:15 10:15:30');
  const bad = photo(3, 'C.RAF', 'not-a-date');

  const applied = [];
  const ui = mount({
    targets: [ref, p2, bad],
    reference: ref,
    onApply: async (entries) => { applied.push(entries); return 'Adjusted 2 photos'; },
    onClose: () => {},
  });

  // Unchanged time disables primary button; skipped notice mentions 1 skipped
  assert.equal(ui.input().props.value, '2025-06-15T10:00:00');
  assert.equal(ui.primary().props.disabled, true);
  assert.match(ui.all().filter((n) => n.type === 'p').map(textOf).join('\n'), /\b1\b/);

  // Invalid date string keeps primary disabled
  ui.input().props.onChange({ target: { value: 'invalid' } });
  assert.equal(ui.primary().props.disabled, true);

  // 16-char datetime-local (missing seconds) normalizes with ":00" and shifts both photos by +1h
  ui.input().props.onChange({ target: { value: '2025-06-15T11:00' } });
  assert.equal(ui.input().props.value, '2025-06-15T11:00:00');
  assert.equal(ui.primary().props.disabled, false);

  ui.primary().props.onClick();
  await flush();

  assert.deepEqual(applied, [[
    { imgid: 1, before: '2025:06:15 10:00:00', after: '2025:06:15 11:00:00.000' },
    { imgid: 2, before: '2025:06:15 10:15:30', after: '2025:06:15 11:15:30.000' },
  ]]);
  assert.equal(ui.primary(), undefined, 'primary hides after result');
  assert.deepEqual(ui.statuses(), ['Adjusted 2 photos']);
  assert.match(textOf(ui.cancel()), /done/i);
  ui.unmount();
});

test('shows error on apply failure, clears on edit, and guards Escape/backdrop while busy', async () => {
  const ref = photo(1, 'A.RAF', '2025:06:15 10:00:00');
  let rejectApply;
  let closed = 0;
  const ui = mount({
    targets: [ref],
    reference: ref,
    onApply: () => new Promise((_, rej) => { rejectApply = rej; }),
    onClose: () => { closed++; },
  });

  ui.input().props.onChange({ target: { value: '2025-06-15T12:00:00' } });
  ui.primary().props.onClick();

  // While busy, Escape and backdrop click do not close
  ui.backdrop().props.onKeyDown({ key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
  ui.backdrop().props.onPointerDown({ target: ui.backdrop(), currentTarget: ui.backdrop() });
  assert.equal(closed, 0);

  rejectApply(new Error('sidecar read-only'));
  await flush();
  assert.match(ui.alerts().join('\n'), /sidecar read-only/);

  // Editing input clears error; Escape now closes
  ui.input().props.onChange({ target: { value: '2025-06-15T13:00:00' } });
  assert.deepEqual(ui.alerts(), []);
  ui.backdrop().props.onKeyDown({ key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} });
  assert.equal(closed, 1);
  ui.unmount();
});

test('undo mode omits datetime input and applies undo entries directly', async () => {
  const ref = photo(1, 'A.RAF', '2025:06:15 11:00:00');
  const undoEntries = [{ imgid: 1, before: '2025:06:15 11:00:00', after: '2025:06:15 10:00:00' }];
  const applied = [];
  const ui = mount({
    targets: [ref],
    reference: ref,
    undo: undoEntries,
    onApply: async (entries) => { applied.push(entries); return 'Restored'; },
    onClose: () => {},
  });

  assert.equal(ui.input(), undefined);
  assert.equal(ui.primary().props.disabled, false);
  ui.primary().props.onClick();
  await flush();
  assert.deepEqual(applied, [undoEntries]);
  assert.deepEqual(ui.statuses(), ['Restored']);
  ui.unmount();
});
