// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

type Dimensions = { width: number; height: number };

const validRatio = (width: number, height: number): number | undefined =>
  Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? width / height : undefined;

/** A temporary ratio from library metadata, replaced by loaded thumbnail dimensions. */
export function displayAspectRatio(
  entry: { width: number; height: number; exif?: { file_width?: number; file_height?: number } },
  fallback = 1,
): number {
  return validRatio(entry.width, entry.height)
    ?? validRatio(entry.exif?.file_width ?? 0, entry.exif?.file_height ?? 0)
    ?? (Number.isFinite(fallback) && fallback > 0 ? fallback : 1);
}

/** The dimensions of the displayed thumbnail, including orientation and edits. */
export function bitmapAspectRatio(bitmap: Dimensions): number | undefined {
  return validRatio(bitmap.width, bitmap.height);
}
