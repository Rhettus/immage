// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Library Index's seam with the editor shell: one hook that gives App what the Folders list shows of
// the index (the folders to list, icons, counts), its popover and its one dialog, so App.tsx carries a few
// lines. The store (catalogStore.ts) holds the state; what a click does in the editor is passed in.
import { useCallback, useEffect, useMemo, useState } from "react";
import { t, formatNumber } from "./i18n";
import { RemoveSourceDialog } from "./CatalogDialogs";
import { IndexIcon, IndexPopover, PartlyPopover } from "./IndexPopover";
import type { FolderIndex } from "./FolderMenu";
import { catalogSummary, folderCatalog, isAccelerator, sourceRoot, sourceState } from "./catalogModel";
import { folderPath, keysFor, listedFolders, nodeAt, relUnder, rowIndex } from "./catalogTree";
import { useCatalogTreeState, useCatalogTreeSync } from "./catalogTreeStore";
import { ReindexPrompt } from "./ReindexPrompt";
import { addToCatalog, dismissEnded, getCatalog, indexSource, pauseSource, refresh, reindexSource, removeFromCatalog, resumeSource, setExcluded, stopSource, useCatalog } from "./catalogStore";
import type { SectionStatusProps } from "./SectionStatus";
import type { SourceStatus } from "./bindings";
import { within } from "./paths";

/** The folded Folders card's header status: the indexing across all folders, and a warning if any needs attention. */
function headerStatus(...[sources, jobs, ended]: Parameters<typeof catalogSummary>): SectionStatusProps {
  const m = catalogSummary(sources, jobs, ended);
  const n = (x: number) => formatNumber(x);
  const text = m.state === "paused" ? t("catalog.sum.paused")
    : m.total === null ? t("catalog.sum.finding")
    : t("catalog.sum.indexing", { done: n(m.done), total: n(m.total) });
  const mid = m.state === "paused" ? text : m.total === null ? null : t("catalog.sum.count", { done: n(m.done), total: n(m.total) });
  const short = m.fraction === null ? null : t("catalog.sum.pct", { pct: Math.round(m.fraction * 100) });
  const warn = m.attention > 0 ? t("catalog.sum.attention") : null;
  const label = t("catalog.sum.fold", { what: [m.state === "idle" ? null : text, warn].filter(Boolean).join(". ") });
  return { kind: m.state, fraction: m.fraction, text, mid, short, label, warn };
}

/** Whether the folder is in the Library Index, as last answered (for a timer, outside a render). */
export const isIndexed = (path: string) => folderCatalog(path, getCatalog().sources).kind !== "none";

