// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// one open image: control values in Lightroom units, translated to engine
// edits. edits are coalesced: while a render is in flight, further moves
// only mark their module dirty, and the next round sends the latest values once

import { AGX_FIELDS, agxSliderField, boundFields, choiceCovers, choiceOn, controlById, isModuleSetting, localControlById, localFields, localMaps, mapOf, mapsFor,
         mapsWith, MASK_MODULE_CHOICES, MODULE_CHOICES, modules, CONVERSIONS, conversionsOn, forcedChoice, moduleName, NO_TM_CHOICES, REMOVAL_OP,
         CAMERA_IDS, isExposureStart, noCameraMatch, builtOnCamera, cameraLook, cameraRangeShift, heldCameraLook, withCameraLook, PROFILE_MATCH, TM_AGX, TM_NONE, TM_SIGMOID, TONE_MAPPER_ALL_OPS, TONE_MAPPER_OPS, turnOrientation, turnPath, turnRect, type ImageContext,
         MASK_MODULES, type ModuleChoice, type ModuleMap, type Params, type Turn, type Values } from "./manifest";
import { loadModuleChoice } from "./moduleChoice";
import { isPixel, isRefined, neutralLocal, type Mask, type Refine, type Shape } from "./masks";
import { planMerge, type MergePlan } from "./localMerge";
import { DEFAULT_FILL, hasSource, orderSpots, type FillSettings, type Spot } from "./spots";
import { begin, end, progress } from "./activity";
import { perf, type Trace } from "./perf";
import { FRAME_HEAD, renderFrame } from "./sharedFrames";
import { isDetailControl } from "./detailPreview";
import { advancedCopies, basicCopies, pasteTarget, photoField, schemaPaths, type AdvancedCopy } from "./advancedEdits";
import { filmPackValues, SF_PACK_FIELDS, sfId } from "./spektrafilm";
import { MOOD_MASK, MOOD_SUBJECT } from "./moodModel";
import type { Preview } from "./Preferences";
import type { ColorBalanceMaskPreview, CustomHslColor, LiquifyNode, LiquifyState } from "./bindings";
import { commands, type GetReply, type HistoryItem, type Instance, type InstanceReply, type ModuleState, type NoiseProfile, type OrderEntry, type OrderModule, type Value, type InPlaceRemoval, type RemoveInplaceReply } from "./commands";

// one Advanced card's instance: its darktable fields as the client has them
export type AdvancedState = { op: string; priority: number; enabled: boolean; params: Params; defaults: Params; noiseProfiles?: NoiseProfile[] };
export type HistoryColorBalance = Pick<ModuleInfo, "params" | "enabled">;
// a card instance menu action (engine session_instance()); `other` and
// `after` place a move, `name` is a rename's ("" for darktable's own)
// "order" sets the whole pipe order (Module order dialog): `order` is the full
// live list or "reset", `layout` an undo's recorded instances, placed against
// the live list when the action runs; `done` gets the engine's refusal, if any
export type InstanceAction = { action: "new" | "duplicate" | "rename" | "move" | "delete" | "restore" | "order";
                               op: string; priority: number; name?: string; other?: number; after?: boolean; mask?: string;
                               order?: OrderEntry[] | "reset"; layout?: InstanceEntry[]; done?: (error: string | null) => void };
export type InstanceEntry = { op: string; priority: number; name: string; mask?: string };
export type { ColorProfiles, HistoryItem, ModuleState } from "./commands";
// the typed commands, traced under their Rust names as `invoke` traces the rest
export type ModulePresetChange = { action: "save"; name: string } | { action: "delete"; name: string; version: number };

const traced = <T>(command: string, call: () => Promise<T>) => perf.traced<T>(command, call);

// boundFields() plus the white-balance status fields read once on open, so
// Session.open() does not need a second get_params round-trip for refreshWb()
const WB_OPEN_FIELDS: Record<string, string[]> = {
  temperature: ["wb_setting", "late_correction", "wb_locked", "wb_trouble"],
  channelmixerrgb: ["illuminant"],
};
let cachedOpenFields: Record<string, string[]> | null = null;
function openFields(): Record<string, string[]> {
  if (cachedOpenFields) return cachedOpenFields;
  const out: Record<string, string[]> = {};
  for (const [op, fields] of Object.entries(boundFields())) out[op] = [...fields];
  for (const [op, fields] of Object.entries(WB_OPEN_FIELDS)) {
    const existing = out[op] ?? (out[op] = []);
    for (const f of fields) if (!existing.includes(f)) existing.push(f);
  }
  return cachedOpenFields = out;
}

export const wbPresets = () => traced("wb_presets", () => commands.wbPresets());
export const colorProfiles = () => traced("color_profiles", () => commands.colorProfiles());

type ModuleRequest = { enabled?: boolean; reset?: boolean; restore?: ModuleState | "opened"; preset?: string };

// the instance a history item is for, and the ModuleMap op its sliders use:
// Immage's own named instances carry their name, as manifest's "op#name"
export const instanceKey = (h: { op: string; priority?: number | null }) => `${h.op}#${h.priority}`;
// whether any of the mask's sliders is off neutral
const maskHasSliders = (m: Mask) => localMaps.some((map) =>
  map.controls.some((id) => m.values[id] !== (localControlById.get(id)?.neutral ?? 0)));
// Existing Texture/Sharpening masks can own tagged instances of the same op.
const maskOpKey = (i: Pick<Instance, "op" | "name" | "mask">) =>
  i.op + (i.mask && i.name.startsWith(`${i.mask}#`) ? i.name.slice(i.mask.length) : "");
// custom HSL colors sent switched off but kept, so they come back as they were
const mutedColors = (colors: CustomHslColor[]) => colors.map((c) => ({ ...c, hidden: true }));
export const mapOpOf = (h: HistoryItem) => h.label ? `${h.op}#${h.label}` : h.op;
type ModuleInfo = GetReply["modules"][string];

// what to render: the whole image fitted into width x height, or, with a
// scale (1 is 100%), the width x height window at (x, y) of the scaled image
export type View = {
  width: number; height: number; scale?: number; x?: number; y?: number;
  // a smaller frame while a control is dragged, shown enlarged; a full one
  // follows on release
  draft?: boolean;
  detail?: boolean;
  loupe?: boolean;
};

// left out of drag frames, every instance (masks' too), and back on the
// full frame at release: Grain costs about 200 ms a draft frame, Texture and
// Sharpening (diffuse) about 100 and 50 ms (measured with benchmarking/bench.py).
// sharpen costs a few ms, but a drag frame is soft either way, so it goes too.
// the same for every profile; they differ in draft size, not in what a draft
// leaves out
const DRAFT_SKIP: Record<Preview, string[]> = {
  quality: ["grain", "diffuse", "sharpen"],
  balanced: ["grain", "diffuse", "sharpen"],
  performance: ["grain", "diffuse", "sharpen"],
};
// a drag's draft, smaller again each way while darktable takes longer than
// the target on it: an Exposure draft was 65-70 ms of pipeline at half size
// on an M4, and about as long again waiting behind the one before, against
// 20 ms for Contrast (gui-2026-10-28T10-36-27). in fixed steps, as the pipe
// cache keys on the frame's size: a draft at a new size runs the drag pipe
// from the raw. kept by module for the app's run, so its next drag starts
// at the size it ended on
const DRAFT_STEPS = [1, 0.7, 0.5];
// no draft for this long ends a drag (settleDraftSize); a drag of fewer
// timed frames than this says too little to resize the next one, unless each
// took over this many times the target: a drag that slow has only a frame or two
// a module's reading that a render ran over: how long the engine must have
// been left alone before it is read again, at first and at most
const READ_QUIET_MS = 150;
const READ_QUIET_MAX_MS = 2400;
// the pad's turn before a RAW's first sharp frame (Session.padTurn): how long
// a pad has to ask for its pictures, and the longest the frame waits for them
const PAD_ASKS_MS = 800, PAD_TURN_MS = 5000;
const DRAG_PAUSE_MS = 400, DRAG_MIN_FRAMES = 3, DRAG_FAR_OVER = 2;
const draftSteps = new Map<string, number>();
export type DraftLimits = { target: number; smallest: number; start?: number };

// left out of the idle base, which lies under the sharp frame and feeds the
// navigator and histogram: with a heavy edit Grain is 1.6 s of it and
// diffuse another 1.1 s on the CPU (measured with benchmarking/bench.py)
const BASE_SKIP: Record<Preview, string[]> = {
  quality: ["grain", "diffuse"],
  balanced: ["grain", "diffuse"],
  performance: ["grain", "diffuse"],
};
// the modules besides flip that move pixels: an edit to one moves the
// shown frame that masks and spots are kept in (flip is turn()'s)
const FRAMING = new Set(["crop", "ashift", "lens"]);
// an edit to one of these, or to a module that moves pixels, has the main pipe
// demosaic the whole raw again. with Capture Sharpening on that is seconds on
// the CPU (5.8 s for a 105 MP raw on an i7-9750H), so the photo first shows a
// frame from the drag pipe's reduced raw (0.5 s), then the sharp one (pump)
const RAW_STAGE = new Set(["rawprepare", "temperature", "highlights", "cacorrect", "hotpixels", "rawdenoise",
                           "demosaic", "flip", "liquify", ...FRAMING]);
// a drag of one of these may draw its frames from the engine's reduced raw
// (session_drag_ready): on the full raw each move demosaics all of it again.
// Hot pixels and RAW denoise read single pixels and noise, which the reduced
// raw has averaged, so their drags stay on the full raw to match the release.
// other modules' drags find the full raw's demosaic in the drag pipe's cache.
// liquify's warps go by liquify_set, never as a drag's ops
const REDUCED_DRAG = new Set([...RAW_STAGE].filter((op) => !["hotpixels", "rawdenoise", "liquify"].includes(op)));
// mask tools whose color balance rgb option is the slider in the mask's
// shared instance, with no choice map of its own (manifest.ts,
// MASK_MODULE_CHOICES): the slider says whether the tool is used, and a mask
// with neither module's instance was made before the choice, on color
// balance rgb (1)
const MASK_SHARED_SLIDER: Record<string, string> = { contrast: "l_contrast", saturation: "l_saturation" };

export type Frame = {
  width: number;
  height: number;
  fullWidth: number;  // the image at 100%, after crops and rotation
  fullHeight: number;
  x: number;          // where the window sits in the scaled image
  y: number;
  view: View;
  pixels: Uint8ClampedArray<ArrayBuffer>;
  hash?: bigint;      // darktable's, the same for the same frame rendered again (render only)
  ms: number;
  before?: boolean;   // rendered with the Before view's settings
  trace?: Trace;      // its timings, for the performance overlay
};

// where a frame is drawn when the image is shown z times its size: k times
// the frame's size, its corner (x, y) screen pixels from the image's.
// darktable's pixel i shows the image at i / scale, at the pixel's corner
// and not its middle, so a frame drawn k times larger sits (k - 1) / 2
// screen pixels right and down of one drawn 1:1: a half-size draft was half
// a pixel off the full frame after it
export function framePlace(f: Pick<Frame, "x" | "y" | "view" | "fullWidth" | "fullHeight">, z: number) {
  // the scale _render (engine/main.c) fits a frame at: its size is rounded
  // down each way, so its width or height alone gives one a little off
  const scale = f.view.scale ?? Math.min(1, f.view.width / f.fullWidth, f.view.height / f.fullHeight);
  const k = z / scale;
  return { k, x: (f.x / scale) * z - (k - 1) / 2, y: (f.y / scale) * z - (k - 1) / 2 };
}

// the module whose instance holds a mask's refinements before it has any
// adjustment
const REFINE_CARRIER = "exposure";

// what Match Camera found for photos this run, by files and starting exposure, or
// why it found nothing (Session.matchCamera). a match the user picks is made anew
const openingMatches = new Map<string, Values | string>();
const keepMatch = (key: string | null, found: Values | string) => {
  if (key === null) return;
  openingMatches.delete(key);
  openingMatches.set(key, found);
  if (openingMatches.size > 500) openingMatches.delete(openingMatches.keys().next().value!);
};
// a new photo is on show this long before it is matched: reading the raw again
// cannot be stopped, and the next photo would wait for it
const MATCH_DWELL_MS = 600;
// a draft this long after the last may run from the raw (engine/main.c, _REST_US)
const DRAFT_COLD_MS = 55_000;
// Copy Settings' Profile, where Basic's values do not say all of it
// (Session.copyAgx): AgX's settings; the sliders and profile to copy in the
// place of Basic's; and, for Match Camera, how far Black and White Relative
// Exposure were moved from the match, which each photo's own match is moved by
export type AgxCopy = { params?: Params; values?: Values; range?: [number, number] };

export class Session {
  imgid = 0;
  values: Values = {};
  neutral: Values = {};
  // after the image's sidecar is written, so its thumbnail can be refreshed;
  // `edited` is whether darktable now counts the photo as altered
  onSaved: ((edited: boolean) => void) | null = null;
  // a background save failed (a read-only folder, a full disk): the edit is
  // not in the sidecar until a later save works. without it, onError
  onSaveError: ((error: string) => void) | null = null;
  // what the engine was last told of the Before view
  private engineBefore = false;
  // maps whose module settings the controls cannot represent, such as a tone
  // curve drawn in darktable. their fields are left alone until one of their
  // own controls moves
  foreign = new Set<ModuleMap>();
  private info: Record<string, ModuleInfo> = {};
  // the photo carries its own lens correction: darktable's lens module starts on embedded metadata
  get lensEmbedded() { return this.info.lens?.defaults.method === 0; }
  // Lensfun's database has a lens for the photo
  get lensfunKnown() { return !!this.info.lens?.defaults.lens_lensfun; }
  // the crop the photo starts with: crop's own defaults, which carry a raw's
  // camera aspect crop (an Olympus ORF opens 0, 0.1256, 1, 0.8744), not 0/0/1/1
  startingCrop(): { l: number; t: number; r: number; b: number } {
    const d = this.info.crop?.defaults;
    return { l: d?.cx ?? 0, t: d?.cy ?? 0, r: d?.cw ?? 1, b: d?.ch ?? 1 };
  }
  // a crop is still the one the photo opened with (default: the current one):
  // a camera crop shows the whole film strip, sprocket holes and rebate
  // included, so it is uncropped
  uncropped(rect?: { l: number; t: number; r: number; b: number }): boolean {
    const c = this.startingCrop(), v = this.values;
    const r = rect ?? { l: v.crop_l ?? 0, t: v.crop_t ?? 0, r: v.crop_r ?? 1, b: v.crop_b ?? 1 };
    return Math.abs(r.l - c.l) < 1e-3 && Math.abs(r.t - c.t) < 1e-3
      && Math.abs(r.r - c.r) < 1e-3 && Math.abs(r.b - c.b) < 1e-3;
  }
  private ctx: ImageContext = { sensorWidth: 1, sensorHeight: 1, orientation: 0, camera: 0 };
  private dirty = new Set<string>();
  // ops sent since the last full frame: a drag of Grain or Sharpening still
  // shows them, while any other drag leaves them out (DRAFT_SKIP)
  private draftKeep = new Set<string>();
  private needRender = false;
  private busy = false;
  // A single notification shared by all current waiters. Recheck the
  // condition after waking, since another edit may already have started.
  private progressWait?: Promise<void>;
  private progressWake?: () => void;
  private waitForProgress() {
    return this.progressWait ??= new Promise<void>((resolve) => { this.progressWake = resolve; });
  }
  private notifyProgress() {
    this.progressWake?.();
    this.progressWait = this.progressWake = undefined;
  }
  private backgroundFailure: string | null = null;
  // what stopped the pump last, until it runs again
  private pumpFailure: string | null = null;
  private saveTimer: number | undefined;
  // edits not yet in the sidecar; saving also drops the cached thumbnail,
  // so an untouched image is not saved on close
  private unsaved = false;
  // the engine this session opened its photo in is gone (abandon)
  private dead = false;
  // The editor supplies its current engine epoch only while this session owns it.
  readoutEpoch: () => number | null = () => null;
  private pipeActivity = 0;
  // unchanged while nothing was asked of the photo: a picture made since is of the edit as it is
  get activity() { return this.pipeActivity; }
  // edits asked for, whichever queue they take: pipeActivity counts renders too
  private editActivity = 0;
  private stepActivity = 0;              // the part of it that is no drag or slider under way

