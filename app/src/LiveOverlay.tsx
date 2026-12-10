import { useEffect, useRef, useState, type RefObject } from "react";
import { fetchThumb } from "./library";
import type { ImageEntry } from "./library";
import { formatNumber, t } from "./i18n";
import settingsStore from "./settings";
import { toStage, type ViewTransform } from "./liveViewTransform";

// Overlay of a library photo on the live view (onion skin): a bitmap drawn over
// the frame with an opacity, a blend mode and, optionally, one side of a split line.

export const BLEND_MODES = ["normal", "difference", "overlay", "lighten", "darken"] as const;
export type BlendMode = typeof BLEND_MODES[number];
export type OverlaySettings = { opacity: number; mode: BlendMode; split: boolean; at: number };

const KEY = "immage.liveOverlay";
const DEFAULTS: OverlaySettings = { opacity: 50, mode: "normal", split: false, at: 0.5 };
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function loadOverlay(): OverlaySettings {
  try {
    const raw = JSON.parse(settingsStore.get(KEY) ?? "null");
    const opacity = Number(raw?.opacity), at = Number(raw?.at);
    return {
      opacity: Number.isFinite(opacity) ? clamp(Math.round(opacity), 0, 100) : DEFAULTS.opacity,
      mode: BLEND_MODES.includes(raw?.mode) ? raw.mode : DEFAULTS.mode,
      split: raw?.split === true,
      at: Number.isFinite(at) ? clamp(at, 0, 1) : DEFAULTS.at,
    };
  } catch { return DEFAULTS; }
}
export const saveOverlay = (s: OverlaySettings) => settingsStore.set(KEY, JSON.stringify(s));

// the photo as a bitmap at about 1600 px, loaded while `on`; closed when replaced
export function useOverlayBitmap(photo: ImageEntry | null | undefined, on: boolean) {
  const [state, setState] = useState<{ bitmap: ImageBitmap | null; failed: boolean }>({ bitmap: null, failed: false });
  const imgid = photo?.imgid;
  useEffect(() => {
    if (!on || !photo) { setState({ bitmap: null, failed: false }); return; }
    let stale = false;
    let made: ImageBitmap | null = null;
    setState({ bitmap: null, failed: false });
    fetchThumb(photo.imgid, 1600, photo, false, true).then(bitmap => {
      if (stale) { bitmap.close(); return; }
      made = bitmap;
      setState({ bitmap, failed: false });
    }, () => { if (!stale) setState({ bitmap: null, failed: true }); });
    return () => { stale = true; made?.close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, imgid, photo?.version]);
  return state;
}

type Box = { left: number; top: number; width: number; height: number };

// drawn inside the stage, over the frame's picture area (`box`), under the focus frame and crop
export function OverlayLayer({ bitmap, settings, box }: { bitmap: ImageBitmap; settings: OverlaySettings; box: Box }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    el.width = bitmap.width;
    el.height = bitmap.height;
    el.getContext("2d")?.drawImage(bitmap, 0, 0);
  }, [bitmap]);
  return <div className="om-live-overlay" aria-hidden="true"
    style={{ left: box.left, top: box.top, width: box.width, height: box.height }}>
    <canvas ref={canvas} className="om-live-overlay-img" style={{
      opacity: settings.opacity / 100,
      mixBlendMode: settings.mode === "normal" ? undefined : settings.mode,
      clipPath: settings.split ? `inset(0 0 0 ${settings.at * 100}%)` : undefined,
    }} />
  </div>;
}

// the draggable split line; the overlay shows to its right (in the frame's own axes)
export function SplitHandle({ at, box, stage, transform, onChange }: {
  at: number; box: Box; stage: RefObject<HTMLDivElement | null>; transform: ViewTransform;
  onChange: (at: number) => void;
}) {
  const move = (clientX: number, clientY: number) => {
    const el = stage.current;
    if (!el || !box.width) return;
    const r = el.getBoundingClientRect();
    const p = toStage(transform, r.left + r.width / 2, r.top + r.height / 2, clientX, clientY);
    onChange(clamp((p.x + el.offsetWidth / 2 - box.left) / box.width, 0, 1));
  };
  const label = t("app.tethering.overlaySplitHandle");
  return <div className="om-live-split" role="slider" tabIndex={0} aria-label={label} title={label}
    aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at * 100)}
    style={{ left: box.left + at * box.width - 8, top: box.top, height: box.height }}
    onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); move(event.clientX, event.clientY); }}
    onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event.clientX, event.clientY); }}
    onKeyDown={event => {
      const step = event.code === "ArrowLeft" ? -0.02 : event.code === "ArrowRight" ? 0.02 : 0;
      if (!step) return;
      event.preventDefault();
      // arrows move the line on screen; the transform may mirror its axis
      onChange(clamp(at + step * (transform.flip ? -1 : 1) * (transform.turns === 2 ? -1 : 1), 0, 1));
    }}><span /></div>;
}

export function OverlayControls({ settings, onChange, status }: {
  settings: OverlaySettings; onChange: (next: OverlaySettings) => void; status: string;
}) {
  return <div className="om-live-overlay-controls">
    <label className="om-overlay-row">
      <span>{t("app.tethering.overlayOpacity")}</span>
      <input type="range" min={0} max={100} step={1} value={settings.opacity}
        aria-valuetext={formatNumber(settings.opacity / 100, { style: "percent" })}
        onChange={event => onChange({ ...settings, opacity: Number(event.target.value) })} />
      <output>{formatNumber(settings.opacity / 100, { style: "percent" })}</output>
    </label>
    <label className="om-overlay-row">
      <span>{t("app.tethering.overlayBlend")}</span>
      <select value={settings.mode} onChange={event => onChange({ ...settings, mode: event.target.value as BlendMode })}>
        {BLEND_MODES.map(mode => <option key={mode} value={mode}>{t(`app.tethering.overlayBlend_${mode}`)}</option>)}
      </select>
    </label>
    <label className="om-overlay-split">
      <input type="checkbox" checked={settings.split}
        onChange={event => onChange({ ...settings, split: event.target.checked })} />
      <span>{t("app.tethering.overlaySplit")}</span>
    </label>
    {status && <div role="status">{status}</div>}
  </div>;
}
