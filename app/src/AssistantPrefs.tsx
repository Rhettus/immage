// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences > General > AI assistant: the switch that lets an assistant
// (`immage mcp`) edit the photo open in this window, its state, and the
// command that adds Immage to the assistant
import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AssistantInfo } from "./bindings";
import { commands } from "./commands";
import { useAssistantInfo } from "./assistantInfo";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { IS_MAC } from "./keys";
import { t } from "./i18n";

const GUIDE = "https://github.com/Rhettus/immage/blob/main/app/docs/ai-assistant.md";

// the command for Claude Code on this system. without Immage's own path
// (`assistant_program`), an example the user has to change
function setupCommand(own: string | null) {
  const windows = /Windows/.test(navigator.userAgent);
  const program = own ?? (IS_MAC ? "/Applications/Immage.app/Contents/MacOS/immage"
    : windows ? "\"C:\\path\\to\\immage-cli.exe\"" : "/path/to/Immage.AppImage");
  return `claude mcp add immage -- ${program} mcp`;
}

export function AssistantPrefs() {
  const { info, setInfo, refresh } = useAssistantInfo();
  const [busy, setBusy] = useState(false);
  // a switch that failed, and the state it left: a later state replaces it
  const [failed, setFailed] = useState<{ error: string; info: AssistantInfo | null } | null>(null);
  const failure = failed && failed.info === info ? failed.error : null;
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [program, setProgram] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    void commands.assistantProgram().then((p) => { if (!gone) setProgram(p); }).catch(() => {});
    return () => { gone = true; };
  }, []);
  const command = setupCommand(program);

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

  async function copy() {
    const input = field.current;
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      // no clipboard access: leave the command selected to copy by hand
      input?.focus();
      input?.select();
      try { if (!document.execCommand("copy")) return; } catch { return; }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const status = failure !== null ? t("prefs.row.assistant.error", { error: failure })
    : info?.status === "otherWindow" ? t("prefs.row.assistant.otherWindow")
    : info?.status === "error" ? t("prefs.row.assistant.error", { error: info.error ?? "" })
    : info?.status === "serving" ? t(info.client ? "prefs.row.assistant.connected" : "prefs.row.assistant.serving", { client: info.client ?? "" })
    : null;
  const bad = failure !== null || info?.status === "otherWindow" || info?.status === "error";

  return (
    <PrefCard title={t("prefs.card.assistant")} card="assistant">
      <PrefRow id="Let an assistant edit the open photo" label={t("prefs.row.assistant")} hint={t("prefs.row.assistant.hint")}>
        <PrefSwitch checked={info?.on ?? false} disabled={!info || busy} onChange={(on) => void toggle(on)} />
      </PrefRow>
      {status && <div className={`pref-hint assistant-status${bad ? " warn" : ""}`} role="status">{status}</div>}
      {info?.unsaved != null && <div className="pref-hint assistant-status warn" role="alert">
        {t(info.on ? "prefs.row.assistant.unsavedOn" : "prefs.row.assistant.unsavedOff", { error: info.unsaved })}
      </div>}
      <PrefRow id="Assistant setup command" label={t("prefs.row.assistant.command")} hint={t(program === null ? "prefs.row.assistant.commandHintPath" : "prefs.row.assistant.commandHint")}>
        <div className="copy-field">
          <input ref={field} className="field" readOnly value={command} dir="ltr"
                 aria-label={t("prefs.row.assistant.command")} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn small" onClick={() => void copy()}>
            {t(copied ? "prefs.row.assistant.copied" : "prefs.row.assistant.copy")}
          </button>
        </div>
      </PrefRow>
      <PrefRow id="Assistant guide" label={t("prefs.row.assistant.guideLabel")}>
        <button type="button" className="btn small" onClick={() => void openUrl(GUIDE)}>{t("prefs.row.assistant.guide")}</button>
      </PrefRow>
    </PrefCard>
  );
}