  // modules switched off for the moment without touching their settings,
  // such as crop while the crop tool shows the whole image
  private bypassed = new Set<string>();
  // Lightroom's Before view: every control at the image's own default,
  // except those `keep` names (the crop), rendered but never saved
  private before: ((id: string) => boolean) | null = null;
  // a panel's eye held: these controls render at their defaults, as in the
  // Before view, while the sliders keep their values. masks, spots and the
  // look stay on
  private peeked: ReadonlySet<string> | null = null;
  // what is on screen is not the edit (the Before view or a peek): nothing
  // of it is saved or kept as the edit's frames
  private get viewing() {
    return !!this.before || !!this.peeked;
  }
  // the look (a darktable style on extra module instances), by name, and
  // the file it came from when known; the Before view takes it off
  look: string | null = null;
  lookPath: string | null = null;
  private wantLook: string | null | undefined = undefined;
  // how strongly the look applies, 0-100
  lookAmount = 100;
  private wantLookAmount: number | undefined = undefined;
  // masks: the shapes and local values the client edits, and what of them
  // the engine has yet to hear. ops lists the modules each mask has an
  // instance of, so a slider back at zero still reaches its instance
  masks: Mask[] = [];
  private maskOps = new Map<string, Set<string>>();
  private dirtyShapes = new Set<string>();
  private dirtyLocal = new Map<string, Set<string>>();
  private dirtySimple = new Map<string, Map<string, Params>>();
  private maskStatesPending = new Map<string, Record<string, ModuleState>>();
  private maskStatesSource = new Map<string, string>();
  private maskResetPending = new Set<string>();
  private deletedMasks: string[] = [];
  // names the engine knows a mask by, and renames it has yet to hear
  private sentMasks = new Set<string>();
  private renames: [string, string][] = [];
  // a send under way: its queues are already emptied, but the engine has
  // not heard all of it yet
  private sendingMasks = false;
  // masks' shared instances (localMerge.ts) as last sent, by combined mask,
  // and which masks could share then. a photo's first mask edit sends every
  // mask's own instances again, which turns a photo from before sharing
  // into one that shares
  private sentShared = new Map<string, { members: string; params: string }>();
  private couldShare = new Map<string, boolean>();
  private sharing = false;
  // a mask was edited since the photo opened: until then the Before view's
  // resends leave a photo from before sharing as it was
  private edited = false;
  // the mask a drag edits, out of the combined masks on its own instances
  // until the drag ends: changing a member re-renders the whole combined
  // mask, some 9 ms a brush stroke, while the others' stays in darktable's
  // drawn mask cache and their instances' output in the pipe's
  private lifted: string | null = null;
  // heal, clone, fill and blur spots, in the engine's order (heal and clone
  // first): all of them go whenever one changes, being few
  spots: Spot[] = [];
  // each fill and blur layer's settings, which its spots share (a retouch
  // instance of its own in the engine); there is always one
  layers: FillSettings[] = [DEFAULT_FILL];
  // whether the image had an edit when it was opened, which decides whether
  // the new-photos defaults apply
  wasEdited = true;
  // opened for its edit alone (open's `editOnly`): no raw decoded and no
  // pipe, so no masks, spots, renders or previews; the engine serves params,
  // looks and saves only (main.c, _pipeless_serves)
  pipeless = false;
  // whether the photo is still at its unedited opening baseline
  get isBaseline() { return this.baseline; }
  // a new photo, whose saves record those defaults as its unedited baseline
  // until the user's first change (endBaseline()), and whether the engine
  // has yet to hear that it came
  private baseline = false;
  private baselineEnd = false;
  // A fresh RAW's foreground render waits until the page has applied its
  // synchronous new-photo defaults. The gate never covers metadata or files.
  private openingRenderHeld = false;
  // its darktable history when opened: the defaults darktable applies, and
  // any edit kept from before
  history: HistoryItem[] = [];
  // instances the History panel switched, by instanceKey: their state now,
  // and as the photo opened, which undo goes back to
  moduleStates = new Map<string, ModuleState>();
  private modulesOpened = new Map<string, ModuleState>();
  private modulePending: { key: string; op: string; priority: number; req: ModuleRequest }[] = [];
  private resetModulesPending = false;
  // those deleted: switched off, and gone from the history at the next save
  // (the engine's _prune_off), or reset if darktable starts them on
  deleted = new Set<string>();
  // every instance asked for, at once: moduleStates follows only the replies
  touched = new Set<string>();
  onModules: (() => void) | null = null;
  // the removals made in place have changed: applied, undone, redone or reset
  onRemoval: (() => void) | null = null;
  // per tool, the module values that held edits when the photo opened, and
  // the module chosen then: those edits stay flagged only while it is shown
  usedModules: Record<string, number[]> = {};
  private openedModule: Record<string, number> = {};
  // per tool, the last module shown that shares the tool's sliders
  private sharedHolder: Record<string, number> = {};
  // the tool's modules that hold adjustments, the shown one included: those
  // the photo opened with, and those whose own sliders are away from neutral
  // (switching away from them leaves those edits unapplied). A tool with its
  // own sliders hides the shared one (Contrast under the equalizer) without
  // applying it: the module that held it keeps the edit. Modules that share
  // the sliders hold them only while shown
  private adjustedCache = new Map<string, number[]>();
  adjustedModules(control: string): number[] {
    const c = MODULE_CHOICES.find((x) => x.control === control);
    if (!c) return [];
    const cur = this.values[control];
    const off = (id: string) => Math.abs((this.values[id] ?? 0) - (this.neutral[id] ?? 0)) > 1e-6;
    const out = new Set<number>(this.openedModule[control] === cur ? this.usedModules[control] ?? [] : []);
    for (const o of c.options) if (o.controls.some(off)) out.add(o.value);
    const ownIds = new Set(c.options.flatMap((o) => o.controls));
    if ((c.covers ?? []).some((id) => !ownIds.has(id) && off(id))) {
      const here = c.options.find((o) => o.value === cur);
      out.add(here && !here.controls.length ? cur : this.sharedHolder[control] ?? c.options.find((o) => !o.controls.length)!.value);
    }
    const next = [...out];
    const prev = this.adjustedCache.get(control);
    if (prev && prev.length === next.length && prev.every((v, i) => v === next[i])) return prev;
    this.adjustedCache.set(control, next);
    return next;
  }
  // a raw file rather than a JPEG, HEIC or other rendered one
  raw = true;
  // a display-referred, already tone-mapped format (JPEG, SDR PNG/TIFF/WebP/HEIC)
  ldr = false;
  get toneMappable() { return !this.ldr; }
  private skipToneMapper(op: string) {
    return !this.toneMappable && TONE_MAPPER_OPS.has(op);
  }
  private get noToneMapper() {
    return !this.toneMappable || (this.wasEdited && this.values.tm_mode === TM_NONE);
  }
  private resolveModuleChoice(c: ModuleChoice, pick: number) {
    return this.noToneMapper && c.control in NO_TM_CHOICES && pick === 0 ? NO_TM_CHOICES[c.control] : pick;
  }
  // When no tone mapper is active, move any tool still pointing at the tone
  // mapper to its non-tone-mapper default (same modules as masks).
  private syncNoTmChoices() {
    if (this.toneMappable && this.values.tm_mode !== TM_NONE) return;
    for (const [control, fallback] of Object.entries(NO_TM_CHOICES)) {
      if (this.values[control] === 0) this.values[control] = fallback;
      if (this.neutral[control] === 0) this.neutral[control] = fallback;
    }
  }
  // Currently enabled global (non-mask, non-look) tone mapper instances.
  activeToneMappers(exclude?: { op: string; priority: number }): { op: string; priority: number; title: string }[] {
    const out: { op: string; priority: number; title: string }[] = [];
    const seen = new Set<string>();
    const skip = (op: string, priority: number) =>
      exclude?.op === op && exclude.priority === priority;
    const isEnabled = (op: string, priority: number, fallback: boolean) => {
      const key = `${op}#${priority}`;
      if (this.deleted.has(key) || this.instancesDeleted.has(key)) return false;
      const adv = this.advanced.get(key);
      if (adv) return adv.enabled;
      const st = this.moduleStates.get(key);
      if (st) return st.enabled;
      if (priority === 0 && TONE_MAPPER_OPS.has(op) && this.toneMappable && (op === "agx" || op === "sigmoid")) {
        if (conversionsOn(this.values).some((c) => c.off.has(op))) return false;
        return op === "agx" ? this.values.tm_mode === TM_AGX : this.values.tm_mode === TM_SIGMOID;
      }
      if (priority === 0 && this.info[op]) return this.info[op].enabled;
      return fallback;
    };
    if (this.instances.length) {
      for (const i of this.instances) {
        if (i.owner !== null || !TONE_MAPPER_ALL_OPS.has(i.op) || skip(i.op, i.priority)) continue;
        const key = `${i.op}#${i.priority}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (isEnabled(i.op, i.priority, i.enabled))
          out.push({ op: i.op, priority: i.priority, title: moduleName(i.op) });
      }
      return out;
    }
    for (const op of ["agx", "sigmoid"] as const) {
      if (skip(op, 0)) continue;
      seen.add(`${op}#0`);
      if (isEnabled(op, 0, false)) out.push({ op, priority: 0, title: moduleName(op) });
    }
    for (const h of this.history) {
      if (h.priority == null || h.masked || !TONE_MAPPER_ALL_OPS.has(h.op) || skip(h.op, h.priority)) continue;
      const key = `${h.op}#${h.priority}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (isEnabled(h.op, h.priority, h.enabled))
        out.push({ op: h.op, priority: h.priority, title: h.name || moduleName(h.op) });
    }
    return out;
  }
  // Turn off every active global tone mapper other than `keep`.
  disableOtherToneMappers(keep?: { op: string; priority: number }) {
    for (const tm of this.activeToneMappers(keep)) {
      const key = `${tm.op}#${tm.priority}`;
      if (this.advanced.has(key)) this.setAdvancedEnabled(tm.op, tm.priority, false);
      else if (tm.priority === 0 && (tm.op === "agx" || tm.op === "sigmoid")) {
        if (keep?.op !== "agx" && keep?.op !== "sigmoid") this.set("tm_mode", TM_NONE);
      } else {
        this.setModuleState({ op: tm.op, priority: tm.priority }, { enabled: false });
      }
    }
  }
  private spotsDirty = false;
  private observedSpotIds = new Set<number>();
  private spotsRefresh = false;
  // A projection refresh after an Advanced edit is not a Basic history step.
  spotsRevision = Symbol();
  spotPresence: ReadonlyMap<number, boolean> = new Map();
  private createdSpotIds = new Set<number>();
  private openedRetouchScales = new Map<string, Params>();
  // the layers whose settings the engine has yet to hear
  private fillDirty = new Set<number>();
  // whether the engine has them on: the Before view takes them off
  private spotsOn = true;
  // custom HSL colors (global and per-mask) and pending engine syncs
  customHsl: CustomHslColor[] = [];
  private customHslDirty = new Set<string>();
  private customHslBwDirty: boolean | null = null;
  // masks and spots are kept in the shown frame, which a turn, a crop or a
  // lens or perspective correction changes; they are read back from the
  // engine once it has the new one
  private reshape = false;
  onShapes: ((spotMembershipChanged?: boolean) => void) | null = null;

  // the photo's white balance is set in the white balance module with color
  // calibration off: temperature on, neither camera reference (wb.c's
  // wb_setting 3) nor prepared for color calibration, channelmixerrgb off.
  // the panels note it; refreshWb keeps it current (see changed)
  wbInModule = false;
  // color calibration adapts from its own illuminant, so darktable locks the
  // white balance controls that no longer decide the colors
  wbLocked = false;
  // darktable's warnings on the white balance card and, by instance, on color
  // calibration's (wb.c, wb_trouble_read); 0 is none
  wbTrouble = 0;
  catTrouble = new Map<number, number>();
  // the white balance card asks the viewer to pick an area of the photo
  onWbAreaPick: (() => void) | null = null;
  onModuleAreaPick: ((apply: (area: [number, number, number, number], sampleHue: boolean, shift?: boolean) => void, point?: boolean) => void) | null = null;
  private wbTimer: ReturnType<typeof setTimeout> | undefined;
  async refreshWb() {
    clearTimeout(this.wbTimer);
    // a batch's background session shows no panels
    if (this.gone || this.background) return;
    let now = false, locked = false, trouble = 0;
    const cats = new Map<number, number>();
    try {
      const priorities = this.instances.filter((i) => i.op === "channelmixerrgb").map((i) => i.priority);
      const r = await traced("get_params", () => commands.getParams({
        temperature: ["wb_setting", "late_correction", "wb_locked", "wb_trouble"], channelmixerrgb: ["illuminant"],
        ...Object.fromEntries(priorities.map((p) => [`channelmixerrgb@${p}`, ["wb_trouble"]])) }));
      for (const p of priorities) cats.set(p, r.modules[`channelmixerrgb@${p}`]?.params.wb_trouble ?? 0);
      const t = r.modules.temperature, c = r.modules.channelmixerrgb;
      now = !!t?.enabled && t.params.wb_setting !== 3 && !t.params.late_correction && !c?.enabled;
      locked = !!t?.params.wb_locked;
      trouble = t?.params.wb_trouble ?? 0;
    } catch { return; }
    const same = now === this.wbInModule && locked === this.wbLocked && trouble === this.wbTrouble
      && JSON.stringify([...cats]) === JSON.stringify([...this.catTrouble]);
    if (same || this.gone) return;
    this.wbInModule = now;
    this.wbLocked = locked;
    this.wbTrouble = trouble;
    this.catTrouble = cats;
    this.onModules?.();
  }

  // the photo's file
  private path = "";

  constructor(
    private size: () => View,
    private onFrame: (f: Frame) => void,
    private onError: (e: string) => void,
    private background = false,
  ) {}

  // `imgid` picks one of the file's versions; without it, the original.
  // `editOnly` asks a batch's background session for the edit alone, which
  // the engine gives only to a photo already edited (`pipeless`)
  static async open(path: string, imgid: number | null, size: Session["size"], onFrame: Session["onFrame"],
                    onError: Session["onError"], background = false,
                    editOnly: "decoded" | "any" | null = null, deferFreshRawRender = false,
                    padFirst: ((edited: boolean) => boolean) | null = null): Promise<Session> {
    const opened = await traced("open_image", () =>
      commands.openImage(path, imgid !== null && imgid > 0 ? imgid : null, background ? editOnly : null));
    const s = new Session(size, onFrame, onError, background);
    s.imgid = opened.imgid;
    s.path = path;
    s.pipeless = opened.pipeless ?? false;
    s.wasEdited = !opened.fresh;
    s.baseline = opened.fresh;
    s.openingRenderHeld = deferFreshRawRender && opened.fresh && opened.raw && !background;
    if (padFirst && opened.reduced && !background) { s.padFirst = padFirst; s.padTurn = "due"; }
    s.raw = opened.raw;
    s.ldr = opened.ldr ?? !opened.raw;
    s.look = opened.look;
    s.lookAmount = opened.look_amount;
    const [reply, history, rawMasks, rawSpots, rawHsl] = await Promise.all([
      traced("get_params", () => commands.getParams(openFields())),
      traced("history", () => commands.history(null)),
      s.pipeless ? null : traced("masks", () => commands.masks(localFields())),
      s.pipeless ? null : traced("spots", () => commands.spots(null, null)),
      s.pipeless ? null : traced("hsl_custom", () => commands.hslCustom(null, null, null, null, null, null)),
    ]);
    s.info = reply.modules;
    s.history = history;
    // flip's own setting wins; -1 means "as the camera recorded it"
    const flip = s.info.flip;
    s.ctx = {
      sensorWidth: opened.sensor_width,
      sensorHeight: opened.sensor_height,
      orientation: flip?.enabled && flip.params.orientation >= 0 ? flip.params.orientation : opened.orientation,
      camera: opened.orientation,
      sensor: opened.sensor,
    };
    // a conversion (a negative, a film simulation) keeps its modules off
    // with their settings, for when it is turned back: their sliders are
    // read as if they were on
    for (const conv of CONVERSIONS) {
      if (!s.info[conv.op]?.enabled) continue;
      // the first instance's entry carries darktable's preset label, if any
      // an instance of the app's own (the negative's Dehaze) is not the photo's
      // module of that op: its entry must not read the photo's own as held on
      const used = new Set(s.history.flatMap((h) => h.label === "negative" ? [] : [mapOpOf(h), h.op]));
      for (const op of conv.off) if (s.info[op] && used.has(op)) s.info[op] = { ...s.info[op], enabled: true };
    }
    for (const m of modules) {
      const info = s.info[m.op];
      const fromDefaults = m.read(info.defaults, info.defaults, s.ctx);
      // On LDR (already tone-mapped) photos, do not read agx/sigmoid into
      // tm_mode or Basic sliders: legacy <=0.47.1 XMPs stay untouched and
      // Simple controls map to non-tone-mapper modules (TM_NONE).
      // a gated module (Negative's white balance) is off while its conversion
      // is, with its settings: read them all the same
      const current = (info.enabled || m.gate || m.readOff) && !s.skipToneMapper(m.op)
        ? m.read(info.params, info.defaults, s.ctx, s.values) : {};
      for (const id of m.controls) {
        const c = controlById.get(id)!;
        const neutral = c.neutral ?? fromDefaults[id];
        s.neutral[id] = neutral;
        if (info.enabled && !s.skipToneMapper(m.op) && current[id] === undefined) s.foreign.add(m);
        // a control several maps share takes its value from the one whose
        // module is on
        if (current[id] !== undefined || s.values[id] === undefined)
          s.values[id] = s.snap(id, current[id] ?? neutral, neutral);
      }
    }
    if (!s.pipeless && rawMasks) {
      s.applyMasks(rawMasks);
      // Mood's record can name a subject whose outline the photo no longer
      // holds (an edit saved without it). Light on subject and the subject's
      // own color then have nothing to act on: the subject reads as not
      // picked, so the panel offers Pick subject again
      if ((s.values[MOOD_SUBJECT] ?? 0) > 0 && !s.masks.some((m) => m.name === MOOD_MASK))
        s.values[MOOD_SUBJECT] = s.neutral[MOOD_SUBJECT] ?? 0;
    }
    s.chooseModules();
    if (!s.pipeless && rawSpots) s.readSpots(rawSpots);
    if (!s.pipeless && rawHsl) s.customHsl = rawHsl.colors;
    if (!background) {
      const t = s.info.temperature, c = s.info.channelmixerrgb;
      s.wbInModule = !!t?.enabled && t.params.wb_setting !== 3 && !t.params.late_correction && !c?.enabled;
      s.wbLocked = !!t?.params.wb_locked;
      s.wbTrouble = t?.params.wb_trouble ?? 0;
    }
    s.requestRender();
    return s;
  }

  // Batch operations reopen the same engine image without starting a new UI
  // editing history. Earlier native-module undo steps still refer to the
  // original opening state, not to the freshly loaded pasted state.
  inheritUndo(from: Session) {
    if (from.imgid !== this.imgid) return;
    this.modulesOpened = new Map(from.modulesOpened);
    this.moduleStates = new Map(from.moduleStates);
    this.touched = new Set(from.touched);
    this.deleted = new Set(from.deleted);
  }

  // a tool's module: the one the photo uses, else what Preferences picks,
  // which a photo not yet edited always takes. a module that is on but
  // leaves the tool's sliders at neutral is not used: AgX is on for every
  // photo, whether or not it carries Contrast. the tool's sliders are then
  // read from the chosen module alone
  private chooseModules() {
    for (const c of MODULE_CHOICES) {
      const pick = this.resolveModuleChoice(c, loadModuleChoice(c.id));
      this.neutral[c.control] = pick;
      const covers = choiceCovers(c);
      const reads = (m: ModuleMap) => {
        if (this.skipToneMapper(m.op)) return null;
        const info = this.info[m.op];
        return info?.enabled && !this.foreign.has(m) ? m.read(info.params, info.defaults, this.ctx, this.values) : null;
      };
      const ofOption = (o: number) => modules.filter((m) => m.choice?.control === c.control && m.choice.value === o);
      const usedAll = c.options.filter((o) =>
        !(this.noToneMapper && c.control in NO_TM_CHOICES && o.value === 0) &&
        ofOption(o.value).some((m) => {
          const r = reads(m);
          return r && covers.some((id) => id in r && Math.abs(r[id] - (this.neutral[id] ?? 0)) > 1e-6);
        }));
      const used = usedAll[0];
      this.usedModules[c.control] = usedAll.map((o) => o.value);
      // a conversion's tools run on modules it keeps, whatever the photo holds
      const value = forcedChoice(this.values, c.control) ?? (this.wasEdited && used ? used.value : pick);
      this.values[c.control] = value;
      this.openedModule[c.control] = value;
      // only the chosen module's maps say what the shared sliders hold
      for (const id of covers) if (id in this.neutral) this.values[id] = this.neutral[id];
      for (const m of ofOption(value)) {
        const r = reads(m);
        for (const id of covers) if (r && id in r) this.values[id] = this.snap(id, r[id], this.neutral[id]);
      }
    }
  }

  // the modules Preferences picks for each tool, which Reset returns a photo to
  preferredModules(): [string, number][] {
    return MODULE_CHOICES.map((c) => [c.control, this.neutral[c.control] = this.resolveModuleChoice(c, loadModuleChoice(c.id))]);
  }

  // Refresh unused tools without replacing any current global or masked edits.
  refreshModuleChoices() {
    if (this.closing) return;
    for (const c of MODULE_CHOICES) {
      const current = this.values[c.control];
      const option = c.options.find((o) => o.value === current);
      const controls = c.covers ?? option?.controls ?? [];
      const used = modules.some((m) => m.choice?.control === c.control && this.foreign.has(m))
        || controls.some((id) => Math.abs((this.values[id] ?? 0) - (this.neutral[id] ?? 0)) > 1e-6);
      const pick = this.resolveModuleChoice(c, loadModuleChoice(c.id));
      this.neutral[c.control] = pick;
      if (!used && forcedChoice(this.values, c.control) === undefined) this.set(c.control, pick);
    }
    this.masks = this.masks.map((mask) => {
      const values = { ...mask.values };
      for (const c of MASK_MODULE_CHOICES) {
        const maps = localMaps.filter((m) => m.choice?.control === c.control);
        const shared = MASK_SHARED_SLIDER[c.id];
        const ids = shared ? [shared, ...maps.flatMap((m) => m.controls)] : maps.flatMap((m) => m.controls);
        const used = ids.some((id) =>
          Math.abs((values[id] ?? 0) - (localControlById.get(id)?.neutral ?? 0)) > 1e-6);
        if (!used) values[c.control] = loadModuleChoice(c.id, "masks");
      }
      return { ...mask, values };
    });
    this.onShapes?.();
    this.onModules?.();
  }

  // round onto the control's step, and let float noise read as neutral. a
  // slider keeps a value past its track, which darktable's own modules and
  // Advanced can set: the module is written whole, so a clamped one would go
  // into the photo when another of its sliders moves
  private snap(id: string, v: number, neutral: number): number {
    const c = controlById.get(id)!;
    if (!Number.isFinite(v) || Math.abs(v - neutral) < c.step / 2) return neutral;
    const snapped = c.slider ? v : Math.round(v / c.step) * c.step;
    return c.readsPast || !c.kind || c.kind === "slider" ? snapped : Math.min(c.max, Math.max(c.min, snapped));
  }

  // A Basic write sends all mapped siblings. During Advanced readback,
  // keep only the controls explicitly set since this frame was sent.
  private dragReadbackIds: Set<string> | null = null;

  set(id: string, v: number, coalesce = false) {
    if (this.closing) return;
    if (!mapOf.has(id) || (this.values[id] === v && !this.dragReadbackIds?.has(id))) return;
    if (id === "tm_mode" && !this.toneMappable && v !== TM_NONE) return;
    if (id in NO_TM_CHOICES && v === 0 && (!this.toneMappable || this.values.tm_mode === TM_NONE)) return;
    perf.input(id);
    this.activeDetailControl = this.size().draft && isDetailControl(id) ? id : null;
    this.onDetailControl?.(this.activeDetailControl);
    const choice = MODULE_CHOICES.find((c) => c.control === id);
    const was = choice?.options.find((o) => o.value === this.values[id]);
    if (was && !was.controls.length) this.sharedHolder[id] = was.value;
    this.dragReadbackIds?.delete(id);
    this.values[id] = v;
    if (id === "bw_mode" && this.customHsl.length > 0 && !this.customHslDirty.has("")) this.customHslBwDirty = v === 1;
    if (id === "tm_mode" && v === TM_NONE) this.syncNoTmChoices();
    if (id === "orient") this.orient(v);
    this.conversionChanged(id);
    for (const m of mapsWith(id)) {
      if (this.skipToneMapper(m.op)) continue;
      this.foreign.delete(m);
      this.dirty.add(m.op);
    }
    this.needRender = true;
    this.submitEdits(coalesce);
  }

  private editFrame: number | null = null;
  private coalesceWait?: number;
  // an edit that does not go through submitEdits
  private pumpEdit() {
    this.editActivity++;
    this.stepActivity++;
    void this.pump();
  }
  private submitEdits(coalesce: boolean) {
    this.pipeActivity++;
    this.editActivity++;
    if (!coalesce) this.stepActivity++;
    // An in-flight job already batches input until it completes. Leave no
    // animation callback blocking its next round once the engine is free.
    // flushEdits also lets the busy pump cancel an obsolete base immediately.
    if (!coalesce || this.busy) { this.flushEdits(); return; }
    if (this.editFrame === null) this.coalesceWait = perf.begin("coalesce", { blockingPump:true });
    this.editFrame ??= window.requestAnimationFrame(() => this.flushEdits());
  }
  flushEdits() {
    perf.finish(this.coalesceWait); this.coalesceWait = undefined;
    if (this.editFrame !== null) window.cancelAnimationFrame(this.editFrame);
    this.editFrame = null;
    void this.pump();
  }

  // a conversion (a negative, a film simulation) turned on or back: the
  // modules it turns off are sent again, switched off or back as their
  // sliders have them. one darktable set beyond its sliders is switched by
  // the panel (setModuleState)
  private conversionChanged(id: string) {
    const conv = CONVERSIONS.find((c) => c.flag === id);
    if (!conv) return;
    // converting leaves a module that is already off alone: an entry
    // switching it off would read, opened again, as one the conversion holds
    // and turned back would switch it on (open)
    const converting = this.values[id] === 1;
    for (const op of conv.off) {
      if (this.skipToneMapper(op)) continue;
      const maps = mapsFor(op);
      if (!maps.some((m) => !this.foreign.has(m))) continue;
      const onNow = !!this.info[op]?.enabled
        || (op === "agx" && this.values.tm_mode === TM_AGX)
        || (op === "sigmoid" && this.values.tm_mode === TM_SIGMOID)
        || maps.some((m) => choiceOn(m, this.values) && (m.enabled ? m.enabled(this.values)
          : m.controls.some((cid) => this.values[cid] !== this.neutral[cid])));
      if (!converting || onNow) this.dirty.add(op);
    }
    // a module the flag switches on (Negative's white balance) is written
    // again only when it has settings to switch, not to make an instance
    for (const m of modules) {
      if (m.gate === id && !this.foreign.has(m)
          && m.controls.some((cid) => this.values[cid] !== this.neutral[cid]))
        this.dirty.add(m.op);
    }
  }

  // the image's frame turned: modules after flip write their values for it
  private orient(o: number) {
    this.ctx = { ...this.ctx, orientation: o };
    for (const m of modules) if (m.frame === "shown" && !this.foreign.has(m)) this.dirty.add(m.op);
  }

  // the changes that turn or mirror the image: the orientation, the crop
  // carried along, and the controls of modules ahead of flip read again in
  // the new frame, as their params stay
  turned(how: Turn): [string, number][] {
    const orient = turnOrientation(this.values.orient, how);
    return this.turnedTo(orient, [how]);
  }

  turnedTo(orient: number, turns = turnPath(this.ctx.orientation, orient)): [string, number][] {
    const v = this.values;
    if (!turns.length) return [];
    const next = { ...this.ctx, orientation: orient };
    const crop = turns.reduce(turnRect, { l: v.crop_l, t: v.crop_t, r: v.crop_r, b: v.crop_b });
    const out: Values = { orient, crop_l: crop.l, crop_t: crop.t, crop_r: crop.r, crop_b: crop.b };
    for (const m of modules) {
      if (m.frame !== "sensor" || this.foreign.has(m)) continue;
      const defaults = this.info[m.op].defaults;
      const read = m.read(m.write(v, defaults, this.ctx), defaults, next);
      for (const id of m.controls) out[id] = this.snap(id, read[id], this.neutral[id]);
    }
    return Object.entries(out).filter(([id, x]) => x !== v[id]);
  }

  // masks and spots read back once the engine has the frame
  reloadShapes() {
    this.reshape = true;
    void this.pump();
  }

  // the user's first change to the photo, called before it is set: the
  // engine hears of it ahead of the change, in the pump's order
  endBaseline() {
    if (this.closing) return;
    if (!this.baseline) return;
    this.baseline = false;
    this.baselineEnd = true;
    void this.pump();
  }

  releaseInitialRender() {
    if (!this.openingRenderHeld) return;
    this.openingRenderHeld = false;
    void this.pump();
  }

  // Persist one-time automatic baseline adjustments (e.g. a plugin return)
  // without marking the photo edited.
  commitBaseline() {
    if (this.closing || this.dead) return;
    this.unsaved = true;
    this.scheduleSave();
  }

  // New-photo defaults (AgX, exposure compensation, profile, New Photos preset)
  // are applied in memory while `baseline` is still true without writing an XMP
  // sidecar or invalidating search analysis until the user actually edits the
  // photo (or a background batch prepares its unedited undo snapshot).
  private markUnsaved() {
    if (this.baseline && !this.background) return;
    this.unsaved = true;
    this.scheduleSave();
  }

  // nothing queued or in flight. an error stops the pump with the rest still
  // queued, and only the next edit or render starts it again: that error ends
  // the wait
  async settled(foregroundOnly = false) {
    while (!this.idle && !this.gone) {
      // The pad blend can leave once the visible edit is drawn, even if
      // the pump has already started on the loupe or a background copy.
      if (foregroundOnly && (!this.busy || this.base) && !this.editPending && this.editFrame === null) break;
      if (this.backgroundFailure && !this.busy) throw Error(this.backgroundFailure);
      if (this.pumpFailure && !this.busy && this.editFrame === null && !this.baseInFlight) throw Error(this.pumpFailure);
      await this.waitForProgress();
    }
    if (this.backgroundFailure) throw Error(this.backgroundFailure);
  }

  // fits under way in the engine, which leaving the photo or an edit stops
  private matching = 0;
  // raised by stopMatch: one asked for before is not asked for again
  private matchStops = 0;

  // the photo is about to be left: no fit may hold the engine from what comes
  // first, nor be asked for again. closeNow does the same for itself
  stopMatch() {
    this.matchStops++;
    if (this.matching) commands.cancelBase().catch(() => {});
  }

  // an edit goes before a fit, which is asked for again once editing pauses. a
  // base in flight is pump's to stop, and the fit behind it stops with it
  private yieldMatch() {
    if (!this.matching || this.matchYielded || !this.editPending || this.base) return;
    this.matchYielded = true;
    commands.cancelBase().catch(() => {});
  }
  private matchYielded = false;

  // Profile > Match Camera: what picking it sets on this photo. the fit is of
  // the photo as a new one, so the sliders do not change it, and it is made once: after
  // that the photo holds it. throws when there is no camera JPEG to match.
  // `opening`: Preferences' start for a new photo, not one the user asked for,
  // and whether it is still wanted (no other look was picked meanwhile).
  // an unedited photo holds nothing when it is left, so its fit is kept here
  // for the next visit, and a photo only passed by is not fitted at all
  async matchCamera(opening?: () => boolean): Promise<Values> {
    const held = heldCameraLook(this.values);
    if (held) return held;
    if (!this.toneMappable) throw new Error("no camera JPEG");
    const stops = this.matchStops;
    const left = () => this.gone || this.leaving || this.held || this.matchStops !== stops;
    const maps = mapsFor("exposure").flatMap((m) => m.controls);
    let dwelt = false;
    for (let quiet = READ_QUIET_MS; ; quiet = Math.min(2 * quiet, READ_QUIET_MAX_MS)) {
      await this.settled();
      // left during that wait, when there was no fit yet to stop
      if (left()) throw new Error("canceled");
      const fresh = { ...this.values, ...Object.fromEntries(maps.filter((id) => !isExposureStart(id) && !isModuleSetting(id))
        .map((id) => [id, this.neutral[id]])) };
      const exposure = this.moduleEdit("exposure", fresh, () => false).params;
      // Preferences' starting exposure is an instance of its own, over this one
      if (fresh.exp_comp) exposure.exposure = (exposure.exposure ?? 0) + fresh.exp_comp;
      // null: the files cannot be told from changed ones, so nothing is kept
      const stamp = await commands.matchStamp(this.path).catch(() => null);
      if (left()) throw new Error("canceled");
      const key = stamp === null ? null : JSON.stringify([this.path, stamp, exposure]);
      if (opening) {
        if (!opening()) throw new Error("canceled");
        const seen = key === null ? undefined : openingMatches.get(key);
        if (typeof seen === "string") throw new Error(seen);
        if (seen) return { ...seen };
        if (!dwelt) {
          dwelt = true;
          await new Promise((r) => setTimeout(r, MATCH_DWELL_MS));
          // from the top: an edit made meanwhile goes first
          continue;
        }
      }
      this.matching++;
      this.matchYielded = false;
      try {
        const r = await commands.matchCamera(this.imgid, this.path, exposure, AGX_FIELDS, this.readoutEpoch());
        const look = cameraLook(r.params, r.gray);
        keepMatch(key, look);
        return look;
      } catch (e) {
        // found only after the raw was read. one without a JPEG is told at once
        if (/the camera JPEG does not match/.test(String(e))) keepMatch(key, String((e as Error)?.message ?? e));
        // stopped by an edit: asked for again after it, unless the photo is left
        if (left() || !/canceled/.test(String(e))) throw e;
      } finally { this.matching--; }
      // a drag goes first, not one of its steps: each fit reads the raw again
      for (let seen = -1; seen !== this.pipeActivity && !left();) {
        seen = this.pipeActivity;
        await new Promise((r) => setTimeout(r, quiet));
      }
    }
  }

  // values with Match Camera's profile, made this photo's own: a preset or a
  // clip names the profile, and the photo it lands on is fitted to its own
  // JPEG. without one to match, the photo keeps its tone mapper and profile,
  // and `failed` is told; any other error is thrown
  async withCameraMatch(values: Values, failed?: (error: unknown) => void): Promise<Values> {
    if (values.profile !== PROFILE_MATCH || CAMERA_IDS.some((id) => id in values)) return values;
    try {
      return withCameraLook(values, await this.matchCamera());
    } catch (e) {
      if (!noCameraMatch(e)) throw e;
      failed?.(e);
      const { profile: _profile, tm_mode: _mapper, agx_black: _black, agx_white: _white, ...rest } = values;
      return rest;
    }
  }

  agxAutoLevels(instance: Pick<Instance, "priority" | "name">) {
    return this.readModule((epoch) => commands.agxAutoInstance(this.imgid, instance.priority, instance.name, epoch));
  }

  filmicDiagnostics(instance: Pick<Instance, "priority">) {
    const key = `filmicrgb@${instance.priority}`;
    return this.readout("filmic", instance, async () => (await commands.getParams({ [key]: [] })).modules[key]);
  }

  filmicMask(instance: Pick<Instance, "priority" | "name">) {
    return this.readout("filmicMask", instance, () => renderFrame({
      width: 960, height: 960, filmicMask: { imgid: this.imgid, priority: instance.priority, name: instance.name },
    }));
  }

  rgbLevelsAuto(instance: Pick<Instance, "priority" | "name">, channel: number) {
    return this.readModule((epoch) => commands.rgblevelsPick(this.imgid, instance.priority, instance.name, channel, 0, null, epoch));
  }

  rgbLevelsPick(instance: Pick<Instance, "priority" | "name">, channel: number, mode: number, apply: (edit: Params) => void) {
    this.pickModuleArea((area, epoch) => commands.rgblevelsPick(this.imgid, instance.priority, instance.name, channel, mode, area, epoch), apply, mode !== 0);
  }

  filmicAuto(instance: Pick<Instance, "priority" | "name">) {
    return this.readModule((epoch) => commands.filmicPick(this.imgid, instance.priority, instance.name, 0, null, epoch));
  }

  filmicPick(instance: Pick<Instance, "priority" | "name">, field: string, apply: (edit: Params) => void) {
    const mode = field === "grey_point_source" ? 1 : field === "black_point_source" ? 2 : 3;
    this.pickModuleArea((area, epoch) => commands.filmicPick(this.imgid, instance.priority, instance.name, mode, area, epoch), apply);
  }

  agxDiagnostics(instance: Pick<Instance, "priority">, flush = true) {
    const key = `agx@${instance.priority}`;
    const read = async () => (await commands.getParams({ [key]: [] })).modules[key];
    return flush ? this.readModule(read) : this.readout("agx", instance, read);
  }

  toneequalAuto(instance: Pick<Instance, "priority" | "name">, action: "exposure" | "contrast") {
    return this.readModule((epoch) => commands.toneequalAuto(this.imgid, instance.priority, instance.name, action, epoch));
  }

  toneequalHistogram(instance: Pick<Instance, "priority" | "name">) {
    return this.readout("toneequal", instance, (epoch) => commands.toneequalHistogram(this.imgid, instance.priority, instance.name, epoch));
  }

  satcurvergbHistogram(instance: Pick<Instance, "priority" | "name">) {
    return this.readout("satcurvergb", instance, (epoch) => commands.satcurvergbHistogram(this.imgid, instance.priority, instance.name, epoch));
  }

  toneequalMask(instance: Pick<Instance, "priority" | "name">) {
    return this.readout("toneequalMask", instance, () => renderFrame({
      width: 960, height: 960, toneMask: { imgid: this.imgid, priority: instance.priority, name: instance.name },
    }));
  }

  colorequalMask(instance: Pick<Instance, "priority" | "name">, mode: number) {
    return this.readout(`colorequalMask:${mode}`, instance, () => renderFrame({
      width: 960, height: 960, colorMask: { imgid: this.imgid, priority: instance.priority, name: instance.name, mode },
    }));
  }

  colorzonesMask(instance: Pick<Instance, "priority" | "name">, mode: number) {
    return this.readout(`colorzonesMask:${mode}`, instance, () => renderFrame({
      width: 960, height: 960, colorzonesMask: { imgid: this.imgid, priority: instance.priority, name: instance.name, mode },
    }));
  }

  satcurvergbMask(instance: Pick<Instance, "priority" | "name">) {
    return this.readout("satcurvergbMask", instance, () => renderFrame({
      width: 960, height: 960, satcurvergbMask: { imgid: this.imgid, priority: instance.priority, name: instance.name },
    }));
  }

  // band: 0 coarse, 1 medium, 2 fine details, 3 the base detail level's low pass
  contrastntextureMask(instance: Pick<Instance, "priority" | "name">, band: number) {
    return this.readout(`contrastntextureMask:${band}`, instance, () => renderFrame({
      width: 960, height: 960, contrastntextureMask: { imgid: this.imgid, priority: instance.priority, name: instance.name, mode: band },
    }));
  }

  colorBalanceMask(
    instance: Pick<Instance, "priority" | "name">,
    settings: Pick<ColorBalanceMaskPreview, "mode" | "checker1" | "checker2" | "checkerSize">,
  ) {
    return this.readout(`colorBalanceMask:${JSON.stringify(settings)}`, instance, () => renderFrame({
      width: 960, height: 960,
      colorBalanceMask: { imgid: this.imgid, priority: instance.priority, name: instance.name, ...settings },
    }));
  }

  profilegammaAuto(instance: Pick<Instance, "priority" | "name">) {
    return this.readModule((epoch) => commands.profilegammaAuto(this.imgid, instance.priority, instance.name, epoch));
  }

  exposureInfo(instance: Pick<Instance, "priority" | "name">) {
    return this.readout("exposure", instance, (epoch) => commands.exposureInfo(this.imgid, instance.priority, instance.name, epoch));
  }

  exposurePick(instance: Pick<Instance, "priority" | "name">, target: number,
               apply: (reply: Awaited<ReturnType<typeof commands.exposurePick>>) => void) {
    this.pickModuleArea((area, epoch) =>
      commands.exposurePick(this.imgid, instance.priority, instance.name, target, area, epoch), apply);
  }

  agxPick(instance: Pick<Instance, "priority" | "name">, field: string, apply: (edit: Params) => void) {
    const pickOutput = field === "curve_pivot_y_linear_output";
    const pivot = pickOutput || field === "curve_pivot_x";
    this.pickModuleArea(async (area, epoch): Promise<Params | null> => {
      const reply = await commands.agxPick(this.imgid, instance.priority, instance.name, pivot, area, epoch);
      if (!pivot) return { [field]: field === "range_black_relative_ev" ? reply.black_ev : reply.white_ev };
      if (reply.pivot_x == null || (pickOutput && reply.pivot_y == null)) return null;
      return pickOutput && reply.pivot_y != null
        ? { curve_pivot_x: reply.pivot_x, curve_pivot_y_linear_output: reply.pivot_y }
        : { curve_pivot_x: reply.pivot_x };
    }, apply);
  }

  profilegammaPick(instance: Pick<Instance, "priority" | "name">, field: string, apply: (value: number) => void) {
    this.pickModuleArea((area, epoch) =>
      commands.profilegammaPick(this.imgid, instance.priority, instance.name, field, area, epoch), apply);
  }

  colorequalHuePick(instance: Pick<Instance, "priority" | "name">, apply: (hue: [number, number, number] | null) => void) {
    this.pickModuleArea(async (area, epoch) => ({
      hue: await commands.colorequalHuePick(this.imgid, instance.priority, instance.name, area, epoch),
    }), ({ hue }) => apply(hue));
  }

  colorbalancePick(instance: Pick<Instance, "priority" | "name">, field: string, apply: (edit: Params) => void) {
    this.pickModuleArea((area, epoch, sampleHue) =>
      commands.colorbalancePick(this.imgid, instance.priority, instance.name, field, sampleHue, area, epoch), apply);
  }

  colorequalWhitePick(instance: Pick<Instance, "priority" | "name">, apply: (value: number) => void) {
    this.pickModuleArea((area, epoch) =>
      commands.colorequalWhitePick(this.imgid, instance.priority, instance.name, area, epoch), apply);
  }

  monochromePick(instance: Pick<Instance, "priority" | "name">, apply: (edit: Record<string, number>) => void) {
    this.pickModuleArea((area, epoch) =>
      commands.monochromePick(this.imgid, instance.priority, instance.name, area, epoch), apply);
  }

  colorharmonizerAuto(instance: Pick<Instance, "priority" | "name">): Promise<{ rule: number; anchor_hue: number } | null> {
    return this.readModule(async (epoch) => {
      const r = await commands.colorharmonizerAuto(this.imgid, instance.priority, instance.name, epoch) as { rule?: number; anchor_hue?: number };
      if (typeof r?.rule !== "number" || typeof r?.anchor_hue !== "number") return null;
      return { rule: r.rule, anchor_hue: r.anchor_hue };
    });
  }

  colorharmonizerPick(instance: Pick<Instance, "priority" | "name">, apply: (hue: number) => void) {
    this.pickModuleArea((area, epoch) =>
      commands.colorharmonizerPick(this.imgid, instance.priority, instance.name, area, epoch), apply, true);
  }

  graduatedndPick(instance: Pick<Instance, "priority" | "name">, apply: (edit: { hue: number; saturation: number }) => void) {
    this.pickModuleArea(async (area, epoch) => {
      const r = await commands.graduatedndPick(this.imgid, instance.priority, instance.name, area, epoch) as { hue?: number; saturation?: number };
      if (typeof r?.hue !== "number" || typeof r?.saturation !== "number") return null;
      return { hue: r.hue, saturation: r.saturation };
    }, apply, true);
  }

  channelmixerrgbPick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (edit: { illuminant: number; x: number; y: number; temperature: number }) => void,
  ) {
    this.pickModuleArea(async (area, epoch) => {
      const r = await commands.channelmixerrgbPick(this.imgid, instance.priority, instance.name, area, epoch) as {
        illuminant?: number; x?: number; y?: number; temperature?: number;
      };
      if (typeof r?.illuminant !== "number" || typeof r?.x !== "number"
        || typeof r?.y !== "number" || typeof r?.temperature !== "number") return null;
      return { illuminant: r.illuminant, x: r.x, y: r.y, temperature: r.temperature };
    }, apply);
  }

