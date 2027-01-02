// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Taking a folder out of the Library Index: what leaves it, and that no file is touched.
import { useEffect, useRef, useState } from "react";
import { commands, type RemovePreview, type SourceStatus } from "./bindings";
import { sourceRoot } from "./catalogModel";
import { baseName } from "./paths";
import { formatNumber, t } from "./i18n";

const defaultPreview = (id: number) => commands.sourceRemove(id, true);

export function RemoveSourceDialog({ source, andList, onRemove, onClose, preview = defaultPreview }: {
  source: SourceStatus;
  /** the folder also leaves the Folders list */
  andList: boolean; onRemove(id: number): Promise<unknown>; onClose(): void; preview?: (id: number) => Promise<RemovePreview>;
}) {
  const [counts, setCounts] = useState<RemovePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = source.source.id;
  useEffect(() => {
    let alive = true;
    setError(null);
    preview(id).then(
      (c) => { if (alive) setCounts(c); },
      (e) => { if (alive) setError(String(e instanceof Error ? e.message : e)); },
    );
    return () => { alive = false; };
  }, [id, preview]);
  const root = sourceRoot(source);
  const go = async () => {
    setBusy(true);
    setError(null);
    try { await onRemove(id); onClose(); } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
      setBusy(false);
      queueMicrotask(() => cancelRef.current?.focus());
    }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
         onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } }}>
      <div className="modal cat-dialog" role="dialog" aria-modal="true"
           aria-label={t("catalog.remove.title", { name: source.source.name })}>
        <div className="modal-head"><h2>{t("catalog.remove.title", { name: source.source.name })}</h2></div>
        <div className="modal-body">
          {root && <p className="cat-path" dir="ltr" title={root}>{root}</p>}
          <p>{counts === null ? " " : t("catalog.remove.body", { n: counts.photos, count: formatNumber(counts.photos) })}</p>
          <p className="cat-note">{t("catalog.remove.safe")}{" "}{t(andList ? "catalog.remove.andList" : "catalog.remove.inFolders", { folder: baseName(root) })}</p>
          <div className="cat-status-slot">
            <p className={`cat-busy${busy ? "" : " hidden"}`} role="status" aria-live="polite">
              {busy && <>
                <span className="assistant-spinner" aria-hidden="true" />
                <span>{t("catalog.remove.working", { n: counts?.photos ?? 0, count: formatNumber(counts?.photos ?? 0) })}</span>
              </>}
            </p>
            {!busy && <p className="cat-warn" role={error ? "alert" : undefined}>{error ?? " "}</p>}
          </div>
        </div>
        <div className="modal-foot">
          <button ref={cancelRef} className="btn" autoFocus disabled={busy} onClick={onClose}>{t("app.action.cancel")}</button>
          <button className="btn danger" disabled={busy || counts === null} onClick={() => void go()}>
            {t(busy ? "catalog.remove.removing" : "catalog.remove.go")}
          </button>
        </div>
      </div>
    </div>
  );
}
