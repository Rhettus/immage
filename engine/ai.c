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

// AI masks, Select Objects, depth and raw denoise, over darktable's segmentation and restore libraries

#include "engine.h"
#include "develop/imageop_math.h"

#ifdef HAVE_AI
#include "aidenoise/aidenoise_plane.h"
#include "common/dwt.h"
#include "develop/imageop_math.h"
#include "control/jobs.h"
// g_utime() is a macro over the system's
#ifdef _WIN32
#include <sys/utime.h>
#else
#include <utime.h>
#endif
#endif

// the image as shown, about `size` across, as 8-bit RGB (the AI models'
// input, and the spot tool's search). `color`: without the color
// equalizer, which is the app's black and white, so the models still see
// a black and white photo's sky and foliage in color
uint8_t *ai_shown_rgb(const int size, const gboolean color, int *w, int *h, char **err)
{
  if(!session_ppipe_ready(err)) return NULL;
  _s.ppipe.changed = DT_DEV_PIPE_UNCHANGED;
  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&_s.ppipe, &_s.dev, _s.ppipe.iwidth, _s.ppipe.iheight, &pw, &ph);
  const double scale = fmin(1.0, (double)size / MAX(pw, ph));
  // off for this render alone: the cache leaves out a piece whose module
  // and piece are both off (pixelpipe_cache.c), so its lines are this
  // render's own, and the next sync takes the piece from the history again
  GList *off = NULL;
  for(GList *n = color ? _s.ppipe.nodes : NULL; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if(!g_strcmp0(pc->module->op, "colorequal") && pc->enabled)
    {
      pc->enabled = FALSE;
      pc->module->enabled = FALSE;
      off = g_list_prepend(off, pc);
    }
  }
  session_flip_current(&_s.ppipe, scale);
  const gboolean failed = dt_dev_pixelpipe_process(&_s.ppipe, &_s.dev, 0, 0, MAX(1, floor(scale * pw)),
                                                   MAX(1, floor(scale * ph)), scale, DT_DEVICE_NONE);
  for(GList *l = off; l; l = g_list_next(l))
  {
    dt_dev_pixelpipe_iop_t *pc = l->data;
    pc->enabled = TRUE;
    pc->module->enabled = TRUE;
  }
  g_list_free(off);
  session_pixels_t pixels;
  if(failed || !session_pixels_get(&_s.ppipe, &pixels))
  {
    *err = g_strdup("could not render the image for the model");
    return NULL;
  }
  *w = _s.ppipe.backbuf_width;
  *h = _s.ppipe.backbuf_height;
  const size_t n = (size_t)*w * *h;
  uint8_t *rgb = g_malloc(3 * n);
  const uint8_t *in = pixels.bgra;
  for(size_t k = 0; k < n; k++)
  {
    rgb[3 * k + 0] = in[4 * k + 2];
    rgb[3 * k + 1] = in[4 * k + 1];
    rgb[3 * k + 2] = in[4 * k + 0];
  }
  session_pixels_release(&pixels);
  return rgb;
}

#ifdef HAVE_AI
// --------------------------------------------------------------- AI masks
// Lightroom's Select Objects: darktable's segmentation (SAM) on the image as
// edited, prompted with clicks or a box, vectorized into path shapes the way
// darktable's object mask does it (masks/object.c). the paths go to the
// client, which sends them back as an "object" component of a mask, so the
// model runs only on a click
const char *ai_models_dir = NULL;
static dt_ai_environment_t *_ai_env = NULL;
static dt_seg_context_t *_seg = NULL;
// what a result was made from: the photo, its size, and its geometry, as a
// flip, a turn by 180 degrees or a moved crop keeps the size. color edits
// do not move what a model finds
typedef struct _ai_key_t
{
  dt_imgid_t imgid;  // NO_IMGID while there is no result
  int pw, ph;
  dt_hash_t geometry;
} _ai_key_t;

static gboolean _key_same(const _ai_key_t *a, const _ai_key_t *b)
{
  return a->imgid == b->imgid && a->pw == b->pw && a->ph == b->ph && a->geometry == b->geometry;
}

// the photo encoded
static _ai_key_t _seg_key = { .imgid = NO_IMGID };
static int _seg_w = 0, _seg_h = 0;
// the models' last results (_seg_*, _mask_cache), which the AI thread
// (ai_run) makes and the main loop looks at, to tell whether a request
// needs the photo rendered for its model
static GMutex _ai_cache_lock;
// when a selection last asked for a model (g_get_monotonic_time()), and
// the use its models were last released after (_ai_release)
static gint64 _ai_used = 0, _ai_released = 0;

// an AI selection, as the main loop hands it to the AI thread
typedef struct _ai_wait_t _ai_wait_t;
typedef struct _ai_job_t
{
  gint64 tag;
  _ai_wait_t *wait;  // the main loop waits for it: a request without a tag
  gboolean sweep;    // not a selection: library_dtdata_sweep(imgid), queued by ai_sweep() on the page's dtdata_sweep
  gboolean tag_req;  // the request has a tag: the AI thread runs it
  JsonObject *req;
  int kind;          // in _mask_kinds, or -1 for an object or a face
  gboolean face;     // a face mask (_ai_face): kind is -1
  gboolean map;      // ai_depth: the depth map itself
  dt_imgid_t imgid;
  _ai_key_t key;     // what the model's result holds for
  uint8_t *rgb;      // the model's input, unless its last result holds
  int w, h;
  GBytes *guide;     // the photo at _TRACE_SIZE, which outlines are traced at
  int gw, gh;
  float *hues;       // the request's `backdrop`: _hue_map() at half the guide's size
  int hw, hh;
  // the request's `pixels`: the mask stored as a darktable pixel form. the
  // main loop makes the map (_pixel_map) because the distort transform reads
  // the edit it may change; the AI thread only samples through it
  float *pmap;       // ptw x pth pairs: where each input pixel centre lies in the guide (its pixel
                     // index), or -1 outside the shown image
  int ptw, pth;
} _ai_job_t;

// outlines are traced at this size, about twice the models' own, against
// the photo rendered at it (_snap_edges). it is kept for the image at its
// size and geometry as the models' results are, and the models' inputs are made from it
#define _TRACE_SIZE 2048
static struct { GBytes *rgb; int w, h; _ai_key_t key; } _guide = { .key = { .imgid = NO_IMGID } };

#define _SEG_MODEL "mask-object-sam21-small"
// how far _snap_edges() may move an object's outline, in pixels at
// _TRACE_SIZE: a cell of SAM's 256 decoder grid there is 8
#define _SEG_SNAP 6.0f

// the models run on the CPU: ONNX Runtime's CoreML provider compiles each
// model for the Neural Engine on load, which took minutes for BiRefNet and
// hung for good when two engines loaded at once
static dt_ai_environment_t *_ai_env_new(void)
{
  dt_ai_environment_t *env = dt_ai_env_init(ai_models_dir);
  if(env) dt_ai_env_set_provider(env, DT_AI_PROVIDER_CPU);
  return env;
}
#define _SEG_SIZE 1024

// the input a result was made from is gone once a job for another photo or
// size has replaced it, as when the photo is switched while a model runs
static gboolean _ai_input(const _ai_job_t *job, char **err)
{
  if(job->rgb) return TRUE;
  *err = g_strdup("the photo changed while the model ran");
  return FALSE;
}

static gboolean _seg_ready(const _ai_job_t *job, char **err)
{
  if(!_ai_env) _ai_env = _ai_env_new();
  // the model may have been downloaded since the folder was last looked at
  if(!_seg && _ai_env)
  {
    eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
    dt_ai_env_refresh(_ai_env);
    dt_ai_models_refresh_status();
    _seg = dt_seg_load(_ai_env, _SEG_MODEL);
    eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  }
  if(!_seg)
  {
    *err = g_strdup_printf("cannot load the '%s' model from %s", _SEG_MODEL, ai_models_dir);
    return FALSE;
  }
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  const gboolean held = _key_same(&_seg_key, &job->key);
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  if(held) return TRUE;
  if(!_ai_input(job, err)) return FALSE;
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  _seg_key.imgid = NO_IMGID;
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  dt_seg_reset_encoding(_seg);
  if(!dt_seg_encode_image(_seg, job->rgb, job->w, job->h))
  {
    *err = g_strdup("the model could not encode the image");
    return FALSE;
  }
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  _seg_key = job->key;
  _seg_w = job->w;
  _seg_h = job->h;
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  return TRUE;
}

// a sw x sh grid of values spread over the image, scaled smoothly to w x h
static float *_resample(const float *src, const int sw, const int sh, const int w, const int h)
{
  float *p = g_malloc((size_t)w * h * sizeof(float));
  DT_OMP_FOR()
  for(int j = 0; j < h; j++)
    for(int i = 0; i < w; i++)
    {
      const float gx = (i + 0.5f) * sw / w - 0.5f, gy = (j + 0.5f) * sh / h - 0.5f;
      const int x0 = CLAMP((int)floorf(gx), 0, sw - 1), y0 = CLAMP((int)floorf(gy), 0, sh - 1);
      const int x1 = MIN(x0 + 1, sw - 1), y1 = MIN(y0 + 1, sh - 1);
      const float ax = CLAMP(gx - x0, 0.0f, 1.0f), ay = CLAMP(gy - y0, 0.0f, 1.0f);
      p[(size_t)j * w + i] = (1 - ay) * ((1 - ax) * src[y0 * sw + x0] + ax * src[y0 * sw + x1])
                           + ay * ((1 - ax) * src[y1 * sw + x0] + ax * src[y1 * sw + x1]);
    }
  return p;
}

// the guide's RGB averaged down to fit `size` across, as ai_shown_rgb() would
// have rendered it
static uint8_t *_shrink_rgb(const uint8_t *in, const int W, const int H, const int size, int *w, int *h)
{
  const double scale = fmin(1.0, (double)size / MAX(W, H));
  *w = MAX(1, (int)floor(scale * W));
  *h = MAX(1, (int)floor(scale * H));
  const int ow = *w, oh = *h;
  uint8_t *out = g_malloc((size_t)3 * ow * oh);
  DT_OMP_FOR()
  for(int j = 0; j < oh; j++)
  {
    const int y0 = (int)((double)j * H / oh), y1 = MAX(y0 + 1, (int)((double)(j + 1) * H / oh));
    for(int i = 0; i < ow; i++)
    {
      const int x0 = (int)((double)i * W / ow), x1 = MAX(x0 + 1, (int)((double)(i + 1) * W / ow));
      int s[3] = { 0, 0, 0 };
      for(int y = y0; y < y1; y++)
        for(int x = x0; x < x1; x++)
          for(int c = 0; c < 3; c++) s[c] += in[3 * ((size_t)y * W + x) + c];
      const int n = (y1 - y0) * (x1 - x0);
      for(int c = 0; c < 3; c++) out[3 * ((size_t)j * ow + i) + c] = (s[c] + n / 2) / n;
    }
  }
  return out;
}

// the mean over a (2r+1)^2 window, in place, of the pixels inside the image
static void _box_mean(float *const buf, float *const tmp, const int w, const int h, const int r)
{
  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
  {
    const float *in = buf + (size_t)y * w;
    float *out = tmp + (size_t)y * w;
    double s = 0.0;
    for(int x = 0; x <= MIN(r, w - 1); x++) s += in[x];
    for(int x = 0; x < w; x++)
    {
      out[x] = s / (MIN(w - 1, x + r) - MAX(0, x - r) + 1);
      if(x + r + 1 < w) s += in[x + r + 1];
      if(x - r >= 0) s -= in[x - r];
    }
  }
  DT_OMP_FOR()
  for(int x = 0; x < w; x++)
  {
    double s = 0.0;
    for(int y = 0; y <= MIN(r, h - 1); y++) s += tmp[(size_t)y * w + x];
    for(int y = 0; y < h; y++)
    {
      buf[(size_t)y * w + x] = s / (MIN(h - 1, y + r) - MAX(0, y - r) + 1);
      if(y + r + 1 < h) s += tmp[(size_t)(y + r + 1) * w + x];
      if(y - r >= 0) s -= tmp[(size_t)(y - r) * w + x];
    }
  }
}

// a model's probabilities (w x h, the guide's size) moved onto the photo's
// own edges: a guided filter (He, Sun and Tang) with the photo's luminance
// as the guide, so the 0.5 the outline is traced at falls on an edge. it
// changes only the band where the model is unsure, widened by `radius`:
// elsewhere the model's value stays. darktable's feathering (Edge Aware)
// filters the whole mask instead, which reaches edges far from the
// outline and leaves halos at weak ones
static void _snap_edges(float *p, const int w, const int h, const uint8_t *guide, const float radius)
{
  const int r = MAX(1, (int)lroundf(radius));
  const size_t n = (size_t)w * h;
  float *I = g_malloc(n * sizeof(float)), *mI = g_malloc(n * sizeof(float)), *mp = g_malloc(n * sizeof(float));
  float *mIp = g_malloc(n * sizeof(float)), *mII = g_malloc(n * sizeof(float));
  float *band = g_malloc(n * sizeof(float)), *tmp = g_malloc(n * sizeof(float));
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    I[k] = (0.2126f * guide[3 * k] + 0.7152f * guide[3 * k + 1] + 0.0722f * guide[3 * k + 2]) / 255.0f;
    mI[k] = I[k];
    mp[k] = p[k];
    mIp[k] = I[k] * p[k];
    mII[k] = I[k] * I[k];
    band[k] = p[k] > 0.02f && p[k] < 0.98f;
  }
  _box_mean(mI, tmp, w, h, r);
  _box_mean(mp, tmp, w, h, r);
  _box_mean(mIp, tmp, w, h, r);
  _box_mean(mII, tmp, w, h, r);
  _box_mean(band, tmp, w, h, r);
  // eps sets how strong an edge must be to hold the outline: about 3% of
  // the luminance range, as a standard deviation
  const float eps = 1e-3f;
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    const float a = (mIp[k] - mI[k] * mp[k]) / (mII[k] - mI[k] * mI[k] + eps);
    mIp[k] = a;
    mII[k] = mp[k] - a * mI[k];
  }
  _box_mean(mIp, tmp, w, h, r);
  _box_mean(mII, tmp, w, h, r);
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
    if(band[k] > 0.0f) p[k] = CLAMP(mIp[k] * I[k] + mII[k], 0.0f, 1.0f);
  g_free(I);
  g_free(mI);
  g_free(mp);
  g_free(mIp);
  g_free(mII);
  g_free(band);
  g_free(tmp);
}

// a mask's probabilities (w x h) as the paths _ai_object() replies with. with
// `xf`, each point (0-1 across the mask) goes through it first
static void _paths_json_xf(JsonBuilder *b, const char *member, float *mask, const int mw, const int mh,
                           void (*xf)(float, float, float *, float *))
{
  const size_t len = (size_t)mw * mh;
  // ras2forms traces where the mask is below the threshold, so it gets
  // the mask inverted, as object.c gives it
  for(size_t k = 0; k < len; k++) mask[k] = 1.0f - mask[k];
  GList *signs = NULL;
  // specks under the area potrace's default leaves out at 1024 pixels
  // across, the size the models' outlines were traced at before
  const double across = MAX(mw, mh) / 1024.0;
  GList *forms = ras2forms(mask, mw, mh, NULL, 0.5f, MAX(1, (int)lround(50.0 * across * across)), 1.0, &signs);
  json_builder_set_member_name(b, member);
  json_builder_begin_array(b);
  GList *sg = signs;
  for(GList *l = forms; l; l = g_list_next(l), sg = sg ? g_list_next(sg) : NULL)
  {
    const dt_masks_form_t *f = l->data;
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "hole");
    json_builder_add_boolean_value(b, sg && GPOINTER_TO_INT(sg->data) == '-');
    json_builder_set_member_name(b, "points");
    json_builder_begin_array(b);
    for(const GList *p = f->points; p; p = g_list_next(p))
    {
      const dt_masks_point_path_t *pt = p->data;
      float v[6] = { pt->corner[0] / mw, pt->corner[1] / mh, pt->ctrl1[0] / mw,
                     pt->ctrl1[1] / mh, pt->ctrl2[0] / mw, pt->ctrl2[1] / mh };
      if(xf)
        for(int c = 0; c < 6; c += 2) xf(v[c], v[c + 1], &v[c], &v[c + 1]);
      json_builder_begin_array(b);
      for(int c = 0; c < 6; c++) json_builder_add_double_value(b, v[c]);
      json_builder_end_array(b);
    }
    json_builder_end_array(b);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  g_list_free_full(forms, (GDestroyNotify)dt_masks_free_form);
  g_list_free(signs);
}

static void _paths_json(JsonBuilder *b, const char *member, float *mask, const int mw, const int mh)
{
  _paths_json_xf(b, member, mask, mw, mh, NULL);
}

// a stored mask's outline for the overlay and the panel only, never for
// rendering: `mask` (w x h, 0-1, which this takes over) scaled to at most
// _OUTLINE_SIZE across by averaging, so thin strands the area covers count,
// and traced at 0.5. `mask` is left as it is. `xf` as _paths_json_xf
#define _OUTLINE_SIZE 512
void ai_outline_json(JsonBuilder *b, const char *member, const float *mask, const int w, const int h,
                     void (*xf)(float, float, float *, float *))
{
  const double k = fmin(1.0, (double)_OUTLINE_SIZE / MAX(w, h));
  const int ow = MAX(1, (int)lround(w * k)), oh = MAX(1, (int)lround(h * k));
  float *o = g_malloc0((size_t)ow * oh * sizeof(float));
  float *n = g_malloc0((size_t)ow * oh * sizeof(float));
  for(int y = 0; y < h; y++)
  {
    const int oy = MIN(oh - 1, (int)((y + 0.5) * oh / h));
    for(int x = 0; x < w; x++)
    {
      const int ox = MIN(ow - 1, (int)((x + 0.5) * ow / w));
      o[(size_t)oy * ow + ox] += mask[(size_t)y * w + x];
      n[(size_t)oy * ow + ox] += 1.0f;
    }
  }
  for(size_t q = 0; q < (size_t)ow * oh; q++) o[q] = n[q] > 0.0f ? o[q] / n[q] : 0.0f;
  g_free(n);
  _paths_json_xf(b, member, o, ow, oh, xf);
  g_free(o);
}

// the selection (p >= 0.5) shrunk by `r` pixels, as 0 or 1, in place.
// beyond the image counts as inside, so a sky reaching the frame's edge
// keeps it
static void _inset(float *p, const int w, const int h, const float r)
{
  const int R = (int)ceilf(r);
  GArray *disc = g_array_new(FALSE, FALSE, sizeof(int) * 2);
  for(int dy = -R; dy <= R; dy++)
    for(int dx = -R; dx <= R; dx++)
      if((dx || dy) && dx * dx + dy * dy <= r * r) g_array_append_val(disc, ((int[2]){ dx, dy }));
  const int *d = (const int *)disc->data;
  const int nd = disc->len;
  uint8_t *in = g_malloc((size_t)w * h);
  for(size_t k = 0; k < (size_t)w * h; k++) in[k] = p[k] >= 0.5f;
  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      gboolean keep = in[(size_t)y * w + x];
      for(int k = 0; keep && k < nd; k++)
      {
        const int u = x + d[2 * k], v = y + d[2 * k + 1];
        if(u >= 0 && u < w && v >= 0 && v < h && !in[(size_t)v * w + u]) keep = FALSE;
      }
      p[(size_t)y * w + x] = keep ? 1.0f : 0.0f;
    }
  g_free(in);
  g_array_free(disc, TRUE);
}

static gboolean _backdrop(const _ai_job_t *job, const float *p, JsonBuilder *b);

// where the pixel form's store grid lies in the guide. the main loop's part
// of `pixels`, run in _ai_job(): mirrors dt_masks_pixel_store_size and the
// transform of dt_masks_pixel_store (pixel_mask.c:1339-1414), which read
// darktable.develop, not this engine's develop (session.c, _preview_commit),
// so the same arithmetic runs on _s.dev and the preview pipe `_s.ppipe`
// the guide was rendered by. the store is in input-image space at about the
// guide's density, as darktable stores an object it made; the transform
// takes every centre of it forward to the shown image in one call, as
// liquify maps a point by the extent of all it is given
static void _pixel_map(_ai_job_t *job)
{
  const float wd = job->key.pw, ht = job->key.ph;
  const float iw = _s.ppipe.iwidth, ih = _s.ppipe.iheight;
  // image_storage, not iwidth/iheight, as pixel_mask.c:1355 says: the cap
  const float fw = _s.dev.image_storage.width, fh = _s.dev.image_storage.height;
  if(wd <= 0.0f || ht <= 0.0f || iw <= 0.0f || ih <= 0.0f || job->gw <= 0 || job->gh <= 0) return;
  const float d = fmaxf(job->gw / wd, job->gh / ht);
  const float w = ceilf(d * iw), h = ceilf(d * ih);
  float cap = DT_MASKS_PIXEL_MAX_STORED / fmaxf(w, h);
  if(fw > 0.0f && fh > 0.0f) cap = fminf(cap, fminf(fw / w, fh / h));
  cap = fminf(cap, 1.0f);
  const int tw = MAX(1, (int)(w * cap)), th = MAX(1, (int)(h * cap));
  const size_t n = (size_t)tw * th;
  float *pts = g_try_malloc_n(2 * n, sizeof(float));
  if(!pts) return;
  DT_OMP_FOR(collapse(2))
  for(int y = 0; y < th; y++)
    for(int x = 0; x < tw; x++)
    {
      const size_t k = (size_t)y * tw + x;
      pts[2 * k] = (x + 0.5f) * iw / tw;
      pts[2 * k + 1] = (y + 0.5f) * ih / th;
    }
  if(!dt_dev_distort_transform_plus(&_s.dev, &_s.ppipe, 0, DT_DEV_TRANSFORM_DIR_ALL, pts, n))
  {
    g_free(pts);
    return;
  }
  // the guide's pixel index of a point of the shown image: the pipe puts
  // render pixel j at j / scale, not at (j + 0.5) / scale (interpolation.c:469,
  // 882), which is what dt_masks_pixel_grid_to_preview and the "less half a
  // pixel" of pixel_mask.c:1433-1440 come to for a mask the size of its
  // render: index = point * scale. the guide is the render, and the frame
  // is the shown image of wd x ht (ai_shown_rgb)
  const float scale = fminf(1.0f, (float)_TRACE_SIZE / MAX(job->key.pw, job->key.ph));
  const float kx = scale * job->key.pw / wd, ky = scale * job->key.ph / ht;
  const float mx = job->gw - 1.0f, my = job->gh - 1.0f;
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    const float px = pts[2 * k], py = pts[2 * k + 1];
    // dt_isnan first: a NaN from the transform (ashift.c:1074) passes every
    // range test (pixel_mask.c:1426)
    if(dt_isnan(px) || dt_isnan(py) || px < 0.0f || py < 0.0f || px > wd || py > ht)
      pts[2 * k] = pts[2 * k + 1] = -1.0f;
    else
    {
      pts[2 * k] = CLAMPF(px * kx, 0.0f, mx);
      pts[2 * k + 1] = CLAMPF(py * ky, 0.0f, my);
    }
  }
  job->pmap = pts;
  job->ptw = tw;
  job->pth = th;
}

// the soft mask `p` (the guide's size) stored as a pixel form's entry in the
// photo's sidecar, replied as `pixels` {entry, width, height, bpc, producer},
// with its coarse outline as `paths` for the overlay and panel. 1 when
// stored, 0 when it could not be (the caller traces paths instead, as
// darktable's object tool does, object.c:1612), -1 with *err when the
// photo's drive does not answer (drives.c: a write there would hold dtdata's
// lock, and with it every render of a pixel mask). runs on the AI thread
// with no engine lock held; the write takes session_dtdata_lock, then
// dtdata's own
static int _pixels_json(const _ai_job_t *job, JsonBuilder *b, const float *p, const char *producer, char **err)
{
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(job->imgid, path, sizeof(path), &from_cache);
  if(path[0] && drives_path_held(path))
  {
    *err = g_strdup("the photo's drive is not answering");
    return -1;
  }
  const size_t n = (size_t)job->ptw * job->pth;
  float *buf = dt_alloc_align_float(n);
  if(!buf) return 0;
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    const float x = job->pmap[2 * k], y = job->pmap[2 * k + 1];
    buf[k] = x < 0.0f ? 0.0f : CLIP(dt_masks_pixel_bilinear(p, job->gw, job->gh, x, y));
  }
  dt_dtdata_ref_t ref = { { 0 } };
  char sidecar[PATH_MAX] = { 0 };
  dt_dtdata_path(job->imgid, sidecar, sizeof(sidecar));
  // not while a save compresses history, whose sweep would take an entry
  // written between its keeping the sidecar and the sweep (session.c,
  // _compress_history)
  eng_lock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  const gboolean ok = sidecar[0]
    && dt_dtdata_file_write_gray(sidecar, DT_DTDATA_KIND_MASK, DT_DTDATA_ORIGIN_REGENERABLE, producer,
                                 buf, job->ptw, job->pth, 8, &ref);
  eng_unlock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  dt_free_align(buf);
  if(!ok) return 0;
  json_builder_set_member_name(b, "pixels");
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "entry");
  json_builder_add_string_value(b, ref.entry);
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, ref.width);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, ref.height);
  json_builder_set_member_name(b, "bpc");
  json_builder_add_int_value(b, ref.bpc);
  json_builder_set_member_name(b, "producer");
  json_builder_add_string_value(b, ref.producer);
  json_builder_end_object(b);
  ai_outline_json(b, "paths", p, job->gw, job->gh, NULL);
  return 1;
}

// probabilities at the guide's size, snapped to its edges by `snap`
// pixels at _TRACE_SIZE, then stored as pixels when the request asked for
// them (`producer` names the model; NULL for a depth band, which stays
// paths), else traced into the reply's paths. darktable feathers
// a path outward only, fading linearly (path.c), so a selection the mask
// adds (the request's `inset`, by default) is traced half a default
// feather inside its edge: the mask is about half on there, as a soft
// matte's edge is. traced on the edge, the feather carried the adjustment
// into the background around it; a whole feather inside, the subject's
// own rim, its crest or a beak's edge, was left out. a selection the mask
// takes away, or inverts (Background), is traced on its edge, its feather
// already falling on the side that is selected. a selection over a plain
// backdrop is stored as pixels too, with the backdrop's color beside it
// (masks.c, _object_pixels); its paths serve where pixels cannot be stored
static gboolean _trace_json(const _ai_job_t *job, JsonBuilder *b, float *p, const float snap, const gboolean add,
                            const char *producer, char **err)
{
  if(snap > 0.0f)
    _snap_edges(p, job->gw, job->gh, g_bytes_get_data(job->guide, NULL),
                snap * MAX(job->gw, job->gh) / _TRACE_SIZE);
  const gboolean inset = add && json_object_get_boolean_member_with_default(job->req, "inset", TRUE);
  // with a backdrop's edge outline as well, a whole feather inside, so its
  // feather ends at the edge (_object_shapes)
  const gboolean bd = inset && job->hues && _backdrop(job, p, b);
  if(job->pmap && producer)
  {
    const int r = _pixels_json(job, b, p, producer, err);
    if(r < 0) return FALSE;
    if(r > 0) return TRUE;
  }
  if(inset) _inset(p, job->gw, job->gh, (bd ? 1.0f : 0.5f) * _OBJECT_FEATHER * MIN(job->gw, job->gh));
  _paths_json(b, "paths", p, job->gw, job->gh);
  return TRUE;
}

// the share of a mask's pixels each of two masks covers together: their IoU
static float _mask_iou(const float *a, const float *b, const size_t n)
{
  size_t both = 0, either = 0;
  for(size_t k = 0; k < n; k++)
  {
    const gboolean x = a[k] > 0.5f, y = b[k] > 0.5f;
    both += x && y;
    either += x || y;
  }
  return either ? (float)both / either : 1.0f;
}

typedef struct _candidate_t { float *p; float iou; size_t area; } _candidate_t;

static int _by_area(const void *a, const void *b)
{
  const size_t x = ((const _candidate_t *)a)->area, y = ((const _candidate_t *)b)->area;
  return (x > y) - (x < y);
}

// _ai_object's reply with "candidates": the best mask as "paths" (and its
// pixels), as without, then "candidates" [{ paths, iou, area }] from the
// smallest to the largest, near duplicates (IoU above 0.9 with a kept one)
// and slivers (under 0.2% of the image, or a predicted IoU under half the
// best's) left out, and "chosen", the best one's place among them
static gboolean _ai_candidates(const _ai_job_t *job, JsonBuilder *b, const dt_seg_point_t *sp, const int n,
                               char **err)
{
  int count = 0, mw = 0, mh = 0;
  float iou[DT_SEG_MAX_CANDIDATES] = { 0 };
  float *all = dt_seg_compute_masks(_seg, sp, n, &count, iou, &mw, &mh);
  if(!all || count <= 0)
  {
    g_free(all);
    *err = g_strdup("the model produced no mask");
    return FALSE;
  }
  const size_t gn = (size_t)job->gw * job->gh;
  int best = 0;
  for(int k = 1; k < count; k++) if(iou[k] > iou[best]) best = k;
  _candidate_t c[DT_SEG_MAX_CANDIDATES];
  int kept = 0, chosen = -1;
  float *best_p = NULL;
  for(int k = 0; k < count; k++)
  {
    float *p = _resample(all + (size_t)k * mw * mh, mw, mh, job->gw, job->gh);
    size_t area = 0;
    for(size_t i = 0; i < gn; i++) area += p[i] > 0.5f;
    if(k == best)
    {
      best_p = g_malloc(gn * sizeof(float));
      memcpy(best_p, p, gn * sizeof(float));
    }
    gboolean dup = k != best && (area < gn / 500 || iou[k] < 0.5f * iou[best]);
    for(int j = 0; j < kept && !dup; j++)
      if(_mask_iou(p, c[j].p, gn) > 0.9f)
      {
        // the best one stands for its near duplicates
        if(k == best) { g_free(c[j].p); c[j] = (_candidate_t){ p, iou[k], area }; p = NULL; }
        dup = TRUE;
      }
    if(dup) { g_free(p); continue; }
    c[kept++] = (_candidate_t){ p, iou[k], area };
  }
  g_free(all);
  qsort(c, kept, sizeof(_candidate_t), _by_area);
  for(int j = 0; j < kept; j++)
    if(best_p && _mask_iou(c[j].p, best_p, gn) > 0.9f && chosen < 0) chosen = j;
  gboolean ok = _trace_json(job, b, best_p, _SEG_SNAP, TRUE, _SEG_MODEL, err);
  g_free(best_p);
  // the candidates as outlines only: their pixels are stored for the one chosen, by a request of its own
  _ai_job_t plain = *job;
  plain.pmap = NULL;
  plain.hues = NULL;
  json_builder_set_member_name(b, "candidates");
  json_builder_begin_array(b);
  for(int j = 0; j < kept; j++)
  {
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "iou");
    json_builder_add_double_value(b, c[j].iou);
    json_builder_set_member_name(b, "area");
    json_builder_add_double_value(b, (double)c[j].area / gn);
    if(ok) ok = _trace_json(&plain, b, c[j].p, _SEG_SNAP, TRUE, NULL, err);
    json_builder_end_object(b);
    g_free(c[j].p);
  }
  json_builder_end_array(b);
  json_builder_set_member_name(b, "chosen");
  json_builder_add_int_value(b, MAX(chosen, 0));
  return ok;
}

