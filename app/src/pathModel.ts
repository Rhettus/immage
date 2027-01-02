// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Pure geometry and editing operations for closed hand-drawn Bézier path masks.
// Curves are computed here using darktable's Catmull-Rom to cubic Bézier
// formula (_path_catmull_to_bezier in darktable/src/develop/masks/path.c) so
// the page overlay and the engine render the same outline.
import type { Path } from "./masks";

export type Pt = [number, number];
export type PathPoint = [number, number, number, number, number, number];

export const DEFAULT_PATH_FEATHER = 0.005;
export const MAX_FREEHAND_POINTS = 48;

function cleanSmooth(smooth: boolean[] | undefined): boolean[] | undefined {
  return smooth && smooth.some(Boolean) ? smooth : undefined;
}

// Exact port of darktable's _path_catmull_to_bezier (masks/path.c)
export function catmullToBezier(
  x1: number, y1: number, x2: number, y2: number,
  x3: number, y3: number, x4: number, y4: number,
): [number, number, number, number] {
  return [
    (-x1 + 6 * x2 + x3) / 6,
    (-y1 + 6 * y2 + y3) / 6,
    (x2 + 6 * x3 - x4) / 6,
    (y2 + 6 * y3 - y4) / 6,
  ];
}

// Recompute automatic cubic handles for all smooth (NORMAL) points of a closed path.
export function recomputeSmooth(points: number[][], smooth?: boolean[]): PathPoint[] {
  const n = points.length;
  const out = points.map((p) => p.slice(0, 6) as PathPoint);
  if (n < 3 || !smooth) return out;
  for (let k = 0; k < n; k++) {
    if (!smooth[k]) continue;
    const p1 = out[(k - 2 + n) % n];
    const p2 = out[(k - 1 + n) % n];
    const p3 = out[k];
    const p4 = out[(k + 1) % n];
    const p5 = out[(k + 2) % n];
    const [, , c1x, c1y] = catmullToBezier(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1], p4[0], p4[1]);
    const [c2x, c2y] = catmullToBezier(p2[0], p2[1], p3[0], p3[1], p4[0], p4[1], p5[0], p5[1]);
    out[k] = [p3[0], p3[1], c1x, c1y, c2x, c2y];
  }
  return out;
}

// Smooth cubic points for an open path while clicking points (before closing).
export function openPreviewPoints(anchors: Pt[]): PathPoint[] {
  const n = anchors.length;
  if (n === 0) return [];
  if (n === 1) return [[anchors[0][0], anchors[0][1], anchors[0][0], anchors[0][1], anchors[0][0], anchors[0][1]]];
  const get = (i: number) => anchors[Math.max(0, Math.min(n - 1, i))];
  const out: PathPoint[] = [];
  for (let k = 0; k < n; k++) {
    const p1 = get(k - 2), p2 = get(k - 1), p3 = get(k), p4 = get(k + 1), p5 = get(k + 2);
    const [, , c1x, c1y] = catmullToBezier(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1], p4[0], p4[1]);
    const [c2x, c2y] = catmullToBezier(p2[0], p2[1], p3[0], p3[1], p4[0], p4[1], p5[0], p5[1]);
    out.push([p3[0], p3[1], c1x, c1y, c2x, c2y]);
  }
  return out;
}

// Build a closed smooth Path from 3+ anchor points.
export function makePath(anchors: Pt[], feather = DEFAULT_PATH_FEATHER, mode?: "add" | "subtract"): Path {
  const smooth = anchors.map(() => true);
  const raw = anchors.map(([x, y]) => [x, y, x, y, x, y]);
  const points = recomputeSmooth(raw, smooth);
  return { type: "path", points, smooth, feather, ...(mode ? { mode } : {}) };
}

