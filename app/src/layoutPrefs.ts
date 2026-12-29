// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { type Volume } from "./FolderTree";
import { settings } from "./settings";

// the folders added to the library panel, and the folder and image open
// last, with its version, whether the grid was showing, and the folders
// read last, newest first; remembered between launches
export type Library = { folders: string[]; current: string | null; image: string | null; expanded: string[];
                 hidden: string[]; sampled?: boolean; version?: number; grid?: boolean; searching?: boolean; recent?: string[];
                 volumes?: Record<string, Volume>; foldedVolumes?: string[]; hostNames?: Record<string, string>;
                 indexOnly?: boolean };
export function loadLibrary(): Library {
  try {
    return { folders: [], current: null, image: null, expanded: [], hidden: [],
             ...JSON.parse(settings.get("immage.library") ?? "{}") };
  } catch {
    return { folders: [], current: null, image: null, expanded: [], hidden: [] };
  }
}

export function saveLibrary(change: Partial<Library>) {
  try { settings.set("immage.library", JSON.stringify({ ...loadLibrary(), ...change })); }
  catch { /* not kept */ }
}

const GRID_POSITION = "immage.library.position";
export type GridPosition = { key: string; top: number; photo: string; offset: number };

export function loadGridPosition(): GridPosition | null {
  try {
    const value = JSON.parse(settings.get(GRID_POSITION) ?? "null");
    return value && typeof value.key === "string" && typeof value.photo === "string" &&
      Number.isFinite(value.top) && value.top >= 0 && Number.isFinite(value.offset) ? value : null;
  } catch { return null; }
}

export function saveGridPosition(position: GridPosition) {
  settings.set(GRID_POSITION, JSON.stringify(position));
}

// which panels show, and how big; remembered between launches. storage can
// be unavailable, so it is only ever a convenience
export type PanelKey = "left" | "strip" | "right" | "find";
export type Layout = { left: boolean; strip: boolean; right: boolean; find: boolean;
                leftWidth: number; rightWidth: number; stripHeight: number };
export const DEFAULT_LAYOUT: Layout = { left: true, strip: true, right: true, find: true,
                                 leftWidth: 300, rightWidth: 360, stripHeight: 150 };
export function loadLayout(): Layout {
  try {
    const { findWidth: _oldFindWidth, ...saved } = JSON.parse(settings.get("immage.layout") ?? "{}") ?? {};
    const layout = { ...DEFAULT_LAYOUT, ...saved };
    return { ...layout, find: saved.find ?? layout.right };
  } catch {
    return DEFAULT_LAYOUT;
  }
}
export function saveLayout(l: Layout) {
  try { settings.set("immage.layout", JSON.stringify(l)); } catch { /* not kept */ }
}

// the sections folded shut, "<panel id>/<section title>", kept between sessions
export const CLOSED_SECTIONS_KEY = "immage.sections.closed";
export function loadClosedSections(): Set<string> {
  try { return new Set(JSON.parse(settings.get(CLOSED_SECTIONS_KEY) ?? "[]")); } catch { return new Set(); }
}
// read again before writing: every card keeps its own copy
export function toggleClosedSection(key: string): Set<string> {
  const closed = loadClosedSections();
  if (!closed.delete(key)) closed.add(key);
  try { settings.set(CLOSED_SECTIONS_KEY, JSON.stringify([...closed])); } catch { /* not kept */ }
  return closed;
}