// select an object: `points` [[x, y, include], ...] and/or `box`
// [x0, y0, x1, y1], in shown-image units. replies with its outline as
// paths, each a list of [x, y, c1x, c1y, c2x, c2y] corners, holes marked
static gboolean _ai_object(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  if(!_seg_ready(job, err)) return FALSE;
  JsonObject *req = job->req;
  JsonArray *pts = json_object_has_member(req, "points") ? json_object_get_array_member(req, "points") : NULL;
  JsonArray *box = json_object_has_member(req, "box") ? json_object_get_array_member(req, "box") : NULL;
  const guint np = pts ? json_array_get_length(pts) : 0;
  dt_seg_point_t *sp = g_new0(dt_seg_point_t, np + 2);
  int n = 0;
  for(guint k = 0; k < np; k++)
  {
    JsonArray *p = json_array_get_array_element(pts, k);
    sp[n].x = json_array_get_double_element(p, 0) * _seg_w;
    sp[n].y = json_array_get_double_element(p, 1) * _seg_h;
    sp[n].label = json_array_get_length(p) > 2 && json_array_get_double_element(p, 2) == 0.0 ? 0 : 1;
    n++;
  }
  if(box && json_array_get_length(box) == 4 && dt_seg_supports_box(_seg))
  {
    sp[n++] = (dt_seg_point_t){ json_array_get_double_element(box, 0) * _seg_w,
                                json_array_get_double_element(box, 1) * _seg_h, 2 };
    sp[n++] = (dt_seg_point_t){ json_array_get_double_element(box, 2) * _seg_w,
                                json_array_get_double_element(box, 3) * _seg_h, 3 };
  }
  if(!n)
  {
    g_free(sp);
    *err = g_strdup("no prompt: give points or a box");
    return FALSE;
  }
  dt_seg_reset_prev_mask(_seg);
  int mw = 0, mh = 0;
  // with "candidates", every mask the model offers for the prompt as well
  // (a part, the object, a larger piece), for Mood's Smaller and Bigger
  if(json_object_get_boolean_member_with_default(req, "candidates", FALSE))
  {
    const gboolean ok = _ai_candidates(job, b, sp, n, err);
    g_free(sp);
    return ok;
  }
  float *mask = dt_seg_compute_mask(_seg, sp, n, &mw, &mh);
  g_free(sp);
  if(!mask)
  {
    *err = g_strdup("the model produced no mask");
    return FALSE;
  }
  float *p = _resample(mask, mw, mh, job->gw, job->gh);
  g_free(mask);
  const gboolean ok = _trace_json(job, b, p, _SEG_SNAP, TRUE, _SEG_MODEL, err);
  g_free(p);
  return ok;
}

// one-click masks (Lightroom's Select Subject and friends): a model that
// labels every pixel, run on the image as shown, its result vectorized
// like an object's. each model sits in the models folder in darktable's
// layout (<id>/config.json, model.onnx)
typedef struct _mask_model_t
{
  const char *id;       // the model's folder and config id
  int size;             // square input, in pixels
  float mean[3], std[3];
  // a scene model's output: `classes` class scores on an out x out grid.
  // without classes, one logit per input pixel
  int classes, out;
  // a depth model's output instead: one relative disparity per input pixel
  gboolean depth;
  // how far _snap_edges() may move the outline, in pixels at _TRACE_SIZE:
  // about the model's output cell there
  float snap;
} _mask_model_t;

#define _IMAGENET { 0.485f, 0.456f, 0.406f }, { 0.229f, 0.224f, 0.225f }
static const _mask_model_t _mask_models[] = {
  // BiRefNet lite: the salient object
  { "mask-subject-birefnet-lite", 1024, _IMAGENET, 0, 0, FALSE, 4.0f },
  // SegFormer B2 on ADE20K: 150 classes at a quarter of its input. it takes
  // any input size; 1024 rather than its 512 halves its cells' size
  { "mask-scene-segformer-b2", 768, _IMAGENET, 150, 192, FALSE, 11.0f },
  // Depth Anything V2 small: relative depth, at a multiple of its 14px patch
  { "mask-depth-da2-small", 518, _IMAGENET, 0, 0, TRUE, 0.0f },
};

// what the client asks for: a model, and for a scene model the ADE20K
// classes that make it up (their numbers from the model's id2label; -1
// ends the list), grouped as Lightroom's Landscape choices are. `invert`
// takes everything else: Background, added to or taken from a mask, where
// a new mask's is the subject's outline inverted
typedef struct _mask_kind_t
{
  const char *kind;
  int model;
  int pick[16];
  gboolean invert;
} _mask_kind_t;

static const _mask_kind_t _mask_kinds[] = {
  { "subject", 0, { -1 } },
  { "background", 0, { -1 }, TRUE },
  { "sky", 1, { 2, -1 } },
  { "people", 1, { 12, -1 } },
  // water, sea, river, lake, waterfall, fountain, swimming pool
  { "water", 1, { 21, 26, 60, 128, 113, 104, 109, -1 } },
  // tree, grass, plant, flower, palm, field
  { "vegetation", 1, { 4, 9, 17, 66, 72, 29, -1 } },
  // mountain, hill
  { "mountains", 1, { 16, 68, -1 } },
  // earth, rock, sand, land, dirt track
  { "ground", 1, { 13, 34, 46, 94, 91, -1 } },
  // wall, building, house, skyscraper, tower, bridge, hovel, column, fence,
  // awning
  { "architecture", 1, { 0, 1, 25, 48, 84, 61, 79, 42, 32, 86, -1 } },
  // floor, road, sidewalk, path, runway, stairs, stairway, step, pier
  { "artificial_ground", 1, { 3, 6, 11, 52, 54, 53, 59, 121, 140, -1 } },
  // Depth Range: a band of the depth map, given with the request
  { "depth", 2, { -1 } },
};

static dt_ai_context_t *_mask_ctx[G_N_ELEMENTS(_mask_models)] = { NULL };
// the last result, per model: per-pixel probabilities on the model's grid
// (each class's softmax share, the one sigmoid, or depth from 0, the
// nearest, to 1, the farthest), and the render's size.
// a run takes seconds on the CPU, and Background after Subject, or Water
// after Sky, asks the same again. it holds for the image at its size, as
// an object's encoding does; color edits do not move it
static struct { float *p; int w, h; _ai_key_t key; } _mask_cache[G_N_ELEMENTS(_mask_models)];

static int _float_cmp(const void *a, const void *b)
{
  const float x = *(const float *)a, y = *(const float *)b;
  return (x > y) - (x < y);
}

// the model's output for the image as shown, rendered about `size` across
// (W x H): C planes of O x O probabilities, 0-1
static float *_mask_probability(const _mask_model_t *mm, dt_ai_context_t *ctx, const uint8_t *rgb,
                                const int W, const int H, char **err)
{
  const int S = mm->size;
  // stretched to the model's square, normalized, planar
  float *in = g_malloc((size_t)3 * S * S * sizeof(float));
  for(int j = 0; j < S; j++)
    for(int i = 0; i < S; i++)
    {
      const float fx = (i + 0.5f) * W / S - 0.5f, fy = (j + 0.5f) * H / S - 0.5f;
      const int x0 = CLAMP((int)floorf(fx), 0, W - 1), y0 = CLAMP((int)floorf(fy), 0, H - 1);
      const int x1 = MIN(x0 + 1, W - 1), y1 = MIN(y0 + 1, H - 1);
      const float ax = CLAMP(fx - x0, 0.0f, 1.0f), ay = CLAMP(fy - y0, 0.0f, 1.0f);
      for(int c = 0; c < 3; c++)
      {
        const float v = (1 - ay) * ((1 - ax) * rgb[3 * (y0 * W + x0) + c] + ax * rgb[3 * (y0 * W + x1) + c])
                      + ay * ((1 - ax) * rgb[3 * (y1 * W + x0) + c] + ax * rgb[3 * (y1 * W + x1) + c]);
        in[(size_t)c * S * S + (size_t)j * S + i] = (v / 255.0f - mm->mean[c]) / mm->std[c];
      }
    }
  const int C = mm->classes ? mm->classes : 1, O = mm->classes ? mm->out : S;
  float *out = g_malloc((size_t)C * O * O * sizeof(float));
  int64_t ishape[4] = { 1, 3, S, S }, oshape[4] = { 1, C, O, O }, dshape[3] = { 1, S, S };
  dt_ai_tensor_t ti = { in, DT_AI_FLOAT, ishape, 4 };
  dt_ai_tensor_t to = mm->depth ? (dt_ai_tensor_t){ out, DT_AI_FLOAT, dshape, 3 }
                                : (dt_ai_tensor_t){ out, DT_AI_FLOAT, oshape, 4 };
  const int rc = dt_ai_run(ctx, &ti, 1, &to, 1);
  g_free(in);
  if(rc)
  {
    g_free(out);
    *err = g_strdup_printf("the '%s' model failed to run", mm->id);
    return NULL;
  }
  const size_t plane = (size_t)O * O;
  if(mm->depth)
  {
    // disparity, larger when nearer, spread over 0-1 between its 1st and
    // 99th percentiles so a stray pixel does not squeeze the range, and
    // flipped so 0 is the nearest
    float *sorted = g_malloc(plane * sizeof(float));
    memcpy(sorted, out, plane * sizeof(float));
    qsort(sorted, plane, sizeof(float), _float_cmp);
    // not "near" and "far": windows.h defines both as empty macros
    const float nearest = sorted[(size_t)(0.99 * (plane - 1))], farthest = sorted[(size_t)(0.01 * (plane - 1))];
    g_free(sorted);
    const float span = fmaxf(nearest - farthest, 1e-6f);
    for(size_t q = 0; q < plane; q++) out[q] = CLAMP((nearest - out[q]) / span, 0.0f, 1.0f);
    return out;
  }
  // a sigmoid of the one logit, or each class's softmax share, in place
  for(size_t q = 0; q < plane; q++)
  {
    if(!mm->classes)
    {
      out[q] = 1.0f / (1.0f + expf(-out[q]));
      continue;
    }
    float top = -INFINITY;
    for(int c = 0; c < C; c++) top = fmaxf(top, out[c * plane + q]);
    float sum = 0.0f;
    for(int c = 0; c < C; c++) sum += out[c * plane + q] = expf(out[c * plane + q] - top);
    for(int c = 0; c < C; c++) out[c * plane + q] /= sum;
  }
  return out;
}

// a kind's probability at w x h, from its model's cached output: the sum
// of its classes per grid cell, scaled up smoothly, as a coarse grid would
// show as steps
static float *_mask_kind_probability(const _mask_kind_t *mk, const int w, const int h)
{
  const _mask_model_t *mm = &_mask_models[mk->model];
  const float *out = _mask_cache[mk->model].p;
  const int O = mm->classes ? mm->out : mm->size;
  const size_t plane = (size_t)O * O;
  float *grid = g_malloc0(plane * sizeof(float));
  if(!mm->classes)
    memcpy(grid, out, plane * sizeof(float));
  else
    for(int k = 0; k < 16 && mk->pick[k] >= 0; k++)
      for(size_t q = 0; q < plane; q++) grid[q] += out[mk->pick[k] * plane + q];
  float *p = _resample(grid, O, O, w, h);
  g_free(grid);
  for(size_t q = 0; q < (size_t)w * h; q++) p[q] = MIN(1.0f, p[q]);
  return p;
}

// the job's kind, its model's output for the image as shown cached
static const _mask_kind_t *_mask_run(const _ai_job_t *job, char **err)
{
  const _mask_kind_t *mk = &_mask_kinds[job->kind];
  const int k = mk->model;
  const _mask_model_t *mm = &_mask_models[k];
  if(!_ai_env) _ai_env = _ai_env_new();
  if(!_mask_ctx[k] && _ai_env)
  {
    eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
    dt_ai_env_refresh(_ai_env);
    _mask_ctx[k] = dt_ai_load_model(_ai_env, mm->id, NULL, DT_AI_PROVIDER_CPU);
    eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  }
  if(!_mask_ctx[k])
  {
    *err = g_strdup_printf("cannot load the '%s' model from %s", mm->id, ai_models_dir);
    return NULL;
  }
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  const gboolean held = _mask_cache[k].p && _key_same(&_mask_cache[k].key, &job->key);
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  if(!held)
  {
    if(!_ai_input(job, err)) return NULL;
    float *p = _mask_probability(mm, _mask_ctx[k], job->rgb, job->w, job->h, err);
    if(!p) return NULL;
    // only this thread reads the probabilities: the main loop looks at the
    // rest
    eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
    g_free(_mask_cache[k].p);
    _mask_cache[k].p = p;
    _mask_cache[k].w = job->w;
    _mask_cache[k].h = job->h;
    _mask_cache[k].key = job->key;
    eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
    // the model goes as soon as it has run: ONNX Runtime's CPU arena keeps
    // a run's peak until the session goes, about 6.5 GB after BiRefNet on
    // any photo, which held for _AI_IDLE_US took a paste or an 11 GB
    // computer into swap and the OOM killer. its result stays above, and
    // loading it again costs little beside a run
    eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
    dt_ai_unload_model(_mask_ctx[k]);
    _mask_ctx[k] = NULL;
    eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  }
  return mk;
}

// face masks (facemask.c): YuNet and the face-parsing model, one folder,
// fetched together (ai_cmds.rs, EXTRA_MODELS). the faces found on the guide,
// and each face's parsing once it is needed, are kept for the image at its
// size as the other models' results are: a click on another face, or other
// parts, asks no model again. the AI thread alone reads the faces and
// probabilities; the main loop looks at the key, under _ai_cache_lock
#define _FACE_MODEL "mask-face-parsing"
#define _FACE_MAX 32
// a face whose box is smaller on the guide has too few pixels for its parts
#define _FACE_MIN_PX 24.0f
#define _FACE_SNAP 2.0f
static struct
{
  facemask_face_t faces[_FACE_MAX];
  uint8_t *probs[_FACE_MAX];  // FACEMASK_CLASSES planes of FACEMASK_SIZE^2, once parsed
  int n;
  _ai_key_t key;
  // the guide the faces were found on, which another kind's miss renders anew
  GBytes *guide;
} _face_cache = { .key = { .imgid = NO_IMGID } };

static dt_ai_context_t *_face_load(const char *file, char **err)
{
  if(!_ai_env) _ai_env = _ai_env_new();
  dt_ai_context_t *ctx = NULL;
  if(_ai_env)
  {
    eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
    dt_ai_env_refresh(_ai_env);
    ctx = dt_ai_load_model(_ai_env, _FACE_MODEL, file, DT_AI_PROVIDER_CPU);
    eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  }
  if(!ctx) *err = g_strdup_printf("cannot load the '%s' model from %s", _FACE_MODEL, ai_models_dir);
  return ctx;
}

// as _mask_run's models: let go as soon as they have run
static void _face_unload(dt_ai_context_t *ctx)
{
  if(!ctx) return;
  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  dt_ai_unload_model(ctx);
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
}

// the faces on the job's guide, into _face_cache unless it holds them
static gboolean _face_find(const _ai_job_t *job, char **err)
{
  const uint8_t *guide = g_bytes_get_data(job->guide, NULL);
  const int gw = job->gw, gh = job->gh;
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  const gboolean held = _key_same(&_face_cache.key, &job->key) && _face_cache.guide == job->guide;
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  if(held) return TRUE;
  dt_ai_context_t *det = _face_load("yunet.onnx", err);
  if(!det) return FALSE;
  facemask_face_t faces[_FACE_MAX];
  const int n = facemask_detect(det, guide, gw, gh, faces, _FACE_MAX, err);
  _face_unload(det);
  if(n < 0) return FALSE;
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  for(int k = 0; k < _FACE_MAX; k++) g_clear_pointer(&_face_cache.probs[k], g_free);
  memcpy(_face_cache.faces, faces, n * sizeof(facemask_face_t));
  _face_cache.n = n;
  _face_cache.key = job->key;
  if(_face_cache.guide) g_bytes_unref(_face_cache.guide);
  _face_cache.guide = g_bytes_ref(job->guide);
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  return TRUE;
}

// the request's `find`: `faces` [[x, y, w, h], ...] (shown-image units), the
// boxes of the faces big enough to mask, for the page to outline. fails with
// _ai_face's codes when there are none
static gboolean _ai_face_find(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  if(!_face_find(job, err)) return FALSE;
  int big = 0;
  for(int k = 0; k < _face_cache.n; k++) big += _face_cache.faces[k].w >= _FACE_MIN_PX;
  if(!big)
  {
    *err = g_strdup(_face_cache.n ? "face-too-small" : "no-face");
    return FALSE;
  }
  json_builder_set_member_name(b, "faces");
  json_builder_begin_array(b);
  for(int k = 0; k < _face_cache.n; k++)
  {
    const facemask_face_t *f = _face_cache.faces + k;
    if(f->w < _FACE_MIN_PX) continue;
    json_builder_begin_array(b);
    json_builder_add_double_value(b, f->x / job->gw);
    json_builder_add_double_value(b, f->y / job->gh);
    json_builder_add_double_value(b, f->w / job->gw);
    json_builder_add_double_value(b, f->h / job->gh);
    json_builder_end_array(b);
  }
  json_builder_end_array(b);
  return TRUE;
}

// `parts` (facemask_classes' names) of every face big enough, or of the
// faces `points` [[x, y, ...], ...] (shown-image units) were clicked on,
// as one mask. the errors the page translates: "no-face" when the photo
// has none, "face-too-small" when those it has are too small, and
// "no-face-here" when no click was on one
static gboolean _ai_face(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  JsonArray *parts = json_object_has_member(job->req, "parts") ? json_object_get_array_member(job->req, "parts") : NULL;
  uint32_t classes = 0;
  for(guint k = 0; parts && k < json_array_get_length(parts); k++)
    classes |= facemask_classes(json_array_get_string_element(parts, k));
  if(!classes)
  {
    *err = g_strdup("no face parts given");
    return FALSE;
  }
  const uint8_t *guide = g_bytes_get_data(job->guide, NULL);
  const int gw = job->gw, gh = job->gh;
  if(!_face_find(job, err)) return FALSE;
  const int n = _face_cache.n;
  const facemask_face_t *faces = _face_cache.faces;
  gboolean want[_FACE_MAX] = { FALSE };
  int wanted = 0, small = 0;
  JsonArray *pts = json_object_has_member(job->req, "points") ? json_object_get_array_member(job->req, "points") : NULL;
  const guint np = pts ? json_array_get_length(pts) : 0;
  for(guint q = 0; q < np; q++)
  {
    JsonArray *pt = json_array_get_array_element(pts, q);
    if(!pt || json_array_get_length(pt) < 2) continue;
    const int k = facemask_pick(faces, n, json_array_get_double_element(pt, 0) * gw,
                                json_array_get_double_element(pt, 1) * gh);
    if(k < 0) continue;
    if(faces[k].w < _FACE_MIN_PX) small++;
    else want[k] = TRUE;
  }
  for(int k = 0; k < n && !np; k++)
  {
    if(faces[k].w < _FACE_MIN_PX) small++;
    else want[k] = TRUE;
  }
  for(int k = 0; k < n; k++) wanted += want[k];
  if(!wanted)
  {
    *err = g_strdup(small ? "face-too-small" : np && n ? "no-face-here" : "no-face");
    return FALSE;
  }
  dt_ai_context_t *parser = NULL;
  for(int k = 0; k < n; k++)
  {
    if(!want[k] || _face_cache.probs[k]) continue;
    if(!parser && !(parser = _face_load("model.onnx", err))) return FALSE;
    if(!(_face_cache.probs[k] = facemask_parse(parser, guide, gw, gh, faces + k, err)))
    {
      _face_unload(parser);
      return FALSE;
    }
  }
  _face_unload(parser);
  float *p = g_try_malloc0((size_t)gw * gh * sizeof(float));
  if(!p)
  {
    *err = g_strdup("not enough memory for the face mask");
    return FALSE;
  }
  for(int k = 0; k < n; k++)
    if(want[k]) facemask_paint(p, gw, gh, _face_cache.probs[k], faces + k, classes);
  const gboolean ok = _trace_json(job, b, p, _FACE_SNAP, TRUE, _FACE_MODEL, err);
  g_free(p);
  return ok;
}

// `range` [near, far] picks a band of a depth kind, 0-1 from the nearest
static gboolean _ai_mask(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  const _mask_kind_t *mk = _mask_run(job, err);
  if(!mk) return FALSE;
  JsonArray *range = json_object_has_member(job->req, "range") ? json_object_get_array_member(job->req, "range") : NULL;
  const _mask_model_t *mm = &_mask_models[mk->model];
  const int w = job->gw, h = job->gh;
  float *p = _mask_kind_probability(mk, w, h);
  if(mk->invert)
    for(size_t q = 0; q < (size_t)w * h; q++) p[q] = 1.0f - p[q];
  if(mm->depth)
  {
    // in the band or not, as a ramp steep enough to trace sharply, and
    // open at either end the band reaches
    const float lo = range && json_array_get_length(range) == 2 ? json_array_get_double_element(range, 0) : 0.0f;
    const float hi = range && json_array_get_length(range) == 2 ? json_array_get_double_element(range, 1) : 1.0f;
    const float l = lo <= 0.0f ? -1.0f : lo, r = hi >= 1.0f ? 2.0f : hi;
    for(size_t q = 0; q < (size_t)w * h; q++)
      p[q] = CLAMP(0.5f + 50.0f * fminf(p[q] - l, r - p[q]), 0.0f, 1.0f);
  }
  // a Depth Range keeps its band's own feather, and its edge
  const gboolean ok = _trace_json(job, b, p, mm->snap, !mm->depth, mm->depth ? NULL : mm->id, err);
  g_free(p);
  return ok;
}

// the depth map, about `size` across, as 0 (nearest) to 255 by rows: for
// the client to preview a band and pick a depth without a round trip
static gboolean _ai_depth(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  const _mask_kind_t *mk = _mask_run(job, err);
  if(!mk) return FALSE;
  const int size = json_object_get_int_member_with_default(job->req, "size", 256);
  const int W = _mask_cache[mk->model].w, H = _mask_cache[mk->model].h;
  const double scale = fmin(1.0, (double)size / MAX(W, H));
  const int w = MAX(1, (int)round(W * scale)), h = MAX(1, (int)round(H * scale));
  float *p = _mask_kind_probability(mk, w, h);
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, h);
  json_builder_set_member_name(b, "data");
  json_builder_begin_array(b);
  for(size_t q = 0; q < (size_t)w * h; q++) json_builder_add_int_value(b, lroundf(255.0f * p[q]));
  json_builder_end_array(b);
  g_free(p);
  return TRUE;
}

static void _ai_job_free(_ai_job_t *job)
{
  json_object_unref(job->req);
  g_free(job->pmap);
  g_free(job->rgb);
  g_free(job->hues);
  if(job->guide) g_bytes_unref(job->guide);
  g_free(job);
}

// the main loop's part of an AI selection: what the model needs of the
// open photo, which is its render when the model's last result does not
// hold for it
static float *_hue_map(const int w, const int h, char **err);

static _ai_job_t *_ai_job(JsonObject *req, char **err)
{
  const char *cmd = json_object_get_string_member_with_default(req, "cmd", "");
  int kind = -1;
  const gboolean face = !g_strcmp0(cmd, "ai_mask")
                        && !g_strcmp0(json_object_get_string_member_with_default(req, "kind", NULL), "face");
  if(g_strcmp0(cmd, "ai_object") && !face)
  {
    const char *name = !g_strcmp0(cmd, "ai_depth") ? "depth" : json_object_get_string_member_with_default(req, "kind", NULL);
    for(int i = 0; i < (int)G_N_ELEMENTS(_mask_kinds); i++)
      if(!g_strcmp0(_mask_kinds[i].kind, name)) kind = i;
    if(kind < 0)
    {
      *err = g_strdup_printf("no model for '%s'", name ? name : "(none)");
      return NULL;
    }
  }
  if(!ai_models_dir)
  {
    *err = g_strdup("no models folder given (--models)");
    return NULL;
  }
  if(!session_ppipe_ready(err)) return NULL;
  _ai_job_t *job = g_new0(_ai_job_t, 1);
  job->req = json_object_ref(req);
  job->kind = kind;
  job->face = face;
  job->map = !g_strcmp0(cmd, "ai_depth");
  job->tag_req = json_object_get_int_member_with_default(req, "tag", 0) != 0;
  job->imgid = _s.imgid;
  dt_dev_pixelpipe_get_dimensions(&_s.ppipe, &_s.dev, _s.ppipe.iwidth, _s.ppipe.iheight, &job->key.pw, &job->key.ph);
  job->key.imgid = _s.imgid;
  job->key.geometry = dt_dev_hash_distort_plus(&_s.dev, &_s.ppipe, 0, DT_DEV_TRANSFORM_DIR_ALL);
  const int model = kind < 0 ? -1 : _mask_kinds[kind].model;
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  _ai_used = g_get_monotonic_time();
  // a face needs the guide only: it is detected on it and cropped from it
  const gboolean held = face
    ? _key_same(&_face_cache.key, &job->key) && _face_cache.guide && _face_cache.guide == _guide.rgb
    : model < 0
    ? _key_same(&_seg_key, &job->key)
    : _mask_cache[model].p && _key_same(&_mask_cache[model].key, &job->key);
  const gboolean guide_held = _guide.rgb && _key_same(&_guide.key, &job->key);
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  // a model that runs again sees the photo as it is now, as before the guide
  if(!held || !guide_held)
  {
    int gw = 0, gh = 0;
    uint8_t *rgb = ai_shown_rgb(_TRACE_SIZE, TRUE, &gw, &gh, err);
    if(!rgb)
    {
      _ai_job_free(job);
      return NULL;
    }
    eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
    if(_guide.rgb) g_bytes_unref(_guide.rgb);
    _guide.rgb = g_bytes_new_take(rgb, (size_t)3 * gw * gh);
    _guide.w = gw;
    _guide.h = gh;
    _guide.key = job->key;
    eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  }
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  job->guide = g_bytes_ref(_guide.rgb);
  job->gw = _guide.w;
  job->gh = _guide.h;
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  if(json_object_get_boolean_member_with_default(req, "backdrop", FALSE) && !job->map)
  {
    // without the map, the selection is made as it would be without asking
    char *e = NULL;
    job->hw = MAX(1, job->gw / 2);
    job->hh = MAX(1, job->gh / 2);
    job->hues = _hue_map(job->hw, job->hh, &e);
    g_free(e);
  }
  // `pixels` only for a tagged request, which runs on the AI thread: the
  // write is file work, which the main loop does not do. dt_dtdata_enabled()
  // is not asked: main() sets write_sidecar_files to "never" because the
  // engine writes the XMP itself, which would turn the sidecar off for good
  // (dt_dtdata_write_gray refuses then), and the engine always writes its
  // sidecars; _pixels_json writes through dt_dtdata_file_write_gray, which
  // does not ask either
  if(json_object_get_boolean_member_with_default(req, "pixels", FALSE) && job->tag_req && !job->map
     && (kind < 0 || !_mask_models[model].depth))
    _pixel_map(job);
  if(!held && !face)
    job->rgb = _shrink_rgb(g_bytes_get_data(job->guide, NULL), job->gw, job->gh,
                           model < 0 ? _SEG_SIZE : _mask_models[model].size, &job->w, &job->h);
  return job;
}

static gboolean _ai_do(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  if(job->face)
    return json_object_get_boolean_member_with_default(job->req, "find", FALSE) ? _ai_face_find(job, b, err)
                                                                                 : _ai_face(job, b, err);
  return job->kind < 0 ? _ai_object(job, b, err) : job->map ? _ai_depth(job, b, err) : _ai_mask(job, b, err);
}

// a tagged AI selection runs here once the main loop has rendered what it
// needs, so the photo is edited while the model takes its seconds. one
// thread, in order: an object's click needs the encoding the request
// before it made
GThreadPool *ai_pool = NULL;
static GMutex _ai_pool_lock;

