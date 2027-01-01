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

#pragma once

// what the engine's source files share: the session, and the functions and
// globals one file calls in another (named for the file that defines them:
// engine_ for main.c, session_ for session.c, and so on)

#include "common/color_picker.h"
#include "common/colorlabels.h"
#include "common/darktable.h"
#include "common/database.h"
#include "common/datetime.h"
#include "common/debug.h"
#include "common/dtdata.h"
#include "airemove/airemove_patch.h"
#include "common/file_location.h"
#include "common/film.h"
#include "common/history.h"
#include "common/image.h"
#include "common/image_cache.h"
#include "common/introspection.h"
#include "common/iop_order.h"
#include "common/metadata.h"
#include "common/mipmap_cache.h"
#include "common/presets.h"
#include "common/ratings.h"
#include <libxml/parser.h>
#include <sqlite3.h>
#include "common/styles.h"
#include "common/spektra_fetch.h"
#include "common/spektra_sim.h"
#include "common/tags.h"
#include "control/conf.h"
#include "common/exif.h"
#include "develop/blend.h"
#include "develop/develop.h"
#include "develop/frame.h"
#include "develop/imageop.h"
#include "develop/masks.h"
#include "develop/pixelpipe_cache.h"
#include "hdrmerge.h"
#include "lama_baseline.h"
#include "dng.h"
#ifdef HAVE_PANO
#include "pano.h"
#endif
#include "lenses.h"
#include "print.h"
#include "strip.h"
#include "upright.h"
#ifdef HAVE_AI
#include "ai/backend.h"
#include "common/ai_models.h"
#include "common/ai/segmentation.h"
#include "common/ai/restore.h"
#include "common/ai/restore_common.h"
#include "common/ai/restore_rgb.h"
#include "common/ai/restore_raw_bayer.h"
#include "common/ai/restore_raw_linear.h"
#include "common/ras2vect.h"
#include "imageio/imageio_dng.h"
#include "imageio/imageio_jpeg.h"
#endif
#include "common/iop_profile.h"
#include "develop/pixelpipe.h"
#include "imageio/imageio_common.h"
#include "imageio/imageio_module.h"
#include "views/view.h"

#include <glib.h>
#include <glib/gstdio.h>
#ifndef _WIN32
#include <execinfo.h>
#endif
#if defined(__GLIBC__)
#include <malloc.h>
#elif defined(__APPLE__)
#include <dispatch/dispatch.h>
#include <malloc/malloc.h>
#elif defined(_WIN32)
#include <malloc.h>
#include <windows.h>
#endif
#ifndef _WIN32
#include <signal.h>
#endif
#if defined(__linux__)
#include <sys/resource.h>
#elif defined(__APPLE__)
#include <pthread/qos.h>
#endif
#include <archive.h>
#include <archive_entry.h>
#include <json-glib/json-glib.h>
#include <pango/pangocairo.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

// a pipe on the session's develop that is brought to the edit before each
// frame it renders, made on first use
typedef struct dt_engine_follower_t
{
  dt_dev_pixelpipe_t pipe;
  gboolean ok;
  int gen;
  // the main pipe's changes since this pipe's last frame
  dt_dev_pixelpipe_change_t pending;
  // the drag pipe runs on the reduced raw (session_drag_ready())
  gboolean small;
  // on the reduced raw, what demosaic's output depended on at the last frame,
  // and whether demosaic may run on the GPU for the settings hashed as
  // demosaic_hash (session.c, _small_demosaic_follow)
  dt_hash_t raw_hash, demosaic_hash;
  gboolean demosaic_cl;
} dt_engine_follower_t;

typedef struct dt_engine_session_t
{
  gboolean open;
  dt_imgid_t imgid;
  dt_develop_t dev;
  dt_dev_pixelpipe_t pipe;
  // changes deferred on the main pipe until it renders or is queried (drags
  // render on `_s.drag` and do not need synchronous main-pipe commits)
  dt_dev_pixelpipe_change_t pipe_pending;
  // a `set` is running: a new or moved instance waits in pipe_pending too, so
  // a tool that adds several (Mood's seven, a Look's five) rebuilds the nodes
  // once, not once each. every other command applies it first (_handle())
  gboolean in_set;
  dt_mipmap_buffer_t buf;
  // a reduced copy of a mosaic raw for the drag pipe (session_drag_ready())
  // and previews, made at the first frame that can use it; `small_tried` once it was decided
  void *small_buf;
  int small_width, small_height;
  float small_iscale;
  gboolean small_tried;
  // a second, small pipe on the same develop for previews (`preview`), so
  // trying a setting never touches the edit or the main pipe's cache
  dt_dev_pixelpipe_t ppipe;
  gboolean ppipe_ok;
  // the same for a `preview` well inside the reduced raw (session_preview()):
  // on the full one the first tile of a Look or Mood waits for a demosaic of
  // the whole sensor. apart from ppipe, which samples and mask maps keep on
  // the full raw, so neither empties the other's cache
  dt_dev_pixelpipe_t spipe;
  gboolean spipe_ok;
  int spipe_gen;
  // the pipe of the preview being made, or made last
  dt_dev_pixelpipe_t *preview;
  // a slider drag's smaller frames (`render` with "draft"): in the main
  // pipe they filled its 64 cachelines, and after some 30 of them the
  // release reran from the raw
  dt_engine_follower_t drag;
  // the client's idle whole-image render (`render` with "base"), on the GPU
  // when there is one: 2-3x the CPU's speed for a whole pipe. the main and
  // drag pipes keep to the CPU, where the pipe cache serves their edits
  dt_engine_follower_t base;
  // the GPU check's pipe (`parity`): its cache is flushed between its CPU
  // and GPU renders, which would otherwise cost the other pipes their lines
  dt_engine_follower_t check;
  // bumped whenever an instance is added, so each pipe rebuilds its nodes
  int iop_gen, ppipe_gen;
  // true while session_preview() is creating temporary preview-only instances:
  // keeps session_changed() from tearing down _s.pipe and the followers
  gboolean in_preview;
  // edits made since the last save, which quitting saves
  gboolean unsaved;
  // the client is showing its Before view, whose settings the engine holds
  // meanwhile: they are not the edit, and quitting must not save them
  gboolean before;
  // the photo had no history when opened; until the client's `baseline_end`,
  // saves record what it applies to a new photo as darktable's automatic
  // baseline (history_auto_hash), so those defaults do not mark it altered
  gboolean fresh, baseline;
  // opened for its edit alone (`open` with "pipe": "none"): the history and
  // the modules' params, with no raw decoded and no pipe, for a batch paste.
  // only the commands that edit params and save are served (main.c, _handle)
  gboolean pipeless;
  // instances Advanced mode deleted (`instance` "delete"): switched off and
  // left out of `instances` until undone, their entries dropped at each save.
  // kept, not freed, so undo brings one back at the same priority
  GList *deleted;
} dt_engine_session_t;

typedef struct preview_output_t {
  const char *path;
  double timings[4];
  double elapsed_ms;
  gboolean completed;
} preview_output_t;

