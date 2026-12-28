// SPDX-License-Identifier: GPL-3.0-or-later
import { runPixelTask, type PixelTask, type PixelResult } from "./pixelTasks";
import { perf } from "./perf";

// defer auxiliary copies until after drawing, keeping only the latest frame
export class PixelCadence<T> {
  private pending: T | undefined;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = -Infinity;
  constructor(private emit: (value: T) => void, private now = () => performance.now()) {}
  submit(value: T, interactive: boolean) {
    this.pending = value;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      const next = this.pending!;
      this.pending = undefined;
      this.last = this.now();
      this.emit(next);
    }, interactive ? Math.max(0, 80 - (this.now() - this.last)) : 0);
  }
  flush() {
    if (this.pending !== undefined) this.submit(this.pending, false);
  }
  cancel() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null; this.pending = undefined; this.last = -Infinity;
  }
}

type Job = { id: number; key: string; task: PixelTask; done: (result: PixelResult) => void;
  label: string; queuedAt: number; startedAt?: number };
// One running task and one latest pending task per surface. Original frame
// buffers stay owned by the renderer; only a dispatched copy is transferred.
export class PixelWorker {
  private worker: Worker | null = null;
  private failed = false;
  private watchdog: ReturnType<typeof setTimeout> | null = null;
  private serial = 0;
  private active: Job | null = null;
  private pending = new Map<string, Job>();
  private latest = new Map<string, number>();
  constructor(private factory = () => new Worker(new URL("./pixel.worker.ts", import.meta.url), { type: "module" })) {}

  get threaded() { return !!this.worker && !this.failed; }

  submit(key: string, task: PixelTask, done: Job["done"]) {
    const id = ++this.serial;
    this.latest.set(key, id);
    if (this.pending.has(key)) perf.count("workerCoalesced");
    this.pending.set(key, { id, key, task, done, label: perf.label, queuedAt: performance.now() });
    this.pump();
  }
  cancel(key: string) { this.latest.delete(key); this.pending.delete(key); }
  // drop queued and in-flight results without tearing down the Worker thread
  cancelAll() { this.pending.clear(); this.latest.clear(); }
  dispose() {
    if (this.watchdog !== null) clearTimeout(this.watchdog); this.watchdog = null;
    this.worker?.terminate(); this.worker = null; this.active = null;
    this.pending.clear(); this.latest.clear();
  }
  private finish(result: PixelResult, workMs: number) {
    const job = this.active;
    if (!job) return;
    if (this.watchdog !== null) clearTimeout(this.watchdog); this.watchdog = null;
    this.active = null;
    perf.work(`${this.failed ? "main" : "worker"}.${job.task.kind}.compute`, workMs, job.label);
    perf.work(`worker.${job.task.kind}.roundTrip`, performance.now() - job.startedAt!, job.label);
    if (this.latest.get(job.key) === job.id) {
      this.latest.delete(job.key);
      job.done(result);
    } else perf.count("workerDiscarded");
    this.pump();
  }
  private fallback() {
    if (this.watchdog !== null) clearTimeout(this.watchdog); this.watchdog = null;
    this.failed = true; this.worker?.terminate(); this.worker = null;
    const job = this.active;
    if (job) {
      // Keep the newest queued task, rather than recomputing an obsolete one.
      this.active = null;
      if (this.latest.get(job.key) === job.id) this.pending.set(job.key, job);
    }
    perf.count("workerFallback");
    this.pump();
  }
  private pump() {
    if (this.active || !this.pending.size) return;
    const job = this.pending.values().next().value!;
    this.pending.delete(job.key); this.active = job;
    job.startedAt = performance.now();
    perf.work(`worker.${job.task.kind}.queue`, job.startedAt - job.queuedAt, job.label);
    if (!this.worker && !this.failed) {
      try {
        this.worker = this.factory();
        this.worker.onmessage = ({ data }) => {
          if (data.id === this.active?.id) this.finish(data.result, data.workMs);
        };
        this.worker.onerror = event => { event.preventDefault(); this.fallback(); };
        this.worker.onmessageerror = () => this.fallback();
      } catch { this.fallback(); return; }
    }
    if (this.failed) {
      const start = performance.now();
      const result = runPixelTask(job.task);
      this.finish(result, performance.now() - start);
      return;
    }
    try {
      const copy = perf.time("pixels.copy", () => copyTaskForTransfer(job.task));
      perf.count("pixelBytesCopied", copy.pixels.byteLength);
      perf.time("worker.postMessage", () => this.worker!.postMessage({ id: job.id, task: copy }, [copy.pixels.buffer]));
      this.watchdog = setTimeout(() => this.fallback(), 10000);
    } catch { this.fallback(); }
  }
}

// Histogram only samples up to 400k pixels and shrinks to 400 px on the long
// side, so downsampling large frames before transfer avoids copying 24-45 MB
// synchronously on the main thread.
const HISTOGRAM_TRANSFER_PIXELS = 400_000;
function copyTaskForTransfer(task: PixelTask): PixelTask {
  if (task.kind === "histogram" && task.width * task.height > HISTOGRAM_TRANSFER_PIXELS) {
    const k = Math.sqrt((task.width * task.height) / HISTOGRAM_TRANSFER_PIXELS);
    const w = Math.max(1, Math.round(task.width / k));
    const h = Math.max(1, Math.round(task.height / k));
    const src = task.pixels, sw = task.width, sh = task.height;
    const pixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(sh - 1, Math.floor(y * k)) * sw;
      for (let x = 0; x < w; x++) {
        const si = 4 * (sy + Math.min(sw - 1, Math.floor(x * k)));
        const di = 4 * (y * w + x);
        pixels[di] = src[si];
        pixels[di + 1] = src[si + 1];
        pixels[di + 2] = src[si + 2];
        pixels[di + 3] = 255;
      }
    }
    return { ...task, pixels, width: w, height: h };
  }
  return { ...task, pixels: task.pixels.slice() };
}
