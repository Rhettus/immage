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
export type ChooserSpec = {
  title: string;
  verb: string;
  lead: { before: string; file: string; after: string };
  chips: string[];
  banners: string[];
  modes: ChooserMode[];
  defaultMode: PhotoCraftEdit;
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

type ChoicePhoto = { kind: "RAW"; file: string } | { kind: "TIFF"; photo: PhotoCraftPreflight };

export function planPhotoCraftEdit(selection: ChoicePhoto, editor: string, defaultAction: string | null | undefined,
  optionHeld: boolean): { launch: PhotoCraftEdit } | { spec: ChooserSpec } {
  const banners: string[] = [];
  const file = selection.kind === "TIFF" ? selection.photo.file : selection.file;
  let modes: ChooserMode[];
  if (selection.kind === "TIFF") {
    const { adjustedName, copyName, writable, otherVersions } = selection.photo;
    let originalReason: string | undefined;
    if (otherVersions == null) originalReason = t("dialogs.editIn.sharedUnknown");
    else if (otherVersions > 0) {
      originalReason = t("dialogs.editIn.virtualCopy", { n: otherVersions, count: formatNumber(otherVersions) });
    } else if (!writable) originalReason = t("dialogs.editIn.readOnly.reason");
    if (!writable) banners.push(t("dialogs.editIn.readOnly", { file }));
    modes = photoCraftModes.map(({ value, label, description }) => ({
      value, label: t(label), description: t(description, { file, newname: value === "copy" ? copyName : adjustedName }),
      reason: value === "original" ? originalReason : undefined,
    }));
  } else {
    modes = [{ value: "copy-with-adjustments", label: t("dialogs.editIn.layers"), description: t("dialogs.editIn.layers.desc") }];
  }
  const saved = photoCraftModes.find(({ value }) => value === defaultAction);
  const available = modes.find(({ value }) => value === saved?.value);
  const runnable = available && !available.reason ? available : undefined;
  if (runnable && !optionHeld) return { launch: runnable.value };
  if (saved && !runnable) {
    const reason = available?.reason ?? t("dialogs.editIn.tiffOnly");
    banners.unshift(t("dialogs.editIn.defaultUnavailable", { mode: t(saved.label), reason }));
  }
  const [before, after] = t("dialogs.editIn.lead", { file: "\u0000" }).split("\u0000");
  return { spec: {
    title: t("dialogs.editIn.title", { editor }),
    verb: t("dialogs.editIn.go"),
    lead: { before, file, after },
    chips: [t(selection.kind === "TIFF" ? "dialogs.editIn.tiff" : "dialogs.editIn.raw")],
    banners, modes, defaultMode: runnable?.value ?? modes[0].value,
  } };
}
