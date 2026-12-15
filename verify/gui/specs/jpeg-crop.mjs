// SPDX-License-Identifier: GPL-3.0-or-later
// A raw shot RAW+JPEG at an in-camera aspect (XPAN, 16:9, 1:1) opens with its
// JPEG's crop (jpegCrop in profileDefault.ts): the rendered photo has the
// JPEG's aspect, History has a "camera JPEG crop" step, Crop & Geometry starts
// at that frame, and Reset there gives the whole sensor back. run.mjs copies
// the configured raw's same-name JPEG beside it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { click } from '../support/controls.mjs';
import { Blocked, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const cropRect = () => {
  const e = document.querySelector('.crop-rect'); if (!e) return null;
  const r = e.getBoundingClientRect();
  return { width: r.width, height: r.height, aspect: document.querySelector('.crop-aspect select')?.value };
};

// a JPEG's pixel size from its SOF marker, as stored (before orientation)
function jpegSize(bytes) {
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const m = bytes[i + 1], len = bytes.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m))
      return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) };
    i += 2 + len;
  }
  return null;
}

async function historyText(t) {
  if (!await t.driver.observe(() => !!document.querySelector('.history-list'))) await click(t, '.panel.history > .panel-title');
  await until(() => t.driver.observe(() => !!document.querySelector('.history-list')), 'history list');
  return t.driver.observe(() => [...document.querySelectorAll('.history-list li')].map(li => li.textContent.trim()));
}

export async function jpegCrop(t) {
  const jpeg = (await t.fixtureFiles()).find(n => /\.jpe?g$/i.test(n));
  if (!t.fixture.raw || !jpeg) throw new Blocked('needs a raw fixture with its camera JPEG beside it');
  const size = jpegSize(await readFile(`${t.fixtureDir}/${jpeg}`));
  assert(size, 'JPEG size read');
  const want = size.width / size.height;
  const photo = await settledPhoto(t);
  const got = photo.width / photo.height;
  t.measure({ name: 'opened', jpeg: size, want, photo: { width: photo.width, height: photo.height }, got });
  await t.evidence('opened-cropped');
  assert(Math.abs(got / want - 1) < 0.02, `the raw opens at the JPEG's aspect (${got.toFixed(3)} vs ${want.toFixed(3)})`);

  const history = await historyText(t);
  t.measure({ name: 'history', history });
  assert(history.some(h => /camera JPEG crop/i.test(h)), `History has the camera JPEG crop step (${history.join(' | ')})`);
  await t.evidence('history');

  // the crop tool starts at the same frame, whole photo shown behind it
  await click(t, 'button[data-tour="crop"]');
  const rect = await until(() => t.driver.observe(cropRect), 'crop overlay');
  t.measure({ name: 'crop-tool', ...rect, ratio: rect.width / rect.height });
  await t.evidence('crop-tool');
  assert(Math.abs(rect.width / rect.height / want - 1) < 0.03, 'Crop starts at the JPEG frame');

  // Reset (applied at once) gives the whole sensor back
  await textButton(t, '.crop-buttons', 'Reset');
  const whole = await until(async () => { const r = await t.driver.observe(cropRect); return r && r.height > rect.height * 1.5 && r; }, 'Reset shows the whole sensor');
  t.measure({ name: 'reset', ...whole, ratio: whole.width / whole.height });
  await t.evidence('crop-reset');
  await textButton(t, '.crop-buttons', 'Done');
  const full = await settledPhoto(t, p => p.height > photo.height * 1.5);
  t.measure({ name: 'after-reset', width: full.width, height: full.height, ratio: full.width / full.height });
  assert(full.width / full.height < want * 0.7, 'the photo is uncropped after Reset');
  await t.evidence('after-reset');
}
