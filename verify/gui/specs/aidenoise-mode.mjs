// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
//
// AI Denoise in place is opted into. A fresh profile works with DNG files: on a
// RAW the section has Denoise… and no switch. In place, in Preferences, opens a warning that
// names darktable, with the focus on the safe answer; Escape changes nothing and
// leaves Preferences open.
// Accepting it keeps Denoise… and its dialog: the loupe, Amount, Detail and
// Sharpening. Cancel changes nothing; Denoise puts the edit on the photo, whose
// switch and sliders then show, and it is prepared; Stop ends that and Prepare
// starts it again. Back on DNG files, a photo that has the edit
// keeps its switch until it is turned off. On a RAW fixture; runs alone.
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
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

const dialogState = t => t.driver.observe(() => {
  const q = s => document.querySelector(`.modal.denoise ${s}`), box = document.querySelector('.modal.denoise')?.getBoundingClientRect();
  if (!box) return null;
  const c = q('.denoise-view canvas');
  return {
    piece: !!c && c.width > 100 && !q('.denoise-state'), error: q('.denoise-state.error')?.textContent ?? null,
    overview: !!q('.denoise-overview .nav-rect'), sharpening: document.querySelectorAll('.denoise-sharpening [data-control-id]').length,
    sliders: ['#denoise-amount', '#denoise-detail'].map(q).filter(Boolean).map(e => Number(e.value)),
    sum: c && c.width > 100 ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data.reduce((h, v) => (h * 31 + v) | 0, 7) : 0,
    fits: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
  };
});
const loupe = t => until(async () => {
  const d = await dialogState(t);
  assert(!d?.error, d?.error);
  return d?.piece && d;
}, 'the piece in the loupe', 120000);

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
  s = await until(async () => { const x = await look(t); return !x.dialog && chosen(x) === 'In place' && x; }, 'the choice made');
  assert.equal(s.toggle, null, 'no switch before the photo has the edit');
  assert(s.buttons.includes('Denoise…'), 'the same action as for a DNG');
  await until(async () => await mode(t) === 'inplace', 'the choice saved');
  await t.evidence('preference');
  await closePrefs(t);
  await t.evidence('in-place');

  await textButton(t, P, 'Denoise…');
  let d = await loupe(t);
  assert.equal(d.sliders.length, 2, 'Amount and Detail');
  assert.equal(d.sliders[1], 0, 'Detail starts at 0');
  assert(d.sharpening > 0, 'the photo\'s Sharpening');
  assert(d.overview && d.fits, 'the small photo to drag on, all in the window');
  await t.evidence('in-place-dialog');
  // a Sharpening drag shows in the loupe; the photo's own slider stays
  const sharpenBefore = d.sum;
  const amount = '.denoise-sharpening [data-control-id] input[type="range"]';
  const slider = await reveal(t, amount);
  await t.driver.drag({ x: slider.bounds.x + 8, y: slider.y }, { x: slider.bounds.x + slider.bounds.width * .8, y: slider.y });
  await until(async () => (await loupe(t)).sum !== sharpenBefore, 'the sharpened piece in the loupe', 60000);
  await t.evidence('in-place-sharpened');
  await textButton(t, '.modal.denoise', 'Cancel');
  await until(async () => !(await dialogState(t)), 'the dialog closed');
  assert.equal((await look(t)).toggle, null, 'Cancel changes nothing');
  assert.equal(await t.driver.observe(p => Number(document.querySelector(`${p} [data-control-id="usm_amount"] input[type="range"]`)?.value ?? NaN), P), 0,
    'Cancel leaves the photo\'s Sharpening');
  await textButton(t, P, 'Denoise…');
  await loupe(t);
  await textButton(t, '.modal.denoise .modal-foot', 'Denoise');
  await until(async () => (await look(t)).toggle === true, 'the edit on the photo');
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
