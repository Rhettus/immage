// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Keywording's Suggested chips: nothing is added until one is clicked. the
// picture words are a lookup of analyses already stored (keyword_suggest.rs),
// asked for a moment after the selection settles
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { commands, type KeywordScores } from "./commands";
import { settings } from "./settings";
import { formatNumber, t } from "./i18n";
import {
  addDismissals, dismissalKey, mergeSuggestions, nearbyIndex, suggestFor, type SuggestPhoto,
} from "./keywordSuggestions";

const DISMISSED_KEY = "immage.dismissedKeywordSuggestions";
const DEBOUNCE_MS = 250;
// how long nearby keywords wait for the picture's, so chips do not move under the pointer
const WAIT_MS = 600;
const RETRY_MS = 10_000;
const RETRIES = 6;
const PHOTOS_MAX = 200;

export type SuggestTarget = SuggestPhoto & {
  id: number;
  version: number;
  analyzable: boolean;   // a local photo, not a video
};
export type SuggestSource = {
  photos: SuggestTarget[];                  // empty while their keywords are unknown
  all: readonly LibraryPhoto[];             // the entries the page holds, for nearby
};
type LibraryPhoto = { path: string; keywords?: string[]; exif: { datetime: string } };

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const dismissedSnapshot = () => settings.get(DISMISSED_KEY) ?? "[]";
function parse(snapshot: string): string[] {
  try {
    const v = JSON.parse(snapshot);
    return Array.isArray(v) ? v.filter((k) => typeof k === "string") : [];
  } catch { return []; }
}
function dismiss(keys: string[]) {
  settings.set(DISMISSED_KEY, JSON.stringify(addDismissals(parse(dismissedSnapshot()), keys)));
  listeners.forEach((listener) => listener());
}

// the word scores of the analyzable photos, by id; null until there is
// something to show
function useScores(photos: SuggestTarget[]): Map<number, KeywordScores> | null {
  const key = photos.map((p) => `${p.id}:${p.version}:${p.path}`).join("\n");
  const [state, setState] = useState<{ key: string; scores: Map<number, KeywordScores> }>();
  useEffect(() => {
    if (!key) return;
    let stale = false;
    let timer: number | undefined, wait: number | undefined;
    const asked = photos.filter((p) => p.analyzable);
    const nothing = () => setState((s) => (s?.key === key ? s : { key, scores: new Map() }));
    const ask = async (retries: number) => {
      try {
        const replies = await commands.keywordScores(asked.map(({ path, version }) => ({ path, version })));
        if (stale) return;
        setState({ key, scores: new Map(replies.map((r, i) => [asked[i].id, r])) });
        // Smart search may be analyzing the photo now
        if (photos.length === 1 && replies[0] && !replies[0].analyzed && retries > 0)
          timer = window.setTimeout(() => void ask(retries - 1), RETRY_MS);
      } catch { if (!stale) nothing(); }
    };
    timer = window.setTimeout(() => {
      if (!asked.length || asked.length > PHOTOS_MAX) return nothing();
      wait = window.setTimeout(nothing, WAIT_MS);
      void ask(RETRIES);
    }, DEBOUNCE_MS);
    return () => { stale = true; window.clearTimeout(timer); window.clearTimeout(wait); };
  }, [key]);
  return state && state.key === key ? state.scores : null;
}

export function KeywordSuggestions({ source, known, recent, excluded, onAccept }: {
  source: SuggestSource;
  known: string[];
  recent: string[];
  excluded: string[];                                 // never suggested
  onAccept: (keyword: string, ids: number[]) => void; // the photos it fits
}) {
  const { photos, all } = source;
  const scores = useScores(photos);
  const snapshot = useSyncExternalStore(subscribe, dismissedSnapshot);
  const dismissed = useMemo(() => new Set(parse(snapshot)), [snapshot]);
  const index = useMemo(() => nearbyIndex(all.map((i) => (
    { path: i.path, datetime: i.exif.datetime, keywords: i.keywords ?? [] }))), [all]);
  const signature = JSON.stringify(photos.map((p) => [p.id, p.version, p.path, p.datetime, p.keywords]));
  const list = useMemo(() => {
    if (!scores) return [];
    return mergeSuggestions(photos.map((photo) => ({
      id: photo.id,
      list: suggestFor(photo, {
        words: scores.get(photo.id)?.words ?? [], index, known, recent, excluded,
        dismissed: (k) => dismissed.has(dismissalKey(photo.path, photo.version, k)),
      }),
    })));
  }, [signature, scores, index, known, recent, excluded, dismissed]);

  if (!list.length) return null;
  return (
    <>
      <div className="kw-label">{t("library.keywording.suggested")}</div>
      <div className="kw-chips">
        {list.map(({ keyword, ids }) => {
          const name = keyword.split("|").join(" > ");
          const add = ids.length < photos.length
            ? t("library.keywording.suggestedAddSome", { keyword: name, n: ids.length })
            : t("library.keywording.suggestedAdd", { keyword: name });
          const drop = t("library.keywording.suggestedDismiss", { keyword: name });
          return (
            <span key={keyword} className="kw-chip kw-suggested">
              <button type="button" className="kw-suggested-add" title={add} aria-label={add}
                      onClick={() => onAccept(keyword, ids)}>
                {keyword.slice(keyword.lastIndexOf("|") + 1)}
                {ids.length < photos.length &&
                  <span className="kw-suggested-count">{`${formatNumber(ids.length)}/${formatNumber(photos.length)}`}</span>}
              </button>
              <button type="button" title={drop} aria-label={drop}
                      onClick={() => dismiss(photos.filter((p) => ids.includes(p.id))
                        .map((p) => dismissalKey(p.path, p.version, keyword)))}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          );
        })}
      </div>
    </>
  );
}
