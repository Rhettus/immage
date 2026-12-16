// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Library Index in the Folders list: the icon at the end of a row (indexed, indexed by the Immage
// Accelerator, indexed in part, being indexed with a ring that fills, drive away, or the plus that adds the
// folder) and the popover an icon opens, with what is known of that folder and what can be done about it.
// Presentational: catalogUi.tsx gives it the state and the actions.
import { useCallback, useEffect, useRef } from "react";
import { Database, DatabasePlus, Zap } from "lucide-react";
import { catalogSummary, isAccelerator, overallFraction, phases, sourceRoot, sourceState, type Ended, type Jobs, type SourceState } from "./catalogModel";
import { relUnder, type RowIndex } from "./catalogTree";
import { IndexCard, type IndexActions } from "./IndexCard";
import type { AcceleratorPart, SourceStatus } from "./bindings";
import { formatDate, formatNumber, t } from "./i18n";
import { baseName } from "./paths";

/** What the Accelerator's index says of itself, as one line. */
export function acceleratorLine(part: AcceleratorPart | null): string {
  if (!part) return t("catalog.accel.waiting");
  return part.error ? t("catalog.accel.error", { why: part.error })
    : part.syncing ? t("catalog.accel.syncing")
    : part.complete ? t("catalog.accel.ready", { n: part.photos, count: formatNumber(part.photos) })
    : t("catalog.accel.waiting");
}

/** A row's state in words: the icon's tooltip and its name to a screen reader. */
export function indexTitle(s: SourceStatus, state: SourceState, jobs: Jobs | undefined, accel: AcceleratorPart | null): string {
  if (isAccelerator(s)) return acceleratorLine(accel);
  if (state === "indexing" || state === "paused") {
    const fraction = overallFraction(phases(jobs, undefined, s.source.photos));
    return fraction === null ? t("catalog.tip.finding") : t(state === "paused" ? "catalog.tip.paused" : "catalog.tip.indexing", { pct: Math.round(fraction * 100) });
  }
  if (state === "attention") return t("catalog.tip.attention", { why: s.source.error ?? t("catalog.problem.unknown") });
  if (state === "online") return t("catalog.tip.whole", { n: s.source.photos, count: formatNumber(s.source.photos) });
  if (state === "offline" || state === "asleep") return t(`catalog.tip.${state}`);
  return t("catalog.state.never");
}

// the ring of a folder being indexed: the fraction as a stroke, or a short arc while the total is not known
function ProgressRing({ fraction }: { fraction: number | null }) {
  const r = 9.5, c = 2 * Math.PI * r;
  return (
    <svg className={`idx-ring${fraction === null ? " finding" : ""}`} viewBox="0 0 22 22" aria-hidden="true">
      <circle className="track" cx="11" cy="11" r={r} />
      <circle className="fill" cx="11" cy="11" r={r} strokeDasharray={`${c * (fraction ?? 0.2)} ${c}`} />
    </svg>
  );
}

// the shapes: solid for a folder indexed whole, the outline with its lower half filled for one indexed in part,
// the plain outline while it is being indexed or cannot be used
function Shape({ accelerator, fill }: { accelerator: boolean; fill: "none" | "half" | "full" }) {
  if (accelerator) return <>
    <Zap aria-hidden="true" fill={fill === "full" ? "currentColor" : "none"} />
    {fill === "half" && <Zap className="half" aria-hidden="true" fill="currentColor" />}
  </>;
  if (fill !== "full") return <Database aria-hidden="true">{fill === "half" && <path fill="currentColor" d="M3 12A9 3 0 0 0 21 12V19A9 3 0 0 1 3 19Z" />}</Database>;
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <ellipse cx="12" cy="4.9" rx="10" ry="3.2" />
      <path d="M2 7.4A10 3.2 0 0 0 22 7.4V11.4A10 3.2 0 0 1 2 11.4Z" />
      <path d="M2 13.9A10 3.2 0 0 0 22 13.9V18.9A10 3.2 0 0 1 2 18.9Z" />
    </svg>
  );
}

