// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Auto Cull's options, drawn directly inside the Culling card (CullingPanel.tsx) under its
// Blur detection and Duplicate detection headings. The card's one Run starts the analysis
// (App.tsx runCullFor), which goes on in the activity line (background.ts runCull).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CullDefaults, CullAsk, CullGenre } from "./cullModel";
import { BLUR_NAMES, clipExtra, clipHintKey, effectiveTier, GENRE_DEFAULTS, genreOf, genreVisibility, SHOOT_TYPES, TIERS, SIMILARITY_DISPLAY_NAMES, flipStep, stepIndex, stepValue, RATIOS, SUBJECT_FOCUS } from "./cullModel";
import { formatNumber, t } from "./i18n";

export type OptionsProps = {
  idp: string;                         // the section's id prefix, so ids differ
  v: CullDefaults; set: (p: Partial<CullDefaults>) => void;
};

// arrows move through a segmented radiogroup; a blocked option takes focus (so its reason is reachable) but is not chosen
function radioKeys(e: KeyboardEvent<HTMLDivElement>) {
  const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
  const d = e.code === "ArrowDown" ? 1 : e.code === "ArrowUp" ? -1
    : e.code === "ArrowRight" ? (rtl ? -1 : 1) : e.code === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
  if (!d) return;
  const btns = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]')];
  const at = btns.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  e.preventDefault();
  const next = btns[(at + d + btns.length) % btns.length];
  next.focus();
  if (next.getAttribute("aria-disabled") !== "true") next.click();
}

