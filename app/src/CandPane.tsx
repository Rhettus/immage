// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The editor's Compare candidate (B): the right half beside the open photo (A). B shares A's zoom, each photo at the
// same scale of its own pixels (Fit is each one's own), and sits where A's position and the offset between them put
// it (compareAlign.ts). A's view places it with every frame (`placeRef`); the pointer handlers in App.tsx pan and
// zoom A from B through `geom`. Its photo loads the way the culling lightbox's does (comparePane.ts): the cached
// preview at once, the full photo once zoomed in, and nothing sooner than `gate` allows.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePane } from "./comparePane";
import type { Size } from "./cullLightbox";
import { fitScaleOf, followB, partnerScale, type Pt } from "./compareAlign";
import type { ImageEntry } from "./library";
import { t } from "./i18n";

// B as placed: its photo's pixels, device pixels per photo pixel, the photo point at the pane's centre, the pane's CSS size
export type CandGeom = { w: number; h: number; scale: number; cx: number; cy: number; width: number; height: number };
// A as drawn: its scale (device pixels per photo pixel) and Fit, whether it is at or under Fit, and its centre
export type AView = { z: number; fitA: number; centered: boolean; center: Pt };

export function CandPane({ entry, full, margin, gate, thumbnail, prepare, view, offset, geom, placeRef }: {
  entry: ImageEntry | null; full: boolean; margin: number;
  gate: (stale: () => boolean) => Promise<void>;
  thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void>;
  view: () => AView | null; offset: React.RefObject<Pt>;
  geom: React.RefObject<CandGeom | null>; placeRef: React.RefObject<(() => void) | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  useEffect(() => { setSize(null); }, [entry?.imgid]);
  const state = usePane(entry, box, canvas, full, thumbnail, prepare,
    (s) => setSize((o) => (o && o.w === s.w && o.h === s.h && o.bw === s.bw ? o : s)), gate);
  const place = () => {
    const el = box.current, cv = canvas.current, s = sizeRef.current, a = view();
    if (!el || !cv || !s || !a) { geom.current = null; return; }
    const dpr = window.devicePixelRatio || 1, W = el.clientWidth, H = el.clientHeight;
    const scale = partnerScale(a.z, a.fitA, fitScaleOf(W * dpr, H * dpr, 2 * margin * dpr, s));
    // at Fit (or under) the photo is centred; zoomed, A's centre moved by the offset
    const f = a.centered ? { x: 0.5, y: 0.5 } : followB(a.center, offset.current);
    const cw = (s.w * scale) / dpr, ch = (s.h * scale) / dpr;
    // a photo that fits the pane on an axis stays centred on it; one just larger has its centre held where it
    // still covers the pane, so it eases out of the middle instead of jumping to A's point
    const hold = (v: number, size: number, pane: number) => {
      if (size <= pane) return 0.5;
      const edge = pane / (2 * size);
      return Math.min(1 - edge, Math.max(edge, v));
    };
    const c = { x: hold(f.x, cw, W), y: hold(f.y, ch, H) };
    cv.style.width = `${cw}px`; cv.style.height = `${ch}px`;
    cv.style.transform = `translate(${W / 2 - c.x * cw}px, ${H / 2 - c.y * ch}px)`;
    geom.current = { w: s.w, h: s.h, scale, cx: c.x, cy: c.y, width: W, height: H };
  };
  placeRef.current = place;
  useLayoutEffect(place);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => placeRef.current?.());
    ro.observe(el);
    return () => { ro.disconnect(); geom.current = null; placeRef.current = null; };
  }, []);
  return <div className="cand-pane" ref={box} title={t("app.compare.panHint")}>
    <canvas ref={canvas} className={size ? "" : "loading"} />
    {!size && <span className="cand-wait">{state === "failed" ? t("app.status.noPhotoPreview") : t("app.compare.rendering")}</span>}
  </div>;
}
