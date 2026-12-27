// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull's three folding sections arranged By set (To review, Reviewed, No look-alikes), each folding by itself with Focus mode on (#168), and the
// review's keys after a press on the review bar: Ctrl+A then X or K decide the cull's proposal for the selection and
// never set the library's reject mark. The selection bar, the toast and the headings never lie over one another. Uses the auto-cull-sets photos (run.mjs).
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect, reveal } from '../support/controls.mjs';
import { openCulling, arrange } from './auto-cull.mjs';
import { SET_PHOTOS, SET_PATTERNS } from './auto-cull-sets.mjs';

const CTRL = '\uE009', ESC = '\uE00C';
const RUN_MS = 300000;
const SECTIONS = ['todo', 'done', 'singles'];
const go = '.culling-card .cull-go';
const heading = id => `.cg-section[data-section="${id}"] [data-band="sec:${id}"]`;
// Alt+click: that section alone
async function clickAlone(t, id) {
  const h = await t.driver.observe(inspect, heading(id));
  assert(h?.visible && h.hit, `the ${id} heading can be clicked ${JSON.stringify(h)}`);
  await t.driver.modifiedPoint('\uE00A', h.x, h.y);
}
const card = id => `.cg-card[data-set-menu="${id}"]`;

// read only
const readSets = () => [...document.querySelectorAll('.cg-card[data-set-menu]')].map(c => ({
  id: c.dataset.setMenu, n: Number(c.querySelector('.cg-card-stack')?.textContent),
})).sort((a, b) => Number(a.id) - Number(b.id));
const readExpanded = () => Object.fromEntries([...document.querySelectorAll('.cg-section [data-band^="sec:"][aria-expanded]')]
  .map(b => [b.dataset.band.slice(4), b.getAttribute('aria-expanded') === 'true']));
// each mounted tile: the cull's verdict, the selection and every place the library's reject mark shows
const readTiles = () => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(el => {
  const badge = el.querySelector('.cull-badge');
  return {
    id: el.dataset.imgid, name: el.title.split(',')[0],
    badge: badge ? ['best', 'keep', 'reject'].find(k => badge.classList.contains(k)) : null,
    selected: el.classList.contains('selected'),
    library: { tile: el.classList.contains('rejected'), mark: !!el.querySelector('.thumb-foot .thumb-reject.on, .thumb-foot .thumb-reject.mixed') },
  };
});

const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const tiles = t => t.driver.observe(readTiles);
const pick = (list, ids) => ids.map(id => list.find(x => x.id === id));
const verdict = x => (x.badge === 'reject' ? 'reject' : 'keep');
const library = list => list.map(x => ({ id: x.id, ...x.library }));
const show = list => JSON.stringify(list.map(x => x && `${x.name}:${x.badge}${x.selected ? '*' : ''}`));

async function expanded(t, want, label) {
  const expect = Object.fromEntries(SECTIONS.map(s => [s, want.includes(s)]));
  await until(async () => JSON.stringify(await t.driver.observe(readExpanded)) === JSON.stringify(expect),
    `${label}: the open sections are ${want.join(', ') || 'none'}`, 10000)
    .catch(async e => { throw Error(`${e.message}; seen ${JSON.stringify(await t.driver.observe(readExpanded))}`); });
  // the grid scrolls to the header after the rows are laid out
  await pause(800);
  for (const id of SECTIONS) {
    const h = await t.driver.observe(inspect, heading(id));
    assert(h?.visible && h.hit, `${label}: the ${id} heading is in view ${JSON.stringify(h)}`);
  }
}

// every photo in `ids` shows the cull verdict `want`
const verdicts = (t, ids, want, label) => until(async () => {
  const list = pick(await tiles(t), ids);
  return list.every(x => x && verdict(x) === want) && list;
}, `${label}: every selected photo is ${want}`, 20000)
  .catch(async e => { throw Error(`${e.message}; seen ${show(pick(await tiles(t), ids))}`); });

async function selectAll(t, label) {
  await t.driver.chord(CTRL, 'a');
  await until(() => has(t, '.cg-selbar'), `${label}: Ctrl+A shows the selection bar`, 10000);
  const sel = (await tiles(t)).filter(x => x.selected);
  assert(sel.length >= 2, `${label}: at least two photos are selected ${show(sel)}`);
  await pause(500);
  await layout(t, `${label}, selected`, { selbar: true });
  return sel;
}

// read only: the boxes of the grid, the bars under it, the toast and the section headings
const readLayout = () => {
  const box = e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const one = s => { const e = document.querySelector(s); return e ? box(e) : null; };
  return {
    finished: document.querySelectorAll('.cull-finish.done').length,
    grid: one('.filmstrip.arranged'), selbar: one('.cg-selbar'), bar: one('.cg-bar'), toast: one('.cg-toast'),
    sections: [...document.querySelectorAll('.cg-section')].map(e => ({ id: e.dataset.section, ...box(e) })),
  };
};
const intersects = (a, b) => a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5;

