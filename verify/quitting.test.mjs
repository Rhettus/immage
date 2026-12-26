// SPDX-License-Identifier: GPL-3.0-or-later
// The page's part of quitting (app/src/quitting.ts): the open photo is saved in its turn, and what it says to Rust
// (src-tauri/src/quit.rs, tested there).
//   node --test verify/quitting.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EngineTurns } from "../app/src/engineTurn.ts";
import { Quitting } from "../app/src/quitting.ts";

const tick = () => new Promise((r) => setTimeout(r, 5));
const page = (save) => {
  const p = { steps: [], views: [], busy: false, turns: new EngineTurns() };
  p.quitting = new Quitting({
    step: (s) => p.steps.push(s), busy: () => p.busy, turn: (run) => p.turns.run(run), save,
    show: (v) => p.views.push(v?.why ?? null),
  });
  return p;
};

test("the photo is saved, and nothing opens after it", async () => {
  let saved = 0, opened = false;
  const p = page(async (sending) => { await tick(); sending(); saved++; });
  p.quitting.asked("save");
  assert.deepEqual(p.steps, ["opening"], "heard at once");
  void p.turns.run(() => { opened = true; });
  await tick(); await tick();
  assert.equal(saved, 1);
  assert.deepEqual(p.steps, ["opening", "saving", "saving", "done"]);
  assert.equal(opened, false);
});

test("a batch goes first, and has no limit", async () => {
  const p = page(async () => {});
  let end;
  p.busy = true;
  void p.turns.run(() => new Promise((r) => { end = r; }));
  p.quitting.asked("save");
  await tick();
  assert.deepEqual(p.steps, ["busy"]);
  p.busy = false;
  p.quitting.waits();
  assert.deepEqual(p.steps, ["busy", "opening"]);
  end();
  await tick();
  assert.deepEqual(p.steps.slice(2), ["saving", "done"]);
  p.quitting.waits();
  assert.equal(p.steps.length, 4, "nothing is waited for any more");
});

test("a failed save asks, and Keep gives the photo back", async () => {
  let fail = true, opened = 0;
  const p = page(async () => { if (fail) throw Error("disk full"); });
  p.quitting.asked("save");
  await tick();
  assert.deepEqual([p.steps.at(-1), p.views.at(-1)], ["failed", "failed"]);
  p.quitting.keep();
  await tick();
  assert.deepEqual([p.steps.at(-1), p.views.at(-1)], ["keep", null]);
  await p.turns.run(() => { opened++; });
  assert.equal(opened, 1);
  // quitting again saves again
  fail = false;
  p.quitting.asked("save");
  await tick();
  assert.equal(p.steps.at(-1), "done");
});

test("asked again, the page says where it is, and nothing once kept open", async () => {
  const p = page(async () => { throw Error("no"); });
  p.quitting.asked("save");
  await tick();
  p.quitting.asked("still");
  assert.deepEqual(p.steps.slice(-2), ["failed", "failed"]);
  p.quitting.keep();
  await tick();
  const n = p.steps.length;
  p.quitting.asked("still");
  assert.equal(p.steps.length, n);
});

test("Quit anyway, from the first second and after a failure", async () => {
  const p = page(async () => { throw Error("no"); });
  p.quitting.asked("camera");
  assert.deepEqual([p.views, p.steps], [["camera"], []]);
  p.quitting.anyway();
  assert.deepEqual(p.steps, ["skipShot"], "the shot alone: the edit is still saved");
  p.quitting.asked("save");
  await tick();
  let opened = false;
  p.quitting.anyway();
  void p.turns.run(() => { opened = true; });
  await tick();
  assert.equal(p.steps.at(-1), "anyway");
  assert.equal(opened, false);
});
