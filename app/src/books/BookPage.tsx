// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// One page of a book as books_layout.rs lays it out: photos placed and cropped
// in their boxes, text in the book's style, white paper. The boxes come from
// Rust, so the page looks as the print will (the engine renders the same boxes).
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { t } from "../i18n";
import type { Book, BookGeometry, BookPageGeom } from "../bindings";
import type { BooksApi } from "./booksApi";
import { aspectOf, boxStyle, coverCrop, cropStyle } from "./bookModel";
import { useBookThumb } from "./bookThumbs";
import { SMALL_PX, useBookCopy } from "./bookMedia";
import { useProof, type ProofSource } from "./bookProof";
import { Move } from "lucide-react";
import { pageGuides } from "./bookGuides";
import { HANDLES, placeable } from "./bookFrames";

/** Type size in mm for a text box: a share of its box, a page of text at a reading size. The PDF export uses the same. */
export function textMm(role: string, boxH: number, pageH: number): number {
  if (role === "title") return boxH * 0.42;
  if (role === "subtitle") return boxH * 0.5;
  return boxH > pageH * 0.2 ? Math.min(6, pageH * 0.024) : boxH * 0.32;
}

/** A page given to words (the title page, a section's opener, the closing page): its first line is set as a heading, `LEAD` times the reading size. */
export const isTextPage = (role: string, boxH: number, pageH: number) => role === "caption" && boxH > pageH * 0.2;
export const LEAD = 2.2;

function PageText({ text }: { text: string }) {
  let [first, ...rest] = text.split("\n");
  let more = rest.join("\n").trim();
  // a one-line opener, "Saturday, 7 February · afternoon": the day heads, the part of it follows
  const dot = first.indexOf(" · ");
  if (!more && dot > 0) [first, more] = [first.slice(0, dot), first.slice(dot + 3)];
  return (
    <>
      <span className="bk-lead" style={{ fontSize: `${LEAD}em` }}>{first}</span>
      {more && <span className="bk-more">{more}</span>}
    </>
  );
}

export type FocusDrag = { page: number; slot: number; focus: [number, number] };

