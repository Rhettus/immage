// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Catalog tab of Statistics, as pure functions over the reply of `catalog_stats`: what each
// pipeline's coverage bar shows, what is wrong (the health list), which state the page is in, the year
// and month bars, and the throttle that keeps a busy scan from refetching more than once per 2 s.
// Imports types only, so verify/stats-catalog.test.mjs loads it as it is. Nothing here reads a file.
import type { CatalogStats, StatsPipeline, StatsSource, StatsTime } from "./bindings";

/** the fixed order of a coverage bar, left to right, and of its legend */
export const SEGMENTS = ["done", "pending", "notScanned", "failed"] as const;
export type SegmentId = (typeof SEGMENTS)[number];

export const PIPELINES = ["metadata", "search"] as const;
export type PipelineId = (typeof PIPELINES)[number];

/** off: switched off, unknown: the live count is not available (a dash, never zeros), ready: the counts are good */
export type PipelineMode = "off" | "unknown" | "ready";
export const pipelineMode = (p: StatsPipeline): PipelineMode => (!p.enabled ? "off" : !p.known ? "unknown" : "ready");

export interface Segment { id: SegmentId; n: number; /** share of the total, 0 to 1 */ share: number }

const COUNT: Record<SegmentId, keyof StatsPipeline> = {
  done: "done", pending: "pending", notScanned: "not_scanned", failed: "failed",
};

/** The segments in the fixed order. The shares use the larger of `total` and the sum of the parts, so a count
 *  that raced ahead of the total never draws past the end. Empty (all zero) unless the counts are known. */
export function segments(p: StatsPipeline): Segment[] {
  const known = pipelineMode(p) === "ready";
  const n = SEGMENTS.map((id) => (known ? Math.max(0, Number(p[COUNT[id]]) || 0) : 0));
  const whole = Math.max(p.total, n.reduce((a, b) => a + b, 0), 1);
  return SEGMENTS.map((id, i) => ({ id, n: n[i], share: n[i] / whole }));
}

/** done as a fraction of the total (null when not known or nothing to cover) */
export function coverage(p: StatsPipeline): number | null {
  if (pipelineMode(p) !== "ready" || p.total <= 0) return null;
  return Math.min(1, p.done / p.total);
}

export type PageState = "empty" | "firstIndex" | "ready";
/** No sources: the first-run card. Sources but no photo read yet while a job runs (or nothing found yet): the
 *  counts are still arriving, so unknown values show dashes. */
export function pageState(s: CatalogStats): PageState {
  if (s.totals.sources === 0) return "empty";
  if (s.totals.photos === 0 || (s.jobs_running > 0 && s.pipelines.metadata.done === 0)) return "firstIndex";
  return "ready";
}

/** poll only while a job runs; otherwise the events are enough */
export const shouldPoll = (s: CatalogStats | null): boolean => !!s && s.jobs_running > 0;

export const sourceOffline = (s: StatsSource): boolean => s.state !== "online";

export type Issue =
  | { kind: "offline"; source: number; name: string; asOf: number | null }
  | { kind: "error"; source: number; name: string; message: string }
  | { kind: "attention"; source: number; name: string }
  | { kind: "failed"; pipeline: PipelineId; n: number }
  | { kind: "missing"; n: number };

/** What needs a look, most serious first. Only enabled sources count: a source the user turned off is not a problem. */
export function health(s: CatalogStats): Issue[] {
  const out: Issue[] = [];
  for (const src of s.sources) {
    if (!src.enabled) continue;
    if (src.error) out.push({ kind: "error", source: src.id, name: src.name, message: src.error });
    else if (src.scan_state === "attention") out.push({ kind: "attention", source: src.id, name: src.name });
  }
  for (const src of s.sources) if (src.enabled && sourceOffline(src)) out.push({ kind: "offline", source: src.id, name: src.name, asOf: src.as_of });
  for (const id of PIPELINES) {
    const p = s.pipelines[id];
    if (pipelineMode(p) === "ready" && p.failed > 0) out.push({ kind: "failed", pipeline: id, n: p.failed });
  }
  if (s.totals.missing > 0) out.push({ kind: "missing", n: s.totals.missing });
  return out;
}

export interface Bar { key: string; label: number; n: number; /** 0 to 1 of the tallest */ h: number; /** month 1 to 12, 0 for a year */ month: number }

const scale = (rows: { key: string; label: number; n: number; month: number }[]): Bar[] => {
  const top = Math.max(1, ...rows.map((r) => r.n));
  return rows.map((r) => ({ ...r, h: r.n / top }));
};

