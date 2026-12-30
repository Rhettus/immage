// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Proof pictures: a book's pages as books_render.rs draws them for the
// printer, fetched as JPEG and kept as image URLs while Immage runs. Two
// screen-sized pages are drawn at a time, and one at print size beside them,
// so a slow print-size page never holds up the pages on screen. A page keeps
// showing its last picture until the new one comes, so an edit never blanks
// the proof; Rust keeps drawn pages by what they show, so asking again after
// an edit costs nothing for pages it left alone.

import { useEffect, useState } from "react";
import type { BooksApi } from "./booksApi";

const MAX_PARALLEL = { screen: 2, print: 1 };
const MAX_KEPT = 120;
/** Pages are drawn at multiples of this many pixels per millimetre, so a small resize reuses them. */
export const PX_PER_MM_STEP = 0.5;
/** 300 pixels per inch, what a printer is sent. */
export const PRINT_PX_PER_MM = 300 / 25.4;

export type ProofSource = { id: string; revision: number; seq: number; pxPerMm: number; bleed: boolean };

const kept = new Map<string, string | null>();
const last = new Map<string, string>();
const waiting = new Map<string, Promise<string | null>>();
type Lane = keyof typeof MAX_PARALLEL;
const queue: Record<Lane, (() => void)[]> = { screen: [], print: [] };
const running: Record<Lane, number> = { screen: 0, print: 0 };

function pump(lane: Lane) {
  while (running[lane] < MAX_PARALLEL[lane] && queue[lane].length) { running[lane]++; queue[lane].shift()!(); }
}

/** The step a page `px` CSS pixels wide on screen is drawn at. */
export function screenPxPerMm(px: number, widthMm: number): number {
  const want = (px * (window.devicePixelRatio || 1)) / widthMm;
  return Math.min(PRINT_PX_PER_MM, Math.max(PX_PER_MM_STEP, Math.ceil(want / PX_PER_MM_STEP) * PX_PER_MM_STEP));
}

const pageKey = (s: ProofSource, page: number) => `${s.id}|${page}|${s.pxPerMm}|${s.bleed}`;
const keyOf = (s: ProofSource, page: number) => `${pageKey(s, page)}|${s.revision}|${s.seq}`;

export function loadProof(api: BooksApi, s: ProofSource, page: number): Promise<string | null> {
  const key = keyOf(s, page);
  if (kept.has(key)) return Promise.resolve(kept.get(key)!);
  let w = waiting.get(key);
  const lane: Lane = s.pxPerMm >= PRINT_PX_PER_MM ? "print" : "screen";
  if (!w) {
    w = new Promise<string | null>((resolve) => {
      queue[lane].push(() => {
        void api.pagePicture(s.id, page, s.pxPerMm, s.bleed)
          .then((buf) => (buf.byteLength ? URL.createObjectURL(new Blob([buf], { type: "image/jpeg" })) : null))
          .catch(() => null)
          .then((url) => {
            if (kept.size >= MAX_KEPT) {
              const oldest = kept.keys().next().value as string;
              const u = kept.get(oldest);
              // a picture still shown as a page's last one stays
              if (u && ![...last.values()].includes(u)) URL.revokeObjectURL(u);
              kept.delete(oldest);
            }
            kept.set(key, url);
            if (url) last.set(pageKey(s, page), url);
            waiting.delete(key);
            running[lane]--;
            resolve(url);
            pump(lane);
          });
      });
      pump(lane);
    });
    waiting.set(key, w);
  }
  return w;
}

/** The page's proof picture: the newest drawn, else its last one while the new one is drawn; undefined before any. */
export function useProof(api: BooksApi, s: ProofSource | null, page: number | null): { url: string | null | undefined; drawing: boolean } {
  const key = s && page !== null ? keyOf(s, page) : null;
  const [, bump] = useState(0);
  useEffect(() => {
    if (!s || page === null || kept.has(keyOf(s, page))) return;
    let live = true;
    void loadProof(api, s, page).then(() => { if (live) bump((n) => n + 1); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);
  if (!s || page === null) return { url: undefined, drawing: false };
  if (kept.has(keyOf(s, page))) return { url: kept.get(keyOf(s, page)), drawing: false };
  return { url: last.get(pageKey(s, page)), drawing: true };
}
