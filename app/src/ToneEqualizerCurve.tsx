// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Slider } from "./Controls";
import { fieldText } from "./fieldText";
import { formatNumber, t } from "./i18n";
import type { Control } from "./manifest";
import type { AdvancedState } from "./session";
import { dragToneBands, fitToneBands, smoothingPosition, smoothingSigma, TONE_BAND_EV, TONE_BANDS,
         TONE_SIGMA, toneCorrection } from "./toneEqualizer";

const W = 256, H = 128;
const resetHint = "darktable.double.click.to.reset.the.curve.c63dad6641";
const min = -2.33, max = 1.67, step = 0.01;
const smoothing: Control = {
  id: "adv:smoothing", label: "curve smoothing", min, max, step,
  format: (v) => formatNumber(v, { maximumFractionDigits: 2 }),
};
let nextGesture = 0;

export function ToneEqualizerCurve({ state, disabled, onFields, photo, revision, readHistogram }: {
  state: AdvancedState; disabled: boolean;
  photo?: object | null; revision: number;
  readHistogram?: () => Promise<number[] | null>;
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string, gesture?: number) => void;
}) {
  const [bins, setBins] = useState<number[] | null>(null);
  const reader = useRef(readHistogram);
  reader.current = readHistogram;
  const reading = !!readHistogram;
  useEffect(() => {
    setBins(null);
    if (!reading) return;
    let live = true;
    void reader.current?.().then((histogram) => {
      if (live) setBins(histogram);
    }).catch(() => { if (live) setBins(null); });
    return () => { live = false; };
  }, [reading, photo, revision, state.params]);
  const peak = bins ? Math.max(1, ...bins) : 1;
  const histogramPath = bins && bins.length > 1 ? `M0 ${H} ${bins.map((bin, i) =>
    `L${i * W / (bins.length - 1)} ${H * (1 - 0.96 * bin / peak)}`).join(" ")} L${W} ${H} Z` : null;
  const defaults = TONE_BANDS.map((path) => state.defaults[path] ?? 0);
  const bands = TONE_BANDS.map((path, i) => state.params[path] ?? defaults[i]);
  const defaultSigma = state.defaults.smoothing ?? TONE_SIGMA;
  const sigma = state.params.smoothing ?? defaultSigma;
  const value = sigma > 0 && Number.isFinite(sigma) ? smoothingPosition(sigma) : 0;
  const neutral = smoothingPosition(defaultSigma);
  const control: Control = {
    ...smoothing,
    slider: { min: Math.min(-1, Math.max(min, value)), max: Math.max(1, Math.min(max, value)),
              step, toPos: (v) => v, fromPos: (v) => v },
  };
  const weights = fitToneBands(bands, sigma);
  const previousFit = useRef<number[] | null>(null);
  useLayoutEffect(() => { if (weights) previousFit.current = weights; }, [weights]);
  const visibleWeights = weights ?? previousFit.current;
  const drag = useRef<{ pointer: number; gesture: number; x: number; y: number; bands: number[] } | null>(null);
  const position = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
  };
  const writeBands = (next: number[], gesture: number) => {
    const edit = Object.fromEntries(TONE_BANDS.map((path, i) => [path, next[i]]));
    onFields(edit, true, "toneequal-curve", gesture);
  };
  const path = Number.isFinite(sigma) && sigma > 0 && visibleWeights && Array.from({ length: 129 }, (_, i) => {
    const gain = toneCorrection(i / 16 - 8, visibleWeights, sigma);
    return `${i === 0 ? "M" : "L"}${i * W / 128} ${(2 - gain) * H / 4}`;
  }).join(" ");

  return (
    <div className="module-card-curve" data-curve="toneequal">
      <svg className={`curve point-curve toneequal-curve${disabled ? " disabled" : ""}`}
           viewBox={`0 0 ${W} ${H}`} aria-label={fieldText("Tone equalizer")}
           onPointerDown={(e) => {
             if (disabled || !weights || e.button !== 0 || drag.current) return;
             drag.current = { ...position(e), pointer: e.pointerId, gesture: ++nextGesture, bands };
             e.currentTarget.setPointerCapture(e.pointerId);
           }}
           onPointerMove={(e) => {
             const active = drag.current;
             if (disabled || active?.pointer !== e.pointerId) return;
             const next = position(e);
             if (next.x < 0 || next.x > 1 || next.y < 0 || next.y > 1) {
               drag.current = null;
               return;
             }
             const delta = 4 * (active.y - next.y);
             const exposure = 8 * active.x - 8;
             Object.assign(active, next);
             if (delta === 0) return;
             const edited = dragToneBands(active.bands, sigma, exposure, delta);
             if (!edited) {
               drag.current = null;
               return;
             }
             active.bands = edited;
             writeBands(edited, active.gesture);
           }}
           onLostPointerCapture={(e) => {
             if (drag.current?.pointer === e.pointerId) drag.current = null;
           }}
           onDoubleClick={() => { if (!disabled) writeBands(defaults, ++nextGesture); }}>
        <title>{t(resetHint)}</title>
        {TONE_BAND_EV.slice(1, -1).map((ev) => (
          <line key={ev} x1={(ev + 8) * W / 8} x2={(ev + 8) * W / 8} y1={0} y2={H} className="grid" />
        ))}
        {[0.25, 0.5, 0.75].map((y) => (
          <line key={y} x1={0} x2={W} y1={y * H} y2={y * H} className={y === 0.5 ? "identity" : "grid"} />
        ))}
        {reading && histogramPath && <path d={histogramPath} className="tone-mask-histogram"
          role="img" aria-label={fieldText("Histogram")} />}
        {path && <path d={path} className="line" />}
        {TONE_BAND_EV.map((ev, i) => (
          <circle key={ev} className="pt"
                  cx={Math.max(4, Math.min(W - 4, i * W / 8))}
                  cy={Math.max(4, Math.min(H - 4, (2 - bands[i]) * H / 4))} r={3}
                  role="slider" tabIndex={disabled || !weights ? -1 : 0}
                  aria-disabled={disabled || !weights} aria-label={fieldText(ev === 0 ? "+0 EV" : `${ev} EV`)}
                  aria-valuemin={-2} aria-valuemax={2} aria-valuenow={bands[i]}
                  onKeyDown={(e) => {
                    if (disabled || !weights || (e.code !== "ArrowUp" && e.code !== "ArrowDown")) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const delta = (e.shiftKey ? 0.1 : 0.02) * (e.code === "ArrowUp" ? 1 : -1);
                    const edited = dragToneBands(bands, sigma, ev, delta);
                    if (edited) writeBands(edited, ++nextGesture);
                  }} />
        ))}
      </svg>
      <Slider control={control} value={value} neutral={neutral}
              values={state.params} disabled={disabled}
              onChange={(v) => onFields({ smoothing: v === neutral ? defaultSigma : smoothingSigma(v) },
                                        true, "smoothing")} />
      {!weights && <div className="note" role="status">{t("darktable.the.interpolation.is.unstable.decrease.the.curve.smoothing.aadc5d610a")}</div>}
    </div>
  );
}
