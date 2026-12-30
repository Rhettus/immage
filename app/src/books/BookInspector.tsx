// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The right column: Spread (or Cover on the cover) for what is in front of
// the reader and what is selected on it, Book for the binding, size and type,
// and Print for what to know before printing and the book's own copies of its
// photos. Every field is saved when it is left, as one Undo step.
import formats from "./formats.json";
import { BookOpen, ChevronLeft, ChevronRight, CloudOff, Crosshair, EyeOff, X } from "lucide-react";
import { formatNumber, t } from "../i18n";
import type { Book, BookBinding, BookCheck, BookGeometry, BookInsight, BookOp, BookSize, BookTextStyle, BookView as Saved } from "../bindings";
import type { BooksApi } from "./booksApi";
import { BINDINGS, fileName, pageGeom, pagePlan, pageRef, spreadOfPage, usedPhotos, type BookView } from "./bookModel";
import { photoAt, type Frame } from "./bookEdits";
import { useBookThumb } from "./bookThumbs";
import { useBookCopy } from "./bookMedia";
import { SeverityMark, levelName } from "./CheckMark";
import { FrameControls } from "./BookFrameControls";
import { placeable } from "./bookFrames";
import { LayoutPicker } from "./BookLayoutPicker";
import type { DockPick } from "./LayoutDock";
import { copyProgress, placeShort } from "./PhotoStrip";

export type InspectorTab = "spread" | "book" | "print";
export type Apply = (ops: BookOp[], label: string, opts?: { toast?: string }) => void;

export function sizeLabel(s: BookSize): string {
  const inches = isInches(s);
  const n = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });
  const size = inches ? t("books.size.inches", { w: n(s.width_mm / 25.4), h: n(s.height_mm / 25.4) })
    : t("books.size.mm", { w: n(s.width_mm), h: n(s.height_mm) });
  // a printer's own size names the printer (a name, not translated)
  const printer = s.printer === "any" ? null : (formats.printers as Record<string, { name?: string }>)[s.printer]?.name;
  return printer ? `${size} · ${printer}` : size;
}
export const isInches = (s: { width_mm: number; bleed_mm: number }) => Math.abs(s.width_mm / 25.4 - Math.round(s.width_mm / 25.4 * 2) / 2) < 0.01 && s.bleed_mm > 3.1;

/** A check in the user's words. */
export function checkText(c: BookCheck) {
  const values: Record<string, string> = { ...c.values };
  if (values.binding) values.binding = t(`books.binding.${values.binding}.lower`);
  return t(`books.check.${c.code}`, values);
}

function PhotoCard({ api, book, index, missing, media }: { api: BooksApi; book: Book; index: number; missing: boolean; media: Saved["media"] }) {
  const p = book.photos[index];
  const copy = useBookCopy(index, true);
  const thumb = useBookThumb(api, missing || copy ? undefined : p?.path, p?.version ?? 0, 240);
  const url = copy ?? thumb;
  const state = missing ? <span className="bk-mf">{t("books.photo.missing")}</span>
    : media[index]?.state === "offline" ? <span className="bk-wn">{t("books.photo.offline")}</span> : t("books.photo.connected");
  return (
    <div className="bk-pcard">
      {url ? <img src={url} alt="" draggable={false} /> : <span className="bk-pcard-blank" />}
      <div>
        <div className="bk-pcard-name">{p ? fileName(p) : ""}</div>
        {p && (p.w ?? 0) > 0 && <div className="bk-pcard-sub">{t("books.photo.pixels", { w: formatNumber(p.w!), h: formatNumber(p.h!) })}</div>}
        <div className="bk-pcard-sub">{state}</div>
        {p && <PhotoWhy insight={p.insight ?? null} />}
      </div>
    </div>
  );
}

