// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The book editor, a studio around the open book: the spreads down the left
// (moved by dragging), the book on its table in the middle with the layouts
// of its pages in a dock underneath, the book's photos along the bottom, and
// the inspector on the right (the spread and what is selected on it, the
// book, and what to know before printing). Photos are moved by hand
// (photoDrag.ts): from the strip onto a page, from page to page, onto the
// cover or a spread in the list, back to the strip to take one off. Every
// change goes to Rust as edits (books_layout.rs Op; bookEdits.ts makes them)
// and is saved at once; Undo puts the state before back. An assistant's
// change, seen by a 1 s poll of the book's revision, is one Undo step too.
// Proof shows the pages as the printer gets them (books_render.rs): turned as
// a book (Read) or flat with their bleed (As printed).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, ChevronRight, History as HistoryIcon, MessageSquare, PanelLeft, PanelRight, Plus, Printer, Redo2, Ruler, Undo2 } from "lucide-react";
import { BookExportDialog } from "./BookExport";
import { formatNumber, t } from "../i18n";
import type { Book, BookGeometry, BookOp, BookPhotoRef, BookSize, BookVersion, BookView as Saved } from "../bindings";
import type { BooksApi } from "./booksApi";
import { NO_HISTORY, aspectOf, coverCrop, pageGeom, pagePlan, pageRef, photosNear, pushed, redone, spreadOfPage, undone, usedPhotos, viewLabel, viewOfPage, views, type History } from "./bookModel";
import { type FocusDrag } from "./BookPage";
import { flushSync } from "react-dom";
import { BookStage, type Selection } from "./BookStage";
import { BookPrinted } from "./BookPrinted";
import { BookMediaContext, preloadCopies, releaseCopies } from "./bookMedia";
import { applyOps } from "./bookApply";
import { dragFrame, framesOf, framesOps, placeable, slotAtPoint, snapLines, type Box, type Grip } from "./bookFrames";
import { acrossGeoms, pageGeomFor } from "./bookLayout";
import {
  dropOnPageOps, layoutOps, moveOps, normal, pageOfPhoto, photoAt, placeOps, removeOps, slotAt, usage, viewDrop, PAGE_LAYOUTS,
  type Frame, type PageDrop,
} from "./bookEdits";
import { bookRects, glide, playFlip, type Rects } from "./bookFlip";
import { startPhotoDrag, dragging, type DragHost, type DragSource, type DropTarget } from "./photoDrag";
import { SpreadList, Pacing } from "./SpreadList";
import { LayoutDock, type DockPick } from "./LayoutDock";
import { PhotoStrip, type PhotoFilter } from "./PhotoStrip";
import { fixedText, type SmartApi } from "./bookSmart";
import { BookInspector, sizeLabel, type InspectorTab } from "./BookInspector";
import { SeverityMark, levelName } from "./CheckMark";

/** How long the pointer rests on a layout before the book shows it. */
const PREVIEW_DWELL_MS = 140;

export { sizeLabel };

const POLL_MS = 1000;
// the spreads either side of the one shown whose photos are read ahead
const PRELOAD_REACH = 3;
const TOAST_MS = 5000;

type Toast = { text: string; undo: boolean; error?: boolean; seq: number };
type Marks = { frames: Record<number, Record<number, string>>; pages: Record<number, string>; list: { index: number; ok: boolean } | null };
const NO_MARKS: Marks = { frames: {}, pages: {}, list: null };

/** The pages drawn together with page `n`: its spread, or the page alone. */
/** A function with one identity across renders that calls the latest `fn`, so a memoized panel is not drawn again
 * because a parent made a new closure. */
function useStable<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...a: A) => ref.current(...a), []);
}

function pagesWith(book: Book, n: number): number[] {
  if (spreadOfPage(book, n)) { const l = n % 2 === 0 ? n : n - 1; return [l, l + 1]; }
  return [n];
}

/** A page's geometry in `book` (a changed copy), for drawing a change before it is made. */
function geomIn(book: Book, geo: BookGeometry, n: number) {
  const sp = spreadOfPage(book, n);
  if (sp?.across) { const l = n % 2 === 0 ? n : n - 1; return acrossGeoms(book, geo, l, sp.across)[n - l]; }
  const plan = pagePlan(book, n);
  return plan ? pageGeomFor(book, geo, n, plan) : null;
}

/** How long a side column takes to slide in or out. */
const PANEL_MS = 260;

