// Copyright (C) 2026 the Immage authors
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Same dependency shims as geotag-model.test.mjs: the real store/model run on
// plain Node, while library.ts's constructor parameter properties are stripped.
const libraryShim = 'data:text/javascript,' + encodeURIComponent(`
  export const LABEL_COLORS = ["#e5484d", "#f5c518", "#46a758", "#3e7bfa", "#9b5de5"];
  export const isPicked = (photo) => photo.keywords?.includes("Pick") ?? false;
  const VIDEO_EXTENSIONS = new Set(["mov", "mp4", "m4v", "mts", "m2ts", "avi", "webm", "mkv"]);
  export const isVideo = (item) => item.media_kind
    ? item.media_kind === "video"
    : VIDEO_EXTENSIONS.has(item.filename.match(/\\.([^.]+)$/)?.[1].toLowerCase() ?? "");
`);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'data:text/javascript,export const useSyncExternalStore=(s,g)=>g();', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>({});export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === './library' && /\/app\/src\/(geotagModel|photoMarks)\.ts$/.test(ctx.parentURL ?? '')) {
      return { url: libraryShim, shortCircuit: true };
    }
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec)) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(url))) return next(url.href, ctx);
      }
    }
    return next(spec, ctx);
  },
});

const { geotagTargetKey, geotagTargetEligibility } = await import('../app/src/geotagModel.ts');
const store = await import('../app/src/geotagStore.ts');
const { planGeotagApply, planGeotagUndo, runGeotagApply, runGeotagUndo } = await import('../app/src/geotagApply.ts');
const { geotagState } = store;
const recordOutcome = (key, reply, id = geotagState().run?.id) =>
  store.recordGeotagOutcome(key, reply, id);
const photo = (imgid, fields = {}) => ({
  imgid, path: `/folder/photo-${imgid}.jpg`, filename: `photo-${imgid}.jpg`,
  rating: 0, rejected: false, labels: 0, ...fields,
});
const key = (n) => geotagTargetKey({ path: `/folder/photo-${n}.jpg` });
const PROPOSED = { latitude: 35.6762, longitude: 139.6503 };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const resetStore = () => {
  store.beginGeotagRun('apply');
  store.dismissGeotagRun();
  store.clearGeotagDraft();
};
const stage = (photos, withBaseline = true) => {
  store.stageGeotagDraft({
    proposed: PROPOSED, photos, epoch: 7,
    ...(withBaseline ? { expected: (photo) => ({
      known: true, value: photo.location ? { ...photo.location, elevation: null } : null,
    }) } : {}),
  });
};
const applied = { outcome: 'applied', before: null, after: PROPOSED };
const reviewedConflict = (current = { latitude: 5, longitude: 6, elevation: 20 }) => {
  resetStore();
  const cached = photo(1, { location: null });
  stage([cached]);
  const id = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'conflicted', current }, id);
  store.finishGeotagRun(id);
  assert.equal(store.reviewGeotagConflict(key(1), current), true);
  return { cached, current };
};
const cachedEligibility = (cached) => (target) => {
  const draft = geotagState().draft;
  return draft
    ? geotagTargetEligibility([cached], target, PROPOSED, draft.replaceExisting)
    : 'index-only';
};

test('Apply is concurrency 1 and Stop settles the in-flight reply before marking the rest', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  const writes = [], gates = new Map();
  let active = 0, maximum = 0, stop = false;
  const running = runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    stopped: () => stop,
    write: (target) => {
      const key = geotagTargetKey(target);
      writes.push(key);
      active++;
      maximum = Math.max(maximum, active);
      const gate = deferred();
      gates.set(key, gate);
      return gate.promise.finally(() => { active--; });
    },
  });
  await tick();
  assert.deepEqual(writes, [key(1)]);
  gates.get(key(1)).resolve(applied);
  await tick();
  assert.deepEqual(writes, [key(1), key(2)]);
  assert.equal(maximum, 1);
  stop = true;
  gates.get(key(2)).resolve({ outcome: 'failed', reason: 'write-failed' });
  await running;
  const state = geotagState();
  assert.equal(maximum, 1);
  assert.deepEqual(writes, [key(1), key(2)], 'Stop prevents the third write');
  assert.deepEqual(state.draft.targets.map((target) => target.outcome), [
    { status: 'failed', reason: 'write-failed', reviewed: false },
    { status: 'not-attempted', reason: 'stopped' },
  ]);
  assert.deepEqual(state.run.counts,
    { applied: 1, unchanged: 0, skipped: 0, failed: 1, conflicted: 0, unknown: 0, notAttempted: 1 });
});

