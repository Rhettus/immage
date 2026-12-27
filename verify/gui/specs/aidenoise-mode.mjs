// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
//
// AI Denoise in place is opted into. A fresh profile works with DNG files: on a
// RAW the section has Denoise… and no switch. In place, in Preferences, opens a warning that
// names darktable, with the focus on the safe answer; Escape changes nothing and
// leaves Preferences open.
// Accepting it shows the switch. Turned on, the photo is prepared; Stop ends
// that and Prepare starts it again. Back on DNG files, a photo that has the edit
// keeps its switch until it is turned off. On a RAW fixture; runs alone.
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { Blocked, panel, textButton } from '../support/scenario.mjs';

const P = '[data-panel-id="detail"]', DIALOG = '[role="alertdialog"]';
const TOGGLE = `${P} [data-control-id="aidn_on"]`;
const look = t => t.driver.observe((p, d) => {
  const q = s => document.querySelector(s), dialog = q(d), r = dialog?.getBoundingClientRect();
  return {
    prefs: !!q('.prefs'), inPanel: !!q(`${p} [data-section-id="AI Denoise"] [role=radio]`),
    modes: [...document.querySelectorAll('[data-pref-label="AI Denoise"] [role=radio]')].map(e => [e.textContent, e.getAttribute('aria-checked') === 'true']),
    toggle: q(`${p} [data-control-id="aidn_on"] input`)?.checked ?? null,
    buttons: [...document.querySelectorAll(`${p} button`)].map(e => e.textContent).filter(Boolean),
    status: q(`${p} .aidn-text`)?.textContent ?? null,
    dialog: dialog?.textContent ?? null, focus: document.activeElement?.textContent ?? null,
    fits: !r || (r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth),
  };
}, P, DIALOG);
const mode = async t => JSON.parse(await t.runtimeRead('settings.json') ?? '{}')['immage.aidenoiseMode'] ?? null;
const chosen = s => s.modes.find(([, on]) => on)?.[0];
const choose = (t, n) => click(t, `[data-pref-label="AI Denoise"] [role=radio]:nth-of-type(${n})`);
const openPrefs = async t => {
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', 'General');
  return until(async () => { const x = await look(t); return x.modes.length === 2 && x; }, 'the AI Denoise preference');
};
const closePrefs = async t => {
  await click(t, '.prefs-foot button');
  await until(async () => !(await look(t)).prefs, 'Preferences closed');
};

export async function aidenoiseMode(t) {
  if (!t.fixture.raw) throw new Blocked('aidenoise-mode needs a RAW as the configured fixture');
  await panel(t, 'detail');
  let s = await look(t);
  assert.equal(s.inPanel, false, 'the choice is in Preferences only');
  assert.equal(s.toggle, null, 'no switch for the edit in place');
  assert(s.buttons.includes('Denoise…'), `the DNG action: ${s.buttons}`);
  await t.evidence('default-dng');

  s = await openPrefs(t);
  assert.equal(chosen(s), 'DNG file', 'DNG files are the default');
  await choose(t, 2);
  s = await until(async () => { const x = await look(t); return x.dialog && x; }, 'the warning');
  assert.match(s.dialog, /darktable and other apps cannot show these edits/);
  assert.equal(s.focus, 'Keep DNG files');
  assert(s.fits, 'the warning fits in the window');
  await t.evidence('warning');
  await t.driver.keys('\uE00C');
  s = await until(async () => { const x = await look(t); return !x.dialog && x; }, 'the warning closed');
  assert.equal(chosen(s), 'DNG file');
  assert(s.prefs, 'Escape closes only the warning');
  assert.equal(s.toggle, null);
  assert.notEqual(await mode(t), 'inplace', 'Escape turns nothing on');

  await choose(t, 2);
  await textButton(t, DIALOG, 'Turn on in place');
  s = await until(async () => { const x = await look(t); return x.toggle === false && x; }, 'the switch, off');
  assert.equal(chosen(s), 'In place');
  assert(!s.buttons.includes('Denoise…'));
  await until(async () => await mode(t) === 'inplace', 'the choice saved');
  await t.evidence('preference');
  await closePrefs(t);
  await t.evidence('in-place');

  await click(t, `${TOGGLE} input`);
  await until(async () => /Preparing/.test((await look(t)).status), 'preparing');
  await textButton(t, P, 'Stop');
  await until(async () => /Stopped/.test((await look(t)).status), 'stopped', 60000);
  await t.evidence('stopped');
  await textButton(t, P, 'Prepare');
  await until(async () => /Preparing/.test((await look(t)).status), 'preparing again');

  await openPrefs(t);
  await choose(t, 1);
  s = await until(async () => { const x = await look(t); return chosen(x) === 'DNG file' && x; }, 'DNG files again');
  assert.equal(s.dialog, null, 'going back asks nothing');
  await closePrefs(t);
  s = await look(t);
  assert.equal(s.toggle, true, 'the edit on the photo stays in view');
  assert(s.buttons.includes('Denoise…'));
  await t.evidence('dng-with-edit');
  await click(t, `${TOGGLE} input`);
  await until(async () => (await look(t)).toggle === null, 'the switch gone with the edit');
}
