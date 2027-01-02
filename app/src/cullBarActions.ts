// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Apply and Undo actions for CullReviewBar, kept out of the component so they
// can be tested without mounting the bar.
import type { CullApplyResult, CullChange, CullPlan } from "./commands";
import { errorText } from "./cullError";
import type { CullDefaults } from "./cullModel";
import { formatNumber, t } from "./i18n";

export type CullBarNote = { kind: "applied" | "undone" | "error"; text: string; skipped?: string[] };

export interface CullBarActionDeps {
  sessionId: number;
  isBusy: () => boolean;
  setBusy: (busy: boolean) => void;
  setNote: (note: CullBarNote | null) => void;
  onChanges: (changes: CullChange[]) => void;
  loadDefaults: () => CullDefaults;
  storeDefaults: (defaults: CullDefaults) => void;
  runApply: (sessionId: number, kind: "apply" | "undo", work: () => Promise<CullApplyResult>) => Promise<CullApplyResult>;
  cullApply: (sessionId: number, opts: { reject: boolean; highlightRating: number | null; highlightLabel: number | null; tagSets?: boolean; colorSets?: boolean }) => Promise<CullApplyResult>;
  cullUndo: (sessionId: number) => Promise<CullApplyResult>;
  cullSession: (sessionId: number) => Promise<CullPlan | null>;
  updatePlan: (plan: CullPlan) => void;
  editsDone: () => Promise<unknown>;  // when the review edits still being sent are through
  isOpen: () => boolean;              // whether the review of `sessionId` is still on show
  announce: (text: string) => void;   // says it outside the bar
}

export function createCullBarActions(deps: CullBarActionDeps) {
  // the end of an Apply or Undo; when the user left the review meanwhile, only trouble is worth saying
  const tell = (note: CullBarNote) => {
    if (deps.isOpen()) deps.setNote(note);
    else if (note.kind === "error") deps.announce(note.text);
    else if (note.skipped?.length) deps.announce([note.text, ...note.skipped].join(" "));
  };

  async function finish(r: CullApplyResult, kind: "applied" | "undone", text: string) {
    deps.onChanges(r.changes);
    const skipped = r.skipped.map((s) => `${s.path.split(/[\\/]/).pop()}: ${errorText(s.error)}`);
    tell({ kind, text: skipped.length ? `${text} ${t("cull.panel.skippedCount", { n: formatNumber(skipped.length) })}` : text, skipped });
    const next = await deps.cullSession(deps.sessionId);
    if (next) deps.updatePlan(next);
  }

  async function apply(rating: number, label: number, tagSets = false, colorSets = false) {
    if (deps.isBusy()) return;
    deps.setBusy(true); deps.setNote(null);
    try {
      deps.storeDefaults({ ...deps.loadDefaults(), highlightRating: rating, highlightLabel: label, tagSets, colorSets });
      await deps.editsDone();
      const r = await deps.runApply(deps.sessionId, "apply", () => deps.cullApply(deps.sessionId, {
        reject: true, highlightRating: rating || null, highlightLabel: label || null, tagSets, colorSets,
      }));
      await finish(r, "applied", r.byYou > 0 ? t("cull.panel.appliedEdits", { rejected: formatNumber(r.rejected), n: r.byYou })
        : t("cull.panel.applied", { rejected: formatNumber(r.rejected), highlighted: formatNumber(r.highlighted) }));
    } catch (e) { tell({ kind: "error", text: t("cull.panel.failed", { error: errorText(e) }) }); }
    finally { deps.setBusy(false); }
  }

  async function undo() {
    if (deps.isBusy()) return;
    deps.setBusy(true); deps.setNote(null);
    try {
      await deps.editsDone();
      const r = await deps.runApply(deps.sessionId, "undo", () => deps.cullUndo(deps.sessionId));
      await finish(r, "undone", t("cull.panel.undone", { n: formatNumber(r.restored) }));
    } catch (e) { tell({ kind: "error", text: t("cull.panel.failed", { error: errorText(e) }) }); }
    finally { deps.setBusy(false); }
  }

  return { apply, undo };
}
