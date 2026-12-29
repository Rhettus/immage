// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Calls ai_denoise_cfa (engine/ai.c) on an X-Trans raw, checks what it must
// keep, and writes the mosaic through dt_imageio_dng_write_cfa_bayer. Driven by
// verify/xtrans-denoise.py.
//
//   immage-xtrans-denoise-check DIR SOURCE OUT.dng MODELS [--strength S]
//                               [--preset] [--mono] [--shift X Y] [--fail]
//
// An XMP beside SOURCE is its edit. --preset makes that edit's demosaic,
// highlights and exposure automatic user presets. --mono flags the raw as a
// monochrome demosaic in an edit does. --shift places the model's output that
// many sensor pixels off, to show the check of the alignment can fail. --fail
// makes the call fail after its copy of the raw exists.

#include "engine.h"

#include "common/darktable.h"
#include "common/exif.h"
#include "common/film.h"
#include "common/history.h"
#include "common/image.h"
#include "common/image_cache.h"
#include "common/mipmap_cache.h"
#include "develop/develop.h"
#include "develop/imageop_math.h"
#include "imageio/imageio_dng.h"
#include "strip.h"

#include <glib/gstdio.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures = 0;

static void check(const gboolean ok, const char *what)
{
  printf("  %s %s\n", ok ? "ok  " : "FAIL", what);
  if(!ok) failures++;
}

static void require(const gboolean ok, const char *what)
{
  if(ok) return;
  printf("  FAIL %s\n", what);
  fflush(stdout);
  exit(1);
}

static int count(const char *sql, const int id)
{
  sqlite3_stmt *stmt;
  require(sqlite3_prepare_v2(dt_database_get(darktable.db), sql, -1, &stmt, NULL) == SQLITE_OK, sql);
  if(sqlite3_bind_parameter_count(stmt)) sqlite3_bind_int(stmt, 1, id);
  const int n = sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : -1;
  sqlite3_finalize(stmt);
  return n;
}

static void add_presets(const dt_imgid_t imgid)
{
  sqlite3_stmt *stmt;
  require(sqlite3_prepare_v2(
              dt_database_get(darktable.db),
              "INSERT INTO data.presets (name, description, operation, op_version, op_params, enabled,"
              " blendop_params, blendop_version, multi_priority, multi_name, multi_name_hand_edited, model,"
              " maker, lens, iso_min, iso_max, exposure_min, exposure_max, aperture_min, aperture_max,"
              " focal_length_min, focal_length_max, writeprotect, autoapply, filter, def, format)"
              " SELECT 'harness ' || operation, '', operation, module, op_params, 1, blendop_params,"
              " blendop_version, 0, '', 0, '%', '%', '%', 0, 1e38, 0, 1e7, 0, 1e8, 0, 100000, 0, 1, 0, 0, 0"
              " FROM main.history WHERE imgid = ?1 AND operation IN ('demosaic', 'highlights', 'exposure')"
              " GROUP BY operation HAVING num = MAX(num)",
              -1, &stmt, NULL)
              == SQLITE_OK,
          sqlite3_errmsg(dt_database_get(darktable.db)));
  sqlite3_bind_int(stmt, 1, imgid);
  require(sqlite3_step(stmt) == SQLITE_DONE, sqlite3_errmsg(dt_database_get(darktable.db)));
  sqlite3_finalize(stmt);
  require(sqlite3_changes(dt_database_get(darktable.db)) == 3, "the edit has demosaic, highlights and exposure");
}

// a copy opened as a new photo gets the presets: without this the check that
// denoising does not would prove nothing
static void presets_apply(const dt_imgid_t imgid)
{
  const dt_imgid_t copy = library_snapshot(imgid);
  require(dt_is_valid_imgid(copy), "a copy");
  dt_history_delete_on_image_ext(copy, FALSE, TRUE);
  dt_develop_t dev;
  dt_dev_init(&dev, FALSE);
  dt_dev_load_image(&dev, copy);
  dt_dev_cleanup(&dev);
  check(count("SELECT COUNT(*) FROM main.history AS h, data.presets AS p WHERE h.imgid = ?1"
              " AND h.operation = p.operation AND h.op_params = p.op_params AND p.name LIKE 'harness %'",
              copy)
            == 3,
        "control: a new photo gets the user's three automatic presets");
  library_snapshot_drop(copy);
}

