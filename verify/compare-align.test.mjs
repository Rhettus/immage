// SPDX-License-Identifier: GPL-3.0-or-later
// compareAlign.ts: the two compare views' shared pan, offset and zoom math.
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
const { NO_OFFSET, clampCenter, followB, leadA, panCenters, mapAnchor, mapAnchorBetween, followOffset, updateSoloOffset, computeOffsetsFromCenters, fitScaleOf, partnerScale, scrollCenter, scrollFor, hasOffset } =
  await import('../app/src/compareAlign.ts');

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const pt = (x, y) => ({ x, y });

test('a locked pan moves both centres by the same fraction and keeps the offset', () => {
  const off = pt(0.1, -0.05);
  const r = panCenters({ a: pt(0.5, 0.5), b: pt(0.6, 0.45) }, 'a', pt(0.2, 0.1), false, off);
  near(r.a.x, 0.3); near(r.a.y, 0.4); near(r.b.x, 0.4); near(r.b.y, 0.35);
  assert.deepEqual(r.offset, off);
});

test('panning B locked moves A by the same fraction', () => {
  const off = pt(0.1, 0);
  const r = panCenters({ a: pt(0.5, 0.5), b: pt(0.6, 0.5) }, 'b', pt(-0.1, 0), false, off);
  near(r.b.x, 0.7); near(r.a.x, 0.6); near(r.b.x - r.a.x, 0.1);
});

test('a locked pan stops at the photo edge and the offset survives', () => {
  const off = pt(0.2, 0);
  const r = panCenters({ a: pt(0.9, 0.5), b: pt(1, 0.5) }, 'a', pt(-0.5, 0), false, off);
  near(r.a.x, 1); near(r.b.x, 1);
  assert.deepEqual(r.offset, off);
  // coming back, B follows from where the offset puts it
  const back = panCenters({ a: r.a, b: r.b }, 'a', pt(0.3, 0), false, r.offset);
  near(back.a.x, 0.7); near(back.b.x, 0.9);
});

test('a solo pan of A leaves B where it is and changes the offset', () => {
  const r = panCenters({ a: pt(0.5, 0.5), b: pt(0.5, 0.5) }, 'a', pt(0.1, -0.2), true, NO_OFFSET);
  near(r.a.x, 0.4); near(r.a.y, 0.7); near(r.b.x, 0.5); near(r.b.y, 0.5);
  near(r.offset.x, 0.1); near(r.offset.y, -0.2);
});

test('a solo pan of B leaves A where it is and changes the offset', () => {
  const r = panCenters({ a: pt(0.5, 0.5), b: pt(0.5, 0.5) }, 'b', pt(-0.1, 0.1), true, NO_OFFSET);
  near(r.b.x, 0.6); near(r.b.y, 0.4); near(r.a.x, 0.5);
  near(r.offset.x, 0.1); near(r.offset.y, -0.1);
  assert.ok(hasOffset(r.offset) && !hasOffset(NO_OFFSET));
});

test('after a solo pan, a locked pan keeps the new offset', () => {
  const solo = panCenters({ a: pt(0.5, 0.5), b: pt(0.5, 0.5) }, 'b', pt(-0.1, 0), true, NO_OFFSET);
  const locked = panCenters({ a: solo.a, b: solo.b }, 'a', pt(0.1, 0), false, solo.offset);
  near(locked.b.x - locked.a.x, 0.1);
});

test('followB and leadA are inverse inside the photo and clamp at its edge', () => {
  const off = pt(0.15, -0.1);
  const b = followB(pt(0.4, 0.6), off);
  near(b.x, 0.55); near(b.y, 0.5);
  const a = leadA(b, off);
  near(a.x, 0.4); near(a.y, 0.6);
  assert.deepEqual(followB(pt(0.95, 0.05), off), pt(1, 0));
});

test('a zoom anchor maps to the other pane by the offset', () => {
  const anchor = { ix: 0.4, iy: 0.5, sx: 120, sy: 80 };
  const off = pt(0.1, -0.2);
  assert.deepEqual(mapAnchor(anchor, off, 'a'), { ix: 0.5, iy: 0.3, sx: 120, sy: 80 });
  const back = mapAnchor(mapAnchor(anchor, off, 'a'), off, 'b');
  near(back.ix, 0.4); near(back.iy, 0.5);
  assert.equal(mapAnchor({ ix: 0.95, iy: 0.1, sx: 0, sy: 0 }, pt(0.2, -0.3), 'a').ix, 1);
  assert.equal(mapAnchor({ ix: 0.95, iy: 0.1, sx: 0, sy: 0 }, pt(0.2, -0.3), 'a').iy, 0);
});

test('Fit never upscales a preview and each photo fits its own pane', () => {
  // 3000x2000 photo, 1500x1000 preview, pane 1200x800 less 32: fits at 0.38, under the preview's 0.5
  near(fitScaleOf(1200, 800, 32, { w: 3000, h: 2000, bw: 1500 }), (800 - 32) / 2000);
  // a preview smaller than the pane's fit stays at its own pixels
  near(fitScaleOf(2400, 1600, 0, { w: 3000, h: 2000, bw: 1500 }), 0.5);
  // a small photo is not enlarged past 100%
  near(fitScaleOf(2400, 1600, 0, { w: 600, h: 400 }), 1);
});

test('partnerScale scales B proportionally by the Fit ratio, and keeps same-size photos equal', () => {
  // A fits at 0.25, B (a larger photo) at 0.2: ratio is 0.8
  near(partnerScale(0.25, 0.25, 0.2), 0.2);
  near(partnerScale(0.125, 0.25, 0.2), 0.1);
  near(partnerScale(0.5, 0.25, 0.2), 0.4);
  near(partnerScale(1, 0.25, 0.2), 0.8);
  near(partnerScale(2, 0.25, 0.2), 1.6);
  near(partnerScale(1, 0, 0.3), 0.3);
});

