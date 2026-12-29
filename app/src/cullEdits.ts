// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Editing an Auto Cull's sets by hand, the page's side. The backend (cull_review.rs) holds the rules and runs
// every edit as one history entry; this file sends them (`runEdit`), merges the reply into the plan, keeps the
// grid's cursor and selection where the user expects them, and says what happened in a toast and in the live
// region. Undo, redo and a jump in the history are here too. The photos on screen are the grid's (App.tsx),
// reached through `setBridge`, so nothing here knows about React.
import { loadMergeConfirm } from "./cullDefaults";
import { loadCullLearn } from "./cullLearn";
import { commands, type CullChange, type CullDecision, type CullEdit, type CullEditResult, type CullStatus, type MoveTarget } from "./commands";
import type { CullKey } from "./cullKeys";
import { errorText } from "./cullError";
import {
  alreadyThere, BLUR, blurStopOf, canRedoEdit, canUndoEdit, compareFrameKeys, cursorAfterLeave, decisionKey, labelKey, labelVars, nextToReview, redoEntry, reviewProgress,
  sectionOf, setsInOrder, undoEntry, type Stop,
} from "./cullModel";
import { applyEdit, cullState, keywordUndoNext, undoKeywords, updatePlan, openCheat, openDialog, openMenu, openSet, pickSets, pickUp, putBack, say, setCull, setWalk, showToast, toggleFold } from "./cullStore";
import { formatNumber, t } from "./i18n";
import type { ImageEntry } from "./library";

// what the review needs from the grid: its selection and cursor (imgids), the photos of the arrangement, and
// the library entries an edit on an applied session rewrote
export type ReviewBridge = {
  selection: () => ReadonlySet<number>;
  cursor: () => number | null;
  // sets the selection and the cursor (the keyboard's photo); `reveal` scrolls the cursor into view
  select: (ids: Iterable<number>, cursor?: number | null, reveal?: boolean) => void;
  // the decision of a photo of the arrangement, and the photo of a decision
  decision: (imgid: number) => CullDecision | undefined;
  imgidOf: (d: CullDecision) => number | undefined;
  // the photos on screen, in order
  displayed: () => number[];
  onChanges: (changes: CullChange[]) => void;
  // the tile of a photo, for placing a menu
  tileRect: (imgid: number) => DOMRect | null;
  // the library entry of a decision's photo, for thumbnails
  entry?: (d: CullDecision) => ImageEntry | undefined;
};
let bridge: ReviewBridge | null = null;
export const setBridge = (b: ReviewBridge | null) => { bridge = b; };
export const reviewBridge = () => bridge;

// ---- text -----------------------------------------------------------------------------------------------

// a label or note from the backend as words: `cull.history.keep_one` and its args
// an `error` argument may be a key the backend names (cull.error.*): worded here, in the user's language
export const labelText = (l: { key: string; args: { [k in string]: string } }): string =>
  t(labelKey(l), labelVars(l.args.error === undefined ? l : { ...l, args: { ...l.args, error: errorText(l.args.error) } }));

// the last entry's text, then the notes: what the toast and the live region say
export function toastOf(r: Pick<CullEditResult, "history" | "notes">): { text: string; notes: string[] } {
  const h = r.history;
  const entry = h.cursor > 0 ? h.entries[h.cursor - 1] : null;
  return { text: entry ? labelText(entry.label) : "", notes: r.notes.map(labelText) };
}
const joined = (text: string, notes: string[]) => [text, ...notes].filter(Boolean).join(" ");

const changed = (r: CullEditResult) => r.decisions.length > 0 || r.sets.length > 0 || r.removedSets.length > 0;

// ---- the cursor and the targets --------------------------------------------------------------------------

// the lightbox's photo while it is open over the review: the one photo every action and menu is about,
// whether or not its tile is on screen (a folded reject)
let held: number | null = null;
export const holdTarget = (id: number | null) => { held = id; };

