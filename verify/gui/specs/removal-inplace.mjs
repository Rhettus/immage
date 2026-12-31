// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Generative remove in place: chosen in Preferences past its warning, Remove
// edits a RAW at once (no preview, no Save, no DNG), Ctrl+Z, the panel and a
// photo switch treat it as an edit, and it holds with AI Denoise in place. The
// DNG setting still previews on a photo with no removals. Real input only; the
// DOM, the canvas, the run's own files and its engine log are only read. Runs
// alone on a Bayer RAW and a second copy of it staged by run.mjs.
import assert from 'node:assert/strict';
import { click, openTool, reveal, undoRedo } from '../support/controls.mjs';
import { Blocked, panel, textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const SECTION = '.heal-generative';
const REMOVE = `${SECTION} [data-heal-go="remove"]`;
const PREVIEW = 'canvas.lama-remove-preview';
const ROWS = `${SECTION} .heal-layers .heal-layer`;
const BRUSH_LAYER = '[data-removal-shapes] svg.mask-svg.drawing';
const SECOND = 'removal-second';
const LONG = 600000;
// two strokes, in the photo's own 0..1 coordinates, well apart
const FIRST = { from: [.45, .6], to: [.55, .6] };
const OTHER = { from: [.25, .3], to: [.33, .3] };
const core = ({ from, to }) => [from[0] + .01, from[1] - .01, to[0] - .01, to[1] + .01];

const exists = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const rows = t => t.driver.observe(s => document.querySelectorAll(s).length, ROWS);

// the sharp canvas as 256x256 RGBA
function frame() {
  const canvas = document.querySelector('canvas.layer.sharp');
  if (!canvas || !canvas.width || !canvas.height) return null;
  const copy = document.createElement('canvas'); copy.width = 256; copy.height = 256;
  const context = copy.getContext('2d', { willReadFrequently: true });
  context.drawImage(canvas, 0, 0, 256, 256);
  return Array.from(context.getImageData(0, 0, 256, 256).data);
}

// mean channel error and changed pixels between two frames, inside a box or
// outside every box by a wide margin
function compare(a, b, boxes, inside) {
  let error = 0, count = 0, changed = 0;
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const u = (x + .5) / 256, v = (y + .5) / 256;
    const within = (box, margin) => u >= box[0] - margin && u <= box[2] + margin && v >= box[1] - margin && v <= box[3] + margin;
    if (inside ? !boxes.some(box => within(box, 0)) : boxes.some(box => within(box, .12))) continue;
    const i = (y * 256 + x) * 4;
    let worst = 0;
    for (let c = 0; c < 3; c++) { const d = Math.abs(a[i + c] - b[i + c]); error += d; worst = Math.max(worst, d); }
    if (worst > 6) changed++;
    count += 3;
  }
  return { mean: error / count, changed };
}

async function shot(t) {
  await settledPhoto(t);
  return t.driver.observe(frame);
}

function assertRemoved(t, label, before, after, stroke, done = []) {
  const inside = compare(before, after, [core(stroke)], true);
  const outside = compare(before, after, [core(stroke), ...done.map(core)], false);
  t.measure({ name: label, inside, outside });
  assert(inside.changed >= 8, `${label}: the masked area changes (${inside.changed} pixels)`);
  assert(outside.mean < .5, `${label}: the photo outside the mask stays (${outside.mean})`);
}

function assertSame(t, label, expected, actual, stroke, limit = 1) {
  const inside = compare(expected, actual, [core(stroke)], true);
  t.measure({ name: label, inside });
  assert(inside.mean < limit, `${label}: masked area differs by ${inside.mean}`);
}

async function openPrefs(t) {
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', 'General');
}
async function setMode(t, n) {
  await openPrefs(t);
  await click(t, `[data-pref-label="AI Denoise"] [role=radio]:nth-of-type(${n})`);
  if (n === 2) await textButton(t, '[role="alertdialog"]', 'Turn on in place');
  await until(() => t.driver.observe(i => document.querySelector(
    `[data-pref-label="AI Denoise"] [role=radio]:nth-of-type(${i})`)?.getAttribute('aria-checked') === 'true', n), 'the chosen mode');
  await click(t, '.prefs-foot button');
  await until(async () => !await exists(t, '.prefs'), 'Preferences closed');
}

