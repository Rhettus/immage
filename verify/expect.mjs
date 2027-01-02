// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what moving each control should do to the photo. a control not named
// here is still tested: moved 60% of the way to each end of its range, it
// must change the frame. what is here adds:
//   values   the values to try, in place of the 60% ones
//   with     other controls set first, as the control needs them (a hue
//            needs a saturation); the frame they make is what it is judged on
//   expect   { metric: sign } for the first value, the opposite for one on
//            the other side of neutral (metrics.mjs: lum, lumHi, lumLo,
//            chroma, warm, magenta)
//   detail   fine-detail tools (sharpening, noise, grain): judged on a 100%
//            crop, at a lower threshold
//   anyPhoto it changes only photos with the right content (a color band, a
//            lens in lensfun): a pass on one photo is enough
//   raw      raws only, as the app grays it out on a JPEG
//   omit     a choice's values not tried here
//   skip     not tested here, and why

// mean |difference| over RGB, in 8-bit levels
export const THRESHOLD = {
  change: 0.08,    // a control moved must change the frame by more than this
  band: 0.3,       // ... or the band it is expected to move (lumHi, lumLo) by this
  detail: 0.02,    // ... or a 100% crop by this, for `detail` tools
  sign: 0.05,      // an expected direction must be at least this strong
  reset: 0.05,     // a control put back must leave the frame this close to before
  outside: 0.08,   // a mask's adjustment far outside its shape
  roundtrip: 0.05, // a saved edit opened again
  reference: 0.25, // a release's saved edit, rendered by this build
};

const UPRIGHT = "Upright's values come from its line detection (engine `upright`), which this suite does not run";
const POINTS = "covered by the point curve checks";
const FILM_PACK = "the film pack's identity, not a slider";
const CROP = "covered by the crop check";

// the saturation curve (satcurvergb), global or in a mask: each channel's
// end points, raised to 1 (twice the channel) and lowered to 0 (none of
// it), move the whole curve; the other points and the point count are
// the curve's shape, which saturation-curve.test.mjs round-trips
const SATCURVE_SHAPE = "the curve's shape, covered by saturation-curve.test.mjs";
const SATCURVE = Object.fromEntries(["sc_", "sb_"].flatMap((pre) => [`${pre}pn`,
  ...Array.from({ length: 20 }, (_, k) => [`${pre}p${k}x`, `${pre}p${k}y`]).flat()].map((id) =>
  [id, id === `${pre}p0y` || id === `${pre}p1y`
    ? { values: [1, 0], expect: pre === "sc_" ? { chroma: 1 } : { lum: 1 } }
    : { skip: SATCURVE_SHAPE }])));

// the contrast equalizer's bands, global or in a mask: the finest band and
// the noise channels (3, 4) move fine detail; Edges only changes how the
// luminance bands are split, so it needs one moved
const EQUALIZER = Object.fromEntries([0, 1, 2, 3, 4, 5].flatMap((k) => [
  // a mask's trial moves a band only 0.1 from neutral: try both ends
  [`ce_0_${k}`, { values: [1, 0], ...(k === 5 ? { detail: true } : {}) }],
  [`ce_1_${k}`, { values: [1, 0], ...(k === 5 ? { detail: true } : {}) }],
  [`ce_2_${k}`, { with: { [`ce_0_${k}`]: 1 }, values: [1, 0], detail: true, anyPhoto: k === 5 }],
  [`ce_3_${k}`, { detail: true, anyPhoto: true }],
  [`ce_4_${k}`, { detail: true, anyPhoto: true }],
]));

// contrast & texture is off while every gain is 0 (detailMap), so its
// other sliders need a detail gain first, global or in a mask
const DETAIL = Object.fromEntries(["detail_clarity", "detail_texture", "l_detail_clarity", "l_detail_texture"]
  .flatMap((p) => ["detail_level", "halo_control", "noise_bias"].map((f) =>
    [`${p}_${f}`, { with: { [`${p}_gain_medium`]: 1 }, detail: true,
                   // its default 0.001 is next to its lower end
                   ...(f === "noise_bias" ? { values: [0.6] } : {}) }]))
  // a downscaled frame drops the fine levels (contrastntexture.c,
  // modify_roi_in), so only a 100% crop shows fine details
  .concat(["detail_clarity", "detail_texture", "l_detail_clarity", "l_detail_texture"]
    .map((p) => [`${p}_gain_fine`, { detail: true }])));

