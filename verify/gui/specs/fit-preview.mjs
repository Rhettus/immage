// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { decodePNG } from '../support/pixels.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

export const fitPreviewFixtures = ['fit-preview-a', 'fit-preview-b'];
const library = '.rail .library-toggle';
const grid = '.center.library-grid > .strip-slot.grid .filmstrip.grid';
const inLibrary = t => t.driver.observe(selector => !!document.querySelector(selector), grid);

async function visibleFit(t, label, baseline) {
  const frame = await settledPhoto(t, p => !baseline || p.width === baseline.width && p.height === baseline.height);
  const bounds = await t.driver.observe(() => {
    const canvas = document.querySelector('.viewer.zoom-fit canvas.layer.sharp');
    if (!canvas) return null;
    const r = canvas.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight };
  });
  assert(bounds?.width > 0 && bounds.height > 0, 'the final frame is laid out at Fit');

  // A canvas can hold valid pixels while the presented photo is a gray box.
  const screenshot = decodePNG(await t.driver.capture());
  let darkest = 255, lightest = 0;
  for (let row = 2; row <= 8; row++) for (let col = 2; col <= 8; col++) {
    const x = Math.floor((bounds.left + bounds.width * col / 10) * screenshot.width / bounds.vw);
    const y = Math.floor((bounds.top + bounds.height * row / 10) * screenshot.height / bounds.vh);
    assert(x >= 0 && x < screenshot.width && y >= 0 && y < screenshot.height, 'the photo sample lies inside the webview');
    const i = (y * screenshot.width + x) * 4;
    const luma = 0.2126 * screenshot.rgba[i] + 0.7152 * screenshot.rgba[i + 1] + 0.0722 * screenshot.rgba[i + 2];
    darkest = Math.min(darkest, luma);
    lightest = Math.max(lightest, luma);
  }
  const contrast = lightest - darkest;
  t.measure({ name: label, contrast, width: frame.width, height: frame.height, hash: frame.hash });
  await t.evidence(label);
  assert(contrast > 20, `${label}: expected a visible photo before zooming, got luma range ${contrast.toFixed(1)}`);
  return frame;
}

export async function fitPreview(t) {
  const baseline = await visibleFit(t, 'fit-preview-startup');
  const openFromLibrary = async (name) => {
    await click(t, library);
    await until(() => inLibrary(t), 'the full Library grid is open');
    const image = `${grid} .thumb[data-imgid][title^="${name}."] .thumb-image`;
    await until(() => t.driver.observe(selector => !!document.querySelector(selector), image), `${name} in Library`);
    await t.evidence(`library-before-${name}-${++opens}`);
    await click(t, image, 2);
    await until(async () => !await inLibrary(t), 'Adjustments after opening a photo');
  };
  let opens = 0;
  for (const [index, name] of [...fitPreviewFixtures, ...fitPreviewFixtures].entries()) {
    await openFromLibrary(name);
    await visibleFit(t, `open-${index + 1}-${name}`, baseline);
  }
  await openFromLibrary(fitPreviewFixtures.at(-1));
  await visibleFit(t, 'fit-preview-double-click-current', baseline);
  await click(t, library);
  await until(() => inLibrary(t), 'Library before returning to the same photo');
  await click(t, library);
  await until(async () => !await inLibrary(t), 'Adjustments after returning from Library');
  await visibleFit(t, 'fit-preview-return', baseline);
}
