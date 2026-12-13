// SPDX-License-Identifier: GPL-3.0-or-later

import type { HeliconMode, PhotoCraftEdit, PhotoCraftPreflight, PluginConfig } from "./commands";
import { formatNumber, t } from "./i18n";

export const photoCraftStrategy = "raster";
export const photoCraftModes = [
  { value: "copy-with-adjustments", label: "dialogs.editIn.adjusted", description: "dialogs.editIn.adjusted.desc" },
  { value: "copy", label: "dialogs.editIn.copy", description: "dialogs.editIn.copy.desc" },
  { value: "original", label: "dialogs.editIn.original", description: "dialogs.editIn.original.desc" },
] as const;

export const editorFormats = ["original", "16tiff", "8tiff", "psd"] as const;
type EditorOptions = Pick<PluginConfig, "strategy" | "editFormat" | "editMulti" | "saveBack">;

export function editorFormat(prefs: EditorOptions) {
  const raster = prefs.strategy === "raster";
  return editorFormats.find(format => format === prefs.editFormat && (format !== "original" || !raster))
    ?? (raster ? "16tiff" : "original");
}

export function editorModes(prefs: EditorOptions) {
  return photoCraftModes.filter(({ value }) =>
    (value !== "copy-with-adjustments" || editorFormat(prefs) !== "original")
    && (value !== "original" || prefs.saveBack === true));
}

export function offeredModes<Mode>(modes: readonly Mode[], hidden: PluginConfig["hiddenModes"],
  value: (mode: Mode) => string,
): Mode[] {
  const offered = modes.filter(mode => !hidden?.includes(value(mode)));
  return offered.length ? offered : modes.slice(0, 1);
}

type ChooserMode<Mode> = { value: Mode; label: string; description: string; reason?: string; hideReason?: boolean; tag?: string };
type ChooserBanner = { text: string; title?: string; emphasis?: string; kind?: "refusal" | "info" | "block" };
type ChooserChip = { label: string; warning?: boolean };
export type ChooserSpec<Mode extends string = PhotoCraftEdit> = {
  title: string;
  verb: string;
  lead: { before: string; file: string; after: string };
  chips: ChooserChip[];
  banners: ChooserBanner[];
  modes: ChooserMode<Mode>[];
  defaultMode: Mode | null;
};

const rawExtensions = new Set([
  "3fr", "ari", "arw", "bay", "bmq", "cap", "cine", "cr2", "cr3", "crw", "cs1", "dc2",
  "dcr", "dcs", "dng", "erf", "fff", "gpr", "ia", "iiq", "k25", "kc2", "kdc", "mdc",
  "mef", "mos", "mrw", "nef", "nrw", "orf", "ori", "pef", "pxn", "qtk", "raf", "raw",
  "rdc", "rw2", "rwl", "sr2", "srf", "srw", "sti", "x3f",
]);

function photoKind(path: string) {
  const extension = path.match(/\.([^.]+)$/)?.[1].toLowerCase();
  if (extension === "tif" || extension === "tiff") return "TIFF";
  if (extension && rawExtensions.has(extension)) return "RAW";
}

export function photoCraftChoiceKind(
  handoff: string | undefined, selectedCount: number, targets: readonly { imgid: number; path: string }[],
) {
  if (handoff !== "photocraft" || !targets.length || targets.some(target => target.imgid <= 0)) return;
  return targets.length > 1 ? "MULTI" : selectedCount === 1 ? photoKind(targets[0].path) ?? "RASTER" : "RASTER";
}

export type ChoicePhoto = { kind: "RAW" | "TIFF" | "RASTER"; photo: PhotoCraftPreflight }
  | { kind: "MULTI"; photos: PhotoCraftPreflight[] };

export type PhotoCraftRefusal = "shared" | "folder-read-only" | "read-only" | "original-path" | "missing" | "editor-size";

