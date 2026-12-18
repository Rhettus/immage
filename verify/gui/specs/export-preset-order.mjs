// SPDX-License-Identifier: GPL-3.0-or-later
// Export > My Presets can be put in a new order: a pointer drag of a row (the
// row lifts, a landing line shows where it will go, the list scrolls at its
// edges and stops at the end), Escape during a drag cancels it, and Alt+Up/Down
// on a focused row moves it one place with a status line for screen readers.
// A double-click still renames, and the order is kept across reopening the dialog.
// Settings only: nothing is exported and no native chooser is opened.
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const ENTER = '\uE007', ESCAPE = '\uE00C', ALT = '\uE00A', UP = '\uE013';
const dialog = '.modal.export';
const rowSel = id => `.export-presets li[data-preset-id="${id}"]`;
const rowButton = id => `${rowSel(id)} button`;
// presets are added until the list scrolls, whatever the window's height
const NAMES = Array.from({ length: 40 }, (_, i) => `Row${String(i + 1).padStart(2, '0')}`);

// the user's presets top-down, the scroll box and the transient drag marks
const snapshot = t => t.driver.observe(() => {
  const box = document.querySelector('.export-presets .presets-scroll');
  const br = box?.getBoundingClientRect();
  return {
    rows: [...document.querySelectorAll('.export-presets li[data-preset-id]')].map(li => {
      const r = li.getBoundingClientRect();
      return {
        id: li.dataset.presetId,
        name: (li.querySelector('.name')?.firstChild?.textContent ?? '').trim(),
        on: li.classList.contains('on'),
        ghost: li.classList.contains('ghost'),
        top: r.top, height: r.height, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2,
      };
    }),
    scrollTop: box?.scrollTop, scrollHeight: box?.scrollHeight, clientHeight: box?.clientHeight,
    boxTop: br?.top, boxBottom: br?.bottom, boxLeft: br?.left, boxRight: br?.right,
    dialog: !!document.querySelector('.modal.export'),
    float: !!document.querySelector('.preset-float'),
    drop: !!document.querySelector('.order-drop'),
    sideways: box ? box.scrollWidth - box.clientWidth : 0,
    // the landing line is drawn over the lifted row, not hidden behind it
    lineOnTop: (() => {
      const line = document.querySelector('.preset-drop'), float = document.querySelector('.preset-float');
      return !!line && !!float && Number(getComputedStyle(line).zIndex) > Number(getComputedStyle(float).zIndex);
    })(),
    rename: !!document.querySelector('.export-presets li input.field'),
    status: document.querySelector('.presets-scroll [role="status"]')?.textContent ?? '',
    focused: document.activeElement?.closest('li[data-preset-id]')?.dataset.presetId ?? null,
  };
});
const ids = s => s.rows.map(r => r.id);
const onId = s => s.rows.find(r => r.on)?.id ?? null;
const moveTo = (list, id, index) => { const out = list.filter(x => x !== id); out.splice(index, 0, id); return out; };

async function openExport(t) {
  await click(t, 'button[data-tour="export"]');
  await until(() => t.driver.observe(s => !!document.querySelector(s), dialog), 'the export dialog');
}

// the + button, then the name field that opens in the list, Enter creates and selects it
async function addPreset(t, name) {
  await click(t, '.export-presets .preset-tools button.tool');
  await until(() => t.driver.observe(() => !!document.querySelector('.export-presets li input.field')), 'the new preset name field');
  await t.driver.keys(...name);
  await t.driver.keys(ENTER);
  await until(async () => (await snapshot(t)).rows.some(r => r.name === name), `${name} is listed`);
}

// the row's center in the window, after real wheel scrolling has brought it into view
async function center(t, id) {
  const c = await reveal(t, rowSel(id));
  return { x: c.x, y: c.y };
}

