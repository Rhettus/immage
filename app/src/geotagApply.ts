// Copyright (C) 2026 the Immage authors

// Ordered, concurrency-1 Apply/Retry and metadata Undo coordinators. The page
// supplies current eligibility, epoch and one-photo writes; this module owns
// the common attempt boundary, candidate selection, Stop, frozen snapshots and
// stale-run identities. No React, filesystem, network or engine calls live here.
import {
  ordinaryAttempt,
  reviewedAttempt,
  geotagTargetKey,
  pendingUndoTargets,
  sameFullGeolocation,
  type GeoCoordinates,
  type GeotagDraftTarget,
  type GeotagEligibility,
  type GeotagReply,
  type GeotagSkipReason,
  type GeotagUndoReply,
  type GeotagUndoTarget,
} from "./geotagModel";
import { adaptGeotagReply, adaptGeotagUndoReply, type GeotagWireReply } from "./geotagWire";
import {
  beginGeotagAttempt,
  beginGeotagRun,
  finishGeotagRun,
  geotagOperationActive,
  geotagState,
  recordGeotagOutcome,
  recordGeotagUndoOutcome,
  stopGeotagRun,
} from "./geotagStore";

export type GeotagApplyIO = {
  epoch(): number;
  eligibility(target: GeotagDraftTarget): GeotagEligibility;
  /** The page's frozen plan, so its activity total and this run cannot differ. */
  candidates?: readonly string[];
  /** proposed is the frozen group payload captured at attempt start. */
  write(target: GeotagDraftTarget, epoch: number, proposed: GeoCoordinates): Promise<GeotagWireReply>;
  stopped?(): boolean;
  progress?(completed: number, total: number): void;
};

export type GeotagUndoIO = {
  epoch(): number;
  write(target: GeotagUndoTarget, epoch: number): Promise<GeotagWireReply>;
  stopped?(): boolean;
  progress?(completed: number, total: number): void;
};

export type GeotagUndoSelection = readonly string[] | { candidates: readonly string[] };

const keyOf = (target: GeotagDraftTarget | GeotagUndoTarget) => geotagTargetKey(target);
const stopped = (io: { stopped?(): boolean }) => io.stopped?.() ?? false;
const errorReason = (error: unknown) => error instanceof Error ? error.message : String(error);
const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

const skipCategory = (eligibility: GeotagEligibility): GeotagSkipReason => {
  if (eligibility === "remote" || eligibility === "video" || eligibility === "index-only") return eligibility;
  return "located";
};

const currentEpoch = (io: { epoch(): number }): number | null => {
  try {
    const epoch = io.epoch();
    return Number.isFinite(epoch) && epoch > 0 ? epoch : null;
  } catch {
    return null;
  }
};

const selectionKeys = (selection: GeotagUndoSelection | undefined): readonly string[] | null => {
  if (selection === undefined) return null;
  return Array.isArray(selection)
    ? selection as readonly string[]
    : (selection as { candidates: readonly string[] }).candidates;
};

/** An explicit Undo key authorizes a retained outcome, except unknown (which
 * needs a re-read) and an unreviewed conflict (whose review must move the
 * baseline through reviewGeotagUndoConflict first). */
const explicitUndoCandidate = (target: GeotagUndoTarget): boolean => {
  const outcome = target.outcome;
  if (outcome.status === "unknown") return false;
  if (outcome.status === "conflicted") return outcome.reviewed === true;
  return true;
};

/** The exact ordered candidate list shared by the activity row and coordinator. */
export function planGeotagApply(
  mode: "apply" | "retry",
  eligibility: (target: GeotagDraftTarget) => GeotagEligibility,
  epoch?: number,
): string[] {
  if (geotagOperationActive()) return [];
  const draft = geotagState().draft;
  if (!draft) return [];
  return draft.targets.flatMap((target) => {
    // A stale snapshot needs its authoritative re-read; it is not an offered
    // write and must not stop later current-epoch candidates.
    if (epoch !== undefined && target.epoch !== epoch) return [];
    const attempt = mode === "apply"
      ? ordinaryAttempt(target, eligibility(target))
      : reviewedAttempt(target, eligibility(target));
    return attempt === "blocked" ? [] : [keyOf(target)];
  });
}

