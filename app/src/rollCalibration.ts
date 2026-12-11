// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Roll calibration for tethered film scanning: captures and restores all
// Negative panel conversion settings (profiles, negadoctor parameters, and
// post-conversion Adjust sliders) from a reference photo, while remaining
// compatible with earlier saved calibrations that only stored the film base.
// A calibration that also holds the reference frame's film border box, photo
// area box and crop is a reference frame: a tethered session converts every
// later shot with it (isReference).

import { FILM_BW, FILM_COLOR, fromValues, PRESETS, toValues, type NegParams, type RGB } from "./negadoctor";

export const ROLL_ADJUST_IDS = [
  "neg_temp", "neg_tint",
  "highlights", "shadows", "neg_whites",
  "contrast", "neg_dehaze", "saturation", "vibrance",
] as const;

export type RollAdjustId = (typeof ROLL_ADJUST_IDS)[number];

export type RollNegParams = Omit<NegParams, "film" | "dmin">;

export type Box = [number, number, number, number];
export type FrameCrop = { l: number; t: number; r: number; b: number };

export type RollCalibration = {
  film: number;
  dmin: RGB;
  input: number;
  working: number;
  reference: string;
  params?: RollNegParams;
  adjust?: Partial<Record<RollAdjustId, number>>;
  // the reference frame's film border and photo area, in the uncropped
  // frame the pickers show (0..1), and its crop in the crop module's terms
  border?: Box;
  area?: Box;
  crop?: FrameCrop;
};

// what a reference frame needs besides a conversion
export type ReferenceFrame = { border: Box | null; area: Box | null; crop: FrameCrop | null };

const inUnit = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

export function validBox(value: unknown): value is Box {
  return Array.isArray(value) && value.length === 4 && value.every(inUnit)
    && value[0] < value[2] && value[1] < value[3];
}

export function validCrop(value: unknown): value is FrameCrop {
  if (!value || typeof value !== "object") return false;
  const c = value as FrameCrop;
  return inUnit(c.l) && inUnit(c.t) && inUnit(c.r) && inUnit(c.b) && c.l < c.r && c.t < c.b;
}

// a crop that leaves the whole frame is no crop
export function isCropped(crop: FrameCrop | null | undefined): crop is FrameCrop {
  return validCrop(crop) && (crop.l > 1e-4 || crop.t > 1e-4 || crop.r < 1 - 1e-4 || crop.b < 1 - 1e-4);
}

function validRgb(value: unknown, min: number, max: number, strictMin = false): value is RGB {
  return Array.isArray(value) && value.length === 3
    && value.every((c) => typeof c === "number" && Number.isFinite(c) && (strictMin ? c > min : c >= min) && c <= max);
}

function validRollParams(value: unknown): value is RollNegParams {
  if (!value || typeof value !== "object") return false;
  const p = value as RollNegParams;
  return typeof p.dmax === "number" && Number.isFinite(p.dmax)
    && typeof p.offset === "number" && Number.isFinite(p.offset)
    && validRgb(p.wbLow, 0.25, 2)
    && validRgb(p.wbHigh, 0.25, 2)
    && typeof p.black === "number" && Number.isFinite(p.black)
    && typeof p.grade === "number" && Number.isFinite(p.grade)
    && typeof p.gloss === "number" && Number.isFinite(p.gloss)
    && typeof p.exposure === "number" && Number.isFinite(p.exposure) && p.exposure > 0;
}

function validRollAdjust(value: unknown): value is Partial<Record<RollAdjustId, number>> {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  for (const id of ROLL_ADJUST_IDS) {
    if (record[id] !== undefined && (typeof record[id] !== "number" || !Number.isFinite(record[id]))) {
      return false;
    }
  }
  return true;
}

export function validCalibration(value: RollCalibration | undefined): value is RollCalibration {
  return !!value && (value.film === FILM_BW || value.film === FILM_COLOR)
    && validRgb(value.dmin, 0, 1.5, true)
    && Number.isInteger(value.input) && Number.isInteger(value.working)
    && typeof value.reference === "string"
    && (value.params === undefined || validRollParams(value.params))
    && (value.adjust === undefined || validRollAdjust(value.adjust));
}