// a finished render as 8-bit BGRX, 4 * width bytes per row, for as long as it
// is held (session_pixels_get, session_pixels_release)
typedef struct session_pixels_t {
  struct dt_frame_t *frame;
  uint8_t *owned;
  const uint8_t *bgra;
} session_pixels_t;

// a `thumb` with a `tag` runs here rather than in the main loop, so a
// folder's thumbnails come in while the photo is edited and rendered.
// darktable's lighttable builds them from its job threads the same way:
// the mipmap cache and the library (SQLITE_CONFIG_SERIALIZED, database.c)
// take callers on many threads. two threads unless Preferences says
// otherwise (--thumb-threads, the thumb_threads command), so a render keeps
// most of the cores. the reply carries the tag, and can come between
// another request and its reply
#define _THUMB_THREADS 2
#define _THUMB_THREADS_MAX 8

#ifdef HAVE_AI
// GPU execution providers, the only ones the upscale model runs on: on the
// CPU, ONNX Runtime expands RealPLKSR's large kernels into intermediate
// buffers of over 8 GB for a single 512-pixel tile, where Core ML stays
// under 2 GB (4x under 4). OpenVINO is left out, as it may be the CPU.
// each with darktable's name for it in its settings: kept here rather than
// read from dt_ai_providers, data that a Windows DLL does not hand to an
// executable, which then links darktable's AI library a second time
static const struct { dt_ai_provider_t p; const char *id; } _gpu_providers[] = {
  { DT_AI_PROVIDER_COREML, "CoreML" }, { DT_AI_PROVIDER_DIRECTML, "DirectML" },
  { DT_AI_PROVIDER_CUDA, "CUDA" }, { DT_AI_PROVIDER_MIGRAPHX, "MIGraphX" },
};

#endif
// an object component's feather when none is given: a path's border, as
// a share of the image's shorter side (path.c)
#define _OBJECT_FEATHER 0.003

// ------------------------------------------------------------ range masks
// Lightroom's Color Range and Luminance Range as darktable's parametric
// masks in the scene-referred RGB blend space, multiplied into the drawn
// mask. their values come from `sample`: the working-space pixel at the
// mask instances' input, the anchor's output

// the working-space image the mask instances get, small, from the preview
// pipe's cache: its buffer, region, size of the shown image it maps to,
// the piece that made it, and the masking profile for its values
typedef struct _working_t
{
  const float *data;
  dt_iop_roi_t roi;
  int pw, ph;
  dt_dev_pixelpipe_iop_t *piece;
  dt_iop_buffer_dsc_t *dsc;
  dt_iop_order_iccprofile_info_t profile;
} _working_t;

// where _working_at() reads: the mask instances' input (the anchor's
// output); the tone mapper's input, with every mask instance's adjustment
// in it; the Zone System placement's input, which it has not placed yet;
// rotate and perspective's input, larger, for Upright's line detection; or
// negadoctor's input, the negative as its pickers read it; or color
// mapping's input, in Lab, which its acquire buttons analyze; or the selected
// color calibration instance's input or output for chart profiling
typedef enum _stage_t
{
  _STAGE_ANCHOR,
  _STAGE_TONEMAPPER,
  _STAGE_UNPLACED,
  _STAGE_ASHIFT,
  _STAGE_NEGADOCTOR,
  _STAGE_COLORMAPPING,
  _STAGE_TEMPERATURE,
  _STAGE_CHECKER_INPUT,
  _STAGE_CHECKER_OUTPUT,
  _STAGE_RETOUCH,
  _STAGE_RETOUCH_IN,
  _STAGE_HSL_IN,
  _STAGE_RGB_INPUT,
  _STAGE_LAB_INPUT,
} _stage_t;

// lock order. every engine mutex has a rank; a thread takes locks in
// ascending rank only, so no two threads can wait on each other in a cycle.
// debug builds (no NDEBUG, or -DENG_LOCK_DEBUG) keep each thread's held ranks
// and abort on a take that is not above all of them; release builds compile
// eng_lock to a plain g_mutex_lock. same-rank locks are never held together
// (the check rejects it). the engine's locks sit outside darktable's: no
// darktable lock is held when an engine lock is taken, apart from callbacks
// that only reach the leaf locks (cancel, reply).
//
//   1  up              the AI upscale state, for a whole export. outer to the
//                      AI load lock: export -> _upscale_ctx loads a model
//   2  import          film roll and image lookup and insert
//   3  hold            per-job photo snapshots
//   4  dtdata          the open photo's .dtdata while a history compress
//                      sweeps and restores it (session.c, _compress_history)
//                      and while the AI thread or a removal in place writes
//                      an entry (ai.c, _pixels_json; removals.c, _store),
//                      a paste copies them (session.c, _paste_put_edit) or
//                      the unused go (library.c, library_dtdata_sweep): outer
//                      to darktable's own dtdata lock and its lock of the image
//   5  format_conf     darktable format conf keys around get_params
//   6  ai_load         AI provider conf while a model loads (slow)
//   7  ai_cache        segmentation and mask caches
//   8  pool            the five thread-pool pointers, the face worker's pool
//                      and pending count (faces.c), and the prefetch queue
//   9  probe           quarantine table; a folder probe's finished flag; the
//                      drive table and import slots (drives.c); the file
//                      stamps (library.c, library_refresh_changed). each rank-9
//                      lock is taken alone, never with another of them
//   10 cancel, fg      base and merge cancel flags; foreground busy flag
//   11 reply           stdout line writes (taken from everywhere, leaf)
typedef enum eng_lock_rank_t
{
  ENG_LOCK_UP = 1,
  ENG_LOCK_IMPORT,
  ENG_LOCK_HOLD,
  ENG_LOCK_DTDATA,
  ENG_LOCK_FORMAT_CONF,
  ENG_LOCK_AI_LOAD,
  ENG_LOCK_AI_CACHE,
  ENG_LOCK_POOL,
  ENG_LOCK_PROBE,
  ENG_LOCK_CANCEL,
  ENG_LOCK_FG = ENG_LOCK_CANCEL,
  ENG_LOCK_REPLY,
} eng_lock_rank_t;

#if !defined(NDEBUG) || defined(ENG_LOCK_DEBUG)
// main.c: the per-thread stack of held ranks
void engine_lock_taking(const eng_lock_rank_t rank);
void engine_lock_taken(const eng_lock_rank_t rank);
void engine_lock_dropping(const eng_lock_rank_t rank);

static inline void eng_lock(GMutex *m, const eng_lock_rank_t rank)
{
  engine_lock_taking(rank);
  g_mutex_lock(m);
  engine_lock_taken(rank);
}

static inline void eng_unlock(GMutex *m, const eng_lock_rank_t rank)
{
  engine_lock_dropping(rank);
  g_mutex_unlock(m);
}
#else
static inline void eng_lock(GMutex *m, const eng_lock_rank_t rank)
{
  (void)rank;
  g_mutex_lock(m);
}

static inline void eng_unlock(GMutex *m, const eng_lock_rank_t rank)
{
  (void)rank;
  g_mutex_unlock(m);
}
#endif

