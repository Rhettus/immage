// SPDX-License-Identifier: GPL-3.0-or-later

import { useEffect, useRef, useState } from "react";
import type { PhotoCraftEdit, PhotoCraftPreflight } from "./commands";
import { t } from "./i18n";

const choices = [
  { value: "copy-with-adjustments", label: "dialogs.editIn.adjusted", description: "dialogs.editIn.adjusted.desc" },
  { value: "copy", label: "dialogs.editIn.copy", description: "dialogs.editIn.copy.desc" },
  { value: "original", label: "dialogs.editIn.original", description: "dialogs.editIn.original.desc" },
] as const;

export function EditInChoiceDialog({ photo, editor, onEdit, onClose }: {
  photo: PhotoCraftPreflight;
  editor: string;
  onEdit: (choice: PhotoCraftEdit) => void;
  onClose: () => void;
}) {
  const [checked, setChecked] = useState<PhotoCraftEdit>("copy-with-adjustments");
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
  const { file, adjustedName, copyName, writable, otherVersions } = photo;
  const shared = otherVersions === null ? t("dialogs.editIn.sharedUnknown")
    : otherVersions === 1 ? t("dialogs.editIn.virtualCopy.one")
    : otherVersions > 1 ? t("dialogs.editIn.virtualCopy", { count: otherVersions })
    : null;
  const lead = t("dialogs.editIn.lead", { file: "\u0000" }).split("\u0000");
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
        aria-describedby={["edit-in-lead", shared && "edit-in-shared", !writable && "edit-in-read-only"].filter(Boolean).join(" ")}>
        <div className="modal-head"><h2 id="edit-in-title">{t("dialogs.editIn.title", { editor })}</h2></div>
        <div className="modal-body">
          <p id="edit-in-lead" className="edit-in-lead">{lead[0]}<bdi><strong>{file}</strong></bdi>{lead[1]}</p>
          {shared && <p className="edit-in-warning" id="edit-in-shared">{shared}</p>}
          {!writable && <p className="edit-in-warning" id="edit-in-read-only">{t("dialogs.editIn.readOnly", { file })}</p>}
          <div className="edit-in-options" ref={radioGroup} role="radiogroup" aria-labelledby="edit-in-lead">
            {choices.map(({ value, label, description }) => {
              const disabled = value === "original" && !writable;
              const detail = `edit-in-${value}-description`;
              const reason = `edit-in-${value}-reason`;
              return (
                <label className="edit-in-option" key={value}>
                  <input type="radio" name="photocraft-edit" value={value} checked={checked === value}
                    disabled={disabled} onChange={() => setChecked(value)}
                    aria-labelledby={`edit-in-${value}-label`} aria-describedby={disabled ? `${detail} ${reason}` : detail} />
                  <span>
                    <strong id={`edit-in-${value}-label`}>{t(label)}</strong>
                    <span id={detail}>{t(description, { file, newname: value === "copy" ? copyName : adjustedName })}</span>
                    {disabled && <span id={reason}>{t("dialogs.editIn.readOnly.reason")}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" ref={cancelButton} onClick={() => dismiss()}>{t("dialogs.common.cancel")}</button>
          <button className="btn primary" ref={editButton} onClick={() => dismiss(checked)}>{t("dialogs.editIn.go")}</button>
        </div>
      </div>
    </div>
  );
}
