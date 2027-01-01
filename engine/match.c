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

// Profile > Match Camera: the AgX settings that bring a raw closest to the
// JPEG its camera made of it, the one beside the raw or the preview inside it.
//
// The scene is what AgX gets of the photo as a new one: a hidden copy without
// the photo's edit (library_snapshot()), so that the match is the same
// whatever the user has done, run through a small pipe with AgX and all after
// it off. It is laid over the JPEG, and pixels in even areas of both are kept.
// AgX's own process() then renders those samples under each trial of its
// settings, so nothing of its math is repeated here. The fit is a damped
// least squares in Lab, with a robust weight for what no global setting can
// follow (local tone mapping, a clipped color).
//
// Brightness is matched by moving AgX's black and white exposure together,
// which is a change of exposure ahead of it, and leaves the exposure module
// to the user.

#include "engine.h"
#include "strip.h"
#include "common/colorspaces_inline_conversions.h"
#include "common/iop_profile.h"
#include "imageio/imageio_jpeg.h"

// the scene's longer side in the pipe, and both pictures' when compared
#define SCENE_SIDE 480
#define COMPARE_SIDE 160
#define MAX_SAMPLES 3000
#define MIN_SAMPLES 300
// the likeness of the two pictures' edges under which they are not taken for
// the same picture. a right pair measures 0.5 and more, a wrong one 0.25
#define MIN_LIKENESS 0.4f
#define MAX_EV 4.0f
#define ROUNDS 24

typedef struct knob_t
{
  const char *field;
  float lo, hi, step;
  gboolean color;
} knob_t;

// "" is the exposure
static const knob_t _knobs[] = {
  { "", -MAX_EV, MAX_EV, 0.05f, FALSE },
  { "curve_contrast_around_pivot", 0.8f, 8.0f, 0.05f, FALSE },
  { "curve_toe_power", 0.4f, 8.0f, 0.05f, FALSE },
  { "curve_shoulder_power", 0.4f, 9.0f, 0.05f, FALSE },
  { "curve_pivot_y_linear_output", 0.03f, 0.6f, 0.004f, FALSE },
  { "look_saturation", 0.2f, 2.5f, 0.02f, TRUE },
  { "look_original_hue_mix_ratio", 0.0f, 1.0f, 0.05f, TRUE },
  { "red_rotation", -0.5f, 0.5f, 0.02f, TRUE },
  { "green_rotation", -0.5f, 0.5f, 0.02f, TRUE },
  { "blue_rotation", -0.5f, 0.5f, 0.02f, TRUE },
  { "red_inset", 0.0f, 0.7f, 0.02f, TRUE },
  { "green_inset", 0.0f, 0.7f, 0.02f, TRUE },
  { "blue_inset", 0.0f, 0.7f, 0.02f, TRUE },
  { "red_unrotation", -0.5f, 0.5f, 0.02f, TRUE },
  { "green_unrotation", -0.5f, 0.5f, 0.02f, TRUE },
  { "blue_unrotation", -0.5f, 0.5f, 0.02f, TRUE },
  { "red_outset", 0.0f, 0.7f, 0.02f, TRUE },
  { "green_outset", 0.0f, 0.7f, 0.02f, TRUE },
  { "blue_outset", 0.0f, 0.7f, 0.02f, TRUE },
};
#define N_KNOBS ((int)G_N_ELEMENTS(_knobs))

typedef struct picture_t
{
  float *px; // 4 floats a pixel
  int w, h;
} picture_t;

static void _picture_free(picture_t *p)
{
  dt_free_align(p->px);
  p->px = NULL;
}

static gboolean _picture_alloc(picture_t *p, const int w, const int h)
{
  p->w = w;
  p->h = h;
  p->px = dt_alloc_align_float((size_t)4 * w * h);
  return p->px != NULL;
}

// `*err` set and TRUE when the page no longer wants match `id`: asked before each slow step
static gboolean _canceled(const gint64 id, char **err)
{
  if(engine_match_wanted(id, NULL)) return FALSE;
  *err = g_strdup("canceled");
  return TRUE;
}

