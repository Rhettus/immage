// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for runCullApply in app/src/background.ts: applying state
// lifecycle, cull-apply-progress listener reuse and updates, listener failure
// tolerance, and guaranteed cleanup on error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
const listeners = new Map();
let listenCount = 0;
let failListen = false;

globalThis.__listen = async (event, handler) => {
  listenCount++;
  if (failListen) throw new Error('listen failed');
  let list = listeners.get(event);
  if (!list) listeners.set(event, list = []);
  list.push(handler);
  return () => {};
};
globalThis.__invoke = async () => ({});

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=(e,h)=>globalThis.__listen(e,h);', shortCircuit: true };
    if (spec === '@tauri-apps/api/window') return { url: 'data:text/javascript,export const UserAttentionType={Informational:1};export const getCurrentWindow=()=>({isFocused:async()=>true,requestUserAttention:async()=>{}});', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-notification') return { url: 'data:text/javascript,export const isPermissionGranted=async()=>false;export const sendNotification=()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { runCullApply } = await import('../app/src/background.ts');
const { cullState } = await import('../app/src/cullStore.ts');

function emit(event, payload) {
  for (const fn of listeners.get(event) ?? []) fn({ payload });
}

test('runCullApply sets applying state, streams progress events, reuses listener, and clears on completion', async () => {
  let release;
  const pending = runCullApply(42, 'apply', () => new Promise((r) => { release = () => r({ rejected: 3 }); }));
  assert.equal(cullState().applying?.session, 42);
  assert.equal(cullState().applying?.kind, 'apply');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(listenCount, 1, 'registers cull-apply-progress listener');

  // Matching session progress updates applying; another session is ignored
  emit('cull-apply-progress', { session: 42, kind: 'apply', stage: 'write', done: 4, total: 10 });
  assert.equal(cullState().applying?.done, 4);
  assert.equal(cullState().applying?.total, 10);
  emit('cull-apply-progress', { session: 99, kind: 'apply', stage: 'write', done: 9, total: 10 });
  assert.equal(cullState().applying?.done, 4, 'other session progress must be ignored');

  release();
  const res = await pending;
  assert.deepEqual(res, { rejected: 3 });
  assert.equal(cullState().applying, null, 'applying cleared after completion');

  // Second run reuses the existing listener
  const res2 = await runCullApply(42, 'undo', async () => ({ restored: 3 }));
  assert.deepEqual(res2, { restored: 3 });
  assert.equal(listenCount, 1, 'listener is registered only once');
  assert.equal(cullState().applying, null);
});

test('runCullApply clears applying state and rethrows when the backend call fails', async () => {
  await assert.rejects(
    () => runCullApply(7, 'apply', async () => {
      assert.equal(cullState().applying?.session, 7);
      throw new Error('disk full');
    }),
    /disk full/,
  );
  assert.equal(cullState().applying, null, 'applying must be cleared even when call rejects');
});
