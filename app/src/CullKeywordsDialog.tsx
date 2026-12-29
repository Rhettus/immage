// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Keyword keepers: the cull's kept photos by set, and by capture time those with
// no look-alikes, each row with suggested words to tick and a field for your
// own. nothing is written before Apply. the rows are taken as the dialog opens,
// so writing does not move them (the rules are in cullKeywords.ts)
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { commands } from "./commands";
import { Modal } from "./CullEditDialogs";
import { reviewBridge } from "./cullEdits";
import {
  applyWrites, keywordRows, keywordWrites, rowWords, undoWrites, writeCounts,
  type KeywordChange, type KeywordRow, type KeywordWrite, type RowWord,
} from "./cullKeywords";
import { clearToast, cullState, setKeywordUndo, showToast, undoKeywords } from "./cullStore";
import { FrameImage } from "./FrameImage";
import { formatDate, formatNumber, t } from "./i18n";
import { isRemote } from "./immich";
import { KeywordInput, loadExcludedKeywords, loadRecentKeywords, parseKeyword, rememberKeywords } from "./Keywording";
import { dismissalKey, nearbyIndex } from "./keywordRanking";
import { keywordScores } from "./keywordLanguage";
import { readScores } from "./keywordScores";
import type { LocalScores } from "./keywordWords";
import { dismissedKeywords } from "./KeywordSuggestions";
import { isVideo, type ImageEntry } from "./library";
import { videoIdentity } from "./VideoMedia";

export type KeywordingAccess = {
  all: readonly ImageEntry[];    // the entries the page holds, for nearby keywords
  known: string[];               // every keyword ever used
  write: (changes: KeywordChange[]) => Promise<PromiseSettledResult<unknown>[]>;
};

const THUMB = 96;
const lower = (k: string) => k.toLowerCase();
const leaf = (k: string) => k.slice(k.lastIndexOf("|") + 1);
const full = (k: string) => k.split("|").join(" > ");
const tickKey = (row: string, keyword: string) => `${row}\n${lower(keyword)}`;
const keywordCount = (n: number) => t("cull.keywords.count", { n, count: formatNumber(n) });
const photoCount = (n: number) => t("cull.panel.photos", { n, count: formatNumber(n) });

// what the rows are made of, taken once
function snapshot(all: readonly ImageEntry[]) {
  const plan = cullState().plan;
  const entries = new Map<number, ImageEntry>();
  const rows = plan ? keywordRows(plan, (d) => {
    const e = reviewBridge()?.entry?.(d);
    // Immich's pictures take no keywords; its videos do
    if (!e || (isRemote(e) && !isVideo(e))) return undefined;
    entries.set(e.imgid, e);
    return {
      id: e.imgid, path: e.path, version: e.version ?? 0, datetime: e.exif?.datetime ?? "", keywords: e.keywords ?? [],
      analyzable: !isVideo(e) && !isRemote(e) && !e.indexOnly,
    };
  }) : [];
  const index = nearbyIndex(all.map((i) => ({ path: i.path, datetime: i.exif?.datetime ?? "", keywords: i.keywords ?? [] })));
  return {
    rows, entries, index, recent: loadRecentKeywords(), excluded: loadExcludedKeywords(), dismissed: dismissedKeywords(),
  };
}

// a thumbnail drawn once it has come on screen; `seen` tells which are on it now
function Thumb({ entry, seen }: { entry: ImageEntry; seen: (id: number, on: boolean) => void }) {
  const box = useRef<HTMLSpanElement>(null);
  const [draw, setDraw] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new IntersectionObserver(([e]) => {
      seen(entry.imgid, e.isIntersecting);
      if (e.isIntersecting) setDraw(true);
    });
    watch.observe(el);
    return () => { watch.disconnect(); seen(entry.imgid, false); };
  }, []);
  return <span ref={box} className="cull-kw-thumb" title={entry.filename}>
    {draw && <FrameImage photo={entry} edge={THUMB} label={entry.filename} />}
  </span>;
}

function Typed({ words, onRemove }: { words: readonly string[]; onRemove: (keyword: string) => void }) {
  return <>{words.map((k) => (
    <span key={k} className="kw-chip" title={full(k)}>{leaf(k)}
      <button type="button" title={t("library.keywording.remove", { keyword: full(k) })} aria-label={t("library.keywording.remove", { keyword: full(k) })}
              onClick={() => onRemove(k)}><X size={12} aria-hidden="true" /></button>
    </span>
  ))}</>;
}

