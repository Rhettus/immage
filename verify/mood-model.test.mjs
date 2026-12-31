// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests of Color Grading's Mood (moodModel.ts, its "#mood" maps
// in manifest.ts, the paste's remapping in moodMeasure.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@tauri-apps/')) return { url: 'data:text/javascript,export const invoke=async()=>({});export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(path, 'utf8'));
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});
const D = await import('../app/src/moodModel.ts');
const M = await import('../app/src/manifest.ts');
const P = await import('../app/src/moodMeasure.ts');

const neutral = () => Object.fromEntries(D.MOOD_IDS.map((id) => [id, D.moodNeutral(id)]));
const photo = { mood_l22: 0.2, mood_l50: 0.45, mood_c985: 0.12, mood_hue0: 40, mood_hue1: 230, mood_hue2: 140, mood_hue3: -1, mood_hue4: 330 };
const moodMaps = M.modules.filter((m) => m.op.endsWith('#mood') || m.op.includes('#mood'));

test('Mood at its center turns every one of its modules off', () => {
  const v = { ...neutral(), ...photo };
  assert.ok(moodMaps.length >= 4, 'the #mood maps are in the manifest');
  for (const m of moodMaps) assert.equal(m.enabled?.(v) ?? true, false, `${m.op} is off at the center`);
  assert.equal(D.moodOn(v), false);
});

test('the record in rgbcurve#mood gives every value back', () => {
  const v = { ...neutral(), ...photo, mood_x: -37, mood_y: 22, mood_str1: 40, mood_tint1: -12, mood_black: 30,
              mood_white_warm: -50, mood_keep0: 212.4, mood_light: 60, mood_own: 0, mood_subject: 1 };
  const p = D.rgbcurveParams(v);
  assert.ok(D.hasRecord(p));
  const back = D.readRecord(p);
  for (const id of D.MOOD_IDS) assert.ok(Math.abs((back[id] ?? 0) - v[id]) < 0.06, `${id}: ${back[id]} for ${v[id]}`);
});

test('a curve named mood without the record is not read as Mood', () => {
  const v = { ...neutral(), ...photo, mood_y: 40 };
  const p = { ...D.rgbcurveParams(v), 'curve_nodes[1][0].y': 0.3 };
  assert.equal(D.hasRecord(p), false);
});

test('Deep keeps more than half the night photo out of black', () => {
  const m = { l22: 0.09, l50: 0.2, c985: 0.1 };
  const black = D.CURVE_L.filter((L) => L > 0.02 && D.deepCurve(L, 1, m) <= 0.005).length;
  assert.ok(black <= 2, `${black} curve nodes clipped`);
  for (let i = 1; i < D.CURVE_L.length; i++)
    assert.ok(D.toneCurve(D.CURVE_L[i], { mood_y: 100 }, m) >= D.toneCurve(D.CURVE_L[i - 1], { mood_y: 100 }, m) - 1e-6, 'monotone');
});

test('Rich spares skin; Muted keeps the kept colors', () => {
  const rich = D.nodeStrengths({ ...photo, mood_x: -100 }, true).sat;
  assert.ok(rich[1] < rich[5], `orange ${rich[1]} below blue ${rich[5]}`);
  const x = 1, c985 = 0.12;
  const blue = D.padStrength(235, x, [], c985), kept = D.padStrength(235, x, [235], c985);
  assert.ok(kept > 0.9, `a kept hue stays: ${kept}`);
  assert.ok(blue >= 1 - D.MUTE_MAX - 1e-9, 'never fully gray');
});

test('the subject changes nothing without its mask value', () => {
  const v = { ...neutral(), ...photo, mood_light: 80 };
  assert.equal(D.subjectEv(v), 0);
  assert.equal(D.surroundEv(v), 0);
  const on = { ...v, mood_subject: 1 };
  assert.ok(D.subjectEv(on) > 0 && D.surroundEv(on) < 0);
});

