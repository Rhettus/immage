// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import type { Clip } from "./CopySettings";
import { settings } from "./settings";

// how AI Denoise and Generative remove work, for all photos: a DNG beside the
// raw, the default, or the edit in place. darktable has no such modules: it renders a
// photo without the edit and drops it from the sidecar it saves. so only the
// user turns it on, past a warning that says so (InPlaceDialog,
// AiDenoiseMode.tsx), and nothing else that would put the edit on a photo (a
// paste, a preset, the assistant) does so before that
export type DenoiseMode = "dng" | "inplace";
const MODE_KEY = "immage.aidenoiseMode";
const listeners = new Set<() => void>();
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const emit = () => listeners.forEach((l) => l());

export const loadDenoiseMode = (): DenoiseMode => (settings.get(MODE_KEY) === "inplace" ? "inplace" : "dng");
export const inPlaceAllowed = () => loadDenoiseMode() === "inplace";
// Generative remove follows the same choice on photos that support it (RAW and
// JPEG): other photos keep the preview and saved copy flow (HealPanel.tsx). A
// photo that already has removals in place gets the next ones there too,
// whatever the choice: a removal saved in a file below them would be covered by
// them
export const removesInPlace = (mode: DenoiseMode, supported: boolean, hasRemovals = false) =>
  supported && (mode === "inplace" || hasRemovals);

// the warning, while it is open. "paste" words it for settings that hold the
// edit: refusing them there leaves the edit out
export type InPlaceAsk = "switch" | "paste";
let asking: { what: InPlaceAsk; answer: (yes: boolean) => void } | null = null;
export const inPlaceAsked = (): InPlaceAsk | null => asking?.what ?? null;

export function answerInPlace(yes: boolean) {
  const asked = asking;
  asking = null;
  if (asked && yes) settings.set(MODE_KEY, "inplace");
  emit();
  asked?.answer(yes);
}

// whether the edit may be put on photos, asking first unless it was allowed
export function allowInPlace(what: InPlaceAsk): Promise<boolean> {
  if (inPlaceAllowed()) return Promise.resolve(true);
  asking?.answer(false);
  return new Promise((answer) => {
    asking = { what, answer };
    emit();
  });
}

// the choice in Preferences: going back to DNG files needs no question
export function chooseDenoiseMode(mode: DenoiseMode) {
  if (mode === "inplace") return void allowInPlace("switch");
  settings.set(MODE_KEY, "dng");
  emit();
}

// why the assistant or the command line may not (mcp/tools.ts, cli/main.ts)
export const IN_PLACE_REFUSED = "AI Denoise in place is off in Immage: darktable and other apps do not show it. "
  + "The user turns it on with In place, in Preferences > General > AI Denoise and Generative remove";

const OP = "aidenoise";
const isOp = (m: { op: string }) => m.op === OP;

// whether settings to paste, with a preset's module presets, turn the edit on
export const turnsOnInPlace = (clip: Clip, modules?: readonly { op: string }[]) =>
  clip.values.aidn_on === 1 || !!clip.advanced?.some(isOp) || !!modules?.some(isOp);

// the same settings without it: the photos keep what they have
export function withoutInPlace(clip: Clip): Clip {
  const { aidn_on: _on, aidn_amount: _amount, aidn_detail: _detail, ...values } = clip.values;
  return { ...clip, values, ...(clip.advanced ? { advanced: clip.advanced.filter((m) => !isOp(m)) } : {}) };
}
export const modulesWithoutInPlace = <M extends { op: string }>(modules: M[] | undefined) => modules?.filter((m) => !isOp(m));
