// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the quick start guide: a spotlight that moves from one part of the window
// to the next with a short note on each, shown on start until its checkbox
// says not to, and on request from the title bar. its targets carry
// data-tour attributes. a hand-drawn arrow runs from the note to what it
// describes; a step with callouts lights a group (the rail's edit tools)
// and points an arrow at each member from its own note
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { keys } from "./keys";
import { settings } from "./settings";
import { t } from "./i18n";

type Callout = { target: string; title: string; body: string };
// `also`: further parts of the window lit with the target, each with its
// own arrow from the note (the Library button and the Folders panel)
type Step = { target?: string; also?: string[]; title: string; body: string; callouts?: Callout[] };

const STEPS: Step[] = [
  { title: t("dialogs.tour.welcome.title"),
    body: t("dialogs.tour.welcome.body") },
  { target: "import", title: t("dialogs.tour.import.title"),
    body: keys(t("dialogs.tour.import.body")) },
  { target: "library", also: ["folders"], title: t("dialogs.tour.library.title"),
    body: t("dialogs.tour.library.body") },
  { target: "edit", title: t("dialogs.tour.edit.title"),
    body: keys(t("dialogs.tour.edit.body")),
    callouts: [
      { target: "adjust", title: t("dialogs.tour.adjust.title"),
        body: t("dialogs.tour.adjust.body") },
      { target: "crop", title: t("dialogs.tour.crop.title"),
        body: t("dialogs.tour.crop.body") },
      { target: "masks", title: t("dialogs.tour.masks.title"),
        body: t("dialogs.tour.masks.body") },
      { target: "heal", title: t("dialogs.tour.heal.title"),
        body: t("dialogs.tour.heal.body") },
      { target: "zones", title: t("dialogs.tour.zones.title"),
        body: t("dialogs.tour.zones.body") },
      { target: "film", title: t("dialogs.tour.film.title"),
        body: t("dialogs.tour.film.body") },
      { target: "negative", title: t("dialogs.tour.negative.title"),
        body: t("dialogs.tour.negative.body") },
      { target: "presets", title: t("dialogs.tour.presets.title"),
        body: t("dialogs.tour.presets.body") },
    ] },
  { target: "advanced-mode", title: t("dialogs.tour.advanced.title"),
    body: t("dialogs.tour.advanced.body") },
  { target: "send-out", title: t("dialogs.tour.sendOut.title"),
    body: t("dialogs.tour.sendOut.body"),
    callouts: [
      { target: "export", title: t("dialogs.tour.export.title"),
        body: keys(t("dialogs.tour.export.body")) },
      { target: "print", title: t("dialogs.tour.print.title"),
        body: keys(t("dialogs.tour.print.body")) },
    ] },
  { target: "prefs", title: t("dialogs.tour.preferences.title"),
    body: keys(t("dialogs.tour.preferences.body")) },
];

const PAD = 8; // around the spotlight, in pixels

