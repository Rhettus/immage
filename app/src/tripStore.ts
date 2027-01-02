// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map view's state that lives outside its panel: which photos a click on
// the map picked, which the grid then shows alone (App.tsx), and how the map looks
import { useSyncExternalStore } from "react";
import type { MapHover } from "./mapModel";
import { MAP_LOOKS, type MapLook, type MapProjection } from "./mapStyles";
import { settings } from "./settings";
import type { Area } from "./tripModel";

export interface TripState {
  /** the photos of the picked place, or null: all of them. never part of the filters, so the map keeps every pin */
  pick: ReadonlySet<number> | null;
  /** the circle that made the pick, when one did. any other pick, or none, takes it away */
  area: Area | null;
  /** the map fills the middle of the window, in the grid's place */
  large: boolean;
  look: MapLook;
  projection: MapProjection;
  /** how a place's photos show when the pointer rests on it */
  hover: MapHover;
}

const LOOK = "immage.mapLook", PROJECTION = "immage.mapProjection", LARGE = "immage.mapLarge", HOVER = "immage.mapHover";
const storedLook = () => { const v = settings.get(LOOK) as MapLook; return MAP_LOOKS.includes(v) ? v : "dark"; };
/** the size the map was last given: large until the user says otherwise */
export const keptLarge = () => settings.get(LARGE) !== "0";
let state: TripState = { pick: null, area: null, large: keptLarge(), hover: settings.get(HOVER) === "card" ? "card" : "ring", look: storedLook(), projection: settings.get(PROJECTION) === "mercator" ? "mercator" : "globe" };
const listeners = new Set<() => void>();

export const tripState = () => state;
export function setTrip(patch: Partial<TripState>) {
  if (patch.look && patch.look !== state.look) settings.set(LOOK, patch.look);
  if (patch.projection && patch.projection !== state.projection) settings.set(PROJECTION, patch.projection);
  if (patch.hover && patch.hover !== state.hover) settings.set(HOVER, patch.hover);
  state = { ...state, ...("pick" in patch ? { area: null } : null), ...patch };
  listeners.forEach((l) => l());
}
/** The size button: the map opens at this size from now on. A `large` set with setTrip is for now only. */
export function keepMapSize(large: boolean) {
  settings.set(LARGE, large ? "1" : "0");
  setTrip({ large });
}
const subscribe = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };
export const useTrip = () => useSyncExternalStore(subscribe, tripState);
