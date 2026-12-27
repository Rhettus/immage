// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Auto Cull's pure logic, kept free of React and Tauri so node tests can run it:
// the scope a cull runs over, the options the setup dialog may leave, the chips
// and counts of the review, the order and badge of a photo in the grid, which
// earlier plan a folder gets back, and the text of the card's status slot. The
// calls and the screens are CullOptions.tsx, CullCard.tsx, CullInspector.tsx
// and cullStore.ts.
import type {
  CullDecision, CullEditResult, CullHistory, CullPlan, CullScope, CullScopeItem, CullSession, CullSet, CullSettings, CullUnfinished,
  DuplicateRatio, Label, SimilarityMode, SubjectFocus,
} from "./bindings";
import type { ImageEntry } from "./library";

// the rows of the review's Show list, in the order they are drawn
export type CullChip = "all" | "keep" | "highlights" | "rejected" | "blurry" | "closedEyes" | "duplicateOf" | "duplicates";
export const CHIPS: readonly CullChip[] = ["all", "keep", "highlights", "rejected", "blurry", "closedEyes", "duplicateOf", "duplicates"];
// the rows indented under Keep and Reject
export const SUB_CHIPS: readonly CullChip[] = ["highlights", "blurry", "closedEyes", "duplicateOf"];

// a photo as a decision names it: the file and its version (0 for the original)
export const decisionKey = (path: string, version?: number | null) => `${path}\u0000${version ?? 0}`;

export const SHOOT_TYPES = ["quick", "general", "portrait", "wildlife", "landscape"] as const;
export type CullGenre = (typeof SHOOT_TYPES)[number];
export const RATIOS: readonly DuplicateRatio[] = ["more", "moderate", "less"];
export const SUBJECT_FOCUS: readonly SubjectFocus[] = ["off", "rescue", "all"];

// how look-alikes are found, cheapest first: the picture's hash alone, capture time plus a coarse
// color layout, and capture time plus CLIP embeddings (needs the CLIP pack)
export const TIERS: readonly SimilarityMode[] = ["hash", "layout", "clip"];
export const DEFAULT_TIER: SimilarityMode = "layout";
// the tier a run is sent with: Very accurate needs the pack, so without it the run is the
// second tier (the remembered choice is kept for when the pack is installed)
export const effectiveTier = (mode: SimilarityMode | null, clipReady: boolean): SimilarityMode => {
  if (mode === null) return clipReady ? "clip" : DEFAULT_TIER;
  return mode === "clip" && !clipReady ? DEFAULT_TIER : mode;
};
// the CLIP step costs about 45 ms a photo that has no stored embedding yet (the cull keeps its own per file and
// reuses Smart search's); say so rounded up to 5 s, for `clipMissing` photos
export const CLIP_MS_PER_PHOTO = 45;
// which sentence the Very accurate button's hint is: nothing to wait for when every photo has an embedding, the
// time for the ones that do not, and the worst case (all of them) until the count is known
export const clipHintKey = (missing: number | null): string =>
  missing === null ? "cull.tier.clipHint" : missing === 0 ? "cull.tier.clipHintNone" : "cull.tier.clipHintSome";
export function clipExtra(count: number): { unit: "s" | "min"; n: number } {
  const sec = Math.max(5, Math.ceil((Math.max(0, count) * CLIP_MS_PER_PHOTO) / 1000 / 5) * 5);
  return sec < 60 ? { unit: "s", n: sec } : { unit: "min", n: Math.ceil(sec / 60) };
}

// the slider steps (1 to 7 stored, index 0 to 6 on the slider); the fourth is the default
export const STEP_COUNT = 7;
export const STEP_DEFAULT = 3;

// what the Culling card's options set, and what is remembered between runs. The first
// two say what to look for; at least one is always on
export type CullDefaults = {
  rejectBlurry: boolean; groupLookAlikes: boolean;
  // a separate check on the photos nothing else rejected: the main face has closed eyes
  rejectClosedEyes: boolean;
  // with it: also eyes that look shut in only one crop (someone looking down), at the cost of more open eyes rejected
  eyesDown: boolean;
  shootType: string; duplicateRatio: DuplicateRatio; highlightPercent: number;
  // the two sliders' positions, 1 to 7 (the steps' names are below)
  blurStep: number; lookAlikeStep: number; similarityMode: SimilarityMode | null;
  // how far the subject's own focus is looked at when blur is: not at all, in the photos the whole frame
  // would reject, or in every photo
  subjectFocus: SubjectFocus;
  // what Apply gives the highlights: a minimum rating (0 none) and a color label bit (0 none)
  highlightRating: number; highlightLabel: number;
  // what Apply gives look-alike sets: a hierarchical keyword per set and/or cycling color labels
  tagSets: boolean; colorSets: boolean;
};
// the planner's own defaults (cull_plan.rs)
export const DEFAULT_SETTINGS: CullDefaults = {
  rejectBlurry: true, groupLookAlikes: true, rejectClosedEyes: false, eyesDown: false,
  shootType: "general", duplicateRatio: "moderate", highlightPercent: 15, blurStep: STEP_DEFAULT + 1, lookAlikeStep: STEP_DEFAULT + 1,
  // null means the photographer has not chosen a tier for this shoot type
  similarityMode: null, subjectFocus: "rescue",
  highlightRating: 0, highlightLabel: 0, tagSets: false, colorSets: false,
};

export const GENRE_DEFAULTS: Record<CullGenre, CullDefaults> = {
  quick: { ...DEFAULT_SETTINGS, shootType: "quick", similarityMode: "layout", subjectFocus: "off" },
  general: DEFAULT_SETTINGS,
  portrait: {
    ...DEFAULT_SETTINGS,
    shootType: "portrait", blurStep: 4, subjectFocus: "all", rejectClosedEyes: true, eyesDown: false,
    duplicateRatio: "moderate", lookAlikeStep: 4, highlightPercent: 15,
  },
  wildlife: {
    ...DEFAULT_SETTINGS,
    shootType: "wildlife", blurStep: 5, subjectFocus: "all", rejectClosedEyes: false, eyesDown: false,
    duplicateRatio: "more", lookAlikeStep: 4, highlightPercent: 15,
  },
  landscape: {
    ...DEFAULT_SETTINGS,
    shootType: "landscape", blurStep: 2, subjectFocus: "off", rejectClosedEyes: false, eyesDown: false,
    duplicateRatio: "moderate", lookAlikeStep: 3, highlightPercent: 15,
  },
};

/** Normalize any stored shootType string to a known CullGenre (defaulting to "general"). */
export const genreOf = (v: Pick<CullDefaults, "shootType">): CullGenre =>
  (SHOOT_TYPES as readonly string[]).includes(v.shootType) ? v.shootType as CullGenre : "general";

/** Which genre-specific detection controls are shown and active for a genre. */
export function genreVisibility(genre: CullGenre): { subjectFocus: boolean; closedEyes: boolean } {
  switch (genre) {
    case "general":
    case "portrait":
      return { subjectFocus: true, closedEyes: true };
    case "wildlife":
      return { subjectFocus: true, closedEyes: false };
    case "landscape":
    case "quick":
      return { subjectFocus: false, closedEyes: false };
  }
}

// a stored value, kept to what the dialog could have set; anything else is the default
export function parseDefaults(raw: string | null | undefined, base: CullDefaults = DEFAULT_SETTINGS): CullDefaults {
  let v: Partial<Record<keyof CullDefaults, unknown>> = {};
  try { v = JSON.parse(raw ?? "null") ?? {}; } catch { /* the defaults */ }
  const num = (x: unknown, lo: number, hi: number, d: number) =>
    typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi ? x : d;
  const d = base;
  const out: CullDefaults = {
    rejectBlurry: typeof v.rejectBlurry === "boolean" ? v.rejectBlurry : d.rejectBlurry,
    groupLookAlikes: typeof v.groupLookAlikes === "boolean" ? v.groupLookAlikes : d.groupLookAlikes,
    rejectClosedEyes: typeof v.rejectClosedEyes === "boolean" ? v.rejectClosedEyes : d.rejectClosedEyes,
    eyesDown: typeof v.eyesDown === "boolean" ? v.eyesDown : d.eyesDown,
    shootType: (SHOOT_TYPES as readonly unknown[]).includes(v.shootType) ? v.shootType as string : d.shootType,
    duplicateRatio: (RATIOS as readonly unknown[]).includes(v.duplicateRatio) ? v.duplicateRatio as DuplicateRatio : d.duplicateRatio,
    highlightPercent: Math.round(num(v.highlightPercent, 0, 100, d.highlightPercent)),
    blurStep: Math.round(num(v.blurStep, 1, STEP_COUNT, d.blurStep)),
    lookAlikeStep: Math.round(num(v.lookAlikeStep, 1, STEP_COUNT, d.lookAlikeStep)),
    similarityMode: (TIERS as readonly unknown[]).includes(v.similarityMode) ? v.similarityMode as SimilarityMode : d.similarityMode,
    subjectFocus: (SUBJECT_FOCUS as readonly unknown[]).includes(v.subjectFocus) ? v.subjectFocus as SubjectFocus : d.subjectFocus,
    highlightRating: Math.round(num(v.highlightRating, 0, 5, 0)),
    highlightLabel: [0, 1, 2, 4, 8, 16].includes(v.highlightLabel as number) ? v.highlightLabel as number : 0,
    tagSets: typeof v.tagSets === "boolean" ? v.tagSets : false,
    colorSets: typeof v.colorSets === "boolean" ? v.colorSets : false,
  };
  // a stored cull that looked for nothing is the full cull
  if (!out.rejectBlurry && !out.groupLookAlikes) { out.rejectBlurry = true; out.groupLookAlikes = true; }
  return out;
}

// where Auto Cull is opened from (a run always looks for both)
export type CullPreset = "blur" | "duplicates" | "both";
// what one run sends: it always rejects blurry photos and groups look-alikes,
// and strips detections that are hidden in the active genre
export const runSettings = (v: CullDefaults, clipReady = false): CullSettings => {
  const genre = genreOf(v);
  const vis = genreVisibility(genre);
  return toSettings({
    ...v,
    rejectBlurry: true,
    groupLookAlikes: true,
    ...(genre === "quick" ? { similarityMode: "layout" as const } : {}),
    ...(!vis.closedEyes ? { rejectClosedEyes: false, eyesDown: false } : {}),
    ...(!vis.subjectFocus ? { subjectFocus: "off" as SubjectFocus } : {}),
  }, clipReady);
};

// the photos a run would look at, as the card shows and sends them
export type CullAsk = {
  items: CullScopeItem[]; selected: boolean; pairs: number; label: string; key: string;
  earlier: number | null;      // the folder's last cull, which a run replaces
  carryFrom: number | null;    // the same, when it has changes of the user's to keep: the card says so
};

// what a run sends: the planner's settings
export const toSettings = (v: CullDefaults, clipReady = false): CullSettings => ({
  shootType: v.shootType, duplicateRatio: v.duplicateRatio, highlightPercent: v.highlightPercent,
  blurStep: v.blurStep, lookAlikeStep: v.lookAlikeStep,
  similarityMode: effectiveTier(v.similarityMode, clipReady),
  groupLookAlikes: v.groupLookAlikes, rejectBlurry: v.rejectBlurry, subjectFocus: v.subjectFocus, rejectClosedEyes: v.rejectClosedEyes, eyesDown: v.rejectClosedEyes && v.eyesDown,
});

