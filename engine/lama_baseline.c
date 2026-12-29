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
 * See lama_baseline.h for the API contract and the design note
 * (notes/lama-apply-editable-design.md revision 4) for the approved
 * architecture.
 */

#include "lama_baseline.h"
#include "engine.h"
#include "removal_finish.h"
#include "develop/imageop_math.h"

#include <math.h>
#include <setjmp.h>
#include <string.h>
#include <lcms2.h>

// ---------------------------------------------------------------- constants

#define LB_TILE 512
#define LB_STRIDE 384
#define LB_MASK_CONTEXT 32
#define LB_TILE_MARGIN 96   // photo wanted on every side of a mask filled by one tile
#define LB_BAND_ROWS 256
#define LB_BAND_OVERLAP 32

// D65 sRGB -> XYZ matrix (row-major 3x3), from
// darktable/src/common/colorspaces_inline_conversions.h.
static const float _srgb_to_xyz_d65[9] = {
  0.4124564f, 0.3575761f, 0.1804375f,
  0.2126729f, 0.7151522f, 0.0721750f,
  0.0193339f, 0.1191920f, 0.9503041f,
};

// sRGB colorant primaries in XYZ, D50 Bradford-adapted as stored in ICC
// profiles (the ICC specification mandates D50 as the profile connection
// space white point). These match darktable's sRGB_to_xyz_transposed in
// colorspaces_inline_conversions.h and the lcms built-in sRGB profile.
static const float _srgb_red_xyz[3]   = { 0.4360747f, 0.2225045f, 0.0139322f };
static const float _srgb_green_xyz[3] = { 0.3850649f, 0.7168786f, 0.0971045f };
static const float _srgb_blue_xyz[3]  = { 0.1430804f, 0.0606169f, 0.7141733f };

// ---------------------------------------------------------------- internal struct

struct lama_baseline_t
{
  lama_baseline_kind_t kind;
  int width, height;
  dt_imgid_t imgid;

  void *native_pixels;
  size_t native_bytes;
  void *patched_pixels;

  lama_baseline_cfa_t cfa;
  float black[4], range[4], white;
  float wb_coeffs[4];
  float adobe_XYZ_to_CAM[4][3];
  int crop_x, crop_y, p_width, p_height;

  // Working-grid info (RAW only, set by _build_working_image).
  int work_width, work_height;
  int work_crop_x, work_crop_y;
  gboolean work_valid;

  uint8_t *icc_profile;
  size_t icc_len;
  gboolean icc_is_srgb;
  cmsHPROFILE icc_src_profile;
  cmsHTRANSFORM icc_to_srgb;
  cmsHTRANSFORM icc_from_srgb;

  float *working_rgb;
  float exposure;  // computed from the working image for proxy normalization
  // the working pixels the proxy clipped in any tile, for the identity probe
  gboolean track_clipped;
  uint8_t *clipped;
  gboolean finish;   // work the model's fill into the photo (removal_finish.c)
};

// ---------------------------------------------------------------- result strings

const char *lama_baseline_result_string(lama_baseline_result_t r)
{
  switch(r)
  {
    case LAMA_BASELINE_OK:                     return "ok";
    case LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR: return "unsupported sensor class (4-color, monochrome)";
    case LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE: return "unsupported pixel datatype (need uint16 Bayer or X-Trans CFA or uint8 JPEG)";
    case LAMA_BASELINE_ERR_NOT_FOUND:          return "image not found";
    case LAMA_BASELINE_ERR_IO:                 return "i/o error";
    case LAMA_BASELINE_ERR_MEMORY:             return "out of memory";
    case LAMA_BASELINE_ERR_GEOMETRY:           return "geometry transform failed";
    case LAMA_BASELINE_ERR_COLOR_UNSUPPORTED:  return "unsupported JPEG color profile (non-RGB)";
    case LAMA_BASELINE_ERR_CANCELLED:          return "cancelled";
    case LAMA_BASELINE_ERR_INFERENCE:          return "inference failed";
    case LAMA_BASELINE_ERR_INVALID_ARGUMENT:   return "invalid argument";
    default:                                   return "unknown error";
  }
}

void lama_baseline_clamp_report_reset(lama_baseline_clamp_report_t *r)
{
  if(!r) return;
  r->samples_clamped_negative = 0;
  r->samples_clamped_above_white = 0;
  r->samples_inverse_clamped = 0;
}

// ---------------------------------------------------------------- 3x3 matrix helpers

static void _mat3_apply(const float m[9], const float v[3], float out[3])
{
  for(int i = 0; i < 3; i++)
  {
    float s = 0.0f;
    for(int j = 0; j < 3; j++) s += m[i * 3 + j] * v[j];
    out[i] = s;
  }
}

static gboolean _mat3_invert(const float in[9], float out[9])
{
  const float a = in[0], b = in[1], c = in[2];
  const float d = in[3], e = in[4], f = in[5];
  const float g = in[6], h = in[7], i = in[8];
  const float A = e * i - f * h;
  const float B = -(d * i - f * g);
  const float C = d * h - e * g;
  const float det = a * A + b * B + c * C;
  if(fabsf(det) < 1e-12f) return FALSE;
  const float inv = 1.0f / det;
  out[0] = A * inv;
  out[1] = -(b * i - c * h) * inv;
  out[2] = (b * f - c * e) * inv;
  out[3] = B * inv;
  out[4] = (a * i - c * g) * inv;
  out[5] = -(a * f - c * d) * inv;
  out[6] = C * inv;
  out[7] = -(a * h - b * g) * inv;
  out[8] = (a * e - b * d) * inv;
  return TRUE;
}

static void _mat3_mul(const float a[9], const float b[9], float out[9])
{
  for(int r = 0; r < 3; r++)
    for(int c = 0; c < 3; c++)
    {
      float s = 0.0f;
      for(int k = 0; k < 3; k++)
        s += a[r * 3 + k] * b[k * 3 + c];
      out[r * 3 + c] = s;
    }
}

static void _mat3_identity(float out[9])
{
  out[0] = out[4] = out[8] = 1.0f;
  out[1] = out[2] = out[3] = out[5] = out[6] = out[7] = 0.0f;
}

static void _xyz_to_cam_3x3(const float xyz_to_cam[4][3], float out[9])
{
  for(int r = 0; r < 3; r++)
    for(int c = 0; c < 3; c++)
      out[r * 3 + c] = xyz_to_cam[r][c];
}

// Match dt_colorspaces_conversion_matrices_rgb(): normalize each row of
// XYZ_to_CAM * sRGB_to_XYZ_D65 by its row sum so WB'd neutral (1,1,1) maps
// to linear sRGB (1,1,1) instead of applying white balance twice.
static void _build_proxy_matrices(const float xyz_to_cam[4][3],
                                  float srgb_to_cam[9],
                                  float cam_to_srgb[9])
{
  float x2c[9];
  _xyz_to_cam_3x3(xyz_to_cam, x2c);
  _mat3_mul(x2c, _srgb_to_xyz_d65, srgb_to_cam);

  for(int r = 0; r < 3; r++)
  {
    const float sum = srgb_to_cam[r * 3 + 0]
                    + srgb_to_cam[r * 3 + 1]
                    + srgb_to_cam[r * 3 + 2];
    if(fabsf(sum) < 1e-6f)
    {
      _mat3_identity(srgb_to_cam);
      _mat3_identity(cam_to_srgb);
      return;
    }
    const float inv_sum = 1.0f / sum;
    for(int c = 0; c < 3; c++)
      srgb_to_cam[r * 3 + c] *= inv_sum;
  }

  if(!_mat3_invert(srgb_to_cam, cam_to_srgb))
  {
    _mat3_identity(srgb_to_cam);
    _mat3_identity(cam_to_srgb);
  }
}

// ---------------------------------------------------------------- sRGB gamma

static float _srgb_gamma(float v)
{
  return v <= 0.0031308f ? 12.92f * v
                         : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
}

static float _srgb_inverse_gamma(float v)
{
  return v <= 0.04045f ? v / 12.92f
                       : powf((v + 0.055f) / 1.055f, 2.4f);
}

// ---------------------------------------------------------------- pure: color proxy

void lama_baseline_proxy_forward(const float cam_rgb[3],
                                 const float wb[3],
                                 const float xyz_to_cam[4][3],
                                 float exposure,
                                 float out_srgb[3],
                                 gboolean *clamped_negative,
                                 gboolean *clamped_above_white)
{
  if(clamped_negative) *clamped_negative = FALSE;
  if(clamped_above_white) *clamped_above_white = FALSE;

  float wb_exp[3];
  for(int c = 0; c < 3; c++)
    wb_exp[c] = cam_rgb[c] * wb[c] * exposure;

  float srgb_to_cam[9], cam_to_srgb[9];
  _build_proxy_matrices(xyz_to_cam, srgb_to_cam, cam_to_srgb);

  float lin_srgb[3];
  _mat3_apply(cam_to_srgb, wb_exp, lin_srgb);

  for(int c = 0; c < 3; c++)
  {
    if(lin_srgb[c] < 0.0f)
    {
      if(clamped_negative) *clamped_negative = TRUE;
      lin_srgb[c] = 0.0f;
    }
  }

  for(int c = 0; c < 3; c++)
    out_srgb[c] = _srgb_gamma(lin_srgb[c]);

  for(int c = 0; c < 3; c++)
  {
    if(out_srgb[c] > 1.0f)
    {
      if(clamped_above_white) *clamped_above_white = TRUE;
      out_srgb[c] = 1.0f;
    }
    if(out_srgb[c] < 0.0f) out_srgb[c] = 0.0f;
  }
}

void lama_baseline_proxy_inverse(const float srgb[3],
                                 const float wb[3],
                                 const float xyz_to_cam[4][3],
                                 float exposure,
                                 float out_cam_rgb[3],
                                 gboolean *clamped)
{
  if(clamped) *clamped = FALSE;

  float s[3];
  for(int c = 0; c < 3; c++)
  {
    s[c] = srgb[c];
    if(s[c] < 0.0f) { s[c] = 0.0f; if(clamped) *clamped = TRUE; }
    if(s[c] > 1.0f) { s[c] = 1.0f; if(clamped) *clamped = TRUE; }
  }

  float lin[3];
  for(int c = 0; c < 3; c++)
    lin[c] = _srgb_inverse_gamma(s[c]);

  float srgb_to_cam[9], cam_to_srgb[9];
  _build_proxy_matrices(xyz_to_cam, srgb_to_cam, cam_to_srgb);

  float wb_exp[3];
  _mat3_apply(srgb_to_cam, lin, wb_exp);

  const float inv_exp = exposure > 1e-12f ? 1.0f / exposure : 1.0f;
  for(int c = 0; c < 3; c++)
  {
    const float w = wb[c] > 1e-12f ? wb[c] : 1.0f;
    out_cam_rgb[c] = wb_exp[c] * inv_exp / w;
  }
}

float lama_baseline_surround_exposure(double channel_sum,
                                      size_t sample_count,
                                      float fallback)
{
  if(sample_count == 0) return fallback;
  const double mean = channel_sum / (3.0 * (double)sample_count);
  // Bright local surrounds may need exposure below the tiled path's former
  // 1.0 floor. The identical value is used for inverse, so the domain
  // roundtrip cancels inside the unclamped domain.
  if(mean <= 1e-6) return fallback;
  return CLAMPF((float)(0.18 / mean), 0.05f, 100.0f);
}

// ---------------------------------------------------------------- pure: re-mosaic

int lama_baseline_fc(int row, int col, const lama_baseline_cfa_t *cfa)
{
  if(cfa->filters == 9u) return FCxtrans(row, col, NULL, cfa->xtrans);
  return (cfa->filters >> ((((row << 1) & 14) + (col & 1)) << 1)) & 3;
}

uint16_t lama_baseline_remosaic_site(int row, int col,
                                     const float black[4],
                                     const float range[4],
                                     float clip_max,
                                     float cam_value)
{
  // Unit WB: the inverse proxy already undid WB. Per-site black/range on
  // the full sensor filters grid. Clipped to [0, clip_max] (the source
  // white level), not a hardcoded 65535.
  const int parity = ((row & 1) << 1) | (col & 1);
  const float adc = cam_value * range[parity] + black[parity];
  const float clipped = adc < 0.0f ? 0.0f
                      : (adc > clip_max ? clip_max : adc);
  return (uint16_t)(clipped + 0.5f);
}

// ---------------------------------------------------------------- pure: mask sampling

float lama_baseline_mask_sample(const uint8_t *mask, int mw, int mh,
                                float sx, float sy)
{
  if(!mask || mw <= 0 || mh <= 0) return 0.0f;
  sx = CLAMPF(sx, 0.0f, (float)(mw - 1));
  sy = CLAMPF(sy, 0.0f, (float)(mh - 1));
  const int x0 = (int)floorf(sx);
  const int y0 = (int)floorf(sy);
  const int x1 = MIN(x0 + 1, mw - 1);
  const int y1 = MIN(y0 + 1, mh - 1);
  const float fx = sx - x0;
  const float fy = sy - y0;
  const float v00 = mask[(size_t)y0 * mw + x0] / 255.0f;
  const float v01 = mask[(size_t)y0 * mw + x1] / 255.0f;
  const float v10 = mask[(size_t)y1 * mw + x0] / 255.0f;
  const float v11 = mask[(size_t)y1 * mw + x1] / 255.0f;
  const float a = v00 * (1.0f - fx) + v01 * fx;
  const float b = v10 * (1.0f - fx) + v11 * fx;
  return a * (1.0f - fy) + b * fy;
}

// ---------------------------------------------------------------- pure: blending

void lama_baseline_blend_rgb(const float orig[3], const float gen[3],
                             float alpha, float out[3])
{
  const float a = CLAMPF(alpha, 0.0f, 1.0f);
  for(int c = 0; c < 3; c++)
    out[c] = orig[c] * (1.0f - a) + gen[c] * a;
}

float lama_baseline_hanning_weight(int i, int n)
{
  if(n <= 0) return 1.0f;
  // Raw Hanning weight WITHOUT floor. The floor (1e-3) is applied to the
  // PRODUCT wx*wy at the accumulation site, matching lama_remove.c:
  //   wgt = MAX(wx * wy, 1e-3f)
  return 0.5f - 0.5f * cosf(2.0f * M_PI * ((float)i + 0.5f) / (float)n);
}

// ---------------------------------------------------------------- pure: composite decisions

gboolean lama_baseline_composite_raw_site(
    int row, int col, const lama_baseline_cfa_t *cfa,
    const float black[4], const float range[4], float clip_max,
    const float orig_working[3], const float gen_working[3],
    float alpha, uint16_t native_adc,
    uint16_t *out_adc)
{
  if(alpha <= 0.0f)
  {
    *out_adc = native_adc;
    return TRUE;
  }
  float blended[3];
  lama_baseline_blend_rgb(orig_working, gen_working, alpha, blended);
  const int ch = lama_baseline_fc(row, col, cfa);
  *out_adc = lama_baseline_remosaic_site(row, col, black, range,
                                         clip_max, blended[ch]);
  return FALSE;
}

void lama_baseline_composite_jpeg_pixel(const uint8_t native_px[4],
                                        const float gen_srgb[3],
                                        float alpha,
                                        uint8_t out_px[4])
{
  if(alpha <= 0.0f)
  {
    memcpy(out_px, native_px, 4);
    return;
  }
  const float a = CLAMPF(alpha, 0.0f, 1.0f);
  for(int c = 0; c < 3; c++)
  {
    const float orig = native_px[c] / 255.0f;
    const float blended = orig * (1.0f - a) + gen_srgb[c] * a;
    out_px[c] = (uint8_t)(CLAMPF(blended, 0.0f, 1.0f) * 255.0f + 0.5f);
  }
  out_px[3] = native_px[3];
}

// ---------------------------------------------------------------- pure: JPEG uint8 -> float layout

