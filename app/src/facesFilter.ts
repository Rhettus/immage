// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Find's People row (notes/faces-ux-spec.md 4.1) as data and as a test on a photo's path: who must be in the photo,
// who must not, whether the included people must all be there ("together"), photos with no people, photos with
// faces still to name. A person is named by their source and that source's permanent id (People's uid, an Immich
// person id), never a row id, so a saved filter keeps meaning the same person. Each source answers for its own
// people: the backend turns a filter into the local paths (`faces_filter_paths`: the photos that may pass, and those
// that never do); the page keeps them per filter, so the test stays synchronous like the rest of the folder filter.
// Until the paths of a filter have arrived its photos are not shown.
import type { PeopleFilter as Sent, PersonRef } from "./bindings";
export type { PersonRef };
// every field present on the page (Rust fills the missing ones in, so the binding has them optional)
export type PeopleFilter = Required<Sent>;

export const NO_PEOPLE: PeopleFilter = { include: [], exclude: [], together: false, none: false, unnamed: false };

export const peopleOnFilter = (f: PeopleFilter | undefined): boolean =>
  !!f && (f.include.length > 0 || f.exclude.length > 0 || f.none || f.unnamed);

const isRef = (r: unknown): r is PersonRef =>
  !!r && typeof r === "object" && ((r as PersonRef).source === "local" || (r as PersonRef).source === "immich")
  && typeof (r as PersonRef).id === "string";

// a stored filter, filled out. People named by row id (only builds before permanent ids made such filters) no
// longer say who they were, so they are left out
export const normalizePeople = (f: Partial<PeopleFilter> | undefined): PeopleFilter => ({
  ...NO_PEOPLE, ...(f ?? {}),
  include: (f?.include ?? []).filter(isRef), exclude: (f?.exclude ?? []).filter(isRef),
});

export const sameRef = (a: PersonRef, b: PersonRef) => a.source === b.source && a.id === b.id;
export const refKey = (r: PersonRef) => `${r.source}:${r.id}`;

// the Immich people a filter includes, as Immich's search takes them
export const immichPersonIds = (f: PeopleFilter): string[] => f.include.filter((r) => r.source === "immich").map((r) => r.id);

// the people half of Immich's search for a filter: `personAny` only where it matters, so one person is one search
export const immichPeople = (f: PeopleFilter): { personIds: string[]; personAny: boolean } => {
  const personIds = immichPersonIds(f);
  return { personIds, personAny: personIds.length > 1 && !f.together };
};
// and back, for a search kept without its filter (the last one, or one saved before People had Find's row): several
// people were all wanted then, unless it says any
export const peopleOfSearch = (s: { personIds?: string[]; personAny?: boolean }): PeopleFilter => ({
  ...NO_PEOPLE, include: (s.personIds ?? []).map((id) => ({ source: "immich" as const, id })),
  together: (s.personIds ?? []).length > 1 && !s.personAny,
});

// whether Immich can answer a filter: it is sent the people it knows, and nothing else yet, so a filter that
// excludes someone, asks for photos without people or with unnamed faces, or includes only people Immich does not
// know (all of them, when together) shows no Immich photos rather than wrong ones
export const immichAnswers = (f: PeopleFilter): boolean => {
  if (!peopleOnFilter(f)) return true;
  if (f.exclude.length || f.none || f.unnamed) return false;
  const ours = f.include.filter((r) => r.source === "immich").length;
  return ours > 0 && (!f.together || ours === f.include.length);
};

// where the paths come from; peopleStore.ts registers its PeopleApi (a harness registers its fake)
export type FaceSource = { filterPaths(f: PeopleFilter): Promise<{ allow: string[] | null; deny: string[] }> };
let source: (() => FaceSource) | null = null;
export const setFaceSource = (f: () => FaceSource) => { source = f; };

export type FacePaths = { allow: ReadonlySet<string> | null; deny: ReadonlySet<string> };
export type FaceSets = ReadonlyMap<string, FacePaths>;

// a filter as the key its paths are kept under (the order of the people does not matter)
export const filterKey = (f: PeopleFilter) => JSON.stringify([f.include.map(refKey).sort(), f.exclude.map(refKey).sort(), f.together, f.none, f.unnamed]);

// whether a photo passes: in the allowed set (when the filter has positive conditions) and not in the denied one.
// A filter whose paths are not here yet admits nothing, so the grid never flashes the wrong photos.
export function faceAllows(path: string, f: PeopleFilter, sets: FaceSets): boolean {
  const p = sets.get(filterKey(f));
  if (!p) return false;
  return (p.allow === null || p.allow.has(path)) && !p.deny.has(path);
}

// ---- the paths, loaded when a filter needs them ----

let cache = new Map<string, FacePaths>();
// sets kept after a change to the faces: still used until their filter's fresh paths arrive, so the grid does not empty
let stale = new Set<string>();
// `changes` counts the changes to the faces: paths asked for before the last one arrive out of date
let version = 0, changes = 0, unavailable = false;
const inflight = new Set<string>();
const listeners = new Set<() => void>();
const bump = () => { version++; listeners.forEach((l) => l()); };
export const subscribeFaceSets = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const faceSetsVersion = () => version;
export const faceSets = (): FaceSets => cache;
export const setsUnavailable = () => unavailable;

// asks for what a filter needs; the filmstrip shows the photos once the paths are in
export function wantFaceSets(f: PeopleFilter | undefined) {
  if (!f || !peopleOnFilter(f) || !source) return;
  const key = filterKey(f);
  if ((cache.has(key) && !stale.has(key)) || inflight.has(key)) return;
  inflight.add(key);
  const at = changes;
  // out of date on arrival: shown for now, and asked for again (the version changes below)
  const arrived = () => { if (at === changes) stale.delete(key); else stale.add(key); };
  source().filterPaths(f).then((r) => {
    cache = new Map(cache).set(key, { allow: r.allow ? new Set(r.allow) : null, deny: new Set(r.deny) });
    arrived();
  }, () => {
    arrived();
    unavailable = true;
    cache = new Map(cache).set(key, { allow: new Set(), deny: new Set() });
  }).finally(() => { inflight.delete(key); bump(); });
}

// a change to the faces (naming, merging) makes every set stale: each is asked for again by the next wantFaceSets
export function dropFaceSets() {
  const had = cache.size > 0 || unavailable;
  changes++;
  stale = new Set(cache.keys()); unavailable = false;
  if (had) bump();
}
