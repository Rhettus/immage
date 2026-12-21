// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Custom Picked Colors in HSL (Issue #103, CustomHslSection.tsx):
// global HSL / Color -> Custom tab picking, Hue/Saturation/Lightness/Uniformity
// and Color range controls, Range overlay eye toggle (yellow mask-tint canvas),
// second color chip add/select/remove, Masks -> HSL -> Custom picking inside a
// mask, the mask's eye hiding its picked colors (Issue #114), the tab's slider
// layout inside the panel (Issue #113), and reset/cleanup back to the baseline photo.
import assert from 'node:assert/strict';
import { click, inspect, openTool, rangeSelector, reveal, assertSegmented } from '../support/controls.mjs';
import { openMaskGroup, panel, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto, settledReset } from './smoke.mjs';

const meanError = (a, b) => { let e = 0; for (let i = 0; i < a.rgba.length; i++) e += Math.abs(a.rgba[i] - b.rgba[i]); return e / a.rgba.length; };

// Issue #113: tab bars wrap cleanly without overflowing or overlapping their buttons
async function assertTabRowLayout(t, containerSelector, label) {
  const bad = await t.driver.observe((sel) => {
    const box = document.querySelector(sel);
    if (!box) return [`missing ${sel}`];
    const r0 = box.getBoundingClientRect();
    const buttons = [...box.querySelectorAll('button')];
    if (!buttons.length) return [`no buttons in ${sel}`];
    const rects = buttons.map((b) => ({
      text: b.textContent.trim(),
      r: b.getBoundingClientRect(),
      overflow: b.scrollWidth - b.clientWidth,
    }));
    const out = [];
    for (const { text, r, overflow } of rects) {
      if (r.left < r0.left - 1 || r.right > r0.right + 1 || r.top < r0.top - 1 || r.bottom > r0.bottom + 1)
        out.push(`${JSON.stringify(text)} outside container (${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(r0.left)}..${Math.round(r0.right)})`);
      if (overflow > 1)
        out.push(`${JSON.stringify(text)} text overflows button by ${Math.round(overflow)}px`);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i].r, b = rects[j].r;
        if (a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1)
          out.push(`${JSON.stringify(rects[i].text)} overlaps ${JSON.stringify(rects[j].text)}`);
      }
    }
    return out;
  }, containerSelector);
  assert.deepEqual(bad, [], `${label} fit without overflow or overlap`);
}

// Issue #113: every Custom tab slider has its label over a full-width track,
// and labels, tracks and values keep inside the padding of the section around them
async function assertCustomLayout(t, scope) {
  await assertTabRowLayout(t, `${scope} .segmented.tabs`, 'HSL tabs');
  const bad = await t.driver.observe((s) => {
    const box = document.querySelector(`${s} .custom-hsl`)?.closest('section');
    if (!box) return ['no section around the Custom tab'];
    const r0 = box.getBoundingClientRect(), cs = getComputedStyle(box);
    const left = r0.left + parseFloat(cs.paddingLeft), right = r0.right - parseFloat(cs.paddingRight);
    const out = [];
    if (left - r0.left < 8 || r0.right - right < 8) out.push(`section padding ${cs.paddingLeft} / ${cs.paddingRight}`);
    for (const el of document.querySelectorAll(`${s} .custom-hsl .slider`)) {
      const id = el.dataset.controlId;
      if (el.classList.contains('compact')) out.push(`${id} is a one-row slider`);
      for (const part of el.querySelectorAll('label, .value, input[type=range]')) {
        const r = part.getBoundingClientRect();
        if (r.left < left - 1 || r.right > right + 1)
          out.push(`${id} ${part.tagName.toLowerCase()} ${Math.round(r.left)}-${Math.round(r.right)} outside ${Math.round(left)}-${Math.round(right)}`);
      }
    }
    return out;
  }, scope);
  assert.deepEqual(bad, [], 'Custom tab sliders are aligned inside the panel');
}

const ADJUST_IDS = [
  'custom_hsl_hue',
  'custom_hsl_saturation',
  'custom_hsl_lightness',
  'custom_hsl_uniformity',
];
const RANGE_IDS = [
  'hsl_range_hue',
  'hsl_range_hue_range',
  'hsl_range_chroma',
  'hsl_range_smooth',
];

const EYE_BTN = 'button[aria-label="Preview color range"]';
const REPICK_BTN = 'button[aria-label="Re-pick color from the photo"]';
const REMOVE_BTN = 'button[aria-label="Remove this color"]';

