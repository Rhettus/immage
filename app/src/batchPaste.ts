// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { isMoodMask, MOOD_X } from "./moodModel";
import { measureMood, pasteMoodValues } from "./moodMeasure";

import type { Clip } from "./CopySettings";
import { Session, instanceKey, mapOpOf } from "./session";
import { CONVERSIONS, PROFILE_MATCH, routeForNegative, TM_AGX, TM_SIGMOID, TONE_MAPPER_ALL_OPS, mapOf, modules, type Turn, type Values } from "./manifest";
import { filterValuesForPhoto, withModuleChoices } from "./pasteDefaults";
import { FACE_MODEL, FACE_MODEL_MISSING, withInstalledModel, withModel } from "./aiModel";
import { NO_REFINE, isPixel, isRange, type ObjectShape, type Backdrop, type PixelRef, type Mask, type Shape } from "./masks";
import { AREA_KINDS } from "./maskReading";
import { commands, type MetaImage, type PasteUpdate as NativePasteUpdate, type ResetOptions, type Value } from "./commands";
import { t } from "./i18n";
import { metadataFieldId, metadataFieldIncomplete, usableLensLabel } from "./library";
import { captureMillis } from "./captureTime";
import type { ModulePresetRef } from "./Presets";
import type { PresetMetadata } from "./presetMetadata";
import { SF_PACK_FIELDS, sfId } from "./spektrafilm";
import { anchored, cameraUsedAutoWB, neutralize, neutralizeNegative, whitePatch, wbConverged, NEGATIVE_WB_REFINEMENTS, WB_REFINEMENTS } from "./wb";

// a clip with Mood in it
const hasMood = (c: Clip) => MOOD_X in c.values;

export type PasteTarget = { imgid: number; path: string };
export type PasteUpdate = NativePasteUpdate & { metadataImage?: MetaImage };

export type PasteOptions = {
  lens?: { name: string; replace: boolean };
  metadata?: Omit<PresetMetadata, "lens_override">;
  modules?: ModulePresetRef[];
  rawOnly?: boolean;
};

export async function applyPresetMetadata(imgid: number, options: PasteOptions): Promise<boolean> {
  const { lens, metadata } = options;
  if (!lens && !metadata) return false;
  const { image } = await commands.meta(imgid);
  const { captureTime, ...requested } = metadata ?? {};
  const fields: Record<string, Value> = {};
  const current = { ...image.metadata, rating: image.rating, labels: image.labels, location: image.location };
  for (const [key, value] of Object.entries(requested)) {
    const id = metadataFieldId(key);
    const unreadable = id ? metadataFieldIncomplete(image, id) : false;
    const clear = value === "" || value === null || ((key === "rating" || key === "labels") && value === 0);
    // An explicit preset can replace an unreadable value. A clear cannot
    // distinguish the substituted empty value from the unreadable original.
    if (unreadable && clear) continue;
    const existing = current[key as keyof typeof current];
    if (unreadable || JSON.stringify(existing) !== JSON.stringify(value) || (key === "rating" && image.rejected))
      fields[key] = value as Value;
  }
  if (captureTime && (metadataFieldIncomplete(image, "exif.datetime")
      || captureMillis(captureTime) !== captureMillis(image.exif.datetime)))
    fields.capture_time = captureTime;
  if (lens) {
    const name = lens.name.trim().slice(0, 255);
    if (!name) throw Error(t("dialogs.presets.lensNameEmpty"));
    const present = usableLensLabel(image.metadata.lens_override) || usableLensLabel(image.exif.lens);
    const unreadable = metadataFieldIncomplete(image, "exif.lens", "metadata.lens_override");
    if ((lens.replace || (!present && !unreadable)) && image.metadata.lens_override !== name)
      fields.lens_override = name;
  }
  if (!Object.keys(fields).length) return false;
  await commands.metaSet(imgid, fields);
  return true;
}

