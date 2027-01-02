// SPDX-License-Identifier: GPL-3.0-or-later
//
// Preferences › Plugins coverage for the 0.52.0 Edit In program commits:
// 67e17111 (PhotoCraft preset card), 5ca50014 (Helicon handoff defaults
// configurable), 2168eecf (TIFF destinations stay on one row), f69cbaaf
// (Macro Studio uses the Focus Stacker preset card), 3a500bc4 (DxO PureRAW
// preset card), 4d54d772 (offered modes and Reset to preset), 6710d18a
// (recognized Edit In programs from Preferences), f9f18b38 (custom RAW
// preprocessors), 14bc1e89 (custom focus stackers), 02ec5673 (Generic
// editors), 0210805d (Raster Editor programs), 214a1475 (program-card polish).
//
// Two cases, both driven through real WebDriver pointer/keyboard input on the
// visible Plugins tab; DOM inspection is read-only.
//
// editInPluginPrefs — recognized preset cards, their defaults, the offered-mode
// checkboxes and pruning, Reset to preset, the four custom strategies (RAW
// preprocessor, focus stacker, generic, raster), the chooser preview, and
// layout/hints. Self-contained: it seeds the isolated profile's plugins.json
// between restarts (the same fixture pattern run.mjs uses for edit-in-choice)
// and writes launch-recorder scripts into its own fixture folder, so no central
// runner change is needed for this case.
//
// editInPluginAdd — Add Program recognized/custom discovery. On Linux,
// discovery reads $HOME/.local/bin and $HOME/.local/share/applications
// (plugins.rs app_folders/desktop_apps), fixed paths outside the run's own
// directories. CENTRAL RUNNER SUPPORT REQUIRED: when this case is selected,
// run.mjs must create <run>/home, add HOME: <run>/home to the app's launch env
// (next to the XDG_* overrides) and expose the path on the case context as
// t.isolatedHome. The case then creates its fixture applications there
// (a `photocraft` executable = recognized preset; .desktop entries whose Exec
// points at recorders in the run's fixture folder = custom candidates with
// strategy suggestions). Without that support the case reports Blocked. The
// fixtures target Linux discovery; macOS (.app bundles in /Applications) and
// Windows (registry App Paths) discovery need platform-specific fixtures and
// remain manual. Verify the app still launches cleanly with the overridden
// HOME (engine, keyring and resource lookups) before trusting a pass.
//
// Flows that must remain manual (native choosers or external applications,
// outside the app-only boundary): the Add panel's Other… system picker, every
// card's Choose button (application picker) and the Results folder Choose
// button (directory picker), and real Edit In handoffs to real external
// editors — the recorder scripts stand in for those and record launches.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { click, inspect, reveal } from '../support/controls.mjs';
import { Blocked, choose, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { dismissTour } from './smoke.mjs';

// the launch recorder, identical to the test-editor run.mjs writes for
// edit-in-choice: it appends the handed-over path to <script>.launches
const RECORDER = '#!/bin/sh\nprintf "%s\\n" "$1" >> "$0.launches"\n';

const cards = '#add-program + div > section.pref-card';
const addTrigger = 'button[aria-controls="add-program"]';
const strategyGroup = '[role="radiogroup"][aria-label="Processing strategy"]';

async function openPluginsPrefs(t) {
  await until(() => t.driver.observe(() => !!document.querySelector('button[data-tour="prefs"]')),
    'the app rail after launch');
  await dismissTour(t);
  if (!await t.driver.observe(() => !!document.querySelector('.prefs'))) await click(t, 'button[data-tour="prefs"]');
  await until(() => t.driver.observe(() => !!document.querySelector('#prefs-tab-plugins')), 'Preferences open');
  await click(t, '#prefs-tab-plugins');
  await until(() => t.driver.observe(() =>
    document.querySelector('#prefs-tab-plugins')?.getAttribute('aria-selected') === 'true'), 'Plugins tab selected');
  // plugins load from Rust after the first frame: the Add trigger stays
  // aria-disabled until the list is ready
  await until(() => t.driver.observe(s => {
    const b = document.querySelector(s);
    return !!b && !b.hasAttribute('aria-disabled');
  }, addTrigger), 'plugin list loaded');
}

// the card titled `title`: cards are sibling sections after the Add panel, so
// their absolute position is a stable selector even for the shared
// data-pref-card="custom" kind
async function cardSel(t, title) {
  const titles = await t.driver.observe(s =>
    [...document.querySelectorAll(s)].map(e => e.querySelector('h4')?.textContent.trim()), cards);
  const index = titles.indexOf(title);
  assert(index >= 0, `card titled ${JSON.stringify(title)} among ${JSON.stringify(titles)}`);
  return `${cards}:nth-of-type(${index + 1})`;
}

// seed the isolated profile's plugins.json between app runs (fixture setup,
// the same file run.mjs seeds for edit-in-choice; every interaction under
// test still goes through the visible controls)
async function seedPlugins(t, list) {
  await t.restart(async () => {
    await writeFile(t.runtimeFile('plugins.json'), JSON.stringify(list, null, 2));
  });
  await until(() => t.driver.observe(() => !!document.querySelector('button[data-tour="prefs"]')),
    'the app rail after restart');
  await dismissTour(t);
}

const readPlugins = async t => JSON.parse((await t.runtimeRead('plugins.json')) ?? '[]');
const untilList = (t, check, label) => until(async () => {
  const list = await readPlugins(t);
  return check(list) ? list : null;
}, label, 15000);
const untilPlugin = (t, id, check, label) => untilList(t, list => {
  const p = list.find(x => x.id === id);
  return p && check(p);
}, label);

async function recorder(t, rel) {
  const path = join(t.fixtureDir, rel);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, RECORDER, { mode: 0o700 });
  return path;
}

const pills = (t, card) => t.driver.observe(s =>
  [...document.querySelectorAll(`${s} .plugin-card-head .plugin-pill`)].map(e => e.textContent.trim()), card);
const rowHint = async (t, card, label) => {
  const inline = await t.driver.observe((s, l) =>
    document.querySelector(`${s} .pref-row[data-pref-label=${JSON.stringify(l)}] .pref-hint`)?.textContent.trim() ?? null, card, label);
  if (inline !== null) return inline;
  const sel = `${card} .pref-row[data-pref-label=${JSON.stringify(label)}] .pref-help`;
  await click(t, sel);
  await until(() => t.driver.observe(() => !!document.querySelector('.pref-help-tip[role="tooltip"]')), `help tip for ${label}`);
  const tip = await t.driver.observe(() => document.querySelector('.pref-help-tip[role="tooltip"]')?.textContent.trim() ?? '');
  await t.driver.observe(s => document.querySelector(s)?.blur(), sel);
  await until(() => t.driver.observe(() => !document.querySelector('.pref-help-tip[role="tooltip"]')), `help tip closed for ${label}`);
  return tip;
};
const defaultMenu = (t, card, name) => t.driver.observe(inspect,
  `${card} select[aria-label=${JSON.stringify(`Default action for ${name}`)}]`);