/** What Immage measured of a photo, in words: why it is fit for a page, or what is weak about it. */
function PhotoWhy({ insight: i }: { insight: BookInsight | null }) {
  if (!i) return <div className="bk-pcard-sub">{t("books.photoWhy.notMeasured")}</div>;
  const said: { text: string; weak?: boolean }[] = [];
  if (i.looked) said.push(i.subject ? { text: t(i.face ? "books.photoWhy.face" : "books.photoWhy.subject") } : { text: t("books.photoWhy.noSubject"), weak: true });
  // the same lines as books_smart.rs `judge` (HIDDEN) and `photo_note` (0.6)
  if (i.visibility != null) said.push(i.visibility >= 0.6 ? { text: t("books.photoWhy.clear") } : i.visibility >= 0.3 ? { text: t("books.photoWhy.some") } : { text: t("books.photoWhy.hidden"), weak: true });
  said.push(i.brightness < 0.16 && i.dark > 0.45 ? { text: t("books.photoWhy.dark"), weak: true } : i.light > 0.4 ? { text: t("books.photoWhy.bright"), weak: true } : { text: t("books.photoWhy.exposed") });
  return (
    <ul className="bk-pwhy" aria-label={t("books.photoWhy.title")}>
      {said.map((s) => <li key={s.text} className={s.weak ? "weak" : undefined}>{s.text}</li>)}
    </ul>
  );
}

function TextField({ label, value, multiline, onCommit, id }: { label: string; value: string; multiline?: boolean; onCommit: (v: string) => void; id: string }) {
  return (
    <label className="bk-field">
      <span>{label}</span>
      {multiline
        ? <textarea rows={3} defaultValue={value} key={`${id}:${value}`} dir="auto" onBlur={(e) => { if (e.currentTarget.value !== value) onCommit(e.currentTarget.value); }} />
        : <input defaultValue={value} key={`${id}:${value}`} dir="auto" onBlur={(e) => { if (e.currentTarget.value !== value) onCommit(e.currentTarget.value); }}
                 onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />}
    </label>
  );
}

export function TextStyles({ book, apply }: { book: Book; apply: Apply }) {
  const now = book.text_style ?? "classic";
  return (
    <div className="bk-tstyles" role="radiogroup" aria-label={t("books.textStyle.label")}>
      {(["classic", "modern", "quiet"] as BookTextStyle[]).map((s) => (
        <button key={s} type="button" role="radio" aria-checked={now === s} className={`bk-tstyle ${s}`}
                onClick={() => { if (now !== s) apply([{ op: "set_text_style", style: s }], t("books.undo.textStyle")); }}>
          <span className="aa" aria-hidden="true">Aa</span>{t(`books.textStyle.${s}`)}
        </button>
      ))}
    </div>
  );
}

function Note({ value, spread, apply }: { value: string; spread: string; apply: Apply }) {
  return (
    <section className="bk-sec">
      <h3>{t("books.why.title")}<small><EyeOff size={12} />{t("books.why.notPrinted")}</small></h3>
      <div className="bk-note-card">
        <textarea className="bk-note-body" rows={3} aria-label={t("books.why.title")} placeholder={t("books.why.placeholder")} defaultValue={value} key={`${spread}:${value}`} dir="auto"
                  onBlur={(e) => { if (e.currentTarget.value !== value) apply([{ op: "set_reason", spread, reason: e.currentTarget.value }], t("books.undo.reason")); }} />
        <p className="bk-note-foot">{t("books.why.hint")}</p>
      </div>
    </section>
  );
}

function ppiOf(book: Book, geo: BookGeometry, f: Frame): { ppi: number; w: number; h: number } | null {
  const sp = spreadOfPage(book, f.page);
  const page = sp?.across && f.page % 2 === 1 ? f.page - 1 : f.page;
  const it = pageGeom(geo, page)?.items.find((i) => i.kind === "photo" && i.slot === f.slot);
  if (!it || it.kind !== "photo") return null;
  const p = book.photos[it.photo];
  if (!p || !(p.w ?? 0)) return { ppi: 0, w: it.box.w, h: it.box.h };
  return { ppi: Math.round((p.w! * it.crop.w) / (it.box.w / 25.4)), w: it.box.w, h: it.box.h };
}

