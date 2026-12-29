// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Keywording's Suggested chips: nothing is added until one is clicked. the
// picture words are a lookup of analyses already stored (keyword_suggest.rs),
// asked for a moment after the selection settles
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { settings } from "./settings";
import { formatNumber, t } from "./i18n";
import {
  addDismissals, dismissalKey, mergeSuggestions, nearbyIndex, suggestFor,
  type NearbyIndex, type Suggestion, type SuggestPhoto,
} from "./keywordRanking";
import { keywordLanguage, keywordScores } from "./keywordLanguage";
import { readScores } from "./keywordScores";
import type { LocalScores } from "./keywordWords";

const DISMISSED_KEY = "immage.dismissedKeywordSuggestions";
const DEBOUNCE_MS = 250;
// how long nearby keywords wait for the picture's, so chips do not move under the pointer
const WAIT_MS = 600;
const RETRY_MS = 10_000;
const RETRIES = 6;
const PHOTOS_MAX = 2000;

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
type NearbySnap = { path: string; datetime: string; keywords: readonly string[] | undefined };

function sameNearby(prev: NearbySnap[], next: readonly LibraryPhoto[]): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < next.length; i++) {
    const a = prev[i], b = next[i];
    if (a.path !== b.path || a.datetime !== b.exif.datetime || a.keywords !== b.keywords) return false;
  }
  return true;
}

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
export const dismissedKeywords = (): Set<string> => new Set(parse(dismissedSnapshot()));
function dismiss(keys: string[]) {
  settings.set(DISMISSED_KEY, JSON.stringify(addDismissals(parse(dismissedSnapshot()), keys)));
  listeners.forEach((listener) => listener());
}

type Scores = {
  key: string;
  scores: Map<number, LocalScores>;
  done: number;
  running: boolean;
};

// the word scores of the analyzable photos, by id; null until there is
// something to show or say
function useScores(photos: SuggestTarget[]): Scores | null {
  const key = photos.length ? [keywordLanguage(), ...photos.map((p) => `${p.id}:${p.version}:${p.path}`)].join("\n") : "";
  const [state, setState] = useState<Scores>();
  useEffect(() => {
    if (!key) return;
    let stale = false;
    let timer: number | undefined, wait: number | undefined;
    const asked = photos.filter((p) => p.analyzable);
    const empty = { key, scores: new Map<number, LocalScores>(), done: 0 };
    const nothing = (running: boolean) => setState((s) => (s?.key === key ? s : { ...empty, running }));
    const ask = async (retries: number) => {
      let last: Map<number, LocalScores> | undefined;
      await readScores(asked, keywordScores, (scores, done) => {
        last = scores;
        window.clearTimeout(wait);
        setState({ key, scores, done, running: done < asked.length });
      }, () => stale);
      // Smart search may be analyzing the photo now
      if (!stale && photos.length === 1 && last?.get(photos[0].id)?.analyzed === false && retries > 0)
        timer = window.setTimeout(() => void ask(retries - 1), RETRY_MS);
    };
    timer = window.setTimeout(() => {
      if (!asked.length || photos.length > PHOTOS_MAX) return nothing(false);
      wait = window.setTimeout(() => nothing(true), WAIT_MS);
      void ask(RETRIES);
    }, DEBOUNCE_MS);
    return () => { stale = true; window.clearTimeout(timer); window.clearTimeout(wait); };
  }, [key]);
  return state && state.key === key ? state : null;
}

export function KeywordSuggestions({ source, known, recent, excluded, onAccept }: {
  source: SuggestSource;
  known: string[];
  recent: string[];
  excluded: string[];                                 // never suggested
  onAccept: (keyword: string, ids: number[]) => void; // the photos it fits
}) {
  const { photos, all } = source;
  const read = useScores(photos);
  const scores = read?.scores;
  const snapshot = useSyncExternalStore(subscribe, dismissedSnapshot);
  const dismissed = useMemo(() => new Set(parse(snapshot)), [snapshot]);
  // `all` gets a new array on any library update (rating, flag, autosave); only
  // rebuild the nearby index when a photo's path, capture time or keywords change
  const nearbyCache = useRef<{ snap: NearbySnap[]; index: NearbyIndex } | null>(null);
  const index = useMemo(() => {
    if (nearbyCache.current && sameNearby(nearbyCache.current.snap, all)) return nearbyCache.current.index;
    const snap = all.map((i) => ({ path: i.path, datetime: i.exif.datetime, keywords: i.keywords }));
    const next = nearbyIndex(snap.map((i) => ({ path: i.path, datetime: i.datetime, keywords: i.keywords ?? [] })));
    nearbyCache.current = { snap, index: next };
    return next;
  }, [all]);
  const signature = JSON.stringify(photos.map((p) => [p.id, p.version, p.path, p.datetime, p.keywords]));
  // each photo is ranked once per answer: a long selection is read in many
  const ranked = useMemo(() => new Map<number, { from: string; words: unknown; list: Suggestion[] }>(),
    [index, known, recent, excluded, dismissed]);
  const list = useMemo(() => {
    if (!scores) return [];
    return mergeSuggestions(photos.map((photo) => {
      const words = scores.get(photo.id)?.words;
      const from = JSON.stringify([photo.version, photo.path, photo.datetime, photo.keywords]);
      let entry = ranked.get(photo.id);
      if (!entry || entry.from !== from || entry.words !== words) {
        entry = { from, words, list: suggestFor(photo, {
          words: words ?? [], index, known, recent, excluded,
          dismissed: (k) => dismissed.has(dismissalKey(photo.path, photo.version, k)),
        }) };
        ranked.set(photo.id, entry);
      }
      return { id: photo.id, list: entry.list };
    }));
  }, [signature, scores, ranked]);

  // why there is nothing, or how far the reading is. one photo stays quiet
  // unless it is not analyzed; a selection is never silently blank
  let status = "";
  if (read && photos.length > PHOTOS_MAX) status = t("library.keywording.tooMany", { max: formatNumber(PHOTOS_MAX) });
  else if (read && photos.length > 1) {
    const total = photos.filter((p) => p.analyzable).length;
    if (read.running) status = t("library.keywording.checking", { n: total, done: formatNumber(read.done), total: formatNumber(total) });
    else if (!list.length) status = t([...read.scores.values()].some((s) => s.analyzed)
      ? "library.keywording.nothingFits" : "library.keywording.notAnalyzed");
  } else if (!list.length && photos[0]?.analyzable && scores?.get(photos[0].id)?.analyzed === false)
    status = t("library.keywording.notAnalyzed");

  if (!list.length && !status) return null;
  return (
    <>
      <div className="kw-label">{t("library.keywording.suggested")}</div>
      {list.length > 0 && <div className="kw-chips">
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
      </div>}
      {status && <div className="kw-status" role="status">{status}</div>}
    </>
  );
}
