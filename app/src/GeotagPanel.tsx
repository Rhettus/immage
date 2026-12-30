// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Phase 1 bulk-geotag panel, presented inside the Map panel's Geotag tab.
// Presentational only: it stages one draft location for the exact selected
// versions through onStage, shows the draft's per-target eligibility and
// outcomes, and sends Apply/Retry, Stop, Done and metadata Undo through props.
// Draft, run and Undo state live in geotagStore (useGeotag); the Apply
// coordinator owns the writes, and applied or unchanged targets leave the
// draft through the store's recordGeotagOutcome, never through this panel.
//
// Failures and conflicts are never marked reviewed inline: their Review action
// opens the explicit Review dialog, whose own action marks the group's rows
// reviewed and leaves the Retry press to the user. Unknown rows offer Re-read
// only, never Retry. Retained Undo outcomes list per-target explicit actions,
// and the main Undo button covers pending targets only, so no retained outcome
// is ever retried implicitly.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { GroupHeading } from "./GroupHeading";
import { formatNumber, t } from "./i18n";
import type { ImageEntry } from "./library";
import {
  countNotInView,
  filterHiddenCount,
  geotagGroups,
  geotagIntrinsicSkip,
  geotagResolvedTargetEligibility,
  geotagTargetGroup,
  geotagTargetKey,
  geotagTargetProposal,
  geotagTargets,
  geotagStripWindow,
  hiddenPartnerCount,
  indexGeotagPhotos,
  isGeotagAttemptActionable,
  ordinaryAttempt,
  parseCoordinates,
  pendingUndoTargets,
  retainedUndoTargets,
  reviewedAttempt,
  type EngineGeolocation,
  type GeoCoordinates,
  type GeolocationValue,
  type GeotagAttempt,
  type GeotagDraft,
  type GeotagDraftGroup,
  type GeotagDraftTarget,
  type GeotagEligibility,
  type GeotagNotAttemptedReason,
  type GeotagPhotoIndex,
  type GeotagRunCounts,
  type GeotagUndoTarget,
} from "./geotagModel";
import {
  clearGeotagDraft,
  dismissGeotagRun,
  geotagOperationActive,
  geotagState,
  removeGeotagGroup,
  reviewGeotagConflict,
  reviewGeotagFailure,
  reviewGeotagGroup,
  reviewGeotagUndoConflict,
  setGeotagReplaceExisting,
  useGeotag,
  useGeotagReview,
} from "./geotagStore";
import { baseName } from "./paths";
import { PanelCard } from "./PanelCard";
import { useDialogFocus } from "./useDialogFocus";
import "./geotag.css";

export type GeotagPanelProps = {
  photos: readonly ImageEntry[];
  view: readonly ImageEntry[];
  selection: ReadonlySet<number>;
  companions: ReadonlyMap<number, readonly ImageEntry[]>;
  busy: boolean;
  /** true while the post-restart recovery re-reads unknown or epoch-stale snapshots */
  recovering?: boolean;
  /** the current engine epoch; a retained Undo snapshot from an older epoch is stale */
  epoch: number;
  onStage(proposed: GeoCoordinates, targets: ImageEntry[], options?: { approximate?: boolean; label?: string }): void;
  onApply(mode: "apply" | "retry"): void;
  onRefine?(): void;
  onStop(): void;
  /** no selection undoes every pending target; keys retry one retained outcome explicitly */
  onUndo(selection?: readonly string[]): void;
  onReread(target: GeotagDraftTarget | GeotagUndoTarget): void;
};

const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

/** coordinates stay left-to-right and keep the comparison rule's six decimals */
const COORDINATE_FORMAT: Intl.NumberFormatOptions = { maximumFractionDigits: 6 };
const coordinateText = (value: GeoCoordinates): string =>
  `${formatNumber(value.latitude, COORDINATE_FORMAT)}, ${formatNumber(value.longitude, COORDINATE_FORMAT)}`;

/** a full engine value: coordinates plus elevation when the engine recorded it.
 * Missing stays distinct from an explicit null location. */
const geolocationText = (value: GeolocationValue | null | undefined): string => {
  if (value === undefined) return t("geotag.valueUnknown");
  if (value === null) return t("geotag.currentNone");
  const elevation = value.elevation;
  return coordinateText(value) + (elevation === null || elevation === undefined
    ? ""
    : ` · ${t("geotag.elevationValue", { value: formatNumber(elevation) })}`);
};

/** an engine-supplied before/expected baseline; unknown is never invented from a cached row */
const engineValueText = (value: EngineGeolocation): string =>
  value.known ? geolocationText(value.value) : t("geotag.valueUnknown");

/** the current value a row shows, in the model's resolution order: a conflict
 * reply's current is authoritative (missing stays distinct from null), then a
 * revalidation read, then the cached row */
const rowCurrent = (target: GeotagDraftTarget, photo: ImageEntry | undefined): GeolocationValue | null | undefined => {
  const outcome = target.outcome;
  if (outcome.status === "conflicted" && hasOwn(outcome, "current")) return outcome.current;
  if (hasOwn(target, "authoritativeCurrent") && target.authoritativeCurrent !== undefined) return target.authoritativeCurrent;
  return photo?.location ?? null;
};

/** reason codes the model defines are translated; engine detail passes through as data */
const reasonText = (reason: string): string => {
  switch (reason) {
    case "baseline-unknown": return t("geotag.reasonBaselineUnknown");
    case "not-written": return t("geotag.reasonNotWritten");
    case "write-failed": return t("geotag.reasonWriteFailed");
    case "reply-lost": return t("geotag.reasonReplyLost");
    default: return reason;
  }
};

const notAttemptedText = (reason: GeotagNotAttemptedReason): string => {
  switch (reason) {
    case "stopped": return t("geotag.notAttemptedStopped");
    case "unknown-stop": return t("geotag.notAttemptedUnknownStop");
    case "engine-restarted": return t("geotag.notAttemptedEngineRestarted");
    case "drive-unavailable": return t("geotag.notAttemptedDriveUnavailable");
    case "request-refused": return t("geotag.notAttemptedRequestRefused");
  }
};

/** one category vocabulary for a pending target's eligibility and a recorded skip */
const eligibilityText = (eligibility: GeotagEligibility): string => {
  switch (eligibility) {
    case "eligible": return t("geotag.statusEligible");
    case "replace": return t("geotag.statusReplace");
    case "unchanged": return t("geotag.statusUnchanged");
    case "located": return t("geotag.statusLocated");
    case "remote": return t("geotag.statusRemote");
    case "video": return t("geotag.statusVideo");
    case "index-only": return t("geotag.statusIndexOnly");
  }
};

/** the run's result counts, in a fixed order, each named only when non-zero */
const RESULT_KEYS: [keyof GeotagRunCounts, string][] = [
  ["applied", "geotag.resultApplied"],
  ["undone", "geotag.resultUndone"],
  ["unchanged", "geotag.resultUnchanged"],
  ["skipped", "geotag.resultSkipped"],
  ["failed", "geotag.resultFailed"],
  ["conflicted", "geotag.resultConflicted"],
  ["unknown", "geotag.resultUnknown"],
  ["notAttempted", "geotag.resultNotAttempted"],
];

/** composed lines keep their separators here, out of the translation rules */
const joinParts = (parts: (string | false)[]): string =>
  parts.filter((part): part is string => !!part).join(" · ");

/** Remote and mounted-video rows cannot produce a useful engine read. A
 * recorded skip remains permanent even when the current listing row is gone;
 * index-only is deliberately excluded because it can be temporary/offline. */
function permanentGeotagSkip(target: GeotagDraftTarget | GeotagUndoTarget, photo: ImageEntry | undefined): boolean {
  if ("expected" in target && target.outcome.status === "skipped"
      && (target.outcome.category === "remote" || target.outcome.category === "video")) return true;
  if (!photo) return false;
  const intrinsic = geotagIntrinsicSkip(photo);
  return intrinsic === "remote" || intrinsic === "video";
}

/** A draft row can be authoritatively re-read after an engine restart, and a
 * current-epoch unknown or conflict can be revalidated manually. Other
 * current-epoch outcomes have no read path in App and do not offer the action.
 * Permanent remote/video rows never offer a read; temporary index-only rows do. */
export function geotagDraftCanReread(target: GeotagDraftTarget, epoch: number, photo?: ImageEntry): boolean {
  if (permanentGeotagSkip(target, photo)) return false;
  return target.epoch !== epoch || target.outcome.status === "unknown" || target.outcome.status === "conflicted";
}

/** The explicit per-target actions for a retained Undo outcome. Unknown is
 * never retried — it needs a re-read. A stale epoch (the engine restarted)
 * allows only a re-read, which reclassifies the outcome at the current epoch.
 * A conflict offers Review and Re-read, and Retry only once the review moved
 * the baseline through reviewGeotagUndoConflict. Every other retained
 * current-epoch outcome retries explicitly through onUndo([key]); no action
 * here retries all retained outcomes at once. */
export type GeotagUndoRowAction = "review" | "reread" | "retry";
export function geotagUndoRowActions(target: GeotagUndoTarget, epoch: number, photo?: ImageEntry): GeotagUndoRowAction[] {
  const outcome = target.outcome;
  if (outcome.status === "undone" || permanentGeotagSkip(target, photo)) return [];
  // A stale pending row still needs to be visible so its manual Re-read can
  // make it current; it simply is not offered to the main Undo write.
  if (target.epoch !== epoch || outcome.status === "unknown") return ["reread"];
  if (outcome.status === "pending") return [];
  if (outcome.status === "conflicted") return outcome.reviewed ? ["reread", "retry"] : ["review", "reread"];
  return ["retry"];
}

/** The draft rows a Review dialog's explicit action marks reviewed: the
 * group's unreviewed failed targets and its unreviewed conflicted targets
 * whose current value the engine supplied. Unknown rows never appear — they
 * offer Re-read, never Retry — and a conflict without a current value cannot
 * move its baseline, so the review action skips it. */
export function geotagReviewableTargets(rows: readonly { target: GeotagDraftTarget }[]): GeotagDraftTarget[] {
  return rows.map((row) => row.target).filter((target) => {
    const outcome = target.outcome;
    if (outcome.status === "failed") return !outcome.reviewed;
    if (outcome.status === "conflicted") {
      return !outcome.reviewed && hasOwn(outcome, "current") && outcome.current !== undefined;
    }
    return false;
  });
}

/** One draft target row as the panel derives it: the resolved photo and the
 * two independent attempt decisions share one eligibility computation. */
export type GeotagPanelRow = {
  target: GeotagDraftTarget;
  /** path+version identity; also the mounted row's React key */
  key: string;
  /** the resolved current row; undefined keeps the missing-row behavior */
  photo: ImageEntry | undefined;
  eligibility: GeotagEligibility;
  /** what an ordinary Apply run does with this target */
  attempt: GeotagAttempt;
  /** what the explicit reviewed Retry run does with this target */
  retryAttempt: GeotagAttempt;
};

/**
 * The panel's per-target rows over a reusable path+version photo index. One
 * O(1) index lookup per target replaces the old per-target scan of the photo
 * list, and the resolved row feeds both eligibility and row rendering.
 * First-write-wins matches geotagTargetPhoto's .find(), a missing row stays
 * index-only, and the group proposal keeps geotagTargetGroup's fallback to
 * the first group for older snapshots without a group id.
 */
