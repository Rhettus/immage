// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for the pure bulk-geotag model and store
// (app/src/geotagModel.ts, app/src/geotagStore.ts): the shared coordinate
// parser, the comparison rule, the one target function, eligibility categories,
// and the draft/outcome lifecycle. Runs on plain Node's TypeScript stripping —
// no installed dependencies. library.ts is shimmed because strip-only Node
// cannot parse its constructor parameter properties; the shim mirrors isVideo,
// isPicked and LABEL_COLORS exactly, while the real markScope (photoMarks.ts)
// and isRemote (immich.ts) load unshimmed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// test-only stand-in for app/src/library.ts (see the header). Mirrors
// isVideo/isPicked/LABEL_COLORS; nothing under test imports anything else.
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

const {
  parseCoordinates, sameCoordinates, classifyLocationChange, COORDINATE_TOLERANCE,
  geotagTargets, geotagTargetKey, hiddenPartnerCount, filterHiddenCount, countNotInView,
  classifyGeotagTarget, summarizeGeotagTargets, geotagTargetPhoto, geotagTargetEligibility,
  geotagIntrinsicSkip, indexGeotagPhotos, cachedGeotagPhotoIndex, clearCachedGeotagPhotoIndexes, geotagIndexedTargetEligibility,
  ordinaryAttempt, reviewedAttempt, countGeotagOutcomes, pendingUndoTargets, retainedUndoTargets,
  geotagGroups, geotagTargetProposal, geotagStripWindow, geotagTargetEligibilityWithCurrent,
  isGeotagAttemptActionable, sameFullGeolocation,
} = await import('../app/src/geotagModel.ts');
const { markScope } = await import('../app/src/photoMarks.ts');
const store = await import('../app/src/geotagStore.ts');
const { geotagState, useGeotag } = store;
const recordOutcome = (key, reply, id = geotagState().run?.id) =>
  store.recordGeotagOutcome(key, reply, id);

const photo = (imgid, fields = {}) => ({
  imgid, path: `/folder/photo-${imgid}.jpg`, filename: `photo-${imgid}.jpg`,
  rating: 0, rejected: false, labels: 0, ...fields,
});
const key = (n) => geotagTargetKey({ path: `/folder/photo-${n}.jpg` });
const PROPOSED = { latitude: 35.6762, longitude: 139.6503 };

// back to { draft: null, run: null, undo: null } through the public ops:
// an ordinary Apply start replaces the Undo entry, Done dismisses the run
const resetStore = () => {
  store.beginGeotagRun('apply');
  store.dismissGeotagRun();
  store.clearGeotagDraft();
  store.reviewGeotagGroup(null);
};
const stage = (photos, proposed = PROPOSED, extra = {}) => {
  store.stageGeotagDraft({ proposed, photos, epoch: 7, ...extra });
  return geotagState().draft;
};

test('parseCoordinates matches the LocationEditor parser verbatim', () => {
  // the exact formula LocationEditor.tsx used before the extraction
  const original = (draft) => {
    const parts = draft.trim().split(/[\s,;]+/);
    const latitude = Number(parts[0]), longitude = Number(parts[1]);
    const valid = parts.length === 2 && parts.every((part) => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(part))
      && Number.isFinite(latitude) && Number.isFinite(longitude)
      && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    return { latitude, longitude, valid };
  };
  const inputs = ['', ' ', ',', ';;', '35', '35,', ',35', '35,,12', '37.7749, -122.4194', '-90;180',
    '+0.5   -.25', '0, 0', '45.5, 12.', '.5, -.25', '90, 180', '-90, -180', '90.0001, 0', '0, -180.0001',
    '12.3', '1, 2, 3', '0x10, 20', '1e2, 10', 'NaN, 0', 'abc, def', 'Infinity, 0', '-0, +0',
    '  35.5 , 12.25  ', '35\n12', '35\t12', '--5, 6', '5., .5', '35;12'];
  for (const input of inputs) {
    assert.deepEqual(parseCoordinates(input), original(input), `parser drifted on ${JSON.stringify(input)}`);
  }
});

test('parseCoordinates accepts valid separators/bounds and rejects malformed or out-of-range input', () => {
  for (const good of ['37.7749, -122.4194', '-90;180', '+0.5   -.25', '0, 0', '45.5, 12.']) {
    assert.equal(parseCoordinates(good).valid, true, `expected valid coordinates: ${good}`);
  }
  assert.deepEqual(parseCoordinates('37.7749, -122.4194'), { latitude: 37.7749, longitude: -122.4194, valid: true });
  for (const bad of ['90.0001, 0', '0, -180.0001', '12.3', '1, 2, 3', '0x10, 20', '1e2, 10', 'NaN, 0', 'abc, def', '']) {
    assert.equal(parseCoordinates(bad).valid, false, `expected invalid coordinates: ${bad}`);
  }
});

test('LocationEditor reuses the shared parser instead of its old inline one', async () => {
  const source = await readFile(new URL('../app/src/LocationEditor.tsx', import.meta.url), 'utf8');
  assert.match(source, /import \{ parseCoordinates \} from "\.\/geotagModel"/);
  assert.ok(source.includes('parseCoordinates(draft)'), 'the editor parses through the shared helper');
  assert.ok(!source.includes('draft.trim().split'), 'the inline parser moved to the shared helper');
});

test('the target strip mounts a bounded window even for a very large folder', () => {
  assert.deepEqual(geotagStripWindow(140_000, 0, 800), { start: 0, end: 10 });
  const middle = geotagStripWindow(140_000, 136_000, 800);
  assert.deepEqual(middle, { start: 996, end: 1010 });
  assert.ok(middle.end - middle.start <= 14);
  const end = geotagStripWindow(140_000, 136 * 140_000, 800);
  assert.equal(end.end, 140_000);
  assert.ok(end.end - end.start <= 14);
  assert.deepEqual(geotagStripWindow(0, 0, 800), { start: 0, end: 0 });
});

test('sameCoordinates uses about 1e-6 degrees, keeps null distinct, and ignores elevation', () => {
  assert.equal(COORDINATE_TOLERANCE, 1e-6);
  assert.equal(sameCoordinates(null, null), true);
  assert.equal(sameCoordinates(undefined, null), true);
  assert.equal(sameCoordinates(null, { latitude: 0, longitude: 0 }), false);
  assert.equal(sameCoordinates({ latitude: 0, longitude: 0 }, null), false);
  assert.equal(sameCoordinates({ latitude: 10, longitude: 20 }, { latitude: 10, longitude: 20 }), true);
  assert.equal(sameCoordinates({ latitude: 10, longitude: 20 }, { latitude: 10 + 5e-7, longitude: 20 - 5e-7 }), true);
  assert.equal(sameCoordinates({ latitude: 10, longitude: 20 }, { latitude: 10 + 2e-6, longitude: 20 }), false);
  assert.equal(sameCoordinates({ latitude: 10, longitude: 20 }, { latitude: 10, longitude: 20 + 2e-6 }), false);
  assert.equal(sameCoordinates({ latitude: 10, longitude: 180 }, { latitude: 10, longitude: -180 }), true);
  assert.equal(sameCoordinates(
    { latitude: 10, longitude: 179.9999996 },
    { latitude: 10, longitude: -179.9999996 }), true);
  assert.equal(sameCoordinates({ latitude: 10, longitude: 179 }, { latitude: 10, longitude: -179 }), false);
  // elevation is carried in the full values but not compared
  assert.equal(sameCoordinates(
    { latitude: 10, longitude: 20, elevation: 100 },
    { latitude: 10, longitude: 20, elevation: -5 }), true);
});

test('full geolocation comparison includes elevation and distinguishes missing from null', () => {
  const value = { latitude: 10, longitude: 20, elevation: 30 };
  assert.equal(sameFullGeolocation(value, { ...value }), true);
  assert.equal(sameFullGeolocation(value, { ...value, elevation: 31 }), false);
  assert.equal(sameFullGeolocation(null, null), true);
  assert.equal(sameFullGeolocation(null, undefined), false);
  assert.equal(sameFullGeolocation(undefined, undefined), true);
});

test('classifyLocationChange checks unchanged before conflict and keeps null distinct', () => {
  const at = (latitude, longitude) => ({ latitude, longitude });
  assert.equal(classifyLocationChange(at(1, 2), at(9, 9), at(1, 2)), 'unchanged', 'unchanged wins over conflict');
  assert.equal(classifyLocationChange(at(1, 2), at(1, 2), at(3, 4)), 'change');
  assert.equal(classifyLocationChange(at(1, 2), at(9, 9), at(3, 4)), 'conflict');
  assert.equal(classifyLocationChange(null, null, null), 'unchanged');
  assert.equal(classifyLocationChange(null, null, at(1, 2)), 'change');
  assert.equal(classifyLocationChange(at(1, 2), null, at(1, 2)), 'unchanged');
  assert.equal(classifyLocationChange(at(1, 2), null, at(3, 4)), 'conflict');
  assert.equal(classifyLocationChange(null, at(1, 2), at(3, 4)), 'conflict');
  assert.equal(classifyLocationChange(at(1 + 5e-7, 2), at(9, 9), at(1, 2)), 'unchanged', 'within tolerance');
});

