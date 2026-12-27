/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 the Immage authors
 *
 * This file is part of Immage, built on darktable.
 *
 * Immage is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * Immage is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 */

/* lama_baseline — native-baseline pixel slice for generative removal.
 *
 * Implements the baseline-patch primitive shared by preview and Apply in
 * notes/lama-apply-editable-design.md (revision 4): read the job snapshot's
 * native baseline pixels (uint16 Bayer or X-Trans CFA from DT_MIPMAP_FULL, or 4-channel
 * uint8 stored-orientation JPEG from a direct decode), reproject the
 * shown-image mask onto the full native grid, run callback-supplied tiled
 * LaMa inference on a color-managed proxy, and composite only masked
 * regions back into the native copy. Zero-alpha native samples remain
 * bit-exact. The caller (lama_remove.c) owns the model pointers; this
 * library never touches ONNX Runtime.
 *
 * Supported baselines: uint16 Bayer or X-Trans CFA and 4-channel uint8 JPEG.
 * 4-color (4BAYER/CYGM/RGBE), monochrome, float/linear raw and
 * non-JPEG LDR formats return LAMA_BASELINE_ERR_UNSUPPORTED_* with a clear
 * message.
 *
 * Coordinate systems:
 *   - Native grid: full sensor/stored-image grid including margins
 *     (width x height). The geometry transform input and the native mask
 *     live here. No manual rawprepare crop subtraction.
 *   - Working grid (RAW only): post-rawprepare+demosaic processed
 *     dimensions (work_width x work_height). The rawprepare crop offset
 *     (work_crop_x, work_crop_y) maps native -> working coords ONLY when
 *     accessing the working buffer, never in the geometry transform.
 *
 * Tests: verify/lama-baseline.c covers the pure functions and the
 * orchestration paths reachable through lama_baseline_open_test (synthetic
 * baselines without a darktable instance): zero-alpha no-op roundtrip,
 * color roundtrip, mask landmarks, re-mosaic, tile-seam accumulation,
 * JPEG channel handling, ICC detection, and preview input layout.
 * The darktable-runtime paths (lama_baseline_open from a real imgid,
 * lama_baseline_reproject_mask through a live pipe, _build_working_image,
 * lama_baseline_render_preview through the full history) require a running
 * darktable and are integration-tested by the parent.
 */

#pragma once

#include "common/darktable.h"
#include "common/image.h"
#include <glib.h>
#include <stdint.h>

G_BEGIN_DECLS

// ---------------------------------------------------------------- kinds

typedef enum
{
  LAMA_BASELINE_KIND_RAW_CFA_U16 = 0, // uint16 Bayer or X-Trans CFA, full sensor grid incl. margins
  LAMA_BASELINE_KIND_JPEG_U8_4CH = 1, // 4ch uint8 stored-orientation JPEG
} lama_baseline_kind_t;

// ---------------------------------------------------------------- CFA

// which color sits where on the full sensor grid, margins included
typedef struct lama_baseline_cfa_t
{
  uint32_t filters;     // darktable's Bayer word, or 9 for X-Trans
  uint8_t xtrans[6][6]; // X-Trans only, from the sensor's top left
} lama_baseline_cfa_t;

// ---------------------------------------------------------------- results

typedef enum
{
  LAMA_BASELINE_OK = 0,
  LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR,   // 4-color, monochrome, Fuji Super CCD
  LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE, // float, linear raw, non-uint16 CFA
  LAMA_BASELINE_ERR_NOT_FOUND,
  LAMA_BASELINE_ERR_IO,
  LAMA_BASELINE_ERR_MEMORY,
  LAMA_BASELINE_ERR_GEOMETRY,
  LAMA_BASELINE_ERR_COLOR_UNSUPPORTED,    // non-RGB JPEG ICC (CMYK etc.)
  LAMA_BASELINE_ERR_CANCELLED,
  LAMA_BASELINE_ERR_INFERENCE,
  LAMA_BASELINE_ERR_INVALID_ARGUMENT,
} lama_baseline_result_t;

const char *lama_baseline_result_string(lama_baseline_result_t r);

// ---------------------------------------------------------------- clamp report