test('the first unknown ends Apply and marks only the remaining candidates not-attempted', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  let writes = 0;
  await runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    write: async () => { writes++; return { outcome: 'unknown', reason: 'engine exited' }; },
  });
  const state = geotagState();
  assert.equal(writes, 1);
  assert.equal(state.run.status, 'finished');
  assert.deepEqual(state.draft.targets.map((target) => target.outcome), [
    { status: 'unknown', reason: 'engine exited' },
    { status: 'not-attempted', reason: 'unknown-stop' },
    { status: 'not-attempted', reason: 'unknown-stop' },
  ]);
});

test('Retry sends only reviewed failures and conflicts, never an unknown target', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  recordOutcome(key(1), { status: 'failed', reason: 'write-failed' });
  recordOutcome(key(2), { status: 'conflicted', current: { latitude: 5, longitude: 6 } });
  recordOutcome(key(3), { status: 'unknown', reason: 'engine exited' });
  store.reviewGeotagFailure(key(1));
  store.reviewGeotagConflict(key(2), { latitude: 5, longitude: 6 });
  const writes = [];
  await runGeotagApply('retry', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    write: async (target) => { writes.push(geotagTargetKey(target)); return applied; },
  });
  const state = geotagState();
  assert.deepEqual(writes, [key(1), key(2)]);
  assert.deepEqual(state.draft.targets.map((target) => target.outcome.status), ['unknown']);
  assert.equal(state.run.counts.applied, 2);
  assert.equal(state.run.results[key(3)], undefined);
});

test('an unknown conflict baseline fails closed without calling the write', async () => {
  resetStore();
  stage([photo(1)], false);
  let writes = 0;
  await runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    write: async () => { writes++; return applied; },
  });
  assert.equal(writes, 0);
  assert.deepEqual(geotagState().draft.targets[0].outcome,
    { status: 'failed', reason: 'baseline-unknown', reviewed: false });
});

test('Undo is concurrency 1, verifies unchanged, and retains conflict in the common run', async () => {
  resetStore();
  stage([photo(1), photo(2)]);
  const applyId = store.beginGeotagRun('apply');
  for (const n of [1, 2]) recordOutcome(key(n), { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  const writes = [], gates = new Map(), progress = [];
  let active = 0, maximum = 0;
  const running = runGeotagUndo({
    epoch: () => 7,
    progress: (done, total) => progress.push([done, total]),
    write: (target) => {
      const key = geotagTargetKey(target);
      writes.push(key);
      active++;
      maximum = Math.max(maximum, active);
      const gate = deferred();
      gates.set(key, gate);
      return gate.promise.finally(() => { active--; });
    },
  });
  await tick();
  assert.deepEqual(writes, [key(1)]);
  assert.notEqual(geotagState().run.id, applyId, 'Undo has a fresh attempt id');
  assert.equal(geotagState().run.mode, 'undo');
  gates.get(key(1)).resolve({ outcome: 'unchanged', before: PROPOSED, after: null });
  await tick();
  assert.deepEqual(writes, [key(1), key(2)]);
  gates.get(key(2)).resolve({ outcome: 'conflict', current: { latitude: 8, longitude: 9 } });
  const undoId = await running;
  const state = geotagState();
  assert.equal(maximum, 1);
  assert.equal(state.run.id, undoId);
  assert.equal(state.run.status, 'finished');
  assert.deepEqual(state.run.candidates, [key(1), key(2)]);
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]], 'progress starts at zero and uses the planned candidate count');
  assert.deepEqual(state.run.counts,
    { applied: 0, unchanged: 0, skipped: 0, failed: 0, conflicted: 1, unknown: 0, notAttempted: 0, undone: 1 });
  assert.equal(state.undo.targets.length, 1);
  assert.deepEqual(state.undo.targets[0].outcome,
    { status: 'conflicted', current: { latitude: 8, longitude: 9 } });
});