function Photo({ api, book, item, geo, px, missing, focus, selected, mark, grip, handles, onPointerDown }: {
  api: BooksApi; book: Book; item: Extract<BookPageGeom["items"][number], { kind: "photo" }>; geo: BookGeometry; px: number;
  missing: boolean; focus: [number, number] | null; selected: boolean;
  /** a class the drag gives the frame: hot, swap, lifted */
  mark?: string;
  /** the handle a selected photo is moved by, while a drag inside it reframes it */
  grip?: boolean;
  /** the handles a selected photo's frame is resized by */
  handles?: boolean;
  onPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const ref = book.photos[item.photo];
  // a photo across a spread is twice a page wide on screen
  const size = Math.min(1440, Math.ceil((px * item.box.w) / geo.width_mm / 120) * 120 * (window.devicePixelRatio || 1));
  // the book's own copy, else (until it is made) the photo's thumbnail
  // a picture drawn small (the spread list, the dock) uses the small copy: see SMALL_PX
  const copy = useBookCopy(item.photo, size <= SMALL_PX);
  const thumb = useBookThumb(api, missing || copy ? undefined : ref?.path, ref?.version ?? 0, Math.max(240, Math.round(size)));
  const url = copy ?? thumb;
  const covers = item.keep < 0.999 || item.crop.w < 1 || item.crop.h < 1;
  const crop = focus && covers ? coverCrop(ref ? aspectOf(ref) : 1.5, item.box.w, item.box.h, focus) : item.crop;
  // a print's white edge for a photo lying over another (books_render.rs draws the same)
  const edge = item.border > 0 ? { boxShadow: `0 0 0 ${(item.border * px) / geo.width_mm}px #fff` } : null;
  return (
    <div className={`bk-photo${selected ? " selected" : ""}${covers ? " movable" : ""}${mark ? ` ${mark}` : ""}`} style={{ ...boxStyle(item.box, geo), ...edge }}
         data-slot={item.slot} data-photo={item.photo} onPointerDown={onPointerDown}>
      {missing ? <div className="bk-missing" role="img" aria-label={t("books.photoMissing")}><span aria-hidden="true">!</span>{t("books.photoMissing")}</div>
        : url ? <img src={url} alt="" draggable={false} decoding="sync" style={cropStyle(crop)} />
          : <div className="bk-loading" />}
      {grip && <span className="bk-grip" data-grip="" title={t("books.photo.gripTip")} aria-hidden="true"><Move size={14} strokeWidth={1.8} /></span>}
      {handles && HANDLES.map((h) => <span key={h} className={`bk-hdl ${h}`} data-handle={h} title={t("books.photo.resizeTip")} aria-hidden="true" />)}
    </div>
  );
}

/** A page as the printer gets it; the last picture stays while a new one is drawn, and until the first comes, the page as laid out here. */
function ProofPicture({ api, source, page, laidOut }: { api: BooksApi; source: ProofSource; page: number; laidOut: ReactNode }) {
  const { url, drawing } = useProof(api, source, page);
  return (
    <>
      {url ? <img className="bk-proof-img" src={url} alt="" draggable={false} decoding="sync" /> : laidOut}
      {drawing && <span className="bk-proof-drawing" aria-hidden="true" />}
    </>
  );
}

export function BookPage({ api, book, geo, page, px, missing, side, selected, focusDrag, inside, proof, marks, hint, guides, snap, onSelect, onPhotoPointerDown, className, style }: {
  api: BooksApi; book: Book; geo: BookGeometry; page: BookPageGeom | null; px: number; missing: ReadonlySet<number>;
  side: "left" | "right" | "single";
  selected?: { slot: number } | null; focusDrag?: FocusDrag | null;
  /** an inside cover: never printed, drawn as the board */
  inside?: boolean;
  /** draw the page as the printer gets it, not from its boxes */
  proof?: ProofSource | null;
  /** classes a drag gives the page's frames, by slot */
  marks?: Record<number, string>;
  /** an unprinted word on a blank page, in the editor only */
  hint?: boolean;
  /** the print guides: the safe area, the fold, and what lies outside them (bookGuides.ts) */
  guides?: boolean;
  /** the lines a frame being placed has snapped to, in mm */
  snap?: { x: number | null; y: number | null } | null;
  onSelect?: (page: number, slot: number | null) => void;
  onPhotoPointerDown?: (page: number, slot: number, e: ReactPointerEvent<HTMLDivElement>) => void;
  className?: string; style?: CSSProperties;
}) {
  const n = page?.number ?? -1;
  // the cover's words sit on its photo
  const onPhoto = n === 0 && !!page?.items.some((it) => it.kind === "photo");
  const laid = page?.items.map((it, i) => it.kind === "photo"
        ? <Photo key={i} api={api} book={book} item={it} geo={geo} px={px} missing={missing.has(it.photo)}
                 focus={focusDrag && focusDrag.page === (it.across && n % 2 === 1 ? n - 1 : n) && focusDrag.slot === it.slot ? focusDrag.focus : null}
                 selected={!!selected && selected.slot === it.slot} mark={marks?.[it.slot]}
                 grip={!!onSelect && !!selected && selected.slot === it.slot && (placeable(book, n) || it.keep < 0.999 || it.crop.w < 1 || it.crop.h < 1)}
                 handles={!!onSelect && !!selected && selected.slot === it.slot && placeable(book, n)}
                 onPointerDown={onSelect ? (e) => { if (e.button !== 0) return; e.stopPropagation(); onPhotoPointerDown?.(n, it.slot, e); } : undefined} />
        : <div key={i} className={`bk-text ${it.style} ${it.role}${onPhoto ? " on-photo" : ""}${isTextPage(it.role, it.box.h, geo.height_mm) ? " page-text" : ""}`} dir="auto"
               style={{ ...boxStyle(it.box, geo), fontSize: (textMm(it.role, it.box.h, geo.height_mm) * px) / geo.width_mm }}>
            {isTextPage(it.role, it.box.h, geo.height_mm) ? <PageText text={it.text} /> : it.text}
          </div>);
  const label = page === null ? t("books.insideCover") : n === 0 ? t("books.view.cover") : t("books.view.page", { page: n });
  return (
    <div className={`bk-page bk-${side}${inside ? " inside" : ""}${selected ? " page-selected" : ""}${className ? ` ${className}` : ""}`}
         style={{ width: px, height: (px * geo.height_mm) / geo.width_mm, ...style }}
         data-page={page ? n : undefined} role={page && onSelect ? "button" : undefined} tabIndex={page && onSelect ? 0 : undefined}
         aria-label={label} aria-pressed={page && onSelect ? !!selected : undefined}
         onClick={page && onSelect ? (e) => { if (!(e.target as HTMLElement).closest(".bk-photo")) onSelect(n, null); } : undefined}
         onKeyDown={page && onSelect ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(n, null); } } : undefined}>
      {page && proof ? <ProofPicture api={api} source={proof} page={n} laidOut={laid} /> : laid}
      {guides && page && !proof && <Guides book={book} geo={geo} page={page} />}
      {snap && snap.x !== null && <span className="bk-snap v" style={{ left: `${(snap.x / geo.width_mm) * 100}%` }} aria-hidden="true" />}
      {snap && snap.y !== null && <span className="bk-snap h" style={{ top: `${(snap.y / geo.height_mm) * 100}%` }} aria-hidden="true" />}
      {hint && page && !proof && !page.items.length && n > 0 && <span className="bk-page-hint" aria-hidden="true">{t(page.layout === "text" ? "books.page.noText" : "books.page.blankHint")}</span>}
    </div>
  );
}


function Guides({ book, geo, page }: { book: Book; geo: BookGeometry; page: BookPageGeom }) {
  const g = pageGuides(book, geo, page);
  // a photo printed to the edge runs past the dashed line on purpose: the printer trims there, so only its subject must stay inside
  const W = geo.width_mm, H = geo.height_mm;
  const toEdge = page.items.some((it) => it.kind === "photo" && (it.box.x < 0 || it.box.y < 0 || it.box.x + it.box.w > W || it.box.y + it.box.h > H));
  return (
    <div className="bk-guides" aria-hidden="true">
      {/* named once a spread: the fold on its right-hand page, the safe line on its left-hand one unless a page prints to the edge */}
      {g.gutter && <div className="bk-guide-gutter" style={boxStyle(g.gutter, geo)}>{page.number % 2 === 1 && <span>{t("books.guides.foldLabel")}</span>}</div>}
      <div className={`bk-guide-safe${toEdge ? " to-edge" : ""}`} style={boxStyle(g.safe, geo)}>
        {(toEdge || page.number % 2 === 0) && <span>{t(toEdge ? "books.guides.edgeLabel" : "books.guides.safeLabel")}</span>}
      </div>
      {g.issues.map((is, i) => (
        <div key={i} className={`bk-guide-bad ${is.kind}`} style={boxStyle(is.rect, geo)}><span>{t(`books.guides.${is.kind}`)}</span></div>
      ))}
    </div>
  );
}
