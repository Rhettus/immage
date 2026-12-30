// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Photos placed by hand: a selected photo's frame moved by its handle or
// resized by its corners and edges, snapping to the page's edges, the safe
// area, the fold, the middle and the other frames; and the order photos lie
// in. Any of these turns a page from its layout into one placed by hand
// (books_layout.rs Layout::Free), its frames starting where the layout drew
// them, so nothing jumps. Pure, so the editor and verify/books-model.test.mjs
// share it.

import type { Book, BookGeometry, BookOp, BookPageGeom } from "../bindings";
import { pageGeom, pagePlan, spreadOfPage } from "./bookModel";
import { refOf } from "./bookEdits";
import { insets } from "./bookGuides";

export type Box = [number, number, number, number];
/** Which edges a resize moves: n, s, e, w and the corners between; "move" moves the whole frame. */
export type Grip = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const HANDLES: readonly Grip[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
/** The smallest frame, as books_layout.rs keeps it. */
export const MIN_MM = 4;

/** The frames a page shows now, by slot: where the layout drew each photo. */
export function framesOf(page: BookPageGeom | null | undefined): Box[] {
  const items = (page?.items ?? []).flatMap((it) => (it.kind === "photo" && !it.across ? [it] : []));
  return [...items].sort((a, b) => a.slot - b.slot).map((it) => [it.box.x, it.box.y, it.box.w, it.box.h]);
}

/** Whether a page's frames can be placed by hand: a page with photos of its own (not the cover, nor one across a spread). */
export function placeable(book: Book, page: number): boolean {
  if (page <= 0 || spreadOfPage(book, page)?.across) return false;
  return (pagePlan(book, page)?.photos?.length ?? 0) > 0;
}


/** The page placed by hand with these frames. */
export function framesOps(book: Book, page: number, frames: Box[]): BookOp[] {
  const ref = refOf(book, page);
  return ref ? [{ op: "set_frames", page: ref as never, frames }] : [];
}

/** A photo moved to `to` in the page's order: last lies on top. A page in a layout is placed by hand first, so only the order changes. */
export function arrangeOps(book: Book, geo: BookGeometry, page: number, slot: number, to: number): BookOp[] {
  const ref = refOf(book, page);
  const plan = pagePlan(book, page);
  if (!ref || !plan) return [];
  const n = plan.photos?.length ?? 0;
  const dest = Math.max(0, Math.min(n - 1, to));
  if (dest === slot) return [];
  const first = plan.layout === "free" ? [] : framesOps(book, page, framesOf(pageGeom(geo, page)));
  return [...first, { op: "arrange_slot", page: ref as never, slot, to: dest }];
}

/** The lines a frame snaps to on a page `w` x `h` mm with bleed `b`: its edges and bleed, the safe area, the middle, the other frames. */
export function snapLines(book: Book, number: number, w: number, h: number, b: number, others: Box[]): { x: number[]; y: number[] } {
  const [l, t, r, btm] = insets(book.binding, number);
  const x = [-b, 0, w, w + b, l, w - r, w / 2];
  const y = [-b, 0, h, h + b, t, h - btm, h / 2];
  for (const [fx, fy, fw, fh] of others) {
    x.push(fx, fx + fw, fx + fw / 2);
    y.push(fy, fy + fh, fy + fh / 2);
  }
  return { x, y };
}

/** The nearest line to any of `at` within `reach`: how far to shift and the line, or none. */
function nearest(at: number[], lines: number[], reach: number): { shift: number; line: number } | null {
  let best: { shift: number; line: number } | null = null;
  for (const a of at) for (const l of lines) {
    const d = l - a;
    if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.shift))) best = { shift: d, line: l };
  }
  return best;
}

/**
 * A frame after its grip is dragged by (dx, dy) mm: moved whole, or resized by the edges the grip names (keeping its
 * shape with `keep`), then snapped to `lines` within `reach` mm. Returns the frame and the lines it snapped to.
 */
export function dragFrame(start: Box, grip: Grip, dx: number, dy: number, lines: { x: number[]; y: number[] }, reach: number, keep = false):
  { box: Box; snapped: { x: number | null; y: number | null } } {
  let [x, y, w, h] = start;
  const snapped: { x: number | null; y: number | null } = { x: null, y: null };
  if (grip === "move") {
    x += dx; y += dy;
    const sx = nearest([x, x + w / 2, x + w], lines.x, reach);
    const sy = nearest([y, y + h / 2, y + h], lines.y, reach);
    if (sx) { x += sx.shift; snapped.x = sx.line; }
    if (sy) { y += sy.shift; snapped.y = sy.line; }
    return { box: [x, y, w, h], snapped };
  }
  let x0 = x, y0 = y, x1 = x + w, y1 = y + h;
  const E = grip.includes("e"), W = grip.includes("w"), N = grip.includes("n"), S = grip.includes("s");
  if (E) x1 += dx;
  if (W) x0 += dx;
  if (S) y1 += dy;
  if (N) y0 += dy;
  const snapEdge = (v: number, ls: number[]) => { const s = nearest([v], ls, reach); return s ? s : null; };
  if (E || W) { const s = snapEdge(E ? x1 : x0, lines.x); if (s) { if (E) x1 += s.shift; else x0 += s.shift; snapped.x = s.line; } }
  if (N || S) { const s = snapEdge(S ? y1 : y0, lines.y); if (s) { if (S) y1 += s.shift; else y0 += s.shift; snapped.y = s.line; } }
  // never inside out, never smaller than the least frame
  if (x1 - x0 < MIN_MM) { if (W) x0 = x1 - MIN_MM; else x1 = x0 + MIN_MM; }
  if (y1 - y0 < MIN_MM) { if (N) y0 = y1 - MIN_MM; else y1 = y0 + MIN_MM; }
  if (keep && (E || W) && (N || S)) {
    // the corner keeps the frame's shape: the larger change leads
    const a = start[2] / start[3];
    const nw = x1 - x0, nh = y1 - y0;
    if (nw / nh > a) { const hh = nw / a; if (N) y0 = y1 - hh; else y1 = y0 + hh; } else { const ww = nh * a; if (W) x0 = x1 - ww; else x1 = x0 + ww; }
    snapped.x = snapped.y = null;
  }
  return { box: [x0, y0, x1 - x0, y1 - y0], snapped };
}

/** The slot whose frame holds the point (mm), the top one first; null for none. */
export function slotAtPoint(frames: Box[], px: number, py: number, except: number): number | null {
  for (let i = frames.length - 1; i >= 0; i--) {
    if (i === except) continue;
    const [x, y, w, h] = frames[i];
    if (px >= x && px <= x + w && py >= y && py <= y + h) return i;
  }
  return null;
}