// nothing lies over anything else: no finished-run line By set, the selection bar in its own strip under the grid with
// Keep and Reject reachable, and a toast clear of the headings and of the bar
async function layout(t, label, need = {}) {
  const l = await t.driver.observe(readLayout);
  assert.equal(l.finished, 0, `${label}: no finished-run line shows By set`);
  if (need.selbar) assert(l.selbar, `${label}: the selection bar shows`);
  if (need.toast) assert(l.toast, `${label}: a toast shows`);
  if (l.selbar) {
    assert(l.grid && l.selbar.top >= l.grid.bottom - .5, `${label}: the selection bar is below the grid ${JSON.stringify([l.selbar, l.grid])}`);
    for (const [name, n] of [['Keep', 2], ['Reject', 3]]) {
      const b = await t.driver.observe(inspect, `.cg-selbar .cull-btn:nth-child(${n})`);
      assert(b?.visible && b.hit, `${label}: the bar's ${name} button can be pressed ${JSON.stringify(b)}`);
    }
  }
  if (l.toast) {
    for (const h of l.sections) assert(!intersects(l.toast, h), `${label}: the toast is clear of the ${h.id} heading ${JSON.stringify([l.toast, h])}`);
    if (l.bar) assert(!intersects(l.toast, l.bar), `${label}: the toast is clear of the bar ${JSON.stringify([l.toast, l.bar])}`);
  }
}

// a point of the right panel that is on no control
const emptyPanelPoint = () => {
  const aside = document.querySelector('aside.right');
  if (!aside) return null;
  const r = aside.getBoundingClientRect();
  for (let y = r.bottom - 8; y > r.top + 8; y -= 12) {
    for (const x of [r.left + r.width / 2, r.right - 16, r.left + 16]) {
      const e = document.elementFromPoint(x, y);
      if (e && aside.contains(e) && !e.closest('button, input, select, textarea, label, a, summary, canvas, [role], [tabindex], .panel-title, [data-cull-area], .cull-bar'))
        return { x, y, on: `${e.tagName}.${e.className}` };
    }
  }
  return null;
};

