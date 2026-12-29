// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const realSetTimeout = globalThis.setTimeout;
globalThis.window = globalThis;
globalThis.document = { documentElement: { lang: '', dir: '' }, activeElement: null };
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
  pluginFindApps: async () => [],
  pluginPickApp: async () => null,
  pluginChooseApp: async () => null,
};
let mockOpen = async () => null;

globalThis.__pluginPrefsMock = {
  commands: mockCommands,
  open: (opts) => mockOpen(opts),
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
    if (spec === '@immporter/api') return { url: 'stub:immporter', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-dialog') return { url: 'stub:dialog', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './PrefsUI') return { url: 'stub:prefsui', shortCircuit: true };
    if (spec === './SegmentedControl') return { url: 'stub:seg', shortCircuit: true };
    if (spec === './EditInChoiceDialog') return { url: 'stub:choiceDlg', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return { format: 'module', shortCircuit: true, source: `export const { useState, useRef, useEffect } = globalThis.__pluginPrefsMock.react;` };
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
    if (url === 'stub:immporter') {
      return { format: 'module', shortCircuit: true, source: `export const api = {};` };
    }
    if (url === 'stub:dialog') {
      return { format: 'module', shortCircuit: true, source: `export const open = (opts) => globalThis.__pluginPrefsMock.open(opts);` };
    }
    if (url === 'stub:commands') {
      return { format: 'module', shortCircuit: true, source: `export const commands = globalThis.__pluginPrefsMock.commands;` };
    }
    if (url === 'stub:prefsui') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const PrefCard = (props) => ({ type: 'PrefCard', props });
export const PrefRow = (props) => ({ type: 'PrefRow', props });
export const PrefSwitch = (props) => ({ type: 'PrefSwitch', props });`,
      };
    }
    if (url === 'stub:seg') {
      return { format: 'module', shortCircuit: true, source: `export const SegmentedControl = (props) => ({ type: 'SegmentedControl', props });` };
    }
    if (url === 'stub:choiceDlg') {
      return { format: 'module', shortCircuit: true, source: `export const EditInChoiceDialog = (props) => ({ type: 'EditInChoiceDialog', props });` };
    }
    return next(url, ctx);
  },
});

const { PluginPrefs } = await import('../app/src/PluginPrefs.tsx');
const { kindOf, newPlugin } = await import('../app/src/plugins.ts');
const { t } = await import('../app/src/i18n.ts');

function render(props) {
  reactState.i = 0;
  const tree = PluginPrefs(props);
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
  if (node.props?.badges !== undefined) collect(node.props.badges, pred, out);
  return out;
}

function find(node, pred) {
  return collect(node, pred)[0];
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}));
    return textOf(node.props?.children);
  }
  return '';
}

test('PluginPrefs: discover apps, duplicate guard, pick from disk, custom strategy add, and failure status', async () => {
  resetHooks();
  const pc = newPlugin(kindOf('photocraft'), '/usr/bin/photocraft');
  let plugins = [pc];
  const added = [];
  let addSucceeds = true;

  mockCommands.pluginFindApps = async () => [
    { path: '/usr/bin/photocraft', name: 'PhotoCraft' },
    { path: '/usr/bin/gimp', name: 'GIMP' },
  ];
  mockCommands.pluginPickApp = async () => ({ path: '/usr/bin/photocraft', name: 'PhotoCraft' });

  const makeProps = () => ({
    plugins,
    onPlugins: (edit) => { plugins = edit(plugins); },
    addingPlugin: false,
    onAddPlugin: async (plugin) => {
      added.push(plugin);
      if (addSucceeds) plugins = [...plugins, plugin];
      return addSucceeds;
    },
  });

  let tree = render(makeProps());
  // Open Add panel -> triggers discovery
  const addToggle = () => find(tree, (n) => n.type === 'button' && n.props?.['aria-controls'] === 'add-program');
  addToggle().props.onClick();
  tree = render(makeProps());
  assert.equal(textOf(find(tree, (n) => n.type === 'output')), t('plugins.add.loading'));

  await flush();
  tree = render(makeProps());

  // Already-added PhotoCraft button is disabled; GIMP is enabled
  const appBtns = collect(find(tree, (n) => n.props?.className === 'plugin-apps'), (n) => n.type === 'button');
  const pcBtn = appBtns.find((b) => b.props.title === '/usr/bin/photocraft');
  const gimpBtn = appBtns.find((b) => b.props.title === '/usr/bin/gimp');
  assert.equal(pcBtn.props.disabled, true);
  assert.equal(gimpBtn.props.disabled, false);

  // Pick from disk an already-added app -> sets plugins.add.present status
  const otherBtn = appBtns[appBtns.length - 1];
  otherBtn.props.onClick();
  await flush();
  tree = render(makeProps());
  assert.equal(textOf(find(tree, (n) => n.type === 'output')), t('plugins.add.present'));

  // Select GIMP -> choose raster strategy -> onAddPlugin failure shows plugins.add.failed
  gimpBtn.props.onClick();
  tree = render(makeProps());
  const radios = collect(tree, (n) => n.props?.role === 'radio');
  assert.ok(radios.length >= 2);
  radios[0].props.onClick();
  tree = render(makeProps());

  addSucceeds = false;
  const confirmAdd = () => find(find(tree, (n) => n.props?.className === 'plugin-add-actions'), (n) => n.props?.className === 'btn primary');
  confirmAdd().props.onClick();
  await flush();
  tree = render(makeProps());
  assert.equal(textOf(find(tree, (n) => n.type === 'output')), t('plugins.add.failed'));

  // Retry with success -> adds plugin, closes panel, shows customSuccess status
  addSucceeds = true;
  confirmAdd().props.onClick();
  await flush();
  tree = render(makeProps());
  assert.equal(plugins.length, 2);
  assert.equal(addToggle().props['aria-expanded'], false);
  assert.match(textOf(find(tree, (n) => n.type === 'output')), /gimp/i);

  cleanupAllEffects();
});

test('PluginPrefs: OfferedModes default reset notice, last-mode lock, customize/reset, preview, and remove', () => {
  resetHooks();
  const pcKind = kindOf('photocraft');
  let plugins = [{ ...newPlugin(pcKind, '/usr/bin/photocraft'), defaultAction: 'original' }];

  const makeProps = () => ({
    plugins,
    onPlugins: (edit) => { plugins = edit(plugins); },
    addingPlugin: false,
    onAddPlugin: async () => true,
  });

  let tree = render(makeProps());
  // Customized badge & Reset button visible because defaultAction !== preset default ('ask')
  assert.ok(find(tree, (n) => n.props?.className === 'plugin-pill' && textOf(n) === t('plugins.preset.customized')));

  // Preview button toggles EditInChoiceDialog
  assert.equal(find(tree, (n) => n.type === 'EditInChoiceDialog'), undefined);
  find(tree, (n) => n.props?.className === 'plugin-reset plugin-preview').props.onClick();
  tree = render(makeProps());
  assert.ok(find(tree, (n) => n.type === 'EditInChoiceDialog'));
  find(tree, (n) => n.type === 'EditInChoiceDialog').props.onClose();
  tree = render(makeProps());
  assert.equal(find(tree, (n) => n.type === 'EditInChoiceDialog'), undefined);

  // Hiding the current defaultAction mode ('original') resets defaultAction to 'ask' and shows notice
  const switches = () => collect(find(tree, (n) => n.props?.className === 'plugin-modes'), (n) => n.type === 'PrefSwitch');
  const origSwitch = switches().find((s) => s.props['aria-label'] === t('plugins.modes.offer', { mode: t('dialogs.editIn.original') }));
  assert.ok(origSwitch);
  origSwitch.props.onChange(false);
  tree = render(makeProps());
  assert.equal(plugins[0].defaultAction, 'ask');
  assert.ok(find(tree, (n) => n.props?.className === 'plugin-mode-notice' && n.props.role === 'status'));

  // Hide all remaining modes except the last -> last switch is disabled
  for (const sw of switches()) {
    const enabledSwitches = switches().filter((s) => s.props.checked);
    if (enabledSwitches.length <= 1) break;
    enabledSwitches[0].props.onChange(false);
    tree = render(makeProps());
  }
  const remaining = switches().filter((s) => s.props.checked);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].props.disabled, true);

  // Reset restores preset defaults while keeping plugin id
  const origId = plugins[0].id;
  find(tree, (n) => n.props?.className === 'plugin-reset' && textOf(n) === t('plugins.preset.reset')).props.onClick({
    currentTarget: { closest: () => ({ querySelector: () => ({ focus() {} }) }) },
  });
  tree = render(makeProps());
  assert.equal(plugins[0].id, origId);
  assert.equal(plugins[0].hiddenModes, undefined);
  assert.equal(find(tree, (n) => n.props?.className === 'plugin-pill' && textOf(n) === t('plugins.preset.customized')), undefined);

  // Remove deletes the plugin
  find(tree, (n) => n.type === 'button' && textOf(n) === t('plugins.remove')).props.onClick();
  assert.equal(plugins.length, 0);

  cleanupAllEffects();
});
