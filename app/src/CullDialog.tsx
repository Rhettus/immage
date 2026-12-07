// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Auto Cull's setup: what to look for and how hard. Run closes the dialog; the
// analysis goes on in the activity line (background.ts runCull), which names
// the photo it is on and stops it. The starting values are the ones last used.
// Every field is always here and a field that does not apply is disabled, so
// the dialog never changes size (the Fine-tune disclosure aside, closed at the start).
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CullSettings } from "./bindings";
import { loadCullDefaults, storeCullDefaults } from "./cullDefaults";
import { BLUR_NAMES, clipExtra, clipHintKey, DEFAULT_SETTINGS, effectiveTier, TIERS, SIMILARITY_DISPLAY_NAMES, flipStep, stepIndex, stepValue, RATIOS, SHOOT_TYPES, toSettings, withLook, withPreset, type CullDefaults, type CullPreset } from "./cullModel";
import { formatNumber, t } from "./i18n";

export function CullDialog({ count, pairs, selected, label, preset, clipReady, clipMissing, carry, onSetUpClip, onRun, onClose }: {
  count: number;              // photos in the scope
  pairs: number;              // how many of them are a RAW with its JPEG, counted as one
  selected: boolean;          // the scope is the selection, not the whole listing
  label: string;              // the folder's name, for the heading
  preset: CullPreset;         // which row or menu item opened it
  clipReady: boolean;         // the CLIP model is installed, so Very accurate can run
  clipMissing: number | null; // how many photos have no stored embedding yet (null: still counting)
  carry: boolean;             // the folder's last cull has changes of the user's to keep: the checkbox is shown
  onSetUpClip: () => void;    // closes the dialog and opens Preferences at the AI models
  onRun: (settings: CullSettings, keepMine: boolean, rules: { min: number | null; max: number | null } | null) => void;
  onClose: () => void;
}) {
  const [v, setV] = useState<CullDefaults>(() => withPreset(loadCullDefaults(), preset));
  const box = useRef<HTMLDivElement>(null);
  // focus goes back to the control that opened the dialog when it closes
  const opener = useRef(document.activeElement as HTMLElement | null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("button.primary")?.focus();
    const back = opener.current;
    return () => { if (back && back.isConnected) back.focus(); };
  }, []);
  const [keepMine, setKeepMine] = useState(true);
  // Keep at least / at most for every set, set once here and applied (one undoable change) when the sets are found
  const [min, setMin] = useState(""), [max, setMax] = useState("");
  const set = (p: Partial<CullDefaults>) => setV((o) => ({ ...o, ...p }));
  const run = () => {
    if (count === 0) return;
    storeCullDefaults(v);
    const lo = min.trim() === "" ? null : Math.floor(Number(min)), hi = max.trim() === "" ? null : Math.floor(Number(max));
    const ok = (n: number | null) => n === null || (Number.isFinite(n) && n >= 1);
    const rules = ok(lo) && ok(hi) && (lo !== null || hi !== null) && !(lo !== null && hi !== null && lo > hi) ? { min: lo, max: hi } : null;
    onRun(toSettings(v, clipReady), carry && keepMine, rules);
  };
  // the last box ticked cannot be cleared, so its checkbox is disabled
  const tier = effectiveTier(v.similarityMode, clipReady);
  const extra = clipExtra(clipMissing ?? count);
  const onlyBlur = v.rejectBlurry && !v.groupLookAlikes, onlyGroups = v.groupLookAlikes && !v.rejectBlurry;
  return <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      const tag = (e.target as HTMLElement).tagName;
      if (e.key === "Enter" && tag !== "SELECT" && tag !== "SUMMARY" && tag !== "BUTTON") { e.preventDefault(); run(); }
    }}>
    <div ref={box} className="modal cull-dialog" role="dialog" aria-modal="true" aria-labelledby="cull-title">
      <div className="modal-head"><h2 id="cull-title">{t("cull.dialog.title")}</h2></div>
      <div className="modal-body">
        <div className="cull-intro">
          <p className="cull-scope">{t(selected ? "cull.dialog.scopeSelection" : "cull.dialog.scopeFolder",
            { n: count, count: formatNumber(count), name: label })}</p>
          {pairs > 0 && <p className="cull-note">{t("cull.dialog.pairs", { count: formatNumber(pairs), n: pairs })}</p>}
          <p className="cull-note">{t("cull.dialog.promise")}</p>
        </div>
        <fieldset className="cull-section cull-look">
          <legend className="cull-h">{t("cull.dialog.look")}</legend>
          <label className="cull-check"><input type="checkbox" checked={v.rejectBlurry} disabled={onlyBlur} aria-describedby="cull-blur-use-hint"
            onChange={(e) => setV((o) => withLook(o, "rejectBlurry", e.target.checked))} />
            <span><span className="cull-check-name">{t("cull.dialog.useBlur")}</span>
              <span className="cull-check-hint" id="cull-blur-use-hint">{t("cull.dialog.useBlurHint")}</span></span></label>
          <label className="cull-check"><input type="checkbox" checked={v.groupLookAlikes} disabled={onlyGroups} aria-describedby="cull-groups-use-hint"
            onChange={(e) => setV((o) => withLook(o, "groupLookAlikes", e.target.checked))} />
            <span><span className="cull-check-name">{t("cull.dialog.useGroups")}</span>
              <span className="cull-check-hint" id="cull-groups-use-hint">{t("cull.dialog.useGroupsHint")}</span></span></label>
        </fieldset>
        <section className="cull-section" aria-labelledby="cull-tier-label">
          <h3 className="cull-h" id="cull-tier-label">{t("cull.dialog.tier")}</h3>
          <div className="cull-tiers" role="group" aria-labelledby="cull-tier-label">
            {TIERS.map((k) => {
              const blocked = k === "clip" && !clipReady;
              // a blocked button stays focusable so its reason is reachable; it just does nothing
              return <button key={k} type="button" className={tier === k ? "active" : ""} disabled={!v.groupLookAlikes}
                aria-pressed={tier === k} aria-disabled={blocked ? true : undefined} aria-describedby="cull-tier-hint"
                onClick={() => { if (!blocked) set({ similarityMode: k }); }}>{t(`cull.tier.${k}`)}</button>;
            })}
          </div>
          <span id="cull-tier-hint" className="cull-hint cull-stack">
            {TIERS.map((k) => <span key={k} className={tier === k ? "on" : ""} aria-hidden={tier !== k}>
              {t(k === "clip" ? clipHintKey(clipMissing) : `cull.tier.${k}Hint`, { time: t(`cull.tier.time.${extra.unit}`, { n: extra.n }), n: formatNumber(count), missing: formatNumber(clipMissing ?? count) })}</span>)}
          </span>
          {!clipReady && <span className="cull-hint cull-tier-need">{t("cull.tier.needModel")}{" "}
            <button type="button" className="btn small" onClick={onSetUpClip}>{t("cull.tier.setUp")}</button></span>}
        </section>
        <section className="cull-section" aria-labelledby="cull-strict-label">
          <h3 className="cull-h" id="cull-strict-label">{t("cull.dialog.strict")}</h3>
          <div className="cull-field">
            <span id="cull-ratio-label" className="cull-label">{t("cull.dialog.ratio")}</span>
            <div className="segmented cull-ratio" role="group" aria-labelledby="cull-ratio-label">
              {RATIOS.map((k) => <button key={k} type="button" className={v.duplicateRatio === k ? "active" : ""} disabled={!v.groupLookAlikes}
                aria-pressed={v.duplicateRatio === k} onClick={() => set({ duplicateRatio: k })}>{t(`cull.ratio.${k}`)}</button>)}
            </div>
            <span className="cull-hint">{t(`cull.ratio.${v.duplicateRatio}Hint`)}</span>
          </div>
        </section>
        <details className="cull-advanced">
          <summary><ChevronRight className="cull-chev" size={16} aria-hidden="true" />
            <span className="cull-fine-name">{t("cull.dialog.fineTune")}</span>
            <span className="cull-fine-sum">{t("cull.dialog.fineTuneHint")}</span></summary>
          <div className="cull-fine">
            <div className="cull-field">
              <label htmlFor="cull-shoot" className="cull-label">{t("cull.dialog.shoot")}</label>
              <select id="cull-shoot" value={v.shootType} onChange={(e) => set({ shootType: e.target.value })}>
                {SHOOT_TYPES.map((k) => <option key={k} value={k}>{t(`cull.shoot.${k}`)}</option>)}
              </select>
            </div>
            <Slider id="cull-highlights" label={t("cull.dialog.highlights")} min={0} max={100} value={v.highlightPercent}
                    shown={`${v.highlightPercent}%`} low={t("cull.dialog.highlightsLow")} high={t("cull.dialog.highlightsHigh")}
                    onChange={(n) => set({ highlightPercent: n })} onReset={() => set({ highlightPercent: DEFAULT_SETTINGS.highlightPercent })} />
            <StepSlider id="cull-blur" label={t("cull.dialog.blur")} prefix="cull.blur" names={BLUR_NAMES}
                        step={stepIndex(v.blurStep)} disabled={!v.rejectBlurry}
                        onChange={(i) => set({ blurStep: stepValue(i) })}
                        onReset={() => set({ blurStep: DEFAULT_SETTINGS.blurStep })} />
            <StepSlider id="cull-similarity" label={t("cull.dialog.similarity")} prefix="cull.similarity" names={SIMILARITY_DISPLAY_NAMES}
                        step={flipStep(stepIndex(v.lookAlikeStep))} disabled={!v.groupLookAlikes}
                        onChange={(i) => set({ lookAlikeStep: stepValue(flipStep(i)) })}
                        onReset={() => set({ lookAlikeStep: DEFAULT_SETTINGS.lookAlikeStep })} />
          </div>
        </details>
        {v.groupLookAlikes && <div className="cull-rules-row">
          <span className="cull-carry-name">{t("cull.dialog.rules")}</span>
          <div className="cg-limit-row">
            <label>{t("cull.limits.atLeast")}<input type="number" min={1} inputMode="numeric" value={min} placeholder={t("cull.limits.any")} onChange={(e) => setMin(e.target.value)} /></label>
            <label>{t("cull.limits.atMost")}<input type="number" min={1} inputMode="numeric" value={max} placeholder={t("cull.limits.any")} onChange={(e) => setMax(e.target.value)} /></label>
          </div>
          <span className="cull-note">{t("cull.dialog.rulesHint")}</span>
        </div>}
        {carry && <label className="cull-carry">
          <input type="checkbox" checked={keepMine} onChange={(e) => setKeepMine(e.target.checked)} />
          <span><span className="cull-carry-name">{t("cull.carry.option")}</span>
            <span className="cull-note">{t("cull.carry.optionHint")}</span></span></label>}
      </div>
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>{t("dialogs.common.cancel")}</button>
        <button className="btn primary cull-run" disabled={count === 0} onClick={run}>{t("cull.dialog.run")}</button>
      </div>
    </div>
  </div>;
}

