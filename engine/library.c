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

// the library: folders, import, thumbnails, prefetch, metadata, keywords, capture times, copies and sidecars

#include "engine.h"
#include "common/colorspaces.h"
#include "common/exif.h"
#include "develop/lightroom.h"
#include "develop/imageop_math.h"
#include "imageio/imageio_jpeg.h"

// photos likely opened next, their raws decoded ahead on threads of their
// own, a few at once: a raw's decode mostly keeps to one core. darktable's
// job threads would do it (DT_MIPMAP_PREFETCH), but without its GUI
// darktable starts none (control.c, dt_control_init). a new list replaces
// the photos still waiting, not those being decoded. `open` of one of them
// then finds the decoded raw in the mipmap cache, or waits on the decode
// under way. the cache keeps dt_worker_threads() + 1 full raws, 5 or 8
// (mipmap_cache.c, dt_mipmap_cache_init), so a longer list would push out
// the open photo's neighbors it decoded first: main.c cuts it to fit
//
// a decode starts only while memory is not short and no export, merge or
// print runs: the task is dropped otherwise, with the list, since the page
// sends a new one on its next step. dropping never blocks a shutdown, as
// waiting on an export would in library_prefetch_wait
// a photo's file as the engine last saw it. darktable keys its image and
// mipmap caches by image id and never looks at the file again, so a photo
// saved over by another program opened and thumbnailed from the old pixels
// until a restart
typedef struct _stamp_t
{
  gint64 size, mtime_ns;
  guint64 inode;
  // the cached pixels may be older than the file, from when an eviction
  // starts until one succeeds: every check tries again meanwhile
  gboolean stale;
  // the file changed: its EXIF is read again once the old pixels are gone
  gboolean exif_due;
  // eviction attempts, so a late success cannot clear a newer one's failure
  guint gen;
} _stamp_t;
static GMutex _stamp_lock;      // rank 9 (probe), taken alone
static GHashTable *_stamps = NULL;

// drop one level of a photo's pixels unless a reader holds it: TRUE when
// it is gone. dt_mipmap_cache_remove() covers only the 8-bit levels, and
// skips one in use without saying so. the key is mipmap_cache.c's
// _get_key(). never waits: a reader (the open photo, an export) keeps it,
// and the next check tries again. the disk backend is off (main.c), so an
// 8-bit level needs no file removed
static gboolean _evict(const dt_imgid_t imgid, const dt_mipmap_size_t mip)
{
  dt_mipmap_cache_t *c = darktable.mipmap_cache;
  dt_cache_t *cache = mip == DT_MIPMAP_FULL ? &c->mip_full.cache
                      : mip == DT_MIPMAP_F  ? &c->mip_f.cache
                                            : &c->mip_thumbs.cache;
  return dt_cache_try_remove(cache, ((uint32_t)mip << 28) | ((imgid - 1) & 0xfffffff));
}

static gboolean _float_cached(const dt_imgid_t imgid)
{
  dt_mipmap_cache_t *c = darktable.mipmap_cache;
  const uint32_t id = (imgid - 1) & 0xfffffff;
  return dt_cache_contains(&c->mip_full.cache, ((uint32_t)DT_MIPMAP_FULL << 28) | id)
         || dt_cache_contains(&c->mip_f.cache, ((uint32_t)DT_MIPMAP_F << 28) | id);
}

// the file's stamp now; FALSE when it cannot be looked at
static gboolean _stamp_now(const char *path, _stamp_t *now)
{
  GStatBuf st;
  if(!*path || g_stat(path, &st)) return FALSE;
  *now = (_stamp_t){ .size = st.st_size, .mtime_ns = (gint64)st.st_mtime * G_GINT64_CONSTANT(1000000000) };
  // an editor that saves by replacing the file gives it a new inode, which
  // tells a save within the same mtime tick apart; Windows has neither
  // (seconds only there)
#if defined(__APPLE__)
  now->mtime_ns += st.st_mtimespec.tv_nsec;
#elif !defined(_WIN32)
  now->mtime_ns += st.st_mtim.tv_nsec;
#endif
#ifndef _WIN32
  now->inode = st.st_ino;
#endif
  return TRUE;
}

// the file as an import of it found it: its EXIF was read then, so a later
// change is told apart from the first sight
static void _stamp_record(const dt_imgid_t imgid, const _stamp_t *at)
{
  eng_lock(&_stamp_lock, ENG_LOCK_PROBE);
  if(!_stamps) _stamps = g_hash_table_new_full(NULL, NULL, NULL, g_free);
  if(!g_hash_table_contains(_stamps, GINT_TO_POINTER(imgid)))
  {
    _stamp_t *seen = g_new(_stamp_t, 1);
    *seen = *at;
    g_hash_table_insert(_stamps, GINT_TO_POINTER(imgid), seen);
  }
  eng_unlock(&_stamp_lock, ENG_LOCK_PROBE);
}

// never checked, or its pixels may be old: a thumbnail in memory is not
// served without a look at the file
static gboolean _stamp_unsure(const dt_imgid_t imgid)
{
  eng_lock(&_stamp_lock, ENG_LOCK_PROBE);
  const _stamp_t *seen = _stamps ? g_hash_table_lookup(_stamps, GINT_TO_POINTER(imgid)) : NULL;
  const gboolean unsure = !seen || seen->stale;
  eng_unlock(&_stamp_lock, ENG_LOCK_PROBE);
  return unsure;
}

// called where the file is about to be read anyway, never where its drive
// may not answer. FALSE while the cached pixels may still be the old ones
gboolean library_refresh_changed(const dt_imgid_t imgid)
{
  if(!dt_is_valid_imgid(imgid) || !darktable.mipmap_cache) return TRUE;
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  _stamp_t now;
  if(!_stamp_now(path, &now)) return TRUE;

  eng_lock(&_stamp_lock, ENG_LOCK_PROBE);
  if(!_stamps) _stamps = g_hash_table_new_full(NULL, NULL, NULL, g_free);
  _stamp_t *seen = g_hash_table_lookup(_stamps, GINT_TO_POINTER(imgid));
  // nothing recorded: pixels may be cached by a path that does not check
  // (an import records the stamp it read the EXIF at), so they are dropped
  const gboolean known = seen != NULL;
  const gboolean same_time = known && seen->size == now.size && seen->mtime_ns == now.mtime_ns;
  const gboolean changed = known && (!same_time || seen->inode != now.inode);
  if(!seen) g_hash_table_insert(_stamps, GINT_TO_POINTER(imgid), seen = g_new0(_stamp_t, 1));
  seen->size = now.size;
  seen->mtime_ns = now.mtime_ns;
  seen->inode = now.inode;
  if(changed) seen->exif_due = TRUE;
  const gboolean evict = !known || changed || seen->stale;
  // stale from here, so a check that runs meanwhile does not take the old
  // pixels for current ones
  if(evict) seen->stale = TRUE;
  const guint gen = evict ? ++seen->gen : 0;
  const gboolean exif = seen->exif_due;
  eng_unlock(&_stamp_lock, ENG_LOCK_PROBE);
  if(!evict) return TRUE;

  // an inode alone can change on some network shares (CIFS, FUSE) without a save
  if(changed)
    fprintf(stderr, "[engine] %s changed on disk%s, reloading it\n", path, same_time ? " (its inode only)" : "");
  // while the full pixels are in use, the thumbnail levels stay: rebuilt
  // now, they would come from the old ones
  const gboolean floats = _evict(imgid, DT_MIPMAP_FULL) && _evict(imgid, DT_MIPMAP_F);
  gboolean gone = floats;
  if(floats)
  {
    if(exif)
    {
      // as darktable's refresh EXIF (control_jobs.c, _control_refresh_exif_run),
      // keeping the photo's own metadata; the sidecar is the engine's to write.
      // the sizes the pipe found are for the old file: 0 has them found
      // again. the entry's lock is held across the read, as upstream does
      dt_image_t *img = dt_image_cache_get(imgid, 'w');
      if(img)
      {
        img->job_flags |= DT_IMAGE_JOB_NO_METADATA;
        dt_exif_read(img, path);
        img->final_width = img->final_height = img->p_width = img->p_height = 0;
        dt_image_cache_write_release_info(img, DT_IMAGE_CACHE_RELAXED, "library_refresh_changed");
      }
      // a decode started before the EXIF went in (another check, a
      // prefetch) writes back the image fields it copied (mipmap_cache.c),
      // the old ones: the next check does it all again
      if(_float_cached(imgid)) gone = FALSE;
    }
    // after the EXIF, so a thumbnail built meanwhile is dropped too
    for(dt_mipmap_size_t k = DT_MIPMAP_0; k <= DT_MIPMAP_LDR_MAX; k++)
      if(!_evict(imgid, k)) gone = FALSE;
#ifdef HAVE_AI
    ai_forget_image(imgid);
#endif
  }
  else if(changed)
    fprintf(stderr, "[engine] %s: its old pixels are in use (open or exporting), kept until they are free\n", path);

  eng_lock(&_stamp_lock, ENG_LOCK_PROBE);
  seen = g_hash_table_lookup(_stamps, GINT_TO_POINTER(imgid));
  if(seen && gone && seen->gen == gen)
  {
    seen->stale = FALSE;
    seen->exif_due = FALSE;
  }
  const gboolean current = !seen || !seen->stale;
  eng_unlock(&_stamp_lock, ENG_LOCK_PROBE);
  return current;
}

#define _PREFETCH_THREADS 3
static GThreadPool *_prefetch_pool = NULL;

static GMutex _prefetch_lock;
static GArray *_prefetch_queue = NULL;
// the whole list last asked for, which library_pixels_release leaves decoded
static GArray *_prefetch_keep = NULL;

// one task per photo queued: each decodes the next one still waiting, so a
// task left over from a list since replaced finds the new one, or nothing
static void _prefetch_run(gpointer data, gpointer user_data)
{
  engine_background_priority();
  engine_background_yield();
  eng_lock(&_prefetch_lock, ENG_LOCK_POOL);
  // engine_memory_pressure is safe here: it keeps no state of its own on Linux
  // (a local FILE), and reads an atomic on macOS and a kernel handle on
  // Windows
  if(g_atomic_int_get(&export_jobs) > 0 || engine_memory_pressure()) g_array_set_size(_prefetch_queue, 0);
  if(!_prefetch_queue->len)
  {
    eng_unlock(&_prefetch_lock, ENG_LOCK_POOL);
    return;
  }
  const dt_imgid_t imgid = g_array_index(_prefetch_queue, dt_imgid_t, 0);
  g_array_remove_index(_prefetch_queue, 0);
  eng_unlock(&_prefetch_lock, ENG_LOCK_POOL);
  library_refresh_changed(imgid);
  dt_mipmap_buffer_t buf;
  dt_mipmap_cache_get(&buf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  dt_mipmap_cache_release(&buf);
}

void library_prefetch(const dt_imgid_t *imgids, const guint n)
{
  if(!_prefetch_pool)
  {
    _prefetch_queue = g_array_new(FALSE, FALSE, sizeof(dt_imgid_t));
    _prefetch_keep = g_array_new(FALSE, FALSE, sizeof(dt_imgid_t));
    _prefetch_pool = g_thread_pool_new(_prefetch_run, NULL, _PREFETCH_THREADS, TRUE, NULL);
  }
  eng_lock(&_prefetch_lock, ENG_LOCK_POOL);
  g_array_set_size(_prefetch_queue, 0);
  for(guint k = 0; k < n; k++)
    if(dt_is_valid_imgid(imgids[k]) && imgids[k] != _s.imgid) g_array_append_val(_prefetch_queue, imgids[k]);
  const guint queued = _prefetch_queue->len;
  g_array_set_size(_prefetch_keep, 0);
  if(queued) g_array_append_vals(_prefetch_keep, _prefetch_queue->data, queued);
  eng_unlock(&_prefetch_lock, ENG_LOCK_POOL);
  // the pool takes no NULL task
  for(guint k = 0; k < queued; k++) g_thread_pool_push(_prefetch_pool, GINT_TO_POINTER(1), NULL);
}

// the photos in one of darktable's caches of decoded pixels, but for those in
// use and the `keep` ones. `last` is the key used last when this last looked.
// how many went
static int _pixels_release(dt_cache_t *cache, const GArray *keep, const gboolean pressure, uint32_t *last)
{
  uint32_t keys[64];
  int n = 0, gone = 0;
  dt_pthread_mutex_lock(&cache->lock);
  const GList *end = g_list_last(cache->lru);
  const uint32_t newest = end ? ((const dt_cache_entry_t *)end->data)->key : 0;
  for(const GList *l = cache->lru; l && n < (int)G_N_ELEMENTS(keys); l = g_list_next(l))
    keys[n++] = ((const dt_cache_entry_t *)l->data)->key;
  dt_pthread_mutex_unlock(&cache->lock);
  // decoded since the last look: thumbnails or an analysis are likely at work,
  // and a photo they read twice would be decoded twice
  const gboolean settled = newest == *last;
  *last = newest;
  if(!settled && !pressure) return 0;
  for(int k = 0; k < n; k++)
  {
    const dt_imgid_t imgid = (keys[k] & 0xfffffff) + 1;
    gboolean kept = FALSE;
    for(guint i = 0; keep && i < keep->len && !kept; i++) kept = g_array_index(keep, dt_imgid_t, i) == imgid;
    if(!kept && dt_cache_try_remove(cache, keys[k])) gone++;
  }
  return gone;
}

// darktable keeps a photo's decoded pixels until a number of others have been
// decoded, whatever their size: 16 bytes a pixel for one that is not a raw.
// called on the main loop, between requests once they have paused, or under
// memory pressure: the photos nobody reads go. the open one stays (_s.buf is a
// reader), and while one is open so do those decoded ahead, but for pressure
void library_pixels_release(const gboolean pressure)
{
  static uint32_t last[2] = { 0, 0 };
  if(!darktable.mipmap_cache || (!pressure && g_atomic_int_get(&export_jobs) > 0)) return;
  GArray *keep = NULL;
  if(_s.open && !pressure && _prefetch_pool)
  {
    eng_lock(&_prefetch_lock, ENG_LOCK_POOL);
    keep = g_array_new(FALSE, FALSE, sizeof(dt_imgid_t));
    if(_prefetch_keep->len) g_array_append_vals(keep, _prefetch_keep->data, _prefetch_keep->len);
    eng_unlock(&_prefetch_lock, ENG_LOCK_POOL);
  }
  const int gone = _pixels_release(&darktable.mipmap_cache->mip_full.cache, keep, pressure, &last[0])
                   + _pixels_release(&darktable.mipmap_cache->mip_f.cache, keep, pressure, &last[1]);
  if(keep) g_array_unref(keep);
  if(!gone) return;
  engine_trim_memory();
  fprintf(stderr, "[engine] freed the decoded pixels of photos not in use (%d)\n", gone);
}

// before darktable's caches go: the photos waiting are dropped, and the
// decodes under way finished
void library_prefetch_wait(void)
{
  if(!_prefetch_pool) return;
  eng_lock(&_prefetch_lock, ENG_LOCK_POOL);
  g_array_set_size(_prefetch_queue, 0);
  eng_unlock(&_prefetch_lock, ENG_LOCK_POOL);
  g_thread_pool_free(_prefetch_pool, TRUE, TRUE);
  _prefetch_pool = NULL;
}

// Why this thread's last sidecar write failed, for session_save's reply.
// Writers also run on denoise/export pools: a shared pointer could be freed by
// another thread while its error is being copied. GPrivate destroys the old
// value on replacement and when this thread exits, without adding a lock.
static GPrivate _sidecar_error = G_PRIVATE_INIT(g_free);

void library_sidecar_error_clear(void)
{
  g_private_replace(&_sidecar_error, NULL);
}

const char *library_sidecar_error(void)
{
  const char *error = g_private_get(&_sidecar_error);
  return error ? error : "could not write the XMP sidecar";
}

static gboolean _sidecar_failed(const char *filename, const char *what, const int code)
{
  gchar *name = g_path_get_basename(filename);
  gchar *message = code ? g_strdup_printf("could not save the edit to %s: %s (%s)", name, what, g_strerror(code))
                        : g_strdup_printf("could not save the edit to %s: %s", name, what);
  g_private_replace(&_sidecar_error, message);
  g_free(name);
  dt_print(DT_DEBUG_ALWAYS, "[engine] %s", message);
  return TRUE;
}

// Name the real row's invalid UTF-8 fields without changing it. This runs only
// after the writer returned, or before a reset, so it takes no Exiv2/metadata
// lock and holds none across file work. Control characters are valid UTF-8 and
// are not a reason to block a write the engine can otherwise complete.
gchar *library_invalid_metadata_error(const dt_imgid_t imgid)
{
  GString *fields = NULL;
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT key, value FROM main.meta_data WHERE id = ?1 ORDER BY key",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    const int key = sqlite3_column_int(stmt, 0);
    const char *value = sqlite3_column_blob(stmt, 1);
    const int length = sqlite3_column_bytes(stmt, 1);
    if(!value || g_utf8_validate(value, length, NULL)) continue;
    if(!fields) fields = g_string_new(NULL);
    if(fields->len) g_string_append(fields, ", ");
    const char *field = NULL;
    for(size_t k = 0; k < G_N_ELEMENTS(library_meta_keys); k++)
      if(dt_metadata_get_keyid(library_meta_keys[k][1]) == key)
      {
        field = library_meta_keys[k][0];
        break;
      }
    if(field) g_string_append_printf(fields, "metadata.%s", field);
    else g_string_append_printf(fields, "key.%d", key);
  }
  sqlite3_finalize(stmt);
  if(!fields) return NULL;
  gchar *message = g_strdup_printf("unreadable metadata fields: %s", fields->str);
  g_string_free(fields, TRUE);
  return message;
}

// darktable's writer (exif.cc, dt_exif_xmp_write) empties the sidecar, then
// writes the new one without checking the writes: a full disk, or the engine
// killed in between, leaves an empty or cut XMP, the edit lost, and a full
// disk is even reported as saved. so the new sidecar is made in a copy beside
// it, checked whole, flushed, and renamed over the old one, as dtdata.c
// replaces its file: until then the old sidecar is untouched. TRUE on failure
static gboolean _write_xmp_whole(const dt_imgid_t imgid, const char *filename, const gboolean location_changed)
{
  // one fixed name, so a copy left by a killed engine is reused, not piled up
  // in the sidecar's folder, for the rename, but not named after it: a photo
  // whose name is near NAME_MAX has no room for a longer suffix. a hash of
  // the sidecar's name keeps it fixed and short
  gchar *dir = g_path_get_dirname(filename);
  gchar *tmpname = g_strdup_printf(".immage-%08x.tmp", g_str_hash(filename));
  gchar *tmp = g_build_filename(dir, tmpname, NULL);
  g_free(tmpname);
  g_free(dir);
  gchar *old = NULL, *now = NULL;
  gsize old_len = 0, now_len = 0;
  GError *error = NULL;
  gboolean failed = TRUE;
  GStatBuf st;
  const gboolean existed = g_stat(filename, &st) == 0;
  // the old sidecar is the copy's start: darktable keeps the keys it does not
  // know (_remove_known_keys) and skips a write that changes nothing
  if(existed && !g_file_get_contents(filename, &old, &old_len, &error))
  {
    _sidecar_failed(filename, error->message, 0);
    goto done;
  }
  g_unlink(tmp);
  if(existed)
  {
    FILE *f = g_fopen(tmp, "wb");
    if(!f)
    {
      _sidecar_failed(filename, "could not make a copy beside it", errno);
      goto done;
    }
    const gboolean wrote = fwrite(old, 1, old_len, f) == old_len;
    const int code = errno;
    if(fclose(f) != 0 || !wrote)
    {
      _sidecar_failed(filename, "could not make a copy beside it", wrote ? errno : code);
      goto done;
    }
  }
  if(dt_exif_xmp_write(imgid, tmp, FALSE))
  {
    const int code = errno;
    gchar *invalid = library_invalid_metadata_error(imgid);
    if(invalid)
    {
      // errno is often left over from removing the unused temporary name;
      // Exiv2 reports the encoding failure in its own log, not through errno.
      gchar *what = g_strdup_printf("darktable could not write it; %s", invalid);
      _sidecar_failed(filename, what, 0);
      g_free(what);
      g_free(invalid);
    }
    else _sidecar_failed(filename, "darktable could not write it", code);
    goto done;
  }
  if(location_changed && !location_sidecar_mark(tmp))
  {
    _sidecar_failed(filename, "could not mark its location", 0);
    goto done;
  }
  // a write cut short loses the packet's end
  if(!g_file_get_contents(tmp, &now, &now_len, NULL) || !g_strstr_len(now, now_len, "</x:xmpmeta>"))
  {
    _sidecar_failed(filename, "the new sidecar came out incomplete (is the disk full?)", 0);
    goto done;
  }
  if(existed && now_len == old_len && !memcmp(now, old, now_len))
  {
    // unchanged: the old file stays as it is, its time too, as darktable leaves it
    failed = FALSE;
    goto done;
  }
  {
    // on to the disk before it takes the old one's place, or a power cut
    // after the rename can leave an empty file under the sidecar's name
    const int fd = g_open(tmp, O_RDWR, 0);
    // fsync/_commit, not g_fsync: darktable caps GLib at 2.56
    // (src/CMakeLists.txt) and g_fsync needs 2.64, an error on Windows
#ifdef _WIN32
    const gboolean synced = fd >= 0 && _commit(fd) == 0;
#else
    const gboolean synced = fd >= 0 && fsync(fd) == 0;
#endif
    const int code = errno;
    if(fd >= 0) close(fd);
    if(!synced)
    {
      _sidecar_failed(filename, "could not write it to the disk", code);
      goto done;
    }
  }
  if(existed) g_chmod(tmp, st.st_mode & 07777);
  if(g_rename(tmp, filename) != 0)
  {
    _sidecar_failed(filename, "could not replace the old sidecar", errno);
    goto done;
  }
  failed = FALSE;
done:
  if(failed || g_file_test(tmp, G_FILE_TEST_EXISTS)) g_unlink(tmp);
  g_clear_error(&error);
  g_free(old);
  g_free(now);
  g_free(tmp);
  return failed;
}

// darktable writes sidecars as a side effect of importing, loading a
// develop and exporting, which would leave an .xmp beside every image
// merely looked at, so its setting stays "never" (main()). the engine
// writes one only where it means to, with this: darktable's
// dt_image_write_sidecar_file() without its check of that setting, which
// would skip the write and still report success. a global switch flipped
// around each job can't be used, as the thumbnail threads run beside the
// main loop. TRUE means it failed, as darktable's
gboolean library_no_sidecars = FALSE;

