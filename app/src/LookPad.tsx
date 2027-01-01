// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Look pad (Basic > Look): a 3:2 pad whose surface is a live map, the
// photo with each ninth of it as that part of the pad makes it; up Bright, down Dark,
// right Crisp, left Soft. the dot is look_x and look_y, two mapped controls
// (manifest.ts) whose share renders in the pad's own instances, so the
// user's sliders keep their values. lookPadModel.ts holds the mapping
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { editsOnCpu } from "./Preferences";
import { PreviewCache } from "./Presets";
import type { Session } from "./session";
import type { Values } from "./manifest";
import { blendAt, clampLook, gridKey, gridLook, lookParts, LOOK_STRENGTH, LOOK_X, LOOK_Y, MAP_GRID, mapOrderFrom, mixedFrames, surfaceSize } from "./lookPadModel";
import { t } from "./i18n";

let nextGesture = 0;
const frames = Array.from({ length: 9 }, (_, n) => gridKey(n % 3, Math.floor(n / 3)));

// the words for the pad's position: "Bright 62 · Crisp 30", or Neutral
export const lookText = (x: number, y: number) => {
  const parts = lookParts(x, y).map((p) => t(`fields.look.${p.side}Amount`, { amount: p.amount }));
  return parts.length ? parts.join(" · ") : t("fields.look.neutral");
};

// what a pad is made of: Basic's Look pad, or Color Grading's Mood
// (MoodPanel.tsx). the dot is (x, y) with y up, -100..100; `values` turns a
// place on the pad into the controls it sets, `edges` names the four sides
// (translation keys) and `parts` how far toward each the dot is; `snap`
// pulls the dot onto the center lines when it is that close to them
export type PadEdge = "top" | "bottom" | "start" | "end";
export type PadAxes = {
  values: (x: number, y: number) => [string, number][];
  edges: Record<PadEdge, string>;
  parts: (x: number, y: number) => { edge: PadEdge; amount: number }[];
  text: (x: number, y: number) => string;
  label: string;
  hint: string;
  snap?: number;
};
const LOOK_EDGE: Record<string, PadEdge> = { bright: "top", dark: "bottom", soft: "start", crisp: "end" };
export const LOOK_AXES: PadAxes = {
  values: (x, y) => [[LOOK_X, x], [LOOK_Y, y]],
  edges: { top: "fields.look.bright", bottom: "fields.look.dark", start: "fields.look.soft", end: "fields.look.crisp" },
  parts: (x, y) => lookParts(x, y).map((p) => ({ edge: LOOK_EDGE[p.side], amount: p.amount })),
  text: lookText,
  get label() { return t("fields.look.padLabel"); },
  get hint() { return t("fields.look.padHint"); },
};

// a number for each object, so the map's key changes when masks or Custom
// HSL are replaced (the session replaces them on every change)
const ids = new WeakMap<object, number>();
let nextId = 0;
const idOf = (o: object | null | undefined) => {
  if (!o) return 0;
  let id = ids.get(o);
  if (id === undefined) ids.set(o, id = ++nextId);
  return id;
};

// what renders the map again: the photo, its crop and transform, Color or
// B&W, the profile, the look and its strength, masks, spots, Advanced
// instances and Custom HSL. not the sliders, nor the pad's own position
const lookMapValue = (id: string) =>
  id.startsWith("crop_") || id.startsWith("tf_") || id === "bw_mode" || id === "tm_mode"
  || id === "profile" || id === LOOK_STRENGTH;
// every value but the pad's position, for LookPad's `edit`: a drag blends
// the surface's frames over the photo only while this is as they were
// rendered with. made from every panel's values, as each changes the photo
export function editKey(values: Values, x: string = LOOK_X, y: string = LOOK_Y): string {
  let key = "";
  for (const id in values) if (id !== x && id !== y) key += `${id}=${values[id]},`;
  return key;
}
export function lookMapKey(s: Session, values: Values): string {
  let rest = "";
  // of the values, only those that change the photo's shape or treatment:
  // the surface shows each part of the pad, and is not rendered again as
  // sliders move
  for (const id in values) if (lookMapValue(id)) rest += `${id}=${values[id]},`;
  return `${s.imgid}|${idOf(s.masks)}|${idOf(s.spots)}|${idOf(s.instances)}|${idOf(s.customHsl)}`
    + `|${s.look ?? ""}|${s.lookAmount}|${rest}`;
}

