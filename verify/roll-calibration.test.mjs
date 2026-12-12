// SPDX-License-Identifier: GPL-3.0-or-later
// Roll calibration for tethered film scanning: capturing, validating, and
// reapplying all Negative panel settings (profiles, negadoctor, Adjust), plus
// backwards compatibility with legacy film-base-only saved calibrations.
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

const RC = await import('../app/src/rollCalibration.ts');
const NEG = await import('../app/src/negadoctor.ts');

const sampleValues = {
  neg_on: 1,
  neg_film: NEG.FILM_COLOR,
  neg_input_profile: 4,
  neg_working_profile: 7,
  neg_dmin_r: 0.92,
  neg_dmin_g: 0.44,
  neg_dmin_b: 0.23,
  neg_dmax: 1.85,
  neg_offset: -0.08,
  neg_wbl_r: 1.04,
  neg_wbl_g: 0.96,
  neg_wbl_b: 0.88,
  neg_wbh_r: 1.12,
  neg_wbh_g: 1.0,
  neg_wbh_b: 0.91,
  neg_black: 0.06,
  neg_grade: 4.35,
  neg_gloss: 0.68,
  neg_exposure: 0.25,
  neg_temp: 18,
  neg_tint: -12,
  highlights: -25,
  shadows: 30,
  neg_whites: 14,
  contrast: 12,
  neg_dehaze: 8,
  saturation: -5,
  vibrance: 16,
};

test('buildRollCalibration captures all Negative conversion and Adjust settings', () => {
  const cal = RC.buildRollCalibration(sampleValues, '/scans/Roll-0001.ORF');
  assert.ok(cal, 'converted photo produces a valid calibration');
  assert.equal(cal.film, NEG.FILM_COLOR);
  assert.deepEqual(cal.dmin, [0.92, 0.44, 0.23]);
  assert.equal(cal.input, 4);
  assert.equal(cal.working, 7);
  assert.equal(cal.reference, '/scans/Roll-0001.ORF');
  assert.ok(cal.params, 'includes full negadoctor params');
  assert.equal(cal.params.dmax, 1.85);
  assert.equal(cal.params.offset, -0.08);
  assert.deepEqual(cal.params.wbLow, [1.04, 0.96, 0.88]);
  assert.deepEqual(cal.params.wbHigh, [1.12, 1.0, 0.91]);
  assert.equal(cal.params.black, 0.06);
  assert.equal(cal.params.grade, 4.35);
  assert.equal(cal.params.gloss, 0.68);
  assert.ok(Math.abs(Math.log2(cal.params.exposure) - 0.25) < 1e-12);

  const plan = RC.calibrationApplyPlan(cal);
  assert.equal(plan.hasFullParams, true);
  const applied = Object.fromEntries([...plan.negEntries, ...plan.adjustEntries]);
  for (const [id, expected] of Object.entries(sampleValues)) {
    if (id === 'neg_on' || id === 'neg_input_profile' || id === 'neg_working_profile') continue;
    assert.ok(Math.abs(applied[id] - expected) < 1e-9, `${id}: expected ${expected}, got ${applied[id]}`);
  }
});

test('buildRollCalibration returns null when negative conversion is off', () => {
  assert.equal(RC.buildRollCalibration({ ...sampleValues, neg_on: 0 }, '/scans/Roll-0001.ORF'), null);
});

test('full calibration resets omitted Adjust controls to 0', () => {
  const cal = RC.buildRollCalibration({ ...sampleValues, neg_temp: 0, contrast: 0 }, '/scans/Roll-0001.ORF');
  assert.ok(cal);
  delete cal.adjust.neg_temp;
  const plan = RC.calibrationApplyPlan(cal);
  const applied = Object.fromEntries(plan.adjustEntries);
  assert.equal(applied.neg_temp, 0);
  assert.equal(applied.contrast, 0);
  assert.equal(applied.shadows, 30);
});

test('legacy film-base-only calibration remains valid and falls back to area sampling', () => {
  const legacy = {
    film: NEG.FILM_BW,
    dmin: [0.85, 0.85, 0.85],
    input: 0,
    working: 0,
    reference: '/scans/Old-0001.ORF',
  };
  assert.equal(RC.validCalibration(legacy), true);
  const plan = RC.calibrationApplyPlan(legacy);
  assert.equal(plan.hasFullParams, false);
  assert.deepEqual(plan.adjustEntries, []);
  const applied = Object.fromEntries(plan.negEntries);
  assert.equal(applied.neg_film, NEG.FILM_BW);
  assert.equal(applied.neg_dmin_r, 0.85);
  assert.equal(applied.neg_dmax, NEG.PRESETS[NEG.FILM_BW].dmax);
});

