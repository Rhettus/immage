// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { labToSrgb } from "./colorchecker";
import { formatNumber, t } from "./i18n";

type Filter = { a: number; b: number; size: number };

const LAB_HALF_WIDTH = 128;
const GRID = 8;
const GRAPH_SIZE = 256;
const CELL = GRAPH_SIZE / GRID;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const axis = (value: number) => clamp(value, -LAB_HALF_WIDTH, LAB_HALF_WIDTH);
const radius = (value: number) => clamp(value, 0.5, 3);

let nextGesture = 0;

export function MonochromeFilter({ values, defaults, disabled, onChange }: {
  values: Filter;
  defaults: Filter;
  disabled: boolean;
  onChange: (edit: Partial<Filter>, gesture?: number) => void;
}) {
  const graph = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; gesture: number } | null>(null);
  const { a, b, size } = values;

  useEffect(() => {
    const element = graph.current;
    if (!element || disabled) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      const next = radius(size - Math.sign(event.deltaY) * 0.1);
      if (next !== size) onChange({ size: next }, drag.current?.gesture);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [disabled, size, onChange]);

  const pick = (event: PointerEvent<HTMLDivElement>, gesture: number) => {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    onChange({
      a: axis((2 * (event.clientX - left) / width - 1) * LAB_HALF_WIDTH),
      b: axis((1 - 2 * (event.clientY - top) / height) * LAB_HALF_WIDTH),
    }, gesture);
  };

  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  };

  const adjust = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? 10 : 1;
    let edit: Partial<Filter>;
    switch (event.code) {
      case "ArrowLeft": edit = { a: axis(a - step) }; break;
      case "ArrowRight": edit = { a: axis(a + step) }; break;
      case "ArrowDown": edit = { b: axis(b - step) }; break;
      case "ArrowUp": edit = { b: axis(b + step) }; break;
      case "PageDown": edit = { size: radius(size - 0.1) }; break;
      case "PageUp": edit = { size: radius(size + 0.1) }; break;
      case "Home": edit = defaults; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    onChange(edit);
  };

  const help = t("fields.monochrome.filterHelp");
  const format = (value: number) => formatNumber(value, { maximumFractionDigits: 2 });
  const readout = t("fields.monochrome.filterValue", { a: format(a), b: format(b), size: format(size) });

  return (
    <div ref={graph} className={`point-curve${disabled ? " disabled" : ""}`}
         style={{ width: "100%", maxWidth: GRAPH_SIZE, marginInline: "auto", background: "var(--panel)" }}
         role="group" tabIndex={disabled ? undefined : 0} aria-disabled={disabled}
         aria-label={`${t("fields.monochrome.filter")} · ${readout}`}
         aria-description={help} title={help}
         onKeyDown={adjust}
         onPointerDown={(event) => {
           if (disabled || event.button !== 0 || drag.current || event.detail > 1) return;
           const gesture = ++nextGesture;
           event.currentTarget.setPointerCapture(event.pointerId);
           drag.current = { pointer: event.pointerId, gesture };
           pick(event, gesture);
         }}
         onPointerMove={(event) => {
           const active = drag.current;
           if (!disabled && active?.pointer === event.pointerId) pick(event, active.gesture);
         }}
         onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
         onDoubleClick={() => { if (!disabled) onChange(defaults); }}>
      <svg viewBox={`0 0 ${GRAPH_SIZE} ${GRAPH_SIZE}`} aria-hidden="true"
           style={{ display: "block", width: "100%" }}>
        {Array.from({ length: GRID * GRID }, (_, index) => {
          const x = index % GRID;
          const y = Math.floor(index / GRID);
          const cellA = (2 * x / (GRID - 1) - 1) * LAB_HALF_WIDTH;
          const cellB = (1 - 2 * y / (GRID - 1)) * LAB_HALF_WIDTH;
          // darktable's graph exaggerates the filter by squaring its lightness multiplier.
          const distance = ((cellA - a) ** 2 + (cellB - b) ** 2) / (40 * size) ** 2;
          const L = 53.390011 * Math.exp(-2 * Math.min(distance, 1));
          const rgb = labToSrgb(L, cellA, cellB).map((value) => Math.round(clamp(value, 0, 1) * 255));
          return <rect key={index} x={x * CELL} y={y * CELL} width={CELL - 1} height={CELL - 1}
                       fill={`rgb(${rgb.join(",")})`} />;
        })}
        <circle cx={(a + LAB_HALF_WIDTH) * GRAPH_SIZE / (2 * LAB_HALF_WIDTH)}
                cy={(LAB_HALF_WIDTH - b) * GRAPH_SIZE / (2 * LAB_HALF_WIDTH)}
                r={GRAPH_SIZE * 0.22 * size} fill="none" stroke="var(--text)"
                strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}
