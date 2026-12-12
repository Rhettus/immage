// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Adjust mode: a toggled keyboard mode in Simple editing where one letter
// picks a slider and the wheel or arrow keys move it. The pure parts live
// here (the key table, step math, typed values); App wires them to `change`.

import { NEG_ROUTED } from "./manifest";

// the letters, in the order the bar and the Shortcuts dialog list them; the
// ids are Simple controls (manifest.ts). `step` is one wheel notch or arrow
// press, in the slider's own units, or its track positions when it has a
// `slider` mapping (Temp: 10 of 1000, even in mireds). The sliders' own
// resolution (0.01 EV) is far too fine to reach a change by keyboard
export const ADJUST_KEYS = [
  { code: "KeyE", id: "exposure", step: 0.1 },
  { code: "KeyC", id: "contrast", step: 5 },
  { code: "KeyH", id: "highlights", step: 5 },
  { code: "KeyS", id: "shadows", step: 5 },
  { code: "KeyW", id: "whites", step: 5 },
  { code: "KeyB", id: "blacks", step: 5 },
  { code: "KeyT", id: "temp", step: 10 },
  { code: "KeyN", id: "tint", step: 5 },
  { code: "KeyV", id: "vibrance", step: 5 },
  { code: "KeyA", id: "saturation", step: 5 },
  { code: "KeyL", id: "clarity", step: 5 },
  { code: "KeyX", id: "texture", step: 5 },
  { code: "KeyD", id: "dehaze", step: 5 },
] as const;

// the letter shown for a code ("KeyE" -> "E")
export const adjustLetter = (code: string) => code.replace(/^Key/, "");

export const adjustIdForCode = (code: string): string | null =>
  ADJUST_KEYS.find((k) => k.code === code)?.id ?? null;

// Shift: a tenth of a step, never finer than the slider itself
export const FINE_FACTOR = 0.1;
export const COARSE_FACTOR = 10;

const decimals = (n: number) => {
  const s = String(n);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  return s.includes(".") ? s.length - s.indexOf(".") - 1 : 0;
};

export const clampTo = (c: { min: number; max: number }, v: number) => Math.min(c.max, Math.max(c.min, v));

type Stepped = {
  id: string; min: number; max: number; step: number;
  slider?: { min: number; max: number; step: number; toPos: (v: number) => number; fromPos: (p: number) => number };
};

// one step up or down from `value`, `mult` steps long, without float noise.
// A slider with a `slider` mapping steps along its track, so Temp moves as
// evenly as dragging it does
export function adjustStep(c: Stepped, value: number, dir: 1 | -1, mult = 1): number {
  const unit = c.slider?.step ?? c.step;
  // a converted negative's own control steps as the Basic one it stands in for
  const base = ADJUST_KEYS.find((k) => k.id === c.id || NEG_ROUTED[k.id] === c.id)?.step ?? unit;
  const step = Math.max(unit, base * mult);
  const places = Math.min(10, decimals(unit) + 1);
  if (c.slider) {
    const s = c.slider;
    const pos = Math.min(s.max, Math.max(s.min, s.toPos(value) + dir * step));
    return clampTo(c, Number(s.fromPos(Number(pos.toFixed(places))).toFixed(decimals(c.step))));
  }
  return clampTo(c, Number((value + dir * step).toFixed(places)));
}

// the keys that build a typed value
export const isTypedKey = (key: string) => /^[0-9.,-]$/.test(key);

// a typed value after a key: digits, one decimal separator and a leading minus
export function typedAfter(typed: string | null, key: string): string | null {
  const text = typed ?? "";
  if (key === "Backspace") return text.length > 1 ? text.slice(0, -1) : null;
  if (!isTypedKey(key)) return typed;
  if (key === "-") return text === "" ? "-" : typed;
  if (key === "." || key === ",") return /[.,]/.test(text) ? typed : text + key;
  return text + key;
}

// the number a typed value means, clamped; null while it is not one yet
export function parseTyped(c: { min: number; max: number }, typed: string): number | null {
  const v = Number(typed.replace(",", "."));
  return typed.trim() === "" || typed === "-" || !Number.isFinite(v) ? null : clampTo(c, v);
}

// where a value sits on the bar's track, 0 to 1
export const trackFraction = (c: { min: number; max: number }, v: number) =>
  c.max > c.min ? Math.min(1, Math.max(0, (v - c.min) / (c.max - c.min))) : 0;
