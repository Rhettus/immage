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

#include "removal_finish.h"
#include "common/darktable.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

// ---------------------------------------------------------------- constants

// the tile, in the model's pixels
#define RF_LEVEL_SIGMA 3.0f       // how far along the edge the level is averaged
#define RF_LEVEL_MAX 0.1f         // a larger step at the edge is a real one
#define RF_RING_NEAR 3            // the ring around a hole that says what surface it is in
#define RF_RING_FAR 12
#define RF_COLOR_REACH 6          // color noise in the fill is averaged this far,
#define RF_COLOR_TONE 0.06f       // over pixels about this close in brightness

// the texture, in the grid's pixels
#define RF_BLOCK 384
#define RF_MARGIN 128             // photo around a block to take detail from
#define RF_CLEAR 8                // a source keeps this far from every hole
#define RF_PATCH 4                // half a patch, sampled at every second pixel
#define RF_TONE_SIGMA 1.5f
#define RF_BAND_SIGMA 2.5f
#define RF_ENERGY_SIGMA 5.0f
#define RF_ENERGY_WEIGHT 2.0f
#define RF_ENERGY_GAIN 3.0f       // detail is restored to a soft fill, not made up for
#define RF_CALM 0.1f              // a flat one, which gets what the calmest tenth around it has: grain
#define RF_FAR_COST 2e-4f         // prefer the nearer of two equal sources
#define RF_MATCH_GOOD 0.0027f     // 0.03 in each channel: use all of its detail
#define RF_MATCH_BAD 0.0243f      // 0.09: use none
#define RF_SWEEPS 5

// ---------------------------------------------------------------- filters

static inline float _smoothstep(const float a, const float b, const float v)
{
  const float t = CLAMP((v - a) / (b - a), 0.0f, 1.0f);
  return t * t * (3.0f - 2.0f * t);
}

// gaussian blur of `ch` interleaved channels, in place
static gboolean _blur(float *p, const int w, const int h, const int ch, const float sigma)
{
  const int r = (int)ceilf(3.0f * sigma);
  float *k = g_try_new(float, r + 1), *tmp = g_try_new(float, (size_t)w * h * ch);
  if(!k || !tmp)
  {
    g_free(k);
    g_free(tmp);
    return FALSE;
  }
  float sum = 0.0f;
  for(int i = 0; i <= r; i++)
  {
    k[i] = expf(-0.5f * i * i / (sigma * sigma));
    sum += i ? 2.0f * k[i] : k[i];
  }
  for(int i = 0; i <= r; i++) k[i] /= sum;

  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
      for(int c = 0; c < ch; c++)
      {
        const float *row = p + (size_t)y * w * ch + c;
        float v = row[(size_t)x * ch] * k[0];
        for(int i = 1; i <= r; i++)
          v += k[i] * (row[(size_t)MAX(x - i, 0) * ch] + row[(size_t)MIN(x + i, w - 1) * ch]);
        tmp[((size_t)y * w + x) * ch + c] = v;
      }
  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
  {
    float *out = p + (size_t)y * w * ch;
    const float *mid = tmp + (size_t)y * w * ch;
    for(int x = 0; x < w * ch; x++) out[x] = mid[x] * k[0];
    for(int i = 1; i <= r; i++)
    {
      const float *a = tmp + (size_t)MAX(y - i, 0) * w * ch, *b = tmp + (size_t)MIN(y + i, h - 1) * w * ch;
      for(int x = 0; x < w * ch; x++) out[x] += k[i] * (a[x] + b[x]);
    }
  }
  g_free(k);
  g_free(tmp);
  return TRUE;
}

// the blur of `src` over the pixels where `use` is set, and only those. 0
// where there are none near
static float *_blur_where(const float *src, const uint8_t *use, const uint8_t want,
                          const int w, const int h, const int ch, const float sigma)
{
  const size_t n = (size_t)w * h;
  float *out = g_try_new(float, n * ch), *weight = g_try_new(float, n);
  if(!out || !weight) goto fail;
  for(size_t k = 0; k < n; k++)
  {
    weight[k] = use[k] == want ? 1.0f : 0.0f;
    for(int c = 0; c < ch; c++) out[k * ch + c] = src[k * ch + c] * weight[k];
  }
  if(!_blur(out, w, h, ch, sigma) || !_blur(weight, w, h, 1, sigma)) goto fail;
  for(size_t k = 0; k < n; k++)
    for(int c = 0; c < ch; c++) out[k * ch + c] = weight[k] > 1e-4f ? out[k * ch + c] / weight[k] : 0.0f;
  g_free(weight);
  return out;
fail:
  g_free(out);
  g_free(weight);
  return NULL;
}

