// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the library panel's folders as a tree, as Lightroom's: each folder added
// opens into its subfolders, read from disk when first opened and again
// whenever it is reopened, so folders made since (by an import) show.
// folding the whole card away and back reads nothing again (`held`).
// with folders on more than one drive, each drive is a heading over its
// folders, so a 2026 on the Mac and a 2026 on a NAS are told apart
import { useCallback, useEffect, useRef, useState } from "react";
import { RemoveButton } from "./RemoveButton";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { commands, type SubFolder, type Volume } from "./commands";
import type { CullUnfinished } from "./bindings";
import { cullState, useUnfinished } from "./cullStore";
import { ringOf, unfinishedRings, unfinishedState } from "./cullModel";
import { unfinishedText } from "./CullUnfinishedList";
import { FILE_MANAGER } from "./ExportDialog";
import { useMenuClose } from "./FileMenu";
import { NameEdit } from "./MasksPanel";
import { baseName, within } from "./paths";
import { pressPhoto, usePhotoDrag } from "./photoDrag";
import { formatNumber, t } from "./i18n";
import { IndexMenuItems, type FolderIndex } from "./FolderMenu";

// whole up to 99,999, compact above it (the tooltip has the whole number)
const countShown = (n: number) => formatNumber(n, n > 99_999 ? { notation: "compact", maximumFractionDigits: 1 } : undefined);

// the drive a folder is on (folder_volumes, volumes.rs)
export type { Volume };

// subfolders as last read, by folder, each with the `refresh` it was read at.
// the card's fold unmounts the tree, so its parent keeps them
export type HeldFolders = Map<string, { refresh: number; list: SubFolder[] }>;

/** The folder an unfolding card shows: the open photo's when it is inside the folder shown, else the folder shown. */
export const unfoldTarget = (current: string | null, photo: string | null): string | null =>
  photo && (!current || within(photo, current)) ? photo : current;

// points right, and turns down when what it opens opens
const chevron = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6"
       strokeLinecap="round" strokeLinejoin="round"><path d="m9 5 7 7-7 7" /></svg>
);

