// SPDX-License-Identifier: GPL-3.0-or-later
// The Library's Justified layout (justifiedLayout.ts): completed rows fill the width exactly, the last row stays at
// target height and left aligned, a panorama gets its own row, bad aspect ratios fall back, and the row lookups the
// grid scrolls and moves the cursor by.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>null;export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { calculateJustifiedLayout, findRowAtY, findNearestInAdjacentRow, visibleRowRange } = await import('../app/src/justifiedLayout.ts');
const { justifiedWindow, justifiedDestination } = await import('../app/src/useJustifiedFilmstrip.ts');

const items = (...ratios) => ratios.map((aspectRatio, i) => ({ id: i, aspectRatio }));
const opts = { width: 1000, targetHeight: 200, gapX: 4, gapY: 4 };
const rows = (l) => [...l.rowStarts].map((s, r) => Array.from({ length: l.rowCounts[r] }, (_, k) => s + k));

test('an empty library has no rows and no height', () => {
  const l = calculateJustifiedLayout([], opts);
  assert.equal(l.contentHeight, 0);
  assert.equal(l.rowStarts.length, 0);
  assert.equal(findRowAtY(l, 10), -1);
  assert.equal(visibleRowRange(l, 0, 500), null);
});

test('completed rows fill the width exactly, gaps included, at a common height', () => {
  const l = calculateJustifiedLayout(items(1.5, 1, 0.66, 1.78, 1, 1.5, 0.75, 1.33, 1, 1.5, 1, 1, 1.2, 0.8), opts);
  const r = rows(l);
  assert.ok(r.length >= 3);
  for (const row of r.slice(0, -1)) {
    const last = row.at(-1);
    assert.ok(Math.abs(l.x[last] + l.photoWidth[last] - 1000) < 1e-6, `row ${row} reaches the right edge`);
    for (const i of row) assert.equal(l.photoHeight[i], l.photoHeight[row[0]]);
    for (let k = 1; k < row.length; k++) {
      assert.ok(Math.abs(l.x[row[k]] - (l.x[row[k - 1]] + l.photoWidth[row[k - 1]] + 4)) < 1e-6, 'a 4 px gap between neighbors');
    }
  }
});

test('photos keep their aspect ratio except the one that takes up the rounding in a justified row', () => {
  const l = calculateJustifiedLayout(items(1.5, 1, 2, 1, 1.5, 1, 1, 1, 1.5, 1), opts);
  for (const row of rows(l).slice(0, -1)) {
    for (const i of row.slice(0, -1)) {
      const ratio = [1.5, 1, 2, 1, 1.5, 1, 1, 1, 1.5, 1][i];
      assert.ok(Math.abs(l.photoWidth[i] / l.photoHeight[i] - ratio) < 1e-9);
    }
  }
});

test('the last row stays left aligned at the target height instead of stretching', () => {
  const l = calculateJustifiedLayout(items(1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1), opts);
  const tail = rows(l).at(-1);
  assert.deepEqual(tail, [6, 7]);
  assert.equal(l.x[6], 0);
  assert.equal(l.photoHeight[6], 200);
  assert.equal(l.photoWidth[6], 300);
  assert.equal(l.x[7], 304);
  assert.ok(l.photoHeight[0] > 200, 'completed rows above are scaled up to fill the width');
});

test('a panorama that opens a row gets the row to itself, inside the width', () => {
  const l = calculateJustifiedLayout(items(8, 1, 1), opts);
  assert.deepEqual(rows(l)[0], [0]);
  assert.ok(l.photoWidth[0] <= 1000 + 1e-6);
  assert.ok(Math.abs(l.photoWidth[0] / l.photoHeight[0] - 8) < 1e-6, 'it keeps its true ratio');
});

test('rows stack with the vertical gap and the decoration below each row', () => {
  const l = calculateJustifiedLayout(items(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1), { ...opts, gapY: 10, rowDecorationHeight: 20 });
  assert.ok(l.rowTops.length >= 2);
  for (let r = 1; r < l.rowTops.length; r++) {
    assert.ok(Math.abs(l.rowTops[r] - (l.rowTops[r - 1] + l.rowHeights[r - 1] + 10)) < 1e-9);
  }
  const lastRow = l.rowTops.length - 1;
  assert.ok(Math.abs(l.contentHeight - (l.rowTops[lastRow] + l.rowHeights[lastRow])) < 1e-9, 'no trailing gap');
  assert.equal(l.rowHeights[0] - l.photoHeight[0], 20);
  assert.equal(l.y[0], 0);
});

