// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// liveViewTransform.ts: the live view's rotate and flip, its stored choice and
// the pointer mapping the library-photo overlay's split line uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { rolldown } = await import(require.resolve('rolldown'));
const bundle = await rolldown({ input: fileURLToPath(new URL('../app/src/liveViewTransform.ts', import.meta.url)),
  plugins: [{ name: 'stub', resolveId(id) { if (id === './settings') return '\0' + id; },
    load(id) {
      if (id === '\0./settings') return 'const s = globalThis.__lvtStore; export default { get: (k) => s.get(k) ?? null, set: (k, v) => s.set(k, v) };';
    } }] });
const { output } = await bundle.generate({ format: 'esm' });
await bundle.close();
const store = globalThis.__lvtStore = new Map();
const { IDENTITY, isIdentity, loadTransform, saveTransform, stageStyle, toStage } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

const KEY = 'immage.liveViewTransform';
const ALL = [0, 1, 2, 3].flatMap((turns) => [false, true].map((flip) => ({ turns, flip })));

// What the browser does with stageStyle's transform to a point of the
// unrotated stage, as an offset from its center: rotate (clockwise on screen,
// y down), then mirror horizontally.
function toScreen(v, x, y) {
  const a = v.turns * Math.PI / 2, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
  const rx = x * c - y * s, ry = x * s + y * c;
  return { x: v.flip ? -rx : rx, y: ry };
}

test('the identity is no turn and no flip', () => {
  assert.equal(isIdentity(IDENTITY), true);
  for (const v of ALL) assert.equal(isIdentity(v), v.turns === 0 && !v.flip);
});

test('a saved choice is read back, and a missing or damaged one falls back to the identity', () => {
  store.clear();
  assert.deepEqual(loadTransform(), IDENTITY);
  for (const v of ALL) { saveTransform(v); assert.deepEqual(loadTransform(), v); }
  for (const raw of ['not json', '{"turns":4,"flip":true}', '{"turns":-1}', '{"turns":1.5}', '{"turns":"x","flip":"yes"}', '[]', 'null']) {
    store.set(KEY, raw);
    const v = loadTransform();
    assert.ok([0, 1, 2, 3].includes(v.turns), `turns in range for ${raw}`);
    assert.equal(typeof v.flip, 'boolean', `flip is a boolean for ${raw}`);
  }
  store.set(KEY, '{"turns":4,"flip":true}');
  assert.deepEqual(loadTransform(), { turns: 0, flip: true }, 'an out-of-range turn is dropped, the flip kept');
  store.set(KEY, '{"turns":2,"flip":"yes"}');
  assert.deepEqual(loadTransform(), { turns: 2, flip: false }, 'only a real true flips');
});

test('a quarter turn swaps the stage width and height; the transform turns and mirrors', () => {
  for (const v of ALL) {
    const st = stageStyle(v);
    const swapped = v.turns % 2 === 1;
    assert.equal(st.inlineSize, swapped ? '100cqh' : '100cqw');
    assert.equal(st.blockSize, swapped ? '100cqw' : '100cqh');
    assert.match(st.transform, new RegExp(`scaleX\\(${v.flip ? -1 : 1}\\) rotate\\(${v.turns * 90}deg\\)`));
    assert.match(st.transform, /^translate\(-50%, -50%\)/);
  }
});

test('toStage undoes the turn and flip for every choice', () => {
  const cx = 400, cy = 300;
  const points = [[10, 0], [0, 10], [37, -12], [-25, 41], [0, 0]];
  for (const v of ALL) for (const [x, y] of points) {
    const s = toScreen(v, x, y);
    const back = toStage(v, cx, cy, cx + s.x, cy + s.y);
    assert.ok(Math.abs(back.x - x) < 1e-9 && Math.abs(back.y - y) < 1e-9,
      `turns ${v.turns} flip ${v.flip}: (${x}, ${y}) came back as (${back.x}, ${back.y})`);
  }
});

test('the stage right edge is where the screen shows it after a turn or flip', () => {
  // the point 100 px right of the stage center, as the split line's handle
  // would sit, seen on screen for each choice
  const seen = (v) => toScreen(v, 100, 0);
  assert.deepEqual(seen({ turns: 0, flip: false }), { x: 100, y: 0 });
  assert.deepEqual(seen({ turns: 0, flip: true }), { x: -100, y: 0 }, 'flipped: on the left');
  assert.deepEqual(seen({ turns: 1, flip: false }), { x: 0, y: 100 }, 'quarter turn clockwise: below');
  assert.deepEqual(seen({ turns: 2, flip: false }), { x: -100, y: 0 }, 'half turn: on the left');
  assert.deepEqual(seen({ turns: 3, flip: false }), { x: 0, y: -100 }, 'three quarters: above');
  // and a pointer there maps back to the stage's right
  assert.deepEqual(toStage({ turns: 1, flip: false }, 0, 0, 0, 100), { x: 100, y: 0 });
  assert.deepEqual(toStage({ turns: 0, flip: true }, 0, 0, -100, 0), { x: 100, y: 0 });
});