export function geotagPanelRows(draft: GeotagDraft | null, photoIndex: GeotagPhotoIndex): GeotagPanelRow[] {
  if (!draft) return [];
  const groups = geotagGroups(draft);
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const fallback = groups[0];
  return draft.targets.map((target) => {
    const key = geotagTargetKey(target);
    const photo = photoIndex.get(key);
    const proposed = (groupById.get(target.groupId ?? 0) ?? fallback).proposed;
    const eligibility = geotagResolvedTargetEligibility(photo, target, proposed, draft.replaceExisting);
    return {
      target, key, photo, eligibility,
      attempt: ordinaryAttempt(target, eligibility),
      retryAttempt: reviewedAttempt(target, eligibility),
    };
  });
}

/** The panel's rows grouped by place group id, so each group renders its own
 * rows without rescanning the whole draft. */
export function groupGeotagPanelRows(rows: readonly GeotagPanelRow[]): ReadonlyMap<number, GeotagPanelRow[]> {
  const map = new Map<number, GeotagPanelRow[]>();
  for (const row of rows) {
    const id = row.target.groupId ?? 0;
    const list = map.get(id);
    if (list) list.push(row);
    else map.set(id, [row]);
  }
  return map;
}

/** The counts one offered action's button and summary describe. */
export type GeotagActionSummary = {
  /** non-blocked attempts: the candidates the coordinator plans for this action */
  actionable: number;
  /** attempts that write the proposed location */
  writes: number;
  /** writes that replace an existing location */
  replacing: number;
  /** skips of an already-located target while replacement is off */
  locatedSkips: number;
};

/**
 * Independent ordinary-Apply and reviewed-Retry summaries over the same rows.
 * The two attempt rules are mutually exclusive per row (ordinary attempts
 * cover pending/not-attempted/skipped outcomes, reviewed attempts cover
 * reviewed failed/conflicted ones), so no row is ever counted by both.
 */
export function summarizeGeotagAttempts(
  rows: readonly (Pick<GeotagPanelRow, "attempt" | "retryAttempt" | "eligibility"> & { target?: GeotagDraftTarget })[],
  epoch?: number,
): { apply: GeotagActionSummary; retry: GeotagActionSummary } {
  const apply: GeotagActionSummary = { actionable: 0, writes: 0, replacing: 0, locatedSkips: 0 };
  const retry: GeotagActionSummary = { actionable: 0, writes: 0, replacing: 0, locatedSkips: 0 };
  for (const row of rows) {
    if (epoch !== undefined && row.target?.epoch !== epoch) continue;
    if (isGeotagAttemptActionable(row.attempt)) {
      apply.actionable++;
      if (row.attempt === "write") {
        apply.writes++;
        if (row.eligibility === "replace") apply.replacing++;
      } else if (row.attempt === "skip" && row.eligibility === "located") {
        apply.locatedSkips++;
      }
    }
    if (isGeotagAttemptActionable(row.retryAttempt)) {
      retry.actionable++;
      if (row.retryAttempt === "write") {
        retry.writes++;
        if (row.eligibility === "replace") retry.replacing++;
      } else if (row.retryAttempt === "skip" && row.eligibility === "located") {
        retry.locatedSkips++;
      }
    }
  }
  return { apply, retry };
}

/** Estimated block size of one target row before it is measured; a measured
 * size replaces the estimate for that row key, so variable-height rows stay
 * aligned once they have mounted. */
export const GEOTAG_ROW_ESTIMATE = 30;
/** extra rows mounted beyond the visible range on each side */
export const GEOTAG_ROW_OVERSCAN = 6;
/** viewport assumed before the scroll container has measured itself */
const GEOTAG_WINDOW_VIEWPORT = 480;

/**
 * Prefix block-offsets for windowed rows. Measured sizes (per row key) win;
 * the estimate fills rows not measured yet. `starts` has keys.length + 1
 * entries and starts[keys.length] === total, the full scroll height.
 */
export function geotagRowOffsets(
  keys: readonly string[],
  sizes: ReadonlyMap<string, number>,
  estimate: number,
): { starts: number[]; total: number } {
  const gap = Number.isFinite(estimate) && estimate > 0 ? estimate : 1;
  const starts = new Array<number>(keys.length + 1);
  let at = 0;
  starts[0] = 0;
  for (let index = 0; index < keys.length; index++) {
    const measured = sizes.get(keys[index]);
    at += measured !== undefined && Number.isFinite(measured) && measured > 0 ? measured : gap;
    starts[index + 1] = at;
  }
  return { starts, total: at };
}

export type GeotagRowMeasurement = { index: number; size: number; estimated: number };
/** Anchor a whole ref-callback batch against one pre-measurement layout. In
 * particular, a row starting exactly at the anchor is not above it, even when
 * an earlier row's positive delta has already moved the browser's offset. */
export function geotagRowAnchorDelta(
  starts: readonly number[], offset: number, measurements: readonly GeotagRowMeasurement[],
  leadingExtent = 0,
): number {
  // `offset` includes leading chrome such as Review's thead; row starts do not.
  const anchor = offset - (Number.isFinite(leadingExtent) ? Math.max(0, leadingExtent) : 0);
  let delta = 0;
  for (const measurement of measurements) {
    if ((starts[measurement.index] ?? 0) < anchor) delta += measurement.size - measurement.estimated;
  }
  return delta;
}

/**
 * The mounted half-window of a vertical list, in row indexes: every row
 * intersecting [offset, offset + viewport), widened by overscan rows on both
 * sides and clamped to the list. Binary searches over the prefix offsets keep
 * this O(log n) whatever the list length.
 */
export function geotagListWindow(
  starts: readonly number[],
  offset: number,
  viewport: number,
  overscan: number,
): { start: number; end: number } {
  const count = Math.max(0, starts.length - 1);
  if (!count) return { start: 0, end: 0 };
  const scroll = Math.max(0, Number.isFinite(offset) ? offset : 0);
  const view = Math.max(0, Number.isFinite(viewport) ? viewport : 0);
  const extra = Math.max(0, Math.floor(Number.isFinite(overscan) ? overscan : 0));
  // first row whose block end lies below the scroll offset
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid + 1] <= scroll) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  // first row whose block start lies at or beyond the viewport end
  lo = first; hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < scroll + view) lo = mid + 1;
    else hi = mid;
  }
  const last = lo;
  const start = Math.max(0, Math.min(count, first - extra));
  const end = Math.max(start, Math.min(count, Math.max(last, view > 0 ? first + 1 : first) + extra));
  return { start, end };
}

/** The scroll position a windowed list reads from its own scroll container. */
export type GeotagScrollEvent = { currentTarget: HTMLElement };

/** Use the real DOM extent when it is available, so a Review header or other
 * chrome is included in clamping. The row total is a fallback for test doubles
 * and for the commit before new spacers have reached the DOM. */
export function geotagScrollMaximum(element: { scrollHeight?: number; clientHeight: number }, rowTotal: number): number {
  const domExtent = typeof element.scrollHeight === "number" && Number.isFinite(element.scrollHeight)
    ? element.scrollHeight : 0;
  return Math.max(0, Math.max(0, rowTotal, domExtent) - Math.max(0, element.clientHeight));
}

/** Center the whole row when it fits; an oversized row starts at its top and
 * the mounted action button can then be revealed independently. */
export function geotagRowRevealOffset(rowStart: number, rowEnd: number, viewport: number, maximum: number): number {
  const free = Math.max(0, viewport - Math.max(0, rowEnd - rowStart));
  return Math.max(0, Math.min(rowStart - Math.floor(free / 2), Math.max(0, maximum)));
}

type GeotagRect = { top: number; bottom: number };
/** A normal target must fit completely. An oversized action remains focusable
 * once its top is inside the scrollport, rather than retrying forever. */
export function geotagRectVisible(target: GeotagRect, view: GeotagRect): boolean {
  const targetHeight = target.bottom - target.top, viewHeight = view.bottom - view.top;
  return targetHeight > viewHeight
    ? target.top >= view.top - 1 && target.top <= view.bottom + 1
    : target.top >= view.top - 1 && target.bottom <= view.bottom + 1;
}

/** Move a clipped target to the nearest edge without an extra pixel that can
 * overshoot the one-pixel visibility tolerance and oscillate on the next pass. */
export function geotagRevealDelta(target: GeotagRect, view: GeotagRect): number {
  if (target.top < view.top - 1) return Math.floor(target.top - view.top);
  const targetHeight = target.bottom - target.top, viewHeight = view.bottom - view.top;
  if (targetHeight <= viewHeight && target.bottom > view.bottom + 1) {
    return Math.ceil(target.bottom - view.bottom);
  }
  return Math.ceil(target.top - view.top);
}

export type GeotagRowWindow = {
  /** mounted row index range [start, end) */
  start: number;
  end: number;
  /** actual element and measured viewport, for post-mount focus retries */
  scrollElement: HTMLElement | null;
  viewport: number;
  /** spacer block sizes that keep the full scroll height */
  topPad: number;
  bottomPad: number;
  /** current offset and measurement revision, for post-layout focus retries */
  offset: number;
  measureVersion: number;
  /** true when every mounted row's DOM height matches its recorded measurement */
  settled(): boolean;
  onScroll(event: GeotagScrollEvent): void;
  /** attach the actual scroll element, including conditional remounts */
  bindRef(node: HTMLElement | null): void;
  /** record a mounted row's measured block size; node null is an unmount */
  measureRow(key: string, index: number, node: HTMLElement | null): void;
  /** record leading chrome, such as Review's table header, outside row offsets */
  measureLeading(node: HTMLElement | null): void;
  /** widen the window so the key's row mounts, e.g. before focusing it */
  reveal(key: string, button?: HTMLElement): void;
};

/** Keep keyboard focus inside a windowed list when its focused child is about
 * to unmount. The scroller itself is the fallback, so strip arrows and End keep
 * working and vertical-list users do not lose focus to the document body. */
export function geotagFocusScrollerOutside(element: HTMLElement, start: number, end: number, kind: "row" | "strip" = "row"): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || typeof element.contains !== "function" || !element.contains(active)) return;
  if (typeof active.closest !== "function") return;
  const row = active.closest<HTMLElement>(kind === "strip" ? "[data-strip-index]" : "[data-geotag-row-index]");
  if (!row) return;
  const value = kind === "strip" ? row.dataset.stripIndex : row.dataset.geotagRowIndex;
  if (value === undefined) return;
  const index = Number(value);
  if (Number.isInteger(index) && (index < start || index >= end)) element.focus();
}

/**
 * Windowed mounting for one vertical target list, following the target
 * strip's measured-window pattern. The existing scroll container keeps its
 * role: it owns the scroll offset (read from the scroll event itself, and
 * from the element on mount and resize), and spacer rows preserve the full
 * scroll height while only the visible rows plus overscan mount. Measured
 * row sizes are cached per row key; a row above the viewport that measures
 * differently anchors the scroll offset by the delta so reading content
 * does not jump. Counts and actions always come from the full row list,
 * never from the mounted window.
 */
