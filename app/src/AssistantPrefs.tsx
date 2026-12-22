// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences > General > AI assistant: the switch that lets an assistant
// (`immage mcp`) edit the photo open in this window, its state, and the
// command that adds Immage to the assistant
import { useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "./commands";
import { useAssistantInfo } from "./assistantInfo";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { IS_MAC } from "./keys";
import { t } from "./i18n";

const GUIDE = "https://github.com/Rhettus/immage/blob/main/app/docs/ai-assistant.md";

// the command for Claude Code on this system: the path of Immage's program
// is the part the user may have to change
function setupCommand() {
  const windows = /Windows/.test(navigator.userAgent);
  const program = IS_MAC ? "/Applications/Immage.app/Contents/MacOS/immage"
    : windows ? "\"C:\\path\\to\\immage-cli.exe\"" : "/path/to/Immage.AppImage";
  return `claude mcp add immage -- ${program} mcp`;
}

export function AssistantPrefs() {
  const { info, setInfo, refresh } = useAssistantInfo();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const command = setupCommand();

  async function toggle(on: boolean) {
    setBusy(true);
    setFailure(null);
    try {
      setInfo(await commands.assistantWindowSet(on));
    } catch (e) {
      // the link may have changed whatever the answer (a slow Off outlasts
      // the wait for its answer): show what it is now
      const now = await refresh();
      if (!now || now.on !== on) setFailure(String(e));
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
      <PrefRow id="Assistant setup command" label={t("prefs.row.assistant.command")} hint={t("prefs.row.assistant.commandHint")}>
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
