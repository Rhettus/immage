// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Edit In: what darktable does not do is handed to another application (DxO
// PureRAW, Macro Studio's focus stacking), and the file it
// writes comes back to be edited, as with Lightroom's plug-ins. a kind says
// what an application takes and gives back; a plugin is one the user set up
// in Preferences, with its application and choices
import { commands, type PluginConfig as StoredPlugin, type PluginApp, type PluginReturn, type HeliconMode } from "./commands";
import type { Values } from "./manifest";
import { fileKind, type ImageEntry } from "./library";
import { settings } from "./settings";
import { IS_MAC } from "./keys";
import { t } from "./i18n";
import { heliconStrategy, photoCraftStrategy } from "./editInChoice";

const IS_WINDOWS = navigator.userAgent.includes("Windows");

export type PluginKind = {
  id: string;
  label: string;
  accepts: "raw" | "any";
  minPhotos: number;
  maxPhotos?: number;
  sendDefault: "original" | "tiff";
  // what comes back from raws is a demosaiced raw, a linear DNG, and starts
  // with a raw's new-photo defaults, as a panorama does
  linearDng?: boolean;
  // settings a returned file starts with, the first time it is opened
  onReturn: { id: string; label: string; hint: string; values: Values; default: boolean }[];
  // what Preferences says about using it
  note: string;
} & (
  | { handoff: "pureraw"; subfolders: string[] }
  | { handoff: "macrostudio" }
  | { handoff: "photocraft" }
  | { handoff: "helicon" }
);

const kinds: PluginKind[] = [
  {
    id: "custom",
    label: "Custom program",
    accepts: "raw",
    minPhotos: 1,
    sendDefault: "original",
    handoff: "pureraw",
    subfolders: ["DxO", ""],
    onReturn: [],
    note: "",
  },
  {
    id: "dxo-pureraw",
    label: "DxO PureRAW",
    accepts: "raw",
    minPhotos: 1,
    sendDefault: "original",
    handoff: "pureraw",
    // PureRAW names its DNG after the raw with a suffix of the user's
    // choosing, in a "DxO" folder beside it unless told otherwise
    subfolders: ["DxO", ""],
    onReturn: [
      { id: "lens", label: "Turn off lens corrections", hint: "PureRAW has corrected the lens already",
        values: { lens_profile: 0, lens_ca: 0 }, default: true },
      { id: "noise", label: "Turn off noise reduction", hint: "PureRAW has removed the noise already",
        values: { nr_luminance: 0, nr_color: 0 }, default: true },
      { id: "sharpen", label: "Turn off sharpening", hint: "if PureRAW's lens sharpness was on",
        values: { sharp_amount: 0, usm_amount: 0, capture: 0 }, default: false },
    ],
    note: "set PureRAW to save DNG files. Immage waits while PureRAW works, and opens each DNG as it is saved",
  },
  {
    id: "macro-studio",
    label: "Macro Studio",
    accepts: "any",
    minPhotos: 2,
    sendDefault: "original",
    handoff: "macrostudio",
    linearDng: true,
    onReturn: [],
    note: "select a focus bracket. Each stack opens in Macro Studio to check and retouch, and comes back here when it is saved there, as a DNG for the most latitude",
  },
  {
    id: "helicon-focus",
    label: "Helicon Focus",
    accepts: "any",
    minPhotos: 2,
    sendDefault: "original",
    handoff: "helicon",
    linearDng: true,
    onReturn: [],
    note: "Choose how to stack a focus bracket in Edit In.",
  },
  {
    id: "photocraft",
    label: "PhotoCraft",
    accepts: "any",
    minPhotos: 1,
    sendDefault: "tiff",
    handoff: "photocraft",
    onReturn: [],
    note: "Each selected photo opens as a 16-bit ProPhoto RGB layer in a TIFF or PSB beside the first photo.",
  },
];

export const KINDS = kinds.filter((kind) => kind.handoff !== "helicon" || IS_MAC || IS_WINDOWS);

export const kindOf = (id: string) => KINDS.find((k) => k.id === id);