function useGeotagRowWindow(keys: readonly string[], scrollRef: RefObject<HTMLElement | null>, resetKey: unknown = null): GeotagRowWindow {
  const [view, setView] = useState({ offset: 0, viewport: 0 });
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [leadingExtent, setLeadingExtent] = useState(0);
  const [leadingElement, setLeadingElement] = useState<HTMLElement | null>(null);
  const leadingRef = useRef(0);
  const sizesRef = useRef<Map<string, number>>(new Map());
  const [sizesVersion, setSizesVersion] = useState(0);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const viewRef = useRef(view);
  viewRef.current = view;
  const resetRef = useRef(resetKey);
  // Row refs can publish the browser's newly clamped offset in a render before
  // the reset layout effect runs. Keep the reset explicit until it is applied,
  // rather than letting that render overwrite the intended zero.
  const pendingResetRef = useRef<number | null>(null);
  if (!Object.is(resetRef.current, resetKey)) {
    resetRef.current = resetKey;
    pendingResetRef.current = 0;
    viewRef.current = { offset: 0, viewport: viewRef.current.viewport };
  }
  const bindRef = useCallback((node: HTMLElement | null) => {
    scrollRef.current = node;
    setElement(node);
  }, [scrollRef]);
  const measureLeading = useCallback((node: HTMLElement | null) => {
    setLeadingElement(node);
    if (!node) return; // detach the observer but retain the closed Review's extent
    const size = Math.max(0, node.offsetHeight);
    if (leadingRef.current === size) return;
    leadingRef.current = size;
    setLeadingExtent(size);
  }, []);
  useLayoutEffect(() => {
    if (!leadingElement) return;
    measureLeading(leadingElement);
    const observer = new ResizeObserver(() => measureLeading(leadingElement));
    observer.observe(leadingElement);
    return () => observer.disconnect();
  }, [leadingElement, measureLeading]);

  // forget measurements of rows that left the list
  useEffect(() => {
    const sizes = sizesRef.current;
    const live = new Set(keys);
    let changed = false;
    for (const key of [...sizes.keys()]) {
      if (!live.has(key)) { sizes.delete(key); changed = true; }
    }
    if (changed) setSizesVersion((version) => version + 1);
  }, [keys]);

  const { starts, total } = useMemo(
    () => geotagRowOffsets(keys, sizesRef.current, GEOTAG_ROW_ESTIMATE),
    [keys, sizesVersion],
  );
  const offsetsRef = useRef(starts);
  offsetsRef.current = starts;
  const totalRef = useRef(total);
  totalRef.current = total;
  const measurementBatchRef = useRef<{
    element: HTMLElement;
    offset: number;
    starts: readonly number[];
    measurements: GeotagRowMeasurement[];
  } | null>(null);

  const viewport = view.viewport > 0 ? view.viewport : GEOTAG_WINDOW_VIEWPORT;
  const { start, end } = geotagListWindow(starts, view.offset - leadingExtent, viewport, GEOTAG_ROW_OVERSCAN);

  // read the offset from the scroll event itself; the effect below covers
  // mount and container resize in the real DOM
  const onScroll = useCallback((event: GeotagScrollEvent) => {
    const { scrollTop, clientHeight } = event.currentTarget;
    // A hidden Collapse frame can report zero after the browser clears its
    // scrollTop. That is not a user scroll and must not erase the saved offset.
    if (clientHeight <= 0) return;
    const next = geotagListWindow(offsetsRef.current, scrollTop - leadingRef.current,
      clientHeight, GEOTAG_ROW_OVERSCAN);
    geotagFocusScrollerOutside(event.currentTarget, next.start, next.end);
    setView((old) => old.offset === scrollTop && old.viewport === clientHeight
      ? old : { offset: scrollTop, viewport: clientHeight });
  }, []);

  useLayoutEffect(() => {
    if (!element) return;
    let live = true;
    // Restoration belongs to element attachment and an explicit reset, not to
    // every row measurement. Reapplying an old offset when `total` changes can
    // mount more rows above the viewport and feed back into further measurements.
    let restore: number | null = pendingResetRef.current ?? viewRef.current.offset;
    let hidden = element.clientHeight <= 0;
    const measure = () => {
      if (!live) return;
      const height = element.clientHeight;
      if (height <= 0) { hidden = true; return; }
      // If a zero-height frame interrupted restoration, resume from the latest
      // saved offset when the element gains a real viewport again.
      if (hidden && restore === null) restore = viewRef.current.offset;
      hidden = false;
      if (restore !== null) {
        const maximum = geotagScrollMaximum(element, totalRef.current + leadingRef.current);
        element.scrollTop = Math.max(0, Math.min(restore, maximum));
        pendingResetRef.current = null;
        restore = null;
      }
      const next = { offset: element.scrollTop, viewport: height };
      setView((old) => old.offset === next.offset && old.viewport === next.viewport ? old : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => { live = false; observer.disconnect(); };
  }, [element, resetKey]);

  useLayoutEffect(() => {
    if (!element || element.clientHeight <= 0) return;
    // A shorter replacement list still needs clamping, but read the position
    // the browser actually has now rather than restoring an older render's offset.
    const maximum = geotagScrollMaximum(element, total + leadingExtent);
    if (element.scrollTop <= maximum) return;
    element.scrollTop = maximum;
    const next = { offset: element.scrollTop, viewport: element.clientHeight };
    setView((old) => old.offset === next.offset && old.viewport === next.viewport ? old : next);
  }, [element, total, leadingExtent]);

  // Row refs all see the same pre-measurement offset and prefix layout. Apply
  // their accumulated anchor once after the commit, rather than letting each
  // callback compare against an offset already changed by its predecessor.
  useLayoutEffect(() => {
    const batch = measurementBatchRef.current;
    measurementBatchRef.current = null;
    if (!batch || scrollRef.current !== batch.element || batch.element.clientHeight <= 0) return;
    const delta = geotagRowAnchorDelta(batch.starts, batch.offset, batch.measurements, leadingRef.current);
    if (delta) {
      const maximum = geotagScrollMaximum(batch.element, totalRef.current + leadingRef.current);
      batch.element.scrollTop = Math.max(0, Math.min(batch.offset + delta, maximum));
    }
    const next = { offset: batch.element.scrollTop, viewport: batch.element.clientHeight };
    setView((old) => old.offset === next.offset && old.viewport === next.viewport ? old : next);
  });

  const measureRow = useCallback((key: string, index: number, node: HTMLElement | null) => {
    if (!node) return;
    const size = node.offsetHeight;
    if (!size) return;
    const sizes = sizesRef.current;
    const previous = sizes.get(key);
    if (previous === size) return;
    // Record the first measurement even when it equals the estimate; the focus
    // settled check must be able to distinguish that row from an unmeasured one.
    const estimated = previous ?? GEOTAG_ROW_ESTIMATE;
    const element = scrollRef.current;
    if (element) {
      let batch = measurementBatchRef.current;
      if (!batch || batch.element !== element || batch.starts !== offsetsRef.current) {
        batch = { element, offset: element.scrollTop, starts: offsetsRef.current, measurements: [] };
        measurementBatchRef.current = batch;
      }
      batch.measurements.push({ index, size, estimated });
    }
    sizes.set(key, size);
    setSizesVersion((version) => version + 1);
  }, [scrollRef]);

  const reveal = useCallback((key: string, button?: HTMLElement) => {
    const index = keysRef.current.indexOf(key);
    if (index < 0) return;
    const rowStart = offsetsRef.current[index] ?? 0;
    const rowEnd = offsetsRef.current[index + 1] ?? rowStart;
    const element = scrollRef.current;
    // A collapsed or not-yet-mounted list keeps the focus request pending; the
    // caller retries after its element and viewport arrive.
    if (!element || element.clientHeight <= 0) return;
    const height = element.clientHeight;
    if (button && typeof button.getBoundingClientRect === "function"
        && typeof element.getBoundingClientRect === "function") {
      const viewRect = element.getBoundingClientRect();
      const row = typeof button.closest === "function"
        ? button.closest<HTMLElement>("[data-geotag-row-index]") : null;
      const rowRect = row && typeof row.getBoundingClientRect === "function" ? row.getBoundingClientRect() : null;
      const buttonRect = button.getBoundingClientRect();
      const viewHeight = viewRect.bottom - viewRect.top;
      // A row that fits keeps the whole-row contract. For an oversized row,
      // only its action must be visible, using real rectangles that include
      // any Review header above the rows.
      const target = rowRect && rowRect.bottom - rowRect.top <= viewHeight ? rowRect : buttonRect;
      if (geotagRectVisible(target, viewRect)) {
        setView((old) => old.offset === element.scrollTop && old.viewport === height
          ? old : { offset: element.scrollTop, viewport: height });
        return;
      }
      const delta = geotagRevealDelta(target, viewRect);
      const maximum = geotagScrollMaximum(element, totalRef.current + leadingRef.current);
      element.scrollTop = Math.max(0, Math.min(element.scrollTop + delta, maximum));
      setView({ offset: element.scrollTop, viewport: height });
      return;
    }
    const offsetNow = element.scrollTop;
    const leading = leadingRef.current;
    if (rowStart + leading >= offsetNow && rowEnd + leading <= offsetNow + height) {
      // The browser may already have moved the element before React's view
      // caught up. Synchronize it so the visible row actually mounts.
      setView((old) => old.offset === offsetNow && old.viewport === height
        ? old : { offset: offsetNow, viewport: height });
      return;
    }
    const maximum = geotagScrollMaximum(element, totalRef.current + leading);
    element.scrollTop = geotagRowRevealOffset(rowStart + leading, rowEnd + leading, height, maximum);
    setView({ offset: element.scrollTop, viewport: height });
  }, [scrollRef]);

  const settled = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return false;
    for (const row of element.querySelectorAll<HTMLElement>("[data-geotag-row-index]")) {
      const index = Number(row.dataset.geotagRowIndex);
      const key = keysRef.current[index];
      if (key === undefined || sizesRef.current.get(key) !== row.offsetHeight) return false;
    }
    return true;
  }, [scrollRef]);

  return {
    start, end, scrollElement: element, viewport: view.viewport,
    offset: view.offset, measureVersion: sizesVersion, settled,
    topPad: starts[start] ?? 0,
    bottomPad: Math.max(0, total - (starts[end] ?? total)),
    onScroll, bindRef, measureRow, measureLeading, reveal,
  };
}

/** Native disabled state, ARIA/inert ancestors, hidden content and zero DOM
 * rectangles all make a Done fallback unsuitable. */
export function geotagCanFocus(target: HTMLElement | null): target is HTMLElement {
  if (!target || (target as HTMLButtonElement).disabled || target.hidden) return false;
  if (target.getAttribute?.("aria-disabled") === "true") return false;
  if (target.closest?.("[inert], [aria-hidden='true'], [hidden], [aria-disabled='true']")) return false;
  return typeof target.getClientRects !== "function" || target.getClientRects().length > 0;
}

/** Focus only after the target is mounted, measured and actually inside the
 * scrollport. Until then the caller keeps its pending request and retries from
 * the offset/measurement dependencies, rather than losing focus to a row that
 * a subsequent measurement replaces. */