// the Film Simulation panel's controls, each on a photo the simulation is on
// for. its modules' own switches (grain, halation, diffusion) come first, and
// a stock is chosen from the pack's list rather than by a value on its range.
// fields: SF_FIELDS' names; stocks: spektra_stocks' list
export function filmSpecs(fields, stocks) {
  const ON = { sf_on: 1 };
  const switched = (id) => id.startsWith("grain_") ? { sf_grain_on: 1 } : id.startsWith("halation_") ? { sf_halation_on: 1 }
    : id.startsWith("print_diffusion_") ? { sf_print_diffusion_on: 1 } : id.startsWith("diffusion_") ? { sf_diffusion_on: 1 } : {};
  const out = { sf_on: { values: [1] } };
  for (const f of fields) {
    const id = `sf_${f}`;
    out[id] = { with: { ...ON, ...switched(f) }, ...(f.startsWith("grain_") && f !== "grain_on" ? { detail: true } : {}) };
  }
  // sizes are in microns on the film: at the 1024 px view they are less than
  // a pixel, and only a 100% crop shows them
  const spatial = ["couplers_tail_um", "scan_usm_sigma", "scan_usm_amount", "grain_dye_cloud"];
  for (const f of fields) if (spatial.includes(f) || /diffusion_(filter_family|strength|scale|warmth)$/.test(f))
    out[`sf_${f}`].detail = true;
  // the boost lifts only what is above raw_x0 = midgray * 2^protect_ev, 2.9 at
  // the default 4 EV protect, which a photo rarely reaches
  // (spektra_core.c, sf_boost_build_plan), so the boost and its range are tried
  // with the protection lowered to 1 EV (x0 0.37). protect_ev itself is tried from the default 4 at 0 and 1.5 EV
  out.sf_boost_ev.with = { ...ON, sf_protect_ev: 1 }; out.sf_boost_ev.values = [8]; out.sf_boost_ev.detail = true;
  Object.assign(out.sf_boost_range, { with: { ...ON, sf_boost_ev: 8, sf_protect_ev: 1 }, values: [0, 0.9], detail: true });
  Object.assign(out.sf_protect_ev, { with: { ...ON, sf_boost_ev: 8 }, values: [0, 1.5], detail: true });
  // the film's grain floor is tried at the top of its range, as a 60% step
  // changes the dark tones too little to read on every photo (and 0.25 on a JPEG)
  out.sf_grain_density_min.values = [2.5]; out.sf_grain_dye_cloud.anyPhoto = true;
  out.sf_grain_dye_cloud.values = [4];
  // the gamut compression moves only colors beyond the output's gamut; a
  // brighter exposure into it (output_luminance_boost multiplies XYZ before
  // the compressor, spektra_sim.h) puts them there
  Object.assign(out.sf_gamut_compress, { with: { ...ON, sf_output_luminance_boost: 3 } });
  // the coupler tail's weight is 0.03 by default, so 60% of the way up is
  // small against a 200 um tail; a 0.5 weight is a clear halo
  out.sf_couplers_tail_weight.values = [0.5];
  // the automatic print exposure follows the film's exposure: at the default
  // 0 EV the compensated and uncompensated mid gray are the same
  // (spektra_sim.c, midgray_factor)
  out.sf_print_auto_exposure.with.sf_exposure_ev = 1;
  const SEVERAL = "only stocks measured at several development times respond, black and white ones; the corpus is color";
  out.sf_development_min = { skip: SEVERAL }; out.sf_print_development_min = { skip: SEVERAL };
  // the preflash's filters tint a preflash that is there
  for (const f of ["preflash_m_shift", "preflash_y_shift"]) out[`sf_${f}`].with.sf_preflash_exposure = 0.3;
  // the black and white levels set the points their corrections move to
  out.sf_scan_black_level.with.sf_scan_black_correction = 1;
  out.sf_scan_white_level.with.sf_scan_white_correction = 1;
  const films = stocks.filter((s) => !s.printing), papers = stocks.filter((s) => s.printing);
  out.sf_film_hash.values = films.slice(0, 3).map((s) => s.hash);
  out.sf_paper_hash.values = papers.slice(0, 3).map((s) => s.hash);
  return out;
}

