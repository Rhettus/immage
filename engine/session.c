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

// the open photo: opening and closing, holds, history, fields, renders, previews, saving and pasting

#include "engine.h"
#include "strip.h"
#include "common/noiseprofiles.h"
#include "develop/imageop_math.h"

// the edit changed: the main pipe follows now, the others before their next
// frame. synch_top takes only the latest history item, so a second change
// in between makes that a whole synch
static void _follow(dt_engine_follower_t *f, const dt_dev_pixelpipe_change_t flags)
{
  f->pending = f->pending ? f->pending | flags | DT_DEV_PIPE_SYNCH : flags;
}

// darktable's flip maps a drawn mask's points with the scale it last ran at
// (flip.c, _mirror: processed_roi_out is set only when a piece runs). a run
// that starts from a cache line after flip, on a node rebuilt since (an
// instance added, removed or moved) or after flip last ran at another size,
// would mirror the mask about another axis: on a turned photo its feather
// lands a fraction of a pixel off, unlike an export or a reopen on a fresh
// pipe. flip and what follows it run again at this run's scale instead
void session_flip_current(dt_dev_pixelpipe_t *pipe, const float scale)
{
  const dt_iop_module_t *flip = dt_iop_get_module_by_op_priority(_s.dev.iop, "flip", 0);
  const dt_dev_pixelpipe_iop_t *piece = flip ? session_piece(pipe, flip) : NULL;
  if(piece && piece->enabled && fabsf(piece->processed_roi_out.scale - scale) > 1e-6f * scale)
    dt_dev_pixelpipe_cache_invalidate_later(pipe, flip->iop_order, "flip scale ");
}

void session_pipe_ready(void)
{
  if(_s.pipeless || !_s.pipe_pending) return;
  _s.pipe.changed |= _s.pipe_pending;
  dt_dev_pixelpipe_change(&_s.pipe, &_s.dev);
  _s.pipe_pending = DT_DEV_PIPE_UNCHANGED;
}

void session_changed(dt_dev_pixelpipe_change_t flags)
{
  // Temporary preview instances live only on _s.ppipe and are discarded before
  // session_preview() returns, so _s.pipe and the followers must not see them.
  if(_s.in_preview) return;
  // a conversion turned on or off, by a set, an undo or a paste, takes the
  // masks' Dehaze across negadoctor with it
  if(masks_place_haze())
  {
    _s.iop_gen++;
    flags |= DT_DEV_PIPE_REMOVE;
  }
  if(!_s.pipeless)
  {
    if((flags & DT_DEV_PIPE_REMOVE) && !_s.in_set)
    {
      _s.pipe.changed |= _s.pipe_pending | flags;
      _s.pipe_pending = DT_DEV_PIPE_UNCHANGED;
      dt_dev_pixelpipe_change(&_s.pipe, &_s.dev);
    }
    else
    {
      _s.pipe_pending = _s.pipe_pending ? _s.pipe_pending | flags | DT_DEV_PIPE_SYNCH : flags;
    }
  }
  _follow(&_s.drag, flags);
  _follow(&_s.base, flags);
  _follow(&_s.check, flags);
}

gboolean session_distort(dt_dev_pixelpipe_t *pipe, const gboolean back, const double iop_order,
                         const dt_dev_transform_direction_t direction, float *pts, const size_t n)
{
  if(pipe == &_s.pipe) session_pipe_ready();
  dt_dev_pixelpipe_iop_t *flip = NULL;
  for(GList *l = pipe->nodes; l; l = g_list_next(l))
  {
    dt_dev_pixelpipe_iop_t *piece = l->data;
    if(dt_iop_module_is(piece->module, "flip")) flip = piece;
  }
  const float scale = flip ? flip->processed_roi_out.scale : 0.0f;
  if(flip) flip->processed_roi_out.scale = 1.0f;
  const gboolean ok = back
    ? dt_dev_distort_backtransform_plus(&_s.dev, pipe, iop_order, direction, pts, n)
    : dt_dev_distort_transform_plus(&_s.dev, pipe, iop_order, direction, pts, n);
  // the pipe's own hashes and mask distortion read it
  if(flip) flip->processed_roi_out.scale = scale;
  return ok;
}

void session_follower_cleanup(dt_engine_follower_t *f)
{
  if(f->ok) dt_dev_pixelpipe_cleanup(&f->pipe);
  f->ok = FALSE;
  f->pending = DT_DEV_PIPE_UNCHANGED;
}

// _s.imgid for other threads, and set before the photo's edit is read
static gint _open_imgid = 0;

gboolean session_is_open(const dt_imgid_t imgid)
{
  return g_atomic_int_get(&_open_imgid) == imgid;
}

void session_close_session(void)
{
  if(!_s.open) return;
  // left without a save: an export may have put its edit in the library
  if(_s.unsaved) library_sidecar_behind(_s.imgid);
  g_atomic_int_set(&_open_imgid, 0);
#ifdef HAVE_AI
  ai_denoise_forget();
#endif
  masks_detail_cache_clear();
  if(_s.ppipe_ok) dt_dev_pixelpipe_cleanup(&_s.ppipe);
  _s.ppipe_ok = FALSE;
  if(_s.spipe_ok) dt_dev_pixelpipe_cleanup(&_s.spipe);
  _s.spipe_ok = FALSE;
  _s.preview = NULL;
  session_follower_cleanup(&_s.drag);
  session_follower_cleanup(&_s.base);
  session_follower_cleanup(&_s.check);
  dt_free_align(_s.small_buf);
  _s.small_buf = NULL;
  _s.small_tried = FALSE;
  if(!_s.pipeless)
  {
    dt_dev_pixelpipe_cleanup(&_s.pipe);
    dt_mipmap_cache_release(&_s.buf);
  }
  dt_dev_cleanup(&_s.dev);
  _s.open = FALSE;
  _s.pipeless = FALSE;
  _s.pipe_pending = DT_DEV_PIPE_UNCHANGED;
  _s.unsaved = FALSE;
  _s.before = FALSE;
  _s.fresh = FALSE;
  _s.baseline = FALSE;
  g_list_free(_s.deleted);
  _s.deleted = NULL;
}

// the photos each background export is to render, by job: imgid to its
// snapshot, or to NO_IMGID until one is needed. a photo's edit changes only
// while it is open, so the open photo is copied when the export is asked
// for (`export_hold`) and the others as they are opened (_hold_open), or
// when the export reaches them (session_hold_take). either way the export renders
// the edit as it was when it was asked for
GMutex session_hold_lock;
// a history compress and the AI thread's sidecar writes, one at a time
// (engine.h, ENG_LOCK_DTDATA)
GMutex session_dtdata_lock;
GHashTable *session_holds = NULL;

static void _hold_free(gpointer data)
{
  GHashTableIter it;
  gpointer key, value;
  g_hash_table_iter_init(&it, data);
  while(g_hash_table_iter_next(&it, &key, &value)) library_snapshot_remove(GPOINTER_TO_INT(value));
  g_hash_table_destroy(data);
}

// `open_imgid` is the photo open in the editor, its edit already in the
// library, or NO_IMGID
void session_hold(const gint64 job, JsonArray *imgids, const dt_imgid_t open_imgid)
{
  eng_lock(&session_hold_lock, ENG_LOCK_HOLD);
  if(!session_holds) session_holds = g_hash_table_new_full(g_int64_hash, g_int64_equal, g_free, _hold_free);
  gint64 *key = g_new(gint64, 1);
  *key = job;
  GHashTable *held = g_hash_table_new(NULL, NULL);
  for(guint k = 0; imgids && k < json_array_get_length(imgids); k++)
  {
    const dt_imgid_t imgid = json_array_get_int_element(imgids, k);
    if(!dt_is_valid_imgid(imgid) || g_hash_table_contains(held, GINT_TO_POINTER(imgid))) continue;
    g_hash_table_insert(held, GINT_TO_POINTER(imgid),
                        GINT_TO_POINTER(imgid == open_imgid ? library_snapshot(imgid) : NO_IMGID));
  }
  g_hash_table_replace(session_holds, key, held);
  eng_unlock(&session_hold_lock, ENG_LOCK_HOLD);
}

// a photo about to be opened: every export still to render it gets its
// edit before the editor can change it
static void _hold_open(const dt_imgid_t imgid)
{
  eng_lock(&session_hold_lock, ENG_LOCK_HOLD);
  GHashTableIter it;
  gpointer key, held;
  if(session_holds) g_hash_table_iter_init(&it, session_holds);
  while(session_holds && g_hash_table_iter_next(&it, &key, &held))
  {
    gpointer snap;
    if(g_hash_table_lookup_extended(held, GINT_TO_POINTER(imgid), NULL, &snap)
       && !dt_is_valid_imgid(GPOINTER_TO_INT(snap)))
      g_hash_table_insert(held, GINT_TO_POINTER(imgid), GINT_TO_POINTER(library_snapshot(imgid)));
  }
  eng_unlock(&session_hold_lock, ENG_LOCK_HOLD);
}

// the snapshot job's export of `imgid` renders, now the caller's to remove;
// NO_IMGID when the job does not hold the photo
dt_imgid_t session_hold_take(const gint64 job, const dt_imgid_t imgid)
{
  eng_lock(&session_hold_lock, ENG_LOCK_HOLD);
  GHashTable *held = session_holds ? g_hash_table_lookup(session_holds, &job) : NULL;
  gpointer snap = NULL;
  dt_imgid_t taken = NO_IMGID;
  if(held && g_hash_table_lookup_extended(held, GINT_TO_POINTER(imgid), NULL, &snap))
  {
    // under the lock, so the photo can't be opened while it is copied
    taken = dt_is_valid_imgid(GPOINTER_TO_INT(snap)) ? GPOINTER_TO_INT(snap) : library_snapshot(imgid);
    g_hash_table_remove(held, GINT_TO_POINTER(imgid));
  }
  eng_unlock(&session_hold_lock, ENG_LOCK_HOLD);
  return taken;
}

// the job's photos it will not export after all, with their snapshots
void session_hold_release(const gint64 job)
{
  eng_lock(&session_hold_lock, ENG_LOCK_HOLD);
  if(session_holds) g_hash_table_remove(session_holds, &job);
  eng_unlock(&session_hold_lock, ENG_LOCK_HOLD);
}

// whether the history holds entries a later one of the same module
// supersedes, or masks from more than one point in it. every save used to
// add to it, and a sidecar's masks are stored again for each entry that
// changes them, so an edited photo's sidecar grew to megabytes that
// darktable reads back in quadratic time (exif.cc, _read_masks_v3())
static gboolean _history_bloated(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  gboolean bloated = FALSE;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT (SELECT COUNT(*) FROM main.history"
                              "         WHERE imgid = ?1 AND operation != 'mask_manager')"
                              "       > (SELECT COUNT(*) FROM (SELECT DISTINCT operation, multi_priority"
                              "                                FROM main.history"
                              "                                WHERE imgid = ?1 AND operation != 'mask_manager'))"
                              "    OR (SELECT COUNT(DISTINCT num) FROM main.masks_history WHERE imgid = ?1) > 1",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  if(sqlite3_step(stmt) == SQLITE_ROW) bloated = sqlite3_column_int(stmt, 0);
  sqlite3_finalize(stmt);
  return bloated;
}

// whether instance `multi_name` of `op` is switched off yet holds a mask's
// settings: a hidden mask's instances, or those of a mask sharing them
// (masks_combine()). they are still attached to the mask, which a deleted
// mask's instances no longer are (masks_mask_delete())
static gboolean _holds_mask_settings(const char *op, const char *multi_name)
{
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(m->enabled || g_strcmp0(m->op, op) || g_strcmp0(m->multi_name, multi_name)) continue;
    const dt_masks_form_t *grp = masks_instance_group(m);
    if(grp && masks_mask_name(grp->name)) return TRUE;
  }
  return FALSE;
}

// whether `op` is one the photo's conversion switches off, keeping its
// settings for when the photo is turned back (manifest.ts, NEG_OFF, SF_OFF
// and their _UNMAPPED sets): a converted negative's, while negadoctor is
// on, or a film simulation's tone mappers, while spektrafilm is. their
// entries stay
static gboolean _held_for_mode(const char *op)
{
  static const char *negative[] = { "channelmixerrgb", "exposure", "toneequal", "hazeremoval", "agx", "sigmoid",
                                    "filmicrgb", "basecurve", NULL };
  static const char *film[] = { "agx", "sigmoid", "filmicrgb", "basecurve", NULL };
  static const struct { const char *mode; const char **held; } modes[] = {
    { "negadoctor", negative }, { "spektrafilm", film },
  };
  for(size_t k = 0; k < G_N_ELEMENTS(modes); k++)
  {
    const dt_iop_module_t *m = dt_iop_get_module_by_op_priority(_s.dev.iop, modes[k].mode, 0);
    if(!m || !m->enabled) continue;
    for(int i = 0; modes[k].held[i]; i++)
      if(!g_strcmp0(op, modes[k].held[i])) return TRUE;
  }
  return FALSE;
}

// whether the instance `multi_name` of `op` is one Immage's panels own and
// keep switched off with its settings: a tool that works only while a
// conversion is on (manifest.ts, `gate`: the Negative panel's white balance
// on a color calibration after negadoctor), so Turn Off Conversion and a
// save do not lose what it holds. on a JPEG or TIFF the module is not on by
// default, so _prune_off() would drop its off entries
static gboolean _holds_named_instance(const char *op, const char *multi_name)
{
  static const struct { const char *op; const char *name; } held[] = {
    { "channelmixerrgb", "negative" }, { "hazeremoval", "negative" }, { "colorbalancergb", "negative" },
    // Mood's record (app/src/moodModel.ts) is kept while its curve is off
    { "rgbcurve", "mood" },
    // Match Camera's settings (app/src/manifest.ts), never on themselves
    { "agx", "match" },
  };
  for(size_t k = 0; k < G_N_ELEMENTS(held); k++)
    if(!g_strcmp0(op, held[k].op) && !g_strcmp0(multi_name, held[k].name)) return TRUE;
  return FALSE;
}

// drops the entries of modules switched off that darktable does not start
// switched on: they do nothing, and a deleted mask leaves its instances so.
// the shapes of masks all deleted go too. a mask's own instances that hold
// its settings stay (_holds_mask_settings()), or a hidden or sharing mask
// would come back without them, as do those a negative or a film simulation
// holds (_held_for_mode()) and the named instances of _holds_named_instance().
// one darktable starts on keeps its entry, or replaying the history would
// switch it back on. needs the image open, for each module's default.
// returns whether anything went
static gboolean _prune_off(const dt_imgid_t imgid)
{
  if(!_s.open || _s.imgid != imgid) return FALSE;
  int pruned = 0;
  GHashTable *done = g_hash_table_new(g_str_hash, g_str_equal);
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(m->default_enabled || g_hash_table_contains(done, m->op) || _held_for_mode(m->op)) continue;
    g_hash_table_add(done, (gpointer)m->op);
    GArray *drop = g_array_new(FALSE, FALSE, sizeof(int));
    sqlite3_stmt *stmt;
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                                "SELECT num, multi_name FROM main.history"
                                " WHERE imgid = ?1 AND operation = ?2 AND enabled = 0",
                                -1, &stmt, NULL);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
    DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 2, m->op, -1, SQLITE_TRANSIENT);
    while(sqlite3_step(stmt) == SQLITE_ROW)
    {
      const int num = sqlite3_column_int(stmt, 0);
      const char *name = (const char *)sqlite3_column_text(stmt, 1);
      if(!_holds_mask_settings(m->op, name) && !_holds_named_instance(m->op, name)
         && !masks_holds_hsl_settings(m->op, name))
        g_array_append_val(drop, num);
    }
    sqlite3_finalize(stmt);
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                                "DELETE FROM main.history WHERE imgid = ?1 AND num = ?2", -1, &stmt, NULL);
    for(guint k = 0; k < drop->len; k++)
    {
      DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
      DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, g_array_index(drop, int, k));
      sqlite3_step(stmt);
      pruned += sqlite3_changes(dt_database_get(darktable.db));
      sqlite3_reset(stmt);
    }
    sqlite3_finalize(stmt);
    g_array_free(drop, TRUE);
  }
  g_hash_table_destroy(done);
  // the instances Advanced mode deleted go whole, whatever darktable starts
  // on: an instance past the first is made only by its own entries
  for(GList *l = _s.deleted; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    sqlite3_stmt *stmt;
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                                "DELETE FROM main.history"
                                " WHERE imgid = ?1 AND operation = ?2 AND multi_priority = ?3",
                                -1, &stmt, NULL);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
    DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 2, m->op, -1, SQLITE_TRANSIENT);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 3, m->multi_priority);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    pruned += sqlite3_changes(dt_database_get(darktable.db));
  }
  // with the last mask deleted, the entry deleting it carries no shapes,
  // and compress would keep the last one that did
  if(!_s.dev.forms)
  {
    sqlite3_stmt *stmt;
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                                "DELETE FROM main.masks_history WHERE imgid = ?1", -1, &stmt, NULL);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
    sqlite3_step(stmt);
    sqlite3_finalize(stmt);
    pruned += sqlite3_changes(dt_database_get(darktable.db));
  }
  return pruned > 0;
}

// the photo's .dtdata as it is, at `kept`: a hard link, which dtdata's writers
// leave as it was, as they replace the file by a rename and never write into
// it; a copy where there are none (Windows, some shares). FALSE when neither
static gboolean _keep_dtdata(const char *data, const char *kept)
{
  g_unlink(kept);
#ifndef _WIN32
  if(link(data, kept) == 0) return TRUE;
#endif
  GFile *src = g_file_new_for_path(data);
  GFile *dst = g_file_new_for_path(kept);
  const gboolean ok = g_file_copy(src, dst, G_FILE_COPY_OVERWRITE, NULL, NULL, NULL, NULL);
  g_object_unref(src);
  g_object_unref(dst);
  return ok;
}

// the history down to one entry per module instance, as darktable's
// "compress history stack", less the modules switched off; the client
// keeps its own undo. dt_history_compress() writes the sidecar itself.
// it also sweeps the .dtdata entries no saved history references
// (history.c, dt_history_compress_on_image), final in darktable, which has
// no undo there. here the page's undo may still name one, or a mask saved
// before the adjustment that uses it: the entries go back after the
// compress, and only the page's dtdata_sweep removes them (ai.c, ai_sweep).
// the merge adds just what is missing, under dtdata's lock. an entry the AI
// thread wrote after the link and before the sweep would be in neither, so
// its writes wait on session_dtdata_lock while this holds it
static void _compress_history_locked(const dt_imgid_t imgid);
// `force`: a save that writes the sidecar although the engine runs without
// them (session_save_ex); the global is not flipped, as other threads read it
static void _compress_history_forced(const dt_imgid_t imgid, const gboolean force)
{
  // the sweep rewrites the photo's .dtdata
  if(library_no_sidecars && !force) return;
  eng_lock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  _compress_history_locked(imgid);
  eng_unlock(&session_dtdata_lock, ENG_LOCK_DTDATA);
}

static void _compress_history(const dt_imgid_t imgid)
{
  _compress_history_forced(imgid, FALSE);
}

static void _compress_history_locked(const dt_imgid_t imgid)
{
  char data[PATH_MAX] = { 0 };
  dt_dtdata_path(imgid, data, sizeof(data));
  gchar *kept = data[0] && g_file_test(data, G_FILE_TEST_EXISTS) ? g_strdup_printf("%s.keep", data) : NULL;
  // with no way to put the entries back, the history stays long rather
  // than a mask losing its pixels
  if(kept && !_keep_dtdata(data, kept))
  {
    dt_print(DT_DEBUG_ALWAYS, "[engine] history of image %d not compressed: cannot keep '%s'", imgid, data);
    g_free(kept);
    return;
  }
  // test only: hold the window between keeping the sidecar and the sweep
  // open, so an AI write lands in it (verify/pixel-masks.py, case l)
  static gint64 delay_ms = -1;
  if(delay_ms < 0)
  {
    const char *delay = g_getenv("IMMAGE_TEST_COMPRESS_DELAY_MS");
    delay_ms = delay ? (gint64)g_ascii_strtoull(delay, NULL, 10) : 0;
  }
  if(delay_ms) g_usleep(1000 * delay_ms);
  if(_history_bloated(imgid)) dt_history_compress(imgid);
  // after the compress, so only an instance's last entry decides; the
  // second compress closes the gaps in the numbering
  if(_prune_off(imgid)) dt_history_compress(imgid);
  if(!kept) return;
  if(dt_dtdata_file_merge(kept, data))
    g_unlink(kept);
  else
    dt_print(DT_DEBUG_ALWAYS, "[engine] could not restore '%s'; its entries are in '%s'", data, kept);
  g_free(kept);
}

// an entry of the `history` reply: the module, its instance label, on or off.
// `mod` is the instance the entry is for, NULL if the develop has none: what
// the History panel may switch off or delete (`module_state`)
void session_history_item(JsonBuilder *b, const char *op, const char *name, const char *multi_name,
                          const gboolean hand_edited, const gboolean enabled,
                          const int priority, const dt_iop_module_t *mod)
{
  const gboolean labeled = multi_name && multi_name[0] && g_strcmp0(multi_name, "0");
  gchar *label = !labeled ? NULL
    : hand_edited ? g_strdup(multi_name)
    : dt_util_localize_segmented_name(multi_name, FALSE);
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "op");
  json_builder_add_string_value(b, op);
  json_builder_set_member_name(b, "name");
  json_builder_add_string_value(b, name ? name : op);
  json_builder_set_member_name(b, "label");
  if(label) json_builder_add_string_value(b, label); else json_builder_add_null_value(b);
  json_builder_set_member_name(b, "enabled");
  json_builder_add_boolean_value(b, enabled);
  json_builder_set_member_name(b, "priority");
  json_builder_add_int_value(b, priority);
  json_builder_set_member_name(b, "default_enabled");
  json_builder_add_boolean_value(b, mod && mod->default_enabled);
  // no switch in darktable either: the pipe needs it, or it has none
  json_builder_set_member_name(b, "fixed");
  json_builder_add_boolean_value(b, !mod || mod->hide_enable_button);
  json_builder_set_member_name(b, "masked");
  json_builder_add_boolean_value(b, mod && mod->blend_params && mod->blend_params->mask_id > 0);
  json_builder_end_object(b);
  g_free(label);
}

// the open image's history in the library, up to its history_end
void session_saved_history(JsonBuilder *b)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT h.operation, h.multi_name, h.multi_name_hand_edited, h.enabled,"
                              "       h.multi_priority"
                              " FROM main.history AS h, main.images AS i"
                              " WHERE h.imgid = ?1 AND i.id = h.imgid AND h.num < i.history_end"
                              " ORDER BY h.num",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, _s.imgid);
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    const char *op = (const char *)sqlite3_column_text(stmt, 0);
    if(!op) continue;
    const int priority = sqlite3_column_int(stmt, 4);
    session_history_item(b, op, dt_iop_get_localized_name(op), (const char *)sqlite3_column_text(stmt, 1),
                  sqlite3_column_int(stmt, 2), sqlite3_column_int(stmt, 3), priority,
                  dt_iop_get_module_by_op_priority(_s.dev.iop, op, priority));
  }
  sqlite3_finalize(stmt);
}

static gboolean _has_history(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT 1 FROM main.history WHERE imgid = ?1 LIMIT 1",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  const gboolean found = sqlite3_step(stmt) == SQLITE_ROW;
  sqlite3_finalize(stmt);
  return found;
}

// opening or rendering a photo writes darktable's automatic history to the
// library at once (develop.c, dt_dev_read_history_ext), while a new photo's
// defaults are saved only with its first edit. a photo looked at and left
// therefore has a history, though nobody chose anything in it: it must still
// open as new. this is the part known before loading, which rewrites the
// current hash: a stored hash that says unedited, and no AgX, which every
// saved baseline of a raw has. a missing hash proves nothing
static gboolean _maybe_automatic(const dt_imgid_t imgid)
{
  dt_history_hash_values_t hash;
  dt_history_hash_read(imgid, &hash);
  const gboolean stored = hash.current_len > 0;
  dt_history_hash_free(&hash);
  return stored && !dt_image_altered(imgid) && !dt_history_check_module_exists(imgid, "agx", FALSE);
}

// and the part that needs the loaded modules: each entry is a module that
// is on by default, at its defaults, or one of darktable's own automatic
// presets, on or off as the preset has it. a saved baseline of a JPEG, or a preset of the user's applied in
// darktable, has others
static gboolean _automatic_history(void)
{
  gboolean automatic = TRUE;
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT 1 FROM data.presets WHERE operation = ?1 AND name = ?2 AND writeprotect = 1"
                              " AND (enabled != 0) = ?3",
                              -1, &stmt, NULL);
  for(const GList *l = _s.dev.history; l && automatic; l = g_list_next(l))
  {
    const dt_dev_history_item_t *item = l->data;
    const dt_iop_module_t *mod = item->module;
    if(mod->default_enabled && item->enabled
       && !memcmp(item->params, mod->default_params, mod->params_size))
      continue;
    DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 1, item->op_name, -1, SQLITE_TRANSIENT);
    DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 2, item->multi_name, -1, SQLITE_TRANSIENT);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 3, item->enabled != 0);
    automatic = !item->multi_name_hand_edited && sqlite3_step(stmt) == SQLITE_ROW;
    sqlite3_reset(stmt);
  }
  sqlite3_finalize(stmt);
  return automatic;
}

// what a screen pipe renders to. darktable's darkroom copies this from the
// window on each run (develop.c, dt_dev_process_image_job); the engine runs
// its pipes directly, and without an output colorout leaves the pixels in the
// working RGB (colorout.c, _publish_output). headless, the display is sRGB
static void _pipe_use_display(dt_dev_pixelpipe_t *pipe)
{
  if(!dt_pipe_is_screen(pipe)) return;
  pipe->window = DT_COLORSPACE_DISPLAY;
  dt_colorspaces_get_display_output(DT_COLORSPACE_DISPLAY, &pipe->output);
}

// dt_dev_load_image() without its raw decode (develop.c, _dt_dev_load_raw):
// the modules read their defaults from the image cache's record as it is.
// a decode fills that record (mipmap_cache.c, dt_mipmap_cache_get, FULL),
// and the database's has no black levels per channel, white balance
// coefficients, camera matrix or sensor crop (image_cache.c,
// _image_cache_allocate). `needs_decoded`: only when an earlier decode left
// its record in the cache, which darktable marks with a loader. a new photo
// always has its raw decoded: its first history records those defaults
static gboolean _open_edit_only(const dt_imgid_t imgid, const gboolean fresh,
                                const gboolean needs_decoded)
{
  if(fresh) return FALSE;
  const dt_image_t *image = dt_image_cache_get(imgid, 'r');
  if(!image) return FALSE;
  // a file changed on disk has its EXIF read again and its sizes zeroed
  // (library.c, library_refresh_changed), but keeps the old decode's loader,
  // black levels and coefficients: only a decode sets the sizes again.
  // without a decode the record also lacks a DNG's baseline exposure, which
  // only dt_exif_read() fills (exif.cc, _check_baseline_exposure) and
  // exposure's defaults add (exposure.c, reload_defaults)
  const gboolean decoded = image->loader != LOADER_UNKNOWN;
  const char *ext = strrchr(image->filename, '.');
  const gboolean dng = ext && !g_ascii_strcasecmp(ext, ".dng");
  const gboolean usable = image->exif_inited && image->p_width > 0 && image->p_height > 0
                          && (decoded || (!needs_decoded && !dng));
  if(usable) _s.dev.image_storage = *image;
  dt_image_cache_read_release(image);
  if(!usable) return FALSE;

  dt_lock_image(imgid);
  _s.dev.requested_id = imgid;
  _s.dev.first_load = TRUE;
  dt_pthread_mutex_lock(&darktable.dev_threadsafe);
  _s.dev.iop = dt_iop_load_modules(&_s.dev);
  dt_dev_read_history_ext(&_s.dev, imgid, FALSE);
  dt_pthread_mutex_unlock(&darktable.dev_threadsafe);
  _s.dev.first_load = FALSE;
  dt_unlock_image(imgid);
  return TRUE;
}

