// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The print guides the editor draws over a page: the safe area (what a printer
// may trim past) and the binding's gutter (what the fold hides), from the
// sourced values in formats.json `guides`, and what on the page falls outside
// them: words past the safe line, a framed photo past it, and the subject of a
// photo printed to the edge lying in the trim or the fold.
import formats from "./formats.json";
import type { Book, BookGeometry, BookPageGeom, BookPhotoRef } from "../bindings";

export type Rect = { x: number; y: number; w: number; h: number };
export type GuideIssue = { kind: "text" | "frame" | "trim" | "fold"; rect: Rect };
export type PageGuides = { safe: Rect; gutter: Rect | null; issues: GuideIssue[] };

const G = (formats as unknown as { guides: { safe_mm: number; gutter_mm: Record<Book["binding"], number> } }).guides;

/** Which edge of page `n` is bound: a right-hand page (odd) at its left, a left-hand page (even) at its right; the cover none. */
export function boundEdge(n: number): "left" | "right" | null {
  if (n <= 0) return null;
  return n % 2 === 1 ? "left" : "right";
}

/** The box round a photo's subject in the photo's own frame (0..1), when the photo was analysed and one was found. */
export function subjectOf(ref: BookPhotoRef | undefined): Rect | null {
  const s = (ref as unknown as { insight?: { subject?: unknown } } | undefined)?.insight?.subject;
  if (!s) return null;
  if (Array.isArray(s) && s.length === 4) return { x: +s[0], y: +s[1], w: +s[2], h: +s[3] };
  const o = s as Record<string, number>;
  if ("x" in o) return { x: o.x, y: o.y, w: o.w, h: o.h };
  if ("left" in o) return { x: o.left, y: o.top, w: o.width, h: o.height };
  return null;
}

/** What page `number` keeps clear of its trim, in mm, [left, top, right, bottom]: the safe
 *  area, and on the bound side the binding's fold (books_layout.rs insets). */
export function insets(binding: Book["binding"], number: number): [number, number, number, number] {
  const s = G.safe_mm, fold = Math.max(s, G.gutter_mm[binding] ?? 0);
  const edge = boundEdge(number);
  return edge === "left" ? [fold, s, s, s] : edge === "right" ? [s, s, fold, s] : [s, s, s, s];
}

const inside = (r: Rect, a: Rect, slack = 0.3) =>
  r.x >= a.x - slack && r.y >= a.y - slack && r.x + r.w <= a.x + a.w + slack && r.y + r.h <= a.y + a.h + slack;
const meets = (r: Rect, a: Rect) => r.x < a.x + a.w && r.x + r.w > a.x && r.y < a.y + a.h && r.y + r.h > a.y;

/** The guides of one page and what breaks them, in millimetres from the page's top left at the trim. */
export function pageGuides(book: Book, geo: BookGeometry, page: BookPageGeom): PageGuides {
  const W = geo.width_mm, H = geo.height_mm;
  const edge = boundEdge(page.number);
  const g = edge ? G.gutter_mm[book.binding] ?? 0 : 0;
  const [inL, inT, inR, inB] = insets(book.binding, page.number);
  const safe = { x: inL, y: inT, w: W - inL - inR, h: H - inT - inB };
  const gutter = edge && g > 0 ? { x: edge === "left" ? 0 : W - g, y: 0, w: g, h: H } : null;
  const issues: GuideIssue[] = [];
  for (const it of page.items) {
    if (it.kind === "text") {
      if (!inside(it.box, safe)) issues.push({ kind: "text", rect: it.box });
      continue;
    }
    const edgeToEdge = it.box.x < 0 || it.box.y < 0 || it.box.x + it.box.w > W || it.box.y + it.box.h > H;
    if (!edgeToEdge) {
      if (!inside(it.box, safe)) issues.push({ kind: "frame", rect: it.box });
      continue;
    }
    // a photo to the edge loses its outside to the trim and its inside to the fold: its subject must stay clear of both
    const sub = subjectOf(book.photos[it.photo]);
    if (!sub) continue;
    const c = it.crop;
    const r = { x: it.box.x + ((sub.x - c.x) / c.w) * it.box.w, y: it.box.y + ((sub.y - c.y) / c.h) * it.box.h, w: (sub.w / c.w) * it.box.w, h: (sub.h / c.h) * it.box.h };
    // only the part of the subject on this page counts
    const onPage = { x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(W, r.x + r.w) - Math.max(0, r.x), h: Math.min(H, r.y + r.h) - Math.max(0, r.y) };
    if (onPage.w <= 0 || onPage.h <= 0) continue;
    if (gutter && meets(onPage, gutter)) issues.push({ kind: "fold", rect: onPage });
    else if (!inside(onPage, safe)) issues.push({ kind: "trim", rect: onPage });
  }
  return { safe, gutter, issues };
}
