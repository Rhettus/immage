// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The cull under review, shared by App (which runs it), the Culling card, the
// grid's thumbnails and the lightbox's inspector. A small external store so a
// thumbnail re-renders only when its own decision changes.
import { useSyncExternalStore } from "react";
import type { CullDecision, CullEditResult, CullHistory, CullPlan, CullSet, CullUnfinished } from "./bindings";
import { byKey, CULL_VIEW_KEY, decisionKey, defaultCollapsed, finishAfter, openAfter, parseView, sectionOf, SECTIONS, SECTIONS_FOLDED, setNumbers, toggleCollapsed, toggleSection, undoEntry, withEdit,
  type ApplyProgress, type CullChip, type CullProgress, type CullView, type Finish } from "./cullModel";
import { FOCUS_MODE_KEY, settings } from "./settings";

export type CullState = {
  plan: CullPlan | null;
  decisions: Map<string, CullDecision>;
  chip: CullChip;
  // the arrangement asked for (By set or Folder order), remembered between runs; what is drawn is
  // `viewFor(view, plan)`, as a plan with no sets has only Folder order
  view: CullView;
  // the keys of the folded rows of By set (set:N, rej:N, sec:blurry), reset when a plan opens
  collapsed: Set<string>;
  running: boolean;   // a cull is being measured: one at a time
  progress: CullProgress | null;   // while running
  applying: ApplyProgress | null;   // while an Apply or Undo runs
  // how the last run ended (done, stopped, failed): kept in the card and the grid's pill until dismissed
  notice: Finish | null;
  // review by set (cullEdits.ts runs the edits, the backend holds the rules): the sets as the backend counts them,
  // the number each is called by, the open set (the cursor's), the card's All / To review / Reviewed filter
  sets: Map<number, CullSet>;
  numbers: Map<number, number>;
  open: number | null;
  // the selected photos (imgids), mirrored from the grid's own selection, and the photos picked up to drop in a set
  sel: ReadonlySet<number>;
  // the sets picked together with Ctrl or Cmd (set ids): what a set's menu, a set drag and the keys act on. The photo
  // selection cannot say it: it is held to one set (rule R9)
  picked: ReadonlySet<number>;
  // the photo the keyboard is on (the grid's cursor), mirrored from the grid like `sel`
  cursor: number | null;
  tray: number[];
  history: CullHistory;
  // the last edit's line and its side notes, with its Undo; and the text the polite live region says
  toast: Toast | null;
  // takes back Keyword keepers' last Apply, for as long as the review is open (keywordUndoNext)
  keywordUndo: KeywordUndo | null;
  live: string;
  cheat: boolean;   // the keyboard sheet
  // the dialog or menu the review has open, and the control to give the focus back to (or null for the cursor tile)
  dialog: CullDialog | null;
  menu: CullMenu | null;
  // while a run measures: the timeline of its photos by capture time, drawn at once, and which are measured so far
  fill: Fill | null;
  // the lightbox walks the plan's sets (Start review, a set's segment in the strip) even while the grid is in Folder
  // order; cleared when the lightbox closes, so a photo opened there afterwards walks the folder again
  walk: boolean;
  // the Blurry photos stop (the review's last) is checked. Kept in the page for the session, not on disk: the backend only keeps
  // the sets' reviewed state
  blurChecked: boolean;
  // the closed-eyes photos in no set were checked: they move to the Reviewed section (not a stop of the lightbox)
  eyesChecked: boolean;
  // the culls not applied yet, as last read (loadUnfinished)
  unfinished: CullUnfinished[];
};
export type Fill = {
  ids: ReadonlySet<number>;                      // the photos of the run's scope (imgids)
  names: ReadonlyMap<string, number[]>;          // file name -> imgids, the fallback for an event with no path
  paths: ReadonlyMap<string, number>;            // full path -> imgid: the progress events name the photo by path
  measured: Set<number>;                         // grown in place, one add per event; the page is told once a frame (markMeasured)
  last: number | null;                           // the photo measured last
  job: number | null;                            // the run the ticks belong to (set when it has an id): a late event of another run is ignored
  live: boolean;                                 // the grid follows the front
  paused: boolean;
  shown: boolean;                                // the provisional timeline is up (after FILL_DELAY_MS: a run that ends sooner never flashes it)
};
export type CullDialog =
  // `b` null asks which set to merge with first
  // `more`: further sets merged with the two; `drop`: opened by a set dropped on another, which can be told not to ask
  | { kind: "merge"; a: number; b: number | null; more?: number[]; drop?: boolean }
  // `set` null: the rules for every set
  | { kind: "limits"; set: number | null }
  | { kind: "apply" };