extern dt_engine_session_t _s;

// main.c
gboolean engine_transient_write(const char *path, const void *first, size_t a,
                                const void *second, size_t b);
#if defined(__APPLE__) || defined(IMMAGE_TEST_POSIX_OUTPUT)
int engine_transient_shared_open(const char *name, size_t length);
#endif
extern GMutex engine_cancel_lock;
void engine_background_yield(void);
void engine_background_priority(void);
double engine_ms_since(const gint64 t0);
void engine_reply(FILE *out, JsonBuilder *b);
void clip_start(FILE *out);
void clip_queue(JsonParser *parser);
void clip_wait(void);
void faces_start(FILE *out);
void faces_queue(JsonParser *parser);
void faces_wait(void);
void subject_start(FILE *out);
void subject_queue(JsonParser *parser);
void subject_wait(void);
void engine_add_string(JsonBuilder *b, const char *name, const char *value);
void engine_add_double(JsonBuilder *b, const char *name, const double value);
void engine_add_int(JsonBuilder *b, const char *name, const gint64 value);
void engine_add_bool(JsonBuilder *b, const char *name, const gboolean value);
gboolean engine_memory_pressure(void);
// Platform C-library trim only: no pixelpipe or other session state. Safe to
// call outside engine locks from the main or export thread.
void engine_trim_memory(void);
// the main loop does it once quiet: for a worker, after its last free
void engine_trim_later(void);

// session.c
void session_changed(const dt_dev_pixelpipe_change_t flags);
void session_pipe_ready(void);
void session_flip_current(dt_dev_pixelpipe_t *pipe, float scale);
// points through the open photo's `pipe` at full size, `back` toward the input,
// for positions an edit stores or the page shows. flip mirrors about the last
// pixel at the scale its piece last ran at (flip.c, _mirror), so darktable's own
// calls give a turned photo's points up to a pixel of the last render off, and
// others once the pipe's nodes are built anew. points meant as pixels of a
// render just made want that scale, and call darktable's directly
gboolean session_distort(dt_dev_pixelpipe_t *pipe, const gboolean back, const double iop_order,
                         const dt_dev_transform_direction_t direction, float *pts, const size_t n);
void session_follower_cleanup(dt_engine_follower_t *f);
void session_close_session(void);
extern GMutex session_hold_lock;
extern GMutex session_dtdata_lock;
extern GHashTable *session_holds;
void session_hold(const gint64 job, JsonArray *imgids, const dt_imgid_t open_imgid);
dt_imgid_t session_hold_take(const gint64 job, const dt_imgid_t imgid);
void session_hold_release(const gint64 job);
void session_history_item(JsonBuilder *b, const char *op, const char *name, const char *multi_name,
                          const gboolean hand_edited, const gboolean enabled,
                          const int priority, const dt_iop_module_t *mod);
void session_saved_history(JsonBuilder *b);
gboolean session_open_image(const char *path, const dt_imgid_t version, const char *pipe_kind,
                            const gboolean needs_decoded, char **err);
gboolean session_reduced(void);
dt_iop_module_t *session_module(const char *op, char **err);
dt_iop_module_t *session_module_at(const char *op, const int priority, char **err);
void *session_field_in(dt_iop_module_t *mod, void *base, const char *path,
                       dt_introspection_field_t **f, char **err);
gboolean session_write_field_in(dt_iop_module_t *mod, void *base, const char *name,
                               const double num, char **err);
gboolean session_write_field(dt_iop_module_t *mod, const char *name, const double num,
                             char **err);
gboolean session_read_field(dt_iop_module_t *mod, const char *name,
                            const gboolean from_defaults, double *num, char **err);

// wb.c: the temperature module's "temp_k" and "tint" fields, engine-own
// like the lens module's "lens_pick"
#define WB_TEMP "temp_k"
#define WB_TINT "tint"
gboolean wb_read(dt_iop_module_t *mod, const char *name, const gboolean from_defaults, double *num,
                 char **err);
gboolean wb_write(dt_iop_module_t *mod, const char *name, const double num, char **err);
// the settings combobox ("wb_setting") and finetune slider ("wb_tune"), and
// the camera presets that fill the menu
#define WB_SETTING "wb_setting"
#define WB_TUNE "wb_tune"
// read only: color calibration adapts from its own illuminant, so these
// coefficients do not decide the colors (temperature.c, _update_controls_lock)
#define WB_LOCKED "wb_locked"
// read only, on temperature and each color calibration instance: the warning
// darktable shows on that module (channelmixerrgb.c, _set_trouble_messages)
#define WB_TROUBLE "wb_trouble"
gboolean wb_trouble_read(dt_iop_module_t *mod, double *num);
gboolean wb_setting_read(dt_iop_module_t *mod, const char *name, const gboolean from_defaults,
                         double *num, char **err);
gboolean wb_setting_write(dt_iop_module_t *mod, const char *name, const double num, char **err);
void wb_mark_user(dt_iop_module_t *mod);
void wb_show_own(dt_iop_module_t *mod);
gboolean wb_various_read(dt_iop_module_t *mod, const gboolean from_defaults, double *num, char **err);
// color calibration's illuminant "from the white balance module", as x and y
#define WB_ILLUMINANT_X "wb_x"
#define WB_ILLUMINANT_Y "wb_y"
gboolean wb_illuminant_read(dt_iop_module_t *mod, const char *name, const gboolean from_defaults, double *num);
void wb_illuminant_changed(dt_iop_module_t *mod, const char *name, const int previous);
void wb_illuminant_custom_changed(dt_iop_module_t *mod);
gboolean wb_channelmixerrgb_pick_xyz(dt_iop_module_t *mod, const float XYZ[3],
                                    double *out_x, double *out_y, double *out_temp, char **err);
gboolean wb_presets(JsonBuilder *b, char **err);
// drives.c: drives that have stopped answering, held until their stuck read
// returns. a drives_t is never freed. NULL is the system disk, never held
typedef struct drives_t drives_t;
void drives_init(void);
drives_t *drives_of(const char *path);
const char *drives_mount(const drives_t *d);
gboolean drives_held(drives_t *d);
drives_t *drives_path_held(const char *path);
void drives_stuck(drives_t *d);
void drives_unstuck(drives_t *d);
int drives_import_begin(drives_t *d);
void drives_import_end(const int slot);
void drives_test_stall(const char *path);

// files.c: the file-name params no number can hold, edited as the hash of the
// name like the lens module's "lens_pick": lut3d's "lut_file" (filepath, a
// file in the LUT folder) and watermark's "wm_marker" (filename, a marker in
// the watermarks folders). 0 is none; a write finds the file by its hash
#define FILES_LUT "lut_file"
#define FILES_MARKER "wm_marker"
gboolean files_is_field(const dt_iop_module_t *mod, const char *name);
gboolean files_read(dt_iop_module_t *mod, const char *name, const gboolean from_defaults, double *num,
                    char **err);
