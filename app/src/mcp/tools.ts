// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP develop tools, shared by the two hosts of the assistant's page code:
// the headless one (cli/mcp.ts, a background Session in QuickJS) and the
// window one. A tool takes a context and returns the reply as an object; the
// host turns it into JSON. Every change to the Session goes through
// `ctx.mutate`, so a host can wrap an edit (for the window, as one History
// step); verify/mcp-host-allowlist.test.mjs fails on a mutator called outside it.
// Frames from `s.preview` are RGBA and used as they are.
import type { AiHost } from "../aiSelect";
import { ready } from "../settings";
import { IN_PLACE_REFUSED, inPlaceAllowed, turnsOnInPlace } from "../denoiseMode";
import { presetHasHsl, presetValues } from "../Presets";
import { all, findPreset } from "./presets";
import { applyClip } from "../batchPaste";
import type { Session } from "../session";
import { PROFILE_MATCH, TM_AGX, TONE_MAPPER_ALL_OPS, agxRuns, cameraRange, isAgxProfile, profileSelection } from "../manifest";
import { AUTO_TONE_IDS, autoExposure, autoTone } from "../autoTone";
import { lookCentered, lookHeld } from "../lookPadModel";
import { DEFAULT_TRANSITION, parseZones } from "../zones";
import type { ImageEntry } from "../library";
import { commands } from "../commands";
import { check, describe as describeControl, listed, index, panelControls } from "./controls";
import { getModule, listModules, moduleSchema, setModule } from "./modules";

export type Ctx = {
  s: Session;
  // how this host makes AI selections, for the mask tools
  ai?: AiHost;
  // wait until the edits have reached the engine; rejects with the first
  // failure the session reported
  step(): Promise<void>;
  // every Session change goes through here
  mutate<T>(f: () => T): T;
  // a tool changed the photo (`Opened.changed`); called when a value or a module
  // changed, even if the tool fails afterwards
  touched(): void;
};

export type Request = Record<string, unknown>;

export async function describe(ctx: Ctx): Promise<Record<string, unknown>> {
  await ctx.step();
  const { s } = ctx;
  const image = (await commands.meta(s.imgid)).image as unknown as ImageEntry;
  const e = image.exif;
  return {
    open: true, path: image.path, imgid: s.imgid, raw: s.raw, width: image.width, height: image.height,
    camera: [e.maker, e.model].filter(Boolean).join(" ") || null, lens: e.lens || null,
    iso: e.iso || null, shutterSeconds: e.exposure || null, aperture: e.aperture || null,
    focalLengthMm: e.focal_length || null, capturedAt: e.datetime || null,
    // the window may show a virtual copy of the file (headless opens the file itself)
    ...(image.copy ? { virtual_copy: true } : {}),
  };
}

export async function listControls(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const { panel } = request;
  if (panel !== undefined && typeof panel !== "string") throw new Error("panel is a panel id");
  // a whole list is long: without a panel, the panels and Basic's controls
  return panel === undefined
    ? { panels: index(s), basic: panelControls(s, "basic"), note: "list_controls with a panel id lists that panel's controls" }
    : { panel, controls: panelControls(s, panel) };
}

const changes = (s: Session, before: Record<string, number>) => Object.fromEntries(
  Object.entries(s.values).filter(([id, v]) => before[id] !== undefined && Math.abs(before[id] - v) > 1e-9)
    .map(([id, v]) => [id, { before: before[id], after: v }]));

export async function getAdjustments(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const { ids } = request, all = listed(s);
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((i) => typeof i !== "string"))) throw new Error("ids is a list of control ids");
  const unknown = ((ids as string[] | undefined) ?? []).filter((id) => !all.has(id));
  if (unknown.length) throw new Error(`no such control for this photo: ${unknown.join(", ")}`);
  const chosen = ids ? (ids as string[]).map((id) => all.get(id)!)
    : [...all.values()].filter((l) => Math.abs((s.values[l.id] ?? 0) - (s.neutral[l.id] ?? l.c.neutral ?? 0)) > 1e-6);
  return { adjustments: chosen.map((l) => {
    const d = describeControl(s, l);
    return { id: d.id, label: d.label, value: d.value, neutral: d.neutral, display: d.value_display };
  }) };
}

