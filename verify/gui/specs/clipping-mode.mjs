// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, rangeSelector, reveal } from '../support/controls.mjs';
import { panel, textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { until } from '../support/webdriver.mjs';
import { dismissTour, settledPhoto } from './smoke.mjs';

const low = '.histogram button.clip-low';
const high = '.histogram button.clip-high';
const menu = '.histogram .clip-menu';

export async function clippingMode(t) {
  const open = async trigger => {
    const { x, y } = await reveal(t, trigger);
    await t.driver.rightClick(x, y);
    await reveal(t, `${menu} button[aria-pressed="true"]`);
  };
  const selected = () => t.driver.observe(s =>
    document.querySelector(`${s} button[aria-pressed="true"]`)?.textContent, menu);
  const countHighlights = () => t.driver.observe(() => {
    const canvas = Array.from(document.querySelectorAll('canvas.layer.clip:not(.empty)')).at(-1);
    if (!canvas?.width || !canvas.height) return 0;
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 255 && pixels[i + 3] === 255) red++;
    }
    return red;
  });
  const pressed = selector => t.driver.observe(s =>
    document.querySelector(s)?.getAttribute('aria-pressed') === 'true', selector);

  await panel(t, 'basic');
  const baseline = await settledPhoto(t);
  const exposure = rangeSelector('exposure');
  await click(t, exposure);
  await t.driver.keys('\uE010'); // End
  await until(() => t.driver.observe(s => {
    const input = document.querySelector(s);
    return input && input.value === input.max;
  }, exposure), 'Exposure at its upper limit');
  await settledPhoto(t, photo => photo.hash !== baseline.hash);

  await open(high);
  assert.equal(await selected(), 'RGB channels');
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe((popup, trigger) =>
    !document.querySelector(popup) && document.activeElement?.matches(trigger), menu, high),
  'Escape dismisses the menu and returns focus');
  assert.equal(await pressed(high), false, 'right-click leaves the warning toggle off');

  await click(t, high);
  const rgb = await until(countHighlights, 'RGB highlight overlay has red pixels');
  await open(low);
  assert.equal(await selected(), 'RGB channels');
  await textButton(t, menu, 'Luminance only');
  const luminance = await until(async () => {
    const red = await countHighlights();
    return red > 0 && red < rgb && { red };
  }, 'luminance repaints the active overlay with fewer red pixels');
  t.measure({ name: 'highlight-overlay', rgb, luminance: luminance.red });
  await t.evidence('luminance-overlay');

  await open(high);
  assert.equal(await selected(), 'Luminance only');
  await t.evidence('clipping-mode-menu');
  await textButton(t, menu, 'RGB channels');
  await until(async () => await countHighlights() === rgb, 'RGB restores the original overlay');

  await t.driver.keys('j');
  await until(async () => await pressed(low) && await pressed(high), 'J enables both warnings');
  await t.driver.keys('j');
  await until(async () => !await pressed(low) && !await pressed(high), 'J disables both warnings');

  await open(low);
  await textButton(t, menu, 'Luminance only');
  await waitSetting(t, 'immage.scope', value => JSON.parse(value)?.clipMode === 'luminance',
    'luminance mode saved to the isolated profile');
  await t.restart();
  await settledPhoto(t);
  await dismissTour(t);
  await open(high);
  assert.equal(await selected(), 'Luminance only', 'both triangles use the saved mode after restart');
}
