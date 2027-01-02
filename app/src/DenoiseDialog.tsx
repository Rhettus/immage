// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// AI Denoise's dialog, the same for the DNG and the edit in place: how much,
// before either is made (App.tsx). a piece of the photo at 1:1 shows the
// result: the engine renders it as it is, denoised, and denoised with its
// texture given back (ai_denoise_preview), and Amount and Detail mix the three
// here, at once. Sharpening is the photo's own, tried on a copy of its edit in
// the engine, which keeps the denoised piece and only renders it again, and so
// is Color noise. Amount and Color noise show, the rest folds under More
// controls. ⌥ held on a slider shows what it affects, as in Detail. the
// small photo beside it moves the piece, as the Navigator moves the view
import { useEffect, useRef, useState } from "react";
import type { EnhanceRecipe, ModuleEdit } from "./bindings";
import { commands } from "./commands";
import { fetchThumb, type ImageEntry } from "./library";
import { formatNumber, t } from "./i18n";
import type { Control } from "./manifest";
import { Chevron, Collapse } from "./Collapse";
import { Slider } from "./Controls";
import { SegmentedControl } from "./SegmentedControl";
import { settings } from "./settings";
import { useDialogFocus } from "./useDialogFocus";

const AMOUNT_KEY = "immage.denoiseAmount";
const DETAIL_KEY = "immage.denoiseDetail";
const COLOR_KEY = "immage.denoiseColor";
const MORE_KEY = "immage.denoiseMore";
const COMPARE_KEY = "immage.denoiseCompare";
type CompareMode = "single" | "split";
function loadCompare(): CompareMode {
  try { return settings.get(COMPARE_KEY) === "split" ? "split" : "single"; } catch { return "single"; }
}
function load(key: string, least: number, otherwise: number): number {
  try {
    const stored = settings.get(key);
    const v = Number(stored);
    return stored !== null && Number.isFinite(v) && v >= least && v <= 100 ? v : otherwise;
  } catch { return otherwise; }
}

export type DenoiseChoice = { amount: number; detail: number; color?: number; sharpening: Record<string, number> };
export type DenoiseSharpening = {
  controls: Control[];
  values: Record<string, number>;
  neutral: Record<string, number>;
  edits: (changed: Record<string, number>) => ModuleEdit[];
  maskOp: (id: string) => string;   // the module whose mask a Masking slider shows
};
// Color noise: what the previewed photo has, and the edit to try another
export type DenoiseColor = { value: number; edits: (value: number) => ModuleEdit[] };
// what ⌥ on a slider shows: the piece in gray, or where a module acts
type Peek = { kind: "gray" } | { kind: "mask"; op: string };
// a pause in a Sharpening drag this long shows it
const SHARPEN_WAIT = 150;
// the engine's answers while its one denoise is taken (ai.c,
// ai_denoise_busy_error), and how long before it is asked again
const BUSY = /AI Denoise is still (preparing|writing)/;
const BUSY_WAIT = 300;

// the preview box, in CSS pixels; the piece fills it at 1:1 device pixels,
// up to what the model takes in one tile
const BOX = 480;

// the piece asked for: its place, the settings to try, and the module whose mask it is instead
type Want = { u: number; v: number; sharp: Record<string, number>; color: number; mask: string | null };
type Piece = { width: number; height: number; rectW: number; rectH: number; before: Float32Array; after: Float32Array; rich: Float32Array };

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

