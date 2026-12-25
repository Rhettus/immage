// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review of an Auto Cull: one bar over the Library grid while a plan is shown. It says where the review stands and gives
// the one next action (Start review, Resume at set N, Apply, Done), with the set progress strip, the Show filter as chips and a
// More menu for the rest (undo, history, rules for every set, the arrangement, run again). The sets themselves are reviewed in
// the culling lightbox's Compare view (GridCulling.tsx, LightboxCompare.tsx); Apply asks first in ApplyDialog
// (CullEditDialogs.tsx), which also takes the highlight rating and color. The bar reserves its rows, so only text, counts and
// disabled or selected states change as the state does.
import { Check, Clock, Ellipsis, Redo2, Tags, TriangleAlert, Undo2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { menuKeys, useCardMenu } from "./cardMenu";
import { runCullApply } from "./background";
import { commands, type CullApplyResult, type CullChange } from "./commands";
import { loadCullDefaults, storeCullDefaults } from "./cullDefaults";
import { errorText } from "./cullError";
import { jumpEdit, labelText, openSetCompare, redoEdit, undoEdit } from "./cullEdits";
import { ApplyDialog } from "./CullEditDialogs";
import { CullKeywordsDialog, type KeywordingAccess } from "./CullKeywordsDialog";
import {
  applyView, barStage, BLUR, blurStopState, canRedoEdit, canUndoEdit, chipCounts, firstToReview, groupingNote, nextChip, reviewProgress, setsInOrder,
  showRowsFor, undoEntry, viewFor, type ApplyProgress, type CullChip, type CullView,
} from "./cullModel";
import { openDialog, setCull, setView, undoKeywords, updatePlan, useCull } from "./cullStore";
import { CullSetStrip } from "./CullSetStrip";
import { formatNumber, t } from "./i18n";

// Blurry and Duplicates are chips of their own after Reject; the rarer reasons live under the Reject chip's menu
const REASONS: readonly CullChip[] = ["closedEyes"];

// the line while an Apply or Undo runs: the stage and count (hidden from screen readers, which hear the stage and the bar's value
// text), and the time left
function applyText(p: ApplyProgress, now: number) {
  const v = applyView(p, now);
  const count = v.total > 0 ? t(v.count, { done: formatNumber(v.done), total: formatNumber(v.total) }) : t(v.name);
  const left = v.leftSec === null ? "" : v.leftSec >= 90 ? t("cull.run.leftMin", { n: formatNumber(Math.round(v.leftSec / 60)) })
    : t("cull.run.leftSec", { n: formatNumber(Math.max(1, v.leftSec)) });
  return { name: t(v.name), line: left ? `${count} · ${left}` : count, fraction: v.fraction };
}

// a row of a menu, with the check a choice carries
function Item({ onPick, children, disabled, checked, bar }: { onPick: () => void; children: React.ReactNode; disabled?: boolean; checked?: boolean; bar?: string }) {
  return <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} disabled={disabled} data-bar={bar} onClick={onPick}>
    <span className="check" aria-hidden="true">{checked ? <Check size={12} /> : null}</span><span className="name">{children}</span></button>;
}

type Note = { kind: "applied" | "undone" | "error"; text: string; skipped?: string[] };

