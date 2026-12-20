// Calibrated visible RAW object-removal diagnostic. The runner requires the
// exact PC160631.ORF bytes; the isolated right-hand bird is at 0.894, 0.397.
// It separates prompt, raster-mask and changed-pixel failures instead of
// accepting an unchanged full-frame render as a successful removal.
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
// Measured from the unedited 1600-pixel render: the dark bird body spans
// approximately x 1412..1443, y 465..489. Allow two thousandths for render
// scaling, but do not accept a mask that covers only the click's right edge.
const BIRD_BOUNDS = [.882, .386, .902, .408];
const TIMEOUT = 300000;

function outgoingRequests(log) {
  const markers = ['[engine] > ', '[engine] export ', '[engine] import ', '[engine] thumb ', '[engine] meta '];
  return log.split('\n').flatMap(line => {
    const found = markers.map(marker => ({ marker, at: line.indexOf(marker) })).filter(found => found.at >= 0)
      .sort((a, b) => a.at - b.at)[0];
    if (!found) return [];
    try { return [JSON.parse(line.slice(found.at + found.marker.length))]; } catch { return []; }
  });
}

function maskSummary(request) {
  const gray = Buffer.from(request.mask.gray, 'base64');
  const { width, height } = request.mask;
  assert.equal(gray.length, width * height, 'the engine received a complete mask raster');
  let nonzero = 0, minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!gray[y * width + x]) continue;
    nonzero++;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { nonzero, width, height, maxEdge: request.max_edge,
    bbox: nonzero ? [minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height] : null };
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

const fixtureHash = async t => createHash('sha256').update(await readFile(join(t.fixtureDir, t.fixture.file))).digest('hex');

export async function generativeRemoveRaw(t) {
  if (!t.fixture.raw || t.fixture.file !== 'PC160631.ORF')
    throw new Blocked('generative-remove-raw requires the calibrated PC160631.ORF configured fixture');
  const sourceBefore = await fixtureHash(t);
  await openTool(t, 'heal');
  await reveal(t, SECTION);
  const baseline = await settledPhoto(t);
  const logOffset = (await t.engineLog()).length;
  await textButton(t, SECTION, 'AI object');
  const box = await reveal(t, '.zone-object-box');
  await t.driver.point(box.bounds.x + box.bounds.width * TARGET[0], box.bounds.y + box.bounds.height * TARGET[1]);

  const request = await until(async () => {
    const found = outgoingRequests((await t.engineLog()).slice(logOffset)).find(request => request.cmd === 'lama_remove');
    return found ?? false;
  }, 'the RAW AI-object lama_remove request', TIMEOUT);
  const prompt = outgoingRequests((await t.engineLog()).slice(logOffset)).find(request => request.cmd === 'ai_object');
  assert(prompt?.points?.length === 1, 'the click reaches the engine as one AI-object point');
  assert(Math.abs(prompt.points[0][0] - TARGET[0]) < .002 && Math.abs(prompt.points[0][1] - TARGET[1]) < .002,
    `the AI-object prompt stays at the clicked bird: ${JSON.stringify(prompt.points)}`);
  const mask = maskSummary(request);
  t.measure({ name: 'raw-object-mask', prompt: prompt.points, ...mask });
  assert(mask.nonzero > 0, 'the AI outline rasterizes to a nonempty removal mask');
  assert(mask.maxEdge > 768 && mask.maxEdge <= 2048, `the RAW preview follows the viewer: ${mask.maxEdge}`);
  assert.equal(Math.max(mask.width, mask.height), mask.maxEdge, 'the RAW mask uses the requested long edge');
  assert(mask.bbox && Math.abs((mask.bbox[0] + mask.bbox[2]) / 2 - TARGET[0]) < .03
    && Math.abs((mask.bbox[1] + mask.bbox[3]) / 2 - TARGET[1]) < .03,
  `the raster mask covers the clicked bird, not another region: ${JSON.stringify(mask.bbox)}`);
  assert(mask.bbox && mask.bbox[0] <= BIRD_BOUNDS[0] + .002 && mask.bbox[1] <= BIRD_BOUNDS[1] + .002
    && mask.bbox[2] >= BIRD_BOUNDS[2] - .002 && mask.bbox[3] >= BIRD_BOUNDS[3] - .002,
  `the raster mask covers the whole bird, including its left and bottom edges: ${JSON.stringify(mask.bbox)}`);

  const pixels = await until(async () => {
    const busy = await t.driver.observe(selector => document.querySelector(selector)?.getAttribute('aria-busy') === 'true', SECTION);
    const current = await t.driver.observe(birdPixels, TARGET, BIRD_BOUNDS);
    return !busy && current && current.changed >= 8 && current.meanError > .05 ? current : false;
  }, 'real changed pixels at the RAW bird', TIMEOUT);
  t.measure({ name: 'raw-object-pixels', ...pixels });
  assert(pixels.luma > 2 && pixels.colors >= 16, 'the RAW preview crop is nonblank');
  assert(pixels.fillMean && pixels.surroundMean, 'the RAW crop has fill and surrounding-water samples');
  for (let c = 0; c < 3; c++)
    assert(Math.abs(pixels.fillMean[c] - pixels.surroundMean[c]) < 12,
      `the RAW fill matches the surrounding water in RGB channel ${c}: ${JSON.stringify({ fill: pixels.fillMean, surround: pixels.surroundMean })}`);
  assert(pixels.bbox && Math.abs((pixels.bbox[0] + pixels.bbox[2]) / 2 - TARGET[0]) < .035
    && Math.abs((pixels.bbox[1] + pixels.bbox[3]) / 2 - TARGET[1]) < .035,
  `the changed pixels are at the clicked bird: ${JSON.stringify(pixels.bbox)}`);
  assert.equal((await settledPhoto(t)).hash, baseline.hash, 'the ordinary sharp render underneath the preview is unchanged');
  await t.evidence('raw-object-preview', PREVIEW);
  await textButton(t, SECTION, 'Hide preview');
  await until(() => t.driver.observe(selector => !document.querySelector(selector), PREVIEW), 'Hide preview removes the RAW canvas');
  assert.equal(await fixtureHash(t), sourceBefore, 'the source RAW bytes remain unchanged');
}
