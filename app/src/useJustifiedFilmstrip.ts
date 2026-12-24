// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { calculateJustifiedLayout, findRowAtY, type JustifiedLayout } from "./justifiedLayout";
import { type ImageEntry, type Known, type ThumbLoader, knownKey } from "./library";
import { displayAspectRatio } from "./aspectRatio";

type PhotoId = string | number;
const idFor = (image: ImageEntry | Known) => "imgid" in image ? image.imgid : knownKey(image);

// Shared thumbnail header and footer are 18px each with 3px outer margins.
const JUSTIFIED_DECORATIONS = 42;
const JUSTIFIED_GAP = 6;

// the width the grid's rows have, inside its padding. 0 while the window is
// still hidden at startup: rows laid out in no width are not the ones a saved
// scroll position belongs to, and taking it then would lose it
export const gridRoom = (node: HTMLElement) => {
  const css = getComputedStyle(node);
  return Math.max(0, Math.floor(node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)));
};

export type LibraryNavigation = { move: (id: number | null, code: string) => number | null };

export function useJustifiedFilmstrip(
  enabled: boolean, root: RefObject<HTMLDivElement | null>, images: (ImageEntry | Known)[],
  pending: string[], more: boolean, loader: ThumbLoader, size: number,
) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = root.current;
    if (!enabled || !node) return;
    const measure = () => setWidth(gridRoom(node));
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    });
    observer.observe(node);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [enabled, root, images.length + pending.length === 0]);

  const [aspectRevision, setAspectRevision] = useState(0);
  const entries = useMemo(() => {
    if (!enabled) return null;
    const ids = new Map<PhotoId, number>();
    const items = images.map((image, index) => {
      const id = idFor(image);
      ids.set(id, index);
      return { id, fallback: displayAspectRatio(image) };
    });
    pending.forEach((path) => items.push({ id: path, fallback: 1 }));
    if (more) items.push({ id: "", fallback: 1 });
    return { ids, items };
  }, [enabled, images, pending, more]);

  const items = useMemo(() => entries?.items.map(({ id, fallback }) => ({
    id, aspectRatio: loader.aspectRatio(id, fallback),
  })), [entries, loader, aspectRevision]);

  useEffect(() => {
    if (!entries || !items) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const differs = (id: PhotoId) => {
      const index = entries.ids.get(id);
      if (index === undefined) return false;
      const previous = items[index].aspectRatio;
      return Math.abs(previous - loader.aspectRatio(id, entries.items[index].fallback)) > previous * 0.005;
    };
    const refresh = (id: PhotoId | null) => {
      if (timer !== undefined || (id !== null && !differs(id))) return;
      // Let the thumbnails paint first and combine a burst into one reflow.
      timer = setTimeout(() => {
        timer = undefined;
        setAspectRevision((revision) => revision + 1);
      }, 150);
    };
    const unwatch = loader.watchAspects(refresh);
    // Include thumbnails completed between rendering and subscription.
    for (const id of entries.ids.keys()) {
      if (differs(id)) { refresh(id); break; }
    }
    return () => { unwatch(); clearTimeout(timer); };
  }, [loader, entries, items]);

  // Rating or flag updates can replace entries while leaving their IDs and
  // displayed ratios intact. Reuse the geometry across those updates.
  const cached = useRef<{ items: NonNullable<typeof items>; width: number; size: number; layout: JustifiedLayout } | null>(null);
  const layout = useMemo(() => {
    if (!items || !width) return null;
    const old = cached.current;
    if (old && old.width === width && old.size === size && old.items.length === items.length &&
        items.every((item, index) => item.id === old.items[index].id && item.aspectRatio === old.items[index].aspectRatio))
      return old.layout;
    const result = calculateJustifiedLayout(items, {
      width, targetHeight: size, gapX: JUSTIFIED_GAP, gapY: JUSTIFIED_GAP,
      rowDecorationHeight: JUSTIFIED_DECORATIONS,
    });
    cached.current = { items, width, size, layout: result };
    return result;
  }, [items, width, size]);
  return { layout, indices: entries?.ids };
}

export function justifiedWindow(layout: JustifiedLayout, top: number, view: number) {
  const rows = layout.rowStarts.length;
  if (!rows) return { first: 0, last: 0, before: 0, after: 0 };
  const first = Math.max(0, findRowAtY(layout, top) - 3);
  const last = Math.min(rows - 1, findRowAtY(layout, top + view) + 3);
  return { first: layout.rowStarts[first], last: layout.rowStarts[last] + layout.rowCounts[last], before: 0, after: 0 };
}

export function justifiedDestination(
  layout: JustifiedLayout, images: (ImageEntry | Known)[], index: number, code: string, viewport: number,
): number | null {
  const scan = (start: number, step: number) => {
    for (let at = start; at >= 0 && at < images.length; at += step) {
      const image = images[at];
      if ("imgid" in image) return image.imgid;
    }
    return null;
  };
  if (code === "Home") return scan(0, 1);
  if (code === "End") return scan(images.length - 1, -1);
  if (index < 0) return scan(code === "ArrowLeft" ? images.length - 1 : 0, code === "ArrowLeft" ? -1 : 1);
  if (code === "ArrowLeft") return scan(index - 1, -1);
  if (code === "ArrowRight") return scan(index + 1, 1);
  const row = layout.rowByIndex[index];
  const direction = code === "ArrowUp" || code === "PageUp" ? -1 : 1;
  const page = code === "PageDown" || code === "PageUp";
  const lastRow = layout.rowByIndex[images.length - 1];
  const center = layout.x[index] + layout.photoWidth[index] / 2;
  const target = page
    ? findRowAtY(layout, layout.rowTops[row] + direction * viewport)
    : row + direction;
  for (let next = direction < 0 ? Math.min(row - 1, target) : Math.min(lastRow, Math.max(row + 1, target));
       next >= 0 && next <= lastRow && next !== row; next += direction) {
    let closest = Infinity;
    let id: number | null = null;
    const start = layout.rowStarts[next];
    const end = Math.min(images.length, start + layout.rowCounts[next]);
    for (let at = start; at < end; at++) {
      const image = images[at];
      if (!("imgid" in image)) continue;
      const distance = Math.abs(layout.x[at] + layout.photoWidth[at] / 2 - center);
      if (distance < closest) { closest = distance; id = image.imgid; }
    }
    if (id !== null) return id;
  }
  return page ? scan(direction < 0 ? 0 : images.length - 1, direction) ?? null : null;
}
