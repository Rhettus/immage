// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { appendFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { click, reveal } from '../support/controls.mjs';
import { dragAt } from '../support/cards.mjs';
import { Blocked, choose, openStep, textButton } from '../support/scenario.mjs';
import { pause, until } from '../support/webdriver.mjs';

const start = '.om-capture button[data-capture-watch][aria-label="Watch for RAW captures"]';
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
  const exposure = process.env.IMMAGE_GUI_NATIVE_EXPOSURE === '1';
  if (preview || capture || exposure) {
    const fields = [process.env.IMMAGE_CAMERA_ADDRESS, process.env.IMMAGE_CAMERA_NAME,
      process.env.IMMAGE_CAMERA_GUID];
    if (!fields.every(Boolean)) throw new Blocked('Paired camera details are required');
    await click(t, 'button[data-tour="prefs"]');
    await textButton(t, ".prefs-tabs", "Tethering");
    const labels = ["Camera IPv4 address", "Paired computer name", "Paired PTP/IP GUID (32 hex digits)"];
    for (const [index, value] of fields.entries()) {
      const field = `.prefs input[aria-label="${labels[index]}"]:not(:disabled)`;
      await until(() => count(t, field), 'the pairing field is available');
      await t.driver.enterPrivateText(field, value);
    }
    await click(t, '[data-om-use-session]:not(:disabled)');
    await click(t, '.prefs-foot button');
    if (exposure) {
      await until(() => count(t, '.om-exposure-values select'),
        'exposure values load automatically', 25000);
      const settings = await t.driver.observe(() => {
        const panel = document.querySelector('.om-exposure');
        return {
          labels: Array.from(panel.querySelectorAll('label'), label => label.querySelector('span').textContent),
          mode: panel.querySelector('.om-exposure-mode')?.textContent ?? null,
          choices: Array.from(panel.querySelectorAll('select'), select => select.options.length),
          error: panel.querySelector('[role="status"]')?.textContent ?? null,
          rows: Array.from(panel.querySelectorAll('.om-exposure-row'), row => {
            const { x, y } = row.getBoundingClientRect();
            return { x, y };
          }),
        };
      });
      t.measure({ name: 'camera-exposure', ...settings });
      assert.equal(settings.error, null);
      assert.deepEqual(settings.labels, ['Shutter speed', 'Aperture', 'ISO', 'White balance', 'High Res Shot']);
      assert.ok(settings.mode, 'The camera reported an exposure mode');
      assert.equal(new Set(settings.rows.map(row => row.y)).size, settings.labels.length,
        'Camera settings have distinct rows');
      assert.equal(new Set(settings.rows.map(row => row.x)).size, 1, 'Exposure rows share a leading edge');
      await t.evidence('exposure-controls', '.om-exposure');
      if (process.env.IMMAGE_GUI_NATIVE_EXPOSURE_WRITE === '1') {
        const readExposure = async selector => {
          await until(() => count(t, '.om-exposure-read:not(:disabled)'), 'the exposure command finished', 25000);
          await click(t, '.om-exposure-read:not(:disabled)');
          await until(() => count(t, '.om-exposure-read:not(:disabled)'), 'the camera was reread', 25000);
          assert.equal(await count(t, '.om-exposure [role="status"]'), 0);
          return t.driver.observe(s => document.querySelector(s)?.value, selector);
        };
        for (let index = 0; index < 3; index++) {
          const selector = `.om-exposure-row:nth-child(${index + 1}) select`;
          const options = await t.driver.observe(selector => {
            const select = document.querySelector(selector);
            return { current: select.value, allowed: Array.from(select.options)
              .filter(option => !option.disabled).map(option => option.value) };
          }, selector);
          const { current, allowed } = options;
          assert.ok(allowed.includes(current), 'The original value can be restored');
          const alternative = allowed.filter(value => value !== current)
            .reduce((closest, value) => Math.abs(value - current) < Math.abs(closest - current)
              ? value : closest, Infinity);
          assert.ok(Number.isFinite(Number(alternative)), 'The camera reports an alternative value');
          try {
            await choose(t, selector, alternative);
            assert.equal(await readExposure(selector), String(alternative), 'The camera kept the new value');
          } finally {
            if (await readExposure(selector) !== current) await choose(t, selector, current);
            assert.equal(await readExposure(selector), current, 'The camera restored the original value');
          }
          t.measure({ name: 'camera-exposure-write', property: settings.labels[index], original: current, changed: alternative });
        }
      }
    }
    const source = () => t.driver.observe(() => {
      const frame = document.querySelector('.viewer .om-preview');
      return frame?.naturalWidth === 1024 && frame?.naturalHeight === 768 ? frame.src : null;
    });
    const stopPreview = async () => {
      await click(t, '.om-preview-stop:not(:disabled)');
      await until(() => t.driver.observe(() =>
        document.querySelector('.om-preview-start:not(:disabled)')?.textContent.trim() === 'Start live view'),
      'camera settings restored and live view ready to restart', 25000);
      assert.equal(await count(t, '.om-preview'), 0);
    };
    if (preview) {
      await click(t, '.om-preview-start:not(:disabled)');
      const first = await until(source, 'a decoded camera frame');
      await until(() => count(t, '.tethering-histogram[data-histogram-ready="true"]'),
        'the live histogram draws the camera preview');
      await t.driver.keys('j');
      await until(() => t.driver.observe(() =>
        document.querySelector('.om-preview-clipping')?.width === 1024),
      'the clipping shortcut paints a full-size live overlay');
      await t.driver.keys('j');
      await until(async () => !(await count(t, '.om-preview-clipping')),
        'the clipping shortcut hides the overlay');
      await textButton(t, '.om-capture', 'Adjust crop guide');
      const crop = '.om-live-view .crop-rect';
      const left = () => t.driver.observe(selector =>
        document.querySelector(selector)?.getBoundingClientRect().left, crop);
      await until(() => count(t, '.om-crop-edit .crop-handle'), 'crop handles appear');
      const originalLeft = await left();
      await dragAt(t, crop, [0.5, 0.5], [0.55, 0.5]);
      assert.ok(await left() > originalLeft, 'dragging moves the framing guide');
      await textButton(t, '.om-capture', 'Done adjusting crop');
      assert.equal(await count(t, '.om-crop-guide .crop-rect'), 1);
      await textButton(t, '.om-capture', 'Clear crop guide');
      assert.equal(await count(t, crop), 0);
      await until(async () => {
        const next = await source();
        return next && next !== first;
      }, 'the camera frame updates');
      if (exposure && process.env.IMMAGE_GUI_NATIVE_EXPOSURE_RESUME === '1') {
        const selector = '.om-exposure-row:first-child select';
        const shutter = () => t.driver.observe(s => document.querySelector(s)?.value, selector);
        const original = await shutter();
        const options = await t.driver.observe(s =>
          Array.from(document.querySelector(s).options, option => option.value), selector);
        const alternative = options[options.indexOf(original) + 1] ?? options[options.indexOf(original) - 1];
        assert.ok(alternative, 'The camera reported an alternate shutter speed');
        const changeWhileLive = async value => {
          const control = await reveal(t, selector);
          assert.equal(control.disabled, false);
          await t.driver.point(control.x, control.y);
          const started = performance.now();
          await t.driver.keys('\uE011', ...Array(options.indexOf(value)).fill('\uE015'), '\uE007');
          await until(() => count(t, '.om-exposure[aria-busy="true"]'), 'automatic exposure transition begins');
          const retained = await source();
          assert.ok(retained, 'The last decoded frame remains visible during the change');
          await until(async () => {
            const frame = await source();
            return frame && frame !== retained && await count(t, '.om-preview-stop:not(:disabled)')
              && await count(t, '.om-exposure-read:not(:disabled)');
          }, 'live view resumes with a fresh frame', 35000);
          assert.equal(await count(t, '.om-exposure [role="status"]'), 0);
          assert.equal(await shutter(), value, 'The camera confirmed the shutter speed');
          t.measure({ name: 'live-view-exposure-transition', value, milliseconds: Math.round(performance.now() - started) });
        };
        try {
          await changeWhileLive(alternative);
        } finally {
          await until(() => count(t, '.om-exposure-read:not(:disabled)'), 'the camera is ready to restore', 35000);
          if (await shutter() !== original) await changeWhileLive(original);
        }
        t.measure({ name: 'camera-exposure-resume', property: 'Shutter speed', original, changed: alternative });
      }
      if (!capture) await stopPreview();
      assert.equal(await count(t, current), 1);
      assert.equal((await readdir(t.fixtureDir)).filter(name => /^Capture-.*\.ORF$/i.test(name)).length, 0);
    }
    if (!capture) {
      await click(t, stop);
      await until(() => count(t, start), 'capture watch stopped');
      return;
    }
    if (process.env.IMMAGE_GUI_NATIVE_NEGATIVE === '1') await click(t, '.tethering-check input');
    assert.equal(await count(t, '.right-foot > .om-take-photo'), 1);
    await click(t, '.om-take-photo:not(:disabled)');
    const retained = preview ? await source() : null;
    if (preview) {
      assert.ok(retained, 'The last camera frame remains visible during capture');
      assert.equal(await count(t, '.om-take-photo:disabled'), 1);
    }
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
    if (process.env.IMMAGE_GUI_NATIVE_NEGATIVE === '1') {
      assert.equal(await count(t, `${review} .primary`), 1, 'Film scanning makes Negative the primary review action');
      assert.equal(await count(t, `${review} [aria-pressed]`), 0, 'Film scanning keeps review visible');
      await textButton(t, review, 'Open in Negative');
      await textButton(t, '.neg-warn', 'Continue');
      await until(() => count(t, `${tile(filename)}.active`), 'the captured RAW active in the editor');
      assert.equal(await count(t, review), 0);
      assert.equal(await count(t, '.om-preview'), 0);
      await openStep(t, '.negative', 'border');
      await textButton(t, '.negative', 'Pick Film Border');
      const picker = await reveal(t, '.zone-object-box');
      await t.driver.point(picker.bounds.x + picker.bounds.width * .02, picker.bounds.y + picker.bounds.height * .02);
      await until(() => t.driver.observe(() =>
        document.querySelector('.negative .step[data-step="border"]')?.textContent.includes('crop to the picture or pick the photo area')),
      'film border sampling completed');
      await t.evidence('captured-negative');
      await click(t, rail);
      await until(() => t.driver.observe(() =>
        document.querySelector('.om-preview-start:not(:disabled)')?.textContent.trim() === 'Start live view'),
      'camera settings restored and live view ready to restart', 25000);
      await click(t, stop);
      await until(() => count(t, start), 'capture watch stopped');
      assert.deepEqual(await readFile(join(t.fixtureDir, t.fixture.file)), original);
      return;
    }
    await click(t, `${review} [data-dismiss-review]`);
    await until(async () => (await count(t, review)) === 0, 'the capture review closed');
    assert.equal(await count(t, current), 1);
    if (preview) {
      const resumed = await until(async () => {
        const frame = await source();
        return frame && frame !== retained && await count(t, '.om-preview-stop:not(:disabled)') && frame;
      }, 'live view resumes after capture', 35000);
      await until(async () => {
        const frame = await source();
        return frame && frame !== resumed;
      }, 'the resumed feed keeps updating');
      await stopPreview();
    }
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
