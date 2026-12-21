// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Color correction's shadow/highlight AB drag grid (colorcorrection.c):
// an 8x8 Lab chromaticity grid with a dark handle for shadows (loa, lob) and
// a light handle for highlights (hia, hib). Wheel adjusts saturation.
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import {
  CC_GRID,
  CC_STEP,
  ccCells,
  ccToSvg,
  clampCC,
  clampSaturation,
  nearestCCHandle,
  svgToCC,
  type ColorCorrectionHandle,
  type ColorCorrectionValues,
} from "./colorcorrection";
import { formatNumber, t } from "./i18n";

const GRAPH_SIZE = 256;
const INSET = 5;
const INNER = GRAPH_SIZE - 2 * INSET;
const CELL = INNER / CC_GRID;

let nextGesture = 0;

export function ColorCorrectionGrid({ values, defaults, disabled, onChange }: {
  values: ColorCorrectionValues;
  defaults: ColorCorrectionValues;
  disabled: boolean;
  onChange: (edit: Partial<ColorCorrectionValues>, gesture?: number) => void;
}) {
  const graph = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ pointer: number; handle: 1 | 2; gesture: number } | null>(null);
  const [hovered, setHovered] = useState<ColorCorrectionHandle>(0);
  const [focused, setFocused] = useState<ColorCorrectionHandle>(0);

  const cells = useMemo(() => ccCells(values.saturation), [values.saturation]);

  useEffect(() => {
    const element = graph.current;
    if (!element || disabled) return;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      const next = clampSaturation(values.saturation - Math.sign(event.deltaY) * 0.1);
      if (next !== values.saturation) onChange({ saturation: next }, drag.current?.gesture);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [disabled, values.saturation, onChange]);

  const toCoords = (event: { clientX: number; clientY: number }): [number, number] => {
    const rect = svg.current!.getBoundingClientRect();
    const px = ((event.clientX - rect.left) * GRAPH_SIZE) / rect.width;
    const py = ((event.clientY - rect.top) * GRAPH_SIZE) / rect.height;
    return svgToCC(px, py, GRAPH_SIZE, INSET);
  };

  const applyHandle = (handle: 1 | 2, a: number, b: number, gesture?: number) => {
    if (handle === 1) onChange({ loa: a, lob: b }, gesture);
    else onChange({ hia: a, hib: b }, gesture);
  };

  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  };

  const handleKey = (handle: 1 | 2) => (event: KeyboardEvent<SVGCircleElement>) => {
    if (disabled || event.altKey) return;
    if (event.code === "Home" || event.code === "Delete" || event.code === "Backspace") {
      event.preventDefault();
      event.stopPropagation();
      applyHandle(handle, handle === 1 ? defaults.loa : defaults.hia, handle === 1 ? defaults.lob : defaults.hib);
      return;
    }
    const mult = event.shiftKey ? 10 : event.ctrlKey || event.metaKey ? 0.1 : 1;
    const step = CC_STEP * mult;
    let dx = 0, dy = 0;
    if (event.code === "ArrowLeft") dx = -step;
    else if (event.code === "ArrowRight") dx = step;
    else if (event.code === "ArrowDown") dy = -step;
    else if (event.code === "ArrowUp") dy = step;
    else return;
    event.preventDefault();
    event.stopPropagation();
    const a = handle === 1 ? values.loa : values.hia;
    const b = handle === 1 ? values.lob : values.hib;
    applyHandle(handle, clampCC(a + dx), clampCC(b + dy));
  };

  const [loX, loY] = ccToSvg(values.loa, values.lob, GRAPH_SIZE, INSET);
  const [hiX, hiY] = ccToSvg(values.hia, values.hib, GRAPH_SIZE, INSET);
  const active = drag.current?.handle ?? (hovered || focused);
  const help = t("darktable.drag.the.line.for.split.toning.bright.means.highlights.dark.means.1873b661f5");
  const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });

  return (
    <div
      ref={graph}
      className={`point-curve cc-grid${disabled ? " disabled" : ""}`}
      role="group"
      aria-label={t("fields.colorcorrection.grid")}
      aria-disabled={disabled}
      title={help}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0 || drag.current || event.detail > 1) return;
        const [ma, mb] = toCoords(event);
        const handle = nearestCCHandle(ma, mb, values);
        if (handle === 0) return;
        const gesture = ++nextGesture;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, handle, gesture };
        setHovered(handle);
        applyHandle(handle, ma, mb, gesture);
      }}
      onPointerMove={(event) => {
        if (disabled) return;
        const [ma, mb] = toCoords(event);
        if (drag.current?.pointer === event.pointerId) {
          applyHandle(drag.current.handle, ma, mb, drag.current.gesture);
          return;
        }
        setHovered(nearestCCHandle(ma, mb, values));
      }}
      onPointerLeave={() => { if (!drag.current) setHovered(0); }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={(event) => {
        if (disabled) return;
        const [ma, mb] = toCoords(event);
        const handle = nearestCCHandle(ma, mb, values);
        if (handle === 1) onChange({ loa: defaults.loa, lob: defaults.lob });
        else if (handle === 2) onChange({ hia: defaults.hia, hib: defaults.hib });
        else onChange(defaults);
      }}
    >
      <svg ref={svg} viewBox={`0 0 ${GRAPH_SIZE} ${GRAPH_SIZE}`} className="cc-svg">
        <rect x={0} y={0} width={GRAPH_SIZE} height={GRAPH_SIZE} className="cc-frame" />
        {cells.map((fill, index) => {
          const col = index % CC_GRID;
          const row = Math.floor(index / CC_GRID);
          return (
            <rect
              key={index}
              x={INSET + col * CELL}
              y={INSET + row * CELL}
              width={CELL - 1}
              height={CELL - 1}
              fill={fill}
            />
          );
        })}
        <line x1={loX} y1={loY} x2={hiX} y2={hiY} className="cc-line" />
        <circle
          cx={loX}
          cy={loY}
          r={active === 1 ? 6 : 4}
          className="cc-handle cc-handle-lo"
          data-cc-handle="lo"
          tabIndex={disabled ? -1 : 0}
          role="slider"
          aria-label={t("fields.colorcorrection.shadows")}
          aria-valuetext={`${fmt(values.loa)}, ${fmt(values.lob)}`}
          onFocus={() => setFocused(1)}
          onBlur={() => setFocused((cur) => (cur === 1 ? 0 : cur))}
          onKeyDown={handleKey(1)}
        />
        <circle
          cx={hiX}
          cy={hiY}
          r={active === 2 ? 6 : 4}
          className="cc-handle cc-handle-hi"
          data-cc-handle="hi"
          tabIndex={disabled ? -1 : 0}
          role="slider"
          aria-label={t("fields.colorcorrection.highlights")}
          aria-valuetext={`${fmt(values.hia)}, ${fmt(values.hib)}`}
          onFocus={() => setFocused(2)}
          onBlur={() => setFocused((cur) => (cur === 2 ? 0 : cur))}
          onKeyDown={handleKey(2)}
        />
      </svg>
    </div>
  );
}
