// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the pieces an Advanced card for the old Color balance adds to its sliders,
// after colorbalance.c gui_init, set_visible_widgets and gui_changed: the
// color control choice (HSL, RGBL or both), a hue and saturation slider
// pair for each block, the photo pickers and the two auto optimizers.
// ModuleCard puts them between the card's sliders; the math is in
// colorbalance.ts. a picker is one click or drag on the photo, so the patches
// the optimizers use are kept until the photo changes, the card closes or
// the module is reset (gui_reset)
import { useEffect, useRef, useState } from "react";
import { Choice, Slider } from "./Controls";
import { PipetteIcon } from "./icons";
import { fieldText } from "./fieldText";
import settings from "./settings";
import { HUE_TRACK } from "./hsl";
import type { AdvancedState } from "./session";
import {
  blockFromHsl, BLOCKS, colorFromPatches, contrastFulcrum, factorFromLuma, freshPatches, hueSaturation, lumaFromPatches,
  neutralize, optimizeColor, optimizeLuma, SAT_SOFT_MAX, saturationStops, type Block, type LabRange, type Patches,
} from "./colorbalance";

export type ColorControls = "HSL" | "RGBL" | "BOTH";
const KEY = "immage.colorbalance.controls";
// the choice is a darktablerc setting there; HSL by default. the card keeps the
// red, green and blue sliders it always had, so it starts at both
const loadControls = (): ColorControls => {
  const v = settings.get(KEY);
  return v === "HSL" || v === "RGBL" || v === "BOTH" ? v : "BOTH";
};

export type PickRange = (apply: (range: LabRange | null) => void) => void;

export function useColorBalanceTools({ state, photo, open, onFields, onPick }: {
  state: AdvancedState; photo: object | null | undefined; open: boolean;
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string) => void;
  onPick?: PickRange;
}) {
  const [controls, setControlsState] = useState<ColorControls>(loadControls);
  const [, bump] = useState(0);
  const patches = useRef<Patches>(freshPatches());
  const params = state.params, defaults = state.defaults;
  const P = (path: string) => params[path] ?? defaults[path] ?? 0;
  const forget = () => { patches.current = freshPatches(); bump((n) => n + 1); };
  useEffect(forget, [photo, open]);
  const setControls = (v: ColorControls) => { settings.set(KEY, v); setControlsState(v); };
  // each picker applies its result to the module and, as color_picker_apply
  // ends, refreshes the optimizers' labels
  const pick = (id: string, run: (range: LabRange) => Record<string, number> | null) => onPick?.((range) => {
    if (!range) return;
    const edit = run(range);
    if (edit) onFields(edit, false, `colorbalance-${id}:${performance.now()}`);
    bump((n) => n + 1);
  });
  return {
    controls, setControls, patches: patches.current, forget, P, canPick: Boolean(onPick),
    showRgb: controls !== "HSL", showHsl: controls !== "RGBL",
    neutralize: (b: Block) => pick(`neutralize-${b}`, (r) => neutralize(b, r, P, patches.current)),
    factor: (b: Block) => pick(`${b}-factor`, (r) => factorFromLuma(b, r, P, patches.current)),
    fulcrum: () => pick("grey", (r) => contrastFulcrum(r, P)),
    luma: () => pick("optimize-luma", (r) => optimizeLuma(r, P, patches.current)),
    color: () => pick("neutralize-colors", (r) => optimizeColor(r, P, patches.current)),
  };
}
export type ColorBalanceTools = ReturnType<typeof useColorBalanceTools>;

export function ColorControlsChoice({ tools }: { tools: ColorBalanceTools }) {
  const index = { HSL: 0, RGBL: 1, BOTH: 2 };
  const names: ColorControls[] = ["HSL", "RGBL", "BOTH"];
  return (
    <Choice control={{ id: "adv:colorbalance:controls", label: fieldText("color control sliders"), kind: "choice", inline: true,
                       min: 0, max: 2, step: 1, format: String,
                       options: [[fieldText("HSL"), 0], [fieldText("RGBL"), 1], [fieldText("both"), 2]] }}
            value={index[tools.controls]} neutral={2} values={{}} disabled={false}
            onChange={(v) => tools.setControls(names[v] ?? "BOTH")} />
  );
}