export async function autoCullSections(t) {
  const total = SET_PHOTOS.length + SET_PATTERNS.reduce((n, p) => n + p.names.length, 0) + 1;
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, total),
    'the test photos are listed', 120000);
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');

  // 1. a cull arranged By set, one set marked reviewed
  await openCulling(t);
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await has(t, '.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn')) throw Error('the Auto Cull run failed');
    return t.driver.observe(() => !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-bar'));
  }, 'the run finishes', RUN_MS);
  await arrange(t, 'set');
  await pause(800);
  await layout(t, 'By set');
  const sets = await until(async () => {
    const list = await t.driver.observe(readSets);
    return list.length >= 3 && list;
  }, 'at least three look-alike sets', 30000);
  console.log('SETS', JSON.stringify(sets));
  const bySize = [...sets].sort((a, b) => a.n - b.n);
  // the last set, so another one stands before the open set when the keys select its photos
  const marked = bySize[0].id, last = sets.filter(x => x.id !== marked).at(-1), big = last.id;
  assert(last.n >= 3, `a set of three photos to decide ${JSON.stringify(sets)}`);
  await click(t, `${card(marked)} .cg-dot`);
  await until(async () => !await has(t, card(marked)), 'the reviewed set leaves To review', 10000);
  await until(async () => JSON.stringify(await t.driver.observe(readExpanded)) === JSON.stringify({ todo: true, done: false, singles: false }),
    'To review is open, the others folded', 10000);
  await layout(t, 'a set reviewed');
  await t.evidence('sections-1-start');

  // 2. Reviewed opens beside To review, with its card in view; then To review folds by itself
  await click(t, heading('done'));
  await expanded(t, ['todo', 'done'], 'Reviewed');
  const c = await t.driver.observe(inspect, `${card(marked)} .cg-card-image`);
  assert(c?.visible && c.hit, `Reviewed: its set card is in view ${JSON.stringify(c)}`);
  await layout(t, 'Reviewed');
  await t.evidence('sections-2-reviewed');
  await click(t, heading('todo'));
  await expanded(t, ['done'], 'To review folded');
  assert(!await has(t, card(big)), 'To review folded: its cards are folded away');

  // 3. No look-alikes beside Reviewed, alone with Alt, then everything folded
  await click(t, heading('singles'));
  await expanded(t, ['done', 'singles'], 'No look-alikes');
  await clickAlone(t, 'done');
  await expanded(t, ['done'], 'Alt+click on Reviewed');
  await clickAlone(t, 'singles');
  await expanded(t, ['singles'], 'Alt+click on No look-alikes');
  assert((await tiles(t)).length >= 1, 'No look-alikes shows its photo');
  assert(!await has(t, '.cg-card'), 'No look-alikes: no set card shows');
  await t.evidence('sections-3-singles');
  await click(t, heading('singles'));
  await expanded(t, [], 'all folded');
  assert(!await has(t, '.grid-empty'), 'all folded: the grid does not say it is empty');
  await openCulling(t);
  const run = await t.driver.observe(inspect, go);
  assert(run && !run.disabled, `all folded: Run Auto Cull is not disabled ${JSON.stringify(run)}`);
  await layout(t, 'all folded');
  await t.evidence('sections-3-all-folded');
  await click(t, heading('todo'));
  await expanded(t, ['todo'], 'To review again');

  // 4. keys after a press on the review bar. The open set's drawer gives the photos to select
  await click(t, `${card(big)} .cg-card-image`);
  await until(() => has(t, `.cg-drawer-head[data-set-menu="${big}"]`), 'the set opens', 10000);
  const all = await until(async () => {
    const list = await tiles(t);
    return list.length >= 3 && list.every(x => x.badge) && list;
  }, 'the open set shows its frames', 20000);
  const marks = library(all);
  assert(marks.every(x => !x.tile && !x.mark), `no photo has the library's reject mark ${JSON.stringify(marks)}`);
  const marksUnchanged = async (ids, label) => {
    await pause(800);
    assert.deepEqual(library(pick(await tiles(t), ids)), marks.filter(x => ids.includes(x.id)), `${label}: the library's reject marks are unchanged`);
  };

  // 4a. the Rejected chip: X on rejected photos keeps them in the cull
  await click(t, '.cull-bar [data-chip="rejected"]');
  await until(async () => {
    const list = await tiles(t);
    return list.length >= 2 && list.every(x => x.badge === 'reject');
  }, 'the Rejected chip shows the rejects', 10000).catch(async e => { throw Error(`${e.message}; seen ${show(await tiles(t))}`); });
  const rejects = await selectAll(t, 'Rejected chip');
  assert(await has(t, `.cg-drawer-head[data-set-menu="${big}"]`), 'Rejected chip: Ctrl+A leaves the same set open');
  assert(rejects.every(x => all.some(y => y.id === x.id)), `Rejected chip: the selection is the open set's ${show(rejects)}`);
  assert(rejects.every(x => x.badge === 'reject'), `Rejected chip: the selection is all rejects ${show(rejects)}`);
  const rejectIds = rejects.map(x => x.id);
  await t.evidence('sections-4a-rejected-selected');
  await t.driver.keys('x');
  await until(async () => !(await tiles(t)).some(x => rejectIds.includes(x.id) && x.badge === 'reject'),
    'X on the rejects keeps them: none of them is still shown as a reject', 20000);
  await t.evidence('sections-4a-after-x');
  await click(t, '.cull-bar [data-chip="all"]');
  await until(async () => pick(await tiles(t), rejectIds).every(x => x), 'All shows the photos again', 10000);
  await verdicts(t, rejectIds, 'keep', 'after X on the Rejected chip');
  await marksUnchanged(all.map(x => x.id), 'X on the Rejected chip');

  // 4b. the All chip: X both ways
  await click(t, '.cull-bar [data-chip="all"]');
  const sel = await selectAll(t, 'All chip');
  const ids = sel.map(x => x.id);
  const first = sel.every(x => x.badge === 'reject') ? 'keep' : 'reject', second = first === 'keep' ? 'reject' : 'keep';
  console.log('SELECTION', show(sel), 'expect', first, second);
  await t.evidence('sections-4b-selected');
  await t.driver.keys('x');
  await verdicts(t, ids, first, 'X');
  await marksUnchanged(ids, 'X');
  await layout(t, 'after X', { selbar: true, toast: true });
  await t.evidence('sections-4b-bar-and-toast');
  await t.driver.keys('x');
  await verdicts(t, ids, second, 'X again');
  await marksUnchanged(ids, 'X again');
  await layout(t, 'after X again', { selbar: true });
  await t.evidence('sections-4b-x-again');

  // 5. after a press in the right panel the selection bar's keys still are the review's. All reject first, so that
  // K changes something
  if (second !== 'reject') {
    await t.driver.keys('x');
    await verdicts(t, ids, 'reject', 'X a third time');
  }
  assert.deepEqual((await tiles(t)).filter(x => x.selected).map(x => x.id), ids, 'the selection is still there');
  const point = await t.driver.observe(emptyPanelPoint);
  assert(point, 'the right panel has empty space');
  console.log('PANEL', JSON.stringify(point));
  await t.driver.point(point.x, point.y);
  await pause(500);
  assert(await has(t, '.cg-selbar'), 'the press in the panel keeps the selection');
  await t.driver.keys('k');
  await verdicts(t, ids, 'keep', 'K after a press in the panel');
  await marksUnchanged(ids, 'K');
  await layout(t, 'after K', { selbar: true });
  assert(!await has(t, '[data-grid-keywords-dialog]'), 'K opens no keywords dialog');
  await t.evidence('sections-5-k');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.cg-selbar') && (await tiles(t)).filter(x => x.selected).length <= 1,
    'Escape clears the selection', 10000);
  await pause(500);
  assert(await has(t, '.filmstrip.grid'), 'the grid is still showing');
  assert(await has(t, '.cull-bar'), 'the review is still open');
  await reveal(t, heading('todo'));
  await layout(t, 'after Escape');
  await t.evidence('sections-5-escape');
  t.measure({ name: 'auto-cull-sections' });
}
