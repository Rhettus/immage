// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef, useState } from "react";
import { formatNumber, t } from "./i18n";

export function ResetPhotosDialog({ count, sidecar, onClose, onConfirm }: {
  count?: number;
  // whether the sidecar can be deleted too; undefined leaves the choice out
  sidecar?: boolean;
  onClose: () => void;
  onConfirm: (skipConfirmation: boolean, deleteSidecar: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [skipConfirmation, setSkipConfirmation] = useState(false);
  // off each time, as it deletes ratings and keywords
  const [deleteSidecar, setDeleteSidecar] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="modal reset-photos-dialog"
    aria-labelledby="reset-photos-title" aria-describedby="reset-photos-message"
    onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <div className="modal-head">
      <h2 id="reset-photos-title">{count === undefined
        ? t("fields.history.resetAll") : t("app.resetPhotos.title", { n: count })}</h2>
    </div>
    <div className="modal-body">
      <p id="reset-photos-message">{count === undefined
        ? t("app.resetPhotos.confirmAdjustments")
        : t("app.resetPhotos.confirm", { n: count, count: formatNumber(count) })}</p>
      {count !== undefined && sidecar !== undefined && <>
        <label className={"row check" + (sidecar ? "" : " disabled")}>
          <input type="checkbox" checked={deleteSidecar} disabled={!sidecar} aria-describedby="reset-photos-sidecar"
            onChange={(e) => setDeleteSidecar(e.target.checked)} />
          {t("app.resetPhotos.deleteSidecar", { n: count })}
        </label>
        <p id="reset-photos-sidecar" className="note-plain" aria-live="polite">{!sidecar ? t("app.resetPhotos.sidecarNeeded")
          : deleteSidecar ? t("app.resetPhotos.metadataDeleted") : t("app.resetPhotos.metadataKept")}</p>
      </>}
      <label className="row check">
        <input type="checkbox" checked={skipConfirmation} onChange={(e) => setSkipConfirmation(e.target.checked)} />
        {t("app.resetPhotos.skipConfirmation")}
      </label>
    </div>
    <div className="modal-foot">
      <button ref={cancel} className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button className="btn danger" onClick={() => onConfirm(skipConfirmation, deleteSidecar)}>{t("app.resetPhotos.okLabel")}</button>
    </div>
  </dialog>;
}
