// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Optional tool-rail buttons that the user can hide and re-enable via the rail
// context menu. Essential tools (Import, Library, Adjustments, Crop, Masks,
// Heal, Export, Quick Start Guide, Keyboard Shortcuts, Preferences) always stay
// visible; Tethering is governed by its own Preferences switch.
import { settings } from "./settings";

export const HIDEABLE_RAIL_ITEMS = [
  "people",
  "map",
  "zones",
  "film",
  "negative",
  "presets",
  "print",
] as const;

export type HideableRailItem = (typeof HIDEABLE_RAIL_ITEMS)[number];

const HIDEABLE_SET: ReadonlySet<string> = new Set(HIDEABLE_RAIL_ITEMS);

export const HIDDEN_RAIL_KEY = "immage.rail.hidden";

export const RAIL_ITEM_LABEL_KEYS: Record<HideableRailItem, string> = {
  people: "app.rail.name.people",
  map: "app.rail.name.map",
  zones: "app.rail.name.zones",
  film: "app.rail.name.filmSimulation",
  negative: "app.rail.name.filmNegative",
  presets: "app.rail.name.presets",
  print: "app.rail.name.print",
};

export function isHideableRailItem(value: string | null | undefined): value is HideableRailItem {
  return typeof value === "string" && HIDEABLE_SET.has(value);
}

export function loadHiddenRailItems(): Set<HideableRailItem> {
  try {
    const raw = JSON.parse(settings.get(HIDDEN_RAIL_KEY) ?? "[]");
    if (!Array.isArray(raw)) return new Set();
    const hidden = new Set<HideableRailItem>();
    for (const item of raw) {
      if (isHideableRailItem(item)) hidden.add(item);
    }
    return hidden;
  } catch {
    return new Set();
  }
}

export function hiddenRailItemsInOrder(hidden: ReadonlySet<HideableRailItem>): HideableRailItem[] {
  return HIDEABLE_RAIL_ITEMS.filter((id) => hidden.has(id));
}

export function saveHiddenRailItems(hidden: ReadonlySet<HideableRailItem>): void {
  try {
    const ordered = hiddenRailItemsInOrder(hidden);
    if (ordered.length === 0) settings.remove(HIDDEN_RAIL_KEY);
    else settings.set(HIDDEN_RAIL_KEY, JSON.stringify(ordered));
  } catch { /* not kept */ }
}

export function hideRailItemInSet(hidden: ReadonlySet<HideableRailItem>, id: HideableRailItem): Set<HideableRailItem> {
  const next = new Set(hidden);
  next.add(id);
  return next;
}

export function showRailItemInSet(hidden: ReadonlySet<HideableRailItem>, id: HideableRailItem): Set<HideableRailItem> {
  const next = new Set(hidden);
  next.delete(id);
  return next;
}