// the photos a cull runs over: the selection when two or more photos are
// selected (one selected photo is only the grid's cursor, and a single photo
// has nothing to compare), else everything listed. Immich-only results stay out.
// A stack's head is measured, and its local companions share the decision as
// backing targets. A selected companion stands for the stack.
export function scopeFor(
  shown: ImageEntry[], selection: Set<number>, partners: Map<number, ImageEntry[]>,
  pairs: Map<number, ImageEntry[]> = new Map(), all: ImageEntry[] = shown,
): { items: CullScopeItem[]; selected: boolean; pairs: number } {
  const companions = new Map<number, ImageEntry[]>();
  for (const m of [pairs, partners]) {
    for (const [head, list] of m) {
      const have = companions.get(head) ?? [];
      companions.set(head, [...have, ...list.filter((c) => !have.some((h) => h.imgid === c.imgid))]);
    }
  }
  const headOf = new Map<number, number>();
  for (const [head, list] of companions) for (const c of list) headOf.set(c.imgid, head);
  const byId = new Map(shown.concat(all).map((i) => [i.imgid, i]));
  const asHead = (i: ImageEntry) => byId.get(headOf.get(i.imgid) ?? i.imgid) ?? i;
  const unique = (list: ImageEntry[]) => {
    const seen = new Set<number>();
    return list.filter((i) => !seen.has(i.imgid) && !!seen.add(i.imgid));
  };
  const local = unique(shown.filter((i) => !i.remote).map(asHead).filter((i) => !i.remote));
  const picked = unique(shown.filter((i) => !i.remote && selection.has(i.imgid)).map(asHead).filter((i) => !i.remote));
  const chosen = picked.length > 1;
  const items = (chosen ? picked : local).map((i) => {
    const members = (companions.get(i.imgid) ?? []).filter((p) => !p.remote);
    const backing = members.map((p) => ({ path: p.path, version: p.version ?? 0 }));
    const starred = [i, ...members].some((p) => p.rating > 0);
    return { path: i.path, version: i.version ?? 0, ...(backing.length ? { backing } : {}), ...(starred ? { starred } : {}) };
  });
  return { selected: chosen, items, pairs: items.filter((i) => i.backing).length };
}

// the photos a new cull is run over: every photo listed, never what the review in progress shows. While a plan is
// reviewed `shown` is its arrangement (a Show list's photos, folded rejects left out), so a run would measure that
// subset; `listed` is the list before the arrangement
export const scopeSource = <T,>(shown: T[], listed: T[] | null | undefined): T[] => listed ?? shown;

export const scopeOf = (label: string, items: CullScopeItem[], key = ""): CullScope => ({ label, key, items });

// which scope a run is over, for the store (a label is only a name: two folders can share one, and the label of a
// selection changes with the language): a folder is its path; a selection or a list is its photos
export function scopeKey(dir: string | null, selected: boolean, items: readonly CullScopeItem[]): string {
  if (dir && !selected) return `folder:${dir.replace(/[\\/]+$/, "")}`;
  let h = 0x811c9dc5;   // FNV-1a over the sorted paths
  for (const p of items.map((i) => i.path).sort()) {
    for (let k = 0; k < p.length; k++) h = Math.imul(h ^ p.charCodeAt(k), 0x01000193) >>> 0;
    h = Math.imul(h ^ 0x0a, 0x01000193) >>> 0;
  }
  return `set:${h.toString(16)}:${items.length}`;
}

// how the decision reads: an override that flipped the verdict is its own reason
export type ReasonKey = "starred" | "unique" | "bestInGroup" | "keptInGroup" | "blurry" | "closedEyes" | "duplicateOf" | "keepOverride" | "rejectOverride";
export function reasonOf(d: CullDecision): ReasonKey {
  if (d.finalStatus && d.finalStatus !== d.proposed) return d.finalStatus === "keep" ? "keepOverride" : "rejectOverride";
  return d.reason;
}

export function inChip(d: CullDecision, chip: CullChip): boolean {
  switch (chip) {
    case "all": return true;
    case "keep": return d.status !== "reject";
    case "highlights": return d.highlight && d.status === "keep";
    case "blurry": return d.reason === "blurry";
    case "closedEyes": return d.reason === "closedEyes";
    case "duplicateOf": return d.reason === "duplicateOf";
    case "duplicates": return d.group !== null;
    case "rejected": return d.status === "reject";
  }
}

export function chipCounts(ds: CullDecision[]): Record<CullChip, number> {
  const n = Object.fromEntries(CHIPS.map((c) => [c, 0])) as Record<CullChip, number>;
  n.all = ds.length;
  for (const d of ds) for (const c of CHIPS) if (c !== "all" && inChip(d, c)) n[c]++;
  return n;
}

// the rows a plan shows, decided from the settings it was made with so the list
// does not change while it is reviewed: Blurry only when blur was looked for,
// the two duplicate rows only when look-alikes were grouped
export function chipsFor(s: Pick<CullSettings, "rejectBlurry" | "groupLookAlikes"> & { rejectClosedEyes?: boolean }): CullChip[] {
  return CHIPS.filter((c) => (c !== "blurry" || s.rejectBlurry !== false) && (c !== "closedEyes" || s.rejectClosedEyes === true)
    && ((c !== "duplicateOf" && c !== "duplicates") || s.groupLookAlikes !== false));
}

// the rows the review bar's Show list draws: the plan's rows without the look-alike sets row
export const showRowsFor = (s: Pick<CullSettings, "rejectBlurry" | "groupLookAlikes"> & { rejectClosedEyes?: boolean }): CullChip[] =>
  chipsFor(s).filter((c) => c !== "duplicates");

// the row an arrow key, Home or End moves to: the next one with photos in it
// (All is always usable), staying at the end of the list
export function nextChip<T extends string>(shown: T[], counts: Record<T, number>, from: T, key: string): T {
  const usable = shown.filter((c) => c === "all" || counts[c] > 0);
  const at = usable.indexOf(from);
  if (key === "Home") return usable[0] ?? from;
  if (key === "End") return usable[usable.length - 1] ?? from;
  const by = key === "ArrowDown" || key === "ArrowRight" ? 1 : key === "ArrowUp" || key === "ArrowLeft" ? -1 : 0;
  if (!by) return from;
  if (at < 0) { // the selected row has no photos: step to the nearest usable one in that direction
    const here = shown.indexOf(from);
    const hit = by > 0 ? usable.find((c) => shown.indexOf(c) > here) : [...usable].reverse().find((c) => shown.indexOf(c) < here);
    return hit ?? from;
  }
  return usable[Math.min(usable.length - 1, Math.max(0, at + by))];
}

export type Badge = "best" | "keep" | "reject";
export const badgeOf = (d: CullDecision): Badge => d.status === "reject" ? "reject" : d.best ? "best" : "keep";

export function byKey(plan: CullPlan | null): Map<string, CullDecision> {
  return new Map((plan?.decisions ?? []).map((d) => [decisionKey(d.path, d.version), d]));
}

// the grid in review: the chip's photos only, a set's photos together with its
// best frame first, others where they were. A photo the cull did not see (added
// since) is kept only under All
export function reviewOrder<T extends { path: string; version?: number }>(
  shown: T[], decisions: Map<string, CullDecision>, chip: CullChip,
): T[] {
  const seen = shown.map((i) => ({ i, d: decisions.get(decisionKey(i.path, i.version)) }));
  const kept = seen.filter(({ d }) => (d ? inChip(d, chip) : chip === "all"));
  const firstAt = new Map<number, number>();
  kept.forEach(({ d }, n) => { if (d?.group != null && !firstAt.has(d.group)) firstAt.set(d.group, n); });
  const place = (n: number, d?: CullDecision) => (d?.group != null ? firstAt.get(d.group)! : n);
  return kept.map((x, n) => ({ ...x, n, p: place(n, x.d) }))
    .sort((a, b) => a.p - b.p || (a.d?.group != null ? (a.d.best === b.d?.best ? a.n - b.n : a.d.best ? -1 : 1) : a.n - b.n))
    .map(({ i }) => i);
}

// whether Apply has anything to do: rejects to flag, or a rating or label for the highlights
export const canApply = (rejects: number, rating: number, label: number, applied: boolean) =>
  !applied && (rejects > 0 || rating > 0 || label > 0);

// a number the setup dialog shows and sends: clamped, whole
// Blur and look-alikes are chosen from seven named steps, never numbers. The backend takes the
// step (1 to 7) and keeps the numbers behind it (the crispness limits in cull_measure.rs, the
// score limits and time ceilings in cull_group.rs), so a retuned step needs no change here.
// Index 3, the fourth step, is the default of each.
export const BLUR_NAMES = ["onlyWorst", "lenient", "fairlyLenient", "balanced", "fairlyStrict", "strict", "veryStrict"] as const;
export const SIMILARITY_NAMES = ["nearlyIdentical", "verySimilar", "quiteSimilar", "similar", "somewhatSimilar", "roughlySimilar", "looselyAlike"] as const;

// The look-alike slider runs the other way from the list above: Loosely alike at the left, Nearly
// identical only at the right, so moving right is stricter, as on the Blur slider. The stored step
// keeps the list's order (1 is the strictest, as in the backend's table); only the slider flips,
// through this one mapping, which is its own inverse.
export const flipStep = (i: number) => STEP_COUNT - 1 - i;
export const SIMILARITY_DISPLAY_NAMES = [...SIMILARITY_NAMES].reverse() as readonly (typeof SIMILARITY_NAMES)[number][];

// a stored step (1 to 7) as the slider's index (0 to 6), and back
export const stepIndex = (step: number) => Math.min(STEP_COUNT, Math.max(1, Math.round(step))) - 1;
export const stepValue = (index: number) => index + 1;

// what the review says about how a plan grouped: the tier that ran, whether it is not the one
// asked for (the CLIP pack was missing) and how many photos were compared by their look alone
// for want of a capture time. A session saved before the run recorded it reads its settings.
export type GroupingNote = { used: SimilarityMode; fellBack: boolean; requested: SimilarityMode; untimed: number };
export function groupingNote(s: CullSession): GroupingNote | null {
  if (s.settings.groupLookAlikes === false) return null;
  const used = s.grouping?.used ?? s.settings.similarityMode ?? DEFAULT_TIER;
  const requested = s.grouping?.requested ?? used;
  return { used, requested, fellBack: used !== requested, untimed: used === "hash" ? 0 : s.grouping?.untimed ?? 0 };
}

export const clampPercent = (n: number) => Math.min(100, Math.max(0, Math.round(Number.isFinite(n) ? n : 0)));

// the status slot beside the card's Auto Cull heading: nothing while idle
export type CardStatus = { kind: "none" } | { kind: "running" } | { kind: "review"; n: number } | { kind: "applied" };
// how far a running cull is, as the card and the grid's pill show it
// `eyes` is when the closed-eyes pass began (set from its first progress event): that pass counts the photos the plan
// keeps, so it starts a new progress history. Each mark records the time and completed count.
export type PaceMark = [number, number];
export type CullProgress = { job: number; done: number; total: number; grouping: boolean; startedAt: number; stopping: boolean; eyes?: number; marks?: PaceMark[] };
export type RunView = { phase: "starting" | "measuring" | "eyes" | "grouping"; done: number; total: number; fraction: number; leftSec: number | null };

// The time left is the recent pace, not the run's average: photos measured before (kept in the analysis cache) arrive
// at once and would make every later photo look as quick, and a slow stretch (a network drive) would be hidden by
// a fast start. It needs `PACE_MIN_SPAN` seconds of the window to be worth saying, and is left out when nothing
// was measured in the window, rather than promising a time.
export const PACE_WINDOW_MS = 30000;
const PACE_MIN_SPAN = 8;
export function addMark(marks: PaceMark[] | undefined, t: number, done: number): PaceMark[] {
  const last = marks?.[marks.length - 1];
  const next = marks ?? [];
  const updated: PaceMark[] = last?.[1] === done ? next : [...next, [t, done]];
  return updated.filter(([at]) => t - at <= PACE_WINDOW_MS).slice(-400);
}

