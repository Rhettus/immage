// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { inspect, reveal } from '../support/controls.mjs';
import { Blocked, expandSections, panel } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const trackPoint = (slider, frac) => ({
  x: Math.round(slider.bounds.x + 8 + (slider.bounds.width - 16) * frac),
  y: Math.round(slider.y),
});

function readMaskCanvas() {
  const canvas = document.querySelector('canvas.detail-mask');
  if (!canvas || !canvas.width || !canvas.height) return null;
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let sum = 0, min = 255, max = 0, nonGray = 0;
  let hash = 2166136261;
  const count = canvas.width * canvas.height;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
    if (r !== g || g !== b || a !== 255) nonGray++;
    sum += r;
    if (r < min) min = r;
    if (r > max) max = r;
    hash = Math.imul(hash ^ r, 16777619);
  }
  return {
    width: canvas.width,
    height: canvas.height,
    mean: sum / count,
    min,
    max,
    nonUniform: max > min,
    grayscale: nonGray === 0,
    hash: hash >>> 0,
  };
}

export async function sharpeningMasking(t) {
  if (!t.fixture.raw) throw new Blocked('sharpening-masking requires an approved RAW fixture');

  const detailPanel = await panel(t, 'detail');
  await expandSections(t, detailPanel);

  const amountId = await t.driver.observe(
    (p) => ['sharp_amount', 'usm_amount'].find((id) =>
      document.querySelector(`${p} [data-control-id="${id}"] input[type="range"]`)),
    detailPanel,
  );
  assert(amountId, 'a sharpening amount control must be mounted');

  const amountSelector = `${detailPanel} [data-control-id="${amountId}"] input[type="range"]`;
  const beforeAmount = await settledPhoto(t);
  const amount = await reveal(t, amountSelector);
  assert(!amount.disabled, `${amountId} must be enabled`);
  const initialAmount = +amount.value;
  if (initialAmount <= 0) {
    const currentFrac = (initialAmount - amount.min) / (amount.max - amount.min);
    await t.driver.drag(trackPoint(amount, currentFrac), trackPoint(amount, 0.5));
    await until(
      async () => +(await t.driver.observe(inspect, amountSelector)).value > 0,
      `${amountId} becomes non-zero`,
    );
    await until(
      async () => (await settledPhoto(t)).hash !== beforeAmount.hash,
      'photo changes after enabling sharpening',
      15000,
    ).catch(() => {});
  }
  const baseline = await settledPhoto(t);
  t.measure({
    name: 'sharpening-enabled',
    amountControl: amountId,
    amountValue: +(await t.driver.observe(inspect, amountSelector)).value,
    photoHash: baseline.hash,
  });

  const maskingSelector = `${detailPanel} [data-control-id="sharp_masking"] input[type="range"]`;
  const masking = await reveal(t, maskingSelector);
  assert(!masking.disabled, 'sharp_masking must be enabled on a RAW fixture');

  const p25 = trackPoint(masking, 0.25);
  const p80 = trackPoint(masking, 0.80);
  const ALT = '\uE00A';
  let lowMask, highMask;

  await t.driver.keyDown(ALT);
  try {
    await t.driver.hold({ x: p25.x - 4, y: p25.y }, p25);
    const lowValue = await until(async () => {
      const v = +(await t.driver.observe(inspect, maskingSelector)).value;
      return v > 5 && v < 45 ? v : false;
    }, 'sharp_masking moves near 25%', 10000);

    lowMask = await until(async () => {
      const m = await t.driver.observe(readMaskCanvas);
      return m && m.nonUniform ? m : false;
    }, 'canvas.detail-mask appears with non-uniform grayscale pixels at ~25%', 15000);
    assert.equal(lowMask.grayscale, true, 'detail-mask pixels are grayscale');
    assert.equal(lowMask.nonUniform, true, 'detail-mask has non-uniform edge pixels at ~25%');
    t.measure({ name: 'mask-low', value: lowValue, ...lowMask });
    await t.evidence('mask-preview-low');

    await t.driver.guard();
    const steps = 8;
    await t.driver.command('POST', '/actions', {
      actions: [{
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: Array.from({ length: steps }, (_, i) => ({
          type: 'pointerMove',
          duration: 60,
          origin: 'viewport',
          x: Math.round(p25.x + (p80.x - p25.x) * (i + 1) / steps),
          y: Math.round(p25.y + (p80.y - p25.y) * (i + 1) / steps),
        })),
      }],
    });

    const highValue = await until(async () => {
      const v = +(await t.driver.observe(inspect, maskingSelector)).value;
      return v > 50 ? v : false;
    }, 'sharp_masking moves near 80%', 10000);

    highMask = await until(async () => {
      const m = await t.driver.observe(readMaskCanvas);
      return m && m.hash !== lowMask.hash && m.mean < lowMask.mean ? m : false;
    }, 'canvas.detail-mask updates with lower mean luminance at ~80%', 15000);
    assert.equal(highMask.grayscale, true, 'detail-mask pixels remain grayscale at ~80%');
    assert(highMask.mean < lowMask.mean, `mean luminance decreased (${lowMask.mean.toFixed(2)} -> ${highMask.mean.toFixed(2)})`);
    t.measure({ name: 'mask-high', value: highValue, ...highMask });
    await t.evidence('mask-preview-high');
  } finally {
    await t.driver.release().catch(() => {});
    await t.driver.keyUp(ALT).catch(() => {});
  }

  await until(
    () => t.driver.observe(() => !document.querySelector('canvas.detail-mask')),
    'canvas.detail-mask unmounts after release',
    10000,
  );
  const releasedValue = +(await t.driver.observe(inspect, maskingSelector)).value;
  assert(releasedValue > 50, `sharp_masking stays updated (> 50) after release: ${releasedValue}`);
  const afterRelease = await settledPhoto(t);
  t.measure({ name: 'after-release', value: releasedValue, photoHash: afterRelease.hash });
  await t.evidence('after-release');
}