void lama_baseline_jpeg_u8_to_float(const uint8_t *in, float *out,
                                    int width, int height)
{
  // Match dt_imageio_flip_buffers_ui8_to_float with black=0, white=255,
  // channels=4, orientation=0. The 4th channel (X padding) becomes 1.0.
  const size_t n = (size_t)width * height;
  for(size_t k = 0; k < n; k++)
  {
    out[k * 4 + 0] = in[k * 4 + 0] / 255.0f;
    out[k * 4 + 1] = in[k * 4 + 1] / 255.0f;
    out[k * 4 + 2] = in[k * 4 + 2] / 255.0f;
    out[k * 4 + 3] = 1.0f;
  }
}

void lama_baseline_jpeg_mipmap_delta(const uint8_t *source,
                                     const uint8_t *patched,
                                     int width, int height,
                                     float *mipmap, int mip_w, int mip_h)
{
  // Add only the native patch delta to darktable's own reduced float mipmap.
  // Unchanged pixels never enter the calculation, so everything outside the
  // patch bbox remains bit-exact. Area weights cover partial edge pixels.
  if(!source || !patched || !mipmap || width <= 0 || height <= 0
     || mip_w <= 0 || mip_h <= 0) return;
  int x0 = width, y0 = height, x1 = -1, y1 = -1;
  for(int y = 0; y < height; y++)
    for(int x = 0; x < width; x++)
    {
      const size_t k = ((size_t)y * width + x) * 4;
      if(source[k] == patched[k] && source[k + 1] == patched[k + 1]
         && source[k + 2] == patched[k + 2]) continue;
      x0 = MIN(x0, x); y0 = MIN(y0, y);
      x1 = MAX(x1, x); y1 = MAX(y1, y);
    }
  if(x1 < 0) return;

  for(int my = 0; my < mip_h; my++)
  {
    const double y_start = (double)my * height / mip_h;
    const double y_end = (double)(my + 1) * height / mip_h;
    const int sy0 = MAX(y0, (int)floor(y_start));
    const int sy1 = MIN(y1 + 1, (int)ceil(y_end));
    if(sy0 >= sy1) continue;
    for(int mx = 0; mx < mip_w; mx++)
    {
      const double x_start = (double)mx * width / mip_w;
      const double x_end = (double)(mx + 1) * width / mip_w;
      const int sx0 = MAX(x0, (int)floor(x_start));
      const int sx1 = MIN(x1 + 1, (int)ceil(x_end));
      if(sx0 >= sx1) continue;
      double sum[3] = { 0.0, 0.0, 0.0 };
      const double area = (x_end - x_start) * (y_end - y_start);
      if(area <= 0.0) continue;
      for(int sy = sy0; sy < sy1; sy++)
      {
        const double wy = MIN(y_end, sy + 1.0) - MAX(y_start, (double)sy);
        if(wy <= 0.0) continue;
        for(int sx = sx0; sx < sx1; sx++)
        {
          const double wx = MIN(x_end, sx + 1.0) - MAX(x_start, (double)sx);
          if(wx <= 0.0) continue;
          const double weight = wx * wy;
          const size_t k = ((size_t)sy * width + sx) * 4;
          for(int c = 0; c < 3; c++)
            sum[c] += ((int)patched[k + c] - (int)source[k + c]) * weight;
        }
      }
      const size_t dst = ((size_t)my * mip_w + mx) * 4;
      for(int c = 0; c < 3; c++)
        mipmap[dst + c] = CLAMPF(mipmap[dst + c] + sum[c] / (area * 255.0), 0.0f, 1.0f);
    }
  }
}

// ---------------------------------------------------------------- pure: ICC detection

static gboolean _xyz_close(const float a[3], const float b[3], float tol)
{
  for(int i = 0; i < 3; i++)
    if(fabsf(a[i] - b[i]) > tol) return FALSE;
  return TRUE;
}

int lama_baseline_icc_is_srgb(const uint8_t *icc, size_t icc_len)
{
  if(!icc || icc_len == 0) return 1;

  cmsHPROFILE profile = cmsOpenProfileFromMem(icc, (cmsUInt32Number)icc_len);
  if(!profile) return -1;

  if(cmsGetColorSpace(profile) != cmsSigRgbData)
  {
    cmsCloseProfile(profile);
    return -1;
  }

  const cmsCIEXYZ *red   = cmsReadTag(profile, cmsSigRedColorantTag);
  const cmsCIEXYZ *green = cmsReadTag(profile, cmsSigGreenColorantTag);
  const cmsCIEXYZ *blue  = cmsReadTag(profile, cmsSigBlueColorantTag);

  gboolean is_srgb = FALSE;
  if(red && green && blue)
  {
    const float r[3] = { (float)red->X,   (float)red->Y,   (float)red->Z };
    const float g[3] = { (float)green->X, (float)green->Y, (float)green->Z };
    const float b[3] = { (float)blue->X,  (float)blue->Y,  (float)blue->Z };
    is_srgb = _xyz_close(r, _srgb_red_xyz, 0.01f)
           && _xyz_close(g, _srgb_green_xyz, 0.01f)
           && _xyz_close(b, _srgb_blue_xyz, 0.01f);
  }

  cmsCloseProfile(profile);
  return is_srgb ? 1 : 0;
}

// ---------------------------------------------------------------- introspection

lama_baseline_kind_t lama_baseline_kind(const lama_baseline_t *b)
{
  return b ? b->kind : LAMA_BASELINE_KIND_RAW_CFA_U16;
}

int lama_baseline_width(const lama_baseline_t *b)  { return b ? b->width : 0; }
int lama_baseline_height(const lama_baseline_t *b) { return b ? b->height : 0; }

gboolean lama_baseline_working_info(const lama_baseline_t *b,
                                    int *work_width, int *work_height,
                                    int *work_crop_x, int *work_crop_y)
{
  if(!b || !b->work_valid) return FALSE;
  if(work_width) *work_width = b->work_width;
  if(work_height) *work_height = b->work_height;
  if(work_crop_x) *work_crop_x = b->work_crop_x;
  if(work_crop_y) *work_crop_y = b->work_crop_y;
  return TRUE;
}

gboolean lama_baseline_set_native(lama_baseline_t *b, const void *pixels)
{
  if(!b || !pixels || b->kind != LAMA_BASELINE_KIND_RAW_CFA_U16) return FALSE;
  // the caller may hand back this baseline's own pixels
  if(pixels != b->native_pixels) memcpy(b->native_pixels, pixels, b->native_bytes);
  g_clear_pointer(&b->patched_pixels, g_free);
  return TRUE;
}

const void *lama_baseline_native_pixels(const lama_baseline_t *b)
{
  if(!b) return NULL;
  return b->patched_pixels ? b->patched_pixels : b->native_pixels;
}

const void *lama_baseline_source_pixels(const lama_baseline_t *b)
{
  return b ? b->native_pixels : NULL;
}

const float *lama_baseline_working_pixels(const lama_baseline_t *b)
{
  return b ? b->working_rgb : NULL;
}

void lama_baseline_track_clipped(lama_baseline_t *b)
{
  if(b) b->track_clipped = TRUE;
}

void lama_baseline_finish(lama_baseline_t *b)
{
  if(b) b->finish = TRUE;
}

const uint8_t *lama_baseline_clipped(const lama_baseline_t *b)
{
  return b ? b->clipped : NULL;
}

float lama_baseline_exposure(const lama_baseline_t *b)
{
  return b ? b->exposure : 0.0f;
}

gboolean lama_baseline_raw_info(const lama_baseline_t *b,
                                lama_baseline_cfa_t *cfa,
                                float black[4], float range[4], float *white,
                                float wb_coeffs[4],
                                float adobe_XYZ_to_CAM[4][3],
                                int *crop_x, int *crop_y,
                                int *p_width, int *p_height)
{
  if(!b || b->kind != LAMA_BASELINE_KIND_RAW_CFA_U16) return FALSE;
  if(cfa) *cfa = b->cfa;
  if(black) memcpy(black, b->black, sizeof(b->black));
  if(range) memcpy(range, b->range, sizeof(b->range));
  if(white) *white = b->white;
  if(wb_coeffs) memcpy(wb_coeffs, b->wb_coeffs, sizeof(b->wb_coeffs));
  if(adobe_XYZ_to_CAM) memcpy(adobe_XYZ_to_CAM, b->adobe_XYZ_to_CAM,
                              sizeof(b->adobe_XYZ_to_CAM));
  if(crop_x) *crop_x = b->crop_x;
  if(crop_y) *crop_y = b->crop_y;
  if(p_width) *p_width = b->p_width;
  if(p_height) *p_height = b->p_height;
  return TRUE;
}

gboolean lama_baseline_jpeg_icc(const lama_baseline_t *b,
                                const uint8_t **icc, size_t *icc_len,
                                gboolean *is_srgb)
{
  if(!b || b->kind != LAMA_BASELINE_KIND_JPEG_U8_4CH) return FALSE;
  if(icc) *icc = b->icc_profile;
  if(icc_len) *icc_len = b->icc_len;
  if(is_srgb) *is_srgb = b->icc_is_srgb;
  return TRUE;
}

// ---------------------------------------------------------------- test-only constructor

// Forward declaration: defined below with the open path.
static lama_baseline_result_t _setup_icc_transforms(lama_baseline_t *b,
                                                     char **err);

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
                                         size_t icc_len)
{
  if(width <= 0 || height <= 0 || !native_pixels || native_bytes == 0)
    return NULL;

  lama_baseline_t *b = g_new0(lama_baseline_t, 1);
  b->kind = kind;
  b->width = width;
  b->height = height;
  b->imgid = 0;
  b->native_pixels = native_pixels;
  b->native_bytes = native_bytes;

  if(kind == LAMA_BASELINE_KIND_RAW_CFA_U16)
  {
    if(cfa) b->cfa = *cfa;
    b->white = white > 0.0f ? white : 65535.0f;
    if(black) memcpy(b->black, black, sizeof(b->black));
    if(range) memcpy(b->range, range, sizeof(b->range));
    if(wb_coeffs) memcpy(b->wb_coeffs, wb_coeffs, sizeof(b->wb_coeffs));
    if(adobe_XYZ_to_CAM)
      memcpy(b->adobe_XYZ_to_CAM, adobe_XYZ_to_CAM, sizeof(b->adobe_XYZ_to_CAM));
    b->crop_x = crop_x;
    b->crop_y = crop_y;
    b->p_width = p_width;
    b->p_height = p_height;
    b->work_width = p_width > 0 ? p_width : width;
    b->work_height = p_height > 0 ? p_height : height;
    b->work_crop_x = crop_x;
    b->work_crop_y = crop_y;
    b->work_valid = TRUE;
  }
  else
  {
    if(icc_profile && icc_len > 0)
    {
      b->icc_profile = g_try_malloc(icc_len);
      if(b->icc_profile)
        memcpy(b->icc_profile, icc_profile, icc_len);
      b->icc_len = icc_len;
    }
    // Set up ICC transforms (same validation as the real open path).
    // Non-sRGB/unparseable profiles without both transforms fail here.
    char *icc_err = NULL;
    const lama_baseline_result_t icc_res = _setup_icc_transforms(b, &icc_err);
    if(icc_res != LAMA_BASELINE_OK)
    {
      g_free(icc_err);
      lama_baseline_close(b);
      return NULL;
    }
  }

  return b;
}

// ---------------------------------------------------------------- sensor classification

static lama_baseline_result_t _classify_sensor(const dt_image_t *img,
                                                lama_baseline_kind_t *kind,
                                                char **err)
{
  if(!img) return LAMA_BASELINE_ERR_INVALID_ARGUMENT;

  const gboolean is_raw = (img->flags & (DT_IMAGE_RAW | DT_IMAGE_S_RAW)) != 0;

  if(!is_raw)
  {
    const char *extension = strrchr(img->filename, '.');
    const gboolean is_jpeg = extension
      && (!g_ascii_strcasecmp(extension, ".jpg")
          || !g_ascii_strcasecmp(extension, ".jpeg"));
    if(!is_jpeg)
    {
      *err = g_strdup("only JPEG LDR images are supported for generative removal; use a JPEG or uint16 Bayer or X-Trans RAW source");
      return LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE;
    }
    *kind = LAMA_BASELINE_KIND_JPEG_U8_4CH;
    return LAMA_BASELINE_OK;
  }

  if(img->flags & (DT_IMAGE_MONOCHROME | DT_IMAGE_MONOCHROME_BAYER))
  {
    *err = g_strdup("monochrome sensors are not supported for generative removal");
    return LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR;
  }
  if(img->flags & DT_IMAGE_4BAYER)
  {
    *err = g_strdup("4-color (4BAYER/CYGM/RGBE) sensors have no canonical RGB-to-mosaic mapping; refusing rather than corrupting the derivative");
    return LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR;
  }
  if(img->fuji_rotation_pos != 0)
  {
    *err = g_strdup("legacy Fuji Super CCD (diamond CFA) is not supported");
    return LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR;
  }

  const uint32_t filters = img->buf_dsc.filters;
  if(filters == 0u)
  {
    *err = g_strdup("linear/demosaicked raw (filters=0) is not supported; need a Bayer or X-Trans CFA source");
    return LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE;
  }

  if(img->buf_dsc.datatype != TYPE_UINT16 || img->buf_dsc.channels != 1)
  {
    *err = g_strdup_printf("unsupported raw datatype %d (need uint16 Bayer or X-Trans CFA)",
                           (int)img->buf_dsc.datatype);
    return LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE;
  }

  *kind = LAMA_BASELINE_KIND_RAW_CFA_U16;
  return LAMA_BASELINE_OK;
}

// ---------------------------------------------------------------- ICC transform setup

static lama_baseline_result_t _setup_icc_transforms(lama_baseline_t *b,
                                                     char **err)
{
  b->icc_src_profile = NULL;
  b->icc_to_srgb = NULL;
  b->icc_from_srgb = NULL;

  if(!b->icc_profile || b->icc_len == 0)
  {
    b->icc_is_srgb = TRUE;
    return LAMA_BASELINE_OK;
  }

  const int srgb = lama_baseline_icc_is_srgb(b->icc_profile, b->icc_len);
  if(srgb < 0)
  {
    *err = g_strdup("JPEG has a non-RGB or unparseable ICC profile (CMYK, gray, etc.); only RGB profiles are supported");
    return LAMA_BASELINE_ERR_COLOR_UNSUPPORTED;
  }
  if(srgb == 1)
  {
    b->icc_is_srgb = TRUE;
    return LAMA_BASELINE_OK;
  }

  b->icc_is_srgb = FALSE;
  b->icc_src_profile = cmsOpenProfileFromMem(b->icc_profile,
                                              (cmsUInt32Number)b->icc_len);
  if(!b->icc_src_profile)
  {
    *err = g_strdup("cannot open JPEG ICC profile for color transform");
    return LAMA_BASELINE_ERR_COLOR_UNSUPPORTED;
  }

  cmsHPROFILE srgb_profile = cmsCreate_sRGBProfile();
  if(!srgb_profile)
  {
    *err = g_strdup("cannot create sRGB profile for ICC roundtrip");
    cmsCloseProfile(b->icc_src_profile);
    b->icc_src_profile = NULL;
    return LAMA_BASELINE_ERR_COLOR_UNSUPPORTED;
  }

  b->icc_to_srgb = cmsCreateTransform(b->icc_src_profile, TYPE_RGB_FLT,
                                      srgb_profile, TYPE_RGB_FLT,
                                      INTENT_RELATIVE_COLORIMETRIC, 0);
  b->icc_from_srgb = cmsCreateTransform(srgb_profile, TYPE_RGB_FLT,
                                        b->icc_src_profile, TYPE_RGB_FLT,
                                        INTENT_RELATIVE_COLORIMETRIC, 0);
  cmsCloseProfile(srgb_profile);

  if(!b->icc_to_srgb || !b->icc_from_srgb)
  {
    *err = g_strdup("cannot create ICC roundtrip transforms");
    if(b->icc_to_srgb) cmsDeleteTransform(b->icc_to_srgb);
    if(b->icc_from_srgb) cmsDeleteTransform(b->icc_from_srgb);
    cmsCloseProfile(b->icc_src_profile);
    b->icc_to_srgb = b->icc_from_srgb = NULL;
    b->icc_src_profile = NULL;
    return LAMA_BASELINE_ERR_COLOR_UNSUPPORTED;
  }

  return LAMA_BASELINE_OK;
}

