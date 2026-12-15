// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Adjust mode (issue #59): the Backquote toggle, a letter picking Exposure,
// arrow keys, the photo wheel, a typed value, Backspace reset and Escape.
// No Shift is used (WebDriver typing drops it); keys go to the page as real
// key actions and the wheel as a real WebDriver wheel action over the photo.
import assert from 'node:assert/strict';
import { inspect, openTool, rangeSelector, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { setMode } from './editing-mode.mjs';

const BACKQUOTE = '`', ESC = '\uE00C', UP = '\uE013', ENTER = '\uE007', BACKSPACE = '\uE003';
const SELECTOR = rangeSelector('exposure');
const exposure = async t => +(await t.driver.observe(inspect, SELECTOR)).value;
const bar = (t, sel = '.adjust-bar') => t.driver.observe(s => {
  const e = document.querySelector(s);
  return e && { text: e.textContent, value: e.querySelector('.adjust-value')?.textContent ?? null,
    keys: [...e.querySelectorAll('.adjust-map kbd')].map(k => k.textContent) };
}, sel);
const near = (a, b) => Math.abs(a - b) < 0.0051;

async function waitExposure(t, want, label) {
  let last;
  await until(async () => near(last = await exposure(t), want), `${label}: Exposure ${want} (now ${last})`, 15000);
}

export async function adjustMode(t) {
  await openTool(t, 'adjust');
  const wasAdvanced = await t.driver.observe(() => !!document.querySelector('.advanced-search'));
  try {
    if (wasAdvanced) await setMode(t, 'Simple');
    await reveal(t, SELECTOR);
    // nothing is clicked on the slider: a focused range keeps the arrow keys
    const start = await exposure(t);
    assert(near(start, 0), `Exposure starts neutral, not ${start}`);
    assert(!await bar(t), 'no adjust bar before the mode is on');

    // Backquote shows the bar with the letter map
    await t.driver.keys(BACKQUOTE);
    await until(() => bar(t), 'adjust bar appears');
    const map = await bar(t);
    assert(map.keys.includes('E') && map.keys.includes('C') && map.keys.length === 13, `letter map lists 13 letters: ${map.keys}`);
    assert(/Exposure/.test(map.text), 'letter map names Exposure');
    await t.evidence('adjust-map');

    // E picks Exposure
    await t.driver.keys('e');
    await until(async () => (await bar(t))?.value !== null && /Exposure/.test((await bar(t)).text), 'bar shows Exposure');
    assert((await bar(t)).value === (await t.driver.observe(inspect, SELECTOR)).displayed, 'bar value matches the panel value');

    // ArrowUp three times: +0.30 (a step is 0.1 EV), one key at a time so none is dropped
    for (let i = 1; i <= 3; i++) {
      await t.driver.keys(UP);
      await waitExposure(t, i * 0.1, `ArrowUp ${i}`);
    }
    const panel = await t.driver.observe(inspect, SELECTOR);
    assert.equal((await bar(t)).value, panel.displayed, 'bar and panel show the same value');
    assert.equal(panel.displayed, '+0.30', 'displayed Exposure is +0.30');

    // wheel over the photo: one notch up is a step, and the photo does not zoom
    const zoomOf = () => t.driver.observe(() => document.querySelector('main.viewer')?.className.match(/zoom-\w+/)?.[0]);
    const zoomBefore = await zoomOf();
    const v = await t.driver.observe(inspect, 'main.viewer');
    await t.driver.wheel(v.x, v.y - v.bounds.height * 0.25, -50);
    let after;
    await until(async () => (after = await exposure(t)) > 0.3 + 0.001, 'wheel raises Exposure');
    t.measure({ name: 'wheel notch', steps: Math.round((after - 0.3) / 0.1) });
    assert(after - 0.3 < 0.351, `one notch is at most three steps, got ${after - 0.3}`);
    assert.equal(await zoomOf(), zoomBefore, 'the wheel did not zoom the photo');

    // a typed value applies on Enter
    await t.driver.keys('1', '.', '5');
    await until(async () => (await bar(t))?.value === '1.5', 'bar shows the typed 1.5');
    await t.driver.keys(ENTER);
    await waitExposure(t, 1.5, 'typed value');
    assert.equal((await t.driver.observe(inspect, SELECTOR)).displayed, '+1.50', 'displayed Exposure is +1.50');
    await t.evidence('adjust-typed');

    // Backspace resets to neutral
    await t.driver.keys(BACKSPACE);
    await waitExposure(t, 0, 'Backspace reset');

    // Escape leaves the mode
    await t.driver.keys(ESC);
    await until(async () => !await bar(t), 'adjust bar gone after Escape');
  } finally {
    // leave the mode and the value as they were
    if (await bar(t)) await t.driver.keys(ESC);
    // the slider may be gone (another tool open): the failure above is the one to report
    const left = await t.driver.observe(inspect, SELECTOR).catch(() => null);
    if (left && !near(+left.value, 0)) {
      const s = await reveal(t, SELECTOR);
      await t.driver.point(s.label.x, s.label.y, 2);
    }
    if (wasAdvanced) await setMode(t, 'Advanced');
  }
}
