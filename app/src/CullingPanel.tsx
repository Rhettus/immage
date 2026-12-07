// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { Chevron } from "./Collapse";
import { keepPointer } from "./ActivityBar";
import { stopCull } from "./background";
import { canReview, runView, statusOf, type CullPreset, type CullProgress, type Finish } from "./cullModel";
import { endFinish, useCull } from "./cullStore";
import { formatNumber, t } from "./i18n";

// `autoCull` is given only where the grid's photos are (the Library column);
// without it the Auto Cull rows are there but cannot be used
export type AutoCullHooks = { enabled: boolean; onOpen: (preset: CullPreset) => void; onReview: () => void };

// "Measuring photos... 120 of 250", and about how long is left
export function runText(p: CullProgress, now = Date.now()): { line: string; left: string; fraction: number } {
  const v = runView(p, now);
  const line = v.phase === "grouping" ? t("cull.run.grouping")
    : v.phase === "starting" ? t("cull.run.starting", { total: formatNumber(v.total) })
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

// the Culling card's Auto Cull rows give their place to the run, so nothing moves
function RunBlock({ progress }: { progress: CullProgress }) {
  const r = runText(progress);
  return <div className="cull-run" role="group" aria-label={t("cull.job.title")}>
    <div className="cull-run-line"><span>{r.line}</span><span className="cull-run-left">{r.left}</span></div>
    <div className="cull-run-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * r.fraction)}>
      <div style={{ width: `${100 * r.fraction}%` }} /></div>
    <button type="button" className="culling-action cull-run-stop" disabled={progress.stopping} onClick={stopCull}>
      {progress.stopping ? t("library.activity.stopping") : t("cull.run.stop")}</button>
  </div>;
}

// over the grid, where the activity lines are not shown: the run's count, then how it ended
export function CullPill({ onShow, onReview }: { onShow: () => void; onReview: () => void }) {
  const cull = useCull();
  if (!cull.progress && !cull.notice) return null;
  if (cull.progress) {
    const r = runText(cull.progress);
    return <div className="activity cull-pill" role="status" {...keepPointer}>
      <button type="button" className="cull-pill-main" onClick={onShow} title={t("cull.run.show")}>
        <span>{t("cull.run.pill", { text: r.line })}{r.left ? ` · ${r.left}` : ""}</span>
        <div className="bar"><div style={{ width: `${100 * r.fraction}%` }} /></div>
      </button>
      <button type="button" disabled={cull.progress.stopping} onClick={stopCull}>
        {cull.progress.stopping ? t("library.activity.stopping") : t("cull.run.stop")}</button>
    </div>;
  }
  // the result stays until dismissed; the pill floats over the grid, so it moves nothing
  const n = cull.notice!;
  return <div className={`activity cull-pill cull-finish ${n.kind}`} role="status" {...keepPointer}>
    <span className={n.kind === "failed" ? "failed" : ""}>{finishText(n)}</span>
    <FinishActions f={n} onReview={onReview} />
  </div>;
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
  const row = (label: string, preset: CullPreset) =>
    <button className="culling-action" data-cull-preset={preset} disabled={!usable} title={usable ? undefined : why} onClick={() => autoCull?.onOpen(preset)}>{label}</button>;
  return <section className={`culling-card panel${expanded ? " expanded" : ""}`}>
    <div className="panel-head"><button type="button" className="panel-title panel-title-toggle" aria-expanded={expanded}
      onClick={(e) => onToggle(e.altKey)}>{t("app.panel.culling")}<Chevron open={expanded} /></button></div>
    {expanded && <div className="culling-panel">
    {/* the finished cull is said once to a screen reader, wherever the card is open */}
    <div className="cull-live" role="status">{autoCull && cull.plan && !cull.running ? t("cull.job.done", { total: formatNumber(cull.plan.session.totalCount), reject: formatNumber(cull.plan.session.rejectCount) }) : ""}</div>
    <h2 className="group-label">{t("app.culling.previewSection")}</h2>
    <button className="culling-action" disabled={disabled} onClick={onPreview}>
      <span>{t("menu.culling-preview")}</span><kbd>F</kbd>
    </button>
    {/* the slot is always here, so the heading is the same height with or without a status */}
    <h2 className="group-label">{t("app.culling.autoCull")}<span>{statusText}</span></h2>
    {/* the rows and the run share one cell: the taller sets the height, only one shows */}
    <div className="cull-rows">
      <div className={cull.running && cull.progress ? "cull-rows-idle" : ""} aria-hidden={cull.running && cull.progress ? true : undefined}>
        {row(t("app.culling.blur"), "blur")}
        {row(t("app.culling.duplicates"), "duplicates")}
      </div>
      {cull.running && cull.progress && <RunBlock progress={cull.progress} />}
    </div>
    {/* how the last run ended; the two lines are reserved so it never moves the rows below */}
    <p className={`cull-run-note${cull.notice?.kind === "failed" ? " warn" : ""}`} role="status">{!cull.running && cull.notice ? <>
      {finishText(cull.notice)}{autoCull && <FinishActions f={cull.notice} onReview={autoCull.onReview} />}</> : ""}</p>
    </div>}
  </section>;
}
