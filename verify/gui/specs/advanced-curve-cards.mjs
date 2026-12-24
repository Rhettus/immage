// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, openTool } from '../support/controls.mjs';
import { settledPhoto, startup } from './smoke.mjs';
import * as read from '../support/observations.mjs';
import { inAdvanced, openCard, turnOn, meanError, undoRedo, count, exists, choice, pick, pointAt, dragAt, type, readout } from '../support/cards.mjs';

// the wavelet curve editor's knots, as their heights in the graph's own units
export const knots = (t, sel) => t.driver.observe(s => [...document.querySelectorAll(`${s} circle.bands-knot`)].map(c => +c.getAttribute('cy')), sel);
const close = (a, b, d = .5) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= d);
const handles = (t, sel) => t.driver.observe(s => [...document.querySelectorAll(`${s} line.levels-line`)].map(l => +l.getAttribute('x1')), sel);

// drags a wavelet curve's middle up, checks the knot heights and the frame,
// undoes it, redoes it and resets the channel with a double-click
export async function bandsCase(t, card, op, name, minError) {
  const g = `${card.sel} [data-bands="${op}"]`;
  const svg = `${g} svg.bands-area`;
  await until(() => exists(t, svg), `${name} wavelet graph`);
  const tabs = await t.driver.observe(s => [...document.querySelectorAll(`${s} [data-bands-channel]`)].map(e => e.getAttribute('data-bands-channel')), g);
  assert(JSON.stringify(tabs) === JSON.stringify(['all', 'R', 'G', 'B']) || JSON.stringify(tabs) === JSON.stringify(['luma', 'chroma']), `${name} tabs: ${tabs}`);
  t.measure({ name: `${name}-tabs`, tabs });
  const flat = await knots(t, svg);
  assert(flat.length >= 5, `${name} knots: ${flat}`);
  const base = await settledPhoto(t);
  // the middle of the curve, up to near the top
  await dragAt(t, svg, [.5, .5], [.5, .1]);
  await until(async () => !close(await knots(t, svg), flat, 2), `${name} knots moved by the drag`);
  // the knots move at once, the slower render of the edit lands after them
  const edited = await settledPhoto(t, p => meanError(p, base) > minError);
  const up = await knots(t, svg);
  assert(Math.min(...up) < Math.min(...flat) - 5, `${name}: a knot rose: ${flat} to ${up}`);
  t.measure({ name: `${name}-drag`, knots: [flat, up], meanAbsoluteError: meanError(edited, base) });
  assert(meanError(edited, base) > minError, `${name}: the drag changed the photo by ${meanError(edited, base)}, at least ${minError} expected`);
  await t.evidence(`${name}-drag`);
  // another channel's tab shows its own, still flat, curve (R, or chroma)
  await click(t, `${g} [data-bands-channel="${tabs[1]}"]`);
  await until(() => t.driver.observe((s, c) => document.querySelector(`${s} [data-bands-channel="${c}"]`).getAttribute('aria-selected') === 'true', g, tabs[1]), `${tabs[1]} tab selected`);
  assert(close(await knots(t, svg), flat, 2), `${name}: the R curve is untouched: ${await knots(t, svg)}`);
  await click(t, `${g} [data-bands-channel="${tabs[0]}"]`);
  await until(async () => close(await knots(t, svg), up, 2), 'the all curve again');
  await undoRedo(t, 'undo');
  await until(async () => close(await knots(t, svg), flat, 2), `${name}: undo returns the knots`);
  let back;
  try { back = await settledPhoto(t, p => meanError(p, base) < 1); }
  catch (e) {
    // record how far the frame stayed from the baseline and from the edit
    const now = await t.driver.observe(read.photo);
    t.measure({ name: `${name}-undo-photo`, now, baseline: base, edited,
                errorToBaseline: meanError(now, base), errorToEdited: meanError(now, edited) });
    throw e;
  }
  assert(meanError(back, base) < 1, `undo of the ${name} curve: photo mean pixel error ${meanError(back, base)} exceeds 1/255`);
  await undoRedo(t, 'redo');
  await until(async () => close(await knots(t, svg), up, 2), `${name}: redo moves the knots again`);
  await pointAt(t, svg, .5, .5, 'double');
  await until(async () => close(await knots(t, svg), flat, 2), `${name}: a double-click resets the curve`);
  await t.evidence(`${name}-reset`);
}