// The viewer calls this synchronously while the drag still holds its bitmaps.
export type PadPaint = (target: HTMLCanvasElement) => void;

// Blend directly into the viewer. Only a blend between four neighbors
// needs a scratch row. On an axis, draw just the one or two contributors.
function drawBlend(out: HTMLCanvasElement, row: HTMLCanvasElement, frames: ImageBitmap[], x: number, y: number) {
  const { i, j, fx, fy } = blendAt(x, y);
  const { width: w, height: h } = frames[0];
  if (out.width !== w || out.height !== h) { out.width = w; out.height = h; }
  const g = out.getContext("2d")!;
  const top = j * MAP_GRID + i, bottom = top + MAP_GRID;
  const pair = (ctx: CanvasRenderingContext2D, a: number, b: number, amount: number) => {
    ctx.globalAlpha = 1;
    ctx.drawImage(frames[amount === 1 ? b : a], 0, 0);
    if (amount > 0.002 && amount < 1) {
      ctx.globalAlpha = amount;
      ctx.drawImage(frames[b], 0, 0);
    }
  };
  if (fy <= 0.002 || fy === 1) {
    const start = fy === 1 ? bottom : top;
    pair(g, start, start + 1, fx);
  } else if (fx <= 0.002 || fx === 1) {
    const col = fx === 1 ? 1 : 0;
    pair(g, top + col, bottom + col, fy);
  } else {
    pair(g, top, top + 1, fx);
    if (row.width !== w || row.height !== h) { row.width = w; row.height = h; }
    pair(row.getContext("2d")!, bottom, bottom + 1, fx);
    g.globalAlpha = fy;
    g.drawImage(row, 0, 0);
  }
  g.globalAlpha = 1;
}

