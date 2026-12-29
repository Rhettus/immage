// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// AI Denoise as an edit: the network runs once per photo, in the background,
// and its result (the photo's plane, in the engine's cache folder) is what
// darktable's aidenoise module mixes in at every render (engine ai.c). this
// is the page's side: which photos want one now (the open photo, then the
// export preview's), prepared one at a time on the engine's denoise thread,
// with the state for the panel's status line. a photo left behind while it
// waits is dropped, and one being prepared gives way to the open photo

import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { commands } from "./commands";
import { runInBackground } from "./background";
import { engineText } from "./engineState";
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
  | { kind: "stopped" }   // by the user; Prepare on the status line starts it again
  | { kind: "failed"; error: string };

const UNKNOWN: PlaneState = { kind: "unknown" };
let states = new Map<number, PlaneState>();
const listeners = new Set<() => void>();
// who wants a plane, in the order they are served
const SLOTS = ["open", "export"] as const;
export type Slot = (typeof SLOTS)[number];
const wanted = new Map<Slot, number>();
let running: number | null = null;
// the running photo was told to stop, and the state it is left in
let ending: PlaneState | null = null;
// a DNG is being denoised, or its dialog is open: it has the model first
let held = false;
// counts engine restarts, after which the photos' ids are other photos'
let epoch = 0;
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
  if (running === imgid && !ending) set(running, { kind: "preparing", done: done ?? 0 });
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