// Deliberately do not expand RAW/JPEG partners: a paste changes exactly the
// selected versions. Remote results without a local engine id are skipped.
export function pasteTargets<T extends PasteTarget>(images: T[], selection: Set<number>, current: T | null,
                                                   remote: (image: T) => boolean) {
  const chosen = selection.size ? images.filter(i => selection.has(i.imgid)) : current ? [current] : [];
  return { targets: [...new Map(chosen.filter(i => !remote(i)).map(i => [i.imgid, i])).values()],
    skipped: chosen.filter(remote).length };
}

export function resetTargets<T extends PasteTarget & { edited: boolean }>(
  targets: T[],
  behindRaw: Set<number>,
  remote: (image: T) => boolean,
): T[] {
  return [...new Map(targets.filter(i => !remote(i) && !behindRaw.has(i.imgid) && i.edited).map(i => [i.imgid, i])).values()];
}

export function transformTargets<T extends PasteTarget>(
  targets: T[],
  behindRaw: Set<number>,
  remote: (image: T) => boolean,
): T[] {
  return [...new Map(targets.filter(i => !remote(i) && !behindRaw.has(i.imgid)).map(i => [i.imgid, i])).values()];
}

// `keep`: masks a paste leaves in place when the clip has none of that name
// (Mood's subject, which belongs to its photo); undo passes none and restores all
export function replaceMasks(s: Session, target: Mask[], keep: (name: string) => boolean = () => false) {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const m of s.masks) if (!target.some(t => t.name === m.name) && !keep(m.name)) s.deleteMask(m.name);
  for (const t of target) {
    const c = s.masks.find(m => m.name === t.name);
    if (!c) s.addMask(t.name, t.shapes);
    else if (!same(c.shapes, t.shapes)) s.setShapes(t.name, t.shapes);
    if ((c?.invert ?? false) !== t.invert) s.setInvert(t.name, t.invert);
    if ((c?.opacity ?? 100) !== (t.opacity ?? 100)) s.setOpacity(t.name, t.opacity ?? 100);
    if (!!c?.hidden !== !!t.hidden) s.setHidden(t.name, !!t.hidden);
    if (!same(c?.refine ?? NO_REFINE, t.refine ?? NO_REFINE)) s.setRefine(t.name, t.refine ?? NO_REFINE);
    for (const id of new Set([...Object.keys(c?.values ?? {}), ...Object.keys(t.values)]))
      if ((c?.values[id] ?? 0) !== (t.values[id] ?? 0)) s.setLocal(t.name, id, t.values[id] ?? 0);
    s.setMaskModuleFlags(t.name, t.disabledModules ?? [], t.enabledModules ?? []);
    if (t.moduleStates) s.setMaskStates(t.name, t.moduleStates, t.moduleEdits);
    if (!same(c?.customHsl ?? [], t.customHsl ?? [])) s.setCustomHsl(structuredClone(t.customHsl ?? []), t.name);
  }
}

// A film simulation and a negative's conversion replace each other: values that turn one on turn off the
// other the photo has, with the modules it chose, as the panels do. Values that name the other are left as they are.
export function oneConversion(s: Pick<Session, "values" | "neutral">, values: Values): Values {
  const on = CONVERSIONS.find((v) => values[v.flag] === 1 && s.values[v.flag] !== 1);
  const old = on && CONVERSIONS.find((v) => v !== on && s.values[v.flag] === 1 && !(v.flag in values));
  if (!on || !old) return values;
  return { ...values, [old.flag]: 0, ...Object.fromEntries(Object.keys(old.choices).map((id) => [id, s.neutral[id]])), ...on.choices };
}

