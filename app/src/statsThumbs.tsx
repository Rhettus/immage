// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Thumbnails for Statistics' photo cards: a few at a time, kept per path while the view is open. One that was
// never made is drawn when its card asks, so a card that scrolled away before its turn is not asked for.
import { useEffect, useState } from "react";
import { useStatsApi, type StatsApi } from "./statsApi";
import type { PhotoRef } from "./statsTypes";

const MAX_PARALLEL = 4;
const MAX_KEPT = 160;
const kept = new Map<string, string>(); // only what was found: the grid may make the others meanwhile
interface Waiting { got: Promise<string | null>; cards: number }
const waiting = new Map<string, Waiting>();
const queue: (() => void)[] = [];
let running = 0;

function pump() {
  while (running < MAX_PARALLEL && queue.length) { running++; queue.shift()!(); }
}

function touch(key: string): string | undefined {
  const url = kept.get(key);
  if (url !== undefined) { kept.delete(key); kept.set(key, url); }
  return url;
}

/** `done` gets the picture's address, or null; returns what the card calls when it no longer shows the photo. */
export function loadThumb(api: StatsApi, photo: PhotoRef, done: (url: string | null) => void, size = 480): () => void {
  const key = `${photo.path}|${size}`;
  const hit = touch(key);
  if (hit !== undefined) { done(hit); return () => {}; }
  let w = waiting.get(key);
  if (!w) {
    const entry: Waiting = { cards: 0, got: Promise.resolve(null) };
    entry.got = new Promise<string | null>((resolve) => {
      queue.push(() => {
        // no card shows it any more: the next one in line has the turn
        const asked = entry.cards ? api.thumb(photo, size).catch(() => null) : Promise.resolve(null);
        void asked.then((url) => {
          if (url && kept.size >= MAX_KEPT) {
            const oldest = kept.keys().next().value as string;
            const url0 = kept.get(oldest);
            if (url0?.startsWith("blob:")) URL.revokeObjectURL(url0);
            kept.delete(oldest);
          }
          if (url) kept.set(key, url);
          waiting.delete(key);
          running--;
          resolve(url);
          pump();
        });
      });
    });
    waiting.set(key, entry);
    w = entry;
  }
  const mine = w;
  mine.cards++;
  pump();
  let here = true;
  void mine.got.then((url) => { if (here) done(url); });
  return () => { if (here) { here = false; mine.cards--; } };
}

/** The thumbnail's address once it has loaded; the box it fills is sized by the caller, so nothing moves. */
export function useThumb(photo: PhotoRef | null | undefined, size = 480): string | null {
  const api = useStatsApi();
  const key = photo ? `${photo.path}|${size}` : "";
  const [url, setUrl] = useState<string | null>(() => (key && kept.has(key) ? kept.get(key)! : null));
  useEffect(() => {
    if (!photo) { setUrl(null); return; }
    if (!kept.has(key)) setUrl(null);
    return loadThumb(api, photo, setUrl, size);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);
  return url;
}
