// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The assistant's mask tools, shared by both hosts (mcp/tools.ts says how a
// tool runs). A call is checked in full before its first change: any fault
// refuses all of it. Changes go through the Session methods the Masks panel
// uses, so shapes, sliders and modules behave as they do there, and what
// these tools cannot edit (parametric, existing AI and darktable components,
// Advanced modules, custom HSL colors) is kept as it is.
//
// AI selections are made by the host (Ctx.ai, aiSelect.ts) with installed
// models only, after every other check and before the first change.
//
// Modes are "as shown": on an inverted mask, adding to what shows takes away
// from the components underneath (masks.ts, flipMode), as the panel reads.
// add_mask builds its components and then inverts the whole.
//
// edit_mask works in this order: duplicate_as; replace_part and remove_parts
// (indexes are those list_masks gave before the call), then add_parts;
// invert, opacity, hidden, refine; reset_adjustments; values; rename.
import { isMoodMask } from "../moodModel";
import { AI_KINDS, aiShape, depthBandAt, depthShape, FACE_PARTS, faceFault, faceRecipe, modelOf, objectRecipe,
         outlineReply, takesBackdrop, type AiAsk } from "../aiSelect";
import { commands } from "../commands";
import { localControlById, LOCAL_CONTROLS, localMaps, MASK_MODULE_CHOICES, choiceOn, type Values } from "../manifest";
import { aiRefine, flipMode, isPixel, isRange, maskKindName, neutralLocal, nextMaskName, NO_REFINE, sampledRange,
         type Mask, type Path, type Refine, type Shape } from "../masks";
import { DEFAULT_PATH_FEATHER, makePath, recomputeSmooth } from "../pathModel";
import { LOCAL_GROUPS, maskHasAdjustments, maskSliderIds, MONO_GROUPS } from "../maskSliders";
import { loadModuleChoice } from "../moduleChoice";
import { fitMaskName } from "../maskName";
import type { Session } from "../session";
import { onStep } from "./controls";
import type { Ctx, Request } from "./tools";

const EPS = 1e-9;
const MAX_PARTS = 32, MAX_POINTS = 2000, SHOWN_POINTS = 20, MAX_NAME = 60;
const EDITABLE = new Set(["ellipse", "gradient", "brush", "path", "luminance", "color"]);
// the AI selections a new component can be
const AI_PARTS = [...Object.keys(AI_KINDS), "object", "face", "depth"];
const aiLabel = (type: string): string | null => Object.prototype.hasOwnProperty.call(AI_KINDS, type)
  ? AI_KINDS[type as keyof typeof AI_KINDS].label
  : type === "face" ? "Face" : type === "object" ? "Object" : type === "depth" ? "Depth" : null;
// the panel's refinement sliders: [name here, stored field, panel unit in the field's, lowest]
const REFINES: [string, keyof Refine, number, number][] = [
  ["edge_aware", "feather", 2.5, 0], ["blur", "blur", 1, 0], ["detail", "detail", 0.01, -100], ["contrast", "contrast", 0.01, -100],
];

type Obj = Record<string, unknown>;
const plain = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const round = (v: number, places = 4) => Number(v.toFixed(places));
const quoted = (masks: Mask[]) => masks.map((m) => `"${m.name}"`).join(", ") || "none";
const refused = (faults: string[]) => new Error(`nothing was changed; rejected: ${faults.join("; ")}`);
// equal whatever the order of the keys
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) =>
  plain(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x);

// the masks the user and the assistant work with: Mood's subject is Color
// Grading's own (moodSubject.tsx), changed only by its Pick and Clear
export const listedMasks = (s: Session) => s.masks.filter((m) => !isMoodMask(m.name));
export function findMask(s: Session, name: unknown): Mask {
  const m = typeof name === "string" ? listedMasks(s).find((x) => x.name === name) : undefined;
  if (!m) throw new Error(`no mask ${JSON.stringify(name)}; masks: ${quoted(listedMasks(s))}`);
  return m;
}

// for render's overlay: the engine's map needs to be told a mask with no
// adjustment yet is inverted
export const overlayMask = (s: Session, name: unknown) => {
  const m = findMask(s, name);
  return { name: m.name, invert: m.invert };
};

export async function maskInfo(ctx: Ctx, request: Request) {
  await ctx.step();
  return overlayMask(ctx.s, request.mask);
}

// the History step's name in the window, known before the tool runs
export function maskStepName(s: Session, tool: string, args: Obj): string {
  if (tool !== "add_mask") return String(args.mask ?? "");
  if (typeof args.name === "string" && args.name.trim()) return args.name.trim();
  const first = Array.isArray(args.parts) && plain(args.parts[0]) ? String(args.parts[0].type) : "";
  const kind = aiLabel(first) ?? (EDITABLE.has(first) ? maskKindName({ type: first } as Shape) : "Mask");
  return nextMaskName(s.masks, kind);
}

// ------------------------------------------------------------ reading

const drawnIndex = (shapes: Shape[], k: number) => shapes.slice(0, k).filter((x) => !isRange(x)).length;

