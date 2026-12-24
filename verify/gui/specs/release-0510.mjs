// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// 0.51.0 Library features: the grid's Transform submenu (686d1bbb, 1c757362), batch
// metadata (511a42c9, f43f7104; every text field since #144), batch Location set/remove
// with shared/Mixed coordinates (60629203), the Collections right-click menu (af22be3f)
// and Crop no longer swallowing the grid's rating keys (20a8009d). The cases run in
// English, which the isolated profile defaults to. They have not been run yet.
import assert from 'node:assert/strict';
import { click, reveal, inspect } from '../support/controls.mjs';
import { Blocked, textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { category, openFind, setupSavedFilters } from './find.mjs';
import { settledPhoto } from './smoke.mjs';

const ESC = '', ENTER = '', BACKSPACE = '', CONTROL = '', SHIFT = '';
const GRID = '.filmstrip.grid';
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const thumb = title => `${GRID} .thumb[data-imgid][title=${JSON.stringify(title)}]`;

// copies the runner makes beside the fixture, by case
export const release0510Fixtures = {
  'grid-transform': ['tf-1', 'tf-2', 'tf-3'],
  'batch-metadata': ['bm-1', 'bm-2', 'bm-3'],
  'crop-rating-keys': ['cr-1', 'cr-2', 'cr-3'],
};

async function enterGrid(t, count) {
  await until(() => t.driver.observe((s, n) => document.querySelectorAll(s).length >= n, '.filmstrip .thumb[data-imgid]', count),
    `${count} photos listed`, 120000);
  if (!await present(t, GRID)) await t.driver.keys('g');
  await until(() => present(t, GRID), 'Library grid');
  await pause(1200);
}
const titles = t => t.driver.observe(s => [...document.querySelectorAll(s)].map(e => e.title), `${GRID} .thumb[data-imgid]`);
// a tile is marked `selected` only in a selection of two or more (Filmstrip.tsx);
// one selected photo is the `active` one
const selected = t => t.driver.observe(s => {
  const all = [...document.querySelectorAll(s)], many = all.filter(e => e.classList.contains('selected'));
  return (many.length ? many : all.filter(e => e.classList.contains('active'))).map(e => e.title);
}, `${GRID} .thumb[data-imgid]`);
// the copies' titles in grid order (the runner names them with the fixture's extension)
async function named(t, stems) {
  const all = await titles(t);
  const found = stems.map(stem => all.find(n => n.startsWith(`${stem}.`)));
  if (found.some(n => !n)) throw new Blocked(`the grid does not list the ${stems.join(', ')} copies: ${all}`);
  return found;
}
async function selectOnly(t, title) {
  const c = await reveal(t, thumb(title));
  await t.driver.point(c.x, c.y);
  await until(async () => JSON.stringify(await selected(t)) === JSON.stringify([title]), `only ${title} selected`);
}
// click the first, Shift-click the second (they sit next to each other in name order)
async function selectPair(t, first, second) {
  const a = await reveal(t, thumb(first));
  await t.driver.point(a.x, a.y);
  const b = await reveal(t, thumb(second));
  await t.driver.modifiedPoint(SHIFT, b.x, b.y);
  await until(async () => {
    const now = await selected(t);
    return now.length === 2 && now.includes(first) && now.includes(second);
  }, `${first} and ${second} selected`);
}

// ---- Grid: Transform submenu --------------------------------------------------

// a small fingerprint of a grid thumbnail's drawn picture: its size and an 8x8 luminance grid
const fingerprint = (title) => {
  const c = [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].find(e => e.title === title)?.querySelector('.thumb-image canvas');
  if (!c || !c.width || !c.height) return null;
  const o = document.createElement('canvas');
  o.width = 8; o.height = 8;
  const x = o.getContext('2d', { willReadFrequently: true });
  x.drawImage(c, 0, 0, 8, 8);
  const d = x.getImageData(0, 0, 8, 8).data, g = [];
  for (let i = 0; i < 64; i++) g.push((d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3);
  return { w: c.width, h: c.height, g };
};
const read = (t, title) => t.driver.observe(fingerprint, title);
const distance = (a, b) => a.g.reduce((s, v, i) => s + Math.abs(v - b.g[i]), 0) / a.g.length;
const differs = (a, b) => a.w !== b.w || a.h !== b.h || distance(a, b) >= 4;
const nearest = (cur, list) => list.map(s => (cur.w !== s.w || cur.h !== s.h ? 1000 : 0) + distance(cur, s))
  .reduce((best, d, i, all) => d < all[best] ? i : best, 0);

async function transform(t, menuTitle, label) {
  const c = await reveal(t, thumb(menuTitle));
  await t.driver.rightClick(c.x, c.y);
  await until(() => present(t, '.context-menu'), 'the photo menu');
  const p = await reveal(t, '.context-menu .has-sub > button', 'Transform');
  await t.driver.move(p.x, p.y);
  await until(() => t.driver.observe(() => [...document.querySelectorAll('.context-menu.submenu')]
    .some(e => getComputedStyle(e).display !== 'none')), 'Transform submenu');
  const rows = await t.driver.observe(() => [...document.querySelectorAll('.context-menu.submenu button')]
    .filter(b => b.offsetParent !== null).map(b => b.textContent.trim()));
  assert.deepEqual(rows, ['Rotate Clockwise', 'Rotate Counter-Clockwise', 'Flip Horizontal', 'Flip Vertical'], 'Transform rows');
  await textButton(t, '.context-menu.submenu', label);
  await until(async () => !await present(t, '.context-menu'), 'menu closed after choosing');
}

export async function gridTransform(t) {
  if (!t.fixtureDir) throw new Blocked('no fixture folder');
  await enterGrid(t, 4);
  const [a, b, c] = await named(t, release0510Fixtures['grid-transform']);
  await selectPair(t, a, b);
  assert(!(await selected(t)).includes(c), 'the third copy is not selected');
  const start = { a: await until(() => read(t, a), `${a} thumbnail drawn`, 60000), b: await until(() => read(t, b), `${b} thumbnail drawn`, 60000) };
  const control = await until(() => read(t, c), `${c} thumbnail drawn`, 60000);
  await t.evidence('grid-transform-before');

  // each step: the whole selection turns, and the thumbnails keep refreshing (1c757362). The
  // next step waits for the thumbnails: a transform that is still running ignores a new one
  const history = { a: [start.a], b: [start.b] };
  const step = async (label, what) => {
    await transform(t, b, label);
    for (const k of ['a', 'b']) {
      const previous = history[k].at(-1);
      const title = k === 'a' ? a : b;
      const now = await until(async () => { const s = await read(t, title); return s && differs(previous, s) ? s : false; },
        `${title} thumbnail changes after ${what}`, 90000);
      history[k].push(now);
    }
    assert(!differs(control, await read(t, c)), `the unselected ${c} is unchanged after ${what}`);
    assert.deepEqual((await selected(t)).sort(), [a, b].sort(), `the selection survives ${what}`);
  };
  await step('Rotate Clockwise', 'the first rotation');
  const s1 = history.a[1];
  if (start.a.w !== start.a.h) assert.equal(s1.w > s1.h, start.a.w < start.a.h, 'a quarter turn swaps landscape and portrait');
  await t.evidence('grid-transform-rotated-once');
  await step('Rotate Clockwise', 'the second rotation');
  for (const k of ['a', 'b']) assert(differs(history[k][0], history[k][2]), `${k}: a half turn is not the original picture`);
  await t.evidence('grid-transform-rotated-twice');
  await step('Flip Horizontal', 'the flip');
  await t.evidence('grid-transform-flipped');

  // the reverse steps bring each thumbnail back through the same pictures
  await step('Flip Horizontal', 'the flip back');
  await step('Rotate Counter-Clockwise', 'the first turn back');
  await step('Rotate Counter-Clockwise', 'the second turn back');
  for (const k of ['a', 'b']) {
    const h = history[k];
    assert.equal(nearest(h[4], h.slice(0, 4)), 2, `${k}: the flip back returns the half-turned picture`);
    assert.equal(nearest(h[5], h.slice(0, 4)), 1, `${k}: the first turn back returns the quarter-turned picture`);
    assert.equal(nearest(h[6], h.slice(0, 4)), 0, `${k}: the second turn back returns the original picture`);
  }
  assert(!differs(control, await read(t, c)), `${c} was never changed`);
  await t.evidence('grid-transform-restored');
  t.measure({ name: 'grid-transform', steps: history.a.length });
}

// ---- Metadata: Caption and Lens for the selected photos -------------------------

const FIELD = label => `.metadata input.field[aria-label=${JSON.stringify(label)}]`;
const fieldValue = (t, label) => t.driver.observe(s => document.querySelector(s)?.value ?? null, FIELD(label));
async function openMetadata(t) {
  if (!await present(t, '.metadata .meta-grid')) await click(t, '.metadata .panel-title');
  await until(() => present(t, '.metadata .meta-grid'), 'Metadata card open');
}
const enabledField = (t, label) => until(async () => await present(t, FIELD(label))
  && !(await t.driver.observe(inspect, FIELD(label)))?.disabled, `${label} field enabled`, 30000);
async function replaceText(t, label, text) {
  await enabledField(t, label);
  await click(t, FIELD(label));
  await t.driver.chord(CONTROL, 'a');
  if (text) await t.driver.keys(...text); else await t.driver.keys(BACKSPACE);
  await until(async () => await fieldValue(t, label) === text, `${label} field reads ${JSON.stringify(text)}`);
}
// the field's value for one photo selected alone, once its text has loaded
async function valueFor(t, title, label, expected) {
  await selectOnly(t, title);
  await enabledField(t, label);
  if (expected !== undefined) await until(async () => await fieldValue(t, label) === expected, `${title}: ${label} reads ${JSON.stringify(expected)}`);
  return fieldValue(t, label);
}

const mixedPlaceholder = (t, label) => t.driver.observe(s => document.querySelector(s)?.placeholder ?? null, FIELD(label));
const banner = t => t.driver.observe(() => document.querySelector('.metadata .meta-batch')?.textContent.trim() ?? null);
const BATCH_DIALOG = 'dialog.batch-metadata-dialog[open]';
async function confirmBatchDialog(t, { action = 'Apply', skipConfirmation = false } = {}) {
  await until(() => present(t, BATCH_DIALOG), 'Batch metadata confirmation open');
  if (skipConfirmation) {
    const check = `${BATCH_DIALOG} input[type="checkbox"]`;
    await click(t, check);
    await until(async () => (await t.driver.observe(inspect, check))?.checked === true, "Don't ask again ticked");
  }
  await textButton(t, BATCH_DIALOG, action);
  await until(async () => !await present(t, BATCH_DIALOG), 'Batch metadata confirmation closed');
}

export async function batchMetadata(t) {
  if (!t.fixtureDir) throw new Blocked('no fixture folder');
  await enterGrid(t, 4);
  const [a, b, c] = await named(t, release0510Fixtures['batch-metadata']);
  await openMetadata(t);
  const lens0 = await valueFor(t, c, 'Lens');
  const caption0 = await valueFor(t, c, 'Caption');
  assert.equal(await banner(t), null, 'one photo selected shows no Editing line');

  // two photos selected: text and lens fields confirm first, then write to both on Enter or blur, no Apply button
  await selectPair(t, a, b);
  await enabledField(t, 'Caption');
  const batchCaption0 = await fieldValue(t, 'Caption');
  await until(async () => await banner(t) === 'Editing 2 photos', 'the Editing 2 photos line');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.metadata .meta-text-control .btn').length), 0, 'no Apply to selected button');

  // canceling the confirmation reverts the input without writing
  await replaceText(t, 'Caption', 'Canceled caption');
  await t.driver.keys(ENTER);
  await confirmBatchDialog(t, { action: 'Cancel' });
  await until(async () => await fieldValue(t, 'Caption') === batchCaption0, 'Cancel reverts Caption');

  // confirming applies the change; checking "Don't ask again" skips subsequent confirmations
  await replaceText(t, 'Caption', 'Batch caption');
  await t.driver.keys(ENTER);
  await confirmBatchDialog(t, { action: 'Apply' });

  // ---- Location: shared coordinates, Mixed, and batch set/remove through the same confirmation (60629203) ----
  // Inserted before the Title step saves the "Don't ask again" setting, so the
  // location writes below go through the real batch confirmation dialog.
  const LOC = '.location-editor input.field[id^="coordinates-"]';
  const locValue = () => t.driver.observe(s => document.querySelector(s)?.value ?? null, LOC);
  const locPlaceholder = () => t.driver.observe(s => document.querySelector(s)?.placeholder ?? null, LOC);
  const locLoaded = () => until(async () => {
    const el = await t.driver.observe(inspect, LOC);
    return el && !el.disabled;
  }, 'Location field loaded', 30000);
  // read the location of one photo selected alone, once its value has loaded
  const locFor = async (title, expected) => {
    await selectOnly(t, title);
    await locLoaded();
    if (expected !== undefined) await until(async () => await locValue() === expected,
      `${title}: Location reads ${JSON.stringify(expected)}`);
    return locValue();
  };

  // the pair is still selected from the Caption step; the Location Apply button names the count
  await locLoaded();
  const locApplyLabel = await t.driver.observe(() => {
    const btn = [...document.querySelectorAll('.location-actions .btn')].find(b => b.textContent.includes('Apply'));
    return btn?.textContent.trim() ?? null;
  });
  assert.equal(locApplyLabel, 'Apply to 2 photos', 'the batch Location Apply button names the count');

  // set a shared location on both photos through the confirmation flow
  await click(t, LOC);
  await t.driver.keys(...'51.5074, -0.1278');
  await textButton(t, '.location-actions', 'Apply to 2 photos');
  await confirmBatchDialog(t, { action: 'Apply' });
  await until(async () => await locValue() === '51.5074, -0.1278', 'the shared location is shown for the pair');
  await t.evidence('batch-metadata-location-set');

  // each photo carries the location when selected alone
  assert.equal(await locFor(a, '51.5074, -0.1278'), '51.5074, -0.1278', `${a} shows the shared location`);
  assert.equal(await locFor(b, '51.5074, -0.1278'), '51.5074, -0.1278', `${b} shows the shared location`);

  // give one photo a different location alone (single photo: no batch confirmation)
  await selectOnly(t, a);
  await locLoaded();
  await click(t, LOC);
  await t.driver.chord(CONTROL, 'a');
  await t.driver.keys(...'48.8566, 2.3522');
  await textButton(t, '.location-actions', 'Apply');
  await until(async () => await locValue() === '48.8566, 2.3522', `${a} shows its own location`);
  assert.equal(await present(t, BATCH_DIALOG), false, 'a single-photo Location edit asks no confirmation');

  // the pair now differs: the field is empty with a Mixed placeholder
  await selectPair(t, a, b);
  await locLoaded();
  await until(async () => await locPlaceholder() === 'Mixed', 'Location reads Mixed for the differing pair');
  assert.equal(await locValue(), '', 'a mixed Location field is empty');
  await t.evidence('batch-metadata-location-mixed');

  // remove the location from both through the confirmation flow (Clear, since the value is empty)
  await textButton(t, '.location-actions', 'Remove location');
  await confirmBatchDialog(t, { action: 'Clear' });
  assert.equal(await locFor(a, ''), '', `${a} location removed`);
  assert.equal(await locFor(b, ''), '', `${b} location removed`);
  await t.evidence('batch-metadata-location-removed');

  // back to the pair for the Title step
  await selectPair(t, a, b);
  await replaceText(t, 'Title', 'Batch title');
  await click(t, FIELD('Creator')); // clicking away commits the Title
  await confirmBatchDialog(t, { action: 'Apply', skipConfirmation: true });
  await t.evidence('batch-metadata-title-blur');
  await replaceText(t, 'Lens', 'Batch Lens 35mm');
  await t.driver.keys(ENTER);
  assert.equal(await present(t, BATCH_DIALOG), false, "Don't ask again suppresses later confirmations");
  await pause(1500);

  // each edited photo shows all three; the third shows none
  for (const title of [a, b]) {
    await valueFor(t, title, 'Caption', 'Batch caption');
    assert.equal(await fieldValue(t, 'Title'), 'Batch title', `${title} shows the Title`);
    assert.equal(await fieldValue(t, 'Lens'), 'Batch Lens 35mm', `${title} shows the Lens name`);
  }
  assert.equal(await valueFor(t, c, 'Caption', caption0), caption0, `${c} keeps its own Caption`);
  assert.equal(await fieldValue(t, 'Lens'), lens0, `${c} keeps its own Lens`);
  await t.evidence('batch-metadata-unselected');

  // differing values show empty with a Mixed placeholder; clicking through them writes nothing
  await valueFor(t, a, 'Creator');
  await replaceText(t, 'Creator', 'Creator A');
  await t.driver.keys(ENTER);
  await selectPair(t, a, b);
  await until(async () => await mixedPlaceholder(t, 'Creator') === 'Mixed', 'Creator reads Mixed');
  assert.equal(await fieldValue(t, 'Creator'), '', 'a mixed field is empty');
  await click(t, FIELD('Creator'));
  await click(t, FIELD('Title')); // focus out of the untouched field
  await pause(1000);
  assert.equal(await valueFor(t, a, 'Creator', 'Creator A'), 'Creator A', 'an untouched mixed field keeps each photo\'s value');
  await selectPair(t, a, b);
  await replaceText(t, 'Creator', 'Creator Both');
  await t.driver.keys(ENTER);
  assert.equal(await valueFor(t, b, 'Creator', 'Creator Both'), 'Creator Both', 'typing in a mixed field writes it to both');

  // one photo alone: Lens edits commit on Enter, persist across selections, and clearing restores the first value
  await valueFor(t, c, 'Lens', lens0);
  await replaceText(t, 'Lens', 'Solo Lens 85mm');
  await t.driver.keys(ENTER);
  await valueFor(t, a, 'Lens', 'Batch Lens 35mm');
  assert.equal(await valueFor(t, c, 'Lens', 'Solo Lens 85mm'), 'Solo Lens 85mm', 'the single-photo Lens edit persists after selecting another photo and back');
  await replaceText(t, 'Lens', '');
  await t.driver.keys(ENTER);
  await until(async () => await fieldValue(t, 'Lens') === lens0, `clearing the Lens field restores ${JSON.stringify(lens0)}`);

  // leave the two copies as found
  await selectPair(t, a, b);
  for (const label of ['Caption', 'Title', 'Creator', 'Lens']) {
    await replaceText(t, label, '');
    await t.driver.keys(ENTER);
  }
  await pause(1500);
  await valueFor(t, a, 'Caption', caption0);
  t.measure({ name: 'batch-metadata', lens0, caption0 });
}

// ---- Collections: the saved filter's right-click menu --------------------------------

const ROWS = '.saved-filter-rows';
const rowName = i => `${ROWS} > li:nth-child(${i}) .saved-filter-name`;
const readRows = t => t.driver.observe(() => [...document.querySelectorAll('.saved-filter-rows .saved-filter-label')].map(e => e.textContent));
const expectRows = (t, expected, message) => until(async () => JSON.stringify(await readRows(t)) === JSON.stringify(expected),
  `${message} (wanted ${expected})`);
const menuRows = t => t.driver.observe(() => [...document.querySelectorAll('.saved-filter-menu button')].map(b => ({ name: b.textContent.trim(), disabled: b.disabled })));
async function openRowMenu(t, i) {
  const r = await reveal(t, rowName(i));
  await t.driver.rightClick(r.x, r.y);
  await until(() => present(t, '.saved-filter-menu'), `the menu of row ${i}`);
  return menuRows(t);
}
const pickMenu = async (t, label) => {
  await textButton(t, '.saved-filter-menu', label);
  await until(async () => !await present(t, '.saved-filter-menu'), `${label} closes the menu`);
};

export async function collectionsMenu(t) {
  await setupSavedFilters(t, true);
  const title = '.saved-filters-panel .panel-title';
  await until(() => present(t, title), 'Collections title');
  if (!await present(t, ROWS)) await click(t, title);
  await until(() => present(t, ROWS), 'Collections rows');
  await expectRows(t, ['Find test', 'Second filter'], 'the two saved filters');

  // the first row: Move up is off, Move down is on; Escape closes the menu and returns focus to the row
  let items = await openRowMenu(t, 1);
  assert.deepEqual(items.map(i => i.name), ['Rename', 'Update from current Find', 'Move up', 'Move down', 'Delete'], 'menu items in order');
  assert.equal(items.find(i => i.name === 'Move up').disabled, true, 'the first row cannot move up');
  assert.equal(items.find(i => i.name === 'Move down').disabled, false, 'the first row can move down');
  await t.evidence('collections-menu');
  await t.driver.keys(ESC);
  await until(async () => !await present(t, '.saved-filter-menu'), 'Escape closes the menu');
  await until(() => t.driver.observe(() => document.activeElement?.title === 'Find test'), 'focus returns to the row');

  // Move down, then the last row: Move down is off, Move up puts it back
  await openRowMenu(t, 1);
  await pickMenu(t, 'Move down');
  await expectRows(t, ['Second filter', 'Find test'], 'Move down swaps the rows');
  items = await openRowMenu(t, 2);
  assert.equal(items.find(i => i.name === 'Move down').disabled, true, 'the last row cannot move down');
  await pickMenu(t, 'Move up');
  await expectRows(t, ['Find test', 'Second filter'], 'Move up swaps them back');
  await t.evidence('collections-menu-moved');

  // Rename types a new name into the row
  await openRowMenu(t, 1);
  await pickMenu(t, 'Rename');
  await until(() => present(t, '.saved-filter-input'), 'the rename field');
  await t.driver.chord(CONTROL, 'a');
  await t.driver.keys(...'Menu renamed', ENTER);
  await expectRows(t, ['Menu renamed', 'Second filter'], 'Rename commits on Enter');

  // Update from current Find: apply the second filter, change Find to 5 stars, update, clear, apply again
  await click(t, rowName(2));
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', rowName(2)), 'Second filter applied');
  await openFind(t);
  // the saved filter's 4+ stars reach Find after the row shows applied; a 5
  // chosen before that is overwritten
  await until(() => t.driver.observe(() => [...document.querySelectorAll('.find-pop .fr-row.on .fr-sum')].some(e => e.textContent.includes('4'))), 'Find on the saved 4 stars');
  await category(t, 'Rating & flags');
  await click(t, '.find-pop .fe-stars button[aria-label="5 stars and up"]');
  const onFive = () => t.driver.observe(() => [...document.querySelectorAll('.find-pop .fr-row.on .fr-sum')].some(e => e.textContent.includes('5')));
  await until(onFive, 'Find on 5 stars');
  await pause(500);
  assert(await onFive(), 'Find stays on 5 stars');
  items = await openRowMenu(t, 2);
  assert.equal(items.find(i => i.name === 'Update from current Find').disabled, false, 'Update is on once Find differs from the filter');
  await t.evidence('collections-menu-update');
  await pickMenu(t, 'Update from current Find');
  await click(t, '.find-pop .find-clear');
  await until(() => t.driver.observe(() => ![...document.querySelectorAll('.find-pop .fr-row.on')].length), 'Find cleared');
  await click(t, rowName(2));
  await until(() => t.driver.observe(() => [...document.querySelectorAll('.find-pop .fr-row.on .fr-sum')].some(e => e.textContent.includes('5'))),
    'the updated filter brings back 5 stars');
  await click(t, '.find-pop .find-clear');

  // the delete cross shows only while the pointer is on the row
  const away = await reveal(t, '.saved-filters-panel .panel-title');
  await t.driver.move(away.x, away.y);
  const hiddenAway = await t.driver.observe(s => getComputedStyle(document.querySelector(s)).visibility, `${ROWS} > li:nth-child(1) .saved-filter-delete`);
  assert.equal(hiddenAway, 'hidden', `the delete cross is hidden while the pointer is elsewhere`);
  const over = await reveal(t, rowName(1));
  await t.driver.move(over.x, over.y);
  await until(async () => await t.driver.observe(s => getComputedStyle(document.querySelector(s)).visibility, `${ROWS} > li:nth-child(1) .saved-filter-delete`) === 'visible',
    'the delete cross shows on hover');

  // Delete from the menu asks first; Cancel keeps it, Delete removes it
  const dialog = 'dialog.saved-filter-confirm[open]';
  await openRowMenu(t, 1);
  await pickMenu(t, 'Delete');
  await until(() => present(t, dialog), 'delete confirmation');
  assert((await t.driver.observe(s => document.querySelector(s).textContent, dialog)).includes('Menu renamed'), 'the confirmation names the filter');
  await t.evidence('collections-menu-delete');
  await textButton(t, dialog, 'Cancel');
  await until(async () => !await present(t, dialog), 'Cancel closes the confirmation');
  await expectRows(t, ['Menu renamed', 'Second filter'], 'Cancel keeps both filters');
  await openRowMenu(t, 1);
  await pickMenu(t, 'Delete');
  await until(() => present(t, dialog), 'delete confirmation again');
  await textButton(t, dialog, 'Delete');
  await expectRows(t, ['Second filter'], 'Delete removes the filter');
  await t.evidence('collections-menu-deleted');
  t.measure({ name: 'collections-menu' });
}

// ---- Crop does not swallow the grid's rating keys ---------------------------------

const stars = (t, title) => t.driver.observe((s, n) => [...document.querySelectorAll(s)].find(e => e.title === n)
  ?.querySelectorAll('.thumb-stars button.on').length ?? -1, `${GRID} .thumb[data-imgid]`, title);

export async function cropRatingKeys(t) {
  if (!t.fixtureDir) throw new Blocked('no fixture folder');
  // a case before may have left the Library grid open, where Crop is off
  if (await present(t, GRID)) { await t.driver.keys('g'); await until(async () => !await present(t, GRID), 'back in the editor first'); }
  await settledPhoto(t);
  await click(t, 'button[data-tour="crop"]');
  await until(() => present(t, '.crop-overlay'), 'the crop overlay');
  await t.evidence('crop-rating-keys-cropping');
  // the Library button and G are off while cropping; opening a folder in
  // Folders is what shows the Grid then (20a8009d finishes Crop on that)
  const folderRow = `.folder-row[data-folder-path=${JSON.stringify(t.fixtureDir)}]`;
  if (!await present(t, folderRow)) await click(t, '.folders-panel .panel-title, [data-panel="folders"] .panel-title').catch(() => {});
  await click(t, folderRow);
  await until(() => present(t, GRID), 'Library grid');
  await pause(1200);
  const [target] = await named(t, release0510Fixtures['crop-rating-keys'].slice(0, 1));
  assert(!await present(t, '.crop-overlay'), 'the crop overlay is gone in the grid');
  await selectOnly(t, target);
  if (await stars(t, target) !== 0) throw new Blocked(`${target} already has a rating`);
  // 1 to 5: every key rates the selected photo
  for (const n of [1, 2, 3, 4, 5]) {
    await t.driver.keys(String(n));
    await until(async () => await stars(t, target) === n, `key ${n} gives ${n} stars`);
  }
  await t.evidence('crop-rating-keys-rated');
  await t.driver.keys('0');
  await until(async () => await stars(t, target) === 0, 'key 0 clears the rating');
  const order = await titles(t);
  assert.ok(order.length >= 3, 'the grid has a middle photo');
  const [previous, middle, next] = order;
  const tile = await reveal(t, thumb(middle));
  await t.driver.point(tile.x, tile.y, 2);
  await until(async () => !await present(t, GRID), 'double-click opens the middle photo for editing');
  const active = '.filmstrip:not(.grid) .thumb.active';
  const activeTitle = () => t.driver.observe(s => document.querySelector(s)?.title ?? null, active);
  await until(async () => await activeTitle() === middle, 'middle photo is open');
  await settledPhoto(t);
  await t.driver.keys('');
  await until(async () => await activeTitle() === next, 'Right opens the next photo from the middle');
  await settledPhoto(t);
  await t.driver.keys('');
  await until(async () => await activeTitle() === middle, 'Left opens the middle photo again');
  await settledPhoto(t);
  await t.driver.keys('');
  await until(async () => await activeTitle() === previous, 'Left opens the preceding photo');
  await settledPhoto(t);
  const editStars = () => t.driver.observe(s =>
    document.querySelector(s)?.querySelectorAll('.thumb-stars button.on').length ?? -1, active);
  // the bottom bar's stars; -1 while its buttons are disabled
  const barStars = () => t.driver.observe(() => {
    const all = [...document.querySelectorAll('.mark-selection .mark-star')];
    return !all.length || all.some(b => b.disabled) ? -1 : all.filter(b => b.classList.contains('on')).length;
  });
  for (const n of [1, 2, 3, 4, 5]) {
    await t.driver.keys(String(n));
    await until(async () => await editStars() === n, `editor key ${n} gives ${n} stars`);
    await until(async () => await barStars() === n, `the bottom bar shows ${n} stars`);
  }
  await click(t, 'button[data-tour="crop"]');
  await until(() => present(t, '.crop-overlay'), 'Crop is active in the editor');
  await t.driver.keys('2');
  await until(async () => await editStars() === 2, '2 rates the open photo while cropping');
  await t.driver.keys('0');
  await until(async () => await editStars() === 0, '0 clears the rating while cropping');
  await textButton(t, '.crop-buttons', 'Cancel');
  await enterGrid(t, 3);
  await t.driver.chord(CONTROL, 'a');
  await t.driver.keys('3');
  await until(async () => await stars(t, middle) === 3 && await stars(t, next) === 3, 'the test photos have three stars');
  await openFind(t);
  await category(t, 'Rating & flags');
  await click(t, '.find-pop .fe-stars button[aria-label="3 stars and up"]');
  const filteredTile = await reveal(t, thumb(middle));
  await t.driver.point(filteredTile.x, filteredTile.y, 2);
  await until(async () => !await present(t, GRID) && await activeTitle() === middle, 'open the middle filtered photo');
  await settledPhoto(t);
  await t.driver.keys('2');
  await until(async () => await activeTitle() === null, 'the open photo drops out of the filtered strip');
  await until(async () => await barStars() === 2, 'the bottom bar shows the filtered-out photo\'s 2 stars');
  await t.driver.keys('3');
  await until(async () => await activeTitle() === middle && await editStars() === 3, '3 rates the open photo even while it is filtered out');
  await until(async () => await barStars() === 3, 'the bottom bar shows 3 stars once the photo is listed again');
  await t.driver.keys('2');
  await until(async () => await activeTitle() === null, 'the open photo is filtered out again');
  await t.driver.keys('');
  await until(async () => await activeTitle() === next, 'Right steps from the filtered-out photo to its next neighbor');
  await settledPhoto(t);
  await enterGrid(t, 3);
  await openFind(t);
  await click(t, '.find-pop .find-clear');
  t.measure({ name: 'crop-rating-keys', previous, middle, next });
}