test('every photo is in exactly one row, in order, and rowByIndex agrees', () => {
  const l = calculateJustifiedLayout(items(...Array.from({ length: 57 }, (_, i) => 0.6 + (i % 7) * 0.3)), opts);
  assert.deepEqual(rows(l).flat(), Array.from({ length: 57 }, (_, i) => i));
  rows(l).forEach((row, r) => row.forEach((i) => assert.equal(l.rowByIndex[i], r)));
});

test('bad aspect ratios and options give finite geometry', () => {
  const l = calculateJustifiedLayout(items(0, -2, Number.NaN, Infinity, 1), { width: Number.NaN, targetHeight: 0, gapX: -5, gapY: Number.NaN, fallbackAspectRatio: 1.5 });
  for (const a of [l.x, l.y, l.photoWidth, l.photoHeight, l.rowTops, l.rowHeights]) assert.ok([...a].every(Number.isFinite));
  assert.ok(Number.isFinite(l.contentHeight) && l.contentHeight >= 0);
  const fallback = calculateJustifiedLayout(items(0), { ...opts, fallbackAspectRatio: 2 });
  assert.equal(fallback.photoWidth[0] / fallback.photoHeight[0], 2);
});

test('a narrow viewport still gives every photo a row of its own width', () => {
  const l = calculateJustifiedLayout(items(1, 1, 1), { width: 150, targetHeight: 200, gapX: 4, gapY: 4 });
  assert.deepEqual(rows(l), [[0], [1], [2]]);
  assert.ok([...l.photoWidth].every((w) => w <= 150 + 1e-6));
});

test('findRowAtY finds the row under a coordinate, a gap belongs to the row below', () => {
  const l = calculateJustifiedLayout(items(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1), opts);
  assert.equal(findRowAtY(l, 0), 0);
  assert.equal(findRowAtY(l, l.rowTops[1]), 1);
  assert.equal(findRowAtY(l, l.rowTops[0] + l.rowHeights[0] - 1), 0);
  assert.equal(findRowAtY(l, l.rowTops[1] - 1), 1, 'the gap above row 1');
  assert.equal(findRowAtY(l, 1e9), l.rowTops.length - 1);
});

test('the cursor moves to the photo nearest in the adjacent row, and stays at the ends', () => {
  const l = calculateJustifiedLayout(items(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1), opts);
  const r = rows(l);
  assert.ok(r.length >= 2);
  const first = r[0];
  const down = findNearestInAdjacentRow(l, first[0], 1);
  assert.equal(down, r[1][0], 'leftmost goes to leftmost');
  const rightmost = findNearestInAdjacentRow(l, first.at(-1), 1);
  assert.ok(r[1].includes(rightmost));
  assert.ok(l.x[rightmost] >= l.x[down]);
  assert.equal(findNearestInAdjacentRow(l, first[0], -1), first[0], 'no row above');
  assert.equal(findNearestInAdjacentRow(l, r.at(-1)[0], 1), r.at(-1)[0], 'no row below');
  assert.equal(findNearestInAdjacentRow(l, -1, 1), -1);
  assert.equal(findNearestInAdjacentRow(l, 999, 1), 999);
});

test('visibleRowRange adds whole rows of overscan and clamps to the layout', () => {
  const l = calculateJustifiedLayout(items(...Array.from({ length: 60 }, () => 1)), opts);
  const total = l.rowTops.length;
  assert.ok(total > 6);
  const [a, b] = visibleRowRange(l, l.rowTops[3], 1, 1);
  assert.deepEqual([a, b], [2, 4]);
  assert.deepEqual(visibleRowRange(l, 0, 1, 0), [0, 0]);
  assert.deepEqual(visibleRowRange(l, -500, 1, 0), [0, 0], 'a negative scroll is the top');
  assert.equal(visibleRowRange(l, 1e9, 500, 2)[1], total - 1);
  assert.deepEqual(visibleRowRange(l, 0, 1e9, 3), [0, total - 1]);
});