function partOf(m: Mask, p: Shape, index: number): Obj {
  const out: Obj = { index, type: p.type };
  // the first drawn component has no add or subtract, as in the panel,
  // unless it takes away from the whole frame
  if (!isRange(p) && (drawnIndex(m.shapes, index) > 0 || p.mode === "subtract"))
    out.mode = (p.mode === "subtract") !== m.invert ? "subtract" : "add";
  if (p.type === "ellipse") Object.assign(out, { x: round(p.x), y: round(p.y), rx: round(p.rx), ry: round(p.ry), angle: round(p.angle, 2), feather: round(p.feather) });
  else if (p.type === "gradient") Object.assign(out, { x: round(p.x), y: round(p.y), angle: round(p.angle, 2), width: round(p.width),
    ...(p.curvature ? { curvature: round(p.curvature) } : {}), ...(p.fade ? { fade: p.fade } : {}) });
  else if (p.type === "brush") Object.assign(out, {
    size: round(p.size), hardness: round(p.hardness), density: round(p.density), point_count: p.points.length,
    ...(p.points.length <= SHOWN_POINTS ? { points: p.points.map(([x, y]) => [round(x), round(y)]) } : {}),
  });
  else if (p.type === "path") Object.assign(out, {
    feather: round(p.feather), point_count: p.points.length,
    ...(p.points.length <= SHOWN_POINTS ? { points: p.points.map(([x, y]) => [round(x), round(y)]) } : {}),
  });
  else if (p.type === "luminance") Object.assign(out, { lo: p.lo === null ? null : round(p.lo, 2), hi: p.hi === null ? null : round(p.hi, 2), feather: round(p.feather, 2) });
  else if (p.type === "color") Object.assign(out, { hue: round(p.hue), width: round(p.width), feather: round(p.feather), chroma: round(p.chroma) });
  else {
    out.editable = false;
    if (p.type === "object") Object.assign(out, { kind: p.depth ? "depth" : p.ai?.kind ?? "object" });
    else if (p.type === "parametric") out.channels = Object.keys(p.channels);
    else if (p.name) out.name = p.name;
  }
  return out;
}

// modules on the mask that no slider of these tools writes
function advancedModules(m: Mask): string[] {
  const sliders = new Set(localMaps.map((x) => x.op));
  return [...new Set([...(m.extra ?? []), ...(m.enabledModules ?? []),
                      ...Object.keys(m.moduleStates ?? {}).filter((op) => !sliders.has(op))])];
}

// the modules a slider of this mask writes, as its tool choices stand
const opsOf = (s: Session, id: string, values: Values) => localMaps
  .filter((x) => x.controls.includes(id) && choiceOn(x, { ...s.values, ...values })).map((x) => x.op);

const shownValue = (id: string, v: number): string | undefined => {
  try { return localControlById.get(id)!.format(v); } catch { return undefined; }
};

export function maskEntry(s: Session, m: Mask): Obj {
  const shown = new Set(maskSliderIds(s.values.bw_mode === 1, s.values, m.values));
  const off = new Set(m.disabledModules ?? []);
  const adjustments = LOCAL_CONTROLS.filter((c) => Math.abs((m.values[c.id] ?? 0) - (c.neutral ?? 0)) > EPS).map((c) => {
    const ops = opsOf(s, c.id, m.values);
    return { id: c.id, label: c.label, value: m.values[c.id], display: shownValue(c.id, m.values[c.id]),
             ...(shown.has(c.id) ? {} : { inactive: true }),
             ...(ops.length && ops.every((op) => off.has(op)) ? { module_off: true } : {}) };
  });
  const refine = m.refine ?? NO_REFINE;
  const cannot: string[] = [];
  const advanced = advancedModules(m);
  if (advanced.length) cannot.push(`modules set in Advanced mode: ${advanced.join(", ")}`);
  if (m.customHsl?.length) cannot.push(`${m.customHsl.length} custom HSL color(s)`);
  for (const [k, p] of m.shapes.entries())
    if (!EDITABLE.has(p.type)) cannot.push(`part ${k} (${p.type}) can be removed or kept, not changed`);
  return {
    name: m.name, invert: m.invert, opacity: m.opacity ?? 100, hidden: !!m.hidden,
    refine: Object.fromEntries(REFINES.map(([name, field, unit]) => [name, round(refine[field] / unit, 1)])),
    parts: m.shapes.map((p, k) => partOf(m, p, k)), adjustments,
    ...(cannot.length ? { not_editable_here: cannot } : {}),
  };
}

const freshValues = (): Values => ({ ...neutralLocal(), ...Object.fromEntries(
  MASK_MODULE_CHOICES.map((c) => [c.control, loadModuleChoice(c.id, "masks")])) });

function localControls(s: Session, values: Values): Obj {
  const mono = s.values.bw_mode === 1;
  const shown = new Set(maskSliderIds(mono, s.values, values));
  const sliders = (mono ? MONO_GROUPS : LOCAL_GROUPS).flatMap(([group, ids]) => ids.filter((id) => shown.has(id)).map((id) => {
    const c = localControlById.get(id)!;
    return { id, label: c.label, group, min: c.min, max: c.max, step: c.step, neutral: c.neutral ?? 0 };
  }));
  const choices = MASK_MODULE_CHOICES.filter((c) => c.options.length > 1).map((c) => ({
    id: c.control, label: c.label, value: values[c.control],
    options: c.options.map((o) => ({ label: o.name, value: o.value })),
  }));
  return { sliders, choices };
}

export async function listMasks(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const faults = unknownKeys(request, ["mask", "controls"]);
  if (request.controls !== undefined && typeof request.controls !== "boolean") faults.push("controls is true or false");
  if (faults.length) throw new Error(faults.join("; "));
  const one = request.mask === undefined ? null : findMask(s, request.mask);
  return {
    masks: (one ? [one] : listedMasks(s)).map((m) => maskEntry(s, m)),
    ...(s.values.bw_mode === 1 ? { black_and_white: true } : {}),
    ...(request.controls ? { controls: localControls(s, one ? one.values : freshValues()) } : {}),
  };
}

