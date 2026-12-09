// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Custom HSL color adjustments (shared between the main HSL / Color panel and
// Masks -> HSL): lets the user pick colors from the photo, toggle/remove each
// chip, adjust Hue / Saturation / Lightness / Uniformity, and refine or re-pick
// the color range.
import { Eye, EyeOff, Plus, RotateCcw, X } from "lucide-react";
import type { CustomHslColor, Value } from "./bindings";
import { ColorRangeSection } from "./ColorRangeSection";
import type { Control } from "./manifest";
import { channelActive, type Range } from "./masks";
import { channelTint, hueRgb } from "./ParametricEditor";
import { formatNumber, t } from "./i18n";

export type CustomHslPickMode = "add" | "repick";

export type CustomHslPanelProps = {
  colors: CustomHslColor[];
  activeIndex: number;
  picking: CustomHslPickMode | null;
  rangePreviewPinned: boolean;
  onSelectIndex: (index: number) => void;
  onChange: (colors: CustomHslColor[]) => void;
  onPick: (mode: CustomHslPickMode | null) => void;
  onPreviewToggle: (on: boolean) => void;
  onRangeHover: (on: boolean) => void;
  onTabActive?: (active: boolean) => void;
};

const NEUTRAL_SWATCH = "rgb(140, 140, 140)";

export function customHslSwatch(c: CustomHslColor): string {
  const r = c.range as Range | null | undefined;
  if (r && typeof r === "object") {
    if (r.type === "color") {
      const [cr, cg, cb] = hueRgb(r.hue);
      return `rgb(${cr}, ${cg}, ${cb})`;
    }
    if (r.type === "parametric" && r.channels?.hz && channelActive(r.channels.hz)) {
      const [cr, cg, cb] = channelTint("hz", r.channels.hz);
      return `rgb(${cr}, ${cg}, ${cb})`;
    }
  }
  return NEUTRAL_SWATCH;
}

export function isCustomHslModified(c: CustomHslColor): boolean {
  return c.hue !== 0 || c.saturation !== 0 || c.lightness !== 0 || c.uniformity > 0;
}

const ADJUST_FIELDS = ["hue", "saturation", "lightness", "uniformity"] as const;
const COLOR_RANGE_FIELDS = ["hue", "width", "chroma", "feather"] as const;

export function customHslUndoStep(
  prev: CustomHslColor[],
  next: CustomHslColor[],
  mask?: string | null,
  explicit?: { key: string; label: string },
): { id: string; label: string } | null {
  if (JSON.stringify(prev) === JSON.stringify(next)) return null;
  const scope = mask ? `mask:${mask}` : "global";
  const withScope = (label: string) => (mask ? `${mask}: ${label}` : label);
  if (explicit) return { id: `custom_hsl:${scope}:${explicit.key}`, label: withScope(explicit.label) };
  if (next.length > prev.length) {
    const added = next.find((c) => !prev.some((p) => p.id === c.id)) ?? next[next.length - 1];
    return { id: `custom_hsl:${scope}:add:${added?.id ?? next.length}`, label: withScope(t("fields.history.customHslAdd")) };
  }
  if (next.length < prev.length) {
    const removed = prev.find((p) => !next.some((c) => c.id === p.id)) ?? prev[prev.length - 1];
    return { id: `custom_hsl:${scope}:remove:${removed?.id ?? prev.length}`, label: withScope(t("fields.history.customHslRemove")) };
  }
  const idx = next.findIndex((c, k) => JSON.stringify(c) !== JSON.stringify(prev[k]));
  if (idx < 0) return null;
  const p = prev[idx], c = next[idx];
  if (p.hidden !== c.hidden) {
    return {
      id: `custom_hsl:${scope}:${c.id}:hidden:${c.hidden}`,
      label: withScope(t(c.hidden ? "fields.history.customHslHide" : "fields.history.customHslShow")),
    };
  }
  if (p.ucsHue !== c.ucsHue || p.fulcrum !== c.fulcrum) {
    return { id: `custom_hsl:${scope}:${c.id}:repick:${performance.now()}`, label: withScope(t("fields.history.customHslRepick")) };
  }
  const changedAdjust = ADJUST_FIELDS.filter((f) => p[f] !== c[f]);
  if (changedAdjust.length > 0 && JSON.stringify(p.range) === JSON.stringify(c.range)) {
    if (changedAdjust.length > 1 && !isCustomHslModified(c)) {
      return { id: `custom_hsl:${scope}:${c.id}:reset:${performance.now()}`, label: withScope(t("fields.history.customHslReset")) };
    }
    if (changedAdjust.length === 1) {
      const f = changedAdjust[0];
      return {
        id: `custom_hsl:${scope}:${c.id}:${f}`,
        label: withScope(`${t("fields.customHsl.tab")}: ${t(`fields.customHsl.${f}`)}`),
      };
    }
  }
  if (JSON.stringify(p.range) !== JSON.stringify(c.range)) {
    const pr = p.range as Range | null | undefined;
    const cr = c.range as Range | null | undefined;
    if (pr?.type !== cr?.type) {
      return { id: `custom_hsl:${scope}:${c.id}:range_mode:${performance.now()}`, label: withScope(t("fields.history.customHslRange")) };
    }
    if (pr?.type === "color" && cr?.type === "color") {
      const rf = COLOR_RANGE_FIELDS.filter((f) => pr[f] !== cr[f]);
      if (rf.length === 1) {
        return { id: `custom_hsl:${scope}:${c.id}:range:${rf[0]}`, label: withScope(t("fields.history.customHslRange")) };
      }
    }
    return { id: `custom_hsl:${scope}:${c.id}:parametric`, label: withScope(t("fields.history.customHslRange")) };
  }
  return { id: `custom_hsl:${scope}:${c.id}:edit`, label: withScope(t("fields.customHsl.tab")) };
}

