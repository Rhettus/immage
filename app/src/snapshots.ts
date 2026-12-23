// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The History panel's snapshots, per photo, newest first. The engine holds each one's edit in a hidden library row
// (`snap`, the image to render for a comparison) until Immage closes and knows it by `id` only: the names live here,
// and nothing is ever written to the sidecar.
export type PhotoSnapshot = { id: number; snap: number; name: string; time: number };
export type Snapshots = ReadonlyMap<number, readonly PhotoSnapshot[]>;

// the engine refuses more (session.c, _SNAPSHOTS_PER_PHOTO)
export const MAX_SNAPSHOTS = 10;

const none: readonly PhotoSnapshot[] = [];
export const snapshotsOf = (all: Snapshots, imgid: number): readonly PhotoSnapshot[] => all.get(imgid) ?? none;

const withList = (all: Snapshots, imgid: number, list: readonly PhotoSnapshot[]): Snapshots => {
  const next = new Map(all);
  if (list.length) next.set(imgid, list);
  else next.delete(imgid);
  return next;
};

// two snapshots taken at the same History step are told apart by a number
export function uniqueName(list: readonly PhotoSnapshot[], name: string): string {
  const taken = new Set(list.map((s) => s.name));
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name} ${n}`)) n++;
  return `${name} ${n}`;
}

export function addSnapshot(all: Snapshots, imgid: number, taken: PhotoSnapshot): Snapshots {
  const list = snapshotsOf(all, imgid);
  return withList(all, imgid, [{ ...taken, name: uniqueName(list, taken.name) }, ...list].slice(0, MAX_SNAPSHOTS));
}

// an empty name keeps the old one
export function renameSnapshot(all: Snapshots, imgid: number, id: number, name: string): Snapshots {
  const to = name.trim();
  if (!to) return all;
  return withList(all, imgid, snapshotsOf(all, imgid).map((s) => (s.id === id ? { ...s, name: to } : s)));
}

export const removeSnapshot = (all: Snapshots, imgid: number, id: number): Snapshots =>
  withList(all, imgid, snapshotsOf(all, imgid).filter((s) => s.id !== id));

// only those the engine still holds: it drops a photo's when the photo leaves the library (remove, move, rename).
// `known` is what was listed when the engine was asked, so one taken meanwhile is not dropped
export function keepSnapshots(all: Snapshots, imgid: number, known: readonly number[], held: readonly number[]): Snapshots {
  const list = snapshotsOf(all, imgid);
  const next = list.filter((s) => held.includes(s.id) || !known.includes(s.id));
  return next.length === list.length ? all : withList(all, imgid, next);
}