// Mood (moodModel.ts). a color's Strength and Tint act on the hue measured for
// it: here five around the wheel, so every photo has some near one of them. a
// kept color only matters while Mood mutes; harmony needs a rule, a primary
// color and an amount
const MOOD_MEASURED = "a measurement of the photo, not a slider: covered by mood-model.test.mjs";
const MOOD_SUBJECT = "needs a picked subject: covered by mood-engine.test.mjs";
const HARMONY = { mood_harm_rule: 2, mood_harm_hue: 40, mood_harm_amt: 90 };
const MOOD = {
  ...Object.fromEntries(["mood_l22", "mood_l50", "mood_c985"].map((id) => [id, { skip: MOOD_MEASURED }])),
  ...Object.fromEntries([40, 110, 180, 250, 320].flatMap((hue, k) => [
    [`mood_hue${k}`, { skip: MOOD_MEASURED }],
    [`mood_str${k}`, { with: { [`mood_hue${k}`]: hue }, values: [120, -100], anyPhoto: true }],
    [`mood_tint${k}`, { with: { [`mood_hue${k}`]: hue }, values: [60, -60], anyPhoto: true }],
  ])),
  mood_keep0: { with: { mood_x: 100 }, values: [40, 250], anyPhoto: true },
  mood_keep1: { with: { mood_x: 100 }, values: [40, 250], anyPhoto: true },
  mood_light: { skip: MOOD_SUBJECT }, mood_own: { skip: MOOD_SUBJECT }, mood_subject: { skip: MOOD_SUBJECT },
  mood_harm_rule: { with: { mood_harm_hue: 40, mood_harm_amt: 90 }, values: [1, 2, 3] },
  mood_harm_hue: { with: HARMONY, values: [220] },
  mood_harm_spread: { with: HARMONY, values: [60, -25] },
  mood_harm_shift: { with: HARMONY, values: [60, -60] },
  mood_harm_bal: { with: HARMONY, values: [100, -100] },
  mood_harm_amt: { with: { mood_harm_rule: 2, mood_harm_hue: 40 }, values: [90] },
};

// Match Camera's settings (manifest.ts, CAMERA_IDS) are the photo's fit to its
// camera JPEG, read together and only under that profile
export const CAMERA_FIT = "the photo's fit to its camera JPEG, not a slider: covered by camera-match.test.mjs";