async function healReady(t) {
  await openTool(t, 'heal');
  await reveal(t, `${SECTION} .heal-remove-tool`);
  await until(() => exists(t, `${SECTION}[data-model-installed="true"]`), 'the LaMa model is installed', 60000);
}

// brush one stroke into the removal selection
async function paint(t, stroke) {
  if (!await exists(t, `${SECTION} .heal-remove-mode`)) await textButton(t, `${SECTION} .heal-remove-tool`, 'Brush');
  const size = await reveal(t, '[data-control-id="removal_size"] input[type="range"]');
  if (Math.abs(+size.value - 8) > .5) {
    const at = value => ({ x: size.bounds.x + 8 + (size.bounds.width - 16) * (value - size.min) / (size.max - size.min), y: size.y });
    await t.driver.drag(at(+size.value), at(8));
  }
  const overlay = await reveal(t, BRUSH_LAYER);
  const point = uv => ({ x: overlay.bounds.x + overlay.bounds.width * uv[0], y: overlay.bounds.y + overlay.bounds.height * uv[1] });
  await t.driver.drag(point(stroke.from), point(stroke.to));
  await until(() => t.driver.observe(() => document.querySelector('[data-removal-shapes]')?.getAttribute('data-removal-shapes') === '1'),
    'one shape in the removal selection');
}

// Remove in place: the list grows by one, and nothing is previewed or saved
async function removeInPlace(t, count) {
  await reveal(t, REMOVE);
  await click(t, REMOVE);
  await until(async () => await rows(t) === count, `${count} applied removal(s)`, LONG);
  // the brush stays in hand, so its overlay stays up with no shapes in it
  await until(async () => !await exists(t, '[data-removal-shapes]:not([data-removal-shapes="0"])'), 'the selection clears', 30000);
  await assertNoPreview(t);
}

async function assertNoPreview(t) {
  assert(!await exists(t, PREVIEW), 'no preview canvas');
  assert(!await exists(t, '.removal-badge'), 'no preview badge');
  assert(!await exists(t, `${SECTION} [data-heal-go="save"]`), 'no Save step');
}

async function dngs(t) {
  return (await t.fixtureFiles()).filter(name => /\.dng$/i.test(name));
}

async function switchTo(t, name) {
  const thumb = `.filmstrip .thumb[title^=${JSON.stringify(name)}]`;
  await click(t, thumb);
  await until(() => t.driver.observe(s => document.querySelector(s)?.classList.contains('active'), thumb), `${name} is open`);
  // the previous photo's frame stays up until the new one is rendered
  await pause(1500);
  await healReady(t);
}

