// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP server's page code (mcp.rs), in the command line's bundle. It gives
// the host `immageMcp`, whose functions take and return JSON text, or reject
// with a message. It holds one photo in a background Session, as a batch paste
// does (batchPaste.ts), and never saves: nothing here changes a file. Every
// entry waits for the session to settle, as cli_js.rs clears its timers when
// a call ends, and none passes `coalesce`.
import { missing } from "./host";
import { ready } from "../settings";
import { BUILTIN_PRESETS, loadNewPhotosPreset, loadPresets } from "../Presets";
import { newPhotoDefaults, preparePastePhoto } from "../pasteDefaults";
import { Session } from "../session";
import type { ImageEntry } from "../library";
import { commands } from "../commands";

let current: { s: Session; failure: () => string | null } | null = null;

async function closeCurrent() {
  if (!current) return;
  const { s } = current;
  current = null;
  try { await s.close(); }
  finally { await commands.closeImage().catch(() => {}); }
}

async function describe(): Promise<Record<string, unknown>> {
  if (!current) return { open: false };
  const { s, failure } = current;
  await s.settled();
  const fault = failure();
  if (fault) throw new Error(fault);
  const image = (await commands.meta(s.imgid)).image as unknown as ImageEntry;
  const e = image.exif;
  return {
    open: true, path: image.path, imgid: s.imgid, raw: s.raw, width: image.width, height: image.height,
    camera: [e.maker, e.model].filter(Boolean).join(" ") || null, lens: e.lens || null,
    iso: e.iso || null, shutterSeconds: e.exposure || null, aperture: e.aperture || null,
    focalLengthMm: e.focal_length || null, capturedAt: e.datetime || null,
  };
}

// the photo is imported already (mcp.rs): this opens it and, on a photo never
// edited, starts it from the new-photo settings as the app does
async function open(request: string): Promise<string> {
  const { path, imgid, defaults } = JSON.parse(request) as { path: string; imgid: number; defaults: boolean };
  await closeCurrent();
  await ready;
  missing.length = 0;
  let fault: string | null = null;
  const s = await Session.open(path, imgid, () => ({ width: 1, height: 1 }), () => {}, (e) => { fault ??= e; }, true, null);
  current = { s, failure: () => fault };
  try {
    if (defaults && !s.wasEdited) {
      const list = [...BUILTIN_PRESETS, ...await loadPresets()];
      await preparePastePhoto(s, newPhotoDefaults(list.find((p) => p.id === loadNewPhotosPreset())));
    }
    if (missing.length) throw new Error(`the command line cannot run ${missing.join(", ")}`);
    return JSON.stringify(await describe());
  } catch (e) {
    await closeCurrent().catch(() => {});
    throw e;
  }
}

async function info(): Promise<string> {
  return JSON.stringify(await describe());
}

async function settle(): Promise<string> {
  if (current) await current.s.settled();
  return "{}";
}

async function close(): Promise<string> {
  await closeCurrent();
  return "{}";
}

// after the engine was started again: the session it had is gone with it
async function reset(): Promise<string> {
  current = null;
  return "{}";
}

(globalThis as { immageMcp?: unknown }).immageMcp = { open, info, settle, close, reset };