// the generated type marks every field optional, as plugins.rs reads a
// missing one as empty. Macro Studio uses defaultAction instead of send.
export type PluginConfig = Required<Omit<StoredPlugin, "send" | "look" | "strategy" | "defaultAction" | "autoDng" | "tiffWhere" | "rawCopy" | "hiddenModes" | "editFormat" | "editMulti" | "saveBack">> &
  Pick<StoredPlugin, "autoDng" | "tiffWhere" | "rawCopy" | "hiddenModes" | "editFormat" | "editMulti" | "saveBack"> & {
  send?: "original" | "tiff";
  strategy?: StoredPlugin["strategy"];
  defaultAction?: StoredPlugin["defaultAction"];
  look?: "" | "natural" | "enhanced";  // Macro Studio's Look; "" for its own default
};
export const customStrategies = ["raster", "raw", "stacker", "generic"] as const;
export type CustomStrategy = typeof customStrategies[number];
export const customStrategy = (cfg: PluginConfig): CustomStrategy =>
  customStrategies.find(strategy => strategy === cfg.strategy) ?? "raw";

export const pluginHandoff = (cfg: PluginConfig | undefined) => {
  if (cfg?.kind !== "custom") return cfg && kindOf(cfg.kind)?.handoff;
  const strategy = customStrategy(cfg);
  return strategy === "stacker" ? "helicon" : strategy === "raw" ? "pureraw" : "photocraft";
};

export const resetCustomStrategy = (cfg: PluginConfig, strategy: CustomStrategy): PluginConfig => ({
  id: cfg.id, kind: cfg.kind, name: cfg.name, app: cfg.app, outputDir: "", onReturn: {},
  strategy, defaultAction: "ask",
  ...(strategy === "raw" ? { rawCopy: false } : strategy === "stacker" ? { autoDng: false, tiffWhere: "beside" }
    : { editFormat: strategy === "raster" ? "16tiff" : "original", editMulti: "each", saveBack: false }),
});

const whole = (list: StoredPlugin[]) => (list as PluginConfig[]).filter(p => kindOf(p.kind));

const LEGACY_KEY = "immage.plugins";
function legacyPlugins(): PluginConfig[] | null {
  try {
    const v = JSON.parse(settings.get(LEGACY_KEY) ?? "null");
    return Array.isArray(v) ? v.filter((p) => p && kindOf(p.kind)) : null;
  } catch { return null; }
}
// the first start after plugins moved to Rust hands over what localStorage
// held; Rust takes it only when it has no plugins.json yet, and it is
// dropped here once that is answered
export async function loadPlugins(fallback: PluginConfig[] = []): Promise<PluginConfig[]> {
  try {
    const list = whole(await commands.pluginConfig(legacyPlugins()));
    try { settings.remove(LEGACY_KEY); } catch { /* not kept */ }
    return list;
  } catch { return fallback; }
}
let pluginWrites: Promise<PluginConfig[] | null> = Promise.resolve(null);
export const storePlugins = (list: PluginConfig[]) =>
  pluginWrites = pluginWrites.then(() => commands.pluginConfigSave(list)).then(whole).catch(() => null);
export const pendingPluginWrite = () => pluginWrites;
export const addPlugin = (plugin: PluginConfig) =>
  pluginWrites = pluginWrites.then(() => commands.pluginAddApp(plugin)).then(whole).catch(() => null);
export const choosePluginApp = (id: string) =>
  pluginWrites = pluginWrites.then(() => commands.pluginChooseApp(id)).then((l) => l && whole(l)).catch(() => null);

export function newPlugin(kind: PluginKind, app: string): PluginConfig {
  const custom = kind.id === "custom";
  const cfg: PluginConfig = {
    id: `${kind.id}:${custom ? crypto.randomUUID() : Date.now().toString(36)}`,
    kind: kind.id, name: custom ? appName(app) : kind.label, app,
    send: kind.handoff === "macrostudio" ? undefined : kind.sendDefault, outputDir: "",
    ...(kind.handoff === "macrostudio" && { defaultAction: "raw", look: "natural" }),
    ...(kind.handoff === "photocraft" && { strategy: photoCraftStrategy }),
    ...(kind.handoff === "helicon" && { strategy: heliconStrategy, defaultAction: "ask" }),
    onReturn: Object.fromEntries(kind.onReturn.map((o) => [o.id, o.default])),
  };
  return custom ? resetCustomStrategy(cfg, "raw") : cfg;
}

