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

/* lama_remove — WP2->production prototype engine command (spike branch).
 *
 * Request: {"cmd":"lama_remove","tag":N,"imgid":<image>,"max_edge":px,
 *           "rects":[[x,y,w,h],...],"mask":{gray,width,height},"out":<ppm path, optional>}
 *   rects are normalized [0,1] against the render size. mask is an optional
 *   row-major 8-bit gray raster in the same normalized coordinates; rects
 *   are added to it. At least one nonempty rect or a mask is required. The
 *   reply carries the filled render as base64 RGB plus w/h/tiles/infer_ms
 *   (the pano_preview pattern); out additionally writes a PPM P6 for drivers.
 * Pipeline: the export job's snapshot -> full-pipeline render (linear
 * Rec.2020 float, the _rt_render pattern from roundtrip_test.c) -> documented proxy transform
 * to display sRGB -> 512-tiles (stride 384, hanning blend) through the
 * engine's own ONNX Runtime path (ort_lama_load/ort_lama_run, model id
 * "lama" discovered from config.json under --models) -> inward-feathered
 * composite (LaMa regenerates the whole input, so the surround must stay
 * untouched) -> PPM out. Persistence architecture deliberately undecided.
 *
 * Spike prototype: temporary app preview only, with no persistence. Only the
 * tagged export thread owns the model pointers. The context is cached between
 * requests and released by an export-owner idle job or drain-first shutdown;
 * the wrapper environment is process-lifetime. No engine lock covers model-file
 * I/O. See the B6/B7 designs in notes/lama-remove-design.md.
 */

#include "engine.h"

#include <math.h>

#define LR_TILE 512
#define LR_STRIDE 384

// ---------------------------------------------------------------- proxy transform
// linear Rec.2020 (D65) -> XYZ -> linear sRGB -> sRGB gamma (IEC 61966-2-1).
// The inverse exists for the future linear-space composite (WP4 sequence
// item 5); this prototype composites in display space like the WP3 driver.
static void _lr_to_srgb(const float in[3], float out[3])
{
  static const float r2x[3][3] = {
    { 0.6369580483f, 0.1446169036f, 0.1688809752f },
    { 0.2627002120f, 0.6779980715f, 0.0593017165f },
    { 0.0f,          0.0280726893f, 1.0609850577f },
  };
  static const float x2s[3][3] = {
    {  3.2404542f, -1.5371385f, -0.4985314f },
    { -0.9692660f,  1.8760108f,  0.0415560f },
    {  0.0556434f, -0.2040259f,  1.0572252f },
  };
  float xyz[3] = { 0, 0, 0 }, lin[3] = { 0, 0, 0 };
  for(int i = 0; i < 3; i++)
    for(int j = 0; j < 3; j++)
      xyz[i] += r2x[i][j] * in[j];
  for(int i = 0; i < 3; i++)
    for(int j = 0; j < 3; j++)
      lin[i] += x2s[i][j] * xyz[j];
  for(int c = 0; c < 3; c++)
  {
    const float v = fmaxf(lin[c], 0.0f);
    out[c] = v <= 0.0031308f ? 12.92f * v : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
  }
}

// ---------------------------------------------------------------- render (linear Rec.2020 RGBA float)
// Same pattern as roundtrip_test.c's _rt_render; kept local until the two
// spike commands share a render helper.
static float *_lr_render(const dt_imgid_t imgid, const int max_edge, int *w, int *h, char **err)
{
  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);
  dt_mipmap_buffer_t buf;
  dt_mipmap_cache_get(&buf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  float *rgba = NULL;
  if(!buf.buf || !buf.width || !buf.height)
  {
    *err = g_strdup_printf("cannot read image %d", (int)imgid);
    goto early;
  }
  const dt_image_t *img = &dev.image_storage;
  dt_dev_pixelpipe_t pipe;
  if(!dt_dev_pixelpipe_init_export(&pipe, img->width, img->height, IMAGEIO_RGB | IMAGEIO_FLOAT, FALSE))
  {
    *err = g_strdup("not enough memory for the photo");
    goto early;
  }
  dt_dev_pixelpipe_set_icc(&pipe, DT_COLORSPACE_LIN_REC2020, "", DT_INTENT_RELATIVE_COLORIMETRIC);
  dt_ioppr_resync_modules_order(&dev);
  dt_dev_pixelpipe_set_input(&pipe, &dev, (float *)buf.buf, buf.width, buf.height, buf.iscale);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);
  dt_dev_pixelpipe_get_dimensions(&pipe, &dev, pipe.iwidth, pipe.iheight, &pipe.processed_width,
                                  &pipe.processed_height);
  const float scale = max_edge > 0
    ? fminf(1.0f, (float)max_edge / MAX(pipe.processed_width, pipe.processed_height)) : 1.0f;
  *w = MAX(1, (int)(pipe.processed_width * scale));
  *h = MAX(1, (int)(pipe.processed_height * scale));
  if(dt_dev_pixelpipe_process_no_gamma(&pipe, &dev, 0, 0, *w, *h, scale) || !pipe.backbuf)
    *err = g_strdup_printf("cannot render image %d", (int)imgid);
  else
  {
    rgba = g_try_malloc((size_t)(*w) * (*h) * 4 * sizeof(float));
    if(!rgba)
      *err = g_strdup("not enough memory for the photo");
    else
      memcpy(rgba, pipe.backbuf, (size_t)(*w) * (*h) * 4 * sizeof(float));
  }
  dt_dev_pixelpipe_cleanup(&pipe);
