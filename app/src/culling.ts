// SPDX-License-Identifier: GPL-3.0-or-later
// Pure targeting and bounded work scheduling shared by grid culling.
export function keywordTargets<T extends { imgid: number; remote?: unknown; media_kind?: string | null }>(
  images: T[], selection: Set<number>, hovered?: number,
): T[] {
  const selected = images.filter(i => selection.has(i.imgid) && (!i.remote || i.media_kind === "video"));
  return selected.length ? selected : images.filter(i => i.imgid === hovered && (!i.remote || i.media_kind === "video"));
}

// One active operation, one replaceable foreground request, and a bounded list of neighbors.
// Replacing pending work rejects its promise; active native work finishes safely.
export class PreviewQueue {
  private running = false;
  private pending: { run: () => Promise<void>; cancel: () => void }[] = [];
  replace() {
    for (const job of this.pending.splice(0)) job.cancel();
  }
  enqueue<T>(run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.push({ run: async () => { try { resolve(await run()); } catch (e) { reject(e); } },
        cancel: () => reject(new Error("Preview superseded")) });
      void this.pump();
    });
  }
  private async pump() {
    if (this.running) return;
    this.running = true;
    try { while (this.pending.length) await this.pending.shift()!.run(); }
    finally { this.running = false; }
  }
}

// A stable responsive frame keeps the toolbar and image viewport in place as
// photos, preview resolutions, and zoom modes change.
export function fitLightbox(windowWidth: number, windowHeight: number) {
  return {
    width: Math.max(1, Math.min(windowWidth * .9, windowWidth - 32)),
    height: Math.max(1, Math.min(windowHeight * .9, windowHeight - 32)),
  };
}

// The Fit scale of a picture of w x h bitmap pixels in a box of CSS pixels: as large as fits, but never larger than
// the picture's own pixels (one bitmap pixel to at most one screen pixel). A small preview is centered, not upscaled
export function fitNoUpscale(boxWidth: number, boxHeight: number, w: number, h: number, dpr: number): number {
  return Math.min(boxWidth / Math.max(1, w), boxHeight / Math.max(1, h), 1 / Math.max(1e-6, dpr));
}

// how far, in CSS pixels, a press on a zoomed lightbox photo moves before it is a pan rather than a click
export const PAN_SLOP = 4;

// Keep the lightbox's relative zoom multiplier in step with the editor. Null
// means the wheel returned to Fit; 1 is 100% and 4 is the maximum detail.
export function wheelZoom(from: number, deltaY: number, ctrlKey: boolean, fitScale: number): number | null {
  const delta = Math.max(-50, Math.min(50, deltaY));
  let to = Math.min(4, from * Math.exp(-delta * (ctrlKey ? .006 : .0008)));
  // Stop at native resolution so one detent cannot skip across 100%, and at 50%, as the editor does.
  if ((from < 1 && to > 1) || (from > 1 && to < 1)) to = 1;
  if ((from < .5 && to > .5) || (from > .5 && to < .5)) to = .5;
  return to <= fitScale * 1.001 ? null : to;
}

// Culling reads further ahead than the editor. Going on from the photo in the direction of travel (and then into
// `after`, the next set's photos when the walk is one set's), the nearest `memory` photos are decoded and held, and
// the `disk` after them are only rendered into the disk cache; `behind` more the other way are held too. Nearest
// first, no photo twice, none from a server. The caller supplies visible order and leaves out videos.
export function cullingReadAhead<T extends { imgid: number; remote?: unknown }>(
  images: T[], current: number, direction: 1 | -1, after: readonly T[], o: { memory: number; behind: number; disk: number },
): { memory: T[]; disk: T[] } {
  const at = images.findIndex(i => i.imgid === current);
  if (at < 0) return { memory: [], disk: [] };
  const seen = new Set([current]);
  const take = (i: T | undefined): i is T => !!i && !i.remote && !seen.has(i.imgid) && !!seen.add(i.imgid);
  const ahead: T[] = [];
  for (let n = at + direction; n >= 0 && n < images.length; n += direction) ahead.push(images[n]);
  const forward = [...ahead, ...after].filter(take).slice(0, o.memory + o.disk);
  const back: T[] = [];
  for (let step = 1; step <= o.behind; step++) { const i = images[at - direction * step]; if (take(i)) back.push(i); }
  return { memory: [...forward.slice(0, o.memory), ...back], disk: forward.slice(o.memory) };
}

// The photo the lightbox moves to when the current one leaves the list: the
// one now at its old position, else the last, else none (closing it).
export function fallbackPhoto<T extends { imgid: number }>(images: T[], previousIndex: number): number | null {
  return images[Math.min(previousIndex, images.length - 1)]?.imgid ?? null;
}

// Auto advance: after a rating, label, pick, reject, keep or best key changed the shown photo, the id of the photo
// to open next (null: stay, or in Compare going forward at the end of the set, move to the next set). `images` is the
// list before the change, `strip` the Compare set's frames, `direction` the last arrow direction. Nothing moves when
// the option is off, the key repeated, or the photo is remote (the key changed nothing).
export function autoAdvanceTarget<T extends { imgid: number }>(s: {
  on: boolean; repeat: boolean; remote: boolean; compare: boolean;
  images: readonly T[]; strip?: readonly T[]; photo: number | null; direction: 1 | -1;
}): number | null {
  if (!s.on || s.repeat || s.remote || s.photo === null) return null;
  const list = s.compare && s.strip ? s.strip : s.images;
  const at = list.findIndex((i) => i.imgid === s.photo);
  if (at < 0) return null;
  return list[at + s.direction]?.imgid ?? null;
}

