// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review's overlays over the grid: the toast that says what an edit did (with its Undo), the tray bar while
// photos are picked up, the selection bar while two or more are selected, and the polite live region. All are
// positioned absolutely over the grid, never in its flow, so showing or hiding one cannot move a band or a tile;
// a hidden bar is not rendered, so it is not in the tab order either. Tab reaches them after the grid.
import { Check, Hand, Move, Scissors, Undo2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { cursorMenuAt, decide, dropTray, newSetFrom, pickUpTargets, putBackTray, removeFromSet, runKey, targetDecisions, undoEdit } from "./cullEdits";
import { clearToast, setFillLive, setFillPaused, useCull } from "./cullStore";
import { commands } from "./commands";
import { stopCull } from "./background";
import { runText } from "./CullingPanel";
import { formatNumber, t } from "./i18n";
import { keys } from "./keys";

// how long a toast stays when nothing holds it
export const TOAST_MS = 9000;

export function ReviewOverlays() {
  const { toast, tray, sel, open, live, applying, plan } = useCull();
  const hold = useRef(false);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => { if (!hold.current) clearToast(); }, TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast?.id]);
  if (!plan) return null;
  const off = !!applying;
  const many = sel.size >= 2;
  const ds = many ? targetDecisions() : [];
  return <div className="cg-overlays">
    <div key={toast?.id ?? 0} className="sr-only" role="status" aria-live="polite">{live}</div>
    {toast && <div className={`cg-toast${toast.error ? " error" : ""}`} role="group" aria-label={toast.text}
                   onPointerEnter={() => { hold.current = true; }} onPointerLeave={() => { hold.current = false; }}>
      <div className="cg-toast-text"><span>{toast.text}</span>{toast.notes.map((n, i) => <span key={i} className="sub">{n}</span>)}</div>
      {toast.undo && <button type="button" className="cg-toast-btn" disabled={off} onClick={() => void undoEdit()}><Undo2 size={14} aria-hidden="true" />{t("cull.edit.undo")}</button>}
      <button type="button" className="cg-toast-x" aria-label={t("cull.compare.close")} onClick={clearToast}><X size={14} aria-hidden="true" /></button>
    </div>}
    {tray.length > 0 ? <div className="cg-bar cg-tray" role="toolbar" aria-label={t("cull.tray.inHand", { n: tray.length })}>
      <span className="cg-bar-label"><Hand size={14} aria-hidden="true" />{t("cull.tray.inHand", { n: tray.length })}</span>
      <span className="cg-bar-hint">{t("cull.tray.hint", { keys: keys("⌘V") })}</span>
      <button type="button" className="cull-btn" disabled={off || open === null} onClick={() => open !== null && void dropTray({ type: "set", set: open })}>{t("cull.tray.dropFocused")}</button>
      <button type="button" className="cull-btn" disabled={off || tray.length < 2} onClick={() => void dropTray({ type: "newSet" })}>{t("cull.tray.newSet")}</button>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void dropTray({ type: "single" })}>{t("cull.tray.noSet")}</button>
      <button type="button" className="cull-btn" onClick={putBackTray}>{t("cull.tray.putBack")} <kbd aria-hidden="true">Esc</kbd></button>
    </div> : many ? <div className="cg-bar cg-selbar" role="toolbar" aria-label={t("cull.sel.selected", { n: sel.size })}>
      <span className="cg-bar-label">{t("cull.sel.selected", { n: sel.size })}</span>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void decide(ds.map((d) => d.id), "keep")}><Check size={14} aria-hidden="true" />{t("cull.menu.keep")} <kbd aria-hidden="true">A</kbd></button>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void decide(ds.map((d) => d.id), "reject")}><X size={14} aria-hidden="true" />{t("cull.menu.reject")} <kbd aria-hidden="true">D</kbd></button>
      <button type="button" className="cull-btn" aria-haspopup="menu" disabled={off} onClick={() => cursorMenuAt("move")}><Move size={14} aria-hidden="true" />{t("cull.viewer.move")} <kbd aria-hidden="true">V</kbd></button>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void newSetFrom(ds.map((d) => d.id))}>{t("cull.tray.newSet")} <kbd aria-hidden="true">N</kbd></button>
      <button type="button" className="cull-btn" disabled={off || !ds.some((d) => d.group !== null)} onClick={() => void removeFromSet(ds)}><Scissors size={14} aria-hidden="true" />{t("cull.menu.remove")} <kbd aria-hidden="true">E</kbd></button>
      <button type="button" className="cull-btn" disabled={off} onClick={pickUpTargets}>{t("cull.menu.pickUp")} <kbd aria-hidden="true">{keys("⌘X")}</kbd></button>
      <button type="button" className="cull-btn" onClick={() => runKey("clearSelection")}>{t("cull.sel.clear")} <kbd aria-hidden="true">Esc</kbd></button>
    </div> : null}
  </div>;
}

// the run's card over the grid while it measures: the count and time left, and Pause (the analysis queue's own switch, shared with
// Smart search), Live (the grid follows the photos as they are measured) and Stop. Decisions start when the run ends
const FILL_POLL_MS = 1000;
export function FillCard() {
  const { fill, progress } = useCull();
  useEffect(() => {
    if (fill?.live && fill.last !== null) window.dispatchEvent(new CustomEvent("cull-reveal", { detail: { imgid: fill.last } }));
  }, [fill?.live, fill?.last]);
  // Pause is the analysis queue's own switch, which General > Background work and Find's indicator also set:
  // read the real state while the card is up, so a pause made elsewhere shows here
  const watching = fill !== null;
  useEffect(() => {
    if (!watching) return;
    let alive = true;
    const read = async () => {
      try { const s = await commands.searchAnalysisStatus(); if (alive) setFillPaused(s.paused); } catch { /* the last reading stays */ }
    };
    void read();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void read(); }, FILL_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [watching]);
  if (!fill) return null;
  const r = progress ? runText(progress) : null;
  const pause = async () => {
    const next = !fill.paused;
    setFillPaused(next);
    try { await commands.searchPause(next); } catch { setFillPaused(!next); }
  };
  return <div className="cg-fill" role="group" aria-label={t("cull.job.title")}>
    <div className="cg-fill-line"><span>{r?.line ?? t("cull.fill.title")}</span><span className="cg-fill-left">{r?.left ?? ""}</span></div>
    <div className="cg-fill-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * (r?.fraction ?? 0))}><div style={{ width: `${100 * (r?.fraction ?? 0)}%` }} /></div>
    <p className="cg-fill-note">{t("cull.fill.note")}</p>
    <div className="cg-fill-btns">
      <button type="button" aria-pressed={fill.paused} onClick={() => void pause()}>{t(fill.paused ? "cull.fill.resume" : "cull.fill.pause")}</button>
      <button type="button" aria-pressed={fill.live} title={t("cull.fill.liveHint")} onClick={() => setFillLive(!fill.live)}>{t("cull.fill.live")}</button>
      <button type="button" disabled={!progress || progress.stopping} onClick={stopCull}>{t("cull.run.stop")}</button>
    </div>
  </div>;
}
