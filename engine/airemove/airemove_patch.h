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

#include <stdint.h>

// what the airemove module (airemove.c) and the engine (removals.c) share: a
// photo's removals made in place. all of them are one entry in the photo's
// .dtdata, a gray PNG holding, for each removal in the order they were made:
// - for RAW (16-bit, channels == 1): `h` rows of raw samples, as the sensor
//   would give them, then `h` rows of its mask (2*h rows total)
// - for RGB/JPEG (8-bit, channels == 3): `h` rows each of R, G, B, then `h`
//   rows of its mask (4*h rows total)
// 0 in the mask means the photo's own sample stays. a row is padded to the
// widest removal's

#define DT_AIREMOVE_MAX 64

// the module's params, checked against its own copy there: darktable's
// introspection reads the struct in the module's file only
typedef struct dt_airemove_params_t
{
  char entry[64];                      // the .dtdata entry; empty for none
  int32_t entry_width, entry_height;
  int32_t count;
  int32_t box[4 * DT_AIREMOVE_MAX];    // x, y, w, h on the whole sensor or stored RGB image
} dt_airemove_params_t;

typedef struct dt_airemove_patch_t
{
  const uint16_t *data;                // the entry: width * height
  int width, height;
  int channels;                        // 1 for raw mosaic, 3 for RGB
} dt_airemove_patch_t;

// rawprepare's conversion in one pipe, by photosite (row & 1) * 2 + (col & 1)
typedef struct dt_airemove_levels_t
{
  float sub[4], div[4], rdiv[4];
  int left, top;                       // the margins it cuts off
} dt_airemove_levels_t;

// set by the engine; without them the module passes the raw through
typedef struct dt_airemove_hooks_t
{
  const dt_airemove_patch_t *(*acquire)(dt_imgid_t imgid, const dt_airemove_params_t *params);
  void (*release)(const dt_airemove_patch_t *patch);
  gboolean (*levels)(const void *pipe, dt_airemove_levels_t *levels);
} dt_airemove_hooks_t;
