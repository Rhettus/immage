// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map view's arithmetic without the map: how large a dot is, which photos
// show when the pointer rests on it, and where they go
import type { ImageEntry } from "./library";

export type MapHover = "ring" | "card";
export interface Box { left: number; top: number; right: number; bottom: number }
/** a dot on the map's stage, in CSS pixels */
export interface Dot { x: number; y: number; radius: number }
export interface Size { width: number; height: number }

const DOT = 6, GROWTH = 0.26, LARGEST = 36;
/** A dot's radius. The power keeps one photo and a thousand both readable, and every tenfold plain to see. */
export const dotRadius = (photos: number): number => Math.min(LARGEST, DOT * Math.max(1, photos) ** GROWTH);
/** The same radius as a MapLibre expression over a feature's count. */
export const dotRadiusOf = (count: unknown): unknown[] => ["min", LARGEST, ["*", DOT, ["^", ["max", 1, count], GROWTH]]];
/** its number grows with it */
export const dotTextOf = (count: unknown): unknown[] => ["max", 10, ["min", 15, ["*", 0.55, dotRadiusOf(count)]]];

/** The photos a place shows first: the highest rated, then in the order they were taken. A rejected photo comes last. */
export function bestPhotos(photos: readonly ImageEntry[], max: number): ImageEntry[] {
  const rank = (i: ImageEntry) => (i.rejected ? -1 : i.rating);
  const taken = (i: ImageEntry) => i.exif?.datetime ?? "";
  return [...photos].sort((a, b) => rank(b) - rank(a)
    || (taken(a) < taken(b) ? -1 : taken(a) > taken(b) ? 1 : a.imgid - b.imgid)).slice(0, max);
}

export const RING_THUMB: Size = { width: 92, height: 62 };
export const RING_PHOTOS = 8, CARD_PHOTOS = 6, SMALL_PHOTOS = 3;
const EDGE = 6, WIDER = 1.18;
const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

export interface Ring { kind: "ring"; at: { left: number; top: number }[]; more: { x: number; y: number }; keep: Box }
export interface Card { kind: "card"; left: number; top: number; width: number; small: boolean; keep: Box }

/** Where the photos around a dot go on a stage of this size. A ring that does not fit is a card.
 *  `keep` is the part of the stage where the pointer may wander before they close. */
export function hoverLayout(style: MapHover, dot: Dot, stage: Size, photos: number): Ring | Card {
  const n = Math.min(RING_PHOTOS, photos), { width: w, height: h } = RING_THUMB;
  const ry = Math.max(dot.radius + 62, n > 5 ? 122 : 92), rx = ry * WIDER;
  const reachX = rx + w / 2 + EDGE, reachY = ry + h / 2 + EDGE;
  const small = stage.width < 620 || stage.height < 400;
  if (style === "ring" && !small && stage.width >= 2 * reachX && stage.height >= 2 * reachY) {
    // near an edge the ring moves in, and the dot is no longer its middle
    const x = clamp(dot.x, reachX, stage.width - reachX), y = clamp(dot.y, reachY, stage.height - reachY);
    const at = Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      return { left: x + rx * Math.cos(a) - w / 2, top: y + ry * Math.sin(a) - h / 2 };
    });
    const below = dot.y + dot.radius + 40 < stage.height;
    return { kind: "ring", at, more: { x: dot.x, y: dot.y + (below ? dot.radius + 20 : -dot.radius - 20) },
      keep: around({ left: x - reachX, top: y - reachY, right: x + reachX, bottom: y + reachY }, dot) };
  }
  const width = Math.min(small ? 264 : 304, stage.width - 2 * EDGE), height = small ? 136 : photos > 3 ? 292 : 262, gap = 10;
  const right = dot.x + dot.radius + gap, left = dot.x - dot.radius - gap - width;
  const beside = right + width + EDGE <= stage.width ? right : left >= EDGE ? left : null;
  const x = beside ?? clamp(dot.x - width / 2, EDGE, stage.width - width - EDGE);
  // with no room beside it, the card goes under or over the dot
  const under = dot.y + dot.radius + gap;
  const y = beside !== null ? dot.y - height / 2 : under + height + EDGE <= stage.height ? under : dot.y - dot.radius - gap - height;
  const top = clamp(y, EDGE, Math.max(EDGE, stage.height - height - EDGE));
  return { kind: "card", left: x, top, width, small, keep: around({ left: x, top, right: x + width, bottom: top + height }, dot) };
}
const around = (box: Box, { x, y, radius }: Dot): Box => ({
  left: Math.min(box.left, x - radius), top: Math.min(box.top, y - radius),
  right: Math.max(box.right, x + radius), bottom: Math.max(box.bottom, y + radius) });
export const within = (box: Box, x: number, y: number) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
