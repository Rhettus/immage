// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Writes a raw's sensor mosaic through dt_imageio_dng_write_cfa_bayer, as
// engine/enhance.c does, reopens the DNG and requires the same samples and the
// same values the renderer reads. Driven by verify/xtrans-dng.py.
//
//   immage-xtrans-dng-check DIR SOURCE OUT.dng [--crop X Y] [--write-only]
//                           [--orientation N] [--preview JPEG] [--no-enhance]
//                           [--cut X Y SIZE]
//
// --crop writes and expects other sensor margins than the source's, so the
// CFA phase is tested at offsets no camera here has. --orientation does the same
// for the flip bits, as if the camera had been held upright. --write-only stops after
// writing, for comparing the output of two builds. --cut writes only a square of the
// sensor, from multiples of 6 so the pattern keeps its phase: a small raw for
// tests that run a model.

#include "common/darktable.h"
#include "common/exif.h"
#include "common/image.h"
#include "common/image_cache.h"
#include "common/mipmap_cache.h"
extern "C" {
#include "common/film.h"
#include "imageio/imageio_dng.h"
}
#include "strip.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

static int failures = 0;

static void check(const bool ok, const char *what)
{
  printf("  %s %s\n", ok ? "ok  " : "FAIL", what);
  if(!ok) failures++;
}

static void require(const bool ok, const char *what)
{
  if(ok) return;
  printf("  FAIL %s\n", what);
  fflush(stdout);
  exit(1);
}

static dt_imgid_t import(const char *path)
{
  gchar *directory = g_path_get_dirname(path);
  dt_film_t film;
  dt_film_init(&film);
  const dt_filmid_t film_id = dt_film_new(&film, directory);
  dt_film_cleanup(&film);
  g_free(directory);
  require(dt_is_valid_filmid(film_id), "film");
  const dt_imgid_t imgid = dt_image_import(film_id, path, TRUE, FALSE);
  require(dt_is_valid_imgid(imgid), "import");
  return imgid;
}

// load the sensor data, then take the image as the loader left it
static void load(const dt_imgid_t imgid, dt_mipmap_buffer_t *mbuf, dt_image_t *out)
{
  dt_mipmap_cache_get(mbuf, imgid, DT_MIPMAP_FULL, DT_MIPMAP_BLOCKING, 'r');
  require(mbuf->buf, "the raw data loads (run with -d imageio for the reason)");
  const dt_image_t *img = dt_image_cache_get(imgid, 'r');
  require(img, "image");
  *out = *img;
  dt_image_cache_read_release(img);
}

static void describe(const char *label, const dt_image_t *m)
{
  printf("  %-6s %s | %s | %dx%d crop %d,%d,%d,%d visible %dx%d | black %d (%d %d %d %d) white %u\n", label,
         m->camera_makermodel, m->buf_dsc.filters == 9u ? "X-Trans" : "Bayer", m->width, m->height, m->crop_x,
         m->crop_y, m->crop_right, m->crop_bottom, m->p_width, m->p_height, m->raw_black_level,
         m->raw_black_level_separate[0], m->raw_black_level_separate[1], m->raw_black_level_separate[2],
         m->raw_black_level_separate[3], m->raw_white_point);
}

