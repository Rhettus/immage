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

/* lama_remove — generative removal preview and Apply (design rev 4).
 *
 * Two commands share the single tagged export owner and the hold-time
 * snapshot:
 *
 *   lama_remove (preview): {"cmd":"lama_remove","tag":N,"imgid":<snapshot>,
 *     "max_edge":px,"rects":[[x,y,w,h],...],"mask":{gray,width,height},
 *     "out":<ppm path, optional>}
 *     Reply: base64 RGB + w/h/tiles/infer_ms/total_ms; optional PPM out.
 *
 *   lama_apply (Apply): {"cmd":"lama_apply","tag":N,"job":J,
 *     "imgid":<snapshot>,"source_imgid":<real>,"mask":{...},"rects":[...],
 *     "out":<temp .part path>,"target":<final path>,
 *     "reservation":<hidden .reserve path>,"request":<page generation>}
 *     Full-resolution native baseline patch, DNG/JPEG write with the
 *     design's metadata sequence, atomic no-replace publication, generated
 *     import, checked history inheritance, final reply with
 *     path/original/image/stale/snapshot_hash/current_hash.
 *
 * Both use the SAME native baseline patch path (engine/lama_baseline.c):
 * open the snapshot's native pixels (uint16 Bayer or X-Trans CFA or 4ch uint8 JPEG),
 * reproject the shown-image mask onto the full native grid, run tiled LaMa
 * inference on the color-managed proxy, composite only masked regions.
 * Preview renders the patched baseline through the snapshot's full history
 * at max_edge; Apply writes the patched native pixels at full resolution.
 * The old post-pipeline composite is retired for this flow.
 *
 * Only the tagged export thread owns the model pointers. The context is
 * cached between requests and released by an export-owner idle job or
 * drain-first shutdown; the wrapper environment is process-lifetime.
 */

#include "engine.h"
#include "lama_baseline.h"

#include <math.h>

#define LR_TILE 512
#define LR_STRIDE 384

// ---------------------------------------------------------------- model (engine's own ORT path)
#ifdef HAVE_AI
static dt_ai_environment_t *_lr_env = NULL;
static ort_lama_context_t *_lr_ctx = NULL;
#endif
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

// ---------------------------------------------------------------- inference callback for lama_baseline
// Adapts the existing _lr_infer to the lama_baseline_infer_fn signature.
// img512/mask512/out512 are HWC float at 512; out HWC [0,1].
//
// The model is ensured lazily on the first actual inference call so an
// empty-mask no-op succeeds without a model present. Missing model fails
// clearly on the first real tile.
typedef struct
{
  char **err;
  double *infer_ms;
  int *tiles;          // count of successful inference calls
  gboolean model_ready; // _lr_model_ensure succeeded at least once
} _lr_infer_ctx_t;

static int _lr_infer_cb(const float *img512, const float *mask512,
                        float *out512, void *userdata)
{
  _lr_infer_ctx_t *ctx = (_lr_infer_ctx_t *)userdata;
#ifdef HAVE_AI
  // Ensure the model is loaded before the first actual ort_lama_run.
  // Cached thereafter via ctx->model_ready and the static _lr_ctx.
  if(!ctx->model_ready)
  {
    if(!_lr_model_ensure(ctx->err)) return 1;
    ctx->model_ready = TRUE;
  }
  const gint64 ti = g_get_monotonic_time();
  // CHW planar input tensors
  float *chw = g_try_malloc(3 * LR_TILE * LR_TILE * sizeof(float));
  float *m1 = g_try_malloc(LR_TILE * LR_TILE * sizeof(float));
  float *out_chw = g_try_malloc(3 * LR_TILE * LR_TILE * sizeof(float));
  if(!chw || !m1 || !out_chw)
  {
    *ctx->err = g_strdup("out of memory");
    g_free(chw); g_free(m1); g_free(out_chw);
    return 1;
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
    *ctx->err = g_strdup_printf("dt_ai_run failed (%d)", rc);
    g_free(chw); g_free(m1); g_free(out_chw);
    return 1;
  }
  // the export emits [0,255]-scale floats; normalise and de-planarise
  for(int y = 0; y < LR_TILE; y++)
    for(int x = 0; x < LR_TILE; x++)
    {
      const size_t p = (size_t)y * LR_TILE + x;
      for(int c = 0; c < 3; c++)
        out512[p * 3 + c] = out_chw[((size_t)c * LR_TILE + y) * LR_TILE + x] / 255.0f;
    }
  g_free(chw); g_free(m1); g_free(out_chw);
  if(ctx->infer_ms) *ctx->infer_ms += (g_get_monotonic_time() - ti) / 1000.0;
  if(ctx->tiles) (*ctx->tiles)++;
  return 0;
#else
  *ctx->err = g_strdup("engine built without USE_AI");
  return 1;
#endif
}


// ---------------------------------------------------------------- progress and cancellation
// Progress replies use the same tagged JSON format as export.c's
// _merge_report: {"tag":N,"progress":true,"done":D,"total":T,"stage":S,
// "last":B}. The `created` stage carries optional path/imgid/request.
//
// Cancellation uses export.c's shared _merge_canceled flag via the public
// export_merge_is_canceled(job) getter — the same flag and lock as every
// other export-thread merge. Pre-publication cancellation errors are
// exactly "stopped" so background.ts recognizes Stop. Once published, the
// target is never deleted and import/inheritance always finish.

typedef struct
{
  FILE *out;           // NULL when the request has no tag
  gint64 tag, job;
  gint64 request;      // page generation for stale-reply discard
  gboolean published;  // set after files_publish_no_replace succeeds;
                       // cancellation is ignored once published
} _lama_progress_t;

// Report a progress line. Returns FALSE when canceled (pre-publication
// only; once published, cancellation is ignored and import/inherit finish).
static gboolean _lama_report(const _lama_progress_t *pr, const char *stage,
                             const int done, const int total,
                             const gboolean last,
                             const char *path, const dt_imgid_t imgid)
{
  if(!pr->published && export_merge_is_canceled(pr->job)) return FALSE;
  if(!pr->out) return TRUE;
  JsonBuilder *pb = json_builder_new();
  json_builder_begin_object(pb);
  json_builder_set_member_name(pb, "tag");
  json_builder_add_int_value(pb, pr->tag);
  json_builder_set_member_name(pb, "progress");
  json_builder_add_boolean_value(pb, TRUE);
  json_builder_set_member_name(pb, "done");
  json_builder_add_int_value(pb, done);
  json_builder_set_member_name(pb, "total");
  json_builder_add_int_value(pb, total);
  json_builder_set_member_name(pb, "stage");
  json_builder_add_string_value(pb, stage);
  json_builder_set_member_name(pb, "last");
  json_builder_add_boolean_value(pb, last);
  if(pr->request)
  {
    json_builder_set_member_name(pb, "request");
    json_builder_add_int_value(pb, pr->request);
  }
  if(path)
  {
    json_builder_set_member_name(pb, "path");
    json_builder_add_string_value(pb, path);
  }
  if(dt_is_valid_imgid(imgid))
  {
    json_builder_set_member_name(pb, "imgid");
    json_builder_add_int_value(pb, imgid);
  }
  json_builder_end_object(pb);
  engine_reply(pr->out, pb);
  g_object_unref(pb);
  return TRUE;
}

