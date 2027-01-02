// SPDX-License-Identifier: GPL-3.0-or-later
// Moving one Basic slider keeps the module's other settings, also those past
// Basic's own range, which darktable and Advanced can set.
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
const { modules } = await import('../app/src/manifest.ts');

Session.prototype.loadMasks = async () => {};
Session.prototype.requestRender = () => {};
Session.prototype.refreshWb = async () => {};

function baseState(overrides = {}) {
  const state = {};
  for (const m of modules) {
    if (state[m.op]) continue;
    const defaults = Object.fromEntries((m.fields ?? []).map((f) => [f, 0]));
    state[m.op] = { enabled: false, params: { ...defaults }, defaults };
  }
  state.sharpen = {
    enabled: false,
    params: { amount: 0.5, radius: 2.0, threshold: 0.5, 'blend.details': 0 },
    defaults: { amount: 0.5, radius: 2.0, threshold: 0.5, 'blend.details': 0 },
  };
  state.grain = {
    enabled: false,
    params: { strength: 25, scale: 1600 / 213.2 },
    defaults: { strength: 25, scale: 1600 / 213.2 },
  };
  for (const [op, patch] of Object.entries(overrides)) {
    state[op] = { ...state[op], ...patch, params: { ...state[op].params, ...(patch.params ?? {}) } };
  }
  return state;
}

async function openWith(overrides, reply = {}, ...rest) {
  const state = baseState(overrides);
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'open_image') return { imgid: 1, sensor_width: 128, sensor_height: 96, orientation: 0, raw: true, ldr: false, fresh: false, edited: true, look: null, ...reply };
    if (cmd === 'get_params') return { modules: state };
    if (cmd === 'history') return [];
    if (cmd === 'masks') return [];
    if (cmd === 'spots') return { spots: [] };
    if (cmd === 'hsl_custom') return { colors: [] };
    return {};
  };
  return Session.open('synthetic.arw', null, () => ({ width: 128, height: 96 }), () => {}, (e) => { throw Error(e); }, ...rest);
}

test("the pad's turn is offered only with a reduced raw, and not to a background photo", async () => {
  const turn = async (reply, background = false) =>
    (await openWith({}, reply, background, null, false, () => true)).padTurn;
  assert.equal(await turn({ reduced: true }), 'due');
  assert.equal(await turn({ reduced: false }), null);
  assert.equal(await turn({}), null, 'an engine that does not say');
  assert.equal(await turn({ reduced: true }, true), null);
});

// [module, its settings, the control moved, the settings that must stay]
const CASES = [
  ['sharpen', { amount: 0.5, radius: 8, threshold: 30, 'blend.details': 0 }, 'usm_amount', 75, ['radius', 'threshold']],
  ['sharpen', { amount: 0.5, radius: 2, threshold: 0.5, 'blend.details': -0.4 }, 'usm_amount', 75, ['blend.details']],
  ['grain', { strength: 80, scale: 1600 / 213.2 }, 'grain_size', 50, ['strength']],
  ['grain', { strength: 20, scale: 100 / 213.2 }, 'grain_amount', 50, ['scale']],
];
for (const [op, params, control, value, stay] of CASES)
  test(`moving ${control} keeps ${op}'s ${stay.join(' and ')}`, async () => {
    const s = await openWith({ [op]: { enabled: true, params } });
    s.values[control] = value;
    const edit = s.moduleEdit(op);
    for (const field of stay) assert.ok(Math.abs(edit.params[field] - params[field]) < 1e-6, `${field}: ${params[field]} became ${edit.params[field]}`);
  });

test('a value past the track goes back on it when its own slider moves', async () => {
  const s = await openWith({ sharpen: { enabled: true, params: { amount: 0.5, radius: 8, threshold: 0.5, 'blend.details': 0 } } });
  assert.equal(s.values.usm_radius, 8);
  s.values.usm_radius = 2;
  assert.equal(s.moduleEdit('sharpen').params.radius, 2);
});