static struct
{
  gboolean enabled;
  dt_dev_rawoverexposed_mode_t mode;
  dt_dev_rawoverexposed_colorscheme_t colorscheme;
  float threshold;
} _rawoverexposed = {
  .enabled = FALSE,
  .mode = DT_DEV_RAWOVEREXPOSED_MODE_MARK_CFA,
  .colorscheme = DT_DEV_RAWOVEREXPOSED_RED,
  .threshold = 1.0f,
};

// Immage's own darktable modules, by the edit each makes: plugins the engine
// loads itself (session_plugin_load)
static const struct { const char *op, *name, *edit; } _plugins[]
  = { { "airemove", "removal in place", "a generative removal" },
      { "aidenoise", "AI Denoise", "an AI Denoise edit" } };

// whether the saved history of photo `imgid`, or with NO_IMGID of any photo,
// has an edit this engine cannot read, as the module that makes it did not
// load. every load of a photo's history rewrites it (develop.c,
// dt_dev_read_history_ext), leaving out the entries of modules darktable does
// not know, so opening, a thumbnail or an export would drop the edit: each
// asks here first. every other photo works
gboolean session_plugin_unreadable(const dt_imgid_t imgid, char **err)
{
  for(size_t k = 0; k < G_N_ELEMENTS(_plugins); k++)
  {
    if(dt_iop_get_module_so(_plugins[k].op)) continue;
    sqlite3_stmt *stmt;
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                                "SELECT 1 FROM main.history"
                                " WHERE (?1 = -1 OR imgid = ?1) AND operation = ?2 LIMIT 1",
                                -1, &stmt, NULL);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, dt_is_valid_imgid(imgid) ? imgid : -1);
    DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 2, _plugins[k].op, -1, SQLITE_STATIC);
    const gboolean found = sqlite3_step(stmt) == SQLITE_ROW;
    sqlite3_finalize(stmt);
    if(!found) continue;
    if(err) *err = g_strdup_printf("this photo has %s, and the %s module did not load",
                                      _plugins[k].edit, _plugins[k].name);
    return TRUE;
  }
  return FALSE;
}

// darktable's own module loader (imageop.c), which no header declares
int dt_iop_load_module_so(void *m, const char *libname, const char *module_name);

// Immage's modules are plugins in a folder darktable does not scan:
// <plugins>/immage. darktable will not start with a module its order tables do
// not place, so each is loaded here, once darktable runs, and placed in the
// default order right after rawprepare; the one loaded last is first. a
// photo's own order gets it on the photo's first edit with it (_order_add)
dt_iop_module_so_t *session_plugin_load(const char *op)
{
  char dir[PATH_MAX] = { 0 };
  dt_loc_get_plugindir(dir, sizeof(dir));
  gchar *where = g_build_filename(dir, "plugins", "immage", NULL);
  // named as darktable names its modules (common/module.c), which
  // g_module_build_path does not on macOS
  gchar *lib = g_strdup_printf("%s%s%s%s%s", where, G_DIR_SEPARATOR_S, SHARED_MODULE_PREFIX, op,
                               SHARED_MODULE_SUFFIX);
  g_free(where);
  dt_iop_module_so_t *so = calloc(1, sizeof(dt_iop_module_so_t));
  if(!so || dt_iop_load_module_so(so, lib, op))
  {
    for(size_t k = 0; k < G_N_ELEMENTS(_plugins); k++)
      if(!strcmp(op, _plugins[k].op))
        dt_print(DT_DEBUG_ALWAYS, "[%s] cannot load %s: %s renders nothing", op, lib, _plugins[k].name);
    free(so);
    g_free(lib);
    return NULL;
  }
  g_free(lib);
  darktable.iop = g_list_append(darktable.iop, so);
  GList *prev = dt_ioppr_get_iop_order_link(darktable.iop_order_list, "rawprepare", 0);
  if(prev && !dt_ioppr_get_iop_order_link(darktable.iop_order_list, op, 0))
  {
    dt_iop_order_entry_t *e = calloc(1, sizeof(dt_iop_order_entry_t));
    g_strlcpy(e->operation, op, sizeof(e->operation));
    darktable.iop_order_list = g_list_insert_before(darktable.iop_order_list, g_list_next(prev), e);
  }
  return so;
}

// `version` picks one of the file's versions by imgid, and any other value
// its lowest. `pipe_kind` "none" opens an edited photo for its edit alone
// (_open_edit_only), and any other photo as "full"
gboolean session_open_image(const char *path, const dt_imgid_t version, const char *pipe_kind,
                            const gboolean needs_decoded, char **err)
{
  session_close_session();

  dt_imgid_t imgid = library_import(path);
  if(!dt_is_valid_imgid(imgid))
  {
    drives_t *held = drives_path_held(path);
    *err = held ? g_strdup_printf("%s is not answering: its drive or network share may be disconnected",
                                  drives_mount(held))
                : g_strdup_printf("could not import '%s'", path);
    return FALSE;
  }
  GList *ids = library_image_versions(imgid);
  if(ids) imgid = GPOINTER_TO_INT(ids->data);
  if(g_list_find(ids, GINT_TO_POINTER(version))) imgid = version;
  g_list_free(ids);
  // a file saved over by another program since its pixels were cached; the
  // session was closed above, so it holds none of them. before the export
  // snapshots below, which copy the photo's EXIF
  library_refresh_changed(imgid);
  _hold_open(imgid);

  // not opened, so as not to lose the edit
  if(session_plugin_unreadable(imgid, err)) return FALSE;
  g_atomic_int_set(&_open_imgid, imgid);

#ifdef HAVE_AI
  ai_planes_opened(imgid);
#endif

  // a sidecar saved before history was compressed is compressed now, once,
  // so this session starts from the short history and saves stay small
  _compress_history(imgid);

  // before loading, which writes darktable's automatic presets to history
  gboolean fresh = !_has_history(imgid);
  const gboolean maybe_fresh = !fresh && _maybe_automatic(imgid);

  dt_dev_init(&_s.dev, FALSE);
  _s.dev.rawoverexposed.enabled = _rawoverexposed.enabled;
  _s.dev.rawoverexposed.mode = _rawoverexposed.mode;
  _s.dev.rawoverexposed.colorscheme = _rawoverexposed.colorscheme;
  _s.dev.rawoverexposed.threshold = _rawoverexposed.threshold;
  const gboolean pipeless = !g_strcmp0(pipe_kind, "none") && _open_edit_only(imgid, fresh || maybe_fresh, needs_decoded);
  if(!pipeless) dt_dev_load_image(&_s.dev, imgid);
  if(maybe_fresh) fresh = _automatic_history();
  masks_repair_brushes();
  // load_image reads the history but does not replay it into module params
  dt_dev_pop_history_items_ext(&_s.dev, _s.dev.history_end);
  // an edit saved before a converted negative's mask Dehaze ran on the print
  masks_place_haze();
  if(pipeless)
  {
    dt_ioppr_resync_modules_order(&_s.dev);
    memset(&_s.pipe, 0, sizeof(_s.pipe));
    memset(&_s.buf, 0, sizeof(_s.buf));
    _s.pipe.processed_width = _s.dev.image_storage.p_width;
    _s.pipe.processed_height = _s.dev.image_storage.p_height;
    _s.imgid = imgid;
    _s.open = TRUE;
    _s.pipeless = TRUE;
    _s.fresh = _s.baseline = fresh;
    return TRUE;
  }

  dt_mipmap_cache_get(&_s.buf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  if(!_s.buf.buf || !_s.buf.width || !_s.buf.height)
  {
    dt_mipmap_cache_release(&_s.buf);
    dt_dev_cleanup(&_s.dev);
    *err = g_strdup_printf("could not load pixels of '%s'", path);
    return FALSE;
  }

  const int wd = _s.dev.image_storage.width;
  const int ht = _s.dev.image_storage.height;
  const gboolean ok = g_strcmp0(pipe_kind, "export") == 0
    ? dt_dev_pixelpipe_init_export(&_s.pipe, wd, ht, IMAGEIO_RGB | IMAGEIO_INT8, FALSE)
    : g_strcmp0(pipe_kind, "full") == 0
    ? dt_dev_pixelpipe_init(&_s.pipe)
    : dt_dev_pixelpipe_init_preview(&_s.pipe);
  if(!ok)
  {
    dt_mipmap_cache_release(&_s.buf);
    dt_dev_cleanup(&_s.dev);
    *err = g_strdup("could not allocate the pixelpipe");
    return FALSE;
  }
  _pipe_use_display(&_s.pipe);

  dt_ioppr_resync_modules_order(&_s.dev);
  dt_dev_pixelpipe_set_icc(&_s.pipe, DT_COLORSPACE_SRGB, NULL, DT_INTENT_LAST);
  dt_dev_pixelpipe_set_input(&_s.pipe, &_s.dev, (float *)_s.buf.buf,
                             _s.buf.width, _s.buf.height, _s.buf.iscale);
  dt_dev_pixelpipe_create_nodes(&_s.pipe, &_s.dev);
  dt_dev_pixelpipe_synch_all(&_s.pipe, &_s.dev);
  // colorin's commit marks an image with an sRGB or Adobe RGB input profile
  // as USER_RGB, in the image cache only (iop_profile.c,
  // dt_ioppr_set_pipe_input_profile_info). darktable's import thumbnails do
  // that before the darkroom loads a photo; the engine's import does not, so
  // a photo's first session would scale its input without gamma correction
  // (pixelpipe_hb.c, clip&zoom) and render unlike every later session
  const dt_image_t *cimg = dt_image_cache_get(imgid, 'r');
  if(cimg)
  {
    _s.dev.image_storage.colorspace = cimg->colorspace;
    dt_image_cache_read_release(cimg);
  }
  dt_dev_pixelpipe_get_dimensions(&_s.pipe, &_s.dev, _s.pipe.iwidth, _s.pipe.iheight,
                                  &_s.pipe.processed_width, &_s.pipe.processed_height);
  _s.imgid = imgid;
  _s.open = TRUE;
  _s.pipe_pending = DT_DEV_PIPE_UNCHANGED;
  _s.fresh = _s.baseline = fresh;
  return TRUE;
}

dt_iop_module_t *session_module(const char *op, char **err)
{
  dt_iop_module_t *mod = op ? dt_iop_get_module_by_op_priority(_s.dev.iop, op, 0) : NULL;
  if(!mod) *err = g_strdup_printf("module '%s' not in the pipe", op ? op : "(none)");
  return mod;
}

// resolve a path such as "exposure", "tonecurve_nodes[0]" or
// "tonecurve[0][3].x" inside `base` (params or default_params). get_f()
// describes an array element only as its first one, so indices and members
// are walked with the introspection helpers instead (introspection.md)
void *session_field_in(dt_iop_module_t *mod, void *base, const char *path,
                       dt_introspection_field_t **f, char **err)
{
  *f = NULL;
  void *p = NULL;
  gchar **parts = g_strsplit(path, ".", -1);
  for(int i = 0; parts[i]; i++)
  {
    gchar *bracket = strchr(parts[i], '[');
    gchar *name = g_strndup(parts[i], bracket ? bracket - parts[i] : strlen(parts[i]));
    if(i == 0)
    {
      *f = mod->so->have_introspection ? mod->get_f(name) : NULL;
      p = *f ? (uint8_t *)base + (*f)->header.offset : NULL;
    }
    else
      p = dt_introspection_get_child(*f, p, name, f);
    g_free(name);

    for(gchar *b = bracket; p && b && *b == '['; b = strchr(b + 1, '['))
    {
      char *end = NULL;
      const unsigned long k = strtoul(b + 1, &end, 10);
      if(!end || *end != ']') { p = NULL; break; }
      p = dt_introspection_access_array(*f, p, k, f);
    }
    if(!p) break;
  }
  g_strfreev(parts);

  if(!p) *err = g_strdup_printf("'%s' has no field '%s'", mod->op, path);
  return p;
}

gboolean session_write_field_in(dt_iop_module_t *mod, void *base, const char *name,
                               const double num, char **err)
{
  dt_introspection_field_t *f = NULL;
  void *p = session_field_in(mod, base, name, &f, err);
  if(!p) return FALSE;
  switch(f->header.type)
  {
    case DT_INTROSPECTION_TYPE_FLOAT:  *(float *)p = (float)num; break;
    case DT_INTROSPECTION_TYPE_DOUBLE: *(double *)p = num; break;
    case DT_INTROSPECTION_TYPE_INT:
    case DT_INTROSPECTION_TYPE_ENUM:   *(int *)p = (int)num; break;
    case DT_INTROSPECTION_TYPE_UINT:   *(unsigned int *)p = (unsigned int)num; break;
    case DT_INTROSPECTION_TYPE_BOOL:   *(gboolean *)p = num != 0.0; break;
    // the small ints clamp to their type, as a cast past it would wrap
    // (rawprepare's black levels and white point are uint16)
    case DT_INTROSPECTION_TYPE_SHORT:  *(short *)p = (short)CLAMP(num, G_MINSHORT, G_MAXSHORT); break;
    case DT_INTROSPECTION_TYPE_USHORT: *(unsigned short *)p = (unsigned short)CLAMP(num, 0, G_MAXUSHORT); break;
    case DT_INTROSPECTION_TYPE_INT8:   *(int8_t *)p = (int8_t)CLAMP(num, G_MININT8, G_MAXINT8); break;
    case DT_INTROSPECTION_TYPE_UINT8:  *(uint8_t *)p = (uint8_t)CLAMP(num, 0, G_MAXUINT8); break;
    default:
      *err = g_strdup_printf("'%s.%s' is not a settable scalar", mod->op, name);
      return FALSE;
  }
  return TRUE;
}

// "blend.details", besides the params: darktable's details threshold, which
// keeps the module to the raw's detailed areas (> 0) or its flat ones (< 0).
// it acts only through a mask, so a module without one gets a whole-image
// drawn mask with no shapes (blend.c fills it with 1) while it is non-zero
#define BLEND_DETAILS "blend.details"
#define WHOLE_IMAGE_MASK (DEVELOP_MASK_ENABLED | DEVELOP_MASK_FLEXI)

static gboolean _write_details(dt_iop_module_t *mod, const double num, char **err)
{
  dt_develop_blend_params_t *bp = mod->blend_params;
  if(!bp || !(mod->flags() & IOP_FLAGS_SUPPORTS_BLENDING))
  {
    *err = g_strdup_printf("'%s' does not blend", mod->op);
    return FALSE;
  }
  bp->details = CLAMP(num, -1.0, 1.0);
  const gboolean on = !feqf(bp->details, 0.0f, 1e-6f);
  if(on && bp->mask_mode <= DEVELOP_MASK_ENABLED)
  {
    bp->mask_mode = WHOLE_IMAGE_MASK;
    bp->mask_id = 0;
    bp->mask_combine = 0;
  }
  else if(!on && bp->mask_mode == WHOLE_IMAGE_MASK && bp->mask_id == 0)
    bp->mask_mode = DEVELOP_MASK_DISABLED;
  return TRUE;
}

// "blend.opacity", besides the params: how much of the module's result is
// mixed in, 0-100. below 100 it needs the blending on, uniformly when the
// instance has no mask, and at 100 without a mask it is off again
#define BLEND_OPACITY "blend.opacity"

static gboolean _write_opacity(dt_iop_module_t *mod, const double num, char **err)
{
  dt_develop_blend_params_t *bp = mod->blend_params;
  if(!bp || !(mod->flags() & IOP_FLAGS_SUPPORTS_BLENDING))
  {
    *err = g_strdup_printf("'%s' does not blend", mod->op);
    return FALSE;
  }
  bp->opacity = CLAMP(num, 0.0, 100.0);
  if(bp->mask_mode <= DEVELOP_MASK_ENABLED)
    bp->mask_mode = bp->opacity < 100.0f ? DEVELOP_MASK_ENABLED : DEVELOP_MASK_DISABLED;
  return TRUE;
}

// "lens_pick" of the lens module, besides its params: 0 for the lens
// darktable matched from the EXIF (the default params'), else lenses_hash()
// of the Lensfun lens chosen in its place. the params keep the lens's name
// and its geometry, as the module's own lens menu sets them, and the method
// is Lensfun's: a raw that carries its own correction defaults to the
// embedded one, which has no use for a lens of the database. a lens the
// photo's camera does not take (Lensfun lists it for other mounts) is used
// with the Generic camera of the photo's crop factor, as the module's menu
// does: the params' camera and crop are that camera's. 0 restores the default
// params' lens, camera, crop, geometry and method, unless all are the defaults
#define LENS_PICK "lens_pick"
// read-only: 1 when Lensfun has a profile for the camera and the lens the
// default params name, so the Simple panel prefers the Lensfun method
#define LENS_LENSFUN "lens_lensfun"
#define LENS_METHOD_LENSFUN 1

static gboolean _write_lens_pick(dt_iop_module_t *mod, const double num, char **err)
{
  dt_introspection_field_t *f = NULL;
  char *lens = session_field_in(mod, mod->params, "lens", &f, err);
  const char *auto_lens = lens ? session_field_in(mod, mod->default_params, "lens", &f, err) : NULL;
  int *geom = session_field_in(mod, mod->params, "target_geom", &f, err);
  const int *auto_geom = geom ? session_field_in(mod, mod->default_params, "target_geom", &f, err) : NULL;
  int *method = session_field_in(mod, mod->params, "method", &f, err);
  const int *auto_method = method ? session_field_in(mod, mod->default_params, "method", &f, err) : NULL;
  char *camera = session_field_in(mod, mod->params, "camera", &f, err);
  const char *auto_camera = camera ? session_field_in(mod, mod->default_params, "camera", &f, err) : NULL;
  float *crop = session_field_in(mod, mod->params, "crop", &f, err);
  const float *auto_crop = crop ? session_field_in(mod, mod->default_params, "crop", &f, err) : NULL;
  if(!lens || !auto_lens || !geom || !auto_geom || !method || !auto_method
     || !camera || !auto_camera || !crop || !auto_crop) return FALSE;
  if(num <= 0.0)
  {
    // Auto written over Auto leaves the method as the card or Advanced set it;
    // Simple writes the whole lens map on every edit
    if(!g_strcmp0(lens, auto_lens) && !g_strcmp0(camera, auto_camera)) return TRUE;
    g_strlcpy(lens, auto_lens, 128);
    g_strlcpy(camera, auto_camera, 128);
    *crop = *auto_crop;
    *geom = *auto_geom;
    *method = *auto_method;
    return TRUE;
  }
  char model[128];
  int type = 0;
  if(!lenses_find((unsigned)num, model, sizeof model, &type))
  {
    // the lens already set, by a sidecar written with a newer database: Simple
    // writes the whole lens map on every edit, so leave it as it is
    if((unsigned)num == lenses_hash(lens)) return TRUE;
    *err = g_strdup("no such lens in the Lensfun database");
    return FALSE;
  }
  const dt_image_t *img = &_s.dev.image_storage;
  if(lenses_fits(img->exif_maker, img->exif_model, model))
  {
    g_strlcpy(camera, auto_camera, 128);
    *crop = *auto_crop;
  }
  else
  {
    char generic[128];
    float gcrop = 0.0f;
    if(!lenses_generic(img->exif_maker, img->exif_model, img->exif_crop, generic, sizeof generic, &gcrop))
    {
      *err = g_strdup("no generic camera for this crop factor");
      return FALSE;
    }
    g_strlcpy(camera, generic, 128);
    *crop = gcrop;
  }
  g_strlcpy(lens, model, 128);
  *geom = type ? type : *auto_geom;
  *method = LENS_METHOD_LENSFUN;
  return TRUE;
}

// Scalar choices for colorin's (type, filename) pairs. Zero restores this
// image's defaults; built-ins use type + 1, ICC files a stable filename hash.
// Keep the filename in native params/XMP, never the menu index.
static guint64 _profile_id(const int type, const char *filename)
{
  // Match darktable's basename-based ICC lookup, including sidecars copied
  // between operating systems with different path separators.
  const char *base = filename;
  for(const char *c = filename; *c; c++) if(*c == '/' || *c == '\\') base = c + 1;
  return type == DT_COLORSPACE_FILE ? 256ULL + g_str_hash(base) : (guint64)type + 1;
}

static gboolean _profile_fields(dt_iop_module_t *mod, void *params, const gboolean work,
                                 int **type, char **filename, char **err)
{
  dt_introspection_field_t *f = NULL;
  *type = session_field_in(mod, params, work ? "type_work" : "type", &f, err);
  *filename = *type ? session_field_in(mod, params, work ? "filename_work" : "filename", &f, err) : NULL;
  return *type && *filename;
}

static gboolean _read_profile(dt_iop_module_t *mod, const gboolean defaults, const gboolean work,
                              double *num, char **err)
{
  int *type; char *filename;
  if(!_profile_fields(mod, defaults ? mod->default_params : mod->params, work, &type, &filename, err))
    return FALSE;
  *num = _profile_id(*type, filename);
  return TRUE;
}

// the input profiles this photo carries itself, which colorin.c's menu
// lists before the global ones (update_profile_list): an embedded ICC
// profile (a JPEG's, a TIFF's), a DNG's or EXR's embedded matrix, a DNG's
// forward matrix and its look table. writes `types`, returns their number
static int _image_profiles(dt_colorspaces_color_profile_type_t types[4])
{
  int n = 0;
  const dt_image_t *img = dt_image_cache_get(_s.dev.image_storage.id, 'r');
  const gboolean icc = img && img->profile, look = img && img->profile_hsm_data;
  dt_image_cache_read_release(img);
  const dt_image_t *st = &_s.dev.image_storage;
  if(icc) types[n++] = DT_COLORSPACE_EMBEDDED_ICC;
  if(dt_is_valid_colormatrix(st->d65_color_matrix[0]))
  {
    types[n++] = DT_COLORSPACE_EMBEDDED_MATRIX;
    if(!dt_is_valid_colormatrix(st->dng_forward_matrix[0]) && look) types[n++] = DT_COLORSPACE_DNG_LOOK;
  }
  if(dt_is_valid_colormatrix(st->dng_forward_matrix[0])) types[n++] = DT_COLORSPACE_FORWARD_MATRIX;
  return n;
}

static gboolean _write_profile(dt_iop_module_t *mod, const gboolean work, const double num, char **err)
{
  int *type; char *filename;
  if(!_profile_fields(mod, mod->params, work, &type, &filename, err)) return FALSE;
  if(num == 0)
  {
    int *def_type; char *def_filename;
    if(!_profile_fields(mod, mod->default_params, work, &def_type, &def_filename, err)) return FALSE;
    *type = *def_type;
    g_strlcpy(filename, def_filename, DT_IOP_COLOR_ICC_LEN);
    return TRUE;
  }
  // Unavailable profiles kept in a sidecar must survive edits to the other
  // choice. Choosing a different unavailable file is an error.
  if(num == _profile_id(*type, filename)) return TRUE;
  const dt_colorspaces_color_profile_t *chosen = NULL;
  for(const GList *l = darktable.color_profiles->profiles; l; l = l->next)
  {
    const dt_colorspaces_color_profile_t *p = l->data;
    if((work ? p->work_pos : p->in_pos) < 0 || num != _profile_id(p->type, p->filename)) continue;
    if(chosen && (p->type != chosen->type || strcmp(p->filename, chosen->filename)))
    {
      *err = g_strdup("ambiguous color profile identifier");
      return FALSE;
    }
    chosen = p;
  }
  // Camera profiles are image-specific, outside the global profile list,
  // as are the profiles the photo carries itself
  dt_colorspaces_color_profile_type_t own[4];
  const int n_own = !chosen && !work ? _image_profiles(own) : 0;
  gboolean image_specific = !chosen && !work && (num == DT_COLORSPACE_STANDARD_MATRIX + 1
                                                 || num == DT_COLORSPACE_ENHANCED_MATRIX + 1);
  for(int k = 0; k < n_own; k++) image_specific |= num == own[k] + 1;
  if(image_specific)
  {
    *type = (int)num - 1;
    filename[0] = '\0';
    return TRUE;
  }
  if(!chosen)
  {
    *err = g_strdup("color profile unavailable or unsuitable for this role");
    return FALSE;
  }
  *type = chosen->type;
  g_strlcpy(filename, chosen->filename, DT_IOP_COLOR_ICC_LEN);
  return TRUE;
}

gboolean session_write_field(dt_iop_module_t *mod, const char *name, const double num,
                             char **err)
{
  if(!g_strcmp0(mod->op, "retouch") && g_str_has_prefix(name, "shape_scale:"))
    return masks_retouch_move(mod, name + strlen("shape_scale:"), num, err);
  if(!g_strcmp0(mod->op, "temperature")) wb_show_own(mod);
  if(!g_strcmp0(mod->op, "colorin")
     && (!g_strcmp0(name, "input_profile") || !g_strcmp0(name, "working_profile")))
    return _write_profile(mod, !strcmp(name, "working_profile"), num, err);
  if(!g_strcmp0(name, BLEND_DETAILS)) return _write_details(mod, num, err);
  if(!g_strcmp0(name, BLEND_OPACITY)) return _write_opacity(mod, num, err);
  if(!g_strcmp0(name, LENS_PICK) && !g_strcmp0(mod->op, "lens")) return _write_lens_pick(mod, num, err);
  if(files_is_field(mod, name)) return files_write(mod, name, num, err);
  if(cmap_is_field(mod, name)) return cmap_write(mod, name, num, err);
  if(!g_strcmp0(name, "imgid") && !g_strcmp0(mod->op, "overlay")) return files_overlay_write(mod, num, err);
  if((!g_strcmp0(name, WB_TEMP) || !g_strcmp0(name, WB_TINT)) && !g_strcmp0(mod->op, "temperature"))
    return wb_write(mod, name, num, err);
  if((!g_strcmp0(name, WB_SETTING) || !g_strcmp0(name, WB_TUNE)) && !g_strcmp0(mod->op, "temperature"))
    return wb_setting_write(mod, name, num, err);
  const gboolean ok = session_write_field_in(mod, mod->params, name, num, err);
  // temperature.c: gui_changed, a direct edit of a coefficient is user modified
  if(ok && !g_strcmp0(mod->op, "temperature")
     && (!strcmp(name, "red") || !strcmp(name, "green") || !strcmp(name, "blue") || !strcmp(name, "various")))
    wb_mark_user(mod);
  return ok;
}

// read from the live params, or from the defaults the image was given
gboolean session_read_field(dt_iop_module_t *mod, const char *name,
                            const gboolean from_defaults, double *num, char **err)
{
  if(!from_defaults && !g_strcmp0(mod->op, "temperature")) wb_show_own(mod);
  if(!g_strcmp0(name, "various") && !g_strcmp0(mod->op, "temperature"))
    return wb_various_read(mod, from_defaults, num, err);
  if(!g_strcmp0(name, WB_TROUBLE) && (!g_strcmp0(mod->op, "temperature") || !g_strcmp0(mod->op, "channelmixerrgb")))
    return wb_trouble_read(mod, num);
  if((!g_strcmp0(name, WB_ILLUMINANT_X) || !g_strcmp0(name, WB_ILLUMINANT_Y)) && !g_strcmp0(mod->op, "channelmixerrgb"))
    return wb_illuminant_read(mod, name, from_defaults, num);
  if(!g_strcmp0(mod->op, "colorin")
     && (!g_strcmp0(name, "input_profile") || !g_strcmp0(name, "working_profile")))
    return _read_profile(mod, from_defaults, !strcmp(name, "working_profile"), num, err);
  if(!g_strcmp0(name, BLEND_DETAILS))
  {
    const dt_develop_blend_params_t *bp = from_defaults ? mod->default_blendop_params : mod->blend_params;
    *num = bp ? bp->details : 0.0;
    return TRUE;
  }
  if(!g_strcmp0(name, BLEND_OPACITY))
  {
    const dt_develop_blend_params_t *bp = from_defaults ? mod->default_blendop_params : mod->blend_params;
    // the opacity of a blending that is off has no effect
    *num = bp && bp->mask_mode != DEVELOP_MASK_DISABLED ? bp->opacity : 100.0;
    return TRUE;
  }
  if((!g_strcmp0(name, WB_TEMP) || !g_strcmp0(name, WB_TINT)) && !g_strcmp0(mod->op, "temperature"))
    return wb_read(mod, name, from_defaults, num, err);
  if((!g_strcmp0(name, WB_SETTING) || !g_strcmp0(name, WB_TUNE) || !g_strcmp0(name, WB_LOCKED))
     && !g_strcmp0(mod->op, "temperature"))
    return wb_setting_read(mod, name, from_defaults, num, err);
  if(files_is_field(mod, name)) return files_read(mod, name, from_defaults, num, err);
  if(cmap_is_field(mod, name)) return cmap_read(mod, name, from_defaults, num, err);
  if(!g_strcmp0(name, LENS_LENSFUN) && !g_strcmp0(mod->op, "lens"))
  {
    dt_introspection_field_t *lf = NULL;
    const char *auto_lens = session_field_in(mod, mod->default_params, "lens", &lf, err);
    if(!auto_lens) return FALSE;
    const dt_image_t *img = &_s.dev.image_storage;
    *num = lenses_has_profile(img->exif_maker, img->exif_model, auto_lens) ? 1.0 : 0.0;
    return TRUE;
  }
  if(!g_strcmp0(name, LENS_PICK) && !g_strcmp0(mod->op, "lens"))
  {
    dt_introspection_field_t *lf = NULL;
    const char *lens = from_defaults ? NULL : session_field_in(mod, mod->params, "lens", &lf, err);
    const char *auto_lens = from_defaults ? NULL : session_field_in(mod, mod->default_params, "lens", &lf, err);
    // a lens used with a generic camera reads as a pick even when it is the
    // matched lens's own name
    const char *camera = from_defaults ? NULL : session_field_in(mod, mod->params, "camera", &lf, err);
    const char *auto_camera = from_defaults ? NULL : session_field_in(mod, mod->default_params, "camera", &lf, err);
    *num = lens && auto_lens && (g_strcmp0(lens, auto_lens) || (camera && auto_camera && g_strcmp0(camera, auto_camera)))
      ? lenses_hash(lens) : 0.0;
    return TRUE;
  }
  dt_introspection_field_t *f = NULL;
  const void *p = session_field_in(mod, from_defaults ? mod->default_params : mod->params,
                            name, &f, err);
  if(!p) return FALSE;
  switch(f->header.type)
  {
    case DT_INTROSPECTION_TYPE_FLOAT:  *num = *(const float *)p; break;
    case DT_INTROSPECTION_TYPE_DOUBLE: *num = *(const double *)p; break;
    case DT_INTROSPECTION_TYPE_INT:
    case DT_INTROSPECTION_TYPE_ENUM:   *num = *(const int *)p; break;
    case DT_INTROSPECTION_TYPE_UINT:   *num = *(const unsigned int *)p; break;
    case DT_INTROSPECTION_TYPE_BOOL:   *num = *(const gboolean *)p ? 1.0 : 0.0; break;
    case DT_INTROSPECTION_TYPE_SHORT:  *num = *(const short *)p; break;
    case DT_INTROSPECTION_TYPE_USHORT: *num = *(const unsigned short *)p; break;
    case DT_INTROSPECTION_TYPE_INT8:   *num = *(const int8_t *)p; break;
    case DT_INTROSPECTION_TYPE_UINT8:  *num = *(const uint8_t *)p; break;
    default:
      *err = g_strdup_printf("'%s.%s' is not a readable scalar", mod->op, name);
      return FALSE;
  }
  return TRUE;
}

// a mask's refinements in an instance's blend parameters, from `refine`'s
// feather (px, 0-250), blur (px, 0-100), detail and contrast (-1-1); a
// missing one is left
void session_refine_into(dt_develop_blend_params_t *bp, JsonObject *refine)
{
  if(!refine) return;
  if(json_object_has_member(refine, "feather"))
    bp->feathering_radius = CLAMP(json_object_get_double_member(refine, "feather"), 0.0, 250.0);
  if(json_object_has_member(refine, "blur"))
    bp->blur_radius = CLAMP(json_object_get_double_member(refine, "blur"), 0.0, 100.0);
  if(json_object_has_member(refine, "detail"))
    bp->details = CLAMP(json_object_get_double_member(refine, "detail"), -1.0, 1.0);
  if(json_object_has_member(refine, "contrast"))
    bp->contrast = CLAMP(json_object_get_double_member(refine, "contrast"), -1.0, 1.0);
}

// with `instance`, the instance of that name (made when missing) instead
// of the first; with `mask`, the mask group of that name drives it, at
// `opacity` (0-100; negative leaves it) and with `refine` (session_refine_into())
// the module a placement names: "op" is its first instance, "op#name" the
// instance so named; one not made yet is no constraint
static dt_iop_module_t *_place_target(const char *name)
{
  const char *hash = strchr(name, '#');
  if(!hash) return dt_iop_get_module_by_op_priority(_s.dev.iop, name, -1);
  gchar *op = g_strndup(name, hash - name);
  dt_iop_module_t *m = session_find_named(op, hash + 1);
  g_free(op);
  return m;
}

// move `mod` behind each of `after` (a comma-separated list, in order) that
// it runs ahead of, then ahead of `before` if it runs behind it, by the
// rules darktable's own module reordering obeys. a list keeps an instance
// behind modules that may each come last, such as the Zone System's
// placement behind both the color equalizer and the B&W conversion
static gboolean _place(dt_iop_module_t *mod, const char *after, const char *before, gboolean *moved,
                       char **err)
{
  gchar **prevs = after ? g_strsplit(after, ",", -1) : NULL;
  for(int k = 0; prevs && prevs[k]; k++)
  {
    dt_iop_module_t *prev = _place_target(prevs[k]);
    if(!prev || prev == mod || mod->iop_order > prev->iop_order) continue;
    if(!dt_ioppr_check_can_move_after_iop(_s.dev.iop, mod, prev)
       || !dt_ioppr_move_iop_after(&_s.dev, mod, prev))
    {
      *err = g_strdup_printf("cannot move '%s' after '%s'", mod->op, prevs[k]);
      g_strfreev(prevs);
      return FALSE;
    }
    *moved = TRUE;
  }
  g_strfreev(prevs);
  dt_iop_module_t *next = before ? _place_target(before) : NULL;
  if(next && next != mod && mod->iop_order > next->iop_order)
  {
    if(!dt_ioppr_check_can_move_before_iop(_s.dev.iop, mod, next)
       || !dt_ioppr_move_iop_before(&_s.dev, mod, next))
    {
      *err = g_strdup_printf("cannot move '%s' before '%s'", mod->op, before);
      return FALSE;
    }
    *moved = TRUE;
  }
  // the preview pipe's nodes follow the new order too
  if(*moved) _s.iop_gen++;
  return TRUE;
}

// a module darktable's order tables do not know, one of Immage's own, joins
// the photo's order on its first edit, right after rawprepare: darktable keeps
// that order with the photo as a custom one, so its history is read back. the
// denoise goes after the removals, whose samples it must see. TRUE when it
// was added
static gboolean _order_add(dt_iop_module_t *mod)
{
  gboolean own = FALSE;
  for(size_t k = 0; k < G_N_ELEMENTS(_plugins); k++) own |= !strcmp(mod->op, _plugins[k].op);
  if(!own
     || dt_ioppr_get_iop_order_link(_s.dev.iop_order_list, mod->op, mod->multi_priority))
    return FALSE;
  GList *prev = strcmp(mod->op, "aidenoise") ? NULL
                                             : dt_ioppr_get_iop_order_link(_s.dev.iop_order_list, "airemove", 0);
  if(!prev) prev = dt_ioppr_get_iop_order_link(_s.dev.iop_order_list, "rawprepare", 0);
  if(!prev) return FALSE;
  dt_iop_order_entry_t *e = calloc(1, sizeof(dt_iop_order_entry_t));
  g_strlcpy(e->operation, mod->op, sizeof(e->operation));
  e->instance = mod->multi_priority;
  _s.dev.iop_order_list = g_list_insert_before(_s.dev.iop_order_list, g_list_next(prev), e);
  // resync leaves a module outside the order where it was
  mod->iop_order = 0;
  dt_ioppr_resync_modules_order(&_s.dev);
  _s.iop_gen++;
  return TRUE;
}

// the instance of `op` with multi_priority `priority`; 0 is the first
dt_iop_module_t *session_module_at(const char *op, const int priority, char **err)
{
  if(!priority) return session_module(op, err);
  dt_iop_module_t *mod = op && priority > 0 ? dt_iop_get_module_by_op_priority(_s.dev.iop, op, priority) : NULL;
  if(!mod) *err = g_strdup_printf("module '%s' has no instance at priority %d", op ? op : "(none)", priority);
  return mod;
}

gboolean session_set(const char *op, const char *field, JsonNode *value,
                     JsonObject *params, const gboolean has_enabled,
                     const gboolean enabled, const char *after, const char *before,
                     const char *instance, const char *mask, const gboolean anchored, const gboolean invert,
                     const double opacity, JsonObject *refine, const int priority, char **err)
{
  const int gen = _s.iop_gen;
  // `priority`, an instance's multi_priority as `instances` lists it, is the
  // other way to name one that exists; 0 is the first instance, as before
  if(instance && priority)
  {
    *err = g_strdup("give an instance name or a priority, not both");
    return FALSE;
  }
  // an instance placed by `after` or `before` is not also put after the
  // mask anchor, which would leave it behind modules it must precede
  dt_iop_module_t *mod = instance ? masks_named_instance(op, instance, anchored && !after && !before, err)
                                  : session_module_at(op, priority, err);
  if(!mod) return FALSE;
  // kept to tell a request that changes nothing (masks_named_instance() bumps
  // iop_gen for a new instance, which always gets its history item)
  void *was = gen == _s.iop_gen && !mask ? g_malloc(mod->params_size) : NULL;
  if(was) memcpy(was, mod->params, mod->params_size);
  // and the blend params, which "blend.details" and "blend.opacity" alone change
  dt_develop_blend_params_t was_blend = { 0 };
  if(mod->blend_params) memcpy(&was_blend, mod->blend_params, sizeof(was_blend));
  const gboolean was_enabled = mod->enabled;

  gboolean moved = _order_add(mod);
  if(!_place(mod, after, before, &moved, err)) return FALSE;

  // one of color calibration's illuminant controls edited alone
  GList *members = params ? json_object_get_members(params) : NULL;
  const char *alone = field ? field : members && !members->next ? members->data : NULL;
  const gboolean illuminant_edit = alone && !g_strcmp0(mod->op, "channelmixerrgb")
    && (!strcmp(alone, "illuminant") || !strcmp(alone, "illum_fluo") || !strcmp(alone, "illum_led")
        || !strcmp(alone, "temperature"));
  const gboolean custom_xy_edit = !illuminant_edit && !g_strcmp0(mod->op, "channelmixerrgb")
    && ((field && (!strcmp(field, "x") || !strcmp(field, "y")))
        || (params && (json_object_has_member(params, "x") || json_object_has_member(params, "y"))
            && !json_object_has_member(params, "temperature")));
  double illuminant_was = 0.0;
  if(illuminant_edit && !session_read_field(mod, "illuminant", FALSE, &illuminant_was, err))
  {
    g_list_free(members);
    return FALSE;
  }

  gboolean any = FALSE;
  if(field)
  {
    const double num = value && JSON_NODE_HOLDS_VALUE(value) ? json_node_get_double(value) : 0.0;
    if(!session_write_field(mod, field, num, err))
    {
      g_list_free(members);
      return FALSE;
    }
    any = TRUE;
  }
  if(params)
  {
    GList *names = json_object_get_members(params);
    for(GList *n = names; n; n = g_list_next(n))
    {
      if(!session_write_field(mod, n->data, json_object_get_double_member(params, n->data), err))
      {
        g_list_free(names);
        g_list_free(members);
        return FALSE;
      }
      any = TRUE;
    }
    g_list_free(names);
  }
  if(illuminant_edit) wb_illuminant_changed(mod, alone, (int)illuminant_was);
  if(custom_xy_edit) wb_illuminant_custom_changed(mod);
  g_list_free(members);

  if(has_enabled) mod->enabled = enabled;
  else if(any) mod->enabled = TRUE;
  if(mask && !masks_attach_mask(mod, mask, invert, err)) return FALSE;
  if(mask && opacity >= 0.0) mod->blend_params->opacity = CLAMP(opacity, 0.0, 100.0);
  if(mask) session_refine_into(mod->blend_params, refine);
  // a client may send a module it keeps off and at neutral alongside the
  // one doing the work, as the app does for a tool's unchosen module. an
  // item for it would split the other module's items, which darktable
  // merges only when they follow each other, and the preview pipe replays
  // every item on each render (session_ppipe_ready()); the tone equalizer's
  // commit is costly enough that its 160 px previews grew 14 -> 105 ms
  const gboolean same = was && !moved && mod->enabled == was_enabled
                        && !memcmp(was, mod->params, mod->params_size)
                        && (!mod->blend_params
                            || !memcmp(&was_blend, mod->blend_params, sizeof(was_blend)));
  g_free(was);
  if(same) return TRUE;
  // A supplied triplet is a complete copy of the source's native identity.
  // It can explicitly be unbound, as in a shipped look or an older edit.
  const gboolean explicit_film_pack = params && json_object_has_member(params, "lut_hash")
    && json_object_has_member(params, "pack_hash") && json_object_has_member(params, "upsampling_hash");
  if(mod->enabled && !explicit_film_pack) film_spektra_stamp(mod);
  // with a mask, the history item carries the shapes too
  if(mask) dt_dev_add_masks_history_item_ext(&_s.dev, mod, mod->enabled, TRUE);
  else dt_dev_add_history_item_ext(&_s.dev, mod, mod->enabled, TRUE);
  // the module a drag moves next, whose input a GPU pipe then copies back
  // to the pipe cache (patched pixelpipe_hb.c, important_input); without
  // it every GPU frame reran from the raw. no_image above leaves it unset
  if(mod->enabled) _s.dev.history_last_module = mod;

  // a new order means new pipe nodes; otherwise only the top item changed
  session_changed(moved ? DT_DEV_PIPE_REMOVE : DT_DEV_PIPE_TOP_CHANGED);
  return TRUE;
}

// an instance's whole state, params and blend params in base64, as
// `module_state` replies it and takes it back for undo
void session_module_state_json(JsonBuilder *b, const dt_iop_module_t *mod, const gboolean include_blend)
{
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "enabled");
  json_builder_add_boolean_value(b, mod->enabled);
  gchar *params = g_base64_encode(mod->params, mod->params_size);
  json_builder_set_member_name(b, "params");
  json_builder_add_string_value(b, params);
  g_free(params);
  gchar *blend = include_blend && mod->blend_params
    ? g_base64_encode((const guchar *)mod->blend_params, sizeof(dt_develop_blend_params_t)) : NULL;
  json_builder_set_member_name(b, "blend");
  if(blend) json_builder_add_string_value(b, blend); else json_builder_add_null_value(b);
  g_free(blend);
  json_builder_end_object(b);
}

