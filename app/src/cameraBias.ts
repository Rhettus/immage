// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// whether the notice about the camera's exposure compensation
// (CameraBiasNotice.tsx) is still owed: "pending" or "done"
import { settings } from "./settings";
import { tourSeen } from "./tourSeen";

const KEY = "immage.cameraBiasNotice";

// at startup, before the quick start guide can be finished: only a profile
// that finished it in an earlier run comes from before the change
export function startCameraBiasNotice(): void {
  try { if (settings.get(KEY) === null) settings.set(KEY, tourSeen() ? "pending" : "done"); } catch { /* not kept */ }
}
export function cameraBiasNoticePending(): boolean {
  try { return settings.get(KEY) === "pending"; } catch { return false; }
}
export function cameraBiasNoticeDone(): void {
  try { settings.set(KEY, "done"); } catch { /* not kept */ }
}

// the exposure compensation a photo was shot with, 0 for none or unknown
// (darktable's unset values are huge)
export const shotBias = (ev: number | undefined): number =>
  ev !== undefined && Number.isFinite(ev) && Math.abs(ev) >= 0.05 && Math.abs(ev) < 1e30 ? ev : 0;
