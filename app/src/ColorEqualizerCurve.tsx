// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useId, useRef, type MouseEvent } from "react";
import { EQ_COLORS, eqCurve, eqNeutral, eqPaths, eqValue, eqY, type EqChannel } from "./colorequal";
import { fieldText } from "./fieldText";
import { formatNumber, t } from "./i18n";
import type { AdvancedState } from "./session";

const W = 256, H = 136, inset = 5;
const hueAxis = [0, 30, 55, 110, 180, 225, 267, 310, 360];
let nextGesture = 0;

export function ColorEqualizerCurve({ state, channel, disabled, onFields, pickedHue }: {
  pickedHue?: [number, number, number] | null;
  state: AdvancedState; channel: EqChannel; disabled: boolean;
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string, gesture?: number) => void;
}) {
  const hueId = useId();
  const drag = useRef<{ pointer: number; node: number; gesture: number } | null>(null);
  const paths = eqPaths(channel);
  const neutral = eqNeutral(channel);
  const values = paths.map((field) => state.params[field] ?? state.defaults[field] ?? neutral);
  const shift = state.params.hue_shift ?? state.defaults.hue_shift ?? 0;
  const curve = eqCurve(values, channel, shift, state.params.smoothing_hue ?? state.defaults.smoothing_hue ?? 1);
  const clip = (v: number) => Math.min(1, Math.max(0, v));
  const yAt = (y: number) => inset + (H - 2 * inset) * clip(y);
  const nodes = Array.from({ length: 9 }, (_, k) => {
    const i = k % paths.length;
    return { i, x: W * (k / paths.length + shift / 360), y: yAt(eqY(values[i], channel)) };
  }).filter(({ x }) => x >= 0 && x <= W);
  const path = Array.from({ length: 181 }, (_, i) =>
    `${i === 0 ? "M" : "L"}${i * W / 180} ${yAt(curve(i / 180))}`).join(" ");

  const position = (e: MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * W / rect.width, y: (e.clientY - rect.top) * H / rect.height };
  };
  const hitNode = ({ x, y }: { x: number; y: number }) =>
    nodes.find((node) => Math.abs(node.x - x) < 12 && Math.abs(node.y - y) < 10);
  const writeNode = (i: number, value: number, gesture: number) => {
    onFields({ [paths[i]]: value }, true, `colorequal-${channel}`, gesture);
  };
  const format = (value: number) => channel === "Hue"
    ? formatNumber(value, { style: "unit", unit: "degree", maximumFractionDigits: 2 })
    : formatNumber(value - 1, { style: "percent", maximumFractionDigits: 2 });

  return <div className="module-card-curve" data-curve="colorequal">
    <svg className={`curve point-curve colorequal-curve${disabled ? " disabled" : ""}`}
         viewBox={`0 0 ${W} ${H}`} aria-label={fieldText(channel)}
         onPointerDown={(e) => {
           if (disabled || e.button !== 0 || e.ctrlKey || drag.current) return;
           const node = hitNode(position(e));
           if (!node) return;
           drag.current = { pointer: e.pointerId, node: node.i, gesture: ++nextGesture };
           e.currentTarget.setPointerCapture(e.pointerId);
         }}
         onPointerMove={(e) => {
           const active = drag.current;
           if (disabled || active?.pointer !== e.pointerId) return;
           writeNode(active.node, eqValue((position(e).y - inset) / (H - 2 * inset), channel), active.gesture);
         }}
         onLostPointerCapture={(e) => {
           if (drag.current?.pointer === e.pointerId) drag.current = null;
         }}
         onDoubleClick={(e) => {
           if (disabled) return;
           const node = hitNode(position(e));
           if (node) writeNode(node.i, neutral, ++nextGesture);
           else onFields(Object.fromEntries(paths.map((field) => [field, neutral])),
                         false, `colorequal-${channel}`, ++nextGesture);
         }}>
      <title>{t("darktable.double.click.to.reset.the.curve.c63dad6641")}</title>
      <defs>
        <linearGradient id={hueId}>
          {hueAxis.map((hue, i) => <stop key={hue} offset={i / 8} stopColor={`hsl(${hue} 80% 52%)`} />)}
        </linearGradient>
      </defs>
      <rect x={0} y={H - inset} width={W} height={inset} fill={`url(#${hueId})`} />
      {Array.from({ length: 7 }, (_, i) => (i + 1) / 8).map((p) => (
        <g key={p}>
          <line x1={p * W} x2={p * W} y1={inset} y2={H - inset} className="grid" />
          <line x1={0} x2={W} y1={yAt(p)} y2={yAt(p)} className={p === 0.5 ? "identity" : "grid"} />
        </g>
      ))}
      {pickedHue && (() => {
        const [mean, low, high] = pickedHue.map((hue) => hue * W);
        const ranges = low <= high ? [[low, high]] : [[low, W], [0, high]];
        return <g data-picked-hue="" fill="var(--text)" pointerEvents="none">
          {ranges.map(([start, end]) => <rect key={start} x={start} y={inset}
              width={end - start} height={H - 2 * inset} opacity={0.15} />)}
          <line x1={mean} x2={mean} y1={inset} y2={H - inset} stroke="var(--text)" opacity={0.65} />
        </g>;
      })()}
      <path d={path} className="line" />
      {nodes.map(({ i, x, y }) => (
        <circle key={x} cx={Math.min(W - 4, Math.max(4, x))} cy={y} r={4}
                className="pt" data-node={paths[i]} role="slider" tabIndex={disabled || x === W ? -1 : 0}
                aria-label={fieldText(EQ_COLORS[i])} aria-disabled={disabled}
                aria-valuemin={channel === "Hue" ? -180 : 0} aria-valuemax={channel === "Hue" ? 180 : 2}
                aria-valuenow={values[i]} aria-valuetext={format(values[i])}
                onKeyDown={(e) => {
                  if (disabled || !["ArrowUp", "ArrowDown", "Backspace", "Delete"].includes(e.code)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const hue = channel === "Hue";
                  const step = (hue ? 1 : 0.01) * (e.shiftKey ? 10 : 1);
                  const value = e.code === "ArrowUp" ? values[i] + step : e.code === "ArrowDown" ? values[i] - step : neutral;
                  writeNode(i, Math.max(hue ? -180 : 0, Math.min(hue ? 180 : 2, value)), ++nextGesture);
                }} />
      ))}
    </svg>
  </div>;
}
