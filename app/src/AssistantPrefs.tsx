// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences > General > AI assistant: the switch that lets an assistant
// (`immage mcp`) edit the photo open in this window, its state, the library
// switch, and the AI apps Immage can add itself to (AssistantApps.tsx)
import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AssistantInfo, AssistantLibrary } from "./bindings";
import { commands } from "./commands";
import { useAssistantInfo } from "./assistantInfo";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { AssistantApps } from "./AssistantApps";
import { t } from "./i18n";

const GUIDE = "https://github.com/Rhettus/immage/blob/main/app/docs/ai-assistant.md";

export function AssistantPrefs() {
  const { info, setInfo, refresh } = useAssistantInfo();
  const [busy, setBusy] = useState(false);
  // a switch that failed, and the state it left: a later state replaces it
  const [failed, setFailed] = useState<{ error: string; info: AssistantInfo | null } | null>(null);
  const failure = failed && failed.info === info ? failed.error : null;
  // Let assistants see your library: the book tools (books_mcp.rs) see one folder the user chose
  // and allowed; turning it on asks both in native dialogs from Rust (assistant_library_set)
  const [library, setLibrary] = useState<AssistantLibrary | null>(null);
  useEffect(() => { void commands.assistantLibrary().then(setLibrary).catch(() => {}); }, []);
  // connecting an app asks for the folder too: its tools need one
  async function ensureLibrary() {
    if (!library?.on) setLibrary(await commands.assistantLibrarySet(true));
  }

  async function toggle(on: boolean) {
    setBusy(true);
    setFailed(null);
    try {
      setInfo(await commands.assistantWindowSet(on));
    } catch (e) {
      // the link may have changed whatever the answer (a slow Off outlasts
      // the wait for its answer): show what it is now
      const now = await refresh();
      if (!now || now.on !== on) setFailed({ error: String(e), info: now ?? info });
    } finally {
      setBusy(false);
    }
  }

  const status = failure !== null ? t("prefs.row.assistant.error", { error: failure })
    : info?.status === "otherWindow" ? t("prefs.row.assistant.otherWindow")
    : info?.status === "error" ? t("prefs.row.assistant.error", { error: info.error ?? "" })
    : info?.status === "serving" ? t(info.client ? "prefs.row.assistant.connected" : "prefs.row.assistant.serving", { client: info.client ?? "" })
    : null;
  const bad = failure !== null || info?.status === "otherWindow" || info?.status === "error";

  return (
    <PrefCard title={t("prefs.card.assistant")} card="assistant">
      <PrefRow id="Let an assistant edit the open photo" label={t("prefs.row.assistant")} help={t("prefs.row.assistant.hint")}>
        <PrefSwitch checked={info?.on ?? false} disabled={!info || busy} onChange={(on) => void toggle(on)} />
      </PrefRow>
      {status && <div className={`pref-hint assistant-status${bad ? " warn" : ""}`} role="status">{status}</div>}
      {info?.unsaved != null && <div className="pref-hint assistant-status warn" role="alert">
        {t(info.on ? "prefs.row.assistant.unsavedOn" : "prefs.row.assistant.unsavedOff", { error: info.unsaved })}
      </div>}
      <PrefRow id="Let assistants see your library" label={t("prefs.row.assistantLibrary")} help={t("prefs.row.assistantLibrary.hint")}>
        <PrefSwitch checked={library?.on ?? false} disabled={library === null}
                    onChange={(on) => void commands.assistantLibrarySet(on).then(setLibrary).catch(() => {})} />
      </PrefRow>
      {library?.on && library.folder && <div className="pref-hint assistant-folder">
        <span>{t("prefs.row.assistantLibrary.folder", { folder: library.folder })}</span>
        <button type="button" className="btn small" onClick={() => void commands.assistantLibrarySet(true).then(setLibrary).catch(() => {})}>
          {t("prefs.row.assistantLibrary.change")}
        </button>
      </div>}
      <AssistantApps ensureLibrary={ensureLibrary} />
      <PrefRow id="Assistant guide" label={t("prefs.row.assistant.guideLabel")}>
        <button type="button" className="btn small" onClick={() => void openUrl(GUIDE)}>{t("prefs.row.assistant.guide")}</button>
      </PrefRow>
    </PrefCard>
  );
}
