// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The pure bulk-geotag model (Phase 1): the shared coordinate parser, the
// coordinate comparison rule, the one target function for every input, the
// eligibility categories, and the draft/outcome types and derivations. No
// React, no engine, no filesystem, no network: verify/geotag-model.test.mjs
// runs this on plain Node. Reason and outcome values are codes; components
// turn them into text through t().
import { isRemote } from "./immich";
import { isVideo, type ImageEntry } from "./library";
import { markScope } from "./photoMarks";
import { longitudeDistance } from "./tripModel";

/** one latitude/longitude pair, as the location payload stores it */
export type GeoCoordinates = { latitude: number; longitude: number };

/**
 * the engine's full geolocation: coordinates plus elevation when recorded.
 * ImageEntry["location"] can omit elevation in older cached rows, so an engine
 * before-value is never constructed from it — a draft accepts a fresh
 * location_get value or an explicit unknown instead (see EngineGeolocation).
 */
export type GeolocationValue = GeoCoordinates & { elevation?: number | null };

export type ParsedCoordinates = { latitude: number; longitude: number; valid: boolean };

/**
 * the LocationEditor's single "latitude, longitude" field, extracted verbatim
 * so the geotag form parses a pasted pair exactly as the editor does: two
 * finite numbers split on whitespace, commas or semicolons, latitude within
 * ±90 and longitude within ±180. LocationEditor.tsx reuses this helper.
 */
export function parseCoordinates(draft: string): ParsedCoordinates {
  const parts = draft.trim().split(/[\s,;]+/);
  const latitude = Number(parts[0]), longitude = Number(parts[1]);
  const valid = parts.length === 2 && parts.every((part) => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(part))
    && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  return { latitude, longitude, valid };
}

/** The mounted half-window of the large-map target strip, in photo indexes. */
export function geotagStripWindow(
  count: number, left: number, width: number, stride = 136, overscan = 4,
): { start: number; end: number } {
  const total = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  const gap = Number.isFinite(stride) && stride > 0 ? stride : 136;
  const extra = Math.max(0, Math.floor(Number.isFinite(overscan) ? overscan : 4));
  const scroll = Math.max(0, Number.isFinite(left) ? left : 0);
  const viewport = Number.isFinite(width) && width > 0 ? width : 800;
  const start = Math.min(total, Math.max(0, Math.floor(scroll / gap) - extra));
  const end = Math.max(start, Math.min(total, Math.ceil((scroll + viewport) / gap) + extra));
  return { start, end };
}

/** the coordinate comparison tolerance, about 1e-6 degrees */
export const COORDINATE_TOLERANCE = 1e-6;

/**
 * whether two locations hold the same coordinates within about 1e-6 degrees.
 * Null is distinct from coordinates, and elevation is carried in the full
 * values but never compared.
 */
export function sameCoordinates(a: GeoCoordinates | null | undefined, b: GeoCoordinates | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a.latitude - b.latitude) <= COORDINATE_TOLERANCE
    && longitudeDistance(a.longitude, b.longitude) <= COORDINATE_TOLERANCE;
}

/** Full-value comparison for restoring writes. Unlike eligibility comparison,
 * elevation is significant and missing is not the same as an explicit null. */
export function sameFullGeolocation(
  a: GeolocationValue | null | undefined,
  b: GeolocationValue | null | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a === null || b === null) return a === b;
  return sameCoordinates(a, b) && a.elevation === b.elevation;
}

export type LocationChangeClass = "unchanged" | "conflict" | "change";

/**
 * how writing `proposed` lands against the engine's `current` value and the
 * `expected` baseline. Unchanged is checked before conflict, so repeating a
 * write that did succeed is harmless; unchanged stays distinct from conflict.
 * Coordinates only, with null distinct from coordinates.
 */
export function classifyLocationChange(
  current: GeoCoordinates | null,
  expected: GeoCoordinates | null,
  proposed: GeoCoordinates | null,
): LocationChangeClass {
  if (sameCoordinates(current, proposed)) return "unchanged";
  if (sameCoordinates(current, expected)) return "change";
  return "conflict";
}

/**
 * the one target function for every input, based on markScope WITHOUT
 * withPartners — paired files and other versions are never added silently. A
 * map or form input (no starting photo) means the whole current selection,
 * including selected photos the current filter hides when `photos` is the
 * unfiltered list; a drag from a selected photo uses the selection, and a
 * drag from an unselected photo uses that photo alone.
 */
