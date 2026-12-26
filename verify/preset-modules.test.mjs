// SPDX-License-Identifier: GPL-3.0-or-later
// A preset carries no module choices, so its values switch a tool to the
// module they were written for (pasteDefaults.ts withModuleChoices): the
// built-in presets' Clarity did nothing under the preferred contrast & texture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
globalThis.window ??= globalThis;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');

const { withModuleChoices } = await import('../app/src/pasteDefaults.ts');
const { BUILTIN_PRESETS, presetValues } = await import('../app/src/Presets.tsx');
const { makeClip, loadCopyGroups } = await import('../app/src/CopySettings.tsx');
const { applyClip } = await import('../app/src/batchPaste.ts');
const { allControls, controlById, NEG_CHOICES, SF_CHOICES, TM_AGX } = await import('../app/src/manifest.ts');

const CT = 1, LOCAL = 0;   // mod_clarity: contrast & texture, local contrast
const defaults = () => Object.fromEntries(allControls.map((c) => [c.id, c.neutral ?? 0]));

function fakeSession(values = {}) {
  const s = {
    raw: true,
    toneMappable: true,
    lensEmbedded: false,
    values: { ...defaults(), tm_mode: TM_AGX, ...values },
    history: [],
    moduleStates: new Map(),
    customHsl: [],
    masks: [],
    look: null,
    lookAmount: 100,
    endBaseline() {},
    disableOtherToneMappers() {},
    replaceAgxLook() {},
    setMany(entries) { for (const [k, v] of entries) this.values[k] = v; },
    setCustomHsl(list) { this.customHsl = [...list]; },
    setLook(path, name) { this.look = name; },
    setLookAmount(a) { this.lookAmount = a; },
    isForeign() { return false; },
    setModuleState() {},
  };
  return s;
}

test('a preset Clarity switches a contrast & texture photo to local contrast', () => {
  const out = withModuleChoices({ clarity: 15, contrast: 15 }, { mod_clarity: CT });
  assert.equal(out.mod_clarity, LOCAL);
  assert.equal(out.clarity, 15);
});

test('a photo already on the module keeps it, and the values are not copied', () => {
  const values = { clarity: 15 };
  assert.equal(withModuleChoices(values, { mod_clarity: LOCAL }), values);
});

test("contrast & texture's details switch a local contrast photo to contrast & texture", () => {
  const out = withModuleChoices({ clarity: 0, detail_clarity_gain_medium: 0.4, detail_clarity_detail_level: 5 },
                                { mod_clarity: LOCAL });
  assert.equal(out.mod_clarity, CT);
});

test('neutral values, values for both modules and a named choice change nothing', () => {
  assert.equal(withModuleChoices({ clarity: 0 }, { mod_clarity: CT }).mod_clarity, undefined);
  assert.equal(withModuleChoices({ clarity: 10, detail_clarity_gain_medium: 0.2 }, { mod_clarity: CT }).mod_clarity, undefined);
  assert.equal(withModuleChoices({ clarity: 10, mod_clarity: CT }, { mod_clarity: CT }).mod_clarity, CT);
});

test('Texture switches on its own, from the tool its value belongs to', () => {
  const out = withModuleChoices({ texture: 20 }, { mod_texture: 1, mod_clarity: CT });
  assert.equal(out.mod_texture, 0);
  assert.equal(out.mod_clarity, undefined);
});

test('a photo without a choice yet is taken to be on the preferred module', () => {
  assert.equal(withModuleChoices({ clarity: 15 }, {}).mod_clarity, LOCAL);
});

test("every built-in preset with Clarity reaches a module that renders it", () => {
  for (const p of BUILTIN_PRESETS.filter((x) => (x.values.clarity ?? 0) !== 0)) {
    const out = withModuleChoices(presetValues(p), { mod_clarity: CT });
    assert.equal(out.mod_clarity, LOCAL, p.name);
  }
});

