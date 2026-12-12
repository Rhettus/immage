// SPDX-License-Identifier: GPL-3.0-or-later

import type { PhotoCraftEdit, PhotoCraftPreflight } from "./commands";
import { formatNumber, t } from "./i18n";

export const photoCraftStrategy = "raster";
export const photoCraftModes = [
  { value: "copy-with-adjustments", label: "dialogs.editIn.adjusted", description: "dialogs.editIn.adjusted.desc" },
  { value: "copy", label: "dialogs.editIn.copy", description: "dialogs.editIn.copy.desc" },
  { value: "original", label: "dialogs.editIn.original", description: "dialogs.editIn.original.desc" },
] as const;

type ChooserMode = { value: PhotoCraftEdit; label: string; description: string; reason?: string };
type ChooserBanner = { text: string; title?: string; kind?: "refusal" | "info" | "block" };
type ChooserChip = { label: string; warning?: boolean };
export type ChooserSpec = {
  title: string;
  verb: string;
  lead: { before: string; file: string; after: string };
  chips: ChooserChip[];
  banners: ChooserBanner[];
  modes: ChooserMode[];
  defaultMode: PhotoCraftEdit | null;
};

const rawExtensions = new Set([
  "3fr", "ari", "arw", "bay", "bmq", "cap", "cine", "cr2", "cr3", "crw", "cs1", "dc2",
  "dcr", "dcs", "dng", "erf", "fff", "gpr", "ia", "iiq", "k25", "kc2", "kdc", "mdc",
  "mef", "mos", "mrw", "nef", "nrw", "orf", "ori", "pef", "pxn", "qtk", "raf", "raw",
  "rdc", "rw2", "rwl", "sr2", "srf", "srw", "sti", "x3f",
]);

export function photoCraftChoiceKind(
  handoff: string | undefined, selectedCount: number, targets: readonly { imgid: number; path: string }[],
) {
  if (handoff !== "photocraft" || selectedCount !== 1 || targets.length !== 1 || targets[0].imgid <= 0) return;
  const extension = targets[0].path.match(/\.([^.]+)$/)?.[1].toLowerCase();
  if (extension === "tif" || extension === "tiff") return "TIFF";
  if (extension && rawExtensions.has(extension)) return "RAW";
}

export type ChoicePhoto = { kind: "RAW"; file: string } | { kind: "TIFF"; photo: PhotoCraftPreflight };

export type PhotoCraftRefusal = "shared" | "folder-read-only";

export function planPhotoCraftEdit(selection: ChoicePhoto, editor: string, defaultAction: string | null | undefined,
  optionHeld: boolean, { volume, refusal }: { volume?: string; refusal?: PhotoCraftRefusal } = {},
): { launch: PhotoCraftEdit } | { spec: ChooserSpec } {
  const banners: ChooserBanner[] = [];
  const file = selection.kind === "TIFF" ? selection.photo.file : selection.file;
  const chips: ChooserChip[] = [
    { label: t("dialogs.editIn.photoCount", { n: 1, count: formatNumber(1) }) },
    { label: t(selection.kind === "TIFF" ? "dialogs.editIn.tiff" : "dialogs.editIn.raw", { count: formatNumber(1) }) },
  ];
  const volumeReadOnly = selection.kind === "TIFF" && selection.photo.volumeReadOnly;
  const folderReadOnly = selection.kind === "TIFF" ? !selection.photo.folderWritable : refusal === "folder-read-only";
  const destination = volume || t("dialogs.editIn.volume");
  if (volumeReadOnly) {
    chips.push({ label: t("dialogs.editIn.readOnlyVolume", { volume: destination }), warning: true });
    banners.push({
      kind: "block", title: t("dialogs.editIn.folderBlocked.title"),
      text: t("dialogs.editIn.folderBlocked", { volume: destination }),
    });
  } else {
    if (volume) chips.push({ label: volume });
    if (folderReadOnly) banners.push({ text: t("dialogs.editIn.folderDenied") });
  }
  let modes: ChooserMode[];
  if (selection.kind === "TIFF") {
    const { adjustedName, copyName, writable, otherVersions } = selection.photo;
    const shared = otherVersions !== 0 || refusal === "shared";
    let originalReason: string | undefined;
    if (otherVersions && otherVersions > 0) {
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
  } else {
    modes = [{ value: "copy-with-adjustments", label: t("dialogs.editIn.layers"), description: t("dialogs.editIn.layers.desc"),
      reason: folderReadOnly ? t("dialogs.editIn.folderDenied.reason") : undefined }];
  }
  if (refusal) banners.unshift({
    kind: "refusal", title: t("dialogs.editIn.changedSinceOpen"),
    text: t(refusal === "folder-read-only" ? "dialogs.editIn.folderReadOnlyAfterConfirm"
      : selection.kind === "TIFF" && selection.photo.otherVersions ? "dialogs.editIn.sharingChanged"
      : "dialogs.editIn.sharedAfterConfirm", { file }),
  });
  const saved = refusal ? undefined : photoCraftModes.find(({ value }) => value === defaultAction);
  const available = modes.find(({ value }) => value === saved?.value);
  const runnable = available && !available.reason ? available : undefined;
  if (runnable && !optionHeld) return { launch: runnable.value };
  if (saved && runnable && optionHeld) {
    banners.unshift({ text: t("dialogs.editIn.defaultOption", { mode: t(saved.label) }), kind: "info" });
  } else if (saved && !runnable) {
    const reason = available?.reason ?? t("dialogs.editIn.tiffOnly");
    const shared = saved.value === "original" && selection.kind === "TIFF" && !!selection.photo.otherVersions;
    banners.unshift({
      title: t("dialogs.editIn.defaultUnavailable", { mode: t(saved.label) }),
      text: t(shared ? "dialogs.editIn.defaultShared" : "dialogs.editIn.defaultReason", { reason }),
    });
  }
  const [before, after] = t("dialogs.editIn.lead", { file: "\u0000" }).split("\u0000");
  return { spec: {
    title: t("dialogs.editIn.title", { editor }),
    verb: t("dialogs.editIn.go"),
    lead: { before, file, after },
    banners, modes, defaultMode: runnable?.value ?? modes.find(mode => mode.value !== "original" && !mode.reason)?.value ?? null,
    chips,
  } };
}
