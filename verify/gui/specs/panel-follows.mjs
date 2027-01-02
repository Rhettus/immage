// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { extname } from 'node:path';
import { pointAt } from '../support/cards.mjs';
import { click, openTool, rangeSelector, reveal, undoRedo } from '../support/controls.mjs';
import { expandSections, panel, resetAll } from '../support/scenario.mjs';
import { readSetting } from '../support/settings.mjs';
import { pause, until } from '../support/webdriver.mjs';
import { chooseModule } from './modules.mjs';
import { settledPhoto } from './smoke.mjs';

// A slider's move draws its own panel and row alone (verify/ui-rendering.mjs
// counts them). Here the panels still show what the photo holds after changes
// made elsewhere: undo, another module, Preferences, another photo, Mood's
// picker
export const followsSecond = file => `follows-second${extname(file)}`;
const thumb = file => `.filmstrip .thumb[title=${JSON.stringify(file)}]`;
const ICON = '[data-module-switch="contrast"]';
const MOOD_TAB = '[data-panel-id="colorgrading"] button[data-value="mood"]';
const ADD = '[data-panel-id="hsl"] .custom-hsl-add';
const PICK = '[data-panel-id="colorgrading"] .mood-subject-row button';

export async function panelFollows(t) {
  const a = t.fixture.file, b = followsSecond(a);
  // every slider in the open panel, by control
  const sliders = () => t.driver.observe(() => Object.fromEntries([...document.querySelectorAll('[data-panel-id] [data-control-id] input[type=range]')]
    .map(e => [e.closest('[data-control-id]').dataset.controlId, +e.value])));
  const icon = () => t.driver.observe(s => { const e = document.querySelector(s); return e && { title: e.title, dot: e.classList.contains('others') }; }, ICON);
  const changed = (x, y) => [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(id => x[id] !== y[id]);
  const at = async (want, label) => until(async () => changed(want, await sliders()).length === 0, label);

  // a lit button's text against its background, with the pointer still on it
  const unreadable = [];
  const readable = async (selector, name) => {
    await pause(400);
    const seen = await t.driver.observe(s => {
      const e = document.querySelector(s), c = getComputedStyle(e);
      const light = color => { const [r, g, b] = color.match(/[\d.]+/g).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const [lo, hi] = [light(c.color), light(c.backgroundColor)].sort((x, y) => x - y);
      return { hover: e.matches(':hover'), text: c.color, background: c.backgroundColor, contrast: (hi + 0.05) / (lo + 0.05) };
    }, selector);
    t.measure({ name: 'lit-button', button: name, ...seen });
    assert(seen.hover, `the pointer is on ${name}`);
    if (seen.contrast < 4.5) unreadable.push(`${name}: ${seen.text} on ${seen.background}`);
  };

  await openTool(t, 'adjust');
  await resetAll(t);
  const original = await settledPhoto(t);
  // Focus mode keeps one panel open, and a folded one holds no sliders: Basic's are compared
  await expandSections(t, await panel(t, 'basic'));
  const start = await sliders(), module = await icon();
  for (const id of ['temp', 'exposure', 'contrast', 'saturation', 'dehaze']) assert(id in start, `${id} is shown: ${Object.keys(start)}`);

  // one slider moves alone; undo and redo move it back and forth
  await pointAt(t, rangeSelector('exposure'), 0.7, 0.5);
  await settledPhoto(t, p => p.hash !== original.hash);
  const exposed = await sliders();
  assert.deepEqual(changed(start, exposed), ['exposure'], 'only Exposure moved');
  await undoRedo(t, 'undo');
  await at(start, 'every slider back after Undo');
  await undoRedo(t, 'redo');
  await at(exposed, 'Exposure again after Redo');
  await t.evidence('exposure-redone');

  // Contrast edited in one module, then moved to another: the icon names the
  // new module and its dot says the first still holds edits, or the edit moved
  await pointAt(t, rangeSelector('contrast'), 0.7, 0.5);
  await until(async () => (await sliders()).contrast !== start.contrast, 'Contrast moved');
  const contrasted = await sliders();
  await click(t, ICON);
  const other = await t.driver.observe(() => +[...document.querySelectorAll('.module-menu [data-module-option]')]
    .find(e => e.getAttribute('aria-checked') !== 'true').dataset.moduleOption);
  await click(t, `.module-menu [data-module-option="${other}"]`);
  const switched = await until(async () => { const i = await icon(); return i && i.title !== module.title && i; }, 'the icon names the new module');
  await settledPhoto(t);
  await t.evidence('contrast-other-module');
  await undoRedo(t, 'undo');
  await until(async () => (await icon())?.title === module.title, 'the icon names the first module after Undo');
  await at(contrasted, 'Contrast as it was after Undo');
  await undoRedo(t, 'undo');
  await at(exposed, 'Contrast back at its start');

  // another photo shows its own values, and the first gets its edit back
  await click(t, thumb(b));
  await at(start, 'the second photo shows no edit');
  await settledPhoto(t);
  await t.evidence('second-photo');
  await click(t, thumb(a));
  await at(exposed, 'the first photo shows its edit');
  await settledPhoto(t);

  // a default picked in Preferences reaches the open photo's unused Contrast
  const mode = await readSetting(t, 'immage.modules.mode');
  const had = await chooseModule(t, 'global', 'Contrast', String(other));
  try {
    const preferred = await until(async () => { const i = await icon(); return i && i.title !== module.title && i; }, 'the icon follows Preferences');
    await t.evidence('contrast-preferences');
    t.measure({ name: 'panel-follows', module: module.title, switched, preferred, mode });
  } finally { await chooseModule(t, 'global', 'Contrast', had); }
  await until(async () => (await icon())?.title === module.title, 'the icon follows Preferences back');

  // Mood's picker lights and goes dark, with no other change in the panel
  await panel(t, 'colorgrading');
  await click(t, MOOD_TAB);
  await reveal(t, PICK);
  const armed = () => t.driver.observe(s => document.querySelector(s).getAttribute('aria-pressed'), PICK);
  await click(t, PICK);
  await until(async () => await armed() === 'true', 'Pick Subject lit');
  await readable(PICK, 'Pick Subject');
  await t.evidence('mood-armed');
  await click(t, PICK);
  await until(async () => await armed() === 'false', 'Pick Subject dark');
  await click(t, '[data-panel-id="colorgrading"] button[data-value="3way"]');

  // Custom HSL's add button, lit in its own panel
  const hsl = await panel(t, 'hsl');
  await click(t, `${hsl} .tabs button:last-child`);
  await click(t, ADD);
  await until(() => t.driver.observe(s => document.querySelector(s).classList.contains('on'), ADD), 'the add button lit');
  await readable(ADD, 'the add button');
  await t.evidence('custom-hsl-armed');
  await click(t, ADD);
  assert.deepEqual(unreadable, [], 'a lit button stays readable under the pointer');
}
