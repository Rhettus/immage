// SPDX-License-Identifier: GPL-3.0-or-later
/*
    This file is part of Immage, built on darktable,
    Copyright (C) 2026 the Immage authors.

    Immage is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    Immage is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with Immage.  If not, see <http://www.gnu.org/licenses/>.
*/

// darktable's linear DNG writer (src/imageio/imageio_dng.c,
// dt_imageio_dng_write_linear) stores 16-bit integers clipped at the
// sensor's white, which would cut a panorama's highlights, and its float
// writer only a mosaic. this one keeps the metadata that writer's
// _set_dng_shared_metadata() gives, for floats. Converted positives use
// the same storage with a linear Rec.2020 matrix instead of camera RGB.

#include "dng.h"
#include "engine.h"
#include "strip.h"

#include "common/darktable.h"
#include "common/colorspaces_inline_conversions.h"
#include "common/exif.h"
#include "common/image.h"
#include "develop/imageop_math.h"

#include <glib/gstdio.h>
#include <math.h>
#include <string.h>
#include <tiffio.h>

// IEEE 754 binary16, rounded to nearest even; past 65504 it is infinite,
// far above any white this holds
static uint16_t _half(const float f)
{
  union { float f; uint32_t u; } v = { .f = f };
  const uint32_t sign = (v.u >> 16) & 0x8000;
  const uint32_t a = v.u & 0x7fffffff;
  if(a >= 0x7f800000) return sign | 0x7c00 | (a > 0x7f800000 ? 0x200 : 0);
  if(a >= 0x477ff000) return sign | 0x7c00;
  if(a < 0x38800000)
  {
    // subnormal: the value in units of 2^-24
    if(a < 0x33000000) return sign;
    const uint32_t m = (a & 0x7fffff) | 0x800000;
    const int shift = 126 - (int)(a >> 23);
    const uint32_t h = m >> shift, rest = m & ((1u << shift) - 1), mid = 1u << (shift - 1);
    return sign | (h + (rest > mid || (rest == mid && (h & 1))));
  }
  const uint32_t h = ((a - 0x38000000) >> 13), rest = a & 0x1fff;
  return sign | (h + (rest > 0x1000 || (rest == 0x1000 && (h & 1))));
}

static inline uint16_t _half_clamped(const float f)
{
  if(isfinite(f))
  {
    if(f > 65504.0f) return _half(65504.0f);
    if(f < -65504.0f) return _half(-65504.0f);
  }
  return _half(f);
}

static TIFF *_open_tiff_write(const char *filename)
{
#ifdef _WIN32
  wchar_t *wfilename = g_utf8_to_utf16(filename, -1, NULL, NULL, NULL);
  TIFF *tif = TIFFOpenW(wfilename, "w");
  g_free(wfilename);
  return tif;
#else
  return TIFFOpen(filename, "w");
#endif
}

// Register CFA tags that older libtiff builds omit from their default table.
static void _register_cfa_fields(TIFF *tif)
{
  static const TIFFFieldInfo extra[] = {
    { TIFFTAG_CFAREPEATPATTERNDIM, 2, 2, TIFF_SHORT, FIELD_CUSTOM,
      TRUE, FALSE, (char *)"CFARepeatPatternDim" },
    { TIFFTAG_CFAPATTERN, -1, -1, TIFF_BYTE, FIELD_CUSTOM,
      TRUE, TRUE, (char *)"CFAPattern" },
  };
  TIFFMergeFieldInfo(tif, extra, G_N_ELEMENTS(extra));
}