export const appName = (path: string) => path.split(/[\\/]/).pop()?.replace(/\.(app|exe|appimage)$/i, "") ?? path;

export const isZereneStacker = (path: string) => /^(zerene[ -]?stacker|zerenstk)$/i.test(appName(path).replace(/\.bsh$/i, ""));

export type PluginCandidate = { kind?: PluginKind; path: string };

export function candidateName({ kind, path }: PluginCandidate) {
  const name = appName(path);
  if (!kind) return isZereneStacker(path) ? "Zerene Stacker" : name;
  const parent = path.split(/[\\/]/).at(-2);
  if (IS_WINDOWS && parent?.toLowerCase().startsWith(kind.label.toLowerCase())) return parent;
  return ["heliconfocus", "macrostudio", "photocraft"].includes(name.toLowerCase()) ? kind.label : name;
}

export function suggestCustomStrategy(path: string): CustomStrategy | undefined {
  if (isZereneStacker(path)) return "stacker";
  const name = appName(path);
  if (/^(affinity(?: photo)?|(?:adobe )?photoshop|gimp)(?:[ ._-]|$)/i.test(name)) return "raster";
  if (/^capture one(?:[ ._-]|$)/i.test(name)) return "generic";
}

const candidate = ({ kind, path }: PluginApp): PluginCandidate => ({ path, kind: kind ? kindOf(kind) : undefined });

export async function discoverPluginApps(): Promise<PluginCandidate[]> {
  return (await commands.pluginFindApps()).map(candidate);
}

export async function pickPluginApp() {
  const app = await commands.pluginPickApp();
  return app ? candidate(app) : undefined;
}

export type EditInAction = { cfg: PluginConfig; mode?: HeliconMode };

export function unfit({ cfg }: EditInAction, targets: ImageEntry[]): string | null {
  const kind = kindOf(cfg.kind);
  if (!kind) return "unknown plugin";
  if (!cfg.app) return "choose its application in Preferences";
  const local = targets.filter((t) => !t.remote || t.remote.localPath);
  if (local.length < targets.length) return "only photos on this computer";
  if (!targets.length) return "no photo";
  if (cfg.kind === "custom" && customStrategy(cfg) !== "raw") {
    return customStrategy(cfg) === "stacker" && targets.length < 2 ? t("plugins.macro.minimum") : null;
  }
  if (kind.accepts === "raw" && targets.some((t) => fileKind(t.filename) !== "RAW")) return t("plugins.pureraw.rawOnly");
  if (kind.handoff !== "helicon" && targets.length < kind.minPhotos) {
    return kind.handoff === "macrostudio" ? t("plugins.macro.minimum") : `select at least ${kind.minPhotos} photos`;
  }
  if (kind.maxPhotos && targets.length > kind.maxPhotos) return `at most ${kind.maxPhotos} photos`;
  return null;
}

// what a returned file starts with: the ticked settings, or the kind's
// defaults once its plugin has been removed
export function returnValues(kindId: string, cfg: PluginConfig | undefined): { values: Values; labels: string[] } {
  const kind = kindOf(kindId);
  const values: Values = {};
  const labels: string[] = [];
  for (const o of kind?.onReturn ?? []) {
    if (cfg ? cfg.onReturn[o.id] : o.default) {
      Object.assign(values, o.values);
      labels.push(o.label.replace(/^Turn off /, ""));
    }
  }
  return { values, labels };
}

// a file taken back, with its original (plugins.rs, Return)
export type { PluginReturn };
export const loadReturns = () => commands.pluginReturns().catch(() => [] as PluginReturn[]);
