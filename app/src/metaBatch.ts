// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what the Metadata panel shows when several photos are edited together: a
// value the photos share, or nothing ("Mixed") when they differ. Pure, so
// verify/meta-batch.test.mjs can run it.
import { shownRating } from "./starRating";

type Photo = {
  rating: number; rejected: boolean; labels: number;
  metadata?: Partial<Record<string, string>> | null;
  exif?: { lens?: string };
};

export type Shown = { value: string; mixed: boolean };

// the common value of a text field; an unset field counts as ""
export function batchText(photos: Photo[], field: string): Shown {
  const first = photos[0]?.metadata?.[field] ?? "";
  const same = photos.every((p) => (p.metadata?.[field] ?? "") === first);
  return same ? { value: first, mixed: false } : { value: "", mixed: true };
}

// the lens field: a shared override, else a lens every photo's EXIF names
export function batchLens(photos: Photo[], detected: (lens: string | undefined) => string): Shown {
  const set = batchText(photos, "lens_override");
  if (set.mixed || set.value) return set;
  const first = detected(photos[0]?.exif?.lens);
  return photos.every((p) => detected(p.exif?.lens) === first)
    ? { value: first, mixed: false } : { value: "", mixed: true };
}

// the stars all photos show, or null when they differ
export function batchRating(photos: Photo[]): number | null {
  const first = photos.length ? shownRating(photos[0]) : 0;
  return photos.every((p) => shownRating(p) === first) ? first : null;
}

// the label bits every photo has
export const batchLabels = (photos: Photo[]): number => photos.reduce((m, p) => m & p.labels, 31);

// the change a click on star `n` makes: the star again clears when all show it
export const batchStarMeta = (photos: Photo[], n: number): { rating: number; rejected: false } =>
  ({ rating: batchRating(photos) === n ? 0 : n, rejected: false });

export const SKIP_BATCH_METADATA_CONFIRMATION_KEY = "immage.skipBatchMetadataConfirmation";

// whether committing a text or lens edit for `count` selected photos should
// ask for confirmation first
export const shouldConfirmBatchMetadata = (count: number, skipSetting: string | null | undefined): boolean =>
  count > 1 && skipSetting !== "1";

type Located = { location?: { latitude: number; longitude: number } | null };

// the location every photo shares (null when none has one), or mixed when
// they differ; `any` says whether some photo has a location to remove
export function batchLocation(photos: Located[]): { value: { latitude: number; longitude: number } | null; mixed: boolean; any: boolean } {
  const key = (p: Located) => p.location ? `${p.location.latitude},${p.location.longitude}` : "";
  const first = photos.length ? key(photos[0]) : "";
  const any = photos.some((p) => !!p.location);
  return photos.every((p) => key(p) === first)
    ? { value: photos[0]?.location ?? null, mixed: false, any }
    : { value: null, mixed: true, any };
}
