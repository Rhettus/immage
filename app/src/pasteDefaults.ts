// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { inPlaceAllowed, withoutInPlace } from "./denoiseMode";
import { commands } from "./commands";
import type { CustomHslColor } from "./bindings";
import type { Session } from "./session";
import { agxRuns, cameraRange, controlById, isColorBalanceProfile, MODULE_CHOICES, preferredChoice, PROFILE_MATCH, profileSelection, TM_AGX, type Values } from "./manifest";
import { AUTO_TONE_IDS, autoExposure, autoTone } from "./autoTone";
import { lookCentered, lookHeld } from "./lookPadModel";
import { DEFAULT_TRANSITION, parseZones } from "./zones";
import { presetValues, type Preset } from "./Presets";
import { loadAutoToneNew, loadExposureCompNew, loadNewPhotosLensMethod, loadNewPhotosNonRaw, loadNewPhotosProfile, jpegCrop, loadUndoCameraBias } from "./profileDefault";

export type PasteDefaults = {
  profile: number; compensation: number; undoBias?: boolean; auto: boolean; lensMethod?: number;
  // crop a raw like the camera JPEG beside it
  jpegCrop?: boolean;
  preset: { values: Values; customHsl?: CustomHslColor[]; rawOnly?: boolean; nonRaw?: boolean } | null;
};
// what Preferences gives a new photo, with `preset` its new-photos preset;
// the app's paste and the command line both start a photo from it
export function newPhotoDefaults(preset: Preset | undefined): PasteDefaults {
  return { profile: loadNewPhotosProfile(), lensMethod: loadNewPhotosLensMethod(), compensation: loadExposureCompNew(), undoBias: loadUndoCameraBias(), auto: loadAutoToneNew(),
    // AI Denoise in place goes on no photo by itself while it is not allowed (denoiseMode.ts)
    preset: preset ? { values: inPlaceAllowed() ? presetValues(preset) : withoutInPlace({ values: presetValues(preset) }).values, customHsl: preset.customHsl, rawOnly: preset.rawOnly, nonRaw: loadNewPhotosNonRaw() } : null };
}

// Controls that only apply to a scene-referred tone mapper (AgX/Sigmoid)
const TM_ONLY_IDS = new Set(["tm_mode", "agx_black", "agx_white", "whites_brilliance", "exp_bias"]);

// Strip tone-mapper-only controls and AgX profiles when targeting a display-referred
// (already tone-mapped) photo so presets and paste never enable a tone mapper on LDR files,
// and fall back from Embedded metadata to Lensfun when the photo has no embedded data.
// The camera's exposure bias is left as such a photo has it: its file has the bias in it.
export function filterValuesForPhoto(values: Values, toneMappable: boolean, lensEmbedded = true): Values {
  if (toneMappable && (lensEmbedded || values.lens_method !== 0)) return values;
  const out: Values = {};
  for (const [id, v] of Object.entries(values)) {
    if (!toneMappable && (TM_ONLY_IDS.has(id) || (id === "profile" && v !== 0 && !isColorBalanceProfile(v))))
      continue;
    out[id] = id === "lens_method" && v === 0 && !lensEmbedded ? 1 : v;
  }
  return out;
}

// a preset carries no module choices (presetValues), so a value written for
// one of a tool's modules did nothing on a photo whose tool runs on another:
// the built-in presets' Clarity (local contrast) under the preferred
// contrast & texture, or a preset saved with contrast & texture's details on
// a photo set to local contrast. when the values move the own controls of
// exactly one of a tool's modules, the photo's tool switches to it, as
// picking it in the module menu does; applying the preset replaces that
// tool's setting anyway. values that name the choice (a Copy Settings clip)
// are left as they are
export function withModuleChoices(values: Values, current: Values): Values {
  let out = values;
  for (const c of MODULE_CHOICES) {
    if (c.control in values) continue;
    const moved = c.options.filter((o) =>
      o.controls.some((id) => id in values && values[id] !== (controlById.get(id)?.neutral ?? 0)));
    if (moved.length !== 1 || (current[c.control] ?? preferredChoice(c)) === moved[0].value) continue;
    if (out === values) out = { ...values };
    out[c.control] = moved[0].value;
  }
  return out;
}

// the new-photos preset is a raw's starting point. a JPEG, TIFF or other
// rendered file gets it only when Preferences' Also apply to JPEGs is on,
// and then without what needs a raw (the controls marked rawOnly), what
// the camera did already (Lens Corrections), or AgX-only controls/profiles.
// null: nothing to apply
const LENS_IDS = new Set(["lens_profile", "lens_ca", "lens_pick", "lens_method"]);
export function newPhotoPresetValues(values: Values, raw: boolean, nonRaw: boolean,
                                     toneMappable = raw): Values | null {
  if (raw) return values;
  if (!nonRaw) return null;
  const base = filterValuesForPhoto(values, toneMappable);
  return Object.fromEntries(Object.entries(base)
    .filter(([id]) => !LENS_IDS.has(id) && !controlById.get(id)?.rawOnly));
}