// Progress callback for lama_baseline_apply: reports tiles and checks
// cancellation between tiles.
typedef struct
{
  _lama_progress_t *pr;
  const char *stage;
} _lama_tile_progress_t;

static int _lama_tile_progress_cb(int done, int total, void *userdata)
{
  _lama_tile_progress_t *tp = (_lama_tile_progress_t *)userdata;
  engine_background_yield();
  return _lama_report(tp->pr, tp->stage, done, total, FALSE, NULL, NO_IMGID) ? 0 : 1;
}

// ---------------------------------------------------------------- mask decoding
// Decode the request's shown-image mask (base64 gray raster + normalized
// rects) into a single mw*mh uint8 buffer. The mask is rasterized against
// the shown image of processed_width x processed_height; feathering happens
// in shown-image space before reprojection sampling, as the design requires.
//
// Returns the mask buffer (caller frees) and sets *mw/*mh. NULL on error.
static uint8_t *_lama_decode_mask(JsonObject *req,
                                  const int processed_width,
                                  const int processed_height,
                                  int *mw, int *mh,
                                  char **err)
{
  JsonArray *rects = json_object_has_member(req, "rects")
    ? json_object_get_array_member(req, "rects") : NULL;
  JsonNode *mask_node = json_object_get_member(req, "mask");
  JsonObject *mask_req = mask_node && JSON_NODE_HOLDS_OBJECT(mask_node)
    ? json_object_get_object_member(req, "mask") : NULL;
  if(mask_node && !JSON_NODE_HOLDS_NULL(mask_node) && !mask_req)
  {
    *err = g_strdup("invalid lama mask");
    return NULL;
  }
  if((!rects || json_array_get_length(rects) == 0) && !mask_req)
  {
    *err = g_strdup("no rects or mask given");
    return NULL;
  }

  // Determine the mask raster dimensions. If a mask object is given, use
  // its dimensions; otherwise size the raster to the shown image (capped).
  int w = 0, h = 0;
  uint8_t *gray = NULL;
  if(mask_req)
  {
    const char *encoded = json_object_get_string_member_with_default(mask_req, "gray", NULL);
    const gint64 rw = json_object_get_int_member_with_default(mask_req, "width", 0);
    const gint64 rh = json_object_get_int_member_with_default(mask_req, "height", 0);
    if(!encoded || rw <= 0 || rh <= 0 || rw > 4096 || rh > 4096)
    {
      *err = g_strdup("invalid lama mask dimensions");
      return NULL;
    }
    gsize len = 0;
    gray = g_base64_decode(encoded, &len);
    if(!gray || len != (gsize)(rw * rh))
    {
      g_free(gray);
      *err = g_strdup("invalid lama mask data");
      return NULL;
    }
    w = (int)rw;
    h = (int)rh;
  }
  else
  {
    // Rects only: rasterize at the shown-image resolution (capped at 4096).
    w = CLAMP(processed_width, 1, 4096);
    h = CLAMP(processed_height, 1, 4096);
    gray = g_malloc0((size_t)w * h);
  }

  // Add normalized rects to the raster. Rects are [x,y,w,h] in [0,1]
  // against the shown image; the mask raster shares those normalized
  // coordinates.
  const guint nrects = rects ? json_array_get_length(rects) : 0;
  for(guint r = 0; r < nrects; r++)
  {
    JsonNode *node = json_array_get_element(rects, r);
    JsonArray *rc = node ? json_node_get_array(node) : NULL;
    if(!rc || json_array_get_length(rc) < 4) continue;
    const double rx = json_array_get_double_element(rc, 0);
    const double ry = json_array_get_double_element(rc, 1);
    const double rw2 = json_array_get_double_element(rc, 2);
    const double rh2 = json_array_get_double_element(rc, 3);
    const int x0 = CLAMP((int)(rx * w), 0, w - 1), x1 = CLAMP((int)((rx + rw2) * w), 0, w);
    const int y0 = CLAMP((int)(ry * h), 0, h - 1), y1 = CLAMP((int)((ry + rh2) * h), 0, h);
    for(int y = y0; y < y1; y++)
      for(int x = x0; x < x1; x++)
        gray[(size_t)y * w + x] = 255;
  }

  // Feather in shown-image space before reprojection sampling, preserving
  // the prototype's radius-2, two-pass box blur and its hard cut just
  // outside the original mask dilated by 2. A plain blur without that cut
  // would spread into the surround and change pixels the user did not mask.
  const int feather_r = 2;
  const size_t count = (size_t)w * h;
  uint8_t *original = g_try_malloc(count);
  uint8_t *tmp = g_try_malloc(count);
  if(!original || !tmp)
  {
    g_free(original);
    g_free(tmp);
    g_free(gray);
    *err = g_strdup("out of memory");
    return NULL;
  }
  memcpy(original, gray, count);
  for(int pass = 0; pass < 2; pass++)
  {
    for(int y = 0; y < h; y++)
      for(int x = 0; x < w; x++)
      {
        int s = 0, n = 0;
        for(int d = -feather_r; d <= feather_r; d++)
        {
          const int xx = CLAMP(x + d, 0, w - 1);
          s += gray[(size_t)y * w + xx]; n++;
        }
        tmp[(size_t)y * w + x] = (uint8_t)(s / n);
      }
    for(int y = 0; y < h; y++)
      for(int x = 0; x < w; x++)
      {
        int s = 0, n = 0;
        for(int d = -feather_r; d <= feather_r; d++)
        {
          const int yy = CLAMP(y + d, 0, h - 1);
          s += tmp[(size_t)yy * w + x]; n++;
        }
        gray[(size_t)y * w + x] = (uint8_t)(s / n);
      }
  }
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      gboolean near = FALSE;
      for(int dy = -feather_r; dy <= feather_r && !near; dy++)
        for(int dx = -feather_r; dx <= feather_r; dx++)
        {
          const int nx = x + dx, ny = y + dy;
          if(nx >= 0 && ny >= 0 && nx < w && ny < h
             && original[(size_t)ny * w + nx] > 0)
          {
            near = TRUE;
            break;
          }
        }
      if(!near) gray[(size_t)y * w + x] = 0;
    }
  g_free(original);
  g_free(tmp);

  *mw = w;
  *mh = h;
  return gray;
}


// Headless known-pixel probe: inference is the identity in the same sRGB
// proxy domain as the real model. No model files or ORT context are touched.
typedef struct
{
  char **err;
  double *infer_ms;
  int *tiles;
} _lr_identity_ctx_t;

