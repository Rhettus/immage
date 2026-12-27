// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.document = { documentElement: { lang: '', dir: '' } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const reactState = { slots: [], i: 0 };
function resetHooks() {
  reactState.slots = [];
  reactState.i = 0;
}

const settingsMap = new Map();

globalThis.__historyMock = {
  settings: {
    get: (k) => settingsMap.get(k),
    set: (k, v) => settingsMap.set(k, v),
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
  },
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'lucide-react') return { url: 'stub:lucide', shortCircuit: true };
    if (spec === './settings') return { url: 'stub:settings', shortCircuit: true };
    if (spec === './Collapse') return { url: 'stub:collapse', shortCircuit: true };
    if (spec === './PanelCard') return { url: 'stub:panelCard', shortCircuit: true };
    if (spec === './SnapshotList') return { url: 'stub:snapshotList', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return { format: 'module', shortCircuit: true, source: `export const { useState } = globalThis.__historyMock.react;` };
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
      return { format: 'module', shortCircuit: true, source: `export const Contrast = () => null; export const Sun = () => null;` };
    }
    if (url === 'stub:settings') {
      return { format: 'module', shortCircuit: true, source: `export const settings = globalThis.__historyMock.settings;` };
    }
    if (url === 'stub:collapse') {
      return { format: 'module', shortCircuit: true, source: `export const Collapse = ({ open, children }) => (open ? { type: 'div', props: { className: 'collapse', children } } : null);` };
    }
    if (url === 'stub:panelCard') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const PanelHead = (props) => ({ type: 'PanelHead', props });
