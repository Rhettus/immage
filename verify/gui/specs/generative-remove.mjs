// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Visible generative-removal spike coverage. Every edit, preview and Apply is
// driven through WebDriver; DOM/canvas reads and the run's own files/sidecars/
// logs are only observations. Each exported case runs alone with the bundled stairs photo and
// freshly provisioned models. The original case also uses a staged second photo
// for its stale-reply check; the virtual-copy case has independent Heal setup.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { click, inspect, openTool, rangeSelector, reveal } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const SECTION = '.heal-generative';
// the one button whose label is the next step, and the selection's reset
const REMOVE = `${SECTION} [data-heal-go="remove"]`;
const CLEAR = `${SECTION} button[aria-label="Clear selection"]`;
const press = async (t, selector) => {
  await until(async () => (await t.driver.observe(inspect, selector))?.disabled === false, `${selector} is enabled`);
  await click(t, selector);
};
const PREVIEW = 'canvas.lama-remove-preview';
const STALE_PHOTO = 'generative-remove-stale.jpg';
const BRUSH_AT = [.36, .36];
const OBJECT_AT = [.58, .82]; // the large, distinct foreground stone
const REMOVE_FROM = [.55, .82], REMOVE_TO = [.61, .82]; // a removal stroke across that stone, clear of the Heal spot
const BRUSH_LAYER = '[data-removal-shapes] svg.mask-svg.drawing';
const INFERENCE_TIMEOUT = 300000;
const APPLY_TIMEOUT = 900000;
const EXPOSURE = rangeSelector('exposure');

function activeIdentity() {
  const thumb = document.querySelector('.filmstrip .thumb.active[data-imgid]');
  return thumb ? { imgid: Number(thumb.getAttribute('data-imgid')), title: thumb.getAttribute('title') ?? '' } : null;
}

async function pickMenu(t, menu, id) {
  const expanded = name => t.driver.observe(n => document.querySelector(`[data-menu="${n}"]`)?.getAttribute('aria-expanded') === 'true', name);
  if (!await expanded(menu)) await click(t, `[data-menu="${menu}"]`);
  await until(() => expanded(menu), `${menu} menu open`);
  await click(t, `[data-menu-item="${id}"]`);
  await until(() => t.driver.observe(() => !document.querySelector('.menubar-menu')), `${menu} menu closed`);
}

async function waitIdentityOpen(t, identity, logOffset, path) {
  await until(async () => requestAfter(await t.engineLog(), logOffset, request =>
    request.cmd === 'open' && request.imgid === identity.imgid && request.path === path),
  `imgid ${identity.imgid} opens`, 60000);
  await settledPhoto(t);
  await openTool(t, 'heal');
}

async function openIdentity(t, identity, logOffset, path) {
  await click(t, `.filmstrip .thumb[data-imgid="${identity.imgid}"]`);
  await waitIdentityOpen(t, identity, logOffset, path);
}

async function assertGenerativeCleared(t, label) {
  return until(async () => {
    const state = await t.driver.observe(sectionState);
    const canvas = await t.driver.observe(selector => !!document.querySelector(selector), PREVIEW);
    const pending = await t.driver.observe(() => !!document.querySelector('[data-removal-shapes]'));
    return state && !canvas && !pending && !state.busy && !state.buttons.some(button =>
      button.text === 'Back to selection' || (['Brush', 'AI object'].includes(button.text) && button.on)) ? state : false;
  }, `${label}: preview, removal selection, busy and armed state are cleared`, 10000);
}

function removalState() {
  const overlay = document.querySelector('[data-removal-shapes]');
  const remove = document.querySelector('.heal-generative [data-heal-go="remove"]');
  const clear = document.querySelector('.heal-generative button[aria-label="Clear selection"]');
  return {
    count: overlay ? Number(overlay.getAttribute('data-removal-shapes')) : 0,
    label: remove?.textContent.trim() ?? null,
    canRemove: remove?.disabled === false,
    canClear: clear?.disabled === false,
    covering: document.querySelector('.heal-covering [role="status"]')?.textContent.trim() ?? null,
  };
}

const armed = (t, name) => until(async () => (await t.driver.observe(sectionState))
  .buttons.some(button => button.text === name && button.on), `${name} is the removal tool in hand`);

// a real stroke with the removal brush, already in hand
async function paintRemoval(t, from, to, count) {
  await t.driver.drag(await photoOverlay(t, from, BRUSH_LAYER), await photoOverlay(t, to, BRUSH_LAYER));
  return until(async () => {
    const state = await t.driver.observe(removalState);
    return state.count === count ? state : false;
  }, `${count} shape(s) in the removal selection`);
}

function sectionState() {
  const section = document.querySelector('.heal-generative');
  if (!section) return null;
  return {
    title: section.querySelector('.heal-generative-head .group-heading-label')?.textContent.trim(),
    paragraphs: [...section.querySelectorAll('p.note-plain')].map(paragraph => paragraph.textContent.trim()),
    busy: section.getAttribute('aria-busy') === 'true',
    buttons: [...section.querySelectorAll('button')].map(button => {
      const icon = button.querySelector('.icon-label-icon');
      const label = button.querySelector('.icon-label-text');
      const iconBox = icon?.getBoundingClientRect();
      const labelBox = label?.getBoundingClientRect();
      return {
        text: button.textContent.trim(), title: button.getAttribute('title')?.trim() ?? '',
        disabled: button.disabled, on: button.classList.contains('active'),
        label: label?.textContent.trim() ?? '', icon: icon?.getAttribute('data-icon') ?? null,
        iconHidden: icon?.getAttribute('aria-hidden') === 'true',
        iconSvg: !!icon?.querySelector('svg.icon'),
        iconBeforeLabel: !!iconBox && !!labelBox && iconBox.right <= labelBox.left + 1,
      };
    }),
    status: [...section.querySelectorAll('[role="status"]')].map(status => status.textContent.trim()),
  };
}