// the sidecars this engine wrote whole, by photo, as they were then with the
// .dtdata beside them: the files' sizes and times, and the .xmp's path. only
// such a photo's .dtdata is swept (library_dtdata_sweep). `_written_lock` is a
// leaf, held over no file work
static GMutex _written_lock;
static gboolean _any_history(const dt_imgid_t imgid);
static GHashTable *_written = NULL;

static gchar *_file_stamp(const dt_imgid_t imgid, const char *path)
{
  GStatBuf st, data = { 0 };
  if(g_stat(path, &st)) return NULL;
  char dtdata[PATH_MAX] = { 0 };
  dt_dtdata_path(imgid, dtdata, sizeof(dtdata));
  if(!dtdata[0] || g_stat(dtdata, &data)) memset(&data, 0, sizeof(data));
  return g_strdup_printf("%" G_GINT64_FORMAT ",%" G_GINT64_FORMAT ",%" G_GINT64_FORMAT ",%" G_GINT64_FORMAT " %s",
                         (gint64)st.st_size, (gint64)st.st_mtime, (gint64)data.st_size, (gint64)data.st_mtime, path);
}

// `path` NULL: the photo's sidecar no longer says what the library does
static void _written_set(const dt_imgid_t imgid, const char *path)
{
  gchar *stamp = path ? _file_stamp(imgid, path) : NULL;
  g_mutex_lock(&_written_lock);
  if(!_written) _written = g_hash_table_new_full(NULL, NULL, NULL, g_free);
  if(stamp) g_hash_table_replace(_written, GINT_TO_POINTER(imgid), stamp);
  else g_hash_table_remove(_written, GINT_TO_POINTER(imgid));
  g_mutex_unlock(&_written_lock);
}

void library_sidecar_behind(const dt_imgid_t imgid)
{
  _written_set(imgid, NULL);
}

static gboolean _write_sidecar_location(const dt_imgid_t imgid, const gboolean location_changed,
                                        const gboolean force)
{
  // Callers propagate this after an early return too; never let a previous
  // photo's failure become the error for this attempt.
  library_sidecar_error_clear();
  if(library_no_sidecars && !force) return FALSE;
  if(!dt_is_valid_imgid(imgid)) return TRUE;
  library_sidecar_behind(imgid);
  char filename[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, filename, sizeof(filename), &from_cache);
  if(!g_file_test(filename, G_FILE_TEST_EXISTS))
  {
    from_cache = TRUE;
    dt_image_full_path(imgid, filename, sizeof(filename), &from_cache);
    if(!from_cache) return TRUE;
  }
  dt_image_path_append_version(imgid, filename, sizeof(filename));
  g_strlcat(filename, ".xmp", sizeof(filename));
  if(_write_xmp_whole(imgid, filename, location_changed)) return TRUE;
  _written_set(imgid, filename);
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "UPDATE main.images SET write_timestamp = STRFTIME('%s', 'now') WHERE id = ?1",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);
  return FALSE;
}

gboolean library_write_sidecar(const dt_imgid_t imgid)
{
  return _write_sidecar_location(imgid, FALSE, FALSE);
}

// for this one write, although the engine runs without sidecars (session_save_ex)
gboolean library_write_sidecar_forced(const dt_imgid_t imgid, const gboolean force)
{
  return _write_sidecar_location(imgid, FALSE, force);
}

// whether any blob the statement gives, in any column, holds `name`: params
// and mask points are stored as they are in memory, so an entry a module of
// any version refers to is found by its name, which is a hash
static gboolean _blobs_name(const char *query, const dt_imgid_t imgid, const char *name)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db), query, -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  const size_t len = strlen(name);
  gboolean found = FALSE;
  while(!found && sqlite3_step(stmt) == SQLITE_ROW)
    for(int c = 0; !found && c < sqlite3_column_count(stmt); c++)
    {
      const char *blob = sqlite3_column_blob(stmt, c);
      const int size = sqlite3_column_bytes(stmt, c);
      for(int k = 0; blob && !found && k + (int)len <= size; k++) found = !memcmp(blob + k, name, len);
    }
  sqlite3_finalize(stmt);
  return found;
}

// the entries of a photo's .dtdata its saved edit does not name go: masks and
// removals that were replaced. darktable's dt_dtdata_sweep does nothing under
// Immage's "never" (main.c), which there says that the sidecar may be older
// than the library. so this asks for a photo that is not open, whose undo
// steps are gone, and whose sidecar and .dtdata are as this engine left them.
// on the AI thread (ai.c, ai_sweep). session_dtdata_lock keeps out whatever
// else writes entries: a mask or removal, a save's compress, a paste
void library_dtdata_sweep(const dt_imgid_t imgid)
{
  if(library_no_sidecars) return;
  char data[PATH_MAX] = { 0 };
  dt_dtdata_path(imgid, data, sizeof(data));
  if(!data[0] || drives_path_held(data)) return;
  g_mutex_lock(&_written_lock);
  gchar *stamp = g_strdup(_written ? g_hash_table_lookup(_written, GINT_TO_POINTER(imgid)) : NULL);
  g_mutex_unlock(&_written_lock);
  if(!stamp) return;

  eng_lock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  // a render of the photo rewrites its history rows (develop.c,
  // dt_dev_read_history_ext) under this, and they are not all there meanwhile
  dt_lock_image(imgid);
  gchar *now = _file_stamp(imgid, strchr(stamp, ' ') + 1);
  // opened again since, an edit made there may name what the library does not yet
  if(!g_strcmp0(stamp, now) && !session_is_open(imgid) && _any_history(imgid))
  {
    GList *keep = NULL;
    GList *entries = dt_dtdata_file_list_entries(data);
    for(GList *l = entries; l; l = g_list_next(l))
      if(_blobs_name("SELECT op_params, blendop_params FROM main.history WHERE imgid = ?1", imgid, l->data)
         || _blobs_name("SELECT points FROM main.masks_history WHERE imgid = ?1", imgid, l->data)
         || _blobs_name("SELECT op_params, blendop_params FROM memory.snapshot_history WHERE imgid = ?1", imgid, l->data)
         || _blobs_name("SELECT points FROM memory.snapshot_masks_history WHERE imgid = ?1", imgid, l->data))
        keep = g_list_prepend(keep, l->data);
    // the kinds Immage writes; another program's stay
    if(entries && g_list_length(keep) < g_list_length(entries))
      dt_dtdata_file_sweep(data, keep, 1u << DT_DTDATA_KIND_MASK | 1u << DT_DTDATA_KIND_PATCH);
    g_list_free(keep);
    g_list_free_full(entries, g_free);
  }
  dt_unlock_image(imgid);
  eng_unlock(&session_dtdata_lock, ENG_LOCK_DTDATA);
  g_free(now);
  g_free(stamp);
}

static GMutex _import_lock;

// photos whose edit library_xmp_read() gave: importing one again, as opening
// does, would read its own sidecar back over it. _import_lock guards it
static GHashTable *_given_edits = NULL;

static gboolean _any_history(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT 1 FROM main.history WHERE imgid = ?1 LIMIT 1", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  const gboolean any = sqlite3_step(stmt) == SQLITE_ROW;
  sqlite3_finalize(stmt);
  return any;
}

// another sidecar's edit in place of the photo's own, in the library only.
// the rating, keywords and other metadata stay the photo's own
gboolean library_xmp_read(const dt_imgid_t imgid, const char *path, char **err)
{
  if(!path || !dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
  {
    *err = g_strdup("xmp_read needs an image and a sidecar");
    return FALSE;
  }
  if(!g_file_test(path, G_FILE_TEST_IS_REGULAR))
  {
    *err = g_strdup_printf("there is no file '%s'", path);
    return FALSE;
  }
  // its history would be written over the one read here
  if(_s.open && _s.imgid == imgid) session_close_session();
  dt_image_t *image = dt_image_cache_get(imgid, 'w');
  // the photo's own sidecar has another edit from here on
  library_sidecar_behind(imgid);
  const gboolean failed = !image || dt_exif_xmp_read(image, path, TRUE);
  if(image) dt_image_cache_write_release(image, DT_IMAGE_CACHE_RELAXED);
  if(failed || !_any_history(imgid))
  {
    *err = g_strdup_printf(failed ? "could not read the sidecar '%s'" : "there is no edit in '%s'", path);
    return FALSE;
  }
  eng_lock(&_import_lock, ENG_LOCK_IMPORT);
  if(!_given_edits) _given_edits = g_hash_table_new(NULL, NULL);
  g_hash_table_add(_given_edits, GINT_TO_POINTER(imgid));
  eng_unlock(&_import_lock, ENG_LOCK_IMPORT);
  return TRUE;
}

// an export's copy of a photo's edit as it was when the export was asked
// for (_hold_snapshot): a darktable duplicate, at a version from this one
// up, which the listings leave out (library_image_versions)
#define _SNAPSHOT_VERSION 1000000

static dt_imgid_t _real_version(const dt_imgid_t imgid);

// the main loop, the import thread (library_import_run) and the denoise thread
// (ai_denoise_run) all import. a film roll and an image are each looked up,
// then inserted when missing, so two imports into one folder at once could
// make two of either (_import_lock, declared above)

// "stem_01.ext.xmp" or ".dtdata" is also what a photo named "stem_01.ext"
// calls its own: with that photo in the folder, the sidecar is that photo's
static gboolean _has_own_photo(const char *sidecar)
{
  gchar *photo = g_strndup(sidecar, strrchr(sidecar, '.') - sidecar);
  const gboolean found = g_file_test(photo, G_FILE_TEST_IS_REGULAR);
  g_free(photo);
  return found;
}

static gboolean _metadata_as_imported(const dt_imgid_t imgid, const char *path);

// TRUE when version `version` of the photo at `path` would have the name of
// another photo in the folder
static gboolean _version_is_photo(const char *path, const int version)
{
  if(version <= 0) return FALSE;
  const char *base = strrchr(path, G_DIR_SEPARATOR);
  const char *dot = strrchr(base ? base : path, '.');
  const int stem = dot ? (int)(dot - path) : (int)strlen(path);
  // as dt_image_path_append_version() names it
  gchar *sidecar = g_strdup_printf("%.*s_%02d%s.xmp", stem, path, version, dot ? dot : "");
  const gboolean found = _has_own_photo(sidecar);
  g_free(sidecar);
  return found;
}

static int _version_of(const dt_imgid_t imgid)
{
  const dt_image_t *img = dt_image_cache_get(imgid, 'r');
  const int version = img ? img->version : 0;
  dt_image_cache_read_release(img);
  return version;
}

// the row as an import makes it for a photo without a sidecar
static void _row_as_unedited(const dt_imgid_t imgid, const char *path)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "UPDATE main.images SET version = 0, max_version = 0 WHERE id = ?1",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);
  dt_image_t *img = dt_image_cache_get(imgid, 'w');
  if(img)
  {
    img->version = 0;
    img->flags |= DT_IMAGE_NO_LEGACY_PRESETS;
    img->exif_datetime_taken = 0;
  }
  dt_image_cache_write_release(img, DT_IMAGE_CACHE_RELAXED);
  dt_history_delete_on_image_ext(imgid, FALSE, TRUE);
  dt_tag_detach_by_string("darktable|changed", imgid, FALSE, FALSE);
  _metadata_as_imported(imgid, path);
  // looked for only when no sidecar was read (image.c, _image_import_internal())
  dt_lightroom_import(imgid, NULL, TRUE);
}

// darktable's import of `path`, without the versions it makes of a numbered
// neighbor's sidecars: it reads "stem_01.ext.xmp" as version 1 of "stem.ext",
// also when "stem_01.ext" is a photo of its own (image.c,
// _image_read_duplicates()), and makes the photo itself that version when it
// has no sidecar. _import_lock is held
static dt_imgid_t _import_own(const dt_filmid_t filmid, const char *path)
{
  gchar *base = g_path_get_basename(path);
  const dt_imgid_t known = dt_image_get_id(filmid, base);
  g_free(base);
  GList *before = dt_is_valid_imgid(known) ? library_image_versions(known) : NULL;

  // a known photo is read again from its sidecars. an original without one
  // would be given the first numbered one's edit in place of its own
  gchar *xmp = g_strconcat(path, ".xmp", NULL);
  gboolean keep = before && _version_of(GPOINTER_TO_INT(before->data)) == 0
                  && !g_file_test(xmp, G_FILE_TEST_EXISTS);
  for(const GList *l = before; l && _given_edits && !keep; l = g_list_next(l))
    keep = g_hash_table_contains(_given_edits, l->data);
  g_free(xmp);
  // only the import reads this, and _import_lock keeps imports apart
  const gboolean prefer = darktable.prefer_library_history;
  if(keep) darktable.prefer_library_history = TRUE;
  dt_imgid_t imgid = dt_image_import(filmid, path, TRUE, FALSE);
  darktable.prefer_library_history = prefer;

  // rows that were there already stay: one can be a copy made before a photo
  // of that name arrived, and be open
  GList *versions = dt_is_valid_imgid(imgid) ? library_image_versions(imgid) : NULL;
  GList *foreign = NULL;
  dt_imgid_t own = NO_IMGID;
  for(const GList *l = versions; l; l = g_list_next(l))
  {
    const dt_imgid_t id = GPOINTER_TO_INT(l->data);
    if(!g_list_find(before, l->data) && _version_is_photo(path, _version_of(id)))
      foreign = g_list_append(foreign, l->data);
    else if(!dt_is_valid_imgid(own))
      own = id;
  }
  if(foreign && !dt_is_valid_imgid(own))
  {
    own = GPOINTER_TO_INT(foreign->data);
    foreign = g_list_delete_link(foreign, foreign);
    _row_as_unedited(own, path);
  }
  for(const GList *l = foreign; l; l = g_list_next(l))
  {
    if(GPOINTER_TO_INT(l->data) == imgid) imgid = own;
    dt_image_remove(GPOINTER_TO_INT(l->data));
  }
  g_list_free(foreign);
  g_list_free(versions);
  g_list_free(before);
  return imgid;
}

// file the image under an in-memory film roll, the way darktable-mcp does;
// importing reads an existing sidecar, so earlier edits come back.
// the body of library_import() with _import_lock (rank 2) held
static dt_imgid_t _import_locked(const char *path, drives_t *drive)
{
  // from here, not before the lock: waiting on it is not the drive's time
  const int slot = drives_import_begin(drive);
  drives_test_stall(path);
  gchar *dir = g_path_get_dirname(path);
  dt_film_t film;
  dt_film_init(&film); // holds a mutex; dt_film_new() does not set it up
  const dt_filmid_t filmid = dt_film_new(&film, dir);
  dt_film_cleanup(&film);
  g_free(dir);
  // darktable finds a file's image by its name alone (image.c,
  // dt_image_get_id()), which can be a snapshot once the version before it
  // has been removed
  // a first import reads the file's EXIF: its stamp, taken before (a save
  // during the import then counts as a change), is what that EXIF is of
  gchar *base = g_path_get_basename(path);
  _stamp_t read_at;
  const gboolean fresh = dt_is_valid_filmid(filmid) && !dt_is_valid_imgid(dt_image_get_id(filmid, base))
                         && _stamp_now(path, &read_at);
  g_free(base);
  const dt_imgid_t imgid = dt_is_valid_filmid(filmid) ? _import_own(filmid, path) : NO_IMGID;
  if(dt_is_valid_imgid(imgid))
  {
    GList *versions = library_image_versions(imgid);
    for(GList *l = versions; l; l = l->next)
    {
      const dt_imgid_t id = GPOINTER_TO_INT(l->data);
      if(fresh) _stamp_record(id, &read_at);
      char sidecar[PATH_MAX] = { 0 };
      gboolean from_cache = FALSE;
      dt_image_full_path(id, sidecar, sizeof(sidecar), &from_cache);
      dt_image_path_append_version(id, sidecar, sizeof(sidecar));
      g_strlcat(sidecar, ".xmp", sizeof(sidecar));
      if(!g_file_test(sidecar, G_FILE_TEST_EXISTS)) continue;
      const int missing = location_sidecar_missing(sidecar);
      if(missing)
      {
        dt_image_geoloc_t geo;
        dt_image_get_location(id, &geo);
        if(missing & 1) geo.latitude = geo.longitude = NAN;
        if(missing & 2) geo.elevation = NAN;
        dt_image_set_location(id, &geo, FALSE, FALSE);
      }
    }
    g_list_free(versions);
  }
  drives_import_end(slot);
  return imgid;
}

dt_imgid_t library_import(const char *path)
{
  // a drive already known to be stuck is not read: the import would wait on
  // _import_lock behind its stuck read, and then join it (drives.c)
  drives_t *drive = drives_of(path);
  if(drives_held(drive))
  {
    fprintf(stderr, "[engine] %s not imported: drive %s is not answering\n", path, drives_mount(drive));
    return NO_IMGID;
  }
  eng_lock(&_import_lock, ENG_LOCK_IMPORT);
  const dt_imgid_t imgid = _import_locked(path, drive);
  eng_unlock(&_import_lock, ENG_LOCK_IMPORT);
  return _real_version(imgid);
}

// ------------------------------------- generative removal Apply (design rev 4)
// The library side of the Apply flow (notes/lama-apply-editable-design.md,
// "Naming, import and unchanged history inheritance"): a generated
// derivative is published beside its source and then imported and given the
// source's history. darktable finds a file's image by its name alone
// (image.c, dt_image_get_id()), so a row left behind by a deleted file of
// the same name would be returned instead of importing the new file, and
// the additive inheritance below would keep that row's old tags, ratings
// and labels. these helpers fail clearly rather than return such a row.

// a library row with `path`'s film folder and filename
typedef struct _name_row_t
{
  dt_imgid_t id;
  int version;
} _name_row_t;

// read-only lookup under the rank-2 import lock; no darktable image lock
static GList *_name_rows(const char *dir, const char *base)
{
  GList *rows = NULL;
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT i.id, i.version FROM main.images i"
                              " JOIN main.film_rolls f ON i.film_id = f.id"
                              " WHERE f.folder = ?1 AND i.filename = ?2",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 1, dir, -1, SQLITE_TRANSIENT);
  DT_DEBUG_SQLITE3_BIND_TEXT(stmt, 2, base, -1, SQLITE_TRANSIENT);
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    _name_row_t *row = g_new(_name_row_t, 1);
    row->id = sqlite3_column_int(stmt, 0);
    row->version = sqlite3_column_int(stmt, 1);
    rows = g_list_prepend(rows, row);
  }
  sqlite3_finalize(stmt);
  return rows;
}

// the on-disk path a row names, with its duplicate suffix
static void _name_row_path(const char *dir, const char *base, const int version, char *path, const size_t len)
{
  g_snprintf(path, len, "%s%s%s", dir, G_DIR_SEPARATOR_S, base);
  dt_image_path_append_version_no_db(version, path, len);
}

// TRUE when a row with the same film folder and filename as `path` exists
// whose file is absent: the name is reserved by a stale row and a candidate
// must skip it. Call this while the target is still absent (before
// publication); read-only database access under the rank-2 import lock, no
// darktable image lock, no new rank
gboolean library_generated_name_stale(const char *path, char **err)
{
  gchar *dir = g_path_get_dirname(path);
  gchar *base = g_path_get_basename(path);
  eng_lock(&_import_lock, ENG_LOCK_IMPORT);
  GList *rows = _name_rows(dir, base);
  gboolean stale = FALSE;
  char rowpath[PATH_MAX] = { 0 };
  dt_imgid_t rowid = NO_IMGID;
  for(GList *l = rows; l && !stale; l = g_list_next(l))
  {
    const _name_row_t *row = l->data;
    _name_row_path(dir, base, row->version, rowpath, sizeof(rowpath));
    if(!g_file_test(rowpath, G_FILE_TEST_EXISTS))
    {
      stale = TRUE;
      rowid = row->id;
    }
  }
  if(stale)
    *err = g_strdup_printf("a stale library row (image %d) names %s, which is absent;"
                           " choose another removal target name", rowid, rowpath);
  g_list_free_full(rows, g_free);
  eng_unlock(&_import_lock, ENG_LOCK_IMPORT);
  g_free(dir);
  g_free(base);
  return stale;
}

// import a file a generated derivative just published, with the existing
// rank-2 import ownership (_import_lock, as library_import(); no new rank
// and no outer lock). before importing, fails clearly when a row with the
// same film folder and filename exists whose file is absent (stale) or
// names another version's path, instead of letting dt_image_import return
// that row; after importing, verifies the returned row is the newly
// imported file -- it did not exist before this import, its version-aware
// full path is `path` and the file is there -- before the caller inherits
// onto it. a row that appeared between publication and import (a folder
// scan's) is reported as a conflict rather than inherited onto; the caller
// retries with the next name. NO_IMGID with a message in `err` on failure
dt_imgid_t library_import_generated(const char *path, char **err)
{
  // a drive already known to be stuck is not read, as library_import()
  drives_t *drive = drives_of(path);
  if(drives_held(drive))
  {
    *err = g_strdup_printf("%s not imported: drive %s is not answering", path, drives_mount(drive));
    return NO_IMGID;
  }
  gchar *dir = g_path_get_dirname(path);
  gchar *base = g_path_get_basename(path);
  eng_lock(&_import_lock, ENG_LOCK_IMPORT);
  GList *rows = _name_rows(dir, base);
  char rowpath[PATH_MAX] = { 0 };
  gboolean conflict = FALSE;
  for(GList *l = rows; l && !conflict; l = g_list_next(l))
  {
    const _name_row_t *row = l->data;
    _name_row_path(dir, base, row->version, rowpath, sizeof(rowpath));
    // the film folder is stored textually as dt_film_new() received it
    // (film.c), the same dirname string derived here, so the comparison is
    // exact for the clean absolute paths this flow passes; a lexical
    // oddity fails loudly below rather than silently passing
    const gboolean same = !g_strcmp0(rowpath, path);
    if(!g_file_test(rowpath, G_FILE_TEST_EXISTS))
    {
      *err = g_strdup_printf("a stale library row (image %d) names %s, which is absent;"
                             " refusing to import %s onto it", row->id, rowpath, path);
      conflict = TRUE;
    }
    else if(!same)
    {
      *err = g_strdup_printf("a library row (image %d) already names %s;"
                             " cannot import %s as a new file", row->id, rowpath, path);
      conflict = TRUE;
    }
  }
  dt_imgid_t imgid = NO_IMGID;
  if(!conflict)
  {
    imgid = _import_locked(path, drive);
    const dt_imgid_t real = _real_version(imgid);
    if(dt_is_valid_imgid(real))
    {
      // the returned row must be the file just imported: new in this
      // import, naming exactly `path`, with the file there
      gboolean fresh = TRUE;
      for(GList *l = rows; l; l = g_list_next(l))
        if(((_name_row_t *)l->data)->id == real)
        {
          fresh = FALSE;
          break;
        }
      char full[PATH_MAX] = { 0 };
      gboolean from_cache = FALSE;
      dt_image_full_path(real, full, sizeof(full), &from_cache);
      dt_image_path_append_version(real, full, sizeof(full));
      const gboolean mine = !g_strcmp0(full, path) && g_file_test(path, G_FILE_TEST_EXISTS);
      if(!fresh)
        *err = g_strdup_printf("importing %s returned image %d, which already existed"
                               " (a folder scan may have imported it); not inheriting onto it",
                               path, real);
      else if(!mine)
        *err = g_strdup_printf("importing %s returned image %d, which names %s;"
                               " not inheriting onto it", path, real, full);
      else
        imgid = real;
      if(*err) imgid = NO_IMGID;
    }
    else if(!*err)
      *err = g_strdup_printf("cannot import %s", path);
  }
  g_list_free_full(rows, g_free);
  eng_unlock(&_import_lock, ENG_LOCK_IMPORT);
  g_free(dir);
  g_free(base);
  return imgid;
}