// ---------------------------------------------------------------- open

lama_baseline_result_t lama_baseline_open(dt_imgid_t imgid,
                                          lama_baseline_t **out,
                                          char **err)
{
  if(!out) return LAMA_BASELINE_ERR_INVALID_ARGUMENT;
  *out = NULL;
  if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
  {
    *err = g_strdup("no valid image given");
    return LAMA_BASELINE_ERR_NOT_FOUND;
  }

  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);
  const dt_image_t *img = &dev.image_storage;

  lama_baseline_kind_t kind;
  const lama_baseline_result_t cls = _classify_sensor(img, &kind, err);
  if(cls != LAMA_BASELINE_OK)
  {
    dt_dev_cleanup(&dev);
    return cls;
  }

  lama_baseline_t *b = g_new0(lama_baseline_t, 1);
  b->kind = kind;
  b->imgid = imgid;

  lama_baseline_result_t res = LAMA_BASELINE_OK;

  if(kind == LAMA_BASELINE_KIND_RAW_CFA_U16)
  {
    dt_mipmap_buffer_t mbuf;
    dt_mipmap_cache_get(&mbuf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
    if(!mbuf.buf || mbuf.width <= 0 || mbuf.height <= 0)
    {
      *err = g_strdup_printf("cannot read image %d mipmap", (int)imgid);
      res = LAMA_BASELINE_ERR_IO;
      dt_mipmap_cache_release(&mbuf);
      goto fail;
    }
    b->width = mbuf.width;
    b->height = mbuf.height;
    b->native_bytes = (size_t)b->width * b->height * sizeof(uint16_t);
    b->native_pixels = g_try_malloc(b->native_bytes);
    if(!b->native_pixels)
    {
      *err = g_strdup("out of memory for native CFA copy");
      res = LAMA_BASELINE_ERR_MEMORY;
      dt_mipmap_cache_release(&mbuf);
      goto fail;
    }
    memcpy(b->native_pixels, mbuf.buf, b->native_bytes);
    dt_mipmap_cache_release(&mbuf);

    b->cfa.filters = img->buf_dsc.filters;
    memcpy(b->cfa.xtrans, img->buf_dsc.xtrans, sizeof(b->cfa.xtrans));
    b->white = img->raw_white_point ? (float)img->raw_white_point : 65535.0f;
    {
      const gboolean have_sep =
        img->raw_black_level_separate[0] != 0 ||
        img->raw_black_level_separate[1] != 0 ||
        img->raw_black_level_separate[2] != 0 ||
        img->raw_black_level_separate[3] != 0;
      for(int i = 0; i < 4; i++)
      {
        b->black[i] = have_sep ? (float)img->raw_black_level_separate[i]
                               : (float)img->raw_black_level;
        b->range[i] = b->white - b->black[i];
        if(b->range[i] <= 0.0f) b->range[i] = 1.0f;
      }
    }
    for(int i = 0; i < 4; i++) b->wb_coeffs[i] = img->wb_coeffs[i];
    memcpy(b->adobe_XYZ_to_CAM, img->adobe_XYZ_to_CAM,
           sizeof(b->adobe_XYZ_to_CAM));
    b->crop_x = img->crop_x;
    b->crop_y = img->crop_y;
    b->p_width = img->p_width;
    b->p_height = img->p_height;
  }
  else
  {
    char path[PATH_MAX] = { 0 };
    gboolean from_cache = FALSE;
    dt_image_full_path(imgid, path, sizeof(path), &from_cache);
    if(!path[0])
    {
      *err = g_strdup("cannot resolve image path");
      res = LAMA_BASELINE_ERR_IO;
      goto fail;
    }

    // ICC and pixels use SEPARATE decompress handles. The ICC bytes come
    // from read_icc_profile which uses g_try_malloc; owned by the baseline.
    {
      dt_imageio_jpeg_t jpg;
      if(dt_imageio_jpeg_read_header(path, &jpg) == 0)
      {
        uint8_t *icc = NULL;
        const int icc_len = dt_imageio_jpeg_read_profile(&jpg, &icc);
        if(icc_len > 0 && icc)
        {
          b->icc_profile = icc;
          b->icc_len = (size_t)icc_len;
        }
      }
    }

    {
      dt_imageio_jpeg_t jpg;
      if(dt_imageio_jpeg_read_header(path, &jpg))
      {
        *err = g_strdup_printf("cannot read JPEG header: %s", path);
        res = LAMA_BASELINE_ERR_IO;
        goto fail;
      }
      b->width = jpg.width;
      b->height = jpg.height;
      b->native_bytes = (size_t)b->width * b->height * 4;
      b->native_pixels = g_try_malloc(b->native_bytes);
      if(!b->native_pixels)
      {
        *err = g_strdup("out of memory for JPEG pixel copy");
        res = LAMA_BASELINE_ERR_MEMORY;
        jpeg_destroy_decompress(&jpg.dinfo);
        fclose(jpg.f);
        goto fail;
      }
      if(dt_imageio_jpeg_read(&jpg, b->native_pixels))
      {
        *err = g_strdup_printf("cannot decode JPEG: %s", path);
        res = LAMA_BASELINE_ERR_IO;
        goto fail;
      }
      // The non-JCS_EXTENSIONS decoder (including its runtime fallback)
      // writes only RGB and leaves the fourth byte uninitialized. Make the
      // padding deterministic on every build before any composite copies it.
      uint8_t *jpeg_pixels = (uint8_t *)b->native_pixels;
      const size_t jpeg_count = (size_t)b->width * b->height;
      for(size_t k = 0; k < jpeg_count; k++) jpeg_pixels[4 * k + 3] = 255;
    }

    // Detect the real ICC color space from the profile bytes via lcms and
    // set up the roundtrip transforms.
    res = _setup_icc_transforms(b, err);
    if(res != LAMA_BASELINE_OK) goto fail;
  }

  dt_dev_cleanup(&dev);
  *out = b;
  return LAMA_BASELINE_OK;

fail:
  dt_dev_cleanup(&dev);
  lama_baseline_close(b);
  return res;
}

void lama_baseline_close(lama_baseline_t *b)
{
  if(!b) return;
  if(b->icc_to_srgb) cmsDeleteTransform(b->icc_to_srgb);
  if(b->icc_from_srgb) cmsDeleteTransform(b->icc_from_srgb);
  if(b->icc_src_profile) cmsCloseProfile(b->icc_src_profile);
  g_free(b->native_pixels);
  g_free(b->patched_pixels);
  g_free(b->clipped);
  g_free(b->working_rgb);
  g_free(b->icc_profile);
  g_free(b);
}

// ---------------------------------------------------------------- mask reprojection
// The mask is normalized: sampling uses the dummy pipe's actual processed
// dimensions (pw/ph computed below), not caller-supplied shown dimensions.
// This avoids the crop/rotation mismatch where native-derived shown
// dimensions differ from the pipe's real processed dimensions.

lama_baseline_result_t lama_baseline_reproject_mask(
    lama_baseline_t *b,
    dt_imgid_t imgid,
    const uint8_t *mask, int mw, int mh,
    uint8_t *out_mask,
    char **err)
{
  if(!b || !mask || !out_mask || mw <= 0 || mh <= 0)
    return LAMA_BASELINE_ERR_INVALID_ARGUMENT;

  const int nw = b->width, nh = b->height;

  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);

  dt_dev_pixelpipe_t pipe;
  if(!dt_dev_pixelpipe_init_dummy(&pipe, nw, nh))
  {
    *err = g_strdup("cannot init dummy geometry pipe");
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_GEOMETRY;
  }
  pipe.type = DT_DEV_PIXELPIPE_EXPORT;

  dt_ioppr_resync_modules_order(&dev);
  dt_dev_pixelpipe_set_input(&pipe, &dev, NULL, nw, nh, 1.0f);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);

  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&pipe, &dev, nw, nh, &pw, &ph);
  if(pw <= 0 || ph <= 0)
  {
    *err = g_strdup("geometry pipe has no processed dimensions");
    dt_dev_pixelpipe_cleanup(&pipe);
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_GEOMETRY;
  }
  pipe.processed_width = pw;
  pipe.processed_height = ph;

  const float kx = (float)(mw - 1) / (float)pw;
  const float ky = (float)(mh - 1) / (float)ph;

  const int block_rows = 64;
  float *pts = g_try_malloc((size_t)nw * block_rows * 2 * sizeof(float));
  if(!pts)
  {
    *err = g_strdup("out of memory for transform points");
    dt_dev_pixelpipe_cleanup(&pipe);
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_MEMORY;
  }

  for(int y0 = 0; y0 < nh; y0 += block_rows)
  {
    const int rows = MIN(block_rows, nh - y0);
    const size_t n = (size_t)nw * rows;

    for(int y = 0; y < rows; y++)
      for(int x = 0; x < nw; x++)
      {
        const size_t k = (size_t)y * nw + x;
        pts[2 * k]     = (float)x + 0.5f;
        pts[2 * k + 1] = (float)(y0 + y) + 0.5f;
      }

    if(!dt_dev_distort_transform_plus(&dev, &pipe, 0,
                                      DT_DEV_TRANSFORM_DIR_ALL, pts, n))
    {
      *err = g_strdup("distort transform failed");
      g_free(pts);
      dt_dev_pixelpipe_cleanup(&pipe);
      dt_dev_cleanup(&dev);
      return LAMA_BASELINE_ERR_GEOMETRY;
    }

    for(int y = 0; y < rows; y++)
      for(int x = 0; x < nw; x++)
      {
        const size_t k = (size_t)y * nw + x;
        const float px = pts[2 * k];
        const float py = pts[2 * k + 1];
        float alpha = 0.0f;
        if(!dt_isnan(px) && !dt_isnan(py)
           && px >= 0.0f && py >= 0.0f && px <= (float)pw && py <= (float)ph)
        {
          const float sx = CLAMPF(px * kx, 0.0f, (float)(mw - 1));
          const float sy = CLAMPF(py * ky, 0.0f, (float)(mh - 1));
          alpha = lama_baseline_mask_sample(mask, mw, mh, sx, sy);
        }
        out_mask[(size_t)(y0 + y) * nw + x] =
          (uint8_t)(CLAMPF(alpha, 0.0f, 1.0f) * 255.0f + 0.5f);
      }
  }

  g_free(pts);
  dt_dev_pixelpipe_cleanup(&pipe);
  dt_dev_cleanup(&dev);
  return LAMA_BASELINE_OK;
}

// ---------------------------------------------------------------- working image (RAW)

// Mirror only the committed prefix of the pinned rawprepare piece data.
// module->params can still hold defaults after history replay; piece->data is
// what rawprepare actually used for this render. Keep this layout check next
// to the pinned struct in darktable/src/iop/rawprepare.c when moving the pin.
typedef struct
{
  int32_t left, top, right, bottom;
  float sub[4], div[4], rdiv[4];
  struct
  {
    uint16_t raw_black_level;
    uint16_t raw_white_point;
  } rawprepare;
  gboolean apply_gainmaps;
} _lb_rawprepare_data_prefix_t;
G_STATIC_ASSERT(offsetof(_lb_rawprepare_data_prefix_t, apply_gainmaps) == 68);
G_STATIC_ASSERT(sizeof(_lb_rawprepare_data_prefix_t) == 72);

static gboolean _capture_rawprepare(lama_baseline_t *b,
                                    dt_dev_pixelpipe_iop_t *piece,
                                    char **err)
{
  if(!piece->data)
  {
    *err = g_strdup("cannot read the snapshot's rawprepare parameters");
    return FALSE;
  }
  const _lb_rawprepare_data_prefix_t *d = piece->data;
  if(d->apply_gainmaps)
  {
    *err = g_strdup("rawprepare flat-field correction is not supported for generative removal");
    return FALSE;
  }
  const float white = d->rawprepare.raw_white_point;
  for(int i = 0; i < 4; i++)
  {
    if(d->sub[i] < 0.0f || d->div[i] <= 0.0f || white <= d->sub[i])
    {
      *err = g_strdup("rawprepare white point must be above every black level");
      return FALSE;
    }
    b->black[i] = d->sub[i];
    b->range[i] = d->div[i];
  }
  b->white = white;
  b->crop_x = MAX(0, d->left);
  b->crop_y = MAX(0, d->top);
  b->p_width = b->width - MAX(0, d->left) - MAX(0, d->right);
  b->p_height = b->height - MAX(0, d->top) - MAX(0, d->bottom);
  if(b->p_width <= 0 || b->p_height <= 0)
  {
    *err = g_strdup("rawprepare crop removes the complete image");
    return FALSE;
  }
  return TRUE;
}

// The working image is normalized, un-WB'd camera RGB. In both pinned iop
// order tables rawprepare -> temperature -> demosaic -> colorin -> colorout;
// this keep-list disables temperature (the only mosaic WB multiply), colorin
// (the camera matrix) and colorout (the output transform). Demosaic therefore
// emits camera RGB and the proxy forward transform applies WB/matrix once.
// No output ICC is set here: colorout is disabled and would be its only
// consumer. Real-imgid identity and geometry gates cover band seams, crop
// offset and re-mosaic value correctness.
static lama_baseline_result_t _build_working_image(lama_baseline_t *b,
                                                    dt_imgid_t imgid,
                                                    char **err)
{
  const int w = b->width, h = b->height;

  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);

  dt_dev_pixelpipe_t pipe;
  if(!dt_dev_pixelpipe_init_export(&pipe, w, h,
                                   IMAGEIO_RGB | IMAGEIO_FLOAT, FALSE))
  {
    *err = g_strdup("cannot init working pipe");
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_MEMORY;
  }

  dt_ioppr_resync_modules_order(&dev);
  dt_dev_pixelpipe_set_input(&pipe, &dev, (float *)b->native_pixels,
                             w, h, 1.0f);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);

  gboolean rawprepare_captured = FALSE;
  for(GList *n = pipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *piece = n->data;
    if(!piece->module) continue;
    const gboolean rawprepare = dt_iop_module_is(piece->module, "rawprepare");
    if(rawprepare && !rawprepare_captured)
    {
      if(!_capture_rawprepare(b, piece, err))
      {
        dt_dev_pixelpipe_cleanup(&pipe);
        dt_dev_cleanup(&dev);
        return LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE;
      }
      rawprepare_captured = TRUE;
    }
    const gboolean keep = rawprepare || dt_iop_module_is(piece->module, "demosaic");
    if(!keep) piece->enabled = FALSE;
  }
  if(!rawprepare_captured)
  {
    *err = g_strdup("the working pipe has no rawprepare module");
    dt_dev_pixelpipe_cleanup(&pipe);
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_GEOMETRY;
  }

  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&pipe, &dev, w, h, &pw, &ph);
  if(pw <= 0 || ph <= 0)
  {
    *err = g_strdup("working pipe has no dimensions");
    dt_dev_pixelpipe_cleanup(&pipe);
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_GEOMETRY;
  }
  pipe.processed_width = pw;
  pipe.processed_height = ph;

  // Record working-grid geometry at the PROCESSED dimensions. The crop
  // offset maps native -> working coords ONLY when accessing this buffer.
  b->work_width = pw;
  b->work_height = ph;
  if(b->p_width > 0 && b->p_width <= w && b->crop_x >= 0)
  {
    b->work_crop_x = b->crop_x;
    b->work_crop_y = b->crop_y;
  }
  else
  {
    b->work_crop_x = MAX(0, (w - pw) / 2);
    b->work_crop_y = MAX(0, (h - ph) / 2);
  }
  b->work_crop_x = CLAMP(b->work_crop_x, 0, MAX(0, w - pw));
  b->work_crop_y = CLAMP(b->work_crop_y, 0, MAX(0, h - ph));
  b->work_valid = TRUE;

  g_free(b->working_rgb);
  b->working_rgb = g_try_malloc((size_t)pw * ph * 3 * sizeof(float));
  if(!b->working_rgb)
  {
    *err = g_strdup("out of memory for working image");
    dt_dev_pixelpipe_cleanup(&pipe);
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_MEMORY;
  }
  memset(b->working_rgb, 0, (size_t)pw * ph * 3 * sizeof(float));

  for(int y0 = 0; y0 < ph; y0 += LB_BAND_ROWS)
  {
    const int band_h = MIN(LB_BAND_ROWS, ph - y0);
    const int roi_y = MAX(0, y0 - LB_BAND_OVERLAP);
    const int roi_h = MIN(ph - roi_y, band_h + 2 * LB_BAND_OVERLAP);

    // a failed run leaves `backbuf` at the band before
    if(dt_dev_pixelpipe_process_no_gamma(&pipe, &dev, 0, roi_y, pw, roi_h, 1.0f) || !pipe.backbuf)
    {
      *err = g_strdup("working pipe render failed");
      dt_dev_pixelpipe_cleanup(&pipe);
      dt_dev_cleanup(&dev);
      return LAMA_BASELINE_ERR_GEOMETRY;
    }

    const int copy_off = y0 - roi_y;
    const float *src = (const float *)pipe.backbuf;
    const int bw = pipe.backbuf_width;
    const int bh = pipe.backbuf_height;
    for(int y = 0; y < band_h; y++)
    {
      const int src_row = copy_off + y;
      if(src_row < 0 || src_row >= bh) continue;
      const int dst_y = y0 + y;
      if(dst_y >= ph) continue;
      const size_t dst_idx = ((size_t)dst_y * pw) * 3;
      const size_t src_idx = ((size_t)src_row * bw) * 4;
      const int copy_w = MIN(pw, bw);
      for(int x = 0; x < copy_w; x++)
      {
        b->working_rgb[dst_idx + x * 3 + 0] = src[src_idx + x * 4 + 0];
        b->working_rgb[dst_idx + x * 3 + 1] = src[src_idx + x * 4 + 1];
        b->working_rgb[dst_idx + x * 3 + 2] = src[src_idx + x * 4 + 2];
      }
    }
  }

  dt_dev_pixelpipe_cleanup(&pipe);
  dt_dev_cleanup(&dev);
  return LAMA_BASELINE_OK;
}