// a blob of session_module_state_json() back into `dst`, if it is the right size
static gboolean _unbase64_into(const char *text, void *dst, const size_t size)
{
  if(!text) return FALSE;
  gsize len = 0;
  guchar *raw = g_base64_decode(text, &len);
  const gboolean fits = len == size;
  if(fits) memcpy(dst, raw, size);
  g_free(raw);
  return fits;
}

// darktable's module preset menu for one instance (gui/presets.c, _iop_query,
// _iop_bind, _iop_is_disabled, _iop_is_active), as `presets` in `b`: the
// rows for this photo's camera, lens and exposure, built-in ones last unless
// `modules/default_presets_first`, and the built-ins left out when
// `plugins/darkroom/hide_default_presets` is set. a name keeps its "|" levels
static gboolean _preset_has_mask(const dt_develop_blend_params_t *blend)
{
  return blend && ((blend->mask_mode & (DEVELOP_MASK_MASK | DEVELOP_MASK_RASTER))
                   || dt_is_valid_maskid(blend->mask_id));
}

// The editing-presets panel needs the installed module preset names before a
// photo is open. Keep this catalog as the same small menu-shaped reply used by
// session_presets. Per-photo matching and applicability still come from the
// regular module query when a preset is applied.
static gboolean _catalog_presets(JsonBuilder *b, char **err)
{
  sqlite3_stmt *stmt = NULL;
  const gboolean hide_default = dt_conf_get_bool("plugins/darkroom/hide_default_presets");
  const int rc = sqlite3_prepare_v2(dt_database_get(darktable.db),
                                    "SELECT operation, name, description, writeprotect, op_version "
                                    "FROM data.presets ORDER BY LOWER(operation), writeprotect, LOWER(name), rowid",
                                    -1, &stmt, NULL);
  if(rc != SQLITE_OK)
  {
    *err = g_strdup(sqlite3_errmsg(dt_database_get(darktable.db)));
    return FALSE;
  }
  json_builder_set_member_name(b, "presets");
  json_builder_begin_array(b);
  int step;
  while((step = sqlite3_step(stmt)) == SQLITE_ROW)
  {
    const char *op = (const char *)sqlite3_column_text(stmt, 0);
    const dt_iop_module_so_t *so = op ? dt_iop_get_module_so(op) : NULL;
    if(!so || dt_iop_so_is_hidden(so) || so->version() != sqlite3_column_int(stmt, 4)) continue;
    const gboolean builtin = sqlite3_column_int(stmt, 3) != 0;
    if(hide_default && builtin) continue;
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "op");
    json_builder_add_string_value(b, op);
    json_builder_set_member_name(b, "name");
    json_builder_add_string_value(b, (const char *)sqlite3_column_text(stmt, 1));
    json_builder_set_member_name(b, "description");
    json_builder_add_string_value(b, (const char *)sqlite3_column_text(stmt, 2));
    json_builder_set_member_name(b, "builtin");
    json_builder_add_boolean_value(b, builtin);
    json_builder_set_member_name(b, "applicable");
    json_builder_add_boolean_value(b, TRUE);
    json_builder_set_member_name(b, "version");
    json_builder_add_int_value(b, sqlite3_column_int(stmt, 4));
    json_builder_set_member_name(b, "active");
    json_builder_add_boolean_value(b, FALSE);
    json_builder_end_object(b);
  }
  sqlite3_finalize(stmt);
  json_builder_end_array(b);
  if(step == SQLITE_DONE) return TRUE;
  *err = g_strdup(sqlite3_errmsg(dt_database_get(darktable.db)));
  return FALSE;
}

// An INSERT protects existing user and built-in presets via the unique
// name/operation/version index. Immage's presets are applied manually.
static gboolean _write_preset(const dt_iop_module_t *mod, const char *name,
                              const char *description, const void *params, const int params_size,
                              const gboolean enabled, const dt_develop_blend_params_t *blend,
                              const char *instance_name, const gboolean renamed,
                              const gboolean save, const int version, char **err)
{
  const char *sql = save
    ? "INSERT INTO data.presets"
      " (name, operation, op_version, description, op_params, enabled, blendop_params, blendop_version,"
      "  multi_priority, multi_name, multi_name_hand_edited, model, maker, lens,"
      "  iso_min, iso_max, exposure_min, exposure_max, aperture_min, aperture_max,"
      "  focal_length_min, focal_length_max, writeprotect, autoapply, filter, def, format)"
      " VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10, '%', '%', '%',"
      "  0, 1e6, 0, 1e6, 0, 1e6, 0, 1e6, 0, 0, 0, 0, 0)"
    : "DELETE FROM data.presets WHERE name = ?1 AND operation = ?2 AND op_version = ?3 AND writeprotect = 0";
  sqlite3 *db = dt_database_get(darktable.db);
  sqlite3_stmt *stmt = NULL;
  int rc = sqlite3_prepare_v2(db, sql, -1, &stmt, NULL);
  if(rc == SQLITE_OK)
  {
    sqlite3_bind_text(stmt, 1, name, -1, SQLITE_STATIC);
    sqlite3_bind_text(stmt, 2, mod->op, -1, SQLITE_STATIC);
    sqlite3_bind_int(stmt, 3, version);
    if(save)
    {
      sqlite3_bind_text(stmt, 4, description, -1, SQLITE_STATIC);
      sqlite3_bind_blob(stmt, 5, params, params_size, SQLITE_STATIC);
      sqlite3_bind_int(stmt, 6, enabled);
      sqlite3_bind_blob(stmt, 7, blend, sizeof(*blend), SQLITE_STATIC);
      sqlite3_bind_int(stmt, 8, dt_develop_blend_version());
      sqlite3_bind_text(stmt, 9, instance_name, -1, SQLITE_STATIC);
      sqlite3_bind_int(stmt, 10, renamed);
    }
    rc = sqlite3_step(stmt);
  }
  const gboolean changed = rc == SQLITE_DONE && sqlite3_changes(db) == 1;
  if(!changed)
    *err = g_strdup(rc == SQLITE_DONE ? "user preset does not exist" : sqlite3_errmsg(db));
  sqlite3_finalize(stmt);
  return changed;
}

static gboolean _change_preset(const dt_iop_module_t *mod, const char *action,
                               const char *name, const int version, char **err)
{
  const gboolean save = !g_strcmp0(action, "save");
  if(!name || !*name || (!save && g_strcmp0(action, "delete")))
  {
    *err = g_strdup("invalid preset action or name");
    return FALSE;
  }
  const char *owner = masks_instance_owner(mod);
  const gboolean mask_owned = !g_strcmp0(owner, "mask");
  const dt_develop_blend_params_t *blend = mask_owned ? mod->default_blendop_params : mod->blend_params;
  if(save && ((owner && !mask_owned) || _preset_has_mask(blend)))
  {
    *err = g_strdup("this module uses settings tied to the current photo");
    return FALSE;
  }
  return _write_preset(mod, name, "", mod->params, mod->params_size, mask_owned || mod->enabled,
                       blend, name, FALSE, save, save ? mod->version() : version, err);
}

static xmlNodePtr _preset_element(xmlNodePtr parent, const char *tag)
{
  for(xmlNodePtr child = parent ? parent->children : NULL; child; child = child->next)
    if(child->type == XML_ELEMENT_NODE && !xmlStrcmp(child->name, BAD_CAST tag)) return child;
  return NULL;
}

static char *_preset_text(xmlNodePtr parent, const char *tag)
{
  xmlNodePtr node = _preset_element(parent, tag);
  xmlChar *value = node ? xmlNodeGetContent(node) : NULL;
  char *text = g_strdup(value ? (const char *)value : "");
  xmlFree(value);
  return text;
}

// darktable writes hex or a gzNN prefix followed by zlib-compressed base64.
// Use a bounded destination so inputs cannot grow beyond the expected blob.
static int _decode_preset_blob(const char *text, void *dst, const gsize capacity)
{
  const size_t len = strlen(text);
  if(g_str_has_prefix(text, "gz"))
  {
    if(len < 5 || !g_ascii_isdigit(text[2]) || !g_ascii_isdigit(text[3])) return -1;
    gsize compressed_size, read = 0, written = 0;
    g_autofree guchar *compressed = g_base64_decode(text + 4, &compressed_size);
    g_autoptr(GZlibDecompressor) decoder = g_zlib_decompressor_new(G_ZLIB_COMPRESSOR_FORMAT_ZLIB);
    const GConverterResult result = g_converter_convert(G_CONVERTER(decoder), compressed, compressed_size,
      dst, capacity, G_CONVERTER_INPUT_AT_END, &read, &written, NULL);
    return result == G_CONVERTER_FINISHED && read == compressed_size ? (int)written : -1;
  }
  if(len % 2 || len / 2 > capacity) return -1;
  int decoded_size = 0;
  g_autofree unsigned char *decoded = dt_exif_xmp_decode(text, len, &decoded_size);
  if(!decoded) return -1;
  memcpy(dst, decoded, decoded_size);
  return decoded_size;
}

static gboolean _import_preset(dt_iop_module_t *mod, const char *xml, char **err)
{
  const size_t len = xml ? strlen(xml) : 0;
  if(!len || len > 1024 * 1024)
  {
    *err = g_strdup("missing or oversized darktable preset");
    return FALSE;
  }
  xmlDocPtr doc = xmlReadMemory(xml, len, NULL, NULL, XML_PARSE_NONET | XML_PARSE_NOERROR | XML_PARSE_NOWARNING);
  xmlNodePtr root = doc ? xmlDocGetRootElement(doc) : NULL;
  xmlNodePtr preset = root && !doc->intSubset && !doc->extSubset
    && !xmlStrcmp(root->name, BAD_CAST "darktable_preset") ? _preset_element(root, "preset") : NULL;
  if(!preset || !_preset_element(preset, "op_params"))
  {
    if(doc) xmlFreeDoc(doc);
    *err = g_strdup("invalid darktable preset file");
    return FALSE;
  }
  g_autofree char *name = _preset_text(preset, "name");
  g_autofree char *operation = _preset_text(preset, "operation");
  g_autofree char *version = _preset_text(preset, "op_version");
  g_autofree char *params_text = _preset_text(preset, "op_params");
  g_autofree char *enabled = _preset_text(preset, "enabled");
  g_autofree char *blend_text = _preset_text(preset, "blendop_params");
  g_autofree char *blend_version = _preset_text(preset, "blendop_version");
  g_autofree char *description = _preset_text(preset, "description");
  g_autofree char *label = _preset_text(preset, "multi_name");
  g_autofree char *renamed = _preset_text(preset, "multi_name_hand_edited");
  xmlFreeDoc(doc);

  if(!*g_strstrip(name) || g_strcmp0(operation, mod->op))
  {
    *err = g_strdup("the preset has no name or belongs to a different darktable module");
    return FALSE;
  }
  char *end = NULL;
  if(g_ascii_strtoll(version, &end, 10) != mod->version() || *end)
  {
    *err = g_strdup("the preset was exported with an incompatible darktable module version");
    return FALSE;
  }
  g_autofree void *params = *params_text ? g_malloc(mod->params_size + 1) : NULL;
  if(params && _decode_preset_blob(params_text, params, mod->params_size + 1) != mod->params_size)
  {
    *err = g_strdup("the preset contains invalid adjustment data");
    return FALSE;
  }
  dt_develop_blend_params_t blend;
  if(*blend_text)
  {
    unsigned char raw[4096];
    const int size = _decode_preset_blob(blend_text, raw, sizeof(raw));
    const int version_number = g_ascii_strtoll(blend_version, &end, 10);
    const int current = dt_develop_blend_version();
    gboolean invalid = *end || size <= 0 || version_number <= 0 || version_number > current;
    if(!invalid && version_number == current)
    {
      invalid = size != sizeof(blend);
      if(!invalid) memcpy(&blend, raw, sizeof(blend));
    }
    else if(!invalid)
    {
#ifdef IMMAGE_STYLE_BLEND_READER
      invalid = dt_develop_blend_params_read(mod, raw, size, version_number, &blend, -1, TRUE, NULL);
#else
      invalid = dt_develop_blend_legacy_params(mod, raw, version_number, &blend, current, size);
#endif
    }
    if(invalid)
    {
      *err = g_strdup("the preset contains invalid or unsupported blend data");
      return FALSE;
    }
  }
  if(*blend_text && _preset_has_mask(&blend))
  {
    *err = g_strdup("the preset contains a drawn or raster mask");
    return FALSE;
  }
  return _write_preset(mod, name, description, params, params ? mod->params_size : 0,
                       !strcmp(enabled, "1"), *blend_text ? &blend : NULL,
                       *label ? label : name, !strcmp(renamed, "1"), TRUE, mod->version(), err);
}

