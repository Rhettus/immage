// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

type AutoSession = { closing: boolean; bypass(op: string, on: boolean): void };

// Auto waiting for the photo's next whole frame, rendered with the conversion
// bypassed so that it is in color. it belongs to the photo it was asked for:
// one left before that frame arrives drops it, and its next frame is not read
export class PendingAutoMix<S extends AutoSession> {
  private owner: S | null = null;
  get waiting() { return !!this.owner; }
  start(s: S) {
    if (this.owner || s.closing) return false;
    this.owner = s;
    s.bypass("colorequal", true);
    return true;
  }
  // the photo is being left: its conversion returns, should it stay open
  drop() {
    const s = this.owner;
    this.owner = null;
    s?.bypass("colorequal", false);
  }
  // a whole frame of `current` arrived: whether to read the mix from it
  take(current: S | null) {
    const s = this.owner;
    if (!s) return false;
    this.drop();
    return s === current && !s.closing;
  }
}
