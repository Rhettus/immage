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

/** Wrap a finite longitude to the location payload's ±180 range. */
export function wrapLongitude(longitude: number): number {
  return ((longitude + 180) % 360 + 360) % 360 - 180;
}

/** Shortest absolute longitude separation, including across the dateline. */
export function longitudeDistance(a: number, b: number): number {
  return Math.abs(wrapLongitude(a - b));
}

/** A finite location suitable for a draft, or null for an invalid map read. */
export function normalizeLngLat(longitude: number, latitude: number): LngLat | null {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > 90) return null;
  return [wrapLongitude(longitude), latitude];
}

/** CSS-pixel distance used to verify that unproject/project round-trips. */
export const screenDistance = (a: LngLat, b: LngLat): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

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

// ---- an area: a circle on the globe

export interface Area { center: LngLat; km: number }
const MIN_AREA_KM = 0.02, MAX_AREA_KM = 5000;
/** A radius the map can draw: a circle over a pole has no outline on a flat map. */
export const areaRadius = (center: LngLat, km: number): number =>
  Math.max(MIN_AREA_KM, Math.min(km, MAX_AREA_KM, (90 - Math.abs(center[1])) * RAD * EARTH_KM * 0.98));
export const inArea = ({ center, km }: Area, at: LngLat): boolean => distanceKm(center, at) <= km;
/** The point on the area's edge in a direction, in degrees clockwise from north. Its longitude runs on past 180. */
export function areaEdge({ center: [lng, lat], km }: Area, bearing: number): LngLat {
  const d = km / EARTH_KM, b = bearing * RAD, p = lat * RAD;
  const q = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(b));
  const turn = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(q));
  return [lng + turn / RAD, q / RAD];
}
export const areaOutline = (area: Area, steps = 96): LngLat[] =>
  Array.from({ length: steps + 1 }, (_, i) => areaEdge(area, ((i % steps) * 360) / steps));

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

const FADE_S = 0.3;

/** How strongly a stop's photo shows, 0 to 1: it comes and goes while the map rests there, and stays at the last. */
export function photoShown(times: Timeline, m: Moment, seconds: number): number {
  if (m.moving) return 0;
  const from = m.stop ? times.legs[m.stop - 1].end : 0, to = times.legs[m.stop]?.start ?? Infinity;
  return Math.max(0, Math.min(1, (seconds - from) / FADE_S, (to - seconds) / FADE_S));
}

// ---- the camera

export interface View { center: LngLat; zoom: number }

const TILE = 512;                  // MapLibre's world is this wide at zoom 0
const FILL = 0.4;                  // of the shorter side, from the middle of the view to the farthest point
const MIN_ZOOM = -0.5, MAX_REST = 13;
const HALF = Math.PI / 2;

const middle = (points: readonly LngLat[]): LngLat => {
  const sum: Vec = [0, 0, 0];
  for (const p of points) vec(p).forEach((n, i) => { sum[i] += n; });
  return Math.hypot(...sum) < 1e-9 ? points[0] : lngLat(sum);
};

/** The view that shows every point on a map whose shorter side is `side` pixels. On the globe, points past its
 *  edge cannot be shown together: the whole globe is, then. */
export function overview(points: readonly LngLat[], side: number): View {
  if (!points.length) return { center: [0, 20], zoom: Math.max(MIN_ZOOM, zoomFor(HALF, 20, side)) };
  const center = middle(points), c = vec(center);
  const reach = points.reduce((far, p) => Math.max(far, angle(c, vec(p))), 0);
  return { center, zoom: Math.min(MAX_REST, Math.max(MIN_ZOOM, zoomFor(reach, center[1], side))) };
}

// a zoom is a scale at the map's center, where a globe is drawn 1 / cos(latitude) larger, as a flat map is
const zoomFor = (reach: number, latitude: number, side: number) =>
  Math.log2((FILL * side * 2 * Math.PI * Math.cos(Math.min(85, Math.abs(latitude)) * RAD))
            / (TILE * Math.max(1e-5, Math.sin(Math.min(HALF, reach)))));

/** The zoom at each stop and for each leg, worked out once for a trip and a size of map. */
export interface Flight { rest: number[]; leg: number[] }

export function flight(stops: readonly Stop[], side: number): Flight {
  const leg = stops.slice(1).map((s, i) => overview([stops[i].at, s.at], side).zoom);
  // close enough at a stop to see the way on: the nearest neighbor decides
  const rest = stops.map((_, i) => {
    const near = Math.max(leg[i - 1] ?? -Infinity, leg[i] ?? -Infinity);
    return Number.isFinite(near) ? Math.min(MAX_REST, Math.max(near + 1.2, Math.log2(side / 300) + 3)) : Math.log2(side / 300) + 8;
  });
  return { rest, leg };
}

/** How the map looks at a moment: it rises until both ends of the leg are in view and comes down on the next stop. */
export function camera(plan: Flight, m: Moment): { zoom: number; pitch: number } {
  const from = plan.rest[m.stop], to = plan.rest[m.stop + 1] ?? from, hump = m.moving ? Math.sin(Math.PI * m.progress) : 0;
  const rise = m.moving ? Math.max(0, (from + to) / 2 - plan.leg[m.stop]) : 0;
  return { zoom: from + (to - from) * m.progress - rise * hump, pitch: 40 - 30 * hump };
}