static inline gboolean _native_to_working(const lama_baseline_t *b,
                                          int nx, int ny,
                                          int *wx, int *wy)
{
  const int x = nx - b->work_crop_x;
  const int y = ny - b->work_crop_y;
  if(x < 0 || y < 0 || x >= b->work_width || y >= b->work_height)
    return FALSE;
  *wx = x;
  *wy = y;
  return TRUE;
}

// ---------------------------------------------------------------- mask bounding box

static gboolean _mask_bbox(const uint8_t *mask, int w, int h,
                           int *x0, int *y0, int *x1, int *y1)
{
  int min_x = w, min_y = h, max_x = -1, max_y = -1;
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      if(mask[(size_t)y * w + x] > 0)
      {
        if(x < min_x) min_x = x;
        if(y < min_y) min_y = y;
        if(x > max_x) max_x = x;
        if(y > max_y) max_y = y;
      }
    }
  if(max_x < 0) return FALSE;
  *x0 = min_x; *y0 = min_y; *x1 = max_x + 1; *y1 = max_y + 1;
  return TRUE;
}

// ---------------------------------------------------------------- tile helpers

// Check whether a tile at (tx,ty,tw,th) in proxy coords intersects the
// mask (dilated by LB_MASK_CONTEXT). proxy dims are pw x ph, native mask
// is w x h, scale maps proxy -> native.
static gboolean _tile_intersects_mask(const uint8_t *native_mask,
                                      int w, int h,
                                      int tx, int ty, int tw, int th,
                                      int pw, int ph, float scale)
{
  for(int y = MAX(0, ty - LB_MASK_CONTEXT);
      y < MIN(ph, ty + th + LB_MASK_CONTEXT); y++)
    for(int x = MAX(0, tx - LB_MASK_CONTEXT);
        x < MIN(pw, tx + tw + LB_MASK_CONTEXT); x++)
    {
      const int nx = (int)((float)x / scale);
      const int ny = (int)((float)y / scale);
      if(nx >= 0 && nx < w && ny >= 0 && ny < h
         && native_mask[(size_t)ny * w + nx] > 0)
        return TRUE;
    }
  return FALSE;
}

// Where the tiles start, and the step between them
typedef struct _tile_grid_t
{
  int x, y, step;
} _tile_grid_t;

// A mask that fits one tile with photo all around it gets that one tile,
// centered on it: overlapping tiles each invent their own fill, and their
// average is a blur. The native size keeps the grid its rolling buffer needs
static _tile_grid_t _tile_grid(int x0, int y0, int x1, int y1,
                               int w, int h, int pw, int ph)
{
  _tile_grid_t grid = { 0, 0, LB_STRIDE };
  if(pw >= w) return grid;
  const float px0 = (float)x0 * pw / w, px1 = (float)x1 * pw / w;
  const float py0 = (float)y0 * ph / h, py1 = (float)y1 * ph / h;
  if(MAX(px1 - px0, py1 - py0) > LB_TILE - 2 * LB_TILE_MARGIN) return grid;
  grid.x = CLAMP((int)((px0 + px1 - LB_TILE) / 2), 0, MAX(0, pw - LB_TILE));
  grid.y = CLAMP((int)((py0 + py1 - LB_TILE) / 2), 0, MAX(0, ph - LB_TILE));
  grid.step = MAX(pw, ph);
  return grid;
}

static int _count_intersecting_tiles(const uint8_t *native_mask,
                                     int w, int h, int pw, int ph,
                                     float scale, _tile_grid_t grid)
{
  int total = 0;
  for(int ty = grid.y; ty < ph; ty += grid.step)
    for(int tx = grid.x; tx < pw; tx += grid.step)
    {
      const int tw = MIN(LB_TILE, pw - tx), th = MIN(LB_TILE, ph - ty);
      if(_tile_intersects_mask(native_mask, w, h, tx, ty, tw, th,
                               pw, ph, scale))
        total++;
    }
  return total;
}

// Normalize each tile from its own unmasked, valid working-RGB surround.
// This allocation-free pass uses the same proxy -> native -> working mapping
// as the tile source loop below. Empty or black surrounds retain the global
// fallback. The returned value is used symmetrically for forward and inverse.
static float _tile_surround_exposure(const lama_baseline_t *b,
                                     const uint8_t *native_mask,
                                     const float wb[3],
                                     int tx, int ty, int tw, int th,
                                     float scale, float fallback)
{
  const int w = b->width, h = b->height, ww = b->work_width;
  double sum = 0.0;
  size_t samples = 0;
  for(int y = 0; y < th; y++)
    for(int x = 0; x < tw; x++)
    {
      const int px = tx + x, py = ty + y;
      const int nx = CLAMP((int)((float)px / scale), 0, w - 1);
      const int ny = CLAMP((int)((float)py / scale), 0, h - 1);
      if(native_mask[(size_t)ny * w + nx] > 0) continue;
      int wx = 0, wy = 0;
      if(!_native_to_working(b, nx, ny, &wx, &wy)) continue;
      const size_t src = ((size_t)wy * ww + wx) * 3;
      sum += b->working_rgb[src + 0] * wb[0]
           + b->working_rgb[src + 1] * wb[1]
           + b->working_rgb[src + 2] * wb[2];
      samples++;
    }
  return lama_baseline_surround_exposure(sum, samples, fallback);
}


// ---------------------------------------------------------------- bilinear resize (matches lama_remove.c::_lr_resize)

// Bilinear resize of a float image with `channels` interleaved channels.
// Same coordinate convention as lama_remove.c::_lr_resize:
//   fx = (x + 0.5) * (sw/dw) - 0.5
static void _bilinear_resize(const float *src, int sw, int sh, int channels,
                             float *dst, int dw, int dh)
{
  const float sx = (float)sw / dw, sy = (float)sh / dh;
  for(int y = 0; y < dh; y++)
  {
    const float fy = ((float)y + 0.5f) * sy - 0.5f;
    int y0 = (int)floorf(fy);
    const float wy = fy - y0;
    int y1 = y0 + 1;
    y0 = CLAMP(y0, 0, sh - 1); y1 = CLAMP(y1, 0, sh - 1);
    for(int x = 0; x < dw; x++)
    {
      const float fx = ((float)x + 0.5f) * sx - 0.5f;
      int x0 = (int)floorf(fx);
      const float wx = fx - x0;
      int x1 = x0 + 1;
      x0 = CLAMP(x0, 0, sw - 1); x1 = CLAMP(x1, 0, sw - 1);
      for(int c = 0; c < channels; c++)
      {
        const float a = src[((size_t)y0 * sw + x0) * channels + c] * (1.0f - wx)
                      + src[((size_t)y0 * sw + x1) * channels + c] * wx;
        const float b = src[((size_t)y1 * sw + x0) * channels + c] * (1.0f - wx)
                      + src[((size_t)y1 * sw + x1) * channels + c] * wx;
        dst[((size_t)y * dw + x) * channels + c] = a * (1.0f - wy) + b * wy;
      }
    }
  }
}

// Bilinear sample from a proxy grid at fractional coordinates (fx, fy).
// proxy_gen: pw*ph*3 normalized generated values.
// proxy_wacc: pw*ph accumulation weights (>0 where covered).
// Returns FALSE when the sample position has no covering weight.
static gboolean _sample_proxy_bilinear(const float *proxy_gen,
                                       const float *proxy_wacc,
                                       int pw, int ph,
                                       float fx, float fy,
                                       float out[3])
{
  const int x0 = (int)floorf(fx);
  const int y0 = (int)floorf(fy);
  const int x1 = x0 + 1;
  const int y1 = y0 + 1;
  const float wx = fx - x0;
  const float wy = fy - y0;

  float total_w = 0.0f;
  float acc[3] = { 0.0f, 0.0f, 0.0f };

  const int xs[2] = { CLAMP(x0, 0, pw - 1), CLAMP(x1, 0, pw - 1) };
  const int ys[2] = { CLAMP(y0, 0, ph - 1), CLAMP(y1, 0, ph - 1) };
  const float wxs[2] = { 1.0f - wx, wx };
  const float wys[2] = { 1.0f - wy, wy };

  for(int j = 0; j < 2; j++)
    for(int i = 0; i < 2; i++)
    {
      const size_t idx = (size_t)ys[j] * pw + xs[i];
      const float w = proxy_wacc[idx];
      if(w <= 1e-6f) continue;
      const float bw = wxs[i] * wys[j];
      total_w += bw;
      for(int c = 0; c < 3; c++)
        acc[c] += proxy_gen[idx * 3 + c] * bw;
    }

  if(total_w <= 1e-6f) return FALSE;
  for(int c = 0; c < 3; c++)
    out[c] = acc[c] / total_w;
  return TRUE;
}

// ---------------------------------------------------------------- apply (RAW)

// Accumulation strategy:
//   scale == 1.0 (full-res): rolling buffer of LB_TILE proxy rows.
//     Memory: LB_TILE * pw * 16 bytes, independent of image height and mask
//     size. Hard-capped at LB_ROLLING_BUFFER_CAP_BYTES (128 MiB); wider
//     images fail with LAMA_BASELINE_ERR_MEMORY before allocation.
//     1:1 proxy->native composite (requires EXACTLY scale==1.0).
//   scale < 1.0 (a removal too thick for a tile, lama_baseline_fill_edge):
//     a buffer over the mask's bounding box on the proxy grid.
//     Memory: at most scale^2 * w * h * 16 bytes, 4 B/px_native at the
//     largest scale used, 0.5. After all tiles,
//     normalized proxy values are bilinearly upsampled to native during
//     composite (matching _lr_resize coordinate conventions).
//
// FULL MEMORY ACCOUNTING (RAW, per native pixel):
//   Native uint16 CFA copy:    2 B/px
//   Patched uint16 CFA copy:   2 B/px   (both coexist during apply)
//   Working 3ch float:        12 B/px   (post-rawprepare dimensions)
//   Native uint8 mask:         1 B/px
//   Accumulation:              see strategy above
//   Tile buffers:              ~6 MiB fixed (6 x 512x512x4 B)
//   Subtotal excl. accum:     17 B/px + ~6 MiB
//
// 50 MP (8000x6250) ESTIMATES -- NOT MEASURED. Parent must verify real
// RSS/HWM against the pre-registered 1.25 GB incremental gate:
//   Apply (scale=1):    ~850 MB (17 B/px) + 64 MiB rolling + 6 MiB tiles
//                       = ~920 MB estimated
//   Reduced (scale=0.5): ~850 MB + 200 MiB proxy at most + 6 MiB tiles
//                       = ~1056 MB estimated
// The 512x512 headless test does NOT exercise the 50 MP memory path and
// does NOT prove the gate is met.
//
// Tile input and output use bilinear resize matching lama_remove.c::_lr_resize
// (not nearest-neighbor index mapping).

// Hard cap on the rolling accumulation buffer, consistent with the approved
// <=256 MiB fixed-overhead budget. 128 MiB for rolling accumulation is a
// safe choice that leaves headroom for tile buffers and other fixed overhead.
// At 16 bytes per proxy pixel (3ch float acc + 1ch float wacc), this caps
// the rolling buffer at 128*1024*1024/16 = 8,388,608 proxy pixels, i.e.
// LB_TILE(512) rows x 16,384 proxy columns. Wider images fail clearly with
// LAMA_BASELINE_ERR_MEMORY before allocation rather than silently exceeding
// the design budget.
#define LB_ROLLING_BUFFER_CAP_BYTES (128u * 1024u * 1024u)

#define LB_SINGLE_CROP_MAX 1024

// The widest hole a tile fills well, as the side of the largest square inside
// it: a quarter of the tile, so there is photo around it for the model to follow.
// A hole that covers a tile leaves the model nothing, and it returns gray
#define LB_HOLE_MAX 128

// Tiles a preview runs at the native size before it settles for its own size
#define LB_PREVIEW_TILES 8

// Small removals use one native-anchored square crop so preview and Apply see
// the same object and context. Larger removals retain the tiled path.
gboolean lama_baseline_single_crop_bounds(int bbox_x0, int bbox_y0,
                                          int bbox_x1, int bbox_y1,
                                          int w, int h, int pw, int ph, float scale,
                                          int *crop_x, int *crop_y,
                                          int *crop_w, int *crop_h)
{
  const int mw = bbox_x1 - bbox_x0, mh = bbox_y1 - bbox_y0;
  const int pad = MAX(32, (int)ceilf(1.6f * MAX(mw, mh)));
  const int side = MAX(mw, mh) + 2 * pad;
  if(side > LB_SINGLE_CROP_MAX || side > w || side > h) return FALSE;
  const int nx0 = CLAMP((bbox_x0 + bbox_x1 - side) / 2, 0, w - side);
  const int ny0 = CLAMP((bbox_y0 + bbox_y1 - side) / 2, 0, h - side);
  const int crop_side = MAX(1, MIN((int)ceilf(side * scale), MIN(pw, ph)));
  *crop_x = CLAMP((int)floorf(nx0 * scale), 0, pw - crop_side);
  *crop_y = CLAMP((int)floorf(ny0 * scale), 0, ph - crop_side);
  *crop_w = crop_side;
  *crop_h = crop_side;
  return TRUE;
}

// The side of the largest square that is all mask. A long thin stroke is as
// thin as it looks, whatever its bounding box
int lama_baseline_mask_thickness(const uint8_t *mask, const int w, const int h)
{
  int x0, y0, x1, y1;
  if(!_mask_bbox(mask, w, h, &x0, &y0, &x1, &y1)) return 0;
  const int bw = x1 - x0;
  int *side = g_new0(int, bw + 1);
  int most = 0;
  for(int y = y0; y < y1; y++)
  {
    int diagonal = 0;   // the square ending up and to the left
    for(int x = 0; x < bw; x++)
    {
      const int above = side[x + 1];
      // 0.5 is where a tile's mask is cut
      side[x + 1] = mask[(size_t)y * w + x0 + x] > 127 ? 1 + MIN(diagonal, MIN(above, side[x])) : 0;
      diagonal = above;
      most = MAX(most, side[x + 1]);
    }
  }
  g_free(side);
  return most;
}