export function FolderTree({ roots, volumes, hostNames, folded, current, photo, expanded, hidden, refresh, held, revealKey = 0, icon, driveIcon, networkIcon, index,
                             onToggle, onFold, onOpen, onRemove, onRemoveDrive, onDropFolder, transfer, onRenameHost, onError, onStats, offlineOpens }: {
  roots: string[];
  volumes: Map<string, Volume>;        // by root
  hostNames: Record<string, string>;   // the user's names for servers, by host
  folded: Set<string>;                 // drive headings closed, by mount
  current: string | null;
  photo: string | null;                // the open photo's folder: scrolled to, and marked when not `current`
  expanded: Set<string>;
  hidden: Set<string>;                 // subfolders taken off the tree
  refresh: number;                     // bumped to read every open folder again
  held: HeldFolders;                   // kept by the parent while the card is folded
  revealKey?: number;
  icon: React.ReactNode;
  driveIcon: React.ReactNode;
  networkIcon: React.ReactNode;
  /** the Library Index's icon, count and menu entries of a folder (catalogUi.tsx) */
  index: FolderIndex;
  onToggle: (path: string) => void;
  onFold: (mount: string) => void;
  onOpen: (path: string) => void;
  onRemove: (path: string) => void;
  onRemoveDrive: (roots: string[]) => void;
  onDropFolder: (source: string, dest: string, copy: boolean) => void;
  transfer: { source: string; target: string } | null;
  onRenameHost: (host: string, name: string) => void;  // "" goes back to the host
  onError: (message: string) => void;
  onStats: (path: string) => void;
  /** Statistics is showing: a folder whose drive is away opens too, as its numbers are on this computer */
  offlineOpens: boolean;
}) {
  // folders whose own cull is not applied yet wear a ring
  const rings = unfinishedRings(useUnfinished());
  const [editingHost, setEditingHost] = useState<string | null>(null);
  const [removeDrive, setRemoveDrive] = useState<{ name: string; roots: string[] } | null>(null);
  const [children, setChildren] = useState<Map<string, SubFolder[]>>(() => new Map([...held].map(([p, h]) => [p, h.list])));
  // a folder's right-click menu, and the folder a new subfolder is being
  // named in (its row, first among the subfolders, until Enter or Esc)
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; listed: boolean; offline: boolean } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [creating, setCreating] = useState<string | null>(null);
  const creatingRef = useRef<string | null>(null);
  const [made, setMade] = useState(0);   // bumped to read the open folders again after one is made
  const newFolder = (parent: string) => {
    if (!expanded.has(parent)) onToggle(parent);
    creatingRef.current = parent;
    setCreating(parent);
  };
  // Enter and the blur that follows it both end the edit: the first one counts
  const named = (name: string | null) => {
    const parent = creatingRef.current;
    creatingRef.current = null;
    setCreating(null);
    if (!parent || !name) return;
    commands.createFolder(parent, name).then(() => setMade((n) => n + 1), (e) => onError(`New Folder: ${e}`));
  };
  // a photo dragged over a folder (photoDrag.ts): the folder takes the drop,
  // and one that is shut opens after a moment's rest on it, so its
  // subfolders can take it instead. the photos' own folder opens too: it
  // refuses the drop, but its subfolders take it
  const drag = usePhotoDrag();
  const opens = useRef(new Map<string, boolean>());
  const toggle = useRef(onToggle);
  toggle.current = onToggle;
  const rest = drag?.rest ?? null;
  useEffect(() => {
    if (!rest || expanded.has(rest) || !opens.current.get(rest)) return;
    const t = window.setTimeout(() => toggle.current(rest), 500);
    return () => window.clearTimeout(t);
  }, [rest, expanded]);
  // the open folders' subfolders, read when a folder opens or on refresh.
  // a tree mounted again as its card unfolds reads only what it does not hold.
  // an empty list is read again: a drive that did not answer gives one too
  const mounted = useRef(false);
  useEffect(() => {
    let stale = false;
    const unfolding = !mounted.current;
    mounted.current = true;
    // Publish each folder as it arrives: a slow or unavailable drive must
    // not hold back the children of another folder the user just expanded.
    for (const p of expanded) {
      if (index.kids(p) !== null) continue;
      const kept = held.get(p);
      if (unfolding && kept?.refresh === refresh && kept.list.length > 0) continue;
      held.delete(p);   // folded before the answer: read at the next unfold
      void commands.listSubfolders(p).then((list) => {
        if (stale) return;
        held.set(p, { refresh, list });
        setChildren((old) => {
          const next = new Map(old);
          next.set(p, list);
          return next;
        });
      }).catch(() => { /* keep prior children; reopening or refresh retries */ });
    }
    return () => { stale = true; };
  }, [expanded, refresh, made]);

  // the photo's folder or current reveal target is scrolled to once per trigger key.
  // as the card unfolds only one is: the folder shown, or the photo's inside it.
  // not before the card is at its height (Collapse's 0.22 s), or the list stops short
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(true), 300);
    return () => window.clearTimeout(t);
  }, []);
  const first = useRef(unfoldTarget(current, photo)).current;
  const revealedPhoto = useRef<string | null>(photo === first ? null : `${revealKey}:${photo}`);
  const revealedCurrent = useRef<string | null>(current === first ? null : `${revealKey}:${current}`);
  const revealPhoto = (el: HTMLDivElement | null) => {
    if (!el || !settled) return;
    const key = `${revealKey}:${photo}`;
    if (revealedPhoto.current === key) return;
    revealedPhoto.current = key;
    el.scrollIntoView({ block: "nearest" });
  };
  const revealCurrent = (el: HTMLDivElement | null) => {
    if (!el || !settled) return;
    const key = `${revealKey}:${current}`;
    if (revealedCurrent.current === key) return;
    revealedCurrent.current = key;
    el.scrollIntoView({ block: "nearest" });
  };

  const row = (path: string, name: string, depth: number, hasChildren: boolean, offline = false, listed = false): React.ReactNode => {
    const open = expanded.has(path);
    const kids = open ? (index.kids(path) ?? children.get(path))?.filter((k) => !hidden.has(k.path)) : undefined;
    const indexed = index.row(path, listed);
    const photos = index.count(path);
    const holdsPhoto = path === photo && path !== current;
    const cull = ringOf(rings, path);
    const busy = transfer && [transfer.source, transfer.target].some((root) => within(path, root));
    opens.current.set(path, hasChildren && !offline && !busy);
    // the photos' own folder, or a drive not answering, takes no drop
    const refuse = offline || busy || (drag !== null && drag.from.length === 1 && drag.from[0] === path);
    const target = drag !== null && drag.over === path;
    return (
      <li key={path}>
        <div className={`folder-row${path === current ? " active" : ""}${holdsPhoto ? " has-photo" : ""}${offline ? " offline" : ""}`
                        + `${target ? ` drop-into${drag.copy ? " copy" : ""}` : ""}`}
             data-folder-path={path} data-folder-refuse={refuse ? "1" : undefined}
             title={busy ? t("dialogs.folderMove.busy") : offline ? t("library.folders.pathOffline", { path }) : path}
             ref={path === photo ? revealPhoto : (path === current && (revealKey > 0 || path === first) ? revealCurrent : undefined)}
             style={{ paddingLeft: 8 + depth * 14 }} onClick={(e) => {
               if (busy) return;
               const away = offlineOpens ? null : index.away(path);
               if (away) index.show(away, e.currentTarget.getBoundingClientRect());
               else onOpen(path);
             }}
             onPointerDown={(e) => {
               if (offline || transfer || (e.target as Element).closest("button, input")) return;
               pressPhoto(e, { folder: { path, name }, count: () => 1, from: () => [path],
                 drop: (dest, copy) => onDropFolder(path, dest, copy) });
             }}
             onContextMenu={(e) => {
               e.preventDefault();
               e.stopPropagation();
               setMenu({ x: e.clientX, y: e.clientY, path, listed, offline });
             }}>
          <button className={`twisty${open ? " open" : ""}${hasChildren ? "" : " none"}`} tabIndex={-1}
                  onClick={(e) => { e.stopPropagation(); if (hasChildren) onToggle(path); }}>
            {chevron}
          </button>
          {index.icon(indexed, name, path, offline || !!busy, icon)}
          <span className="name">{name}</span>
          {holdsPhoto && <span className="photo-dot" title={t("library.folders.openPhoto")} />}
          {cull && <CullRing cull={cull} />}
          {photos !== null && <span className="idx-count" title={t("catalog.tree.photos", { n: photos, count: formatNumber(photos) })}>{countShown(photos)}</span>}
        </div>
        {(creating === path || (kids && kids.length > 0)) && (
          <ul>
            {creating === path && (
              <li>
                <div className="folder-row" style={{ paddingLeft: 8 + (depth + 1) * 14 }}>
                  <span className="twisty none">{chevron}</span>
                  {icon}<NameEdit shown={t("library.folders.newFolder")} onDone={named} />
                </div>
              </li>
            )}
            {kids?.map((k) => row(k.path, k.name, depth + 1, k.has_children, offline))}
          </ul>
        )}
      </li>
    );
  };

  // a root's twisty shows until it is known to have no subfolders
  const rootRow = (r: string, depth: number) =>
    row(r, baseName(r), depth, (index.kids(r) ?? children.get(r))?.length !== 0, volumes.get(r)?.online === false || index.away(r) !== null, true);

  // drives in the order their first folder was added
  const drives = new Map<string, string[]>();
  for (const r of roots) {
    const mount = volumes.get(r)?.mount ?? "";
    drives.set(mount, [...(drives.get(mount) ?? []), r]);
  }
  const folderMenu = menu && (
    <FolderMenu {...menu} index={index} onClose={closeMenu}
                onNew={() => newFolder(menu.path)} onCull={() => window.dispatchEvent(new CustomEvent("auto-cull-open", { detail: { preset: "both", folder: menu.path } }))}
                onStats={() => onStats(menu.path)} onRemove={() => onRemove(menu.path)} />
  );
  if (drives.size < 2) return <>
    <ul className="folders">{roots.map((r) => rootRow(r, 0))}</ul>
    {folderMenu}
  </>;
  return (<>
    <ul className="folders">
      {[...drives].map(([mount, list]) => {
        const v = volumes.get(list[0]);
        const open = !folded.has(mount);
        // a share mounted by its address shows it, unless the user named it
        const host = v?.host ? hostNames[v.host] || v.host : null;
        return (
          <li key={`drive:${mount}`}>
            <div className="folder-volume" title={v?.host ? `${mount}\n${t("fields.drive.onHost", { host })}${host !== v.host ? ` (${v.host})` : ""}` : mount}
                 onClick={() => onFold(mount)}>
              <span className={`twisty${open ? " open" : ""}`}>{chevron}</span>
              {v?.network ? networkIcon : driveIcon}
              <span className="name">{v?.name || mount}</span>
              {v?.host && (editingHost === mount
                ? <NameEdit shown={host!} onDone={(to) => {
                    setEditingHost(null);
                    if (to !== null && to !== host) onRenameHost(v.host!, to === v.host ? "" : to);
                  }} />
                : <span className="host" title={t("library.folders.renameHost")}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => { e.stopPropagation(); setEditingHost(mount); }}>{host}</span>)}
              <span className={`drive-dot${v?.online === false ? " off" : ""}`}
                    title={v?.online === false ? t("library.folders.offline") : t("library.folders.connected")} />
              {mount && <RemoveButton className="remove" label={t("library.folders.removeDriveFromList")}
                      onClick={() => setRemoveDrive({ name: v?.name || mount, roots: list })} />}
            </div>
            {open && <ul>{list.map((r) => rootRow(r, 1))}</ul>}
          </li>
        );
      })}
    </ul>
    {folderMenu}
    {removeDrive && <RemoveDriveDialog name={removeDrive.name}
      indexed={removeDrive.roots.some((r) => { const i = index.row(r, false); return (i.kind === "in" || i.kind === "holds") && !i.accelerator; })}
      onClose={() => setRemoveDrive(null)}
      onConfirm={() => { setRemoveDrive(null); onRemoveDrive(removeDrive.roots); }} />}
  </>);
}

