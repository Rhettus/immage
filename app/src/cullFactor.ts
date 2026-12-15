// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// One line of a decision's "Why", in the user's language. The planner (cull_plan.rs) sends an id, a variant and
// arguments, and its own English text only for a session stored before those existed.
import type { CullFactor } from "./commands";
import { formatNumber, t } from "./i18n";

const KNOWN = new Set(["distinct", "duplicate", "crispness", "merit", "eyes", "eyesOpen", "closedKept", "eyesCheck", "learned"]);
// these never came without a worded form, so one with no arguments is still worded here (several have none: no face, models missing)
const WORDED_WITHOUT_ARGS = new Set(["eyes", "eyesOpen", "closedKept", "eyesCheck"]);

// an argument named num* is a number: shown with the decimals it was sent with, for the locale
function vars(args: { [k in string]: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    const n = Number(v);
    const dot = v.indexOf(".");
    out[k] = k.startsWith("num") && v !== "" && Number.isFinite(n)
      ? formatNumber(n, { minimumFractionDigits: dot < 0 ? 0 : v.length - dot - 1, maximumFractionDigits: dot < 0 ? 0 : v.length - dot - 1 })
      : v;
  }
  if (args.alikeKind) out.alike = t(`cull.factor.alike.${args.alikeKind === "similarity" ? "similarity" : "colors"}`, { value: out.numAlike ?? "" });
  return out;
}

export function factorText(f: Pick<CullFactor, "id" | "label" | "detail"> & Partial<Pick<CullFactor, "variant" | "args">>): { label: string; detail: string } {
  if (!KNOWN.has(f.id)) return { label: f.label, detail: f.detail };
  const label = t(`cull.factor.${f.id}.label`);
  // a session from before the arguments has only the planner's English detail
  if ((!f.args || Object.keys(f.args).length === 0) && !WORDED_WITHOUT_ARGS.has(f.id)) return { label, detail: f.detail };
  return { label, detail: t(`cull.factor.${f.id}.detail${f.variant ? `.${f.variant}` : ""}`, vars(f.args ?? {})) };
}
