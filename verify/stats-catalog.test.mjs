// SPDX-License-Identifier: GPL-3.0-or-later
// The Catalog tab's pure model (app/src/statsCatalog.ts): coverage segments, "known" handling, health, page state,
// year and month bars, the refetch throttle. It imports types only, so it loads as it is. No engine, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const load = async (name) => {
  const path = fileURLToPath(new URL(`../app/src/${name}`, import.meta.url));
  const code = transformSync(path, readFileSync(path, 'utf8')).code;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
};
const M = await load('statsCatalog.ts');

const pipe = (o = {}) => ({ enabled: true, known: true, total: 100, done: 60, pending: 20, not_scanned: 10, failed: 10, ...o });
const stats = (o = {}) => ({ ...M.NO_STATS, ...o });

test('segments are in the fixed order and their shares add up to the total', () => {
  const s = M.segments(pipe());
  assert.deepEqual(s.map((x) => x.id), ['done', 'pending', 'notScanned', 'failed']);
  assert.deepEqual(s.map((x) => x.n), [60, 20, 10, 10]);
  assert.ok(Math.abs(s.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);
});

test('a count that raced ahead of the total never draws past the end', () => {
  const s = M.segments(pipe({ total: 50 }));
  assert.ok(s.reduce((a, x) => a + x.share, 0) <= 1 + 1e-9);
});

test('unknown and off pipelines have no segments and no coverage: a dash, never zeros', () => {
  for (const p of [pipe({ known: false }), pipe({ enabled: false })]) {
    assert.ok(M.segments(p).every((x) => x.n === 0 && x.share === 0));
    assert.equal(M.coverage(p), null);
  }
  assert.equal(M.pipelineMode(pipe({ known: false })), 'unknown');
  assert.equal(M.pipelineMode(pipe({ enabled: false, known: false })), 'off');
  assert.equal(M.pipelineMode(pipe()), 'ready');
  assert.equal(M.coverage(pipe({ total: 0, done: 0 })), null);
  assert.equal(M.coverage(pipe()), 0.6);
});

test('page state: no sources, first index running, ready', () => {
  assert.equal(M.pageState(M.NO_STATS), 'empty');
  const src = { totals: { ...M.NO_STATS.totals, sources: 2, photos: 0 } };
  assert.equal(M.pageState(stats(src)), 'firstIndex');
  const running = stats({ totals: { ...M.NO_STATS.totals, sources: 1, photos: 900 }, jobs_running: 1, pipelines: { ...M.NO_STATS.pipelines, metadata: pipe({ done: 0 }) } });
  assert.equal(M.pageState(running), 'firstIndex');
  const ready = stats({ totals: { ...M.NO_STATS.totals, sources: 1, photos: 900 }, jobs_running: 1, pipelines: { ...M.NO_STATS.pipelines, metadata: pipe({ done: 10 }) } });
  assert.equal(M.pageState(ready), 'ready');
});

test('polling only while a job runs', () => {
  assert.equal(M.shouldPoll(null), false);
  assert.equal(M.shouldPoll(stats({ jobs_running: 0 })), false);
  assert.equal(M.shouldPoll(stats({ jobs_running: 2 })), true);
});

const src = (o) => ({ id: 1, name: 'A', kind: 'local', state: 'online', scan_state: 'idle', enabled: true, photos: 10, missing: 0, bytes: 1, raw: 5, jpeg: 5, other: 0, last_scan: 1, as_of: 1, error: null, metadata_done: 10, metadata_pending: 0, ...o });

test('health lists errors, offline sources, failures and missing photos, and skips a disabled source', () => {
  const s = stats({
    sources: [src({ id: 1, error: 'denied' }), src({ id: 2, name: 'B', state: 'offline', as_of: 5 }), src({ id: 3, name: 'C', state: 'offline', enabled: false }), src({ id: 4, name: 'D', scan_state: 'attention' })],
    totals: { ...M.NO_STATS.totals, missing: 3 },
    pipelines: { ...M.NO_STATS.pipelines, metadata: pipe({ failed: 2 }), search: pipe({ failed: 0 }) },
  });
  const kinds = M.health(s).map((i) => i.kind);
  assert.deepEqual(kinds, ['error', 'attention', 'offline', 'failed', 'missing']);
  assert.equal(M.health(s).find((i) => i.kind === 'offline').name, 'B');
  assert.deepEqual(M.health(M.NO_STATS), []);
});

test('an unknown pipeline contributes no issue', () => {
  const s = stats({ pipelines: { ...M.NO_STATS.pipelines, metadata: pipe({ known: false, failed: 9 }) } });
  assert.deepEqual(M.health(s), []);
});

test('year bars: one per year, empty years stay as stubs, scaled to the tallest', () => {
  const bars = M.yearBars({ ...M.NO_STATS.time, years: [{ year: 2020, photos: 10 }, { year: 2021, photos: 0 }, { year: 2022, photos: 40 }] });
  assert.deepEqual(bars.map((b) => b.label), [2020, 2021, 2022]);
  assert.deepEqual(bars.map((b) => b.h), [0.25, 0, 1]);
  assert.deepEqual(M.yearBars(M.NO_STATS.time), []);
  const m = M.monthBars({ ...M.NO_STATS.time, months: [{ year: 2026, month: 11, photos: 5 }] });
  assert.equal(m[0].month, 11);
});

test('the capture range is read as UTC wall-clock', () => {
  const r = M.rangeOf({ ...M.NO_STATS.time, oldest: Date.UTC(2009, 2, 14) / 1000, newest: Date.UTC(2026, 10, 18) / 1000 });
  assert.deepEqual(r, { from: { year: 2009, month: 3 }, to: { year: 2026, month: 11 } });
  assert.equal(M.rangeOf(M.NO_STATS.time), null);
});

test('class shares are whole percents that add to 100', () => {
  for (const [a, b, c] of [[1, 1, 1], [62, 36, 2], [1, 0, 0], [0, 0, 0], [2, 3, 5]]) {
    const s = M.classShares(a, b, c);
    assert.equal(a + b + c === 0 ? 0 : s.raw + s.jpeg + s.other, a + b + c === 0 ? 0 : 100);
  }
});

test('a source offline is anything but online', () => {
  assert.equal(M.sourceOffline(src()), false);
  assert.equal(M.sourceOffline(src({ state: 'asleep' })), true);
  const c = M.sourceCoverage(src({ photos: 10, metadata_done: 5 }));
  assert.equal(c.metadata, 0.5);
  assert.equal(M.sourceCoverage(src({ photos: 0 })).metadata, null);
});

test('throttle: the first poke runs at once, the rest fold into one trailing run per window', () => {
  let t = 0; const timers = [];
  const clock = { now: () => t, set: (fn, ms) => { const h = { fn, at: t + ms }; timers.push(h); return h; }, clear: (h) => { timers.splice(timers.indexOf(h), 1); } };
  let runs = 0;
  const g = M.throttle(() => { runs++; }, 2000, clock);
  g.poke(); assert.equal(runs, 1);
  t = 100; g.poke(); g.poke(); g.poke(); assert.equal(runs, 1);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].at, 2000);
  t = 2000; timers.shift().fn(); assert.equal(runs, 2);
  t = 2500; g.poke(); assert.equal(runs, 2);
  t = 4000; timers.shift().fn(); assert.equal(runs, 3);
  t = 9000; g.poke(); assert.equal(runs, 4, 'after a quiet period a poke runs at once');
  t = 9100; g.poke(); g.cancel(); assert.equal(timers.length, 0);
});