// what is drawn for an indexed folder, in a row's button and in the list of a partly indexed one
function SourceGlyph({ source, state, jobs }: { source: SourceStatus; state: SourceState; jobs: Jobs | undefined }) {
  return <>
    {(state === "indexing" || state === "paused") && <ProgressRing fraction={overallFraction(phases(jobs, undefined, source.source.photos))} />}
    <Shape accelerator={isAccelerator(source)} fill={state === "online" ? "full" : "none"} />
    {(state === "offline" || state === "asleep") && <svg className="slash" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18" /></svg>}
  </>;
}
const glyphClass = (s: SourceStatus, state: SourceState) => `idx-icon ${isAccelerator(s) ? "accelerator" : "indexed"} ${state}`;

export function IndexIcon({ row, path, jobs, accelerator, offline, name, onShow, onAdd, onInside }: {
  row: RowIndex; path: string; jobs: Record<number, Jobs>; accelerator: AcceleratorPart | null;
  /** the folder's drive does not answer, so it cannot be added */
  offline: boolean;
  name: string;
  onShow(source: SourceStatus, at: DOMRect): void; onAdd(at: DOMRect): void;
  /** the icon of a partly indexed folder */
  onInside(at: DOMRect): void;
}) {
  if (row.kind === "add" && !offline) {
    const label = t("catalog.folder.addNamed", { name });
    return (
      <button type="button" className="idx-icon add" aria-label={label} title={t("catalog.tip.add")}
              onClick={(e) => { e.stopPropagation(); onAdd(e.currentTarget.getBoundingClientRect()); }}><DatabasePlus aria-hidden="true" /></button>
    );
  }
  if (row.kind === "holds") {
    const n = row.inside.length;
    const title = [t("catalog.tip.part"), t("catalog.part.inside", { n, count: formatNumber(n) }),
      row.state === "indexing" ? t("catalog.part.indexing") : row.state === "attention" ? t("catalog.part.attention") : ""].filter(Boolean).join(". ");
    return (
      <button type="button" className={`idx-icon ${row.accelerator ? "accelerator" : "indexed"} part ${row.state}`} aria-label={`${name}: ${title}`} title={title} aria-haspopup="dialog"
              onClick={(e) => { e.stopPropagation(); onInside(e.currentTarget.getBoundingClientRect()); }}>
        {row.state === "indexing" && <ProgressRing fraction={catalogSummary(row.inside, jobs).fraction} />}
        <Shape accelerator={row.accelerator} fill="half" />
        {row.state === "attention" && <span className="idx-dot" aria-hidden="true" />}
      </button>
    );
  }
  // the slot is kept, so every row's count lines up
  if (row.kind !== "in") return <span className="idx-icon" aria-hidden="true" />;
  const { source, state } = row, j = jobs[source.source.id];
  // a folder listed by itself inside an indexed one: the photo count is the whole one's, so it is not given
  const title = state === "online" && relUnder(sourceRoot(source), path) ? t("catalog.tip.within", { name: source.source.name }) : indexTitle(source, state, j, accelerator);
  return (
    <button type="button" className={glyphClass(source, state)} aria-label={`${name}: ${title}`} title={title} aria-haspopup="dialog"
            onClick={(e) => { e.stopPropagation(); onShow(source, e.currentTarget.getBoundingClientRect()); }}>
      <SourceGlyph source={source} state={state} jobs={j} />
    </button>
  );
}

// a popover's frame beside the icon that opened it: it takes the focus, and Escape or a press elsewhere closes it
function Popover({ at, label, onClose, children }: { at: DOMRect; label: string; onClose(): void; children(close: (refocus: boolean) => void): React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  const close = useCallback((refocus: boolean) => { onClose(); if (refocus) opener.current?.focus(); }, [onClose]);
  useEffect(() => {
    ref.current?.focus();
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close(false); };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [close]);
  const left = Math.max(8, Math.min(at.left, window.innerWidth - 350));
  const below = at.bottom + 6, top = below + 320 > window.innerHeight ? Math.max(8, window.innerHeight - 328) : below;
  return (
    <div ref={ref} className="idx-popover" style={{ left, top }} role="dialog" aria-label={label} tabIndex={-1}
         onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(true); } }}>
      {children(close)}
    </div>
  );
}

