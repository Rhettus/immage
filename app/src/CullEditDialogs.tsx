// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review's dialogs: merge sets (which frame is the best, the sharper one preselected), how many frames a
// set keeps, what Apply is about to flag and do with the user's changes, and the keyboard sheet. Each is a modal over a
// backdrop with its primary button focused on open, Escape to cancel, and the focus handed back to the control
// that opened it (the cursor's tile is not focusable, so a key that opened it leaves focus on the page). They
// take their numbers and texts from the plan, so none changes size while it is open: lists scroll in boxes of
// their own.
import { useEffect, useId, useRef, useState } from "react";
import { FrameImage } from "./FrameImage";
import { labelText, membersOf, mergeCandidate, mergeSets, mergeWinner, reviewBridge, setLimits, setLimitsAll } from "./cullEdits";
import { KEY_SHEET } from "./cullKeys";
import { loadCullDefaults, storeMergeConfirm } from "./cullDefaults";
import { applyBreakdown, editSummary, limitsPreview, type EditSummary } from "./cullModel";
import { openCheat, openDialog, useCull } from "./cullStore";
import { formatNumber, t } from "./i18n";
import { keys } from "./keys";
import { useDialogFocus } from "./useDialogFocus";
import { LABEL_COLORS } from "./library";

const LABEL_KEYS = ["library.culling.red", "library.culling.yellow", "library.culling.green", "library.culling.blue", "library.culling.purple"];

// the shell: a backdrop that cancels on a click outside and on Escape, focus on the primary button, and back
export function Modal({ title, onClose, children, wide = false, className = "" }: {
  title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; className?: string;
}) {
  const id = useId();
  // Tab stays in the dialog, and Escape works with the focus on nothing
  const box = useDialogFocus<HTMLDivElement>(onClose);
  const opener = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    // the primary button, as the other dialogs' rule (a field is one Tab away)
    (box.current?.querySelector<HTMLElement>("button.primary:not(:disabled)") ?? box.current?.querySelector<HTMLElement>("input, button"))?.focus();
    const back = opener.current;
    return () => { if (back && back.isConnected && back !== document.body) back.focus(); };
  }, []);
  return <div className="modal-backdrop cull-dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
    }}>
    <div ref={box} className={`modal cull-dialog cg-dialog${wide ? " wide" : ""}${className ? ` ${className}` : ""}`} role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className="modal-head"><h2 id={id}>{title}</h2></div>
      {children}
    </div>
  </div>;
}

function MergeDialog({ a, b: asked, more, drop }: { a: number; b: number | null; more: number[]; drop: boolean }) {
  const { plan, numbers } = useCull();
  const [b, setOther] = useState<number | null>(asked);
  const [skip, setSkip] = useState(false);
  const ids = [...numbers.keys()].filter((s) => s !== a).sort((x, y) => numbers.get(x)! - numbers.get(y)!);
  const merged = [a, ...(b !== null ? [b] : []), ...more];
  const sharper = mergeWinner(merged);
  const [chosen, setChosen] = useState<number | null>(null);
  useEffect(() => setChosen(null), [b]);
  const winner = chosen ?? sharper?.id ?? null;
  if (!plan || !mergeCandidate(a)) return null;
  const n = (s: number) => formatNumber(numbers.get(s) ?? s);
  const total = merged.reduce((sum, s) => sum + membersOf(s).length, 0);
  const many = merged.length > 2;
  const title = many ? t("cull.merge.titleMany", { n: formatNumber(merged.length) }) : t("cull.merge.title", { a: n(a), b: b !== null ? n(b) : "?" });
  const bridge = reviewBridge();
  const onClose = () => openDialog(null);
  const go = async () => { if (b === null) return; if (skip) storeMergeConfirm(false); openDialog(null); await mergeSets(merged, winner); };
  return <Modal title={title} onClose={onClose} wide>
    <div className="modal-body">
      {asked === null && <label className="cg-field">{t("cull.menu.mergePick")}
        <select value={b ?? ""} onChange={(e) => setOther(e.target.value === "" ? null : Number(e.target.value))}>
          <option value="" disabled>{t("cull.menu.mergePick")}</option>
          {ids.map((s) => <option key={s} value={s}>{t("cull.group.set", { n: n(s) })}</option>)}
        </select></label>}
      {b !== null && <>
        <p>{t("cull.merge.body", { n: formatNumber(total) })}</p>
        <div className={`cg-pick${many ? " many" : ""}`} role="radiogroup" aria-label={title}>
          {merged.map((set) => ({ set, d: mergeCandidate(set) })).map(({ set, d }) => d && <label key={set} className={`cg-pick-card${winner === d.id ? " on" : ""}`}>
            <input type="radio" name="merge-best" checked={winner === d.id} onChange={() => setChosen(d.id)} />
            <FrameImage photo={bridge?.entry?.(d)} edge={260} className="cg-pick-img" label={d.path.split(/[\\/]/).pop() ?? ""} />
            <span className="cg-pick-text">{t("cull.merge.bestOf", { set: n(set), crispness: formatNumber(Math.round(d.reading.crispness ?? 0)) })}
              {d.id === sharper?.id ? ` ${t(many ? "cull.merge.sharpest" : "cull.merge.sharper")}` : ""}</span>
          </label>)}
        </div>
      </>}
      {drop && <label className="row check">
        <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
        {t("app.resetPhotos.skipConfirmation")}
      </label>}
    </div>
    <div className="modal-foot">
      <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button className="btn primary" disabled={b === null} onClick={() => void go()}>{t("cull.merge.confirm")}</button>
    </div>
  </Modal>;
}

