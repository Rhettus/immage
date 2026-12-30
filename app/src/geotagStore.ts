// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The bulk-geotag draft/outcome state that lives outside the panel, following
// tripStore's external in-memory store pattern: module-level state, listeners,
// useSyncExternalStore. No locks, filesystem, network or engine calls, and
// drafts are staged in memory only. The coordinator drives one attempt at a
// time; this store owns the atomic state transitions and frozen reply snapshots.
import { useSyncExternalStore } from "react";
import type { ImageEntry } from "./library";
import { geotagGroups, geotagTargetKey, geotagTargetProposal, sameCoordinates, sameFullGeolocation } from "./geotagModel";
import type {
  EngineGeolocation,
  GeoCoordinates,
  GeolocationValue,
  GeotagAuthoritativeRead,
  GeotagDraft,
  GeotagDraftGroup,
  GeotagDraftTarget,
  GeotagNotAttemptedReason,
  GeotagOutcome,
  GeotagReply,
  GeotagRun,
  GeotagRunResult,
  GeotagRunTarget,
  GeotagState,
  GeotagUndoEntry,
  GeotagUndoReply,
  GeotagUndoTarget,
} from "./geotagModel";

const UNKNOWN_BEFORE: EngineGeolocation = { known: false };
const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

const zeroCounts = (): GeotagRun["counts"] => ({
  applied: 0, unchanged: 0, skipped: 0, failed: 0, conflicted: 0, unknown: 0, notAttempted: 0,
});

let state: GeotagState = { draft: null, run: null, undo: null };
let runSerial = 0;
let groupSerial = 0;
let targetSerial = 0;
// The open attempt is cleared by finish/dismiss, or by Stop once no reply is
// in flight. A stopped run with an in-flight key therefore remains exclusive.
let activeRunId = 0;
const listeners = new Set<() => void>();

export const geotagState = (): GeotagState => state;

// Review is panel UI, not draft data. Keeping it beside the store lets a map
// pin and a draft row open the same dialog without mounting another owner.
let reviewId: number | null = null;
export const geotagReviewId = (): number | null => reviewId;
export function reviewGeotagGroup(id: number | null): void {
  if (reviewId === id) return;
  reviewId = id;
  listeners.forEach((listener) => listener());
}
const setState = (next: GeotagState) => {
  state = next;
  listeners.forEach((l) => l());
};

const subscribe = (on: () => void) => { listeners.add(on); return () => { listeners.delete(on); }; };
export const useGeotag = () => useSyncExternalStore(subscribe, geotagState);
export const useGeotagReview = () => useSyncExternalStore(subscribe, geotagReviewId);

/** True from begin until finish/dismiss, including a stopped in-flight reply. */
export function geotagOperationActive(snapshot: GeotagState = state): boolean {
  const run = snapshot.run;
  if (!run) return false;
  return run.status === "applying" || run.inFlight !== null
    || (snapshot === state && activeRunId === run.id);
}

export function geotagInFlightKey(): string | null {
  return state.run?.inFlight ?? null;
}

export function geotagActiveAttemptId(): number | null {
  return activeRunId || null;
}

const copyValue = (value: GeolocationValue | null | undefined): GeolocationValue | null | undefined =>
  value == null ? value : { ...value };

const copyEngine = (value: EngineGeolocation): EngineGeolocation => value.known
  ? { known: true, value: copyValue(value.value) as GeolocationValue | null }
  : { known: false };

const copyDraftOutcome = (outcome: GeotagOutcome): GeotagOutcome => {
  if (outcome.status === "conflicted") {
    return {
      ...outcome,
      ...(hasOwn(outcome, "current") ? { current: copyValue(outcome.current) as GeolocationValue | null | undefined } : {}),
    };
  }
  return { ...outcome };
};

const copyUndoOutcome = (outcome: GeotagUndoTarget["outcome"]): GeotagUndoTarget["outcome"] => {
  if (outcome.status === "conflicted") {
    return {
      ...outcome,
      ...(hasOwn(outcome, "current") ? { current: copyValue(outcome.current) as GeolocationValue | null | undefined } : {}),
    };
  }
  return { ...outcome };
};

const cloneDraftTarget = (target: GeotagDraftTarget): GeotagDraftTarget => ({
  ...target,
  ...(hasOwn(target, "authoritativeCurrent")
    ? { authoritativeCurrent: copyValue(target.authoritativeCurrent) as GeolocationValue | null | undefined }
    : {}),
  before: copyEngine(target.before),
  expected: copyEngine(target.expected),
  outcome: copyDraftOutcome(target.outcome),
});

const cloneUndoTarget = (target: GeotagUndoTarget): GeotagUndoTarget => ({
  ...target,
  before: copyValue(target.before) as GeolocationValue | null,
  after: copyValue(target.after) as GeolocationValue | null,
  outcome: copyUndoOutcome(target.outcome),
});

const cloneRunTarget = (target: GeotagRunTarget): GeotagRunTarget =>
  "expected" in target ? cloneDraftTarget(target) : cloneUndoTarget(target);

const findTarget = (draft: GeotagDraft, key: string) =>
  draft.targets.findIndex((target) => geotagTargetKey(target) === key);

const sameRevision = (a: { revision?: number }, b: { revision?: number }): boolean =>
  a.revision === b.revision;

/** Outcome patches advance the snapshot serial, rejecting reads started before them. */
const withTarget = (draft: GeotagDraft, index: number, patch: Partial<GeotagDraftTarget>): GeotagDraft => ({
  ...draft,
  targets: draft.targets.map((target, i) => {
    if (i !== index) return target;
    const next = { ...target, ...patch };
    return patch.revision === undefined ? { ...next, revision: ++targetSerial } : next;
  }),
});

const targetGroupId = (target: GeotagDraftTarget) => target.groupId ?? 0;

/** Drop empty place groups after Apply,Undo or reassignment, and retain a
 * fallback group for snapshots made before groups were introduced. */