// Both single-image paste and batches use the same mappings and special cases.
export function applyClip(s: Session, c: Clip, reapplyLook = false) {
  if (c.look?.name && !c.look.path && (reapplyLook || c.look.name !== s.look))
    throw Error(`the look "${c.look.name}" is unavailable; restore its style file before pasting`);
  s.endBaseline();
  // a negative's conversion or a film simulation, pasted onto a photo
  // without it, turns off the modules it replaces that no slider covers
  const values = routeForNegative(oneConversion(s, withModuleChoices(filterValuesForPhoto(c.values, s.toneMappable, s.lensEmbedded), s.values)),
                                  s.values.neg_on === 1);
  const converts = CONVERSIONS.filter((v) => values[v.flag] === 1 && s.values[v.flag] !== 1);
  if (values.tm_mode === TM_AGX || values.tm_mode === TM_SIGMOID) {
    s.disableOtherToneMappers({ op: values.tm_mode === TM_AGX ? "agx" : "sigmoid", priority: 0 });
  }
  if (values.profile !== undefined && values.tm_mode === TM_AGX) s.replaceAgxLook();
  s.setMany(Object.entries(values), false, undefined,
    SF_PACK_FIELDS.every((field) => sfId(field) in values));
  if (converts.length) {
    const done = new Set<string>();
    for (const h of s.history) {
      const key = instanceKey(h), op = mapOpOf(h);
      if (done.has(key) || h.priority == null || h.masked) continue;
      if (!converts.some((v) => v.unmapped.has(h.op) || (v.off.has(op) && s.isForeign(op)))) continue;
      done.add(key);
      if (s.moduleStates.get(key)?.enabled ?? h.enabled) s.setModuleState(h, { enabled: false });
    }
  }
  if (c.look) {
    if (c.look.name !== s.look || reapplyLook && c.look.name !== null) s.setLook(c.look.path, c.look.name);
    if (c.look.amount !== s.lookAmount) s.setLookAmount(c.look.amount);
  }
  if (c.customHsl !== undefined && JSON.stringify(c.customHsl) !== JSON.stringify(s.customHsl)) {
    s.setCustomHsl(structuredClone(c.customHsl), null);
  }
  if (c.masks) replaceMasks(s, c.masks, isMoodMask);
}

// Recipes are required: a mask name is user-editable and cannot identify its AI tool.
export function validateAiPaste(c: Clip) {
  for (const m of c.masks ?? []) for (const shape of m.shapes)
    if (shape.type === "object" && !shape.depth && !shape.ai)
      throw Error(`mask "${m.name}" has no saved AI selection; recreate it on the source photo before copying`);
}

// the clip without the shapes of areas a photo lacks. a mask that added one
// goes unless another area still adds to it: brush strokes left alone were
// drawn beside that area, and mean little without it
// a whole-frame shape, for a mask that covers the whole photo once its
// missing area is gone: radii are shares of the width, so 2 reaches every
// corner of photos up to nearly 4:1
const WHOLE_FRAME: Shape = { type: "ellipse", x: 0.5, y: 0.5, rx: 2, ry: 2, angle: 0, feather: 0 };

// the clip without the shapes of the areas each photo lacks, as if they
// covered nothing there (maskAt's sums): a mask is the same mask without
// them, except that a missing first subtract made the mask start whole.
// a mask whose area was the point, an added area with no other area added,
// is left out; so is one that would cover nothing, or that only an engine
// mask of nothing could keep (inverted, with ranges)
export function withoutAbsent(c: Clip, absent: Map<Mask, Set<number>>): Clip {
  const masks = (c.masks ?? []).flatMap((m): Mask[] => {
    const gone = absent.get(m);
    if (!gone) return [m];
    const drawn = (s: Shape) => !isRange(s) && !isPixel(s);
    // what the mask is at each step: nothing, everything, or shaped
    let at: "none" | "whole" | "shaped" = m.shapes.find(drawn)?.mode === "subtract" ? "whole" : "none";
    let areaGone = false;
    const keep = new Set<number>();
    for (const [i, s] of m.shapes.entries()) {
      if (!drawn(s)) { keep.add(i); continue; }
      const sub = s.mode === "subtract";
      if (gone.has(i)) { if (!sub && at !== "whole") areaGone = true; continue; }
      // an add over everything, or a subtract from nothing, does nothing
      if (sub ? at === "none" : at === "whole") continue;
      keep.add(i);
      at = "shaped";
    }
    const shapes = m.shapes.filter((_, i) => keep.has(i));
    const areas = shapes.some((s) => s.type === "object" && s.mode !== "subtract");
    if (!m.invert && areaGone && !areas) return [];
    if (at === "shaped") return [{ ...m, shapes }];
    // nothing drawn is left: the mask is everything or nothing
    const ranged = shapes.some(isRange);
    if (at === "whole") return ranged ? [{ ...m, shapes }] : m.invert ? [] : [{ ...m, shapes: [WHOLE_FRAME] }];
    return m.invert && !ranged ? [{ ...m, invert: false, shapes: [...shapes, WHOLE_FRAME] }] : [];
  });
  return { ...c, masks };
}