async function editorView(t) {
  if (await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) {
    await click(t, '.rail .library-toggle');
    await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'the editor view');
  }
  return settledPhoto(t);
}

async function openCustomTab(t, scope) {
  const tabSelector = `${scope} .segmented.tabs button:last-child`;
  const tab = await reveal(t, tabSelector);
  assert(tab.text.startsWith('Custom'), `Expected Custom tab, found ${JSON.stringify(tab.text)}`);
  if (!tab.active) await click(t, tabSelector);
  await until(() => t.driver.observe((s, ts) => {
    const b = document.querySelector(ts);
    return !!b?.classList.contains('active') && !!document.querySelector(`${s} .custom-hsl`);
  }, scope, tabSelector), 'Custom HSL tab active');
}

const chipCount = (scope) => document.querySelectorAll(`${scope} .custom-hsl-chip`).length;
const badgeText = (scope) => document.querySelector(`${scope} .segmented.tabs button:last-child .custom-hsl-badge`)?.textContent.trim() ?? null;

const yellowRangePixels = () => {
  let count = 0, maxAlpha = 0;
  for (const c of document.querySelectorAll('canvas.mask-tint')) {
    if (!c.width || !c.height) continue;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 0 && d[i] > 200 && d[i + 1] > 180 && d[i + 2] < 40) {
        count++;
        if (d[i + 3] > maxAlpha) maxAlpha = d[i + 3];
      }
    }
  }
  return { count, maxAlpha };
};

