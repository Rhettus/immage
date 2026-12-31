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

// generative removals made in place: an edit rather than a copy of the photo.
// the airemove module (engine/airemove, Immage's own darktable plugin) puts
// saved raw samples over the photo's own, right after rawprepare. this file
// makes those samples, with lama_remove.c's fill, keeps them in the photo's
// .dtdata, and hands them to the module.
//
// the fill reads the raw, the camera's white balance and rawprepare's levels
// only, so it holds for whatever edit the photo gets later.
//
// `_lock` guards the read entries and is a leaf: nothing else is taken, and no
// file is read, while it is held. an entry is written under
// session_dtdata_lock (engine.h, rank 4), as the AI thread's masks are

#include "engine.h"
#include "airemove/airemove_patch.h"
#include "lama_baseline.h"

#define _OP "airemove"
#define _PRODUCER "lama"

// ---------------------------------------------------------------- the entries read

typedef struct _entry_t
{
  dt_airemove_patch_t pub;   // first, for the cast back
  char name[64];
  uint16_t *data;
  int refs;
} _entry_t;

// the last ones used first: the open photo's and those being exported. one
// that is held stays however many there are; of the others, _KEEP stay. an
// entry's name is the hash of its bytes, so one read for a photo serves its
// snapshots and copies too
#define _KEEP 4
static GMutex _lock;
static GList *_entries = NULL;
// what an export or print holds, by photo (removals_pin): lists of entries
static GHashTable *_pins = NULL;
// the last entry that could not be read, so that a frame does not look for it
// again until a sidecar changes (dt_dtdata_generation)
static char _missing[64];
static dt_imgid_t _missing_imgid = NO_IMGID;
static guint _missing_generation = 0;
// set on a thread whose pipes must see the photo with nothing removed
static GPrivate _off;

void removals_hide(const gboolean hide)
{
  g_private_set(&_off, GINT_TO_POINTER(hide));
}

gboolean removals_hidden(void)
{
  return GPOINTER_TO_INT(g_private_get(&_off));
}

// under _lock
static void _entries_trim(void)
{
  int n = 0;
  for(GList *l = _entries; l;)
  {
    GList *next = g_list_next(l);
    _entry_t *e = l->data;
    if(++n > _KEEP && !e->refs)
    {
      _entries = g_list_delete_link(_entries, l);
      g_free(e->data);
      g_free(e);
    }
    l = next;
  }
}

static const dt_airemove_patch_t *_entries_find(const dt_airemove_params_t *p)
{
  for(GList *l = _entries; l; l = g_list_next(l))
  {
    _entry_t *e = l->data;
    if(strcmp(e->name, p->entry) || e->pub.width != p->entry_width || e->pub.height != p->entry_height) continue;
    e->refs++;
    _entries = g_list_remove_link(_entries, l);
    _entries = g_list_concat(l, _entries);
    return &e->pub;
  }
  return NULL;
}

// how many sample channels (1 for raw mosaic, 3 for RGB) the boxes and entry
// height describe, or 0 if invalid
static int _channels_of(const dt_airemove_params_t *p)
{
  if(p->count < 1 || p->count > DT_AIREMOVE_MAX || p->entry_width < 1 || p->entry_height < 1) return 0;
  gint64 rows = 0;
  for(int k = 0; k < p->count; k++)
  {
    const int32_t *b = p->box + 4 * k;
    if(b[0] < 0 || b[1] < 0 || b[2] < 1 || b[3] < 1 || b[2] > p->entry_width || b[0] > G_MAXINT32 - b[2]
       || b[1] > G_MAXINT32 - b[3])
      return 0;
    rows += (gint64)b[3];
  }
  if(2 * rows == p->entry_height) return 1;
  if(4 * rows == p->entry_height) return 3;
  return 0;
}

