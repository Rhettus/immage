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

// generative removals made in place, on the raw mosaic right after
// rawprepare: the network's result was saved as raw samples when the removal
// was made (removals.c), so this only copies them over the photo's own, and
// every later module sees a photo that never had the object. the engine reads
// the samples; without it the raw passes through unchanged

#include "bauhaus/bauhaus.h"
#include "airemove_patch.h"
#include "common/dtdata.h"
#include "common/imagebuf.h"
#include "develop/imageop.h"
#include "develop/imageop_gui.h"
#include "develop/tiling.h"
#include "gui/gtk.h"
#include "iop/iop_api.h"

#include <gtk/gtk.h>
#include <math.h>
#include <stdlib.h>

// the engine's hooks, found by name in this library; exported as aidenoise's
#pragma GCC visibility push(default)
dt_airemove_hooks_t dt_airemove_hooks = { NULL, NULL, NULL };
#pragma GCC visibility pop

DT_MODULE_INTROSPECTION(1, dt_iop_airemove_params_t)

// dt_airemove_params_t (airemove_patch.h)
typedef struct dt_iop_airemove_params_t
{
  char entry[64];
  int entry_width;  // $DEFAULT: 0
  int entry_height; // $DEFAULT: 0
  int count;        // $DEFAULT: 0
  int box[256];     // $DEFAULT: 0
} dt_iop_airemove_params_t;

G_STATIC_ASSERT(sizeof(dt_iop_airemove_params_t) == sizeof(dt_airemove_params_t));
G_STATIC_ASSERT(offsetof(dt_iop_airemove_params_t, box) == offsetof(dt_airemove_params_t, box));

const char *name()
{
  return _("AI removal");
}

const char **description(dt_iop_module_t *self)
{
  return dt_iop_set_description(self, _("fill removed objects with pixels a neural network made"),
                                      _("corrective"),
                                      _("linear, raw, scene-referred"),
                                      _("raw"),
                                      _("linear, raw, scene-referred"));
}

int default_group()
{
  return IOP_GROUP_CORRECT | IOP_GROUP_TECHNICAL;
}

// the removals belong to one photo: never copied to another
int flags()
{
  return IOP_FLAGS_ONE_INSTANCE | IOP_FLAGS_UNSAFE_COPY;
}

dt_iop_colorspace_type_t default_colorspace(dt_iop_module_t *self,
                                            dt_dev_pixelpipe_t *pipe,
                                            dt_dev_pixelpipe_iop_t *piece)
{
  // its input's, as aidenoise.c explains
  if(piece) return piece->dsc_in.cst != IOP_CS_RAW ? IOP_CS_RGB : IOP_CS_RAW;
  const dt_image_t *img = pipe ? &pipe->image : self && self->dev ? &self->dev->image_storage : NULL;
  return img && !dt_image_is_raw(img) ? IOP_CS_RGB : IOP_CS_RAW;
}