// the photos an action is about: the lightbox's photo, else every photo of the picked sets, else the selection, else the cursor photo
export function targetIds(): number[] {
  const b = bridge;
  if (!b) return [];
  if (held !== null) return [held];
  const picked = pickedSets();
  if (picked.length) return picked.flatMap(membersOf).flatMap((d) => b.imgidOf(d) ?? []);
  const shown = new Set(b.displayed());
  const sel = [...b.selection()].filter((id) => shown.has(id));
  const c = b.cursor();
  return sel.length ? sel : c !== null && shown.has(c) ? [c] : [];
}
export function targetDecisions(): CullDecision[] {
  const b = bridge;
  return b ? targetIds().flatMap((id) => { const d = b.decision(id); return d ? [d] : []; }) : [];
}
export const cursorDecision = (): CullDecision | undefined => {
  const c = held ?? bridge?.cursor();
  return c !== null && c !== undefined ? bridge?.decision(c) : undefined;
};
// the place a frame is in for the selection (rule R9): its set, or the singles
const placeOf = (d: CullDecision | undefined): string | null => (d ? (d.group === null ? "single" : `set:${d.group}`) : null);

// the members of a set in frame order, from the plan
export function membersOf(set: number): CullDecision[] {
  return [...cullState().decisions.values()].filter((d) => d.group === set).sort(compareFrameKeys);
}
// the sets picked together, in the order of their numbers
export function pickedSets(): number[] {
  const s = cullState();
  return [...s.picked].sort((a, b) => (s.numbers.get(a) ?? a) - (s.numbers.get(b) ?? b));
}
export const bestOf = (set: number): CullDecision | undefined => membersOf(set).find((d) => d.best);

// the frame a set's review opens on: its Best, else its first frame
export const leadOf = (set: number): CullDecision | undefined => bestOf(set) ?? membersOf(set)[0];

// Opens the culling lightbox in Compare on a set, from the review bar. The lightbox then walks the plan's sets even when the grid
// is in Folder order (`walk`). The open request goes out after the store's re-render: the lightbox looks the photo up in the list
// it was last given, which only holds every set's frames once `walk` has reached it.
export function openSetCompare(set: Stop): boolean {
  const d = set === BLUR ? blurStopOf(cullState().decisions.values()).find((x) => reviewBridge()?.entry?.(x)) : leadOf(set), e = d && reviewBridge()?.entry?.(d);
  if (!e) return false;
  setWalk(true);
  window.setTimeout(() => window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: e.imgid, compare: true } })), 0);
  return true;
}

// a set's neighbors by display number
export function neighbor(set: number, dir: 1 | -1): number | null {
  const s = cullState();
  if (!s.plan) return null;
  const order = setsInOrder(s.plan.decisions, s.plan.sets);
  const at = order.findIndex((x) => x.id === set);
  return at < 0 ? null : order[at + dir]?.id ?? null;
}

// ---- running an edit --------------------------------------------------------------------------------------

// edits that move frames or sets drop the selection, as rule R9 says; a plain decision keeps it
const KEEPS_SELECTION = new Set<CullEdit["type"]>(["setStatus", "flip", "makeBest", "limits", "keepAll", "bestOnly", "revert", "review"]);

// after an edit: the cursor stays on the frame it was on, or, when the frame left its set, on the nearest frame
// of the set it was in; a split takes the cursor with the frame into the new set
function settle(edit: CullEdit | "history", before: { cursor: number | null; order: number[]; place: string | null }) {
  const b = bridge;
  if (!b) return;
  let cursor = before.cursor;
  if (cursor !== null) {
    const d = b.decision(cursor);
    const now = placeOf(d);
    if (now !== before.place && !(edit !== "history" && edit.type === "split")) {
      const here = new Set(before.order.filter((id) => placeOf(b.decision(id)) === before.place));
      cursor = cursorAfterLeave(before.order, cursor, here);
    }
  }
  const keep = edit !== "history" && KEEPS_SELECTION.has(edit.type);
  const sel = keep ? [...b.selection()].filter((id) => b.decision(id)) : [];
  b.select(cursor !== null ? (sel.includes(cursor) || !sel.length ? [...new Set([...sel, cursor])] : sel) : sel, cursor);
  if (cursor !== null && typeof window !== "undefined") window.dispatchEvent(new CustomEvent("cull-reveal", { detail: { imgid: cursor } }));
}