// Only stable retouch identity is compared. In particular, history text does
// not include relative timestamps and overlay cursor coordinates are excluded.
function retouchState() {
  const svg = document.querySelector('svg.spot-svg');
  const viewBox = svg?.viewBox.baseVal;
  return {
    spots: [...document.querySelectorAll('.heal-selection-list label')].map(label => label.textContent.trim()),
    selection: [...document.querySelectorAll('.heal-selection-list input[type="checkbox"]')].map(input => input.checked),
    // Normalize before comparing: reopening reproduces the same engine geometry
    // but SVG serialization may differ in its last floating-point bits.
    pins: [...document.querySelectorAll('svg.spot-svg circle.spot-pin:not(.source)')].map(pin => ({
      u: Number(pin.getAttribute('cx')) / viewBox.width,
      v: Number(pin.getAttribute('cy')) / viewBox.height,
      r: Number(pin.getAttribute('r')) / viewBox.width,
    })),
    selected: !!svg?.querySelector('.spot-sel'),
    history: [...document.querySelectorAll('.panel.history .history-list > li')].map(row => ({
      number: row.querySelector('.num')?.textContent.trim(),
      name: row.querySelector('.name')?.textContent.trim(),
      current: row.querySelector('button')?.classList.contains('current') ?? null,
      undone: row.querySelector('button')?.classList.contains('undone') ?? null,
      off: row.querySelector('.off')?.textContent.trim() ?? null,
    })),
  };
}

// Sample the actual preview canvas and the ordinary sharp canvas into matching
// 64x64 read-only copies. This checks pixels, not merely canvas presence.
function previewPixels() {
  const preview = document.querySelector('canvas.lama-remove-preview');
  const ordinary = document.querySelector('canvas.layer.sharp');
  if (!preview || !ordinary || !preview.width || !preview.height || !ordinary.width || !ordinary.height
      || ordinary.classList.contains('empty')) return null;
  const sample = canvas => {
    const copy = document.createElement('canvas');
    copy.width = 64; copy.height = 64;
    const context = copy.getContext('2d', { willReadFrequently: true });
    context.drawImage(canvas, 0, 0, 64, 64);
    return context.getImageData(0, 0, 64, 64).data;
  };
  const actual = sample(preview), base = sample(ordinary);
  let alphaMin = 255, luma = 0, changedPixels = 0, meanError = 0;
  const colors = new Set();
  for (let i = 0; i < actual.length; i += 4) {
    alphaMin = Math.min(alphaMin, actual[i + 3]);
    luma += (actual[i] * .2126 + actual[i + 1] * .7152 + actual[i + 2] * .0722) * actual[i + 3] / 255;
    colors.add(`${actual[i]},${actual[i + 1]},${actual[i + 2]},${actual[i + 3]}`);
    let changed = false;
    for (let c = 0; c < 4; c++) {
      const difference = Math.abs(actual[i + c] - base[i + c]);
      meanError += difference;
      if (difference > 8) changed = true;
    }
    if (changed) changedPixels++;
  }
  return {
    width: preview.width, height: preview.height,
    ordinaryWidth: ordinary.width, ordinaryHeight: ordinary.height,
    quality: ordinary.dataset.renderQuality ?? 'unknown',
    alphaMin, luma: luma / 4096, colors: colors.size,
    changedPixels, changedFraction: changedPixels / 4096,
    meanError: meanError / actual.length,
  };
}

function outgoingRequests(log) {
  // Ordinary requests use ">", while tagged export-thread jobs (including
  // lama_remove and export_release) use "export". Both are requests, not replies.
  const markers = ['[engine] > ', '[engine] export ', '[engine] import ', '[engine] thumb ', '[engine] meta '];
  return log.split('\n').flatMap(line => {
    const found = markers.map(marker => ({ marker, at: line.indexOf(marker) })).filter(found => found.at >= 0)
      .sort((a, b) => a.at - b.at)[0];
    if (!found) return [];
    try { return [JSON.parse(line.slice(found.at + found.marker.length))]; } catch { return []; }
  });
}
const requestAfter = (log, offset, predicate) => outgoingRequests(log.slice(offset)).find(predicate);
const openRequest = (log, offset, file) => requestAfter(log, offset,
  request => request.cmd === 'open' && typeof request.path === 'string' && request.path.endsWith(`/${file}`));

// Writes which could add/apply a retouch edit. Reads such as spots(null), AI
// inference, rendering, export_hold/release and save are deliberately allowed.
function editRequests(log, offset) {
  return outgoingRequests(log.slice(offset)).filter(request =>
    request.cmd === 'set'
    || (request.cmd === 'module_state' && (Object.hasOwn(request, 'enabled') || request.reset
      || Object.hasOwn(request, 'restore') || Object.hasOwn(request, 'preset')))
    || request.cmd === 'spots_enable' || request.cmd === 'spots_fill'
    || (request.cmd === 'spots' && Object.hasOwn(request, 'spots'))
    || (request.cmd === 'masks' && Object.hasOwn(request, 'masks'))
    || (request.cmd === 'history' && (Object.hasOwn(request, 'steps') || Object.hasOwn(request, 'entries'))));
}

async function sidecar(t, file = t.fixture.file) {
  return (await t.sidecarsNamed()).find(sidecar => sidecar.file === `${file}.xmp`)?.text ?? null;
}

async function fixtureHash(t, file) {
  const bytes = await readFile(join(t.fixtureDir, file));
  return createHash('sha256').update(bytes).digest('hex');
}

function applySummary() {
  return [...document.querySelectorAll('.activity.waiting[role="status"]')].map(node => ({
    text: node.textContent.trim(),
    failed: !!node.querySelector('.failed'),
  })).find(status => status.text.startsWith('Generative remove ')) ?? null;
}

const historyIdentity = rows => rows.map(({ number, name, off }) => ({ number, name, off }));

async function savedSidecar(t, logOffset) {
  await until(async () => requestAfter(await t.engineLog(), logOffset, request => request.cmd === 'save'),
    'the normal Heal spot is saved', 30000);
  // The request precedes the filesystem write. Require two identical complete
  // reads rather than sleeping for an assumed autosave interval.
  let previous = null;
  return until(async () => {
    const text = await sidecar(t);
    if (!text) return false;
    if (text === previous) return text;
    previous = text;
    await pause(300);
    return false;
  }, 'the saved Heal sidecar settles', 30000);
}

