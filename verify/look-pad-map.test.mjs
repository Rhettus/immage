// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The order the Look pad's live map renders in: LookPad.tsx itself, on a few
// lines of hooks and a session that notes what it is asked for
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';

const real = createRequire(new URL('../app/package.json', import.meta.url))('react');
globalThis.window = globalThis;
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
globalThis.__TAURI_INTERNALS__ = { transformCallback: () => 0, invoke: async () => null };
globalThis.document = { documentElement: { lang: '', dir: '' }, visibilityState: 'visible' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.ImageData ??= class { constructor(p, w, h) { this.data = p; this.width = w; this.height = h; } };
globalThis.createImageBitmap = async (i) => ({ width: i.width, height: i.height, close() {} });

let slots = [], at = 0, effects = [], layoutEffects = [];
const slot = (make) => slots[at++] ??= make();
const effect = (run, deps, into = effects) => {
  const s = slot(() => ({}));
  if (s.deps && deps && deps.every((d, i) => Object.is(d, s.deps[i]))) return;
  s.deps = deps;
  into.push(() => { s.off?.(); s.off = run(); });
};
globalThis.__react = { ...real,
  useRef: (v) => slot(() => ({ current: v })),
  useState: (v) => {
    const s = slot(() => ({ v: typeof v === 'function' ? v() : v }));
    return [s.v, (n) => { s.v = typeof n === 'function' ? n(s.v) : n; again(); }];
  },
  useEffect: (run, deps) => effect(run, deps), useLayoutEffect: (run, deps) => effect(run, deps, layoutEffects),
  useCallback: (f) => slot(() => ({ f })).f,
  useMemo: (make, deps) => {
    const s = slot(() => ({}));
    if (!s.deps || !deps.every((d, i) => Object.is(d, s.deps[i]))) { s.v = make(); s.deps = deps; }
    return s.v;
  },
  useSyncExternalStore: (subscribe, get) => { effect(() => subscribe(() => again()), [subscribe]); return get(); },
};
await import('./load-app-ts.mjs');
registerHooks({
  resolve: (spec, ctx, next) => spec === 'react' ? { url: 'stub:react', shortCircuit: true }
    : spec.endsWith('.css') ? { url: 'data:text/javascript,', shortCircuit: true }
    : spec === '@immporter/api' ? { url: 'data:text/javascript,export const api = {};', shortCircuit: true }
    // Preferences' Immich page, which brings the importer along
    : spec === './ImmichPrefs' ? { url: 'data:text/javascript,export const ImmichPrefs = null;', shortCircuit: true }
    : spec === 'react/jsx-runtime'
      ? { url: 'data:text/javascript,export const jsx = (type, props) => { if (props.role === "slider") globalThis.__pad = props; globalThis.__made?.(type, props); return null; }, jsxs = jsx, Fragment = null;', shortCircuit: true }
    : spec === './Preferences' && ctx.parentURL.endsWith('/LookPad.tsx')
      ? { url: 'data:text/javascript,export const editsOnCpu = () => false;', shortCircuit: true } : next(spec, ctx),
  load: (url, ctx, next) => url !== 'stub:react' ? next(url, ctx) : { format: 'module', shortCircuit: true,
    source: `const R = globalThis.__react; export default R;`
      + Object.keys(real).filter((k) => /^[A-Za-z]+$/.test(k)).map((k) => `export const ${k} = R.${k};`).join('') },
});
const { LookPad, beginPadOpening, showPadOpening, endPadOpening } = await import('../app/src/LookPad.tsx');
const { blendAt, LOOK_X, LOOK_Y } = await import('../app/src/lookPadModel.ts');

// as React: every layout effect, then the others
const takeEffects = () => { const run = [...layoutEffects, ...effects]; effects = []; layoutEffects = []; return run; };
let props, view = LookPad, queued = false;
function render() {
  at = 0;
  view(props);
  const run = takeEffects();
  run.forEach((f) => f());
}
function again() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; render(); });
}
const mount = (p, of = LookPad) => { slots = []; takeEffects(); view = of; props = p; render(); };
const unmount = () => { for (const s of slots) s.off?.(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => {
  for (let n = 0; n < 150; n++) { if (ok()) return; await sleep(50); }
  assert.fail(what);
};
const photo = (more = {}) => {
  const s = { imgid: 7, idle: true, idleButBase: true, baseCanWait: false, comparing: false, sizes: [],
    padsTurn: false, ended: 0, endPadTurn() { s.ended++; s.padsTurn = false; },
    async preview(size) {
      assert.ok(!s.busy, 'one render at a time');
      s.busy = true; await sleep(2); s.busy = false;
      s.sizes.push(size);
      return { width: size, height: Math.round(size / 1.5), pixels: new Uint8ClampedArray(4) };
    }, ...more };
  return s;
};
const pad = (session, more = {}) => ({ x: 0, y: 0, edit: () => 'a', session, mapKey: 'k', viewSize: 1600, aspect: 1.5,
  visible: true, disabled: false, resumeBase() {}, onChange() {}, onShow() {}, onLive() {}, ...more });

test('nine small frames fill the pad before any at the photo\'s size; a zoom renders only the large ones', async () => {
  const s = photo();
  mount(pad(s));
  await until(() => s.sizes.length >= 18, 'both sets rendered');
  assert.ok(s.sizes.slice(0, 9).every((n) => n <= 800 && n === s.sizes[0]), `small first: ${s.sizes}`);
  assert.deepEqual(s.sizes.slice(9), Array(9).fill(1600));
  s.sizes.length = 0;
  props = { ...props, viewSize: 1800 }; render();
  await until(() => s.sizes.length >= 9, 'the large set again');
  await sleep(400);
  assert.deepEqual(s.sizes, Array(9).fill(1800));
  // a slider alone renders nothing
  s.sizes.length = 0;
  props = { ...props, edit: () => 'b' }; render();
  await sleep(1000);
  assert.deepEqual(s.sizes, []);
  unmount();
});

test('the pad fills in its turn before the first sharp frame, and hands the engine back with its last picture', async () => {
  // a photo just opened: its sharp frame is asked for, so nothing is idle
  const s = photo({ idle: false, idleButBase: false });
  mount(pad(s));
  await sleep(500);
  assert.deepEqual(s.sizes, [], 'not before its turn');
  s.padsTurn = true;
  await until(() => s.ended, 'the turn handed back');
  assert.equal(s.sizes.length, 9, 'all nine, and none of the large ones');
  assert.equal(s.ended, 1);
  await sleep(900);
  assert.equal(s.sizes.length, 9, 'the large ones wait for the sharp frame');
  unmount();
});

test('the pad shows the opening photo\'s own picture, never the last photo\'s, until its frames are in', async () => {
  const drawn = [], ctx = new Proxy({}, { get: (_, k) => k === 'drawImage' ? (what) => drawn.push(what)
    : k === 'getImageData' ? (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) })
    : k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) })
    : k === 'putImageData' ? () => drawn.push('looks') : () => {}, set: () => true });
  const el = () => ({ width: 0, height: 0, getContext: () => ctx, getBoundingClientRect: () => ({ width: 30, height: 20 }) });
  const was = [document.createElement, globalThis.getComputedStyle, globalThis.__made];
  document.createElement = el;
  globalThis.getComputedStyle = () => ({ direction: 'ltr' });
  const canvas = el();
  globalThis.__made = (type, p) => { if (type === 'canvas') p.ref.current = canvas; };
  try {
    const old = photo(), next = photo({ imgid: 8 });
    mount(pad(old)); render();
    await until(() => old.sizes.length >= 18 && drawn.includes('looks'), 'the first photo fills the pad');
    drawn.length = 0;
    beginPadOpening(old);
    await sleep(20);
    assert.deepEqual(drawn, [], 'the last photo is gone at once');
    showPadOpening({ width: 3000, height: 2000 });
    await sleep(20);
    assert.equal(drawn.at(-1).width, 1000, 'the opening picture, made small');
    assert.ok(!drawn.includes('looks'));
    const shown = drawn.length;
    props = { ...props, session: next }; render();
    await sleep(20);
    assert.ok(drawn.length > shown && !drawn.includes('looks'), 'still it, for the new photo');
    await until(() => next.sizes.length && drawn.at(-1) === 'looks', 'then the new photo\'s looks');
    unmount();
  } finally { endPadOpening(); [document.createElement, globalThis.getComputedStyle, globalThis.__made] = was; }
});

