// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The culling lightbox's Compare view for an Auto Cull under review (choices in cullLightbox.ts): two panes with
// one zoom and one scroll position, the set's frames in a strip, and the decision buttons. The zoom is the
// lightbox's own (Fit, or a scale where 1 is 100%), so Z, the wheel, a click, the zoom bar and Space + drag work
// as they do on one photo. Each pane loads its preview the way the lightbox loads a photo (the cached preview,
// else a render at the pane's size) and, zoomed in, the photo at full resolution.
import { CullSetStrip } from "./CullSetStrip";
import { ArrowLeft, MoreHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PAN_SLOP, wheelZoom } from "./culling";
import { followB, mapAnchor, NO_OFFSET, scrollCenter, scrollFor, type Pane as Side, type Pt } from "./compareAlign";
import { easeZoom } from "./zoom";
import type { CullChange, CullDecision } from "./commands";
import { badgeOf, BLUR, decisionKey, type Stop } from "./cullModel";
import { paneSize, type CompareView, type Size } from "./cullLightbox";
import { CullDecide, CullOverlay } from "./CullInspector";
import { fetchCachedThumb, fetchThumb, fileKind, type ImageEntry } from "./library";
import { usePane, fitIn } from "./comparePane";
export { comparePreviewSize } from "./comparePane";
import { formatNumber, t } from "./i18n";

// where a zoom change keeps still: a point of the photo (fractions) under a point of the pane (px); null keeps the centre
export type ZoomAnchor = { ix: number; iy: number; sx: number; sy: number } | null;

const STRIP_PX = 192;
// the grid's thumbnail when it has one; else (scrolled away, or replaced since) a small preview loaded here
function StripThumb({ entry, thumbnail, prepare }: { entry: ImageEntry; thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const draw = (b: ImageBitmap) => { cv.width = b.width; cv.height = b.height; cv.getContext("2d")?.drawImage(b, 0, 0); };
    // a bitmap the grid has since closed has no size and draws nothing (WebKit does not throw)
    try { const b = thumbnail(entry.imgid); if (b && b.width > 0 && b.height > 0) { draw(b); return; } } catch { /* load one below */ }
    let stale = false;
    void (async () => {
      try {
        const kind = fileKind(entry.filename);
        const preferSource = !entry.edited && (kind === "RAW" || kind === "JPEG");
        const b = (await fetchCachedThumb(entry, STRIP_PX, preferSource, false, entry.edited))
          ?? (await prepare(entry.imgid), await fetchThumb(entry.imgid, STRIP_PX, entry, false, true, preferSource, false, entry.edited));
        if (!stale) draw(b);
        b.close();
      } catch { /* the frame stays blank; its name is in the title */ }
    })();
    return () => { stale = true; };
  }, [entry.imgid, entry.version, entry.edited]);
  return <canvas ref={ref} aria-hidden="true" />;
}