// distance to the nearest set pixel, in steps of 1 and 1.4, up to 255
static float *_distance(const uint8_t *set, const int w, const int h)
{
  float *d = g_try_new(float, (size_t)w * h);
  if(!d) return NULL;
  for(size_t k = 0; k < (size_t)w * h; k++) d[k] = set[k] ? 0.0f : 255.0f;
  for(int pass = 0; pass < 2; pass++)
    for(int j = 0; j < h; j++)
      for(int i = 0; i < w; i++)
      {
        const int y = pass ? h - 1 - j : j, x = pass ? w - 1 - i : i;
        const int back = pass ? 1 : -1;
        float *p = d + (size_t)y * w + x, best = *p;
        const gboolean row = y + back >= 0 && y + back < h;
        if(x + back >= 0 && x + back < w) best = MIN(best, p[back] + 1.0f);
        if(row)
        {
          const float *q = p + (ptrdiff_t)back * w;
          best = MIN(best, q[0] + 1.0f);
          if(x > 0) best = MIN(best, q[-1] + 1.4f);
          if(x < w - 1) best = MIN(best, q[1] + 1.4f);
        }
        *p = best;
      }
  return d;
}

static int _compare(const void *a, const void *b)
{
  const float x = *(const float *)a, y = *(const float *)b;
  return (x > y) - (x < y);
}

// the value that `share` of the pixels outside the hole stay below
static float _share_below(const float *p, const uint8_t *hole, const size_t n, const float share)
{
  float *seen = g_try_new(float, n / 16 + 1);
  size_t count = 0;
  if(!seen) return 0.0f;
  for(size_t k = 0; k < n; k += 16)
    if(!hole[k]) seen[count++] = p[k];
  qsort(seen, count, sizeof(float), _compare);
  const float value = count ? seen[(size_t)(share * (count - 1))] : 0.0f;
  g_free(seen);
  return value;
}

// the smoothest surface through what is known: Laplace's equation where
// `open` is set, by over-relaxation. The picture's border lets it end freely. FALSE when
// nothing is known, with `p` unchanged
static gboolean _membrane(float *p, const uint8_t *open, const int w, const int h, const int ch)
{
  int x0 = w, y0 = h, x1 = 0, y1 = 0;
  double mean[4] = { 0.0 };
  size_t known = 0;
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t k = (size_t)y * w + x;
      if(!open[k]) continue;
      x0 = MIN(x0, x), y0 = MIN(y0, y), x1 = MAX(x1, x + 1), y1 = MAX(y1, y + 1);
      const size_t near[4] = { x > 0 ? k - 1 : k, x < w - 1 ? k + 1 : k, y > 0 ? k - w : k, y < h - 1 ? k + w : k };
      for(int i = 0; i < 4; i++)
        if(!open[near[i]])
        {
          for(int c = 0; c < ch; c++) mean[c] += p[near[i] * ch + c];
          known++;
        }
    }
  if(x1 <= x0) return TRUE;
  if(!known) return FALSE;
  for(int y = y0; y < y1; y++)
    for(int x = x0; x < x1; x++)
      if(open[(size_t)y * w + x])
        for(int c = 0; c < ch; c++) p[((size_t)y * w + x) * ch + c] = mean[c] / known;

  const int across = MAX(8, MIN(x1 - x0, y1 - y0));
  const float omega = 2.0f / (1.0f + sinf(M_PI / (across + 1)));
  for(int turn = 0; turn < 4 * across; turn++)
  {
    float most = 0.0f;
    for(int y = y0; y < y1; y++)
      for(int x = x0; x < x1; x++)
      {
        const size_t k = (size_t)y * w + x;
        if(!open[k]) continue;
        const size_t l = x > 0 ? k - 1 : k + 1, r = x < w - 1 ? k + 1 : k - 1;
        const size_t u = y > 0 ? k - w : k + w, d = y < h - 1 ? k + w : k - w;
        for(int c = 0; c < ch; c++)
        {
          const float step = 0.25f * (p[l * ch + c] + p[r * ch + c] + p[u * ch + c] + p[d * ch + c]) - p[k * ch + c];
          p[k * ch + c] += omega * step;
          most = MAX(most, fabsf(step));
        }
      }
    if(most < 1e-5f) break;
  }
  return TRUE;
}

// ---------------------------------------------------------------- the tile

// The model redraws the photo around the hole as well, a little off in level.
// What it is off by at the edge is carried across the hole
static gboolean _level(const float *img, const uint8_t *hole, float *out, const int size)
{
  const size_t n = (size_t)size * size;
  float *off = g_try_new(float, n * 3);
  if(!off) return FALSE;
  for(size_t k = 0; k < n * 3; k++) off[k] = img[k] - out[k];
  float *shift = _blur_where(off, hole, 0, size, size, 3, RF_LEVEL_SIGMA);
  g_free(off);
  if(!shift) return FALSE;
  for(size_t k = 0; k < n * 3; k++) shift[k] = CLAMP(shift[k], -RF_LEVEL_MAX, RF_LEVEL_MAX);
  if(_membrane(shift, hole, size, size, 3))
    for(size_t k = 0; k < n * 3; k++) out[k] = CLAMP(out[k] + shift[k], 0.0f, 1.0f);
  g_free(shift);
  return TRUE;
}

