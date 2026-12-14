// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import * as read from '../support/observations.mjs';
import { panel } from '../support/scenario.mjs';
import { reveal, rangeSelector, click, openTool, inspect } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

const RESTARTED = 'The engine restarted. The photo was reopened from its last save; undo history was cleared.';
const status = t => t.driver.observe(() => document.querySelector('.status')?.textContent ?? '');
const failed = t => t.driver.observe(() => /The engine keeps stopping/.test(document.querySelector('.activities')?.textContent ?? ''));
const summary = ({ rgba, ...rest }) => rest;

// Drag Exposure to a target through the real slider, then wait for the value.
async function dragExposure(t, target) {
  await panel(t, 'basic');
  await reveal(t, '[data-control-id="exposure"] label');
  await reveal(t, rangeSelector('exposure'));
  const slider = await until(async () => { const s = await t.driver.observe(read.exposure); return s?.visible && s.hit && !s.disabled && s; }, 'visible Exposure slider');
  const { x, y, width, height } = slider.bounds;
  const at = value => ({ x: x + 8 + (width - 16) * (value - slider.min) / (slider.max - slider.min), y: y + height / 2 });
  await t.driver.drag(at(slider.value), at(target));
  return until(async () => { const s = await t.driver.observe(read.exposure); return Math.abs(s.value - target) < .3 && s; }, `Exposure near ${target}`);
}
const sidecarText = async t => (await t.sidecars()).join('\n');
// the sidecar is saved about 600 ms after an edit
const savedSince = (t, before) => until(async () => { const now = await sidecarText(t); return now !== before && now; }, 'edit saved to the sidecar', 15000);

export async function engineRestart(t) {
  const baseline = await settledPhoto(t);
  const before = await sidecarText(t);
  const edited = await dragExposure(t, 1);
  await savedSince(t, before);
  const afterEdit = await settledPhoto(t, p => p.hash !== baseline.hash);

  const pid = await t.killEngine();
  t.measure({ name: 'engine-killed', pid, exposure: edited.value });

  // the restarting status can be short; the final message is what is required
  let sawRestarting = false;
  await until(async () => {
    const s = await status(t);
    if (/Restarting the engine/.test(s)) sawRestarting = true;
    assert(!(await failed(t)), 'the app gave up: The engine keeps stopping');
    return s === RESTARTED;
  }, 'the engine restart message', 90000);
  const reopenedAt = Date.now();
  t.measure({ name: 'restart-status', sawRestarting });
  await t.evidence('engine-restarted');

  // the same photo, with the saved edit, rendered by the new engine
  const slider = await until(async () => { const s = await t.driver.observe(read.exposure); return s && !s.disabled && s; }, 'Exposure control after restart');
  assert(Math.abs(slider.value - edited.value) < .05, `Exposure after restart ${slider.value}, edited ${edited.value}`);
  const restored = await settledPhoto(t);
  assert(restored.alpha > 250 && restored.luma > 1, 'restarted engine renders the photo');
  assert(Math.abs(restored.luma - afterEdit.luma) < Math.abs(restored.luma - baseline.luma), `restored photo keeps the edit (luma ${restored.luma}, edited ${afterEdit.luma}, neutral ${baseline.luma})`);
  t.measure({ name: 'restored', photo: summary(restored) });

  // the new engine takes edits
  const mid = await sidecarText(t);
  const again = await dragExposure(t, -1);
  await savedSince(t, mid);
  const darker = await settledPhoto(t, p => p.hash !== restored.hash && p.luma < restored.luma - 2);
  t.measure({ name: 'edit-after-restart', slider: again, photo: summary(darker) });
  assert(!(await failed(t)), 'no "The engine keeps stopping" message');

  // fe87f665: a photo with a mask reopens with the mask after an engine restart
  await openTool(t, 'masks');
  await click(t, '.create-mask'); await textButton(t, '.shape-menu-list', 'Linear Gradient');
  const area = await reveal(t, 'svg.mask-svg');
  await t.driver.drag({ x: area.x, y: area.y - area.bounds.height * .2 }, { x: area.x, y: area.y + area.bounds.height * .2 });
  await until(() => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length === 1), 'mask created');
  const unmasked = await settledPhoto(t);
  const sidecarBefore = await sidecarText(t);
  const maskSlider = await reveal(t, rangeSelector('l_exposure'));
  await t.driver.point(maskSlider.bounds.x + maskSlider.bounds.width * (+maskSlider.value - maskSlider.min) / (maskSlider.max - maskSlider.min), maskSlider.y);
  await t.driver.keys(...Array(50).fill('\uE014')); // ArrowRight raises the mask's Exposure
  await until(async () => +(await t.driver.observe(inspect, rangeSelector('l_exposure'))).value > +maskSlider.value + .05, 'mask Exposure raised');
  const masked = await settledPhoto(t, p => p.hash !== unmasked.hash);
  const maskedValue = +(await t.driver.observe(inspect, rangeSelector('l_exposure'))).value;
  await savedSince(t, sidecarBefore);
  await pause(1500); // let a later save of the same edit finish before the engine is killed
  await t.evidence('mask-before-restart');

  // an engine that dies within 30 s of a reopen is blamed on the photo, which
  // is then not reopened (REOPEN_GUARD_MS, engineState.ts): wait it out
  await pause(Math.max(0, 31000 - (Date.now() - reopenedAt)));
  const startedAt = Date.now();
  const pid2 = await t.killEngine();
  t.measure({ name: 'engine-killed-with-mask', pid: pid2, maskedValue });
  let sawAgain = false;
  await until(async () => {
    const s = await status(t);
    if (/Restarting the engine/.test(s)) sawAgain = true;
    assert(!(await failed(t)), 'the app gave up after the second kill: The engine keeps stopping');
    // the status still reads the first restart until the second one starts
    return s === RESTARTED && (sawAgain || Date.now() - startedAt > 8000);
  }, 'the engine restart message after the second kill', 90000);
  await openTool(t, 'masks');
  await until(() => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length === 1), 'the mask is listed after the restart', 30000);
  await click(t, '.mask-list > li:nth-child(1) .mask-thumb');
  const reopened = await until(async () => { const s = await t.driver.observe(inspect, rangeSelector('l_exposure')); return s && Math.abs(+s.value - maskedValue) < .1 && s; }, 'the mask keeps its Exposure after the restart', 30000);
  const after = await settledPhoto(t);
  assert(after.alpha > 250 && after.luma > 1, 'the canvas renders after the restart with a mask');
  assert(Math.abs(after.luma - masked.luma) < Math.abs(after.luma - unmasked.luma), `the masked edit shows after the restart (luma ${after.luma}, masked ${masked.luma}, unmasked ${unmasked.luma})`);
  const notice = await status(t);
  assert(!/error|fail|could not|unable/i.test(notice), `no error message after the restart: ${notice}`);
  t.measure({ name: 'restored-with-mask', maskedValue, reopened: reopened.value, photo: summary(after), sawAgain });
  await t.evidence('mask-after-restart');

  const log = await t.engineLog();
  assert(log.length > 0, 'engine.log still exists');
  await t.evidence('engine-restart-edited');
}
