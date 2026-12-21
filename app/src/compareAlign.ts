// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The math of the two side-by-side compare views (the editor's A/B, Auto Cull's lightbox): one zoom, panning that
// moves both photos, and a remembered offset between them. A pane's position is the point of its photo at the pane's
// centre, as fractions of the photo (0..1); the offset is how far B's centre sits from A's, in those fractions. A
// locked pan moves both centres by the same fraction and keeps the offset; a single-pane pan changes it. Pure, so the
// rules are tested without a window (verify/compare-align.test.mjs).
export type Pt = { x: number; y: number };
export type Pane = "a" | "b";
// a point of a photo (fractions) held under a point of its pane (px from the pane's corner) while the zoom changes
export type Anchor = { ix: number; iy: number; sx: number; sy: number };

export const NO_OFFSET: Pt = { x: 0, y: 0 };
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const clampPt = (p: Pt): Pt => ({ x: clamp01(p.x), y: clamp01(p.y) });
export const hasOffset = (o: Pt) => o.x !== 0 || o.y !== 0;

// A photo that fits its pane on an axis stays centred on it; one larger than the pane has its centre kept where it
// still covers the pane, so its edges never pull away from the frame.
export const holdAxis = (v: number, size: number, pane: number): number => {
  if (!(size > 0) || size <= pane) return 0.5;
  const edge = pane / (2 * size);
  return Math.min(1 - edge, Math.max(edge, v));
};
export const clampCenter = (p: Pt, contentW: number, contentH: number, paneW: number, paneH: number): Pt => ({
  x: holdAxis(p.x, contentW, paneW),
  y: holdAxis(p.y, contentH, paneH),
});
export type PaneBounds = { cw: number; ch: number; w: number; h: number };
const clampIn = (p: Pt, b?: PaneBounds): Pt => (b ? clampCenter(p, b.cw, b.ch, b.w, b.h) : clampPt(p));

// B's centre for A's, and A's for B's; a centre cannot leave its photo
export const followB = (a: Pt, off: Pt): Pt => clampPt({ x: a.x + off.x, y: a.y + off.y });
export const leadA = (b: Pt, off: Pt): Pt => clampPt({ x: b.x - off.x, y: b.y - off.y });

// A drag of `pane` that moved its photo by `frac` (fractions of that photo; the centre moves the other way) from
// centres `start`. Locked, the other pane follows by the same fraction and the offset stays; solo (`solo`), only the
// dragged pane moves and the offset takes the difference. When `bounds` are given, each pane stops at its own frame.
export function panCenters(
  start: { a: Pt; b: Pt }, pane: Pane, frac: Pt, solo: boolean, off: Pt,
  bounds?: { a?: PaneBounds; b?: PaneBounds },
): { a: Pt; b: Pt; offset: Pt } {
  const dragged = clampIn(
    { x: (pane === "a" ? start.a.x : start.b.x) - frac.x, y: (pane === "a" ? start.a.y : start.b.y) - frac.y },
    pane === "a" ? bounds?.a : bounds?.b,
  );
  if (solo) {
    return pane === "a" ? { a: dragged, b: start.b, offset: { x: start.b.x - dragged.x, y: start.b.y - dragged.y } }
      : { a: start.a, b: dragged, offset: { x: dragged.x - start.a.x, y: dragged.y - start.a.y } };
  }
  const a = pane === "a" ? dragged : clampIn(leadA(dragged, off), bounds?.a);
  return { a, b: clampIn(followB(a, off), bounds?.b), offset: off };
}

// the anchor a zoom at `anchor` in pane `from` gives the other pane: the same point of its photo, moved by the offset
export function mapAnchor(anchor: Anchor, off: Pt, from: Pane): Anchor {
  const k = from === "a" ? 1 : -1;
  return { ...anchor, ix: clamp01(anchor.ix + k * off.x), iy: clamp01(anchor.iy + k * off.y) };
}

// N-pane helpers: each pane i stores its offset relative to pane 0 (offsets[0] = NO_OFFSET)
export function mapAnchorBetween(anchor: Anchor, fromOffset: Pt, toOffset: Pt): Anchor {
  return {
    ...anchor,
    ix: clamp01(anchor.ix + (toOffset.x - fromOffset.x)),
    iy: clamp01(anchor.iy + (toOffset.y - fromOffset.y)),
  };
}

export function followOffset(center: Pt, fromOffset: Pt, toOffset: Pt): Pt {
  return clampPt({ x: center.x + (toOffset.x - fromOffset.x), y: center.y + (toOffset.y - fromOffset.y) });
}

export function updateSoloOffset(offsets: readonly Pt[], soloIndex: number, oldCenter: Pt, newCenter: Pt): Pt[] {
  const dx = newCenter.x - oldCenter.x, dy = newCenter.y - oldCenter.y;
  if (soloIndex === 0) {
    return offsets.map((o, i) => (i === 0 ? NO_OFFSET : { x: o.x - dx, y: o.y - dy }));
  }
  return offsets.map((o, i) => (i === soloIndex ? { x: o.x + dx, y: o.y + dy } : o));
}

export function computeOffsetsFromCenters(centers: readonly Pt[]): Pt[] {
  const c0 = centers[0] ?? { x: 0.5, y: 0.5 };
  return centers.map((c, i) => (i === 0 ? NO_OFFSET : { x: c.x - c0.x, y: c.y - c0.y }));
}

// Fit of a photo of `s` pixels in a pane of `w` x `h` device pixels less `margin`, as device pixels per photo pixel;
// never past 100% or the drawn bitmap's own pixels (`bw` wide), so a preview is not upscaled
export function fitScaleOf(w: number, h: number, margin: number, s: { w: number; h: number; bw?: number }): number {
  if (!(s.w > 0) || !(s.h > 0)) return 1;
  return Math.max(1e-6, Math.min(1, (w - margin) / s.w, (h - margin) / s.h, (s.bw ?? s.w) / s.w));
}

// B's scale for A's `z` (device pixels per photo pixel): proportional by each photo's Fit scale, so same-size
// photos share the exact same zoom and different-size photos grow and shrink together at matching apparent size.
export function partnerScale(z: number, fitA: number, fitB: number): number {
  if (!(fitA > 0)) return fitB;
  return fitB * (z / fitA);
}

// a scroll position of `view` px over `content` px as the fraction of the content at the view's centre; content
// that fits is centred
export const scrollCenter = (scroll: number, view: number, content: number) =>
  content > view ? clamp01((scroll + view / 2) / content) : 0.5;
// the scroll that puts fraction `center` at the view's centre, kept within the content
export const scrollFor = (center: number, view: number, content: number) =>
  content > view ? Math.max(0, Math.min(content - view, center * content - view / 2)) : 0;
