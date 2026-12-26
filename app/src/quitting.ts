// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The page's part of quitting (src-tauri/src/quit.rs, which waits for it):
// asked to save, it takes the engine's photo after whatever has it now, saves
// and closes it, and keeps it, so nothing opens while Immage goes
import type { QuitStep } from "./bindings";

// what quitting waits for, as the dialog says it
export type QuitView =
  | { why: "camera" | "changes" | "photo" | "saving" }
  | { why: "failed"; error: string };

type Page = {
  step(step: QuitStep): void;
  // a batch is running, or the user is asked something
  busy(): boolean;
  turn(run: () => Promise<void>): Promise<void>;
  // `sending`: everything before the save is done, and it goes out now
  save(sending: () => void): Promise<void>;
  show(view: QuitView | null): void;
};

export class Quitting {
  private waiting = false;
  private camera = false;
  // what Rust was told last, while it waits
  private last: QuitStep | null = null;
  private answered: ((leave: boolean) => void) | null = null;
  private page: Page;
  constructor(page: Page) { this.page = page; }

  private say(step: QuitStep) {
    this.last = step === "keep" ? null : step;
    this.page.step(step);
  }

  asked(what: "camera" | "save" | "still") {
    if (what === "still") { if (this.last) this.page.step(this.last); return; }
    this.camera = what === "camera";
    if (this.camera) { this.page.show({ why: "camera" }); return; }
    this.waiting = true;
    this.waits();
    void this.page.turn(async () => {
      this.waiting = false;
      this.say("saving");
      this.page.show({ why: "saving" });
      try {
        await this.page.save(() => this.say("saving"));
      } catch (e) {
        const answer = new Promise<boolean>((resolve) => { this.answered = resolve; });
        this.page.show({ why: "failed", error: String(e) });
        this.say("failed");
        const leave = await answer;
        this.answered = null;
        if (!leave) {
          this.page.show(null);
          this.say("keep");
          return;
        }
        this.say("anyway");
        return new Promise(() => {});
      }
      this.say("done");
      // the turn is not given back
      return new Promise(() => {});
    });
  }

  // still behind another turn: what for may have changed
  waits() {
    if (!this.waiting) return;
    const busy = this.page.busy();
    this.say(busy ? "busy" : "opening");
    this.page.show({ why: busy ? "changes" : "photo" });
  }

  anyway() {
    if (this.answered) this.answered(true);
    // the edit is still saved
    else if (this.camera) this.page.step("skipShot");
    else this.say("anyway");
  }

  keep() { this.answered?.(false); }
}
