// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What a photo moved by hand does to a book, as books_layout.rs ops: placed on
// a frame (replacing its photo), swapped with another, dropped on a page
// (which fills a blank or text page, or grows a one-photo page to two), taken
// off, or dropped on a spread in the list. Pure, so the editor, the layout
// preview and verify/books-model.test.mjs share it. A page always holds as
// many photos as its layout needs: there are no empty frames.

import type { Book, BookLayout, BookOp, BookPage, BookSlot } from "../bindings";
import { pagePlan, pageRef, spreadOfPage, type BookView } from "./bookModel";
import { layoutNeed, MAX_FREE } from "./bookLayout";

/** A photo's place: the cover is page 0; a photo across a spread is its left page, slot 0. */
export type Frame = { page: number; slot: number };

/** Layouts a page can have, as the dock and keys 1–9, 0 name them; "free" is a page placed by hand, reached by moving a frame. */
export const PAGE_LAYOUTS: readonly BookLayout[] = ["full", "safe", "border", "two", "three", "four", "six", "collage", "text", "blank"];

export const need = (l: BookLayout) => layoutNeed(l);

/** The layout for a page of `n` photos when one comes or goes: the plain one of that many, else placed by hand. */
export function layoutForCount(n: number, now: BookLayout): BookLayout {
  if (now === "free") return n ? "free" : "blank";
  return (["blank", "border", "two", "three", "four", "free", "six"] as BookLayout[])[n] ?? "free";
}

type PageOp = Extract<BookOp, { op: "set_page" }>;
type Ref = PageOp["page"];

const CENTRE: [number, number] = [0.5, 0.5];
const focusOf = (s: BookSlot | null | undefined): [number, number] => (s?.focus as [number, number] | undefined) ?? CENTRE;

/** A frame named by its left page when it is a photo across a spread. */
export function normal(book: Book, f: Frame): Frame {
  const sp = spreadOfPage(book, f.page);
  return sp?.across && f.page % 2 === 1 ? { page: f.page - 1, slot: 0 } : f;
}

export const sameFrame = (book: Book, a: Frame, b: Frame) => {
  const x = normal(book, a), y = normal(book, b);
  return x.page === y.page && x.slot === y.slot;
};

/** The slot (photo and focus) at a frame. */
export function slotAt(book: Book, f: Frame): BookSlot | null {
  if (f.page === 0) return book.cover.photo ?? null;
  const sp = spreadOfPage(book, f.page);
  if (sp?.across) return sp.across;
  return pagePlan(book, f.page)?.photos?.[f.slot] ?? null;
}

export const photoAt = (book: Book, f: Frame) => slotAt(book, f)?.ref ?? null;

/** The ref an op names a page by; a side of an across spread is named as its spread's side. */
export function refOf(book: Book, page: number): Ref | null {
  const sp = spreadOfPage(book, page);
  if (sp) return { spread: sp.id, side: (page - 2) % 2 } as Ref;
  return pageRef(book, page) as Ref | null;
}

export function setPage(book: Book, page: number, layout: BookLayout, photos: number[], text: string | null = null): BookOp[] {
  const ref = refOf(book, page);
  return ref ? [{ op: "set_page", page: ref, layout, photos, text }] : [];
}

/** Keeps a photo's framing where it lands (the op that put it there starts it in the middle). */
function focusOps(book: Book, f: Frame, focus: [number, number]): BookOp[] {
  if (focus[0] === 0.5 && focus[1] === 0.5) return [];
  if (f.page === 0) return [];
  const ref = refOf(book, f.page);
  return ref ? [{ op: "set_focus", page: ref, slot: f.slot, focus }] : [];
}

/** Puts `photo` (with `focus`) in an occupied frame, whatever was there leaving it. */
function putOps(book: Book, f: Frame, photo: number, focus: [number, number]): BookOp[] {
  if (f.page === 0) return [{ op: "set_cover", photo, focus }];
  const sp = spreadOfPage(book, f.page);
  if (sp?.across) return [{ op: "set_across", spread: sp.id, photo }, ...focusOps(book, normal(book, f), focus)];
  const plan = pagePlan(book, f.page);
  if (!plan) return [];
  const photos = (plan.photos ?? []).map((s) => s.ref);
  photos[f.slot] = photo;
  return [...setPage(book, f.page, plan.layout, photos), ...focusOps(book, f, focus)];
}

/** A photo from the strip onto a frame: it replaces the frame's photo. */
export function placeOps(book: Book, photo: number, to: Frame): BookOp[] {
  return putOps(book, to, photo, CENTRE);
}