// Select Object's model is let go once none has been asked for in this
// long (the mask models go after each run, _mask_run). ONNX Runtime keeps
// a session's peak working memory in its arena until the session goes:
// after Select Subject, about 14 GB of a 24 GB Mac, which darktable gives
// no option to turn off. loading them again costs little beside a run
// (BiRefNet's is within a run's own variation), and their last results
// stay, so the same photo needs no model at all
#define _AI_IDLE_US (30 * G_USEC_PER_SEC)
// test only (IMMAGE_TEST_AI_IDLE_MS): a shorter _AI_IDLE_US
gint64 ai_idle_us(void)
{
  static gsize once = 0;
  static gint64 us = _AI_IDLE_US;
  if(g_once_init_enter(&once))
  {
    const char *ms = g_getenv("IMMAGE_TEST_AI_IDLE_MS");
    if(ms) us = g_ascii_strtoll(ms, NULL, 10) * 1000;
    g_once_init_leave(&once, 1);
  }
  return us;
}

// set on a thread whose pipes must see the photo without its denoise plane
static GPrivate _planes_off;

typedef struct
{
  void (*run)(gpointer);
  gpointer data;
  // what the caller has set for itself alone
  gboolean planes_off, removals_off;
#if defined(__APPLE__)
  qos_class_t qos;
#elif defined(_WIN32)
  int priority;
#endif
} _own_t;

static gpointer _own_run(gpointer data)
{
  _own_t *own = data;
  // Linux threads inherit nice
#if defined(__APPLE__)
  if(own->qos != QOS_CLASS_UNSPECIFIED) pthread_set_qos_class_self_np(own->qos, 0);
#elif defined(_WIN32)
  SetThreadPriority(GetCurrentThread(), own->priority);
#endif
  g_private_set(&_planes_off, GINT_TO_POINTER(own->planes_off));
  removals_hide(own->removals_off);
  own->run(own->data);
  return NULL;
}

// on CPUs with SME (Apple M4), ONNX Runtime 1.24 keeps a table of pointers for
// every convolution of every input, in thread_local storage that only the
// thread's end frees (mlas/lib/kleidiai/convolve_kleidiai.cpp, lhs_ptrs_cache):
// 3.5 GB after one denoise of a 20 MP raw, with the model long gone
void engine_on_own_thread(void (*run)(gpointer), gpointer data)
{
  _own_t own = { .run = run, .data = data, .planes_off = GPOINTER_TO_INT(g_private_get(&_planes_off)),
                 .removals_off = removals_hidden() };
#if defined(__APPLE__)
  if(pthread_get_qos_class_np(pthread_self(), &own.qos, NULL)) own.qos = QOS_CLASS_UNSPECIFIED;
#elif defined(_WIN32)
  own.priority = GetThreadPriority(GetCurrentThread());
#endif
  GThread *thread = g_thread_try_new("ai model", _own_run, &own, NULL);
  if(thread) g_thread_join(thread);
  else run(data);
}

typedef struct
{
  dt_ai_context_t *ctx;
  dt_ai_tensor_t *in, *out;
  int nin, nout, rc;
} _own_model_t;

static void _own_model(gpointer data)
{
  _own_model_t *m = data;
  m->rc = dt_ai_run(m->ctx, m->in, m->nin, m->out, m->nout);
}

int engine_ai_run(dt_ai_context_t *ctx, dt_ai_tensor_t *in, const int nin, dt_ai_tensor_t *out, const int nout)
{
  _own_model_t m = { .ctx = ctx, .in = in, .out = out, .nin = nin, .nout = nout, .rc = -1 };
  engine_on_own_thread(_own_model, &m);
  return m.rc;
}

// how many runs one thread takes in engine_ai_run_kept, and how long it waits
// for the next: the runs share the weights packed for the thread, and the
// tables of a few small inputs are little
#define _KEPT_RUNS 8
#define _KEPT_WAIT_US (2 * G_USEC_PER_SEC)

static gpointer _kept_run(gpointer data)
{
  engine_ai_kept_t *kept = data;
  g_mutex_lock(&kept->lock);
  for(int n = 0; n < _KEPT_RUNS; n++)
  {
    const gint64 until = g_get_monotonic_time() + _KEPT_WAIT_US;
    while(!kept->ask && g_cond_wait_until(&kept->asked, &kept->lock, until)) {}
    _own_model_t *m = kept->ask;
    if(!m) break;
    kept->ask = NULL;
    g_mutex_unlock(&kept->lock);
    _own_model(m);
    g_mutex_lock(&kept->lock);
    kept->done = TRUE;
    g_cond_signal(&kept->answered);
  }
  // under the lock since the last look at `ask`: the next run starts a thread
  kept->alive = FALSE;
  g_mutex_unlock(&kept->lock);
  return NULL;
}

int engine_ai_run_kept(engine_ai_kept_t *kept, dt_ai_context_t *ctx, dt_ai_tensor_t *in, const int nin,
                       dt_ai_tensor_t *out, const int nout)
{
  _own_model_t m = { .ctx = ctx, .in = in, .out = out, .nin = nin, .nout = nout, .rc = -1 };
  g_mutex_lock(&kept->lock);
  if(!kept->alive)
  {
    GThread *thread = g_thread_try_new("ai model", _kept_run, kept, NULL);
    if(thread) g_thread_unref(thread);
    kept->alive = thread != NULL;
  }
  if(!kept->alive)
  {
    g_mutex_unlock(&kept->lock);
    _own_model(&m);
    return m.rc;
  }
  kept->done = FALSE;
  kept->ask = &m;
  g_cond_signal(&kept->asked);
  while(!kept->done) g_cond_wait(&kept->answered, &kept->lock);
  g_mutex_unlock(&kept->lock);
  return m.rc;
}

static _ai_job_t _ai_release_job;
static gint _ai_release_queued = 0;

// on the AI thread, between selections. SAM's encoding goes with it, so a
// click after this renders the photo for it again (_ai_job)
static void _ai_release(void)
{
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  const gboolean idle = _ai_used != _ai_released && g_get_monotonic_time() - _ai_used >= ai_idle_us();
  if(idle)
  {
    _ai_released = _ai_used;
    _seg_key.imgid = NO_IMGID;
    _face_cache.key.imgid = NO_IMGID;
    g_clear_pointer(&_face_cache.guide, g_bytes_unref);
  }
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  if(!idle) return;
  // the faces' parsings, up to _FACE_MAX of them, go too: only this thread
  // reads them, and the key above no longer names them
  for(int k = 0; k < _FACE_MAX; k++) g_clear_pointer(&_face_cache.probs[k], g_free);
  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(_seg) dt_seg_free(_seg);
  _seg = NULL;
  for(size_t k = 0; k < G_N_ELEMENTS(_mask_ctx); k++)
  {
    if(_mask_ctx[k]) dt_ai_unload_model(_mask_ctx[k]);
    _mask_ctx[k] = NULL;
  }
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
}

// queues _ai_release() once the models have been idle long enough,
// until the engine stops
gpointer ai_idle_watch(gpointer data)
{
  for(;;)
  {
    g_usleep(5 * G_USEC_PER_SEC);
    eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
    const gboolean due = _ai_used != _ai_released && g_get_monotonic_time() - _ai_used >= ai_idle_us();
    eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
    eng_lock(&_ai_pool_lock, ENG_LOCK_POOL);
    const gboolean running = ai_pool != NULL;
    if(running && due && g_atomic_int_compare_and_exchange(&_ai_release_queued, 0, 1))
      g_thread_pool_push(ai_pool, &_ai_release_job, NULL);
    eng_unlock(&_ai_pool_lock, ENG_LOCK_POOL);
    if(!running) return NULL;
  }
}

// a selection without a tag: where the AI thread leaves its answer for the main
// loop, which waits for it (ai_select). `lock` is taken alone
struct _ai_wait_t
{
  GMutex lock;
  GCond cond;
  gboolean done, ok;
  JsonBuilder *b;
  char **err;
};

typedef struct
{
  const _ai_job_t *job;
  JsonBuilder *b;
  char **err;
  gboolean ok;
} _ai_own_t;

static void _ai_own(gpointer data)
{
  _ai_own_t *own = data;
  own->ok = _ai_do(own->job, own->b, own->err);
}

static gboolean _ai_do_own(const _ai_job_t *job, JsonBuilder *b, char **err)
{
  _ai_own_t own = { .job = job, .b = b, .err = err };
  engine_on_own_thread(_ai_own, &own);
  return own.ok;
}

void ai_run(gpointer data, gpointer user_data)
{
  if(data == &_ai_release_job)
  {
    g_atomic_int_set(&_ai_release_queued, 0);
    _ai_release();
    return;
  }
  _ai_job_t *job = data;
  if(job->sweep)
  {
    // the entries no saved history row references go; queued after the
    // photo's stores, which this one thread runs in order. skipped on a
    // drive that is held, whose sidecar this would wait on with dtdata's
    // lock, and so every render of a pixel mask
    library_dtdata_sweep(job->imgid);
    g_free(job);
    return;
  }
  if(job->wait)
  {
    _ai_wait_t *wait = job->wait;
    const gboolean ok = _ai_do_own(job, wait->b, wait->err);
    _ai_job_free(job);
    g_mutex_lock(&wait->lock);
    wait->ok = ok;
    wait->done = TRUE;
    g_cond_signal(&wait->cond);
    g_mutex_unlock(&wait->lock);
    return;
  }
  FILE *out = user_data;
  char *err = NULL;
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, job->tag);
  const gboolean ok = _ai_do_own(job, b, &err);
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, ok);
  if(!ok)
  {
    json_builder_set_member_name(b, "error");
    json_builder_add_string_value(b, err ? err : "AI selection failed");
  }
  json_builder_end_object(b);
  _ai_job_free(job);
  engine_reply(out, b);
  g_object_unref(b);
  g_free(err);
}

// the dtdata_sweep command: the photo's sidecar entries its saved history no
// longer references are dropped, on the AI thread (file work), in order after
// any store already queued, so a dropped reply's entry is swept too. the page
// asks only once it has discarded the undo steps that could name an older
// entry (a photo switch, compress history), never on a save: an autosave
// would sweep an entry Undo restores, or one whose masks_mask has not arrived.
// a photo that is open is passed over for the same reason, and is swept when
// it is left
void ai_sweep(const dt_imgid_t imgid)
{
  if(!dt_is_valid_imgid(imgid)) return;
  _ai_job_t *job = g_new0(_ai_job_t, 1);
  job->sweep = TRUE;
  job->imgid = imgid;
  eng_lock(&_ai_pool_lock, ENG_LOCK_POOL);
  const gboolean queued = ai_pool != NULL;
  if(queued) g_thread_pool_push(ai_pool, job, NULL);
  eng_unlock(&_ai_pool_lock, ENG_LOCK_POOL);
  if(!queued) g_free(job);
}

// before darktable's caches go: the selections asked for finish
void ai_wait(void)
{
  eng_lock(&_ai_pool_lock, ENG_LOCK_POOL);
  GThreadPool *pool = ai_pool;
  ai_pool = NULL;
  eng_unlock(&_ai_pool_lock, ENG_LOCK_POOL);
  if(pool) g_thread_pool_free(pool, FALSE, TRUE);
}

// ai_object, ai_mask or ai_depth. with a `tag`, the model runs on the AI
// thread and this replies at once; the selection's reply then comes with
// the tag. without one the model runs there too, and this waits for it: the
// AI thread alone uses and frees the models, so _ai_release cannot free one
// that is running. it never waits on the main loop, which holds no engine
// lock here
gboolean ai_select(JsonObject *req, JsonBuilder *b, char **err)
{
  _ai_job_t *job = _ai_job(req, err);
  if(!job) return FALSE;
  job->tag = json_object_get_int_member_with_default(req, "tag", 0);
  // its cache is the AI thread's alone, unlocked, and freed there when idle
  if(!job->tag && job->face)
  {
    _ai_job_free(job);
    *err = g_strdup("a face mask needs a tag");
    return FALSE;
  }
  _ai_wait_t wait = { .b = b, .err = err };
  const gboolean waits = !job->tag;
  if(waits)
  {
    g_mutex_init(&wait.lock);
    g_cond_init(&wait.cond);
    job->wait = &wait;
  }
  eng_lock(&_ai_pool_lock, ENG_LOCK_POOL);
  const gboolean queued = ai_pool != NULL;
  if(queued) g_thread_pool_push(ai_pool, job, NULL);
  eng_unlock(&_ai_pool_lock, ENG_LOCK_POOL);
  if(!queued)
  {
    _ai_job_free(job);
    *err = g_strdup("the engine is stopping");
  }
  if(waits)
  {
    g_mutex_lock(&wait.lock);
    while(queued && !wait.done) g_cond_wait(&wait.cond, &wait.lock);
    g_mutex_unlock(&wait.lock);
    g_mutex_clear(&wait.lock);
    g_cond_clear(&wait.cond);
    return wait.ok;
  }
  return queued;
}

// ------------------------------------------------------------- AI denoise
// Lightroom's Denoise as darktable's neural restore does its raw denoise
// (src/libs/neural_restore.c, _process_raw_denoise_one): the model runs
// over the raw, the result is a new DNG beside it, and that DNG is a photo
// of its own, here starting with the raw's edit. the lib's functions are
// static, so the job is repeated here on the same public calls
#define _DENOISE_MODEL "rawdenoise-nind"
// darktable's RGB model, for the planes of photos that are not raws
#define _RGB_MODEL "denoise-nind"

static struct
{
  dt_restore_env_t *env;
  dt_restore_context_t *ctx;
  dt_restore_sensor_class_t cls;
  // the open raw for previews, kept while it stays open as moving the
  // preview reads it again: the mosaic as floats (Bayer), or darktable's
  // demosaic of it (linear, dt_free_align)
  dt_imgid_t imgid;
  gboolean linear;
  float *full;
  int fw, fh;
} _dn = { .cls = DT_RESTORE_SENSOR_CLASS_UNSUPPORTED, .imgid = NO_IMGID };

// set while a denoise runs on its thread (ai_denoise_run), or from the hold
// of an enhance_apply job that denoises until that job ends: the holder has
// the model's context to itself, so neither a preview nor another denoise may
// load or use it. only the main loop sets it, as a preview there uses the
// context without a lock. NULL is free; it names the holder, so that one
// job's cleanup cannot drop another's claim
static gpointer _dn_busy = NULL;
// set as each use of a denoise model starts and, before _dn_busy is dropped,
// as it ends, for ai_denoise_idle_release
static gint _dn_fresh = 0;
#define _DN_THREAD GSIZE_TO_POINTER(1)
#define _DN_JOB(job) GSIZE_TO_POINTER((gsize)(job) + 2)

gboolean ai_denoise_claim(const gint64 job)
{
  return g_atomic_pointer_compare_and_exchange(&_dn_busy, NULL, _DN_JOB(job));
}

gboolean ai_denoise_held(const gint64 job)
{
  return g_atomic_pointer_get(&_dn_busy) == _DN_JOB(job);
}

void ai_denoise_release(const gint64 job)
{
  if(!ai_denoise_held(job)) return;
  g_atomic_int_set(&_dn_fresh, 1);
  g_atomic_pointer_compare_and_exchange(&_dn_busy, _DN_JOB(job), NULL);
}

void ai_denoise_release_jobs(void)
{
  if(g_atomic_pointer_get(&_dn_busy) != _DN_THREAD) g_atomic_pointer_set(&_dn_busy, NULL);
}

static void _planes_forget(const dt_imgid_t imgid);
static gint _plane_running, _plane_cancel, _plane_done;
static void _preview_forget(void);

// why a denoise cannot start: another holds the model (_dn_busy)
char *ai_denoise_busy_error(void)
{
  return g_strdup(g_atomic_int_get(&_plane_running) ? "AI Denoise is still preparing a photo"
                                                    : "AI Denoise is still writing a DNG");
}

// the models' results for a photo whose file changed. only the image ids
// go: the AI thread reads its results without the lock (_mask_cache[].p),
// and replaces them, under it, on its next run
void ai_forget_image(const dt_imgid_t imgid)
{
  eng_lock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  if(_seg_key.imgid == imgid) _seg_key.imgid = NO_IMGID;
  for(size_t k = 0; k < G_N_ELEMENTS(_mask_cache); k++)
    if(_mask_cache[k].key.imgid == imgid) _mask_cache[k].key.imgid = NO_IMGID;
  if(_guide.key.imgid == imgid) _guide.key.imgid = NO_IMGID;
  if(_face_cache.key.imgid == imgid) _face_cache.key.imgid = NO_IMGID;
  eng_unlock(&_ai_cache_lock, ENG_LOCK_AI_CACHE);
  _planes_forget(imgid);
}

// the open raw kept for previews
static void _full_forget(void)
{
  if(_dn.linear) dt_free_align(_dn.full);
  else g_free(_dn.full);
  _dn.full = NULL;
  _dn.imgid = NO_IMGID;
}

void ai_denoise_forget(void)
{
  _full_forget();
  _preview_forget();
}


// the model for this sensor, kept between photos until it has been idle
// (ai_denoise_idle_release), on the CPU (see _ai_env_new). X-Trans and the rest run through the linear variant
static dt_restore_context_t *_denoise_ctx(const dt_restore_sensor_class_t cls, char **err)
{
  if(!ai_models_dir)
  {
    *err = g_strdup("no models folder given (--models)");
    return NULL;
  }
  g_atomic_int_set(&_dn_fresh, 1);
  if(_dn.ctx && _dn.cls == cls) return _dn.ctx;
  if(_dn.ctx) dt_restore_unref(_dn.ctx);
  _dn.ctx = NULL;
  if(!_dn.env)
  {
    _dn.env = g_new0(dt_restore_env_t, 1);
    _dn.env->ai_env = dt_ai_env_init(ai_models_dir);
  }
  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  dt_ai_env_refresh(_dn.env->ai_env);
  // restore finds its model through darktable's active-model and provider
  // settings rather than taking them as arguments
  dt_conf_set_string("plugins/ai/models/active/rawdenoise", _DENOISE_MODEL);
  dt_conf_set_string(DT_AI_CONF_PROVIDER, "CPU");
  _dn.ctx = cls == DT_RESTORE_SENSOR_CLASS_BAYER  ? dt_restore_load_rawdenoise_bayer(_dn.env)
          : cls == DT_RESTORE_SENSOR_CLASS_XTRANS ? dt_restore_load_rawdenoise_xtrans(_dn.env)
                                                  : dt_restore_load_rawdenoise_linear(_dn.env);
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(!_dn.ctx)
  {
    *err = g_strdup_printf("cannot load the '%s' model from %s", _DENOISE_MODEL, ai_models_dir);
    return NULL;
  }
  _dn.cls = cls;
  return _dn.ctx;
}

// the camera's own JPEG preview, as the DNG's thumbnail. caller g_free()s
// (neural_restore.c, _extract_source_jpeg_preview)
static uint8_t *_denoise_preview(const char *src, dt_imageio_dng_preview_t *preview)
{
  uint8_t *raw = NULL;
  size_t size = 0;
  char *mime = NULL;
  if(dt_exif_get_thumbnail(src, &raw, &size, &mime) || !raw)
  {
    free(raw);
    free(mime);
    return NULL;
  }
  const gboolean jpeg = !g_strcmp0(mime, "image/jpeg");
  free(mime);
  dt_imageio_jpeg_t jpg;
  if(!jpeg || size == 0 || size > INT_MAX || dt_imageio_jpeg_decompress_header(raw, size, &jpg)
     || jpg.width <= 0 || jpg.height <= 0)
  {
    free(raw);
    return NULL;
  }
  uint8_t *out = g_malloc(size);
  memcpy(out, raw, size);
  free(raw);
  preview->data = out;
  preview->len = (int)size;
  preview->width = jpg.width;
  preview->height = jpg.height;
  return out;
}

// the raw mosaic as floats, as the Bayer model takes it, or NULL. caller
// g_free()s
static float *_denoise_cfa(const dt_image_t *meta)
{
  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, meta->id, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  const size_t n = (size_t)meta->width * meta->height;
  float *in = mbuf.buf ? g_try_malloc(n * sizeof(float)) : NULL;
  if(in && meta->buf_dsc.datatype == TYPE_UINT16)
    for(size_t k = 0; k < n; k++) in[k] = ((const uint16_t *)mbuf.buf)[k];
  else if(in && meta->buf_dsc.datatype == TYPE_FLOAT)
    memcpy(in, mbuf.buf, n * sizeof(float));
  else
    g_clear_pointer(&in, g_free);
  dt_mipmap_cache_release(&mbuf);
  return in;
}

// the linear model's demosaiced RGB, at full strength, put back onto the
// X-Trans pattern and mixed with the raw's own samples by `strength`. the
// model sees rawprepare's crop only, and a clipped sample is highlight
// reconstruction's to see as such: both keep their native values. the
// demosaic is that of a copy of the raw with no edit, so that building this
// again later gives the same samples whatever the photo's edit is by then
static uint16_t *_denoise_xtrans(const dt_image_t *meta, const float strength, char **err)
{
  const dt_imgid_t snap = library_snapshot_neutral(meta->id);
  if(!dt_is_valid_imgid(snap))
  {
    *err = g_strdup("cannot copy the photo for denoising");
    return NULL;
  }
  float *rgb = NULL;
  int w = 0, h = 0;
  const gboolean failed = dt_restore_raw_linear(_dn.ctx, snap, &rgb, &w, &h, 1.0f, NULL) || !rgb;
  library_snapshot_drop(snap);

  uint16_t *cfa = NULL;
  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, meta->id, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  const int x0 = meta->crop_x, y0 = meta->crop_y;
  if(!failed && mbuf.buf && w == meta->p_width && h == meta->p_height && x0 >= 0 && y0 >= 0
     && x0 + w <= meta->width && y0 + h <= meta->height)
    cfa = g_try_malloc((size_t)meta->width * meta->height * sizeof(uint16_t));
  if(cfa)
  {
    const uint16_t *const native = (const uint16_t *)mbuf.buf;
    memcpy(cfa, native, (size_t)meta->width * meta->height * sizeof(uint16_t));
    // rawprepare's levels: per site of the sensor's 2x2, X-Trans' too
    const float white = meta->raw_white_point ? (float)meta->raw_white_point : 65535.0f;
    const gboolean separate = meta->raw_black_level_separate[0] || meta->raw_black_level_separate[1]
                              || meta->raw_black_level_separate[2] || meta->raw_black_level_separate[3];
    float black[4];
    for(int c = 0; c < 4; c++)
      black[c] = separate ? meta->raw_black_level_separate[c] : meta->raw_black_level;
    const float alpha = CLAMPF(strength, 0.0f, 1.0f);
    DT_OMP_FOR()
    for(int row = y0; row < y0 + h; row++)
      for(int col = x0; col < x0 + w; col++)
      {
        const size_t at = (size_t)row * meta->width + col;
        const float raw = native[at];
        const int ch = FCxtrans(row, col, NULL, meta->buf_dsc.xtrans);
        const float value = rgb[((size_t)(row - y0) * w + col - x0) * 3 + ch];
        if(raw >= white || !dt_isfinite(value)) continue;
        const int site = ((row & 1) << 1) | (col & 1);
        const float denoised = value * MAX(white - black[site], 1.0f) + black[site];
        cfa[at] = (uint16_t)(CLAMPF(alpha * denoised + (1.0f - alpha) * raw, 0.0f, white) + 0.5f);
      }
  }
  else
    *err = g_strdup("the denoise model failed on this photo");
  dt_mipmap_cache_release(&mbuf);
  dt_free_align(rgb);
  return cfa;
}

// rawprepare's black and white for the photosite at (x, y) of the sensor
static inline float _plane_norm(const dt_image_t *meta, const int x, const int y, const float adc)
{
  const int id = ((y & 1) << 1) | (x & 1);
  const float black = meta->raw_black_level_separate[id];
  const float range = (float)meta->raw_white_point - black;
  return range > 0.0f ? (adc - black) / range : 0.0f;
}

static inline float _plane_adc(const dt_image_t *meta, const int x, const int y, const float v)
{
  const float black = meta->raw_black_level_separate[((y & 1) << 1) | (x & 1)];
  return v * ((float)meta->raw_white_point - black) + black;
}

// the texture in `t`, the difference between a raw and its denoised self after
// the square root (aidenoise_plane.h), kept where it stands above the noise
// `sigma`, and averaged over 3x3 so that it returns as brightness, not as color
// speckle: what the aidenoise module does with its plane (aidenoise.c, process)
static gboolean _cfa_texture(float **t, const int w, const int h, const float sigma)
{
  float threshold[DT_AIDENOISE_BANDS];
  for(int k = 0; k < DT_AIDENOISE_BANDS; k++) threshold[k] = sigma * dt_aidenoise_band_mul[k];
  float *box = dt_alloc_align_float((size_t)w * h);
  if(!box) return FALSE;
  float *const in = *t;
  dwt_denoise(in, w, h, DT_AIDENOISE_BANDS, threshold);
  DT_OMP_FOR()
  for(int r = 0; r < h; r++)
    for(int c = 0; c < w; c++)
    {
      float sum = 0.0f;
      int n = 0;
      for(int rr = MAX(0, r - 1); rr <= MIN(h - 1, r + 1); rr++)
        for(int cc = MAX(0, c - 1); cc <= MIN(w - 1, c + 1); cc++, n++) sum += in[(size_t)rr * w + cc];
      box[(size_t)r * w + c] = sum / n;
    }
  dt_free_align(in);
  *t = box;
  return TRUE;
}

// the standard deviation of `n` values
static float _spread(const float *v, const size_t n)
{
  double sum = 0.0, sum2 = 0.0;
  DT_OMP_FOR(reduction(+ : sum, sum2))
  for(size_t k = 0; k < n; k++)
  {
    sum += v[k];
    sum2 += (double)v[k] * v[k];
  }
  const double mean = n ? sum / n : 0.0;
  return n ? (float)sqrt(fmax(0.0, sum2 / n - mean * mean)) : 0.0f;
}

// `cfa`, the raw `src` denoised at full strength, with `detail` (0-1) of its
// texture given back and mixed with the raw by `strength`. a clipped
// photosite takes no texture: highlight reconstruction must still see it so
static gboolean _cfa_detail(const dt_image_t *meta, const float *src, uint16_t *cfa, const float strength,
                            const float detail)
{
  const int W = meta->width, cx = meta->crop_x, cy = meta->crop_y;
  const int w = W - cx - meta->crop_right, h = meta->height - cy - meta->crop_bottom;
  float *t = w > 0 && h > 0 ? dt_alloc_align_float((size_t)w * h) : NULL;
  if(!t) return FALSE;
  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t at = (size_t)(y + cy) * W + x + cx;
      t[(size_t)y * w + x] = dt_aidenoise_vst(_plane_norm(meta, x + cx, y + cy, src[at]))
                             - dt_aidenoise_vst(_plane_norm(meta, x + cx, y + cy, cfa[at]));
    }
  if(!_cfa_texture(&t, w, h, _spread(t, (size_t)w * h)))
  {
    dt_free_align(t);
    return FALSE;
  }
  const float white = meta->raw_white_point ? (float)meta->raw_white_point : 65535.0f;
  DT_OMP_FOR()
  for(int y = 0; y < meta->height; y++)
    for(int x = 0; x < W; x++)
    {
      const size_t at = (size_t)y * W + x;
      float v = cfa[at];
      const int px = x - cx, py = y - cy;
      if(px >= 0 && py >= 0 && px < w && py < h && src[at] < white)
        v = _plane_adc(meta, x, y, dt_aidenoise_ivst(dt_aidenoise_vst(_plane_norm(meta, x, y, v))
                                                     + detail * t[(size_t)py * w + px]));
      cfa[at] = (uint16_t)(CLAMPF(src[at] + strength * (v - src[at]), 0.0f, 65535.0f) + 0.5f);
    }
  dt_free_align(t);
  return TRUE;
}

static uint16_t *_denoise_cfa_do(const dt_image_t *meta, const float strength, const float detail, char **err)
{
  const dt_restore_sensor_class_t cls = dt_restore_classify_sensor(meta);
  const gboolean xtrans = cls == DT_RESTORE_SENSOR_CLASS_XTRANS && meta->buf_dsc.filters == 9u
                          && meta->buf_dsc.datatype == TYPE_UINT16 && meta->buf_dsc.channels == 1;
  if(cls != DT_RESTORE_SENSOR_CLASS_BAYER && !xtrans)
  {
    *err = g_strdup("only Bayer and X-Trans raw photos have an enhanced DNG");
    return NULL;
  }
  if(!_denoise_ctx(cls, err)) return NULL;
  // with detail, the model's full result first, mixed afterwards
  const float mix = detail > 0.0f ? 1.0f : strength;
  if(xtrans && detail <= 0.0f) return _denoise_xtrans(meta, mix, err);
  const size_t n = (size_t)meta->width * meta->height;
  uint16_t *cfa = xtrans ? _denoise_xtrans(meta, mix, err) : NULL;
  if(xtrans && !cfa) return NULL;
  float *in = _denoise_cfa(meta);
  if(!xtrans) cfa = in ? g_try_malloc(n * sizeof(uint16_t)) : NULL;
  if(!cfa || !in
     || (!xtrans && dt_restore_raw_bayer(_dn.ctx, meta, in, meta->width, meta->height, cfa, mix, NULL))
     || (detail > 0.0f && !_cfa_detail(meta, in, cfa, strength, detail)))
  {
    g_clear_pointer(&cfa, g_free);
    *err = g_strdup("the denoise model failed on this photo");
  }
  g_free(in);
  return cfa;
}

typedef struct
{
  const dt_image_t *meta;
  float strength, detail;
  char **err;
  uint16_t *cfa;
} _cfa_own_t;

static void _cfa_own(gpointer data)
{
  _cfa_own_t *own = data;
  own->cfa = _denoise_cfa_do(own->meta, own->strength, own->detail, own->err);
}

uint16_t *ai_denoise_cfa(const dt_image_t *meta, const float strength, const float detail, char **err)
{
  _cfa_own_t own = { .meta = meta, .strength = strength, .detail = detail, .err = err };
  engine_on_own_thread(_cfa_own, &own);
  return own.cfa;
}

