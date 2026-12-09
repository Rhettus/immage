// SPDX-License-Identifier: GPL-3.0-or-later
// negRoll.ts: pooling a roll's frames into one negadoctor set, and the gray-world area mean.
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
const { median, frameParams, poolRoll, areaMean, rollBalance, DMIN_OUTLIER, robustBorder, BORDER_SLICES } = await import('../app/src/negRoll.ts');
const { PRESETS, FILM_COLOR } = await import('../app/src/negadoctor.ts');

const preset = PRESETS[FILM_COLOR];
const frame = (border) => ({
  border: { min: border.map((x) => x * 0.9), mean: border, max: border.map((x) => x * 1.1) },
  area: { min: border.map((x) => x * 0.1), mean: border.map((x) => x * 0.4), max: border.map((x) => x * 0.8) },
});
const base = [0.5, 0.23, 0.14];
const jitter = (k) => base.map((x, c) => x * (1 + 0.01 * (k + c)));
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);

test('median of odd and even counts', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([7]), 7);
});

test('the synthetic frames give finite, sane parameters', () => {
  const p = frameParams(preset, frame(base));
  for (const x of [...p.dmin, p.dmax, p.offset, p.black, p.exposure]) assert.ok(Number.isFinite(x));
  assert.ok(p.dmax > 0.1 && p.dmax < 6);
  assert.ok(Math.abs(Math.log2(p.exposure)) < 1);
});

test('poolRoll drops a frame whose border missed the film base', () => {
  const frames = [0, 1, 2, 3, 4].map((k) => frame(jitter(k)));
  frames[2] = frame([base[0], base[1] * 3, base[2]]);
  const r = poolRoll(preset, frames);
  assert.deepEqual(r.dropped, [2]);
  assert.deepEqual(r.kept, [0, 1, 3, 4]);
  for (let c = 0; c < 3; c++) near(r.params.dmin[c], median(r.kept.map((i) => frames[i].border.mean[c])));
  assert.equal(r.params.grade, preset.grade);
  assert.deepEqual(r.params.wbLow, preset.wbLow);
  assert.ok(Math.log(3) > DMIN_OUTLIER);
});

test('poolRoll drops frames that would be clamped or are not finite', () => {
  const frames = [0, 1, 2, 3].map((k) => frame(jitter(k)));
  frames[1] = frame([0, 0.23, 0.14]);
  frames[3] = frame([2, 0.23, 0.14]);
  const r = poolRoll(preset, frames, 2);
  assert.deepEqual(r.kept, [0, 2]);
  assert.deepEqual(r.dropped, [1, 3]);
});

test('poolRoll returns null with too few frames', () => {
  assert.equal(poolRoll(preset, [0, 1].map((k) => frame(jitter(k)))), null);
  assert.equal(poolRoll(preset, []), null);
  const bad = [0, 1, 2, 3].map(() => frame([0, 0, 0]));
  assert.equal(poolRoll(preset, bad), null);
});

const img = (w, h, f) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [r, g, b] = f(x, y);
    px.set([r, g, b, 255], 4 * (y * w + x));
  }
  return px;
};

const enc = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

test('areaMean is the scaled, encoded mean of unclipped, mid-tone pixels in the box', () => {
  const px = img(10, 10, () => [128, 128, 128]);
  for (const v of areaMean(px, 10, 10, [0, 0, 1, 1])) near(v, enc(0.5), 1e-6);
  near(enc(0.5), 0.7354, 1e-3);
  // clipped and dark pixels do not count
  const mixed = img(10, 10, (x) => (x < 3 ? [255, 255, 255] : x < 6 ? [2, 2, 2] : [128, 128, 128]));
  for (const v of areaMean(mixed, 10, 10, [0, 0, 1, 1])) near(v, enc(0.5), 1e-6);
  // only the box is read
  const half = img(10, 10, (x) => (x < 5 ? [128, 128, 128] : [200, 100, 50]));
  for (const v of areaMean(half, 10, 10, [0, 0, 0.5, 1])) near(v, enc(0.5), 1e-6);
  // channel order, and the largest channel is enc(0.5)
  const c = areaMean(half, 10, 10, [0.5, 0, 1, 1]);
  near(c[0], enc(0.5), 1e-6);
  assert.ok(c[0] > c[1] && c[1] > c[2]);
  assert.equal(areaMean(img(4, 4, () => [255, 255, 255]), 4, 4, [0, 0, 1, 1]), null);
  assert.equal(areaMean(px, 10, 10, [0.5, 0.5, 0.5, 0.9]), null);
});

test('rollBalance is the per-field median', () => {
  assert.equal(rollBalance([]), null);
  assert.deepEqual(rollBalance([{ temp: 10, tint: 1 }, { temp: 30, tint: 5 }, { temp: 20, tint: 9 }]), { temp: 20, tint: 5 });
  assert.deepEqual(rollBalance([{ temp: 10, tint: 0 }, { temp: 20, tint: 4 }]), { temp: 15, tint: 2 });
});

const stat = (v) => ({ min: v.map((x) => x / 2), mean: v, max: v.map((x) => x * 2) });
const BASE = [0.455, 0.165, 0.082], LIGHT = [1.4, 0.5, 0.25];

test('robustBorder: slices touching sprocket holes are outvoted by the median', async () => {
  assert.equal(BORDER_SLICES, 8);
  let i = 0;
  const got = await robustBorder(async () => stat(i++ === 2 || i === 6 ? LIGHT : BASE), [0.4, 0.075, 0.6, 0.095]);
  assert.deepEqual(got.mean, BASE);
  assert.deepEqual(got.min, BASE.map((x) => x / 2));
  assert.deepEqual(got.max, BASE.map((x) => x * 2));
});

test('robustBorder: slices follow the longer side', async () => {
  const seen = [];
  const rec = async (b) => { seen.push(b); return stat(BASE); };
  await robustBorder(rec, [0.4, 0.1, 0.6, 0.2], 4);
  assert.equal(seen.length, 4);
  seen.forEach((b, k) => {
    assert.ok(Math.abs(b[0] - (0.4 + 0.05 * k)) < 1e-12 && Math.abs(b[2] - (0.45 + 0.05 * k)) < 1e-12);
    assert.equal(b[1], 0.1); assert.equal(b[3], 0.2);
  });
  seen.length = 0;
  await robustBorder(rec, [0.1, 0.2, 0.2, 0.6], 4);
  assert.equal(seen.length, 4);
  seen.forEach((b, k) => {
    assert.ok(Math.abs(b[1] - (0.2 + 0.1 * k)) < 1e-12 && Math.abs(b[3] - (0.3 + 0.1 * k)) < 1e-12);
    assert.equal(b[0], 0.1); assert.equal(b[2], 0.2);
  });
});

test('robustBorder: one slice is the sample itself', async () => {
  const box = [0.1, 0.2, 0.3, 0.4], seen = [];
  const got = await robustBorder(async (b) => { seen.push(b); return stat(BASE); }, box, 1);
  assert.deepEqual(seen, [box]);
  assert.deepEqual(got, stat(BASE));
});
