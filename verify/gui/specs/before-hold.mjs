// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, rangeSelector } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

// \ shows the before only while it is held, labelled like the split views'
// Before, and the after returns on release; a quick press does not leave the
// photo stuck in the before
export async function beforeHold(t) {
  const label = () => t.driver.observe(() => {
    const e = document.querySelector('.split-label.left');
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { text: e.textContent.trim(), visible: r.width > 0 && r.height > 0 };
  });
  await panel(t, 'basic');
  const original = await settledPhoto(t);
  const exposure = rangeSelector('exposure');
  await click(t, exposure);
  await t.driver.keys(''); // End: Exposure at its upper limit
  const edited = await settledPhoto(t, photo => photo.hash !== original.hash);
  // the focused slider keeps only arrow keys, so \ reaches the app

  await t.driver.keyDown('\\');
  try {
    const shown = await until(async () => { const l = await label(); return l?.visible && l; }, 'Before label while \\ is held');
    assert.equal(shown.text, 'Before');
    const before = await settledPhoto(t, photo => photo.hash !== edited.hash);
    t.measure({ name: 'before-hold', original: original.hash, edited: edited.hash, held: before.hash });
    await t.evidence('before-held');
    // still the before a moment later: holding does not toggle back
    await new Promise(r => setTimeout(r, 1500));
    assert((await label())?.visible, 'the Before label stays while \\ is held');
  } finally {
    await t.driver.keyUp('\\');
  }
  await until(async () => !(await label()), 'Before label gone after release');
  await settledPhoto(t, photo => photo.hash === edited.hash);
  await t.evidence('after-release');

  // a quick press and release ends on the after, not stuck in the before
  await t.driver.keys('\\');
  await new Promise(r => setTimeout(r, 800));
  assert.equal(await label(), null, 'a quick press of \\ does not leave the Before view on');
  await settledPhoto(t, photo => photo.hash === edited.hash);
}
