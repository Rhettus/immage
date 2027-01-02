// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom-style develop presets: a named set of slider values, in
// Lightroom units, applied over the image's own. kept in the app's runtime
// folder (presets.json) by the Rust side, not in any image's sidecar.
// beside them, looks: darktable styles (film emulations) the engine puts on
// extra module instances, one look at a time. both can be shared as files
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, FileDown, Plus, Save, Share, Trash } from "lucide-react";
import { blacksFromLinear, controlById, isModuleSetting, panels, SF_CHOICES, type Values } from "./manifest";
import { commands, type Value } from "./commands";
import { presetFile } from "./presetFile";
import type { CustomHslColor } from "./bindings";
import type { Frame } from "./session";
import { settings } from "./settings";
import { formatDate, formatNumber, t } from "./i18n";
import { useDialogFocus } from "./useDialogFocus";
import { captureMillis, captureStamp } from "./captureTime";
import { LABEL_COLORS } from "./starRating";
import { GroupHeading } from "./GroupHeading";
import type { PresetMetadata, PresetMetadataField } from "./presetMetadata";
export type { PresetMetadata } from "./presetMetadata";

// rawOnly: applied to raw files only, as Lightroom's import defaults are
export type Preset = { id: string; name: string; group: string; values: Values; customHsl?: CustomHslColor[]; builtin?: boolean;
                       rawOnly?: boolean; lensName?: string; modulePresets?: ModulePresetRef[]; metadata?: PresetMetadata };

export type ModulePresetRef = { op: string; name: string; version: number };
export type ModulePresetChoice = { ref: ModulePresetRef; moduleLabel: string; presetLabel: string };

export function getPresetMetadata(preset: { metadata?: PresetMetadata; lensName?: string }): PresetMetadata {
  return { ...preset.metadata, ...(preset.metadata?.lens_override === undefined && preset.lensName
    ? { lens_override: preset.lensName } : {}) };
}

const METADATA_FIELDS: PresetMetadataField[] = ["title", "description", "creator", "rights", "lens_override",
  "rating", "labels", "location", "captureTime"];
const METADATA_LABELS: Record<PresetMetadataField, string> = {
  title: t("dialogs.metadata.field.title"),
  description: t("dialogs.metadata.field.caption"),
  creator: t("dialogs.metadata.field.creator"),
  rights: t("dialogs.metadata.field.copyright"),
  lens_override: t("dialogs.metadata.exif.lens"),
  rating: t("dialogs.metadata.rating"),
  labels: t("dialogs.metadata.label"),
  location: t("library.location.title"),
  captureTime: t("dialogs.captureTime.correctTime"),
};

export function presetMetadataDetails(metadata: PresetMetadata): { label: string; value: string }[] {
  const labels: { label: string; value: string }[] = [];
  for (const field of ["title", "description", "creator", "rights"] as const)
    if (metadata[field] !== undefined) labels.push({ label: METADATA_LABELS[field], value: metadata[field] || t("dialogs.presets.none") });
  if (metadata.rating !== undefined) labels.push({ label: METADATA_LABELS.rating,
    value: metadata.rating ? t("dialogs.metadata.ratingStars", { count: metadata.rating }) : t("dialogs.presets.none") });
  if (metadata.labels !== undefined) {
    const colors = ["red", "yellow", "green", "blue", "purple"];
    const selected = colors.flatMap((color, index) => metadata.labels! & (1 << index) ? [t(`library.menu.label-${color}`)] : []);
    labels.push({ label: METADATA_LABELS.labels, value: selected.length ? selected.join(", ") : t("dialogs.presets.none") });
  }
  if (metadata.location !== undefined) labels.push({ label: t("library.location.coordinates"), value: metadata.location
    ? `${formatNumber(metadata.location.latitude, { maximumFractionDigits: 6 })}, ${formatNumber(metadata.location.longitude, { maximumFractionDigits: 6 })}`
    : t("dialogs.presets.none") });
  if (metadata.captureTime !== undefined) labels.push({ label: METADATA_LABELS.captureTime,
    value: formatDate(captureMillis(metadata.captureTime), { timeZone: "UTC", dateStyle: "medium", timeStyle: "medium" }) });
  return labels;
}

export const presetHasHsl = (p: Pick<Preset, "values" | "customHsl">): boolean =>
  p.customHsl !== undefined || Object.keys(p.values).some((id) => id.startsWith("hsl_"));
// user: imported, kept in the runtime folder, and deletable
export type Look = { name: string; group: string; path: string; user?: boolean };

// presets.json is { version, presets }. a preset keeps slider values, so
// when a control's scale changes, MIGRATIONS[n] carries a version n file's
// presets to version n + 1, keeping what each one does to a photo. version
// 1 was the bare list
const PRESETS_VERSION = 3;
const mapValues = (presets: Preset[], f: (v: Values) => Values) =>
  presets.map((p) => ({ ...p, values: f(p.values) }));
const MIGRATIONS: Record<number, (presets: Preset[]) => Preset[]> = {
  // Blacks went from linear to squared, and apart from Exposure (manifest.ts)
  1: (presets) => mapValues(presets, (v) => {
    const out = { ...v };
    for (const [id, ev] of [["blacks", "exposure"], ["l_blacks", "l_exposure"]])
      if (Number.isFinite(out[id])) out[id] = blacksFromLinear(out[id], out[ev] ?? 0);
    return out;
  }),
  // HSL Saturation and Luminance and the B&W Mix went to half the strength
  // a unit (manifest.ts, HSL_SAT), so their values double, as far as the
  // sliders reach. the bands moved to Lightroom's hues (colorequal.ts),
  // which is what the sliders' names already asked for
  2: (presets) => mapValues(presets, (v) => Object.fromEntries(Object.entries(v).map(([id, x]) =>
    [id, /^(?:l_)?hsl_(?:sat|lum)_|^bw_(?!mode$)/.test(id) ? Math.max(-100, Math.min(100, 2 * x)) : x]))),
};

