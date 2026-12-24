// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The culling lightbox's Compare view for an Auto Cull under review (choices in cullLightbox.ts): 2 to 6 panes with
// one zoom and one scroll position, the set's frames in a strip, and the decision buttons. The zoom is the
// lightbox's own (Fit, or a scale where 1 is 100%), so Z, the wheel, a click, the zoom bar and Space + drag work
// as they do on one photo. Each pane loads its preview the way the lightbox loads a photo (the cached preview,
// else a render at the pane's size) and, zoomed in, the photo at full resolution.
import { CullSetStrip } from "./CullSetStrip";
import { ArrowLeft, MoreHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PAN_SLOP, wheelZoom } from "./culling";
import { computeOffsetsFromCenters, followOffset, mapAnchorBetween, NO_OFFSET, scrollCenter, scrollFor, updateSoloOffset, type Pt } from "./compareAlign";
import { easeZoom } from "./zoom";
import type { CullChange, CullDecision } from "./commands";
import { badgeOf, BLUR, decisionKey, inBlurStop, type Stop } from "./cullModel";
import { useSetNumber } from "./cullStore";
import { compareGrid, paneSize, type CompareView, type Size } from "./cullLightbox";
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

function Pane({ entry, tag, decision, active, onActivate, zoom, anchor, offsets, me, lockedAt, onZoom, space, thumbnail, prepare, register, onScroll, onPlaced, outline, header, controls }: {
  entry: ImageEntry; tag: string; decision?: CullDecision; active: boolean; onActivate: () => void;
  // the zoom's anchor (and the pane index it was made in), the per-pane offsets relative to pane 0, this pane's
  // index, and where this pane belongs when it has no anchor of its own (under pane 0's centre, moved by its offset)
  zoom: number | null; anchor: React.RefObject<{ a: NonNullable<ZoomAnchor>; from: number } | null>; offsets: React.RefObject<Pt[]>; me: number;
  lockedAt?: () => Pt | null; onZoom: (z: number | null, a: ZoomAnchor, fit: number) => void;
  space: { held: boolean; current: React.RefObject<boolean> };
  thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void>;
  register: (el: HTMLDivElement | null, size: () => Size | null) => void; outline: boolean;
  // a scroll the pane did not place itself (a drag, the scrollbar), and whether the drag moves this pane alone
  onScroll: (el: HTMLDivElement, solo: boolean) => void; onPlaced: (el: HTMLDivElement) => void;
  header: React.ReactNode; controls: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const [boxTick, setBoxTick] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let prevW = el.clientWidth, prevH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== prevW || el.clientHeight !== prevH) {
        prevW = el.clientWidth; prevH = el.clientHeight;
        setBoxTick((n) => n + 1);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [panning, setPanning] = useState(false);
  const panned = useRef(false);
  const solo = useRef(false);
  useEffect(() => { setSize(null); }, [entry.imgid]);
  const state = usePane(entry, box, canvas, zoom !== null, thumbnail, prepare,
    (s) => setSize((o) => (o && o.w === s.w && o.h === s.h && o.bw === s.bw ? o : s)));
  // the shown size, then the scroll that keeps the anchor (or the centre) where it was. A zoom eases there as the
  // editor's does (zoom.ts), and so does a zoomed photo whose full-resolution size differs from the one foreseen;
  // another photo, or a better preview at Fit, is shown at once
  const ease = useRef<{ frame: number; w: number; h: number; a: { ix: number; iy: number; sx: number; sy: number } } | null>(null);
  const goal = useRef({ w: 0, h: 0 });
  const last = useRef<{ entry: number | null; zoom: number | null; boxTick: number }>({ entry: null, zoom: null, boxTick: 0 });
  useLayoutEffect(() => {
    const el = box.current, cv = canvas.current;
    if (!el || !cv || !size) return;
    const dpr = window.devicePixelRatio || 1;
    const before = cv.getBoundingClientRect(), view = el.getBoundingClientRect();
    const scale = zoom ?? fitIn(el, size);
    const w = (size.w / dpr) * scale, h = (size.h / dpr) * scale;
    goal.current = { w, h };
    const id = entry.imgid;
    // this pane's own point: the one the zoom was made at (moved by the offset difference when made in another pane),
    // else the pane's centre. A photo just shown, or a zoom from Fit, starts where the lock puts it
    const shared = anchor.current;
    const mapped = shared
      ? (shared.from === me
          ? shared.a
          : mapAnchorBetween(shared.a, offsets.current[shared.from] ?? NO_OFFSET, offsets.current[me] ?? NO_OFFSET))
      : null;
    const lock = !mapped && zoom !== null && (last.current.entry !== id || last.current.zoom === null) ? lockedAt?.() ?? null : null;
    const a = mapped ?? (lock ? { ix: lock.x, iy: lock.y, sx: el.clientWidth / 2, sy: el.clientHeight / 2 } : before.width && before.height ? {
      ix: Math.max(0, Math.min(1, (view.left + el.clientWidth / 2 - before.left) / before.width)),
      iy: Math.max(0, Math.min(1, (view.top + el.clientHeight / 2 - before.top) / before.height)),
      sx: el.clientWidth / 2, sy: el.clientHeight / 2,
    } : { ix: 0.5, iy: 0.5, sx: el.clientWidth / 2, sy: el.clientHeight / 2 });
    const glide = last.current.entry === id && (last.current.zoom !== zoom || zoom !== null) && before.width > 0 && before.height > 0 && last.current.boxTick === boxTick;
    last.current = { entry: id, zoom, boxTick };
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
  }, [zoom, size, boxTick]);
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
  return <figure className={`lbc-pane${active ? " active" : ""}`} aria-current={active ? "true" : undefined} aria-label={`${entry.filename} · ${tag}`}>
    <div className="lbc-pane-head" onClick={(e) => { if (!active && !(e.target as HTMLElement).closest("select,button,input")) onActivate(); }}>
      {header}
    </div>
    <div className="lbc-view" ref={(el) => { box.current = el; register(el, () => sizeRef.current); }} onScroll={(e) => onScroll(e.currentTarget, solo.current)}
         title={t("app.compare.panHint")}
         style={{ cursor: zoomed ? (panning ? "grabbing" : "grab") : active ? "zoom-in" : "pointer" }}
         onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
         onClick={(e) => {
           if (panned.current || space.current.current) { panned.current = false; return; }
           if (e.detail !== 1) return;
           if (!active) { onActivate(); return; }
           if (!sizeRef.current) return;
           onZoom(zoomed ? null : 1, at(e), fitIn(box.current, sizeRef.current));
         }}
         onPointerDown={(e) => {
           panned.current = false;
           // a left-drag (or Space + drag) pans all zoomed panes together; a press that hardly moves stays a click,
           // which zooms or activates. Middle-drag (or Shift + Space + drag) pans this pane alone
           if (!zoomed || (e.button !== 0 && e.button !== 1)) return;
           const middle = e.button === 1;
           if (middle) e.preventDefault();
           solo.current = middle || (e.shiftKey && space.current.current);
           const el = e.currentTarget; el.setPointerCapture(e.pointerId);
           const x = e.clientX, y = e.clientY, left = el.scrollLeft, top = el.scrollTop;
           const end = () => {
             setPanning(false);
             solo.current = false;
             el.removeEventListener("pointermove", move);
             el.removeEventListener("pointerup", end);
             el.removeEventListener("pointercancel", end);
             el.removeEventListener("lostpointercapture", end);
             if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
           };
           const move = (ev: PointerEvent) => {
             if (ev.pointerType === "mouse" && ev.buttons === 0) { end(); return; }
             if (!panned.current) {
               if (!middle && !space.current.current && Math.hypot(ev.clientX - x, ev.clientY - y) < PAN_SLOP) return;
               panned.current = true; setPanning(true);
             }
             el.scrollLeft = left + x - ev.clientX; el.scrollTop = top + y - ev.clientY;
             // now, while the drag knows whether it moves this pane alone; the scroll event then finds it done
             onScroll(el, solo.current);
           };
           el.addEventListener("pointermove", move);
           el.addEventListener("pointerup", end);
           el.addEventListener("pointercancel", end);
           el.addEventListener("lostpointercapture", end);
         }}>
      <div className="lbc-fill"><div className="lbc-frame"><canvas ref={canvas} /><CullOverlay decision={decision} show={outline} /></div></div>
      {state === "failed" && <p className="lbc-empty" role="alert">{t("cull.compare.failed")}</p>}
    </div>
    <div className="lbc-pane-controls">{controls}</div>
  </figure>;
}

function paneTag(view: CompareView<ImageEntry>, entry: ImageEntry, decision: CullDecision | undefined, idx: number): string {
  if (view.kind === "set") {
    if (idx === 0 && decision?.status !== "reject") return decision?.best ? t("cull.lightbox.bestOfSet") : t("cull.lightbox.keep");
    if (decision?.status === "reject") {
      const rejAt = view.rejects.findIndex((r) => r.imgid === entry.imgid);
      if (rejAt >= 0) return t("cull.lightbox.suggestedReject", { at: formatNumber(rejAt + 1), total: formatNumber(view.total) });
    }
    return t("cull.lightbox.keep");
  }
  return view.strip.some((s) => s.imgid === entry.imgid) ? t("cull.lightbox.softReject") : t("cull.lightbox.nearestKept");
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
  // every other operation of the review (cullActions.ts) at a point, for a frame of the strip or the active photo
  onMore: (at: { x: number; y: number; opener: HTMLElement | null }, id?: number) => void;
  onChanges: (changes: CullChange[]) => void;
}) {
  const panes = useRef<(HTMLDivElement | null)[]>([]);
  const sizes = useRef<(() => Size | null)[]>([]);
  panes.current.length = view.panes.length;
  sizes.current.length = view.panes.length;
  const anchor = useRef<{ a: NonNullable<ZoomAnchor>; from: number } | null>(null);
  // each pane's centre offset relative to pane 0, kept by locked pans and zooms, changed by solo pan, cleared when
  // the displayed panes change
  const offsets = useRef<Pt[]>(view.panes.map(() => NO_OFFSET));
  const paneKey = view.panes.map((p) => p.imgid).join(":");
  useLayoutEffect(() => { offsets.current = view.panes.map(() => NO_OFFSET); }, [paneKey]);
  const activeId = subject?.imgid ?? current.imgid;
  const activeIndex = Math.max(0, view.panes.findIndex((p) => p.imgid === activeId));
  // Fit is the active pane's (falling back to pane 0)
  fitRef.current = () => fitIn(panes.current[activeIndex] ?? panes.current[0] ?? null, (sizes.current[activeIndex] ?? sizes.current[0])?.() ?? null);
  // the anchor is for this one change; the next (Z, the zoom bar) keeps the centre
  useLayoutEffect(() => { anchor.current = null; }, [zoom]);
  // a zoom that comes back to Fit (or under it) is Fit
  const zoomTo = (z: number | null, a: ZoomAnchor, fit: number, from: number) => {
    anchor.current = a ? { a, from } : null; onZoom(z === null || z <= fit * 1.001 ? null : z);
  };
  const d = (i: ImageEntry | null) => i ? decisions.get(decisionKey(i.path, i.version)) : undefined;
  // a pane's position is the point of its photo at its centre; the scroll a pane was last given is remembered, so
  // a scroll event that only reports it is not taken for the user's
  const placed = useRef(new Map<HTMLElement, { left: number; top: number; center: Pt }>());
  const centerOf = (el: HTMLElement): Pt => {
    const r = el.querySelector("canvas")?.getBoundingClientRect();
    return r ? { x: scrollCenter(el.scrollLeft, el.clientWidth, r.width), y: scrollCenter(el.scrollTop, el.clientHeight, r.height) } : { x: 0.5, y: 0.5 };
  };
  const markPlaced = (el: HTMLElement) => placed.current.set(el, { left: el.scrollLeft, top: el.scrollTop, center: centerOf(el) });
  const sync = (from: HTMLDivElement, solo: boolean) => {
    const was = placed.current.get(from);
    if (was && Math.abs(was.left - from.scrollLeft) < 1 && Math.abs(was.top - from.scrollTop) < 1) return;
    const prevCenter = was?.center;
    const mine = centerOf(from);
    markPlaced(from);
    const i = panes.current.indexOf(from);
    if (i < 0) return;
    // one pane moved alone: update its offset relative to pane 0. Otherwise all other panes follow it
    if (solo) {
      offsets.current = prevCenter
        ? updateSoloOffset(offsets.current, i, prevCenter, mine)
        : computeOffsetsFromCenters(panes.current.slice(0, view.panes.length).map((p) => (p ? centerOf(p) : { x: 0.5, y: 0.5 })));
      return;
    }
    const fromOff = offsets.current[i] ?? NO_OFFSET;
    for (let j = 0; j < view.panes.length; j++) {
      if (j === i) continue;
      const to = panes.current[j];
      if (!to) continue;
      const r = to.querySelector("canvas")?.getBoundingClientRect();
      if (!r) continue;
      const target = followOffset(mine, fromOff, offsets.current[j] ?? NO_OFFSET);
      to.scrollLeft = scrollFor(target.x, to.clientWidth, r.width);
      to.scrollTop = scrollFor(target.y, to.clientHeight, r.height);
      markPlaced(to);
    }
  };
  const sd = d(subject);
  const isSet = view.kind === "set";
  const setNo = useSetNumber(d(view.left)?.group);
  const activeAt = Math.max(1, view.strip.findIndex((i) => i.imgid === activeId) + 1);
  const activeEntry = view.panes[activeIndex] ?? view.left;
  const headerLabel = isSet
    ? t("cull.group.lightboxCount", { n: formatNumber(setNo ?? d(view.left)?.group ?? 0), at: formatNumber(activeAt), total: formatNumber(view.strip.length) })
    : t("cull.lightbox.blurCount", { at: formatNumber(activeAt), total: formatNumber(view.strip.length) });
  const grid = compareGrid(view.panes.length);
  return <div className="lbc">
    <div className="lbc-header">
      <div className="lbc-header-info">
        <span className="culling-photo-count">{headerLabel}</span>
        <bdi className="lbc-header-name" title={activeEntry.filename}>{activeEntry.filename}</bdi>
      </div>
      {actions}
    </div>
    <div className="lbc-panes" style={{ "--lbc-cols": grid.cols, "--lbc-rows": grid.rows } as React.CSSProperties}>
      {view.panes.map((entry, idx) => {
        const displayed = displayEntry(entry);
        const decision = d(entry);
        const isActive = entry.imgid === activeId;
        const tag = paneTag(view, entry, decision, idx);
        const showOutline = outline && displayed === entry && (isSet ? isActive : !decision || decision.status === "reject" || inBlurStop(decision));
        return <Pane key={entry.imgid} entry={displayed} tag={tag} decision={decision} active={isActive}
                     onActivate={() => onOpen(entry.imgid)} zoom={zoom} anchor={anchor} offsets={offsets} me={idx}
                     lockedAt={idx > 0 ? () => (panes.current[0] ? followOffset(centerOf(panes.current[0]), offsets.current[0] ?? NO_OFFSET, offsets.current[idx] ?? NO_OFFSET) : null) : undefined}
                     onZoom={(z, a, fit) => zoomTo(z, a, fit, idx)} onPlaced={markPlaced} space={space}
                     thumbnail={thumbnail} prepare={prepare}
                     register={(el, size) => { panes.current[idx] = el; sizes.current[idx] = size; }}
                     onScroll={sync} outline={showOutline}
                     header={<>
                       {filePicker(entry, "lbc-name")}
                       {decision && <span className="lbc-meta">{t("cull.compare.crispness", { n: formatNumber(Math.round(decision.reading.crispness ?? 0)) })}</span>}
                     </>}
                     controls={<CullDecide image={entry} onChanges={onChanges} />} />;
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