// The model leaves patches of stray color on gray stone or snow. Color is
// averaged along what has the same brightness, so the edges it follows stay
static gboolean _calm_color(const uint8_t *hole, float *out, const int size)
{
  const size_t n = (size_t)size * size;
  float *was = g_try_new(float, n * 4);
  if(!was) return FALSE;
  for(size_t k = 0; k < n; k++)
  {
    const float tone = was[k * 4 + 3] = (out[k * 3] + out[k * 3 + 1] + out[k * 3 + 2]) / 3.0f;
    for(int c = 0; c < 3; c++) was[k * 4 + c] = out[k * 3 + c] - tone;
  }
  DT_OMP_FOR()
  for(int y = 0; y < size; y++)
    for(int x = 0; x < size; x++)
    {
      const size_t k = (size_t)y * size + x;
      if(!hole[k]) continue;
      const float tone = was[k * 4 + 3];
      float sum[3] = { 0.0f }, weight = 0.0f;
      for(int v = MAX(0, y - RF_COLOR_REACH); v <= MIN(size - 1, y + RF_COLOR_REACH); v++)
        for(int u = MAX(0, x - RF_COLOR_REACH); u <= MIN(size - 1, x + RF_COLOR_REACH); u++)
        {
          const float *p = was + ((size_t)v * size + u) * 4;
          const float d = (p[3] - tone) / RF_COLOR_TONE;
          const float away = ((u - x) * (u - x) + (v - y) * (v - y)) / (float)(RF_COLOR_REACH * RF_COLOR_REACH);
          const float w = expf(-0.5f * d * d - 2.0f * away);
          for(int c = 0; c < 3; c++) sum[c] += w * p[c];
          weight += w;
        }
      for(int c = 0; c < 3; c++) out[k * 3 + c] = CLAMP(tone + sum[c] / weight, 0.0f, 1.0f);
    }
  g_free(was);
  return TRUE;
}

// give each hole a number of its own, from 1
static int *_number_holes(const uint8_t *hole, const int size, int *count)
{
  const size_t n = (size_t)size * size;
  int *label = g_try_new0(int, n), *stack = g_try_new(int, n);
  *count = 0;
  if(!label || !stack)
  {
    g_free(label);
    g_free(stack);
    return NULL;
  }
  for(size_t from = 0; from < n; from++)
  {
    if(!hole[from] || label[from]) continue;
    int top = 0;
    label[from] = ++*count;
    stack[top++] = (int)from;
    while(top)
    {
      const int k = stack[--top], x = k % size, y = k / size;
      for(int v = MAX(0, y - 1); v <= MIN(size - 1, y + 1); v++)
        for(int u = MAX(0, x - 1); u <= MIN(size - 1, x + 1); u++)
        {
          const int q = v * size + u;
          if(!hole[q] || label[q]) continue;
          label[q] = *count;
          stack[top++] = q;
        }
    }
  }
  g_free(stack);
  return label;
}

