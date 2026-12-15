// SPDX-License-Identifier: GPL-3.0-or-later
// Where the Library grid sits around an Auto Cull review (4651fb4d, c2c1e017): a finished run opens By set at the
// top with set 1 open and selected; closing the review (the review card's X, Find folded) returns the plain grid to
// the first photo in view, in the folder browsed, even with Find's Search in saved as All folders.
import assert from 'node:assert/strict';
import { Blocked } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect } from '../support/controls.mjs';
import { SHARP, SOFT } from './auto-cull.mjs';
import { openCulling } from './auto-cull.mjs';
import { choose } from '../support/scenario.mjs';
import { openFind } from './find.mjs';

export const gridPositionFillers = Array.from({ length: 80 }, (_, i) => `gp-${String(i + 1).padStart(3, '0')}`);
const RUN_MS = 300000;
const grid = '.filmstrip.grid';
const go = '.culling-card .cull-go';
const closeButton = '.cull-card .panel-action';
const searchIn = '.find-pop select[aria-label="Search in"]';
const findFolded = '.find-pop .panel-title-label[aria-expanded="false"]';
const row = path => `.folders [data-folder-path=${JSON.stringify(path)}]`;
const scope = () => document.querySelector('.find-pop select[aria-label="Search in"]')?.value ?? null;

// the grid's scroll position and its first plain tile in view (read-only)
const view = () => {
  const root = document.querySelector('.filmstrip.grid');
  if (!root) return null;
  const r = root.getBoundingClientRect();
  const first = [...root.querySelectorAll('.thumb[data-imgid]')].map(el => ({ el, b: el.getBoundingClientRect() }))
    .filter(x => x.b.bottom > r.top + 1 && x.b.top < r.bottom).sort((a, b) => a.b.top - b.b.top || a.b.left - b.b.left)[0];
  return { top: root.scrollTop, max: root.scrollHeight - root.clientHeight, x: r.x + r.width / 2, y: r.y + r.height / 2,
    first: first ? { imgid: first.el.dataset.imgid, title: first.el.title.split(',')[0], offset: first.b.top - r.top } : null,
    cards: root.querySelectorAll('.cg-card').length };
};
// the By set review: every set card with its number, the open one, whether its card is selected and in view
const sets = () => {
  const root = document.querySelector('.filmstrip.grid');
  if (!root) return null;
  const r = root.getBoundingClientRect();
  const cards = [...root.querySelectorAll('.cg-card')].map(c => {
    const b = c.getBoundingClientRect();
    return { name: c.querySelector('.cg-card-title')?.textContent ?? null, open: c.classList.contains('drawer-open'),
      selected: c.classList.contains('selected'), visible: b.bottom > r.top && b.top < r.bottom };
  });
  const heads = [...root.querySelectorAll('.cg-band.cg-set')].map(h => ({ name: h.querySelector('.cg-set-name')?.textContent ?? null,
    open: !h.classList.contains('folded'), selected: h.classList.contains('selected') }));
  return { cards, heads, active: [...root.querySelectorAll('.thumb.active')].map(e => e.title.split(',')[0]) };
};
const ran = () => document.querySelector('.cull-pill-main') ? false : !!document.querySelector('.cg-card, .cg-band.cg-set, .cull-badge');
const failedNow = () => !!document.querySelector('.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn');