test('one set serves both pad and drag when the requested resolutions match', async () => {
  const s = photo();
  mount(pad(s, { viewSize: 200 }));
  try {
    await until(() => s.sizes.length >= 9, 'surface filled');
    await sleep(600);
    assert.deepEqual(s.sizes, Array(9).fill(200));
    props = { ...props, viewSize: 1600 }; render();
    await until(() => s.sizes.length >= 18, 'zoom requests larger drag frames');
    assert.deepEqual(s.sizes.slice(9), Array(9).fill(1600));
  } finally { unmount(); }
});

test('a new dragKey renders the large frames again, not the pad\'s picture, and a drag blends them', async () => {
  const was = { style: globalThis.getComputedStyle, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame,
    element: document.createElement };
  document.createElement = flat;
  globalThis.getComputedStyle = () => ({ direction: 'ltr' });
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  const el = { setPointerCapture() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }) };
  const event = (x, y) => ({ button: 0, pointerId: 1, currentTarget: el, clientX: x + 100, clientY: 100 - y });
  // 1600: the drag has frames of its own; 200: it shares the surface's
  for (const viewSize of [1600, 200]) {
    const s = photo(), first = viewSize === 200 ? 9 : 18;
    mount(pad(s, { viewSize, dragKey: 'm1' }));
    try {
      await until(() => s.sizes.length >= first, 'filled');
      await sleep(700);
      assert.equal(s.sizes.length, first);
      s.sizes.length = 0;
      props = { ...props, dragKey: 'm2', edit: () => 'b' }; render();
      await until(() => s.sizes.length >= 9, `${viewSize}: the large set again`);
      await sleep(700);
      assert.deepEqual(s.sizes, Array(9).fill(viewSize));
      const changes = [];
      props = { ...props, onChange: (v) => changes.push(v) }; render();
      __pad.ref.current = el;
      __pad.onPointerDown(event(40, 30));
      __pad.onPointerMove(event(50, 30));
      assert.equal(changes.length, 0, `${viewSize}: blended, nothing sent to the engine`);
      __pad.onPointerUp(event(50, 30));
      assert.equal(changes.length, 1);
    } finally { unmount(); }
  }
  globalThis.getComputedStyle = was.style; globalThis.requestAnimationFrame = was.raf; globalThis.cancelAnimationFrame = was.caf;
  document.createElement = was.element;
});

