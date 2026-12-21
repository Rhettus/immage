// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What the title strip and the window's own title say about where you are:
// the open photo in Edit, the folder (or the Immich search) in the grid.
// Pure, so verify/window-title.test.mjs checks it without a page.

export interface TitleInput {
  grid: boolean;
  folder: string | null;
  /** the open photo's path */
  photo: string | null;
  immich: boolean;
  /** the photos the grid lists */
  count: number;
}

export interface TitleParts {
  /** the name: a photo's file name, a folder's full path, or the search */
  main: string;
  /** dimmed after it: the photo's folder, or the photo count */
  sub: string | null;
  /** main is a path: when space is short its start gives way, so the folder's own name stays */
  isPath: boolean;
  /** the full path, shown on hover */
  path: string | null;
}

export const baseName = (path: string): string => {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return cut >= 0 ? trimmed.slice(cut + 1) || trimmed : trimmed;
};
const dirName = (path: string): string => {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : path;
};

/** null when there is nothing to name: the strip says Immage alone */
export function titleParts(s: TitleInput, words: { photos(n: number): string; immich: string }): TitleParts | null {
  if (!s.grid && s.photo) return { main: baseName(s.photo), sub: dirName(s.photo), path: s.photo, isPath: false };
  if (s.immich) return { main: words.immich, sub: words.photos(s.count), path: null, isPath: false };
  if (s.folder) return { main: s.folder.replace(/(.)[\\/]+$/, "$1"), sub: words.photos(s.count), path: s.folder, isPath: true };
  return null;
}

/** the native window title: the taskbar, the window switcher, and macOS, which has no strip */
export const windowTitle = (p: TitleParts | null): string => (p ? `${p.isPath ? baseName(p.main) : p.main} — Immage` : "Immage");