// texture given back to `rgb`, a photo denoised at full strength, from the
// brightness difference to `raw`, and the two mixed by `strength`. `mosaic`
// averages it as a mosaic's is (_cfa_texture). `share` is the photo's noise to
// that of this part of it, 1 for a whole photo
static gboolean _rgb_detail(const float *raw, float *rgb, const int w, const int h, const float strength,
                            const float detail, const gboolean mosaic, const float share)
{
  const size_t n = (size_t)w * h;
  float *t = dt_alloc_align_float(n);
  if(!t) return FALSE;
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    const float a = (raw[k * 3] + raw[k * 3 + 1] + raw[k * 3 + 2]) / 3.0f;
    const float b = (rgb[k * 3] + rgb[k * 3 + 1] + rgb[k * 3 + 2]) / 3.0f;
    t[k] = dt_aidenoise_vst(a) - dt_aidenoise_vst(b);
  }
  const float sigma = _spread(t, n) * share;
  if(!mosaic)
  {
    float threshold[DT_AIDENOISE_BANDS];
    for(int k = 0; k < DT_AIDENOISE_BANDS; k++) threshold[k] = sigma * dt_aidenoise_band_mul[k];
    dwt_denoise(t, w, h, DT_AIDENOISE_BANDS, threshold);
  }
  else if(!_cfa_texture(&t, w, h, sigma))
  {
    dt_free_align(t);
    return FALSE;
  }
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    // the brightness it adds, the same on every channel: no color noise
    const float b = MAX((rgb[k * 3] + rgb[k * 3 + 1] + rgb[k * 3 + 2]) / 3.0f, 0.0f);
    const float add = dt_aidenoise_ivst(MAX(dt_aidenoise_vst(b) + detail * t[k], 0.0f)) - b;
    for(int c = 0; c < 3; c++)
      rgb[k * 3 + c] = raw[k * 3 + c] + strength * (rgb[k * 3 + c] + add - raw[k * 3 + c]);
  }
  dt_free_align(t);
  return TRUE;
}

// the same for the linear model's result. its input comes from the model's own
// path at no strength, so that the two are in the same space
static gboolean _linear_detail(const dt_imgid_t edit, float *rgb, const int w, const int h, const float strength,
                               const float detail)
{
  float *raw = NULL;
  int rw = 0, rh = 0;
  const gboolean ok = !dt_restore_raw_linear(_dn.ctx, edit, &raw, &rw, &rh, 0.0f, NULL) && raw && rw == w && rh == h
                      && _rgb_detail(raw, rgb, w, h, strength, detail, FALSE, 1.0f);
  dt_free_align(raw);
  return ok;
}

// the denoised raw written to `out` as a DNG, a CFA one for Bayer sensors
// and a demosaiced linear one for the rest. the linear one is demosaiced
// through the history of `edit`, a snapshot of the raw's
static gboolean _denoise_write(const dt_restore_sensor_class_t cls, const dt_image_t *meta, const dt_imgid_t edit,
                               const char *src, const char *out, const float strength, const float detail,
                               char **err)
{
  const dt_imgid_t imgid = meta->id;
  const float mix = detail > 0.0f ? 1.0f : strength;
  int w = meta->width, h = meta->height;
  uint16_t *cfa = NULL;
  float *rgb = NULL;
  if(cls == DT_RESTORE_SENSOR_CLASS_BAYER)
  {
    const size_t n = (size_t)w * h;
    float *in = _denoise_cfa(meta);
    cfa = in ? g_try_malloc(n * sizeof(uint16_t)) : NULL;
    const gboolean ok = cfa && !dt_restore_raw_bayer(_dn.ctx, meta, in, w, h, cfa, mix, NULL)
                        && (detail <= 0.0f || _cfa_detail(meta, in, cfa, strength, detail));
    g_free(in);
    if(!ok)
    {
      g_free(cfa);
      *err = g_strdup("the denoise model failed on this photo");
      return FALSE;
    }
  }
  else if(dt_restore_raw_linear(_dn.ctx, edit, &rgb, &w, &h, mix, NULL) || !rgb
          || (detail > 0.0f && !_linear_detail(edit, rgb, w, h, strength, detail)))
  {
    dt_free_align(rgb);
    *err = g_strdup("the denoise model failed on this photo");
    return FALSE;
  }

  uint8_t *exif = NULL;
  const int exif_len = dt_exif_read_blob(&exif, src, imgid, FALSE, w, h, TRUE);
  dt_imageio_dng_preview_t preview = { 0 };
  uint8_t *jpeg = _denoise_preview(src, &preview);
  int res = cfa ? dt_imageio_dng_write_cfa_bayer(out, cfa, w, h, meta, NULL, 0, jpeg ? &preview : NULL)
                : dt_imageio_dng_write_linear(out, rgb, w, h, meta, NULL, 0, jpeg ? &preview : NULL);
  // the camera's own Make and Model, not darktable's names for them: exiv2
  // reads the maker notes by them, and with those what a DR200 raw or Active
  // D-Lighting held back (exif.cc, _check_highlight_preservation)
  if(!res && !rendered_metadata(out, exif, exif_len, FALSE, NULL, 0)) res = 1;
  if(!res && !denoised_metadata(out, dt_image_orientation(meta), meta)) res = 1;
  g_free(jpeg);
  free(exif);
  g_free(cfa);
  dt_free_align(rgb);
  if(res)
  {
    g_unlink(out);
    *err = g_strdup_printf("cannot write %s", out);
    return FALSE;
  }
  return TRUE;
}

// what the user gave the raw, given to the DNG too, as neural_restore.c's
// _import_image does it, and the raw's edit: full history (so lens
// correction, orientation flip, drawn masks and white balance carry over
// to the same photo's denoised DNG), minus the original sensor-encoding
// modules that belong to the source raw's pixel layout, then compressed
// and renumbered so history_end matches the contiguous stack
static void _denoise_inherit(const dt_imgid_t src, const dt_imgid_t dst, const dt_restore_sensor_class_t cls)
{
  dt_ratings_apply_on_image(dst, dt_ratings_get(src), FALSE, FALSE, FALSE);
  const int labels = dt_colorlabels_get_labels(src);
  for(int c = 0; c < DT_COLORLABELS_LAST; c++)
    if(labels & (1 << c)) dt_colorlabels_set_label(dst, c);
  dt_image_geoloc_t geo = { NAN, NAN, NAN };
  dt_image_get_location(src, &geo);
  if(!isnan(geo.longitude) && !isnan(geo.latitude)) dt_image_set_location(dst, &geo, FALSE, FALSE);
  GList *meta = dt_metadata_get_list_id(src);
  if(meta)
  {
    GList *imgs = g_list_prepend(NULL, GINT_TO_POINTER(dst));
    dt_metadata_set_list_id(imgs, meta, FALSE, FALSE);
    g_list_free(imgs);
    g_list_free_full(meta, g_free);
  }
  GList *tags = NULL;
  if(dt_tag_get_attached(src, &tags, TRUE))
  {
    GList *imgs = g_list_prepend(NULL, GINT_TO_POINTER(dst));
    for(GList *t = tags; t; t = g_list_next(t)) dt_tag_attach_images(((dt_tag_t *)t->data)->id, imgs, FALSE);
    g_list_free(imgs);
  }
  dt_tag_free_result(&tags);
  dt_history_copy_and_paste_on_image(src, dst, FALSE, NULL, TRUE, TRUE, FALSE);

  // and minus the denoise in place, as the DNG's pixels are denoised already
  dt_lock_image(dst);
  sqlite3_stmt *stmt;
  const char *drop = cls == DT_RESTORE_SENSOR_CLASS_BAYER
    ? "DELETE FROM main.history WHERE imgid = ?1 AND operation IN ('rawprepare', 'scalepixels', 'rotatepixels', 'gamma', 'aidenoise')"
    : "DELETE FROM main.history WHERE imgid = ?1 AND operation IN ('rawprepare', 'scalepixels', 'rotatepixels', 'gamma', 'demosaic', 'aidenoise')";
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db), drop, -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, dst);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);

  int remaining = 0;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT COUNT(*) FROM main.history WHERE imgid = ?1", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, dst);
  if(sqlite3_step(stmt) == SQLITE_ROW) remaining = sqlite3_column_int(stmt, 0);
  sqlite3_finalize(stmt);
  dt_unlock_image(dst);

  if(!remaining)
  {
    dt_history_delete_on_image(dst);
    return;
  }

  dt_history_compress_on_image(dst);

  dt_lock_image(dst);
  GArray *nums = g_array_new(FALSE, FALSE, sizeof(int));
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT num FROM main.history WHERE imgid = ?1 ORDER BY num", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, dst);
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    const int n = sqlite3_column_int(stmt, 0);
    g_array_append_val(nums, n);
  }
  sqlite3_finalize(stmt);

  dt_database_start_transaction(darktable.db);
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "UPDATE main.history SET num = ?3 WHERE imgid = ?1 AND num = ?2", -1, &stmt, NULL);
  for(guint i = 0; i < nums->len; i++)
  {
    const int old_num = g_array_index(nums, int, i);
    if(old_num == (int)i) continue;
    sqlite3_reset(stmt);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, dst);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, old_num);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 3, (int)i);
    sqlite3_step(stmt);
  }
  sqlite3_finalize(stmt);
  dt_image_set_history_end(dst, (int)nums->len);
  dt_database_release_transaction(darktable.db);
  g_array_free(nums, TRUE);
  dt_unlock_image(dst);

  dt_history_hash_write_from_history(dst, DT_HISTORY_HASH_CURRENT);
}

// the photo decoded, so that its buf_dsc describes the sensor
static gboolean _denoise_describe(const dt_imgid_t imgid, dt_image_t *meta, char **err)
{
  dt_mipmap_buffer_t warm;
  dt_mipmap_cache_get(&warm, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  const gboolean loaded = warm.buf != NULL;
  dt_mipmap_cache_release(&warm);
  const dt_image_t *img = loaded ? dt_image_cache_get(imgid, 'r') : NULL;
  if(!img)
  {
    *err = g_strdup("cannot load the photo");
    return FALSE;
  }
  *meta = *img;
  dt_image_cache_read_release(img);
  return TRUE;
}

// the requested raw, described and classified, with its model loaded.
// both the DNG and the preview start from the edit as the client sees it,
// and the preview's pipe reads it from the library
static gboolean _denoise_load(dt_imgid_t imgid, dt_image_t *meta, char **err)
{
  if(!imgid && _s.open) imgid = _s.imgid;
  if(!dt_is_valid_imgid(imgid))
  {
    *err = g_strdup("no image open");
    return FALSE;
  }
  if(g_atomic_pointer_get(&_dn_busy))
  {
    *err = ai_denoise_busy_error();
    return FALSE;
  }
  if(session_plugin_unreadable(imgid, err)) return FALSE;
  if(_s.open && imgid == _s.imgid && _s.unsaved && !_s.before && !session_save(err)) return FALSE;
  return _denoise_describe(imgid, meta, err);
}

static gboolean _denoise_source(dt_imgid_t imgid, dt_image_t *meta, dt_restore_sensor_class_t *cls, char **err)
{
  if(!_denoise_load(imgid, meta, err)) return FALSE;
  *cls = dt_restore_classify_sensor(meta);
  if(*cls == DT_RESTORE_SENSOR_CLASS_UNSUPPORTED)
  {
    *err = g_strdup("AI denoise works on raw photos only");
    return FALSE;
  }
  return _denoise_ctx(*cls, err) != NULL;
}

// a denoise asked for: the raw as it was then, which its snapshot holds
// (library_snapshot), and the DNG to write
typedef struct
{
  gint64 tag;
  dt_image_t meta;
  dt_restore_sensor_class_t cls;
  dt_imgid_t snap;
  float strength, detail;
  char *path, *out;
  gboolean plane;   // prepare the aidenoise module's plane rather than a DNG
  gboolean rgb;     // the plane of a photo that is not a raw (_plane_rgb)
  gboolean read;    // the plane's photo is described: `meta`, `cls` and `rgb`
  FILE *reply;      // for the plane's progress lines
  int qx, qy, qw, qh;   // the plane's area in view, prepared first; qw 0 for none
  dt_airemove_params_t removals;   // the plane's photo has these (removals.c); count 0 for none
} _denoise_job_t;

static gboolean _plane_do(_denoise_job_t *job, JsonBuilder *b, char **err);
static void _plane_finished(void);

static void _denoise_job_free(_denoise_job_t *job)
{
  library_snapshot_remove(job->snap);
  g_free(job->path);
  g_free(job->out);
  g_free(job);
}

// the DNG written, imported and given the raw's edit. it is written under
// another name and renamed once whole, so a folder read meanwhile never
// imports half of it
static gboolean _denoise_do(_denoise_job_t *job, JsonBuilder *b, char **err)
{
  const gint64 t0 = g_get_monotonic_time();
  gchar *part = g_strdup_printf("%s.part", job->out);
  const gboolean written = _denoise_write(job->cls, &job->meta, job->snap, job->path, part, job->strength, job->detail, err);
  if(written && g_rename(part, job->out))
  {
    g_unlink(part);
    *err = g_strdup_printf("cannot write %s", job->out);
  }
  g_free(part);
  if(*err) return FALSE;
  const dt_imgid_t newid = library_import(job->out);
  if(!dt_is_valid_imgid(newid))
  {
    *err = g_strdup_printf("cannot import %s", job->out);
    return FALSE;
  }
  _denoise_inherit(job->snap, newid, job->cls);
  if(library_write_sidecar(newid))
  {
    *err = g_strdup("could not write the DNG's XMP sidecar");
    return FALSE;
  }
  engine_add_string(b, "path", job->out);
  engine_add_string(b, "original", job->path);
  json_builder_set_member_name(b, "image");
  library_image_json(b, newid, FALSE);
  json_builder_set_member_name(b, "seconds");
  json_builder_add_double_value(b, engine_ms_since(t0) / 1000.0);
  return TRUE;
}

typedef struct
{
  _denoise_job_t *job;
  JsonBuilder *b;
  char **err;
  gboolean ok;
} _denoise_own_t;

static void _denoise_own(gpointer data)
{
  _denoise_own_t *own = data;
  own->ok = own->job->plane ? _plane_do(own->job, own->b, own->err) : _denoise_do(own->job, own->b, own->err);
}

static gboolean _denoise_job_do(_denoise_job_t *job, JsonBuilder *b, char **err)
{
  _denoise_own_t own = { .job = job, .b = b, .err = err };
  engine_on_own_thread(_denoise_own, &own);
  return own.ok;
}

// a tagged `ai_denoise` runs here once the main loop has taken its
// snapshot, so the photo is edited while the model takes its minute. one
// at a time (_dn_busy); the job then answers with its tag
GThreadPool *ai_denoise_pool = NULL;
static GMutex _denoise_pool_lock;

void ai_denoise_run(gpointer data, gpointer user_data)
{
  _denoise_job_t *job = data;
  FILE *out = user_data;
  engine_background_priority();
  // once, before the model starts: dt_restore_raw_* take no per-tile hook
  engine_background_yield();
  char *err = NULL;
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, job->tag);
  job->reply = out;
  const gboolean ok = _denoise_job_do(job, b, &err);
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, ok);
  if(!ok)
  {
    json_builder_set_member_name(b, "error");
    json_builder_add_string_value(b, err ? err : "AI denoise failed");
  }
  json_builder_end_object(b);
  if(job->plane) _plane_finished();
  _denoise_job_free(job);
  g_atomic_int_set(&_dn_fresh, 1);
  g_atomic_pointer_compare_and_exchange(&_dn_busy, _DN_THREAD, NULL);
  engine_reply(out, b);
  g_object_unref(b);
  g_free(err);
}

// before darktable's caches go: a denoise under way finishes
void ai_denoise_wait(void)
{
  eng_lock(&_denoise_pool_lock, ENG_LOCK_POOL);
  GThreadPool *pool = ai_denoise_pool;
  ai_denoise_pool = NULL;
  eng_unlock(&_denoise_pool_lock, ENG_LOCK_POOL);
  if(pool) g_thread_pool_free(pool, FALSE, TRUE);
}

// ------------------------------------------------------- AI denoise planes
// the aidenoise module (engine/aidenoise/aidenoise.c, a plugin) mixes in a
// photo's denoise plane, which it finds through dt_aidenoise_hooks. a plane
// is the network's result for every photosite in the module's input space
// (rawprepare's output), prepared once per photo by `aidenoise_prepare` on
// the denoise thread and kept in the cache folder as <key>.plane: a header,
// then one uint16 per photosite, or three per pixel for a photo that is not
// a raw (_plane_rgb). the key covers the file (path, size,
// modification time) and the model, so a changed raw or model gives a new
// plane and the old one is left for the size limit to remove. <key>.quick
// is the same for the area in view only, prepared first so the photo shows
// the result in a second or two; the whole plane replaces it

#define _PLANE_MAGIC "IMMDNP01"
#define _PLANE_HEADER 64
#define _PLANE_SLOTS 4

typedef struct
{
  char magic[8];
  int32_t width, height;
  float threshold[DT_AIDENOISE_BANDS];
  int32_t channels;   // 3 for RGB; 0 in planes written before, all of a raw's
  int32_t x, y;       // a quick plane's area in the full size, which is
  int32_t full_width, full_height;   // 0 for a whole plane
} _plane_header_t;

typedef struct
{
  dt_aidenoise_plane_t pub;   // what the module sees; first, for the cast back
  GMappedFile *map;
  char *file;
  dt_imgid_t imgid;
  char entry[64];             // of the removals it holds, "" for none
  int refs;
  gboolean dropped;           // out of the slots: freed at its last release
} _plane_t;

// the planes mapped, a handful: the open photo and the ones being exported.
// `_planes_wanted` holds the photos a render found without one, for
// `aidenoise_status`
static GMutex _planes_lock;
static _plane_t *_planes[_PLANE_SLOTS];
static int _planes_next = 0;
static GHashTable *_planes_wanted = NULL;
// photos the editor's pipes found no plane for, so that a frame does not
// look for the file again, and the open photo's generation, which every
// frame's hash asks for (session_frame_hash): both would read the original's
// size and time, on a drive that may be slow. _planes_forget drops them, as
// does opening a photo; `_planes_epoch` counts those
static GHashTable *_planes_none = NULL;
static struct { dt_imgid_t imgid; char entry[64]; uint64_t value; } _planes_generation = { .imgid = NO_IMGID };
static guint _planes_epoch = 0;
// the plane being prepared, from its request on: whether one is, whether
// `aidenoise_cancel` has asked to stop it, and how far it is in thousandths
// (-1 not known)
static gint _plane_running = 0, _plane_cancel = 0, _plane_done = -1;
static gint64 _plane_tag = 0;   // its request's; on the main loop
// darktable's models stop at their next tile when the job they are given is
// cancelled. its headless session makes no jobs (dt_control_job_create), so a
// supply is made at the start, while nothing else runs (ai_planes_init). a
// cancelled one cannot be used again; with none left, the model runs to its
// end and the result is dropped. `_plane_job` is under _planes_lock
#define _PLANE_JOBS 512
static GQueue _plane_jobs = G_QUEUE_INIT;
static dt_job_t *_plane_job = NULL;

// the job of the plane being prepared is done with
static void _plane_finished(void)
{
  g_mutex_lock(&_planes_lock);
  dt_job_t *job = _plane_job;
  _plane_job = NULL;
  const gboolean cancelled = g_atomic_int_get(&_plane_cancel) != 0;
  if(job && !cancelled) g_queue_push_tail(&_plane_jobs, job);
  g_mutex_unlock(&_planes_lock);
  if(job && cancelled) dt_control_job_dispose(job);
  g_atomic_int_set(&_plane_running, 0);
}

// no plane for the pipes this thread runs, while `hide`: a preview of pixels
// that are not the file's, which the file's plane would put back
void ai_planes_hide(const gboolean hide)
{
  g_private_set(&_planes_off, GINT_TO_POINTER(hide));
}

static gchar *_plane_dir(void)
{
  // `immage process` runs an engine on a copy of darktable's data, thrown
  // away after: it shares the app's planes instead (cli_process.rs)
  const char *shared = g_getenv("IMMAGE_AIDENOISE_CACHE");
  if(shared && shared[0]) return g_strdup(shared);
  char cache[PATH_MAX] = { 0 };
  dt_loc_get_user_cache_dir(cache, sizeof(cache));
  return g_build_filename(cache, "aidenoise", NULL);
}

// RawForge's X-Trans model (_rawforge_xtrans) is used when its folder is in
// the models folder; a stat, so the pipes' threads may ask too
#define _RF_MODEL "rawforge-xtrans"
static gboolean _rawforge_available(void)
{
  if(!ai_models_dir) return FALSE;
  gchar *f = g_build_filename(ai_models_dir, _RF_MODEL, "model.onnx", NULL);
  const gboolean ok = g_file_test(f, G_FILE_TEST_IS_REGULAR);
  g_free(f);
  return ok;
}

// a photo whose plane comes from the RGB model: decoded to 0-1 floats with its
// own transfer curve (JPEG, PNG, 8- and 16-bit TIFF and the like), as the
// model takes them. HDR files, linear and unbounded, are left out
static gboolean _plane_rgb(const dt_image_t *img)
{
  return img && !dt_image_is_raw(img) && !dt_image_is_hdr(img);
}

static dt_restore_context_t *_rgb_ctx = NULL;

// the RGB model, kept as _denoise_ctx's is, by the holder of _dn_busy or,
// while it is free, the main loop
static dt_restore_context_t *_denoise_rgb_ctx(char **err)
{
  g_atomic_int_set(&_dn_fresh, 1);
  if(_rgb_ctx) return _rgb_ctx;
  if(!ai_models_dir)
  {
    *err = g_strdup("no models folder given (--models)");
    return NULL;
  }
  if(!_dn.env)
  {
    _dn.env = g_new0(dt_restore_env_t, 1);
    _dn.env->ai_env = dt_ai_env_init(ai_models_dir);
  }
  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  dt_ai_env_refresh(_dn.env->ai_env);
  dt_conf_set_string("plugins/ai/models/active/denoise", _RGB_MODEL);
  dt_conf_set_string(DT_AI_CONF_PROVIDER, "CPU");
  _rgb_ctx = dt_restore_load_denoise(_dn.env);
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(!_rgb_ctx)
  {
    *err = g_strdup_printf("cannot load the '%s' model from %s", _RGB_MODEL, ai_models_dir);
    return NULL;
  }
  // the pixels go in as sRGB numbers (_plane_rgb_do): no profile, and every
  // pixel denoised
  dt_restore_set_profile(_rgb_ctx, NULL);
  dt_restore_set_preserve_wide_gamut(_rgb_ctx, FALSE);
  return _rgb_ctx;
}

// lets the denoise models go once none has run in ai_idle_us, with the open
// raw kept for previews; the preview's last result stays, so showing it again
// loads the model but does not run it. called on the main loop between requests:
// every claim on the models (_dn_busy) is made there, so while it is free no
// thread has them, and none can get them before this returns. it takes no
// lock: export_ai_load_lock is held for seconds while a model loads
void ai_denoise_idle_release(void)
{
  static gint64 used = 0;
  const gint64 now = g_get_monotonic_time();
  // in this order: a job ending in between has set _dn_fresh by then
  if(g_atomic_pointer_get(&_dn_busy) || g_atomic_int_compare_and_exchange(&_dn_fresh, 1, 0))
  {
    used = now;
    return;
  }
  if(!_dn.ctx && !_rgb_ctx && !_dn.full) return;
  if(now - used < ai_idle_us()) return;
  if(_dn.ctx) dt_restore_unref(_dn.ctx);
  _dn.ctx = NULL;
  if(_rgb_ctx) dt_restore_unref(_rgb_ctx);
  _rgb_ctx = NULL;
  _full_forget();
  engine_trim_memory();
  fprintf(stderr, "[engine] denoise idle release %.1f ms\n", (g_get_monotonic_time() - now) / 1000.0);
}

// `entry` names the removals in place that the plane holds (removals.c), ""
// for none
static uint64_t _plane_key(const char *path, const GStatBuf *st, const char *model, const char *entry)
{
  gchar *id = g_strdup_printf("%s|%" G_GINT64_FORMAT "|%" G_GINT64_FORMAT "|%s|1%s%s", path,
                              (gint64)st->st_size, (gint64)st->st_mtime, model, entry[0] ? "|" : "", entry);
  uint64_t key = dt_hash(DT_INITHASH, id, strlen(id));
  g_free(id);
  return key ? key : 1;
}

// the model that makes, or made, a photo's plane, for its file name: an
// X-Trans plane from RawNIND is not reused once RawForge is there. a raw not
// yet decoded does not say its sensor, so then a RawForge plane on disk counts
static const char *_plane_model(const dt_imgid_t imgid, const char *path, const GStatBuf *st)
{
  const dt_image_t *img = dt_image_cache_get(imgid, 'r');
  const uint32_t filters = img ? img->buf_dsc.filters : 0;
  const gboolean rgb = _plane_rgb(img);
  if(img) dt_image_cache_read_release(img);
  if(rgb) return _RGB_MODEL;
  if(!_rawforge_available()) return _DENOISE_MODEL;
  if(filters == 9u) return _RF_MODEL;
  if(filters) return _DENOISE_MODEL;
  gchar *dir = _plane_dir();
  gchar *name = g_strdup_printf("%016" PRIx64 ".plane", _plane_key(path, st, _RF_MODEL, ""));
  gchar *f = g_build_filename(dir, name, NULL);
  const gboolean rf = g_file_test(f, G_FILE_TEST_IS_REGULAR);
  g_free(f);
  g_free(name);
  g_free(dir);
  return rf ? _RF_MODEL : _DENOISE_MODEL;
}

// the plane file of `imgid` as its raw is now, and its generation (the key,
// never 0); NULL when the raw cannot be found
static gchar *_plane_file_ext(const dt_imgid_t imgid, const char *entry, uint64_t *generation, const char *ext)
{
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  GStatBuf st;
  if(!path[0] || drives_path_held(path) || g_stat(path, &st)) return NULL;
  const uint64_t key = _plane_key(path, &st, _plane_model(imgid, path, &st), entry);
  if(generation) *generation = key;
  gchar *dir = _plane_dir();
  gchar *name = g_strdup_printf("%016" PRIx64 "%s", key, ext);
  gchar *file = g_build_filename(dir, name, NULL);
  g_free(dir);
  g_free(name);
  return file;
}

static gchar *_plane_file(const dt_imgid_t imgid, const char *entry, uint64_t *generation)
{
  return _plane_file_ext(imgid, entry, generation, ".plane");
}

static _plane_t *_plane_map(const char *file, const dt_imgid_t imgid, const char *entry)
{
  GMappedFile *map = g_mapped_file_new(file, FALSE, NULL);
  if(!map) return NULL;
  const char *bytes = g_mapped_file_get_contents(map);
  const size_t len = g_mapped_file_get_length(map);
  _plane_header_t h;
  if(len < _PLANE_HEADER) goto bad;
  memcpy(&h, bytes, sizeof(h));
  const int channels = h.channels ? h.channels : 1;
  if(memcmp(h.magic, _PLANE_MAGIC, 8) || h.width <= 0 || h.height <= 0
     || (channels != 1 && channels != 3)
     // divided, as the product of a damaged file's sizes can wrap around
     || (size_t)h.width > (len - _PLANE_HEADER) / sizeof(uint16_t) / channels / h.height)
    goto bad;
  _plane_t *p = g_new0(_plane_t, 1);
  p->map = map;
  p->imgid = imgid;
  g_strlcpy(p->entry, entry, sizeof(p->entry));
  const gboolean part = h.full_width > 0 && h.full_height > 0;
  if(part && (h.x < 0 || h.y < 0 || h.width > h.full_width || h.height > h.full_height
              || h.x > h.full_width - h.width || h.y > h.full_height - h.height))
  {
    g_free(p);
    goto bad;
  }
  p->pub.width = h.width;
  p->pub.height = h.height;
  p->pub.x = part ? h.x : 0;
  p->pub.y = part ? h.y : 0;
  p->pub.full_width = part ? h.full_width : h.width;
  p->pub.full_height = part ? h.full_height : h.height;
  p->pub.channels = channels;
  memcpy(p->pub.threshold, h.threshold, sizeof(h.threshold));
  p->pub.data = (const uint16_t *)(bytes + _PLANE_HEADER);
  // its last use, for the size limit (ai_plane_cache): many systems do not
  // keep the time a file was read
  g_utime(file, NULL);
  p->file = g_strdup(file);
  return p;
bad:
  g_mapped_file_unref(map);
  return NULL;
}

static void _plane_free(_plane_t *p)
{
  g_mapped_file_unref(p->map);
  g_free(p->file);
  g_free(p);
}

static gboolean _plane_partial(const _plane_t *p)
{
  return p->pub.width != p->pub.full_width || p->pub.height != p->pub.full_height;
}

static gpointer _none_key(const dt_imgid_t imgid, const char *entry)
{
  return GUINT_TO_POINTER((guint)imgid * 2654435761u ^ g_str_hash(entry));
}

