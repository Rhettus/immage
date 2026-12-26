// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// which keywords Keywording suggests, and in what order. pure: the page's
// entries and the word scores of keyword_suggest.rs in, a list out. keywords
// are darktable's tags, "|" between levels, compared without case
export type SuggestPhoto = {
  path: string;
  datetime: string;              // capture time "YYYY:MM:DD HH:MM:SS", or ""
  keywords: readonly string[];
};
// score is null only as the bindings type a float. `also`: the word's other
// names, which find the user's own keyword but are never offered
export type WordScore = { word: string; score: number | null; also?: string[] };
export const namesOf = (w: WordScore) => [w.word, ...w.also ?? []].map(lower);
export type Suggestion = { keyword: string; source: number; score: number };
export type Suggested = { keyword: string; ids: number[] };

export const SUGGESTIONS_MAX = 12;
const KNOWN_MAX = 5, NEARBY_MAX = 3, RECENT_MAX = 2;
const NEARBY_MS = 2 * 3600 * 1000;
const NEARBY_SHARE = 0.25;
const DISMISSED_MAX = 1000;
const KNOWN = 0, NEARBY = 1, RECENT = 2, WORD = 3;

const lower = (k: string) => k.toLowerCase();
const leaf = (k: string) => lower(k.slice(k.lastIndexOf("|") + 1));
const folder = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));

function time(datetime: string): number | null {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(datetime);
  return m && +m[1] ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

type Neighbor = { time: number; path: string; keywords: readonly string[] };
export type NearbyIndex = Map<string, Neighbor[]>;

// the photos with a capture time, by folder
export function nearbyIndex(photos: Iterable<SuggestPhoto>): NearbyIndex {
  const index: NearbyIndex = new Map();
  for (const p of photos) {
    const at = time(p.datetime);
    if (at === null) continue;
    const key = folder(p.path);
    let list = index.get(key);
    if (!list) index.set(key, list = []);
    list.push({ time: at, path: p.path, keywords: p.keywords });
  }
  return index;
}

// the keywords that at least a quarter of the other photos taken in this folder
// within two hours carry, two of them at the least, the commonest first
function nearby(photo: SuggestPhoto, index: NearbyIndex): string[] {
  const at = time(photo.datetime);
  if (at === null) return [];
  let others = 0;
  const counts = new Map<string, { keyword: string; n: number }>();
  for (const other of index.get(folder(photo.path)) ?? []) {
    if (other.path === photo.path || Math.abs(other.time - at) > NEARBY_MS) continue;
    others++;
    for (const keyword of other.keywords) {
      const entry = counts.get(lower(keyword));
      if (entry) entry.n++;
      else counts.set(lower(keyword), { keyword, n: 1 });
    }
  }
  return [...counts.values()]
    .filter((c) => c.n >= 2 && c.n >= others * NEARBY_SHARE)
    .sort((a, b) => b.n - a.n || a.keyword.localeCompare(b.keyword))
    .map((c) => c.keyword);
}

export function suggestFor(photo: SuggestPhoto, {
  words, index, known, recent, excluded, dismissed,
}: {
  words: readonly WordScore[];   // best first; empty without an analysis
  index: NearbyIndex;
  known: readonly string[];
  recent: readonly string[];
  excluded: readonly string[];   // never suggested (the edited-photo keywords, hidden ones)
  dismissed: (keyword: string) => boolean;
}): Suggestion[] {
  const skip = new Set([...photo.keywords, ...excluded].map(lower));
  const attachedLeaves = new Set(photo.keywords.map(leaf));
  const takenLeaves = new Set<string>();
  const out: Suggestion[] = [];
  const offer = (keyword: string, source: number, score: number) => {
    const key = lower(keyword);
    if (out.length >= SUGGESTIONS_MAX || skip.has(key) || keyword === "Pick"
        || key.startsWith("darktable|") || dismissed(keyword)) return false;
    skip.add(key);
    takenLeaves.add(leaf(keyword));
    out.push({ keyword, source, score });
    return true;
  };
  // a word the photo or an earlier suggestion already says is not said again
  const said = (word: string) => attachedLeaves.has(word) || takenLeaves.has(word);
  const names = words.map(namesOf);

  const byLeaf = new Map<string, string[]>();
  for (const keyword of known) {
    const list = byLeaf.get(leaf(keyword));
    if (list) list.push(keyword);
    else byLeaf.set(leaf(keyword), [keyword]);
  }
  let count = 0;
  for (const [i, { score }] of words.entries()) {
    if (count >= KNOWN_MAX) break;
    if (names[i].some(said)) continue;
    if (names[i].some((name) => byLeaf.get(name)?.some((k) => offer(k, KNOWN, score ?? 0)))) count++;
  }
  count = 0;
  for (const keyword of nearby(photo, index)) {
    if (count >= NEARBY_MAX) break;
    if (offer(keyword, NEARBY, 0)) count++;
  }
  const scores = new Map(words.flatMap((w, i) => names[i].map((name) => [name, w.score ?? 0] as const)));
  count = 0;
  for (const keyword of recent) {
    if (count >= RECENT_MAX) break;
    const score = scores.get(leaf(keyword));
    if (score !== undefined && !said(leaf(keyword)) && offer(keyword, RECENT, score)) count++;
  }
  // a word the user has a keyword for is only ever offered as theirs
  for (const [i, { word, score }] of words.entries())
    if (!names[i].some((name) => said(name) || byLeaf.has(name))) offer(word, WORD, score ?? 0);
  return out;
}

// one list for a selection: each keyword once, with the photos it fits
export function mergeSuggestions(photos: readonly { id: number; list: readonly Suggestion[] }[]): Suggested[] {
  const merged = new Map<string, Suggestion & { ids: number[] }>();
  for (const { id, list } of photos) {
    for (const s of list) {
      const entry = merged.get(lower(s.keyword));
      if (!entry) merged.set(lower(s.keyword), { ...s, ids: [id] });
      else {
        entry.ids.push(id);
        entry.source = Math.min(entry.source, s.source);
        entry.score = Math.max(entry.score, s.score);
      }
    }
  }
  // the sort is stable: one photo keeps its own order
  return [...merged.values()]
    .sort((a, b) => a.source - b.source || b.ids.length - a.ids.length || b.score - a.score)
    .slice(0, SUGGESTIONS_MAX)
    .map(({ keyword, ids }) => ({ keyword, ids }));
}

// a dismissal belongs to one photo version and one keyword
export const dismissalKey = (path: string, version: number, keyword: string) =>
  JSON.stringify([path, version, lower(keyword)]);

// newest last, the oldest dropped
export function addDismissals(list: readonly string[], keys: readonly string[]): string[] {
  const added = new Set(keys);
  return [...list.filter((k) => !added.has(k)), ...added].slice(-DISMISSED_MAX);
}
