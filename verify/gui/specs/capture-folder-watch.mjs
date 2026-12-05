// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { appendFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { click } from '../support/controls.mjs';
import { Blocked, textButton } from '../support/scenario.mjs';
import { pause, until } from '../support/webdriver.mjs';

const start = '.om-capture button[data-capture-watch][aria-label="Watch for OM Capture RAWs"]';
const stop = '.om-capture button[data-capture-watch][aria-label="Stop capture watch"]';
const rail = '.rail button[aria-label="Tethering"]';
const preference = '[data-pref-label="Experimental tethering"] .switch';
const tile = name => `.filmstrip .thumb[data-imgid][title="${name}"]`;
const count = (t, selector) => t.driver.observe(s => document.querySelectorAll(s).length, selector);

async function staysAbsent(t, selector) {
  for (let i = 0; i < 7; i++) {
    assert.equal(await count(t, selector), 0);
    await pause(350);
  }
}

export async function captureFolderWatch(t) {
  if (!/\.orf$/i.test(t.fixture.file)) throw new Blocked('An OM Capture ORF is required');
  const original = await readFile(join(t.fixtureDir, t.fixture.file));
  const arrival = 'tether-arrival.ORF';
  const path = join(t.fixtureDir, arrival);
  const current = `${tile(t.fixture.file)}.active`;
  await until(() => count(t, current), 'the existing photo open in the editor');
  assert.equal(await count(t, rail), 0, 'The experimental tool is hidden by default');
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, ".prefs-tabs", "Tethering");
  await click(t, preference);
  await click(t, '.prefs-foot button');
  assert.equal(await count(t, rail), 1, 'Enabling tethering shows exactly one rail button');
  await click(t, rail);
  await click(t, start);
  await until(() => t.driver.observe(s => document.querySelector(s)?.textContent === 'Stop capture watch', stop),
    'capture baseline complete');

  const preview = process.env.IMMAGE_GUI_NATIVE_PREVIEW === '1';
  const capture = process.env.IMMAGE_GUI_NATIVE_CAPTURE === '1';
  if (preview || capture) {
    const fields = [process.env.IMMAGE_CAMERA_ADDRESS, process.env.IMMAGE_CAMERA_NAME,
      process.env.IMMAGE_CAMERA_GUID];
    if (!fields.every(Boolean)) throw new Blocked('Paired camera details are required');
    await click(t, '.om-capture [data-om-preferences]');
    const labels = ["Camera IPv4 address", "Paired computer name", "Paired PTP/IP GUID (32 hex digits)"];
    for (const [index, value] of fields.entries()) {
      const field = `.prefs input[aria-label="${labels[index]}"]:not(:disabled)`;
      await until(() => count(t, field), 'the pairing field is available');
      await t.driver.enterPrivateText(field, value);
    }
    await click(t, '[data-om-use-session]:not(:disabled)');
    await click(t, '.prefs-foot button');
    if (preview) {
      await click(t, '.om-preview-start:not(:disabled)');
      const source = () => t.driver.observe(() => {
        const frame = document.querySelector('.viewer .om-preview');
        return frame?.naturalWidth === 1024 && frame?.naturalHeight === 768 ? frame.src : null;
      });
      const first = await until(source, 'a decoded camera frame');
      await until(async () => {
        const next = await source();
        return next && next !== first;
      }, 'the camera frame updates');
      await click(t, '.om-preview-stop:not(:disabled)');
      await until(() => t.driver.observe(() =>
        document.querySelector('.om-preview-start:not(:disabled)')?.textContent.trim() === 'Start live view'),
      'camera settings restored and live view ready to restart', 25000);
      assert.equal(await count(t, '.om-preview'), 0);
      assert.equal(await count(t, current), 1);
      assert.equal((await readdir(t.fixtureDir)).filter(name => /^Capture-.*\.ORF$/i.test(name)).length, 0);
      if (!capture) {
        await click(t, stop);
        await until(() => count(t, start), 'capture watch stopped');
        return;
      }
    }
    await click(t, '.om-take-photo:not(:disabled)');
    const filename = await until(async () => {
      const files = (await readdir(t.fixtureDir)).filter(name => /^Capture-[a-f0-9-]+\.ORF$/.test(name));
      assert.ok(files.length <= 1, 'Exactly one shutter request should publish at most one ORF');
      return files[0];
    }, 'the native camera RAW saved to the isolated folder', 95000);
    await until(() => count(t, tile(filename)), 'the native camera RAW in the filmstrip');
    assert.equal(await count(t, tile(filename)), 1);
    const review = '.viewer .om-capture-review';
    await until(() => t.driver.observe(({ selector, name }) => {
      const canvas = document.querySelector(selector)?.querySelector('canvas');
      return canvas?.getAttribute('aria-label') === name && !canvas.hidden;
    }, { selector: review, name: filename }), 'the new capture rendered in the main viewer');
    assert.equal(await count(t, current), 1);
    await click(t, `${review} button:last-child`);
    await until(async () => (await count(t, review)) === 0, 'the capture review closed');
    assert.equal(await count(t, current), 1);
    await click(t, stop);
    await until(() => count(t, start), 'capture watch stopped');
    return;
  }

  if (process.env.IMMAGE_GUI_WIFI_CAPTURE === '1') {
    const wifiArrival = 'wifi-arrival.ORF';
    await writeFile(join(t.fixtureDir, '.wifi-watch-ready'), '', { flag: 'wx' });
    await until(() => count(t, tile(wifiArrival)), 'the Wi-Fi RAW in the filmstrip', 90000);
    assert.equal(await count(t, tile(wifiArrival)), 1);
    assert.equal(await count(t, current), 1);
    await click(t, stop);
    await until(() => count(t, start), 'capture watch stopped');
    return;
  }

  await writeFile(path, original.subarray(0, Math.floor(original.length / 2)));
  await staysAbsent(t, tile(arrival));
  await appendFile(path, original.subarray(Math.floor(original.length / 2)));
  await until(() => count(t, tile(arrival)), 'the completed RAW in the filmstrip');
  assert.equal(await count(t, tile(arrival)), 1);
  assert.equal(await count(t, current), 1);
  assert.deepEqual(await readFile(path), original);

  await click(t, stop);
  await until(() => count(t, start), 'capture watch stopped');
  const afterStop = 'tether-after-stop.ORF';
  await writeFile(join(t.fixtureDir, afterStop), original);
  await staysAbsent(t, tile(afterStop));
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, ".prefs-tabs", "Tethering");
  await click(t, preference);
  await click(t, '.prefs-foot button');
  assert.equal(await count(t, rail), 0, 'Disabling tethering hides the rail icon');
  assert.equal(await count(t, '.om-capture'), 0, 'Disabling tethering closes its panel');
}