export function usePlaneUnknown(imgid: number | null | undefined): boolean {
  return useSyncExternalStore(
    (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    () => (imgid == null ? UNKNOWN : planeState(imgid)).kind === "unknown");
}

const forget = (imgid: number) => {
  if (!states.has(imgid)) return;
  states = new Map(states);
  states.delete(imgid);
  listeners.forEach((l) => l());
};
const isWanted = (imgid: number) => SLOTS.some((s) => wanted.get(s) === imgid);
const next = () => SLOTS.map((s) => wanted.get(s)).find((id) => id !== undefined && states.get(id)?.kind === "waiting");

// ends the running prepare (ai_cmds.rs, aidenoise_cancel), leaving `then`
function end(then: PlaneState) {
  if (running === null || ending) return;
  ending = then;
  void commands.aidenoiseCancel(running).catch(() => {});
}

// `slot` shows this photo with AI Denoise on, in place of the photo it had
export async function want(slot: Slot, imgid: number, path?: string, raw?: boolean) {
  if (path) paths.set(imgid, path);
  if (raw !== undefined) raws.set(imgid, raw);
  const before = wanted.get(slot);
  wanted.set(slot, imgid);
  if (before !== undefined && before !== imgid) drop(before);
  const known = states.get(imgid)?.kind;
  if (known === "waiting") return pump();
  if (known === "unsupported" || known === "preparing" || known === "failed" || known === "stopped") return;
  const asked = epoch;
  let state: string;
  try {
    // also of one known ready: its plane may have gone past the limit since
    state = (await commands.aidenoiseStatus([imgid], false)).photos[0]?.state ?? "unsupported";
  } catch (e) {
    // the engine restarted, say: offer Retry rather than wait on nothing
    if (asked === epoch && !states.has(imgid)) set(imgid, { kind: "failed", error: String(e) });
    return;
  }
  const now = states.get(imgid)?.kind;
  if (asked !== epoch || (now !== undefined && now !== "ready")) return;
  if (state === "ready") { if (now !== "ready") set(imgid, { kind: "ready" }); return; }
  if (state === "unsupported") return set(imgid, { kind: "unsupported" });
  if (!isWanted(imgid)) return forget(imgid);
  set(imgid, { kind: "waiting" });
  pump();
}

// a photo no slot has any more: one that waits is not prepared after all
function drop(imgid: number) {
  if (!isWanted(imgid) && states.get(imgid)?.kind === "waiting") forget(imgid);
}

// `slot` needs no plane now. `off` is its photo when the switch was turned
// off on it: then the prepare stops, and a failure or a stop is forgotten.
// without it a running one is finished, unless another photo waits
export function unwant(slot: Slot, off?: number) {
  const before = wanted.get(slot);
  wanted.delete(slot);
  if (before !== undefined) drop(before);
  if (off !== undefined && !isWanted(off)) {
    if (running === off) end(UNKNOWN);
    else if (["failed", "stopped"].includes(planeState(off).kind)) forget(off);
  }
}

// Stop on the status line
export function stop(imgid: number) {
  if (running === imgid) end({ kind: "stopped" });
  else if (planeState(imgid).kind === "waiting") set(imgid, { kind: "stopped" });
}

// Retry or Prepare on the status line
export function retry(imgid: number) {
  if (running === imgid) return;
  set(imgid, { kind: "waiting" });
  pump();
}

// the photo's removals made in place changed, so its plane is another one: a
// running prepare starts over, and a known state is asked for again. one the
// user stopped stays stopped
export function renew(imgid: number) {
  if (running === imgid) end({ kind: "waiting" });
  else if (planeState(imgid).kind !== "stopped") forget(imgid);
}

// while a DNG is denoised the photos here wait, the running one included
export function hold(on: boolean) {
  held = on;
  pump();
}

// after the engine restarted: nothing is running in it, and its ids are new
export function reset() {
  epoch++;
  wanted.clear();
  paths.clear();
  raws.clear();
  states = new Map();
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
export async function ensureModels(path: string, raw: boolean) {
  if (!raw) return void await commands.aiModelEnsure("denoise-nind");
  await commands.aiModelEnsure("rawdenoise-nind");
  if (/\.raf$/i.test(path)) {
    try {
      await commands.aiModelEnsure("rawforge-xtrans");
    } catch (e) {
      console.warn("RawForge model:", e);
    }
  }
}

function pump() {
  if (running !== null) {
    if (held || (!isWanted(running) && next() !== undefined)) end(held && isWanted(running) ? { kind: "waiting" } : UNKNOWN);
    return;
  }
  const imgid = held ? undefined : next();
  if (imgid !== undefined) void prepare(imgid);
}

async function prepare(imgid: number) {
  running = imgid;
  ending = null;
  const began = epoch;
  set(imgid, { kind: "preparing", done: 0 });
  const failed = await runInBackground(t("app.aidenoise.preparing"), async () => {
    try {
      await ensureModels(paths.get(imgid) ?? "", raws.get(imgid) !== false);
      if (!ending) await commands.aidenoisePrepare(imgid);
      return null;
    } catch (e) {
      return ending || began !== epoch ? null : String(e);
    }
  }, (error) => (error ? { text: t("app.aidenoise.failedLine", { error: engineText(error) }), ok: false } : null),
     t("app.aidenoise.failedTitle"));
  running = null;
  const left = ending as PlaneState | null;
  ending = null;
  if (began !== epoch) return pump();
  if (left) {
    // it may have been ready just as it was told to stop
    let ready = false;
    try { ready = (await commands.aidenoiseStatus([imgid], true)).photos[0]?.state === "ready"; } catch { /* the engine restarted */ }
    if (began !== epoch) return pump();
    if (ready) { set(imgid, { kind: "ready" }); onReady(imgid); }
    else if (left.kind === "unknown") {
      // turned on again, or opened again, while it was stopping
      if (isWanted(imgid)) set(imgid, { kind: "waiting" }); else forget(imgid);
    } else if (left.kind === "waiting" && !isWanted(imgid)) forget(imgid);
    else set(imgid, left);
    return pump();
  }
  if (failed === null) {
    set(imgid, { kind: "ready" });
    // synchs the open photo's pipes, so its next render reads the plane
    try { await commands.aidenoiseStatus([imgid], true); } catch { /* the engine restarted */ }
    onReady(imgid);
  }
  // the engine learns a raw's sensor only on decoding it (ai.c, _denoise_source)
  else if (/raw photos only|unsupported/.test(failed)) set(imgid, { kind: "unsupported" });
  else set(imgid, { kind: "failed", error: engineText(failed) });
  pump();
}
