// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, openTool, reveal } from '../support/controls.mjs';
import { Blocked, panel, textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';
import { setMode } from './editing-mode.mjs';
import { readSetting, waitSetting } from '../support/settings.mjs';

const MODE = 'immage.editMode';
const HIDDEN = 'immage.hiddenModules';
const PINNED = 'immage.pinnedModules';
const PRESETS = 'immage.advancedModulePresets';
const BOX = '.advanced-search input';
const FOLD = 'button.module-prefs-fold[aria-controls="module-prefs-advanced"]';
const ESCAPE = '';

const list = v => { try { const l = JSON.parse(v ?? '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const hiddenNow = (t, ok, label) => waitSetting(t, HIDDEN, v => ok(list(v)), label).then(list);
const pinnedNow = (t, ok, label) => waitSetting(t, PINNED, v => ok(list(v)), label).then(list);
const presetsNow = (t, ok, label) => waitSetting(t, PRESETS, v => ok(list(v)), label).then(list);

// Preferences > Modules with the Advanced modules fold open and the filter empty
async function openModules(t) {
  await click(t, 'button[data-tour="prefs"]');
  const tab = await until(() => t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs-tabs button')].find(e => e.textContent.trim() === 'Modules');
    if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }), 'Modules tab');
  await t.driver.point(tab.x, tab.y);
  await until(() => t.driver.observe(f => !!document.querySelector(f), FOLD), 'Advanced modules fold');
  if (await t.driver.observe(f => document.querySelector(f).getAttribute('aria-expanded') !== 'true', FOLD)) await click(t, FOLD);
  await until(() => t.driver.observe(() => !!document.querySelector('#module-prefs-advanced .module-prefs-tools input[type=search]')), 'Advanced modules open');
}
async function closePrefs(t) {
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
  await openTool(t, 'adjust');
}
async function filter(t, text) {
  await click(t, '#module-prefs-advanced .module-prefs-tools input[type=search]');
  await t.driver.keys(...text);
  await until(() => t.driver.observe(x => document.querySelector('#module-prefs-advanced .module-prefs-tools input[type=search]').value === x, text), `filter holds ${text}`);
}
const rowSwitch = label => `#module-prefs-advanced [data-pref-label=${JSON.stringify(label)}] input.switch`;
const rowOn = (t, label) => until(() => t.driver.observe(s => document.querySelector(s)?.checked ?? null, rowSwitch(label)).then(v => v === null ? false : { v }), `${label} row`).then(b => b.v);
async function toggleRow(t, label, want) {
  assert.notEqual(await rowOn(t, label), want, `${label} starts ${want ? 'off' : 'on'}`);
  await click(t, rowSwitch(label));
  await until(async () => (await rowOn(t, label)) === want, `${label} switch ${want ? 'on' : 'off'}`);
}
// the search rows for a query (empty when no list), then the box is cleared again
async function hits(t, query) {
  await click(t, BOX);
  await t.driver.keys(...query);
  await until(() => t.driver.observe(q => document.querySelector('.advanced-search input').value === q, query), `box holds ${query}`);
  const found = await t.driver.observe(() => [...document.querySelectorAll('.advanced-search-results [data-search-hit]')]
    .map(b => ({ op: b.getAttribute('data-search-hit'), text: b.textContent.trim() })));
  await t.driver.keys(ESCAPE);
  await until(() => t.driver.observe(() => document.querySelector('.advanced-search input').value === '' && !document.querySelector('.advanced-search-results')), 'search cleared');
  return found;
}
// Show all in every group, with the filter empty: one card per group, a Show all in each
async function showEverything(t) {
  const search = '#module-prefs-advanced .module-prefs-tools input[type=search]';
  if (await t.driver.observe(s => document.querySelector(s)?.value, search)) {
    await click(t, search);
    await t.driver.chord('\uE009', 'a');
    await t.driver.keys('\uE003');
    await until(() => t.driver.observe(s => document.querySelector(s)?.value === '', search), 'module filter cleared');
  }
  const groups = await t.driver.observe(() => [...document.querySelectorAll('#module-prefs-advanced section.pref-card')]
    .flatMap((card, index) => card.querySelector('.module-prefs-bulk') ? [index + 1] : []));
  for (const group of groups)
    await click(t, `#module-prefs-advanced section.pref-card:nth-of-type(${group}) .module-prefs-bulk button:first-child`);
  await hiddenNow(t, list => list.length === 0, 'module visibility restored');
}

const FOCUS = 'immage.focusMode';
const ALT = '';
const cardTitle = (group, key) => `[data-panel-id="${group}"] [data-module="${key}"] .module-card-title`;
// each card's fold, read from its own Collapse once the slides have ended
async function cardsOpen(t, group, want, label) {
  await until(async () => {
    const now = await t.driver.observe((g, keys) => {
      if (document.getAnimations().some(a => a.playState === 'running' && a.effect?.target?.closest?.('.collapse'))) return null;
      return Object.fromEntries(keys.map(k => [k, document.querySelector(`[data-panel-id="${g}"] [data-module="${k}"] > .collapse`)?.classList.contains('open') ?? null]));
    }, group, Object.keys(want));
    return now && Object.entries(want).every(([k, v]) => now[k] === v) ? now : false;
  }, label).catch(async e => {
    t.measure({ name: 'card-folds', label, want });
    throw e;
  });
}
async function addModule(t, group, op) {
  await click(t, `[data-panel-id="${group}"] .add-module-button`);
  await until(() => t.driver.observe(o => !!document.querySelector(`.context-menu [data-add-module="${o}"]`), op), `${group} Add module lists ${op}`);
  await click(t, `.context-menu [data-add-module="${op}"]`);
}

export async function advancedHidden(t) {
  await settledPhoto(t);
  await openTool(t, 'adjust');
  const originalMode = await waitSetting(t, MODE, () => true, 'settings file readable');
  const original = originalMode === 'advanced' ? 'Advanced' : 'Simple';
  // restoring goes through Show all in every group, so it only fits a profile that starts with nothing hidden
  const originalHidden = await waitSetting(t, HIDDEN, () => true, 'settings file readable');
  if (list(originalHidden).length) throw new Blocked(`immage.hiddenModules starts non-empty (${originalHidden}); the case restores by showing everything`);
  try {
    if (original === 'Simple') await setMode(t, 'Advanced');
    await openTool(t, 'adjust');
    // a module that is not hidden is found: the later "gone" checks are not vacuous
    assert((await hits(t, 'bloom')).some(h => h.op === 'bloom'), 'bloom is found before anything is hidden');

    // 1. hide Lowpass in Detail: it leaves search and Add module
    await openModules(t);
    await filter(t, 'lowpass');
    await toggleRow(t, 'Lowpass', false);
    await t.evidence('advanced-hidden-prefs');
    await closePrefs(t);
    assert((await hiddenNow(t, l => l.includes('detail:lowpass'), 'detail:lowpass stored')).includes('detail:lowpass'));
    const lowpass = await hits(t, 'lowpass');
    assert(!lowpass.some(h => h.op === 'lowpass'), `no Lowpass hit once hidden: ${JSON.stringify(lowpass)}`);
    await panel(t, 'detail');
    await click(t, '[data-panel-id="detail"] .add-module-button');
    await until(() => t.driver.observe(() => !!document.querySelector('.context-menu [data-add-module]')), 'Detail Add module menu');
    const offered = await t.driver.observe(() => [...document.querySelectorAll('.context-menu [data-add-module]')].map(b => b.getAttribute('data-add-module')));
    t.measure({ name: 'detail-add-module', offered });
    assert(offered.length > 0 && !offered.includes('lowpass'), `Add module lists Detail modules but not lowpass: ${JSON.stringify(offered)}`);
    await t.driver.keys(ESCAPE);
    await until(() => t.driver.observe(() => !document.querySelector('.context-menu [data-add-module]')), 'Add module menu closed');

    // 2. hidden but used: the photo has an Exposure card, so it stays, tagged hidden
    // a JPEG opens without an Exposure instance under the AgX default: add one so the photo uses it
    await panel(t, 'basic');
    if (!await t.driver.observe(() => !!document.querySelector('[data-panel-id="basic"] [data-module^="exposure#"]'))) {
      await click(t, '[data-panel-id="basic"] .add-module-button');
      await until(() => t.driver.observe(() => !!document.querySelector('.context-menu [data-add-module="exposure"]')), 'Basic Add module lists Exposure');
      await click(t, '.context-menu [data-add-module="exposure"]');
      await until(() => t.driver.observe(() => !!document.querySelector('[data-panel-id="basic"] [data-module^="exposure#"]')), 'Exposure card added');
    }
    await openModules(t);
    await filter(t, 'exposure');
    await toggleRow(t, 'Exposure', false);
    await closePrefs(t);
    await hiddenNow(t, l => l.includes('basic:exposure'), 'basic:exposure stored');
    await panel(t, 'basic');
    const tag = await until(() => t.driver.observe(() => document.querySelector('[data-panel-id="basic"] [data-module^="exposure#"] .module-card-tag')?.textContent.trim() || false), 'hidden tag on the Exposure card');
    assert.equal(tag, 'hidden', 'the Exposure card carries the hidden tag');
    assert(!(await hits(t, 'exposure')).some(h => h.op === 'exposure'), 'hidden Exposure is not offered by search');
    await t.evidence('advanced-hidden-tag');

    // 3. Essentials only: bloom goes, exposure (essential) stays, the tag on Exposure clears
    await openModules(t);
    await textButton(t, '#module-prefs-advanced .module-prefs-tools:has(input[type=search])', 'Essentials only');
    await closePrefs(t);
    const essential = await hiddenNow(t, l => l.includes('effects:bloom') && !l.includes('basic:exposure'), 'Essentials only stored');
    t.measure({ name: 'essentials-hidden-count', count: essential.length });
    assert(!(await hits(t, 'bloom')).some(h => h.op === 'bloom'), 'bloom is hidden by Essentials only');
    assert(!(await hits(t, 'lowpass')).some(h => h.op === 'lowpass'), 'lowpass is hidden by Essentials only');
    assert((await hits(t, 'exposure')).some(h => h.op === 'exposure'), 'exposure is still found under Essentials only');
    await panel(t, 'basic');
    // the card can carry other tags (Simple, on the first of two instances)
    assert(!await t.driver.observe(text => [...document.querySelectorAll('[data-panel-id="basic"] [data-module^="exposure#"] .module-card-tag')]
      .some(e => e.textContent.trim() === text), tag), 'the Exposure card no longer says hidden');
    await t.evidence('advanced-hidden-essentials');

    // 4. Show all in Detail brings its modules back and leaves other groups alone
    await openModules(t);
    await filter(t, 'lowpass');
    await textButton(t, '#module-prefs-advanced .module-prefs-bulk', 'Show all');
    await closePrefs(t);
    await hiddenNow(t, l => !l.includes('detail:lowpass') && l.includes('effects:bloom'), 'Detail shown, Effects still hidden');
    assert((await hits(t, 'lowpass')).some(h => h.op === 'lowpass'), 'lowpass is found again after Show all');
    assert(!(await hits(t, 'bloom')).some(h => h.op === 'bloom'), 'bloom stays hidden: Show all acts on one group');

    // 5. Pin Local contrast in Basic, save as a custom preset, switch to All modules, then restore the custom preset
    await openModules(t);
    await filter(t, 'local contrast');
    await click(t, '#module-prefs-advanced [data-pref-label="Local contrast"] button.module-pref-pin');
    await closePrefs(t);
    await pinnedNow(t, l => l.includes('basic:bilat'), 'basic:bilat pinned');
    await panel(t, 'basic');
    await until(() => t.driver.observe(() => !!document.querySelector('[data-panel-id="basic"] [data-module="bilat#0"]')), 'pinned Local contrast card shown in Basic');
    await t.evidence('advanced-pinned-card');

    // Save current layout (Detail shown, Effects hidden, Local contrast pinned) as "My Layout"
    await click(t, '[data-action="advanced-presets"]');
    await until(() => t.driver.observe(() => !!document.querySelector('.advanced-preset-menu')), 'preset menu open');
    await click(t, '[data-advanced-preset-action="save"]');
    await until(() => t.driver.observe(() => !!document.querySelector('.advanced-preset-save input')), 'preset name input');
    await t.driver.keys(...'My Layout');
    await click(t, '.advanced-preset-save button.primary');
    const savedPresets = await presetsNow(t, l => l.some(p => p.name === 'My Layout'), 'My Layout preset saved');
    const saved = savedPresets.find(p => p.name === 'My Layout');
    assert(saved && saved.pinned.includes('basic:bilat') && saved.hidden.includes('effects:bloom'), `saved preset holds pinned + hidden: ${JSON.stringify(saved)}`);

    // Switch to All modules: pinned card disappears and hidden modules return
    await click(t, '[data-action="advanced-presets"]');
    await until(() => t.driver.observe(() => !!document.querySelector('[data-advanced-preset="all"]')), 'All modules option');
    await click(t, '[data-advanced-preset="all"]');
    await hiddenNow(t, l => l.length === 0, 'All modules clears hidden');
    await pinnedNow(t, l => l.length === 0, 'All modules clears pinned');
    await until(() => t.driver.observe(() => !document.querySelector('[data-panel-id="basic"] [data-module="bilat#0"]')), 'unpinned Local contrast card gone under All modules');

    // Switch back to My Layout: pinned card and hidden modules come back immediately
    await click(t, '[data-action="advanced-presets"]');
    await until(() => t.driver.observe(id => !!document.querySelector(`[data-advanced-preset="${id}"]`), saved.id), 'My Layout preset listed');
    await click(t, `[data-advanced-preset="${saved.id}"]`);
    await pinnedNow(t, l => l.includes('basic:bilat'), 'My Layout restores pinned');
    await hiddenNow(t, l => l.includes('effects:bloom'), 'My Layout restores hidden');
    await until(() => t.driver.observe(() => !!document.querySelector('[data-panel-id="basic"] [data-module="bilat#0"]')), 'pinned Local contrast card restored by preset');
    await t.evidence('advanced-preset-restored');

    // Delete the custom preset and restore All modules
    await click(t, '[data-action="advanced-presets"]');
    await until(() => t.driver.observe(() => !!document.querySelector('[data-advanced-preset-action="delete"]')), 'Delete preset action');
    await click(t, '[data-advanced-preset-action="delete"]');
    await presetsNow(t, l => !l.some(p => p.id === saved.id), 'My Layout preset deleted');
    await click(t, '[data-action="advanced-presets"]');
    await until(() => t.driver.observe(() => !!document.querySelector('[data-advanced-preset="all"]')), 'All modules option for cleanup');
    await click(t, '[data-advanced-preset="all"]');
    await hiddenNow(t, l => l.length === 0, 'hidden cleared');
    await pinnedNow(t, l => l.length === 0, 'pinned cleared');

    // 6. cards follow Focus mode (on in a fresh profile): one opens at a time,
    // Alt-click opens one beside the others, and a group shown again keeps them
    if (await readSetting(t, FOCUS) === '0') throw new Blocked('Focus mode is off in this profile');
    await panel(t, 'basic');
    const exposure = await t.driver.observe(() => document.querySelector('[data-panel-id="basic"] [data-module^="exposure#"]')?.getAttribute('data-module'));
    assert(exposure, 'Basic shows the Exposure card added above');
    await addModule(t, 'basic', 'bilat');
    await cardsOpen(t, 'basic', { [exposure]: false, 'bilat#0': true }, 'an added card opens alone');
    await click(t, cardTitle('basic', exposure));
    await cardsOpen(t, 'basic', { [exposure]: true, 'bilat#0': false }, 'opening a card folds the other');
    const local = await reveal(t, cardTitle('basic', 'bilat#0'));
    await t.driver.pointWithModifier(local.x, local.y, ALT);
    await cardsOpen(t, 'basic', { [exposure]: true, 'bilat#0': true }, 'Alt-click opens a card beside the other');
    await click(t, cardTitle('basic', exposure));
    await cardsOpen(t, 'basic', { [exposure]: false, 'bilat#0': true }, 'a click folds an open card');
    await t.evidence('advanced-card-focus');
    await click(t, '[data-panel-id="basic"] > .panel-title');
    await until(() => t.driver.observe(() => !document.querySelector('[data-panel-id="basic"] > .collapse.open')), 'Basic folded');
    await panel(t, 'basic');
    await cardsOpen(t, 'basic', { [exposure]: false, 'bilat#0': true }, 'Basic shown again keeps its cards as left');

    // 7. B&W's Color calibration card, deleted, can be added back
    await panel(t, 'bw');
    const calibration = '[data-panel-id="bw"] [data-module^="channelmixerrgb#"]';
    await addModule(t, 'bw', 'channelmixerrgb');
    const bwKey = await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('data-module') ?? false, calibration), 'B&W Color calibration card added');
    // on a JPEG the B&W instance is the module's first, which is never
    // deletable; a RAW's first does white balance, so B&W gets its own
    if (bwKey.endsWith('#0')) {
      t.measure({ name: 'bw-readd', skipped: `B&W uses ${bwKey}, the first instance, on this fixture: run with a RAW fixture` });
      return;
    }
    await click(t, `${calibration} .instance-menu .module-card-menu`);
    await until(() => t.driver.observe(() => !!document.querySelector('.context-menu [data-instance-action="delete"]:not(:disabled)')), 'Delete in the instances menu');
    await click(t, '.context-menu [data-instance-action="delete"]');
    await until(() => t.driver.observe(s => !document.querySelector(s), calibration), 'B&W Color calibration card deleted');
    await addModule(t, 'bw', 'channelmixerrgb');
    await until(() => t.driver.observe(s => !!document.querySelector(s), calibration), 'B&W Color calibration card added back after a delete');
    await t.evidence('advanced-bw-readded');
  } finally {
    try {
      // leave nothing hidden, as the profile started
      if (!await t.driver.observe(() => !!document.querySelector('.prefs'))) await openModules(t);
      await showEverything(t);
    } catch { /* the failure above is the one to report */ }
    finally {
      if (await t.driver.observe(() => !!document.querySelector('.prefs'))) await closePrefs(t);
    }
    try {
      const now = await t.driver.observe(() => !!document.querySelector('.advanced-search'));
      if (now !== (original === 'Advanced')) await setMode(t, original);
    } catch { /* the failure above is the one to report */ }
  }
}
