// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef, useState } from "react";
import { formatNumber, t } from "./i18n";

export function BatchMetadataDialog({ fieldLabel, value, count, onClose, onConfirm }: {
  fieldLabel: string;
  value: string;
  count: number;
  onClose: () => void;
  onConfirm: (skipConfirmation: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [skipConfirmation, setSkipConfirmation] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const frame = requestAnimationFrame(() => cancel.current?.focus());
    return () => { cancelAnimationFrame(frame); element.close(); };
  }, []);

  const clearing = value === "";
  const formattedCount = formatNumber(count);

  return <dialog ref={dialog} className="modal batch-metadata-dialog"
    aria-labelledby="batch-metadata-title" aria-describedby="batch-metadata-message"
    onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <div className="modal-head">
      <h2 id="batch-metadata-title">
        {clearing
          ? t("dialogs.metadata.batchConfirm.clearTitle", { n: count, count: formattedCount, field: fieldLabel })
          : t("dialogs.metadata.batchConfirm.title", { n: count, count: formattedCount, field: fieldLabel })}
      </h2>
    </div>
    <div className="modal-body">
      <p id="batch-metadata-message">
        {clearing
          ? t("dialogs.metadata.batchConfirm.clear", { n: count, count: formattedCount, field: fieldLabel })
          : t("dialogs.metadata.batchConfirm.set", { n: count, count: formattedCount, field: fieldLabel, value })}
      </p>
      <label className="row check">
        <input type="checkbox" checked={skipConfirmation} onChange={(e) => setSkipConfirmation(e.target.checked)} />
        {t("dialogs.metadata.batchConfirm.skipConfirmation")}
      </label>
    </div>
    <div className="modal-foot">
      <button ref={cancel} className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button className="btn primary" onClick={() => onConfirm(skipConfirmation)}>
        {clearing ? t("dialogs.metadata.batchConfirm.clearLabel") : t("dialogs.metadata.batchConfirm.okLabel")}
      </button>
    </div>
  </dialog>;
}
