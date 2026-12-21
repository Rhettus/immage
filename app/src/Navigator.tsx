// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { type Zoom, type Placement, ZOOMS, ZOOM_MENU } from "./zoom";
import { t, formatNumber } from "./i18n";
import { SegmentedControl } from "./SegmentedControl";
import { settings } from "./settings";

const percent = (z: number) => formatNumber(z, { style: "percent", maximumFractionDigits: 0 });
const PICK = "immage.navZoom";
const loadPick = () => { const n = Number(settings.get(PICK)); return ZOOM_MENU.includes(n) ? n : 3; };

// the whole image, the zoom levels, and a rectangle over the part the
// viewer shows; dragging the rectangle pans
export function Navigator({ thumb, zoom, placement: p, disabled, tools, onZoom, onPan }: {
  thumb: React.RefObject<HTMLCanvasElement | null>; zoom: Zoom; placement: Placement | null;
  tools?: React.ReactNode;
  disabled: boolean; onZoom: (z: Zoom) => void; onPan: (x: number, y: number, done: boolean) => void;
}) {
  // the split button's face: the menu level last picked
  const [pick, setPick] = useState(loadPick);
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
    ? { ...rect, x: Math.max(0, Math.min(1 - rect.w, live.x - rect.w / 2)),
                 y: Math.max(0, Math.min(1 - rect.h, live.y - rect.h / 2)) } : rect;
  return (
    <div className="navigator">
      <div className="nav-head">
        <span>{t("library.navigator.title")}</span>
        <span className="nav-zoomset">
          <SegmentedControl
            inline
            role="group"
            size="small"
            wrap
            className="nav-zooms"
            value={zoom}
            onChange={(v) => onZoom(v as Zoom)}
            options={ZOOMS.map(([z, label]) => ({
              value: z,
              label: label ?? t(z === "fit" ? "library.toolbar.fit" : "library.navigator.fill"),
              disabled,
            }))}
          />
          <span className={`nav-split${zoom === pick ? " active" : ""}`}>
            <button className="nav-pick" disabled={disabled} onClick={() => onZoom(pick)}>{percent(pick)}</button>
            {/* the value stays empty, so picking the level already on the face still zooms */}
            <select className="nav-more" aria-label={t("library.navigator.percent")} disabled={disabled} value=""
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (!n) return;
                      setPick(n); settings.set(PICK, String(n)); onZoom(n);
                    }}>
              <option value="" hidden></option>
              {ZOOM_MENU.map((n) => <option key={n} value={String(n)}>{percent(n)}</option>)}
            </select>
            <ChevronDown size={11} aria-hidden="true" />
          </span>
        </span>
        {tools && <div className="head-tools">{tools}</div>}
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
