// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review by set as the app draws it: the real Filmstrip with its bands, tray and selection bars, menus,
// dialogs and the Auto Cull card, over a fixture plan and the stand-in backend (cullBackend.ts), with the
// grid's selection handled the way App.tsx handles it (click, Shift and Ctrl click, the arrows, drag).
import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useRef, useState } from "react";
import "../src/styles.css";
import { BUILTIN_THEMES, THEME_TOKENS } from "../src/themes";
import { CullReviewBar } from "../src/CullReviewBar";
import { CullDialogs } from "../src/CullEditDialogs";
import { CullMenus } from "../src/CullMenus";
import { ReviewOverlays } from "../src/CullTray";
import { CullPill } from "../src/CullingPanel";
import type { Arranged } from "../src/CullGroups";
import { Filmstrip } from "../src/Filmstrip";
import { arrange, arrangeCompact, arrangeProvisional, decisionKey, displayedIds, exifSeconds, setAll, underGrid, type Row } from "../src/cullModel";
import { barShown, cullState, endFill, markMeasured, openMenu, openSet, setBlurChecked, setCull, setFolds, showPlan, startFill, toggleFold, useCull } from "../src/cullStore";
import { dropOn } from "../src/cullEdits";
import { gridActivePhoto } from "../src/gridSelection";
import { ThumbLoader, type ImageEntry } from "../src/library";
import { cmd } from "../src/keys";
import { pressPhoto } from "../src/photoDrag";
import { useCullReview } from "../src/useCullReview";
import { Backend, drawThumb, fixture, type Size } from "./cullBackend";

