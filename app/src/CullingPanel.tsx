// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { commands } from "./commands";
import { CullingIcon, ResetIcon } from "./icons";
import { CullUnfinishedList, type CullLeftHooks } from "./CullUnfinishedList";
import { PanelAction, PanelHead } from "./PanelCard";
import type { CullSettings } from "./bindings";
import { clearGenreDefaults, loadCullDefaults, loadGenreDefaults, storeCullSetup } from "./cullDefaults";
import { BlurOptions, DuplicateOptions, EyesOptions, GenreOptions, Highlights, ScopeLine } from "./CullOptions";
import { keepPointer } from "./ActivityBar";
import { stopCull } from "./background";
import { GENRE_DEFAULTS, canReset, canReview, changesToLose, genreOf, genreVisibility, optionsChanged, runSettings, runView, statusOf, type CullAsk, type CullDefaults, type CullGenre, type CullProgress, type Finish } from "./cullModel";
import { clearedSessions, endFinish, loadUnfinished, setFillLive, setFillPaused, showPlan, useCull } from "./cullStore";
import { formatNumber, t } from "./i18n";

// `autoCull` is given only where the grid's photos are (the Library column);
// without it the options are there but Run cannot be used
export type AutoCullHooks = {
  enabled: boolean; onReview: () => void;
  saved: { done: number; total: number } | null;   // the folder's applied cull, its review closed: back to it (and its Undo)
  left: CullLeftHooks;                       // the culls not applied yet
  onResume: () => void;
  ask: CullAsk | null;                       // the photos a run would look at, as App last read them
  refresh: () => void;                       // read them again (the panel opened, the selection changed)
  watch: string;                             // changes when the photos a run would look at may have
  clipReady: boolean; clipMissing: number | null; onSetUpClip: () => void;
  subjectReady: boolean | null; eyesReady: boolean | null; onSetUpModels: () => void;
  onRun: (settings: CullSettings, keepMine: boolean) => void;
};

// "Measuring photos... 120 of 250", and about how long is left
export function runText(p: CullProgress, now = Date.now()): { line: string; left: string; fraction: number } {
  const v = runView(p, now);
  const line = v.phase === "grouping" ? t("cull.run.grouping")
    : v.phase === "starting" ? t("cull.run.starting", { total: formatNumber(v.total) })
    : v.phase === "eyes" ? t("cull.run.eyes", { done: formatNumber(v.done), total: formatNumber(v.total) })
    : t("cull.run.measuring", { done: formatNumber(v.done), total: formatNumber(v.total) });
  const left = v.leftSec === null ? "" : v.leftSec >= 90 ? t("cull.run.leftMin", { n: formatNumber(Math.round(v.leftSec / 60)) })
    : t("cull.run.leftSec", { n: formatNumber(Math.max(1, v.leftSec)) });
  return { line, left, fraction: v.fraction };
}

// how a run ended: a finished one says what it found
export const finishText = (f: Finish) => f.kind === "done"
  ? t("cull.done.text", { kept: formatNumber(f.kept), rejected: formatNumber(f.rejected) }) : f.text;

// Review (a finished run only) and dismiss, which end the result; `review` opens the review card
function FinishActions({ f, onReview }: { f: Finish; onReview: () => void }) {
  return <>
    {canReview(f) && <button type="button" className="cull-finish-review" onClick={() => { endFinish("review"); onReview(); }}>{t("cull.done.review")}</button>}
    <button type="button" className="cull-finish-x" aria-label={t("cull.done.dismiss")} title={t("cull.done.dismiss")} onClick={() => endFinish("dismiss")}>×</button>
  </>;
}

const FILL_POLL_MS = 1000;

