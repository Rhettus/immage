import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateJustifiedLayout, findNearestInAdjacentRow, findRowAtY, visibleRowRange,
} from "../src/justifiedLayout.ts";

const items = (ratios) => ratios.map((aspectRatio, id) => ({ id, aspectRatio }));

test("empty and single-photo layouts are valid", () => {
  const empty = calculateJustifiedLayout([], { width: 800, targetHeight: 200, gapX: 8, gapY: 10 });
  assert.equal(empty.contentHeight, 0);
  assert.equal(findRowAtY(empty, 0), -1);
  assert.equal(visibleRowRange(empty, 0, 400), null);
  const one = calculateJustifiedLayout(items([2]), { width: 800, targetHeight: 200, gapX: 8, gapY: 10 });
  assert.deepEqual([...one.rowCounts], [1]);
  assert.equal(one.photoWidth[0], 400);
  assert.equal(one.photoHeight[0], 200);
});

test("landscapes, portraits, squares, and mixed ratios preserve proportions", () => {
  for (const ratios of [[1.5, 1.5, 1.5], [0.7, 0.7, 0.7], [1, 1, 1], [1.8, 0.7, 1, 2.1]]) {
    const layout = calculateJustifiedLayout(items(ratios), { width: 1000, targetHeight: 240, gapX: 5, gapY: 7 });
    for (let i = 0; i < ratios.length; i++) {
      assert.ok(Math.abs(layout.photoWidth[i] / layout.photoHeight[i] - ratios[i]) < 1e-9);
    }
    for (let r = 0; r < layout.rowStarts.length; r++) {
      assert.ok(Number.isFinite(layout.rowHeights[r]));
    }
  }
});

test("completed rows edge-align after pixel rounding; last row is left aligned", () => {
  const layout = calculateJustifiedLayout(items([1.3, 1.1, 1.7, 0.8, 1.3]), {
    width: 1001, targetHeight: 220, gapX: 3, gapY: 11,
  });
  for (let row = 0; row < layout.rowStarts.length - 1; row++) {
    const last = layout.rowStarts[row] + layout.rowCounts[row] - 1;
    assert.equal(layout.x[last] + layout.photoWidth[last], 1001);
  }
  const lastRow = layout.rowStarts.length - 1;
  if (layout.rowCounts[lastRow] === 1) assert.equal(layout.x[layout.rowStarts[lastRow]], 0);
  assert.ok(layout.contentHeight >= layout.rowHeights[0]);
});

test("a panorama at the start of a row can share it with neighboring photos", () => {
  const layout = calculateJustifiedLayout(items([2.65, 4 / 3, 0.75, 4 / 3, 4 / 3, 1]), {
    width: 1500, targetHeight: 200, gapX: 5, gapY: 10,
  });
  assert.deepEqual([...layout.rowCounts], [5, 1]);
  assert.equal(layout.x[4] + layout.photoWidth[4], 1500);
  assert.ok(Math.abs(layout.photoWidth[0] / layout.photoHeight[0] - 2.65) < 1e-9);
});

test("panoramas wider than the viewport at target height stand alone", () => {
  const layout = calculateJustifiedLayout(items([5, 1.5, 1.5]), {
    width: 900, targetHeight: 240, gapX: 8, gapY: 10,
  });
  assert.equal(layout.rowCounts[0], 1);
  assert.equal(layout.photoWidth[0], 900);
  assert.equal(layout.photoHeight[0], 180);
});

test("invalid dimensions use the fallback aspect ratio", () => {
  const layout = calculateJustifiedLayout(items([0, NaN, -1]), {
    width: 900, targetHeight: 240, gapX: 8, gapY: 10, fallbackAspectRatio: 1.5,
  });
  for (let i = 0; i < layout.ids.length; i++) {
    assert.ok(Math.abs(layout.photoWidth[i] / layout.photoHeight[i] - 1.5) < 1e-9);
  }
});

test("EXIF orientation is represented by supplying the displayed ratio", () => {
  const landscape = calculateJustifiedLayout([{ id: "rotated", aspectRatio: 3 / 4 }], {
    width: 400, targetHeight: 200, gapX: 0, gapY: 0,
  });
  assert.ok(Math.abs(landscape.photoWidth[0] / landscape.photoHeight[0] - 0.75) < 1e-9);
});

test("row lookup and nearest adjacent-row navigation work with uneven rows", () => {
  const layout = calculateJustifiedLayout(items([1.6, 1.6, 1.6, 0.7, 0.7, 0.7, 0.7]), {
    width: 900, targetHeight: 220, gapX: 6, gapY: 12,
  });
  assert.ok(layout.rowStarts.length >= 2);
  assert.equal(findRowAtY(layout, layout.rowTops[1]), 1);
  const firstOfNext = layout.rowStarts[1];
  assert.equal(findNearestInAdjacentRow(layout, 0, 1), firstOfNext);
  assert.equal(findNearestInAdjacentRow(layout, firstOfNext, -1), 0);
  assert.deepEqual(visibleRowRange(layout, 0, layout.rowHeights[0], 0), [0, 1]);
});

test("narrow viewports and repeated inputs remain deterministic", () => {
  const options = { width: 0.4, targetHeight: 180, gapX: 4, gapY: 6 };
  const a = calculateJustifiedLayout(items([0.4, 2.8, 0.1]), options);
  const b = calculateJustifiedLayout(items([0.4, 2.8, 0.1]), options);
  assert.deepEqual([...a.x], [...b.x]);
  assert.deepEqual([...a.photoWidth], [...b.photoWidth]);
  assert.ok([...a.photoWidth, ...a.photoHeight].every(Number.isFinite));
});

test("rows never let spacing consume the viewport", () => {
  const layout = calculateJustifiedLayout(items([0.02, 0.02, 0.02, 0.02]), {
    width: 5, targetHeight: 100, gapX: 8, gapY: 2,
  });
  assert.equal(layout.rowStarts.length, 4);
  for (const width of layout.photoWidth) assert.ok(width <= 5);
});

test("extreme portrait groups stay near target height and leave unused width", () => {
  const layout = calculateJustifiedLayout(items(Array(15).fill(0.01)), {
    width: 1_000, targetHeight: 100, gapX: 4, gapY: 5,
  });
  for (const height of layout.photoHeight) assert.ok(height <= 135);
  const last = layout.rowStarts.length - 1;
  const lastIndex = layout.rowStarts[last] + layout.rowCounts[last] - 1;
  assert.ok(layout.x[lastIndex] + layout.photoWidth[lastIndex] < 1_000);
});

test("final row edge-aligns when its aspect sum exactly matches target height", () => {
  const layout = calculateJustifiedLayout(items([1, 1, 1, 1, 1]), {
    width: 1_000, targetHeight: 200, gapX: 0, gapY: 0,
  });
  assert.equal(layout.rowStarts.length, 1);
  assert.equal(layout.photoWidth[4] + layout.x[4], 1_000);
});
