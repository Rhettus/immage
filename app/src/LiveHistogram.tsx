// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useRef, useState } from "react";
import { computeHistogram, DEFAULT_SCOPE, drawScope, type Histogram } from "./histogram";
import { t } from "./i18n";
import { useThemes } from "./themes";

export function LiveHistogram({ image, paused }: { image: string; paused: boolean }) {
  const display = useRef<HTMLCanvasElement>(null);
  const sample = useRef<CanvasRenderingContext2D | null>(null);
  const histogram = useRef<Histogram | null>(null);
  const lastSample = useRef(-Infinity);
  const [ready, setReady] = useState(false);
  const theme = useThemes();

  useEffect(() => {
    const canvas = display.current;
    if (!canvas) return;
    const paint = () => drawScope(canvas, histogram.current, DEFAULT_SCOPE);
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    paint();
    return () => observer.disconnect();
  }, [theme]);

  return <section className="histogram tethering-histogram" aria-label={t("app.tethering.histogram")}
    data-histogram-ready={ready}>
    <div className="tethering-histogram-label">
      {t("app.tethering.histogram")}
      {paused && <span>{t("app.tethering.histogramPaused")}</span>}
    </div>
    <div className="hist-area"><canvas ref={display} aria-hidden="true" /></div>
    <img src={image} hidden alt="" onLoad={event => {
      const now = performance.now();
      if ((paused && ready) || now - lastSample.current < 200) return;
      const frame = event.currentTarget;
      if (!frame.naturalWidth || !frame.naturalHeight) return;
      if (!sample.current) {
        const canvas = document.createElement("canvas");
        canvas.width = 256;
        canvas.height = 192;
        sample.current = canvas.getContext("2d", { willReadFrequently: true });
      }
      const context = sample.current;
      if (!context || !display.current) return;
      lastSample.current = now;
      const { width, height } = context.canvas;
      context.drawImage(frame, 0, 0, width, height);
      histogram.current = computeHistogram(context.getImageData(0, 0, width, height).data, width, height);
      drawScope(display.current, histogram.current, DEFAULT_SCOPE);
      if (!ready) setReady(true);
    }} />
  </section>;
}
