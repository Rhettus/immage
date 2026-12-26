// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Library Index's page-side model, with no React and no Tauri: what a source is
// to the user (one state, one word), how far its first index has got, how long
// that may take, and which source a folder belongs to. catalogStore.ts feeds it
// the backend's replies and events; verify/catalog-ui.test.mjs tests it.
import type { MetaProgress, Progress, SourceStatus } from "./bindings";

// What the backend sends when a run ends (typed in catalog_cmds / typed_catalog.rs; events
// carry no generated type, so these mirror ScanSummary and MetaSummary). "accelerator": the source's folder
// overlaps the Immage Accelerator's, which indexes it instead (catalog_container.rs).
export type RunState = "complete" | "incomplete" | "offline" | "cancelled" | "interrupted" | "failed" | "disk_full" | "accelerator";
export interface ScanDone {
  source_id: number; state: RunState; elapsed_s: number; found: number; folders: number; new: number; changed: number;
  unchanged: number; missing: number; unreadable: number; incomplete_dirs: string[]; error: string | null;
}
export interface MetaDone { source_id: number; state: RunState; elapsed_s: number; total: number; done: number; sidecar_only?: number; failed: number; unparsed: number; skipped?: number; now_failed?: number; now_unparsed?: number; error: string | null }

/** The Immage Accelerator's folder: a source the Library Index keeps by itself while the Accelerator is on, read
 * from the Accelerator's index and never indexed here (catalog_container.rs). */
export const isAccelerator = (s: SourceStatus) => s.source.kind === "accelerator";

// one glyph per state, in this order of importance when several apply
export type SourceState = "indexing" | "paused" | "attention" | "offline" | "asleep" | "never" | "online";

export interface Jobs {
  scan?: Progress;
  meta?: MetaProgress;
  /** this page started the first index and it has not ended yet (between two steps no job is running) */
  pipeline?: boolean;
}

export interface Ended {
  scan?: ScanDone;
  meta?: MetaDone;
  /** epoch ms the pipeline ended */
  at?: number;
}

export function isOnline(s: SourceStatus): boolean {
  return s.availability.state === "Online";
}

/** The folder a source covers, as the user knows it: where it is mounted now, or where it was. */
export function sourceRoot(s: SourceStatus): string {
  const a = s.availability;
  if (a.state === "Online") return a.detail.abs_root;
  const mount = a.state === "Asleep" ? a.detail.mount_point : s.source.mount_path;
  return joinPath(mount ?? "", s.source.rel_root);
}

function joinPath(base: string, rel: string): string {
  const r = rel.replace(/^[\\/]+/, "");
  if (!r) return base;
  return base.endsWith("/") || base.endsWith("\\") ? base + r : `${base}/${r}`;
}

const trimEnd = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, "") : p);
/** `path` is `root` or inside it */
export function pathWithin(path: string, root: string): boolean {
  const p = trimEnd(path), r = trimEnd(root);
  return p === r || p.startsWith(r + "/") || p.startsWith(r + "\\");
}

export type FolderCatalog =
  | { kind: "none" }
  /** the folder is a source's root */
  | { kind: "root"; source: SourceStatus }
  /** the folder is inside a source (so adding it is refused) */
  | { kind: "inside"; source: SourceStatus };

/** Whether a folder of the Folders list is in the Library Index. */
export function folderCatalog(path: string, sources: readonly SourceStatus[]): FolderCatalog {
  let inside: SourceStatus | null = null;
  let depth = -1;
  for (const s of sources) {
    const root = sourceRoot(s);
    if (!root) continue;
    if (trimEnd(root) === trimEnd(path)) return { kind: "root", source: s };
    // a drive mounted inside an indexed folder can be one of its own: the nearest counts
    if (pathWithin(path, root) && root.length > depth) { inside = s; depth = root.length; }
  }
  return inside ? { kind: "inside", source: inside } : { kind: "none" };
}

/** Paused with no job to continue: its last scan ended before all photos were found, so its numbers say nothing. */
export const isUnfinished = (state: SourceState, jobs: Jobs | undefined) => state === "paused" && !jobs?.scan && !jobs?.meta;

/** The last scan was stopped, or cut short by a quit: photos may be missing. */
export const wasCut = (s: SourceStatus) => s.source.state === "paused" || s.source.state === "interrupted";

/** The one state a source shows. `ended`: how its last jobs ended, as far as this page heard. */
export function sourceState(s: SourceStatus, jobs: Jobs | undefined, ended?: Ended): SourceState {
  // read from the Accelerator's local copy, so browsable whatever the share: it only says when that copy has a problem
  if (isAccelerator(s)) return s.source.error ? "attention" : "online";
  const running = jobs?.scan ?? jobs?.meta;
  if (running || jobs?.pipeline) {
    const paused = (jobs?.scan?.paused ?? false) || (jobs?.meta?.paused ?? false);
    return paused ? "paused" : "indexing";
  }
  const a = s.availability.state;
  if (a === "Offline") return "offline";
  if (a === "Asleep") return "asleep";
  const src = s.source;
  if (src.error || src.state === "failed" || src.state === "incomplete") return "attention";
  // Resume scans it again; when that could not start or go on, the reason is what to show
  if (wasCut(s)) return problemOf(ended) ? "attention" : "paused";
  if (src.last_scan_end === null && src.photos === 0) return "never";
  return "online";
}

export type Phase = "finding" | "reading";
export interface PhaseView {
  id: Phase;
  status: "waiting" | "active" | "done";
  /** photos done so far, and in all when known (null while it is still being found) */
  done: number;
  total: number | null;
  rate: number | null;
}

