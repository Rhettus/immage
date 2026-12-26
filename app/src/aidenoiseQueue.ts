// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// AI Denoise as an edit: the network runs once per photo, in the background,
// and its result (the photo's plane, in the engine's cache folder) is what
// darktable's aidenoise module mixes in at every render (engine ai.c). this
// is the page's queue of photos waiting for one: the open photo first, one
// at a time on the engine's denoise thread, with its state for the panel's
// status line

import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { commands } from "./commands";
import { runInBackground } from "./background";
import { t } from "./i18n";
import { settings } from "./settings";

const GB = 1024 * 1024 * 1024;
const LIMIT_KEY = "immage.aidenoiseCacheLimit";
// a 40 MP photo's plane is about 80 MB: 20 GB keeps some 250 photos
export const DENOISE_SIZES = [5, 10, 20, 50, 100].map((n) => n * GB);

export function loadDenoiseLimit(): number {
  const v = Number(settings.get(LIMIT_KEY));
  return Number.isFinite(v) && v > 0 ? v : 20 * GB;
}

export function storeDenoiseLimit(bytes: number) {
  settings.set(LIMIT_KEY, String(bytes));
}

export type PlaneState =
  | { kind: "unknown" }
  | { kind: "ready" }
  | { kind: "unsupported" }
  | { kind: "waiting" }
  | { kind: "preparing"; done: number }
  | { kind: "failed"; error: string };

const UNKNOWN: PlaneState = { kind: "unknown" };
let states = new Map<number, PlaneState>();
const listeners = new Set<() => void>();
let queue: number[] = [];
let running: number | null = null;
// the photos' files, and whether each is a raw, for the models a photo
// needs (`models`)
const paths = new Map<number, string>();
const raws = new Map<number, boolean>();
// told when a photo's plane is ready, so the open photo renders with it
let onReady: (imgid: number) => void = () => {};

const set = (imgid: number, s: PlaneState) => {
  states = new Map(states).set(imgid, s);
  listeners.forEach((l) => l());
};

void listen<{ imgid: number; done: number; partial?: boolean }>("aidenoise-progress", (e) => {
  const { imgid, done, partial } = e.payload;
  if (running === imgid) set(running, { kind: "preparing", done: done ?? 0 });
  // the area in view is ready before the rest (ai.c, the quick plane): the
  // open photo renders with it while the rest is prepared
  if (partial) {
    void commands.aidenoiseStatus([imgid], true).then(() => onReady(imgid), () => {});
  }
});

export function setOnReady(f: (imgid: number) => void) {
  onReady = f;
}

export function planeState(imgid: number): PlaneState {
  return states.get(imgid) ?? UNKNOWN;
}

export function usePlane(imgid: number | null | undefined): PlaneState {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => (imgid == null ? UNKNOWN : planeState(imgid)));
}

// the photo needs its plane: asked of the engine once, then queued if it
// has none. `first` puts it ahead of the rest, as the open photo is
export async function want(imgid: number, first = false, path?: string, raw?: boolean) {
  if (path) paths.set(imgid, path);
  if (raw !== undefined) raws.set(imgid, raw);
  const known = states.get(imgid)?.kind;
  if (known === "ready" || known === "unsupported" || known === "preparing" || known === "failed") return;
  if (known === "waiting") {
    if (first && queue[0] !== imgid) queue = [imgid, ...queue.filter((x) => x !== imgid)];
    return;
  }
  let state: string;
  try {
    state = (await commands.aidenoiseStatus([imgid], false)).photos[0]?.state ?? "unsupported";
  } catch (e) {
    // the engine restarted, say: offer Retry rather than wait on nothing
    if (!states.has(imgid)) set(imgid, { kind: "failed", error: String(e) });
    return;
  }
  if (state === "ready") return set(imgid, { kind: "ready" });
  if (state === "unsupported") return set(imgid, { kind: "unsupported" });
  if (states.get(imgid)?.kind === "waiting" || running === imgid) return;
  queue = first ? [imgid, ...queue] : [...queue, imgid];
  set(imgid, { kind: "waiting" });
  void pump();
}

// Retry on the status line
export function retry(imgid: number) {
  states = new Map(states);
  states.delete(imgid);
  void want(imgid, true);
}

// the photo no longer wants one (its switch turned off before its turn)
export function unwant(imgid: number) {
  if (!queue.includes(imgid)) return;
  queue = queue.filter((x) => x !== imgid);
  states = new Map(states);
  states.delete(imgid);
  listeners.forEach((l) => l());
}

// after Clear in Preferences: every plane has to be prepared again
export function forgetAll() {
  states = new Map([...states].filter(([, s]) => s.kind === "preparing" || s.kind === "waiting"));
  listeners.forEach((l) => l());
}

// the models a photo's plane needs, downloaded on first use: for a photo
// that is not a raw (a JPEG, say), darktable's RGB model; for a raw,
// RawNIND, and for a Fujifilm raw, most of which are X-Trans, RawForge's
// X-Trans model, which the engine prefers there when it is installed (ai.c,
// _plane_model). without RawForge (offline, a failed download) X-Trans falls
// back to RawNIND's linear model
async function models(imgid: number) {
  if (raws.get(imgid) === false) return void await commands.aiModelEnsure("denoise-nind");
  await commands.aiModelEnsure("rawdenoise-nind");
  if (/\.raf$/i.test(paths.get(imgid) ?? "")) {
    try {
      await commands.aiModelEnsure("rawforge-xtrans");
    } catch (e) {
      console.warn("RawForge model:", e);
    }
  }
}

async function pump() {
  if (running !== null) return;
  const imgid = queue.shift();
  if (imgid === undefined) return;
  running = imgid;
  set(imgid, { kind: "preparing", done: 0 });
  const ok = await runInBackground(t("app.aidenoise.preparing"), async () => {
    try {
      await models(imgid);
      await commands.aidenoisePrepare(imgid);
      return null;
    } catch (e) {
      return String(e);
    }
  }, (error) => (error ? { text: t("app.aidenoise.failedLine", { error }), ok: false } : null),
     t("app.aidenoise.failedTitle"));
  running = null;
  if (ok === null) set(imgid, { kind: "ready" });
  // the engine learns a raw's sensor only on decoding it (ai.c, _denoise_source)
  else if (/raw photos only|unsupported/.test(ok ?? "")) set(imgid, { kind: "unsupported" });
  else set(imgid, { kind: "failed", error: ok ?? "" });
  if (ok === null) {
    // synchs the open photo's pipes, so its next render reads the plane
    try { await commands.aidenoiseStatus([imgid], true); } catch { /* the engine restarted */ }
    // the oldest prepared photos go past the limit (Preferences > Cache)
    void commands.aidenoiseCache(false, Math.round(loadDenoiseLimit() / (1024 * 1024))).catch(() => {});
    onReady(imgid);
  }
  void pump();
}
