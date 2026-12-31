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

// AI denoise on the raw mosaic, before white balance and demosaic.
//
// the network is too slow to run per render (a 40 MP photo takes minutes on
// a CPU), so the host prepares a denoise plane once per photo and this
// module mixes it in: Amount moves from the raw to the denoised raw, and
// Detail puts back the part of the difference that stands above the noise
// in each wavelet band, the texture the network smoothed away. both are a
// few passes over the region, so the sliders stay live. without a plane
// (none prepared yet, or no host) the raw passes through unchanged

#include "bauhaus/bauhaus.h"
#include "aidenoise_plane.h"
#include "common/dwt.h"
#include "common/imagebuf.h"
#include "develop/imageop.h"
#include "develop/imageop_gui.h"
#include "develop/tiling.h"
#include "gui/gtk.h"
#include "iop/iop_api.h"

#include <gtk/gtk.h>
#include <stdlib.h>

// the host's hooks, set by Immage's engine (ai.c, ai_planes_init), which
// finds them by name in this library. exported the way darktable exports a
// module's functions (iop_api.h): a dllexport here would stop MinGW
// exporting the rest, and darktable would skip the module
#pragma GCC visibility push(default)
dt_aidenoise_hooks_t dt_aidenoise_hooks = { NULL, NULL, NULL };
#pragma GCC visibility pop

DT_MODULE_INTROSPECTION(1, dt_iop_aidenoise_params_t)

typedef struct dt_iop_aidenoise_params_t
{
  float amount; // $MIN: 0.0 $MAX: 100.0 $DEFAULT: 100.0 $DESCRIPTION: "amount"
  float detail; // $MIN: 0.0 $MAX: 100.0 $DEFAULT: 0.0 $DESCRIPTION: "detail"
} dt_iop_aidenoise_params_t;

typedef struct dt_iop_aidenoise_gui_data_t
{
  GtkWidget *amount, *detail;
} dt_iop_aidenoise_gui_data_t;

typedef struct dt_iop_aidenoise_data_t
{
  float amount, detail;
} dt_iop_aidenoise_data_t;

// the wavelet transform's widest step is 2^(bands-1) = 16 photosites, and
// its five passes reach about 2 * (1 + 2 + 4 + 8 + 16) = 62 away; 72 is a
// multiple of the X-Trans period (6) and of the Bayer one (2)
#define MARGIN 72

const char *name()
{
  return _("AI denoise");
}

const char **description(dt_iop_module_t *self)
{
  return dt_iop_set_description(self, _("remove noise with a neural network,\n"
                                        "prepared once per photo"),
                                      _("corrective"),
                                      _("linear, raw, scene-referred"),
                                      _("reconstruction, raw"),
                                      _("linear, raw, scene-referred"));
}

int default_group()
{
  return IOP_GROUP_CORRECT | IOP_GROUP_TECHNICAL;
}

int flags()
{
  return IOP_FLAGS_ONE_INSTANCE;
}

dt_iop_colorspace_type_t default_colorspace(dt_iop_module_t *self,
                                            dt_dev_pixelpipe_t *pipe,
                                            dt_dev_pixelpipe_iop_t *piece)
{
  // RAW for a raw, RGB for other images, as their input is: as darktable's
  // temperature module does, the module keeps its input's color space.
  // without a piece, the pipe's image says it: the pipe sizes the module's
  // buffers by this answer (pixelpipe_hb.c, piece->colors), and RAW for an
  // RGB image would give it a quarter of the channels
  if(piece) return piece->dsc_in.cst != IOP_CS_RAW ? IOP_CS_RGB : IOP_CS_RAW;
  const dt_image_t *img = pipe ? &pipe->image : self && self->dev ? &self->dev->image_storage : NULL;
  return img && !dt_image_is_raw(img) ? IOP_CS_RGB : IOP_CS_RAW;
}

// an image that is not a raw, whose plane is RGB: the decoded file, which
// this module sees as its input (rawprepare passes it through), scaled to
// the pipe's size
static gboolean _rgb(const dt_dev_pixelpipe_iop_t *piece)
{
  return !piece->pipe->dsc.filters && !dt_image_is_raw(&piece->pipe->image)
         && !dt_image_is_hdr(&piece->pipe->image);
}

