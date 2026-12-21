// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { settledPhoto, settledReset } from './smoke.mjs';
import { click, reveal } from '../support/controls.mjs';
import { inAdvanced, openCard, turnOn, readout, type, undoRedo, exists, meanError, pick, choice, count, box, pointAt, dragAt } from '../support/cards.mjs';
import { assertLabelFormatting } from '../support/formatting.mjs';

const SHIFT = '\uE008';
const HOME = '\uE011';
const UP = '\uE013';
const RIGHT = '\uE014';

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
    const sixty = await settledPhoto(t);

    // 91c9b5f9: the numeric editor uses the shown percent units and can pass
    // the 150% soft track, up to this module's 500% hard maximum.
    const range = `${card.sel} [data-control-id="adv:gain_fine"] input[type="range"]`;
    const trackMax = () => t.driver.observe(s => Number(document.querySelector(s)?.max), range);
    assert.equal(await trackMax(), 1.5, 'Fine details starts on its 150% soft track');
    await type(t, card.sel, 'gain_fine', '300');
    const pastSoft = await until(async () => {
      const r = await readout(t, card.sel, 'gain_fine');
      return r?.shown === 300 && r.slider === 3 ? r : null;
    }, '300% is accepted beyond the soft track');
    assert.equal(await trackMax(), 3, 'the track expands to include the typed value');
    const pastSoftFrame = await settledPhoto(t, p => meanError(p, sixty) > 0.1);
    await type(t, card.sel, 'gain_fine', '5000');
    const atHard = await until(async () => {
      const r = await readout(t, card.sel, 'gain_fine');
      return r?.shown === 500 && r.slider === 5 ? r : null;
    }, 'typing clamps to the 500% module hard limit');
    assert.equal(await trackMax(), 5, 'the track expands to the module hard limit');
    const hardFrame = await settledPhoto(t, p => meanError(p, pastSoftFrame) > 0.1);
    t.measure({ name: 'contrastntexture-typed-hard-limit', softMax: 1.5, pastSoft,
      atHard, pastSoftError: meanError(pastSoftFrame, sixty), hardError: meanError(hardFrame, pastSoftFrame) });
    await t.evidence('contrastntexture-hard-limit');
    await type(t, card.sel, 'gain_fine', '60');
    await until(async () => (await readout(t, card.sel, 'gain_fine'))?.shown === 60, 'gain_fine restored to 60%');
    const normal = await settledReset(t, sixty, hardFrame, 'contrastntexture-hard-limit-restore');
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

