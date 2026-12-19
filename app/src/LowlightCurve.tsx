// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lowlight vision's six-node transition curve (lowlight.c): drags the blending
// curve smoothly between day vision (top) and night vision (bottom) across
// dark-to-bright luminance, adjusts node x positions via the bottom triangles,
// and changes pull radius with the scroll wheel.
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { bandCurve, grabOffset, pull, pullRange, RES, wheelRadius } from "./bands";
import type { AdvancedState } from "./session";
import { formatNumber, t } from "./i18n";

const BANDS = 6;
const W = 260, H = 134, INSET = 5, BOTTOM = 9;
const PW = W - 2 * INSET, PH = H - INSET - BOTTOM;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

let nextGesture = 0;

export function LowlightCurve({ state, disabled, onFields }: {
  state: AdvancedState;
  disabled: boolean;
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string, gesture?: number) => void;
}) {
  const p = state.params, d = state.defaults;
  const xs = Array.from({ length: BANDS }, (_, k) => p[`transition_x[${k}]`] ?? d[`transition_x[${k}]`] ?? k / (BANDS - 1));
  const ys = Array.from({ length: BANDS }, (_, k) => p[`transition_y[${k}]`] ?? d[`transition_y[${k}]`] ?? 0.5);

  const svg = useRef<SVGSVGElement>(null);
  // lowlight.c gui_init uses 1 / DT_IOP_LOWLIGHT_BANDS, unlike the
  // denoise curve editors' shared startRadius(bands) = 1 / (bands * 2).
  const [radius, setRadius] = useState(1 / BANDS);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const [xMove, setXMove] = useState(-1);
  const grab = useRef<{
    x: number;
    pick: number;
    ys: number[];
    xs: number[];
    xIndex: number;
    gesture: number;
  } | null>(null);
  const id = "lowlight-curve";

  const coords = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    const rawX = ((e.clientX - r.left) * W) / r.width;
    const rawY = ((e.clientY - r.top) * H) / r.height;
    return {
      x: clamp01((rawX - INSET) / PW),
      y: 1 - clamp01((rawY - INSET) / PH),
      inBottomStrip: rawY > INSET + PH - 2,
    };
  };

  const nearestX = (mx: number) => {
    let best = 0;
    let dist = Math.abs(xs[0] - mx);
    for (let k = 1; k < BANDS; k++) {
      const d2 = Math.abs(xs[k] - mx);
      if (d2 < dist) {
        best = k;
        dist = d2;
      }
    }
    return best;
  };

  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  wheel.current = (e) => {
    if (disabled) return;
    e.preventDefault();
    const dy = e.deltaMode === 0 ? e.deltaY / 100 : e.deltaY;
    if (dy) setRadius((r) => wheelRadius(r, dy, BANDS));
  };
  useEffect(() => {
    const el = svg.current;
    const f = (e: WheelEvent) => wheel.current(e);
    el?.addEventListener("wheel", f, { passive: false });
    return () => el?.removeEventListener("wheel", f);
  }, []);

  const px = (x: number) => INSET + x * PW;
  const py = (y: number) => INSET + (1 - y) * PH;
  const line = (samples: number[]) => samples.map((v, k) => `${k ? "L" : "M"}${px(k / (RES - 1))},${py(v)}`).join("");
  const curveY = (xv: number[], yv: number[]) => {
    const f = bandCurve(xv, yv);
    return Array.from({ length: RES }, (_, k) => f(k / (RES - 1)));
  };

  const activeY = xMove < 0 && hover && (hover.y > 0 || grab.current?.xIndex === -1) ? hover : null;
  const mx = grab.current ? grab.current.x : activeY?.x ?? 0;
  const range = activeY && !disabled ? pullRange(xs, ys, mx, radius) : null;

  const endDrag = (e: PointerEvent<SVGSVGElement>) => {
    if (!grab.current) return;
    grab.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const handleKnotKey = (k: number) => (e: KeyboardEvent<SVGCircleElement>) => {
    if (disabled || e.altKey) return;
    if (e.code === "Home") {
      e.preventDefault();
      e.stopPropagation();
      onFields({
        [`transition_x[${k}]`]: d[`transition_x[${k}]`] ?? k / (BANDS - 1),
        [`transition_y[${k}]`]: d[`transition_y[${k}]`] ?? 0.5,
      }, false, id);
      return;
    }
    const step = e.shiftKey ? 0.005 : 0.02;
    if (e.code === "ArrowUp" || e.code === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const nextY = clamp01(ys[k] + (e.code === "ArrowUp" ? step : -step));
      onFields({ [`transition_y[${k}]`]: nextY }, true, id);
    } else if ((e.code === "ArrowLeft" || e.code === "ArrowRight") && k > 0 && k < BANDS - 1) {
      e.preventDefault();
      e.stopPropagation();
      const minX = xs[k - 1] + 0.001;
      const maxX = xs[k + 1] - 0.001;
      const nextX = Math.min(maxX, Math.max(minX, xs[k] + (e.code === "ArrowRight" ? step : -step)));
      onFields({ [`transition_x[${k}]`]: nextX }, true, id);
    }
  };

  return (
    <div className="module-card-curve module-card-bands" data-bands="lowlight">
      <svg
        ref={svg}
        className={`curve bands-area lowlight-area${disabled ? " disabled" : ""}`}
        viewBox={`0 0 ${W} ${H}`}
        aria-label={t("fields.lowlight.graph")}
        onPointerMove={(e) => {
          if (disabled) return;
          const m = coords(e);
          if (grab.current) {
            const g = grab.current;
            if (g.xIndex >= 0) {
              if (g.xIndex > 0 && g.xIndex < BANDS - 1) {
                const minX = g.xs[g.xIndex - 1] + 0.001;
                const maxX = g.xs[g.xIndex + 1] - 0.001;
                const nextX = Math.min(maxX, Math.max(minX, m.x));
                onFields({ [`transition_x[${g.xIndex}]`]: nextX }, true, id, g.gesture);
              }
              return;
            }
            const nextYs = pull(g.xs, g.ys, g.x, clamp01(m.y + g.pick), radius);
            onFields(Object.fromEntries(nextYs.map((y, k) => [`transition_y[${k}]`, y])), true, id, g.gesture);
            setHover({ x: g.x, y: m.y });
            return;
          }
          if (m.inBottomStrip) {
            setXMove(nearestX(m.x));
            setHover(null);
          } else {
            setXMove(-1);
            setHover({ x: m.x, y: m.y });
          }
        }}
        onPointerLeave={() => {
          if (!grab.current) {
            setHover(null);
            setXMove(-1);
          }
        }}
        onPointerDown={(e) => {
          if (disabled || e.button !== 0 || e.detail > 1) return;
          const m = coords(e);
          const xIdx = m.inBottomStrip ? nearestX(m.x) : -1;
          setXMove(xIdx);
          const gesture = ++nextGesture;
          grab.current = {
            x: m.x,
            pick: xIdx >= 0 ? 0 : grabOffset(xs, ys, m.x, m.y),
            ys,
            xs,
            xIndex: xIdx,
            gesture,
          };
          if (xIdx < 0) setHover({ x: m.x, y: m.y });
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={() => { grab.current = null; }}
        onDoubleClick={() => {
          if (disabled) return;
          grab.current = null;
          onFields(Object.fromEntries(Array.from({ length: BANDS }, (_, k) => [
            [`transition_x[${k}]`, d[`transition_x[${k}]`] ?? k / (BANDS - 1)],
            [`transition_y[${k}]`, d[`transition_y[${k}]`] ?? 0.5],
          ]).flat()), false, id);
        }}
      >
        <rect x={0} y={0} width={W} height={H} className="bands-frame" />
        <rect x={INSET} y={INSET} width={PW} height={PH} className="bands-bg" />
        {Array.from({ length: 7 }, (_, i) => (i + 1) / 8).flatMap((g) => [
          <line key={`v${g}`} x1={px(g)} y1={INSET} x2={px(g)} y2={INSET + PH} className="grid" />,
          <line key={`h${g}`} x1={INSET} y1={py(g)} x2={INSET + PW} y2={py(g)} className="grid" />,
        ])}
        {range && (
          <path
            d={`${line(range[0])}${range[1].map((_, k) => `L${px((RES - 1 - k) / (RES - 1))},${py(range[1][RES - 1 - k])}`).join("")}Z`}
            className="bands-range"
          />
        )}
        <path d={line(curveY(xs, ys))} stroke="#b3b3b3" className="bands-curve" />
        {xs.map((x, k) => {
          const cx = px(x);
          const bottomY = H - 1;
          const tri = `M${cx - 3.5},${bottomY} L${cx},${bottomY - 7} L${cx + 3.5},${bottomY} Z`;
          return (
            <path
              key={`tri-${k}`}
              d={tri}
              data-lowlight-x={k}
              className={`lowlight-triangle${xMove === k ? " active" : ""}`}
            />
          );
        })}
        {xs.map((x, k) => (
          <circle
            key={`knot-${k}`}
            cx={px(x)}
            cy={py(ys[k])}
            r={3.5}
            data-lowlight-node={k}
            className={`bands-knot${xMove === k ? " lowlight-knot-active" : ""}`}
            tabIndex={disabled ? -1 : 0}
            role="slider"
            aria-label={t("fields.lowlight.node", { index: k + 1 })}
            aria-valuetext={`${formatNumber(x * 100, { maximumFractionDigits: 0 })}%, ${formatNumber(ys[k] * 100, { maximumFractionDigits: 0 })}%`}
            onKeyDown={handleKnotKey(k)}
          />
        ))}
        {activeY && !disabled && (
          <circle cx={px(mx)} cy={py(bandCurve(xs, ys)(mx))} r={radius * PW} className="bands-focus" />
        )}
        <text className="bands-label" transform={`translate(${INSET + 0.02 * PW + 8},${INSET + PH / 2}) rotate(-90)`} textAnchor="middle">
          {t("darktable.dark.e6bb5689be")}
        </text>
        <text className="bands-label" transform={`translate(${INSET + 0.98 * PW - 2},${INSET + PH / 2}) rotate(-90)`} textAnchor="middle">
          {t("darktable.bright.a87b3e348c")}
        </text>
        <text className="bands-label" x={INSET + PW / 2} y={INSET + 12} textAnchor="middle">
          {t("darktable.day.vision.599dbb0e06")}
        </text>
        <text className="bands-label" x={INSET + PW / 2} y={INSET + PH - 4} textAnchor="middle">
          {t("darktable.night.vision.ecc12be43c")}
        </text>
      </svg>
    </div>
  );
}
