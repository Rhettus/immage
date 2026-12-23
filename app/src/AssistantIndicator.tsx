// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The toolbar's mark that an assistant is connected: a spinner while it works,
// and a popover with who it is and Turn off, which disconnects it and turns
// the Preferences switch off. It stays, as a warning, when that Turn off could
// not be saved: the next start would let assistants in again
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bot } from "lucide-react";
import { commands } from "./commands";
import { useAssistantInfo } from "./assistantInfo";
import { recheckAssistantWait, watchAssistantWait } from "./assistantLive";
import { menuKeys, useCardMenu } from "./cardMenu";
import { t } from "./i18n";

// an assistant's own name for itself is plain text of any length
const NAME_MAX = 40;
const clip = (s: string) => (s.length > NAME_MAX ? s.slice(0, NAME_MAX - 1) + "…" : s);

export function AssistantIndicator() {
  const { info, setInfo, refresh } = useAssistantInfo();
  const [waiting, setWaiting] = useState(false);
  // placed again when a line comes or goes
  const { at, close, toggle, box, menu } = useCardMenu(`${waiting} ${info?.unsaved}`);
  const [busy, setBusy] = useState(false);
  useEffect(() => watchAssistantWait(setWaiting), []);
  const connected = info?.status === "serving" && info.client !== null;
  const unsavedOff = !!info && !info.on && info.unsaved !== null;
  const shown = connected || unsavedOff;
  // not while Turn off runs: the popover shows whether it was saved
  useEffect(() => { if (!shown && !busy && at) close(); }, [shown, busy]);
  const tool = useRef<HTMLButtonElement>(null);
  const off = useRef<HTMLButtonElement>(null);
  // the popover is at the end of the page: focus goes to Turn off, and back
  // to the toolbar unless the user has moved it elsewhere
  useEffect(() => {
    if (!at) return;
    return () => {
      const now = document.activeElement;
      if (!now || now === document.body) tool.current?.focus({ preventScroll: true });
    };
  }, [at]);
  useEffect(() => { if (at && !busy) off.current?.focus({ preventScroll: true }); }, [at, busy]);
  // the notice goes when the user finishes the Auto, or the assistant leaves
  useEffect(() => {
    if (!waiting) return;
    recheckAssistantWait(connected);
    if (!connected || !at) return;
    const timer = window.setInterval(() => recheckAssistantWait(true), 500);
    return () => window.clearInterval(timer);
  }, [waiting, connected, at]);
  // Turn off takes the link down before it is saved: the popover stays for that
  if (!info || (!shown && !busy)) return null;

  async function turnOff() {
    setBusy(true);
    try {
      const now = await commands.assistantWindowSet(false);
      setInfo(now);
      if (now.unsaved === null) close();
    } catch {
      // a slow Off outlasts the wait for its answer: the link is read again
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const name = clip(info.client ?? "");
  const label = t(unsavedOff ? "app.assistant.unsavedLabel" : "app.assistant.label");
  return (
    <span className="assistant-indicator" ref={box}>
      <button ref={tool} type="button" className={`tool${at ? " on" : ""}${unsavedOff ? " warn" : ""}`} aria-haspopup="dialog" aria-expanded={!!at}
              aria-label={label} title={label} onClick={(e) => toggle(e)}>
        {info.running ? <span className="assistant-spinner" aria-hidden="true" /> : <Bot size={16} strokeWidth={1.8} />}
      </button>
      {at && createPortal(
        <div ref={menu} className="context-menu assistant-menu" role="dialog" aria-label={label} onKeyDown={menuKeys}
             style={{ position: "fixed", left: at.x, top: at.y }}>
          {connected && <div className="assistant-line">{t("app.assistant.connected", { client: name })}</div>}
          {connected && <div className="assistant-line assistant-sub" role="status">
            {t(info.running ? "app.assistant.working" : "app.assistant.idle")}
          </div>}
          {info.unsaved !== null && <div className="assistant-line warn" role="alert">
            {t(info.on ? "prefs.row.assistant.unsavedOn" : "prefs.row.assistant.unsavedOff", { error: info.unsaved })}
          </div>}
          {connected && waiting && <div className="assistant-line assistant-sub warn" role="status">{t("app.assistant.waitAuto")}</div>}
          <button ref={off} type="button" disabled={busy} onClick={() => void turnOff()}>{t("app.assistant.turnOff")}</button>
        </div>, document.body)}
    </span>
  );
}
