// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The dock under the open book: for each page of the spread a row of its
// possible layouts, each drawn small with the page's own photos, and Across
// both pages between them. Resting the pointer on a layout draws it on the
// real page above before anything changes; a click (or keys 1–9, 0, A) makes it.
import { memo, useMemo, useRef } from "react";
import { t } from "../i18n";
import type { Book, BookGeometry, BookLayout } from "../bindings";
import type { BooksApi } from "./booksApi";
import { pagePlan, spreadOfPage, type BookView } from "./bookModel";
import { PAGE_LAYOUTS, layoutPlan } from "./bookEdits";
import { acrossGeoms, pageGeomFor } from "./bookLayout";
import { BookPage } from "./BookPage";

export type DockPick = { page: number; layout: BookLayout | "across" };

const TILE_H = 36;

// drawn again only when its own props change, not on every pointer move over the book
export const LayoutDock = memo(LayoutDockView);

function LayoutDockView({ api, book, geo, view, used, missing, side, onSide, onPreview, onPick }: {
  api: BooksApi; book: Book; geo: BookGeometry; view: BookView; used: ReadonlySet<number>; missing: ReadonlySet<number>;
  /** the page keys 1–9, 0 act on */
  side: "left" | "right";
  onSide: (s: "left" | "right") => void;
  onPreview: (p: DockPick | null) => void;
  onPick: (p: DockPick) => void;
}) {
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aspect = geo.width_mm / geo.height_mm;
  const w = Math.round(TILE_H * aspect);
  const hover = (p: DockPick | null) => {
    if (leave.current) clearTimeout(leave.current);
    if (p) onPreview(p);
    else leave.current = setTimeout(() => onPreview(null), 70);
  };
  const sp = view.kind === "spread" ? spreadOfPage(book, view.left!) : null;
  // each tile's photos, worked out once per book and spread, not each time a group is pointed at
  const plans = useMemo(() => {
    const out = new Map<string, ReturnType<typeof layoutPlan>>();
    for (const page of [view.left, view.right]) {
      if (page === null || page === undefined) continue;
      for (const l of PAGE_LAYOUTS) out.set(`${page}:${l}`, layoutPlan(book, page, l, used));
    }
    return out;
  }, [book, view, used]);
  const tile = (page: number, layout: BookLayout, k: number) => {
    const plan = plans.has(`${page}:${layout}`) ? plans.get(`${page}:${layout}`)! : layoutPlan(book, page, layout, used);
    const on = !sp?.across && pagePlan(book, page)?.layout === layout;
    const name = t(`books.layout.${layout}`);
    return (
      <button key={layout} type="button" className="bk-lt" aria-pressed={on} disabled={!plan} style={{ width: w, height: TILE_H }}
              aria-label={t("books.bar.tileOn", { layout: name, page })} title={`${name} (${k % 10})`}
              onPointerEnter={() => hover(on ? null : { page, layout })} onPointerLeave={() => hover(null)}
              onFocus={() => hover(on ? null : { page, layout })} onBlur={() => hover(null)}
              onClick={() => { hover(null); onPick({ page, layout }); }}>
        {plan && <BookPage api={api} book={book} geo={geo} page={pageGeomFor(book, geo, page, plan)} px={w} missing={missing} side="single" className={`bk-lt-page ${layout}`} />}
        <span className="bk-lt-k" aria-hidden="true">{k % 10}</span>
      </button>
    );
  };
  const group = (page: number, where: "left" | "right") => (
    <div className={`bk-lg${side === where ? " active" : ""}`} role="group" aria-label={t("books.page.title", { page })} onPointerEnter={() => onSide(where)}>
      <span className="bk-lg-head"><b>{where === "left" ? t("books.dock.left") : t("books.dock.right")}</b><span>{page}</span></span>
      <div className="bk-lrow">{PAGE_LAYOUTS.map((l, k) => tile(page, l, k + 1))}</div>
    </div>
  );
  if (view.kind === "spread" && sp && view.left !== null && view.right !== null) {
    const first = sp.across ?? [...(sp.pages?.[0]?.photos ?? []), ...(sp.pages?.[1]?.photos ?? [])][0]
      ?? (() => { const p = (book.pool ?? []).find((q) => !used.has(q)) ?? book.pool?.[0]; return p === undefined ? null : { ref: p, focus: [0.5, 0.5] as [number, number] }; })();
    const [a, b] = first ? acrossGeoms(book, geo, view.left, first) : [null, null];
    return (
      <div className="bk-dock" role="toolbar" aria-label={t("books.layout.label")}>
        {group(view.left, "left")}
        <span className="bk-dsep" />
        <div className="bk-lg">
          <span className="bk-lg-head"><b>{t("books.dock.spread")}</b></span>
          <div className="bk-lrow">
            <button type="button" className="bk-lt wide" aria-pressed={!!sp.across} disabled={!first} style={{ width: 2 * w, height: TILE_H }}
                    aria-label={t("books.layout.across")} title={`${t("books.layout.across")} (A)`}
                    onPointerEnter={() => hover(sp.across ? null : { page: view.left!, layout: "across" })} onPointerLeave={() => hover(null)}
                    onFocus={() => hover(sp.across ? null : { page: view.left!, layout: "across" })} onBlur={() => hover(null)}
                    onClick={() => { hover(null); onPick({ page: view.left!, layout: "across" }); }}>
              {a && b && <><BookPage api={api} book={book} geo={geo} page={a} px={w} missing={missing} side="left" /><BookPage api={api} book={book} geo={geo} page={b} px={w} missing={missing} side="right" /></>}
              <span className="bk-lt-k" aria-hidden="true">A</span>
            </button>
          </div>
        </div>
        <span className="bk-dsep" />
        {group(view.right, "right")}
      </div>
    );
  }
  const single = view.kind === "open" ? view.right : view.kind === "close" ? view.left : null;
  if (single !== null && single !== undefined) {
    return <div className="bk-dock" role="toolbar" aria-label={t("books.layout.label")}>{group(single, view.kind === "open" ? "right" : "left")}</div>;
  }
  return null;
}