// the "?" after an option's label: its longer explanation, on hover and on keyboard focus. The text is also
// always in the page (visually hidden, `id`) and the button is described by it, so a screen reader gets it
// without the tooltip. The tip opens below the button and toward the inside of the narrow panel, in the
// body so the card cannot clip it; Escape, scrolling and resizing close it (the same behavior as Preferences' help).
function CullHelp({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = () => { clearTimeout(timer.current); setPos(null); };
  const show = () => {
    clearTimeout(timer.current);
    const r = button.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 268)), top: r.bottom + 6 });
  };
  const leave = () => { timer.current = setTimeout(() => { if (document.activeElement !== button.current) setPos(null); }, 150); };
  useEffect(() => {
    if (!pos) return;
    const r = tip.current?.getBoundingClientRect();
    if (r && r.bottom > window.innerHeight - 8) {
      const a = button.current!.getBoundingClientRect();
      setPos((p) => p && { ...p, top: Math.max(8, a.top - r.height - 6) });
    }
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    const scroll = (e: Event) => { if (!(e.target instanceof Node) || !tip.current?.contains(e.target)) close(); };
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [!!pos]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <>
    <button type="button" ref={button} className="pref-help cull-help" aria-label={t("cull.options.help", { label })} aria-describedby={id}
            onMouseEnter={show} onMouseLeave={leave} onFocus={show} onBlur={close} onClick={show}>?</button>
    <span id={id} className="cull-live">{children}</span>
    {pos && createPortal(<div ref={tip} role="tooltip" className="pref-help-tip cull-help-tip" style={pos}
      onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={leave}>{children}</div>, document.body)}
  </>;
}

// a label with its help beside it
const Labeled = ({ children, help }: { children: ReactNode; help?: ReactNode }) =>
  <span className="cull-label-line">{children}{help}</span>;

// how many photos, in what; the RAW+JPEG pairs counted as one are in a tip
export function ScopeLine({ idp, ask }: { idp: string; ask: CullAsk | null }) {
  if (!ask) return <p className="cull-scope">{"\u00a0"}</p>;
  const n = ask.items.length;
  const text = t(ask.selected ? "cull.options.scopeSelection" : "cull.options.scopeFolder", { n, count: formatNumber(n), name: ask.label });
  return <p className="cull-scope cull-label-line">{text}
    {ask.pairs > 0 && <CullHelp id={`${idp}-pairs-hint`} label={text}>{t("cull.dialog.pairs", { count: formatNumber(ask.pairs), n: ask.pairs })}</CullHelp>}</p>;
}

export function GenreOptions({ idp, genre, onSelect }: {
  idp: string; genre: CullGenre; onSelect: (g: CullGenre) => void;
}) {
  const hints = SHOOT_TYPES.map((k) => <span key={k} className="cull-help-line"><b>{t(k === "quick" ? "cull.dialog.quick" : `cull.genre.${k}`)}</b>{" "}
    {t(`cull.genre.${k}Hint`)}</span>);
  return <div className="cull-field cull-genre-field">
    <Labeled help={<CullHelp id={`${idp}-hint`} label={t("cull.dialog.genre")}>{hints}</CullHelp>}>
      <span id={`${idp}-label`} className="cull-label">{t("cull.dialog.genre")}</span></Labeled>
    <div className="segmented cull-genre" role="radiogroup" aria-labelledby={`${idp}-label`} onKeyDown={radioKeys}>
      {SHOOT_TYPES.map((k) => (
        <button key={k} type="button" role="radio" data-genre={k} aria-checked={genre === k}
                tabIndex={genre === k ? 0 : -1} className={genre === k ? "active" : ""}
                onClick={() => onSelect(k)}>{t(k === "quick" ? "cull.dialog.quick" : `cull.genre.${k}`)}</button>
      ))}
    </div>
  </div>;
}

export const Highlights = ({ idp, v, set }: OptionsProps) =>
  <Slider id={`${idp}-highlights`} label={t("cull.dialog.highlights")} min={0} max={100} value={v.highlightPercent}
          shown={formatNumber(v.highlightPercent / 100, { style: "percent" })} help={t("cull.dialog.highlightsHelp")}
          onChange={(n) => set({ highlightPercent: n })} onReset={() => set({ highlightPercent: GENRE_DEFAULTS[genreOf(v)].highlightPercent })} />;

type ModelOptionProps = OptionsProps & {
  ready: boolean | null;
  onSetUp?: () => void;
};

function ModelSetup({ id, message, onSetUp }: { id: string; message: string; onSetUp?: () => void }) {
  return <p id={id} className="cull-note cull-tier-need">
    <span>{message}</span>
    {onSetUp && <button type="button" className="btn small cull-radio-setup" onClick={onSetUp}>{t("cull.tier.setUp")}</button>}
  </p>;
}

export function BlurOptions({ idp, v, set, ready, onSetUp }: ModelOptionProps) {
  const genre = genreOf(v);
  const vis = genreVisibility(genre);
  const subject = ready ? v.subjectFocus : "off";
  const needId = `${idp}-subject-need`;
  return <div className="cull-options">
    <StepSlider id={`${idp}-blur`} label={t("cull.options.strictness")} prefix="cull.blur" names={BLUR_NAMES}
                step={stepIndex(v.blurStep)} onChange={(i) => set({ blurStep: stepValue(i) })}
                onReset={() => set({ blurStep: GENRE_DEFAULTS[genre].blurStep })} />
    {vis.subjectFocus && <div className="cull-field">
      <Labeled help={<CullHelp id={`${idp}-subject-hint`} label={t("cull.dialog.subject")}>{t(`cull.subject.${subject}Hint`)}</CullHelp>}>
        <label htmlFor={`${idp}-subject`} className="cull-label">{t("cull.dialog.subject")}</label></Labeled>
      <select id={`${idp}-subject`} value={subject} aria-describedby={ready === false ? needId : undefined}
              onChange={(e) => set({ subjectFocus: e.target.value as CullDefaults["subjectFocus"] })}>
        {SUBJECT_FOCUS.map((k) => <option key={k} value={k} disabled={!ready && k !== "off"}>{t(`cull.subject.${k}`)}</option>)}
      </select>
      {ready === false && <ModelSetup id={needId} message={t("cull.subject.needModel")} onSetUp={onSetUp} />}
    </div>}
  </div>;
}

export function EyesOptions({ idp, v, set, ready, onSetUp }: ModelOptionProps) {
  const needId = `${idp}-eyes-need`;
  return <div className="cull-options">
    <div className="cull-field">
      <Labeled help={<CullHelp id={`${idp}-eyes-hint`} label={t("cull.dialog.eyes")}>{t("cull.eyes.hint")}</CullHelp>}>
        <label htmlFor={`${idp}-eyes`} className="cull-label">{t("cull.dialog.eyes")}</label></Labeled>
      <select id={`${idp}-eyes`} value={!ready || !v.rejectClosedEyes ? "off" : v.eyesDown ? "down" : "on"}
              aria-describedby={ready === false ? needId : undefined}
              onChange={(e) => set({ rejectClosedEyes: e.target.value !== "off", eyesDown: e.target.value === "down" })}>
        <option value="off">{t("cull.eyes.off")}</option>
        <option value="on" disabled={!ready}>{t("cull.eyes.on")}</option>
        <option value="down" disabled={!ready}>{t("cull.eyes.down")}</option>
      </select>
      {ready === false && <ModelSetup id={needId} message={t("cull.eyes.needModel")} onSetUp={onSetUp} />}
    </div>
  </div>;
}

export function DuplicateOptions(p: OptionsProps & {
  ask: CullAsk | null; clipReady: boolean; clipMissing: number | null; onSetUpClip: () => void;
}) {
  const { idp, v, set, ask, clipReady, clipMissing, onSetUpClip } = p;
  const count = ask?.items.length ?? 0;
  const quick = genreOf(v) === "quick";
  const tier = effectiveTier(v.similarityMode, clipReady);
  const extra = clipExtra(clipMissing ?? count);
  // one tip for the three ways, each under its name
  const hints = (quick ? ["layout"] as const : TIERS).map((k) => <span key={k} className="cull-help-line"><b>{t(`cull.tier.${k}`)}</b>{" "}
    {t(k === "clip" ? clipHintKey(clipMissing) : `cull.tier.${k}Hint`,
      { time: t(`cull.tier.time.${extra.unit}`, { n: extra.n }), n: formatNumber(count), missing: formatNumber(clipMissing ?? count) })}</span>);
  return <div className="cull-options">
    <div className="cull-field">
      <Labeled help={<CullHelp id={`${idp}-tier-hint`} label={t("cull.dialog.tier")}>{hints}</CullHelp>}>
        <span id={`${idp}-tier-label`} className="cull-label">{t("cull.dialog.tier")}</span></Labeled>
      {quick ? <p className="cull-note">{t("cull.tier.layout")}</p> : <>
      <div className="segmented cull-tier" role="radiogroup" aria-labelledby={`${idp}-tier-label`} onKeyDown={radioKeys}>
        {TIERS.map((k) => {
          const blocked = k === "clip" && !clipReady;
          return <button key={k} type="button" role="radio" data-tier={k} aria-checked={tier === k} aria-disabled={blocked ? true : undefined}
                         aria-describedby={blocked ? `${idp}-tier-need` : undefined} tabIndex={tier === k ? 0 : -1}
                         className={`${tier === k ? "active" : ""}${blocked ? " blocked" : ""}`}
                         onClick={() => { if (!blocked) set({ similarityMode: k }); }}>{t(`cull.tier.${k}`)}</button>;
        })}
      </div>
      {!clipReady && <ModelSetup id={`${idp}-tier-need`} message={t("cull.tier.needModel")} onSetUp={onSetUpClip} />}
      </>}
    </div>
    <div className="cull-field">
      <Labeled help={<CullHelp id={`${idp}-ratio-hint`} label={t("cull.dialog.ratio")}>{t(`cull.ratio.${v.duplicateRatio}Hint`)}</CullHelp>}>
        <span id={`${idp}-ratio-label`} className="cull-label">{t("cull.dialog.ratio")}</span></Labeled>
      <div className="segmented cull-ratio" role="group" aria-labelledby={`${idp}-ratio-label`}>
        {RATIOS.map((k) => <button key={k} type="button" className={v.duplicateRatio === k ? "active" : ""}
          aria-pressed={v.duplicateRatio === k} onClick={() => set({ duplicateRatio: k })}>{t(`cull.ratio.${k}`)}</button>)}
      </div>
    </div>
    <StepSlider id={`${idp}-similarity`} label={t("cull.dialog.similarity")} prefix="cull.similarity" names={SIMILARITY_DISPLAY_NAMES}
                step={flipStep(stepIndex(v.lookAlikeStep))} onChange={(i) => set({ lookAlikeStep: stepValue(flipStep(i)) })}
                onReset={() => set({ lookAlikeStep: GENRE_DEFAULTS[genreOf(v)].lookAlikeStep })} />
  </div>;
}

// a labelled slider with its value beside the label. Arrows step by one, Page Up and Down by more, Home and End go to the ends
// (native range keys); a double-click puts the default back. A disabled one keeps
// its place, so nothing in the card moves.
export function Slider({ id, label, min, max, value, shown, text, help, disabled, onChange, onReset }: {
  id: string; label: string; min: number; max: number; value: number;
  shown: string;              // the readout
  text?: string;              // the value as a screen reader says it, when it is not the position
  disabled?: boolean;
  help?: string;              // the longer text, in a tip disabled?: boolean;
  onChange: (n: number) => void; onReset: () => void;
}) {
  return <div className="cull-field cull-slider">
    <div className="cull-slider-head">
      <Labeled help={help && <CullHelp id={`${id}-hint`} label={label}>{help}</CullHelp>}>
        <label htmlFor={id} className="cull-label">{label}</label></Labeled>
      <output htmlFor={id} className="cull-slider-value">{shown}</output>
    </div>
    <input id={id} type="range" min={min} max={max} step={1} value={value} disabled={disabled}
           aria-valuetext={text ?? shown} aria-describedby={help ? `${id}-hint` : undefined}
           onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => { if (!disabled) onReset(); }} />
  </div>;
}