// `leftSec` needs a few measured photos to be worth saying; grouping is a short
// last step with no count, shown as a full bar
export function runView(p: CullProgress, now: number): RunView {
  const total = Math.max(0, p.total), done = Math.min(Math.max(0, p.done), total);
  if (p.grouping) return { phase: "grouping", done: total, total, fraction: 1, leftSec: null };
  const phase = p.eyes !== undefined ? "eyes" : done === 0 ? "starting" : "measuring";
  const elapsed = Math.max(0, now - (p.eyes ?? p.startedAt)) / 1000;
  let leftSec: number | null = null;
  if (done >= 3 && done < total) {
    const recent = (p.marks ?? []).filter(([at]) => now - at <= PACE_WINDOW_MS);
    if (p.marks === undefined) {
      leftSec = elapsed >= 2 ? Math.round((elapsed / done) * (total - done)) : null;
    } else if (recent.length > 0) {
      const [from, base] = recent[0];
      const span = (now - from) / 1000, gained = done - base;
      if (span >= PACE_MIN_SPAN && gained > 0) leftSec = Math.round(((total - done) * span) / gained);
    }
  }
  return { phase, done, total, fraction: total ? done / total : 0, leftSec };
}

// an Apply or Undo under way: `cull-apply-progress` events fill it. The stage's
// clock restarts when the backend moves from getting photos ready to writing
export type ApplyKind = "apply" | "undo";
export type ApplyStage = "prepare" | "write";
export type ApplyProgress = { session: number; kind: ApplyKind; stage: ApplyStage; done: number; total: number; stageStartedAt: number };
export type ApplyEvent = { session: number; kind: ApplyKind; stage: ApplyStage; done: number; total: number };
export type ApplyView = {
  count: string; name: string;   // locale keys: with "{done} of {total}", and the stage's name alone
  done: number; total: number; fraction: number; leftSec: number | null;
};

export const applyStart = (session: number, kind: ApplyKind, now: number): ApplyProgress =>
  ({ session, kind, stage: "prepare", done: 0, total: 0, stageStartedAt: now });

// an event for another session, or one that arrives after the run ended, changes nothing
export function applyNext(p: ApplyProgress | null, e: ApplyEvent, now: number): ApplyProgress | null {
  if (!p || p.session !== e.session || p.kind !== e.kind) return p;
  return { ...p, stage: e.stage, done: e.done, total: e.total, stageStartedAt: e.stage === p.stage ? p.stageStartedAt : now };
}

// the line, the bar and the time left; the time needs a few photos and two
// seconds of the stage to be worth saying
export function applyView(p: ApplyProgress, now: number): ApplyView {
  const total = Math.max(0, p.total), done = Math.min(Math.max(0, p.done), total);
  const elapsed = Math.max(0, now - p.stageStartedAt) / 1000;
  const leftSec = done >= 3 && done < total && elapsed >= 2 ? Math.round((elapsed / done) * (total - done)) : null;
  return {
    count: p.stage === "prepare" ? "cull.apply.preparing" : p.kind === "undo" ? "cull.apply.undoing" : "cull.apply.applying",
    name: p.stage === "prepare" ? "cull.apply.stagePreparing" : p.kind === "undo" ? "cull.apply.stageUndoing" : "cull.apply.stageApplying",
    done, total, fraction: total ? done / total : 0, leftSec,
  };
}

// how a run ended, as the card's note and the grid's pill keep saying it until it is dismissed
export type FinishKind = "done" | "stopped" | "failed";
export type Finish = { kind: FinishKind; text: string; kept: number; rejected: number; stamp: number };
export function finishOf(kind: FinishKind, text: string, plan: CullPlan | null, stamp: number): Finish {
  const s = kind === "done" ? plan?.session : null;
  return { kind, text, kept: s?.keepCount ?? 0, rejected: s?.rejectCount ?? 0, stamp };
}
// only a finished run has a review to open
export const canReview = (f: Finish) => f.kind === "done";
// what ends a result: dismissing it, opening the review, the next run, or the review closing
export type FinishEvent = "dismiss" | "review" | "start" | "plan-closed";
export function finishAfter(f: Finish | null, event: FinishEvent): Finish | null {
  if (!f) return null;
  if (event === "plan-closed") return f.kind === "done" ? null : f;   // a stop or a failure has no review to lose
  return null;
}
export function statusOf(running: boolean, plan: CullPlan | null): CardStatus {
  if (running) return { kind: "running" };
  if (!plan) return { kind: "none" };
  return plan.session.state === "applied" ? { kind: "applied" } : { kind: "review", n: plan.session.rejectCount };
}

// whether the panel's visible options differ from the active genre's defaults
export const optionsChanged = (v: CullDefaults): boolean => {
  const genre = genreOf(v);
  const d = GENRE_DEFAULTS[genre];
  const vis = genreVisibility(genre);
  return (Object.keys(d) as (keyof CullDefaults)[]).some((k) => {
    if (k === "shootType" || k === "highlightRating" || k === "highlightLabel" || k === "tagSets" || k === "colorSets") return false;
    if (!vis.subjectFocus && k === "subjectFocus") return false;
    if (!vis.closedEyes && (k === "rejectClosedEyes" || k === "eyesDown")) return false;
    return v[k] !== d[k];
  });
};

// Reset in the Culling card: something to clear (a plan, the run's note or changed options), and no run going
export const canReset = (running: boolean, plan: unknown, notice: unknown, changed: boolean): boolean =>
  !running && (!!plan || !!notice || changed);

// what Reset would lose: the user's own changes to the shown cull (edits and sets marked reviewed)
export const changesToLose = (s: { editCount?: number; reviewedCount?: number } | null | undefined): number =>
  s ? (s.editCount ?? 0) + (s.reviewedCount ?? 0) : 0;

// the earlier cull a reopened folder gets back: the newest session (they come newest first) made over this
// folder, by its scope key; one from before the key is found by its name
export function restorable(sessions: CullSession[], folder: string): CullSession | null {
  const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  const key = scopeKey(folder, false, []);
  return sessions.find((s) => s.scopeKey === key) ?? sessions.find((s) => !s.scopeKey && s.scopeLabel === name) ?? null;
}

// ---------------------------------------------------------------------------
// The culls not applied yet (the card's "Unfinished culls" and the folder tree's rings)

export const UNFINISHED_SHOWN = 4;
// a folder as a `folder:` key names it: without trailing separators
export const folderKeyPath = (p: string): string => p.replace(/[\\/]+$/, "");

// how far a cull got, counting sets only (the Blurry photos check is not on disk, so it must not make a finished
// cull look unfinished); `share` is the bar's and the ring's, null for no bar
export type UnfinishedState = "ready" | "new" | "sets" | "progress";
export function unfinishedState(c: Pick<CullUnfinished, "setCount" | "reviewedCount" | "editCount">): { state: UnfinishedState; share: number | null } {
  if (c.setCount > 0 && c.reviewedCount >= c.setCount) return { state: "ready", share: 1 };
  if (c.reviewedCount === 0 && c.editCount === 0) return { state: "new", share: null };
  if (c.setCount === 0) return { state: "progress", share: null };
  return { state: "sets", share: c.reviewedCount / c.setCount };
}

// the rows as listed: the shown folder's own cull first, so it is never behind "Show all"; the rest newest first, as they come
export function orderUnfinished<T extends Pick<CullUnfinished, "id" | "key">>(list: readonly T[], folder: string | null): { rows: T[]; current: number | null } {
  const own = folder === null ? undefined : list.find((c) => c.key === `folder:${folderKeyPath(folder)}`);
  return own ? { rows: [own, ...list.filter((c) => c !== own)], current: own.id } : { rows: [...list], current: null };
}
// folded, only the shown folder's own cull stays: its Resume is not hidden
export const shownUnfinished = <T extends { id: number }>(rows: readonly T[], all: boolean, open = true, current: number | null = null): readonly T[] =>
  !open ? rows.filter((r) => r.id === current) : all ? rows : rows.slice(0, UNFINISHED_SHOWN);

// whether a cull's photos can all be shown by opening its folder: a folder's cull always; a selection's when they are
// all directly in one folder, or below it with Include Subfolders on and the folder in the library
export function canOpenCull(c: Pick<CullUnfinished, "key" | "folder" | "nested">, includeSub: boolean, roots: readonly string[]): boolean {
  if (c.folder === null) return false;
  if (c.key.startsWith("folder:") || !c.nested) return true;
  const folder = folderKeyPath(c.folder);
  return includeSub && roots.some((r) => {
    const root = folderKeyPath(r);
    return folder === root || (folder.startsWith(root) && /[\\/]/.test(folder.charAt(root.length)));
  });
}

// the folder tree's rings: each folder whose own cull is unfinished, its newest one
export function unfinishedRings<T extends Pick<CullUnfinished, "key">>(list: readonly T[]): Map<string, T> {
  const rings = new Map<string, T>();
  for (const c of list) {
    if (!c.key.startsWith("folder:")) continue;
    const folder = folderKeyPath(c.key.slice("folder:".length));
    if (!rings.has(folder)) rings.set(folder, c);
  }
  return rings;
}
export const ringOf = <T>(rings: ReadonlyMap<string, T>, path: string): T | undefined => rings.get(folderKeyPath(path));

