// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The connection code printed by the Immage Accelerator NAS installer:
// immage-accelerator:?url=<percent-encoded base URL>&key=<key>&root=<percent-encoded server folder>
const PREFIX = "immage-accelerator:?";
export const DEFAULT_SERVER_ROOT = "/photos";

export type ConnectionCode = { url: string; key: string; root: string };

// The origin of an http(s) server URL without credentials, query or fragment,
// or "" when the URL is not one the accelerator can use.
export function serverOrigin(url: string) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password
      && !parsed.search && !parsed.hash ? parsed.origin : "";
  } catch {
    return "";
  }
}

export function parseConnectionCode(text: string): ConnectionCode | null {
  const code = text.trim();
  if (!code.startsWith(PREFIX)) return null;
  const params = new URLSearchParams(code.slice(PREFIX.length));
  const url = (params.get("url") ?? "").trim();
  const key = (params.get("key") ?? "").trim();
  if (!serverOrigin(url) || !key) return null;
  const root = (params.get("root") ?? "").trim() || DEFAULT_SERVER_ROOT;
  return { url, key, root };
}
