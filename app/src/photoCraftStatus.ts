// SPDX-License-Identifier: GPL-3.0-or-later

import type { Action, Outcome } from "./background";
import type { PhotoCraftEdit } from "./commands";
import { baseName } from "./paths";
import { t } from "./i18n";

export function photoCraftErrorText(error: unknown): string {
  if (!error || typeof error !== "object" || !("kind" in error)) return String(error);
  const file = "file" in error ? String(error.file) : "";
  switch (error.kind) {
    case "missing": return t("dialogs.editIn.missing", { file });
    case "changed": return t("dialogs.editIn.changed", { file });
    case "recent": return t("dialogs.editIn.changedRecently", { file });
    case "read-only": return t("dialogs.editIn.readOnlyAfterConfirm", { file });
    case "folder-read-only": return t("dialogs.editIn.folderReadOnlyAfterConfirm", { file });
    case "psb-required": return t("dialogs.editIn.psbRequired");
    case "shared": return t("dialogs.editIn.sharedAfterConfirm", { file });
    case "space": return t("dialogs.editIn.space", { file, volume: "volume" in error ? String(error.volume) : "" });
    case "copy": return t("dialogs.editIn.copyFailed", { file, reason: "reason" in error ? String(error.reason) : "" });
    case "message": return "message" in error ? String(error.message) : String(error);
    default: return String(error);
  }
}


export function summarizePhotoCraft(
  path: string, name: string, choice: PhotoCraftEdit | null,
  generatedAction: (path: string, imgid?: number, auto?: boolean) => Action | undefined,
): Outcome {
  const file = baseName(path);
  return {
    text: choice === "original"
      ? t("app.status.pluginOpened", { file, name })
      : t("app.status.pluginSentItems", { items: file, name }),
    ok: true,
    action: choice !== "original" && /\.tiff?$/i.test(path)
      ? generatedAction(path, undefined, false) : undefined,
  };
}
