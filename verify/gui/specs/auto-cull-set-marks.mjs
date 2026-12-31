// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Auto Cull's Apply on the look-alike sets (#181): Tag each set and Color-label each set reach every photo of a set and
// no other, a keyword left by an earlier cull is replaced, a photo kept or rejected after Apply stays in its set, Undo
// takes everything back but lists a photo rated since, and both choices are remembered. The sidecars and the grid are
// what is checked.
//
// Uses the auto-cull-sets photos.
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, inspect, reveal } from '../support/controls.mjs';
import { choose } from '../support/scenario.mjs';
import { allTiles, arrange, clickTile, closeLightbox, openCulling, openLightbox, tile } from './auto-cull.mjs';
import { SET_PHOTOS, SET_PATTERNS, SET_SINGLE } from './auto-cull-sets.mjs';

const ENTER = '\uE007';
const PREFIX = 'Look-alikes|Set ';
const OLDER = `${PREFIX}9`;
const COLORS = ['red', 'yellow', 'green', 'blue', 'purple'];
const go = '.culling-card .cull-go';
const bar = '.cull-bar';
const button = action => `${bar} [data-bar-action="${action}"]`;
const dialog = '.modal-backdrop .modal';
const boxes = `${dialog} .cull-check`;
const box = n => `${dialog} .cull-sum label.cull-check:nth-of-type(${n}) input`;
const labelSelect = `${dialog} .cull-pair select[id$="-label"]`;
const keywordInput = '.panel.keywording .kw-add input.field';
const stem = file => file.replace(/\.[^.]+$/, '');
const text = (t, selector) => t.driver.observe(s => document.querySelector(s)?.textContent ?? null, selector);
const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);

// each photo's keywords, color labels, stars and reject flag in its sidecar, by file name without its extension
async function onDisk(t) {
  const out = {};
  for (const { file, text: xmp } of await t.sidecarsNamed()) {
    const list = tag => [...(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xmp)?.[1] ?? '').matchAll(/<rdf:li[^>]*>([^<]*)<\/rdf:li>/g)].map(m => m[1]);
    const rating = Number(/xmp:Rating="(-?\d+)"/.exec(xmp)?.[1] ?? 0);
    out[stem(file.replace(/\.xmp$/, ''))] = {
      tags: list('lr:hierarchicalSubject').filter(k => k.startsWith('Look-alikes')).sort(),
      colors: list('darktable:colorlabels').map(n => COLORS[Number(n)]).sort(), rating,
    };
  }
  return out;
}
const NONE = { tags: [], colors: [], rating: 0 };
async function diskIs(t, check, label) {
  return until(async () => { const d = await onDisk(t); return check(n => d[n] ?? NONE) && d; }, label, 30000)
    .catch(async e => { throw Error(`${e.message}; on disk ${JSON.stringify(await onDisk(t))}`); });
}
// the color dots a tile shows
const dots = (t, name) => t.driver.observe(n => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')]
  .find(el => el.title.split(',')[0].startsWith(`${n}.`))?.querySelectorAll('.labels .dot').length ?? null, name);
const rejected = async (t, name) => (await allTiles(t)).find(x => x.name.startsWith(`${name}.`))?.rejectedFlag;