// Perpendicular distance from point p to segment a-b in aspect-corrected space.
function segDist(p: Pt, a: Pt, b: Pt, aspect: number): number {
  const px = p[0] * aspect, py = p[1];
  const ax = a[0] * aspect, ay = a[1];
  const bx = b[0] * aspect, by = b[1];
  const lx = bx - ax, ly = by - ay, len2 = lx * lx + ly * ly;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * lx + (py - ay) * ly) / len2)) : 0;
  return Math.hypot(px - (ax + t * lx), py - (ay + t * ly));
}

function rdp(pts: Pt[], eps: number, aspect: number): Pt[] {
  if (pts.length <= 2) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  let best = -1, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], a, b, aspect);
    if (d > best) { best = d; idx = i; }
  }
  if (best <= eps) return [a, b];
  const left = rdp(pts.slice(0, idx + 1), eps, aspect);
  const right = rdp(pts.slice(idx), eps, aspect);
  return [...left.slice(0, -1), ...right];
}

// Simplify a closed freehand loop into a small set of smooth control points,
// capping the point count so dragging stays responsive.
export function simplifyFreehand(
  raw: Pt[],
  aspect = 1,
  tolerance = 0.008,
  maxPoints = MAX_FREEHAND_POINTS,
  feather = DEFAULT_PATH_FEATHER,
  mode?: "add" | "subtract",
): Path | null {
  if (raw.length < 3) return null;
  // Deduplicate near-coincident consecutive samples
  const clean: Pt[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = clean[clean.length - 1];
    if (Math.hypot((raw[i][0] - prev[0]) * aspect, raw[i][1] - prev[1]) > 1e-4) clean.push(raw[i]);
  }
  if (clean.length > 1) {
    const first = clean[0], last = clean[clean.length - 1];
    if (Math.hypot((last[0] - first[0]) * aspect, last[1] - first[1]) < 1e-4) clean.pop();
  }
  if (clean.length < 3) return null;

  // Split closed loop at the vertex farthest from clean[0] so RDP has two real endpoints
  let farIdx = 1, farDist = -1;
  for (let i = 1; i < clean.length; i++) {
    const d = Math.hypot((clean[i][0] - clean[0][0]) * aspect, clean[i][1] - clean[0][1]);
    if (d > farDist) { farDist = d; farIdx = i; }
  }
  if (farDist < 1e-3) return null;

  const half1 = clean.slice(0, farIdx + 1);
  const half2 = [...clean.slice(farIdx), clean[0]];

  let eps = tolerance;
  let result: Pt[] = [];
  for (let attempt = 0; attempt < 30; attempt++) {
    const a = rdp(half1, eps, aspect);
    const b = rdp(half2, eps, aspect);
    result = [...a.slice(0, -1), ...b.slice(0, -1)];
    if (result.length <= maxPoints) break;
    eps *= 1.5;
  }
  if (result.length > maxPoints) {
    const sampled: Pt[] = [];
    for (let i = 0; i < maxPoints; i++) sampled.push(result[Math.floor((i * result.length) / maxPoints)]);
    result = sampled;
  }
  if (result.length < 3) {
    // Fallback: pick 3 well-spaced points from clean if the loop was very small/flat
    const mid1 = Math.floor(farIdx / 2);
    const mid2 = farIdx + Math.floor((clean.length - farIdx) / 2);
    const tri = [clean[0], clean[mid1 === 0 ? 1 : mid1], clean[farIdx], clean[mid2 === farIdx ? clean.length - 1 : mid2]];
    const uniq: Pt[] = [];
    for (const p of tri) {
      if (!uniq.some((q) => Math.hypot((p[0] - q[0]) * aspect, p[1] - q[1]) < 1e-4)) uniq.push(p);
    }
    if (uniq.length < 3) return null;
    result = uniq;
  }
  return makePath(result, feather, mode);
}

export function pathCenter(p: Path): Pt {
  const n = p.points.length;
  if (!n) return [0.5, 0.5];
  let sx = 0, sy = 0;
  for (const pt of p.points) { sx += pt[0]; sy += pt[1]; }
  return [sx / n, sy / n];
}