// the box (x0, y0, x1, y1) of `in`, in its pixels, averaged down to `out`'s size
static void _shrink(const picture_t *in, const float box[4], picture_t *out)
{
  const float sx = (box[2] - box[0]) / out->w, sy = (box[3] - box[1]) / out->h;
  for(int y = 0; y < out->h; y++)
    for(int x = 0; x < out->w; x++)
    {
      const int x0 = CLAMP((int)(box[0] + x * sx), 0, in->w - 1), x1 = CLAMP((int)(box[0] + (x + 1) * sx), x0 + 1, in->w);
      const int y0 = CLAMP((int)(box[1] + y * sy), 0, in->h - 1), y1 = CLAMP((int)(box[1] + (y + 1) * sy), y0 + 1, in->h);
      double sum[3] = { 0.0 };
      for(int j = y0; j < y1; j++)
        for(int i = x0; i < x1; i++)
          for(int c = 0; c < 3; c++) sum[c] += in->px[4 * ((size_t)j * in->w + i) + c];
      float *o = out->px + 4 * ((size_t)y * out->w + x);
      for(int c = 0; c < 3; c++) o[c] = sum[c] / ((double)(x1 - x0) * (y1 - y0));
      o[3] = 0.0f;
    }
}

static void _quarter_turn(picture_t *p)
{
  picture_t t;
  if(!_picture_alloc(&t, p->h, p->w)) return;
  for(int y = 0; y < p->h; y++)
    for(int x = 0; x < p->w; x++)
      memcpy(t.px + 4 * ((size_t)x * t.w + (p->h - 1 - y)), p->px + 4 * ((size_t)y * p->w + x), 4 * sizeof(float));
  _picture_free(p);
  *p = t;
}

// the largest box of `aspect` in the middle of a w x h picture
static void _middle(const float w, const float h, const float aspect, float box[4])
{
  const float bw = MIN(w, h * aspect), bh = bw / aspect;
  box[0] = (w - bw) / 2;
  box[1] = (h - bh) / 2;
  box[2] = box[0] + bw;
  box[3] = box[1] + bh;
}

// how steep the picture's brightness is at each pixel. the scene is linear
// and of any brightness: both are taken by their cube root over its median's
static float *_edges(const picture_t *p)
{
  const size_t n = (size_t)p->w * p->h;
  float *l = g_new(float, n), *e = g_new0(float, n);
  for(size_t k = 0; k < n; k++)
    l[k] = cbrtf(fmaxf(0.0f, 0.2126f * p->px[4 * k] + 0.7152f * p->px[4 * k + 1] + 0.0722f * p->px[4 * k + 2]));
  double mean = 1e-6;
  for(size_t k = 0; k < n; k++) mean += l[k] / n;
  // the JPEG's highlights end at its white: so do the scene's here
  for(size_t k = 0; k < n; k++) l[k] = fminf(l[k] / mean, 2.0f);
  for(int y = 1; y < p->h - 1; y++)
    for(int x = 1; x < p->w - 1; x++)
    {
      const size_t k = (size_t)y * p->w + x;
      e[k] = 0.5f * hypotf(l[k + 1] - l[k - 1], l[k + p->w] - l[k - p->w]);
    }
  g_free(l);
  return e;
}

static float _likeness(const float *a, const float *b, const size_t n)
{
  double ma = 0.0, mb = 0.0, ab = 0.0, aa = 1e-12, bb = 1e-12;
  for(size_t k = 0; k < n; k++) { ma += a[k]; mb += b[k]; }
  ma /= n;
  mb /= n;
  for(size_t k = 0; k < n; k++)
  {
    ab += (a[k] - ma) * (b[k] - mb);
    aa += (a[k] - ma) * (a[k] - ma);
    bb += (b[k] - mb) * (b[k] - mb);
  }
  return ab / sqrt(aa * bb);
}

// how well `jpeg`, whole or its middle at the scene's shape, lies over the scene; the
// best place found is left as `scene_out` and `jpeg_out`, the same size
static float _align(const picture_t *scene, const picture_t *jpeg, const gboolean crop_jpeg,
                    picture_t *scene_out, picture_t *jpeg_out)
{
  const float aspect = crop_jpeg ? (float)scene->w / scene->h : (float)jpeg->w / jpeg->h;
  const int w = aspect >= 1.0f ? COMPARE_SIDE : MAX(16, (int)roundf(COMPARE_SIDE * aspect));
  const int h = aspect >= 1.0f ? MAX(16, (int)roundf(COMPARE_SIDE / aspect)) : COMPARE_SIDE;
  if(!_picture_alloc(jpeg_out, w, h)) return -1.0f;
  if(!_picture_alloc(scene_out, w, h)) return -1.0f;
  float box[4], best_box[4], best = -1.0f;
  _middle(jpeg->w, jpeg->h, aspect, box);
  _shrink(jpeg, box, jpeg_out);
  float *je = _edges(jpeg_out);
  _middle(scene->w, scene->h, aspect, box);
  memcpy(best_box, box, sizeof(box));
  // the camera crops its JPEG a little and undoes the lens's distortion
  for(int z = 0; z < 9; z++)
    for(int dy = -2; dy <= 2; dy++)
      for(int dx = -2; dx <= 2; dx++)
      {
        const float zoom = 1.0f - 0.0125f * z;
        const float bw = (box[2] - box[0]) * zoom, bh = (box[3] - box[1]) * zoom;
        const float x0 = (scene->w - bw) / 2 + dx * 0.01f * scene->w, y0 = (scene->h - bh) / 2 + dy * 0.01f * scene->h;
        if(x0 < -0.5f || y0 < -0.5f || x0 + bw > scene->w + 0.5f || y0 + bh > scene->h + 0.5f) continue;
        const float at[4] = { x0, y0, x0 + bw, y0 + bh };
        _shrink(scene, at, scene_out);
        float *se = _edges(scene_out);
        const float like = _likeness(se, je, (size_t)w * h);
        g_free(se);
        if(like > best)
        {
          best = like;
          memcpy(best_box, at, sizeof(at));
        }
      }
  _shrink(scene, best_box, scene_out);
  g_free(je);
  return best;
}