test('a paste matches each ball by hue on the photo it lands on', () => {
  const copied = { ...neutral(), ...photo, mood_str0: 50, mood_tint0: 8, mood_str1: -40, mood_str4: 70 };
  const target = { imgid: 2, meas: { l22: 0.3, l50: 0.5, c985: 0.08 },
    balls: [{ hue: 225, chroma: 0.1, lightness: 0.5, share: 0.3 }, { hue: 48, chroma: 0.1, lightness: 0.6, share: 0.2 },
            { hue: 100, chroma: 0.1, lightness: 0.6, share: 0.1 }],
    frame: { w: 1, h: 1, px: new Uint8ClampedArray(4) } };
  const got = Object.fromEntries(P.pasteMoodValues(copied, target));
  assert.equal(got.mood_l22, 0.3);
  assert.equal(got.mood_hue0, 225);
  assert.equal(got.mood_str0, -40, 'the blue ball takes the copied blue');
  assert.equal(got.mood_str1, 50, 'the orange ball takes the copied orange');
  assert.equal(got.mood_tint1, 8);
  assert.equal(got.mood_str2, 0, 'no copied ball near');
  assert.equal(got.mood_hue3, -1);
});

test('measuring finds the largest colors by area, a large pale one before a small vivid one', () => {
  const w = 100, h = 100, px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w);
    // blue 50%, brown 30%, a pale green 15%, a vivid magenta 3%, a vivid orange 1% (under 2%), gray 1%
    const rgb = y < 50 ? [60, 110, 190] : y < 80 ? [150, 120, 60] : y < 95 ? [150, 175, 145]
      : y < 98 ? [230, 20, 160] : y < 99 ? [255, 120, 0] : [128, 128, 128];
    px.set([...rgb, 255], i * 4);
    void x;
  }
  const { meas, balls } = D.measure(px);
  const hues = balls.map((b) => b.hue.toFixed(0)).join(',');
  assert.ok(meas.l50 > 0.3 && meas.l50 < 0.8);
  assert.equal(balls.length, 4, hues);
  for (const want of [250, 80, 145, 350]) assert.ok(balls.some((b) => D.hueDist(b.hue, want) < 30), `${want}: ${hues}`);
  assert.ok(!balls.some((b) => D.hueDist(b.hue, 55) < 12), 'the 1% orange is left out: ' + hues);
  const green = balls.find((b) => D.hueDist(b.hue, 145) < 30), magenta = balls.find((b) => D.hueDist(b.hue, 350) < 30);
  assert.ok(green.share > magenta.share, 'the pale green outranks the small vivid magenta');
  assert.deepEqual([...balls].sort((a, b) => a.hue - b.hue), balls, 'shown in hue order');
});

test('measuring keeps the five largest colors when a photo has more', () => {
  const cols = [[200, 40, 40], [200, 160, 40], [60, 170, 60], [40, 160, 200], [70, 70, 210], [190, 60, 190], [240, 150, 170]];
  const rows = [30, 22, 16, 12, 9, 6, 5];               // percent of the photo
  const w = 100, px = new Uint8ClampedArray(w * 100 * 4);
  let y0 = 0;
  rows.forEach((r, c) => { for (let y = y0; y < y0 + r; y++) for (let x = 0; x < w; x++) px.set([...cols[c], 255], (y * w + x) * 4); y0 += r; });
  const { balls } = D.measure(px);
  assert.equal(balls.length, 5);
  const shares = balls.map((b) => b.share).sort((a, b) => b - a);
  assert.ok(shares[4] > 0.07, 'the two smallest colors are the ones left out: ' + shares.map((s) => s.toFixed(2)));
});

