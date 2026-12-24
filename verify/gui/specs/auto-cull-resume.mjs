// SPDX-License-Identifier: GPL-3.0-or-later
// The Culling card's Unfinished culls and the folder tree's rings: a cull closed with Keep for later is listed and
// resumed from its own folder and from another, Show folder opens it without the review, Discard asks first and leaves
// the photos alone, and a cull on a selection is listed with its folder and resumes. Folder A is the run's fixture
// folder (the three sets of auto-cull-sets), folder B its subfolder `second`; run.mjs makes both.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { until, pause } from '../support/webdriver.mjs';
import { click, reveal } from '../support/controls.mjs';
import { openCulling, arrange } from './auto-cull.mjs';

export const RESUME_SECOND = 'second';
export const RESUME_B = [1, 2, 3].map(n => `cull-b-0${n}`);

const CTRL = '\uE009', ESC = '\uE00C';
const RUN_MS = 300000;
const go = '.culling-card .cull-go';
const closeButton = '.cull-bar-actions > span:last-child > .tool';
const keepLater = '.cull-bar-close > button:first-child';
const folder = path => `.folders [data-folder-path=${JSON.stringify(path)}]`;
const rowAt = i => `.cull-left-row:nth-child(${i + 1})`;
const dialog = '.modal[role="dialog"]';
const compare = '.culling-backdrop .lbc-panes';

const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const readRows = () => [...document.querySelectorAll('.cull-left-row')].map(li => ({
  name: li.querySelector('.name')?.textContent, state: li.querySelector('.state')?.textContent,
  button: li.querySelector('.cull-left-go')?.title, primary: !!li.querySelector('.cull-left-go.primary'),
  current: li.classList.contains('current'), aria: li.getAttribute('aria-current'),
}));
const rows = t => t.driver.observe(readRows);
const ring = (t, path) => t.driver.observe(s => {
  const r = document.querySelector(`${s} .cull-ring`);
  return r && { label: r.getAttribute('aria-label'), ready: r.classList.contains('ready') };
}, folder(path));
const review = () => ({ bar: !!document.querySelector('.cull-bar'), lightbox: !!document.querySelector('.culling-backdrop'),
  marks: document.querySelectorAll('.filmstrip.grid .cull-badge, .filmstrip.grid .cg-card, .filmstrip.grid .cg-band.cg-set').length });
const names = t => t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(c => c.title.split('.')[0]).sort());

async function openFolder(t, path, expect) {
  await click(t, `${folder(path)} .name`);
  await until(async () => (await names(t)).includes(expect), `${basename(path)} is in the grid`, 60000);
}

async function runCull(t, label) {
  await openCulling(t);
  await until(async () => !await t.driver.observe(s => document.querySelector(s)?.disabled, go), `${label}: Run is enabled`, 30000);
  await click(t, go);
  await until(async () => {
    if (await has(t, '.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn')) throw Error(`${label}: the Auto Cull run failed`);
    return await has(t, '.cull-bar') && !await has(t, '.cull-pill-main');
  }, `${label}: the run finishes`, RUN_MS);
  await pause(800);
}

async function closeForLater(t, label) {
  await click(t, closeButton);
  await until(() => has(t, keepLater), `${label}: the close choices`);
  await click(t, keepLater);
  await until(async () => !await has(t, '.cull-bar'), `${label}: the review is closed`);
  await openCulling(t);
}

async function closeLightbox(t, label) {
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.culling-backdrop'), `${label}: Escape closes Compare`);
}

// a click in the folder tree with the Culling card open brings the folder's own review back: put it away again
async function openCulled(t, path, expect, label) {
  await click(t, `${folder(path)} .name`);
  await until(() => has(t, `${folder(path)}.active`), `${label}: ${basename(path)} is the open folder`, 60000);
  await openCulling(t);
  await until(() => has(t, '.cull-bar'), `${label}: the folder's own review is back`, 30000);
  await closeForLater(t, label);
  // over the review the photo may be in a folded section; the plain grid has every photo
  await until(async () => (await names(t)).includes(expect), `${label}: ${basename(path)} is in the grid`, 60000);
}

const sidecars = async dir => {
  const out = {};
  for (const f of (await readdir(dir, { recursive: true })).filter(f => f.toLowerCase().endsWith('.xmp')).sort())
    out[f] = await readFile(join(dir, f), 'utf8');
  return out;
};

