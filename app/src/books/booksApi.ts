// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Books view's one door to Rust (books_cmds.rs), so a harness can stand in.
import { commands, type Book, type BookApplied, type BookList, type BookOp, type BookPhotoRef, type BookVersion, type BookView as Saved, type BookBinding, type BookSize, type BookExportTarget, type BookExportResult } from "../commands";

export interface BooksApi {
  list(): Promise<BookList>;
  read(id: string): Promise<Saved>;
  revision(id: string): Promise<number | null>;
  create(title: string, binding: BookBinding, size: string | null, photos: BookPhotoRef[]): Promise<Saved>;
  apply(id: string, base: number, ops: BookOp[], label: string): Promise<BookApplied>;
  put(book: Book, base: number, label: string): Promise<Saved>;
  duplicate(id: string, title: string): Promise<Saved>;
  remove(id: string): Promise<unknown>;
  restoreDeleted(id: string): Promise<unknown>;
  versions(id: string): Promise<BookVersion[]>;
  restore(id: string, name: string, base: number): Promise<Saved>;
  sizes(): Promise<BookSize[]>;
  photoId(path: string, version: number): Promise<number | null>;
  /** a picture of a photo as an image URL; only a harness gives one, the app asks the thumbnail cache and engine */
  thumb?(path: string, version: number, size: number): Promise<string | null>;
  /** the book's copy of a photo (books_media.rs), as JPEG; a harness has none */
  photo?(id: string, key: string, print: boolean): Promise<ArrayBuffer>;
  /** calls back as the book's copies of its photos land; returns the way to stop */
  onMedia?(cb: (id: string) => void): () => void;
  /** a page as the printer gets it (books_render.rs), as JPEG */
  pagePicture(id: string, page: number, pxPerMm: number, bleed: boolean): Promise<ArrayBuffer>;
  /** the printers books_export.rs makes files for, and whether each takes the book as it is; a harness has none */
  exportTargets?(id: string): Promise<BookExportTarget[]>;
  /** writes a printer's files into a new folder inside `folder` */
  exportBook?(id: string, target: string, folder: string): Promise<BookExportResult>;
  pickFolder?(start: string): Promise<string | null>;
  /** calls back as export pages are drawn; returns the way to stop */
  onExportProgress?(cb: (p: { done: number; of: number }) => void): () => void;
}

export const booksApi: BooksApi = {
  list: () => commands.booksList(),
  read: (id) => commands.bookRead(id),
  revision: (id) => commands.bookRevision(id),
  create: (title, binding, size, photos) => commands.bookCreate(title, binding, size, photos),
  apply: (id, base, ops, label) => commands.bookApply(id, base, ops, label),
  put: (book, base, label) => commands.bookPut(book, base, label),
  duplicate: (id, title) => commands.bookDuplicate(id, title),
  remove: (id) => commands.bookDelete(id),
  restoreDeleted: (id) => commands.bookUndelete(id),
  versions: (id) => commands.bookVersions(id),
  restore: (id, name, base) => commands.bookRestore(id, name, base),
  sizes: async () => commands.bookSizes(),
  photoId: (path, version) => commands.bookPhotoId(path, version),
  pagePicture: (id, page, pxPerMm, bleed) => commands.bookPagePicture(id, page, pxPerMm, bleed),
  photo: (id, key, print) => commands.bookPhoto(id, key, print),
  exportTargets: (id) => commands.bookExportTargets(id),
  exportBook: (id, target, folder) => commands.bookExport(id, target, folder),
  pickFolder: (start) => commands.pickFolder(start),
  onExportProgress: (cb) => {
    let off: (() => void) | null = null, gone = false;
    void import("@tauri-apps/api/event").then(({ listen }) => listen<{ done: number; of: number }>("book-export-progress", (e) => cb(e.payload)))
      .then((un) => { if (gone) un(); else off = un; }).catch(() => {});
    return () => { gone = true; off?.(); };
  },
  onMedia: (cb) => {
    let off: (() => void) | null = null, gone = false;
    void import("@tauri-apps/api/event").then(({ listen }) => listen<{ id: string }>("book-media", (e) => cb(e.payload.id)))
      .then((un) => { if (gone) un(); else off = un; }).catch(() => {});
    return () => { gone = true; off?.(); };
  },
};
