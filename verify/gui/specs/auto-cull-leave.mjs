// SPDX-License-Identifier: GPL-3.0-or-later
// Leaving an Auto Cull review: opening the Find card, or going from the grid to editing, puts the review away as Keep for
// later does. The bar and the review's badges go, the grid is the plain grid again, and the cull's row in the Culling card
// brings the same review back.
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect } from '../support/controls.mjs';
import { SHARP, SOFT, openCulling } from './auto-cull.mjs';

const RUN_MS = 300000;
const go = '.culling-card .cull-go';
// the open folder's own row of the card's Unfinished culls
const resume = '.culling-card .cull-left-row.current .cull-left-go';
const findFolded = '.find-pop .panel-title-label[aria-expanded="false"]';
const ran = () => document.querySelector('.cull-pill-main') ? false : !!document.querySelector('.cull-bar');
const failedNow = () => !!document.querySelector('.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn');
// the review on show (read-only): its bar, its badges and By set rows
const review = () => ({ bar: !!document.querySelector('.cull-bar'),
  marks: document.querySelectorAll('.filmstrip.grid .cull-badge, .filmstrip.grid .cg-card, .filmstrip.grid .cg-band.cg-set').length,
  grid: !!document.querySelector('.filmstrip.grid') });
const gone = r => r.grid && !r.bar && r.marks === 0;

async function resumeReview(t, label) {
  await openCulling(t);
  await until(() => t.driver.observe(s => !!document.querySelector(s), resume), `${label}: the Culling card lists the cull`, 30000);
  await t.evidence(`leave-${label}-saved`);
  await click(t, resume);
  await until(() => t.driver.observe(review).then(r => r.bar), `${label}: Resume brings the bar back`);
  // Resume goes on to the first set not reviewed, in Compare; Escape leaves it over the review
  const compare = '.culling-backdrop .lbc-panes';
  await until(() => t.driver.observe(s => !!document.querySelector(s), compare), `${label}: Resume opens the first set not reviewed`, 30000);
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(() => !document.querySelector('.culling-backdrop')), `${label}: Escape closes Compare`);
  assert((await t.driver.observe(review)).bar, `${label}: the review stays when Compare closes`);
}

export async function autoCullLeave(t) {
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, SHARP.length + SOFT.length),
    'the test photos are listed', 120000);
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');

  // Focus mode: Culling and Find take turns in the column, so Find is folded while the review is up
  await click(t, 'button[data-tour="prefs"]');
  const focus = '[data-pref-label="Focus mode"] input.switch';
  await until(() => t.driver.observe(s => !!document.querySelector(s), focus), 'Focus mode setting');
  if (!await t.driver.observe(s => document.querySelector(s).checked, focus)) await click(t, focus);
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');

  // a run: the bar comes up over the grid
  await openCulling(t);
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await t.driver.observe(failedNow)) throw new Error('the Auto Cull run failed');
    return await t.driver.observe(ran);
  }, 'the run finishes', RUN_MS);
  await pause(800);
  await t.evidence('leave-a-review');
  assert(await t.driver.observe(s => !!document.querySelector(s), findFolded), 'Find is folded while the review is shown (Focus mode keeps one card open)');

  // A. opening Find puts the review away
  await click(t, findFolded);
  const afterFind = await until(() => t.driver.observe(review).then(r => gone(r) && r), 'opening Find closes the review', 10000)
    .catch(async e => { throw new Error(`${e.message}; seen ${JSON.stringify(await t.driver.observe(review))}`); });
  assert(!await t.driver.observe(s => !!document.querySelector(s), findFolded), 'the Find card is open');
  await t.evidence('leave-b-find');
  console.log('CHECK-A', JSON.stringify(afterFind));
  await resumeReview(t, 'find');

  // B. going to editing puts the review away; back in the grid it stays away until resumed
  await click(t, '.rail .library-toggle');
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'the editor is shown');
  await pause(500);
  await t.evidence('leave-c-editing');
  await click(t, '.rail .library-toggle');
  const back = await until(() => t.driver.observe(review).then(r => gone(r) && r), 'back in the grid, the review is not shown', 10000)
    .catch(async e => { throw new Error(`${e.message}; seen ${JSON.stringify(await t.driver.observe(review))}`); });
  await t.evidence('leave-d-grid');
  console.log('CHECK-B', JSON.stringify(back));
  await resumeReview(t, 'editing');
  t.measure({ name: 'auto-cull-leave' });
}
