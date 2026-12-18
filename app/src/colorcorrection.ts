// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Color correction (colorcorrection.c) shadow/highlight Lab a/b grid math,
// pure TypeScript with no DOM dependencies.
import { labToSrgb } from "./colorchecker";

export const CC_MAX = 40;
export const CC_GRID = 8;
export const CC_STEP = 0.5;
export const CC_HIT_RADIUS = 5;
export const CC_SAT_MIN = -3;
export const CC_SAT_MAX = 3;

export type ColorCorrectionValues = {
  loa: number;
  lob: number;
  hia: number;
  hib: number;
  saturation: number;
};

export type ColorCorrectionHandle = 0 | 1 | 2;

export const clampCC = (v: number) => Math.min(CC_MAX, Math.max(-CC_MAX, v));
export const clampSaturation = (v: number) => Math.min(CC_SAT_MAX, Math.max(CC_SAT_MIN, v));

// colorcorrection.c dt_iop_colorcorrection_draw: 8x8 Lab a/b cells at L = 53.390011,
// ordered top-to-bottom (row 0 = top, high b; row 7 = bottom, low b) for SVG.
export function ccCells(saturation: number): string[] {
  const L = 53.390011;
  const cells: string[] = [];
  for (let row = 0; row < CC_GRID; row++) {
    const j = CC_GRID - 1 - row;
    for (let i = 0; i < CC_GRID; i++) {
      const a = saturation * L * 0.05 * CC_MAX * (i / (CC_GRID - 1) - 0.5);
      const b = saturation * L * 0.05 * CC_MAX * (j / (CC_GRID - 1) - 0.5);
      const rgb = labToSrgb(L, a, b).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
      cells.push(`rgb(${rgb.join(",")})`);
    }
  }
  return cells;
}

// colorcorrection.c dt_iop_colorcorrection_motion_notify
export function nearestCCHandle(
  ma: number,
  mb: number,
  values: Pick<ColorCorrectionValues, "loa" | "lob" | "hia" | "hib">,
  threshold = CC_HIT_RADIUS,
): ColorCorrectionHandle {
  const distLo = (values.loa - ma) ** 2 + (values.lob - mb) ** 2;
  const distHi = (values.hia - ma) ** 2 + (values.hib - mb) ** 2;
  const thrSq = threshold * threshold;
  if (distLo < thrSq && distLo < distHi) return 1;
  if (distHi < thrSq && distHi <= distLo) return 2;
  return 0;
}

export function ccToSvg(a: number, b: number, size: number, inset: number): [number, number] {
  const inner = size - 2 * inset;
  return [
    inset + 0.5 * (inner + inner * (a / CC_MAX)),
    inset + 0.5 * (inner - inner * (b / CC_MAX)),
  ];
}

export function svgToCC(px: number, py: number, size: number, inset: number): [number, number] {
  const inner = size - 2 * inset;
  const mx = Math.min(inner, Math.max(0, px - inset));
  const my = Math.min(inner, Math.max(0, inner - (py - inset)));
  return [
    clampCC(((2 * mx - inner) * CC_MAX) / inner),
    clampCC(((2 * my - inner) * CC_MAX) / inner),
  ];
}