/** Takes a frame's photo off: a one-photo page goes blank, two keep the other, the cover goes without. */
export function removeOps(book: Book, f: Frame): BookOp[] {
  if (f.page === 0) return [{ op: "set_cover", photo: null, focus: null }];
  const sp = spreadOfPage(book, f.page);
  if (sp?.across) return [{ op: "set_across", spread: sp.id, photo: null }, { op: "set_page", page: { spread: sp.id, side: 1 } as Ref, layout: "blank", photos: [], text: null }];
  const plan = pagePlan(book, f.page);
  if (!plan?.photos?.length) return [];
  const rest = plan.photos.filter((_, i) => i !== f.slot);
  // the others keep their places on a page placed by hand
  if (plan.layout === "free" && rest.length) return [...setPage(book, f.page, "free", rest.map((s) => s.ref)), ...framesOps(book, f.page, rest)];
  return setPage(book, f.page, layoutForCount(rest.length, plan.layout), rest.map((s) => s.ref));
}

/** The frames a page placed by hand keeps for these slots (those placed; none when any is not). */
function framesOps(book: Book, page: number, slots: BookSlot[]): BookOp[] {
  const ref = refOf(book, page);
  if (!ref || !slots.every((s) => s.frame)) return [];
  return [{ op: "set_frames", page: ref, frames: slots.map((s) => s.frame as [number, number, number, number]) }];
}

/** A photo moved from one frame to another: swapped with the photo there. */
export function moveOps(book: Book, from: Frame, to: Frame): BookOp[] {
  if (sameFrame(book, from, to)) return [];
  const a = slotAt(book, from), b = slotAt(book, to);
  if (!a) return [];
  if (!b) return placeOps(book, a.ref, to);
  const pf = normal(book, from), pt = normal(book, to);
  // two frames of one page: one set_page with the two swapped
  if (pf.page === pt.page && pf.page > 0 && !spreadOfPage(book, pf.page)?.across) {
    const plan = pagePlan(book, pf.page)!;
    const photos = (plan.photos ?? []).map((s) => s.ref);
    [photos[pf.slot], photos[pt.slot]] = [photos[pt.slot], photos[pf.slot]];
    return [...setPage(book, pf.page, plan.layout, photos), ...focusOps(book, pt, focusOf(a)), ...focusOps(book, pf, focusOf(b))];
  }
  return [...putOps(book, to, a.ref, focusOf(a)), ...putOps(book, from, b.ref, focusOf(b))];
}

/** What a photo dropped on a page (not on one of its photos) does there. */
export type PageDrop =
  | { kind: "fill"; layout: BookLayout }   // a blank or text page becomes a photo page
  | { kind: "grow"; layout: BookLayout; at: number } // a one-photo page becomes two, the new one at `at`
  | { kind: "full" };                      // no room: drop on a photo to swap

export function pageDrop(book: Book, page: number, at = 1): PageDrop {
  if (page === 0) return { kind: "full" };
  const sp = spreadOfPage(book, page);
  if (sp?.across) return { kind: "full" };
  const plan = pagePlan(book, page);
  if (!plan) return { kind: "full" };
  if (plan.layout === "blank" || plan.layout === "text") return { kind: "fill", layout: "full" };
  const n = plan.photos?.length ?? 0;
  if (n >= 1 && n < MAX_FREE) return { kind: "grow", layout: layoutForCount(n + 1, plan.layout), at: at ? n : 0 };
  return { kind: "full" };
}

/** The page's plan after `photo` is dropped on it as `drop` says. */
export function droppedPlan(book: Book, page: number, photo: number, drop: PageDrop): BookPage | null {
  const plan = pagePlan(book, page);
  if (!plan || drop.kind === "full") return null;
  if (drop.kind === "fill") return { layout: drop.layout, photos: [{ ref: photo, focus: CENTRE }], text: plan.text ?? "" };
  const have = plan.photos ?? [];
  if (!have.length) return null;
  const photos = [...have];
  photos.splice(drop.at, 0, { ref: photo, focus: CENTRE });
  // on a page placed by hand the others stay put; the new one gets a place of its own when the page is drawn
  return { layout: drop.layout, photos: drop.layout === "free" ? photos : photos.map(({ frame: _f, ...s }) => s), text: plan.text ?? "" };
}

/** A photo dropped on a page: from the strip (`from` null) or moved from a frame, which it leaves. */
export function dropOnPageOps(book: Book, photo: number, from: Frame | null, page: number, drop: PageDrop): BookOp[] {
  const plan = droppedPlan(book, page, photo, drop);
  if (!plan) return [];
  if (from && (normal(book, from).page === page || (spreadOfPage(book, from.page)?.across && spreadOfPage(book, from.page) === spreadOfPage(book, page)))) return [];
  const ops = setPage(book, page, plan.layout, (plan.photos ?? []).map((s) => s.ref));
  const focus = from ? focusOf(slotAt(book, from)) : CENTRE;
  const slot = (plan.photos ?? []).findIndex((s) => s.ref === photo);
  return [...ops, ...focusOps(book, { page, slot: Math.max(0, slot) }, focus), ...(from ? removeOps(book, from) : [])];
}

/** Where a photo dropped on a spread in the list goes: a blank page first, then a page with room to grow. */
export function viewDrop(book: Book, v: BookView): { page: number; drop: PageDrop } | null {
  if (v.kind === "cover" || v.kind === "back") return null;
  const pages = [v.right, v.left].filter((n): n is number => typeof n === "number" && n > 0);
  for (const n of pages) if (pagePlan(book, n)?.layout === "blank") return { page: n, drop: { kind: "fill", layout: "full" } };
  for (const n of pages) {
    const d = pageDrop(book, n);
    if (d.kind === "grow") return { page: n, drop: d };
  }
  return null;
}

