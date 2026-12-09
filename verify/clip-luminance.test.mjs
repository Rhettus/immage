// SPDX-License-Identifier: GPL-3.0-or-later
// Brightness-only clipping warnings (0.50.0): the histogram's right-click
// choice between color-channel and luminance clipping, in the share that
// lights the triangles, the overlay pixels and the worker kernel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){}', shortCircuit: true };
    if (spec.startsWith('./')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', source: transformSync(path, readFileSync(path, 'utf8')).code, shortCircuit: true };
  },
});
globalThis.localStorage = { getItem() { return null; } };
const { clipColor, clippingPixels, computeHistogram } = await import('../app/src/histogram.ts');
const { runPixelTask } = await import('../app/src/pixelTasks.ts');

const rgba = (...px) => new Uint8ClampedArray(px.flatMap(([r, g, b]) => [r, g, b, 255]));
const both = { low: true, high: true };

// pure red clips one channel but is dark in brightness; white clips both;
// (255,255,200) clips two channels yet is not white in brightness
const PIXELS = [[255, 0, 0], [255, 255, 255], [0, 200, 0], [0, 0, 0], [255, 255, 200], [128, 128, 128], [255, 255, 254], [0, 0, 1]];

test('rgb mode flags every pixel with a clipped channel', () => {
  const out = clippingPixels(rgba(...PIXELS), both);
  const flagged = PIXELS.map((_, i) => out[4 * i + 3] === 255);
  assert.deepEqual(flagged, [true, true, true, true, true, false, true, true]);
});

test('luminance mode flags only pixels that round to black or white', () => {
  const out = clippingPixels(rgba(...PIXELS), both, 'luminance');
  const flagged = PIXELS.map((_, i) => out[4 * i + 3] === 255);
  // red and green-only are bright/dark in one channel but not in brightness
  assert.deepEqual(flagged, [false, true, false, true, false, false, true, true]);
});

test('overlay colors keep highlights red and shadows blue in both modes', () => {
  for (const mode of ['rgb', 'luminance']) {
    const out = clippingPixels(rgba([255, 255, 255], [0, 0, 0]), both, mode);
    assert.deepEqual([...out], [255, 0, 0, 255, 0, 64, 255, 255], mode);
  }
});

test('the two ends are independent in luminance mode too', () => {
  const px = rgba([255, 255, 255], [0, 0, 0]);
  assert.deepEqual([...clippingPixels(px, { low: false, high: true }, 'luminance')], [255, 0, 0, 255, 0, 0, 0, 0]);
  assert.deepEqual([...clippingPixels(px, { low: true, high: false }, 'luminance')], [0, 0, 0, 0, 0, 64, 255, 255]);
  assert.ok(clippingPixels(px, undefined, 'luminance').every((v) => v === 0));
});

test('histogram reports both shares and the triangles follow the mode', () => {
  // an image that is all pure red: every pixel clips the red channel only
  const w = 16, h = 16;
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { px[4 * i] = 255; px[4 * i + 3] = 255; }
  const hist = computeHistogram(px, w, h);
  assert.equal(hist.highlightsClipped, 1);
  assert.equal(hist.luminanceHighlightsClipped, 0);
  assert.equal(clipColor(hist, 'high', 'rgb'), 'rgb(242, 60, 60)');
  assert.equal(clipColor(hist, 'high', 'luminance'), null);
  // the same image's other channels sit at zero: shadows clip in rgb mode
  assert.equal(hist.shadowsClipped, 1);
  assert.equal(hist.luminanceShadowsClipped, 0);
});

test('a white image lights the white triangle in luminance mode', () => {
  const px = new Uint8ClampedArray(16 * 16 * 4).fill(255);
  const hist = computeHistogram(px, 16, 16);
  assert.equal(clipColor(hist, 'high', 'luminance'), 'rgb(242, 242, 242)');
  assert.equal(clipColor(hist, 'low', 'luminance'), null);
  assert.equal(clipColor(null, 'high', 'luminance'), null);
});

test('the pixel worker kernel passes the mode through', () => {
  const pixels = rgba([255, 0, 0], [255, 255, 255]);
  const task = { kind: 'clipping', pixels, width: 2, height: 1, show: both };
  assert.deepEqual([...runPixelTask(task)], [255, 0, 0, 255, 255, 0, 0, 255]);
  assert.deepEqual([...runPixelTask({ ...task, clipMode: 'luminance' })], [0, 0, 0, 0, 255, 0, 0, 255]);
});