// History replacement clears DT_IMAGE_AUTO_PRESETS_APPLIED (history.c,
// _remove_preset_flag). Without restoring the source's history-related flags
// after the copy, the next open applies darktable's automatic presets a second
// time and prepends their modules to the inherited history. Format flags such
// as DT_IMAGE_RAW and DT_IMAGE_LDR deliberately do not travel: the derivative
// has its own container and sensor layout.
static gboolean _history_flags_copy(const dt_imgid_t src, const dt_imgid_t dst, char **err)
{
  const uint32_t mask = DT_IMAGE_AUTO_PRESETS_APPLIED | DT_IMAGE_NO_LEGACY_PRESETS
                        | DT_IMAGE_FOREIGN_XMP_APPLIED;
  const dt_image_t *source = dt_image_cache_get(src, 'r');
  if(!source)
  {
    if(err) *err = g_strdup_printf("cannot read the history flags of image %d", src);
    return FALSE;
  }
  const uint32_t flags = source->flags & mask;
  dt_image_cache_read_release(source);

  dt_image_t *dest = dt_image_cache_get(dst, 'w');
  if(!dest)
  {
    if(err) *err = g_strdup_printf("cannot write the history flags of image %d", dst);
    return FALSE;
  }
  dest->flags = (dest->flags & ~mask) | flags;
  // The caller writes the real derivative's sidecar after every check passes;
  // a snapshot has no sidecar of its own.
  dt_image_cache_write_release(dest, DT_IMAGE_CACHE_RELAXED);
  return TRUE;
}

// --------------------- checked inheritance of the complete unchanged history
// library_inherit_generative_remove() gives a freshly imported generated
// derivative the hold-time snapshot's complete edit, and verifies the raster
// masks rather than assuming them (design rev 4, "Raster-mask inheritance is
// checked, not assumed"). Lock order, as the design documents: this helper
// takes NO engine lock and no manual darktable image lock. the history API
// takes darktable's image-pair locks in ascending imgid order internally
// (darktable.h, dt_lock_image_pair; history.c,
// dt_history_copy_and_paste_on_image), the metadata APIs take their
// individual image locks one at a time, and the direct read-only SQL and
// sidecar reads below run on the export thread with no lock held, while the
// job owns the snapshot's lifetime and the destination is not open for
// editing until the final reply. all API locks are released before
// library_write_sidecar().

// TRUE when the two images' rows of `table` are identical in every one of
// `columns`, in both directions, so every reference the rows carry
// (op_params, points) is byte-identical -- SQLite compares blobs byte-wise.
// the num column makes each row unique, so the set comparison is exact.
// read-only; no darktable image lock (see the lock order above)
static gboolean _rows_identical(const dt_imgid_t a, const dt_imgid_t b, const char *table,
                                const char *columns, char **err)
{
  gchar *query = g_strdup_printf("SELECT COUNT(*) FROM (SELECT %s FROM main.%s WHERE imgid = ?1"
                                 " EXCEPT SELECT %s FROM main.%s WHERE imgid = ?2)",
                                 columns, table, columns, table);
  gboolean identical = TRUE;
  for(int direction = 0; direction < 2 && identical; direction++)
  {
    sqlite3_stmt *stmt;
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db), query, -1, &stmt, NULL);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, direction ? b : a);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, direction ? a : b);
    if(sqlite3_step(stmt) == SQLITE_ROW && sqlite3_column_int(stmt, 0) != 0)
      identical = FALSE;
    sqlite3_finalize(stmt);
  }
  g_free(query);
  if(!identical)
    *err = g_strdup_printf("the %s rows of image %d did not arrive unchanged at image %d", table, a, b);
  return identical;
}

// read one raster entry back at both images with a ref that names only the
// entry: the lookup uses the entry name alone (dtdata.c,
// dt_dtdata_file_read_gray), and the name carries the SHA-1 of the PNG bytes,
// which the reader validates. both must decode, with equal dimensions and
// identical pixel bytes, so the destination provably holds the source's exact
// raster. both NULL read cases fail loudly: missing or checksum mismatch
// (dimensions 0) and out of memory (dimensions set). one entry at a time, so
// memory stays bounded
static gboolean _entry_identical(const dt_imgid_t src, const dt_imgid_t dst, const char *name, char **err)
{
  dt_dtdata_ref_t ref = { 0 };
  g_strlcpy(ref.entry, name, sizeof(ref.entry));
  int sw = 0, sh = 0, dw = 0, dh = 0;
  float *smask = dt_dtdata_read_gray(src, &ref, &sw, &sh);
  float *dmask = dt_dtdata_read_gray(dst, &ref, &dw, &dh);
  gboolean ok = FALSE;
  if(!smask)
    *err = (sw || sh)
      ? g_strdup_printf("raster mask entry '%s' of image %d is intact but there is no memory"
                        " to decode it (%dx%d)", name, src, sw, sh)
      : g_strdup_printf("raster mask entry '%s' could not be read at image %d"
                        " (missing or checksum mismatch)", name, src);
  else if(!dmask)
    *err = (dw || dh)
      ? g_strdup_printf("raster mask entry '%s' at image %d is intact but there is no memory"
                        " to decode it (%dx%d)", name, dst, dw, dh)
      : g_strdup_printf("raster mask entry '%s' could not be read at image %d"
                        " (missing or checksum mismatch)", name, dst);
  else if(sw != dw || sh != dh)
    *err = g_strdup_printf("raster mask entry '%s' decoded as %dx%d at image %d but %dx%d at image %d",
                           name, sw, sh, src, dw, dh, dst);
  else if(memcmp(smask, dmask, (size_t)sw * (size_t)sh * sizeof(float)))
    *err = g_strdup_printf("raster mask entry '%s' holds different pixels at image %d than at image %d",
                           name, dst, src);
  else
    ok = TRUE;
  dt_free_align(smask);
  dt_free_align(dmask);
  return ok;
}

// give the freshly imported generated derivative `dst` the hold-time
// snapshot `src`'s complete edit: ratings, labels, GPS, metadata and tags as
// _denoise_inherit() (ai.c) copies them, then the COMPLETE UNCHANGED history,
// masks and iop order -- no DELETE, strip list or renumbering SQL anywhere in
// this helper. the raster masks are checked, not assumed: the dtdata merge is
// required before the history copy, the history and mask rows are compared
// byte for byte (so every reference, including its claimed dimensions and
// bit depth, is identical), and every source sidecar entry is read back at
// both images with identical dimensions and pixels. the sidecar and history
// hash are written only after every check passes. FALSE with a specific
// message in `err` on any mismatch; the created file is kept for recovery but
// never reported as a successful derivative
gboolean library_inherit_generative_remove(const dt_imgid_t src, const dt_imgid_t dst, char **err)
{
  if(!dt_is_valid_imgid(src) || !dt_is_valid_imgid(dst) || src == dst)
  {
    *err = g_strdup("no valid source and destination to inherit onto");
    return FALSE;
  }
  gboolean ok = FALSE;
  GList *src_entries = NULL, *dst_entries = NULL;
  gchar *msg = NULL;

  // what the user gave the raw, given to the derivative too, as
  // _denoise_inherit() (ai.c) does; these APIs take their own image locks
  dt_ratings_apply_on_image(dst, dt_ratings_get(src), FALSE, FALSE, FALSE);
  const int labels = dt_colorlabels_get_labels(src);
  for(int c = 0; c < DT_COLORLABELS_LAST; c++)
    if(labels & (1 << c)) dt_colorlabels_set_label(dst, c);
  dt_image_geoloc_t geo = { NAN, NAN, NAN };
  dt_image_get_location(src, &geo);
  if(!isnan(geo.longitude) && !isnan(geo.latitude)) dt_image_set_location(dst, &geo, FALSE, FALSE);
  GList *meta = dt_metadata_get_list_id(src);
  if(meta)
  {
    GList *imgs = g_list_prepend(NULL, GINT_TO_POINTER(dst));
    dt_metadata_set_list_id(imgs, meta, FALSE, FALSE);
    g_list_free(imgs);
    g_list_free_full(meta, g_free);
  }
  GList *tags = NULL;
  if(dt_tag_get_attached(src, &tags, TRUE))
  {
    GList *imgs = g_list_prepend(NULL, GINT_TO_POINTER(dst));
    for(GList *t = tags; t; t = g_list_next(t)) dt_tag_attach_images(((dt_tag_t *)t->data)->id, imgs, FALSE);
    g_list_free(imgs);
  }
  dt_tag_free_result(&tags);

  // the checked dtdata pre-merge, required BEFORE the history copy:
  // dt_history_copy_and_paste_on_image() merges the raster entries itself
  // but only logs a failure, so its result is required here. a missing
  // source sidecar is success by contract (dtdata.c, dt_dtdata_file_merge)
  if(!dt_dtdata_merge(src, dst))
  {
    msg = g_strdup_printf("raster masks of image %d could not be merged to image %d", src, dst);
    goto done;
  }

  // the complete unchanged history, masks and iop order, verbatim
  if(!dt_history_copy_and_paste_on_image(src, dst, FALSE, NULL, TRUE, TRUE, FALSE))
  {
    msg = g_strdup_printf("the history of image %d could not be copied to image %d", src, dst);
    goto done;
  }
  // history replacement cleared the destination's automatic-preset flag;
  // restore the hold-time state before the sidecar is written
  if(!_history_flags_copy(src, dst, &msg)) goto done;

  // the history and mask rows must have travelled byte for byte, op_params
  // and points included, so every raster reference is identical
  if(!_rows_identical(src, dst, "history",
                      "num, module, operation, op_params, enabled, blendop_params, blendop_version,"
                      " multi_priority, multi_name, multi_name_hand_edited", &msg))
    goto done;
  if(!_rows_identical(src, dst, "masks_history",
                      "num, formid, form, name, version, points, points_count, source", &msg))
    goto done;

  // the same set of raster entries at both, and every one of the source's
  // entries reads back identically at the destination
  src_entries = dt_dtdata_list_entries(src);
  dst_entries = dt_dtdata_list_entries(dst);
  if(g_list_length(src_entries) != g_list_length(dst_entries))
  {
    msg = g_strdup_printf("image %d has %u raster entries but image %d has %u after the copy",
                          src, g_list_length(src_entries), dst, g_list_length(dst_entries));
    goto done;
  }
  for(GList *l = src_entries; l; l = g_list_next(l))
  {
    if(!g_list_find_custom(dst_entries, l->data, (GCompareFunc)g_strcmp0))
    {
      msg = g_strdup_printf("raster mask entry '%s' of image %d is missing at image %d",
                            (const char *)l->data, src, dst);
      goto done;
    }
    if(!_entry_identical(src, dst, l->data, &msg))
      goto done;
  }

  // every check passed: only now the history hash and the sidecar.
  // library_write_sidecar() answers TRUE when the write FAILED (library.c,
  // _write_sidecar_location), not when it succeeded
  dt_history_hash_write_from_history(dst, DT_HISTORY_HASH_CURRENT);
  if(library_write_sidecar(dst))
  {
    msg = g_strdup_printf("the sidecar of image %d could not be written after the inheritance", dst);
    goto done;
  }
  ok = TRUE;

done:
  g_list_free_full(src_entries, g_free);
  g_list_free_full(dst_entries, g_free);
  if(!ok)
    // the caller names the created path; this says what failed
    *err = msg ? msg : g_strdup("the inheritance could not be verified");
  else
    g_free(msg);
  return ok;
}

gboolean library_is_snapshot(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT 1 FROM main.images WHERE id = ?1 AND version >= ?2",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, _SNAPSHOT_VERSION);
  const gboolean found = sqlite3_step(stmt) == SQLITE_ROW;
  sqlite3_finalize(stmt);
  return found;
}

// the lowest version of the file `imgid` that is not a snapshot, or `imgid`
// when it is not one
static dt_imgid_t _real_version(const dt_imgid_t imgid)
{
  if(!dt_is_valid_imgid(imgid) || !library_is_snapshot(imgid)) return imgid;
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT b.id FROM main.images AS a, main.images AS b"
                              " WHERE a.id = ?1 AND b.film_id = a.film_id AND b.filename = a.filename"
                              "   AND b.version < ?2"
                              " ORDER BY b.version LIMIT 1",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, _SNAPSHOT_VERSION);
  const dt_imgid_t real = sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : imgid;
  sqlite3_finalize(stmt);
  return real;
}

// a copy of `imgid`'s edit as the library holds it, for an export to
// render however the photo is edited meanwhile
dt_imgid_t library_snapshot(const dt_imgid_t imgid)
{
  static gint made = 0;
  if(session_plugin_unreadable(imgid, NULL)) return NO_IMGID;
  const dt_imgid_t snap = dt_image_duplicate_with_version(imgid, _SNAPSHOT_VERSION + g_atomic_int_add(&made, 1));
  if(!dt_is_valid_imgid(snap)) return NO_IMGID;
  dt_history_copy_and_paste_on_image(imgid, snap, FALSE, NULL, TRUE, TRUE, FALSE);
  // the copy above replaces the duplicate's history and clears its
  // automatic-preset flag; the snapshot must retain the source's state so a
  // generated derivative does not apply those presets again when reopened
  if(!_history_flags_copy(imgid, snap, NULL))
  {
    library_snapshot_remove(snap);
    return NO_IMGID;
  }
  // duplicating raised the file's max_version to the snapshot's, which the
  // next virtual copy would be numbered after (image.c, dt_image_duplicate())
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "UPDATE main.images"
                              " SET max_version = (SELECT MAX(b.version) FROM main.images AS b"
                              "                    WHERE b.film_id = main.images.film_id"
                              "                      AND b.filename = main.images.filename AND b.version < ?2)"
                              " WHERE id IN (SELECT b.id FROM main.images AS a, main.images AS b"
                              "              WHERE a.id = ?1 AND b.film_id = a.film_id AND b.filename = a.filename)",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, _SNAPSHOT_VERSION);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);
  return snap;
}

void library_snapshot_remove(const dt_imgid_t snap)
{
  if(!dt_is_valid_imgid(snap)) return;
  // the raster mask data the history copy took along, beside the photo
  // under the snapshot's version (dtdata.c, dt_dtdata_merge())
  char data[PATH_MAX] = { 0 };
  dt_dtdata_path(snap, data, sizeof(data));
  if(data[0]) g_unlink(data);
  // dt_image_remove() clears only the 8-bit levels, and nothing asks for this
  // id again: what an export decoded would stay
  _evict(snap, DT_MIPMAP_FULL);
  _evict(snap, DT_MIPMAP_F);
  dt_image_remove(snap);
}

dt_imgid_t library_snapshot_neutral(const dt_imgid_t imgid)
{
  const dt_imgid_t snap = library_snapshot(imgid);
  if(!dt_is_valid_imgid(snap)) return NO_IMGID;
  dt_history_delete_on_image_ext(snap, FALSE, FALSE);
  dt_image_t *img = dt_image_cache_get(snap, 'w');
  if(!img)
  {
    library_snapshot_remove(snap);
    return NO_IMGID;
  }
  // no automatic presets, the user's included, on the empty history
  img->flags |= DT_IMAGE_AUTO_PRESETS_APPLIED | DT_IMAGE_NO_LEGACY_PRESETS;
  // a monochrome demosaic in the photo's edit sets this, and it would choose
  // the defaults here too (demosaic.c and highlights.c, reload_defaults())
  img->flags &= ~DT_IMAGE_MONOCHROME_BAYER;
  dt_image_cache_write_release(img, DT_IMAGE_CACHE_RELAXED);
  // unset, darktable would add a legacy white balance by switching the
  // workflow preference for a moment (develop.c, _dev_auto_apply_presets())
  dt_image_cache_set_change_timestamp(snap);
  return snap;
}

void library_snapshot_drop(const dt_imgid_t snap)
{
  if(!dt_is_valid_imgid(snap)) return;
  dt_mipmap_cache_evict_at_size(snap, DT_MIPMAP_FULL);
  dt_mipmap_cache_evict_at_size(snap, DT_MIPMAP_F);
  library_snapshot_remove(snap);
}

// ------------------------------------------------------------ library

// the text fields a client may edit, as darktable's metadata keys
const char *library_meta_keys[7][2] = {
  { "title", "Xmp.dc.title" },
  { "description", "Xmp.dc.description" },
  { "creator", "Xmp.dc.creator" },
  { "publisher", "Xmp.dc.publisher" },
  { "rights", "Xmp.dc.rights" },
  { "notes", "Xmp.acdsee.notes" },
  { "lens_override", IMMAGE_LENS_OVERRIDE_XMP },
};

// Keep the user's export lens choice in the photo's private Immage XMP.
// Register before imports so darktable reads it from existing sidecars.
void library_register_lens_override(void)
{
  if(dt_metadata_get_keyid(IMMAGE_LENS_OVERRIDE_XMP) != (uint32_t)-1) return;
  dt_metadata_t *metadata = g_new0(dt_metadata_t, 1);
  metadata->tagname = g_strdup(IMMAGE_LENS_OVERRIDE_XMP);
  metadata->name = g_strdup("Immage lens override");
  metadata->internal = FALSE;
  metadata->visible = FALSE;
  metadata->priv = TRUE;
  metadata->display_order = 1000;
  if(!dt_metadata_add_metadata(metadata))
  {
    g_free(metadata->tagname);
    g_free(metadata->name);
    g_free(metadata);
  }
}

// Caller owns the result and may g_free() it. Empty overrides are absent.
char *library_lens_override(const dt_imgid_t imgid)
{
  const int key = dt_metadata_get_keyid(IMMAGE_LENS_OVERRIDE_XMP);
  if(key < 0 || !dt_is_valid_imgid(imgid)) return NULL;
  GList *metadata = dt_metadata_get_list_id(imgid);
  char *value = NULL;
  for(const GList *entry = metadata; entry && entry->next; entry = entry->next->next)
    if(atoi(entry->data) == key && ((const char *)entry->next->data)[0])
    {
      value = g_strdup(entry->next->data);
      break;
    }
  g_list_free_full(metadata, g_free);
  return value;
}

// one image as JSON: identity, rating, labels and EXIF, plus searchable
// text fields for library listings and metadata reads
// Lightroom's keywords are darktable's tags, "|" between the levels of a
// hierarchy; the "darktable|..." ones are darktable's own bookkeeping
static gboolean _keywords_json(JsonBuilder *b, const dt_imgid_t imgid)
{
  GList *tags = NULL;
  dt_tag_get_attached(imgid, &tags, TRUE);
  json_builder_set_member_name(b, "keywords");
  json_builder_begin_array(b);
  gboolean complete = TRUE;
  for(const GList *t = tags; t; t = g_list_next(t))
  {
    const char *tag = ((dt_tag_t *)t->data)->tag;
    if(metadata_text_valid(tag, -1)) json_builder_add_string_value(b, tag);
    else complete = FALSE;
  }
  json_builder_end_array(b);
  dt_tag_free_result(&tags);
  return complete;
}

void library_keywords_json(JsonBuilder *b, const dt_imgid_t imgid)
{
  _keywords_json(b, imgid);
}

// a consistent copy of data.db for Backup, made while the engine has it open.
// copying the file would miss what is still in its write-ahead log; VACUUM INTO
// writes one whole file and refuses to overwrite one that exists
gboolean library_data_backup(JsonObject *req, char **err)
{
  const char *path = json_object_get_string_member_with_default(req, "path", "");
  // a value that is not a string reads as NULL, not as the default
  if(!path || !*path)
  {
    *err = g_strdup("no path supplied");
    return FALSE;
  }
  sqlite3_stmt *stmt;
  if(sqlite3_prepare_v2(dt_database_get(darktable.db), "VACUUM data INTO ?1", -1, &stmt, NULL) != SQLITE_OK)
  {
    *err = g_strdup_printf("could not copy the darktable data: %s", sqlite3_errmsg(dt_database_get(darktable.db)));
    return FALSE;
  }
  sqlite3_bind_text(stmt, 1, path, -1, SQLITE_TRANSIENT);
  const int rc = sqlite3_step(stmt);
  sqlite3_finalize(stmt);
  if(rc != SQLITE_DONE)
  {
    *err = g_strdup_printf("could not copy the darktable data: %s", sqlite3_errmsg(dt_database_get(darktable.db)));
    return FALSE;
  }
  return TRUE;
}

// every keyword ever used, which darktable keeps in its data.db beside the
// library, so it outlives this process's in-memory one
void library_all_keywords(JsonBuilder *b)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT name FROM data.tags"
                              " WHERE name NOT LIKE 'darktable|%'"
                              " ORDER BY name COLLATE NOCASE",
                              -1, &stmt, NULL);
  json_builder_set_member_name(b, "keywords");
  json_builder_begin_array(b);
  while(sqlite3_step(stmt) == SQLITE_ROW)
  {
    const char *name = (const char *)sqlite3_column_text(stmt, 0);
    if(metadata_text_valid(name, sqlite3_column_bytes(stmt, 0))) json_builder_add_string_value(b, name);
  }
  json_builder_end_array(b);
  sqlite3_finalize(stmt);
}

