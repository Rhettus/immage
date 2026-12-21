// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's point curve: click to add a point, drag to move it between its
// neighbors, double-click or drag it off the graph to remove it. the end
// points stay but may move
import { useEffect, useRef, useState } from "react";
import { MAX_NODES, monotone, type Point } from "./tonecurve";
import { histogramPath, type Histogram } from "./histogram";
import { wheelRadius } from "./bands";

export type CurveAreaEdit = {
  radius: number;
  onRadiusChange: (r: number) => void;
  apply: (points: Point[], mx: number, my: number, radius: number) => Point[];
};

const W = 260, H = 260, R = 5;
const GAP = 0.01; // the least x distance between neighbors

// a point on a W x H curve graph, with guides to both axes
export type CurveMark = { x: number; y: number };
export function CurveMarkView({ mark: { x, y }, W, H }: { mark: CurveMark; W: number; H: number }) {
  const px = x * W, py = (1 - y) * H;
  return (
    <g className="probe-mark">
      <line x1={px} y1={H} x2={px} y2={py} />
      <line x1={0} y1={py} x2={px} y2={py} />
      <circle cx={px} cy={py} r={4} />
    </g>
  );
}

export function PointCurve({ points, disabled, histogram, histogramBins = null, channel = null, draw = monotone, mark = null, pickedRange = null,
                             areaEdit = null, guide = "identity", label, edit = "pinned", minNodes = 2, keepEnds = false, gap = GAP,
                             onChange }: {
  points: Point[]; disabled: boolean; histogram: Histogram | null;
  histogramBins?: number[] | null;                // raw module histogram bins, log1p-compressed
  mark?: CurveMark | null;                        // the photo under the pointer, on the curve
  pickedRange?: [number, number, number] | null;  // sampled [mean, min, max] on x (0..1)
  areaEdit?: CurveAreaEdit | null;                // edit-by-area brush (colorzones.c)
  channel?: 0 | 1 | 2 | null;                     // whose histogram, and the curve's color
  draw?: (p: Point[]) => (x: number) => number;   // the curve as it will be applied
  // the curve that changes nothing: the diagonal, or a factor curve's line at 0.5
  guide?: "identity" | "flat";
  label?: string;
  // pinned: the end points keep x 0 and 1 and cannot be removed. free: any
  // point moves between its neighbors, and one can be added before the first
  // or after the last, while more than `minNodes` remain (`keepEnds` keeps
  // the first and last from being removed). periodic: free, and the x axis
  // wraps, so the first and last stay `gap` apart across the seam and a
  // click near one edge finds a point at the other
  edit?: "pinned" | "free" | "periodic";
  minNodes?: number; keepEnds?: boolean; gap?: number;
  onChange: (p: Point[]) => void;
}) {
  const hist = histogramBins && histogramBins.length >= 2
    ? (() => {
        const logs = histogramBins.map((b) => Math.log1p(Math.max(0, b)));
        const peak = Math.max(...logs, 1e-6);
        const pts = logs.map((v, i) => `L${((i / (logs.length - 1)) * W).toFixed(1)},${(H * (1 - v / peak)).toFixed(1)}`);
        return `M0,${H} ${pts.join(" ")} L${W},${H} Z`;
      })()
    : histogramPath(histogram, W, H, channel);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const areaDrag = useRef(false);
  const [hover, setHover] = useState<Point | null>(null);
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    if (!areaEdit || disabled) return;
    const dy = Math.sign(e.deltaY);
    if (!dy) return;
    e.preventDefault();
    areaEdit.onRadiusChange(wheelRadius(areaEdit.radius, dy, points.length));
  };
  useEffect(() => {
    const el = svg.current;
    const onWheel = (e: WheelEvent) => wheel.current(e);
    el?.addEventListener("wheel", onWheel, { passive: false });
    return () => el?.removeEventListener("wheel", onWheel);
  }, []);

  const at = (e: React.MouseEvent): Point => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
  };
  const clampAt = (pts: Point[], k: number, [x, y]: Point): Point => {
    const last = pts.length - 1;
    let lo = k === 0 ? 0 : pts[k - 1][0] + gap;
    let hi = k === last ? 1 : pts[k + 1][0] - gap;
    if (edit === "periodic" && last > 0) {
      if (k === 0) lo = Math.max(lo, pts[last][0] + gap - 1);
      if (k === last) hi = Math.min(hi, pts[0][0] + 1 - gap);
    }
    return [Math.min(hi, Math.max(lo, x)), Math.min(1, Math.max(0, y))];
  };
  const nearest = (p: Point) => {
    let best = -1, dist = Infinity;
    points.forEach(([x, y], k) => {
      let dx = Math.abs(x - p[0]);
      if (edit === "periodic") dx = Math.min(dx, 1 - dx);
      const d = Math.hypot(dx * W, (y - p[1]) * H);
      if (d < dist) { dist = d; best = k; }
    });
    return dist <= 3 * R ? best : -1;
  };

  const removable = (k: number) => k >= 0 && (edit === "pinned"
    ? k > 0 && k < points.length - 1
    : points.length > minNodes && !(keepEnds && (k === 0 || k === points.length - 1)));

  const f = draw(points);
  const d = Array.from({ length: 101 }, (_, i) => i / 100)
    .map((x, i) => `${i ? "L" : "M"}${(x * W).toFixed(1)},${((1 - Math.min(1, Math.max(0, f(x)))) * H).toFixed(1)}`)
    .join(" ");

  return (
    <svg ref={svg} className={`curve point-curve${disabled ? " disabled" : ""}`} viewBox={`0 0 ${W} ${H}`}
         aria-label={label}
         preserveAspectRatio="none"
         onPointerDown={(e) => {
           if (disabled) return;
           const p = at(e);
           if (areaEdit && !e.ctrlKey && !e.metaKey && e.button === 0) {
             const mx = Math.min(1, Math.max(0, p[0])), my = Math.min(1, Math.max(0, p[1]));
             areaDrag.current = true;
             setHover([mx, my]);
             svg.current!.setPointerCapture(e.pointerId);
             onChange(areaEdit.apply(points, mx, my, areaEdit.radius));
             return;
           }
           let k = nearest(p);
           if (k < 0) {
             if (points.length >= MAX_NODES) return;
             // a new point lands where clicked, between its neighbors
             k = points.findIndex(([x]) => x > p[0]);
             if (edit === "pinned" ? k <= 0 : k < 0) {
               if (edit === "pinned") return;
               k = points.length;
             }
             // too close to a neighbor to fit between them
             if (edit !== "pinned" && ((k > 0 && p[0] - points[k - 1][0] <= gap) || (k < points.length && points[k][0] - p[0] <= gap))) return;
             const next = [...points.slice(0, k), p, ...points.slice(k)];
             next[k] = clampAt(next, k, p);
             onChange(next);
           }
           drag.current = k;
           svg.current!.setPointerCapture(e.pointerId);
         }}
         onPointerMove={(e) => {
           const p = at(e);
           if (areaEdit && !disabled) {
             const mx = Math.min(1, Math.max(0, p[0])), my = Math.min(1, Math.max(0, p[1]));
             setHover([mx, my]);
             if (areaDrag.current) {
               onChange(areaEdit.apply(points, mx, my, areaEdit.radius));
               return;
             }
           }
           const k = drag.current;
           if (k === null) return;
           const inner = removable(k);
           // dragged well off the graph: an inner point goes
           if (inner && (p[1] < -0.15 || p[1] > 1.15)) {
             drag.current = null;
             onChange(points.filter((_, i) => i !== k));
             return;
           }
           const next = points.slice();
           next[k] = clampAt(next, k, p);
           onChange(next);
         }}
         onPointerUp={() => { drag.current = null; areaDrag.current = false; }}
         onPointerCancel={() => { drag.current = null; areaDrag.current = false; }}
         onPointerLeave={() => { if (!areaDrag.current) setHover(null); }}
         onDoubleClick={(e) => {
           if (areaEdit) return;
           const k = nearest(at(e));
           if (removable(k)) onChange(points.filter((_, i) => i !== k));
         }}>
      {hist && <path d={hist} className="hist" />}
      {[0.25, 0.5, 0.75].map((g) => (
        <g key={g}>
          <line x1={g * W} y1={0} x2={g * W} y2={H} className="grid" />
          <line x1={0} y1={g * H} x2={W} y2={g * H} className="grid" />
        </g>
      ))}
      {guide === "flat" ? <line x1={0} y1={H / 2} x2={W} y2={H / 2} className="identity" />
        : <line x1={0} y1={H} x2={W} y2={0} className="identity" />}
      {pickedRange && (() => {
        const [mean, low, high] = pickedRange.map((v) => Math.min(1, Math.max(0, v)) * W);
        return (
          <g data-picked-range="" fill="var(--text)" pointerEvents="none">
            {high > low && <rect x={low} y={0} width={high - low} height={H} opacity={0.15} />}
            <line x1={mean} y1={0} x2={mean} y2={H} stroke="var(--text)" opacity={0.65} />
          </g>
        );
      })()}
      <path d={d} className={`line${channel === null ? "" : ` ch${channel}`}`} />
      {areaEdit && !disabled && hover && (() => {
        const fHi = draw(areaEdit.apply(points, hover[0], 1, areaEdit.radius));
        const fLo = draw(areaEdit.apply(points, hover[0], 0, areaEdit.radius));
        const xs = Array.from({ length: 101 }, (_, i) => i / 100);
        const top = xs.map((x, i) => `${i ? "L" : "M"}${(x * W).toFixed(1)},${((1 - Math.min(1, Math.max(0, fHi(x)))) * H).toFixed(1)}`).join(" ");
        const bot = [...xs].reverse().map((x) => `L${(x * W).toFixed(1)},${((1 - Math.min(1, Math.max(0, fLo(x)))) * H).toFixed(1)}`).join(" ");
        const cy = (1 - Math.min(1, Math.max(0, f(hover[0])))) * H;
        return (
          <g data-area-brush="" pointerEvents="none">
            <path d={`${top} ${bot} Z`} fill="var(--text)" opacity={0.16} />
            <circle cx={hover[0] * W} cy={cy} r={areaEdit.radius * W} fill="none" stroke="var(--text)" strokeWidth={1.2} opacity={0.55} />
          </g>
        );
      })()}
      {mark && <CurveMarkView mark={mark} W={W} H={H} />}
      {points.map(([x, y], k) => (
        <circle
          key={k}
          cx={x * W}
          cy={(1 - y) * H}
          r={R}
          tabIndex={disabled ? -1 : 0}
          role="slider"
          aria-label={label ? `${label} ${k + 1}` : String(k + 1)}
          aria-valuetext={`${Math.round(x * 100)}%, ${Math.round(y * 100)}%`}
          className={`pt${channel === null ? "" : ` ch${channel}`}`}
          onKeyDown={(e) => {
            if (disabled) return;
            if ((e.code === "Backspace" || e.code === "Delete") && removable(k)) {
              e.preventDefault();
              e.stopPropagation();
              onChange(points.filter((_, i) => i !== k));
              return;
            }
            const step = e.shiftKey ? 0.005 : 0.02;
            let dx = 0, dy = 0;
            if (e.code === "ArrowUp") dy = step;
            else if (e.code === "ArrowDown") dy = -step;
            else if (e.code === "ArrowRight") dx = step;
            else if (e.code === "ArrowLeft") dx = -step;
            else return;
            e.preventDefault();
            e.stopPropagation();
            const next = points.slice();
            const pinnedEnd = edit === "pinned" && (k === 0 || k === points.length - 1);
            next[k] = clampAt(next, k, [pinnedEnd ? x : x + dx, y + dy]);
            onChange(next);
          }}
        />
      ))}
    </svg>
  );
}
