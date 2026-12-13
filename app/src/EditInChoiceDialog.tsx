// SPDX-License-Identifier: GPL-3.0-or-later

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ChooserSpec } from "./editInChoice";
import { t } from "./i18n";

export function EditInChoiceDialog<Mode extends string>({ spec, busy, onEdit, onClose }: {
  spec: ChooserSpec<Mode>;
  busy?: boolean;
  onEdit?: (choice: Mode) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(spec.defaultMode);
  const dialog = useRef<HTMLDivElement>(null);
  const radioGroup = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const tabStop = () => radioGroup.current?.querySelector<HTMLElement>('[tabindex="0"]');
  const { title, verb, lead, chips, banners, modes } = spec;
  const checked = modes.some(mode => mode.value === selected && !mode.reason) ? selected : spec.defaultMode;
  const focusableMode = checked ?? modes.find(mode => !mode.reason)?.value;

  useLayoutEffect(() => {
    setSelected(spec.defaultMode);
    const initial = spec.defaultMode && radioGroup.current?.querySelector<HTMLElement>(`[data-value="${spec.defaultMode}"]`);
    if (onEdit) (initial || cancelButton.current)?.focus();
  }, [spec]);
  useLayoutEffect(() => {
    if (!onEdit) return;
    const keepFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && dialog.current && !dialog.current.contains(e.target)) {
        const radio = radioGroup.current?.querySelector<HTMLElement>('[aria-checked="true"]');
        (radio ?? cancelButton.current)?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("focusin", keepFocus);
    return () => document.removeEventListener("focusin", keepFocus);
  }, []);

  const handleKeys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (busy) {
      e.preventDefault();
    } else if (e.code === "Escape") {
      e.preventDefault();
      onClose();
    } else if (onEdit && (e.code === "Enter" || e.code === "NumpadEnter") && !(e.target as HTMLElement).closest(".btn")) {
      e.preventDefault();
      if (!e.repeat && checked) onEdit(checked);
    } else if (onEdit && e.code === "Tab") {
      const stops = [tabStop(), cancelButton.current, editButton.current]
        .filter(stop => stop && !(stop instanceof HTMLButtonElement && stop.disabled));
      const at = stops.findIndex(stop => stop === document.activeElement);
      const next = e.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
      e.preventDefault();
      stops[next]?.focus();
    }
  };

  return (
    <div className={onEdit ? "modal-backdrop edit-in-backdrop" : "plugin-chooser-preview"} onMouseDown={e => {
      if (!busy && e.target === e.currentTarget) onClose();
    }} onKeyDown={handleKeys}>
      <div ref={dialog} className="modal edit-in-dialog" role={onEdit ? "dialog" : "region"} aria-modal={onEdit ? true : undefined} aria-busy={busy || undefined}
        aria-labelledby="edit-in-title" aria-describedby="edit-in-lead edit-in-banners">
        <div className="modal-head"><h2 id="edit-in-title">{title}</h2></div>
        <div className="modal-body">
          <p id="edit-in-lead" className="edit-in-lead">{lead.before}{lead.file && <b><bdi>{lead.file}</bdi></b>}{lead.after}</p>
          <div className="edit-in-chips">
            {chips.map(({ label, warning }, i) => (
              <span className={warning ? "edit-in-chip warning" : "edit-in-chip"} key={i}>{label}</span>
            ))}
          </div>
          <div id="edit-in-banners">
            {banners.map(({ title, text, emphasis, kind }) => {
              const [before, after] = text.split("\u0000");
              return <div className={kind ? `edit-in-warning ${kind}` : "edit-in-warning"}
                key={text} role={kind === "refusal" ? "alert" : undefined}>
                {title && <><b>{title}</b>{" "}</>}
                {before}{emphasis && <b>{emphasis}</b>}{after}
              </div>;
            })}
          </div>
          <div ref={radioGroup} role="radiogroup" aria-labelledby="edit-in-lead">
            {modes.map(({ value, label, description, reason, hideReason, tag }) => {
              const id = `edit-in-${value}`;
              const on = checked === value;
              return (
                <div className="edit-in-option" key={value} role="radio" data-value={value}
                  tabIndex={focusableMode === value ? 0 : -1} aria-checked={on} aria-disabled={reason ? true : undefined}
                  aria-labelledby={`${id}-label`} aria-describedby={`${id}-description${hideReason ? " edit-in-banners" : reason ? ` ${id}-reason` : ""}`}
                  onClick={() => { if (!busy && !reason) setSelected(value); }}
                  onKeyDown={e => {
                    if (busy || reason) return;
                    const enabled = modes.filter(mode => !mode.reason);
                    const at = enabled.findIndex(mode => mode.value === value);
                    const count = enabled.length;
                    const index = ["ArrowDown", "ArrowRight"].includes(e.code) ? (at + 1) % count
                      : ["ArrowUp", "ArrowLeft"].includes(e.code) ? (at - 1 + count) % count
                      : e.code === "Home" ? 0 : e.code === "End" ? count - 1 : e.code === "Space" ? at : -1;
                    if (index < 0) return;
                    e.preventDefault();
                    const next = enabled[index].value;
                    setSelected(next);
                    radioGroup.current?.querySelector<HTMLElement>(`[data-value="${next}"]`)?.focus();
                  }}>
                  <span className="edit-in-dot" aria-hidden="true" />
                  <span className="edit-in-option-copy">
                    <span className="edit-in-label" id={`${id}-label`}>{label}{tag && <span className="edit-in-tag">{tag}</span>}</span>
                    <span className="edit-in-description" id={`${id}-description`}>{description}</span>
                    {reason && !hideReason && <span className="edit-in-reason" id={`${id}-reason`}>{reason}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" ref={cancelButton} aria-disabled={busy || undefined}
            onClick={() => { if (!busy) onClose(); }}>{t("dialogs.common.cancel")}</button>
          {onEdit && <button type="button" className="btn primary" ref={editButton} disabled={!checked} aria-disabled={busy || undefined}
            onClick={() => { if (!busy && checked) onEdit(checked); }}>{verb}</button>}
        </div>
      </div>
    </div>
  );
}
