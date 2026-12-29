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

// the shared DNG of AI denoise and generative removal (recipe.h): one DNG a
// Bayer or X-Trans raw, made or added to on the export thread. pixels go in a fixed
// order, base CFA, then denoise, then removals. adding a removal patches the
// DNG's own CFA, so it needs no base and leaves every sample outside the
// mask as it was. undoing a removal or changing the denoise rebuilds from the
// base, found beside the DNG
//
// errors the page acts on start with one of these codes:
//   enhance_last_step       nothing would be left; the DNG is never removed
//   enhance_base_missing    the base file, named after the code, is not there
//   enhance_base_changed    it is, with other bytes
//   enhance_recipe_changed  the job would run the denoise model unclaimed
//   enhance_no_dng          the photo has no shared DNG to undo in
//   enhance_no_removal      the DNG has no removal of that id
//   enhance_no_denoise      there is no denoise to turn off

#include "engine.h"
#include "recipe.h"
#include "imageio/imageio_dng.h"

#include <tiffio.h>
#include <zlib.h>

#define _SUFFIX "-enhanced"
#define _DENOISE_MODEL "rawdenoise-nind"
#define _REMOVE_MODEL "lama"
// names after <stem>-enhanced.dng that are looked at for the shared DNG
#define _NUMBERED 99
#define _PHOTOMETRIC_CFA 32803

typedef struct _progress_t
{
  FILE *out;
  gint64 tag, job, request;
  // set once the DNG is in place: Stop is ignored from then on
  gboolean published;
} _progress_t;

// FALSE once stopped, which only happens before publishing
static gboolean _report(const _progress_t *pr, const char *stage, const int done, const int total,
                        const gboolean last, const char *path, const dt_imgid_t imgid)
{
  if(!pr->published && export_merge_is_canceled(pr->job)) return FALSE;
  if(!pr->out) return TRUE;
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  engine_add_int(b, "tag", pr->tag);
  json_builder_set_member_name(b, "progress");
  json_builder_add_boolean_value(b, TRUE);
  engine_add_int(b, "done", done);
  engine_add_int(b, "total", total);
  engine_add_string(b, "stage", stage);
  json_builder_set_member_name(b, "last");
  json_builder_add_boolean_value(b, last);
  if(pr->request) engine_add_int(b, "request", pr->request);
  if(path) engine_add_string(b, "path", path);
  if(dt_is_valid_imgid(imgid)) engine_add_int(b, "imgid", imgid);
  json_builder_end_object(b);
  engine_reply(pr->out, b);
  g_object_unref(b);
  return TRUE;
}

static int _tile_progress(int done, int total, void *data)
{
  engine_background_yield();
  return _report(data, "inference", done, total, FALSE, NULL, NO_IMGID) ? 0 : 1;
}

// ------------------------------------------------------------- the target

static gboolean _is_dng(const char *path)
{
  const char *dot = strrchr(path, '.');
  return dot && !g_ascii_strcasecmp(dot, ".dng");
}

static gboolean _exists(const char *path)
{
  GStatBuf st;
  return !g_lstat(path, &st);
}

static gboolean _readable(const char *path)
{
  FILE *f = g_fopen(path, "rb");
  const gboolean ok = f && (fgetc(f) != EOF || !ferror(f));
  if(f) fclose(f);
  return ok;
}

static gchar *_sha256_file(const char *path, const gint64 job, gint64 *size, char **err)
{
  FILE *f = g_fopen(path, "rb");
  if(!f)
  {
    *err = g_strdup_printf("cannot read %s: %s", path, g_strerror(errno));
    return NULL;
  }
  GChecksum *sum = g_checksum_new(G_CHECKSUM_SHA256);
  guchar buf[64 * 1024];
  gint64 total = 0;
  size_t n;
  gboolean stopped = FALSE;
  while(!stopped && (n = fread(buf, 1, sizeof(buf), f)) > 0)
  {
    g_checksum_update(sum, buf, n);
    total += n;
    stopped = export_merge_is_canceled(job);
  }
  const gboolean failed = ferror(f) != 0;
  fclose(f);
  gchar *hex = stopped || failed ? NULL : g_strdup(g_checksum_get_string(sum));
  g_checksum_free(sum);
  if(stopped) *err = g_strdup("stopped");
  else if(failed) *err = g_strdup_printf("cannot read %s", path);
  if(size) *size = total;
  return hex;
}

// where `source`'s shared DNG is: `source` itself when it holds a recipe,
// else the one beside it whose recipe names these very bytes as its base.
// *target stays NULL when there is none yet. a recipe this version cannot
// read is never rewritten, and a file that may be this raw's shared DNG is
// not passed over for a second one
static gboolean _resolve(const char *source, const gint64 job, gchar **target, JsonObject **recipe,
                         char **err)
{
  *target = NULL;
  *recipe = NULL;
  char *why = NULL;
  if(_is_dng(source))
  {
    const recipe_status_t status = recipe_read(source, recipe, &why);
    if(status == RECIPE_OK)
    {
      *target = g_strdup(source);
      return TRUE;
    }
    if(status != RECIPE_NONE)
    {
      *err = g_strdup_printf("%s: %s", source, why);
      g_free(why);
      return FALSE;
    }
    g_clear_pointer(&why, g_free);
  }

  const char *dot = strrchr(source, '.');
  const char *slash = strrchr(source, G_DIR_SEPARATOR);
  const int stem = dot && (!slash || dot > slash) ? (int)(dot - source) : (int)strlen(source);
  GStatBuf st;
  if(g_stat(source, &st))
  {
    *err = g_strdup_printf("cannot read %s: %s", source, g_strerror(errno));
    return FALSE;
  }
  gchar *sha = NULL;
  gboolean ok = TRUE;
  for(int n = 0; ok && !*target && n <= _NUMBERED; n++)
  {
    gchar *path = n ? g_strdup_printf("%.*s" _SUFFIX "_%d.dng", stem, source, n)
                    : g_strdup_printf("%.*s" _SUFFIX ".dng", stem, source);
    JsonObject *found = NULL;
    const recipe_status_t status = _exists(path) ? recipe_read(path, &found, &why) : RECIPE_NONE;
    // a file exiv2 does not know is unrelated; one that cannot be read now,
    // as on a drive that dropped out, may still be the DNG looked for
    if(status == RECIPE_NEWER || status == RECIPE_MALFORMED || status == RECIPE_TOO_LARGE
       || (status == RECIPE_IO_ERROR && !_readable(path)))
    {
      *err = g_strdup_printf("%s: %s", path, why);
      ok = FALSE;
    }
    else if(status == RECIPE_OK)
    {
      JsonObject *base = json_object_get_object_member(found, "base");
      if(json_object_get_int_member(base, "size") == (gint64)st.st_size)
      {
        if(!sha) sha = _sha256_file(source, job, NULL, err);
        if(!sha)
          ok = FALSE;
        else if(!strcmp(sha, json_object_get_string_member(base, "sha256")))
        {
          *target = g_strdup(path);
          *recipe = json_object_ref(found);
        }
      }
    }
    if(found) json_object_unref(found);
    g_clear_pointer(&why, g_free);
    g_free(path);
  }
  g_free(sha);
  return ok;
}