export async function readPresets(): Promise<Preset[]> {
  const raw = await commands.presetsLoad();
  let { version, presets } = (Array.isArray(raw) ? { version: 1, presets: raw } : raw) as { version: number; presets: Preset[] };
  if (version > PRESETS_VERSION) throw new Error("presets.json is from a newer Immage");
  if (!Array.isArray(presets)) throw new Error("presets.json holds no list of presets");
  for (; version < PRESETS_VERSION; version++) presets = MIGRATIONS[version](presets);
  return presets;
}
const file = presetFile(readPresets, (presets: Preset[]) =>
  commands.presetsSave({ version: PRESETS_VERSION, presets: presets as unknown as Value[] }));
// the window's list; savePresets refuses until this has succeeded
export const loadPresets = file.load;
export const savePresets = file.save;
export const presetsFailure = file.failure;
// a preset that turns on a film simulation moves the tools it runs on to
// the modules the film keeps, as turning it on in its panel does (App.tsx,
// sfTurnOn): the tone mapper they would otherwise drive is off
export const filmChoices = (v: Values): Values => (v.sf_on === 1 ? { ...SF_CHOICES } : {});
// a preset's values but the photo's modules: the tone mapper, which presets
// made when it was a slider may hold. a film simulation's tools go on the
// modules it keeps (filmChoices)
export const presetValues = (p: Preset): Values => ({
  ...Object.fromEntries(Object.entries(p.values).filter(([id]) => !isModuleSetting(id))),
  ...filmChoices(p.values),
  ...(p.values.sf_on === 1 && p.values.neg_on === 1 ? { neg_on: 0 } : {}),
});
export const loadLooks = (): Promise<Look[]> => commands.looksList() as Promise<Look[]>;

// presets as a file to give someone, as the Export dialog's are
// (exportSettings.ts): its version says which scale the values are on
export const sharedPresets = (list: Preset[]) => ({
  immage: "presets", version: PRESETS_VERSION,
  presets: list.map((p) => ({
    name: p.name, group: p.group, values: p.values,
    ...(p.customHsl?.length ? { customHsl: p.customHsl } : {}),
    ...(p.rawOnly ? { rawOnly: true } : {}),
    ...(p.lensName ? { lensName: p.lensName } : {}),
    ...(p.modulePresets?.length ? { modulePresets: p.modulePresets } : {}),
    ...(p.metadata ? { metadata: p.metadata } : {}),
  })),
});

function sanitizeCustomHsl(raw: unknown): CustomHslColor[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CustomHslColor[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    if (typeof c.id !== "number" || !Number.isFinite(c.id)
        || typeof c.ucsHue !== "number" || !Number.isFinite(c.ucsHue)
        || typeof c.fulcrum !== "number" || !Number.isFinite(c.fulcrum)
        || typeof c.hue !== "number" || !Number.isFinite(c.hue)
        || typeof c.saturation !== "number" || !Number.isFinite(c.saturation)
        || typeof c.lightness !== "number" || !Number.isFinite(c.lightness)
        || typeof c.uniformity !== "number" || !Number.isFinite(c.uniformity)) {
      continue;
    }
    out.push({
      id: c.id,
      ucsHue: c.ucsHue,
      fulcrum: c.fulcrum,
      hue: c.hue,
      saturation: c.saturation,
      lightness: c.lightness,
      uniformity: c.uniformity,
      hidden: !!c.hidden,
      range: (c.range ?? null) as Value,
    });
  }
  return out;
}

function sanitizePresetMetadata(raw: unknown): PresetMetadata | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const metadata: PresetMetadata = {};
  for (const field of ["title", "description", "creator", "rights"] as const)
    if (typeof value[field] === "string") metadata[field] = value[field] as string;
  if (typeof value.lens_override === "string" && value.lens_override.trim())
    metadata.lens_override = value.lens_override.trim().slice(0, 255);
  if (Number.isInteger(value.rating) && (value.rating as number) >= 0 && (value.rating as number) <= 5)
    metadata.rating = value.rating as number;
  if (Number.isInteger(value.labels) && (value.labels as number) >= 0 && (value.labels as number) <= 31)
    metadata.labels = value.labels as number;
  if (value.location === null) metadata.location = null;
  else if (value.location && typeof value.location === "object" && !Array.isArray(value.location)) {
    const point = value.location as Record<string, unknown>;
    if (typeof point.latitude === "number" && Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90
        && typeof point.longitude === "number" && Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180)
      metadata.location = { latitude: point.latitude, longitude: point.longitude };
  }
  if (typeof value.captureTime === "string") {
    const milliseconds = captureMillis(value.captureTime);
    if (Number.isFinite(milliseconds)) metadata.captureTime = captureStamp(milliseconds);
  }
  return Object.keys(metadata).length ? metadata : undefined;
}