function focusGeotagRowButton(rowWindow: GeotagRowWindow, element: HTMLElement | null,
  key: string, selector: string, identity: (element: HTMLElement) => string | undefined): boolean {
  if (!element) return false;
  const find = () => [...element.querySelectorAll<HTMLElement>(selector)]
    .find((candidate) => identity(candidate) === key);
  let button = find();
  if (!button) { rowWindow.reveal(key); return false; }
  if (!rowWindow.settled()) return false;
  const row = typeof button.closest === "function"
    ? button.closest<HTMLElement>("[data-geotag-row-index]") : null;
  if (row && typeof row.getBoundingClientRect === "function"
    && typeof element.getBoundingClientRect === "function") {
    const rowRect = row.getBoundingClientRect(), viewRect = element.getBoundingClientRect();
    const target = typeof button.getBoundingClientRect === "function"
      && rowRect.bottom - rowRect.top > viewRect.bottom - viewRect.top
      ? button.getBoundingClientRect() : rowRect;
    if (!geotagRectVisible(target, viewRect)) {
      rowWindow.reveal(key, button);
      return false;
    }
  }
  button = find() ?? button;
  button.focus();
  return true;
}

/** The outcome-first state of one strip row, as codes the cell turns into
 * text through t(). Draft outcomes win over the Draft badge, retained Undo
 * outcomes stay visible, and a row with no draft target shows Saved for a
 * local location or Skip with its reason. */
export type GeotagStripStatus =
  | { kind: "reason"; reason: string }
  | { kind: "not-attempted"; reason: GeotagNotAttemptedReason }
  | { kind: "eligibility"; eligibility: GeotagEligibility }
  | { kind: "current"; current: GeolocationValue | null | undefined }
  | { kind: "stale" };

export type GeotagStripRowModel = {
  badge: "failed" | "conflicted" | "unknown" | "not-attempted" | "unchanged" | "skipped" | "draft" | "saved" | "skip" | null;
  /** true when the outcome belongs to a retained Undo target, not the draft */
  undo: boolean;
  status: GeotagStripStatus | null;
  /** the place line, only for a pending draft row */
  place: GeotagDraftGroup | null;
  /** extra cell class with its leading space, e.g. " outcome-failed" */
  cellClass: string;
};

export function geotagStripRowModel(input: {
  photo: ImageEntry;
  target: GeotagDraftTarget | undefined;
  group: GeotagDraftGroup | null;
  eligibility: GeotagEligibility | null;
  undoTarget: GeotagUndoTarget | undefined;
  epoch: number;
}): GeotagStripRowModel {
  const { photo, target, group, eligibility, undoTarget, epoch } = input;
  if (target) {
    const outcome = target.outcome;
    switch (outcome.status) {
      case "failed":
        return { badge: "failed", undo: false, status: { kind: "reason", reason: outcome.reason }, place: null, cellClass: " outcome-failed" };
      case "conflicted":
        return { badge: "conflicted", undo: false, status: { kind: "current", current: outcome.current }, place: null, cellClass: " outcome-conflicted" };
      case "unknown":
        return { badge: "unknown", undo: false, status: { kind: "reason", reason: outcome.reason }, place: null, cellClass: " outcome-unknown" };
      case "not-attempted":
        return { badge: "not-attempted", undo: false, status: { kind: "not-attempted", reason: outcome.reason }, place: null, cellClass: " outcome-not-attempted" };
      case "skipped":
        return { badge: "skipped", undo: false, status: { kind: "eligibility", eligibility: outcome.category }, place: null, cellClass: " outcome-skipped" };
      case "pending":
        return { badge: "draft", undo: false, status: eligibility ? { kind: "eligibility", eligibility } : null, place: group, cellClass: "" };
    }
  }
  const undoOutcome = undoTarget?.outcome;
  if (undoTarget && undoOutcome?.status === "pending" && undoTarget.epoch !== epoch) {
    return { badge: "unknown", undo: true, status: { kind: "stale" }, place: null, cellClass: " outcome-unknown" };
  }
  if (undoOutcome && undoOutcome.status !== "pending" && undoOutcome.status !== "undone") {
    switch (undoOutcome.status) {
      case "failed":
        return { badge: "failed", undo: true, status: { kind: "reason", reason: undoOutcome.reason }, place: null, cellClass: " outcome-failed" };
      case "conflicted":
        return { badge: "conflicted", undo: true, status: { kind: "current", current: undoOutcome.current }, place: null, cellClass: " outcome-conflicted" };
      case "unknown":
        return { badge: "unknown", undo: true, status: { kind: "reason", reason: undoOutcome.reason }, place: null, cellClass: " outcome-unknown" };
      case "not-attempted":
        return { badge: "not-attempted", undo: true, status: { kind: "not-attempted", reason: undoOutcome.reason }, place: null, cellClass: " outcome-not-attempted" };
      case "unchanged":
        return { badge: "unchanged", undo: true, status: null, place: null, cellClass: " outcome-unchanged" };
    }
  }
  // no draft target and no retained Undo outcome: the photo's own state, in
  // the eligibility rule's order — ineligible reasons before the location
  const intrinsic = geotagIntrinsicSkip(photo);
  if (intrinsic) return { badge: "skip", undo: false, status: { kind: "eligibility", eligibility: intrinsic }, place: null, cellClass: " skipped" };
  if (photo.location) return { badge: "saved", undo: false, status: null, place: null, cellClass: " saved" };
  return { badge: null, undo: false, status: null, place: null, cellClass: "" };
}

function Modal({ title, onClose, children, foot, onSubmit, className = "" }: {
  title: ReactNode;
  onClose(): void;
  children: ReactNode;
  foot: ReactNode;
  onSubmit?(): void;
  className?: string;
}) {
  const ref = useDialogFocus<HTMLDivElement>(onClose), id = useId();
  const body = <>
    <div className="modal-head"><h2 id={id}>{title}</h2></div>
    <div className="modal-body">{children}</div>
    <div className="modal-foot">{foot}</div>
  </>;
  return createPortal(<div className="modal-backdrop" onPointerDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}><div ref={ref} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={id}>
    {onSubmit ? <form onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>{body}</form> : body}
  </div></div>, document.body);
}

function LocationDialog({ busy, count, onClose, onCreate }: {
  busy: boolean;
  count: number;
  onClose(): void;
  onCreate(proposed: GeoCoordinates): void;
}) {
  const [text, setText] = useState("");
  const { latitude, longitude, valid } = parseCoordinates(text);
  const id = useId();
  const create = () => { if (valid && count && !busy) onCreate({ latitude, longitude }); };
  return <Modal title={t("geotag.locationDialogTitle")} onClose={onClose} onSubmit={create}
    foot={<><button type="button" className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
      <button type="submit" className="btn primary" disabled={busy || !valid || !count}>{t("geotag.createDraft")}</button></>}>
    <p>{t("geotag.locationDialogHelp")}</p>
    <label className="geotag-dialog-field" htmlFor={id}>{t("geotag.coordinates")}</label>
    <input id={id} className="field" dir="ltr" value={text} disabled={busy} autoComplete="off"
      placeholder={t("geotag.coordinatesPlaceholder")} onChange={(event) => setText(event.target.value)} />
    {!!text && !valid && <p className="geotag-error" role="alert">{t("geotag.invalidCoordinates")}</p>}
  </Modal>;
}

export function GeotagDiscardDialog({ text, onClose, onDiscard, onReview }: {
  text: string;
  onClose(): void;
  onDiscard(): void;
  onReview?(): void;
}) {
  return <Modal title={t("geotag.clearConfirmTitle")} onClose={onClose}
    foot={<><button type="button" className="btn" onClick={onClose}>{t("geotag.keepEditing")}</button>
      <button type="button" className="btn danger" onClick={onDiscard}>{t("geotag.discardDraft")}</button>
      {!!onReview && <button type="button" className="btn primary" onClick={onReview}>{t("geotag.reviewApply")}</button>}</>}>
    <p>{text}</p>
  </Modal>;
}

const reviewDecision = (target: GeotagDraftTarget, eligibility: GeotagEligibility): string => {
  const outcome = target.outcome;
  if (outcome.status === "failed") return `${t("geotag.outcomeFailed")} · ${t("geotag.excluded")}`;
  if (outcome.status === "conflicted") return `${t("geotag.outcomeConflicted")} · ${t("geotag.excluded")}`;
  if (outcome.status === "unknown") return `${t("geotag.outcomeUnknown")} · ${t("geotag.excluded")}`;
  if (outcome.status === "not-attempted") return notAttemptedText(outcome.reason);
  if (outcome.status === "skipped") return eligibilityText(outcome.category);
  return eligibilityText(eligibility);
};

/** The draft group's explicit Review dialog: old, current and proposed values
 * per row, and — when the group holds unreviewed failures or conflicts — the
 * explicit action that marks those rows reviewed. It never retries: the user
 * presses Retry afterwards. Large groups mount only the visible rows; the
 * review action still covers every row in the group. */
function ReviewDialog({ group, rows, rowWindow, onClose, onMarkReviewed }: {
  group: GeotagDraftGroup;
  rows: readonly GeotagPanelRow[];
  /** owned by GeotagPanel so closing the conditional dialog preserves it */
  rowWindow: GeotagRowWindow;
  onClose(): void;
  /** the explicit review action; null when no row in the group needs review */
  onMarkReviewed: (() => void) | null;
}) {
  return <Modal title={`${t("geotag.reviewTitle")}${group.label ? `: ${group.label}` : ""}`} onClose={onClose}
    className="geotag-review-dialog" foot={<>
      <button type="button" className={onMarkReviewed ? "btn" : "btn primary"} onClick={onClose}>{t("geotag.close")}</button>
      {!!onMarkReviewed && <button type="button" className="btn primary" onClick={onMarkReviewed}>{t("geotag.markReviewed")}</button>}
    </>}>
    <p dir="ltr">{coordinateText(group.proposed)}{group.approximate ? ` · ${t("geotag.approximate")}` : ""}</p>
    <div className="geotag-review-scroll" tabIndex={0} role="region" aria-label={t("geotag.reviewTitle")}
      ref={rowWindow.bindRef} onScroll={rowWindow.onScroll}>
      <table className="geotag-review-table">
        <thead ref={rowWindow.measureLeading}><tr><th>{t("menu.title.photo")}</th><th>{t("geotag.oldValue")}</th>
          <th>{t("geotag.currentValue")}</th><th>{t("geotag.proposedValue")}</th><th>{t("geotag.decision")}</th></tr></thead>
        <tbody>
          {rowWindow.topPad > 0 && <tr aria-hidden="true"><td colSpan={5}
            style={{ blockSize: rowWindow.topPad, padding: 0, border: 0 }} /></tr>}
          {rows.slice(rowWindow.start, rowWindow.end).map((row, offset) => {
            const { target, photo, eligibility } = row;
            const index = rowWindow.start + offset;
            return <tr key={row.key} data-geotag-row-index={index}
              ref={(node) => rowWindow.measureRow(row.key, index, node)}>
              <td>{photo?.filename ?? baseName(target.path)}{photo?.version_name ? ` · ${photo.version_name}` : ""}</td>
              <td dir="ltr">{engineValueText(target.expected)}</td>
              <td dir="ltr">{geolocationText(rowCurrent(target, photo))}</td>
              <td dir="ltr">{coordinateText(group.proposed)}</td>
              <td>{reviewDecision(target, eligibility)}</td>
            </tr>;
          })}
          {rowWindow.bottomPad > 0 && <tr aria-hidden="true"><td colSpan={5}
            style={{ blockSize: rowWindow.bottomPad, padding: 0, border: 0 }} /></tr>}
        </tbody>
      </table>
    </div>
  </Modal>;
}