early:
  dt_dev_cleanup(&dev);
  dt_mipmap_cache_release(&buf);
  return rgba;
}

// ---------------------------------------------------------------- float image helpers
// bilinear resize of a float image with `channels` interleaved channels
static float *_lr_resize(const float *src, const int sw, const int sh, const int dw, const int dh, const int channels)
{
  float *dst = g_try_malloc((size_t)dw * dh * channels * sizeof(float));
  if(!dst) return NULL;
  const float sx = (float)sw / dw, sy = (float)sh / dh;
  for(int y = 0; y < dh; y++)
  {
    const float fy = (y + 0.5f) * sy - 0.5f;
    int y0 = floorf(fy); const float wy = fy - y0;
    int y1 = y0 + 1;
    y0 = CLAMP(y0, 0, sh - 1); y1 = CLAMP(y1, 0, sh - 1);
    for(int x = 0; x < dw; x++)
    {
      const float fx = (x + 0.5f) * sx - 0.5f;
      int x0 = floorf(fx); const float wx = fx - x0;
      int x1 = x0 + 1;
      x0 = CLAMP(x0, 0, sw - 1); x1 = CLAMP(x1, 0, sw - 1);
      for(int c = 0; c < channels; c++)
      {
        const float a = src[((size_t)y0 * sw + x0) * channels + c] * (1 - wx) + src[((size_t)y0 * sw + x1) * channels + c] * wx;
        const float b = src[((size_t)y1 * sw + x0) * channels + c] * (1 - wx) + src[((size_t)y1 * sw + x1) * channels + c] * wx;
        dst[((size_t)y * dw + x) * channels + c] = a * (1 - wy) + b * wy;
      }
    }
  }
  return dst;
}

// decode a normalized, row-major 8-bit gray mask and resize it to the render.
// The page rasterizes shown-image shapes, so no input-to-output transform is
// needed here; the render and the mask share the same normalized coordinates.
static gboolean _lr_mask_raster(JsonObject *req, const int w, const int h, float *dst, char **err)
{
  const char *encoded = json_object_get_string_member_with_default(req, "gray", NULL);
  const gint64 mw = json_object_get_int_member_with_default(req, "width", 0);
  const gint64 mh = json_object_get_int_member_with_default(req, "height", 0);
  if(!encoded || mw <= 0 || mh <= 0 || mw > 4096 || mh > 4096)
  {
    *err = g_strdup("invalid lama_remove mask dimensions");
    return FALSE;
  }
  const size_t count = (size_t)mw * (size_t)mh;
  gsize len = 0;
  guchar *gray = g_base64_decode(encoded, &len);
  if(!gray || len != count)
  {
    g_free(gray);
    *err = g_strdup("invalid lama_remove mask data");
    return FALSE;
  }
  float *small = g_try_malloc(count * sizeof(float));
  if(!small)
  {
    g_free(gray);
    *err = g_strdup("out of memory");
    return FALSE;
  }
  for(size_t k = 0; k < count; k++) small[k] = gray[k] / 255.0f;
  g_free(gray);
  float *resized = _lr_resize(small, (int)mw, (int)mh, w, h, 1);
  g_free(small);
  if(!resized)
  {
    *err = g_strdup("out of memory");
    return FALSE;
  }
  memcpy(dst, resized, (size_t)w * h * sizeof(float));
  g_free(resized);
  return TRUE;
}

