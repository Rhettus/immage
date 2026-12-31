// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Where a page's photos and words would go, the same as books_layout.rs
// page_items, effective and geometry: the editor draws a layout from here while
// the pointer rests on it (the layout dock, a photo held over a page), before
// anything is saved. Rust stays the one that decides once the change is made;
// verify/books-model.test.mjs holds this to the boxes Rust wrote into the
// harness fixtures.

import type { Book, BookGeometry, BookItem, BookPage, BookPageGeom, BookRect, BookSlot } from "../bindings";
import { aspectOf } from "./bookModel";
import { insets } from "./bookGuides";

/** books_layout.rs KEEP_MIN: a full page keeps at least this share of its photo, or it gets a border. */
export const KEEP_MIN = 0.6;

const WHOLE: BookRect = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function fit(area: BookRect, aspect: number, valign: number): BookRect {
  let w = area.w, h = area.w / aspect;
  if (h > area.h) { h = area.h; w = h * aspect; }
  return { x: area.x + (area.w - w) / 2, y: area.y + (area.h - h) * valign, w, h };
}

export function coverCropRect(aspect: number, bx: number, by: number, focus: [number, number]): { crop: BookRect; keep: number } {
  const ba = bx / by;
  const [cw, ch] = aspect > ba ? [ba / aspect, 1] : [1, aspect / ba];
  const x = clamp(clamp(focus[0], 0, 1) - cw / 2, 0, 1 - cw);
  const y = clamp(clamp(focus[1], 0, 1) - ch / 2, 0, 1 - ch);
  return { crop: { x, y, w: cw, h: ch }, keep: cw * ch };
}

export const keepShare = (aspect: number, ba: number) => Math.min(aspect / ba, ba / aspect);

const margin = (w: number, h: number) => Math.min(w, h) * 0.12;
/** books_layout.rs photo_margin, OPTICAL, KEEP_SUBJECT and SUBJECT_ROOM */
const photoMargin = (w: number, h: number) => Math.min(w, h) * 0.07;
const OPTICAL = 0.42;
export const KEEP_SUBJECT = 0.45;
/** books_layout.rs GUIDE_ROOM: how far inside a guide a framed photo stays, in mm */
const GUIDE_ROOM = 2;
type Insets = [number, number, number, number];

/** books_layout.rs photo_area: the white round a bordered photo, clear of the guides */
function photoAreaOf(w: number, h: number, ins: Insets): BookRect {
  const pm = photoMargin(w, h);
  const [l, t, r, b] = ins.map((i) => Math.max(pm, i + GUIDE_ROOM));
  return { x: l, y: t, w: w - l - r, h: h - t - b };
}

function subjectFor(book: Book, ref: number): [number, number, number, number] | null {
  const p = book.photos[ref];
  const ins = p?.insight;
  if (!p || !ins?.subject || !(ins.aspect ?? 0)) return null;
  return Math.abs(ins.aspect! / aspectOf(p) - 1) < 0.03 ? (ins.subject as [number, number, number, number]) : null;
}

/** books_layout.rs subject_crop: the crop filling the trim plus bleed with the subject inside the page's insets, sliding from `focus` only as far as that needs. */
export function subjectCrop(aspect: number, subject: [number, number, number, number], focus: [number, number], w: number, h: number, b: number, ins: Insets): BookRect | null {
  const bw = w + 2 * b, bh = h + 2 * b;
  const { crop: c } = coverCropRect(aspect, bw, bh, focus);
  const axis = (start: number, len: number, s0: number, sl: number, lo: number, hi: number, box: number) => {
    const min = Math.max(0, s0 + sl - (len * (hi + b)) / box);
    const max = Math.min(1 - len, s0 - (len * (lo + b)) / box);
    return min <= max + 1e-4 ? clamp(start, min, Math.max(min, max)) : null;
  };
  const x = axis(c.x, c.w, subject[0], subject[2], ins[0], w - ins[2], bw);
  const y = axis(c.y, c.h, subject[1], subject[3], ins[1], h - ins[3], bh);
  return x === null || y === null ? null : { ...c, x, y };
}

