// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull's Apply reaches the library: after a run and changes made in the review (K and X in the lightbox and
// in the By-set grid), Apply flags exactly the photos the review left as rejects. The grid's reject marks must
// agree with the decisions right after Apply, after the review is closed, and after a relaunch reads the folder
// again (from the app's cached rows). A reported failure: the photos showed unrejected in the library after Apply.
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, inspect } from '../support/controls.mjs';
import { choose } from '../support/scenario.mjs';
import { dismissTour } from './smoke.mjs';
import { SHARP, SOFT, allTiles, clickTile, closeLightbox, openCulling, openLightbox, run, tile } from './auto-cull.mjs';

const NAMES = [...SHARP, ...SOFT];
// RAW+JPEG pairs (the runner copies a corpus RAW with a .JPG twin): one stack tile each, the RAW its cover
export const PAIRS = ['cull-pair-01', 'cull-pair-02'];
export const STARRED_PAIRS = ['cull-star-01', 'cull-star-02'];
export const STACK_DENOISE = 'cull-star-01_raw-denoise.dng';
const PREVIEW = '.culling-backdrop';
const STACK_PICKER = `${PREVIEW} select.culling-stack-file`;
const card = '.cull-card';
const applyButton = `${card} .cull-actions .btn.primary`;
const undoButton = `${card} .cull-actions .btn:not(.primary)`;
const folderView = '.cull-view [data-view="folder"]';
const setView = '.cull-card .cull-view [data-view="set"]';

// the five test photos as the grid shows them: their cull verdict and whether the library has them rejected
async function marks(t, names = NAMES) {
  const tiles = await allTiles(t);
  const out = {};
  for (const n of names) {
    const x = tiles.find(c => c.name.startsWith(n + '.'));
    assert(x, `${n} is in the grid`);
    out[n] = { badge: x.badge, rejected: x.rejectedFlag };
  }
  return out;
}
async function chooseView(t, sel, label) {
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-checked') !== 'true', sel)) await click(t, sel);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-checked') === 'true', sel), `${label} is chosen`);
}
const verdict = (t, n) => tile(t, n).then(x => x?.badge ?? null);
async function grid(t) {
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  for (const n of NAMES) await until(async () => !!(await tile(t, n)), `${n} is in the grid`, 60000);
}
async function rateStackJpeg(t, stem, hasDenoise = false) {
  await openLightbox(t, stem, `Open ${stem}`);
  const picker = await until(() => t.driver.observe(inspect, STACK_PICKER), `${stem} stack file selector`);
  const labels = picker.options.map(o => o.label);
  assert(labels.includes(`${stem}.JPG`), `${stem} selector lists its JPEG: ${JSON.stringify(labels)}`);
  if (hasDenoise) {
    assert(labels.includes(STACK_DENOISE), `${stem} selector lists its denoise DNG: ${JSON.stringify(labels)}`);
    const dng = picker.options.find(o => o.label === STACK_DENOISE);
    await choose(t, STACK_PICKER, dng.value);
    await until(() => t.driver.observe(s => document.querySelector(s)?.value, STACK_PICKER).then(v => v === dng.value),
      'the denoise DNG can be selected');
  }
  const jpeg = picker.options.find(o => o.label === `${stem}.JPG`);
  await choose(t, STACK_PICKER, jpeg.value);
  await until(() => t.driver.observe(s => document.querySelector(s)?.value, STACK_PICKER).then(v => v === jpeg.value),
    `${stem} JPEG is selected`);
  await click(t, `${PREVIEW} .culling-rating-controls button[aria-label="1 stars"]`);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true',
    `${PREVIEW} .culling-rating-controls button[aria-label="1 stars"]`),
    `${stem} JPEG receives one star`);
  await closeLightbox(t, `Rate ${stem} JPEG`);
}
async function compareStackSelector(t) {
  await clickTile(t, STARRED_PAIRS[0]);
  await t.driver.keys('f');
  await until(() => t.driver.observe(s => !!document.querySelector(s), `${PREVIEW} .lbc-switch`),
    'the starred stack has a Single/Compare switch');
  const compare = `${PREVIEW} .lbc-switch button:last-child`;
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') !== 'true', compare)) await click(t, compare);
  await until(() => t.driver.observe(s => !!document.querySelector(s), `${PREVIEW} .lbc-pane`),
    'the starred stack opens in Compare');
  const options = await t.driver.observe(s => [...document.querySelectorAll(s)]
    .map(select => [...select.options].map(option => option.label)), `${PREVIEW} .lbc-header select.culling-stack-file`);
  assert(options.some(labels => labels.includes(`${STARRED_PAIRS[0]}.JPG`) && labels.includes(STACK_DENOISE)),
    `a Compare pane lists the starred stack JPEG and denoise DNG: ${JSON.stringify(options)}`);
  await t.evidence('auto-cull-apply-compare-stack-selector');
  const single = `${PREVIEW} .lbc-switch button:first-child`;
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') !== 'true', single)) await click(t, single);
  await until(() => t.driver.observe((pane, filename) => !document.querySelector(pane)
    && !!document.querySelector(filename), `${PREVIEW} .lbc-pane`, `${PREVIEW} .culling-filename`), 'Single view is selected for review keys');
  await closeLightbox(t, 'Compare stack selector');
}
// the library's reject marks are exactly the photos the review rejected
async function flagsMatch(t, expected, label) {
  const names = Object.keys(expected);
  const shown = await until(async () => {
    const tiles = await allTiles(t);
    const now = Object.fromEntries(names.map(n => [n, !!tiles.find(c => c.name.startsWith(n + '.'))?.rejectedFlag]));
    return names.every(n => now[n] === expected[n]) ? now : null;
  }, `${label}: the library's reject marks match the applied decisions`, 20000).catch(async e => {
    const tiles = await allTiles(t);
    throw new Error(`${e.message}: expected ${JSON.stringify(expected)}, grid ${JSON.stringify(tiles)}`);
  });
  return shown;
}

