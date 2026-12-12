// SPDX-License-Identifier: GPL-3.0-or-later
// the profiles the Negative panel lists (app/src/negProfiles.ts): by darktable
// profile type from the engine's ids, not by name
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
const P = await import('../app/src/negProfiles.ts');

// built-in ids are the type + 1 (engine/session.c _profile_id); files 256 + hash
const id = (type) => type + 1;
const TYPES = { xyz: 5, lab: 6, infrared: 7, std: 11, enh: 12, brg: 15, srgb: 1, adobe: 2, rec709lin: 3, rec2020lin: 4,
  rec709: 20, prophoto: 21, pq2020: 22, hlg2020: 23, pqp3: 24, hlgp3: 25, p3: 26, embIcc: 9, embMatrix: 10 };
const FILE = 256 + 12345;
const all = [['Default for Photo', 0], ...Object.entries(TYPES).map(([n, t]) => [n, id(t)]), ['file', FILE]];
const names = (list) => list.map(([n]) => n);

test('ids map back to profile types', () => {
  assert.equal(P.profileType(0), null);
  assert.equal(P.profileType(id(4)), 4);
  assert.equal(P.profileType(FILE), 0);
});

test('input menu hides test and HDR spaces, and camera matrices off raw', () => {
  const raw = names(P.negativeProfiles('input', all, true));
  for (const n of ['xyz', 'lab', 'infrared', 'brg', 'pq2020', 'hlg2020', 'pqp3', 'hlgp3']) assert.ok(!raw.includes(n), n);
  for (const n of ['Default for Photo', 'std', 'enh', 'srgb', 'adobe', 'rec709', 'rec709lin', 'rec2020lin', 'p3', 'prophoto',
                   'embIcc', 'embMatrix', 'file']) assert.ok(raw.includes(n), n);
  const ldr = names(P.negativeProfiles('input', all, false));
  assert.ok(!ldr.includes('std') && !ldr.includes('enh') && ldr.includes('embIcc'));
});

test('working menu keeps linear spaces and ICC files only', () => {
  assert.deepEqual(names(P.negativeProfiles('working', all, true)),
    ['Default for Photo', 'rec709lin', 'rec2020lin', 'prophoto', 'file']);
});

test('the photo\'s current profile stays even when hidden', () => {
  assert.ok(names(P.negativeProfiles('working', all, true, id(TYPES.srgb))).includes('srgb'));
  assert.ok(names(P.negativeProfiles('input', all, true, id(TYPES.lab))).includes('lab'));
  assert.ok(!names(P.negativeProfiles('input', all, true, id(TYPES.srgb))).includes('lab'));
});

test('remembered hidden profiles are not offered', () => {
  const offered = (role, v) => P.negativeProfiles(role, all, true).some(([, p]) => p === v);
  assert.equal(offered('working', id(TYPES.srgb)), false);
  assert.equal(offered('working', id(TYPES.rec2020lin)), true);
});

test('Default for Photo is named after what it resolves to', () => {
  const list = [['Default for Photo', 0], ['linear Rec2020 RGB', id(4)]];
  assert.deepEqual(P.nameDefaultProfile(list, id(4), (p) => `Default (${p})`),
    [['Default (linear Rec2020 RGB)', 0], ['linear Rec2020 RGB', id(4)]]);
  assert.equal(P.nameDefaultProfile(list, 999, (p) => p), list);
  assert.equal(P.nameDefaultProfile(list, undefined, (p) => p), list);
});
