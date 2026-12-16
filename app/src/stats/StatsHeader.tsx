// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { LABEL_COLORS } from "../library";
import { clampRating, scopeDates, scopeFolder, scopeOf, selectedSet, setMinRating, setScope, toggleValue, type StatsState } from "../statsModel";
import { starsAtLeast } from "../statsFormat";
import type { ColorLabel } from "../statsTypes";
import { baseName } from "../paths";

const LABELS: ColorLabel[] = ["red", "yellow", "green", "blue", "purple"];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function presets(now = new Date()): { id: string; from: string; to: string }[] {
  const y = now.getFullYear();
  const back = new Date(now); back.setFullYear(y - 1);
  return [
    { id: "thisYear", from: `${y}-01-01`, to: iso(now) },
    { id: "lastYear", from: `${y - 1}-01-01`, to: `${y - 1}-12-31` },
    { id: "last12", from: iso(back), to: iso(now) },
  ];
}

/** The header row: what is shown (a folder, picked in the Folders list, or the whole library), the dates, the top-images threshold, label dots, Refresh and Done. */
export function StatsHeader({ state, update, onRefresh, onClose, busy, catalog }: {
  state: StatsState; update(fn: (s: StatsState) => StatsState): void; onRefresh(): void; onClose(): void; busy: boolean;
  /** the Library Index tab: the folder, dates, threshold and labels only filter photos, so they are not drawn */
  catalog?: boolean;
}) {
  const [range, setRange] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  const folder = scopeFolder(state.scope);
  const dates = scopeDates(state.scope);
  const [from, setFrom] = useState(dates?.[0] ?? presets()[2].from);
  const [to, setTo] = useState(dates?.[1] ?? presets()[2].to);
  const fromDate = dates?.[0];
  const toDate = dates?.[1];
  useEffect(() => {
    if (fromDate && toDate) { setFrom(fromDate); setTo(toDate); }
  }, [fromDate, toDate]);
  useEffect(() => {
    if (!range) return;
    pop.current?.querySelector("input")?.focus({ preventScroll: true });   // the keyboard lands in the popover it just opened
    const down = (e: PointerEvent) => { if (!pop.current?.contains(e.target as Node) && !(e.target as Element).closest("[data-range-btn]")) setRange(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setRange(false); } };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", esc, true);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", esc, true); };
  }, [range]);

  const choose = (d: [string, string] | null) => { setRange(false); update((s) => setScope(s, scopeOf(scopeFolder(s.scope), d))); };
  const rating = state.filter.minRating;
  const labels = selectedSet(state, "labels");

  return (
    <div className="st-head">
      <h1>{t("stats.title")}</h1>
      {!catalog && <span className="st-field st-showing" title={folder ?? t("stats.scope.pickFolder")}>
        {t("stats.scope.showing")} <b>{folder === null ? t("stats.scope.library") : baseName(folder)}</b>
        {folder !== null && <button type="button" className="st-x" aria-label={t("stats.scope.showAll")} title={t("stats.scope.showAll")}
                                    onClick={() => update((s) => setScope(s, scopeOf(null, scopeDates(s.scope))))}>{"×"}</button>}
      </span>}
      {!catalog && <div className="st-scope">
        <button type="button" className="st-field st-scope-range" data-range-btn onClick={() => setRange(!range)} aria-expanded={range} aria-label={dates ? undefined : t("stats.scope.range")}>
          {dates ? `${dates[0]} – ${dates[1]}` : t("stats.scope.allDates")}<span aria-hidden="true">{"▾"}</span>
        </button>
        {range && (
          <div className="st-pop st-range-pop" ref={pop} role="dialog" aria-label={t("stats.scope.range")}>
            <div className="st-range-fields">
              <label>{t("stats.scope.from")}<input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
              <label>{t("stats.scope.to")}<input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
            <div className="st-range-presets">
              {presets().map((p) => <button key={p.id} type="button" className="st-opt" onClick={() => { setFrom(p.from); setTo(p.to); }}>{t(`stats.scope.${p.id}`)}</button>)}
            </div>
            <div className="st-range-actions">
              <button type="button" className="st-btn" onClick={() => choose(null)} disabled={!dates}>{t("stats.scope.allDates")}</button>
              <span className="st-grow" />
              <button type="button" className="st-btn" onClick={() => setRange(false)}>{t("stats.cancel")}</button>
              <button type="button" className="st-btn primary" disabled={!from || !to || from > to}
                      onClick={() => choose([from, to])}>{t("stats.apply")}</button>
            </div>
          </div>
        )}
      </div>}

      {!catalog && <span className="st-field" title={t("stats.top.tip")}>
        {t("stats.top.label")}
        <span className="st-stepper">
          <button type="button" aria-label={t("stats.top.fewer")} disabled={rating <= 1} onClick={() => update((s) => setMinRating(s, clampRating(rating - 1)))}>{"−"}</button>
          <span aria-live="polite">{starsAtLeast(rating)}</span>
          <button type="button" aria-label={t("stats.top.more")} disabled={rating >= 5} onClick={() => update((s) => setMinRating(s, clampRating(rating + 1)))}>+</button>
        </span>
      </span>}
      {!catalog && <span className="st-field">
        {t("stats.label.label")}
        <span className="st-dots" role="group" aria-label={t("stats.label.label")}>
          {LABELS.map((l, i) => (
            <button key={l} type="button" aria-pressed={labels.has(l)} aria-label={t(`stats.label.${l}`)} data-tip={t(`stats.label.${l}`)}
                    style={{ ["--c" as string]: LABEL_COLORS[i] }} onClick={() => update((s) => toggleValue(s, "labels", l, true))} />
          ))}
        </span>
      </span>}
      <span className="st-grow" />
      <button type="button" className="st-btn" onClick={onRefresh} disabled={busy} aria-label={t("stats.refresh.tip")} title={t("stats.refresh.tip")}>{t("stats.refresh")}</button>
      <button type="button" className="st-btn" onClick={onClose}>{t("stats.done")}</button>
    </div>
  );
}
