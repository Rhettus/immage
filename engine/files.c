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

// the file choosers of two modules' cards: lut3d's file (iop/lut3d.c) and
// watermark's marker (iop/watermark.c). darktable fills them in its GUI only,
// from the LUT folder preference and the watermarks folders, and stores the
// choice as a name in a char array. The session's fields are numbers, so a
// name is edited as its hash, as the lens module's "lens_pick" is, and the
// engine finds the file again from the hash on a write. Keep the lists and
// the stored names identical to darktable's; the engine builds without gmic
// (scripts/build.sh, USE_GMIC=OFF), so the LUT list has no gmz files and the
// compressed LUT's lutname has no widget.

// renameat2(RENAME_NOREPLACE) below needs the GNU declarations, which the
// engine's -std=c99 strict ANSI mode hides (darktable's dtpthread.c defines
// it the same way for its GNU calls)
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE 1
#endif

#include "engine.h"
#include "common/file_location.h"
#include "common/grealpath.h"
#include "common/overlay.h"
#include "common/pfm.h"
#include "imageio/imageio_png.h"
#include <dirent.h>

#define LUT_DEF_PATH "plugins/darkroom/lut3d/def_path"
#define LUT_MAX_DEPTH 8
#define LUT_MAX_FILES 100000

// FNV-1a over the name, 48 bits so the hash is a whole number in a double
static double _hash(const char *name)
{
  guint64 h = 14695981039346656037ull;
  for(const unsigned char *c = (const unsigned char *)name; *c; c++) h = (h ^ *c) * 1099511628211ull;
  h &= 0xffffffffffffull;
  return h ? (double)h : 1.0;
}

gboolean files_is_field(const dt_iop_module_t *mod, const char *name)
{
  return (!g_strcmp0(name, FILES_LUT) && !g_strcmp0(mod->op, "lut3d"))
         || (!g_strcmp0(name, FILES_MARKER) && !g_strcmp0(mod->op, "watermark"));
}

// the name param behind a field, and its room
static char *_name_param(dt_iop_module_t *mod, void *base, const char *name, size_t *size, char **err)
{
  dt_introspection_field_t *f = NULL;
  char *p = session_field_in(mod, base, !g_strcmp0(name, FILES_LUT) ? "filepath" : "filename", &f, err);
  if(p) *size = f->Array.count;
  return p;
}

// darktable's _check_extension of lut3d.c, without gmz
static gboolean _lut_ext(const char *name)
{
  const char *dot = strrchr(name, '.');
  if(!dot) return FALSE;
  return !g_ascii_strcasecmp(dot, ".png") || !g_ascii_strcasecmp(dot, ".cube") || !g_ascii_strcasecmp(dot, ".3dl");
}

// watermark.c _load_watermarks
static gboolean _marker_ext(const char *name)
{
  const char *dot = strrchr(name, '.');
  return dot && (!g_ascii_strcasecmp(dot, ".svg") || !g_ascii_strcasecmp(dot, ".png"));
}

static void _unix_separators(char *path)
{
  for(char *c = path; *c; c++)
    if(*c == '\\') *c = '/';
}

// lut3d.c _filepath_is_safe: no part of the path may go up a folder
static gboolean _lut_safe(const char *path)
{
  gchar **parts = g_strsplit_set(path, "/\\", -1);
  gboolean safe = TRUE;
  for(int i = 0; parts[i]; i++)
    if(!g_strcmp0(parts[i], "..")) safe = FALSE;
  g_strfreev(parts);
  return safe;
}

static GList *_sorted_names(const char *dir, gboolean (*wanted)(const char *))
{
  GList *names = NULL;
  GDir *d = g_dir_open(dir, 0, NULL);
  if(d)
  {
    const gchar *n;
    while((n = g_dir_read_name(d)))
      if(wanted(n)) names = g_list_prepend(names, g_strdup(n));
    g_dir_close(d);
  }
  return g_list_sort(names, (GCompareFunc)g_strcmp0);
}

// the relative path of the LUT file under `dir` (relative to `root`) whose
// hash is `hash`, found by walking the folder
static gchar *_find_lut(const char *root, const char *rel, const double hash, int depth, int *budget)
{
  gchar *dir = *rel ? g_build_filename(root, rel, NULL) : g_strdup(root);
  GDir *d = g_dir_open(dir, 0, NULL);
  gchar *found = NULL;
  const gchar *n;
  while(d && !found && (n = g_dir_read_name(d)) && (*budget)-- > 0)
  {
    gchar *sub = *rel ? g_build_filename(rel, n, NULL) : g_strdup(n);
    gchar *full = g_build_filename(root, sub, NULL);
    if(g_file_test(full, G_FILE_TEST_IS_DIR))
    {
      if(depth < LUT_MAX_DEPTH) found = _find_lut(root, sub, hash, depth + 1, budget);
    }
    else if(_lut_ext(n))
    {
      _unix_separators(sub);
      if(_hash(sub) == hash) found = g_strdup(sub);
    }
    g_free(full);
    g_free(sub);
  }
  if(d) g_dir_close(d);
  g_free(dir);
  return found;
}

// the watermark folders in darktable's order: the data folder, then the user's
static void _marker_dirs(gchar **data, gchar **config)
{
  gchar datadir[PATH_MAX] = { 0 }, configdir[PATH_MAX] = { 0 };
  dt_loc_get_datadir(datadir, sizeof(datadir));
  dt_loc_get_user_config_dir(configdir, sizeof(configdir));
  *data = g_build_filename(datadir, "watermarks", NULL);
  *config = g_build_filename(configdir, "watermarks", NULL);
}

gboolean files_read(dt_iop_module_t *mod, const char *name, const gboolean from_defaults, double *num,
                    char **err)
{
  size_t size = 0;
  const char *text = _name_param(mod, from_defaults ? mod->default_params : mod->params, name, &size, err);
  if(!text) return FALSE;
  gchar *copy = g_strndup(text, strnlen(text, size));
  *num = *copy ? _hash(copy) : 0.0;
  g_free(copy);
  return TRUE;
}

gboolean files_write(dt_iop_module_t *mod, const char *name, const double num, char **err)
{
  size_t size = 0;
  char *text = _name_param(mod, mod->params, name, &size, err);
  if(!text) return FALSE;
  gchar *chosen = NULL;
  if(num == 0.0)
    chosen = g_strdup("");
  else if(!g_strcmp0(name, FILES_LUT))
  {
    gchar *root = dt_conf_get_string(LUT_DEF_PATH);
    int budget = LUT_MAX_FILES;
    if(*root) chosen = _find_lut(root, "", num, 0, &budget);
    g_free(root);
    if(!chosen) *err = g_strdup("LUT file not found in the LUT folder");
  }
  else
  {
    gchar *dirs[2];
    _marker_dirs(&dirs[0], &dirs[1]);
    for(int k = 0; k < 2 && !chosen; k++)
    {
      GList *names = _sorted_names(dirs[k], _marker_ext);
      for(GList *l = names; l && !chosen; l = g_list_next(l))
        if(_hash(l->data) == num) chosen = g_strdup(l->data);
      g_list_free_full(names, g_free);
    }
    g_free(dirs[0]);
    g_free(dirs[1]);
    if(!chosen) *err = g_strdup("watermark marker not found");
  }
  if(!chosen) return FALSE;
  if(strlen(chosen) >= size)
  {
    *err = g_strdup_printf("'%s' is too long to store", chosen);
    g_free(chosen);
    return FALSE;
  }
  // dt_strlcpy_to_fixed: the rest of the array is zeroed, so params compare
  // and hash the same
  memset(text, 0, size);
  memcpy(text, chosen, strlen(chosen));
  g_free(chosen);
  return TRUE;
}

