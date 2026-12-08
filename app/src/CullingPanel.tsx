// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { commands } from "./commands";
import { ResetIcon } from "./icons";
import { Chevron, Collapse } from "./Collapse";
import type { CullSettings } from "./bindings";
import { loadCullDefaults, storeCullDefaults } from "./cullDefaults";
import { BlurOptions, DuplicateOptions } from "./CullOptions";
import { settings } from "./settings";
import { keepPointer } from "./ActivityBar";
import { stopCull } from "./background";
import { DEFAULT_SETTINGS, canReset, canReview, changesToLose, optionsChanged, runView, sectionSettings, statusOf, type CullAsk, type CullDefaults, type CullPreset, type CullProgress, type CullSection, type Finish } from "./cullModel";
import { clearedSessions, endFinish, setFillLive, setFillPaused, showPlan, useCull } from "./cullStore";
import { formatNumber, t } from "./i18n";

// `autoCull` is given only where the grid's photos are (the Library column);
// without it the sections are there but Run cannot be used
export type AutoCullHooks = {
  enabled: boolean; onReview: () => void;
  ask: CullAsk | null;                       // the photos a run would look at, as App last read them
  refresh: () => void;                       // read them again (a section opened, the selection changed)
  watch: string;                             // changes when the photos a run would look at may have
  request: { n: number; preset: CullPreset } | null;   // the menu or a folder asked for Auto Cull: open the sections
  clipReady: boolean; clipMissing: number | null; onSetUpClip: () => void;
  onRun: (settings: CullSettings, keepMine: boolean, rules: { min: number | null; max: number | null } | null) => void;
};

type Open = Record<CullSection, boolean>;
const OPEN_KEY = "immage.cull.open";
const loadOpen = (focus: boolean): Open => {
  let o: Open = { blur: false, duplicates: false };
  try {
    const raw = JSON.parse(settings.get(OPEN_KEY) ?? "{}");
    o = { blur: raw.blur === true, duplicates: raw.duplicates === true };
  } catch { /* closed */ }
  // one section at a time in Focus mode: the first that was open
  return focus && o.blur && o.duplicates ? { blur: true, duplicates: false } : o;
};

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