// bottom left, with the other activity lines: the run's count, Pause and Live while it measures,
// Stop, then how it ended
export function CullPill({ onShow, onReview }: { onShow: () => void; onReview: () => void }) {
  const cull = useCull();
  const fill = cull.fill;
  useEffect(() => {
    if (fill?.live && fill.last !== null) window.dispatchEvent(new CustomEvent("cull-reveal", { detail: { imgid: fill.last } }));
  }, [fill?.live, fill?.last]);
  // Pause is the analysis queue's own switch, which General > Background work and Find's indicator also set:
  // read the real state while the run is up, so a pause made elsewhere shows here
  const watching = fill !== null && !!cull.progress;
  useEffect(() => {
    if (!watching) return;
    let alive = true;
    const read = async () => {
      try { const s = await commands.searchAnalysisStatus(); if (alive) setFillPaused(s.paused); } catch { /* the last reading stays */ }
    };
    void read();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void read(); }, FILL_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [watching]);
  if (!cull.progress && !cull.notice) return null;
  if (cull.progress) {
    const r = runText(cull.progress);
    const pause = async () => {
      if (!fill) return;
      const next = !fill.paused;
      setFillPaused(next);
      try { await commands.searchPause(next); } catch { setFillPaused(!next); }
    };
    return <div className="activity cull-pill" role="group" aria-label={t("cull.job.title")} {...keepPointer}>
      <button type="button" className="cull-pill-main" onClick={onShow}
        title={fill?.shown ? `${t("cull.run.show")}\n${t("cull.fill.note")}` : t("cull.run.show")}>
        <span role="status">{t("cull.run.pill", { text: r.line })}{r.left ? ` · ${r.left}` : ""}</span>
        <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * r.fraction)}>
          <div style={{ width: `${100 * r.fraction}%` }} /></div>
      </button>
      {fill && <button type="button" aria-pressed={fill.paused} onClick={() => void pause()}>{t(fill.paused ? "cull.fill.resume" : "cull.fill.pause")}</button>}
      {fill?.shown && <button type="button" aria-pressed={fill.live} title={t("cull.fill.liveHint")} onClick={() => setFillLive(!fill.live)}>{t("cull.fill.live")}</button>}
      <button type="button" disabled={cull.progress.stopping} onClick={stopCull}>
        {cull.progress.stopping ? t("library.activity.stopping") : t("cull.run.stop")}</button>
    </div>;
  }
  // the result stays until dismissed
  const n = cull.notice!;
  return <div className={`activity cull-pill cull-finish ${n.kind}`} role="status" {...keepPointer}>
    <span className={n.kind === "failed" ? "failed" : ""}>{finishText(n)}</span>
    <FinishActions f={n} onReview={onReview} />
  </div>;
}

// Reset asks first only when the user has changes of their own to lose
function ResetDialog({ name, n, applied, onConfirm, onClose }: { name: string; n: number; applied: boolean; onConfirm: () => void; onClose: () => void }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("button.danger")?.focus();
    const back = opener.current;
    return () => { if (back && back.isConnected && back !== document.body) back.focus(); };
  }, []);
  // on the body, as the app's other dialogs: inside the card it would be clipped with the card
  return createPortal(<div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
    <div ref={box} className="modal" role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className="modal-head"><h2 id={id}>{t("cull.reset.title")}</h2></div>
      <div className="modal-body">
        <p>{t("cull.reset.body", { name, n, count: formatNumber(n) })}</p>
        {applied && <p>{t("cull.reset.applied")}</p>}
      </div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
        <button type="button" className="btn danger" onClick={onConfirm}>{t("cull.reset.confirm")}</button>
      </div>
    </div>
  </div>, document.body);
}