// the panel looks each ball up with balls.find(b => b.hue === ...): a list
// with an empty slot made that throw and the whole window went blank. a photo
// of few colors gives a short list without gaps, and its saved slots after
// the last ball say "no ball"
test('Mood copes with photos that have fewer colors than balls', () => {
  const photo = (main, accent) => {
    const w = 100, h = 100, px = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const x = i % w, y = Math.floor(i / w);
      const rgb = accent && x < 3 && y < 50 ? [230, 20, 160] : main[Math.min(main.length - 1, Math.floor(y * main.length / h))];
      px.set([...rgb, 255], i * 4);
    }
    return D.measure(px);
  };
  const cases = {
    'one color and a vivid patch': photo([[60, 110, 190]], true),
    'two colors and a vivid patch': photo([[60, 110, 190], [150, 120, 60]], true),
    'two colors': photo([[60, 110, 190], [150, 120, 60]], false),
    'gray with a vivid patch': photo([[128, 128, 128]], true),
    'gray': photo([[128, 128, 128]], false),
  };
  for (const [name, { meas, balls }] of Object.entries(cases)) {
    assert.ok(balls.length <= D.BALLS, name);
    for (let k = 0; k < balls.length; k++) assert.ok(balls[k] && Number.isFinite(balls[k].hue), `${name}: ball ${k}`);
    for (const b of balls) assert.equal(balls.find((q) => q.hue === b.hue), b, name);
    assert.doesNotThrow(() => D.suggestHarmony(balls), name);
    const values = Object.fromEntries(P.measuredValues({ imgid: 1, meas, balls, frame: { w: 1, h: 1, px: new Uint8ClampedArray(4) } }));
    for (let k = 0; k < D.BALLS; k++) {
      const hue = values[D.hueId(k)];
      assert.ok(Number.isFinite(hue), `${name}: slot ${k}`);
      if (k >= balls.length) assert.equal(hue, -1, `${name}: slot ${k} after the last ball`);
    }
  }
  assert.ok(cases['one color and a vivid patch'].balls.length < D.BALLS, 'a short list');
  assert.equal(cases.gray.balls.length, 0, 'a gray photo has no balls');
});

test('the Mood copy group leaves out the photo\'s measurements and subject', async () => {
  const C = await import('../app/src/CopySettings.tsx');
  const g = C.COPY_GROUPS.find((x) => x.id === C.MOOD_GROUP);
  assert.ok(g);
  for (const id of ['mood_l22', 'mood_l50', 'mood_c985', 'mood_subject']) assert.ok(!g.ids.includes(id), id);
  for (const id of ['mood_x', 'mood_y', 'mood_hue0', 'mood_str0', 'mood_light']) assert.ok(g.ids.includes(id), id);
  const cg = C.COPY_GROUPS.find((x) => x.id === 'colorgrading');
  assert.ok(cg.ids.every((id) => !id.startsWith('mood_')));
});

test('Mood\'s subject mask is never copied', async () => {
  const C = await import('../app/src/CopySettings.tsx');
  const masks = [{ name: D.MOOD_MASK, shapes: [], values: {}, invert: false }, { name: 'sky', shapes: [], values: {}, invert: false }];
  const clip = C.makeClip(new Set(['masks']), {}, { name: null, path: null, amount: 100 }, masks);
  assert.deepEqual(clip.masks.map((m) => m.name), ['sky']);
});

