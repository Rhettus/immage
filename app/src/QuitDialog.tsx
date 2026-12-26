// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import type { QuitView } from "./quitting";

// Immage is about to start again, for an update or a setting, while `work`
// (background.ts) still runs, which that would cut off
export type StopWork = { work: string[]; answer: (go: boolean) => void };

export function StopWorkDialog({ work, answer }: StopWork) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    keep.current?.focus();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="modal reset-photos-dialog" data-stop-work role="alertdialog"
    aria-labelledby="stop-work-title" aria-describedby="stop-work-message"
    onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); answer(false); }}>
    <div className="modal-head"><h2 id="stop-work-title">{t("app.stopWork.title")}</h2></div>
    <div className="modal-body">
      <p id="stop-work-message">{t("app.stopWork.message")}</p>
      {work.map((what, n) => <p className="note-plain" key={n}>{what}</p>)}
    </div>
    <div className="modal-foot">
      <button className="btn danger" onClick={() => answer(true)}>{t("app.stopWork.anyway")}</button>
      <button ref={keep} className="btn" onClick={() => answer(false)}>{t("app.quit.keep")}</button>
    </div>
  </dialog>;
}

// most quits are over before this, and show nothing
const SHOW_AFTER_MS = 1000;

export function QuitDialog({ view, name, onAnyway, onKeep }: {
  view: QuitView; name: string; onAnyway: () => void; onKeep: () => void;
}) {
  const failed = view.why === "failed";
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), SHOW_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const shown = late || failed;
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!shown || !element) return;
    element.showModal();
    return () => element.close();
  }, [shown]);
  useEffect(() => { if (failed) keep.current?.focus(); }, [failed]);
  // a double click answers one view, not the next one too
  const since = useRef(0);
  useEffect(() => { since.current = performance.now(); }, [view.why, shown]);
  const anyway = () => { if (performance.now() - since.current > 500) onAnyway(); };
  if (!shown) return null;

  return <dialog ref={dialog} className="modal reset-photos-dialog" data-quit={view.why} role="alertdialog"
    aria-labelledby="quit-title" aria-describedby="quit-message"
    onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (failed) onKeep();
    }}
    // WebView2 lets a page refuse only the first of two Escapes
    onCancel={(e) => e.preventDefault()}
    onClose={() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }}>
    <div className="modal-head"><h2 id="quit-title">{t(failed ? "app.unsaved.title" : "app.quit.title")}</h2></div>
    <div className="modal-body">
      <p id="quit-message" aria-live="polite">{failed ? t("app.quit.failed", { name }) : t(`app.quit.${view.why}`)}</p>
      {failed && <p className="note-plain">{view.error}</p>}
    </div>
    <div className="modal-foot">
      <button className="btn danger" onClick={anyway}>{t("app.quit.anyway")}</button>
      {failed && <button ref={keep} className="btn" onClick={onKeep}>{t("app.quit.keep")}</button>}
    </div>
  </dialog>;
}