test('a second Apply is refused while the first operation is in flight', async () => {
  resetStore();
  stage([photo(1), photo(2)]);
  const gate = deferred();
  let writes = 0, secondWrites = 0, stop = false;
  const first = runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    stopped: () => stop,
    write: () => { writes++; return gate.promise; },
  });
  await tick();
  const activeId = geotagState().run.id;
  const second = await runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    write: async () => { secondWrites++; return applied; },
  });
  assert.equal(second, null);
  assert.equal(secondWrites, 0);
  assert.equal(geotagState().run.id, activeId);
  stop = true;
  gate.resolve(applied);
  assert.equal(await first, activeId);
  assert.equal(writes, 1, 'the refused second call did not add a writer');
  assert.equal(geotagState().run.id, activeId);
  assert.deepEqual(geotagState().draft.targets.map((target) => target.outcome),
    [{ status: 'not-attempted', reason: 'stopped' }]);
});

test('double Undo and Apply during Undo are refused without disturbing the active attempt', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  const applyId = store.beginGeotagRun('apply');
  for (const n of [1, 2]) {
    recordOutcome(key(n), { status: 'applied', before: null, after: PROPOSED }, applyId);
  }
  recordOutcome(key(3), { status: 'not-attempted', reason: 'stopped' }, applyId);
  store.finishGeotagRun(applyId);

  const writes = [], gates = new Map(), progress = [];
  let secondUndoWrites = 0, applyWrites = 0;
  const first = runGeotagUndo({
    epoch: () => 7,
    progress: (done, total) => progress.push([done, total]),
    write: (target) => {
      const targetKey = geotagTargetKey(target);
      writes.push(targetKey);
      const gate = deferred();
      gates.set(targetKey, gate);
      return gate.promise;
    },
  });
  await tick();
  const undoId = geotagState().run.id;
  assert.notEqual(undoId, applyId);
  assert.equal(geotagState().run.mode, 'undo');
  assert.equal(geotagState().run.inFlight, key(1));
  assert.deepEqual(geotagState().run.candidates, [key(1), key(2)]);

  assert.equal(await runGeotagUndo({
    epoch: () => 7,
    write: async () => { secondUndoWrites++; return applied; },
  }), null, 'a double Undo cannot start a second attempt');
  assert.equal(await runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    write: async () => { applyWrites++; return applied; },
  }), null, 'Apply cannot cross the active Undo boundary');
  assert.equal(secondUndoWrites, 0);
  assert.equal(applyWrites, 0);
  assert.equal(geotagState().run.id, undoId);
  assert.equal(geotagState().run.inFlight, key(1));

  gates.get(key(1)).resolve({ outcome: 'applied', before: PROPOSED, after: null });
  await tick();
  assert.deepEqual(writes, [key(1), key(2)], 'the original Undo remains concurrency 1');
  gates.get(key(2)).resolve({ outcome: 'conflict', current: { latitude: 8, longitude: 9 } });
  assert.equal(await first, undoId);
  let state = geotagState();
  assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]]);
  assert.equal(state.run.id, undoId);
  assert.equal(state.run.counts.undone, 1);
  assert.equal(state.run.counts.conflicted, 1);
  assert.equal(state.undo.targets.length, 1);
  assert.equal(state.undo.targets[0].outcome.status, 'conflicted');
  assert.deepEqual(state.draft.targets.map((target) => target.outcome),
    [{ status: 'not-attempted', reason: 'stopped' }], 'Undo preserves the unapplied draft');

  // The retained conflict is not retryable until its review moved the baseline.
  assert.deepEqual(planGeotagUndo([key(2)]), []);
  assert.equal(store.retryGeotagUndo(key(2)), false);
  let refusedWrites = 0;
  assert.equal(await runGeotagUndo({
    epoch: () => 7,
    write: async () => { refusedWrites++; return { outcome: 'applied', before: PROPOSED, after: null }; },
  }, [key(2)]), null, 'an unreviewed conflict is refused even by explicit selection');
  assert.equal(refusedWrites, 0);
  assert.equal(store.reviewGeotagUndoConflict(key(2)), true);
  const retryWrites = [];
  const retryId = await runGeotagUndo({
    epoch: () => 7,
    write: async (target) => {
      retryWrites.push([geotagTargetKey(target), target.after]);
      return { outcome: 'applied', before: PROPOSED, after: null };
    },
  }, [key(2)]);
  assert.notEqual(retryId, null);
  assert.notEqual(retryId, undoId);
  assert.deepEqual(retryWrites, [[key(2), { latitude: 8, longitude: 9 }]],
    'the reviewed Retry sends the reviewed baseline for the explicitly selected target');
  assert.equal(geotagState().undo, null);
});

