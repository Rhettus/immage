// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Number and date text of the Catalog tab, shared by its cards and sections.
import { formatDate, formatNumber, language } from "../i18n";

export const DASH = "—";

export const sizeParts = (bytes: number): { value: string; unit: string } => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes, u = 0;
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u++; }
  return { value: formatNumber(n, { maximumFractionDigits: n < 10 && u ? 1 : 0 }), unit: units[u] };
};
export const sizeText = (bytes: number): string => { const s = sizeParts(bytes); return `${s.value} ${s.unit}`; };
export const dateText = (sec: number): string => formatDate(sec * 1000, { dateStyle: "medium" });
export const shortDate = (sec: number): string => formatDate(sec * 1000, { month: "short", day: "numeric" });

export const ago = (sec: number): string => {
  const d = sec - Date.now() / 1000;
  const f = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  const a = Math.abs(d);
  if (a < 60) return f.format(0, "second");
  if (a < 3600) return f.format(Math.round(d / 60), "minute");
  if (a < 86400) return f.format(Math.round(d / 3600), "hour");
  return f.format(Math.round(d / 86400), "day");
};