static gboolean _source_path(const dt_imgid_t imgid, gchar **path, char **err)
{
  char full[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  if(dt_is_valid_imgid(imgid) && dt_image_exists(imgid))
    dt_image_full_path(imgid, full, sizeof(full), &from_cache);
  if(!full[0])
  {
    *err = g_strdup("cannot resolve source image path");
    return FALSE;
  }
  *path = g_strdup(full);
  return TRUE;
}

// ------------------------------------------------------------- the change

// what a job does besides adding a removal. setting or removing the denoise
// and undoing a removal rebuild the DNG from its base
typedef struct _change_t
{
  gboolean set, off, removal;
  double strength, detail;
  const char *undo; // a removal's id
} _change_t;

static gboolean _rebuilds(const _change_t *c)
{
  return c->set || c->off || c->undo;
}

// whether `change` can be made to `recipe` (NULL when there is no shared DNG
// yet), the undone removal's place or -1, and whether it runs the denoise model
static gboolean _check_change(JsonObject *recipe, const _change_t *c, int *undone, gboolean *denoises,
                              char **err)
{
  *undone = -1;
  *denoises = c->set;
  if((c->undo && (c->set || c->off || c->removal)) || (c->set && c->off))
  {
    *err = g_strdup("an undo or turning denoise off cannot be combined with this change");
    return FALSE;
  }
  if(!recipe)
  {
    if(c->undo || c->off) *err = g_strdup("enhance_no_dng: this photo has no enhanced DNG");
    return !*err;
  }
  const gboolean denoised = !JSON_NODE_HOLDS_NULL(json_object_get_member(recipe, "denoise"));
  JsonArray *removals = json_object_get_array_member(recipe, "removals");
  const int count = json_array_get_length(removals);
  if(c->undo)
  {
    for(int i = 0; i < count && *undone < 0; i++)
      if(!strcmp(json_object_get_string_member(json_array_get_object_element(removals, i), "id"), c->undo))
        *undone = i;
    if(*undone < 0)
    {
      *err = g_strdup_printf("enhance_no_removal: %s is not in this DNG", c->undo);
      return FALSE;
    }
    *denoises = denoised;
  }
  if(c->off && !denoised)
  {
    *err = g_strdup("enhance_no_denoise: this DNG is not denoised");
    return FALSE;
  }
  if((c->off && !count && !c->removal) || (c->undo && count == 1 && !denoised))
  {
    *err = g_strdup("enhance_last_step: nothing would be left of this enhanced DNG");
    return FALSE;
  }
  return TRUE;
}

// request: imgid, job, and what the job is to do: denoise, denoise_off,
// removal (booleans), undo (a removal's id). reply: update, claim (the job
// will run the denoise model), and target when the shared DNG is already
// there. asked before anything is reserved or claimed
gboolean enhance_check_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  const _change_t change = {
    .set = json_object_get_boolean_member_with_default(req, "denoise", FALSE),
    .off = json_object_get_boolean_member_with_default(req, "denoise_off", FALSE),
    .removal = json_object_get_boolean_member_with_default(req, "removal", FALSE),
    .undo = json_object_get_string_member_with_default(req, "undo", NULL),
  };
  gchar *source = NULL, *target = NULL;
  JsonObject *recipe = NULL;
  if(!_source_path(imgid, &source, err)) return FALSE;
  const dt_image_t *img = dt_image_cache_get(imgid, 'r');
  const gboolean raw = img && dt_image_is_raw(img);
  if(img) dt_image_cache_read_release(img);
  gboolean ok = FALSE, denoises = FALSE;
  int undone = -1;
  // a DNG gets its raw flag only when it is first decoded, so one passes here:
  // the job decodes it and refuses what has no Bayer or X-Trans mosaic
  if(!raw && !_is_dng(source))
    *err = g_strdup("enhance_unsupported: only Bayer and X-Trans raw photos have an enhanced DNG");
  else if(_resolve(source, json_object_get_int_member_with_default(req, "job", 0), &target, &recipe, err)
          && _check_change(recipe, &change, &undone, &denoises, err))
  {
    json_builder_set_member_name(b, "update");
    json_builder_add_boolean_value(b, target != NULL);
    json_builder_set_member_name(b, "claim");
    json_builder_add_boolean_value(b, denoises);
    if(target) engine_add_string(b, "target", target);
    ok = TRUE;
  }
  if(recipe) json_object_unref(recipe);
  g_free(target);
  g_free(source);
  return ok;
}

// ------------------------------------------------------------- the base

// the length of `name` without its extension
static int _stem_length(const char *name)
{
  const char *dot = strrchr(name, '.');
  return dot && dot != name ? (int)(dot - name) : (int)strlen(name);
}

// the file beside `target` that its recipe was made from: the recorded name,
// else, after the two were renamed together, the DNG's own name with and
// without its -enhanced suffix. with `hash`, *path is set only for the
// recorded bytes; without, a matching size will do
static gboolean _find_base(const char *target, JsonObject *recipe, const gboolean hash, const gint64 job,
                           gchar **path, char **err)
{
  *path = NULL;
  JsonObject *base = json_object_get_object_member(recipe, "base");
  const char *name = json_object_get_string_member(base, "name");
  const gint64 size = json_object_get_int_member(base, "size");
  const char *sha256 = json_object_get_string_member(base, "sha256");
  gchar *dir = g_path_get_dirname(target), *file = g_path_get_basename(target);
  gchar *plain = g_path_get_basename(name);
  // the recorded name is a file name, never a way out of the folder
  const gboolean named = !strcmp(plain, name) && strcmp(name, ".") && strcmp(name, "..");
  const int stem = _stem_length(file);
  int cut = stem;
  while(cut > 0 && g_ascii_isdigit(file[cut - 1])) cut--;
  cut = cut > 0 && cut < stem && file[cut - 1] == '_' ? cut - 1 : stem;
  const int suffix = strlen(_SUFFIX);
  if(cut > suffix && !strncmp(file + cut - suffix, _SUFFIX, suffix)) cut -= suffix;
  else cut = stem;
  const char *ext = name + _stem_length(name);
  gchar *names[] = { named ? g_strdup(name) : NULL, g_strdup_printf("%.*s%s", cut, file, ext),
                     g_strdup_printf("%.*s%s", stem, file, ext) };
  gboolean changed = FALSE, failed = FALSE;
  for(size_t i = 0; i < G_N_ELEMENTS(names) && !*path && !failed; i++)
  {
    if(!names[i] || !strcmp(names[i], file)) continue;
    gchar *candidate = g_build_filename(dir, names[i], NULL);
    GStatBuf st;
    if(!g_stat(candidate, &st) && S_ISREG(st.st_mode))
    {
      // only the recorded name is evidence that the base itself changed
      if((gint64)st.st_size != size)
        changed |= i == 0;
      else if(!hash)
        *path = g_strdup(candidate);
      else
      {
        gchar *sha = _sha256_file(candidate, job, NULL, err);
        if(!sha)
          failed = TRUE;
        else if(!strcmp(sha, sha256))
          *path = g_strdup(candidate);
        else
          changed |= i == 0;
        g_free(sha);
      }
    }
    g_free(candidate);
  }
  if(!*path && !failed)
    *err = g_strdup_printf("%s: %s", changed ? "enhance_base_changed" : "enhance_base_missing", name);
  for(size_t i = 0; i < G_N_ELEMENTS(names); i++) g_free(names[i]);
  g_free(plain);
  g_free(file);
  g_free(dir);
  return *path != NULL;
}