// a one-click area (Sky, Subject, ...): on a photo without it the shape is
// left out, and its mask when nothing else adds to it, rather than failing the
// whole paste. a face, a selected object or a depth range still fails it
const isArea = (r: ObjectShape["ai"]) => !!r && !r.points?.length && !r.box && (r.kind in AREA_KINDS || r.kind === "background");

// `skipped` gets the names of the masks left out for want of their area
export async function recalculateAiMasks(c: Clip, skipped?: string[]): Promise<Clip> {
  validateAiPaste(c);
  const result = structuredClone(c);
  // the shapes of areas this photo lacks
  const absent = new Map<Mask, Set<number>>();
  for (const m of result.masks ?? []) for (const [i, shape] of m.shapes.entries()) {
    if (shape.type !== "object") continue;
    const recipe = shape.ai;
    const kind = shape.depth ? "depth" : recipe!.kind;
    const model = kind === "depth" ? "mask-depth-da2-small" : kind === "object" ? "mask-object-sam21-small"
      : kind === "face" ? FACE_MODEL
      : kind === "subject" || kind === "background" ? "mask-subject-birefnet-lite" : "mask-scene-segformer-b2";
    try {
      // a face mask takes the same parts of every face of this photo: the
      // faces its source picked are not this photo's
      const select = () => kind === "depth" ? commands.aiMask(kind, shape.depth!, null, null, null)
        : kind === "object"
          ? commands.aiObject(recipe!.points ?? [], recipe!.box ?? null, recipe!.inset, recipe!.backdrop, true)
          : kind === "face" ? commands.aiFace(recipe!.parts ?? [], null, recipe!.inset, true)
          : commands.aiMask(kind, null, recipe!.inset, recipe!.backdrop, true);
      // its model downloads only from Preferences
      const reply = await (kind === "face" ? withInstalledModel(model, FACE_MODEL_MISSING, select) : withModel(model, select)) as ObjectShape["paths"]
        | { paths: ObjectShape["paths"]; backdrop: Backdrop | null; pixels?: PixelRef | null };
      const paths = Array.isArray(reply) ? reply : reply.paths;
      if (!paths.length && kind !== "depth" && isArea(recipe)) {
        absent.set(m, (absent.get(m) ?? new Set()).add(i));
        continue;
      }
      if (!paths.length) throw Error("nothing found");
      // the source photo's stored pixels stay with it. the engine stored this
      // photo's own (its `.dtdata`, written while the target is open), with
      // the backdrop it found there, if any
      const { backdrop: oldBackdrop, pixels: _pixels, missing: _missing, ...rest } = shape;
      if (kind === "face" && rest.ai) rest.ai = { ...rest.ai, points: undefined };
      const backdrop = Array.isArray(reply) ? null : reply.backdrop;
      const pixels = Array.isArray(reply) ? null : reply.pixels;
      if (_pixels !== undefined || pixels) delete rest.feather;
      // a pixel source's feather is the blur its owner chose, kept; a traced
      // source's is a path border, which a pixel mask does not take
      m.shapes[i] = { ...rest, paths, ...(backdrop && { backdrop: { ...backdrop, off: oldBackdrop?.off } }),
        ...(pixels && { pixels, feather: _pixels !== undefined ? shape.feather ?? 0 : 0 }) };
    } catch (e) {
      const face = kind === "face" ? String(e) : "";
      const said = face.includes(FACE_MODEL_MISSING) ? t("app.status.faceModelMissing")
        : face.includes("face-too-small") ? t("app.status.faceTooSmall") : face.includes("no-face") ? t("app.status.noFace") : e;
      throw Error(`AI mask "${m.name}": ${said}`);
    }
  }
  if (!absent.size) return result;
  const kept = withoutAbsent(result, absent);
  skipped?.push(...(result.masks ?? []).filter((m) => !kept.masks!.some((k) => k.name === m.name)).map((m) => m.name));
  return kept;
}

