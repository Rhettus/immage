// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the film packs of Film Simulation: which one new edits use, and what the
// panel's Film Packs section says of them. a pack is a set of films and
// papers in darktable's format; new edits get their stocks from one alone.
// the engine lists the installed ones (`spektra_packs`, engine/film.c), Rust
// installs and removes them (film_packs.rs)
import type { FilmPacks, InstalledFilmPack } from "./commands";
import { settings } from "./settings";

// the engine starts with it (settings.rs, FILM_PACK). kept empty once
// darktable's own is chosen: a missing key leaves darktable's setting alone
const KEY = "immage.filmPack";
export function storeFilmPack(id: string) {
  try { settings.set(KEY, id); } catch { /* not kept */ }
}

// the site that makes packs from darktable's stocks and others
export const PACK_SITE = "https://piratenpanda.github.io/spektrafilm-stock-repo/";

// the stocks of darktable's own packs
const darktables = (list: FilmPacks) => new Set(list.packs.filter((p) => !p.extra).flatMap((p) => p.stocks));

export const chosenPack = (list: FilmPacks): InstalledFilmPack | undefined =>
  list.packs.find((p) => p.extra && p.id === list.chosen);

// a new pack takes the place of the one before it, so the site opens with
// darktable's stocks and the chosen pack's ticked. with none known it ticks all
export function packSiteUrl(list: FilmPacks | null): string {
  const pick = list ? [...new Set([...darktables(list), ...(chosenPack(list)?.stocks ?? [])])].sort() : [];
  return pick.length ? `${PACK_SITE}?pick=${pick.map(encodeURIComponent).join(",")}` : PACK_SITE;
}

// darktable's stocks that new edits lose while this pack is chosen
export const missingStocks = (list: FilmPacks, pack: InstalledFilmPack): string[] => {
  const has = new Set(pack.stocks);
  return [...darktables(list)].filter((s) => !has.has(s)).sort();
};

// what the open photo can do about a pack other than the one new edits use:
// nothing to say, take it, or not, as it lacks the photo's film or paper
export function photoPack(list: FilmPacks, dir: string | undefined, stocks: (string | undefined)[]):
    "same" | "canUse" | "lacks" {
  if (!dir || !list.current || list.current.dir === dir) return "same";
  const has = new Set(list.packs.find((p) => p.current)?.stocks ?? []);
  return stocks.every((s) => !s || has.has(s)) ? "canUse" : "lacks";
}

// film_packs.rs's codes; anything else is the system's own message
const CODES = ["notPack", "tooNew", "tooOld", "noFilms", "tooLarge", "notAdded"];
export const packErrorKey = (e: unknown): string =>
  CODES.includes(`${e}`) ? `fields.filmPacks.error.${e}` : "fields.filmPacks.error.other";
