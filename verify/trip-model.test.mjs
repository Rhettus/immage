// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// app/src/tripModel.ts: the stops photos make, the route between them and what
// the map shows at each moment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_STOPS, along, camera, distanceKm, flight, heading, longitudeDistance, moment, normalizeLngLat, overview, path, photoShown, screenDistance, timeline, tripStops, wrapLongitude } from '../app/src/tripModel.ts';

const LISBON = [-9.14, 38.72], CAIRO = [31.24, 30.04], FIJI = [178.4, -18.1], SAMOA = [-171.8, -13.8];
let next = 0;
const shot = ([longitude, latitude], taken) => ({ id: ++next, longitude, latitude, taken });
const day = (d, h = 12) => `2026:05:${String(d).padStart(2, '0')} ${String(h).padStart(2, '0')}:00:00`;
const near = (a, b, km = 0.01) => assert.ok(distanceKm(a, b) <= km, `${a} is not at ${b}`);

test('distances match known ones', () => {
  assert.ok(Math.abs(distanceKm(LISBON, CAIRO) - 3800) < 60, String(distanceKm(LISBON, CAIRO)));
  assert.equal(distanceKm(CAIRO, CAIRO), 0);
  assert.ok(distanceKm(FIJI, SAMOA) < 1300);   // across the date line, not around the world
});

test('stops follow the capture time, not the order of the list', () => {
  const photos = [shot(CAIRO, day(9)), shot(LISBON, day(2)), shot(LISBON, day(1))];
  const stops = tripStops(photos);
  assert.deepEqual(stops.map((s) => s.photos), [[photos[2].id, photos[1].id], [photos[0].id]]);
  assert.deepEqual([stops[0].from, stops[0].to], [day(1), day(2)]);
  near(stops[0].at, LISBON);
});

test('a place visited again is a new stop', () => {
  assert.equal(tripStops([shot(LISBON, day(1)), shot(CAIRO, day(2)), shot(LISBON, day(3))]).length, 3);
});

test('the size of a stop follows the size of the trip', () => {
  const across = [-9.10, 38.74];   // about 4 km from LISBON
  assert.equal(tripStops([shot(LISBON, day(1)), shot(across, day(1, 15))]).length, 2);
  assert.equal(tripStops([shot(LISBON, day(1)), shot(across, day(1, 15)), shot(CAIRO, day(2))]).length, 2);
});

test('photos without a time or a real place make no stop', () => {
  assert.deepEqual(tripStops([]), []);
  assert.deepEqual(tripStops([shot(LISBON, ''), shot([200, 10], day(1)), shot([NaN, 0], day(1))]), []);
});

test('a long walk keeps to the largest number of stops and loses no photo', () => {
  const walk = Array.from({ length: 400 }, (_, i) => shot([-9 + i * 0.05, 38 + Math.sin(i / 9)], `2026:05:01 ${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00`));
  const stops = tripStops(walk);
  assert.ok(stops.length > 1 && stops.length <= MAX_STOPS);
  assert.deepEqual(stops.flatMap((s) => s.photos), walk.map((p) => p.id));
  assert.equal(tripStops(walk, 1).length, 1);
});

test('a stop on the date line stays there', () => {
  const [stop] = tripStops([shot([179.9995, -17], day(1)), shot([-179.9995, -17], day(1, 13))]);
  assert.equal(stop.photos.length, 2);
  near(stop.at, [180, -17]);
});

test('the route is the shortest path and starts and ends at its stops', () => {
  near(along(LISBON, CAIRO, 0), LISBON);
  near(along(LISBON, CAIRO, 1), CAIRO);
  const mid = along(LISBON, CAIRO, 0.5);
  assert.ok(Math.abs(distanceKm(LISBON, mid) - distanceKm(mid, CAIRO)) < 0.01);
  near(along(LISBON, LISBON, 0.5), LISBON);
});

test('a line over the date line never jumps', () => {
  for (const [a, b] of [[FIJI, SAMOA], [SAMOA, FIJI]]) {
    const line = path(a, b);
    assert.equal(line.length, 65);
    for (let i = 1; i < line.length; i++) assert.ok(Math.abs(line[i][0] - line[i - 1][0]) < 5);
    near(line[64], b);
  }
});

test('headings are compass directions', () => {
  assert.ok(Math.abs(heading([0, 0], [0, 10])) < 1e-9);
  assert.ok(Math.abs(heading([0, 0], [10, 0]) - 90) < 1e-9);
  assert.ok(Math.abs(Math.abs(heading([0, 10], [0, 0])) - 180) < 1e-9);
});

test('the timeline rests at each stop, and speed scales all of it', () => {
  const stops = tripStops([shot(LISBON, day(1)), shot(CAIRO, day(2)), shot(FIJI, day(3))]), times = timeline(stops);
  assert.equal(times.legs.length, 2);
  assert.ok(times.legs[0].start > 0 && times.legs[1].start > times.legs[0].end && times.duration > times.legs[1].end);
  const time = (l) => l.end - l.start;
  assert.ok(time(times.legs[1]) > time(times.legs[0]));   // a longer flight takes longer
  assert.ok(Math.abs(timeline(stops, 2).duration - times.duration / 2) < 1e-9);
  assert.deepEqual(timeline([]), { legs: [], duration: 0 });
});