export function Tour({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [hide, setHide] = useState(tourSeen);
  const close = () => { setTourSeen(hide); onClose(); };
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [callRects, setCallRects] = useState<(DOMRect | null)[]>([]);
  const [alsoRects, setAlsoRects] = useState<DOMRect[]>([]);
  // the callout notes' heights as laid out, so none covers the next
  const [heights, setHeights] = useState<number[]>([]);
  const calloutRefs = useRef<(HTMLDivElement | null)[]>([]);
  const s = STEPS[step];

  // where the spotlight goes: its target as it is now on screen; a step
  // whose target is hidden (a closed panel) shows its note in the middle
  useLayoutEffect(() => {
    const el = s.target ? document.querySelector(`[data-tour="${s.target}"]`) : null;
    // a target scrolled out of its panel (a long folder list) comes into
    // view, and only its visible part is lit
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const measure = () => {
      setCallRects((s.callouts ?? []).map((c) => {
        const r = document.querySelector(`[data-tour="${c.target}"]`)?.getBoundingClientRect();
        return r && r.width > 4 ? r : null;
      }));
      setAlsoRects((s.also ?? []).flatMap((a) => {
        const r = document.querySelector(`[data-tour="${a}"]`)?.getBoundingClientRect();
        if (!r || r.width <= 4 || r.height <= 4) return [];
        const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight - 8);
        return bottom - top > 4 ? [new DOMRect(r.left, top, r.width, bottom - top)] : [];
      }));
      const r = el?.getBoundingClientRect();
      if (!r || r.width <= 4 || r.height <= 4) { setRect(null); return; }
      const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, window.innerHeight - 8);
      setRect(bottom - top > 4 ? new DOMRect(r.left, top, r.width, bottom - top) : null);
    };
    // the panels may still be sliding open when a step starts
    measure();
    const t = window.setTimeout(measure, 320);
    window.addEventListener("resize", measure);
    return () => { window.clearTimeout(t); window.removeEventListener("resize", measure); };
  }, [step]);

  const go = (k: number) => {
    if (k < 0) return;
    if (k >= STEPS.length) close();
    else setStep(k);
  };

  useLayoutEffect(() => {
    const now = (s.callouts ?? []).map((_, k) => calloutRefs.current[k]?.offsetHeight ?? 0);
    setHeights((old) => old.length === now.length && old.every((h, k) => h === now[k]) ? old : now);
  }, [step, rect]);

  // its own keys, ahead of the app's (arrows would change the photo)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") go(step + 1);
      else if (e.key === "ArrowLeft") go(step - 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, hide]);

  const vw = window.innerWidth, vh = window.innerHeight;
  const spot = rect
    ? { left: rect.left - PAD, top: rect.top - PAD, width: rect.width + 2 * PAD, height: rect.height + 2 * PAD }
    : { left: vw / 2, top: vh / 2, width: 0, height: 0 };

  // the note sits beside the spotlight on the roomier side, kept on screen
  const CARD_W = 320, CARD_H = 216;
  let card: { left: number; top: number };
  const notes = rect && s.callouts ? layoutCallouts(s.callouts, callRects, heights, rect, vh) : null;
  if (!rect) card = { left: (vw - CARD_W) / 2, top: (vh - CARD_H) / 2 };
  else if (notes) {
    // left of the callouts, out of the arrows' way
    card = { left: Math.max(12, notes.left - CARD_W - 48), top: Math.min(vh - CARD_H - 12, Math.max(12, rect.top + rect.height / 2 - CARD_H / 2)) };
  } else {
    const right = vw - (spot.left + spot.width), left = spot.left;
    const below = vh - (spot.top + spot.height);
    // far enough off for the arrow between them
    const GAP = 72;
    if (Math.max(right, left) >= CARD_W + GAP + 12)
      card = { left: right >= left ? spot.left + spot.width + GAP : spot.left - CARD_W - GAP,
               top: spot.top + spot.height / 2 - CARD_H / 2 };
    else card = { left: spot.left + spot.width / 2 - CARD_W / 2,
                  top: below >= CARD_H + GAP + 12 ? spot.top + spot.height + GAP : spot.top - CARD_H - GAP };
    card.left = Math.min(vw - CARD_W - 12, Math.max(12, card.left));
    card.top = Math.min(vh - CARD_H - 12, Math.max(12, card.top));
  }

  // with more than one part lit, the dimming is one layer with a hole for
  // each: the spotlight's own shadow would cover the others
  const extra = rect ? alsoRects.map(padded) : [];
  return (
    <div className="tour" onPointerDown={(e) => e.stopPropagation()}>
      {extra.length > 0 && (
        <svg className="tour-dim" width={vw} height={vh}>
          <path fillRule="evenodd" d={`M0,0H${vw}V${vh}H0Z ${[spot, ...extra].map(roundRect).join(" ")}`} />
        </svg>
      )}
      <div className={`tour-spot${rect ? " ring" : ""}${extra.length ? " multi" : ""}`} style={spot} />
      {extra.map((b, k) => <div key={`also-${step}-${k}`} className="tour-spot ring multi" style={b} />)}
      {rect && !notes && (
        <svg key={`arrow-${step}`} className="tour-arrows" width={vw} height={vh}>
          <SketchArrow {...cardArrow(card, CARD_W, CARD_H, spot)} seed={step} />
          {extra.map((b, k) => <SketchArrow key={k} {...cardArrow(card, CARD_W, CARD_H, b)} seed={step + k + 1} />)}
        </svg>
      )}
      {notes && (
        <>
          <svg key={`arrows-${step}`} className="tour-arrows" width={vw} height={vh}>
            {notes.items.map((n, k) => <SketchArrow key={k} from={n.from} to={n.to} seed={k} />)}
          </svg>
          {notes.items.map((n, k) => (
            <div key={`${step}-${k}`} className="tour-callout" ref={(el) => { calloutRefs.current[k] = el; }}
                 style={{ left: notes.left, top: n.top, width: CALLOUT_W, animationDelay: `${120 + k * 90}ms` }}>
              <h4>{n.title}</h4>
              <p>{n.body}</p>
            </div>
          ))}
        </>
      )}
      <div className="tour-card" style={{ left: card.left, top: card.top, width: CARD_W }}>
        <div key={step} className="tour-text">
          <div className="tour-count">{t("dialogs.tour.counter", { current: step + 1, total: STEPS.length })}</div>
          <h3>{s.title}</h3>
          <p>{s.body}</p>
        </div>
        <label className="tour-hide">
          <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
          {t("dialogs.tour.dontShow")}
        </label>
        <div className="tour-foot">
          <div className="tour-dots">
            {STEPS.map((_, k) => <span key={k} className={k === step ? "on" : ""} onClick={() => setStep(k)} />)}
          </div>
          <button className="btn small" onClick={close}>{t("dialogs.tour.skip")}</button>
          {step > 0 && <button className="btn small" onClick={() => go(step - 1)}>{t("dialogs.tour.back")}</button>}
          <button className="btn small primary" onClick={() => go(step + 1)}>
            {step === STEPS.length - 1 ? t("dialogs.common.done") : t("dialogs.tour.next")}</button>
        </div>
      </div>
    </div>
  );
}