static void _file_entry(JsonBuilder *b, const char *path, const char *label)
{
  json_builder_begin_object(b);
  engine_add_string(b, "path", path);
  if(label) engine_add_string(b, "label", label);
  engine_add_double(b, "hash", _hash(path));
  json_builder_end_object(b);
}

static gboolean _names_lut(dt_iop_module_t *mod)
{
  if(!files_is_field(mod, FILES_LUT)) return FALSE;
  size_t size = 0;
  char *err = NULL;
  const char *text = _name_param(mod, mod->params, FILES_LUT, &size, &err);
  g_free(err);
  return text && *text;
}

// lut3d.c: _update_filepath_combobox, _button_clicked and gui_update. With
// `folder` the LUT folder preference is set first (the app's, which lut3d's
// process reads with dt_conf too). The reply is the folder (empty when none
// is set, which only a cleared preference gives: darktable then disables the chooser), the instance's current file
// (or the one `pick`, an absolute path from the file dialog, names) with its
// hash and whether it exists, and the files next to it, as darktable lists
// them: the current file's folder, nothing while no file is chosen
// TRUE when the open photo names a LUT file, so what it renders may differ.
// lut3d's commit reads the file only when its name changes (lut3d.c,
// commit_params), so the pipes' nodes are made again and what they kept from
// the module on is dropped
gboolean files_set_lut_folder(const char *folder)
{
  // none given is darktable's default for the preference, the home folder
  gchar *next = folder && *folder ? g_strdup(folder) : dt_loc_get_home_dir(NULL);
  gchar *was = dt_conf_get_string(LUT_DEF_PATH);
  const gboolean same = !g_strcmp0(next, was);
  if(!same) dt_conf_set_string(LUT_DEF_PATH, next);
  g_free(next);
  g_free(was);
  if(same || !_s.open) return FALSE;
  int order = INT_MAX;
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *mod = l->data;
    if(_names_lut(mod)) order = MIN(order, mod->iop_order);
  }
  if(order == INT_MAX) return FALSE;
  masks_invalidate_from(order, "lut folder ");
  _s.iop_gen++;
  session_changed(DT_DEV_PIPE_REMOVE);
  return TRUE;
}

// whether a module's settings name a file that only this computer may have, or
// one it lacks, so that another computer could render the edit otherwise
static gboolean _params_need_file(const char *op, void *params, const int size, const int version)
{
  // a picture, a mark or a mask in a file of its own: where it is, and what
  // is in it, is this computer's alone
  if(!strcmp(op, "watermark") || !strcmp(op, "overlay") || !strcmp(op, "rasterfile")) return TRUE;
  const gboolean color = !strcmp(op, "colorin") || !strcmp(op, "colorout");
  const gboolean lut = !strcmp(op, "lut3d"), film = !strcmp(op, "spektrafilm");
  if(!color && !lut && !film) return FALSE;
  const dt_iop_module_so_t *so = dt_iop_get_module_so(op);
  // settings of another version of the module cannot be read by name here
  if(!so || !so->get_p || !params || version != so->version()) return TRUE;
  const dt_introspection_t *in = so->get_introspection ? so->get_introspection() : NULL;
  if(!in || (size_t)size < in->size) return TRUE;
  if(color)
  {
    const dt_colorspaces_color_profile_type_t *type = so->get_p(params, "type");
    return !type || *type == DT_COLORSPACE_FILE;
  }
  if(film)
  {
    const uint32_t *pack = so->get_p(params, "pack_hash");
    char dir[PATH_MAX] = { 0 };
    // an edit from before packs had an identity is rendered with what is installed
    return !pack || !*pack || !sf_fetch_pack_dir_for_pack_hash(*pack, dir, sizeof dir);
  }
  const int *inside = so->get_p(params, "nb_keypoints");
  if(inside && *inside > 0) return FALSE; // the LUT is in the settings
  const char *name = so->get_p(params, "filepath");
  if(!name) return TRUE;
  if(!*name) return FALSE;
  gchar *root = dt_conf_get_string(LUT_DEF_PATH);
  gchar *full = root && *root ? g_build_filename(root, name, NULL) : NULL;
  const gboolean there = full && g_file_test(full, G_FILE_TEST_EXISTS);
  g_free(full);
  g_free(root);
  return !there;
}

// whether the photo's edit, as its history renders, needs such a file. the
// database alone is read, on any thread
gboolean files_edit_needs_file(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT operation, op_params, module, enabled, MAX(num) FROM main.history"
                              " WHERE imgid = ?1 AND num < (SELECT history_end FROM main.images WHERE id = ?1)"
                              " GROUP BY operation, multi_priority",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  gboolean needs = FALSE;
  while(!needs && sqlite3_step(stmt) == SQLITE_ROW)
  {
    const char *op = (const char *)sqlite3_column_text(stmt, 0);
    if(!op || !sqlite3_column_int(stmt, 3)) continue;
    const int size = sqlite3_column_bytes(stmt, 1);
    // a copy: get_p takes settings it may write
    void *params = size > 0 ? g_malloc(size) : NULL;
    if(params) memcpy(params, sqlite3_column_blob(stmt, 1), size);
    needs = _params_need_file(op, params, size, sqlite3_column_int(stmt, 2));
    g_free(params);
  }
  sqlite3_finalize(stmt);
  return needs;
}

// the LUT folder is in no params: a frame that uses a LUT takes it into its
// identity (session_frame_hash)
dt_hash_t files_frame_hash(dt_hash_t hash)
{
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *mod = l->data;
    if(!mod->enabled || !_names_lut(mod)) continue;
    gchar *folder = dt_conf_get_string(LUT_DEF_PATH);
    hash = dt_hash(hash, folder, strlen(folder));
    g_free(folder);
    break;
  }
  return hash;
}