export function run(q: URLSearchParams) {
  const theme = BUILTIN_THEMES.find((t) => t.id === q.get("theme")) ?? BUILTIN_THEMES[0];
  for (const token of THEME_TOKENS) document.documentElement.style.setProperty(`--${token}`, theme.colors[token]);
  document.documentElement.style.colorScheme = theme.colorScheme;
  document.documentElement.dataset.theme = theme.id;
  document.documentElement.dataset.scheme = theme.colorScheme;
  document.body.style.background = "var(--window)";
  document.body.style.margin = "0";
  if (q.get("break") === "1") {   // a deliberately bad style: the shift test must catch it (negative control)
    const st = document.createElement("style");
    st.textContent = `.cg-reviewed:hover, .cg-set:hover, .thumb:hover, .thumb.cg-waiting { margin-top: 3px; }`;
    document.head.append(st);
  }
  const size = (q.get("size") === "small" ? "small" : "large") as Size;
  const { plan, entries: all } = fixture(size);
  // count=N: only the first N photos of the fixture (a run over a small folder)
  const entries = q.get("count") ? all.slice(0, Number(q.get("count"))) : all;
  // dup=1: the second photo of the fixture has the first one's file name, in another folder (a run over subfolders)
  if (q.get("dup") === "1") entries[1] = { ...entries[1], filename: entries[0].filename, path: `/fixture/other/${entries[0].filename}` };
  const backend = new Backend(plan);
  // the analysis queue's pause, which another screen (General > Background work) can set: window.__pause(true)
  let pausedNow = false, scored = 0;
  (window as unknown as { __pause: (p: boolean) => void }).__pause = (p) => { pausedNow = p; };
  const w = window as unknown as { __TAURI_INTERNALS__: { invoke: unknown } };
  w.__TAURI_INTERNALS__.invoke = async (name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "thumb_cached": return drawThumb(String(args.path), Number(args.size));
      case "thumb": return drawThumb(String(args.path ?? ""), Number(args.size));
      case "cull_edit": return backend.edit(args.edit as never);
      case "cull_edit_undo": return backend.go(backend.cursor - 1);
      case "cull_edit_redo": return backend.go(backend.cursor + 1);
      case "cull_edit_jump": return backend.go(Number(args.cursor));
      case "cull_history": return backend.history();
      case "cull_session": return backend.plan();
      case "cull_sessions": return [backend.plan().session];
      case "cull_carry_edits": return { carried: 3, dropped: 1 };
      case "cull_apply": {
        const p = backend.plan();
        backend.session = { ...backend.session, state: "applied" };
        return { session: backend.plan().session, changes: [], skipped: [], rejected: p.session.rejectCount, highlighted: 0, byYou: backend.cursor };
      }
      // nopoll=1: the status is unreadable, so the card can only show what it last set (a negative control)
      case "search_analysis_status": if (q.get("nopoll") === "1") throw new Error("harness: no status"); return { installed: true, pending: 5, running: 0, active: false, paused: pausedNow };
      case "search_pause": pausedNow = Boolean(args.paused); return null;
      case "display_scale": return 1;
      // Keyword keepers: scripted words by file name; kwslow=1 answers only the first request
      case "keyword_scores": {
        if (q.get("kwslow") === "1" && scored++) return new Promise(() => {});
        return (args.photos as { path: string }[]).map((p) => {
          const n = Number(/\d+(?=\.JPG)/.exec(p.path)?.[0]) % 4;
          return { analyzed: true, words: [{ word: n < 2 ? "bird" : "wading bird", score: 0.62 }, { word: "lake", score: n === 3 ? 0.3 : 0.08 }] };
        });
      }
      case "meta": return { image: { keywords: [] } };
      case "plugin:event|listen": return 1;
      case "plugin:event|unlisten": return null;
      default: console.warn(`harness: unscripted command ${name}`); return Promise.reject(new Error(`harness: no Tauri (${name})`));
    }
  };
  // run=1: a run measuring. The timeline is drawn at once from the photos' metadata and nothing is measured until
  // window.__h.tick(n); window.__h.settle() delivers the plan, as the end of a run does
  if (q.get("run") === "1") {
    const byTime = [...entries].sort((a, b) => a.exif.datetime.localeCompare(b.exif.datetime));
    let done = 0;
    startFill(entries, Number(q.get("delay") ?? 0));   // delay=N: the timeline waits N ms, as the app's does (FILL_DELAY_MS)
    const progress = () => setCull({ running: true, progress: { job: 1, done, total: entries.length, grouping: false, startedAt: Date.now() - 20000, stopping: false } });
    progress();
    const h = window as unknown as { __run: unknown };
    h.__run = {
      tick: (n = 1) => { for (let k = 0; k < n && done < byTime.length; k++) { const e = byTime[done++]; markMeasured(e.filename, e.path); }; progress(); return done; },
      // one photo's event: with its path, or (legacy) by its file name alone, as the engine's events were before they carried a path
      one: (imgid: number, legacy = false) => { const e = entries.find((x) => x.imgid === imgid)!; markMeasured(e.filename, legacy ? undefined : e.path); },
      settle: () => { setCull({ running: false, progress: null }); showPlan(backend.plan()); setCull({ view: "set" }); endFill(); },
    };
  } else { showPlan(backend.plan()); setCull({ view: "set" }); }  // the harness reviews By set, whatever the app's default arrangement
  const first = Number(q.get("open") ?? 0);
  if (first) setCull({ open: first });
  createRoot(document.getElementById("root")!).render(<Harness entries={entries} q={q} backend={backend} />);
  // done=1: every set and the blurry photos checked, so the bar is at Apply
  if (q.get("done") === "1") {
    for (const set of backend.now.sets) set.reviewed = true;
    showPlan(backend.plan()); setCull({ view: "set" }); setBlurChecked(true);
  }
  // kw=1: Keyword keepers is opened, from More while sets are left to check
  if (q.get("kw") === "1") {
    const press = (bar: string) => document.querySelector<HTMLButtonElement>(`[data-bar="${bar}"], [data-bar-action="${bar}"]`)?.click();
    window.setTimeout(() => { press("more"); window.setTimeout(() => press("keywords"), 200); }, 800);
  }
}

