// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's Remove panel, Heal and Clone, with Fill and Blur beside them:
// the brush for new spots, the selected spot's own settings, the layers of
// fill and blur spots and the settings each layer's spots share, which spots
// show, and Visualize Spots, all under Spots; and Generative remove below
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Check, Plus, RotateCcw } from "lucide-react";
import { TOOL_ICONS } from "./MasksPanel";
import { RemoveButton } from "./RemoveButton";
import { keys } from "./keys";
import type { EnhanceRemoval, InPlaceRemoval } from "./bindings";
import type { Control } from "./manifest";
import { DROPPER } from "./ParametricEditor";
import { FillSection } from "./FillSection";
import type { ShowSpots, SpotTool } from "./SpotOverlay";
import { FILL_LAYERS, fillColorHsl, fillColorRgb, hasSource, type FillSettings, type Spot } from "./spots";
import { formatNumber, t } from "./i18n";
import { Collapse } from "./Collapse";
import { GroupHeading } from "./GroupHeading";
import { PanelHead } from "./PanelCard";
import { loadClosedSections, toggleClosedSection } from "./layoutPrefs";
import { SegmentedControl } from "./SegmentedControl";

const MODES = ["heal", "clone", "fill", "blur"] as const;

// the panel's two folding sections, kept with the panels' sections
const SPOTS = "heal/spots", GENERATIVE = "heal/generative";

// how Generative remove's selection is made
export type RemoveTool = "brush" | "object";

// a stored color as darktable's swatch shows it: the values as they are
const swatch = (c: [number, number, number] | null | undefined) =>
  c ? `rgb(${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255)).join(",")})` : "transparent";