export function BookEditor({ api, smart, id, notice, onBack, chatOpen, onChat }: {
  api: BooksApi; id: string; onBack: () => void;
  /** Chat in Books (BooksChat.tsx): whether it shows, and its button */
  chatOpen?: boolean;
  onChat?: () => void;
  /** the smart side (bookSmart.ts): Eligible photos; none in a harness */
  smart?: SmartApi;
  /** said once when the book opens: what a smart draft kept and fixed */
  notice?: string;
}) {
  const [saved, setSaved] = useState<Saved | null>(null);
  const [loadError, setLoadError] = useState("");
  const [toast, setToast] = useState<Toast | null>(null);
  const [index, setIndex] = useState(2);
  const [turnTo, setTurnTo] = useState<{ index: number; seq: number } | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [photoSel, setPhotoSel] = useState<number | null>(null);
  const [history, setHistory] = useState<History>(NO_HISTORY);
  const [sizes, setSizes] = useState<BookSize[]>([]);
  const [focusDrag, setFocusDrag] = useState<FocusDrag | null>(null);
  // a frame being placed by hand: every frame on its page as it would be, and the lines it snapped to
  const [frameDrag, setFrameDrag] = useState<{ page: number; frames: Box[]; snap: { x: number | null; y: number | null } } | null>(null);
  const [versions, setVersions] = useState<BookVersion[] | null>(null);
  const [mode, setMode] = useState<"edit" | "proof">("edit");
  const [exporting, setExporting] = useState(false);
  const exportApi = useMemo(() => api.exportTargets && api.exportBook && api.pickFolder && api.onExportProgress
    ? { exportTargets: api.exportTargets, exportBook: api.exportBook, pickFolder: api.pickFolder, onExportProgress: api.onExportProgress } : null, [api]);
  const [proofView, setProofView] = useState<"read" | "printed">("read");
  // each visit to Proof asks again, for photos edited since
  const [proofSeq, setProofSeq] = useState(0);
  const [filter, setFilter] = useState<PhotoFilter>("all");
  const [tab, setTab] = useState<InspectorTab>("spread");
  const [dockSide, setDockSide] = useState<"left" | "right">("right");
  const [dockPreview, setDockPreview] = useState<DockPick | null>(null);
  const [dragPreview, setDragPreview] = useState<{ page: number; drop: PageDrop; photo: number; from: Frame | null } | null>(null);
  const [marks, setMarks] = useState<Marks>(NO_MARKS);
  const [cols, setCols] = useState({ left: true, right: true });
  const [guides, setGuides] = useState(true);
  // the panel sliding in, for its entrance animation
  const [opening, setOpening] = useState<"left" | "right" | null>(null);
  /** Opens or closes a side column. The columns change at once and what moved glides from where it was, by transform
   * only (books.css; BookStage glides the book): sliding the columns' widths laid out and painted the middle on every
   * frame, which WebKitGTK could not keep up with. */
  const togglePanel = (side: "left" | "right", open?: boolean) => {
    const was = side === "left" ? colsRef.current.left : colsRef.current.right;
    const want = open ?? !was;
    if (want === was) return;
    const moving = [...document.querySelectorAll<HTMLElement>(".bk-center .bk-where-row, .bk-center .bk-dock-row > *, .bk-center .bk-photos")];
    const before = moving.map((el) => el.getBoundingClientRect().left);
    flushSync(() => { setCols((c) => ({ ...c, [side]: want })); setOpening(want ? side : null); });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    moving.forEach((el, i) => {
      const dx = before[i] - el.getBoundingClientRect().left;
      if (Math.abs(dx) > 0.5) el.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: PANEL_MS, easing: "cubic-bezier(.2,.7,.2,1)" });
    });
  };
  const colsRef = useRef(cols);
  colsRef.current = cols;
  useEffect(() => {
    if (!opening) return;
    const id = setTimeout(() => setOpening(null), PANEL_MS + 40);
    return () => clearTimeout(id);
  }, [opening]);
  const savedRef = useRef<Saved | null>(null);
  savedRef.current = saved;
  const busy = useRef(false);
  const seq = useRef(0);
  const flipFrom = useRef<{ rects: Rects } | null>(null);
  const glideFrom = useRef<Rects | null>(null);

  useEffect(() => {
    let live = true;
    void api.read(id).then((v) => { if (live) setSaved(v); }).catch((e) => { if (live) setLoadError(String(e)); });
    void api.sizes().then((s) => { if (live) setSizes(s); });
    return () => { live = false; };
  }, [api, id]);

  const say = useCallback((text: string, opts: { undo?: boolean; error?: boolean } = {}) => {
    seq.current++;
    setToast(text ? { text, undo: !!opts.undo, error: opts.error, seq: seq.current } : null);
  }, []);
  useEffect(() => { if (notice) say(notice); }, [notice, say]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast((n) => (n?.seq === toast.seq ? null : n)), toast.error ? TOAST_MS * 2 : TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  // an assistant's change: read it, and make it one Undo step
  useEffect(() => {
    const timer = setInterval(() => {
      const cur = savedRef.current;
      if (!cur || busy.current || dragging()) return;
      void api.revision(id).then(async (rev) => {
        const now = savedRef.current;
        if (rev === null || !now || busy.current || rev <= now.book.revision) return;
        const next = await api.read(id);
        if (savedRef.current !== now) return;
        setHistory((h) => pushed(h, now.book, t("books.undo.outside")));
        setSaved(next);
        say(t("books.changedOutside"), { undo: true });
      }).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [api, id, say]);

  // the book's copies of its photos: read as they land, all read ahead
  useEffect(() => {
    if (!api.onMedia) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = api.onMedia((bid) => {
      if (bid !== id || timer) return;
      timer = setTimeout(() => {
        timer = null;
        const now = savedRef.current;
        if (!now || busy.current) return;
        void api.read(id).then((v) => {
          // only the copies changed: anything else comes through an edit or the poll
          if (savedRef.current === now && v.book.revision === now.book.revision) setSaved({ ...now, media: v.media, missing: v.missing, checks: v.checks });
        }).catch(() => {});
      }, 700);
    });
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [api, id]);
  const mediaSource = useMemo(() => (saved ? { api, book: id, media: saved.media } : null), [api, id, saved?.media]);
  // the copies go when the editor closes or shows another book; after the pages have let go of theirs
  useEffect(() => () => { setTimeout(() => releaseCopies(id), 0); }, [id]);

  const list = useMemo(() => (saved ? views(saved.book) : []), [saved]);
  const missing = useMemo(() => new Set(saved?.missing ?? []), [saved]);
  const used = useMemo(() => (saved ? usedPhotos(saved.book) : new Set<number>()), [saved]);
  const where = useMemo(() => (saved ? usage(saved.book) : new Map<number, string[]>()), [saved]);
  const clampedIndex = Math.min(index, Math.max(0, list.length - 1));
  const listLen = useRef(0);
  listLen.current = list.length;
  const indexRef = useRef(clampedIndex);
  indexRef.current = clampedIndex;
  // read ahead only the spreads near the one shown; the rest are read as they are turned to
  useEffect(() => {
    if (mediaSource && saved) preloadCopies(api, id, mediaSource.media, photosNear(saved.book, clampedIndex, PRELOAD_REACH));
  }, [api, id, mediaSource, saved?.book, clampedIndex]);

  // As printed has no stage to turn a leaf: it moves at once
  const flat = useRef(false);
  const go = useCallback((to: number) => {
    const i = Math.max(0, Math.min(to, listLen.current - 1));
    if (flat.current) { setIndex(i); return; }
    seq.current++; setTurnTo({ index: i, seq: seq.current });
  }, []);

  /** Makes a change; `toast` says it with an Undo button. Resolves whether it was made. */
  const apply = useCallback(async (ops: BookOp[], label: string, opts: { toast?: string | ((v: Saved) => string); flip?: Rects } = {}): Promise<boolean> => {
    const cur = savedRef.current;
    if (!cur || busy.current || !ops.length) return false;
    busy.current = true;
    try {
      const before = cur.book;
      if (opts.flip) flipFrom.current = { rects: opts.flip };
      const r = await api.apply(id, cur.book.revision, ops, label);
      setHistory((h) => pushed(h, before, label));
      const adaptedBefore = cur.geometry.adapted.length;
      setSaved(r.view);
      if (r.dropped) say(t("books.dropped", { n: r.dropped, count: formatNumber(r.dropped) }), { undo: true });
      else if (ops.some((o) => o.op === "set_binding" || o.op === "set_size") && r.view.geometry.adapted.length > adaptedBefore) {
        const n = r.view.geometry.adapted.length;
        say(t("books.adapted", { n, count: formatNumber(n) }), { undo: true });
      } else if (r.fixed?.length) say(fixedText(r.fixed), { undo: true });
      else if (opts.toast) say(typeof opts.toast === "function" ? opts.toast(r.view) : opts.toast, { undo: true });
      return true;
    } catch (e) {
      flipFrom.current = null;
      say(String(e), { error: true });
      return false;
    } finally {
      busy.current = false;
    }
  }, [api, id, say]);

  // photos fly to where a change put them, from where they were
  useLayoutEffect(() => {
    const f = flipFrom.current;
    flipFrom.current = null;
    if (f) playFlip(f.rects, used);
  }, [saved, used]);

  const lastPutBack = useRef(0);
  const putBack = useCallback(async (which: "undo" | "redo") => {
    const cur = savedRef.current;
    // one key press can arrive both as a key and as the menu's item
    if (!cur || busy.current || performance.now() - lastPutBack.current < 150) return;
    lastPutBack.current = performance.now();
    const step = which === "undo" ? undone(history, cur.book) : redone(history, cur.book);
    if (!step) return;
    busy.current = true;
    try {
      flipFrom.current = { rects: bookRects() };
      const v = await api.put({ ...step.book, id }, cur.book.revision, which === "undo" ? t("books.undo.label", { label: step.label }) : step.label);
      setHistory(step.history);
      setSaved(v);
      say(which === "undo" ? t("books.toast.undone", { label: step.label }) : t("books.toast.redone", { label: step.label }));
    } catch (e) {
      flipFrom.current = null;
      say(String(e), { error: true });
      // changed meanwhile: read the book as it is
      void api.read(id).then(setSaved).catch(() => {});
    } finally {
      busy.current = false;
    }
  }, [api, history, id, say]);

  const book = saved?.book;
  const view = list[clampedIndex] ?? list[0];
  const editing = mode === "edit";

  // a layout under the pointer, or a page growing under a held photo, drawn before it is made
  const shown: BookGeometry | null = useMemo(() => {
    if (!saved || !book) return null;
    const geo = saved.geometry;
    let ops: BookOp[] | null = null;
    let pages: number[] = [];
    if (frameDrag) {
      ops = framesOps(book, frameDrag.page, frameDrag.frames);
      pages = [frameDrag.page];
    } else if (dragPreview) {
      ops = dropOnPageOps(book, dragPreview.photo, dragPreview.from, dragPreview.page, dragPreview.drop);
      pages = pagesWith(book, dragPreview.page);
    } else if (dockPreview && editing) {
      ops = layoutOps(book, dockPreview.page, dockPreview.layout, used);
      pages = pagesWith(book, dockPreview.page);
    }
    if (!ops?.length) return geo;
    try {
      const next = applyOps(book, ops);
      return { ...geo, pages: geo.pages.map((p) => (pages.includes(p.number) ? geomIn(next, geo, p.number) ?? p : p)) };
    } catch {
      return geo;
    }
  }, [saved, book, dragPreview, dockPreview, frameDrag, editing, used]);
  useLayoutEffect(() => {
    const g = glideFrom.current;
    glideFrom.current = null;
    if (g) glide(g);
  }, [shown]);
  // a preview waits for the pointer to settle on a tile: sweeping across the tiles would redraw the
  // book once per tile
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (previewTimer.current) clearTimeout(previewTimer.current); }, []);
  // no preview until the pointer moves or a key is pressed: the editor can open under a resting
  // pointer, and the tile that lands beneath it would otherwise preview its layout unasked
  const armed = useRef(false);
  useEffect(() => {
    const arm = () => { armed.current = true; off(); };
    const off = () => { window.removeEventListener("pointermove", arm, true); window.removeEventListener("keydown", arm, true); };
    window.addEventListener("pointermove", arm, true);
    window.addEventListener("keydown", arm, true);
    return off;
  }, []);
  const dropPreview = () => {
    if (previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = null; }
    setDockPreview(null);
  };
  const showDock = (p: DockPick | null) => {
    if (previewTimer.current) { clearTimeout(previewTimer.current); previewTimer.current = null; }
    if (dragging() || (p && !armed.current)) return;
    const show = () => { previewTimer.current = null; glideFrom.current = bookRects(); setDockPreview(p); };
    if (p) previewTimer.current = setTimeout(show, PREVIEW_DWELL_MS);
    else show();
  };

  const chooseLayout = useCallback((p: DockPick) => {
    const cur = savedRef.current;
    if (!cur) return;
    const ops = layoutOps(cur.book, p.page, p.layout, usedPhotos(cur.book));
    if (ops === null) { say(t("books.needPhoto"), { error: true }); return; }
    dropPreview();
    const name = p.layout === "across" ? t("books.layout.across") : t(`books.layout.${p.layout}`);
    // a full page that would lose too much keeps its border (books_layout.rs effective): say so, or the click looks lost
    const toast = (v: Saved) => {
      const g = v.geometry.pages.find((q) => q.number === p.page);
      return p.layout === "full" && g && g.layout !== g.chosen ? t("books.page.fullFallback") : t("books.toast.layout", { layout: name });
    };
    void apply(ops, t("books.undo.layout"), { toast, flip: bookRects() });
  }, [apply, say]);

  const pageForKeys = (): number | null => {
    if (!view) return null;
    if (view.kind === "spread") return dockSide === "left" ? view.left! : view.right!;
    if (view.kind === "open") return view.right ?? null;
    if (view.kind === "close") return view.left ?? null;
    return null;
  };

  /** A photo from the strip onto the selected frame, or onto the spread in view. */
  const placeChosen = (photo: number) => {
    if (!book || !view) return;
    if (selection && selection.slot !== null && photoAt(book, { page: selection.page, slot: selection.slot }) !== null) {
      const f = { page: selection.page, slot: selection.slot };
      void apply(placeOps(book, photo, f), t("books.undo.photo"), { toast: f.page === 0 ? t("books.toast.cover") : t("books.toast.placed", { page: f.page }), flip: bookRects() });
      return;
    }
    if (selection && selection.page > 0) {
      const plan = pagePlan(book, selection.page);
      if (plan && (plan.layout === "blank" || plan.layout === "text")) {
        void apply(dropOnPageOps(book, photo, null, selection.page, { kind: "fill", layout: "full" }), t("books.undo.photo"),
          { toast: t("books.toast.placed", { page: selection.page }), flip: bookRects() });
        return;
      }
    }
    if (view.kind === "cover") { void apply(placeOps(book, photo, { page: 0, slot: 0 }), t("books.undo.photo"), { toast: t("books.toast.cover"), flip: bookRects() }); return; }
    const d = viewDrop(book, view);
    if (!d) { say(t("books.toast.noRoom"), { error: true }); return; }
    void apply(dropOnPageOps(book, photo, null, d.page, d.drop), t("books.undo.photo"), { toast: t("books.toast.placed", { page: d.page }), flip: bookRects() });
  };

  const takeOff = useCallback((f: Frame) => {
    const cur = savedRef.current;
    if (!cur) return;
    const ops = removeOps(cur.book, f);
    setSelection(null);
    void apply(ops, t("books.undo.takeOff"), { toast: f.page === 0 ? t("books.toast.offCover") : t("books.toast.takenOff", { page: f.page }), flip: bookRects() });
  }, [apply]);

  // keys: arrows turn, Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z (or Ctrl+Y) undo and redo, 1–5 and A choose a layout,
  // Enter places the chosen photo, Delete takes the selected one off, [ and ] fold the side columns, Escape lets go
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.closest("input, textarea, select, [contenteditable=true]") || document.querySelector(".modal-backdrop"))) return;
      if (dragging()) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key;
      if (mod && k.toLowerCase() === "z") { e.preventDefault(); void putBack(e.shiftKey ? "redo" : "undo"); return; }
      if (mod && k.toLowerCase() === "y") { e.preventDefault(); void putBack("redo"); return; }
      if (mod || e.altKey) return;
      const inList = !!el?.closest(".bk-list, .bk-photos-row, [role=radiogroup], [role=tablist], [role=toolbar]");
      if (k === "ArrowRight" && !inList) { e.preventDefault(); go(clampedIndex + 1); }
      else if (k === "ArrowLeft" && !inList) { e.preventDefault(); go(clampedIndex - 1); }
      else if (k === "g" || k === "G") { e.preventDefault(); setGuides((g) => !g); }
      else if (k === "[") { e.preventDefault(); togglePanel("left"); }
      else if (k === "]") { e.preventDefault(); togglePanel("right"); }
      else if (!editing) return;
      else if (/^[0-9]$/.test(k) && !el?.closest("button:not(.bk-print)")) {
        const page = pageForKeys();
        if (page !== null) { e.preventDefault(); chooseLayout({ page, layout: PAGE_LAYOUTS[(Number(k) + 9) % 10] }); }
      } else if ((k === "a" || k === "A") && view?.kind === "spread") { e.preventDefault(); chooseLayout({ page: view.left!, layout: "across" }); }
      else if (k === "Enter" && photoSel !== null && !el?.closest("button, [role=option], [role=button]")) { e.preventDefault(); placeChosen(photoSel); }
      else if ((k === "Delete" || k === "Backspace") && selection && selection.slot !== null && book && photoAt(book, { page: selection.page, slot: selection.slot }) !== null) {
        e.preventDefault(); takeOff({ page: selection.page, slot: selection.slot });
      } else if (k === "Escape" && (selection || photoSel !== null)) { e.preventDefault(); setSelection(null); setPhotoSel(null); }
    };
    // the Edit menu's Undo and Redo (on macOS the menu has the keys first)
    const onMenu = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id === "undo" || id === "redo") void putBack(id); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("books-menu", onMenu);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("books-menu", onMenu); };
  });

  // the drag engine asks the editor what the book is and what a drop means
  const host = useRef<DragHost | null>(null);
  host.current = !saved || !book ? null : {
    book: () => savedRef.current!.book,
    views: () => views(savedRef.current!.book),
    index: () => indexRef.current,
    slotAt: (page, fx, fy) => {
      const g = savedRef.current!.geometry;
      const x = fx * g.width_mm, y = fy * g.height_mm;
      const it = pageGeom(g, page)?.items.find((i) => i.kind === "photo" && x >= i.box.x && x <= i.box.x + i.box.w && y >= i.box.y && y <= i.box.y + i.box.h);
      return it && it.kind === "photo" ? it.slot : null;
    },
    mark: (src, tg) => setMarks(marksFor(savedRef.current!.book, src, tg)),
    preview: (page, drop, photo) => {
      const b = savedRef.current!.book;
      const next = page === null || !drop ? null : { page, drop, photo, from: srcRef.current?.kind === "frame" ? srcRef.current.frame : null };
      if (JSON.stringify(next) === JSON.stringify(dragPreviewRef.current)) return;
      void b;
      glideFrom.current = bookRects();
      dragPreviewRef.current = next;
      setDragPreview(next);
    },
    turn: (dir) => go(indexRef.current + dir),
    drop: (src, tg, ghost) => dropPhoto(src, tg, ghost),
    end: () => { srcRef.current = null; dragPreviewRef.current = null; setDragPreview(null); setMarks(NO_MARKS); },
  };
  const dragPreviewRef = useRef<typeof dragPreview>(null);
  const srcRef = useRef<DragSource | null>(null);

  const dropPhoto = (src: DragSource, tg: DropTarget, ghost: DOMRect): boolean => {
    const cur = savedRef.current;
    if (!cur) return false;
    const b = cur.book;
    const from = src.kind === "frame" ? src.frame : null;
    const placed = (n: number) => (n === 0 ? t("books.toast.cover") : t("books.toast.placed", { page: n }));
    let ops: BookOp[] = [];
    let label = t("books.undo.photo");
    let toastText = "";
    let land: Frame | null = null;
    switch (tg.kind) {
      case "slot": {
        if (from) { ops = moveOps(b, from, tg.frame); label = t("books.undo.swap"); toastText = t("books.toast.swapped"); }
        else {
          const there = photoAt(b, tg.frame);
          ops = placeOps(b, src.photo, tg.frame);
          toastText = tg.frame.page === 0 ? t("books.toast.cover") : there !== null ? t("books.toast.replaced", { page: tg.frame.page }) : placed(tg.frame.page);
        }
        land = tg.frame;
        break;
      }
      case "page": {
        ops = dropOnPageOps(b, src.photo, from, tg.page, tg.drop);
        if (tg.drop.kind === "grow") { label = t("books.undo.layout"); toastText = t("books.toast.grew", { page: tg.page }); }
        else toastText = placed(tg.page);
        break;
      }
      case "cover": {
        ops = from && b.cover.photo ? moveOps(b, from, { page: 0, slot: 0 }) : placeOps(b, src.photo, { page: 0, slot: 0 });
        toastText = t("books.toast.cover");
        break;
      }
      case "view": {
        const v = views(b)[tg.index];
        const d = v ? viewDrop(b, v) : null;
        if (!d) return false;
        ops = dropOnPageOps(b, src.photo, from, d.page, d.drop);
        toastText = placed(d.page);
        break;
      }
      case "tray": {
        if (!from) return false;
        ops = removeOps(b, from);
        label = t("books.undo.takeOff");
        toastText = from.page === 0 ? t("books.toast.offCover") : t("books.toast.takenOff", { page: normal(b, from).page });
        break;
      }
      default: return false;
    }
    if (!ops.length) return false;
    const rects = bookRects();
    const img = document.querySelector<HTMLImageElement>(`.bk-photos-row [data-photo="${src.photo}"] img, .bk-stage .bk-photo[data-photo="${src.photo}"] img`);
    rects.set(src.photo, { rect: ghost, src: img?.getAttribute("src") ?? null });
    setSelection(land && tg.kind === "slot" ? { page: land.page, slot: land.slot } : null);
    setPhotoSel(null);
    void apply(ops, label, { toast: toastText, flip: rects });
    return true;
  };

  const begin = (src: DragSource, e: PointerEvent, x0: number, y0: number, origin: HTMLElement) => {
    if (!host.current) return;
    srcRef.current = src;
    dropPreview();
    startPhotoDrag(e, x0, y0, src, origin, host.current);
  };

  // a photo in the strip: a click chooses it, a drag carries it
  const stripDown = (photo: number, e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !book) return;
    const origin = e.currentTarget;
    const x0 = e.clientX, y0 = e.clientY;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!(ev.buttons & 1)) { off(); return; }
      if (started || !editing || Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      started = true;
      off();
      begin({ kind: "strip", photo }, ev, x0, y0, origin);
    };
    const up = () => {
      off();
      if (started) return;
      if (!editing) {
        const p = pageOfPhoto(book, photo);
        if (p !== null) go(viewOfPage(book, p));
        return;
      }
      setSelection(null);
      setPhotoSel((s) => (s === photo ? null : photo));
      if (tab !== "spread") setTab("spread");
    };
    const off = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const stripKey = (photo: number, e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && editing) { e.preventDefault(); e.stopPropagation(); placeChosen(photo); }
    else if (e.key === " ") { e.preventDefault(); setSelection(null); setPhotoSel((s) => (s === photo ? null : photo)); }
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const el = e.key === "ArrowRight" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
      (el as HTMLElement | null)?.focus();
    }
  };

  // a photo on a page: a click selects it; dragging a selected photo that is cropped moves what stays in view,
  // dragging any other (or a selected one by its grip) carries it
  const photoDown = (page: number, slot: number, e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !book || !saved || !editing) return;
    const geo = saved.geometry;
    const f = normal(book, { page, slot });
    const photo = photoAt(book, f);
    if (photo === null) return;
    const el = e.currentTarget;
    const x0 = e.clientX, y0 = e.clientY;
    const owner = f.page;
    const item = pageGeom(geo, owner)?.items.find((it) => it.kind === "photo" && it.slot === slot);
    const crops = !!item && item.kind === "photo" && (item.crop.w < 0.999 || item.crop.h < 0.999);
    const isSel = !!selection && selection.slot !== null && normal(book, { page: selection.page, slot: selection.slot }).page === owner && selection.slot === slot;
    const onGrip = !!(e.target as HTMLElement).closest(".bk-grip");
    const handle = (e.target as HTMLElement).closest<HTMLElement>("[data-handle]")?.dataset.handle as Grip | undefined;
    if (isSel && (onGrip || handle) && placeable(book, owner)) {
      placeFrame(owner, slot, handle ?? "move", e, photo, f, el);
      return;
    }
    if (isSel && crops && !onGrip && item && item.kind === "photo") {
      // pan: what stays in view follows the pointer
      const rect = el.getBoundingClientRect();
      const across = !!spreadOfPage(book, page)?.across;
      const start = (slotAt(book, f)?.focus ?? [0.5, 0.5]) as [number, number];
      const ref = book.photos[photo];
      const crop0 = coverCrop(ref ? aspectOf(ref) : 1.5, item.box.w * (across ? 1 : 1), item.box.h, start);
      const wpx = across ? rect.width * 2 : rect.width;
      let moved = false;
      let focus = start;
      el.setPointerCapture(e.pointerId);
      document.body.classList.add("bk-panning");
      const move = (ev: PointerEvent) => {
        if (!(ev.buttons & 1)) { moved = false; up(); setFocusDrag(null); return; }
        const dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (!moved && Math.hypot(dx, dy) < 3) return;
        moved = true;
        focus = [Math.min(1, Math.max(0, start[0] - (dx / wpx) * crop0.w)), Math.min(1, Math.max(0, start[1] - (dy / rect.height) * crop0.h))];
        setFocusDrag({ page: owner, slot, focus });
      };
      const up = () => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        document.body.classList.remove("bk-panning");
        if (!moved) return;
        const target = owner === 0 ? "cover" : spreadOfPage(book, owner) ? { spread: spreadOfPage(book, owner)!.id, side: (owner - 2) % 2 } : pageRef(book, owner);
        void apply([{ op: "set_focus", page: target as never, slot, focus }], t("books.undo.focus")).finally(() => setFocusDrag(null));
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
      return;
    }
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!(ev.buttons & 1)) { off(); return; }
      if (started || Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
      started = true;
      off();
      begin({ kind: "frame", photo, frame: f }, ev, x0, y0, el);
    };
    const up = () => {
      off();
      if (started) return;
      setPhotoSel(null);
      setSelection({ page, slot });
      setDockSide(page % 2 === 0 ? "left" : "right");
      if (tab !== "spread") setTab("spread");
    };
    const off = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // a selected photo's frame moved by its handle or resized by its edges, live, snapping to the page's lines (Alt: no
  // snapping, Shift: a corner keeps the shape); let go over another photo on a layout to swap the two, or carry it off
  // the page to put it elsewhere. Anything else places the page by hand.
  const placeFrame = (page: number, slot: number, grip: Grip, e: ReactPointerEvent<HTMLDivElement>, photo: number, f: Frame, el: HTMLElement) => {
    const cur = savedRef.current;
    const pageEl = el.closest<HTMLElement>(".bk-page");
    if (!cur || !pageEl) return;
    const geo = cur.geometry;
    const r = pageEl.getBoundingClientRect();
    const mm = geo.width_mm / r.width;
    const start = framesOf(pageGeom(geo, page));
    if (!start[slot]) return;
    const lines = snapLines(cur.book, page, geo.width_mm, geo.height_mm, geo.bleed_mm, start.filter((_, i) => i !== slot));
    const none = { x: [], y: [] };
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    let frames = start;
    e.preventDefault();
    e.stopPropagation();
    document.body.classList.add("bk-framing");
    const off = () => {
      document.body.classList.remove("bk-framing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
    const move = (ev: PointerEvent) => {
      if (!(ev.buttons & 1)) { cancel(); return; }
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 3) return;
      moved = true;
      const away = 28;
      if (grip === "move" && (ev.clientX < r.left - away || ev.clientX > r.right + away || ev.clientY < r.top - away || ev.clientY > r.bottom + away)) {
        // off the page: carried like any photo, to another page, the strip or the cover
        off();
        setFrameDrag(null);
        begin({ kind: "frame", photo, frame: f }, ev, x0, y0, el);
        return;
      }
      const { box, snapped } = dragFrame(start[slot], grip, (ev.clientX - x0) * mm, (ev.clientY - y0) * mm, ev.altKey ? none : lines, 8 * mm, ev.shiftKey);
      frames = start.map((b, i) => (i === slot ? box : b));
      setFrameDrag({ page, frames, snap: snapped });
    };
    const up = (ev: PointerEvent) => {
      off();
      if (!moved) { setFrameDrag(null); return; }
      const b = savedRef.current?.book;
      if (!b) { setFrameDrag(null); return; }
      if (grip === "move" && pagePlan(b, page)?.layout !== "free") {
        const other = slotAtPoint(start, (ev.clientX - r.left) * mm, (ev.clientY - r.top) * mm, slot);
        if (other !== null) {
          setFrameDrag(null);
          void apply(moveOps(b, f, { page, slot: other }), t("books.undo.swap"), { toast: t("books.toast.swapped"), flip: bookRects() });
          setSelection({ page, slot: other });
          return;
        }
      }
      void apply(framesOps(b, page, frames), t("books.undo.frame")).finally(() => setFrameDrag(null));
    };
    const cancel = () => { off(); setFrameDrag(null); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };

  // the panels are memoized: these keep one identity while the pointer moves, and call the latest code
  const showDockStable = useStable(showDock);
  const stripDownStable = useStable(stripDown);
  const stripKeyStable = useStable(stripKey);
  const addPhoto = useStable((photo: BookPhotoRef) => void apply([{ op: "add_photos", photos: [photo] }], t("books.undo.addPhotos"), { toast: t("books.eligible.added") }));
  const moveSpread = useStable((spread: string, to: number) => {
    void apply([{ op: "move_spread", spread, to }], t("books.undo.move"), { toast: t("books.toast.moved", { n: to + 1 }) }).then((ok) => { if (ok) go(to + 2); });
  });
  const addSpreadAtEnd = useStable(() => {
    const n = book?.spreads.length ?? 0;
    void apply([{ op: "add_spread", after: book?.spreads[n - 1]?.id ?? null }], t("books.undo.add")).then((ok) => { if (ok) go(n + 2); });
  });
  const duplicateSpread = useStable((spread: string) => {
    const at = book?.spreads.findIndex((s) => s.id === spread) ?? -1;
    void apply([{ op: "duplicate_spread", spread }], t("books.undo.duplicate"), { toast: t("books.toast.duplicated") }).then((ok) => { if (ok) go(at + 3); });
  });
  const removeSpread = useStable((spread: string) => { void apply([{ op: "remove_spread", spread }], t("books.undo.remove"), { toast: t("books.toast.removed") }); });

  if (loadError && !saved) return <div className="bk-editor bk-loading-editor"><p className="bk-error" role="alert">{loadError}</p><button type="button" className="btn" onClick={onBack}>{t("books.back")}</button></div>;
  if (!saved || !book || !shown || !view) return <div className="bk-editor" aria-busy="true" />;
  const { geometry: geo, checks } = saved;

  const select = (page: number, slot: number | null) => {
    setPhotoSel(null);
    setSelection({ page, slot: slot ?? (page === 0 || pagePlan(book, page)?.photos?.length || spreadOfPage(book, page)?.across ? 0 : null) });
    if (page > 0) setDockSide(page % 2 === 0 || page === 2 + 2 * book.spreads.length ? "left" : "right");
    if (tab !== "spread") setTab("spread");
  };

  const proof = mode === "proof" ? { id, revision: book.revision, seq: proofSeq } : null;
  flat.current = mode === "proof" && proofView === "printed";
  const setModeTo = (m: "edit" | "proof") => {
    if (m === mode) return;
    if (m === "proof") { setProofSeq((n) => n + 1); setSelection(null); setPhotoSel(null); dropPreview(); }
    setMode(m);
  };
  const count = { must_fix: 0, warning: 0, note: 0 };
  checks.forEach((c) => count[c.level]++);
  const pages = 2 + 2 * book.spreads.length;
  const size = sizes.find((s) => s.id === book.size);
  const spreadsN = book.spreads.length;
  const whereText = view.kind === "cover" || view.kind === "back" ? viewLabel(view, t)
    : view.kind === "spread" ? t("books.where.spread", { n: clampedIndex - 1, total: spreadsN, first: view.left, second: view.right })
      : t("books.view.page", { page: view.left ?? view.right });
  const previewTag = dockPreview && editing
    ? { page: dockPreview.page, label: dockPreview.layout === "across" ? t("books.layout.across") : t(`books.layout.${dockPreview.layout}`), across: dockPreview.layout === "across" }
    : dragPreview ? { page: dragPreview.page, label: t("books.layout.two"), across: false } : null;
  const addAfter = view.kind === "spread" ? view.spread! : view.kind === "close" || view.kind === "back" ? book.spreads[spreadsN - 1]?.id ?? null : null;

  return (
    <BookMediaContext.Provider value={mediaSource}>
    <div className={`bk-editor${cols.left ? "" : " no-left"}${cols.right ? "" : " no-right"}${opening ? ` opening-${opening}` : ""}${editing ? "" : " proofing"}`}>
      <header className="bk-top">
        <button type="button" className="bk-back" onClick={onBack}><ChevronLeft size={15} />{t("books.back")}</button>
        <span className="bk-vsep" />
        <div className="bk-titleblock">
          <span className="bk-title">{book.title || t("books.untitled")}</span>
          <span className="bk-meta num">{[t(`books.binding.${book.binding}.name`), size ? sizeLabel(size) : null, t("books.pageCount", { n: pages, count: formatNumber(pages) })].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="bk-seg" role="radiogroup" aria-label={t("books.mode.label")}>
          {(["edit", "proof"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setModeTo(m)}>{t(`books.mode.${m}`)}</button>
          ))}
        </div>
        <span className="bk-gap" />
        <button type="button" className="bk-chkchip" onClick={() => { setTab("print"); togglePanel("right", true); }}
                aria-label={t("books.checks.summary", { must: count.must_fix, warn: count.warning, note: count.note })}>
          {(["must_fix", "warning", "note"] as const).map((l) => <span key={l} className={`c lv-${l}${count[l] ? "" : " zero"}`} title={levelName(l)}><SeverityMark level={l} size={13} />{formatNumber(count[l])}</span>)}
        </button>
        <span className="bk-vsep" />
        <button type="button" className="bk-ib" disabled={!history.past.length} onClick={() => void putBack("undo")} aria-label={t("books.undo.button")}
                title={history.past.length ? t("books.undo.tip", { label: history.past[history.past.length - 1].label }) : t("books.undo.button")}><Undo2 size={16} /></button>
        <button type="button" className="bk-ib" disabled={!history.future.length} onClick={() => void putBack("redo")} aria-label={t("books.redo.button")} title={t("books.redo.button")}><Redo2 size={16} /></button>
        <div className="bk-versions">
          <button type="button" className="bk-tbtn" aria-expanded={!!versions} onClick={() => { if (versions) setVersions(null); else void api.versions(id).then(setVersions); }}><HistoryIcon size={14} />{t("books.versions.button")}</button>
          {versions && (
            <div className="context-menu bk-versions-menu" role="menu">
              {!versions.length && <div className="bk-versions-empty">{t("books.versions.none")}</div>}
              {versions.slice(0, 30).map((v) => (
                <button key={v.name} type="button" role="menuitem" onClick={() => {
                  setVersions(null);
                  const cur = savedRef.current;
                  if (!cur) return;
                  void api.restore(id, v.name, cur.book.revision).then((nv) => { setHistory((h) => pushed(h, cur.book, t("books.undo.restore"))); setSaved(nv); }).catch((e) => say(String(e), { error: true }));
                }}>
                  <span>{t("books.versions.revision", { n: v.revision })}{v.before_assistant ? ` · ${t("books.versions.beforeAssistant")}` : ""}</span>
                  <small>{v.label}</small>
                </button>
              ))}
            </div>
          )}
        </div>
        {onChat && <button type="button" className="bk-tbtn" aria-expanded={!!chatOpen} onClick={onChat}><MessageSquare size={14} />{t("books.chat.button")}</button>}
        {exportApi && <button type="button" className="bk-tbtn primary" onClick={() => setExporting(true)}><Printer size={14} />{t("books.export.button")}</button>}
        <span className="bk-vsep" />
        <button type="button" className="bk-ib" aria-pressed={guides} disabled={!editing} onClick={() => setGuides((g) => !g)} aria-label={t("books.guides.button")}
                title={`${t("books.guides.tip")} (G)`}><Ruler size={16} /></button>
        <button type="button" className="bk-ib" aria-pressed={cols.left} onClick={() => togglePanel("left")} aria-label={t("books.panels.left")} title={`${t("books.panels.left")} ([)`}><PanelLeft size={16} /></button>
        <button type="button" className="bk-ib" aria-pressed={cols.right} onClick={() => togglePanel("right")} aria-label={t("books.panels.right")} title={`${t("books.panels.right")} (])`}><PanelRight size={16} /></button>
      </header>

      <aside className="bk-left" aria-label={t("books.strip.label")} inert={!cols.left} aria-hidden={!cols.left || undefined}>
        <div className="bk-left-head">
          <h2>{t("books.strip.label")} <span className="num">{formatNumber(spreadsN)}</span></h2>
          {/* kept in Proof, unseen, so nothing below it moves */}
          <button type="button" className="bk-ib" aria-label={t("books.strip.add")} title={t("books.strip.add")} disabled={!editing} style={editing ? undefined : { visibility: "hidden" }}
                              onClick={() => { const at = addAfter ? book.spreads.findIndex((s) => s.id === addAfter) + 1 : 0; void apply([{ op: "add_spread", after: addAfter }], t("books.undo.add")).then((ok) => { if (ok) go(at + 2); }); }}><Plus size={15} /></button>
        </div>
        <Pacing book={book} list={list} index={clampedIndex} onGo={go} />
        <SpreadList api={api} book={book} geo={geo} list={list} index={clampedIndex} checks={checks} missing={missing} editable={editing} dropOn={marks.list}
                    onGo={go} onMove={moveSpread} onAdd={addSpreadAtEnd} onDuplicate={duplicateSpread} onRemove={removeSpread} />
      </aside>

      <main className="bk-center">
        <div className="bk-where-row"><span className="bk-where" aria-live="polite">{whereText}</span></div>
        <div className="bk-stage-wrap">
          {proof && proofView === "printed"
            ? <BookPrinted api={api} geo={geo} view={view} proof={proof} />
            : <BookStage api={api} book={book} geo={shown} list={list} index={clampedIndex} missing={missing} selection={selection}
                         focusDrag={focusDrag} proof={proof} snap={frameDrag ? { page: frameDrag.page, ...frameDrag.snap } : null} marks={marks.frames} pageMark={marks.pages} preview={previewTag} guides={guides && editing}
                         onSelect={select} onPhotoPointerDown={photoDown}
                         onTurned={(i) => { setIndex(i); setSelection(null); setFocusDrag(null); dropPreview(); }} turnTo={turnTo} />}
          <button type="button" className="bk-rnav prev" disabled={clampedIndex === 0} onClick={() => go(clampedIndex - 1)} aria-label={t("books.nav.back")}><ChevronLeft size={18} /></button>
          <button type="button" className="bk-rnav next" disabled={clampedIndex >= list.length - 1} onClick={() => go(clampedIndex + 1)}
                  aria-label={clampedIndex === 0 ? t("books.nav.open") : t("books.nav.next")}><ChevronRight size={18} /></button>
          {toast && (
            <div className={`bk-toast${toast.error ? " error" : ""}`} role={toast.error ? "alert" : "status"} key={toast.seq}>
              <span>{toast.text}</span>
              {toast.undo && history.past.length > 0 && <button type="button" onClick={() => { setToast(null); void putBack("undo"); }}>{t("books.undo.button")}</button>}
            </div>
          )}
        </div>
        <div className="bk-dock-row">
          {editing
            ? (view.kind === "cover"
                ? <p className="bk-dock-note">{t("books.cover.dock")} {t("books.cover.spin")}</p>
                : <LayoutDock api={api} book={book} geo={geo} view={view} used={used} missing={missing} side={dockSide} onSide={setDockSide} onPreview={showDockStable} onPick={chooseLayout} />)
            : (
              <div className="bk-proofbar">
                <div className="bk-seg" role="radiogroup" aria-label={t("books.proof.viewLabel")}>
                  {(["read", "printed"] as const).map((v) => <button key={v} type="button" role="radio" aria-checked={proofView === v} onClick={() => setProofView(v)}>{t(`books.proof.${v}`)}</button>)}
                </div>
                <p className="bk-dock-note">{proofView === "printed" ? (view.kind === "cover" ? t("books.proof.coverFront") : t("books.proof.printedHint")) : t("books.proof.readHint")}</p>
                {proofView === "printed" && (
                  <ul className="bk-legend">
                    <li><span className="bk-legend-trim" aria-hidden="true" />{t("books.proof.legendTrim")}</li>
                    <li><span className="bk-legend-bleed" aria-hidden="true" />{t("books.proof.legendBleed")}</li>
                  </ul>
                )}
              </div>
            )}
        </div>
        <PhotoStrip api={api} book={book} usage={where} missing={missing} media={saved.media} filter={filter} onFilter={setFilter}
                    eligible={smart} onAdd={addPhoto} selected={photoSel} editable={editing} onDown={stripDownStable} onKey={stripKeyStable} />
      </main>

      {/* kept while closed: the column slides shut over it, and opening it again draws nothing new */}
      <div className="bk-side-host" inert={!cols.right} aria-hidden={!cols.right || undefined}>
        <BookInspector tab={tab} onTab={setTab} api={api} saved={saved} sizes={sizes} view={view} index={clampedIndex} count={list.length}
                       selection={selection} photoSel={photoSel} usage={where}
                       apply={(ops, label, opts) => void apply(ops, label, opts)}
                       onNav={(by) => go(clampedIndex + by)} onOpen={() => go(1)} onShow={(p) => go(viewOfPage(book, p))}
                       onTakeOff={takeOff} onSlot={(page, slot) => setSelection({ page, slot })}
                       onLayoutPreview={showDock} onLayoutPick={chooseLayout}
                       onResetFocus={(f) => {
                         const n = normal(book, f);
                         const target = n.page === 0 ? "cover" : spreadOfPage(book, n.page) ? { spread: spreadOfPage(book, n.page)!.id, side: (n.page - 2) % 2 } : pageRef(book, n.page);
                         void apply([{ op: "set_focus", page: target as never, slot: n.slot, focus: [0.5, 0.5] }], t("books.undo.focus"));
                       }} />
      </div>

    </div>
    {/* outside .bk-editor, whose button reset would undo the dialog's buttons */}
    {exporting && exportApi && <BookExportDialog api={exportApi} id={id} paper={saved?.book.paper ?? ""}
                                                   onPaper={(paper) => apply([{ op: "set_paper", paper }], t("books.paper.label"))} onClose={() => setExporting(false)} />}
    </BookMediaContext.Provider>
  );
}

/** What a held photo highlights: the frame it came from, and where it would go. */
function marksFor(book: Book, src: DragSource, tg: DropTarget | null): Marks {
  const frames: Record<number, Record<number, string>> = {};
  const pages: Record<number, string> = {};
  const mark = (f: Frame, cls: string) => {
    const n = normal(book, f);
    const across = !!spreadOfPage(book, n.page)?.across && n.page > 0;
    for (const p of across ? [n.page, n.page + 1] : [n.page]) frames[p] = { ...(frames[p] ?? {}), [n.slot]: cls };
  };
  if (src.kind === "frame") mark(src.frame, "lifted");
  let list: Marks["list"] = null;
  switch (tg?.kind) {
    case "slot": mark(tg.frame, src.kind === "frame" ? "t-swap" : photoAt(book, tg.frame) !== null ? "t-replace" : "t-place"); break;
    case "page": pages[tg.page] = tg.drop.kind === "full" ? "t-no" : tg.drop.kind === "grow" ? "t-grow" : "t-fill"; break;
    case "cover": if (book.cover.photo) mark({ page: 0, slot: 0 }, src.kind === "frame" ? "t-swap" : "t-replace"); else pages[0] = "t-fill"; break;
    case "view": { const v = views(book)[tg.index]; list = { index: tg.index, ok: !!v && !!viewDrop(book, v) }; break; }
    case "tray": break;
  }
  return { frames, pages, list };
}