gboolean files_write(dt_iop_module_t *mod, const char *name, const double num, char **err);
gboolean files_set_lut_folder(const char *folder);
dt_hash_t files_frame_hash(dt_hash_t hash);
// whether the edit uses a file another computer may not have (any thread)
gboolean files_edit_needs_file(const dt_imgid_t imgid);
gboolean files_lut(JsonObject *req, JsonBuilder *b, char **err);
gboolean files_watermarks(JsonBuilder *b, char **err);
gboolean files_rasterfile_info(const int priority, JsonBuilder *b, char **err);
gboolean files_rasterfile_import(const int priority, const char *path, JsonBuilder *b, char **err);
gboolean files_rasterfile_clear(const int priority, JsonBuilder *b, char **err);

// --- generative removal Apply (notes/lama-apply-editable-design.md rev 4) ---
// the fixed-length hidden names beside a target: `.immage-remove-<hash>.reserve`
// (one per target, no job id or target text, so its exclusive creation
// excludes a concurrent same-target Apply) and `.immage-remove-<hash>-<job>.part`
// (this job's temp). <hash> is the first 16 hex characters of the SHA-256
// over the absolute target path -- the same bytes the Rust layer hashes
// (export_cmds.rs, remove_hash), so both sides name the same files
#define FILES_REMOVE_HASH_LEN 16
// writes the 16 hex characters plus a NUL into `hash`; FALSE when `target`
// is NULL or empty
gboolean files_remove_hash(const char *target, char hash[FILES_REMOVE_HASH_LEN + 1]);
// the hidden reservation and this job's temp beside `target`, or NULL when
// the target has no hash or the derived name would not fit NAME_MAX
gchar *files_remove_reservation_path(const char *target);
gchar *files_remove_part_path(const char *target, const char *job);
// FALSE with a clear error when the target's own name or its exact
// `<target>.xmp` sidecar name would exceed NAME_MAX, so the refusal happens
// before any file work
gboolean files_remove_target_name_valid(const char *target, char **err);
// remove only the exact `.immage-remove-<16 hex>.reserve` and
// `.immage-remove-<16 hex>-<job>.part` names in `dir` older than one hour:
// what a crash left behind. never regular export `.immage-<hash>.part`
// temps, never visible files, never the published target. returns the
// number removed
int files_remove_sweep(const char *dir);
// publish `temp` as `target` atomically without replacing an existing
// target -- the final guarantee against external creators and any remaining
// race, after the hidden reservation advised name selection. mirrors
// move_cmds.rs rename_no_replace and its verified exclusive-copy fallback:
// Linux renameat2(RENAME_NOREPLACE) with a hard-link fallback, macOS
// renamex_np(RENAME_EXCL), Windows MoveFileW, and a create_new +
// checksum-verified copy for shares that reject those flags. on success
// `temp` is gone; on failure `temp` is left for the caller to remove and no
// incomplete `target` is left behind. FALSE with a message in `err`
gboolean files_publish_no_replace(const char *temp, const char *target, char **err);
// what a file was when an update to it began: files_publish_replace() replaces
// it only while all three still match. `inode` is the file index on Windows,
// `mtime_ns` counts from the Unix epoch on every system
typedef struct files_stamp_t
{
  gint64 size;
  gint64 mtime_ns;
  guint64 inode;
} files_stamp_t;
// FALSE with a message in `err` unless `path` is a regular file, a link not
// followed
gboolean files_stamp(const char *path, files_stamp_t *stamp, char **err);
// publish `temp` over `target` by one atomic rename, after flushing `temp` and
// only while `target` still matches `stamp`; the folder is flushed after. no
// copy fallback: a copy can stop halfway. Windows retries a sharing violation
// briefly. on FALSE, with a message in `err`, both files are left as they were
gboolean files_publish_replace(const char *temp, const char *target, const files_stamp_t *stamp,
                               char **err);
gboolean masks_working_checker(_working_t *w, dt_iop_module_t *module, gboolean output, char **err);
gboolean checker_analyze(JsonObject *req, JsonBuilder *b, char **err);

// cmapping.c: color mapping's acquired clusters, edited as the number the
// engine gives them: `cm_source` and `cm_target` (0 is none), and the acquire
// itself, which analyzes the module's input and replies that number
#define CMAP_SOURCE "cm_source"
#define CMAP_TARGET "cm_target"
gboolean cmap_is_field(const dt_iop_module_t *mod, const char *name);
gboolean cmap_read(dt_iop_module_t *mod, const char *name, const gboolean from_defaults, double *num,
                   char **err);
gboolean cmap_write(dt_iop_module_t *mod, const char *name, const double num, char **err);
gboolean cmap_acquire(JsonObject *req, JsonBuilder *b, char **err);

// liquify.c: liquify paths and warps in shown-image [0..1] coordinates
gboolean liquify_get(const int priority, JsonBuilder *b, char **err);
gboolean liquify_set(JsonObject *req, JsonBuilder *b, char **err);
// Composite's photo: a write of overlay's `imgid` (see files.c)
gboolean files_overlay_write(dt_iop_module_t *mod, const double num, char **err);
void files_overlay_sync(const dt_imgid_t imgid);
// a mask's refinements into an instance's blend parameters; a NULL `refine`
// or a missing field is left
void session_refine_into(dt_develop_blend_params_t *bp, JsonObject *refine);
gboolean session_set(const char *op, const char *field, JsonNode *value,
                     JsonObject *params, const gboolean has_enabled,
                     const gboolean enabled, const char *after, const char *before,
                     const char *instance, const char *mask, const gboolean anchored, const gboolean invert,
                     const double opacity, JsonObject *refine, const int priority, char **err);
gboolean session_module_state(const char *op, const int priority, const gboolean has_enabled,
                              const gboolean enabled, const gboolean reset, JsonObject *restore,
                              const char *preset, JsonBuilder *b, char **err);
gboolean session_presets(const char *op, const int priority, const char *action, const char *name,
                         const int version, const dt_imgid_t imgid, const char *xml,
                         JsonBuilder *b, char **err);
dt_hash_t session_frame_hash(const dt_hash_t pipe_hash);
void session_settle(dt_dev_pixelpipe_t *pipe);
gboolean session_render(dt_dev_pixelpipe_t *pipe, const int devid, const int bw, const int bh,
                        const double req_scale, const int x, const int y, JsonArray *have,
                        int *ow, int *oh, int *ox_out, int *oy_out, dt_hash_t *kept, preview_output_t *output, char **err);
gboolean session_pipe_has_output(const dt_dev_pixelpipe_t *pipe);
gboolean session_pixels_get(dt_dev_pixelpipe_t *pipe, session_pixels_t *out);
void session_pixels_release(session_pixels_t *pixels);
gboolean session_write_ppm(const char *path, const uint8_t *in, const int w, const int h);
gboolean session_write_rgba(const char *path, const uint8_t *in, const int w, const int h, double *timings);
dt_iop_module_t *session_find_named(const char *op, const char *name);
gboolean session_get(JsonObject *ops, JsonBuilder *b, char **err);
gboolean session_module_schema(const char *op, JsonBuilder *b, char **err);
void session_instances(JsonBuilder *b);
void session_module_state_json(JsonBuilder *b, const dt_iop_module_t *mod, const gboolean include_blend);
gboolean session_instance(const char *action, const char *op, const int priority, const char *name,
                          const char *mask,
                          const int other, const gboolean after, JsonBuilder *b, char **err);