function Harness({ entries: fixed, q, backend }: { entries: ImageEntry[]; q: URLSearchParams; backend: Backend }) {
  // window.__h.churn(): the photo list is a new array each time, as the app's is while a folder is read (the same photos)
  const [epoch, setEpoch] = useState(0);
  const entries = useMemo(() => fixed.slice(), [fixed, epoch]);
  useEffect(() => { (window as unknown as { __churn: () => void }).__churn = () => setEpoch((e) => e + 1); }, []);
  const cull = useCull();
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const selectionRef = useRef(selection); selectionRef.current = selection;
  const keyboardFocus = useRef<number | null>(null);
  const pickAnchor = useRef<number | null>(null);
  const shownRef = useRef<ImageEntry[]>([]);
  const navigation = useRef<{ move: (id: number | null, code: string) => number | null } | null>(null);
  const byId = useMemo(() => new Map(entries.map((i) => [i.imgid, i])), [entries]);
  const loader = useRef(new ThumbLoader((id) => byId.get(id), () => 256 * 1024 * 1024));
  const width = Number(q.get("width") ?? 1440), height = Number(q.get("height") ?? 900);

  const filling = cull.plan === null && cull.fill !== null && cull.fill.shown;
  // pre=1: before the timeline is shown (the 400 ms delay) the plain grid is on screen, as in the app
  const before = q.get("pre") === "1" && cull.plan === null && !filling;
  // compact=1: the set cards and the sections, as the app draws By set; else the wide arrangement
  const compact = q.get("compact") === "1" && cull.plan !== null;
  const blocks = useMemo(() => {
    const time = (i: ImageEntry) => exifSeconds(i.exif?.datetime);
    if (filling) return arrangeProvisional(entries, time);
    const review = { open: cull.open, sets: cull.sets, numbers: cull.numbers };
    return compact
      ? arrangeCompact(entries, cull.decisions, cull.chip, cull.collapsed, time, { ...review, sections: { blurChecked: cull.blurChecked, eyesChecked: cull.eyesChecked } })
      : arrange(entries, cull.decisions, cull.chip, cull.collapsed, time, review);
  }, [entries, filling, compact, cull.decisions, cull.chip, cull.collapsed, cull.open, cull.sets, cull.numbers, cull.blurChecked, cull.eyesChecked]);
  const shown = useMemo(() => displayedIds(blocks).map((id) => byId.get(id)!), [blocks, byId]);
  shownRef.current = shown;
  const { entries: reviewEntries } = useCullReview({ bySet: true, reviewList: entries, blocks, selection, setSelection: (s) => setSelection(s),
    selectionRef, keyboardFocus, pickAnchor, shownRef, onChanges: () => {} });

  const arranged = useMemo<Arranged>(() => ({
    blocks: blocks as Row[], announce: "", entries: reviewEntries,
    compact,
    onToggle: (key, alt) => {
      if (!compact || !key.startsWith("set:")) { toggleFold(key, alt); return; }
      const set = Number(key.slice(4));
      openSet(cullState().open === set ? null : set);
    },
    onFoldAll: (fold) => setFolds(setAll(cullState().collapsed, blocks.flatMap((r) => (r.kind === "header" && r.id === "set" ? [r.set!] : [])), fold)),
    onCompare: (g) => {
      const e = entries.find((i) => cullState().decisions.get(decisionKey(i.path, i.version))?.group === g
        && cullState().decisions.get(decisionKey(i.path, i.version))?.best)
        ?? entries.find((i) => cullState().decisions.get(decisionKey(i.path, i.version))?.group === g);
      if (e) window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: e.imgid, compare: true } }));
    },
    onCompareOf: (id) => window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: id, compare: true } })),
    onSelect: (ids, add) => { if (ids.length) pickAnchor.current = ids[0]; setSelection((old) => new Set(add ? [...old, ...ids] : ids)); },
    onFocusPhoto: (id) => { keyboardFocus.current = id; pickAnchor.current = id; setSelection(new Set([id])); },
    onShowAll: cull.chip === "all" ? undefined : () => setCull({ chip: "all" }),
  }), [blocks, compact, reviewEntries, cull.chip, byId]);

  const pick = (i: ImageEntry, e: React.MouseEvent) => {
    if (e.button !== 0) return;
    keyboardFocus.current = null;
    const from = e.shiftKey && !cmd(e) ? pickAnchor.current : null;
    if (!(from !== null && shownRef.current.some((x) => x.imgid === from))) pickAnchor.current = i.imgid;
    if (cmd(e)) { setSelection((old) => { const n = new Set(old); if (!n.delete(i.imgid)) n.add(i.imgid); return n; }); return; }
    if (from !== null) {
      const list = shownRef.current, a = list.findIndex((x) => x.imgid === from), b = list.findIndex((x) => x.imgid === i.imgid);
      if (a >= 0 && b >= 0) { setSelection(new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.imgid))); return; }
    }
    setSelection(new Set([i.imgid]));
  };
  // the arrows as App.tsx moves the grid's cursor
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector(".modal-backdrop, [role='menu']")) return;
      if (cmd(e) || e.altKey || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.code)) return;
      e.preventDefault();
      const list = shownRef.current, focused = keyboardFocus.current;
      const active = focused !== null && selectionRef.current.has(focused) ? focused : gridActivePhoto(list, selectionRef.current, pickAnchor.current)?.imgid ?? null;
      const next = navigation.current?.move(active, e.code) ?? null;
      if (next === null) return;
      keyboardFocus.current = next;
      if (e.shiftKey) {
        const from = pickAnchor.current ?? active ?? next;
        const a = list.findIndex((i) => i.imgid === from), b = list.findIndex((i) => i.imgid === next);
        if (a >= 0 && b >= 0) { pickAnchor.current = from; setSelection(new Set(list.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.imgid))); return; }
      }
      pickAnchor.current = next;
      setSelection(new Set([next]));
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  useEffect(() => {
    (window as unknown as { __h: unknown }).__h = { backend, state: cullState, select: (ids: number[], cursor?: number) => { keyboardFocus.current = cursor ?? ids[0] ?? null; pickAnchor.current = keyboardFocus.current; setSelection(new Set(ids)); } };
  }, []);

  return <div className="cr-root" style={{ width, height, display: "grid", gridTemplateColumns: "1fr 352px", gap: 8, padding: 8, boxSizing: "border-box" }}>
    <div className="cr-center" style={{ position: "relative", minHeight: 0, display: "flex", flexDirection: "column", background: "var(--panel)", borderRadius: 12, overflow: "hidden" }}>
      <CullReviewBar onChanges={() => {}} onRunAgain={() => {}} onClose={() => {}} announce={() => {}}
        keywording={{ all: entries, known: ["Places|Lake", "Trip"], write: async (changes) => changes.map(() => ({ status: "fulfilled", value: null })) }} />
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", ...underGrid(blocks, barShown(cullState()) !== null) } as React.CSSProperties} data-cull-area="">
        <Filmstrip images={before ? entries : shown} stackBadges={new Map()} pending={[]} empty="" current={null} loader={loader.current} height={150} grid gridSize={200}
                   gridViewKey="cull-review" gridFolderKey={null} restoreSavedGrid={false} readingGrid={false}
                   selection={selection} candidate={null} onPick={pick} onDouble={() => {}} onOpenKnown={() => {}}
                   onMenu={(e, id) => {
                     e.preventDefault();
                     const sel = selectionRef.current;
                     openMenu({ kind: "frame", x: e.clientX, y: e.clientY, ids: sel.has(id) && sel.size > 1 ? [...sel] : [id] });
                   }}
                   onMeta={() => {}} markPartners={new Map()} onMark={() => {}} onBackMenu={() => {}} navigation={navigation as never} arranged={before ? null : arranged}
                   onPress={(i, e) => pressPhoto(e, {
                     zone: (value) => { const sel = selectionRef.current; void dropOn(value, sel.size > 1 && sel.has(i.imgid) ? [...sel] : [i.imgid]); },
                     count: () => (selectionRef.current.size > 1 && selectionRef.current.has(i.imgid) ? selectionRef.current.size : 1), from: () => [], drop: () => {},
                   })} />
        <ReviewOverlays />
        {filling && <div className="activities"><CullPill onShow={() => {}} onReview={() => {}} /></div>}
      </div>
    </div>
    <div className="library-right-panels" style={{ display: "flex", flexDirection: "column", minHeight: 0, background: "var(--panel)", borderRadius: 12, overflow: "hidden" }} />
    <CullMenus />
    <CullDialogs />
  </div>;
}
