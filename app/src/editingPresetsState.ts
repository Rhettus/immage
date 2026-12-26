// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Favorites and custom ordering for Editing Presets, persisted in settings.json
// (via settings.ts) so Preferences' Backup and Restore covers them automatically.

export const FAVORITES_KEY = "immage.editingPresets.favorites";
export const ORDER_KEY = "immage.editingPresets.order";

export type PresetOrderGroup = "user" | "immage" | "darktable";
export type PresetGroupKey = "favorites" | PresetOrderGroup;
export type PresetOrders = Partial<Record<PresetOrderGroup, string[]>>;

export type SettingsStore = {
  get(key: string): string | null;
  set(key: string, value: string): void;
};

const ORDER_GROUPS: readonly PresetOrderGroup[] = ["user", "immage", "darktable"];

function parseIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export function loadFavorites(store: SettingsStore): string[] {
  try {
    const raw = store.get(FAVORITES_KEY);
    return raw ? parseIdList(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveFavorites(store: SettingsStore, favorites: readonly string[]): void {
  try {
    store.set(FAVORITES_KEY, JSON.stringify(parseIdList(favorites)));
  } catch {
    /* not kept */
  }
}

export function loadPresetOrders(store: SettingsStore): PresetOrders {
  try {
    const raw = store.get(ORDER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: PresetOrders = {};
    for (const group of ORDER_GROUPS) {
      const list = parseIdList((parsed as Record<string, unknown>)[group]);
      if (list.length) out[group] = list;
    }
    return out;
  } catch {
    return {};
  }
}

export function savePresetOrders(store: SettingsStore, orders: PresetOrders): void {
  try {
    const clean: PresetOrders = {};
    for (const group of ORDER_GROUPS) {
      const list = parseIdList(orders[group]);
      if (list.length) clean[group] = list;
    }
    store.set(ORDER_KEY, JSON.stringify(clean));
  } catch {
    /* not kept */
  }
}

export function toggleFavorite(favorites: readonly string[], id: string): string[] {
  if (!id) return [...favorites];
  return favorites.includes(id)
    ? favorites.filter((item) => item !== id)
    : [...favorites, id];
}

export function favoriteEntries<T extends { id: string }>(
  entries: readonly T[],
  favorites: readonly string[],
): T[] {
  if (!favorites.length || !entries.length) return [];
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const out: T[] = [];
  for (const id of favorites) {
    const match = byId.get(id);
    if (match) out.push(match);
  }
  return out;
}

export function orderEntries<T extends { id: string }>(
  entries: readonly T[],
  savedOrder: readonly string[] | undefined,
  compare: (left: T, right: T) => number,
): T[] {
  if (!savedOrder?.length) return [...entries].sort(compare);
  const rank = new Map<string, number>();
  savedOrder.forEach((id, index) => {
    if (!rank.has(id)) rank.set(id, index);
  });
  return [...entries].sort((left, right) => {
    const leftRank = rank.get(left.id);
    const rightRank = rank.get(right.id);
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return compare(left, right);
  });
}

export function moveId(list: readonly string[], id: string, index: number): string[] {
  const from = list.indexOf(id);
  if (from < 0) return [...list];
  const to = Math.max(0, Math.min(list.length - 1, index));
  if (to === from) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function moveFavorite(
  favorites: readonly string[],
  visibleIds: readonly string[],
  id: string,
  index: number,
): string[] {
  const from = visibleIds.indexOf(id);
  if (from < 0) return [...favorites];
  const to = Math.max(0, Math.min(visibleIds.length - 1, index));
  if (to === from) return [...favorites];
  const nextVisible = moveId(visibleIds, id, to);
  const visibleSet = new Set(visibleIds);
  const hidden = favorites.filter((item) => !visibleSet.has(item));
  return [...nextVisible, ...hidden];
}
