// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review's overlays over the grid: the toast that says what an edit did (with its Undo), the tray bar while
// photos are picked up, the selection bar while two or more are selected, and the polite live region. All are
// positioned absolutely over the grid, never in its flow, so showing or hiding one cannot move a band or a tile;
// a hidden bar is not rendered, so it is not in the tab order either. Tab reaches them after the grid.
import { Check, Hand, Move, Scissors, Undo2, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { cursorMenuAt, decide, dropTray, newSetFrom, pickUpTargets, putBackTray, removeFromSet, runKey, targetDecisions, undoEdit } from "./cullEdits";
import { barShown, clearToast, useCull } from "./cullStore";
import { t } from "./i18n";
import { keys } from "./keys";

// how long a toast stays when nothing holds it
export const TOAST_MS = 9000;

// what an edit or Keyword keepers did, with its Undo; gone after a while
function CullToast() {
  const { toast, applying } = useCull();
  const hold = useRef(false);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => { if (!hold.current) clearToast(); }, TOAST_MS);
    return () => window.clearTimeout(id);
  }, [toast?.id]);
  if (!toast) return null;
  const undo = toast.onUndo ?? (() => void undoEdit());
  return <div className={`cg-toast${toast.error ? " error" : ""}`} role="group" aria-label={toast.text}
              onPointerEnter={() => { hold.current = true; }} onPointerLeave={() => { hold.current = false; }}>
    <div className="cg-toast-text"><span>{toast.text}</span>{toast.notes.map((n, i) => <span key={i} className="sub">{n}</span>)}</div>
    {(toast.undo || toast.onUndo) && <button type="button" className="cg-toast-btn" disabled={!!applying} onClick={undo}><Undo2 size={14} aria-hidden="true" />{t("cull.edit.undo")}</button>}
    <button type="button" className="cg-toast-x" aria-label={t("cull.compare.close")} onClick={clearToast}><X size={14} aria-hidden="true" /></button>
  </div>;
}

// the toast alone, for Folder order, which has no other overlay
export function ToastOverlay() {
  const { live, toast, plan } = useCull();
  if (!plan) return null;
  return <div className="cg-overlays">
    <div key={toast?.id ?? 0} className="sr-only" role="status" aria-live="polite">{live}</div>
    <CullToast />
  </div>;
}

export function ReviewOverlays() {
  const cull = useCull();
  const { toast, tray, sel, open, live, applying, plan } = cull;
  if (!plan) return null;
  const off = !!applying;
  const many = barShown(cull) === "selection";
  const ds = many ? targetDecisions() : [];
  return <div className="cg-overlays">
    <div key={toast?.id ?? 0} className="sr-only" role="status" aria-live="polite">{live}</div>
    <CullToast />
    {tray.length > 0 ? <div className="cg-bar cg-tray" role="toolbar" aria-label={t("cull.tray.inHand", { n: tray.length })}>
      <span className="cg-bar-label"><Hand size={14} aria-hidden="true" />{t("cull.tray.inHand", { n: tray.length })}</span>
      <span className="cg-bar-hint">{t("cull.tray.hint", { keys: keys("⌘V") })}</span>
      <button type="button" className="cull-btn" disabled={off || open === null} onClick={() => open !== null && void dropTray({ type: "set", set: open })}>{t("cull.tray.dropFocused")}</button>
      <button type="button" className="cull-btn" disabled={off || tray.length < 2} onClick={() => void dropTray({ type: "newSet" })}>{t("cull.tray.newSet")}</button>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void dropTray({ type: "single" })}>{t("cull.tray.noSet")}</button>
      <button type="button" className="cull-btn" onClick={putBackTray}>{t("cull.tray.putBack")} <kbd aria-hidden="true">Esc</kbd></button>
    </div> : many ? <div className="cg-bar cg-selbar" role="toolbar" aria-label={t("cull.sel.selected", { n: sel.size })}>
      <span className="cg-bar-label">{t("cull.sel.selected", { n: sel.size })}</span>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void decide(ds.map((d) => d.id), "keep")}><Check size={14} aria-hidden="true" />{t("cull.menu.keep")} <kbd aria-hidden="true">K</kbd></button>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void decide(ds.map((d) => d.id), "reject")}><X size={14} aria-hidden="true" />{t("cull.menu.reject")} <kbd aria-hidden="true">X</kbd></button>
      <button type="button" className="cull-btn" aria-haspopup="menu" disabled={off} onClick={() => cursorMenuAt("move")}><Move size={14} aria-hidden="true" />{t("cull.viewer.move")} <kbd aria-hidden="true">V</kbd></button>
      <button type="button" className="cull-btn" disabled={off} onClick={() => void newSetFrom(ds.map((d) => d.id))}>{t("cull.tray.newSet")} <kbd aria-hidden="true">N</kbd></button>
      <button type="button" className="cull-btn" disabled={off || !ds.some((d) => d.group !== null)} onClick={() => void removeFromSet(ds)}><Scissors size={14} aria-hidden="true" />{t("cull.menu.remove")} <kbd aria-hidden="true">E</kbd></button>
      <button type="button" className="cull-btn" disabled={off} onClick={pickUpTargets}>{t("cull.menu.pickUp")} <kbd aria-hidden="true">{keys("⌘X")}</kbd></button>
      <button type="button" className="cull-btn" onClick={() => runKey("clearSelection")}>{t("cull.sel.clear")} <kbd aria-hidden="true">Esc</kbd></button>
    </div> : null}
  </div>;
}