// separable box blur of a single-channel float image, two passes (approximates
// the driver's gaussian inward feather)
static gboolean _lr_blur(float *img, const int w, const int h, const int r, char **err)
{
  float *tmp = g_try_malloc((size_t)w * h * sizeof(float));
  if(!tmp)
  {
    *err = g_strdup("out of memory");
    return FALSE;
  }
  for(int pass = 0; pass < 2; pass++)
  {
    for(int y = 0; y < h; y++)
      for(int x = 0; x < w; x++)
      {
        float s = 0; int n = 0;
        for(int d = -r; d <= r; d++)
        {
          const int xx = CLAMP(x + d, 0, w - 1);
          s += img[(size_t)y * w + xx]; n++;
        }
        tmp[(size_t)y * w + x] = s / n;
      }
    for(int y = 0; y < h; y++)
      for(int x = 0; x < w; x++)
      {
        float s = 0; int n = 0;
        for(int d = -r; d <= r; d++)
        {
          const int yy = CLAMP(y + d, 0, h - 1);
          s += tmp[(size_t)yy * w + x]; n++;
        }
        img[(size_t)y * w + x] = s / n;
      }
  }
  g_free(tmp);
  return TRUE;
}

// ---------------------------------------------------------------- model (engine's own ORT path)
static dt_ai_environment_t *_lr_env = NULL;
static ort_lama_context_t *_lr_ctx = NULL;
#define _LR_IDLE_US (30 * G_USEC_PER_SEC)
static gint64 _lr_used = 0, _lr_released = 0;

// GLib exposes 32-bit int atomics only on our supported targets. Acquire/release
// 64-bit compiler atomics keep the timestamps race-free without adding a lock.
static gint64 _lr_time_get(const gint64 *value)
{
  return __atomic_load_n(value, __ATOMIC_ACQUIRE);
}

static void _lr_time_set(gint64 *value, const gint64 now)
{
  __atomic_store_n(value, now, __ATOMIC_RELEASE);
}

void lama_remove_activity(void)
{
  _lr_time_set(&_lr_used, g_get_monotonic_time());
}

gboolean lama_remove_idle_due(void)
{
  const gint64 used = _lr_time_get(&_lr_used);
  const gint64 released = _lr_time_get(&_lr_released);
  return used > 0 && used != released && g_get_monotonic_time() - used >= _LR_IDLE_US;
}

static gboolean _lr_model_ensure(char **err)
{
#ifdef HAVE_AI
  // The tagged export thread is the only caller. Untagged requests are rejected
  // in main.c and export_wait drains this owner before defensive cleanup, so
  // ownership needs no lock held across model-directory and ONNX-file reads.
  if(!_lr_env)
  {
    _lr_env = dt_ai_env_init(ai_models_dir);
    if(_lr_env) dt_ai_env_set_provider(_lr_env, DT_AI_PROVIDER_CPU);
  }
  if(_lr_env && !_lr_ctx)
  {
    dt_ai_env_refresh(_lr_env);   // retry discovery after a missing installation
    if(dt_ai_get_model_info_by_id(_lr_env, "lama"))
    {
      // Model packages use their id as the directory name. Search each root in
      // the same semicolon-separated path order as the discovery environment.
      gchar **roots = g_strsplit(ai_models_dir, ";", -1);
      for(guint i = 0; roots[i] && !_lr_ctx; i++)
      {
        gchar *path = g_build_filename(roots[i], "lama", "model.onnx", NULL);
        if(g_file_test(path, G_FILE_TEST_EXISTS)) _lr_ctx = ort_lama_load(path);
        g_free(path);
      }
      g_strfreev(roots);
    }
    if(_lr_ctx) fprintf(stderr, "[engine] lama model load\n");
  }
  if(!_lr_env)
  {
    *err = g_strdup("AI environment unavailable (USE_AI build? --models dir?)");
    return FALSE;
  }
  if(!_lr_ctx)
  {
    *err = g_strdup("lama model not found (config.json under --models dir, plugins/ai/enabled?)");
    return FALSE;
  }
  return TRUE;
#else
  *err = g_strdup("engine built without USE_AI");
  return FALSE;
#endif
}

// Idle and drain-first shutdown cleanup only; successful requests keep the
// context cached. Discovery and ORT environments are process-lifetime like
// ai.c's.
// export_wait drains the owner before its defensive call, so main-thread
// shutdown cleanup cannot race the export thread either.
void lama_remove_cleanup(void)
{
#ifdef HAVE_AI
  if(_lr_ctx)
  {
    ort_lama_unload(_lr_ctx);
    _lr_ctx = NULL;
  }
#endif
}