// Color calibration's CAT page: custom illuminant hue/chroma and the area
// picker that detects a custom illuminant from the photo.
export async function colorcalibrationCat(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'channelmixerrgb');
    await turnOn(t, card.sel);
    await click(t, `${card.sel} .module-card-tabs [data-value="CAT"]`);
    await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-selected') === 'true',
      `${card.sel} .module-card-tabs [data-value="CAT"]`), 'CAT tab selected');
    // Select Custom first: an as-shot/from-WB illuminant greys Adaptation.
    // With bypass adaptation the illuminant menu is hidden instead.
    if (!await exists(t, `${card.sel} [data-control-id="adv:illuminant"]`))
      await pick(t, card.sel, 'adv:adaptation', /^CAT16/i);
    await pick(t, card.sel, 'adv:illuminant', /^custom$/i);
    await until(async () => /^custom$/i.test((await choice(t, card.sel, 'adv:illuminant')).current)
      && await exists(t, `${card.sel} [data-control-id="adv:channelmixerrgb-hue"]`), 'Custom illuminant controls mount');
    if (!/CAT16/i.test((await choice(t, card.sel, 'adv:adaptation')).current))
      await pick(t, card.sel, 'adv:adaptation', /^CAT16/i);

    const hue = 'channelmixerrgb-hue', chroma = 'channelmixerrgb-chroma';
    const control = id => `${card.sel} [data-control-id="adv:${id}"]`;
    const shown = id => readout(t, card.sel, id);
    const near = async (id, value, label) => until(async () => {
      const r = await shown(id);
      return Number.isFinite(r?.shown) && Math.abs(r.shown - value) <= 0.051 ? r : null;
    }, label);
    const set = async (id, value) => {
      await type(t, card.sel, id, String(value));
      return near(id, value, `${id} reads ${value}`);
    };
    const reset = async id => {
      await click(t, `${control(id)} label`, 2);
      await settledPhoto(t);
    };
    const formatting = async label => {
      const result = await assertLabelFormatting(t, card.sel, label);
      assert.equal(result.clipped.length, 0,
        `${label}: CAT tab and control labels are not clipped: ${JSON.stringify(result.clipped)}`);
    };
    await until(async () => await exists(t, control(hue)) && await exists(t, control(chroma)),
      'custom illuminant hue and chroma sliders');
    await formatting('colorcalibration-cat-default');

    // Establish the module defaults with the same real reset gestures used
    // below, so the restoration oracle does not depend on the photo's WB.
    await reset(hue);
    await reset(chroma);
    const defaultHue = (await shown(hue)).shown;
    const defaultChroma = (await shown(chroma)).shown;
    const defaultFrame = await settledPhoto(t);

    // Chroma makes the illuminant strongly non-neutral. First type past the
    // 100% soft track and require darktable's declared 300% hard maximum:
    // 300 in the readout, raw slider value 300, and a track expanded to 300.
    // Upstream applies percent formatting at hard max 100, then raises the
    // hard max to 300, so its factor stays 1 and the raw units are percent.
    await set(chroma, 60);
    const softChromaFrame = await settledPhoto(t);
    const chromaRange = `${control(chroma)} input[type="range"]`;
    const chromaTrackMax = () => t.driver.observe(s => Number(document.querySelector(s)?.max), chromaRange);
    const softTrackMax = await chromaTrackMax();
    await type(t, card.sel, chroma, '300');
    const hardChroma = await until(async () => {
      const r = await shown(chroma);
      return r && r.shown !== 60 ? r : null;
    }, 'CAT chroma typed entry commits');
    await formatting('colorcalibration-cat-typed');
    assert.equal(hardChroma.shown, 300, 'CAT chroma reaches the declared 300% hard maximum');
    assert.equal(hardChroma.slider, 300, 'CAT chroma has raw value 300 at the 300% hard maximum');
    assert.equal(await chromaTrackMax(), 300, 'CAT chroma track expands to raw hard maximum 300');
    const hardChromaFrame = await settledPhoto(t, p => meanError(p, softChromaFrame) > 0.1);
    t.measure({ name: 'colorcalibration-chroma-hard-limit', softTrackMax,
      hardChroma, hardTrackMax: await chromaTrackMax(), meanAbsoluteError: meanError(hardChromaFrame, softChromaFrame) });
    await t.evidence('colorcalibration-chroma-hard-limit');
    await reset(chroma);
    await near(chroma, defaultChroma, 'CAT chroma hard-limit reset restores the default readout');
    assert.equal(await chromaTrackMax(), softTrackMax, 'CAT chroma reset restores the soft track');
    await settledReset(t, defaultFrame, hardChromaFrame, 'colorcalibration-chroma-hard-limit-reset');

    // Restore the 60% baseline for the independent hue/chroma checks below.
    await set(chroma, 60);
    const hueBaseline = await settledReset(t, softChromaFrame, null, 'colorcalibration-chroma-soft-restore');
    const baseHue = (await shown(hue)).shown;
    const targetHue = baseHue < 180 ? baseHue + 90 : baseHue - 90;
    await set(hue, targetHue);
    const hueFrame = await settledPhoto(t, p => meanError(p, hueBaseline) > 0.1);
    t.measure({ name: 'colorcalibration-hue', before: baseHue, after: targetHue,
      meanAbsoluteError: meanError(hueFrame, hueBaseline) });
    await t.evidence('colorcalibration-hue');
    await reset(hue);
    await near(hue, defaultHue, 'hue reset restores the default readout');
    await settledReset(t, hueBaseline, hueFrame, 'colorcalibration-hue-reset');

    // Changing only chroma also renders, and its reset restores the default
    // illuminant frame captured above.
    const targetChroma = defaultChroma === 20 ? 40 : 20;
    await set(chroma, targetChroma);
    const chromaFrame = await settledPhoto(t, p => meanError(p, hueBaseline) > 0.1);
    t.measure({ name: 'colorcalibration-chroma', before: 60, after: targetChroma,
      meanAbsoluteError: meanError(chromaFrame, hueBaseline) });
    await t.evidence('colorcalibration-chroma');
    await reset(chroma);
    await near(chroma, defaultChroma, 'chroma reset restores the default readout');
    await settledReset(t, defaultFrame, chromaFrame, 'colorcalibration-chroma-reset');

    // Pick a strongly non-default illuminant from a real dragged photo area.
    // The pick is one history step and Undo restores both LCh readouts/frame.
    await set(chroma, 60);
    const pickHue = defaultHue < 180 ? defaultHue + 120 : defaultHue - 120;
    await set(hue, pickHue);
    const beforePickFrame = await settledPhoto(t);
    const beforePick = { hue: (await shown(hue)).shown, chroma: (await shown(chroma)).shown };
    await click(t, `${card.sel} [data-control-id="adv:pick-channelmixerrgb-cat"]`);
    await dragOnPhoto(t);
    await until(async () => !await exists(t, 'main.viewer.picking'), 'CAT area pick ends');
    const picked = await until(async () => {
      const next = { hue: (await shown(hue))?.shown, chroma: (await shown(chroma))?.shown };
      return (Math.abs(next.hue - beforePick.hue) > 0.051 || Math.abs(next.chroma - beforePick.chroma) > 0.051) ? next : null;
    }, 'the area pick changes the custom illuminant readouts');
    assert(/^custom$/i.test((await choice(t, card.sel, 'adv:illuminant')).current), 'the area pick selects Custom illuminant');
    const pickedFrame = await settledPhoto(t, p => meanError(p, beforePickFrame) > 0.1);
    t.measure({ name: 'colorcalibration-area-pick', before: beforePick, picked,
      meanAbsoluteError: meanError(pickedFrame, beforePickFrame) });
    await t.evidence('colorcalibration-area-pick');
    await undoRedo(t, 'undo');
    await near(hue, beforePick.hue, 'Undo restores the pre-pick hue');
    await near(chroma, beforePick.chroma, 'Undo restores the pre-pick chroma');
    await settledReset(t, beforePickFrame, pickedFrame, 'colorcalibration-area-pick-undo');

    await reset(hue);
    await reset(chroma);
    await near(hue, defaultHue, 'final hue reset');
    await near(chroma, defaultChroma, 'final chroma reset');
    await settledReset(t, defaultFrame, null, 'colorcalibration-final-reset');
  });
}

