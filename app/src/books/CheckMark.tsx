// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A check's level as a shape as well as a color, so it reads without color:
// an octagon must be fixed, a triangle is a warning, a circle a note.
import { t } from "../i18n";
import type { BookCheck, BookLevel } from "../bindings";

const ORDER: BookLevel[] = ["must_fix", "warning", "note"];

export function worst(checks: BookCheck[]): BookLevel | null {
  for (const l of ORDER) if (checks.some((c) => c.level === l)) return l;
  return null;
}

export function levelName(l: BookLevel) {
  return l === "must_fix" ? t("books.checks.mustFixName") : l === "warning" ? t("books.checks.warningName") : t("books.checks.noteName");
}

export function SeverityMark({ level, size = 14 }: { level: BookLevel; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={`bk-sev lv-${level}`} role="img" aria-label={levelName(level)}>
      {level === "must_fix" && <><path d="M5.2 1.5h5.6l3.7 3.7v5.6l-3.7 3.7H5.2l-3.7-3.7V5.2z" fill="currentColor" /><path d="M8 4.6v4.2M8 11v.2" stroke="#1a1a1c" strokeWidth="1.7" /></>}
      {level === "warning" && <><path d="M8 1.6l7 12.6H1z" fill="currentColor" strokeLinejoin="round" /><path d="M8 6v3.8M8 11.8v.2" stroke="#1a1a1c" strokeWidth="1.6" /></>}
      {level === "note" && <><circle cx="8" cy="8" r="6.6" fill="currentColor" /><path d="M8 7.2v4.2M8 4.8v.2" stroke="#1a1a1c" strokeWidth="1.6" /></>}
    </svg>
  );
}