gboolean files_lut(JsonObject *req, JsonBuilder *b, char **err)
{
  if(json_object_has_member(req, "folder"))
    files_set_lut_folder(json_object_get_string_member_with_default(req, "folder", ""));
  gchar *root = dt_conf_get_string(LUT_DEF_PATH);
  gchar *current = NULL;
  const char *pick = json_object_get_string_member_with_default(req, "pick", NULL);
  if(pick && *pick)
  {
    // _button_clicked: only a file inside the folder is taken
    if(!*root)
    {
      *err = g_strdup("LUT root folder not defined");
      g_free(root);
      return FALSE;
    }
    // both resolved, so a link or a .. cannot lead out of the folder
    gchar *base = g_realpath(root), *file = g_realpath(pick);
    gchar *prefix = g_strconcat(base ? base : root, G_DIR_SEPARATOR_S, NULL);
    if(!file || !g_str_has_prefix(file, prefix) || !_lut_safe(file + strlen(prefix)))
      *err = g_strdup("select file outside LUT root folder is not allowed");
    else if(!_lut_ext(file) || !g_file_test(file, G_FILE_TEST_IS_REGULAR))
      *err = g_strdup("not a LUT file: use a png (hald CLUT), cube or 3dl file");
    else
    {
      current = g_strdup(file + strlen(prefix));
      _unix_separators(current);
    }
    g_free(base);
    g_free(file);
    g_free(prefix);
    if(!current)
    {
      g_free(root);
      return FALSE;
    }
  }
  else
  {
    dt_iop_module_t *mod = session_module_at("lut3d", (int)json_object_get_int_member_with_default(req, "priority", 0), err);
    if(!mod)
    {
      g_free(root);
      return FALSE;
    }
    size_t size = 0;
    const char *text = _name_param(mod, mod->params, FILES_LUT, &size, err);
    if(!text)
    {
      g_free(root);
      return FALSE;
    }
    current = g_strndup(text, strnlen(text, size));
    // gui_update lists nothing for a path that goes up a folder
    if(!_lut_safe(current)) *current = '\0';
  }

  engine_add_string(b, "folder", root);
  engine_add_string(b, "current", current);
  engine_add_double(b, "current_hash", *current ? _hash(current) : 0.0);
  gchar *full = *root && *current ? g_build_filename(root, current, NULL) : NULL;
  engine_add_bool(b, "exists", full && g_file_test(full, G_FILE_TEST_EXISTS));
  json_builder_set_member_name(b, "files");
  json_builder_begin_array(b);
  if(*root && *current)
  {
    gchar *rel = g_path_get_dirname(current);
    gchar *folder = g_build_filename(root, rel, NULL);
    GList *names = _sorted_names(folder, _lut_ext);
    for(GList *l = names; l; l = g_list_next(l))
    {
      gchar *path = strcmp(rel, ".") ? g_build_filename(rel, l->data, NULL) : g_strdup(l->data);
      _unix_separators(path);
      _file_entry(b, path, NULL);
      g_free(path);
    }
    g_list_free_full(names, g_free);
    g_free(rel);
    g_free(folder);
  }
  json_builder_end_array(b);
  g_free(full);
  g_free(current);
  g_free(root);
  return TRUE;
}

// watermark.c: _refresh_watermarks and _load_watermarks, the markers of the
// data folder then the user's, each sorted by name, shown as "name (ext)";
// `dirs` are the two folders, for the tooltip
gboolean files_watermarks(JsonBuilder *b, char **err)
{
  gchar *dirs[2];
  _marker_dirs(&dirs[0], &dirs[1]);
  json_builder_set_member_name(b, "markers");
  json_builder_begin_array(b);
  for(int k = 0; k < 2; k++)
  {
    GList *names = _sorted_names(dirs[k], _marker_ext);
    for(GList *l = names; l; l = g_list_next(l))
    {
      const char *file = l->data, *dot = strrchr(file, '.');
      gchar *label = g_strdup_printf("%.*s (%s)", (int)(dot - file), file, dot + 1);
      _file_entry(b, file, label);
      g_free(label);
    }
    g_list_free_full(names, g_free);
  }
  json_builder_end_array(b);
  json_builder_set_member_name(b, "dirs");
  json_builder_begin_array(b);
  json_builder_add_string_value(b, dirs[0]);
  json_builder_add_string_value(b, dirs[1]);
  json_builder_end_array(b);
  g_free(dirs[0]);
  g_free(dirs[1]);
  return TRUE;
}

// overlay.c: the photo a Composite card puts over this one. darktable sets it
// by dropping a thumbnail on the card (_on_drag_data_received): the dropped
// imgid is refused when that photo's own overlays, directly or through other
// photos, include this one (dt_overlay_used_by); otherwise the old record is
// removed, the new one recorded (dt_overlay_record, the library's overlay
// table that the check reads), and the module's `imgid` and `filename` (the
// photo's full path, zero-filled so the params hash the same) are set. A
// card's `imgid` write is that drop; 0 clears it as gui_reset does. The
// photo being open is no bar: overlay.c renders it without this module
gboolean files_overlay_write(dt_iop_module_t *mod, const double num, char **err)
{
  dt_introspection_field_t *f = NULL, *g = NULL;
  int *imgid = session_field_in(mod, mod->params, "imgid", &f, err);
  char *name = imgid ? session_field_in(mod, mod->params, "filename", &g, err) : NULL;
  if(!imgid || !name) return FALSE;
  const dt_imgid_t target = mod->dev->image_storage.id;
  const dt_imgid_t chosen = (dt_imgid_t)num;
  if(num != (double)chosen || chosen < 0)
  {
    *err = g_strdup("not a photo id");
    return FALSE;
  }
  if(dt_is_valid_imgid(chosen))
  {
    if(!dt_image_exists(chosen))
    {
      *err = g_strdup_printf("image %d does not exist", chosen);
      return FALSE;
    }
    if(dt_overlay_used_by(chosen, target))
    {
      *err = g_strdup_printf("cannot use image %d as an overlay as it is using the current image as an "
                             "overlay, directly or indirectly", chosen);
      return FALSE;
    }
  }
  if(dt_is_valid_imgid(*imgid)) dt_overlay_remove(target, *imgid);
  memset(name, 0, g->Array.count);
  if(dt_is_valid_imgid(chosen))
  {
    dt_overlay_record(target, chosen);
    dt_image_full_path(chosen, name, g->Array.count, NULL);
  }
  *imgid = dt_is_valid_imgid(chosen) ? chosen : NO_IMGID;
  return TRUE;
}

// the library's overlay table for `imgid` as its saved history has it, which
// the cycle check above reads: darktable's dt_overlay_add_from_history() after
// a paste. Not called itself: it tests the op_params pointer for a valid id
// rather than the id (common/overlay.c, dt_is_valid_imgid(overlay_id)), so a
// card with no photo records image 0 and dt_tag_attach() crashes on it
void files_overlay_sync(const dt_imgid_t imgid)
{
  const dt_iop_module_so_t *overlay = dt_iop_get_module_so("overlay");
  if(!overlay) return;
  dt_overlays_remove(imgid);
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT op_params FROM main.history WHERE imgid = ?1 AND operation = 'overlay'",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    const dt_imgid_t *other = overlay->get_p(sqlite3_column_blob(stmt, 0), "imgid");
    if(other && dt_is_valid_imgid(*other)) dt_overlay_record(imgid, *other);
  }
  sqlite3_finalize(stmt);
}

