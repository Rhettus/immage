// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what a finished export says it did: how many files, the folder they are
// really in, and what was skipped or failed
import type { ExportReply } from "./commands";
import { engineText } from "./engineState";
import { formatNumber, t } from "./i18n";

// an output's error as the user reads it. an export or print of a photo whose
// saved removal pixels cannot be read is stopped with "removal_missing"
export const outputErrorText = (message: unknown) =>
  String(message) === "removal_missing" ? t("app.status.removalMissing") : engineText(message);

// the folders the files were written to, each once
export function writtenFolders(written: readonly string[]): string[] {
  return [...new Set(written.map((p) => {
    const cut = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    // a file straight in a root keeps the separator: "/" or "C:\"
    return p.slice(0, cut === 0 || p[cut - 1] === ":" ? cut + 1 : cut);
  }))];
}

export function exportSummary(r: ExportReply, total: number, album: string): string {
  const failed = r.failed.length
    ? [t("dialogs.export.result.failed", { n: r.failed.length, number: formatNumber(r.failed.length), error: outputErrorText(r.failed[0].error) })] : [];
  const stopped = r.cancelled;
  if (r.uploaded != null) {
    const counts = { written: formatNumber(r.uploaded), total: formatNumber(total), album };
    return [
      t(stopped ? "dialogs.export.result.uploadStopped" : "dialogs.export.result.uploaded", counts),
      ...(r.duplicates ? [t("dialogs.export.result.duplicates", { n: r.duplicates, number: formatNumber(r.duplicates) })] : []),
      ...failed,
    ].join(", ");
  }
  const counts = { written: formatNumber(r.written.length), total: formatNumber(total) };
  const folders = writtenFolders(r.written);
  const text = !folders.length ? t(stopped ? "dialogs.export.result.stopped" : "dialogs.export.result.exported", counts)
    : folders.length === 1 ? t(stopped ? "dialogs.export.result.stoppedIn" : "dialogs.export.result.exportedTo", { ...counts, folder: folders[0] })
    : t(stopped ? "dialogs.export.result.stoppedInFolders" : "dialogs.export.result.exportedToFolders",
        { ...counts, n: folders.length, number: formatNumber(folders.length) });
  return [
    text,
    ...(r.skipped.length ? [t("dialogs.export.result.skipped", { n: r.skipped.length, number: formatNumber(r.skipped.length) })] : []),
    ...failed,
  ].join(", ");
}
