// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Advanced mode's hidden and pinned modules, plus named layout presets
// (Preferences > Modules > Advanced modules): a module the user hides leaves
// Add module, the module search and the tone mapper switch. A photo that uses
// it still shows its card, so no edit is unreachable. Keys are `${group}:${op}`,
// one per row of the Preferences card, so a module in two groups (color balance
// rgb in Basic and Color Grading) hides or pins in each on its own. Kept as
// settings entries, read live by consumers with revision-based notifications.
import { settings } from "./settings";
import type { ModuleLayout } from "./advancedLayout";

const KEY = "immage.hiddenModules";
const PINNED_KEY = "immage.pinnedModules";
const PRESETS_KEY = "immage.advancedModulePresets";
const ACTIVE_PRESET_KEY = "immage.activeAdvancedPreset";

export const BUILTIN_PRESET_ALL = "all";
export const BUILTIN_PRESET_ESSENTIALS = "essentials";

export type AdvancedModulePreset = {
  id: string;
  name: string;
  hidden: string[];
  pinned: string[];
  builtin?: boolean;
};

export const hiddenKey = (group: string, op: string) => `${group}:${op}`;

type KeySetCache = { raw: string | undefined; set: ReadonlySet<string> };

const hiddenCache: KeySetCache = { raw: undefined, set: new Set() };
const pinnedCache: KeySetCache = { raw: undefined, set: new Set() };

const listeners = new Set<() => void>();
let revision = 0;

/** Current monotonic revision bumped on every module visibility or preset mutation. */
export function getModuleVisibilityRevision(): number {
  return revision;
}

/** Subscribe to module visibility and preset changes; returns an unsubscribe callback. */
export function subscribeModuleVisibility(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyVisibilityChange(): void {
  revision += 1;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch { /* keep notifying remaining listeners */ }
  }
}

function normalizeKeys(keys: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const k of keys) {
    if (typeof k === "string" && k.length > 0) out.add(k);
  }
  return [...out].sort();
}

function loadCachedKeySet(key: string, cache: KeySetCache): ReadonlySet<string> {
  let raw: string | undefined;
  try { raw = settings.get(key) ?? undefined; } catch { raw = undefined; }
  if (raw === cache.raw) return cache.set;
  let set = new Set<string>();
  try {
    const v = JSON.parse(raw ?? "[]");
    if (Array.isArray(v)) set = new Set(v.filter((k): k is string => typeof k === "string" && !!k));
  } catch { /* treat invalid JSON as empty */ }
  cache.raw = raw;
  cache.set = set;
  return set;
}

function writeKeySet(key: string, keys: readonly string[]): void {
  try { settings.set(key, JSON.stringify(keys)); } catch { /* not kept */ }
}

function storeExclusiveKeySet(
  primaryKey: string,
  secondaryKey: string,
  keys: Iterable<string>,
  loadSecondary: () => ReadonlySet<string>,
): void {
  const normalized = normalizeKeys(keys);
  const secondary = loadSecondary();
  // Keep hidden and pinned mutually exclusive so a module is never both.
  if (normalized.some((k) => secondary.has(k))) {
    const primarySet = new Set(normalized);
    writeKeySet(secondaryKey, [...secondary].filter((k) => !primarySet.has(k)).sort());
  }
  writeKeySet(primaryKey, normalized);
  notifyVisibilityChange();
}

// the hidden keys; the parse is kept until the stored text changes, as the
// panels read it on every render
export function loadHiddenModules(): ReadonlySet<string> {
  return loadCachedKeySet(KEY, hiddenCache);
}

export function storeHiddenModules(keys: Iterable<string>): void {
  storeExclusiveKeySet(KEY, PINNED_KEY, keys, loadPinnedModules);
}

export const isHidden = (hidden: ReadonlySet<string>, group: string, op: string) => hidden.has(hiddenKey(group, op));

// the layouts a search or Add module may offer
export const visibleLayouts = (layouts: ModuleLayout[], hidden: ReadonlySet<string>) =>
  layouts.filter((l) => !isHidden(hidden, l.group, l.op));

/** Load the set of pinned (`group:op`) modules, cached until the stored setting changes. */
export function loadPinnedModules(): ReadonlySet<string> {
  return loadCachedKeySet(PINNED_KEY, pinnedCache);
}

/** Persist pinned modules (`group:op`) and remove any overlapping keys from hidden modules. */
export function storePinnedModules(keys: Iterable<string>): void {
  storeExclusiveKeySet(PINNED_KEY, KEY, keys, loadHiddenModules);
}