void modify_roi_in(dt_iop_module_t *self,
                   dt_dev_pixelpipe_iop_t *piece,
                   const dt_iop_roi_t *const roi_out,
                   dt_iop_roi_t *roi_in)
{
  *roi_in = *roi_out;
  // only the full-size mosaic, and RGB at any size, are denoised (process()),
  // so only they need the margin the wavelets read
  const gboolean rgb = _rgb(piece);
  if(!rgb && (!piece->pipe->dsc.filters || roi_out->scale != 1.0f)) return;
  const int fw = rgb ? (int)roundf(piece->buf_in.width * roi_out->scale) : piece->buf_in.width;
  const int fh = rgb ? (int)roundf(piece->buf_in.height * roi_out->scale) : piece->buf_in.height;
  const int x0 = MAX(0, roi_out->x - MARGIN), y0 = MAX(0, roi_out->y - MARGIN);
  const int x1 = MIN(fw, roi_out->x + roi_out->width + MARGIN);
  const int y1 = MIN(fh, roi_out->y + roi_out->height + MARGIN);
  roi_in->x = x0;
  roi_in->y = y0;
  roi_in->width = x1 - x0;
  roi_in->height = y1 - y0;
}

// how much of the plane a pixel at (x, y), in the full size, takes: all of
// it, but within DT_AIDENOISE_FEATHER of an edge of a quick plane's area
// that is not the photo's, fading to none at it and outside
static inline float _plane_weight(const dt_aidenoise_plane_t *pl, const float x, const float y)
{
  float d = DT_AIDENOISE_FEATHER;
  if(pl->x > 0) d = fminf(d, x - pl->x);
  if(pl->y > 0) d = fminf(d, y - pl->y);
  if(pl->x + pl->width < pl->full_width) d = fminf(d, pl->x + pl->width - 1 - x);
  if(pl->y + pl->height < pl->full_height) d = fminf(d, pl->y + pl->height - 1 - y);
  return CLAMP(d / DT_AIDENOISE_FEATHER, 0.0f, 1.0f);
}

// boxes the plane is not to be used in, and where the output starts on the
// sensor they are measured on
typedef struct _skip_t
{
  const int32_t *box;
  int count, left, top;
} _skip_t;

// how far the network reads from a photosite, and over how many more the
// plane fades back in around a box
#define SKIP_REACH 40
#define SKIP_FADE 16

static inline float _skip_weight(const _skip_t *s, const int x, const int y)
{
  float w = 1.0f;
  for(int k = 0; k < s->count; k++)
  {
    const int32_t *b = s->box + 4 * k;
    const int dx = MAX(b[0] - s->left - x, x - (b[0] - s->left + b[2] - 1));
    const int dy = MAX(b[1] - s->top - y, y - (b[1] - s->top + b[3] - 1));
    w = fminf(w, CLAMP((float)(MAX(dx, dy) - SKIP_REACH) / SKIP_FADE, 0.0f, 1.0f));
  }
  return w;
}

// a mosaic's photosite (x, y) as the plane has it, mixed with its input
// value `in` by the weight
static inline float _plane_at(const dt_aidenoise_plane_t *pl, const _skip_t *s, const int x, const int y,
                              const float in)
{
  const float w = _plane_weight(pl, x, y) * (s->count ? _skip_weight(s, x, y) : 1.0f);
  if(w <= 0.0f) return in;
  const float p = pl->data[(size_t)(y - pl->y) * pl->width + x - pl->x] * (1.0f / DT_AIDENOISE_PLANE_SCALE);
  return in + w * (p - in);
}

static void _copy_out(const float *const in, float *const out,
                      const dt_iop_roi_t *const roi_in, const dt_iop_roi_t *const roi_out)
{
  const int dx = roi_out->x - roi_in->x, dy = roi_out->y - roi_in->y;
  DT_OMP_FOR()
  for(int r = 0; r < roi_out->height; r++)
    memcpy(out + (size_t)r * roi_out->width, in + (size_t)(r + dy) * roi_in->width + dx,
           sizeof(float) * roi_out->width);
}

