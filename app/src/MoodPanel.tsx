// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Color Grading > Mood: the pad (Rich .. Muted across, Airy .. Deep down,
// LookPad.tsx with Mood's axes and its live map), the photo's own colors as
// balls, Black and White, and a light on a picked subject. every control is
// a mapped value (moodModel.ts, manifest.ts moodMaps), so undo, compare,
// copy, presets and the assistant see them as any slider; the subject's
// outline is the mask MOOD_MASK, which only Pick, Smaller, Bigger, Add and
// Clear change (App.tsx, moodPick)
import { useEffect, useRef, useState } from "react";
import { Crosshair, Minus, Pipette, Plus, RotateCcw, Wand2, X } from "lucide-react";
import { SegmentedControl } from "./SegmentedControl";
import { LookPad, type PadPaint, type PadAxes } from "./LookPad";
import { Slider, Toggle } from "./Controls";
import { controlById, type Values } from "./manifest";
import { ACCENT, ballName, BALLS, ballsOf, hueId, KEEPS, keepId, keptOf, measured, MOOD_BLACK,
         MOOD_BLACK_WARM, MOOD_IDS, MOOD_LIGHT, MOOD_OWN, MOOD_SUBJECT, MOOD_WHITE,
         MOOD_WHITE_WARM, MOOD_X, MOOD_Y, moodNeutral, moodOn, moodParts, measureOf, oklchHex, padStrength,
         strId, tintId, HARM_AMT, HARM_BAL, HARM_HUE, HARM_RULE, HARM_SHIFT, HARM_SPREAD, harmonyGeometry,
         RULE_ANALOGOUS, RULE_COMPLEMENTARY, RULE_OFF, RULE_SPLIT, RULE_SPREAD, signedDist, suggestHarmony } from "./moodModel";
import type { Session } from "./session";
import { heldMeasures, measuredValues, measureMood, type Measured } from "./moodMeasure";
import { t } from "./i18n";

let nextGesture = 1_000_000;

// "Muted 40 · Deep 20", or Neutral
export const moodText = (v: Values) => {
  const parts = moodParts(v).map((p) => t(`fields.mood.${p.side}Amount`, { amount: p.amount }));
  return parts.length ? parts.join(" · ") : t("fields.mood.neutral");
};

// the pad with y up, as LookPad draws it: Airy up, Deep (+mood_y) down
const MOOD_EDGE = { rich: "start", muted: "end", airy: "top", deep: "bottom" } as const;
export const moodAxes = (extra: () => [string, number][]): PadAxes => ({
  values: (x, y) => [[MOOD_X, x], [MOOD_Y, -y], ...extra()],
  edges: { top: "fields.mood.airy", bottom: "fields.mood.deep", start: "fields.mood.rich", end: "fields.mood.muted" },
  parts: (x, y) => moodParts({ [MOOD_X]: x, [MOOD_Y]: -y }).map((p) => ({ edge: MOOD_EDGE[p.side], amount: p.amount })),
  text: (x, y) => moodText({ [MOOD_X]: x, [MOOD_Y]: -y }),
  get label() { return t("fields.mood.padLabel"); },
  get hint() { return t("fields.mood.padHint"); },
  snap: 4,
});

// a kept hue added: the oldest of two goes; one kept already is let go. with
// the dot left of 24 the tap would do nothing, so the dot moves to Muted 70
export function keepEntries(v: Values, hue: number): { entries: [string, number][]; moved: boolean } {
  const kept = keptOf(v);
  const near = kept.findIndex((k) => Math.min(Math.abs(k - hue), 360 - Math.abs(k - hue)) < 8);
  const next = near >= 0 ? kept.filter((_, i) => i !== near) : [...kept, hue].slice(-KEEPS);
  const entries: [string, number][] = Array.from({ length: KEEPS }, (_, k) => [keepId(k), next[k] ?? -1]);
  const moved = near < 0 && (v[MOOD_X] ?? 0) < 24;
  if (moved) entries.push([MOOD_X, 70]);
  return { entries, moved };
}

