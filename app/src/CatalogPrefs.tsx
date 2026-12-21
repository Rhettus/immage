// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences > General > Library Index: what the Library Index holds, what it takes on disk, and the one
// dangerous action (Rebuild), which asks twice. The Local photo cache under Performance is a
// separate store that Find still reads.
import { useState } from "react";
import type { CatalogStatus, SourceStatus } from "./bindings";
import { isAccelerator, sizeOf } from "./catalogModel";
import { rebuildCatalog, useCatalog } from "./catalogStore";
import { PrefCard, PrefRow } from "./PrefsUI";
import { formatNumber, t } from "./i18n";

const size = (bytes: number) => { const s = sizeOf(bytes); return `${formatNumber(s.n, { maximumFractionDigits: 1 })} ${s.unit}`; };

export function CatalogPrefsView({ status, sources, confirming, busy, message, error, onAskRebuild, onCancel, onRebuild }: {
  status: CatalogStatus | null; sources: SourceStatus[];
  confirming: boolean; busy: boolean; message: string; error: string;
  onAskRebuild(): void; onCancel(): void; onRebuild(): void;
}) {
  const photos = status?.photos ?? 0;
  const online = sources.filter((s) => s.availability.state === "Online").length;
  // Rebuild reads only what Immage indexed itself; the Accelerator's photos are its own to read
  const rebuilt = sources.reduce((n, s) => n + (isAccelerator(s) ? 0 : s.source.photos), 0);
  return (
    <PrefCard title={t("catalog.prefs.title")} card="catalog">
      <PrefRow id="Catalog sources" label={t("catalog.prefs.sources")}
               summary={sources.length ? t("catalog.prefs.sourcesSummary", { n: sources.length, photos: formatNumber(photos), online: formatNumber(online) }) : t("catalog.prefs.sourcesNone")}
               hint={t("catalog.prefs.sourcesHint")} children={null} />
      <PrefRow id="Catalog disk" label={t("catalog.prefs.disk")}
               summary={status ? t("catalog.prefs.diskSummary", { catalog: size(status.bytes) }) : " "}
               hint={t("catalog.prefs.diskHint")} children={null} />
      <PrefRow id="Rebuild catalog" label={t("catalog.prefs.rebuild")} summary={t("catalog.prefs.rebuildSummary")} hint={t("catalog.prefs.rebuildHint")}>
        {confirming ? (
          <span className="cat-confirm" role="group" aria-label={t("catalog.prefs.rebuildSure", { n: formatNumber(rebuilt) })}>
            <span>{t("catalog.prefs.rebuildSure", { n: formatNumber(rebuilt) })}</span>
            <button className="btn small" autoFocus onClick={onCancel}>{t("catalog.prefs.rebuildNo")}</button>
            <button className="btn small danger" disabled={busy} onClick={onRebuild}>{t("catalog.prefs.rebuildConfirm")}</button>
          </span>
        ) : (
          <button className="btn small danger" disabled={busy || !sources.some((s) => !isAccelerator(s))} onClick={onAskRebuild}>{t("catalog.prefs.rebuildGo")}</button>
        )}
      </PrefRow>
      <p className="cat-reassure" style={{ margin: "4px 0 8px", textAlign: "start" }}>{t("catalog.prefs.cache")}</p>
      {message && <p role="status" className="pref-hint" style={{ margin: "0 16px 8px" }}>{message}</p>}
      {error && <p role="alert" className="prefs-error">{error}</p>}
    </PrefCard>
  );
}

export function CatalogPrefs() {
  const cat = useCatalog();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const run = async (f: () => Promise<void>) => {
    setBusy(true); setError(""); setMessage("");
    try { await f(); } catch (e) { setError(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  };
  return <CatalogPrefsView status={cat.status} sources={cat.sources} confirming={confirming} busy={busy} message={message} error={error}
    onAskRebuild={() => setConfirming(true)} onCancel={() => setConfirming(false)}
    onRebuild={() => void run(async () => { const n = await rebuildCatalog(); setConfirming(false); setMessage(t("catalog.prefs.rebuildStarted", { n: formatNumber(n) })); })} />;
}