// Edits and history steps run one at a time, in the order asked: each reads the plan the one before left, so a key
// pressed while an edit is in flight waits its turn instead of being dropped (or run on a stale plan)
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
// when the edits asked for so far are through: an Apply or Undo of the cull waits for them, as each may still be writing
// photos to the library
export const editsDone = (): Promise<unknown> => queue;
// sends one edit; the toast says what it did, with its notes. `quiet` skips the toast (a review toggle's own words)
export function runEdit(edit: CullEdit, o: { onChanges?: (c: CullChange[]) => void; quiet?: boolean } = {}): Promise<CullEditResult | null> {
  const learnFromReviews = loadCullLearn();
  const asked = askedOf();
  return serial(() => sendEdit(edit, o, learnFromReviews && loadCullLearn(), asked));
}
// the cull an edit or a history step was asked for. another may be on show by the time its turn comes, and ids are
// small numbers that mean other photos there: it is dropped then
const askedOf = () => cullState().plan?.session.id;
async function sendEdit(edit: CullEdit, o: { onChanges?: (c: CullChange[]) => void; quiet?: boolean }, learnFromReviews: boolean, asked: number | undefined): Promise<CullEditResult | null> {
  const s = cullState();
  if (!s.plan || s.plan.session.id !== asked || s.applying) return null;
  const before = { cursor: bridge?.cursor() ?? null, order: bridge?.displayed() ?? [], place: placeOf(cursorDecision()) };
  try {
    const r = await commands.cullEdit(s.plan.session.id, edit, learnFromReviews);
    if (!changed(r)) return r;
    applyEdit(r);
    settle(edit, before);
    if (r.changes.length) (o.onChanges ?? bridge?.onChanges)?.(r.changes);
    if (!o.quiet) {
      const { text, notes } = toastOf(r);
      // an edit of many sets can have a note for each: the first ones say it
      showToast({ text, notes: notes.slice(0, 4), undo: true, error: false });
      setCull({ live: joined(text, notes.slice(0, 4)) });
    }
    return r;
  } catch (e) {
    showToast({ text: errorText(e), notes: [], undo: false, error: true });
    return null;
  }
}

// one history step back or forward, or a jump to any point of it
function stepHistory(run: (id: number) => Promise<CullEditResult>, text: string): Promise<void> {
  const asked = askedOf();
  return serial(() => sendStep(run, text, asked));
}
async function sendStep(run: (id: number) => Promise<CullEditResult>, text: string, asked: number | undefined) {
  const s = cullState();
  if (!s.plan || s.plan.session.id !== asked || s.applying) return;
  const before = { cursor: bridge?.cursor() ?? null, order: bridge?.displayed() ?? [], place: placeOf(cursorDecision()) };
  try {
    const r = await run(s.plan.session.id);
    // the photos in hand may no longer be where they were
    if (s.tray.length) putBack();
    if (!changed(r) && r.history.cursor === s.history.cursor) return;
    applyEdit(r);
    settle("history", before);
    if (r.changes.length) bridge?.onChanges(r.changes);
    showToast({ text, notes: [], undo: false, error: false });
  } catch (e) {
    showToast({ text: errorText(e), notes: [], undo: false, error: true });
  }
}
// the Undo key: Keyword keepers' last Apply when nothing was edited since, else the last edit
export const undoLast = () => keywordUndoNext(cullState()) ? undoKeywords() : undoEdit();
export const undoEdit = () => {
  const h = cullState().history;
  if (!canUndoEdit(h)) return Promise.resolve();
  const what = labelText(undoEntry(h)!.label);
  return stepHistory((id) => commands.cullEditUndo(id), t("cull.edit.undone", { what }));
};
export const redoEdit = () => {
  const h = cullState().history;
  if (!canRedoEdit(h)) return Promise.resolve();
  const what = labelText(redoEntry(h)!.label);
  return stepHistory((id) => commands.cullEditRedo(id), t("cull.edit.redone", { what }));
};
export function jumpEdit(cursor: number) {
  const h = cullState().history;
  if (cursor === h.cursor || cursor < 0 || cursor > h.entries.length) return Promise.resolve();
  const entry = cursor < h.cursor ? h.entries[h.cursor - 1] : h.entries[cursor - 1];
  const what = entry ? labelText(entry.label) : t("cull.edit.historyStart");
  return stepHistory((id) => commands.cullEditJump(id, cursor), t(cursor < h.cursor ? "cull.edit.undone" : "cull.edit.redone", { what }));
}

// ---- the decisions ----------------------------------------------------------------------------------------

