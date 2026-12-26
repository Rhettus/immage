// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What the Folders list takes from the Library Index, with no React: which folders it lists, what a row's
// icon says, and the photo counts and folders catalog_tree_children answers, kept per source and merged as
// scan ticks arrive. Tested under Node (verify/folder-tree.test.mjs).
import type { SourceStatus, TreeNode, TreeReply } from "./bindings";
import { folderCatalog, isAccelerator, pathWithin, sourceRoot, sourceState, type Ended, type Jobs, type SourceState } from "./catalogModel";

/** The key of a source's folder: stable across a remount, which changes the mount path and not the source or rel. */
export const treeKey = (sourceId: number, rel: string) => `src:${sourceId}:${rel}`;

export function parseKey(key: string): { sourceId: number; rel: string } | null {
  const m = /^src:(\d+):([\s\S]*)$/.exec(key);
  return m ? { sourceId: Number(m[1]), rel: m[2] } : null;
}

/** What is known of one source's folders. */
export interface SourceTree {
  generation: number | null;
  root: TreeNode | null;
  /** children by parent rel ("" is the source root), each in the backend's order */
  kids: Map<string, TreeNode[]>;
}

export const emptyTree = (): SourceTree => ({ generation: null, root: null, kids: new Map() });

/** The parents to ask about: the root (for its chevron and count) and every open folder of this source. */
export function parentsToAsk(sourceId: number, expanded: ReadonlySet<string>): string[] {
  const out = [""];
  for (const k of expanded) {
    const p = parseKey(k);
    if (p && p.sourceId === sourceId && p.rel !== "") out.push(p.rel);
  }
  return out;
}

/** Folds a reply in: an unchanged reply keeps everything; otherwise each asked parent's children are replaced. */
export function applyReply(prev: SourceTree | undefined, asked: readonly string[], reply: TreeReply): SourceTree {
  const base = prev ?? emptyTree();
  if (reply.unchanged) return base;
  const kids = new Map(base.kids);
  for (const p of asked) kids.set(p, []);
  const by = new Map<string, TreeNode[]>();
  for (const n of reply.nodes) {
    const list = by.get(n.parent) ?? [];
    list.push(n);
    by.set(n.parent, list);
  }
  for (const [p, list] of by) kids.set(p, list);
  return { generation: reply.generation, root: reply.root, kids };
}

