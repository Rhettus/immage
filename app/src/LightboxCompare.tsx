// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The culling lightbox's Compare view for an Auto Cull under review (choices in cullLightbox.ts): two panes with
// one zoom and one scroll position, the set's frames in a strip, and the decision buttons. Each pane loads its
// preview the way the lightbox loads a photo (the cached preview, else a render at the same size) and draws it on
// its own canvas; nothing is rendered at full resolution here.
import { useEffect, useRef, useState } from "react";
import type { CullDecision } from "./commands";
import { badgeOf, decisionKey } from "./cullModel";
import type { CompareView } from "./cullLightbox";
import { CullOverlay } from "./CullInspector";
import { fetchCachedThumb, fetchThumb, fileKind, type ImageEntry } from "./library";
import { formatNumber, t } from "./i18n";

const ZOOMED = 2.5;

// a photo's preview at the pane's size, drawn on `canvas`; Fit is the pane's box, zoomed is larger by ZOOMED
function usePane(entry: ImageEntry | null, box: React.RefObject<HTMLDivElement | null>, canvas: React.RefObject<HTMLCanvasElement | null>,
                 zoomed: boolean, thumbnail: (id: number) => ImageBitmap | undefined, prepare: (id: number) => Promise<void>) {
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  useEffect(() => {
    const el = box.current, cv = canvas.current;
    if (!entry || !el || !cv) { setState("idle"); return; }
    let stale = false;
    const fit = (w: number, h: number) => {
      const s = Math.min(el.clientWidth / w, el.clientHeight / h) * (zoomed ? ZOOMED : 1);
      cv.style.width = w * s + "px"; cv.style.height = h * s + "px";
    };
    const draw = (b: ImageBitmap) => { fit(b.width, b.height); cv.width = b.width; cv.height = b.height; cv.getContext("2d")?.drawImage(b, 0, 0); };
    // paint at once from the grid's thumbnail, then the real preview
    const small = thumbnail(entry.imgid);
    if (small && small.width > 0 && !zoomed) draw(small); else cv.getContext("2d")?.clearRect(0, 0, cv.width, cv.height);
    setState("loading");
    const size = Math.ceil(Math.max(el.clientWidth, el.clientHeight) * (window.devicePixelRatio || 1) * (zoomed ? ZOOMED : 1));
    void (async () => {
      try {
        const kind = fileKind(entry.filename);
        const preferSource = !entry.edited && (kind === "RAW" || kind === "JPEG");
        const bitmap = (await fetchCachedThumb(entry, size, preferSource, false, entry.edited))
          ?? (await prepare(entry.imgid), await fetchThumb(entry.imgid, size, entry, false, true, preferSource, false, entry.edited));
        if (stale) { bitmap.close(); return; }
        draw(bitmap); bitmap.close(); setState("idle");
      } catch { if (!stale) setState("failed"); }
    })();
    return () => { stale = true; };
  }, [entry?.imgid, entry?.path, entry?.version, entry?.edited, zoomed]);
  return state;
}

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

