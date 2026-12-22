// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { Blocked, textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { until } from '../support/webdriver.mjs';
import { meanError } from '../support/cards.mjs';
import { settledPhoto } from './smoke.mjs';

const BUTTON = 'button[data-action="raw-overexposed"]';
const MENU = '.raw-overexposed-menu[role="dialog"]';
const MODE_GROUP = `${MENU} [role="radiogroup"][aria-label="Mode"]`;
const COLOR_GROUP = `${MENU} [role="radiogroup"][aria-label="Color"]`;
const THRESHOLD_OUTPUT = `${MENU} .raw-overexposed-threshold output`;
const THRESHOLD_RANGE = `${MENU} .raw-overexposed-threshold input[type="range"]`;
const STORAGE_KEY = 'immage.rawOverexposed';

const shiftO = t => t.driver.chord('\uE008', 'O');

export async function rawOverexposed(t) {
  if (!t.fixture.raw) {
    throw new Blocked('raw-overexposed needs a RAW fixture (e.g. darktable/src/tests/integration/images/hlrecovery.arw)');
  }
  if (await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) {
    await click(t, '.rail .library-toggle');
    await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'editor view');
  }
  const baseline = await settledPhoto(t);

  const readButton = () => t.driver.observe(sel => {
    const btn = document.querySelector(sel);
    if (!btn) return null;
    return {
      disabled: btn.disabled,
      pressed: btn.getAttribute('aria-pressed'),
    };
  }, BUTTON);

  const readMenu = () => t.driver.observe((menuSel, modeSel, colorSel, outSel, rangeSel) => {
    const menu = document.querySelector(menuSel);
    if (!menu) return null;
    const activeLabel = group => menu.querySelector(`${group} button[role="radio"][aria-checked="true"]`)?.textContent.trim() ?? null;
    const colorBtns = [...menu.querySelectorAll(`${colorSel} button[role="radio"]`)].map(b => ({
      label: b.textContent.trim(),
      disabled: b.disabled,
      checked: b.getAttribute('aria-checked') === 'true',
    }));
    const out = menu.querySelector(outSel)?.textContent.trim() ?? null;
    const range = menu.querySelector(rangeSel);
    return {
      mode: activeLabel(modeSel),
      color: activeLabel(colorSel),
      colorButtons: colorBtns,
      thresholdText: out,
      thresholdValue: range ? Number(range.value) : null,
    };
  }, MENU, MODE_GROUP, COLOR_GROUP, THRESHOLD_OUTPUT, THRESHOLD_RANGE);

  const openPopover = async () => {
    const { x, y } = await reveal(t, BUTTON);
    await t.driver.rightClick(x, y);
    return until(readMenu, 'Raw overexposed options popover');
  };

  // 1. Button is visible, enabled, and starts off.
  await reveal(t, BUTTON);
  const initialBtn = await until(readButton, 'RawOverexposedButton state');
  assert.equal(initialBtn.disabled, false, 'Raw overexposed button is enabled on a RAW fixture');
  assert.equal(initialBtn.pressed, 'false', 'Raw overexposed starts toggled off');

  // 2. Right-click opens popover with CFA color / Red / 1.00; Escape dismisses and returns focus.
  const defaults = await openPopover();
  const geom = await t.driver.observe((menuSel, btnSel) => {
    const m = document.querySelector(menuSel).getBoundingClientRect();
    const b = document.querySelector(btnSel).getBoundingClientRect();
    const gap = Math.max(0, m.left - b.right, b.left - m.right, m.top - b.bottom, b.top - m.bottom);
    return { width: m.width, gap, viewport: innerWidth };
  }, MENU, BUTTON);
  t.measure({ name: 'popover-geometry', ...geom });
  assert(geom.width <= 360, `popover is a compact panel, not ${geom.width}px wide`);
  assert(geom.gap <= 24, `popover opens beside its button (gap ${geom.gap}px)`);
  assert.equal(defaults.mode, 'CFA color', `default mode: ${JSON.stringify(defaults)}`);
  assert.equal(defaults.color, 'Red', `default color: ${JSON.stringify(defaults)}`);
  assert.equal(defaults.thresholdText, '1.00', `default threshold readout: ${JSON.stringify(defaults)}`);
  assert.equal(defaults.thresholdValue, 1, `default threshold slider value: ${JSON.stringify(defaults)}`);
  assert(defaults.colorButtons.every(b => b.disabled), 'Color buttons start disabled in CFA color mode');

  await t.driver.keys('\uE00C'); // Escape
  await until(() => t.driver.observe((menuSel, btnSel) =>
    !document.querySelector(menuSel) && document.activeElement?.matches(btnSel), MENU, BUTTON),
  'Escape dismisses popover and returns focus to button');
  assert.equal((await readButton())?.pressed, 'false', 'Escape keeps raw overexposed toggle off');

  // 3. Enable via button click (CFA color); rendered frame changes from baseline.
  await click(t, BUTTON);
  await until(async () => (await readButton())?.pressed === 'true', 'Raw overexposed enabled');
  const cfaFrame = await settledPhoto(t, p => p.hash !== baseline.hash);
  t.measure({ name: 'cfa-color', meanAbsoluteError: meanError(cfaFrame, baseline) });
  await t.evidence('raw-overexposed-cfa');

  // 4. Switch Mode to Solid color -> Color buttons enabled -> switch Color to Green.
  await openPopover();
  await textButton(t, MODE_GROUP, 'Solid color');
  const solidState = await until(async () => {
    const m = await readMenu();
    return m?.mode === 'Solid color' && m.colorButtons.every(b => !b.disabled) ? m : false;
  }, 'Solid color enables Color buttons');
  assert.equal(solidState.colorButtons.length, 4, 'Color segmented control lists 4 colors');
  await textButton(t, COLOR_GROUP, 'Green');
  await until(async () => (await readMenu())?.color === 'Green', 'Green color selected');
  // the pointer still rests on Green: a selected choice keeps its accent fill under hover
  const fills = await t.driver.observe(sel => {
    const btns = [...document.querySelectorAll(`${sel} button[role="radio"]`)];
    const on = btns.find(b => b.getAttribute('aria-checked') === 'true');
    const off = btns.find(b => b.getAttribute('aria-checked') !== 'true');
    return { on: getComputedStyle(on).backgroundColor, off: getComputedStyle(off).backgroundColor };
  }, COLOR_GROUP);
  t.measure({ name: 'selected-fill', ...fills });
  assert.notEqual(fills.on, fills.off, `selected color keeps its fill under the pointer: ${JSON.stringify(fills)}`);
  const solidFrame = await settledPhoto(t, p => p.hash !== baseline.hash && p.hash !== cfaFrame.hash);
  t.measure({ name: 'solid-green', meanAbsoluteError: meanError(solidFrame, baseline) });
  await t.evidence('raw-overexposed-solid');

  // 5. Switch Mode to False color -> Color buttons disabled.
  await textButton(t, MODE_GROUP, 'False color');
  await until(async () => {
    const m = await readMenu();
    return m?.mode === 'False color' && m.colorButtons.every(b => b.disabled) ? m : false;
  }, 'False color disables Color buttons');
  const falseColorFrame = await settledPhoto(t, p => p.hash !== baseline.hash && p.hash !== solidFrame.hash);
  t.measure({ name: 'false-color', meanAbsoluteError: meanError(falseColorFrame, baseline) });
  await t.evidence('raw-overexposed-falsecolor');

  // Dismiss popover before keyboard shortcut toggle off.
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(m => !document.querySelector(m), MENU), 'popover closed');

  // 6. Toggle off via Shift+O; frame returns to baseline.
  await shiftO(t);
  await until(async () => (await readButton())?.pressed === 'false', 'Shift+O disables Raw overexposed');
  let restored;
  try {
    restored = await settledPhoto(t, p => p.hash === baseline.hash || meanError(p, baseline) < 1);
  } catch {
    restored = await settledPhoto(t);
  }
  const restoreError = meanError(restored, baseline);
  t.measure({ name: 'restored', hashMatch: restored.hash === baseline.hash, meanAbsoluteError: restoreError });
  assert(restored.hash === baseline.hash || restoreError < 1,
    `Shift+O off: photo mean pixel error ${restoreError} exceeds 1/255`);

  // 7. Verify settings persistence.
  const persisted = await waitSetting(t, STORAGE_KEY, value => {
    try {
      const parsed = JSON.parse(value ?? '');
      return parsed.mode === 2 && parsed.colorscheme === 1 && parsed.threshold === 1;
    } catch {
      return false;
    }
  }, 'immage.rawOverexposed persisted');
  t.measure({ name: 'persisted-setting', value: JSON.parse(persisted) });
}
