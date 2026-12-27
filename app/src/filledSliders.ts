// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences' Filled sliders, off unless set. off: a slider's knob is a
// ring, and the Look pad's share is a second, orange knob beside it. on:
// every knob is filled, 0 is marked on the track, and a slider the pad
// changes has one knob at the value the photo gets (Controls.tsx)
import { useSyncExternalStore } from "react";
import { lookLayer } from "./lookPadModel";
import type { Control } from "./manifest";
import { settings } from "./settings";

const KEY = "immage.sliders.filled";
const listeners = new Set<() => void>();

export function loadFilledSliders(): boolean {
  try { return settings.get(KEY) === "1"; } catch { return false; }
}
// the knobs' fill is styles.css's, for the plain range inputs too
export function applyFilledSliders() {
  if (typeof document === "undefined") return;
  document.documentElement.toggleAttribute("data-filled-sliders", loadFilledSliders());
}
export function storeFilledSliders(on: boolean) {
  try { settings.set(KEY, on ? "1" : "0"); } catch { /* not kept */ }
  applyFilledSliders();
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useFilledSliders = () => useSyncExternalStore(subscribe, loadFilledSliders);

// the pad's share a control's shown value includes: none while the setting is off
export const shownLayer = (c: Control, v: Record<string, number | undefined>): number =>
  loadFilledSliders() ? lookLayer(c.id, v.look_x ?? 0, v.look_y ?? 0, c.step, v.look_strength ?? 100) : 0;

// a slider's own value from a shown one, without float noise
export const ownValue = (shown: number, layer: number) => layer ? Number((shown - layer).toFixed(6)) : shown;

// a shown value on the slider's nearest step, for the range input
export const onStep = (c: Control, shown: number) => Number((Math.round(shown / c.step) * c.step).toFixed(6));

// the ends of a slider's track. with the pad's share the track reaches as
// far as the slider's own range plus the share, in whole steps, so every
// value of the slider stays in reach and none is cut off at the end
export function shownRange(c: Control, layer: number): { lo: number; hi: number } {
  const s = c.slider;
  if (s) return { lo: s.min, hi: s.max };
  const reach = (n: number) => Number((n * c.step).toFixed(6));
  return { lo: c.min + Math.min(0, reach(Math.floor(layer / c.step))),
           hi: c.max + Math.max(0, reach(Math.ceil(layer / c.step))) };
}

// the control with its typed limits moved by the share, for a typed shown value
export const shownControl = (c: Control, layer: number): Control => !layer ? c : {
  ...c, min: c.min + layer, max: c.max + layer,
  typed: c.typed && { ...c.typed,
    ...(c.typed.min !== undefined && { min: c.typed.min + layer }),
    ...(c.typed.max !== undefined && { max: c.typed.max + layer }) },
};
