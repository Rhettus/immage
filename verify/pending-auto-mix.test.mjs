// SPDX-License-Identifier: GPL-3.0-or-later
// The B&W Mix's Auto between its click and the color frame it reads (app/src/pendingAutoMix.ts).
//   node --test verify/pending-auto-mix.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { PendingAutoMix } from "../app/src/pendingAutoMix.ts";

// as Session.bypass: a photo being left takes no new bypass, but ends one
const photo = () => ({ closing: false, bypassed: false,
  bypass(op, on) { assert.equal(op, "colorequal"); if (!on || !this.closing) this.bypassed = on; } });

test("the next frame of its own photo is read once", () => {
  const auto = new PendingAutoMix(), a = photo();
  assert.ok(auto.start(a));
  assert.ok(a.bypassed && auto.waiting);
  assert.equal(auto.start(a), false);
  assert.ok(auto.take(a));
  assert.ok(!a.bypassed && !auto.waiting);
  assert.equal(auto.take(a), false);
});

test("the next photo's frame is not read", () => {
  const auto = new PendingAutoMix(), a = photo(), b = photo();
  auto.start(a);
  assert.equal(auto.take(b), false);
  assert.ok(!a.bypassed && !b.bypassed);
  assert.equal(auto.take(b), false);
  assert.ok(auto.start(b));
});

test("a photo being left gets its conversion back, and no mix", () => {
  const auto = new PendingAutoMix(), a = photo();
  auto.start(a);
  a.closing = true;
  assert.equal(auto.take(a), false);
  assert.ok(!a.bypassed);
  assert.equal(auto.start(a), false);
  a.closing = false;
  auto.start(a);
  auto.drop();
  assert.ok(!a.bypassed);
  assert.equal(auto.take(a), false);
});
