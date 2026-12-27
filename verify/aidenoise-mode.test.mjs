// SPDX-License-Identifier: GPL-3.0-or-later
// AI Denoise in place is opted into: DNG files are the default, only the
// user's yes to the warning changes that, and pastes, presets, new-photo
// defaults and the assistant leave the edit out before it. then the queue
// that prepares photos for the edit (app/src/aidenoiseQueue.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

let handlers = {}, calls = [];
globalThis.__invoke = async (cmd, args) => { calls.push([cmd, args]); return handlers[cmd]?.(args) ?? null; };
globalThis.__listeners = {};
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async(n,f)=>{globalThis.__listeners[n]=f;return()=>{}};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const M = await import('../app/src/denoiseMode.ts');
const { newPhotoDefaults } = await import('../app/src/pasteDefaults.ts');
const Q = await import('../app/src/aidenoiseQueue.ts');

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const EDIT = { exposure: 1, aidn_on: 1, aidn_amount: 80, aidn_detail: 40 };

test('DNG files are the default, whatever is stored but a yes', () => {
  settings.remove?.('immage.aidenoiseMode');
  assert.equal(M.loadDenoiseMode(), 'dng');
  for (const v of ['', 'dng', 'on', 'INPLACE']) { settings.set('immage.aidenoiseMode', v); assert.equal(M.inPlaceAllowed(), false, v); }
});

test('the switch asks, and only a yes turns it on', async () => {
  settings.set('immage.aidenoiseMode', 'dng');
  M.chooseDenoiseMode('inplace');
  assert.equal(M.inPlaceAsked(), 'switch');
  assert.equal(M.loadDenoiseMode(), 'dng', 'nothing changes while it asks');
  M.answerInPlace(false);
  assert.equal(M.inPlaceAsked(), null);
  assert.equal(M.loadDenoiseMode(), 'dng');
  const yes = M.allowInPlace('paste');
  assert.equal(M.inPlaceAsked(), 'paste');
  M.answerInPlace(true);
  assert.equal(await yes, true);
  assert.equal(M.loadDenoiseMode(), 'inplace');
  assert.equal(await M.allowInPlace('switch'), true);
  assert.equal(M.inPlaceAsked(), null, 'allowed already: no question');
  M.chooseDenoiseMode('dng');
  assert.equal(M.loadDenoiseMode(), 'dng');
  M.answerInPlace(true);
  assert.equal(M.loadDenoiseMode(), 'dng', 'an answer to no question changes nothing');
});

test('a second question answers the first with no', async () => {
  const first = M.allowInPlace('paste'), second = M.allowInPlace('switch');
  assert.equal(await first, false);
  M.answerInPlace(false);
  assert.equal(await second, false);
});

test('the edit is found and left out of settings to paste, and nothing else is', () => {
  const clip = { values: { ...EDIT }, advanced: [{ op: 'aidenoise' }, { op: 'sharpen' }], autoWB: true };
  assert.equal(M.turnsOnInPlace(clip), true);
  assert.equal(M.turnsOnInPlace({ values: {}, advanced: [{ op: 'aidenoise' }] }), true);
  assert.equal(M.turnsOnInPlace({ values: {} }, [{ op: 'aidenoise' }]), true);
  assert.equal(M.turnsOnInPlace({ values: { aidn_on: 0, aidn_amount: 100 } }), false);
  const without = M.withoutInPlace(clip);
  assert.deepEqual(without, { values: { exposure: 1 }, advanced: [{ op: 'sharpen' }], autoWB: true });
  assert.equal(M.turnsOnInPlace(without), false);
  assert.equal(clip.values.aidn_on, 1, 'the clip itself keeps it');
  assert.deepEqual(M.modulesWithoutInPlace([{ op: 'aidenoise' }, { op: 'agx' }]), [{ op: 'agx' }]);
});

test('a new-photo preset puts the edit on no photo while it is not allowed', () => {
  const preset = { id: 'p', name: 'P', group: 'g', values: { ...EDIT } };
  settings.set('immage.aidenoiseMode', 'dng');
  assert.equal(newPhotoDefaults(preset).preset.values.aidn_on, undefined);
  assert.equal(newPhotoDefaults(preset).preset.values.exposure, 1);
  settings.set('immage.aidenoiseMode', 'inplace');
  assert.equal(newPhotoDefaults(preset).preset.values.aidn_on, 1);
  settings.set('immage.aidenoiseMode', 'dng');
});

