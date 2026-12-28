// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Unit tests for Session.pickModuleArea and Session.readModule stale-pick and
// stale-read guards (epoch change, before/dead state, mid-flight edits, errors).
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => storage.get(k) ?? null,
  setItem: (k, v) => storage.set(k, String(v)),
};
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "@immporter/api") return { url: "data:text/javascript,export const api={};", shortCircuit: true };
    if (spec === "@tauri-apps/api/core") return { url: "data:text/javascript,export const invoke = (...a) => globalThis.__invoke(...a);", shortCircuit: true };
    return next(spec, ctx);
  },
});
await import("./load-app-ts.mjs");

const { Session } = await import("../app/src/session.ts");
const { modules } = await import("../app/src/manifest.ts");

Session.prototype.loadMasks = async () => {};
Session.prototype.requestRender = () => {};
Session.prototype.refreshWb = async () => {};

function baseState() {
  const state = {};
  for (const m of modules) {
    if (state[m.op]) continue;
    const defaults = Object.fromEntries((m.fields ?? []).map((f) => [f, 0]));
    state[m.op] = { enabled: false, params: { ...defaults }, defaults };
  }
  return state;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function openSession(extraInvoke) {
  storage.clear();
  const errors = [];
  const state = baseState();
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === "open_image") return { imgid: 7, sensor_width: 128, sensor_height: 96, orientation: 0, raw: true, ldr: false, fresh: false, edited: false, look: null };
    if (cmd === "get_params") return { modules: state };
    if (cmd === "history") return [];
    if (cmd === "masks") return [];
    if (cmd === "spots") return { spots: [] };
    if (cmd === "hsl_custom") return { colors: [] };
    if (cmd === "settings_set") return null;
    if (extraInvoke) return extraInvoke(cmd, args);
    return {};
  };
  const session = await Session.open("test.arw", null, () => ({ width: 128, height: 96 }), () => {}, (e) => errors.push(e));
  return { session, errors };
}

const INST = { priority: 1, name: "filmicrgb" };

test("pickModuleArea gates arming, passes point mode, and delivers current replies/errors", async () => {
  let pickReply = { white_point_source: 4.2 };
  const calls = [];
  const { session, errors } = await openSession(async (cmd, args) => {
    calls.push({ cmd, args });
    if (pickReply instanceof Error) throw pickReply;
    return pickReply;
  });

  const armed = [];
  session.onModuleAreaPick = (cb, point) => armed.push({ cb, point });

  // Null epoch refuses to arm
  session.readoutEpoch = () => null;
  session.filmicPick(INST, "white_point_source", () => {});
  assert.equal(armed.length, 0);

  // Valid epoch arms area pick (point=false) and point pick (point=true)
  session.readoutEpoch = () => 11;
  const applied = [];
  session.filmicPick(INST, "white_point_source", (v) => applied.push(v));
  session.rgbLevelsPick(INST, 0, 2, () => {});
  assert.equal(armed.length, 2);
  assert.equal(armed[0].point, false);
  assert.equal(armed[1].point, true);

  await armed[0].cb([0.1, 0.2, 0.3, 0.4], false, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "filmic_pick");
  assert.equal(calls[0].args.epoch, 11);
  assert.deepEqual(applied, [{ white_point_source: 4.2 }]);

  // Current-epoch error is reported to onError
  pickReply = new Error("pick failed");
  await armed[0].cb([0.1, 0.2, 0.3, 0.4], false, false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /pick failed/);

  // Abandoned session refuses to arm
  session.abandon();
  session.filmicPick(INST, "white_point_source", () => {});
  assert.equal(armed.length, 2);
});