// ------------------------------------------------ external raster masks (rasterfile.c)
// Immage runs with write_sidecar_files="never" (main.c), so dt_dtdata_enabled()
// is FALSE and dt_dtdata_write_gray() refuses. Resolve the sidecar path and
// write via dt_dtdata_file_write_gray() under session_dtdata_lock (matching
// ai.c:_pixels_json).

#define _RASTERFILE_MAXFILE 2048
#define _RASTERFILE_MAX_PIXELS ((size_t)256 << 20)

typedef enum _rasterfile_mode_t
{
  _RASTERFILE_MODE_RED = 1,
  _RASTERFILE_MODE_GREEN = 2,
  _RASTERFILE_MODE_BLUE = 4,
  _RASTERFILE_MODE_ALL = 7,
} _rasterfile_mode_t;

typedef struct _rasterfile_params_t
{
  _rasterfile_mode_t mode;
  char path[_RASTERFILE_MAXFILE];
  char file[_RASTERFILE_MAXFILE];
  char entry[DT_DTDATA_ENTRY_LEN];
  int entry_kind;
  int entry_origin;
  int entry_width;
  int entry_height;
  int entry_bpc;
  char entry_producer[DT_DTDATA_PRODUCER_LEN];
} _rasterfile_params_t;

static dt_iop_module_t *_rasterfile_mod(const int priority, char **err)
{
  dt_iop_module_t *mod = session_module_at("rasterfile", priority, err);
  if(!mod) return NULL;
  if(!mod->params || mod->params_size != sizeof(_rasterfile_params_t))
  {
    *err = g_strdup("unexpected rasterfile parameter layout");
    return NULL;
  }
  return mod;
}

static void _rasterfile_info_json(const dt_iop_module_t *mod, JsonBuilder *b)
{
  const _rasterfile_params_t *p = (const _rasterfile_params_t *)mod->params;
  gchar *entry = g_strndup(p->entry, strnlen(p->entry, sizeof(p->entry)));
  gchar *path = g_strndup(p->path, strnlen(p->path, sizeof(p->path)));
  gchar *file = g_strndup(p->file, strnlen(p->file, sizeof(p->file)));
  gchar *producer = g_strndup(p->entry_producer, strnlen(p->entry_producer, sizeof(p->entry_producer)));
  const gboolean has_entry = entry[0] != '\0';
  const gboolean has_folder = !has_entry && path[0] != '\0' && file[0] != '\0';
  const gboolean has_source = has_entry || has_folder;
  const char *kind = has_entry ? "entry" : has_folder ? "folder" : "none";
  gboolean present = FALSE;
  if(has_entry)
  {
    char image_path[PATH_MAX] = { 0 };
    gboolean from_cache = FALSE;
    dt_image_full_path(_s.imgid, image_path, sizeof(image_path), &from_cache);
    if(image_path[0] && !drives_path_held(image_path))
    {
      char sidecar[PATH_MAX] = { 0 };
      dt_dtdata_path(_s.imgid, sidecar, sizeof(sidecar));
      if(sidecar[0] && !drives_path_held(sidecar))
      {
        GList *entries = dt_dtdata_file_list_entries(sidecar);
        present = g_list_find_custom(entries, entry, (GCompareFunc)g_strcmp0) != NULL;
        g_list_free_full(entries, g_free);
      }
    }
  }
  engine_add_bool(b, "has_source", has_source);
  engine_add_string(b, "kind", kind);
  engine_add_string(b, "entry", has_entry ? entry : "");
  engine_add_int(b, "width", has_entry ? p->entry_width : 0);
  engine_add_int(b, "height", has_entry ? p->entry_height : 0);
  engine_add_int(b, "bpc", has_entry ? p->entry_bpc : 0);
  engine_add_string(b, "producer", has_entry ? producer : "");
  engine_add_bool(b, "present", present);
  engine_add_string(b, "folder_file", has_folder ? file : "");
  g_free(entry);
  g_free(path);
  g_free(file);
  g_free(producer);
}

static float *_read_rasterfile_plane(const char *filename, const _rasterfile_mode_t mode,
                                     int *swidth, int *sheight, int *sbpc, char **err)
{
  *swidth = 0;
  *sheight = 0;
  *sbpc = 8;
  if(!filename || !filename[0])
  {
    *err = g_strdup("no raster mask file given");
    return NULL;
  }

  const char *extension = g_strrstr(filename, ".");
  const gboolean is_png = extension && !g_ascii_strcasecmp(extension, ".png");
  if(is_png)
  {
    dt_imageio_png_t png;
    if(!dt_imageio_png_read_header(filename, &png))
    {
      *err = g_strdup_printf("can't read raster mask file '%s'", filename);
      return NULL;
    }
    const size_t rowbytes = png_get_rowbytes(png.png_ptr, png.info_ptr);
    const size_t expected_row = (size_t)png.width * (png.bit_depth < 16 ? 3 : 6);
    if(png.width <= 0 || png.height <= 0
       || (size_t)png.width * (size_t)png.height > _RASTERFILE_MAX_PIXELS
       || rowbytes < expected_row)
    {
      fclose(png.f);
      png_destroy_read_struct(&png.png_ptr, &png.info_ptr, NULL);
      *err = g_strdup_printf("can't read raster mask file '%s'", filename);
      return NULL;
    }
    uint8_t *buf = dt_alloc_aligned((size_t)png.height * rowbytes);
    if(!buf)
    {
      fclose(png.f);
      png_destroy_read_struct(&png.png_ptr, &png.info_ptr, NULL);
      *err = g_strdup_printf("can't read raster mask file '%s'", filename);
      return NULL;
    }
    if(!dt_imageio_png_read_image(&png, buf))
    {
      dt_free_align(buf);
      *err = g_strdup_printf("can't read raster mask file '%s'", filename);
      return NULL;
    }
    const int width = png.width;
    const int height = png.height;
    float *mask = dt_iop_image_alloc(width, height, 1);
    if(!mask)
    {
      dt_free_align(buf);
      *err = g_strdup_printf("can't read raster mask file '%s'", filename);
      return NULL;
    }
    if(png.bit_depth < 16)
    {
      const float normalizer = 1.0f / 255.0f;
      DT_OMP_FOR()
      for(size_t k = 0; k < (size_t)width * height; k++)
      {
        const size_t base = 3 * k;
        float val = 0.0f;
        if(mode & _RASTERFILE_MODE_RED) val = MAX(val, buf[base] * normalizer);
        if(mode & _RASTERFILE_MODE_GREEN) val = MAX(val, buf[base + 1] * normalizer);
        if(mode & _RASTERFILE_MODE_BLUE) val = MAX(val, buf[base + 2] * normalizer);
        mask[k] = CLIP(val);
      }
    }
    else
    {
      const float normalizer = 1.0f / 65535.0f;
      DT_OMP_FOR()
      for(size_t k = 0; k < (size_t)width * height; k++)
      {
        const size_t base = 6 * k;
        const float red = (buf[base] * 256.0f + buf[base + 1]) * normalizer;
        const float green = (buf[base + 2] * 256.0f + buf[base + 3]) * normalizer;
        const float blue = (buf[base + 4] * 256.0f + buf[base + 5]) * normalizer;
        float val = 0.0f;
        if(mode & _RASTERFILE_MODE_RED) val = MAX(val, red);
        if(mode & _RASTERFILE_MODE_GREEN) val = MAX(val, green);
        if(mode & _RASTERFILE_MODE_BLUE) val = MAX(val, blue);
        mask[k] = CLIP(val);
      }
    }
    dt_free_align(buf);
    *swidth = width;
    *sheight = height;
    *sbpc = png.bit_depth == 16 ? 16 : 8;
    return mask;
  }

  int width = 0, height = 0, channels = 0, error = 0;
  float *image = dt_read_pfm(filename, &error, &width, &height, &channels, 3);
  if(!image || error || width <= 0 || height <= 0
     || (size_t)width * (size_t)height > _RASTERFILE_MAX_PIXELS)
  {
    dt_free_align(image);
    *err = g_strdup_printf("can't read raster mask file '%s'", filename);
    return NULL;
  }
  float *mask = dt_iop_image_alloc(width, height, 1);
  if(!mask)
  {
    dt_free_align(image);
    *err = g_strdup_printf("can't read raster mask file '%s'", filename);
    return NULL;
  }
  DT_OMP_FOR()
  for(size_t k = 0; k < (size_t)width * height; k++)
  {
    float val = 0.0f;
    if(mode & _RASTERFILE_MODE_RED) val = MAX(val, image[k * 3]);
    if(mode & _RASTERFILE_MODE_GREEN) val = MAX(val, image[k * 3 + 1]);
    if(mode & _RASTERFILE_MODE_BLUE) val = MAX(val, image[k * 3 + 2]);
    mask[k] = CLIP(val);
  }
  *swidth = width;
  *sheight = height;
  *sbpc = 16;
  dt_free_align(image);
  return mask;
}

