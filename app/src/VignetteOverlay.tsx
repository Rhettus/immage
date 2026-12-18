// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Vignette's guides on the image, as darktable's vignette draws them: where
// the fall-off starts and ends (dashed), its midpoint, its center, and (in
// Advanced mode when Automatic ratio is off) width/height ratio handles.
// Used in Simple mode (via vignetteMap) and Advanced mode (direct IOP params).
import { useEffect, useRef, useState } from "react";
import { VIG_MID, VIG_WIDTH, vignetteMap, type ImageContext, type Values } from "./manifest";
import {
  vignetteAdvancedDragEdit,
  vignetteAxes,
  vignetteRadiusAt,
  type VignetteDragKind,
  type VignetteParams,
} from "./vignette";

export type { VignetteDragKind, VignetteParams };

const STEPS = 128;
const clamp100 = (v: number) => Math.round(Math.min(100, Math.max(0, v)));

type SimpleProps = {
  image: { w: number; h: number };
  values: Values;
  ctx: ImageContext;
  sliding: boolean;
  onChange: (entries: [string, number][]) => void;
  params?: undefined;
  alwaysShow?: boolean;
  onDragParams?: undefined;
  onCommitParams?: undefined;
};

type AdvancedProps = {
  image: { w: number; h: number };
  params: VignetteParams;
  alwaysShow?: boolean;
  onDragParams: (edit: Partial<VignetteParams>, gesture: number) => void;
  onCommitParams: (lastEdit: Partial<VignetteParams>) => void;
  values?: undefined;
  ctx?: undefined;
  sliding?: boolean;
  onChange?: undefined;
};

let nextVigGesture = 0;

