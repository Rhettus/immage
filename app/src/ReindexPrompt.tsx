// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The question after a model that reads the library has been downloaded: index the folders again
// now, or leave them. modelInstall.ts decides when; it can come up over any part of the window.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { commands } from "./commands";
import { dismissOffer, reindexFor, useInstall, watchFaces, type LibraryModel } from "./modelInstall";
import { useDialogFocus } from "./useDialogFocus";
import { t } from "./i18n";

export function ReindexPrompt({ onMessage }: { onMessage(text: string): void }) {
  const { offer } = useInstall();
  useEffect(watchFaces, []);
  return offer && <ReindexDialog models={offer} onClose={dismissOffer}
    onConfirm={() => { dismissOffer(); reindexFor(offer).catch((e) => onMessage(String(e instanceof Error ? e.message : e))); }} />;
}

export function ReindexDialog({ models, onConfirm, onClose }: { models: LibraryModel[]; onConfirm(): void; onClose(): void }) {
  const box = useDialogFocus(onClose);
  const [paused, setPaused] = useState(false);
  useEffect(() => { void commands.searchStatus().then((s) => setPaused(s.queue.paused)).catch(() => {}); }, []);
  const title = t("reindex.title");
  return createPortal(
    <div className="modal-backdrop pack-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal pack-dialog" role="dialog" aria-modal="true" aria-label={title} ref={box}>
        <div className="modal-head"><h2>{title}</h2></div>
        <div className="modal-body">
          <p className="pack-lead">{t("reindex.body")}</p>
          <ul className="pack-points">
            {models.includes("clip") && <li>{t("reindex.clip")}</li>}
            {models.includes("faces") && <li>{t("reindex.faces")}</li>}
          </ul>
          {paused && <p className="prefs-status warn">{t("reindex.paused")}</p>}
          <p className="pref-hint">{t("reindex.note")}</p>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("reindex.later")}</button>
          <button className="btn primary" onClick={onConfirm}>{t("reindex.go")}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