// the live map: the edit with the pad at each of 3 x 3 places, rendered
// at each needed size while the engine is otherwise idle (PreviewCache: one render
// at a time, each waiting for the session to be idle, so it yields to every
// edit, drag, hover preview and render), only while the section is open and
// the window is visible, and not again as sliders move (lookMapKey):
// - `surface`: small, as large as the pad needs (surfaceSize), for the nine
//   parts it draws. these come first, and only they go before a base render
// - `drag`: at the size the photo is shown. once all nine are in, a drag
//   shows on the photo at once, while no slider has moved since. a new
//   `dragKey` renders these again and leaves the surface as it is
// how long after the last edit each begins; on the CPU each large frame
// holds the engine for long enough that they wait for a longer pause
const SURFACE_AFTER_MS = 250, DRAG_AFTER_MS = 600, DRAG_AFTER_CPU_MS = 4000;
// map renders in flight across every pad on show (Basic's Look and Color
// Grading's Mood can both be open): one at a time, so two maps never stack
// two engine previews ahead of an edit
let mapRenders = 0;
// the photo being opened, as the viewer first shows it (the embedded JPEG or
// the filmstrip's thumbnail): every pad shows it, in place of the photo being
// left, until its own pictures are in. `from` is the session being left
// (weakly, as it is closed by the time the pads are done), null when none was open
type PadOpening = { from: WeakRef<Session> | null; picture: HTMLCanvasElement | null };
let padOpening: PadOpening | null = null;
const padOpeningHeard = new Set<() => void>();
const setPadOpening = (next: PadOpening | null) => {
  if (next === padOpening) return;
  padOpening = next;
  for (const heard of padOpeningHeard) heard();
};
export const beginPadOpening = (from: Session | null) => setPadOpening({ from: from && new WeakRef(from), picture: null });
export const endPadOpening = () => setPadOpening(null);
export function showPadOpening(source: ImageBitmap) {
  if (!padOpening || !source.width || !source.height) return;
  const k = Math.min(1, 1000 / Math.max(source.width, source.height));
  const picture = document.createElement("canvas");
  picture.width = Math.max(1, Math.round(source.width * k));
  picture.height = Math.max(1, Math.round(source.height * k));
  const g = picture.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(source, 0, 0, picture.width, picture.height);
  setPadOpening({ from: padOpening.from, picture });
}
const hearPadOpening = (heard: () => void) => { padOpeningHeard.add(heard); return () => { padOpeningHeard.delete(heard); }; };
function useLookMap(session: Session | null, mapKey: string, dragKey: string, size: number, aspect: number, visible: boolean,
                    canvas: React.RefObject<HTMLCanvasElement | null>, dot: React.RefObject<{ x: number; y: number }>,
                    resumeBase: () => void, edit: React.RefObject<() => string>,
                    axes: React.RefObject<PadAxes>) {
  // the edit (editKey) each frame was rendered with
  const surfaceEdit = useRef(new Map<string, string>());
  const dragEdit = useRef(new Map<string, string>());
  // a base render stopped for the pad's surface: asked for again once that
  // is in. only until the first surface of this photo is in, so the sharp
  // photo waits for nine small renders, never for a refresh
  const stoppedBase = useRef(false);
  const resume = useRef(resumeBase);
  resume.current = resumeBase;
  const live = useRef(session);
  live.current = session;
  const shape = useRef(aspect);
  shape.current = aspect;
  const [tick, setTick] = useState(0);
  const opening = useSyncExternalStore(hearPadOpening, () => padOpening);
  // the opening this pad has its own pictures for. each pad on show ends its
  // own use of the picture: another may still wait for its first
  const opened = useRef<PadOpening | null>(null);
  // the session on show is still the one being left: its pictures are not
  // those of the photo in the viewer
  const leavingPhoto = !!opening && (opening.from ? opening.from.deref() : null) === session;
  // Large frames are only used during a drag. Their arrival must not
  // re-blend the small live map on the page's layout path.
  const [dragTick, setDragTick] = useState(0);
  // the photo and how many frames its surface has had
  const filled = useRef({ photo: null as number | null, n: 0 });
  const photo = session?.imgid ?? null;
  // not in the Before view or a peek: the engine renders those settings then
  const free = (s: Session | null) => !!s?.idle && !s.closing && !s.closed && !s.comparing
    && document.visibilityState === "visible" && !mapRenders;
  const surface = useRef<PreviewCache | null>(null);
  surface.current ??= new PreviewCache(
    () => {
      const s = live.current, had = filled.current;
      const first = had.photo !== (s?.imgid ?? null) || had.n < MAP_GRID * MAP_GRID;
      if (s && !s.closing && !s.closed && !s.idle && s.idleButBase && s.baseCanWait && !s.comparing && document.visibilityState === "visible"
          && surface.current!.queued && first) stoppedBase.current = s.stopBase() || stoppedBase.current;
      return free(s) || (!!s?.padsTurn && !s.closing && !s.closed && !s.comparing
        && document.visibilityState === "visible" && !mapRenders);
    },
    () => {
      const at = live.current?.imgid ?? null;
      filled.current = { photo: at, n: filled.current.photo === at ? filled.current.n + 1 : 1 };
      setTick((n) => n + 1);
    },
    // the renders over, or dropped (a key change, the section folded): a
    // base stopped for them is asked for again
    () => {
      if (stoppedBase.current && !surface.current?.pending) { stoppedBase.current = false; resume.current(); }
      // the pad went before the photo's first sharp frame: that one's turn.
      // not when an invalidation ended the run, as the pad asks again then
      // one that failed does not hold the photo back either
      if (surface.current!.failed || frames.every((f) => surface.current!.isFresh(f))) live.current?.endPadTurn();
    });
  const cache = useRef<PreviewCache | null>(null);
  cache.current ??= new PreviewCache(() => !surface.current!.pending && free(live.current),
    () => { if (!cache.current!.queued) setDragTick((n) => n + 1); });
  const surfaceKey = visible && session && size ? mapKey : "";
  const key = surfaceKey && `${size}|${mapKey}|${dragKey}`;
  const dragKeyNow = useRef(dragKey);
  dragKeyNow.current = dragKey;
  // the drag pipe is warmed after the surface is in (Session.warmDrafts)
  useEffect(() => {
    if (!session || !visible) return;
    const filling = () => !!surface.current?.pending;
    session.padFilling = filling;
    return () => {
      if (session.padFilling !== filling) return;
      session.padFilling = null;
      // folded, or its panel closed: the photo waits for it no longer
      session.endPadTurn();
    };
  }, [session, visible]);
  // a new photo starts a new map. before the surface is drawn below, or that
  // would take the last photo's frames for this one's and drop the opening picture
  useLayoutEffect(() => {
    surface.current!.clear(); cache.current!.clear();
    surfaceEdit.current.clear(); dragEdit.current.clear();
    setTick((n) => n + 1);
  }, [photo]);
  // the nine renders, those around the dot first, as that part of the pad is
  // the look in use; each noted with the edit it was rendered with, for a
  // drag's blend (renderedWith) and mixedFrames
  const jobs = (s: Session, at: number, edits: Map<string, string>) =>
    mapOrderFrom(dot.current.x, dot.current.y).map(([i, j]) => ({
      key: gridKey(i, j),
      run: async () => {
        const e = edit.current();
        mapRenders++;
        try {
          const f = await s.preview(at, Object.fromEntries(axes.current.values(gridLook(i, j).x, gridLook(i, j).y)));
          edits.set(gridKey(i, j), e);
          return f;
        } finally { mapRenders--; }
      },
    }));
  // the size of the surface on show, kept for the frames rendered again
  const surfaceAt = useRef(0);
  // the dragKey the surface was asked for with: a drag can use the surface's
  // own frames when they are as large as the photo is shown, until that changes
  const surfaceDragKey = useRef("");
  const shared = () => surfaceAt.current === size && surfaceDragKey.current === dragKey;
  useEffect(() => {
    const c = surface.current!;
    if (!surfaceKey || !session) { c.clear(); return; }
    c.invalidate();
    const timer = window.setTimeout(() => {
      const box = canvas.current?.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      surfaceAt.current = Math.min(size, surfaceSize((box?.width ?? 0) * dpr, (box?.height ?? 0) * dpr, shape.current));
      surfaceDragKey.current = dragKeyNow.current;
      c.request(jobs(session, surfaceAt.current, surfaceEdit.current));
    }, SURFACE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [surfaceKey, session]);
  const dragAfter = () => editsOnCpu() ? DRAG_AFTER_CPU_MS : DRAG_AFTER_MS;
  useEffect(() => {
    const c = cache.current!;
    if (!key || !session) { c.clear(); return; }
    c.invalidate();
    const timer = window.setTimeout(() => {
      // On high-DPI displays or narrow crops the surface can already
      // request the full drag resolution. Keep a single set of bitmaps.
      if (shared()) { c.clear(); dragEdit.current.clear(); return; }
      c.request(jobs(session, size, dragEdit.current));
    }, dragAfter());
    return () => window.clearTimeout(timer);
  }, [key, session, size]);
  // a slider moved while the nine rendered left two edits side by side: once
  // all are in and editing pauses, those of the edit before render again
  const evenOut = (c: PreviewCache, edits: Map<string, string>, after: number, at: () => number) => {
    if (!key || !session || c.pending) return;
    if (!frames.every((f) => c.isFresh(f)) || !mixedFrames(edits, edit.current()).length) return;
    let seen = edit.current(), timer = 0;
    const again = () => {
      const now = edit.current();
      if (now !== seen) { seen = now; timer = window.setTimeout(again, after); return; }
      const stale = new Set(mixedFrames(edits, now));
      c.expire([...stale]);
      c.request(jobs(session, at(), edits).filter((j) => stale.has(j.key)));
    };
    timer = window.setTimeout(again, after);
    return () => window.clearTimeout(timer);
  };
  useEffect(() => evenOut(surface.current!, surfaceEdit.current, DRAG_AFTER_MS, () => surfaceAt.current),
    [key, session, tick]);
  useEffect(() => evenOut(cache.current!, dragEdit.current, dragAfter(), () => size), [key, session, size, dragTick]);
  useEffect(() => () => {
    surface.current!.clear(); cache.current!.clear();
    if (stoppedBase.current) resume.current();
  }, []);
  // the pad-pixel readback of each surface frame, kept across ticks: a frame
  // is read once per map fill, not once per tick (the surface re-blends as
  // each of the nine frames arrives). keyed by the ImageBitmap (replaced on
  // every render, so weak keys collect the old ones) and a signature of
  // everything that shapes the readback: the pad's pixels and where the
  // photo sits in it, which change on a resize or a crop. the scratch canvas,
  // the blend weights and the output buffer are kept too: they depend only on
  // the pad's size and direction, not on which frames have arrived.
  const readback = useRef<{
    cache: WeakMap<ImageBitmap, { sig: string; data: Uint8ClampedArray }>;
    scratch: HTMLCanvasElement | null;
    weights: { sig: string; across: ReturnType<typeof blendAt>[]; down: ReturnType<typeof blendAt>[] } | null;
    out: { w: number; h: number; image: ImageData } | null;
  }>({ cache: new WeakMap(), scratch: null, weights: null, out: null });
  // the pad's surface: the whole photo inside the pad, each point of it the
  // look the dot would give there (top left Bright and Soft, bottom right
  // Dark and Crisp), blended from the four nearest frames by blendAt as a
  // drag blends them, so the looks run into each other with no seams. at the
  // screen's own pixels. a frame not in yet counts as the center frame; one
  // of another size (a crop since) is not part of this map
  useLayoutEffect(() => {
    const el = canvas.current, c = surface.current!;
    if (!el) return;
    const center = c.get(gridKey(1, 1));
    const box = el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(box.width * dpr)), h = Math.max(1, Math.round(box.height * dpr));
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    const g = el.getContext("2d")!;
    g.clearRect(0, 0, w, h);
    if (leavingPhoto || !center) {
      const p = (leavingPhoto || session) && opening !== opened.current ? opening?.picture : null;
      if (!p) return;
      const s = Math.min(w / p.width, h / p.height);
      g.imageSmoothingQuality = "high";
      g.drawImage(p, (w - p.width * s) / 2, (h - p.height * s) / 2, p.width * s, p.height * s);
      return;
    }
    const rtl = getComputedStyle(el).direction === "rtl";
    // the whole photo inside the pad, centered, each frame at the pad's
    // pixels: a photo of another shape leaves bars of the pad's own
    // background, which are pad all the same
    const k = Math.min(w / center.width, h / center.height);
    const dw = center.width * k, dh = center.height * k, dx = (w - dw) / 2, dy = (h - dh) / 2;
    const sig = `${w}|${h}|${dx}|${dy}|${dw}|${dh}`;
    const rb = readback.current;
    if (!rb.scratch) rb.scratch = document.createElement("canvas");
    const scratch = rb.scratch;
    if (scratch.width !== w || scratch.height !== h) { scratch.width = w; scratch.height = h; }
    const sg = scratch.getContext("2d", { willReadFrequently: true })!;
    sg.imageSmoothingQuality = "high";
    const px: Uint8ClampedArray[] = [];
    for (let n = 0; n < MAP_GRID * MAP_GRID; n++) {
      const b = c.get(gridKey(n % MAP_GRID, Math.floor(n / MAP_GRID)));
      const frame = b && b.width === center.width && b.height === center.height ? b : center;
      const hit = rb.cache.get(frame);
      if (hit && hit.sig === sig) { px.push(hit.data); continue; }
      sg.clearRect(0, 0, w, h);
      sg.drawImage(frame, 0, 0, frame.width, frame.height, dx, dy, dw, dh);
      const data = sg.getImageData(0, 0, w, h).data;
      rb.cache.set(frame, { sig, data });
      px.push(data);
    }
    // the blend of each column and each row once: a point's weights are
    // the product of its column's and its row's. kept across ticks: they
    // depend only on the pad's size and direction.
    const wsig = `${w}|${h}|${rtl}`;
    if (!rb.weights || rb.weights.sig !== wsig) {
      rb.weights = {
        sig: wsig,
        across: Array.from({ length: w }, (_, col) => {
          const u = (col + 0.5) / w;
          return blendAt(200 * (rtl ? 1 - u : u) - 100, 0);
        }),
        down: Array.from({ length: h }, (_, row) => blendAt(0, 100 - 200 * (row + 0.5) / h)),
      };
    }
    const { across, down } = rb.weights;
    if (!rb.out || rb.out.w !== w || rb.out.h !== h) {
      rb.out = { w, h, image: g.createImageData(w, h) };
    }
    const out = rb.out.image, o = out.data;
    for (let row = 0; row < h; row++) {
      const { j, fy } = down[row];
      for (let col = 0; col < w; col++) {
        const { i, fx } = across[col];
        const a = px[j * 3 + i], b = px[j * 3 + i + 1], cc = px[(j + 1) * 3 + i], d = px[(j + 1) * 3 + i + 1];
        const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
        const at = (row * w + col) * 4;
        for (let ch = 0; ch < 3; ch++) o[at + ch] = wa * a[at + ch] + wb * b[at + ch] + wc * cc[at + ch] + wd * d[at + ch];
        o[at + 3] = wa * a[at + 3] + wb * b[at + 3] + wc * cc[at + 3] + wd * d[at + 3];
      }
    }
    g.putImageData(out, 0, 0);
    // the pad has the new photo's own pictures now
    opened.current = opening;
  }, [tick, canvas, opening, leavingPhoto, session]);
  // Select the owner at pointer-down, including for the lifetime hold.
  const dragCache = () => shared() ? surface.current! : cache.current!;
  const ready = (): ImageBitmap[] | null => {
    const c = dragCache();
    if (!key) return null;
    if (!frames.every((f) => c.isFresh(f))) return null;
    const bs = frames.map((f) => c.get(f)!);
    return bs.every((b) => b.width === bs[0].width && b.height === bs[0].height) ? bs : null;
  };
  // how many of the surface's nine are in for the current edit, null when no
  // map is wanted
  const done = key && leavingPhoto ? 0 : key ? frames.filter((f) => surface.current!.isFresh(f)).length : null;
  // a drag's frames stay open until it ends, though the map may replace them
  const hold = (bs: ImageBitmap[]) => dragCache().hold(bs);
  // all nine large frames rendered with this edit
  const renderedWith = (e: string) => {
    const edits = shared() ? surfaceEdit.current : dragEdit.current;
    return frames.every((f) => edits.get(f) === e);
  };
  return { ready, done, hold, renderedWith };
}

export function LookPad({ x, y, edit, resumeBase, session, mapKey, dragKey = "", viewSize, aspect, visible, disabled, onChange, onShow, onLive,
                          axes = LOOK_AXES }: {
  x: number; y: number;   // the dot, -100..100, y up: look_x and look_y for the Look pad
  axes?: PadAxes;
  edit: () => string;     // editKey of the photo's values now: see there. asked
                          // for when needed: a prop would change with every panel's sliders
  resumeBase: () => void; // asks again for a base render the pad stopped
  session: Session | null;
  mapKey: string;         // lookMapKey: a new one renders the map again
  dragKey?: string;       // a new one renders only a drag's frames again, not the pad's picture
  viewSize: number;       // the long side the photo is shown at: a drag's frames render at it
  aspect: number;         // the photo's width over its height
  visible: boolean;       // the section is open: the map renders only then
  disabled: boolean;
  onChange: (entries: [string, number][], gesture?: number) => void;
  // a drag's blend over the photo, then null once it ends: the photo shows
  // the engine's render again when that is in, or at once when the drag was
  // dropped and so made no edit
  onShow: (paint: PadPaint | null, dropped?: boolean) => void;
  onLive: (at: { x: number; y: number } | null) => void;   // where a blended drag is
}) {
  const pad = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ session: Session | null; pointer: number; gesture: number; last: { x: number; y: number };
                        frames: ImageBitmap[] | null; release?: () => void } | null>(null);
  // where the dot is: the props, or during a blended drag the pointer
  const [held, setHeld] = useState<{ x: number; y: number } | null>(null);
  const pos = useRef({ x, y });
  if (!drag.current?.frames) pos.current = { x, y };
  const dot = useRef({ x, y });
  dot.current = { x, y };
  const editNow = useRef(edit);
  editNow.current = edit;
  const axesNow = useRef(axes);
  axesNow.current = axes;
  const { ready, done, hold, renderedWith } = useLookMap(session, mapKey, dragKey, viewSize, aspect, visible && !disabled, canvas, dot, resumeBase, editNow, axesNow);
  const blend = useRef<{ row: HTMLCanvasElement; raf: number } | null>(null);
  const hand = useRef({ onShow, onLive });
  hand.current = { onShow, onLive };
  // a drag belongs to the photo it began on. another photo, mode or panel
  // drops it: the photo shows the engine's frame again and the dot's place is
  // forgotten, or it would be painted over the next photo and edit that one
  const cancel = () => {
    const d = drag.current;
    if (blend.current?.raf) { cancelAnimationFrame(blend.current.raf); blend.current.raf = 0; }
    drag.current = null;
    d?.release?.();
    if (!d?.frames) return;
    setHeld(null);
    hand.current.onLive(null);
    hand.current.onShow(null, true);
  };
  useLayoutEffect(() => cancel, [session]);
  // the page draws the next photo's pad only some time after the photo is left
  const left = (d: { session: Session | null }) => !!d.session && (d.session.closing || d.session.closed);

  const show = (frames: ImageBitmap[]) => {
    const bl = blend.current ??= { row: document.createElement("canvas"), raf: 0 };
    if (bl.raf) return;
    bl.raf = requestAnimationFrame(() => {
      bl.raf = 0;
      if (drag.current && left(drag.current)) { cancel(); return; }
      onShow(target => drawBlend(target, bl.row, frames, pos.current.x, pos.current.y));
    });
  };
  const snapped = (v: number) => (axes.snap && Math.abs(v) < axes.snap ? 0 : v);
  const set = (nx: number, ny: number, gesture?: number, exact = false) => {
    const ex = Math.round(clampLook(exact ? nx : snapped(nx))), ey = Math.round(clampLook(exact ? ny : snapped(ny)));
    if (ex === pos.current.x && ey === pos.current.y) return;
    pos.current = { x: ex, y: ey };
    const frames = drag.current?.frames;
    // a blended drag: the page shows it, the engine renders where it ends
    if (frames) { setHeld({ x: ex, y: ey }); onLive({ x: ex, y: ey }); show(frames); return; }
    onChange(axes.values(ex, ey), gesture);
  };
  // the pad position under the pointer; right to left, Soft is on the right
  const at = (e: React.PointerEvent) => {
    const el = pad.current!, r = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === "rtl";
    const fx = (e.clientX - r.left) / r.width;
    return { x: ((rtl ? 1 - fx : fx) * 2 - 1) * 100, y: (1 - ((e.clientY - r.top) / r.height) * 2) * 100 };
  };
  const end = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d?.pointer !== e.pointerId) return;
    if (left(d)) { cancel(); return; }
    drag.current = null;
    if (!d.frames) return;
    const { x: ex, y: ey } = pos.current;
    if (blend.current?.raf) { cancelAnimationFrame(blend.current.raf); blend.current.raf = 0; }
    d.release?.();
    setHeld(null);
    onLive(null);
    if (ex !== x || ey !== y) onChange(axes.values(ex, ey), d.gesture);
    onShow(null);
  };
  const shownX = held?.x ?? x, shownY = held?.y ?? y;
  const parts = axes.parts(shownX, shownY);
  const edge = (e: PadEdge, cls: string) => {
    const p = parts.find((q) => q.edge === e);
    return (
      <span className={`look-edge ${cls}${p ? " on" : ""}`} aria-hidden="true">
        {t(axes.edges[e])}{p && <b>{p.amount}</b>}
      </span>
    );
  };
  return (
    <div className={`look-pad-box${disabled ? " disabled" : ""}`} data-look-pad>
      {edge("top", "top")}
      {edge("start", "start")}
      <div ref={pad} className="look-pad" role="slider" tabIndex={disabled ? -1 : 0}
           aria-label={axes.label} aria-valuetext={axes.text(shownX, shownY)}
           aria-disabled={disabled || undefined} title={axes.hint}
           onPointerDown={(e) => {
             if (disabled || e.button !== 0 || drag.current) return;
             e.currentTarget.setPointerCapture(e.pointerId);
             e.currentTarget.focus();
             const p = at(e), gesture = ++nextGesture;
             const frames = renderedWith(edit()) ? ready() : null;
             drag.current = { session, pointer: e.pointerId, gesture, last: p, frames, release: frames ? hold(frames) : undefined };
             // ⌥ held: the dot moves from where it is, a fifth as far
             if (!e.altKey) set(p.x, p.y, gesture);
           }}
           onPointerMove={(e) => {
             const d = drag.current;
             if (disabled || d?.pointer !== e.pointerId) return;
             if (left(d)) { cancel(); return; }
             const p = at(e);
             if (e.altKey) set(pos.current.x + (p.x - d.last.x) * 0.2, pos.current.y + (p.y - d.last.y) * 0.2, d.gesture);
             else set(p.x, p.y, d.gesture);
             d.last = p;
           }}
           onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
           onDoubleClick={() => !disabled && set(0, 0, ++nextGesture, true)}
           onKeyDown={(e) => {
             if (disabled) return;
             const step = e.shiftKey ? 10 : 1;
             const rtl = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
             const move: Record<string, [number, number]> = {
               ArrowLeft: [-step * rtl, 0], ArrowRight: [step * rtl, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
             };
             if (e.code === "Backspace" || e.code === "Delete") {
               e.preventDefault(); e.stopPropagation(); set(0, 0, undefined, true); return;
             }
             const m = move[e.code];
             if (!m) return;
             e.preventDefault();
             e.stopPropagation();
             set(pos.current.x + m[0], pos.current.y + m[1], undefined, true);
           }}>
        <canvas ref={canvas} />
        <svg className="look-guides" viewBox="-100 -100 200 200" preserveAspectRatio="none" aria-hidden="true">
          <line className="look-axis" x1={0} y1={-100} x2={0} y2={100} />
          <line className="look-axis" x1={-100} y1={0} x2={100} y2={0} />
          {(shownX || shownY) ? <line className="look-pull" x1={0} y1={0} x2={shownX} y2={-shownY} /> : null}
        </svg>
        {done !== null && done < 9 && !held && (
          <span className="look-status" role="status">{t("fields.look.preparing", { done, total: 9 })}</span>
        )}
        <span className="look-handle" aria-hidden="true"
              style={{ insetInlineStart: `${(shownX + 100) / 2}%`, top: `${(100 - shownY) / 2}%` }} />
      </div>
      {edge("end", "end")}
      {edge("bottom", "bottom")}
    </div>
  );
}