test('a moment is steady: it moves without a jump from the first stop to the last', () => {
  const stops = tripStops([shot(LISBON, day(1)), shot(CAIRO, day(2)), shot(FIJI, day(3)), shot(SAMOA, day(4))]), times = timeline(stops);
  assert.equal(moment([], times, 1), null);
  near(moment(stops, times, -5).at, LISBON);
  const end = moment(stops, times, times.duration + 5);
  assert.deepEqual([end.stop, end.moving], [3, false]);
  near(end.at, SAMOA);
  let last = moment(stops, times, 0), turned = 0;
  for (let i = 1; i <= times.duration * 60; i++) {
    const now = moment(stops, times, i / 60);
    assert.ok(distanceKm(last.at, now.at) < 400, `jumped at ${i / 60} s`);
    if (last.moving && now.moving && last.stop === now.stop) turned = Math.max(turned, Math.abs(((now.heading - last.heading + 540) % 360) - 180));
    last = now;
  }
  assert.ok(turned < 10, `turned ${turned} degrees in one frame`);
});

test('a trip of one stop, or of two stops in one place, still has a picture', () => {
  const one = tripStops([shot(LISBON, day(1))]), times = timeline(one);
  assert.ok(times.duration > 0);
  assert.equal(moment(one, times, 1).moving, false);
  const same = [one[0], one[0]], m = moment(same, timeline(same), 2);
  assert.ok(m.at.every(Number.isFinite) && Number.isFinite(m.heading));
});

test('an overview is centered on the photos and closer for a smaller trip', () => {
  const wide = overview([LISBON, CAIRO], 400), city = overview([LISBON, [-9.10, 38.74]], 400);
  near(wide.center, along(LISBON, CAIRO, 0.5), 1);
  assert.ok(wide.zoom > 1 && wide.zoom < 4, String(wide.zoom));
  assert.ok(city.zoom > 10, String(city.zoom));
  assert.ok(Math.abs(overview([LISBON, CAIRO], 800).zoom - wide.zoom - 1) < 1e-9);   // twice the size, one zoom more
  near(overview([FIJI, SAMOA], 400).center, along(FIJI, SAMOA, 0.5), 1);
  for (const points of [[], [LISBON], [LISBON, LISBON], [[0, 0], [180, 0]], [[0, 90], [0, -90]]]) {
    const v = overview(points, 400);
    assert.ok([...v.center, v.zoom].every(Number.isFinite), JSON.stringify([points, v]));
  }
});

test('the camera shows both ends of a leg halfway and never jumps', () => {
  const stops = tripStops([shot(LISBON, day(1)), shot([-9.10, 38.80], day(1, 15)), shot(CAIRO, day(2)), shot(FIJI, day(3))]);
  const times = timeline(stops), plan = flight(stops, 400);
  let last = camera(plan, moment(stops, times, 0));
  for (let i = 1; i <= times.duration * 60; i++) {
    const m = moment(stops, times, i / 60), now = camera(plan, m);
    assert.ok(Math.abs(now.zoom - last.zoom) < 0.5, `zoom jumped at ${i / 60} s`);
    if (m.moving && Math.abs(m.progress - 0.5) < 0.05) assert.ok(now.zoom <= plan.leg[m.stop] + 0.3);
    last = now;
  }
  const one = tripStops([shot(LISBON, day(1))]);
  assert.ok(Number.isFinite(camera(flight(one, 400), moment(one, timeline(one), 1)).zoom));
});

test('a photo shows only while the map rests at its stop', () => {
  const stops = tripStops([shot(LISBON, day(1)), shot(CAIRO, day(2))]), times = timeline(stops), [leg] = times.legs;
  const at = (s) => photoShown(times, moment(stops, times, s), s);
  assert.deepEqual([at(0), at(leg.start / 2), at((leg.start + leg.end) / 2), at(leg.end), at(times.duration)], [0, 1, 0, 0, 1]);
  assert.ok(at(0.15) > 0.4 && at(0.15) < 0.6);
});

test('map drops wrap longitude, reject invalid coordinates, and measure screen round-trips', () => {
  assert.equal(wrapLongitude(180), -180);
  assert.equal(wrapLongitude(-180), -180);
  assert.equal(wrapLongitude(540), -180);
  assert.equal(wrapLongitude(-540), -180);
  assert.deepEqual(normalizeLngLat(181, 10), [-179, 10]);
  assert.deepEqual(normalizeLngLat(-181, -10), [179, -10]);
  assert.deepEqual(normalizeLngLat(20, 90), [20, 90]);
  assert.equal(normalizeLngLat(20, 90.0001), null);
  assert.equal(normalizeLngLat(NaN, 10), null);
  assert.equal(normalizeLngLat(20, Infinity), null);
  assert.equal(longitudeDistance(180, -180), 0);
  assert.ok(longitudeDistance(179.9999996, -179.9999996) <= 1e-6);
  assert.equal(longitudeDistance(0, 180), 180);
  assert.ok(longitudeDistance(10, 20) > 1e-6);
  assert.equal(screenDistance([0, 0], [3, 4]), 5);
});