// ------------------------------------------------------------ checking

function unknownKeys(o: Obj, known: string[], at = ""): string[] {
  return Object.keys(o).filter((k) => !known.includes(k)).map((k) => `${at}${k}: no such argument`);
}

function num(v: unknown, lo: number, hi: number, at: string, faults: string[]): number {
  if (typeof v !== "number" || !Number.isFinite(v)) faults.push(`${at}: ${JSON.stringify(v) ?? "missing"} is not a finite number`);
  else if (v < lo - EPS || v > hi + EPS) faults.push(`${at}: ${v} is outside ${lo} to ${hi}`);
  else return v;
  return lo;
}

// an AI selection as asked for
type AiPart = { kind: string; points?: [number, number, number][]; box?: [number, number, number, number];
                parts?: string[]; faces?: [number, number][] | null; depth?: [number, number]; at?: [number, number];
                feather?: number };
// a component as asked: `shape` without its mode, or the point to sample, or
// the selection to run (`shape` then stands in until it has)
type Part = { shape: Shape; mode?: "add" | "subtract"; at?: { x: number; y: number; half: number }; ai?: AiPart; given: Obj };

const PART_KEYS: Record<string, string[]> = {
  ellipse: ["x", "y", "rx", "ry", "angle", "feather"],
  gradient: ["x", "y", "angle", "width", "curvature"],
  brush: ["points", "size", "hardness", "density"],
  path: ["points", "smooth", "feather"],
  luminance: ["lo", "hi", "feather", "at", "half_width"],
  color: ["hue", "width", "feather", "chroma", "at"],
  ...Object.fromEntries(Object.keys(AI_KINDS).map((k) => [k, []])),
  object: ["points", "box"],
  face: ["parts", "points"],
  depth: ["near", "far", "feather", "at"],
};

// a list of 1 to `max` entries of `size` numbers from 0 to 1
const unitLists = (v: unknown, size: number, max: number): v is number[][] => Array.isArray(v) && v.length > 0
  && v.length <= max && v.every((p) => Array.isArray(p) && p.length === size
    && p.every((c) => typeof c === "number" && c >= 0 && c <= 1));

function aiPart(type: string, v: Obj, at: string, faults: string[]): AiPart {
  const ai: AiPart = { kind: type };
  if (type === "object") {
    if (v.points === undefined && v.box === undefined) faults.push(`${at}: give points, a box, or both`);
    if (v.points !== undefined) {
      if (!unitLists(v.points, 3, 64) || v.points.some((p) => p[2] !== 0 && p[2] !== 1))
        faults.push(`${at}.points is a list of 1 to 64 [x, y, include] with x and y from 0 to 1 and include 0 or 1`);
      else ai.points = v.points.map((p) => [...p] as [number, number, number]);
    }
    if (v.box !== undefined) {
      const b = [v.box];
      if (!unitLists(b, 4, 1) || !(b[0][0] < b[0][2] && b[0][1] < b[0][3]))
        faults.push(`${at}.box is [x0, y0, x1, y1] from 0 to 1 with x0 below x1 and y0 below y1`);
      else ai.box = [...b[0]] as [number, number, number, number];
    }
  } else if (type === "face") {
    const names: readonly unknown[] = Array.isArray(v.parts) ? v.parts : [];
    if (!names.length || names.some((n) => !(FACE_PARTS as readonly unknown[]).includes(n)))
      faults.push(`${at}.parts is a list from ${FACE_PARTS.join(", ")}`);
    ai.parts = FACE_PARTS.filter((n) => names.includes(n));
    ai.faces = null;
    if (v.points !== undefined) {
      if (!unitLists(v.points, 2, 32)) faults.push(`${at}.points is a list of 1 to 32 [x, y] points on faces, from 0 to 1`);
      else ai.faces = v.points.map(([x, y]) => [x, y] as [number, number]);
    }
  } else if (type === "depth") {
    if (v.at !== undefined) {
      if (v.near !== undefined || v.far !== undefined) faults.push(`${at}: give near and far, or at, not both`);
      const p = [v.at];
      if (!unitLists(p, 2, 1)) faults.push(`${at}.at is [x, y] from 0 to 1`);
      else ai.at = [p[0][0], p[0][1]];
    } else if (v.near === undefined || v.far === undefined) faults.push(`${at}: give near and far (0 is the nearest), or at`);
    else {
      const near = num(v.near, 0, 1, `${at}.near`, faults), far = num(v.far, 0, 1, `${at}.far`, faults);
      if (near >= far) faults.push(`${at}: near is below far`);
      ai.depth = [near, far];
    }
    // the panel's Feather slider, 0 to 20
    if (v.feather !== undefined) ai.feather = num(v.feather, 0, 20, `${at}.feather`, faults) / 2000;
  }
  return ai;
}