static void _set_common_half_fields(TIFF *tif, const int width, const int height,
                                    const int samples_per_pixel, const uint16_t photometric,
                                    const gboolean compress, const float matrix[9],
                                    const float *wb_coeffs, const uint32_t white)
{
  TIFFSetField(tif, TIFFTAG_SUBFILETYPE, 0);
  TIFFSetField(tif, TIFFTAG_IMAGEWIDTH, (uint32_t)width);
  TIFFSetField(tif, TIFFTAG_IMAGELENGTH, (uint32_t)height);
  TIFFSetField(tif, TIFFTAG_BITSPERSAMPLE, (uint16_t)16);
  TIFFSetField(tif, TIFFTAG_SAMPLESPERPIXEL, (uint16_t)samples_per_pixel);
  TIFFSetField(tif, TIFFTAG_SAMPLEFORMAT, SAMPLEFORMAT_IEEEFP);
  TIFFSetField(tif, TIFFTAG_PLANARCONFIG, PLANARCONFIG_CONTIG);
  TIFFSetField(tif, TIFFTAG_PHOTOMETRIC, photometric);
  if(compress)
  {
    TIFFSetField(tif, TIFFTAG_COMPRESSION, COMPRESSION_ADOBE_DEFLATE);
    TIFFSetField(tif, TIFFTAG_PREDICTOR, PREDICTOR_FLOATINGPOINT);
  }
  else
    TIFFSetField(tif, TIFFTAG_COMPRESSION, COMPRESSION_NONE);
  TIFFSetField(tif, TIFFTAG_ORIENTATION, ORIENTATION_TOPLEFT);
  // strips of some 256 KB, each compressed on its own
  const size_t row_bytes = (size_t)width * 2 * (size_t)samples_per_pixel;
  TIFFSetField(tif, TIFFTAG_ROWSPERSTRIP, (uint32_t)MAX((size_t)1, 262144 / row_bytes));

  const uint8_t version[4] = { 1, 4, 0, 0 }, backward[4] = { 1, 4, 0, 0 };
  TIFFSetField(tif, TIFFTAG_DNGVERSION, version);
  TIFFSetField(tif, TIFFTAG_DNGBACKWARDVERSION, backward);
  gchar *dt_version = engine_darktable_version();
  gchar *software = g_strdup_printf("Immage, on darktable %s", dt_version);
  g_free(dt_version);
  TIFFSetField(tif, TIFFTAG_SOFTWARE, software);
  g_free(software);

  TIFFSetField(tif, TIFFTAG_WHITELEVEL, 1, &white);
  TIFFSetField(tif, TIFFTAG_BASELINEEXPOSURE, 0.0f);

  TIFFSetField(tif, TIFFTAG_COLORMATRIX1, 9, matrix);
  TIFFSetField(tif, TIFFTAG_CALIBRATIONILLUMINANT1, (uint16_t)21); // D65
  if(wb_coeffs && wb_coeffs[0] > 0.0f && wb_coeffs[1] > 0.0f && wb_coeffs[2] > 0.0f)
  {
    float neutral[3];
    for(int i = 0; i < 3; i++) neutral[i] = 1.0f / wb_coeffs[i];
    const float m = fmaxf(neutral[0], fmaxf(neutral[1], neutral[2]));
    if(m > 0.0f)
    {
      for(int i = 0; i < 3; i++) neutral[i] /= m;
      TIFFSetField(tif, TIFFTAG_ASSHOTNEUTRAL, 3, neutral);
    }
  }
}

static int _write_half(const char *filename, const float *rgb, const int width, const int height,
                          const dt_image_t *img, const int stride, const void *exif, const int exif_len,
                          const void *preview, const size_t preview_len, const gboolean compress,
                          void (*progress)(int done, int total, void *data), void *data)
{
  TIFF *tif = _open_tiff_write(filename);
  if(!tif) return 1;

  // the camera's matrix (XYZ D65 to its RGB) and its white balance as shot
  float matrix[9];
  for(int k = 0; k < 3; k++)
    for(int i = 0; i < 3; i++) matrix[k * 3 + i] = img->adobe_XYZ_to_CAM[k][i];

  // floats are normalized already: black 0, white 1.0 (rawspeed divides by
  // an integer WhiteLevel, DngDecoder.cpp)
  _set_common_half_fields(tif, width, height, 3, 34892 /* LinearRaw */, compress, matrix, img->wb_coeffs, 1u);
  if(img->camera_maker[0]) TIFFSetField(tif, TIFFTAG_MAKE, img->camera_maker);
  if(img->camera_model[0]) TIFFSetField(tif, TIFFTAG_MODEL, img->camera_model);
  if(img->camera_makermodel[0]) TIFFSetField(tif, TIFFTAG_UNIQUECAMERAMODEL, img->camera_makermodel);
  const float black[3] = { 0.0f, 0.0f, 0.0f };
  TIFFSetField(tif, TIFFTAG_BLACKLEVEL, 3, black);

  int res = 0;
  uint16_t *row = g_try_malloc((size_t)width * 3 * sizeof(uint16_t));
  if(!row) res = 1;
  const int every = MAX(1, height / 50);
  for(int y = 0; y < height && !res; y++)
  {
    const float *in = rgb + (size_t)y * width * stride;
    for(int x = 0; x < width; x++)
      for(int c = 0; c < 3; c++) row[3 * x + c] = _half(in[stride * x + c]);
    if(TIFFWriteScanline(tif, row, y, 0) < 0) res = 1;
    if(progress && y % every == 0) progress(y, height, data);
  }
  g_free(row);
  TIFFClose(tif);

  // Read back our metadata before merging the source EXIF. The generic
  // blob writer replaces it, dropping DNGVersion and the calibration tags;
  // a camera-labelled panorama is then mistaken for that camera's raw.
  // a rendered positive merges its EXIF itself, below
  if(!res && !stitched_metadata(filename, exif, exif_len, preview, preview_len)) res = 1;
  if(res) g_unlink(filename);
  return res;
}

int dng_write_linear_half(const char *filename, const float *rgb, const int width, const int height,
                          const dt_image_t *img, const void *exif, const int exif_len,
                          const void *preview, const size_t preview_len, const gboolean compress,
                          void (*progress)(int done, int total, void *data), void *data)
{
  return _write_half(filename, rgb, width, height, img, 3, exif, exif_len, preview, preview_len, compress,
                     progress, data);
}

