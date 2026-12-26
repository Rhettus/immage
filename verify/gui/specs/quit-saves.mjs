// SPDX-License-Identifier: GPL-3.0-or-later
// Quitting keeps the last edit. Ctrl+Q straight after an edit, before its save is due, and with another photo still
// opening; a photo that cannot be saved asks (Keep Immage open, then Quit anyway); and Immage killed, which on Linux
// leaves the engine the time to save. Each time the app ends by itself and is started again on the same photo.
import assert from 'node:assert/strict';
import { copyFile, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { until, pause } from '../support/webdriver.mjs';
import { click, rangeSelector, reveal } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import * as read from '../support/observations.mjs';
import { settledPhoto } from './smoke.mjs';

const RIGHT = '\uE014', CTRL = '\uE009', ESCAPE = '\uE00C';
const dialog = 'dialog[data-quit="failed"][open]';
export const quitSecond = file => `quit-second${extname(file)}`;

const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const exposure = async t => (await t.driver.observe(read.exposure))?.value;
const thumb = file => `.filmstrip .thumb[title=${JSON.stringify(file)}]`;
const active = t => t.driver.observe(() => document.querySelector('.filmstrip .thumb.active')?.title ?? null);
const sidecar = (t, file) => readFile(join(t.fixtureDir, `${file}.xmp`), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });

async function opened(t, file) {
  await settledPhoto(t);
  // recorded, not required: a start with a photo can leave the filmstrip without its highlight, which is a bug of its
  // own. The exact Exposure tells the photo, as the other one has no edit
  const marked = await until(async () => await active(t) === file, 'the highlight', 10000).then(() => true, () => false);
  if (!marked) t.measure({ name: 'no-highlight', file });
  // the guide comes at every start of a new profile
  if (await has(t, '.tour')) {
    await t.driver.keys(ESCAPE);
    await until(async () => !await has(t, '.tour'), 'the guide closed');
  }
  await panel(t, 'basic');
}
// the slider has the keyboard first, so that nothing slow is left between the edit and what follows it
async function edit(t, steps) {
  for (let i = 0; i < steps; i++) await t.driver.keys(RIGHT);
}
async function toSlider(t) {
  const at = await reveal(t, rangeSelector('exposure'));
  await t.driver.point(at.x, at.y);
  // the click itself may have moved it: that is saved before the edit under test
  await pause(2500);
}
// one step: of several in one display frame the slider can miss some, which is no matter of quitting
const EDIT = [RIGHT];
const QUIT = [CTRL, 'q'];
// the app may be gone before the driver has answered
const quit = t => t.driver.chord(...QUIT).catch(() => {});

// `act`: a step of Exposure and what ends the app, close enough together that no save is due between them
async function endsAndKeeps(t, name, file, act) {
  await toSlider(t);
  const before = await sidecar(t, file), from = await exposure(t);
  let started, after;
  await t.restart(async () => {
    after = await sidecar(t, file);
    t.measure({ name: `${name}-ended`, ms: Date.now() - started });
    // the next start writes a new one
    await copyFile(t.runtimeFile('engine.log'), join(t.caseDir, `${name}-engine.log`));
  }, { quit: async app => { started = Date.now(); await act(app); } });
  await opened(t, file);
  const kept = await exposure(t);
  t.measure({ name, from, kept });
  assert.notEqual(after, before, 'the sidecar was written on the way out');
  assert(Math.abs(kept - from - 0.01) < 1e-6, `Exposure ${from}, one step up, is ${kept} after a restart`);
  await t.evidence(name);
}

export async function quitSaves(t) {
  const a = t.fixture.file, b = quitSecond(a);
  await opened(t, a);

  await endsAndKeeps(t, 'quit-after-edit', a, () => t.driver.burst({ keys: EDIT, chord: QUIT }));

  await endsAndKeeps(t, 'quit-while-opening', a, async () => {
    const at = await t.driver.observe(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, thumb(b));
    await t.driver.burst({ keys: EDIT, at, chord: QUIT });
  });

  // sent to the engine, and not saved: killed while the page still waits for its answer
  await endsAndKeeps(t, 'killed', a, async app => {
    const sent = t.driver.burst({ keys: EDIT });
    await pause(400);
    await app.kill();
    await sent;
  });

  // a photo that cannot be saved
  await toSlider(t);
  const kept = await sidecar(t, a);
  await t.fixturesWritable(false);
  try {
    await edit(t, 3);
    const edited = await exposure(t);
    await quit(t);
    await until(() => has(t, dialog), 'the question before quitting', 30000);
    const said = await t.driver.observe(s => { const d = document.querySelector(s), r = d.getBoundingClientRect();
      return { text: d.textContent, focus: document.activeElement?.textContent, inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
               fits: d.scrollWidth <= d.clientWidth }; }, dialog);
    t.measure({ name: 'question', ...said });
    assert(said.text.includes(a), 'the question names the photo');
    assert(said.inside && said.fits, 'the question is on screen without overflow');
    assert.equal(said.focus, 'Keep Immage open', 'Keep is the choice Enter takes');
    await t.evidence('quit-question');
    await click(t, `${dialog} .modal-foot button:not(.danger)`);
    await until(async () => !await has(t, 'dialog[data-quit]'), 'the question closes');
    await pause(1500);
    assert.equal(await exposure(t), edited, 'the photo and its edit are still there');
    const at = await reveal(t, rangeSelector('exposure'));
    await t.driver.point(at.x, at.y);
    await edit(t, 2);
    await settledPhoto(t);
    await t.evidence('quit-kept-open');

    // and it can be asked again
    await t.restart(async () => {
      assert.equal(await sidecar(t, a), kept, 'the sidecar from before is unchanged');
      await t.fixturesWritable(true);
    }, { quit: async () => {
      await quit(t);
      await until(() => has(t, dialog), 'the question again', 30000);
      // a click within half a second of the question is taken for the second half of a double click
      await pause(700);
      await click(t, `${dialog} .modal-foot button.danger`).catch(() => {});
    } });
  } finally {
    await t.fixturesWritable(true);
  }
  await opened(t, a);
  await t.evidence('quit-anyway');
}
