// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Keyword keepers, pure: the rows of a cull's keepers, the words each row is
// offered and which start ticked, what Apply writes to each photo and what its
// Undo takes back (CullKeywordsDialog.tsx)
import type { CullPlan } from "./bindings";
import { compareFrameKeys, setNumbers } from "./cullModel";
import { mergeSuggestions, namesOf, suggestFor, type NearbyIndex, type SuggestPhoto } from "./keywordRanking";
import type { LocalScores } from "./keywordWords";

// a row of photos with no look-alikes ends at a longer pause than this
export const ROW_GAP_SECONDS = 60 * 60;
// a single photo starts with the words its picture scored at least this
export const TICK_SCORE = 0.15;
export const WRITES_AT_ONCE = 4;

export type Keeper = SuggestPhoto & {
  id: number;
  version: number;
  analyzable: boolean;
  captured: number | null;    // seconds, as the cull's decision has it
};
export type KeywordRow = {
  key: string;
  set: number | null;         // the set's number; null for photos with no look-alikes
  photos: Keeper[];
};
export type RowWord = { keyword: string; ids: number[]; ticked: boolean };
export type KeywordWrite = { id: number; add: string[] };

const lower = (k: string) => k.toLowerCase();

// one row per set in review order, then the keepers with no look-alikes by
// capture time, those without one in a last row of their own. never a reject
export function keywordRows(
  plan: Pick<CullPlan, "decisions">,
  photoOf: (d: CullPlan["decisions"][number]) => Omit<Keeper, "captured"> | undefined,
): KeywordRow[] {
  const numbers = setNumbers(plan.decisions);
  const sets = new Map<number, Keeper[]>();
  const singles: Keeper[] = [];
  for (const d of [...plan.decisions].sort(compareFrameKeys)) {
    if (d.status === "reject") continue;
    const photo = photoOf(d);
    if (!photo) continue;
    const keeper = { ...photo, captured: d.captured ?? null };
    if (d.group === null) singles.push(keeper);
    else {
      const list = sets.get(d.group);
      if (list) list.push(keeper);
      else sets.set(d.group, [keeper]);
    }
  }
  const rows: KeywordRow[] = [...sets]
    .sort((a, b) => numbers.get(a[0])! - numbers.get(b[0])!)
    .map(([group, photos]) => ({ key: `set:${group}`, set: numbers.get(group)!, photos }));
  let run: Keeper[] = [];
  const close = () => { if (run.length) rows.push({ key: `time:${run[0].id}`, set: null, photos: run }); run = []; };
  for (const photo of singles.filter((p) => p.captured !== null)) {
    if (run.length && photo.captured! - run[run.length - 1].captured! > ROW_GAP_SECONDS) close();
    run.push(photo);
  }
  close();
  run = singles.filter((p) => p.captured === null);
  close();
  return rows;
}

export type WordContext = {
  scores: ReadonlyMap<number, LocalScores>;
  index: NearbyIndex;
  known: readonly string[];
  recent: readonly string[];
  excluded: readonly string[];
  dismissed: (photo: Keeper, keyword: string) => boolean;
};

// the row's suggestions. ticked: a word that fits (or is already on) at least
// half of the row's analyzed photos; for a single photo, one its picture scored
export function rowWords(row: KeywordRow, c: WordContext): RowWord[] {
  const merged = mergeSuggestions(row.photos.map((photo) => ({
    id: photo.id,
    list: suggestFor(photo, {
      words: c.scores.get(photo.id)?.words ?? [], index: c.index, known: c.known, recent: c.recent,
      excluded: c.excluded, dismissed: (k) => c.dismissed(photo, k),
    }),
  })));
  const scored = row.photos.filter((p) => c.scores.get(p.id)?.analyzed);
  return merged.map(({ keyword, ids }) => {
    let ticked: boolean;
    if (row.photos.length === 1) {
      const leaf = lower(keyword.slice(keyword.lastIndexOf("|") + 1));
      const word = c.scores.get(row.photos[0].id)?.words.find((w) => namesOf(w).includes(leaf));
      ticked = (word?.score ?? 0) >= TICK_SCORE;
    } else {
      const fits = scored.filter((p) => ids.includes(p.id) || p.keywords.some((k) => lower(k) === lower(keyword))).length;
      ticked = fits >= 1 && fits * 2 >= scored.length;
    }
    return { keyword, ids, ticked };
  });
}