// A hole with a smooth surface all around it is part of that surface: the
// model's fill there only adds blotches. Noise around it is not detail, but
// noise loses its strength in a blur and texture does not
static gboolean _smooth_surface(const float *img, const uint8_t *hole, float *out, const int size)
{
  const size_t n = (size_t)size * size;
  gboolean ok = FALSE;
  int count = 0;
  int *label = _number_holes(hole, size, &count);
  float *fine = _blur_where(img, hole, 0, size, size, 3, 2.0f);
  float *wide = _blur_where(img, hole, 0, size, size, 3, 5.0f);
  uint8_t *one = g_try_new(uint8_t, n), *open = g_try_new(uint8_t, n);
  float *surface = g_try_new(float, n * 3);
  if(!label || !fine || !wide || !one || !open || !surface) goto done;

  for(int i = 1; i <= count; i++)
  {
    for(size_t k = 0; k < n; k++) one[k] = label[k] == i;
    float *away = _distance(one, size, size);
    if(!away) goto done;
    size_t ring = 0, edge = 0, cut = 0;
    double noise = 0.0, uneven = 0.0;
    for(int y = 0; y < size; y++)
      for(int x = 0; x < size; x++)
      {
        const size_t k = (size_t)y * size + x;
        // how much of the hole's outline is the tile's own border
        if(one[k])
        {
          if(x == 0 || y == 0 || x == size - 1 || y == size - 1) cut++;
          else if(!one[k - 1] || !one[k + 1] || !one[k - size] || !one[k + size]) edge++;
        }
        if(hole[k] || away[k] < RF_RING_NEAR || away[k] > RF_RING_FAR) continue;
        ring++;
        for(int c = 0; c < 3; c++)
        {
          const float a = img[k * 3 + c] - fine[k * 3 + c], b = fine[k * 3 + c] - wide[k * 3 + c];
          noise += a * a;
          uneven += b * b;
        }
      }
    if(ring < 100 || cut > edge)
    {
      g_free(away);
      continue;
    }
    // what the blur leaves of noise: 1 / (2 sqrt(pi) sigma)
    noise = sqrt(noise / (3 * ring));
    const float left = noise / 7.1f, limit = 0.006f + 4.0f * left;
    gboolean smooth = noise < 0.05 && sqrt(uneven / (3 * ring)) < 0.0025 + 1.4 * left;
    size_t stray = 0;
    for(size_t k = 0; smooth && k < n; k++)
    {
      if(hole[k] || away[k] < RF_RING_NEAR || away[k] > RF_RING_FAR) continue;
      for(int c = 0; c < 3; c++)
        if(fabsf(fine[k * 3 + c] - wide[k * 3 + c]) > limit)
        {
          stray++;
          break;
        }
    }
    if(smooth && stray * 100 < ring)
    {
      // the outline itself may keep a trace of what is removed: start past it
      for(size_t k = 0; k < n; k++) open[k] = away[k] < RF_RING_NEAR || (hole[k] && away[k] <= RF_RING_FAR);
      memcpy(surface, wide, n * 3 * sizeof(float));
      if(_membrane(surface, open, size, size, 3))
        for(size_t k = 0; k < n; k++)
          if(away[k] < RF_RING_NEAR)
            for(int c = 0; c < 3; c++) out[k * 3 + c] = surface[k * 3 + c];
    }
    g_free(away);
  }
  ok = TRUE;
done:
  g_free(label);
  g_free(fine);
  g_free(wide);
  g_free(one);
  g_free(open);
  g_free(surface);
  return ok;
}

gboolean removal_finish_tile(const float *img, const float *mask, float *out, const int size)
{
  const size_t n = (size_t)size * size;
  uint8_t *hole = g_try_new(uint8_t, n);
  float *was = g_try_new(float, n * 3);
  gboolean ok = FALSE;
  if(hole && was)
  {
    size_t holes = 0;
    for(size_t k = 0; k < n; k++) holes += hole[k] = mask[k] > 0.5f;
    memcpy(was, out, n * 3 * sizeof(float));
    ok = !holes || holes == n || (_level(img, hole, out, size) && _calm_color(hole, out, size)
                                      && _smooth_surface(img, hole, out, size));
    if(!ok) memcpy(out, was, n * 3 * sizeof(float));
  }
  g_free(hole);
  g_free(was);
  return ok;
}

// ---------------------------------------------------------------- the photo

uint8_t removal_photo_box(const removal_photo_t *photo, const float x, const float y,
                          const float w, const float h, float rgb[3])
{
  const float rx = 0.5f * MAX(1.0f, w), ry = 0.5f * MAX(1.0f, h);
  // the pixel x covers x - 0.5 to x + 0.5
  const int x0 = CLAMP((int)floorf(x - rx + 0.5f), photo->x0, photo->x1 - 1);
  const int x1 = CLAMP((int)ceilf(x + rx - 0.5f), photo->x0, photo->x1 - 1);
  const int y0 = CLAMP((int)floorf(y - ry + 0.5f), photo->y0, photo->y1 - 1);
  const int y1 = CLAMP((int)ceilf(y + ry - 0.5f), photo->y0, photo->y1 - 1);
  float clear[3] = { 0.0f }, all[3] = { 0.0f }, clear_w = 0.0f, all_w = 0.0f;
  uint8_t most = 0;
  for(int v = y0; v <= y1; v++)
  {
    const float hy = MIN(v + 0.5f, y + ry) - MAX(v - 0.5f, y - ry);
    for(int u = x0; u <= x1; u++)
    {
      // a box past the photo's border has only the border's pixels
      const float part = MAX(1e-6f, MIN(u + 0.5f, x + rx) - MAX(u - 0.5f, x - rx)) * MAX(1e-6f, hy);
      const uint8_t m = photo->mask[(size_t)v * photo->w + u];
      float p[3];
      photo->read(photo->data, u, v, p);
      if(part > 1e-3f) most = MAX(most, m);
      for(int c = 0; c < 3; c++)
      {
        all[c] += p[c] * part;
        if(!m) clear[c] += p[c] * part;
      }
      all_w += part;
      if(!m) clear_w += part;
    }
  }
  const gboolean some = clear_w > 1e-3f * all_w;
  for(int c = 0; c < 3; c++) rgb[c] = some ? clear[c] / clear_w : all[c] / all_w;
  return most;
}

// ---------------------------------------------------------------- the texture

