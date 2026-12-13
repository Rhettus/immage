// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { formatNumber, t } from "./i18n";

export type EditingPresetEntry = {
  id: string;
  name: string;
  details: string;
  source: "editing" | "module";
  builtin?: boolean;
  lensName?: string;
  metadata?: { label: string; value: string }[];
};

export function EditingPresets({
  entries,
  targetCount,
  targetLabel,
  targetIdentity,
  presetPick,
  onPick,
  amount,
  onAmount,
  canCreate,
  open,
  onToggle,
  onCreate,
  onApply,
  onManage,
}: {
  entries: EditingPresetEntry[];
  targetCount: number;
  targetLabel?: string;
  targetIdentity: string;
  presetPick?: string;
  onPick: () => void;
  amount?: { name: string; value: number };
  onAmount: (value: number) => void;
  canCreate: boolean;
  open: boolean;
  onToggle: (alt: boolean) => void;
  onCreate: () => void;
  onApply: (entry: EditingPresetEntry, applyLens: boolean, replaceLens: boolean, applyMetadata: boolean) => void;
  onManage?: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(entries[0]?.id ?? null);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState<EditingPresetEntry | null>(null);
  const [reviewTargets, setReviewTargets] = useState("");
  const [applyLens, setApplyLens] = useState(false);
  const [replaceLens, setReplaceLens] = useState(false);
  const [applyMetadata, setApplyMetadata] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  const selected = entries.find((entry) => entry.id === (presetPick ?? selectedId)) ?? entries[0] ?? null;
  const collator = useMemo(() => new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }), []);
  const hasSearch = query.trim().length > 0;
  const groups = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const matching = search
      ? entries.filter((entry) => `${entry.name} ${entry.details} ${entry.metadata?.map(({ label, value }) => `${label} ${value}`).join(" ") ?? ""}`.toLocaleLowerCase().includes(search))
      : entries;
    const user = matching.filter((entry) => !entry.builtin);
    const immage = matching.filter((entry) => entry.builtin && entry.source === "editing");
    const darktable = matching.filter((entry) => entry.source === "module" && entry.builtin);
    const byName = (left: EditingPresetEntry, right: EditingPresetEntry) => collator.compare(left.name, right.name);
    return { user: user.sort(byName), immage: immage.sort(byName), darktable: darktable.sort(byName) };
  }, [entries, query, collator]);
  const [darktableOpen, setDarktableOpen] = useState(false);
  const builtinsExpanded = hasSearch || darktableOpen;

  useEffect(() => {
    if (selected && selected.id !== selectedId) setSelectedId(selected.id);
  }, [selected, selectedId]);

  useEffect(() => {
    const element = dialog.current;
    if (!element || !review) return;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, [review]);

  const beginReview = () => {
    if (!selected || targetCount < 1) return;
    setApplyLens(false);
    setReplaceLens(false);
    setApplyMetadata(false);
    setReviewTargets(targetIdentity);
    setReview(selected);
  };

  const canApplyReview = (entry: EditingPresetEntry, lens: boolean, metadata: boolean) => {
    if (entry.details) return true;
    return (entry.lensName && lens) || (entry.metadata?.length && metadata) ? true : false;
  };

  const confirmApply = () => {
    if (!review || reviewTargets !== targetIdentity || !canApplyReview(review, applyLens, applyMetadata)) return;
    onApply(review, applyLens, replaceLens, applyMetadata);
    setReview(null);
  };

  const row = (entry: EditingPresetEntry) => (
    <button key={entry.id} type="button" aria-pressed={selected?.id === entry.id}
      className={`preset-row editing-preset-row${selected?.id === entry.id ? " applied" : ""}`}
      title={entry.details || entry.name} onClick={() => { onPick(); setSelectedId(entry.id); }}>
      <span className="name">{entry.name}</span>
      <span className="editing-preset-source">{t(`editingPresets.source.${entry.source}`)}</span>
    </button>
  );

  return (
    <section className="panel editing-presets" data-panel="editing-presets">
      <button className="panel-title panel-title-toggle" type="button" aria-expanded={open} onClick={(event) => onToggle(event.altKey)}>
        <span>{t("editingPresets.title")}</span>
        <span className={`tri${open ? " open" : ""}`} aria-hidden="true">›</span>
      </button>
      {open && <>
        <div className="editing-presets-tools">
          <button type="button" className="tool" disabled={!canCreate} title={t("editingPresets.create")}
            aria-label={t("editingPresets.create")} onClick={onCreate}><Plus size={16} /></button>
          {onManage && <button type="button" className="btn small" onClick={onManage}>{t("editingPresets.manage")}</button>}
        </div>
        {(entries.length > 8 || entries.some((entry) => entry.builtin && entry.source === "module")) && <input className="field editing-presets-search" type="search" value={query}
          placeholder={t("editingPresets.search")} aria-label={t("editingPresets.search")}
          onChange={(event) => setQuery(event.target.value)} />}
        <div className="editing-presets-list">
          {groups.user.length > 0 && <>
            <div className="preset-group-title">{t("editingPresets.group.user")}</div>
            {groups.user.map(row)}
          </>}
          {groups.immage.length > 0 && <>
            <div className="preset-group-title">{t("editingPresets.group.immage")}</div>
            {groups.immage.map(row)}
          </>}
          {(groups.darktable.length > 0 || !hasSearch) && <section className="editing-presets-builtins">
            <button type="button" className="preset-group-title" aria-expanded={builtinsExpanded} disabled={hasSearch}
              onClick={() => setDarktableOpen((value) => !value)}>
              <span className={`tri${builtinsExpanded ? " open" : ""}`} aria-hidden="true">›</span>
              <span>{t("editingPresets.group.darktable")}</span>
              <span className="count">{formatNumber(groups.darktable.length)}</span>
            </button>
            {builtinsExpanded && groups.darktable.map(row)}
          </section>}
          {groups.user.length === 0 && groups.immage.length === 0 && groups.darktable.length === 0 && <p className="note-plain">{t("editingPresets.empty")}</p>}
        </div>
        {selected && <div className="editing-presets-selection">
          {selected.details && <p className="note-plain">{selected.details}</p>}
          {selected.metadata?.map(({ label, value }) => <p className="note-plain" key={label}><strong>{label}</strong> {value}</p>)}
          {selected.lensName && <p className="note-plain">{t("editingPresets.lensIncluded", { lens: selected.lensName })}</p>}
          <p className="editing-presets-target">{targetLabel ?? t("editingPresets.targetCount", {
            n: targetCount, count: formatNumber(targetCount),
          })}</p>
          <button type="button" className="btn primary" disabled={targetCount < 1}
            onClick={beginReview}>{t("editingPresets.review")}</button>
          {amount?.name === selected.name && <label className="preset-amount">
            <span className="label">{t("dialogs.presets.amount")}</span>
            <span className="value">{formatNumber(amount.value)}%</span>
            <input type="range" min={0} max={200} value={amount.value}
              onChange={(event) => onAmount(Number(event.target.value))} onDoubleClick={() => onAmount(100)} />
          </label>}
        </div>}
      </>}
      {review && <dialog ref={dialog} className="modal editing-presets-dialog" aria-labelledby="editing-presets-review-title"
        onKeyDown={(event) => event.stopPropagation()}
        onCancel={(event) => { event.preventDefault(); setReview(null); }}>
        <div className="modal-head"><h2 id="editing-presets-review-title">{t("editingPresets.reviewTitle", { name: review.name })}</h2></div>
        <div className="modal-body">
          <p>{targetLabel ?? t("editingPresets.targetCount", { n: targetCount, count: formatNumber(targetCount) })}</p>
          {review.details && <p className="note-plain">{review.details}</p>}
          {review.metadata && review.metadata.length > 0 && <>
            <ul className="editing-presets-metadata">
              {review.metadata.map(({ label, value }) => <li key={label}><strong>{label}</strong> {value}</li>)}
            </ul>
            <label className="row check">
              <input type="checkbox" checked={applyMetadata} onChange={(event) => setApplyMetadata(event.target.checked)} />
              {t("editingPresets.applyMetadata")}
            </label>
          </>}
          {review.lensName && <>
            <label className="row check">
              <input type="checkbox" checked={applyLens} onChange={(event) => {
                setApplyLens(event.target.checked);
                if (!event.target.checked) setReplaceLens(false);
              }} />
              {t("editingPresets.applyLens", { lens: review.lensName })}
            </label>
            <label className="row check">
              <input type="checkbox" checked={replaceLens} disabled={!applyLens}
                onChange={(event) => setReplaceLens(event.target.checked)} />
              {t("editingPresets.replaceLens")}
            </label>
            <p className="note-plain">{t("editingPresets.fillMissing")}</p>
          </>}
        </div>
        <div className="modal-foot">
          <button ref={cancel} type="button" className="btn" onClick={() => setReview(null)}>{t("dialogs.common.cancel")}</button>
          <button type="button" className="btn primary" disabled={reviewTargets !== targetIdentity || !canApplyReview(review, applyLens, applyMetadata)}
            onClick={confirmApply}>{t("editingPresets.apply")}</button>
        </div>
      </dialog>}
    </section>
  );
}
