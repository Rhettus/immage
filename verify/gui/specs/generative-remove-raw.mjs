// Calibrated visible RAW multi-object removal diagnostic. The runner requires
// the exact PC160631.ORF bytes; isolated right-hand birds are at 0.894, 0.397
// and 0.824, 0.471. It separates prompt, combined-mask and changed-pixel
// failures instead of accepting an unchanged full-frame render as success.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openTool, reveal } from '../support/controls.mjs';
import { Blocked, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const SECTION = '.heal-generative';
const PREVIEW = 'canvas.lama-remove-preview';
const TARGET = [.894, .397];
const SECOND_TARGET = [.824, .471];
// Measured from the unedited 1600-pixel render: the dark bird body spans
// approximately x 1412..1443, y 465..489. Allow two thousandths for render
// scaling, but do not accept a mask that covers only the click's right edge.
const BIRD_BOUNDS = [.882, .386, .902, .408];
// Centered on the vertical bird's visible outline, not its left tail or the
// neighboring bird to the right. The expanded mask must still cover all edges.
const SECOND_BIRD_BOUNDS = [.810, .457, .837, .485];
// Search areas are deliberately larger than the expected bird bounds, so a
// region bbox cannot pass merely by being clipped to the assertion rectangle.
const FIRST_AREA = [.85, .35, .94, .45];
const SECOND_AREA = [.77, .42, .86, .52];
const TIMEOUT = 300000;
const APPLY_TIMEOUT = 900000;

function outgoingRequests(log) {
  const markers = ['[engine] > ', '[engine] export ', '[engine] import ', '[engine] thumb ', '[engine] meta '];
  return log.split('\n').flatMap(line => {
    const found = markers.map(marker => ({ marker, at: line.indexOf(marker) })).filter(found => found.at >= 0)
      .sort((a, b) => a.at - b.at)[0];
    if (!found) return [];
    try { return [JSON.parse(line.slice(found.at + found.marker.length))]; } catch { return []; }
  });
}
const requestAfter = (log, offset, predicate) => outgoingRequests(log.slice(offset)).find(predicate);

function maskSummary(request, area = null) {
  const gray = Buffer.from(request.mask.gray, 'base64');
  const { width, height } = request.mask;
  assert.equal(gray.length, width * height, 'the engine received a complete mask raster');
  let nonzero = 0, minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!gray[y * width + x]) continue;
    const u = (x + .5) / width, v = (y + .5) / height;
    if (area && (u < area[0] || u > area[2] || v < area[1] || v > area[3])) continue;
    nonzero++;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { nonzero, width, height, maxEdge: request.max_edge,
    bbox: nonzero ? [minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height] : null };
}

function objectSelectionState() {
  const overlay = document.querySelector('[data-generative-object-count]');
  const button = [...document.querySelectorAll('.heal-generative button')]
    .find(button => /^Remove selected objects?/.test(button.textContent.trim()));
  return {
    count: overlay ? Number(overlay.getAttribute('data-generative-object-count')) : 0,
    label: button?.textContent.trim() ?? '',
    disabled: button?.disabled ?? true,
    icon: button?.querySelector('.icon-label-icon')?.getAttribute('data-icon') ?? null,
  };
}

function objectOverlayPixels() {
  const overlay = document.querySelector('[data-generative-object-count]');
  if (!overlay) return null;
  const bounds = overlay.getBoundingClientRect();
  const canvases = [...overlay.querySelectorAll('canvas.mask-tint')].map(canvas => {
    const rect = canvas.getBoundingClientRect();
    let alphaMax = 0;
    if (canvas.width && canvas.height) {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let k = 3; k < data.length; k += 4) alphaMax = Math.max(alphaMax, data[k]);
    }
    return { width: canvas.width, height: canvas.height,
      cssWidth: rect.width, cssHeight: rect.height, alphaMax };
  });
  return { width: bounds.width, height: bounds.height, canvases };
}

function applySummary() {
  return [...document.querySelectorAll('.activity.waiting[role="status"]')].map(node => ({
    text: node.textContent.trim(),
    failed: !!node.querySelector('.failed'),
  })).find(status => status.text.startsWith('Generative remove ')) ?? null;
}

function activeIdentity() {
  const thumb = document.querySelector('.filmstrip .thumb.active[data-imgid]');
  return thumb ? { imgid: Number(thumb.getAttribute('data-imgid')), title: thumb.getAttribute('title') ?? '' } : null;
}