export function VignetteOverlay(props: SimpleProps | AdvancedProps) {
  const { image, alwaysShow = false, sliding = false } = props;
  const W = image.w, H = image.h;
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ kind: VignetteDragKind; gesture: number; startParams: VignetteParams; lastEdit: Partial<VignetteParams> | null } | null>(null);
  const [localParams, setLocalParams] = useState<VignetteParams | null>(null);
  // the box's width on screen, so the center's dot keeps its size at any zoom
  const [cssWidth, setCssWidth] = useState(1);
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCssWidth(el.clientWidth || 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const unit = W / cssWidth;  // image pixels per CSS pixel
  // the pointer over the photo, as MaskOverlay tracks it. zoomed in, the box
  // runs under the side panels, so only the part inside the viewer counts
  const [hover, setHover] = useState(false);
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (alwaysShow) return;
    const onMove = (e: PointerEvent) => {
      const el = svg.current;
      const r = el?.getBoundingClientRect(), v = el?.closest(".viewer")?.getBoundingClientRect();
      const within = (b: DOMRect | undefined) => !!b
        && e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
      setHover(within(r) && within(v));
    };
    window.addEventListener("pointermove", onMove);
    return () => window.removeEventListener("pointermove", onMove);
  }, [alwaysShow]);

  // the params the engine gets, and the half-axes of the radius-1 curve as
  // fractions of the frame, after vignette.c's process(): an automatic ratio
  // follows the frame, a set one scales by the longer side
  const isAdvanced = props.params !== undefined;
  const p: VignetteParams = (() => {
    if (isAdvanced) return localParams ?? props.params;
    const w = vignetteMap.write(props.values, {}, props.ctx);
    return {
      scale: w.scale ?? 80,
      falloff_scale: w.falloff_scale ?? 50,
      "center.x": w["center.x"] ?? 0,
      "center.y": w["center.y"] ?? 0,
      shape: w.shape ?? 1,
      autoratio: w.autoratio ?? 0,
      whratio: w.whratio ?? 1,
    };
  })();
  const [su, sv] = vignetteAxes(W, H, p.autoratio, p.whratio);
  const q = 2 / Math.max(p.shape, 0.001);   // the superellipse's exponent
  const start = Math.max(0, p.scale) / 100;
  const end = start + Math.max(0, p.falloff_scale) / 100;
  const mid = isAdvanced ? (start + end) / 2 : VIG_MID(props.values.vig_midpoint ?? 50);
  // where the center sits, as a fraction of the frame
  const cu = ((p["center.x"] ?? 0) + 1) / 2, cv = ((p["center.y"] ?? 0) + 1) / 2;

  const curve = (r: number) => {
    const pts: string[] = [];
    for (let k = 0; k < STEPS; k++) {
      const t = (2 * Math.PI * k) / STEPS, c = Math.cos(t), s = Math.sin(t);
      const x = cu + r * su * Math.sign(c) * Math.abs(c) ** (2 / q);
      const y = cv + r * sv * Math.sign(s) * Math.abs(s) ** (2 / q);
      pts.push(`${x * W},${y * H}`);
    }
    return pts.join(" ");
  };
  const pointer = (e: React.PointerEvent): [number, number] => {
    const b = svg.current!.getBoundingClientRect();
    return [(e.clientX - b.left) / Math.max(b.width, 1), (e.clientY - b.top) / Math.max(b.height, 1)];
  };
  const grab = (kind: VignetteDragKind) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { kind, gesture: ++nextVigGesture, startParams: p, lastEdit: null };
    setPressed(true);
  };

  const line = (r: number, styleKind: "mid" | "edge", dragKind: VignetteDragKind, key: string) => (
    <g key={key}>
      <polygon className={`vig-line under${styleKind === "edge" ? " edge" : ""}`} points={curve(r)} />
      <polygon className={`vig-line${styleKind === "edge" ? " edge" : ""}`} points={curve(r)} />
      <polygon className={`vig-hit ${styleKind}`} points={curve(r)} onPointerDown={grab(dragKind)} />
    </g>
  );

  const finishDrag = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    drag.current = null;
    setPressed(false);
    if (isAdvanced) {
      if (d.lastEdit) props.onCommitParams(d.lastEdit);
      setLocalParams(null);
    }
  };

  return (
    <svg ref={svg} className="mask-svg vig-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
         onPointerMove={(e) => {
           const d = drag.current;
           if (!d) return;
           const [u, v] = pointer(e);
           if (isAdvanced) {
             const edit = vignetteAdvancedDragEdit(d.kind, u, v, W, H, d.startParams);
             d.lastEdit = edit;
             setLocalParams({ ...d.startParams, ...edit });
             props.onDragParams(edit, d.gesture);
             return;
           }
           if (d.kind === "center") {
             const at = (f: number) => Math.round(Math.min(1, Math.max(-1, 2 * f - 1)) * 1000) / 1000;
             props.onChange([["vig_cx", at(u)], ["vig_cy", at(v)]]);
             return;
           }
           const r = vignetteRadiusAt(u, v, cu, cv, su, sv, p.shape);
           if (d.kind === "mid") props.onChange([["vig_midpoint", clamp100((r - VIG_MID(0)) * 100)]]);
           else props.onChange([["vig_feather", clamp100(((2 * Math.abs(r - mid) - VIG_WIDTH(0)) * 100) / 1.35)]]);
         }}
         onPointerUp={finishDrag}
         onPointerCancel={finishDrag}>
      {(alwaysShow || hover || pressed || sliding) && <>
        {/* a transition clipped at the center has no inner edge to show */}
        {start > 0 && line(start, "edge", isAdvanced ? "start" : "end", "start")}
        {line(end, "edge", "end", "end")}
        {line(mid, "mid", "mid", "mid")}
        {isAdvanced && !p.autoratio && mid > 0 && <>
          <circle className="vig-ratio-handle ew" cx={(cu + mid * su) * W} cy={cv * H} r={4.5 * unit}
                  onPointerDown={grab("ratio_x")} />
          <circle className="vig-ratio-handle ns" cx={cu * W} cy={(cv - mid * sv) * H} r={4.5 * unit}
                  onPointerDown={grab("ratio_y")} />
        </>}
        <g className="vig-center">
          <circle className="vig-line under" cx={cu * W} cy={cv * H} r={7 * unit} />
          <circle className="vig-dot" cx={cu * W} cy={cv * H} r={6 * unit}
                  onPointerDown={grab("center")} />
        </g>
      </>}
    </svg>
  );
}