const dt_airemove_patch_t *removals_acquire(const dt_imgid_t imgid, const dt_airemove_params_t *p)
{
  const int channels = _channels_of(p);
  if(g_private_get(&_off) || !channels) return NULL;
  const guint generation = dt_dtdata_generation();
  g_mutex_lock(&_lock);
  const dt_airemove_patch_t *known = _entries_find(p);
  if(known)
  {
    g_mutex_unlock(&_lock);
    return known;
  }
  const gboolean missing = _missing_imgid == imgid && _missing_generation == generation && !strcmp(_missing, p->entry);
  g_mutex_unlock(&_lock);
  if(missing) return NULL;

  dt_dtdata_ref_t ref = { .kind = DT_DTDATA_KIND_PATCH, .origin = DT_DTDATA_ORIGIN_AUTHORITATIVE,
                          .width = p->entry_width, .height = p->entry_height, .bpc = channels == 3 ? 8 : 16 };
  g_strlcpy(ref.entry, p->entry, sizeof(ref.entry));
  int w = 0, h = 0;
  // a photo on a drive that does not answer would hold the pipe
  char path[PATH_MAX] = { 0 };
  dt_dtdata_path(imgid, path, sizeof(path));
  const gboolean held = path[0] && drives_path_held(path);
  float *gray = held ? NULL : dt_dtdata_read_gray(imgid, &ref, &w, &h);
  const size_t n = (size_t)p->entry_width * p->entry_height;
  uint16_t *data = gray && w == p->entry_width && h == p->entry_height ? g_try_malloc(n * sizeof(uint16_t)) : NULL;
  if(data)
    for(size_t k = 0; k < n; k++) data[k] = (uint16_t)(CLIP(gray[k]) * 65535.0f + 0.5f);
  dt_free_align(gray);
  g_mutex_lock(&_lock);
  if(!data)
  {
    // short of memory or a held drive may pass, a missing entry stays so
    if(!w && !held)
    {
      g_strlcpy(_missing, p->entry, sizeof(_missing));
      _missing_imgid = imgid;
      _missing_generation = generation;
    }
    g_mutex_unlock(&_lock);
    fprintf(stderr, "[engine] the removals of image %d cannot be read: %s\n", imgid, p->entry);
    return NULL;
  }
  _entry_t *e = g_new0(_entry_t, 1);
  e->data = data;
  e->pub = (dt_airemove_patch_t){ .data = data, .width = w, .height = h, .channels = channels };
  g_strlcpy(e->name, p->entry, sizeof(e->name));
  e->refs = 1;
  _entries = g_list_prepend(_entries, e);
  _entries_trim();
  g_mutex_unlock(&_lock);
  return &e->pub;
}

void removals_release(const dt_airemove_patch_t *patch)
{
  _entry_t *e = (_entry_t *)patch;
  g_mutex_lock(&_lock);
  e->refs--;
  _entries_trim();
  g_mutex_unlock(&_lock);
}

// ---------------------------------------------------------------- rawprepare's levels

// the start of rawprepare's piece data at the pinned darktable, as
// lama_baseline.c (_lb_rawprepare_data_prefix_t) reads it: check both against
// darktable/src/iop/rawprepare.c when moving the pin
typedef struct
{
  int32_t left, top, right, bottom;
  float sub[4], div[4], rdiv[4];
} _rawprepare_t;

static const dt_dev_pixelpipe_iop_t *_piece(const dt_dev_pixelpipe_t *pipe, const char *op)
{
  for(const GList *l = pipe ? pipe->nodes : NULL; l; l = g_list_next(l))
  {
    const dt_dev_pixelpipe_iop_t *piece = l->data;
    if(piece->module && piece->data && !strcmp(piece->module->op, op)) return piece;
  }
  return NULL;
}

static gboolean _levels(const void *pipe, dt_airemove_levels_t *lv)
{
  const dt_dev_pixelpipe_iop_t *piece = _piece(pipe, "rawprepare");
  if(!piece || !piece->enabled) return FALSE;
  const _rawprepare_t *d = piece->data;
  memcpy(lv->sub, d->sub, sizeof(lv->sub));
  memcpy(lv->div, d->div, sizeof(lv->div));
  memcpy(lv->rdiv, d->rdiv, sizeof(lv->rdiv));
  lv->left = MAX(0, d->left);
  lv->top = MAX(0, d->top);
  return TRUE;
}

