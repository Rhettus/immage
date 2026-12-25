// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
//
// A new RAW keeps the exposure compensation set on the camera (0.54.0). A
// profile from an earlier version is told once, on the first photo it changes:
// the notice names the amount, Undo for new photos brightens the open photo
// (the fixture was shot below 0 EV) and turns on the Preferences switch, and
// the notice does not come back. Runs alone: run.mjs leaves this profile's
// notice owed, and marks it answered for every other case.
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { Blocked } from '../support/scenario.mjs';
import { hideInfo } from '../support/privacy.mjs';
import { settledPhoto } from './smoke.mjs';

const notice = '.bias-notice';
const present = (t, s) => t.driver.observe(q => !!document.querySelector(q), s);

export async function cameraBias(t) {
  if (!t.fixture.raw) throw new Blocked('camera-bias needs a RAW shot with negative exposure compensation as the configured fixture (P1030811.RW2)');
  await hideInfo(t.driver);
  await until(() => present(t, notice), 'the camera exposure notice');
  const shown = await t.driver.observe(q => {
    const e = document.querySelector(q), r = e.getBoundingClientRect(), v = document.querySelector('.viewer').getBoundingClientRect();
    return { text: e.textContent, inside: r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom,
      overflow: e.scrollWidth > e.clientWidth };
  }, notice);
  assert.match(shown.text, /[-\u2212]\d(\.\d)? EV/, 'the notice names the amount the photo was shot at');
  assert(shown.inside && !shown.overflow, 'the notice fits over the photo');
  await t.evidence('notice');
  const before = await settledPhoto(t);
  await click(t, `${notice} .btn:not(.primary)`);
  await until(async () => !await present(t, notice), 'the notice closed');
  const after = await settledPhoto(t, p => p.luma > before.luma + 3);
  t.measure({ name: 'camera-bias', luma: [before.luma, after.luma], text: shown.text });
  await t.evidence('undone');
  await until(async () => {
    const saved = JSON.parse(await t.runtimeRead('settings.json') ?? '{}');
    return saved['immage.undoCameraBiasNew'] === '1' && saved['immage.cameraBiasNotice'] === 'done';
  }, 'the choice saved and the notice answered');
}
