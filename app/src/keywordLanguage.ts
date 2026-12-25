// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences' language for suggested keywords: the interface's unless one is
// chosen, for a library whose keywords are in another
import { commands, type KeywordPhoto } from "./commands";
import { language, LOCALES } from "./i18n";
import { translateScores } from "./keywordWords";
import { settings } from "./settings";

const KEY = "immage.keywordLanguage";
export const SAME = "interface";
export function loadKeywordLanguage(): string {
  const chosen = settings.get(KEY);
  return chosen && chosen in LOCALES ? chosen : SAME;
}
export const storeKeywordLanguage = (value: string) => settings.set(KEY, value);
export const keywordLanguage = () => {
  const chosen = loadKeywordLanguage();
  return chosen === SAME ? language : chosen;
};
export async function keywordScores(photos: KeywordPhoto[]) {
  const into = keywordLanguage();
  return (await commands.keywordScores(photos)).map((s) => translateScores(s, into));
}
