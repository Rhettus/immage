// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Export dialog's settings, and its presets as Lightroom keeps them:
// named sets of settings in a list. a preset stores only the settings it
// was saved with and is read over the defaults, so settings added later
// need no migration: an older preset simply lacks them
import { commands, type Value } from "./commands";
import { presetFile } from "./presetFile";
import type { ImageEntry } from "./library";
import { expandText, type Meta } from "./exportTokens";
import { settings as store } from "./settings";

// one LRMogrify outer border: widths in % of the photo's short or long
// edge, or pixels of the exported file; items stack from the inside out
export type BorderItem = {
  id: string; identical: boolean;
  top: number; left: number; right: number; bottom: number;
  unit: "short" | "long" | "px"; color: string;
};

// one LRMogrify inner border: a line drawn over the photo, `inset` in from
// its edges, `size` wide; with `identical`, the top values serve every side
export type Sides = { top: number; left: number; right: number; bottom: number };
export type InnerItem = {
  id: string; identical: boolean;
  inset: Sides; insetUnit: "short" | "long" | "px";
  size: Sides; sizeUnit: "short" | "long" | "px";
  color: string; opacity: number;          // 0-100
};

// one LRMogrify text annotation: `position` is a 3x3 grid, 0 top left to
// 8 bottom right, over the whole framed image or, before borders, over
// the photo alone
export type TextItem = {
  id: string; text: string;
  font: string; weight: number; italic: boolean;
  size: number; sizeUnit: "px" | "short";
  color: string; opacity: number;          // 0-100
  background: boolean; bgColor: string; bgOpacity: number;
  position: number; insetX: number; insetY: number; insetUnit: "px" | "short";
  beforeBorders: boolean;
};

export type ExportFormat = "jpeg" | "tiff" | "png" | "webp" | "jxl" | "avif" | "heif" | "exr" | "dng";
export type BitDepth = 8 | 10 | 12 | 16 | 32;
export const EXPORT_FORMATS: readonly ExportFormat[] = ["jpeg", "tiff", "png", "webp", "jxl", "avif", "heif", "exr", "dng"];
const BIT_DEPTHS: readonly BitDepth[] = [8, 10, 12, 16, 32];
const JXL_DEPTHS: readonly BitDepth[] = [8, 10, 12, 16];
const AV_DEPTHS: readonly BitDepth[] = [8, 10, 12];
const EXR_DEPTHS: readonly BitDepth[] = [16, 32];

// the color spaces of an export: four SDR ones, then darktable's HDR output
// profiles, PQ and HLG, in Rec. 2020 or Display P3 primaries
export type ColorSpace = "srgb" | "adobergb" | "displayp3" | "prophoto"
  | "pq_rec2020" | "hlg_rec2020" | "pq_p3" | "hlg_p3";
export const SDR_SPACES: readonly ColorSpace[] = ["srgb", "adobergb", "displayp3", "prophoto"];
const HDR_SPACES: readonly ColorSpace[] = ["pq_rec2020", "hlg_rec2020", "pq_p3", "hlg_p3"];
// the formats whose files darktable marks as HDR (light levels, CICP)
const HDR_FORMATS: readonly ExportFormat[] = ["avif", "heif", "jxl", "png"];
export type HdrMode = "off" | "pq" | "hlg";
export const hdrMode = (cs: ColorSpace): HdrMode => cs.startsWith("pq_") ? "pq" : cs.startsWith("hlg_") ? "hlg" : "off";
export const isHdr = (cs: ColorSpace) => hdrMode(cs) !== "off";
// PQ's brightest highlight, in nits: darktable's export setting and its limits
export const PQ_PEAK_MIN = 203, PQ_PEAK_MAX = 10000, PQ_PEAK_DEFAULT = 1000;
// the HDR space for this mode, keeping Display P3 primaries when the space
// had them; off gives the SDR space with the same primaries where there is one
export const withHdrMode = (cs: ColorSpace, mode: HdrMode): ColorSpace => {
  const p3 = cs === "displayp3" || cs.endsWith("_p3");
  if (mode === "off") return isHdr(cs) ? (p3 ? "displayp3" : "srgb") : cs;
  return `${mode}_${p3 ? "p3" : "rec2020"}` as ColorSpace;
};

// what to do with one file whose name is in use
export type ConflictChoice = "unique" | "overwrite" | "skip" | "cancel";