export const GLOBAL = {
  ...MOOD,
  bw_mode: { values: [1], mono: true },
  temp: { delta: [1500, -1500], expect: { warm: 1 } },
  tint: { delta: [40, -40], expect: { magenta: 1 } },
  exposure: { delta: [1, -1], expect: { lum: 1 } },
  // undoes the exposure compensation set on the camera: only a raw shot with
  // some (DSC07636, +0.3 EV) has any to undo
  exp_bias: { anyPhoto: true },
  // Strength scales the pad's adjustments: none with the dot at the center
  look_strength: { with: { look_x: 60, look_y: 40 } },
  highlights: { expect: { lumHi: 1 } },
  shadows: { expect: { lumLo: 1 } },
  whites: { expect: { lumHi: 1 } },
  // the share of brilliance Whites adds on AgX: none without Whites
  whites_brilliance: { with: { tm_mode: 1, whites: 60 }, values: [0, 200], expect: { lumHi: 1 } },
  blacks: { expect: { lumLo: 1 } },
  texture: { detail: true },
  vibrance: { expect: { chroma: 1 } },
  saturation: { expect: { chroma: 1 } },

  tc_highlights: { with: { tc_mode: 0 }, expect: { lumHi: 1 } },
  tc_lights: { with: { tc_mode: 0 }, expect: { lum: 1 } },
  tc_darks: { with: { tc_mode: 0 }, expect: { lum: 1 } },
  tc_shadows: { with: { tc_mode: 0 }, expect: { lumLo: 1 } },
  tc_midtones: { with: { tc_mode: 0 }, expect: { lum: 1 } },
  ...Object.fromEntries(["tc_split1", "tc_split2", "tc_split3"].map((id) =>
    [id, { with: { tc_mode: 0, tc_highlights: 60, tc_lights: 60, tc_darks: -60, tc_shadows: -60 } }])),

  ...Object.fromEntries(["red", "orange", "yellow", "green", "cyan", "blue", "lavender", "magenta"].flatMap((b) => [
    [`hsl_hue_${b}`, { anyPhoto: true }], [`hsl_sat_${b}`, { anyPhoto: true }], [`hsl_lum_${b}`, { anyPhoto: true }],
    [`bw_${b}`, { with: { bw_mode: 1 }, anyPhoto: true }],
  ])),
  ...Object.fromEntries([2, 3, 4, 5, 6, 7, 8, 9, 10].map((z) => [`zp_${z}`, { delta: [1, -1], anyPhoto: true }])),

  ...Object.fromEntries(["shadows", "midtones", "highlights", "global"].flatMap((r) => [
    [`cg_${r}_hue`, { with: { [`cg_${r}_sat`]: 40 }, delta: [120] }],
    [`cg_${r}_sat`, { values: [50] }],
    [`cg_${r}_lum`, { expect: r === "shadows" ? { lumLo: 1 } : r === "highlights" ? { lumHi: 1 } : { lum: 1 } }],
  ])),

  capture: { toggle: true, detail: true, raw: true },
  usm_amount: { detail: true },
  usm_radius: { with: { usm_amount: 60 }, detail: true },
  ...DETAIL,
  ...EQUALIZER,
  // Radius changes nothing while Amount is 0, which switches Defringe off
  defringe_radius: { with: { defringe_amount: 50 }, detail: true, anyPhoto: true },
  usm_threshold: { with: { usm_amount: 60 }, detail: true },
  sharp_amount: { detail: true },
  sharp_radius: { with: { sharp_amount: 2 }, detail: true },
  sharp_sensitivity: { with: { sharp_amount: 2 }, detail: true },
  sharp_masking: { with: { usm_amount: 60, sharp_amount: 2 }, detail: true, raw: true },
  nr_luminance: { detail: true },
  nr_color: { detail: true },
  nr_detail: { with: { nr_luminance: 60 }, detail: true, raw: true },
  cn_amount: { detail: true },
  // the raw passes through unchanged until its AI result is prepared
  ...Object.fromEntries(["aidn_on", "aidn_amount", "aidn_detail"].map((id) =>
    [id, { skip: "needs a prepared AI result: covered by aidenoise-inplace.py" }])),

  // each other method of the photo's sensor (optionsFor) changes the edges
  demosaic_method: { detail: true, raw: true },
  lens_profile: { toggle: true, anyPhoto: true },
  lens_ca: { with: { lens_profile: 1 }, toggle: true, anyPhoto: true, detail: true },
  lens_method: { skip: "shown only for a photo with embedded correction data, which the corpus may not have" },
  // hot pixels are too few for a mean to show: at Strength 100 the corpus's
  // photos change by 0.005 at 100%
  ...Object.fromEntries(["hp_enable", "hp_strength", "hp_threshold"].map((id) =>
    [id, { skip: "the corpus has no long exposure, so no hot pixels to remove" }])),

  vig_amount: { expect: { lum: 1 } },
  vig_midpoint: { with: { vig_amount: -60 } },
  vig_roundness: { with: { vig_amount: -60 } },
  vig_feather: { with: { vig_amount: -60 } },
  vig_cx: { with: { vig_amount: -60 }, values: [0.5, -0.5] },
  vig_cy: { with: { vig_amount: -60 }, values: [0.5, -0.5] },
  grain_amount: { detail: true },
  grain_size: { with: { grain_amount: 50 }, detail: true },

  tm_mode: { values: [0] },
  // AgX's range moved in toward the photo's tones: moved out past them all,
  // it rightly changes next to nothing
  agx_black: { delta: [2], expect: { lumLo: -1 } },
  agx_white: { delta: [-2], expect: { lumHi: -1 } },
  orient: { mirror: true },

  // the Negative panel's: the conversion, then each of its controls on a
  // converted photo
  neg_on: { values: [1] },
  neg_exposure: { with: { neg_on: 1 }, expect: { lum: 1 } },
  // the roll-off starts at its value: raised, it reaches only highlights
  // above 0.75, which a default conversion may not have
  neg_gloss: { with: { neg_on: 1 }, values: [0.3] },

  crop_l: { skip: CROP }, crop_t: { skip: CROP }, crop_r: { skip: CROP }, crop_b: { skip: CROP },
  // which film pack and spectral table the edit was made with, not sliders: an
  // unknown hash falls back to the pack's own table (spektrafilm.c), and
  // film-simulation.test.mjs checks they round-trip
  sf_lut_hash: { skip: FILM_PACK }, sf_pack_hash: { skip: FILM_PACK }, sf_upsampling_hash: { skip: FILM_PACK },
  crop_rd: { skip: "the crop's aspect, not a slider" }, crop_rn: { skip: "the crop's aspect, not a slider" },
};
// Temp, Tint, Whites and Dehaze are the Adjust step's: they act only on a
// converted negative (manifest.ts, `enabled` on the negative's own maps)
for (const id of ["neg_film", "neg_dmax", "neg_offset", "neg_black", "neg_grade",
                  "neg_temp", "neg_tint", "neg_whites", "neg_dehaze",
                  ...["dmin", "wbl", "wbh"].flatMap((k) => ["r", "g", "b"].map((c) => `neg_${k}_${c}`))])
  GLOBAL[id] = { with: { neg_on: 1 } };
