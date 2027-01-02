// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for app/src/mcp/tools.ts: runToneequal, auto (tone, agx_levels,
// toneequal_exposure/contrast, unknown tool), look (set/amount/no-op),
// setAdjustments (rejection, touched, also_changed), and applyPreset (rawOnly,
// module preset applicability, tone-mapper handoff).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.__invoke = async () => ({});
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const { TM_AGX, TM_SIGMOID, allControls } = await import('../app/src/manifest.ts');
const T = await import('../app/src/mcp/tools.ts');

const defaults = () => Object.fromEntries(allControls.map((c) => [c.id, c.neutral ?? 0]));

function makeCtx(overrides = {}) {
  const base = defaults();
  const s = {
    async withCameraMatch(values) { return values; },
    imgid: 42,
    raw: true,
    toneMappable: true,
    context: { sensor: 'bayer', sensorWidth: 4000, sensorHeight: 3000, orientation: 0, camera: 0 },
    values: { ...base, tm_mode: TM_AGX, exposure: 0, contrast: 0, ...(overrides.values ?? {}) },
    neutral: { ...base },
    customHsl: overrides.customHsl ?? [],
    look: overrides.look ?? null,
    lookPath: overrides.lookPath ?? null,
    lookAmount: overrides.lookAmount ?? 100,
    moduleStates: overrides.moduleStates ?? new Map(),
    presetsByOp: overrides.presetsByOp ?? {},
    baselineEnded: 0,
    setFieldsCalls: [],
    appliedPresets: [],
    disabledOtherTm: [],
    endBaseline() { this.baselineEnded++; },
    setMany(entries) {
      for (const [k, v] of entries) this.values[k] = v;
    },
    setCustomHsl(list) { this.customHsl = [...list]; },
    setFields(op, priority, fields) { this.setFieldsCalls.push({ op, priority, fields }); },
    async loadPresets(op) { return this.presetsByOp[op] ?? []; },
    applyPreset(op, priority, name) {
      this.appliedPresets.push({ op, priority, name });
      this.moduleStates.set(`${op}#${priority}`, { enabled: true });
    },
    disableOtherToneMappers(keep) { this.disabledOtherTm.push(keep); },
    setLook(path, name) { this.lookPath = path; this.look = name; this.lookAmount = 100; },
    setLookAmount(amount) { this.lookAmount = amount; },
    ...overrides.session,
  };
  let touched = 0;
  let mutated = 0;
  const ctx = {
    s,
    async step() {},
    mutate(fn) { mutated++; return fn(); },
    touched() { touched++; },
    get touchedCount() { return touched; },
    get mutatedCount() { return mutated; },
  };
  return ctx;
}

test('runToneequal and auto(toneequal_*): refuses when off, applies boost and ends baseline when changed', async () => {
  // 1) Tone equalizer off -> throws
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'settings_set' || cmd === 'settings_all') return {};
    if (cmd === 'instances') return [{ op: 'toneequal', owner: null, priority: 0, name: '', enabled: false }];
    throw new Error(`unexpected ${cmd}`);
  };
  const ctxOff = makeCtx();
  await assert.rejects(() => T.auto(ctxOff, { tool: 'toneequal_exposure' }), /tone equalizer is off/);
  assert.equal(ctxOff.touchedCount, 0);

  // 2) Tone equalizer on, value differs from current -> ends baseline, sets exposure_boost, marks touched
  const seen = [];
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'settings_set' || cmd === 'settings_all') return {};
    seen.push([cmd, args]);
    if (cmd === 'instances') return [{ op: 'toneequal', owner: null, priority: 0, name: '', enabled: true }];
    if (cmd === 'toneequal_auto') return 1.25;
    if (cmd === 'get_params') return { modules: { 'toneequal@0': { params: { exposure_boost: 0.0 } } } };
    throw new Error(`unexpected ${cmd}`);
  };
  const ctxOn = makeCtx();
  const res = await T.auto(ctxOn, { tool: 'toneequal_exposure' });
  assert.equal(res.field, 'exposure_boost');
  assert.equal(res.value, 1.25);
  assert.equal(ctxOn.s.baselineEnded, 1);
  assert.deepEqual(ctxOn.s.setFieldsCalls, [{ op: 'toneequal', priority: 0, fields: { exposure_boost: 1.25 } }]);
  assert.equal(ctxOn.touchedCount, 1);

  // 3) Tone equalizer contrast boost when value already matches -> does not end baseline
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'settings_set' || cmd === 'settings_all') return {};
    if (cmd === 'instances') return [{ op: 'toneequal', owner: null, priority: 0, name: '', enabled: true }];
    if (cmd === 'toneequal_auto') return 0.5;
    if (cmd === 'get_params') return { modules: { 'toneequal@0': { params: { contrast_boost: 0.5 } } } };
    throw new Error(`unexpected ${cmd}`);
  };
  const ctxSame = makeCtx();
  const res2 = await T.auto(ctxSame, { tool: 'toneequal_contrast' });
  assert.equal(res2.field, 'contrast_boost');
  assert.equal(res2.value, 0.5);
  assert.equal(ctxSame.s.baselineEnded, 0, 'unchanged boost must not end baseline');
});