// Keep, Reject, Flip on the targets; the library's own Y, N and B of the lightbox and Compare come through here
export const decide = (ids: number[], status: CullStatus) => ids.length ? runEdit({ type: "setStatus", decisionIds: ids, status }) : Promise.resolve(null);
export const flip = (ids: number[]) => ids.length ? runEdit({ type: "flip", decisionIds: ids }) : Promise.resolve(null);
// X: one photo flips between keep and reject; a selection is rejected as the bar's Reject does, or kept again
// when every one of it is already rejected, so a mixed selection never ends up half and half
export const flipOrReject = (ds: readonly CullDecision[]) => ds.length === 1 ? flip([ds[0].id])
  : decide(ds.map((d) => d.id), ds.every((d) => d.status === "reject") ? "keep" : "reject");
export const makeBest = (id: number) => runEdit({ type: "makeBest", decisionId: id });
export const revert = (ids: number[]) => ids.length ? runEdit({ type: "revert", decisionIds: ids }) : Promise.resolve(null);
// a photo's call from Compare, the lightbox and the grid's menu: a Best, or a status
export const decideOne = (d: CullDecision, status: CullStatus, best: boolean | null, onChanges?: (c: CullChange[]) => void) =>
  runEdit(best === true && d.group !== null ? { type: "makeBest", decisionId: d.id } : { type: "setStatus", decisionIds: [d.id], status }, { onChanges });

export const moveTo = (ids: number[], target: MoveTarget) => ids.length ? runEdit({ type: "move", decisionIds: ids, target }) : Promise.resolve(null);
export const removeFromSet = (ds: CullDecision[]) => moveTo(ds.filter((d) => d.group !== null).map((d) => d.id), { type: "single" });
export const newSetFrom = (ids: number[]) => moveTo(ids, { type: "newSet" });
export const splitAt = (d: CullDecision) => d.group === null ? Promise.resolve(null) : runEdit({ type: "split", set: d.group, atDecisionId: d.id });
export const isFirstFrame = (d: CullDecision) => d.group === null || membersOf(d.group)[0]?.id === d.id;
export const merge = (a: number, b: number, best: number | null) => runEdit({ type: "merge", a, b, bestDecisionId: best });
export const setLimits = (set: number, min: number | null, max: number | null) => runEdit({ type: "limits", set, min, max });
export const setLimitsAll = (min: number | null, max: number | null) => runEdit({ type: "limitsAll", min, max });
export const keepAll = (set: number) => runEdit({ type: "keepAll", set });
export const bestOnly = (set: number) => runEdit({ type: "bestOnly", set });
export const markReviewed = (sets: number[], reviewed: boolean) => runEdit({ type: "review", sets, reviewed });

// ---- whole sets: a set's menu and a set dragged on another ---------------------------------------------------
// Each is one edit, so one Undo takes it back however many sets it was about.

// Ctrl or Cmd on a set's card picks it with the others, or lets it go
export function togglePicked(set: number) {
  const next = new Set(cullState().picked);
  if (!next.delete(set)) next.add(set);
  pickSets(next);
  say(t("cull.sets.selected", { n: next.size }));
}
// the sets an action on `set` is about: all the picked ones when it is one of them, else itself
export const setTargets = (set: number): number[] => (cullState().picked.has(set) ? pickedSets() : [set]);

const framesOf = (sets: readonly number[]) => sets.flatMap(membersOf);
const idsOf = (ds: readonly CullDecision[]) => ds.map((d) => d.id);
export const keepSets = (sets: number[]) => sets.length === 1 ? keepAll(sets[0]) : decide(idsOf(framesOf(sets)), "keep");
export const bestOnlySets = (sets: number[]) => sets.length === 1 ? bestOnly(sets[0])
  : decide(idsOf(framesOf(sets.filter(bestOf)).filter((d) => d.status === "keep" && !d.best)), "reject");
export const rejectSets = (sets: number[]) => decide(idsOf(framesOf(sets)), "reject");
export const dissolveSets = (sets: number[]) => moveTo(idsOf(framesOf(sets)), { type: "single" });
export const revertSets = (sets: number[]) => revert(idsOf(framesOf(sets).filter((d) => d.edited)));

// selects every photo of a set, its folded rejects too: the selection only holds photos on screen
export function selectSet(set: number) {
  const b = bridge;
  if (!b) return;
  const ids = membersOf(set).flatMap((d) => b.imgidOf(d) ?? []);
  if (!ids.length) return;
  const collapsed = new Set(cullState().collapsed);
  collapsed.delete(`drawer-rej:${set}`);
  setCull({ open: set, collapsed, picked: new Set() });
  b.select(ids, ids[0]);
}

