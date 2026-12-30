// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A new book's photos, from the library's entries: small, so App.tsx imports
// it without loading the Books view.
import type { BookPhotoRef } from "../bindings";

export type NewBookRequest = { photos: BookPhotoRef[]; title: string; seq: number };

type Entry = { path: string; filename: string; version?: number; width: number; height: number; exif?: { datetime?: string; file_datetime?: string } };

/** Book photo refs for the given library photos, in capture order (file time when there is none), then by name. */
export function bookPhotos(list: Entry[]): BookPhotoRef[] {
  const when = (e: Entry) => e.exif?.datetime || e.exif?.file_datetime || "";
  return [...list]
    .sort((a, b) => when(a).localeCompare(when(b)) || a.filename.localeCompare(b.filename))
    .map((e) => ({ path: e.path, version: e.version ?? 0, asset: null, w: e.width, h: e.height }));
}