export function movePath(p: Path, dx: number, dy: number): Path {
  return {
    ...p,
    points: p.points.map(([x, y, c1x, c1y, c2x, c2y]) => [
      x + dx, y + dy, c1x + dx, c1y + dy, c2x + dx, c2y + dy,
    ]),
  };
}

export function movePoint(p: Path, index: number, nx: number, ny: number): Path {
  if (index < 0 || index >= p.points.length) return p;
  const old = p.points[index];
  const dx = nx - old[0], dy = ny - old[1];
  const next = p.points.map((pt, i) =>
    i === index ? [nx, ny, pt[2] + dx, pt[3] + dy, pt[4] + dx, pt[5] + dy] : pt.slice(),
  );
  return { ...p, points: recomputeSmooth(next, p.smooth) };
}

export function moveHandle(
  p: Path,
  index: number,
  which: 1 | 2,
  hx: number,
  hy: number,
  keepTangent = true,
): Path {
  if (index < 0 || index >= p.points.length) return p;
  const pt = p.points[index].slice();
  const [x, y] = pt;
  const prevC1x = pt[2] - x, prevC1y = pt[3] - y;
  const prevC2x = pt[4] - x, prevC2y = pt[5] - y;
  const len1 = Math.hypot(prevC1x, prevC1y), len2 = Math.hypot(prevC2x, prevC2y);
  // Mirror the opposite handle's angle if the two handles were previously collinear (smooth)
  const wasCollinear = len1 > 1e-6 && len2 > 1e-6 && (prevC1x * prevC2x + prevC1y * prevC2y) / (len1 * len2) < -0.98;

  if (which === 1) {
    pt[2] = hx; pt[3] = hy;
    const d = Math.hypot(hx - x, hy - y);
    if (keepTangent && wasCollinear && d > 1e-6) {
      pt[4] = x - ((hx - x) / d) * len2;
      pt[5] = y - ((hy - y) / d) * len2;
    }
  } else {
    pt[4] = hx; pt[5] = hy;
    const d = Math.hypot(hx - x, hy - y);
    if (keepTangent && wasCollinear && d > 1e-6) {
      pt[2] = x - ((hx - x) / d) * len1;
      pt[3] = y - ((hy - y) / d) * len1;
    }
  }

  const points = p.points.map((q, i) => (i === index ? pt : q.slice()));
  const smoothArr = p.points.map((_, i) => (i === index ? false : Boolean(p.smooth?.[i])));
  const smooth = cleanSmooth(smoothArr);
  const out: Path = { ...p, points };
  if (smooth) out.smooth = smooth; else delete out.smooth;
  return out;
}

export function toggleSmooth(p: Path, index: number): Path {
  if (index < 0 || index >= p.points.length) return p;
  const wasSmooth = Boolean(p.smooth?.[index]);
  const smoothArr = p.points.map((_, i) => (i === index ? !wasSmooth : Boolean(p.smooth?.[i])));
  const pts = p.points.map((pt, i) => {
    if (i !== index || !wasSmooth) return pt.slice();
    // Turning smooth -> corner collapses handles onto the anchor
    return [pt[0], pt[1], pt[0], pt[1], pt[0], pt[1]];
  });
  const smooth = cleanSmooth(smoothArr);
  const out: Path = { ...p, points: recomputeSmooth(pts, smooth) };
  if (smooth) out.smooth = smooth; else delete out.smooth;
  return out;
}

export function deletePoint(p: Path, index: number): Path {
  if (p.points.length <= 3 || index < 0 || index >= p.points.length) return p;
  const points = p.points.filter((_, i) => i !== index);
  const smooth = cleanSmooth(p.smooth?.filter((_, i) => i !== index));
  const borders = p.borders?.filter((_, i) => i !== index);
  const out: Path = { ...p, points: recomputeSmooth(points, smooth) };
  if (smooth) out.smooth = smooth; else delete out.smooth;
  if (borders) out.borders = borders; else delete out.borders;
  return out;
}