export async function autoCullApply(t) {
  const allNames = [...NAMES, ...PAIRS, ...STARRED_PAIRS];
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, allNames.length),
    'the test photos are in the folder', 120000);
  await grid(t);
  for (const name of allNames) await until(async () => !!(await tile(t, name)), `${name} is in the grid`, 60000);
  const start = await marks(t, allNames);
  assert(allNames.every(n => !start[n].rejected), `no test photo starts rejected ${JSON.stringify(start)}`);
  // Rate the JPEG members before planning. The third family also has an actual DNG fixture
  // under Immage's generated filename, so the lightbox selector covers both companion types.
  await rateStackJpeg(t, STARRED_PAIRS[0], true);
  await rateStackJpeg(t, STARRED_PAIRS[1]);
  await openCulling(t);

  // a. one run, blur and duplicates together: the blurred copies are rejects, the sharp copies one set
  await run(t, 'blur', 'Run');
  await chooseView(t, folderView, 'Folder order');
  await compareStackSelector(t);
  const proposed = await marks(t);
  for (const n of SOFT) assert.equal(proposed[n].badge, 'reject', `${n} (blurred) is a suggested reject`);
  const sharpRejects = SHARP.filter(n => proposed[n].badge === 'reject');
  assert(sharpRejects.length >= 1, `the set of sharp copies has a suggested reject ${JSON.stringify(proposed)}`);
  await t.evidence('auto-cull-apply-a-proposed');

  // b. the user's changes. In the lightbox: K keeps a blurred reject, and K keeps one of the set's rejects
  await openLightbox(t, SOFT[0], 'Keep soft');
  await t.driver.keys('k');
  await until(async () => (await verdict(t, SOFT[0])) === 'keep', 'K in the lightbox keeps the blurred photo');
  await closeLightbox(t, 'Keep soft');
  const kept = sharpRejects[0];
  await openLightbox(t, kept, 'Keep set frame');
  await t.driver.keys('k');
  await until(async () => (await verdict(t, kept)) === 'keep', 'K in the lightbox keeps a frame of the set');
  await closeLightbox(t, 'Keep set frame');
  // in the By-set grid: X on a kept frame of the set rejects it
  const keptSharp = SHARP.find(n => n !== kept && proposed[n].badge !== 'reject') ?? kept;
  const bestSharp = SHARP.find(n => proposed[n].badge === 'best');
  assert(bestSharp, `the proposed sharp set has a best frame ${JSON.stringify(proposed)}`);
  const bestSharpRow = await tile(t, bestSharp);
  assert(bestSharpRow?.id, `${bestSharp} has a library image id`);
  await chooseView(t, setView, 'By set');
  // the By-set grid draws its tiles once it has measured the bands
  // (a set's best is titled "Best frame of set N, <file>", so the file name is looked for anywhere in the title)
  const setCard = `.cg-card-image:has([data-card-photo="${bestSharpRow.id}"])`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), setCard), `${keptSharp} set card is visible`);
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'false', setCard)) await click(t, setCard);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', setCard),
    `${keptSharp} set card is expanded`);
  const setTile = n => t.driver.observe(f => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')]
    .find(c => c.title.split(', ').includes(f))?.dataset.imgid ?? null, n);
  const id = await until(() => setTile(`${keptSharp}.jpg`), `${keptSharp} is drawn in the By-set grid`, 15000).catch(async e => {
    const seen = await t.driver.observe(() => [...document.querySelectorAll('.filmstrip .thumb[data-imgid]')].map(c => c.title));
    throw new Error(`${e.message}; tiles: ${JSON.stringify(seen)}`);
  });
  await click(t, `.filmstrip.grid .thumb[data-imgid="${id}"]`);
  await until(() => t.driver.observe(i => document.querySelector(`.filmstrip.grid .thumb[data-imgid="${i}"]`)?.classList.contains('active'), id),
    `${keptSharp} is selected`);
  const setVerdict = () => t.driver.observe(i => {
    const b = document.querySelector(`.filmstrip.grid .thumb[data-imgid="${i}"] .cull-badge`);
    return b ? ['best', 'keep', 'reject'].find(k => b.classList.contains(k)) : 'folded';
  }, id);
  await t.driver.keys('x');
  // a reject folds away in the By-set grid, so its tile goes or shows the reject badge
  await until(async () => ['reject', 'folded'].includes(await setVerdict()) || !(await setTile(`${keptSharp}.jpg`)), `X in the By-set grid rejects ${keptSharp}`);
  await chooseView(t, folderView, 'Folder order');
  await until(async () => (await verdict(t, keptSharp)) === 'reject', `${keptSharp} shows as a reject in Folder order`);
  // every photo of the folder, the launch photo too (it joins the set of sharp copies)
  const every = (await allTiles(t)).map(x => x.name.replace(/\.[^.]+$/, ''));
  const decided = await marks(t, every);
  assert(every.every(n => !decided[n].rejected), `the review alone rejected nothing in the library ${JSON.stringify(decided)}`);
  const expected = Object.fromEntries(every.map(n => [n, decided[n].badge === 'reject']));
  const rejects = every.filter(n => expected[n]);
  for (const n of PAIRS) assert(every.includes(n), `the RAW+JPEG pair ${n} is one tile in the grid ${JSON.stringify(every)}`);
  assert(PAIRS.some(n => expected[n]), `a RAW+JPEG pair is among the rejects to apply ${JSON.stringify(decided)}`);
  const starredRows = await t.driver.observe(names => names.map(name => {
    const row = [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].find(c => c.title.startsWith(`${name}.`));
    return { name, badge: row?.querySelector('.cull-badge')?.className ?? '', title: row?.title ?? '' };
  }), STARRED_PAIRS);
  assert(starredRows.every(row => row.badge.includes('keep') || row.badge.includes('best')),
    `a star on a JPEG keeps its whole RAW stack ${JSON.stringify(starredRows)}`);
  assert(starredRows.some(row => row.title.includes('Already rated with stars')),
    `a non-best starred stack explains why it stays ${JSON.stringify(starredRows)}`);
  const denoiseTile = await tile(t, STACK_DENOISE.replace(/\.dng$/i, ''));
  assert.equal(denoiseTile, null, "the denoise DNG shares its RAW stack tile in the review");
  assert(rejects.length >= 2, `the review leaves rejects to apply ${JSON.stringify(decided)}`);
  await t.evidence('auto-cull-apply-b-decided');

  // c. Apply: the card asks first, since there are changes; its button names the rejects
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') !== 'true', `${card} .panel-title-label`))
    await click(t, `${card} .panel-title-label`);
  await until(async () => !(await t.driver.observe(inspect, applyButton))?.disabled, 'Apply is enabled');
  await click(t, applyButton);
  const confirm = '.modal-backdrop .modal .modal-foot .btn.primary';
  const asked = await until(async () => (await t.driver.observe(s => document.querySelector(s)?.textContent ?? null, confirm))
    || (await t.driver.observe(s => document.querySelector(s)?.textContent, applyButton)) === 'Applied' && 'none', 'Apply asks or applies', 10000);
  if (asked !== 'none') {
    assert.equal(asked, `Apply ${rejects.length} rejects`, 'the confirm button names the rejects to apply');
    await t.evidence('auto-cull-apply-c-confirm');
    await click(t, confirm);
  }
  await until(async () => (await t.driver.observe(s => document.querySelector(s)?.textContent, applyButton)) === 'Applied'
    && !(await t.driver.observe(inspect, undoButton)).disabled, 'Apply finishes (Applied, Unapply enabled)', 120000);
  const result = await t.driver.observe(s => document.querySelector(s)?.textContent ?? '', `${card} .cull-result`);
  const skipped = await t.driver.observe(s => document.querySelector(s)?.textContent ?? null, `${card} .cull-skipped`);
  assert.equal(skipped, null, `Apply skipped no photo: ${skipped}`);
  assert(new RegExp(`Applied: ${rejects.length} rejected`).test(result), `the card reports ${rejects.length} rejected: ${result}`);
  await flagsMatch(t, expected, 'After Apply');
  await t.evidence('auto-cull-apply-c-applied');

  // d. closing the review leaves the library's marks
  await click(t, `${card} .panel-title .panel-action`);
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid .cull-badge')), 'closing the review clears the cull badges');
  await flagsMatch(t, expected, 'Review closed');
  await t.evidence('auto-cull-apply-d-closed');

  // e. a relaunch reads the folder again: the marks are the library's, not the page's
  await t.restart();
  await until(async () => { try { return await t.driver.guard(); } catch { return false; } }, 'Immage main window', 60000);
  await dismissTour(t);
  await grid(t);
  await flagsMatch(t, expected, 'After relaunch');
  await t.evidence('auto-cull-apply-e-relaunched');
  t.measure({ name: 'auto-cull-apply', rejects: rejects.length, result });
}