async function movePointerToPhoto(t) {
  const photo = await t.driver.observe(() => {
    const r = document.querySelector('canvas.layer.sharp')?.getBoundingClientRect();
    return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  assert(photo, 'sharp photo canvas bounds');
  await t.driver.move(photo.x, photo.y);
}

async function pickColorOnPhoto(t, scope, { avoid = null, insideCenter = false } = {}) {
  await click(t, `${scope} .custom-hsl-add`);
  await until(() => t.driver.observe(s => {
    const b = document.querySelector(`${s} .custom-hsl-add`);
    return !!b && b.classList.contains('on') && b.getAttribute('aria-pressed') === 'true';
  }, scope), 'Pick color button armed');

  const target = await until(async () => {
    const box = await t.driver.observe(inspect, '.zone-object-box');
    if (!box || !box.visible || !box.hit) return false;
    return t.driver.observe((avoidPt, centerOnly) => {
      const overlay = document.querySelector('.zone-object-box');
      const sharp = document.querySelector('canvas.layer.sharp');
      if (!overlay || !sharp || !sharp.width || !sharp.height) return null;
      const r = overlay.getBoundingClientRect();
      if (centerOnly) {
        return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
      }
      const copy = document.createElement('canvas');
      copy.width = 48;
      copy.height = 48;
      copy.getContext('2d').drawImage(sharp, 0, 0, 48, 48);
      const data = copy.getContext('2d').getImageData(0, 0, 48, 48).data;
      const candidates = [];
      for (let gy = 7; gy < 41; gy += 3) {
        for (let gx = 7; gx < 41; gx += 3) {
          const i = (gy * 48 + gx) * 4;
          if (data[i + 3] < 250) continue;
          const chroma = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
          candidates.push({
            chroma,
            x: r.left + r.width * (gx + 0.5) / 48,
            y: r.top + r.height * (gy + 0.5) / 48,
          });
        }
      }
      candidates.sort((a, b) => b.chroma - a.chroma);
      if (avoidPt) {
        const minDist = Math.min(r.width, r.height) * 0.2;
        const far = candidates.find(c => Math.hypot(c.x - avoidPt.x, c.y - avoidPt.y) >= minDist);
        if (far) return far;
        return {
          x: avoidPt.x < r.left + r.width / 2 ? r.left + r.width * 0.72 : r.left + r.width * 0.28,
          y: avoidPt.y < r.top + r.height / 2 ? r.top + r.height * 0.72 : r.top + r.height * 0.28,
        };
      }
      return candidates[0] ?? { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
    }, avoid, insideCenter);
  }, 'pick target on photo overlay');

  await t.driver.point(target.x, target.y);
  await until(() => t.driver.observe(s => {
    const b = document.querySelector(`${s} .custom-hsl-add`);
    return !document.querySelector('.zone-object-box') && b?.getAttribute('aria-pressed') === 'false';
  }, scope), 'color picked and pick overlay closed');
  return target;
}

async function assertCustomControlsRendered(t, scope) {
  for (const id of ADJUST_IDS) {
    const c = await reveal(t, `${scope} ${rangeSelector(id)}`);
    assert(c && c.hit, `${id} slider rendered`);
  }
  const eye = await reveal(t, `${scope} ${EYE_BTN}`);
  assert(eye && eye.visible && !eye.disabled, 'Range preview eye button rendered and enabled');
  const repick = await reveal(t, `${scope} ${REPICK_BTN}`);
  assert(repick && repick.visible, 'Re-pick dropper button rendered');
  const colorMode = await reveal(t, `${scope} .segmented.heal-mode button`, 'Color');
  assert(colorMode && colorMode.active, 'Color range mode defaults to Color');
  await reveal(t, `${scope} .segmented.heal-mode button`, 'Custom');
  for (const id of RANGE_IDS) {
    const c = await reveal(t, `${scope} ${rangeSelector(id)}`);
    assert(c && c.hit, `${id} range slider rendered`);
  }
}

async function setNumericValue(t, scope, id, value) {
  const v = await reveal(t, `${scope} [data-control-id=${JSON.stringify(id)}] .value`);
  await t.driver.point(v.x, v.y, 2);
  await until(() => t.driver.observe((s, cid) => !!document.querySelector(`${s} [data-control-id=${JSON.stringify(cid)}] .value-edit`), scope, id), `${id} numeric editor`);
  await t.driver.keys(...String(value), '\uE007');
  await until(async () => {
    const c = await t.driver.observe(inspect, `${scope} ${rangeSelector(id)}`);
    return c && Math.abs(+c.value - value) < 0.5;
  }, `${id} = ${value}`);
}

async function readValues(t, scope, ids) {
  return t.driver.observe((s, list) => Object.fromEntries(list.map(id => [
    id,
    +(document.querySelector(`${s} [data-control-id=${JSON.stringify(id)}] input[type=range]`)?.value ?? NaN),
  ])), scope, ids);
}

export async function hslCustom(t) {
  const baseline = await editorView(t);

  // 1. Open HSL / Color panel and switch to Custom tab
  await openTool(t, 'adjust');
  const hsl = await panel(t, 'hsl');
  await openCustomTab(t, hsl);
  while (await t.driver.observe(chipCount, hsl) > 0) {
    const before = await t.driver.observe(chipCount, hsl);
    await click(t, `${hsl} .custom-hsl-chip ${REMOVE_BTN}`);
    await until(async () => await t.driver.observe(chipCount, hsl) === before - 1, 'cleared leftover chip');
  }
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .custom-hsl-empty`), hsl), 'empty Custom HSL note');

  // 2. Pick a color on the photo (+ Pick color), verify chip and all controls render
  const firstPick = await pickColorOnPhoto(t, hsl);
  await until(async () => await t.driver.observe(chipCount, hsl) === 1, 'first picked color chip appears');
  assert.equal(await t.driver.observe(badgeText, hsl), '1', 'Custom tab badge shows 1');
  assert(await t.driver.observe(s => document.querySelector(`${s} .custom-hsl-chip:nth-child(1) .custom-hsl-chip-pick`)?.getAttribute('aria-pressed') === 'true', hsl), 'first chip selected');
  assert(await t.driver.observe(s => document.querySelector(`${s} .custom-hsl-reset`)?.disabled === true, hsl), 'Reset disabled before adjusting sliders');
  await assertCustomControlsRendered(t, hsl);
  await assertCustomLayout(t, hsl);
  await t.evidence('hsl-custom-picked');

  // Issue #113: Color range -> Custom (ParametricEditor) channel tabs fit without overlapping
  await textButton(t, `${hsl} .segmented.heal-mode`, 'Custom');
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .pm-tabs`), hsl), 'Parametric channel tabs rendered');
  await assertSegmented(t, `${hsl} .pm-tabs`, 'tablist');
  await assertTabRowLayout(t, `${hsl} .pm-tabs`, 'Parametric channel tabs');
  await reveal(t, `${hsl} .segmented.tabs button:first-child`);
  await t.evidence('hsl-custom-parametric');
  await textButton(t, `${hsl} .segmented.heal-mode`, 'Color');
  await until(() => t.driver.observe(s => !document.querySelector(`${s} .pm-tabs`), hsl), 'Color range sliders restored');

  // 3. Adjust Hue, Saturation, Lightness, Uniformity and toggle Range overlay eye
  const targets = {
    custom_hsl_hue: 25,
    custom_hsl_saturation: -30,
    custom_hsl_lightness: 15,
    custom_hsl_uniformity: 40,
  };
  for (const [id, value] of Object.entries(targets)) {
    await setNumericValue(t, hsl, id, value);
  }
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .custom-hsl-chip:nth-child(1) .custom-hsl-mod`), hsl), 'modified dot shown on chip');
  assert(await t.driver.observe(s => document.querySelector(`${s} .custom-hsl-reset`)?.disabled === false, hsl), 'Reset enabled after adjusting sliders');
  const adjusted = await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.evidence('hsl-custom-adjusted');

  // Toggle Range overlay eye button on and verify yellow range canvas pixels
  await movePointerToPhoto(t);
  await until(async () => (await t.driver.observe(yellowRangePixels)).count === 0, 'range overlay initially hidden');
  await click(t, `${hsl} ${EYE_BTN}`);
  await until(() => t.driver.observe((s, sel) => document.querySelector(`${s} ${sel}`)?.getAttribute('aria-pressed') === 'true', hsl, EYE_BTN), 'range eye toggled on');
  await movePointerToPhoto(t);
  const overlay = await until(async () => {
    const px = await t.driver.observe(yellowRangePixels);
    return px.count > 0 && px.maxAlpha > 0 ? px : false;
  }, 'yellow range canvas renders non-transparent pixels', 15000);
  await t.evidence('hsl-custom-range-overlay');

  await click(t, `${hsl} ${EYE_BTN}`);
  await until(() => t.driver.observe((s, sel) => document.querySelector(`${s} ${sel}`)?.getAttribute('aria-pressed') === 'false', hsl, EYE_BTN), 'range eye toggled off');
  await movePointerToPhoto(t);
  await until(async () => (await t.driver.observe(yellowRangePixels)).count === 0, 'yellow range canvas cleared after toggle off');

  // 4. Add a second picked color and remove it
  await pickColorOnPhoto(t, hsl, { avoid: firstPick });
  await until(async () => await t.driver.observe(chipCount, hsl) === 2, 'second picked color chip appears');
  assert.equal(await t.driver.observe(badgeText, hsl), '2', 'Custom tab badge shows 2');
  assert(await t.driver.observe(s => document.querySelector(`${s} .custom-hsl-chip:nth-child(2) .custom-hsl-chip-pick`)?.getAttribute('aria-pressed') === 'true', hsl), 'second chip active');
  assert.deepEqual(await readValues(t, hsl, ADJUST_IDS), {
    custom_hsl_hue: 0,
    custom_hsl_saturation: 0,
    custom_hsl_lightness: 0,
    custom_hsl_uniformity: 0,
  }, 'second chip starts at neutral');

  await click(t, `${hsl} .custom-hsl-chip:nth-child(1) .custom-hsl-chip-pick`);
  await until(() => t.driver.observe(s => document.querySelector(`${s} .custom-hsl-chip:nth-child(1) .custom-hsl-chip-pick`)?.getAttribute('aria-pressed') === 'true', hsl), 'reselected first chip');
  assert.deepEqual(await readValues(t, hsl, ADJUST_IDS), targets, 'first chip keeps its adjusted values');

  await click(t, `${hsl} .custom-hsl-chip:nth-child(2) ${REMOVE_BTN}`);
  await until(async () => await t.driver.observe(chipCount, hsl) === 1, 'second chip removed');
  assert.equal(await t.driver.observe(badgeText, hsl), '1', 'Custom tab badge returns to 1');
  assert.deepEqual(await readValues(t, hsl, ADJUST_IDS), targets, 'remaining chip preserves values');
  await t.evidence('hsl-custom-second-removed');

  // 5. Create a mask, open Masks -> HSL -> Custom, pick a color inside the mask, and verify cleanup/reset
  await openTool(t, 'masks');
  await click(t, '.create-mask');
  await textButton(t, '.shape-menu-list', 'Radial Gradient');
  const svg = await reveal(t, 'svg.mask-svg');
  await t.driver.drag(
    { x: svg.x, y: svg.y },
    { x: svg.x + svg.bounds.width * 0.22, y: svg.y + svg.bounds.height * 0.22 },
  );
  await until(() => t.driver.observe(() => !!document.querySelector('.mask-list > li.on')
    && !!document.querySelector('[data-mask-group="HSL"]')), 'mask created and HSL group mounted');

  await openMaskGroup(t, 'HSL');
  await until(() => t.driver.observe(() => !document.getAnimations().some(a =>
    a.playState === 'running' && a.effect?.target?.closest?.('.collapse'))), 'mask HSL group settled');

  const maskHsl = '[data-mask-group="HSL"] + .collapse';
  await openCustomTab(t, maskHsl);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .custom-hsl-empty`), maskHsl), 'mask Custom HSL initially empty');

  await pickColorOnPhoto(t, maskHsl, { insideCenter: true });
  await until(async () => await t.driver.observe(chipCount, maskHsl) === 1, 'mask Custom HSL chip appears');
  assert.equal(await t.driver.observe(badgeText, maskHsl), '1', 'mask Custom tab badge shows 1');
  await assertCustomControlsRendered(t, maskHsl);
  await assertCustomLayout(t, maskHsl);

  await setNumericValue(t, maskHsl, 'custom_hsl_saturation', 35);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .custom-hsl-chip:nth-child(1) .custom-hsl-mod`), maskHsl), 'mask chip modified dot');
  const masked = await settledPhoto(t, p => p.hash !== adjusted.hash);
  await t.evidence('hsl-custom-mask');

  // Issue #114: the mask's eye hides its picked colors and brings them back
  await click(t, '.mask-list > li.on .eye');
  const hidden = await settledPhoto(t, p => p.hash !== masked.hash);
  const hiddenError = meanError(hidden, adjusted);
  assert(hiddenError < 1, `hidden mask: photo mean pixel error ${hiddenError} from the photo without the mask`);
  await t.evidence('hsl-custom-mask-hidden');
  await click(t, '.mask-list > li.on .eye');
  const shown = await settledPhoto(t, p => p.hash !== hidden.hash);
  const shownError = meanError(shown, masked);
  assert(shownError < 1, `shown mask: photo mean pixel error ${shownError} from the masked photo`);
  assert.equal((await readValues(t, maskHsl, ['custom_hsl_saturation'])).custom_hsl_saturation, 35, 'mask chip keeps its value');

  // Cleanup / reset: mask chip reset & remove, mask delete, global chip reset & remove
  await click(t, `${maskHsl} .custom-hsl-reset`);
  await until(async () => (await readValues(t, maskHsl, ['custom_hsl_saturation'])).custom_hsl_saturation === 0, 'mask chip reset to 0');
  assert(await t.driver.observe(s => document.querySelector(`${s} .custom-hsl-reset`)?.disabled === true, maskHsl), 'mask Reset disabled after reset');
  await click(t, `${maskHsl} .custom-hsl-chip ${REMOVE_BTN}`);
  await until(async () => await t.driver.observe(chipCount, maskHsl) === 0, 'mask chip removed');
  assert.equal(await t.driver.observe(badgeText, maskHsl), null, 'mask Custom tab badge cleared');

  await click(t, '.mask-list > li.on .mask-del');
  await until(() => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length === 0), 'mask deleted');

  await openTool(t, 'adjust');
  await panel(t, 'hsl');
  await openCustomTab(t, hsl);
  await click(t, `${hsl} .custom-hsl-reset`);
  await until(async () => {
    const vals = await readValues(t, hsl, ADJUST_IDS);
    return ADJUST_IDS.every(id => vals[id] === 0);
  }, 'global chip sliders reset to 0');
  assert(await t.driver.observe(s => document.querySelector(`${s} .custom-hsl-reset`)?.disabled === true, hsl), 'global Reset disabled after reset');
  await click(t, `${hsl} .custom-hsl-chip ${REMOVE_BTN}`);
  await until(async () => await t.driver.observe(chipCount, hsl) === 0, 'global chip removed');
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .custom-hsl-empty`), hsl), 'global Custom HSL empty restored');
  assert.equal(await t.driver.observe(badgeText, hsl), null, 'global Custom tab badge cleared');

  const reset = await settledReset(t, baseline, adjusted, 'hsl-custom-reset');
  t.measure({
    name: 'hsl-custom',
    baseline: baseline.hash,
    adjusted: adjusted.hash,
    reset: reset.hash,
    masked: masked.hash,
    maskHidden: hidden.hash,
    maskHiddenError: hiddenError,
    maskShownError: shownError,
    overlayPixels: overlay.count,
    overlayMaxAlpha: overlay.maxAlpha,
  });
}