// apply RGB removals (channels == 3: R, G, B, mask planes per removal) onto
// the 4-channel float output buffer at any pipe scale
static void _process_rgb(const dt_airemove_params_t *const d,
                         const dt_airemove_patch_t *const patch,
                         float *const out,
                         const dt_iop_roi_t *const roi_out)
{
  const int width = roi_out->width, height = roi_out->height;
  const float scale = roi_out->scale > 0.0f ? roi_out->scale : 1.0f;
  const float inv_65535 = 1.0f / 65535.0f;
  size_t row = 0;

  for(int k = 0; k < d->count; k++)
  {
    const int bx = d->box[4 * k], by = d->box[4 * k + 1], bw = d->box[4 * k + 2], bh = d->box[4 * k + 3];
    const uint16_t *const rp = patch->data + row * patch->width;
    const uint16_t *const gp = rp + (size_t)bh * patch->width;
    const uint16_t *const bp = gp + (size_t)bh * patch->width;
    const uint16_t *const mp = bp + (size_t)bh * patch->width;
    row += 4 * (size_t)bh;

    if(scale == 1.0f)
    {
      const int x0 = MAX(bx, roi_out->x), x1 = MIN(bx + bw, roi_out->x + width);
      const int y0 = MAX(by, roi_out->y), y1 = MIN(by + bh, roi_out->y + height);
      DT_OMP_FOR()
      for(int y = y0; y < y1; y++)
        for(int x = x0; x < x1; x++)
        {
          const size_t p = (size_t)(y - by) * patch->width + x - bx;
          if(!mp[p]) continue;
          float *const dst = out + ((size_t)(y - roi_out->y) * width + x - roi_out->x) * 4;
          dst[0] = rp[p] * inv_65535;
          dst[1] = gp[p] * inv_65535;
          dst[2] = bp[p] * inv_65535;
        }
    }
    else if(scale < 1.0f)
    {
      const float inv_scale = 1.0f / scale;
      const float area = inv_scale * inv_scale;
      const int ox0 = MAX(0, (int)floorf(bx * scale) - roi_out->x - 1);
      const int ox1 = MIN(width, (int)ceilf((bx + bw) * scale) - roi_out->x + 1);
      const int oy0 = MAX(0, (int)floorf(by * scale) - roi_out->y - 1);
      const int oy1 = MIN(height, (int)ceilf((by + bh) * scale) - roi_out->y + 1);
      DT_OMP_FOR()
      for(int oy = oy0; oy < oy1; oy++)
      {
        const float ny0 = (roi_out->y + oy) * inv_scale;
        const float ny1 = (roi_out->y + oy + 1) * inv_scale;
        const int iy0 = MAX(by, (int)floorf(ny0));
        const int iy1 = MIN(by + bh, (int)ceilf(ny1));
        if(iy0 >= iy1) continue;
        for(int ox = ox0; ox < ox1; ox++)
        {
          const float nx0 = (roi_out->x + ox) * inv_scale;
          const float nx1 = (roi_out->x + ox + 1) * inv_scale;
          const int ix0 = MAX(bx, (int)floorf(nx0));
          const int ix1 = MIN(bx + bw, (int)ceilf(nx1));
          if(ix0 >= ix1) continue;
          float sr = 0.0f, sg = 0.0f, sb = 0.0f, sm = 0.0f;
          for(int iy = iy0; iy < iy1; iy++)
          {
            const float wy = MIN(ny1, (float)(iy + 1)) - MAX(ny0, (float)iy);
            const size_t rbase = (size_t)(iy - by) * patch->width;
            for(int ix = ix0; ix < ix1; ix++)
            {
              const size_t p = rbase + ix - bx;
              if(!mp[p]) continue;
              const float wx = MIN(nx1, (float)(ix + 1)) - MAX(nx0, (float)ix);
              const float w = wx * wy;
              sr += w * rp[p];
              sg += w * gp[p];
              sb += w * bp[p];
              sm += w;
            }
          }
          if(sm <= 0.0f) continue;
          const float cov = MIN(1.0f, sm / area);
          const float norm = inv_65535 / sm;
          float *const dst = out + ((size_t)oy * width + ox) * 4;
          dst[0] = dst[0] * (1.0f - cov) + (sr * norm) * cov;
          dst[1] = dst[1] * (1.0f - cov) + (sg * norm) * cov;
          dst[2] = dst[2] * (1.0f - cov) + (sb * norm) * cov;
        }
      }
    }
    else
    {
      const float inv_scale = 1.0f / scale;
      const int ox0 = MAX(0, (int)floorf((bx - 1) * scale) - roi_out->x);
      const int ox1 = MIN(width, (int)ceilf((bx + bw + 1) * scale) - roi_out->x);
      const int oy0 = MAX(0, (int)floorf((by - 1) * scale) - roi_out->y);
      const int oy1 = MIN(height, (int)ceilf((by + bh + 1) * scale) - roi_out->y);
      DT_OMP_FOR()
      for(int oy = oy0; oy < oy1; oy++)
      {
        const float fy = (roi_out->y + oy + 0.5f) * inv_scale - 0.5f;
        const int iy0 = (int)floorf(fy);
        const float ty = fy - iy0;
        for(int ox = ox0; ox < ox1; ox++)
        {
          const float fx = (roi_out->x + ox + 0.5f) * inv_scale - 0.5f;
          const int ix0 = (int)floorf(fx);
          const float tx = fx - ix0;
          float sr = 0.0f, sg = 0.0f, sb = 0.0f, cov = 0.0f;
          for(int dy = 0; dy < 2; dy++)
          {
            const int iy = iy0 + dy;
            if(iy < by || iy >= by + bh) continue;
            const float wy = dy ? ty : 1.0f - ty;
            const size_t rbase = (size_t)(iy - by) * patch->width;
            for(int dx = 0; dx < 2; dx++)
            {
              const int ix = ix0 + dx;
              if(ix < bx || ix >= bx + bw) continue;
              const size_t p = rbase + ix - bx;
              if(!mp[p]) continue;
              const float w = wy * (dx ? tx : 1.0f - tx);
              sr += w * rp[p];
              sg += w * gp[p];
              sb += w * bp[p];
              cov += w;
            }
          }
          if(cov <= 0.0f) continue;
          const float norm = inv_65535 / cov;
          float *const dst = out + ((size_t)oy * width + ox) * 4;
          dst[0] = dst[0] * (1.0f - cov) + (sr * norm) * cov;
          dst[1] = dst[1] * (1.0f - cov) + (sg * norm) * cov;
          dst[2] = dst[2] * (1.0f - cov) + (sb * norm) * cov;
        }
      }
    }
  }
}