// the detail recovery of a recipe's denoise: a DNG made before there was one,
// or with none, does not name it
static double _detail_of(JsonObject *denoise)
{
  return CLAMP(json_object_get_double_member_with_default(denoise, "detail", 0.0), 0.0, 1.0);
}

static void _set_denoise(JsonObject *recipe, const double strength, const double detail)
{
  JsonObject *d = json_object_new();
  json_object_set_string_member(d, "model", _DENOISE_MODEL);
  json_object_set_double_member(d, "strength", strength);
  if(detail > 0.0) json_object_set_double_member(d, "detail", detail);
  json_object_set_object_member(recipe, "denoise", d);
}

// request: path, a photo. reply: shared, FALSE for a file without a recipe,
// else denoise (the strength or null), detail (0-1), removals (id, box, mask) and
// base_available (a file of the base's name and size is there; a job checks
// its bytes). it reads that file and its folder, nothing of the library, so it
// runs on a thumbnail thread
gboolean enhance_recipe_run(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *path = json_object_get_string_member_with_default(req, "path", NULL);
  if(!path)
  {
    *err = g_strdup("enhance_recipe needs a path");
    return FALSE;
  }
  JsonObject *recipe = NULL;
  char *why = NULL;
  const recipe_status_t status = _is_dng(path) ? recipe_read(path, &recipe, &why) : RECIPE_NONE;
  if(status != RECIPE_OK && status != RECIPE_NONE)
  {
    *err = g_strdup_printf("%s: %s", path, why);
    g_free(why);
    return FALSE;
  }
  g_free(why);
  json_builder_set_member_name(b, "shared");
  json_builder_add_boolean_value(b, recipe != NULL);
  if(!recipe) return TRUE;
  JsonNode *denoise = json_object_get_member(recipe, "denoise");
  json_builder_set_member_name(b, "denoise");
  if(JSON_NODE_HOLDS_NULL(denoise))
    json_builder_add_null_value(b);
  else
    json_builder_add_double_value(b, json_object_get_double_member(json_node_get_object(denoise), "strength"));
  json_builder_set_member_name(b, "detail");
  json_builder_add_double_value(b, JSON_NODE_HOLDS_NULL(denoise) ? 0.0 : _detail_of(json_node_get_object(denoise)));
  json_builder_set_member_name(b, "removals");
  json_builder_begin_array(b);
  JsonArray *removals = json_object_get_array_member(recipe, "removals");
  for(guint i = 0; i < json_array_get_length(removals); i++)
  {
    JsonObject *removal = json_array_get_object_element(removals, i);
    json_builder_begin_object(b);
    engine_add_string(b, "id", json_object_get_string_member(removal, "id"));
    json_builder_set_member_name(b, "box");
    json_builder_add_value(b, json_node_copy(json_object_get_member(removal, "box")));
    engine_add_string(b, "mask", json_object_get_string_member(removal, "mask"));
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  gchar *base = NULL;
  json_builder_set_member_name(b, "base_available");
  json_builder_add_boolean_value(b, _find_base(path, recipe, FALSE, 0, &base, &why));
  g_free(base);
  g_free(why);
  json_object_unref(recipe);
  return TRUE;
}

// ------------------------------------------------------------- DNG tiles

// an update changes a DNG's encoded sensor tiles (or strips) and nothing
// else: rewriting the file would lose the tags no writer carries over, such
// as its lens opcodes. the new tiles come from the same writer that made it

typedef struct _tiles_t
{
  uint32_t width, height, tile_w, tile_h, count;
  uint16_t compression, tiled;
  uint8_t **data;
  tmsize_t *size;
} _tiles_t;

static void _tiles_free(_tiles_t *t)
{
  for(uint32_t i = 0; t->data && i < t->count; i++) g_free(t->data[i]);
  g_free(t->data);
  g_free(t->size);
  memset(t, 0, sizeof(*t));
}

static TIFF *_tiff_open(const char *path, const char *mode)
{
#ifdef _WIN32
  wchar_t *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
  TIFF *tif = TIFFOpenW(wide, mode);
  g_free(wide);
  return tif;
#else
  return TIFFOpen(path, mode);
#endif
}

// make the sensor's directory current: IFD0, or its SubIFD when IFD0 is a
// preview
static gboolean _raw_ifd(TIFF *tif)
{
  uint16_t photometric = 0;
  if(TIFFGetField(tif, TIFFTAG_PHOTOMETRIC, &photometric) && photometric == _PHOTOMETRIC_CFA) return TRUE;
  uint16_t count = 0;
  uint64_t *offsets = NULL;
  if(!TIFFGetField(tif, TIFFTAG_SUBIFD, &count, &offsets) || !count) return FALSE;
  // the array goes with the directory it came from
  uint64_t *copy = g_new(uint64_t, count);
  memcpy(copy, offsets, count * sizeof(uint64_t));
  gboolean found = FALSE;
  for(int i = 0; i < count && !found; i++)
    found = TIFFSetSubDirectory(tif, copy[i])
            && TIFFGetField(tif, TIFFTAG_PHOTOMETRIC, &photometric) && photometric == _PHOTOMETRIC_CFA;
  g_free(copy);
  return found;
}

static gboolean _layout(TIFF *tif, _tiles_t *t)
{
  if(!_raw_ifd(tif) || !TIFFGetField(tif, TIFFTAG_IMAGEWIDTH, &t->width)
     || !TIFFGetField(tif, TIFFTAG_IMAGELENGTH, &t->height))
    return FALSE;
  TIFFGetFieldDefaulted(tif, TIFFTAG_COMPRESSION, &t->compression);
  t->tiled = TIFFIsTiled(tif) != 0;
  if(t->tiled)
  {
    TIFFGetField(tif, TIFFTAG_TILEWIDTH, &t->tile_w);
    TIFFGetField(tif, TIFFTAG_TILELENGTH, &t->tile_h);
    t->count = TIFFNumberOfTiles(tif);
  }
  else
  {
    t->tile_w = t->width;
    TIFFGetFieldDefaulted(tif, TIFFTAG_ROWSPERSTRIP, &t->tile_h);
    t->count = TIFFNumberOfStrips(tif);
  }
  return t->count > 0;
}

static gboolean _tiles_read(const char *path, _tiles_t *t, char **err)
{
  memset(t, 0, sizeof(*t));
  TIFF *tif = _tiff_open(path, "r");
  gboolean ok = tif && _layout(tif, t);
  if(ok)
  {
    t->data = g_new0(uint8_t *, t->count);
    t->size = g_new0(tmsize_t, t->count);
  }
  for(uint32_t i = 0; ok && i < t->count; i++)
  {
    const uint64_t size = TIFFGetStrileByteCount(tif, i);
    t->data[i] = size && size < G_MAXINT32 ? g_try_malloc(size) : NULL;
    ok = t->data[i] != NULL;
    if(ok)
      t->size[i] = t->tiled ? TIFFReadRawTile(tif, i, t->data[i], size)
                            : TIFFReadRawStrip(tif, i, t->data[i], size);
    ok = ok && t->size[i] == (tmsize_t)size;
  }
  if(tif) TIFFClose(tif);
  if(!ok)
  {
    _tiles_free(t);
    *err = g_strdup_printf("cannot read the sensor data of %s", path);
  }
  return ok;
}

static gboolean _same_layout(const _tiles_t *a, const _tiles_t *b)
{
  return a->width == b->width && a->height == b->height && a->tile_w == b->tile_w && a->tile_h == b->tile_h
         && a->count == b->count && a->compression == b->compression && a->tiled == b->tiled;
}

static gboolean _same_tile(const _tiles_t *a, const _tiles_t *b, const uint32_t i)
{
  return a->size[i] == b->size[i] && !memcmp(a->data[i], b->data[i], a->size[i]);
}

// whether the DNG at `path` holds exactly the sensor data of `want`: equal
// encoded bytes are equal samples
static gboolean _tiles_hold(const char *path, const _tiles_t *want, char **err)
{
  _tiles_t now;
  if(!_tiles_read(path, &now, err)) return FALSE;
  gboolean ok = _same_layout(&now, want);
  for(uint32_t i = 0; ok && i < want->count; i++) ok = _same_tile(&now, want, i);
  _tiles_free(&now);
  if(!ok) *err = g_strdup_printf("%s does not read back as written", path);
  return ok;
}

// put `want`'s changed tiles into the DNG at `path`, in place: a longer one
// goes to the end of the file, and only the offset arrays are rewritten
static gboolean _tiles_write(const char *path, const _tiles_t *want, char **err)
{
  _tiles_t old;
  if(!_tiles_read(path, &old, err)) return FALSE;
  gboolean ok = _same_layout(&old, want);
  if(!ok) *err = g_strdup_printf("%s is not laid out as Immage writes its DNGs", path);
  TIFF *tif = ok ? _tiff_open(path, "r+") : NULL;
  if(ok && !(tif && _raw_ifd(tif)))
  {
    ok = FALSE;
    *err = g_strdup_printf("cannot open %s to add to it", path);
  }
  for(uint32_t i = 0; ok && i < want->count; i++)
  {
    if(_same_tile(&old, want, i)) continue;
    // libtiff's raw writers go on from where the last one stopped, adding this
    // tile to the old one's bytes; from 0 it is placed afresh
    TIFFSetWriteOffset(tif, 0);
    const tmsize_t n = want->tiled ? TIFFWriteRawTile(tif, i, want->data[i], want->size[i])
                                   : TIFFWriteRawStrip(tif, i, want->data[i], want->size[i]);
    if(n != want->size[i])
    {
      ok = FALSE;
      *err = g_strdup_printf("cannot write %s", path);
    }
  }
  if(ok && !TIFFFlush(tif))
  {
    ok = FALSE;
    *err = g_strdup_printf("cannot write %s", path);
  }
  if(tif) TIFFClose(tif);
  _tiles_free(&old);
  return ok;
}

// a copy to work on, with the old file's mode: the rename that publishes it
// keeps only its own
static gboolean _copy_file(const char *from, const char *to, char **err)
{
  GStatBuf st;
  FILE *in = g_fopen(from, "rb");
  FILE *out = in && !g_stat(from, &st) ? g_fopen(to, "wb") : NULL;
  gboolean ok = out != NULL;
  guchar buf[64 * 1024];
  size_t n;
  while(ok && (n = fread(buf, 1, sizeof(buf), in)) > 0) ok = fwrite(buf, 1, n, out) == n;
  if(ok) ok = !ferror(in);
  if(in) fclose(in);
  if(out && fclose(out)) ok = FALSE;
  if(!ok) *err = g_strdup_printf("cannot copy %s: %s", from, g_strerror(errno));
  return ok;
}

// ------------------------------------------------------------- the recipe

static void _png_chunk(GByteArray *png, const char *type, const uint8_t *data, const uint32_t size)
{
  const uint32_t be = GUINT32_TO_BE(size);
  g_byte_array_append(png, (const guint8 *)&be, 4);
  const guint start = png->len;
  g_byte_array_append(png, (const guint8 *)type, 4);
  if(size) g_byte_array_append(png, data, size);
  const uint32_t crc = GUINT32_TO_BE(crc32(0, png->data + start, png->len - start));
  g_byte_array_append(png, (const guint8 *)&crc, 4);
}

// the box of `mask` as an 8-bit gray PNG, in base64, or NULL
gchar *enhance_mask_png(const uint8_t *mask, const int stride, const int x, const int y, const int w,
                        const int h)
{
  const size_t raw_size = (size_t)(w + 1) * h;
  uint8_t *raw = g_try_malloc(raw_size);
  uLongf packed_size = compressBound(raw_size);
  uint8_t *packed = g_try_malloc(packed_size);
  gchar *text = NULL;
  if(raw && packed)
  {
    for(int j = 0; j < h; j++)
    {
      raw[(size_t)j * (w + 1)] = 0; // no filter
      memcpy(raw + (size_t)j * (w + 1) + 1, mask + (size_t)(y + j) * stride + x, w);
    }
    if(compress2(packed, &packed_size, raw, raw_size, 6) == Z_OK)
    {
      GByteArray *png = g_byte_array_new();
      g_byte_array_append(png, (const guint8 *)"\x89PNG\r\n\x1a\n", 8);
      uint8_t ihdr[13] = { 0 };
      const uint32_t bw = GUINT32_TO_BE(w), bh = GUINT32_TO_BE(h);
      memcpy(ihdr, &bw, 4);
      memcpy(ihdr + 4, &bh, 4);
      ihdr[8] = 8;
      _png_chunk(png, "IHDR", ihdr, sizeof(ihdr));
      _png_chunk(png, "IDAT", packed, packed_size);
      _png_chunk(png, "IEND", NULL, 0);
      text = g_base64_encode(png->data, png->len);
      g_byte_array_free(png, TRUE);
    }
  }
  g_free(raw);
  g_free(packed);
  return text;
}

// add the removal whose feathered alpha on the native grid is `mask`
static gboolean _add_removal(JsonObject *recipe, const uint8_t *mask, const int w, const int h, char **id,
                             char **err)
{
  int x0 = w, y0 = h, x1 = 0, y1 = 0;
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
      if(mask[(size_t)y * w + x])
      {
        x0 = MIN(x0, x);
        y0 = MIN(y0, y);
        x1 = MAX(x1, x + 1);
        y1 = MAX(y1, y + 1);
      }
  if(x1 <= x0)
  {
    *err = g_strdup("the mask covers nothing to remove");
    return FALSE;
  }
  gchar *png = enhance_mask_png(mask, w, x0, y0, x1 - x0, y1 - y0);
  if(!png)
  {
    *err = g_strdup("out of memory for the removal's mask");
    return FALSE;
  }
  JsonObject *removal = json_object_new();
  *id = g_uuid_string_random();
  json_object_set_string_member(removal, "id", *id);
  json_object_set_string_member(removal, "model", _REMOVE_MODEL);
  JsonArray *box = json_array_new();
  json_array_add_int_element(box, x0);
  json_array_add_int_element(box, y0);
  json_array_add_int_element(box, x1 - x0);
  json_array_add_int_element(box, y1 - y0);
  json_object_set_array_member(removal, "box", box);
  json_object_set_string_member(removal, "mask", png);
  g_free(png);
  json_array_add_object_element(json_object_get_array_member(recipe, "removals"), removal);
  return TRUE;
}

static JsonObject *_new_recipe(const char *source, const gboolean denoise, const double strength,
                               const double detail, const gint64 job, char **err)
{
  gint64 size = 0;
  gchar *sha = _sha256_file(source, job, &size, err);
  if(!sha) return NULL;
  JsonObject *recipe = json_object_new(), *base = json_object_new();
  json_object_set_int_member(recipe, "version", RECIPE_VERSION);
  gchar *name = g_path_get_basename(source);
  json_object_set_string_member(base, "name", name);
  json_object_set_int_member(base, "size", size);
  json_object_set_string_member(base, "sha256", sha);
  json_object_set_object_member(recipe, "base", base);
  if(denoise)
    _set_denoise(recipe, strength, detail);
  else
    json_object_set_null_member(recipe, "denoise");
  json_object_set_array_member(recipe, "removals", json_array_new());
  g_free(name);
  g_free(sha);
  return recipe;
}

static gboolean _recipe_reads_back(const char *path, JsonObject *recipe, char **err)
{
  JsonObject *found = NULL;
  char *why = NULL;
  gboolean ok = recipe_read(path, &found, &why) == RECIPE_OK;
  if(ok)
  {
    JsonNode *a = json_node_new(JSON_NODE_OBJECT), *b = json_node_new(JSON_NODE_OBJECT);
    json_node_set_object(a, recipe);
    json_node_set_object(b, found);
    ok = json_node_equal(a, b);
    json_node_unref(a);
    json_node_unref(b);
    json_object_unref(found);
  }
  if(!ok) *err = g_strdup_printf("the recipe does not read back from %s: %s", path, why ? why : "it differs");
  g_free(why);
  return ok;
}

// ------------------------------------------------------------- apply

// a copy of the native CFA of `imgid` as its file holds it now, `count`
// samples: a snapshot is a new image id, so nothing cached answers for it
static uint16_t *_dng_pixels(const dt_imgid_t imgid, const int w, const int h, char **err)
{
  library_refresh_changed(imgid);
  const dt_imgid_t snap = library_snapshot(imgid);
  if(!dt_is_valid_imgid(snap))
  {
    *err = g_strdup("cannot copy the enhanced DNG's edit");
    return NULL;
  }
  uint16_t *pixels = NULL;
  lama_baseline_t *dng = NULL;
  if(lama_baseline_open(snap, &dng, err) == LAMA_BASELINE_OK)
  {
    if(lama_baseline_kind(dng) == LAMA_BASELINE_KIND_RAW_CFA_U16 && lama_baseline_width(dng) == w
       && lama_baseline_height(dng) == h)
    {
      pixels = g_try_malloc((size_t)w * h * sizeof(uint16_t));
      if(pixels)
        memcpy(pixels, lama_baseline_native_pixels(dng), (size_t)w * h * sizeof(uint16_t));
      else
        *err = g_strdup("out of memory for the enhanced DNG's sensor data");
    }
    else
      *err = g_strdup("the enhanced DNG's sensor grid does not match the photo's");
    lama_baseline_close(dng);
  }
  library_snapshot_drop(snap);
  return pixels;
}

// ------------------------------------------------------------- rebuild

// one removal of the recipe: its alpha over its box on the native grid
typedef struct _removal_t
{
  int x, y, w, h;
  uint8_t *alpha;
  gboolean infer; // else its samples are copied from the DNG
} _removal_t;

static void _removals_free(_removal_t *r, const int count)
{
  for(int i = 0; r && i < count; i++) g_free(r[i].alpha);
  g_free(r);
}

static gboolean _overlap(const _removal_t *a, const _removal_t *b)
{
  const int x0 = MAX(a->x, b->x), x1 = MIN(a->x + a->w, b->x + b->w);
  const int y0 = MAX(a->y, b->y), y1 = MIN(a->y + a->h, b->y + b->h);
  for(int y = y0; y < y1; y++)
    for(int x = x0; x < x1; x++)
      if(a->alpha[(size_t)(y - a->y) * a->w + x - a->x] && b->alpha[(size_t)(y - b->y) * b->w + x - b->x])
        return TRUE;
  return FALSE;
}

// the recipe's removals on a `w` x `h` grid, and which to infer again. every
// one when `undone` is -1. else those joined to the undone one through
// overlaps, made before it or after: a later removal's input held the one
// being undone, and an earlier one's own samples where the two meet were
// written over, so they cannot be copied
static _removal_t *_removals_load(JsonObject *recipe, const int undone, const int w, const int h, char **err)
{
  JsonArray *list = json_object_get_array_member(recipe, "removals");
  const int count = json_array_get_length(list);
  _removal_t *r = g_new0(_removal_t, MAX(1, count));
  for(int i = 0; i < count; i++)
  {
    JsonObject *removal = json_array_get_object_element(list, i);
    JsonArray *box = json_object_get_array_member(removal, "box");
    const gint64 x = json_array_get_int_element(box, 0), y = json_array_get_int_element(box, 1);
    const gint64 bw = json_array_get_int_element(box, 2), bh = json_array_get_int_element(box, 3);
    if(x + bw <= w && y + bh <= h)
      r[i] = (_removal_t){ x, y, bw, bh,
                           recipe_mask_decode(json_object_get_string_member(removal, "mask"), bw, bh),
                           undone < 0 };
    if(!r[i].alpha)
    {
      *err = g_strdup("a removal's mask in the enhanced DNG cannot be read");
      _removals_free(r, count);
      return NULL;
    }
  }
  if(undone >= 0)
  {
    r[undone].infer = TRUE;
    for(gboolean grown = TRUE; grown;)
    {
      grown = FALSE;
      for(int i = 0; i < count; i++)
        for(int j = 0; j < count && !r[i].infer; j++)
          if(r[j].infer && _overlap(&r[i], &r[j])) r[i].infer = grown = TRUE;
    }
    r[undone].infer = FALSE;
  }
  return r;
}

gboolean enhance_preview_base(const dt_imgid_t imgid, dt_imgid_t *base, JsonObject **recipe, char **err)
{
  *base = NO_IMGID;
  *recipe = NULL;
  gchar *path = NULL, *file = NULL;
  if(!_source_path(imgid, &path, err)) return FALSE;
  char *why = NULL;
  const recipe_status_t status = _is_dng(path) ? recipe_read(path, recipe, &why) : RECIPE_NONE;
  if(status != RECIPE_OK && status != RECIPE_NONE)
    *err = g_strdup_printf("%s: %s", path, why);
  // by name and size: the job that writes the DNG checks its bytes
  else if(*recipe && _find_base(path, *recipe, FALSE, 0, &file, err))
  {
    *base = library_import(file);
    if(dt_is_valid_imgid(*base))
      library_refresh_changed(*base);
    else
      *err = g_strdup_printf("cannot import %s", file);
  }
  g_free(why);
  g_free(file);
  g_free(path);
  if(!*err) return TRUE;
  g_clear_pointer(recipe, json_object_unref);
  return FALSE;
}

uint8_t *enhance_preview_fills(JsonObject *recipe, const int w, const int h, char **err)
{
  const int count = json_array_get_length(json_object_get_array_member(recipe, "removals"));
  if(!count) return NULL;
  _removal_t *r = _removals_load(recipe, -1, w, h, err);
  if(!r) return NULL;
  uint8_t *fills = g_try_malloc0((size_t)w * h);
  if(!fills) *err = g_strdup("out of memory for the removals");
  for(int i = 0; fills && i < count; i++)
    for(int y = 0; y < r[i].h; y++)
      for(int x = 0; x < r[i].w; x++)
        fills[(size_t)(y + r[i].y) * w + x + r[i].x] |= r[i].alpha[(size_t)y * r[i].w + x];
  _removals_free(r, count);
  return fills;
}

// put the removals back on the baseline's (denoised) base, in their order
static gboolean _replay(lama_baseline_t *baseline, const dt_imgid_t snap, const _removal_t *r, const int count,
                        const int undone, const uint16_t *current, _progress_t *progress, double *infer_ms,
                        int *tiles, char **err)
{
  const int w = lama_baseline_width(baseline), h = lama_baseline_height(baseline);
  for(int i = 0; i < count; i++)
  {
    if(i == undone) continue;
    engine_background_yield();
    if(!_report(progress, "inference", 0, 1, FALSE, NULL, NO_IMGID))
    {
      *err = g_strdup("stopped");
      return FALSE;
    }
    if(r[i].infer)
    {
      uint8_t *mask = g_try_malloc0((size_t)w * h);
      if(!mask)
      {
        *err = g_strdup("out of memory for a removal's mask");
        return FALSE;
      }
      for(int y = 0; y < r[i].h; y++)
        memcpy(mask + (size_t)(r[i].y + y) * w + r[i].x, r[i].alpha + (size_t)y * r[i].w, r[i].w);
      int n = 0;
      const gboolean ok = lama_remove_fill_native(baseline, snap, mask, 0, FALSE, _tile_progress, progress,
                                                  infer_ms, &n, err);
      g_free(mask);
      if(!ok) return FALSE;
      *tiles += n;
      if(!lama_baseline_set_native(baseline, lama_baseline_native_pixels(baseline))) return FALSE;
    }
    else
    {
      uint16_t *canvas = g_try_malloc((size_t)w * h * sizeof(uint16_t));
      if(!canvas)
      {
        *err = g_strdup("out of memory for the sensor data");
        return FALSE;
      }
      memcpy(canvas, lama_baseline_native_pixels(baseline), (size_t)w * h * sizeof(uint16_t));
      for(int y = 0; y < r[i].h; y++)
        for(int x = 0; x < r[i].w; x++)
          if(r[i].alpha[(size_t)y * r[i].w + x])
          {
            const size_t k = (size_t)(r[i].y + y) * w + r[i].x + x;
            canvas[k] = current[k];
          }
      lama_baseline_set_native(baseline, canvas);
      g_free(canvas);
    }
  }
  return TRUE;
}

// ------------------------------------------------------------- apply

static gchar *_hex(const uint8_t *bytes, const int len)
{
  gchar *hex = g_malloc0(MAX(0, len) * 2 + 1);
  for(int i = 0; i < len; i++) g_snprintf(hex + i * 2, 3, "%02x", bytes[i]);
  return hex;
}

// request (export.c sets imgid to the hold-time snapshot, source_imgid to
// the photo): out, target, reservation, job, tag, request, denoise (the
// strength, absent or null to leave it), detail (0-1, with denoise), denoise_off, undo (a removal's id),
// mask and rects (as lama_apply). the source file and the base are never
// written. reply: path, original, image, updated, removal (the added one's
// id), reinferred (ids), stale, snapshot_hash, current_hash. once published
// the DNG is never removed, and a later error names it
gboolean enhance_apply_run(JsonObject *req, JsonBuilder *b, FILE *out, char **err)
{
  const dt_imgid_t snap = json_object_get_int_member_with_default(req, "imgid", 0);
  const dt_imgid_t source_imgid = json_object_get_int_member_with_default(req, "source_imgid", 0);
  const char *temp = json_object_get_string_member_with_default(req, "out", NULL);
  const char *target = json_object_get_string_member_with_default(req, "target", NULL);
  const char *reservation = json_object_get_string_member_with_default(req, "reservation", NULL);
  const gint64 job = json_object_get_int_member_with_default(req, "job", 0);
  JsonNode *amount = json_object_get_member(req, "denoise");
  const gboolean set = amount && !JSON_NODE_HOLDS_NULL(amount);
  const double strength = set ? CLAMP(json_node_get_double(amount), 0.0, 1.0) : 0.0;
  const double detail = set ? CLAMP(json_object_get_double_member_with_default(req, "detail", 0.0), 0.0, 1.0) : 0.0;
  JsonNode *mask_node = json_object_get_member(req, "mask");
  const gboolean removal = (mask_node && !JSON_NODE_HOLDS_NULL(mask_node))
    || (json_object_has_member(req, "rects")
        && json_array_get_length(json_object_get_array_member(req, "rects")) > 0);
  const _change_t change = {
    .set = set,
    .off = json_object_get_boolean_member_with_default(req, "denoise_off", FALSE),
    .removal = removal,
    .strength = strength,
    .detail = detail,
    .undo = json_object_get_string_member_with_default(req, "undo", NULL),
  };

  _progress_t progress = {
    .out = json_object_has_member(req, "tag") ? out : NULL,
    .tag = json_object_get_int_member_with_default(req, "tag", 0),
    .job = job,
    .request = json_object_get_int_member_with_default(req, "request", 0),
  };

  if(!dt_is_valid_imgid(snap) || !dt_is_valid_imgid(source_imgid) || !temp || !target || !reservation)
  {
    *err = g_strdup("enhance_apply needs a held photo, out, target and reservation");
    return FALSE;
  }
  // only this target's own hidden names are ever written or removed
  {
    gchar *job_str = g_strdup_printf("%" G_GINT64_FORMAT, job);
    gchar *want_reservation = files_remove_reservation_path(target);
    gchar *want_temp = files_remove_part_path(target, job_str);
    const gboolean ok = _is_dng(target) && want_reservation && !g_strcmp0(want_reservation, reservation)
                        && want_temp && !g_strcmp0(want_temp, temp);
    g_free(job_str);
    g_free(want_reservation);
    g_free(want_temp);
    if(!ok)
    {
      *err = g_strdup("enhance_apply temp/reservation paths do not match the target and job");
      return FALSE;
    }
  }

  gboolean ok = FALSE;
  gchar *source = NULL, *found = NULL, *scratch = NULL, *removal_id = NULL, *base = NULL;
  dt_imgid_t base_snap = NO_IMGID;
  _removal_t *removals = NULL;
  int removal_count = 0, undone = -1;
  uint16_t *current = NULL;
  GPtrArray *reinferred = g_ptr_array_new_with_free_func(g_free);
  JsonObject *recipe = NULL;
  lama_baseline_t *baseline = NULL;
  uint8_t *native_mask = NULL, *exif = NULL;
  uint16_t *denoised = NULL;
  _tiles_t tiles = { 0 };
  dt_history_hash_values_t snapshot_hash = { 0 }, current_hash = { 0 };
  dt_imgid_t dst = NO_IMGID;
  files_stamp_t stamp = { 0 };
  gboolean update = FALSE, rebuild = FALSE, denoises = FALSE;
  double infer_ms = 0.0;
  int tile_count = 0;

  if(!removal && !_rebuilds(&change))
  {
    *err = g_strdup("nothing to do: no denoise, removal or undo asked for");
    goto done;
  }
  if(export_merge_is_canceled(job)) goto stopped;
  if(!_source_path(source_imgid, &source, err)) goto done;
  dt_history_hash_write_from_history(snap, DT_HISTORY_HASH_CURRENT);
  dt_history_hash_read(snap, &snapshot_hash);

  // the target's stamp before anything of it is read, so a change from here
  // on stops the replace
  update = _exists(target);
  if(update && !files_stamp(target, &stamp, err)) goto done;
  if(!_resolve(source, job, &found, &recipe, err)) goto done;
  if(g_strcmp0(found, update ? target : NULL))
  {
    *err = found ? g_strdup_printf("the enhanced DNG of this photo is %s, not %s", found, target)
                 : g_strdup_printf("%s is not this photo's enhanced DNG", target);
    goto done;
  }
  if(!_check_change(recipe, &change, &undone, &denoises, err)) goto done;
  rebuild = update && _rebuilds(&change);
  // the recipe may have changed since enhance_check, which decided on the claim
#ifdef HAVE_AI
  if(denoises && !ai_denoise_held(job))
  {
    *err = g_strdup("enhance_recipe_changed: the enhanced DNG changed while the job waited; try again");
    goto done;
  }
#endif
  if(!update)
  {
    gchar *sidecar = g_strdup_printf("%s.xmp", target);
    const gboolean taken = _exists(sidecar);
    g_free(sidecar);
    if(taken)
    {
      *err = g_strdup_printf("%s already has a sidecar", target);
      goto done;
    }
    if(library_generated_name_stale(target, err)) goto done;
    g_clear_pointer(err, g_free);
  }

  engine_background_yield();
  if(!_report(&progress, "baseline", 0, 1, FALSE, NULL, NO_IMGID)) goto stopped;
  // the pixels the job starts from: the photo's, or the base's to rebuild from
  dt_imgid_t pixels_of = snap;
  if(rebuild)
  {
    if(!_find_base(target, recipe, TRUE, job, &base, err)) goto done;
    const dt_imgid_t base_imgid = library_import(base);
    if(!dt_is_valid_imgid(base_imgid))
    {
      *err = g_strdup_printf("cannot import %s", base);
      goto done;
    }
    library_refresh_changed(base_imgid);
    base_snap = library_snapshot(base_imgid);
    if(!dt_is_valid_imgid(base_snap))
    {
      *err = g_strdup_printf("cannot read %s", base);
      goto done;
    }
    pixels_of = base_snap;
  }
  // also the check of the sensor: linear, 4-color and monochrome stop here
  const lama_baseline_result_t opened = lama_baseline_open(pixels_of, &baseline, err);
  if(opened != LAMA_BASELINE_OK)
  {
    if(!update && (opened == LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR || opened == LAMA_BASELINE_ERR_UNSUPPORTED_DATATYPE))
    {
      char *reason = *err;
      *err = g_strdup_printf("enhance_unsupported: %s", reason);
      g_free(reason);
    }
    goto done;
  }
  if(rebuild)
  {
    // still the recorded bytes, now that its pixels are read
    gchar *sha = _sha256_file(base, job, NULL, err);
    if(!sha) goto done;
    const gboolean same = !strcmp(sha, json_object_get_string_member(
                                         json_object_get_object_member(recipe, "base"), "sha256"));
    g_free(sha);
    if(!same)
    {
      gchar *name = g_path_get_basename(base);
      *err = g_strdup_printf("enhance_base_changed: %s", name);
      g_free(name);
      goto done;
    }
  }
  if(lama_baseline_kind(baseline) != LAMA_BASELINE_KIND_RAW_CFA_U16)
  {
    *err = g_strdup("enhance_unsupported: only Bayer and X-Trans raw photos have an enhanced DNG");
    goto done;
  }
  const int w = lama_baseline_width(baseline), h = lama_baseline_height(baseline);

  // the snapshot's image, whose full decode just filled in its levels
  dt_image_t meta;
  {
    const dt_image_t *held = dt_image_cache_get(pixels_of, 'r');
    if(!held)
    {
      *err = g_strdup("cannot read source image metadata");
      goto done;
    }
    meta = *held;
    dt_image_cache_read_release(held);
  }

  if(update)
  {
    dst = library_import(target);
    if(!dt_is_valid_imgid(dst))
    {
      *err = g_strdup_printf("cannot import %s", target);
      goto done;
    }
    // a rebuild copies the fills it keeps from the DNG; an added removal goes
    // onto the DNG's pixels, which the baseline already holds when the photo
    // is the DNG itself
    if(rebuild || strcmp(source, target))
    {
      current = _dng_pixels(dst, w, h, err);
      if(!current) goto done;
      if(!rebuild && !lama_baseline_set_native(baseline, current)) goto done;
    }
  }
  else
  {
    recipe = _new_recipe(source, set, strength, detail, job, err);
    if(!recipe) goto done;
  }

  if(rebuild)
  {
    JsonArray *list = json_object_get_array_member(recipe, "removals");
    removal_count = json_array_get_length(list);
    removals = _removals_load(recipe, undone, w, h, err);
    if(!removals) goto done;
    for(int i = 0; i < removal_count; i++)
      if(removals[i].infer)
        g_ptr_array_add(reinferred, g_strdup(json_object_get_string_member(
                                      json_array_get_object_element(list, i), "id")));
    // what the recipe is to say from now on
    if(undone >= 0) json_array_remove_element(list, undone);
    if(change.off) json_object_set_null_member(recipe, "denoise");
    if(change.set)
      _set_denoise(recipe, strength, detail);
  }

  // a new amount, or the recorded one again after an undo
  if(denoises)
  {
    engine_background_yield();
    if(!_report(&progress, "denoise", 0, 1, FALSE, NULL, NO_IMGID)) goto stopped;
    const double amount_now = change.set
      ? strength
      : json_object_get_double_member(json_object_get_object_member(recipe, "denoise"), "strength");
    const double detail_now = change.set
      ? detail
      : _detail_of(json_object_get_object_member(recipe, "denoise"));
#ifdef HAVE_AI
    denoised = ai_denoise_cfa(&meta, amount_now, detail_now, err);
#else
    (void)amount_now;
    (void)detail_now;
    *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
#endif
    if(!denoised) goto done;
    if(!lama_baseline_set_native(baseline, denoised))
    {
      *err = g_strdup("cannot take the denoised sensor data");
      goto done;
    }
    g_clear_pointer(&denoised, g_free);
    // the model takes no cancel hook, so Stop waited for it
    if(export_merge_is_canceled(job)) goto stopped;
  }

  if(rebuild && !_replay(baseline, pixels_of, removals, removal_count, undone, current, &progress, &infer_ms,
                         &tile_count, err))
    goto done;

  if(removal)
  {
    engine_background_yield();
    if(!_report(&progress, "inference", 0, 1, FALSE, NULL, NO_IMGID)) goto stopped;
    // the mask is on the photo as shown, so `snap` places it
    int n = 0;
    if(!lama_remove_fill(req, baseline, snap, 0, FALSE, _tile_progress, &progress, &native_mask,
                         &infer_ms, &n, err))
      goto done;
    tile_count += n;
    if(!_add_removal(recipe, native_mask, w, h, &removal_id, err)) goto done;
    g_clear_pointer(&native_mask, g_free);
  }

  engine_background_yield();
  if(!_report(&progress, "write", 0, 1, FALSE, NULL, NO_IMGID)) goto stopped;
  const uint16_t *pixels = lama_baseline_native_pixels(baseline);
  if(update)
  {
    gchar *name = g_strdup_printf("%" G_GINT64_FORMAT "tiles", job);
    scratch = files_remove_part_path(target, name);
    g_free(name);
    if(!scratch || dt_imageio_dng_write_cfa_bayer(scratch, pixels, w, h, &meta, NULL, 0, NULL))
    {
      *err = g_strdup_printf("cannot write beside %s", target);
      goto done;
    }
    if(!_tiles_read(scratch, &tiles, err) || !_copy_file(target, temp, err)
       || !_tiles_write(temp, &tiles, err))
      goto done;
  }
  else
  {
    // read before the writer: exiv2 merges it in afterwards
    const int exif_len = dt_exif_read_blob(&exif, source, source_imgid, FALSE, w, h, TRUE);
    if(!exif || exif_len <= 0)
    {
      *err = g_strdup_printf("cannot read EXIF from source %s", source);
      goto done;
    }
    // no embedded preview: it would go on showing what a removal took out
    if(dt_imageio_dng_write_cfa_bayer(temp, pixels, w, h, &meta, NULL, 0, NULL)
       || !_tiles_read(temp, &tiles, err)
       || !rendered_metadata(temp, exif, exif_len, TRUE, NULL, 0)
       || !enhance_metadata(temp, dt_image_orientation(&meta), &meta, source, exif, exif_len, removal))
    {
      if(!*err) *err = g_strdup_printf("cannot write DNG %s", temp);
      goto done;
    }
  }
  if(recipe_write(temp, recipe, err) != RECIPE_OK) goto done;
  if(update
     && !enhance_marks(temp, base,
                       !JSON_NODE_HOLDS_NULL(json_object_get_member(recipe, "denoise")),
                       json_array_get_length(json_object_get_array_member(recipe, "removals")) > 0))
  {
    *err = g_strdup_printf("cannot mark %s", temp);
    goto done;
  }
  // what is published is what was meant: the recipe, and sensor data of the
  // right size that no metadata pass changed
  if(!_recipe_reads_back(temp, recipe, err) || !_tiles_hold(temp, &tiles, err)) goto done;
  if(tiles.width != (uint32_t)w || tiles.height != (uint32_t)h)
  {
    *err = g_strdup_printf("%s was written at the wrong size", temp);
    goto done;
  }
  if(update)
  {
    GStatBuf st;
    if(g_stat(target, &st) || g_chmod(temp, st.st_mode & 07777))
      fprintf(stderr, "[engine] cannot carry the mode of %s over: %s\n", target, g_strerror(errno));
  }

  if(!_report(&progress, "publish", 0, 1, FALSE, NULL, NO_IMGID)) goto stopped;
  if(update ? !files_publish_replace(temp, target, &stamp, err) : !files_publish_no_replace(temp, target, err))
    goto done;
  progress.published = TRUE;
  g_unlink(reservation);
  _report(&progress, "created", 1, 1, FALSE, target, NO_IMGID);

  if(update)
  {
    // every version of the file shares its pixels
    GList *versions = library_image_versions(dst);
    for(GList *l = versions; l; l = g_list_next(l)) library_refresh_changed(GPOINTER_TO_INT(l->data));
    g_list_free(versions);
  }
  else
  {
    _report(&progress, "import", 0, 1, FALSE, NULL, NO_IMGID);
    char *why = NULL;
    dst = library_import_generated(target, &why);
    if(!dt_is_valid_imgid(dst))
    {
      *err = g_strdup_printf("file created at %s but import failed: %s", target, why ? why : "unknown");
      g_free(why);
      goto done;
    }
    _report(&progress, "inherit", 0, 1, FALSE, NULL, NO_IMGID);
    if(!library_inherit_generative_remove(snap, dst, &why))
    {
      *err = g_strdup_printf("file created at %s (image %d) but inheritance failed: %s", target, dst,
                             why ? why : "unknown");
      g_free(why);
      goto done;
    }
    g_free(why);
  }
  _report(&progress, "inherit", 1, 1, TRUE, target, dst);

  // whether the photo was edited while the job ran
  dt_history_hash_read(source_imgid, &current_hash);
  if(!current_hash.current || current_hash.current_len <= 0)
  {
    dt_history_hash_free(&current_hash);
    dt_history_hash_write_from_history(source_imgid, DT_HISTORY_HASH_CURRENT);
    dt_history_hash_read(source_imgid, &current_hash);
  }
  const gboolean stale = snapshot_hash.current_len != current_hash.current_len
    || (snapshot_hash.current_len
        && memcmp(snapshot_hash.current, current_hash.current, snapshot_hash.current_len));

#ifdef HAVE_AI
  // a denoised DNG is not denoised in place too. after `stale`, which is
  // about what the user did
  if(!JSON_NODE_HOLDS_NULL(json_object_get_member(recipe, "denoise")))
  {
    GList *versions = library_image_versions(dst);
    for(GList *l = versions; l; l = g_list_next(l)) ai_inplace_off(GPOINTER_TO_INT(l->data));
    g_list_free(versions);
  }
#endif

  engine_add_string(b, "path", target);
  engine_add_string(b, "original", source);
  json_builder_set_member_name(b, "image");
  library_image_json(b, dst, TRUE);
  json_builder_set_member_name(b, "updated");
  json_builder_add_boolean_value(b, update);
  json_builder_set_member_name(b, "stale");
  json_builder_add_boolean_value(b, stale);
  engine_add_int(b, "imgid", dst);
  engine_add_int(b, "source_imgid", source_imgid);
  if(progress.request) engine_add_int(b, "request", progress.request);
  if(removal_id) engine_add_string(b, "removal", removal_id);
  json_builder_set_member_name(b, "reinferred");
  json_builder_begin_array(b);
  for(guint i = 0; i < reinferred->len; i++)
    json_builder_add_string_value(b, g_ptr_array_index(reinferred, i));
  json_builder_end_array(b);
  gchar *hex = _hex(snapshot_hash.current, snapshot_hash.current_len);
  engine_add_string(b, "snapshot_hash", hex);
  g_free(hex);
  hex = _hex(current_hash.current, current_hash.current_len);
  engine_add_string(b, "current_hash", hex);
  g_free(hex);
  engine_add_int(b, "tiles", tile_count);
  engine_add_double(b, "infer_ms", infer_ms);
  ok = TRUE;
  goto done;

stopped:
  g_clear_pointer(err, g_free);
  *err = g_strdup("stopped");

done:
  // Stop reaches the tile loop and the hash as an error of their own
  if(!ok && !progress.published && export_merge_is_canceled(job))
  {
    g_clear_pointer(err, g_free);
    *err = g_strdup("stopped");
  }
  if(scratch) g_unlink(scratch);
  if(!progress.published)
  {
    g_unlink(temp);
    g_unlink(reservation);
  }
  dt_history_hash_free(&snapshot_hash);
  dt_history_hash_free(&current_hash);
  _tiles_free(&tiles);
  if(baseline) lama_baseline_close(baseline);
  library_snapshot_drop(base_snap);
  _removals_free(removals, removal_count);
  g_ptr_array_free(reinferred, TRUE);
  g_free(current);
  g_free(base);
  if(recipe) json_object_unref(recipe);
  if(exif) free(exif);
  g_free(native_mask);
  g_free(denoised);
  g_free(removal_id);
  g_free(scratch);
  g_free(found);
  g_free(source);
  return ok;
}
