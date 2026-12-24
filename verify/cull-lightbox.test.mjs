// SPDX-License-Identifier: GPL-3.0-or-later
// cullLightbox.ts: which photos the lightbox's Compare view puts left and right, and where the arrows go.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
// the app's TypeScript imports its neighbors without an extension
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./')) {
      const url = new URL(spec + '.ts', ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
});
const { compareGrid, compareView, nearestKept, paneSize, parseLightboxSplits, rejectStep, stepAllFrames } = await import('../app/src/cullLightbox.ts');
const { decisionKey } = await import('../app/src/cullModel.ts');

const d = (path, o = {}) => ({ path, version: 0, status: 'keep', group: null, best: false, reason: 'unique', ...o });
const img = (imgid, path, datetime = '') => ({ imgid, path, version: 0, exif: { datetime } });
const plan = (...ds) => new Map(ds.map((x) => [decisionKey(x.path, x.version), x]));

const a = img(1, 'a'), b = img(2, 'b'), c = img(3, 'c'), e = img(4, 'e');
const set = plan(d('a', { group: 1, best: true }), d('b', { group: 1, status: 'reject', reason: 'duplicate' }),
  d('c', { group: 1, status: 'reject', reason: 'duplicate' }), d('e', { group: 1 }));

test('a suggested reject goes right of the set best, numbered among the rejects', () => {
  const v = compareView(c, [a, e, b, c], [a, b, c, e], set);
  assert.deepEqual([v.kind, v.left.imgid, v.right.imgid, v.tag, v.at, v.total], ['set', 1, 3, 'reject', 2, 2]);
  assert.deepEqual(v.strip.map((i) => i.imgid), [1, 4, 2, 3]);
});

test('with the best open, the first suggested reject is the right-hand photo; a keeper is tagged keep', () => {
  const v = compareView(a, [a, e, b, c], [a, b, c, e], set);
  assert.deepEqual([v.left.imgid, v.right.imgid, v.tag], [1, 2, 'reject']);
  assert.equal(compareView(e, [a, e, b, c], [a, b, c, e], set).tag, 'keep');
});

test('a set without rejects shows another of its frames on the right, tagged keep', () => {
  const only = plan(d('a', { group: 1, best: true }), d('e', { group: 1 }));
  const v = compareView(a, [a, e], [a, e], only);
  assert.deepEqual([v.right.imgid, v.tag, v.at, v.total], [4, 'keep', 0, 0]);
});

test('a set with every photo rejected stays in Compare view anchored on the first frame', () => {
  const allRejected = plan(
    d('a', { group: 1, status: 'reject', reason: 'duplicate' }),
    d('b', { group: 1, status: 'reject', reason: 'duplicate' }),
    d('c', { group: 1, status: 'reject', reason: 'duplicate' }),
  );
  const v = compareView(a, [a, b, c], [a, b, c], allRejected);
  assert.deepEqual([v.kind, v.left.imgid, v.right.imgid, v.tag, v.at, v.total], ['set', 1, 2, 'reject', 2, 3]);
  assert.deepEqual(v.panes.map((i) => i.imgid), [1, 2]);
  const v2 = compareView(c, [a, b, c], [a, b, c], allRejected);
  assert.deepEqual([v2.kind, v2.left.imgid, v2.right.imgid, v2.tag, v2.at, v2.total], ['set', 1, 3, 'reject', 3, 3]);
});

test('a set of one frame has no right-hand photo', () => {
  const one = plan(d('a', { group: 1, best: true }));
  const v = compareView(a, [a], [a], one);
  assert.deepEqual([v.right, v.tag, v.total], [null, null, 0]);
});

test('arrows step through the suggested rejects only', () => {
  const rejects = [b, c];
  assert.equal(rejectStep(rejects, b, 1).imgid, 3);
  assert.equal(rejectStep(rejects, b, -1), null);
  assert.equal(rejectStep(rejects, c, 1), null);
  assert.equal(rejectStep(rejects, a, 1).imgid, 2);
  assert.equal(rejectStep(rejects, a, -1).imgid, 3);
  assert.equal(rejectStep([], a, 1), null);
});

test('a blur reject goes left, the kept frame nearest by capture time right', () => {
  const x = img(10, 'x', '2026:01:01 10:00:10'), k1 = img(11, 'k1', '2026:01:01 10:00:00'), k2 = img(12, 'k2', '2026:01:01 10:05:00');
  const y = img(13, 'y', '2026:01:01 10:09:00');
  const p = plan(d('x', { status: 'reject', reason: 'blurry' }), d('y', { status: 'reject', reason: 'blurry' }), d('k1'), d('k2'));
  const v = compareView(x, [x, y], [k2, x, k1, y], p);
  assert.deepEqual([v.kind, v.left.imgid, v.right.imgid, v.tag, v.at, v.total], ['blur', 10, 11, 'nearest', 1, 2]);
  assert.equal(compareView(y, [x, y], [k1, k2, y], p).right.imgid, 12);
});

test('without capture times the nearest kept frame by place wins; none at all gives no right photo', () => {
  const x = img(10, 'x'), k1 = img(11, 'k1'), k2 = img(12, 'k2');
  assert.equal(nearestKept(x, [k1, k2, x], (i) => i.imgid !== 10).imgid, 12);
  assert.equal(nearestKept(x, [x], () => true), null);
});

test('a single keeper or a photo without a decision has no Compare view', () => {
  const k = img(20, 'k');
  assert.equal(compareView(k, [k], [k], plan(d('k'))), null);
  assert.equal(compareView(k, [k], [k], plan()), null);
});