// linear values compare like seen ones once gamma-coded. unlike the model's
// input nothing is clipped, so a highlight and its noise come back whole
static inline void _encode(const removal_photo_t *photo, const float gain, const float in[3], float out[3])
{
  for(int c = 0; c < 3; c++)
  {
    const float v = photo->linear ? in[c] * photo->wb[c] * gain : in[c];
    out[c] = !photo->linear ? v : v <= 0.0031308f ? 12.92f * v : 1.055f * powf(v, 1.0f / 2.4f) - 0.055f;
  }
}

static inline void _decode(const removal_photo_t *photo, const float gain, const float in[3], float out[3])
{
  for(int c = 0; c < 3; c++)
  {
    const float v = in[c];
    out[c] = !photo->linear ? v
      : (v <= 0.04045f ? v / 12.92f : powf((v + 0.055f) / 1.055f, 2.4f)) / (photo->wb[c] * gain);
  }
}

static inline uint32_t _random(uint32_t *state)
{
  *state ^= *state << 13;
  *state ^= *state >> 17;
  *state ^= *state << 5;
  return *state;
}

// a window of the grid: a block of the hole and the photo around it
typedef struct _window_t
{
  int x, y, w, h;          // on the grid
  int bx0, by0, bx1, by1;  // the block, in the window
  float gain;
  uint8_t *hole;
  uint8_t *source;         // may be copied from
  float *photo;            // averaged to the grid, coded
  float *image;            // the photo with the fill in the hole, coded
  float *band;             // the finest detail the grid holds
  float *energy, *fill_energy;
  float *look;             // tone and energy, what is matched
  int *from;               // where each pixel of the block has its detail from, or -1
  float *cost;
  float *trust;
} _window_t;

static void _window_free(_window_t *v)
{
  g_free(v->hole);
  g_free(v->source);
  g_free(v->photo);
  g_free(v->image);
  g_free(v->band);
  g_free(v->energy);
  g_free(v->fill_energy);
  g_free(v->look);
  g_free(v->from);
  g_free(v->cost);
  g_free(v->trust);
}

static void _sample(const float *p, const int w, const int h, const int ch, const float x, const float y, float *out)
{
  const int x0 = (int)floorf(x), y0 = (int)floorf(y);
  const float fx = x - x0, fy = y - y0;
  const size_t l = CLAMP(x0, 0, w - 1), r = CLAMP(x0 + 1, 0, w - 1);
  const size_t t = (size_t)CLAMP(y0, 0, h - 1) * w, b = (size_t)CLAMP(y0 + 1, 0, h - 1) * w;
  for(int c = 0; c < ch; c++)
    out[c] = (p[(t + l) * ch + c] * (1.0f - fx) + p[(t + r) * ch + c] * fx) * (1.0f - fy)
           + (p[(b + l) * ch + c] * (1.0f - fx) + p[(b + r) * ch + c] * fx) * fy;
}