// an answer applied to all the rest, for one of them. it is about the files that
// were there before the export: a photo named like an earlier one of the same
// export (`twice`) gets a number, or it would replace that photo's new file, or
// be left out for a file that was not there
export const restChoice = (all: ConflictChoice, exists: boolean, twice: boolean): ConflictChoice =>
  twice && (all === "overwrite" || !exists) ? "unique" : all;

export type Settings = {
  dir: string;
  sourceFolder: boolean;
  useSubfolder: boolean;
  subfolder: string;
  naming: "original" | "custom" | "template";
  customName: string;
  template: string;
  format: ExportFormat;
  quality: number;
  bpp: BitDepth;
  colorSpace: ColorSpace;
  pqPeak: number;       // nits, for the PQ color spaces
  resize: boolean;
  longEdge: number;
  upscale: 0 | 2 | 4;   // AI upscaling: 2 or 4 times the width and height
  // a fixed canvas, canvasW x canvasH pixels of the exported file: the
  // photo and its frame are fitted inside and centered, the rest is
  // canvasColor; canvasFlip turns it for landscape photos
  canvas: boolean;
  canvasW: number;
  canvasH: number;
  canvasColor: string;
  canvasFlip: boolean;
  borders: BorderItem[];
  inner: InnerItem[];
  texts: TextItem[];
  // what the file's metadata holds (the dialog's Metadata section); the
  // date taken and the orientation are always kept
  includeCamera: boolean;      // camera, lens and exposure settings
  includeSerials: boolean;     // serial numbers and the owner's name
  removeLocation: boolean;
  includeDescription: boolean; // title, caption, creator, copyright
  includeKeywords: boolean;
  includeHistory: boolean;     // darktable's edit history
  // added to each exported file's keywords, and with keywordsOnOriginal
  // to the original photo's too
  keywords: string[];
  keywordsOnOriginal: boolean;
  conflict: "ask" | "unique" | "overwrite" | "skip";
  reveal: boolean;    // the exported files shown in the file manager afterwards
  scope: "current" | "selected" | "shown";
  dateFormat: string; // how {datecaptured} is written
  target: "folder" | "immich";
  album: string;      // the Immich album's id, last used
};

export const DEFAULTS: Settings = {
  dir: "", sourceFolder: false, useSubfolder: false, subfolder: "Export", naming: "original", customName: "",
  template: "{caption}-{datecaptured}",
  format: "jpeg", quality: 90, bpp: 8, colorSpace: "srgb", pqPeak: PQ_PEAK_DEFAULT, resize: false, longEdge: 2048, upscale: 0,
  canvas: false, canvasW: 1638, canvasH: 2048, canvasColor: "#ffffff", canvasFlip: false,
  borders: [], inner: [], texts: [], includeCamera: true, includeSerials: false, removeLocation: false,
  includeDescription: true, includeKeywords: true, includeHistory: false, keywords: [], keywordsOnOriginal: false,
  conflict: "ask", reveal: false, scope: "current", dateFormat: "YYYYMMDD", target: "folder", album: "",
};

export const newId = () => crypto.randomUUID();

export const newBorder = (): BorderItem => ({
  id: newId(), identical: true, top: 3, left: 3, right: 3, bottom: 3, unit: "short", color: "#ffffff",
});

const even = (v: number): Sides => ({ top: v, left: v, right: v, bottom: v });
export const newInner = (): InnerItem => ({
  id: newId(), identical: true, inset: even(0), insetUnit: "px", size: even(0.2), sizeUnit: "long",
  color: "#000000", opacity: 100,
});

export const newText = (): TextItem => ({
  id: newId(), text: "{title}", font: "Helvetica Neue", weight: 400, italic: false,
  size: 2, sizeUnit: "short", color: "#000000", opacity: 100,
  background: false, bgColor: "#000000", bgOpacity: 50,
  position: 7, insetX: 0, insetY: 1.5, insetUnit: "short", beforeBorders: false,
});

// settings kept from before presets: the single even border becomes a
// border item, and "Ask what to do" is the default for existing files
// once, whatever was chosen before
function migrate(raw: Record<string, unknown>): Partial<Settings> {
  const out = { ...raw } as Record<string, unknown>;
  if (!("borders" in raw) && raw.border === true) {
    // darktable's constant border: `p` of the longer side all round
    const p = Number(raw.borderPercent ?? 4) / 100;
    const side = Math.round((1000 * p) / (1 - p) / 2) / 10;
    out.borders = [{ ...newBorder(), top: side, left: side, right: side, bottom: side, unit: "long",
                     color: typeof raw.borderColor === "string" ? raw.borderColor : "#ffffff" }];
  }
  delete out.border; delete out.borderPercent; delete out.borderColor;
  if (!raw.askMigrated) out.conflict = "ask";
  delete out.askMigrated;
  return out as Partial<Settings>;
}