export async function autoCullGridPosition(t) {
  const names = [...SHARP, ...SOFT];
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, 12), 'photos listed', 120000);
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  await until(() => t.driver.observe(() => document.querySelectorAll('.filmstrip.grid .thumb[data-imgid][title^="gp-"]').length > 0 || document.querySelector('.filmstrip.grid')?.scrollHeight > 3000), 'filler photos listed', 60000);
  await pause(1500);

  // Search in saved as All folders, then the fixture folder chosen in Folders: Search in becomes This folder
  await openFind(t);
  await choose(t, searchIn, 'library');
  await until(() => t.driver.observe(scope).then(v => v === 'library'), 'All folders selected');
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  await until(() => t.driver.observe(s => !!document.querySelector(s), row(t.fixtureDir)), 'fixture folder row');
  await click(t, row(t.fixtureDir));
  await until(() => t.driver.observe(scope).then(v => v === 'folder'), 'This folder after choosing the folder', 30000);
  await until(() => t.driver.observe(() => document.querySelectorAll('.filmstrip.grid .thumb[data-imgid][title^="gp-"]').length > 0), 'the folder listed again', 60000);
  await pause(1500);
  const start = await t.driver.observe(view);
  if (start.max < 800) throw new Blocked(`the grid has only ${start.max}px of scroll range`);

  // A. scroll well down; note the first photo in view
  await t.driver.wheel(start.x, start.y, -20000);
  await pause(600);
  await t.driver.wheel(start.x, start.y, 1237);
  let before = null;
  await until(async () => {
    const v = await t.driver.observe(view);
    const same = before && v.top === before.top && v.first?.imgid === before.first?.imgid;
    before = v;
    return same && v.top > 300;
  }, 'the grid settles well down', 20000).catch(async e => { throw new Error(`${e.message}; start=${JSON.stringify(start)} now=${JSON.stringify(await t.driver.observe(view))}`); });
  await pause(800);
  before = await t.driver.observe(view);
  assert(before.first && before.top > 300 && before.top < before.max - 300, `scrolled down (${JSON.stringify(before)})`);
  await t.evidence('gp-before-run');

  // run Auto Cull with the defaults (By set layout)
  await openCulling(t);
  // revealing the Culling card can resize the grid; the position to return to is the one right before Run
  await pause(1000);
  const beforePanel = before;
  before = await t.driver.observe(view);
  console.log('BASELINE', JSON.stringify({ beforePanel: beforePanel.first, beforePanelTop: beforePanel.top, beforeRun: before.first, top: before.top }));
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await t.driver.observe(failedNow)) throw new Error('the Auto Cull run failed');
    return await t.driver.observe(ran);
  }, 'the run finishes', RUN_MS);
  await pause(1500);
  // arranged by set
  const byset = await t.driver.observe(() => document.querySelector('.cull-view [data-view="set"]')?.getAttribute('aria-checked'));
  const after = await until(async () => {
    const v = await t.driver.observe(view);
    return v.top <= 24 && (v.cards > 0 || (await t.driver.observe(sets)).heads.length > 0) && v;
  }, 'the grid is at the top with the By set review', 20000)
    .catch(async e => { throw new Error(`${e.message}; byset=${byset} view=${JSON.stringify(await t.driver.observe(view))} sets=${JSON.stringify(await t.driver.observe(sets))}`); });
  await t.evidence('gp-after-run');
  const s = await t.driver.observe(sets);
  const names1 = [...s.cards.map(c => c.name), ...s.heads.map(h => h.name)];
  const open = [...new Map([...s.cards.filter(c => c.open), ...s.heads.filter(h => h.open)].map(o => [o.name, o])).values()];
  const result = { before, afterRun: after, sets: s, viewLayout: byset };
  assert.equal(open.length, 1, `exactly one set is open ${JSON.stringify(result)}`);
  assert.match(open[0].name ?? '', /^Set 1\b/, `the open set is set 1 (${names1.join(', ')}) ${JSON.stringify(result)}`);
  assert(!s.cards.some(c => c.open) || s.cards.find(c => c.open).visible, `the open set's card is in view ${JSON.stringify(result)}`);
  assert(open[0].selected || s.active.length > 0, `set 1's photo is selected ${JSON.stringify(result)}`);
  console.log('CHECK-A', JSON.stringify({ scrollTopBefore: before.top, scrollTopAfterRun: after.top, open: open[0].name, selected: open[0].selected, active: s.active }));

  // B. close the review with its card's X while Find is folded: closing unfolds Find, which must not
  // bring back the saved All folders scope
  if (!await t.driver.observe(s => !!document.querySelector(s), findFolded)) await click(t, '.find-pop .panel-title-label');
  await until(() => t.driver.observe(s => !!document.querySelector(s), findFolded), 'Find folded before closing');
  await click(t, closeButton);
  await until(() => t.driver.observe(() => !document.querySelector('.cg-card, .cg-band.cg-set, .cull-badge')), 'the review is closed');
  let back = null;
  await until(async () => {
    const v = await t.driver.observe(view);
    const same = back && v.top === back.top && v.first?.imgid === back.first?.imgid;
    back = v;
    return same && v.top > 0;
  }, 'the grid settles after closing the review', 20000).catch(() => {});
  await pause(800);
  back = await t.driver.observe(view);
  await t.evidence('gp-after-close');
  const scopeBack = await t.driver.observe(scope);
  assert.equal(scopeBack, 'folder', 'Search in stays This folder after closing the review');
  console.log('CHECK-B', JSON.stringify({ before: before.first, back: back.first, topBefore: before.top, topBack: back.top, max: back.max }));
  assert.equal(back.first?.imgid, before.first.imgid, `the same first photo is in view (${before.first.title} before, ${back.first?.title} after)`);
  assert(Math.abs(back.first.offset - before.first.offset) <= 6, `its offset matches (${before.first.offset} -> ${back.first.offset})`);
}
