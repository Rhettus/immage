// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Look pad (Basic > Look): a 3:2 pad whose surface is a live map, the
// photo with each ninth of it as that part of the pad makes it; up Bright, down Dark,
// right Crisp, left Soft. the dot is look_x and look_y, two mapped controls
// (manifest.ts) whose share renders in the pad's own instances, so the
// user's sliders keep their values. lookPadModel.ts holds the mapping
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PreviewCache } from "./Presets";
import type { Session } from "./session";
import type { Values } from "./manifest";
import { blendAt, clampLook, gridKey, gridLook, lookParts, LOOK_X, LOOK_Y, MAP_GRID, mapOrder } from "./lookPadModel";
import { t } from "./i18n";

let nextGesture = 0;

// the words for the pad's position: "Bright 62 · Crisp 30", or Neutral
export const lookText = (x: number, y: number) => {
  const parts = lookParts(x, y).map((p) => t(`fields.look.${p.side}Amount`, { amount: p.amount }));
  return parts.length ? parts.join(" · ") : t("fields.look.neutral");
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

// everything that changes the map but the pad's own position: every
// other value (all panels'), masks, spots, Advanced instances, Custom HSL,
// the look and the photo
export function lookMapKey(s: Session, values: Values): string {
  let rest = "";
  for (const id in values) if (id !== LOOK_X && id !== LOOK_Y) rest += `${id}=${values[id]},`;
  return `${s.imgid}|${idOf(s.masks)}|${idOf(s.spots)}|${idOf(s.instances)}|${idOf(s.customHsl)}`
    + `|${s.look ?? ""}|${s.lookAmount}|${rest}`;
}

// the photo at pad position (x, y), blended from the four nearest frames
// of the grid on the canvas's own compositor: a then b at fx makes the top
// row, c then d the bottom one, and the bottom row over the top at fy
function drawBlend(out: HTMLCanvasElement, row: HTMLCanvasElement, frames: ImageBitmap[], x: number, y: number) {
  const { i, j, fx, fy } = blendAt(x, y);
  const { width: w, height: h } = frames[0];
  for (const c of [out, row]) if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const pair = (g: CanvasRenderingContext2D, a: ImageBitmap, b: ImageBitmap) => {
    g.globalAlpha = 1;
    g.drawImage(a, 0, 0);
    if (fx > 0.002) { g.globalAlpha = fx; g.drawImage(b, 0, 0); }
  };
  const g = out.getContext("2d")!, r = row.getContext("2d")!;
  pair(g, frames[j * 3 + i], frames[j * 3 + i + 1]);
  if (fy > 0.002) {
    pair(r, frames[(j + 1) * 3 + i], frames[(j + 1) * 3 + i + 1]);
    g.globalAlpha = fy;
    g.drawImage(row, 0, 0);
  }
  g.globalAlpha = 1;
}

// the live map: the 3 x 3 renders of the edit with the pad elsewhere, at
// the size the photo is shown, on the engine while it is otherwise idle
// (PreviewCache: one render at a time, each waiting for the session to be
// idle, so it yields to every edit, drag, hover preview and render); only
// while the section is open and the window is visible. it draws the pad's
// surface, and once all nine are in, a drag shows on the photo at once
function useLookMap(session: Session | null, mapKey: string, size: number, visible: boolean,
                    canvas: React.RefObject<HTMLCanvasElement | null>) {
  const live = useRef(session);
  live.current = session;
  const [tick, setTick] = useState(0);
  const cache = useRef<PreviewCache | null>(null);
  cache.current ??= new PreviewCache(
    // not in the Before view or a peek: the engine renders those settings then
    () => !!live.current?.idle && !live.current.comparing && document.visibilityState === "visible",
    () => setTick((n) => n + 1));
  const key = visible && session && size ? `${size}|${mapKey}` : "";
  const photo = session?.imgid ?? null;
  // a new photo starts a new map
  useEffect(() => { cache.current!.clear(); setTick((n) => n + 1); }, [photo]);
  useEffect(() => {
    const c = cache.current!;
    if (!key || !session) { c.clear(); return; }
    c.invalidate();
    // once editing pauses: a slider drag changes the key every frame
    const timer = window.setTimeout(() => c.request(mapOrder().map(([i, j]) => ({
      key: gridKey(i, j),
      run: () => session.preview(size, { [LOOK_X]: gridLook(i, j).x, [LOOK_Y]: gridLook(i, j).y }),
    }))), 600);
    return () => window.clearTimeout(timer);
  }, [key, session, size]);
  useEffect(() => () => cache.current!.clear(), []);
  // the pad's surface: one photo across the whole pad, each ninth of it
  // from the frame of that part of the pad (top left Bright and Soft,
  // bottom right Dark and Crisp), at the screen's own pixels, with faint
  // lines between the parts. a part whose frame is not in yet shows the
  // center frame's; one of another size (a crop since) is not part of this map
  useLayoutEffect(() => {
    const el = canvas.current, c = cache.current!;
    if (!el) return;
    const center = c.get(gridKey(1, 1));
    const box = el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(box.width * dpr)), h = Math.max(1, Math.round(box.height * dpr));
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
    const g = el.getContext("2d")!;
    g.clearRect(0, 0, w, h);
    if (!center) return;
    const rtl = getComputedStyle(el).direction === "rtl";
    // the part of the photo that covers the pad
    const k = Math.max(w / center.width, h / center.height);
    const sw = w / k, sh = h / k, sx = (center.width - sw) / 2, sy = (center.height - sh) / 2;
    g.imageSmoothingQuality = "high";
    for (let row = 0; row < MAP_GRID; row++) for (let col = 0; col < MAP_GRID; col++) {
      // right to left, Soft is on the right; the photo is not mirrored
      const i = rtl ? MAP_GRID - 1 - col : col;
      const b = c.get(gridKey(i, row));
      const frame = b && b.width === center.width && b.height === center.height ? b : center;
      const x0 = Math.round((col * w) / MAP_GRID), x1 = Math.round(((col + 1) * w) / MAP_GRID);
      const y0 = Math.round((row * h) / MAP_GRID), y1 = Math.round(((row + 1) * h) / MAP_GRID);
      g.drawImage(frame, sx + x0 / k, sy + y0 / k, (x1 - x0) / k, (y1 - y0) / k, x0, y0, x1 - x0, y1 - y0);
    }
    // fainter than the center lines drawn over it
    g.strokeStyle = "rgba(255, 255, 255, 0.2)";
    g.lineWidth = Math.max(1, Math.round(dpr));
    g.beginPath();
    for (let n = 1; n < MAP_GRID; n++) {
      const x = Math.round((n * w) / MAP_GRID) + 0.5, y = Math.round((n * h) / MAP_GRID) + 0.5;
      g.moveTo(x, 0); g.lineTo(x, h); g.moveTo(0, y); g.lineTo(w, y);
    }
    g.stroke();
  }, [tick, canvas]);
  const frames = Array.from({ length: 9 }, (_, n) => gridKey(n % 3, Math.floor(n / 3)));
  // the nine frames of the current edit, when all are in
  const ready = (): ImageBitmap[] | null => {
    const c = cache.current!;
    if (!key) return null;
    if (!frames.every((f) => c.isFresh(f))) return null;
    const bs = frames.map((f) => c.get(f)!);
    return bs.every((b) => b.width === bs[0].width && b.height === bs[0].height) ? bs : null;
  };
  // how many of the nine are in for the current edit, null when no map is wanted
  const done = key ? frames.filter((f) => cache.current!.isFresh(f)).length : null;
  // a drag's frames stay open until it ends, though the map may replace them
  const hold = (bs: ImageBitmap[]) => cache.current!.hold(bs);
  return { ready, done, hold };
}