test('geotagTargets: map/form input means the whole selection, filter-hidden included', () => {
  const all = [photo(1), photo(2), photo(3), photo(4)];
  const view = [all[0], all[1]]; // the current filter hides 3 and 4
  const selection = new Set([1, 2, 3]);
  assert.deepEqual(geotagTargets(null, all, selection).map((p) => p.imgid), [1, 2, 3]);
  assert.equal(filterHiddenCount(selection, view), 1, 'photo 3 is selected but not in this view');
  assert.deepEqual(geotagTargets(null, all, new Set()), [], 'no starting photo and no selection: no targets');
});

test('geotagTargets: a drag uses the selection from a selected photo, else that photo alone', () => {
  const all = [photo(1), photo(2), photo(3)];
  assert.deepEqual(geotagTargets(all[0], all, new Set([1, 2])).map((p) => p.imgid), [1, 2]);
  assert.deepEqual(geotagTargets(all[0], all, new Set([2, 3])).map((p) => p.imgid), [1], 'an unselected photo drags alone');
  assert.deepEqual(geotagTargets(all[0], all, new Set([1])).map((p) => p.imgid), [1]);
  // identical to the real markScope for every drag input
  for (const selection of [new Set([1, 2]), new Set([2, 3]), new Set([1]), new Set()]) {
    assert.deepEqual(geotagTargets(all[0], all, selection), markScope(all[0], all, selection));
  }
});

test('geotagTargets never adds paired files silently; hidden partners are counted', () => {
  const raw = photo(1, { path: '/folder/pair.orf', filename: 'pair.orf' });
  const jpg = photo(2, { path: '/folder/pair.jpg', filename: 'pair.jpg' });
  const companions = new Map([[1, [jpg]]]);
  const targets = geotagTargets(null, [raw, jpg], new Set([1]));
  assert.deepEqual(targets.map((p) => p.imgid), [1], 'the partner is not a target');
  assert.equal(hiddenPartnerCount(targets, companions), 1, 'the paired JPEG is counted, not targeted');
  assert.equal(hiddenPartnerCount([raw, jpg], companions), 0, 'a partner that is itself a target is not hidden');
  assert.equal(hiddenPartnerCount([raw, photo(3)], new Map([[1, [jpg]], [3, [jpg]]])), 1, 'shared partners count once');
});

test('classifyGeotagTarget: mutually exclusive categories, ineligible reasons first', () => {
  const located = photo(1, { location: { latitude: 10, longitude: 20 } });
  const same = photo(2, { location: { ...PROPOSED } });
  assert.equal(classifyGeotagTarget(located, PROPOSED, false), 'located', 'skipped by default');
  assert.equal(classifyGeotagTarget(located, PROPOSED, true), 'replace', 'explicit replacement');
  assert.equal(classifyGeotagTarget(same, PROPOSED, false), 'unchanged');
  assert.equal(classifyGeotagTarget(same, PROPOSED, true), 'unchanged', 'replacing with the same value is not a rewrite');
  assert.equal(classifyGeotagTarget(photo(3), PROPOSED, false), 'eligible');
  assert.equal(classifyGeotagTarget(photo(-1, { location: { latitude: 10, longitude: 20 } }), PROPOSED, true), 'remote', 'remote dominates replace');
  assert.equal(classifyGeotagTarget(photo(-2, { location: { ...PROPOSED } }), PROPOSED, false), 'remote', 'remote dominates unchanged');
  assert.equal(classifyGeotagTarget(photo(4, { media_kind: 'video', filename: 'clip.mov' }), PROPOSED, false), 'video');
  assert.equal(classifyGeotagTarget(photo(5, { filename: 'clip.mp4' }), PROPOSED, false), 'video', 'the filename fallback names a video');
  assert.equal(classifyGeotagTarget(photo(6, { indexOnly: true }), PROPOSED, false), 'index-only');
  assert.equal(classifyGeotagTarget(
    photo(7, { location: { latitude: PROPOSED.latitude + 5e-7, longitude: PROPOSED.longitude } }), PROPOSED, false),
    'unchanged', 'within tolerance');
  const mounted = -(2 ** 41) - 1;
  const mountedVideo = photo(mounted, { media_kind: 'video', filename: 'clip.mov' });
  assert.equal(classifyGeotagTarget(mountedVideo, PROPOSED, false), 'video',
    'Rust mounted IDs are local videos, not Immich entries');
  assert.equal(geotagIntrinsicSkip(mountedVideo), 'video');
  assert.equal(geotagIntrinsicSkip(photo(mounted, { filename: 'clip.mov' })), 'video',
    'the mounted-ID exception also works through the filename video fallback');
  assert.equal(classifyGeotagTarget(photo(-(2 ** 41), { media_kind: 'video' }), PROPOSED, false), 'remote',
    'the strict mounted-ID boundary matches video.rs');
  assert.equal(classifyGeotagTarget(photo(-1, { media_kind: 'video' }), PROPOSED, false), 'remote',
    'an actual negative Immich video remains remote');
});

test('summarizeGeotagTargets: categories are mutually exclusive and counts add up', () => {
  const photos = [
    photo(1),                                                  // eligible
    photo(2, { location: { latitude: 1, longitude: 2 } }),      // located / replace
    photo(3, { location: { ...PROPOSED } }),                    // unchanged
    photo(-1),                                                  // remote
    photo(4, { media_kind: 'video' }),                          // video
    photo(5, { indexOnly: true }),                              // index-only
  ];
  const off = summarizeGeotagTargets(photos, PROPOSED, false);
  assert.equal(off.total, 6);
  assert.equal(off.eligible + off.replace + off.unchanged + off.located + off.remote + off.video + off.indexOnly, 6,
    'every target falls in exactly one category');
  assert.deepEqual([off.eligible, off.replace, off.unchanged, off.located, off.remote, off.video, off.indexOnly],
    [1, 0, 1, 1, 1, 1, 1]);
  assert.equal(off.withoutLocation + off.alreadyLocated + off.ineligible, off.total);
  assert.equal(off.willWrite, 1);
  assert.equal(off.replacing, 0);
  const on = summarizeGeotagTargets(photos, PROPOSED, true);
  assert.equal(on.replacing, 1, 'the replacement count is computed independently of the skip count');
  assert.equal(on.located, 0);
  assert.equal(on.willWrite, 2);
  assert.equal(on.unchanged, 1, 'turning replacement on never rewrites an unchanged target');
  assert.equal(on.withoutLocation + on.alreadyLocated + on.ineligible, on.total);
});

test('panel and coordinator eligibility resolve the exact path+version and skip missing rows', () => {
  const current = photo(1, { path: '/folder/a.orf', version: 2, location: { latitude: 1, longitude: 2 } });
  const otherVersion = photo(2, { path: '/folder/a.orf', version: 1 });
  const target = { path: current.path, version: 2 };
  assert.equal(geotagTargetPhoto([otherVersion, current], target), current);
  assert.equal(geotagTargetEligibility([current], target, { latitude: 1, longitude: 2 }, false), 'unchanged');
  assert.equal(geotagTargetEligibility([current], target, { latitude: 9, longitude: 9 }, false), 'located');
  assert.equal(geotagTargetEligibility([current], target, { latitude: 9, longitude: 9 }, true), 'replace');
  assert.equal(geotagTargetEligibility([otherVersion], target, { latitude: 9, longitude: 9 }, true), 'index-only');
});

test('indexed eligibility matches scan resolution, overrides and first-row wins', () => {
  const first = photo(1, { path: '/folder/a.orf', version: 2, location: { latitude: 1, longitude: 2 } });
  const duplicate = photo(99, { path: first.path, version: 2, location: null });
  const photos = [first, duplicate];
  const index = indexGeotagPhotos(photos);
  assert.equal(index.get(geotagTargetKey(first)), first, 'the first duplicate wins, as with .find()');
  const target = { path: first.path, version: 2, outcome: { status: 'pending' } };
  for (const replace of [false, true]) {
    for (const proposed of [{ latitude: 1, longitude: 2 }, { latitude: 9, longitude: 9 }]) {
      assert.equal(geotagIndexedTargetEligibility(index, target, proposed, replace),
        geotagTargetEligibility(photos, target, proposed, replace));
    }
  }
  const conflict = { ...target, outcome: { status: 'conflicted', current: { latitude: 3, longitude: 4 }, reviewed: false },
    authoritativeCurrent: { latitude: 5, longitude: 6 } };
  assert.equal(geotagIndexedTargetEligibility(index, conflict, { latitude: 3, longitude: 4 }, false),
    geotagTargetEligibility(photos, conflict, { latitude: 3, longitude: 4 }, false), 'conflict current wins');
  assert.equal(geotagIndexedTargetEligibility(index, target, PROPOSED, false, null),
    geotagTargetEligibility(photos, target, PROPOSED, false, null), 'explicit current wins');
  assert.equal(geotagIndexedTargetEligibility(indexGeotagPhotos([]), target, PROPOSED, false), 'index-only');
});

test('the cached photo index reuses only the same listing identity', () => {
  const first = photo(1, { path: '/folder/a.orf', version: 2 });
  const photos = [first];
  const cached = cachedGeotagPhotoIndex(photos);
  assert.equal(cachedGeotagPhotoIndex(photos), cached, 'the same array reuses its index');
  assert.equal(cached.get(geotagTargetKey(first)), first);
  const replacement = [photo(2, { path: '/folder/b.orf' })];
  const other = cachedGeotagPhotoIndex(replacement);
  assert.notEqual(other, cached, 'a new listing gets a new weakly keyed entry');
  assert.equal(other.has(geotagTargetKey(first)), false);
  assert.equal(cachedGeotagPhotoIndex(replacement), other);
  clearCachedGeotagPhotoIndexes();
  assert.notEqual(cachedGeotagPhotoIndex(photos), cached,
    'leaving Geotag releases even an index whose listing is still alive');
});