function part(v: unknown, at: string, faults: string[]): Part | null {
  if (!plain(v)) { faults.push(`${at}: a part is an object with a type`); return null; }
  const type = v.type;
  if (typeof type !== "string" || !Object.prototype.hasOwnProperty.call(PART_KEYS, type)) {
    faults.push(`${at}: type is one of ${Object.keys(PART_KEYS).join(", ")}`);
    return null;
  }
  const before = faults.length;
  faults.push(...unknownKeys(v, ["type", "mode", ...PART_KEYS[type]], `${at}.`));
  const n = (key: string, lo: number, hi: number, def?: number) =>
    v[key] === undefined && def !== undefined ? def : num(v[key], lo, hi, `${at}.${key}`, faults);
  const range = type === "luminance" || type === "color";
  if (AI_PARTS.includes(type)) {
    if (v.mode !== undefined && v.mode !== "add" && v.mode !== "subtract") faults.push(`${at}.mode is add or subtract`);
    const ai = aiPart(type, v, at, faults);
    const shape = { type: "object", paths: [], ...(type === "depth" ? { depth: [0, 1] } : {}) } as Shape;
    return faults.length > before ? null : { shape, ai, mode: v.mode as Part["mode"], given: v };
  }
  if (v.mode !== undefined && v.mode !== "add" && v.mode !== "subtract") faults.push(`${at}.mode is add or subtract`);
  else if (v.mode !== undefined && range) faults.push(`${at}.mode: a range narrows the mask and has no add or subtract`);
  let point: Part["at"];
  if (v.at !== undefined) {
    if (!Array.isArray(v.at) || v.at.length !== 2) faults.push(`${at}.at is [x, y]`);
    else point = { x: num(v.at[0], 0, 1, `${at}.at[0]`, faults), y: num(v.at[1], 0, 1, `${at}.at[1]`, faults),
                   half: type === "luminance" ? n("half_width", 0.05, 10, 1) : 1 };
  }
  let shape: Shape;
  if (type === "ellipse") {
    shape = { type, x: n("x", -1, 2), y: n("y", -1, 2), rx: n("rx", 0.01, 2), ry: n("ry", 0.01, 2),
              angle: n("angle", -360, 360, 0), feather: n("feather", 0, 0.95, 0.5) };
  } else if (type === "gradient") {
    shape = { type, x: n("x", -1, 2), y: n("y", -1, 2), angle: n("angle", -360, 360, 90), width: n("width", 0.001, 2, 0.3) };
    const curvature = n("curvature", -2, 2, 0);
    if (curvature) shape.curvature = curvature;
  } else if (type === "brush") {
    let points: [number, number][] = [];
    if (!Array.isArray(v.points) || !v.points.length || v.points.length > MAX_POINTS)
      faults.push(`${at}.points is a list of 1 to ${MAX_POINTS} [x, y] points`);
    else {
      const bad = v.points.findIndex((p) => !Array.isArray(p) || p.length !== 2
        || p.some((c) => typeof c !== "number" || !Number.isFinite(c) || c < -1 || c > 2));
      if (bad >= 0) faults.push(`${at}.points[${bad}] is not [x, y] with numbers from -1 to 2`);
      else points = v.points.map(([x, y]) => [x, y] as [number, number]);
    }
    shape = { type, points, size: n("size", 0.005, 0.4, 0.05), hardness: n("hardness", 0, 1, 0.5), density: n("density", 0.01, 1, 1) };
  } else if (type === "path") {
    const feather = n("feather", 0, 1, DEFAULT_PATH_FEATHER);
    let smooth: boolean[] | undefined;
    if (!Array.isArray(v.points) || v.points.length < 3 || v.points.length > MAX_POINTS) {
      faults.push(`${at}.points is a list of 3 to ${MAX_POINTS} [x, y] or 6-number Bézier points`);
      shape = { type: "path", points: [], feather };
    } else {
      const bad = v.points.findIndex((p) => !Array.isArray(p) || (p.length !== 2 && p.length !== 6)
        || p.some((c) => typeof c !== "number" || !Number.isFinite(c) || c < -1 || c > 2));
      if (bad >= 0) {
        faults.push(`${at}.points[${bad}] is not [x, y] or [x, y, c1x, c1y, c2x, c2y] with numbers from -1 to 2`);
        shape = { type: "path", points: [], feather };
      } else {
        if (v.smooth !== undefined) {
          if (!Array.isArray(v.smooth) || v.smooth.length !== v.points.length || v.smooth.some((b) => typeof b !== "boolean"))
            faults.push(`${at}.smooth must be a list of ${v.points.length} booleans`);
          else smooth = v.smooth.slice();
        }
        const allPlain = v.points.every((p: number[]) => p.length === 2);
        if (allPlain && !smooth) {
          shape = makePath(v.points.map(([x, y]: number[]) => [x, y] as [number, number]), feather);
        } else {
          const effSmooth = smooth ?? v.points.map((p: number[]) => p.length === 2);
          const raw = v.points.map((p: number[]) => p.length === 2 ? [p[0], p[1], p[0], p[1], p[0], p[1]] : p.slice(0, 6));
          const built: Path = { type: "path", points: recomputeSmooth(raw, effSmooth), feather };
          if (effSmooth.some(Boolean)) built.smooth = effSmooth;
          shape = built;
        }
      }
    }
  } else if (type === "luminance") {
    let lo: number | null = null, hi: number | null = null;
    if (v.at !== undefined) {
      if (v.lo !== undefined || v.hi !== undefined) faults.push(`${at}: give lo and hi, or at, not both`);
    } else {
      if (v.half_width !== undefined) faults.push(`${at}.half_width goes with at`);
      if (v.lo === undefined || v.hi === undefined) faults.push(`${at}: give lo and hi in EV (null for an open end), or at`);
      else {
        lo = v.lo === null ? null : n("lo", -20, 20);
        hi = v.hi === null ? null : n("hi", -20, 20);
        if (lo === null && hi === null) faults.push(`${at}: lo and hi cannot both be open`);
        else if (lo !== null && hi !== null && lo > hi) faults.push(`${at}: lo is above hi`);
      }
    }
    shape = { type, lo, hi, feather: n("feather", 0.1, 4, 1) };
  } else {
    if (v.at !== undefined && v.hue !== undefined) faults.push(`${at}: give hue, or at, not both`);
    if (v.at === undefined && v.hue === undefined) faults.push(`${at}: give hue (0 to 1) or at`);
    shape = { type: "color", hue: v.at === undefined ? n("hue", 0, 1, 0) : 0, width: n("width", 0.005, 0.45, 0.04),
              feather: n("feather", 0.002, 0.25, 0.04), chroma: n("chroma", 0, 1, 0.002) };
  }
  return faults.length > before ? null : { shape, mode: v.mode as Part["mode"], at: point, given: v };
}

