import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Minus, Plus, RefreshCw } from "lucide-react";
import type { CameraSettings, Setting, SettingChange, SettingKey, SettingValue } from "./bindings";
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

function formatEvLabel(ev: number, minimumFractionDigits = 0) {
  return (ev > 0 ? "+" : "") + formatNumber(ev, { minimumFractionDigits, maximumFractionDigits: 1 });
}

function display(property: SettingKey, { code, text }: SettingValue) {
  if (text !== null) return text;
  // The native OM driver supplies decimal codes whose units depend on the property.
  const value = Number(code);
  if (!Number.isFinite(value)) return code;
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
      return formatEvLabel(signedEv(value) / 1000, 1);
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

function displayedChoices({ current, choices }: Setting) {
  const unique = new Map(choices.map(choice => [choice.code, choice]));
  unique.set(current.code, current);
  return [...unique.values()];
}

export function CameraControls({ disabled, busy, refresh = 0, onUpdate }: {
  disabled: boolean;
  busy: boolean;
  // changes when the camera's settings were changed elsewhere (a bracketed run): read them again
  refresh?: number;
  onUpdate: (change: SettingChange | null) => Promise<CameraSettings>;
}) {
  const [exposure, setExposure] = useState<CameraSettings>();
  const [error, setError] = useState(false);
  const seenRefresh = useRef<number | undefined>(undefined);
  const update = useCallback(async (change: SettingChange | null) => {
    setError(false);
    try {
      const result = await onUpdate(change);
      setExposure(result);
      setError(!result.confirmed);
    } catch {
      setExposure(undefined);
      setError(true);
    }
  }, [onUpdate]);

  useEffect(() => {
    if (disabled || busy || seenRefresh.current === refresh) return;
    seenRefresh.current = refresh;
    void update(null);
  }, [disabled, busy, refresh, update]);

  const readLabel = t(busy ? "app.omExposure.reading" : "app.omExposure.read");
  const setting = (key: SettingKey) => exposure?.settings.find(s => s.key === key);
  const mode = setting("Mode")?.current;
  const modeKey = mode?.text === null ? modeKeys[Number(mode.code)] : undefined;
  const modeName = modeKey ? t("app.omExposure." + modeKey) : mode && display("Mode", mode);
  const modeBadge = modeKey ? t("app.omExposure.letter." + modeKey) : modeName;

  const ev = setting("Ev");
  const evChoices = ev ? displayedChoices(ev) : [];
  if (ev?.current.text === null) {
    evChoices.sort((a, b) => signedEv(Number(a.code)) - signedEv(Number(b.code)));
  }
  const evIndex = evChoices.findIndex(choice => choice.code === ev?.current.code);
  const evLabel = ev ? t("app.omExposure.evValue", { value: display("Ev", ev.current) }) : undefined;
  const evWritable = ev?.writable && evChoices.length > 1 && ev.choices.some(choice => choice.code !== ev.current.code);
  const updateEv = (index: number) => {
    const choice = evChoices[index];
    if (choice && choice.code !== ev?.current.code) void update({ key: "Ev", code: choice.code });
  };
  const tiles = properties.flatMap(([key, property, label]) => {
    const value = setting(property);
    return value ? [{ key, property, label, value }] : [];
  });

  return <section className="om-exposure" aria-label={t("app.omExposure.legend")} aria-busy={busy}>
    <header className="om-exposure-header">
      {modeBadge && modeName && <div className={mode?.text === null ? "om-exposure-mode" : "om-exposure-mode om-exposure-mode-text"} role="img"
        aria-label={t("app.omExposure.mode", { mode: modeName })}
        title={t("app.omExposure.mode", { mode: modeName })}>{modeBadge}</div>}
      {ev && (evWritable ? <div className="om-ev-bar" role="group" aria-label={t("app.omExposure.evLabel")}>
        <button type="button" className="tool om-ev-step"
          aria-label={t("app.omExposure.evDecrease")} title={t("app.omExposure.evDecrease")}
          disabled={disabled || busy || evIndex <= 0}
          onClick={() => updateEv(evIndex - 1)}>
          <Minus size={14} aria-hidden="true" />
        </button>
        <div className="om-ev-track">
          <div className="om-ev-scale">
            <span aria-hidden="true">{display("Ev", evChoices[0])}</span>
            <span className="om-ev-current" aria-hidden="true" title={evLabel}>
              {display("Ev", ev.current)}
            </span>
            <span aria-hidden="true">{display("Ev", evChoices[evChoices.length - 1])}</span>
          </div>
          <input type="range" min={0} max={evChoices.length - 1} step={1} value={evIndex}
            aria-label={t("app.omExposure.evLabel")}
            aria-valuetext={evLabel}
            disabled={disabled || busy}
            onChange={event => updateEv(Number(event.target.value))} />
        </div>
        <button type="button" className="tool om-ev-step"
          aria-label={t("app.omExposure.evIncrease")} title={t("app.omExposure.evIncrease")}
          disabled={disabled || busy || evIndex >= evChoices.length - 1}
          onClick={() => updateEv(evIndex + 1)}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </div> : <strong>{evLabel}</strong>)}
      {!ev && <strong>{t("app.omExposure.legend")}</strong>}
      <button type="button" className={exposure ? "tool om-exposure-read" : "btn om-exposure-read"}
        aria-label={readLabel} title={readLabel} disabled={disabled || busy} onClick={() => void update(null)}>
        {exposure ? <RefreshCw size={15} aria-hidden="true" /> : readLabel}
      </button>
    </header>
    {error && <div role="status">{t("app.omExposure.failed")}</div>}
    {tiles.length > 0 && <fieldset className="om-exposure-values" aria-label={t("app.omExposure.legend")}
      disabled={disabled || busy}>
      {tiles.map(({ key, property, label, value }) => {
        const selectable = value.writable && value.choices.length > 0;
        const name = t("app.omExposure." + label);
        const icon = icons[key];
        const Tile = selectable ? "label" : "div";
        return <Tile key={key} className="om-exposure-row">
          {icon
            ? <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
            : <span className="om-exposure-caption" aria-hidden="true">
              {t(key === "iso" ? "app.omExposure.isoLabel" : "app.omExposure.wbShort")}
            </span>}
          {!selectable && <span className="sr-only">{name}</span>}
          <span className="om-exposure-value" aria-hidden={selectable} title={display(property, value.current)}>
            {display(property, value.current)}
          </span>
          {selectable && <select className="om-exposure-select" aria-label={name} value={value.current.code}
            onChange={event => void update({ key: property, code: event.target.value })}>
            {displayedChoices(value).map(choice => <option key={choice.code} value={choice.code}
              disabled={!value.choices.some(option => option.code === choice.code)}>
              {display(property, choice)}
            </option>)}
          </select>}
        </Tile>;
      })}
    </fieldset>}
  </section>;
}
