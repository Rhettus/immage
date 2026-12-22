// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Editing Presets by name, for the command line (main.ts) and the MCP server (mcp.ts)
import { ready } from "../settings";
import { BUILTIN_PRESETS, loadPresets, type Preset } from "../Presets";

export async function all(): Promise<Preset[]> {
  await ready;
  return [...BUILTIN_PRESETS, ...await loadPresets()];
}

// an id, a name, or Group/Name, any case; a name in two groups is an error
// naming their ids. built-ins have their English names in every language
export function findPreset(presets: Preset[], query: string): Preset {
  const byId = presets.find((p) => p.id === query);
  if (byId) return byId;
  const q = query.toLowerCase();
  const named = presets.filter((p) => p.name.toLowerCase() === q || `${p.group}/${p.name}`.toLowerCase() === q);
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw new Error(`more than one preset is called ${query}; give its id: ${named.map((p) => p.id).join(", ")}`);
  throw new Error(`no preset is called ${query}; immage presets list shows them`);
}