static int _lr_identity_cb(const float *img512, const float *mask512,
                           float *out512, void *userdata)
{
  (void)mask512;
  _lr_identity_ctx_t *ctx = (_lr_identity_ctx_t *)userdata;
  const gint64 start = g_get_monotonic_time();
  memcpy(out512, img512, (size_t)LR_TILE * LR_TILE * 3 * sizeof(float));
  *ctx->infer_ms += (g_get_monotonic_time() - start) / 1000.0;
  (*ctx->tiles)++;
  return 0;
}

gboolean lama_remove_fill_native(lama_baseline_t *b,
                                 const dt_imgid_t snap,
                                 const uint8_t *native_mask,
                                 const int max_edge,
                                 const gboolean identity_check,
                                 lama_baseline_progress_fn progress_fn,
                                 void *progress_data,
                                 double *infer_ms,
                                 int *tiles,
                                 char **err)
{
  // Run tiled inference + composite through the baseline. The real model is
  // ensured lazily inside _lr_infer_cb on the first actual tile; the headless
  // identity probe substitutes a memcpy in the identical proxy domain.
  int tile_count = 0;
  _lr_infer_ctx_t infer_ctx = {
    .err = err, .infer_ms = infer_ms, .tiles = &tile_count,
    .model_ready = FALSE
  };
  _lr_identity_ctx_t identity_ctx = {
    .err = err, .infer_ms = infer_ms, .tiles = &tile_count
  };
  lama_baseline_infer_fn infer_cb = identity_check ? _lr_identity_cb : _lr_infer_cb;
  void *infer_data = identity_check ? (void *)&identity_ctx : (void *)&infer_ctx;
  lama_baseline_clamp_report_t clamp_report;
  // the identity probe measures the color round trip, which only the native
  // size leaves unsampled
  const int fill_edge = identity_check ? 0 : lama_baseline_fill_edge(b, native_mask, max_edge);
  const lama_baseline_result_t apply_res = lama_baseline_apply(
    b, snap, native_mask, fill_edge,
    infer_cb, infer_data,
    progress_fn, progress_data,
    &clamp_report, err);
  if(apply_res != LAMA_BASELINE_OK)
  {
    // Normalize cancellation to exactly "stopped" for background.ts.
    if(apply_res == LAMA_BASELINE_ERR_CANCELLED)
    {
      g_free(*err);
      *err = g_strdup("stopped");
    }
    else if(!*err)
      *err = g_strdup_printf("baseline apply failed: %s",
                              lama_baseline_result_string(apply_res));
    return FALSE;
  }

  if(tiles) *tiles = tile_count;
  return TRUE;
}

// decode the request's mask, reproject it onto `b`'s native grid through
// `snap`'s edit and fill it. shared with the enhanced DNG (enhance.c), which
// gives `b` other sensor data than its file's first. *native_mask is the
// feathered alpha, the caller's to g_free()
gboolean lama_remove_fill(JsonObject *req,
                          lama_baseline_t *b,
                          const dt_imgid_t snap,
                          const int max_edge,
                          const gboolean identity_check,
                          lama_baseline_progress_fn progress_fn,
                          void *progress_data,
                          uint8_t **native_mask,
                          double *infer_ms,
                          int *tiles,
                          char **err)
{
  *native_mask = NULL;
  const int nw = lama_baseline_width(b);
  const int nh = lama_baseline_height(b);

  // The shown-image dimensions for mask rasterization (rects-only case):
  // use the native dimensions scaled to max_edge, matching what the page
  // rendered. These are NOT passed to reproject_mask — the mask is
  // normalized and reproject_mask uses the dummy pipe's actual processed
  // dimensions for sampling.
  const float shown_scale = max_edge > 0
    ? fminf(1.0f, (float)max_edge / (float)MAX(nw, nh)) : 1.0f;
  const int shown_w = MAX(1, (int)(nw * shown_scale));
  const int shown_h = MAX(1, (int)(nh * shown_scale));

  // Decode the shown-image mask (with shown-space feathering).
  int mw = 0, mh = 0;
  uint8_t *mask = _lama_decode_mask(req, shown_w, shown_h, &mw, &mh, err);
  if(!mask) return FALSE;

  // Reproject the shown-image mask onto the full native grid.
  uint8_t *nmask = g_try_malloc((size_t)nw * nh);
  if(!nmask)
  {
    g_free(mask);
    *err = g_strdup("out of memory for native mask");
    return FALSE;
  }
  const lama_baseline_result_t repro_res = lama_baseline_reproject_mask(
    b, snap, mask, mw, mh, nmask, err);
  g_free(mask);
  if(repro_res != LAMA_BASELINE_OK)
  {
    g_free(nmask);
    if(!*err) *err = g_strdup_printf("mask reprojection failed: %s",
                                      lama_baseline_result_string(repro_res));
    return FALSE;
  }

  if(!lama_remove_fill_native(b, snap, nmask, max_edge, identity_check, progress_fn, progress_data,
                              infer_ms, tiles, err))
  {
    g_free(nmask);
    return FALSE;
  }

  *native_mask = nmask;
  return TRUE;
}

// ---------------------------------------------------------------- shared pipeline helper
// Open the baseline, decode+reproject the mask, run tiled inference and
// composite. Shared by preview and Apply so both use the identical native
// baseline patch path.
//
// The model is NOT ensured here: _lr_infer_cb ensures it lazily on the
// first actual tile, so an empty-mask no-op succeeds without a model.
//
// On success *baseline owns the patched native pixels; the caller must
// lama_baseline_close() it. native_mask is freed by the caller.
// *tiles receives the count of successful inference calls.
static gboolean _lama_run_pipeline(JsonObject *req,
                                   const dt_imgid_t snap,
                                   const int max_edge,
                                   const gboolean identity_check,
                                   lama_baseline_t **baseline,
                                   uint8_t **native_mask,
                                   int *native_w, int *native_h,
                                   double *infer_ms,
                                   int *tiles,
                                   _lama_progress_t *progress,
                                   const char *progress_stage,
                                   char **err)
{
  *baseline = NULL;
  *native_mask = NULL;
  if(tiles) *tiles = 0;

  // Open the native baseline from the hold-time snapshot.
  lama_baseline_t *b = NULL;
  const lama_baseline_result_t open_res = lama_baseline_open(snap, &b, err);
  if(open_res != LAMA_BASELINE_OK)
  {
    if(!*err) *err = g_strdup_printf("cannot open baseline: %s",
                                      lama_baseline_result_string(open_res));
    return FALSE;
  }

  _lama_tile_progress_t tile_progress = { .pr = progress, .stage = progress_stage };
  uint8_t *nmask = NULL;
  if(!lama_remove_fill(req, b, snap, max_edge, identity_check,
                       progress ? _lama_tile_progress_cb : NULL, &tile_progress,
                       &nmask, infer_ms, tiles, err))
  {
    lama_baseline_close(b);
    return FALSE;
  }

  *baseline = b;
  *native_mask = nmask;
  *native_w = lama_baseline_width(b);
  *native_h = lama_baseline_height(b);
  return TRUE;
}