// Analyze the destination before applying the clip. Temporary previews let
// refinements use the new balance without saving intermediate edits.
async function estimatePasteWB(s: Session) {
  if (s.values.bw_mode === 1 || s.values.neg_on === 1) return null;
  const { image } = await commands.meta(s.imgid);
  const anchor = cameraUsedAutoWB(image.exif?.white_balance)
    ? { temp: s.neutral.temp, tint: s.neutral.tint } : null;
  let current = { temp: s.values.temp, tint: s.values.tint };
  for (let round = 0; ; round++) {
    const frame = await s.preview(640, round ? current : {});
    const rgb = whitePatch(frame.pixels, frame.width, frame.height);
    const next = rgb && neutralize(current, rgb);
    if (!next && round === 0) return null;
    if (!next || wbConverged(current, next) || round >= WB_REFINEMENTS)
      return anchor ? anchored(anchor, next ?? current) : round ? current : null;
    current = next;
  }
}

// A converted negative's Auto, measured on the pasted, cropped result: its
// frame holds the sprocket holes and film border, bare light that Auto would
// balance to, until it is cropped. An uncropped photo is left alone.
async function estimatePasteNegativeWB(s: Session): Promise<{ neg_temp: number; neg_tint: number } | null | "uncropped"> {
  if (s.uncropped()) return "uncropped";
  let current = { temp: s.values.neg_temp, tint: s.values.neg_tint };
  for (let round = 0; ; round++) {
    const frame = await s.preview(640, round ? { neg_temp: current.temp, neg_tint: current.tint } : {});
    const rgb = whitePatch(frame.pixels, frame.width, frame.height);
    const next = rgb && neutralizeNegative(current, rgb);
    if (!next) return round ? { neg_temp: current.temp, neg_tint: current.tint } : null;
    if (Math.abs(next.temp - current.temp) <= 1 && Math.abs(next.tint - current.tint) <= 1 || round >= NEGATIVE_WB_REFINEMENTS)
      return round ? { neg_temp: current.temp, neg_tint: current.tint } : null;
    current = next;
  }
}

export async function restorePaste(token: number, action: "undo" | "redo" | "abort") {
  const r = await commands.pasteBatch(action, token, null);
  return r.updates ?? [];
}

export async function rollbackBatch(token: number, e: unknown, saved: (update: PasteUpdate) => void) {
  try {
    const updates = await restorePaste(token, "abort");
    updates.forEach(saved);
    const failures = updates.filter(i => i.error);
    if (failures.length) return { token, error: `${e}; recovery failed for ${failures.length} photo(s). Undo retries recovery.`, recovery: true };
    await commands.pasteBatch("release", token, null);
    return { token: null, error: `${e}; batch rolled back`, recovery: false };
  } catch (recovery) {
    return { token, error: `${e}; recovery failed: ${recovery}. Undo retries recovery.`, recovery: true };
  }
}