export function DenoiseDialog({ thumb, imgid, path, explain = String, batch, center, prepare, onRun, onClose, shared, inPlace, sharpening, colorNoise, onUndo }: {
  inPlace?: { on?: boolean; amount?: number; detail?: number };   // the edit in place, as the photo has it
  sharpening?: DenoiseSharpening;   // the open photo's
  colorNoise?: DenoiseColor;        // none for several DNGs, which have no edit to hold it
  explain?: (error: unknown) => string;   // a refusal in words
  path: string;   // the previewed photo's
  shared?: EnhanceRecipe | null;
  onUndo?: () => void;
  thumb?: React.RefObject<HTMLCanvasElement | null>;
  imgid: number;
  batch?: { preview: ImageEntry; count: number; skipped: number };
  center: { u: number; v: number };          // where the piece starts: the view's center
  prepare: () => Promise<void>;              // the model, downloaded on first use
  onRun: (choice: DenoiseChoice) => void;
  onClose: () => void;
}) {
  const saved = shared?.denoise ?? null;
  // a shared DNG is denoised from the photo it was made from, or not at all
  const canPreview = shared?.base_available !== false;
  const [amount, setAmount] = useState(() => saved !== null ? Math.max(1, Math.round(saved * 100))
    : inPlace?.on ? Math.max(1, inPlace.amount ?? 100) : load(AMOUNT_KEY, 1, 100));
  const [detail, setDetail] = useState(() => saved !== null ? Math.round((shared?.detail ?? 0) * 100)
    : inPlace?.on ? inPlace.detail ?? 0 : load(DETAIL_KEY, 0, 0));
  // a photo denoised before keeps its own Color noise
  const [color, setColor] = useState(() => !colorNoise ? 0
    : colorNoise.value > 0 || saved !== null || inPlace?.on ? colorNoise.value : load(COLOR_KEY, 0, 0));
  const [sharp, setSharp] = useState<Record<string, number>>({});
  const [more, setMore] = useState(() => settings.get(MORE_KEY) === "1");
  const [peek, setPeek] = useState<Peek | null>(null);
  const [maskPiece, setMaskPiece] = useState<Piece | null>(null);
  const [noMask, setNoMask] = useState(false);
  const [piece, setPiece] = useState<Piece | null>(null);
  const [at, setAt] = useState(center);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [holding, setHolding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [compare, setCompare] = useState<CompareMode>(loadCompare);
  const [split, setSplit] = useState(0.5);
  const [sliding, setSliding] = useState(false);
  const view = useRef<HTMLCanvasElement>(null);
  const overview = useRef<HTMLCanvasElement>(null);
  const ready = useRef<Promise<void> | null>(null);
  const seq = useRef(0);
  // what the next piece is of, and whether one is on its way: the engine is
  // asked for one at a time, so a drag never queues renders behind it
  const want = useRef<Want>({ ...center, sharp: {}, color, mask: null });
  const running = useRef(false);

  // the wanted piece, until nothing newer is wanted; a newer request
  // overtakes an older one's reply
  const fetchPiece = async (next: Partial<Want>) => {
    want.current = { ...want.current, ...next };
    ++seq.current;
    if (next.u !== undefined || error) setBusy(true);
    setError(null);
    if (running.current) return;
    running.current = true;
    let n = -1;
    while (n !== seq.current && seq.current >= 0) {
      n = seq.current;
      const { u, v, sharp: tried, color: tint, mask } = want.current;
      try {
        ready.current ??= prepare();
        await ready.current;
        if (n !== seq.current) continue;
        const size = Math.round(BOX * (window.devicePixelRatio || 1));
        const edits = [...(colorNoise && tint !== colorNoise.value ? colorNoise.edits(tint) : []),
                       ...(Object.keys(tried).length ? sharpening?.edits(tried) ?? [] : [])];
        const buf = await commands.aiDenoisePreview(u, v, size, imgid, path, !!inPlace, edits, mask);
        // a mask already overtaken still shows, so that it follows a drag
        if (n !== seq.current && !(mask && seq.current >= 0 && want.current.mask === mask)) continue;
        const head = new DataView(buf, 0, 16);
        const width = head.getUint32(0, true), height = head.getUint32(4, true);
        const count = width * height * 3;
        const part = (k: number) => new Float32Array(buf, 16 + 4 * count * k, count);
        (mask ? setMaskPiece : setPiece)({
          width, height, rectW: head.getFloat32(8, true), rectH: head.getFloat32(12, true),
          before: part(0), after: part(1), rich: part(2),
        });
        setBusy(false);
      } catch (e) {
        // the photo's prepare stops for this dialog (aidenoiseQueue.ts, hold),
        // but only at the model's next tile
        if (BUSY.test(String(e))) {
          await new Promise((r) => window.setTimeout(r, BUSY_WAIT));
          if (seq.current >= 0) n = -1;
          continue;
        }
        // the piece on screen stands, and a line says why there is no mask
        if (mask) {
          if (n === seq.current) setNoMask(true);
          continue;
        }
        ready.current = null;
        if (n === seq.current) {
          setError(explain(e));
          setBusy(false);
        }
      }
    }
    running.current = false;
  };
  useEffect(() => {
    if (canPreview) void fetchPiece({ u: center.u, v: center.v });
    // closed: no reply is wanted, and no other piece
    return () => { seq.current = -1; };
  }, []);
  const maskOp = peek?.kind === "mask" ? peek.op : null;
  const tried = useRef({ sharp, color, maskOp });
  useEffect(() => {
    const was = tried.current;
    if ((was.sharp === sharp && was.color === color && was.maskOp === maskOp) || !canPreview) return;
    tried.current = { sharp, color, maskOp };
    // the mask follows the drag, one at a time (fetchPiece)
    if (maskOp) return void fetchPiece({ sharp, color, mask: maskOp });
    setMaskPiece(null);
    setNoMask(false);
    const timer = window.setTimeout(() => void fetchPiece({ sharp, color, mask: null }), SHARPEN_WAIT);
    return () => window.clearTimeout(timer);
  }, [sharp, color, maskOp]);
  const peekOf = (c: Control) => c.optionPreview && canPreview
    ? (on: boolean) => setPeek(!on ? null : c.optionPreview === "gray" ? { kind: "gray" }
                                         : { kind: "mask", op: sharpening!.maskOp(c.id) })
    : undefined;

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

  // the mix, redrawn as Amount moves; held, the piece without the denoise;
  // in split mode, before on the left of the divider and after on the right
  useEffect(() => {
    const c = view.current;
    const mask = maskOp ? maskPiece : null;
    const shown = mask ?? piece;
    if (!c || !shown) return;
    const raf = requestAnimationFrame(() => {
      const { width, height, before, after, rich } = shown;
      c.width = width;
      c.height = height;
      const dpr = window.devicePixelRatio || 1;
      c.style.width = `${width / dpr}px`;
      c.style.height = `${height / dpr}px`;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      const img = ctx.createImageData(width, height);
      const isSplit = compare === "split" && !mask && peek?.kind !== "gray";
      const splitX = isSplit ? Math.round(width * split) : -1;
      const aFull = holding && !isSplit ? 0 : amount / 100;
      const d = detail / 100;
      const px = img.data;
      for (let i = 0, o = 0, col = 0; i < before.length; i += 3, o += 4) {
        const a = isSplit && col < splitX ? 0 : aFull;
        const b = 1 - a;
        for (let k = 0; k < 3; k++) {
          const x = b * before[i + k] + a * (after[i + k] + d * (rich[i + k] - after[i + k]));
          px[o + k] = TO_SRGB[x <= 0 ? 0 : x >= 1 ? LUT_SIZE : (x * LUT_SIZE) | 0];
        }
        if (peek?.kind === "gray") px[o] = px[o + 1] = px[o + 2] = 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2];
        px[o + 3] = 255;
        if (++col === width) col = 0;
      }
      ctx.putImageData(img, 0, 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [piece, maskPiece, peek, amount, detail, holding, compare, split]);

  // the denoise is made again from its base file, which is gone
  const blocked = shared?.base_available === false;
  const toggleMore = () => {
    try { settings.set(MORE_KEY, more ? "0" : "1"); } catch { /* not kept */ }
    setMore(!more);
  };
  const chooseCompare = (next: CompareMode) => {
    try { settings.set(COMPARE_KEY, next); } catch { /* not kept */ }
    setCompare(next);
    setHolding(false);
  };
  // the split is a part of the picture, which can be narrower than its box
  const splitAt = (clientX: number) => {
    const r = view.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return split;
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };
  const pieceWidth = (piece?.width ?? 0) / (window.devicePixelRatio || 1);
  const run = () => {
    try {
      settings.set(AMOUNT_KEY, String(amount));
      settings.set(DETAIL_KEY, String(detail));
      if (colorNoise) settings.set(COLOR_KEY, String(color));
    } catch { /* not kept */ }
    onRun({ amount, detail, ...(colorNoise ? { color } : {}), sharpening: sharp });
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const on = e.target as HTMLInputElement;
      // a number typed into a slider's value: its own Enter and Escape
      if (on?.type === "text" || on?.type === "number") return;
      if (e.key === "Escape") onClose();
      // Enter on a button, such as Cancel or Undo denoise, is that button's own press
      else if (e.key === "Enter" && !blocked && on?.tagName !== "BUTTON") run();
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
          {canPreview && <div className="denoise-preview-col">
            <div className={`denoise-view${compare === "split" ? " split" : ""}`}
                 title={compare === "single" ? t("dialogs.denoise.holdToCompare") : undefined}
                 onPointerDown={() => { if (compare === "single") setHolding(true); }}
                 onPointerUp={() => setHolding(false)}
                 onPointerLeave={() => setHolding(false)}>
              <canvas ref={view} />
              {(busy || error) && (
                <div className={`denoise-state${error ? " error" : ""}`}>{error ?? t("dialogs.denoise.previewing")}</div>
              )}
              {noMask && <div className="denoise-tag">{t("dialogs.denoise.noMask")}</div>}
              {compare === "single" && holding && piece && <div className="denoise-tag">{t("dialogs.common.before")}</div>}
              {compare === "split" && piece && !maskOp && peek?.kind !== "gray" && <>
                <div className="split-label left">{t("app.beforeAfter.before")}</div>
                <div className="split-label right">{t("app.beforeAfter.after")}</div>
                <div className="split-bar" style={{ left: `calc(50% + ${(split - 0.5) * pieceWidth}px)` }}
                     role="slider" tabIndex={0} aria-label={t("dialogs.denoise.splitLabel")}
                     aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(split * 100)}
                     onPointerDown={(e) => {
                       e.stopPropagation();
                       (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                       setSliding(true);
                       setSplit(splitAt(e.clientX));
                     }}
                     onPointerMove={(e) => { if (sliding) setSplit(splitAt(e.clientX)); }}
                     onPointerUp={(e) => {
                       if (!sliding) return;
                       setSliding(false);
                       setSplit(splitAt(e.clientX));
                     }}
                     onKeyDown={(e) => {
                       if (e.code === "ArrowLeft") { e.preventDefault(); setSplit((s) => Math.max(0, +(s - 0.05).toFixed(2))); }
                       else if (e.code === "ArrowRight") { e.preventDefault(); setSplit((s) => Math.min(1, +(s + 0.05).toFixed(2))); }
                     }}>
                  <div className="split-grip" />
                </div>
              </>}
            </div>
            <div className="denoise-compare-bar">
              <SegmentedControl
                size="small"
                inline
                label={t("dialogs.denoise.compareMode")}
                value={compare}
                onChange={chooseCompare}
                options={[
                  { value: "single", label: t("dialogs.denoise.viewSingle") },
                  { value: "split", label: t("dialogs.denoise.viewSplit") },
                ]}
              />
              <span className="note-plain">
                {t(compare === "split" ? "dialogs.denoise.dragDivider" : "dialogs.denoise.holdToCompare")}
              </span>
            </div>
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
                     void fetchPiece({ u: p.u, v: p.v });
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
            <div className="row" title={t("dialogs.denoise.detailHint")}>
              <label className="k" htmlFor="denoise-detail">{t("dialogs.denoise.detail")}</label>
              <input id="denoise-detail" type="range" disabled={blocked} min={0} max={100} step={1} value={detail}
                     onChange={(e) => setDetail(Number(e.target.value))} />
              <span className="num">{formatNumber(detail)}</span>
            </div>
            {colorNoise && <div className="row" title={t("dialogs.denoise.colorHint")}>
              <label className="k" htmlFor="denoise-color">{t("dialogs.denoise.color")}</label>
              <input id="denoise-color" type="range" disabled={blocked} min={0} max={100} step={1} value={color}
                     onChange={(e) => setColor(Number(e.target.value))} />
              <span className="num">{formatNumber(color)}</span>
            </div>}
            {canPreview && !!sharpening?.controls.length && <section className="denoise-sharpening">
              <button className="denoise-sharpening-head" aria-expanded={more} onClick={toggleMore}>
                <Chevron open={more} />{t("dialogs.denoise.sharpening")}
              </button>
              <Collapse open={more}>
                {sharpening.controls.map((c) => (
                  <Slider key={c.id} control={c} value={sharp[c.id] ?? sharpening.values[c.id]} neutral={sharpening.neutral[c.id]}
                          values={{ ...sharpening.values, ...sharp }} disabled={false} onOption={peekOf(c)}
                          onChange={(v) => setSharp((old) => ({ ...old, [c.id]: v }))} />
                ))}
              </Collapse>
            </section>}
            {batch ? <>
              <p className="note-plain">{t(inPlace ? "dialogs.denoise.inplaceCount" : "dialogs.denoise.batchCount", {
                n: batch.count, count: formatNumber(batch.count),
              })}</p>
              {batch.skipped > 0 && <p className="note-plain">{t("dialogs.denoise.skipped", {
                n: batch.skipped, count: formatNumber(batch.skipped),
              })}</p>}
            </> : <p className="note-plain">{t(shared?.base_available === false ? "app.enhance.baseNeeded"
                : inPlace ? "dialogs.denoise.inplaceHint" : shared ? "app.enhance.updateDenoise" : "app.enhance.denoiseHint")}</p>}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
          {saved !== null && <button className="btn" onClick={onUndo}
            disabled={!shared?.base_available && !!shared?.removals.length}>{t("app.enhance.undoDenoise")}</button>}
          {inPlace?.on && <button className="btn" onClick={onUndo}>{t("app.enhance.undoDenoise")}</button>}
          <button className="btn primary" disabled={blocked} onClick={run}>{t("dialogs.denoise.action")}</button>
        </div>
      </div>
    </div>
  );
}