// how many frames a set keeps. For one set it shows what the limits would leave; with `set` null it sets the rules for every set at
// once (one history entry), and a set can still be changed on its own afterwards
function LimitsDialog({ set }: { set: number | null }) {
  const { plan, sets, numbers } = useCull();
  const rec = set === null ? undefined : sets.get(set);
  const [min, setMin] = useState(rec?.min != null ? String(rec.min) : "");
  const [max, setMax] = useState(rec?.max != null ? String(rec.max) : "");
  if (!plan) return null;
  const num = (s: string) => (s.trim() === "" ? null : Math.floor(Number(s)));
  const lo = num(min), hi = num(max);
  const bad = (lo !== null && (!Number.isFinite(lo) || lo < 1)) || (hi !== null && (!Number.isFinite(hi) || hi < 1)) || (lo !== null && hi !== null && lo > hi);
  const prev = bad || set === null ? null : limitsPreview(plan.decisions, set, lo, hi);
  const onClose = () => openDialog(null);
  const go = async () => { if (bad) return; openDialog(null); await (set === null ? setLimitsAll(lo, hi) : setLimits(set, lo, hi)); };
  return <Modal title={set === null ? t("cull.limits.titleAll") : t("cull.limits.title", { n: formatNumber(numbers.get(set) ?? set) })} onClose={onClose}>
    <form className="modal-body" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <p>{t("cull.limits.body")}</p>
      <div className="cg-limit-row">
        <label>{t("cull.limits.atLeast")}<input type="number" min={1} inputMode="numeric" value={min} placeholder={t("cull.limits.any")} onChange={(e) => setMin(e.target.value)} /></label>
        <label>{t("cull.limits.atMost")}<input type="number" min={1} inputMode="numeric" value={max} placeholder={t("cull.limits.any")} onChange={(e) => setMax(e.target.value)} /></label>
      </div>
      <p className="cull-note cg-preview">{set === null ? t("cull.limits.allHint") : prev ? t("cull.limits.preview", { kept: formatNumber(prev.kept), total: formatNumber(prev.total) }) : ""}</p>
    </form>
    <div className="modal-foot">
      <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button className="btn primary" disabled={bad} onClick={() => void go()}>{t("cull.limits.apply")}</button>
    </div>
  </Modal>;
}

