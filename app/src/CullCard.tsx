// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review of an Auto Cull: its own card between Culling and Find in the
// Library column. One Show list filters the grid (App applies reviewOrder), a
// closed "Mark highlights" row holds the rating and color Apply gives the
// highlights, and a footer that never scrolls has the status line and Apply and
// Undo. The photos carry a badge (Filmstrip.tsx) and the lightbox an inspector
// (CullInspector.tsx). Nothing here changes size as the state does: the list,
// the summary, the status line (two lines) and both buttons are always laid
// out, and only text, count digits and disabled or selected states change.
import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Chevron } from "./Collapse";
import { commands, type CullApplyResult, type CullChange } from "./commands";
import { loadCullDefaults, storeCullDefaults } from "./cullDefaults";
import { applyView, canApply, canRedoEdit, canUndoEdit, chipCounts, chipsFor, groupingNote, hasSets, nextChip, reviewChips, reviewProgress, SUB_CHIPS, undoEntry, viewFor,
  type ApplyProgress, type CullChip, type CullView, type ReviewShow } from "./cullModel";
import { errorText } from "./cullError";
import { runCullApply } from "./background";
import { jumpEdit, labelText, redoEdit, undoEdit } from "./cullEdits";
import { ApplyDialog } from "./CullEditDialogs";
import { openDialog, setCull, setShow, setView, updatePlan, useCull } from "./cullStore";
import { LABEL_COLORS } from "./library";
import { formatNumber, t } from "./i18n";

const LABEL_KEYS = ["library.culling.red", "library.culling.yellow", "library.culling.green", "library.culling.blue", "library.culling.purple"];

// the footer's line while an Apply or Undo runs: the stage and count (hidden
// from screen readers, which hear the stage and the bar's value text), and the time left
function applyText(p: ApplyProgress, now: number) {
  const v = applyView(p, now);
  const count = v.total > 0 ? t(v.count, { done: formatNumber(v.done), total: formatNumber(v.total) }) : t(v.name);
  const left = v.leftSec === null ? "" : v.leftSec >= 90 ? t("cull.run.leftMin", { n: formatNumber(Math.round(v.leftSec / 60)) })
    : t("cull.run.leftSec", { n: formatNumber(Math.max(1, v.leftSec)) });
  return { name: t(v.name), line: left ? `${count} · ${left}` : count, fraction: v.fraction };
}

type Note = { kind: "applied" | "undone" | "error"; text: string; skipped?: string[] };

