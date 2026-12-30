// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Books harness's page: see books.tsx.
import { createRoot } from "react-dom/client";
import "../src/styles.css";
import type { BookBinding, BookList, BookOp, BookSize, BookView } from "../src/bindings";
import type { BooksApi } from "../src/books/booksApi";
import BooksView from "../src/books/BooksView";
import { applyOps } from "../src/books/bookApply";
import { geometryOf } from "../src/books/bookLayout";
import fixtures from "./books-fixtures.json";

const views = fixtures as unknown as Record<BookBinding, BookView>;
const calls: { op: string; ops?: BookOp[]; label?: string }[] = [];
(window as unknown as { __h: unknown }).__h = { calls };

const SIZES: BookSize[] = [
  { id: "any.8x10", printer: "any", width_mm: 203.2, height_mm: 254, bleed_mm: 3.175, bindings: ["hardcover", "layflat", "softcover", "zine"] },
  { id: "any.10x8", printer: "any", width_mm: 254, height_mm: 203.2, bleed_mm: 3.175, bindings: ["hardcover", "layflat", "softcover"] },
  { id: "any.a4-portrait", printer: "any", width_mm: 210, height_mm: 297, bleed_mm: 3, bindings: ["hardcover", "softcover", "zine"] },
];

function picture(path: string, size: number): string {
  const n = Number(path.match(/synth-(\d+)/)?.[1] ?? 0);
  const tall = n % 3 === 0;
  const c = document.createElement("canvas");
  c.width = tall ? Math.round(size * 2 / 3) : size;
  c.height = tall ? size : Math.round(size * 2 / 3);
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, `hsl(${n * 29} 55% 42%)`);
  grad.addColorStop(1, `hsl(${n * 29 + 40} 60% 22%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "rgb(255 255 255 / 0.85)";
  g.font = `600 ${Math.round(c.height / 4)}px sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(n), c.width / 2, c.height / 2);
  return c.toDataURL("image/jpeg", 0.85);
}

/** A page as the app's renderer would draw it, roughly: boxes from the fixture's geometry. */
async function pagePicture(v: BookView, page: number, pxPerMm: number, bleed: boolean): Promise<ArrayBuffer> {
  const g = v.geometry;
  const b = bleed ? g.bleed_mm : 0;
  const c = document.createElement("canvas");
  c.width = Math.round((g.width_mm + 2 * b) * pxPerMm);
  c.height = Math.round((g.height_mm + 2 * b) * pxPerMm);
  const x = c.getContext("2d")!;
  x.fillStyle = "#fff";
  x.fillRect(0, 0, c.width, c.height);
  const pg = g.pages.find((p) => p.number === page);
  for (const it of pg?.items ?? []) {
    const [l, t, w, h] = [(it.box.x + b) * pxPerMm, (it.box.y + b) * pxPerMm, it.box.w * pxPerMm, it.box.h * pxPerMm];
    if (it.kind === "photo") {
      x.fillStyle = `hsl(${it.photo * 29} 55% 38%)`;
      x.fillRect(l, t, w, h);
    } else {
      x.fillStyle = page === 0 ? "#fff" : "#333";
      x.font = `${Math.max(6, h * 0.3)}px serif`;
      x.textAlign = "center";
      x.textBaseline = "middle";
      x.fillText(it.text, l + w / 2, t + h / 2, w);
    }
  }
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.9));
  return blob ? blob.arrayBuffer() : new ArrayBuffer(0);
}

export function run(q: URLSearchParams) {
  const state = q.get("state") ?? "editor";
  const binding = (q.get("binding") ?? "hardcover") as BookBinding;
  // the book as edited here: the ops applied as books_layout.rs applies them, the geometry laid out again
  let book = structuredClone(views[binding].book);
  let revision = book.revision;
  const view = (): BookView => {
    const v = views[book.binding] ?? views[binding];
    const size = SIZES.find((s) => s.id === book.size) ?? SIZES[0];
    const geometry = geometryOf(book, size);
    const pages = new Set(geometry.pages.map((p) => p.number));
    return { ...v, book: { ...book, revision }, geometry, checks: v.checks.filter((c) => c.page === null || pages.has(c.page)) };
  };
  const summary = (): BookList => state === "empty" ? { books: [], damaged: [] } : {
    books: [
      { id: "b-harness", title: book.title, binding: book.binding, size: book.size, pages: book.spreads.length * 2 + 2, updated: "2026-12-27T09:30:00Z", revision, cover: book.photos[0], must_fix: 1, width_mm: 203.2, height_mm: 254 },
      { id: "b-zine", title: "Street zine", binding: "zine", size: "any.8x10", pages: 8, updated: "2026-12-20T12:00:00Z", revision: 1, cover: views.zine.book.photos[3], must_fix: 0, width_mm: 203.2, height_mm: 254 },
    ],
    damaged: [],
  };
  const api: BooksApi = {
    list: async () => summary(),
    read: async () => view(),
    revision: async () => revision,
    create: async () => view(),
    apply: async (_id, _base, ops, label) => {
      calls.push({ op: "apply", ops, label });
      book = applyOps(book, ops);
      revision++;
      return { view: view(), rebased: false, dropped: 0, fixed: [] };
    },
    put: async (b) => { calls.push({ op: "put" }); book = structuredClone(b); revision++; return view(); },
    duplicate: async () => view(),
    remove: async () => null,
    restoreDeleted: async () => null,
    versions: async () => [],
    restore: async () => view(),
    sizes: async () => SIZES,
    photoId: async () => null,
    thumb: async (path, _v, size) => (path.endsWith("synth-12.jpg") ? null : picture(path, Math.min(size, 900))),
    pagePicture: async (_id, page, pxPerMm, bleed) => { calls.push({ op: "pagePicture" }); return pagePicture(view(), page, pxPerMm, bleed); },
  };
  const root = document.getElementById("root")!;
  root.style.cssText = "position:fixed;inset:0;background:var(--window)";
  const slot = document.createElement("div");
  slot.className = "books-slot";
  slot.style.top = "8px";
  root.appendChild(slot);
  createRoot(slot).render(
    <BooksView api={api} request={null} inView={() => null} onClose={() => {}} onLearnMore={() => {}}
               openId={state === "editor" ? "b-harness" : null} />,
  );
}
