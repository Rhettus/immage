// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { click, inspect, openTool, rangeSelector, reveal } from '../support/controls.mjs';
import { Blocked, openMaskGroup, panel, textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { pause, until } from '../support/webdriver.mjs';
import { setMode } from './editing-mode.mjs';
import { settledPhoto } from './smoke.mjs';

const KEY = 'immage.editMode';
const CTRL = '\uE009';
const JUMP_HINT = /Ctrl-click|⌘-click/i;

const readTitle = (t, controlId) => t.driver.observe(
  id => document.querySelector(`[data-control-id=${JSON.stringify(id)}]`)?.getAttribute('title') ?? '',
  controlId,
);

async function findUntouchedSlider(t) {
  const candidates = [
    ['basic', 'dehaze'],
    ['effects', 'vig_amount'],
    ['effects', 'grain_amount'],
  ];
  for (const [group, id] of candidates) {
    await panel(t, group);
    const s = await reveal(t, rangeSelector(id));
    const title = await readTitle(t, id);
    if (!JUMP_HINT.test(title) && Math.abs(+s.value) < 0.001) {
      return { group, id, title, value: s.value };
    }
  }
  throw new Blocked('No untouched neutral Simple slider without an Advanced card');
}

export async function sliderAdvancedJump(t) {
  await settledPhoto(t);
  await openTool(t, 'adjust');
  const originalValue = await waitSetting(t, KEY, () => true, 'settings file readable');
  const original = originalValue === 'advanced' ? 'Advanced' : 'Simple';

  try {
    // 1. Start in Simple mode on the Adjustments panel.
    if (original === 'Advanced') await setMode(t, 'Simple');
    await openTool(t, 'adjust');
    await until(() => t.driver.observe(() => !document.querySelector('.advanced-search') && !!document.querySelector('[data-panel-id="basic"]')),
      'Simple Adjustments view');

    // 2. Untouched slider in Simple mode whose darktable module is inactive does nothing on Ctrl+click.
    const untouched = await findUntouchedSlider(t);
    assert(!JUMP_HINT.test(untouched.title), `${untouched.id} tooltip must not offer jump when inactive (got "${untouched.title}")`);
    const untouchedLabel = await reveal(t, `[data-control-id=${JSON.stringify(untouched.id)}] label`);
    await t.driver.modifiedPoint(CTRL, untouchedLabel.x, untouchedLabel.y);
    await pause(400);
    assert.equal(await t.driver.observe(() => !!document.querySelector('.advanced-search')), false,
      `Ctrl+clicking untouched ${untouched.id} must keep Simple mode`);
    const untouchedAfter = await t.driver.observe(inspect, rangeSelector(untouched.id));
    assert.equal(untouchedAfter?.value, untouched.value,
      `Ctrl+clicking untouched ${untouched.id} must not change its value`);

    // 3. Edit Exposure so its darktable module is active, then Ctrl+click its track
    // off-center to jump to Advanced without changing its value.
    await panel(t, 'basic');
    const expVal = await reveal(t, '[data-control-id="exposure"] .value');
    await t.driver.point(expVal.x, expVal.y, 2);
    await until(() => t.driver.observe(() => !!document.querySelector('[data-control-id="exposure"] .value-edit')),
      'Exposure numeric editor');
    await t.driver.keys(...'0.5', '\uE007');
    await settledPhoto(t);
    const exposureTitle = await until(async () => {
      const title = await readTitle(t, 'exposure');
      return JUMP_HINT.test(title) ? title : false;
    }, 'Exposure tooltip updates with jump hint');
    assert(JUMP_HINT.test(exposureTitle), `Exposure tooltip must include jump hint (got "${exposureTitle}")`);
    const exposure = await reveal(t, rangeSelector('exposure'));
    const exposureBefore = exposure.value;
    assert(Math.abs(+exposureBefore - 0.5) < 0.02, `Exposure should be ~0.5 before jump (got ${exposureBefore})`);
    const offCenterX = exposure.bounds.x + exposure.bounds.width * 0.25;
    await t.driver.modifiedPoint(CTRL, offCenterX, exposure.y);

    await until(() => t.driver.observe(() => {
      const search = !!document.querySelector('.advanced-search');
      const card = document.querySelector('[data-panel-id="basic"] [data-module^="exposure#"]');
      return search && !!card && !!card.querySelector('.collapse.open') && card.classList.contains('fresh');
    }), 'Exposure card open and flashed in Advanced');
    await t.evidence('slider-jump-adjustments');

    await setMode(t, 'Simple');
    await openTool(t, 'adjust');
    await panel(t, 'basic');
    const exposureAfter = await reveal(t, rangeSelector('exposure'));
    assert(Math.abs(+exposureAfter.value - +exposureBefore) < 0.001,
      `Exposure value unchanged after Ctrl+click jump (before ${exposureBefore}, after ${exposureAfter.value})`);

    // 4. Masks panel: untouched mask slider does nothing, edited mask slider jumps to its mask card.
    await openTool(t, 'masks');
    await click(t, '.create-mask');
    await textButton(t, '.shape-menu-list', 'Linear Gradient');
    const photo = await reveal(t, 'svg.mask-svg');
    await t.driver.drag({ x: photo.x, y: photo.y - photo.bounds.height * .2 },
                        { x: photo.x, y: photo.y + photo.bounds.height * .2 });
    await until(() => t.driver.observe(() => document.querySelector('.mask-list > li.on .mask-ops') !== null), 'mask created');

    await openMaskGroup(t, 'Tone');
    const maskExposureSel = rangeSelector('l_exposure');
    const maskUntouchedBefore = await reveal(t, maskExposureSel);
    const maskUntouchedTitle = await readTitle(t, 'l_exposure');
    assert(!JUMP_HINT.test(maskUntouchedTitle),
      `Untouched mask Exposure tooltip must not offer jump (got "${maskUntouchedTitle}")`);
    const maskLabel = await reveal(t, '[data-control-id="l_exposure"] label');
    await t.driver.modifiedPoint(CTRL, maskLabel.x, maskLabel.y);
    await pause(400);
    assert.equal(await t.driver.observe(() => !!document.querySelector('.mask-advanced-cards')), false,
      'Ctrl+clicking untouched mask Exposure must stay in Simple mode');
    const maskUntouchedAfter = await t.driver.observe(inspect, maskExposureSel);
    assert.equal(maskUntouchedAfter?.value, maskUntouchedBefore.value,
      'Ctrl+clicking untouched mask Exposure must not change its value');

    // Edit mask Exposure so the mask owns an exposure module instance.
    const beforeMaskEdit = await settledPhoto(t);
    const valueBox = await reveal(t, '[data-control-id="l_exposure"] .value');
    await t.driver.point(valueBox.x, valueBox.y, 2);
    await until(() => t.driver.observe(() => !!document.querySelector('[data-control-id="l_exposure"] .value-edit')),
      'mask Exposure numeric editor');
    await t.driver.keys('1', '\uE007');
    await until(async () => Math.abs(+(await t.driver.observe(inspect, maskExposureSel)).value - 1) < .02,
      'mask Exposure set to 1');
    await settledPhoto(t, p => p.hash !== beforeMaskEdit.hash);

    await until(async () => JUMP_HINT.test(await readTitle(t, 'l_exposure')), 'mask Exposure jump hint');
    const maskEdited = await reveal(t, maskExposureSel);
    const maskBeforeJump = maskEdited.value;
    const maskOffCenterX = maskEdited.bounds.x + maskEdited.bounds.width * 0.25;
    await t.driver.modifiedPoint(CTRL, maskOffCenterX, maskEdited.y);

    await until(() => t.driver.observe(() => {
      const cards = document.querySelector('.mask-advanced-cards');
      const card = cards?.querySelector('[data-module^="exposure#"]');
      return !!cards && !!card && !!card.querySelector('.collapse.open') && card.classList.contains('fresh');
    }), 'mask Exposure card open and flashed in Advanced');
    await t.evidence('slider-jump-masks');

    await setMode(t, 'Simple');
    await openTool(t, 'masks');
    await openMaskGroup(t, 'Tone');
    const maskAfterJump = await reveal(t, maskExposureSel);
    assert(Math.abs(+maskAfterJump.value - 1) < .02, `mask Exposure still ~1 after jump (got ${maskAfterJump.value})`);
    assert(Math.abs(+maskAfterJump.value - +maskBeforeJump) < 0.001,
      `mask Exposure unchanged by Ctrl+click (before ${maskBeforeJump}, after ${maskAfterJump.value})`);
  } finally {
    try {
      const current = await waitSetting(t, KEY, () => true, 'editing mode setting');
      if ((current === 'advanced' ? 'Advanced' : 'Simple') !== original) await setMode(t, original);
    } catch { /* the failure above is the one to report */ }
  }
}
