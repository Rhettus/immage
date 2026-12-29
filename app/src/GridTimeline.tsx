// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the timeline at the grid's edge, in its scrollbar's place: the dates of the
// photos in the grid, to point at, click or drag to (timeline.ts has the math)
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatDate, formatNumber, t } from "./i18n";
import type { ImageEntry, Known } from "./library";
import { dayDate, runAt, timelineDays, timelineMarks, type GridPlace, type Precision } from "./timeline";

const EDGE = 14;       // above the first mark and below the last
const REST = 900;      // ms the date stays after a scroll

const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
const DAY: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };
const NAMES: Record<"label" | "tag", Record<Precision, Intl.DateTimeFormatOptions>> = {
  label: { 4: { year: "numeric" }, 7: { month: "short" }, 10: { month: "short", day: "numeric" }, 13: TIME, 16: TIME },
  tag: { 4: { year: "numeric" }, 7: { month: "short", year: "numeric" }, 10: DAY, 13: DAY, 16: DAY },
};
const name = (day: string, kind: "label" | "tag", precision: Precision) =>
  day ? formatDate(dayDate(day), { ...NAMES[kind][precision], timeZone: "UTC" }) : t("library.timeline.noDate");

export function GridTimeline({ images, scroller, place, layout }: {
  images: (ImageEntry | Known)[];
  scroller: React.RefObject<HTMLDivElement | null>;
  // where the photos are in the grid as it is laid out now
  place: React.RefObject<(root: HTMLElement) => GridPlace>;
  layout: unknown;                // changes when the rows do, beyond the grid's own size
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scroll, setScroll] = useState(0);         // how far down the grid is, 0 to 1
  const [pointed, setPointed] = useState<number | null>(null);
  const [passing, setPassing] = useState(false);   // the grid is being scrolled: its date shows
  const drag = useRef(false);
  const quiet = useRef(0);

  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const read = () => {
      const max = root.scrollHeight - root.clientHeight;
      setScroll(max > 0 ? Math.min(1, root.scrollTop / max) : 0);
    };
    const measure = () => {
      setSize((s) => s.width === root.clientWidth && s.height === root.clientHeight ? s
        : { width: root.clientWidth, height: root.clientHeight });
      read();
    };
    const onScroll = () => {
      read();
      setPassing(true);
      window.clearTimeout(quiet.current);
      quiet.current = window.setTimeout(() => setPassing(false), REST);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => { ro.disconnect(); root.removeEventListener("scroll", onScroll); window.clearTimeout(quiet.current); };
  }, []);

  const room = Math.max(1, size.height - EDGE * 2);
  const days = useMemo(() => timelineDays(images), [images]);
  const grid = useMemo(() => scroller.current && size.height ? place.current(scroller.current) : null,
                       [images.length, size, layout]);
  const marks = useMemo(() => grid && timelineMarks(days, (i) => EDGE + grid.yOf(i) / grid.total * room, room),
                        [days, grid, room]);
  // the rows changed under a grid that did not scroll
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const max = root.scrollHeight - root.clientHeight;
    setScroll(max > 0 ? Math.min(1, root.scrollTop / max) : 0);
  }, [grid]);

  const stepAt = (at: number) => runAt(marks!.steps, Math.min(images.length - 1, grid!.indexAt(at * grid!.total)));
  const goTo = (at: number) => {
    const root = scroller.current;
    if (root) root.scrollTop = at * (root.scrollHeight - root.clientHeight);
  };
  const pointAt = (e: React.PointerEvent) => {
    const top = strip.current!.getBoundingClientRect().top;
    const at = Math.max(0, Math.min(1, (e.clientY - top - EDGE) / room));
    setPointed(at);
    if (drag.current) goTo(at);
  };
  const release = () => { drag.current = false; };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!marks || !grid || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const at = stepAt(scroll), last = marks.steps.length - 1;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: last }[e.code];
    if (to === undefined) return;
    // the grid's own arrow keys move its selection (App.tsx)
    e.preventDefault();
    e.stopPropagation();
    // End first: with a single date, the first step is also the last
    if (e.code === "End" || to > last) return goTo(1);
    if (to <= 0) return goTo(0);
    // half a photo in, so rounding the scroll cannot land on the step before
    const start = marks.steps[to].start;
    const next = start + 1 < images.length ? grid.yOf(start + 1) : grid.total;
    goTo((grid.yOf(start) + next) / 2 / grid.total);
  };

  const shown = pointed ?? (passing ? scroll : null);
  const step = marks?.steps.length && shown !== null ? marks.steps[stepAt(shown)] : null;
  const current = marks?.steps.length ? marks.steps[stepAt(scroll)] : null;
  // the label and the dot the date shown belongs to
  const lit = (list: { run: { day: string; start: number }; precision?: Precision }[]) => {
    if (!step) return -1;
    let k = -1;
    for (let i = 0; i < list.length && list[i].run.start <= step.start; i++) k = i;
    const precision = list[k]?.precision;
    return k >= 0 && (!precision || list[k].run.day.slice(0, precision) === step.day.slice(0, precision)) ? k : -1;
  };
  const labelLit = marks ? lit(marks.labels) : -1, dotLit = marks ? lit(marks.dots) : -1;
  const tagY = shown === null ? 0 : EDGE + shown * room;

  return <div className="grid-timeline" ref={strip} role="slider" tabIndex={0} aria-orientation="vertical"
              aria-label={t("library.timeline.name")} aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={Math.round(scroll * 100)}
              aria-valuetext={current && marks ? name(current.day, "tag", marks.tag) : undefined}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                drag.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                pointAt(e);
              }}
              onPointerEnter={pointAt} onPointerMove={pointAt}
              onPointerLeave={() => { if (!drag.current) setPointed(null); }}
              onPointerUp={release} onPointerCancel={() => { release(); setPointed(null); }}
              onLostPointerCapture={(e) => { release(); if (!e.currentTarget.matches(":hover")) setPointed(null); }}
              onWheel={(e) => { if (!e.ctrlKey && !e.metaKey && scroller.current) scroller.current.scrollTop += e.deltaY; }}
              onKeyDown={onKeyDown}>
    {marks?.dots.map((m, i) => <span key={m.run.start} className={`grid-timeline-dot${i === dotLit ? " lit" : ""}`} style={{ top: m.y }} />)}
    {marks?.labels.map((m, i) => <span key={m.run.start} className={`grid-timeline-label${i === labelLit ? " lit" : ""}`} style={{ top: m.y }}>
      {name(m.run.day, "label", m.precision)}</span>)}
    {marks && <span className="grid-timeline-now" style={{ top: EDGE + scroll * room }} />}
    {step && marks && <span className={`grid-timeline-tag${tagY < 56 ? " below" : ""}`} style={{ top: tagY }}>
      {name(step.day, "tag", marks.tag)}
      <small>{t("app.title.photos", { n: step.count, count: formatNumber(step.count) })}</small>
    </span>}
  </div>;
}