const normalizeDraft = (draft: GeotagDraft | null): GeotagDraft | null => {
  if (!draft?.targets.length) return null;
  const ids = new Set(draft.targets.map(targetGroupId));
  const groups = geotagGroups(draft).filter((group) => ids.has(group.id));
  for (const id of ids) if (!groups.some((group) => group.id === id)) {
    groups.push({ id, proposed: draft.proposed });
  }
  return { ...draft, groups };
};

const withoutTarget = (draft: GeotagDraft, index: number): GeotagDraft | null =>
  normalizeDraft({ ...draft, targets: draft.targets.filter((_, i) => i !== index) });

const withResults = (run: GeotagRun, results: GeotagRun["results"]): GeotagRun => {
  const counts = zeroCounts();
  if (run.mode === "undo") counts.undone = 0;
  for (const status of Object.values(results)) {
    switch (status) {
      case "applied": counts.applied++; break;
      case "undone": counts.undone = (counts.undone ?? 0) + 1; break;
      case "unchanged": counts.unchanged++; break;
      case "skipped": counts.skipped++; break;
      case "failed": counts.failed++; break;
      case "conflicted": counts.conflicted++; break;
      case "unknown": counts.unknown++; break;
      case "not-attempted": counts.notAttempted++; break;
    }
  }
  return { ...run, results, counts };
};

const recordResult = (run: GeotagRun, key: string, status: GeotagRunResult): GeotagRun =>
  withResults(run, { ...run.results, [key]: status });

const matchingRun = (id: number | undefined, key: string, mode?: GeotagRun["mode"]): GeotagRun | null => {
  const run = state.run;
  if (!run || (mode !== undefined && run.mode !== mode) || !run.candidates.includes(key)) return null;
  return id === undefined || run.id === id ? run : null;
};

const runSnapshot = (run: GeotagRun, key: string): GeotagRunTarget | undefined =>
  run.targets.find((target) => geotagTargetKey(target) === key);

const mutableDraftIndex = (draft: GeotagDraft | null, snapshot: GeotagDraftTarget): number => {
  if (!draft) return -1;
  const index = findTarget(draft, geotagTargetKey(snapshot));
  return index >= 0 && sameRevision(draft.targets[index], snapshot) ? index : -1;
};

const mutableUndoIndex = (entry: GeotagUndoEntry | null, snapshot: GeotagUndoTarget): number => {
  if (!entry) return -1;
  const index = entry.targets.findIndex((target) => geotagTargetKey(target) === geotagTargetKey(snapshot));
  return index >= 0 && sameRevision(entry.targets[index], snapshot) ? index : -1;
};

export type StageGeotagDraftInput = {
  /** the staged coordinates, from parseCoordinates or a map/pin pick */
  proposed: GeoCoordinates;
  /** the resolved targets, from geotagTargets; the draft owns these snapshots */
  photos: readonly ImageEntry[];
  /** the engine epoch the imgids are valid for */
  epoch: number;
  replaceExisting?: boolean;
  approximate?: boolean;
  label?: string;
  /**
   * the engine-supplied full previous value per photo, elevation included.
   * Omit it and every target starts with an explicitly unknown before; it is
   * never constructed from a cached ImageEntry, whose older rows can omit elevation.
   */
  before?: (photo: ImageEntry) => EngineGeolocation;
  /**
   * the conflict baseline, separately from the full Undo before-value. A
   * cached row may supply coordinates here because elevation is never
   * compared; `before` still requires a fresh engine read or remains unknown.
   */
  expected?: (photo: ImageEntry) => EngineGeolocation;
};