test('auto(agx_levels) refuses when AgX is not active and applies black/white EV when active', async () => {
  const ctxSig = makeCtx({ values: { tm_mode: TM_SIGMOID } });
  await assert.rejects(() => T.auto(ctxSig, { tool: 'agx_levels' }), /AgX is not this photo's tone mapper/);

  globalThis.__invoke = async (cmd) => {
    if (cmd === 'settings_set' || cmd === 'settings_all') return {};
    if (cmd === 'agx_auto') return { black_ev: -8.5, white_ev: 4.2 };
    throw new Error(`unexpected ${cmd}`);
  };
  const ctxAgx = makeCtx({ values: { tm_mode: TM_AGX } });
  const res = await T.auto(ctxAgx, { tool: 'agx_levels' });
  assert.equal(ctxAgx.s.values.agx_black, -8.5);
  assert.equal(ctxAgx.s.values.agx_white, 4.2);
  assert.equal(ctxAgx.touchedCount, 1);
  assert.ok('agx_black' in res.simple_controls_changed);

  await assert.rejects(() => T.auto(ctxAgx, { tool: 'bogus' }), /tool is one of/);
});

test('auto(tone) measures without the Look pad and puts it back, after an error too', async () => {
  const stats = Buffer.from('{}'), head = Buffer.alloc(12);
  head.writeUInt32LE(2, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(stats.length, 8);
  const zones = Buffer.concat([head, stats, Buffer.from([60, 90, 110, 140])]);
  for (const fails of [false, true]) {
    const seen = [];
    const ctx = makeCtx({ values: { look_x: 40, look_y: -60, contrast: 25 }, session: {
      async preview() { seen.push([this.values.look_x, this.values.look_y]);
        return { width: 2, height: 2, pixels: new Uint8ClampedArray(16).map((_, i) => 40 + i * 10) }; },
    } });
    globalThis.__invoke = async (cmd) => {
      seen.push([ctx.s.values.look_x, ctx.s.values.look_y]);
      if (cmd === 'zones') return zones.buffer.slice(zones.byteOffset, zones.byteOffset + zones.length);
      if (cmd === 'agx_auto') { if (fails) throw new Error('no range'); return { black_ev: -8, white_ev: 4 }; }
      return {};
    };
    if (fails) await assert.rejects(T.auto(ctx, { tool: 'tone' }), /no range/);
    else await T.auto(ctx, { tool: 'tone' });
    assert.ok(seen.length >= 2);
    for (const at of seen) assert.deepEqual(at, [0, 0], 'measured with the pad at its center');
    assert.deepEqual([ctx.s.values.look_x, ctx.s.values.look_y], [40, -60]);
  }
});

test('look: sets path/name/amount, marks touched only on real change, and ends baseline only on change', async () => {
  const ctx = makeCtx();
  const r1 = await T.look(ctx, { path: '/looks/warm.dtstyle', name: 'Warm', amount: 65 });
  assert.deepEqual(r1, { look: 'Warm', amount: 65 });
  assert.equal(ctx.s.baselineEnded, 1);
  assert.equal(ctx.touchedCount, 1);

  // Re-applying identical look and amount -> no baseline end, no extra touched
  const r2 = await T.look(ctx, { path: '/looks/warm.dtstyle', name: 'Warm', amount: 65 });
  assert.deepEqual(r2, { look: 'Warm', amount: 65 });
  assert.equal(ctx.s.baselineEnded, 1);
  assert.equal(ctx.touchedCount, 1);
});

test('setAdjustments: rejects invalid controls without mutating, applies valid ones and marks touched', async () => {
  const ctx = makeCtx();
  await assert.rejects(() => T.setAdjustments(ctx, { values: { exposure: 0.5, not_a_real_control: 1 } }), /nothing was changed/);
  assert.equal(ctx.mutatedCount, 0);
  assert.equal(ctx.s.values.exposure, 0);

  const res = await T.setAdjustments(ctx, { values: { exposure: 0.75 } });
  assert.deepEqual(res.applied, ['exposure']);
  assert.equal(ctx.s.values.exposure, 0.75);
  assert.equal(ctx.touchedCount, 1);
  assert.equal(ctx.s.baselineEnded, 1);
});

test('applyPreset: enforces rawOnly and modulePreset applicability, and disables other tone mappers', async () => {
  const userPresets = [
    { id: 'u-raw', name: 'RawOnly', group: 'User', rawOnly: true, values: { exposure: 0.5 } },
    { id: 'u-tm', name: 'WithAgx', group: 'User', values: { exposure: 0.25 }, modulePresets: [{ op: 'agx', name: 'Smooth', version: 1 }] },
  ];
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'presets_load') return { version: 3, presets: userPresets };
    if (cmd === 'settings_set' || cmd === 'settings_all') return {};
    throw new Error(`unexpected ${cmd}`);
  };
  try {
    // 1) rawOnly refused on non-RAW photo
    const ldr = makeCtx({ session: { raw: false } });
    await assert.rejects(() => T.applyPreset(ldr, { name: 'RawOnly' }), /RAW photos only/);

    // 2) modulePreset not applicable -> refused before mutating
    const noPreset = makeCtx({ presetsByOp: { agx: [{ name: 'Smooth', version: 1, applicable: false }] } });
    await assert.rejects(() => T.applyPreset(noPreset, { name: 'WithAgx' }), /does not apply to this photo/);
    assert.equal(noPreset.mutatedCount, 0);

    // 3) applicable tone-mapper modulePreset -> applied and disables other tone mappers
    const ok = makeCtx({ presetsByOp: { agx: [{ name: 'Smooth', version: 1, applicable: true }] } });
    const res = await T.applyPreset(ok, { name: 'WithAgx' });
    assert.equal(res.preset.name, 'WithAgx');
    assert.deepEqual(res.module_presets, ['agx: Smooth']);
    assert.deepEqual(ok.s.appliedPresets, [{ op: 'agx', priority: 0, name: 'Smooth' }]);
    assert.deepEqual(ok.s.disabledOtherTm, [{ op: 'agx', priority: 0 }]);
    assert.equal(ok.touchedCount >= 1, true);
  } finally {
    globalThis.__invoke = async () => ({});
  }
});