// What a paste needs of a photo already edited beyond its history: an open
// for the edit alone skips the raw decode and the pipe, the costliest steps
// (session.c, _open_edit_only). Masks, Advanced instances and a conversion
// need the pipe (masks.c maps shapes through it; module_state); "decoded"
// is every other map, written exactly as with the pipe while the engine
// holds the record of an earlier decode; "any" the maps whose defaults read
// nothing the decode provides, which the library's record alone serves.
// verify/batch-paste.test.mjs compares the saved edits of both opens.
const RAW_RECORD = new Set(["temperature", "channelmixerrgb", "channelmixerrgb#bw", "channelmixerrgb#negative", "colorin", "demosaic",
  "hotpixels", "cacorrectrgb", "denoiseprofile", "denoiseprofile#color", "aidenoise", "highlights", "rawprepare", "vignette", "negadoctor",
  "crop", "ashift", "lens", "flip"]);
// a control a raw-record map shares (B&W's bw_mode, with HSL's colorequal)
const RAW_RECORD_CONTROLS = new Set(modules.filter(m => RAW_RECORD.has(m.op)).flatMap(m => m.controls));
// the photo's custom colors, by the name of their instances (masks.c, _HSL_PREFIX): for a session without the pipe
const hasCustomColors = (s: Session) => s.history.some((h) => (h.label ?? "").startsWith("immage hsl "));
export function editOnlyMode(c: Clip): "decoded" | "any" | null {
  // auto white balance measures each photo through a preview (estimatePasteWB)
  if (c.masks || c.customHsl?.length || c.advanced?.length || c.agx || c.autoWB) return null;
  // Match Camera fits each photo, from the RAW
  if (c.values.profile === PROFILE_MATCH) return null;
  // Mood measures each photo it lands on (pasteMoodValues)
  if (hasMood(c)) return null;
  if (CONVERSIONS.some(v => c.values[v.flag] === 1)) return null;
  const ids = Object.keys(c.values);
  return ids.every(id => !RAW_RECORD_CONTROLS.has(id) && !RAW_RECORD.has(mapOf.get(id)?.op ?? "")) ? "any" : "decoded";
}