test('staging snapshots path, version, epoch and imgid, with an explicitly unknown before by default', () => {
  resetStore();
  const p = photo(1, { path: '/folder/a.orf', version: 2, location: { latitude: 1, longitude: 2 } });
  const draft = stage([p]);
  assert.equal(draft.replaceExisting, false, 'replacement is off by default');
  assert.equal(draft.targets.length, 1);
  const target = draft.targets[0];
  assert.deepEqual([target.path, target.version, target.epoch, target.imgid], ['/folder/a.orf', 2, 7, 1]);
  assert.deepEqual(target.before, { known: false }, 'never constructed from ImageEntry, which omits elevation');
  assert.deepEqual(target.expected, { known: false });
  assert.deepEqual(target.outcome, { status: 'pending' });
  assert.equal(geotagTargetKey(target), '2:/folder/a.orf', 'path + version is the identity');
  assert.equal(geotagTargetKey({ path: '/folder/a.orf' }), '0:/folder/a.orf');
  // an engine-supplied before value is accepted as-is, elevation included
  resetStore();
  const before = () => ({ known: true, value: { latitude: 1, longitude: 2, elevation: 430 } });
  const staged = stage([p], PROPOSED, { before });
  assert.deepEqual(staged.targets[0].before, { known: true, value: { latitude: 1, longitude: 2, elevation: 430 } });
  assert.deepEqual(staged.targets[0].expected, staged.targets[0].before, 'expected starts as before');
});

test('cached coordinates can be a baseline, but epoch refresh cannot reauthorize stale snapshots', () => {
  resetStore();
  const expected = (photo) => ({ known: true, value: photo.location ? { ...photo.location, elevation: null } : null });
  stage([photo(1, { location: { latitude: 1, longitude: 2 } })], PROPOSED, { expected });
  const target = geotagState().draft.targets[0];
  assert.deepEqual(target.before, { known: false });
  assert.deepEqual(target.expected, { known: true, value: { latitude: 1, longitude: 2, elevation: null } });

  stage([photo(1), photo(2)], PROPOSED, { expected });
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED });
  const baseline = geotagState().draft.targets[0].expected;
  assert.equal(store.refreshGeotagEpoch(9), false);
  const state = geotagState();
  assert.equal(state.draft.targets[0].epoch, 7, 'the original draft snapshot epoch is preserved');
  assert.equal(state.undo.targets[0].epoch, 7, 'the original Undo snapshot epoch is preserved');
  assert.deepEqual(state.draft.targets[0].expected, baseline, 'epoch refresh never makes the write unconditional');
});

test('authoritative revalidation updates identity and full baselines only with a current revision', () => {
  resetStore();
  const original = stage([photo(1, { path: '/folder/old.orf', version: 1 })]).targets[0];
  const read = {
    path: '/folder/new.orf', version: 3, imgid: 99, epoch: 9,
    current: { latitude: 4, longitude: 5, elevation: 60 },
    before: { known: true, value: { latitude: 1, longitude: 2, elevation: 10 } },
    expected: { known: true, value: { latitude: 4, longitude: 5, elevation: 60 } },
  };
  assert.equal(store.revalidateGeotagTarget(original, read), true);
  const updated = geotagState().draft.targets[0];
  assert.deepEqual(
    [updated.path, updated.version, updated.imgid, updated.epoch],
    ['/folder/new.orf', 3, 99, 9],
  );
  assert.deepEqual(updated.before, read.before);
  assert.deepEqual(updated.expected, read.expected);
  const cached = photo(1, { path: updated.path, version: updated.version, location: null });
  assert.equal(geotagTargetEligibility([cached], updated, PROPOSED, false), 'located',
    'revalidation eligibility uses the authoritative read, not cached null');
  assert.equal(geotagTargetEligibility([cached], updated, PROPOSED, true), 'replace');
  assert.notEqual(updated.revision, original.revision, 'the accepted read advances the revision token');
  const snapshot = JSON.stringify(geotagState().draft);
  assert.equal(store.revalidateGeotagTarget(original, { ...read, imgid: 100, epoch: 10 }), false,
    'a stale read cannot mutate the revalidated target');
  assert.equal(JSON.stringify(geotagState().draft), snapshot);
  assert.equal(store.revalidateGeotagTarget(updated, { ...read, epoch: 8 }), false,
    'an authoritative read cannot move the snapshot epoch backwards');
  assert.equal(JSON.stringify(geotagState().draft), snapshot);

  const current = geotagState().draft.targets[0];
  store.assignGeotagDraft({ proposed: PROPOSED, photos: [photo(2, { path: current.path, version: current.version })], epoch: 9 });
  assert.equal(store.revalidateGeotagTarget(current, read), false,
    'a read for a reassigned target cannot mutate its replacement');
});

test('staging a new draft replaces the old one; nothing retargets a staged draft', () => {
  resetStore();
  stage([photo(1), photo(2)]);
  assert.deepEqual(geotagState().draft.targets.map((t) => t.imgid), [1, 2]);
  stage([photo(3)]);
  assert.deepEqual(geotagState().draft.targets.map((t) => t.imgid), [3]);
  store.setGeotagReplaceExisting(true);
  assert.equal(geotagState().draft.replaceExisting, true);
  store.clearGeotagDraft();
  assert.equal(geotagState().draft, null);
});

test('applied and unchanged targets leave the draft; the rest remain with their outcome', () => {
  resetStore();
  stage([photo(1), photo(2), photo(3), photo(4), photo(5), photo(6)]);
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: { ...PROPOSED, elevation: null } });
  recordOutcome(key(2), { status: 'unchanged' });
  recordOutcome(key(3), { status: 'failed', reason: 'write-failed' });
  recordOutcome(key(4), { status: 'conflicted', current: { latitude: 1, longitude: 2 } });
  recordOutcome(key(5), { status: 'unknown', reason: 'engine-restarted' });
  recordOutcome(key(6), { status: 'skipped', category: 'located' });
  const state = geotagState();
  assert.deepEqual(state.draft.targets.map((t) => t.imgid), [3, 4, 5, 6], 'applied and unchanged left the draft');
  assert.deepEqual(state.draft.targets.map((t) => t.outcome.status), ['failed', 'conflicted', 'unknown', 'skipped']);
  assert.deepEqual(state.run.counts,
    { applied: 1, unchanged: 1, skipped: 1, failed: 1, conflicted: 1, unknown: 1, notAttempted: 0 });
  assert.equal(state.undo.targets.length, 1);
  assert.deepEqual(state.undo.targets[0].before, null);
  assert.deepEqual(state.undo.targets[0].after, { ...PROPOSED, elevation: null });
  assert.deepEqual(state.undo.targets[0].outcome, { status: 'pending' });
  assert.deepEqual([state.undo.targets[0].path, state.undo.targets[0].version, state.undo.targets[0].epoch],
    ['/folder/photo-1.jpg', 0, 7], 'the Undo entry carries the path/version/epoch identity');
});

test('an applied reply without full before/after stays actionable and never fabricates Undo', () => {
  resetStore();
  stage([photo(1)]);
  const id = store.beginGeotagRun('apply');
  assert.equal(recordOutcome(key(1), { status: 'applied', after: PROPOSED }, id), true);
  const state = geotagState();
  assert.equal(state.undo, null);
  assert.deepEqual(state.draft.targets[0].outcome,
    { status: 'unknown', reason: 'incomplete-applied-reply' });
  assert.equal(state.run.results[key(1)], 'unknown');
  assert.equal(state.run.counts.applied, 0);
  assert.equal(state.run.counts.unknown, 1);
  store.finishGeotagRun(id);
});

test('the draft is gone once every target left it', () => {
  resetStore();
  stage([photo(1), photo(2)]);
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED });
  assert.equal(geotagState().draft.targets.length, 1);
  recordOutcome(key(2), { status: 'unchanged' });
  assert.equal(geotagState().draft, null);
  assert.equal(geotagState().undo.targets.length, 1);
});

test('Stop marks only unstarted candidates and lets the explicit in-flight reply settle', () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  const id = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED }, id);
  assert.equal(store.beginGeotagAttempt(id, key(2)), true);
  store.stopGeotagRun('stopped', id);
  let state = geotagState();
  assert.equal(state.run.status, 'stopped');
  assert.equal(state.run.inFlight, key(2));
  assert.deepEqual(state.draft.targets.map((t) => t.outcome), [
    { status: 'pending' },
    { status: 'not-attempted', reason: 'stopped' },
  ]);
  assert.equal(state.draft.targets[0].outcome.status, 'pending',
    'the started target is not marked not-attempted');
  assert.equal(state.run.counts.notAttempted, 1);
  // The started operation still finishes and its reply replaces no other result.
  assert.equal(recordOutcome(key(2), { status: 'failed', reason: 'write-failed' }, id), true);
  state = geotagState();
  assert.equal(state.run.inFlight, null);
  assert.deepEqual(state.draft.targets[0].outcome, { status: 'failed', reason: 'write-failed', reviewed: false });
  assert.deepEqual(state.run.counts,
    { applied: 1, unchanged: 0, skipped: 0, failed: 1, conflicted: 0, unknown: 0, notAttempted: 1 });
  store.finishGeotagRun(id);
  // the first unknown ends the run: the rest are not attempted
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  const unknownId = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'unknown', reason: 'engine-restarted' }, unknownId);
  store.stopGeotagRun('unknown-stop', unknownId);
  state = geotagState();
  assert.equal(state.run.status, 'finished');
  assert.deepEqual(state.draft.targets.map((t) => t.outcome.status), ['unknown', 'not-attempted', 'not-attempted']);
  assert.deepEqual(state.draft.targets[1].outcome, { status: 'not-attempted', reason: 'unknown-stop' });
});

