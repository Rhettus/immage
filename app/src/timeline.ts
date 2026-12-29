// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the grid's timeline without its drawing (GridTimeline.tsx): which dates the
// strip marks, and how a place on the strip and a photo in the grid match.
//
// a photo's place on the strip is its place in the grid's content, so a busy
// month is taller. pointing at a fraction f of the strip scrolls the grid to f
// of its range, which puts the content at f of its height f of the way down
// the view: the photo pointed at is always in view
import { cellStart, type FilmGeometry } from "./filmWindow";
import { findRowAtY, type JustifiedLayout } from "./justifiedLayout";
import { isDerived, takenAt, type Known } from "./library";

// ---- dates

const DATED = /^[12]\d{3}:(0[1-9]|1[0-2]):(0[1-9]|[12]\d|3[01])/;

const TIMED = /^.{10} ([01]\d|2[0-3]):[0-5]\d/;

// each photo's date to the minute, "YYYY:MM:DD HH:MM", "YYYY:MM:DD" without a time or "" without a date, never getting newer down the
// newest-first list: a derived file sits beside its source whatever its own date
// is (library.ts newestFirst), and takes the date of its neighbors here
export function timelineDays(images: readonly Known[]): string[] {
  const days: string[] = new Array(images.length);
  let last = "";
  for (let i = 0; i < images.length; i++) {
    const taken = takenAt(images[i]);
    let day = DATED.test(taken) ? taken.slice(0, TIMED.test(taken) ? 16 : 10) : "";
    if (day && last && day > last && isDerived(images[i])) day = last;
    if (day) last = day;
    days[i] = day;
  }
  let next = "";
  for (let i = days.length - 1; i >= 0; i--) {
    if (!days[i]) continue;
    if (days[i] < next) days[i] = next;
    next = days[i];
  }
  return days;
}

export const dayDate = (day: string) =>
  new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), +day.slice(11, 13), +day.slice(14, 16)));

// how much of "YYYY:MM:DD HH:MM" names a year, a month, a day, an hour or a minute
export type Precision = 4 | 7 | 10 | 13 | 16;
const PRECISIONS: readonly Precision[] = [4, 7, 10, 13, 16];
export type Run = { day: string; start: number; count: number };

// the photos in a row that share a year, a month, a day or a time; `day` is the first's
export function runs(days: readonly string[], precision: Precision): Run[] {
  const out: Run[] = [];
  let key: string | null = null;
  for (let i = 0; i < days.length; i++) {
    const k = days[i].slice(0, precision);
    if (k === key) out[out.length - 1].count++;
    else { out.push({ day: days[i], start: i, count: 1 }); key = k; }
  }
  return out;
}

// the run a photo is in
export function runAt(list: readonly Run[], index: number): number {
  let low = 0, high = list.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (list[mid].start <= index) low = mid; else high = mid - 1;
  }
  return low;
}

const DAY = 86_400_000;
const LABEL_GAP = 16;  // pixels between labels, or the later one is left out
const DOT_GAP = 8;
const LABEL_FILL = 36; // pixels a finer date keeps from the labels around it: only long stretches get one
const DOT_FILL = 16;
const DAY_ROOM = 4;    // pixels a day needs, on average, to be pointed at

// what the strip names first for a span of dates: years with a dot a month, months
// with a dot a day, or days
export function timelineScale(days: readonly string[]): { label: Precision; dot: Precision } {
  let first = "", last = "";
  for (const day of days) if (day) { first ||= day; last = day; }
  const span = first ? (dayDate(first.slice(0, 10)).getTime() - dayDate(last.slice(0, 10)).getTime()) / DAY : 0;
  return span > 548 ? { label: 4, dot: 7 } : span > 45 ? { label: 7, dot: 10 } : { label: 10, dot: 10 };
}

// the tag names the day once the days have room on the strip, else the month
export const tagPrecision = (dayCount: number, room: number): Precision => dayCount && room / dayCount >= DAY_ROOM ? 10 : 7;

export type Mark = { y: number; run: Run };

// the runs whose mark fits: none closer than `gap` to the one before it
export function spaced(list: readonly Run[], yOf: (index: number) => number, gap: number): Mark[] {
  const out: Mark[] = [];
  let last = -Infinity;
  for (const run of list) {
    const y = yOf(run.start);
    if (y - last < gap) continue;
    out.push({ y, run });
    last = y;
  }
  return out;
}

