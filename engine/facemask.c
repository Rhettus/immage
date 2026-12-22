// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Face masks: YuNet finds the faces on the AI guide, each face is cropped as
// CelebAMask-HQ frames its faces, and a face-parsing model (19 classes) labels
// the crop. The state, caching and threading are ai.c's; these are the sums.
// The detector's decode, NMS and filters are those of faces_detect.rs.
#include "engine.h"

#ifdef HAVE_AI

#define _DET_EDGE 640
#define _DET_SCORE 0.65f
#define _NMS_IOU 0.30f
#define _MIN_BOX_PX 16.0f
#define _MIN_ASPECT 0.30f
#define _MAX_ASPECT 1.90f
#define _MIN_EYE_FRACTION 0.07f
#define _TILE_OVERLAP 160
static const int _strides[3] = { 8, 16, 32 };

// the guide's rectangle (x, y, w, h) scaled to fit the detector's square,
// area-averaged, centred on zeros: BGR, 0-255, planar
static float *_det_input(const uint8_t *rgb, const int W, const int x0, const int y0, const int w, const int h,
                         float *scale, int *ox, int *oy)
{
  const float s = fminf((float)_DET_EDGE / w, (float)_DET_EDGE / h);
  const int nw = CLAMP((int)roundf(w * s), 1, _DET_EDGE), nh = CLAMP((int)roundf(h * s), 1, _DET_EDGE);
  *scale = s;
  *ox = (_DET_EDGE - nw) / 2;
  *oy = (_DET_EDGE - nh) / 2;
  const size_t plane = (size_t)_DET_EDGE * _DET_EDGE;
  float *in = g_malloc0(3 * plane * sizeof(float));
  const int offx = *ox, offy = *oy;
  DT_OMP_FOR()
  for(int j = 0; j < nh; j++)
  {
    const int sy0 = y0 + (int)((double)j * h / nh), sy1 = MAX(sy0 + 1, y0 + (int)((double)(j + 1) * h / nh));
    for(int i = 0; i < nw; i++)
    {
      const int sx0 = x0 + (int)((double)i * w / nw), sx1 = MAX(sx0 + 1, x0 + (int)((double)(i + 1) * w / nw));
      float acc[3] = { 0.0f, 0.0f, 0.0f };
      for(int y = sy0; y < sy1; y++)
        for(int x = sx0; x < sx1; x++)
          for(int c = 0; c < 3; c++) acc[c] += rgb[3 * ((size_t)y * W + x) + c];
      const float n = (float)(sy1 - sy0) * (sx1 - sx0);
      const size_t k = (size_t)(j + offy) * _DET_EDGE + i + offx;
      in[k] = acc[2] / n;
      in[plane + k] = acc[1] / n;
      in[2 * plane + k] = acc[0] / n;
    }
  }
  return in;
}

// whether two boxes are one face: they overlap as NMS_IOU says, or one lies
// mostly inside the other, as a tile's view of part of a face too big for it
// does inside the whole pass's
static gboolean _same(const facemask_face_t *a, const facemask_face_t *b)
{
  const float iw = fmaxf(0.0f, fminf(a->x + a->w, b->x + b->w) - fmaxf(a->x, b->x));
  const float ih = fmaxf(0.0f, fminf(a->y + a->h, b->y + b->h) - fmaxf(a->y, b->y));
  const float inter = iw * ih, uni = a->w * a->h + b->w * b->h - inter;
  const float least = fminf(a->w * a->h, b->w * b->h);
  return (uni > 0.0f && inter / uni >= _NMS_IOU) || (least > 0.0f && inter / least >= 0.5f);
}

static gboolean _valid(const facemask_face_t *f)
{
  if(!isfinite(f->w) || !isfinite(f->h) || f->w < _MIN_BOX_PX || f->h < _MIN_BOX_PX) return FALSE;
  const float aspect = f->w / f->h;
  if(aspect < _MIN_ASPECT || aspect > _MAX_ASPECT) return FALSE;
  return hypotf(f->lm[2] - f->lm[0], f->lm[3] - f->lm[1]) >= _MIN_EYE_FRACTION * f->w;
}