export async function removalInPlace(t) {
  if (!t.fixture.raw) throw new Blocked('removal-inplace needs a Bayer RAW as the configured fixture');
  const startDngs = await dngs(t);
  await setMode(t, 2);
  await healReady(t);
  assert.equal(await rows(t), 0, 'a new photo has no removals');
  const original = await shot(t);
  await t.evidence('before-removal');

  await paint(t, FIRST);
  await until(() => t.driver.observe(() => /Remove edits this photo at once/.test(
    document.querySelector('.heal-generative')?.textContent ?? '')), 'the in-place note');
  await removeInPlace(t, 1);
  const removed = await shot(t);
  assertRemoved(t, 'first removal', original, removed, FIRST);
  assert.deepEqual(await dngs(t), startDngs, 'no DNG is written');
  await until(async () => (await t.fixtureFiles()).includes(`${t.fixture.file}.dtdata`), 'the .dtdata beside the photo', 30000);
  await t.evidence('removed-in-place');

  await reveal(t, ROWS);
  const row = await reveal(t, ROWS);
  await t.driver.move(row.x, row.y);
  await until(() => t.driver.observe(() => {
    const mask = document.querySelector('img.heal-removal-mask');
    return !!mask?.complete && mask.naturalWidth > 0;
  }), 'the removal mask on hover');
  await t.evidence('removal-mask-hover');

  await undoRedo(t, 'undo');
  await until(async () => await rows(t) === 0, 'undo empties the list');
  assertSame(t, 'Ctrl+Z restores the picture', original, await shot(t), FIRST);
  await t.evidence('undone');
  await undoRedo(t, 'redo');
  await until(async () => await rows(t) === 1, 'redo lists the removal again');
  assertSame(t, 'redo removes again', removed, await shot(t), FIRST);
  await t.evidence('redone');

  await switchTo(t, SECOND);
  await until(async () => await rows(t) === 0, 'the second photo has no removals');
  await switchTo(t, t.fixture.file);
  await until(async () => await rows(t) === 1, 'the removal is still listed', 60000);
  assertSame(t, 'still removed after a photo switch', removed, await shot(t), FIRST);
  await t.evidence('after-switch');

  // the row's X shows while the pointer is on the row
  const listed = await reveal(t, ROWS);
  await t.driver.move(listed.x, listed.y);
  await click(t, `${SECTION} button[aria-label="Undo removal 1"]`);
  await until(async () => await rows(t) === 0, 'Undo removal takes it out', 60000);
  assertSame(t, 'Undo removal restores the picture', original, await shot(t), FIRST);
  await t.evidence('panel-undo');

  // remove it again, then AI Denoise in place: the object stays gone
  await paint(t, FIRST);
  await removeInPlace(t, 1);
  const again = await shot(t);
  assertRemoved(t, 'removal made again', original, again, FIRST);
  await panel(t, 'detail');
  await textButton(t, '[data-panel-id="detail"]', 'Denoise…');
  await until(() => t.driver.observe(() => !!document.querySelector('.modal.denoise .nav-rect')), 'the loupe', LONG);
  await textButton(t, '.modal.denoise .modal-foot', 'Denoise');
  await until(() => t.driver.observe(() => /Denoise applied/.test(document.querySelector('.aidn-text')?.textContent ?? '')),
    'AI Denoise is applied', LONG);
  const denoised = await shot(t);
  // denoising moves the noise, not the object back
  const kept = compare(again, denoised, [core(FIRST)], true);
  const back = compare(original, denoised, [core(FIRST)], true);
  t.measure({ name: 'denoised over a removal', kept, back });
  assert(kept.mean < back.mean, `the object stays gone with AI Denoise on (${kept.mean} from removed, ${back.mean} from original)`);
  await t.evidence('denoised-removal');

  await healReady(t);
  assert.equal(await rows(t), 1, 'AI Denoise keeps the removal listed');
  await paint(t, OTHER);
  await removeInPlace(t, 2);
  // the removals changed, so the denoise is prepared again; until then the
  // removed areas show without it (ai.c, _plane_skip)
  await panel(t, 'detail');
  const status = () => t.driver.observe(() => document.querySelector('.aidn-text')?.textContent ?? '');
  await until(async () => { const text = await status(); return text && !/Denoise applied/.test(text); }, 'AI Denoise prepares again', 30000);
  await until(async () => /Denoise applied/.test(await status()), 'AI Denoise is applied with both removals', LONG);
  const both = await shot(t);
  assertRemoved(t, 'second removal with AI Denoise', denoised, both, OTHER, [FIRST]);
  assertSame(t, 'the first object stays gone', denoised, both, FIRST, 2);
  assert.deepEqual(await dngs(t), startDngs, 'still no DNG');
  await t.evidence('two-removals-denoised');

  // the DNG setting on a photo with no removals: a preview, as before
  await switchTo(t, SECOND);
  await setMode(t, 1);
  await healReady(t);
  assert.equal(await rows(t), 0);
  await paint(t, FIRST);
  await reveal(t, REMOVE);
  await click(t, REMOVE);
  await until(async () => await exists(t, PREVIEW) && await exists(t, `${SECTION} [data-heal-go="save"]`),
    'the preview and its Save step', LONG);
  assert(await exists(t, '.removal-badge'), 'the preview badge');
  assert.deepEqual(await dngs(t), startDngs, 'no DNG before Save');
  await t.evidence('dng-mode-preview');
  await textButton(t, SECTION, 'Back to selection');
  await until(async () => !await exists(t, PREVIEW), 'the preview is dismissed');
}