// keywords added to and removed from an image, which is then written to
// its sidecar (dc:subject and lr:hierarchicalSubject, exif.cc)
gboolean library_keywords_set(const dt_imgid_t imgid, JsonObject *req, JsonBuilder *b, char **err)
{
  if(!dt_is_valid_imgid(imgid))
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  JsonArray *add = json_object_has_member(req, "add") ? json_object_get_array_member(req, "add") : NULL;
  JsonArray *remove = json_object_has_member(req, "remove") ? json_object_get_array_member(req, "remove") : NULL;
  for(guint k = 0; add && k < json_array_get_length(add); k++)
  {
    guint tagid = 0;
    if(dt_tag_new(json_array_get_string_element(add, k), &tagid))
      dt_tag_attach(tagid, imgid, FALSE, FALSE);
  }
  for(guint k = 0; remove && k < json_array_get_length(remove); k++)
  {
    guint tagid = 0;
    if(dt_tag_exists(json_array_get_string_element(remove, k), &tagid))
      dt_tag_detach(tagid, imgid, FALSE, FALSE);
  }
  // TRUE means it failed
  if(library_write_sidecar(imgid))
  {
    *err = g_strdup(library_sidecar_error());
    return FALSE;
  }
  library_keywords_json(b, imgid);
  return TRUE;
}

// The library, editor and metadata workers all publish this same record.
// Keep the raw value internally, but identify every substituted reply field.
// The boolean remains for cache policy; the sorted IDs let clients distinguish
// a genuinely empty field from one that was not representable in JSON.
static void _issue_add(const char **issue, GPtrArray *fields, const char *log, const char *id)
{
  *issue = log;
  for(guint k = 0; k < fields->len; k++)
    if(!g_strcmp0(g_ptr_array_index(fields, k), id)) return;
  g_ptr_array_add(fields, g_strdup(id));
}

static void _issue_field(const char **issue, GPtrArray *fields, const char *log,
                         const char *prefix, const char *field)
{
  gchar *id = g_strdup_printf("%s%s", prefix, field);
  _issue_add(issue, fields, log, id);
  g_free(id);
}

static void _source_issues(const char **issue, GPtrArray *fields, guint mask, const char *last)
{
  if(mask & CAMERA_SOURCE_ISSUE_EXIF) _issue_add(issue, fields, "EXIF", "exif");
  if(mask & CAMERA_SOURCE_ISSUE_CAPTURE_TIME)
    _issue_add(issue, fields, "capture_time_raw", "exif.capture_time_raw");
  if(mask & CAMERA_SOURCE_ISSUE_SUBSEC)
    _issue_add(issue, fields, "SubSecTimeOriginal", "exif.capture_time_raw");
  if(mask & CAMERA_SOURCE_ISSUE_OFFSET)
    _issue_add(issue, fields, "capture_offset", "exif.capture_offset");
  if(mask & CAMERA_SOURCE_ISSUE_SERIAL)
    _issue_add(issue, fields, "body_serial", "exif.body_serial");
  // Keep the existing last-field log even when several bits were cached.
  if(last) *issue = last;
}

static gint _issue_compare(gconstpointer a, gconstpointer b)
{
  return g_strcmp0(*(const char * const *)a, *(const char * const *)b);
}

// Use the existing unknown values for individual fields, keeping the image id.
static void _photo_text_prefix(JsonBuilder *b, const char **issue, GPtrArray *fields,
                               const char *field, const char *value, const char *prefix)
{
  if(value && !metadata_text_valid(value, -1))
  {
    _issue_field(issue, fields, field, prefix, field);
    value = "";
  }
  engine_add_string(b, field, value);
}

static void _photo_text(JsonBuilder *b, const char **issue, GPtrArray *fields,
                        const char *field, const char *value)
{
  _photo_text_prefix(b, issue, fields, field, value, "exif.");
}

static void _photo_meta_text(JsonBuilder *b, const char **issue, GPtrArray *fields,
                             const char *field, const char *value)
{
  _photo_text_prefix(b, issue, fields, field, value, "metadata.");
}

static void _photo_number(JsonBuilder *b, const char **issue, GPtrArray *fields,
                          const char *field, double value)
{
  const gboolean bias = !strcmp(field, "exposure_bias");
  if(!isfinite(value) || (!bias && value < 0))
  {
    _issue_field(issue, fields, field, "exif.", field);
    value = 0;
  }
  engine_add_double(b, field, value);
}

static void _report_metadata(const char *path, const char *field)
{
  static GMutex lock;
  static GHashTable *reported;
  g_mutex_lock(&lock);
  if(!reported) reported = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, NULL);
  const gboolean first = g_hash_table_add(reported, g_strdup(path));
  g_mutex_unlock(&lock);
  if(first)
  {
    gchar *escaped = g_strescape(path, NULL);
    fprintf(stderr, "[engine] unreadable metadata (%s): %s\n", field, escaped);
    g_free(escaped);
  }
}

static void _image_json(JsonBuilder *b, const dt_imgid_t imgid, const gboolean full, const char *source)
{
  const dt_image_t *img = dt_image_cache_get(imgid, 'r');
  if(!img) return;
  char buffer[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  if(!source) dt_image_full_path(imgid, buffer, sizeof(buffer), &from_cache);
  const char *issue = NULL;
  GPtrArray *fields = g_ptr_array_new_with_free_func(g_free);
  // Paths are identities, never display substitutions. The request came
  // through UTF-8 JSON. Use its exact path if darktable's buffer truncated it.
  const char *path = source ? source : buffer;
  if(!g_utf8_validate(path, -1, NULL))
  {
    dt_image_cache_read_release(img);
    _report_metadata(path, "path");
    if(!source) json_builder_add_null_value(b);
    g_ptr_array_free(fields, TRUE);
    return;
  }
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "imgid");
  json_builder_add_int_value(b, imgid);
  engine_add_string(b, "path", path);
  gchar *filename = g_path_get_basename(path);
  engine_add_string(b, "filename", filename);
  g_free(filename);
  // the reject flag sits beside the stars in the same field (image.h) and
  // keeps them: a rejected photo reports the stars it will have again when
  // un-rejected, and callers that mean "no stars" check `rejected` first
  json_builder_set_member_name(b, "rating");
  const int rating = img->flags & DT_VIEW_RATINGS_MASK;
  if(rating > 5) _issue_add(&issue, fields, "rating", "rating");
  json_builder_add_int_value(b, rating <= 5 ? rating : 0);
  json_builder_set_member_name(b, "rejected");
  json_builder_add_boolean_value(b, (img->flags & DT_IMAGE_REJECTED) != 0);
  if(img->width < 0 || img->height < 0 || img->p_width < 0 || img->p_height < 0)
    _issue_add(&issue, fields, "dimensions", "dimensions");
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, img->final_width > 0 ? img->final_width : MAX(0, img->width));
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, img->final_height > 0 ? img->final_height : MAX(0, img->height));
  json_builder_set_member_name(b, "location");
  if(fabs(img->geoloc.latitude) <= 90 && fabs(img->geoloc.longitude) <= 180)
  {
    json_builder_begin_object(b);
    engine_add_double(b, "latitude", img->geoloc.latitude);
    engine_add_double(b, "longitude", img->geoloc.longitude);
    // location_get uses this authoritative read for draft/Undo baselines;
    // older cached ImageEntry rows may not carry the optional elevation.
    if(isfinite(img->geoloc.elevation)) engine_add_double(b, "elevation", img->geoloc.elevation);
    json_builder_end_object(b);
  }
  else
  {
    if(!isnan(img->geoloc.latitude) || !isnan(img->geoloc.longitude))
      _issue_add(&issue, fields, "location", "location");
    json_builder_add_null_value(b);
  }
  json_builder_set_member_name(b, "exif");
  json_builder_begin_object(b);
  _photo_text(b, &issue, fields, "maker", img->camera_maker);
  _photo_text(b, &issue, fields, "model", img->camera_model);
  _photo_text(b, &issue, fields, "lens", img->exif_lens);
  gchar *capture = NULL, *offset = NULL;
  guint source_issues = 0;
  const char *source_issue = NULL;
  gchar *body_serial = camera_source_metadata(path, &capture, &offset, &source_issue, &source_issues);
  _source_issues(&issue, fields, source_issues, source_issue);
  _photo_text(b, &issue, fields, "body_serial", body_serial);
  g_free(body_serial);
  _photo_text(b, &issue, fields, "capture_time_raw", capture);
  _photo_text(b, &issue, fields, "capture_offset", offset);
  g_free(capture); g_free(offset);
  _photo_number(b, &issue, fields, "exposure", img->exif_exposure);
  _photo_number(b, &issue, fields, "aperture", img->exif_aperture);
  _photo_number(b, &issue, fields, "iso", img->exif_iso);
  _photo_number(b, &issue, fields, "focal_length", img->exif_focal_length);
  _photo_number(b, &issue, fields, "exposure_bias", img->exif_exposure_bias);
  _photo_number(b, &issue, fields, "focus_distance", img->exif_focus_distance);
  // 0 when the camera did not record it
  _photo_number(b, &issue, fields, "crop_factor", img->exif_crop);
  _photo_text(b, &issue, fields, "white_balance", img->exif_whitebalance);
  _photo_text(b, &issue, fields, "flash", img->exif_flash);
  _photo_text(b, &issue, fields, "exposure_program", img->exif_exposure_program);
  _photo_text(b, &issue, fields, "metering_mode", img->exif_metering_mode);
  // the file's own pixel size, before any crop
  json_builder_set_member_name(b, "file_width");
  json_builder_add_int_value(b, MAX(0, img->width));
  json_builder_set_member_name(b, "file_height");
  json_builder_add_int_value(b, MAX(0, img->height));
  char datetime[DT_DATETIME_LENGTH] = { 0 };
  dt_datetime_img_to_exif(datetime, sizeof(datetime), img);
  _photo_text(b, &issue, fields, "datetime", datetime);
  // a photo with no capture time (a camera whose clock was never set
  // writes zeros) is placed by its file's modified time instead
  GStatBuf st;
  if(!*datetime && !g_stat(path, &st))
  {
    GDateTime *mtime = g_date_time_new_from_unix_local(st.st_mtime);
    gchar *file_datetime = mtime ? g_date_time_format(mtime, "%Y:%m:%d %H:%M:%S") : NULL;
    _photo_text(b, &issue, fields, "file_datetime", file_datetime ? file_datetime : "");
    g_free(file_datetime);
    if(mtime) g_date_time_unref(mtime);
  }
  json_builder_set_member_name(b, "sensor_width");
  json_builder_add_int_value(b, MAX(0, img->p_width));
  json_builder_set_member_name(b, "sensor_height");
  json_builder_add_int_value(b, MAX(0, img->p_height));
  json_builder_end_object(b);
  dt_image_cache_read_release(img);

  json_builder_set_member_name(b, "labels");
  json_builder_add_int_value(b, dt_colorlabels_get_labels(imgid));
  json_builder_set_member_name(b, "edited");
  json_builder_add_boolean_value(b, dt_image_altered(imgid));
  // a virtual copy is any version of a file but its lowest
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT a.version, EXISTS(SELECT 1 FROM main.images AS b"
                              "  WHERE b.film_id = a.film_id AND b.filename = a.filename"
                              "    AND b.version < a.version)"
                              " FROM main.images AS a WHERE a.id = ?1",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  const gboolean row = sqlite3_step(stmt) == SQLITE_ROW;
  json_builder_set_member_name(b, "version");
  json_builder_add_int_value(b, row ? sqlite3_column_int(stmt, 0) : 0);
  json_builder_set_member_name(b, "copy");
  json_builder_add_boolean_value(b, row && sqlite3_column_int(stmt, 1));
  sqlite3_finalize(stmt);

  if(full)
  {
    GList *metadata = dt_metadata_get_list_id(imgid);
    json_builder_set_member_name(b, "metadata");
    json_builder_begin_object(b);
    for(size_t k = 0; k < G_N_ELEMENTS(library_meta_keys); k++)
    {
      const int key = dt_metadata_get_keyid(library_meta_keys[k][1]);
      const int old_notes = !strcmp(library_meta_keys[k][0], "notes")
                               ? dt_metadata_get_keyid("Xmp.darktable.notes") : -1;
      const char *value = "";
      for(const GList *entry = metadata; entry && entry->next; entry = entry->next->next)
      {
        const int id = atoi(entry->data);
        if(id == key)
        {
          value = entry->next->data;
          break;
        }
        if(id == old_notes) value = entry->next->data;
      }
      _photo_meta_text(b, &issue, fields, library_meta_keys[k][0], value);
    }
    json_builder_end_object(b);
    const int version_key = dt_metadata_get_keyid("Xmp.darktable.version_name");
    for(const GList *entry = metadata; entry && entry->next; entry = entry->next->next)
      if(atoi(entry->data) == version_key)
      {
        _photo_meta_text(b, &issue, fields, "version_name", entry->next->data);
        break;
      }
    g_list_free_full(metadata, g_free);
  }
  // always, as the filmstrip's filter narrows the folder by them
  if(!_keywords_json(b, imgid)) _issue_add(&issue, fields, "keywords", "keywords");
  if(issue)
  {
    _report_metadata(path, issue);
    json_builder_set_member_name(b, "metadata_incomplete");
    json_builder_add_boolean_value(b, TRUE);
  }
  if(fields->len)
  {
    g_ptr_array_sort(fields, _issue_compare);
    json_builder_set_member_name(b, "metadata_incomplete_fields");
    json_builder_begin_array(b);
    for(guint i = 0; i < fields->len; i++)
      json_builder_add_string_value(b, g_ptr_array_index(fields, i));
    json_builder_end_array(b);
  }
  g_ptr_array_free(fields, TRUE);
  json_builder_end_object(b);
}

void library_image_json(JsonBuilder *b, const dt_imgid_t imgid, const gboolean full)
{
  _image_json(b, imgid, full, NULL);
}

// every version of the file `imgid` belongs to, lowest first: darktable's
// duplicates, which the client calls virtual copies, but not an export's
// snapshots. import reads each "<name>_NN.<ext>.xmp" into its own row
// (image.c, _image_read_duplicates())
GList *library_image_versions(const dt_imgid_t imgid)
{
  GList *ids = NULL;
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT b.id FROM main.images AS a, main.images AS b"
                              " WHERE a.id = ?1 AND b.film_id = a.film_id AND b.filename = a.filename"
                              "   AND b.version < ?2"
                              " ORDER BY b.version",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, _SNAPSHOT_VERSION);
  while(sqlite3_step(stmt) == SQLITE_ROW)
    ids = g_list_prepend(ids, GINT_TO_POINTER(sqlite3_column_int(stmt, 0)));
  sqlite3_finalize(stmt);
  return g_list_reverse(ids);
}

static void _image_versions_json(JsonBuilder *b, const dt_imgid_t imgid, const char *path)
{
  const char *ext = strrchr(path, '.');
  const gboolean tiff = ext && (!g_ascii_strcasecmp(ext, ".tif") || !g_ascii_strcasecmp(ext, ".tiff"));
  GList *ids = library_image_versions(imgid);
  for(GList *l = ids; l; l = g_list_next(l))
  {
    const dt_imgid_t id = GPOINTER_TO_INT(l->data);
    if(tiff) library_refresh_changed(id);
    _image_json(b, id, TRUE, path);
  }
  g_list_free(ids);
}

// a version's own sidecars, with the duplicate suffix: its xmp, and its
// raster mask data when there is any
static void _version_sidecars(const dt_imgid_t imgid, JsonBuilder *b)
{
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  dt_image_path_append_version(imgid, path, sizeof(path));
  char data[PATH_MAX] = { 0 };
  dt_dtdata_path_for_image(path, data, sizeof(data));
  g_strlcat(path, ".xmp", sizeof(path));
  if(g_file_test(path, G_FILE_TEST_EXISTS)) json_builder_add_string_value(b, path);
  if(g_file_test(data, G_FILE_TEST_EXISTS)) json_builder_add_string_value(b, data);
}

// a new version of `src` carrying its edit, labels, metadata and keywords,
// with its own sidecar. darktable's lighttable does the same
// (libs/duplicate.c), but pastes through dt_image_synch_xmp(), a queued job
gboolean library_copy(const dt_imgid_t src, JsonBuilder *b, char **err)
{
  if(!dt_is_valid_imgid(src) || !dt_image_exists(src))
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  if(session_plugin_unreadable(src, err)) return FALSE;
  // the copy starts from the edit as the client sees it
  if(_s.open && _s.imgid == src && _s.unsaved && !_s.before && !session_save(err)) return FALSE;
  // an unedited original has no sidecar yet. without one, the next import
  // takes the copy's "_01" sidecar for the original's own and makes it
  // version 1 (image.c, _image_read_duplicates()). TRUE means it failed
  if(library_write_sidecar(src))
  {
    *err = g_strdup("could not write the XMP sidecar");
    return FALSE;
  }
  // numbered past any photo that has the copy's name, whose sidecar the
  // copy's would replace
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(src, path, sizeof(path), &from_cache);
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "SELECT max_version FROM main.images WHERE id = ?1", -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, src);
  int version = sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) + 1 : 1;
  sqlite3_finalize(stmt);
  while(_version_is_photo(path, version)) version++;
  const dt_imgid_t newid = dt_image_duplicate_with_version(src, version);
  if(!dt_is_valid_imgid(newid))
  {
    *err = g_strdup("could not create the copy");
    return FALSE;
  }
  dt_history_copy_and_paste_on_image(src, newid, FALSE, NULL, TRUE, TRUE, FALSE);
  if(library_write_sidecar(newid))
  {
    *err = g_strdup("could not write the copy's XMP sidecar");
    return FALSE;
  }
  json_builder_set_member_name(b, "image");
  library_image_json(b, newid, TRUE);
  return TRUE;
}

// takes a version out of the library and names its sidecars, for the
// client to move to the trash. the file itself stays for the other
// versions, so the last one is refused
gboolean library_remove_copy(const dt_imgid_t imgid, JsonBuilder *b, char **err)
{
  GList *ids = dt_is_valid_imgid(imgid) ? library_image_versions(imgid) : NULL;
  const guint n = g_list_length(ids);
  g_list_free(ids);
  if(n < 2)
  {
    *err = g_strdup(n ? "the only version of a photo cannot be removed" : "no such image");
    return FALSE;
  }
  if(_s.open && _s.imgid == imgid) session_close_session();
  session_snapshots_forget(imgid);
  json_builder_set_member_name(b, "files");
  json_builder_begin_array(b);
  _version_sidecars(imgid, b);
  json_builder_end_array(b);
  // the paths first: they need the row, which this removes
  dt_image_remove(imgid);
  return TRUE;
}

// the library's rows for a file deleted from disk, every version. a new file
// at the same path would otherwise import as the old row, rejected and with
// its edit, since dt_image_import() returns the row the film and name find
// (image.c, _image_import_internal()) and there is no sidecar left to read
gboolean library_forget(const dt_imgid_t imgid, char **err)
{
  GList *ids = dt_is_valid_imgid(imgid) ? library_image_versions(imgid) : NULL;
  if(!ids)
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  for(GList *l = ids; l; l = g_list_next(l))
  {
    const dt_imgid_t id = GPOINTER_TO_INT(l->data);
    if(_s.open && _s.imgid == id) session_close_session();
    session_snapshots_forget(id);
    dt_image_remove(id);
  }
  g_list_free(ids);
  return TRUE;
}

// Drop imported IDs under a moved folder. No filesystem calls are needed.
gboolean library_forget_folder(const char *path, char **err)
{
  if(!path || !*path)
  {
    *err = g_strdup("missing folder path");
    return FALSE;
  }
  sqlite3 *db = dt_database_get(darktable.db);
  sqlite3_stmt *stmt = NULL;
#ifdef G_OS_WIN32
#define FOLDER_MATCH "replace(folder, char(92), '/') = replace(?1, char(92), '/') OR " \
                     "substr(replace(folder, char(92), '/'), 1, length(?1) + 1) = replace(?1, char(92), '/') || '/'"
#else
#define FOLDER_MATCH "folder = ?1 OR substr(folder, 1, length(?1) + 1) = ?1 || '/'"
#endif
  if(sqlite3_prepare_v2(db, "SELECT id FROM main.images WHERE film_id IN "
                       "(SELECT id FROM main.film_rolls WHERE " FOLDER_MATCH ")", -1, &stmt, NULL) != SQLITE_OK)
  {
    *err = g_strdup(sqlite3_errmsg(db));
    return FALSE;
  }
  sqlite3_bind_text(stmt, 1, path, -1, SQLITE_TRANSIENT);
  GArray *ids = g_array_new(FALSE, FALSE, sizeof(dt_imgid_t));
  int step;
  while((step = sqlite3_step(stmt)) == SQLITE_ROW)
  {
    dt_imgid_t id = sqlite3_column_int(stmt, 0);
    g_array_append_val(ids, id);
  }
  sqlite3_finalize(stmt);
  if(step != SQLITE_DONE)
  {
    *err = g_strdup(sqlite3_errmsg(db));
    g_array_free(ids, TRUE);
    return FALSE;
  }
  for(guint i = 0; i < ids->len; i++)
  {
    const dt_imgid_t id = g_array_index(ids, dt_imgid_t, i);
    if(_s.open && _s.imgid == id) session_close_session();
    session_snapshots_forget(id);
    // the folder's hidden rows are listed too, and a snapshot's went with its photo
    if(dt_image_exists(id)) dt_image_remove(id);
  }
  g_array_free(ids, TRUE);
  if(sqlite3_prepare_v2(db, "DELETE FROM main.film_rolls WHERE (" FOLDER_MATCH ") AND "
                      "NOT EXISTS (SELECT 1 FROM main.images WHERE film_id = main.film_rolls.id)",
                      -1, &stmt, NULL) != SQLITE_OK)
  {
    *err = g_strdup(sqlite3_errmsg(db));
    return FALSE;
  }
  sqlite3_bind_text(stmt, 1, path, -1, SQLITE_TRANSIENT);
  step = sqlite3_step(stmt);
  sqlite3_finalize(stmt);
#undef FOLDER_MATCH
  if(step == SQLITE_DONE) return TRUE;
  *err = g_strdup(sqlite3_errmsg(db));
  return FALSE;
}