/** The explicit Review dialog for one retained Undo conflict: the current
 * value and the full location to restore, elevation included. Its action moves
 * the conflict baseline through reviewGeotagUndoConflict; the row's own Retry
 * button afterwards sends onUndo([key]). */
function UndoReviewDialog({ target, photo, onClose, onReviewed }: {
  target: GeotagUndoTarget;
  photo: ImageEntry | undefined;
  onClose(): void;
  onReviewed(): void;
}) {
  const outcome = target.outcome;
  const current = outcome.status === "conflicted" ? outcome.current : undefined;
  return <Modal title={t("geotag.reviewUndoTitle")} onClose={onClose} className="geotag-review-dialog"
    foot={<><button type="button" className="btn" onClick={onClose}>{t("geotag.close")}</button>
      <button type="button" className="btn primary" onClick={() => {
        reviewGeotagUndoConflict(geotagTargetKey(target));
        onReviewed();
      }}>{t("geotag.markReviewed")}</button></>}>
    <p>{photo?.filename ?? baseName(target.path)}{photo?.version_name ? ` · ${photo.version_name}` : ""}</p>
    <div className="geotag-review-scroll" tabIndex={0} role="region" aria-label={t("geotag.reviewUndoTitle")}>
      <table className="geotag-review-table"><tbody>
        <tr><th>{t("geotag.currentValue")}</th><td dir="ltr">{geolocationText(current)}</td></tr>
        <tr><th>{t("geotag.restoreValue")}</th><td dir="ltr">{geolocationText(target.before)}</td></tr>
      </tbody></table>
    </div>
  </Modal>;
}

/** One mounted draft target row. The content is unchanged; the photo comes
 * from the row's indexed resolution, and the ref feeds the window's size
 * cache. Rows key by path+version. */
function draftRow(row: GeotagPanelRow, index: number, rowWindow: GeotagRowWindow, epoch: number, locked: boolean,
  onReread: (target: GeotagDraftTarget) => void): ReactNode {
  const { target, key, photo, eligibility } = row;
  const outcome = target.outcome;
  const permanent = permanentGeotagSkip(target, photo);
  return <li className="geotag-target" key={key} data-geotag-row-index={index}
    ref={(node) => rowWindow.measureRow(key, index, node)}>
    <span className="geotag-target-name">
      {photo?.filename ?? baseName(target.path)}{photo?.version_name ? ` · ${photo.version_name}` : ""}
    </span>
    {outcome.status === "pending" ? <span className="geotag-target-status">{eligibilityText(eligibility)}</span>
      : outcome.status === "skipped" ? <span className="geotag-target-status">{eligibilityText(outcome.category)}</span>
      : outcome.status === "not-attempted" ? <span className="geotag-target-status">{notAttemptedText(outcome.reason)}</span>
      : outcome.status === "failed" ? <>
          <span className="geotag-target-status warn">{t("geotag.outcomeFailed")}</span>
          <span className="geotag-target-detail">{reasonText(outcome.reason)}</span>
        </>
      : outcome.status === "conflicted" ? <>
          <span className="geotag-target-status warn">{t("geotag.outcomeConflicted")}</span>
          <span className="geotag-target-detail">
            {hasOwn(outcome, "current")
              ? outcome.current
                ? <>{t("geotag.currentValue")}: <span dir="ltr">{coordinateText(outcome.current)}</span></>
                : t("geotag.currentNone")
              : t("geotag.valueUnknown")}
          </span>
        </>
      : <>
          <span className="geotag-target-status warn">{t("geotag.outcomeUnknown")}</span>
          <span className="geotag-target-detail">{reasonText(outcome.reason)}</span>
        </>}
    {!permanent && (outcome.status === "failed" || outcome.status === "conflicted") && (outcome.reviewed
      ? <span className="geotag-reviewed">{t("geotag.reviewed")}</span>
      : <button type="button" className="btn small" data-geotag-review-issue={key} disabled={locked}
          onClick={() => reviewGeotagGroup(target.groupId ?? 0)}>{t("geotag.review")}</button>)}
    {target.epoch !== epoch && <span className="geotag-target-detail">{t("geotag.staleEpoch")}</span>}
    {geotagDraftCanReread(target, epoch, photo) && <button type="button" className="btn small" disabled={locked}
      data-geotag-reread={key} onClick={() => onReread(target)}>{t("geotag.reread")}</button>}
  </li>;
}

/** One mounted retained-Undo row with its explicit per-target actions. */
function undoRow(target: GeotagUndoTarget, index: number, rowWindow: GeotagRowWindow, photo: ImageEntry | undefined,
  epoch: number, locked: boolean, onReread: (target: GeotagUndoTarget) => void,
  onUndo: (selection?: readonly string[]) => void, onReview: (key: string) => void): ReactNode {
  const key = geotagTargetKey(target);
  const outcome = target.outcome;
  const actions = geotagUndoRowActions(target, epoch, photo);
  const stale = target.epoch !== epoch;
  return <li className="geotag-target" key={key} data-geotag-row-index={index}
    ref={(node) => rowWindow.measureRow(key, index, node)}>
    <span className="geotag-target-name">
      {photo?.filename ?? baseName(target.path)}{photo?.version_name ? ` · ${photo.version_name}` : ""}
    </span>
    {outcome.status === "failed" ? <>
        <span className="geotag-target-status warn">{t("geotag.outcomeFailed")}</span>
        <span className="geotag-target-detail">{reasonText(outcome.reason)}</span>
      </>
      : outcome.status === "conflicted" ? <>
          <span className="geotag-target-status warn">{t("geotag.outcomeConflicted")}</span>
          <span className="geotag-target-detail">
            {hasOwn(outcome, "current")
              ? outcome.current
                ? <>{t("geotag.currentValue")}: <span dir="ltr">{coordinateText(outcome.current)}</span></>
                : t("geotag.currentNone")
              : t("geotag.valueUnknown")}
          </span>
        </>
      : outcome.status === "unknown" ? <>
          <span className="geotag-target-status warn">{t("geotag.outcomeUnknown")}</span>
          <span className="geotag-target-detail">{reasonText(outcome.reason)}</span>
        </>
      : outcome.status === "not-attempted"
        ? <span className="geotag-target-status">{notAttemptedText(outcome.reason)}</span>
        : outcome.status === "pending"
          ? <span className="geotag-target-status">{t("geotag.valueUnknown")}</span>
          : <span className="geotag-target-status">{t("geotag.outcomeUnchanged")}</span>}
    {!!stale && <span className="geotag-target-detail">{t("geotag.staleEpoch")}</span>}
    {outcome.status === "conflicted" && outcome.reviewed && <span className="geotag-reviewed">{t("geotag.reviewed")}</span>}
    {actions.includes("review") && <button type="button" className="btn small" disabled={locked}
      data-geotag-undo-review={key} onClick={() => onReview(key)}>{t("geotag.review")}</button>}
    {actions.includes("reread") && <button type="button" className="btn small" disabled={locked}
      data-geotag-undo-reread={key} onClick={() => onReread(target)}>{t("geotag.reread")}</button>}
    {actions.includes("retry") && <button type="button" className="btn small" disabled={locked}
      data-geotag-undo-retry={key} onClick={() => onUndo([key])}>{t("geotag.retryUndo")}</button>}
  </li>;
}

/** One draft place section: its heading and its windowed target list. Only
 * the visible rows mount; the count, the Review dialog and every action still
 * use the group's full row list. */
function DraftGroupSection({ group, rows, listOpen, onToggleList, epoch, locked, onReread, onRemove, onRefine, focusKey, focusAction, onFocusHandled }: {
  group: GeotagDraftGroup;
  rows: readonly GeotagPanelRow[];
  listOpen: boolean;
  onToggleList(): void;
  epoch: number;
  locked: boolean;
  onReread(target: GeotagDraftTarget): void;
  onRemove(): void;
  onRefine?: () => void;
  focusKey: string | null;
  focusAction: "review" | "reread";
  onFocusHandled(): void;
}) {
  const scrollRef = useRef<HTMLUListElement>(null);
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const rowWindow = useGeotagRowWindow(keys, scrollRef);
  useEffect(() => {
    if (!listOpen || !focusKey) return;
    if (!rows.some((row) => row.key === focusKey)) { onFocusHandled(); return; }
    const selector = focusAction === "reread" ? "[data-geotag-reread]" : "[data-geotag-review-issue]";
    const identity = (element: HTMLElement) => focusAction === "reread"
      ? element.dataset.geotagReread : element.dataset.geotagReviewIssue;
    if (focusGeotagRowButton(rowWindow, scrollRef.current, focusKey, selector, identity)) onFocusHandled();
  }, [focusKey, focusAction, listOpen, rows, onFocusHandled, rowWindow.scrollElement,
    rowWindow.start, rowWindow.end, rowWindow.viewport, rowWindow.offset, rowWindow.measureVersion]);
  return <section className="geotag-draft">
    <div className="geotag-draft-heading">
      <button type="button" className="geotag-draft-main" data-geotag-draft-main={group.id} disabled={locked}
        onClick={() => reviewGeotagGroup(group.id)}>
        <strong>{group.label ?? t("geotag.draftTitle")}</strong>
        <span dir="ltr">{coordinateText(group.proposed)}</span>
      </button>
      <span className="geotag-draft-count">{formatNumber(rows.length)}</span>
      <button type="button" className="btn small" disabled={locked} onClick={onRemove}>{t("geotag.removeGroup")}</button>
    </div>
    {!!group.approximate && <p className="geotag-hint">
      {t("geotag.approximate")}
      {!!onRefine && <button type="button" className="btn small" disabled={locked} onClick={onRefine}>
        {t("geotag.refine")}
      </button>}
    </p>}
    <GroupHeading label={t("geotag.targets")} open={listOpen} count={rows.length}
      onToggle={onToggleList} />
    {!!listOpen && <ul className="geotag-targets" tabIndex={0} role="region" aria-label={t("geotag.targets")}
      ref={rowWindow.bindRef} onScroll={rowWindow.onScroll}>
      {rowWindow.topPad > 0 && <li aria-hidden="true" style={{ blockSize: rowWindow.topPad }} />}
      {rows.slice(rowWindow.start, rowWindow.end).map((row, offset) =>
        draftRow(row, rowWindow.start + offset, rowWindow, epoch, locked, onReread))}
      {rowWindow.bottomPad > 0 && <li aria-hidden="true" style={{ blockSize: rowWindow.bottomPad }} />}
    </ul>}
  </section>;
}

const NO_ROWS: readonly GeotagPanelRow[] = [];