function Pane({ entry, tag, tone, decision, zoomed, onZoom, thumbnail, prepare, register, onScroll, outline }: {
  entry: ImageEntry | null; tag: string; tone: "best" | "reject" | "keep" | "plain"; decision?: CullDecision; zoomed: boolean; onZoom: () => void;
  thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void>;
  register: (el: HTMLDivElement | null) => void; onScroll: (el: HTMLDivElement) => void; outline: boolean;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const state = usePane(entry, box, canvas, zoomed, thumbnail, prepare);
  return <figure className="lbc-pane">
    <figcaption className={`lbc-tag ${tone}`}>{tag}</figcaption>
    <div className="lbc-view" ref={(el) => { box.current = el; register(el); }} onScroll={(e) => onScroll(e.currentTarget)}
         onClick={onZoom} style={{ cursor: zoomed ? "zoom-out" : "zoom-in" }}>
      {entry ? <div className="lbc-frame"><canvas ref={canvas} /><CullOverlay decision={decision} show={outline} /></div>
        : <p className="lbc-empty">{tag}</p>}
      {state === "failed" && <p className="lbc-empty" role="alert">{t("cull.compare.failed")}</p>}
    </div>
    {entry && <figcaption className="lbc-meta">
      <bdi className="lbc-name" title={entry.filename}>{entry.filename}</bdi>
      {decision && <span>{t("cull.compare.crispness", { n: formatNumber(Math.round(decision.reading.crispness ?? 0)) })}</span>}
    </figcaption>}
  </figure>;
}

export function LightboxCompare({ view, current, subject, decisions, thumbnail, prepare, outline, setNumber, canPrev, busy, problem, note,
  onOpen, onReject, onPick, onBest, onPrevSet, onNextSet }: {
  view: CompareView<ImageEntry>; current: ImageEntry; subject: ImageEntry | null; decisions: Map<string, CullDecision>;
  thumbnail: (id: number) => ImageBitmap | undefined; prepare: (id: number) => Promise<void>;
  outline: boolean; setNumber: number | null; canPrev: boolean; busy: boolean; problem: string;
  note: string;               // what the last action did (the review's toast is drawn under the lightbox)
  onOpen: (id: number) => void; onReject: () => void; onPick: () => void; onBest: () => void; onPrevSet: () => void; onNextSet: () => void;
}) {
  const [zoomed, setZoomed] = useState(false);
  const panes = useRef<(HTMLDivElement | null)[]>([null, null]);
  const syncing = useRef(false);
  const d = (i: ImageEntry | null) => i ? decisions.get(decisionKey(i.path, i.version)) : undefined;
  // one scroll position for both panes, as a fraction of the scrollable distance (their images fit the same way)
  const sync = (from: HTMLDivElement) => {
    if (syncing.current) { syncing.current = false; return; }
    const to = panes.current.find((el) => el && el !== from);
    if (!to) return;
    const fx = from.scrollWidth > from.clientWidth ? from.scrollLeft / (from.scrollWidth - from.clientWidth) : 0;
    const fy = from.scrollHeight > from.clientHeight ? from.scrollTop / (from.scrollHeight - from.clientHeight) : 0;
    const left = fx * Math.max(0, to.scrollWidth - to.clientWidth), top = fy * Math.max(0, to.scrollHeight - to.clientHeight);
    if (Math.abs(to.scrollLeft - left) < 1 && Math.abs(to.scrollTop - top) < 1) return;
    syncing.current = true; to.scrollLeft = left; to.scrollTop = top;
  };
  const rightTag = view.tag === "reject" ? t("cull.lightbox.suggestedReject", { at: formatNumber(view.at), total: formatNumber(view.total) })
    : view.tag === "keep" ? t("cull.lightbox.keep") : view.tag === "nearest" ? t("cull.lightbox.nearestKept") : t("cull.lightbox.noRight");
  const leftTag = view.kind === "set" ? t("cull.lightbox.bestOfSet") : t("cull.lightbox.softReject");
  const sd = d(subject);
  const isSet = view.kind === "set";
  return <div className="lbc">
    {isSet && setNumber !== null && <p className="lbc-set">{t("cull.lightbox.setNo", { n: formatNumber(setNumber) })}</p>}
    <div className="lbc-panes">
      <Pane entry={view.left} tag={leftTag} tone={isSet ? "best" : "reject"} decision={d(view.left)} zoomed={zoomed} onZoom={() => setZoomed(z => !z)}
            thumbnail={thumbnail} prepare={prepare} register={(el) => { panes.current[0] = el; }} onScroll={sync} outline={!isSet && outline} />
      <Pane entry={view.right} tag={rightTag} tone={view.tag === "reject" ? "reject" : view.tag === "keep" ? "keep" : "plain"} decision={d(view.right)}
            zoomed={zoomed} onZoom={() => setZoomed(z => !z)} thumbnail={thumbnail} prepare={prepare}
            register={(el) => { panes.current[1] = el; }} onScroll={sync} outline={false} />
    </div>
    <div className="lbc-strip" role="list" aria-label={t("cull.lightbox.strip")}>
      {view.strip.map((i) => {
        const x = d(i);
        const badge = x ? badgeOf(x) : "keep";
        const on = i.imgid === (subject?.imgid ?? current.imgid);
        return <button key={i.imgid} type="button" role="listitem" className={`lbc-frame-btn${on ? " on" : ""}`} aria-current={on ? "true" : undefined}
                       title={i.filename} onClick={() => onOpen(i.imgid)}>
          <StripThumb entry={i} thumbnail={thumbnail} prepare={prepare} />
          <span className={`lbc-badge ${badge}`}>{t(`cull.badge.${badge}`)}</span>
        </button>;
      })}
    </div>
    {problem && <p role="alert" className="lbc-problem">{problem}</p>}
    <div className="lbc-actions">
      <button type="button" className="btn" aria-pressed={sd?.status === "reject"} disabled={!sd || busy} title={t("cull.lightbox.rejectHint")}
              onClick={onReject}>{t("cull.inspector.reject")}</button>
      <button type="button" className="btn" aria-pressed={sd?.status === "keep"} disabled={!sd || busy || sd.status === "keep"}
              title={t("cull.lightbox.pickHint")} onClick={onPick}>{t("cull.lightbox.pick")}</button>
      {isSet && <button type="button" className="btn" disabled={!sd || busy || sd.best} title={t("cull.inspector.bestHint")}
              onClick={onBest}>{t("cull.inspector.best")}</button>}
      {isSet && <button type="button" className="btn" disabled={!canPrev} title={t("cull.lightbox.prevSetHint")}
              onClick={onPrevSet}>{t("cull.lightbox.prevSet")}</button>}
      {isSet && <button type="button" className="btn primary" disabled={busy} title={t("cull.lightbox.reviewedHint")}
              onClick={onNextSet}>{t("cull.lightbox.reviewedNext")}</button>}
      <span className="lbc-note" role="status">{note}</span>
    </div>
  </div>;
}
