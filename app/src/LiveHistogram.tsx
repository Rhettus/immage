// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useRef, useState } from "react";
import { clipColor, computeHistogram, DEFAULT_SCOPE, drawScope, type Histogram } from "./histogram";
import { formatNumber, t } from "./i18n";
import { useThemes } from "./themes";

export function LiveHistogram({ image, paused }: { image: string; paused: boolean }) {
  const display = useRef<HTMLCanvasElement>(null);
  const sample = useRef<CanvasRenderingContext2D | null>(null);
  const latestHistogram = useRef<Histogram | null>(null);
  const lastSample = useRef(-Infinity);
  const [histogram, setHistogram] = useState<Histogram | null>(null);
  const theme = useThemes();

  useEffect(() => {
    const canvas = display.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => drawScope(canvas, latestHistogram.current, DEFAULT_SCOPE));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (display.current) drawScope(display.current, histogram, DEFAULT_SCOPE);
  }, [histogram, theme]);

  return <section className="histogram tethering-histogram" aria-label={t("app.tethering.histogram")}
    data-histogram-ready={histogram !== null}>
    <div className="tethering-histogram-label">
      {t("app.tethering.histogram")}
      {paused && <span>{t("app.tethering.histogramPaused")}</span>}
    </div>
    <div className="hist-area">
      <canvas ref={display} aria-hidden="true" />
      {(["low", "high"] as const).map(end => {
        const color = clipColor(histogram, end);
        const share = end === "low" ? histogram?.shadowsClipped : histogram?.highlightsClipped;
        const label = t(end === "low" ? "fields.scope.shadows" : "fields.scope.highlights");
        const hint = share === undefined ? label : `${label} · ${formatNumber(share, {
          style: "percent", maximumFractionDigits: 2,
        })}`;
        return <span key={end} className={`clip clip-${end}`} role="img" title={hint} aria-label={hint}
          style={color ? { "--clip": color } as React.CSSProperties : undefined} />;
      })}
    </div>
    <img src={image} hidden alt="" onLoad={event => {
      const now = performance.now();
      if ((paused && histogram) || now - lastSample.current < 200) return;
      const frame = event.currentTarget;
      if (!frame.naturalWidth || !frame.naturalHeight) return;
      if (!sample.current) {
        const canvas = document.createElement("canvas");
        canvas.width = 256;
        canvas.height = 192;
        sample.current = canvas.getContext("2d", { willReadFrequently: true });
        if (sample.current) sample.current.imageSmoothingEnabled = false;
      }
      const context = sample.current;
      if (!context || !display.current) return;
      lastSample.current = now;
      const { width, height } = context.canvas;
      context.drawImage(frame, 0, 0, width, height);
      const next = computeHistogram(context.getImageData(0, 0, width, height).data, width, height);
      latestHistogram.current = next;
      setHistogram(next);
    }} />
  </section>;
}
