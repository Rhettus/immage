// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Relative fine-drag scale shared by Shift-drag and right-click slow drag on sliders.
export const FINE_DRAG_SCALE = 0.1;

export type SliderBounds = { min: number; max: number; step: number };

// Relative slow-drag track position from a pointer delta in pixels along a
// track of `width` px, snapped to `step` and clamped to [min, max].
export function slowDragPosition(
  from: number,
  dx: number,
  width: number,
  { min, max, step }: SliderBounds,
  rtl = false,
  scale = FINE_DRAG_SCALE,
): number {
  const span = max - min;
  if (span <= 0 || width <= 0 || !Number.isFinite(dx)) return from;
  const delta = ((rtl ? -dx : dx) / width) * span * scale;
  const raw = from + delta;
  const snapped = step > 0 ? Math.round(raw / step) * step : raw;
  return Math.min(max, Math.max(min, snapped));
}