/** Apply or reviewed Retry. Resolves after the in-flight write and Stop settle. */
export async function runGeotagApply(mode: "apply" | "retry", io: GeotagApplyIO): Promise<number | null> {
  if (geotagOperationActive()) return null;
  const draft = geotagState().draft;
  if (!draft) return null;
  const available = new Set(draft.targets.map(keyOf));
  const runEpoch = currentEpoch(io);
  const planned = [...new Set(io.candidates ?? planGeotagApply(mode, io.eligibility))]
    .filter((key) => available.has(key));
  if (!planned.length) return null;
  const id = beginGeotagRun(mode, planned);
  if (id === null) return null;
  const total = planned.length;
  let completed = 0;
  io.progress?.(0, total);
  const progress = () => io.progress?.(++completed, total);

  for (const key of planned) {
    const run = geotagState().run;
    if (!run || run.id !== id || run.status !== "applying") break;
    if (stopped(io)) {
      stopGeotagRun("stopped", id);
      break;
    }
    const snapshot = run.targets.find((target) => keyOf(target) === key);
    if (!snapshot || !("expected" in snapshot)) break;
    const target = snapshot as GeotagDraftTarget;
    // A reassigned row must not inherit an old attempt. A missing draft row is
    // different: the frozen snapshot still owns the reply and its Undo value.
    const current = geotagState().draft?.targets.find((candidate) => keyOf(candidate) === key);
    if (current && current.revision !== target.revision) {
      if (beginGeotagAttempt(id, key)) {
        recordGeotagOutcome(key, { status: "not-attempted", reason: "request-refused" }, id);
        progress();
      }
      continue;
    }
    const epoch = currentEpoch(io);
    if (epoch !== runEpoch) {
      // The engine changed during this run, not merely before one old snapshot.
      // Stop all later work rather than writing against a new library generation.
      if (beginGeotagAttempt(id, key)) {
        recordGeotagOutcome(key, { status: "not-attempted", reason: "engine-restarted" }, id);
        progress();
      }
      stopGeotagRun("engine-restarted", id);
      break;
    }
    if (epoch !== target.epoch) {
      // This row alone still needs an authoritative read. Later rows whose
      // snapshots belong to the run epoch remain valid and continue.
      if (beginGeotagAttempt(id, key)) {
        recordGeotagOutcome(key, { status: "not-attempted", reason: "engine-restarted" }, id);
        progress();
      }
      continue;
    }
    const eligibility = io.eligibility(target);
    const attempt = mode === "apply" ? ordinaryAttempt(target, eligibility) : reviewedAttempt(target, eligibility);
    if (attempt === "blocked") {
      if (beginGeotagAttempt(id, key)) {
        recordGeotagOutcome(key, { status: "not-attempted", reason: "request-refused" }, id);
        progress();
      }
      continue;
    }
    if (attempt === "unchanged" || attempt === "skip") {
      if (!beginGeotagAttempt(id, key)) break;
      if (attempt === "unchanged") {
        recordGeotagOutcome(key, { status: "unchanged" }, id);
      } else {
        recordGeotagOutcome(key, {
          status: "skipped", category: skipCategory(eligibility),
          ...(mode === "retry" ? { reviewed: true } : {}),
        }, id);
      }
      progress();
      continue;
    }

    if (!target.expected.known) {
      if (beginGeotagAttempt(id, key)) {
        recordGeotagOutcome(key, { status: "failed", reason: "baseline-unknown" }, id);
        progress();
      }
      continue;
    }
    if (!beginGeotagAttempt(id, key)) break;
    let reply: GeotagReply;
    try {
      // Never substitute the newer current epoch for the frozen snapshot epoch.
      reply = adaptGeotagReply(await io.write(target, target.epoch, run.proposals[key]));
    } catch (error) {
      // An IPC failure can follow a partial send; only the engine's explicit
      // pre-send refusal is not-attempted. Everything else needs a re-read.
      reply = { status: "unknown", reason: errorReason(error) };
    }
    recordGeotagOutcome(key, reply, id);
    progress();
    const recordedStatus = geotagState().run?.results[key];
    if (recordedStatus === "unknown" || reply.status === "unknown") {
      stopGeotagRun("unknown-stop", id);
      break;
    }
    if (reply.status === "not-attempted" && reply.reason === "engine-restarted") {
      stopGeotagRun("engine-restarted", id);
      break;
    }
  }
  finishGeotagRun(id);
  return id;
}

