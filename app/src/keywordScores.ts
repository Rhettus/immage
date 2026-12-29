// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Reads the word scores of many photos (keyword_suggest.rs) a few at a time,
// one request in flight, for Keywording's suggestions and Keyword keepers
import type { KeywordPhoto } from "./bindings";
import type { LocalScores } from "./keywordWords";

export const SCORE_CHUNK = 20;

type Asked = { id: number; path: string; version: number };

// `got` has every answer so far; `wanted` names the photos on screen, asked
// first. a failed request leaves its photos unanalyzed. stops once `stale`
export async function readScores<T extends Asked>(
  photos: readonly T[],
  ask: (photos: KeywordPhoto[]) => Promise<LocalScores[]>,
  got: (scores: Map<number, LocalScores>, done: number) => void,
  stale: () => boolean,
  wanted?: () => ReadonlySet<number>,
): Promise<void> {
  const left = new Map(photos.map((p) => [p.id, p]));
  const total = left.size;
  const scores = new Map<number, LocalScores>();
  while (left.size && !stale()) {
    const chunk = new Map<number, T>();
    for (const id of wanted?.() ?? []) {
      const photo = left.get(id);
      if (photo && chunk.size < SCORE_CHUNK) chunk.set(id, photo);
    }
    for (const [id, photo] of left) {
      if (chunk.size >= SCORE_CHUNK) break;
      chunk.set(id, photo);
    }
    const list = [...chunk.values()];
    let replies: LocalScores[] = [];
    try {
      replies = await ask(list.map(({ path, version }) => ({ path, version })));
    } catch { /* answered as not analyzed */ }
    if (stale()) return;
    list.forEach((p, i) => {
      scores.set(p.id, replies[i] ?? { analyzed: false, words: [] });
      left.delete(p.id);
    });
    got(new Map(scores), total - left.size);
  }
}
