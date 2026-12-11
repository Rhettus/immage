// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What the Catalog adds to folder menus. `FolderTools` is what a folder's menu can do with the Catalog
// (App supplies it); `CatalogFolderItems` are the Catalog entries of the Folders tree's menu; `FolderMenu`
// is the menu of a folder row of the Catalog tree, which cannot make or remove folders (the Catalog follows
// the disk) and says whose part the folder is. Cull reads the original files, so an offline catalog folder
// shows it disabled.
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { FILE_MANAGER } from "./ExportDialog";
import { useMenuClose } from "./FileMenu";
import { t } from "./i18n";
import { folderCatalog, isAccelerator } from "./catalogModel";
import type { SourceStatus } from "./bindings";

export type FolderTools = {
  sources: SourceStatus[];
  onCull(path: string): void;
  onAddToCatalog(path: string): void;
  /** brings the folder's row into view in the Catalog tree, opening what is above it (no folder is opened) */
  onShowInCatalog(source: SourceStatus, path: string): void;
  onRemoveFromCatalog(source: SourceStatus): void;
  /** whether the Folders list has a root above `path`, and brings its row into view */
  inFolders(path: string): boolean;
  onShowInFolders(path: string): void;
};

/** The Catalog entries of a Folders row's menu: add the folder, or find it in the Catalog, or take it out. */
export function CatalogFolderItems({ path, offline, tools, go }: { path: string; offline: boolean; tools: FolderTools; go(f: () => void): () => void }) {
  const here = folderCatalog(path, tools.sources);
  const why = offline ? t("library.folders.notConnected") : undefined;
  return <>
    {here.kind === "none" && <button disabled={offline} title={why} onClick={go(() => tools.onAddToCatalog(path))}>{t("catalog.folder.add")}</button>}
    {here.kind !== "none" && <button onClick={go(() => tools.onShowInCatalog(here.source, path))}>{t("catalog.tree.showInCatalog")}</button>}
    {here.kind === "root" && !isAccelerator(here.source) && <button onClick={go(() => tools.onRemoveFromCatalog(here.source))}>{t("catalog.folder.remove")}</button>}
    <div className="menu-sep" />
  </>;
}

export function CatalogFolderMenu({ x, y, path, offline, tools, source, onOpen, onClose }: {
  x: number; y: number; path: string; offline: boolean; tools: FolderTools; source: SourceStatus; onOpen(): void; onClose(): void;
}) {
  const ref = useMenuClose(onClose);
  const left = Math.min(x, window.innerWidth - 230), top = Math.min(y, window.innerHeight - 260);
  const why = offline ? t("library.folders.notConnected") : undefined;
  const go = (f: () => void) => () => { onClose(); f(); };
  return (
    <div ref={ref} className="context-menu cat-menu" style={{ left, top }} role="menu">
      <button role="menuitem" onClick={go(onOpen)}>{t("catalog.menu.open")}</button>
      <button role="menuitem" disabled={offline} title={why} onClick={go(() => tools.onCull(path))}>{t("catalog.folder.cull")}</button>
      <div className="menu-sep" />
      {tools.inFolders(path) && <button role="menuitem" onClick={go(() => tools.onShowInFolders(path))}>{t("catalog.tree.showInFolders")}</button>}
      <button role="menuitem" disabled={offline} title={why} onClick={go(() => void revealItemInDir(path).catch(() => {}))}>{t("library.menu.showIn", { manager: FILE_MANAGER })}</button>
      <button role="menuitem" onClick={go(() => void navigator.clipboard?.writeText(path).catch(() => {}))}>{t("catalog.tree.copyPath")}</button>
      <div className="menu-sep" />
      <button role="menuitem" disabled>{t("catalog.tree.partOf", { source: source.source.name })}</button>
    </div>
  );
}