test('a base render gives way to the small frames once, and is asked for again after them', async () => {
  let stops = 0, resumed = null;
  const s = photo({ idle: false, baseCanWait: true });
  s.stopBase = () => { stops++; s.idle = true; s.baseCanWait = false; return true; };
  // the base asked for again is in flight from then on
  mount(pad(s, { resumeBase: () => { resumed = s.sizes.length; s.idle = false; s.baseCanWait = true; } }));
  await until(() => resumed !== null, 'the base asked for again');
  assert.equal(resumed, 9);
  await sleep(1000);
  assert.equal(stops, 1, 'the large frames wait for the base');
  assert.ok(s.sizes.length <= 10, `${s.sizes}`);
  s.idle = true;
  await until(() => s.sizes.length >= 18, 'the large set once the base is done');
  unmount();
});

// a canvas of one value, blended as source-over does with globalAlpha
const flat = () => {
  const c = { width: 0, height: 0, value: null, draws: 0 };
  const g = { globalAlpha: 1, drawImage(from) {
    assert.ok(!from.closed, 'a frame still open');
    c.draws++;
    c.value = g.globalAlpha === 1 ? from.value : c.value + (from.value - c.value) * g.globalAlpha;
  } };
  c.getContext = () => g;
  return c;
};

test('a drag paints the blend straight into the viewer, and keeps its frames until it ends', async () => {
  const bitmaps = [], rows = [], raf = [];
  const was = { bitmap: globalThis.createImageBitmap, style: globalThis.getComputedStyle,
    raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  globalThis.createImageBitmap = async (i) => {
    const b = { width: i.width, height: i.height, value: i.data[0], closed: false, close() { b.closed = true; } };
    bitmaps.push(b);
    return b;
  };
  globalThis.getComputedStyle = () => ({ direction: 'ltr' });
  globalThis.requestAnimationFrame = (f) => raf.push(f);
  globalThis.cancelAnimationFrame = () => { raf.length = 0; };
  document.createElement = () => { const c = flat(); rows.push(c); return c; };
  // each place of the grid its own value: 10 for the top start, 90 for the bottom end
  const value = (i, j) => 10 * (j * 3 + i + 1);
  const s = photo();
  s.preview = async (size, look) => {
    s.sizes.push(size);
    const pixels = new Uint8ClampedArray(4);
    pixels[0] = value(look[LOOK_X] / 100 + 1, 1 - look[LOOK_Y] / 100);
    return { width: size, height: Math.round(size / 1.5), pixels };
  };
  // painted as the viewer does it, within onShow
  const changes = [], order = [], target = flat();
  const axes = { snap: 0, edges: {}, label: '', hint: '', text: () => '', parts: () => [],
    values: (x, y) => [[LOOK_X, x], [LOOK_Y, y]] };
  mount(pad(s, { viewSize: 200, axes, onShow: (p) => { order.push(p ? 'paint' : 'end'); p?.(target); },
    onChange: (v) => { changes.push(v); order.push('edit'); } }));
  try {
    await until(() => bitmaps.length >= 9, 'the frames');
    await sleep(600);
    const el = { setPointerCapture() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }) };
    const event = (x, y) => ({ button: 0, pointerId: 1, currentTarget: el, clientX: x + 100, clientY: 100 - y });
    // the pad's own element, which the hooks here never mount
    __pad.ref.current = el;
    const at = (x, y) => {
      const { i, j, fx, fy } = blendAt(x, y);
      const top = value(i, j) * (1 - fx) + value(i + 1, j) * fx, low = value(i, j + 1) * (1 - fx) + value(i + 1, j + 1) * fx;
      return top * (1 - fy) + low * fy;
    };
    // each move asks for one paint, in the next animation frame
    const paint = () => {
      const before = order.length;
      target.draws = 0; target.value = null;
      assert.equal(raf.length, 1, 'one frame asked for');
      raf.splice(0).forEach((f) => f());
      assert.deepEqual(order.slice(before), ['paint']);
    };
    __pad.onPointerDown(event(40, 30));
    paint();
    assert.ok(Math.abs(target.value - at(40, 30)) < 1e-6, `${target.value}`);
    assert.deepEqual([target.width, target.height], [200, 133]);
    assert.equal(rows.length, 1, 'one scratch row, and no copy of the whole blend');
    // [x, y, frames drawn]: corners one, the axes two, between them two and the row
    for (const [x, y, draws] of [[100, 100, 1], [-100, -100, 1], [100, -100, 1], [-100, 100, 1], [0, 0, 1],
                                 [50, 0, 2], [-50, 100, 2], [0, 50, 2], [100, -50, 2], [-100, 50, 2], [-60, -35, 3]]) {
      __pad.onPointerMove(event(x, y));
      paint();
      assert.ok(Math.abs(target.value - at(x, y)) < 1e-6, `${x},${y}: ${target.value} for ${at(x, y)}`);
      assert.equal(target.draws, draws, `${x},${y}`);
    }
    assert.equal(changes.length, 0, 'no edit until the drag ends');
    // a zoom and a change of the photo's shape replace the frames mid-drag
    props = { ...props, viewSize: 1600, mapKey: 'k2' }; render();
    await until(() => bitmaps.length >= 27, 'both new sets');
    __pad.onPointerMove(event(20, 70));
    paint();
    assert.ok(Math.abs(target.value - at(20, 70)) < 1e-6);
    assert.ok(bitmaps.slice(0, 9).every((b) => !b.closed), 'held through the drag');
    __pad.onPointerUp(event(20, 70));
    assert.deepEqual(changes, [[[LOOK_X, 20], [LOOK_Y, 70]]]);
    assert.deepEqual(order.slice(-2), ['edit', 'end'], 'the edit goes in before the blend is let go');
    assert.ok(bitmaps.slice(0, 9).every((b) => b.closed), 'closed once released');
    assert.ok(bitmaps.slice(9).every((b) => !b.closed));
  } finally {
    unmount();
    globalThis.createImageBitmap = was.bitmap; globalThis.getComputedStyle = was.style;
    globalThis.requestAnimationFrame = was.raf; globalThis.cancelAnimationFrame = was.caf;
  }
});

