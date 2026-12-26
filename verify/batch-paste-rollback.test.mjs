// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for batchPaste.ts: rollbackBatch (clean abort + release,
// partial recovery failure retaining token, abort throwing retaining token),
// runReset rollback on mid-batch error, and target/editOnlyMode/validateAiPaste helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.__invoke = async () => ({});
globalThis.window = {};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') {
      return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    }
    if (spec === '@immporter/api') {
      return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    }
    if (spec.startsWith('@tauri-apps/')) {
      return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const BP = await import('../app/src/batchPaste.ts');

test('rollbackBatch: clean abort forwards updates, releases token, and returns recovery:false', async () => {
  const calls = [];
  const updates = [
    { imgid: 10, edited: false, error: null },
    { imgid: 11, edited: true, error: null },
  ];
  globalThis.__invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'paste_batch' && args.action === 'abort') return { updates };
    if (cmd === 'paste_batch' && args.action === 'release') return {};
    throw new Error(`unexpected command ${cmd}`);
  };

  const saved = [];
  const res = await BP.rollbackBatch(42, new Error('disk full'), (u) => saved.push(u));
  assert.equal(res.token, null);
  assert.equal(res.recovery, false);
  assert.match(res.error, /disk full; batch rolled back/);
  assert.deepEqual(saved, updates);
  assert.deepEqual(calls.map((c) => [c.cmd, c.args.action, c.args.token]), [
    ['paste_batch', 'abort', 42],
    ['paste_batch', 'release', 42],
  ]);
});

test('rollbackBatch: partial recovery failure keeps token, skips release, and reports failure count', async () => {
  const calls = [];
  const updates = [
    { imgid: 10, edited: true, error: null },
    { imgid: 11, edited: true, error: 'permission denied' },
    { imgid: 12, edited: true, error: 'I/O error' },
  ];
  globalThis.__invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'paste_batch' && args.action === 'abort') return { updates };
    throw new Error(`unexpected command ${cmd} (${args?.action})`);
  };

  const saved = [];
  const res = await BP.rollbackBatch(77, new Error('paste failed'), (u) => saved.push(u));
  assert.equal(res.token, 77, 'token must be retained so Undo can retry recovery');
  assert.equal(res.recovery, true);
  assert.match(res.error, /paste failed; recovery failed for 2 photo\(s\)\. Undo retries recovery\./);
  assert.deepEqual(saved, updates);
  assert.deepEqual(calls.map((c) => [c.cmd, c.args.action]), [['paste_batch', 'abort']]);
});

test('rollbackBatch: abort throwing retains token and reports recovery error', async () => {
  const calls = [];
  globalThis.__invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'paste_batch' && args.action === 'abort') throw new Error('engine gone');
    throw new Error(`unexpected command ${cmd}`);
  };

  const saved = [];
  const res = await BP.rollbackBatch(91, new Error('write error'), (u) => saved.push(u));
  assert.equal(res.token, 91);
  assert.equal(res.recovery, true);
  assert.match(res.error, /write error; recovery failed: .*engine gone\. Undo retries recovery\./);
  assert.deepEqual(saved, []);
  assert.deepEqual(calls.map((c) => [c.cmd, c.args.action]), [['paste_batch', 'abort']]);
});

test('runReset: rolls back on mid-batch historyDiscard failure and resets kept to 0', async () => {
  const actions = [];
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'paste_batch') {
      actions.push(args.action);
      if (args.action === 'begin-metadata') return { token: 5 };
      if (args.action === 'abort') return { updates: [{ imgid: 1, edited: true, error: null }] };
      if (args.action === 'release') return {};
    }
    if (cmd === 'history_discard') {
      if (args.imgid === 1) return { edited: false, sidecar_kept: true };
      throw new Error('sidecar locked');
    }
    throw new Error(`unexpected command ${cmd}`);
  };

  const saved = [];
  const progress = [];
  const res = await BP.runReset(
    [{ imgid: 1, path: '/a.dng' }, { imgid: 2, path: '/b.dng' }],
    (done, total) => progress.push([done, total]),
    (u) => saved.push(u),
    async () => ({}),
  );
  assert.equal(res.token, null);
  assert.equal(res.recovery, false);
  assert.equal(res.kept, 0);
  assert.match(res.error, /sidecar locked; batch rolled back/);
  assert.deepEqual(actions, ['begin-metadata', 'abort', 'release']);
  assert.deepEqual(progress, [[0, 2], [1, 2]]);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].imgid, 1);
});

test('pasteTargets, resetTargets, transformTargets, validateAiPaste, and editOnlyMode', () => {
  const imgs = [
    { imgid: 1, path: '/a.raw', edited: true, remote: false },
    { imgid: 2, path: '/b.jpg', edited: false, remote: false },
    { imgid: 3, path: '/c.raw', edited: true, remote: true },
    { imgid: 1, path: '/a.raw', edited: true, remote: false }, // duplicate imgid
  ];
  const isRemote = (i) => i.remote;

  // Selection filters and deduplicates while counting skipped remote photos.
  const pt = BP.pasteTargets(imgs, new Set([1, 3]), imgs[1], isRemote);
  assert.deepEqual(pt.targets.map((t) => t.imgid), [1]);
  assert.equal(pt.skipped, 1);

  // Empty selection falls back to current.
  const ptCur = BP.pasteTargets(imgs, new Set(), imgs[1], isRemote);
  assert.deepEqual(ptCur.targets.map((t) => t.imgid), [2]);
  assert.equal(ptCur.skipped, 0);

  // resetTargets excludes remote, behindRaw, and unedited photos.
  assert.deepEqual(BP.resetTargets(imgs, new Set(), isRemote).map((t) => t.imgid), [1]);
  assert.deepEqual(BP.resetTargets(imgs, new Set([1]), isRemote).map((t) => t.imgid), []);

  // transformTargets excludes remote and behindRaw, keeps unedited.
  assert.deepEqual(BP.transformTargets(imgs, new Set([1]), isRemote).map((t) => t.imgid), [2]);

  // validateAiPaste rejects object masks without depth or ai recipe.
  assert.throws(
    () => BP.validateAiPaste({ values: {}, masks: [{ name: 'Sky', shapes: [{ type: 'object', paths: [] }] }] }),
    /mask "Sky" has no saved AI selection/,
  );
  assert.doesNotThrow(
    () => BP.validateAiPaste({ values: {}, masks: [{ name: 'Sky', shapes: [{ type: 'object', depth: { near: 0, far: 1 }, paths: [] }] }] }),
  );

  // editOnlyMode: null for masks/autoWB/advanced/agx, 'any' for exposure-only, 'decoded' for raw-record controls like temp.
  assert.equal(BP.editOnlyMode({ values: { exposure: 0.5 } }), 'any');
  assert.equal(BP.editOnlyMode({ values: { temp: 5500 } }), 'decoded');
  assert.equal(BP.editOnlyMode({ values: { exposure: 0.5 }, autoWB: true }), null);
  assert.equal(BP.editOnlyMode({ values: { exposure: 0.5 }, masks: [] }), null);
});
