// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.DOMRect = class DOMRect {
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.left = x;
    this.top = y;
    this.width = width;
    this.height = height;
    this.right = x + width;
    this.bottom = y + height;
  }
};

const winListeners = new Map();
const queryTargets = new Map();
const scrolled = [];

globalThis.window = globalThis;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 800;
globalThis.addEventListener = (ev, fn, cap) => {
  const key = `${ev}:${Boolean(cap)}`;
  (winListeners.get(key) ?? winListeners.set(key, new Set()).get(key)).add(fn);
};
globalThis.removeEventListener = (ev, fn, cap) => {
  winListeners.get(`${ev}:${Boolean(cap)}`)?.delete(fn);
};
globalThis.document = {
  documentElement: { lang: '', dir: '' },
  querySelector: (sel) => {
    const m = /^\[data-tour="([^"]+)"\]$/.exec(sel);
    if (!m) return null;
    const rect = queryTargets.get(m[1]);
    if (!rect) return null;
    return {
      scrollIntoView: (opts) => scrolled.push({ target: m[1], opts }),
      getBoundingClientRect: () => rect,
    };
  },
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

let seenValue = false;
const setSeenCalls = [];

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
  const list = reactState.pendingEffects.splice(0);
  for (const eff of list) {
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

globalThis.__tourMock = {
  tourSeen: () => seenValue,
  setTourSeen: (v) => { seenValue = v; setSeenCalls.push(v); },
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
    useLayoutEffect(fn, deps) {
      this.useEffect(fn, deps);
    },
  },
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react') return { url: 'stub:react', shortCircuit: true };
    if (specifier === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (specifier === './tourSeen') return { url: 'stub:tourSeen', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `const r = globalThis.__tourMock.react;
export const useState = r.useState;
export const useRef = r.useRef;
export const useEffect = r.useEffect;
export const useLayoutEffect = r.useLayoutEffect.bind(r);
export default r;`,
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
    if (url === 'stub:tourSeen') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const tourSeen = () => globalThis.__tourMock.tourSeen();
export const setTourSeen = (v) => globalThis.__tourMock.setTourSeen(v);`,
      };
    }
    return next(url, context);
  },
});

const { Tour } = await import('../app/src/Tour.tsx');
const { t } = await import('../app/src/i18n.ts');

function render(props) {
  reactState.i = 0;
  const tree = Tour(props);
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

function fireKey(key) {
  let stopped = false;
  let prevented = false;
  const ev = {
    key,
    stopImmediatePropagation() { stopped = true; },
    preventDefault() { prevented = true; },
  };
  for (const fn of [...(winListeners.get('keydown:true') ?? [])]) fn(ev);
  return { stopped, prevented };
}

test('Tour: step navigation, keyboard interception, checkbox persistence, and Done/Skip close', () => {
  resetHooks();
  queryTargets.clear();
  scrolled.length = 0;
  seenValue = false;
  setSeenCalls.length = 0;
  let closed = 0;
  const props = { onClose: () => { closed++; } };

  let tree = render(props);
  // Step 1 of 7: no Back button on step 0, card centered because no target
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 1, total: 7 }));
  assert.equal(find(tree, (n) => n.type === 'button' && textOf(n) === t('dialogs.tour.back')), undefined);
  const card0 = find(tree, (n) => n.props?.className === 'tour-card');
  assert.equal(card0.props.style.left, (1280 - 320) / 2);
  assert.equal(card0.props.style.top, (800 - 216) / 2);

  // ArrowLeft on step 0 stays on step 0 and intercepts event
  const left0 = fireKey('ArrowLeft');
  assert.deepEqual(left0, { stopped: true, prevented: true });
  tree = render(props);
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 1, total: 7 }));

  // ArrowRight, Enter, Space advance; ArrowLeft goes back
  fireKey('ArrowRight');
  tree = render(props);
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 2, total: 7 }));
  assert.ok(find(tree, (n) => n.type === 'button' && textOf(n) === t('dialogs.tour.back')));

  fireKey('Enter');
  tree = render(props);
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 3, total: 7 }));

  fireKey(' ');
  tree = render(props);
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 4, total: 7 }));

  fireKey('ArrowLeft');
  tree = render(props);
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 3, total: 7 }));

  // Jump to last step via dot click -> primary button reads Done
  const dots = collect(tree, (n) => n.type === 'span' && typeof n.props?.onClick === 'function');
  assert.equal(dots.length, 7);
  dots[6].props.onClick();
  tree = render(props);
  assert.equal(textOf(find(tree, (n) => n.props?.className === 'tour-count')), t('dialogs.tour.counter', { current: 7, total: 7 }));
  const doneBtn = find(tree, (n) => n.type === 'button' && textOf(n) === t('dialogs.common.done'));
  assert.ok(doneBtn);

  // Toggle "don't show again" and press Done -> persists true and calls onClose
  const cb = find(tree, (n) => n.type === 'input' && n.props?.type === 'checkbox');
  cb.props.onChange({ target: { checked: true } });
  tree = render(props);
  find(tree, (n) => n.type === 'button' && textOf(n) === t('dialogs.common.done')).props.onClick();
  assert.equal(closed, 1);
  assert.deepEqual(setSeenCalls, [true]);

  // Escape also closes and persists current hide state
  fireKey('Escape');
  assert.equal(closed, 2);
  assert.deepEqual(setSeenCalls, [true, true]);

  cleanupAllEffects();
});

test('Tour: spotlight measurement, multi-hole dimming for also targets, and callout layout', () => {
  resetHooks();
  queryTargets.clear();
  scrolled.length = 0;
  const props = { onClose: () => {} };

  // Set up targets for step 1 (import: hidden/tiny -> fallback centered),
  // step 2 (library + also folders -> multi-hole SVG), and step 3 (edit + callouts).
  queryTargets.set('import', new DOMRect(10, 10, 2, 2)); // <= 4px, treated as hidden
  queryTargets.set('library', new DOMRect(40, 60, 80, 32));
  queryTargets.set('folders', new DOMRect(40, 120, 220, 400));
  queryTargets.set('edit', new DOMRect(1180, 100, 48, 360));
  for (const [idx, name] of ['adjust', 'crop', 'masks', 'heal', 'zones', 'film', 'negative', 'presets'].entries()) {
    queryTargets.set(name, new DOMRect(1184, 110 + idx * 40, 36, 32));
  }

  let tree = render(props);
  const dots = () => collect(tree, (n) => n.type === 'span' && typeof n.props?.onClick === 'function');

  // Step 1 (import): tiny rect ignored -> no ring, no arrows, scrollIntoView still called
  dots()[1].props.onClick();
  tree = render(props);
  tree = render(props); // reflect state set by layout effect
  assert.ok(scrolled.some((s) => s.target === 'import'));
  assert.equal(find(tree, (n) => n.type === 'svg' && n.props?.className === 'tour-arrows'), undefined);
  assert.equal(find(tree, (n) => n.props?.className?.includes('ring')), undefined);

  // Step 2 (library + also folders): multi-hole tour-dim SVG + two multi spotlights + two sketch arrows
  dots()[2].props.onClick();
  tree = render(props);
  tree = render(props);
  assert.ok(find(tree, (n) => n.type === 'svg' && n.props?.className === 'tour-dim'));
  const multiSpots = collect(tree, (n) => typeof n.props?.className === 'string' && n.props.className.includes('multi'));
  assert.equal(multiSpots.length, 2);
  const arrows2 = collect(tree, (n) => n.type === 'g' && n.props?.className === 'sketch');
  assert.equal(arrows2.length, 2);

  // Step 3 (edit + 8 callouts): 8 callout cards + 8 sketch arrows, card placed to the left of callouts
  dots()[3].props.onClick();
  tree = render(props);
  tree = render(props);
  const callouts = collect(tree, (n) => n.props?.className === 'tour-callout');
  assert.equal(callouts.length, 8);
  const arrows3 = collect(tree, (n) => n.type === 'g' && n.props?.className === 'sketch');
  assert.equal(arrows3.length, 8);
  const card3 = find(tree, (n) => n.props?.className === 'tour-card');
  assert.ok(card3.props.style.left < callouts[0].props.style.left);

  cleanupAllEffects();
});