// how sharp a frame is: crispness, else the planner's merit
const sharp = (d: CullDecision) => d.reading.crispness ?? d.merit ?? 0;
// the frame a set offers as the best of a merge: its best, else its sharpest (a set whose frames are all rejected has no best)
export const mergeCandidate = (set: number): CullDecision | undefined => bestOf(set) ?? [...membersOf(set)].sort((x, y) => sharp(y) - sharp(x))[0];
// the sharpest of the sets' candidates; the first of equals
export const mergeWinner = (sets: readonly number[]): CullDecision | undefined =>
  sets.flatMap((s) => mergeCandidate(s) ?? []).reduce<CullDecision | undefined>((a, b) => (a && sharp(a) >= sharp(b) ? a : b), undefined);
export async function mergeSets(sets: number[], best: number | null) {
  const r = await (sets.length === 2 ? merge(sets[0], sets[1], best) : runEdit({ type: "mergeMany", sets, bestDecisionId: best }));
  // the pick was for this merge: the set that is left is not picked
  if (r && cullState().picked.size) pickSets([]);
  return r;
}
export const askMerge = (sets: number[], drop = false) => {
  if (sets.length > 1) openDialog({ kind: "merge", a: sets[0], b: sets[1], more: sets.slice(2), drop });
};

// where a dragged set can be dropped, as the grid's `data-drop-set`: another set (its rejects count as the set), or the singles
export const setDropZone = (pressed: number, value: string): string | null => {
  const to = value.replace(/^reject:/, "");
  return to === String(pressed) ? null : to;
};
// a set, with the others picked, dropped on another set or on the singles
export function dropSets(pressed: number, value: string): Promise<unknown> {
  const s = cullState();
  if (!s.plan || s.applying) return Promise.resolve();
  const dragged = setTargets(pressed).filter((x) => s.sets.has(x));
  if (!dragged.length) return Promise.resolve();
  if (value === "single") return dissolveSets(dragged);
  const to = Number(value);
  if (!s.sets.has(to)) return Promise.resolve();
  const all = [...new Set([...dragged, to])];
  if (all.length < 2) return Promise.resolve();
  // several sets always ask: it is a bigger change than the pair the user chose not to be asked about
  if (all.length > 2 || loadMergeConfirm()) { askMerge(all, all.length === 2); return Promise.resolve(); }
  return mergeSets(all, mergeWinner(all)?.id ?? null);
}
export const dragSetsLabel = (pressed: number): string => {
  const sets = setTargets(pressed);
  return sets.length > 1 ? t("cull.sets.selected", { n: sets.length }) : t("cull.group.set", { n: formatNumber(cullState().numbers.get(pressed) ?? pressed) });
};

// the menu of a set, or of every picked set when it is one of them. A right-click on a set outside the pick ends the pick
export function openSetMenu(set: number, at: { x: number; y: number; end?: boolean; opener?: HTMLElement | null }) {
  if (cullState().applying) return;
  if (cullState().picked.size && !cullState().picked.has(set)) pickSets([]);
  openMenu({ kind: "set", sets: setTargets(set), ...at });
}
// the keyboard's context menu on a set's card or header: under it
export function setMenuFrom(el: Element | null): boolean {
  const host = el?.closest<HTMLElement>("[data-set-menu]");
  if (!host) return false;
  const r = host.getBoundingClientRect();
  openSetMenu(Number(host.dataset.setMenu), { x: r.left + 12, y: Math.min(r.bottom - 34, window.innerHeight - 60), opener: el as HTMLElement });
  return true;
}

// ---- pick up and drop -------------------------------------------------------------------------------------

export function pickUpTargets() {
  const ids = targetIds();
  if (!ids.length) return;
  pickUp(ids);
  say(t("cull.tray.inHand", { n: ids.length }));
}
// the tray's photos into a set, no set, or a new one; one that is already there says so and keeps the tray
export async function dropTray(target: MoveTarget) {
  const s = cullState();
  if (!s.tray.length || !bridge) return;
  const ds = s.tray.flatMap((id) => { const d = bridge!.decision(id); return d ? [d] : []; });
  if (alreadyThere(ds, ds.map((d) => d.id), target)) { showToast({ text: t("cull.tray.already"), notes: [], undo: false, error: false }); return; }
  const r = await moveTo(ds.map((d) => d.id), target);
  if (r) putBack();
}
export const putBackTray = () => { putBack(); say(""); };