test('discard, remove and staging are rejected during Apply and the frozen reply still creates Undo', async () => {
  resetStore();
  stage([photo(1)]);
  const groupId = geotagState().draft.groups[0].id;
  const revision = geotagState().draft.targets[0].revision;
  const gate = deferred();
  const running = runGeotagApply('apply', {
    epoch: () => 7,
    eligibility: () => 'eligible',
    write: (_target, _epoch, proposed) => {
      assert.deepEqual(proposed, PROPOSED, 'the write receives the frozen proposal');
      return gate.promise;
    },
  });
  await tick();
  const id = geotagState().run.id;
  assert.equal(geotagState().run.inFlight, key(1));
  assert.equal(store.clearGeotagDraft(), false);
  assert.equal(store.removeGeotagGroup(groupId), false);
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos: [photo(2)], epoch: 7 }), false);
  assert.equal(store.assignGeotagDraft({ proposed: PROPOSED, photos: [photo(2)], epoch: 7 }), null);
  assert.equal(store.setGeotagReplaceExisting(true), false);
  assert.equal(geotagState().draft.targets[0].revision, revision);
  assert.equal(geotagState().run.id, id);

  gate.resolve(applied);
  assert.equal(await running, id);
  const state = geotagState();
  assert.equal(state.draft, null);
  assert.equal(state.run.counts.applied, 1);
  assert.equal(state.undo.targets.length, 1, 'the frozen applied snapshot still supplies Undo');
  assert.deepEqual(state.undo.targets[0].before, null);
  assert.deepEqual(state.undo.targets[0].after, PROPOSED);
  assert.equal(recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED }, id), false,
    'a duplicate late reply cannot add a second Undo');
  assert.equal(geotagState().undo.targets.length, 1);
});

test('Apply refuses a stale epoch before writing and preserves every original epoch', async () => {
  resetStore();
  stage([photo(1), photo(2)]);
  let writes = 0;
  const progress = [];
  const id = await runGeotagApply('apply', {
    epoch: () => 8,
    eligibility: () => 'eligible',
    progress: (done, total) => progress.push([done, total]),
    write: async () => { writes++; return applied; },
  });
  assert.notEqual(id, null);
  assert.equal(writes, 0);
  const state = geotagState();
  assert.deepEqual(state.draft.targets.map((target) => target.epoch), [7, 7]);
  assert.deepEqual(state.draft.targets.map((target) => target.outcome), [
    { status: 'not-attempted', reason: 'engine-restarted' },
    { status: 'not-attempted', reason: 'engine-restarted' },
  ]);
  assert.equal(state.run.counts.notAttempted, 2);
  assert.equal(state.run.candidates.length, 2);
  assert.ok(progress.length > 0);
  assert.ok(progress.every(([, total]) => total === 2));
});

test('Undo stale epoch is retained until authoritative revalidation, then explicitly runs', async () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  let writes = 0;
  const staleId = await runGeotagUndo({
    epoch: () => 8,
    write: async () => { writes++; return applied; },
  });
  assert.notEqual(staleId, null);
  assert.equal(writes, 0);
  let target = geotagState().undo.targets[0];
  assert.equal(target.epoch, 7);
  assert.deepEqual(target.outcome, { status: 'not-attempted', reason: 'engine-restarted' });
  assert.equal(geotagState().run.mode, 'undo');
  assert.equal(geotagState().run.counts.notAttempted, 1);

  assert.equal(store.revalidateGeotagTarget(target, {
    path: target.path, version: target.version, imgid: 42, epoch: 8, current: target.after,
  }), true);
  target = geotagState().undo.targets[0];
  assert.equal(target.epoch, 8);
  assert.equal(target.imgid, 42);
  assert.deepEqual(target.outcome, { status: 'pending' });
  const retryId = await runGeotagUndo({
    epoch: () => 8,
    write: async (_target, epoch) => {
      writes++;
      assert.equal(epoch, 8);
      return { outcome: 'applied', before: PROPOSED, after: null };
    },
  });
  assert.notEqual(retryId, staleId);
  assert.equal(writes, 1);
  assert.equal(geotagState().undo, null);
});

