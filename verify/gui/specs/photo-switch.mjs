// SPDX-License-Identifier: GPL-3.0-or-later
// Leaving a photo, and the photo the grid hides. photo-switch: an edit that cannot be saved asks before another photo
// opens (Stay keeps the photo and its edit, Leave opens the other), and a turn made just before a switch is saved with
// its photo. grid-hidden-photo: Rotate in the grid turns the selected photo and not the one open under the grid, and
// Delete Rejected keeps a file whose virtual copy is not rejected. That delete must end without its question, which is a
// native dialog this suite cannot reach, so the only photo rejected is the one that has to stay.
//
// The right clicks come last: WebKitWebDriver can leave later left-button drags without their press after one.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { until, pause } from '../support/webdriver.mjs';
import { click, rangeSelector, reveal } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import * as read from '../support/observations.mjs';
import { settledPhoto } from './smoke.mjs';

const RIGHT = '\uE014', CTRL = '\uE009';
const dialog = 'dialog[data-unsaved-photo][open]';
const FLIP = 'darktable:operation="flip"';
export const secondPhoto = file => `switch-second${extname(file)}`;

const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const exposure = async t => (await t.driver.observe(read.exposure))?.value;
const thumb = file => `.filmstrip .thumb[title=${JSON.stringify(file)}]`;
const active = t => t.driver.observe(() => document.querySelector('.filmstrip .thumb.active')?.title ?? null);
const sidecar = (t, file) => readFile(join(t.fixtureDir, `${file}.xmp`), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
const flips = text => (text ?? '').split(FLIP).length - 1;

async function setExposure(t, steps) {
  await panel(t, 'basic');
  const at = await reveal(t, rangeSelector('exposure'));
  await t.driver.point(at.x, at.y);
  const before = await exposure(t);
  for (let i = 0; i < steps; i++) await t.driver.keys(RIGHT);
  let last = await exposure(t);
  await until(async () => {
    await pause(150);
    const now = await exposure(t);
    const settled = now !== before && now === last;
    last = now;
    return settled;
  }, 'exposure settled', 5000);
  return last;
}
// the edit is on disk and no later write is on its way
async function saved(t, file, before) {
  let last = await until(async () => { const s = await sidecar(t, file); return s && s !== before && s; }, `${file} saved`, 15000);
  for (let same = 0; same < 3;) { await pause(500); const now = await sidecar(t, file); same = now === last ? same + 1 : 0; last = now; }
  return last;
}
async function opened(t, file) {
  await until(async () => await active(t) === file, `${file} open`, 30000);
  return settledPhoto(t);
}

export async function photoSwitch(t) {
  const a = t.fixture.file, b = secondPhoto(a);
  await opened(t, a);
  const none = await sidecar(t, a);
  await setExposure(t, 5);
  const kept = await saved(t, a, none);

  await t.fixturesWritable(false);
  let edited;
  try {
    edited = await setExposure(t, 15);
    await click(t, thumb(b));
    await until(() => has(t, dialog), 'the question before the switch', 30000);
    const said = await t.driver.observe(s => { const d = document.querySelector(s), r = d.getBoundingClientRect();
      return { text: d.textContent, focus: document.activeElement?.textContent, inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
               fits: d.scrollWidth <= d.clientWidth }; }, dialog);
    t.measure({ name: 'question', ...said });
    assert(said.text.includes(a), 'the question names the photo');
    assert(said.inside && said.fits, 'the question is on screen without overflow');
    assert.equal(said.focus, 'Stay on this photo', 'Stay is the choice Enter takes');
    await t.evidence('switch-question');
    await click(t, `${dialog} .modal-foot button:not(.danger)`);
    await until(async () => !await has(t, dialog), 'the question closes');
    await pause(1500);
    assert.equal(await active(t), a, 'Stay keeps the photo open');
    assert.equal(await exposure(t), edited, 'and its edit');
    await settledPhoto(t);
    // still in use: the slider moves on
    const more = await setExposure(t, 20);
    assert(more > edited, `Exposure ${more} after ${edited}`);
    await t.evidence('switch-stayed');

    await click(t, thumb(b));
    await until(() => has(t, dialog), 'the question again', 30000);
    await click(t, `${dialog} .modal-foot button.danger`);
    await opened(t, b);
    assert.equal(await sidecar(t, a), kept, 'the sidecar from before is unchanged');
    await t.evidence('switch-left');
  } finally {
    await t.fixturesWritable(true);
  }

  // a turn, and the next photo asked for at once
  const before = flips(await sidecar(t, b));
  const at = await reveal(t, thumb(a));
  await t.driver.chord(CTRL, ']');
  await t.driver.point(at.x, at.y);
  await opened(t, a);
  const turned = await until(async () => { const s = await sidecar(t, b); return flips(s) > before && s; }, 'the turn is saved with the photo it was made on', 15000);
  t.measure({ name: 'turn', before, after: flips(turned) });
  assert.equal(flips(await sidecar(t, a)), flips(kept), 'and not with the one opened');
  await t.evidence('switch-after-turn');
}

export async function gridHiddenPhoto(t) {
  const a = t.fixture.file, b = secondPhoto(a);
  const cell = file => `.filmstrip.grid .thumb[title=${JSON.stringify(file)}]`;
  const idle = () => until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid .thumb[data-imgid].busy')), 'grid idle', 30000);
  await opened(t, a);
  const none = await sidecar(t, a);
  await setExposure(t, 5);
  const open = await saved(t, a, none);
  await t.driver.keys('g');
  await until(() => has(t, cell(b)), 'grid view');
  await pause(1500);

  await click(t, cell(b));
  await until(() => t.driver.observe(s => document.querySelector(s)?.matches('.active, .selected'), cell(b)), `${b} selected`);
  await t.driver.chord(CTRL, ']');
  await until(async () => flips(await sidecar(t, b)) > 0, 'the selected photo is turned', 30000);
  await idle();
  await pause(2000);
  assert.equal(await sidecar(t, a), open, 'the photo open under the grid is not changed');
  await t.evidence('grid-turned');

  // a virtual copy, not rejected, keeps the file of its rejected original
  const c = await reveal(t, cell(a));
  const imgid = await t.driver.observe(s => document.querySelector(s).dataset.imgid, cell(a));
  const count = () => t.driver.observe(() => document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]').length);
  const cells = await count();
  await t.driver.rightClick(c.x, c.y);
  await until(() => has(t, '.context-menu'), 'the photo menu');
  let item = await reveal(t, '.context-menu button', 'Create Virtual Copy');
  await t.driver.point(item.x, item.y);
  await until(async () => await count() === cells + 1, 'the virtual copy in the grid', 30000);
  await idle();
  const original = `.filmstrip.grid .thumb[data-imgid="${imgid}"]`;
  let o = await reveal(t, original);
  await t.driver.point(o.x, o.y);
  await pause(500);
  await t.driver.keys('x');
  await until(async () => /xmp:Rating="-1"|darktable:.*reject/i.test(await sidecar(t, a) ?? ''), 'the original is rejected', 15000);
  const files = (await t.fixtureFiles()).sort();
  o = await reveal(t, original);
  await t.driver.rightClick(o.x, o.y);
  await until(() => has(t, '.context-menu'), 'the photo menu');
  item = await reveal(t, '.context-menu button', 'Delete Rejected Photo…');
  await t.driver.point(item.x, item.y);
  const note = await until(() => t.driver.observe(name => [...document.querySelectorAll('[class*="status"], [role="status"], [role="alert"]')]
    .map(e => e.textContent.trim()).find(x => x.length < 400 && x.includes('Kept') && x.includes(name)) ?? null, a), 'the message names the file that was kept', 15000);
  t.measure({ name: 'kept', note, files });
  assert.match(note, /virtual copy 1/);
  await t.evidence('grid-kept');
  assert.deepEqual((await t.fixtureFiles()).sort(), files, 'no file is gone');
  assert.equal(await count(), cells + 1, 'both versions are still in the grid');
}