function Pane({ entry, tag, decision, zoom, anchor, offset, me, lockedAt, onZoom, space, thumbnail, prepare, register, onScroll, onPlaced, outline }: {
  entry: ImageEntry | null; tag: string; decision?: CullDecision;
  // the zoom's anchor (and the pane it was made in), the offset between the panes, which pane this is, and where the
  // right pane belongs when it has no anchor of its own (under the left's centre, moved by the offset)
  zoom: number | null; anchor: React.RefObject<{ a: NonNullable<ZoomAnchor>; from: Side } | null>; offset: React.RefObject<Pt>; me: Side;
  lockedAt?: () => Pt | null; onZoom: (z: number | null, a: ZoomAnchor, fit: number) => void;
  space: { held: boolean; current: React.RefObject<boolean> };
  thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void>;
  register: (el: HTMLDivElement | null, size: () => Size | null) => void; outline: boolean;
  // a scroll the pane did not place itself (a drag, the scrollbar), and whether the drag moves this pane alone
  onScroll: (el: HTMLDivElement, solo: boolean) => void; onPlaced: (el: HTMLDivElement) => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [panning, setPanning] = useState(false);
  const panned = useRef(false);
  const solo = useRef(false);
  useEffect(() => { setSize(null); }, [entry?.imgid]);
  const state = usePane(entry, box, canvas, zoom !== null, thumbnail, prepare,
    (s) => setSize((o) => (o && o.w === s.w && o.h === s.h && o.bw === s.bw ? o : s)));
  // the shown size, then the scroll that keeps the anchor (or the centre) where it was. A zoom eases there as the
  // editor's does (zoom.ts), and so does a zoomed photo whose full-resolution size differs from the one foreseen;
  // another photo, or a better preview at Fit, is shown at once
  const ease = useRef<{ frame: number; w: number; h: number; a: { ix: number; iy: number; sx: number; sy: number } } | null>(null);
  const goal = useRef({ w: 0, h: 0 });
  const last = useRef<{ entry: number | null; zoom: number | null }>({ entry: null, zoom: null });
  useLayoutEffect(() => {
    const el = box.current, cv = canvas.current;
    if (!el || !cv || !size) return;
    const dpr = window.devicePixelRatio || 1;
    const before = cv.getBoundingClientRect(), view = el.getBoundingClientRect();
    const scale = zoom ?? fitIn(el, size);
    const w = (size.w / dpr) * scale, h = (size.h / dpr) * scale;
    goal.current = { w, h };
    const id = entry?.imgid ?? null;
    // this pane's own point: the one the zoom was made at (moved by the offset when it was made in the other pane),
    // else the pane's centre. A photo just shown, or a zoom from Fit, starts where the lock puts it
    const shared = anchor.current, mapped = shared ? (shared.from === me ? shared.a : mapAnchor(shared.a, offset.current, shared.from)) : null;
    const lock = !mapped && zoom !== null && (last.current.entry !== id || last.current.zoom === null) ? lockedAt?.() ?? null : null;
    const a = mapped ?? (lock ? { ix: lock.x, iy: lock.y, sx: el.clientWidth / 2, sy: el.clientHeight / 2 } : before.width && before.height ? {
      ix: Math.max(0, Math.min(1, (view.left + el.clientWidth / 2 - before.left) / before.width)),
      iy: Math.max(0, Math.min(1, (view.top + el.clientHeight / 2 - before.top) / before.height)),
      sx: el.clientWidth / 2, sy: el.clientHeight / 2,
    } : { ix: 0.5, iy: 0.5, sx: el.clientWidth / 2, sy: el.clientHeight / 2 });
    const glide = last.current.entry === id && (last.current.zoom !== zoom || zoom !== null) && before.width > 0 && before.height > 0;
    last.current = { entry: id, zoom };
    const place = (pw: number, ph: number, pa: typeof a) => {
      cv.style.width = pw + "px"; cv.style.height = ph + "px";
      el.scrollLeft = Math.max(0, pw * pa.ix - pa.sx); el.scrollTop = Math.max(0, ph * pa.iy - pa.sy);
      onPlaced(el);
    };
    if (!glide) {
      if (ease.current) cancelAnimationFrame(ease.current.frame);
      ease.current = null;
      place(w, h, a);
      return;
    }
    // already easing: aim it at the new size; a new pointer position becomes the point kept still
    if (ease.current) { if (mapped) ease.current.a = mapped; return; }
    const run = { frame: 0, w: before.width, h: before.height, a };
    ease.current = run;
    const step = () => {
      const g = goal.current;
      run.w = easeZoom(run.w, g.w); run.h = easeZoom(run.h, g.h);
      place(run.w, run.h, run.a);
      if (run.w !== g.w || run.h !== g.h) run.frame = requestAnimationFrame(step);
      else if (ease.current === run) ease.current = null;
    };
    run.frame = requestAnimationFrame(step);
  }, [zoom, size]);
  useEffect(() => () => { if (ease.current) cancelAnimationFrame(ease.current.frame); }, []);
  // a point of the photo under the pointer, for a zoom that keeps it still
  const at = (e: { clientX: number; clientY: number }): ZoomAnchor => {
    const image = canvas.current?.getBoundingClientRect(), view = box.current!.getBoundingClientRect();
    return image && image.width && image.height ? {
      ix: Math.max(0, Math.min(1, (e.clientX - image.left) / image.width)),
      iy: Math.max(0, Math.min(1, (e.clientY - image.top) / image.height)),
      sx: e.clientX - view.left, sy: e.clientY - view.top,
    } : null;
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!sizeRef.current) return;
      e.preventDefault();
      const fit = fitIn(el, sizeRef.current);
      onZoom(wheelZoom(zoom ?? fit, e.deltaY, e.ctrlKey, fit), at(e), fit);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });
  const zoomed = zoom !== null;
  return <figure className="lbc-pane" aria-label={entry ? `${entry.filename} · ${tag}` : tag}>
    <div className="lbc-view" ref={(el) => { box.current = el; register(el, () => sizeRef.current); }} onScroll={(e) => onScroll(e.currentTarget, solo.current)}
         title={t("app.compare.panHint")}
         style={{ cursor: zoomed ? (panning ? "grabbing" : "grab") : "zoom-in" }}
         onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
         onClick={(e) => {
           if (panned.current || space.current.current) { panned.current = false; return; }
           if (e.detail !== 1 || !sizeRef.current) return;
           onZoom(zoomed ? null : 1, at(e), fitIn(box.current, sizeRef.current));
         }}
         onPointerDown={(e) => {
           panned.current = false;
           // a drag pans the zoomed photo (both panes); a press that hardly moves stays a click, which zooms. The middle
           // button pans as Space does; with Shift (and Shift + Space) it pans this pane alone
           if (!zoomed || (e.button !== 0 && e.button !== 1)) return;
           const middle = e.button === 1;
           if (middle) e.preventDefault();
           solo.current = e.shiftKey && (middle || space.current.current);
           const el = e.currentTarget; el.setPointerCapture(e.pointerId);
           const x = e.clientX, y = e.clientY, left = el.scrollLeft, top = el.scrollTop;
           const move = (ev: PointerEvent) => {
             if (!panned.current) {
               if (!middle && !space.current.current && Math.hypot(ev.clientX - x, ev.clientY - y) < PAN_SLOP) return;
               panned.current = true; setPanning(true);
             }
             el.scrollLeft = left + x - ev.clientX; el.scrollTop = top + y - ev.clientY;
             // now, while the drag knows whether it moves this pane alone; the scroll event then finds it done
             onScroll(el, solo.current);
           };
           const end = () => { setPanning(false); solo.current = false; el.removeEventListener("pointermove", move); el.removeEventListener("lostpointercapture", end); };
           el.addEventListener("pointermove", move); el.addEventListener("lostpointercapture", end);
         }}>
      {entry ? <div className="lbc-fill"><div className="lbc-frame"><canvas ref={canvas} /><CullOverlay decision={decision} show={outline} /></div></div>
        : <p className="lbc-empty">{tag}</p>}
      {state === "failed" && <p className="lbc-empty" role="alert">{t("cull.compare.failed")}</p>}
    </div>
  </figure>;
}

