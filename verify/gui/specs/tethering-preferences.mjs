// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { until } from '../support/webdriver.mjs';

const rail = '.rail button[aria-label="Tethering"]';
const toggle = '[data-pref-label="Experimental tethering"] .switch';
const labels = ['Camera IPv4 address', 'Paired computer name', 'Paired PTP/IP GUID (32 hex digits)'];
const fields = labels.map(label => `.prefs input[aria-label="${label}"]:not(:disabled)`);
const pairing = ['192.168.0.254', 'Immage GUI test camera', '00112233445566778899aabbccddeeff'];

export async function tetheringPreferences(t) {
  const open = async () => {
    await until(() => t.driver.observe(() => !!document.querySelector("button[data-tour=prefs]")),
      "the app rail after launch");
    await click(t, 'button[data-tour="prefs"]');
    await textButton(t, '.prefs-tabs', 'Tethering');
    await until(() => t.driver.observe(selector => !!document.querySelector(selector), fields[0]),
      'pairing fields enabled after the keychain read');
  };
  const readFields = () => t.driver.observe(selectors =>
    selectors.map(selector => document.querySelector(selector)?.value ?? null), fields);
  const status = text => until(() => t.driver.observe(expected =>
    [...document.querySelectorAll('.prefs [role="status"]')].some(element => element.textContent.trim() === expected), text), text);
  const button = text => textButton(t, '.prefs', text);

  assert.equal(await t.driver.observe(selector => document.querySelectorAll(selector).length, rail), 0);
  await open();
  assert.deepEqual(await readFields(), ['', '', '']);
  for (const [index, value] of pairing.entries()) await t.driver.enterPrivateText(fields[index], value);
  await button('Save pairing');
  await status('Wi-Fi pairing saved.');
  await click(t, toggle);
  await click(t, '.prefs-foot button');
  await waitSetting(t, 'immage.tethering', value => value === '1', 'the experimental switch persisted');
  const settings = await t.runtimeRead('settings.json');
  assert.ok(pairing.every(value => !settings.includes(value)), 'pairing stays outside app settings');

  await t.restart();
  await until(() => t.driver.observe(selector => document.querySelectorAll(selector).length === 1, rail),
    'exactly one restored Tethering rail button');
  await open();
  assert.deepEqual(await readFields(), pairing, 'restored pairing after a fresh app launch');
  assert.equal(await t.driver.observe(selector => document.querySelector(selector)?.type, fields[2]), 'password');
  await button('Forget pairing');
  await status('Saved pairing cleared.');
  assert.deepEqual(await readFields(), ['', '', '']);
  await click(t, '.prefs-foot button');

  await t.restart();
  await open();
  assert.deepEqual(await readFields(), ['', '', ''], 'forgotten pairing stays cleared after relaunch');
  await click(t, toggle);
  await click(t, '.prefs-foot button');
  assert.equal(await t.driver.observe(selector => document.querySelectorAll(selector).length, rail), 0);
}