for (const id of ["tc_mode", "tc_pn", "tc_r_pn", "tc_g_pn", "tc_b_pn"]) GLOBAL[id] = { skip: POINTS };
for (const ch of ["", "r_", "g_", "b_"])
  for (let i = 0; i < 20; i++) for (const a of ["x", "y"]) GLOBAL[`tc_${ch}p${i}${a}`] = { skip: POINTS };
// Constrain crop changes the frame only once the photo is turned
GLOBAL.tf_constrain = { with: { tf_rotate: 5 } };
for (const id of ["tf_upright", "tf_base_r", "tf_base_v", "tf_base_h", "tf_base_s", "tf_gn"]) GLOBAL[id] = { skip: UPRIGHT };
Object.assign(GLOBAL, SATCURVE);
for (let i = 0; i < 16; i++) GLOBAL[`tf_g${i}`] = { skip: UPRIGHT };
for (const id of ["mod_contrast", "mod_tone", "mod_blacks", "mod_saturation", "mod_bw", "mod_clarity", "mod_texture",
                  "mod_sharpening"])
  GLOBAL[id] = { skip: "covered by the choices check" };

// edits made of several controls at once, as the point curve editor and
// the crop tool send them
const curve = (ch) => ({ [`tc_${ch}pn`]: 3, [`tc_${ch}p1x`]: 0.5, [`tc_${ch}p1y`]: 0.65, [`tc_${ch}p2x`]: 1, [`tc_${ch}p2y`]: 1 });
export const COMPOSITE = {
  "point curve": { set: { tc_mode: 1, ...curve("") }, expect: { lum: 1 } },
  "point curve red": { set: { tc_mode: 1, ...curve("r_") }, expect: { warm: 1 } },
  "point curve green": { set: { tc_mode: 1, ...curve("g_") }, expect: { magenta: -1 } },
  "point curve blue": { set: { tc_mode: 1, ...curve("b_") }, expect: { warm: -1 } },
  "crop": { set: { crop_l: 0.2, crop_t: 0.1, crop_r: 0.8, crop_b: 0.9 }, geometry: true },
};

