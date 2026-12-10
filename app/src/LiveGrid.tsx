// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// LiveGrid.tsx: a composition grid over the tethering live view.
import type { ReactElement } from "react";
import settingsStore from "./settings";

export const GRID_KINDS = ["thirds", "golden", "quarters", "diagonals", "center"] as const;
export type GridKind = typeof GRID_KINDS[number];
export type GridSettings = { on: boolean; kind: GridKind };

const KEY = "immage.liveGrid";

export function loadGrid(): GridSettings {
  try {
    const raw = JSON.parse(settingsStore.get(KEY) ?? "null");
    return { on: raw?.on === true, kind: GRID_KINDS.includes(raw?.kind) ? raw.kind : "thirds" };
  } catch { return { on: false, kind: "thirds" }; }
}

export function saveGrid(settings: GridSettings) { settingsStore.set(KEY, JSON.stringify(settings)); }

// the grid's lines as fractions of the picture: vertical, horizontal, and whether both diagonals are drawn
export function gridLines(kind: GridKind): { vertical: number[]; horizontal: number[]; diagonals: boolean } {
  switch (kind) {
    case "golden": return { vertical: [0.382, 0.618], horizontal: [0.382, 0.618], diagonals: false };
    case "quarters": return { vertical: [0.25, 0.5, 0.75], horizontal: [0.25, 0.5, 0.75], diagonals: false };
    case "diagonals": return { vertical: [1 / 3, 2 / 3], horizontal: [1 / 3, 2 / 3], diagonals: true };
    case "center": return { vertical: [0.5], horizontal: [0.5], diagonals: false };
    default: return { vertical: [1 / 3, 2 / 3], horizontal: [1 / 3, 2 / 3], diagonals: false };
  }
}

const TICKS = 20;

export function LiveGrid({ kind, box }: {
  kind: GridKind; box: { left: number; top: number; width: number; height: number };
}) {
  const { width: w, height: h } = box;
  const { vertical, horizontal, diagonals } = gridLines(kind);
  const line = (key: string, x1: number, y1: number, x2: number, y2: number) =>
    <line key={key} x1={x1} y1={y1} x2={x2} y2={y2} />;
  const marks: ReactElement[] = [];
  for (let i = 1; i < TICKS; i++) {
    const long = i % 5 === 0;
    const len = long ? 9 : 5;
    const x = w * i / TICKS, y = h * i / TICKS;
    marks.push(line(`tt${i}`, x, 0, x, len), line(`tb${i}`, x, h, x, h - len),
      line(`tl${i}`, 0, y, len, y), line(`tr${i}`, w, y, w - len, y));
  }
  const s = 5;
  const tri: ReactElement[] = [];
  vertical.forEach((f, i) => {
    const x = w * f;
    tri.push(<polygon key={`vt${i}`} points={`${x - s},0 ${x + s},0 ${x},${s * 1.4}`} />,
      <polygon key={`vb${i}`} points={`${x - s},${h} ${x + s},${h} ${x},${h - s * 1.4}`} />);
  });
  horizontal.forEach((f, i) => {
    const y = h * f;
    tri.push(<polygon key={`hl${i}`} points={`0,${y - s} 0,${y + s} ${s * 1.4},${y}`} />,
      <polygon key={`hr${i}`} points={`${w},${y - s} ${w},${y + s} ${w - s * 1.4},${y}`} />);
  });
  return <svg className="om-live-grid" aria-hidden="true" width={w} height={h} viewBox={`0 0 ${w} ${h}`}
    style={{ left: box.left, top: box.top }}>
    <g className="om-live-grid-lines">
      {vertical.map(f => line(`v${f}`, w * f, 0, w * f, h))}
      {horizontal.map(f => line(`h${f}`, 0, h * f, w, h * f))}
      {diagonals && <>{line("d1", 0, 0, w, h)}{line("d2", w, 0, 0, h)}</>}
    </g>
    <g className="om-live-grid-marks">{marks}</g>
    <g className="om-live-grid-tri">{tri}</g>
  </svg>;
}
