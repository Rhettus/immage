// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const realSetTimeout = globalThis.setTimeout;
globalThis.window = globalThis;
globalThis.document = { documentElement: { lang: '', dir: '' } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const reactState = { slots: [], i: 0, pendingEffects: [] };
function resetHooks() {
  reactState.slots = [];
  reactState.i = 0;
  reactState.pendingEffects = [];
}
function sameDeps(a, b) {
  return a && b && a.length === b.length && a.every((v, idx) => Object.is(v, b[idx]));
}
function runPendingEffects() {
  for (const eff of reactState.pendingEffects.splice(0)) {
    if (eff.slot.cleanup) {
      eff.slot.cleanup();
      eff.slot.cleanup = undefined;
    }
    const c = eff.fn();
    if (typeof c === 'function') eff.slot.cleanup = c;
  }
}
function cleanupAllEffects() {
  for (const slot of reactState.slots) {
    if (slot && typeof slot.cleanup === 'function') {
      slot.cleanup();
      slot.cleanup = undefined;
    }
  }
}

const mockCommands = {
  filmPacks: async () => ({ chosen: '', current: null, packs: [] }),
  filmPackInstall: async () => 'new-pack',
  filmPackRemove: async () => ({ chosen: '', current: null, packs: [] }),
};
let mockOpen = async () => null;
let mockAsk = async () => false;
let mockOpenUrl = async () => {};
const settingsWrites = [];

globalThis.__filmPacksMock = {
  commands: mockCommands,
  open: (opts) => mockOpen(opts),
  ask: (msg, opts) => mockAsk(msg, opts),
  openUrl: (url) => mockOpenUrl(url),
  settings: {
    get: () => undefined,
    set: (k, v) => settingsWrites.push({ k, v }),
  },
  react: {
    useState(init) {
      const idx = reactState.i++;
      if (!(idx in reactState.slots)) {
        reactState.slots[idx] = typeof init === 'function' ? init() : init;
      }
      return [reactState.slots[idx], (v) => {
        reactState.slots[idx] = typeof v === 'function' ? v(reactState.slots[idx]) : v;
      }];
    },
    useRef(init) {
      const idx = reactState.i++;
      if (!(idx in reactState.slots)) reactState.slots[idx] = { current: init };
      return reactState.slots[idx];
    },
    useEffect(fn, deps) {
      const idx = reactState.i++;
      const prev = reactState.slots[idx];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        const slot = prev ?? { deps, cleanup: undefined };
        slot.deps = deps;
        reactState.slots[idx] = slot;
        reactState.pendingEffects.push({ fn, slot });
      }
    },
  },
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-dialog') return { url: 'stub:dialog', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-opener') return { url: 'stub:opener', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './settings') return { url: 'stub:settings', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const { useState, useRef, useEffect } = globalThis.__filmPacksMock.react;`,
      };
    }
    if (url === 'stub:jsx') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const Fragment = Symbol.for('react.fragment');
export const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
export const jsxs = jsx;`,
      };
    }
    if (url === 'stub:dialog') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const open = (opts) => globalThis.__filmPacksMock.open(opts);
export const ask = (msg, opts) => globalThis.__filmPacksMock.ask(msg, opts);`,
      };
    }
    if (url === 'stub:opener') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const openUrl = (u) => globalThis.__filmPacksMock.openUrl(u);`,
      };
    }
    if (url === 'stub:commands') {
      return { format: 'module', shortCircuit: true, source: `export const commands = globalThis.__filmPacksMock.commands;` };
    }
    if (url === 'stub:settings') {
      return { format: 'module', shortCircuit: true, source: `export const settings = globalThis.__filmPacksMock.settings;` };
    }
    return next(url, ctx);
  },
});

const { FilmPacksSection } = await import('../app/src/FilmPacks.tsx');
const { PACK_SITE } = await import('../app/src/filmPacksModel.ts');
const { t } = await import('../app/src/i18n.ts');

function render(props) {
  reactState.i = 0;
  const tree = FilmPacksSection(props);
  runPendingEffects();
  return tree;
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => realSetTimeout(r, 0));
  }
}

function collect(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const c of node) collect(c, pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (node.props?.children !== undefined) collect(node.props.children, pred, out);
  return out;
}

function find(node, pred) {
  return collect(node, pred)[0];
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children);
}

