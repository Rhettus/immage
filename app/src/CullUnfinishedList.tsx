// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The top of the Culling card: the culls not applied yet, each with how far its review got, to resume or discard.
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Play, Trash } from "lucide-react";
import { commands } from "./commands";
import type { CullUnfinished } from "./bindings";
import { canOpenCull, daysAgo, orderUnfinished, shownUnfinished, unfinishedState, UNFINISHED_SHOWN } from "./cullModel";
import { loadUnfinishedOpen, storeUnfinishedOpen } from "./cullDefaults";
import { useUnfinished } from "./cullStore";
import { GroupHeading } from "./GroupHeading";
import { formatDate, formatNumber, formatRelativeDay, t } from "./i18n";
import { PanelAction } from "./PanelCard";
import { baseName } from "./paths";

export type CullLeftHooks = {
  folder: string | null;                 // the folder on show (none for search and Statistics results)
  includeSub: boolean;
  roots: readonly string[];
  resuming: number | null;               // the cull being opened
  busy: boolean;                         // nothing can be resumed or discarded now: a run, an Apply or another resume
  onResume: (cull: CullUnfinished) => void;
  onShowFolder: (folder: string) => void;
  onDiscard: (id: number) => void;
};

// how far a cull's review got, in words; the folder tree's ring says the same
export function unfinishedText(c: CullUnfinished): string {
  const { state } = unfinishedState(c);
  return state === "ready" ? t("cull.left.ready")
    : state === "new" ? t("cull.left.notStarted")
    : state === "progress" ? t("cull.left.inProgress")
    : t("cull.left.sets", { done: formatNumber(c.reviewedCount), n: c.setCount });
}

// a selection's cull is stored with words for the middle of a sentence, in the language of its run: it is named here
// instead, with its folder to tell several apart
const nameOf = (c: CullUnfinished) => c.key.startsWith("set:") && c.folder !== null ? t("cull.left.selection", { folder: baseName(c.folder) }) : c.label;

function shortDate(seconds: number, now = Date.now()): string {
  const at = seconds * 1000, days = daysAgo(at, now);
  if (days === 0 || days === 1) return formatRelativeDay(-days);
  const year = new Date(at).getFullYear() !== new Date(now).getFullYear();
  return formatDate(at, { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
}

// as the card's Reset dialog
function DiscardDialog({ name, onConfirm, onClose }: { name: string; onConfirm: () => void; onClose: () => void }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("button.danger")?.focus();
    const back = opener.current;
    return () => { if (back && back.isConnected && back !== document.body) back.focus(); };
  }, []);
  return createPortal(<div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
    <div ref={box} className="modal" role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className="modal-head"><h2 id={id}>{t("cull.left.discardTitle")}</h2></div>
      <div className="modal-body"><p>{t("cull.left.discardBody", { name })}</p></div>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
        <button type="button" className="btn danger" onClick={onConfirm}>{t("cull.left.discardConfirm")}</button>
      </div>
    </div>
  </div>, document.body);
}

export function CullUnfinishedList({ hooks }: { hooks: CullLeftHooks }) {
  const list = useUnfinished();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(loadUnfinishedOpen);
  const listId = useId();
  const [discarding, setDiscarding] = useState<CullUnfinished | null>(null);
  // the folders whose drive is away; rows are usable until the answer comes
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const folders = [...new Set(list.flatMap((c) => (c.folder === null ? [] : [c.folder])))];
  useEffect(() => {
    if (!folders.length) return;
    let live = true;
    void commands.folderVolumes(folders).then((volumes) => {
      if (live) setAway(new Set(folders.filter((_, i) => volumes[i]?.online === false)));
    }, () => {});
    return () => { live = false; };
  }, [folders.join("\n")]);
  if (!list.length) return null;
  const { rows, current } = orderUnfinished(list, hooks.folder);
  const shown = shownUnfinished(rows, all, open, current);
  // with only the open folder's cull listed there is nothing to fold away
  const foldable = rows.some((c) => c.id !== current);
  return <div className="cull-left">
    {foldable
      ? <GroupHeading label={t("cull.left.title")} count={list.length} open={open} controls={listId}
          onToggle={() => { setOpen(!open); storeUnfinishedOpen(!open); }} />
      : <h3 className="group-heading cull-left-single">{t("cull.left.title")}</h3>}
    {shown.length > 0 && <ul id={listId} className={open && all ? "all" : undefined}>
      {shown.map((c) => {
        const { state, share } = unfinishedState(c);
        const offline = c.folder !== null && away.has(c.folder);
        const openable = canOpenCull(c, hooks.includeSub, hooks.roots);
        const go = t(state === "ready" ? "cull.left.finish" : state === "new" ? "cull.left.review" : "cull.left.resume");
        return <li key={c.id} aria-current={c.id === current ? "true" : undefined}
          className={`cull-left-row${state === "ready" ? " ready" : ""}${offline || !openable ? " off" : ""}${c.id === current ? " current" : ""}`}>
          <div className="about">
            {c.folder !== null && !offline
              ? <button type="button" className="name" title={`${t("cull.left.showFolder")}\n${c.folder}`} onClick={() => hooks.onShowFolder(c.folder!)}>{nameOf(c)}</button>
              : <div className="name" title={c.folder ?? c.label}>{nameOf(c)}</div>}
            <div className="state">
              {offline ? t("cull.left.offline") : !openable ? t("cull.left.several") : state === "ready" ? <b>{unfinishedText(c)}</b> : unfinishedText(c)}
              {" · "}{shortDate(c.updatedAt)}
            </div>
            {share !== null && <div className="bar" aria-hidden="true"><i style={{ width: `${Math.round(100 * share)}%` }} /></div>}
          </div>
          <PanelAction className={`cull-left-go${c.id === current ? " primary" : ""}`} label={`${go} · ${nameOf(c)}`} hint={go}
            disabled={hooks.busy || offline || !openable} onClick={() => hooks.onResume(c)}><Play className="icon" fill="currentColor" strokeWidth={1.8} /></PanelAction>
          <PanelAction className="cull-left-discard" label={`${t("cull.left.discard")} · ${nameOf(c)}`} hint={t("cull.left.discard")}
            disabled={hooks.busy} onClick={() => setDiscarding(c)}><Trash className="icon" strokeWidth={1.8} /></PanelAction>
        </li>;
      })}
    </ul>}
    {open && rows.length > UNFINISHED_SHOWN && <button type="button" className="cull-left-more" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? t("cull.left.fewer") : t("cull.left.showAll", { n: rows.length, count: formatNumber(rows.length) })}
    </button>}
    {discarding && <DiscardDialog name={nameOf(discarding)} onClose={() => setDiscarding(null)}
      onConfirm={() => { const { id } = discarding; setDiscarding(null); hooks.onDiscard(id); }} />}
  </div>;
}