  splittoningPick(
    instance: Pick<Instance, "priority" | "name">,
    section: "shadow" | "highlight",
    apply: (edit: Record<string, number>) => void,
  ) {
    this.pickModuleArea(async (area, epoch): Promise<Record<string, number> | null> => {
      const r = await commands.splittoningPick(this.imgid, instance.priority, instance.name, area, epoch) as {
        hue?: number; saturation?: number;
      };
      if (typeof r?.hue !== "number" || typeof r?.saturation !== "number") return null;
      return section === "shadow"
        ? { shadow_hue: r.hue, shadow_saturation: r.saturation }
        : { highlight_hue: r.hue, highlight_saturation: r.saturation };
    }, apply, true);
  }

  colorizePick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (edit: { hue: number; saturation: number }) => void,
  ) {
    this.pickModuleArea(async (area, epoch) => {
      const r = await commands.colorizePick(this.imgid, instance.priority, instance.name, area, epoch) as {
        hue?: number; saturation?: number;
      };
      if (typeof r?.hue !== "number" || typeof r?.saturation !== "number") return null;
      return { hue: r.hue, saturation: r.saturation };
    }, apply, true);
  }

  private pickRgbColor(
    call: (area: [number, number, number, number], epoch: number) => Promise<unknown>,
    field: string,
    apply: (edit: Record<string, number>) => void,
  ) {
    this.pickModuleArea(async (area, epoch): Promise<Record<string, number> | null> => {
      const r = await call(area, epoch) as { r?: number; g?: number; b?: number };
      if (typeof r?.r !== "number" || typeof r?.g !== "number" || typeof r?.b !== "number") return null;
      return { [`${field}[0]`]: r.r, [`${field}[1]`]: r.g, [`${field}[2]`]: r.b };
    }, apply, true);
  }

  private pickVec3Range(
    call: (area: [number, number, number, number], epoch: number) => Promise<unknown>,
    apply: (picked: { min: [number, number, number]; mean: [number, number, number]; max: [number, number, number] }) => void,
  ) {
    this.pickModuleArea(async (area, epoch) => {
      const r = await call(area, epoch) as { min?: unknown; mean?: unknown; max?: unknown };
      const isVec3 = (v: unknown): v is [number, number, number] =>
        Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number");
      if (!isVec3(r?.min) || !isVec3(r?.mean) || !isVec3(r?.max)) return null;
      return { min: r.min, mean: r.mean, max: r.max };
    }, apply);
  }

  bordersPick(
    instance: Pick<Instance, "priority" | "name">,
    field: "color" | "frame_color",
    apply: (edit: Record<string, number>) => void,
  ) {
    this.pickRgbColor((area, epoch) => commands.bordersPick(this.imgid, instance.priority, instance.name, area, epoch), field, apply);
  }

  watermarkPick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (edit: Record<string, number>) => void,
  ) {
    this.pickRgbColor((area, epoch) => commands.watermarkPick(this.imgid, instance.priority, instance.name, area, epoch), "color", apply);
  }

  // the module input's Lab minimum, mean and maximum, which colorchecker.c and
  // colorbalance.c read from the picker (picked_color_min, picked_color, picked_color_max)
  colorbalanceLggPick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (picked: { min: [number, number, number]; mean: [number, number, number]; max: [number, number, number] }) => void,
  ) {
    this.pickVec3Range((area, epoch) => commands.colorbalanceLggPick(this.imgid, instance.priority, instance.name, area, epoch), apply);
  }

  colorcheckerPick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (lab: [number, number, number]) => void,
  ) {
    this.pickVec3Range((area, epoch) => commands.colorcheckerPick(this.imgid, instance.priority, instance.name, area, epoch),
      (picked) => apply(picked.mean));
  }

  tonecurvePick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (picked: { min: [number, number, number]; mean: [number, number, number]; max: [number, number, number] }) => void,
  ) {
    this.pickVec3Range((area, epoch) => commands.tonecurvePick(this.imgid, instance.priority, instance.name, area, epoch), apply);
  }

  rgbcurvePick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (picked: { min: [number, number, number]; mean: [number, number, number]; max: [number, number, number] }) => void,
  ) {
    this.pickVec3Range((area, epoch) => commands.rgbcurvePick(this.imgid, instance.priority, instance.name, area, epoch), apply);
  }

  colorzonesPick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (picked: { min: [number, number, number]; mean: [number, number, number]; max: [number, number, number] }) => void,
  ) {
    this.pickVec3Range((area, epoch) => commands.colorzonesPick(this.imgid, instance.priority, instance.name, area, epoch), apply);
  }

  satcurvergbPick(
    instance: Pick<Instance, "priority" | "name">,
    apply: (picked: { mean: number; min: number; max: number }) => void,
  ) {
    this.pickModuleArea(async (area, epoch) => {
      const r = await commands.satcurvergbPick(this.imgid, instance.priority, instance.name, area, epoch) as {
        mean?: unknown; min?: unknown; max?: unknown;
      };
      if (typeof r?.mean !== "number" || typeof r?.min !== "number" || typeof r?.max !== "number") return null;
      return { mean: r.mean, min: r.min, max: r.max };
    }, apply);
  }

  rgbcurveSetValues(
    instance: Pick<Instance, "priority" | "name">,
    channel: number,
    apply: (edit: Record<string, number>) => void,
  ) {
    this.pickModuleArea(async (area, epoch, ctrl, shift): Promise<Record<string, number> | null> => {
      const mode = ctrl ? 1 : shift ? -1 : 0;
      const r = await commands.rgbcurveSetValues(this.imgid, instance.priority, instance.name, channel, mode, area, epoch);
      if (!r || typeof r !== "object" || Array.isArray(r)) return null;
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(r)) {
        if (k.startsWith("curve_") && typeof v === "number") out[k] = v;
      }
      return Object.keys(out).length ? out : null;
    }, apply);
  }

  graduatedndPoints(
    instance: Pick<Instance, "priority" | "name">,
    mode: "from_grad" | "to_grad",
    a: number, b: number, c = 0, d = 0,
  ): Promise<Record<string, number> | null> {
    const read = async (epoch: number) => {
      const r = await commands.graduatedndPoints(this.imgid, instance.priority, instance.name, mode, a, b, c, d, epoch);
      return (r && typeof r === "object" ? r : null) as Record<string, number> | null;
    };
    return mode === "to_grad" ? this.placeModule(read) : this.readout("graduatednd", instance, read);
  }

  private pickModuleArea<T>(read: (area: [number, number, number, number], epoch: number, sampleHue: boolean, shift: boolean) => Promise<T | null>,
                            apply: (value: T) => void, point = false) {
    const epoch = this.readoutEpoch();
    if (epoch === null || this.gone || this.viewing) return;
    this.onModuleAreaPick?.(async (area, sampleHue, shift = false) => {
      const current = () => !this.gone && !this.before && !this.viewing && this.readoutEpoch() === epoch;
      if (!current()) return;
      try {
        this.flushEdits();
        await this.settled();
        if (!current()) return;
        const result = await read(area, epoch, sampleHue, shift);
        if (current() && result !== null) apply(result);
      } catch (error) {
        if (current()) this.onError(String(error));
      }
    }, point);
  }

  // one reading of a module. a render that ran meanwhile (a pan, the base)
  // makes the result unsure, so it is read again once the engine is left alone.
  // "click": asked for by the user (Auto). an edit made since ends it, or it
  // would land on a Reset or an undo. "readout": shown by a card (`readout`)
  private async readModule<T>(read: (epoch: number) => Promise<T>, kind: "click" | "readout" = "click",
                              newer: () => Promise<T | null> | null = () => null): Promise<T | null> {
    const epoch = this.readoutEpoch();
    if (epoch === null || this.gone || this.before || this.viewing) return null;
    // Passive diagnostics yield to the normal edit and preview schedule.
    if (kind === "click") this.flushEdits();
    const edits = this.editActivity, asked = this.pipeActivity;
    const wanted = () => !this.gone && !this.before && !this.viewing
      && this.readoutEpoch() === epoch && (kind === "readout" || this.editActivity === edits);
    // each time a render ran over it, the next read waits for a longer pause
    for (let quiet = READ_QUIET_MS; ; quiet = Math.min(2 * quiet, READ_QUIET_MAX_MS)) {
      try {
        await this.settled();
      } catch (error) {
        if (wanted() && this.pipeActivity === asked) throw error;
        return null;
      }
      if (!wanted()) return null;
      // a drag asks once a step: only the last of those waiting reads
      const last = newer();
      if (last) return last;
      const activity = this.pipeActivity;
      try {
        const result = await read(epoch);
        if (wanted() && this.pipeActivity === activity && this.idle) return result;
      } catch (error) {
        if (wanted() && this.pipeActivity === activity) throw error;
      }
      // a pan or a run of renders goes first
      for (let seen = -1; seen !== this.pipeActivity;) {
        if (!wanted()) return null;
        const later = newer();
        if (later) return later;
        seen = this.pipeActivity;
        await new Promise((r) => setTimeout(r, quiet));
      }
    }
  }

  // where a drag on the photo puts a module: geometry only, which the drag's
  // own edits and renders do not change, so its last move always counts. any
  // other edit (undo, Reset) ends it, and a move never lands on a later one
  private placeAsked = 0;
  private placeDone = 0;
  private async placeModule<T>(read: (epoch: number) => Promise<T>): Promise<T | null> {
    const epoch = this.readoutEpoch(), steps = this.stepActivity, turn = ++this.placeAsked;
    const wanted = () => !this.gone && !this.before && !this.viewing && this.readoutEpoch() === epoch
      && this.stepActivity === steps && turn > this.placeDone;
    if (epoch === null || !wanted()) return null;
    try {
      await this.settled();
      if (!wanted()) return null;
      const result = await read(epoch);
      if (!wanted()) return null;
      this.placeDone = turn;
      return result;
    } catch (error) {
      if (wanted()) throw error;
      return null;
    }
  }

  // a readout a card shows by itself. one that has to read again gives way to
  // a newer one of the same kind and instance, and takes its answer
  private readouts = new Map<string, Promise<unknown>>();
  private readout<T>(kind: string, instance: Pick<Instance, "priority">, read: (epoch: number) => Promise<T>): Promise<T | null> {
    const key = `${kind}@${instance.priority}`;
    const mine: Promise<T | null> = this.readModule(read, "readout", () => {
      const last = this.readouts.get(key) as Promise<T | null> | undefined;
      return !last || last === mine ? null : last;
    });
    this.readouts.set(key, mine);
    // not kept once it is there: a mask preview is a whole frame
    const done = () => { if (this.readouts.get(key) === mine) this.readouts.delete(key); };
    mine.then(done, done);
    return mine;
  }

  async refreshMaskStates() {
    if (this.gone) return;
    await this.settled();
    if (this.gone) return;
    await this.loadMasks();
  }

  bypass(op: string, on: boolean) {
    if (on && this.closing) return;
    if (on) this.bypassed.add(op); else this.bypassed.delete(op);
    this.dirty.add(op);
    this.needRender = true;
    void this.pump();
  }

  private fillPreviewHidden = false;

  setFillPreviewHidden(hidden: boolean) {
    if (this.dead || this.fillPreviewHidden === hidden) return false;
    this.fillPreviewHidden = hidden;
    this.current.clear();
    this.putAside = null;
    if (this.copy) {
      this.copy = null;
      this.onCopy?.(null);
    }
    this.requestRender();
    return true;
  }

  // the open photo's sensor and orientation, as the module maps read them
  get context() { return this.ctx; }

  // nothing queued or rendering: the engine is free for other work
  get idle() {
    return !this.busy && !this.baseInFlight && this.idleButBase;
  }
  // nothing waits but a base render (and the engine call it is): the Look
  // pad's first frames may stop it (stopBase) and have it asked for again
  get idleButBase() {
    return !this.dirty.size && !this.needRender && !this.needThumb && !this.needCopy && !this.needWarm
      && !this.fitView && this.wantLook === undefined && !this.masksPending && this.wantLookAmount === undefined
      && !this.spotsPending && !this.spotsRefresh && !this.advancedDirty.size && !this.liquifyDirty.size
      && !this.liquifyStale.size && !this.customHslPending && !this.reshapeDue && !this.baselineEnd
      && !this.modulePending.length && !this.resetModulesPending
      && !this.instancePending.length && !this.maskStatesPending.size && !this.maskResetPending.size;
  }

  // every edit made so far has reached the engine; the view's renders,
  // thumbnail, copy and base may still be under way. The window's assistant
  // (assistantLive.ts) waits on this between its changes, not on `idle`
  get editsSent() {
    return !this.busy && !this.dirty.size && this.wantLook === undefined && !this.masksPending && this.wantLookAmount === undefined
      && !this.spotsPending && !this.spotsRefresh && !this.advancedDirty.size && !this.liquifyDirty.size
      && !this.liquifyStale.size && !this.customHslPending && !this.reshapeDue && !this.baselineEnd
      && !this.modulePending.length && !this.resetModulesPending
      && !this.instancePending.length && !this.maskStatesPending.size && !this.maskResetPending.size;
  }

  // the engine this session's photo was open in is gone (abandon)
  get closed() { return this.dead; }

  // the last failure of an edit's way to the engine: the pump reports it and
  // goes on, so `editsSent` holds after one too. a new object each time
  sendError: { error: string } | null = null;

  // the photo being left or opened again. held: another is on its way, so an
  // edit made now was meant for that one and is refused, while those made
  // before still reach the engine. leaving: close() is saving them. over: the
  // close succeeded, and the engine may already have the next photo open.
  // the engine's edits name no photo, so from then on nothing is sent
  private held = false;
  private leaving = false;
  private over = false;
  // finishEdit() is running
  private finishing = false;
  get closing() { return this.over || (!this.finishing && (this.held || this.leaving)); }

  // refuse edits from now on, and take them again (the photo stays open)
  hold() { this.held = true; }
  release() { this.held = this.away = false; }
  // stopSharp() ran: edits still go in, but nothing more is rendered. the one
  // that releases the photo asks for its frame again
  private away = false;

  // an edit asked for before the hold, whose values were only ready now. the
  // one leaving the photo waits for it before close(). `f` must not wait
  finishEdit(f: () => void) {
    if (this.gone) return;
    this.finishing = true;
    try { f(); } finally { this.finishing = false; }
  }

  // the engine no longer has this session's photo open
  private get gone() { return this.dead || this.over; }

  // engine edits sent outside the pump (rasterfileEdit, compressHistory,
  // pasteAdvanced): a close waits for them, as the next open could overtake one
  private directs = 0;
  // `edit` is false for one that only reads
  private async direct<T>(f: () => Promise<T>, edit = true): Promise<T> {
    if (this.closing) throw Error("the photo is being closed");
    this.directs++;
    if (edit) { this.editActivity++; this.stepActivity++; }
    try { return await f(); } finally { this.directs--; this.notifyProgress(); }
  }

  private get customHslPending() {
    return this.customHslDirty.size > 0 || this.customHslBwDirty !== null;
  }

  // not while crop is bypassed or the Before view is up: the one changes
  // the frame, the other the mask values read back
  private get reshapeDue() {
    return this.reshape && !this.bypassed.size && !this.before;
  }

  private get spotsPending() {
    return this.spotsDirty || this.fillDirty.size > 0 || this.spotsOn !== !this.before;
  }

  // the engine's spots and its layers' settings; a layer emptied and left
  // last (its instance stays, off) is not shown again
  private readSpots(r: { spots: Spot[]; layers?: FillSettings[] | null }) {
    this.spots = orderSpots(r.spots);
    const layers = r.layers ?? [];
    let n = layers.length;
    while (n > 1 && !this.spots.some((x) => (x.layer ?? 0) === n - 1)) n--;
    this.layers = n ? layers.slice(0, n) : [DEFAULT_FILL];
  }

  // the engine's view changed with no edit (the soft proof): the frames
  // shown so far are of the view before
  redraw() {
    this.changed();
    this.needRender = true;
    void this.pump();
  }

  setSpots(spots: Spot[], restore?: { revision: symbol; presence: ReadonlyMap<number, boolean> }) {
    if (this.closing) return;
    if (restore) {
      // A snapshot may predate a projection refresh. Its missing forms are
      // deletions only if the Basic edit actually changed their presence.
      for (const id of new Set([...this.spotPresence.keys(), ...restore.presence.keys()])) {
        const present = (state: ReadonlyMap<number, boolean>) => state.get(id) ?? !this.createdSpotIds.has(id);
        if (present(this.spotPresence) && !present(restore.presence)) this.observedSpotIds.add(id);
      }
      this.spotPresence = restore.presence;
      this.spotsRevision = restore.revision;
      this.spotsRefresh = true;
    } else {
      const before = new Set(this.spots.flatMap((spot) => spot.form_id == null ? [] : [spot.form_id]));
      const after = new Set(spots.flatMap((spot) => spot.form_id == null ? [] : [spot.form_id]));
      const presence = new Map(this.spotPresence);
      for (const id of before) {
        this.observedSpotIds.add(id);
        if (!after.has(id)) presence.set(id, false);
      }
      for (const id of after) {
        if (before.has(id)) continue;
        if (!presence.has(id)) this.createdSpotIds.add(id);
        presence.set(id, true);
      }
      this.spotPresence = presence;
      this.spotsRevision = Symbol();
    }
    this.spots = orderSpots(spots);
    this.spotsDirty = true;
    this.needRender = true;
    this.pumpEdit();
  }

  // a fill and blur layer's settings, those given
  setFill(layer: number, patch: Partial<FillSettings>) {
    if (this.closing) return;
    this.layers = this.layers.map((l, k) => (k === layer ? { ...l, ...patch } : l));
    this.fillDirty.add(layer);
    this.needRender = true;
    this.pumpEdit();
  }

  // every layer's settings at once (undo), with the spots that go with them
  setLayers(layers: FillSettings[]) {
    if (this.closing) return;
    this.layers = layers.length ? layers : [DEFAULT_FILL];
    this.layers.forEach((_, k) => this.fillDirty.add(k));
    this.needRender = true;
    this.pumpEdit();
  }

  // a new, empty layer at the end, with the default settings; its index
  addLayer(): number {
    this.setLayers([...this.layers, DEFAULT_FILL]);
    return this.layers.length - 1;
  }

  // layer k and its spots gone; the layers after it move down one
  removeLayer(k: number) {
    const spots = this.spots.filter((x) => hasSource(x) || (x.layer ?? 0) !== k)
      .map((x) => (!hasSource(x) && (x.layer ?? 0) > k ? { ...x, layer: (x.layer ?? 0) - 1 } : x));
    const layers = this.layers.filter((_, i) => i !== k);
    this.setSpots(spots);
    this.setLayers(layers);
  }

  // mask changes the engine has yet to hear
  get masksPending() {
    return this.sendingMasks || this.dirtyShapes.size > 0 || this.dirtyLocal.size > 0 || this.deletedMasks.length > 0
      || this.renames.length > 0 || (this.lifted !== null && !this.size().draft);
  }

  // the masks the image's history holds, as the client shows them
  private async loadMasks() {
    this.applyMasks(await traced("masks", () => commands.masks(localFields())));
  }

  private applyMasks(raw: Awaited<ReturnType<typeof commands.masks>>) {
    // the combined masks the photo has, sent again (or emptied) on its
    // first mask edit
    for (const r of raw) for (const g of r.merged_in ?? []) this.sentShared.set(g, { members: "", params: "" });
    this.masks = raw.map((r) => {
      const values = neutralLocal();
      const neutral = { ...values };
      for (const c of MASK_MODULE_CHOICES) {
        const hasOption = (value: number, enabled: boolean) => localMaps.some((m) =>
          m.choice?.control === c.control && m.choice.value === value
          && r.instances[m.op] && (!enabled || r.instances[m.op].enabled));
        const used = c.options.find((o) => hasOption(o.value, true))
          ?? c.options.find((o) => hasOption(o.value, false));
        values[c.control] = used?.value ?? (MASK_SHARED_SLIDER[c.id] ? 1 : loadModuleChoice(c.id, "masks"));
      }
      // an instance that is off holds neutral values, unless its mask is
      // hidden or shares instances: then all are off and some still hold
      // the mask's settings
      for (const m of localMaps) {
        const inst = r.instances[m.op];
        if (inst) Object.assign(values, m.read(inst.params, {}, this.ctx));
      }
      for (const [id, v] of Object.entries(values)) values[id] = /^(l_detail_|ce_|sc_|sb_)/.test(id) ? v : Math.round(v * 100) / 100;
      const insts = Object.values(r.instances);
      const inferredHidden = insts.length > 0 && insts.every((i) => !i.enabled) && !r.merged_in?.length
        && (Object.entries(values).some(([id, v]) => id in neutral && v !== neutral[id])
          || insts.some((i) => i.extra));
      const existing = this.mask(r.name);
      const hidden = existing ? !!existing.hidden : inferredHidden;
      this.maskOps.set(r.name, new Set(Object.keys(r.instances)));
      this.sentMasks.add(r.name);
      const extra = Object.entries(r.instances).filter(([, i]) => i.extra).map(([op]) => op);
      const disabledModules = this.mask(r.name)?.disabledModules ?? Object.entries(r.instances)
        .filter(([op, i]) => !i.enabled && !r.merged_in?.some((group) => group.startsWith(`${op.split("#")[0]} `))
          && !hidden && (i.extra || localMaps.some((map) => map.op === op && map.controls.some((id) => values[id] !== 0))))
        .map(([op]) => op);
      const enabledModules = this.mask(r.name)?.enabledModules ?? Object.entries(r.instances)
        .filter(([op, i]) => i.enabled && (i.extra || !localMaps.some((map) => map.op === op))
          && !hidden && !r.merged_in?.some((group) => group.startsWith(`${op.split("#")[0]} `))).map(([op]) => op);
      const moduleStates = Object.fromEntries(Object.entries(r.instances).map(([op, inst]) => {
        const previous = this.mask(r.name)?.moduleStates?.[op];
        const state = inst.state;
        const map = localMaps.find((x) => x.op === op);
        const merged = !!r.merged_in?.some((group) => group.startsWith(`${op.split("#")[0]} `));
        const mappedOn = map && (map.enabled ? map.enabled(values)
          : map.controls.some((id) => values[id] !== (localControlById.get(id)?.neutral ?? 0)))
          && choiceOn(map, { ...this.values, ...values });
        const logical = hidden && previous ? previous.enabled
          : hidden ? enabledModules.includes(op) || !disabledModules.includes(op)
          : disabledModules.includes(op) ? false
          : merged ? !!mappedOn : state.enabled;
        return [op, { ...state, enabled: logical }];
      }));
      return { name: r.name, shapes: r.shapes as Shape[], invert: r.invert, opacity: Math.round(r.opacity ?? 100),
               ...(hidden ? { hidden } : {}), ...(r.refine ? { refine: r.refine } : {}),
               ...(extra.length ? { extra: [...new Set(extra)] } : {}), values,
               ...(disabledModules.length ? { disabledModules: [...new Set(disabledModules)] } : {}),
               ...(enabledModules.length ? { enabledModules: [...new Set(enabledModules)] } : {}),
               ...(Object.keys(moduleStates).length ? { moduleStates } : {}),
               moduleEdits: Object.fromEntries(this.dirtySimple.get(r.name) ?? []),
               // while a mask is hidden or the Before view shows, the engine holds
               // its colors off: the page keeps which of them the user hid. a photo
               // opened with the mask hidden reads every color off, from the mask
               customHsl: this.customHslDirty.has(r.name) || existing?.hidden || (existing && this.before)
                 ? (existing?.customHsl ?? [])
                 : hidden ? (r.customHsl ?? []).map((c) => ({ ...c, hidden: false })) : (r.customHsl ?? []) };
    });
  }

  private mask(name: string) { return this.masks.find((m) => m.name === name); }

  addMask(name: string, shapes: Shape[]) {
    if (this.closing) return;
    this.masks = [...this.masks, { name, shapes, invert: false, values: { ...neutralLocal(), ...Object.fromEntries(
      MASK_MODULE_CHOICES.map((c) => [c.control, loadModuleChoice(c.id, "masks")])) } }];
    this.edited = true;
    this.dirtyShapes.add(name);
    this.needRender = true;
    this.pumpEdit();
  }

  setShapes(name: string, shapes: Shape[]) {
    if (this.closing) return;
    this.masks = this.masks.map((m) => (m.name === name ? { ...m, shapes } : m));
    this.edited = true;
    this.dirtyShapes.add(name);
    this.needRender = true;
    this.pumpEdit();
  }

  // every map of the control: Highlights and Shadows have one per module the
  // photo's tool can be on, and pump() sends only the chosen one
  setLocal(name: string, id: string, v: number) {
    this.setLocalMany(name, [[id, v]]);
  }

  setLocalMany(name: string, entries: [string, number][]) {
    if (this.closing) return;
    const [id] = entries[0] ?? [];
    this.activeDetailControl = id && entries.length === 1 && this.size().draft && isDetailControl(id) ? id : null;
    this.onDetailControl?.(this.activeDetailControl);
    const mask = this.mask(name);
    if (!mask) return;
    const updates: Values = {};
    const ops = new Set<string>();
    for (const [id, value] of entries) {
      if (mask.values[id] === value) continue;
      for (const map of localMaps) {
        if (map.controls.includes(id) || map.choice?.control === id
          || ((id === "mod_contrast" || id === "mod_saturation") && map.op === "colorbalancergb")) {
          ops.add(map.op);
          updates[id] = value;
        }
      }
    }
    if (!ops.size) return;
    const values = { ...mask.values, ...updates };
    const changed = this.dirtySimple.get(name) ?? new Map<string, Params>();
    const moduleEdits = { ...mask.moduleEdits };
    for (const op of ops) {
      const map = localMaps.find((m) => m.op === op)!;
      const before = map.write(mask.values, {}, this.ctx), after = map.write(values, {}, this.ctx);
      const delta = Object.fromEntries(Object.entries(after).filter(([field, value]) => before[field] !== value));
      changed.set(op, { ...changed.get(op), ...delta });
      moduleEdits[op] = { ...moduleEdits[op], ...delta };
    }
    this.masks = this.masks.map((m) => m.name === name ? { ...m, values, moduleEdits } : m);
    this.dirtySimple.set(name, changed);
    this.markLocal(name, [...ops]);
  }

  setInvert(name: string, invert: boolean) {
    if (this.closing) return;
    this.masks = this.masks.map((m) => (m.name === name ? { ...m, invert } : m));
    this.dirtyCustomHsl(name);
    this.markLocal(name, [...(this.maskOps.get(name) ?? [])]);
  }

  setOpacity(name: string, opacity: number) {
    if (this.closing) return;
    this.masks = this.masks.map((m) => (m.name === name ? { ...m, opacity } : m));
    this.dirtyCustomHsl(name);
    this.markLocal(name, [...(this.maskOps.get(name) ?? [])]);
  }

  setHidden(name: string, hidden: boolean) {
    if (this.closing) return;
    this.masks = this.masks.map((m) => (m.name === name ? { ...m, hidden } : m));
    // a module first adjusted while hidden was never sent, being off: showing
    // the mask goes over every module, and sendMaskQueues skips those that
    // stay off and it never had
    this.markLocal(name, [...new Set([...(this.maskOps.get(name) ?? []), ...localMaps.map((l) => l.op),
      ...(this.mask(name)?.extra ?? [])])]);
    this.dirtyCustomHsl(name);
  }

  // a mask's custom colors have their own instances, to be written again when
  // what the mask's instances share changes
  private dirtyCustomHsl(name: string) {
    if (this.mask(name)?.customHsl?.length) this.customHslDirty.add(name);
  }

  // Add one allowlisted darktable module instance to this mask. The mask
  // instance is created at the module's natural pipe position when needed.
  addMaskModule(name: string, op: string) {
    if (this.closing) return;
    const mask = this.mask(name), entry = MASK_MODULES.find((m) => m.op === op);
    if (!mask || !entry || this.maskOps.get(name)?.has(op)) return;
    const have = this.maskOps.get(name) ?? new Set<string>();
    have.add(op);
    this.maskOps.set(name, have);
    const enabled = new Set(mask.enabledModules ?? []);
    enabled.add(op);
    this.masks = this.masks.map((m) => m.name === name ? { ...m, enabledModules: [...enabled] } : m);
    this.markLocal(name, [op]);
  }

  private setMaskModuleEnabled(name: string, op: string, enabled: boolean) {
    const m = this.mask(name);
    if (!m) return;
    const disabled = new Set(m.disabledModules ?? []);
    const enabledModules = new Set(m.enabledModules ?? []);
    enabled ? disabled.delete(op) : disabled.add(op);
    enabled ? enabledModules.add(op) : enabledModules.delete(op);
    this.masks = this.masks.map((x) => x.name === name ? { ...x, disabledModules: [...disabled],
      enabledModules: [...enabledModules] } : x);
    this.markLocal(name, [op]);
  }

  removeMaskModule(name: string, op: string, priority?: number) {
    if (this.closing) return;
    const inst = this.instances.find((i) => i.owner === "mask" && i.mask === name && i.op === op
      && (priority === undefined || i.priority === priority));
    if (!inst) return;
    const key = maskOpKey(inst);
    this.maskOps.get(name)?.delete(key);
    this.masks = this.masks.map((m) => m.name === name ? { ...m,
      extra: (m.extra ?? []).filter((x) => x !== key),
      disabledModules: (m.disabledModules ?? []).filter((x) => x !== key),
      enabledModules: (m.enabledModules ?? []).filter((x) => x !== key),
      moduleStates: Object.fromEntries(Object.entries(m.moduleStates ?? {}).filter(([x]) => x !== key)),
      moduleEdits: Object.fromEntries(Object.entries(m.moduleEdits ?? {}).filter(([x]) => x !== key)) } : m);
    this.instanceAction({ action: "delete", op, priority: inst.priority, mask: name });
  }

  setRefine(name: string, refine: Refine) {
    if (this.closing) return;
    this.masks = this.masks.map((m) => (m.name === name ? { ...m, refine } : m));
    this.dirtyCustomHsl(name);
    const ops = this.maskOps.get(name);
    this.markLocal(name, ops?.size ? [...ops] : [REFINE_CARRIER]);
  }

  // a copy of mask `name` as `to`, with its own instances. without
  // `adjustments` only the mask is copied (shape, invert, opacity, refine),
  // its adjustments starting as those of a new mask
  duplicateMask(name: string, to: string, adjustments = true) {
    if (this.closing) return;
    const m = this.mask(name);
    if (!m) return;
    if (adjustments) {
      // a pixel mask stays with the mask whose group holds it (masks.c)
      this.masks = [...this.masks, { ...structuredClone(m), name: to, shapes: structuredClone(m.shapes.filter((s) => !isPixel(s))) }];
      this.maskStatesPending.set(to, structuredClone(m.moduleStates ?? {}));
      this.maskStatesSource.set(to, name);
      this.dirtyShapes.add(to);
      this.markLocal(to, [...(this.maskOps.get(name) ?? [])]);
      if (m.customHsl?.length) this.customHslDirty.add(to);
      return;
    }
    const { shapes: all, invert, opacity, refine } = structuredClone(m);
    const shapes = all.filter((s) => !isPixel(s));
    this.masks = [...this.masks, { name: to, shapes, invert, opacity, ...(refine ? { refine } : {}),
      values: { ...neutralLocal(), ...Object.fromEntries(
        MASK_MODULE_CHOICES.map((c) => [c.control, loadModuleChoice(c.id, "masks")])) } }];
    this.edited = true;
    this.dirtyShapes.add(to);
    // the refinement rides on an instance's blend parameters
    if (isRefined(m)) { this.markLocal(to, [REFINE_CARRIER]); return; }
    this.needRender = true;
    this.pumpEdit();
  }

  // every adjustment of the mask back to neutral, its tool choices, shape,
  // invert, opacity, refine and hidden kept
  resetMaskAdjustments(name: string) {
    if (this.closing) return;
    const m = this.mask(name);
    if (!m) return;
    const keep = Object.fromEntries(MASK_MODULE_CHOICES.map((c) => [c.control, m.values[c.control]]));
    // a slider's module is off while its sliders are neutral, and on again
    // when one moves; only a module without sliders has to be told to stay off
    const others = [...(this.maskOps.get(name) ?? [])].filter((op) => !localMaps.some((l) => l.op === op));
    this.masks = this.masks.map((x) => (x.name === name ? { ...x, values: { ...neutralLocal(), ...keep },
      extra: [], disabledModules: others, enabledModules: [], moduleEdits: {}, customHsl: [] } : x));
    this.dirtySimple.delete(name);
    this.maskResetPending.add(name);
    if (m.customHsl?.length) this.customHslDirty.add(name);
    this.markLocal(name, [...(this.maskOps.get(name) ?? [])]);
  }

  // Copy Settings and undo carry opaque native module state, including fields
  // that neither the mask sliders nor the Advanced card exposes.
  setMaskStates(name: string, states: Record<string, ModuleState>, edits: Record<string, Params> = {}) {
    if (this.closing) return;
    const current = this.mask(name);
    if (!current) return;
    const next = structuredClone(states);
    const old = current.moduleStates ?? {};
    const removed = Object.keys(old).filter((op) => !(op in next));
    for (const key of removed) {
      this.maskOps.get(name)?.delete(key);
      const [op] = key.split("#");
      const i = this.instances.find((x) => x.owner === "mask" && x.mask === name && maskOpKey(x) === key);
      if (i) this.instanceAction({ action: "delete", op, priority: i.priority, mask: name });
    }
    const ops = this.maskOps.get(name) ?? new Set<string>();
    Object.keys(next).forEach((op) => ops.add(op));
    this.maskOps.set(name, ops);
    this.masks = this.masks.map((m) => m.name === name ? { ...m, moduleStates: next, moduleEdits: structuredClone(edits) } : m);
    if (JSON.stringify(old) !== JSON.stringify(next) || JSON.stringify(current.moduleEdits ?? {}) !== JSON.stringify(edits)) {
      this.maskStatesPending.set(name, next);
      this.edited = true;
      this.needRender = true;
      this.pumpEdit();
    }
  }

  setMaskModuleFlags(name: string, disabledModules: string[], enabledModules: string[]) {
    if (this.closing) return;
    const current = this.mask(name);
    if (!current) return;
    if (JSON.stringify(current.disabledModules ?? []) === JSON.stringify(disabledModules)
        && JSON.stringify(current.enabledModules ?? []) === JSON.stringify(enabledModules)) return;
    this.masks = this.masks.map((m) => m.name === name ? { ...m, disabledModules: [...disabledModules],
      enabledModules: [...enabledModules] } : m);
    this.markLocal(name, [...new Set([...disabledModules, ...enabledModules,
      ...(current.disabledModules ?? []), ...(current.enabledModules ?? [])])]);
  }

  // a mask under a new name; one the engine has not yet heard of is only
  // renamed here
  renameMask(name: string, to: string) {
    if (this.closing) return;
    this.masks = this.masks.map((m) => (m.name === name ? { ...m, name: to } : m));
    const move = <V>(map: Map<string, V>) => {
      const v = map.get(name);
      if (v !== undefined) { map.delete(name); map.set(to, v); }
    };
    move(this.maskOps);
    move(this.dirtyLocal);
    move(this.dirtySimple);
    move(this.maskStatesPending);
    move(this.maskStatesSource);
    if (this.maskResetPending.delete(name)) this.maskResetPending.add(to);
    if (this.customHslDirty.delete(name)) this.customHslDirty.add(to);
    if (this.lifted === name) this.lifted = to;
    if (this.dirtyShapes.delete(name)) this.dirtyShapes.add(to);
    if (this.sentMasks.delete(name)) {
      this.edited = true;
      this.sentMasks.add(to);
      this.renames.push([name, to]);
      this.needRender = true;
      this.pumpEdit();
    }
  }

  deleteMask(name: string) {
    if (this.closing) return;
    this.masks = this.masks.filter((m) => m.name !== name);
    this.dirtyShapes.delete(name);
    this.dirtyLocal.delete(name);
    this.dirtySimple.delete(name);
    this.maskOps.delete(name);
    this.maskStatesPending.delete(name);
    this.maskStatesSource.delete(name);
    this.maskResetPending.delete(name);
    this.customHslDirty.delete(name);
    if (this.lifted === name) this.lifted = null;
    // one the engine never had needs no word to it
    if (this.sentMasks.has(name)) this.deletedMasks.push(name);
    this.edited = true;
    this.needRender = true;
    this.pumpEdit();
  }

  // `edit` is false where the pump marks what an edit it sends changes
  private markLocal(name: string, ops: string[], edit = true) {
    const set = this.dirtyLocal.get(name) ?? new Set<string>();
    ops.forEach((op) => set.add(op));
    this.dirtyLocal.set(name, set);
    this.edited = true;
    this.needRender = true;
    if (edit) this.pumpEdit();
    else void this.pump();
  }

  // the engine calls for a mask's pending changes; false when nothing went
  private async sendMasks(): Promise<boolean> {
    this.sendingMasks = true;
    try {
      return await this.sendMaskQueues();
    } finally {
      this.sendingMasks = false;
    }
  }

  private async sendMaskQueues(): Promise<boolean> {
    let sent = false;
    const reshaped = new Set<string>();
    // renames first: what follows is sent under the new names. again until
    // none is left, so a mask added or renamed while these await the engine
    // is there before the instances below attach to it
    do {
      for (const [name, to] of this.renames.splice(0)) {
        await traced("mask_rename", () => commands.maskRename(name, to));
        this.instancesStale = true;
        sent = true;
      }
      for (const name of this.deletedMasks.splice(0)) {
        this.sentMasks.delete(name);
        await traced("mask_delete", () => commands.maskDelete(name));
        this.instancesStale = true;
        sent = true;
      }
      for (const name of [...this.dirtyShapes]) {
        this.dirtyShapes.delete(name);
        const m = this.mask(name);
        if (!m) continue;
        reshaped.add(name);
        await traced("mask_shapes", () => commands.maskShapes(name, m.shapes as unknown as Value[]));
        this.sentMasks.add(name);
        sent = true;
      }
    } while (this.renames.length || this.deletedMasks.length || this.dirtyShapes.size);
    const touched = [...new Set([...this.dirtyLocal.keys(), ...reshaped])];
    // which masks share instances now. one that can share no more (a range
    // added), or now can, sends its own instances of merged modules again;
    // on the first edit, every mask does. a photo from before sharing,
    // its masks unedited, keeps its own instances
    // a drag's mask is lifted out (`lifted`) and joins again when it ends
    if (!this.size().draft) this.lifted = null;
    else if (touched.length === 1) this.lifted = touched[0];
    const old = !this.sharing && !this.edited && !this.sentShared.size;
    const plan: MergePlan = old ? { merged: new Map(), shared: [] }
      : planMerge(this.masks.map((m) => (m.name === this.lifted ? { ...m, hidden: true } : m)),
                  this.values, !!this.before, this.ctx);
    if (this.lifted) plan.merged.delete(this.lifted);
    const mergedOps = localMaps.filter((l) => l.merge).map((l) => l.op);
    for (const m of old ? [] : this.masks) {
      const can = plan.merged.has(m.name);
      if (this.sharing && this.couldShare.get(m.name) === can) continue;
      this.couldShare.set(m.name, can);
      const have = this.maskOps.get(m.name);
      const ops = mergedOps.filter((op) => have?.has(op) || localMaps.some((l) => l.op === op
        && l.controls.some((id) => m.values[id] !== 0)));
      if (ops.length) {
        const set = this.dirtyLocal.get(m.name) ?? new Set<string>();
        ops.forEach((op) => set.add(op));
        this.dirtyLocal.set(m.name, set);
      }
    }
    this.sharing ||= !old;
    // the changes the plan saw: one made while this round awaits the engine
    // stays for the next, which plans again
    const local = [...this.dirtyLocal];
    this.dirtyLocal.clear();
    const simple = this.dirtySimple;
    this.dirtySimple = new Map();
    for (const [name, ops] of local) {
      const m = this.mask(name);
      if (!m) continue;
      const have = this.maskOps.get(name) ?? new Set<string>();
      for (const op of ops) {
        // an instance no control maps any more, such as sharpen from before
        // Sharpness moved to diffuse, is left as it is
        const map = localMaps.find((l) => l.op === op);
        const extra = m.extra?.includes(op) ?? false;
        const maskOwned = have.has(op);
        if (!map && !extra && !maskOwned) continue;
        // the Before view shows the image without its masks
        // a module the photo's tool no longer runs on (MODULE_CHOICES) stays
        // off
        // a mask sharing an instance keeps its own off, holding its settings
        const explicitOn = m.enabledModules?.includes(op) ?? false;
        const holds = extra || explicitOn || (!map && maskOwned) || (map ? (map.enabled ? map.enabled(m.values)
          : map.controls.some((id) => m.values[id] !== (localControlById.get(id)?.neutral ?? 0))) : false);
        const shares = plan.merged.get(name)?.has(op) ?? false;
        const desiredOn = !m.disabledModules?.includes(op);
        const on = !shares && !this.before && !m.hidden && desiredOn
          && (!map || extra || explicitOn || choiceOn(map, { ...this.values, ...m.values })) && holds;
        // refinements live in an instance's blend parameters: a mask with
        // none yet gets one that is off to hold them, which the overlay's
        // mask_map then uses
        const carrier = !have.size && op === REFINE_CARRIER && isRefined(m);
        if (!on && !(shares && holds) && !have.has(op) && !carrier) continue;
        // "op#tag" is the mask's instance named "<mask>#tag"
        const [real, tag] = op.split("#");
        const hadParams = have.has(op);
        const hadInstance = this.instances.some((i) => i.owner === "mask" && i.mask === name && maskOpKey(i) === op);
        this.draftKeep.add(real);
        await traced("set_params", () => commands.setParams({
          op: real, params: map ? (hadParams ? simple.get(name)?.get(op) ?? {} : map.write(m.values, {}, this.ctx)) : {}, enabled: on,
          instance: tag ? `${name}#${tag}` : name, mask: name, invert: m.invert,
          opacity: m.opacity ?? 100, refine: m.refine ?? null,
          anchored: MASK_MODULES.find((x) => x.op === op)?.anchor ?? true }));
        for (const [key, card] of this.advanced) if (card.op === real) {
          const inst = this.instances.find((i) => i.op === real && i.priority === card.priority);
          if (inst?.owner === "mask" && inst.mask === name) this.advancedStale.add(key);
        }
        have.add(op);
        if (!hadInstance) this.instancesStale = true;
        sent = true;
      }
      this.maskOps.set(name, have);
    }
    // the shared instances, after the masks' own: what changed of them. a
    // combined mask left with no masks switches its instance off
    const want = new Set(plan.shared.map((s) => s.group));
    for (const group of [...this.sentShared.keys()]) {
      if (want.has(group)) continue;
      await traced("combine", () => commands.combine(group, [], null));
      this.sentShared.delete(group);
      sent = true;
    }
    for (const s of plan.shared) {
      const was = this.sentShared.get(s.group);
      const members = JSON.stringify([s.members, s.ranges]), params = JSON.stringify([s.params, s.refine]);
      // the members first: the instance's mask must be there to attach to
      if (was?.members !== members)
        await traced("combine", () => commands.combine(s.group, s.members, s.ranges as unknown as Value[]));
      if (was?.params !== params) {
        const [real] = s.op.split("#");
        this.draftKeep.add(real);
        await traced("set_params", () => commands.setParams({
          op: real, params: s.params, enabled: true, instance: s.instance,
          mask: s.group, invert: false, opacity: 100, refine: s.refine }));
      }
      sent ||= was?.members !== members || was?.params !== params;
      this.sentShared.set(s.group, { members, params });
    }
    return sent;
  }

  setLookAmount(v: number) {
    if (this.closing) return;
    this.lookAmount = v;
    this.wantLookAmount = v;
    this.needRender = true;
    this.pumpEdit();
  }

  // put a look on, or with null take it off
  setLook(path: string | null, name: string | null) {
    if (this.closing) return;
    this.look = name;
    this.lookPath = path;
    this.lookAmount = 100;
    if (this.before) return;
    this.wantLook = path;
    this.needRender = true;
    this.pumpEdit();
  }

  // what the engine is told to try `values` on top of the edit, which they
  // leave as it is
  trialEdits(values: Values) {
    const changed = Object.keys(values).filter((id) => mapOf.has(id));
    const merged = { ...this.sent(), ...values };
    const touched = new Set(changed.flatMap((id) => mapsWith(id)).filter((m) => !this.skipToneMapper(m.op)));
    const ops = [...new Set([...touched].map((m) => m.op))];
    // a named instance is made and placed as for an edit, if the preview
    // switches it on
    return ops.map((op) => this.moduleEdit(op, merged, (m) => this.foreign.has(m) && !touched.has(m)));
  }

  // a small render of the image with `values` changed and, when `look` is
  // given, that look (a path, or null for none) in place of the current
  // one. the edit itself is untouched
  async preview(size: number, values: Values, look?: string | null): Promise<Frame> {
    const edits = this.trialEdits(values);
    const t0 = performance.now();
    const buf = await traced("preview", () => commands.preview(size, edits, look !== undefined, look ?? null));
    const head = new DataView(buf, 0, 8);
    const width = head.getUint32(0, true), height = head.getUint32(4, true);
    return { width, height, fullWidth: width, fullHeight: height, x: 0, y: 0, view: { width, height },
             pixels: new Uint8ClampedArray(buf, 8), ms: performance.now() - t0 };
  }

  // whether the Before view's settings are wanted, or on their way out
  get showingBefore() {
    return !!this.before;
  }

  // the Before view or a peek is on screen and sent to the engine: a render
  // made now is not of the edit (preview tiles wait it out)
  get comparing() {
    return this.viewing;
  }

  // show the image as it was before any edit, or back as edited
  showBefore(keep: ((id: string) => boolean) | null) {
    if (keep && this.closing) return;
    this.before = keep;
    // the look goes with the edit; without its file it cannot come back
    if (this.look && this.lookPath) this.wantLook = keep ? null : this.lookPath;
    for (const [name, ops] of this.maskOps) this.dirtyLocal.set(name, new Set(ops));
    for (const m of modules) if (!this.skipToneMapper(m.op)) this.dirty.add(m.op);
    if (this.customHsl.length) this.customHslDirty.add("");
    for (const m of this.masks) if (m.customHsl?.length) this.customHslDirty.add(m.name);
    this.needRender = true;
    void this.pump();
  }

  // a panel at its defaults while its eye is held, or back as edited (null)
  peek(ids: ReadonlySet<string> | null) {
    if (ids && this.closing) return;
    if (!ids?.size) ids = null;
    const was = this.peeked;
    if (!was && !ids) return;
    this.peeked = ids;
    for (const id of [...(was ?? []), ...(ids ?? [])])
      for (const m of mapsWith(id)) if (!this.skipToneMapper(m.op)) this.dirty.add(m.op);
    if ((was?.has("custom_hsl") ?? false) !== (ids?.has("custom_hsl") ?? false) && this.customHsl.length > 0) {
      this.customHslDirty.add("");
    }
    this.needRender = true;
    void this.pump();
  }

  // the values the engine is sent: in the Before view and for a peeked
  // panel, the neutral ones
  private sent(): Values {
    const keep = this.before, peeked = this.peeked;
    if (!keep && !peeked) return this.values;
    return Object.fromEntries(Object.keys(this.values).map((id) =>
      [id, (keep && !keep(id)) || peeked?.has(id) ? this.neutral[id] : this.values[id]]));
  }

  // edits not yet rendered
  get pending() {
    return this.dirty.size > 0 || this.needRender || this.customHslPending;
  }

  setCustomHsl(colors: CustomHslColor[], mask?: string | null, coalesce = false) {
    if (this.closing) return;
    const key = mask ?? "";
    if (mask) {
      this.masks = this.masks.map((m) => (m.name === mask ? { ...m, customHsl: colors } : m));
      this.edited = true;
    } else {
      this.customHsl = colors;
    }
    this.customHslDirty.add(key);
    if (!mask) this.customHslBwDirty = null;
    this.needRender = true;
    this.submitEdits(coalesce);
  }

  // several controls at once, as one round of edits (a point curve drag)
  setMany(entries: [string, number][], coalesce = false, rewritten?: Set<string>, explicitFilmPack = false) {
    if (this.closing) return;
    const nextTm = entries.find(([id]) => id === "tm_mode")?.[1] ?? this.values.tm_mode;
    entries = [...new Map(entries)].filter(([id, v]) => {
      if (!mapOf.has(id) || (this.values[id] === v && !this.dragReadbackIds?.has(id))) return false;
      if (id === "tm_mode" && !this.toneMappable && v !== TM_NONE) return false;
      if (id in NO_TM_CHOICES && v === 0 && (!this.toneMappable || nextTm === TM_NONE)) return false;
      return true;
    });
    if (!entries.length) return;
    if (explicitFilmPack) {
      this.filmPackExplicit = true;
      this.dirty.add("spektrafilm");
    }
    perf.input(entries.map(([id]) => id));
    this.activeDetailControl = null;
    this.onDetailControl?.(null);
    for (const [id, v] of entries) {
      if (!mapOf.has(id)) continue;
      this.dragReadbackIds?.delete(id);
      this.values[id] = v;
      if (id === "bw_mode" && this.customHsl.length > 0 && !this.customHslDirty.has("")) this.customHslBwDirty = v === 1;
      if (id === "tm_mode" && v === TM_NONE) this.syncNoTmChoices();
      if (id === "orient") this.orient(v);
      this.conversionChanged(id);
      for (const m of mapsWith(id)) {
        if (this.skipToneMapper(m.op)) continue;
        this.foreign.delete(m);
        this.dirty.add(m.op);
        rewritten?.add(m.op);
      }
    }
    this.needRender = true;
    this.submitEdits(coalesce);
  }

  onDetailControl: ((id:string|null) => void) | null = null;
  private activeDetailControl: string | null = null;
  requestRender() {
    if (this.editFrame !== null) window.cancelAnimationFrame(this.editFrame);
    perf.finish(this.coalesceWait, "interrupted"); this.coalesceWait = undefined;
    this.editFrame = null;
    this.activeDetailControl = null;
    this.onDetailControl?.(null);
    this.needRender = true;
    void this.pump();
  }

  // Reset native parameters too: slider writes cover only part of a module.
  // Replay all mapped controls afterwards, including the settings Reset keeps.
  resetModules() {
    if (this.closing) return;
    this.resetModulesPending = true;
    this.needRender = true;
    this.pumpEdit();
  }

  // a history item's instance switched, reset, or restored for undo
  // ("opened": as the photo opened)
  setModuleState(h: { op: string; priority?: number | null }, req: ModuleRequest) {
    if (this.closing) return;
    this.queueModuleState(h, req);
  }
  private queueModuleState(h: { op: string; priority?: number | null }, req: ModuleRequest) {
    if (h.priority == null) return;
    this.touched.add(instanceKey(h));
    this.modulePending.push({ key: instanceKey(h), op: h.op, priority: h.priority, req });
    this.pumpEdit();
  }

  // Advanced mode's module cards: the open photo's instances (pipe order),
  // and the settings of each card loaded, by instanceKey, as darktable's own
  // introspection fields. kept here rather than in React so undo snapshots
  // them like `values`, and edits reach the engine through the pump
  instances: Instance[] = [];
  advanced = new Map<string, AdvancedState>();
  liquify = new Map<number, LiquifyState>();
  private advancedFields = new Map<string, string[]>();
  private advancedDirty = new Map<string, { op: string; priority: number; params: Params; enabled: boolean; readSliders: boolean; fromBasic?: Set<string>; drag?: boolean }>();
  private liquifyDirty = new Map<number, { priority: number; paths: LiquifyNode[][]; enabled: boolean | null }>();
  // cards whose instance another edit changed (a Simple slider on the same
  // module, a reset): read back once the engine has it
  private advancedStale = new Set<string>();
  private liquifyStale = new Set<number>();
  private maskCardsStale = false;
  private maskCardRefresh = new Map<string, Set<string>>();

  // once per photo, however many groups ask
  private instancesLoad: Promise<Instance[]> | null = null;
  private setInstances(list: Instance[]): Instance[] {
    this.instances = list;
    this.markNamedAdded();
    // a deleted named or mask instance revived by the engine at the same
    // priority is live again, so a later delete must not see a stale tombstone
    if (this.instancesDeleted.size) {
      for (const i of list) {
        const key = `${i.op}#${i.priority}`;
        if (!this.instancesDeleted.has(key)) continue;
        if (this.deletingInstance === key
          || this.instancePending.some((p) => p.action === "delete" && p.op === i.op && p.priority === i.priority))
          continue;
        this.instancesDeleted.delete(key);
      }
    }
    return list;
  }
  loadInstances() {
    return this.instancesLoad ??= traced("instances", () => commands.instances()).then((list) => this.setInstances(list));
  }

  private maskCardEnabled(op: string, priority: number, enabled: boolean) {
    const inst = this.instances.find((i) => i.op === op && i.priority === priority);
    if (inst?.owner !== "mask" || !inst.mask) return enabled;
    const mask = this.mask(inst.mask), key = maskOpKey(inst);
    if (!mask) return enabled;
    if (mask.disabledModules?.includes(key)) return false;
    if (mask.enabledModules?.includes(key)) return true;
    if (mask.hidden || this.before) return mask.moduleStates?.[key]?.enabled ?? enabled;
    if (mask.extra?.includes(key)) return enabled;
    const map = localMaps.find((m) => m.op === key);
    if (!map) return enabled;
    const holds = map.enabled ? map.enabled(mask.values)
      : map.controls.some((id) => mask.values[id] !== (localControlById.get(id)?.neutral ?? 0));
    return holds && choiceOn(map, { ...this.values, ...mask.values });
  }

  // a card's settings from the engine; fields are the schema's paths
  async loadAdvanced(op: string, priority: number, fields: string[]) {
    await this.loadAdvancedBatch([{ op, priority, fields }]);
    return this.advanced.get(`${op}#${priority}`);
  }

  // loads several cards' settings in a single get_params IPC
  async loadAdvancedBatch(items: Array<{ op: string; priority: number; fields: string[] }>) {
    if (!items.length) return;
    const req: Record<string, string[]> = {};
    const before = new Map<string, AdvancedState | undefined>();
    for (const { op, priority, fields } of items) {
      const key = `${op}#${priority}`;
      this.advancedFields.set(key, fields);
      before.set(key, this.advanced.get(key));
      req[`${op}@${priority}`] = fields;
    }
    const reply = await traced("get_params", () => commands.getParams(req));
    const liquifyPriorities: number[] = [];
    for (const { op, priority } of items) {
      const key = `${op}#${priority}`;
      // An external card reload can finish after the pump dispatched a newer
      // optimistic edit and removed it from advancedDirty.
      if (op === "retouch" && before.get(key) !== this.advanced.get(key)) continue;
      const info = reply.modules[`${op}@${priority}`];
      if (info) {
        const pending = op === "retouch" ? this.advancedDirty.get(key) : undefined;
        const enabled = pending?.enabled ?? this.maskCardEnabled(op, priority, info.enabled);
        this.advanced.set(key, { op, priority, enabled,
          params: { ...info.params, ...pending?.params }, defaults: { ...info.defaults }, noiseProfiles: info.noise_profiles ?? undefined });
        if (op === "retouch") {
          const opened = this.openedRetouchScales.get(key) ?? {};
          for (const [field, value] of Object.entries(info.params)) {
            if (field.startsWith("shape_scale:") && !(field in opened)) opened[field] = value;
          }
          this.openedRetouchScales.set(key, opened);
        }
      }
      if (op === "liquify" && !this.pipeless) liquifyPriorities.push(priority);
    }
    if (liquifyPriorities.length) await Promise.all(liquifyPriorities.map((p) => this.loadLiquify(p)));
  }

  async loadLiquify(priority: number): Promise<LiquifyState | undefined> {
    try {
      const state = await traced("liquify_get", () => commands.liquifyGet(priority));
      if (!this.liquifyDirty.has(priority)) this.liquify.set(priority, state);
      return this.liquify.get(priority);
    } catch {
      return this.liquify.get(priority);
    }
  }

  setLiquify(priority: number, paths: LiquifyNode[][], enabled: boolean | null, coalesce = false) {
    if (this.closing) return;
    const key = `liquify#${priority}`;
    this.cardsShown.add(key);
    const prev = this.liquify.get(priority);
    const nextEnabled = enabled ?? (paths.some((p) => p.length > 0) ? true : (prev?.enabled ?? false));
    const cloned = structuredClone(paths);
    this.liquify.set(priority, {
      priority,
      enabled: nextEnabled,
      max_nodes: prev?.max_nodes ?? 100,
      node_count: cloned.reduce((n, p) => n + p.length, 0),
      paths: cloned,
    });
    const card = this.advanced.get(key);
    if (card) this.advanced.set(key, { ...card, enabled: nextEnabled });
    this.liquifyDirty.set(priority, { priority, paths: cloned, enabled });
    this.needRender = true;
    this.submitEdits(coalesce);
  }

  historyLiquify(): Map<number, LiquifyState> {
    return new Map([...this.liquify].map(([p, s]) => [p, structuredClone(s)]));
  }

  restoreLiquify(target: Map<number, LiquifyState>) {
    for (const [priority, want] of target) {
      const now = this.liquify.get(priority);
      if (now && now.enabled === want.enabled && JSON.stringify(now.paths) === JSON.stringify(want.paths)) continue;
      this.setLiquify(priority, want.paths, want.enabled, false);
    }
  }

  // a card read again from the engine once the edits sent have settled: an
  // edit the engine refuses (Composite's photo that composites this one) leaves
  // the card's state as the engine has it
  async reloadAdvanced(op: string, priority: number, refreshRender = false) {
    // an error with more still queued ends the wait: the card is read all the same
    await this.settled().catch(() => {});
    if (this.gone) return;
    try {
      const fields = this.advancedFields.get(`${op}#${priority}`);
      if (fields) {
        await this.loadAdvanced(op, priority, fields);
        if (refreshRender) {
          this.cardsShown.add(`${op}#${priority}`);
          this.needRender = true;
          if (!this.before) this.markUnsaved();
          this.changed();
          void this.pump();
        }
        this.onModules?.();
      }
    } catch { /* the error was reported when the edit failed */ }
  }

  // External raster masks' Import and Clear. The mask's reference is text,
  // which no card field holds, so an undo restores the instance's raw state,
  // as it does a preset's. `record` runs once the engine has made a change,
  // while this session still holds the state before it
  rasterfileEdit(priority: number, action: "import" | "clear", record?: () => void) {
    return this.direct(() => this.rasterfileEditNow(priority, action, record));
  }
  private async rasterfileEditNow(priority: number, action: "import" | "clear", record?: () => void) {
    this.flushEdits();
    await this.settled();
    const key = `rasterfile#${priority}`;
    const read = async () => (await commands.moduleState("rasterfile", priority, null, null, null, null)).now;
    const was = await read();
    const info = await (action === "import" ? commands.rasterfileImport(priority) : commands.rasterfileClear(priority));
    if (!info || this.dead) return info;
    const now = await read();
    if (JSON.stringify(was) !== JSON.stringify(now)) {
      this.touched.add(key);
      if (!this.modulesOpened.has(key)) this.modulesOpened.set(key, was);
      this.moduleStates.set(key, was);
      record?.();
      this.moduleStates.set(key, now);
    }
    await this.reloadAdvanced("rasterfile", priority, true);
    return info;
  }

  // whether the photo has removals made in place: the module as last changed
  // here, else as the history it opened with left it
  get hasRemovals() {
    return this.moduleStates.get(`${REMOVAL_OP}#0`)?.enabled
      ?? this.history.filter((h) => h.op === REMOVAL_OP).at(-1)?.enabled ?? false;
  }

  // Generative removal in place (the airemove module, priority 0). `job`
  // fills the photo and writes its pixels on the engine's export thread, which
  // holds up no edit; only the restoring of the state it replies is serialized
  // with the other direct edits. false: the reply was dropped, because `still`
  // says the photo was left or its removals changed while the job ran
  async removalEdit(job: () => Promise<RemoveInplaceReply>, still: () => boolean, record?: () => void): Promise<boolean> {
    const before = await this.direct(() => this.removalState(), false);
    const reply = await job();
    if (this.closing || this.gone || !still()) return false;
    return this.direct(() => this.applyRemoval(before, reply, still, record));
  }
  private async removalState(): Promise<ModuleState> {
    this.flushEdits();
    await this.settled();
    return (await commands.moduleState(REMOVAL_OP, 0, null, null, null, null)).now;
  }
  private async applyRemoval(before: ModuleState, reply: RemoveInplaceReply, still: () => boolean, record?: () => void) {
    const was = await this.removalState();
    // `was` of the reply is "" for a photo that had no removals when the job
    // began, which an undo just before it can make so
    if (!still() || was.enabled !== before.enabled || was.params !== before.params
        || (reply.was ? reply.was !== was.params : was.enabled)) return false;
    const { now } = await commands.moduleState(REMOVAL_OP, 0, null, null, reply.state, null);
    if (this.dead) return false;
    const key = `${REMOVAL_OP}#0`;
    this.touched.add(key);
    if (!this.modulesOpened.has(key)) this.modulesOpened.set(key, was);
    this.moduleStates.set(key, was);
    record?.();
    this.moduleStates.set(key, now);
    this.needRender = true;
    if (!this.before) this.markUnsaved();
    this.changed();
    void this.pump();
    this.onRemoval?.();
    return true;
  }

  // the boxes and masks of the removals the open photo has now; none while the
  // module is off
  async inPlaceRemovals(path: string): Promise<InPlaceRemoval[]> {
    const now = await this.direct(() => this.removalState(), false);
    if (!now.enabled) return [];
    return (await commands.removalMasks(this.imgid, path, now.params)).removals;
  }

  // darktable fields of an instance, as one card edit sets them (editOf in
  // advancedLayout.ts); an edit switches the module on, as in darktable
  changesFields(op: string, priority: number, params: Params) {
    const card = this.advanced.get(`${op}#${priority}`);
    return !card?.enabled || Object.entries(params).some(([path, value]) => card.params[path] !== value);
  }

  setFields(op: string, priority: number, params: Params, coalesce = false) {
    if (this.closing) return;
    perf.input(Object.keys(params).map((path) => `${op}@${priority}.${path}`));
    this.setAdvanced(op, priority, params, true, coalesce);
  }

  setAdvancedEnabled(op: string, priority: number, on: boolean) {
    if (this.closing) return;
    this.setAdvanced(op, priority, {}, on);
  }

  // Whites can write both AgX and Color Balance RGB. Keep the actual RGB
  // settings even when its Advanced card has never been opened.
  historyColorBalance(): HistoryColorBalance {
    const info = this.info.colorbalancergb;
    const mapped = this.dirty.has("colorbalancergb") ? this.moduleEdit("colorbalancergb", this.values) : undefined;
    const advanced = this.advancedDirty.get("colorbalancergb#0");
    return { enabled: advanced?.enabled ?? mapped?.enabled ?? info.enabled,
      params: { ...info.params, ...mapped?.params, ...advanced?.params } };
  }

  historyAdvanced() {
    const cards = new Map(this.advanced);
    const retouch = cards.get("retouch#0");
    if (retouch) {
      const params = { ...retouch.params };
      // A Basic undo can recreate a form before the Advanced card rereads it.
      for (const spot of this.spots) {
        if (hasSource(spot) && spot.form_id != null && spot.form_id > 0)
          params[`shape_scale:${spot.form_id}`] ??= 0;
      }
      cards.set("retouch#0", { ...retouch, params });
    }
    return cards;
  }

  // undo: put the cards back as a snapshot had them, after any module
  // state it restores (the pump sends module_state first)
  restoreAdvanced(target: Map<string, AdvancedState>, rewritten: ReadonlySet<string>,
                  customAgx: boolean, colorBalance?: HistoryColorBalance, liquifyTarget?: ReadonlyMap<number, LiquifyState>) {
    if (this.closing) return;
    const replayBalance = colorBalance && rewritten.has("colorbalancergb");
    const current = this.historyAdvanced();
    // Older snapshots can predate opening the Retouch card. Supply only the
    // original assignments for shapes still known to the live instance.
    target = new Map(target);
    for (const [key, opened] of this.openedRetouchScales) {
      const now = current.get(key);
      if (!now) continue;
      const want = target.get(key);
      const scales = Object.fromEntries(Object.entries(opened)
        .filter(([field]) => field in now.params));
      target.set(key, { ...now, ...want, params: { ...scales, ...want?.params } });
    }
    for (const [key, want] of target) {
      const now = current.get(key);
      if (!now || (replayBalance && key === "colorbalancergb#0")) continue;
      if (want.op === "liquify" && liquifyTarget?.has(want.priority)) continue;
      // Mapped writes can overwrite fields that match the current card.
      const replay = customAgx && key === "agx#0" && rewritten.has("agx");
      const params = replay ? want.params
        : Object.fromEntries(Object.entries(want.params).filter(([p, x]) =>
          now.params[p] !== x && (!p.startsWith("shape_scale:") || p in now.params)));
      if (replay || Object.keys(params).length || want.enabled !== now.enabled)
        this.setAdvanced(want.op, want.priority, params, want.enabled);
    }
    if (replayBalance) {
      const params = { ...target.get("colorbalancergb#0")?.params, ...colorBalance.params };
      // The snapshot already supplies the Simple controls. A reread of an
      // off RGB module would replace Whites, which AgX still holds.
      this.setAdvanced("colorbalancergb", 0, params, colorBalance.enabled, false, false);
    }
  }

  // cards that stay shown for this photo though their module is off and not
  // in the history yet: added from Add module, or changed in this session
  cardsShown = new Set<string>();

  // Add module: the module's first instance, switched on, as darktable's
  // module groups do when you enable one
  addModule(op: string) {
    if (this.closing) return;
    this.cardsShown.add(`${op}#0`);
    this.lastAdded = `${op}#0`;
    this.setAdvanced(op, 0, {}, true);
  }

  // Add module for a named card (B&W, Sharpening): Simple's controls make
  // its instance, at a priority known only once the engine lists it, so the
  // card is marked added when it appears
  private addingNamed: { op: string; name: string } | null = null;
  addNamedModule(op: string, name: string) {
    if (this.closing) return;
    this.addingNamed = { op, name };
    this.markNamedAdded();
  }
  private markNamedAdded() {
    const a = this.addingNamed;
    const i = a && this.instances.find((x) => x.op === a.op && x.hand_edited && x.name === a.name);
    if (!i) return;
    this.addingNamed = null;
    this.cardsShown.add(`${i.op}#${i.priority}`);
    this.lastAdded = `${i.op}#${i.priority}`;
  }

  // a shared card's module switch (the tone mappers): this instance off,
  // the other module's first instance on; the old one keeps its settings
  switchModule(op: string, priority: number, to: string) {
    if (this.closing) return;
    this.cardsShown.add(`${to}#0`);
    this.lastAdded = `${to}#0`;
    this.setAdvanced(op, priority, {}, false);
    this.setAdvanced(to, 0, {}, true);
  }

  private setAdvanced(op: string, priority: number, params: Params, enabled: boolean, coalesce = false, readSliders = true) {
    const key = `${op}#${priority}`;
    const inst = this.instances.find((i) => i.op === op && i.priority === priority);
    if (inst?.owner === "mask" && inst.mask) {
      const maskOp = maskOpKey(inst);
      const disabled = !!this.mask(inst.mask)?.disabledModules?.includes(maskOp);
      if (disabled === enabled) this.setMaskModuleEnabled(inst.mask, maskOp, enabled);
    }
    if (readSliders) this.cardsShown.add(key);
    const card = this.advanced.get(key);
    if (card) this.advanced.set(key, { ...card, enabled, params: { ...card.params, ...params } });
    if (op === "liquify") {
      const liq = this.liquify.get(priority);
      if (liq) this.liquify.set(priority, { ...liq, enabled });
    }
    const queued = this.advancedDirty.get(key);
    const pending = { ...queued?.params, ...params };
    const fromBasic = key === "retouch#0" ? queued?.fromBasic ?? new Set<string>() : undefined;
    if (fromBasic) {
      for (const [field, scale] of Object.entries(params)) {
        if (!field.startsWith("shape_scale:")) continue;
        if (!(field in (queued?.params ?? {})) && (card?.params[field] ?? 0) === 0)
          fromBasic.add(field);
        // Undo and redo can cancel a pending move off zero before a form
        // recreated by Basic exists in the engine.
        if (scale === 0 && fromBasic.has(field)) delete pending[field];
      }
    }
    const drag = coalesce && (!queued || queued.drag);
    this.advancedDirty.set(key, { op, priority, enabled, readSliders, params: pending, fromBasic, drag });
    this.needRender = true;
    this.submitEdits(coalesce);
  }

  // a card's instance reset to darktable's defaults: module_state, so the
  // History panel's undo bookkeeping (modulesOpened) covers it. it stays on,
  // as darktable's reset button leaves it (imageop.c, _gui_reset_callback);
  // default_enabled would switch off exposure, which an auto preset turns on
  resetAdvanced(op: string, priority: number) {
    this.setModuleState({ op, priority }, { reset: true, enabled: true });
  }

  async loadPresets(op: string, priority: number, change?: ModulePresetChange) {
    // Capture the actual module bytes after any queued slider or instance edits.
    if (change?.action === "save") {
      this.flushEdits();
      await this.settled();
    }
    const r = await traced("presets", () => commands.presets(
      op, priority, change?.action ?? null, change?.name ?? null,
      change?.action === "delete" ? change.version : null, this.imgid));
    if (change) globalThis.dispatchEvent?.(new Event("immage:module-presets-changed"));
    return r.presets;
  }

  async importModulePreset(op: string, priority: number, xml: string) {
    const r = await traced("module_preset_import", () =>
      commands.modulePresetImport(op, priority, this.imgid, xml));
    globalThis.dispatchEvent?.(new Event("immage:module-presets-changed"));
    return r.presets;
  }

  // apply a preset by its raw darktable name: module_state, so undo restores
  // the instance as it was. For mask-owned cards the preset updates only
  // the module parameters.
  applyPreset(op: string, priority: number, name: string) {
    this.setModuleState({ op, priority }, { preset: name });
  }

  // the card instance menu's actions (the engine's `instance`), sent in order
  // ahead of module states and card fields, so that an undo has made or
  // deleted the instances before it restores their settings
  private instancePending: InstanceAction[] = [];
  // instances deleted this session: the engine keeps them, switched off, so
  // undo brings one back with its priority (engine session_instance())
  // (by key, with the name it had)
  private instancesDeleted = new Map<string, string>();
  private deletingInstance: string | null = null;

  instanceAction(a: InstanceAction) {
    if (this.closing) { a.done?.("the photo is being closed"); return; }
    const key = `${a.op}#${a.priority}`;
    if (a.action === "delete") {
      if (this.instancesDeleted.has(key)) return;
      const i = this.instances.find((x) => `${x.op}#${x.priority}` === key);
      this.instancesDeleted.set(key, i?.hand_edited ? i.name : "");
      const card = this.advanced.get(key);
      if (card) this.advanced.set(key, { ...card, enabled: false });
      // a card edit still queued would switch it back on after the delete
      this.advancedDirty.delete(key);
    }
    if (a.action === "restore") this.instancesDeleted.delete(key);
    this.instancePending.push(a);
    this.needRender = true;
    this.submitEdits(false);
  }

  // the user's own instances as undo keeps them: pipe order, and their names
  instanceLayout(): InstanceEntry[] | null {
    if (!this.instancesLoad) return null;
    return this.instances.filter((i) => i.owner === null || i.owner === "mask")
      .sort((a, b) => a.iop_order - b.iop_order)
      .map((i) => ({ op: i.op, priority: i.priority, name: i.hand_edited ? i.name : "",
        ...(i.owner === "mask" && i.mask ? { mask: i.mask } : {}) }));
  }

  // undo: make, delete, rename and reorder instances to match `target`.
  // a key the engine never made cannot come back; one made since is deleted
  restoreInstances(target: InstanceEntry[] | null) {
    if (this.closing) return;
    const now = this.instanceLayout();
    if (!target || !now) return;
    const key = (i: { op: string; priority: number }) => `${i.op}#${i.priority}`;
    const want = new Map(target.map((i) => [key(i), i]));
    const have = new Map(now.map((i) => [key(i), i]));
    // the names first read, before a delete records them
    const renamed = target.filter((i) => !i.mask && (() => {
      const name = have.get(key(i))?.name ?? this.instancesDeleted.get(key(i));
      return name !== undefined && name !== i.name;
    })());
    for (const i of now) if (!want.has(key(i)) && i.priority > 0)
      this.instanceAction({ action: "delete", op: i.op, priority: i.priority, ...(i.mask ? { mask: i.mask } : {}) });
    for (const i of target) if (!have.has(key(i)) && this.instancesDeleted.has(key(i)))
      this.instanceAction({ action: "restore", op: i.op, priority: i.priority, ...(i.mask ? { mask: i.mask } : {}) });
    for (const i of renamed) this.instanceAction({ action: "rename", op: i.op, priority: i.priority, name: i.name });
    // each module's instances in the target's order, one after another
    const ops = new Set(target.filter((i) => !i.mask).map((i) => i.op));
    for (const op of ops) {
      const t = target.filter((i) => !i.mask && i.op === op).map((i) => i.priority);
      const n = now.filter((i) => !i.mask && i.op === op && want.has(key(i))).map((i) => i.priority);
      if (t.length < 2 || (t.length === n.length && t.every((p, k) => p === n[k]))) continue;
      for (let k = 1; k < t.length; k++) this.instanceAction({ action: "move", op, priority: t[k], other: t[k - 1], after: true });
    }
    // the order across modules: when the instances both have run in another
    // order, the engine's live list is rearranged when the action runs
    const common = target.filter((i) => !i.mask && have.has(key(i))).map(key);
    const inNow = new Set(common);
    const current = now.filter((i) => !i.mask && inNow.has(key(i))).map(key);
    if (common.some((k, n) => k !== current[n]))
      this.instanceAction({ action: "order", op: "", priority: 0, layout: target });
  }

  // the modules in pipe order, for the Module order dialog, once the queued
  // edits have reached the engine
  async moduleOrder(): Promise<OrderModule[]> {
    await this.settled();
    return (await commands.orderInfo()).modules;
  }

  // sets the pipe order through the pump, one engine request at a time with
  // the renders. resolves to null, or the engine's refusal (nothing changed)
  setModuleOrder(target: OrderEntry[] | "reset"): Promise<string | null> {
    return new Promise((done) => this.instanceAction({ action: "order", op: "", priority: 0, order: target, done }));
  }

  // an undo's order: the live list with the layout's modules in its order,
  // each in a slot a layout module held (others, owned ones too, stay put)
  private async layoutOrder(layout: InstanceEntry[]): Promise<OrderEntry[] | null> {
    const live = (await commands.orderInfo()).modules;
    const key = (i: { op: string; priority: number }) => `${i.op}#${i.priority}`;
    const here = new Map(live.map((m) => [key(m), m]));
    const want = layout.filter((i) => !i.mask && here.get(key(i))?.owner === null).map(key);
    const set = new Set(want);
    const current = live.filter((m) => set.has(key(m))).map(key);
    if (want.every((k, n) => k === current[n])) return null;
    let next = 0;
    return live.map((m) => set.has(key(m)) ? here.get(want[next++])! : m).map((m) => ({ op: m.op, priority: m.priority }));
  }

  private async sendInstance(a: InstanceAction) {
    if (a.action === "order") {
      try {
        const order = a.order ?? (a.layout ? await this.layoutOrder(a.layout) : null);
        if (order) {
          const r = await this.pumpTyped("order_set", () =>
            commands.orderSet(order === "reset" ? null : order, order === "reset" ? true : null));
          this.setInstances(r.instances);
        }
        a.done?.(null);
      } catch (e) {
        this.setInstances(await commands.instances().catch(() => this.instances));
        if (a.done) a.done(String(e)); else this.onError(String(e));
      }
      return;
    }
    const key = `${a.op}#${a.priority}`;
    if (a.action === "delete") this.deletingInstance = key;
    let r: InstanceReply;
    try {
      r = await this.pumpTyped("instance", () =>
        commands.instance(a.action, a.op, a.priority, a.name ?? null, a.other ?? null, a.after ?? null, a.mask ?? null));
    } catch (e) {
      // a refused action (an instance with a drawn mask to duplicate) leaves
      // the photo as it was; the menu's state follows the engine's list again
      if (a.action === "delete") this.instancesDeleted.delete(key);
      this.setInstances(await commands.instances().catch(() => this.instances));
      this.onError(String(e));
      return;
    } finally {
      if (a.action === "delete") this.deletingInstance = null;
    }
    this.setInstances(r.instances);
    if (a.mask) this.maskCardsStale = true;
    // a deleted instance Simple's sliders drive ("op#name": B&W's Color
    // calibration, Sharpening's diffuse): its tool reads as off again, or
    // turning it back on would send values Simple thinks it already has
    const named = a.action === "delete" && !a.mask ? this.instancesDeleted.get(`${a.op}#${a.priority}`) : undefined;
    if (named && boundFields()[`${a.op}#${named}`]) await this.reread(`${a.op}#${named}`);
    await this.loadNewCards();
    if (a.action === "new" || a.action === "duplicate") this.lastAdded = `${a.op}#${r.priority}`;
  }
  // the instance the menu added last, whose card opens when it first shows
  lastAdded: string | null = null;

  // after a Simple slider sent its module: cards on that module read back
  // a new instance's card reads the fields its module's other cards read
  private async loadNewCards() {
    const batch: Array<{ op: string; priority: number; fields: string[] }> = [];
    for (const i of this.instances) {
      const k = `${i.op}#${i.priority}`;
      if (this.advanced.has(k)) continue;
      const fields = [...this.advancedFields].find(([f]) => f.startsWith(`${i.op}#`))?.[1];
      if (fields && (i.owner === null || i.owner === "mask")) batch.push({ op: i.op, priority: i.priority, fields });
    }
    await this.loadAdvancedBatch(batch);
  }

  private staleAdvanced(op: string) {
    const [real, name] = op.split("#");
    for (const [key, card] of this.advanced) if (card.op === real) this.advancedStale.add(key);
    // a named instance the edit makes: its card needs the list read again
    if (name && this.instancesLoad && !this.instances.some((i) => i.op === real && i.hand_edited && i.name === name))
      this.instancesStale = true;
  }
  private instancesStale = false;

  // Copy Settings' Advanced modules: the whole state of each instance the
  // user changed that Simple's sliders do not show (advancedCopies), and of
  // those the sliders drive, the settings they do not say (basicBeyond)
  async copyAdvanced(): Promise<AdvancedCopy[]> {
    if (this.gone) return [];
    await this.settled();
    if (this.gone) return [];
    const out: AdvancedCopy[] = [];
    const list = await commands.instances();
    out.push(...await this.basicBeyond(basicCopies(list)));
    if (this.gone) return [];
    for (const i of advancedCopies(list)) {
      if (this.gone) return [];
      const r = await traced("module_state", () => commands.moduleState(i.op, i.priority, null, null, null, null));
      out.push({ op: i.op, priority: i.priority, name: i.hand_edited ? i.name : "", state: r.now });
    }
    return out;
  }

  // the values Copy Settings takes. a rendered file has no exposure bias to
  // undo, so its setting says nothing about a raw's
  copyValues(): Values {
    const values = { ...this.values };
    if (!this.toneMappable) delete values.exp_bias;
    return values;
  }

  // a module's settings by name, the same for every photo: asked once
  private static paths = new Map<string, string[]>();

  // the instances the sliders drive whose settings are more than they say:
  // all it holds that no slider maps, and what a slider reads differently.
  // the rest is left to the sliders, so an unticked group stays the target's
  // one read for all of them, as the next photo waits for it
  private async basicBeyond(list: Instance[]): Promise<AdvancedCopy[]> {
    const keyOf = (i: Instance) => i.priority === 0 && mapsFor(i.op).length ? i.op : `${i.op}#${i.name}`;
    // a conversion holds its modules off on this photo alone
    const held = list.filter((i) => !conversionsOn(this.values).some((c) => c.off.has(keyOf(i))));
    if (!held.length) return [];
    for (const { op } of held) if (!Session.paths.has(op))
      Session.paths.set(op, schemaPaths((await commands.moduleSchema(op)).fields).filter((p) => !photoField(op, p)));
    if (this.gone) return [];
    const { modules: read } = await commands.getParams(Object.fromEntries(held.map((i) => [keyOf(i), Session.paths.get(i.op)!])));
    const out: AdvancedCopy[] = [];
    for (const i of held) {
      if (this.gone) return [];
      const copy = await this.beyondOf(i, keyOf(i), read[keyOf(i)]);
      if (copy) out.push(copy);
    }
    return out;
  }

  private async beyondOf(i: Instance, key: string, { params, defaults, enabled }: ModuleInfo): Promise<AdvancedCopy | null> {
    const paths = Session.paths.get(i.op)!;
    const said = this.moduleEdit(key, this.copyValues(), () => false);
    const off = (a: number, b: number) => Math.abs(a - b) > 1e-6 + 5e-3 * Math.max(Math.abs(a), Math.abs(b));
    const held = paths.filter((p) => Number.isFinite(params[p]));
    if (enabled === said.enabled && (!enabled || !held.some((p) => off(params[p], said.params[p] ?? defaults[p])))) return null;
    const { now } = await traced("module_state", () => commands.moduleState(i.op, i.priority, null, null, null, null));
    return { op: i.op, priority: i.priority, name: i.hand_edited ? i.name : "", state: now,
      fields: Object.fromEntries(held.filter((p) => !(p in said.params) || off(params[p], said.params[p])).map((p) => [p, params[p]])),
      ...(i.op === "demosaic" ? { sensor: this.ctx.sensor ?? "" } : {}) };
  }

  // paste them: each restores the instance darktable's paste would pick
  // (pasteTarget), else a new one after the module's last, named as the copy
  async pasteAdvanced(copies: AdvancedCopy[]) {
    if (copies.length) await this.direct(() => this.pasteAdvancedNow(copies));
  }
  private async pasteAdvancedNow(copies: AdvancedCopy[]) {
    await this.settled();
    let list = await commands.instances();
    const used = new Set<string>();
    for (const c of copies) {
      if (c.sensor !== undefined && c.sensor !== (this.ctx.sensor ?? "")) continue;
      // Simple's own instance, whatever the user called it
      const simple = c.fields && c.priority === 0 && mapsFor(c.op).length
        ? list.find((i) => i.op === c.op && i.priority === 0) : undefined;
      if (simple && (simple.masked || !simple.switchable && c.state.enabled !== simple.enabled)) continue;
      let priority = simple?.priority ?? pasteTarget(list, c, used)?.priority;
      if (priority === undefined) {
        // the photo's own: the engine leaves a mask's or a look's to its tool
        const last = list.filter((i) => i.op === c.op && i.owner === null).at(-1);
        if (!last) continue;   // not a module of this photo's pipe
        const r = await commands.instance("new", c.op, last.priority, null, null, null, null);
        priority = r.priority;
        list = r.instances;
        if (c.name) list = (await commands.instance("rename", c.op, priority, c.name, null, null, null)).instances;
        this.unsaved = true;
      }
      used.add(`${c.op}#${priority}`);
      this.cardsShown.add(`${c.op}#${priority}`);
      if (c.fields) {
        // the sliders' share as this photo has it, written too: it may hold
        // darktable's own defaults, which differ from Basic's neutral
        const key = simple ? c.op : `${c.op}#${c.name}`;
        const mine = mapsFor(key).length ? this.moduleEdit(key, this.values, () => false).params : {};
        const held = conversionsOn(this.values).some((v) => v.off.has(c.op));
        this.setAdvanced(c.op, priority, { ...mine, ...c.fields }, c.state.enabled && !held);
      } else this.queueModuleState({ op: c.op, priority }, { restore: c.state });
    }
    this.setInstances(list);
    this.instancesLoad = null;
    await this.settled();
  }

  // whether darktable set the module in a way its sliders cannot show
  isForeign(op: string) {
    return mapsFor(op).some((m) => this.foreign.has(m));
  }

  hasUnmappedAgxProfile() {
    return mapsWith("profile").some((m) => m.op === "agx" && this.foreign.has(m));
  }

  // whether AgX's settings are more than Basic's Profile and sliders say: an
  // edit on the AgX card, a preset not in the Profile menu, or one changed
  // since. the tolerance is the rounding of the sliders' steps
  private agxBeyondBasic(params: Params) {
    if (this.hasUnmappedAgxProfile()) return true;
    const said = this.moduleEdit("agx", this.values, () => false).params;
    return AGX_FIELDS.some((f) => Math.abs(params[f] - said[f]) > 5e-3 * Math.max(1, Math.abs(params[f])));
  }

  // Copy Settings' Profile: all of AgX's settings when Basic's values would
  // paste another look, else undefined
  async copyAgx(): Promise<AgxCopy | undefined> {
    await this.settled();
    if (this.gone || !this.toneMappable || this.values.tm_mode !== TM_AGX) return undefined;
    const { params } = (await commands.getParams({ agx: AGX_FIELDS })).modules.agx;
    const d = this.info.agx.defaults, unmapped = this.hasUnmappedAgxProfile();
    const matched = unmapped ? builtOnCamera(params, d, this.values) : this.values.profile === PROFILE_MATCH;
    if (!matched) return this.agxBeyondBasic(params) ? { params } : undefined;
    // Match Camera is fitted again on each photo: only what was changed on top
    // of it goes along. an edit no profile says left the sliders reading from
    // AgX Default, so they are read from the match again
    const values: Values = { ...this.values, profile: PROFILE_MATCH };
    if (unmapped) for (const m of mapsFor("agx")) {
      if (m.controls.includes("profile") || !choiceOn(m, values)) continue;
      const read = m.read(params, d, this.ctx, values);
      for (const id of m.controls) if (!isModuleSetting(id) && id !== "tm_mode" && read[id] !== undefined)
        values[id] = this.snap(id, read[id], this.neutral[id]);
    }
    const said = this.moduleEdit("agx", values, () => false).params;
    // a slider's own rounding is no change. a setting without one has none, and
    // the profile already told it from the match by this much
    const changed = AGX_FIELDS.filter((f) => Math.abs(params[f] - said[f]) >
      (agxSliderField(f) ? 5e-3 : 1e-4) * Math.max(1, Math.abs(params[f])));
    const range = cameraRangeShift(values);
    return {
      ...(changed.length ? { params: Object.fromEntries(changed.map((f) => [f, params[f]])) } : {}),
      ...(unmapped ? { values } : {}),
      ...(range.some((ev) => Math.abs(ev) > 5e-3) ? { range } : {}),
    };
  }

  // a pasted Profile replaces AgX settings Basic does not show: without this,
  // AgX Default pasted onto them is no change, as they read as AgX Default.
  // sliders read from an unmatched look are offsets of it, not the user's
  replaceAgxLook() {
    if (this.closing) return;
    const info = this.info.agx;
    if (!this.toneMappable || !info?.enabled || !this.agxBeyondBasic(info.params)) return;
    const unmatched = this.hasUnmappedAgxProfile();
    for (const m of mapsFor("agx")) {
      this.foreign.delete(m);
      if (!unmatched || !choiceOn(m, this.values)) continue;
      for (const id of m.controls)
        if (!isModuleSetting(id) && id !== "tm_mode" && id !== "agx_black" && id !== "agx_white") this.values[id] = this.neutral[id];
    }
    this.dirty.add("agx");
    this.needRender = true;
    this.submitEdits(false);
  }

  // a mapped module's sliders read again after the engine changed it
  // (setModuleState), as Session.open reads them
  // `still` is asked once the params arrive; false drops them unread
  private async reread(op: string, readSliders = true, still?: () => boolean) {
    const fields = boundFields()[op];
    if (!fields) return;
    const reply = await traced("get_params", () => commands.getParams({ [op]: fields }));
    if (still && !still()) return;
    const info = this.info[op] = reply.modules[op];
    if (!readSliders || this.skipToneMapper(op)) return;
    for (const m of mapsFor(op)) {
      // a tool's other module (Blacks on exposure while it runs on the tone
      // mapper) does not hold its sliders: read, it would claim the tool, as
      // chooseModules avoids at open
      if (!choiceOn(m, this.values)) continue;
      this.foreign.delete(m);
      const current = info.enabled || m.gate ? m.read(info.params, info.defaults, this.ctx, this.values) : {};
      for (const id of m.controls) {
        if (this.dragReadbackIds && !this.dragReadbackIds.has(id)) continue;
        if (info.enabled && current[id] === undefined) this.foreign.add(m);
        this.values[id] = this.snap(id, current[id] ?? this.neutral[id], this.neutral[id]);
      }
    }
    if (op === "agx" || op === "sigmoid") {
      const agxOn = this.advanced.get("agx#0")?.enabled ?? this.info.agx?.enabled ?? false;
      const sigOn = this.advanced.get("sigmoid#0")?.enabled ?? this.info.sigmoid?.enabled ?? false;
      this.values.tm_mode = agxOn ? TM_AGX : sigOn ? TM_SIGMOID : TM_NONE;
      if (this.values.tm_mode === TM_NONE) this.syncNoTmChoices();
    }
  }

  // Basic's Profile matched again once the AgX preset list changed: a preset
  // saved on the AgX card joins the list after the photo's values were read,
  // so the photo would show AgX Default plus the preset's offsets. The read is
  // dropped if any value changed meanwhile: a preset just loaded is picked as
  // the list changes, and the pump sends this.values as it finds them.
  async rereadAgxProfile(): Promise<boolean> {
    await this.settled();
    const busy = () => this.gone || this.viewing || this.dirty.size > 0
      || [...this.advancedDirty.values()].some((e) => e.op === "agx");
    if (busy() || !this.info.agx) return false;
    const before = { ...this.values };
    let read = false;
    await this.reread("agx", true, () => {
      read = !busy() && Object.keys(this.values).every((id) => this.values[id] === before[id])
        && Object.keys(before).length === Object.keys(this.values).length;
      return read;
    });
    return read;
  }

  private filmPackExplicit = false;
  private filmPackMayHaveChanged = false;

  // Darktable binds an unbound edit when a stock or slider changes.
  // Copy and preset replacement need the engine's current identity for the
  // clip or the undo snapshot, even if Simple did not write that identity.
  async refreshFilmPackIdentity() {
    if (!this.filmPackMayHaveChanged && !this.dirty.has("spektrafilm")) return;
    await this.settled();
    if (this.gone || this.viewing) return;
    const old = SF_PACK_FIELDS.map((field) => this.values[sfId(field)]);
    const reply = await traced("get_params", () => commands.getParams({ spektrafilm: [...SF_PACK_FIELDS] }));
    if (this.gone || this.viewing || this.dirty.has("spektrafilm")
        || SF_PACK_FIELDS.some((field, index) => this.values[sfId(field)] !== old[index])) return;
    const params = reply.modules.spektrafilm.params;
    const current = this.info.spektrafilm;
    this.info.spektrafilm = { ...current, params: { ...current.params, ...params } };
    Object.assign(this.values, filmPackValues(params));
    this.filmPackMayHaveChanged = false;
  }

  // every map that shares the module contributes its fields to one edit
  private moduleEdit(op: string, values: Values = this.sent(),
                     skip: (m: ModuleMap) => boolean = (m) => this.foreign.has(m)) {
    const info = this.info[op];
    let params: Params = {};
    let on = false;
    let keepOn = false;
    let after: string | undefined, before: string | undefined;
    let mask: ReturnType<NonNullable<ModuleMap["mask"]>> = null;
    for (const m of mapsFor(op)) {
      after ??= m.after;
      before ??= m.before;
      mask ??= m.mask?.(values) ?? null;
      if (skip(m)) continue;
      // a module the tool does not run on (MODULE_CHOICES) gets its sliders
      // at neutral, so that it adds nothing to the module it shares
      const chosen = choiceOn(m, values);
      const v = chosen ? values : { ...values, ...Object.fromEntries(m.controls
        .filter((id) => !isModuleSetting(id)).map((id) => [id, this.neutral[id]])) };
      params = { ...params, ...m.write(v, info.defaults, this.ctx) };
      keepOn ||= m.keepOn;
      on ||= chosen && (m.enabled ? m.enabled(values)
                                     : m.controls.some((id) => values[id] !== this.neutral[id]));
    }
    const enabled = this.bypassed.has(op) || conversionsOn(values).some((c) => c.off.has(op)) ? false
      : keepOn ? info.enabled || on : on;
    // An ordinary stock or slider edit leaves darktable's binding intact.
    // A preset, paste or undo that changes it writes the whole triplet.
    if (op === "spektrafilm" && SF_PACK_FIELDS.every((field) => params[field] === info.params[field]))
      for (const field of SF_PACK_FIELDS) delete params[field];
    // "op#name" is the instance of op so named, made on first use
    const [real, instance] = op.split("#");
    // a map on a mask's area (Mood's light): the mask, and this instance's own refinement
    const onMask = mask && this.masks.some((m) => m.name === mask!.name)
      ? { mask: mask.name, invert: mask.invert, anchored: false,
          refine: mask.refine ? { feather: mask.refine.feather, blur: mask.refine.blur, detail: 0, contrast: 0 } : null }
      : {};
    return { op: real, params, enabled: enabled && (!mask || "mask" in onMask), ...(instance ? { instance } : {}),
             ...(after ? { after } : {}), ...(before ? { before } : {}), ...onMask };
  }

  private mappedEdit(op: string) {
    const edit = this.moduleEdit(op);
    if (op === "colorbalancergb" && !this.viewing) this.rememberColorBalance(edit);
    if (op === "spektrafilm" && !this.viewing) {
      const current = this.info.spektrafilm;
      if (this.filmPackExplicit) {
        for (const field of SF_PACK_FIELDS) edit.params[field] = this.values[sfId(field)];
        this.filmPackExplicit = false;
      }
      if ("lut_hash" in edit.params) {
        const pack = Object.fromEntries(SF_PACK_FIELDS.map((field) => [field, edit.params[field]]));
        this.info.spektrafilm = { ...current, params: { ...current.params, ...pack } };
        this.filmPackMayHaveChanged = false;
      } else if (edit.enabled && !current.params.lut_hash) {
        this.filmPackMayHaveChanged = true;
      }
    }
    return edit;
  }

  private rememberColorBalance({ enabled, params }: HistoryColorBalance) {
    const info = this.info.colorbalancergb;
    const mapped = Object.fromEntries(Object.keys(info.params)
      .filter((field) => field in params).map((field) => [field, params[field]]));
    this.info.colorbalancergb = { ...info, enabled, params: { ...info.params, ...mapped } };
  }

  // the whole image, small, for the histogram and the navigator while the
  // viewer shows only part of it; rendered once edits and the viewer are idle
  onThumb: ((f: Frame) => void) | null = null;
  // the box the whole image is fitted into for it
  thumbSize: () => { width: number; height: number } = () => ({ width: 512, height: 512 });
  // the Preview preference, read at each render
  previewMode: () => Preview = () => "balanced";
  // a drag's view, or null when drags have none (Quality)
  draftSize: () => View | null = () => null;
  // the pipeline time a draft aims for, in ms, and its smallest step
  draftLimits: () => DraftLimits = () => ({ target: 60, smallest: 0.7 });
  // the modules the drag's edits are for, and the size of its last draft
  private draftKey = "";
  // a turn or reframing was written ahead of the render it waits for, which
  // then shows a quick frame first (RAW_STAGE)
  private rawRerun = false;
  // the sharp frame after a RAW edit's quick frame is rendering: with
  // Capture Sharpening on a large RAW it runs for seconds, so a newer edit
  // stops it (cancel_render) rather than waiting for a frame already out of
  // date. `sent` once the stop has gone. ordinary frames are not stopped: in
  // the fitted view they take a few hundred ms, and a stop made quick clicks
  // slower (notes/perf-cancel-sharp.md)
  // `leaving`: only leaving the photo stops it (stopSharp), not an edit
  private sharp: { sent: boolean; leaving: boolean } | null = null;
  // While the opaque ⌥-drag mask overlay covers the photo (App.tsx,
  // detailCanvas), edits still reach the engine via set_params so mask_map
  // sees them immediately, without rendering hidden photo frames underneath.
  private maskPreview = false;
  private maskPreviewDirty = false;
  setMaskPreview(on: boolean) {
    if (this.maskPreview === on) return;
    this.maskPreview = on;
    if (!on && this.maskPreviewDirty && !this.closing && !this.gone) {
      this.maskPreviewDirty = false;
      this.needRender = true;
      void this.pump();
    }
  }

  // the photo is being left: its settled frame under way, which can take
  // seconds, would hold the next photo's open, as would the pad's turn. the
  // edits sent with it are in the engine either way
  stopSharp() {
    this.away = true;
    this.endPadTurn();
    if (!this.sharp || this.sharp.sent) return;
    this.sharp.sent = true;
    traced("cancel_render", () => commands.cancelRender()).catch(() => {});
  }
  // a RAW-stage change has reached the engine and no sharp frame has shown it
  // yet: that frame reruns demosaic. a slider's drag sends its value with its
  // drafts, so the frame on release carries no RAW-stage edit of its own
  private rawUnsharp = false;
  // whether the edits written ahead of the next render (rawRerun) may all
  // be drawn from the reduced raw (REDUCED_DRAG); null when none were
  private aheadReduced: boolean | null = null;
  private draftWas = "";
  private needWarm = false;

  // native detail previews keep every module and the display scale in a loupe
  detailView: (() => View | null) = () => null;
  // Full resolution of the visible view, before preview quality reductions.
  exactView: (() => View | null) = () => null;
  private needLoupe = false;
  requestLoupe() {
    this.needLoupe = true;
    void this.pump();
  }
  private detailOps = "";

  private draftView(view: View, ops: string[]): View {
    if (!view.draft) { perf.event("preview.decision", { reason:"exact-view" }); return view; }
    if (ops.length) this.detailOps = [...new Set(ops.map((op) => op.split("#")[0]))].sort().join();
    const detail = this.detailView();
    const eligible = !!this.activeDetailControl && this.detailOps.split(",").every((op) =>
      ["diffuse", "sharpen", "contrastntexture", "denoiseprofile", "aidenoise", "bilat", "grain", "hazeremoval"].includes(op));
    if (detail && eligible) {
      // full-size probes block newer inputs before the loupe can appear
      perf.event("preview.decision", { reason:"detail-loupe" });
      return { ...detail, draft: true, detail: true, loupe: true };
    }
    if (eligible) {
      const exact = this.exactView();
      if (exact) {
        perf.event("preview.decision", { reason:"detail-whole-view" });
        return { ...exact, draft: true, detail: true };
      }
    }

    if (ops.length) this.draftKey = [...new Set(ops.map((op) => op.split("#")[0]))].sort().join();
    // a pause in the drafts ends the drag: its frames now choose the next
    // drag's size
    const now = performance.now();
    if (now - this.lastDraftAt > this.dragPause()) this.settleDraftSize();
    this.lastDraftAt = now;
    const steps = DRAFT_STEPS.filter((k) => k >= this.draftLimits().smallest);
    const k = steps[Math.min(draftSteps.get(this.draftKey) ?? this.draftLimits().start ?? 0, steps.length - 1)];
    perf.event("preview.decision", { reason:k === 1 ? "selected-draft-size" : "adaptive-draft-size", factor:k, modules:this.draftKey, target:this.draftLimits().target });
    if (k === 1) return view;
    const at = (v: number | undefined) => v === undefined ? undefined : Math.round(v * k);
    return { ...view, width: at(view.width)!, height: at(view.height)!, x: at(view.x), y: at(view.y),
             scale: view.scale === undefined ? undefined : view.scale * k };
  }

  // the drag's draft times, for the size of the next one. a drag keeps
  // one size throughout: the pipe cache keys on the frame's size, so a
  // change mid-drag ran the drag pipe from the raw (0.7 s for a 33 MP raw
  // on the CPU), and a drag near the target flipped between two sizes,
  // paying that on each flip
  private dragMs: number[] = [];
  private dragKey = "";
  private lastDraftAt = 0;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  // how long without a draft ends a drag: longer than the gap between two
  // of its frames, which on the CPU is about 0.55 s for Exposure, so a slow
  // frame is not taken for the drag's end
  private dragPause() {
    const last = this.dragMs.length ? this.dragMs[this.dragMs.length - 1] : 0;
    return Math.max(DRAG_PAUSE_MS, 2.5 * last);
  }
  // a step down when the drag's median draft took longer than the target,
  // and back up when the size above would take well under it
  // true when the next drag's size changed
  private settleDraftSize(): boolean {
    clearTimeout(this.settleTimer);
    const times = this.dragMs, key = this.dragKey;
    this.dragMs = [];
    if (!times.length) return false;
    // of too few to have a middle one, the fastest, so a single stall is not
    // taken for a slow slider
    const few = times.length < DRAG_MIN_FRAMES;
    const ms = [...times].sort((a, b) => a - b)[few ? 0 : Math.floor(times.length / 2)];
    const { target, smallest, start } = this.draftLimits();
    if (few && ms <= DRAG_FAR_OVER * target) return false;
    const steps = DRAFT_STEPS.filter((k) => k >= smallest);
    const i = Math.min(draftSteps.get(key) ?? start ?? 0, steps.length - 1);
    if (ms > target && i < steps.length - 1) draftSteps.set(key, i + 1);
    else if (i > 0 && ms * (steps[i - 1] / steps[i]) ** 2 < 0.8 * target) draftSteps.set(key, i - 1);
    perf.event("preview.adaptation", { ms, frames:times.length, target, modules:key, previousStep:i, nextStep:draftSteps.get(key) ?? 0 });
    return (draftSteps.get(key) ?? start ?? 0) !== i;
  }
  // a draft's time, kept for settleDraftSize. not the first draft at a
  // size, which ran from the raw, nor one darktable found in its cache
  // (0 ms), as a drag back over values just shown does
  private draftTimed(f: Frame, edits: number) {
    if (f.view.detail) return;
    // nor the first after a pause, when the engine may have let go of what
    // the drag starts from (main.c, _rest)
    const size = `${f.width}x${f.height}`, now = performance.now();
    const first = size !== this.draftWas || now - this.draftTimedAt > DRAFT_COLD_MS;
    this.draftWas = size;
    this.draftTimedAt = now;
    const ms = f.trace?.rust[2] ?? 0;
    if (first || !edits || ms < 1) {
      perf.event("preview.adaptation", { reason:first ? "first-frame-at-size" : !edits ? "no-edits" : "pipeline-cache-hit", ms, size });
      return;
    }
    if (this.dragKey !== this.draftKey) { this.settleDraftSize(); this.dragKey = this.draftKey; }
    this.dragMs.push(ms);
    // once the drag ends, a new size is filled while the photo is idle, so
    // the next drag's first frame does not run from the raw
    this.scheduleSettle();
  }
  // a draft asked for since (a new drag of the same module begun before the
  // pause was up) puts it off again, so its size does not change under it
  private scheduleSettle() {
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      if (this.leaving || this.dead) return;
      const quiet = performance.now() - this.lastDraftAt;
      if (quiet < this.dragPause()) { this.scheduleSettle(); return; }
      if (this.settleDraftSize()) this.warmDrafts();
    }, this.dragPause());
  }

  // one drag frame, thrown away, once the photo is up: the engine's drag
  // pipe starts empty, and filling it made a drag's first frame some 250 ms
  private warmedKey = "";
  private draftTimedAt = -Infinity;
  // the engine let go of the render caches (restPhoto): the drag pipe is
  // warmed again, and the next draft is not timed as a usual one
  rested() {
    this.warmedKey = "";
    this.draftTimedAt = -Infinity;
  }
  // the Look or Mood pad on show still has pictures to render (LookPad.tsx)
  padFilling: (() => boolean) | null = null;
  // a RAW opens with a picture of it on screen already, while its first sharp
  // frame takes seconds. the pad's nine small pictures go first, and put it
  // off by the time they take (4 to 5 s on a busy Quadro P520, 26 MP): "due" until the photo's settings are in the engine, "on"
  // while the pump leaves the engine to the pad. it ends with the pad's last
  // picture, at the user's first edit, at a zoom, at Before, on leaving the
  // photo, when no pad asks, or after PAD_TURN_MS. without a reduced raw
  // (`reduced`, or AI Denoise on among the opening's settings) the first of
  // them needs the full one demosaiced, as the sharp frame does: no turn
  private padFirst: (edited: boolean) => boolean = () => false;
  private padTurn: "due" | "on" | null = null;
  private padTimers: ReturnType<typeof setTimeout>[] = [];
  get padsTurn() { return this.padTurn === "on" && !this.busy; }
  endPadTurn() {
    if (!this.padTurn) return;
    this.dropPadTurn();
    void this.pump();
  }
  private dropPadTurn() {
    this.padTurn = null;
    for (const timer of this.padTimers) clearTimeout(timer);
    this.padTimers = [];
  }
  private beginPadTurn() {
    this.padTurn = "on";
    if (this.padTimers.length) return;
    this.padTimers = [
      setTimeout(() => { if (!this.padFilling?.()) this.endPadTurn(); }, PAD_ASKS_MS),
      setTimeout(() => this.endPadTurn(), PAD_TURN_MS),
    ];
  }
  private warmTimer: ReturnType<typeof setTimeout> | undefined;
  warmDrafts() {
    clearTimeout(this.warmTimer);
    if (this.closing || this.dead || this.background) return;
    // A pan changes the draft ROI on every move. Only warm the final
    // position, and let a real drag populate its own cache if it starts first.
    const activity = this.pipeActivity;
    this.warmTimer = setTimeout(() => {
      if (this.closing || this.dead || this.viewing || this.pipeActivity !== activity
          || !this.idle || this.editFrame !== null || this.size().draft) return;
      // a pad on show fills in first: the user looks at it
      if (this.padFilling?.()) { this.warmDrafts(); return; }
      this.needWarm = true;
      void this.pump();
    }, 200);
  }
  private needThumb = false;
  // a base is rendering, and nothing has asked it to stop yet: `stale` is
  // then set, and `wake` lets the pump go on without it
  private base: { stale: boolean; wake: () => void; copy: number | null; loupe: boolean } | null = null;
  // until the base's render is over, stopped or not
  private baseInFlight: Promise<void> | null = null;
  get baseRendering() { return !!this.base && !this.base.stale; }
  // the same, but for the Detail loupe's picture, which renders there too:
  // asking for the base again would not bring it back
  get baseCanWait() { return this.baseRendering && !this.base!.loupe; }
  // a base in flight stopped, as an edit stops it, for work the user waits
  // on: true when one was, so the caller asks for it again after
  stopBase(): boolean {
    if (!this.base || this.base.stale) return false;
    this.base.stale = true;
    this.base.wake();
    traced("cancel_base", () => commands.cancelBase()).catch(() => {});
    return true;
  }

  requestThumb() {
    this.needThumb = true;
    void this.pump();
  }

  // the header (main.rs, render): the frame's geometry, then timings
  // `have`: frames held here, one of which the engine may name rather than
  // render again (a frame of no size, with its hash)
  private async renderView(view: View, kind: Trace["kind"],
                           cycle?: Pick<Trace, "inputAt" | "latestInputAt" | "edits" | "setStart" | "diagnostic">, every = false,
                           have: Frame[] = [], edits: ReturnType<Session["moduleEdit"]>[] = [], warmup = false,
                           cancelable = false, quick = false, reduced = false): Promise<Frame> {
    perf.count("nativeFramesRequested");
    const t0 = performance.now();
    const measurement = perf.measurement;
    const { width, height, scale, x, y } = view;
    const preview = this.previewMode();
    const fastSkip = view.detail ? null : view.draft ? DRAFT_SKIP[preview].filter((op) => !this.draftKeep.has(op))
      : kind === "base" && !every ? BASE_SKIP[preview] : null;
    const skip = this.fillPreviewHidden ? [...(fastSkip ?? []), "retouch:fill"] : fastSkip;
    if (!view.draft) this.draftKeep.clear();
    const hex = (f: Frame) => f.hash!.toString(16).padStart(16, "0");
    const requestLabel = cycle?.diagnostic?.label ?? perf.label;
    const requestId = perf.request({ kind, draft: !!view.draft, width, height, blockingPump:kind !== "base", detail: !!view.detail, loupe: !!view.loupe, ...cycle?.diagnostic });
    let buf: ArrayBuffer;
    try { buf = await renderFrame({ width, height, scale, x, y, skip, draft: !!view.draft,
                                    base: kind === "base" && !view.draft, warmup: warmup || undefined,
                                    cancelable: cancelable || undefined, quick: quick || undefined,
                                    reduced: reduced || undefined,
                                    have: have.length ? have.map(hex) : null,
                                    edits: edits.length ? edits : null, diagnosticRequest: requestId });
      perf.finish(requestId);
    } catch (error) {
      perf.finish(requestId, /cancel/i.test(String(error)) ? "cancelled" : "failed");
      throw error;
    }
    perf.count("nativeFramesCompleted");
    const head = new DataView(buf, 0, 24);
    const u = (k: number) => head.getUint32(4 * k, true);
    const hash = new DataView(buf).getBigUint64(48, true);
    const kept = !u(0) && !u(1) ? have.find((f) => f.hash === hash) : undefined;
    const trace = perf.rendered({ measurement, diagnostic: measurement === perf.measurement ? perf.frame({ ...cycle?.diagnostic, label: requestLabel, requestId }, kept ? "engine-reuse" : "native") : undefined, kind, draft: !!view.draft, inputAt: cycle?.inputAt ?? null, latestInputAt: cycle?.latestInputAt ?? null, edits: cycle?.edits ?? 0,
                                  setStart: cycle?.setStart ?? t0, setEnd: t0, r0: t0,
                                  width: kept?.width ?? u(0), height: kept?.height ?? u(1) }, buf);
    if (kept) return { ...kept, view, ms: performance.now() - t0, trace };
    const frame: Frame = {
      width: u(0), height: u(1), fullWidth: u(2), fullHeight: u(3), x: u(4), y: u(5),
      view, pixels: new Uint8ClampedArray(buf, FRAME_HEAD), hash,
      ms: performance.now() - t0, trace,
    };
    // the engine's own pixelpipe time (session_cmds.rs, render: the third
    // f32 timing, after the six u32)
    this.notePipeTime(frame, view, buf.byteLength >= FRAME_HEAD ? new DataView(buf).getFloat32(32, true) : 0);
    return frame;
  }

  // full frames shown, by view and darktable's hash, oldest first. the
  // engine's pipe cache already holds the latest one's pixels, but a 100%
  // frame on a 5K screen (41 MB) still took 150-300 ms to write, read and
  // send, and zooming back and forth brought up the busy indicator. a frame
  // from before the image changed comes back when the image does (the
  // Before view and back, undo): the engine names it by its hash instead of
  // rendering it (`have`, _render in engine/main.c)
  private frames = new Map<string, Frame>();
  private framesBytes = 0;
  // the memory budget's frame cache, in bytes, read at each frame kept
  frameBudget: () => number = () => 256 * 1048576;
  // the frame each view shows, until the image changes: shown without
  // asking the engine
  private current = new Map<string, Frame>();
  private frameKey(v: View, before: boolean) {
    return `${v.width},${v.height},${v.scale},${v.x},${v.y},${before},${this.fillPreviewHidden}`;
  }
  private keepFrame(key: string, f: Frame) {
    const at = `${key}|${f.hash}`;
    if (this.frames.has(at)) this.frames.delete(at);
    else this.framesBytes += f.pixels.byteLength;
    this.frames.set(at, f);
    // delete first so the newest frame is last, which trimFrames keeps
    this.current.delete(key);
    this.current.set(key, f);
    for (const [k, old] of this.frames) {
      if (this.framesBytes <= this.frameBudget() || old === f) break;
      this.frames.delete(k);
      this.framesBytes -= old.pixels.byteLength;
      const shown = k.slice(0, k.lastIndexOf("|"));
      if (this.current.get(shown) === old) this.current.delete(shown);
    }
  }
  // the computer is short of memory: every kept frame goes but the one
  // shown last (the one on screen); the engine names the others by their
  // hash again, or renders them, when a view comes back
  trimFrames() {
    const last = [...this.current.entries()].pop();
    this.frames.clear();
    this.current.clear();
    this.framesBytes = 0;
    if (!last) return;
    const [key, f] = last;
    this.frames.set(`${key}|${f.hash}`, f);
    this.current.set(key, f);
    this.framesBytes = f.pixels.byteLength;
  }
  // the photo is closed: none of its frames is shown again. the page may
  // hold a closed session (App's pasteUndoSession), which kept them all
  private dropFrames() {
    this.frames.clear();
    this.current.clear();
    this.framesBytes = 0;
    this.copy = this.putAside = null;
  }
  private heldFor(key: string) {
    return [...this.frames].filter(([k]) => k.startsWith(`${key}|`)).map(([, f]) => f);
  }
  // what the engine renders changed: no frame shown is known to show it.
  // the copy is put aside, for the engine to name if the image comes back
  private changed() {
    // every path that edits the photo ends here (Simple and card edits, module
    // switches, undo and redo, History jumps, paste), so the white balance note
    // is checked once the edits pause; a pump in flight is long over by then
    clearTimeout(this.wbTimer);
    if (!this.background) this.wbTimer = setTimeout(() => void this.refreshWb(), 300);
    this.current.clear();
    if (this.copy) {
      this.putAside = this.copy;
      this.copy = null;
      this.onCopy?.(null);
    }
  }

  // the whole image at the zoom's scale, rendered once the viewer is idle
  // zoomed in: a pan's windows are cut from it rather than rendered, since
  // the pipe cache holds only the window it last rendered. null when gone
  onCopy: ((f: Frame | null) => void) | null = null;
  private copy: Frame | null = null;
  // the copy from before the image last changed, until an After frame is
  // rendered anew (the image is then most likely another), or a copy is
  private putAside: Frame | null = null;
  private copyScale: number | null = null;
  private copySize = { width: 0, height: 0 };
  private needCopy = false;
  // a copy and the window it is shown in come to twice its pixels; past
  // this a large raw keeps rendering its windows
  private static COPY_PIXELS = 64e6;
  // the copy is made only when this engine would render it in about this
  // long: an edit during it waits for the module under way, and on a slow
  // machine (CPU only, a 42 MP raw: 81 s) one module took 10-30 s. a
  // photo without a copy renders its zoomed windows, as one past
  // COPY_PIXELS does. the release check sets it to Infinity
  static copyBudgetMs = 8000;
  // the same when edits run on a GPU, where the first frame's rate has the
  // kernels' loading in it and puts a copy of a second or two past 8 s; a
  // GPU slow enough to pass this one does hold up edits
  static copyBudgetGpuMs = 30_000;
  // App sets it to whether edits run on the CPU
  onCpu: () => boolean = () => true;
  // the engine's pixelpipe time per megapixel, the slowest seen for this
  // photo (a render after an edit may redo only the modules after it, and
  // underestimating brings back the long wait): of whole fitted frames, and
  // of windows at 100% or more, which measure the copy's own cost and
  // replace the fitted estimate once there is one. a fitted frame scales
  // the image down early and so costs less per megapixel: on an i7-9750H
  // without OpenCL a 3072 fit took 2.4 s/MP and the 42 MP copy 1.9 s/MP, a
  // 1500 x 1000 fit 0.46 s/MP. 0: none yet
  private fitMsPerMp = 0;
  private fullMsPerMp = 0;
  private notePipeTime(f: Frame, view: View, processMs: number) {
    if (view.draft || view.detail || !f.width || !f.height || !(processMs > 0)) return;
    const rate = processMs / ((f.width * f.height) / 1e6);
    if (view.scale === undefined) this.fitMsPerMp = Math.max(this.fitMsPerMp, rate);
    else if (view.scale >= 1) this.fullMsPerMp = Math.max(this.fullMsPerMp, rate);
  }
  // how long the engine would take for the whole image at this many
  // pixels, or null before a frame has been timed
  predictRenderMs(pixels: number): number | null {
    const rate = this.fullMsPerMp || this.fitMsPerMp;
    return rate ? (rate * pixels) / 1e6 : null;
  }

  requestCopy(scale: number, full: { w: number; h: number }) {
    if (this.viewing || this.copy?.view.scale === scale || this.copyScale === scale) return;
    const pixels = Math.floor(full.w * scale) * Math.floor(full.h * scale);
    if (pixels > Session.COPY_PIXELS) return;
    const predicted = this.predictRenderMs(pixels);
    const cpu = this.onCpu();
    if (predicted === null ? cpu : predicted > (cpu ? Session.copyBudgetMs : Session.copyBudgetGpuMs)) {
      perf.event("copy.skipped", { predicted, pixels });
      return;
    }
    this.copyScale = scale;
    // the engine trims the box to the image at that scale
    this.copySize = { width: Math.ceil(full.w * scale), height: Math.ceil(full.h * scale) };
    this.needCopy = true;
    void this.pump();
  }

  // zoomed in, the fitted view, rendered on the base pipe once the viewer is
  // idle and kept as the frame that view shows: zooming back out is then
  // instant. the main pipe keeps its cache of the window shown
  private fitView: View | null = null;
  // a fitted frame requestFit asked for is kept: the view can show it now
  onFitKept?: () => void;
  // a frame of the image as it is now is at hand for this view: showing it
  // needs no render
  hasFrame(view: View) {
    return this.current.has(this.frameKey(view, false));
  }
  requestFit(view: View) {
    if (this.viewing || this.current.has(this.frameKey(view, false))) return;
    this.fitView = view;
    void this.pump();
  }

  // the window the engine would render (_render in engine/main.c), cut
  // from the copy
  private cut(c: Frame, view: View, cycle?: Parameters<typeof perf.cached>[2]): Frame {
    const W = c.width, H = c.height;
    const w = Math.min(view.width, W), h = Math.min(view.height, H);
    const x = Math.min(Math.max(view.x ?? 0, 0), W - w), y = Math.min(Math.max(view.y ?? 0, 0), H - h);
    const pixels = new Uint8ClampedArray(4 * w * h);
    for (let r = 0; r < h; r++) {
      const from = 4 * ((y + r) * W + x);
      pixels.set(c.pixels.subarray(from, from + 4 * w), 4 * r * w);
    }
    return { width: w, height: h, fullWidth: c.fullWidth, fullHeight: c.fullHeight, x, y, view, pixels, ms: 0,
             trace: perf.cached(w, h, cycle) };
  }

  // a render on the base pipe, which an edit stops (cancel_base). one asked
  // to stop is not waited for: the cancel cannot reach a frame already on
  // its way here, some 90 ms on Windows, and the edit that stopped it would
  // sit behind that; it is dropped instead
  private async idleRender(view: View, every: boolean, use: (f: Frame) => void, have: Frame[] = []) {
    if (this.away) return;
    let wake = () => {};
    const woken = new Promise<void>((r) => { wake = r; });
    const run = { stale: false, wake, copy: every ? view.scale ?? null : null, loupe: !!view.loupe };
    this.base = run;
    this.notifyProgress();
    const fillPreviewHidden = this.fillPreviewHidden;
    const done = this.renderView(view, "base", undefined, every, have)
      .then((f) => {
        if (!run.stale && fillPreviewHidden === this.fillPreviewHidden) use(f);
        else perf.discard(f.trace, run.stale ? "base-obsolete-after-cancel" : "base-obsolete-after-fill-comparison");
      })
      .catch((e) => { if (String(e) !== "canceled") this.onError(String(e)); })
      .finally(() => {
        if (this.baseInFlight === done) this.baseInFlight = null;
        this.notifyProgress();
      });
    this.baseInFlight = done;
    const wait = perf.begin("base.wait", { copy: every });
    await Promise.race([done, woken]);
    perf.finish(wait);
    this.base = null;
  }

  // work for the shown frame, which a base in flight would hold up
  private get editPending() {
    return this.needRender || this.imagePending;
  }
  // the part of it that changes the image, rather than only the view
  private get imagePending() {
    return this.dirty.size > 0 || this.wantLook !== undefined || this.masksPending
      || this.wantLookAmount !== undefined || this.spotsPending || this.reshapeDue
      || this.liquifyDirty.size > 0 || this.advancedDirty.size > 0 || this.customHslPending
      || this.modulePending.length > 0 || this.resetModulesPending || this.instancePending.length > 0
      || this.maskStatesPending.size > 0 || this.maskResetPending.size > 0;
  }
  // a pan while the copy renders: the copy is let finish and the window cut
  // from it, since a stopped copy is never done while panning goes on. the
  // wait is the user's, so it shows the busy indicator
  private copyWait: ReturnType<typeof begin> | null = null;

  // a command run by the pump, traced under its Rust name
  private pumpTyped<T>(command: string, call: () => Promise<T>) {
    return perf.traced<T>(command, call, { blockingPump:true });
  }

  private get pumpPending() {
    return this.editPending || this.needThumb || this.needCopy || this.needWarm || this.needLoupe
      || this.fitView || this.spotsRefresh || this.baselineEnd || this.advancedStale.size
      || this.liquifyStale.size || this.instancesStale || this.maskCardsStale;
  }

  private async pump() {
    if (this.openingRenderHeld || this.backgroundFailure || this.gone) return;
    if (this.padTurn === "on") {
      const over = this.viewing || this.leaving || this.away || this.closing || this.baselineEnd
        || this.size().scale !== undefined;
      if (over || (this.imagePending && !this.baseline)) this.dropPadTurn();
      // the opening's own late settings (the camera JPEG's crop): in, then
      // the pad goes on with them
      else if (this.imagePending) this.padTurn = "due";
      else return;
    }
    this.pipeActivity++;
    this.yieldMatch();
    if (this.busy) {
      perf.event("pump.busy", { base: !!this.base, editPending: this.editPending });
      // the base can take seconds and would be stale: stopped, it is
      // rendered again once editing pauses (App.tsx, scheduleBase)
      if (this.base && !this.base.stale && this.editPending) {
        const v = this.size();
        if (!this.imagePending && !this.viewing && !v.draft && v.scale === this.base.copy) {
          this.copyWait ??= begin();
          return;
        }
        this.base.stale = true;
        this.base.wake();
        const requestIds = perf.activeRenderIds("base");
        perf.event("base.cancelRequested", { requestIds });
        traced("cancel_base", () => commands.cancelBase()).then(() => perf.event("base.cancelSignalSent", { requestIds }))
          .catch(() => perf.event("base.cancelSignalFailed", { requestIds }));
      }
      if (this.sharp && !this.sharp.sent && !this.sharp.leaving && this.imagePending) {
        this.sharp.sent = true;
        perf.event("sharp.cancelRequested");
        traced("cancel_render", () => commands.cancelRender()).catch(() => perf.event("sharp.cancelSignalFailed"));
      }
      return;
    }
    if (this.editFrame !== null) return;
    this.busy = true;
    this.pumpFailure = null;
    // the viewer's busy indicator: from now until a frame is back
    let job = begin();
    try {
      while (this.editFrame === null && !this.gone) {
        this.yieldMatch();
        if (!this.pumpPending) {
          if (this.viewing || !this.engineBefore) break;
          // Restore only after all edits have reached the engine. Recheck
          // the queue for input received while this command was running.
          await this.pumpTyped("before_view", () => commands.beforeView(false));
          this.engineBefore = false;
          this.changed();
          continue;
        }
        // before the change that ended it; a save it makes is the one due
        if (this.baselineEnd) {
          this.baselineEnd = false;
          if (this.unsaved && !this.viewing) {
            window.clearTimeout(this.saveTimer);
            this.unsaved = false;
          }
          // the baseline is over even when its save fails (_cmd_baseline_end):
          // the edits go on, and their own save tries the sidecar again
          try { await this.pumpTyped("baseline_end", () => commands.baselineEnd()); }
          catch (e) {
            if (this.dead) break;
            this.unsaved = true;
            this.saveFailed(e);
          }
          continue;
        }
        // the engine saves on quitting, but never the Before view's settings:
        // it hears of the view before they go
        if (this.viewing && !this.engineBefore) {
          await this.pumpTyped("before_view", () => commands.beforeView(true));
          this.engineBefore = true;
          this.changed();
        }
        // Capture the native state before reset controls (including framing)
        // are written; undo restores this state after its mapped values.
        if (this.resetModulesPending) {
          this.resetModulesPending = false;
          const seen = new Set<string>();
          const removal = { op: REMOVAL_OP, priority: 0 };
          for (const h of [...this.history, ...(this.touched.has(`${REMOVAL_OP}#0`) ? [removal] : [])]) {
            const priority = h.priority;
            if (priority == null) continue;
            const key = instanceKey(h);
            if (seen.has(key)) continue;
            seen.add(key);
            const legacy = ["filmicrgb", "filmic", "basecurve"].includes(h.op);
            const r = await this.pumpTyped("module_state", () =>
              commands.moduleState(h.op, priority, legacy ? false : null, true, null, null));
            this.touched.add(key);
            if (!this.modulesOpened.has(key)) this.modulesOpened.set(key, r.was);
            this.moduleStates.set(key, r.now);
            if (h.op === REMOVAL_OP) this.onRemoval?.();
          }
          this.foreign.clear();
          for (const m of modules) if (!this.skipToneMapper(m.op)) this.dirty.add(m.op);
          this.deleted.clear();
          this.changed();
          this.onModules?.();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        // a turn or a reframing goes first: masks and spots restored with
        // it (undo) are in its frame
        const framing = [...this.dirty].some((op) => FRAMING.has(op.split("#")[0]));
        if (this.dirty.has("flip") || framing) {
          const ops = [...this.dirty];
          this.dirty.clear();
          const edits = ops.map((op) => this.mappedEdit(op));
          for (const edit of edits) await this.pumpTyped("set_params", () => commands.setParams(edit));
          this.changed();
          this.rawRerun = true;
          // a drag's draft after these may come from the reduced raw
          this.aheadReduced = this.aheadReduced !== false && ops.every((op) => REDUCED_DRAG.has(op.split("#")[0]));
          // a background paste reads no shapes: a pipeless session has none to map
          if (framing && !this.pipeless) this.reshape = true;
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        const retouch = this.advancedDirty.get("retouch#0");
        const returnsToBasic = retouch && Object.entries(retouch.params).some(
          ([field, scale]) => scale === 0 && field.startsWith("shape_scale:"));
        if (this.spotsPending && !returnsToBasic) {
          const dirty = this.spotsDirty, fillDirty = [...this.fillDirty], on = !this.before;
          this.spotsDirty = false;
          this.fillDirty.clear();
          if (dirty) {
            const spots = this.spots, observed = [...this.observedSpotIds];
            this.observedSpotIds.clear();
            await this.pumpTyped("spots", () => commands.spots(spots, observed));
            if (this.advancedFields.has("retouch#0")) this.advancedStale.add("retouch#0");
          }
          // after the spots: the first fill or blur spot makes the instance
          // these are the settings of
          for (const layer of fillDirty) {
            const settings = this.layers[layer];
            if (!settings) continue;
            const { blend, opacity, ranges } = settings;
            await this.pumpTyped("spots_fill", () => commands.spotsFill(layer, blend, opacity, ranges));
          }
          // a new set of spots comes on with them; the Before view turns
          // them off after
          if (dirty || on !== this.spotsOn) await this.pumpTyped("spots_enable", () => commands.spotsEnable(on));
          this.spotsOn = on;
          this.changed();
          if (dirty && !this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if (this.wantLookAmount !== undefined && this.wantLook === undefined) {
          const amount = this.wantLookAmount;
          this.wantLookAmount = undefined;
          await this.pumpTyped("look_amount", () => commands.lookAmount(amount));
          this.changed();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if (this.masksPending) {
          const task = perf.begin("pump.task", { operation:"sendMasks", blockingPump:true });
          let sent: boolean;
          try { sent = await this.sendMasks(); } finally { perf.finish(task); }
          this.changed();
          if (sent && !this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if (this.customHslPending) {
          const dirtyKeys = [...this.customHslDirty];
          this.customHslDirty.clear();
          const bwMode = this.customHslBwDirty;
          this.customHslBwDirty = null;
          for (const key of dirtyKeys) {
            if (key === "") {
              const muted = this.peeked?.has("custom_hsl") || (!!this.before && !this.before("custom_hsl"));
              const colors = muted ? mutedColors(this.customHsl) : this.customHsl;
              const bw = this.values.bw_mode === 1;
              await this.pumpTyped("hsl_custom", () => commands.hslCustom(null, colors, bw, null, null, null));
            } else {
              const mask = this.mask(key);
              if (!mask) continue;
              // a hidden mask, and the Before view, keep the colors but send them off
              const colors = mask.hidden || this.before ? mutedColors(mask.customHsl ?? []) : (mask.customHsl ?? []);
              await this.pumpTyped("hsl_custom", () => commands.hslCustom(key, colors, null,
                mask.invert, mask.opacity ?? 100, mask.refine ?? null));
            }
          }
          if (bwMode !== null && !dirtyKeys.includes("")) {
            await this.pumpTyped("hsl_custom", () => commands.hslCustom(null, null, bwMode, null, null, null));
          }
          this.changed();
          if (!this.before && !this.peeked) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if (this.wantLook !== undefined) {
          const path = this.wantLook;
          this.wantLook = undefined;
          await this.pumpTyped("look_apply", () => commands.lookApply(path));
          this.changed();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        // instances made, deleted or moved before any state for them is sent
        if (this.instancePending.length && !this.dirty.size) {
          await this.sendInstance(this.instancePending.shift()!);
          this.changed();
          this.onModules?.();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if ((this.maskResetPending.size || this.maskStatesPending.size) && !this.dirty.size) {
          let list = await commands.instances();
          this.setInstances(list);
          const mergePlan = planMerge(this.masks, this.values, !!this.before, this.ctx);
          for (const name of this.maskResetPending) {
            const m = this.mask(name);
            const written: Record<string, Params> = {};
            for (const i of list.filter((x) => x.owner === "mask" && x.mask === name)) {
              const result = await commands.moduleState(i.op, i.priority, false, true, null, null);
              // darktable's defaults are not the sliders' neutral (Temp's module
              // takes its illuminant from them), and a slider sends only the
              // fields it changes: the rest are written here, as a new mask's are
              const map = localMaps.find((x) => x.op === maskOpKey(i));
              const params = m && map ? map.write(m.values, {}, this.ctx) : {};
              if (map) written[map.op] = params;
              await commands.setParams({ op: i.op, priority: i.priority, params, enabled: false,
                mask: name, invert: m?.invert ?? false, opacity: m?.opacity ?? 100,
                refine: m?.refine ?? null });
              const states = m?.moduleStates ?? {};
              const suffix = i.name.startsWith(name) ? i.name.slice(name.length) : "";
              states[`${i.op}${suffix}`] = result.now;
            }
            // what the states lack, for undo and copies; and a slider moved
            // since the reset, whose module this has just switched off
            this.masks = this.masks.map((x) => (x.name === name ? { ...x, moduleEdits: { ...x.moduleEdits,
              ...Object.fromEntries(Object.entries(written).map(([op, p]) => [op, { ...p, ...x.moduleEdits?.[op] }])) } } : x));
            if (m && maskHasSliders(m)) this.markLocal(name, Object.keys(written), false);
          }
          this.maskResetPending.clear();
          for (const [name, queuedStates] of this.maskStatesPending) {
            const m = this.mask(name);
            if (!m) continue;
            let states = queuedStates;
            const sourceName = this.maskStatesSource.get(name);
            const sourceMask = sourceName ? this.mask(sourceName) : undefined;
            if (sourceName && sourceMask) {
              states = {};
              for (const i of list.filter((x) => x.owner === "mask" && x.mask === sourceName)) {
                const result = await commands.moduleState(i.op, i.priority, null, null, null, null);
                const suffix = i.name.startsWith(sourceName) ? i.name.slice(sourceName.length) : "";
                const key = `${i.op}${suffix}`;
                const map = localMaps.find((x) => x.op === key);
                const mappedOn = !!(map && (map.enabled ? map.enabled(sourceMask.values)
                  : map.controls.some((id) => sourceMask.values[id] !== (localControlById.get(id)?.neutral ?? 0)))
                  && choiceOn(map, { ...this.values, ...sourceMask.values }));
                const enabled = sourceMask.disabledModules?.includes(key) ? false
                  : sourceMask.hidden ? sourceMask.moduleStates?.[key]?.enabled ?? true
                  : sourceMask.enabledModules?.includes(key) ? true
                  : map ? !!mappedOn : result.now.enabled;
                states[key] = { ...result.now, enabled };
              }
            }
            for (const [instanceKey, state] of Object.entries(states)) {
              const [op, tag] = instanceKey.split("#");
              const map = localMaps.find((x) => x.op === instanceKey);
              const explicitOn = m?.enabledModules?.includes(instanceKey) ?? false;
              const mappedOn = !!(map && (map.enabled ? map.enabled(m.values)
                : map.controls.some((id) => m.values[id] !== (localControlById.get(id)?.neutral ?? 0)))
                && choiceOn(map, { ...this.values, ...m.values }));
              const eligible = !map || explicitOn || m?.extra?.includes(instanceKey) || mappedOn;
              // a slider's module follows its sliders: the state may be from
              // before one moved, as after Reset Mask Adjustments. one the
              // user switched off is in disabledModules
              const active = (state.enabled || mappedOn) && eligible && !m?.disabledModules?.includes(instanceKey)
                && !m?.hidden && !this.before && !mergePlan.merged.get(name)?.has(instanceKey);
              let i = list.find((x) => x.owner === "mask" && x.mask === name && x.op === op
                && maskOpKey(x) === instanceKey);
              const instance = tag ? `${name}#${tag}` : name;
              if (!i) {
                await commands.setParams({ op, params: {}, enabled: active, instance, mask: name,
                  invert: m?.invert ?? false, opacity: m?.opacity ?? 100, refine: m?.refine ?? null,
                  anchored: MASK_MODULES.find((x) => x.op === instanceKey)?.anchor ?? true });
                list = await commands.instances();
                i = list.find((x) => x.owner === "mask" && x.mask === name && x.op === op
                  && maskOpKey(x) === instanceKey);
              }
              if (!i) continue;
              const restore = { ...state, enabled: active, blend: null };
              await commands.moduleState(op, i.priority, null, null, restore, null);
              await commands.setParams({ op, priority: i.priority, params: sourceName ? {} : m.moduleEdits?.[instanceKey] ?? {}, enabled: active,
                mask: name, invert: m?.invert ?? false, opacity: m?.opacity ?? 100,
                refine: m?.refine ?? null });
            }
            if (m) this.masks = this.masks.map((x) => x.name === name ? { ...x, moduleStates: states } : x);
          }
          this.maskStatesPending.clear();
          this.maskStatesSource.clear();
          this.setInstances(list = await commands.instances());
          this.instancesStale = true;
          this.maskCardsStale = true;
          this.changed();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        // after the sliders' edits, so an undo's values cannot overwrite the
        // state it restores
        if (this.modulePending.length && !this.dirty.size) {
          const { key, op, priority, req } = this.modulePending.shift()!;
          const maskInstance = this.instances.find((i) => i.op === op && i.priority === priority && i.owner === "mask");
          const restore = req.restore === "opened" ? this.modulesOpened.get(key) : req.restore;
          if (req.restore === "opened" && !restore) continue;
          const r = await this.pumpTyped("module_state", () =>
            commands.moduleState(op, priority, req.enabled ?? null, req.reset ?? null, restore ?? null, req.preset ?? null));
          if (maskInstance?.mask && (req.reset || req.restore)) {
            const m = this.mask(maskInstance.mask);
            await commands.setParams({ op, priority, params: {}, enabled: req.enabled ?? r.now.enabled,
              mask: maskInstance.mask, invert: m?.invert ?? false, opacity: m?.opacity ?? 100,
              refine: m?.refine ?? null });
            this.setInstances(await commands.instances());
            this.maskCardsStale = true;
          }
          if (maskInstance?.mask && (req.preset !== undefined || restore)) {
            const refresh = this.maskCardRefresh.get(maskInstance.mask) ?? new Set<string>();
            refresh.add(maskOpKey(maskInstance));
            this.maskCardRefresh.set(maskInstance.mask, refresh);
            this.maskCardsStale = true;
          }
          this.changed();
          if (!this.modulesOpened.has(key)) this.modulesOpened.set(key, r.was);
          this.moduleStates.set(key, r.now);
          if (op === REMOVAL_OP) this.onRemoval?.();
          // darktable relabels an instance from its preset, and an undo
          // restores the label with it
          if (req.preset !== undefined || restore) {
            this.instancesLoad = null;
            await this.loadInstances();
          }
          // an instance first set from an Advanced card is not in the
          // history read at open; its first instance is what Simple maps
          const item = this.history.find((h) => instanceKey(h) === key);
          const mapOp = item ? mapOpOf(item) : priority === 0 ? op : null;
          if (mapOp) {
            const task = perf.begin("pump.task", { operation:"reread", blockingPump:true });
            try { await this.reread(mapOp); } finally { perf.finish(task); }
          }
          if (this.advanced.has(key)) this.advancedStale.add(key);
          if (op === "liquify") this.liquifyStale.add(priority);
          this.onModules?.();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        // Advanced cards' edits: after the sliders' and module states, so an
        // undo restores whole instances first and the cards' fields last
        // A standalone primary slider can travel with its frame. Keep the
        // ordered path for restores, geometry, masks and coupled readbacks.
        const candidate = this.advancedDirty.size === 1 && !this.dirty.size
          ? this.advancedDirty.values().next().value : undefined;
        const drag = candidate?.drag && candidate.priority === 0 && candidate.enabled
          && candidate.readSliders && !this.viewing && !this.background && !this.leaving
          && !this.reshapeDue && !this.spotsRefresh && !this.liquifyDirty.size
          && ["exposure", "vignette", "graduatednd", "sharpen", "hazeremoval", "contrastntexture", "denoiseprofile"].includes(candidate.op)
          && !this.instances.some((i) => i.op === candidate.op && i.priority === 0 && i.owner === "mask")
          ? candidate : undefined;
        if (this.advancedDirty.size && !this.dirty.size && !drag) {
          const balance = this.advancedDirty.get("colorbalancergb#0");
          if (balance) this.rememberColorBalance(balance);
          const sent = [...this.advancedDirty.values()];
          this.advancedDirty.clear();
          if (returnsToBasic && this.spotsDirty) {
            // Return incoming forms to zero so Basic can edit them. Keep
            // outgoing forms there until their own Basic writes are applied.
            const outgoing: Params = {};
            for (const spot of this.spots) {
              if (!hasSource(spot) || spot.form_id == null) continue;
              const field = `shape_scale:${spot.form_id}`;
              const scale = retouch.params[field];
              if (typeof scale !== "number" || scale === 0) continue;
              outgoing[field] = scale;
              delete retouch.params[field];
            }
            if (Object.keys(outgoing).length)
              this.advancedDirty.set("retouch#0", { ...retouch, params: outgoing });
          }
          for (const { op, priority, params, enabled, readSliders } of sent) {
            const key = `${op}#${priority}`;
            const inst = this.instances.find((i) => i.op === op && i.priority === priority);
            if (inst?.owner === "mask" && inst.mask) {
              const mask = this.mask(inst.mask), maskOp = maskOpKey(inst);
              if (mask && !!mask.disabledModules?.includes(maskOp) === enabled)
                this.setMaskModuleEnabled(inst.mask, maskOp, enabled);
              const refresh = this.maskCardRefresh.get(inst.mask) ?? new Set<string>();
              refresh.add(maskOp);
              this.maskCardRefresh.set(inst.mask, refresh);
              const map = localMaps.find((m) => m.op === maskOp);
              const extra = !map || Object.keys(params).some((field) => !map.fields.includes(field));
              if (extra) {
                this.masks = this.masks.map((m) => m.name === inst.mask
                  ? { ...m, extra: [...new Set([...(m.extra ?? []), maskOp])] } : m);
                this.markLocal(inst.mask, [maskOp], false);
              }
            }
            this.draftKeep.add(op);
            const wireEnabled = inst?.owner === "mask" && inst.mask
              ? enabled && !this.mask(inst.mask)?.hidden && !this.before : enabled;
            await this.pumpTyped("set_params", () => commands.setParams({ op, priority, params, enabled: wireEnabled }));
            if (op === "retouch" && priority === 0 &&
                Object.keys(params).some((field) => field.startsWith("shape_scale:"))) this.spotsRefresh = true;
            // Simple's sliders on the same instance read it again
            if (priority === 0 && boundFields()[op]) await this.reread(op, readSliders);
            // a lens pick also sets the lens method and geometry, which the card reads back
            if ("lens_pick" in params) this.advancedStale.add(key);
            // an acquire or a cleared count changes the cluster arrays the previews draw
            if ("cm_source" in params || "cm_target" in params) this.advancedStale.add(key);
            // white balance's temperature and tint set the coefficients, and
            // an edit of the coefficients moves them
            if (op === "temperature") this.advancedStale.add(key);
            // and color calibration can take its illuminant from them, which
            // Temp and Tint show
            if (op === "temperature") await this.reread("channelmixerrgb");
            if (inst?.owner === "mask") this.maskCardsStale = true;
          }
          this.changed();
          // an Advanced card's drag of an early-stage module may draw from the reduced raw too
          this.aheadReduced = this.aheadReduced !== false && sent.every(({ op }) => REDUCED_DRAG.has(op));
          this.onModules?.();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if (this.liquifyDirty.size && !this.dirty.size) {
          const sent = [...this.liquifyDirty.values()];
          this.liquifyDirty.clear();
          for (const { priority, paths, enabled } of sent) {
            this.draftKeep.add("liquify");
            const reply = await this.pumpTyped("liquify_set", () => commands.liquifySet(priority, paths, enabled));
            if (!this.liquifyDirty.has(priority)) {
              this.liquify.set(priority, reply);
              const key = `liquify#${priority}`;
              const card = this.advanced.get(key);
              if (card) this.advanced.set(key, { ...card, enabled: reply.enabled });
            }
          }
          this.changed();
          this.onModules?.();
          if (!this.before) this.markUnsaved();
          this.needRender = true;
          continue;
        }
        if ((this.advancedStale.size || this.liquifyStale.size || this.instancesStale || this.maskCardsStale)
            && !this.dirty.size && !this.advancedDirty.size && !this.liquifyDirty.size) {
          if (this.instancesStale) {
            this.instancesStale = false;
            this.instancesLoad = null;
            await this.loadInstances();
            await this.loadNewCards();
          }
          if (this.maskCardsStale) {
            this.maskCardsStale = false;
            await this.loadMasks();
            this.onShapes?.();
            for (const [name, ops] of this.maskCardRefresh) this.markLocal(name, [...ops], false);
            this.maskCardRefresh.clear();
          }
          const keys = [...this.advancedStale];
          this.advancedStale.clear();
          for (const key of keys) {
            const card = this.advanced.get(key), fields = this.advancedFields.get(key);
            if (card && fields) await this.loadAdvanced(card.op, card.priority, fields);
          }
          const liqPriorities = [...this.liquifyStale];
          this.liquifyStale.clear();
          for (const p of liqPriorities) await this.loadLiquify(p);
          this.onModules?.();
          continue;
        }
        if (this.spotsRefresh) {
          const spots = this.spots;
          this.spotsRefresh = false;
          const reply = await this.pumpTyped("spots", () => commands.spots(null, null));
          if (spots === this.spots) {
            this.spots = orderSpots(reply.spots);
            const membershipChanged = spots.length !== this.spots.length ||
              spots.some((spot, i) => spot.form_id !== this.spots[i].form_id);
            this.onShapes?.(membershipChanged);
          } else {
            this.spotsRefresh = true;
          }
          continue;
        }
        if (this.reshapeDue && !this.dirty.size) {
          this.reshape = false;
          const task = perf.begin("pump.task", { operation:"loadMasks", blockingPump:true });
          try { await this.loadMasks(); } finally { perf.finish(task); }
          this.readSpots(await this.pumpTyped("spots", () => commands.spots(null, null)));
          for (const priority of this.liquify.keys()) await this.loadLiquify(priority);
          this.onShapes?.();
          this.onModules?.();
          continue;
        }
        if (!this.dirty.size && !this.needRender && this.needLoupe) {
          this.needLoupe = false;
          const view = this.before ? null : this.detailView();
          if (view) {
            end(job);
            await this.idleRender({ ...view, detail: true, loupe: true }, true, (f) => {
              const now = this.detailView();
              if (!this.before && now && this.frameKey(now, false) === this.frameKey(view, false)) this.onFrame(f);
            });
            job = begin();
          }
          continue;
        }
        if (!this.dirty.size && !this.needRender && this.needWarm) {
          this.needWarm = false;
          const asked = this.draftSize();
          const view = asked && this.draftView(asked, []);
          // once per drag size: the photo's first frames come before the
          // window's layout settles (1635x1188, then 1635x1030), and a drag
          // at another size than the one warmed starts from the raw again
          // (1.1 s on an i7-9750H)
          const key = view && this.frameKey(view, false);
          if (view && key !== this.warmedKey) {
            const warm = await this.renderView(view, "view", undefined, false, [], [], true);
            this.warmedKey = key!;
            perf.event("frame.notPresented", { ...warm.trace?.diagnostic, reason:"warmup-only" });
          }
          continue;
        }
        // the fitted frame before the base: editing on the CPU it is the
        // sharp frame after a quick one (App's quickFit), which the user
        // looks at; the base only lies under it
        if (!this.dirty.size && !this.needRender && this.fitView) {
          const view = this.fitView, key = this.frameKey(view, false);
          this.fitView = null;
          if (this.viewing || this.current.has(key)) continue;
          end(job);
          let kept: Frame | null = null;
          await this.idleRender(view, true, (f) => {
            if (!this.viewing && !this.current.has(key)) { this.keepFrame(key, f); kept = f; }
          }, this.heldFor(key));
          job = begin();
          if (kept) {
            // the whole image in a box at least the base's: it is the base
            // too, which would render the same pixels again (3072 px both,
            // 6.5 s on an i7-9750H)
            const box = this.thumbSize();
            if (this.needThumb && view.width >= box.width && view.height >= box.height) {
              this.needThumb = false;
              this.onThumb?.(kept);
            }
            this.onFitKept?.();
          }
          continue;
        }
        if (!this.dirty.size && !this.needRender && this.needThumb) {
          this.needThumb = false;
          await this.idleRender(this.thumbSize(), false, (thumb) => this.onThumb?.(thumb));
          continue;
        }
        if (!this.dirty.size && !this.needRender && this.needCopy) {
          this.needCopy = false;
          const scale = this.copyScale!;
          // nothing on screen waits for it: it takes seconds, and the busy
          // indicator would come up for each
          end(job);
          const aside = this.putAside?.view.scale === scale ? [this.putAside] : [];
          await this.idleRender({ ...this.copySize, scale, x: 0, y: 0 }, true, (f) => {
            if (this.viewing) return;
            this.putAside = null;
            this.copy = f;
            this.onCopy?.(f);
          }, aside);
          this.copyScale = null;
          if (this.copyWait) end(this.copyWait);
          this.copyWait = null;
          job = begin();
          continue;
        }
        if (this.padTurn === "due" && (drag || this.viewing || this.background || this.leaving || this.closing
            || this.size().draft || this.size().scale !== undefined || this.values.aidn_on === 1
            || !this.padFirst(this.wasEdited))) this.dropPadTurn();
        if (this.padTurn === "due") {
          const first = [...this.dirty];
          this.dirty.clear();
          this.aheadReduced = null;
          const settings = first.map((op) => {
            this.draftKeep.add(op.split("#")[0]);
            this.staleAdvanced(op);
            return this.mappedEdit(op);
          });
          // the frame after shows a quick one first, as if they came with it
          if (first.some((op) => RAW_STAGE.has(op.split("#")[0]))) this.rawRerun = true;
          for (const edit of settings) await this.pumpTyped("set_params", () => commands.setParams(edit));
          if (first.length) { this.changed(); this.markUnsaved(); }
          this.needRender = true;
          // ended while they went in (a zoom): the frame is wanted now
          if (this.padTurn !== "due") continue;
          // more came meanwhile: the opening's goes in the same way, the user's ends the turn
          if (this.imagePending || this.baselineEnd || this.viewing || this.leaving || this.closing) {
            if (!this.baseline) this.dropPadTurn();
            continue;
          }
          this.beginPadTurn();
          break;
        }
        const ops = drag ? [drag.op] : [...this.dirty];
        if (drag) this.advancedDirty.delete(instanceKey(drag));
        this.dirty.clear();
        const cycle = perf.cycle();
        // sent with the render rather than one call each: on Linux a call
        // took 20 ms or more while the page drew (FINDINGS, "KDE on AMD")
        const edits = ops.map((op) => {
          this.draftKeep.add(op.split("#")[0]);
          if (drag) return { op, priority: drag.priority, params: drag.params, enabled: drag.enabled };
          this.staleAdvanced(op);
          return this.mappedEdit(op);
        });
        if (ops.length) this.changed();
        // the Before view and a peek are only for looking: nothing of it reaches the sidecar
        if (ops.length && !this.viewing) this.markUnsaved();
        this.needRender = false;
        // taken here, so a render that takes another branch leaves none behind
        const ahead = this.aheadReduced;
        this.aheadReduced = null;
        // Batch edits use the same module maps and mask transport, without
        // rendering previews for photos that are not on screen. An active
        // opaque ⌥-drag mask overlay covers the photo, so edits still reach
        // the engine immediately for mask_map without rendering hidden frames.
        if (this.background || this.leaving || this.away || this.maskPreview) {
          for (const edit of edits) await this.pumpTyped("set_params", () => commands.setParams(edit));
          if (this.maskPreview) this.maskPreviewDirty = true;
          continue;
        }
        // what the render shows is settled by now, whatever changes during it
        const before = !!this.before;
        const requestedView = this.size();
        const requestedKey = this.frameKey(requestedView, before);
        const view = this.draftView(requestedView, ops), key = this.frameKey(view, before);
        perf.event("preview.selected", { requested:{...requestedView}, selected:{...view}, controls:ops });
        const kept = view.draft || edits.length ? undefined : this.current.get(key);
        if (kept) {
          this.keepFrame(key, kept);
          this.onFrame({ ...kept, before, trace: perf.cached(kept.width, kept.height, cycle) });
        } else if (!view.draft && !edits.length && !before && this.copy && view.scale === this.copy.view.scale) {
          const reused = this.cut(this.copy, view, cycle);
          this.onFrame({ ...reused, before });
        } else {
          const have = view.draft ? [] : this.heldFor(key);
          if (drag) this.dragReadbackIds = new Set(mapsFor(drag.op).flatMap(m => m.controls));
          let f: Frame;
          let sent = edits, quickShown = false;
          // geometry's own writes went ahead of the render (rawRerun)
          const rawEdit = this.rawRerun || ops.some((op) => RAW_STAGE.has(op.split("#")[0]));
          this.rawRerun = false;
          // a drag of such a module asks for the reduced raw (session_drag_ready)
          const reduced = !!view.draft && (ops.length > 0 || ahead !== null) && ahead !== false
            && ops.every((op) => REDUCED_DRAG.has(op.split("#")[0]));
          // the drag pipe now holds the reduced raw: the idle warm-up fills it
          // with the full raw again for the next other drag, whose first move
          // would otherwise demosaic all of it (1 s for 61 MP on an i7-9750H)
          if (reduced) this.warmedKey = "";
          if (rawEdit) this.rawUnsharp = true;
          if (rawEdit && !view.draft && !drag && !before && view.scale === undefined && this.raw && this.values.capture) {
            // the engine declines the quick frame when it would come from the
            // full raw (a RAW under 6144 px, raw overexposure marks): it would
            // take as long as the sharp one and only delay it. the edits are
            // in the engine either way (session_cmds.rs, render)
            const quick = await this.renderView({ width: view.width, height: view.height, draft: true }, "edit", cycle,
                                                false, [], edits, false, false, true)
              .catch((error) => { if (/no reduced raw/.test(String(error))) return null; throw error; });
            sent = [];
            // a quick frame drawn puts the drag pipe on the reduced raw too
            if (quick) this.warmedKey = "";
            if (this.away) { progress(job); continue; }
            // a turn or reframing waiting moves what overlays, masks and
            // spots are drawn in: this frame would show the old one under them
            const sameView = () => {
              const now = this.size();
              return requestedKey === this.frameKey(now, !!this.before) && !now.draft && !this.reshapeDue
                && ![...this.dirty].some((op) => op === "flip" || FRAMING.has(op.split("#")[0]));
            };
            // shown while the view is the one it was drawn for, even when a
            // newer edit waits: steps made faster than a quick frame (arrow
            // keys on a slider) still show each one that is drawn
            if (quick && sameView()) { this.onFrame({ ...quick, before }); quickShown = true; }
            // another edit, or the view changed: that one's quick frame comes
            // next, and this sharp one is not wanted. asked again: showing the
            // quick one can make a zoom that waited for it
            if (this.dirty.size || !sameView()) {
              this.needRender = true;
              // the sharp frame was not rendered: the next one, whatever its
              // edit, shows a quick frame first
              this.rawRerun = true;
              progress(job);
              continue;
            }
          }
          // the quick frame is on screen and the edit is in the engine: a
          // newer edit may stop this one (cancel_render)
          const cancelable = quickShown || (this.rawUnsharp && !view.draft && !drag && !before
            && view.scale === undefined && this.raw && !!this.values.capture);
          // and any settled frame is stopped once its photo is left (stopSharp)
          const stoppable = cancelable || (!view.draft && !drag);
          if (stoppable) this.sharp = { sent: false, leaving: !cancelable };
          try {
            f = await this.renderView(view, ops.length ? "edit" : "view", cycle, false, have, sent, undefined, stoppable,
                                      false, reduced);
          } catch (error) {
            // stopped for a newer edit, which renders next with its own
            // quick frame; the photo keeps this edit's quick frame meanwhile
            // the app rejects with the engine's text, the Node harness with an Error of it
            if (stoppable && String(error).replace(/^Error: /, "") === "canceled" && !this.gone) {
              perf.count("nativeFramesDiscarded");
              // none for a photo being left; one that stays open after all
              // is rendered again (App's restoreViewer, closeNow)
              this.needRender = !this.away;
              // demosaic's output went with the stop, so even an edit after
              // it renders the sharp frame again: a quick frame first, and
              // stoppable in turn
              this.rawRerun = true;
              progress(job);
              continue;
            }
            // The engine may have committed the settings before the frame failed.
            if (drag && !this.gone) await this.reread(drag.op).catch(() => {});
            throw error;
          } finally {
            if (stoppable) this.sharp = null;
          }
          if (!view.draft) { this.keepFrame(key, f); this.rawUnsharp = false; }
          else this.draftTimed(f, edits.length);
          if (!before && !have.some((h) => h.hash === f.hash)) this.putAside = null;
          const now = this.size();
          // during a drag of ashift/lens (FRAMING), newer pointer moves are
          // almost always already queued in this.dirty; discarding draft frames
          // for them would freeze continuous drags
          const stale = requestedKey !== this.frameKey(now, !!this.before)
            || !!requestedView.draft !== !!now.draft
            || this.reshapeDue
            || [...this.dirty].some((op) => op === "flip" || (!view.draft && FRAMING.has(op.split("#")[0])));
          if (stale) {
            perf.count("nativeFramesDiscarded");
            perf.event("frame.discarded", { ...f.trace?.diagnostic, viewportChanged: requestedKey !== this.frameKey(now, !!this.before), draftChanged: !!requestedView.draft !== !!now.draft, reshape: this.reshapeDue });
            // the photo still waits for this edit: render it again for the
            // view as it is now. a click on a slider's track let go while
            // its draft rendered, and the draft, no longer wanted once the
            // drag was over, was dropped with nothing asking for the final
            // frame, so the photo kept its old look until the next input
            this.needRender = true;
          }
          if (!stale) this.onFrame({ ...f, before });
        }
        if (drag) {
          // The next drag reads back both edits unless a Basic write or
          // Before needs the mapped siblings first.
          if (!this.gone && (this.dirty.has(drag.op) || !this.advancedDirty.has(instanceKey(drag)))) {
            await this.reread(drag.op);
            this.onModules?.();
          }
          this.dragReadbackIds = null;
        }
        progress(job);
      }
    } catch (e) {
      if (this.background) this.backgroundFailure = String(e);
      this.pumpFailure = String(e);
      this.sendError = { error: String(e) };
      this.onError(String(e));
    } finally {
      this.dragReadbackIds = null;
      this.busy = false;
      this.notifyProgress();
      end(job);
    }
  }

  private scheduleSave() {
    if (this.background || this.gone) return; // the batch explicitly saves/checks each target
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      // the engine holds the Before view's settings; save once it is gone
      if (this.viewing) { this.scheduleSave(); return; }
      void this.saveNow(true).catch((e) => this.saveFailed(e));
    }, 600);
  }

  private saveFailed(e: unknown) {
    if (this.onSaveError) this.onSaveError(String(e)); else this.onError(String(e));
  }

  // the save under way, if any
  private saving: Promise<void> | null = null;

  // every save of the session. an edit is unsaved until its save has
  // succeeded: the mark goes first, so an edit made meanwhile sets it again,
  // and comes back when the save fails. the next edit or the close then saves
  // again. one runs at a time: Rust's engine lock keeps no order, so a second
  // request, or the next photo's open, could overtake it
  // `due`: only what is still unsaved, for the autosave, which may have waited
  // here while the close saved, and would save the next photo
  private async saveNow(due = false) {
    while (this.saving) await this.saving.catch(() => {});
    if (this.gone || (due && !this.unsaved)) return;
    window.clearTimeout(this.saveTimer);
    this.unsaved = false;
    const run = (async () => {
      let r;
      try { r = await traced("save", () => commands.save()); }
      catch (e) { if (!this.dead) this.unsaved = true; throw e; }
      this.onSaved?.(r.edited);
    })();
    this.saving = run;
    try { await run; } finally { this.saving = null; }
  }

  // everything sent, and no save or direct edit under way
  private async settledAndSaved() {
    for (;;) {
      await this.settled();
      if (this.saving) await this.saving.catch(() => {});
      else if (this.directs && !this.gone) await this.waitForProgress();
      else return;
    }
  }

  // darktable's compress history stack: the edit saved now, which compresses
  // what is stored, and that history read back to stand for the opened one
  compressHistory() { return this.direct(() => this.compressHistoryNow()); }
  private async compressHistoryNow() {
    if (this.before) this.showBefore(null);
    this.peek(null);
    await this.settled();
    await this.saveNow();
    this.history = await traced("history", () => commands.history(true));
    // nothing is left to undo, and a deleted instance is gone from it
    this.moduleStates.clear();
    this.modulesOpened.clear();
    this.deleted.clear();
    this.touched.clear();
    return this.history;
  }

  get abandoned() { return this.dead; }
  // the photo is being left, or has been: its frames say nothing of the next
  get left() { return this.leaving || this.gone; }

  // the engine restarted: this session's photo is not open in the new one,
  // so nothing more is sent for it, and closing it asks the engine nothing.
  // what was not yet saved is lost
  abandon() {
    this.dead = true;
    this.dropPadTurn();
    this.notifyProgress();
    clearTimeout(this.warmTimer);
    window.clearTimeout(this.saveTimer);
    clearTimeout(this.wbTimer);
    this.unsaved = false;
  }

  async saveForPreview() {
    if (this.gone) return;
    if (!this.unsaved && !this.saving && !this.dirty.size && !this.modulePending.length && !this.liquifyDirty.size) return;
    this.flushEdits();
    await this.settledAndSaved();
    if (this.before || this.viewing || !this.unsaved) return;
    await this.saveNow();
  }

  // a History snapshot copies the stored edit, so everything goes there first: a new photo's defaults too, which
  // stay its unedited baseline (no endBaseline())
  async saveForSnapshot() {
    this.flushEdits();
    await this.settledAndSaved();
    if (this.gone || this.viewing) throw Error("the photo is showing another view");
    if (!this.unsaved && !this.baseline) return;
    await this.saveNow();
  }

  // the edit saved, the photo left open; without `confirm` only when unsaved
  flush(confirm = true) { return this.finish(confirm); }

  // final once it succeeds: this session sends the engine nothing more
  // one at a time: a second caller gets the first one's outcome
  private closeRun: Promise<void> | null = null;
  close(confirmSave = false): Promise<void> {
    if (this.gone) return Promise.resolve();
    return this.closeRun ??= this.closeNow(confirmSave).finally(() => { this.closeRun = null; });
  }

  private async closeNow(confirmSave: boolean) {
    clearTimeout(this.warmTimer);
    clearTimeout(this.settleTimer);
    const epoch = this.readoutEpoch;
    this.leaving = true;
    this.stopSharp();
    // a base or copy of the photo being left would hold the engine from
    // the save and the next photo's open, and one asked for and not yet
    // begun would start during the save
    if (!this.stopBase() && this.matching) commands.cancelBase().catch(() => {});
    this.needWarm = this.needLoupe = this.needThumb = false;
    this.needCopy = false;
    this.copyScale = null;
    this.fitView = null;
    this.readoutEpoch = () => null;
    try {
      await this.finish(confirmSave, true);
    } catch (e) {
      // not saved: the photo stays open, and in use
      this.leaving = this.away = false;
      this.readoutEpoch = epoch;
      if (!this.dead) this.requestRender();
      throw e;
    }
    this.dropFrames();
  }

  private async finish(confirmSave: boolean, last = false) {
    this.requestRender();
    if (this.before) this.showBefore(null);
    this.peek(null);
    // a module switched off only to look at the photo (the crop, under the
    // crop tool) is saved as the edit has it
    for (const op of this.bypassed) this.dirty.add(op);
    if (this.bypassed.size) { this.bypassed.clear(); void this.pump(); }
    for (;;) {
      await this.settledAndSaved();
      if (this.dead) {
        if (confirmSave) throw Error("the engine restarted before the photo was saved");
        return;
      }
      if (this.over) return;
      // closed in the same tick as this check, so nothing slips in between
      if (last && !this.idle) continue;
      // Rename needs a save acknowledgment even if the autosave already ran.
      if (!this.unsaved && !confirmSave) {
        this.over = last;
        return;
      }
      await this.saveNow();
      confirmSave = false;
    }
  }
}