// Explicit clamp-domain reporting for the color proxy. The Rec.2020->sRGB
// matrix can produce negative components (clamped to zero before gamma);
// exposure-normalized components above 1 and LaMa's [0,255] output are
// clamped to the model's [0,1] domain. The inverse is exact only inside
// that domain; out-of-gamut, negative and above-white colors are
// approximations confined to the masked fill.
typedef struct
{
  uint64_t samples_clamped_negative;    // linear sRGB < 0 clamped to 0 before gamma
  uint64_t samples_clamped_above_white; // proxy > 1 clamped to 1
  uint64_t samples_inverse_clamped;     // inverse proxy input outside [0,1]
} lama_baseline_clamp_report_t;

void lama_baseline_clamp_report_reset(lama_baseline_clamp_report_t *r);

// ---------------------------------------------------------------- callbacks

// One 512x512 LaMa inference. img512/mask512/out512 are HWC float;
// img512 and out512 have 3 interleaved channels in [0,1] (sRGB proxy
// domain), mask512 is single-channel [0,1]. Returns 0 on success.
// Supplied by lama_remove.c (_lr_infer); the baseline never owns model
// pointers.
typedef int (*lama_baseline_infer_fn)(const float *img512,
                                      const float *mask512,
                                      float *out512,
                                      void *userdata);

// Called between tiles. Return non-zero to cancel. May be NULL.
typedef int (*lama_baseline_progress_fn)(int tiles_done,
                                         int tiles_total,
                                         void *userdata);

// ---------------------------------------------------------------- opaque handle

typedef struct lama_baseline_t lama_baseline_t;

// ---------------------------------------------------------------- lifecycle

// Open a native baseline from an image. Classifies the sensor; unsupported
// classes fail with a clear error. Copies native pixels out of
// DT_MIPMAP_FULL (RAW) or a direct JPEG decode (JPEG) and releases the
// mipmap hold / decompress handles before returning. For JPEG, ICC and
// pixels use separate decompress handles because
// dt_imageio_jpeg_read_profile destroys its handle. The ICC profile bytes
// are allocated with g_try_malloc by read_icc_profile and owned by the
// baseline (freed with g_free).
lama_baseline_result_t lama_baseline_open(dt_imgid_t imgid,
                                          lama_baseline_t **out,
                                          char **err);

// Test-only constructor: build a baseline from synthetic data without a
// darktable instance. For RAW, native_pixels is uint16_t[w*h]; for JPEG,
// uint8_t[w*h*4]. The baseline takes ownership of native_pixels. ICC
// profile bytes are copied. Used by verify/lama-baseline.c to exercise the
// orchestration paths (apply, composite, no-op) headlessly.
lama_baseline_t *lama_baseline_open_test(lama_baseline_kind_t kind,
                                         int width, int height,
                                         void *native_pixels,
                                         size_t native_bytes,
                                         const lama_baseline_cfa_t *cfa,
                                         const float black[4],
                                         const float range[4],
                                         float white,
                                         const float wb_coeffs[4],
                                         const float adobe_XYZ_to_CAM[4][3],
                                         int crop_x, int crop_y,
                                         int p_width, int p_height,
                                         const uint8_t *icc_profile,
                                         size_t icc_len);

void lama_baseline_close(lama_baseline_t *b);

// ---------------------------------------------------------------- introspection

lama_baseline_kind_t lama_baseline_kind(const lama_baseline_t *b);
int lama_baseline_width(const lama_baseline_t *b);
int lama_baseline_height(const lama_baseline_t *b);

// Working-grid dimensions (RAW only; equals native for JPEG). The
// post-rawprepare processed size and the crop offset mapping native ->
// working coords. Valid after lama_baseline_apply on a RAW baseline.
gboolean lama_baseline_working_info(const lama_baseline_t *b,
                                    int *work_width, int *work_height,
                                    int *work_crop_x, int *work_crop_y);

// Replace the native sensor data a RAW baseline was opened with by another
// grid of the same size (a denoised one, or an enhanced DNG's), which the
// next apply then works from. FALSE for a JPEG baseline
gboolean lama_baseline_set_native(lama_baseline_t *b, const void *pixels);