// Preferences' lens correction method for a new raw whose lens corrections
// are on, written so the engine renders it. Lensfun is left to darktable's
// default when the database has no lens for the photo, and Embedded metadata
// falls back to Lensfun when the raw carries no embedded correction data.
// null: nothing to set
export function newPhotoLensMethod(s: Session, method: number | undefined): number | null {
  if (method === undefined) return null;
  if (!s.raw || s.values.lens_profile !== 1) return null;
  // a raw without embedded data renders Lensfun by default; only override if a
  // preset forced another method
  if (!s.lensEmbedded) return s.values.lens_method === 1 ? null : 1;
  if (method === 1 && !s.lensfunKnown) return null;
  return method;
}

// a new raw's crop at the aspect of its camera JPEG, whose size is `size`; null: none
export function jpegCropValues(s: Session, size: [number, number] | null): Values | null {
  const fit = size && jpegCrop(s.context.sensorWidth, s.context.sensorHeight, size[0], size[1], (s.context.orientation & 4) !== 0);
  return fit && { crop_l: fit.l, crop_t: fit.t, crop_r: fit.r, crop_b: fit.b, crop_rd: fit.rd, crop_rn: fit.rn };
}

// Establish the same new-photo baseline as opening it in the viewer. A batch
// calls it in the paste's own session, then takes the photo's undo snapshot
// again (runPaste). Never change an existing saved edit.
export async function preparePastePhoto(s: Session, defaults: PasteDefaults, path?: string) {
  if (s.wasEdited) return;
  const values: Values = s.toneMappable ? { tm_mode: TM_AGX } : {};
  // darktable undoes the camera's exposure bias on a new raw; Immage keeps it
  if (!defaults.undoBias && s.values.exp_bias) values.exp_bias = 0;
  if (s.raw) {
    if (defaults.compensation) values.exp_comp = defaults.compensation;
    values.capture = 1;
  }
  const preset = defaults.preset && (s.raw || !defaults.preset.rawOnly)
    ? newPhotoPresetValues(defaults.preset.values, s.raw, !!defaults.preset.nonRaw, s.toneMappable) : null;
  if (preset) Object.assign(values, withModuleChoices(preset, s.values));
  // Preferences' profile wins over a preset's, AgX Default (0) included
  // the camera's JPEG is matched from the exposure the photo starts with
  if (s.toneMappable && defaults.profile === PROFILE_MATCH) { s.setMany(Object.entries(values)); await s.settled(); }
  if (s.toneMappable && (defaults.profile || values.profile !== undefined))
    Object.assign(values, await s.withCameraMatch(profileSelection(defaults.profile, s.toneMappable)));
  if (Object.keys(values).length) {
    s.setMany(Object.entries(values));
    await s.settled();
  }
  if (defaults.preset?.customHsl?.length && (s.raw || !defaults.preset.rawOnly) && (s.raw || defaults.preset.nonRaw)) {
    s.setCustomHsl(structuredClone(defaults.preset.customHsl), null);
    await s.settled();
  }
  const lens = newPhotoLensMethod(s, defaults.lensMethod);
  if (lens !== null) { s.setMany([["lens_method", lens]]); await s.settled(); }
  if (s.raw && defaults.jpegCrop && path) {
    const crop = jpegCropValues(s, await commands.pairedJpegSize(path).catch(() => null));
    if (crop) { s.setMany(Object.entries(crop)); await s.settled(); }
  }
  if (s.raw && defaults.auto) {
    // without the Look pad, as App's Auto; its position goes back at the end
    const look = lookHeld(s.values);
    s.setMany([...AUTO_TONE_IDS.map((id) => [id, 0] as [string, number]), ...lookCentered(look)]);
    await s.settled();
    const zones = parseZones(await commands.zones(320, 320, DEFAULT_TRANSITION, "after"));
    const { exposure, ...key } = autoExposure(s.values.exposure, zones);
    const camera = cameraRange(s.values);
    s.setMany([["exposure", exposure - (camera?.shift ?? 0)], ...(camera?.range ?? [])]);
    await s.settled();
    if (agxRuns(s.values) && !camera) {
      const range = await commands.agxAuto();
      s.setMany([["agx_black", range.black_ev], ["agx_white", range.white_ev]]);
      await s.settled();
    }
    const frame = await s.preview(320, {});
    const tone = autoTone(frame.pixels, frame.width, frame.height, key);
    s.setMany([...(tone ? Object.entries(tone) : []), ...look]);
  }
  // Keep baseline=true until this writes the defaults as the unedited state.
  // Not close(): the paste goes on in this session.
  await s.flush(false);
}
