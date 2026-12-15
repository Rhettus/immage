// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { useState } from "react";
import { type Zoom, type Placement, ZOOMS, ZOOM_MENU } from "./zoom";
import { t, formatNumber } from "./i18n";

const percent = (z: number) => formatNumber(z, { style: "percent", maximumFractionDigits: 0 });

// the whole image, the zoom levels, and a rectangle over the part the
// viewer shows; dragging the rectangle pans
export function Navigator({ thumb, zoom, placement: p, disabled, pin, onZoom, onPan }: {
  thumb: React.RefObject<HTMLCanvasElement | null>; zoom: Zoom; placement: Placement | null;
  pin?: React.ReactNode;
  disabled: boolean; onZoom: (z: Zoom) => void; onPan: (x: number, y: number, done: boolean) => void;
}) {
  // a numeric zoom no button names (the wheel, or a menu level)
  const custom = typeof zoom === "number" && zoom !== 0.5 && zoom !== 1;
  const [live, setLive] = useState<{ x: number; y: number } | null>(null);
  const zoomed = zoom !== "fit" && zoom !== "half" && p && p.scale > 0
    && (p.width < p.fullWidth * p.scale || p.height < p.fullHeight * p.scale);
  // the visible window as fractions of the image
  const rect = zoomed ? {
    w: Math.min(1, p.width / (p.fullWidth * p.scale)),
    h: Math.min(1, p.height / (p.fullHeight * p.scale)),
    x: p.x / (p.fullWidth * p.scale),
    y: p.y / (p.fullHeight * p.scale),
  } : null;
  const at = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  };
  const shown = rect && live
    ? { ...rect, x: live.x - rect.w / 2, y: live.y - rect.h / 2 } : rect;
  return (
    <div className="navigator">
      <div className="nav-head">
        <span>{t("library.navigator.title")}</span>
        <span className="nav-zoomset">
          <span className="segmented small nav-zooms">
            {ZOOMS.map(([z, label]) => (
              <button key={String(z)} className={z === zoom ? "active" : ""} disabled={disabled}
                      onClick={() => onZoom(z)}>{label ?? t(z === "fit" ? "library.toolbar.fit" : "library.navigator.fill")}</button>
            ))}
          </span>
          <select className={`nav-percent${custom ? " active" : ""}`} aria-label={t("library.navigator.percent")}
                  disabled={disabled} value={custom && ZOOM_MENU.includes(zoom) ? String(zoom) : ""}
                  onChange={(e) => { if (e.target.value) onZoom(Number(e.target.value)); }}>
            <option value="" hidden>{custom ? percent(zoom as number) : "%"}</option>
            {ZOOM_MENU.map((n) => <option key={n} value={String(n)}>{percent(n)}</option>)}
          </select>
        </span>
        {pin}
      </div>
      <div className="nav-image">
        <div className="nav-pic"
             onPointerDown={(e) => {
               if (!zoomed) return;
               (e.target as HTMLElement).setPointerCapture(e.pointerId);
               const a = at(e); setLive(a); onPan(a.x, a.y, false);
             }}
             onPointerMove={(e) => { if (live) { const a = at(e); setLive(a); onPan(a.x, a.y, false); } }}
             onPointerUp={(e) => { if (live) { const a = at(e); setLive(null); onPan(a.x, a.y, true); } }}>
          <canvas ref={thumb} />
          {shown && (
            <div className="nav-rect" style={{
              left: `${shown.x * 100}%`, top: `${shown.y * 100}%`,
              width: `${shown.w * 100}%`, height: `${shown.h * 100}%`,
            }} />
          )}
        </div>
      </div>
    </div>
  );
}