// ---------------------------------------------------------------- preview command
gboolean lama_remove_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
  {
    *err = g_strdup("no valid image given");
    return FALSE;
  }
  const dt_imgid_t source_imgid = json_object_get_int_member_with_default(req, "source_imgid", imgid);
  const int max_edge = json_object_get_int_member_with_default(req, "max_edge", 768);
  const char *out = json_object_get_string_member_with_default(req, "out", NULL);

  const gint64 t0 = g_get_monotonic_time();
  gboolean ok = FALSE;
  lama_baseline_t *baseline = NULL;
  uint8_t *native_mask = NULL;
  float *rgba = NULL;
  int native_w = 0, native_h = 0;
  double infer_ms = 0.0;
  int tiles = 0;

  // Preview gets a no-output progress context so engine_background_yield()
  // still runs between tiles (the tile progress callback calls it before
  // checking _lama_report, which returns TRUE immediately when out==NULL).
  _lama_progress_t preview_progress = {
    .out = NULL, .tag = 0, .job = 0, .request = 0, .published = FALSE
  };

  // Run the shared native baseline pipeline.
  if(!_lama_run_pipeline(req, imgid, max_edge, FALSE, &baseline, &native_mask,
                         &native_w, &native_h, &infer_ms, &tiles,
                         &preview_progress, "inference", err))
    goto done;

  // The render reads the patched baseline, not the native mask. Release the
  // full-frame mask before allocating the preview pipe and its output.
  g_free(native_mask);
  native_mask = NULL;

  // Render the patched native pixels through the snapshot's full history.
  int w = 0, h = 0;
  const lama_baseline_result_t render_res = lama_baseline_render_preview(
    baseline, imgid, source_imgid, max_edge, &rgba, &w, &h, err);
  if(render_res != LAMA_BASELINE_OK || !rgba)
  {
    if(!*err) *err = g_strdup_printf("preview render failed: %s",
                                      lama_baseline_result_string(render_res));
    goto done;
  }

  // Convert linear Rec.2020 RGBA to display sRGB RGB for the reply.
  // (Same proxy transform as the original prototype.)
  {
    guchar *rgb = g_try_malloc((size_t)w * h * 3);
    if(!rgb) { *err = g_strdup("out of memory"); goto done; }
    for(size_t k = 0; k < (size_t)w * h; k++)
    {
      // Rec.2020 -> XYZ -> sRGB -> gamma (matches the original _lr_to_srgb)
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
          xyz[i] += r2x[i][j] * rgba[4 * k + j];
      for(int i = 0; i < 3; i++)
        for(int j = 0; j < 3; j++)
          lin[i] += x2s[i][j] * xyz[j];
      for(int c = 0; c < 3; c++)
      {
        const float v = fmaxf(lin[c], 0.0f);
        const float s = v <= 0.0031308f ? 12.92f * v
                                        : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
        rgb[k * 3 + c] = (guchar)(CLAMP(s, 0.0f, 1.0f) * 255.0f + 0.5f);
      }
    }
    gchar *b64 = g_base64_encode(rgb, (gsize)w * h * 3);
    if(!b64) { g_free(rgb); *err = g_strdup("out of memory"); goto done; }
    engine_add_string(b, "rgb", b64);
    g_free(b64);

    // Optional PPM out for drivers.
    if(out)
    {
      FILE *f = g_fopen(out, "wb");
      if(!f) { g_free(rgb); *err = g_strdup_printf("could not write '%s'", out); goto done; }
      fprintf(f, "P6\n%d %d\n255\n", w, h);
      fwrite(rgb, 1, (size_t)w * h * 3, f);
      fclose(f);
      engine_add_string(b, "out", out);
    }
    g_free(rgb);
  }

  engine_add_int(b, "w", w);
  engine_add_int(b, "h", h);
  engine_add_int(b, "tiles", tiles);
  engine_add_double(b, "infer_ms", infer_ms);
  engine_add_double(b, "total_ms", (g_get_monotonic_time() - t0) / 1000.0);
  ok = TRUE;

done:
  g_free(rgba);
  g_free(native_mask);
  if(baseline) lama_baseline_close(baseline);
  return ok;
}


// ---------------------------------------------------------------- headless identity probe
static int _lama_compare_double(gconstpointer a, gconstpointer b)
{
  const double x = *(const double *)a, y = *(const double *)b;
  return (x > y) - (x < y);
}