void removals_init(void)
{
  dt_iop_module_so_t *so = session_plugin_load(_OP);
  gpointer sym = NULL;
  if(!so || !g_module_symbol(so->module, "dt_airemove_hooks", &sym) || !sym) return;
  dt_airemove_hooks_t *hooks = sym;
  hooks->levels = _levels;
  hooks->release = removals_release;
  hooks->acquire = removals_acquire;
}

// ---------------------------------------------------------------- a photo's removals

// the removals a pipe renders with, or NULL
const dt_airemove_params_t *removals_of_pipe(const dt_dev_pixelpipe_t *pipe)
{
  const dt_dev_pixelpipe_iop_t *piece = _piece(pipe, _OP);
  return piece && piece->enabled ? piece->data : NULL;
}

static gboolean _take(const void *blob, const int size, dt_airemove_params_t *p)
{
  if(!blob || size != sizeof(*p)) return FALSE;
  memcpy(p, blob, sizeof(*p));
  p->entry[sizeof(p->entry) - 1] = 0;
  return p->count > 0 && p->entry[0];
}

// the open photo's as they are now, on the main loop
gboolean removals_of_open(dt_airemove_params_t *p)
{
  memset(p, 0, sizeof(*p));
  const dt_iop_module_t *m = _s.open ? dt_iop_get_module_by_op_priority(_s.dev.iop, _OP, 0) : NULL;
  if(m && m->enabled && _take(m->params, m->params_size, p)) return TRUE;
  memset(p, 0, sizeof(*p));
  return FALSE;
}

// those of a photo's saved edit
gboolean removals_of_image(const dt_imgid_t imgid, dt_airemove_params_t *p)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT op_params, enabled FROM main.history"
                              " WHERE imgid = ?1 AND operation = '" _OP "'"
                              "   AND num < (SELECT history_end FROM main.images WHERE id = ?1)"
                              " ORDER BY num DESC LIMIT 1", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  const gboolean ok = sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int(stmt, 1)
                      && _take(sqlite3_column_blob(stmt, 0), sqlite3_column_bytes(stmt, 0), p);
  sqlite3_finalize(stmt);
  if(!ok) memset(p, 0, sizeof(*p));
  return ok;
}

// an export or a print must not show what was removed because its saved
// pixels are gone: FALSE with *err then. else they are held, so every render
// up to removals_unpin() finds them
gboolean removals_pin(const dt_imgid_t imgid, char **err)
{
  dt_airemove_params_t p;
  if(!removals_of_image(imgid, &p)) return TRUE;
  const dt_airemove_patch_t *patch = removals_acquire(imgid, &p);
  if(!patch)
  {
    *err = g_strdup("removal_missing");
    return FALSE;
  }
  g_mutex_lock(&_lock);
  if(!_pins) _pins = g_hash_table_new(NULL, NULL);
  GList *held = g_hash_table_lookup(_pins, GINT_TO_POINTER(imgid));
  g_hash_table_insert(_pins, GINT_TO_POINTER(imgid), g_list_prepend(held, (gpointer)patch));
  g_mutex_unlock(&_lock);
  return TRUE;
}

void removals_unpin(const dt_imgid_t imgid)
{
  g_mutex_lock(&_lock);
  GList *held = _pins ? g_hash_table_lookup(_pins, GINT_TO_POINTER(imgid)) : NULL;
  const dt_airemove_patch_t *patch = held ? held->data : NULL;
  if(held && held->next) g_hash_table_insert(_pins, GINT_TO_POINTER(imgid), g_list_delete_link(held, held));
  else if(held)
  {
    g_list_free(held);
    g_hash_table_remove(_pins, GINT_TO_POINTER(imgid));
  }
  g_mutex_unlock(&_lock);
  if(patch) removals_release(patch);
}

