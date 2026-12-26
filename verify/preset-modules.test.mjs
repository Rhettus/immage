// SPDX-License-Identifier: GPL-3.0-or-later
// A preset carries no module choices, so its values switch a tool to the
// module they were written for (pasteDefaults.ts withModuleChoices): the
// built-in presets' Clarity did nothing under the preferred contrast & texture.
import test from 'node:test';
import assert from 'node:assert/strict';
import './load-app-ts.mjs';

const { withModuleChoices } = await import('../app/src/pasteDefaults.ts');
const { BUILTIN_PRESETS, presetValues } = await import('../app/src/Presets.tsx');

const CT = 1, LOCAL = 0;   // mod_clarity: contrast & texture, local contrast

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