// Rendered positives use linear Rec.2020, not the original camera's RGB.
// A neutral white balance and the matching XYZ D65 matrix describe those
// pixels without applying the camera's profile or white balance again.
static int _write_rendered_half(const char *filename, const float *rgba, const int width, const int height,
                                const int channels, const void *exif, const int exif_len,
                                const void *preview, const size_t preview_len, const gboolean compress,
                                void (*progress)(int, int, void *), void *data)
{
  dt_image_t img = { 0 };
  g_strlcpy(img.camera_maker, "Immage", sizeof(img.camera_maker));
  g_strlcpy(img.camera_model, "Converted positive", sizeof(img.camera_model));
  g_strlcpy(img.camera_makermodel, "Immage linear Rec.2020", sizeof(img.camera_makermodel));
  for(int c = 0; c < 3; c++)
  {
    img.wb_coeffs[c] = 1.0f;
    for(int k = 0; k < 3; k++) img.adobe_XYZ_to_CAM[c][k] = xyz_to_rec2020_d65[3 * c + k];
  }
  int res = _write_half(filename, rgba, width, height, &img, channels, NULL, 0, NULL, 0, compress, progress, data);
  if(!res && !rendered_metadata(filename, exif, exif_len, TRUE, preview, preview_len))
  {
    g_unlink(filename);
    res = 1;
  }
  return res;
}

int dng_write_rendered_half(const char *filename, const float *rgba, int width, int height,
                            const void *exif, int exif_len)
{
  return _write_rendered_half(filename, rgba, width, height, 4, exif, exif_len, NULL, 0, TRUE, NULL, NULL);
}

int dng_write_rendered_rgb_half(const char *filename, const float *rgb, int width, int height,
                                const void *exif, int exif_len, const void *preview, size_t preview_len,
                                gboolean compress, void (*progress)(int, int, void *), void *data)
{
  return _write_rendered_half(filename, rgb, width, height, 3, exif, exif_len, preview, preview_len, compress,
                              progress, data);
}

int dng_write_cfa_half(const char *filename, const float *cfa, const int width, const int height,
                       const uint32_t filter, const uint8_t xtrans[6][6], const float whitelevel,
                       const float wb_coeffs[3], const float adobe_XYZ_to_CAM[4][3],
                       const gboolean compress)
{
  if(!filename || !cfa || width <= 0 || height <= 0 || (filter == 9u && !xtrans)) return 1;

  TIFF *tif = _open_tiff_write(filename);
  if(!tif) return 1;
  _register_cfa_fields(tif);

  float matrix[9];
  gboolean valid_matrix = FALSE;
  if(adobe_XYZ_to_CAM && dt_is_valid_colormatrix(adobe_XYZ_to_CAM[0][0]))
  {
    float non_zero = 0.0f;
    valid_matrix = TRUE;
    for(int k = 0; k < 3 && valid_matrix; k++)
      for(int i = 0; i < 3; i++)
      {
        if(!isfinite(adobe_XYZ_to_CAM[k][i]))
        {
          valid_matrix = FALSE;
          break;
        }
        matrix[k * 3 + i] = adobe_XYZ_to_CAM[k][i];
        non_zero += fabsf(matrix[k * 3 + i]);
      }
    if(non_zero <= 0.0f) valid_matrix = FALSE;
  }
  if(!valid_matrix) memcpy(matrix, xyz_to_srgb_d65, sizeof(matrix));

  const uint32_t white = whitelevel > 0.0f ? (uint32_t)roundf(whitelevel) : 1u;
  _set_common_half_fields(tif, width, height, 1, PHOTOMETRIC_CFA, compress, matrix, wb_coeffs, white);

  const float black = 0.0f;
  TIFFSetField(tif, TIFFTAG_BLACKLEVEL, 1, &black);

  if(filter == 9u)
  {
    const uint16_t repeat_dim[2] = { 6, 6 };
    TIFFSetField(tif, TIFFTAG_CFAREPEATPATTERNDIM, repeat_dim);
    TIFFSetField(tif, TIFFTAG_CFAPATTERN, (uint32_t)36, (const uint8_t *)xtrans);
  }
  else
  {
    const uint16_t repeat_dim[2] = { 2, 2 };
    TIFFSetField(tif, TIFFTAG_CFAREPEATPATTERNDIM, repeat_dim);
    const uint8_t pattern[4] = {
      (uint8_t)FC(0, 0, filter),
      (uint8_t)FC(0, 1, filter),
      (uint8_t)FC(1, 0, filter),
      (uint8_t)FC(1, 1, filter),
    };
    TIFFSetField(tif, TIFFTAG_CFAPATTERN, (uint32_t)4, pattern);
  }
  const uint8_t plane_color[3] = { 0, 1, 2 };
  TIFFSetField(tif, TIFFTAG_CFAPLANECOLOR, 3, plane_color);
  TIFFSetField(tif, TIFFTAG_CFALAYOUT, (uint16_t)1);

  int res = 0;
  uint16_t *row = g_try_malloc((size_t)width * sizeof(uint16_t));
  if(!row) res = 1;
  for(int y = 0; y < height && !res; y++)
  {
    const float *in = cfa + (size_t)y * width;
    for(int x = 0; x < width; x++) row[x] = _half_clamped(in[x]);
    if(TIFFWriteScanline(tif, row, y, 0) < 0) res = 1;
  }
  g_free(row);
  TIFFClose(tif);

  if(res) g_unlink(filename);
  return res;
}