test('the remembered splits migrate legacy names, clamp 1..6, and default to 2', () => {
  assert.deepEqual(
    [null, 'single', 'compare', '1', '3', '6', '0', '9', 'x'].map(parseLightboxSplits),
    [2, 1, 2, 1, 3, 6, 1, 6, 2],
  );
});

test('compareGrid chooses columns and rows for 1 to 6 panes', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(compareGrid), [
    { cols: 1, rows: 1 },
    { cols: 2, rows: 1 },
    { cols: 3, rows: 1 },
    { cols: 2, rows: 2 },
    { cols: 3, rows: 2 },
    { cols: 3, rows: 2 },
  ]);
});

test('duplicate set panes anchor Best in pane 0 and page remaining frames in windows of splits - 1', () => {
  const f = [1, 2, 3, 4, 5, 6].map((n) => img(n, `f${n}`));
  const p = plan(
    d('f1', { group: 1, best: true }),
    d('f2', { group: 1, status: 'reject', reason: 'duplicate' }),
    d('f3', { group: 1 }),
    d('f4', { group: 1, status: 'reject', reason: 'duplicate' }),
    d('f5', { group: 1, status: 'reject', reason: 'duplicate' }),
    d('f6', { group: 1, status: 'reject', reason: 'duplicate' }),
  );
  // splits = 3 => pageSize = 2: [best, o0, o1], [best, o2, o3], [best, o4]
  assert.deepEqual(compareView(f[0], f, f, p, 3).panes.map((x) => x.imgid), [1, 2, 3]);
  assert.deepEqual(compareView(f[2], f, f, p, 3).panes.map((x) => x.imgid), [1, 2, 3]);
  assert.deepEqual(compareView(f[3], f, f, p, 3).panes.map((x) => x.imgid), [1, 4, 5]);
  assert.deepEqual(compareView(f[5], f, f, p, 3).panes.map((x) => x.imgid), [1, 6]);
  // small sets do not pad with empty boxes
  assert.deepEqual(compareView(a, [a, e, b], [a, e, b], set, 6).panes.map((x) => x.imgid), [1, 4, 2]);
});

test('blur stop keeps nearestKept at 2 splits and pages blurry frames at 3+ splits', () => {
  const b = [10, 11, 12, 13, 14].map((n) => img(n, `b${n}`, `2026:01:01 10:00:${n}`));
  const k = img(20, 'k', '2026:01:01 10:00:00');
  const p = plan(...b.map((x) => d(x.path, { status: 'reject', reason: 'blurry' })), d('k'));
  assert.deepEqual(compareView(b[0], b, [k, ...b], p, 2).panes.map((x) => x.imgid), [10, 20]);
  assert.deepEqual(compareView(b[1], b, [k, ...b], p, 3).panes.map((x) => x.imgid), [10, 11, 12]);
  assert.deepEqual(compareView(b[4], b, [k, ...b], p, 3).panes.map((x) => x.imgid), [13, 14]);
});

test('stepAllFrames walks every frame in strip order and stops at the ends', () => {
  const strip = [a, e, b, c];
  assert.equal(stepAllFrames(strip, a, -1), null);
  assert.equal(stepAllFrames(strip, a, 1).imgid, 4);
  assert.equal(stepAllFrames(strip, e, 1).imgid, 2);
  assert.equal(stepAllFrames(strip, c, 1), null);
  assert.equal(stepAllFrames(strip, img(99, 'z'), 1), null);
});

test('paneSize keeps portrait and cropped bitmap aspect ratios even when library dimensions are unrotated landscape', () => {
  // Portrait photo whose library entry reports unrotated 6000x4000 sensor dimensions
  assert.deepEqual(paneSize({ width: 400, height: 600 }, { w: 6000, h: 4000 }, false), { w: 4000, h: 6000 });
  // Landscape photo matches directly
  assert.deepEqual(paneSize({ width: 600, height: 400 }, { w: 6000, h: 4000 }, false), { w: 6000, h: 4000 });
  // Full-resolution bitmap is always trusted directly (portrait or cropped)
  assert.deepEqual(paneSize({ width: 4000, height: 6000 }, { w: 6000, h: 4000 }, true), { w: 4000, h: 6000 });
  assert.deepEqual(paneSize({ width: 2400, height: 2400 }, { w: 6000, h: 4000 }, true), { w: 2400, h: 2400 });
  // Cropped preview preserves the bitmap's exact aspect ratio
  assert.deepEqual(paneSize({ width: 500, height: 500 }, { w: 6000, h: 4000 }, false), { w: 6000, h: 6000 });
  // Unknown or smaller library dimensions fall back to the bitmap
  assert.deepEqual(paneSize({ width: 400, height: 600 }, null, false), { w: 400, h: 600 });
  assert.deepEqual(paneSize({ width: 600, height: 800 }, { w: 800, h: 600 }, false), { w: 600, h: 800 });
});

test('a kept blurry photo stays in the Blurry photos stop, a kept single does not', () => {
  const x = img(10, 'x', '2026:01:01 10:00:10'), y = img(13, 'y', '2026:01:01 10:09:00'), k = img(11, 'k1', '2026:01:01 10:00:00');
  const p = plan(d('x', { status: 'keep', reason: 'blurry' }), d('y', { status: 'reject', reason: 'blurry' }), d('k1'));
  const v = compareView(x, [x, y], [x, y, k], p);
  assert.deepEqual([v.kind, v.left.imgid, v.right.imgid, v.total], ['blur', 10, 11, 2]);
  assert.deepEqual(v.rejects.map((i) => i.imgid), [10, 13]);
  assert.equal(rejectStep(v.rejects, x, 1).imgid, 13);
  assert.equal(compareView(k, [k], [k], p), null);
});