static gboolean _window_fill(_window_t *v, const removal_photo_t *photo, const removal_grid_t *grid)
{
  const int w = v->w, h = v->h;
  const size_t n = (size_t)w * h;
  v->hole = g_try_new(uint8_t, n);
  v->source = g_try_new0(uint8_t, n);
  v->photo = g_try_new(float, n * 3);
  v->image = g_try_new(float, n * 3);
  v->band = g_try_new(float, n * 3);
  v->look = g_try_new(float, n * 4);
  v->from = g_try_new(int, n);
  v->cost = g_try_new(float, n);
  v->trust = g_try_new0(float, n);
  if(!v->hole || !v->source || !v->photo || !v->image || !v->band || !v->look || !v->from || !v->cost || !v->trust)
    return FALSE;

  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t k = (size_t)y * w + x;
      v->hole[k] = removal_photo_box(photo, (v->x + x + 0.5f) / grid->sx + grid->ox - 0.5f,
                                     (v->y + y + 0.5f) / grid->sy + grid->oy - 0.5f,
                                     1.0f / grid->sx, 1.0f / grid->sy, v->photo + k * 3) > 0;
    }
  double sum = 0.0;
  size_t known = 0;
  for(size_t k = 0; k < n; k++)
  {
    if(v->hole[k]) continue;
    for(int c = 0; c < 3; c++) sum += v->photo[k * 3 + c] * photo->wb[c];
    known++;
  }
  v->gain = photo->linear && known && sum > 1e-6 * known ? CLAMP(0.18 * 3.0 * known / sum, 0.05, 1000.0) : 1.0f;

  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t k = (size_t)y * w + x;
      _encode(photo, v->gain, v->photo + k * 3, v->photo + k * 3);
      const int fx = v->x + x - grid->fx, fy = v->y + y - grid->fy;
      if(v->hole[k] && fx >= 0 && fy >= 0 && fx < grid->fw && fy < grid->fh)
        _encode(photo, v->gain, grid->fill + ((size_t)fy * grid->fw + fx) * 3, v->image + k * 3);
      else
        memcpy(v->image + k * 3, v->photo + k * 3, 3 * sizeof(float));
    }

  // tone, and the band above it
  float *tone = g_try_new(float, n * 3), *square = g_try_new(float, n);
  gboolean ok = tone && square;
  if(ok)
  {
    memcpy(tone, v->image, n * 3 * sizeof(float));
    ok = _blur(tone, w, h, 3, RF_BAND_SIGMA);
  }
  if(ok)
  {
    for(size_t k = 0; k < n; k++)
    {
      square[k] = 0.0f;
      for(int c = 0; c < 3; c++)
      {
        const float d = v->band[k * 3 + c] = v->image[k * 3 + c] - tone[k * 3 + c];
        square[k] += d * d / 3.0f;
      }
    }
    v->energy = _blur_where(square, v->hole, 0, w, h, 1, RF_ENERGY_SIGMA);
    v->fill_energy = _blur_where(square, v->hole, 1, w, h, 1, RF_ENERGY_SIGMA);
    memcpy(tone, v->image, n * 3 * sizeof(float));
    ok = v->energy && v->fill_energy && _blur(tone, w, h, 3, RF_TONE_SIGMA);
  }
  if(ok)
  {
    // how busy the hole should be follows from what is around it, not from the
    // fill, which is softer: matched on the fill, it would find soft places
    for(size_t k = 0; k < n; k++)
    {
      v->energy[k] = sqrtf(MAX(0.0f, v->energy[k]));
      v->fill_energy[k] = sqrtf(MAX(0.0f, v->fill_energy[k]));
    }
    _membrane(v->energy, v->hole, w, h, 1);   // nothing around the hole: no detail either
    // haze beside rock is not rock, but noise is everywhere
    const float grain = _share_below(v->energy, v->hole, n, RF_CALM);
    for(size_t k = 0; k < n; k++)
      if(v->hole[k]) v->energy[k] = MIN(v->energy[k], RF_ENERGY_GAIN * v->fill_energy[k] + grain);
  }
  for(size_t k = 0; ok && k < n; k++)
  {
    memcpy(v->look + k * 4, tone + k * 3, 3 * sizeof(float));
    v->look[k * 4 + 3] = RF_ENERGY_WEIGHT * v->energy[k];
  }
  g_free(tone);
  g_free(square);
  return ok;
}

// mean squared difference in look between two patches, up to `limit`
static float _patch_cost(const _window_t *v, const int x, const int y, const int sx, const int sy, const float limit)
{
  const float dx = sx - x, dy = sy - y;
  const float away = RF_FAR_COST * (dx * dx + dy * dy) / (RF_MARGIN * RF_MARGIN);
  const int samples = (RF_PATCH + 1) * (RF_PATCH + 1);
  const float most = (limit - away) * samples;
  float sum = 0.0f;
  for(int j = -RF_PATCH; j <= RF_PATCH; j += 2)
  {
    const int ty = CLAMP(y + j, 0, v->h - 1);
    for(int i = -RF_PATCH; i <= RF_PATCH; i += 2)
    {
      const float *a = v->look + ((size_t)ty * v->w + CLAMP(x + i, 0, v->w - 1)) * 4;
      const float *b = v->look + ((size_t)(sy + j) * v->w + sx + i) * 4;
      for(int c = 0; c < 4; c++) sum += (a[c] - b[c]) * (a[c] - b[c]);
    }
    if(sum > most) return INFINITY;
  }
  return sum / samples + away;
}