const undoReply = (wire: GeotagWireReply, target: GeotagUndoTarget): GeotagUndoReply => {
  const reply = adaptGeotagUndoReply(wire, target.before);
  // An applied restoring reply is also accepted only with a full matching
  // after value; malformed success must not erase the retained Undo target.
  if (wire.outcome === "applied"
    && (!hasOwn(wire, "after") || !sameFullGeolocation(wire.after, target.before))) {
    return { status: "unknown", reason: "undo-after-mismatch" };
  }
  return reply;
};

/** The exact Undo candidate list; retained outcomes require explicit keys,
 * and an unreviewed conflict is never planned, not even by explicit selection. */
export function planGeotagUndo(selection?: GeotagUndoSelection, epoch?: number): string[] {
  if (geotagOperationActive()) return [];
  const entry = geotagState().undo;
  if (!entry) return [];
  const selected = selectionKeys(selection);
  const current = (target: GeotagUndoTarget) => epoch === undefined || target.epoch === epoch;
  return selected
    ? [...new Set(selected)].filter((key) => entry.targets.some((target) =>
      keyOf(target) === key && current(target) && explicitUndoCandidate(target)))
    : pendingUndoTargets(geotagState()).filter(current).map(keyOf);
}

/**
 * Metadata Undo through the common run state. With no selection only pending
 * targets are planned. Passing keys is an explicit decision to retry retained
 * failed/not-attempted/unchanged outcomes, or a conflict whose review moved
 * its baseline; unknown needs a re-read and an unreviewed conflict is refused.
 */
export async function runGeotagUndo(
  io: GeotagUndoIO,
  selection?: GeotagUndoSelection,
): Promise<number | null> {
  if (geotagOperationActive()) return null;
  const entry = geotagState().undo;
  if (!entry) return null;
  const runEpoch = currentEpoch(io);
  const planned = planGeotagUndo(selection);
  if (!planned.length) return null;
  const id = beginGeotagRun("undo", planned);
  if (id === null) return null;
  const total = planned.length;
  let completed = 0;
  io.progress?.(0, total);
  const progress = () => io.progress?.(++completed, total);

  for (const key of planned) {
    const run = geotagState().run;
    if (!run || run.id !== id || run.status !== "applying") break;
    if (stopped(io)) {
      stopGeotagRun("stopped", id);
      break;
    }
    const snapshot = run.targets.find((target) => keyOf(target) === key);
    if (!snapshot || "expected" in snapshot) break;
    const target = snapshot as GeotagUndoTarget;
    const epoch = currentEpoch(io);
    if (epoch !== runEpoch) {
      if (beginGeotagAttempt(id, key)) {
        recordGeotagUndoOutcome(key, { status: "not-attempted", reason: "engine-restarted" }, id);
        progress();
      }
      stopGeotagRun("engine-restarted", id);
      break;
    }
    if (epoch !== target.epoch) {
      if (beginGeotagAttempt(id, key)) {
        recordGeotagUndoOutcome(key, { status: "not-attempted", reason: "engine-restarted" }, id);
        progress();
      }
      continue;
    }
    if (!beginGeotagAttempt(id, key)) break;
    let reply: GeotagUndoReply;
    try {
      reply = undoReply(await io.write(target, target.epoch), target);
    } catch (error) {
      reply = { status: "unknown", reason: errorReason(error) };
    }
    recordGeotagUndoOutcome(key, reply, id);
    progress();
    if (reply.status === "unknown") {
      stopGeotagRun("unknown-stop", id);
      break;
    }
    if (reply.status === "not-attempted" && reply.reason === "engine-restarted") {
      stopGeotagRun("engine-restarted", id);
      break;
    }
  }
  finishGeotagRun(id);
  return id;
}