export function GeotagPanel({ photos, view, selection, companions, busy, recovering = false, epoch, onStage, onApply, onRefine, onStop, onUndo, onReread }: GeotagPanelProps) {
  const state = useGeotag();
  const draft = state.draft;
  const run = state.run;
  // one operation boundary for Apply, Retry and Undo, including a stopped run
  // whose in-flight reply has not settled yet
  const operating = geotagOperationActive(state);
  const activeRun = operating ? run : null;
  // busy disables every action except Stop, which stays live while a run applies
  const locked = busy || operating;

  // the one target function for the form: the whole current selection, exact versions
  const targets = useMemo(() => geotagTargets(null, photos, selection), [photos, selection]);
  // the summary's split mirrors classifyGeotagTarget's proposed-independent
  // prefix: ineligible reasons first, then located versus without a location
  const { withoutLocation, alreadyLocated, remote, video, indexOnly, ineligible } = useMemo(() => {
    let withoutLocation = 0, alreadyLocated = 0, remote = 0, video = 0, indexOnly = 0;
    for (const photo of targets) {
      const intrinsic = geotagIntrinsicSkip(photo);
      if (intrinsic === "remote") remote++;
      else if (intrinsic === "video") video++;
      else if (intrinsic === "index-only") indexOnly++;
      else if (photo.location) alreadyLocated++;
      else withoutLocation++;
    }
    return { withoutLocation, alreadyLocated, remote, video, indexOnly, ineligible: remote + video + indexOnly };
  }, [targets]);
  const hiddenPartners = useMemo(() => hiddenPartnerCount(targets, companions), [targets, companions]);
  const filterHidden = useMemo(() => filterHiddenCount(selection, view), [selection, view]);

  // Reusable path+version first-write-wins photo index and the derivations
  // built on it, each keyed by its own inputs only: a run-only store update
  // keeps the photos, view and draft references, so it never rebuilds a
  // photo/view index, the rows, or the eligibility computations.
  const photoIndex = useMemo(() => indexGeotagPhotos(photos), [photos]);
  const rows = useMemo(() => geotagPanelRows(draft, photoIndex), [draft, photoIndex]);
  const groups = useMemo(() => (draft ? geotagGroups(draft) : []), [draft]);
  const rowsByGroup = useMemo(() => groupGeotagPanelRows(rows), [rows]);
  const draftTargets = draft?.targets;
  const notInView = useMemo(() => (draftTargets ? countNotInView(draftTargets, view) : 0), [draftTargets, view]);

  // Independent ordinary-Apply and reviewed-Retry summaries over the same
  // rows; the attempt rules are mutually exclusive per row, so no target is
  // counted by both actions.
  const summaries = useMemo(() => summarizeGeotagAttempts(rows, epoch), [rows, epoch]);
  const willWrite = summaries.apply.writes;
  // counted independently of the skips, so replacing never hides the warning
  const replacing = summaries.apply.replacing;
  // every actionable reviewed decision counts, including skip and unchanged:
  // the Retry run records them, so the button offers exactly what the plan holds
  const retryable = summaries.retry.actionable;
  // the main Undo covers pending targets only; retained outcomes act per row
  const pendingUndo = useMemo(() => pendingUndoTargets(state)
    .filter((target) => target.epoch === epoch).length, [state, epoch]);
  const retainedUndo = useMemo(() => retainedUndoTargets(state, epoch), [state, epoch]);

  // The hint describes the action actually offered or running. An active run
  // uses its own mode, a settled run hides ordinary Apply, and Undo never
  // claims a draft-location replacement. Each button carries its own count.
  // When both offered actions behave differently, no shared hint is safe.
  const applyOffered = !run && !!draft;
  const retryOffered = retryable > 0;
  const contradictoryHint = !activeRun && applyOffered && retryOffered && (draft?.replaceExisting
    ? summaries.apply.replacing !== summaries.retry.replacing
    : summaries.apply.locatedSkips !== summaries.retry.locatedSkips);
  const hintSummary = contradictoryHint ? null : activeRun
    ? activeRun.mode === "undo" ? null : activeRun.mode === "retry" ? summaries.retry : summaries.apply
    : applyOffered
      ? (willWrite > 0 || !retryOffered ? summaries.apply : summaries.retry)
      : retryOffered ? summaries.retry : null;
  const hintReplacing = hintSummary?.replacing ?? 0;
  const hintLocatedSkips = hintSummary?.locatedSkips ?? 0;

  const reviewId = useGeotagReview();
  const [locationOpen, setLocationOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [draftOpen, setDraftOpen] = useState(true);
  const [listOpen, setListOpen] = useState(true);
  const [undoOpen, setUndoOpen] = useState(true);
  const [undoReviewKey, setUndoReviewKey] = useState<string | null>(null);
  const applyRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const undoListRef = useRef<HTMLUListElement>(null);
  const [pendingDraftFocus, setPendingDraftFocus] = useState<{
    groupId: number; key: string; action: "review" | "reread";
  } | null>(null);
  const clearDraftFocus = useCallback(() => setPendingDraftFocus(null), []);
  const [pendingUndoFocus, setPendingUndoFocus] = useState<{
    key: string; action: GeotagUndoRowAction;
  } | null>(null);
  useEffect(() => {
    if (pendingDraftFocus && !rows.some((row) => row.key === pendingDraftFocus.key)) setPendingDraftFocus(null);
  }, [pendingDraftFocus, rows]);
  // The shared filter keeps finished and current pending rows out; stale
  // pending rows remain above with their explicit Re-read action.
  const undoRows = retainedUndo;
  const undoKeys = useMemo(() => undoRows.map((target) => geotagTargetKey(target)), [undoRows]);
  const undoWindow = useGeotagRowWindow(undoKeys, undoListRef, state.undo?.id ?? null);
  useEffect(() => {
    if (!pendingUndoFocus) return;
    if (!undoRows.some((target) => geotagTargetKey(target) === pendingUndoFocus.key)) {
      setPendingUndoFocus(null);
      return;
    }
    const selector = pendingUndoFocus.action === "retry" ? "[data-geotag-undo-retry]"
      : pendingUndoFocus.action === "reread" ? "[data-geotag-undo-reread]" : "[data-geotag-undo-review]";
    const identity = (element: HTMLElement) => pendingUndoFocus.action === "retry"
      ? element.dataset.geotagUndoRetry : pendingUndoFocus.action === "reread"
        ? element.dataset.geotagUndoReread : element.dataset.geotagUndoReview;
    if (focusGeotagRowButton(undoWindow, undoListRef.current, pendingUndoFocus.key, selector, identity)) {
      setPendingUndoFocus(null);
    }
  }, [pendingUndoFocus, undoRows, undoWindow.scrollElement,
    undoWindow.start, undoWindow.end, undoWindow.viewport, undoWindow.offset, undoWindow.measureVersion]);
  const reviewGroup = groups.find((group) => group.id === reviewId) ?? null;
  const reviewRows = reviewGroup ? rowsByGroup.get(reviewGroup.id) ?? NO_ROWS : NO_ROWS;
  // The dialog is conditional, but its window is not. Retain the last
  // non-empty group's keys and measurements while closed; a different group
  // is an explicit new session and resets through the window's reset key.
  const reviewScrollRef = useRef<HTMLDivElement>(null);
  const reviewSessionRef = useRef<{ id: number | null; rows: readonly GeotagPanelRow[] }>({ id: null, rows: NO_ROWS });
  if (reviewGroup) {
    if (reviewSessionRef.current.id !== reviewGroup.id) {
      reviewSessionRef.current = { id: reviewGroup.id, rows: reviewRows };
    } else reviewSessionRef.current.rows = reviewRows;
  }
  const reviewWindowRows = reviewGroup ? reviewRows : reviewSessionRef.current.rows;
  const reviewKeys = useMemo(() => reviewWindowRows.map((row) => row.key), [reviewWindowRows]);
  const reviewWindow = useGeotagRowWindow(reviewKeys, reviewScrollRef, reviewSessionRef.current.id);
  const reviewable = reviewGroup ? geotagReviewableTargets(reviewRows) : [];
  const undoReviewTarget = retainedUndo.find((target) => geotagTargetKey(target) === undoReviewKey) ?? null;
  useEffect(() => {
    if (reviewId !== null && !reviewGroup) reviewGeotagGroup(null);
  }, [reviewId, reviewGroup]);
  // a retained Undo row can leave the entry behind its open dialog
  useEffect(() => {
    if (undoReviewKey !== null && !undoReviewTarget) setUndoReviewKey(null);
  }, [undoReviewKey, undoReviewTarget]);

  // focus returns sensibly: when a run settles, the Apply/Retry button that
  // held focus is gone, so Done takes it unless the user already moved on
  const wasOperating = useRef(false);
  useEffect(() => {
    if (wasOperating.current && !operating && run) {
      const active = document.activeElement;
      if (!active || active === document.body || applyRef.current?.contains(active)) doneRef.current?.focus();
    }
    wasOperating.current = operating;
  }, [operating, run]);

  const stage = (proposed: GeoCoordinates) => {
    if (locked || !targets.length) return;
    onStage(proposed, targets);
    setLocationOpen(false);
  };

  const completed = run ? Object.keys(run.results).length : 0;
  const planned = run?.candidates.length ?? 0;
  const resultParts = !run ? [] : RESULT_KEYS.flatMap(([field, key]) => {
    const count = run.counts[field] ?? 0;
    return count > 0 ? [t(key, { n: count, count: formatNumber(count) })] : [];
  });
  const hasIssues = !!run && (run.counts.failed > 0 || run.counts.conflicted > 0 || run.counts.unknown > 0);

  // the Review dialog's explicit action marks the group's failed/conflicted
  // rows reviewed, then leaves the Retry press to the user
  const markGroupReviewed = () => {
    for (const target of reviewable) {
      const key = geotagTargetKey(target);
      const outcome = target.outcome;
      if (outcome.status === "failed") reviewGeotagFailure(key);
      else if (outcome.status === "conflicted") reviewGeotagConflict(key, outcome.current);
    }
    reviewGeotagGroup(null);
    window.setTimeout(() => { (retryRef.current ?? applyRef.current)?.focus(); }, 0);
  };

  const handleDone = () => {
    const completedRun = run;
    // Done intentionally makes failed/conflicted draft rows need a fresh
    // review. Select from that post-dismiss snapshot, not the pre-dismiss
    // reviewed flags, and include unknown and retained Undo actions.
    if (!dismissGeotagRun()) return;
    const next = geotagState();
    const nextRows = geotagPanelRows(next.draft, photoIndex);
    const nextUndoRows = retainedUndoTargets(next, epoch);
    type DraftFocus = { kind: "draft"; groupId: number; key: string; action: "review" | "reread" };
    type UndoFocus = { kind: "undo"; key: string; action: GeotagUndoRowAction };
    const draftIssue = (): DraftFocus | null => {
      for (const row of nextRows) {
        if (permanentGeotagSkip(row.target, row.photo)) continue;
        const outcome = row.target.outcome;
        const action = (outcome.status === "failed" || outcome.status === "conflicted") && !outcome.reviewed
          ? "review" as const : geotagDraftCanReread(row.target, epoch, row.photo) ? "reread" as const : null;
        if (action) return { kind: "draft", groupId: row.target.groupId ?? 0, key: row.key, action };
      }
      return null;
    };
    const undoIssue = (): UndoFocus | null => {
      for (const target of nextUndoRows) {
        const key = geotagTargetKey(target);
        const action = geotagUndoRowActions(target, epoch, photoIndex.get(key))[0];
        if (action) return { kind: "undo", key, action };
      }
      return null;
    };
    const draft = draftIssue(), undo = undoIssue();
    // The completed run's own list comes first; the other list remains a
    // fallback so Done never strands an actionable row in a collapsed card.
    const issue = completedRun?.mode === "undo" ? undo ?? draft : draft ?? undo;
    if (issue?.kind === "draft") {
      setDraftOpen(true);
      setListOpen(true);
      setPendingDraftFocus({ groupId: issue.groupId, key: issue.key, action: issue.action });
    } else if (issue?.kind === "undo") {
      setUndoOpen(true);
      setPendingUndoFocus({ key: issue.key, action: issue.action });
    } else window.setTimeout(() => {
      const selectors = completedRun?.mode === "undo"
        ? ["[data-geotag-undo-main]", "[data-geotag-retry]", "[data-geotag-apply-main]",
          "[data-geotag-draft-main]", "[data-geotag-set-location]"]
        : ["[data-geotag-retry]", "[data-geotag-apply-main]", "[data-geotag-undo-main]",
          "[data-geotag-draft-main]", "[data-geotag-set-location]"];
      let restored = false;
      for (const selector of selectors) {
        const target = [...document.querySelectorAll<HTMLElement>(selector)].find(geotagCanFocus);
        if (target) { target.focus(); restored = true; break; }
      }
      // Done itself unmounts; keep keyboard focus in the panel when every
      // action is disabled or absent (for example, a completed Undo with no draft).
      if (!restored) applyRef.current?.focus();
    }, 0);
  };

  return (
    <div className="geotag-panel">
      <section className="geotag-summary">
        {targets.length ? <>
          <strong>{t("geotag.summaryTitle", { n: targets.length, count: formatNumber(targets.length) })}</strong>
          <span>{joinParts([
            t("geotag.summaryWithoutLocation", { n: withoutLocation, count: formatNumber(withoutLocation) }),
            t("geotag.summaryAlreadyLocated", { n: alreadyLocated, count: formatNumber(alreadyLocated) }),
            t("geotag.summaryIneligible", { n: ineligible, count: formatNumber(ineligible) }),
          ])}</span>
          {!!ineligible && <span className="geotag-ineligible">{joinParts([
            remote > 0 && t("geotag.ineligibleRemote", { n: remote, count: formatNumber(remote) }),
            video > 0 && t("geotag.ineligibleVideo", { n: video, count: formatNumber(video) }),
            indexOnly > 0 && t("geotag.ineligibleIndexOnly", { n: indexOnly, count: formatNumber(indexOnly) }),
          ])}</span>}
          <small>{joinParts([
            t("geotag.exactVersions"),
            hiddenPartners > 0 && t("geotag.hiddenPartners", { n: hiddenPartners, count: formatNumber(hiddenPartners) }),
            filterHidden > 0 && t("geotag.filterHidden", { n: filterHidden, count: formatNumber(filterHidden) }),
          ])}</small>
        </> : <p>{t("geotag.noSelection")}</p>}
      </section>

      <p className="geotag-hint">{t("geotag.dragInstructions")}</p>
      <div className="geotag-form-actions">
        <button type="button" className="btn small" data-geotag-set-location
          disabled={locked || !targets.length} onClick={() => setLocationOpen(true)}>
          {t("geotag.setLocation")}
        </button>
        <button type="button" className="btn small" disabled={locked || !draft}
          onClick={() => setConfirmClear(true)}>{t("geotag.clearDraft")}</button>
      </div>

      <PanelCard title={t("geotag.draftLocations")} open={draftOpen} keepMounted
        onToggle={() => setDraftOpen((open) => !open)} className="geotag-drafts"
        actions={<span className="geotag-draft-count">{t("geotag.draftCount", { n: groups.length, count: formatNumber(groups.length) })}</span>}>
        {!groups.length ? <p className="geotag-empty">{t("geotag.noDrafts")}</p> : groups.map((group, index) =>
          <DraftGroupSection key={group.id} group={group} rows={rowsByGroup.get(group.id) ?? NO_ROWS}
            listOpen={listOpen} onToggleList={() => setListOpen((open) => !open)}
            epoch={epoch} locked={locked} onReread={onReread} onRefine={onRefine}
            focusKey={pendingDraftFocus?.groupId === group.id ? pendingDraftFocus.key : null}
            focusAction={pendingDraftFocus?.groupId === group.id ? pendingDraftFocus.action : "review"}
            onFocusHandled={clearDraftFocus}
            onRemove={() => {
              removeGeotagGroup(group.id);
              window.setTimeout(() => {
                const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-geotag-draft-main]")];
                const next = buttons[Math.min(index, buttons.length - 1)];
                (next ?? document.querySelector<HTMLElement>("[data-geotag-set-location]"))?.focus();
              }, 0);
            }} />)}
      </PanelCard>

      {/* retained Undo outcomes stay visible, each with its own explicit actions */}
      {!!retainedUndo.length && <PanelCard title={t("geotag.undoCard")} open={undoOpen} keepMounted
        onToggle={() => setUndoOpen((open) => !open)} className="geotag-undo"
        actions={<span className="geotag-draft-count">{formatNumber(retainedUndo.length)}</span>}>
        <ul className="geotag-targets geotag-undo-targets" tabIndex={0} role="region"
          aria-label={t("geotag.undoCard")} ref={undoWindow.bindRef} onScroll={undoWindow.onScroll}>
          {undoWindow.topPad > 0 && <li aria-hidden="true" style={{ blockSize: undoWindow.topPad }} />}
          {undoRows.slice(undoWindow.start, undoWindow.end).map((target, offset) =>
            undoRow(target, undoWindow.start + offset, undoWindow, photoIndex.get(geotagTargetKey(target)),
              epoch, locked, onReread, onUndo, setUndoReviewKey))}
          {undoWindow.bottomPad > 0 && <li aria-hidden="true" style={{ blockSize: undoWindow.bottomPad }} />}
        </ul>
      </PanelCard>}

      <label className="row check geotag-replace">
        <input type="checkbox" checked={draft?.replaceExisting ?? false} disabled={locked || !draft}
          onChange={(event) => setGeotagReplaceExisting(event.target.checked)} />
        <span>{t("geotag.replaceExisting")}</span>
      </label>
      {!!hintSummary && <p className={`geotag-hint${draft?.replaceExisting && hintReplacing ? " warn" : ""}`}>
        {draft?.replaceExisting
          ? hintReplacing
            ? t("geotag.replaceWarning", { n: hintReplacing, count: formatNumber(hintReplacing) })
            : t("geotag.replaceNone")
          : hintLocatedSkips
            ? t("geotag.skipHint", { n: hintLocatedSkips, count: formatNumber(hintLocatedSkips) })
            : t("geotag.replaceHintDefault")}
      </p>}
      {!!notInView && <p className="geotag-hint">
        {t("geotag.notInView", { n: notInView, count: formatNumber(notInView) })}
      </p>}

      <div className="geotag-apply" ref={applyRef} tabIndex={-1}>
        {activeRun ? <>
          <p className="geotag-applying" role="status">
            {activeRun.mode === "undo"
              ? t("geotag.undoing", { done: formatNumber(completed), total: formatNumber(planned) })
              : t("geotag.applying", { done: formatNumber(completed), total: formatNumber(planned) })}
          </p>
          <div className="geotag-progress" role="progressbar" aria-valuemin={0}
            aria-valuemax={planned} aria-valuenow={completed}>
            <span style={{ inlineSize: planned ? `${Math.round((100 * completed) / planned)}%` : "0%" }} />
          </div>
          <div className="geotag-apply-buttons">
            <button type="button" className="btn" onClick={onStop}>{t("geotag.stop")}</button>
          </div>
        </> : <>
          {!!recovering && <p className="geotag-applying" role="status">{t("geotag.recovering")}</p>}
          {!!resultParts.length && <p className={`geotag-results${hasIssues ? " warn" : " good"}`} role="status">
            {resultParts.join(" · ")}
          </p>}
          <div className="geotag-apply-buttons">
            {!run && !!draft && <button type="button" className="btn primary" disabled={locked || !willWrite}
              data-geotag-apply-main onClick={() => onApply("apply")}>
              {t("geotag.apply", { n: willWrite, count: formatNumber(willWrite) })}
              {!!replacing && ` · ${t("geotag.replaces", { n: replacing, count: formatNumber(replacing) })}`}
            </button>}
            {!!retryable && <button type="button" className="btn" disabled={locked} ref={retryRef}
              data-geotag-retry onClick={() => onApply("retry")}>
              {t("geotag.retry", { n: retryable, count: formatNumber(retryable) })}
              {!!summaries.retry.replacing && ` · ${t("geotag.replaces", { n: summaries.retry.replacing, count: formatNumber(summaries.retry.replacing) })}`}
            </button>}
            {!run && !!draft && <button type="button" className="btn" disabled={locked}
              onClick={() => setConfirmClear(true)}>{t("dialogs.common.cancel")}</button>}
            {!!pendingUndo && <button type="button" className="btn" disabled={locked} data-geotag-undo-main onClick={() => onUndo()}>
              {t("geotag.undo", { n: pendingUndo, count: formatNumber(pendingUndo) })}
            </button>}
            {!!run && <button type="button" className="btn primary" disabled={locked} ref={doneRef}
              onClick={handleDone}>{t("geotag.done")}</button>}
          </div>
        </>}
      </div>
      {!!locationOpen && <LocationDialog busy={locked} count={targets.length}
        onClose={() => setLocationOpen(false)} onCreate={stage} />}
      {!!confirmClear && !!draft && <GeotagDiscardDialog text={t("geotag.clearConfirmText")}
        onClose={() => setConfirmClear(false)} onDiscard={() => { clearGeotagDraft(); setConfirmClear(false); }}
        onReview={() => {
          setConfirmClear(false);
          document.querySelector<HTMLElement>(".geotag-apply")?.scrollIntoView({ block: "nearest" });
        }} />}
      {!!reviewGroup && <ReviewDialog group={reviewGroup} rows={reviewRows} rowWindow={reviewWindow}
        onClose={() => reviewGeotagGroup(null)}
        onMarkReviewed={reviewable.length ? markGroupReviewed : null} />}
      {!!undoReviewTarget && <UndoReviewDialog target={undoReviewTarget}
        photo={photoIndex.get(geotagTargetKey(undoReviewTarget))}
        onClose={() => setUndoReviewKey(null)}
        onReviewed={() => {
          const key = undoReviewKey;
          setUndoReviewKey(null);
          // The reviewed row now offers Retry. The pending request retries
          // after the dialog closes and the measured window mounts that row.
          if (key) setPendingUndoFocus({ key, action: "retry" });
        }} />}
    </div>
  );
}

