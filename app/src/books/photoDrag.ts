import { aspectOf } from "./bookModel";
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Moving a photo by hand, with the pointer (not the browser's drag and drop,
// which gives no say over what is drawn while it moves): the photo lifts from
// the strip or the page and follows the pointer with a soft shadow, tilting a
// little with its speed; the frames it could go to glow; a pill under it says
// what letting go will do. Held at the edge of the book, the page turns after
// a countdown ring, so a photo can be carried to another spread. Escape puts
// it back. The editor (BookEditor.tsx) says what a target means for the book
// and makes the change; this file only follows the pointer and the screen.

import { t } from "../i18n";
import type { Book } from "../bindings";
import { fileName, pagePlan, type BookView } from "./bookModel";
import { normal, pageDrop, photoAt, sameFrame, viewDrop, type Frame, type PageDrop } from "./bookEdits";
import { fly, reducedMotion } from "./bookFlip";

export type DragSource = { kind: "strip"; photo: number } | { kind: "frame"; photo: number; frame: Frame };

export type DropTarget =
  | { kind: "slot"; frame: Frame }
  | { kind: "page"; page: number; drop: PageDrop }
  | { kind: "cover" }
  | { kind: "view"; index: number }
  | { kind: "tray" }
  | { kind: "home" }
  | { kind: "self" }
  | { kind: "edge"; dir: 1 | -1; ok: boolean }
  | { kind: "turning" };

export interface DragHost {
  book(): Book;
  views(): BookView[];
  index(): number;
  /** the slot of the photo at a point of a page as the book is (fractions of the page), or null */
  slotAt(page: number, fx: number, fy: number): number | null;
  /** what is highlighted: the frame lifted, the target */
  mark(src: DragSource, target: DropTarget | null): void;
  /** draw a page as it would be after the drop (a page growing), or nothing */
  preview(page: number | null, drop: PageDrop | null, photo: number): void;
  turn(dir: 1 | -1): void;
  /** make the change; false when it could not be made (the photo flies back) */
  drop(src: DragSource, target: DropTarget, ghost: DOMRect): boolean;
  end(): void;
}

const EDGE_REACH = 120;
const FIRST_HOLD_MS = 520;
const NEXT_HOLD_MS = 950;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const GROW_BAND = 0.2;

let active: { cancel: () => void } | null = null;
export const dragging = () => active !== null;
export const cancelDrag = () => active?.cancel();

function el(tag: string, cls: string, parent?: HTMLElement) {
  const e = document.createElement(tag);
  e.className = cls;
  parent?.appendChild(e);
  return e;
}

function rectOfSource(src: DragSource, origin: HTMLElement): DOMRect {
  if (src.kind === "strip") return origin.getBoundingClientRect();
  const els = [...document.querySelectorAll<HTMLElement>(`.bk-stage .bk-book .bk-page[data-page] .bk-photo[data-photo="${src.photo}"]`)];
  const rs = (els.length ? els : [origin]).map((e) => e.getBoundingClientRect());
  const l = Math.min(...rs.map((r) => r.left)), tp = Math.min(...rs.map((r) => r.top));
  return new DOMRect(l, tp, Math.max(...rs.map((r) => r.right)) - l, Math.max(...rs.map((r) => r.bottom)) - tp);
}

/** Starts carrying a photo; `e` is the move that took it past the threshold. */
export function startPhotoDrag(e: PointerEvent, x0: number, y0: number, src: DragSource, origin: HTMLElement, host: DragHost) {
  active?.cancel();
  const book0 = host.book();
  const ref = book0.photos[src.photo];
  const aspect = ref ? aspectOf(ref) : 1.5;
  const r0 = rectOfSource(src, origin);
  const long = src.kind === "strip" ? 150 : 172;
  const tw = aspect >= 1 ? long : Math.round(long * aspect), th = aspect >= 1 ? Math.round(long / aspect) : long;
  const src0 = origin.querySelector("img")?.getAttribute("src") ?? null;

  const layer = document.getElementById("bk-fly-layer") ?? (() => { const l = el("div", ""); l.id = "bk-fly-layer"; document.body.appendChild(l); return l; })();
  const ghost = el("div", "bk-ghost", layer);
  const gp = el("div", "bk-ghost-photo", ghost);
  gp.style.width = `${r0.width}px`;
  gp.style.height = `${r0.height}px`;
  if (src0) { const img = document.createElement("img"); img.src = src0; img.alt = ""; gp.appendChild(img); }
  const pill = el("div", "bk-ghost-label", ghost);
  pill.setAttribute("role", "status");
  const cue = el("div", "bk-edgecue", layer);
  const bub = el("div", "bk-edgecue-bub", cue);
  const svg = (cls: string, box: string, tag: string, attrs: Record<string, string>) => {
    const ns = "http://www.w3.org/2000/svg";
    const s = document.createElementNS(ns, "svg");
    s.setAttribute("class", cls);
    s.setAttribute("viewBox", box);
    const shape = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    s.appendChild(shape);
    bub.appendChild(s);
  };
  svg("ring", "0 0 48 48", "circle", { cx: "24", cy: "24", r: "23" });
  svg("chev", "0 0 24 24", "path", { d: "M9 5l7 7-7 7" });

  const fx = clamp((x0 - r0.left) / r0.width, 0.1, 0.9), fy = clamp((y0 - r0.top) / r0.height, 0.1, 0.9);
  let x = e.clientX, y = e.clientY, px = x, vx = 0, rot = 0, scale = 1;
  let target: DropTarget | null = null, tkey = "";
  let edgeTimer: ReturnType<typeof setTimeout> | null = null, turnedOnce = false;
  let raf = 0;
  document.body.classList.add("bk-photo-dragging");
  if (src.kind === "frame") document.body.classList.add("bk-from-slot");
  requestAnimationFrame(() => { gp.style.width = `${tw}px`; gp.style.height = `${th}px`; });

  const place = () => {
    ghost.style.transform = `translate(${x}px,${y}px) translate(${-fx * 100}%,${-fy * 100}%) rotate(${rot}deg) scale(${scale})`;
    ghost.style.transformOrigin = `${fx * 100}% ${fy * 100}%`;
  };
  place();

  const bookRect = (): DOMRect | null => {
    const closed = document.querySelector<HTMLElement>(".bk-stage .bk-closed");
    const b = closed ?? document.querySelector<HTMLElement>(".bk-stage .bk-book");
    return b ? b.getBoundingClientRect() : null;
  };

  const hit = (): DropTarget | null => {
    const book = host.book();
    if (document.querySelector(".bk-stage .bk-leaf")) return { kind: "turning" };
    const stage = document.querySelector<HTMLElement>(".bk-stage")?.getBoundingClientRect();
    const br = bookRect();
    if (stage && br) {
      const inY = y > br.top - 50 && y < br.bottom + 50 && x > stage.left && x < stage.right && y < stage.bottom;
      const views = host.views(), i = host.index();
      if (inY && x > br.right - 8 && x < br.right + EDGE_REACH) return { kind: "edge", dir: 1, ok: i < views.length - 1 && views[i + 1].kind !== "back" };
      if (inY && x < br.left + 8 && x > br.left - EDGE_REACH) return { kind: "edge", dir: -1, ok: i > 0 };
    }
    for (const h of document.elementsFromPoint(x, y) as HTMLElement[]) {
      if (h.closest(".bk-ghost, #bk-fly-layer")) continue;
      if (h.closest("[data-drop=tray]")) return src.kind === "frame" ? { kind: "tray" } : null;
      const pageEl = h.closest<HTMLElement>(".bk-stage .bk-book .bk-page[data-page]");
      if (pageEl && !h.closest(".bk-leaf")) {
        const page = Number(pageEl.dataset.page);
        if (page === 0) return src.kind === "frame" && src.frame.page === 0 ? { kind: "self" } : { kind: "cover" };
        const pr = pageEl.getBoundingClientRect();
        const portrait = pr.height >= pr.width;
        const along = portrait ? (y - pr.top) / pr.height : (x - pr.left) / pr.width;
        // what is under the pointer is read from the page as it is, not as a preview draws it,
        // so a page drawn growing does not change what it means to be over it
        const slot = host.slotAt(page, (x - pr.left) / pr.width, (y - pr.top) / pr.height);
        if (slot !== null) {
          const frame = { page, slot };
          if (src.kind === "frame" && sameFrame(book, frame, src.frame)) return { kind: "self" };
          // the ends of a one-photo page's photo add a frame beside it
          const d = pageDrop(book, page, along < 0.5 ? 0 : 1);
          if (d.kind === "grow" && (along < GROW_BAND || along > 1 - GROW_BAND) && photoAt(book, frame) !== src.photo) return { kind: "page", page, drop: d };
          return { kind: "slot", frame };
        }
        if (src.kind === "frame" && normal(book, src.frame).page === page) return { kind: "self" };
        return { kind: "page", page, drop: pageDrop(book, page, along < 0.5 ? 0 : 1) };
      }
      const item = h.closest<HTMLElement>(".bk-list [data-view]");
      if (item) {
        const index = Number(item.dataset.view);
        const kind = host.views()[index]?.kind;
        if (kind === "back") return null;
        return kind === "cover" ? { kind: "cover" } : { kind: "view", index };
      }
      if (h.closest(".bk-photos")) return src.kind === "strip" ? { kind: "home" } : null;
      if (h.closest(".bk-side, aside.bk-left, .bk-dock, .bk-top, .bk-toast, .bk-rnav")) return null;
    }
    return null;
  };

  const keyOf = (tg: DropTarget | null) => (tg ? JSON.stringify(tg) : "");

  const label = (tg: DropTarget | null): { text: string; no?: boolean } => {
    const book = host.book();
    const views = host.views();
    switch (tg?.kind) {
      case "slot": {
        const there = photoAt(book, tg.frame);
        if (src.kind === "frame") return { text: t("books.drag.swap") };
        return { text: there !== null ? t("books.drag.replace", { name: fileName(book.photos[there]) }) : t("books.drag.place", { page: tg.frame.page }) };
      }
      case "page": {
        const plan = tg.drop;
        if (plan.kind === "full") return { text: t("books.drag.full"), no: true };
        if (plan.kind === "grow") return { text: t("books.drag.grow", { layout: t(`books.layout.${plan.layout}`) }) };
        return { text: pagePlan(book, tg.page)?.layout === "text" ? t("books.drag.makePhotoPage", { page: tg.page }) : t("books.drag.place", { page: tg.page }) };
      }
      case "cover": return { text: t("books.drag.cover") };
      case "view": {
        const v = views[tg.index];
        const ok = !!viewDrop(book, v);
        if (v.kind === "spread") return { text: ok ? t("books.drag.addToSpread", { n: tg.index - 1 }) : t("books.drag.noRoomSpread", { n: tg.index - 1 }), no: !ok };
        const page = v.left ?? v.right;
        return { text: ok ? t("books.drag.addToPage", { page }) : t("books.drag.noRoomPage", { page }), no: !ok };
      }
      case "tray": return { text: t("books.drag.takeOff") };
      case "home": case "self": return { text: t("books.drag.putBack") };
      case "turning": return { text: t("books.drag.turning") };
      case "edge": {
        if (!tg.ok) return { text: tg.dir > 0 ? t("books.drag.lastPage") : t("books.drag.atCover"), no: true };
        const to = views[host.index() + tg.dir];
        if (to.kind === "cover") return { text: t("books.drag.holdClose") };
        if (views[host.index()].kind === "cover") return { text: t("books.drag.holdOpen") };
        return { text: to.kind === "spread" ? t("books.drag.holdTurn", { first: to.left, second: to.right }) : t("books.drag.holdTurnPage", { page: to.left ?? to.right }) };
      }
      default: return { text: src.kind === "frame" ? t("books.drag.putBack") : "" };
    }
  };

  const disarm = () => {
    if (edgeTimer) clearTimeout(edgeTimer);
    edgeTimer = null;
    cue.classList.remove("on");
    document.querySelectorAll(".bk-turn.cue").forEach((h) => h.classList.remove("cue"));
  };
  const arm = (dir: 1 | -1) => {
    const br = bookRect();
    const stage = document.querySelector<HTMLElement>(".bk-stage")?.getBoundingClientRect();
    if (!br || !stage) return;
    const delay = turnedOnce ? NEXT_HOLD_MS : FIRST_HOLD_MS;
    cue.style.setProperty("--dur", `${delay}ms`);
    cue.style.top = `${br.bottom - 150}px`;
    cue.style.left = `${dir > 0 ? Math.min(br.right + 10, stage.right - 66) : Math.max(br.left - 74, stage.left + 2)}px`;
    cue.classList.toggle("back", dir < 0);
    cue.classList.remove("on");
    void cue.offsetWidth;
    cue.classList.add("on");
    document.querySelector(`.bk-stage .bk-turn.${dir > 0 ? "next" : "back"}`)?.classList.add("cue");
    edgeTimer = setTimeout(() => {
      edgeTimer = null;
      cue.classList.remove("on");
      turnedOnce = true;
      host.turn(dir);
      // the targets are found again once the page has turned
      const wait = () => { if (active !== me) return; if (document.querySelector(".bk-stage .bk-leaf")) { setTimeout(wait, 60); return; } tkey = "?"; };
      setTimeout(wait, 120);
    }, reducedMotion() ? 200 : delay);
  };

  const update = () => {
    const tg = hit();
    const k = keyOf(tg);
    if (k === tkey) return;
    tkey = k;
    target = tg;
    disarm();
    // a page that can grow shows the layout it would become while the photo is over it
    if (tg?.kind === "page" && tg.drop.kind === "grow") host.preview(tg.page, tg.drop, src.photo);
    else host.preview(null, null, src.photo);
    host.mark(src, tg);
    const { text, no } = label(tg);
    pill.textContent = text;
    pill.classList.toggle("on", !!text);
    pill.classList.toggle("no", !!no);
    ghost.classList.toggle("over", tg?.kind === "slot" || tg?.kind === "cover");
    if (tg?.kind === "edge" && tg.ok) arm(tg.dir);
  };

  const loop = () => {
    vx = vx * 0.82 + (x - px) * 0.18;
    px = x;
    rot += (clamp(vx * 0.5, -5, 5) - rot) * 0.25;
    scale += ((target?.kind === "slot" || target?.kind === "page" ? 1 : 1.04) - scale) * 0.2;
    place();
    update();
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  const ghostRect = () => {
    const w = gp.offsetWidth, h = gp.offsetHeight;
    return new DOMRect(x - fx * w, y - fy * h, w, h);
  };

  const cleanup = () => {
    cancelAnimationFrame(raf);
    disarm();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    document.body.classList.remove("bk-photo-dragging", "bk-from-slot");
    cue.remove();
    active = null;
  };

  const flyBack = () => {
    const from = ghostRect();
    ghost.remove();
    host.preview(null, null, src.photo);
    let to: DOMRect | null = null;
    if (src.kind === "strip") {
      const s = document.querySelector<HTMLElement>(`.bk-photos-row [data-photo="${src.photo}"]`);
      if (s) to = s.getBoundingClientRect();
    } else {
      const els = [...document.querySelectorAll<HTMLElement>(`.bk-stage .bk-book .bk-page[data-page] .bk-photo[data-photo="${src.photo}"]`)];
      if (els.length) to = rectOfSource(src, els[0]);
    }
    if (!to) { host.end(); return; }
    fly(src0, from, to, { lifted: true, ms: 380, onDone: () => host.end() });
  };

  // a release that never arrived (let go outside the window) ends the carry where it is, with nothing dropped
  function move(ev: PointerEvent) { if (!(ev.buttons & 1)) { cancel(); return; } x = ev.clientX; y = ev.clientY; }
  function up() {
    // let go while a page turns: the photo lands where the pointer is once the new spread lies open
    if (target?.kind === "turning") {
      cleanup();
      pill.classList.remove("on");
      const wait = (tries: number) => {
        if (document.querySelector(".bk-stage .bk-leaf") && tries > 0) { setTimeout(() => wait(tries - 1), 60); return; }
        target = hit();
        finish();
      };
      wait(40);
      return;
    }
    cleanup();
    finish();
  }
  function finish() {
    const tg = target;
    const g = ghostRect();
    if (tg && tg.kind !== "self" && tg.kind !== "home" && tg.kind !== "edge" && tg.kind !== "turning") {
      host.mark(src, null);
      if (host.drop(src, tg, g)) { ghost.remove(); host.end(); return; }
    }
    host.mark(src, null);
    flyBack();
  }
  function cancel() { cleanup(); host.mark(src, null); flyBack(); }
  function key(ev: KeyboardEvent) { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); cancel(); } }
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
  const me = { cancel };
  active = me;
  update();
}
