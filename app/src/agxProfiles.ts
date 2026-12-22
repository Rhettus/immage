// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { commands, type FoundPreset } from "./commands";
import { useSyncExternalStore } from "react";
import { loadNewPhotosProfile, storeNewPhotosProfile } from "./profileDefault";
import { AGX_FIELDS, AGX_PROFILE_DEFAULT, AGX_USER_FIRST, PROFILE_OPTIONS, setUserProfiles, type UserProfile } from "./manifest";

// the Profile menu's My Presets group (manifest.ts, setUserProfiles), kept in
// agx-profiles.json: AgX presets loaded from darktable or a file, and those
// saved in Advanced mode's AgX card, which follow Immage's own presets
// (`preset`, syncOwnAgxPresets). an entry's value is its profile id, never
// reused, as the new-photos default keeps it; a removed one stays, marked
// deleted, so photos using its settings still name it

export const LOAD_AGX_PRESET_EVENT = "immage:load-agx-preset";
export const DELETE_AGX_PRESET_EVENT = "immage:delete-agx-preset";

let profiles: UserProfile[] = [];
let revision = 0;
let loadError: unknown;
const listeners = new Set<() => void>();

const publish = () => {
  setUserProfiles(profiles);
  revision++;
  listeners.forEach((l) => l());
};

// re-renders a component when the list changes
export const useAgxProfiles = () =>
  useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => revision);

export const userProfiles = () => profiles.filter((p) => !p.deleted);
// the ones the Delete AgX Preset dialog removes: those saved in Advanced mode
// are deleted from the AgX card's preset menu instead
export const importedProfiles = () => userProfiles().filter((p) => p.preset === undefined);

// one change to the list at a time: each reads the list the one before left
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(run: () => Promise<T>): Promise<T> => {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
};

// a document is only used if every field is a number
const complete = (p: unknown): p is UserProfile => {
  const q = p as UserProfile;
  return !!q && Number.isInteger(q.value) && q.value >= AGX_USER_FIRST && q.value <= 99999 && typeof q.label === "string" && !!q.params
    && (q.deleted === undefined || typeof q.deleted === "boolean")
    && (q.preset === undefined || typeof q.preset === "string")
    && AGX_FIELDS.every((f) => Number.isFinite(q.params[f]));
};

export async function loadAgxProfiles(): Promise<void> {
  try {
    const saved: unknown[] = await commands.agxProfilesLoad();
    if (!Array.isArray(saved) || !saved.every(complete) || new Set(saved.map((p) => p.value)).size !== saved.length)
      throw new Error("Invalid saved AgX presets");
    profiles = saved;
    loadError = undefined;
  } catch (e) { loadError = e; console.error("AgX presets:", e); profiles = []; }
  publish();
}

const store = (next: UserProfile[]) => {
  if (loadError) throw new Error(`Cannot save AgX presets: ${loadError}`);
  return commands.agxProfilesSave(next);
};

export type { FoundPreset } from "./commands";

// the AgX presets in a darktable preset or style file the user picks (the
// dialog opens in Rust), or with `pick` false in the user's darktable
// data.db; the engine converts them to this version and needs a photo open.
// null when the dialog is cancelled
export async function findAgxPresets(pick = false): Promise<FoundPreset[] | null> {
  const r = await (pick ? commands.agxPresetsPick(AGX_FIELDS) : commands.agxPresets(AGX_FIELDS));
  if (!r) return null;
  return r.presets.filter((p) => AGX_FIELDS.every((f) => Number.isFinite(p.params?.[f])));
}

// a preset's name as darktable shows it: the last segment of "group|name"
const shown = (name: string) => name.replace(/^_builtin_/, "").split("|").pop()!.trim() || name;

const usable = (p: FoundPreset) => AGX_FIELDS.every((f) => Number.isFinite(p.params?.[f]));
const nextValue = (list: UserProfile[]) => Math.max(AGX_USER_FIRST - 1, ...list.map((p) => p.value)) + 1;
// a label no active entry has, numbered after the first
const freeLabel = (name: string, list: UserProfile[]) => {
  const taken = new Set(list.filter((p) => !p.deleted).map((p) => p.label));
  let label = shown(name), n = 2;
  while (taken.has(label)) label = `${shown(name)} (${n++})`;
  return label;
};