export function geotagTargets(
  from: ImageEntry | null,
  photos: readonly ImageEntry[],
  selection: ReadonlySet<number>,
): ImageEntry[] {
  if (!from) return photos.filter((photo) => selection.has(photo.imgid));
  return markScope(from, photos, selection);
}

/**
 * the persistent target identity, as library.ts knownKey: version + path.
 * The imgid is valid for one engine epoch only, so it is never the identity.
 */
export const geotagTargetKey = (target: { path: string; version?: number }): string =>
  `${target.version ?? 0}:${target.path}`;

/** paired files of the targets that are not targets themselves: "N paired files not included" */
export function hiddenPartnerCount(
  targets: readonly ImageEntry[],
  companions: ReadonlyMap<number, readonly ImageEntry[]>,
): number {
  const ids = new Set(targets.map((target) => target.imgid));
  const hidden = new Set<number>();
  for (const target of targets) {
    for (const partner of companions.get(target.imgid) ?? []) {
      if (!ids.has(partner.imgid)) hidden.add(partner.imgid);
    }
  }
  return hidden.size;
}

/** selected photos the current view does not show: "N selected photos not in this view" */
export function filterHiddenCount(selection: ReadonlySet<number>, view: readonly { imgid: number }[]): number {
  const visible = new Set(view.map((photo) => photo.imgid));
  let hidden = 0;
  for (const imgid of selection) if (!visible.has(imgid)) hidden++;
  return hidden;
}

/** draft targets the current view no longer shows, e.g. a no-location filter after Apply.
 * Path+version is authoritative when both rows carry it. The imgid fallback keeps
 * older callers (and older cached rows) source-compatible. */
export function countNotInView(
  targets: readonly { imgid: number; path?: string; version?: number }[],
  view: readonly { imgid: number; path?: string; version?: number }[],
): number {
  const keys = new Set<string>(), ids = new Set<number>(), pathlessIds = new Set<number>();
  for (const photo of view) {
    ids.add(photo.imgid);
    if (typeof photo.path === "string") keys.add(geotagTargetKey({ path: photo.path, version: photo.version }));
    else pathlessIds.add(photo.imgid);
  }
  return targets.filter((target) => typeof target.path === "string"
    ? !keys.has(geotagTargetKey({ path: target.path, version: target.version })) && !pathlessIds.has(target.imgid)
    : !ids.has(target.imgid)).length;
}

/**
 * one mutually exclusive eligibility category per target, so the summary
 * counts add up to the selection. Ineligible reasons dominate; unchanged is
 * distinct from both a rewrite and a conflict.
 */
export type GeotagEligibility =
  | "eligible"     // no location yet: an ordinary Apply writes the draft
  | "replace"      // already located: written only because replacement is explicit
  | "unchanged"    // proposed equals current within tolerance: not a rewrite
  | "located"      // already located: skipped while replacement is off (the default)
  | "remote"       // an Immich entry: the engine cannot target it
  | "video"        // videos carry no location metadata
  | "index-only";  // known from the Library Index alone: the drive may be offline

/** the eligibility categories that skip a target instead of writing it */
export type GeotagSkipReason = "remote" | "video" | "index-only" | "located";
export type GeotagIntrinsicSkip = Exclude<GeotagSkipReason, "located">;

/** Categories the photo engine can never write, shared by UI and recovery.
 * Rust assigns mounted videos IDs strictly below -(2 ** 41). That local
 * exception belongs to Geotag, not to immich.ts's shared negative-ID rule:
 * actual Immich videos keep their ordinary negative IDs and stay remote. */
const FIRST_MOUNTED_VIDEO_ID = -(2 ** 41);
export function geotagIntrinsicSkip(photo: ImageEntry): GeotagIntrinsicSkip | null {
  if (isVideo(photo) && photo.imgid < FIRST_MOUNTED_VIDEO_ID) return "video";
  if (isRemote(photo)) return "remote";
  if (isVideo(photo)) return "video";
  if (photo.indexOnly) return "index-only";
  return null;
}

