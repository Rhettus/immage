// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// app/src/timeline.ts: the dates the grid's timeline marks, and the match
// between a place on it and a photo, in both grid layouts.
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
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const p = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(p, 'utf8'));
    return { format: 'module', source: transformSync(p, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});

globalThis.window ??= globalThis;
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };

const { filmGeometry } = await import('../app/src/filmWindow.ts');
const { calculateJustifiedLayout } = await import('../app/src/justifiedLayout.ts');
const { dayDate, fixedPlace, justifiedPlace, runAt, runs, spaced, tagPrecision, timelineDays, timelineMarks, timelineScale } =
  await import('../app/src/timeline.ts');

const { byCaptureTime, newestFirst } = await import('../app/src/library.ts');

const photo = (datetime, more = {}) => ({ path: `/p/${datetime}.orf`, exif: { datetime }, ...more });

test('a photo without a date, or with a camera\'s blank one, has no day', () => {
  assert.deepEqual(timelineDays([photo('0000:00:00 00:00:00'), photo('2020:03:04 10:00:00'), photo('')]), ['', '2020:03:04 10:00', '']);
  assert.deepEqual(timelineDays([{ path: '/a.tif', exif: { file_datetime: '2021:01:02 03:04:05' } }]), ['2021:01:02 03:04']);
});

test('a derived file beside its source does not move the dates of the photos around it', () => {
  const later = { derived_from: '/p/a.orf' };
  assert.deepEqual(timelineDays([photo('2020:01:03 0'), photo('2024:05:05 0', later), photo('2020:01:01 0')]),
                   ['2020:01:03', '2020:01:03', '2020:01:01']);
  assert.deepEqual(timelineDays([photo('2020:01:03 0'), photo('2020:01:02 0'), photo('2011:05:05 0', later), photo('2020:01:01 0'), photo('')]),
                   ['2020:01:03', '2020:01:02', '2020:01:01', '2020:01:01', '']);
});

test('the strip names years, months or days by the span of the dates', () => {
  assert.deepEqual(timelineScale(['2026:01:01', '2002:01:01', '']), { label: 4, dot: 7 });
  assert.deepEqual(timelineScale(['2025:11:01', '2025:01:01']), { label: 7, dot: 10 });
  assert.deepEqual(timelineScale(['2025:01:09', '2025:01:01']), { label: 10, dot: 10 });
  assert.deepEqual(timelineScale(['', '']), { label: 10, dot: 10 });
});

test('the tag gets down to the day once the days have room', () => {
  assert.equal(tagPrecision(100, 800), 10);
  assert.equal(tagPrecision(500, 800), 7);
  assert.equal(tagPrecision(0, 800), 7);
});

test('runs count their photos and are found by a photo\'s index', () => {
  const list = runs(['2020:02:01', '2020:01:05', '2020:01:01', ''], 7);
  assert.deepEqual(list.map((r) => [r.day, r.start, r.count]), [['2020:02:01', 0, 1], ['2020:01:05', 1, 2], ['', 3, 1]]);
  assert.deepEqual([0, 1, 2, 3].map((i) => runAt(list, i)), [0, 1, 1, 2]);
});

test('labels never overlap, and undated photos get none', () => {
  const days = Array.from({ length: 400 }, (_, i) => `${2025 - Math.floor(i / 16)}:01:01`).concat('');
  const marks = timelineMarks(days, (i) => i / days.length * 300, 300);
  assert.ok(marks.labels.length > 5 && marks.labels.length < 25);
  for (let i = 1; i < marks.labels.length; i++) assert.ok(marks.labels[i].y - marks.labels[i - 1].y >= 16);
  assert.ok(marks.labels.every((m) => m.run.day));
  assert.deepEqual(timelineMarks([], () => 0, 300).steps, []);
  assert.equal(spaced(runs(days, 4), () => 5, 8).length, 1);
});

