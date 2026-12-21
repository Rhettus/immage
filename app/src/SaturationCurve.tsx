// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// darktable's saturation curve (satcurvergb) as its two curves: across, how
// saturated a color is; up, more of the channel than it had, down, less
import { useState } from "react";
import { SegmentedControl } from "./SegmentedControl";
import { PointCurve } from "./PointCurve";
import { SAT_CHANNELS, SATCURVE_NEUTRAL, satPointsOf, satPointValues, type SatChannel, type Values } from "./manifest";
import { PipetteIcon } from "./icons";
import { t } from "./i18n";

export type PickedSatSample = { mean: number; min: number; max: number };

export function SaturationCurve({ values, disabled, enabled = true, picked = null, histogramBins = null, onPick, onChange, module, heading = true }: {
  values: Values; disabled: boolean; enabled?: boolean;
  picked?: PickedSatSample | null;
  histogramBins?: number[] | null;
  onPick?: () => void;
  onChange: (entries: [string, number][]) => void;
  heading?: boolean;          // false on an Advanced card, whose header has the name and reset
  module?: React.ReactNode;   // the ModuleSwitch beside the name
}) {
  const [channel, setChannel] = useState<SatChannel>(0);
  const pickedRange: [number, number, number] | null = picked ? [picked.mean, picked.min, picked.max] : null;
  const tabs = <SegmentedControl size="small" label={t("fields.saturationCurve.channel")} disabled={disabled}
    value={channel} onChange={(v) => setChannel(v as SatChannel)}
    options={SAT_CHANNELS.map((label, c) => ({ value: c as SatChannel, label }))} />;
  return <div className="contrast-equalizer saturation-curve">
    {heading && <div className="equalizer-heading"><span className="name">{t("fields.saturationCurve.title")}{module}</span><button disabled={disabled}
      onClick={() => onChange(Object.entries(SATCURVE_NEUTRAL))}>{t("fields.reset")}</button></div>}
    {onPick ? (
      <div className="module-curve-bar">
        {tabs}
        <div className="module-curve-pickers">
          <button
            type="button"
            className="btn ch-pick-btn"
            data-control-id="adv:pick-satcurvergb"
            disabled={!enabled}
            title={t("darktable.pick.saturation.from.image.5cb632dda6")}
            aria-label={t("darktable.pick.saturation.from.image.5cb632dda6")}
            onClick={onPick}
          >
            <PipetteIcon />
          </button>
        </div>
      </div>
    ) : tabs}
    <PointCurve key={channel} points={satPointsOf(values, channel)} disabled={disabled} histogram={null}
                histogramBins={histogramBins}
                pickedRange={pickedRange}
                guide="flat" label={t("fields.saturationCurve.graph", { channel: SAT_CHANNELS[channel] })}
                onChange={(pts) => onChange(Object.entries(satPointValues(pts, channel)))} />
    <div className="equalizer-scale"><span>{t("fields.saturationCurve.muted")}</span><span>{t("fields.saturationCurve.saturated")}</span></div>
    <div className="equalizer-hint">
      {channel === 0 ? t("fields.saturationCurve.hint.saturation") : t("fields.saturationCurve.hint.brightness")}
      {" "}{t("fields.curve.pointHint")}
    </div>
  </div>;
}