// one detector pass over the guide's rectangle, its faces appended in guide
// pixels. a face cut by a tile edge that is not the guide's is left to the
// tile beside it, which sees it whole
static gboolean _detect_rect(dt_ai_context_t *ctx, const uint8_t *rgb, const int W, const int H, const int x0,
                             const int y0, const int w, const int h, GArray *found, char **err)
{
  float scale;
  int ox, oy;
  float *in = _det_input(rgb, W, x0, y0, w, h, &scale, &ox, &oy);
  int64_t ishape[4] = { 1, 3, _DET_EDGE, _DET_EDGE };
  dt_ai_tensor_t ti = { in, DT_AI_FLOAT, ishape, 4 };
  const int no = dt_ai_get_output_count(ctx);
  if(no != 12)
  {
    g_free(in);
    *err = g_strdup("the face detector has unexpected outputs");
    return FALSE;
  }
  dt_ai_tensor_t to[12];
  int64_t shapes[12][4];
  // per stride: cls, obj, bbox, kps
  const float *by[3][4] = { { NULL } };
  gboolean ok = TRUE;
  for(int i = 0; i < no; i++)
  {
    const int rank = dt_ai_get_output_shape(ctx, i, shapes[i], 4);
    if(rank >= 1 && shapes[i][0] <= 0) shapes[i][0] = 1;
    const size_t n = rank >= 1 && rank <= 4 ? dt_ai_tensor_element_count(shapes[i], rank) : 0;
    to[i] = (dt_ai_tensor_t){ g_malloc0(MAX(n, 1) * sizeof(float)), DT_AI_FLOAT, shapes[i], rank };
    const char *name = dt_ai_get_output_name(ctx, i);
    int which = -1, level = -1;
    static const char *kinds[4] = { "cls", "obj", "bbox", "kps" };
    static const int per[4] = { 1, 1, 4, 10 };
    for(int k = 0; k < 4 && name; k++)
      for(int l = 0; l < 3; l++)
      {
        char want[16];
        g_snprintf(want, sizeof(want), "%s_%d", kinds[k], _strides[l]);
        if(!strcmp(name, want)) { which = k; level = l; }
      }
    const size_t cells = (size_t)(_DET_EDGE / _strides[MAX(level, 0)]) * (_DET_EDGE / _strides[MAX(level, 0)]);
    if(which < 0 || n < per[which] * cells) ok = FALSE;
    else by[level][which] = to[i].data;
  }
  for(int l = 0; ok && l < 3; l++)
    for(int k = 0; k < 4; k++)
      if(!by[l][k]) ok = FALSE;
  if(ok) ok = dt_ai_run(ctx, &ti, 1, to, no) == 0;
  g_free(in);
  if(!ok) *err = g_strdup("the face detector failed to run");
  for(int l = 0; ok && l < 3; l++)
  {
    const int cols = _DET_EDGE / _strides[l];
    const float s = _strides[l];
    for(int idx = 0; idx < cols * cols; idx++)
    {
      const float score = sqrtf(CLAMP(by[l][0][idx], 0.0f, 1.0f) * CLAMP(by[l][1][idx], 0.0f, 1.0f));
      if(score < _DET_SCORE) continue;
      const float r = idx / cols, c = idx % cols;
      const float *b = by[l][2] + 4 * idx, *kp = by[l][3] + 10 * idx;
      const float cx = (c + b[0]) * s, cy = (r + b[1]) * s, bw = expf(b[2]) * s, bh = expf(b[3]) * s;
      // into the rectangle's pixels
      const float fx0 = (cx - bw / 2 - ox) / scale, fy0 = (cy - bh / 2 - oy) / scale;
      const float fx1 = (cx + bw / 2 - ox) / scale, fy1 = (cy + bh / 2 - oy) / scale;
      const float edge = 2.0f;
      if((x0 > 0 && fx0 < edge) || (y0 > 0 && fy0 < edge) || (x0 + w < W && fx1 > w - edge)
         || (y0 + h < H && fy1 > h - edge))
        continue;
      facemask_face_t f = { x0 + fx0, y0 + fy0, fx1 - fx0, fy1 - fy0, score, { 0 } };
      for(int p = 0; p < 5; p++)
      {
        f.lm[2 * p] = x0 + ((kp[2 * p] + c) * s - ox) / scale;
        f.lm[2 * p + 1] = y0 + ((kp[2 * p + 1] + r) * s - oy) / scale;
      }
      if(_valid(&f)) g_array_append_val(found, f);
    }
  }
  for(int i = 0; i < no; i++) g_free(to[i].data);
  return ok;
}