// ---- the queue: prepares end when the test says, or when they are cancelled
let ready, prepares = new Map();
async function engine() {
  // the last test's engine goes, and with it what it was preparing
  Q.reset(); Q.hold(false);
  for (const p of [...prepares.values()]) p.fail('the engine exited');
  await tick();
  ready = new Set(); prepares = new Map(); calls = [];
  handlers = {
    aidenoise_status: ({ imgids }) => ({ photos: imgids.map((imgid) => ({ imgid, state: ready.has(imgid) ? 'ready' : 'missing', enabled: true })) }),
    aidenoise_prepare: ({ imgid }) => new Promise((ok, no) => prepares.set(imgid, {
      done: () => { prepares.delete(imgid); ready.add(imgid); ok({}); }, fail: (e) => { prepares.delete(imgid); no(e); } })),
    aidenoise_cancel: ({ imgid }) => { prepares.get(imgid)?.fail('cancelled'); return null; },
  };
}
const kind = (id) => Q.planeState(id).kind;
const asked = (cmd) => calls.filter(([c]) => c === cmd).map(([, a]) => a.imgid);

test('the open photo is prepared, then shown', async () => {
  await engine();
  const shown = []; Q.setOnReady((id) => shown.push(id));
  void Q.want('open', 1, '/a.orf', true); await tick();
  assert.equal(kind(1), 'preparing');
  globalThis.__listeners['aidenoise-progress']({ payload: { imgid: 1, done: 0.4 } });
  assert.equal(Q.planeState(1).done, 0.4);
  prepares.get(1).done(); await tick();
  assert.equal(kind(1), 'ready');
  assert.deepEqual(shown, [1]);
});

test('stepping through photos prepares only the one stopped on', async () => {
  await engine();
  for (const id of [1, 2, 3, 4]) { void Q.want('open', id, `/${id}.orf`, true); await tick(); }
  assert.equal(kind(4), 'preparing');
  assert.deepEqual([1, 2, 3].map(kind), ['unknown', 'unknown', 'unknown']);
  assert.deepEqual([...prepares.keys()], [4]);
});

test('a photo left for one without the edit is finished', async () => {
  await engine();
  void Q.want('open', 1); await tick();
  Q.unwant('open'); await tick();
  assert.deepEqual(asked('aidenoise_cancel'), []);
  prepares.get(1).done(); await tick();
  assert.equal(kind(1), 'ready');
});

test('turning the switch off stops it, and on again prepares it', async () => {
  await engine();
  void Q.want('open', 1); await tick();
  Q.unwant('open', 1); await tick();
  assert.deepEqual(asked('aidenoise_cancel'), [1]);
  assert.equal(kind(1), 'unknown');
  void Q.want('open', 1); await tick();
  assert.equal(kind(1), 'preparing');
  // off and on before the stop has got through
  Q.unwant('open', 1); void Q.want('open', 1); await tick();
  assert.equal(kind(1), 'preparing');
  assert.equal(prepares.size, 1);
});

test('Stop stays stopped until Prepare', async () => {
  await engine();
  void Q.want('open', 1); await tick();
  Q.stop(1); await tick();
  assert.equal(kind(1), 'stopped');
  void Q.want('open', 1); await tick();
  assert.equal(kind(1), 'stopped');
  Q.retry(1); await tick();
  assert.equal(kind(1), 'preparing');
});

test('a DNG being denoised goes first', async () => {
  await engine();
  void Q.want('open', 1); await tick();
  Q.hold(true); await tick();
  assert.equal(prepares.size, 0);
  assert.equal(kind(1), 'waiting');
  Q.hold(false); await tick();
  assert.equal(kind(1), 'preparing');
});

test('a failure is told and retried; an engine restart forgets every photo', async () => {
  await engine();
  void Q.want('open', 1); await tick();
  prepares.get(1).fail('disk full'); await tick();
  assert.deepEqual(Q.planeState(1), { kind: 'failed', error: 'disk full' });
  Q.retry(1); await tick();
  assert.equal(kind(1), 'preparing');
  const old = prepares.get(1);
  Q.reset();
  assert.equal(kind(1), 'unknown');
  void Q.want('open', 1); await tick();
  old.fail('the engine exited'); await tick();
  assert.equal(kind(1), 'preparing', 'the new engine\'s photo 1, not the old one\'s failure');
});

test('the export preview and the open photo take turns', async () => {
  await engine();
  void Q.want('open', 1); await tick();
  void Q.want('export', 2); await tick();
  assert.deepEqual([kind(1), kind(2)], ['preparing', 'waiting']);
  prepares.get(1).done(); await tick();
  assert.equal(kind(2), 'preparing');
  Q.unwant('export'); await tick();
  assert.equal(kind(2), 'preparing', 'nothing else waits, so it is finished');
});
