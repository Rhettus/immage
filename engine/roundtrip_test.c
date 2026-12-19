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

// WP4 spike (notes/wp4-linear-dng-roundtrip.md): the no-op linear DNG round
// trip, the feasibility gate for a shared computational DNG. NOT production
// code: a test harness that proves whether the demosaiced scene-linear buffer
// extracted from darktable's pipe survives a write as a linear DNG
// (dng_write_linear_half) and a reimport with pixel-identical rendering.
//
// extract -> write -> reimport -> compare, twice: the linear buffers
// themselves (isolates half-float quantization, the white-balance divide and
// re-apply, and any raw-stage module a fresh import applies twice), and
// full-pipeline renders of both images through their own default histories
// (the rendering the user would see, compared in linear Rec.2020 floats so a
// display gamma cannot hide a difference).
//
// the command takes {"cmd": "roundtrip_test", "path": <raw file>, "tag": <n>,
// "out": <dng path>, "keep": <bool>, "max_edge": <px>, "dump": <prefix>} and
// replies with the diff statistics. "tag" routes it to the export thread,
// where a merge runs; untagged it runs in the main loop, as an untagged
// hdr_merge does. "out" names the DNG (kept); without it a temp file is
// written and removed unless "keep" is true. "max_edge" bounds both
// comparison renders for a quick run; the extraction and the DNG are always
// full resolution. "dump" writes both extracted linear buffers as raw
// float32 RGB to <prefix>.src.f32 and <prefix>.dng.f32, for offline
// analysis of the outliers and of highlight (>1.0) survival.

#include "engine.h"

// the raw-stage modules the extraction keeps, as export.c's _pano_keep: the
// raw's own steps up to demosaic and the lens's corrections, all before
// colorin, so the buffer stays in the camera's own color. only a module's
// first instance, unmasked. keep in sync with that list; it is static there.
static const char *_rt_keep[] = {
  "rawprepare", "temperature", "highlights", "cacorrect", "hotpixels", "rawdenoise", "demosaic",
  "denoiseprofile", "rotatepixels", "scalepixels", "lens", "cacorrectrgb", "flip",
};

static gboolean _rt_kept(const dt_iop_module_t *m)
{
  if(m->multi_priority != 0 || (m->blend_params && m->blend_params->mask_mode != DEVELOP_MASK_DISABLED))
    return FALSE;
  for(size_t k = 0; k < G_N_ELEMENTS(_rt_keep); k++)
    if(!g_strcmp0(m->op, _rt_keep[k])) return TRUE;
  return FALSE;
}