/** Whether `group:op` is present in `pinned`. */
export const isPinned = (pinned: ReadonlySet<string>, group: string, op: string) => pinned.has(hiddenKey(group, op));

/** Toggle pinned state for `group:op`; pinning removes it from hidden modules. Returns new state. */
export function togglePinnedModule(group: string, op: string): boolean {
  const key = hiddenKey(group, op);
  const next = new Set(loadPinnedModules());
  const pinnedNow = !next.has(key);
  if (pinnedNow) next.add(key);
  else next.delete(key);
  storePinnedModules(next);
  return pinnedNow;
}

// Essentials only keeps these darktable modules (in every group that holds
// them) and hides the rest: each with a Simple equivalent. Crop is Simple's
// own tool and has no Advanced card. Edit this list to change the set
export const ESSENTIAL_OPS: readonly string[] = [
  "temperature", "channelmixerrgb", "exposure", "highlights",
  "agx", "sigmoid", "filmicrgb", "basecurve",
  "contrastntexture", "bilat", "hazeremoval", "diffuse",
  "colorbalancergb", "toneequal", "rgbcurve", "colorequal",
  "denoiseprofile", "lens", "ashift", "vignette", "grain",
  "colorin", "colorout",
];

// the keys Essentials only hides: every layout but the essential ones, and
// any with a Simple instance of its own
export const essentialsHidden = (layouts: ModuleLayout[]): string[] =>
  layouts.filter((l) => !l.instance && !ESSENTIAL_OPS.includes(l.op)).map((l) => hiddenKey(l.group, l.op));

function isBuiltinPresetId(id: string): boolean {
  return id === BUILTIN_PRESET_ALL || id === BUILTIN_PRESET_ESSENTIALS;
}

function normalizePresetSets(hidden: Iterable<string>, pinned: Iterable<string>): { hidden: string[]; pinned: string[] } {
  const nextPinned = normalizeKeys(pinned);
  const pinnedSet = new Set(nextPinned);
  const nextHidden = normalizeKeys(hidden).filter((k) => !pinnedSet.has(k));
  return { hidden: nextHidden, pinned: nextPinned };
}

/** Return the two built-in Advanced module visibility presets for `layouts`. */
export function builtinAdvancedPresets(layouts: ModuleLayout[]): AdvancedModulePreset[] {
  return [
    { id: BUILTIN_PRESET_ALL, name: "All modules", hidden: [], pinned: [], builtin: true },
    {
      id: BUILTIN_PRESET_ESSENTIALS,
      name: "Essentials",
      hidden: normalizeKeys(essentialsHidden(layouts)),
      pinned: [],
      builtin: true,
    },
  ];
}

/** Load and sanitize user-saved Advanced module presets from settings. */
export function loadUserAdvancedPresets(): AdvancedModulePreset[] {
  let raw: string | null = null;
  try { raw = settings.get(PRESETS_KEY); } catch { raw = null; }
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];

  const seenIds = new Set<string>();
  const presets: AdvancedModulePreset[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id.trim().length === 0) continue;
    if (isBuiltinPresetId(record.id) || seenIds.has(record.id)) continue;
    if (typeof record.name !== "string") continue;
    const name = record.name.trim();
    if (!name) continue;
    if (record.hidden !== undefined && !Array.isArray(record.hidden)) continue;
    if (record.pinned !== undefined && !Array.isArray(record.pinned)) continue;

    const { hidden, pinned } = normalizePresetSets(
      (record.hidden ?? []) as Iterable<string>,
      (record.pinned ?? []) as Iterable<string>,
    );
    seenIds.add(record.id);
    presets.push({ id: record.id, name, hidden, pinned });
  }
  return presets;
}

function writeUserPresets(presets: readonly AdvancedModulePreset[]): void {
  const serializable = presets.map(({ id, name, hidden, pinned }) => ({ id, name, hidden, pinned }));
  try { settings.set(PRESETS_KEY, JSON.stringify(serializable)); } catch { /* not kept */ }
}

function writeActivePresetId(id: string | null): void {
  try {
    if (id) settings.set(ACTIVE_PRESET_KEY, id);
    else settings.remove(ACTIVE_PRESET_KEY);
  } catch { /* not kept */ }
}