// the formats that take a quality (JPEG XL's 100 is lossless; AVIF and HEIF 100 is still lossy)
export const hasQuality = (format: ExportFormat) => format === "jpeg" || format === "webp" || format === "jxl"
  || format === "avif" || format === "heif";

// what this engine can write, from its probe (`export_formats`): the formats
// it probes (AVIF, HEIF, OpenEXR) with the bit depths that worked. A probed
// format missing here or listed without depths cannot be written. null means
// the answer has not come, or failed: every format is offered then
export type FormatSupport = Partial<Record<ExportFormat, readonly number[]>> | null;
const PROBED: readonly ExportFormat[] = ["avif", "heif", "exr"];

// the bit depths a format offers; none for JPEG and WebP. With the engine's
// answer, only the depths it can write. HDR needs 10 bits or more: 8 bands
export const bitDepths = (format: ExportFormat, support: FormatSupport = null, hdr = false): readonly BitDepth[] => {
  const all: readonly BitDepth[] = format === "jxl" ? JXL_DEPTHS : format === "avif" || format === "heif" ? AV_DEPTHS
    : format === "exr" ? EXR_DEPTHS : format === "tiff" || format === "png" ? [8, 16] : [];
  const written = support && PROBED.includes(format) ? all.filter((b) => support[format]?.includes(b)) : all;
  return hdr ? written.filter((b) => b > 8) : written;
};

// whether an export of this format can be HDR: one darktable marks as HDR,
// at a bit depth this engine writes, and not AI upscaled (the model renders
// SDR light)
export const canHdr = (format: ExportFormat, support: FormatSupport = null, upscale = 0) =>
  !upscale && HDR_FORMATS.includes(format) && bitDepths(format, support, true).length > 0;

// the color spaces offered for this format: the HDR ones only where it can be HDR
export const colorSpaces = (format: ExportFormat, support: FormatSupport = null, upscale = 0): readonly ColorSpace[] =>
  canHdr(format, support, upscale) ? [...SDR_SPACES, ...HDR_SPACES] : SDR_SPACES;

// the formats the dialog offers, in its order
export const availableFormats = (support: FormatSupport): readonly ExportFormat[] =>
  EXPORT_FORMATS.filter((f) => !support || !PROBED.includes(f) || bitDepths(f, support).length > 0);

// the bit depth an export of this format is written at: TIFF and PNG take
// only 8 or 16, so a 10 or 12 chosen for JPEG XL writes 16. HDR's 8 writes 10,
// or PNG's 16
export const depthOf = (format: ExportFormat, bpp: number, support: FormatSupport = null, hdr = false): BitDepth => {
  const offered = bitDepths(format, support, hdr);
  const wanted: BitDepth = format === "jxl" || format === "avif" || format === "heif"
    ? (bitDepths(format).includes(bpp as BitDepth) ? bpp as BitDepth : 8)
    : format === "exr" ? (bpp === 16 ? 16 : 32)
    : bitDepths(format).length ? (bpp === 8 ? 8 : 16) : 8;
  return offered.length && !offered.includes(wanted) ? offered[0] : wanted;
};

// the settings an export of these would use on this engine: a format it
// cannot write becomes JPEG, a bit depth it cannot write the nearest it can,
// and an HDR color space on a format that cannot be HDR the SDR one with its
// primaries. Saved settings are not changed by this
type Fitted = Pick<Settings, "format" | "bpp"> & Partial<Pick<Settings, "colorSpace" | "upscale">>;
export const withSupport = <T extends Fitted>(s: T, support: FormatSupport): T => {
  const format = !support || availableFormats(support).includes(s.format) ? s.format : "jpeg";
  const colorSpace = s.colorSpace && isHdr(s.colorSpace) && !canHdr(format, support, s.upscale)
    ? withHdrMode(s.colorSpace, "off") : s.colorSpace;
  const hdr = !!colorSpace && isHdr(colorSpace);
  const bpp = bitDepths(format, support).length && (support || hdr) ? depthOf(format, s.bpp, support, hdr) : s.bpp;
  return format === s.format && bpp === s.bpp && colorSpace === s.colorSpace ? s : { ...s, format, bpp, colorSpace };
};