// The caller must quiesce the viewer session, block editing/navigation, and
// reopen it in finally. A failed batch rolls back all targets; failed recovery
// writes retain their snapshots so Undo can retry instead of discarding edits.
// Each target is opened once: a new photo takes `prepare`'s defaults in the
// same session, saved as its baseline, and its undo point is taken again
// after them ("rebase"). A new photo always has its raw decoded: rawspeed
// measures many raws' black levels from their masked pixels
// (imageio_rawspeed.cc, calculateBlackAreas), and its first history records
// them. Decoding the next targets ahead on the prefetch threads gained
// nothing measurable: the loop reached each photo before its decode was done.
export async function runPaste(targets: PasteTarget[], clip: Clip,
                               progress: (done: number, total: number) => void,
                               saved: (update: PasteUpdate) => void,
                               prepare?: (s: Session, path: string) => Promise<void>,
                               options: PasteOptions = {}) {
  const c = structuredClone(clip);
  validateAiPaste(c);
  const modulePresets = options.modules ?? [];
  const editOnly = modulePresets.length ? null : editOnlyMode(c);
  // photos Auto white balance left alone because they are uncropped negatives
  let unbalanced = 0;
  // masks left out of photos that lack their area
  const maskSkips: { path: string; masks: string[] }[] = [];
  // and those with no camera JPEG for Match Camera
  let unmatched = 0;
  const hasMetadata = !!(options.lens || options.metadata);
  const metadataOnly = hasMetadata && !modulePresets.length && !Object.keys(c.values).length && !c.masks?.length
    && !c.advanced?.length && c.customHsl === undefined && !c.look && !c.autoWB;
  const action = metadataOnly ? "begin-metadata-only" : hasMetadata ? "begin-metadata" : "begin";
  const { token } = await commands.pasteBatch(action, null, targets.map(i => i.imgid));
  if (token == null) throw Error("the engine gave no paste token");
  try {
    for (const [n, target] of targets.entries()) {
      progress(n, targets.length);
      let failure: string | null = null;
      let metadataChanged = false;
      if (metadataOnly) {
        metadataChanged = await applyPresetMetadata(target.imgid, options);
        const { image } = await commands.meta(target.imgid);
        saved({ imgid: image.imgid, edited: image.edited, error: null, ...(metadataChanged ? { metadata_changed: true, metadataImage: image } : {}) });
        continue;
      }
      const openTarget = (mode: typeof editOnly) => Session.open(target.path, target.imgid, () => ({ width: 1, height: 1 }),
        () => {}, e => { failure ??= e; }, true, mode);
      let s = await openTarget(editOnly);
      // clearing custom colors needs them read, which only the pipe does (session.ts)
      if (s.pipeless && c.customHsl !== undefined && hasCustomColors(s)) {
        await s.close();
        s = await openTarget(null);
      }
      try {
        if (options.rawOnly && !s.raw) {
          await s.close();
          metadataChanged = await applyPresetMetadata(target.imgid, options);
          const { image } = await commands.meta(target.imgid);
          saved({ imgid: image.imgid, edited: image.edited, error: null, ...(metadataChanged ? { metadata_changed: true, metadataImage: image } : {}) });
          continue;
        }
        if (prepare && !s.wasEdited) {
          await prepare(s, target.path);
          if (failure) throw Error(failure);
          await commands.pasteBatch("rebase", token, [s.imgid]);
        }
        metadataChanged = await applyPresetMetadata(target.imgid, options);
        // a negative is measured after the paste, on its converted and cropped
        // frame; a positive is measured ahead of it
        const negative = (c.values.neg_on ?? s.values.neg_on) === 1;
        const wb = c.autoWB && !negative ? await estimatePasteWB(s) : null;
        let matched = true;
        let values = wb ? { ...c.values, ...wb } : c.values;
        if (values.profile === PROFILE_MATCH) values = await s.withCameraMatch(values, () => { matched = false; });
        if (!matched) unmatched++;
        else if (c.agxRange) values = { ...values, agx_black: values.agx_black + c.agxRange[0], agx_white: values.agx_white + c.agxRange[1] };
        applyClip(s, { ...c, values, masks: undefined }, true);
        await s.settled();
        if (failure) throw Error(failure);
        // a negative or a film simulation on the target keeps AgX off
        if (c.agx && matched && s.toneMappable && !CONVERSIONS.some(v => s.values[v.flag] === 1 && v.off.has("agx"))) {
          s.setFields("agx", 0, c.agx);
          await s.settled();
          if (failure) throw Error(failure);
        }
        if (c.autoWB && negative && s.values.neg_on === 1) {
          const nwb = await estimatePasteNegativeWB(s);
          if (nwb === "uncropped") unbalanced++;
          else if (nwb) { s.setMany(Object.entries(nwb)); await s.settled(); }
          if (failure) throw Error(failure);
        }
        // Mood: the photo measured under the rest of the paste, with Mood itself neutral
        if (hasMood(c)) {
          const m = await measureMood(s, false);
          if (!m) throw Error(`${target.path}: could not measure the photo for Mood`);
          s.setMany(pasteMoodValues(c.values, m));
          await s.settled();
          if (failure) throw Error(failure);
        }
        const left: string[] = [];
        const calculated = await recalculateAiMasks(c, left).catch(e => { throw Error(`${target.path}: ${e}`); });
        if (left.length) maskSkips.push({ path: target.path, masks: left });
        if (calculated.masks) replaceMasks(s, calculated.masks, isMoodMask);
        if (c.advanced) {
          const filtered = s.toneMappable ? c.advanced : c.advanced.filter((a) => !TONE_MAPPER_ALL_OPS.has(a.op));
          const pastedTm = filtered.find((a) => TONE_MAPPER_ALL_OPS.has(a.op) && a.state.enabled);
          if (pastedTm) s.disableOtherToneMappers({ op: pastedTm.op, priority: pastedTm.priority });
          if (filtered.length) await s.pasteAdvanced(filtered);
        }
        for (const module of modulePresets) {
          const presets = await s.loadPresets(module.op, 0);
          const match = presets.some((preset) => preset.name === module.name
            && preset.version === module.version && preset.applicable);
          const toneMapper = TONE_MAPPER_ALL_OPS.has(module.op);
          if (!match || (toneMapper && !s.toneMappable))
            throw Error(t("editingPresets.incompatible", { preset: module.name, name: target.path }));
          const instance = { op: module.op, priority: 0 };
          s.applyPreset(module.op, 0, module.name);
          await s.settled();
          if (failure) throw Error(failure);
          if (toneMapper && s.moduleStates.get(`${module.op}#0`)?.enabled) {
            s.disableOtherToneMappers(instance);
            await s.settled();
            if (failure) throw Error(failure);
          }
        }
      }
      finally { await s.settled(); }
      if (failure) throw Error(failure);
      await s.close();
      if (failure) throw Error(failure);
      // close() only writes when changed. Reading the metadata covers no-op pastes too.
      const r = await commands.meta(s.imgid);
      saved({ imgid: s.imgid, edited: r.image.edited, error: null, ...(metadataChanged ? { metadata_changed: true, metadataImage: r.image } : {}) });
    }
    await commands.pasteBatch("commit", token, null);
    progress(targets.length, targets.length);
    return { token, error: null as string | null, recovery: false, unbalanced, unmatched, maskSkips };
  } catch (e) {
    return rollbackBatch(token, e, saved);
  }
}