const signedInt = (v: number) => {
  const n = Math.round(v);
  return n > 0 ? `+${n}` : `${n}`;
};
const plainInt = (v: number) => `${Math.round(v)}`;

export function CustomHslSection({
  colors,
  activeIndex,
  disabled,
  picking,
  rangePreviewPinned,
  onSelectIndex,
  onChange,
  onPick,
  onPreviewToggle,
  onRangeHover,
  renderSlider,
}: {
  colors: CustomHslColor[];
  activeIndex: number;
  disabled: boolean;
  picking: CustomHslPickMode | null;
  rangePreviewPinned: boolean;
  onSelectIndex: (index: number) => void;
  onChange: (colors: CustomHslColor[]) => void;
  onPick: (mode: CustomHslPickMode | null) => void;
  onPreviewToggle: (on: boolean) => void;
  onRangeHover: (on: boolean) => void;
  renderSlider: (c: Control, value: number, onChange: (v: number) => void) => React.ReactNode;
}) {
  // every slider here takes the label-over-track layout, so the long range
  // labels and their translations line up with the short ones
  const slider = (c: Control, value: number, change: (v: number) => void) => renderSlider({ ...c, wide: true }, value, change);
  const safeIndex = colors.length ? Math.min(Math.max(0, activeIndex), colors.length - 1) : 0;
  const activeColor = colors[safeIndex] ?? null;

  const updateAt = (idx: number, patch: Partial<CustomHslColor>) => {
    onChange(colors.map((c, k) => (k === idx ? { ...c, ...patch } : c)));
  };

  const removeAt = (idx: number) => {
    const next = colors.filter((_, k) => k !== idx);
    if (picking === "repick" && next.length === 0) onPick(null);
    if (idx < safeIndex) onSelectIndex(safeIndex - 1);
    else if (safeIndex >= next.length) onSelectIndex(Math.max(0, next.length - 1));
    onChange(next);
  };

  const resetActive = () => {
    if (!activeColor) return;
    updateAt(safeIndex, { hue: 0, saturation: 0, lightness: 0, uniformity: 0 });
  };

  return (
    <div className="custom-hsl">
      <div className="custom-hsl-header">
        <div className="custom-hsl-strip" role="list" aria-label={t("fields.customHsl.colorsLabel")}>
          {colors.map((c, i) => {
            const active = i === safeIndex;
            const modified = isCustomHslModified(c);
            const selectLabel = t("fields.customHsl.selectColor", { number: formatNumber(i + 1) });
            const eyeLabel = t(c.hidden ? "fields.customHsl.showColor" : "fields.customHsl.hideColor");
            const removeLabel = t("fields.customHsl.removeColor");
            return (
              <div key={c.id} role="listitem" className={`custom-hsl-chip${active ? " on" : ""}${c.hidden ? " hidden-color" : ""}`}>
                <button type="button" className="custom-hsl-chip-pick" disabled={disabled}
                        aria-pressed={active} aria-label={selectLabel} title={selectLabel}
                        onClick={() => onSelectIndex(i)}>
                  <span className="custom-hsl-swatch" style={{ background: customHslSwatch(c) }} aria-hidden="true" />
                  {modified && <span className="custom-hsl-mod" aria-hidden="true" />}
                </button>
                <button type="button" className={`custom-hsl-chip-btn${c.hidden ? " on" : ""}`} disabled={disabled}
                        aria-pressed={c.hidden} aria-label={eyeLabel} title={eyeLabel}
                        onClick={() => updateAt(i, { hidden: !c.hidden })}>
                  {c.hidden ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                </button>
                <button type="button" className="custom-hsl-chip-btn" disabled={disabled}
                        aria-label={removeLabel} title={removeLabel}
                        onClick={() => removeAt(i)}>
                  <X size={12} aria-hidden="true" />
                </button>
              </div>
            );
          })}
          <button type="button" className={`btn small custom-hsl-add${picking === "add" ? " on" : ""}`}
                  disabled={disabled} aria-pressed={picking === "add"}
                  title={t("fields.customHsl.addHint")}
                  onClick={() => onPick(picking === "add" ? null : "add")}>
            <Plus size={14} aria-hidden="true" />
            <span>{t("fields.customHsl.add")}</span>
          </button>
        </div>
      </div>

      {!activeColor && <div className="note-plain custom-hsl-empty">{t("fields.customHsl.empty")}</div>}

      {activeColor && (
        <>
          <div className="custom-hsl-sliders">
            <div className="custom-hsl-sliders-head">
              <button type="button" className="btn small custom-hsl-reset"
                      disabled={disabled || !isCustomHslModified(activeColor)}
                      title={t("fields.customHsl.resetColorHint")}
                      onClick={resetActive}>
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t("fields.customHsl.resetColor")}</span>
              </button>
            </div>
            {slider({
              id: "custom_hsl_hue", label: t("fields.customHsl.hue"),
              min: -100, max: 100, step: 1, neutral: 0, format: signedInt,
            }, activeColor.hue, (v) => updateAt(safeIndex, { hue: v }))}
            {slider({
              id: "custom_hsl_saturation", label: t("fields.customHsl.saturation"),
              min: -100, max: 100, step: 1, neutral: 0, format: signedInt,
            }, activeColor.saturation, (v) => updateAt(safeIndex, { saturation: v }))}
            {slider({
              id: "custom_hsl_lightness", label: t("fields.customHsl.lightness"),
              min: -100, max: 100, step: 1, neutral: 0, format: signedInt,
            }, activeColor.lightness, (v) => updateAt(safeIndex, { lightness: v }))}
            {slider({
              id: "custom_hsl_uniformity", label: t("fields.customHsl.uniformity"),
              min: 0, max: 100, step: 1, neutral: 0, format: plainInt,
            }, activeColor.uniformity, (v) => updateAt(safeIndex, { uniformity: v }))}
          </div>

          <ColorRangeSection
            key={activeColor.id}
            ranges={activeColor.range ? [activeColor.range as unknown as Range] : []}
            allowOff={false}
            disabled={disabled}
            picking={picking === "repick"}
            renderSlider={slider}
            onChange={(next) => updateAt(safeIndex, { range: (next[0] ?? null) as unknown as Value })}
            onPick={(on) => onPick(on ? "repick" : null)}
            previewPinned={rangePreviewPinned}
            onPreviewToggle={onPreviewToggle}
            onRangeHover={onRangeHover}
            idPrefix="hsl_range"
            title={t("fields.customHsl.range")}
            pickLabel={t("fields.customHsl.repickRange")}
            defaultColor={{ type: "color", hue: activeColor.ucsHue, width: 0.04, feather: 0.04, chroma: 0.002 }}
          />
        </>
      )}
    </div>
  );
}
