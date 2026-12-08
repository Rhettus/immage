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
const { compareView, nearestKept, rejectStep, parseLightboxView } = await import('../app/src/cullLightbox.ts');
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

test('a set without rejects has no right-hand photo', () => {
  const only = plan(d('a', { group: 1, best: true }), d('e', { group: 1 }));
  const v = compareView(a, [a, e], [a, e], only);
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