export function autoAdvanceStep<T extends { imgid: number }>(s: {
  on: boolean; repeat: boolean; remote: boolean; compare: boolean;
  images: readonly T[]; strip?: readonly T[]; photo: number | null; direction: 1 | -1;
}): { photo: number | null; reviewNext: boolean } {
  const next = autoAdvanceTarget(s);
  if (next !== null) return { photo: next, reviewNext: false };
  const reviewNext = s.on && !s.repeat && !s.remote && s.compare && s.photo !== null && s.direction > 0;
  return { photo: null, reviewNext };
}

export const AUTO_ADVANCE_KEY = "immage.cullingAutoAdvance";

export type PairFormat = "raw" | "jpeg";
export const PAIR_FORMAT_KEY = "immage.cullingPairFormat";

export function parsePairFormat(raw: string | null | undefined): PairFormat {
  return raw === "jpeg" ? "jpeg" : "raw";
}

// Pick which file in a stacked pair to show in the culling preview: an explicit
// per-photo override wins; otherwise "jpeg" prefers a companion JPEG (or HEIF)
// and "raw" prefers the primary RAW, falling back to members[0].
export function preferredStackMember<T extends { imgid: number; filename: string }>(
  members: readonly T[],
  format: PairFormat,
  overrideId: number | undefined,
  kindOf: (filename: string) => string,
): T {
  if (overrideId !== undefined) {
    const picked = members.find((m) => m.imgid === overrideId);
    if (picked) return picked;
  }
  if (format === "jpeg") {
    const jpeg = members.find((m) => kindOf(m.filename) === "JPEG");
    if (jpeg) return jpeg;
    const heif = members.find((m) => kindOf(m.filename) === "HEIF");
    if (heif) return heif;
    return members[0];
  }
  const primaryRaw = members.find((m) => kindOf(m.filename) === "RAW" && !/\.ori$/i.test(m.filename));
  return primaryRaw ?? members[0];
}

export type CullingAction =
  | { type: "closeKeywords" | "closeLightbox" | "toggleLightbox" | "keywords" | "toggleZoom" | "holdSpace" | "toggleReject" | "togglePick" | "none" }
  | { type: "step"; by: -1 | 1 }
  | { type: "rate"; value: number }
  | { type: "label"; bit: number };

// What a key does in grid culling and its lightbox: `ignore` leaves the event
// alone, `swallow` stops other handlers without acting (the lightbox owns the
// keyboard), `consume` also prevents the default and runs `action`.
// The photo F, the toolbar button and the menu act on: the one asked for, else
// the hovered one, else the anchor if selected, else the first selected.
export function pickCullingTarget<T extends { imgid: number }>(
  images: T[], asked: number | undefined, hovered: string | null | undefined, anchor: number | null, selection: Set<number>,
): T | undefined {
  const over = hovered === null || hovered === undefined ? NaN : Number(hovered);
  return images.find(i => i.imgid === asked) ?? images.find(i => i.imgid === over)
    ?? images.find(i => i.imgid === anchor && selection.has(i.imgid)) ?? images.find(i => selection.has(i.imgid));
}

export function cullingKey(k: string, s: {
  photo: number | null; keywordsOpen: boolean; writing: boolean; blocked: boolean; modalOpen: boolean;
  hasTarget: boolean; hasCurrent: boolean;
}): { kind: "ignore" | "swallow" | "consume"; action?: CullingAction } {
  const none = { type: "none" } as const;
  if (s.keywordsOpen && k === "escape") {
    return { kind: "consume", action: s.writing ? none : { type: "closeKeywords" } };
  }
  if (s.blocked) return { kind: "ignore" };
  if (s.modalOpen && !s.photo && !s.keywordsOpen) return { kind: "ignore" };
  if (s.photo !== null && !s.keywordsOpen && k === " ") return { kind: "consume", action: { type: "holdSpace" } };
  const handled = /^(f|k|z|escape|arrowleft|arrowright|[0-9]|x|pick)$/.test(k);
  if (s.photo !== null && !handled) return { kind: "swallow" };
  if (!handled) return { kind: "ignore" };
  if (!s.photo && !s.keywordsOpen && k !== "f" && k !== "k") return { kind: "ignore" };
  if (s.keywordsOpen && k !== "escape") return { kind: "ignore" };
  if (!s.photo && !s.hasTarget) return { kind: "ignore" };
  const c = s.hasCurrent;
  let action: CullingAction = none;
  if (k === "escape") action = s.keywordsOpen ? { type: "closeKeywords" } : { type: "closeLightbox" };
  else if (k === "f") action = { type: "toggleLightbox" };
  else if (k === "k") action = { type: "keywords" };
  else if (k === "z") { if (c) action = { type: "toggleZoom" }; }
  else if (k === "arrowleft" || k === "arrowright") { if (c) action = { type: "step", by: k === "arrowleft" ? -1 : 1 }; }
  else if (/^[0-5]$/.test(k)) { if (c) action = { type: "rate", value: Number(k) }; }
  else if (/^[6-9]$/.test(k)) { if (c) action = { type: "label", bit: Number(k) - 6 }; }
  else if (k === "pick") { if (c) action = { type: "togglePick" }; }
  else if (k === "x") { if (c) action = { type: "toggleReject" }; }
  return { kind: "consume", action };
}