export type GeotagThumbs = {
  get(id: number): ImageBitmap | undefined;
  request(ids: number[]): void;
  watch(id: number, on: () => void): () => void;
  /** Keep a shared-cache bitmap alive while this strip cell is mounted. */
  retain?(id: number): () => void;
};

function StripThumb({ id, thumbs }: { id: number; thumbs: GeotagThumbs }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const draw = () => {
      const canvas = ref.current, bitmap = thumbs.get(id);
      if (!canvas || !bitmap) return;
      const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
      const width = bitmap.width * scale, height = bitmap.height * scale;
      canvas.getContext("2d")!.drawImage(bitmap, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    };
    draw();
    const unwatch = thumbs.watch(id, draw);
    const release = thumbs.retain?.(id);
    thumbs.request([id]);
    return () => { unwatch(); release?.(); };
  }, [id, thumbs]);
  return <canvas ref={ref} width={88} height={60} aria-hidden="true" />;
}

export type GeotagTargetStripProps = {
  photos: readonly ImageEntry[];
  thumbs: GeotagThumbs;
  selection: ReadonlySet<number>;
  /** current engine epoch, used to keep stale pending Undo rows visible */
  epoch: number;
  /** an Apply/Retry/Undo run or a recovery is active: actions and drags pause */
  busy?: boolean;
  needsOnly: boolean;
  onNeedsOnly(on: boolean): void;
  onSelectAll(): void;
  onPick(photo: ImageEntry, event: MouseEvent<HTMLElement>): void;
  onPress(photo: ImageEntry, event: PointerEvent<HTMLElement>): void;
};

