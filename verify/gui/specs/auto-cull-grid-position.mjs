// SPDX-License-Identifier: GPL-3.0-or-later
// Where the Library grid sits around an Auto Cull review: a finished run leaves the grid where it was (no set opens,
// nothing scrolls) and shows the review bar over it; closing the review with Keep for later (the bar's X) leaves the
// first photo in view, in the folder browsed, even with Find's Search in saved as All folders.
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
const closeButton = '.cull-bar-actions > span:last-child > .tool';
const keepLater = '.cull-bar-close > button:first-child';
const searchIn = '.find-pop select[aria-label="Search in"]';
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
const ran = () => document.querySelector('.cull-pill-main') ? false : !!document.querySelector('.cull-bar');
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

  // A. scroll well down; note the first photo in view. Aim at the middle of
  // the scroll range instead of a fixed delta: the range depends on the
  // viewport (a fixed 1237 px landed 6 px inside the bottom margin at
  // 2556x1252, max 1531), and the assertions below keep their 300 px margins.
  await t.driver.wheel(start.x, start.y, -20000);
  await pause(600);
  for (let i = 0; i < 5; i++) {
    const v = await t.driver.observe(view);
    if (!v) break;
    const target = Math.max(400, Math.min(v.max - 400, Math.round(v.max * 0.55)));
    const delta = target - v.top;
    if (Math.abs(delta) < 40) break;
    await t.driver.wheel(v.x, v.y, delta);
    await pause(400);
  }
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

  // run Auto Cull with the defaults (the grid keeps its arrangement)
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
  // A. the review bar is up, the grid did not move and no set was opened or selected for the user
  const after = await t.driver.observe(view);
  await t.evidence('gp-after-run');
  const s = await t.driver.observe(sets);
  const bar = await t.driver.observe(() => ({ title: document.querySelector('.cull-bar-title')?.textContent ?? null,
    primary: document.querySelector('.cull-bar .btn.primary')?.textContent ?? null }));
  const result = { before, afterRun: after, sets: s, bar };
  assert(bar.primary, `the review bar offers a next action ${JSON.stringify(result)}`);
  assert(!s.cards.some(c => c.open) && !s.heads.some(h => h.open), `no set is opened by the run ${JSON.stringify(result)}`);
  assert.equal(after.first?.imgid, before.first.imgid, `the same first photo stays in view ${JSON.stringify(result)}`);
  assert(Math.abs(after.top - before.top) <= 24, `the grid did not scroll (${before.top} -> ${after.top})`);
  // the bar may wrap onto two rows (deliberate design, user-accepted in
  // notes/gui-audit-0.52/held-cases-review.md): its icon, count, chips and
  // buttons stay inside the bar, nothing overflows sideways, and the grid
  // scroll position checks above still apply unchanged
  const barRow = () => t.driver.observe(() => {
    const main = document.querySelector('.cull-bar-main');
    if (!main) return null;
    const items = [...main.querySelectorAll(':scope > .cull-bar-icon, :scope > .cull-bar-title, :scope > .cull-chips, :scope > .cull-bar-actions')];
    const tops = items.map(e => Math.round(e.getBoundingClientRect().top)), r = main.getBoundingClientRect();
    const controls = [...main.querySelectorAll('.btn, .tool, .cull-chip')];
    const sideways = controls.filter(e => e.getBoundingClientRect().right > r.right + 1).length;
    const outside = controls.filter(e => { const b = e.getBoundingClientRect();
      return b.right > r.right + 1 || b.left < r.left - 1 || b.bottom > r.bottom + 1 || b.top < r.top - 1; }).length;
    return { rows: new Set(tops.map(v => Math.round(v / 24))).size, width: Math.round(r.width), height: Math.round(r.height),
      sideways, outside, controls: controls.length };
  });
  const wide = await barRow();
  assert(wide.rows >= 1 && wide.rows <= 2 && wide.sideways === 0 && wide.outside === 0 && wide.controls > 0,
    `the review bar wraps at most two rows with every control inside it ${JSON.stringify(wide)}`);
  await t.evidence('gp-bar-wide');
  console.log('CHECK-A', JSON.stringify({ scrollTopBefore: before.top, scrollTopAfterRun: after.top, bar }));

  // B. close the review with Keep for later: Find stays as it was, so it must not bring back the saved All folders scope
  await click(t, closeButton);
  await until(() => t.driver.observe(s => !!document.querySelector(s), keepLater), 'the close choices');
  await click(t, keepLater);
  await until(() => t.driver.observe(() => !document.querySelector('.cull-bar, .cg-card, .cg-band.cg-set, .cull-badge')), 'the review is closed');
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
  // closing the review expands Culling and leaves Find folded; opening Find afterwards keeps This folder and the scroll spot
  assert(await t.driver.observe(() => !!document.querySelector('.culling-card .panel-title-label[aria-expanded="true"]')), 'Culling card is expanded after closing the review');
  assert(await t.driver.observe(() => !!document.querySelector('.find-pop .panel-title-label[aria-expanded="false"]')), 'Find stays folded after closing the review');
  console.log('CHECK-B', JSON.stringify({ before: before.first, back: back.first, topBefore: before.top, topBack: back.top, max: back.max }));
  assert.equal(back.first?.imgid, before.first.imgid, `the same first photo is in view (${before.first.title} before, ${back.first?.title} after)`);
  assert(Math.abs(back.first.offset - before.first.offset) <= 6, `its offset matches (${before.first.offset} -> ${back.first.offset})`);

  // C. clicking Find after closing the review keeps This folder and the previous scroll position
  await click(t, '.find-pop .panel-title-label');
  await until(() => t.driver.observe(() => !!document.querySelector('.find-pop .panel-title-label[aria-expanded="true"]')), 'Find expands');
  await pause(800);
  const afterFind = await t.driver.observe(view);
  assert.equal(await t.driver.observe(scope), 'folder', 'Search in stays This folder when opening Find after culling review');
  assert.equal(afterFind.first?.imgid, before.first.imgid, `opening Find keeps the same first photo in view (${before.first.title} before, ${afterFind.first?.title} after)`);
  assert(Math.abs(afterFind.first.offset - before.first.offset) <= 6, `opening Find keeps the scroll offset (${before.first.offset} -> ${afterFind.first.offset})`);
}
