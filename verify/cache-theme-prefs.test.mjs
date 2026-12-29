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

const settingsMap = new Map();
const mockCommands = {
  cacheUsage: async () => ({
    thumbs: 0,
    thumbsEdited: 0,
    morfphotoThumbs: 0,
    morfphotoBrowsed: 0,
    immichThumbs: 0,
    immichOriginals: 0,
  }),
  cacheLimits: async () => {},
  cacheClear: async () => {},
  exportPresetsExport: async () => {},
};

const themeMock = {
  entries: [
    { id: 'dark', name: 'Dark', custom: false, colors: { panel: '#111' } },
    { id: 'custom-1', name: 'Warm/Sun:2026', custom: true, colors: { panel: '#221' } },
  ],
  activeId: 'dark',
  selectedCalls: [],
  removedCalls: [],
  importedTexts: [],
  importError: null,
};

globalThis.__cacheThemeMock = {
  commands: mockCommands,
  settings: {
    get: (k) => settingsMap.get(k),
    set: (k, v) => settingsMap.set(k, v),
  },
  themes: {
    THEME_MAX_BYTES: 65536,
    useThemes: () => {},
    themeEntries: () => themeMock.entries,
    selectedTheme: () => themeMock.entries.find((e) => e.id === themeMock.activeId) ?? themeMock.entries[0],
    isCustomTheme: (entry) => Boolean(entry.custom),
    themePayload: (entry) => ({ name: entry.name, colors: entry.colors }),
    selectTheme: (id) => { themeMock.selectedCalls.push(id); themeMock.activeId = id; },
    removeTheme: (id) => { themeMock.removedCalls.push(id); },
    importTheme: (text) => {
      if (themeMock.importError) throw themeMock.importError;
      themeMock.importedTexts.push(text);
    },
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
    if (spec === 'lucide-react') return { url: 'stub:lucide', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './settings') return { url: 'stub:settings', shortCircuit: true };
    if (spec === './PrefsUI') return { url: 'stub:prefsui', shortCircuit: true };
    if (spec === './aidenoiseQueue') return { url: 'stub:planes', shortCircuit: true };
    if (spec === './themes') return { url: 'stub:themes', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const { useState, useRef, useEffect } = globalThis.__cacheThemeMock.react;`,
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
    if (url === 'stub:lucide') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const Trash = (p) => ({ type: 'Trash', props: p });
export const FileDown = (p) => ({ type: 'FileDown', props: p });
export const Share = (p) => ({ type: 'Share', props: p });`,
      };
    }
    if (url === 'stub:commands') {
      return { format: 'module', shortCircuit: true, source: `export const commands = globalThis.__cacheThemeMock.commands;` };
    }
    if (url === 'stub:settings') {
      return { format: 'module', shortCircuit: true, source: `export const settings = globalThis.__cacheThemeMock.settings;` };
    }
    if (url === 'stub:prefsui') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const PrefCard = (props) => ({ type: 'PrefCard', props });
export const PrefRow = (props) => ({ type: 'PrefRow', props });`,
      };
    }
    if (url === 'stub:planes') {
      return { format: 'module', shortCircuit: true, source: `const GB = 1024 ** 3;
export const DENOISE_SIZES = [5, 20].map((n) => n * GB);
export const loadDenoiseLimit = () => 20 * GB, storeDenoiseLimit = () => {}, forgetAll = () => {};` };
    }
    if (url === 'stub:themes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const {
  THEME_MAX_BYTES, useThemes, themeEntries, selectedTheme, isCustomTheme,
  themePayload, selectTheme, removeTheme, importTheme,
} = globalThis.__cacheThemeMock.themes;`,
      };
    }
    return next(url, ctx);
  },
});

const { CachePrefs, loadLimits, formatCacheSize, SIZES } = await import('../app/src/CachePrefs.tsx');
const { ThemePrefs } = await import('../app/src/ThemePrefs.tsx');
const { t } = await import('../app/src/i18n.ts');

const MB = 1024 * 1024;
const GB = 1024 * MB;

