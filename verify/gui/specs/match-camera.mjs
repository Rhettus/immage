// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Profile > Match Camera: the look comes from the camera's JPEG, the sliders
// stay, and undo, redo and another profile behave as with any profile. then
// Preferences' starting profile matches a photo opened for the first time
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, inspect, rangeSelector, reveal, undoRedo } from '../support/controls.mjs';
import { Blocked, choose, expandSections, panel, textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';
import { secondPhoto } from './photo-switch.mjs';

const MENU = '[data-control-id="profile"] select';
const DEFAULT_MENU = '.prefs [data-pref-label="Profile"] select';
const MATCH = 20, AGX_DEFAULT = 0;
const SLIDERS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'saturation'];
const RIGHT = '\uE014';

const profile = async t => +(await t.driver.observe(inspect, MENU)).value;
const sliders = t => t.driver.observe(ids => Object.fromEntries(ids.map(id =>
  [id, document.querySelector(`[data-control-id="${id}"] input[type=range]`)?.value ?? null])), SLIDERS);
const status = t => t.driver.observe(() => document.querySelector('.status')?.textContent ?? '');
async function basic(t) {
  await expandSections(t, await panel(t, 'basic'));
  await until(() => t.driver.observe(s => !!document.querySelector(s), MENU), 'Basic Profile menu');
}

export async function matchCamera(t) {
  if (!t.fixture.raw) throw new Blocked('Match Camera needs a RAW photo with a camera JPEG');
  await settledPhoto(t);
  await basic(t);
  const start = await sliders(t), plain = await settledPhoto(t);
  assert(SLIDERS.every(id => start[id] !== null), `Basic sliders shown: ${JSON.stringify(start)}`);
  assert.equal(await profile(t), AGX_DEFAULT, 'a new RAW starts on AgX Default');
  await t.evidence('match-before');

  // the menu takes the profile once the photo is fitted
  await choose(t, MENU, MATCH);
  await until(async () => (await status(t)).includes("Matched the camera's JPEG"), 'the status says it matched', 15000);
  const matched = await settledPhoto(t, p => p.hash !== plain.hash);
  assert.deepEqual(await sliders(t), start, 'the sliders stay');
  await t.evidence('match-after');

  await undoRedo(t, 'undo');
  await until(async () => await profile(t) === AGX_DEFAULT, 'undo brings AgX Default back');
  assert.equal((await settledPhoto(t, p => p.hash !== matched.hash)).hash, plain.hash, 'undo restores the picture');
  await undoRedo(t, 'redo');
  await until(async () => await profile(t) === MATCH, 'redo matches again');
  assert.equal((await settledPhoto(t, p => p.hash !== plain.hash)).hash, matched.hash, 'redo restores the match');

  // a slider moves from the match, and keeps its value under another profile
  const at = await reveal(t, rangeSelector('exposure'));
  await t.driver.point(at.x, at.y);
  await t.driver.keys(...Array(6).fill(RIGHT));
  const edited = await settledPhoto(t, p => p.hash !== matched.hash), moved = await sliders(t);
  assert.notEqual(moved.exposure, start.exposure, 'Exposure moved');
  assert.equal(await profile(t), MATCH, 'an edit keeps Match Camera');
  await reveal(t, MENU);
  await choose(t, MENU, AGX_DEFAULT);
  await settledPhoto(t, p => p.hash !== edited.hash);
  assert.deepEqual(await sliders(t), moved, 'another profile keeps the slider changes');
  await t.evidence('match-other-profile');
  await choose(t, MENU, MATCH);
  assert.equal((await settledPhoto(t, p => p.hash === edited.hash)).hash, edited.hash, 'picked again, the same look');

  // Preferences > Profile, then a photo never opened before
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', 'New Photos');
  await choose(t, DEFAULT_MENU, MATCH);
  await t.evidence('match-preference');
  await textButton(t, '.prefs-foot', 'Done');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
  const second = secondPhoto(t.fixture.file);
  await click(t, `.filmstrip .thumb[title=${JSON.stringify(second)}]`);
  await until(() => t.driver.observe(f => document.querySelector('.filmstrip .thumb.active')?.title === f, second), `${second} open`, 30000);
  await basic(t);
  await until(async () => await profile(t) === MATCH, 'the new photo is matched', 30000);
  // the second photo is a copy of the first, so its match looks the same
  assert.equal((await settledPhoto(t, p => p.hash !== edited.hash && p.hash !== plain.hash)).hash, matched.hash, 'the new photo shows the match');
  assert.deepEqual(await sliders(t), start, 'its sliders are at their start');
  await t.evidence('match-new-photo');
  t.measure({ name: 'match-camera', luma: { plain: plain.luma, matched: matched.luma }, sliders: moved });
}
