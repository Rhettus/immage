// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what a finished paste says beyond its count (App's pasteSettings)
import { formatList, formatNumber, t } from "./i18n";
import { baseName } from "./paths";

// the paste's line about masks left out of photos without their area
// (recalculateAiMasks), naming the first few photos
export function masksSkippedText(skips: { path: string; masks: string[] }[]): string {
  if (!skips.length) return "";
  const names = skips.slice(0, 5).map((s) => baseName(s.path));
  return t("app.status.pasteMasksSkipped", {
    n: skips.length, count: formatNumber(skips.length), masks: formatList([...new Set(skips.flatMap((s) => s.masks))]),
    photos: formatList(names) + (skips.length > names.length ? "…" : ""),
  });
}
