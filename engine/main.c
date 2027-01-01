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

// darktable-engine: a long-lived headless session that keeps one image open
// in a persistent pixelpipe, so an edit only reprocesses the modules after
// the one that changed. one JSON object per line on stdin, one reply per line
// on stdout. the catalog is in memory; the image's XMP sidecar is the only
// persistent store

#include "engine.h"
#include <stdlib.h>

#ifdef _WIN32
// darktable links its programs with -municode: this supplies the wmain()
// that asks for, handing main() its arguments (paths) as UTF-8
#include "win/main_wrapper.h"
#endif

dt_engine_session_t _s = { 0 };

#if !defined(NDEBUG) || defined(ENG_LOCK_DEBUG)
// the ranks this thread holds, in the order taken (see the lock order in
// engine.h). unlocks may come in any order, so a drop removes its entry
#define _LOCK_DEPTH 16
static _Thread_local int _held[_LOCK_DEPTH];
static _Thread_local int _nheld = 0;

void engine_lock_taking(const eng_lock_rank_t rank)
{
  for(int i = 0; i < _nheld; i++)
    if(_held[i] >= (int)rank)
      g_error("lock order: taking rank %d while holding rank %d", (int)rank, _held[i]);
}

void engine_lock_taken(const eng_lock_rank_t rank)
{
  if(_nheld >= _LOCK_DEPTH) g_error("lock order: more than %d locks held", _LOCK_DEPTH);
  _held[_nheld++] = (int)rank;
}

void engine_lock_dropping(const eng_lock_rank_t rank)
{
  for(int i = _nheld - 1; i >= 0; i--)
    if(_held[i] == (int)rank)
    {
      memmove(&_held[i], &_held[i + 1], (_nheld - i - 1) * sizeof(int));
      _nheld--;
      return;
    }
  g_error("lock order: dropping rank %d, which this thread does not hold", (int)rank);
}
#endif

// a render a cancel can stop, by its client id, and the latest id
// canceled: a cancel can come in before its render has started. the base
// (`cancel_base`) and the full pipe's sharp frame (`cancel_render`, a frame
// a newer edit has made out of date) each have one. the request reader
// (_read_requests) and the main thread share them, under engine_cancel_lock
GMutex engine_cancel_lock;
typedef struct { gint64 running, canceled; } _stoppable_t;
static _stoppable_t _base_stop, _render_stop;
// a match_camera under way, numbered with the bases, and its pipe while it renders
static gint64 _match_running;
static dt_dev_pixelpipe_t *_match_pipe;

// foreground work comes first: the main loop's requests (renders, edits,
// zoom) are what the user waits on, so the import and thumbnail threads
// call engine_background_yield() before each file and wait while the main loop is
// busy, has requests queued, or finished one moments ago. a bounded wait
// keeps a long edit session from starving them for good, and a client's
// batch from outrunning its timeout
static GAsyncQueue *_requests = NULL;
// where the request reader replies itself (_reader_reply): set before it starts
static FILE *_reply_out = NULL;
static GMutex _fg_lock;
static gboolean _fg_busy = FALSE;
static gint64 _fg_last = 0;
#define _FG_GRACE_US 300000
#define _FG_MAX_WAIT_US 2000000

static void _foreground(const gboolean busy)
{
  eng_lock(&_fg_lock, ENG_LOCK_FG);
  _fg_busy = busy;
  _fg_last = g_get_monotonic_time();
  eng_unlock(&_fg_lock, ENG_LOCK_FG);
}

void engine_background_yield(void)
{
  const gint64 start = g_get_monotonic_time();
  while(TRUE)
  {
    const gint64 now = g_get_monotonic_time();
    eng_lock(&_fg_lock, ENG_LOCK_FG);
    const gboolean quiet = !_fg_busy && now - _fg_last >= _FG_GRACE_US;
    eng_unlock(&_fg_lock, ENG_LOCK_FG);
    if(quiet && (!_requests || g_async_queue_length(_requests) <= 0)) return;
    if(now - start >= _FG_MAX_WAIT_US) return;
    g_usleep(15000);
  }
}

// exports, merges, prints, prefetch decodes and denoise run at a
// lower priority than the main loop, so a render the user waits on gets the
// cores first and the background work takes what is left; with nothing in
// the foreground it runs as fast as before. their pools are exclusive
// (main): GLib shares a non-exclusive pool's threads with every other such
// pool, and Linux lets an ordinary process lower a thread's priority but
// never raise it back. imports and thumbnails stay at normal priority, as
// they already yield (engine_background_yield) and starve without it, and so do
// AI masks (ai_run), which the user is waiting on. OpenMP
// workers created by a lowered thread inherit it on Linux (libgomp keeps a
// team per thread); libomp (macOS) shares its workers and Windows does not
// inherit, so there only the thread itself is lowered
void engine_background_priority(void)
{
  static _Thread_local gboolean lowered = FALSE;
  if(lowered) return;
  lowered = TRUE;
#if defined(__linux__)
  // nice is per thread on Linux, and who = 0 is the calling thread (kernel/sys.c)
  if(setpriority(PRIO_PROCESS, 0, 10))
    fprintf(stderr, "[engine] cannot lower a background thread's priority: %s\n", g_strerror(errno));
#elif defined(__APPLE__)
  const int rc = pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
  if(rc) fprintf(stderr, "[engine] cannot lower a background thread's priority: %s\n", g_strerror(rc));
#elif defined(_WIN32)
  // not THREAD_MODE_BACKGROUND_BEGIN: it also lowers I/O and memory
  // priority, and exports would crawl
  if(!SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL))
    fprintf(stderr, "[engine] cannot lower a background thread's priority: error %lu\n", GetLastError());
#endif
}

#ifndef _WIN32
// a crash leaves its backtrace in the log (stderr), below the request it
// died on: darktable's own handler is for Linux only
// (common/system_signal_handling.c)
static void _crash(int sig)
{
  void *frames[64];
  const int n = backtrace(frames, G_N_ELEMENTS(frames));
  static const char msg[] = "[engine] crashed, backtrace:\n";
  if(write(STDERR_FILENO, msg, sizeof(msg) - 1) < 0) {}
  backtrace_symbols_fd(frames, n, STDERR_FILENO);
  signal(sig, SIG_DFL);
  raise(sig);
}

// Immage is gone (engine.rs, kill_with_parent) or the user is logging out. the
// input closes with it, and the main loop then saves the open photo. SIGALRM
// ends an engine that is stuck; a new Immage waits little longer than this for
// the old engine's lock on its data
static void _end_soon(int sig)
{
  alarm(5);
}
#endif

double engine_ms_since(const gint64 t0)
{
  return (g_get_monotonic_time() - t0) / 1000.0;
}

// the main loop and the thumbnail, export and denoise threads all reply
static GMutex _reply_lock;

// the "rid" of the request being handled; only the main loop sets it, so
// replies from pool threads never echo it (Engine::request in engine.rs
// matches untagged replies by it)
static _Thread_local gint64 _request_rid = -1;

static void _reply_write(FILE *out, const char *text)
{
  eng_lock(&_reply_lock, ENG_LOCK_REPLY);
  fprintf(out, "%s\n", text);
  fflush(out);
  eng_unlock(&_reply_lock, ENG_LOCK_REPLY);
}

void engine_reply(FILE *out, JsonBuilder *b)
{
  JsonGenerator *gen = json_generator_new();
  JsonNode *root = json_builder_get_root(b);
  if(_request_rid >= 0 && JSON_NODE_HOLDS_OBJECT(root))
    json_object_set_int_member(json_node_get_object(root), "rid", _request_rid);
  json_generator_set_root(gen, root);
  gsize length = 0;
  gchar *s = json_generator_to_data(gen, &length);
  if(!s || !g_utf8_validate(s, length, NULL))
  {
    // Never leave the caller waiting for an answer it cannot decode. Copy only
    // the correlation IDs from the bad root; request JSON made them valid UTF-8.
    JsonBuilder *error = json_builder_new();
    json_builder_begin_object(error);
    json_builder_set_member_name(error, "ok");
    json_builder_add_boolean_value(error, FALSE);
    json_builder_set_member_name(error, "error");
    json_builder_add_string_value(error, "engine reply was not valid UTF-8");
    if(JSON_NODE_HOLDS_OBJECT(root))
    {
      JsonObject *object = json_node_get_object(root);
      const char *ids[] = { "rid", "tag" };
      for(guint k = 0; k < G_N_ELEMENTS(ids); k++)
        if(json_object_has_member(object, ids[k]))
        {
          json_builder_set_member_name(error, ids[k]);
          json_builder_add_value(error, json_node_copy(json_object_get_member(object, ids[k])));
        }
    }
    json_builder_end_object(error);
    JsonNode *error_root = json_builder_get_root(error);
    JsonGenerator *error_gen = json_generator_new();
    json_generator_set_root(error_gen, error_root);
    gsize error_length = 0;
    gchar *message = json_generator_to_data(error_gen, &error_length);
    if(!message || !g_utf8_validate(message, error_length, NULL))
    {
      g_free(message);
      message = g_strdup("{\"ok\":false,\"error\":\"engine reply was not valid UTF-8\"}");
    }
    _reply_write(out, message);
    g_free(message);
    json_node_unref(error_root);
    g_object_unref(error_gen);
    g_object_unref(error);
    g_free(s);
    json_node_unref(root);
    g_object_unref(gen);
    return;
  }
  _reply_write(out, s);
  g_free(s);
  json_node_unref(root);
  g_object_unref(gen);
}

static void _reply_error(FILE *out, const char *fmt, ...)
{
  va_list ap;
  va_start(ap, fmt);
  gchar *msg = g_strdup_vprintf(fmt, ap);
  va_end(ap);
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, FALSE);
  json_builder_set_member_name(b, "error");
  json_builder_add_string_value(b, msg);
  json_builder_end_object(b);
  engine_reply(out, b);
  g_object_unref(b);
  g_free(msg);
}


// FALSE when `id` was canceled before it could start. a stop request
// made before the run is kept by dt_dev_pixelpipe_process
// (pixelpipe_hb.c), so only one left from an earlier run is cleared here
static gboolean _stoppable_start(_stoppable_t *s, dt_dev_pixelpipe_t *pipe, const gint64 id)
{
  eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  dt_atomic_set_int(&pipe->shutdown, DT_DEV_PIXELPIPE_STOP_NO);
  const gboolean go = id > s->canceled;
  s->running = go ? id : 0;
  eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  return go;
}

// whether the render just finished was canceled meanwhile
static gboolean _stoppable_end(_stoppable_t *s, dt_dev_pixelpipe_t *pipe)
{
  eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  const gboolean canceled = s->running && s->running <= s->canceled;
  s->running = 0;
  dt_atomic_set_int(&pipe->shutdown, DT_DEV_PIXELPIPE_STOP_NO);
  eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  return canceled;
}

// match_camera's part of it: whether the page still wants match `id` (0: one
// that nothing stops), with the pipe it is about to render, or NULL
gboolean engine_match_wanted(const gint64 id, dt_dev_pixelpipe_t *pipe)
{
  eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  const gboolean wanted = !id || id > _base_stop.canceled;
  _match_running = wanted ? id : 0;
  _match_pipe = wanted ? pipe : NULL;
  eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  return wanted;
}

// every render up to `id`: the one running stops at its next module, as the
// darkroom's pipes do for a new edit, and capture sharpening between its
// passes (the darktable patch, capture.c). a module late in the pipe
// finishes all the same (pixelpipe_hb.c, _module_pipe_stop). the caller
// holds engine_cancel_lock
static void _stoppable_cancel_locked(_stoppable_t *s, dt_dev_pixelpipe_t *pipe, const gint64 id)
{
  s->canceled = MAX(s->canceled, id);
  if(s->running && s->running <= id)
    dt_atomic_set_int(&pipe->shutdown, DT_DEV_PIXELPIPE_STOP_NODES);
}

static void _cancel_render(const gint64 id)
{
  eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  _stoppable_cancel_locked(&_render_stop, &_s.pipe, id);
  eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
}

// every base up to `id`, and a match_camera numbered with them
static void _cancel_base(const gint64 id)
{
  eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
  _stoppable_cancel_locked(&_base_stop, &_s.base.pipe, id);
  if(_match_pipe && _match_running && _match_running <= id)
    dt_atomic_set_int(&_match_pipe->shutdown, DT_DEV_PIXELPIPE_STOP_NODES);
  eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
}

#include "transient_output.h"

// transient_output.h keeps its state in file statics, so the other files
// write through this one copy
gboolean engine_transient_write(const char *path, const void *first, size_t a,
                                const void *second, size_t b)
{
  return transient_write(path, first, a, second, b);
}

#if defined(__APPLE__) || defined(IMMAGE_TEST_POSIX_OUTPUT)
int engine_transient_shared_open(const char *name, size_t length)
{
  return transient_shared_open(name, length);
}
#endif

void engine_add_string(JsonBuilder *b, const char *name, const char *value)
{
  json_builder_set_member_name(b, name);
  json_builder_add_string_value(b, value ? value : "");
}

void engine_add_double(JsonBuilder *b, const char *name, const double value)
{
  json_builder_set_member_name(b, name);
  json_builder_add_double_value(b, value);
}

// darktable's OpenCL devices, for the GUI benchmark's report: the idle base
// render runs on one when OpenCL is up, and its driver differs between
// systems on the same machine
void engine_add_int(JsonBuilder *b, const char *name, const gint64 value)
{
  json_builder_set_member_name(b, name);
  json_builder_add_int_value(b, value);
}

void engine_add_bool(JsonBuilder *b, const char *name, const gboolean value)
{
  json_builder_set_member_name(b, name);
  json_builder_add_boolean_value(b, value);
}

// the commands, by name. _CMD_NEEDS_OPEN ones answer "no image open" before
// they run; _CMD_EDITS ones leave the open photo unsaved
#define _CMD_NEEDS_OPEN 1
#define _CMD_EDITS 2

typedef gboolean (*_cmd_fn)(JsonObject *req, JsonBuilder *b, char **err);

typedef struct eng_cmd_t
{
  const char *name;
  _cmd_fn fn;
  int flags;
} eng_cmd_t;

// when _handle() took the request, for the render reply's process_ms, which
// the handler writes (a handler has no access to _handle()'s locals)
static _Thread_local gint64 _req_t0;

static gboolean _cmd_open(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *path = json_object_get_string_member_with_default(req, "path", NULL);
// the full pipe's larger cache keeps demosaic output across edits, which
// the preview pipe's budget does not
  const char *kind = json_object_get_string_member_with_default(req, "pipe", "full");
  const dt_imgid_t version = json_object_get_int_member_with_default(req, "imgid", NO_IMGID);
  const gboolean needs_decoded = json_object_get_boolean_member_with_default(req, "needs_decoded", TRUE);
  if(!path || !session_open_image(path, version, kind, needs_decoded, err)) return FALSE;
  json_builder_set_member_name(b, "pipeless");
  json_builder_add_boolean_value(b, _s.pipeless);
  json_builder_set_member_name(b, "imgid");
  json_builder_add_int_value(b, _s.imgid);
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, _s.pipe.processed_width);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, _s.pipe.processed_height);
// the geometry modules ahead of flip (ashift, lens) work on the sensor
// frame after rawprepare's crop, in the camera's own orientation
  json_builder_set_member_name(b, "sensor_width");
  json_builder_add_int_value(b, _s.dev.image_storage.p_width);
  json_builder_set_member_name(b, "sensor_height");
  json_builder_add_int_value(b, _s.dev.image_storage.p_height);
  json_builder_set_member_name(b, "orientation");
  json_builder_add_int_value(b, _s.dev.image_storage.orientation);
// a raw gets the client's raw-only defaults, as Lightroom's do
  json_builder_set_member_name(b, "raw");
  json_builder_add_boolean_value(b, dt_image_is_raw(&_s.dev.image_storage));
// small pictures of it need no demosaic of the full raw
  json_builder_set_member_name(b, "reduced");
  json_builder_add_boolean_value(b, session_reduced());
// display-referred, already tone-mapped formats (JPEG, SDR PNG/WebP/HEIC/TIFF)
  json_builder_set_member_name(b, "ldr");
  json_builder_add_boolean_value(b, dt_image_is_ldr(&_s.dev.image_storage));
// the sensor picks the demosaic methods that apply, as demosaic.c's
// reload_defaults and commit_params tell them apart
  json_builder_set_member_name(b, "sensor");
  {
    const dt_image_t *img = &_s.dev.image_storage;
    if(!dt_image_is_raw(img)) json_builder_add_null_value(b);
    else json_builder_add_string_value(b, dt_image_is_monochrome(img) ? "mono"
                                          : img->buf_dsc.filters == 9u ? "xtrans"
                                          : img->flags & DT_IMAGE_4BAYER ? "bayer4" : "bayer");
  }
  json_builder_set_member_name(b, "look");
  const char *look = looks_look_name();
  if(look) json_builder_add_string_value(b, look); else json_builder_add_null_value(b);
  json_builder_set_member_name(b, "look_amount");
  json_builder_add_double_value(b, looks_look_amount_value());
// whether its history holds anything yet, here or in darktable
  json_builder_set_member_name(b, "edited");
  json_builder_add_boolean_value(b, dt_image_altered(_s.imgid));