// RGB: the plane averaged over each pixel's footprint at the pipe's scale,
// mixed in at the amount. detail recovery works on the brightness
// difference, so the texture it gives back carries no color noise
static void _process_rgb(const dt_iop_aidenoise_data_t *const d,
                         const dt_aidenoise_plane_t *const plane,
                         const _skip_t *const skip,
                         const float *const in, float *const out,
                         const dt_iop_roi_t *const roi_in, const dt_iop_roi_t *const roi_out)
{
  const int iw = roi_in->width, ih = roi_in->height;
  const int dx = roi_out->x - roi_in->x, dy = roi_out->y - roi_in->y;
  const float s = roi_in->scale > 0.0f ? roi_in->scale : 1.0f;
  const float amount = d->amount, detail = d->detail;
  const float scale = 1.0f / DT_AIDENOISE_PLANE_SCALE;
  const uint16_t *const pd = plane->data;
  const int pw = plane->width, ph = plane->height, ox = plane->x, oy = plane->y;

  float *den = dt_alloc_align_float((size_t)iw * ih * 3);
  if(!den)
  {
    dt_iop_copy_image_roi(out, in, 4, roi_in, roi_out);
    return;
  }
  DT_OMP_FOR()
  for(int r = 0; r < ih; r++)
  {
    const int y0 = CLAMP((int)((r + roi_in->y) / s) - oy, 0, ph - 1);
    const int y1 = CLAMP((int)((r + roi_in->y + 1) / s) - oy, y0 + 1, ph);
    for(int c = 0; c < iw; c++)
    {
      const float *const ip = in + ((size_t)r * iw + c) * 4;
      float *const dp = den + ((size_t)r * iw + c) * 3;
      const float fx = (c + roi_in->x + 0.5f) / s, fy = (r + roi_in->y + 0.5f) / s;
      const float w = _plane_weight(plane, fx, fy) * (skip->count ? _skip_weight(skip, (int)fx, (int)fy) : 1.0f);
      if(w <= 0.0f)
      {
        for(int k = 0; k < 3; k++) dp[k] = ip[k];
        continue;
      }
      const int x0 = CLAMP((int)((c + roi_in->x) / s) - ox, 0, pw - 1);
      const int x1 = CLAMP((int)((c + roi_in->x + 1) / s) - ox, x0 + 1, pw);
      float acc[3] = { 0.0f, 0.0f, 0.0f };
      for(int y = y0; y < y1; y++)
        for(int x = x0; x < x1; x++)
        {
          const uint16_t *const px = pd + ((size_t)y * pw + x) * 3;
          for(int k = 0; k < 3; k++) acc[k] += px[k];
        }
      const float norm = scale / ((y1 - y0) * (x1 - x0));
      for(int k = 0; k < 3; k++) dp[k] = ip[k] + w * (acc[k] * norm - ip[k]);
    }
  }

  float *texture = NULL;
  if(detail > 0.0f && (texture = dt_alloc_align_float((size_t)iw * ih)))
  {
    DT_OMP_FOR()
    for(size_t k = 0; k < (size_t)iw * ih; k++)
      texture[k] = (in[k * 4] + in[k * 4 + 1] + in[k * 4 + 2]
                    - den[k * 3] - den[k * 3 + 1] - den[k * 3 + 2]) / 3.0f;
    dwt_denoise(texture, iw, ih, DT_AIDENOISE_BANDS, plane->threshold);
  }

  DT_OMP_FOR()
  for(int r = 0; r < roi_out->height; r++)
    for(int c = 0; c < roi_out->width; c++)
    {
      const size_t i = (size_t)(r + dy) * iw + c + dx;
      const float t = texture ? detail * texture[i] : 0.0f;
      float *const o = out + ((size_t)r * roi_out->width + c) * 4;
      for(int k = 0; k < 3; k++)
        o[k] = in[i * 4 + k] + amount * (den[i * 3 + k] + t - in[i * 4 + k]);
      o[3] = in[i * 4 + 3];
    }
  dt_free_align(texture);
  dt_free_align(den);
}