// every sidecar of the file `imgid` belongs to, all versions' and any left
// over, as darktable deletes with the file (control_jobs.c, _delete_job_run())
// the photo's xmp sidecars: file.ext.xmp and file_NN.ext.xmp. darktable's
// dt_image_find_duplicates() builds a glob() pattern from the file name, so
// a name with [ * ? or a backslash matches wrongly or not at all; the folder
// is listed and the names compared as they are
static GList *_find_xmp_sidecars(const char *image_path)
{
  GList *list = NULL;
  gchar *dir = g_path_get_dirname(image_path);
  gchar *base = g_path_get_basename(image_path);
  const char *dot = strrchr(base, '.');
  const size_t stem_len = dot ? (size_t)(dot - base) : strlen(base);
  gchar *tail = g_strconcat(dot ? dot : "", ".xmp", NULL);
  const size_t tail_len = strlen(tail);
  GDir *d = g_dir_open(dir, 0, NULL);
  const char *name;
  while(d && (name = g_dir_read_name(d)))
  {
    const size_t len = strlen(name);
    if(len < stem_len + tail_len || strncmp(name, base, stem_len) || strcmp(name + len - tail_len, tail))
      continue;
    const char *v = name + stem_len;
    const char *vend = name + len - tail_len;
    const gboolean version = v != vend;
    if(version)
    {
      // a version: "_" and at least two digits
      if(*v != '_' || vend - v < 3) continue;
      gboolean digits = TRUE;
      for(const char *c = v + 1; c < vend; c++)
        if(!g_ascii_isdigit(*c)) digits = FALSE;
      if(!digits) continue;
    }
    gchar *file = g_build_filename(dir, name, NULL);
    if(dt_util_test_image_file(file) && !(version && _has_own_photo(file))) list = g_list_prepend(list, file);
    else g_free(file);
  }
  if(d) g_dir_close(d);
  g_free(tail);
  g_free(base);
  g_free(dir);
  return g_list_sort(list, (GCompareFunc)g_strcmp0);
}

// a virtual copy is its sidecar, and an original with copies needs its own:
// without it the next import takes a copy's for the original's
static gboolean _sidecar_alone(const dt_imgid_t imgid, const char *path, const char *xmp)
{
  GList *versions = library_image_versions(imgid);
  GList *files = _find_xmp_sidecars(path);
  const gboolean alone = versions && !versions->next && files && !files->next
                         && !g_strcmp0(files->data, xmp);
  g_list_free(versions);
  g_list_free_full(files, g_free);
  return alone;
}

// the row's rating, labels, keywords, text fields, place and capture time as a
// fresh import reads them from the file (image.c, _image_import_internal())
static gboolean _metadata_as_imported(const dt_imgid_t imgid, const char *path)
{
  const char *clear[] = {
    "DELETE FROM main.meta_data WHERE id = ?1",
    "DELETE FROM main.color_labels WHERE imgid = ?1",
    "DELETE FROM main.harmony_guide WHERE imgid = ?1",
    "DELETE FROM main.tagged_images WHERE imgid = ?1 AND tagid NOT IN memory.darktable_tags"
  };
  gboolean cleared = TRUE;
  for(int k = 0; k < G_N_ELEMENTS(clear); k++)
  {
    sqlite3_stmt *stmt;
    DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db), clear[k], -1, &stmt, NULL);
    DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
    cleared &= sqlite3_step(stmt) == SQLITE_DONE;
    sqlite3_finalize(stmt);
  }
  gboolean read = FALSE;
  dt_image_t *img = cleared ? dt_image_cache_get(imgid, 'w') : NULL;
  if(img)
  {
    img->flags = (img->flags & ~(DT_VIEW_RATINGS_MASK | DT_IMAGE_REJECTED))
                 | dt_conf_get_int("ui_last/import_initial_rating");
    img->geoloc.latitude = img->geoloc.longitude = img->geoloc.elevation = NAN;
    read = !dt_exif_read(img, path);
    dt_image_cache_write_release(img, DT_IMAGE_CACHE_RELAXED);
  }
  return read;
}

// a text field's value, "" when there is none; caller frees
static char *_metadata_text(const dt_imgid_t imgid, const char *name)
{
  const int key = dt_metadata_get_keyid(name);
  GList *metadata = dt_metadata_get_list_id(imgid);
  char *value = NULL;
  for(const GList *entry = metadata; !value && entry && entry->next; entry = entry->next->next)
    if(atoi(entry->data) == key) value = g_strdup(entry->next->data);
  g_list_free_full(metadata, g_free);
  return value ? value : g_strdup("");
}

// the text fields Immage fills in on an edited photo (App.tsx, fillEditedMeta)
static const char *_automatic_fields[2][2] = {
  { "creator", "Xmp.dc.creator" },
  { "rights", "Xmp.dc.rights" },
};

// TRUE when importing the file again without its sidecar `xmp` would give the
// same photo: the sidecar is compared with one written for a scratch row that
// holds only what an import reads from the file, so a rating or a place the
// camera recorded does not count as the user's, and one the user cleared does.
// a field that holds what Immage fills in by itself (`automatic`) and that the
// file lacks does not count either; those are set in `filled`
static gboolean _sidecar_redundant(const dt_imgid_t imgid, const char *path, const char *xmp,
                                   JsonObject *automatic, gboolean filled[2])
{
  if(!_sidecar_alone(imgid, path, xmp)) return FALSE;
  // another program's "<name>.xmp" is imported when darktable's is missing
  gchar *stem = g_strdup(path);
  char *dot = strrchr(stem, '.');
  if(dot && !strchr(dot, G_DIR_SEPARATOR)) *dot = '\0';
  gchar *other = g_strconcat(stem, ".xmp", NULL);
  const gboolean foreign = g_file_test(other, G_FILE_TEST_EXISTS);
  g_free(other);
  g_free(stem);
  if(foreign) return FALSE;

  gchar *tmp = NULL;
  const int fd = g_file_open_tmp("immage-reset-XXXXXX.xmp", &tmp, NULL);
  if(fd < 0) return FALSE;
  close(fd);
  g_unlink(tmp);
  gboolean redundant = FALSE;
  const dt_imgid_t fresh = library_snapshot(imgid);
  if(dt_is_valid_imgid(fresh))
  {
    // copying the history to the scratch row marks it as edited
    dt_tag_detach_by_string("darktable|changed", fresh, FALSE, FALSE);
    const gboolean read = _metadata_as_imported(fresh, path);
    for(int k = 0; read && automatic && k < G_N_ELEMENTS(_automatic_fields); k++)
    {
      const char *value = json_object_get_string_member_with_default(automatic, _automatic_fields[k][0], "");
      g_autofree char *now = _metadata_text(imgid, _automatic_fields[k][1]);
      g_autofree char *file = _metadata_text(fresh, _automatic_fields[k][1]);
      filled[k] = *value && !*file && !strcmp(now, value);
      if(filled[k]) dt_metadata_set(fresh, _automatic_fields[k][1], value, FALSE);
    }
    redundant = read && !dt_exif_xmp_write(fresh, tmp, TRUE) && sidecar_adds_nothing(xmp, tmp);
    library_snapshot_remove(fresh);
  }
  g_unlink(tmp);
  g_free(tmp);
  return redundant;
}

// the metadata and the sidecar of a photo whose history was discarded.
// `options` (may be NULL) is the request's:
//   automatic      what Preferences adds to edited photos: "keywords" go, as
//                  the photo is no longer edited; "creator" and "rights" do
//                  not keep a sidecar that holds nothing else
//   drop_metadata  the sidecar goes with all it holds, except beside virtual
//                  copies
// otherwise the sidecar is removed when nothing but the edit was in it. it is
// written first, so a failure to compare or remove leaves a correct one.
// `dropped` gets the sidecar as it was when drop_metadata removed it, as
// other programs' entries are in no other place. TRUE means a failure, as
// library_write_sidecar()
gboolean library_write_reset_sidecar(const dt_imgid_t imgid, JsonObject *options, GBytes **dropped)
{
  // This wrapper has early returns before the inner write's attempt clear.
  // Never let those returns report the previous operation's error on this thread.
  library_sidecar_error_clear();
  JsonObject *automatic = options && json_object_has_member(options, "automatic")
                          && JSON_NODE_HOLDS_OBJECT(json_object_get_member(options, "automatic"))
    ? json_object_get_object_member(options, "automatic") : NULL;
  JsonArray *keywords = automatic && json_object_has_member(automatic, "keywords")
    ? json_object_get_array_member(automatic, "keywords") : NULL;
  for(guint k = 0; keywords && k < json_array_get_length(keywords); k++)
  {
    guint tagid = 0;
    if(dt_tag_exists(json_array_get_string_element(keywords, k), &tagid))
      dt_tag_detach(tagid, imgid, FALSE, FALSE);
  }
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  char xmp[PATH_MAX] = { 0 };
  g_strlcpy(xmp, path, sizeof(xmp));
  dt_image_path_append_version(imgid, xmp, sizeof(xmp));
  g_strlcat(xmp, ".xmp", sizeof(xmp));
  const gboolean drop = options && json_object_get_boolean_member_with_default(options, "drop_metadata", FALSE);
  gchar *data = NULL;
  gsize len = 0;
  if(drop && g_file_test(xmp, G_FILE_TEST_EXISTS) && !g_file_get_contents(xmp, &data, &len, NULL)) return TRUE;
  g_autoptr(GBytes) old = data ? g_bytes_new_take(data, len) : NULL;
  if(library_write_sidecar(imgid)) return TRUE;
  if(library_no_sidecars) return FALSE;
  if(drop && _sidecar_alone(imgid, path, xmp))
  {
    if(!_metadata_as_imported(imgid, path)) return TRUE;
    if(g_unlink(xmp)) return TRUE;
    if(dropped)
    {
      g_clear_pointer(dropped, g_bytes_unref);
      *dropped = g_steal_pointer(&old);
    }
    return FALSE;
  }
  gboolean filled[2] = { FALSE, FALSE };
  if(_sidecar_redundant(imgid, path, xmp, automatic, filled) && !g_unlink(xmp))
    for(int k = 0; k < G_N_ELEMENTS(_automatic_fields); k++)
      if(filled[k]) dt_metadata_set(imgid, _automatic_fields[k][1], "", FALSE);
  return FALSE;
}

// a snapshot leaves out the color harmony guide, which drop_metadata clears
void library_harmony_copy(const dt_imgid_t from, const dt_imgid_t to)
{
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "INSERT OR IGNORE INTO main.harmony_guide (imgid, type, rotation, width)"
                              " SELECT ?1, type, rotation, width FROM main.harmony_guide WHERE imgid = ?2",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, to);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, from);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);
}

static gboolean _has_tag(const GList *tags, const guint id)
{
  for(const GList *t = tags; t; t = g_list_next(t))
    if(((const dt_tag_t *)t->data)->id == id) return TRUE;
  return FALSE;
}

// undo of what library_write_reset_sidecar() took from the library, beyond the
// fields of library_preset_metadata(): the keywords that differ between the
// snapshots `before` and `after`, so ones added since stay, and darktable's
// other metadata. `dropped` goes back as the sidecar, which the caller then
// writes over
void library_reset_restore(const dt_imgid_t imgid, const dt_imgid_t before, const dt_imgid_t after,
                           GBytes *dropped)
{
  GList *old = NULL, *new = NULL;
  dt_tag_get_attached(before, &old, TRUE);
  dt_tag_get_attached(dt_is_valid_imgid(after) ? after : imgid, &new, TRUE);
  for(const GList *t = new; t; t = g_list_next(t))
    if(!_has_tag(old, ((dt_tag_t *)t->data)->id)) dt_tag_detach(((dt_tag_t *)t->data)->id, imgid, FALSE, FALSE);
  for(const GList *t = old; t; t = g_list_next(t))
    if(!_has_tag(new, ((dt_tag_t *)t->data)->id)) dt_tag_attach(((dt_tag_t *)t->data)->id, imgid, FALSE, FALSE);
  dt_tag_free_result(&old);
  dt_tag_free_result(&new);
  sqlite3_stmt *stmt;
  DT_DEBUG_SQLITE3_PREPARE_V2(dt_database_get(darktable.db),
                              "INSERT INTO main.meta_data (id, key, value)"
                              " SELECT ?1, key, value FROM main.meta_data WHERE id = ?2"
                              "    AND key NOT IN (SELECT key FROM main.meta_data WHERE id IN (?1, ?3))",
                              -1, &stmt, NULL);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 1, imgid);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 2, before);
  DT_DEBUG_SQLITE3_BIND_INT(stmt, 3, after);
  sqlite3_step(stmt);
  sqlite3_finalize(stmt);
  library_harmony_copy(before, imgid);
  if(!dropped) return;
  char xmp[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, xmp, sizeof(xmp), &from_cache);
  dt_image_path_append_version(imgid, xmp, sizeof(xmp));
  g_strlcat(xmp, ".xmp", sizeof(xmp));
  gsize len = 0;
  const char *data = g_bytes_get_data(dropped, &len);
  if(!g_file_test(xmp, G_FILE_TEST_EXISTS)) g_file_set_contents(xmp, data, len, NULL);
}

gboolean library_sidecars(const dt_imgid_t imgid, JsonBuilder *b, char **err)
{
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  json_builder_set_member_name(b, "files");
  json_builder_begin_array(b);
  GList *files = g_list_concat(_find_xmp_sidecars(path), dt_dtdata_find_all(path));
  // darktable's .dtdata search takes a numbered neighbor's too
  gchar *base = g_path_get_basename(path);
  gchar *own = g_strconcat(base, DT_DTDATA_EXT, NULL);
  for(GList *l = files; l; l = g_list_next(l))
  {
    gchar *name = g_path_get_basename(l->data);
    const gboolean neighbors = g_str_has_suffix(name, DT_DTDATA_EXT) && strcmp(name, own) && _has_own_photo(l->data);
    if(!neighbors && !session_snapshot_data(l->data)) json_builder_add_string_value(b, l->data);
    g_free(name);
  }
  g_free(own);
  g_free(base);
  g_list_free_full(files, g_free);
  json_builder_end_array(b);
  return TRUE;
}

static int _unpack_data(struct archive *in, struct archive *out)
{
  const void *buf;
  size_t size;
  la_int64_t offset;
  int r;
  while((r = archive_read_data_block(in, &buf, &size, &offset)) == ARCHIVE_OK)
    if(archive_write_data_block(out, buf, size, offset) < ARCHIVE_WARN) return ARCHIVE_FATAL;
  return r == ARCHIVE_EOF ? ARCHIVE_OK : r;
}

// a darktable model archive (.dtmodel, a zip) unpacked into `dir` with
// darktable's libarchive, as its own install does (src/common/ai_models.c,
// _extract_zip), so the app needs no unzip of the system's: an Arch install
// has none. the app checks the archive's sha256 first
gboolean library_unpack(const char *archive, const char *dir, char **err)
{
  if(!archive || !dir)
  {
    *err = g_strdup("unpack needs an archive and a folder");
    return FALSE;
  }
  if(g_mkdir_with_parents(dir, 0755))
  {
    *err = g_strdup_printf("cannot create %s", dir);
    return FALSE;
  }
  // ARCHIVE_EXTRACT_SECURE_SYMLINKS refuses a symlink anywhere in the path,
  // `dir`'s own included (macOS' /var, a home folder moved elsewhere), so
  // it is resolved first, as darktable's _canonical_path_utf8 does
#ifdef _WIN32
  wchar_t *wdir = g_utf8_to_utf16(dir, -1, NULL, NULL, NULL);
  wchar_t wreal[_MAX_PATH];
  gchar *real = wdir && _wfullpath(wreal, wdir, _MAX_PATH)
    ? g_utf16_to_utf8((gunichar2 *)wreal, -1, NULL, NULL, NULL) : NULL;
  g_free(wdir);
  if(!real) real = g_strdup(dir);
#else
  char *resolved = realpath(dir, NULL);
  gchar *real = g_strdup(resolved ? resolved : dir);
  free(resolved);
#endif
  struct archive *in = archive_read_new();
  archive_read_support_format_zip(in);
  struct archive *out = archive_write_disk_new();
  // no ARCHIVE_EXTRACT_SECURE_NOABSOLUTEPATHS: every path is absolute once
  // `dir` is put ahead of it, so an absolute entry is refused before that
  archive_write_disk_set_options(out, ARCHIVE_EXTRACT_TIME | ARCHIVE_EXTRACT_PERM
                                      | ARCHIVE_EXTRACT_SECURE_SYMLINKS
                                      | ARCHIVE_EXTRACT_SECURE_NODOTDOT);
  // libarchive's narrow paths are in the ANSI code page on Windows, and the
  // models folder is under the user's profile, whose name can be any
#ifdef _WIN32
  wchar_t *wpath = g_utf8_to_utf16(archive, -1, NULL, NULL, NULL);
  int r = wpath ? archive_read_open_filename_w(in, wpath, 10240) : ARCHIVE_FATAL;
  g_free(wpath);
#else
  int r = archive_read_open_filename(in, archive, 10240);
#endif
  const char *bad = NULL;
  struct archive_entry *entry;
  while(r == ARCHIVE_OK && (r = archive_read_next_header(in, &entry)) == ARCHIVE_OK)
  {
    const char *name = archive_entry_pathname_utf8(entry);
    if(!name || !name[0] || g_path_is_absolute(name))
    {
      bad = name ? name : "";
      break;
    }
    gchar *dest = g_build_filename(real, name, NULL);
#ifdef _WIN32
    wchar_t *wdest = g_utf8_to_utf16(dest, -1, NULL, NULL, NULL);
    archive_entry_copy_pathname_w(entry, wdest);
    g_free(wdest);
#else
    archive_entry_set_pathname(entry, dest);
#endif
    g_free(dest);
    r = archive_write_header(out, entry) < ARCHIVE_WARN ? ARCHIVE_FATAL : ARCHIVE_OK;
    if(r == ARCHIVE_OK && archive_entry_size(entry) > 0) r = _unpack_data(in, out);
    if(r == ARCHIVE_OK && archive_write_finish_entry(out) < ARCHIVE_WARN) r = ARCHIVE_FATAL;
  }
  if(bad)
    *err = g_strdup_printf("%s: refused the entry '%s'", archive, bad);
  else if(r != ARCHIVE_EOF)
    *err = g_strdup_printf("%s: %s", archive,
                           archive_error_string(out) ? archive_error_string(out)
                           : archive_error_string(in) ? archive_error_string(in) : "cannot unpack");
  archive_read_free(in);
  archive_write_free(out);
  g_free(real);
  return !*err;
}

static gboolean _is_sidecar(const char *name)
{
  const char *dot = strrchr(name, '.');
  return dot && !g_ascii_strcasecmp(dot, ".xmp");
}

// import every image of a folder (not its subfolders), sidecars muted
// the files of `dir`, as paths relative to `root`, and with `recursive`
// those of its subfolders too, each folder's after its own files. dot
// files and folders are left out, and so are sidecars
static GList *_folder_files(const char *root, const char *rel, const gboolean recursive, GList *out)
{
  gchar *dir = rel ? g_build_filename(root, rel, NULL) : g_strdup(root);
  GDir *d = g_dir_open(dir, 0, NULL);
  if(!d)
  {
    g_free(dir);
    return out;
  }
  GList *files = NULL, *subdirs = NULL;
  const char *name;
  while((name = g_dir_read_name(d)))
  {
    if(name[0] == '.' || _is_sidecar(name)) continue;
    gchar *path = g_build_filename(dir, name, NULL);
    gchar *child = rel ? g_build_filename(rel, name, NULL) : g_strdup(name);
    if(g_file_test(path, G_FILE_TEST_IS_DIR))
    {
      if(recursive) subdirs = g_list_prepend(subdirs, child); else g_free(child);
    }
    else
      files = g_list_prepend(files, child);
    g_free(path);
  }
  g_dir_close(d);
  g_free(dir);
  out = g_list_concat(out, g_list_sort(files, (GCompareFunc)g_ascii_strcasecmp));
  subdirs = g_list_sort(subdirs, (GCompareFunc)g_ascii_strcasecmp);
  for(GList *s = subdirs; s; s = g_list_next(s)) out = _folder_files(root, s->data, TRUE, out);
  g_list_free_full(subdirs, g_free);
  return out;
}

gboolean library_folder(const char *dir, const gboolean recursive, JsonBuilder *b, char **err)
{
  if(!g_file_test(dir, G_FILE_TEST_IS_DIR))
  {
    *err = g_strdup_printf("cannot read folder '%s'", dir);
    return FALSE;
  }
  GList *names = _folder_files(dir, NULL, recursive, NULL);

  json_builder_set_member_name(b, "images");
  json_builder_begin_array(b);
  for(GList *n = names; n; n = g_list_next(n))
  {
    gchar *path = g_build_filename(dir, n->data, NULL);
    // dt_image_import() refuses what darktable cannot read
    const dt_imgid_t imgid = g_file_test(path, G_FILE_TEST_IS_REGULAR) ? library_import(path) : NO_IMGID;
    if(dt_is_valid_imgid(imgid)) _image_versions_json(b, imgid, path);
    g_free(path);
  }
  json_builder_end_array(b);
  g_list_free_full(names, g_free);
  return TRUE;
}

// the folder read whose batch was queued last (its `job`), set by the
// request reader (_read_requests). a batch of another read stops before its
// next file: the import thread takes batches in turn, and an open photo
// waits on _import_lock, so a network share's batches left behind by a
// change of folder held up the next folder and photo for minutes. the
// newest rather than the highest, as the client's numbering restarts
gint64 library_import_latest = 0;

// a read of a network share can block for minutes (a half-dead SMB mount
// took 129 s on one file) and cannot be interrupted, and library_import() holds
// _import_lock while it reads, which held up every open photo and the next
// folder with it. so a file is first read for its first bytes, and its
// sidecar's, on a throwaway thread that is waited on for a while only; the
// import then finds both in the client's cache. a file that does not answer
// is skipped, and so is its folder for a while, as every file there waits
// the same way. the abandoned thread ends when the mount answers or fails
#define _PROBE_TIMEOUT_US (5 * G_USEC_PER_SEC)
#define _PROBE_QUARANTINE_US (30 * G_USEC_PER_SEC)

typedef struct _probe_t
{
  GMutex lock;
  GCond done;
  gboolean finished;
  gint refs;
  char *path;
  gint64 finished_at;
  drives_t *drive;     // the path's drive, kept from the start (drives.c)
  gboolean abandoned;  // the waiter gave up on it; under `lock`
} _probe_t;

static void _probe_unref(_probe_t *p)
{
  if(!g_atomic_int_dec_and_test(&p->refs)) return;
  g_mutex_clear(&p->lock);
  g_cond_clear(&p->done);
  g_free(p->path);
  g_free(p);
}

static void _probe_read(const char *path)
{
  drives_test_stall(path);
  FILE *f = g_fopen(path, "rb");
  if(!f) return;
  char buf[4096];
  if(fread(buf, 1, sizeof(buf), f)) {} // the bytes themselves are not used
  fclose(f);
}

