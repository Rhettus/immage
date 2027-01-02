// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The top of Preferences > General > AI models: every optional model that is missing, downloaded
// after one dialog that lists them with their sizes and licenses. modelInstall.ts does the work.
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import { downloadAll, listModels, stopAll, useInstall, type ModelItem } from "./modelInstall";
import { sizeLabel, uiFmt } from "./aiPacks";
import { useDialogFocus } from "./useDialogFocus";
import { t } from "./i18n";

const total = (items: ModelItem[]) => items.reduce((n, m) => n + m.bytes, 0);

export function AllModels() {
  const { all } = useInstall();
  const [list, setList] = useState<{ items: ModelItem[]; free: number | null } | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(() => listModels().then((l) => { setList(l); setError(""); }, (e) => setError(String(e))), []);
  useEffect(() => {
    void read();
    window.addEventListener("ai-models-changed", read);
    return () => window.removeEventListener("ai-models-changed", read);
  }, [read]);
  const missing = list?.items.filter((m) => !m.installed) ?? [];
  const text = all.running ? (all.at ? t("aimodels.all.progress", { name: all.at.name, i: all.at.i, n: all.at.n }) : t("aimodels.msg.starting"))
    : !list ? " " : missing.length ? t("aimodels.all.missing", { n: missing.length, size: sizeLabel(total(missing), uiFmt) })
    : t("aimodels.all.installed");
  return (
    <section className="pack ai-all" data-pref-card="ai-models/all">
      <div className="ai-all-row">
        <div>
          <h5>{t("aimodels.all.title")}</h5>
          <p role="status">{text}</p>
        </div>
        {all.running
          ? <button className="btn small pack-btn" onClick={() => void stopAll().catch((e) => setError(String(e)))}>{t("catalog.act.stop")}</button>
          : missing.length > 0 && <button className="btn small pack-btn primary" onClick={() => { void read(); setAsking(true); }}>{t("aimodels.all.go")}</button>}
      </div>
      {!all.running && all.failed.map((f) => <p key={f.name} role="alert" className="prefs-error">{t("aimodels.all.failed", { name: f.name, why: f.why })}</p>)}
      {error && <p role="alert" className="prefs-error">{error}</p>}
      {asking && <AllModelsDialog items={missing} free={list?.free ?? null} onClose={() => setAsking(false)}
        onConfirm={() => { setAsking(false); void downloadAll(missing); }} />}
    </section>
  );
}

export function AllModelsDialog({ items, free, onConfirm, onClose }: { items: ModelItem[]; free: number | null; onConfirm(): void; onClose(): void }) {
  const box = useDialogFocus(onClose);
  const [open, setOpen] = useState<{ key: string; text: string } | null>(null);
  const bytes = total(items);
  const size = sizeLabel(bytes, uiFmt);
  const full = free !== null && free < bytes;
  const show = (m: ModelItem) => {
    if (open?.key === m.key) { setOpen(null); return; }
    if (m.text) m.text().then((text) => setOpen({ key: m.key, text }), () => setOpen({ key: m.key, text: t("aimodels.consent.licenseFailed") }));
    else if (m.repo) void openUrl(m.repo);
  };
  return createPortal(
    <div className="modal-backdrop pack-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal pack-dialog" role="dialog" aria-modal="true" aria-label={t("aimodels.all.ask")} ref={box}>
        <div className="modal-head"><h2>{t("aimodels.all.ask")}</h2></div>
        <div className="modal-body">
          <p className="pack-lead">{t("aimodels.all.lead")}</p>
          <ul className="ai-all-list">
            {items.map((m) => <li key={m.key} data-model={m.key}>
              <span>{m.name}</span><span className="size">{sizeLabel(m.bytes, uiFmt)}</span>
              <button type="button" className="pack-link" aria-expanded={m.text ? open?.key === m.key : undefined}
                aria-label={t("aimodels.all.licenseOf", { name: m.name, licence: m.licence })} onClick={() => show(m)}>{m.licence}</button>
              {open?.key === m.key && <pre className="pack-license" tabIndex={0}>{open.text}</pre>}
            </li>)}
          </ul>
          {items.some((m) => m.restricted) && <p className="prefs-status warn">{t("aimodels.all.restricted")}</p>}
          <p className={full ? "prefs-error" : "pref-hint"}>{free === null ? size : t("aimodels.consent.sizeFree", { size, free: sizeLabel(free, uiFmt) })}</p>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("aimodels.act.cancel")}</button>
          <button className="btn primary" disabled={full || !items.length} onClick={onConfirm}>{t("aimodels.all.confirm", { size })}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
