// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Live search for the Preferences dialog: partial, accent-insensitive,
// multi-word matching across tab names, card titles, setting labels,
// summaries, and optional keywords.

export type PrefsSearchEntry = {
  tab: string;
  cardTitle: string;
  label: string;
  summary?: string;
  rowId?: string;
  card?: string;
  expandAdvanced?: boolean;
  keywords?: string;
};

export type PrefsSearchGroup = {
  tab: string;
  title: string;
  items: PrefsSearchEntry[];
};

export function normalizePrefSearch(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function filterPrefEntries(
  entries: readonly PrefsSearchEntry[],
  tabLabels: Readonly<Record<string, string>>,
  tabOrder: readonly string[],
  query: string,
): PrefsSearchGroup[] {
  const tokens = normalizePrefSearch(query).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];

  const byTab = new Map<string, PrefsSearchEntry[]>();
  for (const entry of entries) {
    const tabLabel = tabLabels[entry.tab] ?? entry.tab;
    const haystack = normalizePrefSearch(
      `${tabLabel} ${entry.cardTitle} ${entry.label} ${entry.summary ?? ""} ${entry.keywords ?? ""}`,
    );
    if (tokens.every((tok) => haystack.includes(tok))) {
      let bucket = byTab.get(entry.tab);
      if (!bucket) {
        bucket = [];
        byTab.set(entry.tab, bucket);
      }
      bucket.push(entry);
    }
  }

  const out: PrefsSearchGroup[] = [];
  for (const tab of tabOrder) {
    const items = byTab.get(tab);
    if (items && items.length > 0) {
      out.push({ tab, title: tabLabels[tab] ?? tab, items });
    }
  }
  return out;
}
