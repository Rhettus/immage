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

#pragma once

#include <glib.h>
#include <stddef.h>
#include <stdint.h>

struct dt_image_t;

G_BEGIN_DECLS

// a demosaiced raw as a DNG, as Lightroom writes its merged panoramas:
// LinearRaw, 16-bit floats, deflate-compressed with the floating-point
// predictor, which darktable's rawspeed reads (DngDecoder.cpp,
// DeflateDecompressor.cpp). `rgb` is 3 floats a pixel in the camera's own
// color, white balance not applied, 1.0 the sensor's white; values above
// it are kept. `img` gives the camera, its color matrix and the white
// balance as shot, so the DNG opens as `img` did; `exif` is written over
// it, and `preview`, a JPEG or NULL, is its embedded preview (strip.h,
// rendered_metadata). `compress` FALSE writes the pixels as they are, for a
// small file read once (a merge's preview, export.c). `progress`, if any,
// follows the rows written, some 50 times. 0 when written, else the file
// is removed
int dng_write_linear_half(const char *filename, const float *rgb, int width, int height,
                          const struct dt_image_t *img, const void *exif, int exif_len,
                          const void *preview, size_t preview_len, gboolean compress,
                          void (*progress)(int done, int total, void *data), void *data);

// A converted positive in linear Rec.2020, supplied as float RGBA.
int dng_write_rendered_half(const char *filename, const float *rgba, int width, int height,
                            const void *exif, int exif_len);

// A panorama in linear Rec.2020, supplied as float RGB.
int dng_write_rendered_rgb_half(const char *filename, const float *rgb, int width, int height,
                                const void *exif, int exif_len, const void *preview, size_t preview_len,
                                gboolean compress, void (*progress)(int, int, void *), void *data);

// A CFA mosaic (Bayer or X-Trans) in 16-bit floats, deflate-compressed with
// the floating-point predictor when `compress` is TRUE (else uncompressed).
// `cfa` is width * height samples, row-major, normalized so 1.0 is white
// (`whitelevel` is typically 1.0f); finite values beyond binary16 range are
// clamped to [-65504, 65504]. `filter` is dcraw's 2x2 filter word, or 9u for
// X-Trans with `xtrans` giving the 6x6 pattern. Does not write Make/Model or
// merge source EXIF; callers handle those afterwards. 0 when written, else the
// file is removed.
int dng_write_cfa_half(const char *filename, const float *cfa, int width, int height,
                       uint32_t filter, const uint8_t xtrans[6][6], float whitelevel,
                       const float wb_coeffs[3], const float adobe_XYZ_to_CAM[4][3],
                       gboolean compress);

G_END_DECLS