// a labelled slider with its value beside the label and what each end means under
// it. Arrows step by one, Page Up and Down by more, Home and End go to the ends
// (native range keys); a double-click puts the default back. A disabled one keeps
// its place, so nothing in the dialog moves.
function Slider({ id, label, min, max, value, shown, text, low, high, hint, disabled, onChange, onReset }: {
  id: string; label: string; min: number; max: number; value: number;
  shown: string;              // the readout
  text?: string;              // the value as a screen reader says it, when it is not the position
  low: string; high: string; hint?: string; disabled?: boolean;
  onChange: (n: number) => void; onReset: () => void;
}) {
  return <div className="cull-field cull-slider">
    <div className="cull-slider-head">
      <label htmlFor={id} className="cull-label">{label}</label>
      <output htmlFor={id} className="cull-slider-value">{shown}</output>
    </div>
    <input id={id} type="range" min={min} max={max} step={1} value={value} disabled={disabled}
           aria-valuetext={text ?? shown} aria-describedby={hint ? `${id}-hint` : undefined}
           onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => { if (!disabled) onReset(); }} />
    <div className="cull-slider-ends" aria-hidden="true"><span>{low}</span><span>{high}</span></div>
    {hint && <span id={`${id}-hint`} className="cull-hint">{hint}</span>}
  </div>;
}