// the keywords of `add` that `have` lacks, each once
export function missingKeywords(add: readonly string[], have: readonly string[]): string[] {
  const seen = new Set(have.map(lower));
  return add.filter((k) => !seen.has(lower(k)) && !!seen.add(lower(k)));
}

// what Apply writes: the words for every keeper, then the row's typed ones and
// its ticked ones. a set's words go to all of it (they are look-alikes), a time
// row's ticked word only to the photos it fits
export function keywordWrites(
  rows: readonly KeywordRow[],
  words: (row: KeywordRow) => readonly RowWord[],
  typed: ReadonlyMap<string, readonly string[]>,
  everywhere: readonly string[],
): KeywordWrite[] {
  const out: KeywordWrite[] = [];
  for (const row of rows) {
    const ticked = words(row).filter((w) => w.ticked);
    const whole = [...everywhere, ...typed.get(row.key) ?? []];
    for (const photo of row.photos) {
      const add = missingKeywords(
        [...whole, ...ticked.filter((w) => row.set !== null || w.ids.includes(photo.id)).map((w) => w.keyword)],
        photo.keywords);
      if (add.length) out.push({ id: photo.id, add });
    }
  }
  return out;
}

export const writeCounts = (writes: readonly KeywordWrite[]) => ({
  keywords: new Set(writes.flatMap((w) => w.add.map(lower))).size,
  photos: writes.length,
});

export type KeywordChange = { id: number; add: string[]; remove: string[] };
export type KeywordWriter = {
  // the photo's keywords now
  read: (id: number) => Promise<readonly string[]>;
  write: (changes: KeywordChange[]) => Promise<PromiseSettledResult<unknown>[]>;
};
export type KeywordResult = {
  added: KeywordWrite[];      // the pairs that were really added: what Undo takes back
  failed: number;             // photos
  stopped: boolean;
};

// a few photos at a time. a photo's keywords are read just before its write, so
// one it got since the dialog opened is neither written nor undone
export async function applyWrites(
  writes: readonly KeywordWrite[], io: KeywordWriter,
  stopped: () => boolean, progress: (done: number) => void,
): Promise<KeywordResult> {
  const result: KeywordResult = { added: [], failed: 0, stopped: false };
  for (let at = 0; at < writes.length; at += WRITES_AT_ONCE) {
    if (stopped()) { result.stopped = true; break; }
    const batch = writes.slice(at, at + WRITES_AT_ONCE);
    const read = await Promise.allSettled(batch.map((w) => io.read(w.id)));
    const changes: KeywordChange[] = [];
    read.forEach((r, i) => {
      if (r.status === "rejected") { result.failed++; return; }
      const add = missingKeywords(batch[i].add, r.value);
      if (add.length) changes.push({ id: batch[i].id, add, remove: [] });
    });
    if (changes.length) {
      (await io.write(changes)).forEach((r, i) => {
        if (r.status === "rejected") result.failed++;
        else result.added.push({ id: changes[i].id, add: changes[i].add });
      });
    }
    progress(at + batch.length);
  }
  return result;
}

// takes back what applyWrites added; what is left of it, the photos that failed
export async function undoWrites(added: readonly KeywordWrite[], io: Pick<KeywordWriter, "write">): Promise<KeywordWrite[]> {
  const failed: KeywordWrite[] = [];
  for (let at = 0; at < added.length; at += WRITES_AT_ONCE) {
    const batch = added.slice(at, at + WRITES_AT_ONCE);
    const results = await io.write(batch.map((w) => ({ id: w.id, add: [], remove: w.add })));
    failed.push(...batch.filter((_, i) => results[i].status === "rejected"));
  }
  return failed;
}