// a menu is anchored at a point (`end`: its inline end is there, under a button); `sets` are the sets it is about, `ids` the photos (imgids)
export type CullMenu = { kind: "move" | "frame" | "set" | "more"; x: number; y: number; end?: boolean; sets?: number[]; ids?: number[]; opener?: HTMLElement | null };
// `onUndo` is for what the review's history does not hold (Keyword keepers)
export type Toast = { id: number; text: string; notes: string[]; undo: boolean; error: boolean; onUndo?: () => void };
// `after`: the review edit (its seq) that Undo would have taken back when the keywords were applied
export type KeywordUndo = { after: number | null; run: () => Promise<void> };
export const NO_HISTORY: CullHistory = { entries: [], cursor: 0 };

let state: CullState = { plan: null, decisions: new Map(), chip: "all", view: "folder", collapsed: new Set(), running: false, progress: null, applying: null, notice: null,
  sets: new Map(), numbers: new Map(), open: null, sel: new Set(), picked: new Set(), cursor: null, tray: [], history: NO_HISTORY, toast: null, keywordUndo: null, live: "", cheat: false, dialog: null, menu: null, fill: null, walk: false, blurChecked: false, eyesChecked: false, unfinished: [] };
const listeners = new Set<() => void>();
export const cullState = () => state;
// the bar under the By set grid (CullTray.tsx): the photos picked up, else several selected
export const barShown = (s: CullState): "tray" | "selection" | null =>
  s.tray.length ? "tray" : s.sel.size >= 2 && !s.picked.size ? "selection" : null;