async function waitPreview(t, label) {
  let last = null;
  try {
    const metrics = await until(async () => {
      last = await t.driver.observe(previewPixels);
      const state = await t.driver.observe(sectionState);
      return last && state && !state.busy && last.alphaMin === 255 && last.luma > 2 && last.colors >= 32
        && last.changedPixels >= 16 && last.meanError >= .25 ? last : false;
    }, label, INFERENCE_TIMEOUT);
    assert(metrics.width > 0 && metrics.height > 0, `${label}: actual preview dimensions`);
    assert.equal(metrics.alphaMin, 255, `${label}: every preview pixel is opaque`);
    assert(metrics.luma > 2 && metrics.colors >= 32, `${label}: preview is nonblank`);
    assert(metrics.changedPixels >= 16 && metrics.changedFraction >= 16 / 4096,
      `${label}: at least 16 sampled pixels changed by more than 8/255`);
    assert(metrics.meanError >= .25, `${label}: mean absolute pixel error is at least .25/255`);
    const request = outgoingRequests(await t.engineLog()).filter(request => request.cmd === 'lama_remove').at(-1);
    assert(request, `${label}: the lama_remove request is present`);
    assert(request.max_edge > 768 && request.max_edge <= 2048,
      `${label}: preview resolution follows the viewer instead of the old fixed 768: ${request.max_edge}`);
    assert.equal(Math.max(request.mask.width, request.mask.height), request.max_edge,
      `${label}: the mask uses the requested resolution`);
    assert(Math.abs(Math.max(metrics.width, metrics.height) - request.max_edge) <= 1,
      `${label}: the returned canvas has the requested long edge`);
    t.measure({ name: `${label}-request-resolution`, maxEdge: request.max_edge,
      mask: [request.mask.width, request.mask.height], reply: [metrics.width, metrics.height] });
    t.measure({ name: label, ...metrics });
    await t.evidence(`${label}-canvas`, PREVIEW);
    await t.evidence(label);
    return metrics;
  } catch (error) {
    t.measure({ name: `${label}-failure-observation`, last });
    throw error;
  }
}

async function ordinaryUnchanged(t, baseline, label) {
  const now = await settledPhoto(t, photo => photo.hash === baseline.hash);
  assert.equal(now.hash, baseline.hash, `${label}: ordinary final render is byte-for-byte stable at the 64x64 sample`);
  return now;
}