void session_order_info(JsonBuilder *b);
gboolean session_order(JsonObject *req, JsonBuilder *b, char **err);
gboolean session_lens_menu(JsonBuilder *b, char **err);
gboolean session_color_profiles(JsonBuilder *b, char **err);
dt_dev_pixelpipe_iop_t *session_piece(dt_dev_pixelpipe_t *pipe, const dt_iop_module_t *m);
gboolean session_ppipe_ready(char **err);
gboolean session_follower_ready(dt_engine_follower_t *f, char **err);
gboolean session_drag_ready(const gboolean diagnostic, const gboolean scaled, int *width, int *height,
                            const gboolean reduced, const gboolean quick, char **err);
// on one of the two preview pipes
void session_preview_commit(dt_dev_pixelpipe_t *pipe, dt_iop_module_t *m, void *params, dt_develop_blend_params_t *blend,
                            const gboolean enabled);
gboolean session_preview(JsonObject *req, int *ow, int *oh, char **err);
gboolean session_save(char **err);
// from any thread: the open photo, from before its edit is read
gboolean session_is_open(const dt_imgid_t imgid);
gboolean session_plugin_unreadable(const dt_imgid_t imgid, char **err);
// one of Immage's own darktable modules (engine/aidenoise, engine/airemove), loaded; NULL when it cannot be
dt_iop_module_so_t *session_plugin_load(const char *op);
// `force_sidecar`: write the sidecar and sweep the .dtdata for this save although
// library_no_sidecars is on (the MCP server's save_edits)
gboolean session_save_ex(char **err, const gboolean force_sidecar);
extern GHashTable *session_paste_batches;
gboolean session_paste_batch(JsonObject *req, JsonBuilder *b, char **err);
gboolean session_history_discard(JsonObject *req, JsonBuilder *b, char **err);
gboolean session_snapshot(JsonObject *req, JsonBuilder *b, char **err);
void session_snapshots_forget(const dt_imgid_t imgid);
void session_snapshots_clear(void);
gboolean session_snapshot_data(const char *path);
void session_save_pending(void);
gboolean session_rawoverexposed(const gboolean has_enabled, const gboolean enabled,
                                const gboolean has_mode, const gint64 mode,
                                const gboolean has_colorscheme, const gint64 colorscheme,
                                const gboolean has_threshold, const double threshold,
                                JsonBuilder *b, char **err);

// masks.c
const char *masks_mask_name(const char *full);
dt_masks_form_t *masks_instance_group(const dt_iop_module_t *m);
const char *masks_instance_owner(const dt_iop_module_t *m);
dt_iop_module_t *masks_named_instance(const char *op, const char *name, const gboolean anchored,
                                      char **err);
// a mask's Dehaze runs after a negative's conversion while it is on
gboolean masks_place_haze(void);
void masks_invalidate_from(const int order, const char *why);
gboolean masks_mask(const char *name, JsonArray *shapes, char **err);
// one-point brush strokes, which an older Immage saved, get a second point
void masks_repair_brushes(void);
gboolean masks_combine(const char *name, JsonArray *members, JsonArray *ranges, char **err);
void masks_add_num(JsonBuilder *b, const char *name, const double v);
gboolean masks_spots_set(JsonArray *spots, JsonArray *observed_form_ids, char **err);
gboolean masks_spots_json(JsonBuilder *b, char **err);
// the most fill and blur layers a photo holds, each a retouch instance
#define MASKS_FILL_LAYERS 8
dt_iop_module_t *masks_fill_instance(const int layer);
gboolean masks_is_fill_instance(const dt_iop_module_t *m);
void masks_retouch_layer(const int layer);
gboolean masks_retouch_scales_json(JsonBuilder *b, dt_iop_module_t *m, char **err);
gboolean masks_retouch_move(dt_iop_module_t *m, const char *id, double scale, char **err);
gboolean masks_spots_enable(const gboolean on, char **err);
gboolean masks_fill_set(JsonObject *req, JsonBuilder *b, char **err);
gboolean masks_holds_hsl_settings(const char *op, const char *multi_name);
void masks_hsl_stage(const char *mask, const int layer);
gboolean masks_hsl_custom_json(const char *mask, JsonBuilder *b, char **err);
gboolean masks_hsl_custom_set(JsonObject *req, JsonBuilder *b, char **err);
gboolean masks_spot_source(JsonObject *o, JsonBuilder *b, char **err);
gboolean masks_masks(JsonObject *fields, JsonBuilder *b, char **err);
gboolean masks_mask_delete(const char *name, char **err);
gboolean masks_mask_rename(const char *name, const char *to, char **err);
gboolean masks_working(_working_t *w, char **err);
gboolean masks_working_colormapping(_working_t *w, char **err);
void masks_to_working(const _working_t *w, float *pts, const size_t n);
void masks_blend_values(const _working_t *w, const float *rgb_in, float *Y, dt_aligned_pixel_t JzCzhz);
gboolean masks_sample(const float x, const float y, JsonArray *box, const _stage_t stage, JsonBuilder *b,
                      char **err);
gboolean masks_exposure_pick(dt_iop_module_t *target, const float area[4], float lightness, JsonBuilder *b, char **err);
gboolean masks_exposure_info(dt_iop_module_t *target, JsonBuilder *b, char **err);
gboolean masks_rgblevels_pick(dt_iop_module_t *target, const float area[4], int channel, int mode, JsonBuilder *b, char **err);
gboolean masks_filmic_pick(dt_iop_module_t *target, const float area[4], int mode, JsonBuilder *b, char **err);
gboolean masks_agx_auto(dt_iop_module_t *target, const float area[4], gboolean pivot, JsonBuilder *b, char **err);
gboolean masks_toneequal_auto(dt_iop_module_t *target, gboolean contrast, JsonBuilder *b, char **err);
gboolean masks_toneequal_histogram(dt_iop_module_t *target, JsonBuilder *b, char **err);
gboolean masks_profilegamma_auto(dt_iop_module_t *target, const char *field, const float area[4],
                                 JsonBuilder *b, char **err);
gboolean masks_colorbalance_pick(dt_iop_module_t *target, const float area[4], const char *field,
                                 gboolean sample_hue, JsonBuilder *b, char **err);
gboolean masks_colorequal_pick(dt_iop_module_t *target, const float area[4], gboolean hue, JsonBuilder *b, char **err);
gboolean masks_colorharmonizer_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_colorharmonizer_auto(dt_iop_module_t *target, JsonBuilder *b, char **err);
gboolean masks_graduatednd_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_splittoning_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_colorize_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_borders_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_watermark_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_tonecurve_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_rgbcurve_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_rgbcurve_set_values(dt_iop_module_t *target, const float area[4], int channel, int mode,
                                   JsonBuilder *b, char **err);