// sets the values, ending the photo's automatic baseline first when one of
// them changes, as the app's first edit does: a call that changes nothing
// leaves a new photo unedited
function setValues(ctx: Ctx, entries: [string, number][]) {
  const { s } = ctx;
  ctx.mutate(() => {
    if (entries.some(([id, v]) => s.values[id] !== v)) s.endBaseline();
    s.setMany(entries);
  });
}

export async function setAdjustments(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const checked = check(s, request.values);
  if (checked.rejected.length) throw new Error(`nothing was changed; rejected: ${checked.rejected.join("; ")}`);
  if (checked.entries.some(([id, v]) => id === "aidn_on" && v === 1) && s.values.aidn_on !== 1 && !inPlaceAllowed())
    throw new Error(`nothing was changed; ${IN_PLACE_REFUSED}`);
  const before = { ...s.values }, shownBefore = new Set(listed(s).keys());
  const profile = checked.entries.find(([id]) => id === "profile")?.[1];
  // as the Profile menu (App.tsx, change): an AgX profile, a user's own with its range, comes with AgX as the
  // tone mapper; what the call sets itself stands
  const agx = profile !== undefined && s.toneMappable && !checked.entries.some(([id]) => id === "tm_mode")
    && (isAgxProfile(profile) || (profile === 0 && s.values.tm_mode !== TM_AGX));
  // fitted to the photo's camera JPEG; throws, changing nothing, without one
  const look = !agx ? {} : profile === PROFILE_MATCH ? await s.matchCamera() : profileSelection(profile);
  await ctx.step();
  if (agx) ctx.mutate(() => s.disableOtherToneMappers({ op: "agx", priority: 0 }));
  setValues(ctx, agx ? Object.entries({ ...look, tm_mode: TM_AGX, ...Object.fromEntries(checked.entries) }) : checked.entries);
  await ctx.step();
  if (Object.keys(s.values).some((id) => before[id] !== undefined && Math.abs(before[id] - s.values[id]) > 1e-9)) ctx.touched();
  const now = listed(s), given = new Set(checked.entries.map(([id]) => id));
  const values: Record<string, number> = {};
  for (const id of new Set([...given, ...Object.keys(s.values).filter((id) => (shownBefore.has(id) || now.has(id)) && before[id] !== undefined && Math.abs(before[id] - s.values[id]) > 1e-9)]))
    values[id] = s.values[id];
  const notApplied = checked.entries.filter(([id, v]) => s.values[id] !== v).map(([id, v]) => `${id}: ${v}`);
  return { applied: checked.entries.filter(([id]) => !notApplied.some((n) => n.startsWith(`${id}:`))).map(([id]) => id),
           ...(Object.keys(checked.snapped).length ? { snapped_to_step: checked.snapped } : {}),
           values_after: values, also_changed: Object.keys(values).filter((id) => !given.has(id)),
           ...(notApplied.length ? { not_applied: notApplied } : {}) };
}

// the sliders' own Auto tools, as App.tsx runs them, on a frame from the
// engine rather than the canvas (which a background session has none of)
const AUTOS: Record<string, string> = {
  tone: "Basic's Auto: Exposure, then Contrast, Highlights, Shadows, Whites and Blacks, and AgX's range when AgX is the tone mapper",
  agx_levels: "AgX's auto tune levels (the black and white relative exposure)",
  toneequal_exposure: "Tone equalizer's auto exposure boost",
  toneequal_contrast: "Tone equalizer's auto contrast boost",
};

