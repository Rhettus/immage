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
import { BUILTINS as EXPORT_BUILTINS, DEFAULTS as EXPORT_DEFAULTS, frameFor, loadPresets as loadExportPresets,
  type ExportPreset, type Settings as ExportSettings } from "../exportSettings";
import { expand } from "../exportTokens";
import type { ImageEntry } from "../library";
import { commands } from "../commands";
// gives the host `immageMcp` too, for `immage mcp` (mcp.rs)
import "./mcp";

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

// ------------------------------------------------------------ export presets
async function allExport(): Promise<ExportPreset[]> {
  await ready;
  return [...EXPORT_BUILTINS, ...await loadExportPresets()];
}

function findExport(list: ExportPreset[], query: string): ExportPreset {
  const byId = list.find((p) => p.id === query);
  if (byId) return byId;
  const named = list.filter((p) => p.name.toLowerCase() === query.toLowerCase());
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw new Error(`more than one export preset is called ${query}; give its id: ${named.map((p) => p.id).join(", ")}`);
  throw new Error(`no export preset is called ${query}; immage presets list --export shows them`);
}

// a preset is read over the dialog's defaults, as the dialog applies one
const settingsOf = (p: ExportPreset): ExportSettings => ({ ...EXPORT_DEFAULTS, ...p.settings });

async function exportPresets(): Promise<string> {
  return JSON.stringify((await allExport()).map(({ id, name, builtin }) => ({ id, name, builtin: !!builtin })));
}

// the preset's settings the host applies under the options typed on the
// command line (cli_process.rs); the dialog's long edge: a canvas is fitted
// by its longer side (ExportDialog.tsx)
async function exportFind(query: string): Promise<string> {
  const p = findExport(await allExport(), JSON.parse(query) as string), s = settingsOf(p);
  return JSON.stringify({
    id: p.id, name: p.name, format: s.format, quality: s.quality, bpp: s.bpp, colorSpace: s.colorSpace, pqPeak: s.pqPeak,
    longEdge: s.canvas ? Math.max(s.canvasW, s.canvasH) : s.resize ? s.longEdge : null,
    conflict: s.conflict === "ask" ? null : s.conflict, upscale: s.upscale,
    keywordsOnOriginal: s.keywordsOnOriginal && s.keywords.length > 0,
    location: !s.removeLocation, camera: s.includeCamera, serials: s.includeSerials,
    description: s.includeDescription, tags: s.includeKeywords, history: s.includeHistory, keywords: s.keywords,
  });
}

// one photo's frame and file name, as the dialog makes them (ExportDialog.tsx, stemFor)
async function exportPlan(request: string): Promise<string> {
  const { preset, imgid, seq, total } = JSON.parse(request) as { preset: string; imgid: number; seq: number; total: number };
  const s = settingsOf(findExport(await allExport(), preset));
  const image = (await commands.meta(imgid)).image as unknown as ImageEntry;
  const m = image.metadata ?? {};
  const meta = { title: m.title ?? "", description: m.description ?? "", creator: m.creator ?? "", rights: m.rights ?? "" };
  const stem = s.naming === "original" ? null
    : s.naming === "custom" ? `${s.customName.trim()}-${String(seq).padStart(3, "0")}`
    : expand(s.template, image, meta, seq, total, s.dateFormat);
  return JSON.stringify({ frame: frameFor(s, image, meta), stem });
}

(globalThis as { immageCli?: unknown }).immageCli = { find, presets, edit, exportPresets, exportFind, exportPlan };
