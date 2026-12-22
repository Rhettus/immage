// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP server's page code (mcp.rs), in the command line's bundle. It gives
// the host `immageMcp`, whose functions take and return JSON text, or reject
// with a message. It holds one photo in a background Session, as a batch paste
// does (batchPaste.ts), and never saves: mcp.rs sends the engine's save and
// export itself, once the session has settled. Every
// entry waits for the session to settle, as cli_js.rs clears its timers when
// a call ends, and none passes `coalesce`. The develop tools edit the session
// the way the app's panels do; the Simple controls are in mcp/controls.ts and
// the Advanced modules in mcp/modules.ts.
import { missing } from "./host";
import { ready } from "../settings";
import { loadNewPhotosPreset, presetHasHsl, presetValues } from "../Presets";
import { all, findPreset } from "../mcp/presets";
import { applyClip } from "../batchPaste";
import { newPhotoDefaults, preparePastePhoto } from "../pasteDefaults";
import { Session } from "../session";
import { TONE_MAPPER_ALL_OPS, agxRuns } from "../manifest";
import { AUTO_TONE_IDS, autoExposure, autoTone } from "../autoTone";
import { DEFAULT_TRANSITION, parseZones } from "../zones";
import type { ImageEntry } from "../library";
import { commands } from "../commands";
import { check, describe as describeControl, index, listed, panelControls } from "../mcp/controls";
import { forgetSchemas, getModule, listModules, moduleSchema, setModule } from "../mcp/modules";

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

async function describe(): Promise<Record<string, unknown>> {
  if (!current) return { open: false };
  const { s } = await finished();
  const image = (await commands.meta(s.imgid)).image as unknown as ImageEntry;
  const e = image.exif;
  return {
    open: true, path: image.path, imgid: s.imgid, raw: s.raw, width: image.width, height: image.height,
    camera: [e.maker, e.model].filter(Boolean).join(" ") || null, lens: e.lens || null,
    iso: e.iso || null, shutterSeconds: e.exposure || null, aperture: e.aperture || null,
    focalLengthMm: e.focal_length || null, capturedAt: e.datetime || null,
  };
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
    return JSON.stringify(await describe());
  } catch (e) {
    await closeCurrent().catch(() => {});
    throw e;
  }
}


// ------------------------------------------------------------ develop tools

const args = (request: string) => JSON.parse(request || "{}") as Record<string, unknown>;
const json = (v: unknown) => JSON.stringify(v);

async function listControls(request: string): Promise<string> {
  const { s } = await finished();
  const { panel } = args(request);
  if (panel !== undefined && typeof panel !== "string") throw new Error("panel is a panel id");
  // a whole list is long: without a panel, the panels and Basic's controls
  return json(panel === undefined
    ? { panels: index(s), basic: panelControls(s, "basic"), note: "list_controls with a panel id lists that panel's controls" }
    : { panel, controls: panelControls(s, panel) });
}

const changes = (s: Session, before: Record<string, number>) => Object.fromEntries(
  Object.entries(s.values).filter(([id, v]) => before[id] !== undefined && Math.abs(before[id] - v) > 1e-9)
    .map(([id, v]) => [id, { before: before[id], after: v }]));

async function getAdjustments(request: string): Promise<string> {
  const { s } = await finished();
  const { ids } = args(request), all = listed(s);
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((i) => typeof i !== "string"))) throw new Error("ids is a list of control ids");
  const unknown = ((ids as string[] | undefined) ?? []).filter((id) => !all.has(id));
  if (unknown.length) throw new Error(`no such control for this photo: ${unknown.join(", ")}`);
  const chosen = ids ? (ids as string[]).map((id) => all.get(id)!)
    : [...all.values()].filter((l) => Math.abs((s.values[l.id] ?? 0) - (s.neutral[l.id] ?? l.c.neutral ?? 0)) > 1e-6);
  return json({ adjustments: chosen.map((l) => {
    const d = describeControl(s, l);
    return { id: d.id, label: d.label, value: d.value, neutral: d.neutral, display: d.value_display };
  }) });
}

