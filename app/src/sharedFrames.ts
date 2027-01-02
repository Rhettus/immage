// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Windows and Linux: rendered frames handed over in shared memory rather
// than in render's reply, which WebView2 and WebKitGTK copy across
// processes at a fraction of the Mac's speed. render then replies with the
// frame's header alone. on Windows the whole frame arrives as a
// "sharedbufferreceived" event tagged with the id it was asked for
// (main.rs, shared_frame); on Linux render wrote it to /dev/shm, and the
// window's web extension reads it in (main.rs, shm_frame; webext/frames.c)
import { perf } from "./perf";
import { commands, type RenderRequest } from "./commands";
import { normalizeRenderArgs } from "./renderDimensions";
import { settings } from "./settings";

type SharedBufferEvent = { getBuffer(): ArrayBuffer; additionalData: { frame?: number } | null };
type WebView2 = {
  addEventListener(type: "sharedbufferreceived", f: (e: SharedBufferEvent) => void): void;
  releaseBuffer(buffer: ArrayBuffer): void;
};
// the bytes before a frame's pixels (main.rs, render)
export const FRAME_HEAD = 64;

const webview = (window as unknown as { chrome?: { webview?: WebView2 } }).chrome?.webview;

// the web extension's, when it was loaded (main.rs, webext_dir)
const shmFrame = (window as unknown as { immageFrame?: (name: string) => Uint8Array | null }).immageFrame;
// names this page's frames apart from another window's or another copy's
const token = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

// WebView2's shared buffers since runtime 1.0.1661, or the web extension
export const sharedFramesAvailable = (!!webview && typeof webview.releaseBuffer === "function")
  || typeof shmFrame === "function";

const KEY = "immage.sharedFrames";
export function loadSharedFrames(): boolean {
  try { return settings.get(KEY) !== "0"; } catch { return true; }
}
export function storeSharedFrames(on: boolean) {
  try { settings.set(KEY, on ? "1" : "0"); } catch { /* not kept */ }
  failed = false;
}

// Rust fell back to the reply, or a frame never came: off until restarted
let failed = false;
let next = 0;
let last: "shared" | "invoke" = "invoke";
// how the last frame came, for the GUI benchmark's report
export const frameTransport = () => last;

const arrived = new Map<number, ArrayBuffer>();
const waiting = new Map<number, (buffer: ArrayBuffer) => void>();

// copied out and released at once: a frame is kept (pixels, histogram,
// Before view) longer than the shared memory should be held, and the copy
// stays inside this process
webview?.addEventListener("sharedbufferreceived", (e) => {
  const id = e.additionalData?.frame;
  if (id === undefined) return;
  const shared = e.getBuffer();
  const buffer = shared.slice(0);
  webview.releaseBuffer(shared);
  const wake = waiting.get(id);
  if (wake) {
    waiting.delete(id);
    wake(buffer);
    return;
  }
  // before render's reply: kept for it, and only the latest few
  arrived.set(id, buffer);
  for (const old of arrived.keys()) if (arrived.size > 4) arrived.delete(old);
});

// render's reply, with the frame put back behind the header when it came by
// shared memory
export async function renderFrame(args: RenderRequest): Promise<ArrayBuffer> {
  // Only the fit view has a preview-size cap. Zoomed viewport requests can be
  // larger, so this boundary enforces u32 dimensions without changing them.
  args = normalizeRenderArgs(args, 0xFFFF_FFFF);
  const event = (name: string, data?: Record<string, unknown>) => perf.event(name, { requestId:args.diagnosticRequest ?? undefined, ...data });
  const call = async (request: RenderRequest) => {
    const started = performance.now();
    const reply = await commands.render(request);
    const h = new DataView(reply);
    event("transport.reply", {
      elapsedMs: performance.now() - started, bytes: reply.byteLength,
      lockMs: h.getFloat32(24, true), requestMs: h.getFloat32(28, true),
      pipelineMs: h.getFloat32(32, true), engineWriteMs: h.getFloat32(36, true),
      rustReadMs: h.getFloat32(40, true), probeMs: h.getFloat32(44, true),
      setMs: h.getFloat32(56, true), sharedWriteMs: h.getFloat32(60, true),
    });
    return reply;
  };
  // A warm-up has no pixels and does not change the active transport.
  if (args.warmup) return call(args);
  if (!sharedFramesAvailable || failed || !loadSharedFrames()) {
    last = "invoke";
    event("transport.selected", { transport:"invoke", available:sharedFramesAvailable, failed });
    return call(args);
  }
  const id = ++next;
  event("transport.selected", { transport:"shared", sharedId:id });
  const head = await call({ ...args, shared: id, ...(shmFrame ? { token } : {}) });
  const v = new DataView(head);
  const pixels = 4 * v.getUint32(0, true) * v.getUint32(4, true);
  if (head.byteLength !== FRAME_HEAD || pixels === 0) {
    if (head.byteLength > FRAME_HEAD) failed = true;
    last = "invoke";
    return head;
  }
  last = "shared";
  if (shmFrame) {
    const started = performance.now();
    const frame = shmFrame(`immage-frame-${token}-${id}`);
    event("transport.shared-read", { elapsedMs: performance.now() - started,
      bytes: frame?.byteLength ?? 0, sharedId: id });
    if (frame?.byteLength === FRAME_HEAD + pixels) return frame.buffer as ArrayBuffer;
    // the extension can't reach the file: asked again, through the reply
    // from now on; the pipe's cache makes the second render quick. the
    // edits are in already
    failed = true;
    last = "invoke";
    event("transport.retry", { reason:"shared-file-unavailable", transport:"invoke" });
    return call({ ...args, edits: null });
  }
  const early = arrived.get(id);
  if (early) {
    arrived.delete(id);
    return early;
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      waiting.delete(id);
      failed = true;
      event("transport.failed", { reason:"shared-frame-timeout" });
      reject(new Error("the frame from shared memory never came"));
    }, 2000);
    waiting.set(id, (buffer) => { window.clearTimeout(timer); resolve(buffer); });
  });
}