test('a stale Apply row is unoffered and never stops later current-epoch writes', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  for (const n of [1, 3]) {
    const target = geotagState().draft.targets.find((candidate) => geotagTargetKey(candidate) === key(n));
    assert.equal(store.recoverGeotagDraftTarget(target, {
      path: target.path, version: target.version, imgid: target.imgid, epoch: 8, current: null,
    }), true);
  }
  assert.deepEqual(geotagState().draft.targets.map((target) => target.epoch), [8, 7, 8]);
  assert.deepEqual(planGeotagApply('apply', () => 'eligible', 8), [key(1), key(3)],
    'the offered plan omits only the stale row');

  const writes = [];
  const id = await runGeotagApply('apply', {
    epoch: () => 8,
    eligibility: () => 'eligible',
    write: async (target, epoch) => { writes.push([geotagTargetKey(target), epoch]); return applied; },
  });
  assert.notEqual(id, null);
  assert.deepEqual(writes, [[key(1), 8], [key(3), 8]], 'the valid row after the stale row still writes');
  const state = geotagState();
  assert.equal(state.run.counts.applied, 2);
  assert.equal(state.run.counts.notAttempted, 1);
  assert.equal(state.run.status, 'finished');
  assert.deepEqual(state.draft.targets.map((target) => [geotagTargetKey(target), target.outcome]), [
    [key(2), { status: 'not-attempted', reason: 'engine-restarted' }],
  ]);
});

test('a real engine change between Apply items still stops every later candidate', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  let epoch = 7;
  const writes = [];
  await runGeotagApply('apply', {
    epoch: () => epoch,
    eligibility: () => 'eligible',
    progress: () => { if (writes.length === 1) epoch = 8; },
    write: async (target) => { writes.push(geotagTargetKey(target)); return applied; },
  });
  assert.deepEqual(writes, [key(1)]);
  const state = geotagState();
  assert.equal(state.run.counts.applied, 1);
  assert.equal(state.run.counts.notAttempted, 2);
  assert.deepEqual(state.draft.targets.map((target) => target.outcome), [
    { status: 'not-attempted', reason: 'engine-restarted' },
    { status: 'not-attempted', reason: 'engine-restarted' },
  ]);
});

test('a stale Undo row is unoffered and later current-epoch restorations continue', async () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  const applyId = store.beginGeotagRun('apply');
  for (const n of [1, 2, 3]) recordOutcome(key(n), { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  for (const n of [1, 3]) {
    const target = geotagState().undo.targets.find((candidate) => geotagTargetKey(candidate) === key(n));
    assert.equal(store.rereadGeotagUndoTarget(target, {
      path: target.path, version: target.version, imgid: target.imgid, epoch: 8, current: target.after,
    }), true);
  }
  assert.deepEqual(geotagState().undo.targets.map((target) => target.epoch), [8, 7, 8]);
  assert.deepEqual(planGeotagUndo(undefined, 8), [key(1), key(3)]);

  const writes = [];
  const id = await runGeotagUndo({
    epoch: () => 8,
    write: async (target, epoch) => {
      writes.push([geotagTargetKey(target), epoch]);
      return { outcome: 'applied', before: PROPOSED, after: null };
    },
  });
  assert.notEqual(id, null);
  assert.deepEqual(writes, [[key(1), 8], [key(3), 8]]);
  const state = geotagState();
  assert.equal(state.run.counts.undone, 2);
  assert.equal(state.run.counts.notAttempted, 1);
  assert.equal(state.undo.targets.length, 1);
  assert.equal(geotagTargetKey(state.undo.targets[0]), key(2));
  assert.equal(state.undo.targets[0].epoch, 7);
  assert.deepEqual(state.undo.targets[0].outcome, { status: 'not-attempted', reason: 'engine-restarted' });
});

test('Undo revalidation retains a conflict when the authoritative baseline changed', async () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  const target = geotagState().undo.targets[0];
  const current = { latitude: 9, longitude: 9, elevation: 90 };
  assert.equal(store.revalidateGeotagTarget(target, {
    path: target.path, version: target.version, imgid: target.imgid, epoch: 8, current,
  }), true);
  const retained = geotagState().undo.targets[0];
  assert.equal(retained.epoch, 8);
  assert.deepEqual(retained.after, PROPOSED,
    'the authoritative read never moves the authorized baseline before review');
  assert.deepEqual(retained.outcome, { status: 'conflicted', current });
  assert.deepEqual(planGeotagUndo([key(1)]), [],
    'an unreviewed conflict is excluded even from an explicit Retry selection');
  let writes = 0;
  assert.equal(await runGeotagUndo({
    epoch: () => 8,
    write: async () => { writes++; return applied; },
  }), null, 'changed restore baseline is not silently retried');
  assert.equal(writes, 0);
  assert.equal(geotagState().undo.targets[0].outcome.status, 'conflicted');
});