test('Done dismisses progress but preserves outcomes and never re-enables ordinary Apply', () => {
  resetStore();
  stage([photo(1), photo(2), photo(3), photo(4)]);
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED });
  recordOutcome(key(2), { status: 'failed', reason: 'write-failed' });
  recordOutcome(key(3), { status: 'conflicted', current: { latitude: 5, longitude: 6 } });
  recordOutcome(key(4), { status: 'unknown', reason: 'engine-restarted' });
  store.reviewGeotagFailure(key(2));
  store.reviewGeotagConflict(key(3), { latitude: 5, longitude: 6 });
  store.dismissGeotagRun();
  const state = geotagState();
  assert.equal(state.run, null, 'the progress result is dismissed');
  assert.equal(state.undo.targets.length, 1, 'Undo remains after Done');
  assert.deepEqual(state.draft.targets.map((t) => t.outcome.status), ['failed', 'conflicted', 'unknown'], 'outcomes preserved');
  assert.equal(state.draft.targets[0].outcome.reviewed, false, 'a later Retry requires a fresh review');
  assert.equal(state.draft.targets[1].outcome.reviewed, false);
  for (const target of state.draft.targets) {
    assert.equal(ordinaryAttempt(target, 'eligible'), 'blocked');
    assert.equal(ordinaryAttempt(target, 'replace'), 'blocked');
  }
});

test('ordinary Apply: not-attempted and skipped targets follow the current eligibility', () => {
  const target = (outcome) => ({
    path: '/p', version: 0, epoch: 1, imgid: 1,
    before: { known: false }, expected: { known: false }, outcome,
  });
  assert.equal(ordinaryAttempt(target({ status: 'pending' }), 'eligible'), 'write');
  assert.equal(ordinaryAttempt(target({ status: 'pending' }), 'replace'), 'write');
  assert.equal(ordinaryAttempt(target({ status: 'pending' }), 'unchanged'), 'unchanged');
  assert.equal(ordinaryAttempt(target({ status: 'pending' }), 'located'), 'skip');
  assert.equal(ordinaryAttempt(target({ status: 'pending' }), 'remote'), 'skip');
  assert.equal(ordinaryAttempt(target({ status: 'not-attempted', reason: 'stopped' }), 'eligible'), 'write');
  // the explicit replacement rule re-considers a location skip; ineligible reasons never do
  assert.equal(ordinaryAttempt(target({ status: 'skipped', category: 'located' }), 'replace'), 'write');
  assert.equal(ordinaryAttempt(target({ status: 'skipped', category: 'located' }), 'located'), 'skip');
  assert.equal(ordinaryAttempt(target({ status: 'skipped', category: 'remote' }), 'remote'), 'skip');
  assert.equal(ordinaryAttempt(target({ status: 'skipped', category: 'video' }), 'video'), 'skip');
  assert.equal(ordinaryAttempt(target({ status: 'skipped', category: 'index-only' }), 'index-only'), 'skip');
});

test('failed targets require review, then the explicit Retry action', () => {
  resetStore();
  stage([photo(1), photo(2)]);
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED });
  recordOutcome(key(2), { status: 'failed', reason: 'write-failed' });
  store.finishGeotagRun();
  let state = geotagState();
  assert.equal(state.run.status, 'finished');
  const failed = state.draft.targets[0];
  assert.equal(reviewedAttempt(failed, 'eligible'), 'blocked', 'no retry before review');
  assert.equal(ordinaryAttempt(failed, 'eligible'), 'blocked', 'ordinary Apply never retries a failure');
  store.reviewGeotagFailure(key(2));
  state = geotagState();
  assert.equal(reviewedAttempt(state.draft.targets[0], 'eligible'), 'write');
  // a Retry appends to the existing Undo entry; an ordinary Apply would replace it
  store.beginGeotagRun('retry');
  state = geotagState();
  assert.equal(state.run.mode, 'retry');
  assert.equal(state.undo.targets.length, 1, 'the previous applied set survives a Retry start');
  recordOutcome(key(2), { status: 'applied', before: { latitude: 9, longitude: 9 }, after: PROPOSED });
  state = geotagState();
  assert.equal(state.draft, null, 'the retried target left the draft');
  assert.equal(state.undo.targets.length, 2, 'the retried write joins the Undo entry');
  assert.equal(store.beginGeotagRun('apply'), null, 'a second operation cannot replace an active Retry');
  store.finishGeotagRun();
  store.beginGeotagRun('apply');
  assert.equal(geotagState().undo, null, 'another Apply start replaces the previous Undo entry');
});

test('conflict review moves expected to the reviewed current value; the decision follows skip/replace', () => {
  resetStore();
  const before = () => ({ known: true, value: { latitude: 1, longitude: 2, elevation: 10 } });
  stage([photo(1)], PROPOSED, { before });
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'conflicted', current: { latitude: 5, longitude: 6, elevation: 20 } });
  let target = geotagState().draft.targets[0];
  assert.deepEqual(target.expected, { known: true, value: { latitude: 1, longitude: 2, elevation: 10 } },
    'expected is untouched before review');
  assert.equal(reviewedAttempt(target, 'replace'), 'blocked', 'no decision before review');
  store.reviewGeotagConflict(key(1), { latitude: 5, longitude: 6, elevation: 20 });
  target = geotagState().draft.targets[0];
  assert.deepEqual(target.expected, { known: true, value: { latitude: 5, longitude: 6, elevation: 20 } },
    'expected moves to the reviewed current value');
  assert.deepEqual(target.outcome, { status: 'conflicted', current: { latitude: 5, longitude: 6, elevation: 20 }, reviewed: true });
  assert.equal(reviewedAttempt(target, 'located'), 'skip', 'replacement off: the reviewed conflict skips');
  assert.equal(reviewedAttempt(target, 'replace'), 'write', 'replacement on: the reviewed conflict writes');
  assert.equal(reviewedAttempt(target, 'eligible'), 'write', 'no current location: writes');
  assert.equal(reviewedAttempt(target, 'unchanged'), 'unchanged');
  assert.equal(reviewedAttempt(target, 'remote'), 'skip');
  assert.equal(ordinaryAttempt(target, 'replace'), 'blocked', 'ordinary Apply still excludes a reviewed conflict');
});

test('authoritative conflict current drives Replace off/on and reviewed skip/unchanged actions', () => {
  resetStore();
  const cached = photo(1, { location: null });
  const current = { latitude: 5, longitude: 6, elevation: 20 };
  stage([cached]);
  const id = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'conflicted', current }, id);
  store.finishGeotagRun(id);
  assert.equal(store.reviewGeotagConflict(key(1), current), true);
  const target = geotagState().draft.targets[0];
  assert.equal(cached.location, null, 'the cached row is deliberately stale');
  assert.equal(geotagTargetEligibility([cached], target, PROPOSED, false), 'located');
  assert.equal(geotagTargetEligibility([cached], target, PROPOSED, true), 'replace');
  assert.equal(geotagTargetEligibilityWithCurrent([cached], target, PROPOSED, false, null), 'eligible',
    'an explicit authoritative null overrides both cached and conflict values');
  assert.equal(reviewedAttempt(target, 'located'), 'skip', 'Replace off skips the reviewed conflict');
  assert.equal(reviewedAttempt(target, 'replace'), 'write', 'Replace on permits the reviewed conflict');
  assert.equal(isGeotagAttemptActionable(reviewedAttempt(target, 'located')), true,
    'a reviewed skip is actionable, not a blocked non-decision');
  const unchanged = {
    ...target,
    outcome: { status: 'conflicted', current: { ...PROPOSED, elevation: 20 }, reviewed: true },
  };
  assert.equal(geotagTargetEligibility([cached], unchanged, PROPOSED, false), 'unchanged');
  assert.equal(reviewedAttempt(unchanged, 'unchanged'), 'unchanged');
  assert.equal(isGeotagAttemptActionable(reviewedAttempt(unchanged, 'unchanged')), true);
  const reviewedFailure = { ...target, outcome: { status: 'failed', reason: 'write-failed', reviewed: true } };
  assert.equal(reviewedAttempt(reviewedFailure, 'located'), 'skip',
    'Replace off also prevents a reviewed failure from overwriting a location');
});