export function CullingPanel({ disabled, onPreview, expanded, onToggle, autoCull }: {
  disabled: boolean; onPreview: () => void; expanded: boolean; onToggle: (alt: boolean) => void;
  autoCull?: AutoCullHooks;
}) {
  const cull = useCull();
  const status = statusOf(cull.running, cull.plan);
  const statusText = status.kind === "running" ? t("app.culling.statusRunning")
    : status.kind === "review" ? t("app.culling.statusReview", { n: formatNumber(status.n) })
    : status.kind === "applied" ? t("app.culling.statusApplied") : "";
  // one cull at a time; without photos or a grid there is nothing to cull
  const usable = !!autoCull?.enabled && !cull.running;
  const why = cull.running ? t("app.culling.runningHint") : !autoCull?.enabled ? t("app.culling.blurHint") : undefined;

  const [v, setV] = useState<CullDefaults>(loadCullDefaults);
  const genre = genreOf(v);
  const vis = genreVisibility(genre);
  const set = (p: Partial<CullDefaults>) => {
    const next = { ...v, ...p };
    setV(next);
    storeCullSetup(next);
  };
  const switchGenre = (nextGenre: CullGenre) => {
    if (nextGenre === genre) return;
    const next = loadGenreDefaults(nextGenre);
    storeCullSetup(v);
    setV(next);
    storeCullSetup(next);
  };

  // the scope is read when the card opens, and again when the photos it covers may have changed
  const refresh = autoCull?.refresh;
  useEffect(() => { if (expanded && !cull.running) refresh?.(); }, [expanded, autoCull?.watch, cull.running]);

  const run = () => {
    if (!autoCull || !usable) return;
    const settingsNow = runSettings(v, autoCull.clipReady);
    // the user's changes to the folder's last cull always carry over to the new one
    autoCull.onRun(settingsNow, autoCull.ask?.carryFrom != null);
  };
  const carry = autoCull?.ask?.carryFrom != null;

  // Reset: the shown cull, the run's note and the options go back to the active genre's defaults. An unapplied session is deleted so it
  // is not restored when the folder reopens; an applied one stays for Undo and is only not shown again in this run
  const [confirming, setConfirming] = useState(false);
  const changed = optionsChanged(v);
  const lose = changesToLose(cull.plan?.session);
  const reset = () => {
    const session = cull.plan?.session;
    setConfirming(false);
    showPlan(null);
    endFinish("dismiss");
    setV(GENRE_DEFAULTS[genre]);
    clearGenreDefaults(genre);
    if (!session) return;
    if (session.state === "applied") clearedSessions.add(session.id);
    else void commands.cullDeleteSession(session.id).catch(() => false).then(() => loadUnfinished(commands.cullUnfinished));
  };
  const common = (id: string) => ({ idp: `cull-${id}`, v, set });
  return <section className={`culling-card panel${expanded ? " expanded" : ""}`}>
    <PanelHead open={expanded} onToggle={onToggle}
      title={<>{t("app.panel.culling")}{statusText && <span className="cull-head-status">{statusText}</span>}</>}>
      <PanelAction className="culling-action" label={t("menu.culling-preview")} hint={`${t("menu.culling-preview")} (F)`} disabled={disabled}
        onClick={onPreview}><CullingIcon /></PanelAction>
      <PanelAction className="find-clear" label={t("cull.reset")} disabled={!canReset(!!cull.running, cull.plan, cull.notice, changed)}
        onClick={() => (lose > 0 ? setConfirming(true) : reset())}><ResetIcon /></PanelAction>
    </PanelHead>
    {confirming && cull.plan && <ResetDialog name={cull.plan.session.scopeLabel} n={lose} applied={cull.plan.session.state === "applied"}
      onConfirm={reset} onClose={() => setConfirming(false)} />}
    {expanded && <div className="culling-panel">
    {/* the finished cull is said once to a screen reader, wherever the card is open */}
    <div className="cull-live" role="status">{autoCull && cull.plan && !cull.running ? t("cull.job.done", { total: formatNumber(cull.plan.session.totalCount), reject: formatNumber(cull.plan.session.rejectCount) }) : ""}</div>
    {/* also over an open review and during a run: leaving Compare keeps the review, and the list must not go with it */}
    {autoCull && <CullUnfinishedList hooks={autoCull.left} />}
    <div className="cull-genre-section">
      <GenreOptions idp="cull-genre" genre={genre} onSelect={switchGenre} />
    </div>
    <section data-cull-section="blur" className="cull-section">
      <h3 className="cull-section-head">{t("app.culling.blur")}</h3>
      <BlurOptions {...common("blur")} ready={autoCull?.subjectReady ?? null} onSetUp={autoCull?.onSetUpModels} />
    </section>
    <section data-cull-section="duplicates" className="cull-section">
      <h3 className="cull-section-head">{t("app.culling.duplicates")}</h3>
      <DuplicateOptions {...common("duplicates")} ask={autoCull?.ask ?? null}
        clipReady={autoCull?.clipReady ?? false} clipMissing={autoCull?.clipMissing ?? null} onSetUpClip={autoCull?.onSetUpClip ?? (() => {})} />
    </section>
    {vis.closedEyes && <section data-cull-section="eyes" className="cull-section">
      <h3 className="cull-section-head">{t("app.culling.eyes")}</h3>
      <EyesOptions {...common("eyes")} ready={autoCull?.eyesReady ?? null} onSetUp={autoCull?.onSetUpModels} />
    </section>}
    <div className="cull-highlights"><Highlights {...common("blur")} idp="cull" /></div>
    {autoCull?.saved && !cull.plan && !cull.running && <div className="cull-saved" role="group" aria-label={t("cull.saved.title")}>
      <span>{autoCull.saved.total > 0 ? t("cull.saved.progress", { done: formatNumber(autoCull.saved.done), n: autoCull.saved.total }) : t("cull.saved.title")}</span>
      <button type="button" className="btn primary" onClick={autoCull.onResume}>{t("cull.saved.resume")}</button>
    </div>}
    {carry && <p className="cull-note cull-carry">{t("cull.summary.editsValue")}</p>}
    <button type="button" className="btn primary cull-go" disabled={!usable || !autoCull?.ask || autoCull.ask.items.length === 0}
      title={usable ? undefined : why} onClick={run}>{t("cull.dialog.run")}</button>
    {!cull.running && cull.notice ? (
      <p className={`cull-run-note${cull.notice.kind === "failed" ? " warn" : ""}`} role="status">
        {finishText(cull.notice)}{autoCull && <FinishActions f={cull.notice} onReview={autoCull.onReview} />}
      </p>
    ) : (
      <div className="cull-foot"><ScopeLine idp="cull-scope" ask={autoCull?.ask ?? null} /></div>
    )}
    </div>}
  </section>;
}
