// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef } from "react";
import { t } from "./i18n";

// a photo whose edit could not be saved is about to be left for another one
export type UnsavedPhoto = { name: string; error: string; answer: (leave: boolean) => void };

export function UnsavedPhotoDialog({ name, error, answer }: UnsavedPhoto) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    stay.current?.focus();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} className="modal reset-photos-dialog" data-unsaved-photo role="alertdialog"
    aria-labelledby="unsaved-photo-title" aria-describedby="unsaved-photo-message"
    onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); answer(false); }}>
    <div className="modal-head"><h2 id="unsaved-photo-title">{t("app.unsaved.title")}</h2></div>
    <div className="modal-body">
      <p id="unsaved-photo-message">{t("app.unsaved.message", { name })}</p>
      <p className="note-plain">{error}</p>
    </div>
    <div className="modal-foot">
      <button className="btn danger" onClick={() => answer(true)}>{t("app.unsaved.leave")}</button>
      <button ref={stay} className="btn" onClick={() => answer(false)}>{t("app.unsaved.stay")}</button>
    </div>
  </dialog>;
}
