// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Heal's Fill and Blur spots (HealPanel.tsx, FillSection.tsx): a fill spot
// changes the frame, its layer's settings (Affects, Limit to color) change it
// again, a blur spot is made beside it in a layer of its own with its own
// settings, and the Before view takes both away. Then the panel's two folding
// sections. healEyedropper covers the color eyedropper's pointer, pick and ways
// to cancel. Selectors and labels come from fields.heal.* in en.json;
// the case runs in English, which the isolated profile defaults to.
import assert from 'node:assert/strict';
import { click, inspect, openTool, reveal, assertSegmented } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import * as read from '../support/observations.mjs';
import { settledPhoto } from './smoke.mjs';

const CLEAR = '.heal-actions button:nth-child(2)';
const spotCount = () => {
  const m = /\((\d+)\)/.exec(document.querySelector('.heal-actions button:nth-child(2)')?.textContent ?? '');
  return m ? +m[1] : 0;
};
const on = (sel, label) => [...document.querySelectorAll(`${sel} button`)].some(b => b.textContent.trim() === label
  && (b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-pressed') === 'true'));
const layerRows = () => [...document.querySelectorAll('.heal-layer > button[role="radio"]')]
  .map(b => ({ name: b.querySelector('.heal-layer-name')?.textContent.trim(), on: b.getAttribute('aria-checked') === 'true' }));
const hasText = (sel, label) => [...document.querySelectorAll(sel)].some(e => e.textContent.trim() === label);

// the photo's hash once it has settled and differs from `from`
async function changed(t, from, what) {
  return until(async () => {
    const p = await settledPhoto(t);
    return p.hash !== from && p.hash;
  }, what, 30000);
}

async function overlay(t) {
  return until(async () => {
    const c = await t.driver.observe(inspect, 'svg.spot-svg');
    if (!c) throw Error('Heal overlay is not mounted');
    const { left, right, top, bottom } = c.clip;
    return c.hit && right - left > 100 && bottom - top > 100 && { x: (left + right) / 2, y: (top + bottom) / 2, w: right - left };
  }, 'visible Heal overlay', 15000);
}

async function mode(t, label) {
  await textButton(t, '.heal-mode', label);
  await until(() => t.driver.observe(on, '.heal-mode', label), `${label} on`);
}

export async function healFill(t) {
  const uncropped = (await settledPhoto(t)).hash;
  await click(t, 'button[data-tour="crop"]');
  const corner = await reveal(t, '.crop-handle.nw');
  await t.driver.drag(corner, { x: corner.x + 80, y: corner.y + 60 });
  await textButton(t, '.crop-buttons', 'Done');
  await changed(t, uncropped, 'the offset crop changes the frame');
  await openTool(t, 'heal');
  await assertSegmented(t, '.heal-mode.segmented');
  if (await t.driver.observe(spotCount)) { await click(t, CLEAR); await until(async () => !await t.driver.observe(spotCount), 'spots cleared'); }
  const start = (await settledPhoto(t)).hash;
  const canvas = await overlay(t);
  const left = { x: canvas.x - canvas.w * .2, y: canvas.y }, right = { x: canvas.x + canvas.w * .2, y: canvas.y };

  // Fill, Color from the photo: the shared section shows, a click fills a spot
  await mode(t, 'Fill');
  await until(() => t.driver.observe(hasText, '.heal-sub', 'Fill and blur'), 'Fill and blur section shown');
  await until(() => t.driver.observe(on, '.heal-row', 'Color only'), 'Affects defaults to Color only');
  await until(() => t.driver.observe(on, '.heal-mode', 'Off'), 'Limit to color defaults to Off');
  await t.driver.point(left.x, left.y);
  await until(async () => await t.driver.observe(spotCount) === 1, 'one fill spot');
  assert(!await t.driver.observe(() => !!document.querySelector('svg.spot-svg circle.spot-pin.source')), 'a fill spot draws no source');
  const filled = await changed(t, start, 'the fill spot changes the frame');
  await t.evidence('heal-fill-spot');

  // the shared settings apply to every fill and blur spot
  await textButton(t, '.heal-row', 'Color and tone');
  await until(() => t.driver.observe(on, '.heal-row', 'Color and tone'), 'Affects: Color and tone');
  const toned = await changed(t, filled, 'Color and tone changes the frame');
  await t.evidence('heal-fill-color-tone');

  // a color range limits the fill: the frame changes again; Off takes it back
  await textButton(t, '.heal-mode', 'Range');
  await until(() => t.driver.observe(on, '.heal-mode', 'Range'), 'Limit to color: Range');
  const ranged = await changed(t, toned, 'a color range limit changes the frame');
  await t.evidence('heal-fill-range');
  await textButton(t, '.heal-mode', 'Off');
  await until(() => t.driver.observe(on, '.heal-mode', 'Off'), 'Limit to color: Off');
  const unranged = await changed(t, ranged, 'Off removes the color limit');
  assert.equal(unranged, toned, 'Off returns the frame to the unlimited fill');

  // Blur keeps the selected fill spot as it is; the blur spot goes to a new
  // layer, whose settings start at their defaults
  await mode(t, 'Blur');
  await t.driver.point(right.x, right.y);
  await until(async () => await t.driver.observe(spotCount) === 2, 'a blur spot beside the fill spot');
  const blurred = await changed(t, unranged, 'the blur spot changes the frame');
  await until(async () => {
    const rows = await t.driver.observe(layerRows);
    return rows.length === 2 && rows[1].on && !rows[0].on;
  }, 'the blur spot made Layer 2 and selected it');
  await until(() => t.driver.observe(on, '.heal-row', 'Color only'), "Layer 2's Affects starts at Color only");
  await t.evidence('heal-blur-spot');
  // Layer 1 keeps its own settings
  await click(t, '.heal-layer:nth-child(1) > button[role="radio"]');
  await until(() => t.driver.observe(on, '.heal-row', 'Color and tone'), 'Layer 1 keeps Color and tone');
  assert.equal((await settledPhoto(t)).hash, blurred, 'selecting a layer changes nothing in the photo');

  // Before (backslash) takes both spots and the crop away, and back.
  // The app treats Backslash as press-and-hold (keydown shows Before, keyup
  // restores), so hold the key across the wait instead of tapping it.
  await t.driver.keyDown('\\');
  try {
    await changed(t, blurred, 'Before shows the photo without the spots');
  } finally {
    await t.driver.keyUp('\\');
  }
  await until(async () => (await settledPhoto(t)).hash === blurred, 'After shows the spots again', 30000);

  t.measure({ name: 'heal-fill', start, filled, toned, ranged, blurred, photo: (await t.driver.observe(read.photo))?.hash });
  await click(t, CLEAR);
  await until(async () => !await t.driver.observe(spotCount), 'spots cleared');
  await changed(t, blurred, 'Clear all removes the fill and blur spots');
  await folds(t);
  await mode(t, 'Heal');
}

const headings = () => [...document.querySelectorAll('.heal-group-head button[aria-expanded]')]
  .map(b => `${b.textContent.trim()}:${b.getAttribute('aria-expanded')}`);
const present = sel => !!document.querySelector(sel);

// Spots and Generative remove fold one by one, and every Fill setting is above
// Generative remove
async function folds(t) {
  await mode(t, 'Fill');
  assert.deepEqual(await t.driver.observe(headings), ['Spots:true', 'Generative remove:true'], 'both sections start open');
  assert(await t.driver.observe(() => {
    const ai = document.querySelector('.heal-generative');
    return [...document.querySelectorAll('.heal-layers-title, .heal-strength, .heal-show')]
      .every(e => e.compareDocumentPosition(ai) & Node.DOCUMENT_POSITION_FOLLOWING);
  }), 'the Fill settings and Show spots are all above Generative remove');
  await textButton(t, '.heal-group-head', 'Spots');
  await until(async () => !await t.driver.observe(present, '.heal-show'), 'Spots folds');
  assert.deepEqual(await t.driver.observe(headings), ['Spots:false', 'Generative remove:true'], 'Generative remove stays open');
  await t.evidence('heal-spots-folded');
  await textButton(t, '.heal-group-head', 'Spots');
  await until(() => t.driver.observe(present, '.heal-show'), 'Spots opens again');
}

// Fill's color eyedropper: the pipette replaces the cursor over the photo, a
// pick sets the swatch and ends it, and a press on the panel or a right-click
// ends it without a pick. A case of its own, with the right-click last:
// WebKitWebDriver loses later presses on the photo (webdriver.mjs rightClick)
export async function healEyedropper(t) {
  await openTool(t, 'heal');
  await mode(t, 'Fill');
  await settledPhoto(t);
  const canvas = await overlay(t);
  const one = { x: canvas.x - canvas.w * .2, y: canvas.y }, two = { x: canvas.x + canvas.w * .2, y: canvas.y };
  const PICKER = '.heal-swatch + [data-spot-picker]';
  const swatch = () => document.querySelector('.heal-swatch')?.style.background;
  const armed = () => document.querySelector('.heal-swatch + [data-spot-picker]')?.getAttribute('aria-pressed') === 'true';
  const pointer = () => {
    const p = document.querySelector('.wb-pointer'), over = document.querySelector('.zone-object-box');
    return !!p && !!over && !p.querySelector('span') && getComputedStyle(over).cursor === 'none';
  };
  const arm = async at => {
    await click(t, PICKER);
    await until(() => t.driver.observe(armed), 'the eyedropper is on');
    await t.driver.move(at.x, at.y);
    await until(() => t.driver.observe(pointer), 'the pipette replaces the cursor over the photo');
  };
  const off = what => until(async () => !await t.driver.observe(armed) && !await t.driver.observe(present, '.wb-pointer'), what);

  await arm(one);
  await t.evidence('heal-fill-eyedropper');
  await t.driver.point(one.x, one.y);
  await off('a pick ends the eyedropper');
  // the color comes from the engine, after the eyedropper has ended
  const first = await until(async () => {
    const color = await t.driver.observe(swatch);
    return /^rgb\(/.test(color ?? '') && color;
  }, 'the swatch has the picked color');
  await arm(two);
  await click(t, '.heal-layers-title > span');
  await off('a press on the panel ends the eyedropper');
  assert.equal(await t.driver.observe(swatch), first, 'a press on the panel picks nothing');
  await arm(two);
  await t.driver.rightClick(two.x, two.y);
  await off('a right-click ends the eyedropper');
  assert.equal(await t.driver.observe(swatch), first, 'a right-click picks nothing');
  assert.equal(await t.driver.observe(spotCount), 0, 'the eyedropper makes no spot');
}
