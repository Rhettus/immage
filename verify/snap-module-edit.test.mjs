// SPDX-License-Identifier: GPL-3.0-or-later
// Unit tests for Session.snap() and Session.moduleEdit() sibling preservation
// on readsPast controls and foreign-map skipping (G58).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
};
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke = (...a) => globalThis.__invoke(...a);', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');

const { Session } = await import('../app/src/session.ts');
const { perf } = await import('../app/src/perf.ts');
const { modules, mapsFor, controlById } = await import('../app/src/manifest.ts');

Session.prototype.loadMasks = async () => {};
Session.prototype.requestRender = () => {};
Session.prototype.refreshWb = async () => {};

const BANDS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'lavender', 'magenta'];

function colorequalDefaults() {
  const d = {};
  for (const b of BANDS) {
    d[`hue_${b}`] = 0;
    d[`sat_${b}`] = 1;
    d[`bright_${b}`] = 1;
  }
  return d;
}

function baseState(overrides = {}) {
  const state = {};
  for (const m of modules) {
    if (state[m.op]) continue;
    const defaults = Object.fromEntries((m.fields ?? []).map((f) => [f, 0]));
    state[m.op] = { enabled: false, params: { ...defaults }, defaults };
  }
  const ce = colorequalDefaults();
  state.colorequal = { enabled: false, params: { ...ce }, defaults: { ...ce } };
  for (const [op, patch] of Object.entries(overrides)) {
    state[op] = { ...state[op], ...patch, params: { ...state[op].params, ...(patch.params ?? {}) } };
  }
  return state;
}

async function openWith(overrides = {}) {
  storage.clear();
  const state = baseState(overrides);
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'open_image') return { imgid: 1, sensor_width: 128, sensor_height: 96, orientation: 0, raw: true, ldr: false, fresh: false, edited: true, look: null };
    if (cmd === 'get_params') return { modules: state };
    if (cmd === 'history') return [];
    if (cmd === 'spots') return { spots: [] };
    if (cmd === 'hsl_custom') return { colors: [] };
    return {};
  };
  return Session.open('synthetic.arw', null, () => ({ width: 128, height: 96 }), () => {}, (e) => { throw Error(e); });
}

test('snap preserves values past slider range on readsPast controls and clamps on bounded controls', async () => {
  const s = await openWith();
  const hslRed = controlById.get('hsl_sat_red');
  assert.equal(hslRed.readsPast, true);
  assert.equal(s.snap('hsl_sat_red', 180, 0), 180);
  assert.equal(s.snap('hsl_sat_red', -160, 0), -160);

  const sharpenRadius = controlById.get('usm_radius');
  assert.ok(!sharpenRadius.readsPast);
  assert.equal(s.snap('usm_radius', 8.0, 2.0), sharpenRadius.max);
  assert.equal(s.snap('usm_radius', 0.1, 2.0), sharpenRadius.min);

  // Float noise within half a step snaps to neutral; non-finite values return neutral.
  assert.equal(s.snap('hsl_sat_red', NaN, 0), 0);
  assert.equal(s.snap('hsl_sat_red', Infinity, 0), 0);
  assert.equal(s.snap('usm_radius', 2.0 + sharpenRadius.step * 0.4, 2.0), 2.0);
});

test('readsPast control preserves out-of-range imported HSL band when a sibling band is edited', async () => {
  const ce = colorequalDefaults();
  // sat_red = 1.9 corresponds to +180 on the ±100 hsl_sat_red slider (past max).
  ce.sat_red = 1.9;
  const s = await openWith({
    colorequal: { enabled: true, params: ce },
  });
  assert.ok(s.values.hsl_sat_red > 100, `expected unclamped hsl_sat_red > 100, got ${s.values.hsl_sat_red}`);

  // Move a sibling slider in the same module (hsl_hue_blue).
  s.values.hsl_hue_blue = 40;
  const edit = s.moduleEdit('colorequal');
  assert.equal(edit.enabled, true);
  assert.ok(
    Math.abs(edit.params.sat_red - 1.9) < 0.01,
    `sibling edit should preserve out-of-range sat_red=1.9, got ${edit.params.sat_red}`,
  );
  assert.ok(
    edit.params.hue_blue > 0,
    `edited sibling hue_blue should reflect new slider value, got ${edit.params.hue_blue}`,
  );
});

test('moduleEdit skips foreign maps by default so untouched foreign siblings are not overwritten', async () => {
  const s = await openWith();
  for (const m of mapsFor('colorequal')) s.foreign.add(m);
  s.values.hsl_sat_blue = 50;
  const skipped = s.moduleEdit('colorequal');
  assert.deepEqual(skipped.params, {});

  // Passing skip=() => false includes the map (used by copy/export comparison).
  const included = s.moduleEdit('colorequal', s.values, () => false);
  assert.ok('sat_blue' in included.params);
});
