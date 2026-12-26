// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for mcp/controls.ts (routed negative controls, NO_TM_CHOICES,
// film tool refusals, step snapping), mcp/film.ts (filmStepDetail), and
// mcp/presets.ts (findPreset duplicate-name and Group/Name resolution).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){return {};}export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export async function listen(){return()=>{};}', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { NO_TM_CHOICES, TM_AGX, TM_NONE, allControls, routedControl } = await import('../app/src/manifest.ts');
const { listed, check, panelControls, index } = await import('../app/src/mcp/controls.ts');
const { filmStepDetail } = await import('../app/src/mcp/film.ts');
const { findPreset } = await import('../app/src/mcp/presets.ts');
const { SF_FIELDS, SF_PRESETS, presetLabel, sfId } = await import('../app/src/spektrafilm.ts');

function fakeSession(overrides = {}) {
  const neutral = Object.fromEntries(allControls.map((c) => [c.id, c.neutral ?? 0]));
  return {
    raw: true,
    toneMappable: true,
    context: {},
    neutral,
    values: { ...neutral, tm_mode: TM_AGX, ...(overrides.values ?? {}) },
    ...overrides,
  };
}

test('mcp/controls: converted negative routes temp/tint/whites/dehaze to negative controls', () => {
  const normal = listed(fakeSession());
  assert.ok(normal.has('temp') && normal.has('tint') && normal.has('whites') && normal.has('dehaze'));

  const negSess = fakeSession({ values: { neg_on: 1, tm_mode: TM_AGX } });
  const neg = listed(negSess);
  for (const id of ['temp', 'tint', 'whites', 'dehaze']) {
    assert.equal(neg.has(id), false, `${id} is replaced by negative control`);
    const target = routedControl(normal.get(id).c, negSess.values);
    assert.notEqual(target.id, id);
    assert.ok(neg.has(target.id), `expected routed control ${target.id} to be listed`);
  }
});

test('mcp/controls: check enforces NO_TM_CHOICES, film tool guards, bounds, and step snapping', () => {
  const noTmIds = Object.keys(NO_TM_CHOICES);
  assert.ok(noTmIds.length > 0, 'NO_TM_CHOICES must be non-empty');
  const firstNoTm = noTmIds[0];

  // Refuses 0 when photo is not tone-mappable
  const nonTm = fakeSession({ toneMappable: false, values: { tm_mode: TM_NONE } });
  const r1 = check(nonTm, { [firstNoTm]: 0 });
  assert.equal(r1.rejected.length, 1);
  assert.match(r1.rejected[0], /needs a tone mapper/);

  // Refuses 0 when tm_mode is switched to TM_NONE in the same request
  const rawTm = fakeSession({ toneMappable: true, values: { tm_mode: TM_AGX } });
  const r2 = check(rawTm, { tm_mode: TM_NONE, [firstNoTm]: 0 });
  assert.equal(r2.rejected.length, 1);
  assert.match(r2.rejected[0], /needs a tone mapper/);

  // Film tool ids and film sliders while sf_on === 0 are refused with specific guidance
  const filmSlider = sfId(SF_FIELDS.find((f) => !['film_hash', 'paper_hash', 'scan_film'].includes(f.field)).field);
  const r3 = check(rawTm, { sf_on: 1, [filmSlider]: 0.5 });
  assert.equal(r3.rejected.length, 2);
  assert.match(r3.rejected[0], /apply_film_simulation/);
  assert.match(r3.rejected[1], /turn the film simulation on first/);

  // Invalid shapes, non-finite numbers, out-of-range, and step snapping
  assert.equal(check(rawTm, {}).rejected.length, 1);
  assert.equal(check(rawTm, []).rejected.length, 1);
  const r4 = check(rawTm, { exposure: Number.NaN, contrast: 9999 });
  assert.equal(r4.rejected.length, 2);
  const r5 = check(rawTm, { exposure: 0.1234 });
  assert.equal(r5.rejected.length, 0);
  assert.equal(r5.entries.length, 1);
  assert.ok(r5.snapped.exposure, 'off-step exposure should record snapped entry');
  assert.equal(r5.snapped.exposure.asked, 0.1234);

  // panelControls and index
  assert.throws(() => panelControls(rawTm, 'no-such-panel'), /no panel is called/);
  assert.ok(index(rawTm).some((p) => p.id === 'basic' && p.controls > 0));
});

test('mcp/film: filmStepDetail prioritizes film, resolves preset label, and falls back to paper', () => {
  const firstPreset = SF_PRESETS[0];
  assert.ok(firstPreset, 'SF_PRESETS must have at least one preset');
  assert.equal(filmStepDetail({ film: 'HP5', preset: firstPreset.name, paper: 'Glossy' }), 'HP5');
  assert.equal(filmStepDetail({ preset: firstPreset.name }), presetLabel(firstPreset.name).label);
  assert.equal(filmStepDetail({ preset: 'Custom Unknown Preset' }), 'Custom Unknown Preset');
  assert.equal(filmStepDetail({ paper: 'Kodak 2383' }), 'Kodak 2383');
  assert.equal(filmStepDetail({}), '');
});

test('mcp/presets: findPreset matches by id, name, Group/Name, and errors on duplicates or unknown', () => {
  const presets = [
    { id: 'p-1', group: 'Color', name: 'Warm', values: {} },
    { id: 'p-2', group: 'B&W', name: 'Warm', values: {} },
    { id: 'p-3', group: 'Color', name: 'Crisp', values: {} },
  ];
  assert.equal(findPreset(presets, 'p-2').id, 'p-2');
  assert.equal(findPreset(presets, 'crisp').id, 'p-3');
  assert.equal(findPreset(presets, 'b&w/warm').id, 'p-2');
  assert.throws(() => findPreset(presets, 'Warm'), /more than one preset is called Warm.*p-1.*p-2/);
  assert.throws(() => findPreset(presets, 'Missing'), /no preset is called Missing/);
});