/** books_layout.rs full_fits: with a subject found, it stays inside the page's insets and the page keeps KEEP_SUBJECT; with none, KEEP_MIN. */
export function fullFits(book: Book, s: BookSlot, w: number, h: number, b: number, ins: Insets): boolean {
  const p = book.photos[s.ref];
  const aspect = p ? aspectOf(p) : 1.5;
  const k = keepShare(aspect, (w + 2 * b) / (h + 2 * b));
  const subject = subjectFor(book, s.ref);
  if (!subject) return k >= KEEP_MIN;
  return k >= KEEP_SUBJECT && subjectCrop(aspect, subject, (s.focus ?? [0.5, 0.5]) as [number, number], w, h, b, ins) !== null;
}

function aspectOfPhoto(book: Book, i: number) {
  const p = book.photos[i];
  return p ? aspectOf(p) : 1.5;
}

function photoItem(book: Book, slot: number, s: BookSlot, rect: BookRect, cover: boolean, across: boolean): BookItem {
  const { crop, keep } = cover ? coverCropRect(aspectOfPhoto(book, s.ref), rect.w, rect.h, (s.focus ?? [0.5, 0.5]) as [number, number]) : { crop: WHOLE, keep: 1 };
  return { kind: "photo", slot, photo: s.ref, box: rect, crop, keep, across, border: 0 };
}

/** books_layout.rs print_edge: the white edge of a photo lying over another */
export const printEdge = (w: number, h: number) => Math.min(w, h) * 0.012;

/** books_layout.rs framed: a photo filling its frame round its focus, or whole inside it */
function framed(book: Book, slot: number, s: BookSlot, rect: BookRect, fill: boolean, valign: number, border: number): BookItem {
  const f = s.fit === "fill" ? true : s.fit === "whole" ? false : fill;
  const r = f ? rect : fit(rect, aspectOfPhoto(book, s.ref), valign);
  return { ...photoItem(book, slot, s, r, f, false), border } as BookItem;
}

/** books_layout.rs grid: cells row by row */
function grid(area: BookRect, cols: number, rows: number, gap: number): BookRect[] {
  const cw = (area.w - gap * (cols - 1)) / cols, ch = (area.h - gap * (rows - 1)) / rows;
  return Array.from({ length: rows * cols }, (_, i) => ({ x: area.x + (i % cols) * (cw + gap), y: area.y + Math.floor(i / cols) * (ch + gap), w: cw, h: ch }));
}

const COLLAGE: [number, number, number, number][] = [[0, 0.04, 0.56, 0.62], [0.4, 0.3, 0.58, 0.66], [0.08, 0.58, 0.4, 0.4]];

function cells(area: BookRect, wide: [number, number, number, number][]): BookRect[] {
  return wide.map(([x, y, w, h]) => {
    const [a, b, c, d] = area.w >= area.h ? [x, y, w, h] : [y, x, h, w];
    return { x: area.x + a * area.w, y: area.y + b * area.h, w: c * area.w, h: d * area.h };
  });
}

export const overlaps = (a: BookRect, b: BookRect) =>
  a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;

/** books.rs MAX_FREE */
export const MAX_FREE = 12;

function freeFrames(photos: BookSlot[], area: BookRect, gap: number): BookRect[] {
  const n = Math.max(1, photos.length);
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  const auto = grid(area, cols, rows, gap);
  return photos.map((s, i) => (s.frame ? { x: s.frame[0], y: s.frame[1], w: s.frame[2], h: s.frame[3] } : auto[i]));
}

/** books.rs Layout::need */
export const layoutNeed = (l: BookPage["layout"]) =>
  l === "full" || l === "safe" || l === "border" ? 1 : l === "two" ? 2 : l === "three" || l === "collage" ? 3 : l === "four" ? 4 : l === "six" ? 6 : 0;

/** The layout drawn: full falls back to a border when its photo would lose too much. */
export function effective(book: Book, page: BookPage, number: number, w: number, h: number, b: number): BookPage["layout"] {
  const s = page.photos?.[0];
  if (page.layout === "full" && s && !fullFits(book, s, w, h, b, insets(book.binding, number))) return "border";
  return page.layout;
}

