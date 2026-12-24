// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP server's page code (mcp.rs), in the command line's bundle. It gives
// the host `immageMcp`, whose functions take and return JSON text, or reject
// with a message. It holds one photo in a background Session, as a batch paste
// does (batchPaste.ts), and never saves: mcp.rs sends the engine's save and
// export itself, once the session has settled. Every
// entry waits for the session to settle, as cli_js.rs clears its timers when
// a call ends, and none passes `coalesce`. The develop tools (mcp/tools.ts, which
// edit the session the way the app's panels do) take a context; this host
// supplies it. The Simple controls are in mcp/controls.ts and the Advanced
// modules in mcp/modules.ts.
import { missing, modelInstalled } from "./host";
import { ready } from "../settings";
import { loadNewPhotosPreset } from "../Presets";
import { all } from "../mcp/presets";
import { newPhotoDefaults, preparePastePhoto } from "../pasteDefaults";
import { Session } from "../session";
import { commands } from "../commands";
import { applyFilmSimulation, listFilmSimulations } from "../mcp/film";
import { addMask, deleteMask, editMask, listMasks, maskInfo } from "../mcp/masks";
import { runAiCommand, type AiHost } from "../aiSelect";
import { forgetSchemas } from "../mcp/modules";
import {
  applyPreset, auto, describe, getAdjustments, getModuleTool, listControls, listModulesTool, listPresets, look,
  moduleSchemaTool, setAdjustments, setModuleTool, type Ctx,
} from "../mcp/tools";

// whether a tool changed the photo since mcp.rs last asked (`changed`), so a
// call that set what was already set leaves nothing to save
let touched = false;

// `take` hands over the first failure the session reported, once
let current: { s: Session; take: () => string | null } | null = null;

async function closeCurrent() {
  if (!current) return;
  const { s } = current;
  current = null;
  try { await s.close(); }
  finally { await commands.closeImage().catch(() => {}); }
}

// the open photo, once its edits have reached the engine
async function finished(): Promise<NonNullable<typeof current>> {
  if (!current) throw new Error("no photo is open; call open_photo first");
  await current.s.settled();
  const fault = current.take();
  if (fault) throw new Error(fault);
  // a command the host lacks fails where it is sent; some callers let that pass
  if (missing.length) throw new Error(`the MCP server cannot run ${missing.splice(0).join(", ")}`);
  return current;
}

// the photo is imported already (mcp.rs): this opens it and, on a photo never
// edited, starts it from the new-photo settings as the app does
async function open(request: string): Promise<string> {
  const { path, imgid, defaults } = JSON.parse(request) as { path: string; imgid: number; defaults: boolean };
  await closeCurrent();
  await ready;
  missing.length = 0;
  let fault: string | null = null;
  const s = await Session.open(path, imgid, () => ({ width: 1, height: 1 }), () => {}, (e) => { fault ??= e; }, true, null);
  touched = false;
  current = { s, take: () => { const f = fault; fault = null; return f; } };
  forgetSchemas();
  try {
    if (defaults && !s.wasEdited) {
      const list = await all();
      await preparePastePhoto(s, newPhotoDefaults(list.find((p) => p.id === loadNewPhotosPreset())));
    }
    if (missing.length) throw new Error(`the command line cannot run ${missing.join(", ")}`);
    return json(current ? await describe(context()) : { open: false });
  } catch (e) {
    await closeCurrent().catch(() => {});
    throw e;
  }
}


// ------------------------------------------------------------ tools

// the tools are in mcp/tools.ts and take a context; this host's `step` is the
// settle above and its `mutate` changes the session at once
const args = (request: string) => JSON.parse(request || "{}") as Record<string, unknown>;
const json = (v: unknown) => JSON.stringify(v);

// AI selections in the private copy: traced paths (no `pixels`), so nothing is
// stored beside the photo. A face mask needs the engine's AI thread, which
// only the window's requests run on
const headlessAi: AiHost = {
  installed: async (model) => modelInstalled(model), run: (a) => runAiCommand(a, false), faces: false, traced: true,
};

function context(): Ctx {
  if (!current) throw new Error("no photo is open; call open_photo first");
  return { s: current.s, ai: headlessAi, step: async () => { await finished(); }, mutate: (f) => f(),
           touched: () => { touched = true; } };
}

const tool = (f: (ctx: Ctx, request: Record<string, unknown>) => Promise<unknown>) => async (request: string) => {
  await finished();
  return json(await f(context(), args(request)));
};

async function info(): Promise<string> {
  return json(current ? await describe(context()) : { open: false });
}

// a failure the session reported in the background stops the export or save
// that waits on it, as any other tool is stopped
async function settle(): Promise<string> {
  if (current) await finished();
  return "{}";
}

async function changed(): Promise<string> {
  const was = touched;
  touched = false;
  return json({ changed: was });
}

async function close(): Promise<string> {
  touched = false;
  await closeCurrent();
  return "{}";
}

// after the engine was started again: the session it had is gone with it
async function reset(): Promise<string> {
  current = null;
  touched = false;
  return "{}";
}

(globalThis as { immageMcp?: unknown }).immageMcp = {
  open, info, settle, changed, close, reset,
  maskInfo: tool(maskInfo), listMasks: tool(listMasks), addMask: tool(addMask), editMask: tool(editMask), deleteMask: tool(deleteMask),
  listControls: tool(listControls), getAdjustments: tool(getAdjustments), setAdjustments: tool(setAdjustments), auto: tool(auto),
  listModules: tool(listModulesTool), moduleSchema: tool(moduleSchemaTool), getModule: tool(getModuleTool), setModule: tool(setModuleTool),
  listPresets: async () => json(await listPresets()), applyPreset: tool(applyPreset), look: tool(look),
  listFilmSimulations: tool(listFilmSimulations), applyFilmSimulation: tool(applyFilmSimulation),
};