// the dialog's checkboxes and its "Kept, not changed" count
const readDialog = () => {
  const d = document.querySelector('.modal-backdrop .modal');
  if (!d) return null;
  const row = label => [...d.querySelectorAll('.cull-sum-row')].find(r => r.firstElementChild.textContent === label)?.lastElementChild.textContent;
  return { on: [...d.querySelectorAll('.cull-check input')].map(b => b.checked), labels: [...d.querySelectorAll('.cull-check')].map(b => b.textContent.trim()),
    sets: Number(row('Look-alike sets')), kept: Number(row('Kept, not changed')) };
};
async function openApply(t) {
  await until(async () => { const b = await t.driver.observe(inspect, button('apply')); return b && !b.disabled; }, 'Apply is enabled', 30000);
  await click(t, button('apply'));
  await until(() => has(t, boxes), 'the Apply dialog offers the look-alike sets', 10000);
  return t.driver.observe(readDialog);
}
async function tick(t, n) {
  await click(t, box(n));
  await until(() => t.driver.observe(s => document.querySelector(s)?.checked, box(n)), `checkbox ${n} is ticked`, 10000);
}
async function confirm(t, label) {
  await click(t, `${dialog} .modal-foot .btn.primary`);
  await until(async () => /^Auto Cull applied/.test(await text(t, `${bar} .cull-bar-title`) ?? '')
    && !(await t.driver.observe(inspect, button('undo')))?.disabled, `${label}: Apply finishes`, 120000);
  assert.equal(await text(t, `${bar} .cull-skipped`), null, `${label}: no photo is skipped`);
  return text(t, `${bar} .cull-bar-sub`);
}
async function undo(t, label) {
  await click(t, button('undo'));
  await until(async () => !await has(t, button('undo')) && await has(t, button('apply')), `${label}: Undo finishes`, 120000);
}
async function decide(t, name, key, want) {
  await openLightbox(t, name, `${want} ${name}`);
  // Compare shows the set's best too: the photo's own badge in the grid says what was decided
  await until(() => has(t, '.culling-backdrop .cull-btn[aria-pressed="true"]'), 'the lightbox has the decision', 15000);
  await t.driver.keys(key);
  await until(async () => (await tile(t, name))?.badge === want, `${name} is a ${want}`, 15000);
  await closeLightbox(t, name);
}

