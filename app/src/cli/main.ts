// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The command line's script: the page's own preset and new-photo code, run by
// cli_js.rs in QuickJS against `immage process`'s engine. It gives the host
// `immageCli`, whose functions take and return JSON text, or reject with a message.
import "./prelude";
import { missing, opened } from "./host";
import { ready } from "../settings";
import { BUILTIN_PRESETS, loadNewPhotosPreset, loadPresets, presetHasHsl, presetValues, type Preset } from "../Presets";
import { runPaste } from "../batchPaste";
import { newPhotoDefaults, preparePastePhoto } from "../pasteDefaults";

async function all(): Promise<Preset[]> {
  await ready;
  return [...BUILTIN_PRESETS, ...await loadPresets()];
}

// an id, a name, or Group/Name, any case; a name in two groups is an error
// naming their ids. built-ins have their English names in every language
function findPreset(presets: Preset[], query: string): Preset {
  const byId = presets.find((p) => p.id === query);
  if (byId) return byId;
  const q = query.toLowerCase();
  const named = presets.filter((p) => p.name.toLowerCase() === q || `${p.group}/${p.name}`.toLowerCase() === q);
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw new Error(`more than one preset is called ${query}; give its id: ${named.map((p) => p.id).join(", ")}`);
  throw new Error(`no preset is called ${query}; immage presets list shows them`);
}

// the preset a name or id stands for, checked before any photo
async function find(query: string): Promise<string> {
  const { id, name, group } = findPreset(await all(), JSON.parse(query) as string);
  return JSON.stringify({ id, name, group });
}

async function presets(): Promise<string> {
  return JSON.stringify((await all()).map(({ id, name, group, builtin }) => ({ id, name, group, builtin: !!builtin })));
}

// as Editing Presets applies a preset to photos in the grid (App.tsx,
// applyEditingPreset), without its lens or metadata, which the dialog leaves
// off unless asked; the new-photo defaults first, on a photo never edited
async function edit(request: string): Promise<string> {
  const { path, imgid, preset: query, defaults } =
    JSON.parse(request) as { path: string; imgid: number; preset: string | null; defaults: boolean };
  const list = await all();
  const preset = query ? findPreset(list, query) : undefined;
  const start = defaults ? newPhotoDefaults(list.find((p) => p.id === loadNewPhotosPreset())) : null;
  const clip = preset
    ? { values: presetValues(preset), ...(presetHasHsl(preset) ? { customHsl: preset.customHsl ?? [] } : {}) }
    : { values: {} };
  missing.length = 0;
  opened.raw = true;
  let failure: string | null = null, edited = false;
  await runPaste([{ imgid, path }], clip, () => {}, (u) => { failure ??= u.error ?? null; edited = !!u.edited; },
    start ? (s) => preparePastePhoto(s, start) : undefined,
    preset ? { modules: preset.modulePresets, rawOnly: preset.rawOnly } : {});
  if (missing.length) throw new Error(`the command line cannot run ${missing.join(", ")}`);
  if (failure) throw new Error(failure);
  // runPaste leaves a RAW-only preset off other photos without a word, as the grid does
  return JSON.stringify({ edited, skipped: preset?.rawOnly && !opened.raw ? "raw-only" : null });
}

(globalThis as { immageCli?: unknown }).immageCli = { find, presets, edit };
