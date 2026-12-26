// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for ImmichPrefs.tsx (persist, schedule, keyToSend, forget,
// runTest, save failure, URL/cert change requiring a new key, flush on unmount).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, configurable: true });
const timers = new Map();
let nextTid = 1;
globalThis.window = {
  setTimeout: (fn) => { const id = nextTid++; timers.set(id, fn); return id; },
  clearTimeout: (id) => { timers.delete(id); },
};
function runTimers() {
  for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
}

const component = new URL('../app/src/ImmichPrefs.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

globalThis.__api = {};
globalThis.__invoke = async () => null;
globalThis.__reloaded = 0;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-dialog') return { url: 'data:text/javascript,export const open=async()=>null;', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api=new Proxy({},{get:(_,k)=>(...a)=>globalThis.__api[k](...a)});', shortCircuit: true };
    if (spec === '@immporter/importTexts') return { url: new URL('../immporter/src/importTexts.ts', import.meta.url).href, shortCircuit: true };
    if (spec === '@immporter/embed') return { url: 'data:text/javascript,export const reloadImmich=()=>{globalThis.__reloaded++;};', shortCircuit: true };
    if (spec === '@immporter/immich-form') {
      const mod = `
        export const EMPTY = { enabled: false, url: '', acceptInvalidCerts: false, matchPath: false, pathPrefix: '' };
        export const insecureRemote = (u) => /^http:\\/\\/(?!localhost|127\\.0\\.0\\.1)/i.test(u.trim());
        export const serverChanged = (a, b) => {
          const norm = (s) => { try { const u = new URL(s.trim()); return u.origin.toLowerCase(); } catch { return s.trim().toLowerCase(); } };
          return !!a.trim() && norm(a) !== norm(b);
        };
        export const suggestPrefix = () => null;
      `;
      return { url: 'data:text/javascript,' + encodeURIComponent(mod), shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { ImmichPrefs } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mount() {
  const slots = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  let tree = [];
  const render = () => {
    let at = 0;
    const effects = [];
    globalThis.__hooks = {
      state(init) {
        const i = at++;
        if (!(i in slots)) slots[i] = { v: typeof init === 'function' ? init() : init };
        return [slots[i].v, (n) => { slots[i].v = typeof n === 'function' ? n(slots[i].v) : n; }];
      },
      ref(init) {
        const i = at++;
        if (!(i in slots)) slots[i] = { current: init };
        return slots[i];
      },
      effect(f, d) {
        const i = at++;
        if (!slots[i] || !d || !same(slots[i].d, d)) {
          effects.push(() => { slots[i]?.off?.(); slots[i] = { d, off: f() }; });
        }
      },
    };
    tree = nodes(ImmichPrefs());
    for (const run of effects) run();
    return tree;
  };
  const unmount = () => {
    for (const s of slots) if (s && typeof s.off === 'function') s.off();
  };
  const findRow = (id) => tree.find((n) => n.props?.id === id);
  const statusEl = () => tree.find((n) => typeof n.props?.className === 'string' && n.props.className.includes('prefs-status'));
  const buttons = () => tree.filter((n) => n.type === 'button');
  const inputs = () => tree.filter((n) => n.type === 'input');
  return { render, unmount, findRow, statusEl, buttons, inputs, tree: () => tree };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function baseApi(overrides = {}) {
  const saved = [];
  const tested = [];
  let forgot = 0;
  globalThis.__reloaded = 0;
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'immich_export_check') return [];
    if (cmd === 'immich_browse_check') return [];
    return null;
  };
  globalThis.__api = {
    async getImmichSettings() {
      return {
        enabled: true, url: 'https://a.example.com', acceptInvalidCerts: false,
        matchPath: false, pathPrefix: '', hasKey: true, requiredPermission: 'asset.read',
      };
    },
    async getSettings() { return null; },
    async examplePath() { return { path: '2026/01/IMG.JPG' }; },
    async saveImmichSettings(form, key) { saved.push({ form, key }); },
    async testImmich(form, key) { tested.push({ form, key }); return { ok: true, version: '1.120.0', hasAssetRead: true, keyName: 'immage' }; },
    async forgetImmichKey() { forgot++; },
    ...overrides,
  };
  return { saved, tested, get forgot() { return forgot; } };
}

test('URL or cert change with stored key blocks save until a new key is entered, then persists and reloads', async () => {
  timers.clear();
  const rec = baseApi();
  const u = mount();
  u.render();
  await flush();
  u.render();

  // Change URL to a different origin -> must NOT schedule save, asks for new key, disables Test
  const urlInput = u.inputs().find((n) => n.props.placeholder === 'https://photos.example.com');
  urlInput.props.onChange({ target: { value: 'https://b.example.com' } });
  u.render();
  runTimers();
  await flush();
  assert.equal(rec.saved.length, 0, 'must not save new server without its key');
  assert.match(textOf(u.statusEl()), /API key/i);
  const testBtn = u.buttons().find((b) => textOf(b).includes('Test'));
  assert.equal(testBtn.props.disabled, true, 'Test is disabled until new key is entered');

  // Enter a new key -> schedules debounced save -> persists with new key and reloads embed
  const keyInput = u.inputs().find((n) => n.props.type === 'password');
  assert.ok(keyInput, 'password input shown when key is required');
  keyInput.props.onChange({ target: { value: 'secret-b' } });
  u.render();
  runTimers();
  await flush();
  u.render();
  assert.equal(rec.saved.length, 1);
  assert.equal(rec.saved[0].form.url, 'https://b.example.com');
  assert.equal(rec.saved[0].key, 'secret-b');
  assert.equal(globalThis.__reloaded, 1);
  assert.equal(u.statusEl()?.props.className.includes('warn'), false);
  u.unmount();
});

test('persist failure shows warning message; unmount flushes pending edit', async () => {
  timers.clear();
  let failOnce = true;
  const rec = baseApi({
    async saveImmichSettings(form, key) {
      rec.saved.push({ form, key });
      if (failOnce) { failOnce = false; throw 'keyring locked'; }
    },
  });
  const u = mount();
  u.render();
  await flush();
  u.render();

  // Toggle enabled -> triggers save -> fails -> shows warning status
  const useRow = u.findRow('Use Immich');
  useRow.props.children.props.onChange(false);
  u.render();
  runTimers();
  await flush();
  u.render();
  assert.equal(rec.saved.length, 1);
  assert.equal(u.statusEl()?.props.className.includes('warn'), true);
  assert.match(textOf(u.statusEl()), /keyring locked/);

  // Another edit left pending when component unmounts -> flushed on unmount
  u.findRow('Use Immich').props.children.props.onChange(true);
  u.render();
  assert.equal(rec.saved.length, 1);
  u.unmount();
  await flush();
  assert.equal(rec.saved.length, 2, 'pending edit flushed on unmount');
});

test('runTest flushes pending save first, reports export/browse missing permissions, and forget removes key', async () => {
  timers.clear();
  const rec = baseApi();
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'immich_export_check') return ['asset.upload'];
    if (cmd === 'immich_browse_check') return ['album.read'];
    return null;
  };
  const u = mount();
  u.render();
  await flush();
  u.render();

  // Queue a change, then click Test immediately -> must persist before testing
  u.findRow('Use Immich').props.children.props.onChange(false);
  u.render();
  const testBtn = u.buttons().find((b) => textOf(b).includes('Test'));
  await testBtn.props.onClick();
  await flush();
  u.render();
  assert.equal(rec.saved.length, 1, 'pending edit saved before test');
  assert.equal(rec.tested.length, 1);
  const connText = textOf(u.findRow('Connection').props.hint);
  assert.match(connText, /1\.120\.0/);
  assert.match(connText, /asset\.upload/);
  assert.match(connText, /album\.read/);

  // Forget key -> calls forgetImmichKey and switches back to key input
  const forgetBtn = u.buttons().find((b) => /Forget/i.test(textOf(b)));
  assert.ok(forgetBtn);
  await forgetBtn.props.onClick();
  u.render();
  assert.equal(rec.forgot, 1);
  assert.ok(u.inputs().some((n) => n.props.type === 'password'), 'key input reappears after forget');
  u.unmount();
});