// ---------------------------------------------------------------- harmony
// a primary picked from the photo: with harmony off, it starts with the rule
// the photo suggests and half the amount, so the pick shows at once
export function primaryEntries(v: Values, hue: number, m: Measured | null): [string, number][] {
  const out: [string, number][] = [[HARM_HUE, Math.round(hue)]];
  if ((v[HARM_RULE] ?? 0) <= RULE_OFF) out.push([HARM_RULE, (m && suggestHarmony(m.balls)?.rule) || RULE_COMPLEMENTARY]);
  if ((v[HARM_AMT] ?? 0) <= 0) out.push([HARM_AMT, 50]);
  return out;
}

const WHEEL = 136, RING = 14;
const wrapDeg = (h: number) => ((h % 360) + 360) % 360;
// a hue's point on the wheel: 0 at the right, counterclockwise, as OKLab draws it
const at = (h: number, r: number) => {
  const a = (h * Math.PI) / 180;
  return { x: WHEEL / 2 + r * Math.cos(a), y: WHEEL / 2 - r * Math.sin(a) };
};
const arc = (h0: number, h1: number, r0: number, r1: number) => {
  const a = at(h0, r1), b = at(h1, r1), c = at(h1, r0), d = at(h0, r0);
  return `M${a.x},${a.y} A${r1},${r1} 0 0 0 ${b.x},${b.y} L${c.x},${c.y} A${r0},${r0} 0 0 1 ${d.x},${d.y}Z`;
};

function HarmonyWheel({ values, disabled, change }: {
  values: Values; disabled: boolean;
  change: (entries: [string, number][], gesture?: number) => void;
}) {
  const rule = Math.round(values[HARM_RULE] ?? 0), primary = values[HARM_HUE] ?? -1;
  const spread = values[HARM_SPREAD] ?? 0, shift = values[HARM_SHIFT] ?? 0;
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ id: number; which: number; gesture: number } | null>(null);
  const on = rule > RULE_OFF && primary >= 0;
  const g = on ? harmonyGeometry(rule, primary, spread, shift) : null;
  const rMid = WHEEL / 2 - RING / 2 - 2;
  // a handle moved to a hue: the primary turns the set; a partner turns the
  // opposite (complementary) or opens the pair (split, analogous)
  const moveTo = (which: number, hue: number, gesture?: number) => {
    if (!g) return;
    if (which < 0) { change([[HARM_HUE, Math.round(wrapDeg(hue))]], gesture); return; }
    if (rule === RULE_COMPLEMENTARY) {
      const base = wrapDeg(primary + 180);
      change([[HARM_SHIFT, Math.round(Math.max(-60, Math.min(60, signedDist(hue, base))))]], gesture);
    } else {
      const s = Math.abs(signedDist(hue, g.center));
      change([[HARM_SPREAD, Math.round(Math.max(-25, Math.min(60, s - RULE_SPREAD[rule])))]], gesture);
    }
  };
  const hueOf = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    const x = e.clientX - r.left - r.width / 2, y = -(e.clientY - r.top - r.height / 2);
    return wrapDeg((Math.atan2(y, x) * 180) / Math.PI);
  };
  const handle = (which: number, hue: number, size: number, label: string) => {
    const p = at(hue, rMid);
    return (
      <g key={which} className="harmony-handle" role="slider" tabIndex={disabled ? -1 : 0}
         aria-label={label} aria-valuemin={0} aria-valuemax={359} aria-valuenow={Math.round(hue)}
         aria-valuetext={`${Math.round(hue)}°`} data-handle={which < 0 ? "primary" : `partner${which}`}
         onPointerDown={(e) => {
           if (disabled || e.button !== 0) return;
           (e.currentTarget as Element).setPointerCapture(e.pointerId);
           drag.current = { id: e.pointerId, which, gesture: ++nextGesture };
         }}
         onPointerMove={(e) => {
           const d = drag.current;
           if (d && d.id === e.pointerId) moveTo(d.which, hueOf(e), d.gesture);
         }}
         onPointerUp={() => { drag.current = null; }}
         onPointerCancel={() => { drag.current = null; }}
         onKeyDown={(e) => {
           if (disabled) return;
           const step = e.shiftKey ? 10 : 2;
           const dir = e.code === "ArrowUp" || e.code === "ArrowRight" ? 1 : e.code === "ArrowDown" || e.code === "ArrowLeft" ? -1 : 0;
           if (!dir) return;
           e.preventDefault();
           e.stopPropagation();
           // a partner's keys turn it away from (or toward) the center of its pair
           const toward = which <= 0 ? -1 : 1;
           moveTo(which, which < 0 || rule === RULE_COMPLEMENTARY ? hue + dir * step : hue + toward * dir * step);
         }}>
        <line x1={WHEEL / 2} y1={WHEEL / 2} x2={p.x} y2={p.y} className="harmony-spoke" />
        <circle cx={p.x} cy={p.y} r={size} fill={oklchHex(0.72, 0.14, hue)} className="harmony-dot" />
      </g>
    );
  };
  return (
    <svg ref={svg} className={`harmony-wheel${on ? "" : " off"}`} width={WHEEL} height={WHEEL} viewBox={`0 0 ${WHEEL} ${WHEEL}`}
         role="group" aria-label={t("fields.mood.harmony.wheel")}>
      <title>{t("fields.mood.harmony.hint")}</title>
      {Array.from({ length: 72 }, (_, k) => (
        <path key={k} d={arc(k * 5, k * 5 + 5.5, WHEEL / 2 - RING - 2, WHEEL / 2 - 2)} fill={oklchHex(0.72, 0.12, k * 5 + 2.5)} />
      ))}
      {g && g.partners.map((q, i) => handle(i, q, 6, t("fields.mood.harmony.partner")))}
      {g && handle(-1, primary, 9, t("fields.mood.harmony.primary"))}
    </svg>
  );
}

