// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const winListeners = new Map();
globalThis.window = globalThis;
globalThis.addEventListener = (ev, fn, cap) => {
  const key = `${ev}:${Boolean(cap)}`;
  (winListeners.get(key) ?? winListeners.set(key, new Set()).get(key)).add(fn);
};
globalThis.removeEventListener = (ev, fn, cap) => {
  winListeners.get(`${ev}:${Boolean(cap)}`)?.delete(fn);
};
globalThis.document = { documentElement: { lang: '', dir: '' } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.CSS = { escape: (s) => s };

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

const settingsMap = new Map();

globalThis.__epMock = {
  settings: {
    get: (k) => settingsMap.get(k),
    set: (k, v) => settingsMap.set(k, v),
  },
  react: {
    Fragment: Symbol.for('react.fragment'),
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
    useMemo(fn, deps) {
      const idx = reactState.i++;
      const prev = reactState.slots[idx];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        const value = fn();
        reactState.slots[idx] = { deps, value };
        return value;
      }
      return prev.value;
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
    if (spec === './settings') return { url: 'stub:settings', shortCircuit: true };
    if (spec === './GroupHeading') return { url: 'stub:groupHeading', shortCircuit: true };
    if (spec === './Collapse') return { url: 'stub:collapse', shortCircuit: true };
    if (spec === './PanelCard') return { url: 'stub:panelCard', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const { Fragment, useState, useRef, useMemo, useEffect } = globalThis.__epMock.react;`,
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
        source: `export const Aperture = () => null;
export const Plus = () => null;
export const Settings2 = () => null;
export const Star = () => null;
export const Tag = () => null;`,
      };
    }
    if (url === 'stub:settings') {
      return { format: 'module', shortCircuit: true, source: `export const settings = globalThis.__epMock.settings;` };
    }
    if (url === 'stub:groupHeading') {
      return { format: 'module', shortCircuit: true, source: `export const GroupHeading = (props) => ({ type: 'GroupHeading', props });` };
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
    return next(url, ctx);
  },
});

const { EditingPresets } = await import('../app/src/EditingPresets.tsx');
const { t } = await import('../app/src/i18n.ts');

function attachDialog(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const c of node) attachDialog(c); return; }
  if (node.type === 'dialog' && node.props?.ref && !node.props.ref.current) {
    node.props.ref.current = { showModal() {}, close() {} };
  }
  if (node.props?.children !== undefined) attachDialog(node.props.children);
}

function render(props) {
  reactState.i = 0;
  const tree = EditingPresets(props);
  attachDialog(tree);
  runPendingEffects();
  return tree;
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

test('EditingPresets: grouping, search auto-opens darktable, edit vs grid pick, favorites, reorder, and Escape hover clear', () => {
  resetHooks();
  settingsMap.clear();
  const entries = [
    { id: 'u1', name: 'Warm Sunset', details: 'Exposure +0.5', source: 'editing', builtin: false },
    { id: 'u2', name: 'Cool Morning', details: 'Temp -400', source: 'editing', builtin: false },
    { id: 'im1', name: 'Punch', details: 'Contrast +15', source: 'editing', builtin: true },
    { id: 'dt1', name: 'Velvia Lab', details: 'Velvia curve', source: 'module', builtin: true },
  ];
  const applied = [];
  const hovered = [];
  let pickedCount = 0;

  const baseProps = {
    entries,
    grid: false,
    targetCount: 1,
    targetIdentity: 'photo:1',
    onPick: () => { pickedCount++; },
    onAmount: () => {},
    canCreate: true,
    open: true,
    onToggle: () => {},
    onCreate: () => {},
    onApply: (e, lens, rep, meta) => applied.push({ id: e.id, lens, rep, meta }),
    onHover: (e) => hovered.push(e?.id ?? null),
  };

  let tree = render(baseProps);
  // darktable group is folded by default
  const dtGroup = () => find(tree, (n) => n.props?.['data-group'] === 'darktable');
  assert.equal(find(dtGroup(), (n) => n.props?.className === 'editing-presets-list'), undefined);

  // Searching auto-opens darktable and filters to matching entry
  const search = () => find(tree, (n) => n.type === 'input' && n.props?.type === 'search');
  search().props.onChange({ target: { value: 'velvia' } });
  tree = render(baseProps);
  assert.ok(find(dtGroup(), (n) => n.props?.['data-preset-id'] === 'dt1'));
  assert.equal(find(tree, (n) => n.props?.['data-preset-id'] === 'u1'), undefined);

  // Clear search
  search().props.onChange({ target: { value: '' } });
  tree = render(baseProps);

  // Edit mode: single click applies; double click (detail=2) does not apply again; active amount preset does not re-apply
  const rowBtn = (id) => find(find(tree, (n) => n.props?.['data-preset-id'] === id), (n) => n.props?.className === 'editing-preset-row');
  rowBtn('u1').props.onClick({ detail: 1 });
  tree = render(baseProps);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].id, 'u1');

  rowBtn('u1').props.onClick({ detail: 2 });
  assert.equal(applied.length, 1);

  tree = render({ ...baseProps, amount: { name: 'Warm Sunset', value: 80 } });
  rowBtn('u1').props.onClick({ detail: 1 });
  assert.equal(applied.length, 1);
  assert.ok(pickedCount >= 3);

  // Hover starts preview; Escape clears hover preview
  rowBtn('u2').props.onMouseEnter();
  assert.equal(hovered[hovered.length - 1], 'u2');
  for (const fn of [...(winListeners.get('keydown:true') ?? [])]) fn({ code: 'Escape' });
  assert.equal(hovered[hovered.length - 1], null);

  // Favorite toggle adds favorites group and persists; Alt+ArrowDown reorders user group and announces
  const starU2 = find(find(tree, (n) => n.props?.['data-preset-id'] === 'u2'), (n) => n.props?.className?.startsWith('editing-preset-star'));
  starU2.props.onClick({ stopPropagation() {} });
  tree = render(baseProps);
  assert.ok(find(tree, (n) => n.props?.['data-group'] === 'favorites'));
  assert.ok(settingsMap.size >= 1);

  const userGroup = find(tree, (n) => n.props?.['data-group'] === 'user');
  const firstUserItem = collect(userGroup, (n) => n.props?.className?.startsWith('editing-preset-item'))[0];
  firstUserItem.props.onKeyDown({ altKey: true, code: 'ArrowDown', preventDefault() {} });
  tree = render(baseProps);
  assert.ok(textOf(find(tree, (n) => n.props?.role === 'status')).length > 0);

  // Grid mode: click selects without applying; Apply button applies
  tree = render({ ...baseProps, grid: true, targetCount: 3 });
  rowBtn('im1').props.onClick({ detail: 1 });
  tree = render({ ...baseProps, grid: true, targetCount: 3 });
  assert.equal(applied.length, 1);
  find(tree, (n) => n.props?.className?.includes('editing-presets-apply')).props.onClick();
  assert.equal(applied.length, 2);
  assert.equal(applied[1].id, 'im1');

  cleanupAllEffects();
});

test('EditingPresets: review dialog opt-in gates, lens replace reset, and targetIdentity change lock', () => {
  resetHooks();
  settingsMap.clear();
  const entry = {
    id: 'm1',
    name: 'Lens + Copyright',
    details: '',
    source: 'editing',
    builtin: false,
    lensName: 'RF 50mm F1.2',
    metadata: [{ label: 'Creator', value: 'Alex' }],
  };
  const applied = [];
  const baseProps = {
    entries: [entry],
    grid: false,
    targetCount: 2,
    targetIdentity: 'sel:1,2',
    onPick: () => {},
    onAmount: () => {},
    canCreate: false,
    open: true,
    onToggle: () => {},
    onCreate: () => {},
    onApply: (e, lens, rep, meta) => applied.push({ id: e.id, lens, rep, meta }),
  };

  let tree = render(baseProps);
  // Clicking a review-needed preset opens review dialog instead of applying immediately
  find(tree, (n) => n.props?.className === 'editing-preset-row').props.onClick({ detail: 1 });
  tree = render(baseProps);
  assert.equal(applied.length, 0);

  const dlg = () => find(tree, (n) => n.type === 'dialog');
  assert.ok(dlg());
  const applyBtn = () => find(dlg(), (n) => n.type === 'button' && n.props?.className === 'btn primary');
  const checkboxes = () => collect(dlg(), (n) => n.type === 'input' && n.props?.type === 'checkbox');

  // No details and no opt-in checked -> Apply disabled
  assert.equal(applyBtn().props.disabled, true);
  // 3 checkboxes: applyMetadata, applyLens, replaceLens (disabled until applyLens checked)
  assert.equal(checkboxes().length, 3);
  assert.equal(checkboxes()[2].props.disabled, true);

  // Check applyLens + replaceLens -> Apply enabled; unchecking applyLens clears replaceLens
  checkboxes()[1].props.onChange({ target: { checked: true } });
  tree = render(baseProps);
  assert.equal(applyBtn().props.disabled, false);
  assert.equal(checkboxes()[2].props.disabled, false);
  checkboxes()[2].props.onChange({ target: { checked: true } });
  tree = render(baseProps);
  assert.equal(checkboxes()[2].props.checked, true);

  checkboxes()[1].props.onChange({ target: { checked: false } });
  tree = render(baseProps);
  assert.equal(checkboxes()[2].props.checked, false);
  assert.equal(applyBtn().props.disabled, true);

  // Check metadata + lens -> if targetIdentity changes, Apply is locked
  checkboxes()[0].props.onChange({ target: { checked: true } });
  checkboxes()[1].props.onChange({ target: { checked: true } });
  tree = render({ ...baseProps, targetIdentity: 'sel:3' });
  assert.equal(applyBtn().props.disabled, true);

  // Restore matching targetIdentity -> Confirm applies with exact flags and closes dialog
  tree = render(baseProps);
  assert.equal(applyBtn().props.disabled, false);
  applyBtn().props.onClick();
  tree = render(baseProps);
  assert.deepEqual(applied, [{ id: 'm1', lens: true, rep: false, meta: true }]);
  assert.equal(dlg(), undefined);

  cleanupAllEffects();
});
