// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull's whole sets, arranged By set: a set card dragged onto another merges them (with a confirmation that can
// be turned off, and turned back on in Preferences), a card dropped on "No look-alikes" dissolves it, a right-click
// gives the set's menu, and Ctrl+click picks several sets. Every merge, reject and dissolve is taken back again.
//
// The drag steps run before the first right-click: WebKitWebDriver can leave later left-button drags without their
// press after one (webdriver.mjs rightClick).
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect, reveal, undoRedo } from '../support/controls.mjs';
import { SHARP, openCulling, arrange } from './auto-cull.mjs';

// three sets of look-alikes of different sizes (copies of the photo, of one test pattern, of another) and one photo
// like none of them, so the "No look-alikes" heading is there. run.mjs makes the files
export const SET_PHOTOS = SHARP;
export const SET_PATTERNS = [
  { names: [1, 2].map(n => `cull-sets-b-0${n}`), source: 'testsrc2=size=1600x1000:rate=1' },
  { names: [1, 2, 3].map(n => `cull-sets-c-0${n}`), source: 'mandelbrot=size=1600x1000:rate=1' },
];
export const SET_SINGLE = 'cull-sets-one';

const CTRL = '\uE009', ESC = '\uE00C', ENTER = '\uE007';
const RUN_MS = 300000;
const go = '.culling-card .cull-go';
const dialog = '.cg-dialog';
const menu = '.context-menu.cg-menu';
const toastUndo = '.cg-toast .cg-toast-btn';
const singles = '.filmstrip .cg-top[data-drop-set="single"]';
const confirmSwitch = '[data-pref-label="Confirm merging dragged sets"] input';
const card = id => `.cg-card[data-set-menu="${id}"]`;
const image = id => `${card(id)} .cg-card-image`;

// read only: the set cards on show
const readSets = () => [...document.querySelectorAll('.cg-card[data-set-menu]')].map(c => ({
  id: c.dataset.setMenu, n: Number(c.querySelector('.cg-card-stack')?.textContent),
  counts: c.querySelector('.cg-card-counts')?.textContent, title: c.querySelector('.cg-card-title')?.textContent,
  selected: c.classList.contains('selected'), over: c.classList.contains('drop-over'),
  open: c.classList.contains('drawer-open'), marked: c.classList.contains('picked'),
})).sort((a, b) => Number(a.id) - Number(b.id));
const readDialog = () => {
  const d = document.querySelector('.cg-dialog');
  return d && { title: d.querySelector('h2')?.textContent, boxes: d.querySelectorAll('input[type=checkbox]').length,
    ticked: !!d.querySelector('input[type=checkbox]:checked'), choices: d.querySelectorAll('.cg-pick-card').length,
    on: [...d.querySelectorAll('.cg-pick-card.on')].map(e => e.textContent) };
};
const readMenu = () => {
  const m = document.querySelector('.context-menu.cg-menu');
  return m && { head: m.querySelector('.menu-head')?.textContent,
    items: [...m.querySelectorAll('[role="menuitem"]')].map(b => ({ label: b.querySelector('span')?.textContent, off: b.disabled })) };
};

const sets = t => t.driver.observe(readSets);
const state = list => list.map(s => ({ id: s.id, n: s.n, counts: s.counts }));
const sizes = list => list.map(s => s.n).sort((a, b) => a - b);
const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);