static float _to_linear(const float v)
{
  return v <= 0.04045f ? v / 12.92f : powf((v + 0.055f) / 1.055f, 2.4f);
}

// what AgX gets of the photo, unedited, `exposure` (the module's params, or
// NULL) being what the app gives it as a new photo; and AgX, ready in its pipe
typedef struct bench_t
{
  dt_develop_t dev;
  dt_dev_pixelpipe_t pipe;
  dt_mipmap_buffer_t buf;
  dt_imgid_t snap;
  gboolean loaded, piped;
  dt_iop_module_t *agx;
  dt_dev_pixelpipe_iop_t *piece;
  const dt_iop_order_iccprofile_info_t *work;
} bench_t;

static void _bench_close(bench_t *t)
{
  if(t->piped) dt_dev_pixelpipe_cleanup(&t->pipe);
  if(t->loaded)
  {
    dt_dev_cleanup(&t->dev);
    dt_mipmap_cache_release(&t->buf);
  }
  library_snapshot_drop(t->snap);
}

static gboolean _bench_open(bench_t *t, const dt_imgid_t imgid, const gint64 id, JsonObject *exposure, picture_t *scene, char **err)
{
  t->snap = library_snapshot(imgid);
  if(!dt_is_valid_imgid(t->snap))
  {
    *err = g_strdup("cannot copy the photo");
    return FALSE;
  }
  // as a photo never opened: darktable gives it its automatic presets anew
  dt_history_delete_on_image_ext(t->snap, FALSE, FALSE);
  dt_image_t *img = dt_image_cache_get(t->snap, 'w');
  if(!img)
  {
    *err = g_strdup("cannot copy the photo");
    return FALSE;
  }
  img->flags &= ~(DT_IMAGE_AUTO_PRESETS_APPLIED | DT_IMAGE_NO_LEGACY_PRESETS | DT_IMAGE_MONOCHROME_BAYER);
  dt_image_cache_write_release(img, DT_IMAGE_CACHE_RELAXED);

  if(_canceled(id, err)) return FALSE;
  dt_dev_init(&t->dev, FALSE);
  dt_dev_load_image(&t->dev, t->snap);
  // the longest wait, which nothing can stop once it is under way
  dt_mipmap_cache_get(&t->buf, t->snap, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  t->loaded = TRUE;
  if(!t->buf.buf || !t->buf.width || !t->buf.height)
  {
    *err = g_strdup("cannot read the photo");
    return FALSE;
  }
  if(_canceled(id, err)) return FALSE;
  t->agx = dt_iop_get_module_by_op_priority(t->dev.iop, "agx", 0);
  dt_iop_module_t *light = dt_iop_get_module_by_op_priority(t->dev.iop, "exposure", 0);
  if(!t->agx || !light)
  {
    *err = g_strdup("AgX is not available");
    return FALSE;
  }
  if(exposure)
  {
    GList *names = json_object_get_members(exposure);
    gboolean ok = TRUE;
    for(GList *n = names; n && ok; n = g_list_next(n))
      ok = session_write_field(light, n->data, json_object_get_double_member(exposure, n->data), err);
    g_list_free(names);
    if(!ok) return FALSE;
    light->enabled = TRUE;
    dt_dev_add_history_item_ext(&t->dev, light, TRUE, TRUE);
  }
  memcpy(t->agx->params, t->agx->default_params, t->agx->params_size);
  t->agx->enabled = TRUE;
  dt_dev_add_history_item_ext(&t->dev, t->agx, TRUE, TRUE);

  if(!dt_dev_pixelpipe_init_export(&t->pipe, t->dev.image_storage.width, t->dev.image_storage.height,
                                   IMAGEIO_RGB | IMAGEIO_FLOAT, FALSE))
  {
    *err = g_strdup("not enough memory for the photo");
    return FALSE;
  }
  t->piped = TRUE;
  dt_ioppr_resync_modules_order(&t->dev);
  dt_dev_pixelpipe_set_input(&t->pipe, &t->dev, (float *)t->buf.buf, t->buf.width, t->buf.height, t->buf.iscale);
  dt_dev_pixelpipe_create_nodes(&t->pipe, &t->dev);
  dt_dev_pixelpipe_synch_all(&t->pipe, &t->dev);
  for(GList *n = t->pipe.nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *piece = n->data;
    if(piece->module == t->agx) t->piece = piece;
    // darktable's automatic presets switch on the tone mapper of its own
    // preference, ahead of AgX. and the JPEG may show more than the raw's crop
    static const char *off[] = { "sigmoid", "filmicrgb", "filmic", "basecurve", "crop" };
    for(size_t k = 0; k < G_N_ELEMENTS(off); k++)
      if(!g_strcmp0(piece->module->op, off[k])) piece->enabled = FALSE;
    if(piece->module->iop_order >= t->agx->iop_order) piece->enabled = FALSE;
  }
  dt_dev_pixelpipe_get_dimensions(&t->pipe, &t->dev, t->pipe.iwidth, t->pipe.iheight, &t->pipe.processed_width,
                                  &t->pipe.processed_height);
  const float scale = fminf(1.0f, (float)SCENE_SIDE / MAX(t->pipe.processed_width, t->pipe.processed_height));
  const int w = MAX(1, (int)(t->pipe.processed_width * scale)), h = MAX(1, (int)(t->pipe.processed_height * scale));
  const gboolean wanted = engine_match_wanted(id, &t->pipe);
  const gboolean failed = !wanted || !t->piece || dt_dev_pixelpipe_process_no_gamma(&t->pipe, &t->dev, 0, 0, w, h, scale)
    || !t->pipe.backbuf;
  if(!engine_match_wanted(id, NULL) || failed)
  {
    *err = g_strdup(engine_match_wanted(id, NULL) ? "cannot render the photo" : "canceled");
    return FALSE;
  }
  t->work = dt_ioppr_get_pipe_work_profile_info(&t->pipe);
  if(!t->work || !_picture_alloc(scene, w, h))
  {
    *err = g_strdup("cannot render the photo");
    return FALSE;
  }
  if(t->pipe.dsc.cst == IOP_CS_LAB)
  {
    dt_iop_colorspace_type_t cst = IOP_CS_LAB;
    dt_ioppr_transform_image_colorspace(t->agx, (const float *)t->pipe.backbuf, scene->px, w, h, IOP_CS_LAB, IOP_CS_RGB,
                                        &cst, t->work);
  }
  else memcpy(scene->px, t->pipe.backbuf, (size_t)4 * w * h * sizeof(float));
  return TRUE;
}

typedef struct fit_t
{
  gint64 id;
  bench_t *bench;
  int n;                // samples
  float *in, *out;      // of AgX, 4 floats each
  float *want;          // the JPEG's Lab, 3 floats each
  int knobs[N_KNOBS], k; // those that move
  float start[N_KNOBS];
} fit_t;

static void _look(const fit_t *f, const float *v)
{
  dt_iop_module_t *agx = f->bench->agx;
  memcpy(agx->params, agx->default_params, agx->params_size);
  for(int i = 0; i < f->k; i++)
  {
    const knob_t *knob = &_knobs[f->knobs[i]];
    if(*knob->field)
      *(float *)agx->so->get_p(agx->params, knob->field) = v[i];
    else
    {
      *(float *)agx->so->get_p(agx->params, "range_black_relative_ev") -= v[i];
      *(float *)agx->so->get_p(agx->params, "range_white_relative_ev") -= v[i];
    }
  }
}

// each sample's difference from the JPEG in Lab, 3 floats each
static void _miss(const fit_t *f, const float *v, float *miss)
{
  bench_t *t = f->bench;
  _look(f, v);
  t->agx->commit_params(t->agx, t->agx->params, &t->pipe, t->piece);
  const dt_iop_roi_t roi = { .x = 0, .y = 0, .width = f->n, .height = 1, .scale = 1.0f };
  t->agx->process_plain(t->agx, t->piece, f->in, f->out, &roi, &roi);
  for(int k = 0; k < f->n; k++)
  {
    dt_aligned_pixel_t rgb = { f->out[4 * k], f->out[4 * k + 1], f->out[4 * k + 2], 0.0f }, xyz, lab;
    dt_ioppr_rgb_matrix_to_xyz(rgb, xyz, t->work->matrix_in_transposed, t->work->lut_in, t->work->unbounded_coeffs_in,
                               t->work->lutsize, t->work->nonlinearlut);
    dt_XYZ_to_Rec709_D50(xyz, rgb);
    for(int c = 0; c < 3; c++) rgb[c] = CLAMPF(rgb[c], 0.0f, 1.0f);
    dt_Rec709_to_XYZ_D50(rgb, xyz);
    dt_XYZ_to_Lab(xyz, lab);
    for(int c = 0; c < 3; c++) miss[3 * k + c] = lab[c] - f->want[3 * k + c];
  }
}

// how far a sample's miss counts: past about 4 it counts by its size, not its
// square, so a few places the look cannot reach do not bend the rest
static float _weight(const float *m)
{
  return 1.0f / sqrtf(1.0f + (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]) / 16.0f);
}