// whole local calendar days from `at` to `now` (both ms)
export function daysAgo(at: number, now: number): number {
  const day = (ms: number) => { const d = new Date(ms); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  return Math.round((day(now) - day(at)) / 86_400_000);
}

// whether a plan's photos are all in `folder`: a label is only a name, so two
// folders called alike do not swap plans
// (paths.ts's `within`, written out so node tests can load this file alone)
export function planIsOf(plan: CullPlan, folder: string): boolean {
  const base = folder.replace(/[\\/]+$/, "");
  const inside = (p: string) => p.startsWith(base) && /[\\/]/.test(p.charAt(base.length));
  return plan.decisions.length > 0 && plan.decisions.every((d) => inside(d.path));
}

// what the grid shows: a folder, an Immich album, or the photos of a statistic. A finished cull opens its
// review only over the place it was started from; elsewhere it waits in the card's Unfinished culls
export type CullPlace = { folder: string | null; immich: unknown; stats: unknown };
export const samePlace = (a: CullPlace, b: CullPlace): boolean =>
  a.folder === b.folder && a.immich === b.immich && a.stats === b.stats;

// ---------------------------------------------------------------------------
// Review by set. The same photos in a second arrangement: every set of look-alikes is a section
// (its best frame first, then the other keepers, then its rejects folded to one summary line),
// followed by the photos in no set. Everything here is pure; the grid draws it (Filmstrip.tsx,
// CullGroups.tsx). The design is notes/autocull-upstream-ux-spec-v4-grouped-review.md.

// Folder order is the grid as it always was; By set is the sectioned grid
export type CullView = "set" | "folder";
export const CULL_VIEW_KEY = "immage.cullView";
// Folder order unless By set was chosen: a finished run leaves the grid as it was, and the review bar offers the sets
export const parseView = (raw: string | null | undefined): CullView => (raw === "set" ? "set" : "folder");

// a plan has sets to show when look-alikes were grouped and at least one was found
export const hasSets = (plan: CullPlan | null): boolean =>
  !!plan && plan.session.settings.groupLookAlikes !== false && plan.decisions.some((d) => d.group !== null);
// the arrangement in use: By set only when the plan has sets, whatever was asked for
export const viewFor = (asked: CullView, plan: CullPlan | null): CullView => (asked === "set" && hasSets(plan) ? "set" : "folder");

type Item = { imgid: number; path: string; version?: number };

export type SetBuckets<T> = {
  group: number; best: T[]; kept: T[]; dups: T[]; blurry: T[]; eyes: T[];
  firstAt: number;          // where its first photo is in the list given: sets go in folder order
  hasKeeper: boolean;       // in the whole plan, whatever the Show list hides
};
export type Sections<T> = {
  sets: SetBuckets<T>[];    // in folder order of their first frame
  singles: T[];             // in no set, kept
  blurrySingles: T[];       // in no set, rejected
  eyesSingles: T[];         // in no set, rejected for closed eyes
  added: T[];               // the cull did not see these (added since)
};

// the one bucket rule. A photo goes where its verdict puts it, then by its reason: a kept frame is
// the set's Best or a keeper; a rejected one a duplicate (a duplicate of a better frame, or the
// user's own reject) or blurry. Set membership wins: a blurry frame of a set stays in its set.
// `chip` is the Show list: what it does not show is not bucketed
export function setsOf<T extends Item>(items: readonly T[], decisions: Map<string, CullDecision>, chip: CullChip = "all"): Sections<T> {
  const sets = new Map<number, SetBuckets<T>>();
  const keepers = new Set<number>();
  const out: Sections<T> = { sets: [], singles: [], blurrySingles: [], eyesSingles: [], added: [] };
  items.forEach((i, at) => {
    const d = decisions.get(decisionKey(i.path, i.version));
    if (!d) { if (chip === "all") out.added.push(i); return; }
    if (d.group !== null && d.status === "keep") keepers.add(d.group);
    if (!inChip(d, chip)) return;
    if (d.group === null) { (d.status === "reject" ? (d.reason === "closedEyes" ? out.eyesSingles : out.blurrySingles) : out.singles).push(i); return; }
    let s = sets.get(d.group);
    if (!s) sets.set(d.group, s = { group: d.group, best: [], kept: [], dups: [], blurry: [], eyes: [], firstAt: at, hasKeeper: false });
    if (d.status === "keep") (d.best ? s.best : s.kept).push(i);
    else (d.reason === "blurry" ? s.blurry : d.reason === "closedEyes" ? s.eyes : s.dups).push(i);
  });
  out.sets = [...sets.values()].sort((a, b) => a.firstAt - b.firstAt);
  for (const s of out.sets) s.hasKeeper = keepers.has(s.group);
  return out;
}

export type SectionCounts = { photos: number; best: number; kept: number; rejected: number; highlights: number; dups: number; blurry: number; eyes: number };
export function sectionSummary<T extends Item>(s: Pick<SetBuckets<T>, "best" | "kept" | "dups" | "blurry" | "eyes">, decisions: Map<string, CullDecision>): SectionCounts {
  const keep = [...s.best, ...s.kept];
  return {
    photos: keep.length + s.dups.length + s.blurry.length + s.eyes.length, best: s.best.length, kept: s.kept.length,
    rejected: s.dups.length + s.blurry.length + s.eyes.length, dups: s.dups.length, blurry: s.blurry.length, eyes: s.eyes.length,
    highlights: keep.filter((i) => decisions.get(decisionKey(i.path, i.version))?.highlight).length,
  };
}

// the sizes of what is not a photo, in CSS pixels; constant, so no text can move the grid
export const BAND_HEIGHT = { header: 44, label: 28, join: 36 } as const;

export type HeaderId = "sets" | "todo" | "done" | "set" | "singles" | "blurrySingles" | "eyesSingles";
export type LabelId = "dups" | "blurry" | "eyes" | "highlights" | "others" | "added";
export type SetTag = "merged" | "split" | "large" | "limits";
// a set with this many photos or more is a "Large set"
export const LARGE_SET = 10;
export type Row =
  | { kind: "cards"; key: string; cards: { header: SetHeader; image: number; ids: number[] }[] }
  | { kind: "header"; key: string; id: HeaderId; level: 1 | 2; h: number; set?: number; counts: SectionCounts; sets?: number;
      collapsed: boolean; collapsible: boolean; noKeeper: boolean;
      // a set's review: the number it is called by (its rank by first frame), whether the user marked it
      // reviewed, how many of its photos differ from the proposal, its tags and its keep limits
      number?: number; reviewed: boolean; edited: number; tags: SetTag[]; limits: { min: number | null; max: number | null } | null;
      // a set's capture times, wall-clock seconds, from the photos that have one (never a guess); null when none does
      span?: Span | null;
      // a set's rejects, folded or open, on the header's own line
      rejects?: { key: string; open: boolean; ids: number[] };
      // a folded section's first photos, drawn small on its header
      peek?: number[] }
  | { kind: "label"; key: string; id: LabelId; h: number }
  // the merge band between two adjacent set headers
  | { kind: "join"; key: string; a: number; b: number; h: number }
  // a provisional scene of a run still measuring (arrangeProvisional): never a set, no decisions
  | { kind: "scene"; key: string; n: number; count: number; span: Span | null; untimed: boolean; h: number }
  // `tile` is the placeholder cell at the end of the run for rejects folded away (or, open, to fold them):
  // it takes a normal cell slot, so a run with one is a cell longer; `toggle` is the collapse key it flips
  | { kind: "photos"; key: string; ids: number[]; dim: boolean; set?: number; tile?: RejectTile };
export type SetHeader = Extract<Row, { kind: "header" }>;
export type RejectTile = { toggle: string; open: boolean; count: number; set?: number };
// a photo's capture time as the page has it (EXIF "YYYY:MM:DD HH:MM:SS"), in wall-clock seconds: no zone is
// known, so none is applied. A file time or a zero date is not a capture time
export function exifSeconds(raw: string | null | undefined): number | null {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw ?? "");
  if (!m || +m[1] < 1900 || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000;
}
export type Span = { from: number; to: number };
// the first and last capture time of the photos that have one
export function spanOf(times: readonly (number | null)[]): Span | null {
  const known = times.filter((x): x is number => x !== null);
  return known.length ? { from: Math.min(...known), to: Math.max(...known) } : null;
}
// a set shows a range only when it spans more than a few seconds; else its first time alone
export const SPAN_RANGE_SECONDS = 3;
export const spanIsRange = (s: Span) => s.to - s.from >= SPAN_RANGE_SECONDS;

// a row the keyboard stops on (a button), as against a plain heading or label
export const isStop = (r: Row) => r.kind === "cards" || (r.kind === "photos" && r.ids.length > 0) || (r.kind === "header" && r.collapsible);

// what a Show list row that is about rejects asks for: their rows open, not folded behind a button
const OPENS_REJECTS: readonly CullChip[] = ["rejected", "blurry", "closedEyes", "duplicateOf"];

// the collapse state a new plan starts with: every set's rejects folded (except a set with no
// keeper, which would be a header over nothing) and the blurry singles
export function defaultCollapsed(decisions: Iterable<CullDecision>): Set<string> {
  const out = new Set<string>(["sec:blurry", "sec:eyes"]);
  const keeper = new Set<number>(), seen = new Set<number>();
  for (const d of decisions) {
    if (d.group === null) continue;
    seen.add(d.group);
    if (d.status === "keep") keeper.add(d.group);
  }
  for (const g of seen) if (keeper.has(g)) out.add(`rej:${g}`);
  return out;
}
export function toggleCollapsed(collapsed: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(collapsed);
  if (!next.delete(key)) next.add(key);
  return next;
}
// every set folded to its header, or every set open (the Sets heading's one button)
export const allSetsCollapsed = (blocks: readonly Row[]) =>
  blocks.some((r) => r.kind === "header" && r.id === "set") && blocks.every((r) => r.kind !== "header" || r.id !== "set" || r.collapsed);
export function setAll(collapsed: ReadonlySet<string>, groups: readonly number[], fold: boolean): Set<string> {
  const next = new Set(collapsed);
  for (const g of groups) { if (fold) next.add(`set:${g}`); else next.delete(`set:${g}`); }
  return next;
}

// what the review adds to an arrangement: which set is open (its frames' rings) and the sets' own records. `numbers` are the
// display numbers (setNumbers). `sections` (arrangeCompact only, until the cull is applied) splits the sets into To review and
// Reviewed; it says whether the blurry and the closed-eyes photos in no set were checked, which puts them in one or the other
export type ReviewArg = {
  open: number | null;
  sets: ReadonlyMap<number, CullSet>;
  numbers?: ReadonlyMap<number, number>;
  sections?: { blurChecked: boolean; eyesChecked: boolean };
};
export const REVIEW_NONE: ReviewArg = { open: null, sets: new Map() };
// the sections a review starts with folded: the user's work is in To review
export const SECTIONS_FOLDED: readonly string[] = ["sec:done", "sec:singles"];
export const SECTIONS: readonly string[] = ["sec:todo", ...SECTIONS_FOLDED];
// a click on a section's header folds or opens that section only, in Focus mode too: a photo is compared with, and dragged to,
// the sets of another section (#168). Alt opens one alone, or folds it when it is alone already
export function toggleSection(collapsed: ReadonlySet<string>, key: string, alt: boolean): Set<string> {
  if (!alt) return toggleCollapsed(collapsed, key);
  const isOpen = !collapsed.has(key);
  const others = SECTIONS.filter((s) => s !== key), alone = isOpen && others.every((s) => collapsed.has(s));
  const next = new Set([...collapsed, ...others]);
  if (alone) next.add(key); else next.delete(key);
  return next;
}
export const sectionOf = (reviewed: boolean) => (reviewed ? "sec:done" : "sec:todo");

// a frame's place in time: when it was taken, else when the file was written; ties by path then version
// (the backend's order, cull_review.rs `frame_key`)
export const frameKey = (d: Pick<CullDecision, "captured" | "fileModifiedMs" | "path" | "version">): [number, string, number] =>
  [d.captured ?? Math.floor(d.fileModifiedMs / 1000), d.path, d.version];
export function compareFrameKeys(a: CullDecision, b: CullDecision): number {
  const x = frameKey(a), y = frameKey(b);
  return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2];
}

