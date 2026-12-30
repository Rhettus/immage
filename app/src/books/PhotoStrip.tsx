// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The book's photos, full width under the book: each at its own shape, with
// a quiet mark of the page it is on, filtered to all, unused or used. A photo
// is dragged onto a page, or chosen and placed with Enter. The wheel scrolls
// the row sideways. While a photo from a page is carried, the row becomes the
// place to drop it to take it off. The book's own copies of its photos are
// saved in the background; their progress is in the header. "In the folders"
// shows every photo in the book's folders that is on no page, with why Immage
// left it out, and adds one to the book's photos.
import { memo, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Check, CloudOff, Inbox, LoaderCircle, Plus, TriangleAlert } from "lucide-react";
import { formatNumber, t } from "../i18n";
import type { Book, BookEligible, BookMedia, BookPhotoRef, BookWhyOut } from "../bindings";
import { newJob, whyText, type SmartApi } from "./bookSmart";
import type { BooksApi } from "./booksApi";
import { aspectOf, fileName, usedPhotos } from "./bookModel";
import { useBookThumb } from "./bookThumbs";
import { useBookCopy } from "./bookMedia";

export type PhotoFilter = "all" | "unused" | "used" | "folder";

// a print's width comes from its height (--bk-print-h in books.css) and this ratio,
// capped so one panorama does not fill the row
const MAX_ASPECT = 3;

/** Where a photo is, said short: "cover", "p. 3", "p. 12–13". */
export function placeShort(where: string) {
  return where === "cover" ? t("books.photos.onCover") : t("books.photos.onPage", { page: where });
}

function Print({ api, book, index, where, missing, offline, selected, editable, onDown, onKey }: {
  api: BooksApi; book: Book; index: number; where: string[] | undefined; missing: boolean; offline: boolean; selected: boolean; editable: boolean;
  onDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onKey: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}) {
  const p = book.photos[index];
  const copy = useBookCopy(index, true);
  const thumb = useBookThumb(api, missing || copy ? undefined : p?.path, p?.version ?? 0, 240);
  const url = copy ?? thumb;
  const a = p ? aspectOf(p) : 1.5;
  const name = p ? fileName(p) : "";
  const said = missing ? t("books.pool.photoMissing", { name }) : where ? t("books.photos.usedOn", { name, where: where.map(placeShort).join(", ") }) : t("books.photos.notUsed", { name });
  return (
    <div className={`bk-print${where ? " used" : ""}${missing ? " missing" : ""}${selected ? " sel" : ""}${editable ? "" : " still"}`}
         data-photo={index} role="option" aria-selected={selected} tabIndex={0} aria-label={said} title={said}
         style={{ aspectRatio: Math.min(a, MAX_ASPECT) }} onPointerDown={onDown} onKeyDown={onKey}>
      {url ? <img src={url} alt="" draggable={false} /> : <span className="bk-loading" />}
      {where && <span className="bk-print-tag"><Check size={10} strokeWidth={2.4} />{placeShort(where[0])}{where.length > 1 ? " +" : ""}</span>}
      {missing && <span className="bk-print-st miss"><TriangleAlert size={11} />{t("books.photos.missing")}</span>}
      {!missing && offline && <span className="bk-print-st off" title={t("books.photos.copyTip")}><CloudOff size={11} />{t("books.photos.copy")}</span>}
    </div>
  );
}

/** How far the book's copies have got. Only photos on a page or kept with the book get
 * one (books_media.rs `wanted`): a smart draft's table also lists every photo it left out. */
export function copyProgress(book: Book, media: BookMedia[]) {
  const wanted = new Set(book.pool ?? []);
  for (const k of usedPhotos(book)) wanted.add(k);
  const mine = media.filter((_, i) => wanted.has(i));
  return { done: mine.filter((m) => m.state === "saved" || m.state === "offline").length, total: mine.filter((m) => m.state !== "missing").length };
}

