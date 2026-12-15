// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The lightbox's Compare view while an Auto Cull is under review: which photo goes left and right, the suggested
// rejects the arrow keys walk, and the nearest kept frame for a blur reject. Pure: GridCulling.tsx draws it.
import type { CullDecision } from "./commands";
import { decisionKey, exifSeconds, inBlurStop } from "./cullModel";

export type Pic = { imgid: number; path: string; version?: number; exif?: { datetime?: string; file_datetime?: string } };
// `bw`: the width of the bitmap actually drawn, when it is smaller than `w` (a preview of a larger photo)
export type Size = { w: number; h: number; bw?: number };
export type LightboxView = "single" | "compare";

// The photo's pixel size in the drawn bitmap's orientation and crop. Library dimensions
// (`entry.width`/`entry.height`) can be unrotated sensor dimensions (e.g. 6000x4000 for a
// portrait photo) or pre-crop dimensions, while the bitmap is already oriented and cropped.
// At full resolution the bitmap's own size is exact; for a smaller preview, scale the
// bitmap's aspect ratio to the library's long edge so Fit and zoom % reflect full pixels
// without stretching the canvas.
export function paneSize(bitmap: { width: number; height: number }, known: Size | null, full: boolean): Size {
  const bw = bitmap.width, bh = bitmap.height;
  if (full || !known || known.w <= 0 || known.h <= 0 || bw <= 0 || bh <= 0) return { w: bw, h: bh };
  const longEdge = Math.max(known.w, known.h), bLong = Math.max(bw, bh);
  if (bLong >= longEdge) return { w: bw, h: bh };
  const scale = longEdge / bLong;
  return { w: Math.round(bw * scale), h: Math.round(bh * scale) };
}
export const LIGHTBOX_VIEW_KEY = "immage.cull.lightboxView";
// whether the lightbox's Auto Cull inspector is opened beside the photo ("1") or folded to one line over it
export const INSPECTOR_OPEN_KEY = "immage.cull.inspectorOpen";
// Compare unless Single was chosen
export const parseLightboxView = (raw: string | null | undefined): LightboxView => raw === "single" ? "single" : "compare";

// what the right-hand tag says: a duplicate's suggested reject, a frame kept, or a blur reject's nearest kept frame
export type RightTag = "reject" | "keep" | "nearest";
export type CompareView<T extends Pic> = {
  kind: "set" | "blur";
  left: T;
  right: T | null;
  tag: RightTag | null;
  // the right photo's place among the suggested rejects (1-based), 0 when it is not one
  at: number;
  total: number;
  // the frames the strip shows, and the ones the arrow keys step through
  strip: T[];
  rejects: T[];
};

const decisionOf = (decisions: Map<string, CullDecision>, i: Pic) => decisions.get(decisionKey(i.path, i.version));
const seconds = (i: Pic) => exifSeconds(i.exif?.datetime || i.exif?.file_datetime);

// the kept photo nearest `from` by capture time; when neither has a time, the nearest by place in `order`
export function nearestKept<T extends Pic>(from: T, order: readonly T[], isKept: (i: T) => boolean): T | null {
  const kept = order.filter((i) => i.imgid !== from.imgid && isKept(i));
  if (!kept.length) return null;
  const t0 = seconds(from);
  const timed = t0 === null ? [] : kept.filter((i) => seconds(i) !== null);
  if (timed.length) {
    return timed.reduce((a, b) => Math.abs(seconds(b)! - t0!) < Math.abs(seconds(a)! - t0!) ? b : a);
  }
  const at = order.findIndex((i) => i.imgid === from.imgid);
  if (at < 0) return kept[0];
  return kept.reduce((a, b) => Math.abs(order.indexOf(b) - at) < Math.abs(order.indexOf(a) - at) ? b : a);
}

// `list` is the lightbox's walk (a set's frames, or the blur rejects), `order` every photo in grid order. Null when
// the photo has no decision or is a single keeper: Compare has nothing to say about it
export function compareView<T extends Pic>(current: T, list: readonly T[], order: readonly T[], decisions: Map<string, CullDecision>): CompareView<T> | null {
  const d = decisionOf(decisions, current);
  if (!d) return null;
  if (d.group !== null) {
    const members = list.filter((i) => decisionOf(decisions, i)?.group === d.group);
    const best = members.find((i) => decisionOf(decisions, i)?.best && decisionOf(decisions, i)?.status === "keep") ?? members.find((i) => decisionOf(decisions, i)?.status === "keep");
    const rejects = members.filter((i) => decisionOf(decisions, i)?.status === "reject");
    if (!best) return null;
    // the best itself is open: its first suggested reject goes opposite, else (nothing left to reject, after a Keep or
    // a Make best) another frame of the set, so the pair stays side by side
    const right = current.imgid === best.imgid ? rejects[0] ?? members.find((i) => i.imgid !== best.imgid) ?? null : current;
    const at = right ? rejects.findIndex((i) => i.imgid === right.imgid) + 1 : 0;
    const tag: RightTag | null = !right ? null : at > 0 ? "reject" : "keep";
    return { kind: "set", left: best, right, tag, at, total: rejects.length, strip: members, rejects };
  }
  // a photo of the Blurry photos stop stays in Compare after Keep: it is still one of them
  if (d.status !== "reject" && !inBlurStop(d)) return null;
  const strip = list.filter((i) => { const x = decisionOf(decisions, i); return x?.group === null && (x.status === "reject" || inBlurStop(x)); });
  const right = nearestKept(current, order, (i) => { const x = decisionOf(decisions, i); return x?.status === "keep"; });
  const at = strip.findIndex((i) => i.imgid === current.imgid) + 1;
  return { kind: "blur", left: current, right, tag: right ? "nearest" : null, at, total: strip.length, strip, rejects: strip };
}

// the photo ← or → goes to in Compare: the next suggested reject, not every photo. From a frame that is not one
// (the best, a keeper) the first going forward, the last going back; null at the ends
export function rejectStep<T extends Pic>(rejects: readonly T[], current: T, dir: 1 | -1): T | null {
  const at = rejects.findIndex((i) => i.imgid === current.imgid);
  if (at >= 0) return rejects[at + dir] ?? null;
  return (dir > 0 ? rejects[0] : rejects[rejects.length - 1]) ?? null;
}
