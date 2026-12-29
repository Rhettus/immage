// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "./useDialogFocus";

// People's dialogs: the shared modal (useDialogFocus traps Tab, closes on Escape when topmost and gives the focus
// back to what had it); the button marked data-first takes the focus
export function Modal({ title, onClose, children, foot }: { title: string; onClose: () => void; children: React.ReactNode; foot: React.ReactNode }) {
  const box = useDialogFocus<HTMLDivElement>(onClose);
  useEffect(() => { box.current?.querySelector<HTMLButtonElement>("button[data-first]")?.focus(); }, [box]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal pack-dialog" role="dialog" aria-modal="true" aria-label={title} ref={box}>
        <div className="modal-head"><h2>{title}</h2></div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">{foot}</div>
      </div>
    </div>, document.body);
}