export function pageItems(book: Book, page: BookPage, number: number, w: number, h: number, b: number, layout: BookPage["layout"]): BookItem[] {
  const m = margin(w, h);
  const area: BookRect = { x: m, y: m, w: w - 2 * m, h: h - 2 * m };
  const pm = photoMargin(w, h);
  const ins = insets(book.binding, number);
  const photoArea = photoAreaOf(w, h, ins);
  const photos = page.photos ?? [];
  const text = page.text ?? "";
  const style = book.text_style ?? "classic";
  const items: BookItem[] = [];
  if (layout === "full") {
    const s = photos[0];
    if (s) {
      const item = photoItem(book, 0, s, { x: -b, y: -b, w: w + 2 * b, h: h + 2 * b }, true, false);
      const subject = subjectFor(book, s.ref);
      const crop = subject && subjectCrop(aspectOfPhoto(book, s.ref), subject, (s.focus ?? [0.5, 0.5]) as [number, number], w, h, b, ins);
      items.push(crop && item.kind === "photo" ? { ...item, crop, keep: crop.w * crop.h } : item);
    }
  } else if (layout === "safe") {
    if (photos[0]) items.push(framed(book, 0, photos[0], { x: ins[0], y: ins[1], w: w - ins[0] - ins[2], h: h - ins[1] - ins[3] }, true, 0.5, 0));
  } else if (layout === "border") {
    if (photos[0]) {
      const captioned = text.trim() !== "";
      const band = captioned ? h * 0.075 : 0;
      const photo = fit({ ...photoArea, h: photoArea.h - band }, aspectOfPhoto(book, photos[0].ref), 0.5);
      photo.y = photoArea.y + (photoArea.h - photo.h - band) * OPTICAL;
      items.push(photoItem(book, 0, photos[0], photo, false, false));
      if (captioned) items.push({ kind: "text", box: { x: photo.x, y: photo.y + photo.h + h * 0.015, w: photo.w, h: h * 0.06 }, text, style, role: "caption" });
    }
  } else if (layout === "two") {
    const gap = pm * 0.6;
    const halves: BookRect[] = h >= w
      ? [{ ...photoArea, h: (photoArea.h - gap) / 2 }, { ...photoArea, y: photoArea.y + (photoArea.h - gap) / 2 + gap, h: (photoArea.h - gap) / 2 }]
      : [{ ...photoArea, w: (photoArea.w - gap) / 2 }, { ...photoArea, x: photoArea.x + (photoArea.w - gap) / 2 + gap, w: (photoArea.w - gap) / 2 }];
    photos.slice(0, 2).forEach((s, i) => {
      const valign = h >= w ? (i === 0 ? 1 : 0) : 0.5;
      items.push(framed(book, i, s, halves[i], false, valign, 0));
    });
  } else if (layout === "three" || layout === "four" || layout === "six" || layout === "collage" || layout === "free") {
    const gap = pm * 0.6, a = photoArea;
    let frames: BookRect[];
    if (layout === "three") {
      if (a.w >= a.h) {
        const bw = (a.w - gap) * 0.62;
        frames = [{ ...a, w: bw }, ...grid({ ...a, x: a.x + bw + gap, w: a.w - bw - gap }, 1, 2, gap)];
      } else {
        const bh = (a.h - gap) * 0.62;
        frames = [{ ...a, h: bh }, ...grid({ ...a, y: a.y + bh + gap, h: a.h - bh - gap }, 2, 1, gap)];
      }
    } else if (layout === "four") frames = grid(a, 2, 2, gap);
    else if (layout === "six") frames = a.w >= a.h ? grid(a, 3, 2, gap) : grid(a, 2, 3, gap);
    else if (layout === "collage") frames = cells(a, COLLAGE);
    else frames = freeFrames(photos, a, gap);
    const n = layout === "free" ? Math.min(photos.length, MAX_FREE) : layoutNeed(layout);
    const edge = printEdge(w, h);
    photos.slice(0, n).forEach((s, i) => {
      const rect = frames[i];
      if (!rect) return;
      const over = layout === "collage" || frames.slice(0, n).some((f, j) => j !== i && overlaps(f, rect));
      items.push(framed(book, i, s, rect, true, 0.5, over ? edge : 0));
    });
    // books_layout.rs: a page placed by hand keeps its caption under its first photo, or above it without room below
    const first = items.find((it) => it.kind === "photo");
    if (layout === "free" && first && text.trim() !== "") {
      const p = first.box, gap = h * 0.015, ch = h * 0.06;
      const below = p.y + p.h + gap;
      const y = below + ch <= h - ins[3] + 0.01 ? below : Math.max(ins[1], p.y - gap - ch);
      items.push({ kind: "text", box: { x: p.x, y, w: p.w, h: ch }, text, style, role: "caption" });
    }
  } else if (layout === "text") {
    if (text.trim() !== "") items.push({ kind: "text", box: { x: area.x, y: h * 0.34, w: area.w, h: h * 0.32 }, text, style, role: "caption" });
  }
  return items;
}