gboolean session_presets(const char *op, const int priority, const char *action, const char *name,
                         const int version, const dt_imgid_t imgid, const char *xml,
                         JsonBuilder *b, char **err)
{
  if((!op || !*op) && !action && !dt_is_valid_imgid(imgid)) return _catalog_presets(b, err);
  if(!_s.open) { *err = g_strdup("no image open"); return FALSE; }
  if(dt_is_valid_imgid(imgid) && imgid != _s.imgid)
  {
    *err = g_strdup("the active photo changed");
    return FALSE;
  }
  dt_iop_module_t *mod = session_module_at(op, priority, err);
  if(!mod) return FALSE;
  if(dt_iop_is_hidden(mod))
  {
    *err = g_strdup("this module has no preset menu");
    return FALSE;
  }
  if(!g_strcmp0(action, "import"))
  {
    if(!_import_preset(mod, xml, err)) return FALSE;
  }
  else if(action && !_change_preset(mod, action, name, version, err)) return FALSE;
  const dt_image_t *image = &_s.dev.image_storage;
  const gboolean default_first = dt_conf_get_bool("modules/default_presets_first");
  const gboolean hide_default = dt_conf_get_bool("plugins/darkroom/hide_default_presets");
  char *format_filter = dt_presets_get_filter(image);
  // clang-format off
  gchar *query = g_strdup_printf
    ("SELECT name, op_params, writeprotect, description, blendop_params, "
     "  op_version, enabled"
     " FROM data.presets"
     " WHERE operation=?1"
     "   AND (filter=0"
     "          OR"
     "       (((?2 LIKE model AND ?3 LIKE maker) OR (?4 LIKE model AND ?5 LIKE maker))"
     "        AND ?6 LIKE lens"
     "        AND ?7 BETWEEN iso_min AND iso_max"
     "        AND ?8 BETWEEN exposure_min AND exposure_max"
     "        AND ?9 BETWEEN aperture_min AND aperture_max"
     "        AND ?10 BETWEEN focal_length_min AND focal_length_max"
     "        AND (%s)))"
     " ORDER BY writeprotect %s, LOWER(name), rowid",
     format_filter, default_first ? "DESC" : "ASC");
  // clang-format on
  g_free(format_filter);
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db), query, -1, &stmt, NULL);
  g_free(query);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 1, mod->op, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 2, image->exif_model, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 3, image->exif_maker, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 4, image->camera_alias, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 5, image->camera_maker, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 6, image->exif_lens, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_DOUBLE(stmt, 7, image->exif_iso);
  DT_DEBUG_SQLITE3_BIND_DOUBLE(stmt, 8, image->exif_exposure);
  DT_DEBUG_SQLITE3_BIND_DOUBLE(stmt, 9, image->exif_aperture);
  DT_DEBUG_SQLITE3_BIND_DOUBLE(stmt, 10, image->exif_focal_length);

  json_builder_set_member_name(b, "presets");
  json_builder_begin_array(b);
  const gboolean mask_owned = !g_strcmp0(masks_instance_owner(mod), "mask");
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    const gboolean builtin = sqlite3_column_int(stmt, 2) != 0;
    if(hide_default && builtin) continue;
    const void *op_params = sqlite3_column_blob(stmt, 1);
    const int op_params_size = sqlite3_column_bytes(stmt, 1);
    const void *blend = sqlite3_column_blob(stmt, 4);
    const int blend_size = sqlite3_column_bytes(stmt, 4);
    const int enabled = sqlite3_column_int(stmt, 6);
    // darktable's own match: a preset with no params is the defaults
    const int preset_version = sqlite3_column_int(stmt, 5);
    const gboolean active = preset_version == mod->version()
      && (op_params_size == 0 ? !memcmp(mod->params, mod->default_params, mod->params_size)
                              : (op_params_size == mod->params_size && !memcmp(mod->params, op_params, mod->params_size)))
      && (mask_owned || (mod->enabled == enabled && dt_presets_module_blend_match(mod, blend, blend_size)));
    const char *preset_name = (const char *)sqlite3_column_text(stmt, 0);
    const char *description = (const char *)sqlite3_column_text(stmt, 3);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "name");
    json_builder_add_string_value(b, preset_name ? preset_name : "");
    json_builder_set_member_name(b, "description");
    json_builder_add_string_value(b, description ? description : "");
    json_builder_set_member_name(b, "builtin");
    json_builder_add_boolean_value(b, builtin);
    json_builder_set_member_name(b, "applicable");
    json_builder_add_boolean_value(b, preset_version == mod->version());
    json_builder_set_member_name(b, "version");
    json_builder_add_int_value(b, preset_version);
    json_builder_set_member_name(b, "active");
    json_builder_add_boolean_value(b, active);
    json_builder_end_object(b);
  }
  sqlite3_finalize(stmt);
  json_builder_end_array(b);
  return TRUE;
}

// dt_gui_presets_apply_preset (gui/presets.c) on the session's instance: the
// preset's params (the defaults when its size does not fit), switch, blend
// params and label. darktable's version also raises GUI signals, stores the
// "last preset" and adds its history item through darktable.develop, which
// is not this engine's develop; the caller records the history item
static gboolean _apply_preset(dt_iop_module_t *mod, const char *name, char **err)
{
  const char *owner = masks_instance_owner(mod);
  const gboolean mask_owned = !g_strcmp0(owner, "mask");
  if(owner && !mask_owned)
  {
    *err = g_strdup_printf("instance %d of '%s' belongs to %s", mod->multi_priority, mod->op, owner);
    return FALSE;
  }
  // a preset replaces the blend params, which would orphan the drawn mask
  if(!mask_owned && mod->blend_params && dt_is_valid_maskid(mod->blend_params->mask_id))
  {
    *err = g_strdup("a preset cannot replace a drawn mask here");
    return FALSE;
  }
  sqlite3_stmt *stmt;
  // clang-format off
  DT_DEBUG_SQLITE3_PREPARE_V2(
    dt_database_get(darktable.db),
    "SELECT op_params, enabled, blendop_params, blendop_version, multi_name, multi_name_hand_edited"
    " FROM data.presets"
    " WHERE operation = ?1 AND op_version = ?2 AND name = ?3",
    -1, &stmt, NULL);
  // clang-format on
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 1, mod->op, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, mod->version());
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 3, name, -1, SQLITE_TRANSIENT);
  if(sqlite3_step(stmt) != SQLITE_ROW)
  {
    sqlite3_finalize(stmt);
    *err = g_strdup_printf("module '%s' has no preset '%s' for its version", mod->op, name);
    return FALSE;
  }
  const void *op_params = sqlite3_column_blob(stmt, 0);
  const int op_length = sqlite3_column_bytes(stmt, 0);
  // The blend and instance name attach the module to its Immage mask.
  // The switch is managed by the mask, including when it is hidden.
  if(mask_owned)
  {
    memcpy(mod->params, op_params && op_length == mod->params_size ? op_params : mod->default_params,
           mod->params_size);
    sqlite3_finalize(stmt);
    return TRUE;
  }
  const int enabled = sqlite3_column_int(stmt, 1);
  const void *bl_params = sqlite3_column_blob(stmt, 2);
  const int bl_length = sqlite3_column_bytes(stmt, 2);
  const int bl_version = sqlite3_column_int(stmt, 3);
  const char *multi_name = (const char *)sqlite3_column_text(stmt, 4);
  const int multi_hand = sqlite3_column_int(stmt, 5);

  // read with the mask ignored: a drawn mask's forms would be added to
  // module->dev (this engine's), and then refused below, leaving them behind
  dt_develop_blend_params_t bp;
  gboolean use_default_blend = FALSE;
#ifdef IMMAGE_STYLE_BLEND_READER
  const dt_develop_blend_params_t locked = *mod->blend_params;
  use_default_blend = dt_develop_blend_params_read(mod, bl_params, bl_length, bl_version, &bp, -1, TRUE, NULL);
#else
  if(bl_params && bl_version == dt_develop_blend_version() && bl_length == sizeof(dt_develop_blend_params_t))
    memcpy(&bp, bl_params, sizeof(bp));
  else
    use_default_blend = !bl_params
      || dt_develop_blend_legacy_params(mod, bl_params, bl_version, &bp, dt_develop_blend_version(), bl_length);
#endif
  if(!use_default_blend && ((bp.mask_mode & (DEVELOP_MASK_MASK | DEVELOP_MASK_RASTER))
                            || dt_is_valid_maskid(bp.mask_id)))
  {
    sqlite3_finalize(stmt);
    *err = g_strdup_printf("preset '%s' has a mask, which cannot be applied here yet", name);
    return FALSE;
  }

  if(op_params && op_length == mod->params_size) memcpy(mod->params, op_params, op_length);
  else memcpy(mod->params, mod->default_params, mod->params_size);
  mod->enabled = enabled;
  if(use_default_blend) dt_iop_commit_blend_params(mod, mod->default_blendop_params, NULL);
  else
  {
#ifdef IMMAGE_STYLE_BLEND_READER
    dt_develop_blend_keep_locked_mask(mod, &bp, &locked);
#endif
    dt_iop_commit_blend_params(mod, &bp, NULL);
  }
  // darktable's dt_iop_update_multi_name(), without its GUI header and its
  // own history item: a hand-edited name stays, unless auto naming is off
  if(!mod->multi_name_hand_edited && dt_conf_get_bool("darkroom/ui/auto_module_name_update"))
  {
    char *label = g_strstrip(g_strdup(multi_name && *multi_name ? multi_name : name));
    g_strlcpy(mod->multi_name, label, sizeof(mod->multi_name));
    mod->multi_name_hand_edited = multi_hand;
    g_free(label);
  }
  sqlite3_finalize(stmt);
  return TRUE;
}

// the History panel's switch and delete for one instance of the history,
// found by op and multi_priority: `enabled` switches it, `reset` puts it
// back to its defaults, on or off as darktable starts it, and `restore`
// to a state an earlier reply gave (undo). modules without a switch and
// masked modules permit reset/restore, but not an independent switch. `preset`
// applies a darktable preset by name (_apply_preset); it excludes the other three.
// none of them reads the state (Copy Settings). replies the state before and after
gboolean session_module_state(const char *op, const int priority, const gboolean has_enabled,
                              const gboolean enabled, const gboolean reset, JsonObject *restore,
                              const char *preset, JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = op ? dt_iop_get_module_by_op_priority(_s.dev.iop, op, priority) : NULL;
  if(!mod)
  {
    *err = g_strdup_printf("module '%s' %d not in the pipe", op ? op : "(none)", priority);
    return FALSE;
  }
  if(preset && (reset || restore || has_enabled))
  {
    *err = g_strdup("a preset cannot be combined with reset, restore or enabled");
    return FALSE;
  }
  if(has_enabled && !reset && !restore && !preset
     && (mod->hide_enable_button || (mod->blend_params && mod->blend_params->mask_id > 0)))
  {
    *err = g_strdup_printf("module '%s' cannot be switched here", op);
    return FALSE;
  }
  json_builder_set_member_name(b, "was");
  session_module_state_json(b, mod, TRUE);
  void *was = g_malloc(mod->params_size);
  memcpy(was, mod->params, mod->params_size);
  dt_develop_blend_params_t was_blend = { 0 };
  if(mod->blend_params) memcpy(&was_blend, mod->blend_params, sizeof(was_blend));
  const gboolean was_enabled = mod->enabled;
  char was_name[sizeof(mod->multi_name)];
  g_strlcpy(was_name, mod->multi_name, sizeof(was_name));
  const gboolean was_hand = mod->multi_name_hand_edited;
  if(preset)
  {
    if(!_apply_preset(mod, preset, err))
    {
      g_free(was);
      return FALSE;
    }
  }
  else if(restore)
  {
    if(!_unbase64_into(json_object_get_string_member_with_default(restore, "params", NULL),
                       mod->params, mod->params_size))
    {
      g_free(was);
      *err = g_strdup_printf("params do not fit module '%s'", op);
      return FALSE;
    }
    if(mod->blend_params)
      _unbase64_into(json_object_get_string_member_with_default(restore, "blend", NULL),
                     mod->blend_params, sizeof(dt_develop_blend_params_t));
    mod->enabled = json_object_get_boolean_member_with_default(restore, "enabled", mod->enabled);
  }
  else if(reset)
  {
    dt_iop_load_default_params(mod);
    mod->enabled = has_enabled ? enabled : mod->default_enabled;
  }
  else if(has_enabled) mod->enabled = enabled;
  const gboolean same = mod->enabled == was_enabled && !memcmp(was, mod->params, mod->params_size)
    && !strcmp(was_name, mod->multi_name) && was_hand == mod->multi_name_hand_edited
    && (!mod->blend_params || !memcmp(&was_blend, mod->blend_params, sizeof(was_blend)));
  g_free(was);
  if(!same)
  {
    const gboolean moved = _order_add(mod);
    dt_dev_add_history_item_ext(&_s.dev, mod, mod->enabled, TRUE);
    session_changed(moved ? DT_DEV_PIPE_REMOVE : DT_DEV_PIPE_TOP_CHANGED);
    // here, not _CMD_EDITS in main.c: the command is also used only to read
    _s.unsaved = TRUE;
  }
  json_builder_set_member_name(b, "now");
  session_module_state_json(b, mod, TRUE);
  return TRUE;
}

// a frame's identity for the client: darktable's hash of the pipe, and
// every shape of the edit (drawn masks, spots). darktable takes a piece's
// mask shapes from darktable.develop (imageop.c, dt_iop_commit_params),
// which is not this engine's develop, so its hash alone stays the same
// when a mask is reshaped, and `have` would hand back the frame from before.
// the soft proof, the raw overexposure indicator and the LUT folder are in no
// params either, nor is AI Denoise's plane, which lands after the edit that
// asked for it
dt_hash_t session_frame_hash(const dt_hash_t pipe_hash)
{
  dt_hash_t hash = files_frame_hash(print_proof_hash(pipe_hash));
#ifdef HAVE_AI
  const dt_iop_module_t *aidn = dt_iop_get_module_by_op_priority(_s.dev.iop, "aidenoise", 0);
  if(aidn && aidn->enabled && _s.open)
  {
    const uint64_t generation = ai_plane_generation(_s.imgid);
    hash = dt_hash(hash, &generation, sizeof(generation));
  }
#endif
  if(_s.dev.rawoverexposed.enabled)
  {
    const int vals[3] = {
      1,
      (int)_s.dev.rawoverexposed.mode,
      (int)_s.dev.rawoverexposed.colorscheme,
    };
    const float thr = _s.dev.rawoverexposed.threshold;
    hash = dt_hash(hash, vals, sizeof(vals));
    hash = dt_hash(hash, &thr, sizeof(thr));
  }
  for(GList *l = _s.dev.forms; l; l = g_list_next(l))
    hash = dt_masks_group_hash_ext(hash, l->data, _s.dev.forms);
  return hash;
}

gboolean session_rawoverexposed(const gboolean has_enabled, const gboolean enabled,
                                const gboolean has_mode, const gint64 mode,
                                const gboolean has_colorscheme, const gint64 colorscheme,
                                const gboolean has_threshold, const double threshold,
                                JsonBuilder *b, char **err)
{
  if(has_mode && (mode < DT_DEV_RAWOVEREXPOSED_MODE_MARK_CFA || mode > DT_DEV_RAWOVEREXPOSED_MODE_FALSECOLOR))
  {
    *err = g_strdup_printf("invalid rawoverexposed mode %" G_GINT64_FORMAT, mode);
    return FALSE;
  }
  if(has_colorscheme && (colorscheme < DT_DEV_RAWOVEREXPOSED_RED || colorscheme > DT_DEV_RAWOVEREXPOSED_BLACK))
  {
    *err = g_strdup_printf("invalid rawoverexposed colorscheme %" G_GINT64_FORMAT, colorscheme);
    return FALSE;
  }
  if(has_threshold && !isfinite(threshold))
  {
    *err = g_strdup("invalid rawoverexposed threshold");
    return FALSE;
  }

  const gboolean prev_enabled = _rawoverexposed.enabled;
  const dt_dev_rawoverexposed_mode_t prev_mode = _rawoverexposed.mode;
  const dt_dev_rawoverexposed_colorscheme_t prev_colorscheme = _rawoverexposed.colorscheme;
  const float prev_threshold = _rawoverexposed.threshold;

  if(has_enabled) _rawoverexposed.enabled = enabled;
  if(has_mode) _rawoverexposed.mode = (dt_dev_rawoverexposed_mode_t)mode;
  if(has_colorscheme) _rawoverexposed.colorscheme = (dt_dev_rawoverexposed_colorscheme_t)colorscheme;
  if(has_threshold) _rawoverexposed.threshold = CLAMP((float)threshold, 0.0f, 2.0f);

  const gboolean changed = (_rawoverexposed.enabled != prev_enabled)
    || (_rawoverexposed.enabled && (_rawoverexposed.mode != prev_mode
                                    || _rawoverexposed.colorscheme != prev_colorscheme
                                    || _rawoverexposed.threshold != prev_threshold));

  if(_s.open)
  {
    _s.dev.rawoverexposed.enabled = _rawoverexposed.enabled;
    _s.dev.rawoverexposed.mode = _rawoverexposed.mode;
    _s.dev.rawoverexposed.colorscheme = _rawoverexposed.colorscheme;
    _s.dev.rawoverexposed.threshold = _rawoverexposed.threshold;
    if(changed)
    {
      char *ignored = NULL;
      const dt_iop_module_t *ro = session_module("rawoverexposed", &ignored);
      g_free(ignored);
      if(ro)
      {
        masks_invalidate_from(ro->iop_order, "rawoverexposed ");
        session_changed(DT_DEV_PIPE_SYNCH);
      }
    }
  }

  engine_add_bool(b, "enabled", _rawoverexposed.enabled);
  engine_add_int(b, "mode", _rawoverexposed.mode);
  engine_add_int(b, "colorscheme", _rawoverexposed.colorscheme);
  engine_add_double(b, "threshold", _rawoverexposed.threshold);
  engine_add_bool(b, "changed", changed);
  return TRUE;
}

static gboolean _preview_output_sink(void *user, const float *pixels, int w, int h);

// keeps the scaled pictures a drag starts from (pixelpipe_cache.c,
// dt_dev_pixelpipe_retain_checkpoint) out of the cleanup below. a drag that
// starts past them never touches them, so they aged into its first victims, and
// the next slider, or the next at another frame size, demosaiced the whole raw
// again. newest first, in at most half the limit, so the other lines a drag
// reuses keep room. idle and memory pressure still take them (main.c, _demote_lines)
static void _keep_scaled(dt_dev_pixelpipe_cache_t *cache)
{
  if(!cache->mem_fraction) return;
  size_t room = dt_get_available_mem() / cache->mem_fraction / 2;
  for(size_t c = 0; c < G_N_ELEMENTS(cache->checkpoints); c++)
  {
    if(cache->checkpoints[c] == DT_INVALID_HASH) continue;
    for(int k = DT_PIPECACHE_MIN; k < cache->entries; k++)
    {
      if(!cache->data[k] || cache->hash[k] != cache->checkpoints[c]) continue;
      if(cache->size[k] > room) return;
      room -= cache->size[k];
      cache->used[k] = -cache->entries;
      break;
    }
  }
}

// darktable checks a pipe's cache against its limit only when the next run
// starts (pixelpipe_hb.c, dt_dev_pixelpipe_process), so a pipe keeps what its
// last run needed until then: a base pipe holds about 2 GB after a 16
// megapixel frame against a limit of a few hundred MB. called once the frame
// is out of the backbuf and any device is released. the newest line, which
// is the backbuf, is never evicted (pixelpipe_cache.c, _get_oldest_cacheline)
//
// the base and check pipes keep only their two newest important lines (the
// ones a repeat render can reuse): checkmem evicts only lines aged past 1,
// and important ones stay negative, so a 50 megapixel base pipe piled up one
// ~800 MB line per edit. an important line's age is `used` counting up from
// -entries, so the two most negative are the newest; older ones are demoted
// to 2 for checkmem to take
void session_settle(dt_dev_pixelpipe_t *pipe)
{
  if(pipe == &_s.base.pipe || pipe == &_s.check.pipe)
  {
    dt_dev_pixelpipe_cache_t *cache = &pipe->cache;
    int keep[2] = { -1, -1 };
    for(int k = DT_PIPECACHE_MIN; k < cache->entries; k++)
    {
      if(cache->used[k] >= 0) continue;
      if(keep[0] < 0 || cache->used[k] < cache->used[keep[0]])
      {
        if(keep[1] >= 0) cache->used[keep[1]] = 2;
        keep[1] = keep[0];
        keep[0] = k;
      }
      else if(keep[1] < 0 || cache->used[k] < cache->used[keep[1]])
      {
        if(keep[1] >= 0) cache->used[keep[1]] = 2;
        keep[1] = k;
      }
      else cache->used[k] = 2;
    }
  }
  if(pipe == &_s.drag.pipe) _keep_scaled(&pipe->cache);
  dt_dev_pixelpipe_cache_checkmem(pipe, FALSE);
}

// whether the pipe's last run left pixels for session_pixels_get
gboolean session_pipe_has_output(const dt_dev_pixelpipe_t *pipe)
{
  return dt_pipe_is_screen(pipe) ? pipe->frame != NULL : pipe->backbuf != NULL;
}

// a screen pipe's frame as its window shows it, a soft proof's included; the
// float output of any other pipe packed the way a frame is
gboolean session_pixels_get(dt_dev_pixelpipe_t *pipe, session_pixels_t *out)
{
  memset(out, 0, sizeof(*out));
  const int w = pipe->backbuf_width, h = pipe->backbuf_height;
  if(w <= 0 || h <= 0 || (size_t)w > SIZE_MAX / 4 / (size_t)h) return FALSE;
  if(dt_pipe_is_screen(pipe))
  {
    out->frame = dt_dev_pixelpipe_frame(pipe);
    cairo_surface_t *surface = dt_frame_surface(out->frame, &pipe->output.device);
    if(surface && cairo_image_surface_get_width(surface) == w
       && cairo_image_surface_get_height(surface) == h
       && cairo_image_surface_get_stride(surface) == 4 * w)
    {
      cairo_surface_flush(surface);
      out->bgra = cairo_image_surface_get_data(surface);
      return TRUE;
    }
    session_pixels_release(out);
    return FALSE;
  }
  const float *const in = pipe->backbuf;
  out->owned = in ? g_try_malloc((size_t)4 * w * h) : NULL;
  if(!out->owned) return FALSE;
  uint8_t *const bytes = out->owned;
  DT_OMP_FOR()
  for(int y = 0; y < h; y++)
    dt_display_to_8bit_pixels(in + (size_t)4 * w * y, bytes + (size_t)4 * w * y, w, TRUE);
  out->bgra = out->owned;
  return TRUE;
}

void session_pixels_release(session_pixels_t *pixels)
{
  dt_frame_unref(pixels->frame);
  g_free(pixels->owned);
  memset(pixels, 0, sizeof(*pixels));
}

// Process pixels into the optional output sink or the pipe's frame.
// with scale <= 0, fit the whole image into bw x bh. otherwise render the
// bw x bh window at (x, y) of the image scaled by `scale` (1 is 100%), the
// way the darkroom's zoomed view does; the window is clipped to the image
// `have`: hashes of frames the client holds (hex). when this view's frame
// would be one of them, it is not rendered: *kept is set to that hash
gboolean session_render(dt_dev_pixelpipe_t *pipe, const int devid, const int bw, const int bh,
                        const double req_scale, const int x, const int y, JsonArray *have,
                        int *ow, int *oh, int *ox_out, int *oy_out, dt_hash_t *kept, preview_output_t *output, char **err)
{
  *kept = DT_INVALID_HASH;
  double scale = req_scale;
  int w, h, ox = 0, oy = 0;
  if(scale <= 0.0)
  {
    const double sx = bw > 0 ? (double)bw / pipe->processed_width : 1.0;
    const double sy = bh > 0 ? (double)bh / pipe->processed_height : 1.0;
    scale = fmin(1.0, fmin(sx, sy));
    w = floor(scale * pipe->processed_width);
    h = floor(scale * pipe->processed_height);
  }
  else
  {
    const int sw = floor(scale * pipe->processed_width);
    const int sh = floor(scale * pipe->processed_height);
    w = MIN(bw, sw);
    h = MIN(bh, sh);
    ox = CLAMP(x, 0, sw - w);
    oy = CLAMP(y, 0, sh - h);
  }

  if(have && json_array_get_length(have))
  {
    // the hash dt_dev_pixelpipe_process() gives its backbuf (pixelpipe_hb.c),
    // from the pieces' hashes, which the pipe's sync has brought current.
    // the same hash is darktable's own test for reusing a cacheline. the
    // edit's shapes go in as for the frames it sends (session_frame_hash)
    const dt_iop_roi_t roi = { ox, oy, w, h, (float)scale };
    const dt_hash_t hash = session_frame_hash(dt_dev_pixelpipe_cache_hash(&roi, pipe, g_list_length(pipe->iop)));
    gchar *hex = g_strdup_printf("%016" PRIx64, hash);
    for(guint k = 0; k < json_array_get_length(have); k++)
      if(!g_strcmp0(json_array_get_string_element(have, k), hex)) *kept = hash;
    g_free(hex);
    if(*kept != DT_INVALID_HASH)
    {
      *ow = w;
      *oh = h;
      *ox_out = ox;
      *oy_out = oy;
      return TRUE;
    }
  }
  pipe->output_sink = output ? _preview_output_sink : NULL;
  pipe->output_sink_user = output;
  session_flip_current(pipe, scale);
  const gboolean failed = dt_dev_pixelpipe_process(pipe, &_s.dev, ox, oy, w, h, scale, devid);
  pipe->output_sink = NULL;
  pipe->output_sink_user = NULL;
  // the sink takes only pixels in the display's encoding: a soft proof's
  // frame is converted here, as a window would show it
  // A warm-up has no consumer, including when proofing bypasses the sink.
  if(!failed && output && !output->path) output->completed = TRUE;
  if(!failed && output && !output->completed)
  {
    session_pixels_t pixels;
    if(session_pixels_get(pipe, &pixels))
    {
      const gint64 started = g_get_monotonic_time();
      output->completed = session_write_rgba(output->path, pixels.bgra, pipe->backbuf_width,
                                             pipe->backbuf_height, output->timings);
      output->elapsed_ms = engine_ms_since(started);
      session_pixels_release(&pixels);
    }
  }
  if(failed || (output ? !output->completed : !session_pipe_has_output(pipe)))
  {
    *err = g_strdup("pixelpipe processing failed or was interrupted");
    return FALSE;
  }
  *ow = pipe->backbuf_width;
  *oh = pipe->backbuf_height;
  *ox_out = ox;
  *oy_out = oy;
  return TRUE;
}

// `in` is 8-bit in display byte order (BGRX), session_pixels_get's
gboolean session_write_ppm(const char *path, const uint8_t *in, const int w, const int h)
{
  FILE *f = g_fopen(path, "wb");
  if(!f) return FALSE;
  fprintf(f, "P6\n%d %d\n255\n", w, h);
  uint8_t *row = g_malloc((size_t)3 * w);
  for(int j = 0; j < h; j++)
  {
    for(int i = 0; i < w; i++)
    {
      const uint8_t *px = in + 4 * ((size_t)j * w + i);
      row[3 * i + 0] = px[2];
      row[3 * i + 1] = px[1];
      row[3 * i + 2] = px[0];
    }
    fwrite(row, 1, (size_t)3 * w, f);
  }
  g_free(row);
  fclose(f);
  return TRUE;
}

// rgba_output.h opens macOS shared frames through transient_output.h, whose
// state main.c owns
#define transient_shared_open engine_transient_shared_open
#include "rgba_output.h"
#undef transient_shared_open