test('scroll positions and photo centres convert both ways', () => {
  near(scrollCenter(300, 400, 1000), 0.5);
  near(scrollFor(0.5, 400, 1000), 300);
  near(scrollFor(0, 400, 1000), 0);
  near(scrollFor(1, 400, 1000), 600);
  // a photo that fits is centred and cannot scroll
  near(scrollCenter(0, 400, 300), 0.5);
  near(scrollFor(0.2, 400, 300), 0);
  near(scrollCenter(scrollFor(0.3, 400, 1000), 400, 1000), 0.3);
});

test('partnerScale is continuous across A\'s Fit and strictly increases in both size orders', () => {
  for (const [fa, fb] of [[0.2, 1], [1, 0.2], [0.5, 0.5], [0.25, 0.2], [0.1, 0.15]]) {
    near(partnerScale(fa, fa, fb), fb);
    near(partnerScale(fa * 1.0005, fa, fb), fb * 1.0005);
    let prev = 0;
    for (let z = fa / 8; z <= 8; z *= 1.05) {
      const p = partnerScale(z, fa, fb);
      assert.ok(p > prev, `not increasing at z=${z} for ${fa}/${fb}`);
      prev = p;
    }
  }
});

test('equal sizes give B the shared zoom at every level', () => {
  near(partnerScale(0.5, 0.25, 0.25), 0.5);
  near(partnerScale(1, 0.25, 0.25), 1);
  near(partnerScale(2, 0.25, 0.25), 2);
});

test('different sizes keep the same visual magnification ratio', () => {
  // cjoliprsf's example: ZF1 = 0.1, ZF2 = 0.15, A at 1:2 (0.5) => B at 0.75
  near(partnerScale(0.5, 0.1, 0.15), 0.75);
  near(partnerScale(0.5, 0.2, 1), 2.5);
  near(partnerScale(1.04, 1, 0.2), 0.208);
});

test('clampCenter keeps a photo inside its pane and centres an axis that fits', () => {
  // content 2000x600 in a 1000x800 pane: x edge = 1000 / 4000 = 0.25; y fits so centred at 0.5
  assert.deepEqual(clampCenter(pt(0, 0), 2000, 600, 1000, 800), pt(0.25, 0.5));
  assert.deepEqual(clampCenter(pt(1, 1), 2000, 600, 1000, 800), pt(0.75, 0.5));
  assert.deepEqual(clampCenter(pt(0.4, 0.2), 2000, 600, 1000, 800), pt(0.4, 0.5));
});

test('panCenters with pane bounds stops both panes at their frame edges', () => {
  const bounds = { a: { cw: 2000, ch: 2000, w: 1000, h: 1000 }, b: { cw: 2000, ch: 2000, w: 1000, h: 1000 } };
  const r = panCenters({ a: pt(0.5, 0.5), b: pt(0.5, 0.5) }, 'a', pt(-0.8, 0.8), false, NO_OFFSET, bounds);
  near(r.a.x, 0.75); near(r.a.y, 0.25);
  near(r.b.x, 0.75); near(r.b.y, 0.25);
  assert.deepEqual(r.offset, NO_OFFSET);
});

test('N-pane mapAnchorBetween and followOffset map between arbitrary pane offsets', () => {
  const offs = [NO_OFFSET, pt(0.1, -0.05), pt(-0.2, 0.15)];
  const a = { ix: 0.5, iy: 0.5, sx: 100, sy: 80 };
  const mapped12 = mapAnchorBetween(a, offs[1], offs[2]);
  near(mapped12.ix, 0.2); near(mapped12.iy, 0.7);
  const f12 = followOffset(pt(0.5, 0.5), offs[1], offs[2]);
  near(f12.x, 0.2); near(f12.y, 0.7);
  assert.deepEqual(followOffset(pt(0.95, 0.1), NO_OFFSET, pt(0.2, -0.3)), pt(1, 0));
});

test('updateSoloOffset updates pane offsets cleanly for solo pans on pane 0 and other panes', () => {
  const start = [NO_OFFSET, pt(0.1, 0), pt(-0.05, 0.1)];
  // solo pan on pane 1 leaves pane 2 offset unchanged
  const after1 = updateSoloOffset(start, 1, pt(0.5, 0.5), pt(0.65, 0.4));
  assert.deepEqual(after1[0], NO_OFFSET);
  near(after1[1].x, 0.25); near(after1[1].y, -0.1);
  assert.deepEqual(after1[2], start[2]);
  // solo pan on pane 0 shifts all other offsets by -delta
  const after0 = updateSoloOffset(after1, 0, pt(0.5, 0.5), pt(0.6, 0.5));
  assert.deepEqual(after0[0], NO_OFFSET);
  near(after0[1].x, 0.15); near(after0[1].y, -0.1);
  near(after0[2].x, -0.15); near(after0[2].y, 0.1);
  // computeOffsetsFromCenters produces offsets relative to center 0
  const fromCenters = computeOffsetsFromCenters([pt(0.5, 0.5), pt(0.7, 0.4), pt(0.4, 0.6)]);
  assert.deepEqual(fromCenters[0], NO_OFFSET);
  near(fromCenters[1].x, 0.2); near(fromCenters[1].y, -0.1);
  near(fromCenters[2].x, -0.1); near(fromCenters[2].y, 0.1);
});