// the arrangement before it is cut into lines: bands and whole runs of photos. Photos in a folded
// row are not in it, so what it lists is what is on screen
export function arrange<T extends Item>(items: readonly T[], decisions: Map<string, CullDecision>, chip: CullChip,
                                        collapsed: ReadonlySet<string>, time?: (i: T) => number | null, review?: ReviewArg): Row[] {
  const s = setsOf(items, decisions, chip);
  const idsOf = (list: T[]) => list.map((i) => i.imgid);
  const forced = OPENS_REJECTS.includes(chip);
  const zero: SectionCounts = { photos: 0, best: 0, kept: 0, rejected: 0, highlights: 0, dups: 0, blurry: 0, eyes: 0 };
  const out: Row[] = [];
  const plain = { reviewed: false, edited: 0, tags: [] as SetTag[], limits: null };
  const wanted = s.sets;
  const numbers = review ? (review.numbers ?? setNumbers([...decisions.values()])) : null;
  if (wanted.length) {
    const all = wanted.map((x) => sectionSummary(x, decisions));
    const total = { ...zero, photos: all.reduce((n, c) => n + c.photos, 0) };
    out.push({ kind: "header", key: "sec:sets", id: "sets", level: 1, h: BAND_HEIGHT.header, counts: total, sets: wanted.length,
      collapsed: false, collapsible: false, noKeeper: false, ...plain });
    wanted.forEach((x, n) => {
      const counts = all[n], key = `set:${x.group}`, folded = collapsed.has(key);
      const open = !!counts.rejected && (forced || !collapsed.has(`rej:${x.group}`));
      const rec = review?.sets.get(x.group);
      const tags: SetTag[] = [];
      if (rec?.origin === "merged") tags.push("merged");
      if (rec?.origin === "split") tags.push("split");
      if (counts.photos >= LARGE_SET) tags.push("large");
      const limits = rec && (rec.min !== null || rec.max !== null) ? { min: rec.min, max: rec.max } : null;
      if (limits) tags.push("limits");
      const span = time ? spanOf([...x.best, ...x.kept, ...x.dups, ...x.blurry, ...x.eyes].map(time)) : null;
      // a previous set of the list gets a merge band, only when the whole list shows (a filter hides neighbors)
      if (review && n > 0 && chip === "all") {
        const a = wanted[n - 1].group;
        out.push({ kind: "join", key: `join:${a}:${x.group}`, a, b: x.group, h: BAND_HEIGHT.join });
      }
      out.push({ kind: "header", key, id: "set", level: 2, h: BAND_HEIGHT.header, set: x.group, counts, collapsed: folded,
        collapsible: true, noKeeper: !x.hasKeeper, span,
        number: numbers?.get(x.group) ?? x.group, reviewed: rec?.reviewed ?? false, edited: rec?.edited ?? 0, tags, limits,
        ...(counts.rejected ? { rejects: { key: `rej:${x.group}`, open: open && !folded, ids: idsOf([...x.dups, ...x.blurry, ...x.eyes]) } } : {}) });
      if (folded) return;
      // the tile that says the rejects are folded (or folds them again): not when a Show row forces them open
      const tile: RejectTile | undefined = counts.rejected && !forced ? { toggle: `rej:${x.group}`, open, count: counts.rejected, set: x.group } : undefined;
      const keep = [...x.best, ...x.kept], dups = x.dups, blurry = x.blurry, eyes = x.eyes;
      if (keep.length) out.push({ kind: "photos", key: `${key}:keep`, ids: idsOf(keep), dim: false, set: x.group, ...(tile && !open ? { tile } : {}) });
      else if (tile && !open) out.push({ kind: "photos", key: `${key}:keep`, ids: [], dim: false, set: x.group, tile });
      if (!open) return;
      if (dups.length) {
        out.push({ kind: "label", key: `${key}:dups`, id: "dups", h: BAND_HEIGHT.label });
        out.push({ kind: "photos", key: `${key}:dups-photos`, ids: idsOf(dups), dim: true, set: x.group, ...(tile && !blurry.length && !eyes.length ? { tile } : {}) });
      }
      if (blurry.length) {
        out.push({ kind: "label", key: `${key}:blurry`, id: "blurry", h: BAND_HEIGHT.label });
        out.push({ kind: "photos", key: `${key}:blurry-photos`, ids: idsOf(blurry), dim: true, set: x.group, ...(tile && !eyes.length ? { tile } : {}) });
      }
      if (eyes.length) {
        out.push({ kind: "label", key: `${key}:eyes`, id: "eyes", h: BAND_HEIGHT.label });
        out.push({ kind: "photos", key: `${key}:eyes-photos`, ids: idsOf(eyes), dim: true, set: x.group, ...(tile ? { tile } : {}) });
      }
    });
  }
  out.push(...arrangeSingles(s, decisions, collapsed, forced));
  return out;
}

// Single-photo sections are shared by both set layouts.
function arrangeSingles<T extends Item>(s: Sections<T>, decisions: Map<string, CullDecision>,
    collapsed: ReadonlySet<string>, forced: boolean): Row[] {
  const out: Row[] = [];
  const zero: SectionCounts = { photos: 0, best: 0, kept: 0, rejected: 0, highlights: 0, dups: 0, blurry: 0, eyes: 0 };
  const plain = { reviewed: false, edited: 0, tags: [] as SetTag[], limits: null };
  const idsOf = (list: T[]) => list.map((i) => i.imgid);
  if (s.singles.length) {
    out.push({ kind: "header", key: "sec:singles", id: "singles", level: 1, h: BAND_HEIGHT.header, counts: { ...zero, photos: s.singles.length, kept: s.singles.length },
      collapsed: false, collapsible: false, noKeeper: false, ...plain });
    const star = s.singles.filter((i) => decisions.get(decisionKey(i.path, i.version))?.highlight);
    if (star.length) {
      const rest = s.singles.filter((i) => !star.includes(i));
      out.push({ kind: "label", key: "sec:singles:highlights", id: "highlights", h: BAND_HEIGHT.label });
      out.push({ kind: "photos", key: "sec:singles:highlights-photos", ids: idsOf(star), dim: false });
      if (rest.length) {
        out.push({ kind: "label", key: "sec:singles:others", id: "others", h: BAND_HEIGHT.label });
        out.push({ kind: "photos", key: "sec:singles:others-photos", ids: idsOf(rest), dim: false });
      }
    } else out.push({ kind: "photos", key: "sec:singles:photos", ids: idsOf(s.singles), dim: false });
  }
  if (s.blurrySingles.length) {
    const folded = !forced && collapsed.has("sec:blurry");
    out.push({ kind: "header", key: "sec:blurry", id: "blurrySingles", level: 1, h: BAND_HEIGHT.header,
      counts: { ...zero, photos: s.blurrySingles.length, rejected: s.blurrySingles.length, blurry: s.blurrySingles.length },
      collapsed: folded, collapsible: true, noKeeper: false, ...plain });
    const tile: RejectTile | undefined = forced ? undefined : { toggle: "sec:blurry", open: !folded, count: s.blurrySingles.length };
    if (!folded) out.push({ kind: "photos", key: "sec:blurry:photos", ids: idsOf(s.blurrySingles), dim: true, ...(tile ? { tile } : {}) });
    else out.push({ kind: "photos", key: "sec:blurry:photos", ids: [], dim: true, tile: tile! });
  }
  if (s.eyesSingles.length) {
    const folded = !forced && collapsed.has("sec:eyes");
    out.push({ kind: "header", key: "sec:eyes", id: "eyesSingles", level: 1, h: BAND_HEIGHT.header,
      counts: { ...zero, photos: s.eyesSingles.length, rejected: s.eyesSingles.length, eyes: s.eyesSingles.length },
      collapsed: folded, collapsible: true, noKeeper: false, ...plain });
    const tile: RejectTile | undefined = forced ? undefined : { toggle: "sec:eyes", open: !folded, count: s.eyesSingles.length };
    if (!folded) out.push({ kind: "photos", key: "sec:eyes:photos", ids: idsOf(s.eyesSingles), dim: true, ...(tile ? { tile } : {}) });
    else out.push({ kind: "photos", key: "sec:eyes:photos", ids: [], dim: true, tile: tile! });
  }
  if (s.added.length) {
    out.push({ kind: "label", key: "sec:added", id: "added", h: BAND_HEIGHT.label });
    out.push({ kind: "photos", key: "sec:added:photos", ids: idsOf(s.added), dim: false });
  }
  return out;
}

// Dense By set arrangement. Cards stay unchunked here; `compactRows` packs them for the
// current width and puts the active set's continuous frame row after its card row.
export function arrangeCompact<T extends Item>(items: readonly T[], decisions: Map<string, CullDecision>, chip: CullChip,
    collapsed: ReadonlySet<string>, time?: (i: T) => number | null, review?: ReviewArg,
    sort: "quality" | "time" = "quality"): Row[] {
  const sections = setsOf(items, decisions, chip);
  const numbers = review ? (review.numbers ?? setNumbers([...decisions.values()])) : null;
  const rows: Row[] = [];
  const cardsOf = (wanted: SetBuckets<T>[]) => wanted.map((s): { header: SetHeader; image: number; ids: number[] } | null => {
      const summary = sectionSummary(s, decisions), groupKey = `set:${s.group}`;
      const rejects = [...s.dups, ...s.blurry, ...s.eyes];
      const frames = [...s.best, ...s.kept, ...rejects];
      if (!frames.length) return null;
      const decisionOf = (i: T) => decisions.get(decisionKey(i.path, i.version))!;
      const byTime = (a: T, b: T) => compareFrameKeys(decisionOf(a), decisionOf(b));
      const byQuality = (a: T, b: T) => ((decisionOf(b).merit ?? 0) - (decisionOf(a).merit ?? 0)) || byTime(a, b);
      const best = s.best[0] ?? s.kept.slice().sort(byQuality)[0] ?? rejects.slice().sort(byQuality)[0];
      const forced = OPENS_REJECTS.includes(chip);
      const rejectKey = `drawer-rej:${s.group}`;
      const showsRejects = forced || !collapsed.has(rejectKey);
      const rec = review?.sets.get(s.group), tags: SetTag[] = [];
      if (rec?.origin === "merged") tags.push("merged");
      if (rec?.origin === "split") tags.push("split");
      if (summary.photos >= LARGE_SET) tags.push("large");
      const limits = rec && (rec.min !== null || rec.max !== null) ? { min: rec.min, max: rec.max } : null;
      if (limits) tags.push("limits");
      const span = time ? spanOf(frames.map(time)) : null;
      // Only one set opens a drawer, with rejects shown by default.
      const open = review?.open === s.group;
      const header: SetHeader = { kind: "header", key: groupKey, id: "set", level: 2, h: BAND_HEIGHT.header, set: s.group,
        counts: summary, collapsed: !open, collapsible: true, noKeeper: !s.hasKeeper, span,
        number: numbers?.get(s.group) ?? s.group, reviewed: rec?.reviewed ?? false, edited: rec?.edited ?? 0, tags, limits,
        ...(summary.rejected && !forced ? { rejects: { key: rejectKey, open: showsRejects, ids: rejects.map((i) => i.imgid) } } : {}) };
      if (!open) return { header, image: best.imgid, ids: [] };
      const visibleRejects = showsRejects ? rejects : [];
      const visible = sort === "time"
        ? [...s.best, ...s.kept, ...visibleRejects].sort(byTime)
        : [...s.best, ...s.kept.slice().sort(byQuality), ...visibleRejects.sort(byQuality)];
      return { header, image: best.imgid, ids: visible.map((i) => i.imgid) };
    }).filter((x): x is NonNullable<typeof x> => !!x);
  const none: SectionCounts = { photos: 0, best: 0, kept: 0, rejected: 0, highlights: 0, dups: 0, blurry: 0, eyes: 0 };
  const plain = { noKeeper: false, edited: 0, tags: [] as SetTag[], limits: null };
  if (!review?.sections) {
    if (sections.sets.length) {
      rows.push({ kind: "header", key: "sec:sets", id: "sets", level: 1, h: BAND_HEIGHT.header, sets: sections.sets.length,
        counts: { ...none, photos: sections.sets.reduce((n, s) => n + sectionSummary(s, decisions).photos, 0) },
        collapsed: false, collapsible: false, reviewed: false, ...plain });
      rows.push({ kind: "cards", key: "compact:sets", cards: cardsOf(sections.sets) });
    }
    rows.push(...arrangeSingles(sections, decisions, collapsed, OPENS_REJECTS.includes(chip)));
    return rows;
  }

  // To review, Reviewed, No look-alikes. A Show chip asks for photos wherever they are, so it opens every section
  const { blurChecked, eyesChecked } = review.sections, whole = chip === "all";
  const isDone = (s: SetBuckets<T>) => review.sets.get(s.group)?.reviewed ?? false;
  const allReviewed = [...review.sets.values()].every((s) => s.reviewed);
  const idsOf = (list: T[]) => list.map((i) => i.imgid);
  for (const done of [false, true]) {
    const key = sectionOf(done), sets = sections.sets.filter((s) => isDone(s) === done);
    const loose = ([["blurrySingles", sections.blurrySingles, blurChecked], ["eyesSingles", sections.eyesSingles, eyesChecked]] as const)
      .filter(([, list, checked]) => list.length > 0 && checked === done);
    const size = sets.length + loose.length;
    // an empty section still says where the sets go, or that the review is over; not when a filter emptied it
    if (!size && (!whole || !sections.sets.length || (!done && !allReviewed))) continue;
    const cards = cardsOf(sets), folded = whole && size > 0 && collapsed.has(key);
    const count = (id: "blurrySingles" | "eyesSingles") => loose.find(([x]) => x === id)?.[1].length ?? 0;
    rows.push({ kind: "header", key, id: done ? "done" : "todo", level: 1, h: BAND_HEIGHT.header, sets: sets.length,
      counts: { ...none, blurry: count("blurrySingles"), eyes: count("eyesSingles") }, collapsed: folded, collapsible: whole && size > 0, reviewed: done, ...plain,
      ...(folded ? { peek: [...cards.map((c) => c.image), ...loose.flatMap(([, list]) => idsOf(list))].slice(0, PEEKS) } : {}) });
    if (folded) continue;
    if (cards.length) rows.push({ kind: "cards", key: `compact:${done ? "done" : "todo"}`, cards });
    for (const [id, list] of loose) {
      const looseKey = `${key}:${id}`, shut = whole && collapsed.has(looseKey);
      rows.push({ kind: "header", key: looseKey, id, level: 2, h: BAND_HEIGHT.header, collapsed: shut, collapsible: whole, reviewed: done, ...plain,
        counts: { ...none, photos: list.length, rejected: list.length, [id === "blurrySingles" ? "blurry" : "eyes"]: list.length } });
      if (!shut) rows.push({ kind: "photos", key: `${looseKey}:photos`, ids: idsOf(list), dim: true });
    }
  }
  const [head, ...singles] = arrangeSingles({ ...sections, blurrySingles: [], eyesSingles: [], added: [] }, decisions, collapsed, false);
  if (head?.kind === "header") {
    const folded = whole && collapsed.has(head.key);
    rows.push({ ...head, collapsible: whole, collapsed: folded, ...(folded ? { peek: idsOf(sections.singles.slice(0, PEEKS)) } : {}) });
    if (!folded) rows.push(...singles);
  }
  rows.push(...arrangeSingles({ ...sections, singles: [], blurrySingles: [], eyesSingles: [] }, decisions, collapsed, false));
  return rows;
}
const PEEKS = 4;