test('a drag ends with its photo: the next one is not painted over or edited', async () => {
  const was = { style: globalThis.getComputedStyle, raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame,
    bitmap: globalThis.createImageBitmap, element: document.createElement };
  const raf = [];
  let bitmaps = [];
  globalThis.createImageBitmap = async (i) => {
    const b = { width: i.width, height: i.height, closed: false, close() { b.closed = true; } };
    bitmaps.push(b);
    return b;
  };
  document.createElement = flat;
  globalThis.getComputedStyle = () => ({ direction: 'ltr' });
  globalThis.requestAnimationFrame = (f) => raf.push(f);
  globalThis.cancelAnimationFrame = () => { raf.length = 0; };
  const el = { setPointerCapture() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }) };
  const event = (x, y) => ({ button: 0, pointerId: 1, currentTarget: el, clientX: x + 100, clientY: 100 - y });
  const axes = { snap: 0, edges: {}, label: '', hint: '', text: (x, y) => `${x},${y}`, parts: () => [],
    values: (x, y) => [[LOOK_X, x], [LOOK_Y, y]] };
  try {
    // blended from the frames, or sent to the engine at each move; the photo
    // replaced in the page, or only on its way out, noticed by the next move,
    // the release or a paint already asked for
    for (const blended of [true, false]) for (const by of ['replaced', 'move', 'release', 'paint']) {
      const what = `${blended ? 'blended' : 'sent'}, ${by}`, leaving = by !== 'replaced';
      bitmaps = [];
      const shown = [], live = [], changes = [], first = photo();
      mount(pad(first, { viewSize: 200, axes, onShow: (p, dropped) => shown.push(p ? 'paint' : dropped ? 'dropped' : 'end'),
        onLive: (v) => live.push(v), onChange: (v) => changes.push(v) }));
      if (blended) { await until(() => first.sizes.length >= 9, 'the frames'); await sleep(600); }
      __pad.ref.current = el;
      __pad.onPointerDown(event(40, 30));
      assert.equal(changes.length, blended ? 0 : 1, what);
      if (blended) { raf.splice(0).forEach((f) => f()); assert.deepEqual(shown, ['paint'], what); }
      __pad.onPointerMove(event(50, 30));   // a paint still waiting for its frame
      changes.length = 0;
      if (leaving) first.closing = true;
      else { props = { ...props, session: photo({ imgid: 8 }), mapKey: 'k8' }; render(); }
      if (by === 'move') __pad.onPointerMove(event(60, 60));
      if (by === 'release') __pad.onPointerUp(event(50, 30));
      raf.splice(0).forEach((f) => f());
      if (blended) assert.deepEqual(shown, ['paint', 'dropped'], `${what}: at once`);
      __pad.onPointerMove(event(70, 70));
      __pad.onPointerUp(event(70, 70));
      raf.splice(0).forEach((f) => f());
      assert.deepEqual(changes, [], `${what}: no edit for the next photo`);
      assert.deepEqual(shown, blended ? ['paint', 'dropped'] : [], what);
      if (blended) assert.equal(live.at(-1), null, what);
      render();
      assert.equal(__pad['aria-valuetext'], '0,0', `${what}: the dot is back at the photo's own place`);
      // the pad works on the new photo
      if (!leaving) {
        __pad.onPointerDown(event(-20, 10));
        __pad.onPointerUp(event(-20, 10));
        assert.deepEqual(changes, [[[LOOK_X, -20], [LOOK_Y, 10]]], what);
      }
      unmount();
      assert.ok(bitmaps.every((b) => b.closed), `${what}: no frame left open`);
    }
  } finally {
    globalThis.getComputedStyle = was.style; globalThis.requestAnimationFrame = was.raf; globalThis.cancelAnimationFrame = was.caf;
    globalThis.createImageBitmap = was.bitmap; document.createElement = was.element;
  }
});