export function useCatalogUi(env: {
  /** the folders the user added, and the ones open in the list */
  folders: string[];
  expanded: ReadonlySet<string>;
  /** list only the folders in the index */
  indexOnly: boolean;
  /** the Folders card is open (the counts are only kept current while it is) */
  cardOpen: boolean;
  openFolder(path: string): void;
  /** puts a folder in the Folders list, so one taken out of the index stays listed */
  keepListed(path: string): void;
  /** takes a folder off the Folders list */
  unlist(path: string): void;
  onMessage(message: string): void;
}) {
  const cat = useCatalog();
  const { sources, jobs, ended } = cat;
  const { trees } = useCatalogTreeState();
  const [shown, setShown] = useState<{ id: number; at: DOMRect } | null>(null);
  const [partly, setPartly] = useState<{ path: string; offline: boolean; at: DOMRect } | null>(null);
  const [removing, setRemoving] = useState<{ source: SourceStatus; andList: boolean } | null>(null);
  const part = cat.status?.accelerator ?? null;
  const any = sources.length > 0;
  // the same array until the list itself changes: App reads the drives again for a new one
  const key = JSON.stringify(listedFolders(env.folders, sources, env.indexOnly && any));
  const roots = useMemo(() => JSON.parse(key) as string[], [key]);
  const pathKey = JSON.stringify([...new Set([...env.folders, ...sources.map(sourceRoot).filter((r) => r !== "")])]);
  const volumePaths = useMemo(() => JSON.parse(pathKey) as string[], [pathKey]);
  const keys = useMemo(() => keysFor(roots, env.expanded, sources), [roots, env.expanded, sources]);
  useCatalogTreeSync(env.cardOpen, sources, jobs, keys);
  const { onMessage } = env;
  useEffect(() => { if (cat.error) onMessage(t("catalog.error", { why: cat.error })); }, [cat.error, onMessage]);
  const run = (p: Promise<unknown>) => void p.catch((e) => onMessage(String(e instanceof Error ? e.message : e)));
  const close = useCallback(() => setShown(null), []);
  const closePartly = useCallback(() => setPartly(null), []);

  const index: FolderIndex = {
    row: (path, listed) => rowIndex(path, listed, sources, jobs, ended),
    count: (path) => {
      const hit = folderCatalog(path, sources);
      if (hit.kind === "none") return null;
      const s = hit.source, rel = relUnder(sourceRoot(s), path) ?? "";
      const node = nodeAt(trees.get(s.source.id), rel);
      return node ? node.subtree : rel === "" && s.source.photos > 0 ? s.source.photos : null;
    },
    kids: (path) => {
      const hit = folderCatalog(path, sources);
      if (hit.kind === "none" || hit.source.availability.state === "Online") return null;
      const root = sourceRoot(hit.source);
      return trees.get(hit.source.source.id)?.kids.get(relUnder(root, path) ?? "")
        ?.map((n) => ({ path: folderPath(root, n.rel), name: n.name, has_children: n.has_children })) ?? null;
    },
    icon: (row, name, path, offline, fallback) => (
      <IndexIcon row={row} path={path} name={name} offline={offline} accelerator={part} jobs={jobs} ended={ended} fallback={fallback}
                 onShow={index.show} onAdd={(at) => index.add(path, at)} onInside={(at) => setPartly({ path, offline, at })} />
    ),
    show: (source, at) => setShown({ id: source.source.id, at }),
    showInside: (path, at) => setPartly({ path, offline: false, at }),
    add: (path, at, whole = false) => {
      run(addToCatalog(path, whole).then((id) => {
        setShown({ id, at });
      }));
    },
    remove: (source) => setRemoving({ source, andList: false }),
    away: (path) => {
      const hit = folderCatalog(path, sources);
      return hit.kind !== "none" && !isAccelerator(hit.source) && sourceState(hit.source, jobs[hit.source.source.id]) === "offline" ? hit.source : null;
    },
    isExcluded: (path) => {
      const norm = path.replace(/[\\/]+$/, "") || path;
      return cat.settings.excluded.some((ex) => (ex.replace(/[\\/]+$/, "") || ex) === norm);
    },
    isAncestorExcluded: (path) => cat.settings.effective_excluded.some((ex) => within(path, ex)),
    isAcceleratorPath: (path) => {
      const hit = folderCatalog(path, sources);
      return hit.kind !== "none" && isAccelerator(hit.source);
    },
    setExcluded: (path, excluded) => run(setExcluded(path, excluded)),
  };

  const source = shown && sources.find((s) => s.source.id === shown.id);
  const id = shown?.id ?? 0;
  const parts = partly && rowIndex(partly.path, true, sources, jobs, ended);
  const overlays = <>
    <ReindexPrompt onMessage={onMessage} />
    {partly && parts?.kind === "holds" && <PartlyPopover key={partly.path} at={partly.at} path={partly.path} row={parts} jobs={jobs} ended={ended} accelerator={part} offline={partly.offline}
      onPick={(s, at) => { if (index.away(sourceRoot(s))) index.show(s, at); else env.openFolder(sourceRoot(s)); }}
      onWhole={() => index.add(partly.path, partly.at, true)} onClose={closePartly} />}
    {shown && source && <IndexPopover key={id} at={shown.at} source={source} jobs={jobs[id]} ended={ended[id]} accelerator={part}
      actions={{
        onPause: () => run(pauseSource(id)), onResume: () => run(resumeSource(id)), onStop: () => run(stopSource(id)),
        onRetry: () => run(indexSource(id)), onReindex: () => run(reindexSource(id)),
        onOpen: () => { dismissEnded(id); env.openFolder(sourceRoot(source)); },
      }}
      onCheck={() => run(refresh())} onRemove={() => index.remove(source)} onClose={close} />}
    {removing && <RemoveSourceDialog source={removing.source} andList={removing.andList} onClose={() => setRemoving(null)}
      onRemove={async (sid) => {
        const path = sourceRoot(removing.source);
        if (!removing.andList) env.keepListed(path);
        await removeFromCatalog(sid);
        if (removing.andList) env.unlist(path);
      }} />}
  </>;

  return {
    index, roots, overlays, loaded: cat.loaded,
    /** every folder added or indexed, whatever the list shows: the ones whose drives are asked about */
    volumePaths,
    /** how many folders and photos the index holds, or null while it holds none */
    totals: any ? { folders: sources.length, photos: sources.reduce((n, s) => n + s.source.photos, 0) } : null,
    status: headerStatus(sources, jobs, ended),
    /** takes an indexed folder off the list, after asking; false when the folder is not an indexed one */
    askUnlist(path: string): boolean {
      const hit = folderCatalog(path, sources);
      if (hit.kind !== "root") return false;
      // the Accelerator's folder stays listed while the Accelerator is on
      if (!isAccelerator(hit.source)) setRemoving({ source: hit.source, andList: true });
      else onMessage(t("catalog.accel.menuNote"));
      return true;
    },
    /** the folders of a drive taken off the list leave the index too */
    dropIndexed: (paths: readonly string[]) => {
      for (const s of sources) if (!isAccelerator(s) && paths.some((p) => within(sourceRoot(s), p))) run(removeFromCatalog(s.source.id));
    },
  };
}