export async function runAutoTone(ctx: Ctx) {
  // AgX measures, and the sliders are judged, without the sliders' own work
  // or the Look pad's, which goes back on top at the end
  const look = lookHeld(ctx.s.values);
  setValues(ctx, [...AUTO_TONE_IDS.map((id) => [id, 0] as [string, number]), ...lookCentered(look)]);
  let measured: [string, number][] = [];
  try {
    measured = await measureTone(ctx);
  } catch (e) {
    // a stopped call may change nothing more: its reply gives the values before
    if (look.length) try { setValues(ctx, look); } catch { /* stopped */ }
    throw e;
  }
  setValues(ctx, [...measured, ...look]);
}

// Exposure and AgX's range set, and the tone sliders' values for them
async function measureTone(ctx: Ctx): Promise<[string, number][]> {
  const { s } = ctx;
  await ctx.step();
  const z = parseZones(await commands.zones(320, 320, DEFAULT_TRANSITION, "after"));
  const { exposure, ...key } = autoExposure(s.values.exposure, z);
  const camera = cameraRange(s.values);
  const lit = exposure - (camera?.shift ?? 0);
  if (lit !== s.values.exposure) setValues(ctx, [["exposure", lit]]);
  if (camera) setValues(ctx, camera.range);
  else if (agxRuns(s.values)) {
    await ctx.step();
    const r = await commands.agxAuto();
    const range = ([["agx_black", r.black_ev], ["agx_white", r.white_ev]] as [string, number][])
      .filter(([id, v]) => Math.abs(s.values[id] - v) >= 0.005);
    if (range.length) setValues(ctx, range);
  }
  await ctx.step();
  const frame = await s.preview(512, {});
  const v = autoTone(frame.pixels, frame.width, frame.height, key);
  if (!v) throw new Error("the photo has nothing to measure");
  return Object.entries(v);
}

export async function runToneequal(ctx: Ctx, action: "exposure" | "contrast") {
  const { s } = ctx;
  await ctx.step();
  const inst = (await commands.instances()).find((i) => i.op === "toneequal" && i.owner === null && i.priority === 0);
  if (!inst?.enabled) throw new Error("tone equalizer is off; turn it on first (set_module op toneequal, enabled true)");
  const field = action === "exposure" ? "exposure_boost" : "contrast_boost";
  const value = await commands.toneequalAuto(s.imgid, inst.priority, inst.name, action, 0);
  // not Session.loadAdvanced: it would cut an open card down to this field
  const key = `toneequal@${inst.priority}`;
  const was = (await commands.getParams({ [key]: [field] })).modules[key]?.params[field];
  ctx.mutate(() => {
    if (typeof was !== "number" || Math.fround(was) !== Math.fround(value)) s.endBaseline();
    s.setFields("toneequal", inst.priority, { [field]: value });
  });
  return { field, value };
}

export async function auto(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const { tool } = request;
  if (typeof tool !== "string" || !(tool in AUTOS)) throw new Error(`tool is one of: ${Object.entries(AUTOS).map(([k, d]) => `${k} (${d})`).join("; ")}`);
  const before = { ...s.values };
  let extra: Record<string, unknown> = {};
  if (tool === "tone") {
    await runAutoTone(ctx);
  } else if (tool === "agx_levels") {
    if (!agxRuns(s.values)) throw new Error("AgX is not this photo's tone mapper (set_adjustments tm_mode)");
    await ctx.step();
    const r = await commands.agxAuto();
    setValues(ctx, [["agx_black", r.black_ev], ["agx_white", r.white_ev]]);
  } else {
    extra = await runToneequal(ctx, tool === "toneequal_exposure" ? "exposure" : "contrast");
  }
  await ctx.step();
  // the tone equalizer's boost is a module field, which no slider value shows
  if (tool.startsWith("toneequal") || Object.keys(changes(s, before)).length) ctx.touched();
  return { tool, ...extra, simple_controls_changed: changes(s, before) };
}

