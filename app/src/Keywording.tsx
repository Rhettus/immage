// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's Keywording panel: the photo's keywords, a box to add new or
// known ones, and the recently used ones a click away. keywords are
// darktable's tags, "|" between the levels of a hierarchy; the engine keeps
// them in the sidecar and remembers every one ever used
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { settings } from "./settings";
import { t } from "./i18n";
import { Collapse } from "./Collapse";
import { PanelHead } from "./PanelCard";
import { KeywordSuggestions, type SuggestSource } from "./KeywordSuggestions";

const RECENT_KEY = "immage.recentKeywords";
const HIDDEN_KEY = "immage.hiddenKeywordSuggestions";
const RECENT_MAX = 9;
// Preferences' keywords for edited photos: the app adds them, never suggests them
export const EDITED_KEYWORDS_KEY = "immage.editedKeywords";
export function loadEditedKeywords(): string[] {
  return parseKeywordList(settings.get(EDITED_KEYWORDS_KEY) ?? "[]").filter(Boolean);
}
const keywordListeners = new Set<() => void>();
const recentSnapshot = () => settings.get(RECENT_KEY) ?? "[]";
const hiddenSnapshot = () => settings.get(HIDDEN_KEY) ?? "[]";

function subscribeKeywords(listener: () => void) {
  keywordListeners.add(listener);
  return () => { keywordListeners.delete(listener); };
}

function parseKeywordList(snapshot: string): string[] {
  try {
    const v = JSON.parse(snapshot);
    return Array.isArray(v) ? v.filter((k) => typeof k === "string") : [];
  } catch { return []; }
}
function storeKeywordLists(recent: string[], hidden: Set<string>) {
  settings.set(RECENT_KEY, JSON.stringify(recent));
  settings.set(HIDDEN_KEY, JSON.stringify([...hidden]));
  keywordListeners.forEach((listener) => listener());
}

// what was typed as darktable's tag: Lightroom's "Places > Paris" or
// darktable's "Places|Paris", each level trimmed
export function parseKeyword(typed: string): string {
  return typed.split(/[>|]/).map((p) => p.trim()).filter(Boolean).join("|");
}

// what suggestions rank by, and never offer: the edited-photo and hidden keywords
export const loadRecentKeywords = () => parseKeywordList(recentSnapshot());
export const loadExcludedKeywords = () => [...loadEditedKeywords(), ...parseKeywordList(hiddenSnapshot())];
// put first among the recent keywords, and no longer hidden
export function rememberKeywords(fresh: string[]) {
  const previous = parseKeywordList(recentSnapshot());
  const hidden = new Set(parseKeywordList(hiddenSnapshot()));
  fresh.forEach((k) => hidden.delete(k));
  storeKeywordLists([...fresh, ...previous.filter((k) => !fresh.includes(k))].slice(0, RECENT_MAX), hidden);
}

const leaf = (k: string) => k.slice(k.lastIndexOf("|") + 1);
const path = (k: string) => k.split("|").join(" > ");