// the pull back to where a knob started, which settles those the photo says
// nothing about (its reds, say, where it has none)
#define PULL 2e-3f

static double _cost(const fit_t *f, const float *v, const float *miss)
{
  double sum = 0.0;
  for(int k = 0; k < f->n; k++)
  {
    const float *m = miss + 3 * k;
    sum += 32.0 * (sqrt(1.0 + (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]) / 16.0) - 1.0);
  }
  sum /= f->n;
  for(int i = 0; i < f->k; i++)
  {
    const double off = (v[i] - f->start[i]) / _knobs[f->knobs[i]].step;
    sum += PULL * PULL * off * off;
  }
  return sum;
}

// `a` x = `b` for a symmetric positive `a`, by Cholesky; FALSE when it is not
static gboolean _solve(double *a, double *b, const int n)
{
  for(int i = 0; i < n; i++)
    for(int j = 0; j <= i; j++)
    {
      double s = a[i * n + j];
      for(int k = 0; k < j; k++) s -= a[i * n + k] * a[j * n + k];
      if(i != j) a[i * n + j] = s / a[j * n + j];
      else if(s <= 1e-14) return FALSE;
      else a[i * n + i] = sqrt(s);
    }
  for(int i = 0; i < n; i++)
  {
    for(int k = 0; k < i; k++) b[i] -= a[i * n + k] * b[k];
    b[i] /= a[i * n + i];
  }
  for(int i = n - 1; i >= 0; i--)
  {
    for(int k = i + 1; k < n; k++) b[i] -= a[k * n + i] * b[k];
    b[i] /= a[i * n + i];
  }
  return TRUE;
}