gboolean files_rasterfile_info(const int priority, JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = _rasterfile_mod(priority, err);
  if(!mod) return FALSE;
  _rasterfile_info_json(mod, b);
  return TRUE;
}

gboolean files_rasterfile_import(const int priority, const char *path, JsonBuilder *b, char **err)
{
  if(!path || !*path)
  {
    *err = g_strdup("no raster mask file given");
    return FALSE;
  }
  dt_iop_module_t *mod = _rasterfile_mod(priority, err);
  if(!mod) return FALSE;
  if(drives_path_held(path))
  {
    *err = g_strdup("the raster mask file's drive is not answering");
    return FALSE;
  }
  char image_path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(_s.imgid, image_path, sizeof(image_path), &from_cache);
  if(image_path[0] && drives_path_held(image_path))
  {
    *err = g_strdup("the photo's drive is not answering");
    return FALSE;
  }
  _rasterfile_params_t *p = (_rasterfile_params_t *)mod->params;
  int width = 0, height = 0, bpc = 8;
  float *mask = _read_rasterfile_plane(path, p->mode, &width, &height, &bpc, err);
  if(!mask) return FALSE;
  dt_dtdata_ref_t ref = { { 0 } };
  char sidecar[PATH_MAX] = { 0 };
  dt_dtdata_path(_s.imgid, sidecar, sizeof(sidecar));
  if(!sidecar[0] || drives_path_held(sidecar))
  {
    dt_free_align(mask);
    *err = g_strdup("cannot write the raster mask sidecar for this image");
    return FALSE;
  }
  eng_lock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  const gboolean ok = dt_dtdata_file_write_gray(sidecar, DT_DTDATA_KIND_MASK, DT_DTDATA_ORIGIN_AUTHORITATIVE,
                                                 "rasterfile import", mask, width, height, bpc, &ref);
  eng_unlock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  dt_free_align(mask);
  if(!ok)
  {
    *err = g_strdup("cannot write the raster mask sidecar for this image");
    return FALSE;
  }
  memset(p->entry, 0, sizeof(p->entry));
  g_strlcpy(p->entry, ref.entry, sizeof(p->entry));
  p->entry_kind = ref.kind;
  p->entry_origin = ref.origin;
  p->entry_width = ref.width;
  p->entry_height = ref.height;
  p->entry_bpc = ref.bpc;
  memset(p->entry_producer, 0, sizeof(p->entry_producer));
  g_strlcpy(p->entry_producer, ref.producer, sizeof(p->entry_producer));
  memset(p->path, 0, sizeof(p->path));
  memset(p->file, 0, sizeof(p->file));
  mod->enabled = TRUE;
  dt_dev_add_history_item_ext(&_s.dev, mod, mod->enabled, TRUE);
  _s.dev.history_last_module = mod;
  session_changed(DT_DEV_PIPE_TOP_CHANGED);
  _rasterfile_info_json(mod, b);
  return TRUE;
}

gboolean files_rasterfile_clear(const int priority, JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = _rasterfile_mod(priority, err);
  if(!mod) return FALSE;
  _rasterfile_params_t *p = (_rasterfile_params_t *)mod->params;
  memset(p->path, 0, sizeof(p->path));
  memset(p->file, 0, sizeof(p->file));
  memset(p->entry, 0, sizeof(p->entry));
  p->entry_kind = 0;
  p->entry_origin = 0;
  p->entry_width = 0;
  p->entry_height = 0;
  p->entry_bpc = 0;
  memset(p->entry_producer, 0, sizeof(p->entry_producer));
  dt_dev_add_history_item_ext(&_s.dev, mod, mod->enabled, TRUE);
  if(mod->enabled) _s.dev.history_last_module = mod;
  session_changed(DT_DEV_PIPE_TOP_CHANGED);
  _rasterfile_info_json(mod, b);
  return TRUE;
}

// ------------------------------------- generative removal Apply (design rev 4)
// The naming, reservation, publication and sweep helpers of the generative
// removal Apply flow (notes/lama-apply-editable-design.md, "Naming, import
// and unchanged history inheritance"). The Rust layer shares the hash and
// the names (export_cmds.rs, remove_hash): the first 16 hexadecimal
// characters of the SHA-256 over the absolute target path, so both sides
// name the same hidden reservation and temp for a target. The reservation
// carries no job id or target text: one per target, so its exclusive
// creation itself excludes a concurrent same-target Apply, and the fixed
// short name cannot regress NAME_MAX.

#define _REMOVE_PREFIX ".immage-remove-"
// one hour, mirroring _merge_preview_sweep (export.c)
#define _REMOVE_SWEEP_SECONDS 3600
#ifndef NAME_MAX
#define NAME_MAX 255
#endif

