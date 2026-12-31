// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The open book, the biggest thing in the editor: two facing pages, or the
// closed book with its cover; a leaf that turns about the spine, lit as it
// lifts and casting its shadow on the page below; and the binding's look: the
// fold's shade, the page edges thickening on the side read, boards behind a
// hardcover, staples in a zine's centre spread. A turn waits (briefly) for
// the next pages' pictures to be decoded, then runs frame by frame, so it
// never shows a page drawing itself. Pages turn from the arrows, the strip,
// a click on a page's outer edge, or by dragging that edge; the cover opens
// the same way and the book slides to the middle as it does. Reduced motion
// turns pages at once. Sizes come from the stage's own box (ResizeObserver),
// so the stage never makes its surroundings move. The book lies on a dark,
// spotlit table: the pages lie flat, the shade deepens into the gutter as the
// binding makes it, the block of pages thickens on the side already read, and
// the boards cast a shadow. Only the turning leaf is drawn in 3D: a paper
// page with WebGL (bookLeafGl.ts), from the pages as the printer gets them;
// a board, or a page whose picture is not ready, as bent page elements.
import { useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { t } from "../i18n";
import type { Book, BookGeometry } from "../bindings";
import type { BooksApi } from "./booksApi";
import { BINDING_LOOK, pageGeom, type BookView } from "./bookModel";
import { BookPage, type FocusDrag } from "./BookPage";
import { loadProof, screenPxPerMm, type ProofSource } from "./bookProof";
import { BookMediaContext, copiesReady } from "./bookMedia";
import { BackCover, BookClosed, REST } from "./BookClosed";
import { installNoise } from "./paperNoise";
import { LeafGl, leafFrame, shadeCss } from "./bookLeafGl";

/** how long the closed book takes to straighten before its cover opens */
const STRAIGHTEN_MS = 300;

const TURN_MS = 720;
/** the longest a turn waits for its pictures */
const READY_MS = 400;

export type Selection = { page: number; slot: number | null } | null;

/** `gl`: the leaf's two faces as page pictures the WebGL leaf holds; null turns the page elements */
type Turn = { from: number; to: number; drag: boolean; gl: { front: string; back: string } | null };

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/** A view's side: a page number, null for the inside of a cover, undefined when the closed book has no such side. */
function side(v: BookView, s: "left" | "right"): number | null | undefined {
  if (v.kind === "cover" && s === "left") return undefined;
  if (v.kind === "back") return s === "left" ? BACK : undefined;
  return s === "left" ? v.left : v.right;
}

/** The outside of the back board, as a side of a view: never a printed page. */
const BACK = -1;

/** A view of the book shut: on its front cover, or turned over on its back. */
const isShut = (v: BookView | undefined) => v?.kind === "cover" || v?.kind === "back";

/** How far the book slides so a closed book sits in the middle, in pages. */
const shiftOf = (v: BookView | undefined) => (v?.kind === "cover" ? -0.5 : v?.kind === "back" ? 0.5 : 0);

/** How far, in degrees, a turning page's outer edge runs ahead of its spine edge at its most bent, spread
 *  evenly over its strips so it curves like an arc: thin paper bends most, a layflat's thick leaves least. */
const BEND: Record<Book["binding"], number> = { hardcover: 34, layflat: 14, softcover: 42, zine: 46 };
/** Strips a paper page turns in; a board (the cover, an inside cover, the back) turns stiff, in one. */
const STRIPS = 5;

/** How thick each binding's block of pages looks open on the table. The pages lie flat, curved by their shade alone:
 * pages tilted in 3D met the turning leaf and each other at the fold, and WebKitGTK drew seams there. */
const OPEN: Record<Book["binding"], { thick: number }> = {
  hardcover: { thick: 1 },
  layflat: { thick: 1.35 },
  softcover: { thick: 0.6 },
  zine: { thick: 0.25 },
};

/** How long the stage's size must hold still, while it is being dragged, before the book is drawn again at it. */
const SETTLE_MS = 160;
/** How long the book glides to its place when the stage jumps to a new size (a side column, BookEditor PANEL_MS). */
const GLIDE_MS = 260;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The fold's shade, darkest at the spine: a hard cover's pages curve and catch light just past it. */
const shadeOf = shadeCss;

/** The height of a page that fits a stage of `w` by `h`, leaving room for the arrows and the block of pages. */
function pageHeightFor(w: number, h: number, aspect: number, maxStack: number) {
  return Math.max(0, Math.min(h - 96, (w - 2 * (maxStack + 14) - 132) / 2 / aspect, 760 / aspect));
}

export function BookStage({ api, book, geo, list, index, missing, selection, focusDrag, proof, marks, pageMark, preview, guides, snap, onSelect, onPhotoPointerDown, onTurned, turnTo }: {
  api: BooksApi; book: Book; geo: BookGeometry; list: BookView[]; index: number; missing: ReadonlySet<number>;
  selection: Selection; focusDrag: FocusDrag | null;
  /** classes a drag gives frames (by page, then slot) and pages */
  marks?: Record<number, Record<number, string>>;
  pageMark?: Record<number, string>;
  /** a layout drawn on a page before it is chosen: its name, over the page (or over the fold for Across both pages) */
  preview?: { page: number; label: string; across: boolean } | null;
  /** draw the print guides on the pages at rest */
  guides?: boolean;
  /** the lines a frame being placed by hand snapped to, on its page */
  snap?: { page: number; x: number | null; y: number | null } | null;
  /** Proof's Read: the pages as the printer gets them, nothing to select */
  proof?: Omit<ProofSource, "pxPerMm" | "bleed"> | null;
  onSelect: (page: number, slot: number | null) => void;
  onPhotoPointerDown: (page: number, slot: number, e: ReactPointerEvent<HTMLDivElement>) => void;
  onTurned: (index: number) => void;
  /** a request to turn to a view (the strip, the arrows, a check) */
  turnTo: { index: number; seq: number } | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const bookEl = useRef<HTMLDivElement>(null);
  // the turning leaf, in strips from the spine out: each hinged on the last, so a paper page bends as it turns
  const segs = useRef<(HTMLDivElement | null)[]>([]);
  const frontLights = useRef<(HTMLDivElement | null)[]>([]);
  const backLights = useRef<(HTMLDivElement | null)[]>([]);
  const cast = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const leafGl = useRef<LeafGl | null>(null);
  // page pictures the WebGL leaf has ready, by pictureKey
  const faces = useRef(new Map<string, string>());
  const media = useContext(BookMediaContext);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [turn, setTurn] = useState<Turn | null>(null);
  const turnRef = useRef<Turn | null>(null);
  turnRef.current = turn;
  const angle = useRef(0);
  const anim = useRef(0);
  // the closed book straightens before it opens, and settles back once closed
  const [straight, setStraight] = useState(false);
  const [arriving, setArriving] = useState(false);
  const pending = useRef(false);
  const straightAt = useRef(0);
  // straighten the closed book now, while the next pages get ready
  const straighten = () => {
    if (!isShut(view) || reduced || straightAt.current) return;
    straightAt.current = performance.now();
    setStraight(true);
  };
  useEffect(() => {
    if (!arriving) return;
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => setArriving(false)));
    return () => cancelAnimationFrame(raf);
  }, [arriving]);
  // a size change scales the book drawn at the last size at once, and draws it again only once the size has settled:
  // drawing it at every frame's size made resizing stutter. A single jump (a side column opening or closing) glides
  // the book from where it was to its new place and size, by transform only
  const fit = useRef<HTMLDivElement>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const layoutOf = useRef({ aspect: 1, maxStack: 0 });
  useLayoutEffect(() => {
    installNoise();
    const el = box.current;
    if (!el) return;
    let timer = 0;
    let last = 0;
    let glide: Animation | null = null;
    let rect = el.getBoundingClientRect();
    // the scale the drawn book shows at now
    let shown = 1;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const prev = rect;
      rect = r;
      const next = { w: el.clientWidth, h: el.clientHeight };
      const cur = sizeRef.current;
      const { aspect: a, maxStack: m } = layoutOf.current;
      const was = pageHeightFor(cur.w, cur.h, a, m);
      const f = fit.current;
      if (!was || !cur.w || !f) { setSize(next); return; }
      const scale = pageHeightFor(next.w, next.h, a, m) / was;
      const now = performance.now();
      const steady = now - last > 120;
      last = now;
      glide?.cancel();
      glide = null;
      const from = shown;
      shown = scale;
      f.style.transform = `scale(${scale})`;
      const dx = prev.left + prev.width / 2 - (r.left + r.width / 2);
      const dy = prev.top + prev.height / 2 - (r.top + r.height / 2);
      if (steady && !reducedMotion() && (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(from - scale) > 0.005)) {
        glide = f.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${from})` }, { transform: `scale(${scale})` }],
                          { duration: GLIDE_MS, easing: "cubic-bezier(.2,.7,.2,1)" });
      }
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        f.style.transform = "";
        shown = 1;
        setSize({ w: el.clientWidth, h: el.clientHeight });
      }, steady ? GLIDE_MS + 40 : SETTLE_MS);
    });
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => { ro.disconnect(); clearTimeout(timer); glide?.cancel(); };
  }, []);
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  const look = BINDING_LOOK[book.binding];
  const aspect = geo.width_mm / geo.height_mm;
  const open = OPEN[book.binding];
  const maxStack = Math.round(14 * open.thick);
  // room above for the spread's name and at the sides for the arrows and the page block
  layoutOf.current = { aspect, maxStack };
  const pageH = pageHeightFor(size.w, size.h, aspect, maxStack);
  const px = Math.floor(pageH * aspect);
  const view = list[index] ?? list[0];
  const source: ProofSource | null = proof && px > 0 ? { ...proof, pxPerMm: screenPxPerMm(px, geo.width_mm), bleed: false } : null;
  // the WebGL leaf's faces: Proof's own pictures there, else the same drawn for the book as it is now
  const leafSource: ProofSource | null = source ?? (px > 0 ? { id: book.id, revision: book.revision, seq: 0, pxPerMm: screenPxPerMm(px, geo.width_mm), bleed: false } : null);
  const pictureKey = (s: ProofSource, n: number) => `${s.id}|${s.revision}|${s.seq}|${s.pxPerMm}|${n}`;
  /** The pictures of a view's paper pages, uploaded for the WebGL leaf. */
  const leafReady = (pages: number[]): Promise<void> => {
    const gl = leafGl.current, s = leafSource;
    if (!gl || gl.lost || !s) return Promise.resolve();
    return Promise.all(pages.filter((n) => n >= 1).map((n) => loadProof(api, s, n).catch(() => null)
      .then((url) => (url ? gl.prepare(url).then((ok) => { if (ok) faces.current.set(pictureKey(s, n), url); }) : undefined)))).then(() => {});
  };

  // the photos (or, in Proof, the drawn pages) a view shows, ready before it is turned to
  const ready = (v: BookView | undefined): Promise<void> => {
    if (!v) return Promise.resolve();
    const pages = [side(v, "left"), side(v, "right")].filter((n): n is number => typeof n === "number");
    const photos = new Set<number>();
    for (const n of pages) for (const it of geo.pages.find((p) => p.number === n)?.items ?? []) if (it.kind === "photo") photos.add(it.photo);
    const copies = media ? copiesReady(api, media.book, media.media, photos, READY_MS) : Promise.resolve();
    const leaf = Promise.race([leafReady(pages), new Promise<void>((r) => setTimeout(r, READY_MS))]);
    // in Proof a page not drawn yet shows as laid out, from the same copies, until it is
    if (!source) return Promise.all([copies, leaf]).then(() => {});
    const drawn = Promise.all(pages.map((n) => loadProof(api, source, n).catch(() => null))).then(() => {});
    return Promise.all([copies, leaf, Promise.race([drawn, new Promise<void>((r) => setTimeout(r, READY_MS))])]).then(() => {});
  };

  // the views either side are made ready while this one is read
  useEffect(() => {
    void ready(list[index]).then(() => ready(list[index + 1])).then(() => ready(list[index - 1])).then(() => ready(list[index + 2]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, list, media, source?.pxPerMm, source?.seq, leafSource?.pxPerMm, book.revision]);

  /** Draws the turning leaf at `a` degrees (0 flat where it started, 180 turned over). */
  const paint = (a: number) => {
    const tr = turnRef.current;
    if (!tr || (!tr.gl && !segs.current[0])) return;
    angle.current = a;
    const forward = tr.to > tr.from;
    const k = a / 180;
    const n = tr.gl ? STRIPS : stripsOf(tr);
    // the outer edge leads and the spine edge lags, most while the page stands up; never below the page under it
    const bend = n > 1 ? BEND[book.binding] * Math.sin(Math.PI * k) : 0;
    if (tr.gl) {
      leafGl.current?.draw({ angle: a, forward, bend, lift: Math.sin(Math.PI * k) * 6, front: tr.gl.front, back: tr.gl.back,
                             binding: book.binding, grain: !source });
      return;
    }
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const el = segs.current[i];
      if (!el) continue;
      const at = Math.max(0, Math.min(180, a + (i / (n - 1 || 1) - 0.5) * bend));
      const rel = at - prev;
      prev = at;
      el.style.transform = `rotateY(${forward ? -rel : rel}deg)${i === 0 ? ` translateZ(${Math.sin(Math.PI * k) * 6}px)` : ""}`;
      // each face shows only on its side of upright: not every WebKit hides a back face. Nearly clear rather than
      // hidden, so each face is painted before it comes round: five faces painted mid-turn dropped frames
      const front = el.children[0] as HTMLElement | undefined, back = el.children[1] as HTMLElement | undefined;
      if (front) front.style.opacity = at <= 90 ? "1" : "0.002";
      if (back) back.style.opacity = at > 90 ? "1" : "0.002";
      // the face turning away darkens, the one coming round brightens: strip by strip, which draws the curve
      const s = at / 180;
      const fl = frontLights.current[i], bl = backLights.current[i];
      if (fl) fl.style.opacity = String(Math.min(1, s * 2) * 0.5);
      if (bl) bl.style.opacity = String(Math.min(1, (1 - s) * 2) * 0.42);
    }
    // its shadow falls beyond its edge, deepest when it stands upright
    if (cast.current) {
      const edge = px + (forward ? 1 : -1) * Math.cos(Math.PI * k) * px;
      const w = px * 0.35 * Math.sin(Math.PI * k) + 8;
      const right = forward ? a < 90 : a > 90;
      // moved and stretched by transform only: setting its left and width laid the page out again each frame
      cast.current.style.width = "100px";
      cast.current.style.transform = `translateX(${right ? edge : edge - w}px) scaleX(${w / 100})`;
      cast.current.style.background = `linear-gradient(${right ? 90 : 270}deg, rgb(0 0 0 / 0.38), transparent)`;
      cast.current.style.opacity = String(Math.sin(Math.PI * k));
    }
    // a closed book sits in the middle; it slides over as the cover opens
    if (bookEl.current) {
      const s = shiftOf(list[tr.from]) + (shiftOf(list[tr.to]) - shiftOf(list[tr.from])) * k;
      bookEl.current.style.transform = `translateX(${s * px}px)`;
    }
  };

  /** Runs the leaf from where it is to `target` degrees, then calls `done`. */
  const run = (target: number, done: () => void) => {
    cancelAnimationFrame(anim.current);
    const from = angle.current;
    const ms = TURN_MS * Math.max(0.25, Math.abs(target - from) / 180);
    const t0 = performance.now();
    const step = (now: number) => {
      const x = Math.min(1, (now - t0) / ms);
      paint(from + (target - from) * ease(x));
      if (x < 1) anim.current = requestAnimationFrame(step);
      else done();
    };
    anim.current = requestAnimationFrame(step);
  };

  const finish = (to: number) => {
    angle.current = 0;
    setTurn(null);
    setStraight(false);
    straightAt.current = 0;
    if (isShut(list[to])) setArriving(true);
    onTurned(to);
  };

  const begin = (to: number, drag: boolean) => {
    if (to < 0 || to >= list.length || turnRef.current || pending.current) return false;
    const start = () => {
      pending.current = false;
      angle.current = 0;
      turnRef.current = { from: index, to, drag, gl: glFaces(index, to) };
      setTurn(turnRef.current);
    };
    if (!drag && isShut(view) && !reduced) {
      straighten();
      const wait = STRAIGHTEN_MS - (performance.now() - straightAt.current);
      if (wait > 16) {
        pending.current = true;
        setTimeout(start, wait);
      } else start();
    } else start();
    return true;
  };

  // a requested turn: the next view by the leaf, a jump at once
  useEffect(() => {
    if (!turnTo || turnTo.index === index || turnRef.current) return;
    const to = Math.max(0, Math.min(list.length - 1, turnTo.index));
    let live = true;
    if (to !== index) straighten();
    void ready(list[to]).then(() => {
      if (!live) return;
      if (reduced || Math.abs(to - index) > 1 || px <= 0) onTurned(to);
      else begin(to, false);
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnTo?.seq]);

  // a leaf put up by a request turns at once; one being dragged follows the pointer
  useLayoutEffect(() => {
    if (!turn) return;
    paint(angle.current);
    if (!turn.drag) run(180, () => finish(turn.to));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turn]);
  useEffect(() => () => cancelAnimationFrame(anim.current), []);
  // the WebGL leaf lives on the canvas drawn with the book: a new canvas (the book drawn anew) gets a new one
  const glCanvas = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => {
    if (canvas.current === glCanvas.current) return;
    leafGl.current?.dispose();
    faces.current.clear();
    glCanvas.current = canvas.current;
    try { leafGl.current = canvas.current ? LeafGl.create(canvas.current) : null; } catch { leafGl.current = null; }
  });
  useEffect(() => () => { leafGl.current?.dispose(); leafGl.current = null; }, []);
  useLayoutEffect(() => { if (px > 0) leafGl.current?.size(px, Math.round(pageH)); });
  // the book at rest for the view shown
  useLayoutEffect(() => {
    if (!turnRef.current && bookEl.current) bookEl.current.style.transform = `translateX(${shiftOf(view) * px}px)`;
  });

  // the closed book turned round by hand: dragged on the table beside it (on the cover itself in
  // Proof, where the cover's photo is not being placed); a double-click sets it back. It rests
  // where it is let go, and comes back to rest when the book opens or another view is shown.
  const [spin, setSpin] = useState<{ yaw: number; pitch: number } | null>(null);
  const [spinning, setSpinning] = useState(false);
  const shut = isShut(view) && !turn;
  const viewKey = `${view.kind}:${index}`;
  useEffect(() => { setSpin(null); }, [viewKey]);
  const onTableDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!shut || e.button !== 0 || turnRef.current || pending.current || straightAt.current) return;
    const at = e.target as Element;
    if (at.closest(".bk-turn, button, input, textarea, select, a")) return;
    if (!proof && at.closest(".bk-closed-front")) return;
    const from = spin ?? REST, x = e.clientX, y = e.clientY;
    // the back's book is drawn mirrored: the same drag turns it the same way on screen
    const sign = view.kind === "back" ? -1 : 1;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!(ev.buttons & 1)) return up();
      const dx = ev.clientX - x, dy = ev.clientY - y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) { moved = true; setSpinning(true); }
      // a full turn for two and a half book widths; looked at from no lower than level, no higher than 60 degrees
      setSpin({ yaw: from.yaw + sign * dx * (360 / Math.max(160, 2.5 * px)), pitch: Math.max(-60, Math.min(0, from.pitch - dy * 0.3)) });
    };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      setSpinning(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const onTableDouble = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!shut || !spin) return;
    if (!proof && (e.target as Element).closest(".bk-closed-front")) return;
    // back to rest the short way: the rest angle in the turn nearest where it is now
    setSpin({ yaw: REST.yaw + 360 * Math.round((spin.yaw - REST.yaw) / 360), pitch: REST.pitch });
  };

  // dragging a page's outer edge turns it; a click there turns it as the arrows do
  const grab = useRef<{ dir: 1 | -1; x: number; started: boolean; last: number; at: number; v: number } | null>(null);
  // the edge goes away once its leaf is up, so the drag is followed on the window
  const onEdgeDown = (dir: 1 | -1) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || turnRef.current || pending.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (isShut(view)) setStraight(true);
    grab.current = { dir, x: e.clientX, started: false, last: e.clientX, at: performance.now(), v: 0 };
    // a release that never arrived (let go outside the window) lets go of the page where it is
    const move = (ev: PointerEvent) => (ev.buttons & 1 ? onEdgeMove(ev) : up());
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); onEdgeUp(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const onEdgeMove = (e: PointerEvent) => {
    const g = grab.current;
    if (!g || px <= 0) return;
    const pulled = (g.x - e.clientX) * g.dir;
    if (!g.started) {
      if (pulled < 6 || reduced) return;
      if (!begin(index + g.dir, true)) { grab.current = null; return; }
      g.started = true;
    }
    const now = performance.now();
    g.v = ((g.last - e.clientX) * g.dir) / Math.max(1, now - g.at);
    g.last = e.clientX; g.at = now;
    paint(Math.max(0, Math.min(180, (pulled / (1.7 * px)) * 180)));
  };
  const onEdgeUp = () => {
    const g = grab.current;
    grab.current = null;
    if (!g) return;
    const to = index + g.dir;
    if (!g.started) {
      straighten();
      void ready(list[to]).then(() => { if (reduced) onTurned(to); else begin(to, false); });
      return;
    }
    // let go past upright, or flicked: it turns; else it falls back
    if (angle.current > 80 || g.v > 0.5) run(180, () => finish(to));
    else run(0, () => { angle.current = 0; setTurn(null); setStraight(false); straightAt.current = 0; });
  };

  const isZineMiddle = (v: BookView) => look.staples && v.kind === "spread" && list.indexOf(v) === Math.floor(list.length / 2);
  const ph = Math.round(pageH);
  const page = (n: number | null, where: "left" | "right", forView: BookView, flat = false) => {
    if (n === BACK) return <div className={`bk-face bk-${where} cover back ${look.boards ? "hard" : "soft"}`}><BackCover book={book} /></div>;
    const g = pageGeom(geo, n);
    const cover = n === 0;
    const pv = !flat && !turn && preview && g && (preview.page === g.number || (preview.across && preview.page + 1 === g.number));
    return (
      <div className={`bk-face bk-${where}${cover ? ` cover ${look.boards ? "hard" : "soft"}` : ""}${pv ? " previewing" : ""}${g && pageMark?.[g.number] ? ` ${pageMark[g.number]}` : ""}`}
>
        <BookPage api={api} book={book} geo={geo} page={g} px={px} missing={missing} side={cover ? "single" : where} inside={n === null}
                  selected={selection && g && selection.page === g.number ? { slot: selection.slot ?? -1 } : null}
                  focusDrag={focusDrag} proof={source} marks={g ? marks?.[g.number] : undefined} hint={!source && !flat} guides={guides && !flat && !turn}
                  snap={!flat && snap && g && snap.page === g.number ? snap : null}
                  onSelect={turn || source ? undefined : onSelect} onPhotoPointerDown={onPhotoPointerDown} />
        {n !== null && n !== 0 && <div className="bk-shade" aria-hidden="true" style={{ background: shadeOf(book.binding, where) }} />}
        {where === "right" && isZineMiddle(forView) && <div className="bk-staples" aria-hidden="true"><i /><i /></div>}
        {pv && preview && (!preview.across || where === "left") && <span className={`bk-pvtag${preview.across ? " across" : ""}`} aria-hidden="true">{preview.label}</span>}
      </div>
    );
  };

  /** The WebGL leaf's faces for a turn from view `from` to `to`, when both are paper pages it has the pictures of. */
  const glFaces = (from: number, to: number): Turn["gl"] => {
    const gl = leafGl.current, s = leafSource;
    if (!gl || gl.lost || !s) return null;
    const fwd = to > from;
    const f = side(list[from], fwd ? "right" : "left"), b = side(list[to], fwd ? "left" : "right");
    if (typeof f !== "number" || typeof b !== "number" || f < 1 || b < 1) return null;
    const front = faces.current.get(pictureKey(s, f)), back = faces.current.get(pictureKey(s, b));
    return front && back && gl.has(front) && gl.has(back) ? { front, back } : null;
  };

  /** A board turns in one piece; a paper page in strips. */
  const stripsOf = (tr: Turn) => {
    const ends = [side(list[tr.from], tr.to > tr.from ? "right" : "left"), side(list[tr.to], tr.to > tr.from ? "left" : "right")];
    return ends.some((n) => n === null || n === 0 || n === BACK || n === undefined) ? 1 : STRIPS;
  };
  /** Strip `i` of the turning leaf, the next hinged on its outer edge: each shows its slice of the page on both faces. */
  const strip = (i: number, n: number, forward: boolean, front: ReactNode, back: ReactNode): ReactNode => {
    // whole pixels, the last strip taking what is left: strips at fractions of a pixel showed seams
    const step = Math.floor(px / n);
    const w = i < n - 1 ? step : px - step * (n - 1);
    // its slice, counted from the spine: on the front from the leaf's spine edge; the back is seen mirrored
    const fromSpine = i * step, farSide = px - fromSpine - w;
    const frontX = forward ? fromSpine : farSide, backX = forward ? farSide : fromSpine;
    // a little wider than its share, under the next strip, so no seam shows where two strips meet at an angle
    const over = i < n - 1 ? 3 : 0;
    return (
      <div className="bk-lstrip" ref={(el) => { segs.current[i] = el; }}
           style={{ width: w, height: ph, left: i === 0 ? 0 : forward ? step : -w, transformOrigin: forward ? "left center" : "right center" }}>
        <div className="bk-lstrip-face" style={{ width: w + over, left: forward ? 0 : -over }}>
          <div className="bk-lstrip-slice" style={{ width: px, height: ph, left: -frontX + (forward ? 0 : over) }}>{front}</div>
          <div ref={(el) => { frontLights.current[i] = el; }} className={`bk-light ${forward ? "at-r" : "at-l"}`} />
        </div>
        <div className="bk-lstrip-face back" style={{ width: w + over, left: forward ? 0 : -over }}>
          <div className="bk-lstrip-slice" style={{ width: px, height: ph, left: -backX + (forward ? over : 0) }}>{back}</div>
          <div ref={(el) => { backLights.current[i] = el; }} className={`bk-light ${forward ? "at-l" : "at-r"}`} />
        </div>
        {i < n - 1 && strip(i + 1, n, forward, front, back)}
      </div>
    );
  };

  let body = null;
  if (px > 0) {
    const from = turn ? list[turn.from] : view;
    const to = turn ? list[turn.to] : view;
    const forward = turn ? turn.to > turn.from : true;
    // under the leaf: the page that stays, and the one it uncovers
    const lowLeft = turn ? (forward ? from : to) : view;
    const lowRight = turn ? (forward ? to : from) : view;
    const baseLeft = side(lowLeft, "left");
    const baseRight = side(lowRight, "right");
    // a side's board and page edges lie under its page; a cover turning open or shut carries its own
    const hasLeft = baseLeft !== undefined;
    const hasRight = baseRight !== undefined;
    const progress = list.length > 1 ? (turn ? turn.to : index) / (list.length - 1) : 0;
    // the block of pages: thicker on the side already read
    const sL = 2 + Math.round(progress * maxStack), sR = 2 + Math.round((1 - progress) * maxStack);
    const hard = book.binding === "hardcover" || book.binding === "layflat";
    const ox = book.binding === "layflat" ? 14 : 11, oy = book.binding === "layflat" ? 8 : 6;
    const edgeW = source ? 0.45 : 0.09;
    const closed = view.kind === "cover" && !turn;
    const closedBack = view.kind === "back" && !turn;
    const canNext = !turn && index < list.length - 1 && side(view, "right") !== undefined;
    const canBack = !turn && index > 0 && side(view, "left") !== undefined;
    body = (
      <div ref={bookEl} className={`bk-book open ${book.binding}${turn ? " turning" : ""}${closed ? " closed" : ""}`}
           style={{ width: 2 * px, height: ph }}>
        {!closed && !closedBack && (hasLeft || hasRight) && <div className="bk-castshadow" aria-hidden="true" />}
        {hard && hasLeft && !closedBack && <div className="bk-boards" style={{ inset: `${-oy}px ${px}px ${-oy}px ${-sL - ox}px` }} aria-hidden="true" />}
        {hard && hasRight && !closed && <div className="bk-boards" style={{ inset: `${-oy}px ${-sR - ox}px ${-oy}px ${px}px` }} aria-hidden="true" />}
        {book.binding === "softcover" && hasLeft && hasRight && <div className="bk-boards soft" style={{ inset: `-1px ${-sR - 2}px -1px ${-sL - 2}px` }} aria-hidden="true" />}
        {/* no block of pages beside an inside cover: the endpaper lies on the board itself */}
        {hasLeft && baseLeft !== null && !closedBack && <div className="bk-edge at-l" style={{ left: -sL, width: sL + 2, transform: "translateY(1.5px)" }} aria-hidden="true" />}
        {hasRight && baseRight !== null && !closed && <div className="bk-edge at-r" style={{ right: -sR, width: sR + 2, transform: "translateY(1.5px)" }} aria-hidden="true" />}
        {closedBack
          ? <div className="bk-half at-l closed-host mirror" key="closed-back">
              <BookClosed binding={book.binding} width={px} height={ph} pages={Math.max(0, geo.pages.length - 1)} pxPerMm={px / geo.width_mm}
                          flat={straight || arriving} front={<div className="bk-unmirror">{page(BACK, "right", view, true)}</div>}
                          back={<div className="bk-unmirror">{page(0, "right", view, true)}</div>} spin={spin ?? undefined} spinning={spinning} />
            </div>
          : <div className="bk-half at-l" key={`l-${baseLeft ?? "x"}`} >{baseLeft !== undefined && page(baseLeft, "left", lowLeft)}</div>}
        {closed
          ? <div className="bk-half at-r closed-host" key="closed">
              <BookClosed binding={book.binding} width={px} height={ph} pages={Math.max(0, geo.pages.length - 1)} pxPerMm={px / geo.width_mm}
                          flat={straight || arriving} front={page(0, "right", view, true)} title={book.title}
                          back={page(BACK, "right", view, true)} spin={spin ?? undefined} spinning={spinning} />
            </div>
          : <div className="bk-half at-r" key={`r-${baseRight ?? "x"}`} >{baseRight !== undefined && page(baseRight, "right", lowRight)}</div>}
        <div ref={cast} className="bk-cast" aria-hidden="true" />
        <canvas ref={canvas} className="bk-leaf-gl" aria-hidden="true"
                style={{ ...leafFrame(px, ph), visibility: turn?.gl ? "visible" : "hidden" }} />
        {turn && !turn.gl && (
          <div className={`bk-leaf ${forward ? "forward" : "back"}${stripsOf(turn) > 1 ? " bent" : ""}`}
               style={{ width: px, height: ph, left: forward ? px : 0 }} aria-hidden="true">
            {strip(0, stripsOf(turn), forward,
                   page(side(from, forward ? "right" : "left") ?? null, forward ? "right" : "left", from, true),
                   page(side(to, forward ? "left" : "right") ?? null, forward ? "left" : "right", to, true))}
          </div>
        )}
        {canNext && (
          <div className="bk-turn next" style={{ width: Math.max(28, px * edgeW) }} title={t("books.turn.next")}
               onPointerDown={onEdgeDown(1)} />
        )}
        {canBack && (
          <div className="bk-turn back" style={{ width: Math.max(28, px * edgeW) }} title={t("books.turn.back")}
               onPointerDown={onEdgeDown(-1)} />
        )}
      </div>
    );
  }
  return (
    <div className={`bk-stage${proof ? " proof" : ""}${shut ? " shut" : ""}${spinning ? " spinning" : ""}`} ref={box}
         onPointerDown={onTableDown} onDoubleClick={onTableDouble}>
      <div className="bk-fit" ref={fit}>{body}</div>
    </div>
  );
}