// Color correction's 8x8 Lab a/b grid, both tonal handles, keyboard nudging,
// and wheel-driven saturation.
export async function colorcorrectionGrid(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorcorrection');
    await turnOn(t, card.sel);
    const grid = `${card.sel} .cc-grid`;
    const svg = `${grid} svg.cc-svg`;
    const handle = which => `${svg} [data-cc-handle="${which}"]`;
    const handleState = which => t.driver.observe(s => {
      const e = document.querySelector(s);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { text: e.getAttribute('aria-valuetext'), cx: Number(e.getAttribute('cx')), cy: Number(e.getAttribute('cy')),
        x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, handle(which));
    const cells = () => t.driver.observe(s => [...document.querySelectorAll(`${s} rect:not(.cc-frame)`)]
      .map(r => r.getAttribute('fill')), svg);
    const saturation = () => readout(t, card.sel, 'saturation');
    const dragHandle = async (which, fx, fy) => {
      await reveal(t, svg);
      const from = await handleState(which);
      const b = await box(t, svg);
      await t.driver.drag({ x: from.x, y: from.y }, { x: b.x + b.w * fx, y: b.y + b.h * fy });
    };

    await until(() => exists(t, svg), 'Color correction AB grid');
    assert.equal(await count(t, `${svg} rect:not(.cc-frame)`), 64, 'the AB grid has 8x8 cells');
    const initialCells = await cells();
    const initialLo = await handleState('lo'), initialHi = await handleState('hi');
    const initialSaturation = (await saturation()).shown;
    const baseline = await settledPhoto(t);

    // Three real wheel notches raise saturation by 0.3 and repaint both the
    // grid and the photo. Double-clicking the background resets the module's
    // grid values and saturation together.
    const over = await reveal(t, grid);
    for (let i = 1; i <= 3; i++) {
      await t.driver.wheel(over.x, over.y, -100);
      await until(async () => Math.abs((await saturation()).shown - (initialSaturation + i * 0.1)) < 0.011,
        `saturation wheel notch ${i}`);
    }
    assert.notDeepEqual(await cells(), initialCells, 'saturation repaints the AB cells');
    const saturated = await settledPhoto(t, p => meanError(p, baseline) > 0.05);
    t.measure({ name: 'colorcorrection-saturation', before: initialSaturation,
      after: (await saturation()).shown, meanAbsoluteError: meanError(saturated, baseline) });
    await t.evidence('colorcorrection-saturation');
    await pointAt(t, svg, 0.5, 0.08, 'double');
    await until(async () => Math.abs((await saturation()).shown - initialSaturation) < 0.011
      && (await handleState('lo')).text === initialLo.text && (await handleState('hi')).text === initialHi.text,
    'double-click restores saturation and both handles');
    assert.deepEqual(await cells(), initialCells, 'reset restores the AB cell colors');
    await settledReset(t, baseline, saturated, 'colorcorrection-saturation-reset');

    // The default handles overlap and Highlights is on top. Move Highlights
    // first, then Shadows is independently hittable at the old center.
    await dragHandle('hi', 0.68, 0.32);
    await until(async () => (await handleState('hi')).text !== initialHi.text, 'Highlights handle drags on the AB grid');
    const hiFrame = await settledPhoto(t, p => meanError(p, baseline) > 0.05);
    const movedHi = await handleState('hi');
    t.measure({ name: 'colorcorrection-highlights', before: initialHi.text, after: movedHi.text,
      meanAbsoluteError: meanError(hiFrame, baseline) });
    await t.evidence('colorcorrection-highlights');

    await dragHandle('lo', 0.32, 0.68);
    await until(async () => (await handleState('lo')).text !== initialLo.text, 'Shadows handle drags independently');
    const bothFrame = await settledPhoto(t, p => meanError(p, hiFrame) > 0.05);
    const movedLo = await handleState('lo');
    t.measure({ name: 'colorcorrection-shadows', before: initialLo.text, after: movedLo.text,
      meanAbsoluteError: meanError(bothFrame, hiFrame) });
    await t.evidence('colorcorrection-shadows');

    await undoRedo(t, 'undo');
    await until(async () => (await handleState('lo')).text === initialLo.text
      && (await handleState('hi')).text === movedHi.text, 'Undo restores only the Shadows handle');
    await settledReset(t, hiFrame, bothFrame, 'colorcorrection-shadows-undo');
    await undoRedo(t, 'undo');
    await until(async () => (await handleState('hi')).text === initialHi.text, 'Undo restores Highlights');
    await settledReset(t, baseline, hiFrame, 'colorcorrection-highlights-undo');

    // Pointer focus plus a real arrow key nudges the focused handle by 0.5;
    // Home restores that handle's default and the baseline frame.
    const focus = await reveal(t, handle('hi'));
    await t.driver.point(focus.x, focus.y);
    await until(() => t.driver.observe(s => document.activeElement === document.querySelector(s), handle('hi')),
      'Highlights handle has keyboard focus');
    const beforeKey = await handleState('hi');
    await t.driver.keys(RIGHT);
    const keyed = await until(async () => {
      const h = await handleState('hi');
      return h.text !== beforeKey.text ? h : null;
    }, 'ArrowRight nudges the focused AB handle');
    const beforeAB = beforeKey.text.split(',').map(Number), afterAB = keyed.text.split(',').map(Number);
    assert(Math.abs(afterAB[0] - beforeAB[0] - 0.5) <= 0.11 && Math.abs(afterAB[1] - beforeAB[1]) <= 0.11,
      `ArrowRight moves a by 0.5: ${beforeKey.text} -> ${keyed.text}`);
    await settledPhoto(t, p => p.hash !== baseline.hash);
    await t.driver.keys(HOME);
    await until(async () => (await handleState('hi')).text === initialHi.text, 'Home resets the focused handle');
    await settledReset(t, baseline, null, 'colorcorrection-keyboard-reset');
    await t.evidence('colorcorrection-keyboard-reset');
  });
}

