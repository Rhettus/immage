// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Which sliders a mask offers, for the Masks panel and the assistant's mask
// tools (mcp/masks.ts) alike
import { BANDS, choiceShows, detailControlIds, MASK_MODULE_CHOICES, RANGES, type Values } from "./manifest";
import { neutralLocal, type Mask } from "./masks";

// the adjustments in the main panel's groups and order: Basic's, then Detail
export const LOCAL_GROUPS: [string, string[]][] = [
  ["White Balance", ["l_temp", "l_tint"]],
  ["Tone", ["l_exposure", "l_contrast", "l_highlights", "l_shadows", "l_whites", "l_blacks"]],
  ["Presence", ["l_texture", ...detailControlIds("l_detail_texture"), "l_clarity", ...detailControlIds("l_detail_clarity"), "l_dehaze", "l_hue", "l_saturation"]],
  ["HSL", BANDS.flatMap(([b]) => [`l_hsl_hue_${b}`, `l_hsl_sat_${b}`, `l_hsl_lum_${b}`])],
  ["Color Grading", RANGES.flatMap(([r]) => [`l_cg_${r}_hue`, `l_cg_${r}_sat`, `l_cg_${r}_lum`])],
  // Sharpening as this mask's module has it
  ["Detail", ["l_sharpness", "l_usm", "l_noise", "l_defringe"]],
];
// in black and white a mask's modules run after the conversion (the
// engine's _named_instance() puts them after the mask anchor), so these
// find only gray: hue, saturation and HSL do nothing, and white balance
// only tints, which the mask's Color Grading does better
const MONO_HIDDEN = new Set(["l_temp", "l_tint", "l_hue", "l_saturation",
                             ...BANDS.flatMap(([b]) => [`l_hsl_hue_${b}`, `l_hsl_sat_${b}`, `l_hsl_lum_${b}`])]);
export const MONO_GROUPS = LOCAL_GROUPS.map(([t, ids]) => [t, ids.filter((id) => !MONO_HIDDEN.has(id))] as [string, string[]])
  .filter(([, ids]) => ids.length > 0);

// the sliders shown for a mask holding `values`, on a photo holding `photo`
export const maskSliderIds = (mono: boolean, photo: Values, values: Values): string[] =>
  (mono ? MONO_GROUPS : LOCAL_GROUPS).flatMap(([, ids]) => ids)
    .filter((id) => choiceShows(id, { ...photo, ...values })
      && !(id === "l_contrast" && values.mod_contrast === 2) && !(id === "l_saturation" && values.mod_saturation === 2));

// whether Reset Mask Adjustments has anything to reset; tool choices are kept
export const maskHasAdjustments = (m: Mask) => {
  const neutral = neutralLocal();
  const choices = new Set(MASK_MODULE_CHOICES.map((c) => c.control));
  return !!m.extra?.length || !!m.customHsl?.length || Object.entries(neutral).some(([id, v]) => !choices.has(id) && (m.values[id] ?? v) !== v);
};
