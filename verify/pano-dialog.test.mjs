// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for PanoDialog.tsx: persisted projection/crop loading and
// validation, pano_can_merge gating, debounced & cached pano_preview, in-flight
// merge_cancel on projection switch, overlap warning, error/Retry, and Escape.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const timers = new Map();
let nextTid = 1;
globalThis.window = globalThis;
globalThis.setTimeout = (fn, ms) => { const id = nextTid++; timers.set(id, { fn, ms }); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };
const runTimers = () => { for (const [id, { fn }] of [...timers]) { timers.delete(id); fn(); } };

const calls = [];
let invokeHandler = async () => true;
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return invokeHandler(cmd, args);
};

const component = new URL('../app/src/PanoDialog.tsx', import.meta.url).href;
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
    if (spec === './SegmentedControl' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,export function SegmentedControl(p){return {type:"segmented",props:p};}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

const { PanoDialog } = await import(component);
const { settings } = await import('../app/src/settings.ts');

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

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
    tree = nodes(PanoDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    segmented: () => tree.find((n) => n.type?.name === 'SegmentedControl'),
    cropBox: () => tree.find((n) => n.type === 'input' && n.props?.type === 'checkbox'),
    primary: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn primary'),
    modal: () => tree.find((n) => n.props?.role === 'dialog'),
    statuses: () => tree.filter((n) => n.props?.role === 'status').map(textOf),
  };
}

const fakePreview = (projection, used = 3) => ({
  projection,
  used,
  width: 1,
  height: 1,
  crop: [0, 0, 1, 1],
  rgba: 'AAAA',
});

test('debounces and caches pano_preview, warns on partial overlap, and persists projection/crop on Merge', async () => {
  calls.length = 0;
  timers.clear();
  settings.set('immage.panoProjection', 'invalid-value');
  settings.set('immage.panoCrop', 'false');

  invokeHandler = async (cmd, args) => {
    if (cmd === 'pano_can_merge') return true;
    if (cmd === 'pano_preview') return fakePreview(args.projection === 'auto' ? 'spherical' : args.projection, 2);
    return {};
  };

  const ran = [];
  let closed = 0;
  const ui = mount({
    photos: [{ imgid: 1 }, { imgid: 2 }, { imgid: 3 }],
    onRun: (proj, crop) => ran.push([proj, crop]),
    onClose: () => { closed++; },
  });
  await flush();

  // Invalid persisted projection falls back to "auto"; crop loads false
  assert.equal(ui.segmented().props.value, 'auto');
  assert.equal(ui.cropBox().props.checked, false);
  assert.equal(ui.primary().props.disabled, false);

  // Fire 200ms debounce timer -> invokes pano_preview once
  runTimers();
  await flush();
  assert.equal(calls.filter(([c]) => c === 'pano_preview').length, 1);
  // Partial overlap warning shown because used (2) < count (3)
  assert.match(ui.statuses().join('\n'), /2.*3|3.*2/);

  // Switch to cylindrical -> fetches preview; switch back to auto -> served from cache (no 3rd call)
  ui.segmented().props.onChange('cylindrical');
  runTimers();
  await flush();
  assert.equal(calls.filter(([c]) => c === 'pano_preview').length, 2);

  ui.segmented().props.onChange('auto');
  runTimers();
  await flush();
  assert.equal(calls.filter(([c]) => c === 'pano_preview').length, 2, 'cached auto preview must not re-fetch');

  // Toggle crop on, switch to perspective, and click Merge
  ui.cropBox().props.onChange({ target: { checked: true } });
  ui.segmented().props.onChange('perspective');
  ui.primary().props.onClick();

  assert.equal(closed, 1);
  assert.deepEqual(ran, [['perspective', true]]);
  assert.equal(settings.get('immage.panoProjection'), 'perspective');
  assert.equal(settings.get('immage.panoCrop'), 'true');
  ui.unmount();
});

test('cancels in-flight preview when switching projection, supports Retry on error, and gates on pano_can_merge', async () => {
  calls.length = 0;
  timers.clear();
  settings.set('immage.panoProjection', 'spherical');

  let resolvePreview;
  let failNext = false;
  invokeHandler = (cmd) => {
    if (cmd === 'pano_can_merge') return Promise.resolve(true);
    if (cmd === 'pano_preview') {
      if (failNext) return Promise.reject(new Error('not enough overlap'));
      return new Promise((r) => { resolvePreview = r; });
    }
    return Promise.resolve({});
  };

  let closed = 0;
  const ui = mount({
    photos: [{ imgid: 10 }, { imgid: 11 }],
    onRun: () => {},
    onClose: () => { closed++; },
  });
  await flush();
  runTimers();
  await flush();

  // Switching projection while preview is in flight sends merge_cancel for that job
  failNext = true;
  ui.segmented().props.onChange('cylindrical');
  assert.equal(calls.filter(([c]) => c === 'merge_cancel').length, 1);
  resolvePreview(fakePreview('spherical', 2));
  await flush();

  // Second preview fails -> shows error & Retry button; clicking Retry triggers a new pano_preview
  runTimers();
  await flush();
  assert.match(ui.statuses().join('\n'), /not enough overlap/);
  const retryBtn = ui.all().find((n) => n.type === 'button' && textOf(n).toLowerCase().includes('retry'));
  assert.ok(retryBtn, 'expected Retry button on preview error');
  failNext = false;
  retryBtn.props.onClick();
  runTimers();
  await flush();
  assert.equal(calls.filter(([c]) => c === 'pano_preview').length, 3);
  resolvePreview(fakePreview('cylindrical', 2));
  await flush();

  // Escape closes dialog
  let stopped = 0;
  ui.modal().props.onKeyDown({ key: 'Escape', stopPropagation: () => { stopped++; } });
  assert.equal(stopped, 1);
  assert.equal(closed, 1);
  ui.unmount();

  // When pano_can_merge is false, Merge button stays disabled
  invokeHandler = async (cmd) => cmd === 'pano_can_merge' ? false : {};
  const uiDisabled = mount({ photos: [{ imgid: 1 }, { imgid: 2 }], onRun: () => {}, onClose: () => {} });
  await flush();
  assert.equal(uiDisabled.primary().props.disabled, true);
  uiDisabled.unmount();
});