async function removedJpegs(t) {
  return (await t.fixtureFiles()).filter(name => /-removed(?:_\d+)?\.jpe?g$/i.test(name));
}

export async function removalInPlaceJpeg(t) {
  if (!/\.jpe?g$/i.test(t.fixture.file)) throw new Blocked('removal-inplace-jpeg needs a JPEG as the configured fixture');
  await setMode(t, 2);
  await healReady(t);
  assert.equal(await rows(t), 0, 'a new JPEG has no removals');
  const original = await shot(t);
  await t.evidence('jpeg-before-removal');

  await paint(t, FIRST);
  await until(() => t.driver.observe(() => /Remove edits this photo at once/.test(
    document.querySelector('.heal-generative')?.textContent ?? '')), 'the in-place note on JPEG');
  await removeInPlace(t, 1);
  const removed = await shot(t);
  assertRemoved(t, 'JPEG first removal', original, removed, FIRST);
  assert.deepEqual(await removedJpegs(t), [], 'no -removed.jpg copy is written');
  await until(async () => (await t.fixtureFiles()).includes(`${t.fixture.file}.dtdata`), 'the .dtdata beside the JPEG', 30000);
  await t.evidence('jpeg-removed-in-place');

  const row = await reveal(t, ROWS);
  await t.driver.move(row.x, row.y);
  await until(() => t.driver.observe(() => {
    const mask = document.querySelector('img.heal-removal-mask');
    return !!mask?.complete && mask.naturalWidth > 0;
  }), 'the JPEG removal mask on hover');
  await t.evidence('jpeg-removal-mask-hover');

  await undoRedo(t, 'undo');
  await until(async () => await rows(t) === 0, 'undo empties the JPEG list');
  assertSame(t, 'Ctrl+Z restores the JPEG', original, await shot(t), FIRST);
  await undoRedo(t, 'redo');
  await until(async () => await rows(t) === 1, 'redo lists the JPEG removal again');
  assertSame(t, 'redo removes on JPEG again', removed, await shot(t), FIRST);

  await switchTo(t, SECOND);
  await until(async () => await rows(t) === 0, 'the second JPEG has no removals');
  await switchTo(t, t.fixture.file);
  await until(async () => await rows(t) === 1, 'the JPEG removal is still listed after switch', 60000);
  assertSame(t, 'JPEG still removed after a photo switch', removed, await shot(t), FIRST);
  await t.evidence('jpeg-after-switch');

  const listed = await reveal(t, ROWS);
  await t.driver.move(listed.x, listed.y);
  await click(t, `${SECTION} button[aria-label="Undo removal 1"]`);
  await until(async () => await rows(t) === 0, 'Undo removal takes it out on JPEG', 60000);
  assertSame(t, 'Undo removal restores the JPEG', original, await shot(t), FIRST);
  await t.evidence('jpeg-panel-undo');

  // back in DNG mode on a JPEG with no removals: preview + Save enhanced copy
  await switchTo(t, SECOND);
  await setMode(t, 1);
  await healReady(t);
  assert.equal(await rows(t), 0);
  await paint(t, FIRST);
  await reveal(t, REMOVE);
  await click(t, REMOVE);
  await until(async () => await exists(t, PREVIEW) && await exists(t, `${SECTION} [data-heal-go="save"]`),
    'the JPEG preview and Save step in DNG mode', LONG);
  assert(await exists(t, '.removal-badge'), 'the JPEG preview badge');
  assert.deepEqual(await removedJpegs(t), [], 'no -removed.jpg before Save');
  await t.evidence('jpeg-dng-mode-preview');
  await textButton(t, SECTION, 'Back to selection');
  await until(async () => !await exists(t, PREVIEW), 'the JPEG preview is dismissed');
}