export const PanelAction = (props) => ({ type: 'PanelAction', props });`,
      };
    }
    if (url === 'stub:snapshotList') {
      return { format: 'module', shortCircuit: true, source: `export const SnapshotList = (props) => ({ type: 'SnapshotList', props });` };
    }
    if (url === 'stub:commands') {
      return { format: 'module', shortCircuit: true, source: `export const commands = {};` };
    }
    return next(url, ctx);
  },
});

const { HistoryPanel, stepName } = await import('../app/src/HistoryPanel.tsx');
const { MAX_SNAPSHOTS } = await import('../app/src/snapshots.ts');
const { t } = await import('../app/src/i18n.ts');

function render(props) {
  reactState.i = 0;
  return HistoryPanel(props);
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

test('stepName: maps special steps, spot/mask keys (including colons), and multi-key groupings', () => {
  assert.equal(stepName(['reset']), t('fields.history.resetAll'));
  assert.equal(stepName(['look:amount']), t('fields.history.lookAmount'));
  assert.equal(stepName(['spot:create']), t('fields.history.newSpot'));
  assert.equal(stepName(['spot:unknown']), t('fields.history.spot'));
  assert.equal(stepName(['mask:invert']), t('fields.history.invertMask'));
  // Mask name containing a colon keeps the full name before the last colon
  assert.equal(stepName(['mask:Sky:Top:opacity']), `Sky:Top: ${t('fields.masks.opacity')}`);
  assert.equal(stepName(['mask:Sky:Top:exposure']), 'Sky:Top: Tone: Exposure');
  // Multi-key in the same section groups to that section's title
  assert.equal(stepName(['exposure', 'contrast']), 'Tone');
  // Unknown control id falls back to the id itself
  assert.equal(stepName(['custom_unknown_id']), 'custom_unknown_id');
  // Multi-key across unrelated/unknown ids falls back to generic Settings
  assert.equal(stepName(['unknown_a', 'unknown_b']), t('fields.history.settings'));
});

test('HistoryPanel: row order, hideOff persistence, compress vs Ctrl+truncate, snapshot cap, and row actions', () => {
  resetHooks();
  settingsMap.clear();

  const went = [];
  let compressed = 0;
  let truncated = 0;
  let startedOver = 0;
  let took = 0;
  const changes = [];

  const base = [
    { op: 'rawprepare', name: 'Raw prepare', label: null, enabled: true, default_enabled: true },
    { op: 'denoiseprofile', name: 'Denoise', label: 'high iso', enabled: false, default_enabled: false },
    { op: 'exposure', name: 'Exposure', label: null, enabled: true, default_enabled: true },
  ];
  const baseProps = {
    base,
    steps: ['Exposure', 'Contrast'],
    at: 1,
    onGo: (n) => went.push(n),
    onCompress: () => { compressed++; },
    onTruncate: () => { truncated++; },
    onStartOver: () => { startedOver++; },
    disabled: false,
    open: true,
    onToggle: () => {},
    actionOf: (h) => (h.op === 'denoiseprofile' ? 'toggle' : h.op === 'exposure' ? 'reset' : null),
    onChange: (h, how) => changes.push({ op: h.op, how }),
    snapshots: [],
    taking: false,
    comparedId: null,
    onTake: () => { took++; },
    snapshotActions: { onCompare: () => {}, onRestore: () => {}, onRename: () => {}, onDelete: () => {} },
  };

  let tree = render(baseProps);
  const rows = () => collect(tree, (n) => n.type === 'li');
  // 1 Original + 3 base + 2 steps = 6 rows, newest at top (num 5 down to 0)
  assert.equal(rows().length, 6);
  assert.equal(textOf(find(rows()[0], (n) => n.props?.className === 'num')), '5');
  assert.equal(textOf(find(rows()[5], (n) => n.props?.className === 'num')), '0');

  // Step 2 (n=2 > at=1) is undone; step 1 (n=1 === at=1) is current; top base row (n=0) is clickable; lower base rows (n=null) disabled
  assert.equal(find(rows()[0], (n) => n.type === 'button').props.className.trim(), 'undone');
  assert.equal(find(rows()[1], (n) => n.type === 'button').props.className.trim(), 'current');
  assert.equal(find(rows()[2], (n) => n.type === 'button').props.disabled, false);
  assert.equal(find(rows()[3], (n) => n.type === 'button').props.disabled, true);

  // Clicking top base row goes to n=0; clicking undone step goes to n=2
  find(rows()[2], (n) => n.type === 'button').props.onClick();
  find(rows()[0], (n) => n.type === 'button').props.onClick();
  assert.deepEqual(went, [0, 2]);

  // Row actions: exposure has reset, denoiseprofile has toggle + delete
  const expRow = rows()[2];
  const expActions = collect(find(expRow, (n) => n.props?.className === 'row-actions'), (n) => n.type === 'button');
  assert.equal(expActions.length, 1);
  expActions[0].props.onClick();

  const denoiseRow = rows()[3];
  const denoiseActions = collect(find(denoiseRow, (n) => n.props?.className === 'row-actions'), (n) => n.type === 'button');
  assert.equal(denoiseActions.length, 2);
  denoiseActions[0].props.onClick();
  denoiseActions[1].props.onClick();
  assert.deepEqual(changes, [
    { op: 'exposure', how: 'reset' },
    { op: 'denoiseprofile', how: 'toggle' },
    { op: 'denoiseprofile', how: 'delete' },
  ]);

  // Hide-off toggle hides disabled base row (num 2), preserves numbering gap, persists "1"
  const hideBtn = find(tree, (n) => n.type === 'PanelAction' && n.props?.label === t('fields.history.hideOffHint'));
  assert.ok(hideBtn);
  hideBtn.props.onClick();
  tree = render(baseProps);
  assert.equal(settingsMap.get('immage.history.hideOff'), '1');
  assert.equal(rows().length, 5);
  assert.deepEqual(rows().map((r) => textOf(find(r, (n) => n.props?.className === 'num'))), ['5', '4', '3', '1', '0']);

  // Compress vs Ctrl+Click Truncate (at=1 < steps.length=2)
  const compressBtn = () => find(tree, (n) => n.type === 'PanelAction' && n.props?.label === t('fields.history.compressHint'));
  compressBtn().props.onClick({ ctrlKey: false, metaKey: false });
  compressBtn().props.onClick({ ctrlKey: true, metaKey: false });
  assert.equal(compressed, 1);
  assert.equal(truncated, 1);

  // Ctrl+Click when already at top (at === steps.length) does NOT truncate
  tree = render({ ...baseProps, at: 2 });
  compressBtn().props.onClick({ ctrlKey: true, metaKey: false });
  assert.equal(truncated, 1);

  // Start Over and Take Snapshot (disabled when snapshots.length >= MAX_SNAPSHOTS)
  find(tree, (n) => n.type === 'PanelAction' && n.props?.label === t('fields.history.startOverHint')).props.onClick();
  const takeBtn = find(tree, (n) => n.type === 'PanelAction' && n.props?.label === t('app.snapshots.take'));
  assert.equal(takeBtn.props.disabled, false);
  takeBtn.props.onClick();
  assert.equal(startedOver, 1);
  assert.equal(took, 1);

  const fullSnapshots = Array.from({ length: MAX_SNAPSHOTS }, (_, i) => ({ id: i + 1, name: `S${i + 1}`, snap: i + 1, at: 0 }));
  tree = render({ ...baseProps, snapshots: fullSnapshots });
  assert.equal(find(tree, (n) => n.type === 'PanelAction' && n.props?.label === t('app.snapshots.take')).props.disabled, true);
});