// the quality and bit depth an export request sends for these settings; an
// HDR color space raises an 8-bit depth (depthOf)
export const exportOptionsFor = (s: Pick<Settings, "format" | "quality" | "bpp"> & Partial<Pick<Settings, "colorSpace" | "upscale">>,
                                 support: FormatSupport = null) => {
  const e = withSupport(s, support);
  return {
    quality: hasQuality(e.format) ? s.quality : null,
    bpp: bitDepths(e.format, support).length ? depthOf(e.format, e.bpp, support, !!e.colorSpace && isHdr(e.colorSpace)) : null,
  };
};

// the color space and PQ peak an export request sends: an HDR space only
// where the format can be HDR, the peak only with PQ
export const colorOptionsFor = (s: Pick<Settings, "format" | "bpp" | "colorSpace" | "pqPeak" | "upscale">,
                                support: FormatSupport = null) => {
  const e = withSupport(s, support);
  return { colorSpace: e.colorSpace, pqPeak: hdrMode(e.colorSpace) === "pq" ? clampPeak(e.pqPeak) : null };
};

export const clampPeak = (nits: number) =>
  Number.isFinite(nits) ? Math.min(PQ_PEAK_MAX, Math.max(PQ_PEAK_MIN, Math.round(nits))) : PQ_PEAK_DEFAULT;