export function planPhotoCraftEdit(selection: ChoicePhoto, editor: string, defaultAction: string | null | undefined,
  optionHeld: boolean, { volumes = [], refusal, refusalFile, psbEstimate, hiddenModes, custom, editorTooLarge }: {
    editorTooLarge?: boolean; refusalFile?: string;
    custom?: EditorOptions;
    hiddenModes?: PluginConfig["hiddenModes"]; volumes?: (string | undefined)[]; refusal?: PhotoCraftRefusal; psbEstimate?: number | "tiff-rejected" | null;
  } = {},
): { launch: PhotoCraftEdit } | { spec: ChooserSpec } {
  const banners: ChooserBanner[] = [];
  const multi = selection.kind === "MULTI";
  const photos = multi ? selection.photos : [selection.photo];
  const [first] = photos;
  const { file } = first;
  const total = formatNumber(photos.length);
  const chips: ChooserChip[] = [{ label: t("dialogs.editIn.photoCount", { n: photos.length, count: total }) }];
  for (const [kind, key] of [["RAW", "raw"], ["TIFF", "tiff"]] as const) {
    const count = multi ? photos.filter(photo => photoKind(photo.file) === kind).length : Number(selection.kind === kind);
    if (count) chips.push({ label: t(`dialogs.editIn.${key}`, { count: formatNumber(count) }) });
  }
  const volumeReadOnly = first.volumeReadOnly;
  const folderReadOnly = !first.folderWritable || refusal === "folder-read-only";
  const [volume] = volumes;
  const destination = volume || t("dialogs.editIn.volume");
  if (multi) {
    if (!custom) chips.push(...photos.map(photo => ({ label: photo.file })));
    for (const name of new Set(volumes)) {
      if (!name) continue;
      const matching = photos.filter((_, i) => volumes[i] === name);
      const readOnly = matching.some(photo => photo.volumeReadOnly);
      const counted = t("dialogs.editIn.volumeCount", { volume: name, count: formatNumber(matching.length) });
      chips.push({ label: readOnly ? t("dialogs.editIn.readOnlyVolume", { volume: counted }) : counted, warning: readOnly });
    }
    const affected = [
      [photos.filter(photo => (photo.otherVersions ?? 0) > 0), "multiShared", "sharedChip"],
      [photos.filter(photo => !photo.folderWritable), "multiFolder", null],
      [photos.filter(photo => photo.folderWritable && !photo.writable), "multiReadOnly", "readOnlyChip"],
    ] as const;
    for (const [files, key, chip] of affected) {
      if (!files.length) continue;
      const count = formatNumber(files.length);
      if (chip) chips.push({ label: t(`dialogs.editIn.${chip}`, { count }), warning: true });
      banners.push({ kind: key === "multiFolder" ? undefined : "info", text: t(`dialogs.editIn.${key}`, {
        n: files.length, count, total, files: files.map(photo => photo.file).join(", "),
      }) });
    }
  }
  if (volumeReadOnly && !multi) {
    chips.push({ label: t("dialogs.editIn.readOnlyVolume", { volume: destination }), warning: true });
    banners.push({
      kind: "block", title: t("dialogs.editIn.folderBlocked.title"),
      text: t("dialogs.editIn.folderBlocked", { volume: destination }),
    });
  } else {
    if (volume && !multi) chips.push({ label: volume });
    if (folderReadOnly && !multi) banners.push({ text: t("dialogs.editIn.folderDenied") });
  }
  let modes: ChooserMode<PhotoCraftEdit>[];
  if (custom) {
    const format = editorFormat(custom);
    const raster = custom.strategy === "raster";
    const layers = raster && custom.editMulti === "layers" && multi;
    const folder = (layers ? [first] : photos).find(photo => !photo.folderWritable);
    const readOnly = photos.find(photo => !photo.writable || photo.volumeReadOnly);
    const shared = photos.find(photo => photo.otherVersions !== 0);
    const tiffOnly = raster && photos.some(photo => photoKind(photo.file) !== "TIFF");
    const raw = photos.some(photo => photoKind(photo.file) === "RAW");
    const newname = format === "psd" ? first.adjustedName.replace(/\.tif$/i, ".psd") : first.adjustedName;
    const args = { editor, file, newname, count: total, format: t(`plugins.editor.format.${format}`) };
    const prefix = "dialogs.editIn.editor";
    const missing = refusal === "missing" ? t("dialogs.editIn.missing", { file: refusalFile ?? file }) : undefined;
    const folderReason = refusal === "folder-read-only" || folder
      ? t(multi && layers ? "dialogs.editIn.firstFolder" : "dialogs.editIn.folderDenied.reason", {
        file: folder?.file ?? file, volume: destination,
      }) : undefined;
    const layersReason = layers ? t(`${prefix}.layersOnly`, { editor }) : undefined;
    const sharedReason = shared?.otherVersions ? t("dialogs.editIn.virtualCopy", {
      n: shared.otherVersions, count: formatNumber(shared.otherVersions),
    }) : shared || refusal === "shared" ? t("dialogs.editIn.sharedUnknown") : undefined;
    if (!multi && shared) chips.push({ label: t("dialogs.editIn.sharedChip", { count: formatNumber(1) }), warning: true });
    if (!multi && readOnly && !folderReadOnly) {
      chips.push({ label: t("dialogs.editIn.readOnlyChip", { count: formatNumber(1) }), warning: true });
      banners.push({ text: t("dialogs.editIn.readOnly", { file }), kind: "info" });
    }
    modes = editorModes(custom).map(({ value, label }) => ({
      value, label: t(value === "copy-with-adjustments" && layers ? "dialogs.editIn.layers" : label),
      description: value === "copy-with-adjustments" ? t(layers ? `${prefix}.layers`
        : multi ? `${prefix}.adjustedMany` : format === "16tiff" ? "dialogs.editIn.adjusted.desc" : `${prefix}.adjusted`, args)
        : value === "copy" ? t(multi ? `${prefix}.copyMany` : "dialogs.editIn.copy.desc", { newname: first.copyName })
        : t(multi ? `${prefix}.originalMany` : `${prefix}.original`, args),
      reason: missing ?? (value === "copy-with-adjustments" ? folderReason
        ?? (editorTooLarge || refusal === "editor-size" ? t(`${prefix}.sizeLimit`) : undefined)
        : layersReason ?? (tiffOnly ? t("dialogs.editIn.tiffOnly")
          : value === "copy" ? folderReason : raw ? t(`${prefix}.rawOriginal`) : sharedReason
          ?? (readOnly || refusal === "read-only" ? t("dialogs.editIn.readOnly.reason")
          : refusal === "original-path" || photos.some(photo => photo.canEditOriginal === false) ? t(`${prefix}.originalPath`) : undefined))),
    }));
  } else if (selection.kind === "TIFF") {
    const { adjustedName, copyName, writable, otherVersions } = first;
    const shared = otherVersions !== 0 || refusal === "shared";
    let originalReason: string | undefined;
    if (first.canEditOriginal === false || refusal === "original-path") {
      originalReason = t("dialogs.editIn.editor.originalPath");
    } else if (otherVersions && otherVersions > 0) {
      originalReason = t("dialogs.editIn.virtualCopy", { n: otherVersions, count: formatNumber(otherVersions) });
    } else if (shared) originalReason = t("dialogs.editIn.sharedUnknown");
    else if (volumeReadOnly) originalReason = t("dialogs.editIn.fileOnReadOnlyVolume", { volume: destination });
    else if (!writable) originalReason = t("dialogs.editIn.readOnly.reason");
    const copyReason = volumeReadOnly ? t("dialogs.editIn.folderReadOnly.reason", { volume: destination })
      : folderReadOnly ? t("dialogs.editIn.folderDenied.reason") : undefined;
    if (shared) chips.push({ label: t("dialogs.editIn.sharedChip", { count: formatNumber(1) }), warning: true });
    if (!writable && !folderReadOnly) {
      chips.push({ label: t("dialogs.editIn.readOnlyChip", { count: formatNumber(1) }), warning: true });
      banners.push({ text: t("dialogs.editIn.readOnly", { file }), kind: "info" });
    }
    modes = photoCraftModes.map(({ value, label, description }) => ({
      value, label: t(label), description: t(description, { file, newname: value === "copy" ? copyName : adjustedName }),
      reason: value === "original" ? originalReason : copyReason,
    }));
  } else if (selection.kind === "RASTER") {
    modes = [{ value: "copy-with-adjustments", label: t("dialogs.editIn.adjusted"),
      description: t("dialogs.editIn.adjusted.desc", { newname: first.adjustedName }),
      reason: folderReadOnly ? t("dialogs.editIn.folderDenied.reason") : undefined }];
  } else {
    modes = [{ value: "copy-with-adjustments", label: t("dialogs.editIn.layers"),
      description: multi ? t("dialogs.editIn.multiLayers", { count: total, file }) : t("dialogs.editIn.layers.desc"),
      reason: folderReadOnly ? t(multi ? "dialogs.editIn.firstFolder" : "dialogs.editIn.folderDenied.reason", {
        file, volume: destination,
      }) : undefined }];
    if (multi) modes.push(
      { value: "copy", label: t("dialogs.editIn.copy"), description: t("dialogs.editIn.multiCopy"),
        reason: t("dialogs.editIn.multiReason") },
      { value: "original", label: t("dialogs.editIn.original"), description: t("dialogs.editIn.multiOriginal"),
        reason: t("dialogs.editIn.multiReason") },
    );
  }
  const offered = offeredModes(custom ? editorModes(custom) : photoCraftModes, hiddenModes, mode => mode.value);
  const rendered = modes[0];
  modes = modes.filter(mode => offered.some(({ value }) => value === mode.value));
  const psb = !custom && modes.includes(rendered) && psbEstimate != null && !rendered.reason;
  if (psb) {
    const layered = selection.kind === "RAW" || multi;
    const rename = { count: total, file, newname: first.psbName };
    rendered.tag = t("dialogs.editIn.psbTag");
    rendered.description = t(psbEstimate === "tiff-rejected" ? "dialogs.editIn.psbFallbackDesc"
      : layered ? (multi ? "dialogs.editIn.psbLayers" : "dialogs.editIn.psbLayer") : "dialogs.editIn.psbCopy", rename);
    banners.push({
      title: typeof psbEstimate !== "number" ? t("dialogs.editIn.psbFallbackTitle")
        : t(layered ? "dialogs.editIn.psbStackTitle" : "dialogs.editIn.psbCopyTitle", {
          estimate: formatNumber(psbEstimate, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
        }),
      text: t(layered ? "dialogs.editIn.psbStackWarning" : "dialogs.editIn.psbCopyWarning", {
        extension: "\u0000", stem: file.replace(/\.[^.]+$/, ""),
      }),
      emphasis: rendered.tag,
    });
  }
  if (refusal) banners.unshift({
    kind: "refusal", title: t("dialogs.editIn.changedSinceOpen"),
    text: t(refusal === "folder-read-only" ? "dialogs.editIn.folderReadOnlyAfterConfirm"
      : refusal === "read-only" ? "dialogs.editIn.readOnlyAfterConfirm"
      : refusal === "original-path" ? "dialogs.editIn.editor.originalPath"
      : refusal === "missing" ? "dialogs.editIn.missing"
      : refusal === "editor-size" ? "dialogs.editIn.editor.sizeLimit"
      : photos.some(photo => photo.file === (refusalFile ?? file) && !!photo.otherVersions) ? "dialogs.editIn.sharingChanged"
      : "dialogs.editIn.sharedAfterConfirm", { file: refusalFile ?? file }),
  });
  if (!custom && selection.kind === "RASTER" && modes.includes(rendered) && !psb && !rendered.reason && !optionHeld) return { launch: rendered.value };
  const copyOnly = !custom && selection.kind === "RASTER" && defaultAction !== "copy-with-adjustments";
  const saved = refusal || copyOnly ? undefined : offered.find(({ value }) => value === defaultAction);
  const available = modes.find(({ value }) => value === saved?.value);
  const runnable = available && !available.reason ? available : undefined;
  if (runnable && (custom || !multi) && !optionHeld && !runnable.tag) return { launch: runnable.value };
  if (runnable?.tag && !optionHeld) {
    banners.unshift({
      title: t("dialogs.editIn.psbDefaultTitle", { mode: runnable.label }),
      text: t("dialogs.editIn.psbDefault"),
    });
  } else if (runnable && optionHeld) {
    banners.unshift({ text: t("dialogs.editIn.defaultOption", { mode: runnable.label }), kind: "info" });
  } else if (saved && !runnable) {
    const reason = available?.reason ?? t("dialogs.editIn.tiffOnly");
    const shared = saved.value === "original" && (custom ? photos.some(photo => !!photo.otherVersions)
      : selection.kind === "TIFF" && !!selection.photo.otherVersions);
    banners.unshift({
      title: t("dialogs.editIn.defaultUnavailable", { mode: t(saved.label) }),
      text: t(shared ? "dialogs.editIn.defaultShared" : "dialogs.editIn.defaultReason", { reason }),
    });
  }
  if (!modes.length && !folderReadOnly) {
    banners.push({ kind: "block", text: t("dialogs.editIn.tiffOnly") });
  }
  const [before, after = ""] = multi ? [t("dialogs.editIn.multiLead", { count: total })]
    : t("dialogs.editIn.lead", { file: "\u0000" }).split("\u0000");
  return { spec: {
    title: t("dialogs.editIn.title", { editor }),
    verb: t("dialogs.editIn.go"),
    lead: { before, file: multi ? "" : file, after },
    banners, modes, defaultMode: runnable?.value ?? modes.find(mode => mode.value !== "original" && !mode.reason)?.value
      ?? (custom && !refusal ? modes.find(mode => !mode.reason)?.value : undefined) ?? null,
    chips,
  } };
}

export const heliconStrategy = "stacker";
export const heliconModes = ["raw", "tiff", "auto-dng"] as const;
type HeliconFrame = { file: string; path: string; raw: boolean; writable: boolean; copy?: boolean; volume?: string; volumeReadOnly?: boolean };

export function planHeliconEdit(photos: HeliconFrame[], prefs: Pick<PluginConfig, "defaultAction" | "autoDng" | "tiffWhere" | "hiddenModes">,
  optionHeld = false, confirmed?: HeliconMode,
  { macro = false, refusal, stacker }: { macro?: boolean; refusal?: string; stacker?: { name: string; renderedOnly: boolean } } = {}): { launch: HeliconMode } | { spec: ChooserSpec<HeliconMode> } {
  const [first] = photos;
  const { file, writable: folderWritable } = first;
  const requested = confirmed ?? prefs.defaultAction ?? (macro ? "raw" : undefined);
  const n = photos.length;
  const count = formatNumber(n);
  const missingRaw = photos.filter(photo => macro ? !photo.raw : photoKind(photo.file) !== "RAW");
  const unsupportedRaw = photos.some(photo => !photo.raw && photoKind(photo.file) === "RAW");
  const pairedCopy = photos.find(photo => photo.copy && photos.some(other => other !== photo && other.path === photo.path));
  const sameSource = new Set(photos.map(photo => photo.path)).size < n;
  const repeated = photos.some(photo => photo.copy) || sameSource;
  const folderReason = folderWritable ? undefined : t("dialogs.editIn.firstFolder", {
    file, volume: first.volume || t("dialogs.editIn.volume"),
  });
  const rawReason = !macro && unsupportedRaw ? t("dialogs.editIn.helicon.unsupportedRaw")
    : missingRaw.length ? t("dialogs.editIn.helicon.rawReason", {
    n: missingRaw.length, count: formatNumber(missingRaw.length), total: count, files: missingRaw.map(photo => photo.file).join(", "),
  }) : macro ? undefined : pairedCopy ? t("plugins.helicon.pairedCopy", { file: pairedCopy.file })
    : repeated ? t("plugins.helicon.distinctRaws") : undefined;
  const blocked = macro || prefs.tiffWhere === "beside" ? photos.filter(photo => !photo.writable) : [];
  const tiffReason = blocked.length ? t(macro ? "dialogs.editIn.macro.tiffFolder" : "dialogs.editIn.multiFolder", {
    n: blocked.length, count: formatNumber(blocked.length), total: count, files: blocked.map(photo => photo.file).join(", "),
  }) : undefined;
  const modePrefix = macro ? "macro" : "helicon";
  const autoDng = stacker ? prefs.autoDng === true : prefs.autoDng !== false;
  const capable = stacker?.renderedOnly ? ["tiff"] as const
    : heliconModes.filter(value => value !== "auto-dng" || (!macro && (autoDng || !stacker && requested === value)));
  const beside = prefs.tiffWhere === "beside";
  const modes = offeredModes(capable, prefs.hiddenModes, value => value).map(value => ({
    value, label: t(value === "raw" && macro ? "plugins.macro.raw" : `plugins.helicon.mode.${value}`),
    description: t(stacker ? `dialogs.editIn.customStacker.${value === "tiff" && beside ? "beside" : value}`
      : `dialogs.editIn.${modePrefix}.${value}`, {
      editor: stacker?.name, file: file.replace(/\.[^.]+$/, "") + (macro || stacker ? "-stacked.dng" : "-Helicon.dng"),
    }),
    tag: macro && value === (prefs.defaultAction === "tiff" ? "tiff" : "raw") ? t("dialogs.editIn.macro.tag") : undefined,
    reason: n < 2 ? t("dialogs.editIn.helicon.min")
      : macro && sameSource ? t("dialogs.editIn.macro.distinct")
      : value === "auto-dng" && !autoDng ? t("dialogs.editIn.helicon.autoDngOff")
      : value === "tiff" ? (macro ? tiffReason : folderReason ?? tiffReason) : rawReason ?? folderReason,
    hideReason: value === "auto-dng" && autoDng && n >= 2 && !rawReason && !folderWritable,
  }));
  const saved = modes.find(mode => mode.value === requested);
  if (!refusal && saved && !saved.reason && (!optionHeld || confirmed)) return { launch: saved.value };
  const eligible = modes.filter(mode => !mode.reason);
  const defaultMode = refusal
    ? eligible.find(mode => mode.value !== confirmed)?.value ?? eligible[0]?.value ?? null
    : saved && !saved.reason ? saved.value : eligible[0]?.value ?? null;
  const banners: ChooserBanner[] = [];
  const defaultLabel = macro && saved?.value === "raw" ? t("plugins.helicon.mode.raw") : saved?.label;
  if (refusal && (stacker || !saved?.reason)) {
    banners.push({ kind: "refusal", title: t("dialogs.editIn.changedSinceOpen"), text: refusal });
  } else if (stacker?.renderedOnly && (requested === "raw" || requested === "auto-dng")) {
    banners.push({ title: t("dialogs.editIn.defaultUnavailable", { mode: t(`plugins.helicon.mode.${requested}`) }),
      text: t("dialogs.editIn.defaultReason", { reason: t("plugins.custom.rawOff") }) });
  } else if (saved?.reason) {
    const reason = !macro && saved.reason === tiffReason ? tiffReason : saved.reason.replace(/^[^:]+:\s*(.)/u, (_, first: string) => first.toLocaleUpperCase());
    banners.push(confirmed ? { kind: "refusal", title: t("dialogs.editIn.changedSinceOpen"),
      text: macro ? t(defaultMode ? "dialogs.editIn.macro.refused" : "dialogs.editIn.macro.refusedBlocked", { reason })
        : folderReason ? t("dialogs.editIn.folderReadOnlyAfterConfirm", { file }) : reason }
      : { title: t("dialogs.editIn.defaultUnavailable", { mode: defaultLabel }),
        text: t("dialogs.editIn.defaultReason", { reason }) });
  } else if (saved && optionHeld) {
    banners.push({ kind: "info", text: t("dialogs.editIn.defaultOption", { mode: defaultLabel }) });
  }
  if (macro) {
    const onReadOnlyMount = blocked.filter(photo => photo.volumeReadOnly);
    if (onReadOnlyMount.length === n) banners.push({ kind: "block", title: t("dialogs.editIn.folderBlocked.title"),
      text: t("dialogs.editIn.macro.folderBlocked", { volume: first.volume || t("dialogs.editIn.volume") }) });
    else if (onReadOnlyMount.length) {
      const args = { files: onReadOnlyMount.map(photo => photo.file).join(", "),
        volume: onReadOnlyMount[0].volume || t("dialogs.editIn.volume"), remaining: formatNumber(n - onReadOnlyMount.length) };
      if (!defaultMode) banners.push({ kind: "block", title: t("dialogs.editIn.macro.none"),
        text: t("dialogs.editIn.macro.blockMixed", { ...args, n: onReadOnlyMount.length }) });
      else banners.push({ text: t("dialogs.editIn.macro.mixed", { ...args, n: onReadOnlyMount.length }) });
    } else if (!defaultMode) banners.push({ kind: "block", title: t("dialogs.editIn.macro.none"), text: t("dialogs.editIn.macro.block") });
  } else if (!folderWritable) banners.push({ kind: "block", title: t("dialogs.editIn.folderBlocked.title"),
    text: t("dialogs.editIn.helicon.folderBlocked", { volume: first.volume || t("dialogs.editIn.volume") }) });
  else if (!defaultMode) banners.push({ kind: "block", text: t("dialogs.editIn.helicon.block") });
  const chips: ChooserChip[] = [{ label: t("dialogs.editIn.photoCount", { n, count }) }];
  for (const [kind, key] of [["RAW", "raw"], ["TIFF", "tiff"]] as const) {
    const total = photos.filter(photo => photoKind(photo.file) === kind).length;
    if (total) chips.push({ label: t(`dialogs.editIn.${key}`, { count: formatNumber(total) }) });
  }
  for (const volume of new Set(photos.map(photo => photo.volume))) {
    if (!volume) continue;
    const matching = photos.filter(photo => photo.volume === volume).length;
    const label = n > 1 ? t("dialogs.editIn.volumeCount", { volume, count: formatNumber(matching) }) : volume;
    const warning = macro && photos.some(photo => photo.volume === volume && photo.volumeReadOnly);
    chips.push({ ...(warning ? { warning: true } : {}), label: warning || (!macro && !folderWritable && volume === first.volume)
      ? t("dialogs.editIn.readOnlyVolume", { volume: label }) : label });
  }
  return { spec: { title: t(stacker ? "dialogs.editIn.customStacker.title" : `dialogs.editIn.${modePrefix}.title`, { editor: stacker?.name }), verb: t("dialogs.editIn.helicon.go"),
    lead: { before: t(stacker ? "dialogs.editIn.customStacker.lead" : `dialogs.editIn.${modePrefix}.lead`, { n, count, editor: stacker?.name }), file: "", after: "" }, chips, banners, modes, defaultMode } };
}

const pureRawModes = [
  { value: "original", label: "dialogs.editIn.pureraw.original" },
  { value: "rawcopy", label: "dialogs.editIn.pureraw.rawcopy" },
] as const;
export type PureRawMode = typeof pureRawModes[number]["value"];
export const offeredPureRawModes = (rawCopy: PluginConfig["rawCopy"]) =>
  pureRawModes.filter(({ value }) => value !== "rawcopy" || rawCopy !== false);

type PureRawFrame = { file: string; volume?: string; copyName?: string | null; sourceWritable: boolean; resultsWritable: boolean; volumeReadOnly: boolean };

export function planPureRawEdit(photos: PureRawFrame[], prefs: Pick<PluginConfig, "defaultAction" | "outputDir" | "rawCopy" | "hiddenModes"> & Partial<Pick<PluginConfig, "kind" | "name">>,
  optionHeld: boolean, refused?: PureRawMode,
): { launch: PureRawMode } | { spec: ChooserSpec<PureRawMode> } {
  const [first] = photos;
  const { file } = first;
  const n = photos.length;
  const count = formatNumber(n);
  const editor = prefs.kind === "custom" ? prefs.name || t("plugins.strategy.raw") : undefined;
  const args = { n, count, file, copy: first.copyName ?? file.replace(/(\.[^.]+)$/, "-1$1") };
  const custom = !!prefs.outputDir;
  const resultsBlocked = photos.filter(photo => !photo.resultsWritable);
  const sourceBlocked = photos.filter(photo => !photo.sourceWritable);
  const reasonFor = (blocked: PureRawFrame[]) => {
    if (!blocked.length) return undefined;
    const volume = blocked[0].volume || t("dialogs.editIn.volume");
    if (n === 1) return t(blocked[0].volumeReadOnly ? "dialogs.editIn.folderReadOnly.reason" : "dialogs.editIn.folderDenied.reason", { volume });
    return t("dialogs.editIn.macro.tiffFolder", { n: blocked.length, count: formatNumber(blocked.length), total: count,
      files: blocked.map(photo => photo.file).join(", ") });
  };
  const resultsReason = resultsBlocked.length && (custom || resultsBlocked.some(photo => photo.sourceWritable))
    ? t("dialogs.editIn.pureraw.resultsDenied") : reasonFor(resultsBlocked);
  const destination = custom ? t("dialogs.editIn.customRaw.destination", { folder: prefs.outputDir })
    : t("dialogs.editIn.customRaw.beside");
  const modes = offeredModes(offeredPureRawModes(prefs.rawCopy ?? !editor), prefs.hiddenModes, mode => mode.value).map(({ value, label }) => ({
    value, label: t(label),
    description: value === "rawcopy"
      ? t(editor && n === 1 ? "dialogs.editIn.customRaw.copyDesc_one" : "dialogs.editIn.pureraw.copyDesc", args)
      : editor ? t("dialogs.editIn.customRaw.originalDesc", { n, count, file, editor, destination })
      : t(custom ? "dialogs.editIn.pureraw.customDesc" : "dialogs.editIn.pureraw.originalDesc", args),
    reason: resultsReason ?? (value === "rawcopy" ? reasonFor(sourceBlocked) : undefined),
  }));
  const saved = modes.find(mode => mode.value === (refused ?? prefs.defaultAction ?? (editor ? "ask" : "original")));
  if (!refused && saved && !saved.reason && !optionHeld) return { launch: saved.value };
  const available = modes.filter(mode => !mode.reason);
  const defaultMode = (refused && available.find(mode => mode.value !== saved?.value)?.value)
    || (saved && !saved.reason ? saved.value : available[0]?.value) || null;
  const banners: ChooserBanner[] = [];
  if (refused) {
    banners.push({ kind: "refusal", title: t("dialogs.editIn.changedSinceOpen"),
      text: t("dialogs.editIn.pureraw.refused") });
  } else if (saved?.reason) {
    banners.push({ title: t("dialogs.editIn.defaultUnavailable", { mode: saved.label }),
      text: t("dialogs.editIn.defaultReason", { reason: saved.reason }) });
  } else if (saved && optionHeld) {
    banners.push({ kind: "info", text: t("dialogs.editIn.defaultOption", { mode: saved.label }) });
  }
  if (!defaultMode) {
    const readOnly = custom ? [] : resultsBlocked.filter(photo => photo.volumeReadOnly);
    const volume = readOnly[0]?.volume || t("dialogs.editIn.volume");
    if (readOnly.length === n) {
      banners.push({ kind: "block", title: t("dialogs.editIn.folderBlocked.title"),
        text: t(n === 1 ? "dialogs.editIn.folderBlocked" : "dialogs.editIn.macro.folderBlocked", { volume }) });
    } else {
      banners.push({ kind: "block", title: t("dialogs.editIn.macro.none"),
        text: readOnly.length ? t("dialogs.editIn.macro.blockMixed", { n: readOnly.length, volume,
          files: readOnly.map(photo => photo.file).join(", "), remaining: formatNumber(n - readOnly.length) })
          : t("dialogs.editIn.macro.block") });
    }
  }
  const chips: ChooserChip[] = [
    { label: t("dialogs.editIn.photoCount", { n, count }) }, { label: t("dialogs.editIn.raw", { count }) },
  ];
  for (const volume of new Set(photos.map(photo => photo.volume))) {
    if (!volume) continue;
    const matching = photos.filter(photo => photo.volume === volume);
    const label = n > 1 ? t("dialogs.editIn.volumeCount", { volume, count: formatNumber(matching.length) }) : volume;
    const warning = !custom && matching.some(photo => photo.volumeReadOnly);
    chips.push(warning ? { label: t("dialogs.editIn.readOnlyVolume", { volume: label }), warning } : { label });
  }
  const [before, after = ""] = n === 1 ? t("dialogs.editIn.lead", { file: "\u0000" }).split("\u0000")
    : [t("dialogs.editIn.multiLead", { count })];
  return { spec: { title: editor ? t("dialogs.editIn.customRaw.title", { editor }) : t("dialogs.editIn.pureraw.title"), verb: t("dialogs.editIn.pureraw.go"),
    lead: { before, file: n === 1 ? file : "", after }, chips, banners, modes, defaultMode } };
}
