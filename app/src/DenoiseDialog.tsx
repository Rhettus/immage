// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// AI Denoise's dialog, as Lightroom's Denoise asks: how much, before
// darktable's raw denoise writes the new DNG (App.tsx, runDenoise). a piece
// of the photo at 1:1 shows the result, as darktable's neural restore
// previews it: the engine renders the piece without and with the denoise
// once (ai_denoise_preview), and Amount mixes the two here, at once. the
// small photo beside it moves the piece, as the Navigator moves the view
import { useEffect, useRef, useState } from "react";
import type { EnhanceRecipe } from "./bindings";
import { commands } from "./commands";
import { fetchThumb, type ImageEntry } from "./library";
import { formatNumber, t } from "./i18n";
import { settings } from "./settings";
import { useDialogFocus } from "./useDialogFocus";

const AMOUNT_KEY = "immage.denoiseAmount";
function loadAmount(): number {
  try {
    const v = Number(settings.get(AMOUNT_KEY));
    return Number.isFinite(v) && v > 0 && v <= 100 ? v : 100;
  } catch { return 100; }
}

// the preview box, in CSS pixels; the piece fills it at 1:1 device pixels,
// up to what the model takes in one tile
const BOX = 480;

type Piece = { width: number; height: number; rectW: number; rectH: number; before: Float32Array; after: Float32Array };

// linear to sRGB 8-bit, for the mix: the engine's pixels are linear Rec.709
const LUT_SIZE = 4096;
const TO_SRGB = (() => {
  const t = new Uint8ClampedArray(LUT_SIZE + 1);
  for (let i = 0; i <= LUT_SIZE; i++) {
    const x = i / LUT_SIZE;
    t[i] = Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  }
  return t;
})();