// the presets in a shared file, brought to this version's scale, renamed
// where their group has the name already. controls this version lacks are
// dropped, as applying one would find no control to set
export function readSharedPresets(file: unknown, taken: Preset[]): Preset[] {
  const f = file as { immage?: unknown; version?: unknown; presets?: unknown };
  if (!f || f.immage !== "presets" || !Array.isArray(f.presets) || !Number.isInteger(f.version) || (f.version as number) < 1)
    throw new Error("this file is not an Immage preset");
  let version = f.version as number;
  if (version > PRESETS_VERSION) throw new Error("this preset is from a newer Immage");
  let list = f.presets.flatMap((raw): Preset[] => {
    const r = raw as { name?: unknown; group?: unknown; values?: unknown; customHsl?: unknown; rawOnly?: unknown; lensName?: unknown; modulePresets?: unknown; metadata?: unknown };
    if (typeof r?.name !== "string" || !r.values || typeof r.values !== "object" || Array.isArray(r.values)) return [];
    const values = Object.fromEntries(Object.entries(r.values).filter(([, v]) => typeof v === "number" && Number.isFinite(v)));
    const group = typeof r.group === "string" && r.group.trim() ? r.group.trim() : DEFAULT_GROUP;
    const customHsl = sanitizeCustomHsl(r.customHsl);
    const metadata = sanitizePresetMetadata(r.metadata);
    const modulePresets = Array.isArray(r.modulePresets) ? r.modulePresets.flatMap((item): ModulePresetRef[] => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const ref = item as Record<string, unknown>;
      return typeof ref.op === "string" && ref.op.trim() && ref.op.length <= 128
        && typeof ref.name === "string" && ref.name.trim() && ref.name.length <= 255
        && Number.isInteger(ref.version) && (ref.version as number) >= 0
        ? [{ op: ref.op, name: ref.name, version: ref.version as number }] : [];
    }) : [];
    return [{ id: crypto.randomUUID(), name: r.name.trim() || "Imported preset", group, values,
              ...(customHsl !== undefined ? { customHsl } : {}),
              ...(r.rawOnly === true ? { rawOnly: true } : {}),
              ...(typeof r.lensName === "string" && r.lensName.trim() ? { lensName: r.lensName.trim().slice(0, 255) } : {}),
              ...(modulePresets.length ? { modulePresets } : {}),
              ...(metadata ? { metadata } : {}) }];
  });
  for (; version < PRESETS_VERSION; version++) list = MIGRATIONS[version](list);
  const names = new Set(taken.map((p) => `${p.group}\n${p.name}`));
  return list.flatMap((p) => {
    const values = Object.fromEntries(Object.entries(p.values).filter(([id]) => controlById.has(id)));
    if (!Object.keys(values).length && !p.customHsl?.length && !p.lensName && !p.modulePresets?.length && !p.metadata) return [];
    let name = p.name;
    for (let n = 2; names.has(`${p.group}\n${name}`); n++) name = `${p.name} (${n})`;
    names.add(`${p.group}\n${name}`);
    return [{ ...p, name, values }];
  });
}

// the preset a photo gets the first time it is opened unedited, as
// Lightroom's import presets: by id, kept with the app, not the photo
const NEW_PHOTOS_KEY = "immage.newPhotosPreset";
// new photos get Default until Preferences says otherwise; "" is None
export function loadNewPhotosPreset(): string | null {
  try {
    const v = settings.get(NEW_PHOTOS_KEY);
    return v === null ? DEFAULT_PRESET_ID : v || null;
  } catch { return DEFAULT_PRESET_ID; }
}
export function storeNewPhotosPreset(id: string | null) {
  try { settings.set(NEW_PHOTOS_KEY, id ?? ""); } catch { /* not kept */ }
}

// a few to start from, always there and not deletable
// a raw's starting point: lens profile corrections with chromatic
// aberration removed. no sharpening, unlike Lightroom's: Immage's
// (diffuse or sharpen) reruns on every slider before it in the pipe, about
// 150 ms a frame (measured with benchmarking/bench.py), so it is left to the photo.
// Color Noise Reduction 25 comes from the new-photo setup (App.tsx)
export const DEFAULT_PRESET_ID = "builtin:Default";
const DEFAULT_PRESET: Preset = {
  id: DEFAULT_PRESET_ID, name: "Default", group: "Import", builtin: true, rawOnly: true,
  values: { lens_profile: 1, lens_ca: 1 },
};

export const BUILTIN_PRESETS: Preset[] = [DEFAULT_PRESET, ...([
  ["Vivid", { contrast: 15, clarity: 15, vibrance: 30, saturation: 8 }],
  ["Soft", { contrast: -20, highlights: -25, shadows: 25, clarity: -15 }],
  ["Bright & Airy", { exposure: 0.35, highlights: -40, shadows: 30, whites: 20, blacks: 36, vibrance: -10 }],
  ["Moody", { exposure: -0.3, contrast: 20, highlights: -30, shadows: -10, blacks: -35, vibrance: -15, clarity: 10 }],
  ["B&W Contrast", { bw_mode: 1, contrast: 30, clarity: 20, blacks: -32 }],
] as [string, Values][]).map(([name, values]) => ({ id: `builtin:${name}`, name, group: "Basics", values, builtin: true }))];

// preview tiles: one small render per preset or look, on the engine while
// it is otherwise idle. an edit makes them stale; the old tile stays on
// show until its fresh one is ready
export type PreviewJob = { key: string; run: () => Promise<Frame> };

export class PreviewCache {
  private bitmaps = new Map<string, ImageBitmap>();
  private fresh = new Set<string>();
  private queue: PreviewJob[] = [];
  private running = false;
  private version = 0;
  // bumped by clear(): a render that was running then is another photo's
  private generation = 0;
  // bitmaps a caller still draws (a Look pad drag's frames), and those of
  // them replaced or cleared meanwhile: closed when the last hold ends
  private held = new Map<ImageBitmap, number>();
  private retired = new Set<ImageBitmap>();

  // onDrained: each time the renders asked for are done, or dropped
  constructor(private isIdle: () => boolean, private onLoaded: () => void, private onDrained?: () => void) {}

  get(key: string) { return this.bitmaps.get(key); }

  // renders asked for and not yet done
  get pending() { return this.running || this.queue.length > 0; }
  // renders asked for and not yet begun
  get queued() { return this.queue.length; }

  // one of the renders asked for last failed
  failed = false;

  // the bitmap was rendered for the current version, not an earlier one
  isFresh(key: string) { return this.fresh.has(key) && this.bitmaps.has(key); }

  // these, in this order, in place of whatever was waiting
  request(jobs: PreviewJob[]) {
    this.queue = jobs.filter((j) => !this.fresh.has(j.key));
    this.failed = false;
    void this.run();
  }

  // stale: what was waiting is dropped too, as its jobs were made for the
  // old state (sizes, values); the callers request again
  invalidate() { this.version++; this.fresh.clear(); this.queue = []; this.failed = false; }

  // these are shown until rendered again, by the next request for them
  expire(keys: string[]) { for (const k of keys) this.fresh.delete(k); }

