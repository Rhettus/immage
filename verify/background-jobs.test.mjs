// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for background.ts: runExport, runRenderedEditIn, runMerge,
// runMove, runInBackground, runPhotoBatch, stopJob, dismissJob, bytesText,
// event-listener reuse, and error/stopped/null-summary outcomes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const bgUrl = new URL('../app/src/background.ts', import.meta.url).href;
const reactStub = `
  const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useEffect = (f, d) => h().effect(f, d);
`;

const eventHandlers = new Map();
const listenCounts = new Map();
globalThis.__invoke = async () => ({});
globalThis.__listen = async (event, cb) => {
  listenCounts.set(event, (listenCounts.get(event) ?? 0) + 1);
  eventHandlers.set(event, cb);
  return () => {};
};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === bgUrl) {
      return { url: 'data:text/javascript,' + encodeURIComponent(reactStub), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') {
      return { url: 'data:text/javascript,export const listen=(e,cb)=>globalThis.__listen(e,cb);', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/window') {
      return { url: 'data:text/javascript,export const UserAttentionType={Informational:1};export const getCurrentWindow=()=>({isFocused:async()=>true,requestUserAttention:async()=>{}});', shortCircuit: true };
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
const BG = await import(bgUrl);

function subscribeJobs() {
  let latest = [];
  let off = null;
  globalThis.__hooks = {
    state(init) {
      latest = typeof init === 'function' ? init() : init;
      return [latest, (n) => { latest = typeof n === 'function' ? n(latest) : n; }];
    },
    effect(f) { off = f(); },
  };
  BG.useJobs();
  return {
    all: () => latest,
    find: (id) => latest.find((j) => j.id === id),
    unmount: () => { off?.(); },
  };
}

function emitEvent(name, payload) {
  const cb = eventHandlers.get(name);
  assert.ok(cb, `expected listener for ${name}`);
  cb({ payload });
}

test('bytesText formats SI units cleanly', () => {
  assert.equal(BG.bytesText(0), '0 bytes');
  assert.equal(BG.bytesText(999), '999 bytes');
  assert.equal(BG.bytesText(1500), '1.5 KB');
  assert.equal(BG.bytesText(12_000), '12 KB');
  assert.equal(BG.bytesText(2_500_000), '2.5 MB');
  assert.equal(BG.bytesText(3_000_000_000), '3.0 GB');
  assert.equal(BG.bytesText(1_200_000_000_000), '1.2 TB');
});

test('runExport and runRenderedEditIn: progress, listener reuse, finishing stage, error and stopped', async () => {
  const view = subscribeJobs();
  try {
    // 1. Successful export with progress and action.
    let jobId1 = 0;
    const action = { label: 'Open', run: () => {} };
    const r1 = await BG.runExport('Exporting', 3, async (id) => {
      jobId1 = id;
      emitEvent('export-progress', { job: id, done: 2, total: 3 });
      assert.equal(view.find(id).done, 2);
      assert.equal(view.find(id).cancel, 'export');
      return { exported: 3 };
    }, () => ({ text: 'Exported 3 photos', ok: true, action }));
    assert.deepEqual(r1, { exported: 3 });
    assert.equal(view.find(jobId1).summary, 'Exported 3 photos');
    assert.equal(view.find(jobId1).failed, false);
    assert.equal(view.find(jobId1).action, action);

    // 2. Second export reuses the single export-progress listener and handles failure.
    let jobId2 = 0;
    const r2 = await BG.runExport('Exporting', 2, async (id) => {
      jobId2 = id;
      throw new Error('disk full');
    }, () => ({ text: 'ok', ok: true }));
    assert.equal(r2, null);
    assert.equal(listenCounts.get('export-progress'), 1, 'export-progress listener must be registered once');
    assert.equal(view.find(jobId2).failed, true);
    assert.match(view.find(jobId2).summary, /disk full/);

    // 3. runRenderedEditIn switches label to `finishing` with total:0 when done === total, and returns null summary to dismiss.
    let jobId3 = 0;
    const r3 = await BG.runRenderedEditIn('Rendering', 2, 'Opening in Editor', async (id) => {
      jobId3 = id;
      emitEvent('export-progress', { job: id, done: 1, total: 2 });
      assert.equal(view.find(id).what, 'Rendering');
      assert.equal(view.find(id).total, 2);
      emitEvent('export-progress', { job: id, done: 2, total: 2 });
      assert.equal(view.find(id).what, 'Opening in Editor');
      assert.equal(view.find(id).total, 0);
      return 'done';
    }, () => null, 'Render failed');
    assert.equal(r3, 'done');
    assert.equal(view.find(jobId3), undefined, 'null summary dismisses the job quietly');

    BG.dismissJob(jobId1);
    BG.dismissJob(jobId2);
  } finally {
    view.unmount();
  }
});

test('runMerge: stage mapping, created callback, last clears cancel, stopped vs error, listener reuse', async () => {
  const view = subscribeJobs();
  try {
    const createdCalls = [];
    let jobId1 = 0;
    const r1 = await BG.runMerge('Merging HDR', 3, async (id, hideStop) => {
      jobId1 = id;
      assert.equal(view.find(id).cancel, 'merge');
      emitEvent('merge-progress', { job: id, done: 1, total: 3, stage: 'photos', last: false });
      assert.equal(view.find(id).stage, null);
      emitEvent('merge-progress', { job: id, done: 2, total: 3, stage: 'blending', last: false });
      assert.equal(view.find(id).stage, 'blending');
      emitEvent('merge-progress', { job: id, done: 3, total: 3, stage: 'created', last: false, path: '/out/hdr.dng', imgid: 55, request: 9 });
      assert.equal(view.find(id).cancel, null, 'created stage disables cancel');
      hideStop();
      return { path: '/out/hdr.dng' };
    }, () => ({ text: 'HDR saved', ok: true }), 'HDR failed', (path, imgid, req) => {
      createdCalls.push({ path, imgid, req });
    });
    assert.deepEqual(r1, { path: '/out/hdr.dng' });
    assert.deepEqual(createdCalls, [{ path: '/out/hdr.dng', imgid: 55, req: 9 }]);
    assert.equal(view.find(jobId1).summary, 'HDR saved');

    // Second merge reuses listener; throwing "stopped" marks failed: false with stopped text.
    let jobId2 = 0;
    const r2 = await BG.runMerge('Merging Pano', 4, async (id) => {
      jobId2 = id;
      emitEvent('merge-progress', { job: id, done: 4, total: 4, stage: 'write', last: true });
      assert.equal(view.find(id).cancel, null, 'last:true disables cancel');
      throw 'stopped';
    }, () => ({ text: 'ok', ok: true }), 'Pano failed');
    assert.equal(r2, null);
    assert.equal(listenCounts.get('merge-progress'), 1, 'merge-progress listener must be registered once');
    assert.equal(view.find(jobId2).failed, false);
    assert.ok(view.find(jobId2).summary?.includes('Merging Pano'));

    BG.dismissJob(jobId1);
    BG.dismissJob(jobId2);
  } finally {
    view.unmount();
  }
});

test('a geotag job uses page-side Stop and appears in running work', async () => {
  const view = subscribeJobs();
  const cancels = [];
  globalThis.__invoke = async (command, args) => { cancels.push({ command, args }); return {}; };
  try {
    let id = 0;
    const result = await BG.runGeotagJob('Geotagging', 3, async (advance, stopping) => {
      const job = view.all().find((j) => j.what === 'Geotagging');
      id = job.id;
      assert.equal(job.cancel, 'geotag');
      assert.equal(job.total, 3);
      assert.ok(BG.runningWork().some((work) => work.id === id));
      advance(1);
      assert.equal(view.find(id).done, 1);
      BG.stopJob(job);
      assert.equal(view.find(id).stopping, true);
      assert.equal(stopping(), true);
      return 1;
    }, (n) => ({ text: `Applied ${n}`, ok: true }));
    assert.equal(result, 1);
    assert.deepEqual(cancels, [], 'Stop never sends another engine cancellation for geotag');
    assert.equal(view.find(id).summary, 'Applied 1');
    assert.ok(!BG.runningWork().some((work) => work.id === id));
    BG.dismissJob(id);
  } finally {
    view.unmount();
  }
});

test('runMove, runPhotoBatch, runInBackground, and stopJob dispatch', async () => {
  const view = subscribeJobs();
  const cancels = [];
  globalThis.__invoke = async (command, args) => {
    cancels.push({ command, args });
    return {};
  };
  try {
    let moveId = 0;
    const rm = await BG.runMove('Moving', 2, async (id) => {
      moveId = id;
      emitEvent('move-progress', { job: id, done: 1, total: 2, bytes: 1500, bytesTotal: 3000, phase: 'copying' });
      const j = view.find(id);
      assert.equal(j.done, 1500);
      assert.equal(j.total, 3000);
      assert.match(j.stage, /1\.5 KB/);
      assert.match(j.stage, /3\.0 KB/);
      BG.stopJob(j);
      assert.equal(view.find(id).stopping, true);
      return 'moved';
    }, () => ({ text: 'Moved 2', ok: true }), 'Move failed');
    assert.equal(rm, 'moved');
    assert.deepEqual(cancels, [{ command: 'move_cancel', args: { job: moveId } }]);

    // stopJob dispatches export/merge/cull cancel commands and ignores cancel:null jobs.
    cancels.length = 0;
    BG.stopJob({ id: 10, cancel: 'export' });
    BG.stopJob({ id: 11, cancel: 'merge' });
    BG.stopJob({ id: 12, cancel: 'cull' });
    BG.stopJob({ id: 13, cancel: null });
    assert.deepEqual(cancels, [
      { command: 'export_cancel', args: { job: 10 } },
      { command: 'merge_cancel', args: { job: 11 } },
      { command: 'cull_cancel', args: { job: 12 } },
    ]);

    // runPhotoBatch updates done via advance callback.
    let batchId = 0;
    await BG.runPhotoBatch('Denoising', 3, async (advance) => {
      const active = view.all().find((j) => j.what === 'Denoising');
      batchId = active.id;
      advance(2);
      assert.equal(view.find(batchId).done, 2);
      return 3;
    }, (n) => ({ text: `Denoised ${n}`, ok: true }));
    assert.equal(view.find(batchId).summary, 'Denoised 3');

    // runInBackground with error sets failed: true.
    await BG.runInBackground('Syncing', async () => { throw new Error('offline'); }, () => ({ text: 'ok', ok: true }), 'Sync failed');
    const bgJob = view.all().find((j) => j.what === 'Syncing');
    assert.equal(bgJob.failed, true);
    assert.match(bgJob.summary, /Sync failed: .*offline/);

    BG.dismissJob(moveId);
    BG.dismissJob(batchId);
    BG.dismissJob(bgJob.id);
  } finally {
    view.unmount();
  }
});