// the demosaiced scene-linear buffer of `imgid`, as _pano_frame() extracts a
// panorama frame (export.c): an export pipe with only the raw-stage modules
// kept, the white balance temperature applied and divided out again,
// processed without gamma. the result is 3 floats a pixel in the camera's own
// color, white balance not applied, 1.0 the sensor's white, values above it
// kept -- exactly dng_write_linear_half()'s input contract. `wb` gets the
// coefficients the pipe applied (and divided out), `as_shot` the image
// record's own, which the DNG writer stamps as AsShotNeutral, and `img` a
// copy of that record. the dims are the pipe's processed dims (post-rawprepare
// crop, post-flip), not the sensor's. caller g_free()s the buffer; NULL with
// *err set on failure.
static float *_rt_extract(const dt_imgid_t imgid, int *w, int *h, float wb[3], float as_shot[3],
                          dt_image_t *img, char **err)
{
  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, imgid);
  dt_mipmap_buffer_t buf;
  dt_mipmap_cache_get(&buf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  float *rgb = NULL;
  if(!buf.buf || !buf.width || !buf.height)
  {
    *err = g_strdup_printf("cannot read image %d", (int)imgid);
    goto early;
  }
  *img = dev.image_storage;
  if(img->flags & DT_IMAGE_4BAYER)
  {
    *err = g_strdup_printf("'%s' uses an unsupported four-color sensor", img->filename);
    goto early;
  }
  if(!dt_image_is_rawprepare_supported(img))
  {
    *err = g_strdup_printf("'%s' is not a raw", img->filename);
    goto early;
  }
  for(int c = 0; c < 3; c++) as_shot[c] = img->wb_coeffs[c];
  dt_dev_pixelpipe_t pipe;
  if(!dt_dev_pixelpipe_init_export(&pipe, img->width, img->height, IMAGEIO_RGB | IMAGEIO_FLOAT, FALSE))
  {
    *err = g_strdup("not enough memory for the photo");
    goto early;
  }
  dt_ioppr_resync_modules_order(&dev);
  dt_dev_pixelpipe_set_input(&pipe, &dev, (float *)buf.buf, buf.width, buf.height, buf.iscale);
  dt_dev_pixelpipe_create_nodes(&pipe, &dev);
  dt_dev_pixelpipe_synch_all(&pipe, &dev);
  for(GList *n = pipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *piece = n->data;
    if(!_rt_kept(piece->module))
      piece->enabled = FALSE;
  }
  // the white balance temperature applied (its commit_params), divided out
  for(int c = 0; c < 3; c++)
    wb[c] = pipe.wb.coeffs[c] > 0.0f ? pipe.wb.coeffs[c] : 1.0f;
  dt_dev_pixelpipe_get_dimensions(&pipe, &dev, pipe.iwidth, pipe.iheight, &pipe.processed_width,
                                  &pipe.processed_height);
  *w = pipe.processed_width;
  *h = pipe.processed_height;
  if(dt_dev_pixelpipe_process_no_gamma(&pipe, &dev, 0, 0, *w, *h, 1.0f) || !pipe.backbuf)
    *err = g_strdup_printf("cannot render image %d", (int)imgid);
  else
  {
    // backbuf is 4-ch float RGBA with the white balance applied; the writer
    // takes 3 floats a pixel with it divided out, as pano_add() does
    rgb = g_try_malloc((size_t)(*w) * (*h) * 3 * sizeof(float));
    if(!rgb)
      *err = g_strdup("not enough memory for the photo");
    else
    {
      const float *in = (const float *)pipe.backbuf;
      const size_t n = (size_t)(*w) * (*h);
      for(size_t k = 0; k < n; k++)
        for(int c = 0; c < 3; c++)
          rgb[3 * k + c] = in[4 * k + c] / wb[c];
    }
  }
  dt_dev_pixelpipe_cleanup(&pipe);
early:
  dt_dev_cleanup(&dev);
  dt_mipmap_cache_release(&buf);
  return rgb;
}

// the full normal pipeline of `imgid` at full resolution (bounded by
// max_edge when > 0), as the "rendered" export renders it (export.c's
// stand-in format): an export pipe with every module left as the image's own
// history has it -- nothing switched off -- output in linear Rec.2020 floats
// without gamma, so a difference between two renders is not compressed by a
// display gamma. the result is backbuf's 4-ch float RGBA, copied out; caller
// g_free()s. NULL with *err set on failure.
static float *_rt_render(const dt_imgid_t imgid, const int max_edge, int *w, int *h, char **err)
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

// the diff statistics of two equally sized float buffers of `stride` floats a
// pixel (3 for the linear buffers, 4 for the renders), comparing the first
// three channels of each pixel: the largest and the mean absolute difference
// per channel, and the share of channels and of pixels (a pixel counts when
// any of its channels differs) over each threshold. two equal infinities
// compare equal; a non-finite value against a finite one is the largest
// possible difference.
static void _rt_diff_json(JsonBuilder *b, const float *a, const float *b2, const int w, const int h,
                          const int stride)
{
  static const double thresholds[] = { 1e-4, 1e-3, 1e-2 };
  const size_t n = (size_t)w * h;
  double max_abs = 0.0, sum = 0.0;
  size_t over_ch[G_N_ELEMENTS(thresholds)] = { 0 }, over_px[G_N_ELEMENTS(thresholds)] = { 0 };
  for(size_t k = 0; k < n; k++)
  {
    double worst = 0.0;
    for(int c = 0; c < 3; c++)
    {
      const float x = a[stride * k + c], y = b2[stride * k + c];
      double d;
      if(x == y) d = 0.0;
      else if(!isfinite(x) || !isfinite(y)) d = HUGE_VAL;
      else d = fabs((double)x - (double)y);
      if(d > max_abs) max_abs = d;
      if(d > worst) worst = d;
      sum += d;
      for(size_t t = 0; t < G_N_ELEMENTS(thresholds); t++)
        if(d > thresholds[t]) over_ch[t]++;
    }
    for(size_t t = 0; t < G_N_ELEMENTS(thresholds); t++)
      if(worst > thresholds[t]) over_px[t]++;
  }
  engine_add_int(b, "width", w);
  engine_add_int(b, "height", h);
  engine_add_double(b, "max_abs", max_abs);
  engine_add_double(b, "mean_abs", n ? sum / (3.0 * (double)n) : 0.0);
  json_builder_set_member_name(b, "thresholds");
  json_builder_begin_array(b);
  for(size_t t = 0; t < G_N_ELEMENTS(thresholds); t++)
    json_builder_add_double_value(b, thresholds[t]);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "pct_channels_over");
  json_builder_begin_array(b);
  for(size_t t = 0; t < G_N_ELEMENTS(thresholds); t++)
    json_builder_add_double_value(b, n ? 100.0 * (double)over_ch[t] / (3.0 * (double)n) : 0.0);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "pct_pixels_over");
  json_builder_begin_array(b);
  for(size_t t = 0; t < G_N_ELEMENTS(thresholds); t++)
    json_builder_add_double_value(b, n ? 100.0 * (double)over_px[t] / (double)n : 0.0);
  json_builder_end_array(b);
}

