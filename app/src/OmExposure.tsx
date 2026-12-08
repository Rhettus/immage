import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import type { OmExposure, OmExposureChange, OmExposureProperty } from "./bindings";
import { formatNumber, t } from "./i18n";

const properties = [
  ["shutter", "Shutter", "shutterLabel"],
  ["aperture", "Aperture", "apertureLabel"],
  ["iso", "Iso", "isoLabel"],
  ["white_balance", "WhiteBalance", "wbLabel"],
  ["high_res", "HighRes", "highResLabel"],
] as const;

const icons: Record<string, ReactNode> = {
  shutter: <><circle cx="12" cy="13" r="8" /><path d="M12 13V9M10 2h4" /></>,
  aperture: <><circle cx="12" cy="12" r="9" /><path d="M12 3l3 8M21 12l-8 3M12 21l-3-8M3 12l8-3" /></>,
  high_res: <><rect x="4" y="4" width="16" height="16" rx="1" />
    <path d="M9.3 4v16M14.7 4v16M4 9.3h16M4 14.7h16" /></>,
};

const whiteBalances: Record<number, string> = {
  1: "auto",
  2: "daylight",
  3: "shade",
  4: "cloudy",
  5: "tungsten",
  6: "fluorescent",
  7: "underwater",
  8: "flash",
  13: "custom",
};

function display(property: OmExposureProperty, value: number) {
  switch (property) {
    case "Shutter":
      if (value > 0 && value <= 2_500) {
        return t("app.omExposure.fraction", { denominator: formatNumber(Math.round(10_000 / value)) });
      }
      return t("app.omExposure.seconds", { time: formatNumber(value / 10_000, { maximumFractionDigits: 4 }) });
    case "Aperture":
      return t("app.omExposure.fNumber", { value: formatNumber(value / 10) });
    case "Iso":
      return value === 0xffff ? t("fields.lens.auto") : formatNumber(value, { useGrouping: false });
    case "WhiteBalance":
      if (value >= 9 && value <= 12) {
        return t("app.omExposure.wb.preset", { number: formatNumber(value - 8) });
      }
      return whiteBalances[value] ? t("app.omExposure.wb." + whiteBalances[value])
        : formatNumber(value, { useGrouping: false });
    case "HighRes":
      if (value === 1) return t("app.omExposure.highResOff");
      if (value === 2) return t("app.omExposure.highResTripod");
      if (value === 3) return t("app.omExposure.highResHandheld");
      return formatNumber(value, { useGrouping: false });
  }
}

const modeKeys: Record<number, string> = {
  1: "manual",
  2: "program",
  3: "aperturePriority",
  4: "shutterPriority",
};

export function OmExposureControls({ disabled, busy, onUpdate }: {
  disabled: boolean;
  busy: boolean;
  onUpdate: (change: OmExposureChange | null) => Promise<OmExposure>;
}) {
  const [exposure, setExposure] = useState<OmExposure>();
  const [error, setError] = useState(false);
  const initialRead = useRef(false);
  const update = useCallback(async (change: OmExposureChange | null) => {
    setError(false);
    try {
      const result = await onUpdate(change);
      setExposure(result);
      setError(!result.confirmed
        || !(result.shutter || result.aperture || result.iso || result.white_balance
          || result.high_res || result.mode !== null));
    } catch {
      setExposure(undefined);
      setError(true);
    }
  }, [onUpdate]);

  useEffect(() => {
    if (disabled || busy || initialRead.current) return;
    initialRead.current = true;
    void update(null);
  }, [disabled, busy, update]);

  const readLabel = t(busy ? "app.omExposure.reading" : "app.omExposure.read");
  const mode = exposure?.mode;
  const modeName = mode == null ? null : modeKeys[mode] ? t("app.omExposure." + modeKeys[mode]) : formatNumber(mode);
  const modeBadge = mode == null || modeName === null ? null
    : modeKeys[mode] ? t("app.omExposure.letter." + modeKeys[mode]) : modeName;

  return <section className="om-exposure" aria-label={t("app.omExposure.legend")} aria-busy={busy}>
    <header className="om-exposure-header">
      {modeBadge !== null && modeName !== null && <div className="om-exposure-mode" role="img"
        aria-label={t("app.omExposure.mode", { mode: modeName })}
        title={t("app.omExposure.mode", { mode: modeName })}>{modeBadge}</div>}
      <strong>{t("app.omExposure.legend")}</strong>
      <button className={exposure ? "tool om-exposure-read" : "btn om-exposure-read"}
        aria-label={readLabel} title={readLabel} disabled={disabled || busy} onClick={() => void update(null)}>
        {exposure ? <RefreshCw size={15} aria-hidden="true" /> : readLabel}
      </button>
    </header>
    {error && <div role="status">{t("app.omExposure.failed")}</div>}
    {exposure && <fieldset className="om-exposure-values" aria-label={t("app.omExposure.legend")}
      disabled={disabled || busy}>
      {properties.map(([key, property, label]) => {
        const setting = exposure[key];
        if (!setting) return null;
        const values = setting.choices.includes(setting.current)
          ? setting.choices : [setting.current, ...setting.choices];
        const name = t("app.omExposure." + label);
        const icon = icons[key];
        return <label key={key} className="om-exposure-row">
          {icon
            ? <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
            : <span className="om-exposure-caption" aria-hidden="true">
              {t(key === "iso" ? "app.omExposure.isoLabel" : "app.omExposure.wbShort")}
            </span>}
          <span className="om-exposure-value" aria-hidden="true">{display(property, setting.current)}</span>
          <select className="om-exposure-select" aria-label={name} value={setting.current}
            disabled={!setting.choices.length}
            onChange={event => void update({ property, value: Number(event.target.value) })}>
            {values.map(value => <option key={value} value={value} disabled={!setting.choices.includes(value)}>
              {display(property, value)}
            </option>)}
          </select>
        </label>;
      })}
    </fieldset>}
  </section>;
}