// headerless RGBA, ready for a canvas ImageData; the size is in the reply.
// written over the file in place: g_file_set_contents() would write a
// temporary file, sync it and rename it, for every frame of a slider drag.
// the client reads it while the engine is still its own, so no half-written
// frame is ever read. the pixels are BGRX bytes (`in`) or, from the output
// sink, display-encoded float RGBA (`pixels`), packed by darktable's own
// conversion straight into the output
static gboolean _write_rgba(const char *path, const uint8_t *in, const float *pixels,
                            const int w, const int h, double *timings)
{
  const gint64 started = g_get_monotonic_time();
  if(w <= 0 || h <= 0 || (size_t)w > SIZE_MAX / 4 / (size_t)h) return FALSE;
  const size_t n = (size_t)w * h;
#ifdef _WIN32
  // The CLI can still request an ordinary RGBA file; app output is mapped.
  const gboolean mapped = g_str_has_prefix(path, "shm:");
  uint8_t *rgba = mapped ? rgba_output_acquire(path, 4 * n) : g_try_malloc(4 * n);
#else
  const gboolean mapped = TRUE;
  uint8_t *rgba = rgba_output_acquire(path, 4 * n);
#endif
  if(!rgba) return FALSE;
  const gint64 allocated = g_get_monotonic_time();
  if(pixels)
  {
    DT_OMP_FOR()
    for(int y = 0; y < h; y++)
      dt_display_to_8bit_pixels(pixels + (size_t)4 * w * y, rgba + (size_t)4 * w * y, w, FALSE);
  }
  else
  {
    DT_OMP_FOR()
    for(size_t k = 0; k < n; k++)
    {
      rgba[4 * k + 0] = in[4 * k + 2];
      rgba[4 * k + 1] = in[4 * k + 1];
      rgba[4 * k + 2] = in[4 * k + 0];
      rgba[4 * k + 3] = 255;
    }
  }
  const gint64 converted = g_get_monotonic_time();
  // MAP_SHARED writes are visible before the JSON completion reply. No file
  // write, flush, or intermediate RGBA allocation is needed for mapped output.
  gboolean ok = mapped || engine_transient_write(path, rgba, 4 * n, NULL, 0);
  const gint64 written = g_get_monotonic_time();
  if(!mapped) g_free(rgba);
  const gint64 freed = g_get_monotonic_time();
  if(timings)
  {
    timings[0] = (allocated - started) / 1000.0;
    timings[1] = (converted - allocated) / 1000.0;
    timings[2] = (written - converted) / 1000.0;
    timings[3] = (freed - written) / 1000.0;
  }
  return ok;
}

gboolean session_write_rgba(const char *path, const uint8_t *in, const int w, const int h, double *timings)
{
  return _write_rgba(path, in, NULL, w, h, timings);
}

static gboolean _preview_output_sink(void *user, const float *pixels, int w, int h)
{
  preview_output_t *output = user;
  if(!output->path) return TRUE; // warm the drag pipe without converting its pixels
  const gint64 started = g_get_monotonic_time();
  output->completed = _write_rgba(output->path, NULL, pixels, w, h, output->timings);
  output->elapsed_ms = engine_ms_since(started);
  return output->completed;
}

// { op: [field, ...] } ->
//   { op: { enabled, default_enabled, params: { field: value }, defaults: { ... } } }
// the instance of `op` named `name`, if there is one
dt_iop_module_t *session_find_named(const char *op, const char *name)
{
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(!g_strcmp0(m->op, op) && m->multi_name_hand_edited && !g_strcmp0(m->multi_name, name)) return m;
  }
  return NULL;
}

// Emit the exact native coefficients of one measured or automatic noise profile.
static void _noise_profile_json(JsonBuilder *b, const dt_noiseprofile_t *profile,
                                const char *name, const int exif_iso, const int shift,
                                const gboolean automatic)
{
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "name");
  json_builder_add_string_value(b, name);
  json_builder_set_member_name(b, "automatic");
  json_builder_add_boolean_value(b, automatic);
  json_builder_set_member_name(b, "iso");
  json_builder_add_int_value(b, profile->iso);
  json_builder_set_member_name(b, "exif_iso");
  json_builder_add_int_value(b, exif_iso);
  json_builder_set_member_name(b, "shift");
  json_builder_add_int_value(b, shift);
  json_builder_set_member_name(b, "coefficients");
  json_builder_begin_object(b);
  for(int k = 0; k < 3; k++)
  {
    char field[16];
    snprintf(field, sizeof(field), "a[%d]", k);
    json_builder_set_member_name(b, field);
    json_builder_add_double_value(b, profile->a[k]);
    snprintf(field, sizeof(field), "b[%d]", k);
    json_builder_set_member_name(b, field);
    json_builder_add_double_value(b, profile->b[k]);
  }
  json_builder_end_object(b);
  json_builder_end_object(b);
}

// denoiseprofile.c: exact ISO first, then native interpolation between
// neighbors, then the DNG profile or generic Poissonian fallback.
static void _noise_profile_auto_json(JsonBuilder *b, const dt_image_t *image,
                                     GList *profiles, const int shift)
{
  const int exif_iso = image->exif_iso;
  const int iso = exif_iso >> shift;
  dt_noiseprofile_t automatic = dt_noiseprofile_generic;
  const char *kind = "generic";
  const dt_noiseprofile_t *last = NULL;
  for(GList *iter = profiles; iter; iter = g_list_next(iter))
  {
    const dt_noiseprofile_t *profile = iter->data;
    if(profile->iso == iso)
    {
      automatic = *profile;
      kind = "found";
      break;
    }
    if(last && last->iso < iso && profile->iso > iso)
    {
      automatic.iso = iso;
      dt_noiseprofile_interpolate(last, profile, &automatic);
      kind = "interpolated";
      break;
    }
    last = profile;
  }
  if(!g_strcmp0(kind, "generic") && image->has_dng_noise_profile)
  {
    automatic.iso = exif_iso;
    for(int k = 0; k < 3; k++)
    {
      automatic.a[k] = image->dng_noise_a[k];
      automatic.b[k] = image->dng_noise_b[k];
    }
    kind = "dng";
  }
  // darktable's automatic sentinel causes commit_params to find the profile
  // again from this image and its current highlight compensation setting.
  if(g_strcmp0(kind, "generic")) automatic.a[0] = -1.0f;
  _noise_profile_json(b, &automatic, kind, exif_iso, shift, TRUE);
}

// a key "op#name" reads the instance so named; one not made yet reads as
// the first instance's defaults, switched off. a key "op@N" reads the
// instance whose multi_priority is N (as `instances` lists it, and as `set`
// takes `priority`), an error when there is none; "op" is the first one
gboolean session_get(JsonObject *ops, JsonBuilder *b, char **err)
{
  json_builder_set_member_name(b, "modules");
  json_builder_begin_object(b);
  GList *names = json_object_get_members(ops);
  for(GList *n = names; n; n = g_list_next(n))
  {
    const char *key = n->data, *mark = strpbrk(key, "#@");
    const gboolean by_name = mark && *mark == '#';
    gchar *op = mark ? g_strndup(key, mark - key) : g_strdup(key);
    dt_iop_module_t *named = by_name ? session_find_named(op, mark + 1) : NULL;
    dt_iop_module_t *mod = named ? named
      : mark && !by_name ? session_module_at(op, atoi(mark + 1), err) : session_module(op, err);
    g_free(op);
    if(!mod) { g_list_free(names); return FALSE; }
    const gboolean missing = by_name && !named;
    json_builder_set_member_name(b, n->data);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "enabled");
    json_builder_add_boolean_value(b, missing ? FALSE : mod->enabled);
    json_builder_set_member_name(b, "default_enabled");
    json_builder_add_boolean_value(b, mod->default_enabled);
    JsonArray *fields = json_object_get_array_member(ops, n->data);
    if(!missing && !g_strcmp0(mod->op, "filmicrgb") && fields && json_array_get_length(fields) == 0)
    {
      void (*curve)(const dt_iop_module_t *, float *, float *, float *, float *, int, float *) = NULL;
      if(mod->so->module && g_module_symbol(mod->so->module, "immage_filmic_curve", (gpointer *)&curve))
      {
        float samples[201], mapping[201], saturation[201], ranges[33], info[11];
        curve(mod, samples, mapping, saturation, ranges, G_N_ELEMENTS(samples), info);
        const char *keys[] = { "filmic_curve", "filmic_mapping", "filmic_saturation", "filmic_ranges", "filmic_curve_info" };
        const float *arrays[] = { samples, mapping, saturation, ranges, info };
        const int counts[] = { G_N_ELEMENTS(samples), G_N_ELEMENTS(mapping), G_N_ELEMENTS(saturation),
                               G_N_ELEMENTS(ranges), G_N_ELEMENTS(info) };
        for(int i = 0; i < G_N_ELEMENTS(keys); i++)
        {
          json_builder_set_member_name(b, keys[i]);
          json_builder_begin_array(b);
          for(int k = 0; k < counts[i]; k++)
            json_builder_add_double_value(b, isfinite(arrays[i][k]) ? arrays[i][k] : 0.f);
          json_builder_end_array(b);
        }
      }
    }
    if(!missing && !g_strcmp0(mod->op, "agx") && fields && json_array_get_length(fields) == 0)
    {
      void (*curve)(const dt_iop_module_t *, float *, int, float *) = NULL;
      void (*read_exposure)(const dt_iop_module_t *, float, float *) = NULL;
      if(mod->so->module && g_module_symbol(mod->so->module, "immage_agx_curve", (gpointer *)&curve)
         && g_module_symbol(mod->so->module, "immage_agx_read_exposure", (gpointer *)&read_exposure))
      {
        // Prefer the first enabled unmasked instance, as darktable's exposure proxy does.
        dt_iop_module_t *exposure = NULL;
        for(GList *iter = _s.dev.iop; iter; iter = g_list_next(iter))
        {
          dt_iop_module_t *candidate = iter->data;
          if(g_strcmp0(candidate->op, "exposure") || !candidate->enabled || candidate->iop_order == INT_MAX) continue;
          if(!exposure) exposure = candidate;
          if(candidate->blend_params->mask_mode == DEVELOP_MASK_DISABLED
             || candidate->blend_params->mask_mode == DEVELOP_MASK_ENABLED)
          {
            exposure = candidate;
            break;
          }
        }
        float ev = 0.f;
        float (*effective)(dt_iop_module_t *) = NULL;
        if(exposure && exposure->so->module && g_module_symbol(exposure->so->module, "immage_effective_exposure", (gpointer *)&effective))
          ev = effective(exposure);
        float values[4], samples[201], info[9];
        curve(mod, samples, G_N_ELEMENTS(samples), info);
        read_exposure(mod, ev, values);
        const char *paths[] = { "range_black_relative_ev", "range_white_relative_ev", "curve_pivot_x", "curve_gamma" };
        json_builder_set_member_name(b, "agx_curve");
        json_builder_begin_array(b);
        for(int k = 0; k < G_N_ELEMENTS(samples); k++)
          json_builder_add_double_value(b, isfinite(samples[k]) ? samples[k] : 0.f);
        json_builder_end_array(b);
        const char *info_names[] = { "toe_x", "toe_y", "pivot_x", "pivot_y", "shoulder_x", "shoulder_y", "gamma", "toe_warning", "shoulder_warning" };
        json_builder_set_member_name(b, "agx_curve_info");
        json_builder_begin_object(b);
        for(int k = 0; k < G_N_ELEMENTS(info); k++)
        {
          json_builder_set_member_name(b, info_names[k]);
          json_builder_add_double_value(b, isfinite(info[k]) ? info[k] : 0.f);
        }
        json_builder_end_object(b);
        json_builder_set_member_name(b, "agx_read_exposure");
        json_builder_begin_object(b);
        for(int k = 0; k < G_N_ELEMENTS(values); k++)
        {
          json_builder_set_member_name(b, paths[k]);
          json_builder_add_double_value(b, values[k]);
        }
        json_builder_end_object(b);
      }
    }
    gboolean noise_profiles_requested = FALSE;
    if(!g_strcmp0(mod->op, "denoiseprofile"))
      for(guint i = 0; fields && i < json_array_get_length(fields); i++)
        if(!g_strcmp0(json_array_get_string_element(fields, i), "a[0]"))
          noise_profiles_requested = TRUE;
    if(noise_profiles_requested)
    {
      const dt_image_t *image = &_s.dev.image_storage;
      GList *profiles = dt_noiseprofile_get_matching(image);
      const int exif_iso = image->exif_iso;
      const int shift = MAX(0, (int)floorf(image->exif_highlight_preservation));
      json_builder_set_member_name(b, "noise_profiles");
      json_builder_begin_array(b);
      _noise_profile_auto_json(b, image, profiles, shift);
      if(shift > 0) _noise_profile_auto_json(b, image, profiles, 0);
      for(GList *iter = profiles; iter; iter = g_list_next(iter))
      {
        const dt_noiseprofile_t *profile = iter->data;
        _noise_profile_json(b, profile, profile->name, exif_iso, 0, FALSE);
      }
      if(image->has_dng_noise_profile)
        _noise_profile_json(b, &dt_noiseprofile_generic, "generic", exif_iso, 0, FALSE);
      json_builder_end_array(b);
      g_list_free_full(profiles, dt_noiseprofile_free);
    }
    for(int pass = 0; pass < 2; pass++)
    {
      json_builder_set_member_name(b, pass ? "defaults" : "params");
      json_builder_begin_object(b);
      for(guint i = 0; fields && i < json_array_get_length(fields); i++)
      {
        const char *name = json_array_get_string_element(fields, i);
        if(!g_strcmp0(mod->op, "retouch") && !g_strcmp0(name, "shape_scales"))
        {
          if(!pass && !missing && !masks_retouch_scales_json(b, mod, err))
          {
            g_list_free(names);
            return FALSE;
          }
          continue;
        }
        double num = 0.0;
        if(!session_read_field(mod, name, pass || missing, &num, err)) { g_list_free(names); return FALSE; }
        json_builder_set_member_name(b, name);
        json_builder_add_double_value(b, num);
      }
      json_builder_end_object(b);
    }
    json_builder_end_object(b);
  }
  g_list_free(names);
  json_builder_end_object(b);
  return TRUE;
}

// `instances`: the open photo's modules in pipe order, one entry per
// instance. `priority` is its multi_priority, which `set` and `get` address
// it by; `name` is the user's label for it ("" when it has none); `owner`
// names the Immage tool that manages it (a mask's own, a shared or a look's
// instance, masks_instance_owner()), null for the user's own, so a client
// can leave the others to their tools
void session_instances(JsonBuilder *b)
{
  json_builder_set_member_name(b, "instances");
  json_builder_begin_array(b);
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(g_list_find(_s.deleted, m)) continue;
    json_builder_begin_object(b);
    engine_add_string(b, "op", m->op);
    engine_add_int(b, "priority", m->multi_priority);
    engine_add_string(b, "name", m->multi_name_hand_edited ? m->multi_name : "");
    engine_add_bool(b, "hand_edited", m->multi_name_hand_edited);
    // what darktable's module header shows after the module's name: the
    // user's label, else darktable's own (a matching preset's, or a later
    // instance's number), translated as session_history_item() does
    const gboolean labeled = m->multi_name[0] && g_strcmp0(m->multi_name, "0");
    gchar *label = !labeled ? g_strdup("") : m->multi_name_hand_edited ? g_strdup(m->multi_name)
                   : dt_util_localize_segmented_name(m->multi_name, FALSE);
    engine_add_string(b, "label", label);
    g_free(label);
    engine_add_bool(b, "enabled", m->enabled);
    engine_add_bool(b, "default_enabled", m->default_enabled);
    // its settings or switch differ from darktable's defaults for this
    // photo: an auto-applied module left alone is not an edit
    engine_add_bool(b, "changed", m->enabled != m->default_enabled
                    || (m->params_size && memcmp(m->params, m->default_params, m->params_size)));
    // A Copy Settings clip can be pasted onto arbitrary targets. Leave out
    // modules whose raw parameters require a destination sensor check, and
    // rasterfile whose .dtdata entry belongs to the source photo's sidecar.
    const int flags = m->flags();
    engine_add_bool(b, "copyable", !dt_history_module_skip_copy(flags)
                                   && !(flags & IOP_FLAGS_INPUT_SPECIFIC_COPY)
                                   && g_strcmp0(m->op, "rasterfile") != 0);
    // a drawn mask's shapes belong to this photo
    engine_add_bool(b, "masked", m->blend_params && m->blend_params->mask_id > 0);
    // darktable hides the switch of a module that cannot apply to this
    // photo (raw-only modules on a JPEG, white balance on a monochrome)
    engine_add_bool(b, "switchable", !m->hide_enable_button);
    // the history, up to its end, has an entry for it: Advanced shows a
    // card for a module the user once changed, switched off or not
    gboolean in_history = FALSE;
    int n = 0;
    for(const GList *h = _s.dev.history; h && n < _s.dev.history_end && !in_history; h = g_list_next(h), n++)
      in_history = ((const dt_dev_history_item_t *)h->data)->module == m;
    engine_add_bool(b, "in_history", in_history);
    engine_add_int(b, "iop_order", m->iop_order);
    const char *owner = masks_instance_owner(m);
    json_builder_set_member_name(b, "owner");
    if(owner) json_builder_add_string_value(b, owner); else json_builder_add_null_value(b);
    json_builder_set_member_name(b, "mask");
    dt_masks_form_t *group = !g_strcmp0(owner, "mask") ? masks_instance_group(m) : NULL;
    const char *mask_name = group ? masks_mask_name(group->name) : NULL;
    if(mask_name) json_builder_add_string_value(b, mask_name); else json_builder_add_null_value(b);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
}

// a history item for `m` as it stands, and the pipes told: `structure` when
// the instance list or order changed, which every pipe rebuilds its nodes for
static void _instance_changed(dt_iop_module_t *m, const gboolean structure)
{
  dt_dev_add_history_item_ext(&_s.dev, m, m->enabled, TRUE);
  if(structure) _s.iop_gen++;
  session_changed(structure ? DT_DEV_PIPE_REMOVE : DT_DEV_PIPE_TOP_CHANGED);
}

// `instance`: Advanced mode's instance menu, darktable's multi-instance
// actions (imageop.c, _gui_copy_callback and its neighbours) without its GUI.
//   "new": a new instance after instance `priority`, at the defaults, on
//   "duplicate": the same with that instance's settings
//   "rename": `name` as its label; "" goes back to darktable's number
//   "move": next to the instance at priority `other` of the same module,
//     after it when `after`, else before
//   "delete": switched off and gone from `instances`; the next save drops
//     its entries. the first instance is the one Simple's tools drive and
//     darktable renumbers when it goes, so it is switched off instead
//   "restore": a deleted instance back (undo), as it was when deleted
// an Immage tool's own instance (masks_instance_owner()) is left to it.
// the reply has the instance's `priority` and the new `instances` list
gboolean session_instance(const char *action, const char *op, const int priority, const char *name,
                          const char *mask,
                          const int other, const gboolean after, JsonBuilder *b, char **err)
{
  if(!action || !op)
  {
    *err = g_strdup("instance needs an action and an op");
    return FALSE;
  }
  const gboolean restore = !g_strcmp0(action, "restore");
  dt_iop_module_t *mod = session_module_at(op, priority, err);
  if(!mod) return FALSE;
  GList *gone = g_list_find(_s.deleted, mod);
  // a restore finds the instance live when undo's Simple values reached it
  // first: a `set` of a named instance revives it (masks_named_instance()),
  // so the restore has nothing left to do
  if(restore && !gone)
  {
    engine_add_int(b, "priority", mod->multi_priority);
    session_instances(b);
    return TRUE;
  }
  if(gone && !restore)
  {
    *err = g_strdup_printf("instance %d of '%s' is deleted", priority, op);
    return FALSE;
  }
  const char *owner = masks_instance_owner(mod);
  dt_masks_form_t *mask_group = !g_strcmp0(owner, "mask") ? masks_instance_group(mod) : NULL;
  const char *instance_mask = mask_group ? masks_mask_name(mask_group->name) : NULL;
  const gboolean scoped_mask_action = (!g_strcmp0(action, "delete") || restore) && mask && instance_mask
    && !g_strcmp0(mask, instance_mask);
  if(owner && !scoped_mask_action)
  {
    *err = g_strdup_printf("instance %d of '%s' belongs to %s", priority, op, masks_instance_owner(mod));
    return FALSE;
  }
  if(mask && !scoped_mask_action)
  {
    *err = g_strdup("mask does not own this instance");
    return FALSE;
  }
  dt_iop_module_t *result = mod;
  const gboolean copy = !g_strcmp0(action, "duplicate");
  if(copy || !g_strcmp0(action, "new"))
  {
    if(mod->flags() & IOP_FLAGS_ONE_INSTANCE)
    {
      *err = g_strdup_printf("'%s' allows one instance", op);
      return FALSE;
    }
    // darktable shares a drawn mask's shapes with the copy through its GUI's
    // develop (masks.c, dt_masks_iop_use_same_as), which is not the engine's
    if(copy && mod->blend_params && dt_is_valid_maskid(mod->blend_params->mask_id))
    {
      *err = g_strdup("an instance with a drawn mask cannot be duplicated here yet");
      return FALSE;
    }
    dt_iop_module_t *m = dt_dev_module_duplicate_ext(&_s.dev, mod, TRUE);
    if(!m)
    {
      *err = g_strdup_printf("cannot add an instance of '%s'", op);
      return FALSE;
    }
    // as dt_iop_gui_duplicate(): the image's defaults (denoise's noise
    // profile) come from reload_defaults, which duplicating does not run
    dt_iop_reload_defaults(m);
    memcpy(m->params, copy ? mod->params : m->default_params, m->params_size);
    if(m->blend_params)
      memcpy(m->blend_params, copy ? mod->blend_params : m->default_blendop_params,
             sizeof(dt_develop_blend_params_t));
    m->enabled = TRUE;
    _instance_changed(m, TRUE);
    result = m;
  }
  else if(!g_strcmp0(action, "rename"))
  {
    gchar *label = g_strstrip(g_strdup(name ? name : ""));
    char was[sizeof(mod->multi_name)];
    g_strlcpy(was, mod->multi_name, sizeof(was));
    const gboolean was_hand = mod->multi_name_hand_edited;
    // an empty name is darktable's own again (develop.c, the history item's
    // automatic name): the instance's number, none for the first
    if(*label) g_strlcpy(mod->multi_name, label, sizeof(mod->multi_name));
    else if(mod->multi_priority > 0) g_snprintf(mod->multi_name, sizeof(mod->multi_name), "%d", mod->multi_priority);
    else mod->multi_name[0] = '\0';
    mod->multi_name_hand_edited = *label != '\0';
    g_free(label);
    // a name Immage's masks or looks use would hand the instance to them
    if(masks_instance_owner(mod))
    {
      g_strlcpy(mod->multi_name, was, sizeof(mod->multi_name));
      mod->multi_name_hand_edited = was_hand;
      *err = g_strdup("that name is one Immage keeps for masks and looks");
      return FALSE;
    }
    if(g_strcmp0(was, mod->multi_name) || was_hand != mod->multi_name_hand_edited)
      _instance_changed(mod, FALSE);
  }
  else if(!g_strcmp0(action, "move"))
  {
    dt_iop_module_t *to = session_module_at(op, other, err);
    if(!to) return FALSE;
    if(to == mod || g_list_find(_s.deleted, to))
    {
      *err = g_strdup_printf("cannot move instance %d of '%s' next to instance %d", priority, op, other);
      return FALSE;
    }
    const gboolean there = after ? mod->iop_order > to->iop_order : mod->iop_order < to->iop_order;
    // already next to it on that side when no other instance of `op` is
    // between: dt_ioppr_move_iop_after() refuses a module it already follows
    gboolean between = FALSE;
    for(GList *l = _s.dev.iop; there && l; l = g_list_next(l))
    {
      const dt_iop_module_t *s = l->data;
      if(s == mod || s == to || g_strcmp0(s->op, op)) continue;
      const int lo = MIN(mod->iop_order, to->iop_order), hi = MAX(mod->iop_order, to->iop_order);
      if(s->iop_order > lo && s->iop_order < hi) between = TRUE;
    }
    if(!there || between)
    {
      const gboolean can = after ? dt_ioppr_check_can_move_after_iop(_s.dev.iop, mod, to)
                                 : dt_ioppr_check_can_move_before_iop(_s.dev.iop, mod, to);
      if(!can || !(after ? dt_ioppr_move_iop_after(&_s.dev, mod, to) : dt_ioppr_move_iop_before(&_s.dev, mod, to)))
      {
        *err = g_strdup_printf("cannot move instance %d of '%s' %s instance %d", priority, op,
                               after ? "after" : "before", other);
        return FALSE;
      }
      _instance_changed(mod, TRUE);
    }
  }
  else if(!g_strcmp0(action, "delete"))
  {
    if(priority == 0)
    {
      *err = g_strdup_printf("the first instance of '%s' can be switched off, not deleted", op);
      return FALSE;
    }
    mod->enabled = FALSE;
    _s.deleted = g_list_prepend(_s.deleted, mod);
    _instance_changed(mod, FALSE);
  }
  else if(restore)
  {
    // its settings are back with the client's own `set`, as undo sends them
    _s.deleted = g_list_delete_link(_s.deleted, gone);
  }
  else
  {
    *err = g_strdup_printf("unknown instance action '%s'", action);
    return FALSE;
  }
  engine_add_int(b, "priority", result->multi_priority);
  session_instances(b);
  return TRUE;
}

// the open photo's live modules (not deleted ones) in pipe order
static GPtrArray *_live_modules(void)
{
  GPtrArray *a = g_ptr_array_new();
  for(GList *l = _s.dev.iop; l; l = g_list_next(l))
    if(!g_list_find(_s.deleted, l->data)) g_ptr_array_add(a, l->data);
  return a;
}