test('a month or a day that fills the strip is marked with days and times', () => {
  // twelve years, nearly all of them one December and most of that one day
  const days = [], add = (day, n) => { for (let i = 0; i < n; i++) days.push(day(i)); };
  add(() => '2026:12:28 09:00', 3); add(() => '2026:12:22 09:00', 90);
  add((i) => `2026:12:13 ${String(18 - Math.floor(i / 100)).padStart(2, '0')}:00`, 880);
  add(() => '2026:12:10', 600); add(() => '2026:04:26 10:00', 60); add(() => '2025:11:30 10:00', 18); add(() => '2014:06:01 10:00', 10);
  const { labels, dots } = timelineMarks(days, (i) => 14 + i / days.length * 960, 960);
  assert.deepEqual([labels[0].run.day.slice(0, 4), labels[0].precision], ['2026', 4]);
  const at = (day) => labels.filter((l) => l.run.day.startsWith(day));
  // the day begins with its date, and goes on with its hours
  assert.deepEqual(at('2026:12:13').map((l) => l.precision), [10, ...Array(8).fill(13)]);
  // a date without a time gets no hours
  assert.deepEqual(at('2026:12:10').map((l) => l.precision), [10]);
  assert.ok(at('2025').length && at('2025')[0].precision === 4);
  for (const [list, gap] of [[labels, 16], [dots, 8]])
    for (let i = 1; i < list.length; i++) assert.ok(list[i].y - list[i - 1].y >= gap);
});

test('years with room for no more stay years', () => {
  const days = Array.from({ length: 2000 }, (_, i) => `${2025 - Math.floor(i / 100)}:0${9 - Math.floor(i % 100 / 12)}:01 10:00`);
  assert.ok(timelineMarks(days, (i) => i / days.length * 900, 900).labels.every((l) => l.precision === 4));
});

const places = {
  fixed: (n) => fixedPlace(filmGeometry(true, 200, 230, 6, 6, 6, 1200), n),
  justified: (n) => justifiedPlace(calculateJustifiedLayout(
    Array.from({ length: n }, (_, i) => ({ id: i, aspectRatio: [1.5, 0.67, 3, 1][i % 4] })),
    { width: 1188, targetRowHeight: 200, gapX: 6, gapY: 6 }), 6),
};
for (const [layout, make] of Object.entries(places)) {
  test(`${layout}: a photo is found again at its own place`, () => {
    for (const n of [1, 7, 500]) {
      const place = make(n);
      let before = -1;
      for (let i = 0; i < n; i++) {
        assert.equal(place.indexAt(place.yOf(i)), i);
        assert.ok(place.yOf(i) > before && place.yOf(i) < place.total);
        before = place.yOf(i);
      }
      assert.equal(place.indexAt(0), 0);
      assert.equal(place.indexAt(place.total), n - 1);
    }
  });
  test(`${layout}: the photo pointed at is in view after the jump`, () => {
    const place = make(500), view = 700;
    for (let f = 0; f <= 1; f += 0.01) {
      const top = f * (place.total - view);
      const y = place.yOf(place.indexAt(f * place.total));
      assert.ok(y >= top - 210 && y <= top + view, `${f}`);
    }
  });
}

test('days are read without the computer\'s time zone', () => {
  assert.equal(dayDate('2020:03:04').toISOString(), '2020-03-04T00:00:00.000Z');
  assert.equal(dayDate('2020:03:04 15:06').toISOString(), '2020-03-04T15:06:00.000Z');
});

const file = (path, datetime, more = {}) => ({ path: `/p/${path}`, exif: { datetime }, ...more });
const names = (list) => list.map((i) => i.path.slice(3) + (i.copy ? '#' : ''));

test('newest first keeps pairs, copies and derived files in their order, and undated photos last', () => {
  const list = byCaptureTime([
    file('a.orf', '2020:01:01 0'), file('a.jpg', '2020:01:01 0'), file('b.tif', '2020:01:02 0'), file('b.tif', '2020:01:02 0', { copy: true }),
    file('b-Edit.tif', '2020:01:05 0'), file('c.orf', '2020:01:03 0'), file('c-clean.dng', '2024:01:01 0', { derived_from: '/p/c.orf' }),
    file('d.orf', '2020:01:03 0'), file('x.orf', ''), file('y.orf', ''),
  ]);
  assert.deepEqual(names(newestFirst(list)), ['d.orf', 'c.orf', 'c-clean.dng', 'b.tif', 'b.tif#', 'b-Edit.tif', 'a.orf', 'a.jpg', 'x.orf', 'y.orf']);
  assert.deepEqual(newestFirst([]), []);
});

test('newest first keeps an open stack together, its cover first', () => {
  const list = [file('1.orf', '2020:01:01 0'), file('cover.dng', '2020:01:02 0'), file('2.orf', '2020:01:02 0'), file('3.orf', '2020:01:03 0')];
  const stack = (i) => /cover|2\./.test(i.path) ? 's' : undefined;
  assert.deepEqual(names(newestFirst(list, stack)), ['3.orf', 'cover.dng', '2.orf', '1.orf']);
});