// The long edge to fill a removal at, 0 for the native size. `max_edge` is the
// preview's size, 0 for Apply. The mask alone decides it, so a preview and the
// file saved from it get the same fill, except for a thin mask over many tiles
// (a wire across the photo): that fills well at both sizes, and its preview
// must not wait for all of them
int lama_baseline_fill_edge(const lama_baseline_t *b, const uint8_t *native_mask,
                            const int max_edge)
{
  const int w = b->width, h = b->height;
  int x0, y0, x1, y1, cx, cy, cw, ch;
  if(!_mask_bbox(native_mask, w, h, &x0, &y0, &x1, &y1)) return 0;
  // the object-centered crop has its own surroundings
  if(b->kind == LAMA_BASELINE_KIND_RAW_CFA_U16
     && lama_baseline_single_crop_bounds(x0, y0, x1, y1, w, h, w, h, 1.0f, &cx, &cy, &cw, &ch))
    return 0;
  const int thickness = lama_baseline_mask_thickness(native_mask, w, h);
  if(thickness <= LB_HOLE_MAX)
  {
    if(max_edge <= 0 || max_edge >= MAX(w, h)) return 0;
    const _tile_grid_t grid = { 0, 0, LB_STRIDE };
    return _count_intersecting_tiles(native_mask, w, h, w, h, 1.0f, grid) > LB_PREVIEW_TILES
      ? max_edge : 0;
  }
  // at most half size: only the native size has the rolling buffer, and
  // anything between would hold nearly the whole frame in memory
  const float scale = MIN(0.5f, (float)LB_HOLE_MAX / thickness);
  return MAX(1, (int)(MAX(w, h) * scale));
}

static void _sample_rgb_bilinear(const float *src, int sw, int sh,
                                 float fx, float fy, float out[3])
{
  const int x0 = (int)floorf(fx), y0 = (int)floorf(fy);
  const float wx = fx - x0, wy = fy - y0;
  const int xs[2] = { CLAMP(x0, 0, sw - 1), CLAMP(x0 + 1, 0, sw - 1) };
  const int ys[2] = { CLAMP(y0, 0, sh - 1), CLAMP(y0 + 1, 0, sh - 1) };
  const float xws[2] = { 1.0f - wx, wx }, yws[2] = { 1.0f - wy, wy };
  for(int c = 0; c < 3; c++)
  {
    float value = 0.0f;
    for(int j = 0; j < 2; j++)
      for(int i = 0; i < 2; i++)
        value += src[((size_t)ys[j] * sw + xs[i]) * 3 + c] * xws[i] * yws[j];
    out[c] = value;
  }
}

static void _nearest_resize_mask(const float *src, int sw, int sh,
                                 float *dst, int dw, int dh)
{
  for(int y = 0; y < dh; y++)
  {
    const int sy = CLAMP((int)((y + 0.5f) * sh / dh), 0, sh - 1);
    for(int x = 0; x < dw; x++)
    {
      const int sx = CLAMP((int)((x + 0.5f) * sw / dw), 0, sw - 1);
      dst[(size_t)y * dw + x] = src[(size_t)sy * sw + sx];
    }
  }
}

// The part of the proxy grid that sampling under the mask can read
static void _proxy_window(int x0, int y0, int x1, int y1, int w, int h, int pw, int ph,
                          int *ax, int *ay, int *aw, int *ah)
{
  *ax = CLAMP((int)floorf((float)x0 * pw / w) - 2, 0, pw - 1);
  *ay = CLAMP((int)floorf((float)y0 * ph / h) - 2, 0, ph - 1);
  *aw = MIN(pw, (int)ceilf((float)x1 * pw / w) + 2) - *ax;
  *ah = MIN(ph, (int)ceilf((float)y1 * ph / h) + 2) - *ay;
}

// ---------------------------------------------------------------- finishing

static void _read_working(const void *data, const int x, const int y, float rgb[3])
{
  const lama_baseline_t *b = data;
  const float *p = b->working_rgb + ((size_t)(y - b->work_crop_y) * b->work_width + x - b->work_crop_x) * 3;
  for(int c = 0; c < 3; c++) rgb[c] = p[c];
}

static void _read_jpeg(const void *data, const int x, const int y, float rgb[3])
{
  const lama_baseline_t *b = data;
  const uint8_t *p = (const uint8_t *)b->native_pixels + ((size_t)y * b->width + x) * 4;
  for(int c = 0; c < 3; c++) rgb[c] = p[c] / 255.0f;
}

static removal_photo_t _finish_photo(const lama_baseline_t *b, const uint8_t *native_mask)
{
  const gboolean raw = b->kind == LAMA_BASELINE_KIND_RAW_CFA_U16;
  removal_photo_t photo = { .data = b, .read = raw ? _read_working : _read_jpeg, .mask = native_mask,
                            .w = b->width, .h = b->height, .x1 = b->width, .y1 = b->height,
                            .linear = raw, .wb = { 1.0f, 1.0f, 1.0f }, .period = 1 };
  if(!raw) return photo;
  photo.x0 = MAX(0, b->work_crop_x);
  photo.y0 = MAX(0, b->work_crop_y);
  photo.x1 = MIN(b->width, b->work_crop_x + b->work_width);
  photo.y1 = MIN(b->height, b->work_crop_y + b->work_height);
  if(b->wb_coeffs[0] > 0.0f && b->wb_coeffs[1] > 0.0f && b->wb_coeffs[2] > 0.0f)
    for(int c = 0; c < 3; c += 2) photo.wb[c] = b->wb_coeffs[c] / b->wb_coeffs[1];
  // a sample copied from a site of its own color was measured, not
  // interpolated, and has the photo's full noise. X-Trans repeats after 6, but
  // its greens after 3, which stays nearer to the place that was matched
  photo.period = b->cfa.filters == 9u ? 3 : 2;
  return photo;
}

typedef struct _finish_put_t
{
  lama_baseline_t *b;
  const uint8_t *mask;
  float clip_max;
} _finish_put_t;

static void _finish_put_raw(void *data, const int x, const int y, const float rgb[3])
{
  const _finish_put_t *to = data;
  lama_baseline_t *b = to->b;
  const size_t k = (size_t)y * b->width + x;
  float orig[3];
  _read_working(b, x, y, orig);
  uint16_t adc = 0;
  lama_baseline_composite_raw_site(y, x, &b->cfa, b->black, b->range, to->clip_max, orig, rgb,
                                   to->mask[k] / 255.0f, ((const uint16_t *)b->native_pixels)[k], &adc);
  ((uint16_t *)b->patched_pixels)[k] = adc;
}

static void _finish_put_jpeg(void *data, const int x, const int y, const float rgb[3])
{
  const _finish_put_t *to = data;
  lama_baseline_t *b = to->b;
  const size_t k = (size_t)y * b->width + x;
  lama_baseline_composite_jpeg_pixel((const uint8_t *)b->native_pixels + k * 4, rgb, to->mask[k] / 255.0f,
                                     (uint8_t *)b->patched_pixels + k * 4);
}

typedef struct _finish_stop_t
{
  lama_baseline_progress_fn fn;
  void *data;
  int done, total;
} _finish_stop_t;

static gboolean _finish_stop(void *data)
{
  const _finish_stop_t *stop = data;
  return stop->fn && stop->fn(stop->done, stop->total, stop->data);
}

static lama_baseline_result_t _finish_texture(lama_baseline_t *b, const uint8_t *native_mask,
                                              const float clip_max, const removal_grid_t *grid,
                                              const int x0, const int y0, const int x1, const int y1,
                                              _finish_stop_t stop, char **err)
{
  const removal_photo_t photo = _finish_photo(b, native_mask);
  _finish_put_t to = { b, native_mask, clip_max };
  switch(removal_texture(&photo, grid, x0, y0, x1, y1,
                         photo.linear ? _finish_put_raw : _finish_put_jpeg, &to, _finish_stop, &stop))
  {
    case REMOVAL_TEXTURE_OK: return LAMA_BASELINE_OK;
    case REMOVAL_TEXTURE_STOPPED:
      *err = g_strdup("cancelled by user");
      return LAMA_BASELINE_ERR_CANCELLED;
    default:
      *err = g_strdup("out of memory for the fill's detail");
      return LAMA_BASELINE_ERR_MEMORY;
  }
}