export async function exportPresetOrder(t) {
  await settledPhoto(t);
  await openExport(t);
  t.measure({ name: 'start', presets: (await snapshot(t)).rows.length });
  // 1. the list scrolls: at least ten presets, and more until it overflows
  let s = await snapshot(t);
  for (let n = 0; ; n++) {
    s = await snapshot(t);
    if (n >= 10 && s.scrollHeight > s.clientHeight) break;
    assert(n < NAMES.length, 'the presets list scrolls within 40 presets');
    await addPreset(t, NAMES[n]);
  }
  s = await snapshot(t);
  assert.equal(s.rows.length, s.rows.filter(r => /^Row\d\d$/.test(r.name)).length, 'every row is a user preset');
  assert(s.scrollHeight > s.clientHeight, `the presets list scrolls (${s.scrollHeight} > ${s.clientHeight})`);
  t.measure({ name: 'listed', presets: s.rows.length, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight });
  await t.evidence('export-preset-order-open');

  // 2. drag a row that is not selected three places up; mid-drag the lifted
  // copy, the ghost row and the landing line are shown
  const pick = s.rows.length - 2;
  const dragIdx = s.rows[pick].on ? pick - 1 : pick;
  const targetIdx = dragIdx - 3;
  const dragged = s.rows[dragIdx].id;
  const before2 = ids(s), on2 = onId(s);
  const expected2 = moveTo(before2, dragged, targetIdx);
  const from = await center(t, dragged);
  s = await snapshot(t);
  const to = { x: from.x, y: s.rows[targetIdx].top + 6 };
  await t.driver.hold(from, to);
  await until(async () => (await snapshot(t)).float, 'the lifted row while dragging');
  s = await snapshot(t);
  assert(s.float, 'a lifted copy follows the pointer');
  assert(s.rows.some(r => r.ghost && r.id === dragged), 'the dragged row shows as a ghost in the list');
  assert(s.drop, 'a landing line shows where the row will go');
  assert(s.lineOnTop, 'the landing line shows over the lifted row');
  assert(s.sideways <= 0, `dragging does not scroll the list sideways (${s.sideways})`);
  t.measure({ name: 'mid-drag', dragged, from: dragIdx, to: targetIdx });
  await t.evidence('export-preset-order-mid-drag');
  await t.driver.dropAt(to);
  await until(async () => ids(await snapshot(t)).join() === expected2.join(), 'the dragged row lands at its new place');
  s = await snapshot(t);
  assert.deepEqual(ids(s), expected2, 'the new order after the drop');
  assert.equal(onId(s), on2, 'the selected preset did not change on the drop');
  assert(!s.float && !s.drop, 'the drag marks are gone after release');
  t.measure({ name: 'dropped', order: s.rows.map(r => r.name) });

  // 3. a plain click applies a preset
  const clicked = s.rows.find(r => !r.on).id;
  await click(t, rowButton(clicked));
  await until(async () => onId(await snapshot(t)) === clicked, 'a plain click selects the preset');
  assert.deepEqual(ids(await snapshot(t)), expected2, 'a plain click keeps the order');

  // 4. Escape during a drag cancels it; releasing over the same row changes nothing
  s = await snapshot(t);
  const a = s.rows.find(r => !r.on && r.id !== clicked);
  const ai = s.rows.indexOf(a);
  const b = s.rows[ai >= 2 ? ai - 2 : ai + 2];
  const beforeEsc = ids(s), onEsc = onId(s);
  const fromA = await center(t, a.id);
  s = await snapshot(t);   // both places from one scroll position
  const toB = { x: fromA.x, y: s.rows.find(r => r.id === b.id).cy };
  await t.driver.hold(fromA, toB);
  await until(async () => (await snapshot(t)).float, 'the lifted row before Escape');
  await t.driver.keys(ESCAPE);
  await until(async () => !(await snapshot(t)).float, 'Escape removes the lifted row');
  s = await snapshot(t);
  assert.deepEqual(ids(s), beforeEsc, 'Escape leaves the order unchanged');
  assert(s.dialog, 'Escape during a drag does not close the dialog');
  const under = s.rows.find(r => fromA.y > r.top && fromA.y < r.top + r.height);
  assert.equal(under?.id, a.id, 'the dragged row is still under its starting point');
  await t.driver.dropAt(fromA, toB);
  await pause(400);
  s = await snapshot(t);
  assert.deepEqual(ids(s), beforeEsc, 'releasing over the same row after Escape keeps the order');
  assert.equal(onId(s), onEsc, `the row released over (${a.name}) was not applied`);
  assert(s.dialog, 'the dialog is still open after the cancelled drag');
  t.measure({ name: 'escape', order: s.rows.map(r => r.name) });
  await t.evidence('export-preset-order-escape');
  const nextClick = s.rows.find(r => !r.on && r.id !== a.id).id;
  await click(t, rowButton(nextClick));
  await until(async () => onId(await snapshot(t)) === nextClick, 'a plain click still applies after a cancelled drag');

  // 5. a row held at the bottom edge scrolls to the end and stops there
  s = await snapshot(t);
  const edgeRow = s.rows.find(r => !r.on);
  const edgeFrom = await center(t, edgeRow.id);
  s = await snapshot(t);
  assert(s.scrollTop + s.clientHeight < s.scrollHeight - 1, 'the list has room to scroll before the edge drag');
  s = await snapshot(t);
  const edgeTo = { x: edgeFrom.x, y: s.boxBottom - 8 };
  const beforeEdge = ids(s), onEdge = onId(s);
  const heightBefore = s.scrollHeight;
  await t.driver.hold(edgeFrom, edgeTo);
  await until(async () => (await snapshot(t)).scrollTop > 0, 'the list scrolls while a row is held at the bottom edge');
  await until(async () => {
    const x = await snapshot(t);
    return x.scrollTop + x.clientHeight >= x.scrollHeight - 1;
  }, 'the list scrolls to its end');
  const stopA = (await snapshot(t)).scrollTop;
  await pause(1500);
  const stopB = await snapshot(t);
  assert.equal(stopB.scrollTop, stopA, 'the list stops scrolling at its end');
  assert.equal(stopB.scrollHeight, heightBefore, 'the list did not grow while dragging');
  t.measure({ name: 'edge', scrollTop: stopB.scrollTop, scrollHeight: stopB.scrollHeight, clientHeight: stopB.clientHeight });
  await t.evidence('export-preset-order-edge');
  await t.driver.dropAt(edgeTo);
  const expected5 = moveTo(beforeEdge, edgeRow.id, beforeEdge.length - 1);
  await until(async () => ids(await snapshot(t)).join() === expected5.join(), 'release at the edge puts the row last');
  s = await snapshot(t);
  assert.deepEqual(ids(s), expected5, 'the row released at the edge is last');
  assert.equal(onId(s), onEdge, 'the selected preset did not change at the edge drop');

  // 6. Alt+ArrowUp on a focused row moves it one place and keeps focus on it
  s = await snapshot(t);
  const mover = s.rows[4];
  const moverIdx = s.rows.indexOf(mover);
  const expected6 = moveTo(ids(s), mover.id, moverIdx - 1);
  await click(t, rowButton(mover.id));
  await until(async () => (await snapshot(t)).focused === mover.id, 'the row has focus');
  await t.driver.chord(ALT, UP);
  await until(async () => ids(await snapshot(t)).join() === expected6.join(), 'Alt+ArrowUp moves the row up one place');
  await until(async () => (await snapshot(t)).focused === mover.id, 'focus stays on the moved row');
  s = await snapshot(t);
  const pos = moverIdx;
  const expectedStatus = `${mover.name}, position ${pos} of ${s.rows.length}`;
  assert(s.status.includes(mover.name), `status names the row: ${JSON.stringify(s.status)}`);
  assert(s.status.includes(`position ${pos} of ${s.rows.length}`), `status gives the position: ${JSON.stringify(s.status)}`);
  assert(!/[{}]/.test(s.status), `status has no raw braces: ${JSON.stringify(s.status)}`);
  t.measure({ name: 'alt-arrow', status: s.status, expected: expectedStatus });
  await t.evidence('export-preset-order-alt-arrow');

  // 7. double-click still opens rename; Enter keeps the name
  const renamed = s.rows[0];
  const c7 = await reveal(t, rowButton(renamed.id));
  await t.driver.point(c7.x, c7.y, 2);
  await until(async () => (await snapshot(t)).rename, 'double-click opens the rename field');
  const typedName = await t.driver.observe(() => document.querySelector('.export-presets li input.field')?.value ?? null);
  assert.equal(typedName, renamed.name, 'the rename field holds the preset name');
  await t.driver.keys(ENTER);
  await until(async () => !(await snapshot(t)).rename, 'Enter closes the rename field');
  s = await snapshot(t);
  assert.deepEqual(ids(s), expected6, 'the order is unchanged by the rename');
  assert.equal(s.rows.find(r => r.id === renamed.id)?.name, renamed.name, 'the name is unchanged');

  // 8. close and reopen: the order is kept
  const finalOrder = ids(s), finalOn = onId(s);
  await textButton(t, `${dialog} .modal-foot`, 'Cancel');
  await until(async () => !(await snapshot(t)).dialog, 'the dialog closed');
  await openExport(t);
  s = await snapshot(t);
  assert.deepEqual(ids(s), finalOrder, 'the order is kept after reopening the dialog');
  assert.equal(onId(s), finalOn, 'the selected preset is kept after reopening');
  t.measure({ name: 'reopened', order: s.rows.map(r => r.name) });
  await t.evidence('export-preset-order-reopened');
  await textButton(t, `${dialog} .modal-foot`, 'Cancel');
  await until(async () => !(await snapshot(t)).dialog, 'the dialog closed again');
}