export function classifyGeotagTarget(
  photo: ImageEntry,
  proposed: GeoCoordinates,
  replaceExisting: boolean,
  currentOverride?: GeolocationValue | null,
): GeotagEligibility {
  const intrinsic = geotagIntrinsicSkip(photo);
  if (intrinsic) return intrinsic;
  const current = currentOverride === undefined ? photo.location ?? null : currentOverride;
  if (sameCoordinates(current, proposed)) return "unchanged";
  if (current) return replaceExisting ? "replace" : "located";
  return "eligible";
}

/** the current row for a staged path+version, never an old numeric imgid */
export function geotagTargetPhoto(
  photos: readonly ImageEntry[],
  target: { path: string; version?: number },
): ImageEntry | undefined {
  return photos.find((photo) => photo.path === target.path && (photo.version ?? 0) === (target.version ?? 0));
}

export type GeotagPhotoIndex = ReadonlyMap<string, ImageEntry>;
/** First row wins, matching geotagTargetPhoto's existing .find() behavior. */
export function indexGeotagPhotos(photos: readonly ImageEntry[]): GeotagPhotoIndex {
  const index = new Map<string, ImageEntry>();
  for (const photo of photos) {
    const key = geotagTargetKey(photo);
    if (!index.has(key)) index.set(key, photo);
  }
  return index;
}

/** Reuse an index only while its source listing is alive. Weak keys let a
 * closed folder's rows and index be collected instead of retaining a library. */
let geotagPhotoIndexCache = new WeakMap<readonly ImageEntry[], GeotagPhotoIndex>();
export function cachedGeotagPhotoIndex(photos: readonly ImageEntry[]): GeotagPhotoIndex {
  let index = geotagPhotoIndexCache.get(photos);
  if (!index) {
    index = indexGeotagPhotos(photos);
    geotagPhotoIndexCache.set(photos, index);
  }
  return index;
}

/** Drop every entry when Geotag closes, even if its listing stays mounted. */
export function clearCachedGeotagPhotoIndexes(): void {
  geotagPhotoIndexCache = new WeakMap<readonly ImageEntry[], GeotagPhotoIndex>();
}

/** Eligibility from an already resolved row; all callers share override order. */
export function geotagResolvedTargetEligibility(
  photo: ImageEntry | undefined,
  target: GeotagDraftTarget,
  proposed: GeoCoordinates,
  replaceExisting: boolean,
  currentOverride?: GeolocationValue | null,
): GeotagEligibility {
  if (!photo) return "index-only";
  const outcome = target.outcome;
  const conflictCurrent = outcome?.status === "conflicted"
    && Object.prototype.hasOwnProperty.call(outcome, "current");
  const readCurrent = Object.prototype.hasOwnProperty.call(target, "authoritativeCurrent")
    && target.authoritativeCurrent !== undefined;
  let current = photo.location ?? null;
  if (readCurrent) current = target.authoritativeCurrent ?? null;
  if (conflictCurrent && outcome.status === "conflicted") current = outcome.current ?? null;
  if (currentOverride !== undefined) current = currentOverride;
  return classifyGeotagTarget(photo, proposed, replaceExisting, current);
}

/** Indexed form for bulk panel and Apply planning over a whole folder. */
export function geotagIndexedTargetEligibility(
  photos: GeotagPhotoIndex,
  target: GeotagDraftTarget,
  proposed: GeoCoordinates,
  replaceExisting: boolean,
  currentOverride?: GeolocationValue | null,
): GeotagEligibility {
  return geotagResolvedTargetEligibility(photos.get(geotagTargetKey(target)), target, proposed, replaceExisting, currentOverride);
}

/** one eligibility rule for the panel and the Apply coordinator; missing rows stay offline/skipped.
 * A conflict reply's current value is authoritative, even when it is null. An
 * optional explicit current value lets App/panel supply a newer authoritative
 * read without first copying it into ImageEntry.location. */
export function geotagTargetEligibility(
  photos: readonly ImageEntry[],
  target: GeotagDraftTarget,
  proposed: GeoCoordinates,
  replaceExisting: boolean,
  currentOverride?: GeolocationValue | null,
): GeotagEligibility {
  return geotagResolvedTargetEligibility(geotagTargetPhoto(photos, target), target, proposed, replaceExisting, currentOverride);
}

