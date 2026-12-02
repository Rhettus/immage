// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Adjust mode: a toggled keyboard mode in Simple editing where one letter
// picks a slider and the wheel or arrow keys move it. The pure parts live
// here (the key table, step math, typed values); App wires them to `change`.

// the letters, in the order the bar and the Shortcuts dialog list them; the
// ids are Simple controls (manifest.ts)
export const ADJUST_KEYS = [
  { code: "KeyE", id: "exposure" },
  { code: "KeyC", id: "contrast" },
  { code: "KeyH", id: "highlights" },
  { code: "KeyS", id: "shadows" },
  { code: "KeyW", id: "whites" },
  { code: "KeyB", id: "blacks" },
  { code: "KeyT", id: "temp" },
  { code: "KeyN", id: "tint" },
  { code: "KeyV", id: "vibrance" },
  { code: "KeyA", id: "saturation" },
  { code: "KeyL", id: "clarity" },
  { code: "KeyX", id: "texture" },
  { code: "KeyD", id: "dehaze" },
] as const;

// the letter shown for a code ("KeyE" -> "E")
export const adjustLetter = (code: string) => code.replace(/^Key/, "");

export const adjustIdForCode = (code: string): string | null =>
  ADJUST_KEYS.find((k) => k.code === code)?.id ?? null;

// the same factor Shift-drag uses on a slider (Controls.tsx startFine)
export const FINE_FACTOR = 0.1;
export const COARSE_FACTOR = 10;

const decimals = (n: number) => {
  const s = String(n);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  return s.includes(".") ? s.length - s.indexOf(".") - 1 : 0;
};

export const clampTo = (c: { min: number; max: number }, v: number) => Math.min(c.max, Math.max(c.min, v));

// one step up or down from `value`, `mult` steps long, without float noise
export function adjustStep(c: { min: number; max: number; step: number }, value: number, dir: 1 | -1, mult = 1): number {
  const step = c.step * mult;
  const next = value + dir * step;
  return clampTo(c, Number(next.toFixed(Math.min(10, decimals(c.step) + (mult < 1 ? 1 : 0) + 1))));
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
