// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Aperture, Plus, Settings2, Star, Tag } from "lucide-react";
import { GroupHeading } from "./GroupHeading";
import { Collapse } from "./Collapse";
import { PanelAction, PanelHead } from "./PanelCard";
import { formatNumber, t } from "./i18n";
import { settings } from "./settings";
import {
  favoriteEntries, loadFavorites, loadPresetOrders, moveFavorite, moveId,
  orderEntries, saveFavorites, savePresetOrders, toggleFavorite,
  type PresetGroupKey, type PresetOrders,
} from "./editingPresetsState";

export type EditingPresetEntry = {
  id: string;
  name: string;
  details: string;
  source: "editing" | "module";
  builtin?: boolean;
  lensName?: string;
  metadata?: { label: string; value: string }[];
};

const GROUP_KEYS: readonly PresetGroupKey[] = ["favorites", "user", "immage", "darktable"];
const SLOP = 5;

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
  const [favorites, setFavorites] = useState<string[]>(() => loadFavorites(settings));
  const [orders, setOrders] = useState<PresetOrders>(() => loadPresetOrders(settings));
  const [drag, setDrag] = useState<{ group: PresetGroupKey; id: string; y: number; slot: number } | null>(null);
  const [announce, setAnnounce] = useState("");
  const [focusTarget, setFocusTarget] = useState<{ group: PresetGroupKey; id: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const grabbed = useRef(0);
  const stopDrag = useRef<(() => void) | null>(null);

  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const selected = entries.find((entry) => entry.id === (presetPick ?? selectedId)) ?? null;
  const collator = useMemo(() => new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }), []);
  const hasSearch = query.trim().length > 0;
  const groups = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const matching = search
      ? entries.filter((entry) => `${entry.name} ${entry.details} ${entry.metadata?.map(({ label, value }) => `${label} ${value}`).join(" ") ?? ""}`.toLocaleLowerCase().includes(search))
      : entries;
    const byName = (left: EditingPresetEntry, right: EditingPresetEntry) => collator.compare(left.name, right.name);
    const favs = favoriteEntries(matching, favorites);
    const user = orderEntries(matching.filter((entry) => !entry.builtin), orders.user, byName);
    const immage = orderEntries(matching.filter((entry) => entry.builtin && entry.source === "editing"), orders.immage, byName);
    const darktable = orderEntries(matching.filter((entry) => entry.source === "module" && entry.builtin), orders.darktable, byName);
    return { favorites: favs, user, immage, darktable };
  }, [entries, query, collator, favorites, orders]);
  const groupsRef = useRef(groups);
  groupsRef.current = groups;

  // Favorites, yours and Immage's start open, darktable's many start folded; a search opens them all
  const [shut, setShut] = useState<Set<string>>(() => new Set(["darktable"]));
  const groupOpen = (key: string) => hasSearch || !shut.has(key);
  const toggleGroup = (key: string) => setShut((old) => {
    const next = new Set(old);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  useEffect(() => () => stopDrag.current?.(), []);

  useEffect(() => {
    if (!focusTarget) return;
    bodyRef.current
      ?.querySelector<HTMLElement>(
        `[data-group="${focusTarget.group}"] [data-preset-id="${CSS.escape(focusTarget.id)}"] .editing-preset-row`,
      )
      ?.focus();
    setFocusTarget(null);
  }, [focusTarget, favorites, orders]);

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

  const toggleFav = (id: string) => {
    const next = toggleFavorite(favoritesRef.current, id);
    favoritesRef.current = next;
    setFavorites(next);
    saveFavorites(settings, next);
  };

  // ---- reordering presets within a group: drag a row (pointer events, as
  // HTML drag and drop is taken by the window's file drop), or Alt+Up/Down
  const reorder = (groupKey: PresetGroupKey, id: string, index: number) => {
    const list = groupsRef.current[groupKey];
    const visibleIds = list.map((entry) => entry.id);
    const from = visibleIds.indexOf(id);
    if (from < 0) return false;
    const to = Math.max(0, Math.min(visibleIds.length - 1, index));
    if (to === from) return false;
    if (groupKey === "favorites") {
      const next = moveFavorite(favoritesRef.current, visibleIds, id, to);
      favoritesRef.current = next;
      setFavorites(next);
      saveFavorites(settings, next);
    } else {
      const nextIds = moveId(visibleIds, id, to);
      const nextOrders: PresetOrders = { ...ordersRef.current, [groupKey]: nextIds };
      ordersRef.current = nextOrders;
      setOrders(nextOrders);
      savePresetOrders(settings, nextOrders);
    }
    const moved = list[from];
    setAnnounce(t("editingPresets.moved", {
      name: moved.name,
      position: formatNumber(to + 1),
      count: formatNumber(visibleIds.length),
    }));
    return true;
  };

  const slotAt = (y: number, groupKey: PresetGroupKey, id: string) => {
    let slot = 0;
    const rows = bodyRef.current?.querySelectorAll<HTMLElement>(
      `[data-group="${groupKey}"] .editing-preset-item[data-preset-id]`,
    ) ?? [];
    for (const r of rows) {
      if (r.dataset.presetId === id) continue;
      const b = r.getBoundingClientRect();
      if (y > b.top + b.height / 2) slot++;
    }
    return slot;
  };

  const pressPreset = (e: React.PointerEvent<HTMLDivElement>, groupKey: PresetGroupKey, entry: EditingPresetEntry) => {
    if (e.button !== 0 || e.pointerType === "touch" || hasSearch
        || groupsRef.current[groupKey].length < 2
        || (e.target as Element).closest(".editing-preset-star")) return;
    stopDrag.current?.();
    const row = e.currentTarget, pointerId = e.pointerId;
    const scroller = row.closest(".left-scroll") as HTMLElement | null;
    const x0 = e.clientX, y0 = e.clientY;
    let lastY = y0, lifted = false, timer: number | null = null;
    const from = groupsRef.current[groupKey].findIndex((q) => q.id === entry.id);
    let slot = from;
    const autoscroll = () => {
      if (!scroller) return;
      const r = scroller.getBoundingClientRect(), zone = 40;
      const edge = lastY < r.top + zone ? -Math.min(24, (r.top + zone - lastY) / 2)
        : lastY > r.bottom - zone ? Math.min(24, (lastY - (r.bottom - zone)) / 2) : 0;
      if (!edge) return;
      scroller.scrollTop += edge;
      slot = slotAt(lastY, groupKey, entry.id);
      setDrag({ group: groupKey, id: entry.id, y: lastY, slot });
    };
    const swallow = (held: boolean) => {
      const eat = (ev: Event) => { ev.stopImmediatePropagation(); ev.preventDefault(); };
      window.addEventListener("click", eat, true);
      window.addEventListener("dblclick", eat, true);
      const ends = ["pointerup", "pointercancel", "pointerdown"];
      const released = () => {
        for (const n of ends) window.removeEventListener(n, released, true);
        window.setTimeout(() => {
          window.removeEventListener("click", eat, true);
          window.removeEventListener("dblclick", eat, true);
        }, 60);
      };
      if (held) for (const n of ends) window.addEventListener(n, released, true);
      else released();
    };
    const finish = (drop: boolean, held = false) => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancelDrag, true);
      window.removeEventListener("lostpointercapture", cancelDrag, true);
      window.removeEventListener("keydown", key, true);
      if (timer !== null) clearInterval(timer);
      timer = null;
      stopDrag.current = null;
      try { row.releasePointerCapture(pointerId); } catch { /* not held */ }
      if (lifted) {
        swallow(held);
        setDrag(null);
        if (drop) reorder(groupKey, entry.id, slot);
      }
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastY = ev.clientY;
      if (!lifted) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) <= SLOP) return;
        lifted = true;
        hover(null);
        try { row.setPointerCapture(pointerId); } catch { /* the press is already over */ }
        grabbed.current = y0 - row.getBoundingClientRect().top;
        timer = window.setInterval(autoscroll, 30);
      }
      ev.preventDefault();
      slot = slotAt(ev.clientY, groupKey, entry.id);
      setDrag({ group: groupKey, id: entry.id, y: ev.clientY, slot });
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(true); };
    const cancelDrag = (ev: Event) => {
      if (!(ev instanceof PointerEvent) || ev.pointerId === pointerId) finish(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.code === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false, true); }
    };
    stopDrag.current = () => finish(false);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancelDrag, true);
    window.addEventListener("lostpointercapture", cancelDrag, true);
    window.addEventListener("keydown", key, true);
  };

  const renderGroup = (key: PresetGroupKey) => {
    const list = groups[key];
    if (!list.length) return null;
    const isDragGroup = drag?.group === key;
    const others = isDragGroup ? list.filter((entry) => entry.id !== drag.id) : [];
    const dragged = isDragGroup ? list.find((entry) => entry.id === drag.id) ?? null : null;
    const dropBefore = (entry: EditingPresetEntry) => isDragGroup && drag.slot < others.length && others[drag.slot] === entry;
    const dropAfter = (entry: EditingPresetEntry) => isDragGroup && drag.slot >= others.length && others[others.length - 1] === entry;

    let floatTop: number | null = null;
    if (dragged && drag && bodyRef.current) {
      const container = bodyRef.current.querySelector<HTMLElement>(`[data-group="${key}"] .editing-presets-list`);
      const ghost = container?.querySelector<HTMLElement>(`[data-preset-id="${CSS.escape(dragged.id)}"]`);
      if (container && ghost) {
        const box = container.getBoundingClientRect();
        const at = drag.y - grabbed.current;
        const clamped = Math.max(box.top, Math.min(box.bottom - ghost.getBoundingClientRect().height, at));
        floatTop = clamped - box.top;
      }
    }

    return (
      <div key={key} className="editing-presets-group" data-group={key}>
        <GroupHeading label={t(`editingPresets.group.${key}`)} count={list.length}
                      open={groupOpen(key)} onToggle={() => { if (!hasSearch) toggleGroup(key); }} />
        {groupOpen(key) && <div className="editing-presets-list">
          {list.map((entry) => {
            const fav = favoriteSet.has(entry.id);
            const isSelected = selected?.id === entry.id;
            const isGhost = isDragGroup && drag.id === entry.id;
            const favLabel = fav
              ? t("editingPresets.unfavorite", { name: entry.name })
              : t("editingPresets.favorite", { name: entry.name });
            return (
              <div key={entry.id}
                className={`editing-preset-item${isSelected ? " selected" : ""}${isGhost ? " ghost" : ""}`}
                data-preset-id={entry.id}
                onPointerDown={(event) => pressPreset(event, key, entry)}
                onKeyDown={(event) => {
                  if (hasSearch || !event.altKey || (event.code !== "ArrowUp" && event.code !== "ArrowDown")) return;
                  event.preventDefault();
                  const at = groupsRef.current[key].findIndex((q) => q.id === entry.id);
                  if (reorder(key, entry.id, at + (event.code === "ArrowUp" ? -1 : 1))) {
                    setFocusTarget({ group: key, id: entry.id });
                  }
                }}>
                {isDragGroup && drag.id !== entry.id && dropBefore(entry) && (
                  <div className="preset-drop"><div className="order-drop" aria-hidden="true" /></div>
                )}
                {isDragGroup && drag.id !== entry.id && dropAfter(entry) && (
                  <div className="preset-drop end"><div className="order-drop" aria-hidden="true" /></div>
                )}
                <button type="button" aria-pressed={isSelected}
                  className="editing-preset-row" data-preset={entry.name} title={entry.details || entry.name}
                  onMouseEnter={() => { if (!drag) hover(entry); }} onMouseLeave={() => hover(null)}
                  onClick={(event) => pick(entry, event.detail)}>
                  <span className="name">{entry.name}</span>
                  {entry.lensName && <Aperture className="editing-preset-mark" size={13} aria-hidden="true" />}
                  {!!entry.metadata?.length && <Tag className="editing-preset-mark" size={13} aria-hidden="true" />}
                </button>
                <button type="button" className={`editing-preset-star${fav ? " on" : ""}`}
                  aria-pressed={fav} aria-label={favLabel} title={favLabel}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => { event.stopPropagation(); toggleFav(entry.id); }}>
                  <Star size={13} fill={fav ? "currentColor" : "none"} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          {dragged && floatTop !== null && (
            <div className="order-row lifted order-float editing-preset-float" style={{ insetBlockStart: floatTop }} aria-hidden="true">
              <span className="name">{dragged.name}</span>
              {favoriteSet.has(dragged.id) && <Star className="editing-preset-float-star" size={13} fill="currentColor" aria-hidden="true" />}
            </div>
          )}
        </div>}
      </div>
    );
  };

  const applied = !!selected && amount?.name === selected.name;
  const anyMatch = groups.favorites.length + groups.user.length + groups.immage.length + groups.darktable.length > 0;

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
        <div ref={bodyRef} className={`editing-presets-body${drag ? " dragging" : ""}`}
             onWheel={() => hover(null)} onPointerLeave={() => hover(null)}>
          <div className="sr-only" role="status" aria-live="polite">{announce}</div>
          <input className="field editing-presets-search" type="search" value={query}
            placeholder={t("editingPresets.search")} aria-label={t("editingPresets.search")}
            onChange={(event) => setQuery(event.target.value)} />
          {GROUP_KEYS.map(renderGroup)}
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
