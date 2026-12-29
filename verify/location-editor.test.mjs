// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for LocationEditor.tsx: coordinate parser boundaries and
// separators, single-photo meta load/save/remove/Enter, batch shared/mixed
// behavior, and remote-photo read-only guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.requestAnimationFrame = () => 1;
globalThis.document = {
  activeElement: null,
  documentElement: { lang: '', dir: '' },
  createElement: () => ({ className: '', parentElement: null, remove() {} }),
  querySelector: () => null,
};

const calls = [];
let invokeHandler = async () => ({ image: {} });
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return invokeHandler(cmd, args);
};

const component = new URL('../app/src/LocationEditor.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useCallback = (f, d) => h().memo(() => f, d);
  export const useEffect = (f, d) => h().effect(f, d);
  export const useLayoutEffect = (f, d) => h().effect(f, d);`;

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === 'react-dom') return { url: 'data:text/javascript,export const createPortal=(c)=>c;', shortCircuit: true };
    if (spec === 'leaflet') return { url: 'data:text/javascript,export default {divIcon:()=>({}),map:()=>({}),GridLayer:{extend:()=>function(){}},setOptions:()=>{},marker:()=>({})};', shortCircuit: true };
    if (spec === 'leaflet/dist/leaflet.css') return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-opener') return { url: 'data:text/javascript,export const openUrl=async()=>{};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

const { LocationEditor } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function mount(initialProps) {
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
      memo(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (prev && same(prev.deps, deps)) return prev.value;
        const value = fn();
        slots[idx] = { deps, value };
        return value;
      },
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || deps === undefined || !same(prev.deps, deps)) {
          pending.push(() => { prev?.clean?.(); const rec = { deps, clean: undefined }; slots[idx] = rec; rec.clean = fn(); });
        }
      },
    };
    tree = nodes(LocationEditor(initialProps));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    input: () => tree.find((n) => n.type === 'input' && n.props?.className === 'field'),
    applyBtn: () => tree.filter((n) => n.type === 'button')[0],
    removeBtn: () => tree.filter((n) => n.type === 'button')[1],
    mapBtn: () => tree.filter((n) => n.type === 'button')[2],
    errors: () => tree.filter((n) => n.props?.className === 'location-error').map(textOf),
  };
}

test('coordinate parser accepts valid separators/bounds and rejects malformed or out-of-range input', async () => {
  calls.length = 0;
  invokeHandler = async () => ({ image: { location: null } });

  const ui = mount({ image: { imgid: 1, remote: false }, onSaved: () => {} });
  await flush();

  for (const good of ['37.7749, -122.4194', '-90;180', '+0.5   -.25', '0, 0', '45.5, 12.']) {
    ui.input().props.onChange({ target: { value: good } });
    assert.equal(ui.applyBtn().props.disabled, false, `expected valid coordinates: ${good}`);
    assert.equal(ui.errors().length, 0, `expected no error for: ${good}`);
  }

  for (const bad of ['90.0001, 0', '0, -180.0001', '12.3', '1, 2, 3', '0x10, 20', '1e2, 10', 'NaN, 0', 'abc, def']) {
    ui.input().props.onChange({ target: { value: bad } });
    assert.equal(ui.applyBtn().props.disabled, true, `expected invalid coordinates: ${bad}`);
    assert.equal(ui.errors().length, 1, `expected invalid message for: ${bad}`);
  }
  ui.unmount();
});

test('single-photo mode loads saved location, saves on Enter/Apply, and removes location', async () => {
  calls.length = 0;
  invokeHandler = async (cmd) => {
    if (cmd === 'meta') return { image: { location: { latitude: 46.5, longitude: 7.9 } } };
    return {};
  };

  const saved = [];
  const ui = mount({ image: { imgid: 12, remote: false }, onSaved: (loc) => saved.push(loc) });
  await flush();

  assert.equal(ui.input().props.value, '46.5, 7.9');
  assert.equal(ui.removeBtn().props.disabled, false);

  // Save new coordinates via Enter
  ui.input().props.onChange({ target: { value: '48.8566; 2.3522' } });
  ui.input().props.onKeyDown({ key: 'Enter' });
  await flush();
  assert.deepEqual(saved[0], { latitude: 48.8566, longitude: 2.3522 });
  const setCall = calls.find(([c]) => c === 'meta_set');
  assert.deepEqual(setCall[1], { imgid: 12, fields: { location: { latitude: 48.8566, longitude: 2.3522 } } });

  // Remove location
  ui.removeBtn().props.onClick();
  await flush();
  assert.equal(saved[1], null);
  assert.equal(ui.input().props.value, '');
  assert.equal(ui.removeBtn().props.disabled, true);
  ui.unmount();
});

test('batch mode skips meta fetch, shows Mixed placeholder, and routes Apply/Remove to onBatchSave', async () => {
  calls.length = 0;
  const batchSaved = [];
  const p1 = { imgid: 1, location: { latitude: 10, longitude: 20 } };
  const p2 = { imgid: 2, location: null };

  const ui = mount({
    image: p1,
    batch: [p1, p2],
    onSaved: () => { throw new Error('single onSaved must not run in batch mode'); },
    onBatchSave: (loc) => batchSaved.push(loc),
  });
  await flush();

  assert.equal(calls.filter(([c]) => c === 'meta').length, 0, 'batch mode should not fetch single meta');
  assert.equal(ui.input().props.value, '');
  assert.match(ui.input().props.placeholder, /mixed/i);
  assert.equal(ui.removeBtn().props.disabled, false, 'Remove enabled when at least one photo has a location');

  ui.input().props.onChange({ target: { value: '35.6762, 139.6503' } });
  ui.applyBtn().props.onClick();
  ui.removeBtn().props.onClick();
  assert.deepEqual(batchSaved, [{ latitude: 35.6762, longitude: 139.6503 }, null]);
  ui.unmount();
});

test('remote photo disables editing controls and displays local-only notice', async () => {
  calls.length = 0;
  invokeHandler = async () => ({ image: { location: { latitude: 1, longitude: 2 } } });

  const ui = mount({ image: { imgid: 5, remote: true }, onSaved: () => {} });
  await flush();

  assert.equal(ui.input().props.disabled, true);
  assert.equal(ui.applyBtn().props.disabled, true);
  assert.equal(ui.removeBtn().props.disabled, true);
  assert.equal(ui.mapBtn().props.disabled, true);
  const body = ui.all().filter((n) => n.type === 'p').map(textOf).join('\n');
  assert.ok(body.length > 0, 'expected local-only notice for remote photo');
  ui.unmount();
});