function SpreadTab({ api, saved, view, index, count, selection, photoSel, usage, apply, onNav, onTakeOff, onResetFocus, onSlot, onLayoutPreview, onLayoutPick }: {
  api: BooksApi; saved: Saved; view: BookView; index: number; count: number;
  selection: { page: number; slot: number | null } | null; photoSel: number | null; usage: Map<number, string[]>;
  apply: Apply; onNav: (by: number) => void; onTakeOff: (f: Frame) => void; onResetFocus: (f: Frame) => void; onSlot: (page: number, slot: number) => void;
  onLayoutPreview: (p: DockPick | null) => void; onLayoutPick: (p: DockPick) => void;
}) {
  const { book, geometry: geo } = saved;
  const missing = new Set(saved.missing);
  const sp = view.kind === "spread" ? book.spreads.find((s) => s.id === view.spread) ?? null : null;
  const spreadNo = view.kind === "spread" ? index - 1 : null;
  const sel = selection && selection.page > 0 ? selection : null;
  const inches = isInches(geo);
  const dims = (w: number, h: number) => inches
    ? t("books.size.inches", { w: formatNumber(w / 25.4, { maximumFractionDigits: 1 }), h: formatNumber(h / 25.4, { maximumFractionDigits: 1 }) })
    : t("books.size.mm", { w: formatNumber(w, { maximumFractionDigits: 0 }), h: formatNumber(h, { maximumFractionDigits: 0 }) });

  let body = null;
  const frame = sel && sel.slot !== null ? { page: sel.page, slot: sel.slot } : null;
  const photo = frame ? photoAt(book, frame) : null;
  const plan = sel ? pagePlan(book, sel.page) : null;
  const geoPage = sel ? pageGeom(geo, sel.page) : null;
  const fellBack = plan?.layout === "full" && geoPage?.layout === "border";
  const textField = sel && plan && (plan.layout === "text" || plan.layout === "border") && (
    <TextField id={`tx-${sel.page}`} label={plan.layout === "text" ? t("books.page.text") : t("books.page.caption")} value={plan.text ?? ""} multiline={plan.layout === "text"}
               onCommit={(v) => { const ref = pageRef(book, sel.page); if (ref) apply([{ op: "set_page", page: ref as never, layout: plan.layout, photos: (plan.photos ?? []).map((s) => s.ref), text: v }], t("books.undo.text")); }} />
  );
  if (frame && photo !== null) {
    const m = ppiOf(book, geo, frame);
    const across = !!spreadOfPage(book, frame.page)?.across;
    const covers = (() => {
      const page = across && frame.page % 2 === 1 ? frame.page - 1 : frame.page;
      const it = pageGeom(geo, page)?.items.find((i) => i.kind === "photo" && i.slot === frame.slot);
      return !!it && it.kind === "photo" && (it.crop.w < 0.999 || it.crop.h < 0.999);
    })();
    const level = !m || !m.ppi ? null : m.ppi < 200 ? "soft" : m.ppi < 300 ? "fine" : "sharp";
    body = (
      <section className="bk-sec">
        <h3>{t("books.photo.title")}<small>{across ? t("books.view.pages", { first: frame.page - (frame.page % 2 === 1 ? 1 : 0), second: frame.page + (frame.page % 2 === 0 ? 1 : 0) }) : t("books.view.page", { page: frame.page })}</small></h3>
        <PhotoCard api={api} book={book} index={photo} missing={missing.has(photo)} media={saved.media} />
        {m && (
          <dl className="bk-kv">
            <dt>{t("books.photo.printsAt")}</dt><dd className="num">{dims(m.w, m.h)}</dd>
            {level && <><dt>{t("books.photo.resolution")}</dt>
              <dd><span className={`num bk-ppi ${level}`}>{t("books.photo.ppi", { ppi: formatNumber(m.ppi) })}</span> <span className="bk-muted">{t(`books.photo.${level}`)}</span>
                <div className="bk-meter"><i className={level} style={{ width: `${Math.min(100, m.ppi / 3)}%` }} /></div></dd></>}
          </dl>
        )}
        {fellBack && <p className="bk-hint" role="status">{t("books.page.fullFallback")}</p>}
        {!across && <FrameControls book={book} geo={geo} page={frame.page} slot={frame.slot} apply={apply} onSlot={(s) => onSlot(frame.page, s)} />}
        {textField}
        {covers ? <p className="bk-hint">{t("books.photo.reframeHint")}</p> : !placeable(book, frame.page) && <p className="bk-hint">{t("books.photo.moveHint")}</p>}
        <div className="bk-btnrow">
          {covers && <button type="button" className="bk-btn" onClick={() => onResetFocus(frame)}><Crosshair size={14} />{t("books.photo.reset")}</button>}
          <button type="button" className="bk-btn" onClick={() => onTakeOff(frame)}><X size={14} />{t("books.photo.takeOff")}</button>
        </div>
      </section>
    );
  } else if (sel && plan) {
    body = (
      <section className="bk-sec">
        <h3>{t("books.page.title", { page: sel.page })}<small>{t(`books.layout.${plan.layout}`)}</small></h3>
        {textField}
        <p className="bk-hint">{t("books.page.layoutHint")}</p>
      </section>
    );
  } else if (photoSel !== null) {
    body = (
      <section className="bk-sec">
        <h3>{t("books.photo.chosen")}{usage.get(photoSel) && <small>{usage.get(photoSel)!.map(placeShort).join(", ")}</small>}</h3>
        <PhotoCard api={api} book={book} index={photoSel} missing={missing.has(photoSel)} media={saved.media} />
        <p className="bk-hint">{t("books.photo.chosenHint")}</p>
      </section>
    );
  } else {
    body = <section className="bk-sec"><h3>{t("books.photo.title")}</h3><p className="bk-hint">{t("books.photo.none")}</p></section>;
  }
  const pages = (view.kind === "spread" ? [view.left, view.right] : view.kind === "open" ? [view.right] : view.kind === "close" ? [view.left] : [])
    .filter((n): n is number => typeof n === "number" && n > 0);
  const picker = pages.length > 0 && (
    <LayoutPicker api={api} book={book} geo={geo} pages={pages} page={sel ? sel.page : null} used={usedPhotos(book)} missing={missing}
                  apply={apply} onPreview={onLayoutPreview} onPick={onLayoutPick} />
  );
  const heroTitle = spreadNo ? t("books.inspect.spread", { n: spreadNo }) : view.kind === "open" ? t("books.view.page", { page: 1 }) : t("books.view.page", { page: view.left });
  return (
    <>
      <section className="bk-sec">
        <div className="bk-rowx sp">
          <div className="bk-hero"><span className="big">{heroTitle}</span>
            {view.kind === "spread" && <span className="bk-muted num">{t("books.view.pages", { first: view.left, second: view.right })}</span>}</div>
          <div className="bk-rowx">
            <button type="button" className="bk-ib" aria-label={t("books.nav.back")} disabled={index <= 0} onClick={() => onNav(-1)}><ChevronLeft size={15} /></button>
            <button type="button" className="bk-ib" aria-label={t("books.nav.next")} disabled={index >= count - 1} onClick={() => onNav(1)}><ChevronRight size={15} /></button>
          </div>
        </div>
      </section>
      {/* fixed slots, so the picker keeps its page choice when a photo is selected or let go */}
      {frame && body}
      {picker}
      {!frame && body}
      {sp && <Note value={sp.reason ?? ""} spread={sp.id} apply={apply} />}
    </>
  );
}

