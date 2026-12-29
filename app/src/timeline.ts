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

// each photo's day, "YYYY:MM:DD" or "" without one, never getting newer down the
// newest-first list: a derived file sits beside its source whatever its own date
// is (library.ts newestFirst), and takes the date of its neighbors here
export function timelineDays(images: readonly Known[]): string[] {
  const days: string[] = new Array(images.length);
  let last = "";
  for (let i = 0; i < images.length; i++) {
    const taken = takenAt(images[i]);
    let day = DATED.test(taken) ? taken.slice(0, 10) : "";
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

export const dayDate = (day: string) => new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)));

// how much of "YYYY:MM:DD" names a year, a month or a day
export type Precision = 4 | 7 | 10;
export type Run = { day: string; start: number; count: number };

// the photos in a row that share a year, a month or a day; `day` is the first's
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
const DAY_ROOM = 4;    // pixels a day needs, on average, to be pointed at

// what the strip names for a span of dates: years with a dot a month, months
// with a dot a day, or days
export function timelineScale(days: readonly string[]): { label: Precision; dot: Precision } {
  let first = "", last = "";
  for (const day of days) if (day) { first ||= day; last = day; }
  const span = first ? (dayDate(first).getTime() - dayDate(last).getTime()) / DAY : 0;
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

export type TimelineMarks = { labels: Mark[]; dots: Mark[]; steps: Run[]; label: Precision; tag: Precision };

export function timelineMarks(days: readonly string[], yOf: (index: number) => number, room: number): TimelineMarks {
  const scale = timelineScale(days);
  const byDay = runs(days, 10);
  const tag = tagPrecision(byDay.length, room);
  return {
    labels: spaced(runs(days, scale.label).filter((r) => r.day), yOf, LABEL_GAP),
    dots: spaced(scale.dot === 10 ? byDay : runs(days, scale.dot), yOf, DOT_GAP),
    steps: tag === 10 ? byDay : runs(days, tag), label: scale.label, tag,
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