// a mask's sliders: the same keys as GLOBAL, judged inside the mask's shape
// (and required to leave the far side of the photo alone)
export const LOCAL = {
  l_temp: { values: [60, -60], expect: { warm: 1 } },
  l_tint: { values: [60, -60], expect: { magenta: 1 } },
  l_exposure: { values: [1, -1], expect: { lum: 1 } },
  l_fulcrum: { with: { l_contrast: 60 }, values: [2, -2] },
  // the harness's tones.tif has every tone under the mask (toneRange)
  l_highlights: { expect: { lumHi: 1 }, anyPhoto: true },
  l_shadows: { expect: { lumLo: 1 }, anyPhoto: true },
  l_whites: { expect: { lumHi: 1 } },
  l_blacks: { expect: { lumLo: 1 } },
  l_texture: { detail: true },
  l_saturation: { expect: { chroma: 1 } },
  l_sharpness: { detail: true },
  l_usm: { detail: true },
  l_noise: { detail: true },
  l_defringe: { detail: true, anyPhoto: true },
  ...EQUALIZER,
  ...SATCURVE,
  ...DETAIL,
  ...Object.fromEntries(["red", "orange", "yellow", "green", "cyan", "blue", "lavender", "magenta"].flatMap((b) =>
    ["hue", "sat", "lum"].map((k) => [`l_hsl_${k}_${b}`, { anyPhoto: true }]))),
  ...Object.fromEntries(["shadows", "midtones", "highlights", "global"].flatMap((r) => [
    [`l_cg_${r}_hue`, { with: { [`l_cg_${r}_sat`]: 40 }, values: [120] }],
    [`l_cg_${r}_sat`, { values: [50] }],
    [`l_cg_${r}_lum`, { expect: r === "shadows" ? { lumLo: 1 } : r === "highlights" ? { lumHi: 1 } : { lum: 1 } }],
  ])),
};

// the values to try for a control: `values`, `delta` from where it is, a
// toggle's other state, or 60% of the way to each end of its range
export function trialValues(c, spec, current) {
  const clamp = (v) => Math.min(c.max, Math.max(c.min, v));
  if (spec.values) return spec.values;
  if (spec.delta) return spec.delta.map((d) => clamp(current + d));
  if (spec.toggle) return [current ? 0 : 1];
  if (spec.mirror) return [current ^ 1];
  const out = [];
  const snap = (v) => Math.round(v / c.step) * c.step;
  if (c.max > current) out.push(snap(current + 0.6 * (c.max - current)));
  if (c.min < current) out.push(snap(current - 0.6 * (current - c.min)));
  return out;
}

// what a trial failed on, or null when it passed. `sign` is +1 for a value
// above where the control was, -1 below
export function judge(spec, d, sign) {
  if (d.geometry) return null;
  const floor = spec.detail ? THRESHOLD.detail : THRESHOLD.change;
  // a tool for the highlights may change little of a dark photo, but its
  // highlights clearly
  const band = Object.keys(spec.expect ?? {}).some((k) => (k === "lumHi" || k === "lumLo")
    && d[k] !== null && Math.abs(d[k]) >= THRESHOLD.band);
  if (!(d.mad > floor) && !band) return `no visible change (mean |Δ| ${d.mad}, needs > ${floor})`;
  for (const [metric, want] of Object.entries(spec.expect ?? {})) {
    const v = d[metric];
    if (v === null || v === undefined) continue;
    if (Math.sign(v) !== Math.sign(want * sign) || Math.abs(v) < THRESHOLD.sign)
      return `${metric} moved ${v}, expected ${want * sign > 0 ? "up" : "down"}`;
  }
  return null;
}