// `imgid`'s plane with the removals `entry`, mapped, or NULL. a quick plane
// goes only to the open photo's pipes on `screen`: an export or a thumbnail
// would keep its patch
static const dt_aidenoise_plane_t *_plane_find(const dt_imgid_t imgid, const char *entry, const int width,
                                               const int height, const gboolean screen)
{
  g_mutex_lock(&_planes_lock);
  for(int k = 0; k < _PLANE_SLOTS; k++)
  {
    _plane_t *p = _planes[k];
    if(p && p->imgid == imgid && !strcmp(p->entry, entry) && p->pub.full_width == width
       && p->pub.full_height == height && (screen || !_plane_partial(p)))
    {
      p->refs++;
      g_mutex_unlock(&_planes_lock);
      return &p->pub;
    }
  }
  const gboolean none = screen && g_hash_table_contains(_planes_none, _none_key(imgid, entry));
  const guint epoch = _planes_epoch;
  g_mutex_unlock(&_planes_lock);
  if(none) return NULL;

  gchar *file = _plane_file(imgid, entry, NULL);
  _plane_t *p = file ? _plane_map(file, imgid, entry) : NULL;
  g_free(file);
  if(!p && screen)
  {
    file = _plane_file_ext(imgid, entry, NULL, ".quick");
    p = file ? _plane_map(file, imgid, entry) : NULL;
    g_free(file);
  }

  g_mutex_lock(&_planes_lock);
  if(!p || p->pub.full_width != width || p->pub.full_height != height)
  {
    if(p) _plane_free(p);
    g_hash_table_add(_planes_wanted, GINT_TO_POINTER(imgid));
    if(screen && epoch == _planes_epoch) g_hash_table_add(_planes_none, _none_key(imgid, entry));
    g_mutex_unlock(&_planes_lock);
    return NULL;
  }
  p->refs = 1;
  // a free slot, or the next one no render is reading; with none, the plane
  // lives for this render only
  int slot = -1;
  for(int k = 0; k < _PLANE_SLOTS && slot < 0; k++)
    if(!_planes[k]) slot = k;
  for(int k = 0; k < _PLANE_SLOTS && slot < 0; k++)
  {
    const int s = (_planes_next + k) % _PLANE_SLOTS;
    if(!_planes[s]->refs) slot = s;
  }
  if(slot >= 0)
  {
    if(_planes[slot]) _plane_free(_planes[slot]);
    _planes[slot] = p;
    _planes_next = (slot + 1) % _PLANE_SLOTS;
  }
  else
    p->dropped = TRUE;
  g_mutex_unlock(&_planes_lock);
  return &p->pub;
}

// the module's dt_aidenoise_hooks: from the pipes' threads. with removals in
// place, the plane made from the photo without what they took out; until it is
// prepared, the photo's own, which the module must not use there (_plane_skip)
static const dt_aidenoise_plane_t *_plane_acquire(const dt_imgid_t imgid, const int width, const int height,
                                                  const void *pipe)
{
  if(g_private_get(&_planes_off)) return NULL;
  const gboolean screen = pipe && (pipe == &_s.pipe || pipe == &_s.drag.pipe || pipe == &_s.base.pipe);
  const dt_airemove_params_t *removals = removals_of_pipe(pipe);
  const dt_aidenoise_plane_t *pub
    = removals ? _plane_find(imgid, removals->entry, width, height, screen) : NULL;
  return pub ? pub : _plane_find(imgid, "", width, height, screen);
}

// the boxes of the pipe's removals, on the sensor, that `pub` knows nothing of
static int _plane_skip(const dt_aidenoise_plane_t *pub, const void *pipe, const int32_t **boxes)
{
  const dt_airemove_params_t *removals = removals_of_pipe(pipe);
  if(!removals || !strcmp(((const _plane_t *)pub)->entry, removals->entry)) return 0;
  *boxes = removals->box;
  return removals->count;
}

static void _plane_release(const dt_aidenoise_plane_t *pub)
{
  _plane_t *p = (_plane_t *)pub;
  g_mutex_lock(&_planes_lock);
  const gboolean last = --p->refs == 0 && p->dropped;
  g_mutex_unlock(&_planes_lock);
  if(last) _plane_free(p);
}

// the open photo's plane, for its frames' identity (session_frame_hash):
// a plane that lands changes what the aidenoise module renders, which no
// params say. kept until a plane comes or goes
uint64_t ai_plane_generation(const dt_imgid_t imgid)
{
  dt_airemove_params_t removals;
  removals_of_open(&removals);
  g_mutex_lock(&_planes_lock);
  const gboolean known = _planes_generation.imgid == imgid && !strcmp(_planes_generation.entry, removals.entry);
  const uint64_t value = _planes_generation.value;
  const guint epoch = _planes_epoch;
  g_mutex_unlock(&_planes_lock);
  if(known) return value;

  // the plane with the removals, else the one without, as _plane_acquire. a
  // quick plane is another picture than the whole one, and than none
  uint64_t generation = 0;
  for(int k = removals.count ? 0 : 1; k < 2 && !generation; k++)
  {
    const char *entry = k ? "" : removals.entry;
    uint64_t key = 0;
    gchar *file = _plane_file(imgid, entry, &key);
    if(file && g_file_test(file, G_FILE_TEST_IS_REGULAR))
      generation = key;
    else
    {
      g_free(file);
      file = _plane_file_ext(imgid, entry, NULL, ".quick");
      if(file && g_file_test(file, G_FILE_TEST_IS_REGULAR)) generation = key ^ 1;
    }
    g_free(file);
  }

  g_mutex_lock(&_planes_lock);
  if(epoch == _planes_epoch)
  {
    _planes_generation.imgid = imgid;
    g_strlcpy(_planes_generation.entry, removals.entry, sizeof(_planes_generation.entry));
    _planes_generation.value = generation;
  }
  g_mutex_unlock(&_planes_lock);
  return generation;
}

// what is known of `imgid`'s plane file, under _planes_lock
static void _planes_unknown(const dt_imgid_t imgid)
{
  _planes_epoch++;
  // every photo's: a key names its removals too, and looking again is cheap
  g_hash_table_remove_all(_planes_none);
  if(!dt_is_valid_imgid(imgid) || _planes_generation.imgid == imgid) _planes_generation.imgid = NO_IMGID;
}

// a photo opens: `immage process` may have prepared it meanwhile
void ai_planes_opened(const dt_imgid_t imgid)
{
  g_mutex_lock(&_planes_lock);
  if(_planes_none) _planes_unknown(imgid);
  // one still mapped is used again (_plane_map)
  for(int k = 0; k < _PLANE_SLOTS; k++)
    if(_planes[k] && _planes[k]->imgid == imgid) g_utime(_planes[k]->file, NULL);
  g_mutex_unlock(&_planes_lock);
}

// planes of `imgid` (all of them with NO_IMGID) leave the slots, so the next
// render maps the file anew
static void _planes_forget(const dt_imgid_t imgid)
{
  g_mutex_lock(&_planes_lock);
  if(_planes_none) _planes_unknown(imgid);
  for(int k = 0; k < _PLANE_SLOTS; k++)
  {
    _plane_t *p = _planes[k];
    if(!p || (dt_is_valid_imgid(imgid) && p->imgid != imgid)) continue;
    _planes[k] = NULL;
    if(p->refs)
      p->dropped = TRUE;
    else
      _plane_free(p);
  }
  g_mutex_unlock(&_planes_lock);
}

// loads the aidenoise module, Immage's own (session_plugin_load), and sets its
// hooks, a symbol in its library
void ai_planes_init(void)
{
  _planes_wanted = g_hash_table_new(NULL, NULL);
  _planes_none = g_hash_table_new(NULL, NULL);
  // (_plane_jobs) no thread runs yet that would take darktable's control for
  // a running one meanwhile
  const int control = dt_atomic_get_int(&darktable.control->running);
  dt_atomic_set_int(&darktable.control->running, DT_CONTROL_STATE_RUNNING);
  for(int k = 0; k < _PLANE_JOBS; k++)
  {
    dt_job_t *job = dt_control_job_create(NULL, "AI Denoise");
    if(job) g_queue_push_tail(&_plane_jobs, job);
  }
  dt_atomic_set_int(&darktable.control->running, control);
  dt_iop_module_so_t *so = session_plugin_load("aidenoise");
  gpointer sym = NULL;
  if(!so || !g_module_symbol(so->module, "dt_aidenoise_hooks", &sym) || !sym) return;
  dt_aidenoise_hooks_t *hooks = sym;
  hooks->skip = _plane_skip;
  hooks->release = _plane_release;
  hooks->acquire = _plane_acquire;
}



typedef struct
{
  FILE *out;
  gint64 tag;
  gint stop;
} _plane_progress_t;

// the network's progress, as lines with the request's tag, `progress` true
// and `done` 0-1 (engine.rs passes them on), about twice a second
static gpointer _plane_progress_run(gpointer data)
{
  _plane_progress_t *pr = data;
  double last = -1.0;
  while(!g_atomic_int_get(&pr->stop))
  {
    const int permille = g_atomic_int_get(&_plane_done);
    const double done = permille < 0 ? -1.0 : permille / 1000.0;
    if(done >= 0.0 && done != last)
    {
      last = done;
      JsonBuilder *b = json_builder_new();
      json_builder_begin_object(b);
      json_builder_set_member_name(b, "tag");
      json_builder_add_int_value(b, pr->tag);
      json_builder_set_member_name(b, "progress");
      json_builder_add_boolean_value(b, TRUE);
      json_builder_set_member_name(b, "done");
      json_builder_add_double_value(b, done);
      json_builder_end_object(b);
      engine_reply(pr->out, b);
      g_object_unref(b);
    }
    g_usleep(500000);
  }
  return NULL;
}

// RawForge's X-Trans denoiser (TreeNetDenoiseXTrans, MIT,
// github.com/rymuelle/RawForge), when its folder is in the models folder: a
// three-channel network over the demosaiced raw in camera RGB without white
// balance, scaled (raw - black) / white as RawForge feeds it (get_image.py),
// in 256 px tiles overlapping by a quarter and blended (InferenceWorker.py).
// The result is interleaved RGB in rawprepare's scale, as
// dt_restore_raw_linear's is; caller dt_free_align()s it
#define _RF_TILE 256
#define _RF_OVERLAP 64


// tile origins along a side of n pixels: every TILE - OVERLAP, the last
// one flush with the far edge
static int _rf_origins(const int n, int *o, const int max)
{
  int k = 0;
  for(int p = 0; k < max; p += _RF_TILE - _RF_OVERLAP)
  {
    if(p + _RF_TILE >= n)
    {
      o[k++] = MAX(0, n - _RF_TILE);
      break;
    }
    o[k++] = p;
  }
  return k;
}

// a pixel's weight inside a tile: a ramp across the overlap at each side,
// so neighbouring tiles cross-fade instead of meeting at a seam
static inline float _rf_ramp(const int i)
{
  return fminf(1.0f, fminf((i + 1.0f) / (_RF_OVERLAP + 1.0f), (float)(_RF_TILE - i) / (_RF_OVERLAP + 1.0f)));
}

// the raw through rawprepare, highlights and demosaic only (no white
// balance, no raw or AI denoise): camera RGB in rawprepare's scale, 4
// channels, for RawForge's own preprocessing. as darktable's
// restore_raw_linear.c builds its minimal pipe (_run_demosaic_pipe)
static int _raw_demosaic(const dt_imgid_t imgid, float **out, int *out_w, int *out_h)
{
  *out = NULL;
  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);
  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  dt_dev_pixelpipe_t pipe;
  const int iw = mbuf.width, ih = mbuf.height;
  if(!mbuf.buf || !iw || !ih || !dt_dev_pixelpipe_init_export(&pipe, iw, ih, IMAGEIO_FLOAT, FALSE))
  {
    dt_mipmap_cache_release(&mbuf);
    dt_dev_cleanup(&dev);
    return 1;
  }
  dt_ioppr_resync_modules_order(&dev);
  dt_dev_pixelpipe_set_input(&pipe, &dev, (float *)mbuf.buf, iw, ih, mbuf.iscale);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);
  int ret = 1;
  if(pipe.nodes)
  {
    dt_dev_pixelpipe_disable_after(&pipe, "demosaic");
    for(GList *n = pipe.nodes; n; n = g_list_next(n))
    {
      dt_dev_pixelpipe_iop_t *piece = n->data;
      if(dt_iop_module_is(piece->module, "temperature") || dt_iop_module_is(piece->module, "rawdenoise")
         || dt_iop_module_is(piece->module, "aidenoise"))
        piece->enabled = FALSE;
    }
    dt_dev_pixelpipe_get_dimensions(&pipe, &dev, iw, ih, &pipe.processed_width, &pipe.processed_height);
    dt_dev_pixelpipe_process_no_gamma(&pipe, &dev, 0, 0, pipe.processed_width, pipe.processed_height, 1.0f);
    const size_t n = (size_t)pipe.backbuf_width * pipe.backbuf_height * 4;
    if(pipe.backbuf && n && (*out = dt_alloc_align_float(n)))
    {
      memcpy(*out, pipe.backbuf, n * sizeof(float));
      *out_w = pipe.backbuf_width;
      *out_h = pipe.backbuf_height;
      ret = 0;
    }
  }
  dt_dev_pixelpipe_cleanup(&pipe);
  dt_mipmap_cache_release(&mbuf);
  dt_dev_cleanup(&dev);
  return ret;
}

static void _plane_quick_raw(_denoise_job_t *job, const float *src, const int W, const int fw,
                             const int fh, const uint16_t *data);

// whether the tile at (x, y) reaches one of `areas`
static gboolean _rf_over(const GArray *areas, const int x, const int y)
{
  for(guint k = 0; k < areas->len; k += 4)
  {
    const int *a = &g_array_index(areas, int, k);
    if(x < a[0] + a[2] && x + _RF_TILE > a[0] && y < a[1] + a[3] && y + _RF_TILE > a[1]) return TRUE;
  }
  return FALSE;
}