export function setCull(patch: Partial<CullState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

// a plan to review, or none (closing the review)
export function showPlan(plan: CullPlan | null) {
  clearFillTimer();
  setCull({ plan, ...derive(plan), chip: "all", open: null, sel: new Set(), picked: new Set(), cursor: null, tray: [], toast: null, keywordUndo: null, live: "", cheat: false, dialog: null, menu: null, fill: null, walk: false, blurChecked: !!plan && blurCheckedSessions.has(plan.session.id), eyesChecked: !!plan && eyesCheckedSessions.has(plan.session.id),
    view: parseView(readView()), collapsed: new Set([...defaultCollapsed(plan?.decisions ?? []), ...SECTIONS_FOLDED]), ...(plan ? {} : { notice: finishAfter(state.notice, "plan-closed") }) });
}
// what the page keeps beside a plan: the decisions by photo, the sets by id, their numbers and the history
function derive(plan: CullPlan | null) {
  return { decisions: byKey(plan), sets: new Map((plan?.sets ?? []).map((s) => [s.id, s])),
    numbers: setNumbers(plan?.decisions ?? []), history: plan?.history ?? NO_HISTORY };
}
const readView = () => { try { return settings.get(CULL_VIEW_KEY); } catch { return null; } };
// the arrangement, kept for the next plan
export function setView(view: CullView) {
  try { settings.set(CULL_VIEW_KEY, view); } catch { /* not kept */ }
  setCull({ view });
}
const focusMode = () => { try { return settings.get(FOCUS_MODE_KEY) !== "0"; } catch { return true; } };
// `alt`: the header was clicked with Alt, which counts for the three sections only
export const toggleFold = (key: string, alt = false) => {
  if (!SECTIONS.includes(key)) { setCull({ collapsed: toggleCollapsed(state.collapsed, key) }); return; }
  foldSections(toggleSection(state.collapsed, key, focusMode(), alt));
};
const foldSections = (collapsed: Set<string>) => {
  // a set folded away with its section is no longer the open one: Confirm and a drop would act on it unseen
  const hidden = state.open !== null && collapsed.has(sectionOf(state.sets.get(state.open)?.reviewed ?? false));
  setCull({ collapsed, ...(hidden ? { open: null } : {}) });
};
// a section opened under a drag, beside the others whatever Focus mode says, and folded again after it
export const springSection = (key: string, open: boolean) => {
  if (state.collapsed.has(key) === open) foldSections(toggleCollapsed(state.collapsed, key));
};
export const setFolds = (collapsed: Set<string>) => setCull({ collapsed });

// the same session with a decision or two changed (an override, an apply). a session no longer on show
// stays closed: the user left its review while the change ran
export function updatePlan(plan: CullPlan) {
  if (state.plan?.session.id !== plan.session.id) return;
  setCull({ plan, ...derive(plan), ...keepOpen(plan), ...keepPicked(plan) });
}
// a picked set that is gone (merged away, dissolved) is no longer picked
const keepPicked = (plan: CullPlan) => ({ picked: new Set(plan.sets.map((s) => s.id).filter((id) => state.picked.has(id))) });
export const pickSets = (ids: Iterable<number>) => setCull({ picked: new Set(ids) });
// the open set after the plan changed: it stays when it is still a set that shows, else the nearest one by index
function keepOpen(plan: CullPlan): { open: number | null } {
  return { open: openAfter(state.open, setIds(plan), state.plan ? setIds(state.plan) : []) };
}
// the ids of the plan's sets in display order
const setIds = (plan: CullPlan): number[] => [...setNumbers(plan.decisions).keys()];

// an edit's reply merged into the plan: the changed decisions and sets, the history, the open set kept or
// moved to the nearest remaining one. The grid's selection is pruned by cullEdits (rule R9)
export function applyEdit(r: CullEditResult) {
  const plan = state.plan;
  if (!plan || plan.session.id !== r.session.id) return;
  const next = withEdit(plan, r);
  setCull({ plan: next, ...derive(next), ...keepOpen(next), ...keepPicked(next) });
}
export const openSet = (set: number | null) => { if (state.open !== set) setCull({ open: set }); };
// the grid's selection and cursor, as the bars show them
export function mirrorSelection(sel: ReadonlySet<number>, cursor: number | null) {
  // two empty selections are the same: outside By set the page asks for a fresh empty Set on every render, and
  // each of those must not notify (it re-rendered the page, which asked again, until React gave up)
  if (state.cursor === cursor && (state.sel === sel || (state.sel.size === 0 && sel.size === 0))) return;
  // moving to another photo ends a pick of sets, so a key never acts on sets the user has left
  const same = state.cursor === cursor && state.sel.size === sel.size && [...sel].every((id) => state.sel.has(id));
  setCull({ sel, cursor, ...(same || !state.picked.size ? {} : { picked: new Set<number>() }) });
}
export const pickUp = (ids: number[]) => setCull({ tray: [...new Set(ids)] });
export const putBack = () => { if (state.tray.length) setCull({ tray: [] }); };
export const say = (live: string) => setCull({ live });
let toastId = 0;
export const showToast = (t: Omit<Toast, "id">) => setCull({ toast: { ...t, id: ++toastId }, live: t.text });
export const clearToast = () => { if (state.toast) setCull({ toast: null }); };
const lastEdit = (h: CullHistory) => undoEntry(h)?.seq ?? null;
export const setKeywordUndo = (run: (() => Promise<void>) | null) =>
  setCull({ keywordUndo: run && { after: lastEdit(state.history), run } });
// Undo takes the keywords back before any review edit made earlier; an edit made since goes first
export const keywordUndoNext = (s: CullState) => !!s.keywordUndo && s.keywordUndo.after === lastEdit(s.history);
// a grid preset applied since: Undo takes that back, and the keywords stay in More
export const passKeywordUndo = () => { if (state.keywordUndo) setCull({ keywordUndo: { ...state.keywordUndo, after: -1 } }); };
// once: it is gone while it runs, so a second press does nothing
export function undoKeywords(): Promise<void> {
  const undo = state.keywordUndo;
  if (!undo) return Promise.resolve();
  setCull({ keywordUndo: null });
  return undo.run();
}
export const openCheat = (cheat: boolean) => setCull({ cheat });
export const openDialog = (dialog: CullDialog | null) => setCull({ dialog, menu: null });
export const openMenu = (menu: CullMenu | null) => setCull({ menu });
export const setWalk = (walk: boolean) => { if (state.walk !== walk) setCull({ walk }); };
// the sessions whose Blurry photos stop was checked in this run of the app (a reopened review keeps it)
const blurCheckedSessions = new Set<number>();
export const blurCheckedFor = (session: number) => blurCheckedSessions.has(session);
export function setBlurChecked(checked: boolean) {
  const id = state.plan?.session.id;
  if (id === undefined) return;
  if (checked) blurCheckedSessions.add(id); else blurCheckedSessions.delete(id);
  if (state.blurChecked !== checked) setCull({ blurChecked: checked });
}
const eyesCheckedSessions = new Set<number>();
export function setEyesChecked(checked: boolean) {
  const id = state.plan?.session.id;
  if (id === undefined) return;
  if (checked) eyesCheckedSessions.add(id); else eyesCheckedSessions.delete(id);
  if (state.eyesChecked !== checked) setCull({ eyesChecked: checked });
}

// applied sessions the user cleared with Reset: kept on disk for Undo, but not shown again when their folder reopens in this run of the app
export const clearedSessions = new Set<number>();

// Discard review: the shown plan is closed and forgotten, so it is not restored when its folder reopens. An unapplied session is
// deleted; an applied one stays on disk for Undo (its flags are the user's now) and is only not shown again in this run of the app.
export function discardReview(session: { id: number; state: string }, deleteSession: (id: number) => Promise<unknown>) {
  clearedSessions.add(session.id);
  showPlan(null);
  setCull({ notice: finishAfter(state.notice, "dismiss") });
  if (session.state !== "applied") void deleteSession(session.id).catch(() => false);
}

// dismissing the result, or opening its review
export function endFinish(event: "dismiss" | "review") {
  setCull({ notice: finishAfter(state.notice, event) });
}

export const useCull = () => useSyncExternalStore(subscribe, cullState);
export const useDecision = (path: string, version?: number) =>
  useSyncExternalStore(subscribe, () => state.decisions.get(decisionKey(path, version)));
// the grid and lightbox review while a plan is shown
export const useReviewing = () => useSyncExternalStore(subscribe, () => state.plan !== null);
// the number a set is called by (its rank by first frame), the id itself before the sets are numbered
export const useSetNumber = (group: number | null | undefined) =>
  useSyncExternalStore(subscribe, () => (group === null || group === undefined ? null : state.numbers.get(group) ?? group));
export const setNumberOf = (group: number): number => state.numbers.get(group) ?? group;
// a photo picked up and not yet dropped (it is drawn dim)
export const useHeld = (imgid: number) => useSyncExternalStore(subscribe, () => state.tray.includes(imgid));
// the open set: the cursor's (its frames carry a ring for their decision)
export const useOpenSet = () => useSyncExternalStore(subscribe, () => state.open);

// ---- the fill: the timeline of a run's photos, drawn before anything is measured ----
// A run on cached photos ends in a moment; a timeline that appeared and was replaced at once would only flash. It is drawn
// only when the run is still measuring after this long.
export const FILL_DELAY_MS = 400;
let fillTimer: ReturnType<typeof setTimeout> | null = null;
const clearFillTimer = () => { if (fillTimer !== null) { clearTimeout(fillTimer); fillTimer = null; } };
export function startFill(photos: readonly { imgid: number; filename: string; path: string }[], delayMs = FILL_DELAY_MS) {
  clearFillTimer();
  const names = new Map<string, number[]>();
  for (const p of photos) names.set(p.filename, [...(names.get(p.filename) ?? []), p.imgid]);
  const paths = new Map(photos.map((p) => [p.path, p.imgid] as const));
  setCull({ fill: { ids: new Set(photos.map((p) => p.imgid)), names, paths, measured: new Set(), last: null, job: null, live: false, paused: false, shown: delayMs <= 0 } });
  if (delayMs > 0) {
    fillTimer = setTimeout(() => { fillTimer = null; if (state.fill && !state.fill.shown) setCull({ fill: { ...state.fill, shown: true } }); }, delayMs);
  }
}
// A progress event names the photo it measured by its full path; the file name alone (an event whose path is unknown)
// ticks every photo of that name, as two photos in different folders can share one. A run of thousands of cached
// photos sends thousands of events: each is one Set.add, and the page hears of them once a frame.
let notifyScheduled = false;
function scheduleNotify() {
  if (notifyScheduled) return;
  notifyScheduled = true;
  const later = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16);
  later(() => { notifyScheduled = false; if (state.fill) setCull({ fill: { ...state.fill } }); });
}
export function markMeasured(file: string, path?: string, job?: number) {
  const f = state.fill;
  if (!f || (job !== undefined && f.job !== job)) return;
  const one = path ? f.paths.get(path) : undefined;
  const ids = one !== undefined ? [one] : f.names.get(file);
  if (!ids) return;
  for (const id of ids) f.measured.add(id);
  f.last = ids[ids.length - 1];
  scheduleNotify();
}
export const setFillJob = (job: number) => { if (state.fill) state.fill.job = job; };
export const setFillLive = (live: boolean) => { if (state.fill) setCull({ fill: { ...state.fill, live } }); };
export const setFillPaused = (paused: boolean) => { if (state.fill && state.fill.paused !== paused) setCull({ fill: { ...state.fill, paused } }); };
export const endFill = () => { clearFillTimer(); if (state.fill) setCull({ fill: null }); };
// a photo of the run not measured yet is a quiet placeholder
export const useWaiting = (imgid: number) => useSyncExternalStore(subscribe, () => !!state.fill && state.fill.shown && state.fill.ids.has(imgid) && !state.fill.measured.has(imgid));
// every decision by photo, for the lightbox's Compare view (a new map after each edit)
export const useDecisions = () => useSyncExternalStore(subscribe, () => state.decisions);

// ---- the culls not applied yet ----
// The latest request wins, and a failed one keeps the list there is.
let unfinishedAsk = 0;
export async function loadUnfinished(load: () => Promise<CullUnfinished[]>) {
  const ask = ++unfinishedAsk;
  try {
    const unfinished = await load();
    if (ask === unfinishedAsk) setCull({ unfinished });
  } catch { /* the last list stays */ }
}
export const useUnfinished = () => useSyncExternalStore(subscribe, () => state.unfinished);
