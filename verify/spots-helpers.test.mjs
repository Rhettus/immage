// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free: retouch spot ordering, layer placement, fill color conversion, and
// generative-removal helpers in app/src/spots.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import './load-app-ts.mjs';

const S = await import('../app/src/spots.ts');

const circle = (mode, over = {}) => ({
  type: 'circle', x: 0.4, y: 0.5, r: 0.05, mode, feather: 0.2, opacity: 1, ...over,
});
const brush = (mode, over = {}) => ({
  type: 'brush', points: [[0.2, 0.3], [0.3, 0.4]], size: 0.04, mode, feather: 0.1, opacity: 1, ...over,
});

test('orderSpots puts heal and clone spots before fill and blur, then sorts fill/blur stably by layer', () => {
  const f2a = circle('fill', { layer: 2, x: 0.1 });
  const h1 = circle('heal', { x: 0.2, sx: 0.5, sy: 0.5 });
  const b0 = circle('blur', { x: 0.3 }); // omitted layer defaults to 0
  const c1 = brush('clone', { sx: 0.6, sy: 0.6 });
  const f2b = circle('fill', { layer: 2, x: 0.4 });
  const f1 = circle('fill', { layer: 1, x: 0.5 });
  const ordered = S.orderSpots([f2a, h1, b0, c1, f2b, f1]);
  assert.deepEqual(ordered, [h1, c1, b0, f1, f2a, f2b]);
});

test('layerFor keeps fill and blur on separate layers and falls back to the last matching layer', () => {
  const spots = [
    circle('heal', { layer: 0 }),
    circle('fill', { layer: 0 }),
    circle('blur', { layer: 1 }),
    circle('fill', { layer: 2 }),
  ];
  // active layer matches mode -> keep active
  assert.equal(S.layerFor(spots, 4, 0, 'fill'), 0);
  // active layer is empty -> use active
  assert.equal(S.layerFor(spots, 4, 3, 'blur'), 3);
  // active layer holds the other mode -> fall back to the last layer holding only this mode
  assert.equal(S.layerFor(spots, 4, 1, 'fill'), 2);
  assert.equal(S.layerFor(spots, 4, 0, 'blur'), 1);
  // active out of range -> fall back to the last matching layer
  assert.equal(S.layerFor(spots, 3, 5, 'fill'), 2);
  // mixed layer is never reused for either mode, and no matching layer returns null
  const mixed = [circle('fill', { layer: 0 }), circle('blur', { layer: 0 })];
  assert.equal(S.layerFor(mixed, 1, 0, 'fill'), null);
  assert.equal(S.layerFor(mixed, 1, 0, 'blur'), null);
  // heal/clone spots on a layer do not block fill/blur from using it
  assert.equal(S.layerFor([circle('heal', { layer: 0 })], 1, 0, 'blur'), 0);
});

test('moveSpot and sourceOf shift circles and brushes with or without their source', () => {
  const c = circle('heal', { x: 0.2, y: 0.3, sx: 0.5, sy: 0.6 });
  assert.deepEqual(S.moveSpot(c, 0.1, -0.1, false), { ...c, x: 0.30000000000000004, y: 0.19999999999999998 });
  const movedWithSrc = S.moveSpot(c, 0.1, 0.2, true);
  assert.ok(Math.abs(movedWithSrc.x - 0.3) < 1e-9 && Math.abs(movedWithSrc.sx - 0.6) < 1e-9 && Math.abs(movedWithSrc.sy - 0.8) < 1e-9);
  const srcCircle = S.sourceOf(c);
  assert.ok(Math.abs(srcCircle.x - 0.5) < 1e-9 && Math.abs(srcCircle.y - 0.6) < 1e-9);
  const b = brush('clone', { points: [[0.1, 0.2], [0.2, 0.4]], sx: 0.4, sy: 0.5 });
  const srcBrush = S.sourceOf(b);
  assert.ok(Math.abs(srcBrush.points[0][0] - 0.4) < 1e-9 && Math.abs(srcBrush.points[1][1] - 0.7) < 1e-9);
  // spot with no source returns itself unchanged
  const f = circle('fill');
  assert.equal(S.sourceOf(f), f);
});

test('fillColorHsl and fillColorRgb round-trip saturated colors and preserve grayHue for grays', () => {
  assert.deepEqual(S.fillColorHsl([0.5, 0.5, 0.5], 123), { hue: 123, saturation: 0, lightness: 0.5 });
  for (const rgb of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.8, 0.3, 0.2], [0.1, 0.6, 0.9]]) {
    const back = S.fillColorRgb(S.fillColorHsl(rgb, 0));
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(back[i] - rgb[i]) < 1e-9, `${rgb} -> ${back}`);
  }
  // out-of-range inputs clamp to [0, 1]
  assert.deepEqual(S.fillColorHsl([2, -1, -1], 0), { hue: 0, saturation: 1, lightness: 0.5 });
});

test('enhancedCopy names RAW, JPEG, and shared enhanced derivatives cleanly', () => {
  assert.deepEqual(S.enhancedCopy('IMG_0001-enhanced.dng', true, new Set()), { name: 'IMG_0001-enhanced.dng', update: true });
  assert.deepEqual(S.enhancedCopy('IMG_0001.ORF', false, new Set()), { name: 'IMG_0001-enhanced.dng', update: false });
  assert.deepEqual(S.enhancedCopy('IMG_0001.ORF', false, new Set(['IMG_0001-enhanced.dng'])), { name: 'IMG_0001-enhanced.dng', update: true });
  assert.deepEqual(S.enhancedCopy('photo.JPG', false, new Set()), { name: 'photo-removed.jpg', update: false });
  assert.deepEqual(
    S.enhancedCopy('photo.jpeg', false, new Set(['photo-removed.jpg', 'photo-removed_1.jpg'])),
    { name: 'photo-removed_2.jpg', update: false },
  );
});

test('lama helpers validate preview size, RGB decoding, staleness, and model unavailability', () => {
  assert.equal(S.lamaPreviewEdge({ w: 400, h: 300 }, 1), 400);
  assert.equal(S.lamaPreviewEdge({ w: 6000, h: 4000 }, 0.1), 768);
  assert.equal(S.lamaPreviewEdge({ w: 6000, h: 4000 }, 0.5), 2048);
  assert.equal(S.lamaPreviewEdge({ w: 1200, h: 800 }, Number.NaN), 768);

  const rgb = Buffer.from([10, 20, 30, 40, 50, 60]).toString('base64');
  const decoded = S.decodeLamaRgb({ w: 2, h: 1, rgb });
  assert.deepEqual([decoded.width, decoded.height, [...decoded.pixels]], [2, 1, [10, 20, 30, 255, 40, 50, 60, 255]]);
  assert.throws(() => S.decodeLamaRgb({ w: 0, h: 1, rgb: '' }), /dimensions/);
  assert.throws(() => S.decodeLamaRgb({ w: 2, h: 2, rgb }), /RGB length/);

  assert.equal(S.lamaApplyStale({ stale: false, snapshot_hash: 'a', current_hash: 'a' }), false);
  assert.equal(S.lamaApplyStale({ stale: true, snapshot_hash: 'a', current_hash: 'a' }), true);
  assert.equal(S.lamaApplyStale({ stale: false, snapshot_hash: 'a', current_hash: 'b' }), true);

  assert.equal(S.isLamaModelUnavailable('Error: lama model not found'), true);
  assert.equal(S.isLamaModelUnavailable('AI environment unavailable'), true);
  assert.equal(S.isLamaModelUnavailable('disk full'), false);
});
