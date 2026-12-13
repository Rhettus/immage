// SPDX-License-Identifier: GPL-3.0-or-later

import type { Action, Outcome } from "./background";
import type { PhotoCraftEdit } from "./commands";
import { baseName } from "./paths";
import { formatNumber, t } from "./i18n";

export function photoCraftErrorText(error: unknown, editor?: string): string {
  if (!error || typeof error !== "object" || !("kind" in error)) {
    return editor ? t("dialogs.editIn.editor.launchFailed", { editor }) : String(error);
  }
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
    case "copy": return editor ? t("dialogs.editIn.editor.copyFailed", { file })
      : t("dialogs.editIn.copyFailed", { file, reason: "reason" in error ? String(error.reason) : "" });
    case "editor-size": return t("dialogs.editIn.editor.sizeLimit");
    case "partial": {
      const n = "sent" in error && Array.isArray(error.sent) ? error.sent.length : 0;
      return t("dialogs.editIn.editor.partial", { n, count: formatNumber(n) });
    }
    case "message":
      if (editor) {
        const message = "message" in error ? error.message : undefined;
        if (message === "editor-app-unavailable") return t("plugins.custom.appUnavailable", { name: editor });
        if (message === "editor-settings-changed") return t("plugins.save.changed");
        if (message === "editor-mode-unavailable") return t("dialogs.editIn.editor.modeUnavailable");
        return t("dialogs.editIn.editor.launchFailed", { editor });
      }
      return "message" in error ? String(error.message) : String(error);
    default: return String(error);
  }
}


export function summarizePhotoCraft(
  path: string, name: string, choice: PhotoCraftEdit | null,
  generatedAction: (path: string, imgid?: number, auto?: boolean) => Action | undefined,
  paths = [path],
): Outcome {
  const file = baseName(path);
  return {
    text: choice === "original" && paths.length === 1
      ? t("app.status.pluginOpened", { file, name })
      : t("app.status.pluginSentItems", { items: paths.map(baseName).join(", "), name }),
    ok: true,
    action: choice !== "original" && /\.tiff?$/i.test(path)
      ? generatedAction(path, undefined, false) : undefined,
  };
}