gboolean files_remove_hash(const char *target, char hash[FILES_REMOVE_HASH_LEN + 1])
{
  if(!target || !*target) return FALSE;
  gchar *sum = g_compute_checksum_for_data(G_CHECKSUM_SHA256, (const guchar *)target, (gssize)strlen(target));
  if(!sum) return FALSE;
  memcpy(hash, sum, FILES_REMOVE_HASH_LEN);
  hash[FILES_REMOVE_HASH_LEN] = '\0';
  g_free(sum);
  return TRUE;
}

// a hidden sibling of `target`, `.immage-remove-<hash><tail>`, or NULL when
// the target has no hash or the derived name would not fit NAME_MAX
static gchar *_remove_sibling(const char *target, const char *tail)
{
  char hash[FILES_REMOVE_HASH_LEN + 1];
  if(!files_remove_hash(target, hash)) return NULL;
  gchar *dir = g_path_get_dirname(target);
  gchar *name = g_strdup_printf("%s%s%s", _REMOVE_PREFIX, hash, tail);
  gchar *path = strlen(name) <= NAME_MAX ? g_build_filename(dir, name, NULL) : NULL;
  g_free(name);
  g_free(dir);
  return path;
}

gchar *files_remove_reservation_path(const char *target)
{
  return _remove_sibling(target, ".reserve");
}

gchar *files_remove_part_path(const char *target, const char *job)
{
  if(!job || !*job) return NULL;
  gchar *tail = g_strdup_printf("-%s.part", job);
  gchar *path = _remove_sibling(target, tail);
  g_free(tail);
  return path;
}

gboolean files_remove_target_name_valid(const char *target, char **err)
{
  gboolean ok = FALSE;
  if(!target || !*target)
    *err = g_strdup("no removal target given");
  else
  {
    gchar *base = g_path_get_basename(target);
    const size_t n = strlen(base);
    if(n > NAME_MAX)
      *err = g_strdup_printf("the removal target's name is too long: %s (%d bytes, the limit is %d)",
                             base, (int)n, NAME_MAX);
    else if(n + strlen(".xmp") > NAME_MAX)
      *err = g_strdup_printf("the removal target's sidecar name is too long: %s.xmp (%d bytes, the limit is %d)",
                             base, (int)(n + strlen(".xmp")), NAME_MAX);
    else
      ok = TRUE;
    g_free(base);
  }
  return ok;
}

// the exact sweep globs: `.immage-remove-` + 16 hex + `.reserve`, or the
// same + `-<job>` + `.part` with a non-empty, dot-free job. Nothing else
// matches: regular export temps are `.immage-<hash>.part` (no `remove-`),
// and a name carrying job or target text instead of the fixed hash is left
// alone rather than guessed at
static gboolean _remove_sweep_name(const char *name)
{
  const size_t prefix = strlen(_REMOVE_PREFIX);
  if(strncmp(name, _REMOVE_PREFIX, prefix)) return FALSE;
  const char *p = name + prefix;
  if(strlen(p) < FILES_REMOVE_HASH_LEN) return FALSE;
  for(int i = 0; i < FILES_REMOVE_HASH_LEN; i++)
    if(!g_ascii_isxdigit(p[i])) return FALSE;
  p += FILES_REMOVE_HASH_LEN;
  if(!strcmp(p, ".reserve")) return TRUE;
  if(*p++ != '-') return FALSE;
  const size_t rest = strlen(p), part = strlen(".part");
  if(rest <= part || strcmp(p + rest - part, ".part")) return FALSE;
  for(const char *c = p; c < p + rest - part; c++)
    if(*c == '.' || *c == '/') return FALSE;
  return TRUE;
}

int files_remove_sweep(const char *dir)
{
  GDir *listing = g_dir_open(dir, 0, NULL);
  if(!listing) return 0;
  const gint64 now = g_get_real_time() / G_USEC_PER_SEC;
  int removed = 0;
  for(const gchar *name; (name = g_dir_read_name(listing));)
  {
    if(!_remove_sweep_name(name)) continue;
    gchar *path = g_build_filename(dir, name, NULL);
    GStatBuf st;
    // a directory of that name is never removed: g_unlink refuses it
    if(!g_stat(path, &st) && now - (gint64)st.st_mtime > _REMOVE_SWEEP_SECONDS)
      if(!g_unlink(path)) removed++;
    g_free(path);
  }
  g_dir_close(listing);
  return removed;
}

// how a no-replace rename came out
typedef enum _publish_rename_t
{
  _RENAME_OK,           // published
  _RENAME_EXISTS,       // the target exists; it was never replaced
  _RENAME_UNSUPPORTED,  // the drive rejects the no-replace flags; try the copy
  _RENAME_ERROR         // a real error, message in `err`
} _publish_rename_t;

#if !defined(_WIN32)
static _publish_rename_t _rename_failed(const char *from, const char *to, const int error, char **err)
{
  *err = g_strdup_printf("cannot publish %s as %s: %s", from, to, g_strerror(error));
  return _RENAME_ERROR;
}
#endif

// rename `from` to `to` without replacing an existing `to`, mirroring
// move_cmds.rs rename_no_replace: Linux renameat2(RENAME_NOREPLACE) with a
// hard-link fallback for FUSE drives that reject the flag, macOS
// renamex_np(RENAME_EXCL), Windows MoveFileW (which fails when `to` exists)
static _publish_rename_t _rename_no_replace(const char *from, const char *to, char **err)
{
#if defined(__linux__)
  if(renameat2(AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE) == 0) return _RENAME_OK;
  const int error = errno;
  if(error == EEXIST) return _RENAME_EXISTS;
  if(error != EINVAL && error != ENOSYS && error != EOPNOTSUPP)
    return _rename_failed(from, to, error, err);
  // FUSE drives such as ntfs-3g reject the flag with EINVAL. a hard link
  // fails with EEXIST rather than replacing, so link and unlink stands in
  // for files; drives without links keep the original error and fall to the
  // verified copy below, as the Rust layer does
  GStatBuf st;
  if(g_stat(from, &st) || !S_ISREG(st.st_mode)) return _RENAME_UNSUPPORTED;
  if(link(from, to) != 0)
    return errno == EEXIST ? _RENAME_EXISTS : _RENAME_UNSUPPORTED;
  if(g_unlink(from) != 0)
  {
    g_unlink(to); // roll the link back; the copy fallback recreates the target
    return _RENAME_UNSUPPORTED;
  }
  return _RENAME_OK;
#elif defined(__APPLE__)
  if(renamex_np(from, to, RENAME_EXCL) == 0) return _RENAME_OK;
  const int error = errno;
  if(error == EEXIST) return _RENAME_EXISTS;
  // macOS SMB rejects RENAME_EXCL with ENOTSUP; the verified copy below
  // still protects a destination that appeared after confirmation
  if(error == ENOTSUP || error == EINVAL || error == ENOSYS || error == EOPNOTSUPP)
    return _RENAME_UNSUPPORTED;
  return _rename_failed(from, to, error, err);
#elif defined(_WIN32)
  gunichar2 *wfrom = g_utf8_to_utf16(from, -1, NULL, NULL, NULL);
  gunichar2 *wto = g_utf8_to_utf16(to, -1, NULL, NULL, NULL);
  const BOOL ok = wfrom && wto && MoveFileW((const wchar_t *)wfrom, (const wchar_t *)wto);
  const DWORD error = ok ? ERROR_SUCCESS : GetLastError();
  g_free(wfrom);
  g_free(wto);
  if(ok) return _RENAME_OK;
  // MoveFileW refuses to replace an existing target; like the Rust layer
  // there is no copy fallback on Windows
  if(error == ERROR_ALREADY_EXISTS || error == ERROR_FILE_EXISTS) return _RENAME_EXISTS;
  *err = g_strdup_printf("cannot publish %s as %s: Windows error %lu", from, to, (unsigned long)error);
  return _RENAME_ERROR;
#else
  // another POSIX: a hard link fails with EEXIST rather than replacing
  if(link(from, to) != 0)
  {
    const int error = errno;
    if(error == EEXIST) return _RENAME_EXISTS;
    if(error == EPERM || error == ENOTSUP || error == EOPNOTSUPP || error == ENOSYS)
      return _RENAME_UNSUPPORTED;
    return _rename_failed(from, to, error, err);
  }
  if(g_unlink(from) != 0)
  {
    g_unlink(to);
    return _RENAME_UNSUPPORTED;
  }
  return _RENAME_OK;
#endif
}

