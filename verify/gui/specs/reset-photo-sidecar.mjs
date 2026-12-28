// SPDX-License-Identifier: GPL-3.0-or-later
// Reset Adjustments (formerly Reset Photo) in the Library grid and the photo's sidecar (#143): a reset removes a sidecar that holds only the edit
// and what Preferences adds to edited photos (run.mjs seeds a copyright, a creator and a keyword), keeps one with a
// rating, and "Also delete the sidecar" removes that too. Undo brings back the edit, the metadata and the sidecar.
//
// The slider moves before the first right-click: WebKitWebDriver can leave later left-button drags without their
// press after one (webdriver.mjs rightClick).
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect, rangeSelector, reveal, undoRedo } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

export const RESET_KEYWORD = 'edited in immage';
export const RESET_META = { rights: '(c) {year} Reset Tester', creator: 'Reset Tester' };

const dialog = 'dialog.reset-photos-dialog[open]';
const box = `${dialog} input[aria-describedby="reset-photos-sidecar"]`;
const note = `${dialog} #reset-photos-sidecar`;
const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const text = (t, selector) => t.driver.observe(s => document.querySelector(s)?.textContent.trim() ?? null, selector);

export async function resetPhotoSidecar(t) {
  const photo = join(t.fixtureDir, t.fixture.file), xmp = `${photo}.xmp`;
  const cell = '.filmstrip.grid .thumb[data-imgid]';
  const original = await readFile(photo);
  const sidecar = () => readFile(xmp, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
  const holds = async (what, label) => until(async () => {
    const s = await sidecar();
    return s !== null && what.every(w => w instanceof RegExp ? w.test(s) : s.includes(w)) && s;
  }, label, 30000);
  const gone = async label => {
    await until(async () => await sidecar() === null, label, 30000);
    await pause(3000);   // anything that would write it again has had its turn
    assert.equal(await sidecar(), null, `${label}, and stays so`);
  };
  const idle = () => until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid .thumb[data-imgid].busy')), 'grid idle');
  // Ctrl+Z or Ctrl+Shift+Z, with what the app says of it: a message fades before a failure's screenshot
  const step = async which => {
    await undoRedo(t, which);
    const said = new Set();
    for (let i = 0; i < 12; i++) {
      for (const line of await t.driver.observe(() => [...document.querySelectorAll('[class*="status"], [role="status"], [role="alert"]')]
        .map(e => e.textContent.trim()).filter(x => x && x.length < 300))) said.add(line);
      await pause(200);
    }
    t.measure({ name: which, said: [...said] });
  };
  const edited = ['darktable:operation="exposure"', 'Reset Tester', RESET_KEYWORD];

  const openDialog = async () => {
    await idle();
    const c = await reveal(t, cell);
    await t.driver.rightClick(c.x, c.y);
    await until(() => has(t, '.context-menu'), 'the photo menu');
    // Reset Adjustments is in the menu's Adjustments submenu, which opens on hover
    const p = await reveal(t, '.context-menu .has-sub > button', 'Adjustments');
    await t.driver.move(p.x, p.y);
    await until(() => t.driver.observe(() => [...document.querySelectorAll('.context-menu.submenu')]
      .some(e => getComputedStyle(e).display !== 'none')), 'the Adjustments submenu');
    const b = await reveal(t, '.context-menu.submenu button', 'Reset Adjustments');
    await t.driver.point(b.x, b.y);
    await until(() => has(t, dialog), 'the Reset photo dialog');
  };
  const reset = async () => {
    await click(t, `${dialog} button.danger`);
    await until(async () => !await has(t, dialog), 'the dialog closes');
  };

  await panel(t, 'basic');
  await settledPhoto(t);
  const at = await reveal(t, rangeSelector('exposure'));
  await t.driver.point(at.x, at.y);
  for (let i = 0; i < 5; i++) await t.driver.keys('\uE014');
  await holds(edited, "the edit is saved with Preferences' copyright and keyword");
  await t.driver.keys('g');
  await until(() => has(t, cell), 'grid view');
  await pause(1500);

  // a. the sidecar holds the edit and what Preferences added: a plain reset removes it
  await openDialog();
  const first = await t.driver.observe(inspect, box);
  assert(first && !first.disabled, 'the sidecar choice is offered');
  assert.equal(await t.driver.observe(s => document.querySelector(s).checked, box), false, 'and is off');
  assert.match(await text(t, note), /are kept/);
  const plain = await t.driver.observe(s => { const r = document.querySelector(s).getBoundingClientRect(); return { width: r.width, height: r.height }; }, dialog);
  await t.evidence('reset-a-dialog');
  await reset();
  await gone('a reset removes the sidecar');
  await t.evidence('reset-a-done');
  await step('undo');
  await holds(edited, 'undo writes the sidecar again');

  // b. a rating keeps the sidecar through a plain reset
  await idle();
  const c = await reveal(t, cell);
  await t.driver.move(c.x, c.y);
  await t.driver.keys('4');
  await holds([...edited, /xmp:Rating="4"/], 'the rating is saved');
  await openDialog();
  await reset();
  const kept = await until(async () => { const s = await sidecar(); return s && !s.includes('darktable:operation="exposure"') && s; }, 'the edit is gone');
  assert.match(kept, /xmp:Rating="4"/, 'the rating keeps the sidecar');
  await step('undo');
  await holds([...edited, /xmp:Rating="4"/], 'undo restores the edit beside the rating');

  // c. Also delete the sidecar
  await openDialog();
  await click(t, box);
  await until(() => t.driver.observe(s => document.querySelector(s).checked, box), 'the choice is checked');
  assert.match(await text(t, note), /are deleted/);
  const checked = await t.driver.observe(s => { const r = document.querySelector(s).getBoundingClientRect();
    return { width: r.width, height: r.height, fits: document.querySelector(s).scrollWidth <= document.querySelector(s).clientWidth }; }, dialog);
  t.measure({ name: 'dialog', plain, checked });
  assert(checked.fits, 'the dialog has no sideways overflow');
  await t.evidence('reset-c-dialog');
  await reset();
  await gone('the reset deletes the sidecar with its rating');
  await t.evidence('reset-c-done');
  await step('undo');
  await holds([...edited, /xmp:Rating="4"/], 'undo restores the edit, the rating and the sidecar');
  await t.evidence('reset-c-undone');
  await step('redo');
  await gone('redo deletes the sidecar again');

  // d. the choice is off again the next time
  await step('undo');
  await holds([...edited, /xmp:Rating="4"/], 'undo once more');
  await openDialog();
  assert.equal(await t.driver.observe(s => document.querySelector(s).checked, box), false, 'the choice is not remembered');
  await click(t, `${dialog} .modal-foot button:first-child`);
  await until(async () => !await has(t, dialog), 'Cancel closes the dialog');
  assert((await sidecar())?.includes('xmp:Rating="4"'), 'Cancel changes nothing');
  assert((await readFile(photo)).equals(original), `${basename(photo)} itself is unchanged`);
  assert((await stat(photo)).size > 0);
}
