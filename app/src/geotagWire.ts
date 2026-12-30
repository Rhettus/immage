// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The location_set wire contract stays as the engine/Rust layer defines it:
// `outcome`, `conflict`, and `not_attempted`. The draft store uses its own
// normalized status names. This pure adapter is the only place that translates
// between them; `skipped` is produced by the client, never by the wire.
import type {
  GeolocationValue,
  GeotagNotAttemptedReason,
  GeotagReply,
  GeotagUndoReply,
} from "./geotagModel";

// Kept local so this adapter remains directly importable by the plain-Node
// wire test without a runtime dependency on the model's library shims.
const sameFullValue = (
  a: GeolocationValue | null | undefined,
  b: GeolocationValue | null | undefined,
): boolean => {
  if (a === undefined || b === undefined) return a === b;
  if (a === null || b === null) return a === b;
  const longitudeDelta = Math.abs(((a.longitude - b.longitude + 540) % 360) - 180);
  return Math.abs(a.latitude - b.latitude) <= 1e-6 && longitudeDelta <= 1e-6
    && a.elevation === b.elevation;
};

/** structural match for the generated LocationSetReply, without re-exporting its types */
export type GeotagWireReply = {
  outcome: "applied" | "unchanged" | "conflict" | "failed" | "not_attempted" | "unknown";
  before?: GeolocationValue | null;
  after?: GeolocationValue | null;
  current?: GeolocationValue | null;
  reason?: string | null;
};

/** The authoritative cached value a reply may publish, or undefined when the
 * outcome supplies no safe publication. Applied/unchanged publish after;
 * conflict publishes current; every other outcome leaves the cache untouched.
 * Null is published only when it is the required value for those outcomes —
 * an absent after on a conflict or refusal must never erase a cached pin. */
export function geotagPublicationValue(reply: GeotagWireReply): GeolocationValue | null | undefined {
  switch (reply.outcome) {
    case "applied":
    case "unchanged": return reply.after;
    case "conflict": return reply.current;
    default: return undefined;
  }
}

const reasonOr = (reason: string | null | undefined, fallback: string): string => reason || fallback;
const failedReason = (reason: string | null | undefined): string =>
  reason?.trim().toLowerCase() === "could not write the xmp sidecar" ? "write-failed" : reasonOr(reason, "write-failed");
const has = (reply: GeotagWireReply, field: "before" | "after" | "current"): boolean =>
  Object.prototype.hasOwnProperty.call(reply, field);

/** Copy value fields by presence, not by truthiness or nullish coalescing. */
const valueFields = (reply: GeotagWireReply): {
  before?: GeolocationValue | null;
  after?: GeolocationValue | null;
} => ({
  ...(has(reply, "before") ? { before: reply.before } : {}),
  ...(has(reply, "after") ? { after: reply.after } : {}),
});

const currentField = (reply: GeotagWireReply): { current?: GeolocationValue | null } =>
  has(reply, "current") ? { current: reply.current } : {};

const notAttemptedReason = (reason: string | null | undefined): GeotagNotAttemptedReason => {
  const normalized = reason?.toLowerCase().replace(/[_-]/g, " ");
  if (normalized === "engine restarted" || normalized === "engine restart") return "engine-restarted";
  if (normalized?.includes("drive")) return "drive-unavailable";
  return "request-refused";
};

/** normalize one Apply/Retry reply without manufacturing nullable full values */
export function adaptGeotagReply(reply: GeotagWireReply): GeotagReply {
  switch (reply.outcome) {
    case "applied":
      return { status: "applied", ...valueFields(reply) };
    case "unchanged":
      // The full after value is useful to publish a stale cached row.
      return { status: "unchanged", ...valueFields(reply) };
    case "conflict":
      return { status: "conflicted", ...currentField(reply) };
    case "failed":
      return { status: "failed", reason: failedReason(reply.reason) };
    case "not_attempted":
      return { status: "not-attempted", reason: notAttemptedReason(reply.reason) };
    case "unknown":
      return { status: "unknown", reason: reasonOr(reply.reason, "reply-lost") };
    default: {
      const outcome: never = reply.outcome;
      throw new Error(`unsupported location_set outcome: ${String(outcome)}`);
    }
  }
}

/**
 * Normalize one restoring write. With `requestedBefore` supplied, unchanged is
 * undone only when the complete returned after value matches that request;
 * without it, the caller must perform that check before recording Undo.
 */
export function adaptGeotagUndoReply(
  reply: GeotagWireReply,
  requestedBefore?: GeolocationValue | null,
): GeotagUndoReply {
  switch (reply.outcome) {
    case "applied":
      return { status: "undone", ...valueFields(reply) };
    case "unchanged": {
      const fields = valueFields(reply);
      if (arguments.length >= 2 && has(reply, "after")
        && sameFullValue(reply.after, requestedBefore)) {
        return { status: "undone", ...fields };
      }
      return { status: "unchanged", ...fields };
    }
    case "conflict":
      return { status: "conflicted", ...currentField(reply) };
    case "failed":
      return { status: "failed", reason: failedReason(reply.reason) };
    case "not_attempted":
      return { status: "not-attempted", reason: notAttemptedReason(reply.reason) };
    case "unknown":
      return { status: "unknown", reason: reasonOr(reply.reason, "reply-lost") };
    default: {
      const outcome: never = reply.outcome;
      throw new Error(`unsupported location_set outcome: ${String(outcome)}`);
    }
  }
}