function CoverTab({ api, saved, apply, onOpen }: { api: BooksApi; saved: Saved; apply: Apply; onOpen: () => void }) {
  const { book } = saved;
  const cover = book.cover.photo?.ref;
  return (
    <>
      <section className="bk-sec"><div className="bk-hero"><span className="big">{t("books.view.cover")}</span><span className="bk-muted">{t(`books.binding.${book.binding}.name`)}</span></div></section>
      <section className="bk-sec">
        <h3>{t("books.cover.text")}</h3>
        <TextField id="cv-title" label={t("books.titleLabel")} value={book.title} onCommit={(v) => apply([{ op: "set_title", title: v }], t("books.undo.title"))} />
        <TextField id="cv-sub" label={t("books.subtitleLabel")} value={book.subtitle ?? ""} onCommit={(v) => apply([{ op: "set_subtitle", subtitle: v }], t("books.undo.title"))} />
        <div className="bk-field"><span>{t("books.textStyle.label")}</span><TextStyles book={book} apply={apply} /></div>
        <button type="button" className="bk-btn wide" onClick={onOpen}><BookOpen size={14} />{t("books.nav.open")}</button>
      </section>
      <section className="bk-sec">
        <h3>{t("books.cover.photo")}</h3>
        {cover !== undefined && cover !== null && <PhotoCard api={api} book={book} index={cover} missing={saved.missing.includes(cover)} media={saved.media} />}
        <p className="bk-hint">{t("books.cover.hint")}</p>
      </section>
    </>
  );
}