function HarmonySection({ values, m, disabled, change, subject }: {
  values: Values; m: Measured | null; disabled: boolean;
  change: (entries: [string, number][], gesture?: number) => void;
  subject: MoodSubject;
}) {
  const rule = Math.round(values[HARM_RULE] ?? 0), primary = values[HARM_HUE] ?? -1;
  const on = rule > RULE_OFF;
  const suggest = m ? suggestHarmony(m.balls) : null;
  const setRule = (r: number) => {
    const out: [string, number][] = [[HARM_RULE, r], [HARM_SPREAD, 0], [HARM_SHIFT, 0]];
    if (r > RULE_OFF && primary < 0) out.push([HARM_HUE, suggest?.primary ?? 50]);
    if (r > RULE_OFF && (values[HARM_AMT] ?? 0) <= 0) out.push([HARM_AMT, 50]);
    change(out, ++nextGesture);
  };
  const g = on && primary >= 0 ? harmonyGeometry(rule, primary, values[HARM_SPREAD] ?? 0, values[HARM_SHIFT] ?? 0) : null;
  return (
    <div className="mood-harmony" role="group" aria-label={t("fields.mood.harmony.title")}>
      <div className="mood-harmony-head">
        <span className="mood-harmony-title">{t("fields.mood.harmony.title")}</span>
        <button type="button" className="btn small" disabled={disabled || !suggest} title={t("fields.mood.harmony.matchHint")}
                onClick={() => suggest && change([[HARM_RULE, suggest.rule], [HARM_HUE, suggest.primary], [HARM_SPREAD, 0],
                                                   [HARM_SHIFT, 0], ...((values[HARM_AMT] ?? 0) <= 0 ? [[HARM_AMT, 50] as [string, number]] : [])],
                                                  ++nextGesture)}>
          <Wand2 size={12} strokeWidth={2} />{t("fields.mood.harmony.match")}</button>
      </div>
      <SegmentedControl size="small" wrap label={t("fields.mood.harmony.rule")} value={rule} disabled={disabled}
                        onChange={setRule}
                        options={[{ value: RULE_OFF, label: t("fields.mood.harmony.off") },
                                  { value: RULE_COMPLEMENTARY, label: t("fields.mood.harmony.complementary") },
                                  { value: RULE_SPLIT, label: t("fields.mood.harmony.split") },
                                  { value: RULE_ANALOGOUS, label: t("fields.mood.harmony.analogous") }]} />
      <div className="mood-harmony-body">
        <HarmonyWheel values={values} disabled={disabled || !on} change={change} />
        <div className="mood-harmony-side">
          <div className="mood-harmony-swatches" aria-hidden="true">
            {g && <span className="mood-harmony-swatch big" style={{ background: oklchHex(0.68, 0.14, primary) }} />}
            {g && g.partners.map((q, i) => <span key={i} className="mood-harmony-swatch" style={{ background: oklchHex(0.68, 0.14, q) }} />)}
          </div>
          <button type="button" className={`btn icon small${subject.picking === "primary" ? " on" : ""}`}
                  disabled={disabled || !m} aria-pressed={subject.picking === "primary"}
                  title={t("fields.mood.harmony.pick")} aria-label={t("fields.mood.harmony.pick")}
                  onClick={() => subject.onArm(subject.picking === "primary" ? null : "primary")}>
            <Pipette size={14} strokeWidth={2} /></button>
        </div>
      </div>
      {subject.picking === "primary" && <div className="note-plain">{t("fields.mood.harmony.pickPrompt")}</div>}
      <Slider control={{ ...controlById.get(HARM_BAL)!, label: t("fields.mood.harmony.balance"), format: (v) => `${v > 0 ? "+" : ""}${Math.round(v)}` }}
              value={values[HARM_BAL] ?? 0} neutral={0} disabled={disabled || !on} values={values}
              onChange={(v) => change([[HARM_BAL, v]])} />
      <Slider control={{ ...controlById.get(HARM_AMT)!, label: t("fields.mood.harmony.amount"), format: (v) => `${Math.round(v)}` }}
              value={values[HARM_AMT] ?? 0} neutral={0} disabled={disabled || !on} values={values}
              onChange={(v) => change([[HARM_AMT, v]])} />
    </div>
  );
}