function evalCubic(a: number[], b: number[], t: number): Pt {
  const m = 1 - t;
  const c0 = m * m * m, c1 = 3 * m * m * t, c2 = 3 * m * t * t, c3 = t * t * t;
  return [
    c0 * a[0] + c1 * a[4] + c2 * b[2] + c3 * b[0],
    c0 * a[1] + c1 * a[5] + c2 * b[3] + c3 * b[1],
  ];
}

export type OutlineHit = { seg: number; t: number; x: number; y: number; dist: number };

// Nearest point on the closed Bézier outline in aspect-corrected units.
export function nearestOnPath(p: Path, x: number, y: number, aspect = 1): OutlineHit {
  const n = p.points.length;
  let best: OutlineHit = { seg: 0, t: 0, x: 0, y: 0, dist: Infinity };
  const STEPS = 24;
  for (let k = 0; k < n; k++) {
    const a = p.points[k], b = p.points[(k + 1) % n];
    let bestT = 0, bestD = Infinity;
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      const [qx, qy] = evalCubic(a, b, t);
      const d = Math.hypot((qx - x) * aspect, qy - y);
      if (d < bestD) { bestD = d; bestT = t; }
    }
    // Refine locally around bestT
    let lo = Math.max(0, bestT - 1 / STEPS), hi = Math.min(1, bestT + 1 / STEPS);
    for (let r = 0; r < 6; r++) {
      const t1 = lo + (hi - lo) / 3, t2 = hi - (hi - lo) / 3;
      const [x1, y1] = evalCubic(a, b, t1), [x2, y2] = evalCubic(a, b, t2);
      const d1 = Math.hypot((x1 - x) * aspect, y1 - y);
      const d2 = Math.hypot((x2 - x) * aspect, y2 - y);
      if (d1 < d2) hi = t2; else lo = t1;
    }
    const t = (lo + hi) / 2;
    const [qx, qy] = evalCubic(a, b, t);
    const d = Math.hypot((qx - x) * aspect, qy - y);
    if (d < best.dist) best = { seg: k, t, x: qx, y: qy, dist: d };
  }
  return best;
}

// Insert a point on segment `seg -> (seg+1)%n` at parameter `t` using exact
// de Casteljau subdivision so the curve shape does not change.
export function insertPointOnSegment(p: Path, seg: number, t: number): { path: Path; index: number } {
  const n = p.points.length;
  const i0 = ((seg % n) + n) % n;
  const i1 = (i0 + 1) % n;
  const a = p.points[i0], b = p.points[i1];
  const lerp = (u: number, v: number) => u + (v - u) * t;
  const p01x = lerp(a[0], a[4]), p01y = lerp(a[1], a[5]);
  const p12x = lerp(a[4], b[2]), p12y = lerp(a[5], b[3]);
  const p23x = lerp(b[2], b[0]), p23y = lerp(b[3], b[1]);
  const p012x = lerp(p01x, p12x), p012y = lerp(p01y, p12y);
  const p123x = lerp(p12x, p23x), p123y = lerp(p12y, p23y);
  const mx = lerp(p012x, p123x), my = lerp(p012y, p123y);

  const pts = p.points.map((pt) => pt.slice());
  pts[i0][4] = p01x; pts[i0][5] = p01y;
  pts[i1][2] = p23x; pts[i1][3] = p23y;
  const inserted: PathPoint = [mx, my, p012x, p012y, p123x, p123y];
  const index = i0 + 1;
  pts.splice(index, 0, inserted);

  // Mark i0, inserted, and i1 as USER so the exact subdivided handles are kept
  const smoothArr = p.points.map((_, i) => Boolean(p.smooth?.[i]));
  smoothArr[i0] = false;
  smoothArr[i1] = false;
  smoothArr.splice(index, 0, false);
  const smooth = cleanSmooth(smoothArr);

  const out: Path = { ...p, points: pts };
  if (smooth) out.smooth = smooth; else delete out.smooth;
  if (p.borders) {
    const ba = p.borders[i0], bb = p.borders[i1];
    const borders = p.borders.map((pair) => [pair[0], pair[1]] as [number, number]);
    borders.splice(index, 0, [lerp(ba[0], bb[0]), lerp(ba[1], bb[1])]);
    out.borders = borders;
  }
  return { path: out, index };
}