// callout notes: a column left of the lit group, evenly stacked around its
// middle, each with an arrow from its title to its icon
const CALLOUT_W = 236;
function layoutCallouts(callouts: Callout[], rects: (DOMRect | null)[], heights: number[], group: DOMRect, vh: number) {
  // a guess for the first pass only: the notes are measured before they show
  const height = (c: Callout, k: number) => heights[k] || 30 + Math.ceil(c.body.length / 34) * 17;
  // closer together in a short window
  const room = vh - 24 - callouts.reduce((h, c, k) => h + height(c, k), 0);
  const GAP = Math.min(14, Math.max(4, room / Math.max(1, callouts.length - 1)));
  const right = group.left - PAD - 84;
  const total = callouts.reduce((h, c, k) => h + height(c, k) + GAP, -GAP);
  let top = Math.min(vh - 12 - total, Math.max(12, group.top + group.height / 2 - total / 2));
  const items = callouts.map((c, k) => {
    const r = rects[k];
    const h = height(c, k);
    const item = {
      ...c, top,
      from: { x: right + 6, y: top + 13 },
      to: r ? { x: r.left - 6, y: r.top + r.height / 2 } : { x: group.left - 6, y: top + 13 },
    };
    top += h + GAP;
    return item;
  });
  return { left: right - CALLOUT_W, items };
}

// a lit part's box with the spotlight's margin, and that box as a rounded
// hole in the dimming
const padded = (r: DOMRect) => ({ left: r.left - PAD, top: r.top - PAD, width: r.width + 2 * PAD, height: r.height + 2 * PAD });
function roundRect(b: { left: number; top: number; width: number; height: number }) {
  const r = Math.min(12, b.width / 2, b.height / 2), x = b.left, y = b.top, w = b.width, h = b.height;
  return `M${x + r},${y}H${x + w - r}A${r},${r} 0 0 1 ${x + w},${y + r}V${y + h - r}A${r},${r} 0 0 1 ${x + w - r},${y + h}` +
    `H${x + r}A${r},${r} 0 0 1 ${x},${y + h - r}V${y + r}A${r},${r} 0 0 1 ${x + r},${y}Z`;
}