/** Explicit-current form for callers that have just completed an engine read. */
export function geotagTargetEligibilityWithCurrent(
  photos: readonly ImageEntry[],
  target: GeotagDraftTarget,
  proposed: GeoCoordinates,
  replaceExisting: boolean,
  current: GeolocationValue | null,
): GeotagEligibility {
  return geotagTargetEligibility(photos, target, proposed, replaceExisting, current);
}

export type GeotagSummary = {
  total: number;
  eligible: number;
  replace: number;
  unchanged: number;
  located: number;
  remote: number;
  video: number;
  indexOnly: number;
  /** photos with no location yet */
  withoutLocation: number;
  /** photos that already hold a location: located + replace + unchanged */
  alreadyLocated: number;
  /** remote + video + index-only, each named by its category above */
  ineligible: number;
  /** what an ordinary Apply writes: eligible + replace ("Apply to N · replaces R") */
  willWrite: number;
  /** of willWrite, the ones replacing an existing location; counted independently of skips */
  replacing: number;
};

/** the per-category counts of a target list; every target falls in exactly one category */
export function summarizeGeotagTargets(
  photos: readonly ImageEntry[],
  proposed: GeoCoordinates,
  replaceExisting: boolean,
): GeotagSummary {
  const counts: Record<GeotagEligibility, number> = {
    eligible: 0, replace: 0, unchanged: 0, located: 0, remote: 0, video: 0, "index-only": 0,
  };
  for (const photo of photos) counts[classifyGeotagTarget(photo, proposed, replaceExisting)]++;
  const withoutLocation = counts.eligible;
  const alreadyLocated = counts.located + counts.replace + counts.unchanged;
  const ineligible = counts.remote + counts.video + counts["index-only"];
  return {
    total: photos.length,
    eligible: counts.eligible,
    replace: counts.replace,
    unchanged: counts.unchanged,
    located: counts.located,
    remote: counts.remote,
    video: counts.video,
    indexOnly: counts["index-only"],
    withoutLocation,
    alreadyLocated,
    ineligible,
    willWrite: counts.eligible + counts.replace,
    replacing: counts.replace,
  };
}

/**
 * an engine-supplied geolocation: the full previous value (null = no
 * location), or explicitly unknown when the engine has not supplied one.
 * Never constructed from a cached ImageEntry, whose older rows can omit elevation.
 */
export type EngineGeolocation =
  | { known: true; value: GeolocationValue | null }
  | { known: false };

/** reason codes for a target a run never sent */
export type GeotagNotAttemptedReason =
  | "stopped"
  | "unknown-stop"
  | "engine-restarted"
  | "drive-unavailable"
  | "request-refused";

/**
 * the outcome a draft target carries. Applied and unchanged targets leave the
 * draft, so those replies are recorded on the run counts and the Undo entry
 * instead of on a target.
 */
export type GeotagOutcome =
  | { status: "pending" }
  | { status: "failed"; reason: string; reviewed: boolean }
  | { status: "conflicted"; current?: GeolocationValue | null; reviewed: boolean }
  | { status: "unknown"; reason: string }
  | { status: "not-attempted"; reason: GeotagNotAttemptedReason }
  | { status: "skipped"; category: GeotagSkipReason; reviewed?: boolean };

/** A normalized one-photo reply. Optional value fields deliberately retain
 * the wire's missing-versus-null distinction; store code must not invent a
 * full before/after value when the engine omitted one. */
export type GeotagReply =
  | { status: "applied"; before?: GeolocationValue | null; after?: GeolocationValue | null }
  | { status: "unchanged"; before?: GeolocationValue | null; after?: GeolocationValue | null }
  | { status: "conflicted"; current?: GeolocationValue | null }
  | { status: "failed"; reason: string }
  | { status: "not-attempted"; reason: GeotagNotAttemptedReason }
  | { status: "unknown"; reason: string }
  | { status: "skipped"; category: GeotagSkipReason; reviewed?: boolean };

/** The normalized result of an Undo write. `unchanged` is retained until the
 * full after value proves that the requested before value is already present. */
export type GeotagUndoReply =
  | { status: "undone"; before?: GeolocationValue | null; after?: GeolocationValue | null }
  | { status: "unchanged"; before?: GeolocationValue | null; after?: GeolocationValue | null }
  | { status: "failed"; reason: string }
  | { status: "conflicted"; current?: GeolocationValue | null; reviewed?: boolean }
  | { status: "not-attempted"; reason: GeotagNotAttemptedReason }
  | { status: "unknown"; reason: string };