test('validCalibration rejects corrupted params or adjust values', () => {
  const cal = RC.buildRollCalibration(sampleValues, '/scans/Roll-0001.ORF');
  assert.ok(cal);
  assert.equal(RC.validCalibration({ ...cal, params: { ...cal.params, exposure: 0 } }), false);
  assert.equal(RC.validCalibration({ ...cal, params: { ...cal.params, wbLow: [1, 1] } }), false);
  assert.equal(RC.validCalibration({ ...cal, adjust: { ...cal.adjust, neg_temp: Number.NaN } }), false);
});

const sampleFrame = {
  border: [0.02, 0.02, 0.12, 0.08],
  area: [0.15, 0.1, 0.85, 0.9],
  crop: { l: 0.1, t: 0.08, r: 0.9, b: 0.92 },
};

test('buildRollCalibration stores valid frame boxes and crop and skips invalid ones', () => {
  const cal = RC.buildRollCalibration(sampleValues, '/scans/Roll-0001.ORF', sampleFrame);
  assert.ok(cal);
  assert.deepEqual(cal.border, sampleFrame.border);
  assert.deepEqual(cal.area, sampleFrame.area);
  assert.deepEqual(cal.crop, sampleFrame.crop);
  assert.notEqual(cal.border, sampleFrame.border);
  assert.notEqual(cal.area, sampleFrame.area);
  assert.notEqual(cal.crop, sampleFrame.crop);

  const partial = RC.buildRollCalibration(sampleValues, '/scans/Roll-0001.ORF', {
    border: [0.5, 0.2, 0.3, 0.8],
    area: sampleFrame.area,
    crop: { l: 0, t: 0, r: 1, b: 1 },
  });
  assert.ok(partial);
  assert.equal(partial.border, undefined);
  assert.deepEqual(partial.area, sampleFrame.area);
  assert.deepEqual(partial.crop, { l: 0, t: 0, r: 1, b: 1 });
});

test('loadCalibration drops a bad box or crop while keeping the conversion', () => {
  const cal = RC.buildRollCalibration(sampleValues, '/scans/Roll-0001.ORF', sampleFrame);
  assert.ok(cal);
  const loaded = RC.loadCalibration({
    ...cal,
    border: [0.1, 0.2, 1.5, 0.8],
    area: [0.2, 0.2, 0.2, 0.8],
    crop: { l: 0.2, t: 0.8, r: 0.8, b: 0.5 },
  });
  assert.ok(loaded, 'conversion itself survives bad optional boxes');
  assert.equal(loaded.reference, cal.reference);
  assert.deepEqual(loaded.params, cal.params);
  assert.equal(loaded.border, undefined);
  assert.equal(loaded.area, undefined);
  assert.equal(loaded.crop, undefined);

  const partial = RC.loadCalibration({ ...cal, area: 'bad' });
  assert.ok(partial);
  assert.deepEqual(partial.border, sampleFrame.border);
  assert.equal(partial.area, undefined);
  assert.deepEqual(partial.crop, sampleFrame.crop);

  assert.equal(RC.loadCalibration(null), undefined);
  assert.equal(RC.loadCalibration({ ...cal, film: 99 }), undefined);
});

test('isReference requires full params, border, area, and a non-full crop', () => {
  const ref = RC.buildRollCalibration(sampleValues, '/scans/Roll-0001.ORF', sampleFrame);
  assert.ok(ref);
  assert.equal(RC.isReference(ref), true);
  assert.equal(RC.isReference({ ...ref, border: undefined }), false);
  assert.equal(RC.isReference({ ...ref, area: undefined }), false);
  assert.equal(RC.isReference({ ...ref, crop: undefined }), false);
  assert.equal(RC.isReference({ ...ref, crop: { l: 0, t: 0, r: 1, b: 1 } }), false);
  assert.equal(RC.isReference({ ...ref, params: undefined }), false);

  const legacy = {
    film: NEG.FILM_BW,
    dmin: [0.85, 0.85, 0.85],
    input: 0,
    working: 0,
    reference: '/scans/Old-0001.ORF',
  };
  assert.equal(RC.isReference(legacy), false);
});

test('referenceMissing lists missing border, area, and crop', () => {
  assert.deepEqual(RC.referenceMissing(sampleValues, sampleFrame), []);
  assert.deepEqual(
    RC.referenceMissing({ ...sampleValues, neg_on: 0 }, sampleFrame),
    ['border'],
  );
  assert.deepEqual(
    RC.referenceMissing(sampleValues, { border: null, area: null, crop: null }),
    ['border', 'area', 'crop'],
  );
  assert.deepEqual(
    RC.referenceMissing(sampleValues, { ...sampleFrame, crop: { l: 0, t: 0, r: 1, b: 1 } }),
    ['crop'],
  );
});