// `value` where it has the type of `like`, and of each part of it, else what
// `like` has: a file edited by hand or shared can hold anything, and the
// dialog reads these as they are
function fitted<T>(value: unknown, like: T): T {
  if (like === null || typeof like !== "object") {
    return typeof value === typeof like && (typeof value !== "number" || Number.isFinite(value)) ? value as T : like;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return like;
  const from = value as Record<string, unknown>;
  return { ...from, ...Object.fromEntries(Object.entries(like).map(([k, l]) => [k, fitted(from[k], l)])) } as T;
}
const NEW_ITEM = { borders: newBorder, inner: newInner, texts: newText };
const CHOICES: { [K in keyof Settings]?: readonly Settings[K][] } = {
  naming: ["original", "custom", "template"], conflict: ["ask", "unique", "overwrite", "skip"],
  scope: ["current", "selected", "shown"], target: ["folder", "immich"], upscale: [0, 2, 4],
};

// settings from a file, without those whose value is not one the setting can
// have. Settings this version does not know are kept
export function typedSettings(raw: unknown): Partial<Settings> {
  const out: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
  for (const [k, like] of Object.entries(DEFAULTS)) {
    if (!(k in out)) continue;
    const v = out[k];
    if (Array.isArray(like)) {
      if (!Array.isArray(v)) delete out[k];
      else if (k === "keywords") out[k] = v.filter((x) => typeof x === "string");
      else out[k] = v.filter((x) => x && typeof x === "object" && !Array.isArray(x))
        .map((x) => fitted(x, NEW_ITEM[k as keyof typeof NEW_ITEM]()));
    } else if (typeof v !== typeof like || (typeof v === "number" && !Number.isFinite(v))
               || (CHOICES[k as keyof Settings] as readonly unknown[] | undefined)?.includes(v) === false) delete out[k];
  }
  return out as Partial<Settings>;
}

// a saved value that no longer means anything falls back to the default
const sane = (s: Settings): Settings => ({
  ...s,
  format: EXPORT_FORMATS.includes(s.format) ? s.format : DEFAULTS.format,
  bpp: BIT_DEPTHS.includes(s.bpp) ? s.bpp : DEFAULTS.bpp,
  colorSpace: [...SDR_SPACES, ...HDR_SPACES].includes(s.colorSpace) ? s.colorSpace : DEFAULTS.colorSpace,
  pqPeak: clampPeak(s.pqPeak),
});

export const loadSettings = (): Settings => {
  try {
    const raw = JSON.parse(store.get("immage.export") ?? "{}");
    const s = sane({ ...DEFAULTS, ...typedSettings(migrate(raw)) });
    if (!raw.askMigrated) saveSettings(s);
    return s;
  } catch { return DEFAULTS; }
};
export const saveSettings = (s: Settings) => {
  try { store.set("immage.export", JSON.stringify({ ...s, askMigrated: true })); } catch { /* not kept */ }
};

// ------------------------------------------------------------- presets
// `icon` names the one the user chose for it (ExportDialog's PRESET_ICONS);
// without it, the dialog picks one from what the preset does
export type ExportPreset = { id: string; name: string; builtin?: boolean; icon?: string; settings: Partial<Settings> };

// what a preset holds: everything but which photos are exported
export const PRESET_KEYS = (Object.keys(DEFAULTS) as (keyof Settings)[]).filter((k) => k !== "scope");

// how a photo leaves Immage, without where it goes: the builtins carry
// these, so choosing one keeps the folder or album already chosen
const OUTPUT: Partial<Settings> = {
  naming: "original", format: "jpeg", quality: 90, bpp: 8, colorSpace: "srgb", pqPeak: PQ_PEAK_DEFAULT, resize: false, longEdge: 2048,
  upscale: 0, canvas: false, canvasW: 1638, canvasH: 2048, canvasColor: "#ffffff", canvasFlip: false,
  borders: [], inner: [], texts: [], includeCamera: true, includeSerials: false, removeLocation: false,
  includeDescription: true, includeKeywords: true, includeHistory: false, keywords: [], keywordsOnOriginal: false,
};

const GRAY = "#9a9a9a";
export const BUILTINS: ExportPreset[] = [
  { id: "builtin:full", name: "Full Size JPEG", builtin: true, settings: { ...OUTPUT } },
  { id: "builtin:web", name: "Web 2048", builtin: true,
    settings: { ...OUTPUT, quality: 85, resize: true, longEdge: 2048, removeLocation: true } },
  { id: "builtin:frame", name: "Frame with EXIF", builtin: true,
    settings: {
      ...OUTPUT, resize: true, longEdge: 2048,
      borders: [{ id: "b1", identical: false, top: 3, left: 3, right: 3, bottom: 8, unit: "short", color: "#ffffff" }],
      texts: [
        { ...newText(), id: "t1", text: "{title}", size: 1.9, insetY: 4.2 },
        { ...newText(), id: "t2", text: "{dateCaptured}", weight: 300, size: 1.35, color: GRAY,
          position: 6, insetX: 1.2, insetY: 1.2 },
        { ...newText(), id: "t3", weight: 300, size: 1.35, color: GRAY, insetY: 1.2,
          text: "{cameraModel} · {lens} · {focalLength} - {aperture} - {shutterSpeed} - {isoSpeedRating}"
            + " · {subjectDistance, Unknown Distance}" },
      ],
    } },
  // every photo on a 4:5 portrait canvas, as Instagram shows them, with a
  // thin white edge so a photo never touches the canvas
  { id: "builtin:fixed45", name: "Fixed Ratio 4:5", builtin: true,
    settings: {
      ...OUTPUT, quality: 85, canvas: true, removeLocation: true,
      borders: [{ id: "b1", identical: true, top: 1.2, left: 1.2, right: 1.2, bottom: 1.2, unit: "long", color: "#ffffff" }],
    } },
];

async function readFile(): Promise<ExportPreset[]> {
  const f = await commands.exportPresetsLoad();
  if (!f) return [];   // no file yet
  if (!Array.isArray(f.presets)) throw new Error("export-presets.json holds no list of presets");
  // one saved before imported presets were checked can hold anything
  return (f.presets as unknown as ExportPreset[]).filter((p) => p && typeof p === "object").map((p) => ({ ...p, settings: typedSettings(p.settings) }));
}
// for the command line, which only reads: the built-ins still work beside a
// file that cannot be read
export const readPresets = (): Promise<ExportPreset[]> => readFile().catch(() => []);
// runs `run` jobs one after another in call order: every save writes the same
// temporary file, so two at once would corrupt it. A job that fails rejects to
// its own caller only; the next job still runs
export function serialQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T,>(job: () => Promise<T>): Promise<T> => {
    const next = tail.then(job, job);
    tail = next.catch(() => undefined);
    return next;
  };
}
const saveQueue = serialQueue();
const file = presetFile(readFile, (presets: ExportPreset[]) =>
  saveQueue(() => commands.exportPresetsSave({ version: 1, presets: presets as unknown as Value[] })));
// the dialog's list; savePresets refuses until this has succeeded
export const loadPresets = file.load;
export const savePresets = file.save;
export const presetsFailure = file.failure;

