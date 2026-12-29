// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// whether the quick start guide (Tour.tsx) was finished
import { settings } from "./settings";

const TOUR_KEY = "immage.tour.done";
export const tourSeen = () => { try { return settings.get(TOUR_KEY) === "1"; } catch { return false; } };
export const setTourSeen = (seen: boolean) => {
  try { if (seen) settings.set(TOUR_KEY, "1"); else settings.remove(TOUR_KEY); } catch { /* as it was */ }
};
