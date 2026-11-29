// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

/** Pure, row-based geometry for the Library's justified photo layout. */

export type JustifiedId = string | number;

export interface JustifiedItem {
  id: JustifiedId;
  /** Display aspect ratio (width / height), after orientation and crop. */
  aspectRatio: number;
}

export interface JustifiedLayoutOptions {
  width: number;
  targetHeight: number;
  gapX: number;
  gapY: number;
  /** Space reserved below every row for decorations outside the image. */
  rowDecorationHeight?: number;
  /** Used until authoritative dimensions arrive. */
  fallbackAspectRatio?: number;
}

/** Parallel typed arrays keep per-photo geometry compact for large libraries. */
export interface JustifiedLayout {
  readonly ids: readonly JustifiedId[];
  readonly width: number;
  readonly gapY: number;
  readonly rowDecorationHeight: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly photoWidth: Float64Array;
  readonly photoHeight: Float64Array;
  readonly rowByIndex: Uint32Array;
  readonly rowStarts: Uint32Array;
  readonly rowCounts: Uint32Array;
  readonly rowTops: Float64Array;
  /** Includes rowDecorationHeight. */
  readonly rowHeights: Float64Array;
  readonly contentHeight: number;
}

const sanePositive = (value: number, fallback: number): number =>
  Number.isFinite(value) && value > 0 ? value : fallback;


/**
 * Calculate justified rows in one forward pass. Completed rows fill the viewport
 * exactly after pixel rounding. The last row stays left aligned at target height;
 * a panorama wider than a target row gets its own width-constrained row.
 */
export function calculateJustifiedLayout(
  input: readonly JustifiedItem[],
  options: JustifiedLayoutOptions,
): JustifiedLayout {
  const width = Math.max(1, Math.round(sanePositive(options.width, 1)));
  const target = Math.max(1, sanePositive(options.targetHeight, 1));
  const gapX = Math.max(0, Math.round(Number.isFinite(options.gapX) ? options.gapX : 0));
  const gapY = Math.max(0, Number.isFinite(options.gapY) ? options.gapY : 0);
  const decoration = Math.max(0, Number.isFinite(options.rowDecorationHeight) ? options.rowDecorationHeight! : 0);
  const fallback = sanePositive(options.fallbackAspectRatio ?? 1, 1);
  const ids = input.map(({ id }) => id);
  const n = input.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const photoWidth = new Float64Array(n);
  const photoHeight = new Float64Array(n);
  const rowByIndex = new Uint32Array(n);
  const starts: number[] = [];
  const counts: number[] = [];
  const tops: number[] = [];
  const heights: number[] = [];

  const aspect = (i: number) => sanePositive(input[i].aspectRatio, fallback);
  const innerWidthFor = (count: number) => width - Math.max(0, count - 1) * gapX;
  const heightFor = (sum: number, count: number) => Math.max(0, innerWidthFor(count)) / sum;
  let start = 0;
  let top = 0;

  while (start < n) {
    let end = start + 1;
    let sum = aspect(start);
    const panorama = sum >= 2.5;
    // A single panorama would be much shorter than target; keep it on its own.
    if (sum * target <= width && !panorama) {
      while (end < n) {
        const candidateCount = end - start + 1;
        if (innerWidthFor(candidateCount) <= 0) break;
        const candidateSum = sum + aspect(end);
        const currentError = Math.abs(heightFor(sum, end - start) - target);
        const candidateError = Math.abs(heightFor(candidateSum, end - start + 1) - target);
        if (candidateError > currentError && end > start + 1) break;
        // Don't add to a too-short panorama row: it is already a sensible singleton.
        if (end === start + 1 && heightFor(sum, 1) < target * 0.65) break;
        sum = candidateSum;
        end++;
        if (heightFor(sum, end - start) <= target) {
          // Once the row is at or below target, a worse next candidate closes it.
          if (end < n) {
            const next = sum + aspect(end);
            if (Math.abs(heightFor(next, end - start + 1) - target) > Math.abs(heightFor(sum, end - start) - target)) break;
          }
        }
      }
    }

    const count = end - start;
    const justifiedHeight = heightFor(sum, count);
    const exactFinalRow = end === n && Math.abs(justifiedHeight - target) <= 1;
    const complete = (end < n || exactFinalRow) && !panorama && justifiedHeight <= target * 1.35;
    let imageHeight = complete ? justifiedHeight : Math.min(target, justifiedHeight);
    // Panoramas and extreme input ratios can lead to sub-pixel heights; retain
    // their true ratio and width while preventing non-finite geometry.
    if (!Number.isFinite(imageHeight) || imageHeight < 0) imageHeight = 0;
    const rowHeight = imageHeight + decoration;
    starts.push(start);
    counts.push(count);
    tops.push(top);
    heights.push(rowHeight);
    let cursor = 0;
    for (let i = start; i < end; i++) {
      const w = i === end - 1 && complete
        ? Math.max(0, width - cursor)
        : imageHeight * aspect(i);
      x[i] = cursor;
      y[i] = top;
      photoWidth[i] = w;
      photoHeight[i] = imageHeight;
      rowByIndex[i] = starts.length - 1;
      cursor += w + gapX;
    }
    top += rowHeight + gapY;
    start = end;
  }

  return {
    ids, width, gapY, rowDecorationHeight: decoration,
    x, y, photoWidth, photoHeight, rowByIndex,
    rowStarts: Uint32Array.from(starts), rowCounts: Uint32Array.from(counts),
    rowTops: Float64Array.from(tops), rowHeights: Float64Array.from(heights),
    contentHeight: n ? Math.max(0, top - gapY) : 0,
  };
}

/** Find the row intersecting a vertical content coordinate in O(log rows). */
export function findRowAtY(layout: JustifiedLayout, contentY: number): number {
  const count = layout.rowTops.length;
  if (!count) return -1;
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (layout.rowTops[mid] + layout.rowHeights[mid] <= contentY) low = mid + 1;
    else high = mid;
  }
  return Math.min(low, count - 1);
}

/** Return the index in the adjacent row whose image center is nearest. */
export function findNearestInAdjacentRow(
  layout: JustifiedLayout,
  index: number,
  direction: -1 | 1,
): number {
  if (index < 0 || index >= layout.ids.length) return index;
  const row = layout.rowByIndex[index] + direction;
  if (row < 0 || row >= layout.rowStarts.length) return index;
  const center = layout.x[index] + layout.photoWidth[index] / 2;
  const start = layout.rowStarts[row];
  const end = start + layout.rowCounts[row];
  let best = start;
  let distance = Infinity;
  for (let i = start; i < end; i++) {
    const d = Math.abs(layout.x[i] + layout.photoWidth[i] / 2 - center);
    if (d < distance) { best = i; distance = d; }
  }
  return best;
}

/** Inclusive visible row range with pixel overscan, or null for an empty layout. */
export function visibleRowRange(
  layout: JustifiedLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = 1,
): readonly [number, number] | null {
  if (!layout.rowTops.length) return null;
  const first = findRowAtY(layout, Math.max(0, scrollTop));
  const last = findRowAtY(layout, Math.max(0, scrollTop) + Math.max(0, viewportHeight));
  return [Math.max(0, first - Math.max(0, Math.floor(overscan))),
    Math.min(layout.rowTops.length - 1, last + Math.max(0, Math.floor(overscan)))];
}