void lama_remove_idle_release(void)
{
  const gint64 used = _lr_time_get(&_lr_used);
  const gint64 released = _lr_time_get(&_lr_released);
  if(used <= 0 || used == released || g_get_monotonic_time() - used < _LR_IDLE_US) return;
  lama_remove_cleanup();
  engine_trim_memory();
  _lr_time_set(&_lr_released, used);
  fprintf(stderr, "[engine] lama idle release\n");
}

// one 512x512 inference; img/mask are HWC/2D float at 512; out HWC [0,1]
static gboolean _lr_infer(const float *img512, const float *mask512, float *out512, char **err)
{
#ifdef HAVE_AI
  // CHW planar input tensors
  float *chw = g_try_malloc(3 * LR_TILE * LR_TILE * sizeof(float));
  float *m1 = g_try_malloc(LR_TILE * LR_TILE * sizeof(float));
  float *out_chw = g_try_malloc(3 * LR_TILE * LR_TILE * sizeof(float));
  if(!chw || !m1 || !out_chw)
  {
    *err = g_strdup("out of memory");
    g_free(chw); g_free(m1); g_free(out_chw);
    return FALSE;
  }
  for(int y = 0; y < LR_TILE; y++)
    for(int x = 0; x < LR_TILE; x++)
    {
      const size_t p = (size_t)y * LR_TILE + x;
      for(int c = 0; c < 3; c++)
        chw[((size_t)c * LR_TILE + y) * LR_TILE + x] = img512[p * 3 + c];
      m1[p] = mask512[p];
    }
  const int rc = ort_lama_run(_lr_ctx, chw, m1, out_chw);
  if(rc)
  {
    // Preserve the spike's existing engine error contract for the page.
    *err = g_strdup_printf("dt_ai_run failed (%d)", rc);
    g_free(chw); g_free(m1); g_free(out_chw);
    return FALSE;
  }
  // the export emits [0,255]-scale floats (found in WP2 and confirmed against
  // the model output); normalise and de-planarise
  for(int y = 0; y < LR_TILE; y++)
    for(int x = 0; x < LR_TILE; x++)
    {
      const size_t p = (size_t)y * LR_TILE + x;
      for(int c = 0; c < 3; c++)
        out512[p * 3 + c] = out_chw[((size_t)c * LR_TILE + y) * LR_TILE + x] / 255.0f;
    }
  g_free(chw); g_free(m1); g_free(out_chw);
  return TRUE;
#else
  *err = g_strdup("engine built without USE_AI");
  return FALSE;
#endif
}