/** The photos a page would hold in `layout`: those it has, then the first unused of the book's photos. */
export function layoutPhotos(book: Book, page: number, layout: BookLayout, used: ReadonlySet<number>): number[] | null {
  const sp = spreadOfPage(book, page);
  const have = sp?.across ? [sp.across.ref] : (pagePlan(book, page)?.photos ?? []).map((s) => s.ref);
  return fillPhotos(book, have, need(layout), used);
}

/** Seconds apart that two photos must be to count as two moments, not two frames of one burst. */
const MOMENT_S = 30;

/**
 * `have` grown to `n` photos: the unused photos taken nearest after the page's own first, so the page keeps to its
 * part of the story, skipping frames of a burst already on it; a used photo only when no unused one is left.
 */
export function fillPhotos(book: Book, have: number[], n: number, used: ReadonlySet<number>): number[] | null {
  const pool = book.pool ?? [];
  const at = (q: number) => book.photos[q]?.insight?.captured ?? null;
  const start = Math.max(0, ...have.map((h) => pool.indexOf(h)));
  const order = [...pool.slice(start), ...pool.slice(0, start)];
  const out = [...have];
  // how far a photo is in time from the nearest already chosen; photos without a time are never a burst
  const apart = (q: number) => {
    const t = at(q);
    if (t === null) return Infinity;
    return Math.min(Infinity, ...out.map(at).filter((x): x is number => x !== null).map((x) => Math.abs(x - t)));
  };
  while (out.length < n) {
    const unused = order.filter((q) => !used.has(q) && !out.includes(q));
    const p = unused.find((q) => apart(q) >= MOMENT_S)
      ?? [...unused].sort((a, b) => apart(b) - apart(a))[0]
      ?? order.find((q) => !out.includes(q));
    if (p === undefined) return null;
    out.push(p);
  }
  return out.slice(0, n);
}

/** The ops for a layout chosen for a page (or "across" for its spread). Null when the book has too few photos. */
export function layoutOps(book: Book, page: number, layout: BookLayout | "across", used: ReadonlySet<number>): BookOp[] | null {
  const sp = spreadOfPage(book, page);
  if (layout === "across") {
    if (!sp) return [];
    if (sp.across) return [{ op: "set_across", spread: sp.id, photo: null }];
    const plans = sp.pages ?? [];
    const first = [...(plans[0]?.photos ?? []), ...(plans[1]?.photos ?? [])][0]?.ref;
    const p = first ?? (book.pool ?? []).find((q) => !used.has(q)) ?? (book.pool ?? [])[0];
    return p === undefined ? null : [{ op: "set_across", spread: sp.id, photo: p }];
  }
  const photos = layoutPhotos(book, page, layout, used);
  if (!photos) return null;
  const ops: BookOp[] = [];
  if (sp?.across) ops.push({ op: "set_across", spread: sp.id, photo: null });
  const ref = refOf(book, page);
  if (ref) ops.push({ op: "set_page", page: ref, layout, photos, text: null });
  return ops;
}

/** A page's plan after `layout` is chosen, for drawing it before it is saved. */
export function layoutPlan(book: Book, page: number, layout: BookLayout, used: ReadonlySet<number>): BookPage | null {
  const photos = layoutPhotos(book, page, layout, used);
  if (!photos) return null;
  const sp = spreadOfPage(book, page);
  const old = sp?.across ? [sp.across] : pagePlan(book, page)?.photos ?? [];
  return { layout, photos: photos.map((p) => old.find((s) => s.ref === p) ?? { ref: p, focus: CENTRE }), text: pagePlan(book, page)?.text ?? "" };
}

/** Where each photo is in the book, as a reader names it: "cover", "3" or "12–13" (first place first). */
export function usage(book: Book): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const add = (s: BookSlot | null | undefined, where: string) => {
    if (!s) return;
    const l = out.get(s.ref);
    if (l) { if (!l.includes(where)) l.push(where); } else out.set(s.ref, [where]);
  };
  add(book.cover.photo, "cover");
  (book.first.photos ?? []).forEach((s) => add(s, "1"));
  book.spreads.forEach((sp, k) => {
    const l = 2 + 2 * k;
    if (sp.across) add(sp.across, `${l}–${l + 1}`);
    else sp.pages?.forEach((p, i) => (p.photos ?? []).forEach((s) => add(s, String(l + i))));
  });
  (book.last.photos ?? []).forEach((s) => add(s, String(2 + 2 * book.spreads.length)));
  return out;
}

/** The first page a photo is on, for turning to it. */
export function pageOfPhoto(book: Book, photo: number): number | null {
  const where = usage(book).get(photo)?.[0];
  if (!where) return null;
  return where === "cover" ? 0 : parseInt(where, 10);
}
