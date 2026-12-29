// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for statsGrid.ts (gridEntries cap and missing count) and
// statsNormalize.ts (strip optional null keys, apply filter nulls, PlaceDetail.name exception).
import test from 'node:test';
import assert from 'node:assert/strict';

await import('./load-app-ts.mjs');
const { GRID_CAP, gridEntries } = await import('../app/src/statsGrid.ts');
const { normalizeReply, normalizePlace } = await import('../app/src/statsNormalize.ts');

test('gridEntries: empty input skips fetch and returns empty result', async () => {
  let called = 0;
  const res = await gridEntries([], async () => { called++; return []; });
  assert.equal(called, 0);
  assert.deepEqual(res, { entries: [], missing: 0 });
});

test('gridEntries: caps ids at GRID_CAP and counts missing backend rows', async () => {
  const ids = Array.from({ length: GRID_CAP + 25 }, (_, i) => `h-${i}`);
  let received = null;
  const res = await gridEntries(ids, async (wanted) => {
    received = wanted;
    // Simulate 3 missing handles
    return wanted.slice(0, wanted.length - 3).map((id, i) => ({
      imgid: i + 1,
      path: `/p/${id}.orf`,
      name: `${id}.orf`,
    }));
  });
  assert.equal(received.length, GRID_CAP);
  assert.equal(received[0], 'h-0');
  assert.equal(received[GRID_CAP - 1], `h-${GRID_CAP - 1}`);
  assert.equal(res.entries.length, GRID_CAP - 3);
  assert.equal(res.missing, 3);
  assert.equal(res.entries[0].path, '/p/h-0.orf');
});

test('normalizeReply: passes through notModified unchanged', () => {
  assert.deepEqual(normalizeReply({ notModified: true }), { notModified: true });
});

test('normalizeReply: strips optional null keys and null fields inside apply, keeping non-optional nulls', () => {
  const raw = {
    etag: 'e1',
    timeline: null,
    zoomUsage: null,
    apertureByShutter: null,
    weekdays: null,
    monthByHour: null,
    heat: null,
    solo: null,
    name: null,
    keepMe: null,
    insights: [
      { id: 'i1', apply: null },
      { id: 'i2', apply: { camera: 'OM-1', lens: null, isoMin: 200, isoMax: null } },
    ],
  };
  const out = normalizeReply(raw);
  for (const key of ['timeline', 'zoomUsage', 'apertureByShutter', 'weekdays', 'monthByHour', 'heat', 'solo', 'name']) {
    assert.equal(Object.hasOwn(out, key), false, `${key} should be stripped when null`);
  }
  assert.equal(out.keepMe, null, 'non-optional null key must stay');
  assert.equal(Object.hasOwn(out.insights[0], 'apply'), false, 'null apply should be stripped');
  assert.deepEqual(out.insights[1].apply, { camera: 'OM-1', isoMin: 200 });
});

test('normalizePlace: preserves PlaceDetail.name when null while stripping other optional nulls', () => {
  const raw = {
    name: null,
    timeline: null,
    heat: null,
    children: [{ name: null, heat: null }],
  };
  const out = normalizePlace(raw);
  assert.equal(Object.hasOwn(out, 'name'), true);
  assert.equal(out.name, null);
  assert.equal(Object.hasOwn(out, 'timeline'), false);
  assert.equal(Object.hasOwn(out, 'heat'), false);
  assert.equal(Object.hasOwn(out.children[0], 'heat'), false);
});