// the removals over a photo's raw samples, `w` x `h` with the margins
gboolean removals_put(const dt_imgid_t imgid, const dt_airemove_params_t *p, float *raw, const int w, const int h)
{
  const dt_airemove_patch_t *patch = removals_acquire(imgid, p);
  if(!patch) return FALSE;
  if(patch->channels != 1)
  {
    removals_release(patch);
    return FALSE;
  }
  size_t row = 0;
  for(int k = 0; k < p->count; k++)
  {
    const int32_t *b = p->box + 4 * k;
    const uint16_t *const samples = patch->data + row * patch->width;
    const uint16_t *const mask = samples + (size_t)b[3] * patch->width;
    for(int y = 0; y < MIN(b[3], h - b[1]); y++)
      for(int x = 0; x < MIN(b[2], w - b[0]); x++)
        if(mask[(size_t)y * patch->width + x])
          raw[(size_t)(y + b[1]) * w + x + b[0]] = samples[(size_t)y * patch->width + x];
    row += 2 * (size_t)b[3];
  }
  removals_release(patch);
  return TRUE;
}

// ---------------------------------------------------------------- making and undoing one

typedef struct _removal_t
{
  int x, y, w, h;
  int channels;      // 1: raw uint16 samples; 3: RGB uint8 interleaved
  uint16_t *samples;
  uint8_t *rgb;
  uint8_t *mask;
  gboolean fill;   // to be filled again
} _removal_t;

static void _clear(gpointer data)
{
  _removal_t *r = data;
  g_free(r->samples);
  g_free(r->rgb);
  g_free(r->mask);
}

// bounding box of nonzero pixels in `mask`; FALSE when empty
static gboolean _mask_bounds(const uint8_t *mask, const int w, const int h, int *x0, int *y0, int *x1, int *y1)
{
  int a = w, b = h, c = 0, d = 0;
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
      if(mask[(size_t)y * w + x])
      {
        a = MIN(a, x);
        b = MIN(b, y);
        c = MAX(c, x + 1);
        d = MAX(d, y + 1);
      }
  if(c <= a) return FALSE;
  *x0 = a;
  *y0 = b;
  *x1 = c;
  *y1 = d;
  return TRUE;
}

// a removal's samples and mask out of whole-sensor buffers. FALSE when the
// mask is empty or memory is short
static gboolean _cut_raw(_removal_t *r, const uint16_t *raw, const uint8_t *mask, const int w, const int h)
{
  int x0, y0, x1, y1;
  if(!_mask_bounds(mask, w, h, &x0, &y0, &x1, &y1)) return FALSE;
  *r = (_removal_t){ .x = x0, .y = y0, .w = x1 - x0, .h = y1 - y0, .channels = 1 };
  r->samples = g_try_malloc((size_t)r->w * r->h * sizeof(uint16_t));
  r->mask = g_try_malloc((size_t)r->w * r->h);
  if(!r->samples || !r->mask)
  {
    _clear(r);
    return FALSE;
  }
  for(int y = 0; y < r->h; y++)
  {
    memcpy(r->samples + (size_t)y * r->w, raw + (size_t)(y + y0) * w + x0, r->w * sizeof(uint16_t));
    memcpy(r->mask + (size_t)y * r->w, mask + (size_t)(y + y0) * w + x0, r->w);
  }
  return TRUE;
}

// a removal's RGB pixels and mask out of a 4-channel uint8 JPEG baseline
static gboolean _cut_jpeg(_removal_t *r, const uint8_t *rgba, const uint8_t *mask, const int w, const int h)
{
  int x0, y0, x1, y1;
  if(!_mask_bounds(mask, w, h, &x0, &y0, &x1, &y1)) return FALSE;
  *r = (_removal_t){ .x = x0, .y = y0, .w = x1 - x0, .h = y1 - y0, .channels = 3 };
  r->rgb = g_try_malloc((size_t)r->w * r->h * 3);
  r->mask = g_try_malloc((size_t)r->w * r->h);
  if(!r->rgb || !r->mask)
  {
    _clear(r);
    return FALSE;
  }
  for(int y = 0; y < r->h; y++)
  {
    const uint8_t *src = rgba + ((size_t)(y + y0) * w + x0) * 4;
    uint8_t *dst = r->rgb + (size_t)y * r->w * 3;
    for(int x = 0; x < r->w; x++)
    {
      dst[3 * x] = src[4 * x];
      dst[3 * x + 1] = src[4 * x + 1];
      dst[3 * x + 2] = src[4 * x + 2];
    }
    memcpy(r->mask + (size_t)y * r->w, mask + (size_t)(y + y0) * w + x0, r->w);
  }
  return TRUE;
}