test('unknown stays blocked pending a re-read, then classifies per the post-restart table', () => {
  resetStore();
  const before = () => ({ known: true, value: { latitude: 1, longitude: 2, elevation: 10 } });
  stage([photo(1), photo(2), photo(3), photo(4)], PROPOSED, { before });
  store.beginGeotagRun('apply');
  for (const n of [1, 2, 3, 4]) recordOutcome(key(n), { status: 'unknown', reason: 'engine-restarted' });
  let state = geotagState();
  for (const target of state.draft.targets) {
    assert.equal(ordinaryAttempt(target, 'eligible'), 'blocked');
    assert.equal(reviewedAttempt(target, 'eligible'), 'blocked', 'unknown is never retried');
  }
  // drive or engine still unavailable: stays unknown, no Retry
  store.rereadGeotagUnknown(key(1), undefined);
  assert.equal(geotagState().draft.targets[0].outcome.status, 'unknown');
  // coordinates match the proposed value: applied; Undo gains it because the full old value is known
  store.rereadGeotagUnknown(key(1), { ...PROPOSED, elevation: 30 });
  state = geotagState();
  assert.deepEqual(state.draft.targets.map((t) => t.imgid), [2, 3, 4]);
  assert.equal(state.undo.targets.length, 1);
  assert.deepEqual(state.undo.targets[0].before, { latitude: 1, longitude: 2, elevation: 10 });
  assert.deepEqual(state.undo.targets[0].after, { ...PROPOSED, elevation: 30 });
  // coordinates match the expected value: failed, not written; Retry allowed after review
  store.rereadGeotagUnknown(key(2), { latitude: 1, longitude: 2, elevation: 10 });
  state = geotagState();
  assert.deepEqual(state.draft.targets[0].outcome, { status: 'failed', reason: 'not-written', reviewed: false });
  // anything else: conflict, to review before another decision
  store.rereadGeotagUnknown(key(3), { latitude: 9, longitude: 9 });
  state = geotagState();
  assert.deepEqual(state.draft.targets[1].outcome, { status: 'conflicted', current: { latitude: 9, longitude: 9 }, reviewed: false });
  assert.deepEqual(state.run.counts,
    { applied: 1, unchanged: 0, skipped: 0, failed: 1, conflicted: 1, unknown: 1, notAttempted: 0 },
    'each re-read replaces unknown in the derived counts');
  // an unknown before value means no Undo entry for an applied re-read
  resetStore();
  stage([photo(5)]); // no engine before: explicitly unknown
  store.beginGeotagRun('apply');
  recordOutcome(key(5), { status: 'unknown', reason: 'engine-restarted' });
  store.rereadGeotagUnknown(key(5), PROPOSED);
  state = geotagState();
  assert.equal(state.draft, null);
  assert.equal(state.undo, null, 'elevation not captured is never claimed to restore');
});

test('an old unknown re-read never changes newer-run results or counts', () => {
  resetStore();
  stage([photo(1), photo(2)]);
  const oldRun = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'unknown', reason: 'engine-restarted' }, oldRun);
  store.stopGeotagRun('unknown-stop', oldRun);
  assert.deepEqual(geotagState().run.counts,
    { applied: 0, unchanged: 0, skipped: 0, failed: 0, conflicted: 0, unknown: 1, notAttempted: 1 });

  const newRun = store.beginGeotagRun('retry', [key(1)]);
  store.finishGeotagRun(newRun);
  assert.deepEqual(geotagState().run.results, {});
  assert.equal(store.rereadGeotagUnknown(key(1), PROPOSED, oldRun), true,
    'an unrelated newer run does not permanently block the unknown target');
  const state = geotagState();
  assert.deepEqual(state.draft.targets.map((target) => target.imgid), [2]);
  assert.deepEqual(state.run.results, {}, 'the newer run did not inherit the old reply');
  assert.deepEqual(state.run.counts,
    { applied: 0, unchanged: 0, skipped: 0, failed: 0, conflicted: 0, unknown: 0, notAttempted: 0 });
});

test('Stop marks only the current run candidates', () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  const id = store.beginGeotagRun('retry', [key(2)]);
  store.stopGeotagRun('stopped', id);
  const state = geotagState();
  assert.deepEqual(state.draft.targets.map((target) => target.outcome.status),
    ['pending', 'not-attempted', 'pending']);
  assert.deepEqual(state.run.results, { [key(2)]: 'not-attempted' });
  assert.equal(state.run.counts.notAttempted, 1);
});

test('unlabelled replies cannot bypass an existing attempt boundary', () => {
  resetStore();
  stage([photo(1)]);
  const oldRun = store.beginGeotagRun('apply', [key(1)]);
  assert.equal(store.recordGeotagOutcome(key(1), { status: 'failed', reason: 'unlabelled' }), false);
  assert.deepEqual(geotagState().draft.targets[0].outcome, { status: 'pending' });
  store.finishGeotagRun(oldRun);
  const newRun = store.beginGeotagRun('apply', [key(1)]);
  assert.equal(store.recordGeotagOutcome(key(1), {
    status: 'applied', before: null, after: PROPOSED,
  }), false, 'an unlabelled late reply is not assigned to the newer run');
  assert.equal(store.recordGeotagOutcome(key(1), {
    status: 'applied', before: null, after: PROPOSED,
  }, oldRun), false);
  assert.equal(geotagState().draft.targets.length, 1);
  assert.equal(geotagState().undo, null);
  store.finishGeotagRun(newRun);
});

test('late replies from an older Apply or Undo cannot alter a newer attempt', () => {
  resetStore();
  stage([photo(1), photo(2)]);
  const oldRun = store.beginGeotagRun('apply', [key(1), key(2)]);
  assert.equal(store.beginGeotagAttempt(oldRun, key(1)), true);
  recordOutcome(key(1), { status: 'failed', reason: 'old-failure' }, oldRun);
  store.finishGeotagRun(oldRun);
  const currentRun = store.beginGeotagRun('apply', [key(1), key(2)]);
  assert.notEqual(currentRun, oldRun);
  assert.equal(recordOutcome(key(1), {
    status: 'applied', before: null, after: PROPOSED,
  }, oldRun), false, 'the old Apply reply is ignored');
  let state = geotagState();
  assert.equal(state.draft.targets.length, 2);
  assert.equal(state.undo, null);
  assert.deepEqual(state.run.counts,
    { applied: 0, unchanged: 0, skipped: 0, failed: 0, conflicted: 0, unknown: 0, notAttempted: 0 });

  assert.equal(store.beginGeotagAttempt(currentRun, key(1)), true);
  recordOutcome(key(1), { status: 'applied', before: null, after: PROPOSED }, currentRun);
  store.finishGeotagRun(currentRun);
  state = geotagState();
  assert.equal(state.undo.id, currentRun);
  const oldUndo = store.beginGeotagRun('undo', [key(1)]);
  assert.notEqual(oldUndo, currentRun, 'Undo receives a fresh attempt id');
  assert.equal(store.beginGeotagAttempt(oldUndo, key(1)), true);
  store.recordGeotagUndoOutcome(key(1), { status: 'failed', reason: 'old-undo' }, oldUndo);
  store.finishGeotagRun(oldUndo);
  const currentUndo = store.beginGeotagRun('undo', [key(1)]);
  assert.notEqual(currentUndo, oldUndo);
  assert.equal(store.recordGeotagUndoOutcome(key(1), { status: 'undone' }, oldUndo), false,
    'the old Undo reply is ignored');
  assert.equal(geotagState().undo.targets[0].outcome.reason, 'old-undo');
  assert.equal(store.beginGeotagAttempt(currentUndo, key(1)), true);
  store.recordGeotagUndoOutcome(key(1), { status: 'undone' }, currentUndo);
  assert.equal(geotagState().undo, null);
  store.finishGeotagRun(currentUndo);
});

test('an unknown re-read remains actionable during an unrelated newer run', () => {
  resetStore();
  stage([photo(1)], PROPOSED, { expected: () => ({ known: true, value: null }) });
  const oldRun = store.beginGeotagRun('apply', [key(1)]);
  recordOutcome(key(1), { status: 'unknown', reason: 'engine exited' }, oldRun);
  store.finishGeotagRun(oldRun);
  const newRun = store.beginGeotagRun('retry', [key(1)]);
  const target = geotagState().draft.targets[0];
  assert.equal(store.rereadGeotagUnknown(key(1), null, oldRun, target.revision + 1000), false,
    'the compatibility wrapper also rejects a stale revision when supplied');
  assert.equal(store.rereadGeotagTarget(target, {
    path: target.path, version: target.version, imgid: target.imgid, epoch: target.epoch, current: null,
  }, oldRun), true, 'the unrelated run is not an ownership lock');
  const state = geotagState();
  assert.deepEqual(state.draft.targets[0].outcome,
    { status: 'failed', reason: 'not-written', reviewed: false });
  assert.deepEqual(state.run.results, {}, 'the unrelated active run keeps its own results');
  assert.equal(state.run.id, newRun);
  store.finishGeotagRun(newRun);
});