gboolean masks_colorzones_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_colorbalance_lgg_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_colorchecker_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_satcurvergb_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_satcurvergb_histogram(dt_iop_module_t *target, JsonBuilder *b, char **err);
gboolean masks_graduatednd_points(dt_iop_module_t *target, const gboolean to_grad,
                                  float a, float b_val, float c, float d, JsonBuilder *b, char **err);
gboolean masks_channelmixerrgb_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_monochrome_pick(dt_iop_module_t *target, const float area[4], JsonBuilder *b, char **err);
gboolean masks_upright(const char *mode, JsonArray *guides, const double aspect, JsonBuilder *b,
                       char **err);
void masks_points(JsonArray *pts, const gboolean to_shown, const gboolean oriented, JsonBuilder *b);
gboolean masks_tone_key(JsonBuilder *b, char **err);
gboolean masks_range_map(JsonArray *ranges, const int width, const int height, const _stage_t stage,
                         const char *mask, const char *out, char **err);
gboolean masks_zones(const int width, const int height, const float w, const _stage_t stage,
                     const char *out, JsonBuilder *b, char **err);
gboolean masks_mask_map(const char *name, const char *op, const gboolean invert, int *width, int *height,
                        const double vscale, const int vx, const int vy, const char *out, char **err);
void masks_detail_cache_clear(void);
gboolean masks_attach_mask(dt_iop_module_t *m, const char *name, const gboolean invert, char **err);

// library.c
void library_prefetch(const dt_imgid_t *imgids, const guint n);
void library_prefetch_wait(void);
// main loop: the decoded pixels nobody reads go
void library_pixels_release(const gboolean pressure);
gboolean library_refresh_changed(const dt_imgid_t imgid);
// Why this thread's current sidecar attempt failed, with a fallback when clear.
// Per-thread storage is cleared at the start of each attempt and at thread exit.
// The returned pointer is borrowed: copy it before another attempt on this thread.
void library_sidecar_error_clear(void);
const char *library_sidecar_error(void);
// Read-only inspection after a writer failure, or before a reset deletes
// history: a newly allocated "unreadable metadata fields: ..." error, or NULL.
// Uses blob lengths and UTF-8 validation only; no image or metadata lock.
gchar *library_invalid_metadata_error(const dt_imgid_t imgid);
// TRUE when the write FAILED (an error-style answer, _write_sidecar_location
// in library.c), FALSE on success -- inverted from the usual gboolean
gboolean library_write_sidecar(const dt_imgid_t imgid);
// the same; `force` writes although library_no_sidecars is on, for this call only
gboolean library_write_sidecar_forced(const dt_imgid_t imgid, const gboolean force);
// --no-sidecars: nothing beside a photo is written (the command line's `process`).
// set before the first request, then only read
extern gboolean library_no_sidecars;
// the library's edit of a photo changed without its sidecar: its .dtdata is not swept
void library_sidecar_behind(const dt_imgid_t imgid);
void library_dtdata_sweep(const dt_imgid_t imgid);
gboolean library_xmp_read(const dt_imgid_t imgid, const char *path, char **err);
dt_imgid_t library_import(const char *path);
// --- generative removal Apply (design rev 4), library side ---
// TRUE when a library row with the same film folder and filename as `path`
// exists whose file is absent: the name is reserved by a stale row and the
// candidate must skip it. call while the target is still absent, before
// publication. read-only database access under the rank-2 import lock; no
// darktable image lock, no new rank
gboolean library_generated_name_stale(const char *path, char **err);
// import a file a generated derivative just published, with the existing
// rank-2 import ownership (no new rank, no outer lock). fails clearly rather
// than letting dt_image_import return a stale row with the same film
// filename whose file is absent, or a row naming another version's path;
// then verifies the returned row is the newly imported file (new in this
// import, naming exactly `path`, file present) before the caller inherits
// onto it. NO_IMGID with a message in `err` on failure
dt_imgid_t library_import_generated(const char *path, char **err);
// give the freshly imported derivative `dst` the hold-time snapshot `src`'s
// complete edit: ratings, labels, GPS, metadata and tags, then the COMPLETE
// UNCHANGED history, masks and iop order (no DELETE/strip/renumber SQL), with
// the raster masks checked, not assumed: the dtdata merge is required before
// the history copy, source/destination mask rows and entry names are
// compared, and every referenced raster is read back at the destination with
// matching dimensions and bit depth (both NULL read cases fail loudly). the
// sidecar and history hash are written only after every check passes. takes
// no engine lock and no manual darktable image lock; see library.c for the
// documented lock order. FALSE with a specific message in `err` on any
// mismatch -- the created file is kept for recovery, never claimed as
// success
gboolean library_inherit_generative_remove(const dt_imgid_t src, const dt_imgid_t dst, char **err);
gboolean library_is_snapshot(const dt_imgid_t imgid);
dt_imgid_t library_snapshot(const dt_imgid_t imgid);
void library_snapshot_remove(const dt_imgid_t snap);
// a snapshot with no edit, which darktable opens with the file's own defaults
// and no automatic preset; and dropping a snapshot with its cached pixels
dt_imgid_t library_snapshot_neutral(const dt_imgid_t imgid);
uint8_t *library_camera_jpeg(const char *raw, const char *beside, int *width, int *height);

// match.c
// FALSE once a `cancel_base` stopped match `id`; `pipe`: the one it renders next
gboolean engine_match_wanted(gint64 id, dt_dev_pixelpipe_t *pipe);
gboolean match_camera(JsonObject *req, JsonBuilder *b, char **err);
void library_snapshot_drop(const dt_imgid_t snap);
gboolean library_write_reset_sidecar(const dt_imgid_t imgid, JsonObject *options, GBytes **dropped);
void library_harmony_copy(const dt_imgid_t from, const dt_imgid_t to);
void library_reset_restore(const dt_imgid_t imgid, const dt_imgid_t before, const dt_imgid_t after,
                           GBytes *dropped);
void library_keywords_json(JsonBuilder *b, const dt_imgid_t imgid);
extern const char *library_meta_keys[7][2];
void library_register_lens_override(void);
char *library_lens_override(dt_imgid_t imgid);
void library_all_keywords(JsonBuilder *b);
gboolean library_data_backup(JsonObject *req, char **err);
gboolean library_keywords_set(const dt_imgid_t imgid, JsonObject *req, JsonBuilder *b, char **err);
void library_image_json(JsonBuilder *b, const dt_imgid_t imgid, const gboolean full);
GList *library_image_versions(const dt_imgid_t imgid);
gboolean library_copy(const dt_imgid_t src, JsonBuilder *b, char **err);
gboolean library_remove_copy(const dt_imgid_t imgid, JsonBuilder *b, char **err);
gboolean library_forget(const dt_imgid_t imgid, char **err);
gboolean library_forget_folder(const char *path, char **err);
gboolean library_sidecars(const dt_imgid_t imgid, JsonBuilder *b, char **err);
gboolean library_unpack(const char *archive, const char *dir, char **err);
gboolean library_folder(const char *dir, const gboolean recursive, JsonBuilder *b, char **err);
extern gint64 library_import_latest;
void library_import_files(JsonObject *req, JsonBuilder *b, const gboolean background);
extern GThreadPool *library_import_pool;
void library_import_run(gpointer data, gpointer user_data);
gint library_import_order(gconstpointer a, gconstpointer b, gpointer user_data);
gboolean library_import_queue(JsonParser *parser);
gboolean library_import_held_reply(JsonObject *req, JsonBuilder *b);
gboolean library_thumb_held_reply(JsonObject *req, JsonBuilder *b);
void library_import_wait(void);
gboolean library_import_metadata_pending(void);
gboolean library_analysis_preview(const dt_imgid_t imgid, const char *subject, const char *out, char **err);
gboolean library_thumb(const dt_imgid_t imgid, const int size, const gboolean proof,
                       const gboolean prefer_source, const gboolean camera_preview, const char *out,
                       JsonBuilder *b, char **err);
