import { useAgxProfiles } from "./agxProfiles";
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the app's preferences, behind the rail's gear (⌘,): settings that belong
// to the app rather than to any photo, a tab per subject
import { TetheringPrefs, type OmTransport, type useOmPairing } from "./TetheringPrefs";
import { Camera } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { currentMemoryBudget, refreshMemoryBudget } from "./memoryBudget";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { cmd, keys } from "./keys";
import { filterPrefEntries, type PrefsSearchEntry } from "./prefsSearch";
import { PROFILE_GROUPS } from "./manifest";
import { ThemePrefs } from "./ThemePrefs";
import { storeFilledSliders, useFilledSliders } from "./filledSliders";
import { CachePrefs } from "./CachePrefs";
import { ClipPrefs } from "./SearchPrefs";
import { AiModelsPrefs } from "./AiModelsPrefs";
import { FacesPrefs } from "./FacesPrefs";
import { CullLearnPrefs } from "./CullLearnPrefs";
import { MapSearchPrefs } from "./MapSearchPrefs";
import { Chevron, Collapse } from "./Collapse";
import { ImmichPrefs } from "./ImmichPrefs";
import { MorfPhotoPrefs } from "./MorfPhotoPrefs";
import { ModulePrefs } from "./ModulePrefs";
import { KeywordChips, KeywordInput, parseKeyword, EDITED_KEYWORDS_KEY, loadEditedKeywords } from "./Keywording";
import { PluginPrefs } from "./PluginPrefs";
import type { PluginConfig } from "./plugins";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { AssistantPrefs } from "./AssistantPrefs";
import { SegmentedControl } from "./SegmentedControl";
import { useDialogFocus } from "./useDialogFocus";
import { BackupDialog, type BackupMode } from "./BackupDialog";
import { CatalogPrefs } from "./CatalogPrefs";
import { DEFAULT_PRESET_ID, type Preset } from "./Presets";
import { setTourSeen, tourSeen } from "./tourSeen";
import { OVERLAY_COLORS, OVERLAY_OPACITY, type Rgb } from "./masks";
import { loadSharedFrames, sharedFramesAvailable, storeSharedFrames } from "./sharedFrames";
import { loadScreenScale, screenScale, storeScreenScale, loadSettledScale, storeSettledScale } from "./pixelRatio";
import { checkForUpdate, lastChecked, loadAutoCheck, storeAutoCheck, useUpdate, type UpdateState } from "./updates";

import { loadNewPhotosProfile, storeNewPhotosProfile, loadNewPhotosLensMethod, storeNewPhotosLensMethod, loadNewPhotosJpegCrop, storeNewPhotosJpegCrop } from "./profileDefault";
import { FOCUS_MODE_KEY, settings } from "./settings";
import { loadThumbThreads, storeThumbThreads, THUMB_THREADS } from "./library";
export { loadHiddenModules, storeHiddenModules } from "./hiddenModules";
import { LOCALES, SYSTEM, startupLanguage, loadLanguage, storeLanguage, t } from "./i18n";
import { AiDenoiseModeSwitch } from "./AiDenoiseMode";
import { loadKeywordLanguage, SAME, storeKeywordLanguage } from "./keywordLanguage";
import { gpuName } from "./gpuCheck";
import { commands, type AccelProvider, type GpuEditState, type Licenses, type OpenclStatus, type ResourceLevels, type WebviewRenderer } from "./commands";
export { loadNewPhotosProfile, loadNewPhotosLensMethod } from "./profileDefault";
export { EXP_COMP_LIMIT, loadAutoToneNew, loadExposureCompNew, loadNewPhotosNonRaw, loadUndoCameraBias, storeUndoCameraBias } from "./profileDefault";
import { EXP_COMP_LIMIT, loadAutoToneNew, loadExposureCompEv, loadExposureCompOn, loadNewPhotosNonRaw, loadUndoCameraBias, storeAutoToneNew, storeUndoCameraBias, storeExposureComp,
         storeNewPhotosNonRaw } from "./profileDefault";

