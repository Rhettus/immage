// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, openTool, reveal } from '../support/controls.mjs';
import { Blocked, choose, expandSections, panel, textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { settledPhoto } from './smoke.mjs';
import { setMode } from './editing-mode.mjs';
import { openCard } from '../support/cards.mjs';

// #161: an AgX preset saved from Advanced mode's AgX card appears in Basic >
// Profile > My Presets, applies from there, and leaves the menu when it is
// deleted from the card's preset menu
const KEY = 'immage.editMode';
const BASIC = '[data-panel-id="basic"]';
const CARD = `${BASIC} [data-module^="agx#"]`;
const MENU = '[data-control-id="profile"] select';
const NAME = 'GUI AgX look';
const PRESET = `[data-preset="${NAME}"]`;
const DIALOG = '.modal[role="dialog"].new-preset';

const options = t => t.driver.observe(s => [...document.querySelector(s).options]
  .filter(o => !o.hidden).map(o => ({ value: o.value, label: o.label, group: o.parentElement?.label ?? '' })), MENU);
const selected = t => t.driver.observe(s => document.querySelector(s)?.selectedOptions[0]?.label, MENU);
const menuGone = t => () => t.driver.observe(() => !document.querySelector('.context-menu'));

async function basicProfile(t) {
  await openTool(t, 'adjust');
  const root = await panel(t, 'basic');
  await expandSections(t, root);
  await until(() => t.driver.observe(s => !!document.querySelector(s), MENU), 'Basic Profile menu');
}

async function agxCard(t) {
  await openTool(t, 'adjust');
  await openCard(t, 'basic', 'agx');
}

const openPresets = t => click(t, `${CARD} .preset-menu .module-card-menu`);

export async function agxOwnPresets(t) {
  if (!t.fixture.raw) throw new Blocked('the Profile menu lists AgX profiles on RAW photos only');
  await settledPhoto(t);
  await openTool(t, 'adjust');
  const originalValue = await waitSetting(t, KEY, () => true, 'settings file readable');
  const original = originalValue === 'advanced' ? 'Advanced' : 'Simple';
  try {
    // 1. a fresh profile has no presets of its own in the Profile menu
    if (original === 'Advanced') await setMode(t, 'Simple');
    await basicProfile(t);
    assert(!(await options(t)).some(o => Number(o.value) >= 100), 'no user presets before the test');

    // 2. save an AgX preset with a higher Contrast from the AgX card
    await setMode(t, 'Advanced');
    await agxCard(t);
    const slider = `${CARD} [data-control-id="adv:curve_contrast_around_pivot"]`;
    const contrast = () => t.driver.observe(s => +document.querySelector(`${s} input[type="range"]`)?.value, slider);
    const value = await reveal(t, `${slider} .value`);
    await t.driver.point(value.x, value.y, 2);
    await until(() => t.driver.observe(s => !!document.querySelector(`${s} .value-edit`), slider), 'Contrast numeric editor');
    await t.driver.keys('4', '\uE007');
    await until(async () => Math.abs(await contrast() - 4) < .02, 'AgX Contrast set to 4');
    const look = await settledPhoto(t);
    await openPresets(t);
    await click(t, '.context-menu > button:last-child');
    await click(t, `${DIALOG} input`);
    await t.driver.keys(...NAME);
    await click(t, `${DIALOG} button[type="submit"]`);
    await until(() => t.driver.observe(s => !document.querySelector(s), DIALOG), 'save dialog closed');
    await openPresets(t);
    await until(() => t.driver.observe(s => !!document.querySelector(`.context-menu ${s}`), PRESET), 'saved preset listed on the card');
    await t.evidence('agx-own-preset-saved');
    await t.driver.keys('\uE00C');
    await until(menuGone(t), 'card preset menu dismissed');

    // 3. Simple mode: the preset is in Basic > Profile > My Presets
    await setMode(t, 'Simple');
    await basicProfile(t);
    const entry = await until(async () => (await options(t)).find(o => o.label === NAME), 'saved preset in the Profile menu');
    assert(Number(entry.value) >= 100, `user profile value: ${entry.value}`);
    assert.equal(entry.group, 'My Presets', 'listed under My Presets');
    await click(t, MENU);
    await until(() => t.driver.observe(() => !!document.querySelector('.select-menu')), 'Profile menu open');
    assert(await t.driver.observe(() => [...document.querySelectorAll('.select-menu button')]
      .find(b => b.textContent === 'Delete AgX Preset')?.disabled), 'Delete AgX Preset stays for loaded presets only');
    await t.evidence('agx-own-preset-in-profile-menu');
    await t.driver.keys('\uE00C');

    // 4. picking it from the menu applies its look
    await choose(t, MENU, 0);
    const plain = await settledPhoto(t, p => p.hash !== look.hash);
    await choose(t, MENU, entry.value);
    await until(async () => (await selected(t)) === NAME, 'saved preset selected');
    const applied = await settledPhoto(t, p => p.hash !== plain.hash);
    assert.equal(applied.hash, look.hash, 'the preset renders the look it was saved from');
    await t.evidence('agx-own-preset-applied');

    // 5. deleting it from the card's menu removes it from the Profile menu
    await setMode(t, 'Advanced');
    await agxCard(t);
    await openPresets(t);
    await click(t, `.context-menu .module-preset-row:has(${PRESET}) .module-preset-delete`);
    await click(t, `${DIALOG} button[type="submit"]`);
    await until(() => t.driver.observe(s => !document.querySelector(s), DIALOG), 'delete dialog closed');
    await setMode(t, 'Simple');
    await basicProfile(t);
    await until(async () => !(await options(t)).some(o => o.value === entry.value), 'deleted preset leaves the Profile menu');
    assert.equal(await selected(t), `${NAME} (deleted)`, 'the photo still names the deleted preset');
    assert.equal((await settledPhoto(t)).hash, look.hash, 'deleting the preset keeps the photo\'s look');
    await t.evidence('agx-own-preset-deleted');
    // 6. an AgX look no profile names is copied whole: pasted over AgX
    // Default it comes back, where it used to paste as AgX Default
    await setMode(t, 'Advanced');
    await agxCard(t);
    const toe = await reveal(t, `${CARD} [data-control-id="adv:curve_toe_power"] .value`);
    await t.driver.point(toe.x, toe.y, 2);
    await until(() => t.driver.observe(s => !!document.querySelector(s), `${CARD} [data-control-id="adv:curve_toe_power"] .value-edit`), 'Toe power numeric editor');
    await t.driver.keys('4', '\uE007');
    const custom = await settledPhoto(t, p => p.hash !== look.hash);
    await setMode(t, 'Simple');
    await click(t, '[data-action="copy-settings"]');
    await until(() => t.driver.observe(() => !!document.querySelector('.copy-settings')), 'Copy Settings open');
    await textButton(t, '.copy-settings .modal-foot', 'Copy');
    await until(() => t.driver.observe(() => !document.querySelector('.copy-settings')), 'Copy Settings closed');
    await basicProfile(t);
    // it already reads as AgX Default: another profile first
    await choose(t, MENU, 16);
    await settledPhoto(t, p => p.hash !== custom.hash);
    await choose(t, MENU, 0);
    const reset = await settledPhoto(t, p => p.hash !== custom.hash);
    await click(t, '[data-action="paste-settings"]');
    await settledPhoto(t, p => p.hash !== reset.hash);
    assert.equal((await settledPhoto(t)).hash, custom.hash, 'the pasted look is the copied one');
    await t.evidence('agx-unlisted-pasted');
    t.measure({ name: 'agx-own-presets', value: entry.value, hashes: { look: look.hash, plain: plain.hash } });
  } finally {
    try {
      const now = await t.driver.observe(() => !!document.querySelector('.advanced-search'));
      if (now !== (original === 'Advanced')) await setMode(t, original);
    } catch { /* the failure above is the one to report */ }
  }
}