// Native pixel access for the Apply writer. For RAW: uint16_t*, row-major,
// width*height samples. For JPEG: uint8_t*, 4 channels interleaved,
// width*height*4 bytes. Returns the patched copy after apply, else the
// native copy. Valid until lama_baseline_close.
const void *lama_baseline_native_pixels(const lama_baseline_t *b);

// Unmodified source pixels, before any patched copy. Used by the headless
// identity-inference verification to measure the actual native CFA error.
const void *lama_baseline_source_pixels(const lama_baseline_t *b);

// Three-channel float working image and its native->working crop from
// lama_baseline_working_info. Used by the native identity diagnostic.
const float *lama_baseline_working_pixels(const lama_baseline_t *b);

// For the identity diagnostic: call before Apply at native size, then read one
// byte a working pixel, nonzero where the proxy clipped it in a tile it was in.
// Each tile has its own exposure, so this cannot be told from the global one.
void lama_baseline_track_clipped(lama_baseline_t *b);

// Match the fill to the photo around it, in level, detail and grain
// (removal_finish.c). Off until asked for: the identity probe and the tests
// measure the model's own output
void lama_baseline_finish(lama_baseline_t *b);
const uint8_t *lama_baseline_clipped(const lama_baseline_t *b);

// Whole-working-image mean normalization and local-surround fallback used by
// the proxy, valid after Apply. Individual RAW crops/tiles may refine it.
float lama_baseline_exposure(const lama_baseline_t *b);

// RAW metadata for writing/verification: image defaults at open, replaced by
// the actual rawprepare snapshot params when the working image is built.
gboolean lama_baseline_raw_info(const lama_baseline_t *b,
                                lama_baseline_cfa_t *cfa,
                                float black[4],
                                float range[4],
                                float *white,
                                float wb_coeffs[4],
                                float adobe_XYZ_to_CAM[4][3],
                                int *crop_x, int *crop_y,
                                int *p_width, int *p_height);

// JPEG ICC profile bytes (NULL if none). Owned by the baseline.
// is_srgb reports whether the profile was detected as sRGB (or absent).
gboolean lama_baseline_jpeg_icc(const lama_baseline_t *b,
                                const uint8_t **icc,
                                size_t *icc_len,
                                gboolean *is_srgb);

// ---------------------------------------------------------------- mask reprojection

// Forward-reproject a shown-image 8-bit mask onto the full native grid
// (including margins) in bounded row blocks, using a private dev + dummy
// geometry pipe and dt_dev_distort_transform_plus with DIR_ALL. No manual
// rawprepare crop subtraction: the transform input grid is the full
// native sensor/stored-image grid, exactly the pipe input.
//
// Half-pixel convention (matches engine/ai.c::_pixel_map): input centers
// are (x+0.5, y+0.5); a transformed shown point becomes render pixel index
// point*scale with no additional half-pixel offset. For a supplied mask of
// mw x mh, sample at sx=(px/processed_width)*(mw-1), sy likewise, with
// bilinear interpolation and edge clamping. NaN/outside = 0.
//
// mask: mw*mh row-major uint8, rasterized against the shown image.
//       The mask is normalized: sampling uses the dummy pipe's actual
//       processed dimensions (pw/ph), not caller-supplied values.
// out_mask: caller-allocated width*height bytes (native grid).
lama_baseline_result_t lama_baseline_reproject_mask(
    lama_baseline_t *b,
    dt_imgid_t imgid,
    const uint8_t *mask, int mw, int mh,
    uint8_t *out_mask,
    char **err);

// ---------------------------------------------------------------- inference + composite