// the warning on opening the Negative panel, which says what converting
// turns off; its own "don't warn me again" box sets the same thing
const NEG_WARN_KEY = "immage.negWarn";
export function loadNegWarn(): boolean {
  try { return settings.get(NEG_WARN_KEY) !== "0"; } catch { return true; }
}
export function storeNegWarn(on: boolean) {
  try { settings.set(NEG_WARN_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}

// the Input and Working Profiles last chosen in the Negative panel, each on
// its own; a conversion of a photo still on its default profiles uses them
export type NegProfiles = { input?: number; working?: number };
const NEG_PROFILES_KEY = "immage.negProfiles";
export function loadNegProfiles(): NegProfiles {
  try {
    const v = JSON.parse(settings.get(NEG_PROFILES_KEY) ?? "{}");
    const out: NegProfiles = {};
    for (const role of ["input", "working"] as const)
      if (Number.isFinite(v?.[role])) out[role] = v[role];
    return out;
  } catch { return {}; }
}
export function storeNegProfile(role: "input" | "working", id: number) {
  try { settings.set(NEG_PROFILES_KEY, JSON.stringify({ ...loadNegProfiles(), [role]: id })); }
  catch { /* not kept */ }
}

// what Export to Library writes for a converted negative or a film
// simulation; the Negative and Film Simulation panels set it too. the key
// keeps the name it had when only negatives used it
export type NegativeExportFormat = "dng" | "tiff";
const NEG_EXPORT_KEY = "immage.negativeExportFormat";
export function loadNegativeExportFormat(): NegativeExportFormat {
  try { return settings.get(NEG_EXPORT_KEY) === "tiff" ? "tiff" : "dng"; }
  catch { return "dng"; }
}
export function storeNegativeExportFormat(format: NegativeExportFormat) {
  try { settings.set(NEG_EXPORT_KEY, format); } catch { /* not kept */ }
}

// keywords a photo gets once Immage saves it as edited, and loses when it is
// unedited again, so Immich, which reads them from the sidecar, can filter
// on them; none unless set
export { loadEditedKeywords };
function storeEditedKeywords(v: string[]) {
  try { settings.set(EDITED_KEYWORDS_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}

// the copyright and creator a photo gets once Immage saves it as edited,
// where it has none of its own; {year} is the year it was taken
const EDITED_META_KEY = "immage.editedMeta";
export type EditedMeta = { rights: string; creator: string };
export function loadEditedMeta(): EditedMeta {
  try {
    const v = JSON.parse(settings.get(EDITED_META_KEY) ?? "null");
    return { rights: typeof v?.rights === "string" ? v.rights : "",
             creator: typeof v?.creator === "string" ? v.creator : "" };
  } catch { return { rights: "", creator: "" }; }
}
// as they read on a photo taken at `datetime` (EXIF's "YYYY:MM:DD ...")
export function editedMetaFor(datetime: string | undefined): EditedMeta {
  const wanted = loadEditedMeta();
  const year = /^\d{4}/.exec(datetime ?? "")?.[0] ?? String(new Date().getFullYear());
  const read = (text: string) => text.trim().replace(/\{year\}/g, year);
  return { rights: read(wanted.rights), creator: read(wanted.creator) };
}
function storeEditedMeta(v: EditedMeta) {
  try { settings.set(EDITED_META_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}

// the workspace: the viewer's canvas, and Lightroom's solo mode, where
// opening a panel closes the others
export type Canvas = "dark" | "gray" | "white";
// in the order L steps through them
export const CANVASES: readonly Canvas[] = ["dark", "gray", "white"];
const OPEN_GENERATED_KEY = "immage.openGenerated";
export function loadOpenGenerated(): boolean {
  try { return settings.get(OPEN_GENERATED_KEY) !== "0"; } catch { return true; }
}
export function storeOpenGenerated(on: boolean) {
  try { settings.set(OPEN_GENERATED_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
const LOUPE_KEY = "immage.loupe";
export function loadLoupe(): boolean {
  try {
    const v = settings.get(LOUPE_KEY);
    return v === null ? PROFILES[loadPreview()].loupe : v === "1";
  } catch { return false; }
}
export function storeLoupe(on: boolean) {
  try { settings.set(LOUPE_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
const CANVAS_KEY = "immage.canvas";
export function loadCanvas(): Canvas {
  try {
    const v = settings.get(CANVAS_KEY);
    return CANVASES.find((c) => c === v) ?? "dark";
  } catch { return "dark"; }
}
export function storeCanvas(v: Canvas) {
  try { settings.set(CANVAS_KEY, v); } catch { /* not kept */ }
}
// the masks' overlay on the photo: one of OVERLAY_COLORS or the custom
// color, which is kept while a preset is chosen; darktable's yellow unless set
export type OverlayColor = { pick: keyof typeof OVERLAY_COLORS | "custom"; custom: string; opacity: number };
const OVERLAY_COLOR_KEY = "immage.overlayColor";
export function loadOverlayColor(): OverlayColor {
  try {
    const v = JSON.parse(settings.get(OVERLAY_COLOR_KEY) ?? "null");
    return { pick: v?.pick === "red" || v?.pick === "custom" ? v.pick : "yellow",
             custom: /^#[0-9a-f]{6}$/i.test(v?.custom) ? v.custom : "#33ccff",
             opacity: Number.isFinite(v?.opacity) ? Math.min(100, Math.max(10, Math.round(v.opacity))) : OVERLAY_OPACITY };
  } catch { return { pick: "yellow", custom: "#33ccff", opacity: OVERLAY_OPACITY }; }
}
export function storeOverlayColor(v: OverlayColor) {
  try { settings.set(OVERLAY_COLOR_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}
export function maskOverlayRgb(v: OverlayColor): Rgb {
  if (v.pick !== "custom") { const [r, g, b] = OVERLAY_COLORS[v.pick]; return [r, g, b, v.opacity]; }
  const n = parseInt(v.custom.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255, v.opacity];
}
// the guides drawn over the photo (the crop frame and its grid, the
// straighten line, Transform's grid and guides, the vignette's and a mask
// shape's, a box being picked): white unless set, each with a dark edge
// under it so it shows on a light photo or canvas too
export const GUIDE_COLORS = { white: [255, 255, 255] as Rgb, yellow: OVERLAY_COLORS.yellow, red: OVERLAY_COLORS.red };
export type GuideColor = { pick: keyof typeof GUIDE_COLORS | "custom"; custom: string };
const GUIDE_COLOR_KEY = "immage.guideColor";
export function loadGuideColor(): GuideColor {
  try {
    const v = JSON.parse(settings.get(GUIDE_COLOR_KEY) ?? "null");
    return { pick: v?.pick in GUIDE_COLORS || v?.pick === "custom" ? v.pick : "white",
             custom: /^#[0-9a-f]{6}$/i.test(v?.custom) ? v.custom : "#33ccff" };
  } catch { return { pick: "white", custom: "#33ccff" }; }
}
export function storeGuideColor(v: GuideColor) {
  try { settings.set(GUIDE_COLOR_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}
export function guideRgb(v: GuideColor): Rgb {
  if (v.pick !== "custom") return GUIDE_COLORS[v.pick];
  const n = parseInt(v.custom.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
// the wheel over a slider moves it only when this is on; off, the panel
// scrolls past it, as in Lightroom, and an edit cannot change by accident
const SLIDER_SCROLL_KEY = "immage.sliderScroll";
export function loadSliderScroll(): boolean {
  try { return settings.get(SLIDER_SCROLL_KEY) === "1"; } catch { return false; }
}
function storeSliderScroll(on: boolean) {
  try { settings.set(SLIDER_SCROLL_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
// how far a wheel click moves a slider, as a share of its range; 1% unless set
const SLIDER_SCROLL_STEP_KEY = "immage.sliderScrollStep";
const SCROLL_STEPS = [0.0025, 0.005, 0.01, 0.02, 0.04];
export function loadSliderScrollStep(): number {
  try {
    const v = Number(settings.get(SLIDER_SCROLL_STEP_KEY));
    return SCROLL_STEPS.includes(v) ? v : 0.01;
  } catch { return 0.01; }
}
function storeSliderScrollStep(v: number) {
  try { settings.set(SLIDER_SCROLL_STEP_KEY, String(v)); } catch { /* not kept */ }
}

// how much the photo gives up while it is being edited, for speed. a profile
// is a set of defaults for a class of machine: Quality drags at full size,
// Balanced at 75%, Performance at 50% with drafts that may shrink to 50% and
// the detail loupe on. every profile leaves Grain and diffuse (Texture,
// Sharpening) out of drag frames and the idle base. each value can then be
// changed under Advanced, and Reset returns to the profile's. export is never
// affected
export type Preview = "quality" | "balanced" | "performance";
const PREVIEW_KEY = "immage.preview";
// before Preview, a switch for drag drafts: off is Quality's behavior
const DRAG_DRAFTS_KEY = "immage.dragDrafts";
export function loadPreview(): Preview {
  try {
    const v = settings.get(PREVIEW_KEY);
    if (v === "quality" || v === "balanced" || v === "performance") return v;
    return settings.get(DRAG_DRAFTS_KEY) === "0" ? "quality" : "balanced";
  } catch { return "balanced"; }
}
export function storePreview(v: Preview) {
  try { settings.set(PREVIEW_KEY, v); } catch { /* not kept */ }
}

// what choosing a profile sets (draft time is the same for all three). a
// value never stored follows the profile in use
export const PROFILES: Record<Preview, { size: number; smallest: number; target: number; loupe: boolean }> = {
  quality: { size: 1, smallest: 1, target: 60, loupe: false },
  balanced: { size: 0.75, smallest: 1, target: 60, loupe: false },
  performance: { size: 0.5, smallest: 0.5, target: 60, loupe: true },
};

// drag frames' size, as a share of the photo's: the profile's, or as set
export const BALANCED_PREVIEW_SIZES: readonly number[] = [0.5, 0.75, 1];
const BALANCED_SIZE_KEY = "immage.balancedPreviewSize";
export function loadBalancedPreviewSize(): number {
  try { const size = Number(settings.get(BALANCED_SIZE_KEY));
    return BALANCED_PREVIEW_SIZES.includes(size) && settings.get(BALANCED_SIZE_KEY) !== null
      ? size : PROFILES[loadPreview()].size; }
  catch { return PROFILES.balanced.size; }
}
export function storeBalancedPreviewSize(v: number) {
  try { settings.set(BALANCED_SIZE_KEY, String(v)); } catch { /* not kept */ }
}

// how long darktable may take on a drag's draft before the next is smaller,
// and how small it may get each way (Session.draftView): 60 ms and the
// profile's smallest unless set
export const DRAFT_TARGETS = [40, 60, 80, 120] as const;
export const DRAFT_SMALLEST = [1, 0.7, 0.5] as const;
const DRAFT_TARGET_KEY = "immage.draftTarget";
const DRAFT_SMALLEST_KEY = "immage.draftSmallest";
export function loadDraftTarget(): number {
  try {
    const v = Number(settings.get(DRAFT_TARGET_KEY));
    return (DRAFT_TARGETS as readonly number[]).includes(v) ? v : 60;
  } catch { return 60; }
}
export function storeDraftTarget(v: number) {
  try { settings.set(DRAFT_TARGET_KEY, String(v)); } catch { /* not kept */ }
}
// edits run on the CPU (Edit on the GPU off, or after a GPU crash): a
// slider's draft there took 110-440 ms at Balanced's size on an i7-9750H,
// so Balanced lets a slow drag's drafts step down to half size, as
// Performance does. set by App at each photo's open from what the engine
// runs on, and kept for the next start, so a first open knows it too
const CPU_EDITS_KEY = "immage.cpuEdits";
let cpuEdits = (() => { try { return settings.get(CPU_EDITS_KEY) === "1"; } catch { return false; } })();
export function setCpuEdits(on: boolean) {
  cpuEdits = on;
  try { settings.set(CPU_EDITS_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
export const editsOnCpu = () => cpuEdits;
const defaultSmallest = (p: Preview) => p === "balanced" && cpuEdits ? 0.5 : PROFILES[p].smallest;
export function loadDraftSmallest(): number {
  try {
    const v = Number(settings.get(DRAFT_SMALLEST_KEY));
    return (DRAFT_SMALLEST as readonly number[]).includes(v) && settings.get(DRAFT_SMALLEST_KEY) !== null
      ? v : defaultSmallest(loadPreview());
  } catch { return defaultSmallest("balanced"); }
}
export function storeDraftSmallest(v: number) {
  try { settings.set(DRAFT_SMALLEST_KEY, String(v)); } catch { /* not kept */ }
}

// how many photos have their raws decoded ahead (App.tsx, prefetchNext):
// in the direction last stepped, and as many behind it with `both`.
// darktable's cache keeps 8 decoded raws, or 5 on a small machine, where the
// engine decodes only the first 4 it is sent (main.c, _cmd_prefetch). one ahead unless set
export const READ_AHEAD_MAX = 3;
const READ_AHEAD_KEY = "immage.readAhead";
export type ReadAhead = { count: number; both: boolean };
export function loadReadAhead(): ReadAhead {
  try {
    const v = JSON.parse(settings.get(READ_AHEAD_KEY) ?? "null");
    const count = Number(v?.count ?? 1);
    return { count: Number.isInteger(count) && count >= 0 && count <= READ_AHEAD_MAX ? count : 1, both: !!v?.both };
  } catch { return { count: 1, both: false }; }
}
export function storeReadAhead(v: ReadAhead) {
  try { settings.set(READ_AHEAD_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}

// darktable's resource level, kept by the Rust side for the engine's next
// start (engine.rs, resource_level)
type Resources = "small" | "default" | "large";
type RendererMode = "auto" | "mesa" | "nvidia";

// a RAW+JPEG pair as one photo in the filmstrip, rated, rejected and
// deleted together; off, each file stands alone
const STACK_PAIRS_KEY = "immage.stackPairs";
export function loadStackPairs(): boolean {
  try { return settings.get(STACK_PAIRS_KEY) === "1"; } catch { return false; }
}
export function storeStackPairs(on: boolean) {
  try { settings.set(STACK_PAIRS_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
// the grid view's cell height in CSS pixels, anywhere from GRID_SIZE_MIN to
// GRID_SIZE_MAX, remembered; in the grid the toolbar's zoom slider sets it,
// ⌘+ and ⌘- ease it and a pinch or ⌘ wheel zooms it freely. the thumbnails come from the mipmap that holds a 240 pixel square
// (library.ts THUMB_SIZE), 450 pixels tall, so the largest size stays sharp at 1x
const GRID_SIZE_KEY = "immage.gridSize";
export const GRID_SIZE_MIN = 120;
export const GRID_SIZE_MAX = 400;
export const GRID_SIZE_DEFAULT = 200;
export const clampGridSize = (v: number) => Math.min(GRID_SIZE_MAX, Math.max(GRID_SIZE_MIN, v));
export function loadGridSize(): number {
  try {
    const v = Number(settings.get(GRID_SIZE_KEY));
    return Number.isFinite(v) && v > 0 ? clampGridSize(v) : GRID_SIZE_DEFAULT;
  } catch { return GRID_SIZE_DEFAULT; }
}
export function storeGridSize(v: number) {
  try { settings.set(GRID_SIZE_KEY, String(v)); } catch { /* not kept */ }
}

// Lightroom's Auto Hide & Show for the side panels, and which are pinned
// open; both remembered
const AUTO_HIDE_KEY = "immage.autoHide";
const PINS_KEY = "immage.pins";
export type Pins = { left: boolean; right: boolean; strip: boolean };
export function loadAutoHide(): boolean {
  try { return settings.get(AUTO_HIDE_KEY) === "1"; } catch { return false; }
}
export function storeAutoHide(on: boolean) {
  try { settings.set(AUTO_HIDE_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}
export type PanelPins = Pins & { find: boolean };
export function loadPins(): PanelPins {
  try {
    const v = JSON.parse(settings.get(PINS_KEY) ?? "null");
    return { left: !!v?.left, right: !!v?.right, strip: !!v?.strip, find: !!(v?.find ?? v?.right) };
  } catch { return { left: false, right: false, strip: false, find: false }; }
}
export function storePins(p: PanelPins) {
  try { settings.set(PINS_KEY, JSON.stringify(p)); } catch { /* not kept */ }
}

// on unless turned off
export function loadFocusMode(): boolean {
  try { return settings.get(FOCUS_MODE_KEY) !== "0"; } catch { return true; }
}
export function storeFocusMode(on: boolean) {
  try { settings.set(FOCUS_MODE_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}

// Simple's sliders, or Advanced's darktable modules; Simple unless chosen
export type EditMode = "simple" | "advanced";
const EDIT_MODE_KEY = "immage.editMode";
export function loadEditMode(): EditMode {
  try { return settings.get(EDIT_MODE_KEY) === "advanced" ? "advanced" : "simple"; } catch { return "simple"; }
}
export function storeEditMode(v: EditMode) {
  try { settings.set(EDIT_MODE_KEY, v); } catch { /* not kept */ }
}

// AI acceleration: the GPU provider and device AI upscaling runs on, as
// darktable's own setting; the engine lists what this computer has
export type { AccelProvider } from "./commands";
export type AccelChoice = { provider: string; device: number };
const ACCEL_KEY = "immage.aiAccel";
export function loadAccel(): AccelChoice {
  try {
    const v = JSON.parse(settings.get(ACCEL_KEY) ?? "null");
    if (v && typeof v.provider === "string") return { provider: v.provider, device: Number(v.device ?? -1) };
  } catch { /* the default */ }
  return { provider: "auto", device: -1 };
}
export function storeAccel(v: AccelChoice) {
  try { settings.set(ACCEL_KEY, JSON.stringify(v)); } catch { /* not kept */ }
}

export type PrefsTab = "photos" | "modules" | "immich" | "morfphoto" | "faces" | "plugins" | "general" | "performance" | "tethering" | "about";
type Tab = PrefsTab;

const svg = (body: React.ReactNode) => (
  <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
       strokeLinecap="round" strokeLinejoin="round">{body}</svg>
);
const TABS: [Tab, string, React.ReactNode][] = [
  ["general", t("prefs.tab.general"), svg(<><circle cx="12" cy="12" r="3" /><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" /></>)],
  ["performance", t("prefs.tab.performance"), svg(<><path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0" /><path d="m12 13 3.5-4.5" /><circle cx="12" cy="13" r="1.3" /></>)],
  ["photos", t("prefs.tab.photos"), svg(<><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><circle cx="9" cy="10" r="1.6" />
    <path d="m4 17 5-4.5 3.5 3 2.5-2 4.5 3.5" /></>)],
  ["modules", t("prefs.tab.modules"), svg(<><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><path d="M17 13.5v7M13.5 17h7" /></>)],
  ["immich", t("prefs.tab.immich"), svg(<><path d="M7 17.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.46A3.75 3.75 0 0 1 17.25 17.5z" />
    <path d="M12 10.5v5M9.8 12.7 12 10.5l2.2 2.2" /></>)],
  ["morfphoto", t("prefs.tab.morfphoto"), svg(<><rect x="4" y="4" width="16" height="7" rx="1.5" />
    <rect x="4" y="13" width="16" height="7" rx="1.5" /><path d="M7.5 7.5h.1M7.5 16.5h.1M12 7.5h4.5M12 16.5h4.5" /></>)],
  ["tethering", t("prefs.tab.tethering"), <Camera className="icon" size={24} strokeWidth={1.7} />],
  ["faces", t("prefs.tab.faces"), svg(<><circle cx="12" cy="10" r="3.2" /><path d="M6.5 19c.5-3 2.6-4.8 5.5-4.8s5 1.8 5.5 4.8" /><path d="M3.5 8V4.5H7M17 4.5h3.5V8M3.5 16v3.5H7M17 19.5h3.5V16" /></>)],
  ["plugins", t("prefs.tab.plugins"), svg(<path d="M9.5 4.5a2 2 0 0 1 4 0V6H17a1 1 0 0 1 1 1v3.5h-1.5a2 2 0 0 0 0 4H18V18a1 1 0 0 1-1 1h-3.5v-1.5a2 2 0 0 0-4 0V19H6a1 1 0 0 1-1-1v-3.5h1.5a2 2 0 0 0 0-4H5V7a1 1 0 0 1 1-1h3.5z" />)],
  ["about", t("prefs.tab.about"), svg(<><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5M12 7.6v.2" /></>)],
];

// where Immage's source is published, which the GPL requires anyone given
// the app to be able to get: the tag each release is built from
const SOURCE_URL = "https://github.com/Rhettus/immage";
const sourceUrl = (app?: string) => (app ? `${SOURCE_URL}/tree/v${app}` : SOURCE_URL);
// darktable's source at what the engine was built from: the commit its
// version names ("5.7.0+1428~g2747ed2a0d"), or a release's tag ("5.8.0")
const DARKTABLE_URL = "https://github.com/darktable-org/darktable";
function darktableUrl(version?: string) {
  const commit = /~g([0-9a-f]{7,})/.exec(version ?? "");
  if (commit) return `${DARKTABLE_URL}/tree/${commit[1]}`;
  const release = /^(\d+\.\d+\.\d+)$/.exec(version?.replace(/-dirty$/, "") ?? "");
  return release ? `${DARKTABLE_URL}/tree/release-${release[1]}` : DARKTABLE_URL;
}
// Preferences > About: the homepage, Discord and GitHub, as icons under the version
const ABOUT_LINKS: [string, string, React.ReactNode][] = [
  [t("prefs.link.home"), "https://immage.photo", svg(<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.6 3.5 5.4 3.5 8.5s-1 5.900-3.500 8.500c-2.500-2.600-3.500-5.400-3.500-8.500s1-5.900 3.500-8.500z" /></>)],
  [t("prefs.link.discord"), "https://discord.gg/hzNvDRfpyV", svg(<><path d="M7 6.500c3-1.300 7-1.300 10 0 1.800 2.700 2.600 5.400 2.500 8.500-1.200.9-2.400 1.400-3.700 1.800l-.9-1.500M7 6.500C5.200 9.200 4.400 11.900 4.500 15c1.200.9 2.400 1.400 3.700 1.800l.9-1.500" /><circle cx="9.500" cy="12" r=".9" /><circle cx="14.500" cy="12" r=".9" /></>)],
  [t("prefs.link.github"), "https://github.com/Rhettus/immage", svg(<path d="M9 19c-4 1.200-4-2-6-2.500m12 4.500v-3.100a2.700 2.700 0 0 0-.8-2.100c2.600-.3 5.300-1.300 5.300-5.700a4.400 4.400 0 0 0-1.200-3.100 4.100 4.100 0 0 0-.1-3.100s-1-.3-3.200 1.200a11 11 0 0 0-5.800 0C7.100 3.800 6.100 4.100 6.100 4.100a4.100 4.100 0 0 0-.1 3.100A4.400 4.400 0 0 0 4.800 10.300c0 4.400 2.700 5.400 5.300 5.700a2.700 2.700 0 0 0-.8 2.100V21" />)],
];

// what the last check found, for About's row
function updateHint(state: UpdateState, app?: string): string {
  switch (state.kind) {
    case "checking": return t("prefs.update.checking");
    case "current": return t("prefs.update.current", { version: app ?? "" });
    case "available": case "downloading": case "installing": return t("prefs.update.available", { version: state.update.version });
    case "failed": return state.update ? t("prefs.update.available", { version: state.update.version }) : t("prefs.update.failed", { message: state.message });
    default: {
      const last = lastChecked();
      return last ? t("prefs.update.last", { date: new Date(last).toLocaleString() }) : t("prefs.update.never");
    }
  }
}
// a license text over Preferences, taking Escape before Preferences does
function LicenseText({ title, text, onClose }: { title: string; text: string; onClose: () => void }) {
  const dialogRef = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="modal license-view" role="dialog" aria-modal="true" aria-labelledby="license-view-title">
        <div className="modal-head"><h2 id="license-view-title">{title}</h2></div>
        <div className="modal-body"><pre>{text}</pre></div>
        <div className="modal-foot"><button className="btn primary" onClick={onClose}>{t("prefs.done")}</button></div>
      </div>
    </div>
  );
}

// the renderer a window is running on, as Preferences names it
function rendererName(active: string): string {
  return ({ mesa: "Mesa", nvidia: "NVIDIA", system: t("prefs.renderer.system"), environment: t("prefs.renderer.environment") } as Record<string, string>)[active] ?? active;
}

function buildPrefSearchEntries(): PrefsSearchEntry[] {
  return [
    // General
    { tab: "general", cardTitle: t("prefs.card.editing"), label: t("prefs.row.editmode"), summary: t("prefs.row.editmode.summary"), rowId: "Editing mode", keywords: "simple advanced darktable" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("library.theme.label"), summary: t("library.theme.hint"), rowId: "Theme", keywords: "dark light appearance color" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.filledsliders"), summary: t("prefs.row.filledsliders.summary"), rowId: "Filled sliders", keywords: "knob zero mark look pad appearance" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.language"), summary: t("prefs.language.hint"), rowId: "Language", keywords: "locale translation" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.canvas"), summary: t("prefs.row.canvas.summary"), rowId: "Canvas", keywords: "background dark gray white" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.overlaycolor"), summary: t("prefs.row.overlaycolor.summary"), rowId: "Overlay color", keywords: "mask yellow red custom" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.opacity"), rowId: "Overlay opacity", keywords: "mask transparency" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.guidecolor"), summary: t("prefs.row.guidecolor.summary"), rowId: "Guide color", keywords: "crop grid lines" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.focus"), summary: keys(t("prefs.row.focus.summary")), rowId: "Focus mode", keywords: "solo panels" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.autohide"), summary: t("prefs.row.autohide.summary"), rowId: "Auto-hide panels" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.scroll"), summary: t("prefs.row.scroll.summary"), rowId: "Scroll adjusts sliders", keywords: "wheel mouse" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.scrollstep"), rowId: "Scroll amount", keywords: "wheel slider step" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.opengen"), summary: t("prefs.row.opengen.summary"), rowId: "Open generated photos", keywords: "hdr panorama denoise" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.aidenoise"), summary: t("prefs.row.aidenoise.summary"), rowId: "AI Denoise", keywords: "in place dng generative remove ai denoise" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.posformat"), summary: t("prefs.row.posformat.summary"), rowId: "Generated positive format", keywords: "dng tiff negative film" },
    { tab: "general", cardTitle: t("prefs.card.workspace"), label: t("prefs.row.negwarn"), summary: t("prefs.row.negwarn.summary"), rowId: "Warn before converting a negative", keywords: "film negative" },
    { tab: "general", cardTitle: t("mapkey.card"), label: t("mapkey.row"), rowId: "Place search", keywords: "map location gps" },
    { tab: "general", cardTitle: t("prefs.card.library"), label: t("prefs.row.stack"), summary: t("prefs.row.stack.summary"), rowId: "Stack RAW+JPEG pairs as one photo", keywords: "raw jpeg pair" },
    { tab: "general", cardTitle: t("library.clip.title"), label: t("library.cache.model"), card: "local-search", keywords: "clip smart search ai" },
    { tab: "general", cardTitle: t("aimodels.title"), label: t("aimodels.title"), summary: t("aimodels.lead"), card: "ai-models", keywords: "ai models depth face lama mask remove" },
    { tab: "general", cardTitle: t("prefs.card.cullLearn"), label: t("prefs.row.cullMergeConfirm"), summary: t("prefs.row.cullMergeConfirm.hint"), rowId: "Confirm merging dragged sets", keywords: "auto cull sets" },
    { tab: "general", cardTitle: t("prefs.card.cullLearn"), label: t("prefs.row.cullLearn"), summary: t("prefs.row.cullLearn.hint"), rowId: "Learn from my reviews", keywords: "auto cull learning" },
    { tab: "general", cardTitle: t("prefs.card.startup"), label: t("prefs.row.tour"), summary: t("prefs.row.tour.hint"), rowId: "Quick start guide", keywords: "tour onboarding" },
    { tab: "general", cardTitle: t("prefs.card.assistant"), label: t("prefs.row.assistant"), summary: t("prefs.row.assistant.hint"), rowId: "Let an assistant edit the open photo", card: "assistant", keywords: "mcp ai assistant" },
    { tab: "general", cardTitle: t("prefs.card.assistant"), label: t("prefs.row.assistantLibrary"), summary: t("prefs.row.assistantLibrary.hint"), rowId: "Let assistants see your library", card: "assistant", keywords: "mcp ai assistant library books photo book folders" },
    { tab: "general", cardTitle: t("prefs.card.assistant"), label: t("prefs.row.assistantApps"), summary: t("prefs.row.assistantApps.hint"), rowId: "Connect AI apps", card: "assistant", keywords: "mcp ai assistant connect claude desktop code codex chatgpt gemini antigravity cursor windsurf lm studio vs code setup command" },
    { tab: "general", cardTitle: t("catalog.prefs.title"), label: t("catalog.prefs.autoIndex"), rowId: "Automatic indexing", card: "catalog", keywords: "catalog index" },
    { tab: "general", cardTitle: t("catalog.prefs.title"), label: t("library.cache.background"), rowId: "Background analysis", card: "catalog", keywords: "smart search pause resume background" },
    { tab: "general", cardTitle: t("catalog.prefs.title"), label: t("catalog.prefs.clearEmbeddings"), rowId: "Clear embeddings", card: "catalog", keywords: "smart search embeddings analysis clear" },
    { tab: "general", cardTitle: t("catalog.prefs.title"), label: t("catalog.prefs.excluded"), rowId: "Excluded folders", card: "catalog" },
    { tab: "general", cardTitle: t("catalog.prefs.title"), label: t("catalog.prefs.rebuild"), summary: t("catalog.prefs.rebuildSummary"), rowId: "Rebuild catalog", card: "catalog" },
    { tab: "general", cardTitle: t("prefs.card.backup"), label: t("prefs.row.backup"), summary: t("prefs.row.backup.summary"), rowId: "Backup", keywords: "restore export import settings" },

    // Performance
    { tab: "performance", cardTitle: t("prefs.card.gpu"), label: t("prefs.row.gpuedit"), summary: t("prefs.row.gpuedit.summary"), rowId: "Edit on the GPU", keywords: "opencl graphics hardware" },
    { tab: "performance", cardTitle: t("prefs.card.gpu"), label: t("prefs.row.aiupscale"), rowId: "AI upscaling", keywords: "onnx cuda coreml directml" },
    { tab: "performance", cardTitle: t("prefs.card.rendering"), label: t("prefs.row.renderer"), rowId: "Window renderer", keywords: "mesa nvidia webview" },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.profile.perf"), rowId: "Performance profile", keywords: "quality balanced performance" },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.dragsize"), summary: t("prefs.row.dragsize.summary"), rowId: "Preview size while dragging", expandAdvanced: true },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.drafts"), summary: t("prefs.row.drafts.summary"), rowId: "Smaller drafts for slow sliders", expandAdvanced: true },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.drafttime"), summary: t("prefs.row.drafttime.summary"), rowId: "Draft time", expandAdvanced: true },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.loupe"), summary: t("prefs.row.loupe.summary"), rowId: "Detail loupe", expandAdvanced: true },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.shared"), summary: t("prefs.row.shared.summary"), rowId: "Shared-memory frames", expandAdvanced: true },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.screenscale"), summary: t("prefs.row.screenscale.summary"), rowId: "Drag drafts at the screen's scale", expandAdvanced: true, keywords: "hidpi retina" },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.fitscale"), summary: t("prefs.row.fitscale.summary"), rowId: "Fit frames at the screen's scale", expandAdvanced: true, keywords: "hidpi retina" },
    { tab: "performance", cardTitle: t("prefs.card.previews"), label: t("prefs.row.readahead"), summary: t("prefs.row.readahead.summary"), rowId: "Read ahead", keywords: "preload next photo" },
    { tab: "performance", cardTitle: t("prefs.card.memory"), label: t("prefs.row.memory"), rowId: "Memory", keywords: "ram cache budget" },
    { tab: "performance", cardTitle: t("prefs.card.memory"), label: t("prefs.row.workers"), summary: t("prefs.row.workers.summary"), rowId: "Library workers", keywords: "threads thumbnails" },
    { tab: "performance", cardTitle: t("cache.title"), label: t("cache.limit"), rowId: "Cache", keywords: "disk thumbnails previews clear" },
    { tab: "performance", cardTitle: t("prefs.card.measuring"), label: t("prefs.row.perfhud"), summary: t("prefs.row.perfhud.summary"), rowId: "Performance overlay", keywords: "hud fps timing" },
    { tab: "performance", cardTitle: t("prefs.card.measuring"), label: t("prefs.row.bench"), summary: t("prefs.row.bench.summary"), rowId: "GUI benchmark" },
    { tab: "performance", cardTitle: t("prefs.card.measuring"), label: t("prefs.row.gpucheck"), summary: t("prefs.row.gpucheck.summary"), rowId: "GPU check", keywords: "opencl" },
    { tab: "performance", cardTitle: t("prefs.card.measuring"), label: t("prefs.row.tuner"), summary: t("prefs.row.tuner.summary"), rowId: "Performance tuner" },

    // New Photos
    { tab: "photos", cardTitle: t("prefs.card.profile"), label: t("prefs.row.profile"), summary: t("prefs.row.profile.summary"), rowId: "Profile", keywords: "color icc raw" },
    { tab: "photos", cardTitle: t("prefs.card.profile"), label: t("prefs.row.lensMethod"), summary: t("prefs.row.lensMethod.summary"), rowId: "Lens correction method", keywords: "lensfun embedded distortion" },
    { tab: "photos", cardTitle: t("prefs.card.profile"), label: t("prefs.row.jpegCrop"), summary: t("prefs.row.jpegCrop.summary"), rowId: "Crop like the camera JPEG", keywords: "aspect ratio" },
    { tab: "photos", cardTitle: t("prefs.card.exposure"), label: t("prefs.row.undoBias"), summary: t("prefs.row.undoBias.summary"), rowId: "Undo camera exposure bias", keywords: "ev compensation" },
    { tab: "photos", cardTitle: t("prefs.card.exposure"), label: t("prefs.row.expcomp"), summary: t("prefs.row.expcomp.summary"), rowId: "Starting exposure", keywords: "ev compensation" },
    { tab: "photos", cardTitle: t("prefs.card.autotone"), label: t("prefs.row.autotone"), summary: t("prefs.row.autotone.summary"), rowId: "Apply Auto" },
    { tab: "photos", cardTitle: t("prefs.card.preset"), label: t("prefs.row.preset"), summary: t("prefs.row.preset.summary"), rowId: "Apply preset" },
    { tab: "photos", cardTitle: t("prefs.card.preset"), label: t("prefs.row.presetjpeg"), summary: t("prefs.row.presetjpeg.summary"), rowId: "Also apply to JPEGs" },
    { tab: "photos", cardTitle: t("prefs.card.preset"), label: t("prefs.row.newpreset"), summary: t("prefs.row.newpreset.summary"), rowId: "New preset" },
    { tab: "photos", cardTitle: t("prefs.card.keywords"), label: t("prefs.row.keywords"), summary: t("prefs.row.keywords.summary"), rowId: "Keywords for edited photos", keywords: "tags sidecar xmp" },
    { tab: "photos", cardTitle: t("prefs.card.keywords"), label: t("prefs.row.keywordLanguage"), summary: t("prefs.row.keywordLanguage.summary"), rowId: "Language of suggested keywords", keywords: "tags" },
    { tab: "photos", cardTitle: t("prefs.card.copyright"), label: t("prefs.row.copyright"), summary: t("prefs.row.copyright.summary"), rowId: "Copyright", keywords: "metadata exif rights" },
    { tab: "photos", cardTitle: t("prefs.card.copyright"), label: t("prefs.row.creator"), summary: t("prefs.row.creator.summary"), rowId: "Creator", keywords: "author artist metadata exif" },

    // Modules
    { tab: "modules", cardTitle: t("modules.lut.card"), label: t("modules.lut.row"), summary: t("modules.lut.summary"), rowId: "LUT folder", keywords: "cube 3d lut" },
    { tab: "modules", cardTitle: t("modules.presets.card"), label: t("modules.presets.row"), summary: t("modules.presets.summary"), rowId: "AdvancedPreset", keywords: "darktable presets" },
    { tab: "modules", cardTitle: t("prefs.tab.modules"), label: t("modules.title"), rowId: "Modules", keywords: "hide show darktable advanced" },

    // Immich
    { tab: "immich", cardTitle: t("immich.card.server"), label: t("immich.row.use"), summary: t("immich.row.use.hint"), rowId: "Use Immich" },
    { tab: "immich", cardTitle: t("immich.card.server"), label: t("immich.row.url"), rowId: "Server URL" },
    { tab: "immich", cardTitle: t("immich.card.server"), label: t("immich.row.key"), rowId: "API key", keywords: "token" },
    { tab: "immich", cardTitle: t("immich.card.server"), label: t("immich.row.certs"), summary: t("immich.row.certs.hint"), rowId: "Self-signed certificate", keywords: "tls ssl https" },
    { tab: "immich", cardTitle: t("immich.card.duplicates"), label: t("immich.row.matchpath"), summary: t("immich.row.matchpath.hint"), rowId: "Match the folder path" },
    { tab: "immich", cardTitle: t("immich.card.opening"), label: t("immich.row.path"), rowId: "External library path" },

    // morfPhoto
    { tab: "morfphoto", cardTitle: t("morfphoto.server"), label: t("morfphoto.enable"), rowId: "Use morfPhoto", keywords: "accelerator" },
    { tab: "morfphoto", cardTitle: t("morfphoto.server"), label: t("morfphoto.syncThumbnails"), summary: t("morfphoto.syncThumbnailsHint"), rowId: t("morfphoto.syncThumbnails"), keywords: "accelerator" },
    { tab: "morfphoto", cardTitle: t("morfphoto.server"), label: t("morfphoto.shareEdited"), summary: t("morfphoto.shareEditedHint"), rowId: t("morfphoto.shareEdited"), keywords: "accelerator" },
    { tab: "morfphoto", cardTitle: t("morfphoto.mapping"), label: t("morfphoto.serverPath"), summary: t("morfphoto.serverPathHint"), rowId: t("morfphoto.serverPath") },

    // Tethering
    { tab: "tethering", cardTitle: t("prefs.tab.tethering"), label: t("prefs.row.tethering"), summary: t("prefs.row.tethering.hint"), rowId: "Experimental tethering", keywords: "camera live view capture" },
    { tab: "tethering", cardTitle: t("prefs.tethering.omSystem"), label: t("prefs.tethering.connection"), rowId: t("prefs.tethering.connection"), keywords: "wifi usb olympus om system" },

    // External editors / Plugins
    { tab: "plugins", cardTitle: t("prefs.tab.plugins"), label: t("plugins.add.programs"), keywords: "edit in external editor photocraft helicon macro pureraw dxo" },

    // Faces / People
    { tab: "faces", cardTitle: t("prefs.faces.people"), label: t("prefs.faces.switch"), rowId: "People", card: "faces/people", keywords: "people faces recognition scan preview" },
    { tab: "faces", cardTitle: t("prefs.faces.people"), label: t("prefs.faces.matching"), rowId: "Recognizer", card: "faces/people", keywords: "sface arcface recognizer faces people" },
    { tab: "faces", cardTitle: t("prefs.faces.recognition"), label: t("prefs.faces.strictness"), rowId: "Same person strictness", card: "faces/recognition", keywords: "faces people grouping strict balanced loose" },
    { tab: "faces", cardTitle: t("prefs.faces.recognition"), label: t("prefs.faces.detail"), rowId: "Scan thoroughness", card: "faces/recognition", keywords: "faces people scan thorough balanced" },

    // About
    { tab: "about", cardTitle: t("prefs.card.updates"), label: t("prefs.row.autoupdate"), summary: t("prefs.row.autoupdate.summary"), rowId: "Check automatically", keywords: "version release" },
    { tab: "about", cardTitle: t("prefs.card.updates"), label: t("prefs.row.checkupdate"), rowId: "Check for updates", keywords: "version release" },
    { tab: "about", cardTitle: t("prefs.card.license"), label: t("prefs.row.gpl"), summary: t("prefs.row.gpl.summary"), rowId: "License", keywords: "open source gpl" },
    { tab: "about", cardTitle: t("prefs.card.license"), label: t("prefs.row.source"), rowId: "Source code", keywords: "github" },
    { tab: "about", cardTitle: t("prefs.card.license"), label: t("prefs.row.libs"), rowId: "Bundled libraries", keywords: "notices third party" },
  ];
}

export function PreferencesDialog({ presets, newPhotos, onNewPhotos, onSaveCurrent, focus, card, canvas, onCanvas, overlayColor, onOverlayColor, guideColor, onGuideColor,
                                    openGenerated, onOpenGenerated, loupe, onLoupe, focusMode, onFocusMode, editMode, onEditMode, autoHide, onAutoHide, stackPairs, onStackPairs, tethering, onTethering, omCamera, omTransport, onOmTransport,
                                    accel, plugins, onPlugins, addingPlugin, onAddPlugin, perfHud, onPerfHud, onBenchmark, onGpuCheck, onTune, onRelaunch, onClose, onOpenPeople }: {
  presets: Preset[];
  focus?: Tab;                           // a tab to open at
  card?: string;                         // a card (data-pref-card) to scroll to once it is open
  onSaveCurrent: (() => void) | null;    // a new preset from the open photo, or null with none open
  newPhotos: string | null;              // the preset new photos get, by id
  onNewPhotos: (id: string | null) => void;
  canvas: Canvas;
  onCanvas: (v: Canvas) => void;
  overlayColor: OverlayColor;
  onOverlayColor: (v: OverlayColor) => void;
  guideColor: GuideColor;
  onGuideColor: (v: GuideColor) => void;
  openGenerated: boolean;
  onOpenGenerated: (on: boolean) => void;
  loupe: boolean;
  onLoupe: (on: boolean) => void;
  focusMode: boolean;
  onFocusMode: (on: boolean) => void;
  editMode: EditMode;
  onEditMode: (v: EditMode) => void;
  autoHide: boolean;
  onAutoHide: (on: boolean) => void;
  omCamera: ReturnType<typeof useOmPairing>;
  omTransport: OmTransport;
  onOmTransport: (transport: OmTransport) => void;
  tethering: boolean;
  onTethering: (enabled: boolean) => void;
  stackPairs: boolean;
  onStackPairs: (on: boolean) => void;
  accel: AccelProvider[] | null;         // null until the engine has said
  plugins: PluginConfig[];
  onPlugins: (edit: (list: PluginConfig[]) => PluginConfig[], saved?: boolean) => void;
  addingPlugin: boolean;
  onAddPlugin: (plugin: PluginConfig) => Promise<boolean>;
  perfHud: boolean;
  onPerfHud: (on: boolean) => void;
  onTune: (() => void) | null;
  onBenchmark: (() => void) | null;     // null with no photo open
  onGpuCheck: (() => void) | null;      // null with no photo open
  onRelaunch: () => Promise<void>;       // the edit saved, then Immage started again
  onClose: () => void;
  onOpenPeople?: () => void;             // the People view, where Faces is first turned on
}) {
  useAgxProfiles();
  const [tab, setTab] = useState<Tab>(focus ?? "general");
  useEffect(() => {
    if (!card) return;
    const frame = requestAnimationFrame(() => document.querySelector(`[data-pref-card="${card}"]`)?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const [chosenLanguage, setChosenLanguage] = useState(loadLanguage);
  const [suggestLanguage, setSuggestLanguage] = useState(loadKeywordLanguage);
  const [languageBusy, setLanguageBusy] = useState(false);
  const [languageError, setLanguageError] = useState("");
  const restartForLanguage = async () => {
    setLanguageBusy(true);
    setLanguageError("");
    try { await settings.flush(); await onRelaunch(); }
    catch (error) { setLanguageError(String(error)); }
    finally { setLanguageBusy(false); }
  };
  // the guide's own "don't show" box sets the same thing
  const [showTour, setShowTour] = useState(() => !tourSeen());
  const [profile, setProfile] = useState(loadNewPhotosProfile);
  const [lensMethod, setLensMethod] = useState(loadNewPhotosLensMethod);
  const [jpegCropOn, setJpegCropOn] = useState(loadNewPhotosJpegCrop);
  const [autoToneNew, setAutoToneNew] = useState(loadAutoToneNew);
  const [presetNonRaw, setPresetNonRaw] = useState(loadNewPhotosNonRaw);
  const [negWarn, setNegWarn] = useState(loadNegWarn);
  const [negativeExportFormat, setNegativeExportFormat] = useState(loadNegativeExportFormat);
  const [undoBias, setUndoBias] = useState(loadUndoCameraBias);
  const [expCompOn, setExpCompOn] = useState(loadExposureCompOn);
  const [expCompEv, setExpCompEv] = useState(loadExposureCompEv);
  // as typed, so "-" or "1." can be on the way to a number
  const [expCompText, setExpCompText] = useState(() => String(loadExposureCompEv()));
  const typeExpComp = (text: string) => {
    setExpCompText(text);
    const v = Number(text);
    if (text.trim() === "" || !Number.isFinite(v)) return;
    const ev = Math.round(100 * Math.max(-EXP_COMP_LIMIT, Math.min(EXP_COMP_LIMIT, v))) / 100;
    setExpCompEv(ev);
    storeExposureComp(expCompOn, ev);
  };
  const [editedKeywords, setEditedKeywords] = useState(loadEditedKeywords);
  const chooseEditedKeywords = (v: string[]) => { setEditedKeywords(v); storeEditedKeywords(v); };
  const addEditedKeywords = (names: string[]) => {
    const fresh = names.map(parseKeyword).filter((k) => k && !editedKeywords.includes(k));
    if (fresh.length) chooseEditedKeywords([...editedKeywords, ...new Set(fresh)]);
  };
  const [editedMeta, setEditedMeta] = useState(loadEditedMeta);
  const chooseEditedMeta = (v: Partial<EditedMeta>) => {
    const next = { ...editedMeta, ...v };
    setEditedMeta(next);
    storeEditedMeta(next);
  };
  // every keyword ever used, for the suggestions
  const [knownKeywords, setKnownKeywords] = useState<string[]>([]);
  useEffect(() => { commands.keywords().then(setKnownKeywords).catch(() => {}); }, []);
  const filledSliders = useFilledSliders();
  const [sliderScroll, setSliderScroll] = useState(loadSliderScroll);
  const [scrollStep, setScrollStep] = useState(loadSliderScrollStep);
  const [preview, setPreview] = useState(loadPreview);
  const [balancedSize, setBalancedSize] = useState(loadBalancedPreviewSize);
  const [sharedFrames, setSharedFrames] = useState(loadSharedFrames);
  const [atScreenScale, setAtScreenScale] = useState(loadScreenScale);
  const [settledAtScreen, setSettledAtScreen] = useState(loadSettledScale);
  const [draftTarget, setDraftTarget] = useState(loadDraftTarget);
  const [draftSmallest, setDraftSmallest] = useState(loadDraftSmallest);
  const [readAhead, setReadAhead] = useState(loadReadAhead);
  const [thumbThreads, setThumbThreads] = useState(loadThumbThreads);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // choosing a profile sets what it stands for, which Advanced can then change
  const applyProfile = (p: Preview) => {
    const d = PROFILES[p];
    setPreview(p); storePreview(p);
    setBalancedSize(d.size); storeBalancedPreviewSize(d.size);
    setDraftSmallest(d.smallest); storeDraftSmallest(d.smallest);
    setDraftTarget(d.target); storeDraftTarget(d.target);
    onLoupe(d.loupe);
  };
  const customized = (() => {
    const d = PROFILES[preview];
    return balancedSize !== d.size || draftSmallest !== d.smallest || draftTarget !== d.target || loupe !== d.loupe;
  })();
  const chooseReadAhead = (v: Partial<ReadAhead>) => {
    const next = { ...readAhead, ...v };
    setReadAhead(next);
    storeReadAhead(next);
  };
  const [resources, setResources] = useState<ResourceLevels | null>(null);
  useEffect(() => { commands.darktableResources().then(setResources).catch(() => {}); }, []);
  const [budget, setBudget] = useState(currentMemoryBudget);
  useEffect(() => { void refreshMemoryBudget().then(setBudget); }, []);
  const gb = (mb: number) => mb >= 1024 ? `${Math.round(mb / 102.4) / 10} ${t("unit.gb")}` : `${mb} ${t("unit.mb")}`;
  const chooseResources = (level: Resources) => {
    if (!resources) return;
    commands.darktableResourcesSet(level)
      .then(() => { setResources({ ...resources, next: level }); return refreshMemoryBudget(); })
      .then((b) => setBudget(b)).catch(() => {});
  };
  const [gpuEdits, setGpuEdits] = useState<GpuEditState | null>(null);
  useEffect(() => { commands.gpuEdits().then(setGpuEdits).catch(() => {}); }, []);
  // the OpenCL devices darktable runs on now: null until the engine answers,
  // false when it could not
  const [opencl, setOpencl] = useState<OpenclStatus | null | false>(null);
  useEffect(() => { commands.openclStatus().then(setOpencl).catch(() => setOpencl(false)); }, []);
  const gpuNames = opencl ? opencl.devices.filter((d) => !d.disabled).map((d) => gpuName(d.name)).join(", ") : "";
  const gpuStatus = opencl === null ? t("prefs.row.gpuedit.status.looking")
    : opencl === false ? t("prefs.row.gpuedit.summary")
    : gpuEdits?.cpu_fallback ? t("prefs.row.gpuedit.status.crashed")
    : opencl.stopped ? t("prefs.row.gpuedit.status.stopped")
    : !opencl.running || !gpuNames ? t("prefs.row.gpuedit.status.none")
    : gpuEdits && !gpuEdits.running ? t("prefs.row.gpuedit.status.exports", { name: gpuNames })
    : t("prefs.row.gpuedit.status.using", { name: gpuNames });
  const chooseGpuEdits = (on: boolean) => {
    if (!gpuEdits) return;
    commands.gpuEditsSet(on).then(() => setGpuEdits({ ...gpuEdits, next: on })).catch(() => {});
  };
  const [renderer, setRenderer] = useState<WebviewRenderer | null>(null);
  const [rendererError, setRendererError] = useState("");
  const [rendererSaving, setRendererSaving] = useState(false);
  useEffect(() => { commands.webviewRenderer().then(setRenderer).catch(() => {}); }, []);
  const chooseRenderer = async (mode: RendererMode) => {
    if (!renderer) return;
    setRendererSaving(true);
    setRendererError("");
    try {
      await commands.webviewRendererSet(mode);
      setRenderer({ ...renderer, next: mode });
    } catch (e) { setRendererError(String(e)); }
    finally { setRendererSaving(false); }
  };
  const [accelChoice, setAccelChoice] = useState(loadAccel);
  const chooseAccel = (v: AccelChoice) => { setAccelChoice(v); storeAccel(v); };
  // the provider the choice comes to: the one chosen if this computer has
  // it, else the first, as the engine resolves "auto"
  const accelProvider = accel?.find((p) => p.id === accelChoice.provider) ?? accel?.[0];
  // commit: the one this app was built from (main.rs, build_label), null outside Git
  const [about, setAbout] = useState<{ app: string; commit: string | null; darktable: string } | null>(null);
  const update = useUpdate();
  const [autoUpdate, setAutoUpdate] = useState(loadAutoCheck);
  useEffect(() => { commands.about().then(setAbout).catch(() => {}); }, []);
  const [licenses, setLicenses] = useState<Licenses | null>(null);
  useEffect(() => { commands.licenses().then(setLicenses).catch(() => {}); }, []);
  const [viewing, setViewing] = useState<{ title: string; text: string } | null>(null);
  const [backup, setBackup] = useState<BackupMode | null>(null);
  const [query, setQuery] = useState("");
  const [activeResult, setActiveResult] = useState(0);
  const [pendingTarget, setPendingTarget] = useState<{ rowId?: string; card?: string } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useDialogFocus(onClose);

  const searchEntries = useMemo(() => buildPrefSearchEntries(), []);
  const tabLabels = useMemo(() => Object.fromEntries(TABS.map(([id, label]) => [id, label])) as Record<Tab, string>, []);
  const tabOrder = useMemo(() => TABS.map(([id]) => id), []);
  const searchGroups = useMemo(
    () => filterPrefEntries(searchEntries, tabLabels, tabOrder, query),
    [searchEntries, tabLabels, tabOrder, query],
  );
  const flatResults = useMemo(() => searchGroups.flatMap((g) => g.items), [searchGroups]);
  const searching = query.trim().length > 0;

  const jumpToResult = (entry: PrefsSearchEntry) => {
    setTab(entry.tab as Tab);
    if (entry.expandAdvanced) setAdvancedOpen(true);
    setQuery("");
    setActiveResult(0);
    setPendingTarget({ rowId: entry.rowId, card: entry.card });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (cmd(e) && e.code === "KeyF") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!pendingTarget) return;
    let clearTimer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      const root = dialogRef.current;
      if (!root) return;
      const byRow = pendingTarget.rowId
        ? root.querySelector<HTMLElement>(`[data-pref-label="${CSS.escape(pendingTarget.rowId)}"]`)
        : null;
      const byCard = !byRow && pendingTarget.card
        ? root.querySelector<HTMLElement>(`[data-pref-card="${CSS.escape(pendingTarget.card)}"]`)
        : null;
      const el = byRow ?? byCard;
      if (el) {
        // a row taller than half the view (Connect AI apps and its list) is shown from its top;
        // again once a card's late content (that list) has arrived, which stops a smooth scroll
        const view = el.closest<HTMLElement>(".prefs-scroll") ?? root;
        const show = () => el.scrollIntoView({ block: el.offsetHeight > view.clientHeight / 2 ? "start" : "center", behavior: "smooth" });
        show();
        // not cleared with the effect: clearing the target below reruns it at once
        setTimeout(() => { if (el.isConnected) show(); }, 450);
        el.classList.add("pref-search-hit");
        clearTimer = setTimeout(() => el.classList.remove("pref-search-hit"), 1400);
      }
      setPendingTarget(null);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, [tab, pendingTarget, dialogRef]);

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="modal prefs" role="dialog" aria-modal="true" aria-labelledby="prefs-dialog-title">
        <nav className="prefs-tabs" aria-label={t("prefs.title")}>
          <h2 id="prefs-dialog-title">{t("prefs.title")}</h2>
          <div
            className="prefs-tab-list"
            role="tablist"
            aria-orientation="vertical"
            aria-label={t("prefs.title")}
            onKeyDown={(e) => {
              const step =
                e.code === "ArrowDown" ? 1
                : e.code === "ArrowUp" ? -1
                : e.code === "Home" ? "home"
                : e.code === "End" ? "end"
                : 0;
              if (!step) return;
              const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]:not(:disabled)')];
              const at = btns.indexOf(document.activeElement as HTMLButtonElement);
              if (at < 0 || btns.length === 0) return;
              e.preventDefault();
              const next =
                step === "home" ? btns[0]
                : step === "end" ? btns[btns.length - 1]
                : btns[(at + step + btns.length) % btns.length];
              next.focus();
              next.click();
            }}
          >
            {TABS.map(([id, label, icon]) => (
              <button
                key={id}
                id={`prefs-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={!searching && tab === id}
                aria-controls="prefs-tabpanel"
                tabIndex={tab === id ? 0 : -1}
                className={!searching && tab === id ? "on" : ""}
                onClick={() => { setTab(id); if (query) setQuery(""); }}
              >
                {icon}{label}
              </button>
            ))}
          </div>
          {about && (
            <div className="prefs-about" title={`darktable ${about.darktable}`}>
              <span>Immage {about.app}</span>
              {about.commit && <span>{t("prefs.about.commit", { commit: about.commit })}</span>}
              <span>darktable {about.darktable.split("~")[0]}</span>
              <div className="prefs-links">
                {ABOUT_LINKS.map(([label, url, icon]) => (
                  <button key={label} title={label} aria-label={label} onClick={() => void openUrl(url)}>{icon}</button>
                ))}
              </div>
            </div>
          )}
        </nav>
        <div className="prefs-pane" role="tabpanel" id="prefs-tabpanel" aria-labelledby={`prefs-tab-${tab}`}>
          <div className="prefs-search">
            <input
              ref={searchInputRef}
              type="search"
              className="field"
              spellCheck={false}
              value={query}
              placeholder={t("prefs.searchPlaceholder")}
              aria-label={t("prefs.searchPlaceholder")}
              onChange={(e) => { setQuery(e.target.value); setActiveResult(0); }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                  setActiveResult(0);
                } else if (e.key === "ArrowDown" && flatResults.length > 0) {
                  e.preventDefault();
                  setActiveResult((i) => (i + 1) % flatResults.length);
                } else if (e.key === "ArrowUp" && flatResults.length > 0) {
                  e.preventDefault();
                  setActiveResult((i) => (i - 1 + flatResults.length) % flatResults.length);
                } else if (e.key === "Enter" && flatResults.length > 0) {
                  e.preventDefault();
                  jumpToResult(flatResults[Math.min(activeResult, flatResults.length - 1)]);
                }
              }}
            />
          </div>
          <div className="prefs-scroll">
            {searching ? (
              <div className="prefs-search-results">
                {searchGroups.length > 0 ? (() => {
                  let idx = 0;
                  return searchGroups.map((g) => (
                    <section key={g.tab} className="prefs-search-group">
                      <h3>{g.title}</h3>
                      <div className="prefs-search-list">
                        {g.items.map((item) => {
                          const itemIdx = idx++;
                          const active = itemIdx === activeResult;
                          return (
                            <button
                              key={`${g.tab}-${item.cardTitle}-${item.label}`}
                              type="button"
                              className={active ? "prefs-search-item active" : "prefs-search-item"}
                              onMouseEnter={() => setActiveResult(itemIdx)}
                              onClick={() => jumpToResult(item)}
                            >
                              <span className="prefs-search-item-head">
                                <span className="prefs-search-item-label">{item.label}</span>
                                {item.cardTitle !== item.label && (
                                  <span className="prefs-search-item-card">{item.cardTitle}</span>
                                )}
                              </span>
                              {item.summary && <span className="prefs-search-item-summary">{item.summary}</span>}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ));
                })() : (
                  <p className="prefs-search-empty" role="status">{t("prefs.searchNoMatches")}</p>
                )}
              </div>
            ) : (<>
            {tab === "photos" && (
              <>
                <p className="prefs-lead">{t("prefs.photos.lead")}</p>
                <PrefCard title={t("prefs.card.profile")}>
                  <PrefRow id="Profile" label={t("prefs.row.profile")} summary={t("prefs.row.profile.summary")} hint={t("prefs.row.profile.hint")}>
                    <select className="field" value={profile}
                            onChange={(e) => { const v = Number(e.target.value); setProfile(v); storeNewPhotosProfile(v); }}>
                      {PROFILE_GROUPS.map(([group, opts]) => (
                        <optgroup key={group} label={group}>
                          {opts.map(([label, v]) => <option key={v} value={v}>{label}</option>)}
                        </optgroup>))}
                    </select>
                  </PrefRow>
                  <PrefRow id="Lens correction method" label={t("prefs.row.lensMethod")} summary={t("prefs.row.lensMethod.summary")} hint={t("prefs.row.lensMethod.hint")}>
                    <SegmentedControl
                      size="small"
                      label={t("prefs.row.lensMethod")}
                      value={lensMethod}
                      onChange={(v) => { setLensMethod(v); storeNewPhotosLensMethod(v); }}
                      options={[
                        { value: 1, label: t("prefs.lensMethod.lensfun") },
                        { value: 0, label: t("prefs.lensMethod.embedded") },
                      ]}
                    />
                  </PrefRow>
                  <PrefRow id="Crop like the camera JPEG" label={t("prefs.row.jpegCrop")} summary={t("prefs.row.jpegCrop.summary")} hint={t("prefs.row.jpegCrop.hint")}>
                    <PrefSwitch checked={jpegCropOn} onChange={(on) => { setJpegCropOn(on); storeNewPhotosJpegCrop(on); }} />
                  </PrefRow>
                </PrefCard>
                <PrefCard title={t("prefs.card.exposure")}>
                  <PrefRow id="Undo camera exposure bias" label={t("prefs.row.undoBias")} summary={t("prefs.row.undoBias.summary")}
                           hint={t("prefs.row.undoBias.hint")}>
                    <PrefSwitch checked={undoBias} onChange={(on) => { setUndoBias(on); storeUndoCameraBias(on); }} />
                  </PrefRow>
                  <PrefRow id="Starting exposure" label={t("prefs.row.expcomp")} summary={t("prefs.row.expcomp.summary")}
                           hint={t("prefs.row.expcomp.hint")}>
                    <PrefSwitch checked={expCompOn}
                                onChange={(on) => { setExpCompOn(on); storeExposureComp(on, expCompEv); }} />
                  </PrefRow>
                  <PrefRow id="Amount" label={t("prefs.row.expcomp.amount")} hint={t("prefs.row.expcomp.amount.hint", { limit: EXP_COMP_LIMIT })}>
                    <input className="field" type="number" step={0.1} min={-EXP_COMP_LIMIT} max={EXP_COMP_LIMIT}
                           disabled={!expCompOn} value={expCompText}
                           onChange={(e) => typeExpComp(e.target.value)}
                           onBlur={() => setExpCompText(String(expCompEv))} />
                  </PrefRow>
                </PrefCard>
                <PrefCard title={t("prefs.card.autotone")}>
                  <PrefRow id="Apply Auto" label={t("prefs.row.autotone")} summary={t("prefs.row.autotone.summary")}
                           hint={t("prefs.row.autotone.hint")}>
                    <PrefSwitch checked={autoToneNew} onChange={(on) => { setAutoToneNew(on); storeAutoToneNew(on); }} />
                  </PrefRow>
                </PrefCard>
                <PrefCard title={t("prefs.card.preset")}>
                  <PrefRow id="Apply preset" label={t("prefs.row.preset")} summary={t("prefs.row.preset.summary")}
                           hint={t("prefs.row.preset.hint")}>
                    <select className="field" value={newPhotos ?? ""} onChange={(e) => onNewPhotos(e.target.value || null)}>
                      <option value="">{t("prefs.none")}</option>
                      {[...presets].sort((a, b) => Number(b.id === DEFAULT_PRESET_ID) - Number(a.id === DEFAULT_PRESET_ID)
                                                   || a.name.localeCompare(b.name)).map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                  </PrefRow>
                  <PrefRow id="Also apply to JPEGs" label={t("prefs.row.presetjpeg")} summary={t("prefs.row.presetjpeg.summary")}
                           hint={t("prefs.row.presetjpeg.hint")}>
                    <PrefSwitch checked={presetNonRaw} disabled={!newPhotos}
                                onChange={(on) => { setPresetNonRaw(on); storeNewPhotosNonRaw(on); }} />
                  </PrefRow>
                  <PrefRow id="New preset" label={t("prefs.row.newpreset")} summary={t("prefs.row.newpreset.summary")} hint={t("prefs.row.newpreset.hint")}>
                    <button className="btn small" disabled={!onSaveCurrent} onClick={() => onSaveCurrent?.()}
                            title={onSaveCurrent ? undefined : t("prefs.row.newpreset.title")}>{t("prefs.row.newpreset.button")}</button>
                  </PrefRow>
                </PrefCard>
                <PrefCard title={t("prefs.card.keywords")}>
                  <PrefRow id="Keywords for edited photos" label={t("prefs.row.keywords")} summary={t("prefs.row.keywords.summary")}
                           hint={t("prefs.row.keywords.hint")}>
                    <div className="pref-keywords">
                      <KeywordChips keywords={editedKeywords}
                                    onRemove={(k) => chooseEditedKeywords(editedKeywords.filter((x) => x !== k))} />
                      <KeywordInput attached={new Set(editedKeywords)} known={knownKeywords}
                                    onAdd={addEditedKeywords} addOnBlur />
                    </div>
                  </PrefRow>
                  <PrefRow id="Language of suggested keywords" label={t("prefs.row.keywordLanguage")} summary={t("prefs.row.keywordLanguage.summary")}
                           hint={t("prefs.row.keywordLanguage.hint")}>
                    <select className="field" aria-label={t("prefs.row.keywordLanguage")} value={suggestLanguage}
                            onChange={(e) => { storeKeywordLanguage(e.target.value); setSuggestLanguage(e.target.value); }}>
                      <option value={SAME}>{t("prefs.row.keywordLanguage.same")}</option>
                      {Object.entries(LOCALES).map(([code, l]) => <option key={code} value={code}>{l.name}</option>)}
                    </select>
                  </PrefRow>
                </PrefCard>
                <PrefCard title={t("prefs.card.copyright")}>
                  <PrefRow id="Copyright" label={t("prefs.row.copyright")} summary={t("prefs.row.copyright.summary")}
                           hint={t("prefs.row.copyright.hint")}>
                    <input className="field" placeholder={t("prefs.row.copyright.placeholder")} value={editedMeta.rights}
                           onChange={(e) => chooseEditedMeta({ rights: e.target.value })} />
                  </PrefRow>
                  <PrefRow id="Creator" label={t("prefs.row.creator")} summary={t("prefs.row.creator.summary")} hint={t("prefs.row.creator.hint")}>
                    <input className="field" placeholder={t("prefs.row.creator.placeholder")} value={editedMeta.creator}
                           onChange={(e) => chooseEditedMeta({ creator: e.target.value })} />
                  </PrefRow>
                </PrefCard>
              </>
            )}
            {tab === "modules" && <ModulePrefs focusMode={focusMode} initialFold={card === "advanced-modules" ? "advanced" : undefined} />}
            {tab === "immich" && <ImmichPrefs />}
            {tab === "morfphoto" && <MorfPhotoPrefs />}
            {tab === "tethering" && <TetheringPrefs enabled={tethering} onEnabled={onTethering} camera={omCamera} transport={omTransport} onTransport={onOmTransport} />}
            {tab === "faces" && <FacesPrefs onOpenPeople={onOpenPeople ? () => { onClose(); onOpenPeople(); } : undefined} />}
            {tab === "plugins" && <PluginPrefs plugins={plugins} onPlugins={onPlugins} addingPlugin={addingPlugin} onAddPlugin={onAddPlugin} />}
            {tab === "general" && (
              <>
              <PrefCard title={t("prefs.card.editing")}>
                <PrefRow id="Editing mode" label={t("prefs.row.editmode")} summary={t("prefs.row.editmode.summary")}
                         hint={t("prefs.row.editmode.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.editmode")}
                    value={editMode}
                    onChange={onEditMode}
                    options={[
                      { value: "simple", label: t("prefs.mode.simple") },
                      { value: "advanced", label: t("prefs.mode.advanced") },
                    ]}
                  />
                </PrefRow>
              </PrefCard>
              <PrefCard title={t("prefs.card.workspace")}>
                <ThemePrefs />
                <PrefRow id="Filled sliders" label={t("prefs.row.filledsliders")} summary={t("prefs.row.filledsliders.summary")} hint={t("prefs.row.filledsliders.hint")}>
                  <PrefSwitch checked={filledSliders} onChange={storeFilledSliders} />
                </PrefRow>
                <PrefRow id="Language" label={t("prefs.language")} hint={t("prefs.language.hint")}>
                  <select className="field" aria-label={t("prefs.language")} value={chosenLanguage} disabled={languageBusy}
                          onChange={(e) => { storeLanguage(e.target.value); setChosenLanguage(e.target.value); }}>
                    <option value={SYSTEM}>{t("prefs.language.system")}</option>
                    {Object.entries(LOCALES).map(([code, l]) => <option key={code} value={code}>{l.name}</option>)}
                  </select>
                  {chosenLanguage !== startupLanguage && (
                    <button className="btn small" disabled={languageBusy} onClick={() => void restartForLanguage()}>
                      {t("prefs.relaunchButton")}
                    </button>
                  )}
                  {languageError && <span role="alert">{languageError}</span>}
                </PrefRow>
                <PrefRow id="Canvas" label={t("prefs.row.canvas")} summary={t("prefs.row.canvas.summary")} hint={t("prefs.row.canvas.hint")}>
                  <div className="pref-swatches">
                    {/* the viewer's backgrounds in styles.css */}
                    {([[t("prefs.color.dark"), "dark", "#121212"], [t("prefs.color.gray"), "gray", "#767676"], [t("prefs.color.white"), "white", "#fff"]] as const).map(([label, v, color]) => (
                      <button key={v} className={`swatch${canvas === v ? " on" : ""}`} title={label} aria-label={label}
                              style={{ background: color }} onClick={() => onCanvas(v)} />
                    ))}
                  </div>
                </PrefRow>
                <PrefRow id="Overlay color" label={t("prefs.row.overlaycolor")} summary={t("prefs.row.overlaycolor.summary")} hint={t("prefs.row.overlaycolor.hint")}>
                  <div className="pref-swatches">
                    {([[t("prefs.color.yellow"), "yellow"], [t("prefs.color.red"), "red"]] as const).map(([label, v]) => (
                      <button key={v} className={`swatch${overlayColor.pick === v ? " on" : ""}`} title={label} aria-label={label}
                              style={{ background: `rgb(${OVERLAY_COLORS[v].join(", ")})` }}
                              onClick={() => onOverlayColor({ ...overlayColor, pick: v })} />
                    ))}
                    <label className={`swatch custom${overlayColor.pick === "custom" ? " on" : ""}`} title={t("prefs.color.custom")}
                           style={{ "--custom": overlayColor.custom } as React.CSSProperties}>
                      <input type="color" aria-label={t("prefs.color.customLabel")} value={overlayColor.custom}
                             onClick={() => onOverlayColor({ ...overlayColor, pick: "custom" })}
                             onChange={(e) => onOverlayColor({ ...overlayColor, pick: "custom", custom: e.target.value })} />
                    </label>
                  </div>
                </PrefRow>
                <PrefRow id="Overlay opacity" label={t("prefs.row.opacity")} summary={t("prefs.row.opacity.summary", { opacity: overlayColor.opacity })} hint={t("prefs.row.opacity.hint", { opacity: overlayColor.opacity })}>
                  <input type="range" min={10} max={100} step={5} aria-label={t("prefs.row.opacity")} value={overlayColor.opacity}
                         onChange={(e) => onOverlayColor({ ...overlayColor, opacity: Number(e.target.value) })} />
                  <button className="btn small" style={{ marginLeft: 8 }} disabled={overlayColor.opacity === OVERLAY_OPACITY}
                          onClick={() => onOverlayColor({ ...overlayColor, opacity: OVERLAY_OPACITY })}>{t("prefs.reset")}</button>
                </PrefRow>
                <PrefRow id="Guide color" label={t("prefs.row.guidecolor")} summary={t("prefs.row.guidecolor.summary")} hint={t("prefs.row.guidecolor.hint")}>
                  <div className="pref-swatches">
                    {([[t("prefs.color.white"), "white"], [t("prefs.color.yellow"), "yellow"], [t("prefs.color.red"), "red"]] as const).map(([label, v]) => (
                      <button key={v} className={`swatch${guideColor.pick === v ? " on" : ""}`} title={label} aria-label={label}
                              style={{ background: `rgb(${GUIDE_COLORS[v].join(", ")})` }}
                              onClick={() => onGuideColor({ ...guideColor, pick: v })} />
                    ))}
                    <label className={`swatch custom${guideColor.pick === "custom" ? " on" : ""}`} title={t("prefs.color.custom")}
                           style={{ "--custom": guideColor.custom } as React.CSSProperties}>
                      <input type="color" aria-label={t("prefs.color.customLabel")} value={guideColor.custom}
                             onClick={() => onGuideColor({ ...guideColor, pick: "custom" })}
                             onChange={(e) => onGuideColor({ pick: "custom", custom: e.target.value })} />
                    </label>
                  </div>
                </PrefRow>
                <PrefRow id="Focus mode" label={t("prefs.row.focus")} summary={keys(t("prefs.row.focus.summary"))} hint={keys(t("prefs.row.focus.hint"))}>
                  <PrefSwitch checked={focusMode} onChange={onFocusMode} />
                </PrefRow>
                <PrefRow id="Auto-hide panels" label={t("prefs.row.autohide")} summary={t("prefs.row.autohide.summary")}
                         hint={t("prefs.row.autohide.hint")}>
                  <PrefSwitch checked={autoHide} onChange={onAutoHide} />
                </PrefRow>
                <PrefRow id="Scroll adjusts sliders" label={t("prefs.row.scroll")} summary={t("prefs.row.scroll.summary")}
                         hint={t("prefs.row.scroll.hint")}>
                  <PrefSwitch checked={sliderScroll} onChange={(on) => { setSliderScroll(on); storeSliderScroll(on); }} />
                </PrefRow>
                {sliderScroll && (
                  <PrefRow id="Scroll amount" label={t("prefs.row.scrollstep")} summary={t("prefs.row.scrollstep.summary", { percent: scrollStep * 100 })}
                           hint={t("prefs.row.scrollstep.hint", { percent: scrollStep * 100 })}>
                    <input type="range" min={0} max={SCROLL_STEPS.length - 1} step={1}
                           value={SCROLL_STEPS.indexOf(scrollStep)}
                           onChange={(e) => { const v = SCROLL_STEPS[Number(e.target.value)]; setScrollStep(v); storeSliderScrollStep(v); }} />
                  </PrefRow>
                )}
                <PrefRow id="Open generated photos" label={t("prefs.row.opengen")} summary={t("prefs.row.opengen.summary")} hint={t("prefs.row.opengen.hint")}>
                  <PrefSwitch checked={openGenerated} onChange={onOpenGenerated} />
                </PrefRow>
                <PrefRow id="AI Denoise" label={t("prefs.row.aidenoise")} summary={t("prefs.row.aidenoise.summary")}
                         hint={t("prefs.row.aidenoise.hint")}>
                  <AiDenoiseModeSwitch label={t("prefs.row.aidenoise")} />
                </PrefRow>
                <PrefRow id="Generated positive format" label={t("prefs.row.posformat")} summary={t("prefs.row.posformat.summary")}
                         hint={t("prefs.row.posformat.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.posformat")}
                    value={negativeExportFormat}
                    onChange={(format) => { setNegativeExportFormat(format); storeNegativeExportFormat(format); }}
                    options={[
                      { value: "dng", label: t("prefs.posformat.dng") },
                      { value: "tiff", label: t("prefs.posformat.tiff") },
                    ]}
                  />
                </PrefRow>
                <PrefRow id="Warn before converting a negative" label={t("prefs.row.negwarn")} summary={t("prefs.row.negwarn.summary")}
                         hint={t("prefs.row.negwarn.hint")}>
                  <PrefSwitch checked={negWarn} onChange={(on) => { setNegWarn(on); storeNegWarn(on); }} />
                </PrefRow>
              </PrefCard>
              <MapSearchPrefs />
              <PrefCard title={t("prefs.card.library")}>
                <PrefRow id="Stack RAW+JPEG pairs as one photo" label={t("prefs.row.stack")} summary={t("prefs.row.stack.summary")}
                         hint={t("prefs.row.stack.hint")}
                  ><PrefSwitch checked={stackPairs} onChange={onStackPairs} />
                </PrefRow>
              </PrefCard>
              <ClipPrefs />
              <AiModelsPrefs />
              <CullLearnPrefs />
              <PrefCard title={t("prefs.card.startup")}>
                <PrefRow id="Quick start guide" label={t("prefs.row.tour")} hint={t("prefs.row.tour.hint")}>
                  <PrefSwitch checked={showTour} onChange={(on) => { setShowTour(on); setTourSeen(!on); }} />
                </PrefRow>
              </PrefCard>
              <AssistantPrefs />
              <CatalogPrefs />
              <PrefCard title={t("prefs.card.backup")}>
                <PrefRow id="Backup" label={t("prefs.row.backup")} summary={t("prefs.row.backup.summary")}
                         hint={t("prefs.row.backup.hint")}>
                  <button className="btn small" onClick={() => setBackup("create")}>{t("prefs.backup.create")}</button>
                  <button className="btn small" onClick={() => setBackup("restore")}>{t("prefs.backup.restore")}</button>
                </PrefRow>
              </PrefCard>
              </>
            )}
            {tab === "performance" && (
              <>
              <PrefCard title={t("prefs.card.gpu")}>
                <PrefRow id="Edit on the GPU" label={t("prefs.row.gpuedit")} summary={gpuStatus + (gpuEdits && gpuEdits.next !== gpuEdits.running ? " " + t("prefs.relaunch") : "")}
                         hint={t("prefs.row.gpuedit.hint") + (gpuEdits && gpuEdits.next !== gpuEdits.running ? ". " + t("prefs.row.gpuedit.hint.pending") : "")}>
                  <PrefSwitch checked={gpuEdits?.next ?? false} disabled={!gpuEdits} onChange={chooseGpuEdits} />
                  {gpuEdits && gpuEdits.next !== gpuEdits.running && (
                    <button className="btn small" style={{ marginLeft: 8 }} onClick={() => void onRelaunch()}>{t("prefs.relaunchButton")}</button>
                  )}
                </PrefRow>
                <PrefRow id="AI upscaling" label={t("prefs.row.aiupscale")} hint={accel === null ? t("prefs.row.aiupscale.hint.looking")
                  : accel.length ? t("prefs.row.aiupscale.hint.some")
                  : t("prefs.row.aiupscale.hint.none")}>
                  {accel && accel.length > 0 && (
                    <select className="field" value={accelChoice.provider}
                            onChange={(e) => chooseAccel({ provider: e.target.value, device: -1 })}>
                      <option value="auto">{t("prefs.gpu.auto", { name: accel[0].name })}</option>
                      {accel.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  )}
                </PrefRow>
                {accelProvider && accelProvider.devices.length > 1 && (
                  <PrefRow id="Device" label={t("prefs.row.device")} hint={t("prefs.row.device.hint")}>
                    <select className="field" value={accelChoice.device}
                            onChange={(e) => chooseAccel({ ...accelChoice, device: Number(e.target.value) })}>
                      <option value={-1}>{t("prefs.default")}</option>
                      {accelProvider.devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </PrefRow>
                )}
              </PrefCard>
              {renderer && (
                <PrefCard title={t("prefs.card.rendering")}>
                  <PrefRow id="Window renderer" label={t("prefs.row.renderer")} summary={t("prefs.row.renderer.summary", { name: rendererName(renderer.active) })
                             + (renderer.external ? ". " + t("prefs.row.renderer.summary.external") : renderer.next !== renderer.running ? ". " + t("prefs.relaunch") : "")}
                           hint={t("prefs.row.renderer.hint", { name: rendererName(renderer.active) })
                             + (renderer.external ? ". " + t("prefs.row.renderer.hint.external") : renderer.next !== renderer.running ? ". " + t("prefs.row.renderer.hint.relaunch") : "")}>
                    <SegmentedControl<RendererMode>
                      size="small"
                      label={t("prefs.row.renderer")}
                      value={renderer.next as RendererMode}
                      onChange={(mode) => void chooseRenderer(mode)}
                      options={[
                        { value: "auto", label: t("prefs.renderer.auto"), disabled: renderer.external || rendererSaving },
                        { value: "mesa", label: "Mesa", disabled: renderer.external || rendererSaving || !renderer.mesa },
                        { value: "nvidia", label: "NVIDIA", disabled: renderer.external || rendererSaving || !renderer.nvidia },
                      ]}
                    />
                    {renderer.next !== renderer.running && (
                      <button className="btn small" style={{ marginLeft: 8 }} disabled={rendererSaving}
                              onClick={() => void onRelaunch()}>{t("prefs.relaunchButton")}</button>
                    )}
                  </PrefRow>
                  {rendererError && <p role="alert">{rendererError}</p>}
                </PrefCard>
              )}
              <PrefCard title={t("prefs.card.previews")}>
                <PrefRow id="Performance profile" label={t("prefs.row.profile.perf")} summary={{ quality: t("prefs.profile.quality.summary"), balanced: t("prefs.profile.balanced.summary"), performance: t("prefs.profile.performance.summary") }[preview]}
                         hint={{
                           quality: t("prefs.profile.quality.hint"),
                           balanced: t("prefs.profile.balanced.hint"),
                           performance: t("prefs.profile.performance.hint"),
                         }[preview]}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.profile.perf")}
                    value={preview}
                    onChange={applyProfile}
                    options={[
                      { value: "quality", label: t("prefs.profile.quality") },
                      { value: "balanced", label: t("prefs.profile.balanced") },
                      { value: "performance", label: t("prefs.profile.performance") },
                    ]}
                  />
                  <button className="btn small" style={{ marginLeft: 8 }} disabled={!customized}
                          title={t("prefs.profile.reset", { profile: t(`prefs.profile.${preview}`) })}
                          onClick={() => applyProfile(preview)}>{t("prefs.reset")}</button>
                </PrefRow>
                <button className="module-prefs-fold" data-pref-fold="performance-advanced" aria-expanded={advancedOpen} aria-controls="perf-advanced"
                        onClick={() => setAdvancedOpen(!advancedOpen)}>
                  {t("prefs.advanced")}{customized ? ` ${t("prefs.customized")}` : ""} <Chevron open={advancedOpen} />
                </button>
                <Collapse open={advancedOpen}>
                  <div id="perf-advanced">
                <PrefRow id="Preview size while dragging" label={t("prefs.row.dragsize")} summary={t("prefs.row.dragsize.summary")}
                         hint={t("prefs.row.dragsize.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.dragsize")}
                    value={balancedSize}
                    onChange={(v) => { setBalancedSize(v); storeBalancedPreviewSize(v); }}
                    options={BALANCED_PREVIEW_SIZES.map((v) => ({ value: v, label: `${v * 100}%` }))}
                  />
                </PrefRow>
                <PrefRow id="Smaller drafts for slow sliders" label={t("prefs.row.drafts")} summary={t("prefs.row.drafts.summary")}
                         hint={t("prefs.row.drafts.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.drafts")}
                    disabled={balancedSize === 1}
                    value={draftSmallest}
                    onChange={(v) => { setDraftSmallest(v); storeDraftSmallest(v); }}
                    options={DRAFT_SMALLEST.map((v) => ({ value: v, label: v === 1 ? t("prefs.off") : `${v * 100}%` }))}
                  />
                </PrefRow>
                <PrefRow id="Draft time" label={t("prefs.row.drafttime")} summary={t("prefs.row.drafttime.summary")}
                         hint={t("prefs.row.drafttime.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.drafttime")}
                    disabled={draftSmallest === 1 || balancedSize === 1}
                    value={draftTarget}
                    onChange={(ms) => { setDraftTarget(ms); storeDraftTarget(ms); }}
                    options={DRAFT_TARGETS.map((ms) => ({ value: ms, label: `${ms} ms` }))}
                  />
                </PrefRow>
                <PrefRow id="Detail loupe" label={t("prefs.row.loupe")} summary={t("prefs.row.loupe.summary")} hint={t("prefs.row.loupe.hint")}>
                  <PrefSwitch checked={loupe} onChange={onLoupe} />
                </PrefRow>
                {sharedFramesAvailable && (
                  <PrefRow id="Shared-memory frames" label={t("prefs.row.shared")} summary={t("prefs.row.shared.summary")}
                           hint={t("prefs.row.shared.hint")}>
                    <PrefSwitch checked={sharedFrames} onChange={(on) => { setSharedFrames(on); storeSharedFrames(on); }} />
                  </PrefRow>
                )}
                {screenScale() !== null && (
                  <PrefRow id="Drag drafts at the screen's scale" label={t("prefs.row.screenscale")} summary={t("prefs.row.screenscale.summary")}
                           hint={t("prefs.row.screenscale.hint", { screen: Math.round(screenScale()! * 100), window: Math.round((window.devicePixelRatio || 1) * 100) })}>
                    <PrefSwitch checked={atScreenScale} onChange={(on) => { setAtScreenScale(on); storeScreenScale(on); }} />
                  </PrefRow>
                )}
                {screenScale() !== null && (
                  <PrefRow id="Fit frames at the screen's scale" label={t("prefs.row.fitscale")} summary={t("prefs.row.fitscale.summary")}
                           hint={t("prefs.row.fitscale.hint")}>
                    <PrefSwitch checked={settledAtScreen} onChange={(on) => { setSettledAtScreen(on); storeSettledScale(on); }} />
                  </PrefRow>
                )}
                <PrefRow id="Read ahead" label={t("prefs.row.readahead")} summary={t("prefs.row.readahead.summary")}
                         hint={t("prefs.row.readahead.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.readahead")}
                    value={readAhead.count}
                    onChange={(n) => chooseReadAhead({ count: n })}
                    options={Array.from({ length: READ_AHEAD_MAX + 1 }, (_, n) => ({
                      value: n,
                      label: n ? String(n) : t("prefs.off"),
                    }))}
                  />
                </PrefRow>
                {readAhead.count > 0 && (
                  <PrefRow id="Read ahead both ways" label={t("prefs.row.readaheadboth")} summary={t("prefs.row.readaheadboth.summary")} hint={t("prefs.row.readaheadboth.hint")}>
                    <PrefSwitch checked={readAhead.both} onChange={(on) => chooseReadAhead({ both: on })} />
                  </PrefRow>
                )}
                  </div>
                </Collapse>
              </PrefCard>
              <PrefCard title={t("prefs.card.memory")}>
                <PrefRow id="Memory" label={t("prefs.row.memory")} summary={`${{ small: t("prefs.row.memory.summary.small"), default: t("prefs.row.memory.summary.default"), large: t("prefs.row.memory.summary.large") }[resources?.next ?? "default"]}${budget ? " " + t("prefs.row.memory.summary.budget", { views: gb(budget.frameCacheMb), thumbs: gb(budget.thumbMemoryMb) }) : ""}${resources && resources.next !== resources.running ? " " + t("prefs.relaunch") : ""}`}
                         hint={t("prefs.row.memory.hint", { level: {
                           small: t("prefs.row.memory.hint.small"),
                           default: t("prefs.row.memory.hint.default"),
                           large: t("prefs.row.memory.hint.large"),
                         }[resources?.next ?? "default"] ?? "" })}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.memory")}
                    disabled={!resources}
                    value={(resources?.next ?? "") as Resources | ""}
                    onChange={(v) => { if (v) chooseResources(v); }}
                    options={[
                      { value: "small", label: t("prefs.memory.small") },
                      { value: "default", label: t("prefs.default") },
                      { value: "large", label: t("prefs.memory.large") },
                    ]}
                  />
                  {resources && resources.next !== resources.running && (
                    <button className="btn small" style={{ marginLeft: 8 }} onClick={() => void onRelaunch()}>{t("prefs.relaunchButton")}</button>
                  )}
                </PrefRow>
                <PrefRow id="Library workers" label={t("prefs.row.workers")} summary={t("prefs.row.workers.summary")}
                         hint={t("prefs.row.workers.hint")}>
                  <SegmentedControl
                    size="small"
                    label={t("prefs.row.workers")}
                    value={thumbThreads}
                    onChange={(n) => { setThumbThreads(n); storeThumbThreads(n); }}
                    options={THUMB_THREADS.map((n) => ({ value: n, label: String(n) }))}
                  />
                </PrefRow>
              </PrefCard>
              <CachePrefs />
              <PrefCard title={t("prefs.card.measuring")}>
                <PrefRow id="Performance overlay" label={t("prefs.row.perfhud")} summary={t("prefs.row.perfhud.summary")}
                         hint={t("prefs.row.perfhud.hint")}>
                  <PrefSwitch checked={perfHud} onChange={onPerfHud} />
                </PrefRow>
                <PrefRow id="GUI benchmark" label={t("prefs.row.bench")} summary={onBenchmark ? t("prefs.row.bench.summary") : t("prefs.openPhoto")}
                         hint={onBenchmark
                           ? t("prefs.row.bench.hint")
                           : t("prefs.openPhoto.hint")}>
                  <button className="btn" disabled={!onBenchmark} onClick={() => onBenchmark?.()}>{t("prefs.run")}</button>
                </PrefRow>
                <PrefRow id="GPU check" label={t("prefs.row.gpucheck")} summary={onGpuCheck ? t("prefs.row.gpucheck.summary") : t("prefs.openPhoto")}
                         hint={onGpuCheck
                           ? t("prefs.row.gpucheck.hint")
                           : t("prefs.openPhoto.hint")}>
                  <button className="btn" disabled={!onGpuCheck} onClick={() => onGpuCheck?.()}>{t("prefs.run")}</button>
                </PrefRow>
                <PrefRow id="Performance tuner" label={t("prefs.row.tuner")} summary={t("prefs.row.tuner.summary")}
                         hint={t("prefs.row.tuner.hint")}>
                  <button className="btn" disabled={!onTune} onClick={() => onTune?.()}>{t("prefs.tune")}</button>
                </PrefRow>
              </PrefCard>
              </>
            )}
            {tab === "about" && (
              <>
                <PrefCard title="Immage">
                  <div className="prefs-legal">
                    <p>Immage {about?.app ?? ""}{about?.commit ? ` ${t("prefs.about.commitInParens", { commit: about.commit })}` : ""}, Copyright © 2026 the Immage authors</p>
                    <p>
                      Its raw processing engine is darktable{about ? ` ${about.darktable.split("~")[0]}` : ""},
                      Copyright © 2009–2026 darktable developers.
                    </p>
                    <p>
                      Immage is free software: you can redistribute it and/or modify it under the terms of the GNU
                      General Public License as published by the Free Software Foundation, either version 3 of the
                      License, or (at your option) any later version.
                    </p>
                    <p>
                      Immage is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without
                      even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
                      General Public License for more details.
                    </p>
                  </div>
                </PrefCard>
                <PrefCard title={t("prefs.card.maps")}>
                  <div className="prefs-legal">
                    <p>Map data © OpenStreetMap contributors, available under the Open Database License (ODbL).
                      Map tiles provided by the OpenStreetMap Foundation.</p>
                    <p>Interactive maps use Leaflet, Copyright © 2010–2023 Volodymyr Agafonkin
                      and © 2010–2011 CloudMade, under the BSD 2-Clause license.</p>
                    <p>The Map panel uses MapLibre GL JS, Copyright © 2023 MapLibre contributors, under the BSD 3-Clause license,
                      with maps from OpenFreeMap © OpenMapTiles and Sentinel-2 cloudless by EOX IT Services GmbH (contains modified
                      Copernicus Sentinel data 2016 &amp; 2017), CC BY 4.0. Place names from GeoNames, CC BY 4.0, shortened.</p>
                    <p>Trip videos are encoded with OpenH264, Copyright © 2013 Cisco Systems, under the BSD 2-Clause license.</p>
                    <button className="btn" onClick={() => void openUrl("https://www.openstreetmap.org/copyright")}>{t("prefs.about.osm")}</button>{" "}
                    <button className="btn" onClick={() => void openUrl("https://github.com/Leaflet/Leaflet/blob/main/LICENSE")}>{t("prefs.about.leaflet")}</button>
                  </div>
                </PrefCard>
                <PrefCard title={t("prefs.card.updates")}>
                  <PrefRow id="Check automatically" label={t("prefs.row.autoupdate")} summary={t("prefs.row.autoupdate.summary")} hint={t("prefs.row.autoupdate.hint")}>
                    <PrefSwitch checked={autoUpdate} onChange={(on) => { setAutoUpdate(on); storeAutoCheck(on); }} />
                  </PrefRow>
                  <PrefRow id="Check for updates" label={t("prefs.row.checkupdate")} hint={updateHint(update, about?.app)}>
                    <button className="btn" disabled={update.kind === "checking" || update.kind === "downloading" || update.kind === "installing"}
                            onClick={() => void checkForUpdate(true)}>{t("prefs.about.checknow")}</button>
                  </PrefRow>
                </PrefCard>
                <PrefCard title={t("prefs.card.license")}>
                  <PrefRow id="License" label={t("prefs.row.gpl")} summary={t("prefs.row.gpl.summary")} hint={t("prefs.row.gpl.hint")}>
                    <button className="btn" disabled={!licenses?.gpl}
                            onClick={() => licenses?.gpl && setViewing({ title: "GNU General Public License", text: licenses.gpl })}
                    >{t("prefs.about.view")}</button>
                  </PrefRow>
                  <PrefRow id="Source code" label={t("prefs.row.source")} hint={sourceUrl(about?.app)}>
                    <button className="btn" onClick={() => void openUrl(sourceUrl(about?.app))}>{t("prefs.about.open")}</button>
                  </PrefRow>
                  <PrefRow id="darktable source" label={t("prefs.row.dtsource")} hint={darktableUrl(about?.darktable)}>
                    <button className="btn" onClick={() => void openUrl(darktableUrl(about?.darktable))}>{t("prefs.about.open")}</button>
                  </PrefRow>
                  <PrefRow id="Bundled libraries" label={t("prefs.row.libs")} summary={licenses?.libraries ? t("prefs.row.libs.summary") : t("prefs.row.libs.summary.none")}
                           hint={licenses?.libraries ? t("prefs.row.libs.hint")
                             : t("prefs.row.libs.hint.none")}>
                    <SegmentedControl
                      size="small"
                      role="group"
                      label={t("prefs.row.libs")}
                      value={"" as "view" | "texts" | ""}
                      onChange={(action) => {
                        if (action === "view" && licenses?.libraries)
                          setViewing({ title: t("prefs.about.libs.title"), text: licenses.libraries });
                        else if (action === "texts" && licenses?.librariesPath)
                          void revealItemInDir(licenses.librariesPath);
                      }}
                      options={[
                        { value: "view", label: t("prefs.about.view"), disabled: !licenses?.libraries },
                        { value: "texts", label: t("prefs.about.licensetexts"), disabled: !licenses?.librariesPath },
                      ]}
                    />
                  </PrefRow>
                  <PrefRow id="App components" label={t("prefs.row.components")} summary={licenses?.notices ? t("prefs.row.components.summary") : t("prefs.row.components.summary.none")}
                           hint={licenses?.notices ? t("prefs.row.components.hint")
                             : t("prefs.row.components.hint.none")}>
                    <button className="btn" disabled={!licenses?.notices}
                            onClick={() => licenses?.notices && setViewing({ title: t("prefs.about.components.title"), text: licenses.notices })}
                    >{t("prefs.about.view")}</button>
                  </PrefRow>
                </PrefCard>
              </>
            )}
            </>)}
          </div>
          <div className="prefs-foot">
            <span className="prefs-note">{t("prefs.note")}</span>
            <button className="btn primary" onClick={onClose}>{t("prefs.done")}</button>
          </div>
        </div>
      </div>
      {backup && <BackupDialog mode={backup} onClose={() => setBackup(null)} />}
      {viewing && <LicenseText title={viewing.title} text={viewing.text} onClose={() => setViewing(null)} />}
    </div>
  );
}