// the section headers that stay in view: the rows of the three sections, when the arrangement has them
export const dockedRows = (rows: readonly Row[]): number[] =>
  rows.some((r) => r.kind === "header" && (r.id === "todo" || r.id === "done"))
    ? rows.flatMap((r, n) => (r.kind === "header" && (r.id === "todo" || r.id === "done" || r.id === "singles") ? [n] : [])) : [];
// what the bar and the messages under the grid must leave free, as the CSS variables they are placed by: the bar has a strip of
// its own below the grid, and the messages lie above it and above the headings docked at the bottom
export const underGrid = (rows: readonly Row[], bar: boolean) => ({
  "--cg-bar-space": bar ? "72px" : "0px", "--cg-docks": `${Math.max(0, dockedRows(rows).length - 1) * BAND_HEIGHT.header}px` });
// how much of the grid's top and bottom those headers cover for a row: the row's own section's and every earlier one's, stacked
// at the top, and every later section's at the bottom
export function dockInsets(rows: readonly Row[], row: number): { top: number; bottom: number } {
  const docks = dockedRows(rows);
  return { top: docks.filter((n) => n < row).length * BAND_HEIGHT.header, bottom: docks.filter((n) => n > row).length * BAND_HEIGHT.header };
}

// the scroll after the user folded or opened the section whose header is row `n`, both in content pixels: a header docked at an
// edge, away from its own place, is put at the top of the grid under the headers before it, so an opened section shows its photos and a folded one does not
// leave the grid inside a later section. null: the header is already in the upper half of the grid, or folded below it
export function sectionScroll(g: Pick<GroupedGeometry, "rows" | "rowTops">, n: number, scrollTop: number, view: number): number | null {
  const r = g.rows[n], top = g.rowTops[n] - dockInsets(g.rows, n).top;
  if (top < scrollTop) return top;
  return r.kind === "header" && !r.collapsed && top > scrollTop + view / 2 ? top : null;
}

export function compactRows(blocks: readonly Row[], cols: number): Row[] {
  const width = Math.max(1, Math.floor(cols)), out: Row[] = [];
  for (const r of blocks) {
    if (r.kind !== "cards") { out.push(r); continue; }
    for (let at = 0, n = 0; at < r.cards.length; at += width, n++) {
      const cards = r.cards.slice(at, at + width);
      out.push({ ...r, key: `${r.key}:${n}`, cards });
      const active = cards.find((c) => !c.header.collapsed);
      if (active) {
        out.push({ ...active.header, key: `${active.header.key}:drawer-header` });
        out.push({ kind: "photos", key: `${active.header.key}:drawer`, ids: active.ids, dim: false, set: active.header.set });
      }
    }
  }
  return chunkRows(out, width);
}

// the photos on screen, in order: what the grid's cells, ranges and arrows run over
export const displayedIds = (rows: readonly Row[]): number[] => [...new Set(rows.flatMap((r) => r.kind === "photos" ? r.ids : r.kind === "cards" ? r.cards.flatMap((c) => c.header.collapsed ? [c.image] : [...c.ids, c.image]) : []))];

// whole runs cut into lines of `cols` cells, the last one short and left aligned
export function chunkRows(blocks: readonly Row[], cols: number): Row[] {
  const width = Math.max(1, Math.floor(cols));
  const out: Row[] = [];
  for (const r of blocks) {
    if (r.kind !== "photos") { out.push(r); continue; }
    const { tile, ...run } = r;
    let n = 0, at = 0;
    for (; at < r.ids.length; at += width, n++) out.push({ ...run, key: `${r.key}:${n}`, ids: r.ids.slice(at, at + width) });
    if (!tile) continue;
    // the tile is the run's last cell: in the last line when it has room, else alone in a new one
    const last = out[out.length - 1];
    if (n && last.kind === "photos" && last.ids.length < width) last.tile = tile;
    else out.push({ ...run, key: `${r.key}:${n}`, ids: [], tile });
  }
  return out;
}
export const groupedRows = <T extends Item>(items: readonly T[], decisions: Map<string, CullDecision>, chip: CullChip,
                                            collapsed: ReadonlySet<string>, cols: number, review?: ReviewArg): Row[] =>
  chunkRows(arrange(items, decisions, chip, collapsed, undefined, review), cols);

// the arrangement's lines as the grid draws them: the same arrays a justified layout keeps, so the
// grid's windowing, scrolling and arrow keys run on it unchanged. Photos are `cell` tall and
// `column` wide in `cols` columns centered in `width`; bands span the width.
export type GroupedGeometry = {
  ids: number[]; width: number; columnWidth: number; cols: number; gapY: number; rowDecorationHeight: number;
  x: Float64Array; y: Float64Array; photoWidth: Float64Array; photoHeight: Float64Array; rowByIndex: Uint32Array;
  rowStarts: Uint32Array; rowCounts: Uint32Array; rowTops: Float64Array; rowHeights: Float64Array; contentHeight: number;
  rows: Row[];
  bands: number[];             // the rows that are not photos
  tiles: { row: number; x: number; y: number; w: number; h: number; tile: RejectTile }[];   // the placeholder cells, each in a normal slot
};
export function groupedGeometry(rows: readonly Row[], o: { cols: number; cell: number; column: number; gap: number; width: number; compact?: boolean }): GroupedGeometry {
  const photos = rows.reduce((n, r) => n + (r.kind === "photos" ? r.ids.length : 0), 0);
  const x = new Float64Array(photos), y = new Float64Array(photos), pw = new Float64Array(photos).fill(o.column);
  const ph = new Float64Array(photos).fill(o.cell), rowByIndex = new Uint32Array(photos);
  const starts = new Uint32Array(rows.length), counts = new Uint32Array(rows.length);
  const tops = new Float64Array(rows.length), heights = new Float64Array(rows.length);
  const ids: number[] = [], bands: number[] = [], tiles: GroupedGeometry["tiles"] = [];
  const compact = o.compact ?? rows.some((r) => r.kind === "cards");
  const gaps = (o.cols - 1) * o.gap;
  const columnWidth = compact ? (o.width - gaps) / o.cols : o.column;
  const left = compact ? 0 : Math.max(0, (o.width - o.cols * columnWidth - gaps) / 2);
  pw.fill(columnWidth);
  let top = 0, at = 0;
  rows.forEach((r, n) => {
    const h = r.kind === "photos" || r.kind === "cards" ? o.cell : r.h;
    tops[n] = top; heights[n] = h; starts[n] = at;
    if (r.kind === "photos") {
      counts[n] = r.ids.length;
      r.ids.forEach((id, c) => { ids.push(id); x[at] = left + c * (columnWidth + o.gap); y[at] = top; rowByIndex[at] = n; at++; });
      if (r.tile) tiles.push({ row: n, x: left + r.ids.length * (columnWidth + o.gap), y: top, w: columnWidth, h: o.cell, tile: r.tile });
    } else bands.push(n);
    top += h + o.gap;
  });
  return { ids, width: o.width, columnWidth, cols: o.cols, gapY: o.gap, rowDecorationHeight: 0, x, y, photoWidth: pw, photoHeight: ph, rowByIndex,
    rowStarts: starts, rowCounts: counts, rowTops: tops, rowHeights: heights, contentHeight: rows.length ? Math.max(0, top - o.gap) : 0,
    rows: rows.slice(), bands, tiles };
}

// a cell: its line and place in it
export type Spot = { row: number; col: number };
export const spotOf = (rows: readonly Row[], id: number): Spot | null => {
  let card: Spot | null = null;
  for (let n = 0; n < rows.length; n++) {
    const r = rows[n];
    if (r.kind === "photos") { const col = r.ids.indexOf(id); if (col >= 0) return { row: n, col }; }
    if (r.kind === "cards") { const col = r.cards.findIndex((c) => c.image === id); if (col >= 0) card = { row: n, col }; }
  }
  return card;
};
const isCells = (r: Row) => (r.kind === "photos" && r.ids.length > 0) || (r.kind === "cards" && r.cards.length > 0);
const photoRow = (rows: readonly Row[], from: number, by: 1 | -1) => {
  for (let n = from; n >= 0 && n < rows.length; n += by) if (isCells(rows[n])) return n;
  return -1;
};
const lineLength = (rows: readonly Row[], n: number) => { const r = rows[n]; return r.kind === "photos" ? r.ids.length : r.kind === "cards" ? r.cards.length : 1; };