// Run tiled LaMa inference on the color-managed proxy and composite only
// masked regions into the native baseline copy. An empty (all-zero) mask
// succeeds as a no-op: patched pixels remain bit-exact copies of native.
//
// Tiles use stride 384 with 512px tiles and Hanning-weighted overlap
// accumulation. Cancellation is checked between tiles.
//
// MEMORY ACCOUNTING (per native pixel, RAW path):
//   - Native uint16 CFA copy:       2 B/px
//   - Patched uint16 CFA copy:      2 B/px   (both copies coexist during apply)
//   - Working 3ch float image:     12 B/px   (post-rawprepare dimensions)
//   - Native uint8 mask:            1 B/px
//   - Accumulation buffer:          see below
//   - Tile buffers (6 x 512x512):   ~6 MiB fixed
//   Subtotal (excl. accumulation): 17 B/px + ~6 MiB
//
// ACCUMULATION BUFFER (the variable component):
//   - scale==1.0 (Apply): rolling buffer of 512 proxy rows x pw x 16 B.
//     Independent of image height and mask size. Hard-capped at 128 MiB
//     (LB_ROLLING_BUFFER_CAP_BYTES); wider images fail with
//     LAMA_BASELINE_ERR_MEMORY before allocation. At 50 MP (8000 px wide):
//     512 x 8000 x 16 = 64 MiB.
//   - scale<1.0 (Preview): full proxy buffer of ph x pw x 16 B =
//     scale^2 x w x h x 16 B. At scale=0.5: 4 B/px_native; at scale=0.1:
//     0.16 B/px_native. Bounded by the reduced proxy dimensions.
//
// 50 MP (8000x6250) ESTIMATES (not measured; parent must verify real
// RSS/HWM against the pre-registered 1.25 GB gate):
//   - Apply (scale=1):   ~17 B/px x 50 MP + 64 MiB rolling + 6 MiB tiles
//                        = ~850 MB + 70 MiB = ~920 MB
//   - Preview (scale=0.5): ~17 B/px x 50 MP + 200 MiB proxy + 6 MiB tiles
//                        = ~850 MB + 206 MiB = ~1056 MB
//   These are estimates from buffer sizes, NOT proof the gate is met.
//   The 512x512 test does not exercise the 50 MP memory path.
//
// For RAW: builds a working image with rawprepare+demosaic ONLY
// (temperature/highlights/cacorrect/hotpixels/rawdenoise and all
// post-demosaic modules disabled), rendered in bounded overlap bands into
// one 3-channel float buffer at the post-rawprepare processed dimensions.
// The rawprepare crop offset maps native mask coords to working coords
// only when accessing the working buffer. Generated pixels go through the
// documented as-shot WB / camera-matrix / exposure / Rec.2020->sRGB proxy
// and its inverse, then re-mosaic with UNIT WB {1,1,1} and per-site
// black/range on the full sensor filters grid, clipped to the per-site
// white level. Zero-alpha native samples are copied directly from the
// source CFA. Global exposure normalization is computed over valid working
// pixels only; each object crop or RAW tile refines it from its own unmasked,
// valid surround and uses that same value in both proxy directions.
//
// For JPEG: composites only masked regions into the 4ch uint8 baseline.
// sRGB input (detected via littleCMS from the actual embedded ICC
// profile bytes, not just EXIF) is used directly. Non-sRGB RGB profiles
// go through a tile ICC->sRGB->source roundtrip via littleCMS transforms.
// Non-RGB profiles (CMYK etc.) fail with
// LAMA_BASELINE_ERR_COLOR_UNSUPPORTED.
//
// max_edge: the long edge to fill at, 0 for the native size. Preview and Apply
// both take lama_baseline_fill_edge(), or their fills differ.
// infer_fn: required. progress_fn: optional cancellation between tiles;
// tiles_total passed to progress_fn is the count of tiles that actually
// intersect the mask.
lama_baseline_result_t lama_baseline_apply(
    lama_baseline_t *b,
    dt_imgid_t imgid,
    const uint8_t *native_mask,       // width*height, from reproject_mask
    int max_edge,
    lama_baseline_infer_fn infer_fn, void *infer_userdata,
    lama_baseline_progress_fn progress_fn, void *progress_userdata,
    lama_baseline_clamp_report_t *clamp_report,
    char **err);

// ---------------------------------------------------------------- preview rendering

