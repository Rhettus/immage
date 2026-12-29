// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Delete Rejected keeps the file of a rejected original while a virtual copy of
// it is not rejected. the page asks this of the photos it lists, so it names
// only what will go; trash_files checks every version again

import type { KeptFile } from "./bindings";
import type { ImageEntry } from "./library";

export function splitKept(list: ImageEntry[], images: readonly ImageEntry[]): { go: ImageEntry[]; kept: KeptFile[] } {
  const go: ImageEntry[] = [], kept: KeptFile[] = [];
  for (const photo of list) {
    const versions = photo.copy ? [] : images
      .filter((i) => i.path === photo.path && i.imgid !== photo.imgid && !i.rejected)
      .map((i) => i.version ?? 0);
    if (versions.length) kept.push({ filename: photo.filename, versions });
    else go.push(photo);
  }
  return { go, kept };
}
