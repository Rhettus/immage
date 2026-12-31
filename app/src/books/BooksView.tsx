// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Books: every book as its cover, in the grid's place (as Statistics is), and
// the editor of the one opened. A book is made from the selected photos (Photo
// > New Book from Selection) or here from the photos in view. Deleting a book
// can be undone until Immage closes.
import { useCallback, useEffect, useState } from "react";
import { formatDate, formatNumber, t } from "../i18n";
import { useDialogFocus } from "../useDialogFocus";
import type { BookBinding, BookList, BookSize, BookSummary } from "../bindings";
import type { NewBookRequest } from "./bookPhotos";
import { booksApi as defaultApi, type BooksApi } from "./booksApi";
import { BookEditor, sizeLabel } from "./BookEditor";
import { BINDINGS } from "./bookModel";
import { fixedText, keptText, newJob, progressText, smartApi, startingSize, type SmartApi } from "./bookSmart";
import { useBookThumb } from "./bookThumbs";
import { BooksChat } from "./BooksChat";
import formats from "./formats.json";
import "./books.css";


function Cover({ api, b, onOpen }: { api: BooksApi; b: BookSummary; onOpen: () => void }) {
  const url = useBookThumb(api, b.cover?.path, b.cover?.version ?? 0, 480);
  return (
    <button type="button" className={`bk-cover-card ${b.binding}`} onClick={onOpen}>
      <span className="bk-cover-art" style={{ aspectRatio: `${b.width_mm} / ${b.height_mm}` }}>
        {url ? <img src={url} alt="" draggable={false} /> : <span className="bk-cover-blank" />}
      </span>
      <span className="bk-cover-title">{b.title || t("books.untitled")}</span>
      <span className="bk-cover-meta">
        {t(`books.binding.${b.binding}.name`)} · {t("books.pageCount", { n: b.pages, count: formatNumber(b.pages) })} · {formatDate(new Date(b.updated), { dateStyle: "medium" })}
      </span>
    </button>
  );
}

type PrinterRule = { name?: string; pages?: Partial<Record<BookBinding, { min: number; max: number }>> };
const PRINTERS = formats.printers as Record<string, PrinterRule>;
/** the printers in the order the dialog offers them: undecided first, then the labs, then the small formats */
const PRINTER_ORDER = ["any", "blurbweb", "lulu", "prodigi", "selphy", "dirtylittlezine"];