// Verification-only command routed through the same tagged export owner and
// hold-time snapshot as preview/Apply. Identity inference makes the native
// round trip measurable without a model: wrong working color space, WB/matrix
// duplication, rawprepare normalization/crop offsets and band seams show up as
// CFA errors. The reply reports metrics; the Python gate owns its thresholds.
gboolean lama_identity_check_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t snap = json_object_get_int_member_with_default(req, "imgid", 0);
  lama_baseline_t *baseline = NULL;
  uint8_t *native_mask = NULL;
  GArray *full_values = NULL;
  GArray *domain_values = NULL;
  int w = 0, h = 0, tiles = 0;
  double infer_ms = 0.0;
  gboolean ok = FALSE;
  if(!_lama_run_pipeline(req, snap, 0, TRUE, &baseline, &native_mask,
                         &w, &h, &infer_ms, &tiles, NULL, "identity", err))
    goto done;
  if(lama_baseline_kind(baseline) != LAMA_BASELINE_KIND_RAW_CFA_U16)
  {
    *err = g_strdup("lama_identity_check requires a uint16 Bayer or X-Trans RAW snapshot");
    goto done;
  }

  const uint16_t *source = (const uint16_t *)lama_baseline_source_pixels(baseline);
  const uint16_t *patched = (const uint16_t *)lama_baseline_native_pixels(baseline);
  float black[4] = { 0 }, range[4] = { 1, 1, 1, 1 };
  float white = 0.0f, wb[4] = { 0 }, matrix[4][3] = { { 0 } };
  int crop_x = 0, crop_y = 0, p_width = 0, p_height = 0;
  lama_baseline_cfa_t cfa = { 0 };
  lama_baseline_raw_info(baseline, &cfa, black, range, &white, wb, matrix,
                         &crop_x, &crop_y, &p_width, &p_height);
  int work_w = 0, work_h = 0, work_crop_x = 0, work_crop_y = 0;
  lama_baseline_working_info(baseline, &work_w, &work_h, &work_crop_x, &work_crop_y);
  const float *working = lama_baseline_working_pixels(baseline);
  const float exposure = lama_baseline_exposure(baseline);
  float proxy_wb[3] = { 1.0f, 1.0f, 1.0f };
  if(wb[0] > 0.0f && wb[1] > 0.0f && wb[2] > 0.0f)
  {
    proxy_wb[0] = wb[0] / wb[1];
    proxy_wb[2] = wb[2] / wb[1];
  }

  uint64_t masked = 0, changed = 0, full_masked = 0, full_changed = 0;
  uint64_t domain_masked = 0, domain_changed = 0, domain_excluded = 0;
  int outside_max = 0, inside_max = 0, max_x = -1, max_y = -1, max_alpha = 0;
  int domain_max_x = -1, domain_max_y = -1;
  double sum_normalized = 0.0, max_normalized = 0.0;
  double full_sum = 0.0, full_max = 0.0, boundary_max = 0.0, interior_max = 0.0;
  double domain_sum = 0.0, domain_max = 0.0;
  full_values = g_array_new(FALSE, FALSE, sizeof(double));
  domain_values = g_array_new(FALSE, FALSE, sizeof(double));
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t k = (size_t)y * w + x;
      const int diff = ABS((int)source[k] - (int)patched[k]);
      if(native_mask[k] == 0)
      {
        outside_max = MAX(outside_max, diff);
        continue;
      }
      masked++;
      if(diff) changed++;
      const int parity = ((y & 1) << 1) | (x & 1);
      const double normalized = range[parity] > 0.0f ? diff / range[parity] : diff;
      sum_normalized += normalized;
      if(normalized > max_normalized)
      {
        max_normalized = normalized;
        inside_max = diff;
        max_x = x;
        max_y = y;
        max_alpha = native_mask[k];
      }
      // Reprojection can turn a nominal 255 cell into 254 at cell centers.
      // "full" metrics therefore mean the core at alpha >= 250, not feather.
      if(native_mask[k] >= 250)
      {
        full_masked++;
        if(diff) full_changed++;
        full_sum += normalized;
        full_max = MAX(full_max, normalized);
        g_array_append_val(full_values, normalized);
      }

      // The proxy contract is exact only inside its documented valid domain.
      // Measure that domain independently and retain every clamp exclusion in
      // the reply; out-of-domain identity error is not a color-roundtrip pass.
      gboolean domain = FALSE;
      const int wx = x - work_crop_x, wy = y - work_crop_y;
      if(working && wx >= 0 && wy >= 0 && wx < work_w && wy < work_h)
      {
        const size_t wi = ((size_t)wy * work_w + wx) * 3;
        float srgb[3], recovered[3];
        gboolean clamp_neg = FALSE, clamp_white = FALSE, inverse_clamped = FALSE;
        lama_baseline_proxy_forward(working + wi, proxy_wb, matrix, exposure,
                                    srgb, &clamp_neg, &clamp_white);
        lama_baseline_proxy_inverse(srgb, proxy_wb, matrix, exposure,
                                    recovered, &inverse_clamped);
        domain = !clamp_neg && !clamp_white && !inverse_clamped;
      }
      if(domain)
      {
        domain_masked++;
        if(diff) domain_changed++;
        domain_sum += normalized;
        if(normalized > domain_max)
        {
          domain_max = normalized;
          domain_max_x = x;
          domain_max_y = y;
        }
        g_array_append_val(domain_values, normalized);
      }
      else
        domain_excluded++;

      const int band_row = y & 255;
      if(band_row <= 1 || band_row >= 254)
        boundary_max = MAX(boundary_max, normalized);
      else
        interior_max = MAX(interior_max, normalized);
    }
  const double mean_normalized = masked ? sum_normalized / masked : 0.0;
  const double full_mean = full_masked ? full_sum / full_masked : 0.0;
  g_array_sort(full_values, _lama_compare_double);
  const double full_p99 = full_masked
    ? g_array_index(full_values, double, (guint)(0.99 * (full_masked - 1))) : 0.0;
  const double domain_mean = domain_masked ? domain_sum / domain_masked : 0.0;
  g_array_sort(domain_values, _lama_compare_double);
  const double domain_p99 = domain_masked
    ? g_array_index(domain_values, double, (guint)(0.99 * (domain_masked - 1))) : 0.0;

  // Diagnose the worst site in the three distinct domains: native ADC,
  // demosaiced working camera RGB, and patched native ADC.
  int worst_parity = -1, worst_channel = -1, worst_wx = -1, worst_wy = -1;
  double worst_source_normalized = 0.0, worst_working_normalized = 0.0;
  double worst_patched_normalized = 0.0;
  if(max_x >= 0 && max_y >= 0)
  {
    const size_t k = (size_t)max_y * w + max_x;
    worst_parity = ((max_y & 1) << 1) | (max_x & 1);
    worst_channel = lama_baseline_fc(max_y, max_x, &cfa);
    worst_wx = max_x - work_crop_x;
    worst_wy = max_y - work_crop_y;
    if(working && worst_wx >= 0 && worst_wy >= 0
       && worst_wx < work_w && worst_wy < work_h)
      worst_working_normalized = working[(size_t)worst_wy * work_w * 3
                                        + worst_wx * 3 + worst_channel];
    worst_source_normalized = (source[k] - black[worst_parity]) / range[worst_parity];
    worst_patched_normalized = (patched[k] - black[worst_parity]) / range[worst_parity];
  }

  const gboolean pass = domain_masked >= 100 && domain_masked * 100 >= masked
                     && tiles > 0 && outside_max == 0
                     && domain_mean <= 0.01 && domain_max <= 0.05;

  engine_add_int(b, "tiles", tiles);
  engine_add_int(b, "masked_samples", masked);
  engine_add_int(b, "changed_samples", changed);
  engine_add_int(b, "full_masked_samples", full_masked);
  engine_add_int(b, "full_changed_samples", full_changed);
  engine_add_int(b, "outside_max_adc", outside_max);
  engine_add_int(b, "inside_max_adc", inside_max);
  engine_add_int(b, "inside_max_x", max_x);
  engine_add_int(b, "inside_max_y", max_y);
  engine_add_int(b, "inside_max_alpha", max_alpha);
  engine_add_int(b, "worst_parity", worst_parity);
  engine_add_int(b, "worst_channel", worst_channel);
  engine_add_int(b, "worst_work_x", worst_wx);
  engine_add_int(b, "worst_work_y", worst_wy);
  engine_add_double(b, "worst_source_normalized", worst_source_normalized);
  engine_add_double(b, "worst_working_normalized", worst_working_normalized);
  engine_add_double(b, "worst_patched_normalized", worst_patched_normalized);
  engine_add_double(b, "infer_ms", infer_ms);
  engine_add_double(b, "inside_mean_normalized", mean_normalized);
  engine_add_double(b, "inside_max_normalized", max_normalized);
  engine_add_double(b, "full_mean_normalized", full_mean);
  engine_add_double(b, "full_max_normalized", full_max);
  engine_add_double(b, "full_p99_normalized", full_p99);
  engine_add_int(b, "domain_masked_samples", domain_masked);
  engine_add_int(b, "domain_changed_samples", domain_changed);
  engine_add_int(b, "domain_excluded_samples", domain_excluded);
  engine_add_int(b, "domain_max_x", domain_max_x);
  engine_add_int(b, "domain_max_y", domain_max_y);
  engine_add_double(b, "domain_mean_normalized", domain_mean);
  engine_add_double(b, "domain_max_normalized", domain_max);
  engine_add_double(b, "domain_p99_normalized", domain_p99);
  engine_add_double(b, "exposure", exposure);
  engine_add_double(b, "band_boundary_max_normalized", boundary_max);
  engine_add_double(b, "band_interior_max_normalized", interior_max);
  json_builder_set_member_name(b, "pass");
  json_builder_add_boolean_value(b, pass);
  engine_add_int(b, "width", w);
  engine_add_int(b, "height", h);
  engine_add_int(b, "filters", cfa.filters);
  engine_add_int(b, "work_width", work_w);
  engine_add_int(b, "work_height", work_h);
  engine_add_int(b, "work_crop_x", work_crop_x);
  engine_add_int(b, "work_crop_y", work_crop_y);
  engine_add_int(b, "crop_x", crop_x);
  engine_add_int(b, "crop_y", crop_y);
  engine_add_int(b, "p_width", p_width);
  engine_add_int(b, "p_height", p_height);
  engine_add_double(b, "white", white);
  json_builder_set_member_name(b, "black");
  json_builder_begin_array(b);
  for(int i = 0; i < 4; i++) json_builder_add_double_value(b, black[i]);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "range");
  json_builder_begin_array(b);
  for(int i = 0; i < 4; i++) json_builder_add_double_value(b, range[i]);
  json_builder_end_array(b);
  ok = TRUE;

