// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Pictures of a book's photos for the editor, by path: the disk cache first
// (the grid's 240 px thumbnail, of the photo as edited), else the engine draws
// it, as for the grid. Four at a time; kept per path and size step, the least
// recently used going first but never one on screen. A photo whose drive is
// away gets null.

import { useEffect, useState } from "react";
import { commands } from "../commands";
import { fetchThumb } from "../library";
import type { BooksApi } from "./booksApi";

const SMALL = 240;
const MAX_PARALLEL = 4;
const MAX_KEPT = 400;
const kept = new Map<string, string | null>();
const waiting = new Map<string, Promise<string | null>>();
const queue: (() => void)[] = [];
let running = 0;
const listeners = new Map<string, Set<() => void>>();
// how many mounted pictures show each one: those are never revoked
const inUse = new Map<string, number>();
// sizes are drawn in steps, so a frame resized by a pixel reuses the picture it has
const STEPS = [SMALL, 480, 960, 1440, 2048, 3072];
const stepOf = (px: number) => STEPS.find((s) => s >= px) ?? STEPS[STEPS.length - 1];

function hold(key: string): () => void {
  inUse.set(key, (inUse.get(key) ?? 0) + 1);
  return () => {
    const n = (inUse.get(key) ?? 1) - 1;
    if (n > 0) inUse.set(key, n); else inUse.delete(key);
  };
}

function evict() {
  for (const key of kept.keys()) {
    if (kept.size < MAX_KEPT) break;
    if (inUse.has(key)) continue;
    const u = kept.get(key);
    if (u) URL.revokeObjectURL(u);
    kept.delete(key);
  }
}

function pump() {
  while (running < MAX_PARALLEL && queue.length) { running++; queue.shift()!(); }
}

async function toUrl(picture: ImageBitmap): Promise<string | null> {
  const canvas = document.createElement("canvas");
  canvas.width = picture.width; canvas.height = picture.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) { picture.close(); return null; }
  ctx.drawImage(picture, 0, 0);
  picture.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  return blob && URL.createObjectURL(blob);
}

async function draw(api: BooksApi, path: string, version: number, size: number): Promise<string | null> {
  if (api.thumb) return api.thumb(path, version, size);
  if (size <= SMALL) {
    const buf = await commands.thumbCached(path, version, SMALL, false, false, false).catch(() => new ArrayBuffer(0));
    if (buf.byteLength) return URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
  }
  const id = await api.photoId(path, version).catch(() => null);
  if (id === null) return null;
  const picture = await fetchThumb(id, size, { path, version }).catch(() => null);
  return picture ? toUrl(picture) : null;
}

const keyOf = (path: string, version: number, size: number) => `${size}|${version}|${path}`;

export function loadBookThumb(api: BooksApi, path: string, version: number, size: number): Promise<string | null> {
  const key = keyOf(path, version, size);
  if (kept.has(key)) {
    const u = kept.get(key)!;
    kept.delete(key);
    kept.set(key, u);
    return Promise.resolve(u);
  }
  let w = waiting.get(key);
  if (!w) {
    w = new Promise<string | null>((resolve) => {
      queue.push(() => {
        void draw(api, path, version, size).catch(() => null).then((url) => {
          evict();
          kept.set(key, url);
          waiting.delete(key);
          running--;
          resolve(url);
          listeners.get(key)?.forEach((f) => f());
          pump();
        });
      });
      pump();
    });
    waiting.set(key, w);
  }
  return w;
}

/** The picture of a photo at `size` px, the small one standing in until it comes. undefined while loading. */
export function useBookThumb(api: BooksApi, path: string | undefined, version: number, size: number): string | null | undefined {
  const big = stepOf(size);
  const [url, setUrl] = useState<string | null | undefined>(() =>
    path ? (kept.get(keyOf(path, version, big)) ?? kept.get(keyOf(path, version, SMALL))) : null);
  useEffect(() => {
    if (!path) { setUrl(null); return; }
    let live = true;
    const releases = [hold(keyOf(path, version, SMALL)), ...(big > SMALL ? [hold(keyOf(path, version, big))] : [])];
    const small = kept.get(keyOf(path, version, SMALL));
    const have = kept.get(keyOf(path, version, big));
    setUrl(have ?? small);
    void loadBookThumb(api, path, version, SMALL).then((u) => {
      if (!live) return;
      if (big === SMALL) setUrl(u);
      else if (!kept.get(keyOf(path, version, big))) setUrl((cur) => cur ?? u);
    });
    if (big > SMALL) void loadBookThumb(api, path, version, big).then((u) => { if (live && u) setUrl(u); });
    return () => { live = false; releases.forEach((r) => r()); };
  }, [api, path, version, big]);
  return url;
}

/** Drops kept pictures of `path` (its edit changed), so the next look draws it again. */
export function forgetBookThumbs(path: string) {
  for (const key of [...kept.keys()]) if (key.endsWith(`|${path}`)) {
    const u = kept.get(key);
    if (u) URL.revokeObjectURL(u);
    kept.delete(key);
  }
}