// the list with preset `id` moved to final position `index` (clamped); the same
// array when nothing changes or the id is unknown; never mutates
export function movePreset<T extends { id: string }>(list: T[], id: string, index: number): T[] {
  const from = list.findIndex((p) => p.id === id);
  if (from < 0) return list;
  const to = Math.max(0, Math.min(list.length - 1, Math.trunc(index)));
  if (to === from || Number.isNaN(to)) return list;
  const out = list.slice();
  const [p] = out.splice(from, 1);
  out.splice(to, 0, p);
  return out;
}

export const presetOf = (s: Settings): Partial<Settings> =>
  Object.fromEntries(PRESET_KEYS.map((k) => [k, s[k]])) as Partial<Settings>;

// settings that belong to this computer, not to how a photo looks: a
// shared preset leaves them out, and applying a preset that lacks them
// keeps the ones already chosen
export const PERSONAL_KEYS: (keyof Settings)[] = ["dir", "album", "target"];

// a preset as a file to give someone
export const sharedFile = (p: ExportPreset) => ({
  immage: "export-presets", version: 1,
  presets: [{
    name: p.name,
    ...(p.icon ? { icon: p.icon } : {}),
    settings: Object.fromEntries(Object.entries(p.settings).filter(([k, v]) => !PERSONAL_KEYS.includes(k as keyof Settings) && (k !== "sourceFolder" || v === true))),
  }],
});

// the presets in a shared file, renamed where a name is taken; settings
// this version does not know are kept, as presets keep them anyway
export function readShared(file: unknown, taken: string[]): ExportPreset[] {
  const f = file as { immage?: unknown; presets?: unknown };
  if (!f || f.immage !== "export-presets" || !Array.isArray(f.presets)) throw new Error("this file is not an Immage export preset");
  const names = new Set(taken);
  return f.presets.flatMap((raw): ExportPreset[] => {
    const r = raw as { name?: unknown; icon?: unknown; settings?: unknown };
    if (typeof r?.name !== "string" || !r.settings || typeof r.settings !== "object" || Array.isArray(r.settings)) return [];
    const settings: Record<string, unknown> = typedSettings(r.settings);
    for (const k of PERSONAL_KEYS) delete settings[k];
    for (const k of ["borders", "inner", "texts"]) {
      if (settings[k]) settings[k] = (settings[k] as { id: string }[]).map((x) => ({ ...x, id: newId() }));
    }
    let name = r.name.trim() || "Imported preset";
    for (let n = 2; names.has(name); n++) name = `${r.name.trim()} (${n})`;
    names.add(name);
    return [{ id: newId(), name, ...(typeof r.icon === "string" ? { icon: r.icon } : {}),
              settings: settings as Partial<Settings> }];
  });
}

// whether the dialog has moved away from the preset it last applied
export const presetEdited = (p: ExportPreset, s: Settings) =>
  (Object.keys(p.settings) as (keyof Settings)[])
    .some((k) => JSON.stringify(p.settings[k]) !== JSON.stringify(s[k]));

// ------------------------------------------------------- engine request
// the engine's frame for one photo, its texts filled in from its metadata,
// or null when there is nothing to draw
export function frameFor(s: Settings, i: ImageEntry, meta: Meta) {
  const borders = s.borders.map((b) => {
    const v = b.identical ? { top: b.top, left: b.top, right: b.top, bottom: b.top } : b;
    return { top: v.top, left: v.left, right: v.right, bottom: v.bottom, unit: b.unit, color: b.color };
  });
  const sides = (v: Sides, identical: boolean) => identical ? even(v.top) : v;
  const inner = s.inner.map((b) => ({
    inset: sides(b.inset, b.identical), insetUnit: b.insetUnit, size: sides(b.size, b.identical),
    sizeUnit: b.sizeUnit, color: b.color, opacity: b.opacity / 100,
  }));
  const texts = s.texts.map((t) => ({
    text: expandText(t.text, i, meta), font: t.font, weight: t.weight, italic: t.italic,
    size: t.size, sizeUnit: t.sizeUnit, color: t.color, opacity: t.opacity / 100,
    background: t.background ? { color: t.bgColor, opacity: t.bgOpacity / 100 } : null,
    position: t.position, insetX: t.insetX, insetY: t.insetY, insetUnit: t.insetUnit,
    relativeTo: t.beforeBorders ? "photo" : "frame",
  })).filter((t) => t.text.trim());
  const canvas = s.canvas
    ? { width: s.canvasW, height: s.canvasH, color: s.canvasColor, flip: s.canvasFlip } : null;
  return borders.length || inner.length || texts.length || canvas ? { borders, inner, texts, canvas } : null;
}