/** A page as books_layout.rs would draw it after a change, sized as `geo`. */
export function pageGeomFor(book: Book, geo: BookGeometry, number: number, page: BookPage): BookPageGeom {
  const { width_mm: w, height_mm: h, bleed_mm: b } = geo;
  const eff = effective(book, page, number, w, h, b);
  return { number, layout: eff, chosen: page.layout, items: pageItems(book, page, number, w, h, b, eff) };
}

/** The two pages of a spread with `slot` across both. */
export function acrossGeoms(book: Book, geo: BookGeometry, left: number, slot: BookSlot): [BookPageGeom, BookPageGeom] {
  const { width_mm: w, height_mm: h, bleed_mm: b } = geo;
  const item = photoItem(book, 0, slot, { x: -b, y: -b, w: 2 * w + 2 * b, h: h + 2 * b }, true, true);
  const shifted = item.kind === "photo" ? { ...item, box: { ...item.box, x: item.box.x - w } } : item;
  return [{ number: left, layout: null, chosen: null, items: [item] }, { number: left + 1, layout: null, chosen: null, items: [shifted] }];
}

/** The whole book's geometry at a size: what books_layout.rs geometry returns. */
export function geometryOf(book: Book, size: { width_mm: number; height_mm: number; bleed_mm: number }): BookGeometry {
  const { width_mm: w, height_mm: h, bleed_mm: b } = size;
  const geo: BookGeometry = { width_mm: w, height_mm: h, bleed_mm: b, pages: [], adapted: [] };
  const cover: BookItem[] = [];
  if (book.cover.photo) cover.push(photoItem(book, 0, book.cover.photo, { x: -b, y: -b, w: w + 2 * b, h: h + 2 * b }, true, false));
  const style = book.text_style ?? "classic";
  if (book.title.trim()) {
    const m = margin(w, h);
    cover.push({ kind: "text", box: { x: m, y: h * 0.7, w: w - 2 * m, h: h * 0.14 }, text: book.title, style, role: "title" });
    if ((book.subtitle ?? "").trim()) cover.push({ kind: "text", box: { x: m, y: h * 0.84, w: w - 2 * m, h: h * 0.06 }, text: book.subtitle ?? "", style, role: "subtitle" });
  }
  geo.pages.push({ number: 0, layout: null, chosen: null, items: cover });
  const push = (number: number, page: BookPage) => {
    const g = pageGeomFor(book, geo, number, page);
    if (g.layout !== page.layout) geo.adapted.push(number);
    geo.pages.push(g);
  };
  push(1, book.first);
  book.spreads.forEach((sp, k) => {
    const left = 2 + 2 * k;
    if (sp.across) geo.pages.push(...acrossGeoms(book, geo, left, sp.across));
    else {
      const two = sp.pages ?? [{ layout: "blank" as const, photos: [], text: "" }, { layout: "blank" as const, photos: [], text: "" }];
      push(left, two[0]);
      push(left + 1, two[1]);
    }
  });
  push(2 + 2 * book.spreads.length, book.last);
  return geo;
}
