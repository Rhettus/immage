// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Aperture, Plus, Settings2, Tag } from "lucide-react";
import { GroupHeading } from "./GroupHeading";
import { Collapse } from "./Collapse";
import { PanelAction, PanelHead } from "./PanelCard";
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
  grid,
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
  onHover,
}: {
  entries: EditingPresetEntry[];
  // the Library grid: a click chooses a row and a button applies it to the
  // selection; in Edit the click itself applies it to the open photo
  grid: boolean;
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
  // a row under the pointer, to preview on the open photo; null clears
  onHover?: (entry: EditingPresetEntry | null) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState<EditingPresetEntry | null>(null);
  const [reviewTargets, setReviewTargets] = useState("");
  const [applyLens, setApplyLens] = useState(false);
  const [replaceLens, setReplaceLens] = useState(false);
  const [applyMetadata, setApplyMetadata] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  const selected = entries.find((entry) => entry.id === (presetPick ?? selectedId)) ?? null;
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
  // yours and Immage's start open, darktable's many start folded; a search opens them all
  const [shut, setShut] = useState<Set<string>>(() => new Set(["darktable"]));
  const groupOpen = (key: string) => hasSearch || !shut.has(key);
  const toggleGroup = (key: string) => setShut((old) => {
    const next = new Set(old);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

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

  // stored metadata or a lens name is the user's to opt in to, so it is asked
  const needsReview = (entry: EditingPresetEntry) => !!entry.lensName || !!entry.metadata?.length;

  const beginReview = (entry: EditingPresetEntry) => {
    setApplyLens(false);
    setReplaceLens(false);
    setApplyMetadata(false);
    setReviewTargets(targetIdentity);
    setReview(entry);
  };

  const apply = (entry: EditingPresetEntry) => {
    if (targetCount < 1) return;
    if (needsReview(entry)) beginReview(entry);
    else if (entry.details) onApply(entry, false, false, false);
  };

  const pick = (entry: EditingPresetEntry, clicks: number) => {
    hover(null);
    // Amount scales from the edit before the preset: applying it again would
    // take the preset itself as that edit and leave Amount without effect
    const again = entry.source === "editing" && selected?.id === entry.id && amount?.name === entry.name;
    onPick();
    setSelectedId(entry.id);
    // the second click of a double-click must not apply twice
    if (!grid && clicks < 2 && !again) apply(entry);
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

  const hoverRef = useRef(onHover);
  hoverRef.current = onHover;
  const hovering = useRef(false);
  const hover = (entry: EditingPresetEntry | null) => {
    if (!entry && !hovering.current) return;
    hovering.current = !!entry;
    hoverRef.current?.(entry);
  };
  // closing the card or leaving the page drops the preview; so does Escape
  useEffect(() => { if (!open) hover(null); }, [open]);
  useEffect(() => () => hover(null), []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.code === "Escape") hover(null); };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, []);

  const row = (entry: EditingPresetEntry) => (
    <button key={entry.id} type="button" aria-pressed={selected?.id === entry.id}
      className="editing-preset-row" data-preset={entry.name} title={entry.details || entry.name}
      onMouseEnter={() => hover(entry)} onMouseLeave={() => hover(null)}
      onClick={(event) => pick(entry, event.detail)}>
      <span className="name">{entry.name}</span>
      {entry.lensName && <Aperture className="editing-preset-mark" size={13} aria-hidden="true" />}
      {!!entry.metadata?.length && <Tag className="editing-preset-mark" size={13} aria-hidden="true" />}
    </button>
  );
  const applied = !!selected && amount?.name === selected.name;
  const anyMatch = groups.user.length + groups.immage.length + groups.darktable.length > 0;

  return (
    <div className="panel editing-presets" data-panel="editing-presets">
      <PanelHead title={t("editingPresets.title")} open={open} onToggle={onToggle}>
        <PanelAction label={t("editingPresets.create")} disabled={!canCreate} onClick={onCreate}>
          <Plus size={16} aria-hidden="true" />
        </PanelAction>
        <PanelAction label={t("editingPresets.manage")} disabled={!onManage} onClick={() => onManage?.()}>
          <Settings2 size={16} aria-hidden="true" />
        </PanelAction>
      </PanelHead>
      <Collapse open={open}>
        <div className="editing-presets-body" onWheel={() => hover(null)} onPointerLeave={() => hover(null)}>
          <input className="field editing-presets-search" type="search" value={query}
            placeholder={t("editingPresets.search")} aria-label={t("editingPresets.search")}
            onChange={(event) => setQuery(event.target.value)} />
          {(["user", "immage", "darktable"] as const).map((key) => groups[key].length > 0 && (
            <div key={key} className="editing-presets-group" data-group={key}>
              <GroupHeading label={t(`editingPresets.group.${key}`)} count={groups[key].length}
                            open={groupOpen(key)} onToggle={() => { if (!hasSearch) toggleGroup(key); }} />
              {groupOpen(key) && groups[key].map(row)}
            </div>
          ))}
          {!anyMatch && <p className="note-plain">{t("editingPresets.empty")}</p>}
          {selected && <div className="editing-presets-selection">
            {selected.details && <p className="note-plain">{selected.details}</p>}
            {(selected.lensName || !!selected.metadata?.length) && <dl className="meta-grid">
              {selected.lensName && <><dt className="k">{t("dialogs.metadata.exif.lens")}</dt><dd className="v">{selected.lensName}</dd></>}
              {selected.metadata?.map(({ label, value }) => <Fragment key={label}><dt className="k">{label}</dt><dd className="v">{value}</dd></Fragment>)}
            </dl>}
            {selected.details && canCreate && <label className={`editing-presets-amount${applied ? "" : " off"}`}>
              <span className="label">{t("dialogs.presets.amount")}</span>
              <span className="value">{applied ? `${formatNumber(amount!.value)}%` : ""}</span>
              <input type="range" min={0} max={200} value={applied ? amount!.value : 100} disabled={!applied}
                onChange={(event) => onAmount(Number(event.target.value))} onDoubleClick={() => onAmount(100)} />
            </label>}
            {(grid || needsReview(selected)) && <button type="button" className="btn primary editing-presets-apply"
              disabled={targetCount < 1} onClick={() => apply(selected)}>
              {needsReview(selected) ? t("editingPresets.review")
                : t("editingPresets.applyTo", { n: targetCount, count: formatNumber(targetCount) })}
            </button>}
            {needsReview(selected) && <p className="editing-presets-target">{targetLabel ?? t("editingPresets.targetCount", {
              n: targetCount, count: formatNumber(targetCount),
            })}</p>}
          </div>}
        </div>
      </Collapse>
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
    </div>
  );
}