export function CullReviewBar({ onChanges, onRunAgain, onClose, keywording }: {
  onChanges: (changes: CullChange[]) => void;   // library entries Apply or Undo rewrote
  onRunAgain: () => void;                       // opens the Culling card to run again
  onClose: (discard: boolean) => void;          // ends the review: kept for later, or forgotten
  keywording: KeywordingAccess;                 // the page's photos and keyword writes, for Keyword keepers
}) {
  const { plan, chip, applying, view, history, blurChecked, keywordUndo } = useCull();
  const [confirm, setConfirm] = useState(false);
  const [keepers, setKeepers] = useState(false);
  const [busy, setBusy] = useState(false);
  // the time left is a clock: it moves between the backend's reports too
  const [, tick] = useState(0);
  useEffect(() => {
    if (!applying) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [applying !== null]);
  const [note, setNote] = useState<Note | null>(null);
  const [hist, setHist] = useState(false);
  const id = useId();
  const chips = useRef<HTMLDivElement>(null);
  // Escape closes a menu here, and stops there: the window's Escape would also leave the grid
  const reasons = useCardMenu(undefined, false);
  const more = useCardMenu(undefined, false);
  const close = useCardMenu(undefined, false);
  const keysOf = (m: typeof more) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); m.close(); } else menuKeys(e);
  };
  // a menu opens with its first item focused, as the app's other menus
  const opened = !!reasons.at || !!more.at || !!close.at;
  useEffect(() => {
    if (!opened) return;
    const el = (reasons.at ? reasons : more.at ? more : close).menu.current;
    el?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [opened]);
  // the "Undone" or result text lasts until the filter changes
  useEffect(() => { setNote((n) => (n && n.kind === "error" ? n : null)); }, [chip]);
  if (!plan) return null;
  const session = plan.session;
  const decisions = plan.decisions;
  const counts = chipCounts(decisions);
  const stage = barStage(plan, blurChecked);
  const applied = stage === "applied";
  const grouped = session.settings.groupLookAlikes !== false;
  const how = groupingNote(session);
  // the sets alone (the Sets to review row, the list of sets), and with the Blurry photos stop as one more step (the progress text)
  const setProgress = reviewProgress(plan.sets);
  const progress = reviewProgress(plan.sets, blurStopState(decisions, blurChecked));
  const sets = stage !== "plain" && plan.sets.length > 0;
  const arranged = viewFor(view, plan);
  const byRun = applying && applying.session === session.id ? applyText(applying, Date.now()) : null;
  const busyNow = busy || !!applying;

  async function finish(r: CullApplyResult, kind: "applied" | "undone", text: string) {
    onChanges(r.changes);
    const skipped = r.skipped.map((s) => `${s.path.split(/[\\/]/).pop()}: ${errorText(s.error)}`);
    setNote({ kind, text: skipped.length ? `${text} ${t("cull.panel.skippedCount", { n: formatNumber(skipped.length) })}` : text, skipped });
    const next = await commands.cullSession(session.id);
    if (next) updatePlan(next);
  }
  async function apply(rating: number, label: number) {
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
  const start = () => { const next = firstToReview(plan, blurChecked); if (next !== null) openSetCompare(next); };

  // ---- what the bar says ----
  const photos = t("cull.panel.photos", { n: session.totalCount, count: formatNumber(session.totalCount) });
  const setsText = t("cull.panel.sets", { n: session.groupCount, count: formatNumber(session.groupCount) });
  const summary = !grouped || !how ? photos
    : how.fellBack ? t("cull.panel.lineFallback", { photos, sets: setsText, used: t(`cull.tier.${how.used}`), asked: t(`cull.tier.${how.requested}`) })
    : t("cull.panel.line", { photos, sets: setsText, mode: t(`cull.tier.${how.used}`) });
  const nextNo = firstToReview(plan, blurChecked);
  const nextNumber = nextNo === null || nextNo === BLUR ? null : setsInOrder(decisions, plan.sets).findIndex((s) => s.id === nextNo) + 1;
  const found = t("cull.panel.sets", { n: setProgress.total, count: formatNumber(setProgress.total) });
  const rejects = formatNumber(session.rejectCount);
  // one short line: the counts; the result of an Apply, a note or the Apply's progress follows it (sub)
  // after an Apply the title carries the count; the full result is its tooltip and the screen reader's status, so the
  // chips start where they always do
  let title: string, sub = "", titleTip = "";
  if (stage === "applied") {
    title = t("cull.bar.appliedLine", { rejected: formatNumber(session.rejectCount) });
    sub = titleTip = session.editCount ? t("cull.panel.appliedEdits", { rejected: formatNumber(session.rejectCount), n: session.editCount })
      : t("cull.panel.applied", { rejected: formatNumber(session.rejectCount), highlighted: formatNumber(session.highlightCount) });
  } else if (stage === "start") {
    title = counts.blurry > 0 ? t("cull.bar.summary", { sets: found, blurry: formatNumber(counts.blurry), rejects })
      : t("cull.bar.summaryNoBlurry", { sets: found, rejects });
  } else if (stage === "progress") {
    title = t("cull.strip.checked", { done: formatNumber(progress.done), n: progress.total });
  } else if (stage === "reviewed") {
    title = t("cull.bar.rejectKeep", { reject: rejects, keep: formatNumber(decisions.filter((d) => d.status !== "reject").length) });
  } else {
    title = summary;
  }
  if (!byRun && note && note.kind !== "error" && !applied) sub = note.text;
  const warns = [
    how?.fellBack && stage !== "plain" ? t("cull.panel.lineFallback", { photos, sets: setsText, used: t(`cull.tier.${how.used}`), asked: t(`cull.tier.${how.requested}`) }) : "",
    how && how.untimed > 0 ? t("cull.panel.groupedUntimed", { n: formatNumber(how.untimed) }) : "",
    session.failed.length > 0 ? t("cull.panel.failedPhotos", { n: formatNumber(session.failed.length) }) : "",
  ].filter(Boolean);
  const error = !byRun && note?.kind === "error" ? note.text : "";

  // ---- the Show chips ----
  const pick = (c: CullChip) => { if (c !== chip) setCull({ chip: c }); };
  const rows = showRowsFor(session.settings);
  const top = rows.filter((c) => !REASONS.includes(c));
  const reasonRows = rows.filter((c) => REASONS.includes(c));
  const topOn: CullChip = REASONS.includes(chip) ? "rejected" : chip;
  const keys = (e: React.KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const to = nextChip(top, counts, topOn, e.key);
    pick(to);
    chips.current?.querySelector<HTMLElement>(`[data-chip="${to}"]`)?.focus();
  };
  const rejectName = REASONS.includes(chip) ? `${t("cull.chip.rejected")} · ${t(`cull.chip.${chip}`)}` : t("cull.chip.rejected");

  // ---- More ----
  const canHistory = sets;
  const undoText = canUndoEdit(history) ? t("cull.edit.undoWhat", { what: labelText(undoEntry(history)!.label) }) : t("cull.edit.undo");
  const menuAt = (m: typeof more) => ({ position: "fixed" as const, left: m.at?.x ?? 0, top: m.at?.y ?? 0 });
  const viewItem = (v: CullView) => <Item key={v} bar={`view-${v}`} checked={arranged === v} disabled={!sets || busyNow} onPick={() => { more.close(); if (v !== view) setView(v); }}>{t(`cull.view.${v}`)}</Item>;

  // with no reject and no highlight there is nothing for Apply to flag
  const nothingToApply = session.rejectCount === 0 && session.highlightCount === 0;
  const primary: { id: string; label: string; tip?: string; run: () => void; off: boolean } = stage === "applied" ? { id: "done", label: t("cull.bar.done"), run: () => onClose(true), off: false }
    : stage === "start" ? { id: "start", label: t("cull.bar.start"), run: start, off: false }
    : stage === "progress" ? { id: "resume", label: t("cull.bar.resume"), tip: nextNo === BLUR ? t("cull.bar.resumeBlurry") : t("cull.bar.resumeAt", { n: formatNumber(nextNumber ?? 1) }), run: start, off: false }
    : { id: "apply", label: t("cull.bar.apply"), run: () => setConfirm(true), off: nothingToApply };
  const primaryTip = stage === "start" ? t("cull.bar.hint") : primary.tip;
  const secondary: { id: string; label: string; tip?: string; run: () => void; off: boolean } | null = stage === "applied" ? { id: "undo", label: t("cull.edit.undo"), tip: t("cull.bar.undoApplyHint"), run: () => void undo(), off: false }
    : stage === "start" ? { id: "apply", label: t("cull.bar.apply"), run: () => setConfirm(true), off: nothingToApply }
    : stage === "progress" ? { id: "apply", label: t("cull.bar.apply"), run: () => setConfirm(true), off: nothingToApply } : null;

  // Keyword keepers is always in More, and on the bar once every set is reviewed
  const keywordsReady = stage === "reviewed" || stage === "applied" || stage === "plain";
  const noKeepers = decisions.every((d) => d.status === "reject");

  return <section className="cull-bar" aria-label={t("cull.review.title")} aria-busy={busyNow}>
    <div className="cull-bar-main">
      <CopyIcon />
      <span className="cull-bar-title" title={titleTip || title}>{title.split(" · ").map((part, i) => <span key={i}>{i > 0 && <span className="sep"> · </span>}{part}</span>)}</span>
      {warns.length > 0 && <button type="button" className="tool cull-bar-warn" aria-label={warns.join(" ")} title={warns.join("\n")}><TriangleAlert size={16} aria-hidden="true" /></button>}
      {sub && <span className={`cull-bar-sub${applied ? " sr-only" : ""}`} role="status" aria-live="polite">
        {byRun ? <><span aria-hidden="true">{byRun.line}</span><span className="sr-only">{byRun.name}</span></> : sub}</span>}
      <div className="cull-chips" ref={chips} role="radiogroup" aria-label={t("cull.panel.show")} onKeyDown={keys}>
        {top.map((c) => {
          const n = counts[c], isOn = topOn === c, empty = c !== "all" && n === 0;
          const name = c === "rejected" ? rejectName : t(`cull.chip.${c}`);
          return <span key={c} className="cull-chip-wrap">
            <button type="button" role="radio" data-chip={c} aria-checked={isOn} aria-disabled={empty && !isOn ? true : undefined}
              tabIndex={isOn ? 0 : -1} className={`cull-chip${isOn ? " on" : ""}${empty ? " empty" : ""}${c === "rejected" && reasonRows.length ? " has-menu" : ""}`}
              onClick={() => { if (!empty || isOn) pick(c); }}>
              {c !== "all" && <span className={`cull-mark ${c}`} aria-hidden="true">{c === "highlights" ? "★" : ""}</span>}
              <span className="cull-name">{name}</span>
              <span className="cull-count">{formatNumber(c === "rejected" && REASONS.includes(chip) ? counts[chip] : n)}</span>
            </button>
            {c === "rejected" && reasonRows.length > 0 && <span className="cull-chip-menu" ref={reasons.box}>
              <button type="button" className={`cull-chip-more${isOn ? " on" : ""}${reasons.at ? " open" : ""}`} aria-haspopup="menu" aria-expanded={!!reasons.at}
                aria-label={t("cull.bar.rejectReasons")} title={t("cull.bar.rejectReasons")}
                onClick={(e) => { reasons.toggle(e, true); more.close(); close.close(); }}><span className="caret" aria-hidden="true" /></button>
            </span>}
          </span>;
        })}
      </div>
      <div className="cull-bar-actions">
        {sets && !applied && <CullSetStrip label={false} onOpen={(s) => { if (!busyNow) openSetCompare(s); }} />}
        <button type="button" className="btn primary" data-bar-action={primary.id} title={primaryTip} aria-label={primary.tip} disabled={busyNow || primary.off} onClick={primary.run}>{primary.label}</button>
        {secondary && <button type="button" className="btn" data-bar-action={secondary.id} title={secondary.tip} disabled={busyNow || secondary.off} onClick={secondary.run}>{secondary.label}</button>}
        {keywordsReady && <button type="button" className="btn cull-bar-keywords" data-bar-action="keywords" title={t("cull.keywords.button")} aria-label={t("cull.keywords.button")}
                  disabled={busyNow || noKeepers} onClick={() => setKeepers(true)}><Tags size={16} aria-hidden="true" /><span>{t("cull.keywords.button")}</span></button>}
        <span ref={more.box}>
          <button type="button" className={`tool${more.at ? " on" : ""}`} aria-haspopup="menu" aria-expanded={!!more.at} data-bar="more" aria-label={t("cull.bar.more")} title={t("cull.bar.more")}
            onClick={(e) => { more.toggle(e); close.close(); reasons.close(); }}><Ellipsis size={16} aria-hidden="true" /></button>
        </span>
        <span ref={close.box}>
          <button type="button" className={`tool${close.at ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={!!close.at} aria-label={t("cull.panel.close")} title={t("cull.panel.close")}
            onClick={(e) => { close.toggle(e); more.close(); reasons.close(); }}><X size={16} aria-hidden="true" /></button>
        </span>
      </div>
    </div>
    {byRun && <div className="cull-bar-prog" role="progressbar" aria-label={t("cull.review.title")} aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(100 * byRun.fraction)} aria-valuetext={byRun.line}><div style={{ width: `${100 * byRun.fraction}%` }} /></div>}
    {error && <p className="cull-bar-note warn">{error}</p>}
    {note?.skipped && note.skipped.length > 0 && <details className="cull-skipped"><summary>{t("cull.panel.skipped", { n: formatNumber(note.skipped.length) })}</summary>
      <ul className="cull-reasons">{note.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul></details>}
    {reasons.at && createPortal(<div ref={reasons.menu} className="context-menu cull-bar-menu" role="menu" aria-label={t("cull.bar.rejectReasons")}
      style={menuAt(reasons)} onKeyDown={keysOf(reasons)}>
      {(["rejected", ...reasonRows] as CullChip[]).map((c) => <button key={c} type="button" role="menuitemradio" aria-checked={chip === c} disabled={c !== "rejected" && counts[c] === 0 && chip !== c}
        onClick={() => { reasons.close(); pick(c); }}>
        <span className="check" aria-hidden="true">{chip === c ? <Check size={12} /> : null}</span>
        <span className="name">{t(`cull.chip.${c}`)}</span><span className="cull-count">{formatNumber(counts[c])}</span></button>)}
    </div>, document.body)}
    {more.at && createPortal(<div ref={more.menu} className="context-menu cull-bar-menu" role="menu" aria-label={t("cull.bar.more")} style={menuAt(more)} onKeyDown={keysOf(more)}>
      {canHistory && <>
        <Item bar="undo-edit" disabled={busyNow || !canUndoEdit(history)} onPick={() => { more.close(); void undoEdit(); }}><Undo2 size={14} aria-hidden="true" /> {undoText}</Item>
        <Item bar="redo-edit" disabled={busyNow || !canRedoEdit(history)} onPick={() => { more.close(); void redoEdit(); }}><Redo2 size={14} aria-hidden="true" /> {t("cull.edit.redo")}</Item>
        <button type="button" role="menuitem" aria-expanded={hist} aria-controls={`${id}-hist`} onClick={() => setHist(!hist)}>
          <span className="check" aria-hidden="true" /><span className="name"><Clock size={14} aria-hidden="true" /> {t("cull.edit.history")}</span></button>
        {hist && <div className="cull-hist" id={`${id}-hist`}>
          <ol className="cull-hist-list" aria-label={t("cull.edit.history")}>
            <li><button type="button" aria-current={history.cursor === 0 ? "step" : undefined} className={history.cursor === 0 ? "now" : ""}
                        disabled={busyNow} onClick={() => void jumpEdit(0)}><span>{t("cull.edit.historyStart")}</span>{history.cursor === 0 && <i>{t("cull.edit.historyNow")}</i>}</button></li>
            {history.entries.map((e, k) => <li key={e.seq} className={k >= history.cursor ? "future" : ""}>
              <button type="button" aria-current={history.cursor === k + 1 ? "step" : undefined} className={history.cursor === k + 1 ? "now" : ""}
                      disabled={busyNow} onClick={() => void jumpEdit(k + 1)}>
                <span>{labelText(e.label)}</span>{history.cursor === k + 1 && <i>{t("cull.edit.historyNow")}</i>}</button></li>)}
          </ol>
          {history.entries.length >= 500 && <p className="cull-bar-note">{t("cull.edit.capNote")}</p>}
        </div>}
        <Item disabled={busyNow} onPick={() => { more.close(); openDialog({ kind: "limits", set: null }); }}>{t("cull.bar.rules")}</Item>
        <div className="menu-sep" />
        <div className="menu-head">{t("cull.view.label")}</div>
        {viewItem("folder")}{viewItem("set")}
        <div className="menu-sep" />
      </>}
      <Item bar="keywords" disabled={busyNow || noKeepers} onPick={() => { more.close(); setKeepers(true); }}>{t("cull.keywords.button")}</Item>
      {keywordUndo && <Item bar="undo-keywords" disabled={busyNow} onPick={() => { more.close(); void undoKeywords(); }}><Undo2 size={14} aria-hidden="true" /> {t("cull.keywords.undo")}</Item>}
      <Item disabled={busyNow} onPick={() => { more.close(); onRunAgain(); }}>{t("cull.bar.runAgain")}</Item>
    </div>, document.body)}
    {close.at && createPortal(<div ref={close.menu} className="context-menu cull-bar-menu cull-bar-close" role="dialog" aria-label={t("cull.panel.close")}
      style={menuAt(close)} onKeyDown={keysOf(close)}>
      <button type="button" onClick={() => { close.close(); onClose(false); }}>
        <span>{t("cull.bar.keepLater")}</span><small>{t("cull.bar.keepLaterHint")}</small></button>
      <button type="button" className="danger" onClick={() => { close.close(); onClose(true); }}>
        <span>{t("cull.bar.discard")}</span><small>{t(applied ? "cull.bar.discardAppliedHint" : "cull.bar.discardHint")}</small></button>
    </div>, document.body)}
    {keepers && createPortal(<CullKeywordsDialog access={keywording} onClose={() => setKeepers(false)} />, document.body)}
    {confirm && createPortal(<ApplyDialog onConfirm={(rating, label) => { setConfirm(false); void apply(rating, label); }} onClose={() => setConfirm(false)} />, document.body)}
  </section>;
}

// two photos with a check: the review's mark, drawn as the other lucide-style icons of the bar
function CopyIcon() {
  return <svg className="cull-bar-icon" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <rect x="2.5" y="4" width="6" height="12" rx="1.5" /><rect x="11.5" y="4" width="6" height="12" rx="1.5" /><path d="M13 10l1.5 1.5L17 8.5" /></svg>;
}