test("pickModuleArea drops stale replies and suppresses stale errors on epoch change or before mode", async () => {
  let d = deferred();
  let started = deferred();
  const { session, errors } = await openSession(() => {
    started.resolve();
    return d.promise;
  });

  let epoch = 20;
  session.readoutEpoch = () => epoch;
  let pickCb = null;
  session.onModuleAreaPick = (cb) => { pickCb = cb; };

  const applied = [];
  session.filmicPick(INST, "grey_point_source", (v) => applied.push(v));

  // Start pick, wait until backend call is in flight, then switch photo (epoch advances)
  const p1 = pickCb([0.2, 0.2, 0.5, 0.5], false, false);
  await started.promise;
  epoch = 21;
  d.resolve({ grey_point_source: 18.45 });
  await p1;
  assert.deepEqual(applied, [], "stale reply after epoch change must not apply");

  // Same for rejection after epoch change: must not invoke onError
  d = deferred();
  started = deferred();
  session.filmicPick(INST, "grey_point_source", (v) => applied.push(v));
  const p2 = pickCb([0.2, 0.2, 0.5, 0.5], false, false);
  await started.promise;
  epoch = 22;
  d.reject(new Error("aborted old photo"));
  await p2;
  assert.deepEqual(errors, [], "stale pick error must be suppressed");

  // Switching to before-mode mid-flight also drops reply
  d = deferred();
  started = deferred();
  session.filmicPick(INST, "grey_point_source", (v) => applied.push(v));
  const p3 = pickCb([0.2, 0.2, 0.5, 0.5], false, false);
  await started.promise;
  session.showBefore(() => false);
  d.resolve({ grey_point_source: 12.0 });
  await p3;
  assert.deepEqual(applied, [], "reply after showBefore must not apply");
});

test("readModule guards null/dead/before state, epoch change, mid-flight edits, and error propagation", async () => {
  let d = null;
  let started = null;
  const { session } = await openSession(async (cmd) => {
    if (cmd === "exposure_info" || cmd === "filmic_pick") {
      started?.resolve();
      return d.promise;
    }
    return {};
  });

  // Null epoch returns null immediately
  session.readoutEpoch = () => null;
  assert.equal(await session.exposureInfo(INST), null);

  let epoch = 30;
  session.readoutEpoch = () => epoch;

  // Normal read returns backend value
  d = deferred();
  started = deferred();
  const r1 = session.exposureInfo(INST);
  await started.promise;
  d.resolve({ exposure: 0.5 });
  assert.deepEqual(await r1, { exposure: 0.5 });

  // Epoch change mid-flight returns null
  d = deferred();
  started = deferred();
  const r2 = session.exposureInfo(INST);
  await started.promise;
  epoch = 31;
  d.resolve({ exposure: 1.5 });
  assert.equal(await r2, null);

  // Epoch change mid-flight swallows rejection instead of throwing
  d = deferred();
  started = deferred();
  const r3 = session.exposureInfo(INST);
  await started.promise;
  epoch = 32;
  d.reject(new Error("stale read failure"));
  assert.equal(await r3, null);

  // Current-epoch rejection rethrows
  d = deferred();
  started = deferred();
  const r4 = session.exposureInfo(INST);
  await started.promise;
  d.reject(new Error("real read failure"));
  await assert.rejects(r4, /real read failure/);

  // Mid-flight edit advances pipeActivity -> readModule returns null
  d = deferred();
  started = deferred();
  const r5 = session.exposureInfo(INST);
  await started.promise;
  session.set("exposure", 0.25);
  d.resolve({ exposure: 0.25 });
  assert.equal(await r5, null);

  // a render that is no edit (a pan, the base) reads again, not nothing
  await session.settled();
  d = deferred();
  started = deferred();
  const r6 = session.exposureInfo(INST);
  await started.promise;
  const first = d;
  d = deferred();
  started = deferred();
  await session.pump();
  first.resolve({ exposure: 1 });
  await started.promise;
  d.resolve({ exposure: 2 });
  assert.deepEqual(await r6, { exposure: 2 });

  // Abandoned session returns null
  session.abandon();
  assert.equal(await session.filmicAuto(INST), null);
});