// the box to type keywords in, with the known ones that match below it:
// Enter takes the highlighted suggestion for the last entry, or the text as
// typed; commas separate several
export function KeywordInput({ attached, known, onAdd, addOnBlur = false, autoFocus = false }: {
  attached: Set<string>;         // keywords already there, not suggested
  known: string[];               // every keyword ever used
  onAdd: (names: string[]) => void;
  // what is typed is added when the box loses focus, as a setting nobody
  // presses Enter for would otherwise be lost
  addOnBlur?: boolean;
  autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [hi, setHi] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const discarding = useRef(false);   // Escape blurs the box without adding

  // known keywords whose name, or a level of it, starts with what is typed;
  // those whose own name does come first
  const query = parseKeyword(draft.split(",").pop()!);
  const hiddenList = useSyncExternalStore(subscribeKeywords, hiddenSnapshot, hiddenSnapshot);
  const hidden = useMemo(() => new Set(parseKeywordList(hiddenList)), [hiddenList]);
  const suggestions = useMemo(() => {
    if (!query || hidden.has(query)) return [];
    const q = query.toLowerCase();
    const hits = known.filter((k) => !attached.has(k) && !hidden.has(k)
      && k.toLowerCase().split("|").some((p) => p.startsWith(q) || k.toLowerCase().startsWith(q)));
    return hits.sort((a, b) => Number(!leaf(a).toLowerCase().startsWith(q)) - Number(!leaf(b).toLowerCase().startsWith(q))
                               || a.localeCompare(b)).slice(0, 8);
  }, [query, known, attached, hidden]);
  useEffect(() => setHi(0), [query]);

  const commit = () => {
    const parts = draft.split(",");
    const last = parts.pop()!;
    onAdd([...parts, suggestions[hi] ?? last]);
    setDraft("");
  };

  return (
    <div className="kw-add">
      <input ref={input} autoFocus={autoFocus} className="field" value={draft} placeholder={t("library.keywording.add")}
             onChange={(e) => setDraft(e.target.value)}
             onBlur={() => {
               if (addOnBlur && !discarding.current && draft.trim()) { onAdd(draft.split(",")); setDraft(""); }
               discarding.current = false;
             }}
             onKeyDown={(e) => {
               if (e.key === "Enter") { e.preventDefault(); commit(); }
               else if (e.key === "ArrowDown" && suggestions.length) { e.preventDefault(); setHi((h) => (h + 1) % suggestions.length); }
               else if (e.key === "ArrowUp" && suggestions.length) {
                 e.preventDefault();
                 setHi((h) => (h + suggestions.length - 1) % suggestions.length);
               }
               else if (e.key === "Escape") { discarding.current = true; setDraft(""); input.current?.blur(); }
             }} />
      {suggestions.length > 0 && (
        <ul className="kw-suggest">
          {suggestions.map((k, i) => (
            <li key={k} className={i === hi ? "hi" : ""}
                onPointerDown={(e) => { e.preventDefault(); onAdd([...draft.split(",").slice(0, -1), k]); setDraft(""); }}>
              <span>{leaf(k)}</span>
              {k.includes("|") && <span className="kw-path">{path(k.slice(0, k.lastIndexOf("|")))}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// the chips of a list of keywords, each taken off with its ×
export function KeywordChips({ keywords, loading = false, onRemove }: {
  keywords: string[];
  loading?: boolean;
  onRemove: (name: string) => void;
}) {
  return (
    <div className="kw-chips" aria-busy={loading || undefined}>
      {keywords.length === 0 && <span className="kw-none">{loading ? "\u00a0" : t("library.keywording.none")}</span>}
      {keywords.map((k) => (
        <span key={k} className="kw-chip" title={path(k)}>
          {leaf(k)}
          <button title={t("library.keywording.remove", { keyword: path(k) })} aria-label={t("library.keywording.remove", { keyword: path(k) })}
                  onClick={() => onRemove(k)}><X size={12} aria-hidden="true" /></button>
        </span>
      ))}
    </div>
  );
}

export function KeywordingPanel({ keywords, loading = false, known, onAdd, onRemove, open = true, onToggle, suggest }: {
  keywords: string[] | null;     // the open photo's; null while there is none or while loading
  loading?: boolean;             // true while an inspected photo's keywords are still being read
  known: string[];               // every keyword ever used
  onAdd: (names: string[]) => void;
  onRemove: (name: string) => void;
  open?: boolean;
  onToggle?: (alt: boolean) => void;
  suggest?: SuggestSource & { onAccept: (name: string, ids: number[]) => void };
}) {
  const snapshot = useSyncExternalStore(subscribeKeywords, recentSnapshot, recentSnapshot);
  const recent = useMemo(() => parseKeywordList(snapshot), [snapshot]);
  const attached = useMemo(() => new Set(keywords ?? []), [keywords]);

  const hiddenList = useSyncExternalStore(subscribeKeywords, hiddenSnapshot, hiddenSnapshot);
  const hidden = useMemo(() => parseKeywordList(hiddenList), [hiddenList]);
  const edited = settings.get(EDITED_KEYWORDS_KEY) ?? "";
  const excluded = useMemo(() => [...loadEditedKeywords(), ...hidden], [edited, hidden]);

  const add = (names: string[]) => {
    const fresh = [...new Set(names.map(parseKeyword).filter(Boolean))];
    if (!fresh.length) return;
    onAdd(fresh.filter((k) => !attached.has(k)));
    rememberKeywords(fresh);
  };

  const hide = (keyword: string) => {
    const hidden = new Set(parseKeywordList(hiddenSnapshot()));
    hidden.add(keyword);
    storeKeywordLists(parseKeywordList(recentSnapshot()).filter((name) => name !== keyword), hidden);
  };

  if (!keywords && !loading) return null;
  const content = (
    <div className={onToggle ? "kw-body" : "keyword-dialog-content"}>
      <KeywordChips keywords={keywords ?? []} loading={loading} onRemove={onRemove} />
      <KeywordInput attached={attached} known={known} onAdd={add} />
      {suggest && open && (
        <KeywordSuggestions source={suggest} known={known} recent={recent} excluded={excluded}
                            onAccept={(name, ids) => { rememberKeywords([name]); suggest.onAccept(name, ids); }} />
      )}
      {recent.length > 0 && (
        <>
          <div className="kw-label">{t("library.keywording.recent")}</div>
          <div className="kw-recent">
            {recent.map((k) => (
              <div key={k} className={`kw-recent-item${attached.has(k) ? " on" : ""}`}>
                <button type="button" className="kw-recent-keyword" title={path(k)} aria-pressed={attached.has(k)}
                        onClick={() => (attached.has(k) ? onRemove(k) : add([k]))}>{leaf(k)}</button>
                <button type="button" className="kw-recent-remove"
                        title={t("library.keywording.removeRecent", { keyword: path(k) })}
                        aria-label={t("library.keywording.removeRecent", { keyword: path(k) })}
                        onClick={() => hide(k)}><X size={12} aria-hidden="true" /></button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
  if (!onToggle) return content;
  return (
    <div className="panel keywording">
      <PanelHead title={t("library.keywording.title")} open={open} onToggle={onToggle} />
      <Collapse open={open}>{content}</Collapse>
    </div>
  );
}
