// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// errors the page could not handle, logged in webview.log (app_cmds.rs,
// page_error): a component that threw while drawing (ErrorBoundary.tsx), and
// uncaught errors and rejections. repeats of one message are dropped and the
// count is capped, so a loop cannot flood the log
import { commands } from "./commands";

const MAX_LOGGED = 20;
const seen = new Set<string>();

export type PageErrorKind = "react" | "error" | "rejection";

export function reportPageError(kind: PageErrorKind, error: unknown, component = "") {
  const err = error as { message?: unknown; stack?: unknown } | null;
  const message = String(err?.message ?? error);
  const key = `${kind}|${message}`;
  if (seen.has(key) || seen.size >= MAX_LOGGED) return;
  seen.add(key);
  commands.pageError(kind, message, String(err?.stack ?? ""), component).catch(() => {});
}

// the text Copy details puts on the clipboard, for a bug report
export function pageErrorDetails(error: unknown, component: string, build: string) {
  const err = error as { message?: unknown; stack?: unknown } | null;
  return [`Immage ${build}`, String(err?.message ?? error), String(err?.stack ?? ""), component.trim()]
    .filter(Boolean).join("\n\n");
}

export function logPageErrors() {
  window.addEventListener("error", (e) => reportPageError("error", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => reportPageError("rejection", e.reason));
}
