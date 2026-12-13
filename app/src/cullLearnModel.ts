// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import type { Standing } from "./bindings";

// the fewest reviewed sets before anything is fitted (cull_learn.rs `MIN_SETS`)
export const LEARN_MIN_SETS = 40;

// which sentence says where the learning stands, and its numbers
export function learnLine(s: Standing | null, on: boolean): { key: string; args: Record<string, number> } {
  if (!on) return { key: "prefs.cullLearn.off", args: {} };
  if (!s || s.sets === 0) return { key: "prefs.cullLearn.none", args: {} };
  if (s.sets < LEARN_MIN_SETS) return { key: "prefs.cullLearn.collecting", args: { n: s.sets, need: LEARN_MIN_SETS - s.sets } };
  const args = { n: s.sets, held: s.heldOut, model: s.modelRight, planner: s.plannerRight };
  return { key: s.active ? "prefs.cullLearn.active" : "prefs.cullLearn.idle", args };
}