// Render the patched native pixels through the snapshot's full history at
// max_edge for the unified preview. source_imgid is the real source used for a
// reduced native-orientation DCT decode; imgid is the hold-time snapshot whose
// history renders. Returns a newly-allocated RGBA float buffer (caller frees).
//
// Input layout: for RAW, the uint16 patched CFA is passed directly (the
// pipe interprets it via dev.image_storage.buf_dsc.datatype == TYPE_UINT16,
// matching how _lr_render passes the mipmap buffer). For JPEG, the uint8
// patched pixels use a reduced native-orientation DCT decode, with only the
// native patch delta added in the masked bbox. This avoids a full-frame float
// copy and keeps unchanged input outside the patch. The small render is
// resized to the exact full-pipe output dimensions before return.
lama_baseline_result_t lama_baseline_render_preview(
    lama_baseline_t *b,
    dt_imgid_t imgid,
    dt_imgid_t source_imgid,
    int max_edge,
    float **out_rgba, int *out_w, int *out_h,
    char **err);

// Convert patched JPEG uint8 pixels to the 4ch float [0,1] mipmap layout
// for pipe input. Exposed for testing the preview input layout.
// out must be width*height*4 floats. The 4th channel is set to 1.0 (the
// X padding from JCS_EXT_RGBX becomes opaque alpha in the float mipmap).
void lama_baseline_jpeg_u8_to_float(const uint8_t *in, float *out,
                                    int width, int height);

// Add only the patched-native delta to darktable's reduced float mipmap.
// Pixels outside the patch bbox are untouched; the fourth channel is preserved.
void lama_baseline_jpeg_mipmap_delta(const uint8_t *source,
                                     const uint8_t *patched,
                                     int width, int height,
                                     float *mipmap, int mip_w, int mip_h);

// ---------------------------------------------------------------- pure functions (headless-testable)

// Color proxy forward: normalized un-WB'd camRGB -> sRGB proxy [0,1].
//
// Pipeline: apply as-shot WB (wb normalized to G=1), apply exposure
// normalization, camRGB->XYZ (via inverse of adobe_XYZ_to_CAM), XYZ->
// linear Rec.2020, Rec.2020->linear sRGB, clamp negatives to 0, sRGB
// gamma, clamp to [0,1].
//
// cam_rgb: normalized un-WB'd camRGB (black-subtracted, divided by range)
// wb: as-shot WB multipliers normalized to G=1 (wb[1]==1)
// xyz_to_cam: the camera's adobe_XYZ_to_CAM matrix (first 3 rows used)
// exposure: global exposure normalization factor (>0)
// out_srgb: result in [0,1]
// clamped_negative/clamped_above_white: optional clamp flags for reporting
void lama_baseline_proxy_forward(const float cam_rgb[3],
                                 const float wb[3],
                                 const float xyz_to_cam[4][3],
                                 float exposure,
                                 float out_srgb[3],
                                 gboolean *clamped_negative,
                                 gboolean *clamped_above_white);

// Color proxy inverse: sRGB proxy [0,1] -> normalized un-WB'd camRGB.
// Exact only inside the valid domain (input in [0,1], forward path did not
// clamp). Inverse gamma, sRGB->XYZ, XYZ->camRGB (via adobe_XYZ_to_CAM),
// undo exposure, undo WB.
//
// clamped: optional flag set when any input component was outside [0,1]
// and had to be clamped before the inverse.
void lama_baseline_proxy_inverse(const float srgb[3],
                                 const float wb[3],
                                 const float xyz_to_cam[4][3],
                                 float exposure,
                                 float out_cam_rgb[3],
                                 gboolean *clamped);

// Exposure normalization from unmasked local surround samples. channel_sum is
// the sum of all three working-RGB channels and sample_count counts pixels.
// Empty or effectively black surrounds retain fallback; otherwise normalize
// their mean to 0.18 and clamp to [0.05,100]. The same value must be used for
// the forward and inverse proxy transforms of that crop or tile.
float lama_baseline_surround_exposure(double channel_sum,
                                      size_t sample_count,
                                      float fallback);

// Re-mosaic a single RAW site: normalized un-WB'd camRGB channel value ->
// raw ADC uint16. Uses UNIT WB (the inverse proxy already undid WB; never
// divide by daylight/as-shot WB here) and per-site black/range on the full
// sensor filters grid:
//   parity = ((row & 1) << 1) | (col & 1)
//   adc = cam_value * range[parity] + black[parity]
// The result is clipped to [0, clip_max] where clip_max is the per-site
// white level (black[parity] + range[parity]) or the source white point.
uint16_t lama_baseline_remosaic_site(int row, int col,
                                     const float black[4],
                                     const float range[4],
                                     float clip_max,
                                     float cam_value);

