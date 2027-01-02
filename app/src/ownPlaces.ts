// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The names the user gave to places on the Map view. A name belongs to a
// position, not to a row of the list: the rows are groups of photos that change
// with the folder, the filters and the dates. Kept in the settings, never in the photos.
import { useSyncExternalStore } from "react";
import { settings } from "./settings";
import { distanceKm, type LngLat } from "./tripModel";

export interface OwnPlaceName { name: string; at: LngLat; km: number }

const KEY = "immage.mapPlaceNames";
/** how far a new name reaches */
export const NAME_KM = 1;
/** a new name this near an older one replaces it; farther away it is a neighbor with a name of its own */
export const SAME_KM = 0.2;
export const NAME_LENGTH = 100;

export function parseOwnPlaces(text: string | null): OwnPlaceName[] {
  try {
    const list: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(list) ? list.filter((p): p is OwnPlaceName => typeof p?.name === "string" && !!p.name.trim()
      && Array.isArray(p.at) && p.at.length === 2 && p.at.every(Number.isFinite) && Number.isFinite(p.km) && p.km > 0) : [];
  } catch { return []; }
}
/** The nearest named place that reaches a position. */
export function ownPlaceIn(places: readonly OwnPlaceName[], at: LngLat): OwnPlaceName | null {
  let best: OwnPlaceName | null = null, near = Infinity;
  for (const p of places) {
    const d = distanceKm(p.at, at);
    if (d <= p.km && d < near) { best = p; near = d; }
  }
  return best;
}
/** The list after a position got a name, or with no name, after it lost the one it shows. */
export function withPlaceName(places: readonly OwnPlaceName[], at: LngLat, name: string): OwnPlaceName[] {
  const text = name.trim().slice(0, NAME_LENGTH), shown = ownPlaceIn(places, at);
  if (!text) return places.filter((p) => p !== shown);
  if (shown && distanceKm(shown.at, at) <= SAME_KM) return places.map((p) => p === shown ? { ...p, name: text } : p);
  return [...places, { name: text, at, km: NAME_KM }];
}

let places = parseOwnPlaces(settings.get(KEY));
const listeners = new Set<() => void>();
const subscribe = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };
export const useOwnPlaces = () => useSyncExternalStore(subscribe, () => places);
export const ownPlaceName = (at: LngLat): string | null => ownPlaceIn(places, at)?.name ?? null;
export function namePlace(at: LngLat, name: string) {
  places = withPlaceName(places, at, name);
  if (places.length) settings.set(KEY, JSON.stringify(places)); else settings.remove(KEY);
  listeners.forEach((l) => l());
}
