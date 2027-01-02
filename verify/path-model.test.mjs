// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  catmullToBezier,
  deletePoint,
  insertPointOnSegment,
  makePath,
  MAX_FREEHAND_POINTS,
  moveHandle,
  movePath,
  movePoint,
  nearestOnPath,
  openPreviewPoints,
  pathCenter,
  scaleFeather,
  simplifyFreehand,
  svgFeatherGuideD,
  svgPathD,
  toggleSmooth,
} from '../app/src/pathModel.ts';

const near = (a, b, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

test('catmullToBezier matches darktable formula', () => {
  const [bx1, by1, bx2, by2] = catmullToBezier(0, 0, 1, 0, 2, 1, 3, 1);
  near(bx1, (-0 + 6 * 1 + 2) / 6);
  near(by1, (-0 + 6 * 0 + 1) / 6);
  near(bx2, (1 + 6 * 2 - 3) / 6);
  near(by2, (0 + 6 * 1 - 1) / 6);
});

test('makePath builds closed smooth path with auto handles', () => {
  const p = makePath([[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]);
  assert.equal(p.type, 'path');
  assert.equal(p.points.length, 4);
  assert.deepEqual(p.smooth, [true, true, true, true]);
  // Handles on a square should not collapse onto corners
  assert.ok(Math.hypot(p.points[0][4] - p.points[0][0], p.points[0][5] - p.points[0][1]) > 0.05);
  assert.ok(svgPathD(p.points, 100, 100).endsWith('Z'));
});

test('openPreviewPoints handles 1, 2, and 3+ anchors', () => {
  assert.equal(openPreviewPoints([]).length, 0);
  assert.equal(openPreviewPoints([[0.1, 0.2]]).length, 1);
  const two = openPreviewPoints([[0.1, 0.2], [0.8, 0.5]]);
  assert.equal(two.length, 2);
  assert.ok(svgPathD(two, 100, 100, false).startsWith('M10,20 C'));
  assert.ok(!svgPathD(two, 100, 100, false).endsWith('Z'));
});

test('simplifyFreehand reduces dense circle and caps point count', () => {
  const raw = [];
  for (let i = 0; i < 300; i++) {
    const a = (2 * Math.PI * i) / 300;
    raw.push([0.5 + 0.25 * Math.cos(a), 0.5 + 0.25 * Math.sin(a)]);
  }
  const p = simplifyFreehand(raw, 1.5);
  assert.ok(p);
  assert.ok(p.points.length >= 6 && p.points.length <= 24, `expected simplified count, got ${p.points.length}`);

  // Noisy high-frequency loop must be capped at MAX_FREEHAND_POINTS
  const noisy = [];
  for (let i = 0; i < 400; i++) {
    const a = (2 * Math.PI * i) / 400;
    const r = 0.25 + 0.04 * Math.sin(i * 1.7);
    noisy.push([0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)]);
  }
  const capped = simplifyFreehand(noisy, 1, 0.001, MAX_FREEHAND_POINTS);
  assert.ok(capped);
  assert.ok(capped.points.length <= MAX_FREEHAND_POINTS, `capped at ${MAX_FREEHAND_POINTS}, got ${capped.points.length}`);

  // Degenerate stroke returns null
  assert.equal(simplifyFreehand([[0.5, 0.5], [0.5, 0.5]]), null);
});

test('movePath and pathCenter translate all anchors and handles', () => {
  const p = makePath([[0.2, 0.2], [0.6, 0.2], [0.4, 0.6]]);
  const [cx, cy] = pathCenter(p);
  near(cx, 0.4);
  near(cy, 1 / 3);
  const moved = movePath(p, 0.1, -0.05);
  near(moved.points[0][0], p.points[0][0] + 0.1);
  near(moved.points[0][3], p.points[0][3] - 0.05);
  near(moved.points[0][4], p.points[0][4] + 0.1);
});

test('movePoint updates smooth points and preserves USER handles', () => {
  let p = makePath([[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]);
  // Bend handle on point 1 -> makes it USER
  p = moveHandle(p, 1, 2, 0.9, 0.4);
  assert.equal(p.smooth?.[1], false);
  const beforeC2 = [p.points[1][4], p.points[1][5]];
  // Moving point 1 shifts its USER handle by the same delta
  const m = movePoint(p, 1, 0.85, 0.25);
  near(m.points[1][4], beforeC2[0] + 0.05);
  near(m.points[1][5], beforeC2[1] + 0.05);
});

test('moveHandle mirrors opposite handle when smooth, and breaks tangent when keepTangent=false', () => {
  const p = makePath([[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]);
  const bent = moveHandle(p, 0, 2, 0.35, 0.1, true);
  assert.equal(bent.smooth?.[0], false);
  const [x, y, c1x, c1y, c2x, c2y] = bent.points[0];
  const v1 = [c1x - x, c1y - y], v2 = [c2x - x, c2y - y];
  const dot = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2));
  near(dot, -1, 1e-4, 'opposite handle stays collinear');

  const broken = moveHandle(p, 0, 2, 0.35, 0.1, false);
  near(broken.points[0][2], p.points[0][2]);
  near(broken.points[0][3], p.points[0][3]);
});

test('toggleSmooth switches between smooth and sharp corner', () => {
  const p = makePath([[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]]);
  const corner = toggleSmooth(p, 0);
  assert.equal(corner.smooth?.[0], false);
  near(corner.points[0][2], corner.points[0][0]);
  near(corner.points[0][4], corner.points[0][0]);

  const back = toggleSmooth(corner, 0);
  assert.equal(back.smooth?.[0], true);
  near(back.points[0][4], p.points[0][4], 1e-6);
});

test('deletePoint removes a point but never goes below 3', () => {
  const p = makePath([[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]);
  const d1 = deletePoint(p, 1);
  assert.equal(d1.points.length, 3);
  const d2 = deletePoint(d1, 0);
  assert.equal(d2.points.length, 3);
  assert.equal(d2, d1);
});

test('insertPointOnSegment preserves curve shape exactly (de Casteljau)', () => {
  const p = makePath([[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]]);
  const hit = nearestOnPath(p, 0.5, 0.15, 1);
  assert.equal(hit.seg, 0);
  near(hit.t, 0.5, 0.05);
  const { path: ins, index } = insertPointOnSegment(p, hit.seg, hit.t);
  assert.equal(ins.points.length, 5);
  assert.equal(index, 1);
  // Sample points on the two new sub-segments must match the original curve
  const evalC = (a, b, t) => {
    const m = 1 - t;
    const c0 = m * m * m, c1 = 3 * m * m * t, c2 = 3 * m * t * t, c3 = t * t * t;
    return [c0 * a[0] + c1 * a[4] + c2 * b[2] + c3 * b[0], c0 * a[1] + c1 * a[5] + c2 * b[3] + c3 * b[1]];
  };
  for (const u of [0.2, 0.5, 0.8]) {
    const [ox, oy] = evalC(p.points[0], p.points[1], hit.t * u);
    const [nx, ny] = evalC(ins.points[0], ins.points[1], u);
    near(nx, ox, 1e-6);
    near(ny, oy, 1e-6);
  }
});

test('scaleFeather scales uneven borders proportionally', () => {
  const p = { ...makePath([[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]], 0.04), borders: [[0.01, 0.02], [0.02, 0.03], [0.04, 0.01]] };
  const half = scaleFeather(p, 0.02);
  near(half.feather, 0.02);
  near(half.borders[0][0], 0.005);
  near(half.borders[2][0], 0.02);
  const zero = scaleFeather(p, 0);
  near(zero.feather, 0);
  assert.equal('borders' in zero, false);
});

test('svgFeatherGuideD produces outward guide when feathered and empty when zero', () => {
  const p = makePath([[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]], 0.02);
  const d = svgFeatherGuideD(p, 1000, 1000);
  assert.ok(d.startsWith('M') && d.endsWith('Z'));
  assert.equal(svgFeatherGuideD({ ...p, feather: 0 }, 1000, 1000), '');
});