test('an old applied re-read preserves its Undo as retained during a newer set', () => {
  resetStore();
  const before = () => ({ known: true, value: { latitude: 1, longitude: 2, elevation: 10 } });
  stage([photo(1), photo(2)], PROPOSED, { before });
  const oldRun = store.beginGeotagRun('apply', [key(1)]);
  recordOutcome(key(1), { status: 'unknown', reason: 'reply-lost' }, oldRun);
  store.finishGeotagRun(oldRun);
  const newRun = store.beginGeotagRun('apply', [key(2)]);
  assert.equal(store.beginGeotagAttempt(newRun, key(2)), true);
  recordOutcome(key(2), { status: 'applied', before: null, after: PROPOSED }, newRun);
  const oldTarget = geotagState().draft.targets.find((target) => target.imgid === 1);
  assert.equal(store.rereadGeotagTarget(oldTarget, {
    path: oldTarget.path, version: oldTarget.version, imgid: oldTarget.imgid, epoch: 7,
    current: { ...PROPOSED, elevation: 30 },
  }, oldRun), true);
  const state = geotagState();
  assert.equal(state.draft, null);
  assert.equal(state.run.id, newRun);
  assert.deepEqual(state.run.results, { [key(2)]: 'applied' }, 'the newer run is unchanged');
  assert.equal(state.undo.targets.length, 2, 'both full Undo snapshots survive');
  const recovered = state.undo.targets.find((target) => target.imgid === 1);
  assert.deepEqual(recovered.before, { latitude: 1, longitude: 2, elevation: 10 });
  assert.deepEqual(recovered.after, { ...PROPOSED, elevation: 30 });
  assert.deepEqual(recovered.outcome, { status: 'not-attempted', reason: 'request-refused' });
  assert.deepEqual(pendingUndoTargets(state).map((target) => target.imgid), [2],
    'the recovered old-set write is not silently pending in the newer set');
  assert.equal(retainedUndoTargets(state).some((target) => target.imgid === 1), true,
    'the recovered write remains explicitly actionable');
  store.finishGeotagRun(newRun);
});

test('Undo affects only the latest applied set and preserves every unapplied draft', () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  store.beginGeotagRun('apply');
  recordOutcome(key(1), {
    status: 'applied',
    before: { latitude: 1, longitude: 2, elevation: 5 },
    after: { ...PROPOSED, elevation: null },
  });
  recordOutcome(key(2), { status: 'failed', reason: 'write-failed' });
  recordOutcome(key(3), { status: 'skipped', category: 'located' });
  store.finishGeotagRun();
  store.dismissGeotagRun();
  let state = geotagState();
  assert.equal(pendingUndoTargets(state).length, 1);
  const undoKey = geotagTargetKey(state.undo.targets[0]);
  assert.equal(undoKey, key(1));
  // a partial Undo reports accurately and keeps the draft untouched
  store.recordGeotagUndoOutcome(undoKey, { status: 'conflicted', current: { latitude: 8, longitude: 8 } });
  state = geotagState();
  assert.equal(state.undo.targets.length, 1);
  assert.deepEqual(state.undo.targets[0].outcome, { status: 'conflicted', current: { latitude: 8, longitude: 8 } });
  assert.equal(pendingUndoTargets(state).length, 0, 'a conflicted Undo is not sent again');
  assert.deepEqual(state.draft.targets.map((t) => t.outcome.status), ['failed', 'skipped'], 'unapplied drafts preserved');
  store.recordGeotagUndoOutcome(undoKey, { status: 'undone' });
  state = geotagState();
  assert.equal(state.undo, null, 'the entry is gone once every target is undone');
  assert.equal(state.draft.targets.length, 2, 'Undo never clears unapplied drafts');
});

test('Undo retains unresolved outcomes and requires an explicit retry selection', () => {
  resetStore();
  stage([photo(1), photo(2)]);
  const applyId = store.beginGeotagRun('apply');
  for (const n of [1, 2]) {
    recordOutcome(key(n), { status: 'applied', before: null, after: PROPOSED }, applyId);
  }
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo');
  assert.notEqual(undoId, applyId);
  assert.equal(store.beginGeotagAttempt(undoId, key(1)), true);
  store.recordGeotagUndoOutcome(key(1), { status: 'not-attempted', reason: 'engine-restarted' }, undoId);
  assert.equal(store.beginGeotagAttempt(undoId, key(2)), true);
  store.recordGeotagUndoOutcome(key(2), { status: 'unknown', reason: 'reply-lost' }, undoId);
  store.finishGeotagRun(undoId);
  let state = geotagState();
  assert.equal(state.run.mode, 'undo');
  assert.deepEqual(state.run.results, {
    [key(1)]: 'not-attempted', [key(2)]: 'unknown',
  });
  assert.deepEqual(state.undo.targets.map((target) => target.outcome), [
    { status: 'not-attempted', reason: 'engine-restarted' },
    { status: 'unknown', reason: 'reply-lost' },
  ]);
  assert.equal(pendingUndoTargets(state).length, 0, 'unresolved Undo writes are not sent again implicitly');
  assert.equal(retainedUndoTargets(state).length, 2, 'both retained outcomes remain visible');
  assert.equal(store.recordGeotagUndoOutcome(key(1), { status: 'undone' }), false,
    'an unlabelled Undo reply cannot bypass the attempt id');
  assert.equal(store.recordGeotagUndoOutcome(key(1), { status: 'undone' }, undoId), false,
    'a duplicate late reply cannot overwrite the retained outcome');
  assert.equal(store.retryGeotagUndo(key(1), state.undo.id), true,
    'one retained target can be explicitly selected');
  assert.equal(pendingUndoTargets(geotagState()).length, 1);
  assert.equal(geotagState().undo.targets[1].outcome.status, 'unknown',
    'explicit selection never retries every retained target');
});

test('retained Undo visibility separates current pending, stale pending and finished rows', () => {
  const target = (imgid, status, epoch) => ({
    path: `/photos/${imgid}.jpg`, version: 0, imgid, epoch,
    before: null, after: PROPOSED, outcome: { status },
  });
  const state = { draft: null, run: null, undo: { id: 1, targets: [
    target(1, 'pending', 7),
    target(2, 'pending', 6),
    target(3, 'failed', 7),
    target(4, 'undone', 6),
    target(5, 'undone', 7),
  ] } };
  assert.deepEqual(retainedUndoTargets(state, 7).map((target) => target.imgid), [2, 3]);
  assert.deepEqual(retainedUndoTargets(state).map((target) => target.imgid), [3],
    'without an epoch only non-pending, unfinished outcomes are retained');
});

test('outcome counts and not-in-view counts describe the remaining draft', () => {
  resetStore();
  stage([photo(1), photo(2), photo(3)]);
  store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'failed', reason: 'write-failed' });
  recordOutcome(key(2), { status: 'not-attempted', reason: 'stopped' });
  recordOutcome(key(3), { status: 'skipped', category: 'located' });
  const targets = geotagState().draft.targets;
  assert.deepEqual(countGeotagOutcomes(targets),
    { pending: 0, failed: 1, conflicted: 0, unknown: 0, 'not-attempted': 1, skipped: 1 });
  assert.equal(countNotInView(targets, [{ imgid: 1 }, { imgid: 2 }]), 1);
  assert.equal(countNotInView(targets, [{ imgid: 1 }, { imgid: 2 }, { imgid: 3 }]), 0);
});

test('not-in-view uses path+version when available and retains the imgid fallback', () => {
  const target = { imgid: 7, path: '/folder/a.orf', version: 2 };
  assert.equal(countNotInView([target], [{ imgid: 7, path: '/folder/a.orf', version: 2 }]), 0);
  assert.equal(countNotInView([target], [{ imgid: 999, path: '/folder/a.orf', version: 2 }]), 0,
    'path+version survives an imgid remap');
  assert.equal(countNotInView([target], [{ imgid: 7, path: '/folder/a.orf', version: 1 }]), 1,
    'the same imgid cannot hide a different version');
  assert.equal(countNotInView([target], [{ imgid: 7, path: '/folder/other.orf', version: 2 }]), 1,
    'the same imgid cannot hide a different path');
  assert.equal(countNotInView([{ imgid: 7 }], [{ imgid: 7 }]), 0, 'old imgid-only callers still work');
  assert.equal(countNotInView([target], [{ imgid: 7 }]), 0,
    'an old view row without path uses the compatibility fallback');
  assert.equal(countNotInView([target], [{ imgid: 7, path: '/folder/other.orf', version: 2 }, { imgid: 7 }]),
    0, 'a pathless row retains its fallback beside path-bearing rows');
  assert.equal(countNotInView([{ imgid: 7 }], [{ imgid: 7, path: '/folder/other.orf', version: 2 }]),
    0, 'a pathless target retains the imgid fallback against every view row');
});

test('useGeotag reads the current snapshot', () => {
  resetStore();
  assert.deepEqual(useGeotag(), { draft: null, run: null, undo: null });
  stage([photo(1)]);
  assert.equal(useGeotag().draft.targets.length, 1);
  resetStore();
  assert.deepEqual(useGeotag(), { draft: null, run: null, undo: null });
});

test('repeated assignments keep independent place groups and per-target coordinates', () => {
  resetStore();
  const tokyo = { latitude: 35.6762, longitude: 139.6503 };
  const paris = { latitude: 48.8566, longitude: 2.3522 };
  store.assignGeotagDraft({ proposed: tokyo, photos: [photo(1), photo(2)], epoch: 7 });
  store.assignGeotagDraft({ proposed: paris, photos: [photo(3), photo(5)], epoch: 7, approximate: true });
  let draft = geotagState().draft;
  assert.equal(geotagGroups(draft).length, 2);
  assert.equal(draft.targets.length, 4);
  assert.deepEqual(geotagTargetProposal(draft, draft.targets[0]), tokyo);
  assert.deepEqual(geotagTargetProposal(draft, draft.targets[2]), paris);
  assert.equal(geotagGroups(draft)[1].approximate, true);

  // Reusing a place adds to that group; assigning an existing photo moves it
  // rather than leaving it in two groups.
  store.assignGeotagDraft({ proposed: tokyo, photos: [photo(3), photo(4)], epoch: 7 });
  draft = geotagState().draft;
  assert.equal(geotagGroups(draft).length, 2);
  assert.equal(draft.targets.length, 5);
  assert.deepEqual(draft.targets.find((target) => target.imgid === 3).groupId,
    draft.targets.find((target) => target.imgid === 1).groupId);
  assert.equal(draft.targets.filter((target) => target.imgid === 3).length, 1);

  // Applying one group removes only its empty group, not the other place.
  store.beginGeotagRun('apply');
  for (const target of [...draft.targets]) {
    if (sameCoordinates(geotagTargetProposal(draft, target), tokyo)) {
      recordOutcome(geotagTargetKey(target), {
        status: 'applied', before: null, after: tokyo,
      });
    }
  }
  draft = geotagState().draft;
  assert.equal(draft.targets.length, 1, 'the unapplied Paris target remains');
  assert.equal(draft.targets[0].imgid, 5);
  assert.deepEqual(geotagTargetProposal(draft, draft.targets[0]), paris);
  assert.equal(geotagGroups(draft).length, 1, 'the empty Tokyo group is removed');
});