static int _by_score(gconstpointer a, gconstpointer b)
{
  const float x = ((const facemask_face_t *)a)->score, y = ((const facemask_face_t *)b)->score;
  return (x < y) - (x > y);
}

static int _by_size(gconstpointer a, gconstpointer b)
{
  const facemask_face_t *x = a, *y = b;
  const float sx = x->w * x->h, sy = y->w * y->h;
  return (sx < sy) - (sx > sy);
}

int facemask_detect(dt_ai_context_t *ctx, const uint8_t *rgb, const int W, const int H, facemask_face_t *out,
                    const int max, char **err)
{
  GArray *found = g_array_new(FALSE, FALSE, sizeof(facemask_face_t));
  // the whole guide in the detector's square, then, when it is larger, the
  // detector's squares over it at its size for faces too small for that
  gboolean ok = _detect_rect(ctx, rgb, W, H, 0, 0, W, H, found, err);
  if(ok && (W > _DET_EDGE || H > _DET_EDGE))
  {
    const int step = _DET_EDGE - _TILE_OVERLAP;
    const int nx = W <= _DET_EDGE ? 1 : (W - _DET_EDGE + step - 1) / step + 1;
    const int ny = H <= _DET_EDGE ? 1 : (H - _DET_EDGE + step - 1) / step + 1;
    for(int ty = 0; ok && ty < ny; ty++)
      for(int tx = 0; ok && tx < nx; tx++)
      {
        const int x = W <= _DET_EDGE ? 0 : tx == nx - 1 ? W - _DET_EDGE : tx * step;
        const int y = H <= _DET_EDGE ? 0 : ty == ny - 1 ? H - _DET_EDGE : ty * step;
        ok = _detect_rect(ctx, rgb, W, H, x, y, MIN(W, _DET_EDGE), MIN(H, _DET_EDGE), found, err);
      }
  }
  int n = 0;
  if(ok)
  {
    g_array_sort(found, _by_score);
    GArray *kept = g_array_new(FALSE, FALSE, sizeof(facemask_face_t));
    for(guint i = 0; i < found->len; i++)
    {
      const facemask_face_t *f = &g_array_index(found, facemask_face_t, i);
      gboolean keep = TRUE;
      for(guint k = 0; k < kept->len && keep; k++)
        keep = !_same(&g_array_index(kept, facemask_face_t, k), f);
      if(keep) g_array_append_val(kept, *f);
    }
    // the largest first, which a cap keeps
    g_array_sort(kept, _by_size);
    n = MIN((int)kept->len, max);
    memcpy(out, kept->data, n * sizeof(facemask_face_t));
    g_array_free(kept, TRUE);
  }
  g_array_free(found, TRUE);
  return ok ? n : -1;
}

// the crop as CelebA-HQ and FFHQ align a face (Karras et al.): an oriented
// square from the eyes and the mouth, its side the larger of four eye
// distances and 3.6 eye-to-mouth distances, centred a tenth of the way from
// the eyes to the mouth. the model was trained on that framing
void facemask_crop(const facemask_face_t *f, float c[2], float x[2], float y[2])
{
  const float el[2] = { f->lm[0], f->lm[1] }, er[2] = { f->lm[2], f->lm[3] };
  const float mouth[2] = { (f->lm[6] + f->lm[8]) / 2, (f->lm[7] + f->lm[9]) / 2 };
  const float eye[2] = { (el[0] + er[0]) / 2, (el[1] + er[1]) / 2 };
  const float e2e[2] = { er[0] - el[0], er[1] - el[1] }, e2m[2] = { mouth[0] - eye[0], mouth[1] - eye[1] };
  float v[2] = { e2e[0] + e2m[1], e2e[1] - e2m[0] };
  const float len = fmaxf(hypotf(v[0], v[1]), 1e-6f);
  const float half = fmaxf(2.0f * hypotf(e2e[0], e2e[1]), 1.8f * hypotf(e2m[0], e2m[1]));
  x[0] = v[0] / len * half;
  x[1] = v[1] / len * half;
  y[0] = -x[1];
  y[1] = x[0];
  c[0] = eye[0] + 0.1f * e2m[0];
  c[1] = eye[1] + 0.1f * e2m[1];
}