test('copy/paste across different module choices switches Clarity, Texture, and Sharpening to the copied module', () => {
  const groups = loadCopyGroups();

  // Clarity: Local Contrast (0) -> Contrast & Texture (1) and back
  const srcLocal = { ...defaults(), mod_clarity: LOCAL, clarity: 35 };
  const dstCt = fakeSession({ mod_clarity: CT, detail_clarity_gain_medium: 0.4 });
  applyClip(dstCt, makeClip(groups, srcLocal, undefined, []));
  assert.equal(dstCt.values.mod_clarity, LOCAL);
  assert.equal(dstCt.values.clarity, 35);

  const srcCt = { ...defaults(), mod_clarity: CT, detail_clarity_gain_medium: 0.45 };
  const dstLocal = fakeSession({ mod_clarity: LOCAL, clarity: 25 });
  applyClip(dstLocal, makeClip(groups, srcCt, undefined, []));
  assert.equal(dstLocal.values.mod_clarity, CT);
  assert.equal(dstLocal.values.detail_clarity_gain_medium, 0.45);

  // Texture: Diffuse (0) -> Contrast & Texture (1) and back
  const srcTexDiff = { ...defaults(), mod_texture: 0, texture: 28 };
  const dstTexCt = fakeSession({ mod_texture: 1, detail_texture_gain_fine: 0.3 });
  applyClip(dstTexCt, makeClip(groups, srcTexDiff, undefined, []));
  assert.equal(dstTexCt.values.mod_texture, 0);
  assert.equal(dstTexCt.values.texture, 28);

  // Sharpening: Diffuse or Sharpen (1) -> Sharpen (0) and back
  const srcDiffuse = { ...defaults(), mod_sharpening: 1, sharp_amount: 45 };
  const dstUsm = fakeSession({ mod_sharpening: 0, usm_amount: 30 });
  applyClip(dstUsm, makeClip(groups, srcDiffuse, undefined, []));
  assert.equal(dstUsm.values.mod_sharpening, 1);
  assert.equal(dstUsm.values.sharp_amount, 45);

  const srcUsm = { ...defaults(), mod_sharpening: 0, usm_amount: 60 };
  const dstDiffuse = fakeSession({ mod_sharpening: 1, sharp_amount: 40 });
  applyClip(dstDiffuse, makeClip(groups, srcUsm, undefined, []));
  assert.equal(dstDiffuse.values.mod_sharpening, 0);
  assert.equal(dstDiffuse.values.usm_amount, 60);
});

test('copy/paste with Negative or Film Simulation carries their forced module choices (NEG_CHOICES, SF_CHOICES)', () => {
  const negGroups = new Set(['negative']);
  const srcNeg = { ...defaults(), neg_on: 1, ...NEG_CHOICES };
  const dstNeg = fakeSession({ mod_contrast: 0, mod_saturation: 0, mod_tone: 0 });
  applyClip(dstNeg, makeClip(negGroups, srcNeg, undefined, []));
  for (const [k, v] of Object.entries(NEG_CHOICES)) {
    assert.equal(dstNeg.values[k], v, `negative copy must carry ${k}`);
  }

  const sfGroups = new Set(['film']);
  const srcSf = { ...defaults(), sf_on: 1, ...SF_CHOICES };
  const dstSf = fakeSession({ mod_contrast: 0, mod_saturation: 0 });
  applyClip(dstSf, makeClip(sfGroups, srcSf, undefined, []));
  for (const [k, v] of Object.entries(SF_CHOICES)) {
    assert.equal(dstSf.values[k], v, `film copy must carry ${k}`);
  }
});

test('copy/paste with Contrast Equalizer or Saturation Curve switches mod_contrast / mod_saturation', () => {
  const groups = loadCopyGroups();
  const ceNeutral = controlById.get('ce_0_0')?.neutral ?? 0;
  const srcEq = { ...defaults(), mod_contrast: 2, ce_0_0: ceNeutral + 0.2 };
  const dstAgx = fakeSession({ mod_contrast: 0 });
  applyClip(dstAgx, makeClip(groups, srcEq, undefined, []));
  assert.equal(dstAgx.values.mod_contrast, 2);

  const scNeutral = controlById.get('sc_p0y')?.neutral ?? 0.5;
  const srcSc = { ...defaults(), mod_saturation: 2, sc_p0y: scNeutral + 0.2 };
  const dstSat = fakeSession({ mod_saturation: 0 });
  applyClip(dstSat, makeClip(groups, srcSc, undefined, []));
  assert.equal(dstSat.values.mod_saturation, 2);
});
