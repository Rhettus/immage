// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull arranged By set (#168): a photo dragged from deep in No look-alikes and held over the folded
// To review heading opens it beside its own section, a set there takes the drop, and the grid goes back to where the
// drag began. Escape puts everything back, and a set card opens Reviewed the same way. Uses the auto-cull-sets photos
// and DRAG_SINGLES (run.mjs).
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect } from '../support/controls.mjs';
import { openCulling, arrange } from './auto-cull.mjs';
import { SET_PHOTOS, SET_PATTERNS } from './auto-cull-sets.mjs';

// test pictures like none of the others, enough for No look-alikes to scroll. All have hard edges: a smooth one is
// culled as blurry
const tint = (r, g, b) => `colorchannelmixer=rr=${r}:gg=${g}:bb=${b}`;
export const DRAG_SINGLES = [
  ['testsrc', 'testsrc'], ['bars', 'smptehdbars'], ['chart', 'colorchart'], ['carpet', 'sierpinski'], ['cells', 'cellauto'], ['life', 'life'],
  ['triangle', 'sierpinski=type=triangle', tint(1, 0.2, 0.1)], ['rule110', 'cellauto=rule=110', tint(0.1, 0.9, 0.3)],
  ['noise', 'life=size=80x50:seed=7', tint(0.2, 0.3, 1)], ['chart-large', 'colorchart=patch_size=128x128:preset=skintones', 'negate'],
  ['bars-turned', 'smptehdbars', 'transpose,negate'], ['testsrc-turned', 'testsrc', 'transpose,hue=h=90'],
  ['checks', 'color=white:size=320x200', "geq=lum='255*mod(floor(X/40)+floor(Y/40),2)':cb=90:cr=200"],
  ['stripes', 'color=white:size=320x200', "geq=lum='255*mod(floor((X+Y)/25),2)':cb=200:cr=90"],
  ['rings', 'color=white:size=320x200', "geq=lum='255*mod(floor(hypot(X-160,Y-100)/14),2)':cb=60:cr=110"],
].map(([name, source, filter]) => ({ name: `cull-drag-${name}`, source, filter }));

const ESC = '\uE00C', RUN_MS = 300000;
const go = '.culling-card .cull-go';
const heading = id => `.cg-section[data-section="${id}"] [data-band="sec:${id}"]`;
// Alt+click: that section alone
async function clickAlone(t, id) {
  const h = await t.driver.observe(inspect, heading(id));
  assert(h?.visible && h.hit, `the ${id} heading can be clicked ${JSON.stringify(h)}`);
  await t.driver.modifiedPoint('\uE00A', h.x, h.y);
}
const image = id => `.cg-card[data-set-menu="${id}"] .cg-card-image`;

// read only
const read = () => {
  const f = document.querySelector('.filmstrip.arranged'), g = f.getBoundingClientRect();
  return {
    top: f.scrollTop, max: f.scrollHeight - f.clientHeight, grid: { x: g.x, y: g.y, w: g.width, h: g.height },
    open: [...document.querySelectorAll('.cg-section [data-band^="sec:"][aria-expanded="true"]')].map(b => b.dataset.band.slice(4)),
    springing: document.querySelector('.cg-section.springing')?.dataset.section ?? null,
    dragging: document.body.classList.contains('dragging-photos'),
    heads: [...document.querySelectorAll('.cg-section')].map(h => { const r = h.getBoundingClientRect(); return { id: h.dataset.section, top: r.top - g.top, bottom: r.bottom - g.top }; }),
    sets: [...document.querySelectorAll('.cg-card[data-set-menu]')].map(c => ({ id: c.dataset.setMenu,
      n: Number(c.querySelector('.cg-card-stack')?.textContent), over: c.classList.contains('drop-over') })),
    tiles: [...document.querySelectorAll('.filmstrip.arranged .thumb[data-imgid]')].map(e => { const r = e.getBoundingClientRect();
      return { id: e.dataset.imgid, name: e.title.split(',')[0], x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top - g.top, bottom: r.bottom - g.top }; }),
    toast: document.querySelector('.cg-toast')?.textContent ?? null, dialog: !!document.querySelector('.cg-dialog'),
  };
};
const look = t => t.driver.observe(read);
const brief = s => JSON.stringify({ top: s.top, open: s.open, springing: s.springing, dragging: s.dragging, heads: s.heads, sets: s.sets, toast: s.toast });
const sees = (t, what, ok, ms = 10000) => until(async () => { const s = await look(t); return ok(s) && s; }, what, ms)
  .catch(async e => { throw Error(`${e.message}; seen ${brief(await look(t))}`); });