  clear() {
    this.invalidate();
    this.generation++;
    for (const b of this.bitmaps.values()) this.retire(b);
    this.bitmaps.clear();
  }

  // keep these open until the returned release is called, even if replaced
  // or cleared meanwhile; each bitmap is up to 1800 px, so a replaced one is
  // closed at once rather than left for the collector
  hold(bitmaps: ImageBitmap[]): () => void {
    for (const b of bitmaps) this.held.set(b, (this.held.get(b) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      for (const b of bitmaps) {
        const n = (this.held.get(b) ?? 1) - 1;
        if (n > 0) { this.held.set(b, n); continue; }
        this.held.delete(b);
        if (this.retired.delete(b)) b.close();
      }
    };
  }

  private retire(b: ImageBitmap) {
    if (this.held.has(b)) this.retired.add(b); else b.close();
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        while (this.queue.length && !this.isIdle()) await new Promise((r) => setTimeout(r, 80));
        // invalidate() or clear() may have emptied the queue during the wait
        const job = this.queue.shift();
        if (!job) break;
        if (this.fresh.has(job.key)) continue;
        const version = this.version, generation = this.generation;
        try {
          const f = await job.run();
          if (generation !== this.generation || version !== this.version) continue;
          const bitmap = await createImageBitmap(new ImageData(f.pixels, f.width, f.height));
          // cleared while it rendered: another photo's, never shown
          if (generation !== this.generation) { bitmap.close(); continue; }
          const old = this.bitmaps.get(job.key);
          if (old && old !== bitmap) this.retire(old);
          this.bitmaps.set(job.key, bitmap);
          if (version === this.version) this.fresh.add(job.key);
          this.onLoaded();
        } catch {
          // a preview that fails keeps its placeholder
          if (version === this.version) this.failed = true;
        }
      }
    } finally {
      this.running = false;
      this.onDrained?.();
    }
  }
}

export function Tile({ bitmap }: { bitmap: ImageBitmap | undefined }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !bitmap) return;
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext("2d")!.drawImage(bitmap, 0, 0);
  }, [bitmap]);
  return <canvas ref={ref} className={`tile-img${bitmap ? "" : " empty"}`} />;
}

const SHUT_KEY = "immage.presets.shut";
const loadShut = (groups: string[]) => {
  try {
    const kept = settings.get(SHUT_KEY);
    if (kept) return new Set<string>(JSON.parse(kept));
  } catch { /* first run */ }
  return new Set(groups);
};

const DEFAULT_GROUP = "User Presets";
const MY_LOOKS = "My Looks";

// what a preset can hold, as the New Preset dialog lists it: Basic by its
// sections, every other panel whole. the point curve goes with the Tone
// Curve, and crop is never part of one, as in Lightroom. a film simulation
// is left out unless asked for, as in Copy Settings: it replaces the
// photo's tone mapper
type Part = { id: string; label: string; controls: string[]; on: boolean };
const OFF_BY_DEFAULT = new Set(["basic:White Balance", "transform", "negative", "film"]);
const HIDDEN_PARTS = new Set(["negative", "film"]);

const PARTS: Part[] = (() => {
  const ids = (sections: { controls: { id: string }[] }[]) =>
    [...new Set(sections.flatMap((s) => s.controls.map((c) => c.id)))];
  const parts: Part[] = [];
  for (const p of panels) {
    if (p.hidden && !HIDDEN_PARTS.has(p.id)) continue;
    if (p.id === "basic") {
      for (const s of p.sections) {
        const id = `basic:${s.title}`;
        parts.push({ id, label: s.title, controls: ids([s]), on: !OFF_BY_DEFAULT.has(id) });
      }
      continue;
    }
    const extra = p.id === "tonecurve" ? panels.filter((q) => q.id === "tonecurve-points") : [];
    parts.push({ id: p.id, label: p.title, controls: ids([...p.sections, ...extra.flatMap((q) => q.sections)]),
                 on: !OFF_BY_DEFAULT.has(p.id) });
  }
  return parts;
})();

export const presetPartLabels = (preset: Pick<Preset, "values" | "customHsl" | "lensName">): string[] => [
  ...PARTS.filter((part) => part.controls.some((id) => preset.values[id] !== undefined)
    || (part.id === "hsl" && preset.customHsl !== undefined)).map((part) => part.label),
  ...(preset.lensName ? [t("dialogs.presets.lensMetadata")] : []),
];