// the SHA-256 of a file's bytes as hex, or NULL when it cannot be read
static gchar *_sha256_file(const char *path)
{
  const int fd = g_open(path, O_RDONLY, 0);
  if(fd < 0) return NULL;
  GChecksum *sum = g_checksum_new(G_CHECKSUM_SHA256);
  guchar buf[64 * 1024];
  gboolean ok = TRUE;
  for(;;)
  {
    const gssize n = read(fd, buf, sizeof(buf));
    if(n < 0)
    {
      if(errno == EINTR) continue;
      ok = FALSE;
      break;
    }
    if(n == 0) break;
    g_checksum_update(sum, buf, (gssize)n);
  }
  close(fd);
  gchar *hex = ok ? g_strdup(g_checksum_get_string(sum)) : NULL;
  g_checksum_free(sum);
  return hex;
}

// flush a written file, or its folder, before and after publication. Best
// effort: filesystems that reject the sync still get atomic no-replace
// publication, which is the guarantee that matters here
static void _sync_best_effort(const char *path, const gboolean folder)
{
#if !defined(_WIN32)
  int flags = O_RDONLY;
#ifdef O_DIRECTORY
  if(folder) flags |= O_DIRECTORY;
#endif
  const int fd = g_open(path, flags, 0);
  if(fd < 0) return;
  fsync(fd);
  close(fd);
#endif
}

static void _sync_folder_of(const char *path)
{
  gchar *dir = g_path_get_dirname(path);
  _sync_best_effort(dir, TRUE);
  g_free(dir);
}

// the fallback for shares that reject the no-replace flags (macOS SMB,
// Linux FUSE drives without hard links): exclusive creation still protects
// a destination that appeared after confirmation, and the copy is verified
// by checksum before the temp is removed. an incomplete target is never
// left behind; on failure the temp stays for the caller to remove
static gboolean _publish_by_exclusive_copy(const char *temp, const char *target, char **err)
{
  gchar *msg = NULL;
  gchar *sum = _sha256_file(temp);
  if(!sum)
  {
    *err = g_strdup_printf("cannot publish %s: it cannot be read back to verify the copy", temp);
    return FALSE;
  }
  const int in = g_open(temp, O_RDONLY, 0);
  const int out = in < 0 ? -1 : g_open(target, O_WRONLY | O_CREAT | O_EXCL, 0666);
  if(out < 0)
  {
    const int error = errno;
    if(in >= 0) close(in);
    g_free(sum);
    if(error == EEXIST)
      *err = g_strdup_printf("cannot publish %s: %s already exists", temp, target);
    else
      *err = g_strdup_printf("cannot publish %s as %s: %s", temp, target, g_strerror(error));
    return FALSE;
  }
  gboolean ok = TRUE;
  int io_error = 0;
  guchar buf[64 * 1024];
  for(;;)
  {
    const gssize n = read(in, buf, sizeof(buf));
    if(n < 0)
    {
      if(errno == EINTR) continue;
      ok = FALSE;
      io_error = errno;
      break;
    }
    if(n == 0) break;
    gsize done = 0;
    while(done < (gsize)n)
    {
      const gssize w = write(out, buf + done, (gsize)n - done);
      if(w < 0 && errno == EINTR) continue;
      if(w <= 0)
      {
        // a zero write would spin forever; it is an error like any other
        ok = FALSE;
        io_error = w < 0 ? errno : EIO;
        break;
      }
      done += (gsize)w;
    }
    if(!ok) break;
  }
#if !defined(_WIN32)
  fsync(out); // best effort: the re-read below verifies the content
#endif
  close(in);
  if(close(out) != 0 && ok)
  {
    ok = FALSE;
    io_error = errno;
  }
  if(ok)
  {
    gchar *back = _sha256_file(target);
    ok = back && !strcmp(back, sum);
    g_free(back);
    if(!ok)
      msg = g_strdup_printf("cannot publish %s as %s: checksum mismatch after copying", temp, target);
  }
  if(!ok && !msg)
    msg = g_strdup_printf("cannot publish %s as %s: %s", temp, target, g_strerror(io_error));
  g_free(sum);
  if(!ok)
  {
    g_unlink(target); // never leave an incomplete target behind
    *err = msg;
    return FALSE;
  }
  g_free(msg);
  // published and verified: the temp is consumed. if its removal fails the
  // target stands and the hourly sweep takes the temp later
  if(g_unlink(temp) != 0)
    fprintf(stderr, "[engine] published %s but cannot remove the temp %s: %s\n",
            target, temp, g_strerror(errno));
  _sync_folder_of(target);
  return TRUE;
}

gboolean files_publish_no_replace(const char *temp, const char *target, char **err)
{
  if(!temp || !*temp || !target || !*target)
  {
    *err = g_strdup("no temp or target given to publish");
    return FALSE;
  }
  // the owner wrote and closed the temp; flush it, and its folder after
  // publishing (best effort, see _sync_best_effort)
  _sync_best_effort(temp, FALSE);
  char *why = NULL;
  const _publish_rename_t result = _rename_no_replace(temp, target, &why);
  switch(result)
  {
    case _RENAME_OK:
      _sync_folder_of(target);
      return TRUE;
    case _RENAME_EXISTS:
      g_free(why);
      *err = g_strdup_printf("cannot publish %s: %s already exists", temp, target);
      return FALSE;
    case _RENAME_UNSUPPORTED:
      g_free(why);
      return _publish_by_exclusive_copy(temp, target, err);
    case _RENAME_ERROR:
      *err = why;
      return FALSE;
  }
  return FALSE; // unreachable
}

