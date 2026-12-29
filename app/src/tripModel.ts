// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a trip on the map, without its drawing: the stops a set of photos makes, the
// route between them, and what the map shows at each moment. all of it is a
// function of the photos and the time, so playback, the slider and a video's
// frames give the same picture

export interface TripPhoto {
  id: number;
  latitude: number;
  longitude: number;
  /** "YYYY:MM:DD HH:MM:SS", or "" when unknown: such a photo has a place but no turn on the route */
  taken: string;
}
/** longitude, latitude: MapLibre's order */
export type LngLat = [number, number];
export interface Stop { at: LngLat; photos: number[]; from: string; to: string }

export const EARTH_KM = 6371;
const RAD = Math.PI / 180;
type Vec = [number, number, number];
const vec = ([lng, lat]: LngLat): Vec => [Math.cos(lat * RAD) * Math.cos(lng * RAD), Math.cos(lat * RAD) * Math.sin(lng * RAD), Math.sin(lat * RAD)];
const lngLat = (v: Vec): LngLat => [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];
// the angle between two points; atan2 stays exact where acos loses near and opposite points
const angle = (a: Vec, b: Vec) => Math.atan2(
  Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]),
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
export const distanceKm = (a: LngLat, b: LngLat): number => EARTH_KM * angle(vec(a), vec(b));

// ---- stops

const MIN_RADIUS_KM = 0.2, MAX_RADIUS_KM = 50;
export const MAX_STOPS = 24;

const usable = (p: TripPhoto) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude)
  && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180;

function group(photos: readonly TripPhoto[], radiusKm: number): Stop[] {
  const stops: Stop[] = [];
  let sum: Vec = [0, 0, 0];
  for (const p of photos) {
    const v = vec([p.longitude, p.latitude]), last = stops[stops.length - 1];
    if (last && EARTH_KM * angle(sum, v) <= radiusKm) {
      sum = [sum[0] + v[0], sum[1] + v[1], sum[2] + v[2]];
      last.photos.push(p.id);
      last.to = p.taken;
      last.at = lngLat(sum);
    } else {
      sum = v;
      stops.push({ at: [p.longitude, p.latitude], photos: [p.id], from: p.taken, to: p.taken });
    }
  }
  return stops;
}

/** The stops in the order they were visited; a place visited twice is two stops. How near photos must be to
 *  share a stop follows the size of the trip (streets for a day in a city, whole cities for a world tour), and
 *  grows until at most `max` stops are left. */
export function tripStops(photos: readonly TripPhoto[], max = MAX_STOPS): Stop[] {
  const dated = photos.filter((p) => p.taken && usable(p))
    .sort((a, b) => (a.taken < b.taken ? -1 : a.taken > b.taken ? 1 : a.id - b.id));
  if (!dated.length) return [];
  const first: LngLat = [dated[0].longitude, dated[0].latitude];
  const reach = dated.reduce((far, p) => Math.max(far, distanceKm(first, [p.longitude, p.latitude])), 0);
  let radius = Math.min(MAX_RADIUS_KM, Math.max(MIN_RADIUS_KM, reach / 50));
  let stops = group(dated, radius);
  while (stops.length > Math.max(1, max)) stops = group(dated, radius *= 1.5);
  return stops;
}

// ---- the route

/** The point a share `t` of the way along the shortest path over the globe. */
export function along(a: LngLat, b: LngLat, t: number): LngLat {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const A = vec(a), B = vec(b), w = angle(A, B), s = Math.sin(w);
  if (s < 1e-9) return a;   // the same point, or opposite ones, which have no single shortest path
  const p = Math.sin((1 - t) * w) / s, q = Math.sin(t * w) / s;
  return lngLat([A[0] * p + B[0] * q, A[1] * p + B[1] * q, A[2] * p + B[2] * q]);
}

/** The path from `a` as far as `t`, as a line for the map. Longitudes run on past 180 rather than jump to
 *  -180, which would draw a line right across a flat map. */
export function path(a: LngLat, b: LngLat, t = 1, steps = 64): LngLat[] {
  const line: LngLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const [lng, lat] = along(a, b, (t * i) / steps), last = line[line.length - 1];
    line.push([last ? lng + 360 * Math.round((last[0] - lng) / 360) : lng, lat]);
  }
  return line;
}

/** The compass direction from `a` to `b`, in degrees from north. */
export function heading(a: LngLat, b: LngLat): number {
  const d = (b[0] - a[0]) * RAD, p = a[1] * RAD, q = b[1] * RAD;
  return Math.atan2(Math.sin(d) * Math.cos(q), Math.cos(p) * Math.sin(q) - Math.sin(p) * Math.cos(q) * Math.cos(d)) / RAD;
}

// ---- the timeline

const HOLD_S = 1.6;
const MIN_LEG_S = 1.4, MAX_LEG_S = 4, LONG_LEG_KM = 8000;

export interface Leg { start: number; end: number }
/** `legs[i]` goes from stop i to stop i + 1; the map rests at a stop between two legs. In seconds. */
export interface Timeline { legs: Leg[]; duration: number }

export function timeline(stops: readonly Stop[], speed = 1): Timeline {
  const legs: Leg[] = [];
  let at = stops.length ? HOLD_S / speed : 0;
  for (let i = 1; i < stops.length; i++) {
    const far = Math.min(1, distanceKm(stops[i - 1].at, stops[i].at) / LONG_LEG_KM);
    const end = at + (MIN_LEG_S + (MAX_LEG_S - MIN_LEG_S) * Math.sqrt(far)) / speed;
    legs.push({ start: at, end });
    at = end + HOLD_S / speed;
  }
  return { legs, duration: at };
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export interface Moment {
  /** the stop the map rests at, or the one being left */
  stop: number;
  /** between two stops */
  moving: boolean;
  /** how far along the leg, 0 to 1, slow at both ends */
  progress: number;
  at: LngLat;
  heading: number;
}

/** Where the trip is after `seconds`, or null without stops. */
export function moment(stops: readonly Stop[], times: Timeline, seconds: number): Moment | null {
  if (!stops.length) return null;
  const s = Math.max(0, seconds);
  let stop = 0;
  while (stop < times.legs.length && s >= times.legs[stop].end) stop++;
  const leg = times.legs[stop], from = stops[stop].at;
  if (!leg || s <= leg.start) return { stop, moving: false, progress: 0, at: from, heading: 0 };
  const to = stops[stop + 1].at, progress = ease((s - leg.start) / (leg.end - leg.start)), at = along(from, to, progress);
  // near the end, look back along the path: there is nothing left ahead to point at
  const ahead = progress < 0.99 ? heading(at, along(from, to, progress + 0.01)) : heading(along(from, to, progress - 0.01), at);
  return { stop, moving: true, progress, at, heading: ahead };
}
