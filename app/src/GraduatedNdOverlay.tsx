// SPDX-License-Identifier: GPL-3.0-or-later
// On-photo placement and rotation overlay for Advanced Graduated density.

import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";

export interface GraduatedNdPoints {
  xa: number;
  ya: number;
  xb: number;
  yb: number;
}

interface Props {
  width: number;
  height: number;
  rotation: number;
  offset: number;
  density: number;
  hardness: number;
  points: GraduatedNdPoints | null;
  // `gesture` numbers the drag, so its changes are one undo step
  onDragPoints: (pts: GraduatedNdPoints, preserveRotation: boolean, gesture: number) => void;
  onWheelAdjust?: (field: "density" | "hardness", value: number) => void;
}

type DragKind = "a" | "b" | "line" | "new";

interface DragState {
  kind: DragKind;
  gesture: number;
  pointerId: number;
  startX: number;
  startY: number;
  startPts: GraduatedNdPoints;
}

let nextGesture = 0;

export function GraduatedNdOverlay({
  width,
  height,
  density,
  hardness,
  points,
  onDragPoints,
  onWheelAdjust,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [unit, setUnit] = useState(1);
  const [hover, setHover] = useState<DragKind | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [localPts, setLocalPts] = useState<GraduatedNdPoints | null>(null);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0) setUnit(width / r.width);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  const pts = localPts ?? points;
  if (!pts || width <= 0 || height <= 0) return null;

  const ax = pts.xa * width;
  const ay = pts.ya * height;
  const bx = pts.xb * width;
  const by = pts.yb * height;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  // +density side normal (rotated -90 deg in screen coords: (uy, -ux) points upward when horizontal L->R)
  const nx = uy;
  const ny = -ux;
  const ext = Math.max(10 * unit, width * 0.01);

  const triA = `${ax},${ay} ${ax + ux * ext},${ay + uy * ext} ${ax + nx * ext},${ay + ny * ext}`;
  const triB = `${bx},${by} ${bx - ux * ext},${by - uy * ext} ${bx + nx * ext},${by + ny * ext}`;

  const toNorm = (e: React.PointerEvent): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [
      (e.clientX - r.left) / Math.max(r.width, 1),
      (e.clientY - r.top) / Math.max(r.height, 1),
    ];
  };

  const beginDrag = (kind: DragKind, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const [nx0, ny0] = toNorm(e);
    const startPts = kind === "new" ? { xa: nx0, ya: ny0, xb: nx0, yb: ny0 } : { ...pts };
    dragRef.current = { kind, gesture: ++nextGesture, pointerId: e.pointerId, startX: nx0, startY: ny0, startPts };
    svgRef.current?.setPointerCapture(e.pointerId);
    setLocalPts(startPts);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    e.preventDefault();
    const [x, y] = toNorm(e);
    let next: GraduatedNdPoints;
    if (d.kind === "a") {
      next = { ...d.startPts, xa: x, ya: y };
    } else if (d.kind === "b" || d.kind === "new") {
      next = { ...d.startPts, xb: x, yb: y };
    } else {
      const mx = x - d.startX;
      const my = y - d.startY;
      next = {
        xa: d.startPts.xa + mx,
        ya: d.startPts.ya + my,
        xb: d.startPts.xb + mx,
        yb: d.startPts.yb + my,
      };
    }
    setLocalPts(next);
    onDragPoints(next, d.kind === "line", d.gesture);
  };

  const endDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (svgRef.current?.hasPointerCapture(e.pointerId)) {
      svgRef.current.releasePointerCapture(e.pointerId);
    }
    setLocalPts(null);
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!onWheelAdjust) return;
    const dir = e.deltaY < 0 ? 1 : -1;
    if (e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      const next = Math.min(8, Math.max(-8, +(density + dir * 0.1).toFixed(2)));
      onWheelAdjust("density", next);
    } else if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      const next = Math.min(100, Math.max(0, Math.round(hardness + dir)));
      onWheelAdjust("hardness", next);
    }
  };

  const hitW = 14 * unit;
  const lineW = (hover === "line" ? 2.2 : 1.4) * unit;

  return (
    <svg
      ref={svgRef}
      className="mask-svg gnd-svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-label={t("advanced.graduatednd.overlayLabel")}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button === 2) beginDrag("new", e);
      }}
      onWheel={onWheel}
    >
      {/* Hit target for dragging the line */}
      <line
        x1={ax} y1={ay} x2={bx} y2={by}
        stroke="transparent"
        strokeWidth={hitW}
        className="gnd-hit-line"
        onPointerEnter={() => setHover("line")}
        onPointerLeave={() => setHover(h => (h === "line" ? null : h))}
        onPointerDown={(e) => { if (e.button === 0) beginDrag("line", e); }}
      />
      {/* Visible double-stroked gradient line */}
      <line x1={ax} y1={ay} x2={bx} y2={by} className="vig-line under" strokeWidth={lineW + 1.5 * unit} />
      <line x1={ax} y1={ay} x2={bx} y2={by} className="vig-line" strokeWidth={lineW} />

      {/* Endpoint A directional triangle (+density side) */}
      <polygon
        points={triA}
        className={`gnd-handle${hover === "a" ? " hover" : ""}`}
        strokeWidth={1.2 * unit}
        onPointerEnter={() => setHover("a")}
        onPointerLeave={() => setHover(h => (h === "a" ? null : h))}
        onPointerDown={(e) => { if (e.button === 0) beginDrag("a", e); }}
      />
      {/* Endpoint B directional triangle (+density side) */}
      <polygon
        points={triB}
        className={`gnd-handle${hover === "b" ? " hover" : ""}`}
        strokeWidth={1.2 * unit}
        onPointerEnter={() => setHover("b")}
        onPointerLeave={() => setHover(h => (h === "b" ? null : h))}
        onPointerDown={(e) => { if (e.button === 0) beginDrag("b", e); }}
      />
    </svg>
  );
}