static GArray *_load(const dt_imgid_t imgid, const dt_airemove_params_t *p, char **err)
{
  GArray *list = g_array_new(FALSE, TRUE, sizeof(_removal_t));
  g_array_set_clear_func(list, _clear);
  if(!p->count) return list;
  const dt_airemove_patch_t *patch = removals_acquire(imgid, p);
  size_t row = 0;
  for(int k = 0; patch && k < p->count; k++)
  {
    const int32_t *b = p->box + 4 * k;
    _removal_t r = { .x = b[0], .y = b[1], .w = b[2], .h = b[3], .channels = patch->channels };
    r.mask = g_malloc((size_t)r.w * r.h);
    if(patch->channels == 3)
    {
      r.rgb = g_malloc((size_t)r.w * r.h * 3);
      for(int y = 0; y < r.h; y++)
      {
        const uint16_t *const rp = patch->data + (row + y) * patch->width;
        const uint16_t *const gp = rp + (size_t)r.h * patch->width;
        const uint16_t *const bp = gp + (size_t)r.h * patch->width;
        const uint16_t *const mp = bp + (size_t)r.h * patch->width;
        uint8_t *const dst = r.rgb + (size_t)y * r.w * 3;
        for(int x = 0; x < r.w; x++)
        {
          dst[3 * x] = (uint8_t)(rp[x] / 257);
          dst[3 * x + 1] = (uint8_t)(gp[x] / 257);
          dst[3 * x + 2] = (uint8_t)(bp[x] / 257);
          r.mask[(size_t)y * r.w + x] = (uint8_t)(mp[x] / 257);
        }
      }
      row += 4 * (size_t)r.h;
    }
    else
    {
      r.samples = g_malloc((size_t)r.w * r.h * sizeof(uint16_t));
      for(int y = 0; y < r.h; y++)
      {
        const uint16_t *const s = patch->data + (row + y) * patch->width;
        const uint16_t *const m = s + (size_t)r.h * patch->width;
        memcpy(r.samples + (size_t)y * r.w, s, r.w * sizeof(uint16_t));
        for(int x = 0; x < r.w; x++) r.mask[(size_t)y * r.w + x] = (uint8_t)(m[x] / 257);
      }
      row += 2 * (size_t)r.h;
    }
    g_array_append_val(list, r);
  }
  if(patch) removals_release(patch);
  else
  {
    g_array_unref(list);
    *err = g_strdup("removal_missing");
    return NULL;
  }
  return list;
}

static gboolean _overlap(const _removal_t *a, const _removal_t *b)
{
  const int x0 = MAX(a->x, b->x), x1 = MIN(a->x + a->w, b->x + b->w);
  const int y0 = MAX(a->y, b->y), y1 = MIN(a->y + a->h, b->y + b->h);
  for(int y = y0; y < y1; y++)
    for(int x = x0; x < x1; x++)
      if(a->mask[(size_t)(y - a->y) * a->w + x - a->x] && b->mask[(size_t)(y - b->y) * b->w + x - b->x])
        return TRUE;
  return FALSE;
}

