// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What the Folders list can do with the Library Index (catalogUi.tsx supplies it), and its entries in a
// folder's right-click menu.
import { t } from "./i18n";
import { baseName } from "./paths";
import type { RowIndex } from "./catalogTree";
import type { SubFolder } from "./commands";
import type { SourceStatus } from "./bindings";

export type FolderIndex = {
  /** what a row says; `listed`: the folder is at the top of the list */
  row(path: string, listed: boolean): RowIndex;
  /** photos in the folder and everything under it, as the index knows it, or null */
  count(path: string): number | null;
  /** the folders in it from the index, for a folder whose drive is away; null leaves them to the disk */
  kids(path: string): SubFolder[] | null;
  icon(row: RowIndex, name: string, path: string, offline: boolean, fallback: React.ReactNode): React.ReactNode;
  /** `whole`: the indexed folders inside it become part of it */
  add(path: string, at: DOMRect, whole?: boolean): void;
  /** the indexed folders inside a partly indexed one */
  showInside(path: string, at: DOMRect): void;
  show(source: SourceStatus, at: DOMRect): void;
  remove(source: SourceStatus): void;
  /** the indexed folder `path` is in, when its drive is away: a click says so, as it cannot open */
  away(path: string): SourceStatus | null;
  /** true when `path` itself is explicitly excluded from the Library Index */
  isExcluded(path: string): boolean;
  /** true when an ancestor of `path` (or hidden folder) excludes it */
  isAncestorExcluded(path: string): boolean;
  /** true when `path` belongs to the Immage Accelerator root */
  isAcceleratorPath(path: string): boolean;
  setExcluded(path: string, excluded: boolean): void;
};

export function IndexMenuItems({ path, listed, offline, x, y, index, go }: {
  path: string; listed: boolean; offline: boolean; x: number; y: number; index: FolderIndex; go(f: () => void): () => void;
}) {
  const row = index.row(path, listed);
  const at = () => new DOMRect(x, y, 0, 0);
  const accel = (row.kind === "in" && row.accelerator) || index.isAcceleratorPath(path);
  const excluded = index.isExcluded(path);
  const ancestorExcluded = !excluded && index.isAncestorExcluded(path);
  if (row.kind === "under") {
    if (accel || ancestorExcluded) return null;
    return <>
      {excluded
        ? <button onClick={go(() => index.setExcluded(path, false))}>{t("catalog.folder.include")}</button>
        : <button onClick={go(() => index.setExcluded(path, true))}>{t("catalog.folder.exclude")}</button>}
      <div className="menu-sep" />
    </>;
  }
  return <>
    {row.kind === "add" && !excluded && !ancestorExcluded && <button disabled={offline} title={offline ? t("library.folders.notConnected") : undefined}
                                   onClick={go(() => index.add(path, at()))}>{t("catalog.folder.add")}</button>}
    {row.kind === "holds" && <button onClick={go(() => index.showInside(path, at()))}>{t("catalog.folder.details")}</button>}
    {row.kind === "holds" && <button disabled={offline || !row.whole} title={offline ? t("library.folders.notConnected") : row.whole ? undefined : t("catalog.part.accel")}
                                     onClick={go(() => index.add(path, at(), true))}>{t("catalog.part.all", { name: baseName(path) })}</button>}
    {row.kind === "in" && <button onClick={go(() => index.show(row.source, at()))}>{t("catalog.folder.details")}</button>}
    {row.kind === "in" && !row.accelerator && <button onClick={go(() => index.remove(row.source))}>{t("catalog.folder.remove")}</button>}
    {!accel && excluded && <button onClick={go(() => index.setExcluded(path, false))}>{t("catalog.folder.include")}</button>}
    {!accel && !excluded && !ancestorExcluded && <button onClick={go(() => index.setExcluded(path, true))}>{t("catalog.folder.exclude")}</button>}
    <div className="menu-sep" />
  </>;
}