static gpointer _probe_run(gpointer data)
{
  _probe_t *p = data;
  _probe_read(p->path);
  gchar *xmp = g_strconcat(p->path, ".xmp", NULL);
  _probe_read(xmp);
  g_free(xmp);
  eng_lock(&p->lock, ENG_LOCK_PROBE);
  p->finished_at = g_get_monotonic_time();
  p->finished = TRUE;
  const gboolean abandoned = p->abandoned;
  g_cond_signal(&p->done);
  eng_unlock(&p->lock, ENG_LOCK_PROBE);
  // the stuck read has returned: its drive may answer again
  if(abandoned) drives_unstuck(p->drive);
  _probe_unref(p);
  return NULL;
}

static GMutex _quarantine_lock;
static GHashTable *_quarantine = NULL; // folder -> monotonic time it is skipped until

static gboolean _folder_quarantined(const char *path)
{
  gchar *dir = g_path_get_dirname(path);
  const gint64 now = g_get_monotonic_time();
  eng_lock(&_quarantine_lock, ENG_LOCK_PROBE);
  if(!_quarantine) _quarantine = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
  const gint64 *until = g_hash_table_lookup(_quarantine, dir);
  const gboolean held = until && *until > now;
  eng_unlock(&_quarantine_lock, ENG_LOCK_PROBE);
  g_free(dir);
  return held;
}

static void _quarantine_folder(const char *path, const gint64 now)
{
  gchar *dir = g_path_get_dirname(path);
  gint64 *when = g_new(gint64, 1);
  *when = now + _PROBE_QUARANTINE_US;
  eng_lock(&_quarantine_lock, ENG_LOCK_PROBE);
  if(!_quarantine) _quarantine = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
  g_hash_table_replace(_quarantine, dir, when);
  eng_unlock(&_quarantine_lock, ENG_LOCK_PROBE);
}

// FALSE when the file did not answer within `timeout_us`, or its folder
// did not a moment ago
static gboolean _file_answers(const char *path, const gint64 timeout_us)
{
  drives_t *drive = drives_of(path);
  if(drives_held(drive)) return FALSE;
  gchar *dir = g_path_get_dirname(path);
  const gint64 now = g_get_monotonic_time();
  eng_lock(&_quarantine_lock, ENG_LOCK_PROBE);
  if(!_quarantine) _quarantine = g_hash_table_new_full(g_str_hash, g_str_equal, g_free, g_free);
  const gint64 *until = g_hash_table_lookup(_quarantine, dir);
  const gboolean held = until && *until > now;
  eng_unlock(&_quarantine_lock, ENG_LOCK_PROBE);
  if(held)
  {
    g_free(dir);
    return FALSE;
  }

  _probe_t *p = g_new0(_probe_t, 1);
  g_mutex_init(&p->lock);
  g_cond_init(&p->done);
  p->refs = 2; // this call and the thread
  p->path = g_strdup(path);
  p->drive = drive;
  GThread *t = g_thread_new("import-probe", _probe_run, p);
  g_thread_unref(t);

  const gint64 deadline = now + timeout_us;
  eng_lock(&p->lock, ENG_LOCK_PROBE);
  while(!p->finished && g_cond_wait_until(&p->done, &p->lock, deadline)) {}
  const gboolean answered = p->finished;
  // abandoned before stuck is counted, so a read that returns in between
  // still counts itself off (the count dips below zero for a moment)
  if(!answered) p->abandoned = TRUE;
  eng_unlock(&p->lock, ENG_LOCK_PROBE);
  if(!answered) drives_stuck(drive);
  _probe_unref(p);

  // a drive that can be held is, until the read returns (drives.c); only the
  // system disk's folders are skipped for a while instead
  if(!answered && !drive)
  {
    gint64 *when = g_new(gint64, 1);
    *when = g_get_monotonic_time() + _PROBE_QUARANTINE_US;
    eng_lock(&_quarantine_lock, ENG_LOCK_PROBE);
    g_hash_table_replace(_quarantine, dir, when); // takes `dir`
    eng_unlock(&_quarantine_lock, ENG_LOCK_PROBE);
    fprintf(stderr, "[engine] %s did not answer in %.1f s; skipped, as is its folder for %d s\n", path,
            timeout_us / 1e6, (int)(_PROBE_QUARANTINE_US / G_USEC_PER_SEC));
  }
  else
  {
    if(!answered)
      fprintf(stderr, "[engine] %s did not answer in %.1f s; skipped\n", path, timeout_us / 1e6);
    g_free(dir);
  }
  return answered;
}

// ORF metadata can be parsed before the serialized catalog import. A task's
// process-wide slot lasts until both the worker and the importing batch have
// released it, so completed results and abandoned reads remain bounded too.
// `_metadata_held` counts those a batch still holds: the reads a superseded
// batch left behind do not keep the next folder from its own workers.
#define _METADATA_SLOT_WAIT_US (5 * G_USEC_PER_SEC)
#define _METADATA_TIMEOUT_US (30 * G_USEC_PER_SEC)
typedef struct _metadata_task_t
{
  GMutex lock;
  GCond done;
  gboolean finished;
  gint refs;
  gint64 launched;
  gint64 finished_at;
  dt_exif_prefetch_t *prefetch;
  char *path;
  drives_t *drive;     // as _probe_t's
  gboolean abandoned;  // under `lock`
} _metadata_task_t;

static GMutex _metadata_lock;
static guint _metadata_live = 0;
static guint _metadata_held = 0;
// a batch waited _METADATA_SLOT_WAIT_US for a slot in vain; none waits again
// until a task has ended
static gboolean _metadata_full = FALSE;
static guint _metadata_limit = _THUMB_THREADS;

void library_metadata_threads(gint n)
{
  eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
  _metadata_limit = (guint)CLAMP(n, 1, _THUMB_THREADS_MAX);
  eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
}

static void _metadata_unref(_metadata_task_t *task)
{
  if(!g_atomic_int_dec_and_test(&task->refs)) return;
  dt_exif_prefetch_free(task->prefetch);
  g_free(task->path);
  g_cond_clear(&task->done);
  g_mutex_clear(&task->lock);
  eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
  _metadata_live--;
  _metadata_full = FALSE;
  eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
  g_free(task);
}

// the importing batch is done with it; a worker still reading keeps its own
// reference
static void _metadata_release(_metadata_task_t *task)
{
  eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
  _metadata_held--;
  eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
  _metadata_unref(task);
}

static gpointer _metadata_run(gpointer data)
{
  _metadata_task_t *task = data;
  _probe_read(task->path);
  gchar *xmp = g_strconcat(task->path, ".xmp", NULL);
  _probe_read(xmp);
  g_free(xmp);
  task->prefetch = dt_exif_prefetch_prepare(task->path);
  eng_lock(&task->lock, ENG_LOCK_PROBE);
  task->finished_at = g_get_monotonic_time();
  task->finished = TRUE;
  const gboolean abandoned = task->abandoned;
  g_cond_broadcast(&task->done);
  eng_unlock(&task->lock, ENG_LOCK_PROBE);
  if(abandoned) drives_unstuck(task->drive);
  _metadata_unref(task);
  return NULL;
}

// NULL means the strict process-wide bound is already occupied.
static _metadata_task_t *_metadata_start(const char *path, const guint batch_workers)
{
  drives_t *drive = drives_of(path);
  eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
  // A preference change applies to the next batch. In-flight batches retain
  // their snapshot, while this hard process cap includes abandoned workers.
  if(_metadata_live >= _THUMB_THREADS_MAX || _metadata_held >= batch_workers)
  {
    eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
    return NULL;
  }
  _metadata_live++;
  _metadata_held++;
  eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
  _metadata_task_t *task = g_new0(_metadata_task_t, 1);
  g_mutex_init(&task->lock);
  g_cond_init(&task->done);
  task->refs = 2; // importing batch and worker
  task->launched = g_get_monotonic_time();
  task->path = g_strdup(path);
  task->drive = drive;
  GThread *thread = g_thread_new("import-metadata", _metadata_run, task);
  g_thread_unref(thread);
  return task;
}

typedef enum _metadata_wait_result_t
{
  METADATA_READY,
  METADATA_TIMEOUT,
  METADATA_CANCELLED
} _metadata_wait_result_t;

static _metadata_wait_result_t _metadata_wait(_metadata_task_t *task, const gint64 job)
{
  const gint64 deadline = task->launched + _METADATA_TIMEOUT_US;
  for(;;)
  {
    eng_lock(&task->lock, ENG_LOCK_PROBE);
    if(task->finished)
    {
      const gboolean ready = task->finished_at <= deadline;
      eng_unlock(&task->lock, ENG_LOCK_PROBE);
      return ready ? METADATA_READY : METADATA_TIMEOUT;
    }
    const gint64 now = g_get_monotonic_time();
    if(now >= deadline)
    {
      // as in _file_answers: abandoned first, then counted stuck
      task->abandoned = TRUE;
      eng_unlock(&task->lock, ENG_LOCK_PROBE);
      drives_stuck(task->drive);
      return METADATA_TIMEOUT;
    }
    g_cond_wait_until(&task->done, &task->lock, MIN(deadline, now + 50 * 1000));
    eng_unlock(&task->lock, ENG_LOCK_PROBE);
    if(job)
    {
      eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
      const gboolean cancelled = library_import_latest != job;
      eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
      if(cancelled) return METADATA_CANCELLED;
    }
  }
}

// a slot for the file the batch is at: the reads earlier batches left behind
// may fill the process-wide cap for a moment, and a file skipped then would be
// missing from the grid. NULL when none came free, or once `job` is superseded
static _metadata_task_t *_metadata_wait_slot(const char *path, const guint workers, const gint64 job,
                                             gboolean *superseded)
{
  const gint64 deadline = g_get_monotonic_time() + _METADATA_SLOT_WAIT_US;
  for(;;)
  {
    _metadata_task_t *task = _metadata_start(path, workers);
    if(task) return task;
    eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
    if(g_get_monotonic_time() >= deadline) _metadata_full = TRUE;
    const gboolean full = _metadata_full;
    eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
    if(full) return NULL;
    if(job)
    {
      eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
      *superseded = library_import_latest != job;
      eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
      if(*superseded) return NULL;
    }
    g_usleep(20 * 1000);
  }
}

// import these files, as library_folder() does a folder's: the client lists the
// folder itself and sends it in batches, so it can show its progress. with
// a `job`, a batch stops once a newer read's is queued; with a `budget` (ms),
// once that has passed, after a file at least. `done` is how many of the
// files it went through, so the client sends the rest again
void library_import_files(JsonObject *req, JsonBuilder *b, const gboolean background)
{
  eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
  const guint workers = _metadata_limit;
  eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
  JsonArray *files = json_object_has_member(req, "files") ? json_object_get_array_member(req, "files") : NULL;
  const gint64 job = json_object_get_int_member_with_default(req, "job", 0);
  const gint64 budget = json_object_get_int_member_with_default(req, "budget", 0) * 1000;
  const gint64 probe = json_object_get_int_member_with_default(req, "probe_ms", _PROBE_TIMEOUT_US / 1000) * 1000;
  const gint64 start = g_get_monotonic_time();
  const guint n = files ? json_array_get_length(files) : 0;
  guint k = 0;
  JsonArray *skipped = json_array_new();
  GPtrArray *silent = g_ptr_array_new();
  GPtrArray *held = g_ptr_array_new(); // drives_t *, each once
  _metadata_task_t **tasks = g_new0(_metadata_task_t *, n);
  gboolean *staged = g_new0(gboolean, n);
    gboolean stop_metadata = FALSE;
  json_builder_set_member_name(b, "images");
  json_builder_begin_array(b);
  for(; k < n; k++)
  {
    if(job)
    {
      eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
      const gboolean superseded = library_import_latest != job;
      eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
      if(superseded) break;
    }
    if(budget && k && g_get_monotonic_time() - start >= budget) break;
    if(background) engine_background_yield();

    // Keep a fixed horizon of prepared ORFs. The task cap includes completed
    // results until their serial import consumes and releases them.
    if(!stop_metadata)
    {
      const guint end = MIN(n, k + workers);
      for(guint j = k; j < end; j++)
      {
        if(staged[j]) continue;
        staged[j] = TRUE;
        const char *next = json_array_get_string_element(files, j);
        if(!next || _is_sidecar(next) || !dt_exif_prefetch_supported(next)
           || drives_path_held(next) || !g_file_test(next, G_FILE_TEST_IS_REGULAR)
           || _folder_quarantined(next)) continue;
        tasks[j] = _metadata_start(next, workers);
      }
    }

    const char *path = json_array_get_string_element(files, k);
    if(!path || _is_sidecar(path)) continue;
    // before the stat below, which a stuck drive would hold
    drives_t *stuck = drives_path_held(path);
    if(stuck)
    {
      g_ptr_array_add(silent, (gpointer)path);
      if(!g_ptr_array_find(held, stuck, NULL)) g_ptr_array_add(held, stuck);
      continue;
    }
    GStatBuf st;
    if(g_stat(path, &st))
    {
      const int error = errno;
      // The drive may have been held while this stat waited. Save errno first:
      // the hold check and its logging may run other library calls.
      if((stuck = drives_path_held(path)))
      {
        g_ptr_array_add(silent, (gpointer)path);
        if(!g_ptr_array_find(held, stuck, NULL)) g_ptr_array_add(held, stuck);
      }
      else if(error == ENOENT || error == ENOTDIR)
      {
        gchar *name = g_path_get_basename(path);
        json_array_add_string_element(skipped, name);
        g_free(name);
      }
      else
      {
        // Permission, symlink-loop and other I/O errors say the file was not
        // answered, not that it is absent or unsupported.
        g_ptr_array_add(silent, (gpointer)path);
      }
      continue;
    }
    if(!S_ISREG(st.st_mode))
    {
      // g_stat follows links, so a link to a regular photo still imports.
      gchar *name = g_path_get_basename(path);
      json_array_add_string_element(skipped, name);
      g_free(name);
      continue;
    }
    dt_imgid_t imgid = NO_IMGID;
    if(dt_exif_prefetch_supported(path))
    {
      _metadata_task_t *task = tasks[k];
      if(!task && !stop_metadata && !_folder_quarantined(path))
      {
        // A global slot may have opened after this file was staged.
        gboolean superseded = FALSE;
        task = _metadata_wait_slot(path, workers, job, &superseded);
        if(superseded) break;
        tasks[k] = task;
      }
      if(!task)
      {
        // If the global cap stays busy with still-running abandoned tasks, do
        // not turn the bounded pipeline into a synchronous metadata read.
        g_ptr_array_add(silent, (gpointer)path);
      }
      else
      {
        const _metadata_wait_result_t wait_result = _metadata_wait(task, job);
        if(wait_result == METADATA_CANCELLED)
        {
          g_ptr_array_add(silent, (gpointer)path);
          _metadata_release(task);
          tasks[k] = NULL;
          break;
        }
        if(wait_result == METADATA_TIMEOUT)
        {
          stop_metadata = TRUE;
          // a task given up on holds its drive (drives.c); one that came back
          // late, or one on the system disk, has its folder skipped instead.
          // `abandoned` is only set by this thread, in _metadata_wait
          const gboolean holds = task->drive && task->abandoned;
          if(!holds) _quarantine_folder(path, g_get_monotonic_time());
          if(holds)
            fprintf(stderr, "[engine] metadata for %s did not answer in %.1f s; skipped, as is its drive\n",
                    path, _METADATA_TIMEOUT_US / 1e6);
          else
            fprintf(stderr, "[engine] metadata for %s did not answer in %.1f s; skipped, as is its folder for %d s\n",
                    path, _METADATA_TIMEOUT_US / 1e6, (int)(_PROBE_QUARANTINE_US / G_USEC_PER_SEC));
          g_ptr_array_add(silent, (gpointer)path);
          for(guint j = k + 1; j < n; j++)
          {
            if(tasks[j]) _metadata_release(tasks[j]);
            tasks[j] = NULL;
          }
        }
        else
        {
          if(job)
          {
            eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
            const gboolean cancelled = library_import_latest != job;
            eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
            if(cancelled)
            {
              g_ptr_array_add(silent, (gpointer)path);
              _metadata_release(task);
              tasks[k] = NULL;
              break;
            }
          }
          if(!task->prefetch || _folder_quarantined(path))
            g_ptr_array_add(silent, (gpointer)path);
          else
          {
            dt_exif_prefetch_set(task->prefetch);
            imgid = library_import(path);
            dt_exif_prefetch_set(NULL);
          }
        }
        _metadata_release(task); // the importing batch; a timed-out worker still owns its reference
        tasks[k] = NULL;
      }
    }
    else
    {
      const gboolean answered = _file_answers(path, probe);
      if(!answered) g_ptr_array_add(silent, (gpointer)path);
      else
      {
        imgid = library_import(path);
      }
    }
    if(dt_is_valid_imgid(imgid)) _image_versions_json(b, imgid, path);
    else if((stuck = drives_path_held(path)))
    {
      // its drive was held while this file waited (library_import refused it)
      if(!g_ptr_array_find(silent, path, NULL)) g_ptr_array_add(silent, (gpointer)path);
      if(!g_ptr_array_find(held, stuck, NULL)) g_ptr_array_add(held, stuck);
    }
    else if(!g_ptr_array_find(silent, path, NULL))
    {
      gchar *name = g_path_get_basename(path);
      json_array_add_string_element(skipped, name);
      g_free(name);
    }
  }
  for(guint j = 0; j < n; j++) if(tasks[j]) _metadata_release(tasks[j]);
  g_free(tasks);
  g_free(staged);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "skipped");
  JsonNode *names = json_node_new(JSON_NODE_ARRAY);
  json_node_take_array(names, skipped);
  json_builder_add_value(b, names);
  json_builder_set_member_name(b, "unanswered");
  json_builder_begin_array(b);
  for(guint i = 0; i < silent->len; i++) json_builder_add_string_value(b, g_ptr_array_index(silent, i));
  json_builder_end_array(b);
  g_ptr_array_free(silent, TRUE);
  // the drives skipped as not answering (drives.c), so the client can stop
  // asking for their photos for a while
  json_builder_set_member_name(b, "held");
  json_builder_begin_array(b);
  for(guint i = 0; i < held->len; i++)
    json_builder_add_string_value(b, drives_mount(g_ptr_array_index(held, i)));
  json_builder_end_array(b);
  g_ptr_array_free(held, TRUE);
  json_builder_set_member_name(b, "done");
  json_builder_add_int_value(b, k);
  fprintf(stderr, "[engine] imported %u of %u in %.0f ms%s\n", k, n,
          (g_get_monotonic_time() - start) / 1000.0, k < n ? " (stopped)" : "");
}

// a tagged `import` runs here rather than in the main loop, so a folder
// is read while the photo is edited and rendered, as darktable's own
// import runs as a job beside its views (control/jobs/control_jobs.c).
// one thread: _import_lock already keeps imports apart, and a batch's
// reply is its progress
GThreadPool *library_import_pool = NULL;
static GMutex _import_pool_lock;

// an import the user waits on (a folder read, a photo opened or browsed)
// before queued `background` ones (Smart search, previews rendered ahead,
// thumbnails off screen), which a slow share's would otherwise keep from
// the one import thread; equal ranks keep their arrival order
static gint _import_rank(JsonParser *parser)
{
  JsonObject *req = json_node_get_object(json_parser_get_root(parser));
  return json_object_get_boolean_member_with_default(req, "background", FALSE) ? 1 : 0;
}

gint library_import_order(gconstpointer a, gconstpointer b, gpointer user_data)
{
  return _import_rank((JsonParser *)a) - _import_rank((JsonParser *)b);
}

void library_import_run(gpointer data, gpointer user_data)
{
  JsonParser *parser = data;
  FILE *out = user_data;
  JsonObject *req = json_node_get_object(json_parser_get_root(parser));
  // the import's own time, not its wait in the queue: the client tells a
  // slow drive by it (engine.rs, Slow)
  const gint64 started = g_get_monotonic_time();
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, json_object_get_int_member(req, "tag"));
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, TRUE);
  library_import_files(req, b, TRUE);
  json_builder_set_member_name(b, "ms");
  json_builder_add_int_value(b, (g_get_monotonic_time() - started) / 1000);
  json_builder_end_object(b);
  engine_reply(out, b);
  g_object_unref(b);
  g_object_unref(parser);
}

// the request reader's answer to an import whose every file is on a held
// drive (drives.c), so it is not queued behind the import thread, which may
// itself be stuck on that drive. FALSE, with `b` untouched, otherwise
gboolean library_import_held_reply(JsonObject *req, JsonBuilder *b)
{
  JsonArray *files = json_object_has_member(req, "files") ? json_object_get_array_member(req, "files") : NULL;
  const guint n = files ? json_array_get_length(files) : 0;
  if(!n) return FALSE;
  GPtrArray *held = g_ptr_array_new();
  for(guint i = 0; i < n; i++)
  {
    drives_t *d = drives_path_held(json_array_get_string_element(files, i));
    if(!d)
    {
      g_ptr_array_free(held, TRUE);
      return FALSE;
    }
    if(!g_ptr_array_find(held, d, NULL)) g_ptr_array_add(held, d);
  }
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, json_object_get_int_member_with_default(req, "tag", 0));
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, TRUE);
  json_builder_set_member_name(b, "images");
  json_builder_begin_array(b);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "unanswered");
  json_builder_begin_array(b);
  for(guint i = 0; i < n; i++)
  {
    const char *path = json_array_get_string_element(files, i);
    if(path && !_is_sidecar(path)) json_builder_add_string_value(b, path);
  }
  json_builder_end_array(b);
  json_builder_set_member_name(b, "held");
  json_builder_begin_array(b);
  for(guint i = 0; i < held->len; i++) json_builder_add_string_value(b, drives_mount(g_ptr_array_index(held, i)));
  json_builder_end_array(b);
  json_builder_set_member_name(b, "done");
  json_builder_add_int_value(b, n);
  g_ptr_array_free(held, TRUE);
  return TRUE;
}

// the request reader's answer to a thumb or analysis_preview whose `path`
// (sent by the client for this) is on a held drive. FALSE otherwise
gboolean library_thumb_held_reply(JsonObject *req, JsonBuilder *b)
{
  const char *path = json_object_get_string_member_with_default(req, "path", NULL);
  drives_t *d = path ? drives_path_held(path) : NULL;
  if(!d) return FALSE;
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, json_object_get_int_member_with_default(req, "tag", 0));
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, FALSE);
  json_builder_set_member_name(b, "error");
  gchar *msg = g_strdup_printf("%s is not answering: its drive or network share may be disconnected", drives_mount(d));
  json_builder_add_string_value(b, msg);
  g_free(msg);
  json_builder_set_member_name(b, "held");
  json_builder_begin_array(b);
  json_builder_add_string_value(b, drives_mount(d));
  json_builder_end_array(b);
  return TRUE;
}