// a removal onto the baseline: its saved samples, for the next to be filled
// from, or, with `fill`, the network's again under its mask
static gboolean _lay(lama_baseline_t *b, const dt_imgid_t snap, _removal_t *r, lama_baseline_progress_fn step,
                     void *data, char **err)
{
  const int w = lama_baseline_width(b), h = lama_baseline_height(b);
  const gboolean jpeg = lama_baseline_kind(b) == LAMA_BASELINE_KIND_JPEG_U8_4CH;
  if(r->x + r->w > w || r->y + r->h > h)
  {
    *err = g_strdup("a removal does not fit the photo");
    return FALSE;
  }
  if(!r->fill)
  {
    if(jpeg)
    {
      if(r->channels != 3 || !r->rgb)
      {
        *err = g_strdup("removal_missing");
        return FALSE;
      }
      uint8_t *rgba = g_try_malloc((size_t)w * h * 4);
      if(!rgba)
      {
        *err = g_strdup("out of memory for the image data");
        return FALSE;
      }
      memcpy(rgba, lama_baseline_native_pixels(b), (size_t)w * h * 4);
      for(int y = 0; y < r->h; y++)
        for(int x = 0; x < r->w; x++)
          if(r->mask[(size_t)y * r->w + x])
          {
            uint8_t *dst = rgba + ((size_t)(y + r->y) * w + x + r->x) * 4;
            const uint8_t *src = r->rgb + ((size_t)y * r->w + x) * 3;
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
          }
      const gboolean ok = lama_baseline_set_native(b, rgba);
      g_free(rgba);
      if(!ok) *err = g_strdup("out of memory for the image data");
      return ok;
    }
    if(r->channels != 1 || !r->samples)
    {
      *err = g_strdup("removal_missing");
      return FALSE;
    }
    uint16_t *raw = g_try_malloc((size_t)w * h * sizeof(uint16_t));
    if(!raw)
    {
      *err = g_strdup("out of memory for the sensor data");
      return FALSE;
    }
    memcpy(raw, lama_baseline_native_pixels(b), (size_t)w * h * sizeof(uint16_t));
    for(int y = 0; y < r->h; y++)
      for(int x = 0; x < r->w; x++)
        if(r->mask[(size_t)y * r->w + x])
          raw[(size_t)(y + r->y) * w + x + r->x] = r->samples[(size_t)y * r->w + x];
    const gboolean ok = lama_baseline_set_native(b, raw);
    g_free(raw);
    if(!ok) *err = g_strdup("out of memory for the sensor data");
    return ok;
  }
  uint8_t *mask = g_try_malloc0((size_t)w * h);
  if(!mask)
  {
    *err = g_strdup("out of memory for a removal's mask");
    return FALSE;
  }
  for(int y = 0; y < r->h; y++)
    memcpy(mask + (size_t)(y + r->y) * w + r->x, r->mask + (size_t)y * r->w, r->w);
  double ms = 0.0;
  _removal_t made = { 0 };
  gboolean ok = lama_remove_fill_native(b, snap, mask, 0, FALSE, step, data, &ms, NULL, err);
  if(ok)
  {
    const gboolean cut_ok = jpeg
      ? _cut_jpeg(&made, lama_baseline_native_pixels(b), mask, w, h)
      : _cut_raw(&made, lama_baseline_native_pixels(b), mask, w, h);
    if(!(ok = cut_ok && lama_baseline_set_native(b, lama_baseline_native_pixels(b))))
      *err = g_strdup("out of memory for a removal");
  }
  g_free(mask);
  if(!ok)
  {
    _clear(&made);
    return FALSE;
  }
  _clear(r);
  *r = made;
  return TRUE;
}