static lama_baseline_result_t _apply_raw(lama_baseline_t *b,
                                         dt_imgid_t imgid,
                                         const uint8_t *native_mask,
                                         int max_edge,
                                         lama_baseline_infer_fn infer_fn,
                                         void *infer_userdata,
                                         lama_baseline_progress_fn progress_fn,
                                         void *progress_userdata,
                                         lama_baseline_clamp_report_t *clamp_report,
                                         char **err)
{
  const int w = b->width, h = b->height;

  b->patched_pixels = g_try_malloc(b->native_bytes);
  if(!b->patched_pixels)
  {
    *err = g_strdup("out of memory for patched CFA");
    return LAMA_BASELINE_ERR_MEMORY;
  }
  memcpy(b->patched_pixels, b->native_pixels, b->native_bytes);

  int bbox_x0, bbox_y0, bbox_x1, bbox_y1;
  if(!_mask_bbox(native_mask, w, h, &bbox_x0, &bbox_y0, &bbox_x1, &bbox_y1))
    return LAMA_BASELINE_OK;

  lama_baseline_result_t res = _build_working_image(b, imgid, err);
  if(res != LAMA_BASELINE_OK) return res;

  const int ww = b->work_width, wh = b->work_height;

  float wb[3] = { 1.0f, 1.0f, 1.0f };
  if(b->wb_coeffs[0] > 0.0f && b->wb_coeffs[1] > 0.0f && b->wb_coeffs[2] > 0.0f)
  {
    const float g = b->wb_coeffs[1];
    wb[0] = b->wb_coeffs[0] / g;
    wb[1] = 1.0f;
    wb[2] = b->wb_coeffs[2] / g;
  }

  double sum = 0.0;
  const size_t wnpix = (size_t)ww * wh;
  for(size_t k = 0; k < wnpix; k++)
    sum += b->working_rgb[k * 3 + 0] * wb[0]
         + b->working_rgb[k * 3 + 1] * wb[1]
         + b->working_rgb[k * 3 + 2] * wb[2];
  const float exposure = lama_baseline_surround_exposure(sum, wnpix, 1.0f);
  b->exposure = exposure;

  if(b->track_clipped)
  {
    b->clipped = g_try_malloc0(wnpix);
    if(!b->clipped)
    {
      *err = g_strdup("out of memory for the clipped pixels");
      return LAMA_BASELINE_ERR_MEMORY;
    }
  }

  uint16_t *patched = (uint16_t *)b->patched_pixels;
  const uint16_t *native = (const uint16_t *)b->native_pixels;

  float clip_max = b->white;
  for(int i = 0; i < 4; i++)
    clip_max = MAX(clip_max, b->black[i] + b->range[i]);

  const float scale = max_edge > 0
    ? fminf(1.0f, (float)max_edge / (float)MAX(w, h)) : 1.0f;
  const int pw = MAX(1, (int)(w * scale));
  const int ph = MAX(1, (int)(h * scale));
  const gboolean fullres = (scale >= 1.0f);  // EXACTLY 1.0: rolling composite assumes 1:1 mapping

  int crop_x = 0, crop_y = 0, crop_w = 0, crop_h = 0;
  const gboolean single_crop = lama_baseline_single_crop_bounds(
    bbox_x0, bbox_y0, bbox_x1, bbox_y1, w, h, pw, ph, scale,
    &crop_x, &crop_y, &crop_w, &crop_h);
  const _tile_grid_t grid = _tile_grid(bbox_x0, bbox_y0, bbox_x1, bbox_y1, w, h, pw, ph);
  const int tiles_total = single_crop ? 1
    : _count_intersecting_tiles(native_mask, w, h, pw, ph, scale, grid);

  // Tile buffers: source-resolution tile, 512x512 inference input/output,
  // and bilinear-resized output at tile resolution.
  float *tile_src = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_img = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_mask = g_try_malloc((size_t)LB_TILE * LB_TILE * sizeof(float));
  float *tile_mask_src = g_try_malloc((size_t)LB_TILE * LB_TILE * sizeof(float));
  float *tile_out = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_out_resized = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  if(!tile_src || !tile_img || !tile_mask || !tile_mask_src || !tile_out || !tile_out_resized)
  {
    *err = g_strdup("out of memory for inference tiles");
    g_free(tile_src); g_free(tile_img); g_free(tile_mask);
    g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
    return LAMA_BASELINE_ERR_MEMORY;
  }

  int tiles_done = 0;
  lama_baseline_result_t result = LAMA_BASELINE_OK;

  if(single_crop)
  {
    const size_t crop_pixels = (size_t)crop_w * crop_h;
    float *crop_src = g_try_malloc(crop_pixels * 3 * sizeof(float));
    float *crop_mask = g_try_malloc(crop_pixels * sizeof(float));
    float *crop_out = g_try_malloc(crop_pixels * 3 * sizeof(float));
    if(!crop_src || !crop_mask || !crop_out)
    {
      *err = g_strdup("out of memory for object-centered crop");
      result = LAMA_BASELINE_ERR_MEMORY;
      goto crop_cleanup;
    }

    const float scale_x = (float)pw / w, scale_y = (float)ph / h;
    double crop_sum = 0.0;
    size_t crop_samples = 0;
    for(int y = 0; y < crop_h; y++)
      for(int x = 0; x < crop_w; x++)
      {
        const int px = crop_x + x, py = crop_y + y;
        const int nx = CLAMP((int)((float)px / scale_x), 0, w - 1);
        const int ny = CLAMP((int)((float)py / scale_y), 0, h - 1);
        if(native_mask[(size_t)ny * w + nx] > 0) continue;
        const int wx = CLAMP(nx - b->work_crop_x, 0, ww - 1);
        const int wy = CLAMP(ny - b->work_crop_y, 0, wh - 1);
        const size_t src = ((size_t)wy * ww + wx) * 3;
        crop_sum += b->working_rgb[src + 0] * wb[0]
                  + b->working_rgb[src + 1] * wb[1]
                  + b->working_rgb[src + 2] * wb[2];
        crop_samples++;
      }
    const float crop_exposure =
      lama_baseline_surround_exposure(crop_sum, crop_samples, exposure);

    for(int y = 0; y < crop_h; y++)
      for(int x = 0; x < crop_w; x++)
      {
        const int px = crop_x + x, py = crop_y + y;
        const float nx = (float)px / scale_x, ny = (float)py / scale_y;
        const size_t dst = ((size_t)y * crop_w + x) * 3;
        float cam_rgb[3];
        _sample_rgb_bilinear(b->working_rgb, ww, wh,
                             nx - b->work_crop_x, ny - b->work_crop_y, cam_rgb);
        gboolean cn = FALSE, cw = FALSE;
        lama_baseline_proxy_forward(cam_rgb, wb, b->adobe_XYZ_to_CAM,
                                    crop_exposure, &crop_src[dst], &cn, &cw);
        if(b->clipped && (cn || cw))
          b->clipped[(size_t)CLAMP((int)(ny + 0.5f) - b->work_crop_y, 0, wh - 1) * ww
                     + CLAMP((int)(nx + 0.5f) - b->work_crop_x, 0, ww - 1)] = 1;
        if(clamp_report)
        {
          if(cn) clamp_report->samples_clamped_negative++;
          if(cw) clamp_report->samples_clamped_above_white++;
        }
        crop_mask[(size_t)y * crop_w + x] =
          lama_baseline_mask_sample(native_mask, w, h, nx, ny);
      }

    _bilinear_resize(crop_src, crop_w, crop_h, 3, tile_img, LB_TILE, LB_TILE);
    _nearest_resize_mask(crop_mask, crop_w, crop_h, tile_mask, LB_TILE, LB_TILE);
    for(size_t k = 0; k < (size_t)LB_TILE * LB_TILE; k++)
      tile_mask[k] = tile_mask[k] > 0.5f ? 1.0f : 0.0f;

    if(progress_fn && progress_fn(tiles_done, tiles_total, progress_userdata))
    {
      *err = g_strdup("cancelled by user");
      result = LAMA_BASELINE_ERR_CANCELLED;
      goto crop_cleanup;
    }
    if(infer_fn(tile_img, tile_mask, tile_out, infer_userdata) != 0)
    {
      if(!*err) *err = g_strdup("LaMa inference callback failed");
      result = LAMA_BASELINE_ERR_INFERENCE;
      goto crop_cleanup;
    }
    tiles_done++;
    if(b->finish) removal_finish_tile(tile_img, tile_mask, tile_out, LB_TILE);
    _bilinear_resize(tile_out, LB_TILE, LB_TILE, 3,
                     crop_out, crop_w, crop_h);

    if(b->finish && fullres)
    {
      // a crop larger than the tile was filled at the tile's size
      const gboolean smaller = crop_w > LB_TILE;
      const int size = smaller ? LB_TILE : crop_w;
      float *fill = smaller ? tile_out : crop_out;
      for(size_t k = 0; k < (size_t)size * size; k++)
      {
        float gen_cam[3];
        gboolean ic = FALSE;
        lama_baseline_proxy_inverse(fill + k * 3, wb, b->adobe_XYZ_to_CAM, crop_exposure, gen_cam, &ic);
        if(clamp_report && ic) clamp_report->samples_inverse_clamped++;
        for(int c = 0; c < 3; c++) fill[k * 3 + c] = gen_cam[c];
      }
      const removal_grid_t fine = { .ox = crop_x, .oy = crop_y, .sx = (float)size / crop_w, .sy = (float)size / crop_h,
                                    .w = size, .h = size, .fill = fill, .fw = size, .fh = size };
      result = _finish_texture(b, native_mask, clip_max, &fine, bbox_x0, bbox_y0, bbox_x1, bbox_y1,
                               (_finish_stop_t){ progress_fn, progress_userdata, tiles_done, tiles_total }, err);
      goto crop_cleanup;
    }

    for(int ny = bbox_y0; ny < bbox_y1; ny++)
      for(int nx = bbox_x0; nx < bbox_x1; nx++)
      {
        const size_t pidx = (size_t)ny * w + nx;
        const float alpha = native_mask[pidx] / 255.0f;
        if(alpha <= 0.0f) continue;
        const float fx = ((float)nx + 0.5f) * scale_x - crop_x - 0.5f;
        const float fy = ((float)ny + 0.5f) * scale_y - crop_y - 0.5f;
        float generated[3], gen_cam[3];
        _sample_rgb_bilinear(crop_out, crop_w, crop_h, fx, fy, generated);
        gboolean ic = FALSE;
        lama_baseline_proxy_inverse(generated, wb, b->adobe_XYZ_to_CAM,
                                    crop_exposure, gen_cam, &ic);
        if(clamp_report && ic) clamp_report->samples_inverse_clamped++;

        int wx = 0, wy = 0;
        if(!_native_to_working(b, nx, ny, &wx, &wy)) continue;
        const size_t src = ((size_t)wy * ww + wx) * 3;
        const float orig_working[3] = {
          b->working_rgb[src + 0], b->working_rgb[src + 1], b->working_rgb[src + 2]
        };
        uint16_t out_adc = 0;
        lama_baseline_composite_raw_site(ny, nx, &b->cfa,
                                         b->black, b->range, clip_max,
                                         orig_working, gen_cam,
                                         alpha, native[pidx], &out_adc);
        patched[pidx] = out_adc;
      }

crop_cleanup:
    g_free(crop_src); g_free(crop_mask); g_free(crop_out);
    goto raw_cleanup;
  }

  if(fullres)
  {
    // ---- Full-res: rolling buffer of LB_TILE proxy rows, 1:1 composite ----
    // Memory: LB_TILE * pw * 16 bytes, independent of image height.
    // Hard cap at LB_ROLLING_BUFFER_CAP_BYTES (128 MiB) per the approved
    // <=256 MiB fixed-overhead budget. Wider images fail clearly before
    // allocation rather than silently exceeding the design budget.
    const size_t roll_bytes = (size_t)LB_TILE * pw * 4 * sizeof(float);
    if(roll_bytes > LB_ROLLING_BUFFER_CAP_BYTES)
    {
      *err = g_strdup_printf(
        "image too wide for rolling accumulation buffer: %d px wide needs %zu MiB, cap is %u MiB",
        pw, roll_bytes / (1024 * 1024), LB_ROLLING_BUFFER_CAP_BYTES / (1024 * 1024));
      g_free(tile_src); g_free(tile_img); g_free(tile_mask);
      g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
      return LAMA_BASELINE_ERR_MEMORY;
    }
    float *roll_acc = g_try_malloc0((size_t)LB_TILE * pw * 3 * sizeof(float));
    float *roll_wacc = g_try_malloc0((size_t)LB_TILE * pw * sizeof(float));
    if(!roll_acc || !roll_wacc)
    {
      *err = g_strdup("out of memory for rolling accumulation buffer");
      g_free(roll_acc); g_free(roll_wacc);
      g_free(tile_src); g_free(tile_img); g_free(tile_mask);
      g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
      return LAMA_BASELINE_ERR_MEMORY;
    }

    for(int ty = 0; ty < ph && result == LAMA_BASELINE_OK; ty += LB_STRIDE)
    {
      // Accumulate all tiles in this row into the rolling buffer.
      for(int tx = 0; tx < pw; tx += LB_STRIDE)
      {
        const int tw = MIN(LB_TILE, pw - tx), th = MIN(LB_TILE, ph - ty);
        if(!_tile_intersects_mask(native_mask, w, h, tx, ty, tw, th, pw, ph, scale))
          continue;

        if(progress_fn && progress_fn(tiles_done, tiles_total, progress_userdata))
        {
          *err = g_strdup("cancelled by user");
          result = LAMA_BASELINE_ERR_CANCELLED;
          break;
        }

        const float tile_exposure =
          _tile_surround_exposure(b, native_mask, wb, tx, ty, tw, th, scale, exposure);

        // Build source-resolution tile from working image (bilinear sample).
        // First fill tile_src at tw x th from the working image, then
        // bilinear-resize to 512x512 for inference.
        for(int y = 0; y < th; y++)
          for(int x = 0; x < tw; x++)
          {
            const int px = tx + x, py = ty + y;
            const int nx = CLAMP((int)((float)px / scale), 0, w - 1);
            const int ny = CLAMP((int)((float)py / scale), 0, h - 1);
            const size_t dst = ((size_t)y * tw + x) * 3;
            int wx = 0, wy = 0;
            if(_native_to_working(b, nx, ny, &wx, &wy))
            {
              const size_t src = ((size_t)wy * ww + wx) * 3;
              gboolean cn = FALSE, cw = FALSE;
              lama_baseline_proxy_forward(&b->working_rgb[src], wb,
                                          b->adobe_XYZ_to_CAM, tile_exposure,
                                          &tile_src[dst], &cn, &cw);
              if(b->clipped && (cn || cw)) b->clipped[src / 3] = 1;
              if(clamp_report)
              {
                if(cn) clamp_report->samples_clamped_negative++;
                if(cw) clamp_report->samples_clamped_above_white++;
              }
            }
            else
            {
              tile_src[dst + 0] = 0.0f;
              tile_src[dst + 1] = 0.0f;
              tile_src[dst + 2] = 0.0f;
            }
            tile_mask_src[(size_t)y * tw + x] =
              native_mask[(size_t)ny * w + nx] / 255.0f;
          }

        // Bilinear resize tile input to 512x512 (matches _lr_resize).
        _bilinear_resize(tile_src, tw, th, 3, tile_img, LB_TILE, LB_TILE);
        _bilinear_resize(tile_mask_src, tw, th, 1, tile_mask, LB_TILE, LB_TILE);
        for(size_t k = 0; k < (size_t)LB_TILE * LB_TILE; k++)
          tile_mask[k] = tile_mask[k] > 0.5f ? 1.0f : 0.0f;

        if(infer_fn(tile_img, tile_mask, tile_out, infer_userdata) != 0)
        {
          if(!*err) *err = g_strdup("LaMa inference callback failed");
          result = LAMA_BASELINE_ERR_INFERENCE;
          break;
        }
        tiles_done++;
        if(b->finish) removal_finish_tile(tile_img, tile_mask, tile_out, LB_TILE);

        // Bilinear resize output from 512x512 back to tw x th.
        _bilinear_resize(tile_out, LB_TILE, LB_TILE, 3,
                         tile_out_resized, tw, th);

        // Accumulate into rolling buffer with Hanning weights.
        // Buffer row = proxy row - ty (0..LB_TILE).
        for(int y = 0; y < th; y++)
        {
          const float wy = lama_baseline_hanning_weight(y, th);
          const int buf_y = y;  // ty is the buffer origin for this tile row
          for(int x = 0; x < tw; x++)
          {
            const int px = tx + x;
            if(px >= pw) continue;
            const float wgt = MAX(lama_baseline_hanning_weight(x, tw) * wy, 1e-3f);
            const size_t tidx = ((size_t)y * tw + x) * 3;
            const size_t bidx = ((size_t)buf_y * pw + px);

            // Inverse proxy for generated pixel.
            float gen_cam[3];
            gboolean ic = FALSE;
            lama_baseline_proxy_inverse(&tile_out_resized[tidx], wb,
                                        b->adobe_XYZ_to_CAM, tile_exposure,
                                        gen_cam, &ic);
            if(clamp_report && ic) clamp_report->samples_inverse_clamped++;

            for(int c = 0; c < 3; c++)
              roll_acc[bidx * 3 + c] += gen_cam[c] * wgt;
            roll_wacc[bidx] += wgt;
          }
        }
      }
      if(result != LAMA_BASELINE_OK) break;

      // Finalize proxy rows [0, LB_STRIDE) of the rolling buffer.
      // These correspond to proxy rows [ty, ty+LB_STRIDE) and map 1:1
      // to native rows at scale=1.
      const int finalize_rows = MIN(LB_STRIDE, ph - ty);
      for(int buf_y = 0; buf_y < finalize_rows; buf_y++)
      {
        const int py = ty + buf_y;
        const int ny = (int)((float)py / scale);
        if(ny >= h) continue;
        for(int px = 0; px < pw; px++)
        {
          const size_t bidx = (size_t)buf_y * pw + px;
          if(roll_wacc[bidx] <= 1e-6f) continue;

          const int nx = (int)((float)px / scale);
          if(nx >= w) continue;

          const float alpha = native_mask[(size_t)ny * w + nx] / 255.0f;
          if(alpha <= 0.0f) continue;

          const float inv_w = 1.0f / roll_wacc[bidx];
          float gen_cam[3];
          for(int c = 0; c < 3; c++)
            gen_cam[c] = roll_acc[bidx * 3 + c] * inv_w;

          int wx = 0, wy = 0;
          if(!_native_to_working(b, nx, ny, &wx, &wy))
            continue;  // outside rawprepare's valid crop: keep native ADC
          const size_t src = ((size_t)wy * ww + wx) * 3;
          const float orig_working[3] = {
            b->working_rgb[src + 0],
            b->working_rgb[src + 1],
            b->working_rgb[src + 2]
          };

          const size_t pidx = (size_t)ny * w + nx;
          uint16_t out_adc = 0;
          lama_baseline_composite_raw_site(ny, nx, &b->cfa,
                                           b->black, b->range, clip_max,
                                           orig_working, gen_cam,
                                           alpha, native[pidx], &out_adc);
          patched[pidx] = out_adc;
        }
      }

      // Shift rolling buffer up by LB_STRIDE rows for the next tile row.
      const int remain = LB_TILE - LB_STRIDE;
      memmove(roll_acc, roll_acc + (size_t)LB_STRIDE * pw * 3,
              (size_t)remain * pw * 3 * sizeof(float));
      memmove(roll_wacc, roll_wacc + (size_t)LB_STRIDE * pw,
              (size_t)remain * pw * sizeof(float));
      memset(roll_acc + (size_t)remain * pw * 3, 0,
             (size_t)LB_STRIDE * pw * 3 * sizeof(float));
      memset(roll_wacc + (size_t)remain * pw, 0,
             (size_t)LB_STRIDE * pw * sizeof(float));
    }

    g_free(roll_acc);
    g_free(roll_wacc);
  }
  else
  {
    // ---- Reduced: proxy-space buffer over the mask ----
    // Memory: 16 bytes for each proxy pixel of the mask's bounding box. After all tiles, bilinear upsample to
    // native during composite.
    int ax, ay, aw, ah;
    const removal_photo_t photo = _finish_photo(b, native_mask);
    _proxy_window(bbox_x0, bbox_y0, bbox_x1, bbox_y1, w, h, pw, ph, &ax, &ay, &aw, &ah);
    float *proxy_acc = g_try_malloc0((size_t)ah * aw * 3 * sizeof(float));
    float *proxy_wacc = g_try_malloc0((size_t)ah * aw * sizeof(float));
    if(!proxy_acc || !proxy_wacc)
    {
      *err = g_strdup("out of memory for proxy accumulation buffer");
      g_free(proxy_acc); g_free(proxy_wacc);
      g_free(tile_src); g_free(tile_img); g_free(tile_mask);
      g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
      return LAMA_BASELINE_ERR_MEMORY;
    }

    for(int ty = grid.y; ty < ph && result == LAMA_BASELINE_OK; ty += grid.step)
      for(int tx = grid.x; tx < pw; tx += grid.step)
      {
        const int tw = MIN(LB_TILE, pw - tx), th = MIN(LB_TILE, ph - ty);
        if(!_tile_intersects_mask(native_mask, w, h, tx, ty, tw, th, pw, ph, scale))
          continue;

        if(progress_fn && progress_fn(tiles_done, tiles_total, progress_userdata))
        {
          *err = g_strdup("cancelled by user");
          result = LAMA_BASELINE_ERR_CANCELLED;
          break;
        }

        const float tile_exposure =
          _tile_surround_exposure(b, native_mask, wb, tx, ty, tw, th, scale, exposure);

        // Build source-resolution tile, bilinear resize to 512x512.
        for(int y = 0; y < th; y++)
          for(int x = 0; x < tw; x++)
          {
            const int px = tx + x, py = ty + y;
            const int nx = CLAMP((int)((float)px / scale), 0, w - 1);
            const int ny = CLAMP((int)((float)py / scale), 0, h - 1);
            const size_t dst = ((size_t)y * tw + x) * 3;
            if(b->finish)
            {
              // the photo averaged over the grid's pixel: one sample of it
              // would show the model noise and jagged edges, to be enlarged
              float cam[3];
              gboolean cn = FALSE, cw = FALSE;
              const uint8_t most = removal_photo_box(&photo, (px + 0.5f) * w / pw - 0.5f, (py + 0.5f) * h / ph - 0.5f,
                                                     (float)w / pw, (float)h / ph, cam);
              lama_baseline_proxy_forward(cam, wb, b->adobe_XYZ_to_CAM, tile_exposure, &tile_src[dst], &cn, &cw);
              if(clamp_report && cn) clamp_report->samples_clamped_negative++;
              if(clamp_report && cw) clamp_report->samples_clamped_above_white++;
              tile_mask_src[(size_t)y * tw + x] = most / 255.0f;
              continue;
            }
            int wx = 0, wy = 0;
            if(_native_to_working(b, nx, ny, &wx, &wy))
            {
              const size_t src = ((size_t)wy * ww + wx) * 3;
              gboolean cn = FALSE, cw = FALSE;
              lama_baseline_proxy_forward(&b->working_rgb[src], wb,
                                          b->adobe_XYZ_to_CAM, tile_exposure,
                                          &tile_src[dst], &cn, &cw);
              if(clamp_report)
              {
                if(cn) clamp_report->samples_clamped_negative++;
                if(cw) clamp_report->samples_clamped_above_white++;
              }
            }
            else
            {
              tile_src[dst + 0] = 0.0f;
              tile_src[dst + 1] = 0.0f;
              tile_src[dst + 2] = 0.0f;
            }
            tile_mask_src[(size_t)y * tw + x] =
              native_mask[(size_t)ny * w + nx] / 255.0f;
          }

        _bilinear_resize(tile_src, tw, th, 3, tile_img, LB_TILE, LB_TILE);
        _bilinear_resize(tile_mask_src, tw, th, 1, tile_mask, LB_TILE, LB_TILE);
        for(size_t k = 0; k < (size_t)LB_TILE * LB_TILE; k++)
          tile_mask[k] = tile_mask[k] > 0.5f ? 1.0f : 0.0f;

        if(infer_fn(tile_img, tile_mask, tile_out, infer_userdata) != 0)
        {
          if(!*err) *err = g_strdup("LaMa inference callback failed");
          result = LAMA_BASELINE_ERR_INFERENCE;
          break;
        }
        tiles_done++;
        if(b->finish) removal_finish_tile(tile_img, tile_mask, tile_out, LB_TILE);

        _bilinear_resize(tile_out, LB_TILE, LB_TILE, 3,
                         tile_out_resized, tw, th);

        // Accumulate into proxy buffer with Hanning weights.
        for(int y = 0; y < th; y++)
        {
          const float wy = lama_baseline_hanning_weight(y, th);
          const int py = ty + y;
          for(int x = 0; x < tw; x++)
          {
            const int px = tx + x;
            if(px < ax || px >= ax + aw || py < ay || py >= ay + ah) continue;
            const float wgt = MAX(lama_baseline_hanning_weight(x, tw) * wy, 1e-3f);
            const size_t tidx = ((size_t)y * tw + x) * 3;
            const size_t bidx = (size_t)(py - ay) * aw + (px - ax);

            float gen_cam[3];
            gboolean ic = FALSE;
            lama_baseline_proxy_inverse(&tile_out_resized[tidx], wb,
                                        b->adobe_XYZ_to_CAM, tile_exposure,
                                        gen_cam, &ic);
            if(clamp_report && ic) clamp_report->samples_inverse_clamped++;

            for(int c = 0; c < 3; c++)
              proxy_acc[bidx * 3 + c] += gen_cam[c] * wgt;
            proxy_wacc[bidx] += wgt;
          }
        }
      }

    if(result == LAMA_BASELINE_OK)
    {
      // Normalize proxy accumulation in place.
      for(size_t k = 0; k < (size_t)ah * aw; k++)
      {
        if(proxy_wacc[k] > 1e-6f)
        {
          const float inv_w = 1.0f / proxy_wacc[k];
          for(int c = 0; c < 3; c++)
            proxy_acc[k * 3 + c] *= inv_w;
        }
      }

      if(b->finish)
      {
        const removal_grid_t coarse = { .sx = (float)pw / w, .sy = (float)ph / h, .w = pw, .h = ph,
                                        .fill = proxy_acc, .fx = ax, .fy = ay, .fw = aw, .fh = ah };
        result = _finish_texture(b, native_mask, clip_max, &coarse, bbox_x0, bbox_y0, bbox_x1, bbox_y1,
                                 (_finish_stop_t){ progress_fn, progress_userdata, tiles_done, tiles_total }, err);
      }
      // Composite: for each native masked pixel, bilinear sample the
      // proxy grid. Coordinate convention matches _lr_resize upsampling:
      //   fx = (nx + 0.5) * scale - 0.5
      else for(int ny = bbox_y0; ny < bbox_y1; ny++)
        for(int nx = bbox_x0; nx < bbox_x1; nx++)
        {
          const float alpha = native_mask[(size_t)ny * w + nx] / 255.0f;
          if(alpha <= 0.0f) continue;

          const float fx = ((float)nx + 0.5f) * ((float)pw / w) - 0.5f;
          const float fy = ((float)ny + 0.5f) * ((float)ph / h) - 0.5f;

          float gen_cam[3];
          if(!_sample_proxy_bilinear(proxy_acc, proxy_wacc, aw, ah,
                                     fx - ax, fy - ay, gen_cam))
            continue;  // no covering proxy pixels

          int wx = 0, wy = 0;
          if(!_native_to_working(b, nx, ny, &wx, &wy))
            continue;  // outside rawprepare's valid crop: keep native ADC
          const size_t src = ((size_t)wy * ww + wx) * 3;
          const float orig_working[3] = {
            b->working_rgb[src + 0],
            b->working_rgb[src + 1],
            b->working_rgb[src + 2]
          };

          const size_t pidx = (size_t)ny * w + nx;
          uint16_t out_adc = 0;
          lama_baseline_composite_raw_site(ny, nx, &b->cfa,
                                           b->black, b->range, clip_max,
                                           orig_working, gen_cam,
                                           alpha, native[pidx], &out_adc);
          patched[pidx] = out_adc;
        }
    }

    g_free(proxy_acc);
    g_free(proxy_wacc);
  }

raw_cleanup:
  g_free(tile_src); g_free(tile_img); g_free(tile_mask);
  g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
  return result;
}