export function Saving({ book, media }: { book: Book; media: BookMedia[] }) {
  if (!media.length) return null;
  const { done, total } = copyProgress(book, media);
  const finished = done >= total;
  return (
    <span className={`bk-saving${finished ? " done" : ""}`} title={t("books.media.saved")} aria-live="polite">
      {finished ? <Check size={13} /> : <LoaderCircle size={13} />}
      {finished ? t("books.photos.allSaved") : t("books.photos.saving", { done: formatNumber(done), total: formatNumber(total) })}
    </span>
  );
}

// drawn again only when its own props change, not on every pointer move over the book
export const PhotoStrip = memo(PhotoStripView);

function PhotoStripView({ api, book, usage, missing, media, filter, onFilter, eligible, onAdd, selected, editable, onDown, onKey }: {
  api: BooksApi; book: Book; usage: Map<number, string[]>; missing: ReadonlySet<number>; media: BookMedia[];
  filter: PhotoFilter; onFilter: (f: PhotoFilter) => void;
  /** the smart side, for "In the folders"; none in a harness */
  eligible?: SmartApi;
  onAdd: (photo: BookPhotoRef) => void;
  selected: number | null; editable: boolean;
  onDown: (photo: number, e: ReactPointerEvent<HTMLDivElement>) => void;
  onKey: (photo: number, e: React.KeyboardEvent<HTMLDivElement>) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  // the wheel scrolls the row sideways
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); el.scrollLeft += e.deltaY; }
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  const pool = book.pool ?? [];
  const usedN = pool.filter((p) => usage.has(p)).length;
  const shown = pool.filter((p) => filter === "all" || (filter === "used") === usage.has(p));
  const options: { v: PhotoFilter; label: string; n?: number }[] = [
    { v: "all", label: t("books.pool.all") }, { v: "unused", label: t("books.photos.unused"), n: pool.length - usedN }, { v: "used", label: t("books.photos.used") },
    ...(eligible ? [{ v: "folder" as const, label: t("books.eligible.tab") }] : []),
  ];
  const folder = filter === "folder" && eligible;
  return (
    <section className="bk-photos" aria-label={t("books.pool.label")}>
      <div className="bk-photos-head">
        <h2>{t("books.photos.title")}</h2>
        <span className="bk-sub">{t("books.pool.count", { used: formatNumber(usedN), total: formatNumber(pool.length) })}</span>
        <div className="bk-seg small" role="radiogroup" aria-label={t("books.pool.show")}>
          {options.map((o) => (
            <button key={o.v} type="button" role="radio" aria-checked={filter === o.v} onClick={() => onFilter(o.v)}>
              {o.label}{o.n !== undefined && <span className="c">{formatNumber(o.n)}</span>}
            </button>
          ))}
        </div>
        <span className="bk-photos-rt">
          <Saving book={book} media={media} />
          <span className="bk-photos-how">{editable ? t("books.photos.how") : t("books.photos.howProof")}</span>
        </span>
      </div>
      <div className="bk-photos-row" ref={row} role="listbox" aria-label={folder ? t("books.eligible.tab") : t("books.pool.label")} aria-orientation="horizontal">
        {folder ? <Eligible api={api} smart={eligible} book={book} editable={editable} onAdd={onAdd} /> : <>
        {shown.map((p) => (
          <Print key={p} api={api} book={book} index={p} where={usage.get(p)} missing={missing.has(p)} offline={media[p]?.state === "offline"}
                 selected={selected === p} editable={editable} onDown={(e) => onDown(p, e)} onKey={(e) => onKey(p, e)} />
        ))}
        {!shown.length && <p className="bk-photos-empty">{pool.length ? (filter === "unused" ? t("books.photos.allIn") : t("books.photos.noneUsed")) : t("books.pool.empty")}</p>}
        </>}
      </div>
      <div className="bk-dropout" data-drop="tray" aria-hidden="true"><Inbox size={22} /><span>{t("books.drag.dropToTakeOff")}</span></div>
    </section>
  );
}

/** good spares first, then the photos not looked at, then the near-duplicates, then the rest */
const ORDER: Record<BookWhyOut, number> = { spare: 0, repeat: 1, not_analysed: 2, small: 3, low_rating: 4, preferred: 5, duplicate: 6, eyes_closed: 7, hidden: 8, no_subject: 9, blurry: 10, too_dark: 11, too_bright: 12, off_topic: 13, rejected: 14 };