static double _descend(const fit_t *f, float *v)
{
  const int k = f->k, rows = 3 * f->n;
  float *miss = g_new(float, rows), *trial = g_new(float, rows), *slope = g_new(float, (size_t)rows * k);
  double *normal = g_new(double, k * k), *a = g_new(double, k * k), *pull = g_new(double, k), *b = g_new(double, k);
  float next[N_KNOBS];
  double damp = 1e-2;
  _miss(f, v, miss);
  double cost = _cost(f, v, miss);
  for(int round = 0; round < ROUNDS && engine_match_wanted(f->id, NULL); round++)
  {
    for(int i = 0; i < k; i++)
    {
      const knob_t *knob = &_knobs[f->knobs[i]];
      const float was = v[i], by = was + knob->step <= knob->hi ? knob->step : -knob->step;
      v[i] = was + by;
      _miss(f, v, trial);
      v[i] = was;
      // per step of the knob, so the damping treats them alike
      for(int r = 0; r < rows; r++) slope[(size_t)i * rows + r] = (trial[r] - miss[r]) * (by > 0 ? 1.0f : -1.0f);
    }
    for(int i = 0; i < k; i++)
    {
      const float *si = slope + (size_t)i * rows;
      for(int j = 0; j <= i; j++)
      {
        const float *sj = slope + (size_t)j * rows;
        double s = 0.0;
        for(int n = 0; n < f->n; n++)
          s += _weight(miss + 3 * n) * (si[3 * n] * sj[3 * n] + si[3 * n + 1] * sj[3 * n + 1] + si[3 * n + 2] * sj[3 * n + 2]);
        normal[i * k + j] = normal[j * k + i] = s / f->n;
      }
      double s = 0.0;
      for(int n = 0; n < f->n; n++)
        s += _weight(miss + 3 * n) * (si[3 * n] * miss[3 * n] + si[3 * n + 1] * miss[3 * n + 1] + si[3 * n + 2] * miss[3 * n + 2]);
      const double off = (v[i] - f->start[i]) / _knobs[f->knobs[i]].step;
      pull[i] = -(s / f->n + PULL * PULL * off);
      normal[i * k + i] += PULL * PULL;
    }
    gboolean better = FALSE;
    double gain = 0.0;
    for(int tries = 0; tries < 6 && !better; tries++)
    {
      memcpy(a, normal, sizeof(double) * k * k);
      memcpy(b, pull, sizeof(double) * k);
      for(int i = 0; i < k; i++) a[i * k + i] = a[i * k + i] * (1.0 + damp) + 1e-9;
      if(_solve(a, b, k))
      {
        for(int i = 0; i < k; i++)
        {
          const knob_t *knob = &_knobs[f->knobs[i]];
          next[i] = CLAMPF(v[i] + (float)b[i] * knob->step, knob->lo, knob->hi);
        }
        _miss(f, next, trial);
        const double got = _cost(f, next, trial);
        if(isfinite(got) && got < cost)
        {
          gain = (cost - got) / cost;
          cost = got;
          memcpy(v, next, sizeof(float) * k);
          memcpy(miss, trial, sizeof(float) * rows);
          damp = MAX(damp * 0.3, 1e-6);
          better = TRUE;
        }
      }
      if(!better) damp *= 5.0;
    }
    if(!better || gain < 2e-3) break;
  }
  g_free(miss);
  g_free(trial);
  g_free(slope);
  g_free(normal);
  g_free(a);
  g_free(pull);
  g_free(b);
  return cost;
}