export function HealPanel({ tool, spots, selection, onSelect, show, showOverlay, onShowOverlay, visualize, disabled, fill, picking, renderSlider,
                            onTool, onSpot, onDeselect, onDelete, onClear, onShow, onVisualize, onFill, onPick, rangePreviewPinned, onRangePreviewToggle, onRangeHover, fillHidden, onFillHidden,
                            layers, activeLayer, onActiveLayer, onAddLayer, onRemoveLayer,
                            onGenerativeRemove, generativeBusy, generativePreview, modelInstalled, aiBusy,
                            removeTool, onRemoveTool, removeErase, onRemoveErase, hasRemoval, removalObjects, removeFinding, removalCopy, removalSaved, onClearRemoval, coveringSpots, onDeleteCovering,
                            onDismissGenerative, onOpenModelPreferences, onApply, canApply, generativeApplying, appliedRemovals, undoDisabled, onUndoRemoval,
                            inPlace, inPlaceRemovals, onUndoInPlace }: {
  tool: SpotTool; spots: Spot[]; selection: number[]; onSelect: (index: number) => void; show: ShowSpots; visualize: number | null; disabled: boolean;
  showOverlay: boolean;
  onShowOverlay: (show: boolean) => void;
  fill: FillSettings;                       // what the active layer's fill and blur spots share
  layers: FillSettings[];
  activeLayer: number;
  onActiveLayer: (layer: number) => void;
  onAddLayer: () => void;
  onRemoveLayer: (layer: number) => void;
  onGenerativeRemove: () => void;           // previews the fill of the whole removal selection
  generativeBusy: boolean;
  generativePreview: boolean;
  modelInstalled: boolean | null;
  removeTool: RemoveTool | null;            // what adds to the removal selection; null is the Heal brush
  onRemoveTool: (tool: RemoveTool | null) => void;
  removeErase: boolean;
  onRemoveErase: (erase: boolean) => void;
  hasRemoval: boolean;
  removalObjects: number | null;            // AI objects selected; null once an area was painted
  removeFinding: boolean;                   // the busy state is a search for an object
  removalCopy: { name: string; update: boolean } | null; // the file the preview would be saved in
  removalSaved: string | null;              // the copy a removal was just saved in
  onClearRemoval: () => void;
  coveringSpots: number;                    // spots that would show over the fill
  onDeleteCovering: () => void;
  aiBusy: boolean;
  onDismissGenerative: () => void;
  onOpenModelPreferences: () => void;
  onApply: () => void;                      // bakes the shown preview into a new derivative
  canApply: boolean;                        // a valid preview's retained mask is still current
  appliedRemovals?: EnhanceRemoval[];
  undoDisabled: boolean;
  onUndoRemoval: (id: string) => void;
  generativeApplying: boolean;              // the Apply job is on the engine's export thread
  inPlace?: boolean;                        // Remove edits the photo at once: no preview, no file
  inPlaceRemovals?: InPlaceRemoval[];       // the photo's own, listed after the DNG's
  onUndoInPlace?: (index: number) => void;
  picking: "color" | "range" | null;        // the eyedropper that is on, for a spot's color or the color range
  renderSlider: (c: Control, value: number, onChange: (v: number) => void) => React.ReactNode;
  onTool: (t: SpotTool) => void;
  onDeselect: () => void;
  onFill: (patch: Partial<FillSettings>) => void;
  onPick: (p: "color" | "range" | null) => void;
  rangePreviewPinned: boolean;
  onRangePreviewToggle: (on: boolean) => void;
  onRangeHover: (on: boolean) => void;
  fillHidden: boolean;
  onFillHidden: (hidden: boolean) => void;
  onSpot: (update: (spot: Spot) => Spot, field: string) => void;
  onDelete: () => void;
  onClear: () => void;
  onShow: (v: ShowSpots) => void;
  onVisualize: (v: number | null) => void;
}) {
  const [closed, setClosed] = useState(loadClosedSections);
  const spotsId = useId(), generativeId = useId();
  const [peekRemoval, setPeekRemoval] = useState<string | null>(null);
  const selected = selection.at(-1);
  const sel = selected === undefined ? undefined : spots[selected];
  // with a spot selected, the controls are its own, as in Lightroom; a
  // change is also kept for the next spot
  const mode = sel?.mode ?? tool.mode;
  const size = sel ? (sel.type === "circle" ? sel.r * 2 : sel.size) : tool.size;
  const feather = sel?.feather ?? tool.feather;
  const opacity = sel?.opacity ?? tool.opacity;
  // the selected spot's own fill and blur settings, else the brush's
  const fillMode = sel?.fill_mode ?? tool.fill_mode;
  const fillColor = sel ? sel.fill_color ?? null : tool.fill_color;
  const brightness = sel?.fill_brightness ?? tool.fill_brightness;
  const blurType = sel?.blur_type ?? tool.blur_type;
  const radius = sel?.blur_radius ?? tool.blur_radius;
  const set = (patch: Partial<SpotTool>, applies: (spot: Spot) => boolean = () => true) => {
    onTool({ ...tool, ...patch });
    const { size, ...settings } = patch;
    onSpot((spot) => {
      if (!applies(spot)) return spot;
      if (size === undefined) return { ...spot, ...settings };
      return spot.type === "circle" ? { ...spot, r: size / 2 } : { ...spot, size };
    }, Object.keys(patch)[0]);
  };
  const isFill = (spot: Spot) => spot.mode === "fill";
  const isBlur = (spot: Spot) => spot.mode === "blur";
  // Heal and Clone switch the selected spots, as one tool with two ways
  // of copying. Fill and Blur are different tools, so the mode is the
  // brush's alone: a selected spot of another mode is let go, not changed
  const setMode = (m: Spot["mode"]) => {
    onRemoveTool(null);
    if (hasSource({ mode: m }) && (!sel || hasSource(sel))) {
      set({ mode: m }, (spot) => spot.mode !== m && hasSource(spot));
      return;
    }
    onTool({ ...tool, mode: m });
    if (sel && sel.mode !== m) onDeselect();
  };
  // Hue is a shift of up to 30° either way from the color as it was picked
  // or left, so a skin tone can be nudged finely. the shift lasts while the
  // color is the one it made; a pick or another selection starts at 0
  const [hueEdit, setHueEdit] = useState<{ selection: number[]; made: [number, number, number]; base: number; shift: number }>();
  const [grayColor, setGrayColor] = useState<{ selection: number[]; hue: number }>();
  const grayHue = grayColor?.selection === selection ? grayColor.hue : 0;
  const hsl = fillColor ? fillColorHsl(fillColor, grayHue) : null;
  const same = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-5);
  const edit = hueEdit && hueEdit.selection === selection && fillColor && same(hueEdit.made, fillColor) ? hueEdit : null;
  const hueShift = edit?.shift ?? 0;
  const adjustColor = (field: "hue" | "saturation", value: number) => {
    if (!hsl) return;
    // the hue each color ends at: the primary from its base, the others moved as far
    const base = edit?.base ?? hsl.hue;
    const delta = field === "hue" ? value - hueShift : 0;
    const wrap = (h: number) => ((h % 360) + 360) % 360;
    const primary = fillColorRgb(field === "hue" ? { ...hsl, hue: wrap(base + value) } : { ...hsl, saturation: value });
    setGrayColor({ selection, hue: field === "hue" ? wrap(base + value) : hsl.hue });
    setHueEdit({ selection, made: primary, base, shift: field === "hue" ? value : hueShift });
    onTool({ ...tool, fill_color: primary });
    onSpot((spot) => {
      if (!isFill(spot) || spot.fill_mode === 0 || !spot.fill_color) return spot;
      if (spot === sel) return { ...spot, fill_color: primary };
      const color = fillColorHsl(spot.fill_color, grayHue);
      return { ...spot, fill_color: fillColorRgb(field === "hue" ? { ...color, hue: wrap(color.hue + delta) } : { ...color, saturation: value }) };
    }, field);
  };
  const fills = spots.some((s) => !hasSource(s));
  const fillTool = !hasSource({ mode });
  const layerOf = (s: Spot) => s.layer ?? 0;
  // the spots of the tool in use: heal and clone, or the active layer's
  const listed = spots.map((spot, index) => ({ spot, index }))
    .filter(({ spot }) => fillTool ? !hasSource(spot) && layerOf(spot) === activeLayer : hasSource(spot));
  // a layer as its spots make it: their mode, and the first fill color
  const layerRow = (k: number) => {
    const own = spots.filter((s) => !hasSource(s) && layerOf(s) === k);
    const modes = new Set(own.map((s) => s.mode));
    const color = own.find((s) => s.mode === "fill" && s.fill_mode === 1 && s.fill_color)?.fill_color;
    const kind = !own.length ? t("fields.heal.layer.empty") : modes.size > 1 ? t("fields.heal.layer.mixed")
      : t(`fields.heal.mode.${own[0].mode}`);
    return { count: own.length, color, kind };
  };
  // Remove becomes Save under the pointer: disabled for a moment, so that a
  // second click meant for Remove does not save
  const [justPreviewed, setJustPreviewed] = useState(false);
  useLayoutEffect(() => {
    if (!generativePreview) return;
    setJustPreviewed(true);
    const timer = window.setTimeout(() => setJustPreviewed(false), 500);
    return () => { window.clearTimeout(timer); setJustPreviewed(false); };
  }, [generativePreview]);
  // what is selected, and what a click or stroke does next
  const removalNote = generativePreview
    ? <><b>{t("fields.heal.generative.previewOnly")}</b> {t("fields.heal.generative.previewCheck")}</>
    : removeFinding ? t("fields.heal.generative.looking")
    : hasRemoval ? <>
        <b>{removalObjects === null ? t("fields.heal.generative.areaSelected")
          : t("fields.heal.generative.objectsSelected", { n: removalObjects, count: formatNumber(removalObjects) })}</b>
        {removeTool && <> {t(`fields.heal.generative.${removeTool}More`)}</>}
      </>
    : removeTool ? t(`fields.heal.generative.${removeTool}Hint`) : null;
  // the removals in the enhanced DNG, then those made in place on this photo
  const applied = [
    ...(appliedRemovals ?? []).map((r) => ({ key: r.id, mask: r.mask, undo: () => onUndoRemoval(r.id) })),
    ...(inPlaceRemovals ?? []).map((r, k) => ({ key: `live:${k}`, mask: r.mask, undo: () => onUndoInPlace?.(k) })),
  ];
  const pct = (v: number) => `${Math.round(v)}`;
  const sizeSlider = (id: string) => renderSlider({ id, label: t("fields.heal.size"), min: 0.2, max: 20, step: 0.1, neutral: 3,
                                                    format: (v) => `${v.toFixed(1)}%` }, size * 100, (v) => set({ size: v / 100 }));
  const featherSlider = (id: string) => renderSlider({ id, label: t("fields.heal.feather"), min: 0, max: 100, step: 1, neutral: 50, format: pct },
                                                     feather * 100, (v) => set({ feather: v / 100 }));
  return (
    <div className="panel">
      <PanelHead title={t("fields.heal.title")} />
      <section className="heal-group-head">
        <GroupHeading className="fold" label={t("fields.heal.spots")} open={!closed.has(SPOTS)} controls={spotsId}
                      onToggle={() => { if (picking) onPick(null); setClosed(toggleClosedSection(SPOTS)); }} />
      </section>
      <Collapse open={!closed.has(SPOTS)}><div id={spotsId}>
      <section>
        <SegmentedControl
          className="heal-mode"
          label={t("fields.heal.title")}
          disabled={disabled}
          value={mode}
          onChange={setMode}
          options={MODES.map((m) => ({
            value: m,
            label: t(`fields.heal.mode.${m}`),
            title: t(`fields.heal.mode.${m}.hint`),
          }))}
        />
        {listed.length > 0 && (
          <fieldset className="heal-selection" disabled={disabled}>
            <legend>{t("fields.heal.selection")}</legend>
            <div className="heal-selection-list">
              {listed.map(({ spot, index }) => (
                <label className={`heal-row${index === selected ? " primary" : ""}`} key={index}>
                  <input type="checkbox" checked={selection.includes(index)} onChange={() => onSelect(index)} />
                  <span>{t("fields.heal.selectionItem", {
                    mode: t(`fields.heal.mode.${spot.mode}`), number: formatNumber(index + 1),
                  })}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {sizeSlider("spot_size")}
        {featherSlider("spot_feather")}
        {renderSlider({ id: "spot_opacity", label: t("fields.heal.opacity"), min: 0, max: 100, step: 1, neutral: 100, format: pct },
                      opacity * 100, (v) => set({ opacity: v / 100 }))}
        {mode === "fill" && (
          <>
            <div className="heal-row">
              <span>{t("fields.heal.fill.with")}</span>
              <SegmentedControl
                className="heal-mode"
                label={t("fields.heal.fill.with")}
                disabled={disabled}
                value={fillMode}
                onChange={(v) => set({ fill_mode: v }, isFill)}
                options={([1, 0] as const).map((v) => ({
                  value: v,
                  label: v === 1 ? t("fields.heal.fill.color") : t("fields.heal.fill.erase"),
                  title: v === 1 ? t("fields.heal.fill.color.hint") : t("fields.heal.fill.erase.hint"),
                }))}
              />
            </div>
            {fillMode === 1 && (
              <div className="heal-row">
                <span>{t("fields.heal.fill.colorLabel")}</span>
                <span className="heal-swatch" style={{ background: swatch(fillColor) }}
                      title={fillColor ? fillColor.map((v) => v.toFixed(3)).join(", ") : t("fields.heal.fill.fromPhoto")} />
                <button type="button" className={`pm-tool${picking === "color" ? " on" : ""}`} disabled={disabled}
                        data-spot-picker aria-pressed={picking === "color"}
                        title={t("fields.heal.fill.pick")} aria-label={t("fields.heal.fill.pick")}
                        onClick={() => onPick(picking === "color" ? null : "color")}>{DROPPER}</button>
              </div>
            )}
            {fillMode === 1 && hsl && (
              <>
                {renderSlider({ id: "spot_fill_hue", label: t("fields.heal.fill.hue"), min: -30, max: 30, step: 0.1,
                                neutral: 0, format: (v) => `${v > 0 ? "+" : ""}${formatNumber(v, { maximumFractionDigits: 1 })}°` },
                              hueShift, (v) => adjustColor("hue", v))}
                {renderSlider({ id: "spot_fill_saturation", label: t("fields.heal.fill.saturation"), min: 0, max: 100, step: 1,
                                neutral: 0, format: (v) => formatNumber(v / 100, { style: "percent" }) },
                              hsl.saturation * 100, (v) => adjustColor("saturation", v / 100))}
              </>
            )}
            {renderSlider({ id: "spot_fill_brightness", label: t("fields.heal.fill.brightness"), min: -100, max: 100, step: 1,
                            neutral: 0, format: pct }, brightness * 100, (v) => set({ fill_brightness: v / 100 }, isFill))}
          </>
        )}
        {mode === "blur" && (
          <>
            <div className="heal-row">
              <span>{t("fields.heal.blur.type")}</span>
              <SegmentedControl
                className="heal-mode"
                label={t("fields.heal.blur.type")}
                disabled={disabled}
                value={blurType}
                onChange={(v) => set({ blur_type: v }, isBlur)}
                options={([0, 1] as const).map((v) => ({
                  value: v,
                  label: v === 0 ? t("fields.heal.blur.gaussian") : t("fields.heal.blur.bilateral"),
                  title: v === 0 ? t("fields.heal.blur.gaussian.hint") : t("fields.heal.blur.bilateral.hint"),
                }))}
              />
            </div>
            {renderSlider({ id: "spot_blur_radius", label: t("fields.heal.blur.radius"), min: 0.1, max: 200, step: 0.1, neutral: 10,
                            format: (v) => v.toFixed(1) }, radius, (v) => set({ blur_radius: v }, isBlur))}
          </>
        )}
        {!removeTool && <div className="note-plain">
          {sel ? hasSource(sel) ? t("fields.heal.selected.hint") : t("fields.heal.selected.fillHint")
            : mode === "fill" ? t("fields.heal.empty.fillHint") : mode === "blur" ? t("fields.heal.empty.blurHint")
            : t("fields.heal.empty.hint")}
        </div>}
        <div className="heal-actions">
          <button className="btn small" disabled={disabled || !sel} onClick={onDelete}>{selection.length > 1 ? t("fields.heal.deleteSelected") : t("fields.heal.delete")}</button>
          <button className="btn small" disabled={disabled || !spots.length} onClick={onClear}>
            {t("fields.heal.clearAll")}{spots.length ? ` (${spots.length})` : ""}</button>
        </div>
      </section>
      {(fillTool || fills) && (
        <section>
          <div className="heal-sub heal-layers-title">
            <span title={t("fields.heal.layers.hint")}>{t("fields.heal.layers")}</span>
            <button type="button" className="pm-tool" disabled={disabled || layers.length >= FILL_LAYERS}
                    title={t("fields.heal.layer.add")} aria-label={t("fields.heal.layer.add")} onClick={onAddLayer}>
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="heal-layers" role="radiogroup" aria-label={t("fields.heal.layers")}>
            {layers.map((_, k) => {
              const row = layerRow(k);
              return (
                <div key={k} className={`heal-layer${k === activeLayer ? " on" : ""}`}>
                  <button type="button" role="radio" aria-checked={k === activeLayer} disabled={disabled}
                          onClick={() => onActiveLayer(k)}>
                    <span className="heal-layer-swatch" style={{ background: row.color ? swatch(row.color) : undefined }} aria-hidden="true" />
                    <span className="heal-layer-name">{t("fields.heal.layer.name", { number: formatNumber(k + 1) })}</span>
                    <span className="heal-layer-kind">{row.kind}{row.count ? ` · ${t("fields.heal.layer.spots", { n: row.count, count: formatNumber(row.count) })}` : ""}</span>
                  </button>
                  {layers.length > 1 && (
                    <RemoveButton label={t("fields.heal.layer.remove", { number: formatNumber(k + 1) })} disabled={disabled}
                                  onClick={() => onRemoveLayer(k)} />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {(fillTool || fills) && (
        <FillSection fill={fill} disabled={disabled} picking={picking === "range"} renderSlider={renderSlider}
                     onFill={onFill} onPick={(on) => onPick(on ? "range" : null)} previewPinned={rangePreviewPinned}
                     onPreviewToggle={onRangePreviewToggle} onRangeHover={onRangeHover}
                     effectHidden={fillHidden} canCompare={fills} onEffectHidden={onFillHidden} />
      )}
      <section>
        <div className="heal-show">
          <span title={t("fields.heal.show.hint")}>{t("fields.heal.show")}</span>
          <SegmentedControl
            className="heal-mode"
            label={t("fields.heal.show")}
            disabled={disabled}
            value={show}
            onChange={onShow}
            options={(["always", "selected", "never"] as const).map((v) => ({
              value: v,
              label: t(`fields.heal.show.${v}`),
              title: t(`fields.heal.show.${v}.hint`),
            }))}
          />
        </div>
        <label className="toggle">
          <span>{t("fields.heal.showOverlay")}</span>
          <input type="checkbox" className="switch" checked={show !== "never" && showOverlay}
                 disabled={disabled || show === "never"} onChange={(e) => onShowOverlay(e.target.checked)} />
        </label>
        <label className="toggle">
          <span>{t("fields.heal.visualize")}</span>
          <input type="checkbox" className="switch" checked={visualize !== null} disabled={disabled}
                 onChange={(e) => onVisualize(e.target.checked ? 50 : null)} />
        </label>
        {visualize !== null && renderSlider({ id: "spot_vis", label: t("fields.heal.threshold"), min: 0, max: 100, step: 1,
                                              neutral: 50, format: pct }, visualize, (v) => onVisualize(v))}
      </section>
      </div></Collapse>
      <div className="heal-generative" aria-busy={generativeBusy}
           data-model-installed={modelInstalled === null ? "unknown" : String(modelInstalled)}>
      <section className="heal-group-head heal-generative-head">
        {/* folding puts the tool away: a click on the photo must not go on
            adding to a selection that is out of sight. A preview keeps its
            tool, whose lock on the photo a new spot would otherwise break */}
        <GroupHeading className="fold" label={t("fields.heal.generative.title")} open={!closed.has(GENERATIVE)} controls={generativeId}
                      onToggle={() => {
                        if (removeTool && !closed.has(GENERATIVE) && !generativeBusy && !generativePreview) onRemoveTool(null);
                        setClosed(toggleClosedSection(GENERATIVE));
                      }} />
        {modelInstalled === false && (
          <button type="button" className="btn small" disabled={disabled} onClick={onOpenModelPreferences}>
            {t("fields.heal.generative.modelSetup")}
          </button>
        )}
        {hasRemoval && !generativePreview && (
          <button type="button" className="module-card-reset" title={t("fields.heal.generative.clear")}
                  aria-label={t("fields.heal.generative.clear")} disabled={disabled || generativeBusy} onClick={onClearRemoval}>
            <RotateCcw size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        )}
      </section>
      <Collapse open={!closed.has(GENERATIVE)}><section id={generativeId}>
        {/* choosing the tool in hand again puts it away */}
        <SegmentedControl<RemoveTool | "">
          className="choice heal-remove-tool"
          label={t("fields.heal.generative.title")}
          disabled={disabled || generativeBusy || aiBusy || generativePreview}
          value={removeTool ?? ""}
          onChange={(tool) => onRemoveTool(!tool || removeTool === tool ? null : tool)}
          options={(["brush", "object"] as const).map((tool) => ({
            value: tool,
            title: t(`fields.heal.generative.${tool}Hint`),
            label: <>
              <span className="icon-label-icon" data-icon={tool} aria-hidden="true">{TOOL_ICONS[tool]}</span>
              <span className="icon-label-text">{t(`fields.heal.generative.${tool}`)}</span>
            </>,
          }))}
        />
        {removeTool === "brush" && !generativePreview && (
          <SegmentedControl
            className="heal-mode heal-remove-mode"
            label={t("fields.heal.generative.brush")}
            disabled={disabled || generativeBusy}
            value={removeErase ? "erase" : "add"}
            onChange={(v) => onRemoveErase(v === "erase")}
            options={[
              { value: "add", label: t("fields.masks.add"), title: t("fields.heal.generative.addHint") },
              { value: "erase", label: t("fields.heal.generative.erase"), title: keys(t("fields.heal.generative.eraseHint")) },
            ]}
          />
        )}
        {/* the removal brush is the spots' brush: its size is set here too,
            as Spots may be folded */}
        {removeTool === "brush" && !generativePreview && <>
          {sizeSlider("removal_size")}
          {featherSlider("removal_feather")}
        </>}
        {coveringSpots > 0 && (
          <div className="heal-covering">
            <p className="note-plain" role="status">{t("fields.heal.generative.covering", { n: coveringSpots, count: formatNumber(coveringSpots) })}</p>
            <button type="button" className="btn small" disabled={disabled || generativeBusy} onClick={onDeleteCovering}>
              {t("fields.heal.generative.deleteCovering", { n: coveringSpots })}
            </button>
          </div>
        )}
        {removalSaved && !hasRemoval && !generativePreview && (
          <p className="note-plain heal-saved" role="status"><Check size={14} aria-hidden="true" />
            <span>{t("fields.heal.generative.saved", { name: removalSaved })}</span></p>
        )}
        {removalNote && <p className="note-plain" role="status">{removalNote}</p>}
        {inPlace && !generativePreview && (removeTool || hasRemoval) && (
          <p className="note-plain">{t("fields.heal.generative.inPlaceNote")}</p>
        )}
        {/* one button, whose label is always the next step */}
        <button type="button" className="btn primary heal-go" data-heal-go={generativePreview ? "save" : "remove"}
                title={!generativePreview ? t(inPlace ? "fields.heal.generative.inPlaceHint" : "fields.heal.generative.removeHint") : removalCopy?.update ? undefined : t("fields.heal.generative.applyHint")}
                disabled={disabled || generativeBusy || (generativePreview ? !canApply || justPreviewed : aiBusy || !hasRemoval)}
                onClick={() => {
                  if (!generativePreview) onGenerativeRemove();
                  else onApply();
                }}>
          {generativeBusy && !removeFinding && <span className="assistant-spinner" aria-hidden="true" />}
          {generativeApplying && !inPlace ? t("fields.heal.generative.saving")
            : generativeBusy && !removeFinding ? t("fields.heal.generative.busy")
            : generativePreview ? t(removalCopy?.update ? "fields.heal.generative.update" : "fields.heal.generative.save")
            : !hasRemoval ? t("fields.heal.generative.remove")
            : removalObjects === null ? t("fields.heal.generative.removeSelection")
            : t("fields.heal.generative.removeObjects", { n: removalObjects, count: formatNumber(removalObjects) })}
        </button>
        {generativePreview && (
          <>
            <button type="button" className="btn heal-go" disabled={generativeBusy} onClick={onDismissGenerative}>
              {t("fields.heal.generative.back")}
            </button>
            {removalCopy && (
              <p className="note-plain heal-copy">
                {t(removalCopy.update ? "fields.heal.generative.updates" : "fields.heal.generative.creates", { name: removalCopy.name })}
                <br />{t("fields.heal.generative.originalUnchanged")}
              </p>
            )}
          </>
        )}
        {!!applied.length && (
          <>
            <div className="heal-sub">{t("app.enhance.removals")}</div>
            <div className="heal-layers">
              {applied.map((removal, index) => {
                const number = formatNumber(index + 1);
                return (
                  <div key={removal.key} onMouseEnter={() => setPeekRemoval(removal.key)}
                       onMouseLeave={() => setPeekRemoval(null)}
                       onFocus={() => setPeekRemoval(removal.key)} onBlur={() => setPeekRemoval(null)}>
                    <div className="heal-layer" tabIndex={0}>
                      <span className="heal-layer-kind">{t("app.enhance.removal", { number })}</span>
                      <RemoveButton label={t("app.enhance.undoRemoval", { number })}
                                    disabled={disabled || undoDisabled} onClick={removal.undo} />
                    </div>
                    {peekRemoval === removal.key && <img className="heal-removal-mask"
                      src={`data:image/png;base64,${removal.mask}`} alt={t("app.enhance.removalMask", { number })} />}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section></Collapse>
      </div>
    </div>
  );
}