// Which CFA channel (0=R, 1=G, 2=B) sits at (row, col) on the full sensor
// grid: darktable's FC() for Bayer, its FCxtrans() for X-Trans.
int lama_baseline_fc(int row, int col, const lama_baseline_cfa_t *cfa);

// Bilinear mask sample with edge clamping. sx in [0, mw-1], sy in [0, mh-1].
// Returns [0,1].
float lama_baseline_mask_sample(const uint8_t *mask, int mw, int mh,
                                float sx, float sy);

// Object-centered square crop for small removals. The native mask bounds are
// exclusive at x1/y1. Padding is max(32, 1.6*max(mask width,height)); native
// sides over 1024 or larger than the image return FALSE for the tiled fallback.
// The decision is independent of preview scale. Output crop dimensions are
// square and clamped to the pw/ph proxy grid. Exposed for headless tests.
gboolean lama_baseline_single_crop_bounds(int bbox_x0, int bbox_y0,
                                          int bbox_x1, int bbox_y1,
                                          int w, int h, int pw, int ph, float scale,
                                          int *crop_x, int *crop_y,
                                          int *crop_w, int *crop_h);

// The side of the largest all-mask square, and the long edge to fill a mask at
// (0 for the native size). max_edge is the preview's size, 0 for Apply; only a
// thin mask over many tiles takes it.
int lama_baseline_mask_thickness(const uint8_t *mask, const int w, const int h);
int lama_baseline_fill_edge(const lama_baseline_t *b, const uint8_t *native_mask,
                            const int max_edge);

// Blend working RGB by alpha: out = orig*(1-alpha) + gen*alpha.
void lama_baseline_blend_rgb(const float orig[3], const float gen[3],
                             float alpha, float out[3]);

// Hanning overlap weight for tile accumulation, matching lama_remove.c.
// Returns the RAW weight without floor. The caller must apply the floor
// to the PRODUCT of x and y weights:
//   wgt = MAX(hanning(x, tw) * hanning(y, th), 1e-3f)
// This matches lama_remove.c's "small floor so a mask on the image border
// never turns into black" rationale.
float lama_baseline_hanning_weight(int i, int n);

// Composite decision for one RAW site. When alpha==0 the native uint16
// sample is copied bit-exact (out_adc = native_adc, returns TRUE).
// When alpha>0 the working RGB is blended and the photosite's channel is
// re-mosaicked with unit WB, clipped to clip_max.
//
// orig_working/gen_working: normalized un-WB'd camRGB at this site
// native_adc: the source CFA uint16 sample
// out_adc: result to write into the patched CFA
// returns TRUE when the native sample was copied unchanged
gboolean lama_baseline_composite_raw_site(
    int row, int col, const lama_baseline_cfa_t *cfa,
    const float black[4], const float range[4], float clip_max,
    const float orig_working[3], const float gen_working[3],
    float alpha, uint16_t native_adc,
    uint16_t *out_adc);

// Composite one JPEG pixel (4ch uint8). When alpha==0 the native 4ch pixel
// is copied bit-exact. When alpha>0, RGB channels are blended in sRGB
// space; the 4th channel (X/alpha padding from JCS_EXT_RGBX) is preserved
// from the native pixel.
//
// native_px: 4 uint8 values (R,G,B,X)
// gen_srgb: generated sRGB [0,1] (3 channels)
// alpha: blend factor [0,1]
// out_px: 4 uint8 result
void lama_baseline_composite_jpeg_pixel(const uint8_t native_px[4],
                                        const float gen_srgb[3],
                                        float alpha,
                                        uint8_t out_px[4]);

// Detect whether ICC profile bytes describe an sRGB (or absent) profile.
// Uses littleCMS to open the profile and compare its colorants against
// the sRGB primaries. Returns TRUE for sRGB/absent, FALSE for other RGB
// profiles. Returns -1 for non-RGB or unparseable profiles.
// Exposed for testing ICC detection without a JPEG file.
int lama_baseline_icc_is_srgb(const uint8_t *icc, size_t icc_len);

G_END_DECLS