static double _mean_miss(const fit_t *f, const float *v)
{
  float *miss = g_new(float, 3 * f->n);
  _miss(f, v, miss);
  double sum = 0.0;
  for(int k = 0; k < f->n; k++)
    sum += sqrt(miss[3 * k] * miss[3 * k] + miss[3 * k + 1] * miss[3 * k + 1] + miss[3 * k + 2] * miss[3 * k + 2]);
  g_free(miss);
  return sum / f->n;
}

static int _by_value(const void *a, const void *b)
{
  const float x = *(const float *)a, y = *(const float *)b;
  return x < y ? -1 : x > y;
}

// the pixels to compare: in the evener part of both pictures, where a small
// misplacement does not matter, and not at the JPEG's white or black, which
// say only that the scene is past them
static void _choose(fit_t *f, const picture_t *scene, const picture_t *jpeg, const gboolean gray)
{
  const size_t n = (size_t)jpeg->w * jpeg->h;
  float *a = _edges(scene), *b = _edges(jpeg), *order = g_new(float, n);
  for(size_t k = 0; k < n; k++) order[k] = a[k] = fmaxf(a[k], b[k]);
  qsort(order, n, sizeof(float), _by_value);
  const float even = order[(size_t)(0.6 * (n - 1))];
  int *at = g_new(int, n), found = 0;
  for(size_t k = 0; k < n; k++)
  {
    const float *p = jpeg->px + 4 * k;
    const float top = fmaxf(p[0], fmaxf(p[1], p[2]));
    if(a[k] <= even && top < 0.966f && top > 0.0015f) at[found++] = k;
  }
  f->n = MIN(found, MAX_SAMPLES);
  f->in = dt_alloc_align_float((size_t)4 * MAX(1, f->n));
  f->out = dt_alloc_align_float((size_t)4 * MAX(1, f->n));
  f->want = g_new(float, 3 * MAX(1, f->n));
  for(int i = 0; i < f->n && f->in && f->out; i++)
  {
    const int k = at[(size_t)i * found / f->n];
    const float *s = scene->px + 4 * (size_t)k;
    float *in = f->in + 4 * i;
    // Treatment > Black & White mixes the working green alone ahead of AgX
    // (BW_FIELDS in manifest.ts), and a gray JPEG is matched under it
    for(int c = 0; c < 3; c++) in[c] = gray ? s[1] : s[c];
    in[3] = 0.0f;
    dt_aligned_pixel_t rgb = { jpeg->px[4 * k], jpeg->px[4 * k + 1], jpeg->px[4 * k + 2], 0.0f }, xyz, lab;
    if(gray) rgb[0] = rgb[1] = rgb[2] = 0.2126f * rgb[0] + 0.7152f * rgb[1] + 0.0722f * rgb[2];
    dt_Rec709_to_XYZ_D50(rgb, xyz);
    dt_XYZ_to_Lab(xyz, lab);
    memcpy(f->want + 3 * i, lab, 3 * sizeof(float));
  }
  g_free(a);
  g_free(b);
  g_free(order);
  g_free(at);
}