done:
  if(full_values) g_array_free(full_values, TRUE);
  if(domain_values) g_array_free(domain_values, TRUE);
  g_free(native_mask);
  if(baseline) lama_baseline_close(baseline);
  return ok;
}

// ---------------------------------------------------------------- history hash helpers
// Compare two history hash values (current hash only, matching
// session.c::_paste_same_hash).
static gboolean _lama_same_hash(const dt_history_hash_values_t *a,
                                const dt_history_hash_values_t *b)
{
  return a->current_len == b->current_len
    && (!a->current_len || !memcmp(a->current, b->current, a->current_len));
}

// ---------------------------------------------------------------- Apply command
// Request fields (set by export.c dispatch + Rust):
//   imgid        hold-time snapshot (set by export.c from session_hold_take)
//   source_imgid real source image (set by export.c before the snapshot swap)
//   out          temp .part path for the write
//   target       final target path
//   reservation  hidden .reserve path (unlinked after publication)
//   request      page generation for stale-reply discard
//   tag, job     progress reply routing and cancellation
//   mask, rects  shown-image mask (same format as preview)
//
// The source file is never modified. Once published, the target is never
// deleted; later errors name the created path and the failed step.
// Pre-publication cancellation errors are exactly "stopped".
gboolean lama_apply_run(JsonObject *req, JsonBuilder *b, FILE *out, char **err)
{
  const dt_imgid_t snap = json_object_get_int_member_with_default(req, "imgid", 0);
  const dt_imgid_t source_imgid = json_object_get_int_member_with_default(req, "source_imgid", 0);
  const char *temp = json_object_get_string_member_with_default(req, "out", NULL);
  const char *target = json_object_get_string_member_with_default(req, "target", NULL);
  const char *reservation = json_object_get_string_member_with_default(req, "reservation", NULL);
  const gint64 request_gen = json_object_get_int_member_with_default(req, "request", 0);
  const gint64 job = json_object_get_int_member_with_default(req, "job", 0);

  if(!dt_is_valid_imgid(snap) || !dt_image_exists(snap))
  {
    *err = g_strdup("no valid snapshot given");
    return FALSE;
  }
  if(!dt_is_valid_imgid(source_imgid) || !dt_image_exists(source_imgid))
  {
    *err = g_strdup("no valid source image given");
    return FALSE;
  }
  if(!temp || !*temp || !target || !*target || !reservation || !*reservation)
  {
    *err = g_strdup("lama_apply requires out (temp), target and reservation paths");
    return FALSE;
  }

  // ---- Name safety (fix 7): validate target and derive the expected
  // temp/reservation paths. Require exact string equality with the request
  // values before any file work, so cleanup/publication cannot touch
  // unrelated paths.
  {
    char *name_err = NULL;
    if(!files_remove_target_name_valid(target, &name_err))
    {
      *err = name_err ? name_err : g_strdup("invalid removal target name");
      return FALSE;
    }
  }
  {
    gchar *expected_reservation = files_remove_reservation_path(target);
    gchar *job_str = g_strdup_printf("%" G_GINT64_FORMAT, job);
    gchar *expected_temp = files_remove_part_path(target, job_str);
    g_free(job_str);
    const gboolean res_ok = expected_reservation
      && !g_strcmp0(expected_reservation, reservation);
    const gboolean temp_ok = expected_temp
      && !g_strcmp0(expected_temp, temp);
    g_free(expected_reservation);
    g_free(expected_temp);
    if(!res_ok || !temp_ok)
    {
      *err = g_strdup("lama_apply temp/reservation paths do not match the "
                      "derived removal paths for this target and job");
      return FALSE;
    }
  }

  // ---- Stale library row check (fix 6): while the target is still absent
  // and before inference/publication, fail clearly if a stale row reserves
  // this name.
  {
    char *stale_err = NULL;
    if(library_generated_name_stale(target, &stale_err))
    {
      *err = stale_err ? stale_err
        : g_strdup_printf("target name %s is reserved by a stale library row", target);
      return FALSE;
    }
    g_free(stale_err);
  }

  _lama_progress_t progress = {
    .out = json_object_has_member(req, "tag") ? out : NULL,
    .tag = json_object_get_int_member_with_default(req, "tag", 0),
    .job = job,
    .request = request_gen,
    .published = FALSE,
  };

  const gint64 t0 = g_get_monotonic_time();
  gboolean ok = FALSE;
  lama_baseline_t *baseline = NULL;
  uint8_t *native_mask = NULL;
  int native_w = 0, native_h = 0;
  double infer_ms = 0.0;
  int tiles = 0;
  dt_imgid_t dst = NO_IMGID;
  char *original_path = NULL;
  uint8_t *exif = NULL;
  int exif_len = 0;

  // ---- History hashes (fix 3): snapshots do not inherit history_hash
  // rows, so write the snapshot's hash from its immutable hold-time history
  // first, then read it back. The stale check at the end compares this
  // snapshot hash against the source's current hash (read once), catching
  // edits between hold and Apply start as well as during Apply.
  dt_history_hash_values_t snapshot_hash = { 0 };
  dt_history_hash_values_t current_hash = { 0 };
  dt_history_hash_write_from_history(snap, DT_HISTORY_HASH_CURRENT);
  dt_history_hash_read(snap, &snapshot_hash);
  if(!snapshot_hash.current || snapshot_hash.current_len <= 0)
  {
    *err = g_strdup("cannot compute the hold-time history hash");
    goto done;
  }

  // Resolve the source file path for EXIF/ICC reading.
  {
    char path[PATH_MAX] = { 0 };
    gboolean from_cache = FALSE;
    dt_image_full_path(source_imgid, path, sizeof(path), &from_cache);
    if(!path[0])
    {
      *err = g_strdup("cannot resolve source image path");
      goto done;
    }
    original_path = g_strdup(path);
  }

  // Report the start. Pre-publication cancellation => exactly "stopped".
  if(!_lama_report(&progress, "baseline", 0, 1, FALSE, NULL, NO_IMGID))
  {
    *err = g_strdup("stopped");
    goto done;
  }

  // Run the shared native baseline pipeline at FULL resolution (max_edge=0).
  if(!_lama_run_pipeline(req, snap, 0, FALSE, &baseline, &native_mask,
                         &native_w, &native_h, &infer_ms, &tiles,
                         &progress, "inference", err))
    goto done;

  // Check cancellation before the write.
  if(export_merge_is_canceled(progress.job))
  {
    *err = g_strdup("stopped");
    goto done;
  }

  if(!_lama_report(&progress, "write", 0, 1, FALSE, NULL, NO_IMGID))
  {
    *err = g_strdup("stopped");
    goto done;
  }

  // ---- Source metadata (fix 2): shallow-copy dt_image_t under the cache
  // lock, then release immediately. No image cache lock is held across any
  // file/DB work below (same pattern as hdrmerge.c). The writer/metadata
  // fields used are inline in dt_image_t.
  dt_image_t source_meta;
  {
    const dt_image_t *held = dt_image_cache_get(source_imgid, 'r');
    if(!held)
    {
      *err = g_strdup("cannot read source image metadata");
      goto done;
    }
    source_meta = *held;
    dt_image_cache_read_release(held);
  }

  const lama_baseline_kind_t kind = lama_baseline_kind(baseline);
  const void *pixels = lama_baseline_native_pixels(baseline);
  if(!pixels)
  {
    *err = g_strdup("no patched pixels available");
    goto done;
  }

  // Write the patched native pixels with the design's metadata sequence.
  if(kind == LAMA_BASELINE_KIND_RAW_CFA_U16)
  {
    // RAW: read EXIF (dng_mode=TRUE) BEFORE the CFA writer, write with NULL
    // EXIF, then rendered_metadata merges it, then generative_remove_metadata
    // stamps orientation/lens. Order preserved per design rev 4.
    exif_len = dt_exif_read_blob(&exif, original_path, source_imgid,
                                 FALSE, native_w, native_h, TRUE);
    if(!exif || exif_len <= 0)
    {
      *err = g_strdup_printf("cannot read EXIF from source %s", original_path);
      goto done;
    }

    if(dt_imageio_dng_write_cfa_bayer(temp, (const uint16_t *)pixels,
                                      native_w, native_h, &source_meta,
                                      NULL, 0, NULL))
    {
      *err = g_strdup_printf("cannot write DNG %s", temp);
      goto done;
    }
    if(!rendered_metadata(temp, exif, exif_len, TRUE, NULL, 0))
    {
      *err = g_strdup_printf("cannot merge EXIF into %s", temp);
      goto done;
    }
    if(!generative_remove_metadata(temp, dt_image_orientation(&source_meta),
                                   &source_meta, exif, exif_len))
    {
      *err = g_strdup_printf("cannot stamp orientation/metadata on %s", temp);
      goto done;
    }
  }
  else // LAMA_BASELINE_KIND_JPEG_U8_4CH
  {
    // JPEG: read EXIF (dng_mode=TRUE preserves stored orientation), write
    // 4ch uint8 at quality 95, merge EXIF through exiv2, then embed the SOURCE
    // input ICC. The low-level dt_imageio_jpeg_write marker API takes a raw
    // TIFF blob without the JPEG "Exif\0\0" prefix, so passing the blob there
    // would create an unreadable APP1. Match the normal export sequence:
    // pixels first, dt_exif_write_blob second, ICC last.
    const uint8_t *icc = NULL;
    size_t icc_len = 0;
    gboolean is_srgb = TRUE;
    lama_baseline_jpeg_icc(baseline, &icc, &icc_len, &is_srgb);
    exif_len = dt_exif_read_blob(&exif, original_path, source_imgid,
                                 is_srgb, native_w, native_h, TRUE);
    if(!exif || exif_len <= 0)
    {
      *err = g_strdup_printf("cannot read EXIF from source %s", original_path);
      goto done;
    }

    if(dt_imageio_jpeg_write(temp, (const uint8_t *)pixels,
                             native_w, native_h, 95, NULL, 0))
    {
      *err = g_strdup_printf("cannot write JPEG %s", temp);
      goto done;
    }
    if(!dt_exif_write_blob(exif, (uint32_t)exif_len, temp, 1))
    {
      *err = g_strdup_printf("cannot merge EXIF into %s", temp);
      goto done;
    }

    // Embed the source ICC profile if the baseline captured one. ICC-less
    // JPEG is sRGB, so its EXIF ColorSpace is 1 rather than Uncalibrated.
    if(icc && icc_len > 0)
    {
      char *embed_err = embed_profile(temp, icc, icc_len);
      if(embed_err)
      {
        *err = embed_err;
        goto done;
      }
    }
  }

  // Check cancellation before publication.
  if(export_merge_is_canceled(progress.job))
  {
    *err = g_strdup("stopped");
    goto done;
  }

  if(!_lama_report(&progress, "publish", 0, 1, FALSE, NULL, NO_IMGID))
  {
    *err = g_strdup("stopped");
    goto done;
  }

  // Atomically publish without replacement. Only after success do we
  // unlink the hidden reservation.
  {
    char *pub_err = NULL;
    if(!files_publish_no_replace(temp, target, &pub_err))
    {
      *err = pub_err ? pub_err : g_strdup_printf("cannot publish %s", target);
      goto done;
    }
  }

  // ---- Publication succeeded. Set the published flag BEFORE the created
  // report so _lama_report ignores any cancellation from this point on.
  // Import/inherit always finish; the target is never deleted.
  progress.published = TRUE;
  g_unlink(reservation);

  // Emit `created` immediately after publication, before import/indexing.
  // It is not terminal: import and inheritance progress follow. The client
  // clears Stop on this stage because publication is the point of no return.
  _lama_report(&progress, "created", 1, 1, FALSE, target, NO_IMGID);

  // ---- Sidecar recheck (fix 8): use g_lstat immediately before import.
  // Any existing directory entry (including a dangling symlink) is a
  // conflict; errors other than ENOENT fail loudly. Post-publication
  // errors name the target.
  {
    char *sidecar = g_strdup_printf("%s.xmp", target);
    GStatBuf st;
    if(g_lstat(sidecar, &st) == 0)
    {
      *err = g_strdup_printf("file created at %s but a sidecar appeared before import; conflict", target);
      g_free(sidecar);
      goto done;
    }
    else if(errno != ENOENT)
    {
      *err = g_strdup_printf("file created at %s but sidecar check failed: %s",
                              target, g_strerror(errno));
      g_free(sidecar);
      goto done;
    }
    g_free(sidecar);
  }

  // Import the generated file. Post-publication: always finish, even if
  // Stop was pressed (progress.published makes _lama_report ignore it).
  _lama_report(&progress, "import", 0, 1, FALSE, NULL, NO_IMGID);
  {
    char *import_err = NULL;
    dst = library_import_generated(target, &import_err);
    if(!dt_is_valid_imgid(dst))
    {
      *err = g_strdup_printf("file created at %s but import failed: %s",
                              target, import_err ? import_err : "unknown");
      g_free(import_err);
      goto done;
    }
    g_free(import_err);
  }

  // Inherit the complete unchanged history from the hold-time snapshot.
  _lama_report(&progress, "inherit", 0, 1, FALSE, NULL, NO_IMGID);
  {
    char *inherit_err = NULL;
    if(!library_inherit_generative_remove(snap, dst, &inherit_err))
    {
      *err = g_strdup_printf("file created at %s (image %d) but inheritance failed: %s",
                              target, dst, inherit_err ? inherit_err : "unknown");
      g_free(inherit_err);
      goto done;
    }
    g_free(inherit_err);
  }
  _lama_report(&progress, "inherit", 1, 1, TRUE, target, dst);

  // ---- Stale check (fix 3): read the source's current hash ONCE and
  // compare against the snapshot hash. This catches edits between hold and
  // Apply start as well as during Apply. Imported images can predate the
  // history_hash row, so compute a missing current hash from the actual
  // history instead of reporting a false stale result.
  dt_history_hash_read(source_imgid, &current_hash);
  if(!current_hash.current || current_hash.current_len <= 0)
  {
    dt_history_hash_free(&current_hash);
    dt_history_hash_write_from_history(source_imgid, DT_HISTORY_HASH_CURRENT);
    dt_history_hash_read(source_imgid, &current_hash);
  }
  if(!current_hash.current || current_hash.current_len <= 0)
  {
    *err = g_strdup_printf("file created at %s but the source history hash is unavailable", target);
    goto done;
  }
  const gboolean stale = !_lama_same_hash(&snapshot_hash, &current_hash);

  // Final reply: path/original/image/stale/snapshot_hash/current_hash.
  // Hash fields are always present as strings (empty when no bytes).
  engine_add_string(b, "path", target);
  engine_add_string(b, "original", original_path);
  json_builder_set_member_name(b, "image");
  library_image_json(b, dst, TRUE);
  json_builder_set_member_name(b, "stale");
  json_builder_add_boolean_value(b, stale);
  engine_add_int(b, "imgid", dst);
  engine_add_int(b, "source_imgid", source_imgid);
  if(request_gen)
    engine_add_int(b, "request", request_gen);

  // Hash values as hex strings; empty string when no bytes.
  {
    gchar *hex = NULL;
    if(snapshot_hash.current && snapshot_hash.current_len > 0)
    {
      hex = g_malloc(snapshot_hash.current_len * 2 + 1);
      for(int i = 0; i < snapshot_hash.current_len; i++)
        sprintf(hex + i * 2, "%02x", snapshot_hash.current[i]);
      hex[snapshot_hash.current_len * 2] = '\0';
    }
    engine_add_string(b, "snapshot_hash", hex ? hex : "");
    g_free(hex);
  }
  {
    gchar *hex = NULL;
    if(current_hash.current && current_hash.current_len > 0)
    {
      hex = g_malloc(current_hash.current_len * 2 + 1);
      for(int i = 0; i < current_hash.current_len; i++)
        sprintf(hex + i * 2, "%02x", current_hash.current[i]);
      hex[current_hash.current_len * 2] = '\0';
    }
    engine_add_string(b, "current_hash", hex ? hex : "");
    g_free(hex);
  }

  engine_add_double(b, "infer_ms", infer_ms);
  engine_add_double(b, "total_ms", (g_get_monotonic_time() - t0) / 1000.0);
  ok = TRUE;

done:
  dt_history_hash_free(&snapshot_hash);
  dt_history_hash_free(&current_hash);
  g_free(original_path);
  if(exif) free(exif);
  g_free(native_mask);
  if(baseline) lama_baseline_close(baseline);

  // Before publication: remove only this job's verified temp and
  // reservation. After publication: never delete the target; errors above
  // name it. progress.published mirrors the local published state.
  if(!progress.published)
  {
    g_unlink(temp);
    g_unlink(reservation);
  }

  return ok;
}