/** The two rows of the first-index card. */
export function phases(jobs: Jobs | undefined, ended: Ended | undefined, photos: number): PhaseView[] {
  const scan = jobs?.scan, meta = jobs?.meta;
  const found = scan ? scan.found : ended?.scan?.found ?? photos;
  const scanDone = !scan && (ended?.scan !== undefined || !!meta || photos > 0);
  const finding: PhaseView = {
    id: "finding",
    status: scan ? "active" : scanDone ? "done" : "waiting",
    done: found, total: scan ? null : found, rate: scan?.rate_per_s ?? null,
  };
  const metaDone = ended?.meta?.state === "complete" && !meta;
  // every photo the job is finished with counts: read, without details to read (a PNG), or failed; and once
  // it ends, the unchanged ones it left alone too, so a check that finds nothing new still shows them all
  const handled = (m: { done: number; failed: number; unparsed: number; sidecar_only?: number }) => m.done + (m.sidecar_only ?? 0) + m.failed + m.unparsed;
  const reading: PhaseView = {
    id: "reading",
    status: meta ? "active" : metaDone ? "done" : "waiting",
    done: meta ? handled(meta) : metaDone ? handled(ended!.meta!) + (ended!.meta!.skipped ?? 0) : 0,
    total: meta ? meta.total : metaDone ? ended!.meta!.total + (ended!.meta!.skipped ?? 0) : found || null,
    rate: meta?.rate_per_s ?? null,
  };
  return [finding, reading];
}

/** 0..1 across the whole run (finding counts for nothing until its total is known), or null while it is still finding. */
export function overallFraction(p: readonly PhaseView[]): number | null {
  const reading = p[1];
  if (p[0].status === "active") return null;
  if (reading.total === null || reading.total === 0) return reading.status === "done" ? 1 : null;
  return Math.max(0, Math.min(1, reading.done / reading.total));
}

/** The time left as a range (low, high) in seconds from the backend, the rate unstable (null), or under a minute. */
export type Eta = { kind: "none" } | { kind: "soon" } | { kind: "range"; lo: number; hi: number };
export function etaOf(range: readonly [number, number] | null | undefined): Eta {
  if (!range) return { kind: "none" };
  const [lo, hi] = range;
  if (!(hi > 0) || hi < 60) return { kind: "soon" };
  return { kind: "range", lo, hi };
}

/** "8 min", "1 h 5 min", "45 s": a duration the way the card says it. */
export function durationText(seconds: number): { unit: "s" | "min" | "h"; a: number; b?: number } {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return { unit: "s", a: s };
  const m = Math.round(s / 60);
  if (m < 60) return { unit: "min", a: m };
  const h = Math.floor(m / 60);
  return { unit: "h", a: h, b: m % 60 };
}

/** Plain words for why a run ended badly; never a code. */
export type Problem = "accelerator" | "offline" | "failed" | "partial" | "disk_full" | null;
export function problemOf(ended: Ended | undefined): Problem {
  if (!ended) return null;
  const states = [ended.scan?.state, ended.meta?.state];
  if (states.includes("accelerator")) return "accelerator";
  if (states.includes("offline")) return "offline";
  if (states.includes("disk_full")) return "disk_full";
  if (states.includes("failed")) return "failed";
  if (ended.scan?.state === "incomplete") return "partial";
  return null;
}

/** Whether the first index of this source has ended well, with everything read. */
export function isReady(ended: Ended | undefined): boolean {
  return !!ended?.scan && ended.scan.state === "complete" && ended.meta?.state === "complete";
}

/** A size for the disk-used line: one decimal above a megabyte, none below. */
export function sizeOf(bytes: number): { n: number; unit: "B" | "KB" | "MB" | "GB" } {
  if (bytes < 1024) return { n: bytes, unit: "B" };
  if (bytes < 1024 ** 2) return { n: Math.round(bytes / 1024), unit: "KB" };
  if (bytes < 1024 ** 3) return { n: Math.round(bytes / 1024 ** 2), unit: "MB" };
  return { n: Math.round(bytes / 1024 ** 3 * 10) / 10, unit: "GB" };
}

/** What the Folders card's header says while the card is folded: the indexing across all sources in one line. */
export interface Summary {
  /** the busiest state of any source: running beats paused; "idle" has neither */
  state: "indexing" | "paused" | "idle";
  /** 0..1 over the sources that are reading photos; null while only finding, or when idle */
  fraction: number | null;
  done: number;
  total: number | null;
  /** sources that need attention, shown beside the work, not instead of it */
  attention: number;
}

export function catalogSummary(sources: readonly SourceStatus[], jobs: Record<number, Jobs>, ended: Record<number, Ended> = {}): Summary {
  let running = 0, paused = 0, attention = 0, done = 0, total = 0, counted = 0;
  for (const s of sources) {
    const j = jobs[s.source.id];
    const state = sourceState(s, j, ended[s.source.id]);
    if (state === "attention") attention++;
    if (state !== "indexing" && state !== "paused") continue;
    if (state === "paused") paused++; else running++;
    if (isUnfinished(state, j)) continue;
    const p = phases(j, undefined, s.source.photos);
    if (p[0].status === "active") continue;
    const use = p[1];
    if (use.total === null || use.total === 0) continue;
    counted++;
    done += use.done; total += use.total;
  }
  const busy = running + paused;
  if (busy === 0) return { state: "idle", fraction: null, done: 0, total: null, attention };
  return {
    state: running > 0 ? "indexing" : "paused",
    fraction: counted > 0 ? Math.max(0, Math.min(1, done / total)) : null,
    done, total: counted > 0 ? total : null,
    attention,
  };
}