// metadata the DNG may carry differently: reported, not required
static void report(const dt_image_t *a, const dt_image_t *b)
{
#define ROW(name, format, x, y)                                                                              \
  do                                                                                                         \
  {                                                                                                          \
    char one[256], two[256];                                                                                 \
    snprintf(one, sizeof(one), format, x);                                                                   \
    snprintf(two, sizeof(two), format, y);                                                                   \
    printf("  meta %-22s %-7s source=%s dng=%s\n", name, strcmp(one, two) ? "DIFFERS" : "same", one, two);    \
  } while(0)
  ROW("nominal black level", "%d", a->raw_black_level, b->raw_black_level);
  ROW("orientation", "%d", (int)a->orientation, (int)b->orientation);
  ROW("iso", "%g", a->exif_iso, b->exif_iso);
  ROW("exposure", "%g", a->exif_exposure, b->exif_exposure);
  ROW("aperture", "%g", a->exif_aperture, b->exif_aperture);
  ROW("focal length", "%g", a->exif_focal_length, b->exif_focal_length);
  ROW("focus distance", "%g", a->exif_focus_distance, b->exif_focus_distance);
  ROW("crop factor", "%g", a->exif_crop, b->exif_crop);
  ROW("lens", "%s", a->exif_lens, b->exif_lens);
  ROW("exposure bias", "%g", a->exif_exposure_bias, b->exif_exposure_bias);
  ROW("highlight preservation", "%g", a->exif_highlight_preservation, b->exif_highlight_preservation);
  ROW("lens correction type", "%d", (int)a->exif_correction_type, (int)b->exif_correction_type);
  ROW("shading compensation", "%d", (int)a->exif_shading_compensation, (int)b->exif_shading_compensation);
  ROW("DNG baseline exposure", "%g", a->dng_baseline_exposure, b->dng_baseline_exposure);
  ROW("camera ratio", "%d", a->camera_ratio_d * 1000 + a->camera_ratio_n,
      b->camera_ratio_d * 1000 + b->camera_ratio_n);
  ROW("pixel aspect", "%g", a->pixel_aspect_ratio, b->pixel_aspect_ratio);
  ROW("usercrop", "%g", a->usercrop[0] + a->usercrop[1] + a->usercrop[2] + a->usercrop[3],
      b->usercrop[0] + b->usercrop[1] + b->usercrop[2] + b->usercrop[3]);
  ROW("datetime", "%" G_GINT64_FORMAT, (gint64)a->exif_datetime_taken, (gint64)b->exif_datetime_taken);
#undef ROW
  if(a->exif_correction_type == CORRECTION_TYPE_FUJI && b->exif_correction_type == CORRECTION_TYPE_FUJI)
  {
    const auto &x = a->exif_correction_data.fuji;
    const auto &y = b->exif_correction_data.fuji;
    float worst[4] = {};
    for(int i = 0; i < x.nc && i < y.nc; i++)
    {
      const float d[4] = { x.distortion[i] - y.distortion[i], x.ca_r[i] - y.ca_r[i], x.ca_b[i] - y.ca_b[i],
                           x.vignetting[i] - y.vignetting[i] };
      for(int c = 0; c < 4; c++) worst[c] = fmaxf(worst[c], fabsf(d[c]));
    }
    printf("  meta %-22s knots %d/%d cropf %g/%g, largest difference: distortion %g ca %g %g vignetting %g\n",
           "Fuji correction data", x.nc, y.nc, x.cropf, y.cropf, worst[0], worst[1], worst[2], worst[3]);
  }
}

static void compare(const dt_image_t *a, const uint16_t *pa, const dt_image_t *b, const uint16_t *pb)
{
  require(a->width == b->width && a->height == b->height, "same sensor size");
  check(b->buf_dsc.datatype == TYPE_UINT16 && b->buf_dsc.channels == 1, "a uint16 mosaic");
  size_t differ = 0;
  for(size_t k = 0; k < (size_t)a->width * a->height; k++) differ += pa[k] != pb[k];
  printf("       %zu of %zu samples differ\n", differ, (size_t)a->width * a->height);
  check(!differ, "every sample");
  check(a->buf_dsc.filters == b->buf_dsc.filters, "filters");
  if(a->buf_dsc.filters == 9u)
    check(!memcmp(a->buf_dsc.xtrans, b->buf_dsc.xtrans, sizeof(a->buf_dsc.xtrans)), "xtrans pattern");
  check(a->crop_x == b->crop_x && a->crop_y == b->crop_y && a->crop_right == b->crop_right
          && a->crop_bottom == b->crop_bottom && a->p_width == b->p_width && a->p_height == b->p_height,
        "crop");
  // rawprepare takes the per-site levels. the scalar is the camera's nominal
  // one, which a DNG cannot carry besides them: reported below
  check(!memcmp(a->raw_black_level_separate, b->raw_black_level_separate, sizeof(a->raw_black_level_separate)),
        "black levels");
  check(a->raw_white_point == b->raw_white_point, "white point");
  bool wb = true;
  for(int c = 0; c < 3; c++)
  {
    // only the ratios mean anything: AsShotNeutral is normalized
    const float one = a->wb_coeffs[c] / a->wb_coeffs[1], two = b->wb_coeffs[c] / b->wb_coeffs[1];
    wb = wb && std::fabs(one - two) <= 1e-5f * one;
  }
  printf("       wb %.9g %.9g | %.9g %.9g\n", a->wb_coeffs[0] / a->wb_coeffs[1], a->wb_coeffs[2] / a->wb_coeffs[1],
         b->wb_coeffs[0] / b->wb_coeffs[1], b->wb_coeffs[2] / b->wb_coeffs[1]);
  check(wb, "white balance");
  bool matrix = true;
  for(int k = 0; k < 3; k++)
    for(int i = 0; i < 3; i++)
      matrix = matrix && std::fabs(a->adobe_XYZ_to_CAM[k][i] - b->adobe_XYZ_to_CAM[k][i]) <= 1e-6f;
  check(matrix, "color matrix");
  check(!strcmp(a->camera_makermodel, b->camera_makermodel), "camera");
  check(a->orientation == b->orientation, "orientation");
}

