// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Page layout in the Spread tab: every layout a page can take, drawn with the
// page's own photos and named, as the dock has them small under the book.
// Pointing at one shows it on the page above; a click makes it. On a spread
// with nothing selected, a switch picks the left or right page.
import { useState } from "react";
import { formatNumber, t } from "../i18n";
import type { Book, BookGeometry, BookLayout } from "../bindings";
import type { BooksApi } from "./booksApi";
import { pageGeom, pagePlan, spreadOfPage } from "./bookModel";
import { PAGE_LAYOUTS, layoutPlan, need } from "./bookEdits";
import { pageGeomFor } from "./bookLayout";
import { framesOf, framesOps, placeable } from "./bookFrames";
import { BookPage } from "./BookPage";
import type { DockPick } from "./LayoutDock";
import type { Apply } from "./BookInspector";

const TILE_W = 74;

export function LayoutPicker({ api, book, geo, pages, page: chosen, used, missing, apply, onPreview, onPick }: {
  api: BooksApi; book: Book; geo: BookGeometry;
  /** the pages in front of the reader, left first; one on the first and last page */
  pages: number[];
  /** the selected page, when one is */
  page: number | null;
  used: ReadonlySet<number>; missing: ReadonlySet<number>;
  apply: Apply;
  onPreview: (p: DockPick | null) => void;
  onPick: (p: DockPick) => void;
}) {
  const [side, setSide] = useState<number>(pages.length - 1);
  const page = chosen ?? pages[Math.min(side, pages.length - 1)];
  if (page === undefined || page <= 0) return null;
  const sp = spreadOfPage(book, page);
  const now = sp?.across ? "across" : pagePlan(book, page)?.layout ?? null;
  const h = Math.round(TILE_W * (geo.height_mm / geo.width_mm));
  const tile = (layout: BookLayout, key: string) => {
    const plan = layoutPlan(book, page, layout, used);
    const on = now === layout;
    const name = t(`books.layout.${layout}`);
    const n = need(layout);
    return (
      <button key={layout} type="button" className="bk-lp-tile" aria-pressed={on} disabled={!plan} title={`${name} (${key})`}
              onPointerEnter={() => onPreview(on ? null : { page, layout })} onPointerLeave={() => onPreview(null)}
              onFocus={() => onPreview(on ? null : { page, layout })} onBlur={() => onPreview(null)}
              onClick={() => { onPreview(null); onPick({ page, layout }); }}>
        <span className="bk-lp-page" style={{ width: TILE_W, height: h }}>
          {plan && <BookPage api={api} book={book} geo={geo} page={pageGeomFor(book, geo, page, plan)} px={TILE_W} missing={missing} side="single" />}
        </span>
        <span className="bk-lp-name">{name}</span>
        <span className="bk-lp-sub">{n ? t("books.layout.photos", { n, count: formatNumber(n) }) : "\u00a0"}</span>
      </button>
    );
  };
  // the page as it is now, kept where it lies: a start for placing photos by hand
  const free = (() => {
    const on = now === "free";
    const can = on || placeable(book, page);
    const frames = framesOf(pageGeom(geo, page));
    return (
      <button type="button" className="bk-lp-tile" aria-pressed={on} disabled={!can} title={t("books.layout.freeTip")}
              onClick={() => { if (!on) apply(framesOps(book, page, frames), t("books.undo.frame")); }}>
        <span className="bk-lp-page" style={{ width: TILE_W, height: h }}>
          {pageGeom(geo, page) && <BookPage api={api} book={book} geo={geo} page={pageGeom(geo, page)!} px={TILE_W} missing={missing} side="single" />}
        </span>
        <span className="bk-lp-name">{t("books.layout.free")}</span>
        <span className="bk-lp-sub">{t("books.layout.freeSub")}</span>
      </button>
    );
  })();
  return (
    <section className="bk-sec bk-lp">
      <h3>{t("books.layout.pageTitle")}<small>{t("books.view.page", { page })}</small></h3>
      {chosen === null && pages.length === 2 && (
        <div className="bk-seg bk-lp-side" role="radiogroup" aria-label={t("books.layout.whichPage")}>
          {pages.map((p, i) => (
            <button key={p} type="button" role="radio" aria-checked={i === side} onClick={() => setSide(i)}>
              {i === 0 ? t("books.dock.left") : t("books.dock.right")} <span className="c">{p}</span>
            </button>
          ))}
        </div>
      )}
      <div className="bk-lp-grid">
        {PAGE_LAYOUTS.map((l, k) => tile(l, String((k + 1) % 10)))}
        {free}
      </div>
      {sp && (
        <button type="button" className="bk-btn wide" aria-pressed={!!sp.across}
                onPointerEnter={() => onPreview(sp.across ? null : { page: 2 + 2 * book.spreads.indexOf(sp), layout: "across" })} onPointerLeave={() => onPreview(null)}
                onClick={() => { onPreview(null); onPick({ page: 2 + 2 * book.spreads.indexOf(sp), layout: "across" }); }}>
          {sp.across ? t("books.layout.acrossOff") : t("books.layout.across")} <span className="bk-muted">(A)</span>
        </button>
      )}
    </section>
  );
}