// a slider over named steps: the step's name beside the label, a tick per step, and what the
// step does in the label's tip. Every name is laid in one grid cell and only the current one
// shown, so nothing moves when the step changes. Keys are the native range's.
export function StepSlider({ id, label, prefix, names, step, disabled, onChange, onReset }: {
  id: string; label: string; prefix: string; names: readonly string[]; step: number; disabled?: boolean;
  onChange: (i: number) => void; onReset: () => void;
}) {
  const name = t(`${prefix}.${names[step]}`);
  return <div className="cull-field cull-slider">
    <div className="cull-slider-head">
      <Labeled help={<CullHelp id={`${id}-hint`} label={label}>{t(`${prefix}.${names[step]}Hint`)}</CullHelp>}>
        <label htmlFor={id} className="cull-label">{label}</label></Labeled>
      <output htmlFor={id} className="cull-slider-value cull-stack">
        {names.map((n, i) => <span key={n} className={i === step ? "on" : ""} aria-hidden={i !== step}>{t(`${prefix}.${n}`)}</span>)}
      </output>
    </div>
    <input id={id} type="range" min={0} max={names.length - 1} step={1} value={step} disabled={disabled}
           aria-valuetext={name} aria-describedby={`${id}-hint`}
           onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => { if (!disabled) onReset(); }} />
    <div className="cull-ticks" aria-hidden="true">{names.map((n) => <i key={n} />)}</div>
  </div>;
}