// with `job`'s area in view, the tiles over it go first, and once they are
// done its quick plane is made from them (`src`, `W`: the raw)
// `areas` (x, y, w, h each), when given, are all that is made: the rest is 0
static float *_rawforge_xtrans(const dt_imgid_t imgid, const dt_image_t *meta, _denoise_job_t *job,
                               const float *src, const int W, const GArray *areas, int *ow, int *oh, char **err)
{
  float *rgba = NULL;
  int w = 0, h = 0;
  if(_raw_demosaic(imgid, &rgba, &w, &h) || !rgba || w < _RF_TILE || h < _RF_TILE)
  {
    dt_free_align(rgba);
    *err = g_strdup("cannot demosaic the raw for the X-Trans model");
    return NULL;
  }
  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  dt_ai_context_t *ctx = dt_ai_load_model(_dn.env->ai_env, _RF_MODEL, NULL, DT_AI_PROVIDER_CPU);
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(!ctx)
  {
    dt_free_align(rgba);
    *err = g_strdup_printf("cannot load the '%s' model from %s", _RF_MODEL, ai_models_dir);
    return NULL;
  }

  // darktable's scale is (raw - black) / (white - black), RawForge's
  // (raw - black) / white
  const float white = (float)meta->raw_white_point;
  const float black = (float)meta->raw_black_level;
  const float k = white > black && white > 0.0f ? (white - black) / white : 1.0f;

  int xs[256], ys[256];
  const int nx = _rf_origins(w, xs, G_N_ELEMENTS(xs)), ny = _rf_origins(h, ys, G_N_ELEMENTS(ys));
  const size_t npix = (size_t)w * h;
  const size_t tpix = (size_t)_RF_TILE * _RF_TILE;
  float *acc = dt_calloc_align_float(npix * 3);
  float *wsum = dt_calloc_align_float(npix);
  float *tin = dt_alloc_align_float(tpix * 3);
  float *tout = dt_alloc_align_float(tpix * 3);
  float cond[1] = { 0.0f };
  int64_t shape[4] = { 1, 3, _RF_TILE, _RF_TILE }, cshape[2] = { 1, 1 };
  const int nin = dt_ai_get_input_count(ctx);
  dt_ai_tensor_t in[2] = { { 0 } };
  for(int i = 0; i < nin && i < 2; i++)
  {
    const char *name = dt_ai_get_input_name(ctx, i);
    if(name && !strcmp(name, "cond"))
      in[i] = (dt_ai_tensor_t){ .data = cond, .type = DT_AI_FLOAT, .shape = cshape, .ndim = 2 };
    else
      in[i] = (dt_ai_tensor_t){ .data = tin, .type = DT_AI_FLOAT, .shape = shape, .ndim = 4 };
  }
  dt_ai_tensor_t out = { .data = tout, .type = DT_AI_FLOAT, .shape = shape, .ndim = 4 };

  gboolean ok = acc && wsum && tin && tout && nin >= 1 && nin <= 2;
  const gboolean quick = job && job->qw > 0;
  int ran = 0;
  for(int pass = quick ? 0 : 1; ok && pass < 2; pass++)
  {
  for(int ty = 0; ok && ty < ny; ty++)
    for(int tx = 0; ok && tx < nx; tx++)
    {
      if(g_atomic_int_get(&_plane_cancel))
      {
        ok = FALSE;
        break;
      }
      const int x0 = xs[tx], y0 = ys[ty];
      // pass 0: the tiles over the area in view; pass 1: the rest
      const gboolean over = quick && x0 < job->qx + job->qw && x0 + _RF_TILE > job->qx
                            && y0 < job->qy + job->qh && y0 + _RF_TILE > job->qy;
      if(quick && over != (pass == 0)) continue;
      if(areas && !_rf_over(areas, x0, y0)) continue;
      DT_OMP_FOR()
      for(int y = 0; y < _RF_TILE; y++)
        for(int x = 0; x < _RF_TILE; x++)
        {
          const float *p = rgba + ((size_t)(y0 + y) * w + x0 + x) * 4;
          for(int c = 0; c < 3; c++) tin[c * tpix + (size_t)y * _RF_TILE + x] = p[c] * k;
        }
      if(engine_ai_run(ctx, in, nin, &out, 1))
      {
        ok = FALSE;
        break;
      }
      DT_OMP_FOR()
      for(int y = 0; y < _RF_TILE; y++)
        for(int x = 0; x < _RF_TILE; x++)
        {
          const float wt = _rf_ramp(x) * _rf_ramp(y);
          const size_t i = (size_t)(y0 + y) * w + x0 + x;
          for(int c = 0; c < 3; c++) acc[i * 3 + c] += wt * tout[c * tpix + (size_t)y * _RF_TILE + x];
          wsum[i] += wt;
        }
      g_atomic_int_set(&_plane_done, ++ran * 1000 / (nx * ny));
    }
  // every tile over the area is in: its photosites have their final value
  if(ok && pass == 0 && job->qx + job->qw <= w && job->qy + job->qh <= h)
  {
    const int cx = meta->crop_x, cy = meta->crop_y;
    uint16_t *data = g_try_malloc((size_t)job->qw * job->qh * sizeof(uint16_t));
    if(data)
    {
      DT_OMP_FOR()
      for(int y = 0; y < job->qh; y++)
        for(int x = 0; x < job->qw; x++)
        {
          const size_t i = (size_t)(y + job->qy) * w + x + job->qx;
          const int c = FCxtrans(y + job->qy + cy, x + job->qx + cx, NULL, meta->buf_dsc.xtrans);
          const float v = wsum[i] > 0.0f ? acc[i * 3 + c] / (wsum[i] * k) : 0.0f;
          data[(size_t)y * job->qw + x] = (uint16_t)lrintf(CLAMP(v, 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
        }
      _plane_quick_raw(job, src, W, w, h, data);
      g_free(data);
    }
  }
  }
  dt_ai_unload_model(ctx);
  dt_free_align(rgba);
  dt_free_align(tin);
  dt_free_align(tout);
  if(ok)
  {
    DT_OMP_FOR()
    for(size_t i = 0; i < npix; i++)
      for(int c = 0; c < 3; c++) acc[i * 3 + c] = wsum[i] > 0.0f ? acc[i * 3 + c] / (wsum[i] * k) : 0.0f;
  }
  dt_free_align(wsum);
  if(!ok)
  {
    dt_free_align(acc);
    if(!*err && !g_atomic_int_get(&_plane_cancel))
      *err = g_strdup("the X-Trans model failed on this photo");
    return NULL;
  }
  *ow = w;
  *oh = h;
  return acc;
}

// the progress lines start, and `aidenoise_cancel` may stop the work
static void _plane_begin(_denoise_job_t *job, _plane_progress_t *pr, GThread **reporter)
{
  *pr = (_plane_progress_t){ .out = job->reply, .tag = job->tag };
  *reporter = job->reply && job->tag ? g_thread_new("aidenoise progress", _plane_progress_run, pr) : NULL;
}

// whether the work was cancelled
static gboolean _plane_end(_plane_progress_t *pr, GThread *reporter)
{
  if(reporter)
  {
    g_atomic_int_set(&pr->stop, 1);
    g_thread_join(reporter);
  }
  return g_atomic_int_get(&_plane_cancel) != 0;
}

// darktable's Bayer denoise reports its progress only through a darktable
// job shown by its control loop, which the engine does not run. it first copies the raw into the output,
// then writes each tile's interior as it goes, tile row by tile row
// (restore_raw_bayer.c). the progress is the share of a grid of 4x4 blocks
// where a pixel holds neither the value the output starts as (one no raw
// reaches) nor the raw's own: the model has been there. highlights near the
// white point, which the copy clips, are left out
#define _BAYER_UNSET 0xFFFF
#define _BAYER_GRID 48
typedef struct
{
  const uint16_t *cfa;
  const float *src;
  float white;
  int W, x0, y0, w, h;
  gint stop;
} _bayer_watch_t;

static gpointer _bayer_watch_run(gpointer data)
{
  _bayer_watch_t *bw = data;
  while(!g_atomic_int_get(&bw->stop))
  {
    int written = 0;
    for(int j = 0; j < _BAYER_GRID; j++)
      for(int i = 0; i < _BAYER_GRID; i++)
      {
        const int y0 = bw->y0 + (int)(((double)j + 0.5) * bw->h / _BAYER_GRID);
        const int x0 = bw->x0 + (int)(((double)i + 0.5) * bw->w / _BAYER_GRID);
        gboolean done = FALSE;
        for(int y = y0; y < MIN(y0 + 4, bw->y0 + bw->h) && !done; y++)
          for(int x = x0; x < MIN(x0 + 4, bw->x0 + bw->w) && !done; x++)
          {
            const size_t k = (size_t)y * bw->W + x;
            const uint16_t v = ((const volatile uint16_t *)bw->cfa)[k];
            const float s = bw->src[k];
            done = v != _BAYER_UNSET && s < 0.9f * bw->white && v != (uint16_t)(MAX(s, 0.0f) + 0.5f);
          }
        written += done;
      }
    const int permille = written * 1000 / (_BAYER_GRID * _BAYER_GRID);
    if(permille > g_atomic_int_get(&_plane_done)) g_atomic_int_set(&_plane_done, MIN(permille, 999));
    g_usleep(250000);
  }
  return NULL;
}

// `plane`, `h`'s size, to the cache folder as `meta`'s file with `ext`,
// written whole or not at all; the file's name, or NULL
static gchar *_plane_store(const dt_image_t *meta, const char *entry, _plane_header_t *h, const uint16_t *plane,
                           const char *ext, uint64_t *generation)
{
  const size_t n = (size_t)h->width * h->height * h->channels;
  memcpy(h->magic, _PLANE_MAGIC, 8);
  char head[_PLANE_HEADER] = { 0 };
  memcpy(head, h, sizeof(*h));
  gchar *file = _plane_file_ext(meta->id, entry, generation, ext);
  gchar *dir = _plane_dir();
  // the process in the name: the app's engine and `immage process` share
  // the folder
  gchar *part = file ? g_strdup_printf("%s.%d.part", file, (int)getpid()) : NULL;
  FILE *f = part && !g_mkdir_with_parents(dir, 0700) ? g_fopen(part, "wb") : NULL;
  gboolean ok = f && fwrite(head, 1, sizeof(head), f) == sizeof(head)
       && fwrite(plane, sizeof(uint16_t), n, f) == n;
  if(f && fclose(f)) ok = FALSE;
  if(ok && g_rename(part, file)) ok = FALSE;
  if(!ok && part) g_unlink(part);
  g_free(part);
  g_free(dir);
  if(!ok) g_clear_pointer(&file, g_free);
  return file;
}

// detail recovery's thresholds, from the spread `sigma` of the difference
static void _plane_thresholds(_plane_header_t *h, const float sigma)
{
  for(int k = 0; k < DT_AIDENOISE_BANDS; k++) h->threshold[k] = sigma * dt_aidenoise_band_mul[k];
}

// the reply for a plane that is in the cache folder as `file`
static void _plane_reply(const dt_image_t *meta, const char *file, const uint64_t generation, const double seconds,
                         JsonBuilder *b)
{
  json_builder_set_member_name(b, "imgid");
  json_builder_add_int_value(b, meta->id);
  engine_add_string(b, "file", file);
  gchar *gen = g_strdup_printf("%016" PRIx64, generation);
  engine_add_string(b, "generation", gen);
  g_free(gen);
  json_builder_set_member_name(b, "seconds");
  json_builder_add_double_value(b, seconds);
}

// `plane` (freed here) to the cache folder as `meta`'s, with detail
// recovery's thresholds from `sigma`, and the reply
static gboolean _plane_write(const dt_image_t *meta, uint16_t *plane, const int pw, const int ph,
                             const int channels, const float sigma, const gint64 t0,
                             JsonBuilder *b, char **err)
{
  _plane_header_t h = { .width = pw, .height = ph, .channels = channels };
  _plane_thresholds(&h, sigma);
  uint64_t generation = 0;
  gchar *file = _plane_store(meta, "", &h, plane, ".plane", &generation);
  g_free(plane);
  if(!file)
  {
    *err = g_strdup("cannot write the denoise plane to the cache folder");
    return FALSE;
  }
  // the whole plane covers what the quick one did
  gchar *quick = _plane_file_ext(meta->id, "", NULL, ".quick");
  if(quick) g_unlink(quick);
  g_free(quick);
  _planes_forget(meta->id);
  g_mutex_lock(&_planes_lock);
  g_hash_table_remove(_planes_wanted, GINT_TO_POINTER(meta->id));
  g_mutex_unlock(&_planes_lock);
  _plane_reply(meta, file, generation, engine_ms_since(t0) / 1000.0, b);
  g_free(file);
  return TRUE;
}

static inline float _srgb_decode(const float v)
{
  const float c = CLAMP(v, 0.0f, 1.0f);
  return c <= 0.04045f ? c / 12.92f : powf((c + 0.055f) / 1.055f, 2.4f);
}

static inline float _srgb_encode(const float v)
{
  return v <= 0.0031308f ? 12.92f * MAX(v, 0.0f) : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
}

typedef struct
{
  uint16_t *plane;
  int width, height;
  gboolean quiet;   // the quick plane's rows: not the progress
} _plane_rows_t;

// dt_restore_process_tiled's rows, linear, back to the file's encoding; a
// cancel stops it
static int _plane_rgb_row(const float *scanline, const int out_w, const int y, void *data)
{
  _plane_rows_t *r = data;
  if(g_atomic_int_get(&_plane_cancel)) return 1;
  if(!r->quiet) g_atomic_int_set(&_plane_done, (int)((y + 1) * 1000LL / r->height));
  uint16_t *row = r->plane + (size_t)y * r->width * 3;
  for(int k = 0; k < out_w * 3; k++)
  {
    row[k] = (uint16_t)lrintf(CLAMP(_srgb_encode(scanline[k]), 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
  }
  return 0;
}

// the RGB model shifts brightness and color a little (a gray photo comes back
// tinted): the difference between the photo and the plane, averaged over
// blocks of 32 pixels, where the noise in it averages out, and smoothed over
// their neighbors, is put back into the plane. what is left of the
// difference is the noise
#define _BIAS_BLOCK 32
static void _plane_rgb_unbias(uint16_t *plane, const float *lin, const int W, const int H)
{
  const int gw = (W + _BIAS_BLOCK - 1) / _BIAS_BLOCK, gh = (H + _BIAS_BLOCK - 1) / _BIAS_BLOCK;
  float *grid = g_try_malloc0((size_t)gw * gh * 3 * sizeof(float));
  float *smooth = g_try_malloc0((size_t)gw * gh * 3 * sizeof(float));
  if(!grid || !smooth)
  {
    g_free(grid);
    g_free(smooth);
    return;
  }
  DT_OMP_FOR()
  for(int gy = 0; gy < gh; gy++)
    for(int gx = 0; gx < gw; gx++)
    {
      double acc[3] = { 0.0, 0.0, 0.0 };
      int n = 0;
      for(int y = gy * _BIAS_BLOCK; y < MIN(H, (gy + 1) * _BIAS_BLOCK); y++)
        for(int x = gx * _BIAS_BLOCK; x < MIN(W, (gx + 1) * _BIAS_BLOCK); x++, n++)
        {
          const size_t k = (size_t)y * W + x;
          for(int c = 0; c < 3; c++)
            acc[c] += _srgb_encode(lin[k * 4 + c]) - plane[k * 3 + c] / DT_AIDENOISE_PLANE_SCALE;
        }
      for(int c = 0; c < 3; c++) grid[((size_t)gy * gw + gx) * 3 + c] = n ? (float)(acc[c] / n) : 0.0f;
    }
  DT_OMP_FOR()
  for(int gy = 0; gy < gh; gy++)
    for(int gx = 0; gx < gw; gx++)
    {
      float acc[3] = { 0.0f, 0.0f, 0.0f };
      int n = 0;
      for(int dy = -1; dy <= 1; dy++)
        for(int dx = -1; dx <= 1; dx++)
        {
          const int yy = gy + dy, xx = gx + dx;
          if(yy < 0 || yy >= gh || xx < 0 || xx >= gw) continue;
          for(int c = 0; c < 3; c++) acc[c] += grid[((size_t)yy * gw + xx) * 3 + c];
          n++;
        }
      for(int c = 0; c < 3; c++) smooth[((size_t)gy * gw + gx) * 3 + c] = acc[c] / n;
    }
  DT_OMP_FOR()
  for(int y = 0; y < H; y++)
  {
    const float fy = CLAMP((y + 0.5f) / _BIAS_BLOCK - 0.5f, 0.0f, gh - 1.0f);
    const int y0 = (int)fy, y1 = MIN(y0 + 1, gh - 1);
    const float wy = fy - y0;
    for(int x = 0; x < W; x++)
    {
      const float fx = CLAMP((x + 0.5f) / _BIAS_BLOCK - 0.5f, 0.0f, gw - 1.0f);
      const int x0 = (int)fx, x1 = MIN(x0 + 1, gw - 1);
      const float wx = fx - x0;
      uint16_t *const px = plane + ((size_t)y * W + x) * 3;
      for(int c = 0; c < 3; c++)
      {
        const float b = (1 - wy) * ((1 - wx) * smooth[((size_t)y0 * gw + x0) * 3 + c] + wx * smooth[((size_t)y0 * gw + x1) * 3 + c])
                        + wy * ((1 - wx) * smooth[((size_t)y1 * gw + x0) * 3 + c] + wx * smooth[((size_t)y1 * gw + x1) * 3 + c]);
        const float v = px[c] / DT_AIDENOISE_PLANE_SCALE + b;
        px[c] = (uint16_t)lrintf(CLAMP(v, 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
      }
    }
  }
  g_free(grid);
  g_free(smooth);
}

// the plane of a photo that is not a raw: the RGB model's result for every
// pixel, in the module's input space, which is the decoded file (0-1, with
// its own transfer curve). the model takes linear values and encodes them as
// sRGB itself, so they are decoded as sRGB first and encoded again after:
// the model sees the file's numbers
// ------------------------------------------------------- the quick plane
// the area in view is prepared before the rest, so the photo shows the
// result in a second or two rather than after the whole photo. the model
// reads _QUICK_PAD more on each side, so the area's edges match the whole
// plane's; the area itself keeps _QUICK_MARGIN around the view, for small
// pans. a view of more than _QUICK_MAX of the photo has no quick plane: it
// would take nearly as long as the whole
#define _QUICK_PAD 64
#define _QUICK_MARGIN 128
#define _QUICK_MAX 0.4

// the area the main pipe last rendered, mapped back through the modules
// after aidenoise into its input, in the plane's full size (`fw` x `fh`),
// with the margin, into `job`. the module's own processed area will not do:
// highlight reconstruction reads the whole raw at any zoom. on the main
// loop, which renders
static void _plane_view(_denoise_job_t *job, const int fw, const int fh)
{
  job->qw = 0;
  if(!_s.open || _s.pipeless || _s.imgid != job->meta.id || fw <= 0 || fh <= 0) return;
  session_pipe_ready();
  const dt_dev_pixelpipe_iop_t *aidn = NULL, *last = NULL;
  for(const GList *l = _s.pipe.nodes; l; l = g_list_next(l))
  {
    const dt_dev_pixelpipe_iop_t *p = l->data;
    if(!p->enabled || !p->module) continue;
    if(!strcmp(p->module->op, "aidenoise")) aidn = p;
    last = p;
  }
  if(!aidn || !last) return;
  const dt_iop_roi_t *roi = &last->processed_roi_out;
  const float s = roi->scale > 0.0f ? roi->scale : 1.0f;
  if(roi->width <= 0 || roi->height <= 0) return;
  // points around the view's edge: lens corrections and rotation bend it
  enum { N = 5 };
  float pts[4 * N * 2];
  int n = 0;
  for(int k = 0; k < N; k++)
  {
    const float t = (float)k / (N - 1);
    const float x = roi->x + t * roi->width, y = roi->y + t * roi->height;
    const float xs[4] = { x, x, roi->x, roi->x + roi->width };
    const float ys[4] = { roi->y, roi->y + roi->height, y, y };
    for(int e = 0; e < 4; e++)
    {
      pts[n * 2] = xs[e] / s;
      pts[n * 2 + 1] = ys[e] / s;
      n++;
    }
  }
  if(!dt_dev_distort_backtransform_plus(&_s.dev, &_s.pipe, aidn->module->iop_order,
                                        DT_DEV_TRANSFORM_DIR_FORW_EXCL, pts, n))
    return;
  float x0 = FLT_MAX, y0 = FLT_MAX, x1 = -FLT_MAX, y1 = -FLT_MAX;
  for(int k = 0; k < n; k++)
  {
    if(!isfinite(pts[k * 2]) || !isfinite(pts[k * 2 + 1])) return;
    x0 = fminf(x0, pts[k * 2]);
    x1 = fmaxf(x1, pts[k * 2]);
    y0 = fminf(y0, pts[k * 2 + 1]);
    y1 = fmaxf(y1, pts[k * 2 + 1]);
  }
  const int qx0 = MAX(0, (int)x0 - _QUICK_MARGIN), qy0 = MAX(0, (int)y0 - _QUICK_MARGIN);
  const int qx1 = MIN(fw, (int)ceilf(x1) + _QUICK_MARGIN), qy1 = MIN(fh, (int)ceilf(y1) + _QUICK_MARGIN);
  if(qx1 <= qx0 || qy1 <= qy0 || (double)(qx1 - qx0) * (qy1 - qy0) > _QUICK_MAX * fw * fh) return;
  job->qx = qx0;
  job->qy = qy0;
  job->qw = qx1 - qx0;
  job->qh = qy1 - qy0;
}

// the quick plane to the cache folder, and a progress line with `partial`
// for the page to render with it (aidenoiseQueue.ts)
static void _plane_quick_store(_denoise_job_t *job, _plane_header_t *h, const uint16_t *data)
{
  gchar *file = _plane_store(&job->meta, "", h, data, ".quick", NULL);
  if(!file) return;
  g_free(file);
  _planes_forget(job->meta.id);
  if(!job->reply || !job->tag) return;
  const int permille = g_atomic_int_get(&_plane_done);
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, job->tag);
  json_builder_set_member_name(b, "progress");
  json_builder_add_boolean_value(b, TRUE);
  json_builder_set_member_name(b, "done");
  json_builder_add_double_value(b, permille < 0 ? 0.0 : permille / 1000.0);
  json_builder_set_member_name(b, "partial");
  json_builder_add_boolean_value(b, TRUE);
  json_builder_end_object(b);
  engine_reply(job->reply, b);
  g_object_unref(b);
}

// a raw's quick plane from `data` (job's area, one value per photosite in
// rawprepare's scale), its thresholds from the area as _plane_do takes them
// from the whole
static void _plane_quick_raw(_denoise_job_t *job, const float *src, const int W, const int fw,
                             const int fh, const uint16_t *data)
{
  const dt_image_t *meta = &job->meta;
  const int cx = meta->crop_x, cy = meta->crop_y;
  double sum = 0.0, sum2 = 0.0;
  DT_OMP_FOR(reduction(+ : sum, sum2))
  for(int y = 0; y < job->qh; y++)
    for(int x = 0; x < job->qw; x++)
    {
      const int sx = x + job->qx + cx, sy = y + job->qy + cy;
      const float d = dt_aidenoise_vst(_plane_norm(meta, sx, sy, src[(size_t)sy * W + sx]))
                      - dt_aidenoise_vst(data[(size_t)y * job->qw + x] / DT_AIDENOISE_PLANE_SCALE);
      sum += d;
      sum2 += (double)d * d;
    }
  const double n = (double)job->qw * job->qh, mean = sum / n;
  _plane_header_t h = { .width = job->qw, .height = job->qh, .channels = 1, .x = job->qx, .y = job->qy,
                        .full_width = fw, .full_height = fh };
  _plane_thresholds(&h, (float)sqrt(fmax(0.0, sum2 / n - mean * mean)));
  _plane_quick_store(job, &h, data);
}

// a Bayer raw's plane over one area: the model over it and its pad only, as a
// raw of their size. the offset is kept even, so the color pattern and the
// black levels per photosite stay as the whole raw has them. g_free() it;
// NULL when it cannot be made
static uint16_t *_plane_area_bayer(const dt_image_t *meta, const float *src, const int W, const int fw,
                                   const int fh, const int ax, const int ay, const int aw, const int ah)
{
  const int cx = meta->crop_x, cy = meta->crop_y;
  int sx0 = MAX(cx, ax + cx - _QUICK_PAD), sy0 = MAX(cy, ay + cy - _QUICK_PAD);
  sx0 -= sx0 & 1;
  sy0 -= sy0 & 1;
  // an odd end takes a row or column of the margin, or, with none there, ends
  // one short, where the photosite of the same color two before stands in
  const int sx1 = MIN(cx + fw, ax + aw + cx + _QUICK_PAD);
  const int sy1 = MIN(cy + fh, ay + ah + cy + _QUICK_PAD);
  int sw = sx1 - sx0, sh = sy1 - sy0;
  if(sw & 1) sw += sx1 < meta->width ? 1 : -1;
  if(sh & 1) sh += sy1 < meta->height ? 1 : -1;
  if(sw < 2 || sh < 2) return NULL;
  float *sub = g_try_malloc((size_t)sw * sh * sizeof(float));
  uint16_t *cfa = g_try_malloc((size_t)sw * sh * sizeof(uint16_t));
  uint16_t *data = g_try_malloc((size_t)aw * ah * sizeof(uint16_t));
  gboolean ok = sub && cfa && data;
  if(ok)
  {
    for(int y = 0; y < sh; y++)
      memcpy(sub + (size_t)y * sw, src + (size_t)(y + sy0) * W + sx0, sw * sizeof(float));
    dt_image_t m = *meta;
    m.width = m.p_width = sw;
    m.height = m.p_height = sh;
    m.crop_x = m.crop_y = m.crop_right = m.crop_bottom = 0;
    ok = !dt_restore_raw_bayer(_dn.ctx, &m, sub, sw, sh, cfa, 1.0f, _plane_job) && !g_atomic_int_get(&_plane_cancel);
  }
  if(ok)
    DT_OMP_FOR()
    for(int y = 0; y < ah; y++)
      for(int x = 0; x < aw; x++)
      {
        int sx = x + ax + cx, sy = y + ay + cy;
        if(sx - sx0 >= sw) sx -= 2;
        if(sy - sy0 >= sh) sy -= 2;
        const float v = _plane_norm(meta, sx, sy, cfa[(size_t)(sy - sy0) * sw + sx - sx0]);
        data[(size_t)y * aw + x] = (uint16_t)lrintf(CLAMP(v, 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
      }
  else
    g_clear_pointer(&data, g_free);
  g_free(sub);
  g_free(cfa);
  return data;
}

static void _plane_quick_bayer(_denoise_job_t *job, const float *src, const int W, const int fw, const int fh)
{
  uint16_t *data = _plane_area_bayer(&job->meta, src, W, fw, fh, job->qx, job->qy, job->qw, job->qh);
  if(data) _plane_quick_raw(job, src, W, fw, fh, data);
  g_free(data);
}

// a photo that is not a raw: the RGB model over one area and its pad, from
// `in`, the whole photo, linear or still `encoded` as the file has it. three
// values a pixel, g_free() them; `sigma`, when given, is the spread of the
// brightness difference there
static uint16_t *_plane_area_rgb(dt_restore_context_t *ctx, const float *in, const gboolean encoded, const int W,
                                 const int H, const int ax, const int ay, const int aw, const int ah, float *sigma)
{
  const int x0 = MAX(0, ax - _QUICK_PAD), y0 = MAX(0, ay - _QUICK_PAD);
  const int sw = MIN(W, ax + aw + _QUICK_PAD) - x0, sh = MIN(H, ay + ah + _QUICK_PAD) - y0;
  float *sub = dt_alloc_align_float((size_t)sw * sh * 4);
  uint16_t *plane = g_try_malloc((size_t)sw * sh * 3 * sizeof(uint16_t));
  uint16_t *data = g_try_malloc((size_t)aw * ah * 3 * sizeof(uint16_t));
  _plane_rows_t rows = { .plane = plane, .width = sw, .height = sh, .quiet = TRUE };
  gboolean ok = sub && plane && data;
  if(ok)
  {
    for(int y = 0; y < sh; y++)
    {
      const float *from = in + ((size_t)(y + y0) * W + x0) * 4;
      float *to = sub + (size_t)y * sw * 4;
      if(encoded) for(int k = 0; k < sw * 4; k++) to[k] = _srgb_decode(from[k]);
      else memcpy(to, from, (size_t)sw * 4 * sizeof(float));
    }
    ok = !dt_restore_process_tiled(ctx, sub, sw, sh, 1, _plane_rgb_row, &rows, _plane_job);
  }
  if(ok)
  {
    _plane_rgb_unbias(plane, sub, sw, sh);
    const int ox = ax - x0, oy = ay - y0;
    double sum = 0.0, sum2 = 0.0;
    for(int y = 0; y < ah; y++)
    {
      memcpy(data + (size_t)y * aw * 3, plane + ((size_t)(y + oy) * sw + ox) * 3, (size_t)aw * 3 * sizeof(uint16_t));
      for(int x = 0; x < aw; x++)
      {
        const float *i = sub + ((size_t)(y + oy) * sw + x + ox) * 4;
        const uint16_t *o = data + ((size_t)y * aw + x) * 3;
        const float d = (_srgb_encode(i[0]) + _srgb_encode(i[1]) + _srgb_encode(i[2])) / 3.0f
                        - (o[0] + o[1] + o[2]) / (3.0f * DT_AIDENOISE_PLANE_SCALE);
        sum += d;
        sum2 += (double)d * d;
      }
    }
    const double n = (double)aw * ah, mean = sum / n;
    if(sigma) *sigma = (float)sqrt(fmax(0.0, sum2 / n - mean * mean));
  }
  else
    g_clear_pointer(&data, g_free);
  dt_free_align(sub);
  g_free(plane);
  return data;
}

static void _plane_quick_rgb(_denoise_job_t *job, dt_restore_context_t *ctx, const float *lin,
                             const int W, const int H)
{
  float sigma = 0.0f;
  uint16_t *data = _plane_area_rgb(ctx, lin, FALSE, W, H, job->qx, job->qy, job->qw, job->qh, &sigma);
  if(!data) return;
  _plane_header_t h = { .width = job->qw, .height = job->qh, .channels = 3, .x = job->qx, .y = job->qy,
                        .full_width = W, .full_height = H };
  _plane_thresholds(&h, sigma);
  _plane_quick_store(job, &h, data);
  g_free(data);
}

static gboolean _plane_rgb_do(_denoise_job_t *job, JsonBuilder *b, char **err)
{
  const gint64 t0 = g_get_monotonic_time();
  const dt_image_t *meta = &job->meta;
  const int W = meta->width, H = meta->height;
  dt_restore_context_t *ctx = _denoise_rgb_ctx(err);
  if(!ctx) return FALSE;
  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, meta->id, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  const gboolean usable = mbuf.buf && mbuf.width == W && mbuf.height == H
                          && meta->buf_dsc.datatype == TYPE_FLOAT && meta->buf_dsc.channels == 4;
  const size_t n = (size_t)W * H;
  float *lin = usable ? dt_alloc_align_float(n * 4) : NULL;
  if(lin)
  {
    const float *const in = (const float *)mbuf.buf;
    DT_OMP_FOR()
    for(size_t k = 0; k < n * 4; k++) lin[k] = _srgb_decode(in[k]);
  }
  dt_mipmap_cache_release(&mbuf);
  if(!lin)
  {
    *err = g_strdup(usable ? "not enough memory for AI denoise" : "cannot read the photo");
    return FALSE;
  }

  _plane_progress_t pr = { 0 };
  GThread *reporter = NULL;
  _plane_begin(job, &pr, &reporter);
  if(job->qw > 0) _plane_quick_rgb(job, ctx, lin, W, H);
  uint16_t *plane = g_try_malloc(n * 3 * sizeof(uint16_t));
  _plane_rows_t rows = { .plane = plane, .width = W, .height = H };
  const gboolean ok = plane && !dt_restore_process_tiled(ctx, lin, W, H, 1, _plane_rgb_row, &rows, _plane_job);
  const gboolean cancelled = _plane_end(&pr, reporter);
  if(!ok)
  {
    dt_free_align(lin);
    g_free(plane);
    *err = g_strdup(cancelled ? "cancelled" : "the denoise model failed on this photo");
    return FALSE;
  }

  _plane_rgb_unbias(plane, lin, W, H);

  // detail recovery's thresholds, from the spread of the brightness
  // difference over the whole photo (as the module takes it back)
  double sum = 0.0, sum2 = 0.0;
  DT_OMP_FOR(reduction(+ : sum, sum2))
  for(size_t k = 0; k < n; k++)
  {
    const float *i = lin + k * 4;
    const uint16_t *o = plane + k * 3;
    const float d = (_srgb_encode(i[0]) + _srgb_encode(i[1]) + _srgb_encode(i[2])) / 3.0f
                    - (o[0] + o[1] + o[2]) / (3.0f * DT_AIDENOISE_PLANE_SCALE);
    sum += d;
    sum2 += (double)d * d;
  }
  dt_free_align(lin);
  const double mean = sum / n;
  const float sigma = (float)sqrt(fmax(0.0, sum2 / n - mean * mean));
  return _plane_write(meta, plane, W, H, 3, sigma, t0, b, err);
}

// what `job`'s photo is, and the model for it
static gboolean _plane_describe(_denoise_job_t *job, char **err)
{
  if(!job->read && !_denoise_describe(job->meta.id, &job->meta, err)) return FALSE;
  job->read = TRUE;
  job->rgb = _plane_rgb(&job->meta);
  job->cls = job->rgb ? DT_RESTORE_SENSOR_CLASS_UNSUPPORTED : dt_restore_classify_sensor(&job->meta);
  if(job->rgb || job->cls == DT_RESTORE_SENSOR_CLASS_BAYER || job->cls == DT_RESTORE_SENSOR_CLASS_XTRANS)
    return TRUE;
  *err = g_strdup("unsupported");
  return FALSE;
}

// TRUE, with the reply, when the plane with the removals `entry` is there
static gboolean _plane_done_before(const dt_image_t *meta, const char *entry, JsonBuilder *b)
{
  uint64_t generation = 0;
  gchar *done = _plane_file(meta->id, entry, &generation);
  const gboolean ok = done && g_file_test(done, G_FILE_TEST_IS_REGULAR);
  if(ok) _plane_reply(meta, done, generation, 0.0, b);
  g_free(done);
  return ok;
}

// the plane of the photo without its removals in place, which none of the
// pipes here may see
static gboolean _plane_whole(_denoise_job_t *job, JsonBuilder *b, char **err)
{
  // asked twice, as by an export while the page prepared it: done already
  if(_plane_done_before(&job->meta, "", b)) return TRUE;
  if(!g_atomic_int_get(&_plane_cancel) && !job->rgb && !_denoise_ctx(job->cls, err)) return FALSE;
  if(g_atomic_int_get(&_plane_cancel))
  {
    *err = g_strdup("cancelled");
    return FALSE;
  }
  if(job->rgb) return _plane_rgb_do(job, b, err);
  const gint64 t0 = g_get_monotonic_time();
  const dt_image_t *meta = &job->meta;
  const int W = meta->width, H = meta->height;
  const int cx = meta->crop_x, cy = meta->crop_y;
  const int pw = W - cx - meta->crop_right, ph = H - cy - meta->crop_bottom;
  if(pw <= 0 || ph <= 0)
  {
    *err = g_strdup("the raw has no image area");
    return FALSE;
  }
  float *src = _denoise_cfa(meta);
  if(!src)
  {
    *err = g_strdup("cannot read the raw");
    return FALSE;
  }

  _plane_progress_t pr = { 0 };
  GThread *reporter = NULL;
  _plane_begin(job, &pr, &reporter);

  uint16_t *plane = g_try_malloc((size_t)pw * ph * sizeof(uint16_t));
  gboolean ok = plane != NULL;
  if(ok && job->cls == DT_RESTORE_SENSOR_CLASS_BAYER)
  {
    if(job->qw > 0) _plane_quick_bayer(job, src, W, pw, ph);
    uint16_t *cfa = g_try_malloc((size_t)W * H * sizeof(uint16_t));
    _bayer_watch_t bw = { .cfa = cfa, .src = src, .white = (float)meta->raw_white_point,
                          .W = W, .x0 = cx, .y0 = cy, .w = pw, .h = ph };
    GThread *watch = NULL;
    if(cfa)
    {
      for(size_t k = 0; k < (size_t)W * H; k++) cfa[k] = _BAYER_UNSET;
      watch = g_thread_new("aidenoise bayer progress", _bayer_watch_run, &bw);
    }
    ok = cfa && !dt_restore_raw_bayer(_dn.ctx, meta, src, W, H, cfa, 1.0f, _plane_job);
    if(watch)
    {
      g_atomic_int_set(&bw.stop, 1);
      g_thread_join(watch);
    }
    // stopped, or cancelled as its last tile ran
    if(ok && g_atomic_int_get(&_plane_cancel)) ok = FALSE;
    if(ok)
      DT_OMP_FOR()
      for(int y = 0; y < ph; y++)
        for(int x = 0; x < pw; x++)
        {
          const float v = _plane_norm(meta, x + cx, y + cy, cfa[(size_t)(y + cy) * W + x + cx]);
          plane[(size_t)y * pw + x] = (uint16_t)lrintf(CLAMP(v, 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
        }
    g_free(cfa);
  }
  else if(ok && job->cls == DT_RESTORE_SENSOR_CLASS_XTRANS)
  {
    // RawForge's X-Trans model when it is there, else RawNIND's linear one,
    // denoise the demosaiced raw (camera RGB, in rawprepare's scale), and each photosite
    // takes its own colour back, as darktable's raw denoise preview does
    // (restore_raw_linear.c, dt_restore_raw_linear_preview_piped)
    float *rgb = NULL;
    int lw = 0, lh = 0;
    if(_rawforge_available())
      rgb = _rawforge_xtrans(job->snap, meta, job->qw > 0 ? job : NULL, src, W, NULL, &lw, &lh, err);
    else if(dt_restore_raw_linear(_dn.ctx, job->snap, &rgb, &lw, &lh, 1.0f, _plane_job))
      rgb = NULL;
    ok = rgb && lw == pw && lh == ph;
    if(ok)
      DT_OMP_FOR()
      for(int y = 0; y < ph; y++)
        for(int x = 0; x < pw; x++)
        {
          const int c = FCxtrans(y + cy, x + cx, NULL, meta->buf_dsc.xtrans);
          const float v = rgb[((size_t)y * pw + x) * 3 + c];
          plane[(size_t)y * pw + x] = (uint16_t)lrintf(CLAMP(v, 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
        }
    else if(rgb && (lw != pw || lh != ph))
      dt_print(DT_DEBUG_ALWAYS, "[aidenoise] linear result %dx%d, the raw's image area %dx%d", lw, lh, pw, ph);
    dt_free_align(rgb);
  }
  else if(ok)
  {
    ok = FALSE;
    *err = g_strdup("AI denoise works on Bayer and X-Trans raws only");
  }

  const gboolean cancelled = _plane_end(&pr, reporter);
  if(!ok)
  {
    g_free(src);
    g_free(plane);
    if(!*err) *err = g_strdup(cancelled ? "cancelled" : "the denoise model failed on this photo");
    return FALSE;
  }

  // detail recovery's thresholds: the spread of the difference over the
  // whole photo, so every zoom and export uses the same
  double sum = 0.0, sum2 = 0.0;
  DT_OMP_FOR(reduction(+ : sum, sum2))
  for(int y = 0; y < ph; y++)
    for(int x = 0; x < pw; x++)
    {
      const float s = _plane_norm(meta, x + cx, y + cy, src[(size_t)(y + cy) * W + x + cx]);
      const float d = dt_aidenoise_vst(s)
                      - dt_aidenoise_vst(plane[(size_t)y * pw + x] / DT_AIDENOISE_PLANE_SCALE);
      sum += d;
      sum2 += (double)d * d;
    }
  g_free(src);
  const double n = (double)pw * ph, mean = sum / n;
  const float sigma = (float)sqrt(fmax(0.0, sum2 / n - mean * mean));

  return _plane_write(meta, plane, pw, ph, 1, sigma, t0, b, err);
}

// with removals in place, the photo's whole plane with the area around each
// removal made again from the photo as it is now. the model reads a little
// beyond a photosite, so each area is _PATCH_GROW wider than its removal and
// fades into the whole plane over DT_AIDENOISE_FEATHER at its edges
#define _PATCH_GROW 112
static gboolean _plane_patch(_denoise_job_t *job, JsonBuilder *b, char **err)
{
  const gint64 t0 = g_get_monotonic_time();
  const dt_image_t *meta = &job->meta;
  const dt_airemove_params_t *removals = &job->removals;
  const int W = meta->width, H = meta->height, cx = meta->crop_x, cy = meta->crop_y;
  const int pw = W - cx - meta->crop_right, ph = H - cy - meta->crop_bottom;
  gchar *file = _plane_file(meta->id, "", NULL);
  _plane_t *whole = file ? _plane_map(file, meta->id, "") : NULL;
  g_free(file);
  const size_t n = (size_t)MAX(0, pw) * MAX(0, ph);
  uint16_t *plane = whole && whole->pub.width == pw && whole->pub.height == ph && whole->pub.channels == 1
    ? g_try_malloc(n * sizeof(uint16_t)) : NULL;
  _plane_header_t h = { .width = pw, .height = ph, .channels = 1 };
  if(plane)
  {
    memcpy(plane, whole->pub.data, n * sizeof(uint16_t));
    memcpy(h.threshold, whole->pub.threshold, sizeof(h.threshold));
  }
  if(whole) _plane_free(whole);
  float *src = plane ? _denoise_cfa(meta) : NULL;
  if(!src)
  {
    g_free(plane);
    *err = g_strdup("cannot read the raw or its denoise plane");
    return FALSE;
  }
  if(!removals_put(meta->id, removals, src, W, H))
  {
    g_free(src);
    g_free(plane);
    *err = g_strdup("removal_missing");
    return FALSE;
  }
  GArray *areas = g_array_new(FALSE, FALSE, sizeof(int));
  for(int k = 0; k < removals->count; k++)
  {
    const int32_t *r = removals->box + 4 * k;
    // a sidecar's box may lie anywhere
    if(r[0] < 0 || r[1] < 0 || r[2] < 1 || r[3] < 1 || r[0] > W - r[2] || r[1] > H - r[3]) continue;
    const int x0 = MAX(0, r[0] - cx - _PATCH_GROW), y0 = MAX(0, r[1] - cy - _PATCH_GROW);
    const int x1 = MIN(pw, r[0] - cx + r[2] + _PATCH_GROW), y1 = MIN(ph, r[1] - cy + r[3] + _PATCH_GROW);
    const int a[4] = { x0, y0, x1 - x0, y1 - y0 };
    if(a[2] > 0 && a[3] > 0) g_array_append_vals(areas, a, 4);
  }
  _plane_progress_t pr = { 0 };
  GThread *reporter = NULL;
  g_atomic_int_set(&_plane_done, 0);
  _plane_begin(job, &pr, &reporter);
  float *rgb = NULL;
  gboolean ok = TRUE;
  if(job->cls == DT_RESTORE_SENSOR_CLASS_XTRANS)
  {
    // the snapshot's own pipe puts the removals in
    int lw = 0, lh = 0;
    if(_rawforge_available())
      rgb = _rawforge_xtrans(job->snap, meta, NULL, src, W, areas, &lw, &lh, err);
    else
    {
      // without the whole plane, which its aidenoise would find
      ai_planes_hide(TRUE);
      if(dt_restore_raw_linear(_dn.ctx, job->snap, &rgb, &lw, &lh, 1.0f, _plane_job)) rgb = NULL;
      ai_planes_hide(FALSE);
    }
    ok = rgb && lw == pw && lh == ph;
  }
  for(guint k = 0; ok && k < areas->len; k += 4)
  {
    const int *a = &g_array_index(areas, int, k);
    uint16_t *data = rgb ? NULL : _plane_area_bayer(meta, src, W, pw, ph, a[0], a[1], a[2], a[3]);
    if(!(ok = rgb || data)) break;
    DT_OMP_FOR()
    for(int y = 0; y < a[3]; y++)
      for(int x = 0; x < a[2]; x++)
      {
        const int px = x + a[0], py = y + a[1];
        float d = DT_AIDENOISE_FEATHER;
        if(a[0] > 0) d = fminf(d, x);
        if(a[1] > 0) d = fminf(d, y);
        if(a[0] + a[2] < pw) d = fminf(d, a[2] - 1 - x);
        if(a[1] + a[3] < ph) d = fminf(d, a[3] - 1 - y);
        const float v = rgb
          ? CLAMP(rgb[((size_t)py * pw + px) * 3 + FCxtrans(py + cy, px + cx, NULL, meta->buf_dsc.xtrans)], 0.0f, 2.0f)
            * DT_AIDENOISE_PLANE_SCALE
          : data[(size_t)y * a[2] + x];
        uint16_t *const o = plane + (size_t)py * pw + px;
        *o = (uint16_t)lrintf(*o + d / DT_AIDENOISE_FEATHER * (v - *o));
      }
    g_free(data);
    if(!rgb) g_atomic_int_set(&_plane_done, (int)((k / 4 + 1) * 4000 / areas->len));
  }
  const gboolean cancelled = _plane_end(&pr, reporter);
  dt_free_align(rgb);
  g_array_unref(areas);
  g_free(src);
  if(cancelled) ok = FALSE;
  uint64_t generation = 0;
  file = ok ? _plane_store(meta, removals->entry, &h, plane, ".plane", &generation) : NULL;
  g_free(plane);
  if(!file)
  {
    if(!*err)
      *err = g_strdup(cancelled ? "cancelled" : ok ? "cannot write the denoise plane to the cache folder"
                                                   : "the denoise model failed on this photo");
    return FALSE;
  }
  _planes_forget(meta->id);
  g_mutex_lock(&_planes_lock);
  g_hash_table_remove(_planes_wanted, GINT_TO_POINTER(meta->id));
  g_mutex_unlock(&_planes_lock);
  _plane_reply(meta, file, generation, engine_ms_since(t0) / 1000.0, b);
  g_free(file);
  return TRUE;
}

static gboolean _plane_do(_denoise_job_t *job, JsonBuilder *b, char **err)
{
  if(!_plane_describe(job, err)) return FALSE;
  const gboolean patched = !job->rgb && job->removals.count > 0;
  if(patched && _plane_done_before(&job->meta, job->removals.entry, b)) return TRUE;
  // the whole plane's own reply is not this request's
  JsonBuilder *whole = patched ? json_builder_new() : NULL;
  if(whole) json_builder_begin_object(whole);
  removals_hide(TRUE);
  const gboolean ok = _plane_whole(job, whole ? whole : b, err);
  removals_hide(FALSE);
  g_clear_object(&whole);
  if(!ok || !patched) return ok;
  // the whole plane may have been there: then the model is not loaded yet
  if(!g_atomic_int_get(&_plane_cancel) && !_denoise_ctx(job->cls, err)) return FALSE;
  return _plane_patch(job, b, err);
}

// what _denoise_load does before it reads the photo, whose edit is saved
static gboolean _plane_request(dt_imgid_t *imgid, char **err)
{
  if(!*imgid && _s.open) *imgid = _s.imgid;
  if(!dt_is_valid_imgid(*imgid) || !dt_image_exists(*imgid))
  {
    *err = g_strdup(dt_is_valid_imgid(*imgid) ? "no such image" : "no image open");
    return FALSE;
  }
  if(g_atomic_pointer_get(&_dn_busy))
  {
    *err = ai_denoise_busy_error();
    return FALSE;
  }
  if(session_plugin_unreadable(*imgid, err)) return FALSE;
  return !(_s.open && *imgid == _s.imgid && _s.unsaved && !_s.before) || session_save(err);
}

// prepare the plane of `imgid` (the open photo with 0) on the denoise
// thread; the reply comes with the tag, progress lines before it
gboolean ai_plane_prepare(const dt_imgid_t imgid, const gint64 tag, JsonBuilder *b, char **err)
{
  if(!tag)
  {
    *err = g_strdup("aidenoise_prepare needs a tag");
    return FALSE;
  }
  _denoise_job_t *job = g_new0(_denoise_job_t, 1);
  job->tag = tag;
  job->plane = TRUE;
  job->strength = 1.0f;
  dt_imgid_t id = imgid;
  if(!_plane_request(&id, err))
  {
    g_free(job);
    return FALSE;
  }
  job->meta.id = id;
  // the request saved the open photo's edit
  removals_of_image(id, &job->removals);
  // the open photo is decoded: what it is, and the area in view, which goes
  // first. RawNIND's linear X-Trans model runs on the whole photo in one go
  // (dt_restore_raw_linear), so it has no quick plane. any other photo is
  // read on the denoise thread, as decoding it here would hold up the editor
  if(_s.open && !_s.pipeless && id == _s.imgid)
  {
    if(!_plane_describe(job, err))
    {
      g_free(job);
      return FALSE;
    }
    const dt_image_t *m = &job->meta;
    if(job->rgb)
      _plane_view(job, m->width, m->height);
    else if(job->cls == DT_RESTORE_SENSOR_CLASS_BAYER || _rawforge_available())
      _plane_view(job, m->width - m->crop_x - m->crop_right, m->height - m->crop_y - m->crop_bottom);
  }
  // the X-Trans models demosaic through the photo's history; a snapshot keeps
  // that steady while the photo is edited
  if(!job->read || job->cls == DT_RESTORE_SENSOR_CLASS_XTRANS)
  {
    job->snap = library_snapshot(id);
    if(!dt_is_valid_imgid(job->snap))
    {
      g_free(job);
      *err = g_strdup("cannot copy the photo's edit");
      return FALSE;
    }
  }
  // from here a cancel reaches it, before its thread has it too
  g_atomic_int_set(&_plane_cancel, 0);
  g_atomic_int_set(&_plane_done, -1);
  g_atomic_int_set(&_plane_running, 1);
  _plane_tag = tag;
  g_mutex_lock(&_planes_lock);
  _plane_job = g_queue_pop_head(&_plane_jobs);
  g_mutex_unlock(&_planes_lock);
  eng_lock(&_denoise_pool_lock, ENG_LOCK_POOL);
  const gboolean queued = ai_denoise_pool != NULL;
  if(queued)
  {
    g_atomic_pointer_set(&_dn_busy, _DN_THREAD);
    g_thread_pool_push(ai_denoise_pool, job, NULL);
  }
  eng_unlock(&_denoise_pool_lock, ENG_LOCK_POOL);
  if(!queued)
  {
    _plane_finished();
    _denoise_job_free(job);
    *err = g_strdup("the engine is stopping");
    return FALSE;
  }
  json_builder_set_member_name(b, "imgid");
  json_builder_add_int_value(b, job->meta.id);
  return TRUE;
}

// stop the plane being prepared, if it is the one of request `tag` (any with
// 0): it may be an export's by now, which the page's Stop is not for
gboolean ai_plane_cancel(const gint64 tag, JsonBuilder *b, char **err)
{
  const gboolean running = g_atomic_int_get(&_plane_running) != 0 && (!tag || tag == _plane_tag);
  if(running)
  {
    g_mutex_lock(&_planes_lock);
    g_atomic_int_set(&_plane_cancel, 1);
    if(_plane_job) dt_control_job_cancel(_plane_job);
    g_mutex_unlock(&_planes_lock);
  }
  json_builder_set_member_name(b, "cancelled");
  json_builder_add_boolean_value(b, running);
  return TRUE;
}

// whether the photo's edit, as saved, has an aidenoise instance switched on:
// the last history item of each instance below history_end
static gboolean _plane_enabled(const dt_imgid_t imgid)
{
  // the open photo as it is now, saved or not: an export of it writes its
  // edit first (_cmd_export)
  if(_s.open && imgid == _s.imgid)
  {
    for(const GList *l = _s.dev.iop; l; l = g_list_next(l))
    {
      const dt_iop_module_t *m = l->data;
      if(m->enabled && !strcmp(m->op, "aidenoise")) return TRUE;
    }
    return FALSE;
  }
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT 1 FROM main.history AS h"
                              " WHERE h.imgid = ?1 AND h.operation = 'aidenoise' AND h.enabled = 1"
                              "   AND h.num = (SELECT MAX(h2.num) FROM main.history AS h2"
                              "                 WHERE h2.imgid = ?1 AND h2.operation = 'aidenoise'"
                              "                   AND h2.multi_priority = h.multi_priority"
                              "                   AND h2.num < (SELECT history_end FROM main.images WHERE id = ?1))"
                              " LIMIT 1", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  const gboolean on = sqlite3_step(stmt) == SQLITE_ROW;
  sqlite3_finalize(stmt);
  return on;
}

// the photo's pixels are denoised now (a shared DNG, enhance.c): its edit in
// place, which came with its raw's edit, goes off, or it would be denoised
// twice. nothing happens to a photo without one
void ai_inplace_off(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  dt_lock_image(imgid);
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "UPDATE main.history SET enabled = 0"
                              " WHERE imgid = ?1 AND operation = 'aidenoise' AND enabled != 0", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);
  const gboolean had = sqlite3_changes(dt_database_get(darktable.db)) > 0;
  dt_unlock_image(imgid);
  if(!had) return;
  dt_history_hash_write_from_history(imgid, DT_HISTORY_HASH_CURRENT);
  dt_mipmap_cache_remove(imgid);
  if(library_write_sidecar(imgid))
    fprintf(stderr, "[engine] could not write the sidecar of image %d without its AI Denoise edit\n", imgid);
}

// for each of `imgids`: "ready" (a plane for the photo as it is now),
// "missing" or "unsupported" (an HDR file or a monochrome raw), and whether a render asked for
// it, and whether its saved edit has AI Denoise on (`enabled`), which an
// export needs prepared first. a plane that became ready for the open photo
// clears the pipes' caches from the module on (main.c, _cmd_aidenoise_status), so the next
// render takes it
gboolean ai_plane_status(JsonArray *imgids, JsonBuilder *b, char **err)
{
  json_builder_set_member_name(b, "photos");
  json_builder_begin_array(b);
  const guint n = imgids ? json_array_get_length(imgids) : 0;
  for(guint k = 0; k < n; k++)
  {
    const dt_imgid_t imgid = json_array_get_int_element(imgids, k);
    const dt_image_t *img = dt_image_cache_get(imgid, 'r');
    // what the raw holds is known only once it is decoded (_denoise_source):
    // a Foveon or linear raw passing here fails at prepare as unsupported
    const gboolean rgb = _plane_rgb(img);
    const gboolean raw = (img && dt_image_is_raw(img) && !dt_image_is_monochrome(img)) || rgb;
    if(img) dt_image_cache_read_release(img);
    // a quick plane alone is not ready: the rest of the photo has none
    // one with the edit off is not looked for: that would read the size and
    // time of the original, for every photo of any export
    const gboolean enabled = _plane_enabled(imgid);
    dt_airemove_params_t removals = { 0 };
    if(raw && enabled && !rgb && !(_s.open && imgid == _s.imgid ? removals_of_open(&removals)
                                                                  : removals_of_image(imgid, &removals)))
      removals.entry[0] = 0;
    gchar *file = raw && enabled ? _plane_file(imgid, removals.entry, NULL) : NULL;
    const gboolean ready = file && g_file_test(file, G_FILE_TEST_IS_REGULAR);
    // asked for by what is about to use it: the limit takes others first
    if(ready) g_utime(file, NULL);
    g_free(file);
    g_mutex_lock(&_planes_lock);
    if(ready) _planes_unknown(imgid);
    const gboolean wanted = g_hash_table_contains(_planes_wanted, GINT_TO_POINTER(imgid));
    g_mutex_unlock(&_planes_lock);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "imgid");
    json_builder_add_int_value(b, imgid);
    engine_add_string(b, "state", !raw ? "unsupported" : ready ? "ready" : "missing");
    json_builder_set_member_name(b, "wanted");
    json_builder_add_boolean_value(b, wanted);
    json_builder_set_member_name(b, "enabled");
    json_builder_add_boolean_value(b, enabled);
    // which model it needs: darktable's RGB one for a photo that is not a raw
    json_builder_set_member_name(b, "rgb");
    json_builder_add_boolean_value(b, rgb);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  return TRUE;
}

// the cache folder's planes: their size, and with `limit_mb` the oldest
// removed until the rest fit; `clear` removes them all
gboolean ai_plane_cache(const gboolean clear, const gint64 limit_mb, JsonBuilder *b, char **err)
{
  gchar *dir = _plane_dir();
  GDir *d = g_dir_open(dir, 0, NULL);
  GArray *files = g_array_new(FALSE, FALSE, sizeof(struct { gchar *path; gint64 size, time; }));
  typedef struct { gchar *path; gint64 size, time; } entry_t;
  gint64 total = 0;
  const gchar *name;
  while(d && (name = g_dir_read_name(d)))
  {
    if(!g_str_has_suffix(name, ".plane") && !g_str_has_suffix(name, ".quick")) continue;
    gchar *path = g_build_filename(dir, name, NULL);
    GStatBuf st;
    if(g_stat(path, &st))
    {
      g_free(path);
      continue;
    }
    entry_t e = { path, (gint64)st.st_size, (gint64)st.st_mtime };
    g_array_append_val(files, e);
    total += e.size;
  }
  if(d) g_dir_close(d);
  // oldest use first
  for(guint i = 1; i < files->len; i++)
    for(guint j = i; j > 0 && g_array_index(files, entry_t, j).time < g_array_index(files, entry_t, j - 1).time; j--)
    {
      entry_t t = g_array_index(files, entry_t, j);
      g_array_index(files, entry_t, j) = g_array_index(files, entry_t, j - 1);
      g_array_index(files, entry_t, j - 1) = t;
    }
  const gint64 limit = clear ? 0 : limit_mb > 0 ? limit_mb * 1024 * 1024 : G_MAXINT64;
  int removed = 0;
  for(guint i = 0; i < files->len && total > limit; i++)
  {
    entry_t *e = &g_array_index(files, entry_t, i);
    if(!g_unlink(e->path))
    {
      total -= e->size;
      removed++;
    }
  }
  for(guint i = 0; i < files->len; i++) g_free(g_array_index(files, entry_t, i).path);
  const int count = (int)files->len - removed;
  g_array_free(files, TRUE);
  g_free(dir);
  if(removed) _planes_forget(NO_IMGID);
  json_builder_set_member_name(b, "bytes");
  json_builder_add_int_value(b, total);
  json_builder_set_member_name(b, "count");
  json_builder_add_int_value(b, count);
  json_builder_set_member_name(b, "removed");
  json_builder_add_int_value(b, removed);
  return TRUE;
}

// ------------------------------------------------------ the dialog's preview
// a crop about `size` pixels square centered on (u, v) of the edited photo,
// through its edit three times: as it is, denoised at full strength, and
// denoised with all of its texture given back. the client mixes them at the
// Amount and Detail. `inplace` takes the models the edit in place does, and
// photos that are not raws; without it, those of the DNG. `edits`, or NULL,
// are settings to try on top of the photo's own (_preview_edit). with `mask`,
// a module, all three are where that module acts (_preview_mask). a shared
// DNG's pixels are denoised already, so the piece is its base's, with the
// DNG's removals and through the DNG's edit, as a new amount rebuilds it.
//
// the denoised piece is kept, so that the same piece with another edit, as
// when Sharpening moves in the dialog, is rendered again without the model.
// all of it is on the main loop, which starts the denoise thread's jobs: with
// none running (_dn_busy, _denoise_load) the models are free here
typedef enum { _PV_LINEAR, _PV_BAYER, _PV_RAWFORGE, _PV_RGB } _preview_kind_t;

#define _PREVIEW_SLOP 32

static struct
{
  dt_imgid_t imgid;
  _preview_kind_t kind;
  int x, y, w, h;      // the area, in the plane's full size
  uint16_t *data;      // as a plane's
  gchar *filled;       // names the removals in it (_fills_t), NULL for none
} _pv = { .imgid = NO_IMGID };

// the removals the model is to see. a shared DNG's preview starts from its
// base, and their fills are the DNG's own samples, put onto the base's. those
// in place are denoised with the photo, as _plane_patch does, so the module
// that would put them back undenoised is hidden from the renders
typedef struct
{
  dt_imgid_t dng;
  uint8_t *at;   // enhance_preview_fills(), NULL for none
  dt_airemove_params_t inplace;   // count 0 for none
} _fills_t;

static gboolean _fills_any(const _fills_t *fills)
{
  return fills->at || fills->inplace.count > 0;
}

// `native`, the raw's samples as its file has them, with the fills
static gboolean _fills_native(const _fills_t *fills, const dt_image_t *meta, void *native)
{
  if(fills->inplace.count > 0)
  {
    if(meta->buf_dsc.channels != 1) return FALSE;
    if(meta->buf_dsc.datatype != TYPE_UINT16)
      return removals_put(meta->id, &fills->inplace, native, meta->width, meta->height);
    const size_t n = (size_t)meta->width * meta->height;
    uint16_t *const u = native;
    float *f = dt_alloc_align_float(n);
    if(!f) return FALSE;
    DT_OMP_FOR()
    for(size_t i = 0; i < n; i++) f[i] = u[i];
    const gboolean put = removals_put(meta->id, &fills->inplace, f, meta->width, meta->height);
    DT_OMP_FOR()
    for(size_t i = 0; i < n; i++) u[i] = (uint16_t)f[i];
    dt_free_align(f);
    return put;
  }
  if(!fills->at) return TRUE;
  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, fills->dng, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  // a shared DNG is one of a 16-bit mosaic (enhance.c)
  const gboolean ok = mbuf.buf && mbuf.width == meta->width && mbuf.height == meta->height
                      && meta->buf_dsc.datatype == TYPE_UINT16 && meta->buf_dsc.channels == 1;
  const uint16_t *const from = (const uint16_t *)mbuf.buf;
  uint16_t *const to = native;
  for(size_t i = 0; ok && i < (size_t)meta->width * meta->height; i++)
    if(fills->at[i]) to[i] = from[i];
  dt_mipmap_cache_release(&mbuf);
  return ok;
}

// a copy of the raw's samples with the fills. dt_free_align() it
static void *_preview_native(const dt_image_t *meta, const _fills_t *fills)
{
  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, meta->id, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  const size_t bytes = (size_t)meta->width * meta->height * meta->buf_dsc.channels
                       * (meta->buf_dsc.datatype == TYPE_UINT16 ? sizeof(uint16_t) : sizeof(float));
  void *buf = mbuf.buf && mbuf.width == meta->width && mbuf.height == meta->height ? dt_alloc_aligned(bytes) : NULL;
  if(buf) memcpy(buf, mbuf.buf, bytes);
  dt_mipmap_cache_release(&mbuf);
  if(buf && !_fills_native(fills, meta, buf))
  {
    dt_free_align(buf);
    buf = NULL;
  }
  return buf;
}

static void _preview_forget(void)
{
  g_clear_pointer(&_pv.data, g_free);
  _pv.imgid = NO_IMGID;
}

// the crop's place: (u, v) is on the edited photo, so its crop, rotation and
// lens geometry are undone. `x`, `y` are in the file's pixels
static void _preview_place(const dt_image_t *meta, const dt_imgid_t edit, const float u, const float v, const int cw, const int ch,
                           const int align, int *x, int *y)
{
  if(!dt_restore_display_to_sensor(edit, meta->width, meta->height, u, v, cw, ch, align, x, y)) return;
  // orientation alone, right for an uncropped photo
  const dt_image_orientation_t ori = dt_image_orientation(meta);
  const gboolean swap = (ori & ORIENTATION_SWAP_XY) != 0;
  const int fw = meta->width - meta->crop_x - meta->crop_right, fh = meta->height - meta->crop_y - meta->crop_bottom;
  const float dx = u * (swap ? fh : fw), dy = v * (swap ? fw : fh);
  float sx = swap ? dy : dx, sy = swap ? dx : dy;
  if(ori & ORIENTATION_FLIP_X) sx = fw - sx;
  if(ori & ORIENTATION_FLIP_Y) sy = fh - sy;
  *x = meta->crop_x + (int)sx - cw / 2;
  *y = meta->crop_y + (int)sy - ch / 2;
}

// the model over the area into _pv
static gboolean _preview_infer(const dt_image_t *meta, const _fills_t *fills, const _preview_kind_t kind, const int fw, const int fh,
                               const int ax, const int ay, const int aw, const int ah, char **err)
{
  if(_pv.data && _pv.imgid == meta->id && _pv.kind == kind && _pv.x == ax && _pv.y == ay && _pv.w == aw && _pv.h == ah)
    return TRUE;
  _preview_forget();
  g_atomic_int_set(&_plane_cancel, 0);
  uint16_t *data = NULL;
  if(kind == _PV_RGB)
  {
    dt_restore_context_t *ctx = _denoise_rgb_ctx(err);
    if(!ctx) return FALSE;
    dt_mipmap_buffer_t mbuf;
    dt_mipmap_cache_get(&mbuf, meta->id, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
    if(mbuf.buf && mbuf.width == meta->width && mbuf.height == meta->height && meta->buf_dsc.datatype == TYPE_FLOAT
       && meta->buf_dsc.channels == 4)
      data = _plane_area_rgb(ctx, (const float *)mbuf.buf, TRUE, fw, fh, ax, ay, aw, ah, NULL);
    dt_mipmap_cache_release(&mbuf);
  }
  else
  {
    float *src = _denoise_cfa(meta);
    if(src && _fills_any(fills))
    {
      void *filled = _preview_native(meta, fills);
      const gboolean u16 = meta->buf_dsc.datatype == TYPE_UINT16;
      for(size_t i = 0; filled && i < (size_t)meta->width * meta->height; i++)
        src[i] = u16 ? ((const uint16_t *)filled)[i] : ((const float *)filled)[i];
      if(!filled) g_clear_pointer(&src, g_free);
      dt_free_align(filled);
    }
    if(src && kind == _PV_BAYER)
      data = _plane_area_bayer(meta, src, meta->width, fw, fh, ax, ay, aw, ah);
    else if(src)
    {
      GArray *areas = g_array_new(FALSE, FALSE, sizeof(int));
      const int area[4] = { ax, ay, aw, ah };
      g_array_append_vals(areas, area, 4);
      int w = 0, h = 0;
      float *rgb = _rawforge_xtrans(meta->id, meta, NULL, src, meta->width, areas, &w, &h, err);
      if(rgb && w == fw && h == fh && (data = g_try_malloc((size_t)aw * ah * sizeof(uint16_t))))
        for(int y = 0; y < ah; y++)
          for(int x = 0; x < aw; x++)
          {
            const int c = FCxtrans(y + ay + meta->crop_y, x + ax + meta->crop_x, NULL, meta->buf_dsc.xtrans);
            const float v = rgb[((size_t)(y + ay) * w + x + ax) * 3 + c];
            data[(size_t)y * aw + x] = (uint16_t)lrintf(CLAMP(v, 0.0f, 2.0f) * DT_AIDENOISE_PLANE_SCALE);
          }
      dt_free_align(rgb);
      g_array_free(areas, TRUE);
    }
    g_free(src);
  }
  if(!data)
  {
    if(!*err) *err = g_strdup("the denoise model failed on this photo");
    return FALSE;
  }
  _pv.imgid = meta->id;
  _pv.kind = kind;
  _pv.x = ax;
  _pv.y = ay;
  _pv.w = aw;
  _pv.h = ah;
  _pv.data = data;
  return TRUE;
}

static int _float_order(const void *a, const void *b)
{
  const float x = *(const float *)a, y = *(const float *)b;
  return (x > y) - (x < y);
}

// the noise of an area of the file's pixels, after the square root: from the
// differences between neighbors of one color, by blocks, whose medians leave
// edges out. every `step`th block each way
static float _noise_level(const dt_image_t *meta, const void *native, const int x0, const int y0, const int w,
                          const int h, const int step)
{
  const gboolean rgb = meta->buf_dsc.channels == 4, u16 = meta->buf_dsc.datatype == TYPE_UINT16;
  const int gap = rgb ? 1 : meta->buf_dsc.filters == 9u ? 6 : 2, block = 32;
  double sum = 0.0;
  size_t count = 0;
  DT_OMP_FOR(reduction(+ : sum, count))
  for(int by = y0; by <= y0 + h - block; by += block * step)
    for(int bx = x0; bx <= x0 + w - block; bx += block * step)
    {
      float d[32 * 32];
      int n = 0;
      for(int y = by; y < by + block; y++)
        for(int x = bx; x < bx + block - 2 * gap; x++)
        {
          float v[3];
          for(int k = 0; k < 3; k++)
          {
            const size_t at = (size_t)y * meta->width + x + k * gap;
            const float *p = (const float *)native + (rgb ? at * 4 : at);
            v[k] = dt_aidenoise_vst(rgb ? (p[0] + p[1] + p[2]) / 3.0f
                                        : _plane_norm(meta, x + k * gap, y, u16 ? ((const uint16_t *)native)[at] : p[0]));
          }
          d[n++] = fabsf(v[0] - 2.0f * v[1] + v[2]);
        }
      qsort(d, n, sizeof(float), _float_order);
      sum += (double)d[n / 2] * d[n / 2];
      count++;
    }
  return count ? (float)sqrt(sum / count) : 0.0f;
}

// how much noisier the whole photo is than the area. a denoise takes its
// Detail thresholds from the whole photo's noise (_cfa_detail, the planes),
// and the preview has only the piece to measure what the model takes out
static float _noise_share(const dt_image_t *meta, const void *native, const int x, const int y, const int w, const int h)
{
  const gboolean rgb = meta->buf_dsc.channels == 4;
  const int cx = rgb ? 0 : meta->crop_x, cy = rgb ? 0 : meta->crop_y;
  const int fw = rgb ? meta->width : meta->width - cx - meta->crop_right;
  const int fh = rgb ? meta->height : meta->height - cy - meta->crop_bottom;
  const float piece = _noise_level(meta, native, x, y, w, h, 1), whole = _noise_level(meta, native, cx, cy, fw, fh, 3);
  return piece > 0.0f && whole > 0.0f ? CLAMP(whole / piece, 0.2f, 5.0f) : 1.0f;
}

// _pv's area put into `buf`, a copy of the file's pixels `native`, with its
// texture given back or not
static gboolean _preview_patch(const dt_image_t *meta, const void *native, void *buf, const gboolean detail)
{
  const gboolean rgb = _pv.kind == _PV_RGB, u16 = meta->buf_dsc.datatype == TYPE_UINT16;
  const uint16_t *const data = _pv.data;
  const int w = _pv.w, h = _pv.h, W = meta->width;
  const int ox = _pv.x + (rgb ? 0 : meta->crop_x), oy = _pv.y + (rgb ? 0 : meta->crop_y);
  const float scale = 1.0f / DT_AIDENOISE_PLANE_SCALE;
  float *t = NULL;
  if(detail)
  {
    if(!(t = dt_alloc_align_float((size_t)w * h))) return FALSE;
    DT_OMP_FOR()
    for(int y = 0; y < h; y++)
      for(int x = 0; x < w; x++)
      {
        const size_t i = (size_t)y * w + x, at = (size_t)(y + oy) * W + x + ox;
        if(rgb)
        {
          const float *a = (const float *)native + at * 4;
          const uint16_t *b = data + i * 3;
          t[i] = (a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]) * scale) / 3.0f;
        }
        else
        {
          const float raw = u16 ? ((const uint16_t *)native)[at] : ((const float *)native)[at];
          t[i] = dt_aidenoise_vst(_plane_norm(meta, x + ox, y + oy, raw)) - dt_aidenoise_vst(data[i] * scale);
        }
      }
    const float sigma = _spread(t, (size_t)w * h) * _noise_share(meta, native, ox, oy, w, h);
    if(rgb)
    {
      float threshold[DT_AIDENOISE_BANDS];
      for(int k = 0; k < DT_AIDENOISE_BANDS; k++) threshold[k] = sigma * dt_aidenoise_band_mul[k];
      dwt_denoise(t, w, h, DT_AIDENOISE_BANDS, threshold);
    }
    else if(!_cfa_texture(&t, w, h, sigma))
    {
      dt_free_align(t);
      return FALSE;
    }
  }
  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t i = (size_t)y * w + x, at = (size_t)(y + oy) * W + x + ox;
      if(rgb)
      {
        for(int c = 0; c < 3; c++) ((float *)buf)[at * 4 + c] = data[i * 3 + c] * scale + (t ? t[i] : 0.0f);
        continue;
      }
      float v = data[i] * scale;
      if(t) v = dt_aidenoise_ivst(dt_aidenoise_vst(v) + t[i]);
      v = CLAMPF(_plane_adc(meta, x + ox, y + oy, v), 0.0f, (float)meta->raw_white_point);
      if(u16) ((uint16_t *)buf)[at] = (uint16_t)(v + 0.5f);
      else ((float *)buf)[at] = v;
    }
  dt_free_align(t);
  return TRUE;
}

// a copy of the photo's edit with the dialog's own settings on top (`edits`:
// op, params, enabled and the instance's name, if any, each), so that trying them changes nothing of the
// photo. library_snapshot_drop() it
static dt_imgid_t _preview_edit(const dt_imgid_t imgid, JsonArray *edits, char **err)
{
  const dt_imgid_t snap = library_snapshot(imgid);
  if(!dt_is_valid_imgid(snap))
  {
    *err = g_strdup("cannot copy the photo's edit");
    return NO_IMGID;
  }
  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, snap);
  for(guint k = 0; !*err && k < json_array_get_length(edits); k++)
  {
    JsonObject *e = json_array_get_object_element(edits, k);
    const char *op = json_object_get_string_member_with_default(e, "op", "");
    const char *name = json_object_get_string_member_with_default(e, "instance", NULL);
    const gboolean on = json_object_get_boolean_member_with_default(e, "enabled", TRUE);
    dt_iop_module_t *mod = name ? NULL : dt_iop_get_module_by_op_priority(dev.iop, op, 0);
    for(GList *l = dev.iop; name && l && !mod; l = g_list_next(l))
    {
      dt_iop_module_t *m = l->data;
      if(!strcmp(m->op, op) && m->multi_name_hand_edited && !strcmp(m->multi_name, name)) mod = m;
    }
    if(name && !mod)
    {
      // made as masks_named_instance() makes it for the edit itself
      if(!on) continue;
      dt_iop_module_t *base = dt_iop_get_module_by_op_priority(dev.iop, op, 0);
      if(base && (mod = dt_dev_module_duplicate_ext(&dev, base, TRUE)))
      {
        g_strlcpy(mod->multi_name, name, sizeof(mod->multi_name));
        mod->multi_name_hand_edited = TRUE;
        dt_iop_reload_defaults(mod);
        memcpy(mod->params, mod->default_params, mod->params_size);
      }
    }
    if(!mod)
    {
      *err = g_strdup_printf("unknown module '%s'", op);
      break;
    }
    JsonObject *params = json_object_has_member(e, "params") ? json_object_get_object_member(e, "params") : NULL;
    GList *names = params ? json_object_get_members(params) : NULL;
    for(GList *n = names; n && !*err; n = g_list_next(n))
      session_write_field(mod, n->data, json_object_get_double_member(params, n->data), err);
    g_list_free(names);
    if(*err) break;
    mod->enabled = on;
    dt_dev_add_history_item_ext(&dev, mod, mod->enabled, TRUE);
  }
  if(!*err) dt_dev_write_history_ext(&dev, snap);
  dt_dev_cleanup(&dev);
  if(!*err) return snap;
  library_snapshot_drop(snap);
  return NO_IMGID;
}

// the piece at (x, y) of the file through the edit of `edit` into `out`
static gboolean _preview_render(const dt_image_t *meta, const _fills_t *fills, const dt_imgid_t edit, const int x, const int y, const int cw, const int ch,
                                float *out[3], int *w, int *h)
{
  void *native = _preview_native(meta, fills), *buf = native ? _preview_native(meta, fills) : NULL;
  gboolean ok = buf != NULL;
  // only now: the samples above come through the same door (removals_acquire)
  removals_hide(fills->inplace.count > 0);
  for(int k = 0; ok && k < 3; k++)
  {
    int rw = 0, rh = 0;
    ok = (!k || _preview_patch(meta, native, buf, k == 2))
         && !dt_restore_run_user_pipe_roi(edit, buf, meta->width, meta->height, x, y, cw, ch, &rw, &rh, &out[k])
         && (!k || (rw == *w && rh == *h));
    *w = rw;
    *h = rh;
  }
  removals_hide(FALSE);
  dt_free_align(buf);
  dt_free_align(native);
  return ok;
}

// where the module `op` ("sharpen", or "diffuse#sharpen" for the instance so
// named) acts in that piece, denoised: its own mask, all of it for a module
// without one, or none for one that is off. it is found in a pipe of its own,
// set up as dt_restore_run_user_pipe_roi() (restore.c) sets up the renders,
// which keeps no mask, at the same place and size (`w`, `h`). `out` is gray and
// linear, so that the client shows it as it shows a render
static float *_preview_mask(const dt_image_t *meta, const _fills_t *fills, const dt_imgid_t edit, const char *op,
                            const int x, const int y, const int cw, const int ch, int *w, int *h)
{
  void *native = _preview_native(meta, fills), *buf = native ? _preview_native(meta, fills) : NULL;
  if(!buf || !_preview_patch(meta, native, buf, FALSE))
  {
    dt_free_align(buf);
    dt_free_align(native);
    return NULL;
  }
  dt_free_align(native);

  float *out = NULL;
  const char *hash = strchr(op, '#');
  gchar *base = hash ? g_strndup(op, hash - op) : g_strdup(op);
  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, edit);
  dt_dev_pixelpipe_t pipe;
  if(!dt_dev_pixelpipe_init_export(&pipe, meta->width, meta->height, IMAGEIO_FLOAT, FALSE)) goto done;
  removals_hide(fills->inplace.count > 0);
  dt_dev_pixelpipe_set_icc(&pipe, DT_COLORSPACE_LIN_REC709, NULL, DT_INTENT_PERCEPTUAL);
  dt_ioppr_resync_modules_order(&dev);
  dt_dev_pixelpipe_set_input(&pipe, &dev, buf, meta->width, meta->height, 1.0f);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);
  pipe.store_all_raster_masks = TRUE;
  dt_dev_pixelpipe_iop_t *piece = NULL;
  for(GList *n = pipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *pc = n->data;
    if(dt_iop_module_is(pc->module, "rawdenoise")) pc->enabled = FALSE;
    if(!piece && !g_strcmp0(pc->module->op, base)
       && (hash ? pc->module->multi_name_hand_edited && !g_strcmp0(pc->module->multi_name, hash + 1)
                : pc->module->multi_priority == 0))
      piece = pc;
  }
  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(&pipe, &dev, meta->width, meta->height, &pw, &ph);
  pipe.processed_width = pw;
  pipe.processed_height = ph;
  float c[8] = { x, y, x + cw, y, x, y + ch, x + cw, y + ch };
  dt_dev_distort_transform_plus(&dev, &pipe, 0, DT_DEV_TRANSFORM_DIR_ALL_GEOMETRY, c, 4);
  float xs[4] = { c[0], c[2], c[4], c[6] }, ys[4] = { c[1], c[3], c[5], c[7] };
  qsort(xs, 4, sizeof(float), _float_order);
  qsort(ys, 4, sizeof(float), _float_order);
  const int rx = MAX(0, (int)ceilf(xs[1])), ry = MAX(0, (int)ceilf(ys[1]));
  const int rw = MIN(pw, (int)floorf(xs[2])) - rx, rh = MIN(ph, (int)floorf(ys[2])) - ry;
  const size_t n = rw > 0 && rh > 0 ? (size_t)rw * rh : 0;
  const gboolean on = piece && piece->enabled;
  const dt_develop_blend_params_t *bp = on ? piece->blendop_data : NULL;
  const gboolean masked = bp && bp->mask_mode > DEVELOP_MASK_ENABLED;
  float *mask = NULL, *pts = NULL;
  if(n && masked)
  {
    dt_dev_pixelpipe_process_no_gamma(&pipe, &dev, rx, ry, rw, rh, 1.0f);
    mask = piece->raster_masks ? g_hash_table_lookup(piece->raster_masks, GINT_TO_POINTER(BLEND_RASTER_ID)) : NULL;
    // the output's pixels as the module's, which a later lens or crop moves
    if(mask && (pts = g_try_malloc(2 * n * sizeof(float))))
    {
      for(size_t k = 0; k < n; k++)
      {
        pts[2 * k] = rx + k % rw + 0.5f;
        pts[2 * k + 1] = ry + k / rw + 0.5f;
      }
      dt_dev_distort_backtransform_plus(&dev, &pipe, piece->module->iop_order, DT_DEV_TRANSFORM_DIR_FORW_EXCL, pts, n);
    }
  }
  if(n && (!masked || pts)) out = g_try_malloc(3 * n * sizeof(float));
  if(out)
  {
    const dt_iop_roi_t roi = piece ? piece->processed_roi_out : (dt_iop_roi_t){ 0 };
    const float opacity = bp ? fmaxf(1e-3f, bp->opacity / 100.0f) : 1.0f;
    for(size_t k = 0; k < n; k++)
    {
      float v = on ? 1.0f : 0.0f;
      if(masked)
      {
        const int mx = CLAMP((int)floorf(pts[2 * k]) - roi.x, 0, roi.width - 1);
        const int my = CLAMP((int)floorf(pts[2 * k + 1]) - roi.y, 0, roi.height - 1);
        v = CLAMP(mask[(size_t)my * roi.width + mx] / opacity, 0.0f, 1.0f);
      }
      out[3 * k] = out[3 * k + 1] = out[3 * k + 2] = _srgb_decode(v);
    }
    *w = rw;
    *h = rh;
  }
  g_free(pts);
  removals_hide(FALSE);
  dt_dev_pixelpipe_cleanup(&pipe);
done:
  dt_dev_cleanup(&dev);
  dt_free_align(buf);
  g_free(base);
  return out;
}

// a sensor of the linear model for the DNG: darktable's own preview, and the
// texture taken from its two renders
static gboolean _preview_linear(const dt_image_t *meta, const _fills_t *fills, const dt_imgid_t edit, const float u, const float v, const int size, float *out[3],
                                int *w, int *h, char **err)
{
  if(_dn.imgid != meta->id || !_dn.linear || !_dn.full)
  {
    ai_denoise_forget();
    _dn.linear = TRUE;
    if(dt_restore_raw_linear_prepare(_dn.ctx, meta->id, &_dn.full, &_dn.fw, &_dn.fh)) ai_denoise_forget();
    if(!_dn.full)
    {
      *err = g_strdup("cannot read the raw");
      return FALSE;
    }
    if(fills->at)
    {
      float *dng = NULL;
      int dw = 0, dh = 0;
      const gboolean ok = !dt_restore_raw_linear_prepare(_dn.ctx, fills->dng, &dng, &dw, &dh) && dng
                          && dw == _dn.fw && dh == _dn.fh;
      for(int j = 0; ok && j < dh; j++)
        for(int i = 0; i < dw; i++)
          if(fills->at[(size_t)(j + meta->crop_y) * meta->width + i + meta->crop_x])
            memcpy(_dn.full + ((size_t)j * dw + i) * 3, dng + ((size_t)j * dw + i) * 3, 3 * sizeof(float));
      dt_free_align(dng);
      if(!ok)
      {
        ai_denoise_forget();
        *err = g_strdup("cannot read the enhanced DNG");
        return FALSE;
      }
    }
    _dn.imgid = meta->id;
  }
  const int most = dt_restore_get_tile_size(_dn.ctx) - 64;
  const int cw = MIN(MIN(size, most), _dn.fw), ch = MIN(MIN(size, most), _dn.fh);
  if(cw <= 0 || ch <= 0) return FALSE;
  int x = 0, y = 0;
  _preview_place(meta, edit, u, v, cw, ch, 1, &x, &y);
  // the linear buffer starts at rawprepare's crop
  x = CLAMP(x - meta->crop_x, 0, _dn.fw - cw);
  y = CLAMP(y - meta->crop_y, 0, _dn.fh - ch);
  // the full buffer has the removals in place: its own pipe put them in
  removals_hide(fills->inplace.count > 0);
  const gboolean failed = dt_restore_raw_linear_preview_piped(_dn.ctx, meta, edit, _dn.full, _dn.fw, _dn.fh, x, y,
                                                              cw, ch, &out[0], &out[1], w, h);
  removals_hide(FALSE);
  if(failed || !out[0] || !out[1] || *w <= 0 || *h <= 0)
    return FALSE;
  void *native = _preview_native(meta, fills);
  if(!native) return FALSE;
  const float share = _noise_share(meta, native, x + meta->crop_x, y + meta->crop_y, cw, ch);
  // that one takes the photo as it is from `edit`'s file: for a shared DNG the
  // DNG, denoised already, and without the removals in place
  if(fills->dng != meta->id || _fills_any(fills))
  {
    int rw = 0, rh = 0;
    g_clear_pointer(&out[0], g_free);
    removals_hide(fills->inplace.count > 0);
    const gboolean ok =
      !dt_restore_run_user_pipe_roi(edit, native, meta->width, meta->height, x + meta->crop_x, y + meta->crop_y,
                                       cw, ch, &rw, &rh, &out[0])
      && rw == *w && rh == *h;
    removals_hide(FALSE);
    if(!ok)
    {
      dt_free_align(native);
      return FALSE;
    }
  }
  dt_free_align(native);
  const size_t bytes = (size_t)*w * *h * 3 * sizeof(float);
  if(!(out[2] = g_try_malloc(bytes))) return FALSE;
  memcpy(out[2], out[1], bytes);
  // an X-Trans DNG is a mosaic again, and its texture is taken from that
  return _rgb_detail(out[0], out[2], *w, *h, 1.0f, 1.0f, meta->buf_dsc.filters == 9u, share);
}

typedef struct
{
  const dt_image_t *meta;
  const _fills_t *fills;
  _preview_kind_t kind;
  int fw, fh, ax, ay, aw, ah;
  char **err;
  gboolean ok;
} _infer_own_t;

typedef struct
{
  const dt_image_t *meta;
  const _fills_t *fills;
  dt_imgid_t edit;
  float u, v;
  int size;
  float **out;
  int *w, *h;
  char **err;
  gboolean ok;
} _linear_own_t;

static void _linear_own(gpointer data)
{
  _linear_own_t *own = data;
  own->ok = _preview_linear(own->meta, own->fills, own->edit, own->u, own->v, own->size, own->out, own->w, own->h,
                            own->err);
}

static void _infer_own(gpointer data)
{
  _infer_own_t *own = data;
  own->ok = _preview_infer(own->meta, own->fills, own->kind, own->fw, own->fh, own->ax, own->ay, own->aw, own->ah,
                           own->err);
}

gboolean ai_denoise_preview(const dt_imgid_t imgid, const float u, const float v, const int size,
                            const gboolean inplace, JsonArray *edits, const char *mask, const char *path,
                            JsonBuilder *b, char **err)
{
  if(!path)
  {
    *err = g_strdup("no output file given");
    return FALSE;
  }
  dt_image_t meta;
  _preview_kind_t kind = _PV_LINEAR;
  JsonObject *recipe = NULL;
  dt_imgid_t shown = NO_IMGID;   // the photo whose edit this is; `meta` is of the one whose pixels are denoised
  if(inplace)
  {
    if(!_denoise_load(imgid, &meta, err)) return FALSE;
    const dt_restore_sensor_class_t cls = dt_restore_classify_sensor(&meta);
    kind = _plane_rgb(&meta)                                                    ? _PV_RGB
         : cls == DT_RESTORE_SENSOR_CLASS_BAYER                                 ? _PV_BAYER
         : cls == DT_RESTORE_SENSOR_CLASS_XTRANS && _rawforge_available()       ? _PV_RAWFORGE
                                                                                : _PV_LINEAR;
    if(kind == _PV_LINEAR && cls != DT_RESTORE_SENSOR_CLASS_XTRANS)
    {
      *err = g_strdup("unsupported");
      return FALSE;
    }
    // the context also sets up the models' folder, which RawForge reads
    if(kind != _PV_RGB && !_denoise_ctx(cls, err)) return FALSE;
  }
  else
  {
    dt_restore_sensor_class_t cls;
    if(!_denoise_source(imgid, &meta, &cls, err)) return FALSE;
    // a shared DNG is denoised again from the photo it was made from
    shown = meta.id;
    dt_imgid_t base = NO_IMGID;
    if(!enhance_preview_base(shown, &base, &recipe, err)) return FALSE;
    if(dt_is_valid_imgid(base) && !_denoise_source(base, &meta, &cls, err))
    {
      json_object_unref(recipe);
      return FALSE;
    }
    if(cls == DT_RESTORE_SENSOR_CLASS_BAYER) kind = _PV_BAYER;
  }
  if(!dt_is_valid_imgid(shown)) shown = meta.id;

  _fills_t fills = { .dng = shown };
  gchar *tag = NULL;
  if(recipe)
  {
    fills.at = enhance_preview_fills(recipe, meta.width, meta.height, err);
    JsonNode *node = json_node_init_object(json_node_alloc(), recipe);
    tag = json_to_string(node, FALSE);
    json_node_free(node);
    json_object_unref(recipe);
  }
  else if(inplace && kind != _PV_RGB
          && (_s.open && shown == _s.imgid ? removals_of_open(&fills.inplace) : removals_of_image(shown, &fills.inplace)))
    tag = g_strdup(fills.inplace.entry);
  // what is kept has those removals in it
  if(g_strcmp0(tag, _pv.filled)) ai_denoise_forget();
  g_free(_pv.filled);
  _pv.filled = tag;

  const gboolean tried = !*err && edits && json_array_get_length(edits) > 0;
  const dt_imgid_t edit = tried ? _preview_edit(shown, edits, err) : shown;
  if(*err)
  {
    g_free(fills.at);
    return FALSE;
  }

  float *out[3] = { NULL, NULL, NULL };
  int w = 0, h = 0;
  gboolean ok = FALSE;
  // the photo's own denoise in place would come on top of this one
  ai_planes_hide(TRUE);
  if(kind == _PV_LINEAR && mask)
    // its denoised piece stays inside darktable's preview, and the noise of
    // the raw as it is would be a mask of its own
    *err = g_strdup("denoise_mask_unsupported");
  else if(kind == _PV_LINEAR)
  {
    _linear_own_t own = { .meta = &meta, .fills = &fills, .edit = edit, .u = u, .v = v, .size = size, .out = out,
                          .w = &w, .h = &h, .err = err };
    engine_on_own_thread(_linear_own, &own);
    ok = own.ok;
  }
  else
  {
    const int cx = kind == _PV_RGB ? 0 : meta.crop_x, cy = kind == _PV_RGB ? 0 : meta.crop_y;
    const int fw = kind == _PV_RGB ? meta.width : meta.width - cx - meta.crop_right;
    const int fh = kind == _PV_RGB ? meta.height : meta.height - cy - meta.crop_bottom;
    // one tile of the Bayer model, with the slop and _QUICK_PAD around it
    const int most = kind == _PV_BAYER ? 2 * dt_restore_get_tile_size(_dn.ctx) - 128 - 2 * (_PREVIEW_SLOP + _QUICK_PAD)
                                       : 1024;
    const int cw = MIN(MIN(size, most), fw) & ~1, ch = MIN(MIN(size, most), fh) & ~1;
    if(cw > 0 && ch > 0)
    {
      int x = 0, y = 0;
      _preview_place(&meta, edit, u, v, cw, ch, kind == _PV_RGB ? 1 : 2, &x, &y);
      x = CLAMP(x - cx, 0, fw - cw);
      y = CLAMP(y - cy, 0, fh - ch);
      // the geometry may read a little beyond the piece
      const int ax = MAX(0, x - _PREVIEW_SLOP), ay = MAX(0, y - _PREVIEW_SLOP);
      const int aw = MIN(fw, x + cw + _PREVIEW_SLOP) - ax, ah = MIN(fh, y + ch + _PREVIEW_SLOP) - ay;
      _infer_own_t own = { .meta = &meta, .fills = &fills, .kind = kind, .fw = fw, .fh = fh, .ax = ax, .ay = ay,
                           .aw = aw, .ah = ah, .err = err };
      engine_on_own_thread(_infer_own, &own);
      ok = own.ok;
      if(ok && mask)
      {
        out[0] = _preview_mask(&meta, &fills, edit, mask, x + cx, y + cy, cw, ch, &w, &h);
        ok = out[0] != NULL;
        const size_t bytes = (size_t)w * h * 3 * sizeof(float);
        for(int k = 1; ok && k < 3; k++) ok = (out[k] = g_try_malloc(bytes)) && memcpy(out[k], out[0], bytes);
      }
      else
        ok = ok && _preview_render(&meta, &fills, edit, x + cx, y + cy, cw, ch, out, &w, &h);
    }
  }
  ai_planes_hide(FALSE);
  if(tried) library_snapshot_drop(edit);
  g_free(fills.at);

  const size_t n = (size_t)w * h * 3 * sizeof(float);
  char *pair = ok && w > 0 && h > 0 ? g_try_malloc(2 * n) : NULL;
  if(pair)
  {
    memcpy(pair, out[1], n);
    memcpy(pair + n, out[2], n);
  }
  else if(!*err)
    *err = g_strdup("the denoise model failed on this photo");
  if(pair && !engine_transient_write(path, out[0], n, pair, 2 * n))
    *err = g_strdup_printf("could not write '%s'", path);
  g_free(pair);
  for(int k = 0; k < 3; k++) g_free(out[k]);
  if(*err) return FALSE;

  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, h);
  // its share of the edited photo, for the client's rectangle
  int full_w = 0, full_h = 0;
  if(_s.open && shown == _s.imgid)
  {
    full_w = _s.pipe.processed_width;
    full_h = _s.pipe.processed_height;
  }
  if(full_w <= 0 || full_h <= 0) dt_image_get_final_size(shown, &full_w, &full_h);
  json_builder_set_member_name(b, "rect_w");
  json_builder_add_double_value(b, full_w > 0 ? MIN(1.0, (double)w / full_w) : 0.0);
  json_builder_set_member_name(b, "rect_h");
  json_builder_add_double_value(b, full_h > 0 ? MIN(1.0, (double)h / full_h) : 0.0);
  return TRUE;
}

// the open raw denoised at `strength` (0-1) into <name>_raw-denoise.dng
// beside it, darktable's default name (neural_restore/output_pattern), or
// _1, _2... when taken. with a `tag`, the denoise goes to its thread and
// this replies at once; the DNG's reply then comes with the tag
gboolean ai_denoise(const dt_imgid_t imgid, const float strength, const float detail, const gint64 tag, JsonBuilder *b, char **err)
{
  _denoise_job_t *job = g_new0(_denoise_job_t, 1);
  job->tag = tag;
  job->strength = CLAMP(strength, 0.0f, 1.0f);
  job->detail = CLAMP(detail, 0.0f, 1.0f);
  if(!_denoise_source(imgid, &job->meta, &job->cls, err))
  {
    g_free(job);
    return FALSE;
  }
  job->snap = library_snapshot(job->meta.id);
  if(!dt_is_valid_imgid(job->snap))
  {
    g_free(job);
    *err = g_strdup("cannot copy the photo's edit");
    return FALSE;
  }

  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(job->meta.id, path, sizeof(path), &from_cache);
  job->path = g_strdup(path);
  gchar *dot = strrchr(path, '.');
  gchar *base = g_strdup_printf("%.*s_raw-denoise", dot ? (int)(dot - path) : (int)strlen(path), path);
  job->out = g_strdup_printf("%s.dng", base);
  for(int k = 1; g_file_test(job->out, G_FILE_TEST_EXISTS) && k < 10000; k++)
  {
    g_free(job->out);
    job->out = g_strdup_printf("%s_%d.dng", base, k);
  }
  g_free(base);

  if(!tag)
  {
    const gboolean ok = _denoise_job_do(job, b, err);
    _denoise_job_free(job);
    return ok;
  }
  // the job is the thread's once queued
  gchar *name = g_strdup(job->out);
  eng_lock(&_denoise_pool_lock, ENG_LOCK_POOL);
  const gboolean queued = ai_denoise_pool != NULL;
  if(queued)
  {
    g_atomic_pointer_set(&_dn_busy, _DN_THREAD);
    g_thread_pool_push(ai_denoise_pool, job, NULL);
  }
  eng_unlock(&_denoise_pool_lock, ENG_LOCK_POOL);
  if(!queued)
  {
    _denoise_job_free(job);
    g_free(name);
    *err = g_strdup("the engine is stopping");
    return FALSE;
  }
  engine_add_string(b, "path", name);
  g_free(name);
  return TRUE;
}

// the mask instances' input as blendif's hue (hz), how colorful it is
// for its lightness (Cz / Jz: dark water is as plainly blue as a bright
// sky at a tenth of its chroma) and its lightness (Jz), over a w x h grid
// on the shown image: triples by rows
static float *_hue_map(const int w, const int h, char **err)
{
  _working_t wk;
  if(!masks_working(&wk, err)) return NULL;
  const size_t n = (size_t)w * h;
  float *pts = g_malloc(2 * n * sizeof(float));
  for(int j = 0; j < h; j++)
    for(int i = 0; i < w; i++)
    {
      pts[2 * ((size_t)j * w + i)] = (i + 0.5f) / w;
      pts[2 * ((size_t)j * w + i) + 1] = (j + 0.5f) / h;
    }
  masks_to_working(&wk, pts, n);
  float *hc = g_malloc(3 * n * sizeof(float));
  DT_OMP_FOR()
  for(size_t k = 0; k < n; k++)
  {
    const int x = CLAMP((int)pts[2 * k], 0, wk.roi.width - 1), y = CLAMP((int)pts[2 * k + 1], 0, wk.roi.height - 1);
    float Y;
    dt_aligned_pixel_t JzCzhz;
    masks_blend_values(&wk, wk.data + 4 * ((size_t)y * wk.roi.width + x), &Y, JzCzhz);
    hc[3 * k] = JzCzhz[2];
    hc[3 * k + 1] = JzCzhz[1] / fmaxf(JzCzhz[0], 1e-4f);
    hc[3 * k + 2] = JzCzhz[0];
  }
  g_free(pts);
  return hc;
}

// a hue's distance from another, round the circle
static inline float _hue_dist(const float a, const float b)
{
  const float d = fabsf(a - b);
  return fminf(d, 1.0f - d);
}

// _backdrop()'s limits, from photos of birds, people and flowers: a pixel
// is colorful where its Cz / Jz passes _BACKDROP_CHROMA; a background is
// one color where _BACKDROP_COVER of the ring round the selection is
// colorful and near its hue, and vivid where the ring's median Cz / Jz
// passes _BACKDROP_VIVID; and the edge is clear where under
// _BACKDROP_UNCLEAR of the band just outside it is dull, or near the
// window's ends. a dull or unclear edge speckles: its pixels' hues drop in
// and out of the window with the noise, and each shows where the edge
// outline is on and the inset one is not. a child before a cream wall
// (median 0.16) and a face before green leaves (18% unclear) speckled at
// +1 EV; a stilt over dark water is 0.42 and 4%, a kingfisher on blue sky
// 1.39 and 1%
#define _BACKDROP_CHROMA 0.1f
#define _BACKDROP_COVER 0.75f
#define _BACKDROP_VIVID 0.25f
#define _BACKDROP_UNCLEAR 0.1f

// a selection over a plain, colorful background (water, sky, a backdrop)
// gets that color's hue range and its outline on its edge as well as
// inset. darktable feathers a path outward only, so even inset half a
// feather (_trace_json) the outline left the adjustment on the background
// for a few pixels, which shows as a halo once it lifts a stop. the mask
// takes the edge outline less the color, or the outline inset a whole
// feather (_object_shapes): the feather ends at the color, and the subject
// keeps the inset outline's mask wherever its own colors fall. on the
// stilt the mask 1-3 px out fell from 49% to 31%, and 4-10 px from 16% to
// 11%, its rim 1-3 px in rose from 70% to 80%. replies, for such a background, with
// `backdrop` {hue, range, paths, plain}: range is the hz window an inverted
// parametric channel takes the color out with, paths the edge outline,
// plain the outline inset half a feather, as without a backdrop
static gboolean _backdrop(const _ai_job_t *job, const float *p, JsonBuilder *b)
{
  const int w = job->hw, h = job->hh;
  const size_t n = (size_t)w * h;
  const float *hc = job->hues;
  float *near_mean = g_malloc(n * sizeof(float));
  float *far_mean = g_malloc(n * sizeof(float)), *tmp = g_malloc(n * sizeof(float));
  for(int j = 0; j < h; j++)
    for(int i = 0; i < w; i++)
    {
      const int x = MIN(job->gw - 1, (int)((i + 0.5f) * job->gw / w));
      const int y = MIN(job->gh - 1, (int)((j + 0.5f) * job->gh / h));
      const size_t k = (size_t)j * w + i;
      near_mean[k] = far_mean[k] = p[(size_t)y * job->gw + x] >= 0.5f;
    }
  // the ring outside, clear of the edge, whose pixels at the working
  // image's size are part either side
  const int r0 = MAX(2, MAX(w, h) / 340), r1 = MAX(6, MAX(w, h) / 85);
  _box_mean(near_mean, tmp, w, h, r0);
  _box_mean(far_mean, tmp, w, h, r1);
  uint8_t *ring = g_malloc(n);
  size_t rn = 0;
  int hist[72] = { 0 };
  for(size_t k = 0; k < n; k++)
  {
    ring[k] = near_mean[k] == 0.0f && far_mean[k] > 0.0f;
    rn += ring[k];
    if(ring[k] && hc[3 * k + 1] >= _BACKDROP_CHROMA) hist[MIN(71, (int)(hc[3 * k] * 72))]++;
  }
  // its hue: the busiest 35 degrees of the colorful ring, then their mean
  int peak = 0, best = -1;
  for(int k = 0; k < 72; k++)
  {
    int c = 0;
    for(int d = -3; d <= 3; d++) c += hist[(k + d + 72) % 72];
    if(c > best)
    {
      best = c;
      peak = k;
    }
  }
  const float h0 = (peak + 0.5f) / 72.0f;
  double hs = 0.0, hcs = 0.0;
  for(size_t k = 0; k < n; k++)
    if(ring[k] && hc[3 * k + 1] >= _BACKDROP_CHROMA && _hue_dist(hc[3 * k], h0) < 0.15f)
    {
      hs += sin(2.0 * M_PI * hc[3 * k]);
      hcs += cos(2.0 * M_PI * hc[3 * k]);
    }
  float hue = atan2(hs, hcs) / (2.0 * M_PI);
  if(hue < 0.0f) hue += 1.0f;
  // the window holds 90% of the hues near it, with a margin; no narrower
  // than the stilt's water needed
  int spread[101] = { 0 }, close = 0;
  for(size_t k = 0; k < n; k++)
    if(ring[k] && hc[3 * k + 1] >= _BACKDROP_CHROMA && _hue_dist(hc[3 * k], hue) < 0.2f)
    {
      spread[MIN(100, (int)(_hue_dist(hc[3 * k], hue) * 500))]++;
      close++;
    }
  int q = 0;
  for(int c = 0; q < 100 && (c += spread[q]) < 0.9f * close; q++);
  const float a = CLAMP(q / 500.0f + 0.045f, 0.085f, 0.14f), o = a + 0.08f;
  size_t cover = 0;
  for(size_t k = 0; k < n; k++)
    if(ring[k] && hc[3 * k + 1] >= _BACKDROP_CHROMA && _hue_dist(hc[3 * k], hue) <= a) cover++;
  // the ring's median colorfulness
  int vivid[201] = { 0 };
  for(size_t k = 0; k < n; k++)
    if(ring[k]) vivid[MIN(200, (int)(hc[3 * k + 1] * 100))]++;
  int med = 0;
  for(size_t c = 0; med < 200 && (c += vivid[med]) < rn / 2; med++);
  // the band just outside the edge: how much of it is dull, or near the
  // window's ends, widened by the noise of the full-size photo
  size_t bn = 0, unclear = 0;
  for(int j = 0; j < h; j++)
    for(int i = 0; i < w; i++)
    {
      const size_t k = (size_t)j * w + i;
      const int x = MIN(job->gw - 1, (int)((i + 0.5f) * job->gw / w));
      const int y = MIN(job->gh - 1, (int)((j + 0.5f) * job->gh / h));
      if(p[(size_t)y * job->gw + x] >= 0.5f || near_mean[k] == 0.0f) continue;
      const float d = _hue_dist(hc[3 * k], hue);
      bn++;
      unclear += hc[3 * k + 1] < _BACKDROP_CHROMA || (d > a && d < o + 0.08f);
    }
  g_free(near_mean);
  g_free(far_mean);
  g_free(tmp);
  g_free(ring);
  // hz runs 0-1 without wrapping: a window over its ends cannot be made
  if(!rn || cover < _BACKDROP_COVER * rn || med < 100 * _BACKDROP_VIVID || !bn || unclear > _BACKDROP_UNCLEAR * bn
     || hue - o < 0.0f || hue + o > 1.0f)
    return FALSE;
  json_builder_set_member_name(b, "backdrop");
  json_builder_begin_object(b);
  masks_add_num(b, "hue", hue);
  json_builder_set_member_name(b, "range");
  json_builder_begin_array(b);
  const float r[4] = { hue - o, hue - a, hue + a, hue + o };
  for(int k = 0; k < 4; k++) json_builder_add_double_value(b, r[k]);
  json_builder_end_array(b);
  // and the outline as it would be without one, for a shape that leaves
  // its backdrop out (_object_shapes)
  float *edge = g_malloc(sizeof(float) * job->gw * job->gh);
  memcpy(edge, p, sizeof(float) * job->gw * job->gh);
  _paths_json(b, "paths", edge, job->gw, job->gh);
  memcpy(edge, p, sizeof(float) * job->gw * job->gh);
  _inset(edge, job->gw, job->gh, 0.5f * _OBJECT_FEATHER * MIN(job->gw, job->gh));
  _paths_json(b, "plain", edge, job->gw, job->gh);
  g_free(edge);
  json_builder_end_object(b);
  return TRUE;
}
#endif
