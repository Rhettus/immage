// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';

const field = label => `.prefs input[aria-label=${JSON.stringify(label)}]`;
const enable = field('Enable Immage Accelerator');
const thumbnails = field('Sync thumbnails for offline browsing');
const connection = '.prefs [data-pref-label="Connection"]';
const testButton = `${connection} button:first-child`;
const LIBRARY_PROBE = '/api/v1/library?page=1&page_size=1';
const CONTROL = '', BACKSPACE = '';

// real key input into a field the pointer click just focused
async function typeInto(t, label, value) {
  const selector = field(label);
  await click(t, selector);
  await t.driver.guard();
  const found = await t.driver.command('POST', '/element', { using: 'css selector', value: selector });
  await t.driver.command('POST', `/element/${Object.values(found)[0]}/value`, { text: value });
}
// replace what a field holds: select all and delete it, then type
async function replaceInto(t, label, value) {
  await click(t, field(label));
  await t.driver.chord(CONTROL, 'a');
  await t.driver.keys(BACKSPACE);
  await typeInto(t, label, value);
  await until(() => t.driver.observe((s, v) => document.querySelector(s)?.value === v, field(label), value),
    `${label} holds the new text`);
}
const status = t => t.driver.observe(() => document.querySelector('.prefs .prefs-status')?.textContent.trim() ?? '');
const checked = (t, selector) => t.driver.observe(s => document.querySelector(s)?.checked, selector);

export async function morfphotoPrefs(t) {
  // the Test button's probe answers once, then fails; anything else the app
  // asks once the accelerator is on (its catalog sync) is refused
  const requests = [];
  let probes = 0;
  const server = createServer((req, res) => {
    requests.push({ path: req.url, authorized: req.headers.authorization === 'Bearer gui-fixture-key' });
    const ok = req.url === LIBRARY_PROBE && ++probes === 1 && requests.at(-1).authorized;
    res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ page: 1, page_size: 1, total: 0, items: [] }));
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const openPrefs = () => click(t, 'button[data-tour="prefs"]');
    const openAccelerator = async () => {
      const tab = await reveal(t, '.prefs-tabs button', 'Immage Accelerator');
      await t.driver.point(tab.x, tab.y);
      await until(() => t.driver.observe(s => !!document.querySelector(s), enable), 'Immage Accelerator settings loaded');
    };
    const closePrefs = async () => {
      await click(t, '.prefs-foot button');
      await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
    };
    await openPrefs();
    await openAccelerator();
    const initial = await t.driver.observe((e, test, row) => ({
      enabled: document.querySelector(e).checked,
      canTest: !document.querySelector(test).disabled,
      // Test is the Connection row's only button: no Save
      buttons: [...document.querySelectorAll(`${row} button`)].map(b => b.textContent.trim()),
    }), enable, testButton, connection);
    assert.deepEqual(initial, { enabled: false, canTest: false, buttons: ['Test'] });

    // the thumbnail switch saves at once; the URL typed before it saves as
    // the field is left, and both are there after the tab is reopened
    const waitForThumbnails = value => until(() => t.driver.observe((selector, v) => {
      const toggle = document.querySelector(selector);
      return toggle && !toggle.disabled && toggle.checked === v;
    }, thumbnails, value), `thumbnail sync is ${value ? 'on' : 'off'}`);
    const otherTab = '.prefs-tabs button:not(.on)';
    await waitForThumbnails(false);
    await typeInto(t, 'Server URL', 'http://localhost:8793');
    for (const value of [true, false]) {
      await click(t, thumbnails);
      await waitForThumbnails(value);
      await click(t, otherTab);
      await until(() => t.driver.observe(selector => !document.querySelector(selector), thumbnails),
        'Accelerator settings unmounted');
      await openAccelerator();
      await waitForThumbnails(value);
      assert.equal(await t.driver.observe(s => document.querySelector(s)?.value, field('Server URL')),
        'http://localhost:8793');
    }

    // on with the setup incomplete: a hint, and nothing saved
    await click(t, enable);
    await until(() => t.driver.observe(() => [...document.querySelectorAll('.prefs .pref-hint.warn')]
      .some(e => e.textContent.includes('to turn on Immage Accelerator'))), 'the incomplete-setup hint');
    await click(t, otherTab);
    await openAccelerator();
    assert.equal(await checked(t, enable), false, 'an incomplete setup is not saved as on');

    await replaceInto(t, 'Server URL', `http://127.0.0.1:${server.address().port}`);
    await typeInto(t, 'Folder on the server', '/photos');
    await typeInto(t, 'Folder on this computer', t.fixtureDir);
    await typeInto(t, 'API key', 'gui-fixture-key');
    // Tab leaves the key field, which stores the key (in the run's private
    // keychain) before Test, so the save's status cannot replace Test's
    await t.driver.keys('\uE004');
    await until(() => t.driver.observe(() => [...document.querySelectorAll('.prefs .pill.ok')]
      .some(e => e.textContent.trim().toLowerCase() === 'stored')), 'the key stored');
    await click(t, testButton);
    await until(() => t.driver.observe(() => document.querySelector('.prefs [role="status"]')
      ?.textContent.includes('Connected to the Immage Accelerator library.')), 'successful connection');
    await click(t, testButton);
    await until(() => t.driver.observe(() => document.querySelector('.prefs [role="status"]')
      ?.textContent.includes('Could not read the Immage Accelerator library.')), 'failed connection');
    assert.deepEqual(requests, Array.from({ length: 2 }, () => ({ path: LIBRARY_PROBE, authorized: true })));
    await t.evidence('morfphoto-connection-error');

    // on, complete: saved at once, and the Library index card appears
    await click(t, enable);
    const saved = await until(async () => { const s = await status(t); return /settings saved|Could not save/.test(s) && s; },
      'the save result', 20000);
    assert.equal(saved, 'Immage Accelerator settings saved.');
    await until(() => t.driver.observe(() => !!document.querySelector('.prefs [data-pref-label="Rescan library"]')),
      'the Library index card (saved as on)');

    // the user's report: off, then straight to Done, and it stays off
    await click(t, enable);
    await closePrefs();
    await openPrefs();
    await openAccelerator();
    assert.equal(await checked(t, enable), false, 'turned off and closed with Done: still off on reopening');
    assert.equal(await t.driver.observe(() => !!document.querySelector('.prefs [data-pref-label="Rescan library"]')), false,
      'no Library index card once off');
    await t.evidence('morfphoto-off-after-done');
    await closePrefs();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