// brings the entries that follow Immage's own AgX presets in step with them:
// a new preset gets the next id, a changed one its new settings under the
// same id, and a removed one is marked deleted (one saved again under its
// name comes back with its id). needs a photo open. returns the labels of
// removed presets that were the profile for new raw photos, which then goes
// back to AgX Default
export function syncOwnAgxPresets(): Promise<string[]> {
  return serial(async () => {
    if (loadError) return [];
    const { presets } = await commands.agxOwnPresets(AGX_FIELDS);
    // the engine lists a name's newest version first
    const names = new Set<string>();
    const found: FoundPreset[] = [];
    for (const p of presets) if (!names.has(p.name)) { names.add(p.name); found.push(p); }
    const next = [...profiles];
    let changed = false;
    for (const f of found) {
      if (!usable(f)) continue;
      const i = next.findIndex((p) => p.preset === f.name);
      if (i >= 0) {
        const p = next[i];
        if (!p.deleted && AGX_FIELDS.every((k) => p.params[k] === f.params[k])) continue;
        const { deleted: _, ...kept } = p;
        next[i] = { ...kept, label: p.deleted ? freeLabel(f.name, next) : p.label, params: f.params };
      } else {
        const value = nextValue(next);
        if (value > 99999) continue;
        next.push({ value, label: freeLabel(f.name, next), params: f.params, preset: f.name });
      }
      changed = true;
    }
    const removed = next.filter((p) => p.preset !== undefined && !p.deleted && !names.has(p.preset));
    for (const p of removed) next[next.indexOf(p)] = { ...p, deleted: true };
    if (!changed && !removed.length) return [];
    const previousDefault = loadNewPhotosProfile();
    await store(next);
    profiles = next;
    publish();
    const lost = removed.filter((p) => p.value === previousDefault);
    if (lost.length) storeNewPhotosProfile(AGX_PROFILE_DEFAULT);
    return lost.map((p) => p.label);
  });
}

export function addAgxProfiles(found: FoundPreset[]): Promise<number[]> {
  return serial(async () => {
    const added: UserProfile[] = [];
    let next = nextValue(profiles);
    for (const f of found) {
      const label = freeLabel(f.name, [...profiles, ...added]);
      if (next > 99999 || !usable(f)) throw new Error("Cannot add this AgX preset");
      added.push({ value: next++, label, params: f.params });
    }
    const nextProfiles = [...profiles, ...added];
    await store(nextProfiles);
    profiles = nextProfiles;
    publish();
    return added.map((p) => p.value);
  });
}

// Keep the parameter bases for photos already using a removed profile, and never
// reuse its ID. Only active imported entries may be deleted, never built-ins
// or those that follow Immage's own presets.
export function deleteAgxProfiles(values: number[], replacement?: number): Promise<void> {
  return serial(async () => {
    const selected = new Set(values);
    if ([...selected].some((value) => !importedProfiles().some((p) => p.value === value)))
      throw new Error("Only user-loaded AgX presets can be deleted");
    if (!selected.size) return;
    const next = profiles.map((p) => selected.has(p.value) ? { ...p, deleted: true } : p);
    const previousDefault = loadNewPhotosProfile();
    const replacingDefault = selected.has(previousDefault);
    if (replacingDefault) {
      if (replacement === undefined || selected.has(replacement) || !PROFILE_OPTIONS.some(([, v]) => v === replacement))
        throw new Error("Choose another default profile before deleting this preset");
      // Store the explicit replacement first. Restore it if saving deletion fails.
      storeNewPhotosProfile(replacement);
    }
    try { await store(next); }
    catch (error) {
      if (replacingDefault) storeNewPhotosProfile(previousDefault);
      throw error;
    }
    profiles = next;
    publish();
  });
}
