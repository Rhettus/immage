// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { t } from "./i18n";
import type { LibraryLayoutMode } from "./settings";

function GridIcon() {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.5" y="3.5" width="7" height="7" rx="1" /><rect x="13.5" y="3.5" width="7" height="7" rx="1" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1" /><rect x="13.5" y="13.5" width="7" height="7" rx="1" />
  </svg>;
}

function JustifiedIcon() {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="8" height="7" rx="1" /><rect x="13" y="4" width="8" height="7" rx="1" />
    <rect x="3" y="13" width="5" height="7" rx="1" /><rect x="10" y="13" width="11" height="7" rx="1" />
  </svg>;
}

export function LibraryLayoutToggle({ value, onChange }: {
  value: LibraryLayoutMode;
  onChange: (mode: LibraryLayoutMode) => void;
}) {
  const justified = value === "justified";
  return <button type="button" className={`tool${justified ? " on" : ""}`}
    aria-label={t("library.layout.toggle")} aria-pressed={justified}
    title={t(justified ? "library.layout.switchToGrid" : "library.layout.switchToJustified")}
    data-library-layout={value} onClick={() => onChange(justified ? "grid" : "justified")}>
    {justified ? <JustifiedIcon /> : <GridIcon />}
  </button>;
}