void process(dt_iop_module_t *self,
             dt_dev_pixelpipe_iop_t *piece,
             const void *const ivoid,
             void *const ovoid,
             const dt_iop_roi_t *const roi_in,
             const dt_iop_roi_t *const roi_out)
{
  const dt_airemove_params_t *const d = piece->data;
  if(piece->dsc_in.channels != 1)
  {
    dt_iop_copy_image_roi(ovoid, ivoid, piece->dsc_in.channels, roi_in, roi_out);
    if(piece->dsc_in.channels == 4 && piece->dsc_in.datatype == TYPE_FLOAT
       && !piece->pipe->dsc.filters && dt_airemove_hooks.acquire)
    {
      const dt_airemove_patch_t *patch = dt_airemove_hooks.acquire(piece->pipe->image.id, d);
      if(patch)
      {
        if(patch->channels == 3) _process_rgb(d, patch, ovoid, roi_out);
        dt_airemove_hooks.release(patch);
      }
    }
    return;
  }
  const float *const in = ivoid;
  float *const out = ovoid;
  const int width = roi_out->width, height = roi_out->height;
  DT_OMP_FOR()
  for(int r = 0; r < height; r++)
    memcpy(out + (size_t)r * width, in + (size_t)r * roi_in->width, sizeof(float) * width);

  dt_airemove_levels_t lv;
  if(!piece->pipe->dsc.filters || roi_in->scale != 1.0f || !dt_airemove_hooks.acquire
     || !dt_airemove_hooks.levels(piece->pipe, &lv))
    return;
  const dt_airemove_patch_t *patch = dt_airemove_hooks.acquire(piece->pipe->image.id, d);
  if(!patch) return;
  if(patch->channels != 1)
  {
    dt_airemove_hooks.release(patch);
    return;
  }

  // where the output starts on the whole sensor
  const int ox = roi_out->x + lv.left, oy = roi_out->y + lv.top;
  size_t row = 0;
  for(int k = 0; k < d->count; k++)
  {
    const int bx = d->box[4 * k], by = d->box[4 * k + 1], bw = d->box[4 * k + 2], bh = d->box[4 * k + 3];
    const uint16_t *const samples = patch->data + row * patch->width;
    const uint16_t *const mask = samples + (size_t)bh * patch->width;
    row += 2 * (size_t)bh;
    const int x0 = MAX(bx, ox), x1 = MIN(bx + bw, ox + width);
    const int y0 = MAX(by, oy), y1 = MIN(by + bh, oy + height);
    DT_OMP_FOR()
    for(int y = y0; y < y1; y++)
      for(int x = x0; x < x1; x++)
      {
        const size_t p = (size_t)(y - by) * patch->width + x - bx;
        if(!mask[p]) continue;
        // as rawprepare converts the photo's own samples, bit for bit
        const int id = ((y & 1) << 1) | (x & 1);
        const float n = samples[p] - lv.sub[id];
        const float q = n * lv.rdiv[id];
        const float rem = fmaf(-q, lv.div[id], n);
        out[(size_t)(y - oy) * width + x - ox] = fmaf(rem, lv.rdiv[id], q);
      }
  }
  dt_airemove_hooks.release(patch);
}

// lets the sidecar sweep see which entry a stored params blob references
static int _scan_params(const void *params, const size_t size, const int version, char *entry, const size_t len)
{
  if(version != 1 || size != sizeof(dt_iop_airemove_params_t)) return -1;
  const dt_iop_airemove_params_t *p = params;
  if(!p->entry[0]) return 0;
  g_strlcpy(entry, p->entry, MIN(len, sizeof(p->entry)));
  return 1;
}

void init_global(dt_iop_module_so_t *self)
{
  dt_dtdata_register_scanner(self->op, 1u << DT_DTDATA_KIND_PATCH, _scan_params);
}

void reload_defaults(dt_iop_module_t *self)
{
  self->hide_enable_button = FALSE;
  self->default_enabled = FALSE;
}

void commit_params(dt_iop_module_t *self,
                   dt_iop_params_t *params,
                   dt_dev_pixelpipe_t *pipe,
                   dt_dev_pixelpipe_iop_t *piece)
{
  dt_airemove_params_t *d = piece->data;
  memcpy(d, params, sizeof(*d));
  // stored params are not to be trusted with an array's size
  d->entry[sizeof(d->entry) - 1] = 0;
  d->count = CLAMP(d->count, 0, DT_AIREMOVE_MAX);
  if(!d->count || !d->entry[0]) piece->enabled = FALSE;
}

void init_pipe(dt_iop_module_t *self, dt_dev_pixelpipe_t *pipe, dt_dev_pixelpipe_iop_t *piece)
{
  piece->data = calloc(1, sizeof(dt_airemove_params_t));
}

void cleanup_pipe(dt_iop_module_t *self, dt_dev_pixelpipe_t *pipe, dt_dev_pixelpipe_iop_t *piece)
{
  free(piece->data);
  piece->data = NULL;
}

void gui_init(dt_iop_module_t *self)
{
  self->widget = dt_gui_vbox();
}
