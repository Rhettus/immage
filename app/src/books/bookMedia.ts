// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The book's own copies of its photos (books_media.rs) for the editor: read
// from the book's folder, decoded ahead of the page that shows them, and kept
// while Immage runs, so a page turn never waits for a picture. A photo the
// book has no copy of yet comes from the thumbnail loader (bookThumbs.ts)
// until its copy lands.

import { createContext, useContext, useEffect, useState } from "react";
import type { BookMedia } from "../bindings";
import type { BooksApi } from "./booksApi";

const MAX_PARALLEL = 4;
const MAX_KEPT = 300;
/** The long edge of the small copies drawn in the spread list, the dock, the strip and the inspector. Those drew the
 * 2048 px screen copy scaled down, and WebKitGTK resampled every one of them on each repaint: a hover or a panel
 * sliding stalled the page for up to a second, and the pages vanished until it was done. */
export const SMALL_PX = 480;

type Entry = { url: string | null; decoded: Promise<void> };
const kept = new Map<string, Entry>();
const waiting = new Map<string, Promise<Entry>>();
const queue: (() => void)[] = [];
let running = 0;

function pump() {
  while (running < MAX_PARALLEL && queue.length) { running++; queue.shift()!(); }
}

const keyOf = (book: string, m: BookMedia) => `${book}|${m.key}|${m.stamp}`;

/** The copy's picture, read and decoded; urgent ones go to the front of the line. */
export function loadCopy(api: BooksApi, book: string, m: BookMedia, urgent = false): Promise<Entry> {
  const key = keyOf(book, m);
  const have = kept.get(key);
  if (have) return Promise.resolve(have);
  let w = waiting.get(key);
  if (!w) {
    w = new Promise<Entry>((resolve) => {
      const job = () => {
        void (api.photo ? api.photo(book, m.key, false) : Promise.reject(new Error("no copies")))
          .then((buf) => URL.createObjectURL(new Blob([buf], { type: "image/jpeg" })))
          .catch(() => null)
          .then((url) => {
            // decoding now, not when the page first paints, is what keeps a turn smooth
            const decoded = url ? (() => { const img = new Image(); img.src = url; return img.decode().catch(() => {}); })() : Promise.resolve();
            const e: Entry = { url, decoded };
            if (kept.size >= MAX_KEPT) {
              const oldest = kept.keys().next().value as string;
              const u = kept.get(oldest)?.url;
              if (u) URL.revokeObjectURL(u);
              kept.delete(oldest);
              const sm = smallDone.get(oldest);
              if (sm && sm !== u) URL.revokeObjectURL(sm);
              smallDone.delete(oldest);
              small.delete(oldest);
            }
            kept.set(key, e);
            waiting.delete(key);
            running--;
            resolve(e);
            pump();
          });
      };
      if (urgent) queue.unshift(job); else queue.push(job);
      pump();
    });
    waiting.set(key, w);
  }
  return w;
}

const small = new Map<string, Promise<string | null>>();
const smallDone = new Map<string, string | null>();

/** A copy drawn once at SMALL_PX on its long edge, decoded; the full copy when that fails. */
function smallOf(key: string, e: Entry): Promise<string | null> {
  if (!e.url) return Promise.resolve(null);
  let p = small.get(key);
  if (!p) {
    const full = e.url;
    p = e.decoded.then(async () => {
      const img = new Image();
      img.src = full;
      await img.decode();
      const k = Math.min(1, SMALL_PX / Math.max(img.naturalWidth, img.naturalHeight, 1));
      if (k >= 1) return full;
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = c.getContext("2d");
      if (!g) return full;
      g.imageSmoothingQuality = "high";
      g.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.88));
      if (!blob) return full;
      const url = URL.createObjectURL(blob);
      const shown = new Image();
      shown.src = url;
      await shown.decode().catch(() => {});
      return url;
    }).catch(() => full).then((u) => { smallDone.set(key, u); return u; });
    small.set(key, p);
  }
  return p;
}

/** The copy's URL now, if it has been read. */
export function peekCopy(book: string, m: BookMedia | undefined): string | null | undefined {
  return m?.key ? kept.get(keyOf(book, m))?.url : undefined;
}

/** Resolves once the copies of these photos are decoded, or after `maxMs`. */
export function copiesReady(api: BooksApi, book: string, media: BookMedia[], photos: Iterable<number>, maxMs: number): Promise<void> {
  const all = [...photos].map((p) => media[p]).filter((m): m is BookMedia => !!m?.key)
    .map((m) => loadCopy(api, book, m, true).then((e) => e.decoded));
  return Promise.race([Promise.all(all).then(() => {}), new Promise<void>((r) => setTimeout(r, maxMs))]);
}

/** Reads every copy of the book, nearest photos first. */
export function preloadCopies(api: BooksApi, book: string, media: BookMedia[], order: number[]) {
  const seen = new Set<number>();
  for (const p of [...order, ...media.keys()]) {
    if (seen.has(p)) continue;
    seen.add(p);
    const m = media[p];
    if (m?.key) void loadCopy(api, book, m);
  }
}

export type MediaSource = { api: BooksApi; book: string; media: BookMedia[] };
export const BookMediaContext = createContext<MediaSource | null>(null);

/** The book's copy of photo `photo` as a URL: undefined while it is read, null when there is none. `small` gives the
 * SMALL_PX copy, for a picture drawn small. */
export function useBookCopy(photo: number, small = false): string | null | undefined {
  const src = useContext(BookMediaContext);
  const m = src?.media[photo];
  const peek = (): string | null | undefined => {
    if (!src || !m?.key) return null;
    const key = keyOf(src.book, m);
    return small ? (smallDone.has(key) ? smallDone.get(key) : undefined) : peekCopy(src.book, m);
  };
  const [url, setUrl] = useState<string | null | undefined>(peek);
  useEffect(() => {
    if (!src || !m?.key) { setUrl(null); return; }
    const now = peek();
    if (now !== undefined) { setUrl(now); return; }
    let live = true;
    const key = keyOf(src.book, m);
    void loadCopy(src.api, src.book, m, true)
      .then((e) => (small ? smallOf(key, e) : e.url))
      .then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, m?.key, m?.stamp, small]);
  return url;
}