test('each pad knows the edits of every panel, though its panel is given only its own values', async () => {
  const { PanelView, PanelWidget } = await import('../app/src/PanelView.tsx');
  const { MoodPanel } = await import('../app/src/MoodPanel.tsx');
  const { panels } = await import('../app/src/manifest.ts');
  const { settings } = await import('../app/src/settings.ts');
  settings.set('immage.colorgrading.view', 'mood'); settings.set('immage.basic.view', 'look');
  const histograms = { subscribe: () => () => {}, get: () => null }, mood = {}, lookView = { size: 1600, aspect: 1.5, show() {}, resumeBase() {} };
  // Advanced mode's own, passed on as App makes them: they do draw a panel again
  const PASSED_ON = new Set(['photos', 'onTurn', 'onPicked', 'onAdvancedEdit', 'onToneMapperGuard']);
  for (const [id, view, own, other] of [['colorgrading', MoodPanel, ['mood_x', 'mood_y'], 'exposure'],
                                        ['basic', LookPad, ['look_x', 'look_y'], 'vig_amount']]) {
    let values = { exposure: 0, crop_l: 0, cg_mid_sat: 0, vig_amount: 0, profile: 0, mood_x: 0, mood_y: 0, look_x: 0, look_y: 0, look_strength: 100 };
    const session = photo({ neutral: {}, context: {}, raw: true, toneMappable: true, foreign: [], adjustedModules: () => [],
      cardsShown: new Set(), values: { ...values } });
    const panel = panels.find((p) => p.id === id);
    // one panel that stays mounted, as App draws it: its handlers new each time
    let hooks = [], widget = null, drawn = 0, pad = null;
    const draw = () => {
      const made = [];
      globalThis.__made = (type, p) => made.push([type, p]);
      try {
        slots = hooks; takeEffects(); at = 0;
        PanelView({ panel, open: true, session, sessionRevision: 1, values, histograms, lookView, mood, photos: [], pick: null,
          onToggle() {}, onChange() {}, onChangeMany() {}, onPreview() {}, onTurn() {}, onPicked() {}, onAdvancedEdit() {},
          onToneMapperGuard() {}, onJumpAdvanced() {}, onPeek() {}, onOptionPreview() {} });
        const run = takeEffects(); run.forEach((f) => f());
        const next = made.find(([type]) => type === PanelWidget)[1];
        const changed = widget ? [...new Set([...Object.keys(widget), ...Object.keys(next)])].filter((k) => !Object.is(widget[k], next[k]) && !PASSED_ON.has(k)) : ['mount'];
        widget = next;
        // as memo does
        if (!changed.length) return changed;
        drawn++; made.length = 0; slots = []; at = 0;
        PanelWidget.type(widget);
        takeEffects();
        pad = made.find(([type]) => type === view)[1];
        return changed;
      } finally { globalThis.__made = null; }
    };
    // the session has an edit at once, the page's values a frame later
    const edit = (change) => Object.assign(session.values, change);
    const publish = () => { values = { ...session.values }; return draw(); };
    draw();
    let key = pad.edit(), map = pad.mapKey;
    assert.ok(map, id);
    assert.deepEqual(draw(), [], `${id}: nothing changed`);
    edit({ [other]: 1 });
    assert.notEqual(pad.edit(), key, `${id}: ${other} in another panel, before the page has drawn it`);
    key = pad.edit();
    assert.deepEqual(publish(), [], `${id}: ${other} is nothing this panel is given`);
    assert.equal(drawn, 1, id);
    assert.equal(pad.edit(), key, id);
    for (const pos of own) { edit({ [pos]: 50 }); publish(); assert.equal(pad.edit(), key, `${id}: ${pos}, the dot's own place`); }
    assert.equal(pad.mapKey, map, `${id}: no slider renders the map again`);
    // a ball, and the measurements the first Mood edit saves: the pad's
    // picture stays, a drag's frames render again
    if (id === 'colorgrading') for (const change of [{ mood_l22: 0.3, mood_hue0: 120 }, { mood_str0: 30 }]) {
      const drag = pad.dragKey;
      edit(change); publish();
      assert.equal(pad.mapKey, map, `${Object.keys(change)}: the picture stays`);
      assert.notEqual(pad.dragKey, drag, `${Object.keys(change)}: a drag's frames do not`);
    }
    for (const shape of [{ crop_l: 0.1 }, { profile: 3 }]) {
      edit(shape); publish();
      assert.notEqual(pad.mapKey, map, `${id}: ${Object.keys(shape)} does`);
      map = pad.mapKey;
    }
  }
});

