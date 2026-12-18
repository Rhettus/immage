// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Pure geometry and parameter-edit helpers for VignetteOverlay, matching
// darktable's src/iop/vignette.c process() coordinate system.

export interface VignetteParams {
  scale: number;
  falloff_scale: number;
  "center.x": number;
  "center.y": number;
  shape: number;
  autoratio: number;
  whratio: number;
}

export type VignetteDragKind = "mid" | "start" | "end" | "center" | "ratio_x" | "ratio_y";

const clamp200 = (v: number) => Math.round(Math.min(200, Math.max(0, v)) * 100) / 100;

export function vignetteAxes(
  W: number,
  H: number,
  autoratio: number,
  whratio: number,
): [number, number] {
  if (autoratio) return [0.5, 0.5];
  const M = Math.max(W, H);
  const wr = Math.max(0.001, Math.min(1.999, whratio));
  return wr <= 1
    ? [(wr * M) / (2 * W), M / (2 * H)]
    : [M / (2 * W), ((2 - wr) * M) / (2 * H)];
}

export function vignetteRadiusAt(
  u: number,
  v: number,
  cu: number,
  cv: number,
  su: number,
  sv: number,
  shape: number,
): number {
  const q = 2 / Math.max(shape, 0.001);
  const ax = Math.abs((u - cu) / su);
  const ay = Math.abs((v - cv) / sv);
  const m = Math.max(ax, ay);
  return m === 0 ? 0 : m * ((ax / m) ** q + (ay / m) ** q) ** (1 / q);
}

export function vignetteAdvancedDragEdit(
  kind: VignetteDragKind,
  u: number,
  v: number,
  W: number,
  H: number,
  p: VignetteParams,
): Partial<VignetteParams> {
  const cu = ((p["center.x"] ?? 0) + 1) / 2;
  const cv = ((p["center.y"] ?? 0) + 1) / 2;
  if (kind === "center") {
    const at = (f: number) => Math.round(Math.min(1, Math.max(-1, 2 * f - 1)) * 1000) / 1000;
    return { "center.x": at(u), "center.y": at(v) };
  }
  const mid = Math.max(0.01, (p.scale + p.falloff_scale / 2) / 100);
  const M = Math.max(W, H);
  if (kind === "ratio_x") {
    const dx = Math.max(0.005, Math.abs(u - cu));
    const ratio = (dx * W) / (mid * M * 0.5);
    return { whratio: Math.round(Math.min(1, Math.max(0.05, ratio)) * 1000) / 1000 };
  }
  if (kind === "ratio_y") {
    const dy = Math.max(0.005, Math.abs(v - cv));
    const ratio = (dy * H) / (mid * M * 0.5);
    return { whratio: Math.round(Math.min(1.95, Math.max(1, 2 - ratio)) * 1000) / 1000 };
  }
  const [su, sv] = vignetteAxes(W, H, p.autoratio, p.whratio);
  const r = vignetteRadiusAt(u, v, cu, cv, su, sv, p.shape);
  if (kind === "start") return { scale: clamp200(r * 100) };
  if (kind === "end") return { falloff_scale: clamp200(r * 100 - p.scale) };
  return { scale: clamp200(r * 100 - p.falloff_scale / 2) };
}