// PatchMatch (Barnes et al. 2009): good sources spread to their neighbors,
// between random tries. The last turns let a pixel follow its neighbor even
// where its own source is a little better, so detail is copied in whole pieces
static void _match(_window_t *v)
{
  const int w = v->w, h = v->h;
  const size_t n = (size_t)w * h;
  for(size_t k = 0; k < n; k++)
  {
    v->from[k] = -1;
    v->cost[k] = INFINITY;
  }
  float *away = _distance(v->hole, w, h);
  int *list = g_try_new(int, n);
  int sources = 0;
  if(away && list)
    for(int y = RF_PATCH; y < h - RF_PATCH; y++)
      for(int x = RF_PATCH; x < w - RF_PATCH; x++)
        if(away[(size_t)y * w + x] >= RF_CLEAR)
        {
          v->source[(size_t)y * w + x] = 1;
          list[sources++] = y * w + x;
        }
  if(sources >= 200)
  {
    const int x0 = MAX(0, v->bx0 - 1), y0 = MAX(0, v->by0 - 1);
    const int x1 = MIN(w, v->bx1 + 1), y1 = MIN(h, v->by1 + 1);
    uint32_t seed = 0x9e3779b9u;   // the same fill each time
    for(int turn = 0; turn < RF_SWEEPS + 2; turn++)
    {
      const gboolean follow = turn >= RF_SWEEPS;
      const int back = turn & 1 ? 1 : -1;
      for(int j = y0; j < y1; j++)
        for(int i = x0; i < x1; i++)
        {
          const int x = back > 0 ? x0 + x1 - 1 - i : i, y = back > 0 ? y0 + y1 - 1 - j : j;
          const size_t k = (size_t)y * w + x;
          if(away[k] > 1.5f) continue;   // the hole and the pixels sampling reaches
          float best = v->cost[k];
          int from = v->from[k];
          for(int d = 0; d < 2; d++)
          {
            const int nx = d ? x : x + back, ny = d ? y + back : y;
            if(nx < x0 || ny < y0 || nx >= x1 || ny >= y1) continue;
            const int other = v->from[(size_t)ny * w + nx];
            if(other < 0) continue;
            const int sx = other % w + x - nx, sy = other / w + y - ny;
            if(sx < 0 || sy < 0 || sx >= w || sy >= h || !v->source[(size_t)sy * w + sx] || sy * w + sx == from)
              continue;
            const float limit = follow ? best * 1.3f + 2e-5f : best;
            const float cost = _patch_cost(v, x, y, sx, sy, limit);
            if(cost < limit)
            {
              best = cost;
              from = sy * w + sx;
              if(follow) break;
            }
          }
          if(!follow)
          {
            if(from < 0)
            {
              from = list[_random(&seed) % sources];
              best = _patch_cost(v, x, y, from % w, from / w, INFINITY);
            }
            for(int reach = MAX(w, h); reach > 1; reach /= 2)
            {
              const int sx = from % w + (int)(_random(&seed) % (2 * reach + 1)) - reach;
              const int sy = from / w + (int)(_random(&seed) % (2 * reach + 1)) - reach;
              if(sx < 0 || sy < 0 || sx >= w || sy >= h || !v->source[(size_t)sy * w + sx]) continue;
              const float cost = _patch_cost(v, x, y, sx, sy, best);
              if(cost < best)
              {
                best = cost;
                from = sy * w + sx;
              }
            }
          }
          v->cost[k] = best;
          v->from[k] = from;
        }
    }
    for(size_t k = 0; k < n; k++)
      if(v->from[k] >= 0) v->trust[k] = 1.0f - _smoothstep(RF_MATCH_GOOD, RF_MATCH_BAD, v->cost[k]);
  }
  g_free(away);
  g_free(list);
}

// the filled pixel (x, y) of the photo, coded
static void _compose(const _window_t *v, const removal_photo_t *photo, const removal_grid_t *grid,
                     const int x, const int y, float out[3])
{
  const float gx = (x + 0.5f - grid->ox) * grid->sx - 0.5f - v->x;
  const float gy = (y + 0.5f - grid->oy) * grid->sy - 0.5f - v->y;
  _sample(v->image, v->w, v->h, 3, gx, gy, out);

  // the four grid pixels around it may have their detail from different places
  const int left = (int)floorf(gx), top = (int)floorf(gy);
  int shift_x[4], shift_y[4], places = 0;
  float weight[4], trust[4], lack[4];
  for(int i = 0; i < 4; i++)
  {
    const int u = left + (i & 1), t = top + (i >> 1);
    const float part = (i & 1 ? gx - left : 1.0f - (gx - left)) * (i >> 1 ? gy - top : 1.0f - (gy - top));
    if(u < 0 || t < 0 || u >= v->w || t >= v->h || part <= 0.0f) continue;
    const size_t k = (size_t)t * v->w + u;
    const int from = v->from[k];
    if(from < 0) continue;
    const int px = (int)lroundf((from % v->w - u) / (grid->sx * photo->period)) * photo->period;
    const int py = (int)lroundf((from / v->w - t) / (grid->sy * photo->period)) * photo->period;
    // the detail the grid could hold but the fill does not
    const float has = v->fill_energy[k], own = v->energy[from], should = MIN(own, v->energy[k]);
    const float more = own > 1e-5f ? sqrtf(MAX(0.0f, should * should - has * has)) / own : 0.0f;
    int p = 0;
    while(p < places && (shift_x[p] != px || shift_y[p] != py)) p++;
    if(p == places)
    {
      shift_x[p] = px;
      shift_y[p] = py;
      weight[p] = trust[p] = lack[p] = 0.0f;
      places++;
    }
    weight[p] += part;
    // from a busier place, only as much as belongs here
    trust[p] += part * v->trust[k] * (own > 1e-5f ? should / own : 1.0f);
    lack[p] += part * v->trust[k] * more;
  }

  float detail[3] = { 0.0f }, power = 0.0f;
  for(int p = 0; p < places; p++)
  {
    const int sx = x + shift_x[p], sy = y + shift_y[p];
    if(sx < photo->x0 || sy < photo->y0 || sx >= photo->x1 || sy >= photo->y1
       || photo->mask[(size_t)sy * photo->w + sx]) continue;
    float own[3], coarse[3], band[3];
    photo->read(photo->data, sx, sy, own);
    _encode(photo, v->gain, own, own);
    const float cx = gx + shift_x[p] * grid->sx, cy = gy + shift_y[p] * grid->sy;
    _sample(v->photo, v->w, v->h, 3, cx, cy, coarse);
    _sample(v->band, v->w, v->h, 3, cx, cy, band);
    for(int c = 0; c < 3; c++) detail[c] += trust[p] * (own[c] - coarse[c]) + lack[p] * band[c];
    power += weight[p] * weight[p];
  }
  // unrelated details average out: keep their strength
  if(power > 0.0f)
    for(int c = 0; c < 3; c++) out[c] += detail[c] / sqrtf(power);
}

