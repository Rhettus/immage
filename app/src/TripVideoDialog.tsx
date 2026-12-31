// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what a trip's video is to look like: its shape and size, its speed, and what is drawn on the map
import { useId, useState } from "react";
import { t } from "./i18n";
import { SegmentedControl } from "./SegmentedControl";
import { settings as store } from "./settings";
import type { VideoSettings, VideoShape } from "./tripVideo";
import { useDialogFocus } from "./useDialogFocus";

const KEY = "immage.tripVideo";
const DEFAULTS: VideoSettings = { shape: "wide", size: 1080, speed: 1, plane: true, route: true, names: true, photos: true };
const SHAPES: VideoShape[] = ["wide", "square", "vertical"], SPEEDS = [0.6, 1, 1.8];
function stored(): VideoSettings {
  try {
    const s = { ...DEFAULTS, ...JSON.parse(store.get(KEY) ?? "{}") as Partial<VideoSettings> };
    return SHAPES.includes(s.shape) && SPEEDS.includes(s.speed) && (s.size === 1080 || s.size === 2160) ? s : DEFAULTS;
  } catch { return DEFAULTS; }
}

export function TripVideoDialog({ length, onExport, onClose }: {
  /** how long the video is at a speed, as text */
  length: (speed: number) => string;
  onExport: (settings: VideoSettings) => void;
  onClose: () => void;
}) {
  const [s, setS] = useState(stored);
  const ref = useDialogFocus(onClose), id = useId();
  const set = (patch: Partial<VideoSettings>) => setS({ ...s, ...patch });
  const check = (key: "plane" | "route" | "photos" | "names", label: string) => (
    <label className="row check"><input type="checkbox" checked={s[key]} onChange={(e) => set({ [key]: e.target.checked })} />{label}</label>
  );
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby={id} data-trip-video>
        <div className="modal-head"><h2 id={id}>{t("map.video.title")}</h2></div>
        <div className="modal-body">
          <div className="row"><span className="k">{t("map.video.shape")}</span>
            <SegmentedControl<VideoShape> wrap label={t("map.video.shape")} value={s.shape} onChange={(shape) => set({ shape })}
              options={[{ value: "wide", label: t("map.video.wide") }, { value: "square", label: t("map.video.square") }, { value: "vertical", label: t("map.video.vertical") }]} /></div>
          <div className="row"><span className="k">{t("map.video.size")}</span>
            <SegmentedControl<1080 | 2160> wrap label={t("map.video.size")} value={s.size} onChange={(size) => set({ size })}
              options={[{ value: 1080, label: "1080p" }, { value: 2160, label: "4K" }]} /></div>
          <div className="row"><span className="k">{t("map.video.speed")}</span>
            <SegmentedControl<number> wrap label={t("map.video.speed")} value={s.speed} onChange={(speed) => set({ speed })}
              options={[{ value: 0.6, label: t("map.video.slow") }, { value: 1, label: t("map.video.normal") }, { value: 1.8, label: t("map.video.fast") }]} />
            <span className="map-time">{length(s.speed)}</span></div>
          <h3>{t("map.video.show")}</h3>
          {check("route", t("map.video.route"))}
          {check("plane", t("map.video.plane"))}
          {check("photos", t("map.video.photos"))}
          {check("names", t("map.video.names"))}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
          <button className="btn primary" autoFocus onClick={() => { store.set(KEY, JSON.stringify(s)); onExport(s); }}>{t("map.video.export")}</button>
        </div>
      </div>
    </div>
  );
}