const STRIP_STRIDE = 136;
const STRIP_OVERSCAN = 4;

type GeotagInlineRect = { left: number; right: number };
/** Physical-rectangle inline offset, positive toward the inline end in LTR and
 * RTL. In LTR the spacer moves left as the scroller advances, so its left edge
 * is subtracted from the scroller's fixed left edge. */
export function geotagStripScrollOffset(scrollerRect: GeotagInlineRect, spacerRect: GeotagInlineRect, rtl: boolean): number {
  return Math.max(0, rtl ? spacerRect.right - scrollerRect.right : scrollerRect.left - spacerRect.left);
}

/** the corner badge text for a strip row model; a retained Undo outcome names
 * its origin, so it never looks like a draft outcome */
const stripBadgeText = (model: GeotagStripRowModel): string | null => {
  const base = model.badge === "failed" ? t("geotag.outcomeFailed")
    : model.badge === "conflicted" ? t("geotag.outcomeConflicted")
    : model.badge === "unknown" ? t("geotag.outcomeUnknown")
    : model.badge === "not-attempted" ? t("geotag.outcomeNotAttempted")
    : model.badge === "unchanged" ? t("geotag.outcomeUnchanged")
    : model.badge === "skipped" || model.badge === "skip" ? t("geotag.skipBadge")
    : model.badge === "draft" ? t("geotag.draftBadge")
    : model.badge === "saved" ? t("geotag.savedBadge")
    : null;
  return base === null ? null : model.undo ? `${t("geotag.undoBadge")}: ${base}` : base;
};

/** the status line under the name; coordinates keep their own dir="ltr" */
const stripStatusText = (model: GeotagStripRowModel): ReactNode => {
  const status = model.status;
  if (!status) return null;
  switch (status.kind) {
    case "reason": return reasonText(status.reason);
    case "not-attempted": return notAttemptedText(status.reason);
    case "eligibility": return eligibilityText(status.eligibility);
    case "current": return status.current === undefined ? t("geotag.valueUnknown")
      : status.current === null ? t("geotag.currentNone")
      : <>{t("geotag.currentValue")}: <span dir="ltr">{coordinateText(status.current)}</span></>;
    case "stale": return t("geotag.staleEpoch");
  }
};

/** The large map's windowed target strip. Only the visible cells mount, and
 * each mounted cell holds a balanced shared-cache thumbnail retention. The
 * scroll offset is measured from the scroller/spacer bounding rectangles, and
 * reset and focus use scrollIntoView, so negative and positive RTL scroll
 * models both work without reading or writing scrollLeft. */
export function GeotagTargetStrip({ photos, thumbs, selection, epoch, busy = false, needsOnly, onNeedsOnly, onSelectAll, onPick, onPress }: GeotagTargetStripProps) {
  const state = useGeotag();
  const draft = state.draft;
  const scroller = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 0 });
  const [pendingFocus, setPendingFocus] = useState<number | null>(null);

  // path+version lookup maps, built once per state change: no mounted cell
  // scans the draft's or the Undo entry's target list
  const draftByKey = useMemo(() => {
    const map = new Map<string, GeotagDraftTarget>();
    for (const target of draft?.targets ?? []) map.set(geotagTargetKey(target), target);
    return map;
  }, [draft]);
  const groupByKey = useMemo(() => {
    const map = new Map<string, GeotagDraftGroup>();
    if (draft) for (const target of draft.targets) map.set(geotagTargetKey(target), geotagTargetGroup(draft, target));
    return map;
  }, [draft]);
  const undoByKey = useMemo(() => {
    const map = new Map<string, GeotagUndoTarget>();
    for (const target of retainedUndoTargets(state, epoch)) map.set(geotagTargetKey(target), target);
    return map;
  }, [state, epoch]);

  // the inline scroll offset from physical rectangles: positive toward the
  // inline end in both writing directions, whatever the RTL scroll model
  const measure = useCallback(() => {
    const scrollerEl = scroller.current, spacerEl = spacer.current;
    if (!scrollerEl || !spacerEl) return;
    const scrollerRect = scrollerEl.getBoundingClientRect();
    const spacerRect = spacerEl.getBoundingClientRect();
    const rtl = getComputedStyle(scrollerEl).direction === "rtl";
    const left = geotagStripScrollOffset(scrollerRect, spacerRect, rtl);
    const width = scrollerEl.clientWidth;
    const next = geotagStripWindow(photos.length, left, width || 800, STRIP_STRIDE, STRIP_OVERSCAN);
    geotagFocusScrollerOutside(scrollerEl, next.start, next.end, "strip");
    setView((old) => old.left === left && old.width === width ? old : { left, width });
  }, [photos.length]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);

  // a filter change resets to the inline start through scrollIntoView, never
  // scrollLeft = 0, which means different things in each RTL scroll model
  const lastNeedsOnly = useRef(needsOnly);
  useEffect(() => {
    if (lastNeedsOnly.current === needsOnly) return;
    lastNeedsOnly.current = needsOnly;
    spacer.current?.scrollIntoView({ block: "nearest", inline: "start" });
    measure();
  }, [needsOnly, measure]);

  // focus lands once the window has mounted the target cell
  useEffect(() => {
    if (pendingFocus === null) return;
    if (pendingFocus >= photos.length) { setPendingFocus(null); return; }
    const cell = scroller.current?.querySelector<HTMLElement>(`[data-strip-index="${pendingFocus}"]`);
    if (!cell) return;
    cell.focus();
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    setPendingFocus(null);
  }, [pendingFocus, view, photos.length]);

  const focusIndex = (index: number) => {
    if (!photos.length) return;
    const clamped = Math.max(0, Math.min(photos.length - 1, index));
    setPendingFocus(clamped);
    // widen the window to the target so its cell mounts; scrollIntoView then
    // reveals it with the least scrolling in either direction
    setView((old) => {
      const width = old.width || 800;
      const cellStart = clamped * STRIP_STRIDE;
      if (cellStart >= old.left && cellStart + STRIP_STRIDE <= old.left + width) return old;
      const left = cellStart + STRIP_STRIDE > old.left + width ? cellStart + STRIP_STRIDE - width : cellStart;
      return { left: Math.max(0, left), width };
    });
  };

  // arrows mirror with the writing direction, as the SegmentedControl does;
  // Home and End jump to the first and last photo. Navigation moves focus
  // only: selection stays with the click and pointer rules in onPick/onPress.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const step = event.code === "ArrowDown" ? 1
      : event.code === "ArrowUp" ? -1
      : event.code === "ArrowRight" ? (rtl ? -1 : 1)
      : event.code === "ArrowLeft" ? (rtl ? 1 : -1)
      : event.code === "Home" ? "home"
      : event.code === "End" ? "end"
      : 0;
    if (!step || !photos.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (step === "home") { focusIndex(0); return; }
    if (step === "end") { focusIndex(photos.length - 1); return; }
    const active = document.activeElement;
    const cell = active instanceof HTMLElement ? active.closest<HTMLElement>("[data-strip-index]") : null;
    const at = cell?.dataset.stripIndex;
    focusIndex(at === undefined ? Math.floor(view.left / STRIP_STRIDE) : Number(at) + step);
  };

  const { start, end } = geotagStripWindow(photos.length, view.left, view.width || 800, STRIP_STRIDE, STRIP_OVERSCAN);
  let selectedCount = 0;
  for (const photo of photos) if (selection.has(photo.imgid)) selectedCount++;
  return <div className="geotag-target-strip">
    <div className="geotag-target-strip-head">
      <strong>{t("geotag.targets")}</strong>
      <span>{t("geotag.summaryTitle", { n: selectedCount, count: formatNumber(selectedCount) })}</span>
      <div className="geotag-target-strip-actions">
        <button type="button" className="btn small" disabled={busy || !photos.length} onClick={onSelectAll}>{t("menu.select-all")}</button>
        <button type="button" className={`btn small${needsOnly ? " active" : ""}`} aria-pressed={needsOnly}
          disabled={busy} onClick={() => onNeedsOnly(!needsOnly)}>{t("geotag.needsLocation")}</button>
      </div>
    </div>
    <div className="geotag-target-strip-list" ref={scroller} tabIndex={0} role="region"
      aria-label={t("geotag.targetStrip")} onKeyDown={onKeyDown} onScroll={measure}>
      <div className="geotag-target-strip-spacer" ref={spacer} style={{ inlineSize: `${photos.length * STRIP_STRIDE}px` }}>
        {photos.slice(start, end).map((photo, offset) => {
          const index = start + offset;
          const key = geotagTargetKey(photo);
          const target = draftByKey.get(key);
          const group = target ? groupByKey.get(key) ?? null : null;
          // the cell's own photo is the target's row, so eligibility stays O(1)
          const eligibility = target && draft
            ? geotagResolvedTargetEligibility(photo, target, geotagTargetProposal(draft, target), draft.replaceExisting)
            : null;
          const model = geotagStripRowModel({ photo, target, group, eligibility, undoTarget: undoByKey.get(key), epoch });
          const selected = selection.has(photo.imgid);
          const badge = stripBadgeText(model);
          const status = stripStatusText(model);
          return <button type="button" key={key}
            className={`geotag-strip-photo${selected ? " selected" : ""}${target ? " drafted" : ""}${model.cellClass}`}
            style={{ insetInlineStart: `${index * STRIP_STRIDE}px` }}
            data-imgid={photo.imgid} data-geotag-target="" data-strip-index={index} aria-pressed={selected}
            aria-disabled={busy || undefined}
            onClick={(event) => { if (!busy) onPick(photo, event); }}
            onPointerDown={(event) => { if (!busy) onPress(photo, event); }}>
            <StripThumb id={photo.imgid} thumbs={thumbs} />
            {!!badge && <span className="geotag-strip-badge">{badge}</span>}
            <span className="geotag-strip-name">{photo.filename}</span>
            {!!model.place && <span className="geotag-strip-place" dir="ltr">
              {model.place.label ?? coordinateText(model.place.proposed)}
            </span>}
            {!!status && <span className="geotag-strip-status">{status}</span>}
          </button>;
        })}
      </div>
    </div>
  </div>;
}
