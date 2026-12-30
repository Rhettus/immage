// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The smart side of Books (books_analysis.rs, books_smart.rs): a new book whose
// photos Immage chooses, the photos' measurements, Eligible photos with why
// each one is out, and the words for what Immage fixed by itself. One door to
// Rust here too, so a harness can stand in.
import { commands, type BookBinding, type BookDrafted, type BookEligible, type BookFix, type BookFocus, type BookPhotoRef, type BookSize, type BookWhyOut } from "../commands";
import { t } from "../i18n";

export type AnalysisStage = "measuring" | "subjects" | "eyes" | "waiting";
/** the `book-analysis-progress` event */
export type AnalysisProgress = { job: number; stage: AnalysisStage; done: number; total: number; path: string };

export interface SmartApi {
  /** a new book chosen and laid out from `photos`; `target` photos (36 when null),
   *  about `focus` (keywords to keep to or leave out, people) when given */
  createSmart(job: number, title: string, binding: BookBinding, size: string | null, photos: BookPhotoRef[], target: number | null, focus?: BookFocus | null): Promise<BookDrafted>;
  /** `photos` with their measurements (`insight`), for photos not measured yet */
  analyse(job: number, photos: BookPhotoRef[]): Promise<BookPhotoRef[]>;
  /** stops `createSmart` or `analyse`; it rejects with "cancelled" */
  cancel(job: number): Promise<unknown>;
  /** every photo in the book's folders, on its pages or not, and why not */
  eligible(id: string): Promise<BookEligible[]>;
  /** calls back with each progress event; returns the way to stop */
  onProgress(cb: (p: AnalysisProgress) => void): () => void;
}

export const smartApi: SmartApi = {
  createSmart: (job, title, binding, size, photos, target, focus) => commands.bookCreateSmart(job, title, binding, size, photos, target, focus ?? null),
  analyse: (job, photos) => commands.bookAnalyse(job, photos),
  cancel: (job) => commands.bookAnalysisCancel(job),
  eligible: (id) => commands.bookEligible(id),
  onProgress: (cb) => {
    let off: (() => void) | null = null, gone = false;
    void import("@tauri-apps/api/event").then(({ listen }) => listen<AnalysisProgress>("book-analysis-progress", (e) => cb(e.payload)))
      .then((un) => { if (gone) un(); else off = un; }).catch(() => {});
    return () => { gone = true; off?.(); };
  },
};

let jobs = 0;
/** a job number for one run, unique in this page */
export function newJob(): number {
  jobs += 1;
  return Date.now() * 1000 + (jobs % 1000);
}

/** The progress line under the New book dialog. */
export function progressText(p: AnalysisProgress): string {
  const values = { done: String(p.done), total: String(p.total) };
  if (p.stage === "waiting") return t("books.new.waiting");
  if (p.stage === "eyes") return t("books.new.eyes", values);
  return t(p.stage === "subjects" ? "books.new.subjects" : "books.new.measuring", values);
}

/** Why a photo is not on a page, in the user's words. `likePage` is the page of the
 * photo a near-duplicate is like (0 the cover), when that photo is on one. */
export function whyText(why: BookWhyOut, likePage: number | null = null): string {
  if (why === "duplicate") {
    if (likePage === 0) return t("books.why.duplicate_cover");
    if (likePage !== null) return t("books.why.duplicate", { page: String(likePage) });
    return t("books.why.duplicate_any");
  }
  return t(`books.why.${why}`);
}

/** "Kept 31 of 164 photos." after a smart draft. */
export function keptText(d: BookDrafted): string {
  const total = d.view.book.photos.length;
  return t("books.new.kept", { kept: String(total - d.left_out.length), total: String(total) });
}

/** One thing Immage fixed, in the user's words. */
export function fixText(f: BookFix): string {
  const values: Record<string, string> = { ...f.values };
  if (values.binding) values.binding = t(`books.binding.${values.binding}.lower`);
  return t(`books.fixed.${f.code}`, values);
}

/** Everything fixed after one change, for one toast; empty when nothing was. */
export function fixedText(fixes: BookFix[]): string {
  return fixes.map(fixText).join(" ");
}

/** The size a new book starts at: `fallback`, unless most of the photos are wider
 *  than tall, when the same size turned on its side (10x8 for 8x10) is offered
 *  instead, so a landscape photo fills a page. Photos of unknown size do not count. */
export function startingSize(sizes: BookSize[], photos: BookPhotoRef[], fallback: string): string {
  const known = photos.filter((p) => (p.w ?? 0) > 0 && (p.h ?? 0) > 0);
  const wide = known.filter((p) => p.w! > p.h! * 1.05).length;
  if (known.length === 0 || wide * 2 <= known.length) return fallback;
  const base = sizes.find((s) => s.id === fallback);
  const turned = base && sizes.find((s) => s.width_mm === base.height_mm && s.height_mm === base.width_mm && s.width_mm > s.height_mm);
  return turned?.id ?? fallback;
}