// FALSE once the pool has stopped; the request then gets no reply
gboolean library_import_queue(JsonParser *parser)
{
  eng_lock(&_import_pool_lock, ENG_LOCK_POOL);
  const gboolean queued = library_import_pool != NULL;
  if(queued) g_thread_pool_push(library_import_pool, parser, NULL);
  eng_unlock(&_import_pool_lock, ENG_LOCK_POOL);
  return queued;
}

gboolean library_import_metadata_pending(void)
{
  eng_lock(&_metadata_lock, ENG_LOCK_PROBE);
  const gboolean pending = _metadata_live > 0;
  eng_unlock(&_metadata_lock, ENG_LOCK_PROBE);
  return pending;
}

// before darktable's caches go: the batch under way finishes, those
// waiting are dropped
void library_import_wait(void)
{
  eng_lock(&_import_pool_lock, ENG_LOCK_POOL);
  GThreadPool *pool = library_import_pool;
  library_import_pool = NULL;
  eng_unlock(&_import_pool_lock, ENG_LOCK_POOL);
  if(pool) g_thread_pool_free(pool, TRUE, TRUE);
}

// Analysis renders in an independent develop, always sRGB. Original means
// upstream history_end=0, not export metadata's history=false option.
gboolean library_analysis_preview(const dt_imgid_t imgid, const char *subject, const char *out, char **err)
{
  if(g_strcmp0(subject, "original") && g_strcmp0(subject, "edited"))
  { *err = g_strdup("invalid analysis subject"); return FALSE; }
  JsonObject *req = json_object_new();
  json_object_set_string_member(req, "out", out);
  json_object_set_string_member(req, "format", "jpeg");
  json_object_set_string_member(req, "color_space", "srgb");
  json_object_set_int_member(req, "quality", 85);
  json_object_set_int_member(req, "long_edge", 1024);
  json_object_set_boolean_member(req, "draft", TRUE);
  json_object_set_boolean_member(req, "transient", TRUE);
  json_object_set_boolean_member(req, "analysis_original", !g_strcmp0(subject, "original"));
  const gboolean ok = export_export(imgid, req, err);
  json_object_unref(req);
  // a file darktable could read but not decode gets its own error, so Smart
  // search can stop retrying it (search_analysis.rs) while a failed read, a
  // missing file, memory or a failed write are tried again later. the load
  // status is the one the full mipmap load just recorded (mipmap_cache.c)
  if(!ok)
  {
    const dt_image_t *img = dt_image_cache_get(imgid, 'r');
    const dt_imageio_retval_t status = img ? img->load_status : DT_IMAGEIO_OK;
    if(img) dt_image_cache_read_release(img);
    if(status == DT_IMAGEIO_LOAD_FAILED || status == DT_IMAGEIO_UNSUPPORTED_FORMAT
       || status == DT_IMAGEIO_UNSUPPORTED_CAMERA || status == DT_IMAGEIO_UNSUPPORTED_FEATURE
       || status == DT_IMAGEIO_FILE_CORRUPTED || status == DT_IMAGEIO_UNRECOGNIZED)
    {
      g_free(*err);
      *err = g_strdup_printf("cannot decode image %d (status %d)", imgid, (int)status);
    }
  }
  return ok;
}

// Decode the primary image. Images with an ICC profile or a non-sRGB EXIF
// color space use the existing color-managed render path.
static uint8_t *_decode_fit_jpeg(const char *path, const int size, int32_t *width, int32_t *height)
{
  dt_imageio_jpeg_t jpg;
  if(dt_imageio_jpeg_read_header(path, &jpg)) return NULL;

  const dt_colorspaces_color_profile_type_t space = dt_imageio_jpeg_read_color_space(&jpg);
  gboolean supported = (space == DT_COLORSPACE_SRGB || space == DT_COLORSPACE_DISPLAY)
                       && (jpg.dinfo.jpeg_color_space == JCS_RGB || jpg.dinfo.jpeg_color_space == JCS_YCbCr);
  for(jpeg_saved_marker_ptr marker = jpg.dinfo.marker_list; supported && marker; marker = marker->next)
    if(marker->marker == JPEG_APP0 + 2 && marker->data_length >= sizeof("ICC_PROFILE")
       && !memcmp(marker->data, "ICC_PROFILE", sizeof("ICC_PROFILE")))
      supported = FALSE;

  if(supported)
  {
    for(unsigned int denom = 8; denom >= 2; denom /= 2)
      if((MAX(jpg.width, jpg.height) + denom - 1) / denom >= (unsigned int)size)
      {
        jpg.dinfo.scale_num = 1;
        jpg.dinfo.scale_denom = denom;
        break;
      }
    jpg.width = (jpg.width + jpg.dinfo.scale_denom - 1) / jpg.dinfo.scale_denom;
    jpg.height = (jpg.height + jpg.dinfo.scale_denom - 1) / jpg.dinfo.scale_denom;
    uint8_t *pixels = dt_alloc_align_uint8((size_t)4 * jpg.width * jpg.height);
    if(pixels)
    {
      if(dt_imageio_jpeg_read(&jpg, pixels))
      {
        dt_free_align(pixels);
        return NULL;
      }
      *width = jpg.width;
      *height = jpg.height;
      return pixels;
    }
  }
  jpeg_destroy_decompress(&jpg.dinfo);
  fclose(jpg.f);
  return NULL;
}

// Keep native detail when the source is already smaller than Fit.
static gboolean _source_preview(const dt_imgid_t imgid, const int size, const gboolean camera_preview,
                                const char *out,
                                JsonBuilder *b, char **err)
{
  const dt_image_t *image = dt_image_cache_get(imgid, 'r');
  const gboolean raw = image && dt_image_is_raw(image);
  if(image) dt_image_cache_read_release(image);
  if(!raw && (size == 0 || camera_preview)) return FALSE;
  if(!camera_preview && dt_image_altered(imgid)) return FALSE;

  char path[PATH_MAX] = { 0 };
  gboolean from_cache = TRUE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  if(!*path) return FALSE;

  uint8_t *pixels = NULL;
  int32_t width = 0, height = 0;
  if(raw)
  {
    dt_colorspaces_color_profile_type_t space;
    if(dt_imageio_large_thumbnail(path, &pixels, &width, &height, &space) || space != DT_COLORSPACE_SRGB)
    {
      dt_free_align(pixels);
      return FALSE;
    }
  }
  else
  {
    const char *ext = strrchr(path, '.');
    if(!ext || (g_ascii_strcasecmp(ext, ".jpg") && g_ascii_strcasecmp(ext, ".jpeg")
                && g_ascii_strcasecmp(ext, ".jpe")))
      return FALSE;
    pixels = _decode_fit_jpeg(path, size, &width, &height);
  }
  if(!pixels || width <= 0 || height <= 0)
  {
    dt_free_align(pixels);
    return FALSE;
  }

  const dt_image_orientation_t orientation = dt_image_get_orientation(imgid);
  int32_t max_width = orientation & ORIENTATION_SWAP_XY ? height : width;
  int32_t max_height = orientation & ORIENTATION_SWAP_XY ? width : height;
  if(size > 0)
  {
    max_width = MIN(max_width, size);
    max_height = MIN(max_height, size);
  }
  else
  {
    // size zero is 100% inspection: compare views scale it as the photo's own
    // pixels, so a camera preview smaller than the processed photo would be
    // drawn too small (and soft); render the photo instead, and bring a
    // larger one down to the processed size
    int fw = 0, fh = 0;
    dt_image_get_final_size(imgid, &fw, &fh);
    if(fw <= 0 || fh <= 0 || MAX(max_width, max_height) < MAX(fw, fh))
    {
      dt_free_align(pixels);
      return FALSE;
    }
    max_width = MIN(max_width, fw);
    max_height = MIN(max_height, fh);
  }
  uint8_t *oriented = dt_alloc_align_uint8((size_t)4 * max_width * max_height);
  if(!oriented)
  {
    dt_free_align(pixels);
    *err = g_strdup("preview allocation failed");
    return FALSE;
  }
  uint32_t w, h;
  dt_iop_flip_and_zoom_8(pixels, width, height, oriented, max_width, max_height, orientation, &w, &h);
  dt_free_align(pixels);
  if(!w || !h)
  {
    dt_free_align(oriented);
    return FALSE;
  }
  const gboolean ok = engine_transient_write(out, oriented, (size_t)4 * w * h, NULL, 0);
  dt_free_align(oriented);
  if(!ok)
  {
    *err = g_strdup("could not write preview");
    return FALSE;
  }
  json_builder_set_member_name(b, "width"); json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height"); json_builder_add_int_value(b, h);
  json_builder_set_member_name(b, "source"); json_builder_add_string_value(b, raw ? "embedded" : "jpeg");
  return TRUE;
}

// Convert a non-sRGB thumbnail (such as an embedded Adobe RGB preview) into
// sRGB in place; the webview and disk thumbnail cache expect sRGB bytes.
static gboolean _thumb_to_srgb(uint8_t *rgba, const int width, const int height,
                               const dt_colorspaces_color_profile_type_t color_space)
{
  dt_colorspaces_t *cp = darktable.color_profiles;
  if(!cp) return FALSE;
  pthread_rwlock_rdlock(&cp->xprofile_lock);
  const dt_colorspaces_color_profile_t *in
    = dt_colorspaces_get_profile(color_space, "", DT_PROFILE_DIRECTION_ANY);
  const dt_colorspaces_color_profile_t *srgb
    = dt_colorspaces_get_profile(DT_COLORSPACE_SRGB, "", DT_PROFILE_DIRECTION_ANY);
  cmsHTRANSFORM xform = in && srgb
    ? cmsCreateTransform(in->profile, TYPE_RGBA_8, srgb->profile, TYPE_RGBA_8,
                         INTENT_PERCEPTUAL, cmsFLAGS_BLACKPOINTCOMPENSATION)
    : NULL;
  pthread_rwlock_unlock(&cp->xprofile_lock);
  if(!xform) return FALSE;
  for(int y = 0; y < height; y++)
  {
    uint8_t *row = rgba + (size_t)4 * width * y;
    cmsDoTransform(xform, row, row, width);
  }
  cmsDeleteTransform(xform);
  return TRUE;
}

// the camera's JPEG of a raw as sRGB, 4 bytes a pixel, for dt_free_align():
// the file `beside` it, or with NULL the largest preview inside it, neither
// turned. NULL when there is none, or its color is of a space not known here
uint8_t *library_camera_jpeg(const char *raw, const char *beside, int *width, int *height)
{
  uint8_t *pixels = NULL;
  dt_colorspaces_color_profile_type_t space = DT_COLORSPACE_NONE;
  if(beside)
  {
    dt_imageio_jpeg_t jpg;
    if(dt_imageio_jpeg_read_header(beside, &jpg)) return NULL;
    space = dt_imageio_jpeg_read_color_space(&jpg);
    pixels = dt_alloc_align_uint8((size_t)4 * jpg.width * jpg.height);
    if(!pixels)
    {
      jpeg_destroy_decompress(&jpg.dinfo);
      fclose(jpg.f);
      return NULL;
    }
    *width = jpg.width;
    *height = jpg.height;
    if(dt_imageio_jpeg_read(&jpg, pixels))
    {
      dt_free_align(pixels);
      return NULL;
    }
  }
  else
  {
    int32_t w = 0, h = 0;
    if(dt_imageio_large_thumbnail(raw, &pixels, &w, &h, &space))
    {
      dt_free_align(pixels);
      return NULL;
    }
    *width = w;
    *height = h;
  }
  // untagged is sRGB
  if(space == DT_COLORSPACE_SRGB || space == DT_COLORSPACE_DISPLAY || space == DT_COLORSPACE_NONE) return pixels;
  if(space == DT_COLORSPACE_ADOBERGB && _thumb_to_srgb(pixels, *width, *height, space)) return pixels;
  dt_free_align(pixels);
  return NULL;
}

// The thumbnail buffer is 8-bit RGBA; report its color space.
gboolean library_thumb(const dt_imgid_t imgid, const int size, const gboolean proof,
                       const gboolean prefer_source, const gboolean camera_preview, const char *out,
                       JsonBuilder *b, char **err)
{
  if(size == 0 || (size > 0 && (prefer_source || camera_preview) && !proof))
  {
    if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
    { *err = g_strdup("no such image"); return FALSE; }
    if(_source_preview(imgid, size, size > 0 && camera_preview, out, b, err)) return TRUE;
    if(*err) return FALSE;
  }

  if(session_plugin_unreadable(imgid, err)) return FALSE;

  // Size zero requests native-resolution inspection independently of the editor.
  if(size == 0)
  {
    JsonObject *req = json_object_new();
    json_object_set_string_member(req, "out", out);
    json_object_set_string_member(req, "format", "jpeg");
    json_object_set_string_member(req, "color_space", "srgb");
    json_object_set_int_member(req, "quality", 85);
    json_object_set_boolean_member(req, "transient", TRUE);
    json_object_set_int_member(req, "long_edge", 0);
    const gboolean ok = export_export(imgid, req, err);
    json_object_unref(req);
    json_builder_set_member_name(b, "encoding"); json_builder_add_string_value(b, "jpeg");
    json_builder_set_member_name(b, "source"); json_builder_add_string_value(b, "rendered");
    return ok;
  }
  const dt_mipmap_size_t mip = dt_mipmap_cache_get_matching_size(size, size);
  dt_mipmap_buffer_t buf;
  dt_mipmap_cache_get(&buf, imgid, mip, DT_MIPMAP_BLOCKING, 'r');
  const gboolean cached = buf.buf && buf.width > 0 && buf.height > 0;
  uint8_t *preview = NULL;
  int32_t width = buf.width, height = buf.height;
  dt_colorspaces_color_profile_type_t color_space = buf.color_space;
  if(!cached)
  {
    dt_mipmap_cache_release(&buf);
    // Some DNGs have unsupported RAW/compression data and a readable small
    // preview. Use that if the normal mipmap/render path failed. An edited
    // photo must never silently show a preview without its edits.
    char path[PATH_MAX] = { 0 };
    gboolean from_cache = TRUE;
    dt_image_full_path(imgid, path, sizeof(path), &from_cache);
    const int target = CLAMP(size, 1, 256);
    if(dt_image_altered(imgid) || !*path
       || (dt_imageio_thumbnail(path, &preview, &width, &height, &color_space, target)
           && (target == 1 || dt_imageio_thumbnail(path, &preview, &width, &height, &color_space, 1))))
    {
      *err = g_strdup_printf("no thumbnail for image %d", imgid);
      return FALSE;
    }
    const dt_image_orientation_t orientation = dt_image_get_orientation(imgid);
    const int32_t max_width = orientation & ORIENTATION_SWAP_XY ? height : width;
    const int32_t max_height = orientation & ORIENTATION_SWAP_XY ? width : height;
    uint8_t *oriented = dt_alloc_align_uint8((size_t)4 * width * height);
    if(!oriented)
    {
      dt_free_align(preview);
      *err = g_strdup("could not allocate thumbnail preview");
      return FALSE;
    }
    uint32_t oriented_width, oriented_height;
    dt_iop_flip_and_zoom_8(preview, width, height, oriented, max_width, max_height,
                           orientation, &oriented_width, &oriented_height);
    width = oriented_width;
    height = oriented_height;
    dt_free_align(preview);
    preview = oriented;
  }
  const uint8_t *pixels = cached ? buf.buf : preview;
  // soft proofing and non-sRGB embedded thumbnails (e.g. Adobe RGB) need a
  // writable copy, as the mipmap cache's buffer is shared; output is sRGB
  const gboolean needs_srgb = !proof
    && color_space != DT_COLORSPACE_SRGB
    && color_space != DT_COLORSPACE_DISPLAY
    && color_space != DT_COLORSPACE_NONE;
  const size_t bytes = (size_t)4 * width * height;
  uint8_t *copy = (proof || needs_srgb) ? g_try_malloc(bytes) : NULL;
  if(copy) memcpy(copy, pixels, bytes);
  const gboolean converted = copy
    && (proof ? print_proof_pixels(copy, width, height, color_space)
              : _thumb_to_srgb(copy, width, height, color_space));
  const gboolean ok = engine_transient_write(out, converted ? copy : pixels, bytes, NULL, 0);
  g_free(copy);
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, width);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, height);
  json_builder_set_member_name(b, "color_space");
  json_builder_add_int_value(b, converted ? DT_COLORSPACE_SRGB : color_space);
  if(cached) dt_mipmap_cache_release(&buf);
  dt_free_align(preview);
  if(!ok) *err = g_strdup_printf("could not write '%s'", out);
  return ok;
}

GThreadPool *library_thumb_pool = NULL;
static GMutex _thumb_lock;

// a thumbnail already in darktable's memory cache needs no read of the file
static gboolean _thumb_in_memory(const dt_imgid_t imgid, const int size)
{
  if(size <= 0) return FALSE;
  dt_mipmap_buffer_t buf = { 0 };
  buf.size = DT_MIPMAP_NONE; // a miss leaves it unset, and release reads it
  dt_mipmap_cache_get(&buf, imgid, dt_mipmap_cache_get_matching_size(size, size), DT_MIPMAP_TESTLOCK, 'r');
  const gboolean there = buf.buf && buf.width > 0 && buf.height > 0;
  dt_mipmap_cache_release(&buf);
  return there;
}

// NULL when the photo may be read for a thumbnail or analysis preview, or
// why not: its drive is held (drives.c), or its file did not answer the
// probe, which may hold the drive. a stuck decode cannot be abandoned, so
// a stuck drive's photos are not started at all. the system disk is never
// probed here, so it works as before
//
// `answered`: the file may be read now, the system disk's or one that
// answered the probe, so whether it changed can be checked. a thumbnail in
// memory is served without the probe, unless `recheck`: the app's own
// thumbnail of the photo missed because its file or sidecar changed
static char *_thumb_unanswered(const dt_imgid_t imgid, const int size, const gboolean plain,
                               const gboolean recheck, JsonBuilder *b, gboolean *answered)
{
  *answered = FALSE;
  if(!dt_is_valid_imgid(imgid)) return NULL;
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  drives_t *drive = *path ? drives_of(path) : NULL;
  if(!drive)
  {
    *answered = *path != '\0';
    return NULL;
  }
  if(!drives_held(drive))
  {
    const gboolean in_memory = plain && _thumb_in_memory(imgid, size);
    if(in_memory && !recheck && !_stamp_unsure(imgid)) return NULL;
    if(_file_answers(path, _PROBE_TIMEOUT_US))
    {
      *answered = TRUE;
      return NULL;
    }
    if(in_memory) return NULL;
  }
  if(drives_held(drive))
  {
    json_builder_set_member_name(b, "held");
    json_builder_begin_array(b);
    json_builder_add_string_value(b, drives_mount(drive));
    json_builder_end_array(b);
    return g_strdup_printf("%s is not answering: its drive or network share may be disconnected", drives_mount(drive));
  }
  return g_strdup_printf("%s is not answering", path);
}

// foreground (the lightbox's photo) before grid thumbnails and metadata,
// those before analysis previews; equal ranks keep their arrival order
static gint _thumb_rank(JsonParser *parser)
{
  JsonObject *req = json_node_get_object(json_parser_get_root(parser));
  if(!g_strcmp0(json_object_get_string_member_with_default(req, "cmd", ""), "analysis_preview")) return 2;
  return json_object_get_boolean_member_with_default(req, "foreground", FALSE) ? 0 : 1;
}

gint library_thumb_order(gconstpointer a, gconstpointer b, gpointer user_data)
{
  return _thumb_rank((JsonParser *)a) - _thumb_rank((JsonParser *)b);
}

// from a job's push to its end; the main loop reads it (_give_back_after_work)
static gint _thumbs_queued = 0;

gint library_thumbs_queued(void)
{
  return g_atomic_int_get(&_thumbs_queued);
}

// whether the edit in the library is the one in the photo's sidecar, by the
// hash darktable keeps of it (history, module order and masks) in both. an
// import takes the sidecar's and a save writes it, so they differ only while
// another program's or computer's save has not been read here, or a save of
// this one's is still to come. `differs`: both have one, and not the same
static gboolean _edit_in_sidecar(const dt_imgid_t imgid, gboolean *differs)
{
  *differs = FALSE;
  char path[PATH_MAX] = { 0 };
  gboolean from_cache = FALSE;
  dt_image_full_path(imgid, path, sizeof(path), &from_cache);
  if(!*path) return FALSE;
  dt_image_path_append_version(imgid, path, sizeof(path));
  gchar *sidecar = g_strconcat(path, ".xmp", NULL), *xmp = NULL;
  const gboolean read = g_file_get_contents(sidecar, &xmp, NULL, NULL);
  g_free(sidecar);
  if(!read) return FALSE;

  dt_history_hash_values_t hash = { 0 };
  dt_history_hash_read(imgid, &hash);
  const char *name = "darktable:history_current_hash=\"";
  const char *theirs = strstr(xmp, name);
  gboolean same = FALSE;
  if(theirs && hash.current && hash.current_len > 0)
  {
    theirs += strlen(name);
    GString *ours = g_string_new(NULL);
    for(int i = 0; i < hash.current_len; i++) g_string_append_printf(ours, "%02x", hash.current[i]);
    g_string_append_c(ours, '"');
    same = g_str_has_prefix(theirs, ours->str);
    *differs = !same;
    g_string_free(ours, TRUE);
  }
  dt_history_hash_free(&hash);
  g_free(xmp);
  return same;
}