extern GThreadPool *library_thumb_pool;
void library_thumb_run(gpointer data, gpointer user_data);
gboolean library_thumb_queue(JsonParser *parser);
// thumbnail and analysis jobs not yet done, those waiting included
gint library_thumbs_queued(void);
gint library_thumb_order(gconstpointer a, gconstpointer b, gpointer user_data);
void library_thumb_wait(void);
void library_thumb_threads(gint n);
void library_metadata_threads(gint n);
JsonObject *library_preset_metadata(const dt_imgid_t imgid);
gboolean library_preset_metadata_restore(const dt_imgid_t imgid, JsonObject *req, char **err);
gboolean library_meta_set(const dt_imgid_t imgid, JsonObject *req, char **err);
gboolean library_location_set(const dt_imgid_t imgid, JsonObject *req, JsonBuilder *b, char **err);
gboolean library_capture_times(JsonObject *req, JsonBuilder *b, char **err);

// roundtrip_test.c: the WP4 spike's no-op linear DNG round trip harness
// (notes/wp4-linear-dng-roundtrip.md), not production code
gboolean roundtrip_test_run(JsonObject *req, JsonBuilder *b, char **err);

// ort_lama.c: fixed-shape CPU ORT session for the cached removal model.
// All calls are confined to lama_remove.c's single export owner.
typedef struct _ort_lama_context ort_lama_context_t;
ort_lama_context_t *ort_lama_load(const char *model_path);
int ort_lama_run(ort_lama_context_t *context, const float *image,
                 const float *mask, float *output);
void ort_lama_unload(ort_lama_context_t *context);

// inference and composite under `native_mask` (the baseline's own size, the
// feathered alpha on the native grid), as lama_remove_fill() does once it has
// reprojected a shown-image mask
gboolean lama_remove_fill_native(lama_baseline_t *b, const dt_imgid_t snap, const uint8_t *native_mask,
                                 const int max_edge, const gboolean identity_check,
                                 lama_baseline_progress_fn progress_fn, void *progress_data, double *infer_ms,
                                 int *tiles, char **err);
// lama_remove.c: generative removal preview and editable-derivative Apply,
// both confined to the tagged export owner.
gboolean lama_remove_run(JsonObject *req, JsonBuilder *b, char **err);
gboolean lama_remove_fill(JsonObject *req, lama_baseline_t *b, const dt_imgid_t snap, const int max_edge,
                          const gboolean identity_check, lama_baseline_progress_fn progress_fn,
                          void *progress_data, uint8_t **native_mask, double *infer_ms, int *tiles,
                          char **err);

// enhance.c: the shared DNG of AI denoise and generative removal, on the
// export thread
gboolean enhance_check_run(JsonObject *req, JsonBuilder *b, char **err);
gboolean enhance_apply_run(JsonObject *req, JsonBuilder *b, FILE *out, char **err);
// a shared DNG's recipe for the page; reads files only, for a thumbnail thread
gboolean enhance_recipe_run(JsonObject *req, JsonBuilder *b, char **err);
// for the denoise dialog's preview, on the main loop: the photo a shared DNG
// was made from and its recipe, or NO_IMGID and NULL for any other photo
gboolean enhance_preview_base(const dt_imgid_t imgid, dt_imgid_t *base, JsonObject **recipe, char **err);
// where the recipe's removals are on the `w` x `h` sensor grid, nonzero in
// each. NULL without *err for none. g_free() it
uint8_t *enhance_preview_fills(JsonObject *recipe, const int w, const int h, char **err);
// a box of a mask as an 8-bit gray PNG in base64, or NULL
gchar *enhance_mask_png(const uint8_t *mask, const int stride, const int x, const int y, const int w, const int h);

// removals.c: generative removals made in place (engine/airemove)
void removals_init(void);
// this thread's pipes see the photo with nothing removed
void removals_hide(const gboolean hide);
gboolean removals_hidden(void);
const dt_airemove_patch_t *removals_acquire(const dt_imgid_t imgid, const dt_airemove_params_t *p);
void removals_release(const dt_airemove_patch_t *patch);
const dt_airemove_params_t *removals_of_pipe(const dt_dev_pixelpipe_t *pipe);
gboolean removals_of_open(dt_airemove_params_t *p);
gboolean removals_of_image(const dt_imgid_t imgid, dt_airemove_params_t *p);
gboolean removals_pin(const dt_imgid_t imgid, char **err);
void removals_unpin(const dt_imgid_t imgid);
gboolean removals_put(const dt_imgid_t imgid, const dt_airemove_params_t *p, float *raw, const int w, const int h);
gboolean removals_run(JsonObject *req, JsonBuilder *b, char **err);
gboolean removals_masks_run(JsonObject *req, JsonBuilder *b, char **err);
// Headless known-pixel identity-inference probe; not a production edit path.
gboolean lama_identity_check_run(JsonObject *req, JsonBuilder *b, char **err);
gboolean lama_apply_run(JsonObject *req, JsonBuilder *b, FILE *out, char **err);
gboolean lama_apply_check_run(JsonObject *req, JsonBuilder *b, char **err);
void lama_remove_activity(void);
gboolean lama_remove_idle_due(void);
void lama_remove_idle_release(void);
// Idle/drain-first context cleanup; the wrapper environment is process-lifetime.
void lama_remove_cleanup(void);

// export.c
void export_merge_cancel(const gint64 job);
gboolean export_merge_is_canceled(const gint64 job);
extern gint export_jobs;
#ifdef HAVE_AI
// Serializes ai.c/upscale provider and model-load state. LaMa's pointers are
// confined to the tagged export owner and deliberately do not use this lock.
extern GMutex export_ai_load_lock;
#endif
void export_fonts(JsonBuilder *b);
void export_formats(JsonBuilder *b);
gboolean export_export(const dt_imgid_t imgid, JsonObject *req, char **err);
extern GThreadPool *export_pool;
gboolean export_hdr_merge(JsonObject *req, JsonBuilder *b, FILE *out, char **err);
#ifdef HAVE_PANO
gboolean export_pano_merge(JsonObject *req, JsonBuilder *b, FILE *out, char **err);
#endif
void export_run(gpointer data, gpointer user_data);
gboolean export_queue(JsonParser *parser);
gpointer export_lama_idle_watch(gpointer data);
void export_wait(void);

