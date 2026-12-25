// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the picture words of keyword_suggest.rs in the other interface languages.
// keywordWords.json has each English word's name per language, in the order of
// `languages`; verify/cull-keywords.test.mjs holds it to the word list
import table from "./keywordWords.json" with { type: "json" };
import type { KeywordScores } from "./bindings";
import type { WordScore } from "./keywordRanking";

export type LocalScores = { analyzed: boolean; words: WordScore[] };
const words: Record<string, string[]> = table.words;

// `also` keeps the English word, so a keyword the user has in English is still found
export function translateScores(scores: KeywordScores, language: string): LocalScores {
  const at = table.languages.indexOf(language);
  if (at < 0) return scores;
  return { ...scores, words: scores.words.map((w) => {
    const name = words[w.word]?.[at];
    return name ? { ...w, word: name, also: [w.word] } : w;
  }) };
}
