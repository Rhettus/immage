// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the arithmetic of Find's range sliders (RangeSlider.tsx) and of their
// matching (filter.ts). A bound of 0 is open. The track is logarithmic over
// the recorded values, sorted, and the thumbs snap to them

export type RangeKind = "iso" | "aperture" | "focal" | "shutter" | "megapixels";
export type Range = { min: number; max: number };
export type Side = keyof Range;

// a value as displayed, which is what a range compares. search_filters.rs,
// mirror_query.rs and the Accelerator round the same way
export function roundAs(kind: RangeKind, v: number): number {
  if (kind === "iso" || kind === "focal") return Math.floor(v + 0.5);
  if (kind === "shutter" && v < 0.3) return 1 / Math.floor(1 / v + 0.5);
  return Math.floor(v * 10 + 0.5) / 10;
}

// bounds are inclusive; a value not recorded fails a range that is on
export function inRange(kind: RangeKind, value: number, min: number, max: number): boolean {
  if (!min && !max) return true;
  if (!(value > 0) || !Number.isFinite(value)) return false;
  const v = roundAs(kind, value);
  // a shutter speed is a fraction, recorded more or less exactly
  const slack = kind === "shutter" ? 1e-6 : 0;
  return (!min || v >= min * (1 - slack)) && (!max || v <= max * (1 + slack));
}

// what a person types or a value list writes: "24,2 MP", "f/2.8", "1/250",
// "0.5s". null when it is not a positive number
export function parseValue(text: string): number | null {
  const s = text.trim().toLowerCase().replace(/^(iso|f\s*\/?)\s*/, "").replace(/\s*(mm|mp|sec|s|")$/, "").replace(/,/g, ".");
  const m = /^(\d+(?:\.\d*)?|\.\d+)(?:\s*\/\s*(\d+(?:\.\d*)?|\.\d+))?$/.exec(s);
  if (!m) return null;
  const v = m[2] === undefined ? Number(m[1]) : Number(m[1]) / Number(m[2]);
  return v > 0 && Number.isFinite(v) ? v : null;
}

// an ISO may be typed with its thousands grouped: "12,800"
export const parseIso = (text: string) =>
  parseValue(/^\s*\d{1,3}([.,]\d{3})+\s*$/.test(text) ? text.replace(/[.,]/g, "") : text);

// the two boxes committed together: empty stays open, the wrong way round swaps
export const ordered = (min: number, max: number): Range =>
  min && max && min > max ? { min: max, max: min } : { min, max };

// the recorded values of a value list, lowest first
export const scaleOf = (labels: string[]) =>
  [...new Set(labels.map(parseValue).filter((v): v is number => v !== null))].sort((a, b) => a - b);

// where a thumb is drawn, 0 to 1; a bound outside the recorded values is
// drawn at the end, and keeps its value
export function position(values: number[], side: Side, bound: number): number {
  const end = side === "min" ? 0 : 1;
  if (!bound || !values.length) return end;
  const lo = values[0], hi = values[values.length - 1];
  if (!(hi > lo)) return bound < lo ? 0 : bound > lo ? 1 : end;
  return Math.min(1, Math.max(0, Math.log(bound / lo) / Math.log(hi / lo)));
}

// thumbs may meet but not cross
function withBound(r: Range, side: Side, value: number): Range {
  if (side === "min") return { min: value && r.max && value > r.max ? r.max : value, max: r.max };
  return { min: r.min, max: value && value < r.min ? r.min : value };
}

// the far end of each thumb is open
const boundAt = (values: number[], side: Side, i: number) =>
  i === (side === "min" ? 0 : values.length - 1) ? 0 : values[i];

// a thumb dragged to `at` (0 to 1) snaps to the nearest recorded value
export function dragged(values: number[], r: Range, side: Side, at: number): Range {
  if (!values.length) return r;
  const lo = values[0], hi = values[values.length - 1];
  // the values' own places; one value alone sits at both ends
  const place = (i: number) => values.length === 1 ? 0.5 : Math.log(values[i] / lo) / Math.log(hi / lo);
  let best = 0;
  for (let i = 1; i < values.length; i++) if (Math.abs(place(i) - at) < Math.abs(place(best) - at)) best = i;
  return withBound(r, side, boundAt(values, side, best));
}

// an arrow key: to the neighbouring recorded value
export function stepped(values: number[], r: Range, side: Side, dir: 1 | -1): Range {
  const n = values.length;
  if (!n) return r;
  const now = r[side] || (side === "min" ? values[0] : values[n - 1]);
  // from outside the recorded values, start at the end it is drawn at
  const from = dir > 0 ? (side === "min" ? Math.max(now, values[0]) : now) : (side === "max" ? Math.min(now, values[n - 1]) : now);
  const i = dir > 0 ? values.findIndex((v) => v > from) : values.reduce((found, v, k) => v < from ? k : found, -1);
  if (i < 0) {
    // past the last value: the open end stays open, a stored bound stays
    return (dir > 0) === (side === "max") ? withBound(r, side, 0) : r;
  }
  return withBound(r, side, boundAt(values, side, i));
}

// Home and End
export function toEnd(values: number[], r: Range, side: Side, end: "first" | "last"): Range {
  if (!values.length) return r;
  return withBound(r, side, boundAt(values, side, end === "first" ? 0 : values.length - 1));
}

// the thumb a press at `at` takes; null while two thumbs lie together and the
// press is on them, until the pointer moves
export function nearer(low: number, high: number, at: number): Side | null {
  const a = Math.abs(at - low), b = Math.abs(at - high);
  if (a < b) return "min";
  if (b < a) return "max";
  return at < low ? "min" : at > high ? "max" : null;
}
