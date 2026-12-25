// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { AGX_PROFILE_DEFAULT, PROFILE_OPTIONS } from "./manifest";
import { settings } from "./settings";

const PROFILE_KEY = "immage.newPhotosProfile";
export function loadNewPhotosProfile(): number {
  try {
    const v = Number(settings.get(PROFILE_KEY) ?? AGX_PROFILE_DEFAULT);
    return PROFILE_OPTIONS.some(([, x]) => x === v) ? v : AGX_PROFILE_DEFAULT;
  } catch { return AGX_PROFILE_DEFAULT; }
}
export function storeNewPhotosProfile(value: number): void {
  if (!PROFILE_OPTIONS.some(([, x]) => x === value)) throw new Error("Choose an available profile for new raw photos");
  settings.set(PROFILE_KEY, String(value));
}

// how a new raw's lens corrections find their data: 1 Lensfun's database
// (when it has the lens), 0 the metadata embedded in the raw
const LENS_METHOD_KEY = "immage.newPhotosLensMethod";
export const LENS_METHOD_LENSFUN = 1, LENS_METHOD_EMBEDDED = 0;
export function loadNewPhotosLensMethod(): number {
  try {
    // unset reads as Lensfun: Number(null) is 0, Embedded's value
    const v = settings.get(LENS_METHOD_KEY);
    return v !== null && Number(v) === LENS_METHOD_EMBEDDED ? LENS_METHOD_EMBEDDED : LENS_METHOD_LENSFUN;
  } catch { return LENS_METHOD_LENSFUN; }
}
export function storeNewPhotosLensMethod(value: number): void {
  settings.set(LENS_METHOD_KEY, String(value === LENS_METHOD_EMBEDDED ? LENS_METHOD_EMBEDDED : LENS_METHOD_LENSFUN));
}

// a raw shot RAW+JPEG at an aspect the camera crops to (XPAN, 16:9, 1:1)
// starts with that crop, as its JPEG shows it; on unless turned off
const JPEG_CROP_KEY = "immage.newPhotosJpegCrop";
export function loadNewPhotosJpegCrop(): boolean {
  try { return settings.get(JPEG_CROP_KEY) !== "0"; } catch { return true; }
}
export function storeNewPhotosJpegCrop(on: boolean): void {
  try { settings.set(JPEG_CROP_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}

// the crop that gives a raw its JPEG's aspect, centered as cameras crop.
// both sizes are as the files store them, before the orientation both share
// (the raw's after its own sensor crop), so a 3:4 frame from a landscape
// sensor stays tall; `swap` is the orientation's transpose, as the crop's
// fractions are in the photo's shown orientation. null when the aspects
// already match (within 1%) or a size is unknown. the ratio is darktable's
// ratio_d:ratio_n, long side first, reduced, as the crop tool stores it
export function jpegCrop(rawW: number, rawH: number, jpegW: number, jpegH: number, swap: boolean):
    { l: number; t: number; r: number; b: number; rd: number; rn: number } | null {
  if (!(rawW > 0 && rawH > 0 && jpegW > 0 && jpegH > 0)) return null;
  const raw = rawW / rawH, jpeg = jpegW / jpegH;
  if (Math.abs(jpeg / raw - 1) < 0.01) return null;
  // the share of the raw's width and height the JPEG keeps
  const w = jpeg < raw ? jpeg / raw : 1, h = jpeg < raw ? 1 : raw / jpeg;
  const [sw, sh] = swap ? [h, w] : [w, h];
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  let long = Math.round(Math.max(jpegW, jpegH)), short = Math.round(Math.min(jpegW, jpegH));
  // beyond what the ratio fields hold (manifest.ts): the nearest in 10000ths
  if (long / gcd(long, short) > 10000) { short = Math.max(1, Math.round(short * 10000 / long)); long = 10000; }
  const g = gcd(long, short);
  return { l: (1 - sw) / 2, t: (1 - sh) / 2, r: (1 + sw) / 2, b: (1 + sh) / 2, rd: long / g, rn: short / g };
}

// EV a new raw's exposure gets on an instance of its own (manifest.ts,
// exp_comp), so Exposure still starts at 0; off unless set. the amount is
// kept apart from the switch, so switching it off and on keeps it
const EXP_COMP_KEY = "immage.exposureCompNew";
const EXP_COMP_EV_KEY = "immage.exposureCompNewEv";
export const EXP_COMP_LIMIT = 3;
export function loadExposureCompEv(): number {
  try {
    const v = Number(settings.get(EXP_COMP_EV_KEY) ?? 1);
    return Number.isFinite(v) ? Math.max(-EXP_COMP_LIMIT, Math.min(EXP_COMP_LIMIT, v)) : 1;
  } catch { return 1; }
}
export function loadExposureCompOn(): boolean {
  try { return settings.get(EXP_COMP_KEY) === "1"; } catch { return false; }
}
// the EV a new raw gets, 0 when off
export function loadExposureCompNew(): number {
  return loadExposureCompOn() ? loadExposureCompEv() : 0;
}
export function storeExposureComp(on: boolean, ev: number) {
  try {
    settings.set(EXP_COMP_KEY, on ? "1" : "0");
    settings.set(EXP_COMP_EV_KEY, String(ev));
  } catch { /* not kept */ }
}

// whether a new raw has the exposure compensation dialed in on the camera
// undone (manifest.ts, exp_bias), as darktable does. off unless set: a photo
// shot at -1 EV starts darker, as the camera showed it
const UNDO_BIAS_KEY = "immage.undoCameraBiasNew";
export function loadUndoCameraBias(): boolean {
  try { return settings.get(UNDO_BIAS_KEY) === "1"; } catch { return false; }
}
export function storeUndoCameraBias(on: boolean): void {
  try { settings.set(UNDO_BIAS_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}

// Basic's Auto on a new raw, as Lightroom's "apply auto tone"; off unless set
const AUTO_TONE_KEY = "immage.autoToneNew";
export function loadAutoToneNew(): boolean {
  try { return settings.get(AUTO_TONE_KEY) === "1"; } catch { return false; }
}
// the new-photos preset on JPEGs and other non-raw photos too; off by default
const PRESET_NON_RAW_KEY = "immage.newPhotosNonRaw";
export function loadNewPhotosNonRaw(): boolean {
  try { return settings.get(PRESET_NON_RAW_KEY) === "1"; } catch { return false; }
}
export function storeNewPhotosNonRaw(on: boolean) {
  try { settings.set(PRESET_NON_RAW_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
export function storeAutoToneNew(on: boolean) {
  try { settings.set(AUTO_TONE_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
