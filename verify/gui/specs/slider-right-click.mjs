// SPDX-License-Identifier: GPL-3.0-or-later
// A right-press on a slider never shows the web view's own menu (Reload, Inspect Element):
// a right-click without moving leaves the slider alone, and a right-drag moves it slowly.
// WebKit's menu is native and cannot be seen through WebDriver, so a listener added after the
// app's reads whether each contextmenu event ended prevented (WebKit then shows no menu). Text fields keep their menu; that is not pressed here, as it would open a native menu.
import assert from 'node:assert/strict';
import { rangeSelector, reveal } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const EXPOSURE = rangeSelector('exposure');

// read-only: records each contextmenu event's outcome, after every app handler has run
const watchMenus = t => t.driver.observe(() => {
  if (!window.__immageMenus) {
    window.__immageMenus = [];
    window.addEventListener('contextmenu', e => window.__immageMenus.push({ prevented: e.defaultPrevented, type: e.target?.type ?? e.target?.tagName ?? null }));
  }
  window.__immageMenus.length = 0;
  return true;
});
const menus = t => t.driver.observe(() => window.__immageMenus.slice());
const value = t => t.driver.observe(s => Number(document.querySelector(s).value), EXPOSURE);

// WebKitWebDriver loses later presses after a right-button action, so the two checks
// are two cases, each run in a launch of its own

export async function sliderRightClick(t) {
  await panel(t, 'basic');
  await settledPhoto(t);
  await watchMenus(t);
  // a right-click without moving leaves the slider alone and opens no menu
  const before = await value(t);
  const at = await reveal(t, EXPOSURE);
  await t.driver.rightClick(at.x, at.y);
  const off = await until(async () => { const m = await menus(t); return m.length > 0 && m; }, 'the right-click reached the page as a contextmenu event');
  assert(off.every(m => m.prevented), `the web view's menu is blocked on a slider ${JSON.stringify(off)}`);
  assert.equal(await value(t), before, 'a right-click without moving leaves Exposure as it was');
  await t.evidence('slider-right-click');
}

export async function sliderRightDrag(t) {
  await panel(t, 'basic');
  await settledPhoto(t);
  // a right-drag moves the slider and opens no menu, during the drag or after it
  await watchMenus(t);
  const start = await value(t);
  const from = await reveal(t, EXPOSURE);
  await t.driver.rightDrag(from, { x: from.x + 80, y: from.y });
  await until(async () => (await value(t)) > start, 'a right-drag moves Exposure up');
  // a press's contextmenu can come after the release (macOS-style); give it time to arrive
  await new Promise(r => setTimeout(r, 400));
  const on = await menus(t);
  assert(on.every(m => m.prevented), `the web view's menu is blocked during and after a right-drag ${JSON.stringify(on)}`);
  await t.evidence('slider-right-drag');
}
