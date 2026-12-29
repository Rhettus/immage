// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The engine has one photo open, and its requests name none. Whatever opens,
// closes or replaces that photo takes a turn here, in the order asked for, so
// an open and a batch never interleave. A turn must not wait for another turn:
// inside one, App.tsx calls openFileNow and closePhotoNow directly
export class EngineTurns {
  private last: Promise<unknown> = Promise.resolve();
  run<T>(turn: () => Promise<T> | T): Promise<T> {
    const run = this.last.then(turn);
    this.last = run.catch(() => {});
    return run;
  }
}
