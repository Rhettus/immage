// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The toolbar's mark that an assistant is connected: a spinner while it works,
// and a popover with who it is and Turn off, which disconnects it and turns
// the Preferences switch off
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
  const { at, close, toggle, box, menu } = useCardMenu();
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => watchAssistantWait(setWaiting), []);
  const connected = info?.status === "serving" && info.client !== null;
  useEffect(() => { if (!connected && at) close(); }, [connected]);
  const tool = useRef<HTMLButtonElement>(null);
  const off = useRef<HTMLButtonElement>(null);
  // the popover is at the end of the page: focus goes to Turn off, and back
  // to the toolbar unless the user has moved it elsewhere
  useEffect(() => {
    if (!at) return;
    off.current?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (!now || now === document.body) tool.current?.focus({ preventScroll: true });
    };
  }, [at]);
  // the notice goes when the user finishes the Auto, or the assistant leaves
  useEffect(() => {
    if (!waiting) return;
    recheckAssistantWait(connected);
    if (!connected || !at) return;
    const timer = window.setInterval(() => recheckAssistantWait(true), 500);
    return () => window.clearInterval(timer);
  }, [waiting, connected, at]);
  if (!info || !connected) return null;

  async function turnOff() {
    setBusy(true);
    try {
      setInfo(await commands.assistantWindowSet(false));
      close();
    } catch {
      // a slow Off outlasts the wait for its answer: the link is read again
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const name = clip(info.client ?? "");
  return (
    <span className="assistant-indicator" ref={box}>
      <button ref={tool} type="button" className={`tool${at ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={!!at}
              aria-label={t("app.assistant.label")} title={t("app.assistant.label")} onClick={(e) => toggle(e)}>
        {info.running ? <span className="assistant-spinner" aria-hidden="true" /> : <Bot size={16} strokeWidth={1.8} />}
      </button>
      {at && createPortal(
        <div ref={menu} className="context-menu assistant-menu" role="dialog" aria-label={t("app.assistant.label")} onKeyDown={menuKeys}
             style={{ position: "fixed", left: at.x, top: at.y }}>
          <div className="assistant-line">{t("app.assistant.connected", { client: name })}</div>
          <div className="assistant-line assistant-sub" role="status">
            {t(info.running ? "app.assistant.working" : "app.assistant.idle")}
          </div>
          {waiting && <div className="assistant-line assistant-sub warn" role="status">{t("app.assistant.waitAuto")}</div>}
          <button ref={off} type="button" disabled={busy} onClick={() => void turnOff()}>{t("app.assistant.turnOff")}</button>
        </div>, document.body)}
    </span>
  );
}
