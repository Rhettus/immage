// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Photos glide to where a change puts them (FLIP): before a change the editor
// notes where each photo is on the open book (and the photo held under the
// pointer), and once the book is drawn again each one that moved flies from
// its old place to its new one in a layer above everything; one that left
// the page flies home to its thumbnail in the strip. A layout previewed in
// place (the dock, a page growing under a held photo) slides its photos the
// same way, without the layer. Reduced motion skips all of it.

export type Rects = Map<number, { rect: DOMRect; src: string | null }>;

const EASE = "cubic-bezier(.2,.8,.2,1)";
export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where each photo on the open book is, by its index in the book's photo table (a photo across a spread is one rect). */
export function bookRects(): Rects {
  const out: Rects = new Map();
  for (const el of document.querySelectorAll<HTMLElement>(".bk-stage .bk-book .bk-photo[data-photo]")) {
    if (el.closest(".bk-leaf")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2) continue;
    const id = Number(el.dataset.photo);
    const src = el.querySelector("img")?.getAttribute("src") ?? null;
    const have = out.get(id);
    if (have) {
      const a = have.rect;
      const l = Math.min(a.left, r.left), t = Math.min(a.top, r.top);
      have.rect = new DOMRect(l, t, Math.max(a.right, r.right) - l, Math.max(a.bottom, r.bottom) - t);
    } else out.set(id, { rect: r, src });
  }
  return out;
}

function stripRect(photo: number): DOMRect | null {
  const el = document.querySelector<HTMLElement>(`.bk-photos-row [data-photo="${photo}"]`);
  const row = el?.parentElement?.getBoundingClientRect();
  const r = el?.getBoundingClientRect();
  if (!r || !row || r.right < row.left || r.left > row.right) return null;
  return r;
}

function layer(): HTMLElement {
  let l = document.getElementById("bk-fly-layer");
  if (!l) {
    l = document.createElement("div");
    l.id = "bk-fly-layer";
    document.body.appendChild(l);
  }
  return l;
}

export function fly(src: string | null, from: DOMRect, to: DOMRect, opts: { lifted?: boolean; fade?: boolean; ms?: number; onDone?: () => void } = {}) {
  if (reducedMotion()) { opts.onDone?.(); return; }
  const el = document.createElement("div");
  el.className = "bk-fly";
  if (src) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    el.appendChild(img);
  }
  layer().appendChild(el);
  const shadow0 = opts.lifted ? "0 30px 56px -14px rgb(0 0 0 / .65)" : "0 4px 10px rgb(0 0 0 / .2)";
  const a = el.animate([
    { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`, opacity: 1, boxShadow: shadow0 },
    { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, opacity: opts.fade ? 0 : 1, boxShadow: "0 2px 6px rgb(0 0 0 / .25)" },
  ], { duration: opts.ms ?? 420, easing: EASE, fill: "forwards" });
  a.onfinish = () => { opts.onDone?.(); requestAnimationFrame(() => el.remove()); };
}

const same = (a: DOMRect, b: DOMRect) => Math.abs(a.left - b.left) < 1.5 && Math.abs(a.top - b.top) < 1.5 && Math.abs(a.width - b.width) < 1.5 && Math.abs(a.height - b.height) < 1.5;

/** After a change is drawn: each photo flies from where it was to where it is now. */
export function playFlip(before: Rects, used: ReadonlySet<number>) {
  if (reducedMotion()) return;
  const after = bookRects();
  after.forEach((a, id) => {
    const b = before.get(id);
    if (!b || same(a.rect, b.rect)) return;
    const els = [...document.querySelectorAll<HTMLElement>(`.bk-stage .bk-book .bk-photo[data-photo="${id}"]`)];
    els.forEach((e) => e.classList.add("landing"));
    fly(a.src ?? b.src, b.rect, a.rect, {
      lifted: !b.src || b.rect.width < a.rect.width * 0.7,
      onDone: () => els.forEach((e) => { e.classList.remove("landing"); e.classList.add("landed"); setTimeout(() => e.classList.remove("landed"), 900); }),
    });
  });
  before.forEach((b, id) => {
    if (after.has(id)) return;
    const home = !used.has(id) ? stripRect(id) : null;
    if (home) { fly(b.src, b.rect, home, { ms: 420 }); return; }
    const r = b.rect;
    fly(b.src, r, new DOMRect(r.left + r.width * 0.3, r.top + r.height * 0.3, r.width * 0.4, r.height * 0.4), { fade: true, ms: 340 });
  });
}

/** A preview drawn in place: the photos slide from where they were (no layer). */
export function glide(before: Rects) {
  if (reducedMotion()) return;
  const after = bookRects();
  after.forEach((a, id) => {
    const b = before.get(id);
    if (!b) return;
    const dx = b.rect.left - a.rect.left, dy = b.rect.top - a.rect.top;
    const sx = b.rect.width / a.rect.width, sy = b.rect.height / a.rect.height;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
    for (const e of document.querySelectorAll<HTMLElement>(`.bk-stage .bk-book .bk-photo[data-photo="${id}"]`)) {
      if (e.closest(".bk-leaf")) continue;
      const er = e.getBoundingClientRect();
      const ox = er.left - a.rect.left, oy = er.top - a.rect.top;
      e.animate([{ transformOrigin: `${-ox}px ${-oy}px`, transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` }, { transformOrigin: `${-ox}px ${-oy}px`, transform: "none" }], { duration: 260, easing: EASE });
    }
  });
}