static void _rt_wb_json(JsonBuilder *b, const char *name, const float wb[3])
{
  json_builder_set_member_name(b, name);
  json_builder_begin_array(b);
  for(int c = 0; c < 3; c++) json_builder_add_double_value(b, wb[c]);
  json_builder_end_array(b);
}

// the round trip itself, on whatever thread the caller runs (the export
// thread for a tagged request, the main loop for an untagged one)
gboolean roundtrip_test_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *path = json_object_get_string_member_with_default(req, "path", NULL);
  if(!path)
  {
    *err = g_strdup("no path given");
    return FALSE;
  }
  const int max_edge = json_object_get_int_member_with_default(req, "max_edge", 0);
  const char *out = json_object_get_string_member_with_default(req, "out", NULL);
  // a named DNG is kept; a temp one is removed unless "keep" says otherwise
  const gboolean keep = json_object_get_boolean_member_with_default(req, "keep", out != NULL);
  const gint64 t0 = g_get_monotonic_time();
  gboolean ok = FALSE;
  dt_imgid_t dng = NO_IMGID;
  gchar *dng_path = NULL;
  float *lin_src = NULL, *lin_dng = NULL, *ren_src = NULL, *ren_dng = NULL;

  // the source raw, imported as any open imports it
  const dt_imgid_t src = library_import(path);
  if(!dt_is_valid_imgid(src))
  {
    *err = g_strdup_printf("could not import '%s'", path);
    goto done;
  }
  library_refresh_changed(src);

  // extract the linear buffer and write it as a linear DNG
  int w = 0, h = 0;
  float wb_src[3] = { 1.0f, 1.0f, 1.0f }, as_shot[3] = { 1.0f, 1.0f, 1.0f };
  dt_image_t img;
  lin_src = _rt_extract(src, &w, &h, wb_src, as_shot, &img, err);
  if(!lin_src) goto done;

  char pathname[PATH_MAX] = { 0 };
  gboolean from_cache = TRUE;
  dt_image_full_path(src, pathname, sizeof(pathname), &from_cache);
  uint8_t *exif = NULL;
  // dng_mode FALSE: the blob's orientation is forced to 1, for the pixels
  // come out of the pipe post-flip and the writer stamps TOPLEFT, as
  // export_pano_merge() does for a panorama
  const int exif_len = dt_exif_read_blob(&exif, pathname, src, FALSE, w, h, FALSE);
  dng_path = out ? g_strdup(out)
                 : g_strdup_printf("%s%cimmage-roundtrip-%d.dng", g_get_tmp_dir(), G_DIR_SEPARATOR,
                                   (int)getpid());
  // written under another name and renamed once whole, as a merge writes
  gchar *part = g_strdup_printf("%s.part", dng_path);
  const int res = dng_write_linear_half(part, lin_src, w, h, &img, exif, exif_len, NULL, 0, TRUE,
                                         NULL, NULL);
  free(exif);
  if(res || g_rename(part, dng_path))
  {
    g_unlink(part);
    *err = g_strdup_printf("could not write '%s'", dng_path);
    g_free(part);
    goto done;
  }
  g_free(part);

  // reimport the DNG as a new image, as a merge's DNG is imported
  dng = library_import(dng_path);
  if(!dt_is_valid_imgid(dng))
  {
    *err = g_strdup_printf("cannot import '%s'", dng_path);
    goto done;
  }

  // the DNG's linear buffer, extracted the same way, and the diff of the two
  int w2 = 0, h2 = 0;
  float wb_dng[3] = { 1.0f, 1.0f, 1.0f }, as_shot_dng[3] = { 1.0f, 1.0f, 1.0f };
  dt_image_t img2;
  lin_dng = _rt_extract(dng, &w2, &h2, wb_dng, as_shot_dng, &img2, err);
  if(!lin_dng) goto done;

  json_builder_set_member_name(b, "source");
  json_builder_begin_object(b);
  engine_add_string(b, "path", pathname);
  engine_add_int(b, "imgid", src);
  engine_add_int(b, "width", w);
  engine_add_int(b, "height", h);
  _rt_wb_json(b, "wb_coeffs", wb_src);
  _rt_wb_json(b, "as_shot_wb", as_shot);
  json_builder_end_object(b);
  json_builder_set_member_name(b, "dng");
  json_builder_begin_object(b);
  engine_add_string(b, "path", dng_path);
  engine_add_int(b, "imgid", dng);
  engine_add_int(b, "width", w2);
  engine_add_int(b, "height", h2);
  engine_add_bool(b, "kept", keep);
  _rt_wb_json(b, "wb_coeffs", wb_dng);
  _rt_wb_json(b, "as_shot_wb", as_shot_dng);
  json_builder_end_object(b);

  json_builder_set_member_name(b, "linear");
  json_builder_begin_object(b);
  if(w != w2 || h != h2)
  {
    engine_add_string(b, "error", "dimension mismatch");
    engine_add_int(b, "source_width", w);
    engine_add_int(b, "source_height", h);
    engine_add_int(b, "dng_width", w2);
    engine_add_int(b, "dng_height", h2);
  }
  else
    _rt_diff_json(b, lin_src, lin_dng, w, h, 3);
  json_builder_end_object(b);

  // raw dumps of both linear buffers, for offline analysis
  const char *dump = json_object_get_string_member_with_default(req, "dump", NULL);
  if(dump && w == w2 && h == h2)
  {
    gchar *src_path = g_strdup_printf("%s.src.f32", dump);
    gchar *dng_dump = g_strdup_printf("%s.dng.f32", dump);
    g_file_set_contents(src_path, (const gchar *)lin_src, (gssize)((size_t)w * h * 3 * sizeof(float)), NULL);
    g_file_set_contents(dng_dump, (const gchar *)lin_dng, (gssize)((size_t)w * h * 3 * sizeof(float)), NULL);
    engine_add_string(b, "dump_src", src_path);
    engine_add_string(b, "dump_dng", dng_dump);
    g_free(src_path);
    g_free(dng_dump);
  }
  g_clear_pointer(&lin_src, g_free);
  g_clear_pointer(&lin_dng, g_free);

  // both images rendered through their own normal pipeline, and the diff
  int rw = 0, rh = 0, rw2 = 0, rh2 = 0;
  ren_src = _rt_render(src, max_edge, &rw, &rh, err);
  if(!ren_src) goto done;
  ren_dng = _rt_render(dng, max_edge, &rw2, &rh2, err);
  if(!ren_dng) goto done;
  json_builder_set_member_name(b, "render");
  json_builder_begin_object(b);
  if(rw != rw2 || rh != rh2)
  {
    engine_add_string(b, "error", "dimension mismatch");
    engine_add_int(b, "source_width", rw);
    engine_add_int(b, "source_height", rh);
    engine_add_int(b, "dng_width", rw2);
    engine_add_int(b, "dng_height", rh2);
  }
  else
    _rt_diff_json(b, ren_src, ren_dng, rw, rh, 4);
  json_builder_end_object(b);
  ok = TRUE;

done:
  g_free(lin_src);
  g_free(lin_dng);
  g_free(ren_src);
  g_free(ren_dng);
  if(dng_path)
  {
    // a temp DNG leaves no trace: forgotten from the in-memory library and
    // removed, unless the caller asked to keep it
    if(!keep)
    {
      if(dt_is_valid_imgid(dng))
      {
        char *ignored = NULL;
        library_forget(dng, &ignored);
        g_free(ignored);
      }
      g_unlink(dng_path);
    }
    g_free(dng_path);
  }
  if(ok)
    engine_add_double(b, "seconds", engine_ms_since(t0) / 1000.0);
  return ok;
}
