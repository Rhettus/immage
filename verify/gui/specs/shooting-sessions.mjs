// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { click } from '../support/controls.mjs';
import { choose, textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { until } from '../support/webdriver.mjs';

const panel = '.om-capture';
const form = `${panel} .shooting-session-form`;
const rail = '.rail button[aria-label="Tethering"]';
const inputs = [1, 2, 3, 4].map(n => `${form} label:nth-of-type(${n}) input`);
const saved = `${panel} select.shooting-saved`;
const sessionActions = `${panel} .tethering-session-actions > summary`;
const key = 'immage.shootingSessions';

export async function shootingSessions(t) {
  const path = join(t.fixtureDir, t.fixture.file);
  const existing = await readFile(path);
  const button = text => textButton(t, panel, text);
  const value = selector => t.driver.observe(s => document.querySelector(s)?.value, selector);
  const readForm = () => t.driver.observe(selectors =>
    selectors.map(selector => document.querySelector(selector)?.value), [...inputs, `${form} select`]);
  const isWatching = () => t.driver.observe(s =>
    document.querySelector(s) !== null, `${panel} .capture-watch-dot.on`);
  const openPanel = async () => {
    await until(() => t.driver.observe(s => !!document.querySelector(s), rail), 'Tethering rail button');
    if (await t.driver.observe(() => !!document.querySelector('.tour'))) {
      await t.driver.keys('\uE00C');
      await until(() => t.driver.observe(() => !document.querySelector('.tour')), 'startup tour dismissed');
    }
    if (!await t.driver.observe(s => !!document.querySelector(s), panel)) await click(t, rail);
    await until(() => t.driver.observe(s => !!document.querySelector(s), panel), 'Tethering panel');
  };

  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', 'Tethering');
  await click(t, '[data-pref-label="Experimental tethering"] .switch');
  await click(t, '.prefs-foot button');
  await openPanel();
  const openCards = () => t.driver.observe(scope => Array.from(
    document.querySelectorAll(`${scope} .panel-title-label[aria-expanded="true"]`),
    node => node.textContent.trim()), panel);
  // focus mode (the default) opens one card at a time: Session's, and a click on
  // Camera opens it alone (App.tsx tetheringCard / tetheringOpen)
  // focus mode can fold Session as another card opens (saving or resuming a
  // session): open it again before using its controls
  const sessionOpen = async () => {
    if (!(await openCards()).includes('Session')) await button('Session');
    await until(async () => (await openCards()).includes('Session'), 'Session card open');
  };
  assert.deepEqual(await openCards(), ['Session']);
  await button('Camera');
  await until(async () => (await openCards()).join() === 'Camera', 'opening Camera focuses it');
  await button('Session');
  await button('New session');
  const set = async (selector, text) => {
    await click(t, selector);
    await t.driver.chord('\uE009', 'a');
    await t.driver.keys('\uE003');
    await t.driver.enterPrivateText(selector, text);
    await until(async () => await value(selector) === text, `shooting field set to ${text}`);
  };
  await set(inputs[0], 'Studio');
  await set(inputs[2], 'Studio-{seq}');
  await set(inputs[3], '7');
  await choose(t, `${form} select`, '10');
  const expected = ['Studio', t.fixtureDir, 'Studio-{seq}', '7', '10'];
  assert.deepEqual(await readForm(), expected);
  await button('Save and resume');
  await until(isWatching, 'capture watch ready after saving the session');
  await sessionOpen();
  await click(t, `${panel} .tethering-check input`);
  await waitSetting(t, key, value => !!value && JSON.parse(value).saved[0]?.filmScanning === true,
    'film scanning is saved on the active session');
  await waitSetting(t, key, value => !!value && JSON.parse(value).saved[0]?.reviewSeconds === 10,
    'shooting session written to the isolated profile');

  await t.restart();
  await openPanel();
  assert.ok(await value(saved), 'the saved active session is selected after restarting');
  await button('Resume session');
  await until(isWatching, 'capture watch ready after resuming the session');
  assert.deepEqual(await readFile(path), existing, 'resuming preserved the existing photo bytes');
  assert.equal(await t.driver.observe(scope =>
    document.querySelector(`${scope} .tethering-check input`).checked, panel), true,
  'Film scanning survived restart');
  await sessionOpen();
  await click(t, `${panel} .tethering-check input`);
  await click(t, sessionActions);
  await button('Edit session');
  assert.deepEqual(await readForm(), expected, 'all shooting settings survived restart');
  await button('Cancel');
  await click(t, sessionActions);
  await button('Use as preset');
  assert.deepEqual(await readForm(), ['', t.fixtureDir, 'Studio-{seq}', '1', '10']);
  await button('Cancel');
  await button('End session');
  await until(async () => !await isWatching(), 'closing the session stopped the watch');
  assert.ok(await value(saved), 'closing keeps the saved session available');
}