test('a key typed for one server is never saved for, or sent to, another', async () => {
  timers.clear();
  const saved = [];
  globalThis.__api = {
    async getImmichSettings() { return { enabled: true, url: 'https://a.example.com', acceptInvalidCerts: false, matchPath: false, pathPrefix: '', hasKey: false, requiredPermission: 'asset.read' }; },
    async getSettings() { return null; },
    async examplePath() { return { path: 'x.jpg' }; },
    async saveImmichSettings(form, key) { saved.push({ url: form.url, key }); },
    async testImmich() { return { ok: true }; },
    async forgetImmichKey() {},
  };
  const u = mount();
  u.render(); await flush(); u.render();

  // Type key for server A and save it
  u.inputs().find((n) => n.props.type === 'password').props.onChange({ target: { value: 'key-for-A' } });
  u.render(); runTimers(); await flush(); u.render();
  assert.equal(saved.length, 1);

  // Change URL to server B: must NOT save server B with server A's key!
  u.inputs().find((n) => n.props.placeholder === 'https://photos.example.com').props.onChange({ target: { value: 'https://b.example.com' } });
  u.render(); runTimers(); await flush(); u.render();
  const leaked = saved.filter((s) => s.url === 'https://b.example.com' && s.key === 'key-for-A');
  assert.equal(leaked.length, 0, 'key typed for server A must not be bound to server B');
  assert.equal(u.inputs().find((n) => n.props.type === 'password').props.value, '', 'the field asks for the new key');

  // typed for this server, it stays when only the path of the URL changes
  u.inputs().find((n) => n.props.type === 'password').props.onChange({ target: { value: 'key-for-B' } });
  u.render();
  u.inputs().find((n) => n.props.placeholder === 'https://photos.example.com').props.onChange({ target: { value: 'https://b.example.com/immich' } });
  u.render(); runTimers(); await flush(); u.render();
  assert.deepEqual(saved.at(-1), { url: 'https://b.example.com/immich', key: 'key-for-B' });
  u.unmount();
});
