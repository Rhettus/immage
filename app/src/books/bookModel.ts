// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Pure helpers of the book editor: the views a reader turns through (the
// cover, page 1 alone, the spreads, the last page alone), page labels, the
// binding's look, and the editor's Undo stack. No React, no Tauri, so
// verify/books-model.test.mjs runs them under Node.

import type { Book, BookBinding, BookGeometry, BookPageGeom, BookCheck, BookPhotoRef } from "../bindings";

export type ViewKind = "cover" | "open" | "spread" | "close" | "back";

/** What one turn of the book shows: the cover alone, page 1 facing the inside cover, a spread, the last page facing
 * the inside back cover, or the book shut on its back cover. */
export type BookView = {
  kind: ViewKind;
  /** pages as a printer counts them (0 = front cover); null is an inside cover, never printed */
  left: number | null;
  right: number | null;
  /** the spread's id for kind "spread" */
  spread?: string;
};

export function views(book: Book): BookView[] {
  const out: BookView[] = [{ kind: "cover", left: null, right: 0 }, { kind: "open", left: null, right: 1 }];
  book.spreads.forEach((s, k) => out.push({ kind: "spread", left: 2 + 2 * k, right: 3 + 2 * k, spread: s.id }));
  out.push({ kind: "close", left: 2 + 2 * book.spreads.length, right: null }, { kind: "back", left: null, right: null });
  return out;
}

/** The photos on the views within `reach` of view `at` (`views` order), nearest first: what to read ahead. */
export function photosNear(book: Book, at: number, reach: number): number[] {
  const n = book.spreads.length + 4;
  const out: number[] = [];
  const seen = new Set<number>();
  const add = (s?: { ref: number } | null) => { if (s && !seen.has(s.ref)) { seen.add(s.ref); out.push(s.ref); } };
  const on = (v: number) => {
    if (v === 0) add(book.cover.photo);
    else if (v === 1) (book.first.photos ?? []).forEach(add);
    else if (v === n - 2) (book.last.photos ?? []).forEach(add);
    else if (v > 1 && v < n - 2) {
      const s = book.spreads[v - 2];
      add(s.across);
      s.pages?.forEach((p) => (p.photos ?? []).forEach(add));
    }
  };
  for (let d = 0; d <= reach; d++) {
    if (at + d < n) on(at + d);
    if (d && at - d >= 0) on(at - d);
  }
  return out;
}

export function pageGeom(geo: BookGeometry, n: number | null): BookPageGeom | null {
  if (n === null) return null;
  return geo.pages.find((p) => p.number === n) ?? null;
}

/** The view showing page `n` (the cover is 0). */
export function viewOfPage(book: Book, n: number): number {
  if (n <= 0) return 0;
  if (n === 1) return 1;
  const last = 2 + 2 * book.spreads.length;
  if (n >= last) return book.spreads.length + 2;
  return Math.floor(n / 2) + 1;
}

/** The label under the stage: Cover, Page 1, Pages 2–3, Page 24, Back cover. */
export function viewLabel(v: BookView, t: (k: string, p?: Record<string, unknown>) => string): string {
  if (v.kind === "cover") return t("books.view.cover");
  if (v.kind === "back") return t("books.view.back");
  if (v.kind === "open") return t("books.view.page", { page: 1 });
  if (v.kind === "close") return t("books.view.page", { page: v.left });
  return t("books.view.pages", { first: v.left, second: v.right });
}

/** How each binding looks on screen: the fold's shade (share of a page and depth), page edges, boards, staples. */
export const BINDING_LOOK: Record<BookBinding, { gutter: number; depth: number; edge: number; boards: boolean; staples: boolean }> = {
  hardcover: { gutter: 0.1, depth: 0.62, edge: 9, boards: true, staples: false },
  layflat: { gutter: 0.012, depth: 0.3, edge: 12, boards: true, staples: false },
  softcover: { gutter: 0.15, depth: 0.62, edge: 6, boards: false, staples: false },
  zine: { gutter: 0.045, depth: 0.5, edge: 2, boards: false, staples: true },
};

export const BINDINGS: readonly BookBinding[] = ["hardcover", "layflat", "softcover", "zine"];

/** Photos used on a page or the cover, by photo table index. */
export function usedPhotos(book: Book): Set<number> {
  const out = new Set<number>();
  const add = (s?: { ref: number } | null) => { if (s) out.add(s.ref); };
  add(book.cover.photo);
  (book.first.photos ?? []).forEach(add);
  (book.last.photos ?? []).forEach(add);
  for (const s of book.spreads) {
    add(s.across);
    s.pages?.forEach((p) => (p.photos ?? []).forEach(add));
  }
  return out;
}

