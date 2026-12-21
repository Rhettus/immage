// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import type { ReactNode } from "react";
import { t } from "../i18n";
import { nf } from "../statsFormat";

export interface Tab { id: string; label: string; count?: number | null }

/** Underline tabs over the scrolling page, and the filter row with the primary Open in grid button: two rows of a fixed height. */
export function StatsNav({ tabs, active, onJump, openCount, onOpenGrid, busy, filterBar, refreshing, catalog }: {
  tabs: Tab[]; active: string; onJump(id: string): void; openCount: number | null; onOpenGrid(): void; busy: boolean; filterBar: ReactNode; refreshing: boolean;
  /** the Library Index tab: no filters apply and there is nothing to open in the grid */
  catalog?: boolean;
}) {
  return (
    <nav className="st-nav" aria-label={t("stats.nav.label")}>
      <div className="st-wrap">
        <div className="st-nav-row">
          {tabs.map((tab) => (
            <button key={tab.id} type="button" className="st-tab" aria-current={active === tab.id ? "true" : undefined} onClick={() => onJump(tab.id)}>
              {tab.label}{tab.count != null && tab.count > 0 && <span className="st-tab-n">{nf(tab.count)}</span>}
            </button>
          ))}
        </div>
        <div className="st-nav-row2">
          {filterBar}
          {!catalog && <button type="button" className="st-btn primary" onClick={onOpenGrid} disabled={!openCount || busy}>
            {t("stats.openGrid", { n: openCount ?? 0, count: nf(openCount ?? 0) })}
          </button>}
        </div>
      </div>
      <div className={`st-progress${refreshing ? " on" : ""}`} aria-hidden="true" />
    </nav>
  );
}