test('the text and the balls under the Mood pad follow the dot while it is dragged', async () => {
  const { MoodPanel } = await import('../app/src/MoodPanel.tsx');
  const made = [];
  globalThis.__made = (type, p) => made.push([type, p]);
  const last = (of) => made.filter(([type, p]) => of(type, p)).at(-1)[1];
  const text = () => last((type, p) => type === 'span' && p.className === 'look-value').children;
  const ball = () => last((type, p) => typeof p.size === 'number' && p.kind?.k === 0).size;
  const live = async (v) => { last((type) => type === LookPad).onLive(v); await sleep(0); };
  try {
    mount({ values: { mood_x: 0, mood_y: 0, mood_l22: 0.3, mood_l50: 0.5, mood_c985: 0.1, mood_hue0: 120 }, session: null, disabled: false, visible: true, mapKey: 'k', edit: () => 'e', viewSize: 800, aspect: 1.5,
      onShow() {}, resumeBase() {}, onChange() {}, subject: { picking: null, busy: false, canSmaller: false, canBigger: false, onArm() {}, onStep() {}, onClear() {} } }, MoodPanel);
    const neutral = text(), size = ball();
    await live({ x: 50, y: 40 });
    assert.equal(text(), 'Muted 50 \u00b7 Airy 40');
    assert(ball() < size, 'a weaker color, a smaller ball');
    await live({ x: -20, y: -10 });
    assert.equal(text(), 'Rich 20 \u00b7 Deep 10');
    // let go: the photo's own values again
    await live(null);
    assert.equal(text(), neutral);
    assert.equal(ball(), size);
  } finally { globalThis.__made = null; unmount(); }
});