function NewBookDialog({ request, sizes, canPick, working, onCreate, onClose }: {
  request: NewBookRequest; sizes: BookSize[];
  /** the smart draft is there to offer (not in a harness) */
  canPick: boolean;
  /** the smart draft's progress while it runs; the dialog waits for it */
  working: string | null;
  onCreate: (title: string, binding: BookBinding, size: string, pick: boolean) => void; onClose: () => void;
}) {
  const box = useDialogFocus<HTMLDivElement>(onClose);
  const [pick, setPick] = useState(true);
  const [title, setTitle] = useState(request.title);
  // the printer first: its sizes, bindings, bleed and page range shape the whole book
  const [printer, setPrinter] = useState("any");
  const printers = [...new Set(sizes.map((s) => s.printer))].sort((a, b) => order(a) - order(b));
  const mine = sizes.filter((s) => s.printer === printer);
  const offered = BINDINGS.filter((b) => mine.some((s) => s.bindings.includes(b)));
  const [binding, setBinding] = useState<BookBinding>("hardcover");
  const bindingNow = offered.includes(binding) ? binding : offered[0] ?? binding;
  const fits = mine.filter((s) => s.bindings.includes(bindingNow));
  // until the owner picks one: the default size, on its side when most photos are wide
  const [picked, setSize] = useState<string | null>(null);
  const size = picked ?? (printer === "any" ? startingSize(sizes, request.photos, "any.8x10") : fits[0]?.id ?? "");
  const sizeNow = fits.some((s) => s.id === size) ? size : fits[0]?.id ?? size;
  const range = PRINTERS[printer]?.pages?.[bindingNow];
  const name = (p: string) => PRINTERS[p]?.name ?? p;
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
         onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div ref={box} className="modal bk-new" role="dialog" aria-modal="true" aria-labelledby="bk-new-title">
        <div className="modal-head"><h2 id="bk-new-title">{t("books.new.title")}</h2></div>
        <div className="modal-body">
          <p className="bk-hint">{t("books.new.photos", { n: request.photos.length, count: formatNumber(request.photos.length) })}</p>
          <label className="bk-field"><span>{t("books.titleLabel")}</span>
            <input value={title} onChange={(e) => setTitle(e.currentTarget.value)} autoFocus /></label>
          <div className="bk-field" role="radiogroup" aria-label={t("books.new.printer")}>
            <span>{t("books.new.printer")}</span>
            <div className="bk-printers">
              {printers.map((p) => (
                <button key={p} type="button" role="radio" aria-checked={printer === p} className="bk-printer"
                        onClick={() => { setPrinter(p); setSize(null); }}>
                  <b>{p === "any" ? t("books.new.undecided") : name(p)}</b>
                  <span>{p === "any" ? t("books.new.undecidedSay") : BINDINGS.filter((b) => sizes.some((s) => s.printer === p && s.bindings.includes(b))).map((b) => t(`books.binding.${b}.name`)).join(" · ")}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="bk-field" role="radiogroup" aria-label={t("books.binding.label")}>
            <span>{t("books.binding.label")}</span>
            <div className="bk-bindings compact">
              {offered.map((b) => (
                <button key={b} type="button" role="radio" aria-checked={bindingNow === b} className="bk-binding" onClick={() => setBinding(b)}>
                  <b>{t(`books.binding.${b}.name`)}</b><span>{t(`books.binding.${b}.say`)}</span>
                </button>
              ))}
            </div>
          </div>
          <label className="bk-field"><span>{t("books.size.label")}</span>
            <select value={sizeNow} onChange={(e) => setSize(e.currentTarget.value)}>
              {fits.map((s) => <option key={s.id} value={s.id}>{sizeLabel(s)}</option>)}
            </select></label>
          {/* always there, so the dialog keeps its height from printer to printer */}
          <p className="bk-hint bk-range">{printer !== "any" && range && range.max > 0 ? (range.min === range.max
            ? t("books.new.pagesExact", { printer: name(printer), n: formatNumber(range.min) })
            : t("books.new.pages", { printer: name(printer), min: formatNumber(range.min), max: formatNumber(range.max) })) : "\u00a0"}</p>
          {canPick && (
            <label className="row check bk-pick">
              <input type="checkbox" checked={pick} disabled={working !== null} onChange={(e) => setPick(e.currentTarget.checked)} />
              <span><b>{t("books.new.smart")}</b><br /><span className="bk-hint">{t("books.new.smartSay")}</span></span>
            </label>
          )}
          {canPick && pick ? null : <p className="bk-hint">{t("books.new.hint")}</p>}
          {working !== null && <p className="bk-hint" role="status" aria-live="polite">{working}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("books.cancel")}</button>
          <button type="button" className="btn primary" disabled={working !== null} onClick={() => onCreate(title.trim(), bindingNow, sizeNow, canPick && pick)}>{t("books.new.make")}</button>
        </div>
      </div>
    </div>
  );
}

function order(p: string) {
  const i = PRINTER_ORDER.indexOf(p);
  return i < 0 ? PRINTER_ORDER.length : i;
}

const SHELF_POLL_MS = 5000;

export default function BooksView({ api = defaultApi, smart = api === defaultApi ? smartApi : undefined, request, inView, onClose, onLearnMore, openId = null, show = null }: {
  api?: BooksApi;
  /** the smart draft (bookSmart.ts); none in a harness, which then makes books by hand only */
  smart?: SmartApi;
  /** photos chosen for a new book (Photo > New Book from Selection) */
  request: NewBookRequest | null;
  /** the photos in view in the grid, for New book here */
  inView: () => NewBookRequest | null;
  onClose: () => void;
  onLearnMore: () => void;
  /** a book to open at once (the harness) */
  openId?: string | null;
  /** a book an assistant asked to show (open_in_immage); a new seq opens it again */
  show?: { id: string; seq: number } | null;
}) {
  const [list, setList] = useState<BookList | null>(null);
  const [open, setOpen] = useState<string | null>(openId);
  const [asking, setAsking] = useState<NewBookRequest | null>(null);
  const [sizes, setSizes] = useState<BookSize[]>([]);
  const [deleted, setDeleted] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [working, setWorking] = useState<{ job: number; text: string } | null>(null);
  // what a smart draft kept and fixed, said once as its book opens
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  // Chat in Books: kept while the shelf and editor change under it
  const [chat, setChat] = useState(false);
  const chatDrawer = <BooksChat open={chat} onClose={() => setChat(false)} onOpenBook={(id) => { setAsking(null); setOpen(id); refresh(); }} />;

  // the same list keeps the same object, so a poll that finds nothing new draws nothing
  const refresh = useCallback(() => {
    void api.list().then((next) => setList((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next))).catch((e) => setError(String(e)));
  }, [api]);
  useEffect(() => { refresh(); void api.sizes().then(setSizes); }, [api, refresh]);
  useEffect(() => { if (request) { setOpen(null); setAsking(request); } }, [request?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (show) { setAsking(null); setOpen(show.id); refresh(); } }, [show?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  // the shelf shows books an assistant makes meanwhile
  useEffect(() => {
    if (open) return;
    const timer = setInterval(refresh, SHELF_POLL_MS);
    return () => clearInterval(timer);
  }, [open, refresh]);

  const create = (title: string, binding: BookBinding, size: string, pick: boolean) => {
    const req = asking;
    if (!req) return;
    if (pick && smart) {
      // the dialog stays up with the progress until the book is made
      const job = newJob();
      setWorking({ job, text: t("books.new.measuring", { done: "0", total: String(req.photos.length) }) });
      const off = smart.onProgress((p) => { if (p.job === job) setWorking({ job, text: progressText(p) }); });
      void smart.createSmart(job, title || t("books.untitled"), binding, size, req.photos, null)
        .then((d) => {
          setAsking(null);
          setNotice({ id: d.view.book.id, text: [keptText(d), fixedText(d.fixed)].filter(Boolean).join(" ") });
          setOpen(d.view.book.id);
          refresh();
        })
        .catch((e) => { if (String(e) !== "cancelled") setError(String(e)); })
        .finally(() => { off(); setWorking(null); });
      return;
    }
    setAsking(null);
    void api.create(title || t("books.untitled"), binding, size, req.photos)
      .then((v) => { setOpen(v.book.id); refresh(); })
      .catch((e) => setError(String(e)));
  };
  const closeNew = () => {
    if (working && smart) void smart.cancel(working.job);
    setAsking(null);
  };
  const remove = (b: BookSummary) => {
    setMenu(null);
    void api.remove(b.id).then(() => { setDeleted({ id: b.id, title: b.title }); refresh(); }).catch((e) => setError(String(e)));
  };
  const duplicate = (b: BookSummary) => {
    setMenu(null);
    void api.duplicate(b.id, t("books.copyOf", { title: b.title })).then(() => refresh()).catch((e) => setError(String(e)));
  };

  if (open) return <div className="bk-root"><BookEditor key={open} api={api} smart={smart} id={open} notice={notice?.id === open ? notice.text : undefined} chatOpen={chat} onChat={() => setChat((c) => !c)} onBack={() => { setOpen(null); setNotice(null); refresh(); }} />{chatDrawer}</div>;

  const books = list?.books ?? [];
  return (
    <div className="bk-root">
      <div className="bk-shelf">
        <header className="bk-shelf-head">
          <h2>{t("books.title")}</h2>
          <span className="bk-bar-gap" />
          <button type="button" className="btn" onClick={onLearnMore}>{t("books.learnMore")}</button>
          <button type="button" className="btn" aria-expanded={chat} onClick={() => setChat((c) => !c)}>{t("books.chat.button")}</button>
          <button type="button" className="btn primary" onClick={() => {
            const req = inView();
            if (req && req.photos.length) setAsking(req); else setError(t("books.new.none"));
          }}>{t("books.new.button")}</button>
          <button type="button" className="btn" onClick={onClose}>{t("books.close")}</button>
        </header>
        {deleted && (
          <p className="bk-note" role="status">
            {t("books.deleted", { title: deleted.title || t("books.untitled") })}{" "}
            <button type="button" className="btn small" onClick={() => void api.restoreDeleted(deleted.id).then(() => { setDeleted(null); refresh(); })}>{t("books.undo.button")}</button>
          </p>
        )}
        {error && <p className="bk-error" role="alert">{error}</p>}
        {list && !books.length && (
          <div className="bk-empty">
            <h3>{t("books.empty.title")}</h3>
            <p>{t("books.empty.body")}</p>
            <p className="bk-hint">{t("books.empty.assistant")}</p>
          </div>
        )}
        <div className="bk-shelf-grid">
          {books.map((b) => (
            <div key={b.id} className="bk-shelf-item">
              <Cover api={api} b={b} onOpen={() => setOpen(b.id)} />
              <button type="button" className="bk-shelf-more" aria-haspopup="menu" aria-expanded={menu === b.id}
                      aria-label={t("books.more", { title: b.title || t("books.untitled") })} onClick={() => setMenu(menu === b.id ? null : b.id)}>⋯</button>
              {menu === b.id && (
                <div className="context-menu bk-shelf-menu" role="menu" onMouseLeave={() => setMenu(null)}>
                  <button type="button" role="menuitem" onClick={() => { setMenu(null); setOpen(b.id); }}>{t("books.open")}</button>
                  <button type="button" role="menuitem" onClick={() => duplicate(b)}>{t("books.duplicate")}</button>
                  <button type="button" role="menuitem" onClick={() => remove(b)}>{t("books.delete")}</button>
                </div>
              )}
            </div>
          ))}
        </div>
        {!!list?.damaged.length && (
          <p className="bk-hint">{t("books.damaged", { n: list.damaged.length, count: formatNumber(list.damaged.length) })}</p>
        )}
      </div>
      {chatDrawer}
      {asking && <NewBookDialog request={asking} sizes={sizes} canPick={!!smart} working={working?.text ?? null} onCreate={create} onClose={closeNew} />}
    </div>
  );
}