// Compare matching normalized crops around the small bird. A whole-frame
// 64x64 average can miss this object even when the removal is correct.
function birdPixels(target, birdBounds) {
  const preview = document.querySelector('canvas.lama-remove-preview');
  const ordinary = document.querySelector('canvas.layer.sharp');
  if (!preview || !ordinary || !preview.width || !preview.height || !ordinary.width || !ordinary.height
      || ordinary.classList.contains('empty')) return null;
  const sample = canvas => {
    const cx = target[0] * canvas.width, cy = target[1] * canvas.height;
    const sx = Math.max(0, Math.floor(cx - canvas.width * .035));
    const sy = Math.max(0, Math.floor(cy - canvas.height * .035));
    const sw = Math.min(canvas.width - sx, Math.ceil(canvas.width * .07));
    const sh = Math.min(canvas.height - sy, Math.ceil(canvas.height * .07));
    const copy = document.createElement('canvas');
    copy.width = 128; copy.height = 128;
    const context = copy.getContext('2d', { willReadFrequently: true });
    context.drawImage(canvas, sx, sy, sw, sh, 0, 0, 128, 128);
    return { data: context.getImageData(0, 0, 128, 128).data, sx, sy, sw, sh };
  };
  const actual = sample(preview), base = sample(ordinary);
  let changed = 0, meanError = 0, maximum = 0, luma = 0;
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  const colors = new Set();
  const fillSum = [0, 0, 0], surroundSum = [0, 0, 0];
  let surroundCount = 0;
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const i = (y * 128 + x) * 4;
    let delta = 0;
    for (let c = 0; c < 3; c++) delta = Math.max(delta, Math.abs(actual.data[i + c] - base.data[i + c]));
    meanError += delta;
    maximum = Math.max(maximum, delta);
    luma += actual.data[i] * .2126 + actual.data[i + 1] * .7152 + actual.data[i + 2] * .0722;
    colors.add(`${actual.data[i]},${actual.data[i + 1]},${actual.data[i + 2]}`);
    const u = (actual.sx + (x + .5) / 128 * actual.sw) / preview.width;
    const v = (actual.sy + (y + .5) / 128 * actual.sh) / preview.height;
    const inBird = u >= birdBounds[0] - .004 && u <= birdBounds[2] + .004
      && v >= birdBounds[1] - .004 && v <= birdBounds[3] + .004;
    if (!inBird) {
      surroundCount++;
      for (let c = 0; c < 3; c++) surroundSum[c] += actual.data[i + c];
    }
    if (delta <= 8) continue;
    changed++;
    for (let c = 0; c < 3; c++) fillSum[c] += actual.data[i + c];
    minX = Math.min(minX, u); minY = Math.min(minY, v);
    maxX = Math.max(maxX, u); maxY = Math.max(maxY, v);
  }
  return { width: preview.width, height: preview.height,
    ordinaryWidth: ordinary.width, ordinaryHeight: ordinary.height,
    changed, meanError: meanError / (128 * 128), maximum,
    luma: luma / (128 * 128), colors: colors.size,
    fillMean: changed ? fillSum.map(value => value / changed) : null,
    surroundMean: surroundCount ? surroundSum.map(value => value / surroundCount) : null,
    bbox: changed ? [minX, minY, maxX, maxY] : null };
}

// Judge the reopened derivative itself, not the preview overlay. The interior
// must match a narrow local water ring; an untouched dark bird or an
// under-exposed fill fails the same strict per-channel limit as the preview.
function derivativeBirdPixels(target, birdBounds) {
  const canvas = document.querySelector('canvas.layer.sharp');
  if (!canvas || !canvas.width || !canvas.height || canvas.classList.contains('empty')) return null;
  const cx = target[0] * canvas.width, cy = target[1] * canvas.height;
  const sx = Math.max(0, Math.floor(cx - canvas.width * .035));
  const sy = Math.max(0, Math.floor(cy - canvas.height * .035));
  const sw = Math.min(canvas.width - sx, Math.ceil(canvas.width * .07));
  const sh = Math.min(canvas.height - sy, Math.ceil(canvas.height * .07));
  const copy = document.createElement('canvas');
  copy.width = 128; copy.height = 128;
  const context = copy.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, sx, sy, sw, sh, 0, 0, 128, 128);
  const data = context.getImageData(0, 0, 128, 128).data;
  const insideSum = [0, 0, 0], surroundSum = [0, 0, 0];
  let insideCount = 0, surroundCount = 0, luma = 0;
  const colors = new Set();
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const i = (y * 128 + x) * 4;
    const u = (sx + (x + .5) / 128 * sw) / canvas.width;
    const v = (sy + (y + .5) / 128 * sh) / canvas.height;
    const inBird = u >= birdBounds[0] && u <= birdBounds[2]
      && v >= birdBounds[1] && v <= birdBounds[3];
    const inRing = u >= birdBounds[0] - .008 && u <= birdBounds[2] + .008
      && v >= birdBounds[1] - .008 && v <= birdBounds[3] + .008;
    const sum = inBird ? insideSum : (inRing ? surroundSum : null);
    if (sum) {
      if (inBird) insideCount++; else surroundCount++;
      for (let c = 0; c < 3; c++) sum[c] += data[i + c];
    }
    luma += data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722;
    colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  }
  return { width: canvas.width, height: canvas.height, insideCount, surroundCount,
    luma: luma / (128 * 128), colors: colors.size,
    insideMean: insideCount ? insideSum.map(value => value / insideCount) : null,
    surroundMean: surroundCount ? surroundSum.map(value => value / surroundCount) : null };
}