export function PickButton({ id, label, disabled, onClick }: { id: string; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn ch-pick-btn" data-control-id={id} disabled={disabled}
            onClick={onClick} title={label} aria-label={label}>
      <PipetteIcon />
    </button>
  );
}

// the hue and saturation sliders of one block, after set_HSL_sliders and
// HSL_CALLBACK. only the RGB factors are saved: the sliders show what the
// factors give, except after one of them was moved, which keeps its value
// (a saturation of 0 has no hue to read back)
export function ColorBalanceHueSat({ block, tools, state, disabled, onFields }: {
  block: Block; tools: ColorBalanceTools; state: AdvancedState; disabled: boolean;
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string) => void;
}) {
  const rgb = [1, 2, 3].map((c) => tools.P(`${block}[${c}]`)) as [number, number, number];
  const [held, setHeld] = useState<{ hue: number; sat: number } | null>(null);
  const derived = hueSaturation(rgb);
  const from = held ? blockFromHsl(block, held.hue, held.sat) : null;
  const shown = held && from && [1, 2, 3].every((c, i) => Math.abs(from[`${block}[${c}]`] - rgb[i]) < 1e-4) ? held : derived;
  const set = (hue: number, sat: number) => {
    setHeld({ hue, sat });
    onFields(blockFromHsl(block, hue, sat), true, `colorbalance-${block}-hsl`);
  };
  const [grey, full] = saturationStops(shown.hue);
  return (
    <>
        <Slider control={{ id: `adv:colorbalance:${block}-hue`, label: fieldText("Hue"), kind: "slider", min: 0, max: 360, step: 0.01,
                           format: (v) => `${v.toFixed(2)}°`, track: HUE_TRACK, note: fieldText("select the hue") }}
                value={shown.hue} neutral={0} values={state.params} disabled={disabled} onChange={(v) => set(v, shown.sat)} />
      {tools.canPick && (
        <PickButton id={`adv:colorbalance:pick-${block}-neutralize`} label={fieldText("pick color")}
                    disabled={disabled || !state.enabled} onClick={() => tools.neutralize(block)} />
      )}
      <Slider control={{ id: `adv:colorbalance:${block}-saturation`, label: fieldText("Saturation"), kind: "slider", min: 0,
                         max: Math.max(SAT_SOFT_MAX[block], shown.sat), step: 0.01, typed: { max: 100 }, format: (v) => `${v.toFixed(2)}%`,
                         track: `linear-gradient(to right, ${grey}, ${full})`, note: fieldText("select the saturation") }}
              value={shown.sat} neutral={0} values={state.params} disabled={disabled} onChange={(v) => set(shown.hue, v)} />
    </>
  );
}

export function ColorBalanceOptimizers({ tools, state, disabled }: { tools: ColorBalanceTools; state: AdvancedState; disabled: boolean }) {
  if (!tools.canPick) return null;
  const off = disabled || !state.enabled;
  const lumaLabel = fieldText(lumaFromPatches(tools.patches) ? "optimize luma from patches" : "optimize luma");
  const colorLabel = fieldText(colorFromPatches(tools.patches) ? "neutralize colors from patches" : "neutralize colors");
  return (
    <>
      <div className="module-card-section">{fieldText("Auto optimizers")}</div>
      <button type="button" className="btn module-action-btn" data-control-id="adv:colorbalance:optimize-luma" disabled={off}
              title={`${lumaLabel}: ${fieldText("fit the whole histogram and center the average luma")}`}
              aria-label={lumaLabel} onClick={tools.luma}>
        <PipetteIcon />
      </button>
      <button type="button" className="btn module-action-btn" data-control-id="adv:colorbalance:neutralize-colors" disabled={off}
              title={`${colorLabel}: ${fieldText("optimize the RGB curves to remove color casts")}`}
              aria-label={colorLabel} onClick={tools.color}>
        <PipetteIcon />
      </button>
    </>
  );
}

export { BLOCKS };