export type GeotagDraftTarget = {
  /** persistent identity: path + version */
  path: string;
  version: number;
  /** the engine epoch this snapshot was taken in; a request refuses a changed epoch */
  epoch: number;
  /** display only; resolved again from path + version after every authoritative read */
  imgid: number;
  /** the place group this target belongs to; absent only in older in-memory snapshots */
  groupId?: number;
  /** snapshot serial used to reject stale authoritative reads */
  revision?: number;
  /** the run that produced this outcome, for result accounting only */
  runId?: number;
  /** latest authoritative current from revalidation; presence is distinct from null */
  authoritativeCurrent?: GeolocationValue | null;
  /** the engine-supplied full previous value, elevation included */
  before: EngineGeolocation;
  /** the conflict baseline a write sends; a conflict review moves it to the reviewed current value */
  expected: EngineGeolocation;
  outcome: GeotagOutcome;
};

/** An authoritative engine read used for explicit revalidation. `current` is
 * required (null is a real value); optional before/expected values must also
 * come from that read, never from a cached ImageEntry. */
export type GeotagAuthoritativeRead = {
  path: string;
  version: number;
  imgid: number;
  epoch: number;
  current: GeolocationValue | null;
  before?: EngineGeolocation;
  expected?: EngineGeolocation;
};

export type GeotagDraftGroup = {
  id: number;
  /** the staged coordinates; the payload stores coordinates only */
  proposed: GeoCoordinates;
  /** a zoomed-out globe drop can be refined with the map's zoom controls */
  approximate?: boolean;
  /** an optional offline place name, never a second location payload field */
  label?: string;
};

export type GeotagDraft = {
  /** the latest staged coordinates, retained for the original single-draft API */
  proposed: GeoCoordinates;
  /** the replacement rule: off by default, so existing locations skip */
  replaceExisting: boolean;
  /** the draft owns its target snapshots; filter and selection changes never retarget them */
  targets: GeotagDraftTarget[];
  /** independent places made by repeated form, pin, or photo-drop assignments */
  groups?: GeotagDraftGroup[];
};

/** The groups in a draft, including the original single-group shape. */
export function geotagGroups(draft: GeotagDraft): GeotagDraftGroup[] {
  return draft.groups?.length ? draft.groups : [{ id: 0, proposed: draft.proposed }];
}

/** The place group and coordinates belonging to one target, never the latest drop for every target. */
export function geotagTargetGroup(draft: GeotagDraft, target: GeotagDraftTarget): GeotagDraftGroup {
  const groups = geotagGroups(draft);
  return groups.find((group) => group.id === (target.groupId ?? 0)) ?? groups[0];
}

export function geotagTargetProposal(draft: GeotagDraft, target: GeotagDraftTarget): GeoCoordinates {
  return geotagTargetGroup(draft, target).proposed;
}

export type GeotagRunCounts = {
  applied: number;
  unchanged: number;
  skipped: number;
  failed: number;
  conflicted: number;
  unknown: number;
  notAttempted: number;
  /** Present on Undo runs; optional keeps the original Apply result shape. */
  undone?: number;
};

export type GeotagRunResult = GeotagReply["status"] | GeotagUndoReply["status"];
export type GeotagRunTarget = GeotagDraftTarget | GeotagUndoTarget;

export type GeotagRun = {
  /** Fresh attempt identity for Apply, Retry and Undo; late replies carry it. */
  id: number;
  mode: "apply" | "retry" | "undo";
  status: "applying" | "stopped" | "finished";
  /** path+version keys planned for this attempt, in execution order */
  candidates: string[];
  /** The one started key whose reply may still settle; null between items. */
  inFlight: string | null;
  /** Frozen snapshots used for replies even if the mutable draft changes. */
  targets: GeotagRunTarget[];
  /** Frozen Apply proposals, keyed like candidates. */
  proposals: Record<string, GeoCoordinates>;
  /** Latest reply for each target in this attempt; counts derive from this. */
  results: Record<string, GeotagRunResult>;
  counts: GeotagRunCounts;
};