test('justifiedWindow returns an empty range for an empty layout and 3-row overscan otherwise', () => {
  const empty = calculateJustifiedLayout([], opts);
  assert.deepEqual(justifiedWindow(empty, 0, 400), { first: 0, last: 0, before: 0, after: 0 });

  const l = calculateJustifiedLayout(items(...Array.from({ length: 60 }, () => 1)), opts);
  const midRow = 5;
  const win = justifiedWindow(l, l.rowTops[midRow], 1);
  assert.equal(win.first, l.rowStarts[midRow - 3]);
  assert.equal(win.last, l.rowStarts[midRow + 3] + l.rowCounts[midRow + 3]);
  assert.equal(win.before, 0);
  assert.equal(win.after, 0);

  const atTop = justifiedWindow(l, 0, 1);
  assert.equal(atTop.first, 0);
  const atBottom = justifiedWindow(l, 1e9, 500);
  assert.equal(atBottom.last, 60);
});

test('justifiedDestination navigates Home, End, ArrowLeft/Right, and negative index while skipping Known entries', () => {
  const l = calculateJustifiedLayout(items(1, 1, 1, 1, 1), opts);
  const imgs = [
    { path: '/k0.jpg' },
    { imgid: 101 },
    { path: '/k2.jpg' },
    { imgid: 103 },
    { path: '/k4.jpg' },
  ];
  assert.equal(justifiedDestination(l, imgs, 1, 'Home', 400), 101);
  assert.equal(justifiedDestination(l, imgs, 1, 'End', 400), 103);
  assert.equal(justifiedDestination(l, imgs, -1, 'ArrowLeft', 400), 103);
  assert.equal(justifiedDestination(l, imgs, -1, 'ArrowRight', 400), 101);
  assert.equal(justifiedDestination(l, imgs, 1, 'ArrowRight', 400), 103);
  assert.equal(justifiedDestination(l, imgs, 3, 'ArrowLeft', 400), 101);
  assert.equal(justifiedDestination(l, imgs, 1, 'ArrowLeft', 400), null);
  assert.equal(justifiedDestination(l, imgs, 3, 'ArrowRight', 400), null);
});

test('justifiedDestination ArrowUp/Down picks nearest center and skips rows with no imgid, and PageUp/Down jumps by viewport', () => {
  // 4 rows of 5 square photos each (width 1000, targetHeight 200, gap 4 -> 5 per row).
  const l = calculateJustifiedLayout(items(...Array.from({ length: 20 }, () => 1)), opts);
  const r = rows(l);
  assert.ok(r.length >= 4, `expected >= 4 rows, got ${r.length}`);

  // Make row 1 contain only Known entries (no imgid) so ArrowDown from row 0 must skip row 1 and land on row 2.
  const imgs = Array.from({ length: 20 }, (_, i) => (
    r[1].includes(i) ? { path: `/pending-${i}.jpg` } : { imgid: 1000 + i }
  ));

  const rightInRow0 = r[0].at(-1);
  const expectedInRow2 = r[2].at(-1);
  assert.equal(justifiedDestination(l, imgs, rightInRow0, 'ArrowDown', 400), 1000 + expectedInRow2);
  assert.equal(justifiedDestination(l, imgs, expectedInRow2, 'ArrowUp', 400), 1000 + rightInRow0);
  // Boundary: ArrowUp from top row and ArrowDown from bottom row return null.
  assert.equal(justifiedDestination(l, imgs, r[0][0], 'ArrowUp', 400), null);
  assert.equal(justifiedDestination(l, imgs, r.at(-1)[0], 'ArrowDown', 400), null);

  // PageDown from row 0 with a viewport covering 2+ rows jumps past row 1 into row 2 or 3.
  const pageDown = justifiedDestination(l, imgs, r[0][0], 'PageDown', l.rowHeights[0] * 2.5);
  assert.ok(pageDown !== null && pageDown >= 1000 + r[2][0], `expected PageDown to jump >= row 2, got ${pageDown}`);
  // PageDown from the last row falls back to the last ImageEntry; PageUp from the first row falls back to the first.
  assert.equal(justifiedDestination(l, imgs, r.at(-1)[0], 'PageDown', 400), 1000 + r.at(-1).at(-1));
  assert.equal(justifiedDestination(l, imgs, r[0][2], 'PageUp', 400), 1000 + r[0][0]);
});