void library_thumb_run(gpointer data, gpointer user_data)
{
  JsonParser *parser = data;
  FILE *out = user_data;
  JsonObject *req = json_node_get_object(json_parser_get_root(parser));
  // a foreground request is waited on, so it does not give way to the main loop
  if(!json_object_get_boolean_member_with_default(req, "foreground", FALSE)) engine_background_yield();
  const char *dest = json_object_get_string_member_with_default(req, "out", NULL);
  char *err = NULL;
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, json_object_get_int_member(req, "tag"));
  const char *cmd = json_object_get_string_member_with_default(req, "cmd", "");
  const gboolean analysis = !g_strcmp0(cmd, "analysis_preview");
  const gboolean metadata = !g_strcmp0(cmd, "meta");
  const gboolean rendered = analysis || !g_strcmp0(cmd, "thumb");
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  gboolean ok = FALSE;
  gboolean answered = FALSE;
  if(!g_strcmp0(cmd, "enhance_recipe"))
    ok = enhance_recipe_run(req, b, &err);
  else if(!g_strcmp0(cmd, "removal_masks"))
    ok = removals_masks_run(req, b, &err);
  else if(metadata)
  {
    if(dt_is_valid_imgid(imgid) && dt_image_exists(imgid))
    {
      json_builder_set_member_name(b, "image");
      library_image_json(b, imgid, TRUE);
      ok = TRUE;
    }
    else err = g_strdup("no such image");
  }
  else if(dest && (err = _thumb_unanswered(imgid, analysis ? 0 : json_object_get_int_member_with_default(req, "size", 256),
                                           !analysis && !json_object_get_boolean_member_with_default(req, "proof", FALSE)
                                           && !json_object_get_boolean_member_with_default(req, "prefer_source", FALSE)
                                           && !json_object_get_boolean_member_with_default(req, "camera_preview", FALSE),
                                           json_object_get_boolean_member_with_default(req, "recheck", FALSE), b, &answered)))
    ok = FALSE;
  else if(dest)
  {
    // the old pixels still in use (the photo open or exporting): the app
    // shows this thumbnail but does not keep it,
    // or served from memory unchecked, after a recheck its drive did not answer
    gboolean stale = answered ? !library_refresh_changed(imgid)
                              : json_object_get_boolean_member_with_default(req, "recheck", FALSE);
    // asked when the thumbnail may be shared with other computers: it has to
    // be of the edit in the sidecar. looked at before the render; the app
    // drops it when the sidecar changes from then on
    const gboolean shareable = json_object_get_boolean_member_with_default(req, "shareable", FALSE);
    gboolean differs = FALSE;
    const gboolean saved = shareable && _edit_in_sidecar(imgid, &differs);
    stale |= differs;
    if(shareable && !dt_history_hash_is_mipmap_synced(imgid))
    {
      // an import that reads a sidecar again leaves the pixels of the edit
      // before it. marked before the render, so an edit during it unmarks it
      dt_mipmap_cache_remove(imgid);
      dt_history_hash_set_mipmap(imgid);
    }
    if(stale)
    {
      json_builder_set_member_name(b, "stale");
      json_builder_add_boolean_value(b, TRUE);
    }
    if(analysis)
      ok = library_analysis_preview(imgid, json_object_get_string_member_with_default(req, "subject", ""), dest, &err);
    else
      ok = library_thumb(imgid, json_object_get_int_member_with_default(req, "size", 256),
                         json_object_get_boolean_member_with_default(req, "proof", FALSE),
                         json_object_get_boolean_member_with_default(req, "prefer_source", FALSE),
                         json_object_get_boolean_member_with_default(req, "camera_preview", FALSE), dest, b, &err);
    if(ok && shareable) engine_add_bool(b, "shareable", saved && !stale && !files_edit_needs_file(imgid));
  }
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, ok);
  if(!ok)
  {
    json_builder_set_member_name(b, "error");
    json_builder_add_string_value(b, err ? err : "no output file");
  }
  json_builder_end_object(b);
  engine_reply(out, b);
  g_object_unref(b);
  g_free(err);
  g_object_unref(parser);
  if(rendered) engine_trim_later();
  g_atomic_int_dec_and_test(&_thumbs_queued);
}

// FALSE once the pool has stopped; the request then gets no reply
gboolean library_thumb_queue(JsonParser *parser)
{
  eng_lock(&_thumb_lock, ENG_LOCK_POOL);
  const gboolean queued = library_thumb_pool != NULL;
  if(queued)
  {
    g_atomic_int_inc(&_thumbs_queued);
    g_thread_pool_push(library_thumb_pool, parser, NULL);
  }
  eng_unlock(&_thumb_lock, ENG_LOCK_POOL);
  return queued;
}

// before darktable's caches go: the thumbnails under way finish, those
// waiting are dropped
void library_thumb_wait(void)
{
  eng_lock(&_thumb_lock, ENG_LOCK_POOL);
  GThreadPool *pool = library_thumb_pool;
  library_thumb_pool = NULL;
  eng_unlock(&_thumb_lock, ENG_LOCK_POOL);
  if(pool) g_thread_pool_free(pool, TRUE, TRUE);
}

void library_thumb_threads(gint n)
{
  eng_lock(&_thumb_lock, ENG_LOCK_POOL);
  if(library_thumb_pool) g_thread_pool_set_max_threads(library_thumb_pool, n, NULL);
  eng_unlock(&_thumb_lock, ENG_LOCK_POOL);
}

// Copy only fields that can participate in a preset, without reading the
// original file or its EXIF again. The returned object owns its members.
JsonObject *library_preset_metadata(const dt_imgid_t imgid)
{
  JsonObject *result = json_object_new();
  GList *metadata = dt_metadata_get_list_id(imgid);
  for(size_t k = 0; k < G_N_ELEMENTS(library_meta_keys); k++)
  {
    const int key = dt_metadata_get_keyid(library_meta_keys[k][1]);
    const char *value = "";
    for(const GList *entry = metadata; entry && entry->next; entry = entry->next->next)
      if(atoi(entry->data) == key) { value = entry->next->data; break; }
    json_object_set_string_member(result, library_meta_keys[k][0], value);
  }
  g_list_free_full(metadata, g_free);
  const dt_image_t *image = dt_image_cache_get(imgid, 'r');
  if(image)
  {
    json_object_set_int_member(result, "rating", image->flags & DT_VIEW_RATINGS_MASK);
    json_object_set_boolean_member(result, "rejected", (image->flags & DT_IMAGE_REJECTED) != 0);
    dt_image_cache_read_release(image);
  }
  json_object_set_int_member(result, "labels", dt_colorlabels_get_labels(imgid));
  char datetime[DT_DATETIME_LENGTH] = { 0 };
  dt_image_get_datetime(imgid, datetime);
  json_object_set_string_member(result, "capture_time", datetime);
  dt_image_geoloc_t geo = { NAN, NAN, NAN };
  dt_image_get_location(imgid, &geo);
  if(isfinite(geo.latitude) && isfinite(geo.longitude))
  {
    JsonObject *location = json_object_new();
    json_object_set_double_member(location, "latitude", geo.latitude);
    json_object_set_double_member(location, "longitude", geo.longitude);
    if(isfinite(geo.elevation)) json_object_set_double_member(location, "elevation", geo.elevation);
    json_object_set_object_member(result, "location", location);
  }
  else json_object_set_null_member(result, "location");
  return result;
}

// darktable treats one star and reject as toggles: applying either to a photo
// that already has it clears it. a request says what the photo is to have
static void _set_rating(const dt_imgid_t imgid, const int rating)
{
  if(dt_ratings_get(imgid) != rating) dt_ratings_apply_on_image(imgid, rating, FALSE, FALSE, FALSE);
}

// rating (0-5), rejected, labels (bit mask: red 1, yellow 2, green 4, blue
// 8, purple 16) and the text fields; whatever the request names is set, and
// the sidecar written
static gboolean _metadata_set(const dt_imgid_t imgid, JsonObject *req, const gboolean restoring, char **err)
{
  if(!dt_is_valid_imgid(imgid))
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  const char *capture = json_object_get_string_member_with_default(req, "capture_time", NULL);
  if(capture && !restoring)
  {
    GTimeZone *tz = g_time_zone_new_utc();
    GDateTime *date = dt_datetime_exif_to_gdatetime(capture, tz);
    g_time_zone_unref(tz);
    char canonical[DT_DATETIME_LENGTH] = { 0 };
    if(date)
    {
      dt_datetime_gdatetime_to_exif(canonical, sizeof(canonical), date);
      g_date_time_unref(date);
    }
    if(!*canonical || strcmp(canonical, capture))
    { *err = g_strdup("invalid capture time"); return FALSE; }
  }
  if(json_object_has_member(req, "location"))
  {
    dt_image_geoloc_t geo = { NAN, NAN, NAN };
    if(!JSON_NODE_HOLDS_NULL(json_object_get_member(req, "location")))
    {
      JsonNode *node = json_object_get_member(req, "location");
      JsonObject *location = JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
      JsonNode *lat = location ? json_object_get_member(location, "latitude") : NULL;
      JsonNode *lon = location ? json_object_get_member(location, "longitude") : NULL;
      if(!lat || !lon || !JSON_NODE_HOLDS_VALUE(lat) || !JSON_NODE_HOLDS_VALUE(lon)
         || (json_node_get_value_type(lat) != G_TYPE_DOUBLE && json_node_get_value_type(lat) != G_TYPE_INT64)
         || (json_node_get_value_type(lon) != G_TYPE_DOUBLE && json_node_get_value_type(lon) != G_TYPE_INT64))
      {
        *err = g_strdup("location needs numeric latitude and longitude");
        return FALSE;
      }
      geo.latitude = json_node_get_double(lat);
      geo.longitude = json_node_get_double(lon);
      if(!isfinite(geo.latitude) || !isfinite(geo.longitude)
         || fabs(geo.latitude) > 90 || fabs(geo.longitude) > 180)
      {
        *err = g_strdup("latitude must be between -90 and 90, longitude between -180 and 180");
        return FALSE;
      }
      dt_image_geoloc_t previous;
      dt_image_get_location(imgid, &previous);
      // moving a pin invalidates an elevation measured at the previous position
      if(restoring)
        geo.elevation = json_object_get_double_member_with_default(location, "elevation", NAN);
      else if(previous.latitude == geo.latitude && previous.longitude == geo.longitude)
        geo.elevation = previous.elevation;
    }
    dt_image_set_location(imgid, &geo, FALSE, FALSE);
  }
  if(json_object_has_member(req, "rejected") && json_object_get_boolean_member(req, "rejected"))
  {
    if(restoring && json_object_has_member(req, "rating"))
      _set_rating(imgid, CLAMP(json_object_get_int_member(req, "rating"), 0, 5));
    _set_rating(imgid, DT_VIEW_REJECT);
  }
  else if(json_object_has_member(req, "rating") || json_object_has_member(req, "rejected"))
  {
    int r = 0;
    if(json_object_has_member(req, "rating"))
      r = CLAMP(json_object_get_int_member(req, "rating"), 0, 5);
    else
    {
      // un-reject alone: dt_ratings_get() answers "rejected" for a rejected
      // photo, which would write 0 stars; keep the ones the flag sits beside
      dt_image_t *img = dt_image_cache_get(imgid, 'r');
      if(img)
      {
        r = img->flags & DT_VIEW_RATINGS_MASK;
        dt_image_cache_read_release(img);
      }
    }
    _set_rating(imgid, r);
  }
  if(json_object_has_member(req, "labels"))
  {
    const int mask = json_object_get_int_member(req, "labels");
    dt_colorlabels_remove_all_labels(imgid);
    for(int c = 0; c < 5; c++)
      if(mask & (1 << c)) dt_colorlabels_set_label(imgid, c);
  }
  for(size_t k = 0; k < G_N_ELEMENTS(library_meta_keys); k++)
    if(json_object_has_member(req, library_meta_keys[k][0]))
    {
      dt_metadata_set(imgid, library_meta_keys[k][1],
                      json_object_get_string_member(req, library_meta_keys[k][0]), FALSE);
      if(!strcmp(library_meta_keys[k][0], "notes")
         && dt_metadata_get_keyid("Xmp.darktable.notes") != (uint32_t)-1)
        dt_metadata_set(imgid, "Xmp.darktable.notes", "", FALSE);
    }
  if(capture)
  {
    GList *images = g_list_append(NULL, GINT_TO_POINTER(imgid));
    dt_image_set_datetime(images, capture, FALSE);
    g_list_free(images);
    if(_s.open && _s.imgid == imgid) dt_datetime_exif_to_img(&_s.dev.image_storage, capture);
  }
  // TRUE means it failed
  if(_write_sidecar_location(imgid, json_object_has_member(req, "location"), FALSE))
  {
    *err = g_strdup(library_sidecar_error());
    return FALSE;
  }
  return TRUE;
}

gboolean library_meta_set(const dt_imgid_t imgid, JsonObject *req, char **err)
{
  return _metadata_set(imgid, req, FALSE, err);
}

gboolean library_preset_metadata_restore(const dt_imgid_t imgid, JsonObject *req, char **err)
{
  return _metadata_set(imgid, req, TRUE, err);
}

#define LOCATION_COORDINATE_TOLERANCE 0.000001

static gboolean _location_present(const dt_image_geoloc_t *geo)
{
  return isfinite(geo->latitude) && isfinite(geo->longitude);
}

static double _longitude_distance(const double a, const double b)
{
  double d = fmod(a - b, 360.0);
  if(d > 180.0) d -= 360.0;
  else if(d < -180.0) d += 360.0;
  return fabs(d);
}

static gboolean _same_location_coordinates(const dt_image_geoloc_t *a, const gboolean a_present,
                                           const dt_image_geoloc_t *b, const gboolean b_present)
{
  if(a_present != b_present) return FALSE;
  if(!a_present) return TRUE;
  return fabs(a->latitude - b->latitude) <= LOCATION_COORDINATE_TOLERANCE
      && _longitude_distance(a->longitude, b->longitude) <= LOCATION_COORDINATE_TOLERANCE;
}

static gboolean _same_full_location(const dt_image_geoloc_t *a, const gboolean a_present,
                                    const dt_image_geoloc_t *b, const gboolean b_present)
{
  if(!_same_location_coordinates(a, a_present, b, b_present)) return FALSE;
  if(!a_present) return TRUE;
  const gboolean a_elevation = isfinite(a->elevation);
  const gboolean b_elevation = isfinite(b->elevation);
  if(a_elevation != b_elevation) return FALSE;
  return !a_elevation || a->elevation == b->elevation;
}

// Read a nullable engine geolocation. Elevation is optional on input and is
// restored only for restoring writes; a moved pin otherwise loses the old elevation.
static gboolean _location_argument(JsonObject *req, const char *name, dt_image_geoloc_t *geo,
                                   gboolean *present, char **err)
{
  *geo = (dt_image_geoloc_t){ NAN, NAN, NAN };
  JsonNode *node = json_object_get_member(req, name);
  if(!node)
  {
    *err = g_strdup_printf("location_set needs %s", name);
    return FALSE;
  }
  if(JSON_NODE_HOLDS_NULL(node))
  {
    *present = FALSE;
    return TRUE;
  }
  JsonObject *location = JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
  JsonNode *lat = location ? json_object_get_member(location, "latitude") : NULL;
  JsonNode *lon = location ? json_object_get_member(location, "longitude") : NULL;
  if(!lat || !lon || !JSON_NODE_HOLDS_VALUE(lat) || !JSON_NODE_HOLDS_VALUE(lon)
     || (json_node_get_value_type(lat) != G_TYPE_DOUBLE && json_node_get_value_type(lat) != G_TYPE_INT64)
     || (json_node_get_value_type(lon) != G_TYPE_DOUBLE && json_node_get_value_type(lon) != G_TYPE_INT64))
  {
    *err = g_strdup_printf("%s needs numeric latitude and longitude", name);
    return FALSE;
  }
  geo->latitude = json_node_get_double(lat);
  geo->longitude = json_node_get_double(lon);
  if(!isfinite(geo->latitude) || !isfinite(geo->longitude)
     || fabs(geo->latitude) > 90 || fabs(geo->longitude) > 180)
  {
    *err = g_strdup("latitude must be between -90 and 90, longitude between -180 and 180");
    return FALSE;
  }
  JsonNode *elevation = json_object_get_member(location, "elevation");
  if(elevation && !JSON_NODE_HOLDS_NULL(elevation))
  {
    if(!JSON_NODE_HOLDS_VALUE(elevation)
       || (json_node_get_value_type(elevation) != G_TYPE_DOUBLE && json_node_get_value_type(elevation) != G_TYPE_INT64))
    {
      *err = g_strdup_printf("%s elevation must be numeric or null", name);
      return FALSE;
    }
    geo->elevation = json_node_get_double(elevation);
    if(!isfinite(geo->elevation))
    {
      *err = g_strdup_printf("%s elevation must be finite or null", name);
      return FALSE;
    }
  }
  *present = TRUE;
  return TRUE;
}

static void _location_reply_value(JsonBuilder *b, const char *name, const dt_image_geoloc_t *geo,
                                  const gboolean present)
{
  json_builder_set_member_name(b, name);
  if(!present)
  {
    json_builder_add_null_value(b);
    return;
  }
  json_builder_begin_object(b);
  engine_add_double(b, "latitude", geo->latitude);
  engine_add_double(b, "longitude", geo->longitude);
  json_builder_set_member_name(b, "elevation");
  if(isfinite(geo->elevation)) json_builder_add_double_value(b, geo->elevation);
  else json_builder_add_null_value(b);
  json_builder_end_object(b);
}

// One photo, with the expected value checked before any mutation. The first
// comparison makes repeating a successful write harmless; the second rejects
// a target whose location changed after its draft was made.
gboolean library_location_set(const dt_imgid_t imgid, JsonObject *req, JsonBuilder *b, char **err)
{
  if(!dt_is_valid_imgid(imgid))
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  dt_image_geoloc_t expected, after;
  gboolean expected_present, after_present;
  if(!_location_argument(req, "expected", &expected, &expected_present, err)
     || !_location_argument(req, "after", &after, &after_present, err)) return FALSE;
  const gboolean restoring = json_object_get_boolean_member_with_default(req, "restoring", FALSE);
  const gboolean force = json_object_get_boolean_member_with_default(req, "force", FALSE);
  dt_image_geoloc_t previous = { NAN, NAN, NAN };
  dt_image_get_location(imgid, &previous);
  const gboolean previous_present = _location_present(&previous);
  // Ordinary repeats compare coordinates only; Undo also needs the requested
  // elevation (including null) to be present before it can be called unchanged.
  const gboolean unchanged = restoring
    ? _same_full_location(&previous, previous_present, &after, after_present)
    : _same_location_coordinates(&previous, previous_present, &after, after_present);
  if(unchanged)
  {
    engine_add_string(b, "outcome", "unchanged");
    _location_reply_value(b, "before", &previous, previous_present);
    _location_reply_value(b, "after", &previous, previous_present);
    return TRUE;
  }
  if(!_same_location_coordinates(&previous, previous_present, &expected, expected_present))
  {
    engine_add_string(b, "outcome", "conflict");
    _location_reply_value(b, "current", &previous, previous_present);
    return TRUE;
  }
  if(library_no_sidecars && !force)
  {
    // Do not mutate the library and then claim a write which this engine
    // intentionally skipped. The request reached the engine, but was not attempted.
    engine_add_string(b, "outcome", "not_attempted");
    engine_add_string(b, "reason", "sidecar writes are disabled by --no-sidecars");
    _location_reply_value(b, "before", &previous, previous_present);
    _location_reply_value(b, "after", &previous, previous_present);
    return TRUE;
  }
  dt_image_geoloc_t next = { NAN, NAN, NAN };
  if(after_present)
  {
    next.latitude = after.latitude;
    next.longitude = after.longitude;
    if(restoring) next.elevation = after.elevation;
  }
  dt_image_set_location(imgid, &next, FALSE, FALSE);
  if(_s.open && _s.imgid == imgid)
    memcpy(&_s.dev.image_storage.geoloc, &next, sizeof(next));
  if(_write_sidecar_location(imgid, TRUE, force))
  {
    dt_image_set_location(imgid, &previous, FALSE, FALSE);
    if(_s.open && _s.imgid == imgid)
      memcpy(&_s.dev.image_storage.geoloc, &previous, sizeof(previous));
    engine_add_string(b, "outcome", "failed");
    engine_add_string(b, "reason", "could not write the XMP sidecar");
    _location_reply_value(b, "before", &previous, previous_present);
    _location_reply_value(b, "after", &previous, previous_present);
    return TRUE;
  }
  engine_add_string(b, "outcome", "applied");
  _location_reply_value(b, "before", &previous, previous_present);
  _location_reply_value(b, "after", &next, after_present);
  return TRUE;
}

// validate the whole batch before changing anything; stale times also protect undo
gboolean library_capture_times(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonArray *entries = json_object_get_array_member(req, "entries");
  if(!entries || !json_array_get_length(entries))
  {
    *err = g_strdup("no capture times supplied");
    return FALSE;
  }
  GHashTable *seen = g_hash_table_new(g_direct_hash, g_direct_equal);
  for(guint k = 0; k < json_array_get_length(entries); k++)
  {
    JsonObject *entry = json_array_get_object_element(entries, k);
    const dt_imgid_t imgid = json_object_get_int_member_with_default(entry, "imgid", 0);
    const char *before = json_object_get_string_member_with_default(entry, "before", "");
    const char *after = json_object_get_string_member_with_default(entry, "after", "");
    char current[DT_DATETIME_LENGTH] = { 0 }, canonical[DT_DATETIME_LENGTH] = { 0 };
    if(dt_is_valid_imgid(imgid)) dt_image_get_datetime(imgid, current);
    GTimeZone *tz = g_time_zone_new_utc();
    GDateTime *date = dt_datetime_exif_to_gdatetime(after, tz);
    g_time_zone_unref(tz);
    if(date) dt_datetime_gdatetime_to_exif(canonical, sizeof(canonical), date);
    if(date) g_date_time_unref(date);
    if(!*current || strcmp(current, before) || strcmp(canonical, after))
    {
      g_hash_table_unref(seen);
      *err = g_strdup_printf("image %d has an invalid or changed capture time; reopen the dialog", imgid);
      return FALSE;
    }
    if(!g_hash_table_add(seen, GINT_TO_POINTER(imgid)))
    {
      g_hash_table_unref(seen);
      *err = g_strdup("duplicate image in capture time batch");
      return FALSE;
    }
  }
  g_hash_table_unref(seen);
  json_builder_set_member_name(b, "updates");
  json_builder_begin_array(b);
  for(guint k = 0; k < json_array_get_length(entries); k++)
  {
    JsonObject *entry = json_array_get_object_element(entries, k);
    const dt_imgid_t imgid = json_object_get_int_member(entry, "imgid");
    const char *before = json_object_get_string_member(entry, "before");
    const char *after = json_object_get_string_member(entry, "after");
    GList *imgs = g_list_append(NULL, GINT_TO_POINTER(imgid));
    dt_image_set_datetime(imgs, after, FALSE);
    const gboolean failed = library_write_sidecar(imgid);
    if(failed) dt_image_set_datetime(imgs, before, FALSE);
    g_list_free(imgs);
    if(_s.open && _s.imgid == imgid)
      dt_datetime_exif_to_img(&_s.dev.image_storage, failed ? before : after);
    json_builder_begin_object(b);
    json_builder_set_member_name(b, "imgid");
    json_builder_add_int_value(b, imgid);
    engine_add_string(b, "before", before);
    engine_add_string(b, "after", failed ? before : after);
    if(failed) engine_add_string(b, "error", library_sidecar_error());
    json_builder_end_object(b);
  }
  json_builder_end_array(b);
  return TRUE;
}