async function setAdjustments(request: string): Promise<string> {
  const { s } = await finished();
  const checked = check(s, args(request).values);
  if (checked.rejected.length) throw new Error(`nothing was changed; rejected: ${checked.rejected.join("; ")}`);
  const before = { ...s.values }, shownBefore = new Set(listed(s).keys());
  // the first change ends the photo's automatic baseline, as the app's first edit does
  if (checked.entries.some(([id, v]) => before[id] !== v)) s.endBaseline();
  s.setMany(checked.entries);
  await finished();
  if (Object.keys(s.values).some((id) => before[id] !== undefined && Math.abs(before[id] - s.values[id]) > 1e-9)) touched = true;
  const now = listed(s), given = new Set(checked.entries.map(([id]) => id));
  const values: Record<string, number> = {};
  for (const id of new Set([...given, ...Object.keys(s.values).filter((id) => (shownBefore.has(id) || now.has(id)) && before[id] !== undefined && Math.abs(before[id] - s.values[id]) > 1e-9)]))
    values[id] = s.values[id];
  const notApplied = checked.entries.filter(([id, v]) => s.values[id] !== v).map(([id, v]) => `${id}: ${v}`);
  return json({ applied: checked.entries.filter(([id]) => !notApplied.some((n) => n.startsWith(`${id}:`))).map(([id]) => id),
                ...(Object.keys(checked.snapped).length ? { snapped_to_step: checked.snapped } : {}),
                values_after: values, also_changed: Object.keys(values).filter((id) => !given.has(id)),
                ...(notApplied.length ? { not_applied: notApplied } : {}) });
}

// the sliders' own Auto tools, as App.tsx runs them, on a frame from the
// engine rather than the canvas (which a background session has none of)
const AUTOS: Record<string, string> = {
  tone: "Basic's Auto: Exposure, then Contrast, Highlights, Shadows, Whites and Blacks, and AgX's range when AgX is the tone mapper",
  agx_levels: "AgX's auto tune levels (the black and white relative exposure)",
  toneequal_exposure: "Tone equalizer's auto exposure boost",
  toneequal_contrast: "Tone equalizer's auto contrast boost",
};

async function runAutoTone(s: Session) {
  // AgX measures, and the sliders are judged, without the sliders' own work
  s.setMany(AUTO_TONE_IDS.map((id) => [id, 0] as [string, number]));
  await finished();
  const z = parseZones(await commands.zones(320, 320, DEFAULT_TRANSITION, "after"));
  const { exposure, ...key } = autoExposure(s.values.exposure, z);
  if (exposure !== s.values.exposure) s.setMany([["exposure", exposure]]);
  if (agxRuns(s.values)) {
    await finished();
    const r = await commands.agxAuto();
    const range = ([["agx_black", r.black_ev], ["agx_white", r.white_ev]] as [string, number][])
      .filter(([id, v]) => Math.abs(s.values[id] - v) >= 0.005);
    if (range.length) s.setMany(range);
  }
  await finished();
  const frame = await s.preview(512, {});
  const v = autoTone(frame.pixels, frame.width, frame.height, key);
  if (!v) throw new Error("the photo has nothing to measure");
  s.setMany(Object.entries(v));
}

async function runToneequal(s: Session, action: "exposure" | "contrast") {
  await finished();
  const inst = (await commands.instances()).find((i) => i.op === "toneequal" && i.owner === null && i.priority === 0);
  if (!inst?.enabled) throw new Error("tone equalizer is off; turn it on first (set_module op toneequal, enabled true)");
  const value = await commands.toneequalAuto(s.imgid, inst.priority, inst.name, action, 0);
  s.setFields("toneequal", inst.priority, { [action === "exposure" ? "exposure_boost" : "contrast_boost"]: value });
  return { field: action === "exposure" ? "exposure_boost" : "contrast_boost", value };
}

