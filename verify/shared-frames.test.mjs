// SPDX-License-Identifier: GPL-3.0-or-later
// Unit tests for sharedFrames.ts: preference persistence, Linux shmFrame path +
// fallback retry, and WebView2 sharedbufferreceived buffer lifetime & timeout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

let renderImpl = async () => makeHeader(2, 2);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') {
      return {
        url: 'data:text/javascript,export async function invoke(cmd, args){ if (cmd === "render") return globalThis.__render(args); return {}; }',
        shortCircuit: true,
      };
    }
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');

function makeHeader(w, h, extraBytes = 0) {
  const buf = new ArrayBuffer(64 + extraBytes);
  const v = new DataView(buf);
  v.setUint32(0, w, true);
  v.setUint32(4, h, true);
  return buf;
}

const BASE_REQ = { width: 2, height: 2, edits: [{ op: 'exposure', params: { exposure: 0.5 }, enabled: true }] };

test('Linux shmFrame transport: reads frame buffer and falls back to invoke retry on mismatch', async () => {
  const seenNames = [];
  const calls = [];
  let shmReply = null;
  globalThis.window = {
    immageFrame: (name) => {
      seenNames.push(name);
      return shmReply;
    },
    setTimeout,
    clearTimeout,
  };
  globalThis.__render = async (args) => {
    calls.push(args);
    return makeHeader(2, 2);
  };

  const mod = await import(`../app/src/sharedFrames.ts?shm=1`);
  assert.equal(mod.sharedFramesAvailable, true);
  assert.equal(mod.loadSharedFrames(), true);

  // 1. Happy path: shmFrame returns FRAME_HEAD (64) + 2*2*4 = 80 bytes.
  const full = new Uint8Array(80);
  new DataView(full.buffer).setUint32(0, 2, true);
  new DataView(full.buffer).setUint32(4, 2, true);
  full[64] = 0xAB;
  shmReply = full;
  const out = await mod.renderFrame(BASE_REQ);
  assert.equal(mod.frameTransport(), 'shared');
  assert.equal(new Uint8Array(out)[64], 0xAB);
  assert.equal(seenNames.length, 1);
  assert.match(seenNames[0], /^immage-frame-[0-9a-f]{16}-1$/);

  // 2. Mismatch/missing shm file -> marks failed, retries with edits: null via invoke.
  shmReply = null;
  const fallbackBuf = makeHeader(2, 2, 16);
  let callNum = 0;
  globalThis.__render = async (args) => {
    calls.push(args);
    return ++callNum === 1 ? makeHeader(2, 2) : fallbackBuf;
  };
  const retried = await mod.renderFrame(BASE_REQ);
  assert.equal(mod.frameTransport(), 'invoke');
  assert.equal(retried.byteLength, 80);
  assert.equal((calls.at(-1).request ?? calls.at(-1)).edits, null);

  // 3. Subsequent call stays on invoke until storeSharedFrames(true) resets failed.
  calls.length = 0;
  globalThis.__render = async (args) => { calls.push(args); return fallbackBuf; };
  await mod.renderFrame(BASE_REQ);
  assert.equal((calls[0].request ?? calls[0]).shared, undefined);

  mod.storeSharedFrames(false);
  assert.equal(mod.loadSharedFrames(), false);
  mod.storeSharedFrames(true);
  assert.equal(mod.loadSharedFrames(), true);
});

test('WebView2 sharedbufferreceived: copies & releases buffer immediately, handles early arrival and timeout', async () => {
  let listener = null;
  const released = [];
  const timeouts = [];
  globalThis.window = {
    chrome: {
      webview: {
        addEventListener(type, fn) { if (type === 'sharedbufferreceived') listener = fn; },
        releaseBuffer(buf) { released.push(buf); },
      },
    },
    setTimeout(fn, ms) {
      const id = timeouts.length + 1;
      timeouts.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timeouts.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
  };

  const mod = await import(`../app/src/sharedFrames.ts?wv2=1`);
  assert.equal(mod.sharedFramesAvailable, true);
  assert.ok(listener, 'sharedbufferreceived listener registered');

  // 1. Buffer arrives BEFORE render reply (early arrival) and is released immediately.
  const src1 = new Uint8Array(80);
  src1[64] = 0x55;
  globalThis.__render = async (args) => {
    const id = (args.request ?? args).shared;
    listener({ getBuffer: () => src1.buffer, additionalData: { frame: id } });
    // Mutating src1 after release proves sharedFrames sliced its own copy.
    src1[64] = 0x00;
    return makeHeader(2, 2);
  };
  const early = await mod.renderFrame(BASE_REQ);
  assert.equal(mod.frameTransport(), 'shared');
  assert.equal(new Uint8Array(early)[64], 0x55);
  assert.equal(released.length, 1);
  assert.equal(released[0], src1.buffer);

  // 2. Buffer arrives AFTER render reply -> resolves pending promise and clears timeout.
  let pendingId = 0;
  globalThis.__render = async (args) => {
    pendingId = (args.request ?? args).shared;
    return makeHeader(2, 2);
  };
  const p = mod.renderFrame(BASE_REQ);
  await new Promise((r) => setImmediate(r));
  const src2 = new Uint8Array(80);
  src2[64] = 0x77;
  listener({ getBuffer: () => src2.buffer, additionalData: { frame: pendingId } });
  const late = await p;
  assert.equal(new Uint8Array(late)[64], 0x77);
  assert.equal(timeouts.at(-1).cleared, true);

  // 3. Missing buffer triggers 2000ms timeout, rejects, and disables shared transport.
  const pFail = mod.renderFrame(BASE_REQ);
  await new Promise((r) => setImmediate(r));
  const lastTimer = timeouts.at(-1);
  assert.equal(lastTimer.ms, 2000);
  lastTimer.fn();
  await assert.rejects(pFail, /shared memory never came/);

  // Next call uses invoke transport because failed=true.
  const seen = [];
  globalThis.__render = async (args) => { seen.push(args); return makeHeader(2, 2, 16); };
  await mod.renderFrame(BASE_REQ);
  assert.equal(mod.frameTransport(), 'invoke');
  assert.equal((seen[0].request ?? seen[0]).shared, undefined);
});