uint8_t *facemask_parse(dt_ai_context_t *ctx, const uint8_t *rgb, const int W, const int H,
                        const facemask_face_t *f, char **err)
{
  const int S = FACEMASK_SIZE;
  float c[2], x[2], y[2];
  facemask_crop(f, c, x, y);
  // the crop is often several guide pixels per input pixel in a portrait:
  // averaged over that footprint, as the detector's input is
  const int r = CLAMP((int)(2.0f * hypotf(x[0], x[1]) / S / 2.0f), 0, 4);
  static const float mean[3] = { 0.485f, 0.456f, 0.406f }, sd[3] = { 0.229f, 0.224f, 0.225f };
  const size_t plane = (size_t)S * S;
  float *in = g_malloc(3 * plane * sizeof(float));
  DT_OMP_FOR()
  for(int j = 0; j < S; j++)
    for(int i = 0; i < S; i++)
    {
      const float u = 2.0f * (i + 0.5f) / S - 1.0f, v = 2.0f * (j + 0.5f) / S - 1.0f;
      const float gx = c[0] + u * x[0] + v * y[0], gy = c[1] + u * x[1] + v * y[1];
      float acc[3] = { 0.0f, 0.0f, 0.0f };
      int n = 0;
      for(int dy = -r; dy <= r; dy++)
        for(int dx = -r; dx <= r; dx++)
        {
          const float px = gx + dx - 0.5f, py = gy + dy - 0.5f;
          const int x0 = CLAMP((int)floorf(px), 0, W - 1), y0 = CLAMP((int)floorf(py), 0, H - 1);
          const int x1 = MIN(x0 + 1, W - 1), y1 = MIN(y0 + 1, H - 1);
          const float ax = CLAMP(px - floorf(px), 0.0f, 1.0f), ay = CLAMP(py - floorf(py), 0.0f, 1.0f);
          for(int ch = 0; ch < 3; ch++)
            acc[ch] += (1 - ay) * ((1 - ax) * rgb[3 * ((size_t)y0 * W + x0) + ch] + ax * rgb[3 * ((size_t)y0 * W + x1) + ch])
                     + ay * ((1 - ax) * rgb[3 * ((size_t)y1 * W + x0) + ch] + ax * rgb[3 * ((size_t)y1 * W + x1) + ch]);
          n++;
        }
      for(int ch = 0; ch < 3; ch++)
        in[ch * plane + (size_t)j * S + i] = (acc[ch] / n / 255.0f - mean[ch]) / sd[ch];
    }
  const int C = FACEMASK_CLASSES;
  float *out = g_try_malloc((size_t)C * plane * sizeof(float));
  if(!out)
  {
    g_free(in);
    *err = g_strdup("not enough memory for the face model");
    return NULL;
  }
  int64_t ishape[4] = { 1, 3, S, S }, oshape[4] = { 1, C, S, S };
  dt_ai_tensor_t ti = { in, DT_AI_FLOAT, ishape, 4 }, to = { out, DT_AI_FLOAT, oshape, 4 };
  const int rc = dt_ai_run(ctx, &ti, 1, &to, 1);
  g_free(in);
  if(rc)
  {
    g_free(out);
    *err = g_strdup("the face model failed to run");
    return NULL;
  }
  // each class's softmax share, 0-255
  uint8_t *p = g_malloc((size_t)C * plane);
  DT_OMP_FOR()
  for(size_t q = 0; q < plane; q++)
  {
    float top = -INFINITY, e[FACEMASK_CLASSES], sum = 0.0f;
    for(int k = 0; k < C; k++) top = fmaxf(top, out[k * plane + q]);
    for(int k = 0; k < C; k++) sum += e[k] = expf(out[k * plane + q] - top);
    for(int k = 0; k < C; k++) p[k * plane + q] = (uint8_t)lroundf(255.0f * e[k] / sum);
  }
  g_free(out);
  return p;
}