export function LookPad({ x, y, session, mapKey, viewSize, visible, disabled, onChange, onShow, onLive }: {
  x: number; y: number;   // look_x, look_y: -100..100
  session: Session | null;
  mapKey: string;         // lookMapKey: a new one renders the map again
  viewSize: number;       // the long side the photo is shown at: the map's frames render at it
  visible: boolean;       // the section is open: the map renders only then
  disabled: boolean;
  onChange: (entries: [string, number][], gesture?: number) => void;
  // a drag's blend over the photo, then null once it ends: the photo shows
  // the engine's render again when that is in
  onShow: (frame: HTMLCanvasElement | null) => void;
  onLive: (at: { x: number; y: number } | null) => void;   // where a blended drag is
}) {
  const pad = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ pointer: number; gesture: number; last: { x: number; y: number };
                        frames: ImageBitmap[] | null; release?: () => void } | null>(null);
  // where the dot is: the props, or during a blended drag the pointer
  const [held, setHeld] = useState<{ x: number; y: number } | null>(null);
  const pos = useRef({ x, y });
  if (!drag.current?.frames) pos.current = { x, y };
  const { ready, done, hold } = useLookMap(session, mapKey, viewSize, visible && !disabled, canvas);
  const blend = useRef<{ out: HTMLCanvasElement; row: HTMLCanvasElement; raf: number } | null>(null);
  const hand = useRef({ onShow, onLive });
  hand.current = { onShow, onLive };
  // gone during a blended drag (another photo, mode or panel): the photo
  // shows the engine's frame again and the dot's place is dropped, as the
  // session may be another photo's by now
  useEffect(() => () => {
    if (blend.current?.raf) cancelAnimationFrame(blend.current.raf);
    if (drag.current?.frames) { hand.current.onLive(null); hand.current.onShow(null); }
    drag.current?.release?.();
    drag.current = null;
  }, []);

  const show = (frames: ImageBitmap[]) => {
    const bl = blend.current ??= { out: document.createElement("canvas"), row: document.createElement("canvas"), raf: 0 };
    if (bl.raf) return;
    bl.raf = requestAnimationFrame(() => {
      bl.raf = 0;
      drawBlend(bl.out, bl.row, frames, pos.current.x, pos.current.y);
      onShow(bl.out);
    });
  };
  const set = (nx: number, ny: number, gesture?: number) => {
    const ex = Math.round(clampLook(nx)), ey = Math.round(clampLook(ny));
    if (ex === pos.current.x && ey === pos.current.y) return;
    pos.current = { x: ex, y: ey };
    const frames = drag.current?.frames;
    // a blended drag: the page shows it, the engine renders where it ends
    if (frames) { setHeld({ x: ex, y: ey }); onLive({ x: ex, y: ey }); show(frames); return; }
    onChange([[LOOK_X, ex], [LOOK_Y, ey]], gesture);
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
    drag.current = null;
    if (!d.frames) return;
    const { x: ex, y: ey } = pos.current;
    if (blend.current?.raf) { cancelAnimationFrame(blend.current.raf); blend.current.raf = 0; }
    d.release?.();
    setHeld(null);
    onLive(null);
    if (ex !== x || ey !== y) onChange([[LOOK_X, ex], [LOOK_Y, ey]], d.gesture);
    onShow(null);
  };
  const shownX = held?.x ?? x, shownY = held?.y ?? y;
  const parts = lookParts(shownX, shownY);
  const side = (s: string) => parts.find((p) => p.side === s);
  const edge = (s: "bright" | "dark" | "soft" | "crisp", cls: string) => {
    const p = side(s);
    return (
      <span className={`look-edge ${cls}${p ? " on" : ""}`} aria-hidden="true">
        {t(`fields.look.${s}`)}{p && <b>{p.amount}</b>}
      </span>
    );
  };
  return (
    <div className={`look-pad-box${disabled ? " disabled" : ""}`} data-look-pad>
      {edge("bright", "top")}
      {edge("soft", "start")}
      <div ref={pad} className="look-pad" role="slider" tabIndex={disabled ? -1 : 0}
           aria-label={t("fields.look.padLabel")} aria-valuetext={lookText(shownX, shownY)}
           aria-disabled={disabled || undefined} title={t("fields.look.padHint")}
           onPointerDown={(e) => {
             if (disabled || e.button !== 0 || drag.current) return;
             e.currentTarget.setPointerCapture(e.pointerId);
             e.currentTarget.focus();
             const p = at(e), gesture = ++nextGesture;
             const frames = ready();
             drag.current = { pointer: e.pointerId, gesture, last: p, frames, release: frames ? hold(frames) : undefined };
             // ⌥ held: the dot moves from where it is, a fifth as far
             if (!e.altKey) set(p.x, p.y, gesture);
           }}
           onPointerMove={(e) => {
             const d = drag.current;
             if (disabled || d?.pointer !== e.pointerId) return;
             const p = at(e);
             if (e.altKey) set(pos.current.x + (p.x - d.last.x) * 0.2, pos.current.y + (p.y - d.last.y) * 0.2, d.gesture);
             else set(p.x, p.y, d.gesture);
             d.last = p;
           }}
           onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
           onDoubleClick={() => !disabled && set(0, 0, ++nextGesture)}
           onKeyDown={(e) => {
             if (disabled) return;
             const step = e.shiftKey ? 10 : 1;
             const rtl = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
             const move: Record<string, [number, number]> = {
               ArrowLeft: [-step * rtl, 0], ArrowRight: [step * rtl, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
             };
             if (e.code === "Backspace" || e.code === "Delete") {
               e.preventDefault(); e.stopPropagation(); set(0, 0); return;
             }
             const m = move[e.code];
             if (!m) return;
             e.preventDefault();
             e.stopPropagation();
             set(pos.current.x + m[0], pos.current.y + m[1]);
           }}>
        <canvas ref={canvas} />
        <svg className="look-guides" viewBox="-100 -100 200 200" preserveAspectRatio="none" aria-hidden="true">
          <line className="look-axis" x1={0} y1={-100} x2={0} y2={100} />
          <line className="look-axis" x1={-100} y1={0} x2={100} y2={0} />
          {(shownX || shownY) ? <line className="look-pull" x1={0} y1={0} x2={shownX} y2={-shownY} /> : null}
        </svg>
        {/* until the nine are in, a drag waits for the engine at each move */}
        {done !== null && done < 9 && !held && (
          <span className="look-status" role="status">{t("fields.look.preparing", { done, total: 9 })}</span>
        )}
        <span className="look-handle" aria-hidden="true"
              style={{ insetInlineStart: `${(shownX + 100) / 2}%`, top: `${(100 - shownY) / 2}%` }} />
      </div>
      {edge("crisp", "end")}
      {edge("dark", "bottom")}
    </div>
  );
}