// Lowlight vision's six-node transition curve, horizontal node markers, pull
// radius, keyboard editing, and Blue shift.
export async function lowlightCurve(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'effects', 'lowlight');
    await turnOn(t, card.sel);
    const svg = `${card.sel} [data-bands="lowlight"] svg.lowlight-area`;
    const nodes = () => t.driver.observe(s => [...document.querySelectorAll(`${s} [data-lowlight-node]`)].map(n => ({
      x: Number(n.getAttribute('cx')), y: Number(n.getAttribute('cy')), text: n.getAttribute('aria-valuetext'),
    })), svg);
    const path = () => t.driver.observe(s => document.querySelector(`${s} path.bands-curve`)?.getAttribute('d'), svg);
    const sameNodes = (a, b, tolerance = 0.05) => a.length === b.length && a.every((n, i) =>
      Math.abs(n.x - b[i].x) <= tolerance && Math.abs(n.y - b[i].y) <= tolerance);
    const blueness = () => readout(t, card.sel, 'blueness');
    await until(() => exists(t, svg), 'Lowlight transition curve');
    await assertLabelFormatting(t, card.sel, 'lowlight-curve');
    const initialNodes = await nodes(), initialPath = await path();
    assert.equal(initialNodes.length, 6, 'the transition curve has six nodes');
    assert.equal(await count(t, `${svg} [data-lowlight-x]`), 6, 'six bottom markers reposition the nodes');
    const zeroBlue = (await blueness()).shown;
    const zeroFrame = await settledPhoto(t);

    // Seed a visible blue shift before requiring curve edits to render.
    await type(t, card.sel, 'blueness', '40');
    await until(async () => (await blueness())?.shown === 40, 'Blue shift set to 40%');
    const baseline = await settledPhoto(t);

    // Wheel input changes only the local pull radius shown on hover, not the
    // curve parameters or the photo.
    const over = await reveal(t, svg);
    await t.driver.move(over.x, over.y);
    const radius = () => t.driver.observe(s => {
      const e = document.querySelector(`${s} .bands-focus`);
      return e ? Number(e.getAttribute('r')) : null;
    }, svg);
    const initialRadius = await until(radius, 'Lowlight pull radius appears on hover');
    // LowlightCurve's inner graph width is 260 - 2*5 = 250 SVG units.
    // Pinned darktable lowlight.c gui_init starts mouse_radius at 1/6.
    const expectedInitialRadius = 250 / 6, radiusTolerance = 0.5;
    t.measure({ name: 'lowlight-initial-radius', initialRadius, expectedInitialRadius, radiusTolerance });
    assert(Math.abs(initialRadius - expectedInitialRadius) <= radiusTolerance,
      `Lowlight initial radius must be darktable's 1/6 of 250 SVG units: expected ${expectedInitialRadius} +/- ${radiusTolerance}, got ${initialRadius}`);
    await t.driver.wheel(over.x, over.y, 100);
    const smallRadius = await until(async () => {
      const r = await radius();
      return r && r < initialRadius ? r : null;
    }, 'wheel down shrinks the pull radius');
    await t.driver.wheel(over.x, over.y, -100);
    await until(async () => (await radius()) > smallRadius, 'wheel up grows the pull radius');
    assert(sameNodes(await nodes(), initialNodes), 'pull-radius wheel leaves every node unchanged');
    assert(meanError(await settledPhoto(t), baseline) < 0.1, 'pull-radius wheel leaves the photo unchanged');
    t.measure({ name: 'lowlight-pull-radius', initialRadius, smallRadius, grownRadius: await radius() });

    // Pull the middle of the curve toward night vision. Keep this edit while
    // moving an inner bottom marker so that the x edit also has a frame oracle.
    await dragAt(t, svg, [0.5, 0.5], [0.5, 0.78]);
    const curvedNodes = await until(async () => {
      const n = await nodes();
      return !sameNodes(n, initialNodes, 0.5) ? n : null;
    }, 'the curve drag moves its six-node transition');
    assert(curvedNodes.some((n, i) => n.y > initialNodes[i].y + 2), 'middle nodes move toward night vision');
    assert.notEqual(await path(), initialPath, 'the transition path is redrawn');
    const curvedFrame = await settledPhoto(t, p => meanError(p, baseline) > 0.1);
    const settledCurvedNodes = await nodes();
    t.measure({ name: 'lowlight-curve-drag', before: initialNodes, after: settledCurvedNodes,
      meanAbsoluteError: meanError(curvedFrame, baseline) });
    await t.evidence('lowlight-curve-drag');

    const beforeX = settledCurvedNodes;
    const fromX = beforeX[2].x / 260;
    const toX = (beforeX[2].x + (beforeX[3].x - beforeX[2].x) * 0.5) / 260;
    await dragAt(t, svg, [fromX, 130 / 134], [toX, 130 / 134]);
    const movedX = await until(async () => {
      const n = await nodes();
      return n[2].x > beforeX[2].x + 5 ? n : null;
    }, 'the bottom marker moves inner node 3 horizontally');
    assert(movedX.every((n, i) => i === 0 || n.x > movedX[i - 1].x), 'node x positions stay ordered');
    const movedXFrame = await settledPhoto(t, p => meanError(p, curvedFrame) > 0.05);
    t.measure({ name: 'lowlight-node-x', before: beforeX[2], after: movedX[2],
      meanAbsoluteError: meanError(movedXFrame, curvedFrame) });
    await t.evidence('lowlight-node-x');

    await undoRedo(t, 'undo');
    await until(async () => sameNodes(await nodes(), settledCurvedNodes), 'Undo restores the node x position');
    await settledReset(t, curvedFrame, movedXFrame, 'lowlight-node-x-undo');
    await undoRedo(t, 'undo');
    await until(async () => sameNodes(await nodes(), initialNodes), 'Undo restores the six-node transition curve');
    await settledReset(t, baseline, curvedFrame, 'lowlight-curve-undo');

    // A pointer-focused node accepts real keyboard input; double-clicking the
    // graph resets the complete curve and restores the rendered baseline.
    const node = `${svg} [data-lowlight-node="2"]`;
    const focus = await reveal(t, node);
    // The active bottom marker fills its knot, but moving onto the curve clears
    // that fill. Aim at the visible ring rather than the formerly filled center,
    // and prove that hover does not retarget the pointer to the graph.
    const ring = await t.driver.observe(s => {
      const e = document.querySelector(s), m = e.getScreenCTM();
      const p = new DOMPoint(Number(e.getAttribute('cx')) + Number(e.getAttribute('r')),
        Number(e.getAttribute('cy'))).matrixTransform(m);
      return { x: Math.round(p.x), y: Math.round(p.y) };
    }, node);
    await t.driver.move(ring.x, ring.y);
    await until(() => t.driver.observe((s, x, y) => {
      const e = document.querySelector(s), hit = document.elementFromPoint(x, y);
      return !!e && (hit === e || e.contains(hit));
    }, node, ring.x, ring.y), 'transition node ring remains the hit target after hover');
    t.measure({ name: 'lowlight-node-focus-hit', center: { x: focus.x, y: focus.y }, ring });
    await t.driver.point(ring.x, ring.y);
    await until(() => t.driver.observe(s => document.activeElement === document.querySelector(s), node),
      'transition node has keyboard focus');
    const beforeKey = await nodes();
    await t.driver.keys(UP);
    await until(async () => (await nodes())[2].y < beforeKey[2].y - 0.5, 'ArrowUp raises the focused node');
    await settledPhoto(t, p => p.hash !== baseline.hash);
    await pointAt(t, svg, 0.5, 0.5, 'double');
    await until(async () => sameNodes(await nodes(), initialNodes), 'double-click resets all six transition nodes');
    await settledReset(t, baseline, null, 'lowlight-curve-reset');
    await t.evidence('lowlight-curve-reset');

    // Blue shift has its own rendered effect and Undo step. Its label reset
    // returns to the zero-blue frame captured before the 40% prerequisite.
    await type(t, card.sel, 'blueness', '70');
    await until(async () => (await blueness())?.shown === 70, 'Blue shift set to 70%');
    const blueFrame = await settledPhoto(t, p => meanError(p, baseline) > 0.1);
    t.measure({ name: 'lowlight-blueness', before: 40, after: 70,
      meanAbsoluteError: meanError(blueFrame, baseline) });
    await t.evidence('lowlight-blueness');
    await undoRedo(t, 'undo');
    await until(async () => (await blueness())?.shown === 40, 'Undo restores Blue shift to 40%');
    await settledReset(t, baseline, blueFrame, 'lowlight-blueness-undo');
    await click(t, `${card.sel} [data-control-id="adv:blueness"] label`, 2);
    await until(async () => (await blueness())?.shown === zeroBlue, 'Blue shift label reset restores its default');
    await settledReset(t, zeroFrame, null, 'lowlight-blueness-reset');
  });
}