// ---------------------------------------------------------------- the command
gboolean lama_remove_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
  {
    *err = g_strdup("no valid image given");
    return FALSE;
  }
  const int max_edge = json_object_get_int_member_with_default(req, "max_edge", 768);
  const char *out = json_object_get_string_member_with_default(req, "out", NULL);

  JsonArray *rects = json_object_has_member(req, "rects")
    ? json_object_get_array_member(req, "rects") : NULL;
  JsonNode *mask_node = json_object_get_member(req, "mask");
  JsonObject *mask_req = mask_node && JSON_NODE_HOLDS_OBJECT(mask_node)
    ? json_object_get_object_member(req, "mask") : NULL;
  if(mask_node && !JSON_NODE_HOLDS_NULL(mask_node) && !mask_req)
  {
    *err = g_strdup("invalid lama_remove mask");
    return FALSE;
  }
  if((!rects || json_array_get_length(rects) == 0) && !mask_req)
  {
    *err = g_strdup("no rects or mask given");
    return FALSE;
  }

  const gint64 t0 = g_get_monotonic_time();
  gboolean ok = FALSE;
  float *rgba = NULL, *srgb = NULL, *fill = NULL, *acc = NULL, *wacc = NULL;
  float *mask = NULL, *alpha = NULL;
  int w = 0, h = 0;

  // The caller supplies an export-job snapshot for tagged requests; untagged
  // requests are rejected in main.c before reaching this function.
  rgba = _lr_render(imgid, max_edge, &w, &h, err);
  if(!rgba) goto done;

  // proxy transform to display sRGB, 3-channel
  srgb = g_try_malloc((size_t)w * h * 3 * sizeof(float));
  mask = g_try_malloc0((size_t)w * h * sizeof(float));
  if(!srgb || !mask) { *err = g_strdup("out of memory"); goto done; }
  for(size_t k = 0; k < (size_t)w * h; k++)
    _lr_to_srgb(&rgba[4 * k], &srgb[3 * k]);

  // an optional shown-image raster, with normalized rects added to it
  if(mask_req && !_lr_mask_raster(mask_req, w, h, mask, err)) goto done;
  const guint nrects = rects ? json_array_get_length(rects) : 0;
  for(guint r = 0; r < nrects; r++)
  {
    JsonNode *node = json_array_get_element(rects, r);
    JsonArray *rc = node ? json_node_get_array(node) : NULL;
    if(!rc || json_array_get_length(rc) < 4) continue;
    const double rx = json_array_get_double_element(rc, 0);
    const double ry = json_array_get_double_element(rc, 1);
    const double rw = json_array_get_double_element(rc, 2);
    const double rh = json_array_get_double_element(rc, 3);
    const int x0 = CLAMP((int)(rx * w), 0, w - 1), x1 = CLAMP((int)((rx + rw) * w), 0, w);
    const int y0 = CLAMP((int)(ry * h), 0, h - 1), y1 = CLAMP((int)((ry + rh) * h), 0, h);
    for(int y = y0; y < y1; y++)
      for(int x = x0; x < x1; x++)
        mask[(size_t)y * w + x] = 1.0f;
  }

  if(!_lr_model_ensure(err)) goto done;

  // tiled inference with hanning blend; skip tiles with no mask context
  acc = g_try_malloc0((size_t)w * h * 3 * sizeof(float));
  wacc = g_try_malloc0((size_t)w * h * sizeof(float));
  fill = g_try_malloc((size_t)w * h * 3 * sizeof(float));
  if(!acc || !wacc || !fill) { *err = g_strdup("out of memory"); goto done; }

  int tiles_run = 0;
  double infer_ms = 0.0;
  for(int ty = 0; ty < h; ty += LR_STRIDE)
    for(int tx = 0; tx < w; tx += LR_STRIDE)
    {
      const int tw = MIN(LR_TILE, w - tx), th = MIN(LR_TILE, h - ty);
      // skip tiles whose mask (dilated 32 for context) is empty
      gboolean any = FALSE;
      for(int y = MAX(0, ty - 32); y < MIN(h, ty + th + 32) && !any; y++)
        for(int x = MAX(0, tx - 32); x < MIN(w, tx + tw + 32); x++)
          if(mask[(size_t)y * w + x] > 0) { any = TRUE; break; }
      if(!any) continue;

      // tile -> 512x512 (the export is fixed-shape)
      float *tile = g_try_malloc((size_t)tw * th * 3 * sizeof(float));
      float *tmask = g_try_malloc((size_t)tw * th * sizeof(float));
      if(!tile || !tmask) { g_free(tile); g_free(tmask); *err = g_strdup("out of memory"); goto done; }
      for(int y = 0; y < th; y++)
      {
        memcpy(&tile[(size_t)y * tw * 3], &srgb[((size_t)(ty + y) * w + tx) * 3], tw * 3 * sizeof(float));
        memcpy(&tmask[(size_t)y * tw], &mask[(size_t)(ty + y) * w + tx], tw * sizeof(float));
      }
      float *t512 = _lr_resize(tile, tw, th, LR_TILE, LR_TILE, 3);
      float *m512 = _lr_resize(tmask, tw, th, LR_TILE, LR_TILE, 1);
      float *o512 = g_try_malloc((size_t)LR_TILE * LR_TILE * 3 * sizeof(float));
      g_free(tile); g_free(tmask);
      if(!t512 || !m512 || !o512) { g_free(t512); g_free(m512); g_free(o512); *err = g_strdup("out of memory"); goto done; }
      // mask resize is bilinear; re-threshold so the model sees a clean 0/1
      for(size_t k = 0; k < (size_t)LR_TILE * LR_TILE; k++)
        m512[k] = m512[k] > 0.5f ? 1.0f : 0.0f;

      const gint64 ti = g_get_monotonic_time();
      const gboolean iok = _lr_infer(t512, m512, o512, err);
      infer_ms += (g_get_monotonic_time() - ti) / 1000.0;
      g_free(t512); g_free(m512);
      if(!iok) { g_free(o512); goto done; }
      tiles_run++;

      // back to tile size and accumulate with a hanning window
      float *oback = _lr_resize(o512, LR_TILE, LR_TILE, tw, th, 3);
      g_free(o512);
      if(!oback) { *err = g_strdup("out of memory"); goto done; }
      for(int y = 0; y < th; y++)
      {
        const float wy = 0.5f - 0.5f * cosf(2.0f * M_PI * (y + 0.5f) / th);
        for(int x = 0; x < tw; x++)
        {
          const float wx = 0.5f - 0.5f * cosf(2.0f * M_PI * (x + 0.5f) / tw);
          // A Hanning window is nearly zero at a tile's outermost pixels.
          // Keep a small floor so a mask on the image border never turns
          // into black merely because its only covering tile has no weight.
          const float wgt = MAX(wx * wy, 1e-3f);
          const size_t di = (size_t)(ty + y) * w + (tx + x);
          for(int c = 0; c < 3; c++)
            acc[di * 3 + c] += oback[((size_t)y * tw + x) * 3 + c] * wgt;
          wacc[di] += wgt;
        }
      }
      g_free(oback);
    }

  if(!tiles_run) { *err = g_strdup("no tiles intersected the mask"); goto done; }
  for(size_t k = 0; k < (size_t)w * h; k++)
  {
    const float iv = wacc[k] > 1e-6f ? 1.0f / wacc[k] : 0.0f;
    for(int c = 0; c < 3; c++)
      // No covering tile means no generated pixel to composite. Keeping the
      // source is safer than manufacturing black at an uncovered edge.
      fill[k * 3 + c] = iv > 0.0f ? acc[k * 3 + c] * iv : srgb[k * 3 + c];
  }

  // inward-feathered composite: blur the mask, hard-cut just outside it, so
  // the surround stays pixel-exact (LaMa regenerates the whole input)
  alpha = g_try_malloc((size_t)w * h * sizeof(float));
  if(!alpha) { *err = g_strdup("out of memory"); goto done; }
  memcpy(alpha, mask, (size_t)w * h * sizeof(float));
  if(!_lr_blur(alpha, w, h, 2, err)) goto done;
  for(size_t k = 0; k < (size_t)w * h; k++)
  {
    // hard cut at mask dilated 2
    const int x = k % w, y = k / w;
    gboolean near = FALSE;
    for(int dy = -2; dy <= 2 && !near; dy++)
      for(int dx = -2; dx <= 2; dx++)
      {
        const int nx = x + dx, ny = y + dy;
        if(nx >= 0 && ny >= 0 && nx < w && ny < h && mask[(size_t)ny * w + nx] > 0) { near = TRUE; break; }
      }
    if(!near) alpha[k] = 0.0f;
    const float a = alpha[k];
    for(int c = 0; c < 3; c++)
      srgb[k * 3 + c] = srgb[k * 3 + c] * (1.0f - a) + fill[k * 3 + c] * a;
  }

  // reply carries the filled render as base64 RGB (the pano_preview
  // pattern), so the Rust layer needs no temp file; `out` additionally
  // writes a PPM P6 when given (driver testing)
  {
    guchar *rgb = g_try_malloc((size_t)w * h * 3);
    if(!rgb) { *err = g_strdup("out of memory"); goto done; }
    for(size_t k = 0; k < (size_t)w * h; k++)
      for(int c = 0; c < 3; c++)
        rgb[k * 3 + c] = (guchar)(CLAMP(srgb[k * 3 + c], 0.0f, 1.0f) * 255.0f + 0.5f);
    gchar *b64 = g_base64_encode(rgb, (gsize)w * h * 3);
    g_free(rgb);
    if(!b64) { *err = g_strdup("out of memory"); goto done; }
    engine_add_string(b, "rgb", b64);
    g_free(b64);
  }
  if(out)
  {
    FILE *f = g_fopen(out, "wb");
    if(!f) { *err = g_strdup_printf("could not write '%s'", out); goto done; }
    fprintf(f, "P6\n%d %d\n255\n", w, h);
    for(size_t k = 0; k < (size_t)w * h; k++)
      for(int c = 0; c < 3; c++)
      {
        const int v = (int)(CLAMP(srgb[k * 3 + c], 0.0f, 1.0f) * 255.0f + 0.5f);
        fputc(v, f);
      }
    fclose(f);
    engine_add_string(b, "out", out);
  }

  engine_add_int(b, "w", w);
  engine_add_int(b, "h", h);
  engine_add_int(b, "tiles", tiles_run);
  engine_add_double(b, "infer_ms", infer_ms);
  engine_add_double(b, "total_ms", (g_get_monotonic_time() - t0) / 1000.0);
  ok = TRUE;

done:
  g_free(rgba); g_free(srgb); g_free(fill); g_free(acc); g_free(wacc);
  g_free(mask); g_free(alpha);
  return ok;
}
