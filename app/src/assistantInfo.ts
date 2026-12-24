// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What Preferences and the toolbar show of the assistant link: Rust's
// `assistant-state` events (assistant_window.rs) after one first read
import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { commands } from "./commands";
import type { AssistantInfo } from "./bindings";

// the link's state, null until the first read; `refresh` reads it again and
// returns it (after a failed switch the link may still have changed)
export function useAssistantInfo() {
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  useEffect(() => {
    let gone = false;
    const off = listen<AssistantInfo>("assistant-state", (e) => { if (!gone && e.payload) setInfo(e.payload); });
    void commands.assistantWindow().then((i) => { if (!gone) setInfo((cur) => cur ?? i); }).catch(() => {});
    return () => { gone = true; void off.then((f) => f()).catch(() => {}); };
  }, []);
  const refresh = useCallback(async () => {
    try {
      const i = await commands.assistantWindow();
      setInfo(i);
      return i;
    } catch { return null; }
  }, []);
  return { info, setInfo, refresh };
}
