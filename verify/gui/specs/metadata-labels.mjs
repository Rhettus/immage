// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import fr from '../../../app/src/locales/fr.json' with { type: 'json' };

export async function metadataLabels(t) {
  const grid = '.metadata .meta-grid';
  const label = fr['dialogs.metadata.exif.focalLength35mm'];
  assert.equal(await t.driver.observe(() => document.documentElement.lang), 'fr');
  if (!(await t.driver.observe(sel => !!document.querySelector(sel), grid))) {
    await click(t, '.metadata .panel-title');
  }
  await until(() => t.driver.observe((sel, text) =>
    [...document.querySelectorAll(sel)].some(k => k.textContent === text), grid + ' .k', label),
  'French 35 mm equivalent focal length');
  await reveal(t, grid + ' .k', label);
  const geometry = await t.driver.observe((sel, text) => {
    const key = [...document.querySelectorAll(sel)].find(k => k.textContent === text);
    const value = key.nextElementSibling;
    const range = document.createRange();
    range.selectNodeContents(key);
    return {
      labelWidth: key.getBoundingClientRect().width,
      labelLines: range.getClientRects().length,
      valueWidth: value.getBoundingClientRect().width,
      value: value.textContent,
    };
  }, grid + ' .k', label);
  t.measure({ name: 'French EXIF columns', ...geometry });
  await t.evidence('french-exif-labels');
  assert.match(geometry.value, /^50 mm$/);
  assert(geometry.labelLines > 1, 'long label wraps');
  assert(geometry.valueWidth >= geometry.labelWidth - 0.5, 'values retain at least half the column space');
}
