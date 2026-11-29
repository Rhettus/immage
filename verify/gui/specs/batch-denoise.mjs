// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';

export async function batchDenoise(t) {
  const tile = stem => `.filmstrip.grid .thumb[title^="${stem}"]`;
  const first = `${tile('denoise-first.')} .thumb-image`;
  const dialog = '.modal.denoise';
  await click(t, '.rail .library-toggle');
  await click(t, first);
  await t.driver.chord('\uE009', 'a');
  const { x, y } = await reveal(t, first);
  await t.driver.rightClick(x, y);
  const menuButton = await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('.context-menu:not(.submenu) > button')].findIndex(button =>
      button.textContent.trim() === 'AI Denoise…') + 1), 'Library AI Denoise action');
  await click(t, `.context-menu:not(.submenu) > button:nth-of-type(${menuButton})`);
  await until(() => t.driver.observe(selector => {
    const modal = document.querySelector(selector);
    const canvas = modal?.querySelector('.denoise-view canvas');
    if (!canvas || modal.querySelector('.denoise-state')) return false;
    const pixel = canvas.getContext('2d').getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
    return pixel[3] > 0;
  }, dialog), 'selected RAW preview', 90000);
  const summary = await t.driver.observe(selector => document.querySelector(selector).textContent, dialog);
  assert.match(summary, /Denoise 2 RAW photos/);
  assert.match(summary, /1 selected photo will be skipped/);
  await t.evidence('batch-preview', dialog);
  await click(t, `${dialog} button.primary`);
  await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('.activity')].some(el => /AI Denoise [01] of 2/.test(el.textContent))),
  'batch progress');
  await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('.activity')].some(el => el.textContent.includes('AI Denoise completed for 2 of 2 photos'))),
  'successful batch outcome', 240000);
  for (const stem of ['denoise-first', 'denoise-second']) {
    assert((await t.fixtureFiles()).includes(`${stem}_raw-denoise.dng`), `${stem} DNG written`);
    await until(() => t.driver.observe(selector => !!document.querySelector(selector),
      tile(`${stem}_raw-denoise.dng`)), `${stem} DNG in refreshed Library`);
  }
}