void process(dt_iop_module_t *self,
             dt_dev_pixelpipe_iop_t *piece,
             const void *const ivoid,
             void *const ovoid,
             const dt_iop_roi_t *const roi_in,
             const dt_iop_roi_t *const roi_out)
{
  const dt_iop_aidenoise_data_t *const d = piece->data;
  const float *const in = ivoid;
  float *const out = ovoid;

  // the preview pipe starts from a small demosaiced copy: nothing to do
  // there, and too small for the noise to show
  const gboolean mosaic = piece->pipe->dsc.filters && piece->dsc_in.channels == 1
                          && roi_in->scale == 1.0f;
  const gboolean rgb = _rgb(piece) && piece->dsc_in.channels == 4;
  const dt_aidenoise_plane_t *plane
    = (mosaic || rgb) && dt_aidenoise_hooks.acquire
      ? dt_aidenoise_hooks.acquire(piece->pipe->image.id, piece->buf_in.width, piece->buf_in.height,
                                   piece->pipe)
      : NULL;
  // what the render reads, in the plane's full size: RGB renders at the
  // pipe's scale, a mosaic at full size
  const float s = rgb && roi_in->scale > 0.0f ? roi_in->scale : 1.0f;
  const int rx0 = (int)(roi_in->x / s), ry0 = (int)(roi_in->y / s);
  const int rx1 = (int)ceilf((roi_in->x + roi_in->width) / s);
  const int ry1 = (int)ceilf((roi_in->y + roi_in->height) / s);
  const gboolean part = plane && (plane->width != plane->full_width || plane->height != plane->full_height);
  if(!plane || plane->channels != (rgb ? 3 : 1)
     || roi_in->x < 0 || roi_in->y < 0
     || (part ? rx1 <= plane->x || ry1 <= plane->y || rx0 >= plane->x + plane->width
                || ry0 >= plane->y + plane->height
              : roi_in->x + roi_in->width > plane->width || roi_in->y + roi_in->height > plane->height))
  {
    if(plane) dt_aidenoise_hooks.release(plane);
    if(piece->dsc_in.channels == 1)
      _copy_out(in, out, roi_in, roi_out);
    else
      dt_iop_copy_image_roi(out, in, piece->dsc_in.channels, roi_in, roi_out);
    return;
  }

  if(rgb)
  {
    _skip_t skip = { .left = 0, .top = 0 };
    if(dt_aidenoise_hooks.skip) skip.count = dt_aidenoise_hooks.skip(plane, piece->pipe, &skip.box);
    _process_rgb(d, plane, &skip, in, out, roi_in, roi_out);
    dt_aidenoise_hooks.release(plane);
    return;
  }

  const int iw = roi_in->width, ih = roi_in->height;
  const int dx = roi_out->x - roi_in->x, dy = roi_out->y - roi_in->y;
  const float amount = d->amount, detail = d->detail;

  // the plane is as large as rawprepare's output, which starts at the photo's crop
  _skip_t skip = { .left = piece->pipe->image.crop_x, .top = piece->pipe->image.crop_y };
  if(dt_aidenoise_hooks.skip) skip.count = dt_aidenoise_hooks.skip(plane, piece->pipe, &skip.box);

  // the difference after the square root, for the texture to put back
  float *texture = NULL;
  if(detail > 0.0f && (texture = dt_alloc_align_float((size_t)iw * ih)))
  {
    DT_OMP_FOR()
    for(int r = 0; r < ih; r++)
    {
      const float *const irow = in + (size_t)r * iw;
      float *const trow = texture + (size_t)r * iw;
      for(int c = 0; c < iw; c++)
        trow[c] = dt_aidenoise_vst(irow[c])
                  - dt_aidenoise_vst(_plane_at(plane, &skip, c + roi_in->x, r + roi_in->y, irow[c]));
    }
    dwt_denoise(texture, iw, ih, DT_AIDENOISE_BANDS, plane->threshold);
    // each photosite has one colour, so texture kept per photosite comes
    // back as colour speckle after demosaic. averaged over 3x3, which holds
    // all three colours on Bayer and X-Trans alike, it returns as brightness
    float *box = dt_alloc_align_float((size_t)iw * ih);
    if(box)
    {
      DT_OMP_FOR()
      for(int r = 0; r < ih; r++)
        for(int c = 0; c < iw; c++)
        {
          float sum = 0.0f;
          int n = 0;
          for(int dr = -1; dr <= 1; dr++)
            for(int dc = -1; dc <= 1; dc++)
            {
              const int rr = r + dr, cc = c + dc;
              if(rr < 0 || rr >= ih || cc < 0 || cc >= iw) continue;
              sum += texture[(size_t)rr * iw + cc];
              n++;
            }
          box[(size_t)r * iw + c] = sum / n;
        }
      dt_free_align(texture);
      texture = box;
    }
  }

  DT_OMP_FOR()
  for(int r = 0; r < roi_out->height; r++)
  {
    const int ir = r + dy;
    const float *const irow = in + (size_t)ir * iw;
    const float *const trow = texture ? texture + (size_t)ir * iw : NULL;
    float *const orow = out + (size_t)r * roi_out->width;
    for(int c = 0; c < roi_out->width; c++)
    {
      const int ic = c + dx;
      const float p = _plane_at(plane, &skip, ic + roi_in->x, ir + roi_in->y, irow[ic]);
      const float denoised
        = trow ? dt_aidenoise_ivst(dt_aidenoise_vst(p) + detail * trow[ic]) : p;
      orow[c] = irow[ic] + amount * (denoised - irow[ic]);
    }
  }
  dt_free_align(texture);
  dt_aidenoise_hooks.release(plane);
}