// Escape in a field empties it and leaves the dialog open
const keepEscape = (e: React.KeyboardEvent) => {
  const input = e.target as HTMLInputElement;
  if (e.key === "Escape" && input.tagName === "INPUT" && input.value) e.stopPropagation();
};

export function CullKeywordsDialog({ access, onClose }: { access: KeywordingAccess; onClose: () => void }) {
  const [{ rows, entries, index, recent, excluded, dismissed }] = useState(() => snapshot(access.all));
  const live = useRef(access);
  live.current = access;
  const [scores, setScores] = useState<ReadonlyMap<number, LocalScores>>(new Map());
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [typed, setTyped] = useState<ReadonlyMap<string, string[]>>(new Map());
  const [everywhere, setEverywhere] = useState<string[]>([]);
  const [writing, setWriting] = useState<{ done: number; total: number } | null>(null);
  const stop = useRef(false);
  const onScreen = useRef(new Set<number>());
  const seen = useMemo(() => (id: number, on: boolean) => {
    if (on) onScreen.current.add(id);
    else onScreen.current.delete(id);
  }, []);

  const asked = useMemo(() => rows.flatMap((r) => r.photos).filter((p) => p.analyzable), [rows]);
  useEffect(() => {
    let stale = false;
    // after the thumbnails on screen have said so
    const timer = window.setTimeout(() => void readScores(asked, keywordScores,
      (answers) => setScores(answers), () => stale, () => onScreen.current), 50);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [asked]);
  const checked = asked.reduce((n, p) => n + (scores.has(p.id) ? 1 : 0), 0);

  const checking = checked < asked.length
    ? t("library.keywording.checking", { n: asked.length, done: formatNumber(checked), total: formatNumber(asked.length) }) : "";

  // a row's words are settled once all its photos are answered, so none change under the pointer
  const settled = useRef(new Map<string, RowWord[]>());
  const offered = (row: KeywordRow): RowWord[] | null => {
    let words = settled.current.get(row.key);
    if (!words) {
      if (!row.photos.every((p) => !p.analyzable || scores.has(p.id))) return null;
      words = rowWords(row, {
        scores, index, known: live.current.known, recent, excluded,
        dismissed: (p, k) => dismissed.has(dismissalKey(p.path, p.version, k)),
      });
      settled.current.set(row.key, words);
    }
    return words;
  };
  // the words on a row: what was typed stands for the suggestion it repeats
  const shown = (row: KeywordRow): RowWord[] | null => {
    const own = new Set([...everywhere, ...typed.get(row.key) ?? []].map(lower));
    return offered(row)?.filter((w) => !own.has(lower(w.keyword)))
      .map((w) => ({ ...w, ticked: ticks.get(tickKey(row.key, w.keyword)) ?? w.ticked })) ?? null;
  };
  const writes = keywordWrites(rows, (row) => shown(row) ?? [], typed, everywhere);
  const counts = writeCounts(writes);
  const footer = t("cull.keywords.footer", { keywords: keywordCount(counts.keywords), photos: photoCount(counts.photos) });

  const parsed = (names: string[]) => names.map(parseKeyword).filter(Boolean);
  const type = (row: string, names: string[]) =>
    setTyped((old) => new Map(old).set(row, [...new Set([...old.get(row) ?? [], ...parsed(names)])]));
  const untype = (row: string, keyword: string) =>
    setTyped((old) => new Map(old).set(row, (old.get(row) ?? []).filter((k) => k !== keyword)));

  const read = async (id: number): Promise<readonly string[]> => {
    const entry = entries.get(id)!;
    return isVideo(entry) ? (await commands.videoMetadata(...videoIdentity(entry))).keywords
      : (await commands.meta(id)).image.keywords;
  };
  // kept in More after the message is gone; photos that failed can be tried again
  const undo = async (added: KeywordWrite[]) => {
    const plan = cullState().plan?.session.id;
    clearToast();
    const failed = await undoWrites(added, { write: (c) => live.current.write(c) });
    if (cullState().plan?.session.id !== plan) return;
    if (failed.length && !cullState().keywordUndo) setKeywordUndo(() => undo(failed));
    const removed = added.length - failed.length;
    showToast({
      text: t("cull.keywords.removed", { n: removed, count: formatNumber(removed) }),
      notes: failed.length ? [t("cull.keywords.failed", { n: failed.length, count: formatNumber(failed.length) })] : [],
      undo: false, error: failed.length > 0,
    });
  };
  const apply = async () => {
    const list = writes;
    if (!list.length || writing) return;
    stop.current = false;
    setWriting({ done: 0, total: list.length });
    const result = await applyWrites(list, { read, write: (c) => live.current.write(c) }, () => stop.current,
      (done) => setWriting({ done, total: list.length }));
    const added = writeCounts(result.added);
    rememberKeywords([...new Set(result.added.flatMap((w) => w.add))]);
    onClose();
    const notes = [
      result.failed ? t("cull.keywords.failed", { n: result.failed, count: formatNumber(result.failed) }) : "",
      result.stopped ? t("cull.keywords.stopped") : "",
    ].filter(Boolean);
    if (result.added.length) setKeywordUndo(() => undo(result.added));
    showToast({
      text: t("cull.keywords.added", { keywords: keywordCount(added.keywords), photos: photoCount(added.photos) }),
      notes, undo: false, error: result.failed > 0,
      onUndo: result.added.length ? () => void undoKeywords() : undefined,
    });
  };
  // a write is not left behind: Cancel stops it before its next photos
  const close = () => { if (!writing) onClose(); };

  const rowTitle = (row: KeywordRow) => {
    if (row.set !== null) return t("cull.group.set", { n: formatNumber(row.set) });
    const at = row.photos[0].captured;
    // the decision's seconds are the camera's clock, read as UTC
    const when = at === null ? t("cull.keywords.untimed")
      : formatDate(at * 1000, { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" });
    return `${t("cull.group.singles")} · ${when}`;
  };

  return <Modal title={t("cull.keywords.button")} onClose={close} wide className="cull-keywords">
    <div className="modal-body" onKeyDown={keepEscape}>
      <fieldset className="cull-kw" disabled={!!writing}>
        <div className="cull-kw-every" role="group" aria-label={t("cull.keywords.every")}>
          <span className="cull-label">{t("cull.keywords.every")}</span>
          <div className="cull-kw-words">
            <Typed words={everywhere} onRemove={(k) => setEverywhere((old) => old.filter((x) => x !== k))} />
            <KeywordInput addOnBlur attached={new Set(everywhere)} known={access.known}
                          onAdd={(names) => setEverywhere((old) => [...new Set([...old, ...parsed(names)])])} />
          </div>
        </div>
        {rows.map((row) => {
          const title = rowTitle(row), words = shown(row), own = typed.get(row.key) ?? [];
          const unread = words && !row.photos.some((p) => scores.get(p.id)?.analyzed);
          return <section key={row.key} className="cull-kw-row" aria-label={title}>
            <h3 className="cg-sub">{title} <span>{photoCount(row.photos.length)}</span></h3>
            <div className="cull-kw-strip">
              {row.photos.map((p) => <Thumb key={p.id} entry={entries.get(p.id)!} seen={seen} />)}
            </div>
            <div className="cull-kw-words" role="group" aria-label={t("cull.keywords.forRow", { row: title })}>
              {words?.map((w) => {
                // a time row's word goes only to the photos it fits, and says how many
                const some = row.set === null && w.ids.length < row.photos.length;
                return <button key={w.keyword} type="button" className="kw-chip cull-kw-word" aria-pressed={w.ticked} title={full(w.keyword)}
                               onClick={() => setTicks((old) => new Map(old).set(tickKey(row.key, w.keyword), !w.ticked))}>
                  <Check size={12} aria-hidden="true" />{leaf(w.keyword)}
                  {some && <span className="kw-suggested-count">{`${formatNumber(w.ids.length)}/${formatNumber(row.photos.length)}`}</span>}
                </button>;
              })}
              <Typed words={own} onRemove={(k) => untype(row.key, k)} />
              <KeywordInput addOnBlur attached={new Set([...everywhere, ...own])} known={access.known}
                            onAdd={(names) => type(row.key, names)} />
            </div>
            {!words ? <div className="kw-status">{t("cull.keywords.waiting")}</div>
              : unread && <div className="kw-status">{t("library.keywording.notAnalyzed")}</div>}
          </section>;
        })}
      </fieldset>
    </div>
    <div className="modal-foot">
      <span className="cull-kw-sum" role="status">
        {writing ? t("cull.keywords.writing", { done: formatNumber(writing.done), total: formatNumber(writing.total) }) : footer}{!writing && checking && ` · ${checking}`}
      </span>
      <button type="button" className="btn" onClick={() => { if (writing) stop.current = true; else onClose(); }}>{t("dialogs.common.cancel")}</button>
      <button type="button" className="btn primary" disabled={!!writing || !writes.length} onClick={() => void apply()}>{t("cull.panel.apply")}</button>
    </div>
  </Modal>;
}
