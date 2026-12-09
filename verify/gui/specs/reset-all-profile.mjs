// SPDX-License-Identifier: GPL-3.0-or-later
// Reset all also resets the photo's Profile (0.50.0): the Profile chosen on a RAW goes back to
// the default and the picture to the one it started with, and Undo brings the choice back.
import assert from 'node:assert/strict';
import { inspect, undoRedo } from '../support/controls.mjs';
import { Blocked, choose, panel, expandSections, resetAll } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const menu = '[data-control-id="profile"] select';
const value = t => t.driver.observe(inspect, menu).then(c => c.value);

export async function resetAllProfile(t) {
  if (!t.fixture.raw) throw new Blocked('the Profile menu needs a RAW fixture');
  const root = await panel(t, 'basic');
  await expandSections(t, root);
  const initial = await settledPhoto(t);
  const control = await t.driver.observe(inspect, menu);
  const original = control.value;
  const other = control.options.find(o => !o.disabled && Number(o.value) >= 0 && o.value !== original);
  if (!other) throw new Blocked('the Profile menu offers only one choice');
  await choose(t, menu, other.value);
  const changed = await settledPhoto(t, p => p.hash !== initial.hash);
  await t.evidence('profile-changed');
  await resetAll(t);
  try {
    await until(async () => (await value(t)) === original, 'Reset all restores the default Profile', 10000);
  } catch (e) {
    const after = await t.driver.observe(inspect, menu);
    const label = v => after.options.find(o => o.value === v)?.label;
    t.measure({ name: 'reset-all-profile-values', original, originalLabel: label(original), chosen: other.value,
                chosenLabel: label(other.value), after: after.value, afterLabel: label(after.value) });
    throw e;
  }
  assert.equal((await settledPhoto(t, p => p.hash === initial.hash)).hash, initial.hash, 'the picture is the original again');
  await t.evidence('profile-reset');
  await undoRedo(t, 'undo');
  await until(async () => (await value(t)) === other.value, 'Undo Reset all brings back the chosen Profile', 10000);
  assert.equal((await settledPhoto(t, p => p.hash === changed.hash)).hash, changed.hash);
  t.measure({ name: 'reset-all-profile', original, chosen: other.value });
}
