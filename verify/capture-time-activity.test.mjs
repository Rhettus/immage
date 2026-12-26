// SPDX-License-Identifier: GPL-3.0-or-later
// Unit tests for captureTime.ts and activity.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){return {};}', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');

const { captureMillis, captureStamp, captureShift } = await import('../app/src/captureTime.ts');
const { begin, progress, end, track, dueIn } = await import('../app/src/activity.ts');

test('captureMillis parses EXIF and ISO wall times and rejects invalid calendar dates', () => {
  const ms = captureMillis('2026:03:15 08:09:10.5');
  assert.equal(ms, Date.UTC(2026, 2, 15, 8, 9, 10, 500));
  assert.equal(captureMillis('2026-03-15T08:09:10.05'), Date.UTC(2026, 2, 15, 8, 9, 10, 50));
  assert.equal(captureMillis('2026-03-15 08:09:10'), Date.UTC(2026, 2, 15, 8, 9, 10, 0));

  // Invalid calendar dates (Feb 30, month 13, hour 24, year 0000) return NaN.
  assert.ok(Number.isNaN(captureMillis('2026:02:30 12:00:00')));
  assert.ok(Number.isNaN(captureMillis('2026:13:01 12:00:00')));
  assert.ok(Number.isNaN(captureMillis('2026:01:01 24:00:00')));
  assert.ok(Number.isNaN(captureMillis('0000:01:01 00:00:00')));
  assert.ok(Number.isNaN(captureMillis('not-a-date')));
});

test('captureStamp round-trips captureMillis and rejects out-of-range years', () => {
  const ms = captureMillis('2026:11:30 21:41:39.123');
  assert.equal(captureStamp(ms), '2026:11:30 21:41:39.123');
  assert.throws(() => captureStamp(NaN), /0001 and 9999/);
  const y0 = new Date(0);
  y0.setUTCFullYear(0, 0, 1);
  assert.throws(() => captureStamp(y0.getTime()), /0001 and 9999/);
  assert.throws(() => captureStamp(Date.UTC(10000, 0, 1)), /0001 and 9999/);
});

test('captureShift formats forward/backward and singular/plural durations', () => {
  assert.equal(captureShift(0), 'forward by 0 seconds');
  assert.equal(captureShift(1000), 'forward by 1 second');
  assert.equal(captureShift(-3600_000), 'backward by 1 hour');
  assert.equal(captureShift(86400_000 + 2 * 3600_000 + 60_000 + 5000), 'forward by 1 day, 2 hours, 1 minute, 5 seconds');
});

test('activity: dueIn uses delay before first frame and steady after progress, and track cleans up on reject', async () => {
  assert.equal(dueIn([], 1000, 250, 1000), Infinity);
  const j1 = { since: 1000, shown: false };
  const j2 = { since: 1000, shown: true };
  assert.equal(dueIn([j1], 1100, 250, 1000), 150);
  assert.equal(dueIn([j2], 1100, 250, 1000), 900);
  // Minimum across jobs wins; past-due is <= 0.
  assert.equal(dueIn([j1, j2], 1300, 250, 1000), -50);

  const live = begin();
  assert.equal(live.shown, false);
  progress(live);
  assert.equal(live.shown, true);
  end(live);

  const ok = await track(Promise.resolve('done'));
  assert.equal(ok, 'done');
  await assert.rejects(track(Promise.reject(new Error('boom'))), /boom/);
});
