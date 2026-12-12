// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import type { PhotoCraftEdit } from "./commands";
import type { ChooserSpec } from "./editInChoice";
import { t } from "./i18n";

export function EditInChoiceDialog({ spec, onEdit, onClose }: {
  spec: ChooserSpec;
  onEdit: (choice: PhotoCraftEdit) => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState(spec.defaultMode);
  const radioGroup = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const dismissed = useRef(false);
  const selectedRadio = () => radioGroup.current?.querySelector<HTMLInputElement>("input:checked");
  useEffect(() => {
    radioGroup.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
  }, []);

  const dismiss = (choice?: PhotoCraftEdit) => {
    if (dismissed.current) return;
    dismissed.current = true;
    if (choice) onEdit(choice);
    else onClose();
  };
  const { title, verb, lead, chips, banners, modes } = spec;
  return (
    <div className="modal-backdrop" onPointerDown={(e) => {
      if (e.target === e.currentTarget) dismiss();
    }} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        dismiss();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (e.target === cancelButton.current) dismiss();
        else dismiss(checked);
      } else if (e.key === "Tab") {
        const stops = [selectedRadio(), cancelButton.current, editButton.current];
        const at = stops.findIndex((stop) => stop === document.activeElement);
        const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
        e.preventDefault();
        stops[next]?.focus();
      }
    }}>
      <div className="modal edit-in-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-in-title"
        aria-describedby={["edit-in-lead", "edit-in-chips", ...banners.map((_, i) => `edit-in-banner-${i}`)].join(" ")}>
        <div className="modal-head"><h2 id="edit-in-title">{title}</h2></div>
        <div className="modal-body">
          <p id="edit-in-lead" className="edit-in-lead">{lead.before}<bdi><strong>{lead.file}</strong></bdi>{lead.after}</p>
          <div className="edit-in-chips" id="edit-in-chips">
            {chips.map((chip) => <span key={chip}>{chip}</span>)}
          </div>
          {banners.map((banner, i) => <p className="edit-in-warning" id={`edit-in-banner-${i}`} key={banner}>{banner}</p>)}
          <div className="edit-in-options" ref={radioGroup} role="radiogroup" aria-labelledby="edit-in-lead">
            {modes.map(({ value, label, description, reason }) => {
              const id = `edit-in-${value}`;
              return (
                <label className="edit-in-option" key={value}>
                  <input type="radio" name="edit-in-mode" value={value} checked={checked === value}
                    disabled={!!reason} onChange={() => setChecked(value)}
                    aria-labelledby={`${id}-label`} aria-describedby={`${id}-description`} />
                  <span>
                    <strong id={`${id}-label`}>{label}</strong>
                    <span id={`${id}-description`}>{description}{reason && <span>{reason}</span>}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" ref={cancelButton} onClick={() => dismiss()}>{t("dialogs.common.cancel")}</button>
          <button className="btn primary" ref={editButton} onClick={() => dismiss(checked)}>{verb}</button>
        </div>
      </div>
    </div>
  );
}
