// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the settings a photo's Fill and Blur spots share (darktable holds them in
// one retouch instance, which blends as a whole): whether they change color
// only or color and tone, how strongly, and the color they are limited to,
// as a mask's color range is set
import { Eye, EyeOff } from "lucide-react";
import { ColorRangeSection } from "./ColorRangeSection";
import type { Control } from "./manifest";
import type { Range } from "./masks";
import type { FillSettings } from "./spots";
import { t } from "./i18n";
import { SegmentedControl } from "./SegmentedControl";

export function FillSection({ fill, disabled, picking, renderSlider, onFill, onPick, previewPinned, onPreviewToggle, onRangeHover, effectHidden, canCompare, onEffectHidden }: {
  fill: FillSettings;
  disabled: boolean;
  picking: boolean;                         // the eyedropper for the color range is on
  renderSlider: (c: Control, value: number, onChange: (v: number) => void) => React.ReactNode;
  onFill: (patch: Partial<FillSettings>) => void;
  onPick: (on: boolean) => void;
  previewPinned: boolean;
  onPreviewToggle: (on: boolean) => void;
  onRangeHover: (on: boolean) => void;
  effectHidden: boolean;
  canCompare: boolean;
  onEffectHidden: (hidden: boolean) => void;
}) {
  const ranges = fill.ranges as unknown as Range[];
  const set = (patch: Partial<FillSettings>) => onFill(patch);
  const setRanges = (next: Range[]) => set({ ranges: next as unknown as FillSettings["ranges"] });
  const pct = (v: number) => `${Math.round(v)}`;
  return (
    <section>
      <div className="heal-sub">{t("fields.heal.fillblur.title")}</div>
      <div className="heal-row">
        <span>{t("fields.heal.fillblur.affects")}</span>
        <SegmentedControl
          className="heal-mode"
          label={t("fields.heal.fillblur.affects")}
          disabled={disabled}
          value={fill.blend}
          onChange={(b) => set({ blend: b })}
          options={(["chromaticity", "normal"] as const).map((b) => ({
            value: b,
            label: b === "chromaticity" ? t("fields.heal.fillblur.colorOnly") : t("fields.heal.fillblur.colorTone"),
            title: b === "chromaticity" ? t("fields.heal.fillblur.colorOnly.hint") : t("fields.heal.fillblur.colorTone.hint"),
          }))}
        />
      </div>
      <div className="heal-row heal-strength">
        {renderSlider({ id: "fill_strength", label: t("fields.heal.fillblur.strength"), min: 0, max: 100, step: 1, neutral: 100, format: pct },
                      fill.opacity, (v) => set({ opacity: v }))}
        <button type="button" className={`pm-tool${effectHidden ? " on" : ""}`} disabled={disabled || (!canCompare && !effectHidden)}
                aria-pressed={effectHidden} title={t("fields.heal.fillblur.hideEffect")}
                aria-label={t("fields.heal.fillblur.hideEffect")} onClick={() => onEffectHidden(!effectHidden)}>
          {effectHidden ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
        </button>
      </div>
      <ColorRangeSection ranges={ranges} allowOff disabled={disabled} picking={picking}
                         renderSlider={renderSlider} onChange={setRanges} onPick={onPick}
                         previewPinned={previewPinned} onPreviewToggle={onPreviewToggle} onRangeHover={onRangeHover} />
      <div className="note-plain">{t("fields.heal.fillblur.hint")}</div>
    </section>
  );
}