export async function advancedCurveCards(t) {
  await inAdvanced(t, async () => {
    // 1. RGB levels: the black, gray and white handles; dragging the white
    // one in brightens the frame, undo returns it, a double-click resets the
    // handles and independent channels show R, G and B tabs
    const lv = await openCard(t, 'tonecurve', 'rgblevels');
    await turnOn(t, lv.sel);
    const area = `${lv.sel} [data-levels="rgblevels"] svg.levels-area`;
    await until(() => exists(t, area), 'levels graph');
    const flat = await handles(t, area);
    assert.equal(flat.length, 3, `three handles: ${flat}`);
    assert(flat[0] < flat[1] && flat[1] < flat[2], `black, gray, white in order: ${flat}`);
    assert.equal(await count(t, `${lv.sel} [data-levels-channel]`), 0, 'linked channels show no channel tabs');
    const base = await settledPhoto(t);
    let tries = 0;
    for (; tries < 3; tries++) {
      await dragAt(t, area, [.95, .5], [.7, .5]);
      try { await until(async () => (await handles(t, area))[2] < flat[2] - 20, 'the white handle moved in', 8000); break; } catch (e) { if (tries === 2) throw e; }
    }
    t.measure({ name: 'levels-drag-tries', tries: tries + 1 });
    const moved = await handles(t, area);
    const bright = await settledPhoto(t, p => meanError(p, base) > .5);
    t.measure({ name: 'levels-white', handles: [flat, moved], meanAbsoluteError: meanError(bright, base), luma: [base.luma, bright.luma] });
    assert(bright.luma > base.luma, `a lower white point brightens: luma ${bright.luma} not above ${base.luma}`);
    assert.equal(moved[0], flat[0], 'the black handle stays');
    await t.evidence('levels-white');
    await undoRedo(t, 'undo');
    await until(async () => Math.abs((await handles(t, area))[2] - flat[2]) < 1, 'undo returns the white handle');
    let back;
  try { back = await settledPhoto(t, p => meanError(p, base) < 1); }
  catch (e) {
    // record how far the frame stayed from the baseline and from the edit
    const now = await t.driver.observe(read.photo);
    t.measure({ name: 'levels-undo-photo', now, baseline: base, edited: bright,
                errorToBaseline: meanError(now, base), errorToEdited: meanError(now, bright) });
    throw e;
  }
    assert(meanError(back, base) < 1, `undo of the levels: photo mean pixel error ${meanError(back, base)} exceeds 1/255`);
    await undoRedo(t, 'redo');
    await until(async () => (await handles(t, area))[2] < flat[2] - 20, 'redo moves the white handle in again');
    await pointAt(t, area, .5, .5, 'double');
    await until(async () => (await handles(t, area)).every((v, i) => Math.abs(v - flat[i]) < 1), 'a double-click resets the handles');
    await pick(t, lv.sel, 'adv:autoscale', /independent/i);
    await until(async () => (await count(t, `${lv.sel} [data-levels-channel]`)) === 3, 'R, G and B tabs for independent channels');
    await t.evidence('levels-channels');

    // 2. Denoise (profiled): the wavelet curves show for the wavelets modes
    const dn = await openCard(t, 'detail', 'denoiseprofile');
    await turnOn(t, dn.sel);
    await pick(t, dn.sel, 'adv:mode', /^non-local means$/i);
    await until(async () => !(await exists(t, `${dn.sel} [data-bands="denoiseprofile"]`)), 'no wavelet curves for non-local means');
    await pick(t, dn.sel, 'adv:mode', /^wavelets$/i);
    await bandsCase(t, dn, 'denoiseprofile', 'denoiseprofile', .001);
  });
}

export async function retouchWavelet(t) {
  await openTool(t, 'heal');
  await pointAt(t, 'svg.spot-svg', .5, .5);
  await until(() => exists(t, 'svg.spot-svg circle.spot-pin'), 'Heal spot added');
  await openTool(t, 'adjust');
  await inAdvanced(t, async () => {
    const { sel } = await openCard(t, 'detail', 'retouch');
    await type(t, sel, 'num_scales', '3');
    const base = await settledPhoto(t);
    const toggle = `${sel} [data-control-id="adv:wavelet-preview"] input`;
    const canvas = `${sel} canvas.retouch-wavelet-preview:not([hidden])`;
    const pixels = () => t.driver.observe(s => document.querySelector(s)?.toDataURL() ?? null, canvas);
    await click(t, toggle);
    const detail = await until(pixels, 'Retouch detail scale preview');
    await pick(t, sel, 'adv:wavelet-scale', /^Residual$/);
    await until(async () => {
      const next = await pixels();
      return next && next !== detail;
    }, 'Retouch residual preview differs from the detail preview');
    assert.equal((await settledPhoto(t)).hash, base.hash, 'the diagnostic leaves the edited canvas unchanged');
    await t.evidence('retouch-wavelet-residual');
    await click(t, toggle);
    assert(!await exists(t, canvas), 'closing the diagnostic removes its canvas');
  });
}