export function CullingPanel({ disabled, onPreview, expanded, onToggle, focusMode, autoCull }: {
  disabled: boolean; onPreview: () => void; expanded: boolean; onToggle: (alt: boolean) => void;
  focusMode: boolean; autoCull?: AutoCullHooks;
}) {
  const cull = useCull();
  const status = statusOf(cull.running, cull.plan);
  const statusText = status.kind === "running" ? t("app.culling.statusRunning")
    : status.kind === "review" ? t("app.culling.statusReview", { n: formatNumber(status.n) })
    : status.kind === "applied" ? t("app.culling.statusApplied") : "";
  // one cull at a time; without photos or a grid there is nothing to cull
  const usable = !!autoCull?.enabled && !cull.running;
  const why = cull.running ? t("app.culling.runningHint") : !autoCull?.enabled ? t("app.culling.blurHint") : undefined;

  // the sections follow Focus mode as the Export dialog's do: opening one closes the other, Alt keeps both
  const [open, setOpen] = useState<Open>(() => loadOpen(focusMode));
  const toggle = (id: CullSection, alt = false) => setOpen((o) => {
    const other: CullSection = id === "blur" ? "duplicates" : "blur";
    const solo = focusMode ? !alt && !o[id] : alt;
    const n = solo ? { ...o, [id]: !o[id], [other]: false } as Open : { ...o, [id]: !o[id] };
    try { settings.set(OPEN_KEY, JSON.stringify(n)); } catch { /* not kept */ }
    return n;
  });
  // the options are one set of values, the last used; Highlights is shown in both sections
  const [v, setV] = useState<CullDefaults>(loadCullDefaults);
  const set = (p: Partial<CullDefaults>) => setV((o) => ({ ...o, ...p }));
  const [include, setInclude] = useState<Record<CullSection, boolean>>({ blur: false, duplicates: false });
  const [keepMine, setKeepMine] = useState(true);
  // Keep at least / at most for every set, applied (one undoable change) when the sets are found
  const [min, setMin] = useState(""), [max, setMax] = useState("");

  // Photo > Auto Cull and a folder's menu open both sections, each including the other's look
  const seen = useRef(autoCull?.request?.n ?? 0);
  useEffect(() => {
    const r = autoCull?.request;
    if (!r || r.n === seen.current) return;
    seen.current = r.n;
    const both = r.preset === "both";
    const n: Open = { blur: both || r.preset === "blur", duplicates: both || r.preset === "duplicates" };
    setOpen(n);
    try { settings.set(OPEN_KEY, JSON.stringify(n)); } catch { /* not kept */ }
    if (both) setInclude({ blur: true, duplicates: true });
  }, [autoCull?.request]);
  // the scope is read when a section opens, and again when the photos it covers may have changed
  const anyOpen = open.blur || open.duplicates;
  const refresh = autoCull?.refresh;
  useEffect(() => { if (expanded && anyOpen && !cull.running) refresh?.(); }, [expanded, anyOpen, autoCull?.watch, cull.running]);

  const run = (section: CullSection) => {
    if (!autoCull || !usable) return;
    const settingsNow = sectionSettings(v, section, include[section], autoCull.clipReady);
    const lo = min.trim() === "" ? null : Math.floor(Number(min)), hi = max.trim() === "" ? null : Math.floor(Number(max));
    const ok = (n: number | null) => n === null || (Number.isFinite(n) && n >= 1);
    const rules = settingsNow.groupLookAlikes && ok(lo) && ok(hi) && (lo !== null || hi !== null) && !(lo !== null && hi !== null && lo > hi) ? { min: lo, max: hi } : null;
    storeCullDefaults({ ...v, rejectBlurry: !!settingsNow.rejectBlurry, groupLookAlikes: !!settingsNow.groupLookAlikes });
    autoCull.onRun(settingsNow, keepMine && autoCull.ask?.carryFrom != null, rules);
  };
  const carry = autoCull?.ask?.carryFrom != null;

  // Reset: the shown cull, the run's note and the options go back to nothing. An unapplied session is deleted so it
  // is not restored when the folder reopens; an applied one stays for Undo and is only not shown again in this run
  const [confirming, setConfirming] = useState(false);
  const changed = optionsChanged(v, include, min, max);
  const lose = changesToLose(cull.plan?.session);
  const reset = () => {
    const session = cull.plan?.session;
    setConfirming(false);
    showPlan(null);
    endFinish("dismiss");
    setV(DEFAULT_SETTINGS); setInclude({ blur: false, duplicates: false }); setMin(""); setMax(""); setKeepMine(true);
    storeCullDefaults(DEFAULT_SETTINGS);
    if (!session) return;
    if (session.state === "applied") clearedSessions.add(session.id);
    else void commands.cullDeleteSession(session.id).catch(() => false);
  };
  const common = (id: CullSection) => ({
    idp: `cull-${id}`, v, set, ask: autoCull?.ask ?? null, include: include[id],
    onInclude: (on: boolean) => setInclude((o) => ({ ...o, [id]: on })),
    carry, keepMine, onKeepMine: setKeepMine, canRun: usable, why, onRun: () => run(id),
  });
  const section = (id: CullSection, title: string, body: React.ReactNode) => {
    return <section data-cull-section={id} className={`export-section${open[id] ? " open" : ""}`}>
      <button type="button" className="export-section-head" data-cull-preset={id} aria-expanded={open[id]}
        aria-controls={`cull-${id}-body`} onClick={(e) => toggle(id, e.altKey)}>
        <Chevron open={open[id]} /><span className="title">{title}</span>
      </button>
      <Collapse open={open[id]}>
        <div className="export-section-body" id={`cull-${id}-body`}>
          {body}
        </div>
      </Collapse>
    </section>;
  };
  return <section className={`culling-card panel${expanded ? " expanded" : ""}`}>
    <div className="panel-head"><button type="button" className="panel-title panel-title-toggle" aria-expanded={expanded}
      onClick={(e) => onToggle(e.altKey)}>{t("app.panel.culling")}<Chevron open={expanded} /></button>
      <div className="head-tools">
        <button type="button" className="tool find-clear" disabled={!canReset(!!cull.running, cull.plan, cull.notice, changed)}
          onClick={() => (lose > 0 ? setConfirming(true) : reset())}
          aria-label={t("cull.reset")} title={t("cull.reset")}><ResetIcon /></button>
      </div></div>
    {confirming && cull.plan && <ResetDialog name={cull.plan.session.scopeLabel} n={lose} applied={cull.plan.session.state === "applied"}
      onConfirm={reset} onClose={() => setConfirming(false)} />}
    {expanded && <div className="culling-panel">
    {/* the finished cull is said once to a screen reader, wherever the card is open */}
    <div className="cull-live" role="status">{autoCull && cull.plan && !cull.running ? t("cull.job.done", { total: formatNumber(cull.plan.session.totalCount), reject: formatNumber(cull.plan.session.rejectCount) }) : ""}</div>
    <h2 className="group-label">{t("app.culling.previewSection")}</h2>
    <button className="culling-action" disabled={disabled} onClick={onPreview}>
      <span>{t("menu.culling-preview")}</span><kbd>F</kbd>
    </button>
    {/* the slot is always here, so the heading is the same height with or without a status */}
    <h2 className="group-label">{t("app.culling.autoCull")}<span>{statusText}</span></h2>
    {section("blur", t("app.culling.blur"), <BlurOptions {...common("blur")} />)}
    {section("duplicates", t("app.culling.duplicates"), <DuplicateOptions {...common("duplicates")}
      clipReady={autoCull?.clipReady ?? false} clipMissing={autoCull?.clipMissing ?? null} onSetUpClip={autoCull?.onSetUpClip ?? (() => {})}
      min={min} max={max} onMin={setMin} onMax={setMax} />)}
    {/* how the last run ended; the two lines are reserved so it never moves the sections below */}
    <p className={`cull-run-note${cull.notice?.kind === "failed" ? " warn" : ""}`} role="status">{!cull.running && cull.notice ? <>
      {finishText(cull.notice)}{autoCull && <FinishActions f={cull.notice} onReview={autoCull.onReview} />}</> : ""}</p>
    </div>}
  </section>;
}