export function CullCard({ expanded, onToggle, onChanges, onClose }: {
  expanded: boolean; onToggle: (alt: boolean) => void;
  onChanges: (changes: CullChange[]) => void;   // library entries Apply or Undo rewrote
  onClose: () => void;                          // ends the review
}) {
  const { plan, chip, applying, view, show, history } = useCull();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // the time left is a clock: it moves between the backend's reports too
  const [, tick] = useState(0);
  useEffect(() => {
    if (!applying) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [applying !== null]);
  const [note, setNote] = useState<Note | null>(null);
  const [rating, setRating] = useState(() => loadCullDefaults().highlightRating);
  const [label, setLabel] = useState(() => loadCullDefaults().highlightLabel);
  const [options, setOptions] = useState(false);
  const optionsId = useId();
  const list = useRef<HTMLDivElement>(null);
  // the "Undone" or result text lasts until the filter or the options change
  useEffect(() => { setNote((n) => (n && n.kind === "error" ? n : null)); }, [chip, rating, label]);
  if (!plan) return null;
  const session = plan.session;
  const counts = chipCounts(plan.decisions);
  const shown = chipsFor(session.settings);
  const applied = session.state === "applied";
  const grouped = session.settings.groupLookAlikes !== false;
  const how = groupingNote(session);
  const sets = hasSets(plan), arranged = viewFor(view, plan);

  async function finish(r: CullApplyResult, kind: "applied" | "undone", text: string) {
    onChanges(r.changes);
    const skipped = r.skipped.map((s) => `${s.path.split(/[\\/]/).pop()}: ${errorText(s.error)}`);
    setNote({ kind, text: skipped.length ? `${text} ${t("cull.panel.skippedCount", { n: formatNumber(skipped.length) })}` : text, skipped });
    const next = await commands.cullSession(session.id);
    if (next) updatePlan(next);
  }
  async function apply() {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      storeCullDefaults({ ...loadCullDefaults(), highlightRating: rating, highlightLabel: label });
      const r = await runCullApply(session.id, "apply", () => commands.cullApply(session.id, { reject: true, highlightRating: rating || null, highlightLabel: label || null }));
      await finish(r, "applied", r.byYou > 0 ? t("cull.panel.appliedEdits", { rejected: formatNumber(r.rejected), n: r.byYou })
        : t("cull.panel.applied", { rejected: formatNumber(r.rejected), highlighted: formatNumber(r.highlighted) }));
    } catch (e) { setNote({ kind: "error", text: t("cull.panel.failed", { error: errorText(e) }) }); }
    finally { setBusy(false); }
  }
  async function undo() {
    if (busy) return;
    setBusy(true); setNote(null);
    try {
      const r = await runCullApply(session.id, "undo", () => commands.cullUndo(session.id));
      await finish(r, "undone", t("cull.panel.undone", { n: formatNumber(r.restored) }));
    } catch (e) { setNote({ kind: "error", text: t("cull.panel.failed", { error: errorText(e) }) }); }
    finally { setBusy(false); }
  }

  // Apply says what it will do with the user's changes first, when there are any or sets still to review
  const progress = reviewProgress(plan.sets);
  const review = sets && plan.sets.length > 0;
  const asks = review && (history.cursor > 0 || progress.done < progress.total);
  const pick = (c: CullChip) => { if (c !== chip) setCull({ chip: c }); };
  const pickShow = (c: ReviewShow) => setShow(c);
  const chipsKeys = (e: React.KeyboardEvent) => {
    const order = ["all", "todo", "done"] as const;
    const at = order.indexOf(show);
    const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? 2 : by ? Math.min(2, Math.max(0, at + by)) : -1;
    if (to < 0) return;
    e.preventDefault();
    pickShow(order[to]);
    e.currentTarget.querySelector<HTMLElement>(`[data-show="${order[to]}"]`)?.focus();
  };
  const busyNow = busy || !!applying;
  // a radiogroup with one tab stop: arrows, Home and End select the next row with photos
  const keys = (e: React.KeyboardEvent) => {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const to = nextChip(shown, counts, chip, e.key);
    pick(to);
    list.current?.querySelector<HTMLElement>(`[data-chip="${to}"]`)?.focus();
  };
  const optionsSummary = !rating && !label ? t("cull.panel.optionsOff")
    : [rating ? t("library.culling.stars", { count: rating }) : "", label ? t(LABEL_KEYS[Math.log2(label)]) : ""].filter(Boolean).join(" · ");
  // the status line is never empty
  const run = applying && applying.session === session.id ? applyText(applying, Date.now()) : null;
  const status = run ? run.line : note ? note.text
    : applied ? t("cull.panel.applied", { rejected: formatNumber(session.rejectCount), highlighted: formatNumber(session.highlightCount) })
    : session.rejectCount === 0 ? t("cull.panel.nothing")
    : t("cull.panel.idle", { n: session.rejectCount });

  return <section className={`panel cull-card${expanded ? " expanded" : ""}`} aria-label={t("cull.review.title")}>
    <div className="panel-head">
      <button type="button" className="panel-title panel-title-toggle" aria-expanded={expanded}
        onClick={(e) => onToggle(e.altKey)}>{t("cull.review.title")}<Chevron open={expanded} /></button>
      <div className="head-tools">
        <button type="button" className="tool" onClick={onClose} aria-label={t("cull.panel.close")} title={t("cull.panel.close")}><X size={14} aria-hidden="true" /></button>
      </div>
    </div>
    {expanded && <>
    <div className="cull-body" aria-busy={busy || !!run}>
      <p className="cull-summary">{t(grouped ? "cull.panel.summary" : "cull.panel.summaryNoSets", { total: formatNumber(session.totalCount), groups: formatNumber(session.groupCount) })}</p>
      {how && <p className={`cull-summary cull-how${how.fellBack ? " warn" : ""}`}>
        {how.fellBack ? t("cull.panel.groupedFallback", { asked: t(`cull.tier.${how.requested}`), used: t(`cull.tier.${how.used}`) })
          : t("cull.panel.groupedBy", { mode: t(`cull.tier.${how.used}`) })}
        {how.untimed > 0 && <> {t("cull.panel.groupedUntimed", { n: formatNumber(how.untimed) })}</>}</p>}
      {session.failed.length > 0 && <p className="cull-summary warn">{t("cull.panel.failedPhotos", { n: formatNumber(session.failed.length) })}</p>}
      {/* the arrangement: a fixed-height row, disabled with a note when the plan has no sets to group */}
      <h2 className="group-label" id={`${optionsId}-view`}>{t("cull.view.label")}</h2>
      <div className="cull-view segmented" role="radiogroup" aria-labelledby={`${optionsId}-view`} onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key) || !sets) return;
        e.preventDefault();
        const to: CullView = e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "Home" ? "folder" : "set";
        setView(to);
        e.currentTarget.querySelector<HTMLElement>(`[data-view="${to}"]`)?.focus();
      }}>
        {(["folder", "set"] as const).map((v) => <button key={v} type="button" role="radio" data-view={v} aria-checked={arranged === v}
          aria-disabled={!sets ? true : undefined} tabIndex={arranged === v ? 0 : -1} className={arranged === v ? "active" : ""}
          onClick={() => { if (sets && v !== view) setView(v); }}>{t(`cull.view.${v}`)}</button>)}
      </div>
      <p className="cull-summary cull-view-note">{!sets ? t(grouped ? "cull.view.noSets" : "cull.view.notGrouped") : ""}</p>
      {review && arranged === "set" && <>
        <h2 className="group-label" id={`${optionsId}-review`}>{t("cull.review.block")}</h2>
        <p className="cull-progress-text" id={`${optionsId}-progress`}>{t("cull.review.progress", { done: formatNumber(progress.done), n: progress.total })}</p>
        <div className="cull-progress" role="progressbar" aria-labelledby={`${optionsId}-progress`} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
          <div style={{ width: `${progress.total ? (100 * progress.done) / progress.total : 0}%` }} /></div>
        <div className="cull-chips" role="radiogroup" aria-label={t("cull.review.show")} onKeyDown={chipsKeys}>
          {reviewChips(progress).map((c) => <button key={c.id} type="button" role="radio" data-show={c.id} aria-checked={show === c.id} tabIndex={show === c.id ? 0 : -1}
            className={`cull-chip${show === c.id ? " on" : ""}`} onClick={() => pickShow(c.id)}>
            <span>{t(`cull.review.${c.id}`)}</span><b>{formatNumber(c.n)}</b></button>)}
        </div>
      </>}
      <h2 className="group-label" id={`${optionsId}-show`}>{t("cull.panel.show")}</h2>
      <div className="cull-list" ref={list} role="radiogroup" aria-labelledby={`${optionsId}-show`} onKeyDown={keys}>
        {shown.map((c) => {
          const n = counts[c], on = chip === c, empty = c !== "all" && n === 0;
          const name = t(`cull.chip.${c}`);
          return <button key={c} type="button" role="radio" data-chip={c} aria-checked={on} aria-disabled={empty && !on ? true : undefined}
            tabIndex={on ? 0 : -1} title={name}
            className={`cull-row${SUB_CHIPS.includes(c) ? " sub" : ""}${on ? " on" : ""}${empty ? " empty" : ""}`}
            onClick={() => { if (!empty || on) pick(c); }}>
            <span className={`cull-mark ${c}`} aria-hidden="true">{c === "highlights" ? "★" : ""}</span>
            <span className="cull-name">{name}</span>
            <span className="cull-count">{formatNumber(n)}</span>
          </button>;
        })}
      </div>
      <div className="cull-opts">
        <button type="button" className="cull-row cull-opts-toggle" aria-expanded={options} aria-controls={optionsId}
          onClick={() => setOptions(!options)}>
          <Chevron open={options} />
          <span className="cull-name">{t("cull.panel.options")}</span>
          <span className="cull-opts-sum">{optionsSummary}</span>
        </button>
        {options && <div id={optionsId} className="cull-opts-body">
          <div className="cull-pair">
            <label htmlFor={`${optionsId}-rating`}>{t("cull.panel.rating")}</label>
            <select id={`${optionsId}-rating`} value={rating} disabled={applied || busy} onChange={(e) => setRating(Number(e.target.value))}>
              <option value={0}>{t("cull.apply.noRating")}</option>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{t("library.culling.stars", { count: n })}</option>)}
            </select>
          </div>
          <div className="cull-pair">
            <label htmlFor={`${optionsId}-label`}>{t("cull.panel.label")}</label>
            <select id={`${optionsId}-label`} value={label} disabled={applied || busy} onChange={(e) => setLabel(Number(e.target.value))}>
              <option value={0}>{t("cull.apply.noLabel")}</option>
              {LABEL_COLORS.map((c, n) => <option key={c} value={1 << n}>{t(LABEL_KEYS[n])}</option>)}
            </select>
          </div>
        </div>}
      </div>
      {review && <>
        <h2 className="group-label" id={`${optionsId}-yours`}>{t("cull.edit.title")}</h2>
        <p className="cull-summary cull-yours" title={t("cull.edit.differ", { n: plan.session.editedCount ?? 0 })}>
          {t("cull.edit.count", { n: history.cursor })} · {t("cull.edit.differ", { n: plan.session.editedCount ?? 0 })}</p>
        <div className="cull-undo-row">
          <button type="button" className="btn" disabled={busyNow || !canUndoEdit(history)} onClick={() => void undoEdit()}
                  title={canUndoEdit(history) ? t("cull.edit.undoWhat", { what: labelText(undoEntry(history)!.label) }) : t("cull.edit.undo")}>
            <span>{canUndoEdit(history) ? t("cull.edit.undoWhat", { what: labelText(undoEntry(history)!.label) }) : t("cull.edit.undo")}</span></button>
          <button type="button" className="btn" disabled={busyNow || !canRedoEdit(history)} onClick={() => void redoEdit()}><span>{t("cull.edit.redo")}</span></button>
        </div>
        <button type="button" className="cull-rules" disabled={busyNow} onClick={() => openDialog({ kind: "limits", set: null })}>{t("cull.menu.rulesAll")}</button>
        <details className="cull-hist">
          <summary>{t("cull.edit.history")}</summary>
          <ol className="cull-hist-list" aria-label={t("cull.edit.history")}>
            <li><button type="button" aria-current={history.cursor === 0 ? "step" : undefined} className={history.cursor === 0 ? "now" : ""}
                        disabled={busyNow} onClick={() => void jumpEdit(0)}><span>{t("cull.edit.historyStart")}</span>{history.cursor === 0 && <i>{t("cull.edit.historyNow")}</i>}</button></li>
            {history.entries.map((e, k) => <li key={e.seq} className={k >= history.cursor ? "future" : ""}>
              <button type="button" aria-current={history.cursor === k + 1 ? "step" : undefined} className={history.cursor === k + 1 ? "now" : ""}
                      disabled={busyNow} onClick={() => void jumpEdit(k + 1)}>
                <span>{labelText(e.label)}</span>{history.cursor === k + 1 && <i>{t("cull.edit.historyNow")}</i>}</button></li>)}
          </ol>
          {history.entries.length >= 500 && <p className="cull-summary">{t("cull.edit.capNote")}</p>}
        </details>
      </>}
      {note?.skipped && note.skipped.length > 0 && <details className="cull-skipped"><summary>{t("cull.panel.skipped", { n: formatNumber(note.skipped.length) })}</summary>
        <ul className="cull-reasons">{note.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul></details>}
    </div>
    <div className="cull-card-foot">
      <p className={`cull-result${note?.kind === "error" && !run ? " warn" : ""}`} role="status" aria-live="polite">
        {run ? <><span aria-hidden="true">{status}</span><span className="sr-only">{run.name}</span></> : status}</p>
      <div className="cull-apply-bar" role="progressbar" aria-label={t("cull.review.title")}
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={run ? Math.round(100 * run.fraction) : 0} aria-valuetext={run ? run.line : undefined}
        aria-hidden={run ? undefined : true} data-on={run ? "true" : "false"}>
        <div style={{ width: `${run ? 100 * run.fraction : 0}%` }} /></div>
      <div className="cull-actions">
        <button type="button" className="btn primary" disabled={busy || !canApply(session.rejectCount, rating, label, applied)}
          onClick={() => (asks ? setConfirm(true) : void apply())}>{t(applied ? "cull.panel.appliedBtn" : "cull.panel.apply")}</button>
        <button type="button" className="btn" disabled={busy || !applied} onClick={() => void undo()}>{t("cull.panel.undo")}</button>
      </div>
    </div>
    </>}
    {confirm && <ApplyDialog keep={session.keepCount} reject={session.rejectCount}
      onConfirm={() => { setConfirm(false); void apply(); }} onClose={() => setConfirm(false)} />}
  </section>;
}