// where an arrow key, Home, End, PageUp or PageDown goes from a cell or a band (a stop). Left and
// Right walk the photos, across sections; Up and Down walk the lines, stopping on a set's header or
// a rejects summary on the way, to the nearest column. null: nowhere to go
export function arrowTarget(rows: readonly Row[], from: Spot | null, key: string, page = 4): Spot | null {
  const first = photoRow(rows, 0, 1), last = photoRow(rows, rows.length - 1, -1);
  if (first < 0) return null;
  if (key === "Home") return { row: first, col: 0 };
  if (key === "End") return { row: last, col: lineLength(rows, last) - 1 };
  if (!from) return key === "ArrowLeft" || key === "ArrowUp" || key === "PageUp" ? { row: last, col: 0 } : { row: first, col: 0 };
  const here = rows[from.row];
  if (here?.kind === "cards") {
    const by = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
    if (by && from.col + by >= 0 && from.col + by < here.cards.length) return { row: from.row, col: from.col + by };
    if (key === "ArrowDown" || key === "ArrowUp") {
      const row = photoRow(rows, from.row + (key === "ArrowDown" ? 1 : -1), key === "ArrowDown" ? 1 : -1);
      if (row >= 0) return { row, col: Math.min(from.col, lineLength(rows, row) - 1) };
      return null;
    }
  }
  if (key === "ArrowRight" || key === "ArrowLeft") {
    const by = key === "ArrowRight" ? 1 : -1;
    if (here?.kind === "photos" && from.col + by >= 0 && from.col + by < here.ids.length) return { row: from.row, col: from.col + by };
    const n = photoRow(rows, from.row + by, by);
    if (n < 0) return null;
    return { row: n, col: by > 0 ? 0 : lineLength(rows, n) - 1 };
  }
  const by = key === "ArrowDown" || key === "PageDown" ? 1 : key === "ArrowUp" || key === "PageUp" ? -1 : 0;
  if (!by) return null;
  let at = from, moved = false;
  for (let steps = key.startsWith("Page") ? page : 1; steps > 0; steps--) {
    let n = at.row + by;
    while (n >= 0 && n < rows.length && !isStop(rows[n])) n += by;
    if (n < 0 || n >= rows.length) break;
    at = { row: n, col: Math.min(from.col, lineLength(rows, n) - 1) }; moved = true;
  }
  return moved ? at : null;
}

// `]` and `[`: the next or previous set's header, with its Best frame (its first photo) to land on.
// `Shift` + those: the next or previous section of the three
export function nextSet(rows: readonly Row[], from: number, dir: 1 | -1, sections = false): { header: number; photo: Spot | null } | null {
  const is = (r: Row) => (sections ? r.kind === "header" && (r.level === 1 || r.id === "blurrySingles" || r.id === "eyesSingles") : r.kind === "header" && r.id === "set");
  for (let n = from + dir; n >= 0 && n < rows.length; n += dir) {
    if (!is(rows[n])) continue;
    const m = photoRow(rows, n + 1, 1);
    const stop = rows.findIndex((r, k) => k > n && r.kind === "header");
    return { header: n, photo: m >= 0 && (stop < 0 || m < stop) ? { row: m, col: 0 } : null };
  }
  return null;
}

// the set a lightbox browses: its photos in the order it shows them (Best, keepers, then rejects,
// folded or not); for a photo in no set, its section (the keepers, or the blurry ones). `prev` and
// `next` are the Best frame of the neighboring sets, for `[` and `]`. Built once for a plan, then asked by photo
// `blur`: the list is the review's last stop, the blurry photos in no set
export type LightboxScope<T> = { group: number | null; list: T[]; prev: number | null; next: number | null; blur?: boolean };
export function lightboxScopes<T extends Item>(items: readonly T[], decisions: Map<string, CullDecision>): (id: number) => LightboxScope<T> | null {
  const s = setsOf(items, decisions);
  const lists = s.sets.map((x) => [...x.best, ...x.kept, ...x.dups, ...x.blurry, ...x.eyes]);
  const at = new Map<number, number>();
  lists.forEach((l, n) => l.forEach((i) => at.set(i.imgid, n)));
  const leads = lists.map((l) => l[0]?.imgid ?? null);
  // the Blurry photos stop: stable under Keep and Reject (it holds by the planner's reason, not by the status)
  const blurry = items.filter((i) => { const d = decisions.get(decisionKey(i.path, i.version)); return !!d && inBlurStop(d); });
  const inStop = new Set(blurry.map((i) => i.imgid));
  return (id) => {
    if (inStop.has(id)) return { group: null, list: blurry, prev: leads.at(-1) ?? null, next: null, blur: true };
    const n = at.get(id);
    if (n !== undefined) return { group: s.sets[n].group, list: lists[n], prev: leads[n - 1] ?? null, next: leads[n + 1] ?? null };
    for (const list of [s.singles, s.blurrySingles, s.eyesSingles]) if (list.some((i) => i.imgid === id)) return { group: null, list, prev: leads.at(-1) ?? null, next: null };
    return null;
  };
}
// the photos of the whole arrangement in the order the lightbox walks them (sets, singles, blurry
// singles, added), every reject included
export function lightboxOrder<T extends Item>(items: readonly T[], decisions: Map<string, CullDecision>, chip: CullChip): T[] {
  const byId = new Map(items.map((i) => [i.imgid, i]));
  return displayedIds(arrange(items, decisions, chip, new Set())).map((id) => byId.get(id)!).filter(Boolean);
}

// the line a collapsed or open band says, shortened as the grid gets narrow (heights never change):
// "full" under no pressure, "photos" below 480 px, "name" below 360 px
export type HeaderDetail = "full" | "photos" | "name";
export const headerDetail = (width: number): HeaderDetail => (width < 360 ? "name" : width < 480 ? "photos" : "full");

// where a row is after the arrangement changes: the anchor is the first row in view, named by its
// first photo or its band, and the scroll that keeps it where it was
export type RowAnchor = { key: string; offset: number };
export function rowKeyOf(g: Pick<GroupedGeometry, "rows">, n: number): string {
  const r = g.rows[n];
  return !r ? "" : r.kind === "photos" && r.ids.length ? `p:${r.ids[0]}` : `b:${r.key}`;
}
export function anchorAt(g: GroupedGeometry, scrollTop: number): RowAnchor | null {
  if (!g.rows.length) return null;
  let low = 0, high = g.rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (g.rowTops[mid] + g.rowHeights[mid] <= scrollTop) low = mid + 1; else high = mid;
  }
  const n = Math.min(low, g.rows.length - 1);
  return { key: rowKeyOf(g, n), offset: g.rowTops[n] - scrollTop };
}
// the scroll that puts the anchored row back at its offset; a row that is gone falls to the one
// holding the same photo, else the scroll stays
export function scrollFor(g: GroupedGeometry, a: RowAnchor, prev: GroupedGeometry | null): number | null {
  // a provisional scene's header (a run measuring) is held by its first photo, the row under it
  const scene = /^b:scene:(\d+)$/.exec(a.key);
  if (scene && prev) {
    const at = prev.rows.findIndex((r) => r.kind === "scene" && r.key === `scene:${scene[1]}`);
    if (at >= 0 && prev.rows[at + 1]) a = { key: `p:${scene[1]}`, offset: a.offset + prev.rowTops[at + 1] - prev.rowTops[at] };
  }
  const find = (key: string) => g.rows.findIndex((_, n) => rowKeyOf(g, n) === key);
  let n = find(a.key);
  if (n < 0 && a.key.startsWith("p:") && prev) {
    // the photo moved: the line it is in now
    const id = Number(a.key.slice(2));
    n = g.rows.findIndex((r) => r.kind === "photos" && r.ids.includes(id));
    // the photo is gone (a reject folded away when the plan arrived): the next photo of the old arrangement that is still
    // there holds the place, at the distance it had below the anchor
    if (n < 0) {
      const from = prev.rows.findIndex((_, k) => rowKeyOf(prev, k) === a.key);
      for (let k = from; from >= 0 && k < prev.rows.length; k++) {
        const r = prev.rows[k];
        if (r.kind !== "photos") continue;
        const at = g.rows.findIndex((x) => x.kind === "photos" && r.ids.some((i) => x.ids.includes(i)));
        if (at >= 0) return Math.max(0, g.rowTops[at] - (a.offset + prev.rowTops[k] - prev.rowTops[from]));
      }
    }
  }
  return n < 0 ? null : Math.max(0, g.rowTops[n] - a.offset);
}

// ---------------------------------------------------------------------------
// Editing the sets by hand. The backend (cull_review.rs) holds the rules and runs every edit; the page keeps
// the plan it is told about (`withEdit`) and the numbers, progress and summaries it shows. All pure.

// a set's display number: its rank by first frame time among the sets now (rule R11). A set's id never
// changes, so a number moves when a merge, a split or a move changes which set starts first
export function setNumbers(decisions: Iterable<CullDecision>): Map<number, number> {
  const first = new Map<number, CullDecision>();
  for (const d of decisions) {
    if (d.group === null) continue;
    const at = first.get(d.group);
    if (!at || compareFrameKeys(d, at) < 0) first.set(d.group, d);
  }
  const order = [...first.entries()].sort((a, b) => compareFrameKeys(a[1], b[1]) || a[0] - b[0]);
  return new Map(order.map(([id], n) => [id, n + 1]));
}
export const setLabel = (n: number): string => `Set ${n}`;

// the plan's sets in display order
export function setsInOrder(decisions: Iterable<CullDecision>, sets: Iterable<CullSet>): CullSet[] {
  const nums = setNumbers(decisions);
  return [...sets].filter((s) => nums.has(s.id)).sort((a, b) => nums.get(a.id)! - nums.get(b.id)!);
}

// `blur`: the Blurry photos stop as one more step (null when there is none): whether it is checked
export const reviewProgress = (sets: Iterable<CullSet>, blur: boolean | null = null): { done: number; total: number } => {
  let done = 0, total = 0;
  for (const s of sets) { total++; if (s.reviewed) done++; }
  if (blur !== null) { total++; if (blur) done++; }
  return { done, total };
};
// the photos of the Blurry photos stop: not in a set, rejected by Auto Cull for blur. A photo the user then keeps stays in it
export const inBlurStop = (d: Pick<CullDecision, "group" | "reason">): boolean => d.group === null && d.reason === "blurry";
export const blurStopOf = (decisions: Iterable<CullDecision>): CullDecision[] => [...decisions].filter(inBlurStop);
export const hasBlurStop = (decisions: Iterable<CullDecision>): boolean => { for (const d of decisions) if (inBlurStop(d)) return true; return false; };
// the stop's checked state for reviewProgress: null when there are no blurry photos
export const blurStopState = (decisions: Iterable<CullDecision>, checked: boolean): boolean | null => hasBlurStop(decisions) ? checked : null;
// the next set to review after `from` (a set id, or null for the start), wrapping; null when none is left
export function nextToReview(ordered: readonly CullSet[], from: number | null): number | null {
  if (!ordered.length) return null;
  const at = from === null ? -1 : ordered.findIndex((s) => s.id === from);
  for (let k = 1; k <= ordered.length; k++) {
    const s = ordered[(at + k + ordered.length) % ordered.length];
    if (!s.reviewed && s.id !== from) return s.id;
  }
  return null;
}
// The review bar's stage, from the plan alone: nothing checked yet, some sets checked, every set checked, applied, or a plan
// with no sets (grouping off, or no look-alikes), which has nothing to step through
export type BarStage = "start" | "progress" | "reviewed" | "applied" | "plain";
export function barStage(plan: Pick<CullPlan, "session" | "sets" | "decisions">, blurChecked = false): BarStage {
  if (plan.session.state === "applied") return "applied";
  if (!hasSets(plan as CullPlan) || plan.sets.length === 0) return "plain";
  const p = reviewProgress(plan.sets, blurStopState(plan.decisions, blurChecked));
  return p.done === 0 ? "start" : p.done < p.total ? "progress" : "reviewed";
}
// A stop of the review: a set (by id) or the last one, the blurry photos that are in no set
export const BLUR = "blur" as const;
export type Stop = number | typeof BLUR;
// the stops in the order the review walks them: the sets, then Blurry photos when there are any
export function reviewStops(plan: Pick<CullPlan, "sets" | "decisions">, blurChecked: boolean): { id: Stop; reviewed: boolean }[] {
  const out: { id: Stop; reviewed: boolean }[] = setsInOrder(plan.decisions, plan.sets).map((s) => ({ id: s.id, reviewed: s.reviewed }));
  if (hasBlurStop(plan.decisions)) out.push({ id: BLUR, reviewed: blurChecked });
  return out;
}
// the stop Start review and Resume open: the first one not checked, in walking order
export function firstToReview(plan: Pick<CullPlan, "sets" | "decisions">, blurChecked = false): Stop | null {
  const stops = reviewStops(plan, blurChecked);
  return stops.find((s) => !s.reviewed)?.id ?? null;
}
// where "Reviewed" goes from a set: the next stop not checked after it (from the last set, the Blurry photos until they are
// checked), then any stop left before it (wrapping); else null, the end of the review
export function stopAfterSet(plan: Pick<CullPlan, "sets" | "decisions">, from: number, blurChecked: boolean): Stop | null {
  const stops = reviewStops(plan, blurChecked);
  const at = stops.findIndex((s) => s.id === from);
  const after = stops.slice(at + 1).find((s) => !s.reviewed);
  if (after) return after.id;
  return stops.slice(0, at).find((s) => !s.reviewed)?.id ?? null;
}

