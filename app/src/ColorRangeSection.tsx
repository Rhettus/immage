// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Shared color-range limiting UI used by Fill & Blur (with an "Off" mode) and
// Custom HSL (always limiting to a picked color or parametric range).
import { useEffect, useState } from "react";
import { Eye } from "lucide-react";
import type { Control } from "./manifest";
import { channelActive, rangeChannels, type ColorRange, type ParametricRange, type Range } from "./masks";
import { DROPPER, ParametricEditor } from "./ParametricEditor";
import { t } from "./i18n";
import { SegmentedControl } from "./SegmentedControl";

type Limit = "off" | "color" | "custom";

// a skin tone's hue (JzCzhz, 0-1), where a range starts before a pick
export const DEFAULT_COLOR_RANGE: ColorRange = { type: "color", hue: 0.1, width: 0.04, feather: 0.04, chroma: 0.002 };

const noop = () => {};
const pct = (v: number) => `${Math.round(v)}`;

export type ColorRangeSectionProps = {
  ranges: Range[];
  allowOff?: boolean;
  disabled: boolean;
  picking: boolean;
  renderSlider: (c: Control, value: number, onChange: (v: number) => void) => React.ReactNode;
  onChange: (ranges: Range[]) => void;
  onPick: (on: boolean) => void;
  previewPinned: boolean;
  onPreviewToggle: (on: boolean) => void;
  onRangeHover: (on: boolean) => void;
  idPrefix?: string;
  title?: string;
  pickLabel?: string;
  defaultColor?: ColorRange;
};

export function ColorRangeSection({
  ranges,
  allowOff = true,
  disabled,
  picking,
  renderSlider,
  onChange,
  onPick,
  previewPinned,
  onPreviewToggle,
  onRangeHover,
  idPrefix = "fill",
  title,
  pickLabel,
  defaultColor = DEFAULT_COLOR_RANGE,
}: ColorRangeSectionProps) {
  // a custom range with no channel set limits nothing, and reads back as none
  const [chosen, setChosen] = useState<Limit>(allowOff ? "off" : "color");
  const color = ranges.find((r): r is ColorRange => r.type === "color");
  const custom = ranges.find((r): r is ParametricRange => r.type === "parametric");
  const limit: Limit = custom ? "custom" : color ? "color"
    : allowOff ? (chosen === "color" ? "off" : chosen)
    : (chosen === "custom" ? "custom" : "color");
  const activeColor = color ?? (allowOff ? undefined : defaultColor);
  const canPreview = !disabled && (!!color || Object.values(custom?.channels ?? {}).some(channelActive));
  useEffect(() => () => onRangeHover(false), [onRangeHover]);

  const choose = (next: Limit) => {
    setChosen(next);
    if (next === "off") { onChange([]); onPick(false); }
    else if (next === "color") onChange([color ?? defaultColor]);
    else onChange(color ? [{ type: "parametric", channels: rangeChannels(color) }] : []);
  };

  const modes: readonly Limit[] = allowOff ? (["off", "color", "custom"] as const) : (["color", "custom"] as const);
  const modeLabel = (l: Limit) => allowOff
    ? t(`fields.heal.fillblur.limit.${l}`)
    : t(`fields.customHsl.rangeMode.${l}`);
  const modeHint = (l: Limit) => allowOff
    ? t(`fields.heal.fillblur.limit.${l}.hint`)
    : t(`fields.customHsl.rangeMode.${l}.hint`);
  const dropperLabel = pickLabel ?? t("fields.heal.fillblur.pickRange");
  const dropperRow = (
    <div className="heal-row">
      <button type="button" className={`pm-tool${picking ? " on" : ""}`} disabled={disabled}
              data-spot-picker aria-pressed={picking}
              title={dropperLabel} aria-label={dropperLabel}
              onClick={() => onPick(!picking)}>{DROPPER}</button>
      <span>{dropperLabel}</span>
    </div>
  );

  return (
    <div onPointerEnter={(e) => { if (e.pointerType !== "touch") onRangeHover(true); }}
         onPointerLeave={() => onRangeHover(false)} onPointerCancel={() => onRangeHover(false)}>
      <div className="heal-row">
        <span>{title ?? t("fields.heal.fillblur.limit")}</span>
        {limit !== "off" && (
          <button type="button" className={`pm-tool${canPreview && previewPinned ? " on" : ""}`} disabled={!canPreview}
                  aria-pressed={canPreview && previewPinned} title={t("fields.heal.fillblur.previewRange")}
                  aria-label={t("fields.heal.fillblur.previewRange")} onClick={() => onPreviewToggle(!previewPinned)}>
            <Eye size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <SegmentedControl
        className="heal-mode"
        label={title ?? t("fields.heal.fillblur.limit")}
        disabled={disabled}
        value={limit}
        onChange={choose}
        options={modes.map((l) => ({ value: l, label: modeLabel(l), title: modeHint(l) }))}
      />
      {!allowOff && dropperRow}
      {limit === "color" && activeColor && (
        <>
          {allowOff && dropperRow}
          {renderSlider({ id: `${idPrefix}_hue`, label: t("fields.text.Hue"), min: 0, max: 360, step: 1, neutral: 0,
                          format: (v) => `${Math.round(v)}°` },
                        activeColor.hue * 360, (v) => onChange([{ ...activeColor, hue: (v % 360) / 360 }]))}
          {renderSlider({ id: `${idPrefix}_hue_range`, label: t("fields.text.Hue Range"), min: 0, max: 100, step: 1,
                          neutral: (0.04 - 0.005) / 0.00445, format: pct },
                        (activeColor.width - 0.005) / 0.00445, (v) => onChange([{ ...activeColor, width: 0.005 + v * 0.00445 }]))}
          {renderSlider({ id: `${idPrefix}_chroma`, label: t("fields.text.Minimum Chroma"), min: 0,
                          max: Math.max(100, Math.ceil(activeColor.chroma * 1000)), step: 0.1, neutral: 2,
                          format: (v) => v.toFixed(1) },
                        activeColor.chroma * 1000, (v) => onChange([{ ...activeColor, chroma: v / 1000 }]))}
          {renderSlider({ id: `${idPrefix}_smooth`, label: t("fields.text.Smoothness"), min: 0, max: 100, step: 1, neutral: 19,
                          format: pct },
                        (activeColor.feather - 0.002) / 0.002, (v) => onChange([{ ...activeColor, feather: 0.002 + v * 0.002 }]))}
        </>
      )}
      {limit === "custom" && (
        <ParametricEditor range={custom ?? { type: "parametric", channels: {} }} picked={null} showing={false} setting={null}
                          disabled={disabled} renderSlider={renderSlider} pickers={false}
                          onChange={(channels) => onChange([{ type: "parametric", channels }])}
                          onShow={noop} onSet={noop} onTab={noop} />
      )}
    </div>
  );
}