// `order_info`'s list: one entry per live module in pipe order, with the
// inclusive range of indices (in this same list) it may be moved to. the
// check functions refuse at the first fence or rule that the move would pass,
// and passing more modules only adds blockers, so testing neighbours outward
// until one is refused gives a contiguous range. they must not be asked to
// move a module before the one that already follows it (they dereference a
// module that does not exist then), so the first step outward is a move
// before the neighbour behind it, or after the neighbour ahead of it, never
// next to itself. the last module cannot be passed: "after" needs a module
// behind the target. an Immage-owned instance stays where its tool put it
static void _order_modules(JsonBuilder *b)
{
  GPtrArray *live = _live_modules();
  const int n = live->len;
  json_builder_set_member_name(b, "modules");
  json_builder_begin_array(b);
  for(int i = 0; i < n; i++)
  {
    dt_iop_module_t *m = live->pdata[i];
    const char *owner = masks_instance_owner(m);
    int lo = i, hi = i;
    if(!owner)
    {
      for(int k = i - 1; k >= 0 && dt_ioppr_check_can_move_before_iop(_s.dev.iop, m, live->pdata[k]); k--)
        lo = k;
      for(int k = i + 1; k < n - 1 && dt_ioppr_check_can_move_after_iop(_s.dev.iop, m, live->pdata[k]); k++)
        hi = k;
    }
    json_builder_begin_object(b);
    engine_add_string(b, "op", m->op);
    engine_add_int(b, "priority", m->multi_priority);
    engine_add_string(b, "name", m->name());
    const gboolean labeled = m->multi_name[0] && g_strcmp0(m->multi_name, "0");
    gchar *label = !labeled ? g_strdup("") : m->multi_name_hand_edited ? g_strdup(m->multi_name)
                   : dt_util_localize_segmented_name(m->multi_name, FALSE);
    engine_add_string(b, "label", label);
    g_free(label);
    engine_add_bool(b, "enabled", m->enabled);
    engine_add_int(b, "iop_order", m->iop_order);
    json_builder_set_member_name(b, "owner");
    if(owner) json_builder_add_string_value(b, owner); else json_builder_add_null_value(b);
    engine_add_int(b, "lo", lo);
    engine_add_int(b, "hi", hi);
    json_builder_set_member_name(b, "locked");
    if(owner) json_builder_add_string_value(b, "owner");
    else if(lo == hi) json_builder_add_string_value(b, "pipe");
    else json_builder_add_null_value(b);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  g_ptr_array_free(live, TRUE);
}

void session_order_info(JsonBuilder *b)
{
  _order_modules(b);
}

static void _order_restore(GList *saved)
{
  g_list_free_full(_s.dev.iop_order_list, free);
  _s.dev.iop_order_list = saved;
  dt_ioppr_resync_modules_order(&_s.dev);
}

// each of `moved` gets a history item carrying its new iop_order, as
// darktable's own drag does (imageop.c), and the pipes are told once
static void _order_commit(GList *moved)
{
  for(GList *l = moved; l; l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    dt_dev_add_history_item_ext(&_s.dev, m, m->enabled, TRUE);
  }
  if(!moved) return;
  _s.iop_gen++;
  session_changed(DT_DEV_PIPE_REMOVE);
}

// the order `reset` wants: darktable's default list for this photo merged
// with the current multi-instances, as dt_ioppr_change_iop_order() builds it
// (libs/ioporder.c, gui_reset), as a module array over every module of the
// pipe, deleted ones too. what the default list does not know follows the
// module it follows now. an Immage-owned instance goes back behind the module
// it follows now: its tool places it relative to others (masks_named_instance,
// _place) and those placements are not re-run here
static GPtrArray *_order_default_target(void)
{
  GList *def = dt_ioppr_get_iop_order_list_version(
    dt_image_is_ldr(&_s.dev.image_storage) ? DT_DEFAULT_IOP_ORDER_JPG : DT_DEFAULT_IOP_ORDER_RAW);
  GList *mi = dt_ioppr_extract_multi_instances_list(_s.dev.iop_order_list);
  if(mi) def = dt_ioppr_merge_multi_instance_iop_order_list(def, mi);
  g_list_free_full(mi, g_free);
  GPtrArray *t = g_ptr_array_new();
  for(const GList *l = def; l; l = g_list_next(l))
  {
    const dt_iop_order_entry_t *e = l->data;
    dt_iop_module_t *m = dt_iop_get_module_by_op_priority(_s.dev.iop, e->operation, e->instance);
    if(m && !g_ptr_array_find(t, m, NULL)) g_ptr_array_add(t, m);
  }
  g_list_free_full(def, g_free);
  const dt_iop_module_t *prev = NULL;
  for(GList *l = _s.dev.iop; l; prev = l->data, l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    guint at;
    if(!g_ptr_array_find(t, m, &at))
    {
      guint p = 0;
      if(prev && g_ptr_array_find(t, prev, &p)) p++;
      g_ptr_array_insert(t, p, m);
    }
  }
  prev = NULL;
  for(GList *l = _s.dev.iop; l; prev = l->data, l = g_list_next(l))
  {
    dt_iop_module_t *m = l->data;
    if(!masks_instance_owner(m) || g_list_find(_s.deleted, m)) continue;
    guint at;
    if(g_ptr_array_find(t, m, &at)) g_ptr_array_remove_index(t, at);
    guint p = 0;
    if(prev && g_ptr_array_find(t, prev, &p)) p++;
    g_ptr_array_insert(t, p, m);
  }
  return t;
}

// `order`: the open photo's pipe order set to `modules` ([{op, priority}],
// every live module once, in the wanted order) or, with `reset`, to
// darktable's default. an Immage-owned instance is never moved itself; the
// others move around it, and a target that would need it moved is refused.
// the moves are darktable's own (dt_ioppr_check_can_move_* and
// dt_ioppr_move_iop_*), module after its predecessor in the target. any
// refusal restores the order and adds no history. the reply is `instances`
// and `modules`, as `order_info` lists them. a target equal to the current
// order succeeds and changes nothing
gboolean session_order(JsonObject *req, JsonBuilder *b, char **err)
{
  const gboolean reset = json_object_get_boolean_member_with_default(req, "reset", FALSE);
  JsonArray *want = !reset && json_object_has_member(req, "modules")
    && JSON_NODE_HOLDS_ARRAY(json_object_get_member(req, "modules"))
    ? json_object_get_array_member(req, "modules") : NULL;
  if(!reset && !want)
  {
    *err = g_strdup("order needs modules or reset");
    return FALSE;
  }
  GPtrArray *live = _live_modules();
  GPtrArray *target = NULL;
  if(want)
  {
    target = g_ptr_array_new();
    gchar *bad = NULL;
    if(json_array_get_length(want) != live->len)
      bad = g_strdup_printf("modules must list all %u modules once", live->len);
    for(guint i = 0; !bad && i < json_array_get_length(want); i++)
    {
      JsonNode *node = json_array_get_element(want, i);
      JsonObject *o = JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
      const char *op = o ? json_object_get_string_member_with_default(o, "op", NULL) : NULL;
      const int priority = o ? json_object_get_int_member_with_default(o, "priority", 0) : 0;
      dt_iop_module_t *m = op ? dt_iop_get_module_by_op_priority(_s.dev.iop, op, priority) : NULL;
      if(!m || g_list_find(_s.deleted, m)) bad = g_strdup_printf("no module %d of '%s'", priority, op ? op : "(none)");
      else if(g_ptr_array_find(target, m, NULL)) bad = g_strdup_printf("'%s' %d listed twice", op, priority);
      else g_ptr_array_add(target, m);
    }
    if(bad)
    {
      *err = bad;
      g_ptr_array_free(target, TRUE);
      g_ptr_array_free(live, TRUE);
      return FALSE;
    }
  }
  GList *saved = dt_ioppr_iop_order_copy_deep(_s.dev.iop_order_list);
  GList *moved = NULL;
  if(reset)
  {
    // the live neighbour each module has now, to find the ones that move
    GPtrArray *full = _order_default_target();
    GList *entries = NULL, *stale = _s.dev.iop_order_list;
    for(guint i = 0; i < full->len; i++)
    {
      const dt_iop_module_t *m = full->pdata[i];
      GList *e = dt_ioppr_get_iop_order_link(stale, m->op, m->multi_priority);
      if(e) entries = g_list_append(entries, e->data);
    }
    for(GList *l = stale; l; l = g_list_next(l))
      if(!g_list_find(entries, l->data)) entries = g_list_append(entries, l->data);
    g_list_free(stale);
    _s.dev.iop_order_list = entries;
    dt_ioppr_resync_modules_order(&_s.dev);
    // `saved` is a deep copy, so entries are not shared with it.
    // darktable's reset adds no history item: it reloads the history, whose
    // items then all take the new order (dt_ioppr_migrate_iop_order). the
    // same here, in memory, so stepping back through history keeps it
    for(GList *h = _s.dev.history; h; h = g_list_next(h))
    {
      dt_dev_history_item_t *hist = h->data;
      if(hist->module && hist->module->iop_order != INT_MAX) hist->iop_order = hist->module->iop_order;
    }
    GPtrArray *after = _live_modules();
    gboolean changed = after->len != live->len;
    for(guint i = 0; !changed && i < after->len; i++) changed = after->pdata[i] != live->pdata[i];
    g_ptr_array_free(after, TRUE);
    g_ptr_array_free(full, TRUE);
    if(changed)
    {
      _s.iop_gen++;
      session_changed(DT_DEV_PIPE_REMOVE);
    }
  }
  else
  {
    gchar *fail = NULL;
    for(guint t = 0; !fail && t < target->len; t++)
    {
      dt_iop_module_t *m = target->pdata[t];
      GPtrArray *cur = _live_modules();
      const gboolean in_place = cur->pdata[t] == m;
      const gboolean owned = masks_instance_owner(m) != NULL;
      dt_iop_module_t *first = cur->pdata[0];
      dt_iop_module_t *prev = t ? target->pdata[t - 1] : NULL;
      g_ptr_array_free(cur, TRUE);
      if(in_place || owned) continue;
      gboolean ok;
      if(!prev)
        ok = dt_ioppr_check_can_move_before_iop(_s.dev.iop, m, first)
             && dt_ioppr_move_iop_before(&_s.dev, m, first);
      else
        ok = dt_ioppr_check_can_move_after_iop(_s.dev.iop, m, prev)
             && dt_ioppr_move_iop_after(&_s.dev, m, prev);
      if(!ok) fail = g_strdup_printf("cannot move '%s' %s", m->op, prev ? "there" : "to the start");
      else if(!g_list_find(moved, m)) moved = g_list_append(moved, m);
    }
    if(!fail)
    {
      GPtrArray *cur = _live_modules();
      for(guint t = 0; !fail && t < target->len; t++)
        if(cur->pdata[t] != target->pdata[t])
          fail = g_strdup_printf("'%s' would have to move a module an Immage tool keeps in place",
                                 ((dt_iop_module_t *)target->pdata[t])->op);
      g_ptr_array_free(cur, TRUE);
    }
    if(fail)
    {
      _order_restore(saved);
      saved = NULL;
      g_list_free(moved);
      moved = NULL;
      *err = fail;
      g_ptr_array_free(target, TRUE);
      g_ptr_array_free(live, TRUE);
      return FALSE;
    }
  }
  g_list_free_full(saved, free);
  _order_commit(moved);
  g_list_free(moved);
  if(target) g_ptr_array_free(target, TRUE);
  g_ptr_array_free(live, TRUE);
  session_instances(b);
  _order_modules(b);
  return TRUE;
}

static const char *_type_name(const dt_introspection_type_t t)
{
  switch(t)
  {
    case DT_INTROSPECTION_TYPE_FLOAT:        return "float";
    case DT_INTROSPECTION_TYPE_DOUBLE:       return "double";
    case DT_INTROSPECTION_TYPE_FLOATCOMPLEX: return "complex";
    case DT_INTROSPECTION_TYPE_CHAR:         return "char";
    case DT_INTROSPECTION_TYPE_INT8:         return "int8";
    case DT_INTROSPECTION_TYPE_UINT8:        return "uint8";
    case DT_INTROSPECTION_TYPE_SHORT:        return "short";
    case DT_INTROSPECTION_TYPE_USHORT:       return "ushort";
    case DT_INTROSPECTION_TYPE_INT:          return "int";
    case DT_INTROSPECTION_TYPE_UINT:         return "uint";
    case DT_INTROSPECTION_TYPE_LONG:         return "long";
    case DT_INTROSPECTION_TYPE_ULONG:        return "ulong";
    case DT_INTROSPECTION_TYPE_BOOL:         return "bool";
    case DT_INTROSPECTION_TYPE_ARRAY:        return "array";
    case DT_INTROSPECTION_TYPE_ENUM:         return "enum";
    case DT_INTROSPECTION_TYPE_STRUCT:       return "struct";
    case DT_INTROSPECTION_TYPE_UNION:        return "union";
    default:                                 return "opaque";
  }
}

// a bound as a number, null for the type's own limit, which a field without
// a declared range gets
static void _add_bound(JsonBuilder *b, const char *name, const double v)
{
  json_builder_set_member_name(b, name);
  if(fabs(v) >= 2147483647.0) json_builder_add_null_value(b);
  else json_builder_add_double_value(b, v);
}

// min and max of a scalar field
static void _add_range(JsonBuilder *b, const dt_introspection_field_t *f)
{
  double lo = 0.0, hi = 0.0;
  switch(f->header.type)
  {
    case DT_INTROSPECTION_TYPE_FLOAT:  lo = f->Float.Min;  hi = f->Float.Max;  break;
    case DT_INTROSPECTION_TYPE_DOUBLE: lo = f->Double.Min; hi = f->Double.Max; break;
    case DT_INTROSPECTION_TYPE_CHAR:   lo = f->Char.Min;   hi = f->Char.Max;   break;
    case DT_INTROSPECTION_TYPE_INT8:   lo = f->Int8.Min;   hi = f->Int8.Max;   break;
    case DT_INTROSPECTION_TYPE_UINT8:  lo = f->UInt8.Min;  hi = f->UInt8.Max;  break;
    case DT_INTROSPECTION_TYPE_SHORT:  lo = f->Short.Min;  hi = f->Short.Max;  break;
    case DT_INTROSPECTION_TYPE_USHORT: lo = f->UShort.Min; hi = f->UShort.Max; break;
    case DT_INTROSPECTION_TYPE_INT:    lo = f->Int.Min;    hi = f->Int.Max;    break;
    case DT_INTROSPECTION_TYPE_UINT:   lo = f->UInt.Min;   hi = f->UInt.Max;   break;
    case DT_INTROSPECTION_TYPE_LONG:   lo = f->Long.Min;   hi = f->Long.Max;   break;
    case DT_INTROSPECTION_TYPE_ULONG:  lo = f->ULong.Min;  hi = f->ULong.Max;  break;
    default: return;
  }
  _add_bound(b, "min", lo);
  _add_bound(b, "max", hi);
}

static gboolean _is_number(const dt_introspection_type_t t)
{
  return t == DT_INTROSPECTION_TYPE_FLOAT || t == DT_INTROSPECTION_TYPE_DOUBLE
         || t == DT_INTROSPECTION_TYPE_CHAR || t == DT_INTROSPECTION_TYPE_INT8
         || t == DT_INTROSPECTION_TYPE_UINT8 || t == DT_INTROSPECTION_TYPE_SHORT
         || t == DT_INTROSPECTION_TYPE_USHORT || t == DT_INTROSPECTION_TYPE_INT
         || t == DT_INTROSPECTION_TYPE_UINT || t == DT_INTROSPECTION_TYPE_LONG
         || t == DT_INTROSPECTION_TYPE_ULONG || t == DT_INTROSPECTION_TYPE_BOOL
         || t == DT_INTROSPECTION_TYPE_ENUM;
}

// the default of each number member of struct `f` at `path`, as members of
// the open object keyed by the member path relative to the struct; members
// that are arrays or strings are left out, as they are in `defaults` of a
// number array above 64 elements
static void _struct_defaults(JsonBuilder *b, dt_iop_module_t *mod, const dt_introspection_field_t *f,
                             const char *path)
{
  for(size_t i = 0; i < f->Struct.entries; i++)
  {
    const dt_introspection_field_t *c = f->Struct.fields[i];
    gchar *sub = g_strdup_printf("%s.%s", path, c->header.field_name);
    if(c->header.type == DT_INTROSPECTION_TYPE_STRUCT)
      _struct_defaults(b, mod, c, sub);
    else if(_is_number(c->header.type))
    {
      char *err = NULL;
      double num = 0.0;
      // keyed relative to the element, the same paths `members` lists
      json_builder_set_member_name(b, sub + strlen(path) + 1);
      if(session_read_field(mod, sub, TRUE, &num, &err)) json_builder_add_double_value(b, num);
      else json_builder_add_null_value(b);
      g_free(err);
    }
    g_free(sub);
  }
}

// the fields under `f`, as one object per leaf, in the order of the struct.
// `prefix` is the path so far: the leaf "exposure" of exposure's params, or
// "tonecurve_nodes[0]" and so on for a client that walks an array. an array
// is one entry that gives `dims` (nested arrays outermost first) and its
// `element`, never one entry per element; an array of structs also lists
// `members` with paths relative to an element ("x" of "curve[1][3].x"). a
// number array of up to 64 elements has its defaults, read by
// session_read_field() (what `get` returns), and an array of up to 64 structs
// has `member_defaults` as one object per element, in row-major order, keyed by the
// number members' relative paths; a char array is a "string"
static void _schema_fields(JsonBuilder *b, dt_iop_module_t *mod, const dt_introspection_field_t *f,
                           const char *prefix)
{
  if(f->header.type == DT_INTROSPECTION_TYPE_STRUCT)
  {
    for(size_t i = 0; i < f->Struct.entries; i++)
    {
      const dt_introspection_field_t *c = f->Struct.fields[i];
      gchar *path = *prefix ? g_strdup_printf("%s.%s", prefix, c->header.field_name)
                            : g_strdup(c->header.field_name);
      _schema_fields(b, mod, c, path);
      g_free(path);
    }
    return;
  }

  json_builder_begin_object(b);
  engine_add_string(b, "path", prefix);
  const dt_introspection_type_t t = f->header.type;
  if(t == DT_INTROSPECTION_TYPE_ARRAY)
  {
    const dt_introspection_field_t *e = f;
    json_builder_set_member_name(b, "dims");
    json_builder_begin_array(b);
    size_t total = 1;
    while(e->header.type == DT_INTROSPECTION_TYPE_ARRAY)
    {
      json_builder_add_int_value(b, e->Array.count);
      total *= e->Array.count;
      e = e->Array.field;
    }
    json_builder_end_array(b);
    const gboolean text = f->Array.type == DT_INTROSPECTION_TYPE_CHAR;
    engine_add_string(b, "type", text ? "string" : "array");
    engine_add_string(b, "element", _type_name(e->header.type));
    if(f->header.description) engine_add_string(b, "description", f->header.description);
    if(_is_number(e->header.type) && !text)
    {
      _add_range(b, e);
      if(e->header.type == DT_INTROSPECTION_TYPE_ENUM) engine_add_string(b, "enum_type", e->header.type_name);
      if(f->Array.field == e && total <= 64)
      {
        json_builder_set_member_name(b, "defaults");
        json_builder_begin_array(b);
        for(size_t i = 0; i < total; i++)
        {
          gchar *path = g_strdup_printf("%s[%zu]", prefix, i);
          char *err = NULL;
          double num = 0.0;
          if(session_read_field(mod, path, TRUE, &num, &err)) json_builder_add_double_value(b, num);
          else json_builder_add_null_value(b);
          g_free(err);
          g_free(path);
        }
        json_builder_end_array(b);
      }
    }
    if(e->header.type == DT_INTROSPECTION_TYPE_STRUCT)
    {
      if(total <= 64)
      {
        json_builder_set_member_name(b, "member_defaults");
        json_builder_begin_array(b);
        for(size_t i = 0; i < total; i++)
        {
          // row-major index list, so "curve[1][3]" as session_read_field() takes it
          gchar *path = g_strdup(prefix);
          size_t rest = total;
          for(const dt_introspection_field_t *d = f; d->header.type == DT_INTROSPECTION_TYPE_ARRAY;
              d = d->Array.field)
          {
            rest /= d->Array.count;
            gchar *next = g_strdup_printf("%s[%zu]", path, (i / rest) % d->Array.count);
            g_free(path);
            path = next;
          }
          json_builder_begin_object(b);
          _struct_defaults(b, mod, e, path);
          json_builder_end_object(b);
          g_free(path);
        }
        json_builder_end_array(b);
      }
      json_builder_set_member_name(b, "members");
      json_builder_begin_array(b);
      _schema_fields(b, mod, e, "");
      json_builder_end_array(b);
    }
    json_builder_end_object(b);
    return;
  }

  engine_add_string(b, "type", _type_name(t));
  if(f->header.description) engine_add_string(b, "description", f->header.description);
  if(_is_number(t))
  {
    _add_range(b, f);
    char *err = NULL;
    double num = 0.0;
    json_builder_set_member_name(b, "default");
    if(*prefix && session_read_field(mod, prefix, TRUE, &num, &err)) json_builder_add_double_value(b, num);
    else json_builder_add_null_value(b);
    g_free(err);
  }
  if(t == DT_INTROSPECTION_TYPE_ENUM)
  {
    engine_add_string(b, "enum_type", f->header.type_name);
    json_builder_set_member_name(b, "values");
    json_builder_begin_array(b);
    for(size_t i = 0; i < f->Enum.entries; i++)
    {
      const dt_introspection_type_enum_tuple_t *v = &f->Enum.values[i];
      json_builder_begin_object(b);
      engine_add_string(b, "name", v->name);
      engine_add_int(b, "value", v->value);
      if(v->description) engine_add_string(b, "description", v->description);
      json_builder_end_object(b);
    }
    json_builder_end_array(b);
  }
  json_builder_end_object(b);
}

static const struct { int bit; const char *name; } _GROUPS[] =
{
  { IOP_GROUP_BASIC, "basic" }, { IOP_GROUP_TONE, "tone" }, { IOP_GROUP_COLOR, "color" },
  { IOP_GROUP_CORRECT, "correct" }, { IOP_GROUP_EFFECT, "effect" },
  { IOP_GROUP_TECHNICAL, "technical" }, { IOP_GROUP_GRADING, "grading" },
  { IOP_GROUP_EFFECTS, "effects" },
};

// `module_schema {op}`: what darktable's introspection says of a module, so
// a client can draw its parameters without a map of its own. it needs an
// open photo, and the module in its pipe (any instance: the layout is the
// module's, the `default` values are that instance's default_params, which
// for a few modules depend on the photo, as denoise's noise profile does); a
// module with no introspection (liquify) replies `fields: []`. `fields` are
// the params' leaves in struct order, each with the `path` `set` and `get`
// take: `type` (float, int, uint, bool, enum, string, array, ...), `min` and
// `max` (null: unbounded), `default`, `description` (darktable's $DESCRIPTION
// comment) and, for an enum, its `values` ({ name, value, description }).
// see _schema_fields() for arrays. `version` is the params' version,
// `groups` the default module groups (darktable's names), `flags` the
// module's
gboolean session_module_schema(const char *op, JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = op ? dt_iop_get_module_by_op_priority(_s.dev.iop, op, -1) : NULL;
  if(!mod)
  {
    *err = g_strdup_printf("module '%s' not in the pipe", op ? op : "(none)");
    return FALSE;
  }
  const int flags = mod->flags();
  engine_add_string(b, "op", mod->op);
  engine_add_string(b, "name", dt_iop_get_localized_name(mod->op));
  engine_add_int(b, "version", mod->version());
  engine_add_int(b, "params_size", mod->params_size);
  json_builder_set_member_name(b, "groups");
  json_builder_begin_array(b);
  const int groups = mod->default_group();
  for(guint i = 0; i < G_N_ELEMENTS(_GROUPS); i++)
    if(groups & _GROUPS[i].bit) json_builder_add_string_value(b, _GROUPS[i].name);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "flags");
  json_builder_begin_object(b);
  engine_add_bool(b, "one_instance", flags & IOP_FLAGS_ONE_INSTANCE);
  engine_add_bool(b, "deprecated", flags & IOP_FLAGS_DEPRECATED);
  engine_add_bool(b, "hidden", dt_iop_is_hidden(mod));
  engine_add_bool(b, "supports_blending", flags & IOP_FLAGS_SUPPORTS_BLENDING);
  engine_add_bool(b, "no_masks", flags & IOP_FLAGS_NO_MASKS);
  engine_add_bool(b, "no_history", flags & IOP_FLAGS_NO_HISTORY_STACK);
  engine_add_bool(b, "no_switch", mod->hide_enable_button);
  json_builder_end_object(b);
  json_builder_set_member_name(b, "fields");
  json_builder_begin_array(b);
  const dt_introspection_t *intro = mod->so->have_introspection ? mod->get_introspection() : NULL;
  if(intro && intro->field) _schema_fields(b, mod, intro->field, "");
  json_builder_end_array(b);
  return TRUE;
}

typedef struct { JsonBuilder *b; GHashTable *seen; } _lens_menu_t;

static void _lens_menu_add(const char *maker, const char *model, gboolean fits, void *user)
{
  _lens_menu_t *m = user;
  if(!model || !*model || g_hash_table_contains(m->seen, model)) return;
  g_hash_table_add(m->seen, g_strdup(model));
  json_builder_begin_object(m->b);
  engine_add_string(m->b, "name", model);
  engine_add_string(m->b, "maker", maker);
  json_builder_set_member_name(m->b, "hash");
  json_builder_add_int_value(m->b, lenses_hash(model));
  // listed for another mount: used with a generic camera of the same crop factor
  engine_add_bool(m->b, "other", !fits);
  json_builder_end_object(m->b);
}

gboolean session_lens_menu(JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = session_module("lens", err);
  if(!mod) return FALSE;
  dt_introspection_field_t *f = NULL;
  const char *lens = session_field_in(mod, mod->params, "lens", &f, err);
  const char *auto_lens = lens ? session_field_in(mod, mod->default_params, "lens", &f, err) : NULL;
  if(!lens || !auto_lens) return FALSE;
  // the database's name for the lens the file names, as the module matches it
  const dt_image_t *img = &_s.dev.image_storage;
  char matched[128];
  g_strlcpy(matched, auto_lens, sizeof matched);
  lenses_match(img->exif_maker, img->exif_model, auto_lens, matched, sizeof matched);
  engine_add_string(b, "auto", matched);
  // false when the lens module finds no profile for this camera and lens,
  // so it corrects nothing: Lensfun may know the lens only for other mounts
  const gboolean profile = lenses_corrects(img->exif_maker, img->exif_model, auto_lens);
  json_builder_set_member_name(b, "profile");
  json_builder_add_boolean_value(b, profile);
  double pick = 0.0;
  if(!session_read_field(mod, LENS_PICK, FALSE, &pick, err)) return FALSE;
  json_builder_set_member_name(b, "pick");
  json_builder_add_int_value(b, (gint64)pick);
  json_builder_set_member_name(b, "lenses");
  json_builder_begin_array(b);
  _lens_menu_t m = { b, g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL) };
  lenses_list(img->exif_maker, img->exif_model, img->exif_crop, _lens_menu_add, &m);
  // a lens kept from another camera's edit, or the matched one, is listed
  if(*lens && g_strcmp0(lens, auto_lens))
    _lens_menu_add("", lens, lenses_fits(img->exif_maker, img->exif_model, lens), &m);
  // a name that matched no lens for this camera is no lens to pick
  if(*matched && profile) _lens_menu_add("", matched, TRUE, &m);
  g_hash_table_destroy(m.seen);
  json_builder_end_array(b);
  // the Generic camera that Other mounts lenses correct through, if any
  char generic[128] = "";
  float gcrop = 0.0f;
  lenses_generic(img->exif_maker, img->exif_model, img->exif_crop, generic, sizeof generic, &gcrop);
  engine_add_string(b, "generic", generic);
  return TRUE;
}

static void _profile_option(JsonBuilder *b, const char *label, const guint64 id)
{
  json_builder_begin_array(b);
  json_builder_add_string_value(b, label);
  json_builder_add_int_value(b, id);
  json_builder_end_array(b);
}

gboolean session_color_profiles(JsonBuilder *b, char **err)
{
  dt_iop_module_t *mod = session_module("colorin", err);
  if(!mod) return FALSE;
  for(int work = 0; work < 2; work++)
  {
    json_builder_set_member_name(b, work ? "working" : "input");
    json_builder_begin_array(b);
    _profile_option(b, "Default for Photo", 0);
    int *type; char *filename;
    if(!_profile_fields(mod, mod->params, work, &type, &filename, err)) return FALSE;
    const guint64 current = _profile_id(*type, filename);
    gboolean found = FALSE;
    if(!work)
    {
      dt_colorspaces_color_profile_type_t own[4];
      const int n_own = _image_profiles(own);
      for(int k = 0; k < n_own; k++)
      {
        _profile_option(b, dt_colorspaces_get_name(own[k], ""), own[k] + 1);
        found |= current == (guint64)own[k] + 1;
      }
      _profile_option(b, "Camera Standard Matrix", DT_COLORSPACE_STANDARD_MATRIX + 1);
      _profile_option(b, "Camera Enhanced Matrix", DT_COLORSPACE_ENHANCED_MATRIX + 1);
      found |= *type == DT_COLORSPACE_STANDARD_MATRIX || *type == DT_COLORSPACE_ENHANCED_MATRIX;
    }
    for(const GList *l = darktable.color_profiles->profiles; l; l = l->next)
    {
      const dt_colorspaces_color_profile_t *p = l->data;
      if((work ? p->work_pos : p->in_pos) < 0) continue;
      const guint64 id = _profile_id(p->type, p->filename);
      _profile_option(b, p->name, id);
      found |= id == current;
    }
    if(!found)
    {
      gchar *label = g_strdup_printf("%s (current)",
        *type == DT_COLORSPACE_FILE ? filename : dt_colorspaces_get_name(*type, filename));
      _profile_option(b, label, current);
      g_free(label);
    }
    json_builder_end_array(b);
    // what "Default for Photo" resolves to for this photo, as a menu id, so
    // the page can name it
    double def;
    if(!_read_profile(mod, TRUE, work, &def, err)) return FALSE;
    json_builder_set_member_name(b, work ? "working_default" : "input_default");
    json_builder_add_int_value(b, (gint64)def);
  }
  return TRUE;
}