// whether nearly all of the picture is without color. a toned black and white counts
// as color
static gboolean _is_gray(const picture_t *p)
{
  size_t colored = 0;
  const size_t n = (size_t)p->w * p->h;
  for(size_t k = 0; k < n; k++)
  {
    dt_aligned_pixel_t rgb = { p->px[4 * k], p->px[4 * k + 1], p->px[4 * k + 2], 0.0f }, xyz, lab;
    dt_Rec709_to_XYZ_D50(rgb, xyz);
    dt_XYZ_to_Lab(xyz, lab);
    colored += hypotf(lab[1], lab[2]) > 3.0f;
  }
  return colored < n / 50;
}

// the camera's JPEG as linear Rec.709, small. `beside` is one next to the raw, NULL the
// preview inside it
static gboolean _camera_jpeg(const char *raw, const char *beside, picture_t *out)
{
  int w = 0, h = 0;
  uint8_t *px = library_camera_jpeg(raw, beside, &w, &h);
  // a thumbnail says too little
  if(!px || MIN(w, h) < 100)
  {
    dt_free_align(px);
    return FALSE;
  }
  const float scale = fminf(1.0f, (float)SCENE_SIDE / MAX(w, h));
  const gboolean ok = _picture_alloc(out, MAX(1, (int)(w * scale)), MAX(1, (int)(h * scale)));
  if(ok)
  {
    // as _shrink, straight from the bytes: 50 megapixels of floats are 800 MB
    float linear[256];
    for(int k = 0; k < 256; k++) linear[k] = _to_linear(k / 255.0f);
    for(int y = 0; y < out->h; y++)
      for(int x = 0; x < out->w; x++)
      {
        const int x0 = (int64_t)x * w / out->w, x1 = MAX(x0 + 1, (int)((int64_t)(x + 1) * w / out->w));
        const int y0 = (int64_t)y * h / out->h, y1 = MAX(y0 + 1, (int)((int64_t)(y + 1) * h / out->h));
        double sum[3] = { 0.0 };
        for(int j = y0; j < y1; j++)
          for(int i = x0; i < x1; i++)
            for(int c = 0; c < 3; c++) sum[c] += linear[px[4 * ((size_t)j * w + i) + c]];
        float *o = out->px + 4 * ((size_t)y * out->w + x);
        for(int c = 0; c < 3; c++) o[c] = sum[c] / ((double)(x1 - x0) * (y1 - y0));
        o[3] = 0.0f;
      }
  }
  dt_free_align(px);
  return ok;
}

// lays the JPEG over the scene, in the turn and crop that fit best
static float _overlay(const picture_t *scene, picture_t *jpeg, picture_t *scene_out, picture_t *jpeg_out)
{
  float best = -1.0f;
  for(int turn = 0; turn < 4; turn++, _quarter_turn(jpeg))
    for(int crop = 0; crop < 2; crop++)
    {
      const float a = (float)scene->w / scene->h, b = (float)jpeg->w / jpeg->h;
      // the same shape: nothing to crop. another way up: not this turn
      if(crop && fabsf(logf(a / b)) < 0.03f) continue;
      if((a > 1.05f && b < 0.95f) || (a < 0.95f && b > 1.05f)) continue;
      picture_t s = { 0 }, j = { 0 };
      // as the raw is turned, unless another turn is clearly it
      const float like = _align(scene, jpeg, crop, &s, &j) - (turn ? 0.05f : 0.0f);
      if(like > best && s.px && j.px)
      {
        best = like;
        _picture_free(scene_out);
        _picture_free(jpeg_out);
        *scene_out = s;
        *jpeg_out = j;
      }
      else
      {
        _picture_free(&s);
        _picture_free(&j);
      }
    }
  return best;
}

// the JPEG beside the raw, IMG_1.JPG for IMG_1.ORF; by name, not by reading
// the folder, which may be a long one on a share. to g_free(), or NULL
static char *_beside(const char *raw)
{
  const char *dot = strrchr(raw, '.');
  if(!dot || strchr(dot, G_DIR_SEPARATOR)) return NULL;
  static const char *exts[] = { "JPG", "jpg", "JPEG", "jpeg", "Jpg" };
  for(size_t k = 0; k < G_N_ELEMENTS(exts); k++)
  {
    char *path = g_strdup_printf("%.*s.%s", (int)(dot - raw), raw, exts[k]);
    if(strcmp(path, raw) && g_file_test(path, G_FILE_TEST_IS_REGULAR)) return path;
    g_free(path);
  }
  return NULL;
}