function assertPinsUnchanged(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: spot count is unchanged`);
  for (let i = 0; i < expected.length; i++) {
    for (const key of ['u', 'v', 'r']) {
      assert(Number.isFinite(actual[i][key]) && Number.isFinite(expected[i][key]),
        `${label}: spot ${i + 1} ${key} is finite`);
      assert(Math.abs(actual[i][key] - expected[i][key]) <= 1e-6,
        `${label}: spot ${i + 1} ${key} differs by ${Math.abs(actual[i][key] - expected[i][key])}, above 1e-6`);
    }
  }
}

async function assertRetouchUnchanged(t, baseline, label, { selection = undefined, logOffset = null, overlay = true, historyLabels = true } = {}) {
  // AI object arming deliberately unmounts SpotOverlay. In that state the
  // exact sidecar and History comparisons still protect the saved geometry.
  const now = await t.driver.observe(retouchState);
  assert.deepEqual(now.spots, baseline.state.spots, `${label}: spot list is unchanged`);
  if (overlay) assertPinsUnchanged(now.pins, baseline.state.pins, label);
  assert.equal(await sidecar(t), baseline.sidecar, `${label}: saved sidecar is byte-for-byte unchanged`);
  if (historyLabels) {
    assert.deepEqual(now.history, baseline.state.history, `${label}: no retouch history entry was added or applied`);
  } else {
    // Reopening moves a session step into darktable's base stack, whose display
    // name comes from the module operation ("retouch") rather than Immage's
    // session key ("New spot"). Row identity still proves no edit was added.
    const identity = rows => rows.map(({ name, ...row }) => row);
    assert.deepEqual(identity(now.history), identity(baseline.state.history),
      `${label}: no retouch history row was added, removed, applied or undone`);
    t.measure({ name: `${label}-history-label-projection`,
      before: baseline.state.history.map(row => row.name), after: now.history.map(row => row.name) });
  }
  if (selection !== undefined) {
    assert.deepEqual(now.selection, selection, `${label}: expected selection state`);
    if (overlay) assert.equal(now.selected, selection.some(Boolean), `${label}: selected-spot overlay follows the selection`);
  } else {
    assert.deepEqual(now.selection, baseline.state.selection, `${label}: selection is unchanged`);
    if (overlay) assert.equal(now.selected, baseline.state.selected, `${label}: selected-spot overlay is unchanged`);
  }
  if (logOffset !== null) {
    const edits = editRequests(await t.engineLog(), logOffset);
    t.measure({ name: `${label}-engine-commands`, edits });
    assert.deepEqual(edits, [], `${label}: no engine retouch edit request was sent`);
  }
}

async function photoOverlay(t, uv, selector = 'svg.spot-svg') {
  const box = await reveal(t, selector);
  return { x: box.bounds.x + box.bounds.width * uv[0], y: box.bounds.y + box.bounds.height * uv[1] };
}

async function openHistory(t) {
  const head = '.panel.history > .panel-title';
  if (!await t.driver.observe(selector => document.querySelector(selector)?.classList.contains('open'), head))
    await click(t, head);
  await until(() => t.driver.observe(() => !!document.querySelector('.panel.history .history-list')), 'History list shown');
}

export async function generativeRemove(t) {
  // Coordinates target the exact bundled photo, not an arbitrary configured
  // image. run.mjs verifies its bytes and stages the second copy and models.
  await openHistory(t);
  await openTool(t, 'heal');
  const initialSection = await reveal(t, SECTION);
  assert(initialSection.visible && initialSection.hit, 'Generative remove section is visible and hit-testable');
  const section = await t.driver.observe(sectionState);
  assert.equal(section.title, 'Generative remove');
  assert.deepEqual(section.paragraphs, [], 'the initial panel has no instruction paragraph');
  const aiOffered = section.buttons.find(button => button.text === 'AI object');
  const brushOffered = section.buttons.find(button => button.text === 'Brush');
  const removeOffered = section.buttons.find(button => button.text === 'Remove');
  assert(aiOffered && !aiOffered.disabled, 'AI object is offered');
  assert(brushOffered && !brushOffered.disabled, 'Brush is offered');
  assert(removeOffered?.disabled, 'Remove starts disabled with nothing selected');
  for (const [button, icon] of [[aiOffered, 'object'], [brushOffered, 'brush']]) {
    assert.equal(button.icon, icon, `${button.text} uses the shared ${icon} icon`);
    assert(button.iconHidden && button.iconSvg, `${button.text} has a decorative SVG icon`);
    assert.equal(button.label, button.text, `${button.text} keeps its visible label`);
    assert(button.iconBeforeLabel, `${button.text} places its label beside the icon`);
  }

  // The workflows live in the buttons' own hover titles, not in a panel
  // paragraph. Hover each real control.
  const titleOf = async name => {
    const control = await reveal(t, `${SECTION} button`, name);
    await t.driver.move(control.x, control.y);
    return (await t.driver.observe(sectionState)).buttons.find(button => button.text === name)?.title ?? '';
  };
  const aiTitle = await titleOf('AI object'), brushTitle = await titleOf('Brush'), removeTitle = await titleOf('Remove');
  assert(/object/i.test(aiTitle) && /click|drag/i.test(aiTitle), `AI object title explains its own workflow: ${aiTitle}`);
  assert(/paint/i.test(brushTitle) && /remov/i.test(brushTitle), `Brush title explains its own workflow: ${brushTitle}`);
  assert(/not saved/i.test(removeTitle), `Remove title says the preview is not saved: ${removeTitle}`);
  assert.notEqual(aiTitle, brushTitle, 'the two tools have distinct workflow instructions');
  t.measure({ name: 'generative-tooltips', initialParagraphs: section.paragraphs, aiTitle, brushTitle, removeTitle });
  await t.evidence('generative-section', SECTION);

  // The runner staged LaMa, so the setup action is unnecessary and stays
  // hidden after the real installed-status response (not merely while loading).
  await until(() => t.driver.observe(selector => document.querySelector(selector)?.getAttribute('data-model-installed') === 'true', SECTION),
    'Heal reports the staged LaMa model installed', 10000);
  assert(!(await t.driver.observe(sectionState)).buttons.some(button => button.text === 'Set up in Preferences'),
    'an installed LaMa model hides Set up in Preferences');
  t.measure({ name: 'generative-model-setup-installed', hidden: true });

  await textButton(t, '.heal-mode', 'Heal');
  assert.deepEqual((await t.driver.observe(retouchState)).pins, [], 'the isolated photo starts without Heal spots');
  const unspotted = await settledPhoto(t);

  // Set a useful brush size through the real slider, then paint a normal Heal
  // spot, so the removal has a real retouch edit to leave alone.
  const size = await reveal(t, '[data-control-id="spot_size"] input[type="range"]');
  const sizeAt = value => ({
    x: size.bounds.x + 8 + (size.bounds.width - 16) * (value - size.min) / (size.max - size.min), y: size.y,
  });
  await t.driver.drag(sizeAt(+size.value), sizeAt(12));
  await until(async () => Math.abs(+(await t.driver.observe(inspectSize)) - 12) < .11, '12% Heal brush size');
  const brushAt = await photoOverlay(t, BRUSH_AT);
  const spotLog = (await t.engineLog()).length;
  await t.driver.point(brushAt.x, brushAt.y);
  await until(async () => (await t.driver.observe(retouchState)).pins.length === 1, 'one normal Heal spot');
  const spotted = await settledPhoto(t, photo => photo.hash !== unspotted.hash);
  assert.notEqual(spotted.hash, unspotted.hash, 'the ordinary Heal spot really changes the render');
  await t.evidence('normal-heal-spot');
  const saved = await savedSidecar(t, spotLog);
  const baseline = { state: await t.driver.observe(retouchState), sidecar: saved, photo: spotted };
  assert(baseline.state.history.length > 0, 'baseline History is nonempty, so preservation cannot pass vacuously');
  assert.deepEqual(baseline.state.selection, [true], 'the new normal Heal spot is selected');
  assert(!(await t.driver.observe(removalState)).canRemove, 'a Heal spot does not select anything to remove');

  // The removal brush only marks an area: no spot, no History row, no engine
  // edit. A stroke over the Heal spot says the spot would hide the fill; Undo
  // takes back the stroke, not the spot.
  let logOffset = (await t.engineLog()).length;
  await textButton(t, SECTION, 'Brush');
  await armed(t, 'Brush');
  const covered = await paintRemoval(t, BRUSH_AT, [BRUSH_AT[0] + .04, BRUSH_AT[1]], 1);
  assert(/1 spot covers/.test(covered.covering ?? ''), `the covering Heal spot is reported: ${covered.covering}`);
  await t.evidence('removal-stroke-over-heal-spot');
  await pickMenu(t, 'Edit', 'undo');
  await until(async () => (await t.driver.observe(removalState)).count === 0, 'Undo takes back the removal stroke');
  await assertRetouchUnchanged(t, baseline, 'removal stroke and its Undo', { selection: [false], logOffset, overlay: false });

  const painted = await paintRemoval(t, REMOVE_FROM, REMOVE_TO, 1);
  assert(painted.canRemove && painted.canClear && painted.covering === null, 'a clear stroke enables Remove without a warning');
  assert(!requestAfter(await t.engineLog(), logOffset, request => request.cmd === 'lama_remove'),
    'painting alone does not start LaMa');
  await textButton(t, SECTION, 'Erase');
  await paintRemoval(t, [.61, .82], [.63, .82], 2);
  await textButton(t, SECTION, 'Add');

  // Successful brushed removal: actual nonblank/changed preview pixels, while
  // the ordinary render, retouch state, history and sidecar stay untouched.
  logOffset = (await t.engineLog()).length;
  await press(t, REMOVE);
  await waitPreview(t, 'brush-preview');
  await ordinaryUnchanged(t, spotted, 'brush preview');
  await assertRetouchUnchanged(t, baseline, 'brush preview', { selection: [false], logOffset, overlay: false });
  assert((await t.driver.observe(sectionState)).status.includes('Preview only, not saved yet. Check the result on the photo.'),
    'the preview-only status is visible');
  assert.equal(await t.driver.observe(() => document.querySelector('.removal-badge')?.textContent.trim()), 'Preview, not saved',
    'the photo itself says the preview is not saved');
  await textButton(t, SECTION, 'Back to selection');
  await until(() => t.driver.observe(selector => !document.querySelector(selector), PREVIEW), 'Back to selection removes the canvas');
  await ordinaryUnchanged(t, spotted, 'Back to selection');
  await assertRetouchUnchanged(t, baseline, 'Back to selection', { selection: [false], logOffset, overlay: false });
  await t.evidence('brush-preview-hidden');

  // Start another real inference and switch photos after lama_remove has been
  // sent but before its release. The old reply must not paint the new photo or
  // reappear when the original photo returns.
  logOffset = (await t.engineLog()).length;
  assert.equal((await t.driver.observe(removalState)).count, 2, 'Back to selection keeps the painted selection');
  await press(t, REMOVE);
  const lama = await until(async () => requestAfter(await t.engineLog(), logOffset,
    request => request.cmd === 'lama_remove'), 'the second lama_remove request', INFERENCE_TIMEOUT);
  assert(Number.isInteger(lama.job), 'the in-flight removal has a job identity');
  assert(!requestAfter(await t.engineLog(), logOffset,
    request => request.cmd === 'export_release' && request.job === lama.job),
  'the stale-reply branch starts before the old inference completes');
  await click(t, `.filmstrip .thumb[title=${JSON.stringify(STALE_PHOTO)}]`);
  await until(async () => openRequest(await t.engineLog(), logOffset, STALE_PHOTO), 'the second photo opens', 60000);
  await settledPhoto(t);
  await openTool(t, 'heal');
  await until(async () => requestAfter(await t.engineLog(), logOffset,
    request => request.cmd === 'export_release' && request.job === lama.job),
  'the invalidated inference releases its old job', INFERENCE_TIMEOUT);
  await settledPhoto(t); // also allows the old promise's React continuation to run
  assert(!await t.driver.observe(selector => !!document.querySelector(selector), PREVIEW),
    'the stale reply never paints the second photo');
  assert.deepEqual((await t.driver.observe(retouchState)).pins, [], 'the second photo gains no spot');
  assert(!(await t.fixtureFiles()).includes(`${STALE_PHOTO}.xmp`), 'the second photo gains no retouch sidecar');
  await t.evidence('stale-reply-second-photo');

  await click(t, `.filmstrip .thumb[title=${JSON.stringify(t.fixture.file)}]`);
  await until(async () => openRequest(await t.engineLog(), logOffset, t.fixture.file), 'the original photo reopens', 60000);
  await ordinaryUnchanged(t, spotted, 'return after stale reply');
  await openTool(t, 'heal');
  assert(!await t.driver.observe(selector => !!document.querySelector(selector), PREVIEW),
    'the stale reply does not reappear on the original photo');
  await assertGenerativeCleared(t, 'another photo clears the painted selection');
  await until(async () => (await t.driver.observe(retouchState)).pins.length === 1, 'the original Heal spot returns');
  await assertRetouchUnchanged(t, baseline, 'return after stale reply',
    { selection: [false], logOffset, historyLabels: false });
  t.measure({ name: 'stale-reply', job: lama.job, imgid: lama.imgid, released: true });
  // Subsequent same-session comparisons use the reopened base-stack labels.
  baseline.state = await t.driver.observe(retouchState);

  // Real SAM object segmentation is accumulated first; the explicit Remove
  // action then sends one LaMa request. Clearing the selection drops this
  // completed preview without changing the retouch itself.
  logOffset = (await t.engineLog()).length;
  await textButton(t, SECTION, 'AI object');
  await armed(t, 'AI object');
  const objectAt = await photoOverlay(t, OBJECT_AT, '.zone-object-box');
  await t.driver.point(objectAt.x, objectAt.y);
  await until(async () => requestAfter(await t.engineLog(), logOffset, request => request.cmd === 'ai_object'),
    'real AI object inference was requested', INFERENCE_TIMEOUT);
  await until(async () => {
    const state = await t.driver.observe(removalState);
    return state.count === 1 && state.canRemove ? state : false;
  }, 'one detected object is pending with an enabled combined Remove action', INFERENCE_TIMEOUT);
  assert(!requestAfter(await t.engineLog(), logOffset, request => request.cmd === 'lama_remove'),
    'object detection alone does not start LaMa');
  await press(t, REMOVE);
  await until(async () => requestAfter(await t.engineLog(), logOffset, request => request.cmd === 'lama_remove'),
    'the explicit AI object Remove action reached lama_remove', INFERENCE_TIMEOUT);
  await waitPreview(t, 'ai-object-preview');
  await ordinaryUnchanged(t, spotted, 'AI object preview');
  await assertRetouchUnchanged(t, baseline, 'AI object preview', { selection: [false], logOffset, overlay: false });
  assert(!(await t.fixtureFiles()).includes(`${t.fixture.file}.dtdata`),
    'AI object removal creates no pixel-mask sidecar');

  // Back keeps the pending vector outline, so Remove can recreate the preview
  // without detecting the object again.
  await textButton(t, SECTION, 'Back to selection');
  await until(() => t.driver.observe(selector => !document.querySelector(selector), PREVIEW),
    'Back to selection removes the AI canvas');
  const retained = await until(async () => {
    const state = await t.driver.observe(removalState);
    return state.count === 1 && state.canRemove ? state : false;
  }, 'Back to selection retains the pending AI object and enables Remove again');
  t.measure({ name: 'ai-object-hide-retains-selection', retained });
  await ordinaryUnchanged(t, spotted, 'AI object Back to selection');
  await press(t, REMOVE);
  await waitPreview(t, 'ai-object-preview-restored');
  await ordinaryUnchanged(t, spotted, 'AI object restored preview');
  await assertRetouchUnchanged(t, baseline, 'AI object restored preview', { selection: [false], logOffset, overlay: false });

  // The selection is locked while its preview shows. Back in the selection, a
  // click on the selected object takes it out without another detection, and
  // Undo puts it back.
  assert(!await t.driver.observe(() => !!document.querySelector('.zone-object-box')), 'the preview takes no object clicks');
  await textButton(t, SECTION, 'Back to selection');
  await until(async () => (await t.driver.observe(removalState)).label === 'Remove 1 object', 'the button counts the object');
  assert((await t.driver.observe(sectionState)).status.some(text => /^1 object selected\. Click more objects/.test(text)),
    'the panel says more objects can be added');
  await t.evidence('ai-object-selected');
  const detections = async () => outgoingRequests((await t.engineLog()).slice(logOffset)).filter(request => request.cmd === 'ai_object').length;
  const detected = await detections();
  const again = await photoOverlay(t, OBJECT_AT, '.zone-object-box');
  await t.driver.point(again.x, again.y);
  await until(async () => (await t.driver.observe(removalState)).count === 0, 'a click on the selected object takes it out');
  assert.equal(await detections(), detected, 'taking an object out runs no detection');
  await pickMenu(t, 'Edit', 'undo');
  await until(async () => (await t.driver.observe(removalState)).count === 1, 'Undo puts the object back');
  await press(t, CLEAR);
  await until(() => t.driver.observe(() => !document.querySelector('[data-removal-shapes]')),
    'Clear selection drops the pending AI object');
  await ordinaryUnchanged(t, spotted, 'AI preview invalidation');
  await assertRetouchUnchanged(t, baseline, 'AI preview invalidation', { selection: [false], logOffset, overlay: false });
  await t.evidence('ai-preview-invalidated');
  await textButton(t, SECTION, 'AI object');
  await until(async () => (await t.driver.observe(sectionState))
    .buttons.some(button => button.text === 'AI object' && !button.on), 'AI object is put away');
  assert(!await t.driver.observe(() => !!document.querySelector('.zone-object-box')), 'putting AI object away removes the object picker');
  assert(!(await t.fixtureFiles()).includes(`${STALE_PHOTO}.dtdata`), 'the stale photo gains no pixel-mask sidecar');

  // Apply a fresh real brush preview. The derivative must reuse the exact
  // retained mask, preserve the source bytes/history, open for editing, and
  // report success through the visible activity summary.
  // Putting AI object away took its hint line out, and the scrolled panel
  // moves down to fill the space: click Brush once it rests.
  await until(async () => {
    const one = await t.driver.observe(inspect, `${SECTION} button`, 'Brush');
    await pause(250);
    const two = await t.driver.observe(inspect, `${SECTION} button`, 'Brush');
    return one && two && one.y === two.y;
  }, 'the panel rests after AI object is put away');
  await textButton(t, SECTION, 'Brush');
  await armed(t, 'Brush');
  await paintRemoval(t, REMOVE_FROM, REMOVE_TO, 1);
  const applyPreviewLog = (await t.engineLog()).length;
  await press(t, REMOVE);
  await waitPreview(t, 'apply-brush-preview');
  const previewRequest = await until(async () => requestAfter(await t.engineLog(), applyPreviewLog,
    request => request.cmd === 'lama_remove'), 'the Apply preview request', INFERENCE_TIMEOUT);
  const derivative = t.fixture.file.replace(/\.jpe?g$/i, '-removed.jpg');
  assert.notEqual(derivative, t.fixture.file, 'the JPEG derivative has a distinct -removed name');
  const sourceHash = await fixtureHash(t, t.fixture.file);
  const sourceSidecar = await sidecar(t);
  const sourceState = { ...await t.driver.observe(retouchState), pins: baseline.state.pins }; // no pins show under the removal brush
  assert(sourceSidecar && sourceState.history.length > 0,
    'Apply starts with a saved source sidecar and nonempty history');

  // Export says that the preview is not part of what it writes, and closing it
  // leaves the preview as it was
  await click(t, 'button[data-tour="export"]');
  const note = await until(() => t.driver.observe(() => {
    const line = document.querySelector('.modal.export .export-removal');
    return line && { text: line.querySelector('span').textContent.trim(), button: line.querySelector('button').textContent.trim(),
                     disabled: line.querySelector('button').disabled };
  }), 'Export notes the unsaved removal', 10000);
  assert(note.text.includes(t.fixture.file) && /leaves it out/.test(note.text), `the note names the photo: ${note.text}`);
  assert.equal(note.button, 'Save enhanced copy');
  assert.equal(note.disabled, false, 'the removal can be saved from Export');
  await t.evidence('export-unsaved-removal');
  await textButton(t, '.modal.export .modal-foot', 'Cancel');
  await until(async () => !await t.driver.observe(() => !!document.querySelector('.modal.export')), 'Export closes');
  assert(await t.driver.observe(selector => !!document.querySelector(selector), PREVIEW), 'the preview is still there');

  const applyLog = (await t.engineLog()).length;
  assert.deepEqual(await t.driver.observe(selector => {
    const section = document.querySelector(selector);
    return section.querySelector('.heal-copy')?.innerText.trim().split(/\n+/);
  }, SECTION), [`Creates ${derivative}.`, 'Your original is unchanged.'], 'the panel names the file it will create');
  await textButton(t, SECTION, 'Save enhanced copy');
  await until(async () => {
    const state = await t.driver.observe(sectionState);
    return state?.busy && state.buttons.some(button => button.text === 'Saving…' && button.disabled) && state;
  }, 'Apply paints its busy status before waiting for the engine', 10000);
  const applyRequest = await until(async () => requestAfter(await t.engineLog(), applyLog,
    request => request.cmd === 'lama_apply'), 'the real lama_apply request', 60000);
  assert.equal(applyRequest.imgid, previewRequest.imgid, 'Apply uses the previewed source imgid');
  assert.deepEqual(applyRequest.mask, previewRequest.mask,
    'Apply reuses the exact retained preview mask, not a recomputed selection');
  assert(Number.isInteger(applyRequest.request) && applyRequest.request > 0,
    'Apply carries its preview generation identity');
  assert(applyRequest.target.endsWith(`/${derivative}`),
    `Apply targets ${derivative}: ${applyRequest.target}`);

  const expectedSummary = `Generative remove saved ${derivative}`;
  const summary = await until(async () => {
    const status = await t.driver.observe(applySummary);
    if (status?.failed) throw new Error(`Apply failed in the activity summary: ${status.text}`);
    return status?.text === expectedSummary && !status.failed ? status : false;
  }, `the visible success summary: ${expectedSummary}`, APPLY_TIMEOUT);
  assert.equal(summary.text, expectedSummary, 'Apply reports the created derivative name');
  await until(async () => {
    const files = await t.fixtureFiles();
    return files.includes(derivative) && files.includes(`${derivative}.xmp`) && files;
  }, 'the derivative and its sidecar exist', 60000);
  assert.equal(await fixtureHash(t, t.fixture.file), sourceHash,
    'Apply leaves the source JPEG bytes unchanged');
  assert.equal(await sidecar(t), sourceSidecar,
    'Apply leaves the source sidecar bytes unchanged');
  const derivativeHash = await fixtureHash(t, derivative);
  assert.notEqual(derivativeHash, sourceHash, 'the derivative is a real new JPEG, not a copy of the source bytes');
  assert(await sidecar(t, derivative), 'the derivative has a readable saved-history sidecar');
  assert(!(await t.fixtureFiles()).some(file => file.startsWith('.immage-remove-')),
    'Apply leaves no hidden reservation or temporary file');

  // The fresh profile's default Open generated photos behavior opens the new
  // derivative. Its spots, pins and History rows must survive the import.
  await until(async () => (await t.driver.observe(activeIdentity))?.title === derivative,
    'the generated derivative opens automatically', 60000);
  const derivativePhoto = await settledPhoto(t);
  await openTool(t, 'heal');
  assert((await t.driver.observe(sectionState)).status.includes(`Saved in ${derivative}`),
    'the panel says which file the removal was saved in');
  const derivativeState = await t.driver.observe(retouchState);
  assert.deepEqual(derivativeState.spots, sourceState.spots,
    'the derivative keeps the source Heal spot list');
  assertPinsUnchanged(derivativeState.pins, sourceState.pins, 'the derivative keeps the source Heal geometry');
  assert.deepEqual(historyIdentity(derivativeState.history), historyIdentity(sourceState.history),
    'the derivative keeps the complete visible History stack');
  t.measure({ name: 'generative-apply', source: t.fixture.file, derivative,
    sourceSha256: sourceHash, derivativeSha256: derivativeHash,
    job: applyRequest.job, imgid: applyRequest.imgid, request: applyRequest.request,
    maskCells: applyRequest.mask.width * applyRequest.mask.height,
    historyRows: derivativeState.history.length });
  await t.evidence('generative-apply-derivative');

  // Prove the inherited edit stack is still editable, without overwriting
  // either JPEG. A real Exposure drag changes only the derivative's render.
  await openTool(t, 'adjust');
  const exposure = await reveal(t, EXPOSURE);
  const beforeExposure = +(await t.driver.observe(inspect, EXPOSURE)).value;
  const targetExposure = Math.max(exposure.min, Math.min(exposure.max, beforeExposure + 1));
  assert.notEqual(targetExposure, beforeExposure, 'the derivative Exposure control has room for a real edit');
  const exposureAt = value => ({
    x: exposure.bounds.x + 8 + (exposure.bounds.width - 16) * (value - exposure.min) / (exposure.max - exposure.min),
    y: exposure.y,
  });
  await t.driver.drag(exposureAt(beforeExposure), exposureAt(targetExposure));
  await until(async () => Math.abs(+(await t.driver.observe(inspect, EXPOSURE)).value - targetExposure) < .11,
    'the derivative receives a real Exposure edit');
  const editedDerivative = await settledPhoto(t, photo => photo.hash !== derivativePhoto.hash);
  assert.notEqual(editedDerivative.hash, derivativePhoto.hash,
    'the inherited derivative render changes after the new Exposure edit');
  assert.equal(await fixtureHash(t, derivative), derivativeHash,
    'editing the derivative does not overwrite its JPEG pixels');
  assert.equal(await fixtureHash(t, t.fixture.file), sourceHash,
    'editing the derivative still leaves the source JPEG unchanged');
  assert.equal(await sidecar(t), sourceSidecar,
    'editing the derivative still leaves the source sidecar unchanged');
  await openTool(t, 'heal');
  const editedState = await t.driver.observe(retouchState);
  assert.deepEqual(editedState.spots, sourceState.spots,
    'the inherited Heal spots remain present after editing the derivative');
  assertPinsUnchanged(editedState.pins, sourceState.pins, 'the inherited Heal geometry remains editable');
  await t.evidence('generative-apply-edited');
}

export async function generativeRemoveVirtualCopy(t) {
  // This solo case starts a fresh app/engine process. Establish its own real
  // retouch and saved sidecar rather than inheriting the original case's AI work.
  await openHistory(t);
  await openTool(t, 'heal');
  await textButton(t, '.heal-mode', 'Heal');
  assert.deepEqual((await t.driver.observe(retouchState)).pins, [], 'the isolated photo starts without Heal spots');
  const unspotted = await settledPhoto(t);
  const size = await reveal(t, '[data-control-id="spot_size"] input[type="range"]');
  const sizeAt = value => ({
    x: size.bounds.x + 8 + (size.bounds.width - 16) * (value - size.min) / (size.max - size.min), y: size.y,
  });
  await t.driver.drag(sizeAt(+size.value), sizeAt(12));
  await until(async () => Math.abs(+(await t.driver.observe(inspectSize)) - 12) < .11, '12% Heal brush size');
  const brushAt = await photoOverlay(t, BRUSH_AT);
  const spotLog = (await t.engineLog()).length;
  await t.driver.point(brushAt.x, brushAt.y);
  await until(async () => (await t.driver.observe(retouchState)).pins.length === 1, 'one normal Heal spot');
  const spotted = await settledPhoto(t, photo => photo.hash !== unspotted.hash);
  assert.notEqual(spotted.hash, unspotted.hash, 'the ordinary Heal spot really changes the render');
  await t.evidence('virtual-copy-normal-heal-spot');
  const saved = await savedSidecar(t, spotLog);
  assert(saved, 'the virtual-copy source has a saved Heal sidecar');
  const state = await t.driver.observe(retouchState);
  assert(state.history.length > 0, 'baseline History is nonempty, so preservation cannot pass vacuously');
  assert.deepEqual(state.selection, [true], 'the new normal Heal spot is selected');
  await textButton(t, SECTION, 'Brush');
  await armed(t, 'Brush');
  await paintRemoval(t, REMOVE_FROM, REMOVE_TO, 1);

  // Virtual copies share a path but not an imgid. A completed preview from the
  // source must not paint on the copy or reappear when the source returns.
  const sourcePreviewLog = (await t.engineLog()).length;
  await press(t, REMOVE);
  await waitPreview(t, 'virtual-copy-source-preview');
  const sourceIdentity = await t.driver.observe(activeIdentity);
  assert(sourceIdentity && Number.isInteger(sourceIdentity.imgid), 'the source has an imgid identity');
  assert(sourceIdentity.imgid > 0, 'the active filmstrip thumb supplies the real source imgid, not the initial -1 sentinel');
  // A fresh engine can record the launch open with imgid=-1 before the active
  // filmstrip identity exists. Its copied path is still the exact source path.
  const sourceOpen = outgoingRequests(await t.engineLog()).filter(request =>
    request.cmd === 'open' && typeof request.path === 'string' && request.path.endsWith(`/${t.fixture.file}`)
      && (request.imgid === -1 || request.imgid === sourceIdentity.imgid)).at(-1);
  assert(sourceOpen, 'the source open request is retained with its exact copied path');
  const copyLog = (await t.engineLog()).length;
  await pickMenu(t, 'Photo', 'virtual-copy');
  const copyOpen = await until(async () => requestAfter(await t.engineLog(), copyLog, request =>
    request.cmd === 'open' && request.imgid !== sourceIdentity.imgid && request.path === sourceOpen.path),
  'the virtual copy opens the same path with a new imgid', 60000);
  assert.equal(copyOpen.path, sourceOpen.path, 'the virtual copy really shares the source path');
  assert.notEqual(copyOpen.imgid, sourceIdentity.imgid, 'the virtual copy has a different imgid');
  const copyIdentity = { imgid: copyOpen.imgid, title: sourceIdentity.title };
  await waitIdentityOpen(t, copyIdentity, copyLog, sourceOpen.path);
  const activeCopy = await t.driver.observe(activeIdentity);
  assert(activeCopy && activeCopy.imgid === copyIdentity.imgid, 'the copy is the active imgid');
  assert.equal(activeCopy.title, sourceIdentity.title, 'the copy has the same filename as the source');
  await assertGenerativeCleared(t, 'completed preview switches to the virtual copy');
  await t.evidence('virtual-copy-b-no-source-preview');
  t.measure({ name: 'virtual-copy-identities', source: sourceIdentity, copy: activeCopy,
    samePath: copyOpen.path === sourceOpen.path });

  const sourceReturnLog = (await t.engineLog()).length;
  await openIdentity(t, sourceIdentity, sourceReturnLog, sourceOpen.path);
  await assertGenerativeCleared(t, 'completed preview does not reappear on the source');
  await t.evidence('virtual-copy-source-return');

  // Give the copy a different real edit, then switch during AI inference. The
  // new imgid must clear busy/armed state immediately; the old job still
  // releases, and its reply must not paint either copy.
  const copyEditLog = (await t.engineLog()).length;
  await openIdentity(t, copyIdentity, copyEditLog, sourceOpen.path);
  await openTool(t, 'adjust');
  const exposure = await reveal(t, EXPOSURE);
  const beforeExposure = +(await t.driver.observe(inspect, EXPOSURE)).value;
  const targetExposure = Math.max(exposure.min, Math.min(exposure.max, beforeExposure + 1));
  const exposureAt = value => ({
    x: exposure.bounds.x + 8 + (exposure.bounds.width - 16) * (value - exposure.min) / (exposure.max - exposure.min),
    y: exposure.y,
  });
  await t.driver.drag(exposureAt(beforeExposure), exposureAt(targetExposure));
  await until(async () => Math.abs(+(await t.driver.observe(inspect, EXPOSURE)).value - targetExposure) < .11,
    'the virtual copy receives a different Exposure edit');
  await settledPhoto(t);
  await openTool(t, 'heal');

  const aiLog = (await t.engineLog()).length;
  await textButton(t, SECTION, 'AI object');
  await armed(t, 'AI object');
  const aiObjectAt = await photoOverlay(t, OBJECT_AT, '.zone-object-box');
  await t.driver.point(aiObjectAt.x, aiObjectAt.y);
  await until(async () => {
    const state = await t.driver.observe(removalState);
    return state.count === 1 && state.canRemove ? state : false;
  }, 'the copy has one pending AI object', INFERENCE_TIMEOUT);
  assert(!requestAfter(await t.engineLog(), aiLog, request => request.cmd === 'lama_remove'),
    'the copy detection waits for the explicit Remove action');
  await press(t, REMOVE);
  const copyLama = await until(async () => requestAfter(await t.engineLog(), aiLog,
    request => request.cmd === 'lama_remove'), 'the copy AI removal reaches LaMa', INFERENCE_TIMEOUT);
  assert(Number.isInteger(copyLama.job), 'the copy AI removal has a job identity');
  assert(!requestAfter(await t.engineLog(), aiLog,
    request => request.cmd === 'export_release' && request.job === copyLama.job),
  'the copy AI inference is still in flight before the source switch');
  const sourceSwitchLog = (await t.engineLog()).length;
  await openIdentity(t, sourceIdentity, sourceSwitchLog, sourceOpen.path);
  await assertGenerativeCleared(t, 'in-flight AI switches from copy to source');
  await t.evidence('virtual-copy-source-in-flight-reset');
  await until(async () => requestAfter(await t.engineLog(), aiLog,
    request => request.cmd === 'export_release' && request.job === copyLama.job),
  'the invalidated copy AI job releases', INFERENCE_TIMEOUT);
  await settledPhoto(t);
  await assertGenerativeCleared(t, 'the invalidated copy AI reply stays off the source');

  const copyReturnLog = (await t.engineLog()).length;
  await openIdentity(t, copyIdentity, copyReturnLog, sourceOpen.path);
  await assertGenerativeCleared(t, 'the invalidated copy AI reply stays off the copy');
  await t.evidence('virtual-copy-b-in-flight-reset');
  const sourceFinalLog = (await t.engineLog()).length;
  await openIdentity(t, sourceIdentity, sourceFinalLog, sourceOpen.path);
  await assertGenerativeCleared(t, 'the source is clean after both virtual-copy switches');
  t.measure({ name: 'virtual-copy-in-flight', job: copyLama.job,
    sourceImgid: sourceIdentity.imgid, copyImgid: copyIdentity.imgid,
    beforeExposure, targetExposure });
}

// Kept as a function so the WebDriver observer contains no Node closure.
function inspectSize() {
  return document.querySelector('[data-control-id="spot_size"] input[type="range"]')?.value;
}
