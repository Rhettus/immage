// SPDX-License-Identifier: GPL-3.0-or-later
// History snapshots: take one, compare it with the edit (its name on the Before side, its picture unchanged while
// the edit changes), cycle and leave the layouts, rename, restore with undo and redo, keep it across photos,
// delete it. Its name is never written to the sidecar.
//
// The row menu is opened from its button, not by right click: WebKitWebDriver can leave later left-button drags
// without their press after one (webdriver.mjs rightClick).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { until, pause } from '../support/webdriver.mjs';
import { click, rangeSelector, reveal, undoRedo } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import * as read from '../support/observations.mjs';
import { settledPhoto } from './smoke.mjs';

const history = '.panel.history';
const take = `${history} .panel-action[aria-label="Take snapshot"]`;
const rows = `${history} .snapshot-list li[data-snapshot]`;
const main = `${rows} .snapshot-main`;
const more = `${rows} .snapshot-more`;
const label = '.split-label.left';
const RIGHT = '\uE014', ENTER = '\uE007', ESCAPE = '\uE00C';
const NAME = 'Kept look 7';

// read only: the Before layer's canvas at 64 x 64
function beforePixels() {
  const canvas = document.querySelector('.before-clip canvas');
  if (!canvas || !canvas.width || !canvas.height) return null;
  const copy = document.createElement('canvas'); copy.width = 64; copy.height = 64;
  const context = copy.getContext('2d'); context.drawImage(canvas, 0, 0, 64, 64);
  const rgba = context.getImageData(0, 0, 64, 64).data;
  let alpha = 0;
  for (let i = 3; i < rgba.length; i += 4) alpha += rgba[i];
  return alpha / 4096 < 250 ? null : { width: canvas.width, height: canvas.height, rgba: Array.from(rgba) };
}
const error = (a, b) => a.rgba.reduce((sum, v, i) => sum + (i % 4 === 3 ? 0 : Math.abs(v - b.rgba[i])), 0) / (64 * 64 * 3);

export async function snapshots(t) {
  const has = selector => t.driver.observe(s => !!document.querySelector(s), selector);
  const textOf = selector => t.driver.observe(s => document.querySelector(s)?.textContent.trim() ?? null, selector);
  const names = () => t.driver.observe(s => [...document.querySelectorAll(`${s} .name`)].map(e => e.textContent), rows);
  const pressed = () => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') ?? null, main);
  const exposure = async () => (await t.driver.observe(read.exposure))?.value;
  const before = () => until(() => t.driver.observe(beforePixels), 'the snapshot on the Before side', 60000);
  // the slider's middle, then `steps` to the right
  const setExposure = async steps => {
    const at = await reveal(t, rangeSelector('exposure'));
    await t.driver.point(at.x, at.y);
    for (let i = 0; i < steps; i++) await t.driver.keys(RIGHT);
    await pause(1500);   // saved, and a step of its own
    return exposure();
  };
  const choose = async action => {
    await click(t, more);
    const item = `[data-snapshot-action="${action}"]`;
    await until(() => has(item), `the ${action} menu item`);
    await click(t, item);
  };
  const open = async file => {
    await click(t, `.filmstrip .thumb[title=${JSON.stringify(file)}]`);
    await until(() => t.driver.observe(f => document.querySelector('.filmstrip .thumb.active')?.title === f, file), `${file} open`);
    await settledPhoto(t);
  };

  await panel(t, 'basic');
  if (!await has(`${history} .history-list`)) await click(t, `${history} > .panel-title`);
  await until(() => has(`${history} .history-list`), 'the History card');
  const original = await settledPhoto(t);
  assert.equal(await has(`${history} .snapshots`), false, 'no Snapshots block before the first');

  const first = await setExposure(5);
  const atFirst = await settledPhoto(t, p => p.hash !== original.hash);
  await click(t, take);
  await until(async () => (await names()).length === 1, 'the snapshot row', 60000);
  const [stepName] = await names();
  assert(stepName, 'the snapshot has a name');

  const second = await setExposure(12);
  assert(second > first, `Exposure ${second} after ${first}`);
  const atSecond = await settledPhoto(t, p => error(p, atFirst) > 1);

  await click(t, main);
  await until(() => has('.before-clip.side'), 'the side by side view');
  assert.equal(await textOf(label), stepName, 'the Before side is labeled with the snapshot');
  assert.equal(await pressed(), 'true');
  const shown = await before();
  const edit = await settledPhoto(t);
  t.measure({ name: 'compare', toSnapshot: error(shown, atFirst), toEdit: error(shown, edit), edits: error(atFirst, atSecond) });
  assert(error(shown, edit) > 1, 'the Before canvas differs from the edit');
  assert(error(shown, atFirst) < error(shown, atSecond), 'the Before canvas is the edit as taken');
  await t.evidence('snapshot-compare');

  const third = await setExposure(20);
  assert(third > second, `Exposure ${third} after ${second}`);
  const changed = await settledPhoto(t, p => error(p, edit) > 1);
  assert(await has('.before-clip.side'), 'editing keeps the comparison');
  assert(error(await before(), shown) < 0.5, "the snapshot's picture stays");
  t.measure({ name: 'edit-while-comparing', edited: error(changed, edit) });
  await t.evidence('snapshot-compare-edited');

  await t.driver.keys('y');
  await until(() => has('.before-clip.vsplit'), 'Y cycles to the vertical split');
  assert.equal(await textOf(label), stepName);
  assert(error(await before(), shown) < 0.5, 'the snapshot stays in the split');
  await t.evidence('snapshot-compare-split');
  await t.driver.keys(ESCAPE);
  await until(async () => !await has('.before-clip'), 'Esc ends the comparison');
  assert.equal(await pressed(), 'false');

  await choose('rename');
  await until(() => has(`${history} .snapshots .name-edit`), 'the name field');
  await t.driver.keys(...NAME, ENTER);
  await until(async () => (await names())[0] === NAME, 'renamed');

  await choose('restore');
  await until(async () => await exposure() === first, `Restore: Exposure ${first}`, 60000);
  await settledPhoto(t, p => error(p, atFirst) < 1);
  await t.evidence('snapshot-restored');
  await undoRedo(t, 'undo');
  await until(async () => await exposure() === third, `Undo: Exposure ${third}`, 60000);
  await settledPhoto(t, p => error(p, changed) < 1);
  await undoRedo(t, 'redo');
  await until(async () => await exposure() === first, `Redo: Exposure ${first}`, 60000);
  await settledPhoto(t, p => error(p, atFirst) < 1);
  assert.deepEqual(await names(), [NAME], 'the list survives restore, undo and redo');

  await open(`snapshots-second${extname(t.fixture.file)}`);
  assert.deepEqual(await names(), [], "another photo's list is empty");
  await open(t.fixture.file);
  await until(async () => (await names()).join() === NAME, 'the snapshot comes back with its photo');
  await click(t, main);
  await until(() => has('.before-clip'), 'it still compares');
  assert.equal(await textOf(label), NAME);
  await before();
  await choose('delete');
  await until(async () => !await has(`${history} .snapshots`), 'deleted');
  await until(async () => !await has('.before-clip'), 'deleting the compared one ends the comparison');

  const xmp = await readFile(`${join(t.fixtureDir, t.fixture.file)}.xmp`, 'utf8');
  assert(!xmp.includes(NAME), 'the sidecar never holds the name');
}