test('removing one draft group preserves the other group and its targets', () => {
  resetStore();
  const first = { latitude: 1, longitude: 2 }, second = { latitude: 3, longitude: 4 };
  store.assignGeotagDraft({ proposed: first, photos: [photo(1)], epoch: 7 });
  store.assignGeotagDraft({ proposed: second, photos: [photo(2)], epoch: 7 });
  const draft = geotagState().draft;
  const firstId = draft.targets.find((target) => target.imgid === 1).groupId;
  store.removeGeotagGroup(firstId);
  const remaining = geotagState().draft;
  assert.equal(remaining.targets.length, 1);
  assert.equal(remaining.targets[0].imgid, 2);
  assert.deepEqual(geotagTargetProposal(remaining, remaining.targets[0]), second);
  assert.equal(geotagGroups(remaining).length, 1);
});

test('offline labels ignore stale replies and review closes with its group', () => {
  resetStore();
  const draft = stage([photo(1), photo(2)]);
  const groupId = draft.groups[0].id;
  store.labelGeotagGroup(groupId, PROPOSED, 'Lisbon');
  assert.equal(geotagState().draft.groups[0].label, 'Lisbon');
  store.labelGeotagGroup(groupId, { latitude: 0, longitude: 0 }, 'Wrong place');
  store.labelGeotagGroup(groupId + 1000, PROPOSED, 'Wrong group');
  assert.equal(geotagState().draft.groups[0].label, 'Lisbon');
  store.reviewGeotagGroup(groupId);
  assert.equal(store.geotagReviewId(), groupId);
  assert.equal(store.useGeotagReview(), groupId);
  store.removeGeotagGroup(groupId);
  assert.equal(store.geotagReviewId(), null);
  assert.equal(geotagState().draft, null);
  resetStore();
});

test('stale non-unknown recovery never fabricates an applied write or Undo', () => {
  resetStore();
  const original = { latitude: 1, longitude: 2, elevation: 10 };
  const draft = stage([
    photo(1, { location: original }),
    photo(2, { location: original }),
    photo(3, { location: original }),
  ], PROPOSED, {
    before: (item) => ({ known: true, value: { ...item.location } }),
    expected: (item) => ({ known: true, value: { ...item.location } }),
  });
  const snapshots = [...draft.targets];
  const read = (target, current) => ({
    path: target.path, version: target.version, imgid: 100 + target.imgid, epoch: 8, current,
  });
  assert.equal(store.recoverGeotagDraftTarget(snapshots[0], read(snapshots[0], PROPOSED)), true);
  assert.equal(geotagState().draft.targets.length, 2);
  assert.equal(geotagState().undo, null, 'a stale snapshot is not proof that Immage applied it');

  assert.equal(store.recoverGeotagDraftTarget(snapshots[1], read(snapshots[1], original)), true);
  const baseline = geotagState().draft.targets.find((target) => target.path === snapshots[1].path);
  assert.equal(baseline.epoch, 8);
  assert.equal(baseline.imgid, 102);
  assert.deepEqual(baseline.outcome, { status: 'pending' });
  assert.deepEqual(baseline.expected, { known: true, value: original });

  const other = { latitude: 9, longitude: 9, elevation: 90 };
  assert.equal(store.recoverGeotagDraftTarget(snapshots[2], read(snapshots[2], other)), true);
  const conflict = geotagState().draft.targets.find((target) => target.path === snapshots[2].path);
  assert.deepEqual(conflict.outcome, { status: 'conflicted', current: other, reviewed: false });
  assert.deepEqual(conflict.expected, { known: true, value: original },
    'a new conflict does not move the baseline before review');
  assert.equal(store.recoverGeotagDraftTarget(snapshots[2], read(snapshots[2], other)), false,
    'a stale revision cannot recover the target twice');
  resetStore();
});

test('unknown Undo recovery compares the full value and preserves the requested restoration', () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  const before = { latitude: 1, longitude: 2, elevation: 10 };
  const after = { ...PROPOSED, elevation: null };
  recordOutcome(key(1), { status: 'applied', before, after }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo');
  store.beginGeotagAttempt(undoId, key(1));
  store.recordGeotagUndoOutcome(key(1), { status: 'unknown', reason: 'reply-lost' }, undoId);
  store.finishGeotagRun(undoId);
  const target = geotagState().undo.targets[0];
  const read = (current) => ({
    path: target.path, version: target.version, imgid: 42, epoch: 8, current,
  });

  // Elevation alone can make the restoring comparison differ.
  assert.equal(store.rereadGeotagUndoTarget(target, read({ ...after, elevation: 99 }), undoId), true);
  let retained = geotagState().undo.targets[0];
  assert.equal(retained.outcome.status, 'conflicted');
  assert.equal(retained.outcome.reviewed, false);
  assert.deepEqual(retained.before, before, 'the requested full original survives conflict');
  assert.deepEqual(retained.after, after,
    'the observed value never becomes the baseline before review');

  // Re-reading the same observed value at a newer epoch keeps the conflict.
  assert.equal(store.rereadGeotagUndoTarget(retained, {
    ...read({ ...after, elevation: 99 }), epoch: 9,
  }, undoId), true);
  retained = geotagState().undo.targets[0];
  assert.equal(retained.outcome.status, 'conflicted', 'a repeated read never promotes the conflict');
  assert.equal(retained.outcome.reviewed, false);
  assert.deepEqual(retained.after, after);

  // Only the explicit review authorizes the observed value as the new baseline.
  assert.equal(store.reviewGeotagUndoConflict(key(1)), true);
  retained = geotagState().undo.targets[0];
  assert.equal(retained.outcome.reviewed, true);
  assert.deepEqual(retained.after, { ...after, elevation: 99 },
    'the review alone moves the baseline to the reviewed current value');

  // A newer authoritative read still uses the revision token and full value.
  assert.equal(store.rereadGeotagUndoTarget(retained, {
    ...read(before), epoch: 10,
  }), true);
  assert.equal(geotagState().undo, null, 'the complete requested value is already present');
  assert.equal(geotagState().run.counts.unchanged, 1);
  assert.equal(geotagState().run.counts.conflicted, 0);
  resetStore();
});

test('unknown Undo recovery distinguishes not-written from restored', () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  const before = { latitude: 1, longitude: 2, elevation: 10 };
  const after = { ...PROPOSED, elevation: null };
  recordOutcome(key(1), { status: 'applied', before, after }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo');
  store.beginGeotagAttempt(undoId, key(1));
  store.recordGeotagUndoOutcome(key(1), { status: 'unknown', reason: 'reply-lost' }, undoId);
  store.finishGeotagRun(undoId);
  const target = geotagState().undo.targets[0];
  assert.equal(store.rereadGeotagUndoTarget(target, {
    path: target.path, version: target.version, imgid: 42, epoch: 8, current: after,
  }, undoId), true);
  const retained = geotagState().undo.targets[0];
  assert.deepEqual(retained.outcome, { status: 'failed', reason: 'not-written' });
  assert.deepEqual(retained.before, before);
  assert.deepEqual(retained.after, after);
  assert.equal(retained.epoch, 8);
  assert.equal(geotagState().run.counts.failed, 1);
  assert.equal(geotagState().run.counts.unknown, 0);
  resetStore();
});

test('repeated restarts never promote an unreviewed Undo conflict', () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  const before = { latitude: 1, longitude: 2, elevation: 10 };
  const after = { ...PROPOSED, elevation: null };
  const other = { latitude: 8, longitude: 8, elevation: 80 };
  recordOutcome(key(1), { status: 'applied', before, after }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo');
  store.beginGeotagAttempt(undoId, key(1));
  store.recordGeotagUndoOutcome(key(1), { status: 'unknown', reason: 'reply-lost' }, undoId);
  store.finishGeotagRun(undoId);
  let target = geotagState().undo.targets[0];
  const read = (current, epoch) => ({
    path: target.path, version: target.version, imgid: 42, epoch, current,
  });

  // The first recovery read observes a third value: an unreviewed conflict.
  assert.equal(store.rereadGeotagUndoTarget(target, read(other, 8), undoId), true);
  target = geotagState().undo.targets[0];
  assert.deepEqual(target.outcome, { status: 'conflicted', current: other, reviewed: false });
  assert.deepEqual(target.after, after, 'the observation never becomes the baseline');

  // A repeated restart re-reading the same value must not promote the conflict.
  assert.equal(store.rereadGeotagUndoTarget(target, read(other, 9), undoId), true);
  target = geotagState().undo.targets[0];
  assert.equal(target.outcome.status, 'conflicted');
  assert.equal(target.outcome.reviewed, false);
  assert.deepEqual(target.after, after);
  assert.equal(target.epoch, 9, 'identity and epoch still refresh from the read');
  assert.equal(store.retryGeotagUndo(key(1)), false, 'an unreviewed conflict is not retryable');
  assert.deepEqual(pendingUndoTargets(geotagState()), [], 'the conflict never re-enters the implicit plan');

  // Only the explicit review authorizes the observed value as the baseline.
  assert.equal(store.reviewGeotagUndoConflict(key(1)), true);
  target = geotagState().undo.targets[0];
  assert.deepEqual(target.after, other);
  assert.equal(target.outcome.reviewed, true);
  assert.equal(store.retryGeotagUndo(key(1)), true, 'the reviewed conflict retries explicitly');
  assert.equal(geotagState().undo.targets[0].outcome.status, 'pending');
  resetStore();
});

