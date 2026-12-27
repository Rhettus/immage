// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The last cull settings used: the starting values of the Auto
// Cull dialog, and the options of Apply. The parsing is cullModel.ts's.
import { settings } from "./settings";
import { GENRE_DEFAULTS, genreOf, parseDefaults, type CullDefaults, type CullGenre } from "./cullModel";

export const CULL_DEFAULTS_KEY = "immage.autoCullSettings";
export const CULL_GENRE_DEFAULTS_KEY = "immage.autoCullByGenre";

type GenreMap = Partial<Record<CullGenre, unknown>>;

function readGenreMap(): GenreMap {
  try {
    const raw = JSON.parse(settings.get(CULL_GENRE_DEFAULTS_KEY) ?? "null");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as GenreMap : {};
  } catch {
    return {};
  }
}

export function loadCullDefaults(): CullDefaults {
  try {
    const saved = settings.get(CULL_DEFAULTS_KEY);
    if (saved) return parseDefaults(saved);
  } catch { /* use the initial preset */ }
  return GENRE_DEFAULTS.quick;
}
export function storeCullDefaults(v: CullDefaults) {
  try { settings.set(CULL_DEFAULTS_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}

/** Load saved tweaks for a genre, falling back to GENRE_DEFAULTS[genre]. */
export function loadGenreDefaults(genre: CullGenre): CullDefaults {
  const base = GENRE_DEFAULTS[genre];
  const current = loadCullDefaults();
  if (genreOf(current) === genre) return current;
  const entry = readGenreMap()[genre];
  if (!entry || typeof entry !== "object") return base;
  return { ...parseDefaults(JSON.stringify(entry), base), shootType: genre };
}

// Setup and Apply share the last-used record. Preserve the choices Apply may
// have saved since the Culling panel was opened.
function storeActiveSetup(v: CullDefaults) {
  const { highlightRating, highlightLabel, tagSets, colorSets } = loadCullDefaults();
  storeCullDefaults({ ...v, highlightRating, highlightLabel, tagSets, colorSets });
}

export function storeCullSetup(v: CullDefaults) {
  storeActiveSetup(v);
  try {
    const genre = genreOf(v);
    const map = readGenreMap();
    const { highlightRating, highlightLabel, tagSets, colorSets, ...setup } = v;
    map[genre] = setup;
    settings.set(CULL_GENRE_DEFAULTS_KEY, JSON.stringify(map));
  } catch { /* not kept */ }
}

export function clearGenreDefaults(genre: CullGenre) {
  storeActiveSetup(GENRE_DEFAULTS[genre]);
  try {
    const map = readGenreMap();
    delete map[genre];
    settings.set(CULL_GENRE_DEFAULTS_KEY, JSON.stringify(map));
  } catch { /* not kept */ }
}

// whether the Culling card's Unfinished culls are open (until folded)
const UNFINISHED_OPEN_KEY = "immage.cullUnfinishedOpen";
export function loadUnfinishedOpen(): boolean {
  try { return settings.get(UNFINISHED_OPEN_KEY) !== "0"; } catch { return true; }
}
export function storeUnfinishedOpen(on: boolean) {
  try { settings.set(UNFINISHED_OPEN_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}

// whether dropping one set on another asks first (on until "Don't show this confirmation again")
const MERGE_CONFIRM_KEY = "immage.cullMergeConfirm";
export function loadMergeConfirm(): boolean {
  try { return settings.get(MERGE_CONFIRM_KEY) !== "0"; } catch { return true; }
}
export function storeMergeConfirm(on: boolean) {
  try { settings.set(MERGE_CONFIRM_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