/** A partly indexed folder: the indexed folders inside it, and indexing all of it in their place. */
export function PartlyPopover({ at, path, row, jobs, accelerator, offline, onPick, onWhole, onClose }: {
  at: DOMRect; path: string; row: RowIndex & { kind: "holds" }; jobs: Record<number, Jobs>; accelerator: AcceleratorPart | null; offline: boolean;
  onPick(source: SourceStatus, at: DOMRect): void; onWhole(): void; onClose(): void;
}) {
  const name = baseName(path), n = row.inside.length;
  const title = t("catalog.part.title", { name });
  return (
    <Popover at={at} label={title} onClose={onClose}>{(close) => <>
      <div className="cat-card idx-part-head">
        <span className="cat-title">{title}</span>
        <span className="cat-sub">{t("catalog.part.inside", { n, count: formatNumber(n) })}</span>
      </div>
      <ul className="idx-parts">
        {row.inside.map((s) => {
          const root = sourceRoot(s), state = sourceState(s, jobs[s.source.id]);
          const what = indexTitle(s, state, jobs[s.source.id], accelerator);
          return (
            <li key={s.source.id}>
              <button type="button" title={root} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); close(false); onPick(s, r); }}>
                <span className="name">{relUnder(path, root) || s.source.name}</span>
                {s.source.photos > 0 && <span className="idx-count">{formatNumber(s.source.photos)}</span>}
                <span className={glyphClass(s, state)} role="img" aria-label={what} title={what}><SourceGlyph source={s} state={state} jobs={jobs[s.source.id]} /></span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="idx-popover-foot">
        <span>{t(row.whole ? "catalog.part.note" : "catalog.part.accel")}</span>
        {row.whole && <button type="button" className="btn small" disabled={offline} title={offline ? t("library.folders.notConnected") : undefined}
                              onClick={() => { close(false); onWhole(); }}>{t("catalog.part.all", { name })}</button>}
      </div>
    </>}</Popover>
  );
}

export function IndexPopover({ at, source, jobs, ended, accelerator, actions, onCheck, onRemove, onClose }: {
  at: DOMRect; source: SourceStatus; jobs: Jobs | undefined; ended: Ended | undefined; accelerator: AcceleratorPart | null;
  actions: Omit<IndexActions, "onDismiss">;
  /** look at an offline source's drive once more */
  onCheck(): void;
  onRemove(): void; onClose(): void;
}) {
  const accel = isAccelerator(source);
  const away = sourceState(source, jobs) === "offline";
  return (
    <Popover at={at} label={source.source.name} onClose={onClose}>{(close) => <>
      {accel ? <AcceleratorCard name={source.source.name} part={accelerator} />
        : away ? <OfflineCard source={source} onCheck={onCheck} />
        : <IndexCard source={source} jobs={jobs} ended={ended} actions={{ ...actions, onOpen: () => { close(false); actions.onOpen(); }, onDismiss: () => close(true) }} />}
      {!accel && <div className="idx-popover-foot">
        <span title={sourceRoot(source)}>{t("catalog.readOnlyShort")}</span>
        <button type="button" className="btn small" onClick={() => { close(false); onRemove(); }}>{t("catalog.menu.remove")}</button>
      </div>}
    </>}</Popover>
  );
}

// the Accelerator's folder: what its index says and how many indexed folders it covers. Immage does not
// index it, so there is nothing to pause, retry or remove
function AcceleratorCard({ name, part }: { name: string; part: AcceleratorPart | null }) {
  const covered = part?.covered_sources.length ?? 0;
  return (
    <div className="cat-card cat-accel-card">
      <span className="cat-title">{name}</span>
      <span className="cat-sub">{acceleratorLine(part)}</span>
      <span className="cat-sub">{t("catalog.accel.body")}</span>
      {covered > 0 && <span className="cat-sub">{t("catalog.accel.covered", { n: covered })}</span>}
      <span className="cat-sub">{t("catalog.accel.menuNote")}</span>
    </div>
  );
}

function OfflineCard({ source, onCheck }: { source: SourceStatus; onCheck(): void }) {
  const src = source.source, at = src.last_scan_end;
  return (
    <div className="cat-card cat-offline">
      <span className="cat-title">{t("catalog.card.offline", { name: src.name })}</span>
      <span className="cat-sub">{t("catalog.tree.photos", { n: src.photos, count: formatNumber(src.photos) })}{" · "}
        {at ? t("catalog.tree.offlineChecked", { when: formatDate(at * 1000, { dateStyle: "medium" }) }) : t("catalog.tree.offlineNever")}</span>
      <span className="cat-sub">{t("catalog.tree.offlineBody", { where: src.host ?? src.name })}</span>
      <div className="cat-acts"><button type="button" className="btn small" onClick={onCheck}>{t("catalog.tree.check")}</button></div>
    </div>
  );
}