/** Return built-in presets followed by user-saved Advanced module presets. */
export function loadAdvancedPresets(layouts: ModuleLayout[]): AdvancedModulePreset[] {
  return [...builtinAdvancedPresets(layouts), ...loadUserAdvancedPresets()];
}

/** Return the active Advanced module preset id, or `null` if none/empty. */
export function loadActiveAdvancedPresetId(): string | null {
  try {
    const raw = settings.get(ACTIVE_PRESET_KEY);
    if (!raw || !raw.trim()) return null;
    return raw;
  } catch {
    return null;
  }
}

/** Apply preset `id` (built-in or user), updating hidden, pinned, and active preset settings. */
export function applyAdvancedPreset(id: string, layouts: ModuleLayout[]): boolean {
  const preset = loadAdvancedPresets(layouts).find((p) => p.id === id);
  if (!preset) return false;
  const { hidden, pinned } = normalizePresetSets(preset.hidden, preset.pinned);
  writeKeySet(KEY, hidden);
  writeKeySet(PINNED_KEY, pinned);
  writeActivePresetId(preset.id);
  notifyVisibilityChange();
  return true;
}

function createUserPresetId(existingIds: ReadonlySet<string>): string {
  let candidate = `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  while (existingIds.has(candidate)) {
    candidate = `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  }
  return candidate;
}

/** Save a new user preset from `hidden`/`pinned` (defaults to current settings) and activate it. */
export function saveAdvancedPreset(
  name: string,
  hidden?: Iterable<string>,
  pinned?: Iterable<string>,
): AdvancedModulePreset {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Preset name required");
  const existing = loadUserAdvancedPresets();
  const id = createUserPresetId(new Set(existing.map((p) => p.id)));
  const normalized = normalizePresetSets(
    hidden ?? loadHiddenModules(),
    pinned ?? loadPinnedModules(),
  );
  const preset: AdvancedModulePreset = {
    id,
    name: trimmed,
    hidden: normalized.hidden,
    pinned: normalized.pinned,
  };
  writeUserPresets([...existing, preset]);
  writeActivePresetId(id);
  notifyVisibilityChange();
  return preset;
}

/** Update an existing user preset's hidden and pinned sets; returns `null` for built-in or missing id. */
export function updateAdvancedPreset(
  id: string,
  hidden?: Iterable<string>,
  pinned?: Iterable<string>,
): AdvancedModulePreset | null {
  if (isBuiltinPresetId(id)) return null;
  const presets = loadUserAdvancedPresets();
  const idx = presets.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const normalized = normalizePresetSets(
    hidden ?? loadHiddenModules(),
    pinned ?? loadPinnedModules(),
  );
  const updated: AdvancedModulePreset = {
    ...presets[idx],
    hidden: normalized.hidden,
    pinned: normalized.pinned,
  };
  presets[idx] = updated;
  writeUserPresets(presets);
  writeActivePresetId(id);
  notifyVisibilityChange();
  return updated;
}

/** Rename an existing user preset; returns `null` if name is empty, built-in, or id is not found. */
export function renameAdvancedPreset(id: string, name: string): AdvancedModulePreset | null {
  if (isBuiltinPresetId(id)) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  const presets = loadUserAdvancedPresets();
  const idx = presets.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const updated: AdvancedModulePreset = { ...presets[idx], name: trimmed };
  presets[idx] = updated;
  writeUserPresets(presets);
  notifyVisibilityChange();
  return updated;
}

/** Delete a user preset; clears active preset if it was active. Returns `false` for built-in or missing. */
export function deleteAdvancedPreset(id: string): boolean {
  if (isBuiltinPresetId(id)) return false;
  const presets = loadUserAdvancedPresets();
  const next = presets.filter((p) => p.id !== id);
  if (next.length === presets.length) return false;
  writeUserPresets(next);
  if (loadActiveAdvancedPresetId() === id) writeActivePresetId(null);
  notifyVisibilityChange();
  return true;
}

function setsEqual(list: readonly string[], set: ReadonlySet<string>): boolean {
  const listSet = new Set(list);
  if (listSet.size !== set.size) return false;
  for (const k of listSet) {
    if (!set.has(k)) return false;
  }
  return true;
}

/** Return `true` if `hidden` or `pinned` differs from `preset`. */
export function isPresetModified(
  preset: AdvancedModulePreset,
  hidden: ReadonlySet<string>,
  pinned: ReadonlySet<string>,
): boolean {
  return !setsEqual(preset.hidden, hidden) || !setsEqual(preset.pinned, pinned);
}