// what Apply is about to flag, from the decisions that count: the rejects by reason, the highlights, and the photos left as they are
export type ApplyBreakdown = { reject: number; duplicates: number; blurry: number; closedEyes: number; highlights: number; kept: number };
export function applyBreakdown(ds: Iterable<CullDecision>): ApplyBreakdown {
  const n: ApplyBreakdown = { reject: 0, duplicates: 0, blurry: 0, closedEyes: 0, highlights: 0, kept: 0 };
  for (const d of ds) {
    if (d.status === "reject") {
      n.reject++;
      if (d.reason === "duplicateOf") n.duplicates++;
      else if (d.reason === "blurry") n.blurry++;
      else if (d.reason === "closedEyes") n.closedEyes++;
    } else if (d.highlight) n.highlights++;
    else n.kept++;
  }
  return n;
}

// the photos the user decided differently from Auto Cull's proposal (the "You" tag, rule R12)
export const isEdited = (d: CullDecision): boolean => d.edited === true;
export const editedPhotos = (decisions: Iterable<CullDecision>): CullDecision[] => [...decisions].filter(isEdited);
export type EditSummary = { photos: number; merges: number; splits: number; unreviewed: number; noBest: number };
export function editSummary(plan: Pick<CullPlan, "decisions" | "sets">): EditSummary {
  const best = new Set<number>();
  for (const d of plan.decisions) if (d.group !== null && d.best) best.add(d.group);
  return {
    photos: plan.decisions.filter(isEdited).length,
    merges: plan.sets.filter((s) => s.origin === "merged").length,
    splits: plan.sets.filter((s) => s.origin === "split").length,
    unreviewed: plan.sets.filter((s) => !s.reviewed).length,
    noBest: plan.sets.filter((s) => !best.has(s.id)).length,
  };
}

// the sets a move of `ids` can go to: every set that does not already hold all of them, with the number it
// is called by and the best frame for its thumbnail; "new set" needs two or more photos, "no set" a photo in a set
export type MoveTargets = { sets: { id: number; number: number; count: number; bestPath: string | null }[]; canNew: boolean; canSingle: boolean };
export function moveTargets(decisions: readonly CullDecision[], ids: readonly number[]): MoveTargets {
  const moving = new Set(ids);
  const nums = setNumbers(decisions);
  const info = new Map<number, { count: number; bestPath: string | null; members: number[] }>();
  for (const d of decisions) {
    if (d.group === null) continue;
    const e = info.get(d.group) ?? { count: 0, bestPath: null, members: [] };
    e.count++; e.members.push(d.id);
    if (d.best) e.bestPath = d.path;
    info.set(d.group, e);
  }
  const sets = [...info.entries()]
    .filter(([, e]) => !ids.every((id) => e.members.includes(id)))
    .map(([id, e]) => ({ id, number: nums.get(id) ?? id, count: e.count, bestPath: e.bestPath }))
    .sort((a, b) => a.number - b.number);
  return { sets, canNew: moving.size >= 2, canSingle: decisions.some((d) => moving.has(d.id) && d.group !== null) };
}
// whether every photo is already where a drop would put it (the tray is then kept, with a note)
export function alreadyThere(decisions: readonly CullDecision[], ids: readonly number[], target: { type: "set"; set: number } | { type: "single" } | { type: "newSet" }): boolean {
  if (target.type === "newSet") return false;
  const byId = new Map(decisions.map((d) => [d.id, d]));
  return ids.length > 0 && ids.every((id) => {
    const d = byId.get(id);
    return !!d && (target.type === "single" ? d.group === null : d.group === target.set);
  });
}

// the keep limits' effect on a set, for the dialog's line: the best always counts; above `max` the least
// sharp keepers are dropped, below `min` the sharpest rejects come back (rule R8, as the backend applies it)
export function limitsPreview(decisions: Iterable<CullDecision>, set: number, min: number | null, max: number | null): { kept: number; total: number } {
  let total = 0, keepers = 0;
  for (const d of decisions) {
    if (d.group !== set) continue;
    total++;
    if (d.status === "keep") keepers++;
  }
  let kept = keepers;
  if (max !== null && kept > Math.max(1, max)) kept = Math.max(1, max);
  if (min !== null && kept < min) kept = Math.min(total, min);
  return { kept, total };
}

// the plan after an edit: the changed decisions and sets replaced, the sets that went removed, and the
// session's counts as the backend counts them (cull_review.rs `counts`)
export function withEdit(plan: CullPlan, r: Pick<CullEditResult, "decisions" | "sets" | "removedSets" | "history"> & { session?: CullSession }): CullPlan {
  const changed = new Map(r.decisions.map((d) => [d.id, d]));
  const decisions = r.decisions.length ? plan.decisions.map((d) => changed.get(d.id) ?? d) : plan.decisions;
  const gone = new Set(r.removedSets);
  const sets = new Map(plan.sets.filter((s) => !gone.has(s.id)).map((s) => [s.id, s]));
  for (const s of r.sets) sets.set(s.id, s);
  // only sets that still have frames are sets
  const alive = new Set<number>();
  for (const d of decisions) if (d.group !== null) alive.add(d.group);
  const list = [...sets.values()].filter((s) => alive.has(s.id)).sort((a, b) => a.id - b.id);
  const keep = decisions.filter((d) => d.status === "keep").length;
  const session: CullSession = { ...(r.session ?? plan.session),
    keepCount: keep, rejectCount: decisions.length - keep,
    highlightCount: decisions.filter((d) => d.highlight && d.status === "keep").length,
    groupCount: alive.size, editCount: r.history.cursor,
    reviewedCount: list.filter((s) => s.reviewed).length, editedCount: decisions.filter(isEdited).length };
  return { ...plan, session, decisions, sets: list, history: r.history };
}

export const canUndoEdit = (h: CullHistory) => h.cursor > 0;
export const canRedoEdit = (h: CullHistory) => h.cursor < h.entries.length;
// the entry Undo would take back, and the one Redo would bring back
export const undoEntry = (h: CullHistory) => (h.cursor > 0 ? h.entries[h.cursor - 1] : null);
export const redoEntry = (h: CullHistory) => (h.cursor < h.entries.length ? h.entries[h.cursor] : null);

// a label from the backend as the translator wants it: plural forms come from `n`, not from the key's
// `_one` or `_other` ending (a language may have more forms), and the numbers are numbers
export function labelKey(l: Label): string {
  return l.key.replace(/_(one|other)$/, "");
}
export function labelVars(l: Label): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(l.args)) out[k] = k === "n" && /^\d+$/.test(v) ? Number(v) : v;
  if (!("n" in out) && /_(one|other)$/.test(l.key)) out.n = l.key.endsWith("_one") ? 1 : 2;
  return out;
}
// the display numbers in a label are the backend's (R11, "as they were when the edit ran")

// the selection is one place only (rule R9): the frames of one set, or the singles. Given a selection and
// the place of each photo, what stays is the part in the anchor's place. A filter that hides the anchor's photo
// clears the anchor (App.tsx followSelection): then it is the part in the open set, else in the first photo's place
export function oneSelectionPlace(ids: readonly number[], placeOf: (id: number) => string | null, anchor: number | null, open: string | null = null): number[] {
  const a = anchor !== null ? placeOf(anchor) : null;
  const first = a ?? (open !== null && ids.some((id) => placeOf(id) === open) ? open : ids.length ? placeOf(ids[0]) : null);
  return ids.filter((id) => placeOf(id) === first);
}
// where the cursor goes when its frame leaves the list it was in: it stays on the frame, else the nearest
// frame of the same run that is still there
export function cursorAfterLeave(order: readonly number[], cursor: number, here: ReadonlySet<number>): number | null {
  if (here.has(cursor)) return cursor;
  const at = order.indexOf(cursor);
  if (at < 0) return null;
  for (let k = 1; k < order.length; k++) {
    for (const j of [at + k, at - k]) if (order[j] !== undefined && here.has(order[j])) return order[j];
  }
  return null;
}
// the open set after an edit: it stays if it is still a set that shows, else the nearest shown set by index
export function openAfter(open: number | null, shown: readonly number[], before: readonly number[]): number | null {
  if (open === null) return null;
  if (shown.includes(open)) return open;
  if (!shown.length) return null;
  const was = before.indexOf(open);
  return shown[Math.min(shown.length - 1, Math.max(0, was < 0 ? 0 : was))];
}

// ---- the timeline of a run still measuring ----
// Photos in capture time order, cut into scenes wherever two neighbors are more than PROVISIONAL_GAP seconds apart (the grouping's
// own ceiling at its default step); photos with no capture time are one last scene. A rule on the time alone: the real sets
// (which also look at the pictures) arrive when the run ends, and these scenes are only labeled "still measuring".
export const PROVISIONAL_GAP = 600;
export function arrangeProvisional<T extends Item>(items: readonly T[], time: (i: T) => number | null): Row[] {
  const timed = items.map((i, n) => ({ i, n, t: time(i) })).filter((x) => x.t !== null).sort((a, b) => a.t! - b.t! || a.n - b.n);
  const loose = items.map((i, n) => ({ i, n, t: time(i) })).filter((x) => x.t === null);
  const scenes: { first: number; list: typeof timed; untimed: boolean }[] = [];
  for (const x of timed) {
    const last = scenes[scenes.length - 1];
    if (last && x.t! - last.list[last.list.length - 1].t! <= PROVISIONAL_GAP) last.list.push(x);
    else scenes.push({ first: x.i.imgid, list: [x], untimed: false });
  }
  if (loose.length) scenes.push({ first: loose[0].i.imgid, list: loose, untimed: true });
  const out: Row[] = [];
  scenes.forEach((s, k) => {
    const key = `scene:${s.first}`;
    out.push({ kind: "scene", key, n: k + 1, count: s.list.length, span: s.untimed ? null : spanOf(s.list.map((x) => x.t)), untimed: s.untimed, h: BAND_HEIGHT.header });
    out.push({ kind: "photos", key: `${key}:photos`, ids: s.list.map((x) => x.i.imgid), dim: false });
  });
  return out;
}

// whether a cull that is measuring has photos in the list on show: another folder's grid is not its timeline
export const runCovers = (ids: ReadonlySet<number> | undefined, list: readonly { imgid: number }[]): boolean =>
  !!ids && list.some((i) => ids.has(i.imgid));
