// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The left column: every spread of the book, the cover on top, as small
// pictures of its pages with its page numbers and the worst of its checks,
// under a bar of the book's pacing (how much of each page is photo). A spread
// is dragged up or down to move it, the others making room as it passes; its
// buttons duplicate or remove it. A photo dropped on a spread goes onto it.
import { memo, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import { t } from "../i18n";
import type { Book, BookCheck, BookGeometry } from "../bindings";
import type { BooksApi } from "./booksApi";
import { BackCover } from "./BookClosed";
import { checksOn, pageGeom, pagePlan, viewLabel, type BookView } from "./bookModel";
import { BookPage } from "./BookPage";
import { SeverityMark, worst } from "./CheckMark";

/** How loud a page is, for the pacing bars: share of the page that is photo, roughly. */
const WEIGHT: Record<string, number> = { full: 1, border: 0.55, two: 0.75, text: 0.18, blank: 0.04 };

export function Pacing({ book, list, index, onGo }: { book: Book; list: BookView[]; index: number; onGo: (i: number) => void }) {
  const h = (n: number | null) => {
    if (n === null) return 0;
    const sp = book.spreads[Math.floor((n - 2) / 2)];
    if (n >= 2 && n < 2 + 2 * book.spreads.length && sp?.across) return 100;
    const l = pagePlan(book, n)?.layout;
    return l ? Math.max(6, WEIGHT[l] * 100) : 0;
  };
  return (
    <div className="bk-pacing">
      <div className="bk-pacing-bars">
        {list.map((v, i) => (
          <button key={v.spread ?? v.kind} type="button" tabIndex={-1} className={`bk-pacing-bar${v.kind === "cover" || v.kind === "back" ? " cover" : ""}${i === index ? " on" : ""}`}
                  title={viewLabel(v, t)} aria-label={viewLabel(v, t)} onClick={() => onGo(i)}>
            {v.kind === "cover" || v.kind === "back" ? <i style={{ height: "100%" }} /> : <><i style={{ height: `${h(v.left)}%` }} /><i style={{ height: `${h(v.right)}%` }} /></>}
          </button>
        ))}
      </div>
      <div className="bk-pacing-cap"><span>{t("books.list.pacing")}</span><span>{t("books.list.pacingScale")}</span></div>
    </div>
  );
}

export function SpreadThumb({ api, book, geo, v, w, missing }: { api: BooksApi; book: Book; geo: BookGeometry; v: BookView; w: number; missing: ReadonlySet<number> }) {
  if (v.kind === "back") {
    return <div className={`bk-mini cover back ${book.binding}`} style={{ width: w, height: Math.round((w * geo.height_mm) / geo.width_mm) }}><BackCover book={book} /></div>;
  }
  if (v.kind === "cover") {
    return <div className={`bk-mini cover ${book.binding}`}><BookPage api={api} book={book} geo={geo} page={pageGeom(geo, 0)} px={w} missing={missing} side="single" /></div>;
  }
  return (
    <div className="bk-mini">
      <BookPage api={api} book={book} geo={geo} page={pageGeom(geo, v.left)} px={w} missing={missing} side="left" inside={v.left === null} />
      <BookPage api={api} book={book} geo={geo} page={pageGeom(geo, v.right)} px={w} missing={missing} side="right" inside={v.right === null} />
    </div>
  );
}

type Reorder = { id: string; from: number; to: number; y0: number; dy: number; tops: number[]; step: number };

// drawn again only when its own props change, not on every pointer move over the book
export const SpreadList = memo(SpreadListView);

function SpreadListView({ api, book, geo, list, index, checks, missing, editable, dropOn, onGo, onMove, onAdd, onDuplicate, onRemove }: {
  api: BooksApi; book: Book; geo: BookGeometry; list: BookView[]; index: number; checks: BookCheck[]; missing: ReadonlySet<number>;
  editable: boolean;
  /** the view a photo held over the list would go onto, and whether it can */
  dropOn: { index: number; ok: boolean } | null;
  onGo: (i: number) => void;
  /** a spread moved to the `to`th place among the spreads */
  onMove: (spread: string, to: number) => void;
  onAdd: () => void;
  onDuplicate: (spread: string) => void;
  onRemove: (spread: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(240);
  const [re, setRe] = useState<Reorder | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  // the current view stays in sight as pages turn
  useLayoutEffect(() => {
    const el = box.current?.querySelector<HTMLElement>(`[data-view="${index}"]`);
    const host = box.current;
    if (!el || !host) return;
    const r = el.getBoundingClientRect(), h = host.getBoundingClientRect();
    if (r.top < h.top || r.bottom > h.bottom) el.scrollIntoView({ block: "nearest" });
  }, [index]);
  const pageW = Math.max(40, Math.min(96, Math.floor((width - 56) / 2)));
  const spreadIndex = (i: number) => (list[i]?.kind === "spread" ? i - 2 : -1);

  const down = (i: number) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const v = list[i];
    const x0 = e.clientX, y0 = e.clientY;
    let started: Reorder | null = null;
    const host = box.current!;
    const move = (ev: PointerEvent) => {
      // the release can be lost (let go outside the window, or never delivered): without the button
      // held, the next pointer move would lift the spread and the next click drop it elsewhere
      if (!(ev.buttons & 1)) { end(); return; }
      if (!started) {
        if (!editable || v.kind !== "spread" || Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return;
        const items = [...host.querySelectorAll<HTMLElement>("[data-spread]")];
        const tops = items.map((el) => el.offsetTop);
        started = { id: v.spread!, from: spreadIndex(i), to: spreadIndex(i), y0, dy: 0, tops, step: tops.length > 1 ? tops[1] - tops[0] : items[0]?.offsetHeight ?? 100 };
      }
      const r = started;
      r.dy = ev.clientY - r.y0;
      const at = r.tops[r.from] + r.step / 2 + r.dy;
      r.to = Math.max(0, Math.min(r.tops.length - 1, Math.floor((at - r.tops[0]) / r.step)));
      // near the ends the list scrolls
      const hr = host.getBoundingClientRect();
      if (ev.clientY < hr.top + 40) host.scrollTop -= 8; else if (ev.clientY > hr.bottom - 40) host.scrollTop += 8;
      setRe({ ...r });
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", end);
      setRe(null);
    };
    const up = () => {
      end();
      const r = started;
      if (!r) { onGo(i); return; }
      if (r.to !== r.from) onMove(r.id, r.to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", end);
  };

  const shift = (k: number): number => {
    if (!re || k < 0) return 0;
    if (k === re.from) return re.dy;
    if (re.from < re.to && k > re.from && k <= re.to) return -re.step;
    if (re.from > re.to && k >= re.to && k < re.from) return re.step;
    return 0;
  };

  return (
    <div className="bk-list" ref={box} role="listbox" aria-label={t("books.strip.label")}>
      {list.map((v, i) => {
        const k = spreadIndex(i);
        const sev = worst(checksOn(checks, v));
        const n = v.kind === "spread" ? k + 1 : null;
        const label = v.kind === "cover" || v.kind === "back" ? viewLabel(v, t) : v.kind === "spread" ? `${v.left}–${v.right}` : t("books.view.page", { page: v.left ?? v.right });
        const lifted = re && k === re.from;
        return (
          <div key={v.spread ?? v.kind} className={`bk-li${i === index ? " cur" : ""}${v.kind === "cover" || v.kind === "back" ? " cover" : ""}${lifted ? " lifted" : ""}${re ? " shifting" : ""}${dropOn?.index === i ? (dropOn.ok ? " t-drop" : " t-no") : ""}`}
               data-view={i} data-spread={v.kind === "spread" ? v.spread : undefined}
               role="option" aria-selected={i === index} tabIndex={0}
               aria-label={v.kind === "spread" ? t("books.list.item", { n: n!, label: viewLabel(v, t) }) : viewLabel(v, t)}
               style={shift(k) ? { transform: `translateY(${shift(k)}px)` } : undefined}
               onPointerDown={down(i)}
               onKeyDown={(e) => {
                 if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onGo(i); }
                 else if (v.spread && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                   e.preventDefault();
                   const to = k + (e.key === "ArrowUp" ? -1 : 1);
                   if (to >= 0 && to < book.spreads.length) onMove(v.spread, to);
                 }
               }}>
            <span className="bk-li-n">{n ?? ""}</span>
            <div className="bk-li-col">
              {/* the current and drop rings sit on their own box over the thumbnail's layer, so marking a row never repaints its pictures */}
              <span className="bk-minibox"><SpreadThumb api={api} book={book} geo={geo} v={v} w={pageW} missing={missing} /><span className="bk-mini-ring" aria-hidden="true" /></span>
              <span className="bk-li-lab"><span>{label}</span>{sev && <span className="bk-li-flag"><SeverityMark level={sev} size={12} /></span>}</span>
            </div>
            {editable && v.spread && (
              <div className="bk-li-acts">
                <button type="button" title={t("books.strip.duplicate")} aria-label={t("books.strip.duplicate")} onClick={() => onDuplicate(v.spread!)}><Copy size={12} /></button>
                <button type="button" title={t("books.strip.remove")} aria-label={t("books.strip.remove")} disabled={book.spreads.length <= 1} onClick={() => onRemove(v.spread!)}><Trash2 size={12} /></button>
              </div>
            )}
          </div>
        );
      })}
      {editable && <div className="bk-addrow"><button type="button" onClick={onAdd}><Plus size={14} />{t("books.strip.add")}</button></div>}
    </div>
  );
}