// the list as one entry of `imgid`'s .dtdata, and the params that name it
static gboolean _store(const dt_imgid_t imgid, const GArray *list, const int channels,
                       dt_airemove_params_t *p, char **err)
{
  memset(p, 0, sizeof(*p));
  if(!list->len) return TRUE;
  const int planes = channels == 3 ? 4 : 2;
  int width = 0;
  gint64 height = 0;
  for(guint k = 0; k < list->len; k++)
  {
    const _removal_t *r = &g_array_index(list, _removal_t, k);
    width = MAX(width, r->w);
    height += (gint64)planes * r->h;
  }
  float *gray = height < G_MAXINT32 ? dt_alloc_align_float((size_t)width * height) : NULL;
  if(!gray)
  {
    *err = g_strdup("out of memory for the removals");
    return FALSE;
  }
  memset(gray, 0, (size_t)width * height * sizeof(float));
  size_t row = 0;
  for(guint k = 0; k < list->len; k++)
  {
    const _removal_t *r = &g_array_index(list, _removal_t, k);
    if(channels == 3)
    {
      for(int y = 0; y < r->h; y++)
        for(int x = 0; x < r->w; x++)
        {
          const size_t idx = (size_t)y * r->w + x;
          gray[(row + y) * width + x] = r->rgb[3 * idx] / 255.0f;
          gray[(row + r->h + y) * width + x] = r->rgb[3 * idx + 1] / 255.0f;
          gray[(row + 2 * (size_t)r->h + y) * width + x] = r->rgb[3 * idx + 2] / 255.0f;
          gray[(row + 3 * (size_t)r->h + y) * width + x] = r->mask[idx] / 255.0f;
        }
    }
    else
    {
      for(int y = 0; y < r->h; y++)
        for(int x = 0; x < r->w; x++)
        {
          gray[(row + y) * width + x] = r->samples[(size_t)y * r->w + x] / 65535.0f;
          gray[(row + r->h + y) * width + x] = r->mask[(size_t)y * r->w + x] / 255.0f;
        }
    }
    row += (size_t)planes * r->h;
    p->box[4 * k] = r->x;
    p->box[4 * k + 1] = r->y;
    p->box[4 * k + 2] = r->w;
    p->box[4 * k + 3] = r->h;
  }
  char path[PATH_MAX] = { 0 };
  dt_dtdata_path(imgid, path, sizeof(path));
  if(path[0] && drives_path_held(path))
  {
    dt_free_align(gray);
    *err = g_strdup("the photo's drive is not answering");
    return FALSE;
  }
  dt_dtdata_ref_t ref = { { 0 } };
  // not while a save compresses the history and sweeps the file (session.c)
  eng_lock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  const gboolean ok = path[0]
    && dt_dtdata_file_write_gray(path, DT_DTDATA_KIND_PATCH, DT_DTDATA_ORIGIN_AUTHORITATIVE, _PRODUCER, gray, width,
                                 (int)height, channels == 3 ? 8 : 16, &ref);
  eng_unlock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  dt_free_align(gray);
  if(!ok)
  {
    *err = g_strdup_printf("cannot write %s", path);
    return FALSE;
  }
  g_strlcpy(p->entry, ref.entry, sizeof(p->entry));
  p->entry_width = width;
  p->entry_height = (int)height;
  p->count = list->len;
  return TRUE;
}

static int _step(int done, int total, void *data)
{
  engine_background_yield();
  return export_merge_is_canceled(*(const gint64 *)data);
}

