// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the geometry of the crop tool's guides, in the crop's own pixels: (0,0) is
// its top left corner, (w,h) its bottom right. pure, so it can be tested

export const CROP_GRIDS = ["thirds", "fine", "golden", "spiral", "diagonals", "triangles"] as const;
export type CropGrid = (typeof CROP_GRIDS)[number];
export const asCropGrid = (v: unknown): CropGrid => CROP_GRIDS.find((g) => g === v) ?? "thirds";
export const nextCropGrid = (g: CropGrid): CropGrid => CROP_GRIDS[(CROP_GRIDS.indexOf(g) + 1) % CROP_GRIDS.length];

// how many ways a guide can be laid; bit 0 of a flip mirrors it left to
// right, bit 1 top to bottom
export const guideTurns = (g: CropGrid) => (g === "spiral" ? 4 : g === "triangles" ? 2 : 1);

export type Segment = [number, number, number, number];
// a quarter ellipse, as SVG draws it
export type Arc = { x0: number; y0: number; x1: number; y1: number; rx: number; ry: number; sweep: 0 | 1 };

export const PHI = (1 + Math.sqrt(5)) / 2;

export function goldenLines(w: number, h: number): Segment[] {
  const at = [1 - 1 / PHI, 1 / PHI];
  return [...at.map((f): Segment => [w * f, 0, w * f, h]), ...at.map((f): Segment => [0, h * f, w, h * f])];
}

// the 45 degree line from each corner, to where it meets the far side
export function diagonalLines(w: number, h: number): Segment[] {
  const s = Math.min(w, h);
  return [[0, 0, s, s], [w, 0, w - s, s], [0, h, s, h - s], [w, h, w - s, h - s]];
}

// one diagonal, and the perpendiculars to it from the two other corners
export function triangleLines(w: number, h: number, flip = 0): Segment[] {
  const d2 = w * w + h * h;
  const a = (w * w) / d2, b = (h * h) / d2;  // where each foot is, along the diagonal
  const lines: Segment[] = [[0, 0, w, h], [w, 0, a * w, a * h], [0, h, b * w, b * h]];
  if (!(flip & 1)) return lines;
  return lines.map(([x0, y0, x1, y1]) => [w - x0, y0, w - x1, y1]);
}

// the golden spiral: quarter circles in the squares cut from a golden
// rectangle, stretched to the crop. it lies along the longer side
export function spiralArcs(w: number, h: number, flip = 0, turns = 9): Arc[] {
  const tall = h > w;
  let x0 = 0, y0 = 0, x1 = PHI, y1 = 1;
  const arcs: [number, number, number, number, number][] = [];  // from, to, radius
  for (let i = 0; i < turns; i++) {
    const side = i % 2 === 0 ? y1 - y0 : x1 - x0;
    switch (i % 4) {
      case 0: arcs.push([x0, y1, x0 + side, y0, side]); x0 += side; break;
      case 1: arcs.push([x0, y0, x1, y0 + side, side]); y0 += side; break;
      case 2: arcs.push([x1, y0, x1 - side, y1, side]); x1 -= side; break;
      default: arcs.push([x1, y1, x0, y1 - side, side]); y1 -= side; break;
    }
  }
  const sx = (tall ? h : w) / PHI, sy = tall ? w : h;
  return arcs.map(([ax, ay, bx, by, r]) => {
    const at = (x: number, y: number): [number, number] => {
      let px = x * sx, py = y * sy;
      if (tall) [px, py] = [py, px];
      return [flip & 1 ? w - px : px, flip & 2 ? h - py : py];
    };
    const [px0, py0] = at(ax, ay), [px1, py1] = at(bx, by);
    // each mirroring, the transpose included, turns the arc the other way
    const mirrors = (tall ? 1 : 0) + (flip & 1) + ((flip >> 1) & 1);
    return { x0: px0, y0: py0, x1: px1, y1: py1, rx: r * (tall ? sy : sx), ry: r * (tall ? sx : sy),
             sweep: mirrors % 2 ? 0 : 1 };
  });
}

// the SVG path of a guide drawn this way; "" for the two drawn in CSS
export function guidePath(grid: CropGrid, w: number, h: number, flip = 0): string {
  if (!(w > 0) || !(h > 0)) return "";
  const n = (v: number) => +v.toFixed(3);
  const lines = (l: Segment[]) => l.map(([x0, y0, x1, y1]) => `M${n(x0)} ${n(y0)}L${n(x1)} ${n(y1)}`).join("");
  if (grid === "golden") return lines(goldenLines(w, h));
  if (grid === "diagonals") return lines(diagonalLines(w, h));
  if (grid === "triangles") return lines(triangleLines(w, h, flip));
  if (grid !== "spiral") return "";
  return spiralArcs(w, h, flip)
    .map((a, i) => `${i ? "" : `M${n(a.x0)} ${n(a.y0)}`}A${n(a.rx)} ${n(a.ry)} 0 0 ${a.sweep} ${n(a.x1)} ${n(a.y1)}`)
    .join("");
}
