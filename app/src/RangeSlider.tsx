// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Find's range slider: two thumbs on one logarithmic track over the recorded
// values, and a box to type each bound in. A bound of 0 is open (rangeModel.ts)
import { useRef, useState } from "react";
import { t } from "./i18n";
import { dragged, nearer, ordered, position, stepped, toEnd, type Range, type Side } from "./rangeModel";

const SIDES: Side[] = ["min", "max"];

export function RangeSlider({ name, values, min, max, onChange, parse, format }: Range & {
  name: string;                          // the setting, for the thumbs' and boxes' labels
  values: number[];                      // recorded, lowest first
  onChange: (next: Range, now: boolean) => void;   // `now`: false while dragging
  parse: (text: string) => number | null;
  format: (v: number) => string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const thumbs = { min: useRef<HTMLDivElement>(null), max: useRef<HTMLDivElement>(null) };
  // the drag in hand: which thumb (none while two lie together), where it
  // started and the last range it made
  const drag = useRef<{ side: Side | null; x: number; moved: boolean; range: Range } | null>(null);
  const range = { min, max };
  const places = { min: position(values, "min", min), max: position(values, "max", max) };

  const rtl = () => getComputedStyle(track.current!).direction === "rtl";
  const at = (x: number) => {
    const box = track.current!.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (x - box.left) / (box.width || 1)));
    return rtl() ? 1 - p : p;
  };
  const move = (x: number) => {
    const d = drag.current!;
    const p = at(x);
    d.side ??= nearer(places.min, places.max, p);
    if (!d.side) return;
    thumbs[d.side].current?.focus({ preventScroll: true });
    const next = dragged(values, d.range, d.side, p);
    d.moved = true;
    if (next.min === d.range.min && next.max === d.range.max) return;
    d.range = next;
    onChange(next, false);
  };
  const release = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) onChange(d.range, true);
  };
  const press = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const side = nearer(places.min, places.max, at(e.clientX));
    drag.current = { side, x: e.clientX, moved: false, range };
    const on = (e.target as HTMLElement).getAttribute("role") === "slider";
    // a pressed thumb keeps the pointer itself: captured by the track, its
    // double click would go to the track
    (on ? e.target as HTMLElement : e.currentTarget).setPointerCapture(e.pointerId);
    if (side) thumbs[side].current?.focus({ preventScroll: true });
    // a press on the track brings the nearer thumb there; a press on a thumb
    // alone moves nothing, so a stored value off the scale stays
    if (!on) move(e.clientX);
  };
  const key = (side: Side) => (e: React.KeyboardEvent) => {
    const forward = getComputedStyle(e.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    const next = e.code === "Home" ? toEnd(values, range, side, "first")
      : e.code === "End" ? toEnd(values, range, side, "last")
      : e.code === "ArrowUp" || e.code === forward ? stepped(values, range, side, 1)
      : e.code === "ArrowDown" || e.code === "ArrowLeft" || e.code === "ArrowRight" ? stepped(values, range, side, -1)
      : null;
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    if (next.min !== min || next.max !== max) onChange(next, true);
  };
  const thumbLabel = (side: Side) => side === "min" ? t("library.find.rangeMin", { name }) : t("library.find.rangeMax", { name });
  const scale = values.length ? [values[0], values[values.length - 1]] : [0, 0];

  return (
    <div className="range-slider">
      <div className="range-track" ref={track} onPointerDown={press}
           onPointerMove={(e) => { if (drag.current && (drag.current.moved || Math.abs(e.clientX - drag.current.x) > 2)) move(e.clientX); }}
           onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
        <span className="range-fill" aria-hidden="true"
              style={{ insetInlineStart: `${places.min * 100}%`, inlineSize: `${Math.max(0, places.max - places.min) * 100}%` }} />
        {SIDES.map((side) => (
          <div key={side} ref={thumbs[side]} className="range-thumb" role="slider" tabIndex={0} data-side={side}
               aria-label={thumbLabel(side)} aria-valuemin={scale[0]} aria-valuemax={scale[1]}
               aria-valuenow={range[side] || scale[side === "min" ? 0 : 1]}
               aria-valuetext={range[side] ? format(range[side]) : t("library.filters.any")}
               style={{ insetInlineStart: `${places[side] * 100}%` }}
               onKeyDown={key(side)} onDoubleClick={() => { if (range[side]) onChange({ ...range, [side]: 0 }, true); }} />
        ))}
      </div>
      <div className="range-boxes">
        <Bound label={thumbLabel("min")} value={min} parse={parse} format={format}
               onCommit={(v) => onChange(ordered(v, max), true)} />
        <span aria-hidden="true">–</span>
        <Bound label={thumbLabel("max")} value={max} parse={parse} format={format}
               onCommit={(v) => onChange(ordered(min, v), true)} />
      </div>
    </div>
  );
}

// a typed bound, committed on Enter or on leaving; empty is open, and what
// cannot be read goes back to what it was
function Bound({ label, value, parse, format, onCommit }: {
  label: string; value: number; parse: (text: string) => number | null; format: (v: number) => string;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const next = draft.trim() ? parse(draft) : 0;
    if (next !== null && next !== value) onCommit(next);
  };
  return (
    <input className="field" type="text" inputMode="decimal" aria-label={label} placeholder={t("library.filters.any")}
           spellCheck={false} value={draft ?? (value ? format(value) : "")}
           onChange={(e) => setDraft(e.target.value)} onBlur={commit}
           onKeyDown={(e) => {
             if (e.code !== "Enter" && e.code !== "NumpadEnter") return;
             e.preventDefault();
             e.stopPropagation();
             commit();
           }} />
  );
}