// what Apply is about to do: the flags it sets (rejects by reason, highlights with the rating and color they get, the photos left
// alone), the user's changes (the history up to the cursor, newest last) and the sets still unchecked. Neither warning blocks;
// Apply writes the effective decisions. The highlight rating and color are chosen here and remembered for the next Apply.
export function ApplyDialog({ onConfirm, onClose }: { onConfirm: (rating: number, label: number, tagSets: boolean, colorSets: boolean) => void; onClose: () => void }) {
  const { plan, history } = useCull();
  const [rating, setRating] = useState(() => loadCullDefaults().highlightRating);
  const [label, setLabel] = useState(() => loadCullDefaults().highlightLabel);
  const [tagSets, setTagSets] = useState(() => loadCullDefaults().tagSets);
  const [colorSets, setColorSets] = useState(() => loadCullDefaults().colorSets);
  const id = useId();
  if (!plan) return null;
  const sum: EditSummary = editSummary(plan);
  const n = applyBreakdown(plan.decisions);
  const hasSets = plan.sets.length > 0;
  const done = history.entries.slice(0, history.cursor);
  const parts = [sum.photos ? t("cull.apply.photosDiffer", { n: sum.photos }) : "", sum.merges ? t("cull.apply.mergedSets", { n: sum.merges }) : "",
    sum.splits ? t("cull.apply.splitSets", { n: sum.splits }) : ""].filter(Boolean);
  const row = (key: string, count: number, sub = false) => <div className={`cull-sum-row${sub ? " sub" : ""}`}><span>{t(key)}</span><span>{formatNumber(count)}</span></div>;
  // a keep in a set is changed too when its set is tagged or colored
  const kept = hasSets && (tagSets || colorSets) ? plan.decisions.filter((d) => d.status === "keep" && !d.highlight && d.group === null).length : n.kept;
  const nothingSelected = n.reject === 0 && n.highlights === 0 && (!hasSets || (!tagSets && !colorSets));
  return <Modal title={t("cull.apply.dialogTitle")} onClose={onClose} wide>
    <div className="modal-body">
      <p>{t("cull.apply.intro", { name: plan.session.scopeLabel })}</p>
      <div className="cull-sum" role="group" aria-label={t("cull.apply.dialogTitle")}>
        {row("cull.apply.rejectFlag", n.reject)}
        {n.duplicates > 0 && row("cull.apply.duplicates", n.duplicates, true)}
        {n.blurry > 0 && row("cull.apply.blurry", n.blurry, true)}
        {n.closedEyes > 0 && row("cull.apply.closedEyes", n.closedEyes, true)}
        {row("cull.apply.highlights", n.highlights)}
        <div className="cull-pair sub">
          <label htmlFor={`${id}-rating`}>{t("cull.panel.rating")}</label>
          <select id={`${id}-rating`} value={rating} onChange={(e) => setRating(Number(e.target.value))}>
            <option value={0}>{t("cull.apply.noRating")}</option>
            {[1, 2, 3, 4, 5].map((k) => <option key={k} value={k}>{t("library.culling.stars", { count: k })}</option>)}
          </select>
        </div>
        <div className="cull-pair sub">
          <label htmlFor={`${id}-label`}>{t("cull.panel.label")}</label>
          <select id={`${id}-label`} value={label} onChange={(e) => setLabel(Number(e.target.value))}>
            <option value={0}>{t("cull.apply.noLabel")}</option>
            {LABEL_COLORS.map((c, k) => <option key={c} value={1 << k}>{t(LABEL_KEYS[k])}</option>)}
          </select>
        </div>
        {hasSets && <>
          {row("cull.apply.lookAlikeSets", plan.sets.length)}
          <label className="row check cull-check sub">
            <input type="checkbox" checked={tagSets} onChange={(e) => setTagSets(e.target.checked)} />
            <span>{t("cull.apply.tagSets")}</span>
          </label>
          <label className="row check cull-check sub">
            <input type="checkbox" checked={colorSets} onChange={(e) => setColorSets(e.target.checked)} />
            <span>{t("cull.apply.colorSets")}</span>
          </label>
        </>}
        {row("cull.apply.kept", kept)}
      </div>
      {sum.unreviewed > 0 && <p className="cull-note warn">{t("cull.apply.unchecked", { n: sum.unreviewed, total: formatNumber(plan.sets.length) })}</p>}
      {done.length > 0 && <>
        <h3 className="cg-sub">{t("cull.apply.includes", { n: done.length })}</h3>
        {parts.length > 0 && <p className="cull-note">{parts.join(" · ")}</p>}
        <ol className="cg-edits" tabIndex={0} aria-label={t("cull.edit.title")}>
          {done.map((e) => <li key={e.seq}>{labelText(e.label)}</li>)}</ol>
      </>}
      {history.entries.length >= 500 && <p className="cull-note">{t("cull.edit.capNote")}</p>}
      {sum.noBest > 0 && <p className="cull-note warn">{t("cull.apply.noBest", { n: sum.noBest })}</p>}
    </div>
    <div className="modal-foot">
      <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button className="btn primary" disabled={nothingSelected} onClick={() => onConfirm(rating, label, hasSets && tagSets, hasSets && colorSets)}>{t("cull.panel.apply")}</button>
    </div>
  </Modal>;
}

function CheatSheet() {
  const onClose = () => openCheat(false);
  return <Modal title={t("cull.keys.title")} onClose={onClose} wide>
    <div className="modal-body cg-keys">
      {KEY_SHEET.map(([group, rows]) => <section key={group}><h3 className="cg-sub">{t(group)}</h3>
        <dl>{rows.map(([k, text]) => <div key={k} className="cg-key-row"><dt><kbd>{keys(k)}</kbd></dt><dd>{t(text)}</dd></div>)}</dl></section>)}
    </div>
    <div className="modal-foot"><button className="btn primary" onClick={onClose}>{t("cull.compare.close")}</button></div>
  </Modal>;
}

// merge, limits and the sheet: mounted once with the grid; Apply's dialog is the review bar's
export function CullDialogs() {
  const { dialog, cheat, plan } = useCull();
  if (!plan) return null;
  return <>
    {dialog?.kind === "merge" && <MergeDialog key={[dialog.a, dialog.b, ...(dialog.more ?? [])].join(":")} a={dialog.a} b={dialog.b} more={dialog.more ?? []} drop={!!dialog.drop} />}
    {dialog?.kind === "limits" && <LimitsDialog key={dialog.set ?? "all"} set={dialog.set} />}
    {cheat && <CheatSheet />}
  </>;
}

