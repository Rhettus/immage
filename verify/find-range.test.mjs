// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free: the arithmetic of Find's range sliders (rangeModel.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(pathToFileURL(require.resolve('rolldown/experimental')));
const source = new URL('../app/src/rangeModel.ts', import.meta.url);
const { code } = transformSync('rangeModel.ts', readFileSync(source, 'utf8'));
const m = await import('data:text/javascript,' + encodeURIComponent(code));

test('values round as displayed and bounds are inclusive', () => {
  assert.ok(m.inRange('focal', 49.6, 50, 50));
  assert.ok(!m.inRange('focal', 49.4, 50, 50));
  assert.ok(m.inRange('aperture', 2.79, 2.8, 2.8));
  assert.ok(m.inRange('shutter', 0.004, 1 / 250, 1 / 250));
  // shown, and so matched, as 1/249: the display rounding decides
  assert.ok(!m.inRange('shutter', 0.00401, 1 / 250, 1 / 250));
  assert.ok(m.inRange('shutter', 0.003998, 1 / 250, 1 / 250));
  assert.ok(m.inRange('shutter', 0.5, 0.5, 0.5));
  assert.ok(m.inRange('iso', 400, 400, 0) && !m.inRange('iso', 200, 400, 0));
  assert.ok(m.inRange('iso', 400, 0, 400) && !m.inRange('iso', 800, 0, 400));
  for (const bad of [0, -1, NaN, Infinity]) {
    assert.ok(!m.inRange('iso', bad, 100, 0) && !m.inRange('iso', bad, 0, 100));
    assert.ok(m.inRange('iso', bad, 0, 0));
  }
  assert.ok(m.inRange('megapixels', 6000 * 4000 / 1e6, 24, 24));
  assert.ok(m.inRange('megapixels', 24.24, 24.2, 24.2));
});

test('typed values and value list labels', () => {
  assert.equal(m.parseValue(' 24,2 MP'), 24.2);
  assert.equal(m.parseValue('f/2.8'), 2.8);
  assert.equal(m.parseValue('35 mm'), 35);
  assert.equal(m.parseValue('1/250'), 1 / 250);
  assert.equal(m.parseValue('0.5s'), 0.5);
  assert.equal(m.parseIso('12,800'), 12800);
  for (const bad of ['', 'abc', '0', '1/0', '-3', '1e3']) assert.equal(m.parseValue(bad), null, bad);
  assert.deepEqual(m.ordered(30, 20), { min: 20, max: 30 });
  assert.deepEqual(m.ordered(30, 0), { min: 30, max: 0 });
  assert.deepEqual(m.scaleOf(['1/250', '1/1000', '0.5s', '1/250']), [1 / 1000, 1 / 250, 0.5]);
});

const values = [100, 200, 400, 800];
const open = { min: 0, max: 0 };

test('the logarithmic track, with outside, single and missing values', () => {
  assert.equal(m.position(values, 'min', 0), 0);
  assert.equal(m.position(values, 'max', 0), 1);
  assert.ok(Math.abs(m.position(values, 'min', 200) - 1 / 3) < 1e-12);
  assert.equal(m.position(values, 'min', 50), 0);
  assert.equal(m.position(values, 'max', 5000), 1);
  assert.equal(m.position([], 'max', 5), 1);
  assert.equal(m.position([400], 'min', 0), 0);
  assert.equal(m.position([400], 'max', 0), 1);
  assert.deepEqual(m.dragged([], open, 'min', 0.5), open);
  assert.deepEqual(m.dragged([400], open, 'min', 1), open);
  assert.deepEqual(m.stepped([], open, 'min', 1), open);
});

test('thumbs snap, meet without crossing, and open at their far end', () => {
  assert.deepEqual(m.dragged(values, open, 'min', 0.35), { min: 200, max: 0 });
  assert.deepEqual(m.dragged(values, { min: 200, max: 0 }, 'min', 0.01), open);
  assert.deepEqual(m.dragged(values, open, 'max', 0.99), open);
  assert.deepEqual(m.dragged(values, open, 'max', 0), { min: 0, max: 100 });
  assert.deepEqual(m.dragged(values, { min: 0, max: 200 }, 'min', 1), { min: 200, max: 200 });
  assert.deepEqual(m.dragged(values, { min: 400, max: 0 }, 'max', 0), { min: 400, max: 400 });
  assert.equal(m.nearer(0.5, 0.5, 0.4), 'min');
  assert.equal(m.nearer(0.5, 0.5, 0.6), 'max');
  assert.equal(m.nearer(0.5, 0.5, 0.5), null);
  assert.equal(m.nearer(0, 1, 0.3), 'min');
});

test('keys step to the neighbouring recorded value and to the ends', () => {
  assert.deepEqual(m.stepped(values, open, 'min', 1), { min: 200, max: 0 });
  assert.deepEqual(m.stepped(values, open, 'min', -1), open);
  assert.deepEqual(m.stepped(values, open, 'max', -1), { min: 0, max: 400 });
  assert.deepEqual(m.stepped(values, { min: 0, max: 400 }, 'max', 1), open);
  assert.deepEqual(m.stepped(values, { min: 300, max: 0 }, 'min', -1), { min: 200, max: 0 });
  assert.deepEqual(m.stepped(values, { min: 0, max: 5000 }, 'max', -1), { min: 0, max: 400 });
  assert.deepEqual(m.stepped(values, { min: 50, max: 0 }, 'min', 1), { min: 200, max: 0 });
  assert.deepEqual(m.toEnd(values, { min: 200, max: 400 }, 'min', 'first'), { min: 0, max: 400 });
  assert.deepEqual(m.toEnd(values, { min: 200, max: 400 }, 'min', 'last'), { min: 400, max: 400 });
  assert.deepEqual(m.toEnd(values, { min: 200, max: 400 }, 'max', 'first'), { min: 200, max: 200 });
  assert.deepEqual(m.toEnd(values, { min: 200, max: 400 }, 'max', 'last'), { min: 200, max: 0 });
});
