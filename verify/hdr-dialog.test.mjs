// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for HdrDialog.tsx: persisted align preference, hdr_can_align
// capability gating, run persistence/effective-align logic, and close guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

let canAlignReply = async () => true;
globalThis.__invoke = async (cmd) => cmd === 'hdr_can_align' ? canAlignReply() : {};

const component = new URL('../app/src/HdrDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === './useDialogFocus' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,export const useDialogFocus=()=>({current:null});', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

const { HdrDialog } = await import(component);
const { settings } = await import('../app/src/settings.ts');

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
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
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || deps === undefined || !same(prev.deps, deps)) {
          pending.push(() => { prev?.clean?.(); const rec = { deps, clean: undefined }; slots[idx] = rec; rec.clean = fn(); });
        }
      },
    };
    tree = nodes(HdrDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    checkbox: () => tree.find((n) => n.type === 'input' && n.props?.type === 'checkbox'),
    primary: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn primary'),
    cancel: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn'),
    backdrop: () => tree.find((n) => n.props?.className === 'modal-backdrop'),
  };
}

test('loads persisted align setting, enables checkbox when hdr_can_align succeeds, and saves on Merge', async () => {
  settings.set('immage.hdrAlign', 'true');
  canAlignReply = async () => true;

  const events = [];
  const ui = mount({
    count: 3,
    onRun: (align) => events.push(['run', align]),
    onClose: () => events.push(['close']),
  });
  await flush();

  assert.equal(ui.checkbox().props.disabled, false);
  assert.equal(ui.checkbox().props.checked, true);

  // Uncheck and merge -> persists "false", closes before onRun(false)
  ui.checkbox().props.onChange({ target: { checked: false } });
  assert.equal(ui.checkbox().props.checked, false);
  ui.primary().props.onClick();

  assert.equal(settings.get('immage.hdrAlign'), 'false');
  assert.deepEqual(events, [['close'], ['run', false]]);
});

test('disables alignment when hdr_can_align is false or fails, and passes align=false even if setting was true', async () => {
  settings.set('immage.hdrAlign', 'true');
  canAlignReply = async () => { throw new Error('no opencv'); };

  const ran = [];
  let closed = 0;
  const ui = mount({
    count: 2,
    onRun: (align) => ran.push(align),
    onClose: () => { closed++; },
  });
  await flush();

  assert.equal(ui.checkbox().props.disabled, true);
  assert.equal(ui.checkbox().props.checked, false);
  ui.primary().props.onClick();
  assert.deepEqual(ran, [false]);
  assert.equal(closed, 1);

  // Backdrop click on self closes; click on child does not
  const bd = ui.backdrop();
  bd.props.onPointerDown({ target: {}, currentTarget: bd });
  assert.equal(closed, 1);
  bd.props.onPointerDown({ target: bd, currentTarget: bd });
  assert.equal(closed, 2);
});