static long peak_kb(void)
{
  FILE *f = g_fopen("/proc/self/status", "r");
  char line[256];
  long kb = -1;
  while(f && fgets(line, sizeof(line), f))
    if(sscanf(line, "VmHWM: %ld", &kb) == 1) break;
  if(f) fclose(f);
  return kb;
}

int main(int argc, char **argv)
{
  if(argc < 5) return 2;
  const char *dir = argv[1], *source = argv[2], *out = argv[3];
  ai_models_dir = argv[4];
  float strength = 1.0f;
  gboolean preset = FALSE, mono = FALSE, fail = FALSE;
  int shift_x = 0, shift_y = 0;
  for(int i = 5; i < argc; i++)
  {
    if(!strcmp(argv[i], "--strength") && i + 1 < argc) strength = g_ascii_strtod(argv[++i], NULL);
    else if(!strcmp(argv[i], "--preset")) preset = TRUE;
    else if(!strcmp(argv[i], "--mono")) mono = TRUE;
    else if(!strcmp(argv[i], "--fail")) fail = TRUE;
    else if(!strcmp(argv[i], "--shift") && i + 2 < argc)
    {
      shift_x = atoi(argv[++i]);
      shift_y = atoi(argv[++i]);
    }
    else
      return 2;
  }
  gchar *config = g_build_filename(dir, "config", NULL), *cache = g_build_filename(dir, "cache", NULL);
  gchar *models = g_strdup_printf("plugins/ai/models_path=%s", ai_models_dir);
  char *args[] = { argv[0], "--library", ":memory:", "--configdir", config, "--cachedir", cache,
                   "--conf", "write_sidecar_files=never", "--conf", "opencl=false",
                   "--conf", "cache_disk_backend=false", "--conf", "cache_disk_backend_full=false",
                   "--conf", models, "--conf", "plugins/ai/enabled=true" };
  if(g_mkdir_with_parents(dir, 0700) || dt_init(G_N_ELEMENTS(args), args, FALSE, TRUE, NULL)) return 3;

  gchar *folder = g_path_get_dirname(source);
  dt_film_t film;
  dt_film_init(&film);
  const dt_filmid_t film_id = dt_film_new(&film, folder);
  dt_film_cleanup(&film);
  require(dt_is_valid_filmid(film_id), "film");
  const dt_imgid_t imgid = dt_image_import(film_id, source, TRUE, FALSE);
  require(dt_is_valid_imgid(imgid), "import");

  dt_mipmap_buffer_t mbuf;
  dt_mipmap_cache_get(&mbuf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  require(mbuf.buf != NULL, "the raw loads");
  dt_mipmap_cache_release(&mbuf);
  const dt_image_t *img = dt_image_cache_get(imgid, 'r');
  require(img != NULL, "image");
  dt_image_t meta = *img;
  dt_image_cache_read_release(img);
  printf("  %s %dx%d crop %d,%d,%d,%d (mod 6: %d,%d) visible %dx%d black %d white %u\n", meta.camera_makermodel,
         meta.width, meta.height, meta.crop_x, meta.crop_y, meta.crop_right, meta.crop_bottom, meta.crop_x % 6,
         meta.crop_y % 6, meta.p_width, meta.p_height, meta.raw_black_level_separate[0], meta.raw_white_point);
  printf("  edit: %d history items\n", count("SELECT COUNT(*) FROM main.history WHERE imgid = ?1", imgid));

  if(preset)
  {
    add_presets(imgid);
    presets_apply(imgid);
  }
  if(mono)
  {
    dt_image_t *w = dt_image_cache_get(imgid, 'w');
    w->flags |= DT_IMAGE_MONOCHROME_BAYER;
    dt_image_cache_write_release(w, DT_IMAGE_CACHE_RELAXED);
  }
  meta.crop_x += shift_x;
  meta.crop_y += shift_y;
  if(fail) meta.p_width -= 1;

  // the peak from here on, on top of what is resident now
  FILE *reset = g_fopen("/proc/self/clear_refs", "w");
  if(reset)
  {
    fputs("5", reset);
    fclose(reset);
  }
  const long before_kb = peak_kb();
  const gint64 start = g_get_monotonic_time();
  char *err = NULL;
  uint16_t *cfa = ai_denoise_cfa(&meta, strength, 0.0f, &err);
  const double seconds = (g_get_monotonic_time() - start) / 1e6;
  printf("  denoise %.1f s, resident before %ld kB, VmHWM %ld kB\n", seconds, before_kb, peak_kb());

  check(!count("SELECT COUNT(*) FROM main.images WHERE version >= 1000000", 0), "no copy of the raw is left");
  if(fail)
  {
    check(!cfa && err, "the call fails");
    dt_cleanup();
    return failures ? 1 : 0;
  }
  if(!cfa) printf("  %s\n", err ? err : "no message");
  require(cfa != NULL, "denoised");

  dt_mipmap_cache_get(&mbuf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  const uint16_t *const native = (const uint16_t *)mbuf.buf;
  const float white = meta.raw_white_point ? meta.raw_white_point : 65535.0f;
  size_t clipped = 0, clipped_moved = 0, margin = 0, margin_moved = 0, inside = 0, moved = 0;
  double diff[3] = { 0 }, abs_diff[3] = { 0 };
  size_t n[3] = { 0 };
  const int x0 = meta.crop_x - shift_x, y0 = meta.crop_y - shift_y;
  for(int row = 0; row < meta.height; row++)
    for(int col = 0; col < meta.width; col++)
    {
      const size_t at = (size_t)row * meta.width + col;
      const gboolean changed = cfa[at] != native[at];
      if(row < y0 || row >= y0 + meta.p_height || col < x0 || col >= x0 + meta.p_width)
      {
        margin++;
        margin_moved += changed;
        continue;
      }
      inside++;
      moved += changed;
      if(native[at] >= white)
      {
        clipped++;
        clipped_moved += changed;
        continue;
      }
      const int c = FCxtrans(row, col, NULL, meta.buf_dsc.xtrans);
      diff[c] += (double)cfa[at] - native[at];
      abs_diff[c] += abs((int)cfa[at] - (int)native[at]);
      n[c]++;
    }
  printf("  changed %zu of %zu inside the crop; margin %zu samples, clipped %zu\n", moved, inside, margin, clipped);
  printf("  mean of denoised-native R %.3f G %.3f B %.3f; mean |diff| R %.3f G %.3f B %.3f\n", diff[0] / n[0],
         diff[1] / n[1], diff[2] / n[2], abs_diff[0] / n[0], abs_diff[1] / n[1], abs_diff[2] / n[2]);
  if(!shift_x && !shift_y) check(!margin_moved, "margins keep their native samples");
  check(!clipped_moved, "clipped samples keep their native values");
  if(strength == 0.0f) check(!moved, "strength 0 is exactly the raw");
  else check(moved > inside / 4, "the samples are denoised");

  gchar *sha = g_compute_checksum_for_data(G_CHECKSUM_SHA256, (const guchar *)cfa,
                                           (size_t)meta.width * meta.height * sizeof(uint16_t));
  printf("  samples sha256 %s\n", sha);
  g_free(sha);

  meta.crop_x = x0;
  meta.crop_y = y0;
  uint8_t *exif = NULL;
  const int exif_len = dt_exif_read_blob(&exif, source, imgid, FALSE, meta.width, meta.height, TRUE);
  require(!dt_imageio_dng_write_cfa_bayer(out, cfa, meta.width, meta.height, &meta, NULL, 0, NULL), "write the DNG");
  require(rendered_metadata(out, exif, exif_len, TRUE, NULL, 0)
              && enhance_metadata(out, dt_image_orientation(&meta), &meta, source, exif, exif_len, FALSE),
          "DNG metadata");
  free(exif);
  g_free(cfa);
  dt_mipmap_cache_release(&mbuf);
  dt_cleanup();
  return failures ? 1 : 0;
}
