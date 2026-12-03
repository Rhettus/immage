// SPDX-License-Identifier: GPL-3.0-or-later
// the Negative panel's Whites (neg_whites) is brilliance_highlights on a color
// balance rgb instance of its own, after the white balance's, so Basic's
// Whites and its module are left as they are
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
const M = await import('../app/src/manifest.ts');
const LOCAL = 0.004;
const own = M.mapsFor('colorbalancergb#negative');
const basic = M.mapsFor('colorbalancergb').filter((m) => m.controls.includes('whites'));

test('neg_whites has a color balance rgb instance of its own, after the white balance', () => {
  assert.equal(own.length, 1);
  const m = own[0];
  assert.deepEqual(m.controls, ['neg_whites']);
  assert.equal(m.gate, 'neg_on');
  assert.deepEqual(m.fields, ['brilliance_highlights']);
  assert.equal(m.after, 'channelmixerrgb#negative,negadoctor');
  assert.ok(!M.mapsFor('colorbalancergb').some((x) => x.controls.includes('neg_whites')));
});

test('neg_whites writes only its own instance, at the mask scale', () => {
  const m = own[0];
  assert.deepEqual(Object.keys(m.write({ neg_whites: 50 }, {}, {})), ['brilliance_highlights']);
  assert.ok(Math.abs(m.write({ neg_whites: 50 }, {}, {}).brilliance_highlights - 50 * LOCAL) < 1e-9);
  assert.ok(m.enabled({ neg_on: 1, neg_whites: 50 }));
  assert.ok(!m.enabled({ neg_on: 0, neg_whites: 50 }));
  assert.ok(!m.enabled({ neg_on: 1, neg_whites: 0 }));
});

test('neg_whites is read back whether or not the conversion is on', () => {
  const p = { brilliance_highlights: 0.2 };
  for (const neg_on of [0, 1]) assert.ok(Math.abs(own[0].read(p, {}, {}, { neg_on }).neg_whites - 0.2 / LOCAL) < 1e-9);
});

test("Basic's Whites ignores the conversion", () => {
  assert.equal(basic.length, 1);
  for (const neg_on of [0, 1]) {
    const v = { whites: 60, whites_brilliance: 100, tm_mode: M.TM_NONE, neg_on };
    assert.ok(basic[0].enabled(v));
    assert.ok(Math.abs(basic[0].write(v, {}, {}).brilliance_highlights - 60 * LOCAL) < 1e-9);
  }
});

test('the Adjust step shows only controls whose module the conversion keeps', () => {
  for (const id of ['highlights', 'shadows', 'contrast', 'saturation', 'vibrance', 'neg_whites']) {
    assert.ok(M.controlById.has(id), id);
  }
  const v = { ...M.NEG_CHOICES };
  for (const id of ['highlights', 'shadows', 'contrast', 'saturation', 'vibrance']) assert.ok(M.choiceShows(id, v), id);
  assert.ok(!M.choiceShows('contrast', { mod_contrast: 2 }));
  assert.ok(!M.choiceShows('saturation', { mod_saturation: 2 }));
});
