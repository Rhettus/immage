// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// app/src/mapModel.ts and the area in tripModel.ts: how large a dot is, which photos show around it and where,
// and the circle that picks the photos inside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bestPhotos, dotRadius, dotRadiusOf, hoverLayout, within, RING_THUMB } from '../app/src/mapModel.ts';
import { areaEdge, areaOutline, areaRadius, distanceKm, inArea } from '../app/src/tripModel.ts';

test('more photos make a larger dot, and the map draws the size the page counts with', () => {
  const sizes = [1, 2, 10, 50, 100, 400, 900].map(dotRadius);
  for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i] > sizes[i - 1] + 1, sizes.join());
  assert.equal(dotRadius(1e6), 36);
  const run = (e) => !Array.isArray(e) ? e : { min: Math.min, max: Math.max, '*': (a, b) => a * b, '^': (a, b) => a ** b }[e[0]](...e.slice(1).map(run));
  for (const n of [1, 7, 120, 5000]) assert.ok(Math.abs(run(dotRadiusOf(n)) - dotRadius(n)) < 1e-9);
});

test('the highest rated photos come first, then by time, and rejected ones last', () => {
  const photo = (imgid, rating, hour, rejected = false) => ({ imgid, rating, rejected, exif: { datetime: `2026:05:01 ${String(hour).padStart(2, '0')}:00:00` } });
  const all = [photo(1, 0, 10), photo(2, 5, 12, true), photo(3, 4, 13), photo(4, 5, 14), photo(5, 4, 11), photo(6, 0, 9)];
  assert.deepEqual(bestPhotos(all, 9).map((i) => i.imgid), [4, 5, 3, 6, 1, 2]);
  assert.deepEqual(bestPhotos(all, 2).map((i) => i.imgid), [4, 5]);
  assert.equal(all[0].imgid, 1, 'the list itself keeps its order');
});

test('photos around a dot stay on the map, wherever the dot is', () => {
  for (const stage of [{ width: 1100, height: 800 }, { width: 700, height: 500 }, { width: 330, height: 300 }, { width: 270, height: 220 }])
    for (const style of ['ring', 'card']) for (const n of [1, 3, 8, 500]) for (const fx of [0, 0.1, 0.5, 1]) for (const fy of [0, 0.5, 1]) {
      const dot = { x: fx * stage.width, y: fy * stage.height, radius: dotRadius(n) };
      const at = hoverLayout(style, dot, stage, n), where = JSON.stringify({ stage, style, n, dot, at });
      const boxes = at.kind === 'ring' ? at.at.map((b) => ({ ...b, ...RING_THUMB })) : [{ left: at.left, top: at.top, width: at.width, height: at.small ? 136 : 262 }];
      for (const b of boxes) assert.ok(b.left >= 0 && b.top >= 0 && b.left + b.width <= stage.width && b.top + b.height <= stage.height, where);
      assert.ok(within(at.keep, dot.x, dot.y), 'the way from the dot to its photos keeps them open');
      if (stage.width < 400) assert.equal(at.kind, 'card', 'no room for a ring in the panel');
      if (at.kind === 'ring') assert.equal(at.at.length, Math.min(8, n));
    }
});

test('an area is a circle on the globe, over the date line too', () => {
  for (const center of [[-9.14, 38.72], [179.9, -18], [10, 64]]) {
    const area = { center, km: 300 }, line = areaOutline(area);
    for (const p of line) assert.ok(Math.abs(distanceKm(center, p) - 300) < 0.01);
    assert.deepEqual(line[0], line[line.length - 1]);
    for (let i = 1; i < line.length; i++) assert.ok(Math.abs(line[i][0] - line[i - 1][0]) < 5, 'no jump across the map');
  }
  assert.ok(inArea({ center: [179.9, -18], km: 100 }, [-179.8, -18]));
  assert.ok(!inArea({ center: [179.9, -18], km: 20 }, [-179.8, -18]));
  const north = areaEdge({ center: [0, 0], km: 111.19 }, 0);
  assert.ok(Math.abs(north[1] - 1) < 0.01 && Math.abs(north[0]) < 1e-9);
});

test('an area never reaches a pole, nor shrinks to nothing', () => {
  assert.ok(areaRadius([0, 80], 5000) < distanceKm([0, 80], [0, 90]));
  assert.ok(areaRadius([0, 0], 0) > 0);
});