/** one bar per year from the oldest to the newest; empty years stay as zero-height stubs */
export const yearBars = (t: StatsTime): Bar[] => scale(t.years.map((y) => ({ key: `y${y.year}`, label: y.year, n: y.photos, month: 0 })));
/** the last 24 months */
export const monthBars = (t: StatsTime): Bar[] => scale(t.months.map((m) => ({ key: `m${m.year}-${m.month}`, label: m.year, n: m.photos, month: m.month })));

/** the capture range as year and month of the wall-clock seconds (read as UTC, as the backend wrote them) */
export function rangeOf(t: StatsTime): { from: { year: number; month: number }; to: { year: number; month: number } } | null {
  if (t.oldest === null || t.newest === null) return null;
  const at = (sec: number) => { const d = new Date(sec * 1000); return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }; };
  return { from: at(t.oldest), to: at(t.newest) };
}

/** the RAW, JPEG and other shares of a source or the whole catalog, in whole parts of 100 that add up */
export function classShares(raw: number, jpeg: number, other: number): { raw: number; jpeg: number; other: number } {
  const total = raw + jpeg + other;
  if (total <= 0) return { raw: 0, jpeg: 0, other: 0 };
  const r = Math.round((raw / total) * 100), j = Math.round((jpeg / total) * 100);
  return { raw: r, jpeg: Math.min(j, 100 - r), other: Math.max(0, 100 - r - Math.min(j, 100 - r)) };
}

/** the newest finished scan of any source, in seconds (null when none has finished) */
export function lastScanOf(s: CatalogStats): number | null {
  const v = s.sources.map((x) => x.last_scan).filter((x): x is number => x !== null).reduce((a, b) => Math.max(a, b), 0);
  return v > 0 ? v : null;
}

/** how the Health card reads the pipelines: coverage 0 to 1 each, 0 when off or not known (its bar is then empty, and the row says Off or a dash) */
export const pipelineFractions = (s: CatalogStats): number[] => PIPELINES.map((id) => coverage(s.pipelines[id]) ?? 0);

/** the whole Catalog's RAW, JPEG and other photo counts, in that order, for the file types ring */
export const classCounts = (s: CatalogStats): { id: "raw" | "jpeg" | "other"; n: number }[] => [
  { id: "raw", n: s.totals.raw }, { id: "jpeg", n: s.totals.jpeg }, { id: "other", n: s.totals.other },
];

/** a source's metadata coverage, for its 60 px mini bar (null: nothing to cover) */
export const sourceCoverage = (s: StatsSource): { metadata: number | null } => ({
  metadata: s.photos > 0 ? Math.min(1, s.metadata_done / s.photos) : null,
});

export interface Throttle { poke(): void; cancel(): void }
/** Runs `run` at most once per `ms`: the first poke runs it at once, pokes inside the window are folded into one
 *  trailing run when the window ends. `timers` is injectable for the tests. */
export function throttle(run: () => void, ms: number, timers: { now(): number; set(fn: () => void, ms: number): unknown; clear(h: unknown): void } = {
  now: () => Date.now(), set: (fn, d) => setTimeout(fn, d), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
}): Throttle {
  let last = -Infinity;
  let handle: unknown = null;
  const fire = () => { handle = null; last = timers.now(); run(); };
  return {
    poke() {
      if (handle !== null) return;
      const wait = last + ms - timers.now();
      if (wait <= 0) fire(); else handle = timers.set(fire, wait);
    },
    cancel() { if (handle !== null) timers.clear(handle); handle = null; },
  };
}

/** a reply with `known: false` pipelines and no sources is what the first run looks like: an empty skeleton the page can draw before any answer */
export const NO_STATS: CatalogStats = (() => {
  const p = (enabled: boolean): StatsPipeline => ({ enabled, known: false, total: 0, done: 0, pending: 0, not_scanned: 0, failed: 0 });
  return {
    as_of: 0, schema: 0, db_bytes: 0, jobs_running: 0,
    totals: { photos: 0, missing: 0, bytes: 0, raw: 0, jpeg: 0, other: 0, raw_bytes: 0, jpeg_bytes: 0, other_bytes: 0, sources: 0, online: 0, offline: 0 },
    types: [], sources: [],
    time: { oldest: null, newest: null, undated: 0, odd_dates: 0, added_7d: 0, added_30d: 0, years: [], months: [] },
    pipelines: { metadata: p(true), search: p(false) },
  };
})();