// how far the folder's cull got; only a mark, the row's own click opens the folder
function CullRing({ cull }: { cull: CullUnfinished }) {
  const { state, share } = unfinishedState(cull);
  const label = t("cull.left.ring", { status: unfinishedText(cull) });
  return <span className={`cull-ring${state === "ready" ? " ready" : ""}`} role="img" aria-label={label} title={label}
               style={{ "--p": Math.round(100 * (share ?? 0)) } as React.CSSProperties} />;
}

function RemoveDriveDialog({ name, indexed, onClose, onConfirm }: {
  name: string; indexed: boolean; onClose: () => void; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    cancel.current?.focus();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="modal remove-drive-dialog"
    aria-labelledby="remove-drive-title" aria-describedby="remove-drive-message"
    onKeyDown={(e) => e.stopPropagation()}
    onCancel={(e) => { e.preventDefault(); onClose(); }}>
    <div className="modal-head"><h2 id="remove-drive-title">{t("library.folders.removeDriveFromList")}</h2></div>
    <div className="modal-body"><p id="remove-drive-message">{t("library.folders.removeDriveConfirm", { name })}{indexed ? " " + t("catalog.remove.drive") : ""}</p></div>
    <div className="modal-foot">
      <button ref={cancel} className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button className="btn primary" onClick={onConfirm}>{t("library.folders.removeFromList")}</button>
    </div>
  </dialog>;
}

// a folder's right-click menu: a new subfolder in it, the folder in the
// file manager, and taking it off the list
function FolderMenu({ x, y, path, listed, offline, index, onNew, onCull, onStats, onRemove, onClose }: {
  x: number; y: number; path: string; listed: boolean; offline: boolean; index: FolderIndex;
  onNew: () => void; onCull: () => void; onStats: () => void; onRemove: () => void; onClose: () => void;
}) {
  const ref = useMenuClose(onClose);
  const left = Math.min(x, window.innerWidth - 230), top = Math.min(y, window.innerHeight - 270);
  const why = offline ? t("library.folders.notConnected") : undefined;
  // one cull at a time: the menu is built when it opens, so this is current then
  const culling = cullState().running;
  return (
    <div ref={ref} className="context-menu" style={{ left, top }}>
      <button disabled={offline} title={why} onClick={() => { onClose(); onNew(); }}>{t("library.folders.newFolderMenu")}</button>
      <button disabled={offline || culling} title={why ?? (culling ? t("library.folders.cullRunning") : undefined)}
              onClick={() => { onClose(); onCull(); }}>{t("library.folders.autoCullMenu")}</button>
      <button onClick={() => { onClose(); onStats(); }}>{t("catalog.folder.stats")}</button>
      <div className="menu-sep" />
      <IndexMenuItems path={path} listed={listed} offline={offline} x={x} y={y} index={index} go={(f) => () => { onClose(); f(); }} />
      <button disabled={offline} title={why}
              onClick={() => { onClose(); void revealItemInDir(path).catch(() => {}); }}>{t("library.menu.showIn", { manager: FILE_MANAGER })}</button>
      <div className="menu-sep" />
      <button onClick={() => { onClose(); onRemove(); }}>{t("library.folders.removeFromList")}</button>
    </div>
  );
}
