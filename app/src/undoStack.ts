// SPDX-License-Identifier: GPL-3.0-or-later
// The undo stack's pure steps, kept apart from App.tsx so they can be tested.
// Each returns the steps it dropped, which the caller releases.

export type UndoStack<T> = { past: T[]; future: T[]; key: string; at: number };

export const UNDO_LIMIT = 200;

export function editGroup(ids: string[], gesture?: number): string {
  const key = [...ids].sort().join(",");
  return gesture === undefined ? key : `gesture:${gesture}:${key}`;
}

export function startsEditStep(u: Pick<UndoStack<unknown>, "key" | "at">, key: string, now: number, gesture?: number): boolean {
  return key !== u.key || (gesture === undefined && now - u.at > 1000);
}

// darktable's truncate (ctrl+click compress): the steps above the current one
// (redo) go, those below stay undoable
export function truncateRedo<T>(u: UndoStack<T>): T[] {
  const dropped = u.future;
  u.future = [];
  u.key = "";
  return dropped;
}

// Start over: one step carrying a batch snapshot, which redo no longer
// follows. past is kept to UNDO_LIMIT
export function pushBatchStep<T extends { batch?: { token: number; recovery: boolean } }>(
  u: UndoStack<T>, before: T, batch: { token: number; recovery: boolean }): T[] {
  const dropped = truncateRedo(u);
  before.batch = batch;
  u.past.push(before);
  if (u.past.length > UNDO_LIMIT) dropped.push(...u.past.splice(0, 1));
  return dropped;
}

// A step the window's assistant opens (assistantLive.ts): the state before its
// first change, pushed as any step is, with the redo list taken aside rather
// than released, so a call that turns out to change nothing can give it back.
// A redo step can hold a batch snapshot, which cannot be had again once released.
export type AsideStep<T> = { snap: T; future: T[] };

export function pushAside<T>(u: UndoStack<T>, snap: T): { step: AsideStep<T>; dropped: T[] } {
  const step = { snap, future: u.future };
  u.future = [];
  u.key = "";
  u.past.push(snap);
  return { step, dropped: u.past.length > UNDO_LIMIT ? u.past.splice(0, 1) : [] };
}

// How an assistant step ended: kept (the call changed the photo), undone by
// the user (or dropped by the limit), or removed because nothing changed
export type AsideOutcome = "kept" | "undone" | "removed";

// The step's end, checked in this order: undone by the user (or dropped by the
// limit), changed, or not. Returns the steps the caller releases, and the
// outcome. The step is found by identity: the user's own steps may have followed it.
export function finishAside<T extends { label: string }>(u: UndoStack<T>, step: AsideStep<T>, changed: boolean,
                                                         label: string | null): { released: T[]; outcome: AsideOutcome } {
  const at = u.past.indexOf(step.snap);
  const aside = step.future;
  step.future = [];
  if (at < 0) return { released: aside, outcome: "undone" };
  if (changed) {
    if (label !== null && label !== step.snap.label) step.snap.label = label;
    return { released: aside, outcome: "kept" };
  }
  u.past.splice(at, 1);
  // on top, and nothing undone since: the redo list is as the user left it
  if (at === u.past.length && !u.future.length) {
    u.future = aside;
    u.key = "";
    return { released: [], outcome: "removed" };
  }
  return { released: aside, outcome: "removed" };
}
