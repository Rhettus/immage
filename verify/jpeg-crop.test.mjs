// SPDX-License-Identifier: GPL-3.0-or-later
// a raw beside its camera JPEG starts at the JPEG's aspect (profileDefault.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const {transformSync} = await import(require.resolve('rolldown/experimental'));
const source = readFileSync(new URL('../app/src/profileDefault.ts', import.meta.url), 'utf8');
// jpegCrop alone: what follows it in the file needs the page's settings
const start = source.indexOf('export function jpegCrop(');
const {code} = transformSync('jpegCrop.ts', source.slice(start, source.indexOf('\n}\n', start) + 3).replace(/^export /, ''));
const jpegCrop = new Function(`${code}; return jpegCrop;`)();

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const aspect = (c, w, h, swap) => ((c.r - c.l) * (swap ? h : w)) / ((c.b - c.t) * (swap ? w : h));

test('the same aspect gives no crop', () => {
  assert.equal(jpegCrop(5240, 3912, 5184, 3888, false), null);
  assert.equal(jpegCrop(6000, 4000, 0, 0, false), null);
});

test('XPAN from a 3:2 raw keeps the width and crops top and bottom evenly', () => {
  const c = jpegCrop(6000, 4000, 6000, 2215, false);
  near(c.l, 0); near(c.r, 1);
  near(c.t, 1 - c.b);
  near(aspect(c, 6000, 4000, false), 6000 / 2215);
  assert.deepEqual([c.rd, c.rn], [6000 / 5, 2215 / 5]);
});

test('1:1 from a 4:3 raw crops the sides', () => {
  const c = jpegCrop(5184, 3888, 3888, 3888, false);
  near(c.t, 0); near(c.b, 1);
  near(c.l, 1 - c.r);
  assert.deepEqual([c.rd, c.rn], [1, 1]);
});

test('a 3:4 frame from a landscape sensor stays tall', () => {
  const c = jpegCrop(5184, 3888, 2916, 3888, false);
  near(aspect(c, 5184, 3888, false), 3 / 4);
  assert.deepEqual([c.rd, c.rn], [4, 3]);
});

test('a portrait shot crops the shown photo along its long side', () => {
  // 16:9 on a 3:2 sensor, camera turned: the shown photo is tall, its height kept
  const c = jpegCrop(6000, 4000, 6000, 3375, true);
  near(c.t, 0); near(c.b, 1);
  near(aspect(c, 6000, 4000, true), 3375 / 6000);
  assert.deepEqual([c.rd, c.rn], [16, 9]);
});

test('a ratio too fine for the fields is rounded to 10000ths', () => {
  const c = jpegCrop(11648, 8736, 11647, 4301, false);
  assert.ok(c.rd <= 10000 && c.rn >= 1);
  assert.ok(Math.abs(c.rd / c.rn - 11647 / 4301) < 1e-3);
});
