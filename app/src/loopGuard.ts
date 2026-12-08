// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A layout effect that measures and sets state must not be able to run away: React ends a chain of synchronous
// updates at 50 with "Maximum update depth exceeded", which blanks the page. `allow()` is true for the first `limit`
// calls in a frame; past that it is false, and `later` is called once after the frame so the last call's work still
// happens, a frame late, instead of in the loop.
export function frameGuard(limit: number, later: () => void, frame: (cb: () => void) => unknown = (cb) => requestAnimationFrame(cb)) {
  let runs = 0, waiting = false;
  return {
    allow(): boolean {
      if (runs === 0) frame(() => { const skipped = runs > limit; runs = 0; waiting = false; if (skipped) later(); });
      runs++;
      if (runs <= limit) return true;
      waiting = true;
      return false;
    },
    get skipping() { return waiting; },
  };
}