/** A folder's absolute path from its source's root, as the grid opens it. */
export function folderPath(root: string, rel: string): string {
  if (!rel) return root;
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root.endsWith("/") || root.endsWith("\\") ? root : root + sep}${sep === "\\" ? rel.replaceAll("/", "\\") : rel}`;
}

/** The rel of `path` under a source's root, or null when it is not inside it. */
export function relUnder(root: string, path: string): string | null {
  const norm = (p: string) => (p.length > 1 ? p.replace(/[\\/]+$/, "") : p).replaceAll("\\", "/");
  const r = norm(root), p = norm(path);
  if (p === r) return "";
  return p.startsWith(r.endsWith("/") ? r : r + "/") ? p.slice(r.endsWith("/") ? r.length : r.length + 1) : null;
}

/** The folder `path` as a source's index knows it, or null before it is known (or when the index has no such folder). */
export function nodeAt(tree: SourceTree | undefined, rel: string): TreeNode | null {
  if (!tree) return null;
  if (rel === "") return tree.root;
  const cut = rel.lastIndexOf("/");
  return tree.kids.get(cut < 0 ? "" : rel.slice(0, cut))?.find((n) => n.rel === rel) ?? null;
}

/** The folders the index must be asked about for these rows: each open folder, and the parent of a listed folder inside a source. */
export function keysFor(listed: readonly string[], open: Iterable<string>, sources: readonly SourceStatus[]): Set<string> {
  const out = new Set<string>();
  const add = (path: string, parent: boolean) => {
    const hit = folderCatalog(path, sources);
    if (hit.kind === "none") return;
    const rel = relUnder(sourceRoot(hit.source), path) ?? "";
    out.add(treeKey(hit.source.source.id, parent ? rel.split("/").slice(0, -1).join("/") : rel));
  };
  for (const p of listed) add(p, true);
  for (const p of open) add(p, false);
  return out;
}

/**
 * The folders at the top of the Folders list: the ones the user added, then every indexed folder not already
 * inside one of them (the Accelerator's folder comes that way). `indexOnly` lists the indexed folders alone.
 */
export function listedFolders(folders: readonly string[], sources: readonly SourceStatus[], indexOnly: boolean): string[] {
  const roots = [...sources].sort((a, b) => Number(isAccelerator(b)) - Number(isAccelerator(a))).map(sourceRoot).filter((r) => r !== "");
  if (!indexOnly) return [...folders, ...roots.filter((r) => !folders.some((f) => pathWithin(r, f)))];
  // keep the same order as All folders: folders already in the list keep their position, others follow
  const slot = (r: string) => {
    const i = folders.findIndex((f) => pathWithin(r, f));
    return i === -1 ? folders.length : i;
  };
  return [...roots].sort((a, b) => slot(a) - slot(b));
}

/** What a row says about the Library Index: its icon, or that the folder can be added, or nothing. */
export type RowIndex =
  | { kind: "in"; source: SourceStatus; state: SourceState; accelerator: boolean }
  | { kind: "add" }
  /** partly indexed: folders inside it are. `state` is what they need said; `accelerator`: the Accelerator has them
   *  all; `whole`: it can be indexed as one folder in their place (not around the Accelerator's) */
  | { kind: "holds"; inside: SourceStatus[]; state: "online" | "indexing" | "attention" | "offline"; accelerator: boolean; whole: boolean }
  /** inside an indexed folder shown above it: inherits its icon, keeps the parent's menu actions on the root */
  | { kind: "under"; source: SourceStatus; state: SourceState; accelerator: boolean };

export function rowIndex(path: string, listed: boolean, sources: readonly SourceStatus[], jobs: Record<number, Jobs>, ended: Record<number, Ended> = {}): RowIndex {
  const hit = folderCatalog(path, sources);
  if (hit.kind === "root" || hit.kind === "inside") {
    const kind = hit.kind === "root" || listed ? "in" : "under";
    return { kind, source: hit.source, state: sourceState(hit.source, jobs[hit.source.source.id], ended[hit.source.source.id]), accelerator: isAccelerator(hit.source) };
  }
  const inside = sources.filter((s) => { const r = sourceRoot(s); return r !== "" && pathWithin(r, path); });
  if (!inside.length) return { kind: "add" };
  const states = inside.map((s) => sourceState(s, jobs[s.source.id], ended[s.source.id]));
  return {
    kind: "holds", inside, accelerator: inside.every(isAccelerator), whole: !inside.some(isAccelerator),
    state: states.includes("indexing") ? "indexing" : states.includes("attention") ? "attention" : states.every((s) => s === "offline") ? "offline" : "online",
  };
}

/**
 * Calls `fn` at most once in `ms`: the first call at once, the last one after the wait if more came
 * in meanwhile. The clock and timers are passed in so a test runs without waiting.
 */
export function throttle(fn: () => void, ms: number, clock: { now(): number; later(f: () => void, ms: number): unknown; cancel(h: unknown): void }) {
  let last = -Infinity;
  let pending: unknown = null;
  const run = () => { pending = null; last = clock.now(); fn(); };
  const call = () => {
    const wait = last + ms - clock.now();
    if (wait <= 0) { if (pending !== null) { clock.cancel(pending); pending = null; } run(); return; }
    if (pending === null) pending = clock.later(run, wait);
  };
  call.cancel = () => { if (pending !== null) clock.cancel(pending); pending = null; };
  return call;
}