// open a card's chooser preview and read the rendered spec
async function previewSpec(t, card, title) {
  await click(t, `${card} button.plugin-preview`);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .plugin-chooser-preview .edit-in-dialog`), card),
    'chooser preview open');
  const spec = await t.driver.observe(s => {
    const dialog = document.querySelector(`${s} .plugin-chooser-preview .edit-in-dialog`);
    return {
      role: dialog.getAttribute('role'),
      title: dialog.querySelector('#edit-in-title')?.textContent.trim(),
      lead: dialog.querySelector('#edit-in-lead')?.textContent.trim(),
      chips: [...dialog.querySelectorAll('.edit-in-chip')].map(c => c.textContent.trim()),
      banners: [...dialog.querySelectorAll('.edit-in-warning')].map(b => b.textContent.replace(/\s+/g, ' ').trim()),
      modes: [...dialog.querySelectorAll('.edit-in-option')].map(o => ({
        value: o.dataset.value,
        label: (label => label ? [...label.childNodes]
          .filter(node => node.nodeType === 3)
          .map(node => node.textContent).join('').trim() : undefined)(o.querySelector('.edit-in-label')),
        checked: o.getAttribute('aria-checked') === 'true',
        tag: o.querySelector('.edit-in-tag')?.textContent.trim(),
      })),
      expanded: document.querySelector(`${s} button.plugin-preview`)?.getAttribute('aria-expanded'),
    };
  }, card);
  assert.equal(spec.role, 'region', 'the preview is a region, not a modal dialog');
  assert.equal(spec.title, title);
  assert.equal(spec.expanded, 'true');
  return spec;
}

// Escape reaches the preview only from inside it: focus a mode first
async function closePreview(t, card) {
  const title = await t.driver.observe(s => document.querySelector(s)?.querySelector('h4')?.textContent.trim(), card);
  assert(title, 'the preview card title before Escape');
  const checked = await t.driver.observe(s =>
    !!document.querySelector(`${s} .plugin-chooser-preview .edit-in-option[aria-checked="true"]`), card);
  const option = `${card} .plugin-chooser-preview .edit-in-option${checked ? '[aria-checked="true"]' : ''}`;
  const target = await reveal(t, option);
  assert(target.visible && target.hit, `preview option must be a visible, unclipped hit target: ${JSON.stringify(target)}`);
  await t.driver.point(target.x, target.y);
  const before = await t.driver.observe(s => {
    const preview = document.querySelector(`${s} .plugin-chooser-preview`);
    const active = document.activeElement;
    return { prefsOpen: !!document.querySelector('.prefs'), previewOpen: !!preview,
      focusInside: !!preview && preview.contains(active),
      active: active ? { tag: active.tagName, class: active.className,
        text: active.textContent?.replace(/\s+/g, ' ').trim().slice(0, 160) } : null };
  }, card);
  assert(before.prefsOpen && before.previewOpen && before.focusInside,
    `real option click must leave Preferences/preview open with focus inside before Escape: ${JSON.stringify(before)}`);
  await t.driver.keys('\uE00C');
  // nth-of-type positions can change when the preview mounts. Re-resolve by
  // the current card title, and retain enough diagnostics to distinguish a
  // missing card/button from a missing aria-expanded attribute.
  const readCard = (base, title) => {
    const all = [...document.querySelectorAll(base)];
    const match = all.find(c => c.querySelector('h4')?.textContent.trim() === title);
    const button = match?.querySelector('button.plugin-preview');
    return { title, titles: all.map(c => c.querySelector('h4')?.textContent.trim()),
      matched: !!match, buttonCount: match?.querySelectorAll('button.plugin-preview').length ?? 0,
      previewOpen: !!match?.querySelector('.plugin-chooser-preview'),
      expanded: button?.getAttribute('aria-expanded') ?? null };
  };
  await until(async () => {
    const state = await t.driver.observe(readCard, cards, title);
    return !state.matched || !state.previewOpen;
  }, 'preview closed with Escape');
  assert(await t.driver.observe(() => !!document.querySelector('.prefs')), 'Escape leaves Preferences open');
  const state = await t.driver.observe(readCard, cards, title);
  assert.equal(state.expanded, 'false', `preview button after Escape: ${JSON.stringify(state)}`);
}

export async function editInPluginPrefs(t) {
  const ua = await t.driver.observe(() => navigator.userAgent);
  // plugins.ts keeps the Helicon Focus preset kind off Linux (KINDS); there
  // its handoff rows are covered through custom Focus Stacker programs below
  const heliconPreset = /Mac|Windows/.test(ua);

  // recorders stand in for the external applications
  const app = {};
  for (const name of ['rec-photocraft', 'rec-macro', 'rec-pureraw', 'rec-helicon',
    'rec-rawlab', 'rec-stacklab', 'zerene-stacker', 'rec-pixellab', 'rec-otherlab'])
    app[name] = await recorder(t, name);

  const seeds = [
    { id: 'seed:photocraft', kind: 'photocraft', name: 'PhotoCraft', app: app['rec-photocraft'], outputDir: '', onReturn: {} },
    { id: 'seed:macro', kind: 'macro-studio', name: 'Macro Studio', app: app['rec-macro'], outputDir: '', onReturn: {}, defaultAction: 'raw', look: 'natural' },
    { id: 'seed:pureraw', kind: 'dxo-pureraw', name: 'DxO PureRAW', app: app['rec-pureraw'], outputDir: '', onReturn: { lens: true, noise: true, sharpen: false } },
    ...(heliconPreset ? [{ id: 'seed:helicon', kind: 'helicon-focus', name: 'Helicon Focus', app: app['rec-helicon'], outputDir: '', onReturn: {}, strategy: 'stacker', defaultAction: 'ask', autoDng: true, tiffWhere: 'temp' }] : []),
    { id: 'seed:rawlab', kind: 'custom', name: 'RAW Lab', app: app['rec-rawlab'], outputDir: '', onReturn: {}, strategy: 'raw', defaultAction: 'ask', rawCopy: false },
    { id: 'seed:stacklab', kind: 'custom', name: 'Stack Lab', app: app['rec-stacklab'], outputDir: '', onReturn: {}, strategy: 'stacker', defaultAction: 'ask', autoDng: false, tiffWhere: 'beside' },
    { id: 'seed:zerene', kind: 'custom', name: 'Zerene Stacker', app: app['zerene-stacker'], outputDir: '', onReturn: {}, strategy: 'stacker', defaultAction: 'raw', autoDng: false, tiffWhere: 'beside' },
    { id: 'seed:pixellab', kind: 'custom', name: 'Pixel Lab', app: app['rec-pixellab'], outputDir: '', onReturn: {}, strategy: 'raster', defaultAction: 'ask', editFormat: '16tiff', editMulti: 'each', saveBack: false },
    { id: 'seed:otherlab', kind: 'custom', name: 'Other Lab', app: app['rec-otherlab'], outputDir: '', onReturn: {}, strategy: 'generic', defaultAction: 'ask', editFormat: 'original', editMulti: 'each', saveBack: false },
  ];

  // --- empty profile: the empty state and the Add panel shell ---
  await seedPlugins(t, []);
  await openPluginsPrefs(t);
  const leads = await t.driver.observe(() =>
    [...document.querySelectorAll('.prefs .prefs-lead')].map(e => e.textContent.trim()));
  assert(leads.includes('Send photos to external editors with right-click › Edit In. Returned files appear beside their photo, ready to edit.'),
    `lead paragraph: ${JSON.stringify(leads)}`);
  assert(leads.includes('No programs yet. Add one with + Add Program.'), `empty state: ${JSON.stringify(leads)}`);
  assert.equal(await t.driver.observe(() => !!document.querySelector('ul.plugin-list')), false, 'no program list while empty');
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded'), addTrigger), 'false');
  await click(t, addTrigger);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', addTrigger),
    'Add panel open');
  // Discovery is asynchronous and inserts the candidate grid above Cancel.
  // Wait for its real focus jump before measuring or clicking, otherwise the
  // Cancel button moves out from under a pointer aimed at the loading layout.
  await until(() => t.driver.observe(() => !!document.activeElement?.closest('#add-program')),
    'application discovery finished and focus entered the Add panel');
  const shell = await t.driver.observe(() => {
    const group = document.querySelector('.plugin-apps');
    const other = [...document.querySelectorAll('.plugin-apps button')].find(b => b.textContent.includes('Other…'));
    return { label: group?.getAttribute('aria-label'), other: other ? [...other.querySelectorAll('small')].map(s => s.textContent.trim()) : null };
  });
  assert.equal(shell.label, /Mac/.test(ua) ? 'Applications found in /Applications' : 'Applications found');
  assert.deepEqual(shell.other, ['Opens the system picker'], 'Other… offers the system picker (native dialog: not driven)');
  await textButton(t, '#add-program .plugin-add-actions', 'Cancel');
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'false', addTrigger),
    'Add panel closed with Cancel');
  assert(await t.driver.observe(s => document.activeElement === document.querySelector(s), addTrigger),
    'focus returns to the Add trigger');
  await t.evidence('plugins-empty');
  await click(t, '.prefs-foot button');

  // --- the seeded programs ---
  await seedPlugins(t, seeds);
  await openPluginsPrefs(t);

  // the External programs list: one row per program with its pills and action
  const expectedRows = [
    ['PhotoCraft', ['Preset', 'Raster Editor'], 'Ask every time'],
    ['Macro Studio', ['Preset', 'Focus Stacker'], 'RAWs'],
    ['DxO PureRAW', ['Preset', 'RAW Preprocessor'], 'Process Original RAW'],
    ...(heliconPreset ? [['Helicon Focus', ['Preset', 'Focus Stacker'], 'Ask every time']] : []),
    ['RAW Lab', ['Custom', 'RAW Preprocessor'], 'Ask every time'],
    ['Stack Lab', ['Custom', 'Focus Stacker'], 'Ask every time'],
    ['Zerene Stacker', ['Custom', 'Focus Stacker'], 'Ask every time'],
    ['Pixel Lab', ['Custom', 'Raster Editor'], 'Ask every time'],
    ['Other Lab', ['Custom', 'Generic'], 'Ask every time'],
  ];
  const rows = await t.driver.observe(() => [...document.querySelectorAll('ul.plugin-list > li > button')].map(b => ({
    name: b.querySelector('strong')?.textContent.trim(),
    pills: [...b.querySelectorAll('.plugin-pill')].map(p => p.textContent.trim()),
    action: b.querySelector(':scope > span:last-child')?.textContent.trim(),
  })));
  assert.deepEqual(rows.map(r => [r.name, r.pills, r.action]), expectedRows, 'program list rows');
  assert.equal(await t.driver.observe(() =>
    document.querySelector('ul.plugin-list')?.getAttribute('aria-label')), 'External programs');

  // clicking a list row jumps to its card and marks the row current
  const stackRow = `ul.plugin-list > li:nth-child(${expectedRows.findIndex(r => r[0] === 'Stack Lab') + 1}) > button`;
  await click(t, stackRow);
  await until(() => t.driver.observe(() =>
    document.activeElement?.closest('section.pref-card')?.querySelector('h4')?.textContent.trim() === 'Stack Lab'),
  'focus jumps to the Stack Lab card');
  assert.equal(await t.driver.observe(() =>
    [...document.querySelectorAll('ul.plugin-list > li > button')]
      .find(b => b.getAttribute('aria-current') === 'true')?.querySelector('strong')?.textContent.trim()), 'Stack Lab');

  // --- PhotoCraft preset card (67e17111) ---
  const pc = await cardSel(t, 'PhotoCraft');
  assert.deepEqual(await pills(t, pc), ['Preset: PhotoCraft', 'Raster Editor'], 'fresh preset shows no Customized pill');
  const pcApp = await t.driver.observe(s => {
    const row = document.querySelector(`${s} .pref-row[data-pref-label="Application"]`);
    return { value: row.querySelector('.pref-value')?.textContent.trim(), hint: row.querySelector('.pref-hint')?.textContent.trim(),
      choose: !!row.querySelector('.pref-inline button') };
  }, pc);
  assert.equal(pcApp.value, 'rec-photocraft');
  assert.equal(pcApp.hint, app['rec-photocraft']);
  assert(pcApp.choose, 'Choose offers the application picker (native dialog: not driven)');
  assert.equal(await t.driver.observe(s =>
    document.querySelector(`${s} .pref-row[data-pref-label="Processing strategy"] .pref-value`)?.textContent.trim(), pc), 'Raster Editor');
  assert.equal(await rowHint(t, pc, 'Processing strategy'), 'Set by the PhotoCraft preset.');
  const pcDefault = await defaultMenu(t, pc, 'PhotoCraft');
  assert.equal(pcDefault.value, '', 'PhotoCraft preset default is Ask every time');
  assert.deepEqual(pcDefault.options.map(o => o.label),
    ['Ask every time', 'Edit a Copy with Immage Adjustments', 'Edit a Copy', 'Edit Original']);
  const pcHint = await rowHint(t, pc, 'Default action');
  assert(pcHint.includes('Edit In › PhotoCraft opens the chooser.'), pcHint);
  assert(pcHint.includes('Ask every time is the default.'), pcHint);
  const pcFallback = await t.driver.observe(s => document.querySelector(`${s} .stacker-fallback`)?.textContent.trim(), pc);
  assert(pcFallback.includes('The chooser opens and says why.'), pcFallback);
  assert(pcFallback.includes('2 GiB'), pcFallback);

  // offered-mode checkboxes and pruning (4d54d772)
  await click(t, `${pc} details.pref-reveal > summary`);
  await until(() => t.driver.observe(s => document.querySelector(s)?.open === true, `${pc} details.pref-reveal`),
    'modes disclosure open');
  const modeBoxes = await t.driver.observe(s =>
    [...document.querySelectorAll(`${s} .plugin-modes input.switch`)].map(i => ({
      label: i.getAttribute('aria-label'), checked: i.checked, disabled: i.disabled })), pc);
  assert.deepEqual(modeBoxes.map(b => b.label),
    ['Offer Edit a Copy with Immage Adjustments', 'Offer Edit a Copy', 'Offer Edit Original']);
  assert(modeBoxes.every(b => b.checked && !b.disabled), 'all modes offered on a fresh preset');
  assert.equal(await t.driver.observe(s => document.querySelector(`${s} .plugin-modes .pref-hint`)?.textContent.trim(), pc),
    'At least one option stays on. A hidden option can’t be the default.');
  await click(t, `${pc} .plugin-modes input[aria-label="Offer Edit Original"]`);
  await until(async () => (await defaultMenu(t, pc, 'PhotoCraft')).options.length === 3, 'hidden mode leaves the default menu');
  await untilPlugin(t, 'seed:photocraft', p => (p.hiddenModes ?? []).includes('original'), 'hiddenModes saved');
  await click(t, `${pc} .plugin-modes input[aria-label="Offer Edit a Copy"]`);
  await until(() => t.driver.observe(s => {
    const i = document.querySelector(`${s} .plugin-modes input[aria-label="Offer Edit a Copy with Immage Adjustments"]`);
    return i?.disabled === true && i.title === 'At least one option stays on';
  }, pc), 'the last offered mode cannot be switched off');
  assert.equal((await defaultMenu(t, pc, 'PhotoCraft')).options.length, 2);
  await click(t, `${pc} .plugin-modes input[aria-label="Offer Edit a Copy"]`);
  await click(t, `${pc} .plugin-modes input[aria-label="Offer Edit Original"]`);
  await until(async () => (await defaultMenu(t, pc, 'PhotoCraft')).options.length === 4, 'modes restored');
  await untilPlugin(t, 'seed:photocraft', p => !(p.hiddenModes ?? []).length, 'hiddenModes cleared');
  await t.evidence('plugins-offered-modes');

  // --- Macro Studio preset card (f69cbaaf, 5ca50014, 4d54d772) ---
  const macro = await cardSel(t, 'Macro Studio');
  assert.deepEqual(await pills(t, macro), ['Preset: Macro Studio', 'Focus Stacker']);
  assert.equal(await t.driver.observe(s =>
    document.querySelector(`${s} .pref-row[data-pref-label="Look"] .stacker-segments button.active`)?.dataset.value, macro), 'natural');
  let menu = await defaultMenu(t, macro, 'Macro Studio');
  assert.equal(menu.value, 'raw', 'Macro Studio preset default is RAWs');
  assert.deepEqual(menu.options.map(o => o.label), ['Ask every time', 'RAWs', '16-bit TIFFs']);
  // a changed Look customizes the preset and offers Reset to preset
  await click(t, `${macro} .pref-row[data-pref-label="Look"] .stacker-segments button[data-value="enhanced"]`);
  await until(() => pills(t, macro).then(p => p.includes('Customized')), 'Customized pill appears');
  await untilPlugin(t, 'seed:macro', p => p.look === 'enhanced', 'Look saved');
  await click(t, `${macro} button.plugin-reset:not(.plugin-preview)`);
  await until(() => pills(t, macro).then(p => !p.includes('Customized')), 'Customized pill cleared by Reset to preset');
  assert.equal(await t.driver.observe(s =>
    document.querySelector(`${s} .pref-row[data-pref-label="Look"] .stacker-segments button.active`)?.dataset.value, macro), 'natural');
  assert.equal((await defaultMenu(t, macro, 'Macro Studio')).value, 'raw');
  assert(await t.driver.observe(s => document.activeElement === document.querySelector(`${s} details.pref-reveal > summary`), macro),
    'Reset to preset focuses the card\u2019s modes summary');
  // pruning the default mode resets the default to Ask with a notice
  await click(t, `${macro} details.pref-reveal > summary`);
  await until(() => t.driver.observe(s => document.querySelector(s)?.open === true, `${macro} details.pref-reveal`),
    'macro modes open');
  await click(t, `${macro} .plugin-modes input[aria-label="Offer RAWs"]`);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .plugin-mode-notice[role="status"]`), macro),
    'default reset notice');
  assert.equal(await t.driver.observe(s => document.querySelector(`${s} .plugin-mode-notice`)?.textContent.trim(), macro),
    'Default action reset to Ask every time, because RAWs is no longer offered.');
  assert.equal((await defaultMenu(t, macro, 'Macro Studio')).value, 'ask');
  await until(() => t.driver.observe(s =>
    document.querySelector(`${s} .plugin-modes input[aria-label="Offer 16-bit TIFFs"]`)?.disabled === true, macro),
  'one mode left: its switch is disabled');
  await untilPlugin(t, 'seed:macro', p => (p.hiddenModes ?? []).includes('raw') && p.defaultAction === 'ask', 'pruning saved');
  await click(t, `${macro} button.plugin-reset:not(.plugin-preview)`);
  await until(() => t.driver.observe(s => !document.querySelector(`${s} .plugin-mode-notice`), macro), 'notice cleared');
  assert.equal((await defaultMenu(t, macro, 'Macro Studio')).value, 'raw');
  await untilPlugin(t, 'seed:macro', p => !(p.hiddenModes ?? []).length && p.defaultAction === 'raw', 'reset saved');

  // --- DxO PureRAW preset card (3a500bc4) ---
  const pr = await cardSel(t, 'DxO PureRAW');
  assert.deepEqual(await pills(t, pr), ['Preset: DxO PureRAW', 'RAW Preprocessor']);
  assert.equal(await t.driver.observe(s =>
    document.querySelector(`${s} .pref-row[data-pref-label="Processing strategy"] .pref-value`)?.textContent.trim(), pr), 'RAW Preprocessor');
  assert.equal(await rowHint(t, pr, 'Processing strategy'), 'Set by the DxO PureRAW preset.');
  assert.equal(await t.driver.observe(s => document.querySelector(`${s} .pref-row[data-pref-label="Name"] input.field`)?.value, pr),
    'DxO PureRAW', 'the PureRAW card has a Name row');
  const copySwitch = `${pr} .pref-row[data-pref-label="Offer Process a RAW Copy"] input.switch`;
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.checked, copySwitch), true, 'preset offers a RAW copy');
  const results = await t.driver.observe(s => {
    const row = document.querySelector(`${s} .pref-row[data-pref-label="Results folder"]`);
    const input = row.querySelector('input.field');
    return { value: input.value, placeholder: input.placeholder,
      choose: !!row.querySelector('.pref-inline button') };
  }, pr);
  assert.equal(results.value, '');
  assert.equal(results.placeholder, 'Usual place');
  assert.equal(await rowHint(t, pr, 'Results folder'), 'When empty, Immage looks for results beside each RAW and in its DxO subfolder.');
  assert(results.choose, 'Results folder Choose opens a native directory picker (not driven)');
  assert.deepEqual(await t.driver.observe(s => ['Turn off lens corrections', 'Turn off noise reduction', 'Turn off sharpening']
    .map(label => document.querySelector(`${s} .pref-row[data-pref-label=${JSON.stringify(label)}] input.switch`)?.checked), pr),
  [true, true, false], 'on-return switches follow the preset defaults');
  menu = await defaultMenu(t, pr, 'DxO PureRAW');
  assert.equal(menu.value, 'original', 'PureRAW preset default is Process Original RAW');
  assert.deepEqual(menu.options.map(o => o.label), ['Ask every time', 'Process Original RAW', 'Process a RAW Copy']);
  // switching the copy offer off prunes the mode everywhere
  await click(t, copySwitch);
  await until(() => t.driver.observe(s => document.querySelector(s)?.checked === false, copySwitch), 'RAW copy offer off');
  await click(t, `${pr} details.pref-reveal > summary`);
  await until(() => t.driver.observe(s => document.querySelectorAll(`${s} .plugin-modes input.switch`).length === 1, pr),
    'one PureRAW mode left');
  assert(await t.driver.observe(s => document.querySelector(`${s} .plugin-modes input.switch`)?.disabled === true, pr),
    'the only remaining mode stays on');
  await until(async () => (await defaultMenu(t, pr, 'DxO PureRAW')).options.length === 2, 'RAW Copy left the default menu');
  await untilPlugin(t, 'seed:pureraw', p => p.rawCopy === false, 'rawCopy saved');
  await click(t, copySwitch);
  await until(async () => (await defaultMenu(t, pr, 'DxO PureRAW')).options.length === 3, 'RAW Copy back');
  // an on-return change customizes the preset; Reset to preset restores it
  const sharpen = `${pr} .pref-row[data-pref-label="Turn off sharpening"] input.switch`;
  await click(t, sharpen);
  await until(() => pills(t, pr).then(p => p.includes('Customized')), 'PureRAW Customized pill');
  await untilPlugin(t, 'seed:pureraw', p => p.onReturn?.sharpen === true, 'onReturn saved');
  await click(t, `${pr} button.plugin-reset:not(.plugin-preview)`);
  await until(() => t.driver.observe(s => document.querySelector(s)?.checked === false, sharpen), 'sharpen back to the preset default');

  // --- custom RAW preprocessor (f9f18b38) ---
  const raw = await cardSel(t, 'RAW Lab');
  assert.deepEqual(await pills(t, raw), ['Custom program', 'RAW Preprocessor']);
  const rawStrategy = `${raw} select[aria-label="Processing strategy for RAW Lab"]`;
  assert.equal((await t.driver.observe(inspect, rawStrategy)).value, 'raw');
  assert.deepEqual((await t.driver.observe(inspect, rawStrategy)).options.map(o => o.label),
    ['Raster Editor', 'RAW Preprocessor', 'Focus Stacker', 'Generic']);
  const rawCopySwitch = `${raw} .pref-row[data-pref-label="Offer Process a RAW Copy"] input.switch`;
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.checked, rawCopySwitch), false);
  menu = await defaultMenu(t, raw, 'RAW Lab');
  assert.equal(menu.value, 'ask');
  assert.deepEqual(menu.options.map(o => o.label), ['Ask every time', 'Process Original RAW']);
  await click(t, rawCopySwitch);
  await until(async () => (await defaultMenu(t, raw, 'RAW Lab')).options.length === 3, 'RAW Copy offered');
  await untilPlugin(t, 'seed:rawlab', p => p.rawCopy === true, 'rawCopy on saved');
  await choose(t, `${raw} select[aria-label="Default action for RAW Lab"]`, 'rawcopy');
  await untilPlugin(t, 'seed:rawlab', p => p.defaultAction === 'rawcopy', 'rawcopy default saved');
  // withdrawing the offered default mode resets it with a notice
  await click(t, rawCopySwitch);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .plugin-mode-notice`), raw), 'raw default reset notice');
  assert.equal(await t.driver.observe(s => document.querySelector(`${s} .plugin-mode-notice`)?.textContent.trim(), raw),
    'Default action reset to Ask every time, because Process a RAW Copy is no longer offered.');
  assert.equal((await defaultMenu(t, raw, 'RAW Lab')).value, 'ask');

  // --- custom focus stacker (14bc1e89, 5ca50014, 2168eecf) ---
  const stack = await cardSel(t, 'Stack Lab');
  assert.deepEqual(await pills(t, stack), ['Custom program', 'Focus Stacker']);
  const autoDng = `${stack} .pref-row[data-pref-label="Background Auto DNG"] input.switch`;
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.checked, autoDng), false);
  const dest = await t.driver.observe(s => {
    const seg = document.querySelector(`${s} .pref-row[data-pref-label="16-bit TIFFs go"] .stacker-segments`);
    const buttons = [...seg.querySelectorAll('button')];
    const tops = buttons.map(b => b.getBoundingClientRect().top);
    return { values: buttons.map(b => b.dataset.value), labels: buttons.map(b => b.textContent.trim()),
      active: seg.querySelector('button.active')?.dataset.value, oneRow: tops.every(top => Math.abs(top - tops[0]) < 1) };
  }, stack);
  assert.deepEqual(dest.values, ['beside', 'temp']);
  assert.deepEqual(dest.labels, ['Beside each photo', 'Temporary folder']);
  assert.equal(dest.active, 'beside');
  assert(dest.oneRow, 'TIFF destinations stay on one row (2168eecf)');
  const stackDefault = `${stack} select[aria-label="Default action for Stack Lab"]`;
  assert.deepEqual((await t.driver.observe(inspect, stackDefault)).options.map(o => o.label),
    ['Ask every time', 'RAWs', '16-bit TIFFs']);
  await click(t, autoDng);
  await until(async () => (await t.driver.observe(inspect, stackDefault)).options.length === 4, 'Auto DNG offered');
  assert.deepEqual((await t.driver.observe(inspect, stackDefault)).options.map(o => o.label),
    ['Ask every time', 'RAWs', '16-bit TIFFs', 'Auto DNG']);
  await untilPlugin(t, 'seed:stacklab', p => p.autoDng === true, 'autoDng saved');
  await click(t, autoDng);
  await until(async () => (await t.driver.observe(inspect, stackDefault)).options.length === 3, 'Auto DNG withdrawn');
  await click(t, `${stack} .pref-row[data-pref-label="16-bit TIFFs go"] .stacker-segments button[data-value="temp"]`);
  await untilPlugin(t, 'seed:stacklab', p => p.tiffWhere === 'temp', 'tiffWhere saved');
  assert((await rowHint(t, stack, '16-bit TIFFs go')).includes('temporary folder'), 'hint follows the destination');
  await click(t, `${stack} .pref-row[data-pref-label="16-bit TIFFs go"] .stacker-segments button[data-value="beside"]`);
  await untilPlugin(t, 'seed:stacklab', p => p.tiffWhere === 'beside', 'tiffWhere restored');

  // a Zerene Stacker is rendered-only: no Auto DNG row, a single mode
  const zerene = await cardSel(t, 'Zerene Stacker');
  assert.equal(await t.driver.observe(s => !!document.querySelector(`${s} .pref-row[data-pref-label="Background Auto DNG"]`), zerene),
    false, 'no Background Auto DNG row for Zerene Stacker');
  await click(t, `${zerene} details.pref-reveal > summary`);
  await until(() => t.driver.observe(s => document.querySelectorAll(`${s} .plugin-modes input.switch`).length === 1, zerene),
    'one stacker mode');
  assert.deepEqual(await t.driver.observe(s => {
    const i = document.querySelector(`${s} .plugin-modes input.switch`);
    return { label: i.getAttribute('aria-label'), checked: i.checked, disabled: i.disabled };
  }, zerene), { label: 'Offer 16-bit TIFFs', checked: true, disabled: true });
  // the stored RAW default cannot run: the menu falls back to Ask
  assert.equal((await defaultMenu(t, zerene, 'Zerene Stacker')).value, 'ask');

  // --- custom raster editor (0210805d) ---
  const pixel = await cardSel(t, 'Pixel Lab');
  assert.deepEqual(await pills(t, pixel), ['Custom program', 'Raster Editor']);
  const multi = await t.driver.observe(s => {
    const seg = document.querySelector(`${s} .pref-row[data-pref-label="Several photos"] .stacker-segments`);
    return { values: [...seg.querySelectorAll('button')].map(b => b.dataset.value), active: seg.querySelector('button.active')?.dataset.value };
  }, pixel);
  assert.deepEqual(multi.values, ['layers', 'each']);
  assert.equal(multi.active, 'each');
  const formatSel = `${pixel} select[aria-label="Copy format"]`;
  const fmt = await t.driver.observe(inspect, formatSel);
  assert.equal(fmt.value, '16tiff');
  assert.deepEqual(fmt.options.map(o => o.label), ['16-bit TIFF', '8-bit TIFF', 'PSD'], 'raster has no Original file format');
  const saveBack = `${pixel} .pref-row[data-pref-label="Can save back to original"] input.switch`;
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.checked, saveBack), false);
  const pixelDefault = `${pixel} select[aria-label="Default action for Pixel Lab"]`;
  assert.deepEqual((await t.driver.observe(inspect, pixelDefault)).options.map(o => o.label),
    ['Ask every time', 'Edit a Copy with Immage Adjustments', 'Edit a Copy']);
  await click(t, saveBack);
  await until(async () => (await t.driver.observe(inspect, pixelDefault)).options.length === 4, 'Edit Original offered');
  assert((await t.driver.observe(inspect, pixelDefault)).options.some(o => o.label === 'Edit Original'));
  await untilPlugin(t, 'seed:pixellab', p => p.saveBack === true, 'saveBack saved');
  await click(t, saveBack);
  await until(async () => (await t.driver.observe(inspect, pixelDefault)).options.length === 3, 'Edit Original withdrawn');
  await click(t, `${pixel} .pref-row[data-pref-label="Several photos"] .stacker-segments button[data-value="layers"]`);
  await untilPlugin(t, 'seed:pixellab', p => p.editMulti === 'layers', 'layers saved');
  assert((await rowHint(t, pixel, 'Several photos')).includes('layers in one new document'), 'hint follows the delivery');
  await click(t, `${pixel} .pref-row[data-pref-label="Several photos"] .stacker-segments button[data-value="each"]`);
  await untilPlugin(t, 'seed:pixellab', p => p.editMulti === 'each', 'each restored');
  // changing the strategy resets options and the default action (f9f18b38/02ec5673)
  await choose(t, `${pixel} select[aria-label="Processing strategy for Pixel Lab"]`, 'generic');
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .plugin-mode-notice`), pixel), 'strategy change notice');
  assert.equal(await t.driver.observe(s => document.querySelector(`${s} .plugin-mode-notice`)?.textContent.trim(), pixel),
    'Strategy changed to Generic. Options and the default action start fresh.');
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} select[aria-label="Sends"]`), pixel), 'Sends row appears');
  assert.equal(await t.driver.observe(s => !!document.querySelector(`${s} select[aria-label="Copy format"]`), pixel), false);
  const sends = await t.driver.observe(inspect, `${pixel} select[aria-label="Sends"]`);
  assert.equal(sends.value, 'original');
  assert.deepEqual(sends.options.map(o => o.label), ['Original file', '16-bit TIFF', '8-bit TIFF', 'PSD']);
  assert.deepEqual(await t.driver.observe(s =>
    [...document.querySelectorAll(`${s} .pref-row[data-pref-label="Several photos"] .stacker-segments button`)].map(b => b.dataset.value), pixel),
  ['each', 'together'], 'generic delivery offers All together');
  await untilPlugin(t, 'seed:pixellab', p => p.strategy === 'generic' && p.editFormat === 'original' && p.defaultAction === 'ask',
    'strategy change saved');
  await choose(t, `${pixel} select[aria-label="Processing strategy for Pixel Lab"]`, 'raster');
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} select[aria-label="Copy format"]`), pixel), 'Copy format back');
  assert.equal((await t.driver.observe(inspect, `${pixel} select[aria-label="Copy format"]`)).value, '16tiff');

  // --- custom generic editor (02ec5673) ---
  const other = await cardSel(t, 'Other Lab');
  assert.deepEqual(await pills(t, other), ['Custom program', 'Generic']);
  assert.equal((await t.driver.observe(inspect, `${other} select[aria-label="Sends"]`)).value, 'original');
  assert.deepEqual(await t.driver.observe(s =>
    [...document.querySelectorAll(`${s} .pref-row[data-pref-label="Several photos"] .stacker-segments button`)].map(b => b.dataset.value), other),
  ['each', 'together']);
  // Original file sent without save-back: only Edit a Copy can be the default
  assert.deepEqual((await defaultMenu(t, other, 'Other Lab')).options.map(o => o.label), ['Ask every time', 'Edit a Copy']);

  // --- Helicon Focus preset card (macOS/Windows only; 5ca50014) ---
  if (heliconPreset) {
    const hel = await cardSel(t, 'Helicon Focus');
    assert.equal(await t.driver.observe(s => !!document.querySelector(`${s} .pref-row[data-pref-label="Name"]`), hel),
      false, 'the Helicon preset card has no Name row');
    assert.equal(await t.driver.observe(s =>
      document.querySelector(`${s} .pref-row[data-pref-label="Background Auto DNG"] input.switch`)?.checked, hel), true);
    assert.deepEqual((await defaultMenu(t, hel, 'Helicon Focus')).options.map(o => o.label),
      ['Ask every time', 'RAWs', '16-bit TIFFs', 'Auto DNG']);
  }

  // --- layout: every row stays inside its card (214a1475) ---
  const overflow = await t.driver.observe(s => [...document.querySelectorAll(s)].map(card => {
    const c = card.getBoundingClientRect();
    const bad = [...card.querySelectorAll('.pref-row')].filter(row => {
      const r = row.getBoundingClientRect();
      return r.right > c.right + 1 || r.left < c.left - 1;
    }).length;
    return { title: card.querySelector('h4')?.textContent.trim(), bad };
  }), cards);
  assert(overflow.every(c => c.bad === 0), `rows inside their cards: ${JSON.stringify(overflow)}`);

  // --- chooser previews (214a1475) ---
  let spec = await previewSpec(t, pc, 'Edit in PhotoCraft');
  assert.deepEqual(spec.chips, ['1 photo', '1 TIFF']);
  assert.equal(spec.lead, 'How do you want to open DSC04812.TIF?');
  assert.deepEqual(spec.modes.map(m => m.label), ['Edit a Copy with Immage Adjustments', 'Edit a Copy', 'Edit Original']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'copy-with-adjustments');
  assert.deepEqual(spec.banners, []);
  await closePreview(t, pc);

  spec = await previewSpec(t, macro, 'Stack in Macro Studio');
  assert.deepEqual(spec.chips, ['3 photos', '3 RAW']);
  assert.equal(spec.lead, 'How should Macro Studio get these 3 frames?');
  assert.deepEqual(spec.modes.map(m => m.label), ['Raws', '16-bit TIFFs']);
  const macroRaw = spec.modes.find(m => m.value === 'raw');
  assert.equal(macroRaw.checked, true);
  assert.equal(macroRaw.tag, 'Preferences default');
  assert(spec.banners.some(b => b.includes('Opened with ⌥ Option. Your default, RAWs, is selected.')), JSON.stringify(spec.banners));
  await closePreview(t, macro);

  spec = await previewSpec(t, pr, 'Process in DxO PureRAW');
  assert.deepEqual(spec.chips, ['1 photo', '1 RAW']);
  assert.equal(spec.lead, 'How do you want to open DSC04812.ARW?');
  assert.deepEqual(spec.modes.map(m => m.label), ['Process Original RAW', 'Process a RAW Copy']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'original');
  assert(spec.banners.some(b => b.includes('Opened with ⌥ Option. Your default, Process Original RAW, is selected.')),
    JSON.stringify(spec.banners));
  await closePreview(t, pr);

  // RAW Lab: the copy offer is off again, so one mode; turning it on offers two
  spec = await previewSpec(t, raw, 'Process in RAW Lab');
  assert.deepEqual(spec.modes.map(m => m.label), ['Process Original RAW']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'original');
  await closePreview(t, raw);
  await click(t, rawCopySwitch);
  await until(async () => (await defaultMenu(t, raw, 'RAW Lab')).options.length === 3, 'copy offer on again');
  spec = await previewSpec(t, raw, 'Process in RAW Lab');
  assert.deepEqual(spec.modes.map(m => m.label), ['Process Original RAW', 'Process a RAW Copy']);
  await closePreview(t, raw);

  spec = await previewSpec(t, stack, 'Stack in Stack Lab');
  assert.deepEqual(spec.chips, ['3 photos', '3 RAW']);
  assert.equal(spec.lead, 'How should Stack Lab get these 3 frames?');
  assert.deepEqual(spec.modes.map(m => m.label), ['RAWs', '16-bit TIFFs']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'raw');
  assert.deepEqual(spec.banners, []);
  await closePreview(t, stack);

  // Zerene Stacker: the stored RAW default cannot run on a rendered-only stacker
  spec = await previewSpec(t, zerene, 'Stack in Zerene Stacker');
  assert.deepEqual(spec.modes.map(m => m.label), ['16-bit TIFFs']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'tiff');
  assert(spec.banners.some(b => b.includes('Your default, RAWs, can’t run on this selection.')), JSON.stringify(spec.banners));
  assert(spec.banners.some(b => b.includes('This stacker requires rendered photos. Choose 16-bit TIFFs.')),
    JSON.stringify(spec.banners));
  await closePreview(t, zerene);

  spec = await previewSpec(t, pixel, 'Edit in Pixel Lab');
  assert.deepEqual(spec.chips, ['1 photo', '1 TIFF']);
  assert.deepEqual(spec.modes.map(m => m.label), ['Edit a Copy with Immage Adjustments', 'Edit a Copy']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'copy-with-adjustments');
  await closePreview(t, pixel);

  spec = await previewSpec(t, other, 'Edit in Other Lab');
  assert.deepEqual(spec.modes.map(m => m.label), ['Edit a Copy']);
  assert.equal(spec.modes.find(m => m.checked)?.value, 'copy');
  await closePreview(t, other);

  if (heliconPreset) {
    const hel = await cardSel(t, 'Helicon Focus');
    spec = await previewSpec(t, hel, 'Stack in Helicon Focus');
    assert.deepEqual(spec.modes.map(m => m.label), ['RAWs', '16-bit TIFFs', 'Auto DNG']);
    await closePreview(t, hel);
  }
  await t.evidence('plugins-chooser-preview');

  // --- name editing and removal (214a1475) ---
  const nameField = `${other} .pref-row[data-pref-label="Name"] input.field`;
  await click(t, nameField);
  await t.driver.chord('\uE009', 'a');
  await t.driver.enterPrivateText(nameField, 'Renamed Lab');
  await t.driver.keys('\uE004');
  await until(() => t.driver.observe(s =>
    [...document.querySelectorAll(`${s} h4`)].some(h => h.textContent.trim() === 'Renamed Lab'), cards), 'card title follows the name');
  await untilPlugin(t, 'seed:otherlab', p => p.name === 'Renamed Lab', 'name saved');
  await click(t, nameField);
  await t.driver.chord('\uE009', 'a');
  await t.driver.keys('\uE003');
  await t.driver.keys('\uE004');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'rec-otherlab', nameField),
    'an empty name falls back to the application file name');
  const before = (await readPlugins(t)).length;
  await click(t, `${other} button.btn.danger`);
  await until(() => t.driver.observe(() =>
    ![...document.querySelectorAll('ul.plugin-list strong')].some(e => e.textContent.trim() === 'rec-otherlab')), 'list row removed');
  await untilList(t, list => list.length === before - 1 && !list.some(p => p.id === 'seed:otherlab'), 'removal saved');
  assert.equal(await t.driver.observe(s =>
    [...document.querySelectorAll(`${s} h4`)].some(h => h.textContent.trim() === 'rec-otherlab'), cards), false, 'card removed');

  // --- the isolated profile keeps the edited programs across a restart ---
  await click(t, '.prefs-foot button');
  await t.restart();
  await openPluginsPrefs(t);
  const macroAfter = await cardSel(t, 'Macro Studio');
  assert.equal((await defaultMenu(t, macroAfter, 'Macro Studio')).value, 'raw', 'reset default survives a restart');
  const rawAfter = await cardSel(t, 'RAW Lab');
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.checked,
    `${rawAfter} .pref-row[data-pref-label="Offer Process a RAW Copy"] input.switch`), true, 'rawCopy survives a restart');
  assert.equal(await t.driver.observe(() =>
    [...document.querySelectorAll('ul.plugin-list strong')].some(e => e.textContent.trim() === 'rec-otherlab')), false,
  'a removed program stays removed');
  await t.evidence('plugins-after-restart');
  await click(t, '.prefs-foot button');

  t.measure({ name: 'edit-in-plugin-prefs',
    commits: ['67e17111', '5ca50014', '2168eecf', 'f69cbaaf', '3a500bc4', '4d54d772', '6710d18a', 'f9f18b38', '14bc1e89', '02ec5673', '0210805d', '214a1475'],
    limitation: 'Preferences side only: no Edit In handoff is launched (recorder scripts stand in for external editors). The Helicon Focus preset card exists only on macOS/Windows (plugins.ts KINDS); on Linux its handoff rows are covered through custom Focus Stacker programs. Card Choose buttons and the Results folder picker open native dialogs and are not driven. English interface assumed.' });
}

