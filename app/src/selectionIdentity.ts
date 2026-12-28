// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A photo's id belongs to one listing: a refresh, a lazy import or a rename can
// hand the same photo another id. The selection and the pick anchor follow the
// photo by its identity (path and version) so the grid cursor stays on it.

type Listed = { imgid: number; path: string; version?: number };

export const photoKey = (photo: { path: string; version?: number }) => `${photo.version ?? 0}\0${photo.path}`;

export type Followed = { keys: Map<number, string>; wanted: Map<string, number>; anchorKey: string | null };

export const NO_FOLLOW: Followed = { keys: new Map(), wanted: new Map(), anchorKey: null };

// Cache imgid -> Listed per `shown` array reference so selection changes
// (arrow-key stepping, clicking) resolve in O(|selection|) instead of scanning
// all of `shown` and building a path-key Map on every step.
const idIndexCache = new WeakMap<readonly Listed[], Map<number, Listed>>();
function idIndexOf(shown: readonly Listed[]): Map<number, Listed> {
  let map = idIndexCache.get(shown);
  if (!map) {
    map = new Map();
    for (let i = 0; i < shown.length; i++) map.set(shown[i].imgid, shown[i]);
    idIndexCache.set(shown, map);
  }
  return map;
}

// `wanted` holds identities a rename moved the selection to, with the time
// they stop being waited for, in case the listing has not reached them yet
export function followSelection(
  shown: readonly Listed[], selection: ReadonlySet<number>, anchor: number | null, followed: Followed, now: number,
): { selection: Set<number>; anchor: number | null; followed: Followed; changed: boolean } {
  const byId = idIndexOf(shown);
  let byKeyCache: Map<string, number> | null = null;
  const byKey = () => {
    if (!byKeyCache) {
      byKeyCache = new Map();
      for (let i = 0; i < shown.length; i++) byKeyCache.set(photoKey(shown[i]), shown[i].imgid);
    }
    return byKeyCache;
  };
  const keyOf = (id: number) => followed.keys.get(id);
  const resolve = (id: number) => {
    if (byId.has(id)) return id;
    const k = keyOf(id);
    return k !== undefined ? byKey().get(k) ?? null : null;
  };
  const next = new Set<number>();
  for (const id of selection) {
    const to = resolve(id);
    if (to !== null) next.add(to);
  }
  const wanted = new Map<string, number>();
  if (followed.wanted.size) {
    const keysMap = byKey();
    for (const [key, until] of followed.wanted) {
      const id = keysMap.get(key);
      if (id !== undefined) next.add(id);
      else if (until > now) wanted.set(key, until);
    }
  }
  let nextAnchor = anchor;
  if (anchor !== null) {
    nextAnchor = resolve(anchor);
    if (nextAnchor === null && followed.anchorKey && wanted.has(followed.anchorKey)) nextAnchor = null;
  }
  if (nextAnchor === null && followed.anchorKey) nextAnchor = byKey().get(followed.anchorKey) ?? null;
  const keys = new Map<number, string>();
  for (const id of next) {
    const photo = byId.get(id);
    if (photo) keys.set(id, photoKey(photo));
  }
  if (nextAnchor !== null && !keys.has(nextAnchor)) {
    const photo = byId.get(nextAnchor);
    if (photo) keys.set(nextAnchor, photoKey(photo));
  }
  const anchorKey = nextAnchor !== null ? keys.get(nextAnchor) ?? null : wanted.size ? followed.anchorKey : null;
  let same = next.size === selection.size && nextAnchor === anchor;
  if (same) {
    for (const id of next) {
      if (!selection.has(id)) { same = false; break; }
    }
  }
  return { selection: next, anchor: nextAnchor, followed: { keys, wanted, anchorKey }, changed: !same };
}

// the identities the selection moves to when a rename moves its files
export function followRename(
  followed: Followed, selected: readonly Listed[], anchor: Listed | undefined,
  moved: ReadonlyMap<string, string>, until: number,
): Followed {
  const target = (photo: Listed) => photoKey({ path: moved.get(photo.path) ?? photo.path, version: photo.version });
  const wanted = new Map(followed.wanted);
  for (const photo of selected) wanted.set(target(photo), until);
  return { keys: followed.keys, wanted, anchorKey: anchor ? target(anchor) : null };
}