// Discards saved history for each target in a pasteBatch transaction without
// running preparePastePhoto, leaving targets genuinely unedited until reopened.
// `kept` counts the sidecars that were to be deleted but belong to virtual
// copies. The batch records metadata, which a reset can take along.
export async function runReset(
  targets: PasteTarget[],
  progress: (done: number, total: number) => void,
  saved: (update: PasteUpdate) => void,
  options: (target: PasteTarget) => Promise<ResetOptions>,
) {
  const { token } = await commands.pasteBatch("begin-reset", null, targets.map(i => i.imgid));
  if (token == null) throw Error("the engine gave no paste token");
  let kept = 0;
  try {
    for (const [n, target] of targets.entries()) {
      progress(n, targets.length);
      const { sidecar_kept, ...r } = await commands.historyDiscard(target.imgid, token, await options(target));
      if (sidecar_kept) kept++;
      saved({ imgid: target.imgid, error: null, ...r });
    }
    await commands.pasteBatch("commit", token, null);
    progress(targets.length, targets.length);
    return { token, error: null as string | null, recovery: false, kept };
  } catch (e) {
    return { ...await rollbackBatch(token, e, saved), kept: 0 };
  }
}

export async function runTransform(
  targets: PasteTarget[],
  how: Turn,
  progress: (done: number, total: number) => void,
  saved: (update: PasteUpdate) => void,
  prepare?: (s: Session, path: string) => Promise<void>,
) {
  const { token } = await commands.pasteBatch("begin", null, targets.map(i => i.imgid));
  if (token == null) throw Error("the engine gave no paste token");
  try {
    for (const [n, target] of targets.entries()) {
      progress(n, targets.length);
      let failure: string | null = null;
      const s = await Session.open(target.path, target.imgid, () => ({ width: 1, height: 1 }),
        () => {}, e => { failure ??= e; }, true, "decoded");
      try {
        if (prepare && !s.wasEdited) {
          await prepare(s, target.path);
          if (failure) throw Error(failure);
          await commands.pasteBatch("rebase", token, [s.imgid]);
        }
        s.endBaseline();
        const entries = s.turned(how);
        if (entries.length) s.setMany(entries);
      }
      finally { await s.settled(); }
      if (failure) throw Error(failure);
      await s.close();
      if (failure) throw Error(failure);
      const r = await commands.meta(s.imgid);
      saved({ imgid: s.imgid, edited: r.image.edited, error: null });
    }
    await commands.pasteBatch("commit", token, null);
    progress(targets.length, targets.length);
    return { token, error: null as string | null, recovery: false };
  } catch (e) {
    return rollbackBatch(token, e, saved);
  }
}