// ------------------------------------------------------------------ balls
type BallKind = { k: number } | { end: "black" | "white" };
const ballKey = (b: BallKind) => ("k" in b ? `b${b.k}` : b.end);

function BallButton({ kind, values, disabled, onChange, onKeep, label, face, size, ring, value }: {
  kind: BallKind; values: Values; disabled: boolean; label: string; face: string; size: number; ring: boolean;
  value: string;
  onChange: (entries: [string, number][], gesture?: number) => void;
  onKeep?: () => void;
}) {
  const [live, setLive] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; gesture: number; a: number; b: number } | null>(null);
  const tap = useRef(0);
  const ids = "k" in kind ? [strId(kind.k), tintId(kind.k)]
    : kind.end === "black" ? [MOOD_BLACK, MOOD_BLACK_WARM] : [MOOD_WHITE, MOOD_WHITE_WARM];
  const range = (id: string) => [controlById.get(id)!.min, controlById.get(id)!.max] as const;
  const clampTo = (id: string, n: number) => Math.round(Math.max(range(id)[0], Math.min(range(id)[1], n)));
  // up and down the strength (Black: up deeper), sideways the tint or warmth
  const send = (a: number, b: number, gesture?: number) =>
    onChange([[ids[0], clampTo(ids[0], a)], [ids[1], clampTo(ids[1], b)]], gesture);
  const per = "k" in kind ? { a: 1.2, b: 0.5 } : { a: 1, b: 1 };
  const reset = () => onChange([[ids[0], 0], [ids[1], 0]], ++nextGesture);
  return (
    <button type="button" className={`mood-ball${ring ? " kept" : ""}${live ? " live" : ""}`} disabled={disabled}
            data-ball={ballKey(kind)}
            aria-label={`${label}: ${value}`} title={t("fields.mood.ballHint", { name: label })}
            onPointerDown={(e) => {
              if (disabled || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, gesture: ++nextGesture,
                               a: values[ids[0]] ?? 0, b: values[ids[1]] ?? 0 };
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId) return;
              const dx = e.clientX - d.x, dy = e.clientY - d.y;
              if (!d.moved && Math.hypot(dx, dy) < 3) return;
              d.moved = true;
              setLive(true);
              const rtl = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
              send(d.a - dy * per.a, d.b + dx * per.b * rtl, d.gesture);
            }}
            onPointerUp={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId) return;
              drag.current = null;
              setLive(false);
              if (d.moved || !onKeep) return;
              // a tap keeps the color, unless a second one makes it a double-tap
              window.clearTimeout(tap.current);
              tap.current = window.setTimeout(onKeep, 260);
            }}
            onPointerCancel={() => { drag.current = null; setLive(false); }}
            onDoubleClick={() => { window.clearTimeout(tap.current); if (!disabled) reset(); }}
            onKeyDown={(e) => {
              if (disabled) return;
              const rtl = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
              const a = values[ids[0]] ?? 0, b = values[ids[1]] ?? 0, step = e.shiftKey ? 10 : 2;
              const keys: Record<string, () => void> = {
                ArrowUp: () => send(a + step * 2.5, b), ArrowDown: () => send(a - step * 2.5, b),
                ArrowRight: () => send(a, b + step * rtl), ArrowLeft: () => send(a, b - step * rtl),
                Delete: reset, Backspace: reset,
                ...(onKeep ? { Enter: onKeep, Space: onKeep } : {}),
              };
              const run = keys[e.code];
              if (!run) return;
              e.preventDefault();
              e.stopPropagation();
              run();
            }}>
      <span className="mood-ball-face" style={{ background: face, width: size, height: size }} />
      {live && <span className="mood-ball-value" role="status">{label} · {value}</span>}
    </button>
  );
}