removal_texture_result_t removal_texture(const removal_photo_t *photo, const removal_grid_t *grid,
                                         const int x0, const int y0, const int x1, const int y1,
                                         removal_put_fn put, void *put_data,
                                         removal_stop_fn stop, void *stop_data)
{
  // the grid pixels that lie on the photo
  const int left = CLAMP((int)ceilf((photo->x0 - grid->ox) * grid->sx), 0, grid->w - 1);
  const int top = CLAMP((int)ceilf((photo->y0 - grid->oy) * grid->sy), 0, grid->h - 1);
  const int right = CLAMP((int)floorf((photo->x1 - grid->ox) * grid->sx), left + 1, grid->w);
  const int bottom = CLAMP((int)floorf((photo->y1 - grid->oy) * grid->sy), top + 1, grid->h);
#define AT_X(x) CLAMP((int)(((x) + 0.5f - grid->ox) * grid->sx), left, right - 1)
#define AT_Y(y) CLAMP((int)(((y) + 0.5f - grid->oy) * grid->sy), top, bottom - 1)
  const int fx0 = AT_X(x0), fy0 = AT_Y(y0), fx1 = AT_X(x1 - 1) + 1, fy1 = AT_Y(y1 - 1) + 1;

  for(int by = fy0; by < fy1; by += RF_BLOCK)
    for(int bx = fx0; bx < fx1; bx += RF_BLOCK)
    {
      const int ex = MIN(bx + RF_BLOCK, fx1), ey = MIN(by + RF_BLOCK, fy1);
      // the photo's pixels in this block: their range, tested again below
      const int nx0 = MAX(x0, (int)floorf(bx / grid->sx + grid->ox) - 2);
      const int ny0 = MAX(y0, (int)floorf(by / grid->sy + grid->oy) - 2);
      const int nx1 = ex == fx1 ? x1 : MIN(x1, (int)ceilf(ex / grid->sx + grid->ox) + 2);
      const int ny1 = ey == fy1 ? y1 : MIN(y1, (int)ceilf(ey / grid->sy + grid->oy) + 2);
      gboolean any = FALSE;
      for(int y = ny0; y < ny1 && !any; y++)
        for(int x = nx0; x < nx1 && !any; x++) any = photo->mask[(size_t)y * photo->w + x] > 0;
      if(!any) continue;
      if(stop && stop(stop_data)) return REMOVAL_TEXTURE_STOPPED;

      _window_t v = { .x = MAX(left, bx - RF_MARGIN), .y = MAX(top, by - RF_MARGIN) };
      v.w = MIN(right, ex + RF_MARGIN) - v.x;
      v.h = MIN(bottom, ey + RF_MARGIN) - v.y;
      v.bx0 = bx - v.x, v.by0 = by - v.y, v.bx1 = ex - v.x, v.by1 = ey - v.y;
      if(!_window_fill(&v, photo, grid))
      {
        _window_free(&v);
        return REMOVAL_TEXTURE_MEMORY;
      }
      _match(&v);
      if(stop && stop(stop_data))
      {
        _window_free(&v);
        return REMOVAL_TEXTURE_STOPPED;
      }

      DT_OMP_FOR()
      for(int y = ny0; y < ny1; y++)
      {
        const int gy = AT_Y(y);
        if(gy < by || gy >= ey || y < photo->y0 || y >= photo->y1) continue;
        for(int x = nx0; x < nx1; x++)
        {
          if(!photo->mask[(size_t)y * photo->w + x] || x < photo->x0 || x >= photo->x1) continue;
          const int gx = AT_X(x);
          if(gx < bx || gx >= ex) continue;
          float rgb[3];
          _compose(&v, photo, grid, x, y, rgb);
          _decode(photo, v.gain, rgb, rgb);
          put(put_data, x, y, rgb);
        }
      }
      _window_free(&v);
    }
#undef AT_X
#undef AT_Y
  return REMOVAL_TEXTURE_OK;
}