// --- replacing a shared DNG (engine.h, files_publish_replace) ---

gboolean files_stamp(const char *path, files_stamp_t *stamp, char **err)
{
#if defined(_WIN32)
  gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
  const HANDLE file = wide
    ? CreateFileW((const wchar_t *)wide, FILE_READ_ATTRIBUTES,
                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                  FILE_FLAG_OPEN_REPARSE_POINT, NULL)
    : INVALID_HANDLE_VALUE;
  g_free(wide);
  BY_HANDLE_FILE_INFORMATION info;
  const BOOL ok = file != INVALID_HANDLE_VALUE && GetFileInformationByHandle(file, &info);
  const DWORD error = ok ? ERROR_SUCCESS : GetLastError();
  // links only: cloud drives mark their ordinary files as reparse points too
  FILE_ATTRIBUTE_TAG_INFO tag = { 0 };
  const gboolean link = ok && (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)
    && GetFileInformationByHandleEx(file, FileAttributeTagInfo, &tag, sizeof(tag))
    && (tag.ReparseTag == IO_REPARSE_TAG_SYMLINK || tag.ReparseTag == IO_REPARSE_TAG_MOUNT_POINT);
  if(file != INVALID_HANDLE_VALUE) CloseHandle(file);
  if(!ok)
  {
    *err = g_strdup_printf("cannot read %s: Windows error %lu", path, (unsigned long)error);
    return FALSE;
  }
  if(link || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
  {
    *err = g_strdup_printf("%s is not a regular file", path);
    return FALSE;
  }
  // FILETIME counts 100 ns from 1601
  const gint64 ticks = (gint64)info.ftLastWriteTime.dwHighDateTime << 32 | info.ftLastWriteTime.dwLowDateTime;
  stamp->size = (gint64)info.nFileSizeHigh << 32 | info.nFileSizeLow;
  stamp->mtime_ns = (ticks - G_GINT64_CONSTANT(116444736000000000)) * 100;
  stamp->inode = (guint64)info.nFileIndexHigh << 32 | info.nFileIndexLow;
#else
  struct stat st;
  if(lstat(path, &st))
  {
    *err = g_strdup_printf("cannot read %s: %s", path, g_strerror(errno));
    return FALSE;
  }
  if(!S_ISREG(st.st_mode))
  {
    *err = g_strdup_printf("%s is not a regular file", path);
    return FALSE;
  }
#if defined(__APPLE__)
  const struct timespec when = st.st_mtimespec;
#else
  const struct timespec when = st.st_mtim;
#endif
  stamp->size = st.st_size;
  stamp->mtime_ns = (gint64)when.tv_sec * G_GINT64_CONSTANT(1000000000) + when.tv_nsec;
  stamp->inode = st.st_ino;
#endif
  return TRUE;
}

// unlike _sync_best_effort, a failed flush stops the replace: the old file
// must not give way to one that never reached the disk, as when delayed
// allocation finds it full. a drive that cannot flush at all is let through
static gboolean _flush_file(const char *path, char **err)
{
#if defined(_WIN32)
  gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
  const HANDLE file = wide
    ? CreateFileW((const wchar_t *)wide, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
                  OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL)
    : INVALID_HANDLE_VALUE;
  g_free(wide);
  DWORD error = file == INVALID_HANDLE_VALUE ? GetLastError() : ERROR_SUCCESS;
  if(file != INVALID_HANDLE_VALUE)
  {
    if(!FlushFileBuffers(file)) error = GetLastError();
    CloseHandle(file);
  }
  if(error == ERROR_SUCCESS || error == ERROR_INVALID_FUNCTION || error == ERROR_NOT_SUPPORTED) return TRUE;
  *err = g_strdup_printf("cannot flush %s: Windows error %lu", path, (unsigned long)error);
  return FALSE;
#else
  const int fd = g_open(path, O_RDONLY, 0);
  int error = fd < 0 ? errno : 0;
  if(fd >= 0)
  {
    if(fsync(fd)) error = errno;
    if(close(fd) && !error) error = errno;
  }
  if(!error || error == EINVAL || error == ENOSYS || error == ENOTSUP || error == EOPNOTSUPP) return TRUE;
  *err = g_strdup_printf("cannot flush %s: %s", path, g_strerror(error));
  return FALSE;
#endif
}

static gboolean _unchanged(const char *target, const files_stamp_t *stamp, char **err)
{
  files_stamp_t now;
  char *why = NULL;
  if(!files_stamp(target, &now, &why))
  {
    *err = g_strdup_printf("not replacing %s, it was moved or removed: %s", target, why);
    g_free(why);
    return FALSE;
  }
  if(now.size != stamp->size || now.mtime_ns != stamp->mtime_ns || now.inode != stamp->inode)
  {
    *err = g_strdup_printf("not replacing %s, it was changed", target);
    return FALSE;
  }
  return TRUE;
}

gboolean files_publish_replace(const char *temp, const char *target, const files_stamp_t *stamp,
                               char **err)
{
  if(!temp || !*temp || !target || !*target || !stamp)
  {
    *err = g_strdup("no temp, target or stamp given to publish");
    return FALSE;
  }
  files_stamp_t fresh;
  if(!files_stamp(temp, &fresh, err)) return FALSE;
  // before the comparison: a large file takes long to flush
  if(!_flush_file(temp, err)) return FALSE;
#if defined(_WIN32)
  gunichar2 *wfrom = g_utf8_to_utf16(temp, -1, NULL, NULL, NULL);
  gunichar2 *wto = g_utf8_to_utf16(target, -1, NULL, NULL, NULL);
  gboolean ok = FALSE;
  // a scanner or indexer holds a new file open for a moment
  for(int attempt = 0; wfrom && wto && _unchanged(target, stamp, err); attempt++)
  {
    ok = MoveFileExW((const wchar_t *)wfrom, (const wchar_t *)wto,
                     MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
    if(ok) break;
    const DWORD error = GetLastError();
    if(attempt >= 10 || (error != ERROR_SHARING_VIOLATION && error != ERROR_ACCESS_DENIED))
    {
      *err = g_strdup_printf("cannot replace %s: Windows error %lu", target, (unsigned long)error);
      break;
    }
    g_usleep(100 * 1000);
  }
  if(!wfrom || !wto) *err = g_strdup_printf("cannot replace %s: the path is not UTF-8", target);
  g_free(wfrom);
  g_free(wto);
  return ok;
#else
  if(!_unchanged(target, stamp, err)) return FALSE;
  // rename() of two names of one file succeeds and does nothing
  if(fresh.inode == stamp->inode)
  {
    *err = g_strdup_printf("cannot replace %s with itself", target);
    return FALSE;
  }
  if(rename(temp, target))
  {
    *err = g_strdup_printf("cannot replace %s: %s", target, g_strerror(errno));
    return FALSE;
  }
  _sync_folder_of(target);
  return TRUE;
#endif
}