// ---------------------------------------------------------------- candidate-availability check
// Tagged export-thread query used by Rust BEFORE export_hold, so a stale
// in-memory library row does not make every retry choose the same filename.
//
// Request: {"cmd":"lama_apply_check","tag":N,"target":<absolute path>}
// Reply:   {"available":true} or {"available":false,"reason":<stale_err>}
//
// This is a read-only query: no snapshot, no hold, no inference, no file
// creation, no new locks. library_generated_name_stale owns the rank-2
// import lock internally. An ordinary occupied candidate is NOT an engine
// error — the query itself succeeded and reports available=false.
gboolean lama_apply_check_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *target = json_object_get_string_member_with_default(req, "target", NULL);

  if(!target || !*target)
  {
    *err = g_strdup("lama_apply_check requires a target path");
    return FALSE;
  }

  // Validate the candidate name (same check as lama_apply_run).
  {
    char *name_err = NULL;
    if(!files_remove_target_name_valid(target, &name_err))
    {
      *err = name_err ? name_err : g_strdup("invalid removal target name");
      return FALSE;
    }
  }

  // If any directory entry already occupies the visible target, including
  // a dangling symlink, the candidate is occupied. This is an ordinary
  // "not available" result, not an engine error; a real stat failure is.
  {
    GStatBuf st;
    if(g_lstat(target, &st) == 0)
    {
      json_builder_set_member_name(b, "available");
      json_builder_add_boolean_value(b, FALSE);
      return TRUE;
    }
    if(errno != ENOENT)
    {
      *err = g_strdup_printf("cannot check removal target %s: %s", target, g_strerror(errno));
      return FALSE;
    }
  }

  // Target is absent: check for a stale in-memory library row that
  // reserves this name. The helper owns the rank-2 import lock.
  {
    char *stale_err = NULL;
    const gboolean stale = library_generated_name_stale(target, &stale_err);
    if(stale)
    {
      json_builder_set_member_name(b, "available");
      json_builder_add_boolean_value(b, FALSE);
      if(stale_err)
        engine_add_string(b, "reason", stale_err);
      g_free(stale_err);
      return TRUE;
    }
    g_free(stale_err);
  }

  // Candidate is available.
  json_builder_set_member_name(b, "available");
  json_builder_add_boolean_value(b, TRUE);
  return TRUE;
}