void tiling_callback(dt_iop_module_t *self,
                     dt_dev_pixelpipe_iop_t *piece,
                     const dt_iop_roi_t *roi_in,
                     const dt_iop_roi_t *roi_out,
                     dt_develop_tiling_t *tiling)
{
  // in, out, the texture, its average and the wavelets' two working buffers
  tiling->factor = 6.0f;
  tiling->factor_cl = 6.0f;
  tiling->maxbuf = 1.0f;
  tiling->maxbuf_cl = 1.0f;
  tiling->overhead = 0;
  tiling->overlap = MARGIN;
  tiling->align = 6;
}

void reload_defaults(dt_iop_module_t *self)
{
  self->hide_enable_button = !dt_image_is_raw(&self->dev->image_storage)
                             && dt_image_is_hdr(&self->dev->image_storage);
  self->default_enabled = FALSE;
  if(self->widget)
    gtk_stack_set_visible_child_name(GTK_STACK(self->widget),
                                     self->hide_enable_button ? "non_raw" : "raw");
}

void commit_params(dt_iop_module_t *self,
                   dt_iop_params_t *params,
                   dt_dev_pixelpipe_t *pipe,
                   dt_dev_pixelpipe_iop_t *piece)
{
  const dt_iop_aidenoise_params_t *const p = (dt_iop_aidenoise_params_t *)params;
  dt_iop_aidenoise_data_t *d = piece->data;
  d->amount = CLAMP(p->amount, 0.0f, 100.0f) / 100.0f;
  d->detail = CLAMP(p->detail, 0.0f, 100.0f) / 100.0f;
  if((!dt_image_is_raw(&pipe->image) && dt_image_is_hdr(&pipe->image)) || d->amount <= 0.0f)
    piece->enabled = FALSE;
}

void init_pipe(dt_iop_module_t *self, dt_dev_pixelpipe_t *pipe, dt_dev_pixelpipe_iop_t *piece)
{
  piece->data = calloc(1, sizeof(dt_iop_aidenoise_data_t));
}

void cleanup_pipe(dt_iop_module_t *self, dt_dev_pixelpipe_t *pipe, dt_dev_pixelpipe_iop_t *piece)
{
  free(piece->data);
  piece->data = NULL;
}

void gui_update(dt_iop_module_t *self)
{
  self->hide_enable_button = !dt_image_is_raw(&self->dev->image_storage)
                             && dt_image_is_hdr(&self->dev->image_storage);
  gtk_stack_set_visible_child_name(GTK_STACK(self->widget),
                                   self->hide_enable_button ? "non_raw" : "raw");
}

void gui_init(dt_iop_module_t *self)
{
  dt_iop_aidenoise_gui_data_t *g = IOP_GUI_ALLOC(aidenoise);
  GtkWidget *box_raw = self->widget = dt_gui_vbox();
  g->amount = dt_bauhaus_slider_from_params(self, "amount");
  dt_bauhaus_slider_set_format(g->amount, "%");
  gtk_widget_set_tooltip_text(g->amount, _("how much of the noise is removed"));
  g->detail = dt_bauhaus_slider_from_params(self, "detail");
  dt_bauhaus_slider_set_format(g->detail, "%");
  gtk_widget_set_tooltip_text(g->detail, _("how much of the fine texture the network smoothed is put back"));

  self->widget = gtk_stack_new();
  gtk_stack_set_homogeneous(GTK_STACK(self->widget), FALSE);
  gtk_stack_add_named(GTK_STACK(self->widget),
                      dt_ui_label_new(_("AI denoise\ndoes not work on HDR images.")), "non_raw");
  gtk_stack_add_named(GTK_STACK(self->widget), box_raw, "raw");
}
