// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import settings from "./settings";

// (experimental: off until turned on) whether Auto Cull logs the sets the user reviews and learns from them (cull_cmds.rs `learn_on` reads the same key)
const KEY = "immage.cullLearn";
export function loadCullLearn(): boolean {
  try { return ["1", "true"].includes(settings.get(KEY) ?? ""); } catch { return false; }
}
export function storeCullLearn(on: boolean) {
  try { settings.set(KEY, on ? "1" : "0"); void settings.flush(); } catch { /* not kept */ }
}