test('applyPreset: a film simulation does not replace a negative conversion unasked', async () => {
  globalThis.__invoke = async (cmd) => cmd === 'presets_load'
    ? { version: 3, presets: [{ id: 'u-film', name: 'FilmPreset', group: 'User', values: { sf_on: 1 } }] } : {};
  const ctx = makeCtx({ values: { neg_on: 1, sf_on: 0 } });
  await assert.rejects(T.applyPreset(ctx, { name: 'FilmPreset' }), /converted negative/);
  assert.deepEqual([ctx.s.values.neg_on, ctx.s.values.sf_on, ctx.mutatedCount], [1, 0, 0]);
});

test('setAdjustments: an AgX profile switches the photo to AgX, as the Profile menu does', async () => {
  const { setUserProfiles, AGX_USER_FIRST } = await import('../app/src/manifest.ts');
  const ctx = makeCtx({ values: { tm_mode: TM_SIGMOID } });
  const reply = await T.setAdjustments(ctx, { values: { profile: 12 } });
  assert.deepEqual([ctx.s.values.profile, ctx.s.values.tm_mode], [12, TM_AGX]);
  assert.deepEqual(ctx.s.disabledOtherTm, [{ op: 'agx', priority: 0 }]);
  assert.deepEqual(reply.applied, ['profile']);
  // a color balance profile leaves the tone mapper
  const kept = makeCtx({ values: { tm_mode: TM_SIGMOID, profile: 0 } });
  await T.setAdjustments(kept, { values: { exposure: 1 } });
  assert.equal(kept.s.values.tm_mode, TM_SIGMOID);
  // a user's own comes with its black and white, unless the call gives them
  setUserProfiles([{ value: AGX_USER_FIRST, label: 'Mine', params: { range_black_relative_ev: -7, range_white_relative_ev: 5 } }]);
  try {
    const own = makeCtx({ values: { agx_black: -10, agx_white: 6.5 } });
    await T.setAdjustments(own, { values: { profile: AGX_USER_FIRST, agx_white: 4 } });
    assert.deepEqual([own.s.values.agx_black, own.s.values.agx_white], [-7, 4]);
  } finally { setUserProfiles([]); }
});

test('AI Denoise in place is refused until the user allowed it in Immage', async () => {
  const on = { values: { aidn_on: 1 } };
  settings.set('immage.aidenoiseMode', 'dng');
  const ctx = makeCtx();
  await assert.rejects(() => T.setAdjustments(ctx, on), /in place is off/);
  assert.equal(ctx.s.values.aidn_on, 0);
  assert.equal(ctx.mutatedCount, 0);
  // a photo that has the edit already can be adjusted and turned off
  const has = makeCtx({ values: { aidn_on: 1 } });
  await T.setAdjustments(has, { values: { aidn_on: 0 } });
  assert.equal(has.s.values.aidn_on, 0);
  settings.set('immage.aidenoiseMode', 'inplace');
  await T.setAdjustments(ctx, on);
  assert.equal(ctx.s.values.aidn_on, 1);
  settings.set('immage.aidenoiseMode', 'dng');
});