export function LightboxCompare({ view, current, subject, decisions, thumbnail, prepare, outline, canPrev, busy, problem, note, actions, onOpenSet, blurStop, rejectAll,
  zoom, onZoom, space, fitRef, zoomBar, nextSet, onOpen, onPrevSet, onMore, onChanges, displayEntry, filePicker }: {
  displayEntry: (entry: ImageEntry) => ImageEntry;
  filePicker: (entry: ImageEntry, className: string) => React.ReactNode;
  view: CompareView<ImageEntry>; current: ImageEntry; subject: ImageEntry | null; decisions: Map<string, CullDecision>;
  thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void>;
  outline: boolean; canPrev: boolean; busy: boolean; problem: string;
  actions: React.ReactNode;
  onOpenSet: (stop: Stop) => void;   // a segment of the set strip
  blurStop: boolean;                  // this is the review's last stop, the Blurry photos
  rejectAll: React.ReactNode;         // the stop's Reject all blurry
  note: string;               // what the last action did (the review's toast is drawn under the lightbox)
  zoom: number | null; onZoom: (z: number | null) => void;    // the lightbox's zoom: null is Fit, 1 is 100%
  space: { held: boolean; current: React.RefObject<boolean> }; // Space held: a drag pans
  fitRef: React.RefObject<() => number>;                       // filled here: the Fit scale, for the zoom bar
  zoomBar: React.ReactNode;
  nextSet: React.ReactNode;
  onOpen: (id: number) => void; onPrevSet: () => void;
  // every other operation of the review (cullActions.ts) at a point, for a frame of the strip or the right-hand photo
  onMore: (at: { x: number; y: number; opener: HTMLElement | null }, id?: number) => void;
  onChanges: (changes: CullChange[]) => void;
}) {
  const panes = useRef<(HTMLDivElement | null)[]>([null, null]);
  const sizes = useRef<(() => Size | null)[]>([() => null, () => null]);
  const anchor = useRef<{ a: NonNullable<ZoomAnchor>; from: Side } | null>(null);
  // where B's centre sits from A's, as fractions of the photos: kept by locked pans and zooms, changed by a pan of one
  // pane (Shift + middle button, or Shift + Space), cleared when either photo changes
  const offset = useRef<Pt>(NO_OFFSET);
  const pair = `${view.left.imgid}:${view.right?.imgid ?? ""}`;
  useLayoutEffect(() => { offset.current = NO_OFFSET; }, [pair]);
  // Fit is the left pane's: both panes show the same zoom, and the left is the one compared against
  fitRef.current = () => fitIn(panes.current[0], sizes.current[0]());
  // the anchor is for this one change; the next (Z, the zoom bar) keeps the centre
  useLayoutEffect(() => { anchor.current = null; }, [zoom]);
  // a zoom that comes back to Fit (or under it) is Fit
  const zoomTo = (z: number | null, a: ZoomAnchor, fit: number, from: Side) => {
    anchor.current = a ? { a, from } : null; onZoom(z === null || z <= fit * 1.001 ? null : z);
  };
  const d = (i: ImageEntry | null) => i ? decisions.get(decisionKey(i.path, i.version)) : undefined;
  // a pane's position is the point of its photo at its centre; the scroll a pane was last given is remembered, so
  // a scroll event that only reports it is not taken for the user's
  const placed = useRef(new Map<HTMLElement, { left: number; top: number }>());
  const markPlaced = (el: HTMLElement) => placed.current.set(el, { left: el.scrollLeft, top: el.scrollTop });
  const centerOf = (el: HTMLElement): Pt => {
    const r = el.querySelector("canvas")?.getBoundingClientRect();
    return r ? { x: scrollCenter(el.scrollLeft, el.clientWidth, r.width), y: scrollCenter(el.scrollTop, el.clientHeight, r.height) } : { x: 0.5, y: 0.5 };
  };
  const sync = (from: HTMLDivElement, solo: boolean) => {
    const was = placed.current.get(from);
    if (was && Math.abs(was.left - from.scrollLeft) < 1 && Math.abs(was.top - from.scrollTop) < 1) return;
    markPlaced(from);
    const i = panes.current.indexOf(from), to = panes.current[1 - i];
    if (i < 0 || !to) return;
    const mine = centerOf(from), theirs = centerOf(to);
    const a = i === 0 ? mine : theirs, b = i === 0 ? theirs : mine;
    // one pane moved alone: the offset takes the difference. Otherwise the other pane keeps it
    if (solo) { offset.current = { x: b.x - a.x, y: b.y - a.y }; return; }
    const o = offset.current, sign = i === 0 ? 1 : -1;
    const r = to.querySelector("canvas")?.getBoundingClientRect();
    if (!r) return;
    to.scrollLeft = scrollFor(mine.x + sign * o.x, to.clientWidth, r.width);
    to.scrollTop = scrollFor(mine.y + sign * o.y, to.clientHeight, r.height);
    markPlaced(to);
  };
  const rightTag = view.tag === "reject" ? t("cull.lightbox.suggestedReject", { at: formatNumber(view.at), total: formatNumber(view.total) })
    : view.tag === "keep" ? t("cull.lightbox.keep") : view.tag === "nearest" ? t("cull.lightbox.nearestKept") : t("cull.lightbox.noRight");
  const leftTag = view.kind === "set" ? t("cull.lightbox.bestOfSet") : t("cull.lightbox.softReject");
  const sd = d(subject);
  const isSet = view.kind === "set";
  const left = displayEntry(view.left);
  const right = view.right && displayEntry(view.right);
  return <div className="lbc">
    <div className="lbc-header">
      {filePicker(view.left, "lbc-name")}
      <div className="lbc-header-end">
        {view.right && filePicker(view.right, "lbc-name")}
        {actions}
      </div>
    </div>
    <div className="lbc-panes">
      <Pane entry={left} tag={leftTag} decision={d(view.left)} zoom={zoom} anchor={anchor} offset={offset} me="a"
            onZoom={(z, a, fit) => zoomTo(z, a, fit, "a")} onPlaced={markPlaced} space={space} thumbnail={thumbnail} prepare={prepare} register={(el, size) => { panes.current[0] = el; sizes.current[0] = size; }}
            onScroll={sync} outline={!isSet && outline && left === view.left} />
      <Pane entry={right} tag={rightTag} decision={d(view.right)}
            zoom={zoom} anchor={anchor} offset={offset} me="b" onPlaced={markPlaced}
            lockedAt={() => panes.current[0] ? followB(centerOf(panes.current[0]), offset.current) : null}
            onZoom={(z, a, fit) => zoomTo(z, a, fit, "b")} space={space} thumbnail={thumbnail} prepare={prepare}
            register={(el, size) => { panes.current[1] = el; sizes.current[1] = size; }} onScroll={sync} outline={false} />
    </div>
    <div className="lbc-pane-decisions">
      {([["left", view.left], ["right", view.right]] as const).map(([side, entry]) => {
        if (!entry) return null;
        const decision = d(entry);
        return <div className="lbc-pane-controls" key={side}>
          <CullDecide image={entry} onChanges={onChanges} />
          {decision && <span className="lbc-meta">{t("cull.compare.crispness", { n: formatNumber(Math.round(decision.reading.crispness ?? 0)) })}</span>}
        </div>;
      })}
    </div>
    <div className="lbc-strip" role="list" aria-label={t("cull.lightbox.strip")}>
      {view.strip.map((i) => {
        const x = d(i);
        const badge = x ? badgeOf(x) : "keep";
        const on = i.imgid === (subject?.imgid ?? current.imgid);
        return <button key={i.imgid} type="button" role="listitem" className={`lbc-frame-btn${on ? " on" : ""}`} aria-current={on ? "true" : undefined}
                       title={i.filename} onClick={() => onOpen(i.imgid)}
                       onContextMenu={(e) => { e.preventDefault(); onMore({ x: e.clientX, y: e.clientY, opener: e.currentTarget }, i.imgid); }}>
          <StripThumb entry={i} thumbnail={thumbnail} prepare={prepare} />
          <span className={`lbc-badge ${badge}`}>{t(`cull.badge.${badge}`)}</span>
        </button>;
      })}
    </div>
    {problem && <p role="alert" className="lbc-problem">{problem}</p>}
    <div className="lbc-actions">
      <div className="lbc-nav">
        {(isSet || blurStop) && <button type="button" className="culling-set-button" disabled={!canPrev} title={t("cull.lightbox.prevSetHint")}
          onClick={onPrevSet}><ArrowLeft className="culling-set-arrow" size={15} aria-hidden="true" />{t("cull.lightbox.prevSet")}</button>}
        <button type="button" className="btn lbc-more" aria-label={t("cull.viewer.more")} aria-haspopup="menu" aria-keyshortcuts="/" disabled={!sd || busy} title={t("cull.lightbox.moreHint")}
                onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onMore({ x: r.left, y: r.top - 8, opener: e.currentTarget }); }}>
          <MoreHorizontal size={16} aria-hidden="true" /></button>
        {blurStop && rejectAll}
      </div>
      <span className="sr-only" role="status">{note}</span>
      {zoomBar}
      <div className="lbc-review">
        <CullSetStrip current={blurStop ? BLUR : isSet ? d(view.left)?.group ?? null : null} onOpen={onOpenSet} />
        {nextSet}
      </div>
    </div>
  </div>;
}