function parts(v: unknown, at: string, faults: string[]): Part[] {
  if (!Array.isArray(v) || !v.length || v.length > MAX_PARTS) {
    faults.push(`${at} is a list of 1 to ${MAX_PARTS} parts`);
    return [];
  }
  return v.map((p, k) => part(p, `${at}[${k}]`, faults)).filter((p): p is Part => !!p);
}

// the ranges picked at a point, read from the engine; no change is made
async function sample(list: Part[], faults: string[]) {
  for (const p of list) {
    if (!p.at || (p.shape.type !== "luminance" && p.shape.type !== "color")) continue;
    try {
      const picked = sampledRange(p.shape.type, await commands.sample(p.at.x, p.at.y, null, null, null, null), p.at.half);
      const given = Object.fromEntries(["feather", "width", "chroma"].filter((k) => p.given[k] !== undefined)
        .map((k) => [k, p.given[k]]));
      p.shape = { ...picked, ...given } as Shape;
    } catch (e) {
      faults.push(`the photo could not be sampled at ${p.at.x}, ${p.at.y}: ${e instanceof Error ? e.message : e}`);
    }
  }
}

// a selection to run, the mode it will show as, and whether it starts a mask
type Selection = { p: Part; subtracted: boolean; starts: boolean };

const askOf = ({ p, subtracted, starts }: Selection): AiAsk => {
  const ai = p.ai!, inset = !subtracted, backdrop = starts && inset && takesBackdrop(ai.kind);
  if (ai.kind === "object") return { ask: "object", points: ai.points ?? [], box: ai.box ?? null, inset, backdrop };
  if (ai.kind === "face") return { ask: "face", parts: ai.parts!, points: ai.faces ?? null, inset };
  if (ai.kind === "depth") return ai.at ? { ask: "depthMap" } : { ask: "depth", range: ai.depth! };
  return { ask: "mask", kind: ai.kind, inset, backdrop };
};

const selectionFault = (e: unknown, label: string, model: string) => {
  const face = faceFault(e);
  const said = e instanceof Error ? e.message : String(e);
  if (face === "noFaceHere") return "there is no face at a point given for the face mask";
  if (face === "tooSmall") return "the faces in the photo are too small for a face mask";
  if (face === "noFace") return "no face was found in the photo";
  if (said.includes(`cannot load the '${model}' model`))
    return `the ${label} model does not load: use that tool once in Immage's Masks panel, which fetches it again`;
  return `the ${label} selection failed: ${said}`;
};

// the AI selections, run after every other check and before any change. no
// model is ever downloaded: a missing one is a fault. puts each result in its
// part's shape; true if a result has traced edges only
async function select(ctx: Ctx, list: Selection[], faults: string[]): Promise<boolean> {
  if (!list.length) return false;
  const ai = ctx.ai;
  if (!ai) { faults.push("AI selections are not available here"); return false; }
  for (const x of list) {
    if (x.p.ai!.kind === "face" && !ai.faces) {
      faults.push("face masks can be made only in the Immage window, with the assistant switched on there");
      continue;
    }
    const model = modelOf(askOf(x));
    if (await ai.installed(model)) continue;
    const label = aiLabel(x.p.ai!.kind)!;
    faults.push(x.p.ai!.kind === "face"
      ? "the face model is not set up: the user sets it up in Preferences > General > AI models, which has a license to accept"
      : `the ${label} model is not installed: use ${label} once in Immage's Masks panel, which downloads it`);
  }
  if (faults.length) return false;
  let traced = false;
  for (const x of list) {
    const p = x.p, asked = p.ai!, label = aiLabel(asked.kind)!;
    let ask = askOf(x);
    try {
      let range = asked.depth;
      if (ask.ask === "depthMap") {
        range = depthBandAt(await ai.run(ask) as Parameters<typeof depthBandAt>[0], asked.at![0], asked.at![1]);
        ask = { ask: "depth", range };
      }
      const o = outlineReply(await ai.run(ask));
      if (!o.paths.length) { faults.push(`nothing was found for ${label}`); break; }
      if (ask.ask === "depth") p.shape = depthShape(o.paths, range!, asked.feather);
      else {
        traced ||= ai.traced;
        p.shape = aiShape(o, ask.ask === "object" ? objectRecipe(asked, ask.inset, ask.backdrop)
          : ask.ask === "face" ? faceRecipe(ask.parts, ask.points, ask.inset)
          : { kind: asked.kind, inset: (ask as { inset: boolean }).inset, backdrop: (ask as { backdrop: boolean }).backdrop });
      }
    } catch (e) {
      faults.push(selectionFault(e, label, modelOf(ask)));
      break;
    }
    // a run takes seconds: stop here if the call or the photo has gone
    await ctx.step();
  }
  return traced;
}