// photos dragged onto a zone of the grid: a set (its header or tiles), the singles, or a set's rejects
export async function dropOn(value: string, imgids: number[]) {
  const b = bridge;
  if (!b) return;
  const ds = imgids.flatMap((id) => { const d = b.decision(id); return d ? [d] : []; });
  if (!ds.length) return;
  const ids = ds.map((d) => d.id);
  if (value.startsWith("reject:")) { await decide(ids, "reject"); return; }
  const target: MoveTarget = value === "single" ? { type: "single" } : { type: "set", set: Number(value) };
  if (alreadyThere(ds, ids, target)) { showToast({ text: t("cull.tray.already"), notes: [], undo: false, error: false }); return; }
  await moveTo(ids, target);
}

// ---- reviewing --------------------------------------------------------------------------------------------

// scrolls the grid to a set's header (the open set at the top, the one before it in view when that fits)
export const revealSet = (set: number) => { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("cull-reveal", { detail: { set } })); };

// puts the cursor on a set's best frame (else its first), opens it and scrolls to it
export function focusSet(set: number) {
  const b = bridge;
  if (!b) return;
  const d = bestOf(set) ?? membersOf(set)[0];
  const id = d ? b.imgidOf(d) : undefined;
  openSet(set);
  // a set in a folded section opens the section first, and is scrolled to once it is drawn
  const s = cullState(), section = sectionOf(s.sets.get(set)?.reviewed ?? false);
  const folded = s.view === "set" && s.collapsed.has(section);
  if (folded) toggleFold(section);
  if (id !== undefined) b.select([id], id, false);
  if (folded) setTimeout(() => revealSet(set), 0); else revealSet(set);
}
export const progressLine = (): string => {
  const s = cullState();
  const p = reviewProgress(s.sets.values());
  return t("cull.review.progress", { done: p.done, n: p.total });
};

// Mark reviewed, then the next set that is not, wrapping; says so and where it went
export async function confirmNext() {
  const s = cullState();
  const set = s.open ?? cursorDecision()?.group ?? null;
  if (set === null || !s.plan) return;
  if (!s.sets.get(set)?.reviewed) {
    const r = await markReviewed([set], true);
    if (!r) return;
  }
  const now = cullState();
  if (!now.plan) return;
  const next = nextToReview(setsInOrder(now.plan.decisions, now.plan.sets), set);
  if (next === null) { showToast({ text: t("cull.review.allDone"), notes: [], undo: true, error: false }); return; }
  focusSet(next);
  const text = t("cull.review.confirmedNext");
  showToast({ text, notes: [], undo: true, error: false });
  setCull({ live: `${text}. ${progressLine()}` });
}
export async function setReviewed(set: number, reviewed: boolean) {
  const r = await markReviewed([set], reviewed);
  if (r) say(`${labelText(r.history.entries[r.history.cursor - 1].label)}. ${progressLine()}`);
}

// ---- the keys ---------------------------------------------------------------------------------------------

// where a menu for the cursor photo is placed: under its tile
export function cursorMenuAt(kind: "move" | "frame" | "more"): void {
  const b = bridge;
  const c = held ?? b?.cursor();
  if (!b || c === null || c === undefined) return;
  // in the lightbox, over its More button
  const more = held !== null ? document.querySelector(".lbc-more")?.getBoundingClientRect() : undefined;
  const r = b.tileRect(c);
  const ids = targetIds();
  if (more) { openMenu({ kind, x: more.left, y: more.top - 8, ids, opener: document.activeElement as HTMLElement | null }); return; }
  openMenu({ kind, x: r ? r.left + 12 : 80, y: r ? r.bottom - 40 : 80, ids, opener: document.activeElement as HTMLElement | null });
}

