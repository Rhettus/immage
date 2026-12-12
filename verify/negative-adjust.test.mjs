// SPDX-License-Identifier: GPL-3.0-or-later
// the Negative panel's Whites (neg_whites) is brilliance_highlights on a color
// balance rgb instance of its own, and its Dehaze (neg_dehaze) a haze removal
// instance, both after the white balance's, so Basic's Whites and Dehaze and
// their modules are left as they are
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
  assert.equal(m.after, 'hazeremoval#negative,channelmixerrgb#negative,negadoctor');
  assert.ok(!M.mapsFor('colorbalancergb').some((x) => x.controls.includes('neg_whites')));
});

test('neg_dehaze has a haze removal instance of its own, after the white balance', () => {
  const [m, ...rest] = M.mapsFor('hazeremoval#negative');
  assert.equal(rest.length, 0);
  assert.deepEqual(m.controls, ['neg_dehaze']);
  assert.equal(m.gate, 'neg_on');
  assert.equal(m.after, 'channelmixerrgb#negative,negadoctor');
  assert.deepEqual(m.write({ neg_dehaze: 20 }, {}, {}), { strength: 0.2 });
  assert.equal(Math.round(m.read({ strength: -0.3 }, {}, {}, {}).neg_dehaze), -30);
  assert.ok(m.enabled({ neg_on: 1, neg_dehaze: 20 }));
  assert.ok(!m.enabled({ neg_on: 0, neg_dehaze: 20 }));
  assert.ok(!m.enabled({ neg_on: 1, neg_dehaze: 0 }));
  // the base instance, ahead of negadoctor, stays off on a converted negative
  assert.ok(M.NEG_OFF.has('hazeremoval') && !M.NEG_OFF.has('hazeremoval#negative'));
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
  for (const id of ['highlights', 'shadows', 'contrast', 'saturation', 'vibrance', 'neg_whites', 'neg_dehaze']) {
    assert.ok(M.controlById.has(id), id);
  }
  const v = { ...M.NEG_CHOICES };
  for (const id of ['highlights', 'shadows', 'contrast', 'saturation', 'vibrance']) assert.ok(M.choiceShows(id, v), id);
  assert.ok(!M.choiceShows('contrast', { mod_contrast: 2 }));
  assert.ok(!M.choiceShows('saturation', { mod_saturation: 2 }));
});

test('Basic routes Temp, Tint, Whites and Dehaze to the negative while converted', () => {
  assert.deepEqual(M.NEG_ROUTED, { temp: 'neg_temp', tint: 'neg_tint', whites: 'neg_whites', dehaze: 'neg_dehaze' });
  for (const id of Object.keys(M.NEG_ROUTED)) assert.ok(!M.NEG_GREYED.has(id), id);
  for (const id of ['exposure', 'blacks', 'profile']) assert.ok(M.NEG_GREYED.has(id), id);
  const on = { neg_on: 1 }, off = { neg_on: 0 };
  for (const [id, neg] of Object.entries(M.NEG_ROUTED)) {
    const c = M.controlById.get(id), r = M.routedControl(c, on);
    assert.equal(r.id, neg);
    assert.equal(r.label, c.label);
    assert.equal(r.max, M.controlById.get(neg).max);
    assert.equal(M.routedControl(c, off), c);
    assert.ok(M.controlUsable(c, on, true), id);
  }
  assert.equal(M.routedControl(M.controlById.get('temp'), on).max, 150);
  assert.ok(!M.controlUsable(M.controlById.get('exposure'), on, true));
});

test('converting resets Basic Whites', () => {
  assert.deepEqual(M.NEG_CONVERT_RESETS, [['whites', 0]]);
});

test('a paste onto a converted photo uses the negative values and resets Whites on conversion', async () => {
  const { routeForNegative } = M;
  const plain = { temp: 5000, tint: 3, whites: 20, dehaze: 15, exposure: 1 };
  assert.equal(routeForNegative(plain, false), plain);
  const onto = routeForNegative(plain, true);
  assert.deepEqual(onto, { exposure: 1, neg_whites: 20, neg_dehaze: 15 });
  assert.deepEqual(routeForNegative({ ...plain, neg_whites: 7, neg_dehaze: 4 }, true), { exposure: 1, neg_whites: 7, neg_dehaze: 4 });
  const conv = routeForNegative({ neg_on: 1, neg_whites: 7, whites: 30 }, false);
  assert.equal(conv.whites, 0);
  assert.equal(conv.neg_whites, 7);
});

test('adjust mode steps a routed control as the Basic one', async () => {
  const { adjustStep } = await import('../app/src/adjustMode.ts');
  const c = M.routedControl(M.controlById.get('whites'), { neg_on: 1 });
  assert.equal(adjustStep(c, 0, 1), 5);
});