function BindingArt({ b }: { b: BookBinding }) {
  const d = { hardcover: "M4 18c4-3 7-3 10 0M4 18V7c4-3 7-3 10 0v11M14 18c3-3 6-3 8 0V7c-2-3-5-3-8 0", layflat: "M2 14h20M2 14V9h20v5M12 9v5", softcover: "M4 17c3-4 6-5 8-2 2-3 5-2 8 2M4 17V8c3-4 6-5 8-2 2-3 5-2 8 2v9M12 6v9", zine: "M5 18L12 7l7 11M12 7v11M10 11h4" }[b];
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

function BookTab({ saved, sizes, apply }: { saved: Saved; sizes: BookSize[]; apply: Apply }) {
  const { book } = saved;
  const fits = sizes.filter((s) => s.bindings.includes(book.binding));
  const now = sizes.find((s) => s.id === book.size);
  const shown = now && !fits.some((s) => s.id === now.id) ? [now, ...fits] : fits;
  const pages = 2 + 2 * book.spreads.length;
  return (
    <>
      <section className="bk-sec">
        <h3>{t("books.cover.text")}</h3>
        <TextField id="bk-title" label={t("books.titleLabel")} value={book.title} onCommit={(v) => apply([{ op: "set_title", title: v }], t("books.undo.title"))} />
        <TextField id="bk-sub" label={t("books.subtitleLabel")} value={book.subtitle ?? ""} onCommit={(v) => apply([{ op: "set_subtitle", subtitle: v }], t("books.undo.title"))} />
      </section>
      <section className="bk-sec">
        <h3>{t("books.binding.label")}</h3>
        <div className="bk-bindings" role="radiogroup" aria-label={t("books.binding.label")}>
          {BINDINGS.map((b) => (
            <button key={b} type="button" role="radio" aria-checked={book.binding === b} className={`bk-binding ${b}`}
                    onClick={() => { if (book.binding !== b) apply([{ op: "set_binding", binding: b }], t("books.undo.binding")); }}>
              <BindingArt b={b} />
              <span><b>{t(`books.binding.${b}.name`)}</b><span>{t(`books.binding.${b}.say`)}</span></span>
            </button>
          ))}
        </div>
      </section>
      <section className="bk-sec">
        <h3>{t("books.size.label")}<small className="num">{t("books.pageCount", { n: pages, count: formatNumber(pages) })}</small></h3>
        <div className="bk-sizes" role="radiogroup" aria-label={t("books.size.label")}>
          {shown.map((s) => {
            const q = 30 / Math.max(s.width_mm, s.height_mm);
            return (
              <button key={s.id} type="button" role="radio" aria-checked={book.size === s.id} className="bk-szo"
                      onClick={() => { if (book.size !== s.id) apply([{ op: "set_size", size: s.id }], t("books.undo.size")); }}>
                <span className="rect" style={{ width: s.width_mm * q, height: s.height_mm * q }} aria-hidden="true" />{sizeLabel(s)}
              </button>
            );
          })}
        </div>
        <p className="bk-hint">{t("books.size.hint")}</p>
      </section>
      <section className="bk-sec"><h3>{t("books.textStyle.label")}</h3><TextStyles book={book} apply={apply} /></section>
    </>
  );
}

function PrintTab({ saved, onShow }: { saved: Saved; onShow: (page: number) => void }) {
  const { checks, media, book } = saved;
  const n = { must_fix: 0, warning: 0, note: 0 };
  checks.forEach((c) => n[c.level]++);
  const group = (level: BookCheck["level"], title: string) => {
    const l = checks.filter((c) => c.level === level);
    if (!l.length) return null;
    return (
      <>
        <div className="bk-cgroup"><SeverityMark level={level} size={12} />{title}</div>
        <ul className="bk-crows">
          {l.map((c, i) => (
            <li key={i} className="bk-crow">
              <SeverityMark level={level} size={15} />
              <span className="ct">{checkText(c)}</span>
              {c.page !== null && <button type="button" className="bk-show" onClick={() => onShow(c.page!)}>{t("books.checks.go")}</button>}
            </li>
          ))}
        </ul>
      </>
    );
  };
  const { done, total } = copyProgress(saved.book, media);
  const offline = media.map((m, i) => (m.state === "offline" ? i : -1)).filter((i) => i >= 0);
  return (
    <>
      <section className="bk-sec">
        <h3>{t("books.checks.title")}{checks.length > 0 && <small>{t("books.checks.toLook", { n: checks.length, count: formatNumber(checks.length) })}</small>}</h3>
        <div className="bk-chk-sum">
          {(["must_fix", "warning", "note"] as const).map((l) => <div key={l}><b className="num"><SeverityMark level={l} size={15} />{formatNumber(n[l])}</b><small>{levelName(l)}</small></div>)}
        </div>
        {checks.length ? <>{group("must_fix", t("books.checks.mustFixGroup"))}{group("warning", t("books.checks.warningGroup"))}{group("note", t("books.checks.noteGroup"))}</>
          : <p className="bk-allgood">{t("books.checks.none")}</p>}
      </section>
      {media.length > 0 && (
        <section className="bk-sec">
          <h3>{t("books.media.title")}<small className="num">{done < total ? t("books.photos.saving", { done: formatNumber(done), total: formatNumber(total) }) : t("books.photos.allSaved")}</small></h3>
          <p className="bk-hint">{t("books.media.saved")}</p>
          <div className="bk-bar4"><i style={{ width: `${total ? (done / total) * 100 : 100}%` }} /></div>
          {offline.length > 0 && (
            <div className="bk-crow"><CloudOff size={15} /><span className="ct"><b>{t("books.media.offline", { n: offline.length, count: formatNumber(offline.length) })}</b>
              <span>{offline.map((i) => fileName(book.photos[i])).join(", ")}</span></span></div>
          )}
        </section>
      )}
    </>
  );
}

export function BookInspector({ tab, onTab, ...p }: {
  tab: InspectorTab; onTab: (t: InspectorTab) => void;
  api: BooksApi; saved: Saved; sizes: BookSize[]; view: BookView; index: number; count: number;
  selection: { page: number; slot: number | null } | null; photoSel: number | null; usage: Map<number, string[]>;
  apply: Apply; onNav: (by: number) => void; onOpen: () => void; onShow: (page: number) => void;
  onTakeOff: (f: Frame) => void; onResetFocus: (f: Frame) => void; onSlot: (page: number, slot: number) => void;
  onLayoutPreview: (p: DockPick | null) => void; onLayoutPick: (p: DockPick) => void;
}) {
  const must = p.saved.checks.filter((c) => c.level === "must_fix").length;
  const tabs: [InspectorTab, string][] = [["spread", p.view.kind === "cover" ? t("books.view.cover") : p.view.kind === "back" ? t("books.view.back") : p.view.kind === "spread" ? t("books.inspect.spreadTab") : t("books.inspect.pageTab")], ["book", t("books.inspect.bookTab")], ["print", t("books.inspect.printTab")]];
  return (
    <aside className="bk-side" aria-label={t("books.inspect.label")}>
      <div className="bk-tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => onTab(k)}>
            {l}{k === "print" && must > 0 && <SeverityMark level="must_fix" size={12} />}
          </button>
        ))}
      </div>
      <div className="bk-side-body">
        {tab === "book" ? <BookTab saved={p.saved} sizes={p.sizes} apply={p.apply} />
          : tab === "print" ? <PrintTab saved={p.saved} onShow={p.onShow} />
            : p.view.kind === "back" ? <section className="bk-sec"><h3>{t("books.view.back")}</h3><p className="bk-hint">{t("books.back.note")}</p></section>
            : p.view.kind === "cover" ? <CoverTab api={p.api} saved={p.saved} apply={p.apply} onOpen={p.onOpen} />
              : <SpreadTab api={p.api} saved={p.saved} view={p.view} index={p.index} count={p.count} selection={p.selection} photoSel={p.photoSel} usage={p.usage}
                           apply={p.apply} onNav={p.onNav} onTakeOff={p.onTakeOff} onResetFocus={p.onResetFocus} onSlot={p.onSlot}
                           onLayoutPreview={p.onLayoutPreview} onLayoutPick={p.onLayoutPick} />}
      </div>
    </aside>
  );
}