// runs a key the page owns (cullKeys.ts); true when it did something, so the key is consumed
export function runKey(key: CullKey): boolean {
  const s = cullState();
  if (!s.plan || s.applying) return false;
  const ds = targetDecisions();
  const cursor = cursorDecision();
  switch (key) {
    case "compare": {
      // a photo of a set opens the set's Compare; any other photo leaves C to the editor's own compare
      const set = cursor?.group ?? ds.find((d) => d.group !== null)?.group ?? s.open;
      const d = cursor ?? ds.find((x) => x.group !== null);
      const imgid = d ? bridge?.imgidOf(d) : null;
      if (set === null || set === undefined || imgid === null || imgid === undefined) return false;
      window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid, compare: true } }));
      return true;
    }
    case "keep": if (!ds.length) return false; void decide(ds.map((d) => d.id), "keep"); return true;
    case "reject": if (!ds.length) return false; void decide(ds.map((d) => d.id), "reject"); return true;
    case "flip": if (!ds.length) return false; void flipOrReject(ds); return true;
    case "best": { const d = cursor ?? ds[0]; if (!d) return false; void makeBest(d.id); return true; }
    case "remove": if (!ds.some((d) => d.group !== null)) return false; void removeFromSet(ds); return true;
    case "moveMenu": if (!ds.length) return false; cursorMenuAt("move"); return true;
    case "newSet": if (ds.length < 2) return false; void newSetFrom(ds.map((d) => d.id)); return true;
    case "split": if (!cursor || cursor.group === null || isFirstFrame(cursor)) return false; void splitAt(cursor); return true;
    case "mergeNext": case "mergePrev": {
      const set = cursor?.group ?? s.open;
      if (set === null || set === undefined) return false;
      const other = neighbor(set, key === "mergeNext" ? 1 : -1);
      if (other === null) { say(t("cull.menu.mergeNone")); return true; }
      openDialog({ kind: "merge", a: set, b: other });
      return true;
    }
    case "pickUp": if (!ds.length) return false; pickUpTargets(); return true;
    case "drop": {
      if (!s.tray.length) return false;
      const set = s.open ?? cursor?.group ?? null;
      void dropTray(set === null ? { type: "single" } : { type: "set", set });
      return true;
    }
    case "putBack": putBackTray(); return true;
    case "clearSelection":
      if (s.picked.size) { pickSets([]); say(""); return true; }
      bridge?.select(bridge.cursor() !== null ? [bridge.cursor()!] : [], bridge.cursor()); return true;
    case "toggleSelect": {
      const c = bridge?.cursor();
      if (!bridge || c === null || c === undefined) return false;
      const sel = new Set(bridge.selection());
      if (!sel.delete(c)) { sel.add(c); }
      // one place only (rule R9): a photo from another place starts the selection over; the cursor photo is
      // never left unselected, as the grid's arrows would then start from the first photo
      const here = placeOf(bridge.decision(c));
      const kept = [...sel].filter((id) => placeOf(bridge!.decision(id)) === here);
      bridge.select(kept.length ? kept : [c], c);
      return true;
    }
    case "confirmNext": void confirmNext(); return true;
    case "unreview": {
      const set = s.open ?? cursor?.group ?? null;
      if (set === null) return false;
      void setReviewed(set, false);
      return true;
    }
    case "undoEdit": void undoLast(); return true;
    case "redoEdit": void redoEdit(); return true;
    case "cheatSheet": openCheat(true); return true;
    case "ask": cursorMenuAt("more"); return true;
    case "frameMenu": if (!ds.length) return false; cursorMenuAt("frame"); return true;
    default: return false;
  }
}

// the key of a photo in the plan's decisions, for tests and the grid
export const keyOf = (d: Pick<CullDecision, "path" | "version">) => decisionKey(d.path, d.version);

// a new cull of the same folder keeps the user's changes where the same photos still belong together: the backend
// carries them (one history entry, "Carried over from the earlier cull") and reports what it kept and dropped. Asked for
// every re-run: only the backend knows, once the new cull is there, whether the user had changed the earlier one. It
// waits for an edit still being sent, and edits made meanwhile wait for it
export const carryOver = (from: number, to: number) => serial(() => sendCarry(from, to));
async function sendCarry(from: number, to: number) {
  try {
    const r = await commands.cullCarryEdits(from, to);
    if (r.carried + r.dropped === 0) return;
    const next = await commands.cullSession(to);
    if (next && cullState().plan?.session.id === to) updatePlan(next);
    const text = t("cull.carry.kept", { kept: r.carried, total: r.carried + r.dropped });
    showToast({ text, notes: r.dropped > 0 ? [t("cull.carry.dropped", { n: r.dropped })] : [], undo: r.carried > 0, error: false });
  } catch (e) {
    // the earlier cull was discarded, so there is nothing to carry
    if (String(e) === "no such cull session") return;
    showToast({ text: errorText(e), notes: [], undo: false, error: true });
  }
}
