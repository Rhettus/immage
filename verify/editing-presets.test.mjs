// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// What a click in Editing Presets does (EditingPresets.tsx): in Edit it applies the preset to the open photo, once; in the
// Library grid it chooses the row and a button applies it; metadata or a lens name is always asked first. Engine-free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const source = new URL('../app/src/EditingPresets.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks; export const Fragment = 'fragment';
  export const useState = (v) => h().state(v); export const useRef = (v) => h().state({ current: v })[0];
  export const useMemo = (f) => f(); export const useEffect = (f) => h().effect(f);`;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === source) return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){return {};}', shortCircuit: true };
    if (spec.startsWith('./')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', source: transformSync(path, withNodeLocales(url, readFileSync(path, 'utf8')), { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
const { EditingPresets } = await import(source);

const PLAIN = { id: 'p', name: 'Vivid', details: 'Saturation', source: 'editing', builtin: true };
const OTHER = { id: 'o', name: 'Soft', details: 'Contrast', source: 'editing', builtin: true };
const MODULE = { id: 'm', name: 'Filmic', details: 'filmic', source: 'module' };
const META = { id: 'c', name: 'Copyright', details: '', source: 'editing', metadata: [{ label: 'Creator', value: 'Me' }] };
const LENS = { id: 'l', name: 'Manual 50', details: 'Lens', source: 'editing', lensName: '50/1.4' };

function mount(props) {
  const slots = [], applied = [];
  let at = 0;
  const p = { entries: [PLAIN, OTHER, MODULE, META, LENS], grid: false, targetCount: 1, targetIdentity: 'a', canCreate: true, open: true,
    presetPick: null, amount: null, onToggle() {}, onCreate() {}, onAmount() {}, onPick() { p.presetPick = null; },
    onApply: (e, ...opts) => applied.push([e.id, ...opts]), ...props };
  const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
  const render = () => {
    globalThis.__hooks = { effect() {}, state(v) {
      const i = at++;
      if (!(i in slots)) slots[i] = typeof v === 'function' ? v() : v;
      return [slots[i], (n) => { slots[i] = typeof n === 'function' ? n(slots[i]) : n; }];
    } };
    at = 0;
    return nodes(EditingPresets(p));
  };
  const button = (match) => render().find((n) => n.type === 'button' && match(n.props))?.props;
  const u = { p, applied,
    row: (name) => button((b) => b['data-preset'] === name),
    click: (name, detail = 1) => u.row(name).onClick({ detail }),
    applyButton: () => button((b) => String(b.className).includes('editing-presets-apply')),
    confirm: () => { const n = render(); const at = n.findIndex((x) => x.type === 'dialog');
      return at < 0 ? null : n.slice(at).find((x) => x.type === 'button' && String(x.props.className).includes('primary')).props; },
    boxes: () => { const n = render(); return n.slice(n.findIndex((x) => x.type === 'dialog')).filter((x) => x.props?.type === 'checkbox').map((x) => x.props); },
  };
  return u;
}

test('nothing is chosen until a row is clicked', () => {
  const u = mount();
  assert.equal(u.row('Vivid')['aria-pressed'], false);
  assert.equal(u.applyButton(), undefined);
});

test('in Edit a click applies the preset at once, with no button and no dialog', () => {
  const u = mount();
  u.click('Vivid');
  assert.deepEqual(u.applied, [['p', false, false, false]]);
  assert.equal(u.row('Vivid')['aria-pressed'], true);
  assert.equal(u.applyButton(), undefined);
  assert.equal(u.confirm(), null);
  u.p.entries.push({ ...MODULE });
  u.click('Filmic');
  assert.deepEqual(u.applied.at(-1), ['m', false, false, false]);
});

test('a double-click applies once', () => {
  const u = mount();
  u.click('Filmic', 1); u.click('Filmic', 2);
  assert.equal(u.applied.length, 1);
});

test('clicking the applied preset again keeps Amount\'s starting edit; another preset applies', () => {
  const u = mount();
  u.click('Vivid');
  u.p.amount = { name: 'Vivid', value: 60 };
  u.click('Vivid');
  assert.equal(u.applied.length, 1);
  u.click('Soft');
  assert.deepEqual(u.applied.map(([id]) => id), ['p', 'o']);
  // undone since: Amount is gone, so the same row applies again
  u.p.amount = null;
  u.click('Soft');
  assert.equal(u.applied.length, 3);
});

test('without an open photo a click applies nothing', () => {
  const u = mount({ targetCount: 0 });
  u.click('Vivid'); u.click('Copyright');
  assert.deepEqual(u.applied, []);
  assert.equal(u.confirm(), null);
});

test('in the grid a click only chooses, and the button applies to the selection', () => {
  const u = mount({ grid: true, targetCount: 3, canCreate: false });
  u.click('Vivid');
  assert.deepEqual(u.applied, []);
  const apply = u.applyButton();
  assert.equal(apply.children, 'Apply to 3 photos');
  apply.onClick();
  assert.deepEqual(u.applied, [['p', false, false, false]]);
  u.p.targetCount = 0;
  assert.equal(u.applyButton().disabled, true);
});

test('metadata is applied only after it is ticked and confirmed', () => {
  const u = mount();
  u.click('Copyright');
  assert.deepEqual(u.applied, []);
  assert.equal(u.confirm().disabled, true, 'a preset of metadata alone has nothing to apply yet');
  u.boxes()[0].onChange({ target: { checked: true } });
  assert.equal(u.confirm().disabled, false);
  u.confirm().onClick();
  assert.deepEqual(u.applied, [['c', false, false, true]]);
  assert.equal(u.confirm(), null, 'the dialog closes');
});

test('a lens name is opted in to, and the photos must still be those the dialog opened for', () => {
  const u = mount({ grid: true, targetCount: 2 });
  u.click('Manual 50');
  assert.equal(u.confirm(), null, 'the grid waits for the button');
  u.applyButton().onClick();
  const [lens, replace] = u.boxes();
  assert.deepEqual([lens.checked, replace.checked, replace.disabled], [false, false, true]);
  u.p.targetIdentity = 'b';
  assert.equal(u.confirm().disabled, true);
  u.confirm().onClick();
  assert.deepEqual(u.applied, []);
  u.p.targetIdentity = 'a';
  u.confirm().onClick();
  assert.deepEqual(u.applied, [['l', false, false, false]], 'the adjustments alone');
});
