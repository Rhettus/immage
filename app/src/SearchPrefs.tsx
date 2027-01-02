// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands, type SearchStatus } from "./commands";
import { PrefRow } from "./PrefsUI";
import { PillIconSvg } from "./PackCard";
import { sizeLabel, uiFmt } from "./aiPacks";
import { offerReindex, useInstall } from "./modelInstall";
import { t } from "./i18n";

export function useSearchStatus() {
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try { const next = await commands.searchStatus(); if (alive) setStatus(next); }
      catch (e) { if (alive) setError(String(e)); }
      finally { polling = false; }
    };
    void poll();
    const timer = setInterval(() => void poll(), 2000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await action(); setStatus(await commands.searchStatus()); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return { status, busy, error, setError, run };
}

export function SearchAnalysisRows() {
  const { status, busy, error, run } = useSearchStatus();
  const queue = status?.queue;
  const count = status?.counts;
  const providerByPath = new Map((status?.clip_providers ?? []).map(p => [p.path, p.provider]));
  const rootByPath = new Map((status?.roots ?? []).map(r => [r.path, r]));
  const dirPaths = [...new Set([...rootByPath.keys(), ...providerByPath.keys()])].sort();
  return <>
    <PrefRow id="Background analysis" label={t("library.cache.background")} summary={queue ? t(queue.paused ? "library.cache.queuePaused" : "library.cache.queueRunning", { active: queue.active, queued: queue.queued }) : t("library.cache.reading")}
      hint={t("library.cache.backgroundHint")}>
      <button className="btn small" disabled={busy || !queue} onClick={() => void run(() => commands.searchPause(!queue!.paused))}>{queue?.paused ? t("library.cache.resume") : t("library.cache.pause")}</button>
    </PrefRow>
    <PrefRow id="Clear embeddings" label={t("library.cache.analysis")} summary={count ? t("library.cache.analysedPhotos", { photos: count.analysed_photos.toLocaleString(), analyses: count.analyses.toLocaleString() }) : status ? t("library.cache.unavailable") : t("library.cache.reading")}
      hint={t("catalog.prefs.clearEmbeddingsHint")}>
      <button className="btn small" disabled={busy || !count || count.analyses === 0} onClick={() => void run(() => commands.catalogClearEmbeddings())}>{t("catalog.prefs.clearEmbeddings")}</button>
    </PrefRow>
    {!!dirPaths.length && <div className="cache-directories" role="region" aria-label={t("library.cache.directories")} tabIndex={0}>
      {dirPaths.map(path => {
        const root = rootByPath.get(path);
        const provider = providerByPath.get(path);
        const providerLabel = provider ? t(`library.cache.provider.${provider}`) : null;
        const connected = !root || root.state === "online";
        const label = !root ? t("library.folders.connected")
          : root.state === "online" || root.state === "offline"
          ? t(connected ? "library.folders.connected" : "library.folders.offline")
          : t("library.cache.lastCheck", { state: root.state, error: "" });
        return <div className="cache-directory" key={path}>
          <span className="cache-directory-path" title={path}>{path}</span>
          {providerLabel && <span className={`cache-directory-provider${provider !== "local" ? " remote" : ""}`}
            title={t("library.cache.providerTitle", { provider: providerLabel })}>{providerLabel}</span>}
          <span className="cache-directory-status" role="img" aria-label={label}
            title={`${label}${root?.error ? ` — ${root.error}` : ""}`}>
            <span className={`drive-dot${connected ? "" : " off"}`} />
          </span>
        </div>;
      })}
    </div>}
    {error && <p role="alert" className="prefs-error">{error}</p>}
  </>;
}

const CLIP_REPO = "https://github.com/openai/CLIP";

export function ClipPrefs() {
  const { status, busy, error, setError, run } = useSearchStatus();
  const { all } = useInstall();
  const [probe, setProbe] = useState("");
  const model = status?.model;
  const queue = status?.queue;
  const downloading = !!model?.downloading || (all.running && all.at?.key === "clip");
  const installed = !!model?.verified;
  const size = sizeLabel(model?.bytes || 608_000_000, uiFmt);
  const pill = downloading ? { kind: "prog", icon: "spinner" as const, text: t("aimodels.subject.downloading") }
    : installed ? { kind: "ok", icon: "check" as const, text: t("aimodels.st.installed") }
    : { kind: "off", icon: "dashed" as const, text: t("aimodels.st.notInstalled") };
  const err = error || model?.error || "";
  const message = err || (downloading ? t("library.cache.downloading")
    : probe || (installed ? t("library.clip.warning") : t("aimodels.clip.missing")));
  return (
    <section className="pack" data-pref-card="local-search" data-pack="clip" data-state={installed ? "installed" : "none"}>
      <div className="pack-h">
        <div className="pack-t">
          <h5>{t("library.clip.title")}</h5>
          <a className="pack-chip pack-chip-link" href={CLIP_REPO}
             onClick={(e) => { e.preventDefault(); void openUrl(CLIP_REPO); }}
             title={t("aimodels.licence", { name: "MIT" })}>MIT</a>
          <span className="pack-chip">{size}</span>
        </div>
        <span className={`pack-st ${pill.kind}`} role="status">
          <PillIconSvg icon={pill.icon} /><span className="pack-st-text">{pill.text}</span>
        </span>
      </div>
      <dl className="pack-dl">
        <dt>{t("aimodels.whatItDoes")}</dt><dd>{t("aimodels.clip.does")}</dd>
        <dt>{t("aimodels.usedFor")}</dt><dd>{t("aimodels.clip.usedFor")}</dd>
        <dt>{t("aimodels.whatHappens")}</dt><dd className="quiet">{t("aimodels.clip.photos")}</dd>
      </dl>
      <div className="pack-slot" data-tone={err ? "bad" : "plain"}>
        <div className="pack-msg" role={err ? "alert" : undefined}>
          <span className="pack-msg-text">{message}</span>
          <span className="pack-msg-right" />
        </div>
        <div className="pack-bar" aria-hidden="true"><i style={{ width: "0%" }} /></div>
      </div>
      <div className="pack-acts">
        <span className="pack-acts-grow" />
        {installed && !downloading && (
          <button className="btn small pack-btn" title={t("library.cache.modelCheckHint")}
                  disabled={busy || all.running || !!queue?.paused} onClick={() => void run(async () => {
            setProbe(""); const result = await commands.searchModelProbe();
            setProbe(t("library.cache.probe", { text: result.dimensions, image: result.image_dimensions, timing: result.elapsed_ms === null ? t("library.cache.timingUnavailable") : t("library.cache.elapsed", { ms: Math.round(result.elapsed_ms) }) }));
          })}>{t("library.cache.check")}</button>
        )}
        {downloading && (
          <button className="btn small pack-btn" onClick={() => void commands.searchModelCancel().catch(e => setError(String(e)))}>
            {t("library.cache.cancel")}
          </button>
        )}
        <button className={`btn small pack-btn${!installed ? " primary" : ""}`} disabled={busy || downloading || all.running || !model} onClick={() => void run(async () => {
          const had = status!.model_installed;
          await commands.searchModelDownload(true);
          window.dispatchEvent(new Event("ai-models-changed"));
          if (!had) void offerReindex(["clip"]);
        })}>{t("library.cache.download", { size })}</button>
      </div>
    </section>
  );
}