// `marks` with the runs of `list` that stand at least `gap` from the marks on both sides, or from the strip's end
export function filled(marks: readonly Mark[], list: readonly Run[], yOf: (index: number) => number, gap: number, bottom: number): Mark[] {
  const out: Mark[] = [];
  let next = 0, last = -Infinity;
  for (const run of list) {
    const y = yOf(run.start);
    for (; next < marks.length && marks[next].y <= y; next++) { out.push(marks[next]); last = marks[next].y; }
    if (y - last < gap || (marks[next]?.y ?? bottom) - y < gap) continue;
    out.push({ y, run });
    last = y;
  }
  return out.concat(marks.slice(next));
}

export type Label = Mark & { precision: Precision };  // how much of its date the label names
export type TimelineMarks = { labels: Label[]; dots: Mark[]; steps: Run[]; tag: Precision };

export function timelineMarks(days: readonly string[], yOf: (index: number) => number, room: number): TimelineMarks {
  const scale = timelineScale(days);
  const byDay = runs(days, 10);
  const tag = tagPrecision(byDay.length, room);
  let labels = spaced(runs(days, scale.label).filter((r) => r.day), yOf, LABEL_GAP);
  let dots = spaced(scale.dot === 10 ? byDay : runs(days, scale.dot), yOf, DOT_GAP);
  // most of a folder can be from one month, or one day: a long stretch without
  // a mark is filled with months, then days, then times
  const bottom = yOf(0) + room;
  const open = (marks: readonly Mark[], gap: number) =>
    marks.some((m, i) => (marks[i + 1]?.y ?? bottom) - m.y >= gap * 2);
  for (const precision of PRECISIONS) {
    if (precision <= scale.label) continue;
    const fillLabels = open(labels, LABEL_FILL), fillDots = precision > scale.dot && open(dots, DOT_FILL);
    if (!fillLabels && !fillDots) continue;
    // a date without a time has no hour to name
    const finer = (precision === 10 ? byDay : runs(days, precision)).filter((r) => r.day.length >= precision);
    if (fillLabels) labels = filled(labels, finer, yOf, LABEL_FILL, bottom);
    if (fillDots) dots = filled(dots, finer, yOf, DOT_FILL, bottom);
  }
  return {
    // a label names what changed since the one above it: the day, not the hour, where a day begins
    labels: labels.map((m, i) => ({ ...m, precision: PRECISIONS.find((p) => p >= scale.label
      && (i ? m.run.day.slice(0, p) !== labels[i - 1].run.day.slice(0, p) : true)) ?? scale.label })),
    dots, steps: tag === 10 ? byDay : runs(days, tag), tag,
  };
}

// ---- places

export type GridPlace = {
  total: number;                    // the content's height
  yOf: (index: number) => number;   // down the content, a row's photos sharing its height in order
  indexAt: (y: number) => number;   // the photo at a height; its inverse
};

export function fixedPlace(g: FilmGeometry, count: number): GridPlace {
  const lines = Math.ceil(count / g.cols);
  return {
    total: Math.max(1, g.pad * 2 + lines * g.step - g.gap),
    yOf: (index) => cellStart(g, index) + (index % g.cols) / g.cols * g.step,
    indexAt: (y) => {
      const line = Math.max(0, Math.min(lines - 1, Math.floor((y - g.pad) / g.step)));
      const across = Math.max(0, Math.min(g.cols - 1, Math.floor(((y - g.pad) / g.step - line) * g.cols + 1e-6)));
      return Math.max(0, Math.min(count - 1, line * g.cols + across));
    },
  };
}

export function justifiedPlace(l: JustifiedLayout, pad: number): GridPlace {
  const step = (row: number) => l.rowHeights[row] + l.gapY;
  return {
    total: Math.max(1, pad * 2 + l.contentHeight),
    yOf: (index) => {
      const row = l.rowByIndex[index];
      return pad + l.rowTops[row] + (index - l.rowStarts[row]) / l.rowCounts[row] * step(row);
    },
    indexAt: (y) => {
      let row = findRowAtY(l, y - pad);
      if (row < 0) return 0;
      // the gap under a row is that row's
      if (row > 0 && y - pad < l.rowTops[row]) row--;
      const across = Math.floor((y - pad - l.rowTops[row]) / step(row) * l.rowCounts[row] + 1e-6);
      return l.rowStarts[row] + Math.max(0, Math.min(l.rowCounts[row] - 1, across));
    },
  };
}