// ---------------------------------------------------------------- apply (JPEG)

static lama_baseline_result_t _apply_jpeg(lama_baseline_t *b,
                                          dt_imgid_t imgid,
                                          const uint8_t *native_mask,
                                          int max_edge,
                                          lama_baseline_infer_fn infer_fn,
                                          void *infer_userdata,
                                          lama_baseline_progress_fn progress_fn,
                                          void *progress_userdata,
                                          lama_baseline_clamp_report_t *clamp_report,
                                          char **err)
{
  const int w = b->width, h = b->height;

  // Any non-sRGB profile without both transforms must fail clearly.
  if(!b->icc_is_srgb && (!b->icc_to_srgb || !b->icc_from_srgb))
  {
    *err = g_strdup("JPEG has a non-sRGB ICC profile but ICC roundtrip transforms are unavailable; refusing to silently reinterpret as sRGB");
    return LAMA_BASELINE_ERR_COLOR_UNSUPPORTED;
  }
  const gboolean need_icc = !b->icc_is_srgb;

  b->patched_pixels = g_try_malloc(b->native_bytes);
  if(!b->patched_pixels)
  {
    *err = g_strdup("out of memory for patched JPEG");
    return LAMA_BASELINE_ERR_MEMORY;
  }
  memcpy(b->patched_pixels, b->native_pixels, b->native_bytes);

  int bbox_x0, bbox_y0, bbox_x1, bbox_y1;
  if(!_mask_bbox(native_mask, w, h, &bbox_x0, &bbox_y0, &bbox_x1, &bbox_y1))
    return LAMA_BASELINE_OK;

  uint8_t *patched = (uint8_t *)b->patched_pixels;
  const uint8_t *native = (const uint8_t *)b->native_pixels;

  const float scale = max_edge > 0
    ? fminf(1.0f, (float)max_edge / (float)MAX(w, h)) : 1.0f;
  const int pw = MAX(1, (int)(w * scale));
  const int ph = MAX(1, (int)(h * scale));
  const gboolean fullres = (scale >= 1.0f);  // EXACTLY 1.0: rolling composite assumes 1:1 mapping

  const _tile_grid_t grid = _tile_grid(bbox_x0, bbox_y0, bbox_x1, bbox_y1, w, h, pw, ph);
  const int tiles_total = _count_intersecting_tiles(native_mask, w, h,
                                                     pw, ph, scale, grid);

  float *tile_src = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_img = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_mask = g_try_malloc((size_t)LB_TILE * LB_TILE * sizeof(float));
  float *tile_mask_src = g_try_malloc((size_t)LB_TILE * LB_TILE * sizeof(float));
  float *tile_out = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_out_resized = g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float));
  float *tile_icc = need_icc
    ? g_try_malloc((size_t)LB_TILE * LB_TILE * 3 * sizeof(float)) : NULL;
  if(!tile_src || !tile_img || !tile_mask || !tile_mask_src || !tile_out
     || !tile_out_resized || (need_icc && !tile_icc))
  {
    *err = g_strdup("out of memory for inference tiles");
    g_free(tile_src); g_free(tile_img); g_free(tile_mask);
    g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
    g_free(tile_icc);
    return LAMA_BASELINE_ERR_MEMORY;
  }

  int tiles_done = 0;
  lama_baseline_result_t result = LAMA_BASELINE_OK;

  const removal_photo_t photo = _finish_photo(b, native_mask);

  // JPEG uses the same accumulation strategy as RAW: rolling buffer at
  // full-res, full proxy buffer at preview scale.
  float *proxy_acc = NULL, *proxy_wacc = NULL;
  float *roll_acc = NULL, *roll_wacc = NULL;
  int ax, ay, aw, ah;
  _proxy_window(bbox_x0, bbox_y0, bbox_x1, bbox_y1, w, h, pw, ph, &ax, &ay, &aw, &ah);

  if(fullres)
  {
    const size_t roll_bytes = (size_t)LB_TILE * pw * 4 * sizeof(float);
    if(roll_bytes > LB_ROLLING_BUFFER_CAP_BYTES)
    {
      *err = g_strdup_printf(
        "image too wide for rolling accumulation buffer: %d px wide needs %zu MiB, cap is %u MiB",
        pw, roll_bytes / (1024 * 1024), LB_ROLLING_BUFFER_CAP_BYTES / (1024 * 1024));
      result = LAMA_BASELINE_ERR_MEMORY;
      goto jpeg_done;
    }
    roll_acc = g_try_malloc0((size_t)LB_TILE * pw * 3 * sizeof(float));
    roll_wacc = g_try_malloc0((size_t)LB_TILE * pw * sizeof(float));
    if(!roll_acc || !roll_wacc)
    {
      *err = g_strdup("out of memory for rolling accumulation buffer");
      result = LAMA_BASELINE_ERR_MEMORY;
      goto jpeg_done;
    }
  }
  else
  {
    proxy_acc = g_try_malloc0((size_t)ah * aw * 3 * sizeof(float));
    proxy_wacc = g_try_malloc0((size_t)ah * aw * sizeof(float));
    if(!proxy_acc || !proxy_wacc)
    {
      *err = g_strdup("out of memory for proxy accumulation buffer");
      result = LAMA_BASELINE_ERR_MEMORY;
      goto jpeg_done;
    }
  }

  for(int ty = grid.y; ty < ph && result == LAMA_BASELINE_OK; ty += grid.step)
  {
    for(int tx = grid.x; tx < pw; tx += grid.step)
    {
      const int tw = MIN(LB_TILE, pw - tx), th = MIN(LB_TILE, ph - ty);
      if(!_tile_intersects_mask(native_mask, w, h, tx, ty, tw, th, pw, ph, scale))
        continue;

      if(progress_fn && progress_fn(tiles_done, tiles_total, progress_userdata))
      {
        *err = g_strdup("cancelled by user");
        result = LAMA_BASELINE_ERR_CANCELLED;
        break;
      }

      // Build source-resolution tile from native uint8 pixels.
      for(int y = 0; y < th; y++)
        for(int x = 0; x < tw; x++)
        {
          const int px = tx + x, py = ty + y;
          const int nx = CLAMP((int)((float)px / scale), 0, w - 1);
          const int ny = CLAMP((int)((float)py / scale), 0, h - 1);
          const size_t src = ((size_t)ny * w + nx) * 4;
          const size_t dst = ((size_t)y * tw + x) * 3;
          if(b->finish && !fullres)
          {
            tile_mask_src[(size_t)y * tw + x] =
              removal_photo_box(&photo, (px + 0.5f) * w / pw - 0.5f, (py + 0.5f) * h / ph - 0.5f,
                                (float)w / pw, (float)h / ph, &tile_src[dst]) / 255.0f;
            continue;
          }
          for(int c = 0; c < 3; c++)
            tile_src[dst + c] = native[src + c] / 255.0f;
          tile_mask_src[(size_t)y * tw + x] =
            native_mask[(size_t)ny * w + nx] / 255.0f;
        }

      // Bilinear resize to 512x512.
      _bilinear_resize(tile_src, tw, th, 3, tile_img, LB_TILE, LB_TILE);
      _bilinear_resize(tile_mask_src, tw, th, 1, tile_mask, LB_TILE, LB_TILE);
      for(size_t k = 0; k < (size_t)LB_TILE * LB_TILE; k++)
        tile_mask[k] = tile_mask[k] > 0.5f ? 1.0f : 0.0f;

      // ICC roundtrip: source -> sRGB for inference input.
      float *inference_input = tile_img;
      if(need_icc)
      {
        cmsDoTransform(b->icc_to_srgb, tile_img, tile_icc, LB_TILE * LB_TILE);
        inference_input = tile_icc;
      }

      if(infer_fn(inference_input, tile_mask, tile_out, infer_userdata) != 0)
      {
        if(!*err) *err = g_strdup("LaMa inference callback failed");
        result = LAMA_BASELINE_ERR_INFERENCE;
        break;
      }
      tiles_done++;
      if(b->finish) removal_finish_tile(inference_input, tile_mask, tile_out, LB_TILE);

      // ICC roundtrip: sRGB -> source for generated output.
      if(need_icc)
        cmsDoTransform(b->icc_from_srgb, tile_out, tile_icc, LB_TILE * LB_TILE);
      const float *gen_tile_512 = need_icc ? tile_icc : tile_out;

      // Bilinear resize output from 512x512 to tw x th.
      _bilinear_resize(gen_tile_512, LB_TILE, LB_TILE, 3,
                       tile_out_resized, tw, th);

      // Accumulate with Hanning weights.
      float *acc_buf = fullres ? roll_acc : proxy_acc;
      float *wacc_buf = fullres ? roll_wacc : proxy_wacc;
      // the rolling buffer starts at this row of tiles, the other at the mask
      const int buf_x0 = fullres ? 0 : ax, buf_w = fullres ? pw : aw;
      const int buf_h = fullres ? LB_TILE : ah;

      for(int y = 0; y < th; y++)
      {
        const float wy = lama_baseline_hanning_weight(y, th);
        const int buf_y = fullres ? y : ty + y - ay;
        if(buf_y < 0 || buf_y >= buf_h) continue;
        for(int x = 0; x < tw; x++)
        {
          const int buf_x = tx + x - buf_x0;
          if(buf_x < 0 || buf_x >= buf_w) continue;
          const float wgt = MAX(lama_baseline_hanning_weight(x, tw) * wy, 1e-3f);
          const size_t tidx = ((size_t)y * tw + x) * 3;
          const size_t bidx = (size_t)buf_y * buf_w + buf_x;
          for(int c = 0; c < 3; c++)
            acc_buf[bidx * 3 + c] += tile_out_resized[tidx + c] * wgt;
          wacc_buf[bidx] += wgt;
        }
      }
    }
    if(result != LAMA_BASELINE_OK) break;

    if(fullres)
    {
      // Finalize rolling buffer rows [0, LB_STRIDE), 1:1 composite.
      const int finalize_rows = MIN(LB_STRIDE, ph - ty);
      for(int buf_y = 0; buf_y < finalize_rows; buf_y++)
      {
        const int py = ty + buf_y;
        const int ny = (int)((float)py / scale);
        if(ny >= h) continue;
        for(int px = 0; px < pw; px++)
        {
          const size_t bidx = (size_t)buf_y * pw + px;
          if(roll_wacc[bidx] <= 1e-6f) continue;
          const int nx = (int)((float)px / scale);
          if(nx >= w) continue;
          const float alpha = native_mask[(size_t)ny * w + nx] / 255.0f;
          if(alpha <= 0.0f) continue;

          const float inv_w = 1.0f / roll_wacc[bidx];
          float gen_srgb[3];
          for(int c = 0; c < 3; c++)
            gen_srgb[c] = roll_acc[bidx * 3 + c] * inv_w;

          const size_t pidx = ((size_t)ny * w + nx) * 4;
          lama_baseline_composite_jpeg_pixel(&native[pidx], gen_srgb,
                                             alpha, &patched[pidx]);
        }
      }

      // Shift rolling buffer.
      const int remain = LB_TILE - LB_STRIDE;
      memmove(roll_acc, roll_acc + (size_t)LB_STRIDE * pw * 3,
              (size_t)remain * pw * 3 * sizeof(float));
      memmove(roll_wacc, roll_wacc + (size_t)LB_STRIDE * pw,
              (size_t)remain * pw * sizeof(float));
      memset(roll_acc + (size_t)remain * pw * 3, 0,
             (size_t)LB_STRIDE * pw * 3 * sizeof(float));
      memset(roll_wacc + (size_t)remain * pw, 0,
             (size_t)LB_STRIDE * pw * sizeof(float));
    }
  }

  // Preview: normalize and bilinear upsample during composite.
  if(!fullres && result == LAMA_BASELINE_OK)
  {
    for(size_t k = 0; k < (size_t)ah * aw; k++)
    {
      if(proxy_wacc[k] > 1e-6f)
      {
        const float inv_w = 1.0f / proxy_wacc[k];
        for(int c = 0; c < 3; c++)
          proxy_acc[k * 3 + c] *= inv_w;
      }
    }

    if(b->finish)
    {
      const removal_grid_t coarse = { .sx = (float)pw / w, .sy = (float)ph / h, .w = pw, .h = ph,
                                      .fill = proxy_acc, .fx = ax, .fy = ay, .fw = aw, .fh = ah };
      result = _finish_texture(b, native_mask, 0.0f, &coarse, bbox_x0, bbox_y0, bbox_x1, bbox_y1,
                               (_finish_stop_t){ progress_fn, progress_userdata, tiles_done, tiles_total }, err);
    }
    else for(int ny = bbox_y0; ny < bbox_y1; ny++)
      for(int nx = bbox_x0; nx < bbox_x1; nx++)
      {
        const float alpha = native_mask[(size_t)ny * w + nx] / 255.0f;
        if(alpha <= 0.0f) continue;

        const float fx = ((float)nx + 0.5f) * ((float)pw / w) - 0.5f;
        const float fy = ((float)ny + 0.5f) * ((float)ph / h) - 0.5f;

        float gen_srgb[3];
        if(!_sample_proxy_bilinear(proxy_acc, proxy_wacc, aw, ah,
                                   fx - ax, fy - ay, gen_srgb))
          continue;

        const size_t pidx = ((size_t)ny * w + nx) * 4;
        lama_baseline_composite_jpeg_pixel(&native[pidx], gen_srgb,
                                           alpha, &patched[pidx]);
      }
  }