// the classes a part is made of (bits of the model's labels: 0 background,
// 1 skin, 2/3 brows, 4/5 eyes, 6 glasses, 7/8 ears, 9 earring, 10 nose,
// 11 mouth, 12/13 lips, 14 neck, 15 necklace, 16 clothing, 17 hair, 18 hat)
uint32_t facemask_classes(const char *part)
{
  static const struct { const char *name; uint32_t bits; } parts[] = {
    { "face", (1u << 1) | (1u << 2) | (1u << 3) | (1u << 4) | (1u << 5) | (1u << 6) | (1u << 7) | (1u << 8)
              | (1u << 10) | (1u << 11) | (1u << 12) | (1u << 13) },
    { "skin", 1u << 1 },
    { "eyebrows", (1u << 2) | (1u << 3) },
    { "eyes", (1u << 4) | (1u << 5) },
    { "ears", (1u << 7) | (1u << 8) },
    { "nose", 1u << 10 },
    { "mouth", 1u << 11 },
    { "lips", (1u << 12) | (1u << 13) },
    { "neck", 1u << 14 },
    { "hair", 1u << 17 },
  };
  for(size_t k = 0; k < G_N_ELEMENTS(parts); k++)
    if(!g_strcmp0(part, parts[k].name)) return parts[k].bits;
  return 0;
}

// the face's selected classes into `p` (w x h, the guide), the larger of
// what is there and this face's: summed probabilities, through the crop,
// fading out over the crop's outer 15% so a neighbour at its edge is not
// taken for this face
void facemask_paint(float *p, const int w, const int h, const uint8_t *probs, const facemask_face_t *f,
                    const uint32_t classes)
{
  const int S = FACEMASK_SIZE;
  float c[2], x[2], y[2];
  facemask_crop(f, c, x, y);
  const float half = hypotf(x[0], x[1]), s2 = half * half;
  const int bx0 = MAX(0, (int)floorf(c[0] - 1.42f * half)), bx1 = MIN(w - 1, (int)ceilf(c[0] + 1.42f * half));
  const int by0 = MAX(0, (int)floorf(c[1] - 1.42f * half)), by1 = MIN(h - 1, (int)ceilf(c[1] + 1.42f * half));
  const size_t plane = (size_t)S * S;
  DT_OMP_FOR()
  for(int j = by0; j <= by1; j++)
    for(int i = bx0; i <= bx1; i++)
    {
      const float dx = i + 0.5f - c[0], dy = j + 0.5f - c[1];
      const float u = (dx * x[0] + dy * x[1]) / s2, v = (dx * y[0] + dy * y[1]) / s2;
      const float edge = fmaxf(fabsf(u), fabsf(v));
      if(edge >= 1.0f) continue;
      const float weight = CLAMP((1.0f - edge) / 0.15f, 0.0f, 1.0f);
      const float px = (u + 1.0f) * 0.5f * S - 0.5f, py = (v + 1.0f) * 0.5f * S - 0.5f;
      const int x0 = CLAMP((int)floorf(px), 0, S - 1), y0 = CLAMP((int)floorf(py), 0, S - 1);
      const int x1 = MIN(x0 + 1, S - 1), y1 = MIN(y0 + 1, S - 1);
      const float ax = CLAMP(px - x0, 0.0f, 1.0f), ay = CLAMP(py - y0, 0.0f, 1.0f);
      float sum = 0.0f;
      for(int k = 0; k < FACEMASK_CLASSES; k++)
      {
        if(!(classes & (1u << k))) continue;
        const uint8_t *q = probs + k * plane;
        sum += (1 - ay) * ((1 - ax) * q[y0 * S + x0] + ax * q[y0 * S + x1])
             + ay * ((1 - ax) * q[y1 * S + x0] + ax * q[y1 * S + x1]);
      }
      // the model's faint doubt around hair and skin, a few percent over
      // the background, would carry the adjustment there: it is let go,
      // and the edge's ramp kept
      const float val = weight * CLAMP((sum / 255.0f - 0.15f) / 0.7f, 0.0f, 1.0f);
      float *o = p + (size_t)j * w + i;
      if(val > *o) *o = val;
    }
}

// the face a click picked: the one whose box, grown by half, holds it,
// the nearest centre when several do; -1 for none
int facemask_pick(const facemask_face_t *faces, const int n, const float px, const float py)
{
  int best = -1;
  float dist = INFINITY;
  for(int k = 0; k < n; k++)
  {
    const facemask_face_t *f = faces + k;
    const float cx = f->x + f->w / 2, cy = f->y + f->h / 2;
    if(fabsf(px - cx) > 0.75f * f->w || fabsf(py - cy) > 0.75f * f->h) continue;
    const float d = hypotf(px - cx, py - cy);
    if(d < dist) { dist = d; best = k; }
  }
  return best;
}

#endif // HAVE_AI
