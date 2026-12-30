// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// what Rotate turns in the Library grid: the photo a rating key acts from, or
// the whole selection it is part of, never the open photo hidden under the grid

import { transformTargets } from "./batchPaste";
import { markScope } from "./photoMarks";
import type { ImageEntry } from "./library";

export function gridTurnTargetsFromBase(targets: ImageEntry[],
                                       partners: ReadonlyMap<number, readonly ImageEntry[]>,
                                       remote: (photo: ImageEntry) => boolean): ImageEntry[] {
  // a stacked JPEG or HEIF is left as it is, as by the right-click menu's Transform
  const behindRaw = new Set([...partners.values()].flat().map((p) => p.imgid));
  return transformTargets(targets, behindRaw, remote);
}

export function gridTurnTargets(from: ImageEntry, images: readonly ImageEntry[], selection: ReadonlySet<number>,
                                partners: ReadonlyMap<number, readonly ImageEntry[]>,
                                remote: (photo: ImageEntry) => boolean): ImageEntry[] {
  return gridTurnTargetsFromBase(markScope(from, images, selection), partners, remote);
}