export function DenoiseDialog({ thumb, imgid, batch, center, prepare, onRun, onClose, shared, onUndo }: {
  shared?: EnhanceRecipe | null;
  onUndo?: () => void;
  thumb?: React.RefObject<HTMLCanvasElement | null>;
  imgid: number;
  batch?: { preview: ImageEntry; count: number; skipped: number };
  center: { u: number; v: number };          // where the piece starts: the view's center
  prepare: () => Promise<void>;              // the model, downloaded on first use
  onRun: (amount: number) => void;
  onClose: () => void;
}) {
  const saved = shared?.denoise ?? null;
  const canPreview = !shared;
  const [amount, setAmount] = useState(() => saved === null ? loadAmount() : Math.max(1, Math.round(saved * 100)));
  const [piece, setPiece] = useState<Piece | null>(null);
  const [at, setAt] = useState(center);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const view = useRef<HTMLCanvasElement>(null);
  const overview = useRef<HTMLCanvasElement>(null);
  const ready = useRef<Promise<void> | null>(null);
  const seq = useRef(0);

  // the piece at (u, v); a newer request overtakes an older one's reply
  const fetchPiece = async (u: number, v: number) => {
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      ready.current ??= prepare();
      await ready.current;
      if (n !== seq.current) return;
      const size = Math.round(BOX * (window.devicePixelRatio || 1));
      const buf = await commands.aiDenoisePreview(u, v, size, imgid, batch?.preview.path ?? null);
      if (n !== seq.current) return;
      const head = new DataView(buf, 0, 16);
      const width = head.getUint32(0, true), height = head.getUint32(4, true);
      const count = width * height * 3;
      setPiece({
        width, height, rectW: head.getFloat32(8, true), rectH: head.getFloat32(12, true),
        before: new Float32Array(buf, 16, count), after: new Float32Array(buf, 16 + 4 * count, count),
      });
    } catch (e) {
      ready.current = null;
      if (n === seq.current) setError(String(e));
    } finally {
      if (n === seq.current) setBusy(false);
    }
  };
  useEffect(() => {
    if (canPreview) void fetchPiece(center.u, center.v);
    return () => { ++seq.current; };
  }, []);

  const previewPhoto = batch?.preview;
  // Use the Navigator image in the editor or a thumbnail of the selected RAW.
  useEffect(() => {
    const dst = overview.current;
    if (!dst) return;
    const draw = (src: HTMLCanvasElement | ImageBitmap) => {
      if (!src.width) return;
      dst.width = src.width;
      dst.height = src.height;
      dst.getContext("2d")?.drawImage(src, 0, 0);
    };
    if (thumb?.current) draw(thumb.current);
    if (!previewPhoto) return;
    let active = true;
    void fetchThumb(previewPhoto.imgid, 256, previewPhoto).then((bitmap) => {
      if (active) draw(bitmap);
      bitmap.close();
    }).catch(() => {});
    return () => { active = false; };
  }, [thumb, previewPhoto]);

  // the mix, redrawn as Amount moves; held, the piece without the denoise
  useEffect(() => {
    const c = view.current;
    if (!c || !piece) return;
    const raf = requestAnimationFrame(() => {
      const { width, height, before, after } = piece;
      c.width = width;
      c.height = height;
      const dpr = window.devicePixelRatio || 1;
      c.style.width = `${width / dpr}px`;
      c.style.height = `${height / dpr}px`;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      const img = ctx.createImageData(width, height);
      const a = holding ? 0 : amount / 100, b = 1 - a;
      const px = img.data;
      for (let i = 0, o = 0; i < before.length; i += 3, o += 4) {
        for (let k = 0; k < 3; k++) {
          const x = b * before[i + k] + a * after[i + k];
          px[o + k] = TO_SRGB[x <= 0 ? 0 : x >= 1 ? LUT_SIZE : (x * LUT_SIZE) | 0];
        }
        px[o + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [piece, amount, holding]);

  // the denoise is made again from its base file, which is gone
  const blocked = shared?.base_available === false;
  const run = () => {
    try { settings.set(AMOUNT_KEY, String(amount)); } catch { /* not kept */ }
    onRun(amount);
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      // Enter on a button, such as Cancel or Undo denoise, is that button's own press
      else if (e.key === "Enter" && !blocked && (e.target as HTMLElement).tagName !== "BUTTON") run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // a point on the small photo, kept so the piece stays inside it
  const rw = piece?.rectW ?? 0, rh = piece?.rectH ?? 0;
  const pointAt = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const keep = (x: number, half: number) => Math.min(1 - half, Math.max(half, x));
    return { u: keep((e.clientX - r.left) / r.width, rw / 2), v: keep((e.clientY - r.top) / r.height, rh / 2) };
  };

  const dialogRef = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="modal denoise" role="dialog" aria-modal="true" aria-labelledby="denoise-title">
        <div className="modal-head"><h2 id="denoise-title">{t("dialogs.denoise.title")}</h2></div>
        <div className="modal-body denoise-body">
          {canPreview && <div className="denoise-view" title={t("dialogs.denoise.holdToCompare")}
               onPointerDown={() => setHolding(true)} onPointerUp={() => setHolding(false)}
               onPointerLeave={() => setHolding(false)}>
            <canvas ref={view} />
            {(busy || error) && (
              <div className={`denoise-state${error ? " error" : ""}`}>{error ?? t("dialogs.denoise.previewing")}</div>
            )}
            {holding && piece && <div className="denoise-tag">{t("dialogs.common.before")}</div>}
          </div>}
          <div className="denoise-side">
            {canPreview && <><div className="nav-image denoise-overview">
              <div className="nav-pic"
                   onPointerDown={(e) => {
                     (e.target as HTMLElement).setPointerCapture(e.pointerId);
                     setDragging(true);
                     setAt(pointAt(e));
                   }}
                   onPointerMove={(e) => { if (dragging) setAt(pointAt(e)); }}
                   onPointerUp={(e) => {
                     if (!dragging) return;
                     setDragging(false);
                     const p = pointAt(e);
                     setAt(p);
                     void fetchPiece(p.u, p.v);
                   }}>
                <canvas ref={overview} />
                {piece && (
                  <div className="nav-rect" style={{
                    left: `${(at.u - rw / 2) * 100}%`, top: `${(at.v - rh / 2) * 100}%`,
                    width: `${rw * 100}%`, height: `${rh * 100}%`,
                  }} />
                )}
              </div>
            </div>
            <p className="note-plain">{t("dialogs.denoise.dragPreview")}</p></>}
            <div className="row">
              <label className="k" htmlFor="denoise-amount">{t("dialogs.denoise.amount")}</label>
              <input id="denoise-amount" type="range" disabled={blocked} min={1} max={100} step={1} value={amount}
                     onChange={(e) => setAmount(Number(e.target.value))} />
              <span className="num">{formatNumber(amount)}</span>
            </div>
            {batch ? <>
              <p className="note-plain">{t("dialogs.denoise.batchCount", {
                n: batch.count, count: formatNumber(batch.count),
              })}</p>
              {batch.skipped > 0 && <p className="note-plain">{t("dialogs.denoise.skipped", {
                n: batch.skipped, count: formatNumber(batch.skipped),
              })}</p>}
            </> : <p className="note-plain">{t(shared?.base_available === false ? "app.enhance.baseNeeded"
                : shared ? "app.enhance.updateDenoise" : "app.enhance.denoiseHint")}</p>}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
          {saved !== null && <button className="btn" onClick={onUndo}
            disabled={!shared?.base_available && !!shared?.removals.length}>{t("app.enhance.undoDenoise")}</button>}
          <button className="btn primary" disabled={blocked} onClick={run}>{t("dialogs.denoise.action")}</button>
        </div>
      </div>
    </div>
  );
}
