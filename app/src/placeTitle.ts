// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what a place is called on the Map view: in its list, its search and over its photos
import type { PlaceName } from "./commands";
import { formatNumber, language } from "./i18n";
import { ownPlaceName } from "./ownPlaces";
import type { LngLat } from "./tripModel";

let regions: Intl.DisplayNames | null = null;
export const countryName = (code: string) => {
  try { return (regions ??= new Intl.DisplayNames([language], { type: "region" })).of(code) ?? code; } catch { return code; }
};
export const degrees = (n: number) => formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** the nearest town, else the country, else the position: a photo at sea still has a line of its own */
export const automaticTitle = (place: { at: LngLat }, name: PlaceName | undefined) =>
  name?.name ?? (name?.country ? countryName(name.country) : `${degrees(place.at[1])}°, ${degrees(place.at[0])}°`);
/** the user's own name for the place, else the automatic one. a component that shows it calls useOwnPlaces, to follow a new name */
export const placeTitle = (place: { at: LngLat }, name: PlaceName | undefined) => ownPlaceName(place.at) ?? automaticTitle(place, name);