// ---------------------------------------------------------------- previews

dt_dev_pixelpipe_iop_t *session_piece(dt_dev_pixelpipe_t *pipe, const dt_iop_module_t *m)
{
  for(GList *n = pipe->nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *piece = n->data;
    if(piece->module == m) return piece;
  }
  return NULL;
}

// the pipe cache the base and check pipes may keep, as a fraction of
// darktable's memory (pixelpipe_cache.c, dt_dev_pixelpipe_cache_checkmem):
// the darkroom's preview pipe's 1/32 rather than a full pipe's 1/8. both
// render the whole image, a 1 GB line at 60 megapixels, so even 1/8 kept
// few lines: a base reran as many modules either way (benchmark, heavy
// edit, 11 GB of memory), while its lines stayed until the next (session_settle
// now cuts them back after each frame). the drag and preview pipes keep
// the full pipe's share: their small lines are what a drag draws from, and
// with less a rotate drag reran 13 modules, not 9
#define _WHOLE_PIPE_FRACTION 32

// checkmem holds a pipe to that fraction only between runs, and a run keeps
// every module's output until then: 760 MB each at 50 megapixels, 7 GB and
// more before the base was done. so the whole-image pipes get no more lines
// than the fraction holds, and at least two beside the two every pipe has:
// the cache never hands out the line it gave last, the running module's
// input (pixelpipe_cache.c, _get_oldest_cacheline). the lines are counted
// for the full raw, the largest a module's output gets but for an enlarging one
static void _limit_lines(dt_dev_pixelpipe_t *pipe)
{
  dt_dev_pixelpipe_cache_t *cache = &pipe->cache;
  const size_t line = MAX((size_t)1, sizeof(float) * 4 * pipe->iwidth * pipe->iheight);
  const size_t lines = dt_get_available_mem() / _WHOLE_PIPE_FRACTION / line;
  // the lines past the new count are still empty: the pipe has not run
  cache->entries = MIN((size_t)cache->entries, DT_PIPECACHE_MIN + MAX((size_t)2, lines));
}

// demosaic held on the CPU, on the reduced raw: what it makes then stays in
// the pipe's cache, and a frame of another size starts from it. on the GPU it
// is dropped with the rest of the run, so each new size demosaics again (0.9 s
// of a 1.2 s frame on a Quadro P520, which the i7 beside it makes in 0.2 s).
// after each synch: committing the edit turns the GPU on again
static void _small_demosaic_kept(dt_dev_pixelpipe_t *pipe)
{
  for(GList *n = pipe->nodes; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *piece = n->data;
    if(dt_iop_module_is(piece->module, "demosaic")) piece->process_cl_ready = FALSE;
  }
}

// the edit of every stage up to and including demosaic, as the pipe has it
static dt_hash_t _raw_stage_hash(const dt_dev_pixelpipe_t *pipe)
{
  dt_hash_t hash = DT_INITHASH;
  for(const GList *n = pipe->nodes; n; n = g_list_next(n))
  {
    const dt_dev_pixelpipe_iop_t *piece = n->data;
    if(piece->enabled) hash = dt_hash(hash, &piece->hash, sizeof(piece->hash));
    if(dt_iop_module_is(piece->module, "demosaic")) break;
  }
  return hash;
}

// the drag pipe's demosaic on the reduced raw. it is held on the CPU only
// when its output can be used again: nothing up to it has changed since this
// pipe's last frame, or since the main pipe's, which a drag leaves behind
// (session_changed()), so a drag of a later module holds it from its first
// move. a white balance or highlights drag, and a quick frame after a raw
// edit, run it again whatever it runs on, and the GPU is the faster there
// (702 against 125 ms a move for 53 MP with capture sharpening, GTX 1080)
static void _follower_demosaic(dt_engine_follower_t *f)
{
  const dt_hash_t now = _raw_stage_hash(&f->pipe);
  const gboolean keep = now == f->raw_stage || (!_s.pipeless && now == _raw_stage_hash(&_s.pipe));
  f->raw_stage = now;
  const dt_iop_module_t *m = dt_iop_get_module_by_op_priority(_s.dev.iop, "demosaic", 0);
  const dt_dev_pixelpipe_iop_t *piece = m ? session_piece(&f->pipe, m) : NULL;
  f->demosaic_cl = piece && piece->process_cl_ready;
  if(keep) _small_demosaic_kept(&f->pipe);
  dt_print(DT_DEBUG_PERF, "[engine] reduced raw: demosaic %s",
           piece && piece->process_cl_ready ? "free to use the GPU" : "kept on the CPU");
}

// a preview pipe, made on first use, with nodes for every instance and the
// edit as it stands
static gboolean _preview_pipe_ready(dt_dev_pixelpipe_t *pipe, gboolean *made, int *gen, const gboolean small,
                                    char **err)
{
  if(!*made)
  {
    if(!dt_dev_pixelpipe_init(pipe))
    {
      *err = g_strdup("could not allocate the preview pipe");
      return FALSE;
    }
    _pipe_use_display(pipe);
    dt_dev_pixelpipe_set_icc(pipe, DT_COLORSPACE_SRGB, NULL, DT_INTENT_LAST);
    if(small)
      dt_dev_pixelpipe_set_input(pipe, &_s.dev, (float *)_s.small_buf,
                                 _s.small_width, _s.small_height, _s.small_iscale);
    else
      dt_dev_pixelpipe_set_input(pipe, &_s.dev, (float *)_s.buf.buf,
                                 _s.buf.width, _s.buf.height, _s.buf.iscale);
    dt_dev_pixelpipe_create_nodes(pipe, &_s.dev);
    *gen = _s.iop_gen;
    *made = TRUE;
  }
  else if(*gen != _s.iop_gen)
  {
    dt_dev_pixelpipe_cleanup_nodes(pipe);
    dt_dev_pixelpipe_create_nodes(pipe, &_s.dev);
    *gen = _s.iop_gen;
  }
  dt_dev_pixelpipe_synch_all(pipe, &_s.dev);
  if(small) _small_demosaic_kept(pipe);
  // keep raw overexposure indicator off the preview/analysis pipe (preset previews, AI, pickers)
  dt_iop_module_t *ro = dt_iop_get_module_by_op_priority(_s.dev.iop, "rawoverexposed", 0);
  dt_dev_pixelpipe_iop_t *ro_piece = ro ? session_piece(pipe, ro) : NULL;
  if(ro_piece)
  {
    ro_piece->enabled = FALSE;
    ro_piece->hash = DT_INVALID_HASH;
  }
  return TRUE;
}

gboolean session_ppipe_ready(char **err)
{
  return _preview_pipe_ready(&_s.ppipe, &_s.ppipe_ok, &_s.ppipe_gen, FALSE, err);
}

// a follower pipe brought to the edit as it stands: unchanged pieces keep
// their hashes, so its cache holds
gboolean session_follower_ready(dt_engine_follower_t *f, char **err)
{
  if(f->ok)
  {
    if(f->gen != _s.iop_gen) f->pending |= DT_DEV_PIPE_REMOVE;
    f->gen = _s.iop_gen;
    f->pipe.changed = f->pending;
    if(f->small)
    {
      // a change of another module alone does not commit demosaic again, which
      // would leave it held from the last frame
      const dt_iop_module_t *m = dt_iop_get_module_by_op_priority(_s.dev.iop, "demosaic", 0);
      dt_dev_pixelpipe_iop_t *piece = m ? session_piece(&f->pipe, m) : NULL;
      if(piece) piece->process_cl_ready = f->demosaic_cl;
    }
    dt_dev_pixelpipe_change(&f->pipe, &_s.dev);
    if(f->small) _follower_demosaic(f);
    f->pending = DT_DEV_PIPE_UNCHANGED;
    return TRUE;
  }
  if(!dt_dev_pixelpipe_init(&f->pipe))
  {
    *err = g_strdup("could not allocate a pixelpipe");
    return FALSE;
  }
  if(f != &_s.drag) f->pipe.cache.mem_fraction = _WHOLE_PIPE_FRACTION;
  _pipe_use_display(&f->pipe);
  dt_dev_pixelpipe_set_icc(&f->pipe, DT_COLORSPACE_SRGB, NULL, DT_INTENT_LAST);
  if(f->small)
    dt_dev_pixelpipe_set_input(&f->pipe, &_s.dev, (float *)_s.small_buf,
                               _s.small_width, _s.small_height, _s.small_iscale);
  else
    dt_dev_pixelpipe_set_input(&f->pipe, &_s.dev, (float *)_s.buf.buf,
                               _s.buf.width, _s.buf.height, _s.buf.iscale);
  if(f != &_s.drag) _limit_lines(&f->pipe);
  dt_dev_pixelpipe_create_nodes(&f->pipe, &_s.dev);
  dt_dev_pixelpipe_synch_all(&f->pipe, &_s.dev);
  f->raw_stage = DT_INVALID_HASH;
  if(f->small) _follower_demosaic(f);
  dt_dev_pixelpipe_get_dimensions(&f->pipe, &_s.dev, f->pipe.iwidth, f->pipe.iheight,
                                  &f->pipe.processed_width, &f->pipe.processed_height);
  f->gen = _s.iop_gen;
  f->pending = DT_DEV_PIPE_UNCHANGED;
  f->ok = TRUE;
  return TRUE;
}

// the long edge of the drag pipe's reduced raw
#define _SMALL_EDGE 3072

// the reduced raw's scale for a W x H sensor, 0 when there is to be none
static float _small_scale(const int W, const int H)
{
  return MAX(W, H) >= 2 * _SMALL_EDGE ? (float)_SMALL_EDGE / MAX(W, H) : 0.0f;
}

// the reduced copy of the raw, made as darktable makes the preview pipe's
// input (mipmap_cache.c, _init_f): the mosaic kept, so every module from
// rawprepare on runs as it does on the full raw, at a reduced scale. NULL
// for an image that is not a mosaic, or is small already
static gboolean _small_input(void)
{
  if(_s.small_buf || _s.small_tried) return _s.small_buf != NULL;
  _s.small_tried = TRUE;
  const dt_iop_buffer_dsc_t *dsc = &_s.dev.image_storage.buf_dsc;
  const int W = _s.buf.width, H = _s.buf.height;
  const float scale = _small_scale(W, H);
  const gboolean is_float = dsc->datatype == TYPE_FLOAT;
  if(!dsc->filters || _s.buf.iscale != 1.0f || scale <= 0.0f || !_s.buf.buf
     || (!is_float && dsc->datatype != TYPE_UINT16))
    return FALSE;
  const dt_iop_roi_t in = { 0, 0, W, H, 1.0f };
  const dt_iop_roi_t out = { 0, 0, (int)(scale * W), (int)(scale * H), scale };
  void *buf = dt_alloc_aligned((size_t)out.width * out.height * (is_float ? sizeof(float) : sizeof(uint16_t)));
  if(!buf) return FALSE;
  if(dsc->filters == 9u && is_float)
    dt_iop_clip_and_zoom_mosaic_third_size_xtrans_f(buf, (const float *)_s.buf.buf, &out, &in, out.width, in.width,
                                                    dsc->xtrans);
  else if(dsc->filters == 9u)
    dt_iop_clip_and_zoom_mosaic_third_size_xtrans(buf, (const uint16_t *)_s.buf.buf, &out, &in, out.width,
                                                  in.width, dsc->xtrans);
  else if(is_float)
    dt_iop_clip_and_zoom_mosaic_half_size_f(buf, (const float *)_s.buf.buf, &out, &in, out.width, in.width, dsc->filters);
  else
    dt_iop_clip_and_zoom_mosaic_half_size(buf, (const uint16_t *)_s.buf.buf, &out, &in, out.width, in.width,
                                          dsc->filters);
  _s.small_buf = buf;
  _s.small_width = out.width;
  _s.small_height = out.height;
  _s.small_iscale = (float)W / out.width;
  return TRUE;
}

// a module whose data is made for the full sensor's own pixels
static gboolean _needs_full_raw(const char *op)
{
  return !g_strcmp0(op, "aidenoise") || !g_strcmp0(op, "airemove");
}

// whether the open photo, with the edit it has, can be shown from a reduced
// raw: a mosaic large enough, and no module that needs the full sensor's own
// data (session_drag_ready() below says which). does not make the copy
gboolean session_reduced(void)
{
  if(_s.pipeless || _s.dev.rawoverexposed.enabled || !_s.dev.image_storage.buf_dsc.filters
     || _s.buf.iscale != 1.0f || _small_scale(_s.buf.width, _s.buf.height) <= 0.0f)
    return FALSE;
  for(const GList *l = _s.dev.iop; l; l = g_list_next(l))
  {
    const dt_iop_module_t *m = l->data;
    if(m->enabled && _needs_full_raw(m->op)) return FALSE;
  }
  return TRUE;
}

// whether a frame fitted into width x height can come from the reduced raw,
// made here when it can: well inside it
static gboolean _small_serves(const int width, const int height)
{
  if(width <= 0 || height <= 0 || !session_reduced()) return FALSE;
  // the frame's scale of the whole image, against the reduced raw's
  const float scale = _small_scale(_s.buf.width, _s.buf.height);
  const double fit = fmin((double)width / MAX(1, _s.pipe.processed_width),
                          (double)height / MAX(1, _s.pipe.processed_height));
  return fit <= 0.9 * scale && _small_input();
}

// the drag pipe, on the reduced raw when the page asks for it (`reduced`: a
// drag of a module before demosaic or one that moves pixels, session.ts,
// REDUCED_DRAG) and the frame is a fitted one well inside it: on the full
// raw, each move of such a module demosaics all of it again, however small
// the frame (470 to 570 ms a move for 105 MP on an i7-9750H). darktable
// gives its own preview pipe the same kind of input (develop.c,
// DT_MIPMAP_F). other drags stay on the full raw, whose demosaic the drag
// pipe keeps cached. a zoomed frame (`scaled`), a diagnostic, AI denoise or
// in-place removals, whose data is the full sensor's (ai.c,
// _plane_acquire), and the raw overexposure marks, which map the frame
// through the pipe onto the full raw (rawoverexposed.c, with no darkroom
// full pipe), keep the full raw. capture sharpening keeps its radius in
// sensor pixels on the reduced raw: at a fitted size its frames are still
// softer than the release's, and a scaled radius made them softer yet.
// changing input rebuilds the drag pipe and empties its cache. a `quick`
// frame, shown ahead of a RAW edit's sharp one (session.ts, RAW_STAGE), is
// made smaller when the view is too large for the reduced raw, and declined
// when there is none: on the full raw it would cost what the sharp frame
// costs and only delay it
gboolean session_drag_ready(const gboolean diagnostic, const gboolean scaled, int *width, int *height,
                            const gboolean reduced, const gboolean quick, char **err)
{
  gboolean want = (reduced || quick) && !diagnostic && !scaled && *width > 0 && *height > 0 && session_reduced();
  if(want)
  {
    // the frame's scale of the whole image, against the reduced raw's
    const float scale = _small_scale(_s.buf.width, _s.buf.height);
    const double fit = fmin((double)*width / MAX(1, _s.pipe.processed_width),
                            (double)*height / MAX(1, _s.pipe.processed_height));
    if(quick && scale > 0.0f && fit > 0.9 * scale)
    {
      // a view wider than the reduced raw gives (about 2765 px): the quick
      // frame is drawn smaller and scaled up, as a drag's are
      const double shrink = 0.9 * scale / fit;
      *width = MAX(1, (int)(*width * shrink));
      *height = MAX(1, (int)(*height * shrink));
    }
    else
      want = scale > 0.0f && fit <= 0.9 * scale;
    want = want && _small_input();
  }
  if(quick && !want)
  {
    *err = g_strdup("no reduced raw");
    return FALSE;
  }
  if(_s.drag.ok && _s.drag.small != want) session_follower_cleanup(&_s.drag);
  _s.drag.small = want;
  return session_follower_ready(&_s.drag, err);
}

// give a preview piece these settings, for this render only
void session_preview_commit(dt_dev_pixelpipe_t *pipe, dt_iop_module_t *m, void *params, dt_develop_blend_params_t *blend,
                            const gboolean enabled)
{
  dt_dev_pixelpipe_iop_t *piece = session_piece(pipe, m);
  if(!piece) return;
  piece->enabled = enabled;
  // older pins hash module->params; keep the upstream mask-tree and bypass
  // hashes while giving that path the preview's temporary parameters too
  void *saved_params = m->params;
  dt_develop_blend_params_t *saved_blend = m->blend_params;
  dt_develop_blend_params_t preview_blend = *blend;
  m->params = params;
  // The upstream commit copies into module->blend_params as well as the
  // piece. Give it request-local storage so a tile cannot overwrite the
  // applied look's mask id, opacity or other blend settings.
  m->blend_params = &preview_blend;
  dt_iop_commit_params(m, params, blend, pipe, piece);
  m->blend_params = saved_blend;
  m->params = saved_params;
  // darktable.develop is not the engine's develop, so hash its own forms
  // explicitly, as session_frame_hash does for retained main frames
  if(enabled)
  {
    dt_masks_form_t *form = dt_masks_get_from_id_ext(_s.dev.forms, blend->mask_id);
    if(form) piece->hash = dt_masks_group_hash_ext(piece->hash, form, _s.dev.forms);
    form = dt_masks_get_from_id_ext(_s.dev.forms, blend->blend_mask_id);
    if(form) piece->hash = dt_masks_group_hash_ext(piece->hash, form, _s.dev.forms);
  }
}

// the edit as it stands, plus `edits` ([{ op, params: { field: value },
// enabled, instance, after, before }], a named instance placed as "set"
// places it) and, when the request has "look", that style (a path) or no
// look (null), fitted into size x size on the preview pipe
static gboolean _preview_render(JsonObject *req, int *ow, int *oh, char **err)
{
  const int size = json_object_get_int_member_with_default(req, "size", 160);
  const gboolean has_look = json_object_has_member(req, "look");
  const char *look = has_look ? json_object_get_string_member_with_default(req, "look", NULL) : NULL;

  // the look's instances must exist before the preview pipe's nodes do
  gchar *label = NULL;
  GList *items = look ? looks_style_items(look, &label, err) : NULL;
  g_free(label);
  if(look && !items) return FALSE;
  for(GList *l = items; l; l = g_list_next(l))
    if(!looks_look_instance(((dt_style_item_t *)l->data)->operation, TRUE))
    {
      g_list_free_full(items, dt_style_item_free);
      *err = g_strdup("cannot add the look's modules");
      return FALSE;
    }

  // so must a named instance's that the preview switches on. one it leaves
  // off and that is not made yet has nothing to show
  JsonArray *edits = json_object_has_member(req, "edits")
    ? json_object_get_array_member(req, "edits") : NULL;
  for(guint k = 0; edits && k < json_array_get_length(edits); k++)
  {
    JsonObject *e = json_array_get_object_element(edits, k);
    const char *op = json_object_get_string_member_with_default(e, "op", NULL);
    const char *instance = json_object_get_string_member_with_default(e, "instance", NULL);
    if(!op || !instance || session_find_named(op, instance)
       || !json_object_get_boolean_member_with_default(e, "enabled", FALSE))
      continue;
    const char *after = json_object_get_string_member_with_default(e, "after", NULL);
    const char *before = json_object_get_string_member_with_default(e, "before", NULL);
    gboolean moved = FALSE;
    dt_iop_module_t *m = masks_named_instance(op, instance, !after && !before, err);
    if(!m || !_place(m, after, before, &moved, err))
    {
      g_list_free_full(items, dt_style_item_free);
      return FALSE;
    }
  }

  // the pipe waits for the edits above: the instances they make need nodes
  gboolean small = _small_serves(size, size);
  // nor can the reduced raw show one of these that only the preview turns on
  for(guint k = 0; small && edits && k < json_array_get_length(edits); k++)
  {
    JsonObject *e = json_array_get_object_element(edits, k);
    if(_needs_full_raw(json_object_get_string_member_with_default(e, "op", ""))) small = FALSE;
  }
  for(GList *l = items; small && l; l = g_list_next(l))
    if(_needs_full_raw(((dt_style_item_t *)l->data)->operation)) small = FALSE;
  _s.preview = small ? &_s.spipe : &_s.ppipe;
  if(!(small ? _preview_pipe_ready(&_s.spipe, &_s.spipe_ok, &_s.spipe_gen, TRUE, err) : session_ppipe_ready(err)))
  {
    g_list_free_full(items, dt_style_item_free);
    return FALSE;
  }

  gboolean ok = TRUE;
  for(guint k = 0; ok && edits && k < json_array_get_length(edits); k++)
  {
    JsonObject *e = json_array_get_object_element(edits, k);
    const char *op = json_object_get_string_member_with_default(e, "op", NULL);
    const char *instance = json_object_get_string_member_with_default(e, "instance", NULL);
    if(instance && op && !session_find_named(op, instance)) continue;
    dt_iop_module_t *m = instance ? session_find_named(op, instance) : session_module(op, err);
    if(!m) { ok = FALSE; break; }
    void *params = g_malloc(m->params_size);
    memcpy(params, m->params, m->params_size);
    JsonObject *fields = json_object_has_member(e, "params") ? json_object_get_object_member(e, "params") : NULL;
    GList *names = fields ? json_object_get_members(fields) : NULL;
    for(GList *n = names; ok && n; n = g_list_next(n))
      ok = session_write_field_in(m, params, n->data, json_object_get_double_member(fields, n->data), err);
    g_list_free(names);
    if(ok)
      session_preview_commit(_s.preview, m, params, m->blend_params,
                      json_object_get_boolean_member_with_default(e, "enabled", m->enabled));
    g_free(params);
  }

  if(ok && has_look)
  {
    GList *used = NULL;
    for(GList *l = items; ok && l; l = g_list_next(l))
    {
      const dt_style_item_t *si = l->data;
      dt_iop_module_t *m = looks_look_instance(si->operation, FALSE);
      void *params = g_malloc(m->params_size);
      dt_develop_blend_params_t *blend = g_malloc(sizeof(dt_develop_blend_params_t));
      ok = looks_item_params(m, si, params, blend);
      if(ok) session_preview_commit(_s.preview, m, params, blend, si->enabled);
      else *err = g_strdup_printf("cannot apply the style's '%s'", si->operation);
      g_free(params);
      g_free(blend);
      used = g_list_prepend(used, m);
    }
    for(GList *l = _s.dev.iop; l; l = g_list_next(l))
    {
      dt_iop_module_t *m = l->data;
      dt_dev_pixelpipe_iop_t *piece = looks_is_look(m) && !g_list_find(used, m) ? session_piece(_s.preview, m) : NULL;
      if(piece) piece->enabled = FALSE;
    }
    g_list_free(used);
  }
  g_list_free_full(items, dt_style_item_free);
  if(!ok) return FALSE;

  _s.preview->changed = DT_DEV_PIPE_UNCHANGED;
  int pw = 0, ph = 0;
  dt_dev_pixelpipe_get_dimensions(_s.preview, &_s.dev, _s.preview->iwidth, _s.preview->iheight, &pw, &ph);
  if(pw <= 0 || ph <= 0)
  {
    *err = g_strdup("the preview has no size");
    return FALSE;
  }
  double scale = fmin(1.0, fmin((double)size / pw, (double)size / ph));
  // the reduced raw's own rounding can leave a side just short of the whole
  // pixel the full raw reaches: take that pixel, and the scale that covers it
  const double slack = small ? 0.25 : 0.0;
  const int w = MAX(1, floor(scale * pw + slack)), h = MAX(1, floor(scale * ph + slack));
  if(small) scale = fmax((double)w / pw, (double)h / ph);
  session_flip_current(_s.preview, scale);
  if(dt_dev_pixelpipe_process(_s.preview, &_s.dev, 0, 0, w, h, scale, DT_DEVICE_NONE)
     || !session_pipe_has_output(_s.preview))
  {
    *err = g_strdup("the preview failed");
    return FALSE;
  }
  *ow = _s.preview->backbuf_width;
  *oh = _s.preview->backbuf_height;
  return TRUE;
}

gboolean session_preview(JsonObject *req, int *ow, int *oh, char **err)
{
  // Creating a missing preview instance changes module order. Keep those
  // instances request-local too: saving after a preview must not change the
  // edit's hash and invalidate a paste's Undo/Redo snapshot.
  GList *saved_iop = g_list_copy(_s.dev.iop);
  GList *saved_order = dt_ioppr_iop_order_copy_deep(_s.dev.iop_order_list);
  const int gen = _s.iop_gen;
  const char *look = json_object_get_string_member_with_default(req, "look", NULL);
  GList *saved_forms = _s.dev.forms;
  if(look) _s.dev.forms = dt_masks_dup_forms_deep(saved_forms, NULL);
  _s.in_preview = TRUE;
  const gboolean ok = _preview_render(req, ow, oh, err);
  _s.in_preview = FALSE;
  if(look)
  {
    g_list_free_full(_s.dev.forms, (GDestroyNotify)dt_masks_free_form);
    _s.dev.forms = saved_forms;
  }
  if(gen != _s.iop_gen)
  {
    // Only this preview's pipe ever created nodes for these temporary instances;
    // cleanup_nodes keeps the preview backbuffer, which the caller still needs
    // to write out. Either pipe may have the nodes of a count that is now reused.
    if(_s.ppipe_ok) dt_dev_pixelpipe_cleanup_nodes(&_s.ppipe);
    if(_s.spipe_ok) dt_dev_pixelpipe_cleanup_nodes(&_s.spipe);
    _s.ppipe_gen = _s.spipe_gen = -1;
    for(GList *l = _s.dev.iop; l; l = g_list_next(l))
      if(!g_list_find(saved_iop, l->data))
      {
        dt_iop_cleanup_module(l->data);
        free(l->data);
      }
    g_list_free(_s.dev.iop);
    _s.dev.iop = saved_iop;
    g_list_free_full(_s.dev.iop_order_list, free);
    _s.dev.iop_order_list = saved_order;
    dt_ioppr_resync_modules_order(&_s.dev);
    _s.iop_gen = gen;
  }
  else
  {
    g_list_free(saved_iop);
    g_list_free_full(saved_order, free);
  }
  return ok;
}

// the edit into the library and the XMP sidecar. `force_sidecar` writes the
// sidecar and sweeps the .dtdata for this save although the engine runs
// without sidecars (the MCP server's save_edits)
gboolean session_save_ex(char **err, const gboolean force_sidecar)
{
  dt_dev_write_history_ext(&_s.dev, _s.imgid);
  // the database only: this session's own history stays in memory, as
  // reloading it calls into the GUI (dt_dev_reload_history_items())
  _compress_history_forced(_s.imgid, force_sidecar);
  // the overlay table the Composite card's cycle check reads follows the saved edit
  files_overlay_sync(_s.imgid);
  // whether the photo is altered is darktable's history hash, which the
  // sidecar carries (exif.cc), so darktable's lighttable agrees with the
  // client. hashed after the compress, which renumbers the history
  dt_history_hash_write_from_history(_s.imgid, _s.baseline
                                     ? DT_HISTORY_HASH_AUTO | DT_HISTORY_HASH_CURRENT
                                     : DT_HISTORY_HASH_CURRENT);
  // and darktable's tag for an edited photo, which it attaches in
  // dt_dev_add_history_item(), a GUI path the engine never takes
  if(dt_image_altered(_s.imgid))
  {
    guint tagid = 0;
    dt_tag_new("darktable|changed", &tagid);
    dt_tag_attach(tagid, _s.imgid, FALSE, FALSE);
  }
  else
    dt_tag_detach_by_string("darktable|changed", _s.imgid, FALSE, FALSE);
  // direct rather than dt_image_synch_xmp(), whose queue is drained by a
  // background job this process may outlive. TRUE means it failed
  if(library_write_sidecar_forced(_s.imgid, force_sidecar))
  {
    *err = g_strdup(library_sidecar_error());
    return FALSE;
  }
  // A thumbnail already rendering may have read the old history. The
  // non-blocking lookup in dt_mipmap_cache_remove() skips that cache entry
  // while it is in use, leaving its old pixels available after the save.
  // The engine disables darktable's disk cache, so eviction can wait for
  // that entry to be released and then discard it. Start at the largest
  // level because a smaller thumbnail can be generated from a larger one.
  for(int mip = DT_MIPMAP_LDR_MAX; mip >= DT_MIPMAP_0; mip--)
    dt_mipmap_cache_evict_at_size(_s.imgid, mip);
  _s.unsaved = FALSE;
  // no sweep of the sidecar's pixel-mask entries here: the page's undo stack
  // survives saves and may restore a mask that names an older entry. the page
  // asks (dtdata_sweep) once it has dropped those steps
  return TRUE;
}

