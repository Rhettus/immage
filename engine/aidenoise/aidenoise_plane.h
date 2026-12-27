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

#include "common/image.h"

#include <math.h>
#include <stdint.h>

// the AI denoise module (iop/aidenoise.c) does not run a network itself: it
// reads a photo's denoise plane, the network's result for every photosite,
// prepared beforehand by the host application. the plane is in the module's
// input space: the raw after rawprepare (black subtracted, divided by the
// white level, cropped), one value per photosite, stored as
// round(clamp(v, 0, 2) * DT_AIDENOISE_PLANE_SCALE). for an image that is not
// a raw it is the decoded file, three values (RGB) per pixel

#define DT_AIDENOISE_BANDS 5
#define DT_AIDENOISE_PLANE_SCALE 32767.5f

typedef struct dt_aidenoise_plane_t
{
  int width, height;                       // the area the data covers
  int x, y;                                // where it starts in the full size
  int full_width, full_height;             // rawprepare's output, at full size
  int channels;                            // 1 for a raw, 3 for RGB
  float threshold[DT_AIDENOISE_BANDS];     // detail recovery's wavelet thresholds
  const uint16_t *data;                    // width * height * channels, row-major
} dt_aidenoise_plane_t;

// set by the host. `acquire` returns the plane of `imgid` if one is ready
// for a mosaic of that size (and notes that one is wanted otherwise), to be
// handed back with `release`. both NULL outside a host: the module then
// passes the raw through. a plane may cover part of the photo only, the
// area in view, prepared first: the module mixes it in there, fading out
// over DT_AIDENOISE_FEATHER pixels at its edge, and passes the rest
// through. the host hands one out only to the pipes on screen (`pipe`),
// never to an export
#define DT_AIDENOISE_FEATHER 48

typedef struct dt_aidenoise_hooks_t
{
  const dt_aidenoise_plane_t *(*acquire)(dt_imgid_t imgid, int width, int height, const void *pipe);
  void (*release)(const dt_aidenoise_plane_t *plane);
  // the boxes (x, y, w, h each, on the whole sensor) where `plane` still
  // shows what `pipe` has removed (engine/airemove), so the module leaves its
  // input alone there; their number, 0 for a plane made without it
  int (*skip)(const dt_aidenoise_plane_t *plane, const void *pipe, const int32_t **boxes);
} dt_aidenoise_hooks_t;

// defined in the module (aidenoise.c): the module is Immage's own darktable
// plugin, built from engine/aidenoise, so darktable itself is unchanged
extern dt_aidenoise_hooks_t dt_aidenoise_hooks;

// detail recovery works on the difference between the raw and the plane
// after a square root, which makes shot noise about as strong in the
// highlights as in the shadows, so one threshold per band holds across the
// photo. the offset keeps the slope finite at black
#define DT_AIDENOISE_VST_OFFSET 0.0005f

static inline float dt_aidenoise_vst(const float x)
{
  return sqrtf(fmaxf(x, 0.0f) + DT_AIDENOISE_VST_OFFSET);
}

static inline float dt_aidenoise_ivst(const float y)
{
  return y * y - DT_AIDENOISE_VST_OFFSET;
}

// the thresholds, as multiples of that difference's standard deviation
// over the whole photo: the finest band, mostly noise, is cut hardest
// (darktable's neural_restore uses the same for its RGB detail recovery)
static const float dt_aidenoise_band_mul[DT_AIDENOISE_BANDS] = { 0.25f, 0.15f, 0.05f, 0.02f, 0.01f };