const TRACED = "AI edges are traced outlines, harder around hair and fur; the Immage window keeps soft edges";
const shownAs = (mode: Part["mode"], inverted: boolean): "add" | "subtract" =>
  ((mode ?? "add") === "subtract") !== inverted ? "subtract" : "add";

// the component as stored: a drawn one's mode turned round on an inverted mask
function stored(p: Part, inverted: boolean, keep?: Shape): Shape {
  if (isRange(p.shape)) return p.shape;
  if (p.mode === undefined && keep && !isRange(keep)) return keep.mode ? { ...p.shape, mode: keep.mode } : p.shape;
  const shown = p.mode ?? "add";
  return { ...p.shape, mode: inverted ? flipMode(shown) : shown };
}

// one range of each kind, as darktable holds; a parametric component holds them all
function rangeFaults(was: Shape[], now: Shape[]): string[] {
  const count = (list: Shape[], type: Shape["type"]) => list.filter((p) => p.type === type).length;
  const faults: string[] = [];
  for (const type of ["luminance", "color"] as const) {
    if (count(now, type) > Math.max(1, count(was, type))) faults.push(`a mask holds one ${type} range`);
    if (count(now, "parametric") && count(now, type) > count(was, type))
      faults.push(`this mask has a parametric part, which holds its ranges: a ${type} range cannot be added`);
  }
  return faults;
}

