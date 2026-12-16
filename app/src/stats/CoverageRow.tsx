// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// One pipeline's coverage, in the coverage banner's anatomy (icon, text, bar, status) but two lines tall: a ring with the
// percentage, the name and what it is for, the segmented bar (every segment has its own pattern as well as its colour) with
// its counts, and a status slot (Off, Paused, or the Pause button). The row has a fixed height, so a refresh moves nothing.
import type { ReactNode } from "react";
import type { StatsPipeline } from "../bindings";
import { t } from "../i18n";
import { coverage, pipelineMode, segments, type PipelineId } from "../statsCatalog";
import { nf, pct0 } from "../statsFormat";
import { CoverageBar } from "./CoverageBar";
import { DASH } from "./catalogFormat";

const R = 16, C = 20, CIRC = 2 * Math.PI * R;

/** a 40 px ring: done in cyan, pending in amber behind it, the percentage inside; the same numbers are printed in the row */
export function CoverageRing({ done, pending, label, unknown }: { done: number; pending: number; label: string; unknown: boolean }) {
  return (
    <svg className="st-ring" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
      <circle cx={C} cy={C} r={R} fill="none" stroke="var(--track)" strokeWidth="5" />
      {!unknown && pending > 0 && <circle cx={C} cy={C} r={R} fill="none" stroke="var(--stat-amber)" strokeOpacity=".8" strokeWidth="5" strokeDasharray={`${Math.min(1, done + pending) * CIRC} ${CIRC}`} transform={`rotate(-90 ${C} ${C})`} />}
      {!unknown && done > 0 && <circle cx={C} cy={C} r={R} fill="none" stroke="var(--stat-cyan)" strokeWidth="5" strokeLinecap="butt" strokeDasharray={`${Math.min(1, done) * CIRC} ${CIRC}`} transform={`rotate(-90 ${C} ${C})`} />}
      <text x={C} y={C + 3.5} textAnchor="middle" className="st-ring-n">{label}</text>
    </svg>
  );
}

export function CoverageRow({ id, p, action }: { id: PipelineId; p: StatsPipeline; action?: ReactNode }) {
  const mode = pipelineMode(p);
  const name = t(`stats.cat.pipe.${id}`);
  const parts = segments(p);
  const cov = coverage(p);
  const sub = mode === "off" && id !== "metadata" ? t("stats.cat.pipe.offHint") : t(`stats.cat.pipe.${id}.sub`);
  const label = mode === "ready" ? t("stats.cat.pipe.aria", { name, done: nf(p.done), total: nf(p.total) }) : mode === "off" ? `${name}: ${t("stats.cat.off")}` : `${name}: ${DASH}`;
  const counts = parts.filter((x) => x.n > 0 && x.id !== "done");
  const whole = Math.max(p.total, 1);
  return (
    <li className="st-cat-pipe" data-fixed={`pipe-${id}`} data-mode={mode}>
      <CoverageRing done={p.done / whole} pending={p.pending / whole} unknown={mode !== "ready"} label={mode === "ready" && cov !== null ? pct0(cov) : mode === "off" ? DASH : DASH} />
      <div className="st-cat-pipe-name"><b>{name}</b><span>{sub}</span></div>
      <div className="st-cat-pipe-bar">
        <CoverageBar parts={parts} label={label} unknown={mode !== "ready"} />
        <div className="st-cat-pipe-counts">
          {mode === "off" ? t("stats.cat.off") : mode === "unknown" ? DASH : <>
            <span><i className="st-cs-done" aria-hidden="true" />{t("stats.cat.seg.count.done", { count: nf(p.done) })}</span>
            {counts.map((x) => <span key={x.id}><i className={`st-cs-${x.id}`} aria-hidden="true" />{t(`stats.cat.seg.count.${x.id}`, { count: nf(x.n) })}</span>)}
          </>}
        </div>
      </div>
      <div className="st-cat-pipe-act">{action}</div>
    </li>
  );
}