function renderComp(Comp) {
  reactState.i = 0;
  const tree = Comp();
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
  if (typeof node.type === 'function') {
    collect(node.type(node.props ?? {}), pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (node.props?.children !== undefined) collect(node.props.children, pred, out);
  if (node.props?.hint !== undefined) collect(node.props.hint, pred, out);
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

test('CachePrefs: loadLimits migration, formatCacheSize, full bar, limit change, and cache clear', async () => {
  settingsMap.clear();
  assert.deepEqual(loadLimits(), { total: 11 * GB + 512 * MB });

  // Legacy 3-part format sums into total
  settingsMap.set('immage.cacheLimits', JSON.stringify({
    thumbs: 2 * GB,
    immichThumbs: 1 * GB,
    immichOriginals: 4 * GB,
  }));
  assert.deepEqual(loadLimits(), { total: 7 * GB });

  // Corrupt JSON falls back to default
  settingsMap.set('immage.cacheLimits', '{broken');
  assert.deepEqual(loadLimits(), { total: 11 * GB + 512 * MB });

  // Custom total not in SIZES
  settingsMap.set('immage.cacheLimits', JSON.stringify({ total: 3 * GB }));
  assert.equal(formatCacheSize(512 * MB), `512 ${t('unit.mb')}`);
  assert.equal(formatCacheSize(2 * GB), `2 ${t('unit.gb')}`);

  resetHooks();
  let usageCalls = 0;
  const limitCalls = [];
  const clearCalls = [];
  let currentUsage = {
    // includes 200MB edited + 100MB synced; with 300MB browsed, used = 2.8 GB >= 0.9 * 3 GB
    thumbs: 2 * GB + 600 * MB,
    thumbsEdited: 200 * MB,
    morfphotoThumbs: 100 * MB,
    morfphotoBrowsed: 300 * MB,
    immichThumbs: 0,
    immichOriginals: 0,
  };
  mockCommands.cacheUsage = async () => { usageCalls++; return { ...currentUsage }; };
  mockCommands.cacheLimits = async (l) => { limitCalls.push(l); };
  mockCommands.aidenoiseCache = async () => ({ bytes: 0, count: 0 });
  mockCommands.cacheClear = async (kind) => {
    clearCalls.push(kind);
    currentUsage = { thumbs: 0, thumbsEdited: 0, morfphotoThumbs: 0, morfphotoBrowsed: 0, immichThumbs: 0, immichOriginals: 0 };
  };

  // Initial render before usage arrives: measuring summary, clear disabled
  let tree = renderComp(CachePrefs);
  assert.equal(find(tree, (n) => n.type === 'PrefRow').props.summary, t('cache.measuring'));
  assert.equal(find(tree, (n) => n.type === 'button').props.disabled, true);

  await flush();
  tree = renderComp(CachePrefs);
  assert.equal(usageCalls, 1);
  // synced thumbnails are named beside the use of the limit, and are not in the bar or its breakdown
  const summary = find(tree, (n) => n.type === 'PrefRow').props.summary.props.children;
  assert.equal(summary.at(-1), t('cache.synced', { size: formatCacheSize(100 * MB) }));
  const bar = find(tree, (n) => n.type === 'span' && n.props?.className?.startsWith('cache-bar'));
  assert.equal(bar.props.children.props.style.width, `${(2 * GB + 800 * MB) / (3 * GB) * 100}%`);
  assert.equal(summary[0], t('cache.usage', { used: formatCacheSize(2 * GB + 800 * MB), limit: formatCacheSize(3 * GB) }));
  assert.ok(find(tree, (n) => n.type === 'span' && n.props?.className?.startsWith('cache-bar')).props.title.includes(t('cache.morfphoto', { size: formatCacheSize(300 * MB) })));
  // 2.8 GB >= 0.9 * 3 GB -> cache-bar has "full" class
  assert.equal(find(tree, (n) => n.type === 'span' && typeof n.props?.className === 'string' && n.props.className.startsWith('cache-bar')).props.className, 'cache-bar full');
  assert.equal(find(tree, (n) => n.type === 'button').props.disabled, false);

  // Select includes custom 3 GB limit sorted alongside SIZES
  const options = collect(find(tree, (n) => n.type === 'select'), (n) => n.type === 'option').map((o) => o.props.value);
  assert.ok(options.includes(3 * GB));
  assert.deepEqual(options, [...options].sort((a, b) => a - b));
  assert.equal(options.length, SIZES.length + 1);

  // Changing limit persists to settings and calls cacheLimits + re-measures
  find(tree, (n) => n.type === 'select').props.onChange({ target: { value: String(10 * GB) } });
  await flush();
  tree = renderComp(CachePrefs);
  assert.deepEqual(limitCalls, [{ total: 10 * GB }]);
  assert.equal(settingsMap.get('immage.cacheLimits'), JSON.stringify({ total: 10 * GB }));
  assert.equal(usageCalls, 2);

  // Clear button clears "all" and re-measures to empty
  find(tree, (n) => n.type === 'button').props.onClick();
  await flush();
  tree = renderComp(CachePrefs);
  assert.deepEqual(clearCalls, ['all']);
  assert.equal(usageCalls, 3);
  assert.equal(find(tree, (n) => n.type === 'button').props.disabled, true);
});

test('ThemePrefs: swatch selection, builtin vs custom remove, export filename sanitization, and import size limit', async () => {
  resetHooks();
  themeMock.activeId = 'dark';
  themeMock.selectedCalls = [];
  themeMock.removedCalls = [];
  themeMock.importedTexts = [];
  themeMock.importError = null;
  const exportCalls = [];
  let exportShouldFail = false;
  mockCommands.exportPresetsExport = async (payload, name, label) => {
    exportCalls.push({ payload, name, label });
    if (exportShouldFail) throw new Error('write denied');
  };

  let tree = renderComp(ThemePrefs);
  const swatches = collect(tree, (n) => n.type === 'button' && typeof n.props?.className === 'string' && n.props.className.startsWith('swatch'));
  assert.equal(swatches.length, 2);
  assert.equal(swatches[0].props['aria-pressed'], true);
  assert.equal(swatches[1].props['aria-pressed'], false);

  // Built-in theme cannot be removed
  const removeBtn = () => find(tree, (n) => n.type === 'button' && n.props?.title?.includes('Remove') || n.props?.['aria-label'] === t('library.theme.removeBuiltin') || n.props?.['aria-label'] === t('library.theme.removeNamed', { name: 'Warm/Sun:2026' }));
  assert.equal(removeBtn().props.disabled, true);

  // Select custom theme -> remove becomes enabled and calls removeTheme
  swatches[1].props.onClick();
  tree = renderComp(ThemePrefs);
  assert.deepEqual(themeMock.selectedCalls, ['custom-1']);
  assert.equal(removeBtn().props.disabled, false);
  removeBtn().props.onClick();
  assert.deepEqual(themeMock.removedCalls, ['custom-1']);

  // Export sanitizes unsafe filename chars ("Warm/Sun:2026" -> "Warm_Sun_2026")
  const exportBtn = find(tree, (n) => n.type === 'button' && n.props?.['aria-label'] === t('library.theme.export', { name: 'Warm/Sun:2026' }));
  exportBtn.props.onClick();
  await flush();
  assert.equal(exportCalls.length, 1);
  assert.equal(exportCalls[0].name, 'Warm_Sun_2026');

  // Export failure surfaces role="alert"
  exportShouldFail = true;
  exportBtn.props.onClick();
  await flush();
  tree = renderComp(ThemePrefs);
  assert.equal(textOf(find(tree, (n) => n.props?.role === 'alert')), 'write denied');

  // Import file > THEME_MAX_BYTES rejects with library.theme.tooLarge without calling importTheme
  const fileInput = () => find(tree, (n) => n.type === 'input' && n.props?.type === 'file');
  await fileInput().props.onChange({
    currentTarget: {
      value: 'big.json',
      files: [{ size: 65537, text: async () => '{}' }],
    },
  });
  tree = renderComp(ThemePrefs);
  assert.equal(themeMock.importedTexts.length, 0);
  assert.equal(textOf(find(tree, (n) => n.props?.role === 'alert')), t('library.theme.tooLarge'));

  // Valid import calls importTheme and clears alert
  await fileInput().props.onChange({
    currentTarget: {
      value: 'ok.json',
      files: [{ size: 120, text: async () => '{"name":"Ocean"}' }],
    },
  });
  tree = renderComp(ThemePrefs);
  assert.deepEqual(themeMock.importedTexts, ['{"name":"Ocean"}']);
  assert.equal(find(tree, (n) => n.props?.role === 'alert'), undefined);
});