/** The checks about a view's pages, worst first. */
export function checksOn(checks: BookCheck[], v: BookView): BookCheck[] {
  return checks.filter((c) => c.page !== null && (c.page === v.left || c.page === v.right));
}

/** A photo's width over height (as edited when added); 1.5 when unknown. */
export function aspectOf(p: BookPhotoRef): number {
  const a = (p.w ?? 0) > 0 && (p.h ?? 0) > 0 ? p.w! / p.h! : 1.5;
  // w and h are the sensor's, before the camera's rotation; the insight saw the upright preview
  const seen = p.insight?.aspect ?? 0;
  return seen > 0 && seen < 1 !== a < 1 && Math.abs(a - 1) > 0.02 ? 1 / a : a;
}

export const fileName = (p: BookPhotoRef) => p.path.split(/[\\/]/).pop() ?? p.path;

// ------------------------------------------------------------------ Undo

/** Book states before each change, and those undone. An assistant's revision is one step, as a user's is. */
export type History = { past: { book: Book; label: string }[]; future: { book: Book; label: string }[] };

export const NO_HISTORY: History = { past: [], future: [] };
const LIMIT = 100;

export function pushed(h: History, before: Book, label: string): History {
  return { past: [...h.past, { book: before, label }].slice(-LIMIT), future: [] };
}

/** The state to put back, and the history after; null when there is nothing to undo. */
export function undone(h: History, now: Book): { book: Book; label: string; history: History } | null {
  const last = h.past[h.past.length - 1];
  if (!last) return null;
  return { book: last.book, label: last.label, history: { past: h.past.slice(0, -1), future: [{ book: now, label: last.label }, ...h.future] } };
}

export function redone(h: History, now: Book): { book: Book; label: string; history: History } | null {
  const next = h.future[0];
  if (!next) return null;
  return { book: next.book, label: next.label, history: { past: [...h.past, { book: now, label: next.label }], future: h.future.slice(1) } };
}

/** The other's book in place of `now`, keeping the plan but taking the revision of the saved one (a put is made on it). */
export const onRevision = (book: Book, revision: number): Book => ({ ...book, revision });

/** CSS placement of an item box inside its page, as percentages of the trimmed page. */
export function boxStyle(box: { x: number; y: number; w: number; h: number }, geo: { width_mm: number; height_mm: number }) {
  return {
    left: `${(box.x / geo.width_mm) * 100}%`, top: `${(box.y / geo.height_mm) * 100}%`,
    width: `${(box.w / geo.width_mm) * 100}%`, height: `${(box.h / geo.height_mm) * 100}%`,
  };
}

/** CSS placement of a photo inside its box, so the crop rectangle fills the box. */
export function cropStyle(crop: { x: number; y: number; w: number; h: number }) {
  return {
    width: `${100 / crop.w}%`, height: `${100 / crop.h}%`,
    left: `${(-crop.x / crop.w) * 100}%`, top: `${(-crop.y / crop.h) * 100}%`,
  };
}

/** The part of a photo of `aspect` covering a box of `bx` x `by` with `focus` in view: books_layout.rs cover_crop. */
export function coverCrop(aspect: number, bx: number, by: number, focus: [number, number]) {
  const ba = bx / by;
  const [cw, ch] = aspect > ba ? [ba / aspect, 1] : [1, aspect / ba];
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return { x: clamp(clamp(focus[0], 0, 1) - cw / 2, 0, 1 - cw), y: clamp(clamp(focus[1], 0, 1) - ch / 2, 0, 1 - ch), w: cw, h: ch };
}

/** How a page is named to Rust's ops: page 1, the last page, or a side of a spread. */
export type PageRefJs = string | { spread: string; side: number };

export function pageRef(book: Book, n: number): PageRefJs | null {
  if (n === 1) return "first";
  if (n === 2 + 2 * book.spreads.length) return "last";
  const k = Math.floor((n - 2) / 2);
  const s = book.spreads[k];
  return s ? { spread: s.id, side: (n - 2) % 2 } : null;
}

export function spreadOfPage(book: Book, n: number) {
  if (n < 2 || n >= 2 + 2 * book.spreads.length) return null;
  return book.spreads[Math.floor((n - 2) / 2)] ?? null;
}

/** The page's plan (null for the cover or a photo across a spread). */
export function pagePlan(book: Book, n: number) {
  if (n === 1) return book.first;
  if (n === 2 + 2 * book.spreads.length) return book.last;
  const s = spreadOfPage(book, n);
  if (!s || s.across || !s.pages) return null;
  return s.pages[(n - 2) % 2];
}