const makeTargets = (input: StageGeotagDraftInput, groupId: number): GeotagDraftTarget[] => {
  const seen = new Set<string>();
  return input.photos.filter((photo) => {
    const key = geotagTargetKey(photo);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((photo) => {
    const before = input.before?.(photo) ?? UNKNOWN_BEFORE;
    const expected = input.expected?.(photo) ?? before;
    return {
      path: photo.path,
      version: photo.version ?? 0,
      epoch: input.epoch,
      imgid: photo.imgid,
      groupId,
      revision: ++targetSerial,
      before: copyEngine(before),
      expected: copyEngine(expected),
      outcome: { status: "pending" },
    };
  });
};

/** Stage one draft in memory, replacing any previous draft. Returns false
 * without changing state while any Apply/Retry/Undo attempt is open. */
export function stageGeotagDraft(input: StageGeotagDraftInput): boolean {
  if (geotagOperationActive()) return false;
  const groupId = ++groupSerial;
  const group: GeotagDraftGroup = {
    id: groupId, proposed: input.proposed, approximate: input.approximate, label: input.label,
  };
  activeRunId = 0;
  setState({
    ...state,
    run: null,
    draft: {
      proposed: input.proposed,
      replaceExisting: input.replaceExisting ?? false,
      targets: makeTargets(input, groupId),
      groups: [group],
    },
  });
  return true;
}

export type GeotagAssignment = {
  groupId: number;
  /** previous places and how many targets moved away from each */
  moved: { proposed: GeoCoordinates; count: number }[];
};

/** Assign photos to a place, creating or reusing a coordinate group. Existing
 * targets keep their own snapshots and outcomes; reassigned targets receive a
 * fresh pending snapshot. Returns null when an attempt rejects the mutation. */
export function assignGeotagDraft(input: StageGeotagDraftInput & { replaceDraft?: boolean }): GeotagAssignment | null {
  if (geotagOperationActive()) return null;
  const current = state.draft;
  if (!current || input.replaceDraft) {
    if (!stageGeotagDraft(input)) return null;
    return { groupId: state.draft?.groups?.[0]?.id ?? 0, moved: [] };
  }
  if (!input.photos.length) return { groupId: 0, moved: [] };

  const incoming = new Set(input.photos.map((photo) => geotagTargetKey(photo)));
  const moved = new Map<number, { proposed: GeoCoordinates; count: number }>();
  for (const target of current.targets) {
    if (!incoming.has(geotagTargetKey(target))) continue;
    const id = targetGroupId(target);
    const previous = moved.get(id) ?? { proposed: geotagTargetProposal(current, target), count: 0 };
    previous.count++;
    moved.set(id, previous);
  }
  const kept = current.targets.filter((target) => !incoming.has(geotagTargetKey(target)));
  const groups = geotagGroups(current).filter((group) =>
    kept.some((target) => targetGroupId(target) === group.id) || sameCoordinates(group.proposed, input.proposed));
  const existing = groups.find((group) => sameCoordinates(group.proposed, input.proposed));
  const groupId = existing?.id ?? ++groupSerial;
  const group: GeotagDraftGroup = existing ? {
    ...existing,
    proposed: input.proposed,
    approximate: input.approximate ?? existing.approximate,
    label: input.label ?? existing.label,
  } : { id: groupId, proposed: input.proposed, approximate: input.approximate, label: input.label };
  const nextGroups = existing
    ? groups.map((candidate) => candidate.id === groupId ? group : candidate)
    : [...groups, group];
  const changedGroup = existing && (existing.proposed.latitude !== input.proposed.latitude
    || existing.proposed.longitude !== input.proposed.longitude);
  const keptWithRevisions = changedGroup
    ? kept.map((target) => targetGroupId(target) === groupId
      ? { ...target, revision: ++targetSerial }
      : target)
    : kept;
  const draft = normalizeDraft({
    ...current,
    proposed: input.proposed,
    replaceExisting: input.replaceExisting ?? current.replaceExisting,
    targets: [...keptWithRevisions, ...makeTargets(input, groupId)],
    groups: nextGroups,
  });
  activeRunId = 0;
  setState({ ...state, run: null, draft });
  return { groupId, moved: [...moved.values()] };
}

/** Apply an offline place-name result only if the same group and coordinates
 * are still staged; a late lookup must not rename a newer draft. */
export function labelGeotagGroup(groupId: number, proposed: GeoCoordinates, label: string): boolean {
  if (geotagOperationActive()) return false;
  const draft = state.draft;
  if (!draft || !label) return false;
  let changed = false;
  const groups = geotagGroups(draft).map((group) => {
    if (group.id !== groupId || !sameCoordinates(group.proposed, proposed) || group.label === label) return group;
    changed = true;
    return { ...group, label };
  });
  if (changed) setState({ ...state, draft: { ...draft, groups } });
  return changed;
}

export function clearGeotagDraft(): boolean {
  if (geotagOperationActive()) return false;
  if (!state.draft) return false;
  reviewGeotagGroup(null);
  setState({ ...state, draft: null });
  return true;
}

/** Remove one place group without disturbing the other draft groups. */
export function removeGeotagGroup(groupId: number): boolean {
  if (geotagOperationActive()) return false;
  const draft = state.draft;
  if (!draft) return false;
  if (reviewId === groupId) reviewGeotagGroup(null);
  activeRunId = 0;
  setState({
    ...state,
    run: null,
    draft: normalizeDraft({
      ...draft,
      targets: draft.targets.filter((target) => targetGroupId(target) !== groupId),
    }),
  });
  return true;
}

export function setGeotagReplaceExisting(on: boolean): boolean {
  if (geotagOperationActive()) return false;
  if (!state.draft || state.draft.replaceExisting === on) return false;
  setState({ ...state, draft: { ...state.draft, replaceExisting: on } });
  return true;
}

/**
 * Deprecated compatibility hook. Engine-ready notifications must not rewrite
 * snapshot epochs: doing so would reauthorize a write against an old baseline.
 * Use revalidateGeotagTarget/rereadGeotagTarget after an authoritative read.
 */
export function refreshGeotagEpoch(_epoch: number): boolean {
  return false;
}

/**
 * Start one exclusive attempt. The returned id is fresh for Apply, Retry and
 * Undo; null means another attempt is still open. Snapshots and proposals are
 * captured now, not looked up from a mutable draft when a reply arrives.
 */
export function beginGeotagRun(mode: GeotagRun["mode"], candidates?: readonly string[]): number | null {
  if (geotagOperationActive()) return null;
  const draft = state.draft;
  const source: GeotagRunTarget[] = mode === "undo"
    ? state.undo?.targets ?? []
    : draft?.targets ?? [];
  const byKey = new Map(source.map((target) => [geotagTargetKey(target), target]));
  const requested = candidates
    ? [...new Set(candidates)]
    : mode === "undo"
      ? (state.undo?.targets.filter((target) => target.outcome.status === "pending") ?? []).map(geotagTargetKey)
      : source.map(geotagTargetKey);
  const keys = requested.filter((key) => byKey.has(key));
  const targets = keys.map((key) => cloneRunTarget(byKey.get(key)!));
  const proposals: Record<string, GeoCoordinates> = {};
  if (draft && mode !== "undo") {
    for (const key of keys) {
      const target = draft.targets.find((candidate) => geotagTargetKey(candidate) === key);
      if (target) proposals[key] = { ...geotagTargetProposal(draft, target) };
    }
  }
  const id = ++runSerial;
  activeRunId = id;
  const counts = zeroCounts();
  if (mode === "undo") counts.undone = 0;
  setState({
    ...state,
    run: {
      id, mode, status: "applying", candidates: keys, inFlight: null,
      targets, proposals, results: {}, counts,
    },
    undo: mode === "apply" ? null : state.undo,
  });
  return id;
}

/** Alias emphasizing that this is the common operation boundary. */
export const beginGeotagOperation = beginGeotagRun;

/** Mark the single key whose reply is allowed to settle. */
export function beginGeotagAttempt(id: number, key: string): boolean {
  const run = state.run;
  if (!run || run.id !== id || run.status !== "applying" || run.inFlight !== null
    || !run.candidates.includes(key) || hasOwn(run.results, key) || !runSnapshot(run, key)) return false;
  setState({ ...state, run: { ...run, inFlight: key } });
  return true;
}

/** Record one Apply/Retry reply against its frozen target snapshot. */
export function recordGeotagOutcome(key: string, reply: GeotagReply, id?: number): boolean {
  const run = state.run;
  if (run?.mode === "undo") return false;
  if (id !== undefined && !matchingRun(id, key)) return false;
  // Async callers must always identify their attempt, including between items.
  if (run && id === undefined) return false;
  if (run && !run.candidates.includes(key)) return false;
  if (run && hasOwn(run.results, key) && run.inFlight !== key) return false;

  const draft = state.draft;
  const draftIndex = draft ? findTarget(draft, key) : -1;
  const currentTarget = draftIndex >= 0 ? draft!.targets[draftIndex] : undefined;
  const snapshot = run ? runSnapshot(run, key) : currentTarget;
  if (!snapshot || !("expected" in snapshot)) return false;
  const target = snapshot as GeotagDraftTarget;
  const index = run ? mutableDraftIndex(draft, target) : draftIndex;
  const mutableTarget = index >= 0 && draft ? draft.targets[index] : null;
  let nextDraft = draft;
  let undo = state.undo;
  let resultStatus: GeotagRunResult = reply.status;

  switch (reply.status) {
    case "applied": {
      const complete = hasOwn(reply, "before") && hasOwn(reply, "after")
        && reply.before !== undefined && reply.after !== undefined;
      if (!complete) {
        // An applied reply without both full values is not safe to Undo. Keep
        // the target actionable instead of fabricating null baselines.
        resultStatus = "unknown";
        if (mutableTarget && nextDraft) {
          nextDraft = withTarget(nextDraft, index, {
            outcome: { status: "unknown", reason: "incomplete-applied-reply" },
            runId: run?.id ?? id ?? target.runId,
          });
        }
        break;
      }
      const entry: GeotagUndoTarget = {
        path: target.path,
        version: target.version,
        epoch: target.epoch,
        imgid: target.imgid,
        revision: target.revision ?? ++targetSerial,
        before: copyValue(reply.before) as GeolocationValue | null,
        after: copyValue(reply.after) as GeolocationValue | null,
        outcome: { status: "pending" },
      };
      undo = {
        id: undo?.id ?? run?.id ?? id ?? 0,
        targets: [...(undo?.targets ?? []), entry],
      };
      if (mutableTarget && nextDraft) nextDraft = withoutTarget(nextDraft, index);
      break;
    }
    case "unchanged":
      if (mutableTarget && nextDraft) nextDraft = withoutTarget(nextDraft, index);
      break;
    case "failed":
      if (mutableTarget && nextDraft) {
        nextDraft = withTarget(nextDraft, index, {
          outcome: { status: "failed", reason: reply.reason, reviewed: false },
          runId: run?.id ?? id ?? target.runId,
        });
      }
      break;
    case "conflicted":
      if (mutableTarget && nextDraft) {
        const outcome: GeotagOutcome = {
          status: "conflicted",
          ...(hasOwn(reply, "current") ? { current: copyValue(reply.current) as GeolocationValue | null | undefined } : {}),
          reviewed: false,
        };
        nextDraft = withTarget(nextDraft, index, {
          outcome,
          authoritativeCurrent: hasOwn(reply, "current")
            ? copyValue(reply.current) as GeolocationValue | null | undefined
            : undefined,
          runId: run?.id ?? id ?? target.runId,
        });
      }
      break;
    case "unknown":
      if (mutableTarget && nextDraft) {
        nextDraft = withTarget(nextDraft, index, {
          outcome: { status: "unknown", reason: reply.reason },
          runId: run?.id ?? id ?? target.runId,
        });
      }
      break;
    case "not-attempted":
      if (mutableTarget && nextDraft) {
        nextDraft = withTarget(nextDraft, index, {
          outcome: { status: "not-attempted", reason: reply.reason },
          runId: run?.id ?? id ?? target.runId,
        });
      }
      break;
    case "skipped":
      if (mutableTarget && nextDraft) {
        nextDraft = withTarget(nextDraft, index, {
          outcome: {
            status: "skipped", category: reply.category,
            ...(reply.reviewed === undefined ? {} : { reviewed: reply.reviewed }),
          },
          runId: run?.id ?? id ?? target.runId,
        });
      }
      break;
  }

  const nextRun = run
    ? recordResult({ ...run, inFlight: run.inFlight === key ? null : run.inFlight }, key, resultStatus)
    : null;
  if (nextRun && nextRun.inFlight === null && nextRun.status !== "applying" && activeRunId === run?.id) {
    activeRunId = 0;
  }
  setState({ ...state, draft: nextDraft, run: nextRun ?? state.run, undo });
  return true;
}

/**
 * Stop marks only candidates with no reply and no in-flight key. The started
 * key remains pending until its reply settles; older attempt ids are ignored.
 */
export function stopGeotagRun(reason: GeotagNotAttemptedReason, id?: number): boolean {
  const run = state.run;
  if (!run || (id !== undefined && run.id !== id)) return false;
  if (run.status !== "applying" && run.inFlight === null) return false;
  const results = { ...run.results };
  const unstarted = new Set(run.candidates.filter((key) =>
    key !== run.inFlight && !hasOwn(results, key)));
  let draft = state.draft;
  let undo = state.undo;

  if (run.mode === "undo") {
    if (undo) {
      const targets = undo.targets.map((target) => {
        const key = geotagTargetKey(target);
        if (!unstarted.has(key)) return target;
        results[key] = "not-attempted";
        return {
          ...target,
          revision: ++targetSerial,
          runId: run.id,
          outcome: { status: "not-attempted" as const, reason },
        };
      });
      undo = { ...undo, targets };
    } else {
      for (const key of unstarted) results[key] = "not-attempted";
    }
  } else if (draft) {
    const targets = draft.targets.map((target) => {
      const key = geotagTargetKey(target);
      if (!unstarted.has(key)) return target;
      results[key] = "not-attempted";
      // Do not erase an earlier issue that a reviewed Retry had not reached.
      if (target.outcome.status === "failed" || target.outcome.status === "conflicted"
        || target.outcome.status === "unknown") return target;
      return {
        ...target,
        revision: ++targetSerial,
        runId: run.id,
        outcome: { status: "not-attempted" as const, reason },
      };
    });
    draft = normalizeDraft({ ...draft, targets });
  } else {
    for (const key of unstarted) results[key] = "not-attempted";
  }

  if (run.inFlight === null) activeRunId = 0;
  setState({
    ...state,
    draft,
    undo,
    run: withResults({
      ...run,
      status: reason === "stopped" ? "stopped" : "finished",
    }, results),
  });
  return true;
}

export function finishGeotagRun(id?: number): boolean {
  const run = state.run;
  if (!run || (id !== undefined && run.id !== id) || run.inFlight !== null) return false;
  if (activeRunId === run.id) activeRunId = 0;
  if (run.status === "applying") {
    setState({ ...state, run: { ...run, status: "finished" } });
  }
  return true;
}

/** Done may close an idle-between-items attempt, never an in-flight reply. */
export function dismissGeotagRun(): boolean {
  if (!state.run || state.run.inFlight !== null) return false;
  const draft = state.draft;
  const targets = draft?.targets.map((target) => {
    if (target.outcome.status !== "failed" && target.outcome.status !== "conflicted") return target;
    const outcome: GeotagOutcome = { ...target.outcome, reviewed: false };
    return { ...target, outcome, revision: ++targetSerial };
  });
  activeRunId = 0;
  setState({ ...state, run: null, draft: draft && targets ? normalizeDraft({ ...draft, targets }) : state.draft });
  return true;
}

/** Marks a failed target reviewed; the explicit Retry action comes after this. */
export function reviewGeotagFailure(key: string): boolean {
  if (readBlocked(key)) return false;
  const draft = state.draft;
  if (!draft) return false;
  const index = findTarget(draft, key);
  if (index < 0) return false;
  const outcome = draft.targets[index].outcome;
  if (outcome.status !== "failed" || outcome.reviewed) return false;
  setState({ ...state, draft: withTarget(draft, index, { outcome: { ...outcome, reviewed: true } }) });
  return true;
}

/** Review only an authoritative conflict value; missing current is not null. */
export function reviewGeotagConflict(key: string, current: GeolocationValue | null | undefined): boolean {
  if (readBlocked(key) || current === undefined) return false;
  const draft = state.draft;
  if (!draft) return false;
  const index = findTarget(draft, key);
  if (index < 0) return false;
  const outcome = draft.targets[index].outcome;
  if (outcome.status !== "conflicted" || !hasOwn(outcome, "current")) return false;
  const expected: EngineGeolocation = { known: true, value: copyValue(current) as GeolocationValue | null };
  setState({
    ...state,
    draft: withTarget(draft, index, {
      outcome: { status: "conflicted", current: copyValue(current) as GeolocationValue | null, reviewed: true },
      authoritativeCurrent: copyValue(current) as GeolocationValue | null,
      expected,
    }),
  });
  return true;
}

const validRead = (read: GeotagAuthoritativeRead): boolean =>
  !!read && typeof read.path === "string" && read.path.length > 0
  && Number.isFinite(read.version) && Number.isFinite(read.imgid)
  && Number.isFinite(read.epoch) && read.epoch > 0 && hasOwn(read, "current");

const readIdentity = (read: GeotagAuthoritativeRead) => ({
  path: read.path,
  version: read.version,
  imgid: read.imgid,
  epoch: read.epoch,
});

function readBlocked(key: string): boolean {
  const run = state.run;
  if (!geotagOperationActive() || !run) return false;
  if (run.inFlight === key) return true;
  // A settled reply can be reviewed/re-read without changing an unstarted write.
  return run.candidates.includes(key) && !hasOwn(run.results, key);
}

const findReadDraftIndex = (draft: GeotagDraft, target: GeotagDraftTarget, strict: boolean): number => {
  if (target.revision !== undefined) {
    return draft.targets.findIndex((candidate) => candidate.revision === target.revision);
  }
  return strict ? -1 : findTarget(draft, geotagTargetKey(target));
};

const findReadUndoIndex = (entry: GeotagUndoEntry, target: GeotagUndoTarget, strict: boolean): number => {
  if (target.revision !== undefined) {
    return entry.targets.findIndex((candidate) => candidate.revision === target.revision);
  }
  return strict ? -1 : entry.targets.findIndex((candidate) => geotagTargetKey(candidate) === geotagTargetKey(target));
};

/**
 * Explicitly revalidate a draft or Undo snapshot after an authoritative read.
 * The caller's target object is the revision token. No cached row or engine
 * ready event can substitute for this read, and stale/reassigned tokens fail.
 * An existing conflict only records the latest observation and identity: the
 * authorized write baseline (expected/after) moves solely through explicit
 * review, and a read never promotes a conflict. A full before match may still
 * finish an Undo entry.
 */
export function revalidateGeotagTarget(
  target: GeotagDraftTarget | GeotagUndoTarget,
  read: GeotagAuthoritativeRead,
): boolean {
  if (!validRead(read) || target.revision === undefined || read.epoch < target.epoch) return false;
  if ("expected" in target) {
    const draft = state.draft;
    if (!draft) return false;
    const index = findReadDraftIndex(draft, target, true);
    if (index < 0 || readBlocked(geotagTargetKey(target))
      || readBlocked(geotagTargetKey(draft.targets[index]))) return false;
    const current = draft.targets[index];
    const observed = copyValue(read.current) as GeolocationValue | null;
    // An existing conflict is handled before any baseline matching: the read
    // records only the latest observation and identity. `expected` stays the
    // authorized write baseline until reviewGeotagConflict explicitly moves
    // it, and the conflict is never promoted or cleared by a read.
    if (current.outcome.status === "conflicted") {
      const next = withTarget(draft, index, {
        ...readIdentity(read),
        authoritativeCurrent: observed,
        outcome: { status: "conflicted", current: observed, reviewed: false },
        revision: ++targetSerial,
      });
      setState({ ...state, draft: next });
      return true;
    }
    let outcome: GeotagOutcome = current.outcome;
    if (current.outcome.status === "not-attempted" && current.outcome.reason === "engine-restarted") {
      outcome = { status: "pending" };
    } else if (current.outcome.status === "failed") {
      outcome = { ...current.outcome, reviewed: false };
    }
    const expected = read.expected ? copyEngine(read.expected) : {
      known: true as const,
      value: observed,
    };
    const next = withTarget(draft, index, {
      ...readIdentity(read),
      before: read.before ? copyEngine(read.before) : current.before,
      expected,
      authoritativeCurrent: observed,
      outcome,
      revision: ++targetSerial,
    });
    setState({ ...state, draft: next });
    return true;
  }

  const entry = state.undo;
  if (!entry || geotagOperationActive()) return false;
  const index = findReadUndoIndex(entry, target, true);
  if (index < 0) return false;
  const current = entry.targets[index];
  const observed = copyValue(read.current) as GeolocationValue | null;
  // A full match with before finishes the Undo even for a retained conflict:
  // the requested restoration is already present, so no write is needed.
  if (sameFullGeolocation(read.current, current.before)) {
    const targets = entry.targets.filter((_, i) => i !== index);
    const key = geotagTargetKey(current);
    const ownerRun = rereadUndoRun(current.runId, key);
    // Match rereadGeotagUndoTarget: an unknown reply that is now restored is
    // undone; a known conflict/pending row already restored is unchanged.
    const result = current.outcome.status === "unknown" ? "undone" : "unchanged";
    const nextRun = ownerRun ? recordResult(ownerRun, key, result) : null;
    setState({ ...state, undo: targets.length ? { ...entry, targets } : null, run: nextRun ?? state.run });
    return true;
  }
  // An existing conflict is handled before baseline matching: the read records
  // only the latest observation and identity. `after` stays the authorized
  // write baseline until reviewGeotagUndoConflict explicitly moves it, and the
  // conflict is never promoted to pending here.
  if (current.outcome.status === "conflicted") {
    const targets = entry.targets.map((candidate, i) => i === index ? {
      ...candidate,
      ...readIdentity(read),
      outcome: copyUndoOutcome({ status: "conflicted", current: observed, reviewed: false }),
      revision: ++targetSerial,
    } : candidate);
    setState({ ...state, undo: { ...entry, targets } });
    return true;
  }
  const baselineMatches = sameFullGeolocation(read.current, current.after);
  let outcome: GeotagUndoTarget["outcome"] = current.outcome;
  if (current.outcome.status === "pending" && !baselineMatches) {
    outcome = { status: "conflicted", current: observed };
  } else if (current.outcome.status === "not-attempted" && current.outcome.reason === "engine-restarted") {
    outcome = baselineMatches
      ? { status: "pending" }
      : { status: "conflicted", current: observed };
  }
  const targets = entry.targets.map((candidate, i) => i === index ? {
    ...candidate,
    ...readIdentity(read),
    // A read never moves `after`; only an explicit conflict review does.
    outcome: copyUndoOutcome(outcome),
    revision: ++targetSerial,
  } : candidate);
  setState({ ...state, undo: { ...entry, targets } });
  return true;
}

/** Result accounting belongs only to the originating attempt, never a newer run. */
const rereadRun = (owner: number | undefined, key: string): GeotagRun | null => {
  const run = state.run;
  if (!run || run.mode === "undo" || !run.candidates.includes(key)) return null;
  return owner === undefined || run.id === owner ? run : null;
};

/** Re-read an unknown draft target using a revision-bearing snapshot. */
export function rereadGeotagTarget(
  target: GeotagDraftTarget,
  read: GeotagAuthoritativeRead,
  runId?: number,
): boolean {
  if (!validRead(read) || target.revision === undefined || read.epoch < target.epoch) return false;
  const draft = state.draft;
  if (!draft) return false;
  const index = findReadDraftIndex(draft, target, true);
  if (index < 0) return false;
  const current = draft.targets[index];
  if (current.outcome.status !== "unknown") return false;
  const originalKey = geotagTargetKey(current);
  // Unknown is blocked by both attempt rules, so an unrelated run cannot start
  // this write. Only the actual in-flight reply excludes a re-read.
  if (geotagOperationActive() && state.run?.inFlight === originalKey) return false;
  const owner = runId ?? current.runId;
  const proposal = geotagTargetProposal(draft, current);
  const applied = sameCoordinates(read.current, proposal);
  const notWritten = !applied && current.expected.known
    && sameCoordinates(read.current, current.expected.value);
  const status = applied ? "applied" : notWritten ? "failed" : "conflicted";
  const identity = readIdentity(read);
  const revision = ++targetSerial;
  let nextDraft: GeotagDraft | null = draft;
  let undo = state.undo;

  if (applied) {
    if (current.before.known) {
      const undoOwner = owner ?? state.run?.id ?? 0;
      const activeOwner = geotagOperationActive() ? state.run?.id : undefined;
      const defer = (activeOwner !== undefined && activeOwner !== undoOwner)
        || (!!undo && undo.id !== undoOwner);
      const entryOwner = defer ? undo?.id ?? activeOwner ?? undoOwner : undoOwner;
      const entryKey = geotagTargetKey(identity);
      if (undo?.targets.some((target) => geotagTargetKey(target) === entryKey)) return false;
      const outcome: GeotagUndoTarget["outcome"] = defer
        ? { status: "not-attempted", reason: "request-refused" }
        : { status: "pending" };
      const entry: GeotagUndoTarget = {
        ...identity,
        revision,
        before: copyValue(current.before.value) as GeolocationValue | null,
        after: copyValue(read.current) as GeolocationValue | null,
        outcome,
      };
      // A recovered write from another set remains visible but is never a
      // pending candidate of the newer set; explicit Undo selection is required.
      undo = { id: entryOwner, targets: [...(undo?.targets ?? []), entry] };
    }
    nextDraft = withoutTarget(draft, index);
  } else {
    const outcome: GeotagOutcome = status === "failed"
      ? { status: "failed", reason: "not-written", reviewed: false }
      : { status: "conflicted", current: copyValue(read.current) as GeolocationValue | null, reviewed: false };
    nextDraft = withTarget(draft, index, {
      ...identity,
      outcome,
      authoritativeCurrent: copyValue(read.current) as GeolocationValue | null,
      // A conflict still needs review before its baseline moves.
      expected: status === "failed" && read.expected ? copyEngine(read.expected) : current.expected,
      revision,
    });
  }

  const ownerRun = rereadRun(owner, originalKey);
  const nextRun = ownerRun ? recordResult(ownerRun, originalKey, status) : null;
  setState({ ...state, draft: nextDraft, run: nextRun ?? state.run, undo });
  return true;
}

/**
 * Revalidate a draft snapshot whose engine epoch is stale but whose write was
 * not unknown. Unlike an unknown reply, this never claims Immage applied the
 * proposal: a matching proposal is merely unchanged, and no Undo entry appears.
 */
export function recoverGeotagDraftTarget(
  target: GeotagDraftTarget,
  read: GeotagAuthoritativeRead,
): boolean {
  if (!validRead(read) || target.revision === undefined
    || read.epoch <= target.epoch) return false;
  const draft = state.draft;
  if (!draft) return false;
  const index = findReadDraftIndex(draft, target, true);
  if (index < 0) return false;
  const current = draft.targets[index];
  if (current.outcome.status === "unknown") return false;
  const key = geotagTargetKey(current);
  if (readBlocked(key)) return false;
  const ineligible = current.outcome.status === "skipped"
    && (current.outcome.category === "remote" || current.outcome.category === "video"
      || current.outcome.category === "index-only");
  const proposal = geotagTargetProposal(draft, current);
  const atProposal = sameCoordinates(read.current, proposal);
  const atExpected = current.expected.known
    && sameCoordinates(read.current, current.expected.value);
  const identity = readIdentity(read);
  const revision = ++targetSerial;
  const observed = copyValue(read.current) as GeolocationValue | null;
  let nextDraft: GeotagDraft | null = draft;
  let result: GeotagRunResult | null = null;

  if (current.outcome.status === "conflicted") {
    // An existing conflict is handled before any baseline matching: the read
    // records only the latest observation and identity. `expected` stays the
    // authorized baseline until reviewGeotagConflict explicitly moves it, and
    // the conflict is never promoted or cleared by a read.
    nextDraft = withTarget(draft, index, {
      ...identity,
      authoritativeCurrent: observed,
      outcome: { status: "conflicted", current: observed, reviewed: false },
      revision,
    });
  } else if (ineligible) {
    nextDraft = withTarget(draft, index, {
      ...identity,
      authoritativeCurrent: observed,
      revision,
    });
  } else if (atProposal) {
    // A stale, non-unknown snapshot cannot prove that Immage wrote this value.
    nextDraft = withoutTarget(draft, index);
    result = "unchanged";
  } else if (atExpected) {
    const outcome: GeotagOutcome = current.outcome.status === "not-attempted"
      && current.outcome.reason === "engine-restarted"
      ? { status: "pending" }
      : current.outcome;
    nextDraft = withTarget(draft, index, {
      ...identity,
      expected: { known: true, value: observed },
      authoritativeCurrent: observed,
      outcome,
      revision,
    });
  } else {
    nextDraft = withTarget(draft, index, {
      ...identity,
      authoritativeCurrent: observed,
      outcome: {
        status: "conflicted",
        current: observed,
        reviewed: false,
      },
      revision,
    });
    result = "conflicted";
  }

  const ownerRun = result ? rereadRun(current.runId, key) : null;
  const nextRun = ownerRun && result ? recordResult(ownerRun, key, result) : null;
  setState({ ...state, draft: nextDraft, run: nextRun ?? state.run });
  return true;
}

const rereadUndoRun = (owner: number | undefined, key: string): GeotagRun | null => {
  const run = state.run;
  if (!run || run.mode !== "undo" || !run.candidates.includes(key)) return null;
  return owner === undefined || run.id === owner ? run : null;
};

/**
 * Classify an unknown or epoch-stale metadata Undo from a full authoritative
 * value. Elevation is significant here. A restored value finishes the entry;
 * the old baseline remains explicitly retryable; anything else becomes an
 * unreviewed conflict without destroying the requested original value. An
 * existing conflict only records the latest observation and identity: the
 * read never moves `after` and never promotes the conflict to pending.
 */
export function rereadGeotagUndoTarget(
  target: GeotagUndoTarget,
  read: GeotagAuthoritativeRead,
  runId?: number,
): boolean {
  if (!validRead(read) || target.revision === undefined || read.epoch < target.epoch
    || geotagOperationActive()) return false;
  const entry = state.undo;
  if (!entry) return false;
  const index = findReadUndoIndex(entry, target, true);
  if (index < 0) return false;
  const current = entry.targets[index];
  const unknown = current.outcome.status === "unknown";
  if (!unknown && read.epoch === current.epoch) return false;
  const key = geotagTargetKey(current);
  const owner = runId ?? current.runId;
  const restored = sameFullGeolocation(read.current, current.before);
  const baseline = sameFullGeolocation(read.current, current.after);
  const identity = readIdentity(read);
  const revision = ++targetSerial;
  const observed = copyValue(read.current) as GeolocationValue | null;
  let targets = entry.targets;
  let result: GeotagRunResult | null = null;

  if (restored) {
    // A full match with before finishes the Undo, conflict included.
    targets = entry.targets.filter((_, i) => i !== index);
    result = unknown ? "undone" : "unchanged";
  } else if (current.outcome.status === "conflicted") {
    // An existing conflict is handled before baseline matching: the read
    // records only the latest observation and identity. `after` stays the
    // authorized baseline until reviewGeotagUndoConflict explicitly moves it,
    // and the conflict is never promoted to pending here.
    const outcome: GeotagUndoReply = { status: "conflicted", current: observed, reviewed: false };
    targets = entry.targets.map((candidate, i) => i === index ? {
      ...candidate,
      ...identity,
      outcome,
      revision,
    } : candidate);
  } else if (baseline) {
    let outcome = current.outcome;
    if (unknown) {
      outcome = { status: "failed", reason: "not-written" };
      result = "failed";
    } else if (current.outcome.status === "not-attempted"
      && current.outcome.reason === "engine-restarted") {
      outcome = { status: "pending" };
    }
    targets = entry.targets.map((candidate, i) => i === index ? {
      ...candidate,
      ...identity,
      outcome: copyUndoOutcome(outcome),
      revision,
    } : candidate);
  } else {
    const outcome: GeotagUndoReply = {
      status: "conflicted",
      current: observed,
      reviewed: false,
    };
    targets = entry.targets.map((candidate, i) => i === index ? {
      ...candidate,
      ...identity,
      // `after` remains the authorized baseline; only an explicit review
      // moves it. before remains the complete value to restore.
      outcome,
      revision,
    } : candidate);
    result = "conflicted";
  }

  const ownerRun = result ? rereadUndoRun(owner, key) : null;
  const nextRun = ownerRun && result ? recordResult(ownerRun, key, result) : null;
  setState({
    ...state,
    undo: targets.length ? { ...entry, targets } : null,
    run: nextRun ?? state.run,
  });
  return true;
}

/**
 * Compatibility re-read by key. The optional id is used only for result
 * accounting; it is not an ownership lock, so an unrelated newer run cannot
 * permanently block an unknown target. New code should pass the original
 * target snapshot to rereadGeotagTarget for revision and identity protection.
 * The optional fourth argument supplies that revision to legacy callers.
 */
export function rereadGeotagUnknown(
  key: string,
  current: GeolocationValue | null | undefined,
  id?: number,
  revision?: number,
): boolean {
  if (current === undefined) return false;
  const draft = state.draft;
  if (!draft) return false;
  const index = findTarget(draft, key);
  if (index < 0) return false;
  const target = draft.targets[index];
  if (target.outcome.status !== "unknown") return false;
  if (revision !== undefined && revision !== target.revision) return false;
  return rereadGeotagTarget(target, {
    path: target.path,
    version: target.version,
    imgid: target.imgid,
    epoch: target.epoch,
    current,
  }, id ?? target.runId);
}

/** Record one Undo reply through the common run, or the legacy idle entry API. */
export function recordGeotagUndoOutcome(key: string, reply: GeotagUndoReply, id?: number): boolean {
  const entry = state.undo;
  if (!entry) return false;
  const run = state.run?.mode === "undo" ? state.run : null;
  if (run) {
    if (id === undefined || run.id !== id) return false;
    if (!run.candidates.includes(key)) return false;
    if (hasOwn(run.results, key) && run.inFlight !== key) return false;
  } else {
    // No Undo reply may mutate an entry while another operation is open.
    if (geotagOperationActive()) return false;
    if (id !== undefined && id !== entry.id) return false;
    // Idle compatibility is limited to the entry's own Apply or a dismissed
    // run; an unlabelled old reply cannot cross a newer attempt boundary.
    if (id === undefined && state.run && state.run.id !== entry.id) return false;
  }
  const currentIndex = entry.targets.findIndex((target) => geotagTargetKey(target) === key);
  const current = currentIndex >= 0 ? entry.targets[currentIndex] : undefined;
  const snapshot = run ? runSnapshot(run, key) : current;
  if (!snapshot || "expected" in snapshot) return false;
  const undoSnapshot = snapshot as GeotagUndoTarget;
  const index = run ? mutableUndoIndex(entry, undoSnapshot) : currentIndex;
  const mutable = index >= 0 ? entry.targets[index] : null;
  const targets = reply.status === "undone"
    ? entry.targets.filter((_, i) => i !== index)
    : entry.targets.map((target, i) => i === index && mutable ? {
      ...target,
      outcome: copyUndoOutcome(reply),
      runId: run?.id ?? target.runId,
      revision: ++targetSerial,
    } : target);
  const nextEntry: GeotagUndoEntry | null = targets.length ? { id: entry.id, targets } : null;
  const nextRun = run
    ? recordResult({ ...run, inFlight: run.inFlight === key ? null : run.inFlight }, key, reply.status)
    : null;
  if (nextRun && nextRun.inFlight === null && nextRun.status !== "applying" && activeRunId === run?.id) {
    activeRunId = 0;
  }
  setState({ ...state, undo: nextEntry, run: nextRun ?? state.run });
  return true;
}

/** Accept the authoritative current value as the baseline for one explicit Undo Retry. */
export function reviewGeotagUndoConflict(key: string): boolean {
  if (geotagOperationActive()) return false;
  const entry = state.undo;
  if (!entry) return false;
  const index = entry.targets.findIndex((target) => geotagTargetKey(target) === key);
  if (index < 0) return false;
  const target = entry.targets[index];
  const outcome = target.outcome;
  if (outcome.status !== "conflicted" || !hasOwn(outcome, "current") || outcome.reviewed) return false;
  const current = copyValue(outcome.current) as GeolocationValue | null;
  const targets = entry.targets.map((candidate, i) => i === index ? {
    ...candidate,
    after: current,
    outcome: { ...outcome, current, reviewed: true },
    revision: ++targetSerial,
  } : candidate);
  setState({ ...state, undo: { ...entry, targets } });
  return true;
}

/** Explicitly make one retained Undo outcome eligible for a later Undo run.
 * An unreviewed conflict is refused: only reviewGeotagUndoConflict authorizes
 * its observed value as the new baseline and makes it retryable. */
export function retryGeotagUndo(key: string, id?: number): boolean {
  if (geotagOperationActive()) return false;
  const entry = state.undo;
  if (!entry || (id !== undefined && id !== entry.id)) return false;
  const index = entry.targets.findIndex((target) => geotagTargetKey(target) === key);
  if (index < 0) return false;
  const outcome = entry.targets[index].outcome;
  if (outcome.status === "pending" || outcome.status === "unknown") return false;
  if (outcome.status === "conflicted" && !outcome.reviewed) return false;
  const targets = entry.targets.map((target, i) => i === index ? {
    ...target,
    outcome: { status: "pending" as const },
    revision: ++targetSerial,
  } : target);
  setState({ ...state, undo: { ...entry, targets } });
  return true;
}

export const retryGeotagUndoTarget = retryGeotagUndo;
