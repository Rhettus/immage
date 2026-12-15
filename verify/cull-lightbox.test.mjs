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
const { compareView, nearestKept, paneSize, rejectStep, parseLightboxView } = await import('../app/src/cullLightbox.ts');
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

test('the remembered view defaults to Single', () => {
  assert.deepEqual([parseLightboxView(null), parseLightboxView('single'), parseLightboxView('x')], ['compare', 'single', 'compare']);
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