function Eligible({ api, smart, book, editable, onAdd }: { api: BooksApi; smart: SmartApi; book: Book; editable: boolean; onAdd: (p: BookPhotoRef) => void }) {
  const [rows, setRows] = useState<BookEligible[] | null>(null);
  const [error, setError] = useState("");
  const [looking, setLooking] = useState<{ job: number; done: number; total: number } | null>(null);
  const read = useCallback(() => {
    void smart.eligible(book.id).then((r) => { setRows(r); setError(""); }).catch((e) => setError(String(e)));
  }, [smart, book.id]);
  // read again when the book's photos change: an added photo leaves the list
  useEffect(read, [read, book.photos.length, book.pool?.length]);
  // the job is stopped when the list goes away, not each time its progress changes
  const running = useRef<number | null>(null);
  useEffect(() => () => { if (running.current !== null) void smart.cancel(running.current); }, [smart]);
  if (error) return <p className="bk-photos-empty">{error}</p>;
  if (!rows) return <p className="bk-photos-empty"><LoaderCircle size={13} /> {t("books.eligible.reading")}</p>;
  const out = rows.filter((r) => r.page === null).sort((a, b) => ORDER[a.why ?? "spare"] - ORDER[b.why ?? "spare"]);
  const unseen = out.filter((r) => r.why === "not_analysed");
  const look = () => {
    const job = newJob();
    running.current = job;
    setLooking({ job, done: 0, total: unseen.length });
    const off = smart.onProgress((p) => { if (p.job === job) setLooking({ job, done: p.done, total: p.total }); });
    void smart.analyse(job, unseen.map((r) => r.photo)).then(read).catch(() => {}).finally(() => { off(); if (running.current === job) running.current = null; setLooking(null); });
  };
  if (!out.length) return <p className="bk-photos-empty">{t("books.eligible.none")}</p>;
  return (
    <>
      {unseen.length > 0 && (
        <div className="bk-elig-look">
          <span>{t("books.eligible.unseen", { n: unseen.length, count: formatNumber(unseen.length) })}</span>
          {looking ? <span className="bk-muted num"><LoaderCircle size={12} /> {formatNumber(looking.done)} / {formatNumber(looking.total)}</span>
            : <button type="button" className="bk-btn" onClick={look}>{t("books.eligible.look")}</button>}
        </div>
      )}
      {out.map((r) => <EligibleCard key={`${r.photo.path}:${r.photo.version ?? 0}`} api={api} row={r} editable={editable} onAdd={onAdd} />)}
    </>
  );
}

function EligibleCard({ api, row, editable, onAdd }: { api: BooksApi; row: BookEligible; editable: boolean; onAdd: (p: BookPhotoRef) => void }) {
  const p = row.photo;
  const url = useBookThumb(api, p.path, p.version ?? 0, 240);
  const a = aspectOf(p);
  const why = row.why ? whyText(row.why, row.like_page) : "";
  const good = row.why === "spare" || row.why === "not_analysed" || row.why === "repeat";
  const name = fileName(p);
  return (
    <div className={`bk-print bk-elig${good ? "" : " out"}`} role="option" aria-selected={false} style={{ aspectRatio: Math.min(a, MAX_ASPECT) }} title={`${name}\n${why}`} aria-label={`${name}: ${why}`}>
      {url ? <img src={url} alt="" draggable={false} /> : <span className="bk-loading" />}
      <span className={`bk-elig-why${good ? "" : " out"}`}>{why}</span>
      {row.in_pool ? <span className="bk-print-tag"><Check size={10} strokeWidth={2.4} />{t("books.eligible.inPhotos")}</span>
        : editable && <button type="button" className="bk-elig-add" aria-label={t("books.eligible.add", { name })} title={t("books.eligible.add", { name })} onClick={() => onAdd(p)}><Plus size={13} /></button>}
    </div>
  );
}