export async function autoCullSetMarks(t) {
  const launch = stem(t.fixture.file);
  const groups = [[launch, ...SET_PHOTOS], ...SET_PATTERNS.map(p => p.names)];
  const members = groups.flat(), older = SET_PATTERNS[1].names[0];
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, members.length + 1),
    'the test photos are listed', 120000);
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');
  for (const n of [...members, SET_SINGLE]) await until(async () => !!await tile(t, n), `${n} is in the grid`, 60000);

  // 1. a keyword as an earlier cull would have left it
  await clickTile(t, older);
  const card = '.panel.keywording > .panel-title';
  if (!await t.driver.observe(q => !!document.querySelector(q)?.classList.contains('open'), card)) await click(t, card);
  await reveal(t, keywordInput);
  await click(t, keywordInput);
  await t.driver.keys(...OLDER, ENTER);
  await diskIs(t, d => d(older).tags.join() === OLDER, 'the older set keyword is in the sidecar');

  // 2. Apply: both choices start off; ticking them leaves only the photo in no set unchanged
  await openCulling(t);
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await has(t, '.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn')) throw Error('the Auto Cull run failed');
    return t.driver.observe(() => !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-bar'));
  }, 'the run finishes', 300000);
  await arrange(t, 'folder');
  let d = await openApply(t);
  assert.deepEqual(d.on, [false, false], `both choices start off ${JSON.stringify(d)}`);
  assert.equal(d.sets, groups.length, 'the dialog counts the sets');
  const keptBefore = d.kept;
  await tick(t, 1);
  await tick(t, 2);
  d = await t.driver.observe(readDialog);
  assert(d.kept <= 1 && d.kept < keptBefore, `kept photos of a set are not called unchanged (${keptBefore}, then ${d.kept})`);
  await t.evidence('auto-cull-set-marks-2-dialog');
  const said = await confirm(t, 'First Apply');
  assert.match(said, / 0 highlighted/, `a set's color is not reported as a highlight: ${said}`);
  // every photo of a set has its one keyword and that number's color, and no two sets share either
  const marked = (d, skipRed) => {
    const tags = groups.map(g => d(g[0]).tags.join());
    return new Set(tags).size === groups.length && d(SET_SINGLE).tags.length === 0
      && groups.every((g, i) => g.every(n => {
        const set = Number(tags[i].slice(PREFIX.length));
        return tags[i].startsWith(PREFIX) && set >= 1 && set <= groups.length && d(n).tags.join() === tags[i]
          && d(n).colors.filter(c => !skipRed || c !== 'red').join() === COLORS[set - 1 + (skipRed ? 1 : 0)];
      }));
  };
  const first = await diskIs(t, d => marked(d, false) && !d(SET_SINGLE).colors.length, 'every photo of a set has its keyword and color, no other has');
  for (const n of members) await until(async () => await dots(t, n) === 1, `${n} shows one color in the grid`, 15000);
  assert.equal(await dots(t, SET_SINGLE), 0, 'the photo in no set shows no color');
  await clickTile(t, older);
  await until(() => t.driver.observe(k => [...document.querySelectorAll('.panel.keywording .kw-chip')].filter(c => c.title.startsWith('Look-alikes')).length === 1
    && document.querySelector('.panel.keywording .kw-chip[title^="Look-alikes"]').title.endsWith(k), first[older].tags[0].slice('Look-alikes|'.length)),
  'Keywording shows the new set keyword alone', 15000);
  await t.evidence('auto-cull-set-marks-2-applied');

  // 3. a reject kept after Apply, then rejected again, keeps its set's keyword and color
  let flipped = null;
  for (const n of SET_PATTERNS[1].names) if (await rejected(t, n)) flipped = n;
  assert(flipped, 'the set of three has a reject');
  const same = x => JSON.stringify([x.tags, x.colors]) === JSON.stringify([first[flipped].tags, first[flipped].colors]);
  for (const [key, want] of [['k', 'keep'], ['x', 'reject'], ['k', 'keep']]) {
    await decide(t, flipped, key, want);
    await until(async () => await rejected(t, flipped) === (want === 'reject'), `the library follows: ${flipped} is a ${want}`, 15000);
    await diskIs(t, d => same(d(flipped)), `${flipped} keeps its set's keyword and color as a ${want}`);
    assert.equal(await dots(t, flipped), 1, `${flipped} still shows its set's color`);
  }
  await t.evidence('auto-cull-set-marks-3-kept');

  // 4. a photo rated since: Undo lists it and leaves its marks, and takes back the rest and every set keyword
  const rated = SET_PATTERNS[0].names.find(n => first[n]) ?? SET_PATTERNS[0].names[0];
  await clickTile(t, rated);
  await click(t, '.mark-selection .mark-star:nth-of-type(4)');
  await diskIs(t, d => d(rated).rating === 4, 'the stars are in the sidecar');
  await undo(t, 'First Undo');
  const skipped = await text(t, `${bar} .cull-skipped`);
  assert(skipped?.includes(rated), `Undo lists the photo rated since: ${skipped}`);
  assert(!members.some(n => n !== rated && skipped.includes(`${n}.`)), `and no other: ${skipped}`);
  await diskIs(t, d => members.every(n => d(n).tags.join() === (n === older ? OLDER : '')
    && d(n).colors.join() === (n === rated ? first[rated].colors.join() : '')) && d(rated).rating === 4,
  'the keywords and colors are gone, the older keyword is back and the rated photo keeps its marks');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.panel.keywording .kw-chip[title^="Look-alikes"]').length), 0,
    'Keywording no longer shows a set keyword on the selected photo');
  for (const n of members) assert.equal(await rejected(t, n), false, `${n} is not rejected after Undo`);
  await t.evidence('auto-cull-set-marks-4-undone');

  // 5. both choices are remembered; with Red for the highlights no set is red
  d = await openApply(t);
  assert.deepEqual(d.on, [true, true], 'both choices are remembered');
  await choose(t, labelSelect, '1');
  await t.evidence('auto-cull-set-marks-5-dialog');
  await confirm(t, 'Second Apply');
  await diskIs(t, d => groups.every(g => new Set(g.map(n => d(n).tags.join())).size === 1)
    && members.filter(n => n !== rated).every(n => {
      const set = Number(d(n).tags[0]?.slice(PREFIX.length));
      return d(n).tags.length === 1 && d(n).colors.filter(c => c !== 'red').join() === COLORS[set];
    }), 'the set colors leave out Red');
  await t.evidence('auto-cull-set-marks-5-applied');
  await undo(t, 'Second Undo');
  assert.equal(await text(t, `${bar} .cull-skipped`), null, 'the second Undo restores every photo');
  await diskIs(t, d => members.every(n => d(n).tags.join() === (n === older ? OLDER : '')
    && d(n).colors.join() === (n === rated ? first[rated].colors.join() : '')), 'every photo is as before the second Apply');
  t.measure({ name: 'auto-cull-set-marks', sets: groups.length, photos: members.length });
}