test('FilmPacksSection: missing stocks warning, photoPack states, and packSiteUrl opening/error', async () => {
  resetHooks();
  const sampleList = {
    chosen: 'vintage',
    current: { id: 'vintage', dir: '/packs/vintage' },
    packs: [
      { id: 'dt', extra: false, added: false, current: false, stocks: ['Kodak Gold', 'Portra 400'] },
      { id: 'vintage', extra: true, added: true, current: true, stocks: ['Portra 400', 'Tri-X'] },
    ],
  };
  mockCommands.filmPacks = async () => structuredClone(sampleList);
  const openedUrls = [];
  mockOpenUrl = async (url) => { openedUrls.push(url); };

  const usedPacks = [];
  const baseProps = {
    refresh: 'v1',
    disabled: false,
    on: true,
    photoDir: '/packs/other',
    photoStocks: ['Portra 400'],
    onChanged: () => {},
    onUseInPhoto: (pack) => usedPacks.push(pack),
  };

  render(baseProps);
  await flush();
  let tree = render(baseProps);

  // Missing 1 stock from darktable's own pack ('Kodak Gold')
  assert.ok(find(tree, (n) => n.type === 'p' && textOf(n) === t('fields.filmPacks.missing', { n: 1 })));

  // photoPack === "canUse": shows Use in Photo button and calls onUseInPhoto(list.current)
  const useBtn = find(tree, (n) => n.props?.['data-action'] === 'film-pack-photo');
  assert.ok(useBtn);
  useBtn.props.onClick();
  assert.deepEqual(usedPacks, [{ id: 'vintage', dir: '/packs/vintage' }]);

  // photoPack === "lacks": photo uses a stock not in current pack
  tree = render({ ...baseProps, photoStocks: ['Kodak Gold'] });
  assert.equal(find(tree, (n) => n.props?.['data-action'] === 'film-pack-photo'), undefined);
  assert.ok(find(tree, (n) => n.type === 'p' && textOf(n) === t('fields.filmPacks.photoLacks')));

  // Get more opens PACK_SITE with sorted union of darktable + chosen stocks
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-site').props.onClick();
  await flush();
  assert.equal(openedUrls.length, 1);
  assert.equal(openedUrls[0], `${PACK_SITE}?pick=Kodak%20Gold,Portra%20400,Tri-X`);

  // openUrl failure surfaces error note
  mockOpenUrl = async () => { throw 'browser-blocked'; };
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-site').props.onClick();
  await flush();
  tree = render({ ...baseProps, photoStocks: ['Kodak Gold'] });
  assert.ok(find(tree, (n) => n.props?.role === 'status' && n.props.className.includes('warn')));

  cleanupAllEffects();
});

test('FilmPacksSection: choose, install (cancel, success, error code), and remove (cancel, confirm)', async () => {
  resetHooks();
  settingsWrites.length = 0;
  let changed = 0;
  const dtOnly = {
    chosen: '',
    current: { id: 'dt', dir: '/packs/dt' },
    packs: [{ id: 'dt', extra: false, added: false, current: true, stocks: ['Portra 400'] }],
  };
  const withAdded = {
    chosen: 'my-pack',
    current: { id: 'my-pack', dir: '/packs/my-pack' },
    packs: [
      { id: 'dt', extra: false, added: false, current: false, stocks: ['Portra 400'] },
      { id: 'my-pack', extra: true, added: true, current: true, stocks: ['Portra 400', 'HP5', 'Velvia'] },
    ],
  };

  let activeList = dtOnly;
  mockCommands.filmPacks = async (id) => {
    if (id === 'my-pack') activeList = withAdded;
    else if (id === '') activeList = { ...withAdded, chosen: '' };
    return structuredClone(activeList);
  };
  mockCommands.filmPackInstall = async () => 'my-pack';
  mockCommands.filmPackRemove = async () => {
    activeList = dtOnly;
    return structuredClone(dtOnly);
  };

  const props = {
    refresh: 'r1',
    disabled: false,
    on: false,
    photoDir: undefined,
    photoStocks: [],
    onChanged: () => { changed++; },
    onUseInPhoto: () => {},
  };

  render(props);
  await flush();
  let tree = render(props);

  // No extra packs -> no select or remove button yet
  assert.equal(find(tree, (n) => n.props?.['data-action'] === 'film-pack'), undefined);
  assert.equal(find(tree, (n) => n.props?.['data-action'] === 'film-pack-remove'), undefined);

  // Install cancelled -> no install call, no onChanged
  mockOpen = async () => null;
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-install').props.onClick();
  await flush();
  assert.equal(changed, 0);

  // Install succeeds -> stores chosen pack, calls onChanged, shows installed count note & remove button
  mockOpen = async () => '/tmp/my-pack.zip';
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-install').props.onClick();
  await flush();
  tree = render(props);
  assert.equal(changed, 1);
  assert.deepEqual(settingsWrites, [{ k: 'immage.filmPack', v: 'my-pack' }]);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('fields.filmPacks.installed', { n: 3 })));
  assert.ok(find(tree, (n) => n.props?.['data-action'] === 'film-pack-remove'));

  // Choosing darktable's own ("") stores empty string and calls onChanged
  find(tree, (n) => n.props?.['data-action'] === 'film-pack').props.onChange({ target: { value: '' } });
  await flush();
  tree = render(props);
  assert.equal(changed, 2);
  assert.deepEqual(settingsWrites[1], { k: 'immage.filmPack', v: '' });
  // Remove button disappears when chosen pack is not an added extra pack
  assert.equal(find(tree, (n) => n.props?.['data-action'] === 'film-pack-remove'), undefined);

  // Switch back to my-pack, then test remove cancel vs confirm
  find(tree, (n) => n.props?.['data-action'] === 'film-pack').props.onChange({ target: { value: 'my-pack' } });
  await flush();
  tree = render(props);
  mockAsk = async () => false;
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-remove').props.onClick();
  await flush();
  assert.equal(changed, 3);

  mockAsk = async () => true;
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-remove').props.onClick();
  await flush();
  tree = render(props);
  assert.equal(changed, 4);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('fields.filmPacks.removed')));

  // Known error code ("tooNew") maps to specific translated message
  mockCommands.filmPackInstall = async () => { throw 'tooNew'; };
  mockOpen = async () => '/tmp/future.zip';
  find(tree, (n) => n.props?.['data-action'] === 'film-pack-install').props.onClick();
  await flush();
  tree = render(props);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('fields.filmPacks.error.tooNew', { message: 'tooNew' })));

  cleanupAllEffects();
});
