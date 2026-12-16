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

// B's centre for A's, and A's for B's; a centre cannot leave its photo
export const followB = (a: Pt, off: Pt): Pt => clampPt({ x: a.x + off.x, y: a.y + off.y });
export const leadA = (b: Pt, off: Pt): Pt => clampPt({ x: b.x - off.x, y: b.y - off.y });

// A drag of `pane` that moved its photo by `frac` (fractions of that photo; the centre moves the other way) from
// centres `start`. Locked, the other pane follows by the same fraction and the offset stays; solo (`solo`), only the
// dragged pane moves and the offset takes the difference.
export function panCenters(start: { a: Pt; b: Pt }, pane: Pane, frac: Pt, solo: boolean, off: Pt): { a: Pt; b: Pt; offset: Pt } {
  const dragged = clampPt({ x: (pane === "a" ? start.a.x : start.b.x) - frac.x, y: (pane === "a" ? start.a.y : start.b.y) - frac.y });
  if (solo) {
    return pane === "a" ? { a: dragged, b: start.b, offset: { x: start.b.x - dragged.x, y: start.b.y - dragged.y } }
      : { a: start.a, b: dragged, offset: { x: dragged.x - start.a.x, y: dragged.y - start.a.y } };
  }
  const a = pane === "a" ? dragged : leadA(dragged, off);
  return { a, b: followB(a, off), offset: off };
}

// the anchor a zoom at `anchor` in pane `from` gives the other pane: the same point of its photo, moved by the offset
export function mapAnchor(anchor: Anchor, off: Pt, from: Pane): Anchor {
  const k = from === "a" ? 1 : -1;
  return { ...anchor, ix: clamp01(anchor.ix + k * off.x), iy: clamp01(anchor.iy + k * off.y) };
}

// Fit of a photo of `s` pixels in a pane of `w` x `h` device pixels less `margin`, as device pixels per photo pixel;
// never past 100% or the drawn bitmap's own pixels (`bw` wide), so a preview is not upscaled
export function fitScaleOf(w: number, h: number, margin: number, s: { w: number; h: number; bw?: number }): number {
  if (!(s.w > 0) || !(s.h > 0)) return 1;
  return Math.max(1e-6, Math.min(1, (w - margin) / s.w, (h - margin) / s.h, (s.bw ?? s.w) / s.w));
}

// B's scale for A's `z` (device pixels per photo pixel). A numeric zoom is the same scale on each photo's own
// pixels; A at or under its Fit is B at (or under) its own Fit by the same ratio. Above A's Fit, B keeps its own
// Fit until the shared scale passes it, so a smaller B never shrinks while A zooms in
export function partnerScale(z: number, fitA: number, fitB: number): number {
  if (!(fitA > 0)) return fitB;
  return z <= fitA * 1.001 ? fitB * (z / fitA) : Math.max(z, fitB);
}

// a scroll position of `view` px over `content` px as the fraction of the content at the view's centre; content
// that fits is centred
export const scrollCenter = (scroll: number, view: number, content: number) =>
  content > view ? clamp01((scroll + view / 2) / content) : 0.5;
// the scroll that puts fraction `center` at the view's centre, kept within the content
export const scrollFor = (center: number, view: number, content: number) =>
  content > view ? Math.max(0, Math.min(content - view, center * content - view / 2)) : 0;
