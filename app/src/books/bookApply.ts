// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A book after edits, as books_layout.rs apply makes it, for drawing a change
// before it is made: a layout resting under the pointer, a page growing under
// a held photo. Rust's book stays the book; this copy is only looked at (the
// Books harness also uses it as its stand-in for Rust).

import type { Book, BookOp, BookPage, BookSlot } from "../bindings";
import { layoutNeed, MAX_FREE } from "./bookLayout";

const blank = (): BookPage => ({ layout: "blank", photos: [], text: "" });
let seq = 0;
const newId = () => `s-${Date.now().toString(36)}${(seq++).toString(36)}`;

function pageOf(b: Book, ref: unknown): BookPage {
  if (ref === "first") return b.first;
  if (ref === "last") return b.last;
  const r = ref as { spread: string; side: number };
  const sp = b.spreads.find((s) => s.id === r?.spread);
  if (!sp) throw new Error(`no spread ${r?.spread}`);
  if (sp.across) throw new Error("that spread has one photo across both pages; set_across null first");
  if (!sp.pages) sp.pages = [blank(), blank()];
  return sp.pages[r.side];
}

/** A copy of `book` to change. The photo table, by far its largest part (each photo's insight), is shared, not
 * copied: no op changes it, and a preview is made on every pointer move. */
function copyToChange(book: Book): Book {
  const { photos, ...rest } = book;
  return { ...structuredClone(rest), photos };
}

/** One op on a copy of `book`; throws as Rust refuses. */
export function applyOp(book: Book, op: BookOp): Book {
  const b = copyToChange(book);
  change(b, op);
  return b;
}

/** Every op in turn on one copy, all or none. */
export function applyOps(book: Book, ops: BookOp[]): Book {
  const b = copyToChange(book);
  for (const op of ops) change(b, op);
  return b;
}

function change(b: Book, op: BookOp) {
  const idx = (id: string) => { const i = b.spreads.findIndex((s) => s.id === id); if (i < 0) throw new Error(`no spread ${id}`); return i; };
  switch (op.op) {
    case "set_title": {
      // a title page that opens with the old title follows the new one (books_layout.rs `retitle`)
      const title = op.title.slice(0, 200);
      const text = b.first.text ?? "";
      if (b.first.layout === "text" && b.title && text.startsWith(b.title) && (text.length === b.title.length || text[b.title.length] === "\n")) {
        b.first.text = title + text.slice(b.title.length);
      }
      b.title = title;
      break;
    }
    case "set_subtitle": b.subtitle = op.subtitle.slice(0, 200); break;
    case "set_binding": b.binding = op.binding; break;
    case "set_size": b.size = op.size; b.custom_size = null; break;
    case "set_text_style": b.text_style = op.style; break;
    case "set_lift": b.lift = Math.min(1, Math.max(0, op.lift ?? 0)); break;
    case "set_page": {
      const photos = op.photos ?? [];
      const need = op.layout === "free" ? Math.min(MAX_FREE, Math.max(1, photos.length)) : layoutNeed(op.layout);
      if (photos.length < need) throw new Error(`${op.layout} needs ${need} photo(s)`);
      const pg = pageOf(b, op.page);
      const old = pg.photos ?? [];
      pg.layout = op.layout;
      // a photo kept keeps its framing and fit; its hand-placed frame only on a page placed by hand
      pg.photos = photos.slice(0, need).map((p) => {
        const o = old.find((s) => s.ref === p);
        if (!o) return { ref: p, focus: [0.5, 0.5] };
        const { frame, ...rest } = o;
        return op.layout === "free" && frame ? { ...rest, frame } : rest;
      });
      if (op.text !== null && op.text !== undefined) pg.text = op.text.slice(0, 500);
      break;
    }
    case "set_focus": {
      const focus: [number, number] = [Math.min(1, Math.max(0, op.focus[0] ?? 0.5)), Math.min(1, Math.max(0, op.focus[1] ?? 0.5))];
      if (op.page === "cover") {
        if (!b.cover.photo) throw new Error("the cover has no photo");
        b.cover.photo.focus = focus;
        break;
      }
      const r = op.page as { spread?: string };
      if (r && typeof r === "object" && r.spread) {
        const sp = b.spreads[idx(r.spread)];
        if (sp.across) { sp.across.focus = focus; break; }
      }
      const s = pageOf(b, op.page).photos?.[op.slot ?? 0];
      if (!s) throw new Error("no photo there");
      s.focus = focus;
      break;
    }
    case "set_fit": {
      const s = pageOf(b, op.page).photos?.[op.slot ?? 0];
      if (!s) throw new Error("no photo there");
      if (op.fit) s.fit = op.fit; else delete s.fit;
      break;
    }
    case "set_frames": {
      const pg = pageOf(b, op.page);
      const ps = pg.photos ?? [];
      if (op.frames.length !== ps.length || !ps.length) throw new Error(`the page has ${ps.length} photo(s); give a frame for each`);
      if (op.frames.some((f) => f.some((v) => !Number.isFinite(v)))) throw new Error("a frame is not a number");
      const c = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
      pg.layout = "free";
      ps.forEach((s, i) => { const [x, y, w, h] = op.frames[i] as number[]; s.frame = [c(x, -1000, 1000), c(y, -1000, 1000), c(w, 4, 1000), c(h, 4, 1000)]; });
      break;
    }
    case "arrange_slot": {
      const ps = pageOf(b, op.page).photos ?? [];
      if (op.slot >= ps.length) throw new Error("no photo there");
      const [s] = ps.splice(op.slot, 1);
      ps.splice(Math.min(op.to, ps.length), 0, s);
      break;
    }
    case "set_across": {
      const sp = b.spreads[idx(op.spread)];
      if (op.photo !== null && op.photo !== undefined) {
        const focus = sp.across?.ref === op.photo ? sp.across.focus : [0.5, 0.5];
        sp.across = { ref: op.photo, focus: focus as [number, number] };
        sp.pages = null;
      } else if (sp.across) {
        const s: BookSlot = sp.across;
        sp.across = null;
        sp.pages = [blank(), { layout: "border", photos: [s], text: "" }];
      }
      break;
    }
    case "set_reason": b.spreads[idx(op.spread)].reason = op.reason.slice(0, 400); break;
    case "move_spread": {
      const [s] = b.spreads.splice(idx(op.spread), 1);
      b.spreads.splice(Math.min(op.to, b.spreads.length), 0, s);
      break;
    }
    case "add_spread": {
      const at = op.after ? idx(op.after) + 1 : 0;
      b.spreads.splice(at, 0, { id: newId(), reason: "", across: null, pages: [blank(), blank()] });
      break;
    }
    case "duplicate_spread": {
      const i = idx(op.spread);
      b.spreads.splice(i + 1, 0, { ...structuredClone(b.spreads[i]), id: newId() });
      break;
    }
    case "remove_spread": b.spreads.splice(idx(op.spread), 1); break;
    case "set_cover":
      b.cover.photo = op.photo === null || op.photo === undefined ? null : { ref: op.photo, focus: (op.focus ?? [0.5, 0.5]) as [number, number] };
      break;
    case "add_photos": break;
    case "remove_from_pool": b.pool = (b.pool ?? []).filter((p) => p !== op.photo); break;
  }
}
