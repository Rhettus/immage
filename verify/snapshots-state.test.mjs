// SPDX-License-Identifier: GPL-3.0-or-later
// The History panel's snapshot lists (app/src/snapshots.ts): per photo, newest first, named and capped.
//   node --test verify/snapshots-state.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SNAPSHOTS, addSnapshot, keepSnapshots, removeSnapshot, renameSnapshot, snapshotsOf,
} from "../app/src/snapshots.ts";

const take = (all, imgid, id, name = "Exposure") => addSnapshot(all, imgid, { id, snap: 100 + id, name, time: id });
const names = (all, imgid) => snapshotsOf(all, imgid).map((s) => s.name);
const ids = (all, imgid) => snapshotsOf(all, imgid).map((s) => s.id);

test("lists are per photo, newest first", () => {
  const all = take(take(take(new Map(), 1, 1, "original"), 2, 2), 1, 3);
  assert.deepEqual(ids(all, 1), [3, 1]);
  assert.deepEqual(ids(all, 2), [2]);
  assert.deepEqual(ids(all, 9), []);
});

test("a name taken twice is numbered", () => {
  let all = take(take(take(new Map(), 1, 1), 1, 2), 1, 3);
  assert.deepEqual(names(all, 1), ["Exposure 3", "Exposure 2", "Exposure"]);
  // another photo's names do not count
  all = take(all, 2, 4);
  assert.deepEqual(names(all, 2), ["Exposure"]);
});

test("rename trims, and an empty name keeps the old one", () => {
  const all = take(new Map(), 1, 1);
  assert.deepEqual(names(renameSnapshot(all, 1, 1, "  Warm  "), 1), ["Warm"]);
  assert.equal(renameSnapshot(all, 1, 1, "   "), all);
});

test("a photo keeps at most ten", () => {
  let all = new Map();
  for (let id = 1; id <= MAX_SNAPSHOTS + 2; id++) all = take(all, 1, id);
  assert.equal(MAX_SNAPSHOTS, 10);
  assert.equal(snapshotsOf(all, 1).length, 10);
  assert.equal(ids(all, 1)[0], 12);
});

test("removing the last one leaves no list", () => {
  const all = removeSnapshot(take(new Map(), 1, 1), 1, 1);
  assert.equal(all.size, 0);
});

test("only what the engine holds is kept", () => {
  const all = take(take(take(new Map(), 1, 1), 1, 2), 1, 3);
  // 3 was taken after the engine was asked
  assert.deepEqual(ids(keepSnapshots(all, 1, [1, 2], [2]), 1), [3, 2]);
  assert.equal(keepSnapshots(all, 1, [1, 2, 3], [1, 2, 3]), all);
});
