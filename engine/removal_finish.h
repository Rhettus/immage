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

/* removal_finish -- what happens to the model's fill before it is written.
 *
 * removal_finish_tile() works on one model tile: it takes out the difference
 * in level at the hole's edge, and fills a hole in a smooth surface (a sky, a
 * wall) from its surroundings.
 *
 * removal_texture() writes a fill made on a grid coarser than the photo. Each
 * place in the hole is matched to a similar place in the photo around it, and
 * the detail and grain the grid could not hold are copied from there.
 *
 * Pure functions over the caller's buffers: no darktable image, no model.
 */

#pragma once

#include <glib.h>
#include <stdint.h>

G_BEGIN_DECLS

// `img`, `out`: size x size x 3 in the model's sRGB domain, `mask`: 1 is hole.
// FALSE when out of memory, with `out` as the model left it
gboolean removal_finish_tile(const float *img, const float *mask, float *out, int size);

typedef struct removal_photo_t
{
  const void *data;
  // one pixel of the photo, inside the box below
  void (*read)(const void *data, int x, int y, float rgb[3]);
  const uint8_t *mask;        // w x h, above 0 is removed
  int w, h;
  int x0, y0, x1, y1;         // where the photo has pixels
  gboolean linear;            // `read` gives linear values, to compare gamma-coded
  float wb[3];                // linear only
  int period;                 // shifts are multiples of it: the mosaic's
} removal_photo_t;

// the photo averaged over a w x h box centered on a pixel's center, without
// what is removed unless the box holds nothing else. a box is at least a
// pixel wide. returns the largest mask value in it
uint8_t removal_photo_box(const removal_photo_t *photo, float x, float y, float w, float h, float rgb[3]);

// the grid the fill was made on: pixel x of the photo is at
// (x + 0.5 - ox) * sx - 0.5
typedef struct removal_grid_t
{
  float ox, oy, sx, sy;
  int w, h;
  // the part of it that holds the fill, in `read`'s values
  const float *fill;
  int fx, fy, fw, fh;
} removal_grid_t;

typedef void (*removal_put_fn)(void *data, int x, int y, const float rgb[3]);
typedef gboolean (*removal_stop_fn)(void *data);

typedef enum
{
  REMOVAL_TEXTURE_OK = 0,
  REMOVAL_TEXTURE_STOPPED,
  REMOVAL_TEXTURE_MEMORY,
} removal_texture_result_t;

// calls `put` for every removed pixel in the box (x0, y0)-(x1, y1), from
// several threads but never twice for one pixel
removal_texture_result_t removal_texture(const removal_photo_t *photo, const removal_grid_t *grid,
                                         int x0, int y0, int x1, int y1,
                                         removal_put_fn put, void *put_data,
                                         removal_stop_fn stop, void *stop_data);

G_END_DECLS
