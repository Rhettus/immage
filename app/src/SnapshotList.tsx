// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The History panel's snapshots, above its steps: a click on a row compares it with the edit, its "⋯" menu (or a
// right click) restores, renames or deletes it. Hidden while there are none
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { menuKeys, useCardMenu } from "./cardMenu";
import { GroupHeading } from "./GroupHeading";
import { NameEdit } from "./MasksPanel";
import { formatDate, t } from "./i18n";
import type { PhotoSnapshot } from "./snapshots";

export type SnapshotActions = {
  onCompare: (s: PhotoSnapshot) => void;
  onRestore: (s: PhotoSnapshot) => void;
  onRename: (s: PhotoSnapshot, name: string) => void;
  onDelete: (s: PhotoSnapshot) => void;
};

function SnapshotRow({ snapshot, compared, disabled, onCompare, onRestore, onRename, onDelete }: {
  snapshot: PhotoSnapshot; compared: boolean; disabled: boolean;
} & SnapshotActions) {
  const [renaming, setRenaming] = useState(false);
  // Escape is the menu's own, so it can give the button back the focus
  const { at, close, toggle, box, menu } = useCardMenu(undefined, false);
  const button = useRef<HTMLButtonElement>(null);
  const time = formatDate(snapshot.time, { timeStyle: "short" });
  useEffect(() => {
    if (at) menu.current?.querySelector("button")?.focus();
  }, [at, menu]);
  const item = (action: string, label: string, run: () => void) => (
    <button type="button" role="menuitem" data-snapshot-action={action}
            onClick={(e) => { e.stopPropagation(); close(); run(); }}>
      <span className="check" /><span className="name">{label}</span>
    </button>
  );
  return (
    <li className={compared ? "compared" : ""} data-snapshot={snapshot.id}
        onContextMenu={(e) => {
          if (disabled || renaming) return;
          e.preventDefault();
          if (!at) toggle(e);
        }}>
      {renaming
        ? <NameEdit shown={snapshot.name} label={t("app.snapshots.nameLabel")}
                    onDone={(to) => { setRenaming(false); if (to !== null) onRename(snapshot, to); }} />
        : <button type="button" className="snapshot-main" disabled={disabled} aria-pressed={compared}
                  aria-label={t("app.snapshots.compare", { name: snapshot.name, time })}
                  title={t("app.snapshots.compareHint")} onClick={() => onCompare(snapshot)}>
            <span className="name">{snapshot.name}</span>
            <span className="time">{time}</span>
          </button>}
      <span className="snapshot-menu" ref={box}>
        <button type="button" ref={button} className="snapshot-more" disabled={disabled} aria-haspopup="menu"
                aria-expanded={!!at} aria-label={t("app.snapshots.menu", { name: snapshot.name })}
                title={t("app.snapshots.menu", { name: snapshot.name })} onClick={(e) => { toggle(e); }}>
          <MoreHorizontal size={14} strokeWidth={1.8} />
        </button>
        {at && createPortal(
          <div ref={menu} className="context-menu module-menu" role="menu" style={{ position: "fixed", left: at.x, top: at.y }}
               onKeyDown={(e) => {
                 menuKeys(e);
                 if (e.key !== "Escape") return;
                 e.stopPropagation();
                 close();
                 button.current?.focus();
               }}>
            <div className="menu-label">{snapshot.name}</div>
            {item("restore", t("app.snapshots.restore"), () => onRestore(snapshot))}
            {item("rename", t("app.snapshots.rename"), () => setRenaming(true))}
            <div className="menu-sep" />
            {item("delete", t("app.snapshots.delete"), () => onDelete(snapshot))}
          </div>, document.body)}
      </span>
    </li>
  );
}

export function SnapshotList({ snapshots, taking, comparedId, disabled, ...actions }: {
  snapshots: readonly PhotoSnapshot[];   // newest first
  taking: boolean;                       // one is being taken: a row holds its place
  comparedId: number | null;
  disabled: boolean;
} & SnapshotActions) {
  const [open, setOpen] = useState(true);
  if (!snapshots.length && !taking) return null;
  return (
    <div className="snapshots">
      <GroupHeading label={t("app.snapshots.title")} open={open} onToggle={() => setOpen((o) => !o)}
                    count={snapshots.length} />
      {open && (
        <ul className="snapshot-list">
          {taking && <li className="pending" aria-busy="true"><span className="name">{t("app.snapshots.taking")}</span></li>}
          {snapshots.map((s) => (
            <SnapshotRow key={s.id} snapshot={s} compared={s.id === comparedId} disabled={disabled} {...actions} />
          ))}
        </ul>
      )}
    </div>
  );
}
