// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The timer behind an inline Undo line: it counts down and dismisses the line, and waits while the pointer
// or the keyboard focus is on it.
export const UNDO_MS = 5000;
// after a hold ends, at least this much of the line is left, so moving the pointer away is not the
// same as dismissing it
export const UNDO_FLOOR_MS = 2000;

export type Clock = { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void; now: () => number };
const real: Clock = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), now: () => Date.now() };

// Counts down `ms` and calls `expire` once. Hover and focus each hold it (`hold(reason)`); it runs again
// when the last hold is released. `start` begins a new countdown (also while held: it then waits).
export function createUndoTimer(expire: () => void, ms = UNDO_MS, clock: Clock = real) {
  const holds = new Set<string>();
  let left = ms, handle: unknown = null, armedAt = 0, live = false;
  const stop = () => { if (handle !== null) { clock.clear(handle); handle = null; left = Math.max(0, left - (clock.now() - armedAt)); } };
  const arm = () => {
    if (!live || handle !== null || holds.size) return;
    armedAt = clock.now();
    handle = clock.set(() => { handle = null; live = false; holds.clear(); expire(); }, left);
  };
  return {
    start() { stop(); live = true; left = ms; arm(); },
    hold(reason: string) { if (!live) return; stop(); holds.add(reason); },
    release(reason: string) { if (!holds.delete(reason) || holds.size) return; left = Math.max(left, Math.min(ms, UNDO_FLOOR_MS)); arm(); },
    cancel() { stop(); live = false; holds.clear(); },
    get running() { return handle !== null; },
    get held() { return holds.size > 0; },
  };
}