const fixtureHash = async t => createHash('sha256').update(await readFile(join(t.fixtureDir, t.fixture.file))).digest('hex');

export async function generativeRemoveRaw(t) {
  if (!t.fixture.raw || t.fixture.file !== 'PC160631.ORF')
    throw new Blocked('generative-remove-raw requires the calibrated PC160631.ORF configured fixture');
  const sourceBefore = await fixtureHash(t);
  await openTool(t, 'heal');
  await reveal(t, SECTION);
  const baseline = await settledPhoto(t);
  const logOffset = (await t.engineLog()).length;
  const targets = [
    { at: TARGET, bounds: BIRD_BOUNDS, area: FIRST_AREA },
    { at: SECOND_TARGET, bounds: SECOND_BIRD_BOUNDS, area: SECOND_AREA },
  ];
  await textButton(t, SECTION, 'AI object');

  // Each real pointer click only detects and accumulates an outline. Neither
  // click may start LaMa; the explicit combined Remove action comes afterward.
  for (const [index, target] of targets.entries()) {
    const box = await reveal(t, '.zone-object-box');
    await t.driver.point(box.bounds.x + box.bounds.width * target.at[0],
      box.bounds.y + box.bounds.height * target.at[1]);
    const count = index + 1;
    const label = count === 1 ? 'Remove selected object (1)' : `Remove selected objects (${count})`;
    await until(async () => {
      const prompts = outgoingRequests((await t.engineLog()).slice(logOffset))
        .filter(request => request.cmd === 'ai_object');
      const selection = await t.driver.observe(objectSelectionState);
      return prompts.length === count && selection.count === count && selection.label === label
        && !selection.disabled && selection.icon === 'object' ? selection : false;
    }, `${count} detected RAW ${count === 1 ? 'object is' : 'objects are'} pending`, TIMEOUT);
    const overlay = await t.driver.observe(objectOverlayPixels);
    t.measure({ name: `raw-pending-overlay-${count}`, overlay });
    assert(overlay && overlay.width > 0 && overlay.height > 0,
      `pending overlay ${count} has a visible layout box: ${JSON.stringify(overlay)}`);
    assert(overlay.canvases.some(canvas => canvas.width > 0 && canvas.height > 0
      && canvas.cssWidth > 0 && canvas.cssHeight > 0 && canvas.alphaMax > 0),
    `pending overlay ${count} actually paints outline pixels: ${JSON.stringify(overlay)}`);
    assert(!requestAfter(await t.engineLog(), logOffset, request => request.cmd === 'lama_remove'),
      `RAW detection ${count} does not start LaMa before Remove`);
  }
  await t.evidence('raw-multi-object-selection', SECTION);
  await t.evidence('raw-multi-object-overlay', '[data-generative-object-count]');

  await textButton(t, SECTION, 'Remove selected objects (2)');
  const request = await until(async () => {
    const found = outgoingRequests((await t.engineLog()).slice(logOffset)).find(request => request.cmd === 'lama_remove');
    return found ?? false;
  }, 'the combined RAW AI-object lama_remove request', TIMEOUT);
  const requests = outgoingRequests((await t.engineLog()).slice(logOffset));
  const prompts = requests.filter(request => request.cmd === 'ai_object');
  assert.equal(prompts.length, 2, 'exactly two real detector requests precede removal');
  assert.equal(requests.filter(request => request.cmd === 'lama_remove').length, 1,
    'two selected objects produce one combined LaMa request');
  for (const [index, target] of targets.entries()) {
    const prompt = prompts[index];
    assert(prompt?.points?.length === 1, `click ${index + 1} reaches the engine as one AI-object point`);
    assert(Math.abs(prompt.points[0][0] - target.at[0]) < .002
      && Math.abs(prompt.points[0][1] - target.at[1]) < .002,
    `AI-object prompt ${index + 1} stays at the clicked bird: ${JSON.stringify(prompt.points)}`);
  }

  const mask = maskSummary(request);
  const regionalMasks = targets.map(target => maskSummary(request, target.area));
  t.measure({ name: 'raw-multi-object-mask', prompts: prompts.map(prompt => prompt.points),
    total: mask, regions: regionalMasks });
  assert(mask.nonzero > 0, 'the combined AI outlines rasterize to a nonempty removal mask');
  assert(mask.maxEdge > 768 && mask.maxEdge <= 2048, `the RAW preview follows the viewer: ${mask.maxEdge}`);
  assert.equal(Math.max(mask.width, mask.height), mask.maxEdge, 'the RAW mask uses the requested long edge');
  for (const [index, region] of regionalMasks.entries()) {
    const target = targets[index];
    assert(region.nonzero > 0 && region.bbox, `the combined mask contains bird ${index + 1}`);
    assert(Math.abs((region.bbox[0] + region.bbox[2]) / 2 - target.at[0]) < .03
      && Math.abs((region.bbox[1] + region.bbox[3]) / 2 - target.at[1]) < .03,
    `mask region ${index + 1} covers the clicked bird, not another region: ${JSON.stringify(region.bbox)}`);
    assert(region.bbox[0] <= target.bounds[0] + .002 && region.bbox[1] <= target.bounds[1] + .002
      && region.bbox[2] >= target.bounds[2] - .002 && region.bbox[3] >= target.bounds[3] - .002,
    `mask region ${index + 1} covers the whole bird: ${JSON.stringify(region.bbox)}`);
  }

  for (const [index, target] of targets.entries()) {
    const pixels = await until(async () => {
      const busy = await t.driver.observe(selector => document.querySelector(selector)?.getAttribute('aria-busy') === 'true', SECTION);
      const current = await t.driver.observe(birdPixels, target.at, target.bounds);
      return !busy && current && current.changed >= 8 && current.meanError > .05 ? current : false;
    }, `real changed pixels at RAW bird ${index + 1}`, TIMEOUT);
    t.measure({ name: `raw-multi-object-pixels-${index + 1}`, ...pixels });
    assert(pixels.luma > 2 && pixels.colors >= 16, `RAW bird ${index + 1} preview crop is nonblank`);
    assert(pixels.fillMean && pixels.surroundMean, `RAW bird ${index + 1} crop has fill and surrounding-water samples`);
    for (let c = 0; c < 3; c++)
      assert(Math.abs(pixels.fillMean[c] - pixels.surroundMean[c]) < 12,
        `RAW bird ${index + 1} fill matches the surrounding water in RGB channel ${c}: ${JSON.stringify({ fill: pixels.fillMean, surround: pixels.surroundMean })}`);
    assert(pixels.bbox && Math.abs((pixels.bbox[0] + pixels.bbox[2]) / 2 - target.at[0]) < .035
      && Math.abs((pixels.bbox[1] + pixels.bbox[3]) / 2 - target.at[1]) < .035,
    `changed pixels ${index + 1} are at the clicked bird: ${JSON.stringify(pixels.bbox)}`);
  }
  assert.equal(outgoingRequests((await t.engineLog()).slice(logOffset))
    .filter(request => request.cmd === 'lama_remove').length, 1,
  'the completed two-object preview still has only one LaMa request');
  assert.equal((await settledPhoto(t)).hash, baseline.hash, 'the ordinary sharp render underneath the preview is unchanged');
  await t.evidence('raw-multi-object-preview', PREVIEW);

  // Apply writes the shared enhanced DNG and stores this removal in its recipe.
  const derivative = 'PC160631-enhanced.dng';
  const filesBefore = await t.fixtureFiles();
  const applyLog = (await t.engineLog()).length;
  await textButton(t, SECTION, 'Apply removal');
  const applyRequest = await until(async () => requestAfter(await t.engineLog(), applyLog,
    request => request.cmd === 'enhance_apply'), 'the combined RAW enhance_apply request', 60000);
  assert.equal(applyRequest.imgid, request.imgid, 'Apply uses the previewed RAW source imgid');
  assert.deepEqual(applyRequest.mask, request.mask, 'Apply reuses the exact combined preview mask');
  assert(Number.isInteger(applyRequest.request) && applyRequest.request > 0,
    'Apply carries its preview generation identity');
  assert(applyRequest.target.endsWith(`/${derivative}`), `Apply targets ${derivative}: ${applyRequest.target}`);
  const expectedSummary = `Generative remove saved ${derivative}`;
  await until(async () => {
    const status = await t.driver.observe(applySummary);
    if (status?.failed) throw new Error(`RAW Apply failed in the activity summary: ${status.text}`);
    return status?.text === expectedSummary && !status.failed ? status : false;
  }, `the visible RAW Apply success summary: ${expectedSummary}`, APPLY_TIMEOUT);
  const filesAfter = await until(async () => {
    const files = await t.fixtureFiles();
    return files.includes(derivative) && files.includes(`${derivative}.xmp`) ? files : false;
  }, 'the combined RAW derivative and its sidecar exist', 60000);
  const createdDngs = filesAfter.filter(file => file.toLowerCase().endsWith('.dng') && !filesBefore.includes(file));
  assert.deepEqual(createdDngs, [derivative], 'one Apply creates exactly one new DNG for both objects');
  assert.equal(await fixtureHash(t), sourceBefore, 'the source RAW bytes remain unchanged after combined Apply');

  await until(async () => (await t.driver.observe(activeIdentity))?.title === derivative,
    'the combined RAW derivative opens automatically', 60000);
  const derivativePhoto = await settledPhoto(t);
  assert.notEqual(derivativePhoto.hash, baseline.hash, 'the reopened DNG has a real changed final render');
  assert.equal(await t.driver.observe(selector => !!document.querySelector(selector), PREVIEW), false,
    'opening the derivative clears the temporary preview canvas');
  for (const [index, target] of targets.entries()) {
    const pixels = await t.driver.observe(derivativeBirdPixels, target.at, target.bounds);
    t.measure({ name: `raw-multi-object-derivative-pixels-${index + 1}`, ...pixels });
    assert(pixels && pixels.luma > 2 && pixels.colors >= 16,
      `RAW derivative bird ${index + 1} crop is nonblank: ${JSON.stringify(pixels)}`);
    assert(pixels.insideCount > 32 && pixels.surroundCount > 32 && pixels.insideMean && pixels.surroundMean,
      `RAW derivative bird ${index + 1} has interior and local-ring samples: ${JSON.stringify(pixels)}`);
    for (let c = 0; c < 3; c++)
      assert(Math.abs(pixels.insideMean[c] - pixels.surroundMean[c]) < 12,
        `RAW derivative bird ${index + 1} matches its surrounding water in RGB channel ${c}: ${JSON.stringify({ inside: pixels.insideMean, surround: pixels.surroundMean })}`);
  }
  await t.evidence('raw-multi-object-derivative');
  const applied = await t.driver.observe(() => {
    const heading = [...document.querySelectorAll('.heal-sub')]
      .find(node => node.textContent.trim() === 'Applied removals');
    const row = [...document.querySelectorAll('.heal-layer-kind')]
      .find(node => node.textContent.trim() === 'Removal 1');
    const undo = [...document.querySelectorAll('button')]
      .find(button => button.getAttribute('aria-label') === 'Undo removal 1');
    if (!row) return { heading: !!heading, row: false, undo: !!undo, image: false, bounds: null };
    const rect = row.getBoundingClientRect();
    return { heading: !!heading, row: true, undo: !!undo, image: false,
      bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  });
  if (applied.bounds?.width && applied.bounds?.height)
    await t.driver.move(applied.bounds.x + applied.bounds.width / 2, applied.bounds.y + applied.bounds.height / 2);
  const maskVisible = await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('img')].some(img => img.alt === 'Mask for removal 1' && img.complete && img.naturalWidth > 0)),
  'hover preview for Applied removal 1');
  applied.image = !!maskVisible;
  t.measure({ name: 'raw-applied-removal-ui', ...applied });
  assert(applied.heading && applied.row && applied.undo && applied.image,
    `the shared DNG shows its Applied removals entry, mask and undo action: ${JSON.stringify(applied)}`);
  await t.evidence('raw-applied-removals');

  // The undo is not clicked: it is the last enhancement, so it asks in a native
  // dialog, outside the app-only boundary. enhance-apply.py covers the engine's
  // refusal; Cancel and the move to the Trash are a manual check.
  t.measure({ name: 'raw-multi-object-apply', job: applyRequest.job, derivative, createdDngs,
    derivativePhoto: derivativePhoto.hash });
}