export async function autoCullResume(t) {
  const a = t.fixtureDir, b = join(a, RESUME_SECOND), aName = basename(a);
  await until(async () => (await t.driver.observe(() => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length)) >= 10,
    'the test photos are listed', 120000);
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  await until(() => has(t, folder(a)), 'folder A in Folders');
  await click(t, `${folder(a)} .twisty`);
  await until(() => has(t, folder(b)), 'folder B in Folders');

  // a. run in A, review the first set, keep for later
  await runCull(t, 'folder A');
  await arrange(t, 'set');
  const cards = await until(() => t.driver.observe(() => {
    const c = [...document.querySelectorAll('.cg-card[data-set-menu]')].map(e => e.dataset.setMenu);
    return c.length && c;
  }), 'set cards');
  assert.equal(cards.length, 3, 'three sets of look-alikes');
  const dot = `.cg-card[data-set-menu="${cards[0]}"] .cg-dot`;
  await click(t, dot);
  // a reviewed set leaves To review for the folded Reviewed section
  await until(() => t.driver.observe(s => !document.querySelector(s) && !!document.querySelector('.cg-section[data-section="done"] button[aria-expanded="false"]'), dot), 'the first set is reviewed');
  await closeForLater(t, 'folder A');
  let list = await until(async () => { const r = await rows(t); return r.length === 1 && r; }, 'A is listed');
  assert.equal(list[0].name, aName);
  assert(list[0].current && list[0].aria === 'true', `A's row is the open folder's ${JSON.stringify(list[0])}`);
  assert(list[0].state.startsWith('1 of 3 sets'), `progress: ${list[0].state}`);
  assert.equal(list[0].button, 'Resume');
  assert(list[0].primary, "the open folder's button is primary");
  await pause(1500);   // the box's own read of the folder's cull has time to answer
  assert(!await has(t, '.culling-card .cull-saved'), 'the old Resume review box is gone for an unapplied cull');
  await reveal(t, rowAt(0));
  await t.evidence('resume-a-list');

  // b. A's ring
  const marked = await until(() => ring(t, a), "A's ring");
  assert(!marked.ready && marked.label.includes('1 of 3 sets'), `ring: ${JSON.stringify(marked)}`);
  assert.equal(await ring(t, b), null, 'B has no ring');
  await t.evidence('resume-b-ring');

  // c. from B, Resume opens A's review on a set not reviewed
  await openFolder(t, b, RESUME_B[0]);
  await openCulling(t);
  list = await until(async () => { const r = await rows(t); return r.length === 1 && r; }, 'the list is there in B');
  assert(!list[0].current && list[0].aria === null && !list[0].primary, `A's row is not current in B ${JSON.stringify(list[0])}`);
  await click(t, `${rowAt(0)} .cull-left-go`);
  await until(() => has(t, compare), 'Resume opens Compare on a set', 60000);
  const strip = await t.driver.observe(() => [...document.querySelectorAll('.culling-backdrop .cull-prog-seg:not(.blur)')]
    .map(s => ({ done: s.classList.contains('done'), current: s.classList.contains('current') })));
  assert.equal(strip.length, 3, `the set strip ${JSON.stringify(strip)}`);
  assert.equal(strip.filter(s => s.done).length, 1, `one set reviewed ${JSON.stringify(strip)}`);
  assert.equal(strip.filter(s => s.current && !s.done).length, 1, `the open set is one not reviewed ${JSON.stringify(strip)}`);
  await t.evidence('resume-c-review');
  await closeLightbox(t, 'resume');
  assert(await has(t, '.cull-bar'), 'the review bar is up');
  // the photo with no look-alikes is in its folded section, so A is told by its folder and its sets still to review
  assert(await t.driver.observe(s => !!document.querySelector(`${s}.active`), folder(a)), 'A is the open folder');
  const todo = await t.driver.observe(() => [...document.querySelectorAll('.cg-card[data-set-menu]')].map(e => e.dataset.setMenu));
  assert.deepEqual(todo.sort(), cards.slice(1).sort(), "A's two sets to review are in the grid");
  // the list stays over the open review, follows its progress, and Resume goes on with it
  await openCulling(t);
  list = await until(async () => { const r = await rows(t); return r.length === 1 && r[0].current && r; }, 'A is listed while its review is open');
  assert(list[0].state.startsWith('1 of 3 sets'), `progress over the review: ${list[0].state}`);
  const nextDot = `.cg-card[data-set-menu="${cards[1]}"] .cg-dot`;
  await click(t, nextDot);
  await until(async () => (await rows(t))[0]?.state.startsWith('2 of 3 sets'), "the open review's row follows an edit");
  await t.evidence('resume-c-bar');
  await click(t, `${rowAt(0)} .cull-left-go`);
  await until(() => has(t, compare), 'Resume goes on with the open review');
  await closeLightbox(t, 'resume again');
  await closeForLater(t, 'after Resume');

  // d. Show folder: A without the review
  await openFolder(t, b, RESUME_B[0]);
  await openCulling(t);
  await until(async () => (await rows(t)).length === 1, 'the list in B');
  await click(t, `${rowAt(0)} button.name`);
  await until(async () => (await names(t)).includes('cull-sets-one'), 'Show folder opens A', 60000);
  await openCulling(t);
  await pause(3000);   // a restore would have shown its bar by now
  const shown = await t.driver.observe(review);
  assert(!shown.bar && !shown.lightbox && shown.marks === 0, `no review over the shown folder ${JSON.stringify(shown)}`);
  list = await rows(t);
  assert(list.length === 1 && list[0].current, `A's row is current again ${JSON.stringify(list)}`);
  await t.evidence('resume-d-show-folder');

  // f. a cull on a selection in B
  await openFolder(t, b, RESUME_B[0]);
  const tileAt = async name => {
    const id = await t.driver.observe(n => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')]
      .find(c => c.title.startsWith(n + '.'))?.dataset.imgid, name);
    return reveal(t, `.filmstrip.grid .thumb[data-imgid="${id}"]`);
  };
  const first = await tileAt(RESUME_B[0]);
  await t.driver.point(first.x, first.y);
  const second = await tileAt(RESUME_B[1]);
  await t.driver.modifiedPoint(CTRL, second.x, second.y);
  await until(async () => (await t.driver.observe(() => document.querySelectorAll('.filmstrip.grid .thumb.selected').length)) === 2, 'two photos selected');
  await runCull(t, 'selection');
  await closeForLater(t, 'selection');
  const selection = `Selection · ${RESUME_SECOND}`;
  list = await until(async () => { const r = await rows(t); return r.length === 2 && r; }, 'the selection cull is listed');
  assert.deepEqual(list.map(r => r.name).sort(), [aName, selection].sort());
  assert(list.every(r => !r.current), `neither is B's own folder cull ${JSON.stringify(list)}`);
  assert.equal(await ring(t, b), null, 'a selection cull gives its folder no ring');
  await reveal(t, rowAt(0));
  await t.evidence('resume-f-selection-list');
  await openCulled(t, a, 'cull-sets-one', 'A after the selection');
  list = await until(async () => { const r = await rows(t); return r.length === 2 && r[0].current && r; }, "A's own cull is first in A");
  assert.equal(list[1].name, selection);
  // folding leaves the open folder's own cull; the fold is a setting, so it is put back
  const heading = '.cull-left .group-heading > button';
  await click(t, heading);
  await until(async () => (await rows(t)).length === 1, 'folding hides the other culls');
  assert((await rows(t))[0].current, "A's own cull stays when the list is folded");
  assert.equal(await t.driver.observe(s => document.querySelector(s).getAttribute('aria-expanded'), heading), 'false');
  await pause(400);   // the arrow has turned
  await t.evidence('resume-g-folded');
  await click(t, heading);
  await until(async () => (await rows(t)).length === 2, 'the list opens again');
  await click(t, `${rowAt(1)} .cull-left-go`);
  await until(async () => await has(t, '.cull-bar') && await has(t, compare), 'the selection cull resumes in Compare', 60000);
  // the grid behind Compare is arranged by set, as cards: the photos are read in Compare
  const compared = await t.driver.observe(() => document.querySelector('.culling-backdrop').textContent);
  for (const name of [RESUME_B[0], RESUME_B[1]]) assert(compared.includes(name), `Compare shows ${name}`);
  assert(!compared.includes(RESUME_B[2]), 'the photo outside the selection is not in the review');
  assert(await t.driver.observe(s => !!document.querySelector(`${s}.active`), folder(b)), 'B is the open folder');
  await pause(1000);
  await t.evidence('resume-f-selection-review');
  if (await has(t, '.culling-backdrop')) await closeLightbox(t, 'selection');
  await closeForLater(t, 'after the selection Resume');

  // e. Discard asks first, and leaves the photos alone
  await openCulled(t, a, 'cull-sets-one', 'A before the discard');
  const rated = await tileAt('cull-sets-one');
  await t.driver.point(rated.x, rated.y);
  await t.driver.keys('3');
  await until(async () => Object.entries(await sidecars(a)).some(([f, s]) => f.startsWith('cull-sets-one') && /Rating(>|=")3/.test(s)), 'the rating is in the sidecar');
  await pause(1500);
  const before = await sidecars(a);
  await openCulling(t);
  list = await until(async () => { const r = await rows(t); return r.length === 2 && r[0].current && r; }, "A's row is first");
  await click(t, `${rowAt(0)} .cull-left-discard`);
  await until(() => has(t, dialog), 'Discard asks first');
  await t.evidence('resume-e-discard-dialog');
  await click(t, `${dialog} .modal-foot .btn:not(.danger)`);
  await until(async () => !await has(t, dialog), 'Cancel closes the dialog');
  await pause(800);
  assert.equal((await rows(t)).length, 2, 'Cancel keeps the row');
  assert(await ring(t, a), 'Cancel keeps the ring');
  await click(t, `${rowAt(0)} .cull-left-discard`);
  await until(() => has(t, dialog), 'Discard asks again');
  await click(t, `${dialog} .modal-foot .btn.danger`);
  await until(async () => { const r = await rows(t); return r.length === 1 && r[0].name === selection; }, "A's row is removed");
  await until(async () => !await ring(t, a), "A's ring is removed");
  await pause(1500);
  assert.deepEqual(await sidecars(a), before, 'ratings and flags are unchanged');
  assert(!await has(t, '.cull-bar'), 'no review after the discard');
  await t.evidence('resume-e-discarded');
  t.measure({ name: 'auto-cull-resume' });
}
