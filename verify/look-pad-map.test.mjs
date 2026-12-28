// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The order the Look pad's live map renders in: LookPad.tsx itself, on a few
// lines of hooks and a session that notes what it is asked for
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';

const real = createRequire(new URL('../app/package.json', import.meta.url))('react');
globalThis.window = globalThis;
globalThis.document = { documentElement: { lang: '', dir: '' }, visibilityState: 'visible' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.ImageData ??= class { constructor(p, w, h) { this.data = p; this.width = w; this.height = h; } };
globalThis.createImageBitmap = async (i) => ({ width: i.width, height: i.height, close() {} });

let slots = [], at = 0, effects = [];
const slot = (make) => slots[at++] ??= make();
const effect = (run, deps) => {
  const s = slot(() => ({}));
  if (s.deps && deps && deps.every((d, i) => Object.is(d, s.deps[i]))) return;
  s.deps = deps;
  effects.push(() => { s.off?.(); s.off = run(); });
};
globalThis.__react = { ...real,
  useRef: (v) => slot(() => ({ current: v })),
  useState: (v) => {
    const s = slot(() => ({ v }));
    return [s.v, (n) => { s.v = typeof n === 'function' ? n(s.v) : n; again(); }];
  },
  useEffect: effect, useLayoutEffect: effect,
};
await import('./load-app-ts.mjs');
registerHooks({
  resolve: (spec, ctx, next) => spec === 'react' ? { url: 'stub:react', shortCircuit: true }
    : spec === 'react/jsx-runtime'
      ? { url: 'data:text/javascript,export const jsx = () => null, jsxs = jsx, Fragment = null;', shortCircuit: true }
    : spec === './Preferences' && ctx.parentURL.endsWith('/LookPad.tsx')
      ? { url: 'data:text/javascript,export const editsOnCpu = () => false;', shortCircuit: true } : next(spec, ctx),
  load: (url, ctx, next) => url !== 'stub:react' ? next(url, ctx) : { format: 'module', shortCircuit: true,
    source: `const R = globalThis.__react; export default R;`
      + Object.keys(real).filter((k) => /^[A-Za-z]+$/.test(k)).map((k) => `export const ${k} = R.${k};`).join('') },
});
const { LookPad } = await import('../app/src/LookPad.tsx');

let props, queued = false;
function render() {
  at = 0;
  LookPad(props);
  const run = effects; effects = [];
  run.forEach((f) => f());
}
function again() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; render(); });
}
const mount = (p) => { slots = []; effects = []; props = p; render(); };
const unmount = () => { for (const s of slots) s.off?.(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => {
  for (let n = 0; n < 150; n++) { if (ok()) return; await sleep(50); }
  assert.fail(what);
};
const photo = (more = {}) => {
  const s = { imgid: 7, idle: true, idleButBase: true, baseCanWait: false, comparing: false, sizes: [],
    async preview(size) {
      assert.ok(!s.busy, 'one render at a time');
      s.busy = true; await sleep(2); s.busy = false;
      s.sizes.push(size);
      return { width: size, height: Math.round(size / 1.5), pixels: new Uint8ClampedArray(4) };
    }, ...more };
  return s;
};
const pad = (session, more = {}) => ({ x: 0, y: 0, edit: 'a', session, mapKey: 'k', viewSize: 1600, aspect: 1.5,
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
  props = { ...props, edit: 'b' }; render();
  await sleep(1000);
  assert.deepEqual(s.sizes, []);
  unmount();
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