const isOpen = (...ids) => s => JSON.stringify(s.open) === JSON.stringify(ids);
const counts = s => s.sets.map(x => [x.id, x.n]);
const over = async (t, selector) => {
  const b = await t.driver.observe(inspect, selector);
  assert(b?.visible && b.hit, `${selector} is under the pointer's way ${JSON.stringify(b)}`);
  return b;
};
// the pointer in steps, as a hand moves it; the button stays down between requests
async function glide(t, from, to) {
  for (let k = 1; k <= 4; k++) await t.driver.move(from.x + (to.x - from.x) * k / 4, from.y + (to.y - from.y) * k / 4);
}

export async function autoCullSectionDrag(t) {
  const total = SET_PHOTOS.length + SET_PATTERNS.reduce((n, p) => n + p.names.length, 0) + 1 + DRAG_SINGLES.length;
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, Math.min(total, 12)),
    'the test photos are listed', 120000);
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  await openCulling(t);
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await t.driver.observe(() => !!document.querySelector('.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn'))) throw Error('the Auto Cull run failed');
    return t.driver.observe(() => !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-bar'));
  }, 'the run finishes', RUN_MS);
  await arrange(t, 'set');
  await pause(800);
  let s = await sees(t, 'To review is open alone, with at least three sets', x => isOpen('todo')(x) && x.sets.length >= 3, 30000);
  const start = s.sets;
  const big = [...start].sort((a, b) => b.n - a.n)[0];
  await t.evidence('section-drag-1-start');

  // 1. No look-alikes, scrolled down: the three headings stack at the top, each still to be clicked
  await clickAlone(t, 'singles');
  await sees(t, 'only No look-alikes is open', isOpen('singles'));
  await pause(800);
  s = await look(t);
  assert(s.max > 150, `No look-alikes scrolls ${JSON.stringify({ max: s.max, tiles: s.tiles.map(x => x.name) })}`);
  await t.driver.wheel(s.grid.x + s.grid.w / 2, s.grid.y + s.grid.h / 2, 4000);
  await pause(800);
  s = await look(t);
  const place = s.top;
  assert(place > 100, `the grid scrolled down ${brief(s)}`);
  for (let k = 1; k < s.heads.length; k++)
    assert(s.heads[k].top >= s.heads[k - 1].bottom - 1, `the headings do not cover each other ${brief(s)}`);
  await t.evidence('section-drag-1-scrolled');
  const grab = async () => {
    const x = (await look(t)).tiles.filter(p => p.top > 140 && p.bottom < s.grid.h - 20)[0];
    assert(x, 'a photo is in full view under the headings');
    const from = { x: x.x, y: x.y }, to = { x: x.x + 24, y: x.y - 24 };
    await t.driver.hold(from, to);
    const held = await sees(t, 'the drag begins', d => d.dragging);
    return { photo: x, at: to, held };
  };

  // 2. To review opens under the held photo
  let { photo, at, held } = await grab();
  for (let k = 1; k < held.heads.length; k++)
    assert(held.heads[k].top >= held.heads[k - 1].bottom - 1, `the headings do not cover each other ${brief(held)}`);
  let h = await over(t, heading('todo'));
  await glide(t, at, h);
  await sees(t, 'To review opens beside No look-alikes', isOpen('todo', 'singles'));
  await pause(500);
  await t.evidence('section-drag-2-open');
  const c = await over(t, image(big.id));
  await glide(t, h, c);
  s = await sees(t, 'the set under the photo is marked', x => x.sets.find(y => y.id === big.id)?.over);
  assert.deepEqual(s.sets.filter(x => x.over).map(x => x.id), [big.id], 'only that set is marked');
  await t.evidence('section-drag-2-over');
  await t.driver.release();

  // 3. the photo is in the set; the sections and the scroll are as before
  s = await sees(t, 'No look-alikes is open alone again, with a message', x => isOpen('singles')(x) && !!x.toast && !x.dragging, 20000);
  await pause(800);
  s = await look(t);
  assert(!s.tiles.some(x => x.id === photo.id), `${photo.name} left No look-alikes`);
  assert(Math.abs(Math.min(place, s.max) - s.top) < 260, `the grid is where the drag began: ${place} ${brief(s)}`);
  await t.evidence('section-drag-3-back');
  await clickAlone(t, 'todo');
  s = await sees(t, 'To review is open', isOpen('todo'));
  assert.deepEqual(counts(s), start.map(x => [x.id, x.n + (x.id === big.id ? 1 : 0)]), 'the set has one photo more');
  await t.evidence('section-drag-3-set');
  await click(t, '.cg-toast .cg-toast-btn');
  await sees(t, 'Undo takes the photo out of the set', x => JSON.stringify(counts(x)) === JSON.stringify(start.map(y => [y.id, y.n])), 20000);

  // 4. Escape: nothing moves, the section folds, the scroll comes back
  await clickAlone(t, 'singles');
  await sees(t, 'only No look-alikes is open again', isOpen('singles'));
  await pause(500);
  await t.driver.wheel(s.grid.x + s.grid.w / 2, s.grid.y + s.grid.h / 2, 4000);
  await pause(800);
  const before = await look(t);
  assert(before.top > 100, `scrolled down again ${brief(before)}`);
  ({ at } = await grab());
  h = await over(t, heading('todo'));
  await glide(t, at, h);
  await sees(t, 'To review opens again', isOpen('todo', 'singles'));
  await t.driver.keys(ESC);
  try { await sees(t, 'Escape folds To review', x => isOpen('singles')(x) && !x.dragging); } finally { await t.driver.release(); }
  await pause(800);
  s = await look(t);
  assert(Math.abs(s.top - before.top) < 3, `Escape: the grid is where the drag began: ${before.top} ${s.top}`);
  assert.deepEqual(s.tiles.map(x => x.id), before.tiles.map(x => x.id), 'Escape: the same photos');
  await t.evidence('section-drag-4-escape');

  // 5. a set card held over Reviewed opens it; a release with the pointer still drops nothing
  await clickAlone(t, 'todo');
  await sees(t, 'To review is open for the set', isOpen('todo'));
  const small = [...start].sort((a, b) => a.n - b.n)[0];
  await click(t, `.cg-card[data-set-menu="${small.id}"] .cg-dot`);
  await sees(t, 'a set is reviewed', x => x.sets.length === start.length - 1);
  await pause(500);
  const from = await over(t, image(big.id));
  at = { x: from.x + 24, y: from.y + 24 };
  await t.driver.hold(from, at);
  await sees(t, 'the set is dragged', x => x.dragging);
  h = await over(t, heading('done'));
  await glide(t, at, h);
  s = await sees(t, 'Reviewed opens beside To review', isOpen('todo', 'done'));
  assert.equal(s.sets.length, start.length, 'the reviewed set shows');
  await t.evidence('section-drag-5-reviewed');
  await t.driver.release();
  s = await sees(t, 'Reviewed folds again', x => isOpen('todo')(x) && !x.dragging);
  await pause(800);
  s = await look(t);
  assert(!s.dialog, 'no merge is asked');
  assert.equal(s.sets.length, start.length - 1, 'no set was merged');
  await t.evidence('section-drag-5-end');
  t.measure({ name: 'auto-cull-section-drag' });
}