export async function editInPluginAdd(t) {
  const ua = await t.driver.observe(() => navigator.userAgent);
  if (!/Linux/.test(ua)) throw new Blocked('edit-in-plugin-add fixtures target Linux discovery ($HOME/.local/bin and .desktop files); macOS/Windows discovery needs platform-specific fixtures');
  const home = t.isolatedHome;
  if (typeof home !== 'string' || !home) throw new Blocked(
    'edit-in-plugin-add needs the runner to launch the app with HOME inside the run profile and expose it as t.isolatedHome (Linux discovery reads $HOME/.local/bin and $HOME/.local/share/applications); see the case header');

  await seedPlugins(t, []);

  // fixture applications inside the run's own isolated home and fixture folder
  const gimp = await recorder(t, 'gimp');
  const zerene = await recorder(t, 'zerene-stacker');
  const captureOne = await recorder(t, 'Capture One');
  const myEditor = await recorder(t, 'my-editor');
  const dupA = await recorder(t, join('dup-a', 'gimp'));
  const dupB = await recorder(t, join('dup-b', 'gimp'));
  const bin = join(home, '.local', 'bin');
  const appsDir = join(home, '.local', 'share', 'applications');
  await mkdir(bin, { recursive: true });
  await mkdir(appsDir, { recursive: true });
  const photocraft = join(bin, 'photocraft');
  await writeFile(photocraft, RECORDER, { mode: 0o700 });
  const desktop = (file, exec) => writeFile(join(appsDir, file),
    `[Desktop Entry]\nType=Application\nName=${file}\nExec="${exec}" %F\n`);
  await desktop('gui-test-gimp.desktop', gimp);
  await desktop('gui-test-zerene.desktop', zerene);
  await desktop('gui-test-capture-one.desktop', captureOne);
  await desktop('gui-test-my-editor.desktop', myEditor);
  await desktop('gui-test-dup-a.desktop', dupA);
  await desktop('gui-test-dup-b.desktop', dupB);
  // enough applications to overflow the list, as a Mac's /Applications does (#162)
  for (let i = 0; i < 40; i++) {
    await desktop(`gui-test-filler-${i}.desktop`, await recorder(t, join('filler', `filler-${i}`)));
  }

  await openPluginsPrefs(t);

  const candidate = path => `.plugin-apps button[title=${JSON.stringify(path)}]`;
  const candidateInfo = path => t.driver.observe(s => {
    const b = document.querySelector(s);
    if (!b) return null;
    return { disabled: b.disabled, pressed: b.getAttribute('aria-pressed'),
      name: [...b.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(''),
      smalls: [...b.querySelectorAll('small')].map(x => x.textContent.trim()) };
  }, candidate(path));
  const detectText = () => t.driver.observe(() =>
    document.querySelector('.plugin-detect')?.textContent.replace(/\s+/g, ' ').trim());
  const addButton = () => t.driver.observe(() => document.querySelector('.plugin-add-actions .btn.primary')?.textContent.trim());
  // read before anything scrolls to the button: selecting a program must leave Add in view (#162)
  const assertAddInView = async label => {
    const view = await t.driver.observe(() => {
      const pane = document.querySelector('.prefs-scroll').getBoundingClientRect();
      const button = document.querySelector('.plugin-add-actions .btn.primary');
      const box = button.getBoundingClientRect();
      const list = document.querySelector('.plugin-apps');
      return { overflows: list.scrollHeight > list.clientHeight,
        inside: box.top >= pane.top && box.bottom <= pane.bottom,
        onTop: button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
    });
    assert.deepEqual(view, { overflows: true, inside: true, onTop: true }, `Add stays in view: ${label}`);
  };
  const statusText = () => t.driver.observe(() => document.querySelector('.plugin-add output')?.textContent.trim());
  const openAdd = async () => {
    // never click the trigger while the panel is still open: the click would
    // toggle it shut instead of open
    await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') !== 'true', addTrigger),
      'Add panel closed before reopening');
    await click(t, addTrigger);
    await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', addTrigger),
      'Add panel open');
    await until(() => t.driver.observe(s => !!document.querySelector(s), candidate(photocraft)), 'discovery finished');
  };
  // Cancel closes the panel and returns focus to the trigger; wait for the
  // close before reopening, or the next trigger click would toggle it shut
  const closeAdd = async () => {
    await textButton(t, '#add-program .plugin-add-actions', 'Cancel');
    await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'false', addTrigger),
      'Add panel closed with Cancel');
  };

  // --- discovery lists recognized and custom candidates (6710d18a) ---
  await openAdd();
  assert.equal(await t.driver.observe(() => document.querySelector('.plugin-apps')?.getAttribute('aria-label')),
    'Applications found');
  const pc = await candidateInfo(photocraft);
  assert(pc && !pc.disabled, 'recognized PhotoCraft candidate offered');
  assert.equal(pc.name, 'PhotoCraft');
  assert.equal(pc.smalls[0], 'Preset: PhotoCraft');
  for (const [path, name] of [[gimp, 'gimp'], [zerene, 'Zerene Stacker'], [captureOne, 'Capture One'], [myEditor, 'my-editor']]) {
    const info = await candidateInfo(path);
    assert(info && !info.disabled, `candidate ${name} offered`);
    assert.equal(info.name, name);
    assert.equal(info.smalls[0], 'No preset · choose a strategy');
  }
  // same-name candidates show their paths
  for (const path of [gimp, dupA, dupB]) {
    const info = await candidateInfo(path);
    assert(info.smalls.includes(path), `same-name candidate shows its path: ${JSON.stringify(info.smalls)}`);
  }
  await t.evidence('plugins-add-discovery');

  // --- recognized candidate: detect box, add, status, focus jump, duplicate ---
  await click(t, candidate(photocraft));
  await until(async () => (await detectText())?.includes('Recognized: PhotoCraft.'), 'recognized detect box');
  const recognized = await detectText();
  assert(recognized.includes('Applies the Preset: PhotoCraft'), recognized);
  await assertAddInView('recognized program');
  assert(recognized.includes('a Raster Editor offering Edit a Copy with Immage Adjustments, Edit a Copy, Edit Original. Default action: Ask every time.'),
    recognized);
  assert.equal(await addButton(), 'Add PhotoCraft');
  await click(t, '.plugin-add-actions .btn.primary');
  await until(async () => (await statusText()) === 'PhotoCraft added with the PhotoCraft preset.', 'add success status');
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'false', addTrigger),
    'panel closed after add');
  await until(() => t.driver.observe(() =>
    document.activeElement?.closest('section.pref-card')?.querySelector('h4')?.textContent.trim() === 'PhotoCraft'),
  'focus jumps to the new PhotoCraft card');
  await untilList(t, list => list.some(p => p.kind === 'photocraft' && p.app === photocraft && p.name === 'PhotoCraft'),
    'preset saved to plugins.json');

  // the discovered candidate is now a duplicate; Cancel adds nothing
  await openAdd();
  const dup = await candidateInfo(photocraft);
  assert(dup.disabled, 'recognized candidate disabled once added');
  assert.equal(dup.smalls[0], 'Already added');
  const count = (await readPlugins(t)).length;
  await closeAdd();
  assert(await t.driver.observe(s => document.activeElement === document.querySelector(s), addTrigger),
    'focus returns to the trigger');
  assert.equal((await readPlugins(t)).length, count, 'Cancel added nothing');

  // --- custom candidate with a suggestion: strategy radiogroup and add ---
  await openAdd();
  await click(t, candidate(gimp));
  await until(async () => (await detectText())?.includes('No preset for gimp.'), 'unsupported detect box');
  assert((await detectText()).includes('suggested: Raster Editor'), 'gimp suggests the Raster Editor strategy');
  const strategies = await t.driver.observe(s => [...document.querySelectorAll(`${s} button[role="radio"]`)].map(b => ({
    label: b.querySelector('.edit-in-label')?.textContent.replace(/\s+/g, ' ').trim(),
    description: b.querySelector('.edit-in-description')?.textContent.trim(),
    checked: b.getAttribute('aria-checked') === 'true',
  })), strategyGroup);
  assert.deepEqual(strategies.map(s => s.label),
    ['Raster Editor suggested', 'RAW Preprocessor', 'Focus Stacker', 'Generic']);
  assert.equal(strategies.find(s => s.checked)?.label, 'Raster Editor suggested');
  assert(strategies[0].description.includes('Pixel editors'), strategies[0].description);
  // arrow keys move and choose within the radiogroup
  await click(t, `${strategyGroup} button[aria-checked="true"]`);
  await t.driver.keys('\uE015');
  await until(() => t.driver.observe(s =>
    document.querySelector(`${s} button[aria-checked="true"] .edit-in-label`)?.textContent.trim() === 'RAW Preprocessor', strategyGroup),
  'ArrowDown chooses the next strategy');
  await t.driver.keys('\uE013');
  await until(() => t.driver.observe(s =>
    document.querySelector(`${s} button[aria-checked="true"] .edit-in-label`)?.textContent.replace(/\s+/g, ' ').trim() === 'Raster Editor suggested',
  strategyGroup), 'ArrowUp chooses the previous strategy');
  assert.equal(await addButton(), 'Add gimp');
  await click(t, '.plugin-add-actions .btn.primary');
  await until(async () => (await statusText()) === 'gimp added as a Raster Editor.', 'custom add status');
  await until(() => t.driver.observe(() =>
    document.activeElement?.closest('section.pref-card')?.querySelector('h4')?.textContent.trim() === 'gimp'),
  'focus jumps to the gimp card');
  await untilList(t, list => list.some(p => p.kind === 'custom' && p.app === gimp && p.strategy === 'raster' && p.name === 'gimp'),
    'custom program saved');
  const gimpCard = await cardSel(t, 'gimp');
  assert.deepEqual(await pills(t, gimpCard), ['Custom program', 'Raster Editor']);
  assert(await t.driver.observe(s => !!document.querySelector(`${s} select[aria-label="Copy format"]`), gimpCard),
    'raster rows on the added card');

  // --- a Zerene Stacker candidate suggests Focus Stacker and adds rendered-only ---
  await openAdd();
  await click(t, candidate(zerene));
  await until(async () => (await detectText())?.includes('No preset for Zerene Stacker.'), 'zerene detect box');
  assert((await detectText()).includes('suggested: Focus Stacker'));
  assert.equal(await addButton(), 'Add Zerene Stacker');
  await click(t, '.plugin-add-actions .btn.primary');
  await until(async () => (await statusText()) === 'Zerene Stacker added as a Focus Stacker.', 'zerene added');
  const zCard = await cardSel(t, 'Zerene Stacker');
  assert.equal(await t.driver.observe(s => !!document.querySelector(`${s} .pref-row[data-pref-label="Background Auto DNG"]`), zCard),
    false, 'no Background Auto DNG row for the added Zerene Stacker');
  await click(t, `${zCard} details.pref-reveal > summary`);
  await until(() => t.driver.observe(s => document.querySelectorAll(`${s} .plugin-modes input.switch`).length === 1, zCard),
    'one zerene mode');

  // --- Capture One suggests Generic; a plain app has no suggestion ---
  await openAdd();
  await click(t, candidate(captureOne));
  await until(async () => (await detectText())?.includes('No preset for Capture One.'), 'capture one detect box');
  assert((await detectText()).includes('suggested: Generic'));
  await assertAddInView('custom program');
  await closeAdd();
  await openAdd();
  await click(t, candidate(myEditor));
  await until(async () => (await detectText())?.includes('No preset for my-editor.'), 'plain detect box');
  const plain = await detectText();
  assert(plain.includes('Choose how Immage hands photos to it.'), plain);
  assert(!plain.includes('suggested'), plain);
  assert.equal(await t.driver.observe(s =>
    document.querySelector(`${s} button[aria-checked="true"] .edit-in-label`)?.textContent.trim(), strategyGroup), 'Generic',
  'no suggestion: Generic is the standing choice');
  await closeAdd();
  await click(t, '.prefs-foot button');

  t.measure({ name: 'edit-in-plugin-add',
    commits: ['6710d18a', 'f9f18b38', '14bc1e89', '02ec5673', '0210805d', '214a1475'],
    limitation: 'Linux discovery only, with the runner-supplied isolated HOME (t.isolatedHome) holding fixture applications; real machine applications also appear in the list and are ignored. The Other… system picker and card Choose buttons open native dialogs and are not driven; no external application is launched (recorders stand in). macOS/Windows discovery needs platform-specific fixtures and remains manual.' });
}
