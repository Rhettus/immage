// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Chat in Books: the providers, the chat's settings (`immage.booksChat`) and
// the events of a turn (src-tauri/src/books_chat.rs). Only a model server on
// this computer is used. The tools are `immage mcp`'s book tools, run by the
// Rust side; the page only shows the steps.
import type { ChatSetup } from "../commands";
import settings from "../settings";

export type PresetId = "ollama" | "llamacpp" | "lmstudio" | "custom";

export type Preset = {
  id: PresetId;
  /** the server's address, which the user can change; always on this computer */
  base: string;
  /** a model to start with */
  model: string;
};

// local servers only: a server anywhere else is refused (books_chat.rs `local_base`)
export const PRESETS: Preset[] = [
  { id: "ollama", base: "http://localhost:11434/v1", model: "qwen2.5:7b" },
  { id: "llamacpp", base: "http://localhost:8080/v1", model: "" },
  { id: "lmstudio", base: "http://localhost:1234/v1", model: "" },
  { id: "custom", base: "http://localhost:8000/v1", model: "" },
];

export const presetOf = (id: string): Preset => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

/** the address is on this computer, as the Rust side checks it */
export function isLocal(base: string): boolean {
  try {
    const u = new URL(base.trim());
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password
      && (u.hostname === "localhost" || /^127\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname === "[::1]");
  } catch { return false; }
}

const KEY = "immage.booksChat";

export function loadSetup(): ChatSetup {
  try {
    const v = JSON.parse(settings.get(KEY) ?? "null") as Partial<ChatSetup> | null;
    if (v && typeof v.preset === "string") {
      const p = presetOf(v.preset);
      return { preset: p.id, baseUrl: typeof v.baseUrl === "string" && v.baseUrl ? v.baseUrl : p.base, model: typeof v.model === "string" ? v.model : p.model, seesPictures: v.seesPictures === true };
    }
  } catch { /* a damaged value starts over */ }
  const p = PRESETS[0];
  return { preset: p.id, baseUrl: p.base, model: p.model, seesPictures: false };
}

export function storeSetup(s: ChatSetup) {
  settings.set(KEY, JSON.stringify(s));
}

/** what a tool call came to (books_chat.rs `ToolSummary`) */
export type ToolSummary = {
  count: number | null;
  noun: "books" | "folders" | "photos" | "printers" | "people" | "versions" | null;
  title: string | null;
  pages: number | null;
  pictures: number;
  detail: string | null;
  book: string | null;
};

/** a `books-chat-event` (books_chat.rs `ChatPayload`) */
export type ChatEvent = { turn: number } & (
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; args: string }
  | { kind: "toolDone"; name: string; error: boolean; summary: ToolSummary }
  | { kind: "done"; note: "stopped" | "limit" | "cut" | null }
  | { kind: "error"; message: string }
);

export function onChatEvent(cb: (e: ChatEvent) => void): () => void {
  let off: (() => void) | null = null;
  let gone = false;
  void import("@tauri-apps/api/event").then(({ listen }) => listen<ChatEvent>("books-chat-event", (e) => cb(e.payload)))
    .then((u) => { if (gone) u(); else off = u; });
  return () => { gone = true; off?.(); };
}