export async function retouchShapeScales(t) {
  const pins = 'svg.spot-svg circle.spot-pin:not(.source)';
  const spotCount = async (n, phase) => {
    const visible = await until(async () => {
      const positions = await t.driver.observe(sel => [...document.querySelectorAll(sel)].map(pin =>
        [Number(pin.getAttribute('cx')), Number(pin.getAttribute('cy'))]), pins);
      return positions.length === n && positions;
    }, `Basic shows ${n} spots after ${phase}`);
    t.measure({ name: phase, visible });
  };
  const shapeRows = (sel) => t.driver.observe(s => [...document.querySelectorAll(
    `${s} [data-control-id^="adv:shape_scale:"]`)].map(row => row.dataset.controlId), sel);

  await openTool(t, 'heal');
  await pointAt(t, 'svg.spot-svg', .35, .4);
  await spotCount(1, 'create first shape');
  await pointAt(t, 'svg.spot-svg', .65, .6);
  await spotCount(2, 'create second shape');
  await openTool(t, 'adjust');
  let first, second;
  await inAdvanced(t, async () => {
    const { sel } = await openCard(t, 'detail', 'retouch');
    await type(t, sel, 'num_scales', '3');
    [first, second] = await shapeRows(sel);
    assert(first && second && first !== second);
    const layer = async (id, name) => until(async () =>
      (await choice(t, sel, id))?.current === name, `${id} is on ${name}`);
    await pick(t, sel, first, /^2$/);
    await layer(first, '2');
    await settledPhoto(t);
    await openTool(t, 'heal');
    await spotCount(1, 'move to detail');
    await pointAt(t, 'svg.spot-svg', .25, .65);
    await spotCount(2, 'add a Basic spot');
    await undoRedo(t, 'undo');
    await spotCount(1, 'undo Basic spot');
    await undoRedo(t, 'undo');
    await spotCount(2, 'undo move to detail');
    await undoRedo(t, 'redo');
    await spotCount(1, 'redo move to detail');
    await openTool(t, 'adjust');
    await openCard(t, 'detail', 'retouch');
    await layer(first, '2');
    await pick(t, sel, first, /^Original image$/);
    await layer(first, 'Original image');
    await settledPhoto(t);
    await openTool(t, 'heal');
    await spotCount(2, 'move to Original image');
    await undoRedo(t, 'undo');
    await spotCount(1, 'undo move to Original image');
    await undoRedo(t, 'redo');
    await spotCount(2, 'redo move to Original image');
    await pointAt(t, 'svg.spot-svg', .35, .4);
    await click(t, '.heal-actions button:first-child');
    await spotCount(1, 'delete the returned shape');
    await settledPhoto(t);
    await undoRedo(t, 'undo');
    await undoRedo(t, 'undo');
    await spotCount(1, 'undo deletion and return the same shape to detail');
    await openTool(t, 'adjust');
    await openCard(t, 'detail', 'retouch');
    await layer(first, '2');
    assert.deepEqual(new Set(await shapeRows(sel)), new Set([first, second]));
    await undoRedo(t, 'redo');
    await layer(first, 'Original image');
    await settledPhoto(t);
    await openTool(t, 'adjust');
    await openCard(t, 'detail', 'retouch');
    await pick(t, sel, second, /^Residual$/);
    await layer(second, 'Residual');
    await settledPhoto(t);
    await t.evidence('retouch-assigned-shapes');
  });
  await until(async () => (await t.sidecars()).length > 0, 'Retouch sidecar saved');
  await t.restart();
  await startup(t);
  await inAdvanced(t, async () => {
    const { sel } = await openCard(t, 'detail', 'retouch');
    assert.deepEqual(new Set(await shapeRows(sel)), new Set([first, second]), 'same native shapes after restart');
    assert.equal((await choice(t, sel, first)).current, 'Original image');
    assert.equal((await choice(t, sel, second)).current, 'Residual');
  });
}
