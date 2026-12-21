// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useRef, useState, type KeyboardEvent } from "react";

export interface HeatCell {
  /** photos in the square; null draws nothing (a week still to come) */
  n: number | null;
  on: boolean;
  label: string;
  tip: { title: string; sub: string };
}

/** How strong a square's color is, 0..100: empty, or from faint to full at the largest count. */
export const heat = (n: number, max: number, curve: number) => n > 0 && max > 0 ? Math.round(9 + 91 * (n / max) ** curve) : 0;

/**
 * Rows of squares, the stronger the more photos. Every square is a button of a fixed size, so a picked one gets an
 * outline and nothing moves. It is one tab stop: the arrow keys move within it, by square and by row.
 */
export function HeatGrid({ rows, cols, label, desc, curve = 0.75, square, loading, onPick }: {
  rows: { label: string; cells: HeatCell[] }[];
  /** the label under a column, or "" */
  cols: string[];
  label: string; desc: string;
  /** below 1 lifts the small counts beside a very large one */
  curve?: number;
  /** squares as high as they are wide, for many columns; else a fixed height */
  square?: boolean;
  loading?: boolean;
  onPick(row: number, col: number): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<[number, number]>([0, 0]);
  const max = Math.max(0, ...rows.flatMap((r) => r.cells.map((c) => c.n ?? 0)));
  const any = rows.some((r) => r.cells.some((c) => c.on));
  const here: [number, number] = [Math.min(at[0], Math.max(0, rows.length - 1)), at[1]];
  const key = (e: KeyboardEvent) => {
    let [r, c] = ((e.target as HTMLElement).dataset.at ?? "0-0").split("-").map(Number);
    if (e.key === "ArrowLeft") c--; else if (e.key === "ArrowRight") c++; else if (e.key === "ArrowUp") r--; else if (e.key === "ArrowDown") r++;
    else if (e.key === "Home") c = 0; else if (e.key === "End") c = cols.length - 1; else return;
    e.preventDefault();
    const next = box.current?.querySelector<HTMLElement>(`[data-at="${r}-${c}"]`);
    if (next) next.focus();
  };
  return (
    <div className={`st-heat${square ? " square" : ""}${loading ? " is-loading" : ""}`} ref={box} role="group" aria-label={label} aria-description={desc}
         style={{ gridTemplateColumns: `34px repeat(${cols.length}, minmax(0, 1fr))` }} onKeyDown={key}>
      {rows.map((row, r) => [
        <span key={`l${r}`} className="st-heat-row" aria-hidden="true">{row.label}</span>,
        ...row.cells.map((c, i) => c.n === null ? <span key={`${r}-${i}`} /> : (
          <button key={`${r}-${i}`} type="button" className={`st-heat-cell${any && !c.on ? " dim" : ""}`} data-at={`${r}-${i}`} tabIndex={r === here[0] && i === here[1] ? 0 : -1}
                  aria-pressed={c.on} aria-disabled={c.n === 0 && !c.on} aria-label={c.label} data-tip={c.tip.title} data-tip-sub={c.tip.sub}
                  style={{ background: `color-mix(in srgb, var(--stat-cyan) ${heat(c.n, max, curve)}%, var(--inset))` }}
                  onFocus={() => setAt([r, i])} onClick={() => { if (c.n || c.on) onPick(r, i); }} />
        )),
      ])}
      <span />
      {cols.map((c, i) => <span key={i} className="st-heat-col" aria-hidden="true">{c}</span>)}
    </div>
  );
}

/** What the colors mean, and how the photos were counted. */
export function HeatNote({ max, children }: { max: string; children: string }) {
  return <p className="st-heat-note"><span className="st-heat-scale" aria-hidden="true">0 <i /> {max}</span><span>{children}</span></p>;
}