// nothing but darktable's automatic history before this open: the client's
// new-photo defaults apply. a photo stamped with them reads unedited, so "edited" cannot say
  json_builder_set_member_name(b, "fresh");
  json_builder_add_boolean_value(b, _s.fresh);
  return TRUE;
}

static gboolean _cmd_history(JsonObject *req, JsonBuilder *b, char **err)
{
// the open image's darktable history, oldest first, as darktable's
// history module lists it: the module, its instance label, on or off
  if(!_s.open) { *err = g_strdup("no image open"); return FALSE; }
  json_builder_set_member_name(b, "items");
  json_builder_begin_array(b);
// with "saved", the history as the last save stored it, compressed; the
// develop's own keeps every change of the session (session_save())
  if(json_object_get_boolean_member_with_default(req, "saved", FALSE))
    session_saved_history(b);
  else
  {
    int k = 0;
    for(GList *l = _s.dev.history; l && k < _s.dev.history_end; l = g_list_next(l), k++)
    {
      const dt_dev_history_item_t *h = l->data;
      session_history_item(b, h->op_name, h->module->name(), h->multi_name, h->multi_name_hand_edited,
                    h->enabled, h->multi_priority, h->module);
    }
  }
  json_builder_end_array(b);
  return TRUE;
}

static gboolean _cmd_folder(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *dir = json_object_get_string_member_with_default(req, "path", NULL);
  const gboolean recursive = json_object_get_boolean_member_with_default(req, "recursive", FALSE);
  if(!dir || !library_folder(dir, recursive, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_import(JsonObject *req, JsonBuilder *b, char **err)
{
  library_import_files(req, b, FALSE);
  return TRUE;
}

static gboolean _cmd_xmp_read(JsonObject *req, JsonBuilder *b, char **err)
{
  return library_xmp_read(json_object_get_int_member_with_default(req, "imgid", NO_IMGID),
                          json_object_get_string_member_with_default(req, "path", NULL), err);
}

static gboolean _cmd_analysis_preview(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *dest = json_object_get_string_member_with_default(req, "out", NULL);
  return dest && library_analysis_preview(json_object_get_int_member_with_default(req, "imgid", 0),
    json_object_get_string_member_with_default(req, "subject", ""), dest, err);
}

static gboolean _cmd_thumb(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *dest = json_object_get_string_member_with_default(req, "out", NULL);
  if(!dest || !library_thumb(json_object_get_int_member_with_default(req, "imgid", 0),
                      json_object_get_int_member_with_default(req, "size", 256),
                      json_object_get_boolean_member_with_default(req, "proof", FALSE),
                      json_object_get_boolean_member_with_default(req, "prefer_source", FALSE),
                      json_object_get_boolean_member_with_default(req, "camera_preview", FALSE), dest, b, err))
    return FALSE;
  return TRUE;
}

static void _rest(void);

static gboolean _cmd_prefetch(JsonObject *req, JsonBuilder *b, char **err)
{
// the reply does not wait for the decode. `imgids` in the order to
// decode them, or one `imgid`
  JsonArray *ids = json_object_has_member(req, "imgids") ? json_object_get_array_member(req, "imgids") : NULL;
  // beyond what the cache holds beside the open photo, a decode only pushes
  // out the neighbors decoded first
  const guint n = ids ? MIN(json_array_get_length(ids), MIN(16, dt_worker_threads())) : 1;
  dt_imgid_t list[16];
  for(guint k = 0; k < n; k++)
    list[k] = ids ? json_array_get_int_element(ids, k) : json_object_get_int_member_with_default(req, "imgid", 0);
  library_prefetch(list, n);
  return TRUE;
}

// the open photo is out of sight (the grid is up): its render caches are cut
// now rather than after _REST_US
static gboolean _cmd_rest(JsonObject *req, JsonBuilder *b, char **err)
{
  _rest();
  return TRUE;
}

static gboolean _cmd_meta(JsonObject *req, JsonBuilder *b, char **err)
{
  // an id that is not in the library has no row for the image cache to read:
  // it answers an error, as the other commands do
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  if(!dt_is_valid_imgid(imgid) || !dt_image_exists(imgid))
  {
    *err = g_strdup("no such image");
    return FALSE;
  }
  json_builder_set_member_name(b, "image");
  library_image_json(b, imgid, TRUE);
  return TRUE;
}

static gboolean _cmd_keywords(JsonObject *req, JsonBuilder *b, char **err)
{
  library_all_keywords(b);
  return TRUE;
}

static gboolean _cmd_data_backup(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_data_backup(req, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_ai_accel(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  device_ai_accel(b);
#else
  json_builder_set_member_name(b, "providers");
  json_builder_begin_array(b);
  json_builder_end_array(b);
#endif
  return TRUE;
}

static gboolean _cmd_opencl(JsonObject *req, JsonBuilder *b, char **err)
{
  device_opencl(b);
  return TRUE;
}

static gboolean _cmd_parity(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!device_parity(req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_keywords_set(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_keywords_set(json_object_get_int_member_with_default(req, "imgid", 0), req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_capture_times(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_capture_times(req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_meta_set(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_meta_set(json_object_get_int_member_with_default(req, "imgid", 0), req, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_location_set(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_location_set(json_object_get_int_member_with_default(req, "imgid", 0), req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_export(JsonObject *req, JsonBuilder *b, char **err)
{
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
// the open image's latest edits may not be in the library yet, and
// export reads its history from there; the frame's size needs its crop.
// in the Before view they went in as it came on ("before" below)
  if(_s.open && _s.imgid == imgid && !_s.before) dt_dev_write_history_ext(&_s.dev, imgid);
  if(!export_export(imgid, req, err)) return FALSE;
  return TRUE;
}

// printing (print.c): an untagged `print` renders in the main loop, as
// `export` does; the app's are tagged and run on the export thread
static gboolean _cmd_print(JsonObject *req, JsonBuilder *b, char **err)
{
  if(json_object_has_member(req, "pages"))
  {
    // the open photo's latest edits go to the library first, as for one photo
    if(_s.open && !_s.before) dt_dev_write_history_ext(&_s.dev, _s.imgid);
    if(!print_sheet(req, NULL, NULL, NULL, NULL, b, err)) return FALSE;
    return TRUE;
  }
  const dt_imgid_t imgid = json_object_get_int_member_with_default(req, "imgid", 0);
  if(_s.open && _s.imgid == imgid && !_s.before) dt_dev_write_history_ext(&_s.dev, imgid);
  if(!removals_pin(imgid, err)) return FALSE;
  const gboolean ok = print_image(imgid, req, b, err);
  removals_unpin(imgid);
  if(!ok) return FALSE;
  return TRUE;
}

static gboolean _cmd_print_profiles(JsonObject *req, JsonBuilder *b, char **err)
{
  json_builder_set_member_name(b, "profiles");
  print_profiles(b);
  return TRUE;
}

static gboolean _cmd_print_profile_add(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!print_profile_add(json_object_get_string_member_with_default(req, "path", NULL), b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_printers(JsonObject *req, JsonBuilder *b, char **err)
{
  json_builder_set_member_name(b, "available");
  json_builder_add_boolean_value(b, print_available());
  json_builder_set_member_name(b, "printers");
  print_printers(b);
  return TRUE;
}

static gboolean _cmd_printer(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!print_printer(json_object_get_string_member_with_default(req, "name", NULL), b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_softproof(JsonObject *req, JsonBuilder *b, char **err)
{
  gboolean changed = FALSE;
  if(!print_softproof(json_object_get_string_member_with_default(req, "mode", "off"),
                      json_object_get_string_member_with_default(req, "profile", NULL),
                      json_object_get_int_member_with_default(req, "intent", DT_INTENT_PERCEPTUAL),
                      &changed, err))
    return FALSE;
// colorout builds its proofing transform when committed, and the mode
// is in neither its params nor their hash (colorout.c, commit_params),
// so every pipe commits it again and drops what it kept from colorout
// on, as darktable's soft proof button does (darkroom.c)
  char *ignored = NULL;
  const dt_iop_module_t *cout = changed && _s.open ? session_module("colorout", &ignored) : NULL;
  g_free(ignored);
  if(cout)
  {
    masks_invalidate_from(cout->iop_order, "softproof ");
    session_changed(DT_DEV_PIPE_SYNCH);
  }
  json_builder_set_member_name(b, "changed");
  json_builder_add_boolean_value(b, changed);
  return TRUE;
}

static gboolean _cmd_rawoverexposed(JsonObject *req, JsonBuilder *b, char **err)
{
  gboolean has_enabled = FALSE, enabled = FALSE;
  gboolean has_mode = FALSE, has_colorscheme = FALSE, has_threshold = FALSE;
  gint64 mode = 0, colorscheme = 0;
  double threshold = 1.0;

  if(json_object_has_member(req, "enabled") && !json_object_get_null_member(req, "enabled"))
  {
    JsonNode *n = json_object_get_member(req, "enabled");
    if(!JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_BOOLEAN)
    {
      *err = g_strdup("invalid rawoverexposed enabled");
      return FALSE;
    }
    has_enabled = TRUE;
    enabled = json_node_get_boolean(n);
  }
  if(json_object_has_member(req, "mode") && !json_object_get_null_member(req, "mode"))
  {
    JsonNode *n = json_object_get_member(req, "mode");
    if(!JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_INT64)
    {
      *err = g_strdup("invalid rawoverexposed mode");
      return FALSE;
    }
    has_mode = TRUE;
    mode = json_node_get_int(n);
  }
  if(json_object_has_member(req, "colorscheme") && !json_object_get_null_member(req, "colorscheme"))
  {
    JsonNode *n = json_object_get_member(req, "colorscheme");
    if(!JSON_NODE_HOLDS_VALUE(n) || json_node_get_value_type(n) != G_TYPE_INT64)
    {
      *err = g_strdup("invalid rawoverexposed colorscheme");
      return FALSE;
    }
    has_colorscheme = TRUE;
    colorscheme = json_node_get_int(n);
  }
  if(json_object_has_member(req, "threshold") && !json_object_get_null_member(req, "threshold"))
  {
    JsonNode *n = json_object_get_member(req, "threshold");
    const GType t = JSON_NODE_HOLDS_VALUE(n) ? json_node_get_value_type(n) : G_TYPE_INVALID;
    if(t != G_TYPE_DOUBLE && t != G_TYPE_INT64)
    {
      *err = g_strdup("invalid rawoverexposed threshold");
      return FALSE;
    }
    has_threshold = TRUE;
    threshold = json_node_get_double(n);
  }

  return session_rawoverexposed(has_enabled, enabled, has_mode, mode,
                                has_colorscheme, colorscheme, has_threshold, threshold, b, err);
}

// the photos a background export (tagged `export`s of this `job`) is to
// render, each as its edit is now
static gboolean _cmd_export_hold(JsonObject *req, JsonBuilder *b, char **err)
{
  // an enhance_apply that denoises takes the model here, on the main loop,
  // with its snapshot: claimed later on the export thread it would race a
  // preview
  if(json_object_get_boolean_member_with_default(req, "denoise", FALSE))
  {
#ifdef HAVE_AI
    if(!ai_denoise_claim(json_object_get_int_member_with_default(req, "job", 0)))
    {
      *err = ai_denoise_busy_error();
      return FALSE;
    }
#else
    *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
    return FALSE;
#endif
  }
  if(_s.open && !_s.before) dt_dev_write_history_ext(&_s.dev, _s.imgid);
  session_hold(json_object_get_int_member_with_default(req, "job", 0),
        json_object_has_member(req, "imgids") ? json_object_get_array_member(req, "imgids") : NULL,
        _s.open ? _s.imgid : NO_IMGID);
  return TRUE;
}

static gboolean _cmd_fonts(JsonObject *req, JsonBuilder *b, char **err)
{
  export_fonts(b);
  return TRUE;
}

static gboolean _cmd_export_formats(JsonObject *req, JsonBuilder *b, char **err)
{
  export_formats(b);
  return TRUE;
}

static gboolean _cmd_spektra_stocks(JsonObject *req, JsonBuilder *b, char **err)
{
  film_spektra_stocks(b);
  return TRUE;
}

static gboolean _cmd_spektra_packs(JsonObject *req, JsonBuilder *b, char **err)
{
  return film_spektra_packs(req, b, err);
}

static gboolean _cmd_spektra_fetch(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!film_spektra_fetch(req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_copy(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_copy(json_object_get_int_member_with_default(req, "imgid", 0), b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_remove_copy(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_remove_copy(json_object_get_int_member_with_default(req, "imgid", 0), b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_forget(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_forget(json_object_get_int_member_with_default(req, "imgid", 0), err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_forget_folder(JsonObject *req, JsonBuilder *b, char **err)
{
  return library_forget_folder(json_object_get_string_member_with_default(req, "path", NULL), err);
}

static gboolean _cmd_sidecars(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_sidecars(json_object_get_int_member_with_default(req, "imgid", 0), b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_version(JsonObject *req, JsonBuilder *b, char **err)
{
// darktable's own, which picks the AI models' release
  gchar *dt_version = engine_darktable_version();
  json_builder_set_member_name(b, "version");
  json_builder_add_string_value(b, dt_version);
  g_free(dt_version);
// whether Merge to HDR can align brackets: darktable built with OpenCV
  json_builder_set_member_name(b, "hdr_align");
  json_builder_add_boolean_value(b, hdr_merge_can_align());
// whether Panorama Merge can stitch: the engine built with OpenCV's
// stitching module (CMakeLists.txt)
  json_builder_set_member_name(b, "pano");
#ifdef HAVE_PANO
  json_builder_add_boolean_value(b, TRUE);
#else
  json_builder_add_boolean_value(b, FALSE);
#endif
  return TRUE;
}

static gboolean _cmd_hdr_merge(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!export_hdr_merge(req, b, NULL, err)) return FALSE;
  return TRUE;
}

// the WP4 spike's no-op linear DNG round trip (roundtrip_test.c): tagged, the
// reader routes it to the export thread, where a merge runs; untagged it runs
// here, as an untagged hdr_merge does
static gboolean _cmd_roundtrip_test(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!roundtrip_test_run(req, b, err)) return FALSE;
  return TRUE;
}

// the WP2->production prototype generative removal (lama_remove.c): only the
// tagged export owner may render and run inference. Untagged requests are
// rejected here without flushing the session or touching static model state.
static gboolean _cmd_lama_remove(JsonObject *req, JsonBuilder *b, char **err)
{
  (void)req; (void)b;
  *err = g_strdup("lama_remove requires a tagged export request");
  return FALSE;
}

// Headless identity probe shares the same owner; untagged calls are rejected.
static gboolean _cmd_lama_identity_check(JsonObject *req, JsonBuilder *b, char **err)
{
  (void)req; (void)b;
  *err = g_strdup("lama_identity_check requires a tagged export request");
  return FALSE;
}

// Apply shares the preview's single tagged export owner and hold-time
// snapshot. Untagged requests are rejected without flushing the session or
// touching model, library or output state.
static gboolean _cmd_lama_apply(JsonObject *req, JsonBuilder *b, char **err)
{
  (void)req; (void)b;
  *err = g_strdup("lama_apply requires a tagged export request");
  return FALSE;
}

// remove_inplace runs on the export thread only, removal_masks on a thumbnail
// thread (removals.c)
static gboolean _cmd_removal(JsonObject *req, JsonBuilder *b, char **err)
{
  *err = g_strdup("remove_inplace and removal_masks need a tag");
  return FALSE;
}

// enhance_check and enhance_apply run on the export thread only, and
// enhance_recipe on a thumbnail thread
static gboolean _cmd_enhance(JsonObject *req, JsonBuilder *b, char **err)
{
  (void)b;
  *err = g_strdup_printf("%s requires a tagged export request",
                         json_object_get_string_member_with_default(req, "cmd", ""));
  return FALSE;
}

// Candidate availability reads the library on the tagged export owner too.
static gboolean _cmd_lama_apply_check(JsonObject *req, JsonBuilder *b, char **err)
{
  (void)req; (void)b;
  *err = g_strdup("lama_apply_check requires a tagged export request");
  return FALSE;
}

#ifdef HAVE_PANO
static gboolean _cmd_pano_merge(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!export_pano_merge(req, b, NULL, err)) return FALSE;
  return TRUE;
}
#endif

static gboolean _cmd_unpack(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!library_unpack(json_object_get_string_member_with_default(req, "archive", NULL),
              json_object_get_string_member_with_default(req, "dir", NULL), err)) return FALSE;
  return TRUE;
}

// the styles outlive this process (data.db), and looks_style_items() keeps the
// one it has by a name: a look imported under that name must replace it
static gboolean _cmd_style_forget(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *name = json_object_get_string_member_with_default(req, "name", NULL);
  if(!name) return FALSE;
  dt_styles_delete_by_name_adv(name, FALSE, FALSE);
  return TRUE;
}

static gboolean _cmd_paste_batch(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!session_paste_batch(req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_snapshot(JsonObject *req, JsonBuilder *b, char **err)
{
  return session_snapshot(req, b, err);
}

static gboolean _cmd_history_discard(JsonObject *req, JsonBuilder *b, char **err)
{
  return session_history_discard(req, b, err);
}

static gboolean _cmd_set(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *op = json_object_get_string_member_with_default(req, "op", NULL);
  const char *field = json_object_get_string_member_with_default(req, "field", NULL);
  JsonNode *value = json_object_get_member(req, "value");
  const gboolean has_enabled = json_object_has_member(req, "enabled");
  const gboolean enabled = has_enabled && json_object_get_boolean_member(req, "enabled");
  JsonObject *params = json_object_has_member(req, "params")
    ? json_object_get_object_member(req, "params") : NULL;
  const char *after = json_object_get_string_member_with_default(req, "after", NULL);
  const char *before = json_object_get_string_member_with_default(req, "before", NULL);
  const char *instance = json_object_get_string_member_with_default(req, "instance", NULL);
  const char *mask = json_object_get_string_member_with_default(req, "mask", NULL);
  const gboolean anchored = json_object_get_boolean_member_with_default(req, "anchored", TRUE);
  const gboolean invert = json_object_get_boolean_member_with_default(req, "invert", FALSE);
  const double opacity = json_object_get_double_member_with_default(req, "opacity", -1.0);
  JsonObject *refine = json_object_has_member(req, "refine")
    ? json_object_get_object_member(req, "refine") : NULL;
  const int priority = json_object_get_int_member_with_default(req, "priority", 0);
  _s.in_set = TRUE;
  const gboolean ok = op && session_set(op, field, value, params, has_enabled, enabled, after, before, instance, mask,
                                        anchored, invert, opacity, refine, priority, err);
  _s.in_set = FALSE;
  return ok;
}

static gboolean _cmd_color_profiles(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!session_color_profiles(b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_wb_presets(JsonObject *req, JsonBuilder *b, char **err)
{
  return wb_presets(b, err);
}

static gboolean _cmd_lut_files(JsonObject *req, JsonBuilder *b, char **err)
{
  return files_lut(req, b, err);
}

static gboolean _cmd_colormapping_acquire(JsonObject *req, JsonBuilder *b, char **err)
{
  return cmap_acquire(req, b, err);
}

static gboolean _cmd_lut_folder(JsonObject *req, JsonBuilder *b, char **err)
{
  engine_add_bool(b, "changed", files_set_lut_folder(json_object_get_string_member_with_default(req, "folder", "")));
  return TRUE;
}

// Preferences' thumbnail threads, at once: a lower count lets the threads
// under way finish their thumbnail first
static gboolean _cmd_thumb_threads(JsonObject *req, JsonBuilder *b, char **err)
{
  const gint64 n = json_object_get_int_member_with_default(req, "threads", _THUMB_THREADS);
  if(n < 1 || n > _THUMB_THREADS_MAX)
  {
    *err = g_strdup_printf("thumbnail threads must be 1 to %d", _THUMB_THREADS_MAX);
    return FALSE;
  }
  library_thumb_threads((gint)n);
  library_metadata_threads((gint)n);
  return TRUE;
}

static gboolean _cmd_watermarks(JsonObject *req, JsonBuilder *b, char **err)
{
  return files_watermarks(b, err);
}

static gboolean _cmd_rasterfile_info(JsonObject *req, JsonBuilder *b, char **err)
{
  return files_rasterfile_info((int)json_object_get_int_member_with_default(req, "priority", 0), b, err);
}

static gboolean _cmd_rasterfile_import(JsonObject *req, JsonBuilder *b, char **err)
{
  return files_rasterfile_import((int)json_object_get_int_member_with_default(req, "priority", 0),
                                 json_object_get_string_member_with_default(req, "path", NULL), b, err);
}

static gboolean _cmd_rasterfile_clear(JsonObject *req, JsonBuilder *b, char **err)
{
  return files_rasterfile_clear((int)json_object_get_int_member_with_default(req, "priority", 0), b, err);
}

static gboolean _cmd_liquify_get(JsonObject *req, JsonBuilder *b, char **err)
{
  return liquify_get((int)json_object_get_int_member_with_default(req, "priority", 0), b, err);
}

static gboolean _cmd_liquify_set(JsonObject *req, JsonBuilder *b, char **err)
{
  return liquify_set(req, b, err);
}

static gboolean _cmd_lenses(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!session_lens_menu(b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_module_state(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!session_module_state(json_object_get_string_member_with_default(req, "op", NULL),
                    json_object_get_int_member_with_default(req, "priority", 0),
                    json_object_has_member(req, "enabled"),
                    json_object_get_boolean_member_with_default(req, "enabled", FALSE),
                    json_object_get_boolean_member_with_default(req, "reset", FALSE),
                    json_object_has_member(req, "restore")
                      ? json_object_get_object_member(req, "restore") : NULL,
                    json_object_get_string_member_with_default(req, "preset", NULL),
                    b, err))
    return FALSE;
  return TRUE;
}

static gboolean _cmd_presets(JsonObject *req, JsonBuilder *b, char **err)
{
  return session_presets(json_object_get_string_member_with_default(req, "op", NULL),
                         json_object_get_int_member_with_default(req, "priority", 0),
                         json_object_get_string_member_with_default(req, "action", NULL),
                         json_object_get_string_member_with_default(req, "name", NULL),
                         json_object_get_int_member_with_default(req, "version", -1),
                         json_object_get_int_member_with_default(req, "imgid", -1),
                         json_object_get_string_member_with_default(req, "xml", NULL), b, err);
}

static gboolean _cmd_get(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonObject *ops = json_object_has_member(req, "modules")
    ? json_object_get_object_member(req, "modules") : NULL;
  if(!ops || !session_get(ops, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_module_schema(JsonObject *req, JsonBuilder *b, char **err)
{
  return session_module_schema(json_object_get_string_member_with_default(req, "op", NULL), b, err);
}

static gboolean _cmd_instances(JsonObject *req, JsonBuilder *b, char **err)
{
  session_instances(b);
  return TRUE;
}

static gboolean _cmd_instance(JsonObject *req, JsonBuilder *b, char **err)
{
  return session_instance(json_object_get_string_member_with_default(req, "action", NULL),
                          json_object_get_string_member_with_default(req, "op", NULL),
                          json_object_get_int_member_with_default(req, "priority", 0),
                          json_object_get_string_member_with_default(req, "name", NULL),
                          json_object_get_string_member_with_default(req, "mask", NULL),
                          json_object_get_int_member_with_default(req, "other", 0),
                          json_object_get_boolean_member_with_default(req, "after", FALSE), b, err);
}

static gboolean _cmd_order_info(JsonObject *req, JsonBuilder *b, char **err)
{
  session_order_info(b);
  return TRUE;
}

static gboolean _cmd_order(JsonObject *req, JsonBuilder *b, char **err)
{
  return session_order(req, b, err);
}

static dt_iop_module_t *_auto_target(JsonObject *req, const char *op, char **err);

static gboolean _read_checker_color(JsonObject *req, const char *key, float color[3])
{
  JsonNode *node = json_object_get_member(req, key);
  JsonArray *rgb = node && JSON_NODE_HOLDS_ARRAY(node) ? json_node_get_array(node) : NULL;
  if(!rgb || json_array_get_length(rgb) != 3) return FALSE;
  for(guint c = 0; c < 3; c++)
  {
    JsonNode *channel = json_array_get_element(rgb, c);
    const GType type = JSON_NODE_HOLDS_VALUE(channel) ? json_node_get_value_type(channel) : G_TYPE_INVALID;
    if(type != G_TYPE_DOUBLE && type != G_TYPE_INT64) return FALSE;
    const double value = json_node_get_double(channel);
    if(!(value >= 0.0 && value <= 1.0)) return FALSE;
    color[c] = value;
  }
  return TRUE;
}

static gboolean _cmd_render(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonObject *wavelet = json_object_has_member(req, "wavelet")
    ? json_object_get_object_member(req, "wavelet") : NULL;
  JsonObject *tone_mask = json_object_has_member(req, "tone_mask")
    ? json_object_get_object_member(req, "tone_mask") : NULL;
  JsonObject *color_mask = json_object_has_member(req, "color_mask")
    ? json_object_get_object_member(req, "color_mask") : NULL;
  JsonObject *balance_mask = json_object_has_member(req, "color_balance_mask")
    ? json_object_get_object_member(req, "color_balance_mask") : NULL;
  JsonObject *filmic_mask = json_object_has_member(req, "filmic_mask")
    ? json_object_get_object_member(req, "filmic_mask") : NULL;
  JsonObject *colorzones_mask = json_object_has_member(req, "colorzones_mask")
    ? json_object_get_object_member(req, "colorzones_mask") : NULL;
  JsonObject *satcurve_mask = json_object_has_member(req, "satcurvergb_mask")
    ? json_object_get_object_member(req, "satcurvergb_mask") : NULL;
  JsonObject *contrast_mask = json_object_has_member(req, "contrastntexture_mask")
    ? json_object_get_object_member(req, "contrastntexture_mask") : NULL;
  if((filmic_mask != NULL) + (wavelet != NULL) + (tone_mask != NULL) + (color_mask != NULL)
     + (balance_mask != NULL) + (colorzones_mask != NULL) + (satcurve_mask != NULL)
     + (contrast_mask != NULL) > 1)
  {
    *err = g_strdup("select one render diagnostic");
    return FALSE;
  }
  const gboolean diagnostic = wavelet || tone_mask || color_mask || balance_mask || filmic_mask
    || colorzones_mask || satcurve_mask || contrast_mask;
  const gboolean warmup = json_object_get_boolean_member_with_default(req, "warmup", FALSE);
  if(warmup && (diagnostic || !json_object_get_boolean_member_with_default(req, "draft", FALSE)
                || json_object_get_boolean_member_with_default(req, "base", FALSE)
                || json_object_has_member(req, "out") || json_object_has_member(req, "rgba")
                || json_object_has_member(req, "have")))
  {
    *err = g_strdup("warmup requires a draft without output");
    return FALSE;
  }
// "draft": a slider drag's frame, on the drag pipe so the main pipe's
// cache keeps the full frame's earlier modules for the release. "base":
// the idle whole-image render, on the base pipe and a GPU if one is free
  dt_engine_follower_t *f = diagnostic || json_object_get_boolean_member_with_default(req, "draft", FALSE) ? &_s.drag
    : json_object_get_boolean_member_with_default(req, "base", FALSE) ? &_s.base : NULL;
  // a quick frame may come back smaller than asked (session_drag_ready)
  int width = json_object_get_int_member_with_default(req, "width", 2048);
  int height = json_object_get_int_member_with_default(req, "height", 2048);
  if(f == &_s.drag
     && !session_drag_ready(diagnostic, json_object_has_member(req, "scale"), &width, &height,
                            json_object_get_boolean_member_with_default(req, "reduced", FALSE),
                            json_object_get_boolean_member_with_default(req, "quick", FALSE), err))
    return FALSE;
  if(f && f != &_s.drag && !session_follower_ready(f, err)) return FALSE;
  if(!f) session_pipe_ready();
  dt_dev_pixelpipe_t *pipe = f ? &f->pipe : &_s.pipe;
  dt_dev_pixelpipe_iop_t *wavelet_piece = NULL;
  void (*display_scale)(dt_dev_pixelpipe_iop_t *, int) = NULL;
  int wavelet_scale = 0;
  dt_dev_pixelpipe_iop_t *tone_piece = NULL;
  void (*display_tone_mask)(dt_dev_pixelpipe_iop_t *, gboolean) = NULL;
  if(tone_mask || filmic_mask || satcurve_mask)
  {
    JsonObject *target_obj = filmic_mask ? filmic_mask : satcurve_mask ? satcurve_mask : tone_mask;
    const char *op_name = filmic_mask ? "filmicrgb" : satcurve_mask ? "satcurvergb" : "toneequal";
    const char *sym_name = filmic_mask ? "immage_filmic_display_mask"
      : satcurve_mask ? "immage_satcurvergb_display_mask" : "immage_toneequal_display_mask";
    dt_iop_module_t *m = _auto_target(target_obj, op_name, err);
    if(!m) return FALSE;
    tone_piece = session_piece(pipe, m);
    if(!tone_piece || !tone_piece->enabled || !m->so->module
       || !g_module_symbol(m->so->module, sym_name, (gpointer *)&display_tone_mask))
    {
      *err = g_strdup("module mask preview is unavailable");
      return FALSE;
    }
  }
  dt_dev_pixelpipe_iop_t *colorzones_piece = NULL;
  void (*display_colorzones_mask)(dt_dev_pixelpipe_iop_t *, int) = NULL;
  int colorzones_channel = -1;
  if(colorzones_mask)
  {
    const gint64 ch = json_object_has_member(colorzones_mask, "channel")
      ? json_object_get_int_member_with_default(colorzones_mask, "channel", -1)
      : json_object_get_int_member_with_default(colorzones_mask, "mode", -1);
    if(ch < 0 || ch > 2)
    {
      *err = g_strdup("invalid Color zones mask channel");
      return FALSE;
    }
    dt_iop_module_t *m = _auto_target(colorzones_mask, "colorzones", err);
    if(!m) return FALSE;
    colorzones_piece = session_piece(pipe, m);
    if(!colorzones_piece || !colorzones_piece->enabled || !m->so->module
       || !g_module_symbol(m->so->module, "immage_colorzones_display_mask", (gpointer *)&display_colorzones_mask))
    {
      *err = g_strdup("Color zones mask preview is unavailable");
      return FALSE;
    }
    colorzones_channel = (int)ch;
  }
  dt_dev_pixelpipe_iop_t *contrast_piece = NULL;
  void (*display_contrast_mask)(dt_dev_pixelpipe_iop_t *, int) = NULL;
  int contrast_band = 0;
  if(contrast_mask)
  {
    const gint64 mode = json_object_get_int_member_with_default(contrast_mask, "mode", -1);
    if(mode < 0 || mode > 3)
    {
      *err = g_strdup("invalid Contrast & texture mask band");
      return FALSE;
    }
    dt_iop_module_t *m = _auto_target(contrast_mask, "contrastntexture", err);
    if(!m) return FALSE;
    contrast_piece = session_piece(pipe, m);
    if(!contrast_piece || !contrast_piece->enabled || !m->so->module
       || !g_module_symbol(m->so->module, "immage_contrastntexture_display_mask",
                           (gpointer *)&display_contrast_mask))
    {
      *err = g_strdup("Contrast & texture mask preview is unavailable");
      return FALSE;
    }
    contrast_band = (int)mode + 1;
  }
  dt_dev_pixelpipe_iop_t *color_piece = NULL;
  void (*display_color_mask)(dt_dev_pixelpipe_iop_t *, int) = NULL;
  int color_mode = 0;
  if(color_mask)
  {
    const gint64 mode = json_object_get_int_member_with_default(color_mask, "mode", 0);
    if(mode < 1 || mode == 4 || mode > 7)
    {
      *err = g_strdup("invalid Color equalizer mask mode");
      return FALSE;
    }
    dt_iop_module_t *m = _auto_target(color_mask, "colorequal", err);
    if(!m) return FALSE;
    color_piece = session_piece(pipe, m);
    if(!color_piece || !color_piece->enabled || !m->so->module
       || !g_module_symbol(m->so->module, "immage_colorequal_display_mask", (gpointer *)&display_color_mask))
    {
      *err = g_strdup("Color equalizer mask preview is unavailable");
      return FALSE;
    }
    color_mode = mode;
  }
  dt_dev_pixelpipe_iop_t *balance_piece = NULL;
  void (*display_balance_mask)(dt_dev_pixelpipe_iop_t *, int, int, const float *, const float *) = NULL;
  int balance_mode = 0, checker_size = 0;
  float checker_1[3], checker_2[3];
  if(balance_mask)
  {
    JsonNode *mode_node = json_object_get_member(balance_mask, "mode");
    JsonNode *size_node = json_object_get_member(balance_mask, "checkerSize");
    const gint64 mode = mode_node && json_node_get_value_type(mode_node) == G_TYPE_INT64
      ? json_node_get_int(mode_node) : 0;
    const gint64 size = size_node && json_node_get_value_type(size_node) == G_TYPE_INT64
      ? json_node_get_int(size_node) : 0;
    if(mode < 1 || mode > 3 || size < 2 || size > 32
       || !_read_checker_color(balance_mask, "checker1", checker_1)
       || !_read_checker_color(balance_mask, "checker2", checker_2))
    {
      *err = g_strdup("invalid Color balance RGB mask settings");
      return FALSE;
    }
    dt_iop_module_t *m = _auto_target(balance_mask, "colorbalancergb", err);
    if(!m) return FALSE;
    balance_piece = session_piece(pipe, m);
    if(!balance_piece || !balance_piece->enabled || !m->so->module
       || !g_module_symbol(m->so->module, "immage_colorbalancergb_display_mask",
                           (gpointer *)&display_balance_mask))
    {
      *err = g_strdup("Color balance RGB mask preview is unavailable");
      return FALSE;
    }
    balance_mode = mode;
    checker_size = size;
  }
  if(wavelet)
  {
    const gint64 requested = json_object_get_int_member_with_default(wavelet, "scale", 0);
    const gint64 priority = json_object_get_int_member_with_default(wavelet, "priority", 0);
    if(requested < 1 || requested > 16 || priority < 0 || priority > INT_MAX)
    {
      *err = g_strdup("invalid Retouch wavelet selection");
      return FALSE;
    }
    dt_iop_module_t *m = session_module_at("retouch", priority, err);
    double count = 0;
    if(!m || !session_read_field(m, "num_scales", FALSE, &count, err)) return FALSE;
    wavelet_piece = session_piece(pipe, m);
    if(!wavelet_piece || !wavelet_piece->enabled || count < 1 || requested > count + 1 ||
       !m->so->module || !g_module_symbol(m->so->module, "immage_retouch_display_scale",
                                         (gpointer *)&display_scale) || !display_scale)
    {
      *err = g_strdup("Retouch wavelet preview is unavailable");
      return FALSE;
    }
    wavelet_scale = requested;
  }
// a base's id, which `cancel_base` names, or the full pipe's, which
// `cancel_render` names; without one it runs to the end
  const gint64 stop_id = f == &_s.base || !f ? json_object_get_int_member_with_default(req, "id", 0) : 0;
  _stoppable_t *const stop = !stop_id ? NULL : f ? &_base_stop : &_render_stop;
  if(stop && !_stoppable_start(stop, pipe, stop_id))
  {
    *err = g_strdup("canceled");
    return FALSE;
  }
// the export pipe's device priority, which allows the GPU; the full
// pipes' allows it only with the app's GPU edits (engine.rs, gpu_edits)
  const int devid = diagnostic ? DT_DEVICE_CPU : f == &_s.base && dt_opencl_running()
    ? dt_opencl_lock_device(DT_DEV_PIXELPIPE_EXPORT) : DT_DEVICE_NONE;
// "skip": ops left out of this one frame, every instance, so a slider
// drag need not wait on grain or diffuse. "retouch:fill" leaves out only
// Immage's Fill and Blur instances (every layer) for a visual comparison. a disabled piece carries
// DT_INVALID_HASH (imageop.c, dt_iop_commit_params), which keeps these
// frames off the full frames' cachelines. history is not touched
  JsonArray *skip = json_object_has_member(req, "skip")
    ? json_object_get_array_member(req, "skip") : NULL;
  gboolean fill_all = FALSE;
  if(skip)
    for(guint k = 0; k < json_array_get_length(skip); k++)
      if(!g_strcmp0(json_array_get_string_element(skip, k), "retouch:fill"))
      {
        fill_all = TRUE;
        break;
      }
  typedef struct { dt_dev_pixelpipe_iop_t *piece; dt_hash_t hash; } skipped_t;
  GArray *skipped = g_array_new(FALSE, FALSE, sizeof(skipped_t));
  for(GList *n = skip ? pipe->nodes : NULL; n; n = g_list_next(n))
  {
    dt_dev_pixelpipe_iop_t *piece = n->data;
    if(!piece->enabled || piece == wavelet_piece || piece == tone_piece
       || piece == color_piece || piece == balance_piece || piece == colorzones_piece
       || piece == contrast_piece) continue;
    for(guint k = 0; k < json_array_get_length(skip); k++)
    {
      const char *op = json_array_get_string_element(skip, k);
      if((fill_all && masks_is_fill_instance(piece->module)) || !g_strcmp0(piece->module->op, op))
      {
        const skipped_t s = { piece, piece->hash };
        g_array_append_val(skipped, s);
        piece->enabled = FALSE;
        piece->hash = DT_INVALID_HASH;
        break;
      }
    }
  }
// "have": the client's frames, by hash; one of them is named, not sent
  JsonArray *have = json_object_has_member(req, "have")
    ? json_object_get_array_member(req, "have") : NULL;
  int w = 0, h = 0, ox = 0, oy = 0;
  dt_hash_t kept = DT_INVALID_HASH;
  const char *ppm = json_object_get_string_member_with_default(req, "out", NULL);
  const char *rgba = json_object_get_string_member_with_default(req, "rgba", NULL);
  preview_output_t output = { .path = rgba };
// PPM and non-byte consumers retain their ordinary owned back buffer.
  preview_output_t *sink = warmup || (rgba && !ppm) ? &output : NULL;
  const int cl_errors = darktable.opencl->error_count;
  dt_hash_t wavelet_hash = DT_INVALID_HASH;
  const dt_dev_pixelpipe_display_mask_t saved_display = pipe->mask_display;
  const gboolean saved_bypass = pipe->bypass_blendif;
  if(wavelet_piece)
  {
    // A diagnostic changes display state as well as pixels. Invalidate only
    // from this module onward so upstream modules (demosaic, lens, exposure)
    // remain cached on _s.drag, and mix the mode into piece->hash.
    dt_dev_pixelpipe_cache_invalidate_later(pipe, wavelet_piece->module->iop_order, "diagnostic");
    wavelet_hash = wavelet_piece->hash;
    wavelet_piece->hash = dt_hash(dt_hash(wavelet_hash, "wavelet", 7),
                                  &wavelet_scale, sizeof(wavelet_scale));
    display_scale(wavelet_piece, wavelet_scale);
  }
  dt_hash_t tone_hash = DT_INVALID_HASH;
  if(tone_piece)
  {
    dt_dev_pixelpipe_cache_invalidate_later(pipe, tone_piece->module->iop_order, "diagnostic");
    tone_hash = tone_piece->hash;
    const char *tag = satcurve_mask ? "satcurvergb_mask" : filmic_mask ? "filmic_mask" : "tone_mask";
    tone_piece->hash = dt_hash(tone_hash, tag, strlen(tag));
    display_tone_mask(tone_piece, TRUE);
  }
  dt_hash_t colorzones_hash = DT_INVALID_HASH;
  if(colorzones_piece)
  {
    dt_dev_pixelpipe_cache_invalidate_later(pipe, colorzones_piece->module->iop_order, "diagnostic");
    colorzones_hash = colorzones_piece->hash;
    colorzones_piece->hash = dt_hash(dt_hash(colorzones_hash, "colorzones_mask", 15),
                                     &colorzones_channel, sizeof(colorzones_channel));
    display_colorzones_mask(colorzones_piece, colorzones_channel);
  }
  dt_hash_t contrast_hash = DT_INVALID_HASH;
  if(contrast_piece)
  {
    dt_dev_pixelpipe_cache_invalidate_later(pipe, contrast_piece->module->iop_order, "diagnostic");
    contrast_hash = contrast_piece->hash;
    contrast_piece->hash = dt_hash(dt_hash(contrast_hash, "contrastntexture_mask", 21),
                                   &contrast_band, sizeof(contrast_band));
    display_contrast_mask(contrast_piece, contrast_band);
  }
  dt_hash_t color_hash = DT_INVALID_HASH;
  if(color_piece)
  {
    dt_dev_pixelpipe_cache_invalidate_later(pipe, color_piece->module->iop_order, "diagnostic");
    color_hash = color_piece->hash;
    color_piece->hash = dt_hash(dt_hash(color_hash, "color_mask", 10), &color_mode, sizeof(color_mode));
    display_color_mask(color_piece, color_mode);
  }
  dt_hash_t balance_hash = DT_INVALID_HASH;
  if(balance_piece)
  {
    dt_dev_pixelpipe_cache_invalidate_later(pipe, balance_piece->module->iop_order, "diagnostic");
    balance_hash = balance_piece->hash;
    dt_hash_t hash = dt_hash(balance_hash, "color_balance_mask", sizeof("color_balance_mask") - 1);
    hash = dt_hash(hash, &balance_mode, sizeof(balance_mode));
    hash = dt_hash(hash, &checker_size, sizeof(checker_size));
    hash = dt_hash(hash, checker_1, sizeof(checker_1));
    balance_piece->hash = dt_hash(hash, checker_2, sizeof(checker_2));
    display_balance_mask(balance_piece, balance_mode, checker_size, checker_1, checker_2);
  }
  const gboolean ok = session_render(pipe, devid, width, height,
                              json_object_get_double_member_with_default(req, "scale", 0.0),
                              json_object_get_int_member_with_default(req, "x", 0),
                              json_object_get_int_member_with_default(req, "y", 0),
                              diagnostic ? NULL : have, &w, &h, &ox, &oy, &kept, sink, err);
  if(wavelet_piece)
  {
    display_scale(wavelet_piece, 0);
    wavelet_piece->hash = wavelet_hash;
    pipe->mask_display = saved_display;
    pipe->bypass_blendif = saved_bypass;
  }
  if(tone_piece)
  {
    display_tone_mask(tone_piece, FALSE);
    tone_piece->hash = tone_hash;
    pipe->mask_display = saved_display;
    pipe->bypass_blendif = saved_bypass;
  }
  if(colorzones_piece)
  {
    display_colorzones_mask(colorzones_piece, -1);
    colorzones_piece->hash = colorzones_hash;
    pipe->mask_display = saved_display;
    pipe->bypass_blendif = saved_bypass;
  }
  if(contrast_piece)
  {
    display_contrast_mask(contrast_piece, 0);
    contrast_piece->hash = contrast_hash;
    pipe->mask_display = saved_display;
    pipe->bypass_blendif = saved_bypass;
  }
  if(color_piece)
  {
    display_color_mask(color_piece, 0);
    color_piece->hash = color_hash;
    pipe->mask_display = saved_display;
    pipe->bypass_blendif = saved_bypass;
  }
  if(balance_piece)
  {
    display_balance_mask(balance_piece, 0, 0, NULL, NULL);
    balance_piece->hash = balance_hash;
    pipe->mask_display = saved_display;
    pipe->bypass_blendif = saved_bypass;
  }
  if(stop && _stoppable_end(stop, pipe) && !ok)
  {
    // a stop on the GPU leaves the previous module's cacheline holding a
    // hash but no pixels: its data was on the device only, and the early
    // shutdown test releases it without invalidating the line
    // (pixelpipe_hb.c, _pipe_has_shutdown in _dev_pixelpipe_process_rec).
    // the darkroom rebuilds its pipes after such a stop; this one is kept.
    // a CPU's lines are written whole, so they stay. the full pipe gets no
    // device here but darktable locks one itself when OpenCL runs
    // (dt_dev_pixelpipe_process), and pipe->devid is back to the CPU by now
    if(devid > DT_DEVICE_CPU || (devid == DT_DEVICE_NONE && dt_opencl_running()))
      dt_dev_pixelpipe_cache_flush(pipe);
    g_free(*err);
    *err = g_strdup("canceled");
  }
  for(guint k = 0; k < skipped->len; k++)
  {
    const skipped_t *s = &g_array_index(skipped, skipped_t, k);
    s->piece->enabled = TRUE;
    s->piece->hash = s->hash;
  }
  g_array_free(skipped, TRUE);
  if(devid > DT_DEVICE_CPU) dt_opencl_unlock_device(devid);
  if(!ok) return FALSE;
// the image's size at 100%, after every geometry change, so a client
// can place a zoomed window
// a pipe that failed on its device and was rerun on the CPU
// (pixelpipe_hb.c, dt_dev_pixelpipe_process); the GPU check reads it
  engine_add_int(b, "cl_errors", darktable.opencl->error_count - cl_errors);
  // the drag pipe on the reduced raw measures the reduced image; the page
  // places every frame by the full raw's size (session_drag_ready)
  const float full = f == &_s.drag && _s.drag.small ? _s.small_iscale : 1.0f;
  json_builder_set_member_name(b, "full_width");
  json_builder_add_int_value(b, lroundf(pipe->processed_width * full));
  json_builder_set_member_name(b, "full_height");
  json_builder_add_int_value(b, lroundf(pipe->processed_height * full));
  json_builder_set_member_name(b, "x");
  json_builder_add_int_value(b, ox);
  json_builder_set_member_name(b, "y");
  json_builder_add_int_value(b, oy);
  const double process_ms = engine_ms_since(_req_t0);
  if(kept != DT_INVALID_HASH)
  {
    // a frame of no size, with the hash of the one the client holds
    json_builder_set_member_name(b, "width");
    json_builder_add_int_value(b, 0);
    json_builder_set_member_name(b, "height");
    json_builder_add_int_value(b, 0);
    gchar *hash = g_strdup_printf("%016" PRIx64, kept);
    engine_add_string(b, "hash", hash);
    g_free(hash);
    json_builder_set_member_name(b, "kept");
    json_builder_add_boolean_value(b, TRUE);
    json_builder_set_member_name(b, "process_ms");
    json_builder_add_double_value(b, process_ms);
  }
  else
  {
    session_pixels_t pixels = { 0 };
    if((ppm || (rgba && !sink)) && !session_pixels_get(pipe, &pixels))
    {
      *err = g_strdup("the render left no pixels");
      return FALSE;
    }
    if(ppm && !session_write_ppm(ppm, pixels.bgra, w, h))
    {
      session_pixels_release(&pixels);
      *err = g_strdup_printf("could not write '%s'", ppm);
      return FALSE;
    }
    const gint64 t1 = g_get_monotonic_time();
    double output_ms[4] = {0};
    if(sink) memcpy(output_ms, output.timings, sizeof(output_ms));
    if(rgba && !sink && !session_write_rgba(rgba, pixels.bgra, w, h, output_ms))
    {
      session_pixels_release(&pixels);
      *err = g_strdup_printf("could not write '%s'", rgba);
      return FALSE;
    }
    session_pixels_release(&pixels);
    json_builder_set_member_name(b, "width");
    json_builder_add_int_value(b, w);
    json_builder_set_member_name(b, "height");
    json_builder_add_int_value(b, h);
    // the frame's hash, the same for one rendered again with nothing
    // changed: a client can tell that frame from a new one
    gchar *hash = g_strdup_printf("%016" PRIx64, session_frame_hash(pipe->backbuf_hash));
    engine_add_string(b, "hash", hash);
    g_free(hash);
    json_builder_set_member_name(b, "process_ms");
    json_builder_add_double_value(b, process_ms);
    json_builder_set_member_name(b, "write_ms");
    json_builder_add_double_value(b, engine_ms_since(t1));
    if(sink)
    {
      // This output work is already included in process_ms, not write_ms.
      json_builder_set_member_name(b, "process_output_ms");
      json_builder_add_double_value(b, output.elapsed_ms);
    }
    if(rgba)
    {
      const char *keys[] = { "allocate_ms", "convert_ms", "file_ms", "free_ms" };
      json_builder_set_member_name(b, "output_ms");
      json_builder_begin_object(b);
      for(size_t k = 0; k < G_N_ELEMENTS(keys); k++)
      {
        json_builder_set_member_name(b, keys[k]);
        json_builder_add_double_value(b, output_ms[k]);
      }
      json_builder_end_object(b);
    }
  }
  session_settle(pipe);
  return TRUE;
}

static gboolean _cmd_mask(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *name = json_object_get_string_member_with_default(req, "name", NULL);
  JsonArray *shapes = json_object_has_member(req, "shapes")
    ? json_object_get_array_member(req, "shapes") : NULL;
  if(!name || !masks_mask(name, shapes, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_combine(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *name = json_object_get_string_member_with_default(req, "name", NULL);
  JsonArray *members = json_object_has_member(req, "members")
    ? json_object_get_array_member(req, "members") : NULL;
  JsonNode *rn = json_object_get_member(req, "ranges");
  JsonArray *ranges = rn && JSON_NODE_HOLDS_ARRAY(rn) ? json_node_get_array(rn) : NULL;
  if(!name || !masks_combine(name, members, ranges, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_spots(JsonObject *req, JsonBuilder *b, char **err)
{
// With spots, write the Basic projection and return the resulting spots.
  // An optional observed ID list scopes removal by omission for Heal/Clone.
  if(json_object_has_member(req, "spots")
     && !masks_spots_set(json_object_get_array_member(req, "spots"),
                         json_object_get_array_member(req, "observed_form_ids"), err))
    return FALSE;
  if(!masks_spots_json(b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_spots_enable(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!masks_spots_enable(json_object_get_boolean_member_with_default(req, "on", TRUE), err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_spots_fill(JsonObject *req, JsonBuilder *b, char **err)
{
  return masks_fill_set(req, b, err);
}

static gboolean _cmd_hsl_custom(JsonObject *req, JsonBuilder *b, char **err)
{
  const gboolean has_colors = json_object_has_member(req, "colors") && !json_object_get_null_member(req, "colors");
  const gboolean has_bw = json_object_has_member(req, "bwMode") && !json_object_get_null_member(req, "bwMode");
  const gboolean writing = has_colors || has_bw;
  if(writing)
  {
    if(!masks_hsl_custom_set(req, b, err)) return FALSE;
    _s.unsaved = TRUE;
    return TRUE;
  }
  const char *mask = json_object_has_member(req, "mask") && !json_object_get_null_member(req, "mask")
    ? json_object_get_string_member(req, "mask") : NULL;
  json_builder_set_member_name(b, "colors");
  return masks_hsl_custom_json(mask, b, err);
}

static gboolean _cmd_spot_source(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonObject *spot = json_object_has_member(req, "spot") ? json_object_get_object_member(req, "spot") : NULL;
  if(!spot)
  {
    *err = g_strdup("no spot given");
    return FALSE;
  }
  if(!masks_spot_source(spot, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_masks(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonObject *fields = json_object_has_member(req, "fields")
    ? json_object_get_object_member(req, "fields") : NULL;
  if(!masks_masks(fields, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_sample(JsonObject *req, JsonBuilder *b, char **err)
{
  const int layer = json_object_get_int_member_with_default(req, "layer", 0);
  const char *mask = json_object_has_member(req, "mask") && !json_object_get_null_member(req, "mask")
    ? json_object_get_string_member(req, "mask") : NULL;
  const char *st = json_object_get_string_member_with_default(req, "stage", NULL);
  masks_retouch_layer(layer);
  masks_hsl_stage(mask, layer);
  if(!masks_sample(json_object_get_double_member_with_default(req, "x", 0.5),
              json_object_get_double_member_with_default(req, "y", 0.5),
              json_object_has_member(req, "box") && !json_object_get_null_member(req, "box")
                ? json_object_get_array_member(req, "box") : NULL,
              !g_strcmp0(st, "negadoctor") ? _STAGE_NEGADOCTOR
                : !g_strcmp0(st, "temperature") ? _STAGE_TEMPERATURE
                : !g_strcmp0(st, "retouch") ? _STAGE_RETOUCH
                : !g_strcmp0(st, "retouch_in") ? _STAGE_RETOUCH_IN
                : !g_strcmp0(st, "hsl_in") ? _STAGE_HSL_IN
                : _STAGE_ANCHOR,
              b, err))
    return FALSE;
  return TRUE;
}

static gboolean _cmd_tone_key(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!masks_tone_key(b, err)) return FALSE;
  return TRUE;
}

static dt_iop_module_t *_auto_target(JsonObject *req, const char *op, char **err)
{
  JsonNode *priority = json_object_get_member(req, "priority");
  JsonNode *imgid = json_object_get_member(req, "imgid");
  JsonNode *name = json_object_get_member(req, "name");
  if(!JSON_NODE_HOLDS_VALUE(priority) || json_node_get_value_type(priority) != G_TYPE_INT64
     || json_node_get_int(priority) < 0 || json_node_get_int(priority) > G_MAXINT
     || !imgid || !JSON_NODE_HOLDS_VALUE(imgid) || json_node_get_value_type(imgid) != G_TYPE_INT64
     || json_node_get_int(imgid) != _s.imgid
     || !name || !JSON_NODE_HOLDS_VALUE(name) || json_node_get_value_type(name) != G_TYPE_STRING)
  {
    *err = g_strdup_printf("invalid %s auto target", op);
    return NULL;
  }
  dt_iop_module_t *module = dt_iop_get_module_by_op_priority(_s.dev.iop, op, json_node_get_int(priority));
  if(!module || g_list_find(_s.deleted, module)
     || g_strcmp0(module->multi_name_hand_edited ? module->multi_name : "", json_node_get_string(name)))
  {
    *err = g_strdup_printf("%s auto target no longer matches", op);
    return NULL;
  }
  return module;
}

// AgX's settings `fields` as they bring the open photo closest to its
// camera's JPEG: the file beside it, or else its embedded preview.
// `exposure` is the exposure module as the app starts a photo
static gboolean _cmd_match_camera(JsonObject *req, JsonBuilder *b, char **err)
{
  return match_camera(req, b, err);
}

static gboolean _cmd_agx_auto(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!json_object_has_member(req, "priority")) return masks_agx_auto(NULL, NULL, FALSE, b, err);
  dt_iop_module_t *target = _auto_target(req, "agx", err);
  return target && masks_agx_auto(target, NULL, FALSE, b, err);
}

static gboolean _cmd_toneequal_auto(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *action = json_object_get_string_member_with_default(req, "action", NULL);
  if(!g_strcmp0(action, "histogram"))
  {
    dt_iop_module_t *target = _auto_target(req, "toneequal", err);
    return target && masks_toneequal_histogram(target, b, err);
  }
  const gboolean contrast = !g_strcmp0(action, "contrast");
  if(!contrast && g_strcmp0(action, "exposure"))
  {
    *err = g_strdup("invalid tone equalizer auto adjustment");
    return FALSE;
  }
  dt_iop_module_t *target = _auto_target(req, "toneequal", err);
  return target && masks_toneequal_auto(target, contrast, b, err);
}

static gboolean _read_picker_box(JsonObject *req, float area[4], gboolean point, char **err)
{
  JsonNode *node = json_object_get_member(req, "box");
  JsonArray *box = node && JSON_NODE_HOLDS_ARRAY(node) ? json_node_get_array(node) : NULL;
  if(!box || json_array_get_length(box) != 4)
  {
    *err = g_strdup("invalid picker area");
    return FALSE;
  }
  for(guint i = 0; i < 4; i++)
  {
    JsonNode *coord = json_array_get_element(box, i);
    const GType type = JSON_NODE_HOLDS_VALUE(coord) ? json_node_get_value_type(coord) : G_TYPE_INVALID;
    const double value = type == G_TYPE_DOUBLE || type == G_TYPE_INT64 ? json_node_get_double(coord) : -1.0;
    if(!(value >= 0.0 && value <= 1.0))
    {
      *err = g_strdup("invalid picker coordinate");
      return FALSE;
    }
    area[i] = value;
  }
  if(point ? (area[0] > area[2] || area[1] > area[3])
           : (area[0] >= area[2] || area[1] >= area[3]))
  {
    *err = g_strdup("empty picker area");
    return FALSE;
  }
  return TRUE;
}

static gboolean _read_picker_area(JsonObject *req, float area[4], char **err)
{
  return _read_picker_box(req, area, FALSE, err);
}

static gboolean _cmd_exposure_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "exposure", err);
  float area[4];
  double lightness = json_object_get_double_member_with_default(req, "target_lightness", -1);
  if(!target || !_read_picker_area(req, area, err)) return FALSE;
  if(!isfinite(lightness) || lightness < 0 || lightness > 100)
  {
    *err = g_strdup("invalid exposure target lightness");
    return FALSE;
  }
  return masks_exposure_pick(target, area, lightness, b, err);
}

static gboolean _cmd_exposure_info(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "exposure", err);
  return target && masks_exposure_info(target, b, err);
}

static gboolean _cmd_rgblevels_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "rgblevels", err);
  JsonNode *channel_node = json_object_get_member(req, "channel");
  JsonNode *mode_node = json_object_get_member(req, "mode");
  const gint64 channel = channel_node && JSON_NODE_HOLDS_VALUE(channel_node)
    && json_node_get_value_type(channel_node) == G_TYPE_INT64 ? json_node_get_int(channel_node) : -1;
  const gint64 mode = mode_node && JSON_NODE_HOLDS_VALUE(mode_node)
    && json_node_get_value_type(mode_node) == G_TYPE_INT64 ? json_node_get_int(mode_node) : -1;
  float area[4];
  const gboolean has_area = json_object_has_member(req, "box");
  if(!target) return FALSE;
  if(channel < 0 || channel > 2 || mode < 0 || mode > 3 || (mode && !has_area))
  { *err = g_strdup("invalid RGB levels picker"); return FALSE; }
  return (!has_area || _read_picker_box(req, area, mode != 0, err))
    && masks_rgblevels_pick(target, has_area ? area : NULL, channel, mode, b, err);
}

static gboolean _cmd_filmic_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "filmicrgb", err);
  JsonNode *mode_node = json_object_get_member(req, "mode");
  const gint64 mode = mode_node && json_node_get_value_type(mode_node) == G_TYPE_INT64
    ? json_node_get_int(mode_node) : -1;
  const gboolean has_area = json_object_has_member(req, "box");
  float area[4];
  if(!target) return FALSE;
  if(mode < 0 || mode > 3 || (mode && !has_area))
  { *err = g_strdup("invalid Filmic picker mode or area"); return FALSE; }
  return (!has_area || _read_picker_area(req, area, err))
    && masks_filmic_pick(target, has_area ? area : NULL, mode, b, err);
}

static gboolean _cmd_agx_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "agx", err);
  float area[4];
  return target && _read_picker_area(req, area, err) && masks_agx_auto(
    target, area, json_object_get_boolean_member_with_default(req, "pivot", FALSE), b, err);
}

static gboolean _cmd_profilegamma_auto(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "profile_gamma", err);
  return target && masks_profilegamma_auto(target, NULL, NULL, b, err);
}

static gboolean _cmd_profilegamma_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *field = json_object_get_string_member_with_default(req, "field", "");
  if(g_strcmp0(field, "grey_point") && g_strcmp0(field, "shadows_range") && g_strcmp0(field, "dynamic_range"))
  {
    *err = g_strdup("invalid input profile picker field");
    return FALSE;
  }
  dt_iop_module_t *target = _auto_target(req, "profile_gamma", err);
  float area[4];
  return target && _read_picker_area(req, area, err)
         && masks_profilegamma_auto(target, field, area, b, err);
}

static gboolean _cmd_colorbalance_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *field = json_object_get_string_member_with_default(req, "field", "");
  if(g_strcmp0(field, "global_H") && g_strcmp0(field, "shadows_H") && g_strcmp0(field, "midtones_H")
     && g_strcmp0(field, "highlights_H") && g_strcmp0(field, "white_fulcrum") && g_strcmp0(field, "grey_fulcrum"))
  {
    *err = g_strdup("invalid color balance picker field");
    return FALSE;
  }
  dt_iop_module_t *target = _auto_target(req, "colorbalancergb", err);
  float area[4];
  return target && _read_picker_area(req, area, err)
         && masks_colorbalance_pick(target, area, field,
           json_object_get_boolean_member_with_default(req, "sample_hue", FALSE), b, err);
}

static gboolean _cmd_colorequal_white_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorequal", err);
  float area[4];
  return target && _read_picker_area(req, area, err) && masks_colorequal_pick(target, area, FALSE, b, err);
}

static gboolean _cmd_colorequal_hue_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorequal", err);
  float area[4];
  return target && _read_picker_area(req, area, err) && masks_colorequal_pick(target, area, TRUE, b, err);
}

static gboolean _cmd_monochrome_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "monochrome", err);
  float area[4];
  return target && _read_picker_area(req, area, err) && masks_monochrome_pick(target, area, b, err);
}

static gboolean _cmd_channelmixerrgb_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "channelmixerrgb", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_channelmixerrgb_pick(target, area, b, err);
}

static gboolean _cmd_colorharmonizer_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorharmonizer", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_colorharmonizer_pick(target, area, b, err);
}

static gboolean _cmd_colorharmonizer_auto(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorharmonizer", err);
  return target && masks_colorharmonizer_auto(target, b, err);
}

static gboolean _cmd_graduatednd_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "graduatednd", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_graduatednd_pick(target, area, b, err);
}

static gboolean _cmd_splittoning_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "splittoning", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_splittoning_pick(target, area, b, err);
}

static gboolean _cmd_colorize_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorize", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_colorize_pick(target, area, b, err);
}

static gboolean _cmd_borders_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "borders", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_borders_pick(target, area, b, err);
}

static gboolean _cmd_watermark_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "watermark", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_watermark_pick(target, area, b, err);
}

static gboolean _cmd_colorzones_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorzones", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_colorzones_pick(target, area, b, err);
}

static gboolean _cmd_colorchecker_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorchecker", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_colorchecker_pick(target, area, b, err);
}

static gboolean _cmd_colorbalance_lgg_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "colorbalance", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_colorbalance_lgg_pick(target, area, b, err);
}

static gboolean _cmd_satcurvergb_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "satcurvergb", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_satcurvergb_pick(target, area, b, err);
}

static gboolean _cmd_satcurvergb_histogram(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "satcurvergb", err);
  return target && masks_satcurvergb_histogram(target, b, err);
}

static gboolean _cmd_tonecurve_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "tonecurve", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_tonecurve_pick(target, area, b, err);
}

static gboolean _cmd_rgbcurve_pick(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "rgbcurve", err);
  float area[4];
  return target && _read_picker_box(req, area, TRUE, err) && masks_rgbcurve_pick(target, area, b, err);
}

static gboolean _cmd_rgbcurve_set_values(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "rgbcurve", err);
  if(!target) return FALSE;
  JsonNode *channel_node = json_object_get_member(req, "channel");
  JsonNode *mode_node = json_object_get_member(req, "mode");
  const gint64 channel = channel_node && JSON_NODE_HOLDS_VALUE(channel_node)
    && json_node_get_value_type(channel_node) == G_TYPE_INT64 ? json_node_get_int(channel_node) : -1;
  const gint64 mode = mode_node && JSON_NODE_HOLDS_VALUE(mode_node)
    && json_node_get_value_type(mode_node) == G_TYPE_INT64 ? json_node_get_int(mode_node) : 99;
  if(channel < 0 || channel > 2 || mode < -1 || mode > 1)
  {
    *err = g_strdup("invalid RGB curve picker channel or mode");
    return FALSE;
  }
  float area[4];
  return _read_picker_area(req, area, err)
    && masks_rgbcurve_set_values(target, area, (int)channel, (int)mode, b, err);
}

static gboolean _cmd_graduatednd_points(JsonObject *req, JsonBuilder *b, char **err)
{
  dt_iop_module_t *target = _auto_target(req, "graduatednd", err);
  if(!target) return FALSE;
  const gboolean to_grad = !g_strcmp0(json_object_get_string_member_with_default(req, "mode", "from_grad"), "to_grad");
  if(to_grad)
  {
    const float xa = (float)json_object_get_double_member_with_default(req, "xa", 0.1);
    const float ya = (float)json_object_get_double_member_with_default(req, "ya", 0.5);
    const float xb = (float)json_object_get_double_member_with_default(req, "xb", 0.9);
    const float yb = (float)json_object_get_double_member_with_default(req, "yb", 0.5);
    return masks_graduatednd_points(target, TRUE, xa, ya, xb, yb, b, err);
  }
  const float rotation = (float)json_object_get_double_member_with_default(req, "rotation", 0.0);
  const float offset = (float)json_object_get_double_member_with_default(req, "offset", 50.0);
  return masks_graduatednd_points(target, FALSE, rotation, offset, 0.0f, 0.0f, b, err);
}

static gboolean _cmd_upright(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonArray *guides = json_object_has_member(req, "guides")
    ? json_object_get_array_member(req, "guides") : NULL;
  if(!masks_upright(json_object_get_string_member_with_default(req, "mode", "auto"), guides,
               json_object_get_double_member_with_default(req, "aspect", 1.0), b, err))
    return FALSE;
  return TRUE;
}

static gboolean _cmd_points(JsonObject *req, JsonBuilder *b, char **err)
{
  // `path`: the photo the points belong to; refused unless it is the one open, whose geometry they would take
  const char *want = json_object_get_string_member_with_default(req, "path", NULL);
  if(want)
  {
    char open[PATH_MAX] = { 0 };
    gboolean from_cache = FALSE;
    dt_image_full_path(_s.imgid, open, sizeof(open), &from_cache);
    if(g_strcmp0(open, want))
    {
      *err = g_strdup("not the open photo");
      return FALSE;
    }
  }
  masks_points(json_object_has_member(req, "points") ? json_object_get_array_member(req, "points") : NULL,
          !g_strcmp0(json_object_get_string_member_with_default(req, "to", "shown"), "shown"),
          !g_strcmp0(json_object_get_string_member_with_default(req, "from", ""), "oriented"), b);
  return TRUE;
}

static gboolean _cmd_ai_object(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  if(!ai_select(req, b, err)) return FALSE;
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
  return TRUE;
}

static gboolean _cmd_ai_denoise(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  if(!ai_denoise(json_object_get_int_member_with_default(req, "imgid", 0),
                  json_object_get_double_member_with_default(req, "strength", 1.0),
                  json_object_get_double_member_with_default(req, "detail", 0.0),
                  json_object_get_int_member_with_default(req, "tag", 0), b, err))
    return FALSE;
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
  return TRUE;
}

// AI Denoise's module (darktable's aidenoise) and its planes (ai.c): prepare
// one on the denoise thread (tagged; progress lines first), cancel it, ask
// which photos have one, and keep the cache folder under a size
static gboolean _cmd_aidenoise_prepare(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  return ai_plane_prepare(json_object_get_int_member_with_default(req, "imgid", 0),
                          json_object_get_int_member_with_default(req, "tag", 0), b, err);
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
}

static gboolean _cmd_aidenoise_cancel(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  return ai_plane_cancel(json_object_get_int_member_with_default(req, "tag", 0), b, err);
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
}

// with `refresh`, the open photo's pipes drop what they cached from the
// aidenoise module on, so a plane that has become ready replaces the
// pass-through in the next render
static gboolean _cmd_aidenoise_status(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  JsonArray *ids = json_object_has_member(req, "imgids") ? json_object_get_array_member(req, "imgids") : NULL;
  if(!ai_plane_status(ids, b, err)) return FALSE;
  if(json_object_get_boolean_member_with_default(req, "refresh", FALSE) && _s.open)
  {
    const dt_iop_module_t *m = dt_iop_get_module_by_op_priority(_s.dev.iop, "aidenoise", 0);
    if(m && m->iop_order != INT_MAX) masks_invalidate_from(m->iop_order, "aidenoise plane ready");
    session_changed(DT_DEV_PIPE_SYNCH);
  }
  return TRUE;
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
}

static gboolean _cmd_aidenoise_cache(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  return ai_plane_cache(json_object_get_boolean_member_with_default(req, "clear", FALSE),
                        json_object_get_int_member_with_default(req, "limit_mb", 0), b, err);
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
}

static gboolean _cmd_ai_denoise_preview(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  if(!ai_denoise_preview(json_object_get_int_member_with_default(req, "imgid", 0),
                          json_object_get_double_member_with_default(req, "u", 0.5),
                          json_object_get_double_member_with_default(req, "v", 0.5),
                          json_object_get_int_member_with_default(req, "size", 512),
                          json_object_get_boolean_member_with_default(req, "inplace", FALSE),
                          json_object_has_member(req, "edits") ? json_object_get_array_member(req, "edits") : NULL,
                          json_object_get_string_member_with_default(req, "mask", NULL),
                          json_object_get_string_member_with_default(req, "out", NULL), b, err))
    return FALSE;
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
  return TRUE;
}

// the page has dropped the undo steps that could name old pixel-mask entries:
// the entries no saved history references go, on the AI thread (queued only)
static gboolean _cmd_dtdata_sweep(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  ai_sweep(json_object_get_int_member_with_default(req, "imgid", 0));
#endif
  return TRUE;
}

static gboolean _cmd_ai_depth(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  if(!ai_select(req, b, err)) return FALSE;
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
  return TRUE;
}

static gboolean _cmd_ai_mask(JsonObject *req, JsonBuilder *b, char **err)
{
#ifdef HAVE_AI
  if(!ai_select(req, b, err)) return FALSE;
#else
  *err = g_strdup("this engine was built without AI (USE_AI=OFF)");
  return FALSE;
#endif
  return TRUE;
}

static gboolean _cmd_range_map(JsonObject *req, JsonBuilder *b, char **err)
{
  JsonArray *ranges = json_object_has_member(req, "ranges")
    ? json_object_get_array_member(req, "ranges") : NULL;
  const char *dest = json_object_get_string_member_with_default(req, "out", NULL);
  const int w = json_object_get_int_member_with_default(req, "width", 320);
  const int h = json_object_get_int_member_with_default(req, "height", 213);
  const int layer = json_object_get_int_member_with_default(req, "layer", 0);
  const char *mask = json_object_has_member(req, "mask") && !json_object_get_null_member(req, "mask")
    ? json_object_get_string_member(req, "mask") : NULL;
  const char *st = json_object_get_string_member_with_default(req, "stage", NULL);
  const _stage_t stage = !g_strcmp0(st, "hsl_in") ? _STAGE_HSL_IN
    : (!g_strcmp0(st, "retouch_in") || json_object_get_boolean_member_with_default(req, "retouchInput", FALSE))
      ? _STAGE_RETOUCH_IN : _STAGE_ANCHOR;
  masks_retouch_layer(layer);
  masks_hsl_stage(mask, layer);
  if(!dest || !masks_range_map(ranges, w, h, stage, mask, dest, err)) return FALSE;
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, h);
  return TRUE;
}

static gboolean _cmd_zones(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *dest = json_object_get_string_member_with_default(req, "out", NULL);
  const int w = json_object_get_int_member_with_default(req, "width", 320);
  const int h = json_object_get_int_member_with_default(req, "height", 213);
  const float tw = CLAMP(json_object_get_double_member_with_default(req, "transition", 0.5), 0.05, 1.0);
  const char *st = json_object_get_string_member_with_default(req, "stage", "before");
  const _stage_t stage = !g_strcmp0(st, "after") ? _STAGE_TONEMAPPER
    : !g_strcmp0(st, "unplaced") ? _STAGE_UNPLACED : _STAGE_ANCHOR;
  if(!dest || w < 1 || h < 1 || !masks_zones(w, h, tw, stage, dest, b, err)) return FALSE;
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, h);
  return TRUE;
}

static gboolean _cmd_mask_map(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *name = json_object_get_string_member_with_default(req, "name", NULL);
  const char *op = json_object_get_string_member_with_default(req, "op", NULL);
  const char *dest = json_object_get_string_member_with_default(req, "out", NULL);
  int w = json_object_get_int_member_with_default(req, "width", 320);
  int h = json_object_get_int_member_with_default(req, "height", 213);
// a view, as `render` takes one: the map is of that window
  const double scale = json_object_get_double_member_with_default(req, "scale", 0.0);
  const int x = json_object_get_int_member_with_default(req, "x", 0);
  const int y = json_object_get_int_member_with_default(req, "y", 0);
  const gboolean invert = json_object_get_boolean_member_with_default(req, "invert", FALSE);
  if((!name && !op) || !dest || !masks_mask_map(name, op, invert, &w, &h, scale, x, y, dest, err)) return FALSE;
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, h);
  return TRUE;
}

static gboolean _cmd_mask_rename(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *name = json_object_get_string_member_with_default(req, "name", NULL);
  const char *to = json_object_get_string_member_with_default(req, "to", NULL);
  if(!name || !masks_mask_rename(name, to, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_mask_delete(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *name = json_object_get_string_member_with_default(req, "name", NULL);
  if(!name || !masks_mask_delete(name, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_look(JsonObject *req, JsonBuilder *b, char **err)
{
  const char *path = json_object_get_string_member_with_default(req, "path", NULL);
  if(!looks_look(path, err)) return FALSE;
  json_builder_set_member_name(b, "look");
  const char *name = looks_look_name();
  if(name) json_builder_add_string_value(b, name); else json_builder_add_null_value(b);
  return TRUE;
}

static gboolean _cmd_agx_presets(JsonObject *req, JsonBuilder *b, char **err)
{
  if(!looks_agx_presets(req, b, err)) return FALSE;
  return TRUE;
}

static gboolean _cmd_look_amount(JsonObject *req, JsonBuilder *b, char **err)
{
  looks_look_amount(json_object_get_double_member_with_default(req, "amount", 100.0));
  return TRUE;
}

static gboolean _cmd_preview(JsonObject *req, JsonBuilder *b, char **err)
{
  int w = 0, h = 0;
  const char *rgba = json_object_get_string_member_with_default(req, "rgba", NULL);
  if(!rgba || !session_preview(req, &w, &h, err)) return FALSE;
  session_pixels_t pixels;
  if(!session_pixels_get(_s.preview, &pixels))
  {
    *err = g_strdup("the preview left no pixels");
    return FALSE;
  }
  const gboolean written = session_write_rgba(rgba, pixels.bgra, w, h, NULL);
  session_pixels_release(&pixels);
  if(!written)
  {
    *err = g_strdup_printf("could not write '%s'", rgba);
    return FALSE;
  }
  session_settle(_s.preview);
  json_builder_set_member_name(b, "width");
  json_builder_add_int_value(b, w);
  json_builder_set_member_name(b, "height");
  json_builder_add_int_value(b, h);
  // the photo this frame is of: the assistant link checks it against the
  // photo the page reported, so a window that changed photos is noticed
  json_builder_set_member_name(b, "imgid");
  json_builder_add_int_value(b, _s.imgid);
  return TRUE;
}

static gboolean _cmd_save(JsonObject *req, JsonBuilder *b, char **err)
{
  // `sidecar`: write the XMP although this engine runs without sidecars
  const gboolean force = json_object_has_member(req, "sidecar") && json_object_get_boolean_member(req, "sidecar");
  if(!session_save_ex(err, force)) return FALSE;
  json_builder_set_member_name(b, "edited");
  json_builder_add_boolean_value(b, _s.open && dt_image_altered(_s.imgid));
  return TRUE;
}

// the user's first change to a new photo: what is unsaved of the
// defaults goes into the baseline first, and later saves leave it be
static gboolean _cmd_baseline_end(JsonObject *req, JsonBuilder *b, char **err)
{
  const gboolean ok = !_s.open || !_s.baseline || !_s.unsaved || _s.before || session_save(err);
  // over even when the sidecar cannot be written (a read-only folder): the
  // library has the baseline by then, and the photo stays unsaved
  _s.baseline = FALSE;
  return ok;
}

static gboolean _cmd_before(JsonObject *req, JsonBuilder *b, char **err)
{
  const gboolean on = json_object_get_boolean_member_with_default(req, "on", FALSE);
// the client sends this ahead of the Before view's settings, so the
// edit is still here for export to find in the library (export_export)
  if(on && !_s.before && _s.open && _s.unsaved) dt_dev_write_history_ext(&_s.dev, _s.imgid);
  _s.before = on;
  return TRUE;
}

static gboolean _cmd_close(JsonObject *req, JsonBuilder *b, char **err)
{
  session_close_session();
  return TRUE;
}

static gboolean _cmd_quit(JsonObject *req, JsonBuilder *b, char **err)
{
  session_save_pending();
  session_close_session();
  return TRUE;
}

// the commands the stdin reader and the export pool answer themselves
// (_read_requests), listed so the table names every command. one that comes
// here anyway is as unknown as before
static gboolean _cmd_reader_only(JsonObject *req, JsonBuilder *b, char **err)
{
  *err = g_strdup_printf("unknown cmd '%s'", json_object_get_string_member(req, "cmd"));
  return FALSE;
}

static const eng_cmd_t _commands[] =
{
  { "open", _cmd_open, 0 },
  { "history", _cmd_history, 0 },
  { "folder", _cmd_folder, 0 },
  { "import", _cmd_import, 0 },
  { "xmp_read", _cmd_xmp_read, 0 },
  { "thumb", _cmd_thumb, 0 },
  { "analysis_preview", _cmd_analysis_preview, 0 },
  { "prefetch", _cmd_prefetch, 0 },
  { "rest", _cmd_rest, 0 },
  { "meta", _cmd_meta, 0 },
  { "keywords", _cmd_keywords, 0 },
  { "data_backup", _cmd_data_backup, 0 },
  { "ai_accel", _cmd_ai_accel, 0 },
  { "opencl", _cmd_opencl, 0 },
  { "parity", _cmd_parity, 0 },
  { "keywords_set", _cmd_keywords_set, 0 },
  { "capture_times", _cmd_capture_times, 0 },
  { "meta_set", _cmd_meta_set, 0 },
  { "location_set", _cmd_location_set, 0 },
  { "export", _cmd_export, 0 },
  { "print", _cmd_print, 0 },
  { "print_profiles", _cmd_print_profiles, 0 },
  { "print_profile_add", _cmd_print_profile_add, 0 },
  { "printers", _cmd_printers, 0 },
  { "printer", _cmd_printer, 0 },
  { "softproof", _cmd_softproof, 0 },
  { "rawoverexposed", _cmd_rawoverexposed, 0 },
  { "export_hold", _cmd_export_hold, 0 },
  { "fonts", _cmd_fonts, 0 },
  { "export_formats", _cmd_export_formats, 0 },
  { "spektra_stocks", _cmd_spektra_stocks, 0 },
  { "spektra_packs", _cmd_spektra_packs, 0 },
  { "spektra_fetch", _cmd_spektra_fetch, 0 },
  { "copy", _cmd_copy, 0 },
  { "remove_copy", _cmd_remove_copy, 0 },
  { "forget", _cmd_forget, 0 },
  { "forget_folder", _cmd_forget_folder, 0 },
  { "sidecars", _cmd_sidecars, 0 },
  { "version", _cmd_version, 0 },
  { "hdr_merge", _cmd_hdr_merge, 0 },
  { "roundtrip_test", _cmd_roundtrip_test, 0 },
  { "lama_remove", _cmd_lama_remove, 0 },
  { "lama_identity_check", _cmd_lama_identity_check, 0 },
  { "lama_apply", _cmd_lama_apply, 0 },
  { "lama_apply_check", _cmd_lama_apply_check, 0 },
  { "remove_inplace", _cmd_removal, 0 },
  { "removal_masks", _cmd_removal, 0 },
  { "enhance_check", _cmd_enhance, 0 },
  { "enhance_apply", _cmd_enhance, 0 },
  { "enhance_recipe", _cmd_enhance, 0 },
#ifdef HAVE_PANO
  { "pano_merge", _cmd_pano_merge, 0 },
  { "pano_preview", _cmd_pano_merge, 0 },
#endif
  { "unpack", _cmd_unpack, 0 },
  { "style_forget", _cmd_style_forget, 0 },
  { "paste_batch", _cmd_paste_batch, 0 },
  { "history_discard", _cmd_history_discard, 0 },
  { "snapshot", _cmd_snapshot, 0 },
  { "set", _cmd_set, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "color_profiles", _cmd_color_profiles, _CMD_NEEDS_OPEN },
  { "wb_presets", _cmd_wb_presets, _CMD_NEEDS_OPEN },
  { "lut_files", _cmd_lut_files, _CMD_NEEDS_OPEN },
  { "checker_analyze", checker_analyze, _CMD_NEEDS_OPEN },
  { "colormapping_acquire", _cmd_colormapping_acquire, _CMD_NEEDS_OPEN },
  { "lut_folder", _cmd_lut_folder, 0 },
  { "thumb_threads", _cmd_thumb_threads, 0 },
  { "watermarks", _cmd_watermarks, 0 },
  { "rasterfile_info", _cmd_rasterfile_info, _CMD_NEEDS_OPEN },
  { "rasterfile_import", _cmd_rasterfile_import, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "rasterfile_clear", _cmd_rasterfile_clear, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "liquify_get", _cmd_liquify_get, _CMD_NEEDS_OPEN },
  { "liquify_set", _cmd_liquify_set, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "lenses", _cmd_lenses, _CMD_NEEDS_OPEN },
  { "module_state", _cmd_module_state, _CMD_NEEDS_OPEN },
  { "presets", _cmd_presets, 0 },
  { "get", _cmd_get, _CMD_NEEDS_OPEN },
  { "module_schema", _cmd_module_schema, _CMD_NEEDS_OPEN },
  { "instances", _cmd_instances, _CMD_NEEDS_OPEN },
  { "instance", _cmd_instance, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "order_info", _cmd_order_info, _CMD_NEEDS_OPEN },
  { "order", _cmd_order, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "render", _cmd_render, _CMD_NEEDS_OPEN },
  { "mask", _cmd_mask, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "combine", _cmd_combine, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "spots", _cmd_spots, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "spots_enable", _cmd_spots_enable, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "spots_fill", _cmd_spots_fill, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "hsl_custom", _cmd_hsl_custom, _CMD_NEEDS_OPEN },
  { "spot_source", _cmd_spot_source, _CMD_NEEDS_OPEN },
  { "masks", _cmd_masks, _CMD_NEEDS_OPEN },
  { "sample", _cmd_sample, _CMD_NEEDS_OPEN },
  { "colorequal_hue_pick", _cmd_colorequal_hue_pick, _CMD_NEEDS_OPEN },
  { "colorbalance_pick", _cmd_colorbalance_pick, _CMD_NEEDS_OPEN },
  { "colorequal_white_pick", _cmd_colorequal_white_pick, _CMD_NEEDS_OPEN },
  { "colorharmonizer_pick", _cmd_colorharmonizer_pick, _CMD_NEEDS_OPEN },
  { "colorharmonizer_auto", _cmd_colorharmonizer_auto, _CMD_NEEDS_OPEN },
  { "graduatednd_pick", _cmd_graduatednd_pick, _CMD_NEEDS_OPEN },
  { "splittoning_pick", _cmd_splittoning_pick, _CMD_NEEDS_OPEN },
  { "colorize_pick", _cmd_colorize_pick, _CMD_NEEDS_OPEN },
  { "borders_pick", _cmd_borders_pick, _CMD_NEEDS_OPEN },
  { "watermark_pick", _cmd_watermark_pick, _CMD_NEEDS_OPEN },
  { "colorzones_pick", _cmd_colorzones_pick, _CMD_NEEDS_OPEN },
  { "colorchecker_pick", _cmd_colorchecker_pick, _CMD_NEEDS_OPEN },
  { "colorbalance_lgg_pick", _cmd_colorbalance_lgg_pick, _CMD_NEEDS_OPEN },
  { "satcurvergb_pick", _cmd_satcurvergb_pick, _CMD_NEEDS_OPEN },
  { "satcurvergb_histogram", _cmd_satcurvergb_histogram, _CMD_NEEDS_OPEN },
  { "tonecurve_pick", _cmd_tonecurve_pick, _CMD_NEEDS_OPEN },
  { "rgbcurve_pick", _cmd_rgbcurve_pick, _CMD_NEEDS_OPEN },
  { "rgbcurve_set_values", _cmd_rgbcurve_set_values, _CMD_NEEDS_OPEN },
  { "graduatednd_points", _cmd_graduatednd_points, _CMD_NEEDS_OPEN },
  { "channelmixerrgb_pick", _cmd_channelmixerrgb_pick, _CMD_NEEDS_OPEN },
  { "monochrome_pick", _cmd_monochrome_pick, _CMD_NEEDS_OPEN },
  { "profilegamma_auto", _cmd_profilegamma_auto, _CMD_NEEDS_OPEN },
  { "profilegamma_pick", _cmd_profilegamma_pick, _CMD_NEEDS_OPEN },
  { "toneequal_auto", _cmd_toneequal_auto, _CMD_NEEDS_OPEN },
  { "tone_key", _cmd_tone_key, _CMD_NEEDS_OPEN },
  { "agx_auto", _cmd_agx_auto, _CMD_NEEDS_OPEN },
  { "match_camera", _cmd_match_camera, _CMD_NEEDS_OPEN },
  { "exposure_pick", _cmd_exposure_pick, _CMD_NEEDS_OPEN },
  { "exposure_info", _cmd_exposure_info, _CMD_NEEDS_OPEN },
  { "rgblevels_pick", _cmd_rgblevels_pick, _CMD_NEEDS_OPEN },
  { "filmic_pick", _cmd_filmic_pick, _CMD_NEEDS_OPEN },
  { "agx_pick", _cmd_agx_pick, _CMD_NEEDS_OPEN },
  { "upright", _cmd_upright, _CMD_NEEDS_OPEN },
  { "points", _cmd_points, _CMD_NEEDS_OPEN },
  { "ai_object", _cmd_ai_object, _CMD_NEEDS_OPEN },
  { "ai_denoise", _cmd_ai_denoise, 0 },
  { "ai_denoise_preview", _cmd_ai_denoise_preview, 0 },
  { "aidenoise_prepare", _cmd_aidenoise_prepare, 0 },
  { "aidenoise_cancel", _cmd_aidenoise_cancel, 0 },
  { "aidenoise_status", _cmd_aidenoise_status, 0 },
  { "aidenoise_cache", _cmd_aidenoise_cache, 0 },
  { "dtdata_sweep", _cmd_dtdata_sweep, 0 },
  { "ai_depth", _cmd_ai_depth, _CMD_NEEDS_OPEN },
  { "ai_mask", _cmd_ai_mask, _CMD_NEEDS_OPEN },
  { "range_map", _cmd_range_map, _CMD_NEEDS_OPEN },
  { "zones", _cmd_zones, _CMD_NEEDS_OPEN },
  { "mask_map", _cmd_mask_map, _CMD_NEEDS_OPEN },
  { "mask_rename", _cmd_mask_rename, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "mask_delete", _cmd_mask_delete, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "look", _cmd_look, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "agx_presets", _cmd_agx_presets, _CMD_NEEDS_OPEN },
  { "look_amount", _cmd_look_amount, _CMD_NEEDS_OPEN | _CMD_EDITS },
  { "preview", _cmd_preview, _CMD_NEEDS_OPEN },
  { "save", _cmd_save, _CMD_NEEDS_OPEN },
  { "baseline_end", _cmd_baseline_end, _CMD_NEEDS_OPEN },
  { "before", _cmd_before, _CMD_NEEDS_OPEN },
  { "close", _cmd_close, _CMD_NEEDS_OPEN },
  { "quit", _cmd_quit, 0 },
  { "cancel_base", _cmd_reader_only, _CMD_NEEDS_OPEN },
  { "cancel_render", _cmd_reader_only, _CMD_NEEDS_OPEN },
  { "export_release", _cmd_reader_only, _CMD_NEEDS_OPEN },
  { "merge_cancel", _cmd_reader_only, _CMD_NEEDS_OPEN },
};

// what a photo opened for its edit alone serves: the requests that read and
// write module params, apply a look and save. any other that needs the open
// photo draws, maps shapes or reads pixels through the pipe it lacks, as do
// the GPU check's followers and soft proofing among the rest
static gboolean _pipeless_serves(const eng_cmd_t *entry)
{
  // module_state switches off a tone mapper a pasted one replaces
  // (Session.disableOtherToneMappers); close ends the last target's session
  static const char *const edits[] = { "set", "get", "save", "baseline_end", "look", "look_amount",
                                       "module_state", "close" };
  if(!g_strcmp0(entry->name, "parity") || !g_strcmp0(entry->name, "softproof")
     || !g_strcmp0(entry->name, "rawoverexposed")
     || !g_strcmp0(entry->name, "rasterfile_info")
     || !g_strcmp0(entry->name, "rasterfile_import")
     || !g_strcmp0(entry->name, "rasterfile_clear")
     || !g_strcmp0(entry->name, "liquify_get")
     || !g_strcmp0(entry->name, "liquify_set")) return FALSE;
  if(!(entry->flags & _CMD_NEEDS_OPEN)) return TRUE;
  for(size_t k = 0; k < G_N_ELEMENTS(edits); k++)
    if(!g_strcmp0(entry->name, edits[k])) return TRUE;
  return FALSE;
}

static void _handle(JsonObject *req, FILE *out)
{
  const char *cmd = json_object_has_member(req, "cmd")
    ? json_object_get_string_member(req, "cmd") : NULL;
  char *err = NULL;
  const gint64 t0 = g_get_monotonic_time();
  _req_t0 = t0;

  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);

  const eng_cmd_t *entry = NULL;
  for(size_t k = 0; k < G_N_ELEMENTS(_commands); k++)
    if(!g_strcmp0(cmd, _commands[k].name))
    {
      entry = &_commands[k];
      break;
    }

  // a request the table does not know, and any that needs an open photo,
  // is refused first while none is open (quit is the one that never is)
  if((!entry || (entry->flags & _CMD_NEEDS_OPEN)) && !_s.open && g_strcmp0(cmd, "quit"))
  {
    err = g_strdup("no image open");
    goto fail;
  }
  if(!entry)
  {
    err = g_strdup_printf("unknown cmd '%s'", cmd ? cmd : "(none)");
    goto fail;
  }
  if(_s.open && _s.pipeless && !_pipeless_serves(entry))
  {
    err = g_strdup_printf("'%s' needs the photo opened with its pipe", cmd);
    goto fail;
  }
  // nodes a run of `set`s left to rebuild (in_set) are rebuilt before any
  // other command, which may read the main pipe's nodes or size
  if(g_strcmp0(cmd, "set") && (_s.pipe_pending & DT_DEV_PIPE_REMOVE)) session_pipe_ready();
  if(!entry->fn(req, b, &err)) goto fail;

  if(_s.open && (entry->flags & _CMD_EDITS)) _s.unsaved = TRUE;
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, TRUE);
  json_builder_set_member_name(b, "ms");
  json_builder_add_double_value(b, engine_ms_since(t0));
  json_builder_end_object(b);
  engine_reply(out, b);
  g_object_unref(b);
  return;

fail:
  g_object_unref(b);
  _reply_error(out, "%s", err ? err : "failed");
  g_free(err);
}

// one request line from stdin, however long, into `s`, with what was read
// past it kept in `rest` for the next; FALSE at the end of input. read()
// rather than stdio: a thread waiting in fgets() holds stdin's lock, and
// glibc's exit() (2.43 on Ubuntu) takes every stream's lock to flush it, so
// the engine never exited after `quit` on Linux
static gboolean _read_line(GString *s, GString *rest)
{
  char buf[65536];
  g_string_assign(s, rest->str);
  g_string_truncate(rest, 0);
  gsize scanned = 0;
  for(;;)
  {
    const char *nl = memchr(s->str + scanned, '\n', s->len - scanned);
    if(nl)
    {
      const gsize end = nl - s->str + 1;
      g_string_append_len(rest, s->str + end, s->len - end);
      g_string_truncate(s, end);
      return TRUE;
    }
    scanned = s->len;
    const ssize_t got = read(STDIN_FILENO, buf, sizeof(buf));
    if(got < 0 && errno == EINTR) continue;
    if(got <= 0) return s->len > 0;
    g_string_append_len(s, buf, got);
  }
}

// the end of input, on the request queue
static char _end_of_input[] = "";

// after this long without a request, the session's pipes drop invalid and
// over-limit cachelines, and the C library gives back its freed pages; the
// lines the next edit reuses stay. under memory pressure the caches are
// emptied before a request, at most once a while (_trim)
#define _IDLE_TRIM_US (20 * G_USEC_PER_SEC)
// after this long, each pipe is cut to a small share of darktable's memory, as
// its cache can hold 1/8 of it for as long as the photo stays open. the steps
// the next edit starts from stay (_demote_but_next)
#define _REST_US (60 * G_USEC_PER_SEC)
#define _REST_FRACTION 64
#define _PRESSURE_POLL_US (2 * G_USEC_PER_SEC)
#define _PRESSURE_TRIM_US (5 * G_USEC_PER_SEC)

#if defined(__APPLE__)
// the system's memory pressure level, from a dispatch source on a queue of
// its own (_pressure_watch)
static gint _pressure_level = 0;

static void _pressure_event(void *source)
{
  const unsigned long level = dispatch_source_get_data((dispatch_source_t)source);
  g_atomic_int_set(&_pressure_level,
                   level & (DISPATCH_MEMORYPRESSURE_WARN | DISPATCH_MEMORYPRESSURE_CRITICAL) ? 1 : 0);
}
#elif defined(_WIN32)
static HANDLE _low_memory = NULL;
#endif

static void _pressure_watch(void)
{
#if defined(__APPLE__)
  dispatch_source_t source =
    dispatch_source_create(DISPATCH_SOURCE_TYPE_MEMORYPRESSURE, 0,
                           DISPATCH_MEMORYPRESSURE_NORMAL | DISPATCH_MEMORYPRESSURE_WARN
                           | DISPATCH_MEMORYPRESSURE_CRITICAL,
                           dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0));
  if(!source) return;
  dispatch_set_context(source, source);
  dispatch_source_set_event_handler_f(source, _pressure_event);
  dispatch_resume(source);
#elif defined(_WIN32)
  _low_memory = CreateMemoryResourceNotification(LowMemoryResourceNotification);
#endif
}

// whether the system is short of memory: on Linux, less than a tenth of
// it available (the kernel's MemAvailable, which counts reclaimable cache)
gboolean engine_memory_pressure(void)
{
#if defined(__APPLE__)
  return g_atomic_int_get(&_pressure_level) != 0;
#elif defined(_WIN32)
  BOOL low = FALSE;
  return _low_memory && QueryMemoryResourceNotification(_low_memory, &low) && low;
#elif defined(__linux__)
  FILE *f = g_fopen("/proc/meminfo", "r");
  if(!f) return FALSE;
  unsigned long long total = 0, avail = 0, v;
  char key[64];
  while((!total || !avail) && fscanf(f, "%63s %llu kB\n", key, &v) == 2)
  {
    if(!strcmp(key, "MemTotal:")) total = v;
    else if(!strcmp(key, "MemAvailable:")) avail = v;
  }
  fclose(f);
  return total && avail && avail < total / 10;
#else
  return FALSE;
#endif
}

// lets checkmem take the lines darktable marks important. it takes only those
// aged past 1, and an important one counts up from -entries, so a pipe's 64
// lines stayed whatever its limit. they keep their order: the newest go last
static void _demote_lines(dt_dev_pixelpipe_cache_t *cache)
{
  for(int k = DT_PIPECACHE_MIN; k < cache->entries; k++)
    if(cache->used[k] < 0) cache->used[k] += cache->entries + 2;
}

// the cache line that goes into the module edited last, 0 if there is none: the
// newest one of the enabled module before it. one that was switched off since
// has lines of its own, which are still valid
static int _edited_input(dt_dev_pixelpipe_t *pipe)
{
  const dt_dev_pixelpipe_cache_t *cache = &pipe->cache;
  int order = 0;
  const GList *n = pipe->nodes;
  // only compared: the module may have gone since
  for(; n; n = g_list_next(n))
  {
    const dt_dev_pixelpipe_iop_t *piece = n->data;
    if(piece->module == _s.dev.history_last_module) break;
    if(piece->enabled) order = piece->module->iop_order;
  }
  if(!n) return 0;
  int input = 0;
  for(int k = DT_PIPECACHE_MIN; k < cache->entries; k++)
  {
    if(!cache->data[k] || cache->hash[k] == DT_INVALID_HASH
       || cache->ioporder[k] <= 0 || cache->ioporder[k] > order) continue;
    // these are important lines, which count up from -entries: the least is the newest
    if(!input || cache->ioporder[k] > cache->ioporder[input]
       || (cache->ioporder[k] == cache->ioporder[input] && cache->used[k] < cache->used[input]))
      input = k;
  }
  return input;
}

// _demote_lines, but for the lines the next edit starts from: what goes into
// the module edited last, and with `picture` the scaled picture other modules'
// edits start from. oldest first would take just these, the start of the pipe,
// and leave its end, which the next edit replaces anyway
static void _demote_but_next(dt_dev_pixelpipe_t *pipe, const gboolean picture)
{
  dt_dev_pixelpipe_cache_t *cache = &pipe->cache;
  const int input = _edited_input(pipe);   // by `used`, which the next line changes
  _demote_lines(cache);
  if(input) cache->used[input] = -cache->entries;
  for(int k = DT_PIPECACHE_MIN; picture && k < cache->entries; k++)
    if(cache->data[k] && cache->hash[k] != DT_INVALID_HASH && cache->hash[k] == cache->checkpoints[0])
      cache->used[k] = -cache->entries;
}

// idle: only what is invalid or over its limit goes, so a pause leaves the
// lines the next edit reuses. pressure: darktable's own trim, which empties
// every cache but the lines in use below 6 GB of available memory. halving
// the limits instead kept about 2.5 GB through a film render on a 12 GB
// computer, and the next render's 2 GB peak then left under 1 GB free.
// `held`: the pipe keeps the edited module's input, or each trim during a
// drag would have its next frame run from the raw
static void _trim_pipe(dt_dev_pixelpipe_t *pipe, const gboolean pressure, const gboolean held)
{
  if(pressure)
  {
    if(held) _demote_but_next(pipe, FALSE);
    else _demote_lines(&pipe->cache);
  }
  dt_dev_pixelpipe_cache_checkmem(pipe, pressure);
}

// Return freed C-library pages without touching pixelpipes or session state.
// The platform calls lock internally, so the export thread can use this too.
void engine_trim_memory(void)
{
#if defined(__GLIBC__)
  malloc_trim(0);
#elif defined(__APPLE__)
  malloc_zone_pressure_relief(NULL, 0);
#elif defined(_WIN32)
  _heapmin();
#endif
}

// background jobs done, which freed memory: macOS counts what the C library
// keeps of it as the engine's, gigabytes after a few full renders. a worker
// adds one as its last step; the rest is the main loop's own
static gint _work_done = 0;
static gint _work_given = 0;     // _work_done at the last give-back
static gint64 _work_since = 0;   // when the main loop first saw more than that
#define _WORK_TRIM_US (10 * G_USEC_PER_SEC)

void engine_trim_later(void)
{
  g_atomic_int_inc(&_work_done);
}

// on the main loop. a job ending meanwhile counts for the next time
static void _give_back(void)
{
  _work_given = g_atomic_int_get(&_work_done);
  _work_since = 0;
  engine_trim_memory();
}

// each quiet tick of the main loop: gives back once no job is left and none
// has ended since the tick before, so that a run of jobs (a thumbnail burst,
// photos analyzed one by one) costs one, and a long run one in _WORK_TRIM_US
static void _give_back_after_work(const gint64 now)
{
  static gint before = 0;
  // the jobs left first: one adds to _work_done before it stops counting there
  const gboolean busy = library_thumbs_queued() > 0 || g_atomic_int_get(&export_jobs) > 0;
  const gint done = g_atomic_int_get(&_work_done);
  const gboolean settled = !busy && done == before;
  before = done;
  if(done == _work_given) return;
  if(!_work_since) _work_since = now;
  if(!settled && now - _work_since < _WORK_TRIM_US) return;
  const gint64 start = g_get_monotonic_time();
  _give_back();
  fprintf(stderr, "[engine] gave back memory after background work %.1f ms\n",
          (g_get_monotonic_time() - start) / 1000.0);
}

// test only (IMMAGE_TEST_REST_MS): a shorter _REST_US
static gint64 _rest_us(void)
{
  const char *ms = g_getenv("IMMAGE_TEST_REST_MS");
  return ms ? g_ascii_strtoll(ms, NULL, 10) * 1000 : _REST_US;
}

// how many bytes the pipe's cache gave back
static size_t _rest_pipe(dt_dev_pixelpipe_t *pipe, const gboolean held)
{
  dt_dev_pixelpipe_cache_t *cache = &pipe->cache;
  const size_t before = cache->allmem;
  // 0 has no limit to cut (dt_dev_pixelpipe_cache_checkmem)
  const int32_t fraction = cache->mem_fraction;
  if(fraction) cache->mem_fraction = MAX(fraction, _REST_FRACTION);
  if(fraction && before > dt_get_available_mem() / cache->mem_fraction)
  {
    if(held) _demote_but_next(pipe, TRUE);
    else _demote_lines(cache);
  }
  dt_dev_pixelpipe_cache_checkmem(pipe, FALSE);
  cache->mem_fraction = fraction;
  return before - MIN(before, cache->allmem);
}

// a long pause: called on the main loop, so no pipe of the session runs. the
// C library gives back its freed pages even when no line went
static void _rest(void)
{
  size_t freed = 0;
  if(_s.open && !_s.pipeless)
  {
    freed += _rest_pipe(&_s.pipe, TRUE);
    if(_s.ppipe_ok) freed += _rest_pipe(&_s.ppipe, FALSE);
    if(_s.spipe_ok) freed += _rest_pipe(&_s.spipe, FALSE);
    if(_s.drag.ok) freed += _rest_pipe(&_s.drag.pipe, TRUE);
    if(_s.base.ok) freed += _rest_pipe(&_s.base.pipe, FALSE);
    if(_s.check.ok) freed += _rest_pipe(&_s.check.pipe, FALSE);
  }
  _give_back();
  fprintf(stderr, "[engine] idle: freed %zu MB of the open photo's render caches\n", freed >> 20);
}

static void _trim(const gboolean pressure)
{
  if(_s.open && !_s.pipeless)
  {
    _trim_pipe(&_s.pipe, pressure, TRUE);
    if(_s.ppipe_ok) _trim_pipe(&_s.ppipe, pressure, FALSE);
    if(_s.spipe_ok) _trim_pipe(&_s.spipe, pressure, FALSE);
    if(_s.drag.ok) _trim_pipe(&_s.drag.pipe, pressure, TRUE);
    if(_s.base.ok) _trim_pipe(&_s.base.pipe, pressure, FALSE);
    if(_s.check.ok) _trim_pipe(&_s.check.pipe, pressure, FALSE);
  }
  if(pressure) library_pixels_release(TRUE);
  _give_back();
}

// stdin is read on a thread of its own, so a `cancel_base` (written by the
// client while it waits on a base's reply) stops that base at once, a
// `cancel_render` the full pipe's sharp frame a newer edit has made out of
// date, and a `merge_cancel` a merge before its next photo. none gets a reply. a
// tagged `thumb` and `meta` go to the thumbnail threads (library_thumb_run), a tagged
// `export`, `export_release`, `hdr_merge`, `pano_merge`, `pano_preview`,
// `enhance_check`, `enhance_apply` or `roundtrip_test` to the export thread (export_run), a tagged `import` to
// the import thread (library_import_run); every other line goes to the main
// loop, in order. a tagged `ai_denoise`,
// `ai_object`, `ai_mask` or `ai_depth` is among them: the main loop
// answers it, then hands the model's work to a thread (ai_denoise_run,
// ai_run), which answers again with the tag
// a reply the request reader built itself, to a request it then does not queue
static void _reader_reply(JsonBuilder *b, const char *cmd)
{
  json_builder_end_object(b);
  fprintf(stderr, "[engine] %s answered at once: its drive is held\n", cmd);
  engine_reply(_reply_out, b);
}

static gpointer _read_requests(gpointer data)
{
  GAsyncQueue *queue = data;
  GString *line = g_string_new(NULL), *rest = g_string_new(NULL);
  while(_read_line(line, rest))
  {
    gboolean taken = FALSE;
    if(strstr(line->str, "\"tag\"")
       || (line->len < 1024 && (strstr(line->str, "\"cancel_base\"") || strstr(line->str, "\"cancel_render\"")
                                || strstr(line->str, "\"merge_cancel\""))))
    {
      JsonParser *parser = json_parser_new();
      if(json_parser_load_from_data(parser, line->str, line->len, NULL)
         && JSON_NODE_HOLDS_OBJECT(json_parser_get_root(parser)))
      {
        JsonObject *req = json_node_get_object(json_parser_get_root(parser));
        const char *cmd = json_object_get_string_member_with_default(req, "cmd", "");
        if(!g_strcmp0(cmd, "cancel_base"))
        {
          fprintf(stderr, "[engine] > %.*s\n", (int)strcspn(line->str, "\r\n"), line->str);
          _cancel_base(json_object_get_int_member_with_default(req, "id", 0));
          taken = TRUE;
        }
        else if(!g_strcmp0(cmd, "cancel_render"))
        {
          fprintf(stderr, "[engine] > %.*s\n", (int)strcspn(line->str, "\r\n"), line->str);
          _cancel_render(json_object_get_int_member_with_default(req, "id", 0));
          taken = TRUE;
        }
        else if(!g_strcmp0(cmd, "merge_cancel"))
        {
          fprintf(stderr, "[engine] > %.*s\n", (int)strcspn(line->str, "\r\n"), line->str);
          export_merge_cancel(json_object_get_int_member_with_default(req, "job", 0));
          taken = TRUE;
        }
        else if(!g_strcmp0(cmd, "subject_mask") && json_object_has_member(req, "tag"))
        {
          subject_queue(parser); parser = NULL; taken = TRUE;
        }
        else if(!g_strcmp0(cmd, "clip_embed") && json_object_has_member(req, "tag"))
        {
          clip_queue(parser); parser = NULL; taken = TRUE;
        }
        else if(!g_strcmp0(cmd, "faces_infer") && json_object_has_member(req, "tag"))
        {
          faces_queue(parser); parser = NULL; taken = TRUE;
        }
        else if((!g_strcmp0(cmd, "thumb") || !g_strcmp0(cmd, "analysis_preview")
                 || !g_strcmp0(cmd, "meta") || !g_strcmp0(cmd, "enhance_recipe")
                 || !g_strcmp0(cmd, "removal_masks"))
                && json_object_has_member(req, "tag"))
        {
          fprintf(stderr, "[engine] %s %.*s\n", cmd, (int)strcspn(line->str, "\r\n"), line->str);
          JsonBuilder *b = json_builder_new();
          json_builder_begin_object(b);
          if(g_strcmp0(cmd, "meta") && library_thumb_held_reply(req, b)) _reader_reply(b, cmd);
          // the pool frees the parser
          else if(library_thumb_queue(parser)) parser = NULL;
          g_object_unref(b);
          taken = TRUE;
        }
        else if((!g_strcmp0(cmd, "export") || !g_strcmp0(cmd, "export_release")
                 || !g_strcmp0(cmd, "print") || !g_strcmp0(cmd, "hdr_merge") || !g_strcmp0(cmd, "pano_merge")
                 || !g_strcmp0(cmd, "pano_preview") || !g_strcmp0(cmd, "roundtrip_test")
                 || !g_strcmp0(cmd, "lama_remove") || !g_strcmp0(cmd, "lama_identity_check")
                 || !g_strcmp0(cmd, "lama_apply") || !g_strcmp0(cmd, "lama_apply_check")
                 || !g_strcmp0(cmd, "enhance_check") || !g_strcmp0(cmd, "enhance_apply")
                 || !g_strcmp0(cmd, "remove_inplace"))
                && json_object_has_member(req, "tag"))
        {
          fprintf(stderr, "[engine] export %.*s\n", (int)strcspn(line->str, "\r\n"), line->str);
          if(export_queue(parser))
          {
            if(!g_strcmp0(cmd, "lama_remove") || !g_strcmp0(cmd, "lama_apply")
               || !g_strcmp0(cmd, "enhance_apply") || !g_strcmp0(cmd, "remove_inplace"))
              lama_remove_activity();
            parser = NULL;
          }
          taken = TRUE;
        }
        else if(!g_strcmp0(cmd, "import") && json_object_has_member(req, "tag"))
        {
          fprintf(stderr, "[engine] import %.*s\n", (int)MIN(300, strcspn(line->str, "\r\n")), line->str);
          const gint64 job = json_object_get_int_member_with_default(req, "job", 0);
          if(job)
          {
            eng_lock(&engine_cancel_lock, ENG_LOCK_CANCEL);
            library_import_latest = job;
            eng_unlock(&engine_cancel_lock, ENG_LOCK_CANCEL);
          }
          JsonBuilder *b = json_builder_new();
          json_builder_begin_object(b);
          if(library_import_held_reply(req, b)) _reader_reply(b, cmd);
          else if(library_import_queue(parser)) parser = NULL;
          g_object_unref(b);
          taken = TRUE;
        }
      }
      if(parser) g_object_unref(parser);
    }
    if(!taken) g_async_queue_push(queue, g_strndup(line->str, line->len));
  }
  g_string_free(line, TRUE);
  g_string_free(rest, TRUE);
  g_async_queue_push(queue, _end_of_input);
  return NULL;
}

int main(int argc, char **argv)
{
  // reserve the real stdout for replies: libdarktable prints to stdout in places
  fflush(stdout);
  FILE *out = fdopen(dup(STDOUT_FILENO), "w");
  dup2(STDERR_FILENO, STDOUT_FILENO);

  // everything after "--core" goes to dt_init, as for darktable-mcp. the
  // catalog lives in memory unless the caller names one
  GPtrArray *m = g_ptr_array_new();
  g_ptr_array_add(m, (gpointer)"darktable-engine");
  g_ptr_array_add(m, (gpointer)"--library");
  g_ptr_array_add(m, (gpointer)":memory:");
  int i = 1, thumb_threads = _THUMB_THREADS;
  const char *film_pack = NULL, *lut_folder = NULL;
  while(i < argc && g_strcmp0(argv[i], "--core"))
  {
    // read the count before CLAMP: the macro evaluates its argument more
    // than once, and argv[++i] inside it skipped past --core
    if(!g_strcmp0(argv[i], "--thumb-threads") && i + 1 < argc)
    {
      const int n = atoi(argv[++i]);
      thumb_threads = CLAMP(n, 1, _THUMB_THREADS_MAX);
    }
    // the film pack new edits use; none given leaves darktable's setting
    if(!g_strcmp0(argv[i], "--film-pack") && i + 1 < argc) film_pack = argv[++i];
    // the 3D LUT folder: as a --conf it would win over every later change
    if(!g_strcmp0(argv[i], "--lut-folder") && i + 1 < argc) lut_folder = argv[++i];
    if(!g_strcmp0(argv[i], "--no-sidecars")) library_no_sidecars = TRUE;
#ifdef HAVE_AI
    // where the AI models are; given, AI features are on
    if(!g_strcmp0(argv[i], "--models") && i + 1 < argc) ai_models_dir = argv[++i];
#endif
    i++;
  }
  for(i++; i < argc; i++) g_ptr_array_add(m, argv[i]);

  // Keep ORF metadata preparation in step with the user's thumbnail worker
  // preference.
  library_metadata_threads(thumb_threads);
  drives_init();

#ifdef HAVE_AI
  // The registry checks installed model versions during dt_init. It must
  // inspect the same directory as the inference environment, including on
  // profiles that already have AI enabled or a different saved model path.
  g_autofree char *models_conf = NULL;
  if(ai_models_dir)
  {
    models_conf = g_strdup_printf("plugins/ai/models_path=%s", ai_models_dir);
    g_ptr_array_add(m, (gpointer)"--conf");
    g_ptr_array_add(m, models_conf);
    g_ptr_array_add(m, (gpointer)"--conf");
    g_ptr_array_add(m, (gpointer)"plugins/ai/enabled=true");
  }
#endif

  if(dt_init(m->len, (char **)m->pdata, FALSE, TRUE, NULL))
  {
    fprintf(stderr, "darktable-engine: dt_init failed\n");
    g_ptr_array_free(m, TRUE);
    return 1;
  }
#ifndef _WIN32
  const int fatal[] = { SIGSEGV, SIGBUS, SIGABRT, SIGFPE, SIGILL };
  for(size_t k = 0; k < G_N_ELEMENTS(fatal); k++) signal(fatal[k], _crash);
  // not signal(): its handler can be for one signal only, and Linux sends one
  // for each of Immage's threads that is given this process as the others end
  struct sigaction ending = { .sa_handler = _end_soon, .sa_flags = SA_RESTART };
  sigemptyset(&ending.sa_mask);
  sigaction(SIGTERM, &ending, NULL);
  sigaction(SIGHUP, &ending, NULL);
#endif

  // edits persist only through the sidecar, which the engine writes itself
  // (library_write_sidecar)
  dt_conf_set_string("write_sidecar_files", "never");
  if(film_pack) film_use_pack(film_pack);
  if(lut_folder) files_set_lut_folder(lut_folder);
#ifdef HAVE_AI
#ifdef __linux__
  // darktable's "auto" tries CUDA, MIGraphX and OpenVINO in turn for each
  // model (backend_common.c, _auto_candidates), with the same check as
  // device_ort_exports describes
  if(!device_ort_exports(DT_AI_PROVIDER_CUDA) && !device_ort_exports(DT_AI_PROVIDER_MIGRAPHX)
     && !device_ort_exports(DT_AI_PROVIDER_OPENVINO))
    dt_conf_set_string(DT_AI_CONF_PROVIDER, "CPU");
#endif
#endif
  // the library is in memory, so image ids are reused across runs; a
  // thumbnail cache on disk, keyed by id, would show another run's images
  dt_conf_set_bool("cache_disk_backend", FALSE);
  dt_conf_set_bool("cache_disk_backend_full", FALSE);
  // darktable's cache_color_managed defaults to TRUE, which renders mipmap
  // thumbnails in Adobe RGB (mipmap_cache.c, dt_mipmap_cache_get_colorspace).
  // Immage displays and caches thumbnails as sRGB, so keep the thumbnail pipe
  // on DT_COLORSPACE_DISPLAY, which in this headless engine is sRGB.
  dt_conf_set_bool("cache_color_managed", FALSE);
  // Lightroom imports unrated; darktable's default gives every image a star
  dt_conf_set_int("ui_last/import_initial_rating", 0);
  metadata_register_immage_namespace();
  library_register_lens_override();
  // imports run with sidecar writing muted, and darktable then imports a
  // sidecar's text metadata only for fields flagged to be imported
  // (metadata.c, dt_metadata_set_import()), so flag the ones edited here
  for(size_t k = 0; k < G_N_ELEMENTS(library_meta_keys); k++)
  {
    gchar *setting = g_strdup_printf("plugins/lighttable/metadata/%s_flag",
                                     dt_metadata_get_tag_subkey(library_meta_keys[k][1]));
    dt_conf_set_int(setting, dt_conf_get_int(setting) | DT_METADATA_FLAG_IMPORTED);
    g_free(setting);
  }

  library_thumb_pool = g_thread_pool_new(library_thumb_run, out, thumb_threads, FALSE, NULL);
  g_thread_pool_set_sort_function(library_thumb_pool, library_thumb_order, NULL);
  export_pool = g_thread_pool_new(export_run, out, 1, TRUE, NULL);
  library_import_pool = g_thread_pool_new(library_import_run, out, 1, FALSE, NULL);
  g_thread_pool_set_sort_function(library_import_pool, library_import_order, NULL);
#ifdef HAVE_AI
  ai_denoise_pool = g_thread_pool_new(ai_denoise_run, out, 1, TRUE, NULL);
  ai_planes_init();
#endif
  // after aidenoise, to be placed before it
  removals_init();
#ifdef HAVE_AI
  ai_pool = g_thread_pool_new(ai_run, out, 1, FALSE, NULL);
  g_thread_unref(g_thread_new("ai idle", ai_idle_watch, NULL));
  g_thread_unref(g_thread_new("lama idle", export_lama_idle_watch, NULL));
#endif
  clip_start(out);
  faces_start(out);
  subject_start(out);
  GAsyncQueue *requests = g_async_queue_new();
  _requests = requests;
  _reply_out = out;
  g_thread_unref(g_thread_new("requests", _read_requests, requests));
  _pressure_watch();
  gboolean quit = FALSE, trimmed = TRUE, rested = TRUE;
  const gint64 rest_us = _rest_us();
  gint64 last_request = g_get_monotonic_time(), last_trim = 0;
  char *line;
  while(!quit)
  {
    line = g_async_queue_timeout_pop(requests, _PRESSURE_POLL_US);
    const gint64 now = g_get_monotonic_time();
    const gboolean due = now - last_trim >= _PRESSURE_TRIM_US;
    if(!line)
    {
      const gboolean pressure = due && engine_memory_pressure();
      if((!trimmed && now - last_request >= _IDLE_TRIM_US) || pressure)
      {
        _trim(pressure);
        trimmed = TRUE;
        last_trim = now;
      }
      if(now - last_request >= _IDLE_TRIM_US) library_pixels_release(FALSE);
      if(!rested && now - last_request >= rest_us)
      {
        _rest();
        rested = TRUE;
      }
      _give_back_after_work(now);
#ifdef HAVE_AI
      ai_denoise_idle_release();
      export_upscale_idle_release();
      clip_idle_release();
#endif
      continue;
    }
    if(line == _end_of_input) break;
    if(due && engine_memory_pressure())
    {
      _trim(TRUE);
      last_trim = now;
    }
    trimmed = rested = FALSE;
    // each request's start, which a crash's backtrace then follows; shapes
    // can run to megabytes
    fprintf(stderr, "[engine] > %.*s\n", (int)MIN(300, strcspn(line, "\r\n")), line);
    JsonParser *parser = json_parser_new();
    if(json_parser_load_from_data(parser, line, -1, NULL)
       && JSON_NODE_HOLDS_OBJECT(json_parser_get_root(parser)))
    {
      JsonObject *req = json_node_get_object(json_parser_get_root(parser));
      quit = !g_strcmp0(json_object_get_string_member_with_default(req, "cmd", ""), "quit");
      const gboolean cache_trace = json_object_get_boolean_member_with_default(req, "cache_trace", FALSE);
      dt_dev_pixelpipe_cache_trace_set(cache_trace);
      if(cache_trace)
        fprintf(stderr, "[engine-cache] begin %" G_GINT64_FORMAT " %s\n",
                json_object_get_int_member_with_default(req, "diagnostic_request", 0),
                json_object_get_string_member_with_default(req, "cmd", ""));
      _foreground(TRUE);
      if(json_object_has_member(req, "rid")
         && json_node_get_value_type(json_object_get_member(req, "rid")) == G_TYPE_INT64)
        _request_rid = json_object_get_int_member(req, "rid");
      _handle(req, out);
      _request_rid = -1;
      _foreground(FALSE);
      if(cache_trace) fprintf(stderr, "[engine-cache] end\n");
      dt_dev_pixelpipe_cache_trace_set(FALSE);
    }
    else
      _reply_error(out, "request is not a JSON object");
    g_object_unref(parser);
    g_free(line);
    // idle counts from a request's end: a long export is not idle time
    last_request = g_get_monotonic_time();
  }
  // the client gone without a quit: its edits are kept all the same
  if(!quit) session_save_pending();

  clip_wait();
  faces_wait();
  subject_wait();
  library_thumb_wait();
  library_import_wait();
  export_wait();
#ifdef HAVE_AI
  ai_denoise_wait();
  ai_wait();
#endif
  session_close_session();
  library_prefetch_wait();
  if(session_paste_batches) g_hash_table_destroy(session_paste_batches);
  session_snapshots_clear();
  // Detached metadata workers are opt-in and may still be inside Exiv2 or a
  // filesystem read. Avoid tearing down darktable globals they could touch;
  // the default serial import path has no pending metadata workers.
  if(library_import_metadata_pending())
  {
    fprintf(stderr, "[engine] metadata workers still active; exiting without global teardown\n");
    fflush(NULL);
    _Exit(EXIT_SUCCESS);
  }
  dt_cleanup();
  g_ptr_array_free(m, TRUE);
  return 0;
}