export async function listModulesTool(ctx: Ctx, request: Request) {
  await ctx.step();
  return listModules(ctx.s, request);
}
export async function moduleSchemaTool(ctx: Ctx, request: Request) {
  await ctx.step();
  return moduleSchema(request);
}
export async function getModuleTool(ctx: Ctx, request: Request) {
  await ctx.step();
  return getModule(ctx, request);
}
export async function setModuleTool(ctx: Ctx, request: Request) {
  await ctx.step();
  const { changed: did, ...reply } = await setModule(ctx, request);
  if (did) ctx.touched();
  return reply;
}

export async function listPresets() {
  await ready;
  return { presets: (await all()).map(({ id, name, group, builtin, rawOnly }) =>
    ({ id, name, group, builtin: !!builtin, ...(rawOnly ? { raw_only: true } : {}) })) };
}

// as Editing Presets applies one to the photos in the grid (App.tsx,
// applyEditingPreset), without its lens or metadata; the module presets as
// runPaste applies them
export async function applyPreset(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const { name } = request;
  if (typeof name !== "string" || !name) throw new Error("name is a preset's name or id (list_presets shows them)");
  const preset = findPreset(await all(), name);
  if (preset.rawOnly && !s.raw) throw new Error(`${preset.name} is for RAW photos only`);
  for (const module of preset.modulePresets ?? []) {
    const known = await s.loadPresets(module.op, 0);
    if (!known.some((p) => p.name === module.name && p.version === module.version && p.applicable)
        || (TONE_MAPPER_ALL_OPS.has(module.op) && !s.toneMappable))
      throw new Error(`${preset.name} needs the ${module.op} preset ${module.name}, which does not apply to this photo`);
  }
  if (turnsOnInPlace({ values: preset.values }, preset.modulePresets) && !inPlaceAllowed())
    throw new Error(`${preset.name} was not applied: ${IN_PLACE_REFUSED}`);
  // the app asks the user before a film simulation replaces a conversion
  if (preset.values.sf_on === 1 && s.values.neg_on === 1)
    throw new Error(`this photo is a converted negative, which ${preset.name}'s film simulation would replace; ask the user to turn the conversion off first`);
  const before = { ...s.values };
  // a module preset is applied again whether or not it changes the photo
  if (preset.modulePresets?.length) ctx.touched();
  const values = await s.withCameraMatch(presetValues(preset));
  await ctx.step();
  ctx.mutate(() => applyClip(s, { values, ...(presetHasHsl(preset) ? { customHsl: preset.customHsl ?? [] } : {}) }, true));
  await ctx.step();
  if (Object.keys(changes(s, before)).length) ctx.touched();
  for (const module of preset.modulePresets ?? []) {
    ctx.mutate(() => s.applyPreset(module.op, 0, module.name));
    await ctx.step();
    if (TONE_MAPPER_ALL_OPS.has(module.op) && s.moduleStates.get(`${module.op}#0`)?.enabled) {
      ctx.mutate(() => s.disableOtherToneMappers({ op: module.op, priority: 0 }));
      await ctx.step();
    }
  }
  return { preset: { id: preset.id, name: preset.name, group: preset.group }, simple_controls_changed: changes(s, before),
           ...(preset.modulePresets?.length ? { module_presets: preset.modulePresets.map((m) => `${m.op}: ${m.name}`) } : {}) };
}

// the path and name come from mcp.rs, which lists the look files itself
export async function look(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const { path, name, amount } = request as { path: string; name: string; amount?: number };
  const was = JSON.stringify([s.look, s.lookAmount]);
  ctx.mutate(() => {
    // setLook puts the amount at 100
    if (s.look !== name || (s.lookPath && s.lookPath !== path) || s.lookAmount !== (amount ?? 100)) s.endBaseline();
    s.setLook(path, name);
    if (amount !== undefined) s.setLookAmount(amount);
  });
  await ctx.step();
  if (JSON.stringify([s.look, s.lookAmount]) !== was) ctx.touched();
  return { look: s.look, amount: s.lookAmount };
}
