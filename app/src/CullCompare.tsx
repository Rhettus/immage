// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Compare set: every frame of one set of look-alikes side by side, to judge them against each other. A
// modal over the grid (the lightbox's backdrop and focus rules): 2 to 4 frames in one row, 5 to 8 in two,
// more than 8 shows the first 8 (Best first) and a "Show all" that scrolls the same grid. Zoom and pan are
// one transform shared by all frames (wheel to zoom, drag to pan, 0 fits). Y or A keeps, N or D rejects and B makes
// best the focused frame (1 to 8 focus one, the arrows move), each one review edit (cullEdits.ts) like the
// lightbox inspector's, so the grid under the dialog is already up to date when it closes and Undo has them. Names, badges and
// buttons are at fixed places, so a decision changes a color and a word, never a size.
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CullChange } from "./commands";
import { badgeOf, compareColumns, compareFrames, decisionKey } from "./cullModel";
import { compareKey, digitOf } from "./cullKeys";
import { overrideDecision } from "./CullInspector";
import { cullState, useCull, useSetNumber } from "./cullStore";
import { formatNumber, t } from "./i18n";
import { fetchCachedThumb, fetchThumb, fileKind, type ImageEntry } from "./library";

// one transform for every frame: a multiplier over each frame's fit, and a pan in frame fractions
type View = { z: number; x: number; y: number };
const FIT: View = { z: 1, x: 0, y: 0 };