// ------------------------------------------------------------- the panel
export type MoodSubject = {
  picking: "pick" | "add" | "keep" | "primary" | null;
  busy: boolean;
  canSmaller: boolean;
  canBigger: boolean;
  onArm: (mode: "pick" | "add" | "keep" | "primary" | null) => void;
  onStep: (dir: -1 | 1) => void;
  onClear: () => void;
};

export function MoodPanel({ values, session, disabled, visible, mapKey, edit, viewSize, aspect, onShow, resumeBase,
                            onChange, subject }: {
  values: Values; session: Session | null; disabled: boolean; visible: boolean;
  mapKey: string; edit: () => string; viewSize: number; aspect: number;
  onShow: (paint: PadPaint | null, dropped?: boolean) => void;
  resumeBase: () => void;
  onChange: (entries: [string, number][], label?: string, gesture?: number) => void;
  subject: MoodSubject;
}) {
  const [m, setM] = useState<Measured | null>(null);
  const [flash, setFlash] = useState(0);
  // the dot's place during a drag the pad draws itself: `values` get it at the end
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const shown = at ? { ...values, [MOOD_X]: at.x, [MOOD_Y]: -at.y } : values;
  const photo = session?.imgid ?? null;
  // measured when the tab shows for a photo, before the first gesture needs it
  useEffect(() => {
    setM(null);
    if (!session || !visible) return;
    let live = true;
    void measureMood(session).then((r) => { if (live && r && session.imgid === r.imgid) setM(r); }).catch(() => {});
    return () => { live = false; };
  }, [session, photo, visible]);
  const fresh = !measured(values);
  // the first gesture on a photo writes its measurements with it: one History step
  const known = (): [string, number][] =>
    freshRef.current ? (mRef.current ? measuredValues(mRef.current) : []) : heldMeasures(valuesRef.current);
  const withMeasure = (entries: [string, number][]): [string, number][] => [...known(), ...entries];
  const change = (entries: [string, number][], gesture?: number) =>
    onChange(withMeasure(entries), t("fields.mood.title"), gesture);
  const mRef = useRef(m);
  mRef.current = m;
  const freshRef = useRef(fresh);
  freshRef.current = fresh;
  const valuesRef = useRef(values);
  valuesRef.current = values;
  // the pad's map renders with the measurements the edit will have
  const axes = moodAxes(known);
  const meas = fresh && m ? m.meas : measureOf(values);
  const balls = ballsOf(fresh && m ? Object.fromEntries(measuredValues(m)) as Values : values);
  const ballInfo = (hue: number) => (fresh && m ? m.balls : null)?.find((b) => b.hue === hue)
    ?? { hue, chroma: 0.1, lightness: 0.62, share: 0 };
  const kept = keptOf(values);
  const x = (shown[MOOD_X] ?? 0) / 100;
  const keep = (hue: number) => {
    const r = keepEntries(values, hue);
    if (r.moved) setFlash((n) => n + 1);
    change(r.entries, ++nextGesture);
  };
  const hasSubject = (values[MOOD_SUBJECT] ?? 0) > 0;
  const on = moodOn(values);
  const ends: { end: "black" | "white"; id: string; warm: string }[] = [
    { end: "black", id: MOOD_BLACK, warm: MOOD_BLACK_WARM }, { end: "white", id: MOOD_WHITE, warm: MOOD_WHITE_WARM }];
  return (
    <div className={`mood${disabled ? " disabled" : ""}`} data-mood>
      <div className={`mood-pad${flash ? " flash" : ""}`} key={`pad${flash}`}>
        <LookPad x={values[MOOD_X] ?? 0} y={-(values[MOOD_Y] ?? 0)} axes={axes} edit={edit} session={session}
                 mapKey={mapKey} visible={visible} viewSize={viewSize} aspect={aspect} onShow={onShow} onLive={setAt}
                 resumeBase={resumeBase} disabled={disabled}
                 onChange={(entries, gesture) => change(entries, gesture)} />
      </div>
      <div className="mood-row">
        <span className="look-value">{moodText(shown)}</span>
        <button type="button" className="btn small" disabled={disabled || !on} title={t("fields.mood.startOverHint")}
                onClick={() => onChange([...MOOD_IDS.map((id): [string, number] => [id, moodNeutral(id)])],
                                        t("fields.mood.startOver"), ++nextGesture)}>
          <RotateCcw size={12} strokeWidth={2} />{t("fields.mood.startOver")}</button>
      </div>
      <div className="mood-balls" role="group" aria-label={t("fields.mood.balls")}>
        {Array.from({ length: BALLS }, (_, k) => k).map((k) => {
          const hue = (fresh && m ? (m.balls[k]?.hue ?? -1) : values[hueId(k)] ?? -1);
          if (hue < 0) return null;
          const b = balls.find((q) => Math.abs(q.hue - hue) < 0.05) ?? { hue, str: 0, tint: 0 };
          const info = ballInfo(hue);
          const strength = padStrength(hue, x, kept, meas.c985) * (1 + b.str);
          const name = t(`fields.mood.ball.${ballName(info)}`) + (k === ACCENT ? ` (${t("fields.mood.accent")})` : "");
          const value = `${Math.round(100 * (1 + b.str))}%${b.tint ? ` · ${b.tint > 0 ? "+" : ""}${Math.round(b.tint)}°` : ""}`;
          return <BallButton key={k} kind={{ k }} values={values} disabled={disabled} label={name}
                             face={oklchHex(Math.min(0.85, info.lightness), Math.min(0.2, info.chroma * strength), hue + b.tint)}
                             size={Math.round(18 + 10 * Math.min(1.6, strength) / 1.6)}
                             ring={kept.some((h) => Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue)) < 8)}
                             value={value} onChange={change} onKeep={() => keep(hue)} />;
        })}
        {ends.map(({ end, id, warm }) => {
          const a = values[id] ?? 0, w = values[warm] ?? 0;
          const base = end === "black" ? 0.22 : 0.92;
          return <BallButton key={end} kind={{ end }} values={values} disabled={disabled} label={t(`fields.mood.${end}`)}
                             face={oklchHex(base + (end === "black" ? -0.12 : 0.06) * a / 100, 0.06 * Math.abs(w) / 100, w >= 0 ? 60 : 245)}
                             size={24} ring={false} value={`${a > 0 ? "+" : ""}${Math.round(a)} · ${w > 0 ? "+" : ""}${Math.round(w)}`}
                             onChange={change} />;
        })}
        <button type="button" className={`btn icon small${subject.picking === "keep" ? " on" : ""}`}
                disabled={disabled || !m} aria-pressed={subject.picking === "keep"}
                title={t("fields.mood.keepFromPhoto")} aria-label={t("fields.mood.keepFromPhoto")}
                onClick={() => subject.onArm(subject.picking === "keep" ? null : "keep")}>
          <Crosshair size={14} strokeWidth={2} /></button>
      </div>
      <HarmonySection values={values} m={m} disabled={disabled} change={change} subject={subject} />
      <div className="mood-subject" role="group" aria-label={t("fields.mood.subject")}>
        <div className="mood-subject-row">
          <button type="button" className={`btn small${subject.picking === "pick" ? " on" : ""}`}
                  disabled={disabled || subject.busy} aria-pressed={subject.picking === "pick"}
                  onClick={() => subject.onArm(subject.picking === "pick" ? null : "pick")}>
            {t(hasSubject ? "fields.mood.pickAgain" : "fields.mood.pickSubject")}</button>
          <button type="button" className="btn small icon" disabled={disabled || subject.busy || !hasSubject || !subject.canSmaller}
                  title={t("fields.mood.smaller")} aria-label={t("fields.mood.smaller")} onClick={() => subject.onStep(-1)}>
            <Minus size={13} strokeWidth={2} /></button>
          <button type="button" className="btn small icon" disabled={disabled || subject.busy || !hasSubject || !subject.canBigger}
                  title={t("fields.mood.bigger")} aria-label={t("fields.mood.bigger")} onClick={() => subject.onStep(1)}>
            <Plus size={13} strokeWidth={2} /></button>
          <button type="button" className={`btn small${subject.picking === "add" ? " on" : ""}`}
                  disabled={disabled || subject.busy || !hasSubject} aria-pressed={subject.picking === "add"}
                  title={t("fields.mood.addHint")} onClick={() => subject.onArm(subject.picking === "add" ? null : "add")}>
            {t("fields.mood.add")}</button>
          <button type="button" className="btn small icon" disabled={disabled || subject.busy || !hasSubject}
                  title={t("fields.mood.clear")} aria-label={t("fields.mood.clear")} onClick={subject.onClear}>
            <X size={13} strokeWidth={2} /></button>
        </div>
        {subject.picking === "pick" || subject.picking === "add"
          ? <div className="note-plain">{t("fields.mood.pickPrompt")}</div>
          : subject.picking === "keep" ? <div className="note-plain">{t("fields.mood.keepPrompt")}</div> : null}
        <Slider control={{ ...controlById.get(MOOD_LIGHT)!, label: t("fields.mood.light"), format: (v) => `${Math.round(v)}` }}
                value={values[MOOD_LIGHT] ?? 0} neutral={0} disabled={disabled || !hasSubject} values={values}
                onChange={(v) => change([[MOOD_LIGHT, v]])} />
        <Toggle control={{ ...controlById.get(MOOD_OWN)!, label: t("fields.mood.ownColor") }}
                value={values[MOOD_OWN] ?? 1} neutral={1} disabled={disabled || !hasSubject} values={values}
                onChange={(v) => change([[MOOD_OWN, v]])} />
      </div>
    </div>
  );
}
