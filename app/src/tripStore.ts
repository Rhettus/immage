// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map view's state that lives outside its panel: which photos a click on
// the map picked, which the grid then shows alone (App.tsx), and how the map looks
import { useSyncExternalStore } from "react";
import { MAP_LOOKS, type MapLook, type MapProjection } from "./mapStyles";
import { settings } from "./settings";

export interface TripState {
  /** the photos of the picked place, or null: all of them. never part of the filters, so the map keeps every pin */
  pick: ReadonlySet<number> | null;
  /** the map fills the middle of the window, in the grid's place */
  large: boolean;
  look: MapLook;
  projection: MapProjection;
}

const LOOK = "immage.mapLook", PROJECTION = "immage.mapProjection";
const storedLook = () => { const v = settings.get(LOOK) as MapLook; return MAP_LOOKS.includes(v) ? v : "dark"; };
let state: TripState = { pick: null, large: false, look: storedLook(), projection: settings.get(PROJECTION) === "mercator" ? "mercator" : "globe" };
const listeners = new Set<() => void>();

export const tripState = () => state;
export function setTrip(patch: Partial<TripState>) {
  if (patch.look && patch.look !== state.look) settings.set(LOOK, patch.look);
  if (patch.projection && patch.projection !== state.projection) settings.set(PROJECTION, patch.projection);
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
const subscribe = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };
export const useTrip = () => useSyncExternalStore(subscribe, tripState);
