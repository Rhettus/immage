// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';
import { click, reveal } from '../support/controls.mjs';
import { inAdvanced, openCard, turnOn, readout, type, undoRedo, exists, meanError, pick, count, box, pointAt } from '../support/cards.mjs';

const SHIFT = '\uE008';

// a drag over part of the open photo, once a picker button has armed the viewer
async function dragOnPhoto(t, dx = 38, dy = 22) {
  const viewer = await reveal(t, 'main.viewer.picking');
  await t.driver.drag({ x: viewer.x - dx, y: viewer.y - dy }, { x: viewer.x + dx, y: viewer.y + dy });
}

// Color look up table: the photo picker selects the nearest patch, and
// shift+click replaces a patch (or adds one on an empty cell) with the picked color
export async function colorcheckerPickers(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorchecker');
    await turnOn(t, card.sel);
    const grid = `${card.sel} [data-patches="colorchecker"] svg.patches-area`;
    await until(() => exists(t, grid), 'patch grid');
    const patches = () => t.driver.observe(s => document.querySelector(`${s} [data-control-id="adv:colorchecker:patch"] select`).options.length, card.sel);
    const selected = () => t.driver.observe(s => document.querySelector(`${s} [data-control-id="adv:colorchecker:patch"] select`).value, card.sel);
    const altered = () => count(t, `${grid} rect[stroke="rgb(204,204,204)"]`);
    const tip = (k) => t.driver.observe((s, i) => document.querySelectorAll(`${s} g title`)[i]?.textContent.split('\n')[0], grid, k);
    const cell = async (k, cols = 6, rows = 4) => {
      await reveal(t, grid);
      const b = await box(t, grid);
      return { x: b.x + b.w * ((k % cols) + 0.5) / cols, y: b.y + b.h * (Math.floor(k / cols) + 0.5) / rows };
    };
    assert.equal(await patches(), 24, "darktable's 24 patches");
    const pickBtn = `${card.sel} [data-control-id="adv:colorchecker:pick"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'picker button enabled');
    const base = await settledPhoto(t);

    // the picker selects a patch from the photo's color and changes no parameter
    await click(t, pickBtn);
    await dragOnPhoto(t);
    await until(async () => (await selected()) !== undefined && (await altered()) === 0, 'a pick selects a patch');
    const chosen = await selected();
    t.measure({ name: 'colorchecker-picked-patch', chosen });
    assert.ok(meanError(await settledPhoto(t), base) < 0.1, 'picking leaves the photo as it was');
    await t.evidence('colorchecker-picked');

    // shift+click on patch 5 puts the picked color into it
    const before = await tip(5);
    const five = await cell(5);
    await t.driver.pointWithModifier(five.x, five.y, SHIFT);
    await until(async () => (await tip(5)) !== before && (await selected()) === '5', 'shift+click replaced patch 5 with the picked color');
    assert.equal(await patches(), 24, 'a replace adds no patch');
    assert.equal(await altered(), 0, 'source and target both take the color');
    // the picked color becomes both source and target, an identity mapping,
    // so the photo keeps its look (colorchecker.ts pickIntoPatch)
    assert.ok(meanError(await settledPhoto(t), base) < 0.1, 'a replace with the picked color keeps the photo');
    await t.evidence('colorchecker-replaced');
    await undoRedo(t, 'undo');
    await until(async () => (await tip(5)) === before, 'undo restores patch 5');

    // with the last patch deleted, shift+click on its empty cell adds one
    // (a right-click runs after the drags: see webdriver.mjs rightClick)
    await pointAt(t, grid, 5.5 / 6, 3.5 / 4, 'right');
    await until(async () => (await patches()) === 23, 'a right-click deletes patch 23');
    const empty = await cell(23);
    await t.driver.pointWithModifier(empty.x, empty.y, SHIFT);
    await until(async () => (await patches()) === 24 && (await selected()) === '23', 'shift+click on the empty cell adds a patch');
    assert.equal(await altered(), 0);
    await t.evidence('colorchecker-added');
    await undoRedo(t, 'undo');
    await until(async () => (await patches()) === 23, 'undo takes the added patch away');
  });
}

// Contrast & texture: four diagnostic previews that never reach a parameter
export async function contrastntexturePreviews(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'contrastntexture');
    await turnOn(t, card.sel);
    const toggle = (band) => `${card.sel} [data-control-id="adv:contrast-mask-${band}"] input`;
    const preview = `${card.sel} [data-module-mask="contrastntexture"]`;
    const on = (band) => t.driver.observe(s => document.querySelector(s)?.checked, toggle(band));
    const signature = (band) => t.driver.observe(({ selector, band }) => {
      const canvas = document.querySelector(selector);
      if (!canvas || canvas.hidden || Number(canvas.dataset.mode) !== band) return null;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let sum = 0, varied = false;
      for (let i = 0; i < data.length; i += 4) { sum = (sum * 31 + data[i]) >>> 0; if (data[i] !== data[0]) varied = true; }
      return varied ? String(sum) : null;
    }, { selector: preview, band });
    await type(t, card.sel, 'gain_fine', '60');
    await until(async () => (await readout(t, card.sel, 'gain_fine'))?.shown === 60, 'gain_fine set');
    const normal = await settledPhoto(t);
    const fine = (await readout(t, card.sel, 'gain_fine')).shown;
    const base = (await readout(t, card.sel, 'base_detail_level')).shown;
    const seen = [];
    for (const band of [0, 1, 2, 3]) {
      await reveal(t, toggle(band));
      await click(t, toggle(band));
      seen.push(await until(() => signature(band), `preview ${band} shows photo pixels`));
      for (const other of [0, 1, 2, 3].filter(b => b !== band))
        assert.equal(await on(other), false, `turning on preview ${band} turns off ${other}`);
    }
    assert.ok(new Set(seen).size >= 3, `the previews differ from each other: ${seen}`);
    await t.evidence('contrastntexture-previews');
    assert.ok(meanError(await settledPhoto(t), normal) < 0.1, 'the edited photo keeps its view');
    assert.equal((await readout(t, card.sel, 'gain_fine')).shown, fine, 'a preview changes no parameter');
    assert.equal((await readout(t, card.sel, 'base_detail_level')).shown, base);
    // turning the preview off, and the module off, clears it
    await click(t, toggle(3));
    await until(async () => !await exists(t, preview), 'the preview closes');
    await click(t, toggle(1));
    await until(() => signature(1), 'preview 1 shows again');
    await click(t, `${card.sel} input.switch`);
    await until(async () => !await exists(t, preview), 'turning the module off clears the preview');
    await turnOn(t, card.sel);
    assert.equal(await exists(t, preview), false, 'no preview comes back with the module');
    assert.equal(await on(1), false);
  });
}

// old Color balance: derived hue and saturation, the color control choice,
// the photo pickers and the auto optimizers
export async function colorbalanceControls(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'colorgrading', 'colorbalance');
    await turnOn(t, card.sel);
    const id = (name) => `${card.sel} [data-control-id="adv:colorbalance:${name}"]`;
    const plain = await settledPhoto(t);

    // the color control sliders choice shows HSL, RGBL or both
    await pick(t, card.sel, 'adv:colorbalance:controls', /^HSL$/i);
    await until(async () => await exists(t, id('lift-hue')) && !await exists(t, `${card.sel} [data-control-id="adv:lift[1]"]`),
      'HSL hides the red, green and blue factors');
    await pick(t, card.sel, 'adv:colorbalance:controls', /^RGBL$/i);
    await until(async () => !await exists(t, id('lift-hue')) && await exists(t, `${card.sel} [data-control-id="adv:lift[1]"]`),
      'RGBL hides hue and saturation');
    await pick(t, card.sel, 'adv:colorbalance:controls', /^both$/i);
    await until(async () => await exists(t, id('gain-hue')) && await exists(t, `${card.sel} [data-control-id="adv:gain[1]"]`), 'both shows both');

    // hue and saturation set the highlights' red, green and blue factors
    await type(t, card.sel, 'colorbalance:gain-hue', '120');
    await type(t, card.sel, 'colorbalance:gain-saturation', '40');
    await until(async () => {
      const [r, g, b] = await Promise.all([1, 2, 3].map(c => readout(t, card.sel, `gain[${c}]`)));
      return Math.abs(r?.shown + 0.4) < 0.01 && Math.abs(g?.shown - 0.4) < 0.01 && Math.abs(b?.shown + 0.4) < 0.01;
    }, 'hue 120 and saturation 40 give factors -0.4, +0.4 and -0.4');
    assert.equal((await readout(t, card.sel, 'colorbalance:gain-hue'))?.shown ?? 120, 120);
    const toned = await settledPhoto(t, p => meanError(p, plain) > 0.2);
    t.measure({ name: 'colorbalance-hsl', meanAbsoluteError: meanError(toned, plain) });
    await t.evidence('colorbalance-hsl');
    // one undo step: a hue at saturation 0 leaves the factors as they were
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'colorbalance:gain-saturation'))?.shown === 0, 'undo clears the saturation');
    assert.equal(await t.driver.observe(s => document.querySelector(`${s} input.switch`).checked, card.sel), true, 'undo leaves the module on');
    await settledPhoto(t);

    // the pickers and optimizers each need a click on the photo
    const factor = async (button, field) => {
      const before = (await readout(t, card.sel, field))?.shown;
      await click(t, id(button));
      await dragOnPhoto(t);
      await until(async () => (await readout(t, card.sel, field))?.shown !== before, `${button} changes ${field}`);
      await settledPhoto(t);
      return before;
    };
    await factor('pick-gain-factor', 'gain[0]');
    await factor('pick-lift-factor', 'lift[0]');
    await factor('pick-gamma-factor', 'gamma[0]');
    await t.evidence('colorbalance-factor-pickers');
    await factor('pick-gain-neutralize', 'gain[1]');
    await t.evidence('colorbalance-neutralized');
    await undoRedo(t, 'undo');
    await factor('optimize-luma', 'lift[0]');
    await factor('neutralize-colors', 'gain[1]');
    const optimized = await settledPhoto(t, p => meanError(p, plain) > 0.1);
    t.measure({ name: 'colorbalance-optimizers', meanAbsoluteError: meanError(optimized, plain) });
    await t.evidence('colorbalance-optimized');
    await undoRedo(t, 'undo');
    await settledPhoto(t);
  });
}