test('same-epoch Undo revalidation records observations without moving the baseline', () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  const before = { latitude: 1, longitude: 2, elevation: 10 };
  const after = { ...PROPOSED, elevation: null };
  recordOutcome(key(1), { status: 'applied', before, after }, applyId);
  store.finishGeotagRun(applyId);
  store.dismissGeotagRun();
  store.recordGeotagUndoOutcome(key(1), {
    status: 'conflicted', current: { latitude: 8, longitude: 8 },
  });
  let target = geotagState().undo.targets[0];
  const read = (current) => ({
    path: target.path, version: target.version, imgid: 42, epoch: target.epoch, current,
  });

  // Same-epoch revalidation of the conflict updates only the observation.
  assert.equal(store.revalidateGeotagTarget(target, read({ latitude: 8, longitude: 8 })), true);
  target = geotagState().undo.targets[0];
  assert.deepEqual(target.outcome,
    { status: 'conflicted', current: { latitude: 8, longitude: 8 }, reviewed: false });
  assert.deepEqual(target.after, after, 'revalidation never moves the authorized baseline');
  assert.equal(target.imgid, 42, 'identity still refreshes from the read');

  // A changing current value updates the observation, never the baseline.
  const changed = { latitude: 9, longitude: 9, elevation: 90 };
  assert.equal(store.revalidateGeotagTarget(target, read(changed)), true);
  target = geotagState().undo.targets[0];
  assert.deepEqual(target.outcome, { status: 'conflicted', current: changed, reviewed: false });
  assert.deepEqual(target.after, after);

  // Even a read matching the old baseline cannot promote the conflict.
  assert.equal(store.revalidateGeotagTarget(target, read(after)), true);
  target = geotagState().undo.targets[0];
  assert.equal(target.outcome.status, 'conflicted');
  assert.equal(target.outcome.reviewed, false);
  assert.deepEqual(target.after, after);
  assert.equal(store.retryGeotagUndo(key(1)), false);

  // A full match with before still finishes the Undo.
  assert.equal(store.revalidateGeotagTarget(target, read(before)), true);
  assert.equal(geotagState().undo, null, 'the requested restoration is already present');
  resetStore();
});

test('same-epoch Undo restoration updates only its owning settled run', () => {
  const setup = () => {
    resetStore();
    stage([photo(1)]);
    const applyId = store.beginGeotagRun('apply');
    const before = { latitude: 1, longitude: 2, elevation: 10 };
    const after = { ...PROPOSED, elevation: null };
    recordOutcome(key(1), { status: 'applied', before, after }, applyId);
    store.finishGeotagRun(applyId);
    const undoId = store.beginGeotagRun('undo');
    store.beginGeotagAttempt(undoId, key(1));
    store.recordGeotagUndoOutcome(key(1), {
      status: 'conflicted', current: { latitude: 8, longitude: 8, elevation: null },
    }, undoId);
    store.finishGeotagRun(undoId);
    return { before, undoId, target: geotagState().undo.targets[0] };
  };

  const owned = setup();
  assert.equal(geotagState().run.counts.conflicted, 1);
  assert.equal(store.revalidateGeotagTarget(owned.target, {
    path: owned.target.path, version: owned.target.version, imgid: owned.target.imgid,
    epoch: owned.target.epoch, current: owned.before,
  }), true);
  assert.equal(geotagState().undo, null, 'the restored target leaves the retained Undo list');
  assert.equal(geotagState().run.id, owned.undoId);
  assert.equal(geotagState().run.results[key(1)], 'unchanged',
    'a known conflict already restored is unchanged, matching the stale-read contract');
  assert.equal(geotagState().run.counts.conflicted, 0);
  assert.equal(geotagState().run.counts.unchanged, 1);

  const other = setup();
  const newerRun = store.beginGeotagRun('undo', [key(1)]);
  store.finishGeotagRun(newerRun);
  const beforeResults = { ...geotagState().run.results };
  assert.equal(store.revalidateGeotagTarget(other.target, {
    path: other.target.path, version: other.target.version, imgid: other.target.imgid,
    epoch: other.target.epoch, current: other.before,
  }), true);
  assert.equal(geotagState().run.id, newerRun);
  assert.deepEqual(geotagState().run.results, beforeResults,
    'an older target cannot rewrite a newer run’s result accounting');
  resetStore();
});

test('elevation-only reads conflict on the full Undo value without moving the baseline', () => {
  resetStore();
  stage([photo(1)]);
  const applyId = store.beginGeotagRun('apply');
  const before = { latitude: 1, longitude: 2, elevation: 10 };
  const after = { ...PROPOSED, elevation: null };
  recordOutcome(key(1), { status: 'applied', before, after }, applyId);
  store.finishGeotagRun(applyId);
  let target = geotagState().undo.targets[0];
  const read = (current) => ({
    path: target.path, version: target.version, imgid: target.imgid, epoch: target.epoch, current,
  });

  // Same coordinates as after but a different elevation: not the baseline.
  assert.equal(store.revalidateGeotagTarget(target, read({ ...after, elevation: 99 })), true);
  target = geotagState().undo.targets[0];
  assert.equal(target.outcome.status, 'conflicted');
  assert.deepEqual(target.outcome.current, { ...after, elevation: 99 });
  assert.deepEqual(target.after, after, 'an elevation-only conflict leaves the baseline untouched');

  // The exact baseline value still does not promote the existing conflict.
  assert.equal(store.revalidateGeotagTarget(target, read(after)), true);
  target = geotagState().undo.targets[0];
  assert.equal(target.outcome.status, 'conflicted');
  assert.deepEqual(target.after, after);
  resetStore();
});

test('draft reads never move expected or promote an unreviewed conflict', () => {
  resetStore();
  const original = { latitude: 1, longitude: 2, elevation: 10 };
  const observed = { latitude: 5, longitude: 6, elevation: 20 };
  stage([photo(1)], PROPOSED, {
    before: () => ({ known: true, value: { ...original } }),
    expected: () => ({ known: true, value: { ...original } }),
  });
  const applyId = store.beginGeotagRun('apply');
  recordOutcome(key(1), { status: 'conflicted', current: observed }, applyId);
  store.finishGeotagRun(applyId);
  let target = geotagState().draft.targets[0];
  assert.deepEqual(target.expected, { known: true, value: original });
  assert.deepEqual(target.outcome, { status: 'conflicted', current: observed, reviewed: false });
  const read = (current, epoch) => ({
    path: target.path, version: target.version, imgid: 42, epoch, current,
  });

  // Same-epoch revalidation records the observation only.
  assert.equal(store.revalidateGeotagTarget(target, read(observed, 7)), true);
  target = geotagState().draft.targets[0];
  assert.deepEqual(target.expected, { known: true, value: original },
    'revalidation never moves expected before review');
  assert.deepEqual(target.outcome, { status: 'conflicted', current: observed, reviewed: false });
  assert.deepEqual(target.authoritativeCurrent, observed);

  // A newer-epoch recovery read of the same value keeps the conflict.
  assert.equal(store.recoverGeotagDraftTarget(target, read(observed, 8)), true);
  target = geotagState().draft.targets[0];
  assert.equal(target.outcome.status, 'conflicted');
  assert.equal(target.outcome.reviewed, false);
  assert.deepEqual(target.expected, { known: true, value: original });
  assert.equal(target.epoch, 8);

  // Even a read matching the old baseline cannot promote the conflict.
  assert.equal(store.recoverGeotagDraftTarget(target, read(original, 9)), true);
  target = geotagState().draft.targets[0];
  assert.deepEqual(target.outcome, { status: 'conflicted', current: original, reviewed: false },
    'matching the baseline never promotes an unreviewed conflict');
  assert.deepEqual(target.expected, { known: true, value: original });
  assert.equal(reviewedAttempt(target, 'replace'), 'blocked', 'no Retry decision before review');
  assert.equal(ordinaryAttempt(target, 'replace'), 'blocked');

  // Only the explicit review authorizes the baseline and the Retry decision.
  assert.equal(store.reviewGeotagConflict(key(1), original), true);
  target = geotagState().draft.targets[0];
  assert.equal(target.outcome.reviewed, true);
  assert.deepEqual(target.expected, { known: true, value: original });
  assert.equal(reviewedAttempt(target, 'replace'), 'write');
  resetStore();
});
