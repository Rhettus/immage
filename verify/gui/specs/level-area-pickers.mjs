// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';
import { Blocked } from '../support/scenario.mjs';
import { click, reveal } from '../support/controls.mjs';
import { inAdvanced, openCard, turnOn, readout, type, undoRedo, exists, meanError } from '../support/cards.mjs';

async function setLevel(t, card, field, value, shown = value) {
  await type(t, card, field, String(value));
  await until(async () => (await readout(t, card, field))?.shown === shown, `${field} set to ${shown}`);
  await settledPhoto(t);
}

async function pickLevel(t, card, field, value, previous = value) {
  await setLevel(t, card, field, value, previous);
  await click(t, `${card} [data-control-id="adv:pick-${field}"]`);
  const viewer = await reveal(t, 'main.viewer.picking');
  await t.driver.drag({ x: viewer.x - 38, y: viewer.y - 22 }, { x: viewer.x + 38, y: viewer.y + 22 });
  const result = await until(async () => {
    const level = (await readout(t, card, field))?.shown;
    return Number.isFinite(level) && level !== previous && { level };
  }, `${field} changed from the photo area`);
  await settledPhoto(t);
  t.measure({ name: field, before: previous, picked: result.level });
  await t.evidence(`picked-${field}`);
}

async function autoLevels(t, card, id, field, previous) {
  await setLevel(t, card, field, previous);
  await click(t, `${card} [data-control-id="adv:${id}"]`);
  await until(async () => {
    const level = (await readout(t, card, field))?.shown;
    return Number.isFinite(level) && level !== previous;
  }, `${id} changes ${field}`);
  await settledPhoto(t);
  await t.evidence(id);
}

export async function colorEqualizerPickers(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorequal');
    await turnOn(t, card.sel);
    await pickLevel(t, card.sel, 'white_level', 2);
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'white_level'))?.shown === 2,
      'Undo restores Color equalizer White level');
    await settledPhoto(t);
    await click(t, `${card.sel} [data-control-id="adv:pick-hue"]`);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer.x - 38, y: viewer.y - 22 }, { x: viewer.x + 38, y: viewer.y + 22 });
    await until(() => exists(t, `${card.sel} [data-picked-hue]`), "Color equalizer graph shows the picked hue");
    assert.equal((await readout(t, card.sel, 'white_level'))?.shown, 2);
    await t.evidence('picked-color-equalizer-hue');
  });
}

export async function colorEqualizerMasks(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorequal');
    await turnOn(t, card.sel);
    const toggle = (kind) => `${card.sel} [data-control-id="adv:color-mask-${kind}"] input`;
    const preview = `${card.sel} [data-module-mask="colorequal"]`;
    const visibleMask = (mode) => until(() => t.driver.observe(({ selector, mode }) => {
      const canvas = document.querySelector(selector);
      if (!canvas || canvas.hidden || Number(canvas.dataset.mode) !== mode) return false;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return data.some((value, i) => i % 4 !== 3 && value !== data[i % 4]);
    }, { selector: preview, mode }), `Color equalizer preview mode ${mode} has photo pixels`);

    const normal = await settledPhoto(t);
    await click(t, toggle('effect'));
    await visibleMask(1);
    await click(t, `${card.sel} [data-value="Saturation"]`);
    await visibleMask(2);
    await click(t, toggle('weight'));
    await visibleMask(6);
    assert.equal(await t.driver.observe(selector => document.querySelector(selector)?.checked, toggle('effect')), false);
    await click(t, `${card.sel} [data-value="Brightness"]`);
    await visibleMask(7);
    assert.ok(meanError(await settledPhoto(t), normal) < 0.1, "The photo keeps its edited view");
    await t.evidence('color-equalizer-weighting');
    await click(t, toggle('weight'));
    await until(async () => !await exists(t, preview), 'Color equalizer preview closes');
    await click(t, toggle('effect'));
    await visibleMask(3);
    await click(t, `${card.sel} [data-control-id="adv:use_filter"] input`);
    await until(async () => !await exists(t, preview) && !await exists(t, toggle('effect')),
      'Turning off the guided filter closes and hides the preview');
  });
}

export async function colorBalancePickers(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'colorbalancergb');
    await turnOn(t, card.sel);
    await click(t, `${card.sel} [data-value="Masks"]`);
    const graph = `${card.sel} [data-curve="colorbalancergb"]`;
    const shadowCurve = () => t.driver.observe(s =>
      document.querySelector(`${s} [data-range="0"]`)?.getAttribute('points'), graph);
    const before = await until(shadowCurve, 'Color balance luminance ranges');
    await setLevel(t, card.sel, 'shadows_weight', 1.5, 150);
    assert.notEqual(await shadowCurve(), before, 'Shadows fall-off changes the range graph');
    await pickLevel(t, card.sel, 'white_fulcrum', 2);
    await pickLevel(t, card.sel, 'grey_fulcrum', 0.49, 49);
    await click(t, `${card.sel} [data-value="4 ways"]`);
    const oldChroma = (await readout(t, card.sel, 'global_C'))?.shown;
    await pickLevel(t, card.sel, 'global_H', 320);
    assert.notEqual((await readout(t, card.sel, 'global_C'))?.shown, oldChroma);
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'global_H'))?.shown === 320
      && (await readout(t, card.sel, 'global_C'))?.shown === oldChroma, 'Undo restores hue and chroma');
  });
}

export async function levelAreaPickers(t) {
  if (!t.fixture.raw) throw new Blocked('level-area-pickers needs a RAW fixture');
  await inAdvanced(t, async () => {
    const agx = await openCard(t, 'basic', 'agx');
    await turnOn(t, agx.sel);
    await pickLevel(t, agx.sel, 'range_black_relative_ev', -19);
    await pickLevel(t, agx.sel, 'range_white_relative_ev', 9);
    await autoLevels(t, agx.sel, 'agx-auto', 'range_white_relative_ev', 9);

    const pivotOutput = (await readout(t, agx.sel, 'curve_pivot_y_linear_output'))?.shown;
    assert(Number.isFinite(pivotOutput), 'The pivot output readout is available');
    await pickLevel(t, agx.sel, 'curve_pivot_x', 0.1);
    assert.equal((await readout(t, agx.sel, 'curve_pivot_y_linear_output'))?.shown, pivotOutput,
      'Picking the input pivot leaves the target output alone');
    await setLevel(t, agx.sel, 'curve_pivot_x', 0.1);
    await pickLevel(t, agx.sel, 'curve_pivot_y_linear_output', 0.85, 85);
    assert.notEqual((await readout(t, agx.sel, 'curve_pivot_x'))?.shown, 0.1,
      'Picking the pivot output also moves the input pivot');
    await undoRedo(t, 'undo');
    await until(async () =>
      (await readout(t, agx.sel, 'curve_pivot_x'))?.shown === 0.1 &&
      (await readout(t, agx.sel, 'curve_pivot_y_linear_output'))?.shown === 85,
    'Undo restores both pivot values together');
    await settledPhoto(t);

    const profile = await openCard(t, 'technical', 'profile_gamma');
    await turnOn(t, profile.sel);
    assert(await readout(t, profile.sel, 'grey_point'), 'Unbreak Input Profile starts in logarithmic mode');
    await pickLevel(t, profile.sel, 'grey_point', 75);
    await pickLevel(t, profile.sel, 'shadows_range', -15);
    await pickLevel(t, profile.sel, 'dynamic_range', 14);
    await autoLevels(t, profile.sel, 'profilegamma-auto', 'grey_point', 75);
  });
}
