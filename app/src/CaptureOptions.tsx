// SPDX-License-Identifier: GPL-3.0-or-later
// Tethering's capture options: the button beside the shutter and its popover
// (self-timer, shots and interval, bracketing). Design:
// notes/tethering-capture-options-design.md.
import { createPortal } from "react-dom";
import { SlidersHorizontal } from "lucide-react";
import { menuKeys, useCardMenu } from "./cardMenu";
import { formatNumber, t } from "./i18n";
import { NumberField } from "./NumberField";
import {
  BRACKETS, MAX_INTERVAL, MAX_SHOTS, STEPS, TIMERS, isSequence, type CaptureOptions as Options,
} from "./captureSequence";

const stepKeys: Record<number, string> = {
  1: "app.tethering.captureStep.third", 2: "app.tethering.captureStep.twoThirds",
  3: "app.tethering.captureStep.one", 6: "app.tethering.captureStep.two", 9: "app.tethering.captureStep.three",
};

function Segments<T extends number>({ label, values, value, text, onPick }: {
  label: string; values: readonly T[]; value: T; text: (v: T) => string; onPick: (v: T) => void;
}) {
  return <div className="om-opt-row">
    <span className="om-opt-label">{label}</span>
    <div className="segmented small" role="group" aria-label={label}>
      {values.map(v => <button key={v} type="button" className={v === value ? "active" : undefined}
        aria-pressed={v === value} onClick={() => onPick(v)}>{text(v)}</button>)}
    </div>
  </div>;
}

export function CaptureOptionsButton({ options, disabled, onChange, allowBracket = true }: {
  options: Options; allowBracket?: boolean; disabled: boolean; onChange: (next: Options) => void;
}) {
  const { at, toggle, box, menu } = useCardMenu();
  const set = (patch: Partial<Options>) => onChange({ ...options, ...patch });
  const label = t(isSequence(options) ? "app.tethering.captureOptionsOn" : "app.tethering.captureOptions");
  return <span className="om-opt-box" ref={box}>
    <button type="button" className={`btn om-opt-button${at ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={!!at}
      aria-label={label} title={label} disabled={disabled} onClick={e => toggle(e, true)}>
      <SlidersHorizontal size={18} aria-hidden="true" />
      {isSequence(options) && <span className="om-shutter-badge" aria-hidden="true" />}
    </button>
    {at && createPortal(
      <div ref={menu} className="context-menu om-opt-menu" role="dialog" aria-label={t("app.tethering.captureOptions")}
        style={{ position: "fixed", left: at.x, top: at.y, maxHeight: "70vh", overflowY: "auto" }} onKeyDown={menuKeys}>
        <Segments label={t("app.tethering.captureTimer")} values={TIMERS} value={options.timer as typeof TIMERS[number]}
          text={v => v === 0 ? t("app.tethering.captureOff") : t("app.tethering.captureSeconds", { value: formatNumber(v) })}
          onPick={timer => set({ timer })} />
        <div className="om-opt-row">
          <label className="om-opt-label" htmlFor="om-opt-shots">
            {t(options.bracket > 0 ? "app.tethering.captureSets" : "app.tethering.captureShots")}
          </label>
          <NumberField id="om-opt-shots" className="om-opt-number" integer min={1} max={MAX_SHOTS}
            value={options.shots} onChange={shots => set({ shots })} />
        </div>
        {options.shots > 1 && <div className="om-opt-row">
          <label className="om-opt-label" htmlFor="om-opt-interval">{t("app.tethering.captureInterval")}</label>
          <NumberField id="om-opt-interval" className="om-opt-number" integer min={0} max={MAX_INTERVAL}
            value={options.interval} onChange={interval => set({ interval })} />
        </div>}
        {allowBracket && <Segments label={t("app.tethering.captureBracket")} values={BRACKETS} value={options.bracket as typeof BRACKETS[number]}
          text={v => v === 0 ? t("app.tethering.captureOff") : formatNumber(v)}
          onPick={bracket => set({ bracket })} />}
        {allowBracket && options.bracket > 0 && <Segments label={t("app.tethering.captureStepLabel")} values={STEPS}
          value={options.step as typeof STEPS[number]} text={v => t(stepKeys[v])} onPick={step => set({ step })} />}
      </div>, document.body)}
  </span>;
}