export type GeotagUndoTarget = {
  path: string;
  version: number;
  epoch: number;
  imgid: number;
  /** snapshot serial used by explicit revalidation and stale-read rejection */
  revision?: number;
  /** the Undo run that produced a retained outcome, for result accounting only */
  runId?: number;
  /**
   * the engine-returned full values, elevation included. Undo sends `after`
   * as the expected value and `before` as the new value, with restoring: true.
   */
  before: GeolocationValue | null;
  after: GeolocationValue | null;
  outcome: { status: "pending" } | GeotagUndoReply;
};

/** the latest applied set; a new ordinary Apply replaces it, Done keeps it */
export type GeotagUndoEntry = { id: number; targets: GeotagUndoTarget[] };

export type GeotagState = {
  draft: GeotagDraft | null;
  run: GeotagRun | null;
  undo: GeotagUndoEntry | null;
};

/** what a run may do with a target: write it, record it unchanged, skip it, or leave it blocked */
export type GeotagAttempt = "write" | "unchanged" | "skip" | "blocked";

/** Reviewed Retry is an action for all three non-blocked decisions, not only writes. */
export function isGeotagAttemptActionable(attempt: GeotagAttempt): boolean {
  return attempt !== "blocked";
}

/**
 * what an ordinary Apply run does with a target whose eligibility was just
 * recomputed. Done never turns a failed, conflicted or unknown target into an
 * ordinary candidate: failed needs review then the explicit Retry action,
 * conflicted needs its reviewed-issues decision, and unknown stays blocked
 * pending a re-read. A not-attempted or skipped target follows the current
 * eligibility, so the explicit replacement rule re-considers a location skip.
 */
export function ordinaryAttempt(target: GeotagDraftTarget, eligibility: GeotagEligibility): GeotagAttempt {
  switch (target.outcome.status) {
    case "failed":
    case "conflicted":
    case "unknown":
      return "blocked";
    case "pending":
    case "not-attempted":
    case "skipped":
      if (eligibility === "eligible" || eligibility === "replace") return "write";
      if (eligibility === "unchanged") return "unchanged";
      return "skip";
  }
}

/**
 * what the explicit reviewed-issues action does with a target, following the
 * skip/replace rule: a reviewed failure is retried, and a reviewed conflict —
 * whose expected value the review moved to the current value shown — is
 * written only when the replacement rule allows it, else skipped. Unknown
 * never appears here: it needs a post-restart re-read, not a retry.
 */
export function reviewedAttempt(target: GeotagDraftTarget, eligibility: GeotagEligibility): GeotagAttempt {
  const outcome = target.outcome;
  if (outcome.status !== "failed" && outcome.status !== "conflicted") return "blocked";
  if (!outcome.reviewed) return "blocked";
  if (outcome.status === "conflicted"
    && !Object.prototype.hasOwnProperty.call(outcome, "current")) return "blocked";
  if (eligibility === "remote" || eligibility === "video" || eligibility === "index-only") return "skip";
  if (eligibility === "unchanged") return "unchanged";
  // Replace off is a skip for every reviewed outcome, not just conflicts.
  if (eligibility === "located") return "skip";
  if (eligibility === "eligible" || eligibility === "replace") return "write";
  return "skip";
}

export type GeotagOutcomeCounts = Record<GeotagOutcome["status"], number>;

/** the remaining draft targets counted by outcome status, for the draft card badges */
export function countGeotagOutcomes(targets: readonly GeotagDraftTarget[]): GeotagOutcomeCounts {
  const counts: GeotagOutcomeCounts = { pending: 0, failed: 0, conflicted: 0, unknown: 0, "not-attempted": 0, skipped: 0 };
  for (const target of targets) counts[target.outcome.status]++;
  return counts;
}

/** the applied targets an Undo may still send: the latest applied set, minus what Undo already finished */
export function pendingUndoTargets(state: GeotagState): GeotagUndoTarget[] {
  return state.undo?.targets.filter((target) => target.outcome.status === "pending") ?? [];
}

/** Retained Undo rows visible outside the main pending-Undo action. Finished
 * rows never list. Current pending rows use the main Undo; when an epoch is
 * supplied, a stale pending row remains visible solely for explicit Re-read. */
export function retainedUndoTargets(state: GeotagState, epoch?: number): GeotagUndoTarget[] {
  return state.undo?.targets.filter((target) => {
    if (target.outcome.status === "undone") return false;
    if (target.outcome.status === "pending") return epoch !== undefined && target.epoch !== epoch;
    return true;
  }) ?? [];
}
