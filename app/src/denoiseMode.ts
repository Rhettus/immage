// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useSyncExternalStore } from "react";
import { settings } from "./settings";

// how AI Denoise works on raws, chosen the first time its section is used
// (AiDenoiseMode.tsx) and changed there or in Preferences: a denoised DNG
// beside the raw, the default, or the edit in place. null until chosen
export type DenoiseMode = "dng" | "inplace";
const MODE_KEY = "immage.aidenoiseMode";
const modeListeners = new Set<() => void>();

export function loadDenoiseMode(): DenoiseMode | null {
  const v = settings.get(MODE_KEY);
  return v === "dng" || v === "inplace" ? v : null;
}

export function storeDenoiseMode(mode: DenoiseMode) {
  settings.set(MODE_KEY, mode);
  modeListeners.forEach((l) => l());
}

export function useDenoiseMode(): DenoiseMode | null {
  return useSyncExternalStore((l) => { modeListeners.add(l); return () => { modeListeners.delete(l); }; },
                              loadDenoiseMode);
}

// the DNG just written in DNG mode, for the section's offer of the edit in
// place instead; not offered again once dismissed
const NUDGE_KEY = "immage.aidenoiseNudge";
let nudge: string | null = null;

export function noteDngWritten(name: string) {
  if (loadDenoiseMode() === "inplace" || settings.get(NUDGE_KEY) === "0") return;
  nudge = name;
  modeListeners.forEach((l) => l());
}

export function dismissDngNudge(forGood: boolean) {
  nudge = null;
  if (forGood) settings.set(NUDGE_KEY, "0");
  modeListeners.forEach((l) => l());
}

export function useDngNudge(): string | null {
  return useSyncExternalStore((l) => { modeListeners.add(l); return () => { modeListeners.delete(l); }; },
                              () => nudge);
}