test('reviewed conflict with cached null and current present skips when Replace is off', async () => {
  const { cached } = reviewedConflict();
  let writes = 0;
  const id = await runGeotagApply('retry', {
    epoch: () => 7,
    eligibility: cachedEligibility(cached),
    write: async () => { writes++; return applied; },
  });
  assert.notEqual(id, null, 'a reviewed skip is an actionable Retry decision');
  assert.equal(writes, 0, 'Replace off never writes the authoritative existing location');
  const state = geotagState();
  assert.deepEqual(state.draft.targets[0].outcome,
    { status: 'skipped', category: 'located', reviewed: true });
  assert.equal(state.run.counts.skipped, 1);
  assert.equal(state.run.counts.applied, 0);
});

test('reviewed conflict with cached null and current present writes only when Replace is on', async () => {
  const { cached, current } = reviewedConflict();
  assert.equal(store.setGeotagReplaceExisting(true), true);
  const writes = [];
  await runGeotagApply('retry', {
    epoch: () => 7,
    eligibility: cachedEligibility(cached),
    write: async (target, epoch) => {
      writes.push([geotagTargetKey(target), epoch, target.expected]);
      return { outcome: 'applied', before: current, after: PROPOSED };
    },
  });
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], [key(1), 7, { known: true, value: current }]);
  const state = geotagState();
  assert.equal(state.draft, null);
  assert.deepEqual(state.undo.targets[0].before, current, 'Undo retains the full authoritative before value');
});

test('a reviewed unchanged conflict is actionable without calling write', async () => {
  const current = { ...PROPOSED, elevation: 20 };
  const { cached } = reviewedConflict(current);
  let writes = 0;
  const id = await runGeotagApply('retry', {
    epoch: () => 7,
    eligibility: cachedEligibility(cached),
    write: async () => { writes++; return applied; },
  });
  assert.notEqual(id, null);
  assert.equal(writes, 0);
  assert.equal(geotagState().draft, null);
  assert.equal(geotagState().run.counts.unchanged, 1);
  assert.equal(geotagState().run.counts.applied, 0);
});

test('an unreviewed Undo conflict stays out of every Retry plan until review moves the baseline', async () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  const current = { latitude: 8, longitude: 9 };
  const undoId = await runGeotagUndo({
    epoch: () => 7,
    write: async () => ({ outcome: 'conflict', current }),
  });
  assert.notEqual(undoId, null);
  assert.equal(geotagState().undo.targets[0].outcome.status, 'conflicted');

  // Repeated authoritative reads of the same value never make it pending.
  const target = geotagState().undo.targets[0];
  const read = {
    path: target.path, version: target.version, imgid: target.imgid, epoch: 7, current,
  };
  assert.equal(store.revalidateGeotagTarget(target, read), true);
  assert.equal(store.revalidateGeotagTarget(geotagState().undo.targets[0], read), true);
  const retained = geotagState().undo.targets[0];
  assert.equal(retained.outcome.status, 'conflicted');
  assert.equal(retained.outcome.reviewed, false);
  assert.deepEqual(retained.after, PROPOSED, 'the reads never move the authorized baseline');
  assert.deepEqual(planGeotagUndo(), [], 'the implicit plan stays empty');
  assert.deepEqual(planGeotagUndo([key(1)]), [], 'the explicit selection refuses the unreviewed conflict');
  let writes = 0;
  assert.equal(await runGeotagUndo({
    epoch: () => 7,
    write: async () => { writes++; return applied; },
  }, [key(1)]), null);
  assert.equal(writes, 0);
  assert.equal(store.retryGeotagUndo(key(1)), false);

  // The explicit review authorizes the observed value as the new baseline.
  assert.equal(store.reviewGeotagUndoConflict(key(1)), true);
  assert.deepEqual(geotagState().undo.targets[0].after, current);
  assert.deepEqual(planGeotagUndo([key(1)]), [key(1)]);
  const retryWrites = [];
  const retryId = await runGeotagUndo({
    epoch: () => 7,
    write: async (target) => {
      retryWrites.push([geotagTargetKey(target), target.after, target.before]);
      return { outcome: 'applied', before: current, after: null };
    },
  }, [key(1)]);
  assert.notEqual(retryId, null);
  assert.deepEqual(retryWrites, [[key(1), current, null]],
    'the reviewed Retry sends the reviewed baseline and the original restore value');
  assert.equal(geotagState().undo, null);
});