gboolean session_save(char **err)
{
  return session_save_ex(err, FALSE);
}

// Complete native histories for one frontend batch. These private image versions
// never appear in listings and are released with their undo entries or on exit.
typedef struct paste_image_t
{
  dt_imgid_t imgid, before, after;
  dt_history_hash_values_t before_hash, after_hash;
  JsonObject *before_metadata, *after_metadata;
  // a reset's request (session_history_discard), for redo, and the sidecar it
  // removed with its metadata, for undo
  JsonObject *reset;
  GBytes *sidecar;
} paste_image_t;
typedef struct paste_batch_t
{
  GArray *images;
  gboolean committed, track_metadata, metadata_only;
} paste_batch_t;
GHashTable *session_paste_batches = NULL;
static guint _paste_serial = 0;

static void _paste_free(gpointer data)
{
  paste_batch_t *batch = data;
  for(guint k = 0; k < batch->images->len; k++)
  {
    paste_image_t *i = &g_array_index(batch->images, paste_image_t, k);
    library_snapshot_remove(i->before);
    library_snapshot_remove(i->after);
    dt_history_hash_free(&i->before_hash);
    dt_history_hash_free(&i->after_hash);
    g_clear_pointer(&i->before_metadata, json_object_unref);
    g_clear_pointer(&i->after_metadata, json_object_unref);
    g_clear_pointer(&i->reset, json_object_unref);
    g_clear_pointer(&i->sidecar, g_bytes_unref);
  }
  g_array_free(batch->images, TRUE);
  g_free(batch);
}

// --no-sidecars (the command line's engine) keeps no undo for a paste: a
// snapshot's raster data goes beside the photo (dtdata.c, dt_dtdata_path),
// and that engine's library is thrown away after the run
static gboolean _paste_undoable(void)
{
  return !library_no_sidecars;
}

static dt_imgid_t _paste_snapshot(const dt_imgid_t imgid)
{
  const dt_imgid_t snap = library_snapshot(imgid);
  // The history API logs raster-copy failures without propagating them.
  // Verify the data transfer before relying on a snapshot for undo.
  if(dt_is_valid_imgid(snap) && !dt_dtdata_merge(imgid, snap))
  { library_snapshot_remove(snap); return NO_IMGID; }
  return snap;
}

static gboolean _paste_same_hash(const dt_history_hash_values_t *a,
                                 const dt_history_hash_values_t *b)
{
  return a->current_len == b->current_len
    && (!a->current_len || !memcmp(a->current, b->current, a->current_len));
}

// Each key participates only when this batch changed it. Edits to other
// metadata after the batch should survive Undo and Redo.
static JsonObject *_paste_metadata_patch(JsonObject *before, JsonObject *after, JsonObject *target)
{
  JsonObject *patch = json_object_new();
  GList *keys = json_object_get_members(before);
  for(const GList *key = keys; key; key = key->next)
    if(!json_node_equal(json_object_get_member(before, key->data), json_object_get_member(after, key->data)))
      json_object_set_member(patch, key->data, json_node_copy(json_object_get_member(target, key->data)));
  g_list_free(keys);
  if(json_object_has_member(patch, "rating") || json_object_has_member(patch, "rejected"))
  {
    json_object_set_member(patch, "rating", json_node_copy(json_object_get_member(target, "rating")));
    json_object_set_member(patch, "rejected", json_node_copy(json_object_get_member(target, "rejected")));
  }
  return patch;
}

// Replies carry a new object made only from valid members. The raw patch stays
// untouched for stale checks and restore: undo may need those exact old bytes
// again, and redo must still be able to replace them with the repaired value.
// Location is numeric by construction; the text members are the raw byte risk.
static void _metadata_reply(JsonBuilder *b, JsonObject *patch)
{
  JsonObject *out = json_object_new();
  GList *keys = json_object_get_members(patch);
  for(const GList *key = keys; key; key = key->next)
  {
    JsonNode *node = json_object_get_member(patch, key->data);
    if(JSON_NODE_HOLDS_VALUE(node) && json_node_get_value_type(node) == G_TYPE_STRING)
    {
      const char *text = json_node_get_string(node);
      if(!text || !g_utf8_validate(text, -1, NULL)) continue;
    }
    json_object_set_member(out, key->data, json_node_copy(node));
  }
  g_list_free(keys);
  json_builder_set_member_name(b, "metadata");
  JsonNode *node = json_node_new(JSON_NODE_OBJECT);
  json_node_set_object(node, out);
  json_object_unref(out);
  json_builder_add_value(b, node);
}

static gboolean _paste_metadata_matches(const paste_image_t *image)
{
  JsonObject *current = library_preset_metadata(image->imgid);
  JsonObject *changed = _paste_metadata_patch(image->before_metadata, image->after_metadata, image->before_metadata);
  GList *keys = json_object_get_members(changed);
  gboolean before = TRUE, after = TRUE;
  for(const GList *key = keys; key; key = key->next)
  {
    JsonNode *value = json_object_get_member(current, key->data);
    before &= json_node_equal(value, json_object_get_member(image->before_metadata, key->data));
    after &= json_node_equal(value, json_object_get_member(image->after_metadata, key->data));
  }
  g_list_free(keys);
  json_object_unref(changed);
  json_object_unref(current);
  return before || after;
}

// gives `imgid` the edit of the hidden row `snap`, its history hash and
// darktable's tag for an edited photo. `cleared` leaves the photo with no
// history at all instead of an empty hash row, as a reset did. FALSE when the
// copy failed, leaving hash and tag alone
static gboolean _paste_put_edit(const dt_imgid_t snap, const dt_imgid_t imgid,
                                const dt_history_hash_values_t *hash, const gboolean cleared)
{
  library_sidecar_behind(imgid);
  // the history first names the entries, then they are copied: no sweep between
  eng_lock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  const gboolean copied = dt_history_copy_and_paste_on_image(snap, imgid, FALSE, NULL, TRUE, TRUE, FALSE)
                          && dt_dtdata_merge(snap, imgid);
  eng_unlock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  if(!copied) return FALSE;
  if(cleared)
    // as the reset left it: a hash row of no history would make the photo
    // read as edited once it is opened again
    dt_history_delete_on_image_ext(imgid, FALSE, TRUE);
  else
  {
    // dt_history_hash_write consumes its buffers despite its const argument.
    dt_history_hash_values_t owned = *hash;
    owned.basic = hash->basic_len ? g_malloc(hash->basic_len) : NULL;
    owned.auto_apply = hash->auto_apply_len ? g_malloc(hash->auto_apply_len) : NULL;
    owned.current = hash->current_len ? g_malloc(hash->current_len) : NULL;
    if(hash->basic_len) memcpy(owned.basic, hash->basic, hash->basic_len);
    if(hash->auto_apply_len) memcpy(owned.auto_apply, hash->auto_apply, hash->auto_apply_len);
    if(hash->current_len) memcpy(owned.current, hash->current, hash->current_len);
    dt_history_hash_write(imgid, &owned);
  }
  if(dt_image_altered(imgid))
  {
    guint tag = 0;
    dt_tag_new("darktable|changed", &tag);
    dt_tag_attach(tag, imgid, FALSE, FALSE);
  }
  else dt_tag_detach_by_string("darktable|changed", imgid, FALSE, FALSE);
  return TRUE;
}

gboolean session_paste_batch(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *action = json_object_get_string_member_with_default(req, "action", "");
  const guint token = json_object_get_int_member_with_default(req, "token", 0);
  if(!session_paste_batches) session_paste_batches = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, _paste_free);
  paste_batch_t *batch = g_hash_table_lookup(session_paste_batches, GUINT_TO_POINTER(token));
  const gboolean metadata_only = !g_strcmp0(action, "begin-metadata-only") || !g_strcmp0(action, "begin-lens-only");
  const gboolean reset_batch = !g_strcmp0(action, "begin-reset");
  const gboolean track_metadata = metadata_only || reset_batch
    || !g_strcmp0(action, "begin-metadata") || !g_strcmp0(action, "begin-lens");
  if(track_metadata || !g_strcmp0(action, "begin"))
  {
    JsonArray *ids = json_object_get_array_member(req, "imgids");
    if(!ids || !json_array_get_length(ids)) { *err = g_strdup("no paste targets"); return FALSE; }
    // Validate the whole list before allocating snapshots or writing anything.
    // A reset also checks every row before a token exists: refusing its
    // preflight then needs no abort, which could otherwise fail writing a
    // photo whose history was never changed and look like a recovery loss.
    for(guint k = 0; k < json_array_get_length(ids); k++)
    {
      const dt_imgid_t id = json_array_get_int_element(ids, k);
      char path[PATH_MAX] = { 0 };
      gboolean cache = FALSE;
      if(dt_is_valid_imgid(id) && !library_is_snapshot(id)) dt_image_full_path(id, path, sizeof(path), &cache);
      if(!path[0] || !g_file_test(path, G_FILE_TEST_IS_REGULAR))
      { *err = g_strdup_printf("paste target %d is missing", id); return FALSE; }
      for(guint j = 0; j < k; j++) if(json_array_get_int_element(ids, j) == id)
      { *err = g_strdup("duplicate paste target"); return FALSE; }
      if(reset_batch)
      {
        gchar *invalid = library_invalid_metadata_error(id);
        if(invalid) { *err = invalid; return FALSE; }
      }
    }
    if(_s.open && _s.unsaved && !_s.before && !_s.baseline && !session_save(err)) return FALSE;
    batch = g_new0(paste_batch_t, 1);
    batch->track_metadata = track_metadata;
    batch->metadata_only = metadata_only;
    batch->images = g_array_new(FALSE, TRUE, sizeof(paste_image_t));
    for(guint k = 0; k < json_array_get_length(ids); k++)
    {
      paste_image_t i = { .imgid = json_array_get_int_element(ids, k) };
      if(track_metadata) i.before_metadata = library_preset_metadata(i.imgid);
      if(!metadata_only)
      {
        dt_history_hash_read(i.imgid, &i.before_hash);
        if(_paste_undoable()) i.before = _paste_snapshot(i.imgid);
      }
      g_array_append_val(batch->images, i);
      if(!metadata_only && _paste_undoable() && !dt_is_valid_imgid(i.before))
      { _paste_free(batch); *err = g_strdup("could not snapshot paste targets"); return FALSE; }
    }
    const guint made = ++_paste_serial;
    g_hash_table_insert(session_paste_batches, GUINT_TO_POINTER(made), batch);
    json_builder_set_member_name(b, "token");
    json_builder_add_int_value(b, made);
    return TRUE;
  }
  if(!batch) { *err = g_strdup("paste undo is no longer available"); return FALSE; }
  if(!g_strcmp0(action, "release"))
  { g_hash_table_remove(session_paste_batches, GUINT_TO_POINTER(token)); return TRUE; }
  if(!g_strcmp0(action, "commit"))
  {
    if(batch->committed) { *err = g_strdup("paste already committed"); return FALSE; }
    if(_s.open && _s.unsaved && !_s.before && !_s.baseline && !session_save(err)) return FALSE;
    for(guint k = 0; k < batch->images->len; k++)
    {
      paste_image_t *i = &g_array_index(batch->images, paste_image_t, k);
      if(batch->track_metadata)
      {
        g_clear_pointer(&i->after_metadata, json_object_unref);
        i->after_metadata = library_preset_metadata(i->imgid);
      }
      if(!batch->metadata_only)
      {
        if(_paste_undoable()) i->after = _paste_snapshot(i->imgid);
        dt_history_hash_read(i->imgid, &i->after_hash);
        if(_paste_undoable() && !dt_is_valid_imgid(i->after))
        { *err = g_strdup("could not snapshot pasted settings"); return FALSE; }
      }
    }
    batch->committed = TRUE;
    return TRUE;
  }
  // A new photo's defaults are written in the same session as the paste, so
  // each target is opened once: its undo point is taken again after them.
  if(!g_strcmp0(action, "rebase"))
  {
    if(batch->committed || batch->metadata_only) { *err = g_strdup("cannot rebase this paste"); return FALSE; }
    JsonArray *ids = json_object_get_array_member(req, "imgids");
    for(guint n = 0; ids && n < json_array_get_length(ids); n++)
    {
      const dt_imgid_t id = json_array_get_int_element(ids, n);
      paste_image_t *i = NULL;
      for(guint k = 0; !i && k < batch->images->len; k++)
        if(g_array_index(batch->images, paste_image_t, k).imgid == id) i = &g_array_index(batch->images, paste_image_t, k);
      if(!i) { *err = g_strdup_printf("photo %d is not in the paste", id); return FALSE; }
      if(_s.open && _s.imgid == id && _s.unsaved && !_s.before && !session_save(err)) return FALSE;
      if(!_paste_undoable()) continue;
      const dt_imgid_t snap = _paste_snapshot(id);
      if(!dt_is_valid_imgid(snap)) { *err = g_strdup("could not snapshot paste targets"); return FALSE; }
      library_snapshot_remove(i->before);
      i->before = snap;
      dt_history_hash_free(&i->before_hash);
      i->before_hash = (dt_history_hash_values_t){ 0 };
      dt_history_hash_read(id, &i->before_hash);
    }
    return TRUE;
  }
  const gboolean back = !g_strcmp0(action, "undo") || !g_strcmp0(action, "abort");
  const gboolean aborting = !g_strcmp0(action, "abort");
  if(!back && g_strcmp0(action, "redo")) { *err = g_strdup("unknown paste action"); return FALSE; }
  // nothing to go back to; an abort leaves the photo as the failed paste did
  if(!_paste_undoable())
  {
    if(aborting) { g_hash_table_remove(session_paste_batches, GUINT_TO_POINTER(token)); return TRUE; }
    *err = g_strdup("paste undo is off in this engine");
    return FALSE;
  }
  if(!aborting && !batch->committed) { *err = g_strdup("paste is not committed"); return FALSE; }
  // Refuse stale undo/redo before changing any photo. Retrying a failed sidecar
  // write is allowed when the database already holds the requested state.
  if(!aborting && _s.open && _s.unsaved && !_s.before && !_s.baseline && !session_save(err)) return FALSE;
  for(guint k = 0; !aborting && k < batch->images->len; k++)
  {
    paste_image_t *i = &g_array_index(batch->images, paste_image_t, k);
    gboolean same = TRUE;
    if(!batch->metadata_only)
    {
      dt_history_hash_values_t now = { 0 };
      dt_history_hash_read(i->imgid, &now);
      same = _paste_same_hash(&now, &i->before_hash) || _paste_same_hash(&now, &i->after_hash);
      dt_history_hash_free(&now);
      // opening a reset photo again gives it a new photo's history. while it
      // still reads as unedited, there is no edit for undo to lose
      if(back && i->reset && !dt_image_altered(i->imgid)) same = TRUE;
    }
    if(batch->track_metadata) same &= _paste_metadata_matches(i);
    if(!same) { *err = g_strdup_printf("photo %d changed since the paste; undo stopped", i->imgid); return FALSE; }
  }
  if(_s.open)
    for(guint k = 0; k < batch->images->len; k++)
      if(g_array_index(batch->images, paste_image_t, k).imgid == _s.imgid) { session_close_session(); break; }
  json_builder_set_member_name(b, "updates");
  json_builder_begin_array(b);
  for(guint k = 0; k < batch->images->len; k++)
  {
    paste_image_t *i = &g_array_index(batch->images, paste_image_t, k);
    const dt_imgid_t snap = back ? i->before : i->after;
    const dt_history_hash_values_t *hash = back ? &i->before_hash : &i->after_hash;
    _hold_open(i->imgid);
    const gboolean copied = batch->metadata_only
      || _paste_put_edit(snap, i->imgid, hash, !back && i->reset && !hash->current_len);
    const gboolean edited = dt_image_altered(i->imgid);
    // a redone reset leaves no more behind than the reset did
    const gboolean again = copied && !batch->metadata_only && !back && !edited;
    gboolean reset_failed = FALSE;
    if(again) reset_failed = library_write_reset_sidecar(i->imgid, i->reset, &i->sidecar);
    JsonObject *patch = NULL;
    if(copied && batch->track_metadata)
    {
      if(!i->after_metadata) i->after_metadata = library_preset_metadata(i->imgid);
      patch = _paste_metadata_patch(i->before_metadata, i->after_metadata,
                                   back ? i->before_metadata : i->after_metadata);
      if(back && i->reset) library_reset_restore(i->imgid, i->before, i->after, i->sidecar);
    }
    const gboolean metadata_changed = patch && json_object_get_size(patch) > 0;
    g_autofree char *metadata_error = NULL;
    const gboolean failed = !copied || (again && i->reset ? reset_failed : metadata_changed
      ? !library_preset_metadata_restore(i->imgid, patch, &metadata_error)
      : again ? reset_failed : !batch->metadata_only && library_write_sidecar(i->imgid));
    if(!batch->metadata_only) dt_mipmap_cache_remove(i->imgid);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "imgid"); json_builder_add_int_value(b, i->imgid);
    json_builder_set_member_name(b, "edited"); json_builder_add_boolean_value(b, edited);
    json_builder_set_member_name(b, "error");
    if(failed) json_builder_add_string_value(b, metadata_error
      ? metadata_error : copied ? library_sidecar_error() : "could not restore history");
    else json_builder_add_null_value(b);
    if(metadata_changed)
    {
      json_builder_set_member_name(b, "metadata_changed");
      json_builder_add_boolean_value(b, TRUE);
      _metadata_reply(b, patch);
    }
    if(i->reset) library_keywords_json(b, i->imgid);
    g_clear_pointer(&patch, json_object_unref);
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  return TRUE;
}

// the History panel's start over, darktable's reset of the history module
// (libs/history.c, gui_reset): the photo's whole history goes, and the
// auto-applied presets with it, so it opens again as a new photo. the
// client closes it first and takes a paste_batch snapshot for undo, whose
// `token` it gives here with the options of library_write_reset_sidecar(). the
// reply names the metadata that went with the edit
gboolean session_history_discard(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  const guint token = json_object_get_int_member_with_default(req, "token", 0);
  const gboolean drop = json_object_get_boolean_member_with_default(req, "drop_metadata", FALSE);
  if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid) || library_is_snapshot(imgid))
  { *err = g_strdup_printf("photo %d cannot be reset", imgid); return FALSE; }
  if(_s.open && _s.imgid == imgid) { *err = g_strdup("close the photo first"); return FALSE; }
  paste_batch_t *batch = token && session_paste_batches
    ? g_hash_table_lookup(session_paste_batches, GUINT_TO_POINTER(token)) : NULL;
  paste_image_t *image = NULL;
  for(guint k = 0; batch && !image && k < batch->images->len; k++)
    if(g_array_index(batch->images, paste_image_t, k).imgid == imgid)
      image = &g_array_index(batch->images, paste_image_t, k);
  // undo restores the metadata only from a batch that recorded it
  if(token && (!image || batch->committed || !batch->track_metadata || batch->metadata_only))
  { *err = g_strdup_printf("photo %d is not in this reset", imgid); return FALSE; }
  // A failed write here must not leave the history already deleted. Inspect
  // the real row before changing anything; the check takes no additional lock.
  gchar *invalid = library_invalid_metadata_error(imgid);
  if(invalid)
  {
    *err = invalid;
    return FALSE;
  }
  _hold_open(imgid);
  JsonObject *before = library_preset_metadata(imgid);
  if(image)
  {
    g_clear_pointer(&image->reset, json_object_unref);
    image->reset = json_object_ref(req);
    if(drop && dt_is_valid_imgid(image->before)) library_harmony_copy(imgid, image->before);
  }
  dt_history_delete_on_image_ext(imgid, FALSE, TRUE);
  dt_tag_detach_by_string("darktable|changed", imgid, FALSE, FALSE);
  const gboolean failed = library_write_reset_sidecar(imgid, req, image ? &image->sidecar : NULL);
  dt_mipmap_cache_remove(imgid);
  JsonObject *after = library_preset_metadata(imgid);
  JsonObject *patch = _paste_metadata_patch(before, after, after);
  json_object_unref(before);
  json_object_unref(after);
  if(failed)
  {
    json_object_unref(patch);
    *err = g_strdup(library_sidecar_error());
    return FALSE;
  }
  engine_add_bool(b, "edited", dt_image_altered(imgid));
  if(json_object_get_size(patch) > 0)
  {
    engine_add_bool(b, "metadata_changed", TRUE);
    _metadata_reply(b, patch);
  }
  json_object_unref(patch);
  library_keywords_json(b, imgid);
  if(drop)
  {
    char xmp[PATH_MAX] = { 0 };
    gboolean from_cache = FALSE;
    dt_image_full_path(imgid, xmp, sizeof(xmp), &from_cache);
    dt_image_path_append_version(imgid, xmp, sizeof(xmp));
    g_strlcat(xmp, ".xmp", sizeof(xmp));
    engine_add_bool(b, "sidecar_kept", g_file_test(xmp, G_FILE_TEST_EXISTS));
  }
  return TRUE;
}

// the History panel's snapshots: hidden rows like paste undo's, kept until
// deleted, their photo leaves the library or the engine quits. the client
// holds their names; nothing of them is written to the sidecar. main loop only
#define _SNAPSHOTS_PER_PHOTO 10
typedef struct snapshot_t
{
  guint id;
  dt_imgid_t imgid, snap;
  dt_history_hash_values_t hash;
} snapshot_t;
static GPtrArray *_snapshots = NULL;
static guint _snapshot_serial = 0;

static void _snapshot_free(gpointer data)
{
  snapshot_t *s = data;
  library_snapshot_remove(s->snap);
  dt_history_hash_free(&s->hash);
  g_free(s);
}

void session_snapshots_forget(const dt_imgid_t imgid)
{
  for(guint k = _snapshots ? _snapshots->len : 0; k > 0; k--)
    if(((snapshot_t *)g_ptr_array_index(_snapshots, k - 1))->imgid == imgid)
      g_ptr_array_remove_index(_snapshots, k - 1);
}

void session_snapshots_clear(void)
{
  g_clear_pointer(&_snapshots, g_ptr_array_unref);
}

// whether `path` is a snapshot's raster data, which is named like a
// version's but must not travel with the photo's sidecars
gboolean session_snapshot_data(const char *path)
{
  for(guint k = 0; _snapshots && k < _snapshots->len; k++)
  {
    const snapshot_t *s = g_ptr_array_index(_snapshots, k);
    char data[PATH_MAX] = { 0 };
    dt_dtdata_path(s->snap, data, sizeof(data));
    if(!g_strcmp0(path, data)) return TRUE;
  }
  return FALSE;
}

static gboolean _snapshot_take(const dt_imgid_t imgid, JsonBuilder *b, char **err)
{
  if(!_s.open || _s.imgid != imgid) { *err = g_strdup("the photo is not open"); return FALSE; }
  guint n = 0;
  for(guint k = 0; k < _snapshots->len; k++)
    n += ((snapshot_t *)g_ptr_array_index(_snapshots, k))->imgid == imgid;
  if(n >= _SNAPSHOTS_PER_PHOTO)
  {
    *err = g_strdup_printf("a photo keeps at most %d snapshots", _SNAPSHOTS_PER_PHOTO);
    return FALSE;
  }
  if(_s.unsaved && !_s.before && !_s.baseline && !session_save(err)) return FALSE;
  const dt_imgid_t snap = _paste_snapshot(imgid);
  if(!dt_is_valid_imgid(snap)) { *err = g_strdup("could not take the snapshot"); return FALSE; }
  snapshot_t *s = g_new0(snapshot_t, 1);
  s->id = ++_snapshot_serial;
  s->imgid = imgid;
  s->snap = snap;
  dt_history_hash_read(imgid, &s->hash);
  // darktable thumbnails an unedited photo with its embedded camera preview,
  // but a snapshot is compared with the editor's render. a current hash that
  // matches no other makes the hidden row read as edited, so it is rendered.
  // the photo keeps its own hash, which a restore puts back
  dt_history_hash_values_t marked = { .current = (guint8 *)g_strdup("snapshot"), .current_len = 8 };
  dt_history_hash_write(snap, &marked);
  g_ptr_array_add(_snapshots, s);
  engine_add_int(b, "id", s->id);
  engine_add_int(b, "snap", snap);
  return TRUE;
}

static gboolean _snapshot_restore(const snapshot_t *s, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = s->imgid;
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  if(!g_file_test(path, G_FILE_TEST_IS_REGULAR))
  { *err = g_strdup_printf("photo %d is missing", imgid); return FALSE; }
  if(_s.open && _s.imgid == imgid)
  {
    if(_s.unsaved && !_s.before && !_s.baseline && !session_save(err)) return FALSE;
    session_close_session();
  }
  _hold_open(imgid);
  if(!_paste_put_edit(s->snap, imgid, &s->hash, !s->hash.current_len))
  { *err = g_strdup("could not restore history"); return FALSE; }
  const gboolean failed = library_write_sidecar(imgid);
  dt_mipmap_cache_remove(imgid);
  if(failed) { *err = g_strdup(library_sidecar_error()); return FALSE; }
  engine_add_int(b, "imgid", imgid);
  engine_add_bool(b, "edited", dt_image_altered(imgid));
  return TRUE;
}

gboolean session_snapshot(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *action = json_object_get_string_member_with_default(req, "action", "");
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  if(!_snapshots) _snapshots = g_ptr_array_new_with_free_func(_snapshot_free);
  if(!g_strcmp0(action, "list"))
  {
    json_builder_set_member_name(b, "snapshots");
    json_builder_begin_array(b);
    for(guint k = 0; k < _snapshots->len; k++)
    {
      const snapshot_t *s = g_ptr_array_index(_snapshots, k);
      if(s->imgid != imgid) continue;
      json_builder_begin_object(b);
      engine_add_int(b, "id", s->id);
      engine_add_int(b, "snap", s->snap);
      json_builder_end_object(b);
    }
    json_builder_end_array(b);
    return TRUE;
  }
  const gboolean take = !g_strcmp0(action, "take");
  const gboolean restore = !g_strcmp0(action, "restore");
  if(!take && !restore && g_strcmp0(action, "delete")) { *err = g_strdup("unknown snapshot action"); return FALSE; }
  // taking and restoring copy raster data beside the photo, as paste undo does
  if((take || restore) && !_paste_undoable()) { *err = g_strdup("snapshots are off in this engine"); return FALSE; }
  if(take) return _snapshot_take(imgid, b, err);
  const guint id = json_object_get_int_member_with_default(req, "id", 0);
  for(guint k = 0; k < _snapshots->len; k++)
  {
    const snapshot_t *s = g_ptr_array_index(_snapshots, k);
    if(s->id != id) continue;
    if(restore) return _snapshot_restore(s, b, err);
    g_ptr_array_remove_index(_snapshots, k);
    return TRUE;
  }
  *err = g_strdup("the snapshot is no longer available");
  return FALSE;
}

// on the way out, the edits the client's own save has not reached yet
void session_save_pending(void)
{
  if(!_s.open || !_s.unsaved || _s.before || _s.baseline) return;
  char *err = NULL;
  if(!session_save(&err)) fprintf(stderr, "[engine] save on quit: %s\n", err);
  g_free(err);
}
