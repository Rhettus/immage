// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences > General > AI assistant > Connect AI apps: one row per AI app
// found on this computer, with a button that adds Immage to its MCP servers
// or takes it out (assistant_clients.rs), and the command for any other app
import { useEffect, useRef, useState } from "react";
import type { AssistantClient } from "./bindings";
import { commands } from "./commands";
import { PrefHelp, PrefRow } from "./PrefsUI";
import { IS_MAC } from "./keys";
import { t } from "./i18n";

// the command for Claude Code on this system. without Immage's own path
// (`assistant_program`), an example the user has to change
function setupCommand(own: string | null) {
  const windows = /Windows/.test(navigator.userAgent);
  const program = own ?? (IS_MAC ? "/Applications/Immage.app/Contents/MacOS/immage"
    : windows ? "\"C:\\path\\to\\immage-cli.exe\"" : "/path/to/Immage.AppImage");
  return `claude mcp add immage -- ${program} mcp`;
}

function stateText(c: AssistantClient) {
  switch (c.state) {
    case "connected": return t("prefs.row.assistantApps.connected");
    case "otherPath": return t("prefs.row.assistantApps.otherPath");
    case "unreadable": return t("prefs.row.assistantApps.unreadable", { error: c.error ?? "" });
    default: return t("prefs.row.assistantApps.notConnected");
  }
}

// `ensureLibrary` turns on Let assistants see your library: the tools an app
// gets need it
export function AssistantApps({ ensureLibrary }: { ensureLibrary: () => Promise<void> }) {
  const [clients, setClients] = useState<AssistantClient[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // apps changed in this visit, to ask for a restart; and the last failure
  const [changed, setChanged] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<{ id: string; error: string } | null>(null);
  const [program, setProgram] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let gone = false;
    void commands.assistantClients().then((c) => { if (!gone) setClients(c); }).catch(() => { if (!gone) setClients([]); });
    void commands.assistantProgram().then((p) => { if (!gone) setProgram(p); }).catch(() => {});
    return () => { gone = true; };
  }, []);
  const command = setupCommand(program);

  async function act(c: AssistantClient, connect: boolean) {
    setBusy(c.id);
    setFailed(null);
    try {
      if (connect) await ensureLibrary();
      const now = connect ? await commands.assistantClientConnect(c.id) : await commands.assistantClientDisconnect(c.id);
      setClients((list) => list?.map((x) => (x.id === now.id ? now : x)) ?? null);
      setChanged((s) => new Set(s).add(c.id));
    } catch (e) {
      setFailed({ id: c.id, error: String(e) });
    } finally {
      setBusy(null);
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

  const found = clients?.filter((c) => c.installed) ?? [];
  const missing = clients?.filter((c) => !c.installed) ?? [];

  return (
    <div className="assistant-apps" data-pref-label="Connect AI apps">
      <div className="assistant-apps-head">
        <span className="pref-label-heading">{t("prefs.row.assistantApps")}<PrefHelp label={t("prefs.row.assistantApps")}>{t("prefs.row.assistantApps.hint")}</PrefHelp></span>
      </div>
      {clients !== null && found.length === 0 && <div className="pref-hint">{t("prefs.row.assistantApps.none")}</div>}
      {found.map((c) => {
        const on = c.state === "connected";
        const note = failed?.id === c.id ? t("prefs.row.assistantApps.failed", { error: failed.error })
          : changed.has(c.id) && c.restart && c.state !== "unreadable"
            ? t("prefs.row.assistantApps.restart", { app: c.name }) : null;
        return (
          <PrefRow key={c.id} id={`Connect ${c.name}`} label={c.name}
                   summary={<>
                     <span className={c.state === "unreadable" || c.state === "otherPath" ? "warn" : on ? "good" : undefined}>{stateText(c)}</span>
                     {note && <><br /><span className={failed?.id === c.id ? "warn" : undefined} role="status">{note}</span></>}
                   </>}>
            <button type="button" className="btn small" title={c.config} disabled={busy !== null || c.state === "unreadable"}
                    onClick={() => void act(c, !on)}
                    aria-label={t(on ? "prefs.row.assistantApps.disconnectApp" : "prefs.row.assistantApps.connectApp", { app: c.name })}>
              {t(on ? "prefs.row.assistantApps.disconnect" : c.state === "otherPath" ? "prefs.row.assistantApps.update" : "prefs.row.assistantApps.connect")}
            </button>
          </PrefRow>
        );
      })}
      {missing.length > 0 && <div className="pref-hint assistant-apps-missing">
        {t("prefs.row.assistantApps.missing", { apps: missing.map((c) => c.name).join(", ") })}
      </div>}
      <details className="pref-reveal assistant-command">
        <summary>{t("prefs.row.assistantApps.showCommand")}
          <svg className="pref-reveal-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
        </summary>
        <div className="assistant-command-body">
          <span className="pref-hint">{t(program === null ? "prefs.row.assistant.commandHintPath" : "prefs.row.assistant.commandHint")}</span>
          <div className="copy-field">
            <input ref={field} className="field" readOnly value={command} dir="ltr"
                   aria-label={t("prefs.row.assistant.command")} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn small" onClick={() => void copy()}>
              {t(copied ? "prefs.row.assistant.copied" : "prefs.row.assistant.copy")}
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