function maskName(v: unknown, at: string, faults: string[]): string {
  const name = typeof v === "string" ? v.trim() : "";
  // "#" marks a mask's second instance of a module
  if (!name || name.length > MAX_NAME || fitMaskName(name) !== name || /[#\u0000-\u001f]/.test(name))
    faults.push(`${at} is a name of 1 to ${MAX_NAME} characters without #`);
  return name;
}

type Settings = { invert?: boolean; opacity?: number; hidden?: boolean; refine?: Partial<Refine> };

function settings(s: Session, request: Request, snapped: Obj, faults: string[]): Settings {
  const out: Settings = {};
  for (const key of ["invert", "hidden"] as const) {
    const v = request[key];
    if (v !== undefined && typeof v !== "boolean") faults.push(`${key} is true or false`);
    else if (v !== undefined) out[key] = v as boolean;
  }
  if (request.opacity !== undefined) {
    const v = num(request.opacity, 0, 100, "opacity", faults);
    out.opacity = Math.round(v);
    if (out.opacity !== v) snapped.opacity = { asked: v, applied: out.opacity };
  }
  if (request.refine !== undefined) {
    if (!plain(request.refine)) faults.push("refine is an object");
    else {
      faults.push(...unknownKeys(request.refine, REFINES.map(([name]) => name), "refine."));
      out.refine = {};
      for (const [name, field, unit, lo] of REFINES) {
        if (request.refine[name] === undefined) continue;
        const v = num(request.refine[name], lo, 100, `refine.${name}`, faults);
        const at = Math.round(v);
        if (at !== v) snapped[`refine.${name}`] = { asked: v, applied: at };
        if (field === "detail" && at !== 0 && !s.raw) faults.push("refine.detail is for RAW photos only");
        out.refine[field] = at * unit;
      }
    }
  }
  return out;
}

// the slider and choice values asked for, snapped, against the mask as it
// will stand (`base`)
function sliderValues(s: Session, asked: unknown, base: Values, snapped: Obj, faults: string[]): [string, number][] {
  if (asked === undefined) return [];
  if (!plain(asked) || !Object.keys(asked).length) {
    faults.push("values is an object of slider ids and numbers");
    return [];
  }
  const choices = new Map(MASK_MODULE_CHOICES.map((c) => [c.control, c]));
  const next = { ...base };
  const out: [string, number][] = [];
  for (const [id, v] of Object.entries(asked)) {
    const c = choices.get(id);
    if (!c) continue;
    if (!c.options.some((o) => o.value === v))
      faults.push(`${id}: ${JSON.stringify(v)} is not one of ${c.options.map((o) => `${o.value} = ${o.name}`).join(", ")}`);
    else { next[id] = v as number; out.push([id, v as number]); }
  }
  const shown = new Set(maskSliderIds(s.values.bw_mode === 1, s.values, next));
  for (const [id, v] of Object.entries(asked)) {
    if (choices.has(id)) continue;
    const c = localControlById.get(id);
    if (!c) { faults.push(`${id}: no such mask slider (list_masks with controls true shows them)`); continue; }
    if (!shown.has(id)) {
      faults.push(`${id}: this mask does not show it now (black and white photo, or another tool is chosen; list_masks with controls true)`);
      continue;
    }
    const before = faults.length, n = num(v, c.min, c.max, id, faults);
    if (faults.length > before) continue;
    const applied = Math.min(c.max, Math.max(c.min, onStep(c, n)));
    if (applied !== n) snapped[id] = { asked: n, applied };
    out.push([id, applied]);
  }
  return out;
}

const reply = (s: Session, name: string, snapped: Obj, also: string[], extra: Obj = {}) => ({
  mask: maskEntry(s, findMask(s, name)),
  ...(Object.keys(snapped).length ? { snapped_to_step: snapped } : {}),
  ...(also.length ? { also_changed: also } : {}),
  ...extra,
});

// ------------------------------------------------------------ tools

export async function addMask(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const faults = unknownKeys(request, ["parts", "name", "invert", "opacity", "refine", "values"]);
  const snapped: Obj = {};
  const asked = parts(request.parts, "parts", faults);
  const set = settings(s, request, snapped, faults);
  const given = request.name === undefined ? null : maskName(request.name, "name", faults);
  if (given && s.masks.some((m) => m.name === given)) faults.push(`a mask "${given}" already exists`);
  const entries = sliderValues(s, request.values, freshValues(), snapped, faults);
  if (!faults.length) await sample(asked, faults);
  // as the panel stores a new mask: its components as drawn, then inverted
  const build = () => asked.map((p, k) => (k === 0 && p.mode !== "subtract" ? p.shape : stored(p, false)));
  faults.push(...rangeFaults([], build()));
  if (faults.length) throw refused(faults);

  // the component that starts the mask: the first that is drawn or selected
  const leads = asked.find((p) => !isRange(p.shape));
  const traced = await select(ctx, asked.filter((p) => p.ai).map((p) => (
    { p, subtracted: shownAs(p.mode, !!set.invert) === "subtract", starts: p === leads })), faults);
  if (faults.length) throw refused(faults);
  const shapes = build();
  // a new Sky or Landscape mask starts with the refinement the panel gives it
  const starting = request.refine === undefined && leads?.ai ? aiRefine(leads.ai.kind) : null;

  const base = (asked[0].ai && aiLabel(asked[0].ai.kind)) || maskKindName(shapes[0]);
  const name = given ?? nextMaskName(s.masks, base);
  const first = given === null && name !== base && s.masks.some((m) => m.name === base) ? `${base} 1` : null;
  ctx.mutate(() => {
    s.endBaseline();
    if (first) s.renameMask(base, first);
    s.addMask(name, shapes);
    if (set.invert) s.setInvert(name, true);
    if (set.opacity !== undefined && set.opacity !== 100) s.setOpacity(name, set.opacity);
    const refine = starting ?? { ...NO_REFINE, ...set.refine };
    if (Object.values(refine).some((v) => v !== 0)) s.setRefine(name, refine);
    if (entries.length) s.setLocalMany(name, entries);
  });
  ctx.touched();
  await ctx.step();
  const also = [
    ...(first ? [`mask "${base}" renamed to "${first}"`] : []),
    ...(starting ? [`refine set as the Masks panel does for ${aiLabel(leads!.ai!.kind)}: edge_aware ${starting.feather / 2.5}`] : []),
  ];
  return reply(s, name, snapped, also, traced ? { edges: TRACED } : {});
}

export async function editMask(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const KEYS = ["mask", "rename", "invert", "opacity", "hidden", "refine", "values", "add_parts", "replace_part",
                "remove_parts", "reset_adjustments", "duplicate_as"];
  const faults = unknownKeys(request, KEYS);
  const m = listedMasks(s).find((x) => x.name === request.mask);
  if (!m) throw refused([...faults, `no mask ${JSON.stringify(request.mask)}; masks: ${quoted(listedMasks(s))}`]);
  if (!Object.keys(request).some((k) => k !== "mask")) faults.push("give something to change");
  const snapped: Obj = {};
  const set = settings(s, request, snapped, faults);
  const reset = request.reset_adjustments;
  if (reset !== undefined && typeof reset !== "boolean") faults.push("reset_adjustments is true or false");

  let rename: string | null = null, duplicate: string | null = null;
  for (const [key, keep] of [["rename", m.name], ["duplicate_as", null]] as const) {
    if (request[key] === undefined) continue;
    const to = maskName(request[key], key, faults);
    if (to && to !== keep && s.masks.some((x) => x.name === to)) faults.push(`a mask "${to}" already exists`);
    if (key === "rename") rename = to; else duplicate = to;
  }
  if (request.rename !== undefined && request.duplicate_as !== undefined)
    faults.push("rename and duplicate_as cannot be combined: duplicate_as names the copy");

  const count = m.shapes.length;
  const index = (v: unknown, at: string) => {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < count) return v;
    faults.push(`${at}: ${JSON.stringify(v) ?? "missing"} is not a part index from 0 to ${count - 1}`);
    return -1;
  };
  const removed = new Set<number>();
  if (request.remove_parts !== undefined) {
    if (!Array.isArray(request.remove_parts) || !request.remove_parts.length) faults.push("remove_parts is a list of part indexes");
    else for (const v of request.remove_parts) removed.add(index(v, "remove_parts"));
  }
  let replaced: { at: number; part: Part } | null = null;
  if (request.replace_part !== undefined) {
    const r = request.replace_part;
    if (!plain(r)) faults.push("replace_part is {index, part}");
    else {
      faults.push(...unknownKeys(r, ["index", "part"], "replace_part."));
      const at = index(r.index, "replace_part.index"), p = part(r.part, "replace_part.part", faults);
      if (at >= 0 && !EDITABLE.has(m.shapes[at].type))
        faults.push(`part ${at} is ${m.shapes[at].type}: it can be removed or kept, not replaced`);
      if (at >= 0 && removed.has(at)) faults.push(`part ${at} cannot be both replaced and removed`);
      // a gradient replaced by a gradient keeps what the call leaves out and
      // no default stands for: its bend, and darktable's soft fade
      const was = m.shapes[at];
      if (p?.shape.type === "gradient" && was?.type === "gradient")
        p.shape = { ...p.shape, ...(was.curvature && p.given.curvature === undefined ? { curvature: was.curvature } : {}),
                    ...(was.fade ? { fade: was.fade } : {}) };
      if (at >= 0 && p) replaced = { at, part: p };
    }
  }
  const added = request.add_parts === undefined ? [] : parts(request.add_parts, "add_parts", faults);

  const values = reset === true
    ? { ...neutralLocal(), ...Object.fromEntries(MASK_MODULE_CHOICES.map((c) => [c.control, m.values[c.control]])) }
    : m.values;
  const entries = sliderValues(s, request.values, values, snapped, faults);
  if (!faults.length) await sample([...(replaced ? [replaced.part] : []), ...added], faults);

  const inverted = set.invert ?? m.invert;
  // untouched components are the same objects, so they go back byte for byte
  const changedShapes = (): Shape[] => [...m.shapes
    .map((p, k) => (replaced?.at === k ? stored(replaced.part, inverted, p) : p))
    .filter((_, k) => !removed.has(k)), ...added.map((p) => stored(p, inverted))];
  let shapes = changedShapes();
  // darktable's pixel and raster masks stay with the mask that holds them
  const notCopied = duplicate ? shapes.filter(isPixel).map((p) => p.type) : [];
  if (duplicate) shapes = shapes.filter((p) => !isPixel(p));
  if (!shapes.length && !faults.length)
    faults.push(duplicate ? "the copy would have no parts" : "a mask keeps at least one part: use delete_mask");
  if (shapes.length > MAX_PARTS && shapes.length > count) faults.push(`a mask has at most ${MAX_PARTS} parts`);
  faults.push(...rangeFaults(m.shapes, shapes));
  if (faults.length) throw refused(faults);

  const selections: Selection[] = added.filter((p) => p.ai)
    .map((p) => ({ p, subtracted: p.mode === "subtract", starts: false }));
  if (replaced?.part.ai) {
    const was = m.shapes[replaced.at];
    const mode = replaced.part.mode ?? (isRange(was) ? "add" : shownAs(was.mode, inverted));
    selections.unshift({ p: replaced.part, subtracted: mode === "subtract", starts: false });
  }
  const traced = await select(ctx, selections, faults);
  if (faults.length) throw refused(faults);
  if (selections.length) shapes = changedShapes().filter((p) => !duplicate || !isPixel(p));

  const start = duplicate ? m.shapes.filter((p) => !isPixel(p)) : m.shapes;
  const reshape = canon(shapes) !== canon(start);
  const invert = inverted !== m.invert;
  const opacity = set.opacity !== undefined && set.opacity !== (m.opacity ?? 100);
  const hidden = set.hidden !== undefined && set.hidden !== !!m.hidden;
  const refine = { ...NO_REFINE, ...m.refine, ...set.refine };
  const refines = canon(refine) !== canon({ ...NO_REFINE, ...m.refine });
  const resets = reset === true && maskHasAdjustments(m);
  const writes = entries.filter(([id, v]) => (resets ? values : m.values)[id] !== v);
  const renames = rename !== null && rename !== m.name;
  const name = duplicate ?? m.name, final = renames ? rename! : name;

  let changed = false;
  // the first change of the call ends the photo's automatic baseline
  const first = () => { const was = changed; changed = true; ctx.touched(); return !was; };
  if (duplicate) {
    ctx.mutate(() => {
      if (first()) s.endBaseline();
      s.duplicateMask(m.name, name);
    });
    // the copy takes the source's modules before anything else changes them
    await ctx.step();
  }
  if (reshape || invert || opacity || hidden || refines || resets) {
    ctx.mutate(() => {
      if (first()) s.endBaseline();
      if (reshape) s.setShapes(name, shapes);
      if (invert) s.setInvert(name, inverted);
      if (opacity) s.setOpacity(name, set.opacity!);
      if (hidden) s.setHidden(name, set.hidden!);
      if (refines) s.setRefine(name, refine);
      if (resets) s.resetMaskAdjustments(name);
    });
    // a reset reaches the engine after the sliders' own edits
    if (resets) await ctx.step();
  }
  if (writes.length || renames) {
    ctx.mutate(() => {
      if (first()) s.endBaseline();
      if (writes.length) s.setLocalMany(name, writes);
      if (renames) s.renameMask(name, final);
    });
  }
  await ctx.step();
  return reply(s, final, snapped, [], {
    ...(changed ? {} : { note: "nothing to change" }),
    ...(traced ? { edges: TRACED } : {}),
    ...(notCopied.length ? { not_copied: notCopied.map((type) => `a ${type} mask of darktable's stays with "${m.name}"`) } : {}),
  });
}

export async function deleteMask(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx;
  const faults = unknownKeys(request, ["mask"]);
  if (!listedMasks(s).some((m) => m.name === request.mask)) faults.push(`no mask ${JSON.stringify(request.mask)}; masks: ${quoted(listedMasks(s))}`);
  if (faults.length) throw refused(faults);
  const name = request.mask as string;
  ctx.mutate(() => {
    s.endBaseline();
    s.deleteMask(name);
  });
  ctx.touched();
  await ctx.step();
  return { deleted: name, masks: listedMasks(s).map((m) => m.name) };
}