jpeg_done:
  g_free(proxy_acc); g_free(proxy_wacc);
  g_free(roll_acc); g_free(roll_wacc);
  g_free(tile_src); g_free(tile_img); g_free(tile_mask);
  g_free(tile_mask_src); g_free(tile_out); g_free(tile_out_resized);
  g_free(tile_icc);
  return result;
}
// ---------------------------------------------------------------- apply (public)

lama_baseline_result_t lama_baseline_apply(
    lama_baseline_t *b,
    dt_imgid_t imgid,
    const uint8_t *native_mask,
    int max_edge,
    lama_baseline_infer_fn infer_fn, void *infer_userdata,
    lama_baseline_progress_fn progress_fn, void *progress_userdata,
    lama_baseline_clamp_report_t *clamp_report,
    char **err)
{
  if(!b || !native_mask || !infer_fn)
    return LAMA_BASELINE_ERR_INVALID_ARGUMENT;

  if(clamp_report) lama_baseline_clamp_report_reset(clamp_report);

  g_free(b->patched_pixels);
  b->patched_pixels = NULL;
  g_free(b->working_rgb);
  b->working_rgb = NULL;
  g_free(b->clipped);
  b->clipped = NULL;
  b->work_valid = FALSE;

  if(b->kind == LAMA_BASELINE_KIND_RAW_CFA_U16)
    return _apply_raw(b, imgid, native_mask, max_edge,
                      infer_fn, infer_userdata,
                      progress_fn, progress_userdata, clamp_report, err);
  else
    return _apply_jpeg(b, imgid, native_mask, max_edge,
                       infer_fn, infer_userdata,
                       progress_fn, progress_userdata, clamp_report, err);
}

// ---------------------------------------------------------------- preview render

// Reduced DCT decode in stored (native) orientation. darktable's thumbnail
// levels can be uint8, float, embedded and EXIF-flipped depending on cache
// history; libjpeg's own scaling gives this pipe one unambiguous input layout.
// The caller adds the native patch delta afterwards. denom==1 means that the
// requested preview is large enough to keep the ordinary full-input path.
typedef struct
{
  struct jpeg_error_mgr pub;
  jmp_buf jump;
} _lb_jpeg_error_t;

static void _lb_jpeg_error_exit(j_common_ptr cinfo)
{
  _lb_jpeg_error_t *err = (_lb_jpeg_error_t *)cinfo->err;
  longjmp(err->jump, 1);
}

static uint8_t *_lb_jpeg_read_reduced(const char *path,
                                      int target_w, int target_h,
                                      int *out_w, int *out_h, int *denom_out,
                                      char **err)
{
  *err = NULL;
  dt_imageio_jpeg_t *jpg = g_try_new0(dt_imageio_jpeg_t, 1);
  if(!jpg)
  {
    *err = g_strdup("out of memory for reduced JPEG decoder");
    return NULL;
  }
  if(dt_imageio_jpeg_read_header(path, jpg))
  {
    *err = g_strdup_printf("cannot read JPEG header for reduced preview: %s", path);
    g_free(jpg);
    return NULL;
  }
  int denom = 1;
  // Larger DCT reductions change the block-phase sampling enough to fail the
  // preview/Apply geometry gates. Keep the proven 1/2 path. The 64 MiB check
  // in the caller triggers avoidance of full-frame float input; it is not a
  // promise that the reduced input itself will always be below 64 MiB.
  while(denom < 2
        && (jpg->width + 2 * denom - 1) / (2 * denom) >= target_w
        && (jpg->height + 2 * denom - 1) / (2 * denom) >= target_h)
    denom *= 2;
  *denom_out = denom;
  if(denom == 1)
  {
    jpeg_destroy_decompress(&jpg->dinfo);
    fclose(jpg->f);
    g_free(jpg);
    return NULL;
  }

  _lb_jpeg_error_t jerr;
  jpg->dinfo.err = jpeg_std_error(&jerr.pub);
  jerr.pub.error_exit = _lb_jpeg_error_exit;
  uint8_t *volatile out = NULL;
  uint8_t *volatile row = NULL;
  if(setjmp(jerr.jump))
  {
    g_free(out);
    g_free(row);
    jpeg_destroy_decompress(&jpg->dinfo);
    fclose(jpg->f);
    g_free(jpg);
    *err = g_strdup_printf("cannot decode reduced JPEG preview: %s", path);
    return NULL;
  }
  jpg->dinfo.scale_num = 1;
  jpg->dinfo.scale_denom = denom;
  jpeg_start_decompress(&jpg->dinfo);
  *out_w = jpg->dinfo.output_width;
  *out_h = jpg->dinfo.output_height;
  out = g_try_malloc((size_t)*out_w * *out_h * 4);
  row = g_try_malloc((size_t)jpg->dinfo.output_width * jpg->dinfo.output_components);
  if(!out || !row) longjmp(jerr.jump, 1);
  while(jpg->dinfo.output_scanline < jpg->dinfo.output_height)
  {
    JSAMPROW rows[1] = { row };
    if(jpeg_read_scanlines(&jpg->dinfo, rows, 1) != 1) longjmp(jerr.jump, 1);
    const int y = jpg->dinfo.output_scanline - 1;
    for(int x = 0; x < *out_w; x++)
    {
      const size_t dst = ((size_t)y * *out_w + x) * 4;
      const size_t src = (size_t)x * jpg->dinfo.output_components;
      out[dst + 0] = row[src + 0];
      out[dst + 1] = row[src + 1];
      out[dst + 2] = row[src + 2];
      out[dst + 3] = 255;
    }
  }
  jpeg_finish_decompress(&jpg->dinfo);
  jpeg_destroy_decompress(&jpg->dinfo);
  fclose(jpg->f);
  g_free(jpg);
  g_free(row);
  return out;
}

lama_baseline_result_t lama_baseline_render_preview(
    lama_baseline_t *b,
    dt_imgid_t imgid,
    dt_imgid_t source_imgid,
    int max_edge,
    float **out_rgba, int *out_w, int *out_h,
    char **err)
{
  if(!b || !out_rgba || !out_w || !out_h)
    return LAMA_BASELINE_ERR_INVALID_ARGUMENT;
  *out_rgba = NULL;

  const void *pixels = b->patched_pixels ? b->patched_pixels : b->native_pixels;
  if(!pixels)
  {
    *err = g_strdup("no baseline pixels available");
    return LAMA_BASELINE_ERR_INVALID_ARGUMENT;
  }

  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);

  const dt_image_t *img = &dev.image_storage;
  dt_dev_pixelpipe_t pipe;
  gboolean pipe_ready = FALSE;
  lama_baseline_result_t res = LAMA_BASELINE_OK;
  float *jpeg_float = NULL;
  float *rgba = NULL;
  if(!dt_dev_pixelpipe_init_export(&pipe, img->width, img->height,
                                   IMAGEIO_RGB | IMAGEIO_FLOAT, FALSE))
  {
    *err = g_strdup("not enough memory for the photo");
    dt_dev_cleanup(&dev);
    return LAMA_BASELINE_ERR_MEMORY;
  }
  pipe_ready = TRUE;
  dt_dev_pixelpipe_set_icc(&pipe, DT_COLORSPACE_LIN_REC2020, "",
                           DT_INTENT_RELATIVE_COLORIMETRIC);
  dt_ioppr_resync_modules_order(&dev);

  // First pass is dimensions only. RAW keeps its native uint16 input for the
  // actual render. JPEG uses a second, reduced float mipmap when scaling so
  // the input node never needs a full-frame 16 B/px conversion.
  const gboolean jpeg = b->kind == LAMA_BASELINE_KIND_JPEG_U8_4CH;
  dt_dev_pixelpipe_set_input(&pipe, &dev,
                             jpeg ? NULL : (float *)pixels,
                             b->width, b->height, 1.0f);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);
  dt_dev_pixelpipe_get_dimensions(&pipe, &dev, pipe.iwidth, pipe.iheight,
                                  &pipe.processed_width,
                                  &pipe.processed_height);

  const float scale = max_edge > 0
    ? fminf(1.0f, (float)max_edge / MAX(pipe.processed_width, pipe.processed_height))
    : 1.0f;
  *out_w = MAX(1, (int)(pipe.processed_width * scale));
  *out_h = MAX(1, (int)(pipe.processed_height * scale));

  float process_scale = scale;
  int process_w = *out_w, process_h = *out_h;
  if(jpeg)
  {
    dt_dev_pixelpipe_cleanup(&pipe);
    pipe_ready = FALSE;
    if(!dt_dev_pixelpipe_init_export(&pipe, img->width, img->height,
                                     IMAGEIO_RGB | IMAGEIO_FLOAT, FALSE))
    {
      *err = g_strdup("not enough memory for the photo");
      res = LAMA_BASELINE_ERR_MEMORY;
      goto done;
    }
    pipe_ready = TRUE;
    dt_dev_pixelpipe_set_icc(&pipe, DT_COLORSPACE_LIN_REC2020, "",
                             DT_INTENT_RELATIVE_COLORIMETRIC);

    int input_w = b->width, input_h = b->height;
    float input_scale = 1.0f;
    gboolean converted = FALSE;
    const gboolean reduce_jpeg = scale < 1.0f
      && (size_t)b->width * b->height * 4 * sizeof(float) > 64u * 1024 * 1024;
    if(reduce_jpeg)
    {
      char path[PATH_MAX] = { 0 };
      gboolean from_cache = FALSE;
      dt_image_full_path(source_imgid, path, sizeof(path), &from_cache);
      if(!path[0])
      {
        *err = g_strdup("cannot resolve source JPEG for reduced preview");
        res = LAMA_BASELINE_ERR_IO;
        goto done;
      }
      int reduced_w = 0, reduced_h = 0, denom = 1;
      uint8_t *reduced = _lb_jpeg_read_reduced(path,
        MAX(1, (int)ceilf(b->width * scale)),
        MAX(1, (int)ceilf(b->height * scale)),
        &reduced_w, &reduced_h, &denom, err);
      if(reduced)
      {
        input_w = reduced_w;
        input_h = reduced_h;
        input_scale = (float)b->width / input_w;
        jpeg_float = g_try_malloc((size_t)input_w * input_h * 4 * sizeof(float));
        if(!jpeg_float)
        {
          g_free(reduced);
          *err = g_strdup("out of memory for reduced JPEG float input");
          res = LAMA_BASELINE_ERR_MEMORY;
          goto done;
        }
        lama_baseline_jpeg_u8_to_float(reduced, jpeg_float, input_w, input_h);
        g_free(reduced);
        lama_baseline_jpeg_mipmap_delta((const uint8_t *)b->native_pixels,
                                        (const uint8_t *)pixels,
                                        b->width, b->height,
                                        jpeg_float, input_w, input_h);
        converted = TRUE;
      }
      else if(*err)
      {
        res = LAMA_BASELINE_ERR_IO;
        goto done;
      }
    }
    if(!converted)
    {
      // When DCT reduction is unnecessary, keep the original native input
      // path rather than upscaling a reduced buffer.
      input_w = b->width;
      input_h = b->height;
      input_scale = 1.0f;
      jpeg_float = g_try_malloc((size_t)input_w * input_h * 4 * sizeof(float));
      if(!jpeg_float)
      {
        *err = g_strdup("out of memory for JPEG float conversion");
        res = LAMA_BASELINE_ERR_MEMORY;
        goto done;
      }
      lama_baseline_jpeg_u8_to_float((const uint8_t *)pixels, jpeg_float,
                                     b->width, b->height);
    }

    dt_dev_pixelpipe_set_input(&pipe, &dev, jpeg_float,
                               input_w, input_h, input_scale);
    dt_dev_pixelpipe_create_nodes(&pipe, &dev);
    dt_dev_pixelpipe_synch_all(&pipe, &dev);
    dt_dev_pixelpipe_get_dimensions(&pipe, &dev, pipe.iwidth, pipe.iheight,
                                    &pipe.processed_width,
                                    &pipe.processed_height);
    process_scale = scale * input_scale;
    // Request the exact full-input output dimensions. Truncating the reduced
    // dimensions first can shift the subsequent resize by a full pixel.
    process_w = *out_w;
    process_h = *out_h;
  }

  if(dt_dev_pixelpipe_process_no_gamma(&pipe, &dev, 0, 0,
                                       process_w, process_h, process_scale)
     || !pipe.backbuf)
  {
    *err = g_strdup_printf("cannot render image %d", (int)imgid);
    res = LAMA_BASELINE_ERR_IO;
    goto done;
  }
  if(pipe.backbuf_width != process_w || pipe.backbuf_height != process_h)
  {
    *err = g_strdup_printf("rendered dimensions changed for image %d", (int)imgid);
    res = LAMA_BASELINE_ERR_IO;
    goto done;
  }
  rgba = g_try_malloc((size_t)process_w * process_h * 4 * sizeof(float));
  if(!rgba)
  {
    *err = g_strdup("not enough memory for the photo");
    res = LAMA_BASELINE_ERR_MEMORY;
    goto done;
  }
  memcpy(rgba, pipe.backbuf, (size_t)process_w * process_h * 4 * sizeof(float));

  // Reduced-input rounding can move the processed edge by one pixel. Restore
  // the exact dimensions of the original full-input render for the canvas and
  // for preview/Apply comparisons; this buffer is bounded by max_edge.
  if(process_w != *out_w || process_h != *out_h)
  {
    float *resized = g_try_malloc((size_t)(*out_w) * (*out_h) * 4 * sizeof(float));
    if(!resized)
    {
      *err = g_strdup("not enough memory for the photo");
      res = LAMA_BASELINE_ERR_MEMORY;
      goto done;
    }
    _bilinear_resize(rgba, process_w, process_h, 4,
                     resized, *out_w, *out_h);
    g_free(rgba);
    rgba = resized;
  }

done:
  g_free(jpeg_float);
  if(pipe_ready) dt_dev_pixelpipe_cleanup(&pipe);
  dt_dev_cleanup(&dev);
  if(res != LAMA_BASELINE_OK || !rgba)
  {
    g_free(rgba);
    return res == LAMA_BASELINE_OK ? LAMA_BASELINE_ERR_IO : res;
  }
  *out_rgba = rgba;
  return LAMA_BASELINE_OK;
}