// the arrow from a step's card to its spotlight: from the card's side that
// faces it to the spotlight's nearest edge, or its middle when they overlap
type Box = { left: number; top: number; width: number; height: number };
function cardArrow(card: { left: number; top: number }, w: number, h: number, spot: Box) {
  const cx = card.left + w / 2, cy = card.top + h / 2;
  const sx = spot.left + spot.width / 2, sy = spot.top + spot.height / 2;
  const clampY = (y: number) => Math.min(spot.top + spot.height - 12, Math.max(spot.top + 12, y));
  const clampX = (x: number) => Math.min(spot.left + spot.width - 12, Math.max(spot.left + 12, x));
  if (card.left >= spot.left + spot.width)
    return { from: { x: card.left - 6, y: cy - 30 }, to: { x: spot.left + spot.width + 4, y: clampY(cy - 30) } };
  if (card.left + w <= spot.left)
    return { from: { x: card.left + w + 6, y: cy - 30 }, to: { x: spot.left - 4, y: clampY(cy - 30) } };
  if (card.top >= spot.top + spot.height)
    return { from: { x: cx, y: card.top - 6 }, to: { x: clampX(cx), y: spot.top + spot.height + 4 } };
  if (card.top + h <= spot.top)
    return { from: { x: cx, y: card.top + h + 6 }, to: { x: clampX(cx), y: spot.top - 4 } };
  return { from: { x: cx, y: card.top - 6 }, to: { x: sx, y: sy } };
}

// a hand-drawn arrow: a bowed stroke with a little wobble, drawn twice a
// hair apart as a pen would, and an open head; `seed` varies each one
function SketchArrow({ from, to, seed }: { from: { x: number; y: number }; to: { x: number; y: number }; seed: number }) {
  const j = (k: number) => Math.sin(seed * 12.9898 + k * 78.233) * 0.5;  // steady, made-up randomness
  const dx = to.x - from.x, dy = to.y - from.y, len = Math.hypot(dx, dy) || 1;
  // bowed to one side of the straight line, by a share of its length
  const b = (dy > 0 ? -1 : 1) * Math.min(28, 0.18 * len) * (1 + 0.4 * j(1));
  const nx = -dy / len * b, ny = dx / len * b;
  const c1 = { x: from.x + dx * 0.33 + nx, y: from.y + dy * 0.33 + ny };
  const c2 = { x: from.x + dx * 0.72 + nx * 0.5, y: from.y + dy * 0.72 + ny * 0.5 };
  const d = (o: number) => `M${from.x + o},${from.y - o} C${c1.x + 2 * j(2)},${c1.y + o} ${c2.x},${c2.y - o} ${to.x},${to.y}`;
  const a = Math.atan2(to.y - c2.y, to.x - c2.x), L = 11;
  const head = [a + 2.65 + 0.1 * j(3), a - 2.65 + 0.1 * j(4)]
    .map((t) => `M${to.x},${to.y} L${to.x + L * Math.cos(t)},${to.y + L * Math.sin(t)}`).join(" ");
  // drawn in turn, each head once its line is down
  const delay = 120 + seed * 90;
  return (
    <g className="sketch">
      <path d={d(0)} pathLength={1} style={{ animationDelay: `${delay}ms` }} />
      <path d={d(0.9)} pathLength={1} className="faint" style={{ animationDelay: `${delay + 60}ms` }} />
      <path d={head} className="head" style={{ animationDelay: `${delay + 520}ms` }} />
    </g>
  );
}

const TOUR_KEY = "immage.tour.done";
export const tourSeen = () => { try { return settings.get(TOUR_KEY) === "1"; } catch { return false; } };
export const setTourSeen = (seen: boolean) => {
  try { if (seen) settings.set(TOUR_KEY, "1"); else settings.remove(TOUR_KEY); } catch { /* as it was */ }
};