// a saved calibration as loaded: an unreadable box or crop is dropped and
// the conversion kept. undefined when the conversion itself is invalid
export function loadCalibration(value: unknown): RollCalibration | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { border, area, crop, ...rest } = value as RollCalibration;
  const calibration: RollCalibration = {
    ...rest,
    ...(validBox(border) ? { border } : {}),
    ...(validBox(area) ? { area } : {}),
    ...(validCrop(crop) ? { crop } : {}),
  };
  return validCalibration(calibration) ? calibration : undefined;
}

// a reference frame converts later shots: full settings, both boxes and a
// crop. a calibration saved before reference frames existed is not one
export function isReference(value: RollCalibration | undefined): value is RollCalibration & Required<Pick<RollCalibration, "params" | "border" | "area" | "crop">> {
  return validCalibration(value) && value.params !== undefined
    && validBox(value.border) && validBox(value.area) && isCropped(value.crop);
}

// what the open photo still lacks to become the reference frame
export function referenceMissing(values: Record<string, number>, frame: ReferenceFrame): ("border" | "area" | "crop")[] {
  const missing: ("border" | "area" | "crop")[] = [];
  if (values.neg_on !== 1 || !validBox(frame.border)) missing.push("border");
  if (!validBox(frame.area)) missing.push("area");
  if (!isCropped(frame.crop)) missing.push("crop");
  return missing;
}

// Snapshot every Negative panel conversion setting from a converted photo's
// current values. Returns null when the photo is not converted or invalid.
export function buildRollCalibration(values: Record<string, number>, reference: string,
                                     frame?: ReferenceFrame): RollCalibration | null {
  if (values.neg_on !== 1) return null;
  const f: ReferenceFrame = frame ?? { border: null, area: null, crop: null };
  const p = fromValues(values);
  const adjust: Partial<Record<RollAdjustId, number>> = {};
  for (const id of ROLL_ADJUST_IDS) {
    const v = values[id];
    if (typeof v === "number" && Number.isFinite(v)) adjust[id] = v;
  }
  const calibration: RollCalibration = {
    film: p.film,
    dmin: p.dmin,
    input: values.neg_input_profile,
    working: values.neg_working_profile,
    reference,
    params: {
      dmax: p.dmax,
      offset: p.offset,
      wbLow: p.wbLow,
      wbHigh: p.wbHigh,
      black: p.black,
      grade: p.grade,
      gloss: p.gloss,
      exposure: p.exposure,
    },
    adjust,
    ...(validBox(f.border) ? { border: [...f.border] as Box } : {}),
    ...(validBox(f.area) ? { area: [...f.area] as Box } : {}),
    ...(validCrop(f.crop) ? { crop: { l: f.crop.l, t: f.crop.t, r: f.crop.r, b: f.crop.b } } : {}),
  };
  return validCalibration(calibration) ? calibration : null;
}

// Expand a saved calibration into the control entries to apply during
// conversion. Full calibrations (with `params`) reproduce all reference
// settings directly without re-running autoArea; legacy calibrations (film
// base only) start from PRESETS[film] + dmin and let the caller sample area.
export function calibrationApplyPlan(calibration: RollCalibration): {
  negEntries: [string, number][];
  adjustEntries: [string, number][];
  hasFullParams: boolean;
} {
  const hasFullParams = calibration.params !== undefined;
  const negParams: NegParams = hasFullParams
    ? { film: calibration.film, dmin: calibration.dmin, ...calibration.params! }
    : { ...PRESETS[calibration.film], dmin: calibration.dmin };
  const adjustEntries: [string, number][] = hasFullParams
    ? ROLL_ADJUST_IDS.map((id) => {
        const v = calibration.adjust?.[id];
        return [id, typeof v === "number" && Number.isFinite(v) ? v : 0];
      })
    : [];
  return {
    negEntries: toValues(negParams),
    adjustEntries,
    hasFullParams,
  };
}