// remove_inplace, on the export thread (export.c sets imgid to the job's
// snapshot, source_imgid to the photo): `mask` adds a removal, as lama_remove
// takes it, `undo` takes out the one of that number. replies the module's
// state for the page to put on the open photo, and `was`, the params it
// started from. the photo's history is not touched here; an entry no history
// comes to name goes at the next sweep
gboolean removals_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t snap = json_object_get_int_member_with_default(req, "imgid", 0);
  const dt_imgid_t source = json_object_get_int_member_with_default(req, "source_imgid", 0);
  gint64 job = json_object_get_int_member_with_default(req, "job", 0);
  JsonNode *node = json_object_get_member(req, "undo");
  const gint64 undo = node && !JSON_NODE_HOLDS_NULL(node) ? json_node_get_int(node) : -1;
  if(!dt_iop_get_module_so(_OP))
  {
    *err = g_strdup("the AI removal module did not load");
    return FALSE;
  }
  dt_airemove_params_t was, now;
  const gboolean had = removals_of_image(snap, &was);
  if(undo >= was.count || (undo < 0 && was.count >= DT_AIREMOVE_MAX))
  {
    *err = g_strdup(undo < 0 ? "removal_limit" : "removal_gone");
    return FALSE;
  }
  lama_baseline_t *base = NULL;
  uint8_t *mask = NULL;
  gboolean ok = FALSE;
  GArray *list = _load(snap, &was, err);
  if(!list) return FALSE;

  const lama_baseline_result_t opened = lama_baseline_open(snap, &base, err);
  const lama_baseline_kind_t kind = opened == LAMA_BASELINE_OK ? lama_baseline_kind(base) : LAMA_BASELINE_KIND_RAW_CFA_U16;
  const gboolean supported = opened == LAMA_BASELINE_OK
    && (kind == LAMA_BASELINE_KIND_RAW_CFA_U16 || kind == LAMA_BASELINE_KIND_JPEG_U8_4CH);
  if(!supported)
  {
    if(opened == LAMA_BASELINE_OK || opened == LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR
       || opened == LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE
       || opened == LAMA_BASELINE_ERR_COLOR_UNSUPPORTED)
    {
      g_free(*err);
      *err = g_strdup("unsupported: only Bayer, X-Trans raw and RGB JPEG photos take a removal in place");
    }
    goto done;
  }
  const int channels = kind == LAMA_BASELINE_KIND_JPEG_U8_4CH ? 3 : 1;
  if(undo >= 0)
  {
    // those joined to it through overlaps are filled again: a later one was
    // filled from it, and an earlier one lost samples to it (enhance.c)
    g_array_index(list, _removal_t, undo).fill = TRUE;
    for(gboolean grown = TRUE; grown;)
    {
      grown = FALSE;
      for(guint i = 0; i < list->len; i++)
        for(guint k = 0; k < list->len && !g_array_index(list, _removal_t, i).fill; k++)
          if(g_array_index(list, _removal_t, k).fill
             && _overlap(&g_array_index(list, _removal_t, i), &g_array_index(list, _removal_t, k)))
            g_array_index(list, _removal_t, i).fill = grown = TRUE;
    }
    g_array_remove_index(list, undo);
  }
  for(guint i = 0; i < list->len; i++)
    if(!_lay(base, snap, &g_array_index(list, _removal_t, i), _step, &job, err)) goto done;
  if(undo < 0)
  {
    double ms = 0.0;
    if(!lama_remove_fill(req, base, snap, 0, FALSE, _step, &job, &mask, &ms, NULL, err)) goto done;
    _removal_t r = { 0 };
    const gboolean cut_ok = channels == 3
      ? _cut_jpeg(&r, lama_baseline_native_pixels(base), mask, lama_baseline_width(base), lama_baseline_height(base))
      : _cut_raw(&r, lama_baseline_native_pixels(base), mask, lama_baseline_width(base), lama_baseline_height(base));
    if(!cut_ok)
    {
      *err = g_strdup("the mask covers nothing to remove");
      goto done;
    }
    g_array_append_val(list, r);
  }
  if(export_merge_is_canceled(job))
  {
    *err = g_strdup("stopped");
    goto done;
  }
  if(!_store(source, list, channels, &now, err)) goto done;

  gchar *text = had ? g_base64_encode((const guchar *)&was, sizeof(was)) : g_strdup("");
  engine_add_string(b, "was", text);
  g_free(text);
  json_builder_set_member_name(b, "state");
  json_builder_begin_object(b);
  engine_add_bool(b, "enabled", now.count > 0);
  text = g_base64_encode((const guchar *)&now, sizeof(now));
  engine_add_string(b, "params", text);
  g_free(text);
  json_builder_set_member_name(b, "blend");
  json_builder_add_null_value(b);
  json_builder_end_object(b);
  engine_add_int(b, "count", now.count);
  ok = TRUE;

done:
  g_free(mask);
  lama_baseline_close(base);
  g_array_unref(list);
  return ok;
}

// removal_masks, on a thumbnail thread: each removal's box and mask, of the
// `params` the page holds
gboolean removals_masks_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  const char *text = json_object_get_string_member_with_default(req, "params", "");
  gsize size = 0;
  guchar *blob = text && text[0] ? g_base64_decode(text, &size) : NULL;
  dt_airemove_params_t p = { 0 };
  const gboolean any = _take(blob, (int)size, &p);
  g_free(blob);
  GArray *list = NULL;
  if(any && !(list = _load(imgid, &p, err))) return FALSE;
  json_builder_set_member_name(b, "removals");
  json_builder_begin_array(b);
  for(guint k = 0; list && k < list->len; k++)
  {
    const _removal_t *r = &g_array_index(list, _removal_t, k);
    const int box[4] = { r->x, r->y, r->w, r->h };
    gchar *png = enhance_mask_png(r->mask, r->w, 0, 0, r->w, r->h);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "box");
    json_builder_begin_array(b);
    for(int i = 0; i < 4; i++) json_builder_add_int_value(b, box[i]);
    json_builder_end_array(b);
    engine_add_string(b, "mask", png ? png : "");
    json_builder_end_object(b);
    g_free(png);
  }
  json_builder_end_array(b);
  if(list) g_array_unref(list);
  return TRUE;
}