gboolean match_camera(JsonObject *req, JsonBuilder *b, char **err)
{
  const double began = dt_get_wtime();
  const dt_imgid_t imgid = _s.imgid;
  JsonArray *fields = json_object_has_member(req, "fields") ? json_object_get_array_member(req, "fields") : NULL;
  if(json_object_get_int_member_with_default(req, "imgid", imgid) != imgid || !fields)
  {
    *err = g_strdup(fields ? "the photo is no longer open" : "no fields");
    return FALSE;
  }
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  if(path[0] && drives_path_held(path))
  {
    *err = g_strdup("the photo's drive is not answering");
    return FALSE;
  }

  bench_t bench = { .snap = NO_IMGID };
  picture_t scene = { 0 }, scene_at = { 0 }, jpeg_at = { 0 };
  const gint64 id = json_object_get_int_member_with_default(req, "id", 0);
  fit_t fit = { .bench = &bench, .id = id };
  gboolean ok = FALSE, found = FALSE, gray = FALSE;
  const char *source = NULL;
  float like = 0.0f;
  double rendered = 0.0;

  // the JPEG first: without one there is nothing to decode the raw for.
  // the one beside the raw is what the user chose; one that shows something
  // else falls back to the raw's own preview
  picture_t jpeg[2] = { { 0 } };
  if(_canceled(id, err)) goto done;
  char *beside = _beside(path);
  if(beside && metadata_same_shot(path, beside)) _camera_jpeg(path, beside, &jpeg[0]);
  g_free(beside);
  if(_canceled(id, err)) goto done;
  _camera_jpeg(path, NULL, &jpeg[1]);
  if(!jpeg[0].px && !jpeg[1].px)
  {
    *err = g_strdup("no camera JPEG");
    goto done;
  }
  if(!_bench_open(&bench, imgid, id, json_object_has_member(req, "exposure") ? json_object_get_object_member(req, "exposure") : NULL,
                  &scene, err))
    goto done;
  rendered = dt_get_wtime();
  for(int k = 0; k < 2 && !found; k++)
  {
    if(!jpeg[k].px) continue;
    if(_canceled(id, err)) goto done;
    like = _overlay(&scene, &jpeg[k], &scene_at, &jpeg_at);
    if(like < MIN_LIKENESS) continue;
    gray = _is_gray(&jpeg_at);
    dt_free_align(fit.in);
    dt_free_align(fit.out);
    g_free(fit.want);
    _choose(&fit, &scene_at, &jpeg_at, gray);
    found = fit.n >= MIN_SAMPLES && fit.in && fit.out;
    source = k ? "preview" : "jpeg";
  }
  if(!found)
  {
    *err = g_strdup("the camera JPEG does not match");
    goto done;
  }

  float v[N_KNOBS];
  for(int i = 0; i < N_KNOBS; i++)
  {
    if(gray && _knobs[i].color) continue;
    fit.knobs[fit.k] = i;
    const float at = *_knobs[i].field ? *(float *)bench.agx->so->get_p(bench.agx->default_params, _knobs[i].field) : 0.0f;
    v[fit.k] = fit.start[fit.k] = CLAMPF(at, _knobs[i].lo, _knobs[i].hi);
    fit.k++;
  }
  const double before = _mean_miss(&fit, v);
  // the brightness first: from far off, the curve would bend to make up for it
  const int all = fit.k;
  fit.k = 1;
  _descend(&fit, v);
  fit.k = all;
  _descend(&fit, v);
  if(_canceled(id, err)) goto done;
  const double after = _mean_miss(&fit, v);
  _look(&fit, v);

  json_builder_set_member_name(b, "params");
  json_builder_begin_object(b);
  ok = TRUE;
  for(guint k = 0; ok && k < json_array_get_length(fields); k++)
  {
    const char *name = json_array_get_string_element(fields, k);
    double value = 0.0;
    ok = session_read_field(bench.agx, name, FALSE, &value, err);
    json_builder_set_member_name(b, name);
    json_builder_add_double_value(b, value);
  }
  json_builder_end_object(b);
  json_builder_set_member_name(b, "source");
  json_builder_add_string_value(b, source);
  engine_add_bool(b, "gray", gray);
  engine_add_double(b, "before", before);
  engine_add_double(b, "after", after);
  dt_print(DT_DEBUG_PERF, "[match] %s, likeness %.2f, %d samples, off by %.2f then %.2f; scene %.3f s, fit %.3f s",
           source, like, fit.n, before, after, rendered - began, dt_get_wtime() - rendered);

done:
  for(int k = 0; k < 2; k++) _picture_free(&jpeg[k]);
  _picture_free(&scene);
  _picture_free(&scene_at);
  _picture_free(&jpeg_at);
  dt_free_align(fit.in);
  dt_free_align(fit.out);
  g_free(fit.want);
  _bench_close(&bench);
  return ok;
}
