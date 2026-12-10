import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Minus, Plus, RefreshCw } from "lucide-react";
import type { CameraSettings, Setting, SettingChange, SettingKey } from "./bindings";
import { formatNumber, t } from "./i18n";

// the tiles, in order: the icon / caption key, the setting and its label
const properties = [
  ["shutter", "Shutter", "shutterLabel"],
  ["aperture", "Aperture", "apertureLabel"],
  ["iso", "Iso", "isoLabel"],
  ["white_balance", "Wb", "wbLabel"],
  ["focus_mode", "FocusMode", "focusModeLabel"],
  ["drive_mode", "Drive", "driveModeLabel"],
  ["high_res", "HighRes", "highResLabel"],
  ["metering", "Metering", "meteringLabel"],
] as const;

const icons: Record<string, ReactNode> = {
  shutter: <><circle cx="12" cy="13" r="8" /><path d="M12 13V9M10 2h4" /></>,
  aperture: <><circle cx="12" cy="12" r="9" /><path d="M12 3l3 8M21 12l-8 3M12 21l-3-8M3 12l8-3" /></>,
  focus_mode: <><path d="M5 9V5h4M15 5h4v4M19 15v4h-4M9 19H5v-4" /><circle cx="12" cy="12" r="2" /></>,
  drive_mode: <><rect x="4" y="6" width="13" height="12" rx="1.5" /><path d="M9 4h10a1.5 1.5 0 0 1 1.5 1.5V15" /></>,
  high_res: <><rect x="4" y="4" width="16" height="16" rx="1" />
    <path d="M9.3 4v16M14.7 4v16M4 9.3h16M4 14.7h16" /></>,
  metering: <><rect x="3" y="5" width="18" height="14" rx="1.5" /><circle cx="12" cy="12" r="3" />
    <path d="M3 12h4M17 12h4M12 5v2M12 17v2" /></>,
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

const focusModes: Record<number, string> = {
  0x0001: "mf",
  0x0002: "saf",
  0x8001: "safMf",
  0x8002: "caf",
  0x8003: "cafTr",
  0x8004: "presetMf",
  0x8005: "cafMf",
  0x8006: "cafTrMf",
  0x8007: "starryAf",
  0x8008: "starryAfMf",
};

const driveModes: Record<number, string> = {
  0x0001: "single",
  0x0021: "silentSingle",
  0x0002: "seqH",
  0x0003: "seqL",
  0x0007: "sequential",
  0x0027: "silentSeq",
  0x0028: "sh1",
  0x0029: "sh2",
  0x0043: "proCap",
  0x0048: "proCapSh1",
  0x0049: "proCapSh2",
  0x0004: "timer12",
  0x0005: "timer2",
  0x0024: "silentTimer2",
  0x0006: "customTimer",
};

const meteringModes: Record<number, string> = {
  0x8001: "esp",
  0x0002: "center",
  0x0004: "spot",
  0x8011: "spotHi",
  0x8012: "spotSh",
};

const signedEv = (v: number) => (v >= 0x8000 ? v - 0x10000 : v);

function formatEv(v: number) {
  const ev = signedEv(v);
  if (ev === 0) return formatNumber(0, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (ev > 0 ? "+" : "") + formatNumber(ev / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

// OM codes are decimal numbers, formatted by key
function display(property: SettingKey, value: number) {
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
    case "Wb":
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
    case "Ev":
      return formatEv(value);
    case "FocusMode":
      return focusModes[value] ? t("app.omExposure.focus." + focusModes[value])
        : formatNumber(value, { useGrouping: false });
    case "Drive":
      return driveModes[value] ? t("app.omExposure.drive." + driveModes[value])
        : formatNumber(value, { useGrouping: false });
    case "Metering":
      return meteringModes[value] ? t("app.omExposure.metering." + meteringModes[value])
        : formatNumber(value, { useGrouping: false });
    default:
      return formatNumber(value, { useGrouping: false });
  }
}

const modeKeys: Record<number, string> = {
  1: "manual",
  2: "program",
  3: "aperturePriority",
  4: "shutterPriority",
};

type Numeric = { current: number; choices: number[] };

// an OM setting: its codes are decimal numbers
const numeric = (setting: Setting | undefined): Numeric | null =>
  setting ? { current: Number(setting.current.code), choices: setting.choices.map(c => Number(c.code)) } : null;

export function CameraControls({ disabled, busy, refresh = 0, onUpdate }: {
  disabled: boolean;
  busy: boolean;
  // changes when the camera's settings were changed elsewhere (a bracketed run): read them again
  refresh?: number;
  onUpdate: (change: SettingChange | null) => Promise<CameraSettings>;
}) {
  const [exposure, setExposure] = useState<CameraSettings>();
  const [error, setError] = useState(false);
  const initialRead = useRef(false);
  const update = useCallback(async (change: SettingChange | null) => {
    setError(false);
    try {
      const result = await onUpdate(change);
      setExposure(result);
      setError(!result.confirmed || result.settings.length === 0);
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

  const seenRefresh = useRef(refresh);
  useEffect(() => {
    if (seenRefresh.current === refresh) return;
    seenRefresh.current = refresh;
    void update(null);
  }, [refresh, update]);

  const readLabel = t(busy ? "app.omExposure.reading" : "app.omExposure.read");
  const setting = (key: SettingKey) => exposure?.settings.find(s => s.key === key);
  const mode = numeric(setting("Mode"))?.current;
  const modeName = mode == null ? null : modeKeys[mode] ? t("app.omExposure." + modeKeys[mode]) : formatNumber(mode);
  const modeBadge = mode == null || modeName === null ? null
    : modeKeys[mode] ? t("app.omExposure.letter." + modeKeys[mode]) : modeName;

  const evComp = numeric(setting("Ev"));
  const evChoices = evComp
    ? [...new Set(evComp.choices.includes(evComp.current) ? evComp.choices : [evComp.current, ...evComp.choices])]
      .sort((a, b) => signedEv(a) - signedEv(b))
    : [];
  const evIndex = evComp ? Math.max(0, evChoices.indexOf(evComp.current)) : 0;
  const evLocked = disabled || busy || !evComp?.choices.length;
  const evMin = evChoices.length > 1 ? signedEv(evChoices[0]) / 1000 : -5;
  const evMax = evChoices.length > 1 ? signedEv(evChoices[evChoices.length - 1]) / 1000 : 5;
  const evMinLabel = formatNumber(evMin, { maximumFractionDigits: 1 });
  const evMaxLabel = (evMax > 0 ? "+" : "") + formatNumber(evMax, { maximumFractionDigits: 1 });

  return <section className="om-exposure" aria-label={t("app.omExposure.legend")} aria-busy={busy}>
    <header className="om-exposure-header">
      {modeBadge !== null && modeName !== null && <div className="om-exposure-mode" role="img"
        aria-label={t("app.omExposure.mode", { mode: modeName })}
        title={t("app.omExposure.mode", { mode: modeName })}>{modeBadge}</div>}
      {evComp ? <div className="om-ev-bar" role="group" aria-label={t("app.omExposure.evLabel")}>
        <button type="button" className="tool om-ev-step"
          aria-label={t("app.omExposure.evDecrease")} title={t("app.omExposure.evDecrease")}
          disabled={evLocked || evIndex <= 0}
          onClick={() => evIndex > 0 && void update({ key: "Ev", code: String(evChoices[evIndex - 1]) })}>
          <Minus size={14} aria-hidden="true" />
        </button>
        <div className="om-ev-track">
          <div className="om-ev-scale">
            <span aria-hidden="true">{evMinLabel}</span>
            <span className="om-ev-current" title={t("app.omExposure.evValue", { value: formatEv(evComp.current) })}>
              {formatEv(evComp.current)}
            </span>
            <span aria-hidden="true">{evMaxLabel}</span>
          </div>
          <input type="range" min={0} max={Math.max(0, evChoices.length - 1)} step={1} value={evIndex}
            aria-label={t("app.omExposure.evLabel")}
            aria-valuetext={t("app.omExposure.evValue", { value: formatEv(evComp.current) })}
            disabled={evLocked || evChoices.length <= 1}
            onChange={event => {
              const idx = Number(event.target.value);
              if (idx >= 0 && idx < evChoices.length && evChoices[idx] !== evComp.current) {
                void update({ key: "Ev", code: String(evChoices[idx]) });
              }
            }} />
        </div>
        <button type="button" className="tool om-ev-step"
          aria-label={t("app.omExposure.evIncrease")} title={t("app.omExposure.evIncrease")}
          disabled={evLocked || evIndex >= evChoices.length - 1}
          onClick={() => evIndex < evChoices.length - 1
            && void update({ key: "Ev", code: String(evChoices[evIndex + 1]) })}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </div> : <strong>{t("app.omExposure.legend")}</strong>}
      <button type="button" className={exposure ? "tool om-exposure-read" : "btn om-exposure-read"}
        aria-label={readLabel} title={readLabel} disabled={disabled || busy} onClick={() => void update(null)}>
        {exposure ? <RefreshCw size={15} aria-hidden="true" /> : readLabel}
      </button>
    </header>
    {error && <div role="status">{t("app.omExposure.failed")}</div>}
    {exposure && <fieldset className="om-exposure-values" aria-label={t("app.omExposure.legend")}
      disabled={disabled || busy}>
      {properties.map(([key, property, label]) => {
        const setting = numeric(exposure.settings.find(s => s.key === property));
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
            onChange={event => void update({ key: property, code: event.target.value })}>
            {values.map(value => <option key={value} value={value} disabled={!setting.choices.includes(value)}>
              {display(property, value)}
            </option>)}
          </select>
        </label>;
      })}
    </fieldset>}
  </section>;
}
