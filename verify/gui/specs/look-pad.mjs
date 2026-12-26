// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, rangeSelector } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

// Basic's Look tab: the pad and Strength show there, a keyboard move changes
// the photo and lays an orange share on Exposure without moving its own
// value, the Sliders tab names the look and Show comes back, and Reset
// returns the photo
const LOOK_TAB = '.basic-view button[data-value="look"]';
const SLIDERS_TAB = '.basic-view button[data-value="sliders"]';
export async function lookPad(t) {
  const state = () => t.driver.observe((exposure) => {
    const pad = document.querySelector('.look-pad');
    const strength = document.querySelector('[data-control-id="look_strength"]');
    const own = document.querySelector(exposure);
    const readout = own?.closest('.slider')?.querySelector('.value');
    return {
      pad: pad ? { text: pad.getAttribute('aria-valuetext'), visible: pad.getBoundingClientRect().width > 0 } : null,
      strength: !!strength && strength.getBoundingClientRect().width > 0,
      exposure: own ? Number(own.value) : null,
      layered: !!readout?.classList.contains('layered'),
      elsewhere: !!document.querySelector('.look-elsewhere'),
      reset: document.querySelector('.look-actions button')?.disabled ?? null,
    };
  }, rangeSelector('exposure'));
  await panel(t, 'basic');
  await click(t, LOOK_TAB);
  await until(async () => (await state()).pad?.visible, 'the Look pad on the Look tab');
  const start = await state();
  assert(start.strength, 'Strength shows under the pad');
  const original = await settledPhoto(t);
  t.measure({ name: 'look-pad-start', pad: start.pad.text, exposure: start.exposure });

  // focus the pad on its center (a click there sets it to the center), then
  // Shift+Up four times: Bright 40
  await click(t, '.look-pad');
  await t.driver.keys('\uE008', '\uE013', '\uE013', '\uE013', '\uE013', '\uE000');
  const moved = await until(async () => { const s = await state(); return /40/.test(s.pad?.text ?? '') && s; },
    'the pad at Bright 40');
  const bright = await settledPhoto(t, photo => photo.hash !== original.hash);
  assert.equal(moved.exposure, start.exposure, 'the pad does not move the Exposure slider itself');
  assert(moved.layered, 'Exposure shows the pad share in its readout');
  assert.equal(moved.reset, false, 'Reset is enabled once the pad moves');
  await t.evidence('look-bright-40');

  // the Sliders tab hides the pad and names the look; Show brings it back
  await click(t, SLIDERS_TAB);
  await until(async () => { const s = await state(); return !s.pad && s.elsewhere; }, 'the look note on the Sliders tab');
  await t.evidence('sliders-tab-note');
  await click(t, '.look-elsewhere button');
  await until(async () => (await state()).pad?.visible, 'Show returns to the Look tab');

  // Reset: the pad at its center and the photo as it was
  await click(t, '.look-actions button');
  await until(async () => { const s = await state(); return s.reset === true && !s.layered; }, 'the pad reset');
  await settledPhoto(t, photo => photo.hash === original.hash);
  t.measure({ name: 'look-pad', original: original.hash, bright: bright.hash });
  // leave Basic on the Sliders tab, as the other cases expect
  await click(t, SLIDERS_TAB);
}
