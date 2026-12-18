// SPDX-License-Identifier: GPL-3.0-or-later
// the Negative panel's white balance math: Auto and the picker work on
// absolute Temp/Tint (neutralize) while the second color calibration after
// negadoctor is D50-relative (localIlluminant), so the two are converted
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', source: transformSync(path, readFileSync(path, 'utf8')).code, shortCircuit: true };
  },
});
const W = await import('../app/src/wb.ts');

test('the local pair survives the trip through the illuminant', () => {
  for (const [temp, tint] of [[0, 0], [40, -20], [-60, 35], [100, 100], [-100, -100], [150, 150], [-150, -150], [150, -150], [-150, 150]]) {
    const [x, y] = W.localIlluminant(temp, tint);
    const back = W.readLocalIlluminant(x, y);
    assert.ok(Math.abs(back.temp - temp) < 0.5 && Math.abs(back.tint - tint) < 0.5, `${temp}/${tint} -> ${back.temp}/${back.tint}`);
  }
});

test('a neutral render leaves the setting where it is', () => {
  for (const [temp, tint] of [[0, 0], [30, -10], [-50, 20]]) {
    const next = W.neutralizeNegative({ temp, tint }, [0.5, 0.5, 0.5]);
    assert.ok(Math.abs(next.temp - temp) <= 1 && Math.abs(next.tint - tint) <= 1, `${temp}/${tint} -> ${next.temp}/${next.tint}`);
  }
});

test('a cast moves the setting the way it moves the absolute Temp', () => {
  const rgb = [0.62, 0.5, 0.4];
  const next = W.neutralizeNegative({ temp: 0, tint: 0 }, rgb);
  const [x, y] = W.localIlluminant(0, 0);
  const abs = W.neutralize(W.readWB({ illuminant: W.ILLUMINANT_CUSTOM, x, y }), rgb);
  const start = W.readWB({ illuminant: W.ILLUMINANT_CUSTOM, x, y });
  assert.notEqual(next.temp, 0);
  assert.equal(Math.sign(next.temp), Math.sign(abs.temp - start.temp));
});

test('the result is whole and held to the sliders, and a dark color gives none', () => {
  const next = W.neutralizeNegative({ temp: 0, tint: 0 }, [1, 0.25, 0.02]);
  for (const v of [next.temp, next.tint]) {
    assert.ok(Number.isInteger(v) && Math.abs(v) <= W.NEGATIVE_WB_RANGE, String(v));
  }
  assert.equal(W.neutralizeNegative({ temp: 0, tint: 0 }, [0.01, 0.01, 0.01]), null);
});

test('Auto on a negative can reach the widened range', () => {
  assert.equal(W.NEGATIVE_WB_RANGE, 150);
  // a strong green cast needs more magenta than Basic's tint cap allows
  const next = W.neutralizeNegative({ temp: 0, tint: 0 }, [0.4, 0.55, 0.4]);
  assert.ok(next.tint > 100 && next.tint <= 150, String(next.tint));
});

test('whitePatch can be limited to a sub-rectangle', () => {
  const w = 20, h = 10, px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    // left half: bright neutral (a sprocket hole); right half: a warm patch
    px.set(x < 10 ? [200, 200, 200, 255] : [200, 150, 100, 255], 4 * i);
  }
  const all = W.whitePatch(px, w, h);
  const right = W.whitePatch(px, w, h, [0.5, 0, 1, 1]);
  const left = W.whitePatch(px, w, h, [0, 0, 0.5, 1]);
  assert.ok(Math.abs(left[0] - left[2]) < 1e-6);
  assert.ok(right[0] > right[2] + 0.1);
  assert.ok(all[0] > all[2]);
  assert.equal(W.whitePatch(px, w, h, [0.5, 0.5, 0.5, 0.5]), null);
  assert.equal(W.NEGATIVE_WB_REFINEMENTS, 8);
  assert.equal(W.WB_REFINEMENTS, 4);
});

test('the absolute tint limit defaults to Basic\'s +-150', () => {
  const wb = { temp: 6500, tint: 0 };
  const rgb = [0.3, 0.6, 0.3];
  assert.ok(Math.abs(W.neutralize(wb, rgb).tint) <= 150);
});

test('the live picker preview uses the same Basic and Negative math as a pick', () => {
  const basic = { temp: 6500, tint: 0 };
  const negative = { temp: 0, tint: 0 };
  const rgb = [0.62, 0.5, 0.4];
  assert.deepEqual(W.previewWB(basic, rgb), W.neutralize(basic, rgb));
  assert.deepEqual(W.previewWB(negative, rgb, true), W.neutralizeNegative(negative, rgb));
  const local = W.neutralizeNegative(negative, rgb);
  const [x, y] = W.localIlluminant(local.temp, local.tint);
  assert.equal(W.previewTemperature(negative, rgb, true), W.readWB({ illuminant: W.ILLUMINANT_CUSTOM, x, y }).temp);
  assert.equal(W.previewTemperature(basic, rgb), W.neutralize(basic, rgb).temp);
  assert.equal(W.previewWB(basic, null), null);
  assert.equal(W.previewWB(basic, [0.01, 0.01, 0.01]), null);
});