// a slider over named steps: the step's name beside the label, a tick per step, and one
// sentence under it for what the step does. Every name and sentence is laid in one grid
// cell and only the current one shown, so the area is as large as the longest text in the
// language and nothing moves when the step changes. Keys are the native range's.
function StepSlider({ id, label, prefix, names, step, disabled, onChange, onReset }: {
  id: string; label: string; prefix: string; names: readonly string[]; step: number; disabled?: boolean;
  onChange: (i: number) => void; onReset: () => void;
}) {
  const name = t(`${prefix}.${names[step]}`);
  return <div className="cull-field cull-slider">
    <div className="cull-slider-head">
      <label htmlFor={id} className="cull-label">{label}</label>
      <output htmlFor={id} className="cull-slider-value cull-stack">
        {names.map((n, i) => <span key={n} className={i === step ? "on" : ""} aria-hidden={i !== step}>{t(`${prefix}.${n}`)}</span>)}
      </output>
    </div>
    <input id={id} type="range" min={0} max={names.length - 1} step={1} value={step} disabled={disabled}
           aria-valuetext={name} aria-describedby={`${id}-hint`}
           onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => { if (!disabled) onReset(); }} />
    <div className="cull-ticks" aria-hidden="true">{names.map((n) => <i key={n} />)}</div>
    <span id={`${id}-hint`} className="cull-hint cull-stack">
      {names.map((n, i) => <span key={n} className={i === step ? "on" : ""} aria-hidden={i !== step}>{t(`${prefix}.${n}Hint`)}</span>)}
    </span>
  </div>;
}