// a tile's menu opens toward the tile's start from its ⋯ button; on a tile
// near the panel's edge it would run past the panel and be cut off, so it
// opens the other way there. on the last rows it opens upward for the same
// reason, or scrolls into view where there is no room above either
function keepMenuInside(menu: HTMLDivElement | null) {
  if (!menu) return;
  const panel = menu.closest(".presets-panel")?.getBoundingClientRect();
  if (!panel) return;
  const r = menu.getBoundingClientRect();
  if (r.left < panel.left) { menu.style.right = "auto"; menu.style.left = "3px"; }
  else if (r.right > panel.right) { menu.style.left = "auto"; menu.style.right = "3px"; }
  let top = 0, bottom = window.innerHeight;
  for (let e = menu.parentElement; e; e = e.parentElement) {
    if (!/auto|scroll|hidden/.test(getComputedStyle(e).overflowY)) continue;
    const clip = e.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  if (r.bottom <= bottom) return;
  menu.style.top = "auto";
  menu.style.bottom = "calc(100% - 3px)";
  if (menu.getBoundingClientRect().top >= top) return;
  menu.style.top = menu.style.bottom = "";
  menu.scrollIntoView({ block: "nearest" });
}

// the presets and looks in the right-hand panel, by group, each as a
// preview of the open image; a click applies one
export function PresetsPanel({ presets, looks, look, disabled, preview, onWant, onApply, onLook, onCreate, onDelete,
                              fold, onAnyOpen, focusMode, onHover, amount, onAmount, onRename, onUpdate,
                              lookAmount, onLookAmount, newPhotos, onNewPhotos, onImport, onExportPreset,
                              onExportLook, onDeleteLook, looksOnly = false }: {
  onImport: () => void;                  // presets or looks from files
  onExportPreset: (p: Preset) => void;
  onExportLook: (l: Look) => void;
  onDeleteLook: (l: Look) => void;
  looksOnly?: boolean;
  newPhotos: string | null;              // the preset new photos get, by id
  onNewPhotos: (id: string | null) => void;
  lookAmount: number;                    // the look's strength, 0-100
  onLookAmount: (v: number) => void;
  // the pointer resting on a tile, for the preview on the image (null: off it)
  onHover: (key: string | null) => void;
  // the strength of the preset last applied, 0-200
  amount: { name: string; value: number } | null;
  onAmount: (v: number) => void;
  onRename: (p: Preset, name: string) => void;
  onUpdate: (p: Preset) => void;
  // the header's collapse/expand-all: each new n shuts or opens every group
  fold: { open: boolean; n: number };
  onAnyOpen: (open: boolean) => void;
  focusMode: boolean;
  presets: Preset[]; looks: Look[]; look: string | null; disabled: boolean;
  preview: (key: string) => ImageBitmap | undefined;
  onWant: (keys: string[]) => void;      // the tiles on show, in order
  onApply: (p: Preset) => void; onLook: (l: Look | null) => void;
  onCreate: () => void; onDelete: (p: Preset) => void;
}) {
  type Group = { title: string; items: ({ kind: "preset"; p: Preset } | { kind: "look"; l: Look })[] };
  const groups = useMemo<Group[]>(() => {
    const byName = <T,>(list: T[], name: (t: T) => string) => [...list].sort((a, b) => name(a).localeCompare(name(b)));
    const user = new Map<string, Preset[]>();
    for (const p of looksOnly ? [] : presets) user.set(p.group, [...(user.get(p.group) ?? []), p]);
    const film = new Map<string, Look[]>();
    for (const l of looks) {
      const g = l.user ? MY_LOOKS : l.group;
      film.set(g, [...(film.get(g) ?? []), l]);
    }
    return [
      ...[...user.entries()].sort(([a], [b]) => (a === "Basics" ? -1 : b === "Basics" ? 1 : a.localeCompare(b)))
        .map(([title, list]) => ({ title, items: byName(list, (p) => p.name).map((p) => ({ kind: "preset" as const, p })) })),
      ...[...film.entries()].sort(([a], [b]) => (a === MY_LOOKS ? -1 : b === MY_LOOKS ? 1 : a.localeCompare(b)))
        .map(([g, list]) => ({ title: g === MY_LOOKS ? g : `Film · ${g}`, items: byName(list, (l) => l.name).map((l) => ({ kind: "look" as const, l })) })),
    ];
  }, [presets, looks, looksOnly]);
  const [shut, setShut] = useState<Set<string>>(() => loadShut(groups.filter((g) => g.title.startsWith("Film")).map((g) => g.title)));
  const [confirming, setConfirming] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);      // the tile whose ⋯ menu is open
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => {
    if (!fold.n) return;
    const next = new Set(fold.open ? [] : groups.map((g) => g.title));
    setShut(next);
    try { settings.set(SHUT_KEY, JSON.stringify([...next])); } catch { /* not kept */ }
  }, [fold.n]);
  useEffect(() => { onAnyOpen(groups.some((g) => !shut.has(g.title))); }, [shut, groups]);
  // the tile last clicked, which the tools above act on, as the Export
  // dialog's act on its chosen preset; else the look that is on
  const [chosen, setChosen] = useState<string | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [arming, setArming] = useState(false);  // the tools' delete, asking once
  const keyOf = (it: Group["items"][number]) => (it.kind === "preset" ? `p:${it.p.id}` : `l:${it.l.path}`);
  const items = groups.flatMap((g) => g.items);
  const pick = items.find((it) => keyOf(it) === chosen)
    ?? items.find((it) => it.kind === "look" && it.l.name === look) ?? null;
  const pickName = pick ? (pick.kind === "preset" ? pick.p.name : pick.l.name) : null;
  const pickMine = pick?.kind === "preset" ? !pick.p.builtin : !!pick?.l.user;

  useEffect(() => {
    onWant(groups.filter((g) => !shut.has(g.title)).flatMap((g) => g.items.map(keyOf)));
  }, [groups, shut]);

  // focus mode and ⌥ as for the Adjustments panels: opening a group alone
  // shuts the rest
  // a tile that goes away (group shut, panel closed) takes no leave event
  // with it, so the hover preview is cleared here
  const hoverRef = useRef(onHover);
  hoverRef.current = onHover;
  useEffect(() => () => hoverRef.current(null), []);
  const toggleGroup = (g: string, alt: boolean) => { hoverRef.current(null); toggleGroupNow(g, alt); };
  const toggleGroupNow = (g: string, alt: boolean) => setShut((s) => {
    const solo = focusMode ? !alt && s.has(g) : alt;
    const openNow = groups.filter((x) => !s.has(x.title));
    let n: Set<string>;
    if (solo) {
      const only = openNow.length === 1 && openNow[0].title === g;
      n = new Set(groups.map((x) => x.title).filter((t) => only || t !== g));
    } else {
      n = new Set(s);
      if (n.has(g)) n.delete(g); else n.add(g);
    }
    try { settings.set(SHUT_KEY, JSON.stringify([...n])); } catch { /* not kept */ }
    return n;
  });

  return (
    <div className="presets-panel">
      {amount && (
        <div className="preset-amount">
          <div className="row">
          <span className="label">{t("dialogs.presets.amount")} <b>{amount.name}</b></span>
            <span className="value">{Math.round(amount.value)}%</span>
          </div>
          <input type="range" min={0} max={200} step={1} value={amount.value}
                 onChange={(e) => onAmount(Number(e.target.value))}
                 onDoubleClick={() => onAmount(100)} />
        </div>
      )}
      <div className="preset-tools" onMouseLeave={() => setArming(false)}>
        {!looksOnly && <button className="tool" disabled={disabled} title={t("dialogs.presets.newFromCurrent")}
                onClick={onCreate}><Plus className="icon" strokeWidth={1.8} /></button>}
        {!looksOnly && <button className="tool" disabled={disabled || pick?.kind !== "preset" || pick.p.builtin}
                title={pick?.kind === "preset" && !pick.p.builtin ? t("dialogs.presets.updateNamed", { name: pickName })
                                                                  : t("dialogs.presets.updateChosen")}
                onClick={() => pick?.kind === "preset" && onUpdate(pick.p)}><Save className="icon" strokeWidth={1.8} /></button>}
        <button className="tool" title={t("dialogs.presets.importHint")}
                onClick={onImport}><FileDown className="icon" strokeWidth={1.8} /></button>
        <button className="tool" disabled={!pick}
                title={pick ? t("dialogs.presets.shareNamed", { name: pickName }) : t("dialogs.presets.exportChosen")}
                onClick={() => pick && (pick.kind === "preset" ? onExportPreset(pick.p) : onExportLook(pick.l))}>
          <Share className="icon" strokeWidth={1.8} /></button>
        <button className={`tool delete${arming ? " armed" : ""}`} disabled={!pickMine}
                title={!pickMine ? t("dialogs.presets.deleteChosen") : arming ? t("dialogs.presets.confirmDeleteNamed", { name: pickName })
                                                                                : t("dialogs.presets.deleteNamed", { name: pickName })}
                onClick={() => {
                  if (!pick || !pickMine) return;
                  if (!arming) { setArming(true); return; }
                  setArming(false);
                  setChosen(null);
                  if (pick.kind === "preset") onDelete(pick.p); else onDeleteLook(pick.l);
                }}><Trash className="icon" strokeWidth={1.8} /></button>
      </div>
      <div className="presets-head">
        <span className="look-chip">
          {t("dialogs.presets.look")}: <b>{look ?? t("dialogs.presets.none")}</b>
          {look && <button title={t("dialogs.presets.removeLook")} disabled={disabled} onClick={() => onLook(null)}>×</button>}
        </span>
      </div>

      {look && (
        <div className="preset-amount">
          <div className="row">
            <span className="label">{t("dialogs.presets.lookAmount")}</span>
            <span className="value">{Math.round(lookAmount)}%</span>
          </div>
          <input type="range" min={0} max={100} step={1} value={lookAmount} disabled={disabled}
                 onChange={(e) => onLookAmount(Number(e.target.value))}
                 onDoubleClick={() => onLookAmount(100)} />
        </div>
      )}
      {groups.map((g) => {
        const open = !shut.has(g.title);
        return (
          <div key={g.title} className="preset-group">
            <GroupHeading label={g.title} count={g.items.length} open={open} onToggle={(alt) => toggleGroup(g.title, alt)} />
            {open && (
              <div className="tiles" onPointerLeave={() => onHover(null)}>
                {g.items.map((it) => {
                  const key = keyOf(it);
                  const name = it.kind === "preset" ? it.p.name : it.l.name;
                  const on = it.kind === "look" ? look === it.l.name : applied === key;
                  return (
                    <div key={key} className={`tile${on ? " on" : ""}${disabled ? " disabled" : ""}`} title={name}
                         onMouseEnter={() => { if (!disabled) onHover(key); }}
                         onMouseLeave={() => {
                           onHover(null);
                           if (confirming === key) setConfirming(null);
                           if (menu === key) setMenu(null);
                         }}
                         onClick={() => {
                           if (disabled || renaming === key) return;
                           onHover(null);
                           setChosen(key);
                           setArming(false);
                           if (it.kind === "preset") { onApply(it.p); setApplied(key); }
                           else onLook(look === it.l.name ? null : it.l);
                         }}>
                      <Tile bitmap={preview(key)} />
                      {renaming === key && it.kind === "preset" ? (
                        <input className="tile-rename" autoFocus defaultValue={it.p.name}
                               onClick={(e) => e.stopPropagation()}
                               onFocus={(e) => e.target.select()}
                               onKeyDown={(e) => {
                                 e.stopPropagation();
                                 if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                 if (e.key === "Escape") setRenaming(null);
                               }}
                               onBlur={(e) => {
                                 const n = e.target.value.trim();
                                 if (renaming && n && n !== it.p.name) onRename(it.p, n);
                                 setRenaming(null);
                               }} />
                      ) : <span className="tile-name">{name}</span>}
                      {it.kind === "preset" && newPhotos === it.p.id && (
                        <span className="tile-badge" title={t("dialogs.presets.appliedToNewPhotos")}>{t("dialogs.presets.newPhotos")}</span>
                      )}
                      {(it.kind === "look" || !it.p.builtin) && renaming !== key && (
                        <button className="more" title={it.kind === "look" ? (it.l.user ? t("dialogs.presets.exportOrDelete") : t("dialogs.presets.export"))
                                                                             : t("dialogs.presets.renameUpdateExportDelete")}
                                onClick={(e) => { e.stopPropagation(); setMenu(menu === key ? null : key); setConfirming(null); }}>⋯</button>
                      )}
                      {menu === key && it.kind === "preset" && (
                        <div className="tile-menu" ref={keepMenuInside} onClick={(e) => e.stopPropagation()}>
                          <button onClick={() => { setMenu(null); setRenaming(key); }}>{t("dialogs.presets.rename")}</button>
                          {!it.p.lensName && !it.p.modulePresets?.length && <button title={t("dialogs.presets.applyNewPhotoHint")}
                                  onClick={() => { setMenu(null); onNewPhotos(newPhotos === it.p.id ? null : it.p.id); }}>
                            {newPhotos === it.p.id ? t("dialogs.presets.stopApplyingNewPhotos") : t("dialogs.presets.applyNewPhotos")}</button>}
                          <button title={t("dialogs.presets.replaceWithCurrentHint")}
                                  onClick={() => { setMenu(null); onUpdate(it.p); }}>{t("dialogs.presets.updateCurrent")}</button>
                          <button title={t("dialogs.presets.saveToShareHint")}
                                  onClick={() => { setMenu(null); onExportPreset(it.p); }}>{t("dialogs.presets.export")}</button>
                          <button className={confirming === key ? "danger" : ""}
                                  onClick={() => {
                                    if (confirming === key) { setMenu(null); setConfirming(null); onDelete(it.p); }
                                    else setConfirming(key);
                                  }}>{confirming === key ? t("dialogs.presets.deleteConfirm") : t("dialogs.presets.delete")}</button>
                        </div>
                      )}
                      {menu === key && it.kind === "look" && (
                        <div className="tile-menu" ref={keepMenuInside} onClick={(e) => e.stopPropagation()}>
                          <button title={t("dialogs.presets.exportLookHint")}
                                  onClick={() => { setMenu(null); onExportLook(it.l); }}>{t("dialogs.presets.export")}</button>
                          {it.l.user && (
                            <button className={confirming === key ? "danger" : ""}
                                    onClick={() => {
                                      if (confirming === key) { setMenu(null); setConfirming(null); onDeleteLook(it.l); }
                                      else setConfirming(key);
                                    }}>{confirming === key ? t("dialogs.presets.deleteConfirm") : t("dialogs.presets.delete")}</button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Lightroom's New Develop Preset dialog: a name, a group, and which
// settings to take from the open image
export function NewPresetDialog({ values, customHsl = [], groups, forNewPhotos = false, lensName, metadata: currentMetadata, moduleChoices = [], startEmpty = false, onSave, onClose }: {
  values: Values; customHsl?: CustomHslColor[]; groups: string[];
  forNewPhotos?: boolean;                // "use for new photos" starts ticked
  lensName?: string;                     // include editable Lens metadata when supplied
  metadata?: PresetMetadata;
  moduleChoices?: ModulePresetChoice[];
  startEmpty?: boolean;
  onSave: (p: Preset, forNewPhotos: boolean) => void; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [forNew, setForNew] = useState(forNewPhotos);
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [selectedMetadata, setSelectedMetadata] = useState<Set<PresetMetadataField>>(() => new Set());
  const [metadata, setMetadata] = useState<PresetMetadata>(() => ({ ...currentMetadata,
    ...(currentMetadata?.lens_override === undefined && lensName !== undefined ? { lens_override: lensName } : {}) }));
  const [locationText, setLocationText] = useState(() => currentMetadata?.location
    ? `${currentMetadata.location.latitude}, ${currentMetadata.location.longitude}` : "");
  const [selectedModules, setSelectedModules] = useState<Map<string, ModulePresetRef>>(() => new Map());
  const [group, setGroup] = useState(groups[0] ?? DEFAULT_GROUP);
  const [on, setOn] = useState<Set<string>>(() => new Set(startEmpty ? [] : PARTS.filter((p) => p.on).map((p) => p.id)));
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);

  const coordinateParts = locationText.trim().split(/[\s,;]+/);
  const latitude = Number(coordinateParts[0]), longitude = Number(coordinateParts[1]);
  const validLocation = coordinateParts.length === 2 && coordinateParts.every((part) => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(part))
    && Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ? { latitude, longitude } : null;
  const invalidMetadata = [...selectedMetadata].some((field) =>
    field === "lens_override" ? !metadata.lens_override?.trim()
      : field === "captureTime" ? !Number.isFinite(captureMillis(metadata.captureTime ?? ""))
      : field === "location" ? !!locationText.trim() && !validLocation : false);

  const toggleMetadata = (field: PresetMetadataField, checked: boolean) => setSelectedMetadata((current) => {
    const next = new Set(current);
    if (checked) next.add(field); else next.delete(field);
    return next;
  });

  const save = () => {
    const picked: Values = {};
    for (const part of PARTS) {
      if (!on.has(part.id)) continue;
      for (const id of part.controls) if (values[id] !== undefined) picked[id] = values[id];
    }
    const pickedMetadata: PresetMetadata = {};
    for (const field of selectedMetadata) {
      if (field === "lens_override") pickedMetadata.lens_override = metadata.lens_override!.trim().slice(0, 255);
      else if (field === "captureTime") pickedMetadata.captureTime = captureStamp(captureMillis(metadata.captureTime!));
      else if (field === "location") pickedMetadata.location = locationText.trim() ? validLocation : null;
      else if (field === "rating" || field === "labels") pickedMetadata[field] = metadata[field] ?? 0;
      else pickedMetadata[field] = metadata[field] ?? "";
    }
    onSave({
      id: crypto.randomUUID(),
      name: name.trim(),
      group: group.trim() || DEFAULT_GROUP,
      values: picked,
      ...(on.has("hsl") ? { customHsl: structuredClone(customHsl) } : {}),
      ...(pickedMetadata.lens_override ? { lensName: pickedMetadata.lens_override } : {}),
      ...(selectedModules.size ? { modulePresets: [...selectedModules.values()] } : {}),
      ...(selectedMetadata.size ? { metadata: pickedMetadata } : {}),
    }, forNew && on.size > 0 && !selectedModules.size && !selectedMetadata.size);
  };
  const ok = name.trim().length > 0 && (on.size > 0 || selectedMetadata.size > 0 || selectedModules.size > 0) && !invalidMetadata;
  const moduleGroups = [...new Map(moduleChoices.map((choice) => [choice.ref.op, choice.moduleLabel])).entries()]
    .sort(([, a], [, b]) => a.localeCompare(b));

  const dialogRef = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="modal new-preset" role="dialog" aria-modal="true" aria-labelledby="new-preset-title" onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        if (e.key === "Enter" && ok) save();
      }}>
        <div className="modal-head"><h2 id="new-preset-title">{t("dialogs.presets.newTitle")}</h2></div>
        <div className="modal-body">
          <div className="row">
            <span className="k">{t("dialogs.presets.name")}</span>
            <input ref={nameRef} className="field" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="row">
            <span className="k">{t("dialogs.presets.group")}</span>
            <input className="field" list="preset-groups" value={group} onChange={(e) => setGroup(e.target.value)} />
            <datalist id="preset-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </div>
          <section className="preset-metadata">
            <button type="button" className="btn preset-metadata-toggle" aria-expanded={metadataOpen}
                    onClick={() => setMetadataOpen((open) => !open)}>
              <ChevronDown className={metadataOpen ? "open" : ""} size={14} />{t("dialogs.metadata.title")}
              {selectedMetadata.size > 0 && <span className="count">{formatNumber(selectedMetadata.size)}</span>}
            </button>
            {metadataOpen && <div className="preset-metadata-fields">
              {METADATA_FIELDS.map((field) => {
                const selected = selectedMetadata.has(field);
                const toggle = (checked: boolean) => toggleMetadata(field, checked);
                const input = field === "title" || field === "description" || field === "creator" || field === "rights" || field === "lens_override"
                  ? <input className="field" aria-label={METADATA_LABELS[field]} maxLength={field === "lens_override" ? 255 : undefined}
                      disabled={!selected} value={metadata[field] as string ?? ""}
                      onChange={(event) => setMetadata((current) => ({ ...current, [field]: event.target.value }))} />
                  : field === "rating"
                    ? <select className="field" aria-label={METADATA_LABELS.rating} disabled={!selected}
                        value={metadata.rating ?? 0} onChange={(event) => setMetadata((current) => ({ ...current, rating: Number(event.target.value) }))}>
                        {[0, 1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>{rating ? t("dialogs.metadata.ratingStars", { count: rating }) : t("dialogs.presets.none")}</option>)}
                      </select>
                    : field === "labels"
                      ? <span className="preset-metadata-labels">{LABEL_COLORS.map((color, index) => {
                          const name = ["red", "yellow", "green", "blue", "purple"][index];
                          const enabled = !!((metadata.labels ?? 0) & (1 << index));
                          return <button key={color} type="button" className={`swatch${enabled ? " on" : ""}`}
                            style={{ background: color }} aria-label={t(`library.menu.label-${name}`)} aria-pressed={enabled} disabled={!selected}
                            onClick={() => setMetadata((current) => ({ ...current, labels: (current.labels ?? 0) ^ (1 << index) }))} />;
                        })}</span>
                      : field === "location"
                        ? <input className="field" aria-label={t("library.location.coordinates")} disabled={!selected}
                            value={locationText} onChange={(event) => setLocationText(event.target.value)} />
                        : <input className="field" type="datetime-local" step="0.001" aria-label={METADATA_LABELS.captureTime} disabled={!selected}
                            min="0001-01-01T00:00:00" max="9999-12-31T23:59:59.999"
                            value={(metadata.captureTime ?? "").replace(/^(\d{4}):(\d{2}):(\d{2}) /, "$1-$2-$3T")}
                            onChange={(event) => {
                              const value = event.target.value;
                              setMetadata((current) => ({ ...current, captureTime: value.length === 16 ? `${value}:00` : value }));
                            }} />;
                return <div className="row preset-metadata-row" key={field}>
                  <label className="check"><input type="checkbox" checked={selected} onChange={(event) => toggle(event.target.checked)} />
                    {METADATA_LABELS[field]}</label>{input}
                  {selected && field === "location" && locationText.trim() && !validLocation && <span className="error">{t("library.location.invalid")}</span>}
                  {selected && field === "captureTime" && !Number.isFinite(captureMillis(metadata.captureTime ?? ""))
                    && <span className="error">{t("dialogs.captureTime.invalidDate")}</span>}
                </div>;
              })}
            </div>}
          </section>
          <h3>{t("dialogs.presets.settings")}</h3>
          <div className="preset-parts">
            {PARTS.map((p) => (
              <label key={p.id} className="row check">
                <input type="checkbox" checked={on.has(p.id)} onChange={(e) => setOn((s) => {
                  const n = new Set(s);
                  if (e.target.checked) n.add(p.id); else n.delete(p.id);
                  return n;
                })} />
                {p.id === "film" ? t("app.panel.filmSimulation") : p.label}
              </label>
            ))}
          </div>
          {moduleGroups.length > 0 && <details className="preset-module-choices">
            <summary>{t("dialogs.presets.modulePresets")}</summary>
            {moduleGroups.map(([op, label]) => {
              const choices = moduleChoices.filter((choice) => choice.ref.op === op);
              const selected = selectedModules.get(op);
              const value = selected ? JSON.stringify(selected) : "";
              return <div className="row" key={op}>
                <span className="k">{label}</span>
                <select className="field" aria-label={label} value={value} onChange={(event) => {
                  const choice = choices.find((item) => JSON.stringify(item.ref) === event.target.value);
                  setSelectedModules((current) => {
                    const next = new Map(current);
                    if (choice) next.set(op, choice.ref); else next.delete(op);
                    return next;
                  });
                }}>
                  <option value="">{t("dialogs.presets.noModulePreset")}</option>
                  {choices.map((choice) => <option key={JSON.stringify(choice.ref)} value={JSON.stringify(choice.ref)}>{choice.presetLabel}</option>)}
                </select>
              </div>;
            })}
          </details>}
          <div className="row">
            <button className="btn small" onClick={() => setOn(new Set(PARTS.map((p) => p.id)))}>{t("dialogs.presets.checkAll")}</button>
            <button className="btn small" onClick={() => setOn(new Set())}>{t("dialogs.presets.checkNone")}</button>
          </div>
          {on.size > 0 && !selectedModules.size && !selectedMetadata.size && <label className="row check" title={t("dialogs.presets.applyNewPhotoHint")}>
            <input type="checkbox" checked={forNew} onChange={(e) => setForNew(e.target.checked)} />
            {t("dialogs.presets.useForNewPhotos")}
          </label>}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
          <button className="btn primary" disabled={!ok} onClick={save}>{t("dialogs.presets.create")}</button>
        </div>
      </div>
    </div>
  );
}