int main(int argc, char **argv)
{
  if(argc < 4) return 2;
  const std::string dir = argv[1];
  const char *source = argv[2], *out = argv[3];
  int crop_x = -1, crop_y = -1, orientation = -1, cut_x = 0, cut_y = 0, cut = 0;
  bool write_only = false, enhance = true;
  const char *preview_path = nullptr;
  for(int i = 4; i < argc; i++)
  {
    if(!strcmp(argv[i], "--write-only")) write_only = true;
    else if(!strcmp(argv[i], "--no-enhance")) enhance = false;
    else if(!strcmp(argv[i], "--orientation") && i + 1 < argc) orientation = atoi(argv[++i]);
    else if(!strcmp(argv[i], "--preview") && i + 1 < argc) preview_path = argv[++i];
    else if(!strcmp(argv[i], "--cut") && i + 3 < argc)
    {
      cut_x = atoi(argv[++i]);
      cut_y = atoi(argv[++i]);
      cut = atoi(argv[++i]);
    }
    else if(!strcmp(argv[i], "--crop") && i + 2 < argc)
    {
      crop_x = atoi(argv[++i]);
      crop_y = atoi(argv[++i]);
    }
    else
      return 2;
  }
  const std::string config = dir + "/config", cache = dir + "/cache";
  char *args[] = { argv[0], (char *)"--library", (char *)":memory:", (char *)"--configdir",
                   (char *)config.c_str(), (char *)"--cachedir", (char *)cache.c_str(),
                   (char *)"--conf", (char *)"write_sidecar_files=never",
                   (char *)"--conf", (char *)"opencl=false" };
  if(g_mkdir_with_parents(dir.c_str(), 0700) || dt_init(11, args, FALSE, TRUE, nullptr)) return 3;

  dt_mipmap_buffer_t mbuf;
  dt_image_t meta;
  const dt_imgid_t imgid = import(source);
  load(imgid, &mbuf, &meta);
  require(meta.buf_dsc.datatype == TYPE_UINT16 && meta.buf_dsc.channels == 1 && meta.buf_dsc.filters,
          "the source is a uint16 mosaic");
  const uint16_t *samples = (const uint16_t *)mbuf.buf;
  std::vector<uint16_t> square;
  if(cut)
  {
    require(cut > 0 && cut_x >= 0 && cut_y >= 0 && !(cut_x % 6) && !(cut_y % 6) && cut_x + cut <= meta.width
              && cut_y + cut <= meta.height, "a cut inside the sensor, at multiples of 6");
    for(int y = 0; y < cut; y++)
    {
      const uint16_t *row = samples + (size_t)(cut_y + y) * meta.width + cut_x;
      square.insert(square.end(), row, row + cut);
    }
    samples = square.data();
    meta.width = meta.height = meta.p_width = meta.p_height = cut;
    meta.crop_x = meta.crop_y = meta.crop_right = meta.crop_bottom = 0;
  }
  if(crop_x >= 0)
  {
    // the same far edges, so the visible area only moves
    meta.p_width = meta.width - meta.crop_right - crop_x;
    meta.p_height = meta.height - meta.crop_bottom - crop_y;
    meta.crop_x = crop_x;
    meta.crop_y = crop_y;
  }
  if(orientation >= 0) meta.orientation = (dt_image_orientation_t)orientation;
  describe("source", &meta);

  gchar *jpeg = nullptr;
  gsize jpeg_len = 0;
  dt_imageio_dng_preview_t preview = {};
  if(preview_path)
  {
    require(g_file_get_contents(preview_path, &jpeg, &jpeg_len, nullptr), "preview JPEG");
    preview.data = (const uint8_t *)jpeg;
    preview.len = (int)jpeg_len;
    // only recorded in the preview IFD: any plausible size serves a byte compare
    preview.width = 1024;
    preview.height = 768;
  }
  uint8_t *exif = nullptr;
  const int exif_len = dt_exif_read_blob(&exif, source, imgid, FALSE, meta.width, meta.height, TRUE);
  require(exif && exif_len > 0, "source EXIF");
  require(!dt_imageio_dng_write_cfa_bayer(out, samples, meta.width, meta.height, &meta,
                                          nullptr, 0, preview_path ? &preview : nullptr),
          "write the DNG");
  if(enhance)
    require(rendered_metadata(out, exif, exif_len, TRUE, nullptr, 0)
              && enhance_metadata(out, dt_image_orientation(&meta), &meta, source, exif, exif_len, FALSE),
            "DNG metadata");
  free(exif);
  g_free(jpeg);

  if(!write_only)
  {
    dt_mipmap_buffer_t again;
    dt_image_t back;
    load(import(out), &again, &back);
    describe("dng", &back);
    compare(&meta, samples, &back, (const uint16_t *)again.buf);
    report(&meta, &back);
    dt_mipmap_cache_release(&again);
  }
  dt_mipmap_cache_release(&mbuf);
  dt_cleanup();
  return failures ? 1 : 0;
}