function Frame({ photo, focused, index, view, onFocus, onPan, onZoom, onDecide }: {
  photo: ImageEntry; focused: boolean; index: number; view: View;
  onFocus: () => void; onPan: (dx: number, dy: number) => void; onZoom: (factor: number) => void;
  onDecide: (status: "keep" | "reject", best: boolean | null) => void;
}) {
  const { decisions } = useCull();
  const d = decisions.get(decisionKey(photo.path, photo.version));
  const badge = d ? badgeOf(d) : null;
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false, bitmap: ImageBitmap | null = null;
    const size = Math.ceil(Math.max(box.current?.clientWidth ?? 600, box.current?.clientHeight ?? 400) * (window.devicePixelRatio || 1) * 2);
    // the same sources the lightbox asks: the disk cache first, then a render
    void (async () => {
      try {
        const kind = fileKind(photo.filename);
        const source = !photo.edited && (kind === "RAW" || kind === "JPEG");
        const edited = !!photo.edited;
        bitmap = await fetchCachedThumb(photo, size, source, false, edited) ?? await fetchThumb(photo.imgid, size, photo, false, true, source, false, edited);
        if (stale) { bitmap.close(); return; }
        const c = canvas.current;
        if (c) {
          c.width = bitmap.width; c.height = bitmap.height; c.getContext("2d")?.drawImage(bitmap, 0, 0);
          // a canvas shows one bitmap pixel per CSS pixel, so on a HiDPI screen a small picture would be upscaled:
          // it fits the frame, but never past its own pixels
          const dpr = window.devicePixelRatio || 1;
          c.style.maxWidth = `min(100%, ${bitmap.width / dpr}px)`; c.style.maxHeight = `min(100%, ${bitmap.height / dpr}px)`;
        }
      } catch { if (!stale) setFailed(true); }
    })();
    return () => { stale = true; bitmap?.close(); };
  }, [photo.imgid, photo.path, photo.version, photo.edited]);
  const drag = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); onZoom(Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.004)); };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [onZoom]);
  const verdict = badge ? t(`cull.verdict.${badge}`) : "";
  return <figure className={`cc-frame${focused ? " focused" : ""}${badge ? ` ${badge}` : ""}`} data-frame={index}>
    <div className="cc-head">
      <span className={`cull-badge cc-badge ${badge ?? ""}`}>{badge ? t(`cull.badge.${badge}`) : ""}</span>
      <span className="cc-name" title={photo.filename}>{photo.filename}</span>
      {d?.edited && <span className="cg-you cg-you-inline" title={t("cull.edit.yoursTitle")}>{t("cull.edit.yours")}</span>}
      <span className="cc-key" aria-hidden="true">{index + 1}</span>
    </div>
    <div ref={box} className="cc-image" tabIndex={-1} onPointerDown={(e) => { onFocus(); if (e.button === 0 && view.z > 1) { drag.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); } }}
         onPointerMove={(e) => {
           const from = drag.current, r = box.current?.getBoundingClientRect();
           if (!from || !r) return;
           onPan((e.clientX - from.x) / r.width, (e.clientY - from.y) / r.height);
           drag.current = { x: e.clientX, y: e.clientY };
         }}
         onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
         role="img" aria-label={`${photo.filename}${verdict ? `, ${verdict}` : ""}`}>
      <canvas ref={canvas} style={{ transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.z})` }} />
      {failed && <span className="cc-failed">{t("cull.compare.failed")}</span>}
    </div>
    <div className="cc-foot">
      <span className="cc-sharp">{d ? t("cull.compare.crispness", { n: formatNumber(Math.round(d.reading.crispness ?? 0)) }) : ""}</span>
      <div className="cc-buttons" role="group" aria-label={t("cull.inspector.override")}>
        <button type="button" className="cull-btn" aria-pressed={!!d && d.status === "keep"} disabled={!d || d.status === "keep"} onClick={() => onDecide("keep", null)}
                title={`${t("cull.inspector.keepHint")}`}>{t("cull.inspector.keep")} <kbd>P</kbd></button>
        <button type="button" className="cull-btn" aria-pressed={!!d && d.status === "reject"} disabled={!d || d.status === "reject"} onClick={() => onDecide("reject", null)}
                title={t("cull.inspector.rejectHint")}>{t("cull.inspector.reject")} <kbd>X</kbd></button>
        <button type="button" className="cull-btn" aria-pressed={!!d && d.best} disabled={!d || d.best || d.group === null} onClick={() => onDecide("keep", true)}
                title={t("cull.inspector.bestHint")}>{t("cull.inspector.best")} <kbd>B</kbd></button>
      </div>
    </div>
  </figure>;
}

export function CullCompare({ group, photos, onChanges, onClose }: {
  group: number; photos: ImageEntry[]; onChanges: (changes: CullChange[]) => void; onClose: () => void;
}) {
  const { decisions } = useCull();
  const shownNumber = useSetNumber(group) ?? group;
  const [all, setAll] = useState(false);
  const frames = compareFrames(photos, decisions, group);
  const list = all ? frames.all : frames.shown;
  const [focus, setFocus] = useState<number | null>(null);
  const [view, setView] = useState<View>(FIT);
  const [problem, setProblem] = useState("");
  const [note, setNote] = useState("");
  const dialog = useRef<HTMLDivElement>(null);
  const live = useRef({ list, focus, onClose });
  live.current = { list, focus, onClose };
  // the focused frame is kept by its photo, so a frame that moves (a new Best) keeps the focus
  const at = focus === null ? -1 : list.findIndex((p) => p.imgid === focus);
  useEffect(() => { dialog.current?.focus(); }, []);

  const zoom = useCallback((factor: number) => setView((v) => {
    const z = Math.min(16, Math.max(1, v.z * factor));
    return z === 1 ? FIT : { ...v, z };
  }), []);
  const pan = useCallback((dx: number, dy: number) => setView((v) => {
    const limit = (v.z - 1) / 2;
    return { ...v, x: Math.max(-limit, Math.min(limit, v.x + dx)), y: Math.max(-limit, Math.min(limit, v.y + dy)) };
  }), []);

  async function decide(photo: ImageEntry, status: "keep" | "reject", best: boolean | null) {
    const d = decisions.get(decisionKey(photo.path, photo.version));
    if (!d) return;
    setProblem("");
    try {
      await overrideDecision(d, status, best, onChanges);
      setNote(t(status === "reject" ? "cull.compare.rejected" : best ? "cull.compare.madeBest" : "cull.compare.kept", { name: photo.filename }));
    } catch (e) { setProblem(String(e)); }
  }
  const act = useRef(decide);
  act.current = decide;

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const { list: frames, focus: on, onClose: close } = live.current;
      const here = on === null ? -1 : frames.findIndex((p) => p.imgid === on);
      if (e.key === "Tab") {
        // the dialog keeps the focus: Tab cycles its buttons
        const nodes = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not(:disabled), [href], input, select") ?? [])];
        if (!nodes.length) return;
        const i = nodes.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (i <= 0 ? nodes.length - 1 : i - 1) : (i === nodes.length - 1 ? 0 : i + 1);
        e.preventDefault(); nodes[next].focus();
        return;
      }
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); return; }
      const digit = digitOf(e);
      // buttons keep Enter and Space for themselves
      if ((e.key === "Enter" || e.key === " ") && (document.activeElement as HTMLElement | null)?.closest("button")) return;
      e.stopPropagation();
      if (digit !== null && digit >= "1" && digit <= "8") { const p = frames[Number(digit) - 1]; if (p) { e.preventDefault(); setFocus(p.imgid); } }
      else if (digit === "0") { e.preventDefault(); setView(FIT); }
      else if (e.key.startsWith("Arrow")) {
        e.preventDefault();
        const cols = compareColumns(frames.length);
        const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? cols : -cols;
        const to = Math.max(0, Math.min(frames.length - 1, (here < 0 ? 0 : here + by)));
        if (frames[to]) setFocus(frames[to].imgid);
      } else if (here >= 0 && compareKey(e)) {
        // K keeps, X toggles reject and keep, B makes best
        const what = compareKey(e);
        e.preventDefault();
        const rejected = cullState().decisions.get(decisionKey(frames[here].path, frames[here].version))?.status === "reject";
        void act.current(frames[here], what === "toggle" ? (rejected ? "keep" : "reject") : "keep", what === "best" ? true : null);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  const cols = compareColumns(list.length);
  return <div className="modal-backdrop cc-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="cc-dialog" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true"
         aria-label={t("cull.compare.title", { n: formatNumber(shownNumber), count: formatNumber(frames.all.length) })}>
      <div className="cc-bar">
        <h2>{t("cull.compare.title", { n: formatNumber(shownNumber), count: formatNumber(frames.all.length) })}</h2>
        {frames.more > 0 && <button type="button" className="cull-btn" aria-pressed={all} onClick={() => setAll((v) => !v)}>
          {all ? t("cull.compare.firstOnly") : t("cull.compare.more", { n: formatNumber(frames.all.length) })}</button>}
        <button type="button" className="cull-btn" disabled={view.z === 1} onClick={() => setView(FIT)} title={t("cull.compare.fitHint")}>
          {t("cull.compare.fit")} <kbd>0</kbd></button>
        <button type="button" className="tool" onClick={onClose} aria-label={t("cull.compare.close")} title={t("cull.compare.close")}><X size={16} aria-hidden="true" /></button>
      </div>
      <div className={`cc-grid${all ? " all" : ""}`} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
        {list.map((p, n) => <Frame key={p.imgid} photo={p} index={n} focused={n === at} view={view}
          onFocus={() => setFocus(p.imgid)} onPan={pan} onZoom={zoom} onDecide={(s, b) => void decide(p, s, b)} />)}
      </div>
      <p className="cc-note" role="status" aria-live="polite">{problem || note}<span className="cc-hint">{t("cull.compare.keys")}</span></p>
    </div>
  </div>;
}