export function scaleFeather(p: Path, newFeather: number): Path {
  const f = Math.max(0, Math.min(1, newFeather));
  if (p.borders && p.feather > 1e-6 && f > 0) {
    const k = f / p.feather;
    return {
      ...p,
      feather: f,
      borders: p.borders.map(([a, b]) => [Math.min(1, a * k), Math.min(1, b * k)]),
    };
  }
  const out: Path = { ...p, feather: f };
  delete out.borders;
  return out;
}

// SVG path `d` attribute for closed or open cubic Bézier points in (W, H) pixels.
export function svgPathD(points: number[][], W: number, H: number, closed = true): string {
  const n = points.length;
  if (n === 0) return "";
  if (n === 1) return `M${points[0][0] * W},${points[0][1] * H}`;
  const parts = [`M${points[0][0] * W},${points[0][1] * H}`];
  const segs = closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const a = points[k], b = points[(k + 1) % n];
    parts.push(`C${a[4] * W},${a[5] * H} ${b[2] * W},${b[3] * H} ${b[0] * W},${b[1] * H}`);
  }
  if (closed) parts.push("Z");
  return parts.join(" ");
}

// Outward-offset dashed feather guide matching darktable's outward-only path feather.
export function svgFeatherGuideD(p: Path, W: number, H: number): string {
  const border = p.feather * Math.min(W, H);
  if (border <= 0.5 || p.points.length < 3) return "";
  // Sample the closed curve into a dense polyline in pixel coordinates
  const poly: Pt[] = [];
  const n = p.points.length;
  for (let k = 0; k < n; k++) {
    const a = p.points[k], b = p.points[(k + 1) % n];
    const ax = a[0] * W, ay = a[1] * H, c1x = a[4] * W, c1y = a[5] * H;
    const c2x = b[2] * W, c2y = b[3] * H, bx = b[0] * W, by = b[1] * H;
    const approx = Math.hypot(c1x - ax, c1y - ay) + Math.hypot(c2x - c1x, c2y - c1y) + Math.hypot(bx - c2x, by - c2y);
    const steps = Math.min(24, Math.max(4, Math.ceil(approx / 12)));
    for (let i = 0; i < steps; i++) {
      const t = i / steps, m = 1 - t;
      const c0 = m * m * m, c1 = 3 * m * m * t, c2 = 3 * m * t * t, c3 = t * t * t;
      poly.push([
        c0 * ax + c1 * c1x + c2 * c2x + c3 * bx,
        c0 * ay + c1 * c1y + c2 * c2y + c3 * by,
      ]);
    }
  }
  const m = poly.length;
  if (m < 3) return "";
  // Signed area in screen coordinates (y down): > 0 is clockwise, < 0 is counter-clockwise.
  // Outward normal for CW (area > 0) is (+ty, -tx); for CCW (area < 0) is (-ty, +tx).
  let area2 = 0;
  for (let i = 0; i < m; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % m];
    area2 += x0 * y1 - x1 * y0;
  }
  const sign = area2 >= 0 ? 1 : -1;
  const parts: string[] = [];
  for (let i = 0; i < m; i++) {
    const prev = poly[(i - 1 + m) % m], curr = poly[i], next = poly[(i + 1) % m];
    const tx = next[0] - prev[0], ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty);
    if (len < 1e-6) continue;
    const nx = (sign * ty) / len, ny = (-sign * tx) / len;
    parts.push(`${parts.length ? "L" : "M"}${(curr[0] + nx * border).toFixed(1)},${(curr[1] + ny * border).toFixed(1)}`);
  }
  if (!parts.length) return "";
  parts.push("Z");
  return parts.join(" ");
}