// ai.c
uint8_t *ai_shown_rgb(const int size, const gboolean color, int *w, int *h, char **err);
#ifdef HAVE_AI
extern const char *ai_models_dir;
extern GThreadPool *ai_pool;
gpointer ai_idle_watch(gpointer data);
void ai_run(gpointer data, gpointer user_data);
void ai_wait(void);
gboolean ai_select(JsonObject *req, JsonBuilder *b, char **err);
void ai_sweep(const dt_imgid_t imgid);
void ai_outline_json(JsonBuilder *b, const char *member, const float *mask, const int w, const int h,
                     void (*xf)(float, float, float *, float *));
void ai_denoise_forget(void);
// main loop, between requests: the denoise models go once idle
void ai_denoise_idle_release(void);
// how long an AI model may go unused before it is let go
gint64 ai_idle_us(void);
// run(data) on a thread that then ends, and with it what ONNX Runtime keeps
// for each thread that runs a model. the caller waits, and holds no lock
// that `run` takes
void engine_on_own_thread(void (*run)(gpointer), gpointer data);
// dt_ai_run() on such a thread
int engine_ai_run(dt_ai_context_t *ctx, dt_ai_tensor_t *in, const int nin, dt_ai_tensor_t *out, const int nout);
// the same for a model run many times in a row on small inputs: the thread
// takes a few runs before it ends. one caller at a time for each `kept`,
// which is static and starts as zeros; its lock is held for no other
typedef struct
{
  GMutex lock;
  GCond asked, answered;
  gpointer ask;
  gboolean done, alive;
} engine_ai_kept_t;
int engine_ai_run_kept(engine_ai_kept_t *kept, dt_ai_context_t *ctx, dt_ai_tensor_t *in, const int nin,
                       dt_ai_tensor_t *out, const int nout);
// main loop, between requests: the upscale and CLIP models go once idle
void export_upscale_idle_release(void);
void clip_idle_release(void);
// the denoise model's claim for an enhance_apply `job` (ai.c, _dn_busy):
// taken on the main loop only, dropped by the export thread. FALSE while a
// denoise holds it
gboolean ai_denoise_claim(const gint64 job);
// whether `job` holds the claim: the model is run for no other
gboolean ai_denoise_held(const gint64 job);
void ai_denoise_release(const gint64 job);
// after the export thread has stopped: drop a claim whose job never ran
void ai_denoise_release_jobs(void);
// the Bayer or X-Trans raw `meta` denoised at `strength`, with `detail` (0-1) of its texture, by the holder of the
// claim, as a mosaic of its own. g_free() it; NULL with a message in `err`
uint16_t *ai_denoise_cfa(const dt_image_t *meta, const float strength, const float detail, char **err);
void ai_forget_image(const dt_imgid_t imgid);
gboolean ai_denoise_preview(const dt_imgid_t imgid, const float u, const float v, const int size,
                            const gboolean inplace, JsonArray *edits, const char *mask, const char *path,
                            JsonBuilder *b, char **err);
extern GThreadPool *ai_denoise_pool;
void ai_denoise_run(gpointer data, gpointer user_data);
void ai_denoise_wait(void);
gboolean ai_denoise(const dt_imgid_t imgid, const float strength, const float detail, const gint64 tag, JsonBuilder *b, char **err);
void ai_planes_init(void);
uint64_t ai_plane_generation(const dt_imgid_t imgid);
gboolean ai_plane_prepare(const dt_imgid_t imgid, const gint64 tag, JsonBuilder *b, char **err);
gboolean ai_plane_cancel(const gint64 tag, JsonBuilder *b, char **err);
void ai_planes_opened(const dt_imgid_t imgid);
void ai_planes_hide(const gboolean hide);
void ai_inplace_off(const dt_imgid_t imgid);
char *ai_denoise_busy_error(void);
gboolean ai_plane_status(JsonArray *imgids, JsonBuilder *b, char **err);
gboolean ai_plane_cache(const gboolean clear, const gint64 limit_mb, JsonBuilder *b, char **err);

// facemask.c: face masks' detection and parsing, run by ai.c on its thread
#define FACEMASK_SIZE 512
#define FACEMASK_CLASSES 19
// a face on the AI guide, in its pixels: the box, and YuNet's five points as
// x, y pairs (the image-left eye, the image-right eye, the nose tip, the
// image-left and image-right mouth corners)
typedef struct facemask_face_t
{
  float x, y, w, h, score;
  float lm[10];
} facemask_face_t;
int facemask_detect(dt_ai_context_t *ctx, const uint8_t *rgb, const int W, const int H, facemask_face_t *out,
                    const int max, char **err);
void facemask_crop(const facemask_face_t *f, float c[2], float x[2], float y[2]);
uint8_t *facemask_parse(dt_ai_context_t *ctx, const uint8_t *rgb, const int W, const int H,
                        const facemask_face_t *f, char **err);
uint32_t facemask_classes(const char *part);
void facemask_paint(float *p, const int w, const int h, const uint8_t *probs, const facemask_face_t *f,
                    const uint32_t classes);
int facemask_pick(const facemask_face_t *faces, const int n, const float px, const float py);
#endif

// device.c
#ifdef HAVE_AI
#ifdef __linux__
gboolean device_ort_exports(const dt_ai_provider_t p);
#endif
gboolean device_gpu_usable(const dt_ai_provider_t p);
#endif
void device_opencl(JsonBuilder *b);
#ifdef HAVE_AI
void device_ai_accel(JsonBuilder *b);
#endif
gboolean device_parity(JsonObject *req, JsonBuilder *b, char **err);

// looks.c
gboolean looks_is_look(const dt_iop_module_t *m);
GList *looks_style_items(const char *path, gchar **label, char **err);
dt_iop_module_t *looks_look_instance(const char *op, const gboolean create);
gboolean looks_item_params(dt_iop_module_t *m, const dt_style_item_t *si,
                           void *params, dt_develop_blend_params_t *blend);
gboolean looks_agx_presets(JsonObject *req, JsonBuilder *b, char **err);
const char *looks_look_name(void);
double looks_look_amount_value(void);
void looks_look_amount(const double amount);
gboolean looks_look(const char *path, char **err);

// film.c
void film_spektra_stocks(JsonBuilder *b);
gboolean film_use_pack(const char *id);
gboolean film_spektra_packs(JsonObject *req, JsonBuilder *b, char **err);
void film_spektra_stamp(dt_iop_module_t *mod);
gboolean film_spektra_fetch(JsonObject *req, JsonBuilder *b, char **err);

// darktable's version string without the "+dirty" suffix that
// patches/darktable-engine.patch triggers in get_git_version_string.sh
static inline gchar *engine_darktable_version(void)
{
  const size_t len = strlen(darktable_package_version);
  if(len > 6 && strcmp(darktable_package_version + len - 6, "+dirty") == 0)
    return g_strndup(darktable_package_version, len - 6);
  return g_strdup(darktable_package_version);
}