async function auto(request: string): Promise<string> {
  const { s } = await finished();
  const { tool } = args(request);
  if (typeof tool !== "string" || !(tool in AUTOS)) throw new Error(`tool is one of: ${Object.entries(AUTOS).map(([k, d]) => `${k} (${d})`).join("; ")}`);
  const before = { ...s.values };
  let extra: Record<string, unknown> = {};
  if (tool === "tone") {
    s.endBaseline();
    await runAutoTone(s);
  } else if (tool === "agx_levels") {
    if (!agxRuns(s.values)) throw new Error("AgX is not this photo's tone mapper (set_adjustments tm_mode)");
    await finished();
    const r = await commands.agxAuto();
    s.endBaseline();
    s.setMany([["agx_black", r.black_ev], ["agx_white", r.white_ev]]);
  } else {
    s.endBaseline();
    extra = await runToneequal(s, tool === "toneequal_exposure" ? "exposure" : "contrast");
  }
  await finished();
  // the tone equalizer's boost is a module field, which no slider value shows
  if (tool.startsWith("toneequal") || Object.keys(changes(s, before)).length) touched = true;
  return json({ tool, ...extra, simple_controls_changed: changes(s, before) });
}

// ------------------------------------------------------------ advanced

const advanced = (f: (s: Session, request: any) => Promise<unknown>) => async (request: string) => {
  const { s } = await finished();
  return json(await f(s, args(request)));
};

// ------------------------------------------------------------ presets, looks

async function listPresets(): Promise<string> {
  await ready;
  return json({ presets: (await all()).map(({ id, name, group, builtin, rawOnly }) =>
    ({ id, name, group, builtin: !!builtin, ...(rawOnly ? { raw_only: true } : {}) })) });
}

// as Editing Presets applies one to the photos in the grid (App.tsx,
// applyEditingPreset), without its lens or metadata; the module presets as
// runPaste applies them
async function applyPreset(request: string): Promise<string> {
  const { s } = await finished();
  const { name } = args(request);
  if (typeof name !== "string" || !name) throw new Error("name is a preset's name or id (list_presets shows them)");
  const preset = findPreset(await all(), name);
  if (preset.rawOnly && !s.raw) throw new Error(`${preset.name} is for RAW photos only`);
  for (const module of preset.modulePresets ?? []) {
    const known = await s.loadPresets(module.op, 0);
    if (!known.some((p) => p.name === module.name && p.version === module.version && p.applicable)
        || (TONE_MAPPER_ALL_OPS.has(module.op) && !s.toneMappable))
      throw new Error(`${preset.name} needs the ${module.op} preset ${module.name}, which does not apply to this photo`);
  }
  const before = { ...s.values };
  // a module preset is applied again whether or not it changes the photo
  if (preset.modulePresets?.length) touched = true;
  applyClip(s, { values: presetValues(preset), ...(presetHasHsl(preset) ? { customHsl: preset.customHsl ?? [] } : {}) }, true);
  await finished();
  if (Object.keys(changes(s, before)).length) touched = true;
  for (const module of preset.modulePresets ?? []) {
    s.applyPreset(module.op, 0, module.name);
    await finished();
    if (TONE_MAPPER_ALL_OPS.has(module.op) && s.moduleStates.get(`${module.op}#0`)?.enabled) {
      s.disableOtherToneMappers({ op: module.op, priority: 0 });
      await finished();
    }
  }
  return json({ preset: { id: preset.id, name: preset.name, group: preset.group }, simple_controls_changed: changes(s, before),
                ...(preset.modulePresets?.length ? { module_presets: preset.modulePresets.map((m) => `${m.op}: ${m.name}`) } : {}) });
}

// the path and name come from mcp.rs, which lists the look files itself
async function look(request: string): Promise<string> {
  const { s } = await finished();
  const { path, name, amount } = args(request) as { path: string; name: string; amount?: number };
  const was = JSON.stringify([s.look, s.lookAmount]);
  s.endBaseline();
  s.setLook(path, name);
  if (amount !== undefined) s.setLookAmount(amount);
  await finished();
  if (JSON.stringify([s.look, s.lookAmount]) !== was) touched = true;
  return json({ look: s.look, amount: s.lookAmount });
}

async function info(): Promise<string> {
  return JSON.stringify(await describe());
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
  listControls, getAdjustments, setAdjustments, auto,
  listModules: advanced((s, r) => listModules(s, r)), moduleSchema: advanced((_s, r) => moduleSchema(r)),
  getModule: advanced(getModule),
  setModule: advanced(async (s, r) => {
    const { changed: did, ...reply } = await setModule(s, r);
    if (did) touched = true;
    return reply;
  }),
  listPresets, applyPreset, look,
};