async function center(t, selector) {
  const c = await reveal(t, selector);
  return { x: c.x, y: c.y };
}
// both ends of a drag, neither scrolled away by revealing the other
async function ends(t, from, to) {
  await reveal(t, to);
  await reveal(t, from);
  const a = await t.driver.observe(inspect, from), b = await t.driver.observe(inspect, to);
  assert(a?.visible && a.hit, `the drag source is in view: ${from}`);
  assert(b?.visible && b.hit, `the drop target is in view: ${to}`);
  return [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
}
async function drag(t, from, to) {
  await t.driver.drag(...await ends(t, from, to));
}
const dialogOpens = (t, label) => until(() => t.driver.observe(readDialog), `${label}: the merge dialog opens`, 10000);
const dialogCloses = (t, label) => until(async () => !await has(t, dialog), `${label}: the dialog closes`, 10000);
async function cancelDialog(t, label) {
  await click(t, `${dialog} .modal-foot button:not(.primary)`);
  await dialogCloses(t, label);
}
const count = (t, n, label) => until(async () => {
  const list = await sets(t);
  return list.length === n && list;
}, `${label}: ${n} set cards`, 20000);
const restored = (t, before, label) => until(async () => {
  const list = await sets(t);
  return JSON.stringify(state(list)) === JSON.stringify(state(before)) && list;
}, `${label}: every set and its counts are back`, 20000)
  .catch(async e => { throw Error(`${e.message}; before ${JSON.stringify(state(before))}, seen ${JSON.stringify(state(await sets(t)))}`); });
async function undoByToast(t, before, label) {
  await click(t, toastUndo);
  return restored(t, before, label);
}
// after a merge of `from` into one card: the sizes of the untouched sets stay and the new card holds the sum
async function merged(t, before, from, label) {
  const after = await count(t, before.length - from.length + 1, label);
  const sum = before.filter(s => from.includes(s.id)).reduce((n, s) => n + s.n, 0);
  assert.deepEqual(sizes(after), sizes([...before.filter(s => !from.includes(s.id)), { n: sum }]),
    `${label}: the merged card holds ${sum} photos`);
  return after;
}
async function assertNoDrop(t, before, label) {
  await pause(800);
  assert(!await has(t, dialog), `${label}: no dialog`);
  assert.deepEqual(state(await sets(t)), state(before), `${label}: nothing changed`);
}
async function ctrlClick(t, id, want) {
  const c = await center(t, image(id));
  await t.driver.modifiedPoint(CTRL, c.x, c.y);
  await until(async () => (await sets(t)).find(s => s.id === id)?.selected === want,
    `Ctrl+click ${want ? 'picks' : 'lets go of'} set ${id}`, 10000);
}
const picked = async t => (await sets(t)).filter(s => s.selected).map(s => s.id);
// the cards that carry the picked outline
const outlined = async t => (await sets(t)).filter(s => s.marked).map(s => s.id);
async function rightClick(t, selector) {
  const c = await center(t, selector);
  await t.driver.rightClick(c.x, c.y);
  return until(() => t.driver.observe(readMenu), `right-click on ${selector} opens the set menu`, 10000);
}
async function closeMenu(t) {
  await t.driver.keys(ESC);
  await until(async () => !await has(t, menu), 'Escape closes the set menu', 10000);
}
async function pick(t, label) {
  const c = await reveal(t, `${menu} [role="menuitem"] span`, label);
  await t.driver.point(c.x, c.y);
  await until(async () => !await has(t, menu), `"${label}" closes the menu`, 10000);
}
// opens a set's drawer (a click on an open card would fold it)
async function openSetCard(t, id) {
  if (!(await sets(t)).find(s => s.id === id)?.open) await click(t, image(id));
  await until(() => has(t, `.cg-drawer-head[data-set-menu="${id}"] .cg-more`), `set ${id} is open`, 10000);
}

export async function autoCullSets(t) {
  // failures that leave the app in a known state: the rest of the case still runs, and the case fails at the end
  const failures = [];
  // a check that changes nothing in the app: its failure is kept and the case goes on
  const soft = check => { try { check(); } catch (e) { failures.push(e.message); console.log('SOFT-FAIL', e.message); } };
  const total = SET_PHOTOS.length + SET_PATTERNS.reduce((n, p) => n + p.names.length, 0) + 1;
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, total),
    'the test photos are listed', 120000);
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');
  await openCulling(t);
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await has(t, '.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn')) throw Error('the Auto Cull run failed');
    return t.driver.observe(() => !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-bar'));
  }, 'the run finishes', RUN_MS);
  await arrange(t, 'set');
  const start = await until(async () => {
    const list = await sets(t);
    return list.length >= 3 && list;
  }, 'at least three look-alike sets', 30000);
  await t.evidence('sets-start');
  console.log('SETS', JSON.stringify(state(start)));
  const [a, b, c] = start.map(s => s.id);

  // A. a held drag marks its target, Cancel and Escape change nothing
  let [from, to] = await ends(t, image(b), image(a));
  await t.driver.hold(from, to);
  await until(async () => (await sets(t)).find(s => s.id === a)?.over, 'the target card is marked while the drag is held', 10000);
  const marked = (await sets(t)).filter(s => s.over).map(s => s.id);
  soft(() => assert.deepEqual(marked, [a], 'only the target is marked'));
  await t.evidence('sets-a-drop-over');
  await t.driver.release();
  let d = await dialogOpens(t, 'A');
  soft(() => assert.equal(d.boxes, 1, 'A: a dragged pair offers "do not show again"'));
  soft(() => assert(!d.ticked, 'A: it starts unticked'));
  soft(() => assert.equal(d.choices, 2, 'A: one choice for each set'));
  soft(() => assert.equal(d.on.length, 1, 'A: one best is preselected'));
  soft(() => assert.match(d.on[0], /sharper/, 'A: the sharper best is preselected'));
  await t.evidence('sets-a-dialog');
  await cancelDialog(t, 'A cancel');
  await assertNoDrop(t, start, 'A: after Cancel');
  [from, to] = await ends(t, image(b), image(a));
  await t.driver.hold(from, to);
  await until(async () => (await sets(t)).find(s => s.id === a)?.over, 'A: the target is marked before Escape', 10000);
  await t.driver.keys(ESC);
  try {
    await until(async () => !(await sets(t)).some(s => s.over), 'A: Escape ends the drag', 10000);
  } finally { await t.driver.release(); }
  await assertNoDrop(t, start, 'A: after Escape');

  // B. Merge, then the toast's Undo
  await drag(t, image(b), image(a));
  await dialogOpens(t, 'B');
  await click(t, `${dialog} .modal-foot button.primary`);
  await dialogCloses(t, 'B');
  await merged(t, start, [a, b], 'B');
  await t.evidence('sets-b-merged');
  await undoByToast(t, start, 'B: Undo');

  // C. ticking the box stops the question; Preferences brings it back
  await drag(t, image(b), image(a));
  await dialogOpens(t, 'C');
  await click(t, `${dialog} input[type=checkbox]`);
  await until(() => t.driver.observe(readDialog).then(x => x?.ticked), 'C: the box is ticked', 10000);
  await click(t, `${dialog} .modal-foot button.primary`);
  await dialogCloses(t, 'C');
  await merged(t, start, [a, b], 'C');
  await undoRedo(t, 'undo');
  try {
    await restored(t, start, 'C: Ctrl+Z');
  } catch (e) {
    failures.push(`Ctrl+Z after a confirmed merge: ${e.message}`);
    await t.evidence('sets-c-ctrl-z-failed');
    await undoByToast(t, start, 'C: toast Undo after Ctrl+Z did nothing');
  }
  await drag(t, image(b), image(a));
  await merged(t, start, [a, b], 'C: merge without asking');
  assert(!await has(t, dialog), 'C: the second drag asks nothing');
  await t.evidence('sets-c-no-dialog');
  await undoByToast(t, start, 'C: Undo');
  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, confirmSwitch), 'the Confirm merging dragged sets setting');
  await reveal(t, confirmSwitch);
  assert.equal((await t.driver.observe(inspect, confirmSwitch)).checked, false, 'C: the box turned the setting off');
  await t.evidence('sets-c-pref-off');
  await click(t, confirmSwitch);
  await until(async () => (await t.driver.observe(inspect, confirmSwitch)).checked, 'C: the setting is on again', 10000);
  await click(t, '.prefs-foot button');
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');
  await count(t, start.length, 'C: the review is still there');
  await drag(t, image(b), image(a));
  await dialogOpens(t, 'C: asks again');
  await cancelDialog(t, 'C: asks again');
  await assertNoDrop(t, start, 'C: after asking again');

  // F. a card dropped on "No look-alikes" dissolves it
  await until(() => has(t, singles), 'the "No look-alikes" heading is shown', 10000);
  await drag(t, image(a), singles);
  await count(t, start.length - 1, 'F: dropped on the singles');
  assert(!(await sets(t)).some(s => s.id === a), 'F: the dragged set is gone');
  assert(!await has(t, dialog), 'F: no dialog');
  await t.evidence('sets-f-dissolved');
  await undoByToast(t, start, 'F: Undo');

  // E (drag). picked sets move together, and more than two always ask, with no checkbox
  await ctrlClick(t, a, true);
  await ctrlClick(t, b, true);
  assert.deepEqual(await picked(t), [a, b], 'E: exactly the two Ctrl+clicked cards are picked');
  const twoOutlined = await outlined(t);
  soft(() => assert.deepEqual(twoOutlined, [a, b], 'E: the two picked cards have .picked'));
  await drag(t, image(a), image(c));
  d = await dialogOpens(t, 'E drag');
  soft(() => assert.equal(d.choices, 3, 'E: dragging a picked set asks for every picked set and the target'));
  soft(() => assert.equal(d.boxes, 0, 'E: several sets have no "do not show again"'));
  await t.evidence('sets-e-drag-dialog');
  await cancelDialog(t, 'E drag');
  await assertNoDrop(t, start, 'E: after cancelling');
  // Escape drops nothing with sets picked too
  if (!(await picked(t)).includes(a)) await ctrlClick(t, a, true);
  [from, to] = await ends(t, image(a), image(c));
  await t.driver.hold(from, to);
  await until(async () => (await sets(t)).find(s => s.id === c)?.over, 'E: the target is marked before Escape', 10000);
  await t.driver.keys(ESC);
  await pause(500);
  const stillOver = (await sets(t)).some(s => s.over);
  await t.driver.release();
  await pause(800);
  const asked = await has(t, dialog);
  if (stillOver || asked) {
    failures.push(`Escape during a drag of picked sets did not cancel it (target still marked: ${stillOver}, dialog after release: ${asked})`);
    await t.evidence('sets-e-escape-failed');
    if (asked) await cancelDialog(t, 'E: after the failed Escape');
  }
  await assertNoDrop(t, start, 'E: after Escape on picked sets');
  if ((await picked(t)).length) await t.driver.keys(ESC);
  await until(async () => !(await picked(t)).length, 'E: Escape clears the pick', 10000);

  // D. the menu of a set that is not the open one
  await openSetCard(t, b);
  const head = (await sets(t)).find(s => s.id === a).title;
  const openNow = async when => console.log('OPEN', when, JSON.stringify(await t.driver.observe(() => ({
    drawer: [...document.querySelectorAll('.cg-drawer-head')].map(e => e.dataset.setMenu),
    card: [...document.querySelectorAll('.cg-card.drawer-open')].map(e => e.dataset.setMenu),
    focus: document.activeElement?.className }))));
  await openNow('before the right-click');
  const byRight = await rightClick(t, image(a));
  await openNow('after the right-click');
  soft(() => assert.equal(byRight.head, head, 'D: the menu is headed by the right-clicked set'));
  const stillOpen = (await sets(t)).find(s => s.id === b).open;
  soft(() => assert(stillOpen, 'D: the right-click leaves the open set open'));
  await t.evidence('sets-d-menu');
  await closeMenu(t);
  // the right-click must not swallow the next key press on the card: Enter opens it
  const focused = await t.driver.observe(sel => document.activeElement === document.querySelector(sel), image(a));
  if (focused) {
    await t.driver.keys(ENTER);
    try {
      await until(async () => (await sets(t)).find(s => s.id === a)?.open, 'D: Enter on the focused card opens it', 10000);
      console.log('ENTER opened the right-clicked card');
    } catch (e) {
      failures.push(e.message);
      await t.evidence('sets-d-enter-failed');
    }
  } else console.log('ENTER check skipped: focus did not return to the card');
  await openSetCard(t, a);
  await click(t, `.cg-drawer-head[data-set-menu="${a}"] .cg-more`);
  const byMore = await until(() => t.driver.observe(readMenu), 'D: the ... button opens the set menu', 10000);
  await t.evidence('sets-d-more');
  soft(() => assert.deepEqual(byMore, byRight, 'D: the ... button and the right-click give the same menu'));
  await closeMenu(t);
  await openSetCard(t, b);
  const before = await sets(t);
  await rightClick(t, image(a));
  await pick(t, 'Reject every frame');
  const rejected = await until(async () => {
    const list = await sets(t);
    return list.find(s => s.id === a)?.counts !== before.find(s => s.id === a).counts && list;
  }, 'D: the set\'s counts change', 20000);
  assert.deepEqual(state(rejected.filter(s => s.id !== a)), state(before.filter(s => s.id !== a)), 'D: no other set changes');
  assert.equal(rejected.find(s => s.id === a).n, before.find(s => s.id === a).n, 'D: the set keeps its photos');
  await t.evidence('sets-d-rejected');
  await undoByToast(t, before, 'D: Undo the reject');
  await rightClick(t, image(a));
  await pick(t, 'Dissolve set');
  await count(t, before.length - 1, 'D: Dissolve set');
  assert(!(await sets(t)).some(s => s.id === a), 'D: the dissolved set is gone');
  await t.evidence('sets-d-dissolved');
  await undoByToast(t, before, 'D: Undo the dissolve');

  // E (menu). three picked sets, merged from the menu and taken back with one Undo
  for (const id of [a, b, c]) await ctrlClick(t, id, true);
  assert.deepEqual(await picked(t), [a, b, c], 'E: the three cards are picked');
  const threeOutlined = await outlined(t);
  soft(() => assert.deepEqual(threeOutlined, [a, b, c], 'E: the three picked cards have .picked'));
  await t.evidence('sets-e-picked');
  const several = await rightClick(t, image(b));
  soft(() => assert.equal(several.head, '3 sets selected', 'E: the menu says how many sets'));
  for (const label of ['Merge 3 sets...', 'Dissolve 3 sets'])
    assert(several.items.some(i => i.label === label && !i.off), `E: the menu offers "${label}": ${JSON.stringify(several.items)}`);
  await t.evidence('sets-e-menu');
  await pick(t, 'Merge 3 sets...');
  d = await dialogOpens(t, 'E menu');
  soft(() => assert.equal(d.choices, 3, 'E: one choice for each set'));
  soft(() => assert.equal(d.boxes, 0, 'E: no checkbox'));
  soft(() => assert.equal(d.on.length, 1, 'E: one best is preselected'));
  await t.evidence('sets-e-dialog');
  await click(t, `${dialog} .modal-foot button.primary`);
  await dialogCloses(t, 'E menu');
  await merged(t, before, [a, b, c], 'E');
  await t.evidence('sets-e-merged');
  await undoByToast(t, before, 'E: one Undo');
  if ((await picked(t)).length) await t.driver.keys(ESC);
  await until(async () => !(await picked(t)).length, 'E: no pick is left', 10000);
  await ctrlClick(t, a, true);
  await ctrlClick(t, b, true);
  await t.driver.keys(ESC);
  await until(async () => !(await picked(t)).length, 'E: Escape clears the pick', 10000);
  await t.evidence('sets-e-cleared');

  assert.equal(failures.length, 0, failures.join('\n'));
  t.measure({ name: 'auto-cull-sets' });
}