test('Color harmony: partners placed by the rule, kept in the record, the tint off the subject', () => {
  const base = { ...neutral(), ...photo };
  // complementary: one partner opposite, turned by the shift
  let g = D.harmonyOf({ ...base, mood_harm_rule: D.RULE_COMPLEMENTARY, mood_harm_hue: 55, mood_harm_amt: 60, mood_harm_shift: 10 });
  assert.deepEqual(g.partners.map(Math.round), [245]);
  // split: two either side of the opposite, opened by the spread
  g = D.harmonyOf({ ...base, mood_harm_rule: D.RULE_SPLIT, mood_harm_hue: 55, mood_harm_amt: 60, mood_harm_spread: 10 });
  assert.deepEqual(g.partners.map(Math.round), [195, 275]);
  // analogous: neighbors of the primary
  g = D.harmonyOf({ ...base, mood_harm_rule: D.RULE_ANALOGOUS, mood_harm_hue: 30, mood_harm_amt: 60 });
  assert.deepEqual(g.partners.map(Math.round), [0, 60]);
  // nothing without a rule, a primary or an amount
  assert.equal(D.harmonyOf({ ...base, mood_harm_rule: 1, mood_harm_amt: 50 }), null);
  assert.equal(D.harmonyOf({ ...base, mood_harm_rule: 1, mood_harm_hue: 50 }), null);
  // the record keeps every harmony value
  const v = { ...base, mood_harm_rule: 2, mood_harm_hue: 212.4, mood_harm_spread: -12, mood_harm_shift: 33,
              mood_harm_bal: -40, mood_harm_amt: 75 };
  const back = D.readRecord(D.rgbcurveParams(v));
  for (const id of ['mood_harm_rule', 'mood_harm_hue', 'mood_harm_spread', 'mood_harm_shift', 'mood_harm_bal', 'mood_harm_amt'])
    assert.ok(Math.abs(back[id] - v[id]) < 0.06, `${id}: ${back[id]} for ${v[id]}`);
  // Balance toward the partner turns the primary's family down and the partner's up
  const comp = { ...base, mood_harm_rule: 1, mood_harm_hue: 60, mood_harm_amt: 100 };
  const h = D.harmonyOf({ ...comp, mood_harm_bal: -100 });
  assert.ok(D.harmonySat(60, h) < 0.7 && D.harmonySat(240, h) > 1.3, 'orange down, blue up');
  // colors in neither family are muted, and lean toward the nearest harmony color
  assert.ok(D.harmonySat(150, D.harmonyOf(comp)) < 0.6);
  assert.ok(D.harmonyPull(150, D.harmonyOf(comp)) !== 0);
  // the tint: its own instance, on the subject's surround only while there is a subject
  const map = M.modules.find((m) => m.op === 'colorbalancergb#moodharm');
  assert.ok(map, 'the harmony tint instance is in the manifest');
  assert.equal(map.enabled(comp), true);
  assert.equal(map.mask(comp), null);
  assert.deepEqual(map.mask({ ...comp, mood_subject: 1 }), { name: D.MOOD_MASK, invert: true });
  const p = D.harmonyParams(comp);
  assert.ok(p.shadows_C > 0 && p.highlights_C > 0);
  // a suggested rule: an opposite pair makes it complementary, one family analogous
  assert.equal(D.suggestHarmony([{ hue: 60, share: 0.5 }, { hue: 250, share: 0.3 }]).rule, D.RULE_COMPLEMENTARY);
  assert.equal(D.suggestHarmony([{ hue: 30, share: 0.5 }, { hue: 70, share: 0.3 }]).rule, D.RULE_ANALOGOUS);
  assert.equal(D.suggestHarmony([{ hue: 200, share: 0.5 }, { hue: 55, share: 0.2 }]).primary, 55, 'skin is the primary');
});

test('a record written before a value existed reads that value as neutral', () => {
  const v = { ...neutral(), ...photo, mood_x: -40, mood_harm_bal: 30, mood_harm_amt: 60 };
  const p = D.rgbcurveParams(v);
  // an older record: no count in its last slot, and 0 in every slot after its 29 values
  const old = { ...p, 'curve_nodes[2][19].y': 0 };
  for (let i = 30; i < 39; i++) old[`curve_nodes[${1 + Math.floor(i / 20)}][${i % 20}].y`] = 0;
  const back = D.readRecord(old);
  assert.ok(Math.abs(back.mood_x - -40) < 0.06, 'the older values are read');
  for (const id of ['mood_harm_rule', 'mood_harm_hue', 'mood_harm_spread', 'mood_harm_shift', 'mood_harm_bal', 'mood_harm_amt'])
    assert.equal(back[id], D.moodNeutral(id), `${id} is neutral`);
  assert.ok(Math.abs(D.readRecord(p).mood_harm_bal - 30) < 0.06, 'a current record keeps them');
});
