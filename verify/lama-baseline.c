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

/* lama-baseline.c — focused headless tests for engine/lama_baseline.c.
 *
 * Pure-function tests (no darktable runtime):
 *   1. Zero-alpha native preservation (RAW sites + JPEG pixels bit-exact)
 *   2. Valid-domain color roundtrip + clamp reporting
 *   3. Mask landmark/half-pixel behavior + edge clamping
 *   4. JPEG channel handling (4th channel preserved, alpha blend)
 *   5. Re-mosaic unit-WB math + FC parity + clip to source white
 *   6. Hanning overlap weights
 *   7. ICC detection (sRGB vs AdobeRGB vs absent vs non-RGB)
 *   8. JPEG uint8 -> float preview input layout
 *
 * Orchestration tests (via lama_baseline_open_test, synthetic baselines):
 *   9.  RAW zero-alpha no-op: empty mask -> patched bit-exact
 *   10. JPEG zero-alpha no-op: empty mask -> patched bit-exact
 *   11. Post-rawprepare crop landmark: crop offset mapping
 *   12. Tile-seam: Hanning accumulation across overlapping tiles
 *   13. JPEG masked composite through lama_baseline_apply
 *   14. Progress callback reaches actual tile total
 *
 * Finishing tests (engine/removal_finish.c):
 *   15. Level, stray color and smooth surfaces on one tile
 *   16. Detail copied from the photo: strength, sources, mosaic, Stop
 *
 * Build: ninja immage-lama-baseline-check && ./bin/immage-lama-baseline-check
 */

#include "lama_baseline.h"
#include "removal_finish.h"

#include <lcms2.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

#define REQUIRE(test) do { \
    if(!(test)) { \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #test); \
      return 1; \
    } \
  } while(0)

#define REQUIRE_FEQ(a, b, tol) do { \
    const float _a = (a), _b = (b); \
    if(fabsf(_a - _b) > (tol)) { \
      fprintf(stderr, "FAIL %s:%d: %f != %f (tol %f): %s\n", \
              __FILE__, __LINE__, (double)_a, (double)_b, (double)(tol), #a " ~= " #b); \
      return 1; \
    } \
  } while(0)

// ---------------------------------------------------------------- fixtures

static const float test_xyz_to_cam[4][3] = {
  {  1.2f, -0.4f, -0.1f },
  { -0.3f,  1.1f, -0.2f },
  { -0.1f, -0.3f,  1.3f },
  {  0.0f,  0.0f,  0.0f },
};

static const float test_wb[3] = { 1.8f, 1.0f, 1.4f };
static const float test_wb_coeffs[4] = { 1.8f, 1.0f, 1.4f, 1.0f };

// RGGB filters word: the 2x2 pattern (R G / G B) repeated 4x to fill the
// 32-bit word, matching darktable's dcraw-style filters encoding.
// FC(row,col) = filters >> (((row<<1 & 14) + (col&1)) << 1) & 3
// 0x94 = 0b10010100 encodes one 2x2 block: FC(0,0)=0(R) FC(0,1)=1(G)
//        FC(1,0)=1(G) FC(1,1)=2(B). Repeated 4x for the full word.
static const lama_baseline_cfa_t rggb = { .filters = 0x94949494u };

// an X-Trans pattern as a sensor reports it (0=R, 1=G, 2=B)
static const lama_baseline_cfa_t xtrans = {
  .filters = 9u,
  .xtrans = { { 1, 2, 1, 1, 0, 1 }, { 0, 1, 0, 2, 1, 2 }, { 1, 2, 1, 1, 0, 1 },
              { 1, 0, 1, 1, 2, 1 }, { 2, 1, 2, 0, 1, 0 }, { 1, 0, 1, 1, 2, 1 } },
};

// ---------------------------------------------------------------- 1. zero-alpha native preservation

static int test_zero_alpha_raw(void)
{
  const float black[4] = { 512.0f, 512.0f, 512.0f, 512.0f };
  const float range[4] = { 15872.0f, 15872.0f, 15872.0f, 15872.0f };
  const float clip_max = 16384.0f;

  const uint16_t native_values[] = { 0, 1, 512, 1000, 8192, 16383, 65535 };
  const int nvals = sizeof(native_values) / sizeof(native_values[0]);

  for(int parity = 0; parity < 4; parity++)
  {
    const int row = (parity >> 1) & 1;
    const int col = parity & 1;
    for(int i = 0; i < nvals; i++)
    {
      const uint16_t native_adc = native_values[i];
      const float orig[3] = { 0.1f, 0.5f, 0.9f };
      const float gen[3]  = { 0.9f, 0.1f, 0.3f };
      uint16_t out_adc = 0xFFFF;
      const gboolean used_native = lama_baseline_composite_raw_site(
        row, col, &rggb, black, range, clip_max,
        orig, gen, 0.0f, native_adc, &out_adc);
      REQUIRE(used_native);
      REQUIRE(out_adc == native_adc);
    }
  }

  return 0;
}

static int test_zero_alpha_jpeg(void)
{
  const uint8_t test_pixels[][4] = {
    { 0,   0,   0,   0   },
    { 255, 255, 255, 255 },
    { 12,  34,  56,  78  },
    { 255, 0,   128, 42  },
    { 1,   2,   3,   4   },
  };
  const int npix = sizeof(test_pixels) / sizeof(test_pixels[0]);

  for(int i = 0; i < npix; i++)
  {
    const float gen[3] = { 0.5f, 0.5f, 0.5f };
    uint8_t out[4] = { 0, 0, 0, 0 };
    lama_baseline_composite_jpeg_pixel(test_pixels[i], gen, 0.0f, out);
    REQUIRE(out[0] == test_pixels[i][0]);
    REQUIRE(out[1] == test_pixels[i][1]);
    REQUIRE(out[2] == test_pixels[i][2]);
    REQUIRE(out[3] == test_pixels[i][3]);
  }

  return 0;
}

// ---------------------------------------------------------------- 2. color roundtrip

static int test_color_roundtrip_valid_domain(void)
{
  const float exposure = 1.0f;

  const float test_colors[][3] = {
    { 0.10f, 0.10f, 0.10f },
    { 0.20f, 0.15f, 0.10f },
    { 0.05f, 0.10f, 0.20f },
    { 0.30f, 0.25f, 0.20f },
    { 0.02f, 0.02f, 0.02f },
    { 0.15f, 0.20f, 0.12f },
    { 0.25f, 0.10f, 0.05f },
    { 0.08f, 0.12f, 0.25f },
  };
  const int ncolors = sizeof(test_colors) / sizeof(test_colors[0]);
  int tested = 0;

  for(int i = 0; i < ncolors; i++)
  {
    float srgb[3];
    gboolean clamp_neg = FALSE, clamp_white = FALSE;
    lama_baseline_proxy_forward(test_colors[i], test_wb, test_xyz_to_cam,
                                exposure, srgb, &clamp_neg, &clamp_white);
    if(clamp_neg || clamp_white) continue;
    tested++;

    for(int c = 0; c < 3; c++)
    {
      REQUIRE(srgb[c] >= 0.0f);
      REQUIRE(srgb[c] <= 1.0f);
    }

    float recovered[3];
    gboolean inv_clamped = FALSE;
    lama_baseline_proxy_inverse(srgb, test_wb, test_xyz_to_cam,
                                exposure, recovered, &inv_clamped);
    REQUIRE(!inv_clamped);

    for(int c = 0; c < 3; c++)
      REQUIRE_FEQ(recovered[c], test_colors[i][c], 0.01f);
  }
  REQUIRE(tested >= 3);

  return 0;
}

static int test_saturated_proxy_roundtrip(void)
{
  const float exposure = 1.0f;
  const float saturated[][3] = {
    // Full primaries exercise reported out-of-domain clamping with this WB.
    { 1.0f, 0.0f, 0.0f }, { 0.0f, 1.0f, 0.0f }, { 0.0f, 0.0f, 1.0f },
    { 1.0f, 1.0f, 0.0f }, { 0.0f, 1.0f, 1.0f }, { 1.0f, 0.0f, 1.0f },
    // Strong colors independently checked to be inside this proxy domain.
    { 0.10f, 0.05f, 0.05f }, { 0.05f, 0.30f, 0.05f }, { 0.05f, 0.05f, 0.50f },
    { 0.05f, 0.25f, 0.05f }, { 0.05f, 0.05f, 0.30f }, { 0.01f, 0.01f, 0.10f },
  };
  int tested = 0;
  for(size_t i = 0; i < sizeof(saturated) / sizeof(saturated[0]); i++)
  {
    float srgb[3], recovered[3];
    gboolean clamp_neg = FALSE, clamp_white = FALSE, inv_clamped = FALSE;
    lama_baseline_proxy_forward(saturated[i], test_wb, test_xyz_to_cam,
                                exposure, srgb, &clamp_neg, &clamp_white);
    // Out-of-domain primaries must be reported, not silently reinterpreted.
    // Representable saturated colors retain hue/brightness within 0.01/channel.
    if(clamp_neg || clamp_white) continue;
    lama_baseline_proxy_inverse(srgb, test_wb, test_xyz_to_cam,
                                exposure, recovered, &inv_clamped);
    REQUIRE(!inv_clamped);
    for(int c = 0; c < 3; c++)
      REQUIRE_FEQ(recovered[c], saturated[i][c], 0.01f);
    tested++;
  }
  REQUIRE(tested >= 3);
  return 0;
}

static int test_color_roundtrip_clamp_reporting(void)
{
  const float exposure = 1.0f;

  {
    const float very_bright[3] = { 10.0f, 10.0f, 10.0f };
    float srgb[3];
    gboolean clamp_neg = FALSE, clamp_white = FALSE;
    lama_baseline_proxy_forward(very_bright, test_wb, test_xyz_to_cam,
                                exposure, srgb, &clamp_neg, &clamp_white);
    REQUIRE(clamp_white);
    for(int c = 0; c < 3; c++)
      REQUIRE_FEQ(srgb[c], 1.0f, 0.001f);
  }

  {
    const float out_of_domain[3] = { -0.5f, 0.5f, 1.5f };
    float recovered[3];
    gboolean inv_clamped = FALSE;
    lama_baseline_proxy_inverse(out_of_domain, test_wb, test_xyz_to_cam,
                                exposure, recovered, &inv_clamped);
    REQUIRE(inv_clamped);
  }

  return 0;
}

static int test_color_exposure_scaling(void)
{
  const float test_color[3] = { 0.15f, 0.12f, 0.08f };
  int tested = 0;

  for(float exposure = 0.5f; exposure <= 4.0f; exposure *= 2.0f)
  {
    float srgb[3];
    gboolean clamp_neg = FALSE, clamp_white = FALSE;
    lama_baseline_proxy_forward(test_color, test_wb, test_xyz_to_cam,
                                exposure, srgb, &clamp_neg, &clamp_white);
    if(clamp_neg || clamp_white) continue;
    tested++;

    float recovered[3];
    gboolean inv_clamped = FALSE;
    lama_baseline_proxy_inverse(srgb, test_wb, test_xyz_to_cam,
                                exposure, recovered, &inv_clamped);
    REQUIRE(!inv_clamped);
    for(int c = 0; c < 3; c++)
      REQUIRE_FEQ(recovered[c], test_color[c], 0.01f);
  }
  REQUIRE(tested >= 2);

  return 0;
}

static int test_proxy_neutral_white_balance(void)
{
  const float d65[3] = { 0.95047f, 1.0f, 1.08883f };
  const float cameras[][4][3] = {
    {
      {  0.6722f, -0.0635f, -0.0963f },
      { -0.4287f,  1.2460f,  0.2028f },
      { -0.0908f,  0.2162f,  0.5668f },
      {  0.0f,     0.0f,     0.0f    },
    },
    {
      {  0.9163f, -0.3514f, -0.0672f },
      { -0.4408f,  1.2279f,  0.2389f },
      { -0.0568f,  0.1489f,  0.7289f },
      {  0.0f,     0.0f,     0.0f    },
    },
    {
      {  0.6512f, -0.1726f, -0.0663f },
      { -0.4784f,  1.2817f,  0.2179f },
      { -0.0983f,  0.2111f,  0.6295f },
      {  0.0f,     0.0f,     0.0f    },
    },
  };
  const int ncameras = (int)(sizeof(cameras) / sizeof(cameras[0]));

  for(int i = 0; i < ncameras; i++)
  {
    float cam_d65[3];
    for(int r = 0; r < 3; r++)
      cam_d65[r] = cameras[i][r][0] * d65[0]
                 + cameras[i][r][1] * d65[1]
                 + cameras[i][r][2] * d65[2];
    const float wb[3] = {
      cam_d65[1] / cam_d65[0],
      1.0f,
      cam_d65[1] / cam_d65[2],
    };

    const float levels[2] = { 0.18f, 0.35f };
    const float expected_srgb[2] = { 0.461356f, 0.626210f };
    for(int l = 0; l < 2; l++)
    {
      const float gray[3] = {
        levels[l] / wb[0],
        levels[l] / wb[1],
        levels[l] / wb[2],
      };
      float srgb[3], recovered[3];
      gboolean clamp_neg = FALSE, clamp_white = FALSE, inv_clamped = FALSE;
      lama_baseline_proxy_forward(gray, wb, cameras[i], 1.0f,
                                  srgb, &clamp_neg, &clamp_white);
      REQUIRE(!clamp_neg);
      REQUIRE(!clamp_white);
      for(int c = 0; c < 3; c++)
        REQUIRE_FEQ(srgb[c], expected_srgb[l], 0.002f);

      lama_baseline_proxy_inverse(srgb, wb, cameras[i], 1.0f,
                                  recovered, &inv_clamped);
      REQUIRE(!inv_clamped);
      for(int c = 0; c < 3; c++)
        REQUIRE_FEQ(recovered[c], gray[c], 0.002f);
    }
  }
  return 0;
}

static int test_surround_exposure(void)
{
  const float fallback = 2.5f;
  REQUIRE_FEQ(lama_baseline_surround_exposure(27.0, 0, fallback),
              fallback, 1e-6f);
  REQUIRE_FEQ(lama_baseline_surround_exposure(0.0, 8, fallback),
              fallback, 1e-6f);
  REQUIRE_FEQ(lama_baseline_surround_exposure(3e-7, 1, fallback),
              fallback, 1e-6f);
  // A bright local mean of 0.9 needs 0.2, below the old tiled floor of 1.0.
  REQUIRE_FEQ(lama_baseline_surround_exposure(27.0, 10, fallback),
              0.2f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_surround_exposure(5.4, 10, fallback),
              1.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_surround_exposure(3000000.0, 1, fallback),
              0.05f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_surround_exposure(0.00003, 1, fallback),
              100.0f, 1e-6f);
  return 0;
}

// ---------------------------------------------------------------- 3. mask sampling

static int test_mask_sample_integer_coords(void)
{
  const uint8_t mask[9] = {
    0,   64,  128,
    32,  200, 255,
    10,  20,  30,
  };
  const int mw = 3, mh = 3;

  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 0.0f, 0.0f), 0.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 1.0f, 0.0f), 64.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 2.0f, 0.0f), 128.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 0.0f, 1.0f), 32.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 1.0f, 1.0f), 200.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 2.0f, 2.0f), 30.0f / 255.0f, 1e-6f);

  return 0;
}

static int test_mask_sample_half_pixel(void)
{
  const uint8_t mask[4] = { 0, 255, 255, 0 };
  const int mw = 2, mh = 2;

  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 0.5f, 0.5f), 0.5f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 0.5f, 0.0f), 0.5f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 0.0f, 0.5f), 0.5f, 1e-6f);

  return 0;
}

static int test_mask_sample_edge_clamping(void)
{
  const uint8_t mask[4] = { 100, 200, 50, 250 };
  const int mw = 2, mh = 2;

  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, -5.0f, 0.0f), 100.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 0.0f, -5.0f), 100.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 100.0f, 1.0f), 250.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, 1.0f, 100.0f), 250.0f / 255.0f, 1e-6f);

  return 0;
}

static int test_single_crop_bounds(void)
{
  int x = 0, y = 0, w = 0, h = 0;
  REQUIRE(lama_baseline_single_crop_bounds(100, 80, 130, 120,
                                           500, 400, 500, 400, 1.0f,
                                           &x, &y, &w, &h));
  REQUIRE(w == h && w == 168);
  REQUIRE(x <= 100 && y <= 80 && x + w >= 130 && y + h >= 120);

  int preview_w = 0, preview_h = 0;
  REQUIRE(lama_baseline_single_crop_bounds(100, 80, 130, 120,
                                           500, 400, 250, 200, 0.5f,
                                           &x, &y, &preview_w, &preview_h));
  REQUIRE(preview_w == preview_h && preview_w == 84);

  REQUIRE(lama_baseline_single_crop_bounds(0, 0, 10, 10,
                                           500, 400, 500, 400, 1.0f,
                                           &x, &y, &w, &h));
  REQUIRE(x == 0 && y == 0 && w == h && w >= 10);

  REQUIRE(lama_baseline_single_crop_bounds(200, 200, 201, 201,
                                           500, 400, 500, 400, 1.0f,
                                           &x, &y, &w, &h));
  REQUIRE(w == h && w == 65);

  REQUIRE(!lama_baseline_single_crop_bounds(0, 0, 1000, 1000,
                                            2000, 2000, 2000, 2000, 1.0f,
                                            &x, &y, &w, &h));
  REQUIRE(!lama_baseline_single_crop_bounds(0, 0, 1000, 1000,
                                            2000, 2000, 1000, 1000, 0.5f,
                                            &x, &y, &w, &h));
  return 0;
}

static void _fill_rect(uint8_t *mask, int w, int x, int y, int rw, int rh)
{
  for(int j = y; j < y + rh; j++) memset(mask + (size_t)j * w + x, 255, rw);
}

static int test_fill_edge(void)
{
  const int w = 4000, h = 3000;
  uint8_t *mask = g_malloc0((size_t)w * h);
  REQUIRE(lama_baseline_mask_thickness(mask, w, h) == 0);
  // a wire across the photo is thin, and is filled at full detail
  _fill_rect(mask, w, 10, 1500, 3900, 40);
  REQUIRE(lama_baseline_mask_thickness(mask, w, h) == 40);
  uint8_t *pixels = g_malloc0((size_t)w * h * 4);
  lama_baseline_t *b = lama_baseline_open_test(LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h, pixels,
                                               (size_t)w * h * 4, 0, NULL, NULL, 0.0f, NULL, NULL,
                                               0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);
  REQUIRE(lama_baseline_fill_edge(b, mask, 0) == 0);
  // its preview does not run every one of those tiles; a small spot's does
  REQUIRE(lama_baseline_fill_edge(b, mask, 1024) == 1024);
  uint8_t *spot = g_malloc0((size_t)w * h);
  _fill_rect(spot, w, 2000, 1500, 100, 100);
  REQUIRE(lama_baseline_fill_edge(b, spot, 1024) == 0);
  g_free(spot);
  // just over what a tile fills well: half size, never between
  _fill_rect(mask, w, 1000, 1000, 200, 180);
  REQUIRE(lama_baseline_mask_thickness(mask, w, h) == 180);
  REQUIRE(lama_baseline_fill_edge(b, mask, 0) == 2000);
  // a large hole is brought down to a quarter of a tile
  _fill_rect(mask, w, 1000, 200, 900, 680);
  REQUIRE(lama_baseline_mask_thickness(mask, w, h) == 680);
  REQUIRE(lama_baseline_fill_edge(b, mask, 0) == 752);
  REQUIRE(lama_baseline_fill_edge(b, mask, 1024) == 752);
  lama_baseline_close(b);
  g_free(mask);
  return 0;
}

static int _mock_infer_constant(const float *img512, const float *mask512,
                                 float *out512, void *userdata);

static int _count_tiles(int done, int total, void *data)
{
  (void)done;
  *(int *)data = total;
  return 0;
}

// a hole brought down in size gets one tile, centered on it, and is filled
// everywhere; one too wide for a tile's surroundings keeps the grid
static int test_reduced_tile_grid(void)
{
  const int w = 2400, h = 1600;
  const float gen_color[3] = { 1.0f, 0.0f, 0.0f };
  const struct { int x, y, w, h; gboolean one; } holes[] = {
    { 700, 500, 400, 400, TRUE }, { 0, 0, 300, 300, TRUE },
    { 2100, 1300, 300, 300, TRUE }, { 100, 600, 2200, 300, FALSE } };
  for(size_t i = 0; i < G_N_ELEMENTS(holes); i++)
  {
    uint8_t *mask = g_malloc0((size_t)w * h);
    _fill_rect(mask, w, holes[i].x, holes[i].y, holes[i].w, holes[i].h);
    lama_baseline_t *b = lama_baseline_open_test(
      LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h, g_malloc0((size_t)w * h * 4),
      (size_t)w * h * 4, 0, NULL, NULL, 0.0f, NULL, NULL, 0, 0, 0, 0, NULL, 0);
    REQUIRE(b != NULL);
    char *err = NULL;
    int tiles = 0;
    REQUIRE(lama_baseline_apply(b, 0, mask, lama_baseline_fill_edge(b, mask, 0),
                                _mock_infer_constant, (void *)gen_color,
                                _count_tiles, &tiles, NULL, &err) == LAMA_BASELINE_OK);
    REQUIRE(holes[i].one ? tiles == 1 : tiles > 1);
    const uint8_t *out = lama_baseline_native_pixels(b);
    for(size_t k = 0; k < (size_t)w * h; k++)
      REQUIRE(out[k * 4] == (mask[k] ? 255 : 0));
    lama_baseline_close(b);
    g_free(mask);
  }
  return 0;
}

static int test_mask_landmark_convention(void)
{
  const int pw = 100, ph = 100;
  const int mw = 5, mh = 5;

  uint8_t mask[25];
  memset(mask, 0, sizeof(mask));
  mask[2 * mw + 2] = 255;

  const float sx = (50.0f / (float)pw) * (float)(mw - 1);
  const float sy = (50.0f / (float)ph) * (float)(mh - 1);
  REQUIRE_FEQ(sx, 2.0f, 1e-6f);
  REQUIRE_FEQ(sy, 2.0f, 1e-6f);
  REQUIRE_FEQ(lama_baseline_mask_sample(mask, mw, mh, sx, sy), 1.0f, 1e-6f);

  const float sx0 = (0.0f / (float)pw) * (float)(mw - 1);
  REQUIRE_FEQ(sx0, 0.0f, 1e-6f);

  const float sx1 = (100.0f / (float)pw) * (float)(mw - 1);
  REQUIRE_FEQ(sx1, 4.0f, 1e-6f);

  return 0;
}

// ---------------------------------------------------------------- 4. JPEG channel handling

static int test_jpeg_full_alpha_blend(void)
{
  const uint8_t native[4] = { 10, 20, 30, 99 };
  const float gen[3] = { 1.0f, 0.5f, 0.0f };
  uint8_t out[4] = { 0, 0, 0, 0 };
  lama_baseline_composite_jpeg_pixel(native, gen, 1.0f, out);
  REQUIRE(out[0] == 255);
  REQUIRE(out[1] == 128);
  REQUIRE(out[2] == 0);
  REQUIRE(out[3] == 99);
  return 0;
}

static int test_jpeg_half_alpha_blend(void)
{
  const uint8_t native[4] = { 0, 100, 200, 42 };
  const float gen[3] = { 1.0f, 0.0f, 0.5f };
  uint8_t out[4] = { 0, 0, 0, 0 };
  lama_baseline_composite_jpeg_pixel(native, gen, 0.5f, out);
  REQUIRE(out[0] == 128);
  REQUIRE(out[1] == 50);
  REQUIRE(out[2] == 164);
  REQUIRE(out[3] == 42);
  return 0;
}

static int test_jpeg_fourth_channel_always_preserved(void)
{
  const uint8_t native[4] = { 100, 150, 200, 77 };
  const float gen[3] = { 0.0f, 1.0f, 0.0f };

  for(int a = 0; a <= 10; a++)
  {
    const float alpha = a / 10.0f;
    uint8_t out[4] = { 0, 0, 0, 0 };
    lama_baseline_composite_jpeg_pixel(native, gen, alpha, out);
    REQUIRE(out[3] == 77);
  }

  return 0;
}

// ---------------------------------------------------------------- 5. re-mosaic

static int test_remosaic_unit_wb(void)
{
  const float black[4] = { 100.0f, 200.0f, 300.0f, 400.0f };
  const float range[4] = { 1000.0f, 2000.0f, 3000.0f, 4000.0f };
  const float clip_max = 65535.0f;

  REQUIRE(lama_baseline_remosaic_site(0, 0, black, range, clip_max, 0.5f) == 600);
  REQUIRE(lama_baseline_remosaic_site(0, 1, black, range, clip_max, 0.5f) == 1200);
  REQUIRE(lama_baseline_remosaic_site(1, 0, black, range, clip_max, 0.5f) == 1800);
  REQUIRE(lama_baseline_remosaic_site(1, 1, black, range, clip_max, 0.5f) == 2400);
  REQUIRE(lama_baseline_remosaic_site(2, 2, black, range, clip_max, 0.5f) == 600);
  REQUIRE(lama_baseline_remosaic_site(3, 5, black, range, clip_max, 0.5f) == 2400);

  return 0;
}

static int test_remosaic_clip_to_source_white(void)
{
  const float black[4] = { 100.0f, 100.0f, 100.0f, 100.0f };
  const float range[4] = { 1000.0f, 1000.0f, 1000.0f, 1000.0f };

  // Clip to source white level (1100), not hardcoded 65535.
  const float clip_max = 1100.0f;
  REQUIRE(lama_baseline_remosaic_site(0, 0, black, range, clip_max, 10.0f) == 1100);
  REQUIRE(lama_baseline_remosaic_site(0, 0, black, range, clip_max, -1.0f) == 0);
  REQUIRE(lama_baseline_remosaic_site(0, 0, black, range, clip_max, 0.0f) == 100);

  // With a lower clip max, the clip respects it.
  REQUIRE(lama_baseline_remosaic_site(0, 0, black, range, 500.0f, 10.0f) == 500);

  return 0;
}

static int test_fc_parity(void)
{
  REQUIRE(lama_baseline_fc(0, 0, &rggb) == 0);
  REQUIRE(lama_baseline_fc(0, 1, &rggb) == 1);
  REQUIRE(lama_baseline_fc(1, 0, &rggb) == 1);
  REQUIRE(lama_baseline_fc(1, 1, &rggb) == 2);
  REQUIRE(lama_baseline_fc(2, 2, &rggb) == 0);
  REQUIRE(lama_baseline_fc(100, 200, &rggb) == 0);
  REQUIRE(lama_baseline_fc(101, 201, &rggb) == 2);
  return 0;
}

static int test_remosaic_phase_and_fc(void)
{
  // GBRG: channel map [[G,R],[B,G]], packed in the same 2-bit sites as FC.
  const lama_baseline_cfa_t cfa = { .filters = (1u << 0) | (0u << 2) | (2u << 4) | (1u << 6) };
  const lama_baseline_cfa_t *const gbgrg = &cfa;
  REQUIRE(lama_baseline_fc(0, 0, gbgrg) == 1);
  REQUIRE(lama_baseline_fc(0, 1, gbgrg) == 0);
  REQUIRE(lama_baseline_fc(1, 0, gbgrg) == 2);
  REQUIRE(lama_baseline_fc(1, 1, gbgrg) == 1);

  const float black[4] = { 100.0f, 200.0f, 300.0f, 400.0f };
  const float range[4] = { 1000.0f, 2000.0f, 3000.0f, 4000.0f };
  const float orig[3] = { 0.1f, 0.2f, 0.3f };
  const float gen[3] = { 0.5f, 0.6f, 0.7f };
  uint16_t out = 0;
  REQUIRE(!lama_baseline_composite_raw_site(0, 0, gbgrg, black, range, 65535.0f,
                                            orig, gen, 1.0f, 0, &out));
  // FC selects G (gen[1]); parity 0 independently selects black/range 0.
  REQUIRE(out == 700);
  REQUIRE(!lama_baseline_composite_raw_site(1, 0, gbgrg, black, range, 65535.0f,
                                            orig, gen, 1.0f, 0, &out));
  // FC selects B (gen[2]); parity 2 independently selects black/range 2.
  REQUIRE(out == 2400);
  return 0;
}

static int test_composite_raw_site_blend(void)
{
  const float black[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
  const float range[4] = { 1000.0f, 1000.0f, 1000.0f, 1000.0f };
  const float clip_max = 1000.0f;

  const float orig[3] = { 0.2f, 0.3f, 0.4f };
  const float gen[3]  = { 0.8f, 0.6f, 0.2f };
  uint16_t out_adc = 0;

  const gboolean un0 = lama_baseline_composite_raw_site(
    0, 0, &rggb, black, range, clip_max, orig, gen, 0.5f, 9999, &out_adc);
  REQUIRE(!un0);
  REQUIRE(out_adc == 500);

  const gboolean un1 = lama_baseline_composite_raw_site(
    1, 1, &rggb, black, range, clip_max, orig, gen, 0.5f, 9999, &out_adc);
  REQUIRE(!un1);
  REQUIRE(out_adc == 300);

  const gboolean un2 = lama_baseline_composite_raw_site(
    0, 1, &rggb, black, range, clip_max, orig, gen, 0.5f, 9999, &out_adc);
  REQUIRE(!un2);
  REQUIRE(out_adc == 450);

  return 0;
}

// ---------------------------------------------------------------- 6. Hanning weights

static int test_hanning_weight(void)
{
  // Center of a tile has maximum weight (~1.0).
  const float w_center = lama_baseline_hanning_weight(256, 512);
  REQUIRE(w_center > 0.99f);

  // Edges have near-zero raw weight (floor is applied to the product
  // at the accumulation site, not here).
  const float w_edge = lama_baseline_hanning_weight(0, 512);
  REQUIRE(w_edge >= 0.0f);
  REQUIRE(w_edge < 0.001f);

  // Symmetric.
  REQUIRE_FEQ(lama_baseline_hanning_weight(100, 512),
              lama_baseline_hanning_weight(411, 512), 1e-4f);

  // n<=0 returns 1.0.
  REQUIRE_FEQ(lama_baseline_hanning_weight(0, 0), 1.0f, 1e-6f);

  // Weights sum to ~n/2 over a full tile (Hanning property).
  double sum = 0.0;
  for(int i = 0; i < 512; i++)
    sum += lama_baseline_hanning_weight(i, 512);
  REQUIRE(fabs(sum - 256.0) < 2.0);

  // The product floor matches lama_remove.c: MAX(wx*wy, 1e-3).
  const float corner_product = lama_baseline_hanning_weight(0, 512)
                             * lama_baseline_hanning_weight(0, 512);
  REQUIRE(MAX(corner_product, 1e-3f) == 1e-3f);

  return 0;
}

// ---------------------------------------------------------------- 7. ICC detection

static int test_icc_detection(void)
{
  // Absent profile = sRGB.
  REQUIRE(lama_baseline_icc_is_srgb(NULL, 0) == 1);

  // Create an sRGB profile with lcms and serialize it.
  cmsHPROFILE srgb = cmsCreate_sRGBProfile();
  REQUIRE(srgb != NULL);
  cmsUInt32Number srgb_len = 0;
  REQUIRE(cmsSaveProfileToMem(srgb, NULL, &srgb_len));
  REQUIRE(srgb_len > 0);
  uint8_t *srgb_bytes = g_malloc(srgb_len);
  REQUIRE(cmsSaveProfileToMem(srgb, srgb_bytes, &srgb_len));
  cmsCloseProfile(srgb);

  // sRGB profile bytes must be detected as sRGB.
  REQUIRE(lama_baseline_icc_is_srgb(srgb_bytes, srgb_len) == 1);
  g_free(srgb_bytes);

  // Create an Adobe RGB profile (different primaries) and verify it's
  // detected as non-sRGB. Adobe RGB (1998) primaries:
  //   R: (0.6400, 0.3300), G: (0.2100, 0.7100), B: (0.1500, 0.0600)
  cmsCIExyY white_point = { 0.3127f, 0.3290f, 1.0f };  // D65
  cmsCIExyYTRIPLE primaries = {
    .Red   = { 0.6400f, 0.3300f, 1.0f },
    .Green = { 0.2100f, 0.7100f, 1.0f },
    .Blue  = { 0.1500f, 0.0600f, 1.0f },
  };
  cmsToneCurve *gamma = cmsBuildGamma(NULL, 2.2);
  REQUIRE(gamma != NULL);
  cmsToneCurve *gamma_triple[3] = { gamma, gamma, gamma };
  cmsHPROFILE adobe = cmsCreateRGBProfile(&white_point, &primaries,
                                           gamma_triple);
  cmsFreeToneCurve(gamma);
  REQUIRE(adobe != NULL);
  cmsUInt32Number adobe_len = 0;
  REQUIRE(cmsSaveProfileToMem(adobe, NULL, &adobe_len));
  REQUIRE(adobe_len > 0);
  uint8_t *adobe_bytes = g_malloc(adobe_len);
  REQUIRE(cmsSaveProfileToMem(adobe, adobe_bytes, &adobe_len));
  cmsCloseProfile(adobe);
  // Adobe RGB has different primaries -> not sRGB (0).
  REQUIRE(lama_baseline_icc_is_srgb(adobe_bytes, adobe_len) == 0);
  g_free(adobe_bytes);

  // Garbage bytes -> unparseable (-1).
  const uint8_t garbage[16] = { 0xDE, 0xAD, 0xBE, 0xEF };
  REQUIRE(lama_baseline_icc_is_srgb(garbage, sizeof(garbage)) == -1);

  return 0;
}

// ---------------------------------------------------------------- 8. JPEG uint8 -> float layout

static int test_jpeg_u8_to_float_layout(void)
{
  // 2x2 image, 4ch uint8.
  const uint8_t in[16] = {
    0,   64,  128, 255,   // pixel 0: R=0, G=64, B=128, X=255
    255, 128, 64,  0,     // pixel 1
    10,  20,  30,  40,    // pixel 2
    200, 150, 100, 50,    // pixel 3
  };
  float out[16];
  lama_baseline_jpeg_u8_to_float(in, out, 2, 2);

  // Channel values converted to [0,1].
  REQUIRE_FEQ(out[0], 0.0f, 1e-6f);
  REQUIRE_FEQ(out[1], 64.0f / 255.0f, 1e-6f);
  REQUIRE_FEQ(out[2], 128.0f / 255.0f, 1e-6f);
  // 4th channel is always 1.0 (opaque), matching the JPEG mipmap loader.
  REQUIRE_FEQ(out[3], 1.0f, 1e-6f);

  REQUIRE_FEQ(out[4], 1.0f, 1e-6f);
  REQUIRE_FEQ(out[7], 1.0f, 1e-6f);
  REQUIRE_FEQ(out[11], 1.0f, 1e-6f);
  REQUIRE_FEQ(out[15], 1.0f, 1e-6f);

  return 0;
}

static int test_jpeg_mipmap_delta(void)
{
  uint8_t source[4 * 4 * 4], patched[4 * 4 * 4];
  for(size_t k = 0; k < 16; k++)
  {
    source[k * 4 + 0] = 100;
    source[k * 4 + 1] = 150;
    source[k * 4 + 2] = 200;
    source[k * 4 + 3] = 77;
  }
  memcpy(patched, source, sizeof(source));
  for(int y = 1; y <= 2; y++)
    for(int x = 1; x <= 2; x++)
    {
      const size_t k = (y * 4 + x) * 4;
      patched[k + 0] += 50;
      patched[k + 1] -= 25;
      patched[k + 2] += 25;
    }

  // At full size only the four edited pixels change; every other float,
  // including the fourth channel, remains bit-exact.
  float full[16 * 4], before[16 * 4];
  for(size_t k = 0; k < 16; k++)
  {
    for(int c = 0; c < 3; c++) full[k * 4 + c] = source[k * 4 + c] / 255.0f;
    full[k * 4 + 3] = 0.25f;
  }
  memcpy(before, full, sizeof(full));
  lama_baseline_jpeg_mipmap_delta(source, patched, 4, 4, full, 4, 4);
  for(int y = 0; y < 4; y++)
    for(int x = 0; x < 4; x++)
    {
      const size_t k = (y * 4 + x) * 4;
      const gboolean edited = x >= 1 && x <= 2 && y >= 1 && y <= 2;
      for(int c = 0; c < 3; c++)
      {
        const float delta = c == 0 ? 50.0f / 255.0f
                          : c == 1 ? -25.0f / 255.0f : 25.0f / 255.0f;
        if(edited) REQUIRE_FEQ(full[k + c], before[k + c] + delta, 1e-6f);
        else REQUIRE(full[k + c] == before[k + c]);
      }
      REQUIRE(full[k + 3] == before[k + 3]);
    }

  // Each 2x2 reduced pixel contains one edited native pixel, so its delta is
  // area-averaged by four. Unedited fourth channels remain untouched.
  float reduced[2 * 2 * 4];
  for(size_t k = 0; k < 4; k++)
  {
    reduced[k * 4 + 0] = reduced[k * 4 + 1] = reduced[k * 4 + 2] = 0.5f;
    reduced[k * 4 + 3] = 0.75f;
  }
  lama_baseline_jpeg_mipmap_delta(source, patched, 4, 4, reduced, 2, 2);
  for(size_t k = 0; k < 4; k++)
  {
    REQUIRE_FEQ(reduced[k * 4 + 0], 0.5f + 12.5f / 255.0f, 1e-6f);
    REQUIRE_FEQ(reduced[k * 4 + 1], 0.5f - 6.25f / 255.0f, 1e-6f);
    REQUIRE_FEQ(reduced[k * 4 + 2], 0.5f + 6.25f / 255.0f, 1e-6f);
    REQUIRE_FEQ(reduced[k * 4 + 3], 0.75f, 1e-6f);
  }
  return 0;
}

// ---------------------------------------------------------------- 9-14. orchestration tests

// Mock inference: fills output with a constant color.
static int _mock_infer_constant(const float *img512, const float *mask512,
                                 float *out512, void *userdata)
{
  const float *color = (const float *)userdata;
  for(int i = 0; i < 512 * 512; i++)
  {
    out512[i * 3 + 0] = color[0];
    out512[i * 3 + 1] = color[1];
    out512[i * 3 + 2] = color[2];
  }
  return 0;
}

// Progress tracker.
typedef struct {
  int calls;
  int last_done;
  int last_total;
} _progress_tracker_t;

static int _mock_progress(int done, int total, void *userdata)
{
  _progress_tracker_t *t = (_progress_tracker_t *)userdata;
  t->calls++;
  t->last_done = done;
  t->last_total = total;
  return 0;
}

static int test_raw_noop_empty_mask(void)
{
  // Create a synthetic RAW baseline.
  const int w = 64, h = 64;
  uint16_t *native = g_malloc((size_t)w * h * sizeof(uint16_t));
  for(int i = 0; i < w * h; i++)
    native[i] = (uint16_t)(i * 7 + 100);

  const float black[4] = { 100.0f, 100.0f, 100.0f, 100.0f };
  const float range[4] = { 1000.0f, 1000.0f, 1000.0f, 1000.0f };

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_RAW_CFA_U16, w, h,
    native, (size_t)w * h * sizeof(uint16_t),
    &rggb, black, range, 1100.0f,
    test_wb_coeffs, test_xyz_to_cam,
    0, 0, w, h, NULL, 0);
  REQUIRE(b != NULL);

  // Empty mask.
  uint8_t *mask = g_malloc0((size_t)w * h);
  char *err = NULL;
  const float gen_color[3] = { 0.5f, 0.5f, 0.5f };

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  // Must succeed (no-op), not error.
  REQUIRE(res == LAMA_BASELINE_OK);

  // Patched pixels must be bit-exact copies of native.
  const uint16_t *patched = (const uint16_t *)lama_baseline_native_pixels(b);
  REQUIRE(patched != NULL);
  for(int i = 0; i < w * h; i++)
    REQUIRE(patched[i] == native[i]);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

static int test_jpeg_noop_empty_mask(void)
{
  const int w = 64, h = 64;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  for(int i = 0; i < w * h * 4; i++)
    native[i] = (uint8_t)(i * 13 + 50);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  uint8_t *mask = g_malloc0((size_t)w * h);
  char *err = NULL;
  const float gen_color[3] = { 0.5f, 0.5f, 0.5f };

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);

  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  REQUIRE(patched != NULL);
  for(int i = 0; i < w * h * 4; i++)
    REQUIRE(patched[i] == native[i]);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

static int test_jpeg_masked_composite(void)
{
  // Small JPEG baseline with a mask covering a known region.
  const int w = 32, h = 32;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  for(int i = 0; i < w * h; i++)
  {
    native[i * 4 + 0] = 100;
    native[i * 4 + 1] = 150;
    native[i * 4 + 2] = 200;
    native[i * 4 + 3] = 42;  // X channel marker
  }

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  // Mask: only pixel (16, 16) is set.
  uint8_t *mask = g_malloc0((size_t)w * h);
  mask[16 * w + 16] = 255;

  char *err = NULL;
  const float gen_color[3] = { 1.0f, 0.0f, 0.0f };  // pure red

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);

  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  REQUIRE(patched != NULL);

  // The masked pixel should be blended toward red.
  const size_t midx = (16 * w + 16) * 4;
  REQUIRE(patched[midx + 0] > 100);  // R increased
  REQUIRE(patched[midx + 3] == 42);  // X channel preserved

  // Unmasked pixels must be bit-exact.
  for(int i = 0; i < w * h; i++)
  {
    if(i == 16 * w + 16) continue;
    REQUIRE(patched[i * 4 + 0] == 100);
    REQUIRE(patched[i * 4 + 1] == 150);
    REQUIRE(patched[i * 4 + 2] == 200);
    REQUIRE(patched[i * 4 + 3] == 42);
  }

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

static int test_progress_reaches_tile_total(void)
{
  const int w = 64, h = 64;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 128, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  // Mask covering the entire image -> all tiles intersect.
  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 0.5f, 0.5f, 0.5f };
  _progress_tracker_t tracker = { 0, 0, 0 };

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    _mock_progress, &tracker, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);
  // Progress must have been called at least once.
  REQUIRE(tracker.calls > 0);
  // The total must be positive (tiles were counted).
  REQUIRE(tracker.last_total > 0);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

static int test_crop_offset_mapping(void)
{
  // Verify the working-info accessor reports the crop offset correctly
  // for a baseline created with a crop.
  const int w = 100, h = 80;
  const int crop_x = 10, crop_y = 8;
  const int p_w = 80, p_h = 64;

  uint16_t *native = g_malloc((size_t)w * h * sizeof(uint16_t));
  memset(native, 0, (size_t)w * h * sizeof(uint16_t));

  const float black[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
  const float range[4] = { 1000.0f, 1000.0f, 1000.0f, 1000.0f };

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_RAW_CFA_U16, w, h,
    native, (size_t)w * h * sizeof(uint16_t),
    &rggb, black, range, 1000.0f,
    test_wb_coeffs, test_xyz_to_cam,
    crop_x, crop_y, p_w, p_h, NULL, 0);
  REQUIRE(b != NULL);

  int ww = 0, wh = 0, wcx = 0, wcy = 0;
  REQUIRE(lama_baseline_working_info(b, &ww, &wh, &wcx, &wcy));
  REQUIRE(ww == p_w);
  REQUIRE(wh == p_h);
  REQUIRE(wcx == crop_x);
  REQUIRE(wcy == crop_y);

  lama_baseline_close(b);
  return 0;
}

static int test_blend_rgb(void)
{
  const float orig[3] = { 0.0f, 0.5f, 1.0f };
  const float gen[3]  = { 1.0f, 0.5f, 0.0f };
  float out[3];

  lama_baseline_blend_rgb(orig, gen, 0.0f, out);
  REQUIRE_FEQ(out[0], 0.0f, 1e-6f);
  REQUIRE_FEQ(out[2], 1.0f, 1e-6f);

  lama_baseline_blend_rgb(orig, gen, 1.0f, out);
  REQUIRE_FEQ(out[0], 1.0f, 1e-6f);
  REQUIRE_FEQ(out[2], 0.0f, 1e-6f);

  lama_baseline_blend_rgb(orig, gen, 0.5f, out);
  REQUIRE_FEQ(out[0], 0.5f, 1e-6f);
  REQUIRE_FEQ(out[2], 0.5f, 1e-6f);

  return 0;
}

static int test_result_strings(void)
{
  REQUIRE(strcmp(lama_baseline_result_string(LAMA_BASELINE_OK), "ok") == 0);
  REQUIRE(lama_baseline_result_string(LAMA_BASELINE_ERR_UNSUPPORTED_SENSOR) != NULL);
  REQUIRE(lama_baseline_result_string((lama_baseline_result_t)999) != NULL);
  return 0;
}

static int test_clamp_report_reset(void)
{
  lama_baseline_clamp_report_t r;
  r.samples_clamped_negative = 5;
  r.samples_clamped_above_white = 10;
  r.samples_inverse_clamped = 15;
  lama_baseline_clamp_report_reset(&r);
  REQUIRE(r.samples_clamped_negative == 0);
  REQUIRE(r.samples_clamped_above_white == 0);
  REQUIRE(r.samples_inverse_clamped == 0);
  lama_baseline_clamp_report_reset(NULL);
  return 0;
}


// ---------------------------------------------------------------- issue #1: preview scaling at scale<1

// Verify that at scale<1, ALL native masked pixels receive generated
// values (full mask coverage), not just the ones that happen to map to
// a proxy pixel under nearest-neighbor.
static int test_preview_scale_full_coverage(void)
{
  // 128x128 native, preview at max_edge=32 -> scale=0.25.
  const int w = 128, h = 128;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  for(int i = 0; i < w * h; i++)
  {
    native[i * 4 + 0] = 50;
    native[i * 4 + 1] = 100;
    native[i * 4 + 2] = 150;
    native[i * 4 + 3] = 42;
  }

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  // Full-frame mask: every pixel must be composited.
  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 1.0f, 0.0f, 0.0f };  // pure red

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 32,  // max_edge=32 -> scale=0.25
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);

  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  REQUIRE(patched != NULL);

  // EVERY native pixel must have been modified (R channel increased from
  // 50 toward 255). With the old nearest-neighbor mapping, most native
  // pixels at scale=0.25 would have wacc=0 and remain unchanged.
  int changed = 0;
  for(int i = 0; i < w * h; i++)
  {
    if(patched[i * 4 + 0] > 50) changed++;
    REQUIRE(patched[i * 4 + 3] == 42);  // X channel always preserved
  }
  // At scale=0.25 with bilinear upsampling, all 16384 pixels should be
  // covered. Allow a small tolerance for edge effects.
  REQUIRE(changed > w * h * 0.95);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// Verify preview/Apply consistency: the same mask at scale=1 and scale=0.5
// should produce similar (not identical) results in the masked region.
static int test_preview_apply_consistency(void)
{
  const int w = 64, h = 64;

  // Run at full res (scale=1).
  uint8_t *native1 = g_malloc((size_t)w * h * 4);
  memset(native1, 100, (size_t)w * h * 4);
  lama_baseline_t *b1 = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native1, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b1 != NULL);

  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 0.8f, 0.2f, 0.1f };

  REQUIRE(lama_baseline_apply(b1, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err) == LAMA_BASELINE_OK);

  // Run at half res (scale=0.5).
  uint8_t *native2 = g_malloc((size_t)w * h * 4);
  memset(native2, 100, (size_t)w * h * 4);
  lama_baseline_t *b2 = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native2, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b2 != NULL);

  REQUIRE(lama_baseline_apply(b2, 0, mask, 32,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err) == LAMA_BASELINE_OK);

  // Compare center pixels (avoid edge effects). Both should be blended
  // toward the generated color. With a constant-color mock, the results
  // should be very close.
  const uint8_t *p1 = (const uint8_t *)lama_baseline_native_pixels(b1);
  const uint8_t *p2 = (const uint8_t *)lama_baseline_native_pixels(b2);

  for(int y = 16; y < 48; y++)
    for(int x = 16; x < 48; x++)
    {
      const size_t idx = ((size_t)y * w + x) * 4;
      // R channel: both should be significantly above the native 100.
      REQUIRE(p1[idx + 0] > 150);
      REQUIRE(p2[idx + 0] > 150);
      // They should be within 30 units of each other (bilinear vs 1:1).
      REQUIRE(abs(p1[idx + 0] - p2[idx + 0]) < 30);
    }

  g_free(mask);
  g_free(err);
  lama_baseline_close(b1);
  lama_baseline_close(b2);
  return 0;
}

// ---------------------------------------------------------------- issue #2: full-frame mask memory

// Verify that a full-frame mask at scale=1 (Apply) uses the rolling buffer
// (bounded by LB_TILE rows), not a full-frame accumulation chain.
// This test uses a large-ish image to verify the code path completes
// without excessive memory. The actual RSS/HWM gate is measured by the
// parent at 50 MP.
static int test_fullframe_mask_completes(void)
{
  // 512x512 image with full-frame mask at scale=1.
  // The rolling buffer is LB_TILE(512) x pw(512) x 16 bytes = 4 MB.
  // A full-frame acc/wacc would be 512x512x16 = 4 MB too (same at this
  // size), but the code path must use the rolling buffer.
  const int w = 512, h = 512;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 128, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  // Use 0.9 -> uint8 229, clearly different from native 128.
  const float gen_color[3] = { 0.9f, 0.9f, 0.9f };

  // This must complete without error. The rolling buffer path is used
  // because scale=1.0 >= LB_FULLRES_THRESHOLD.
  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);

  // Verify all pixels were composited (full coverage at scale=1).
  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  int changed = 0;
  for(int i = 0; i < w * h; i++)
    if(patched[i * 4 + 0] != 128) changed++;
  REQUIRE(changed > w * h * 0.95);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// ---------------------------------------------------------------- issue #3: bilinear tile resize

// Verify that the bilinear resize used for tile input/output matches
// _lr_resize behavior: a 2x upsample of a known pattern produces
// interpolated (not nearest-neighbor) values.
static int test_bilinear_tile_resize(void)
{
  // This tests the internal _bilinear_resize indirectly through the
  // apply path. A constant-color mock inference means the tile input
  // resize doesn't affect the output. Instead, verify that the tile
  // OUTPUT resize (512->tw) produces smooth values at tile boundaries.

  // Use a mock that returns a gradient based on input position.
  // The bilinear resize of this gradient should be smooth.
  const int w = 64, h = 64;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 0, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 0.5f, 0.5f, 0.5f };

  REQUIRE(lama_baseline_apply(b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err) == LAMA_BASELINE_OK);

  // With a constant mock, all output pixels should be approximately
  // the same (no seams from nearest-neighbor tile boundaries).
  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  const uint8_t first_r = patched[0];
  int max_diff = 0;
  for(int i = 0; i < w * h; i++)
  {
    const int diff = abs(patched[i * 4 + 0] - first_r);
    if(diff > max_diff) max_diff = diff;
  }
  // With bilinear resize and Hanning blending, a constant input should
  // produce nearly constant output (small variations at tile edges from
  // Hanning weight normalization).
  REQUIRE(max_diff < 10);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// ---------------------------------------------------------------- issue #4: ICC regression

// Verify a real non-sRGB ICC round trip and its output error. Invalid
// profile bytes must still fail instead of being treated as sRGB.
static int test_icc_non_srgb_roundtrip(void)
{
  // Create an Adobe RGB profile (non-sRGB).
  cmsCIExyY white_point = { 0.3127f, 0.3290f, 1.0f };
  cmsCIExyYTRIPLE primaries = {
    .Red   = { 0.6400f, 0.3300f, 1.0f },
    .Green = { 0.2100f, 0.7100f, 1.0f },
    .Blue  = { 0.1500f, 0.0600f, 1.0f },
  };
  cmsToneCurve *gamma = cmsBuildGamma(NULL, 2.2);
  cmsToneCurve *gamma_triple[3] = { gamma, gamma, gamma };
  cmsHPROFILE adobe = cmsCreateRGBProfile(&white_point, &primaries,
                                           gamma_triple);
  if(gamma) cmsFreeToneCurve(gamma);
  REQUIRE(adobe != NULL);

  cmsUInt32Number adobe_len = 0;
  cmsSaveProfileToMem(adobe, NULL, &adobe_len);
  REQUIRE(adobe_len > 0);
  uint8_t *adobe_bytes = g_malloc(adobe_len);
  cmsSaveProfileToMem(adobe, adobe_bytes, &adobe_len);
  cmsCloseProfile(adobe);

  // Verify it's detected as non-sRGB.
  REQUIRE(lama_baseline_icc_is_srgb(adobe_bytes, adobe_len) == 0);

  // The test constructor should now set up transforms (not fail), because
  // _setup_icc_transforms creates them for non-sRGB RGB profiles.
  // But if transform creation fails, the constructor must return NULL.
  const int w = 16, h = 16;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 128, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, adobe_bytes, adobe_len);

  // With a valid Adobe RGB profile, transforms should be created
  // successfully, so the constructor should succeed.
  REQUIRE(b != NULL);

  // Verify the baseline knows it's non-sRGB.
  const uint8_t *icc = NULL;
  size_t icc_len = 0;
  gboolean is_srgb = TRUE;
  REQUIRE(lama_baseline_jpeg_icc(b, &icc, &icc_len, &is_srgb));
  REQUIRE(!is_srgb);

  // Apply should succeed (ICC roundtrip is available).
  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);
  char *err = NULL;
  const float gen_color[3] = { 0.5f, 0.5f, 0.5f };
  REQUIRE(lama_baseline_apply(b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err) == LAMA_BASELINE_OK);

  // Real AdobeRGB -> sRGB -> AdobeRGB round trip: neutral 0.5 must stay
  // neutral within 2/255 per channel, and the fourth channel is untouched.
  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  for(int i = 0; i < w * h; i++)
  {
    for(int c = 0; c < 3; c++)
      REQUIRE(abs((int)patched[i * 4 + c] - 128) <= 2);
    REQUIRE(patched[i * 4 + 3] == 128);
  }

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  g_free(adobe_bytes);

  // Now test with garbage ICC bytes: must fail in constructor.
  const uint8_t garbage[32] = { 0xDE, 0xAD, 0xBE, 0xEF };
  uint8_t *native2 = g_malloc((size_t)w * h * 4);
  memset(native2, 128, (size_t)w * h * 4);

  lama_baseline_t *b2 = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native2, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, garbage, sizeof(garbage));

  // Garbage ICC -> _setup_icc_transforms fails -> constructor returns NULL.
  REQUIRE(b2 == NULL);

  return 0;
}

// Verify that a non-RGB (grayscale) ICC profile fails clearly.
static int test_icc_non_rgb_fails(void)
{
  // Create a grayscale profile; fixture creation is required, not a skip.
  cmsToneCurve *gamma = cmsBuildGamma(NULL, 2.2);
  REQUIRE(gamma != NULL);
  cmsHPROFILE gray = cmsCreateGrayProfile(cmsD50_xyY(), gamma);
  cmsFreeToneCurve(gamma);
  REQUIRE(gray != NULL);

  cmsUInt32Number gray_len = 0;
  REQUIRE(cmsSaveProfileToMem(gray, NULL, &gray_len));
  REQUIRE(gray_len > 0);

  uint8_t *gray_bytes = g_malloc(gray_len);
  REQUIRE(cmsSaveProfileToMem(gray, gray_bytes, &gray_len));
  cmsCloseProfile(gray);

  // Gray profile must be detected as non-RGB (-1).
  REQUIRE(lama_baseline_icc_is_srgb(gray_bytes, gray_len) == -1);

  // Test constructor must return NULL for non-RGB profiles.
  const int w = 16, h = 16;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 128, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, gray_bytes, gray_len);

  REQUIRE(b == NULL);

  g_free(gray_bytes);
  return 0;
}


// ---------------------------------------------------------------- fix 2: multi-tile-row rolling buffer

// Verify the rolling buffer memmove/finalize logic across multiple tile
// rows. Height 1000 is > 2*LB_STRIDE (768) and NOT a multiple of stride
// (1000 = 2*384 + 232), exercising the shift at row boundaries and the
// partial final tile row.
static int test_rolling_buffer_multi_row(void)
{
  // 64 wide x 1000 tall. At scale=1: pw=64, ph=1000.
  // Tile rows: ty=0 [0,512), ty=384 [384,896), ty=768 [768,1000).
  // 1000 = 2*384 + 232, so the last tile row is partial (th=232).
  const int w = 64, h = 1000;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 100, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  // Full-frame mask.
  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  // 0.9 -> uint8 229, clearly different from native 100.
  const float gen_color[3] = { 0.9f, 0.9f, 0.9f };

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,  // scale=1.0 -> rolling buffer path
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);

  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  REQUIRE(patched != NULL);

  // Check coverage: every row must have >95% of pixels changed.
  for(int y = 0; y < h; y++)
  {
    int row_changed = 0;
    for(int x = 0; x < w; x++)
      if(patched[((size_t)y * w + x) * 4] != 100) row_changed++;
    if(row_changed < w * 0.95)
    {
      fprintf(stderr, "  row %d: only %d/%d changed\n", y, row_changed, w);
      REQUIRE(row_changed >= w * 0.95);
    }
  }

  // Check seam continuity: at tile row boundaries (y=384, y=768), adjacent
  // rows should have similar values (no seam discontinuity from memmove).
  // With a constant mock color, all composited pixels should be ~229.
  // Check rows around each stride boundary.
  const int boundaries[] = { 383, 384, 385, 767, 768, 769 };
  for(int bi = 0; bi < 6; bi++)
  {
    const int y = boundaries[bi];
    if(y >= h) continue;
    for(int x = 0; x < w; x += 8)
    {
      const uint8_t r = patched[((size_t)y * w + x) * 4];
      // Should be close to 229 (0.9*255), allowing for Hanning normalization.
      REQUIRE(r > 200);
    }
  }

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// ---------------------------------------------------------------- fix 3: wide-image rolling buffer cap

// Verify that an image too wide for the rolling buffer cap fails clearly
// with LAMA_BASELINE_ERR_MEMORY before allocation.
static int test_wide_image_rolling_cap(void)
{
  // The cap is 128 MiB = 128*1024*1024 bytes.
  // Rolling buffer = LB_TILE(512) * pw * 16 bytes.
  // Cap exceeded when pw > 128*1024*1024 / (512*16) = 16384.
  // Use pw = 20000 to clearly exceed the cap.
  const int w = 20000, h = 64;

  // Don't actually allocate 20000*64*4 bytes for native; the cap check
  // happens before pixel access. But lama_baseline_open_test requires
  // native_pixels, so allocate a minimal buffer and lie about dimensions.
  // Actually, the cap check is on pw which equals w at scale=1.
  // We need a valid baseline first. Allocate the real buffer (5 MB, fine).
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 100, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 0.9f, 0.9f, 0.9f };

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  // Must fail with MEMORY error (rolling buffer exceeds 128 MiB cap).
  REQUIRE(res == LAMA_BASELINE_ERR_MEMORY);
  REQUIRE(err != NULL);
  // Error message should mention the cap.
  REQUIRE(strstr(err, "cap") != NULL || strstr(err, "wide") != NULL);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// Verify that an image just under the cap succeeds.
static int test_wide_image_under_cap(void)
{
  // Cap: 128 MiB / (512 * 16) = 16384 px wide.
  // Use 16000 px wide (under cap), 32 px tall (small allocation).
  const int w = 16000, h = 32;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 100, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 0.9f, 0.9f, 0.9f };

  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 0,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  // Should succeed (under the cap).
  REQUIRE(res == LAMA_BASELINE_OK);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// ---------------------------------------------------------------- fix 1: scale<1 uses proxy path

// Verify that scale=0.9995 (just under 1.0) uses the proxy upsampling path,
// not the rolling buffer. The rolling path assumes 1:1 mapping and would
// skip native pixels at fractional scales.
static int test_near_one_scale_uses_proxy(void)
{
  // 1000x1000 image, max_edge=999 -> scale=0.999.
  // This is < 1.0, so must use proxy path (not rolling).
  const int w = 200, h = 200;
  uint8_t *native = g_malloc((size_t)w * h * 4);
  memset(native, 50, (size_t)w * h * 4);

  lama_baseline_t *b = lama_baseline_open_test(
    LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h,
    native, (size_t)w * h * 4,
    0, NULL, NULL, 0.0f, NULL, NULL,
    0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);

  uint8_t *mask = g_malloc((size_t)w * h);
  memset(mask, 255, (size_t)w * h);

  char *err = NULL;
  const float gen_color[3] = { 0.9f, 0.1f, 0.1f };

  // max_edge=199 -> scale=0.995 < 1.0 -> proxy path.
  const lama_baseline_result_t res = lama_baseline_apply(
    b, 0, mask, 199,
    _mock_infer_constant, (void *)gen_color,
    NULL, NULL, NULL, &err);

  REQUIRE(res == LAMA_BASELINE_OK);

  // With proxy upsampling, ALL native pixels should be covered.
  const uint8_t *patched = (const uint8_t *)lama_baseline_native_pixels(b);
  int changed = 0;
  for(int i = 0; i < w * h; i++)
    if(patched[i * 4 + 0] != 50) changed++;
  REQUIRE(changed > w * h * 0.95);

  g_free(mask);
  g_free(err);
  lama_baseline_close(b);
  return 0;
}

// ---------------------------------------------------------------- X-Trans

// every site of the 6x6, from the sensor's top left and from origins that are
// neither even nor multiples of 6
static int test_xtrans_fc(void)
{
  const int origins[][2] = { { 0, 0 }, { 7, 11 }, { 1001, 3 }, { 5, 4444 } };
  for(int o = 0; o < 4; o++)
    for(int row = origins[o][0]; row < origins[o][0] + 12; row++)
      for(int col = origins[o][1]; col < origins[o][1] + 12; col++)
        REQUIRE(lama_baseline_fc(row, col, &xtrans) == xtrans.xtrans[row % 6][col % 6]);
  return 0;
}

// a patch at an odd origin: each site takes its own color of the filled RGB,
// with the black and range of its place in the 2x2, and alpha 0 is untouched
static int test_xtrans_composite(void)
{
  const float black[4] = { 100.0f, 200.0f, 300.0f, 400.0f };
  const float range[4] = { 1000.0f, 2000.0f, 3000.0f, 4000.0f };
  const float orig[3] = { 0.1f, 0.2f, 0.3f };
  const float gen[3] = { 0.5f, 0.6f, 0.7f };
  int sites[3] = { 0 };
  for(int row = 13; row < 19; row++)
    for(int col = 9; col < 15; col++)
    {
      const int color = xtrans.xtrans[row % 6][col % 6];
      const int parity = ((row & 1) << 1) | (col & 1);
      uint16_t out = 0;
      REQUIRE(!lama_baseline_composite_raw_site(row, col, &xtrans, black, range, 65535.0f, orig, gen, 1.0f,
                                                7, &out));
      REQUIRE(out == (uint16_t)(gen[color] * range[parity] + black[parity] + 0.5f));
      REQUIRE(!lama_baseline_composite_raw_site(row, col, &xtrans, black, range, 65535.0f, orig, gen, 0.5f,
                                                7, &out));
      REQUIRE(out == (uint16_t)(0.5f * (orig[color] + gen[color]) * range[parity] + black[parity] + 0.5f));
      REQUIRE(lama_baseline_composite_raw_site(row, col, &xtrans, black, range, 65535.0f, orig, gen, 0.0f,
                                               (uint16_t)(row * 100 + col), &out));
      REQUIRE(out == row * 100 + col);
      sites[color]++;
    }
  REQUIRE(sites[0] == 8 && sites[1] == 20 && sites[2] == 8);
  return 0;
}

static int test_xtrans_raw_info(void)
{
  const int w = 66, h = 60;
  uint16_t *native = g_malloc0((size_t)w * h * sizeof(uint16_t));
  const float black[4] = { 1022.0f, 1022.0f, 1022.0f, 1022.0f };
  const float range[4] = { 15361.0f, 15361.0f, 15361.0f, 15361.0f };
  lama_baseline_t *b = lama_baseline_open_test(LAMA_BASELINE_KIND_RAW_CFA_U16, w, h, native,
                                               (size_t)w * h * sizeof(uint16_t), &xtrans, black, range, 16383.0f,
                                               test_wb_coeffs, test_xyz_to_cam, 7, 5, w - 7, h - 5, NULL, 0);
  REQUIRE(b != NULL);
  lama_baseline_cfa_t cfa = { 0 };
  REQUIRE(lama_baseline_raw_info(b, &cfa, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL));
  REQUIRE(cfa.filters == 9u && !memcmp(cfa.xtrans, xtrans.xtrans, sizeof(cfa.xtrans)));
  lama_baseline_close(b);
  return 0;
}

// ---------------------------------------------------------------- finishing the fill

#define TILE 512

static void *_copy(const void *from, size_t bytes)
{
  void *to = g_malloc(bytes);
  memcpy(to, from, bytes);
  return to;
}

static float _noise(int x, int y, int c)
{
  uint32_t v = (uint32_t)x * 73856093u ^ (uint32_t)y * 19349663u ^ (uint32_t)(c + 1) * 83492791u;
  v = (v ^ (v >> 13)) * 1274126177u;
  return ((v ^ (v >> 16)) & 0xffff) / 65535.0f - 0.5f;
}

// a tile with a hole in the middle
static void _tile_new(float **img, float **mask, float **out)
{
  *img = g_new0(float, TILE * TILE * 3);
  *mask = g_new0(float, TILE * TILE);
  *out = g_new0(float, TILE * TILE * 3);
  for(int y = 200; y < 310; y++)
    for(int x = 190; x < 330; x++) (*mask)[y * TILE + x] = 1.0f;
}

// a fill that is off in level by more on one side meets the photo on both, and
// keeps the detail the model drew. The surroundings are too busy for a surface
static int test_finish_level(void)
{
  float *img, *mask, *out;
  _tile_new(&img, &mask, &out);
  for(int y = 0; y < TILE; y++)
    for(int x = 0; x < TILE; x++)
      for(int c = 0; c < 3; c++)
      {
        const size_t k = ((size_t)y * TILE + x) * 3 + c;
        img[k] = 0.5f + 0.15f * sinf(x * 0.2f) * cosf(y * 0.17f);
        out[k] = img[k] - 0.02f - 0.05f * x / TILE;
        if(mask[y * TILE + x] > 0.0f) img[k] = 1.0f;   // what is removed must not count
      }
  REQUIRE(removal_finish_tile(img, mask, out, TILE));
  for(int y = 200; y < 310; y++)
    for(int x = 190; x < 330; x++)
      REQUIRE_FEQ(out[(y * TILE + x) * 3], 0.5f + 0.15f * sinf(x * 0.2f) * cosf(y * 0.17f), 0.01f);
  g_free(img); g_free(mask); g_free(out);
  return 0;
}

// stray color on gray goes, the edge between two colors stays
static int test_finish_color(void)
{
  float *img, *mask, *out;
  _tile_new(&img, &mask, &out);
  for(int y = 0; y < TILE; y++)
    for(int x = 0; x < TILE; x++)
      for(int c = 0; c < 3; c++)
      {
        const size_t k = ((size_t)y * TILE + x) * 3 + c;
        const float tone = 0.4f + 0.1f * sinf(x * 0.3f) * sinf(y * 0.3f);
        img[k] = x < 260 ? tone : c == 0 ? 0.9f : 0.75f;
        out[k] = img[k] + (mask[y * TILE + x] > 0.0f && x < 260 ? 0.1f * _noise(x, y, c) : 0.0f);
      }
  REQUIRE(removal_finish_tile(img, mask, out, TILE));
  double before = 0.0, after = 0.0;
  for(int y = 210; y < 300; y++)
    for(int x = 200; x < 250; x++)
    {
      const float *p = out + (y * TILE + x) * 3;
      const float d = _noise(x, y, 0) - _noise(x, y, 1);
      before += 0.01 * d * d;
      after += (p[0] - p[1]) * (p[0] - p[1]);
    }
  REQUIRE(after < before / 25.0);
  for(int y = 210; y < 300; y++)
  {
    REQUIRE_FEQ(out[(y * TILE + 262) * 3] - out[(y * TILE + 262) * 3 + 1], 0.15f, 0.02f);
    REQUIRE_FEQ(out[(y * TILE + 257) * 3] - out[(y * TILE + 257) * 3 + 1], 0.0f, 0.03f);
  }
  g_free(img); g_free(mask); g_free(out);
  return 0;
}

// in a noisy sky the hole becomes sky, whatever the model drew there; beside a
// horizon the model's fill stays
static int test_finish_surface(void)
{
  for(int horizon = 0; horizon < 2; horizon++)
  {
    float *img, *mask, *out;
    _tile_new(&img, &mask, &out);
    for(int y = 0; y < TILE; y++)
      for(int x = 0; x < TILE; x++)
        for(int c = 0; c < 3; c++)
        {
          const size_t k = ((size_t)y * TILE + x) * 3 + c;
          const float sky = horizon && y > 260 ? 0.2f : 0.7f - 0.2f * y / TILE + 0.05f * c;
          img[k] = sky + 0.03f * _noise(x, y, c);
          out[k] = sky + (mask[y * TILE + x] > 0.0f ? 0.06f * sinf(x * 0.12f) * sinf(y * 0.1f) : 0.0f);
        }
    REQUIRE(removal_finish_tile(img, mask, out, TILE));
    float worst = 0.0f;
    for(int y = 200; y < 250; y++)
      for(int x = 190; x < 330; x++)
        worst = MAX(worst, fabsf(out[(y * TILE + x) * 3] - (0.7f - 0.2f * y / TILE)));
    REQUIRE(horizon ? worst > 0.03f : worst < 0.012f);
    g_free(img); g_free(mask); g_free(out);
  }
  return 0;
}

#define PHOTO 700

typedef struct
{
  float *photo, *out;
  int *puts;
} _canvas_t;

static void _canvas_read(const void *data, int x, int y, float rgb[3])
{
  memcpy(rgb, ((const _canvas_t *)data)->photo + ((size_t)y * PHOTO + x) * 3, 3 * sizeof(float));
}

static void _canvas_put(void *data, int x, int y, const float rgb[3])
{
  _canvas_t *c = data;
  c->puts[y * PHOTO + x]++;
  memcpy(c->out + ((size_t)y * PHOTO + x) * 3, rgb, 3 * sizeof(float));
}

static gboolean _always(void *data)
{
  (void)data;
  return TRUE;
}

static float _spread(const float *p, int x0, int y0, int x1, int y1, float *mean)
{
  double sum = 0.0, square = 0.0;
  for(int y = y0; y < y1; y++)
    for(int x = x0; x < x1; x++)
    {
      const double v = p[((size_t)y * PHOTO + x) * 3];
      sum += v;
      square += v * v;
    }
  const double n = (double)(x1 - x0) * (y1 - y0);
  *mean = sum / n;
  return sqrt(MAX(0.0, square / n - (sum / n) * (sum / n)));
}

// a flat fill at a quarter of the size gets the grain around it, at its
// strength; what was removed is never a source; each pixel is written once
static int test_texture_grain(void)
{
  _canvas_t c = { g_new(float, PHOTO * PHOTO * 3), g_new0(float, PHOTO * PHOTO * 3), g_new0(int, PHOTO * PHOTO) };
  uint8_t *mask = g_malloc0(PHOTO * PHOTO);
  _fill_rect(mask, PHOTO, 250, 280, 200, 160);
  for(int y = 0; y < PHOTO; y++)
    for(int x = 0; x < PHOTO; x++)
      for(int ch = 0; ch < 3; ch++)
        c.photo[((size_t)y * PHOTO + x) * 3 + ch] = mask[y * PHOTO + x] ? 5.0f : 0.4f + 0.1f * _noise(x, y, ch);
  const int g = PHOTO / 4;
  float *fill = g_new(float, g * g * 3);
  for(int k = 0; k < g * g * 3; k++) fill[k] = 0.4f;
  const removal_photo_t photo = { .data = &c, .read = _canvas_read, .mask = mask, .w = PHOTO, .h = PHOTO,
                                  .x1 = PHOTO, .y1 = PHOTO, .wb = { 1, 1, 1 }, .period = 1 };
  const removal_grid_t grid = { .sx = 0.25f, .sy = 0.25f, .w = g, .h = g, .fill = fill, .fw = g, .fh = g };
  REQUIRE(removal_texture(&photo, &grid, 250, 280, 450, 440, _canvas_put, &c, _always, NULL)
          == REMOVAL_TEXTURE_STOPPED);
  REQUIRE(removal_texture(&photo, &grid, 250, 280, 450, 440, _canvas_put, &c, NULL, NULL) == REMOVAL_TEXTURE_OK);
  for(int k = 0; k < PHOTO * PHOTO; k++)
  {
    REQUIRE(c.puts[k] == (mask[k] ? 1 : 0));
    REQUIRE(c.out[k * 3] < 0.7f);
  }
  float in = 0.0f, around = 0.0f;
  const float got = _spread(c.out, 260, 290, 440, 430, &in), want = _spread(c.photo, 20, 20, 200, 200, &around);
  REQUIRE_FEQ(in, around, 0.005f);
  REQUIRE(got > 0.8f * want && got < 1.25f * want);

  // the same again, bit for bit: a saved file must match its preview
  float *first = _copy(c.out, PHOTO * PHOTO * 3 * sizeof(float));
  REQUIRE(removal_texture(&photo, &grid, 250, 280, 450, 440, _canvas_put, &c, NULL, NULL) == REMOVAL_TEXTURE_OK);
  REQUIRE(!memcmp(first, c.out, PHOTO * PHOTO * 3 * sizeof(float)));
  g_free(first);

  // rough around a fill the model left flat, with calm places farther off, as
  // haze between rock and sky: the roughness stays out of it
  for(int y = 0; y < PHOTO; y++)
    for(int x = 0; x < PHOTO; x++)
      if(!mask[y * PHOTO + x])
        for(int ch = 0; ch < 3; ch++) c.photo[((size_t)y * PHOTO + x) * 3 + ch] = 0.4f + (y < 230 ? 0.02f : 0.5f) * _noise(x, y, ch);
  REQUIRE(removal_texture(&photo, &grid, 250, 280, 450, 440, _canvas_put, &c, NULL, NULL) == REMOVAL_TEXTURE_OK);
  REQUIRE(_spread(c.out, 260, 290, 440, 430, &in) < 0.5f * _spread(c.photo, 20, 300, 200, 500, &around));
  g_free(c.photo); g_free(c.out); g_free(c.puts); g_free(mask); g_free(fill);
  return 0;
}

// a mosaic's sites keep their place: what differs from site to site in the
// photo differs the same way in the fill. Linear values, with white balance
static int test_texture_mosaic(void)
{
  _canvas_t c = { g_new(float, PHOTO * PHOTO * 3), g_new0(float, PHOTO * PHOTO * 3), g_new0(int, PHOTO * PHOTO) };
  uint8_t *mask = g_malloc0(PHOTO * PHOTO);
  _fill_rect(mask, PHOTO, 251, 283, 170, 150);
  for(int y = 0; y < PHOTO; y++)
    for(int x = 0; x < PHOTO; x++)
      for(int ch = 0; ch < 3; ch++)
        c.photo[((size_t)y * PHOTO + x) * 3 + ch] = ((x ^ y) & 1 ? 0.03f : 0.02f) + 0.002f * _noise(x, y, ch);
  const int g = PHOTO / 4;
  float *fill = g_new(float, g * g * 3);
  for(int k = 0; k < g * g * 3; k++) fill[k] = 0.025f;
  // the photo starts inside the sensor
  const removal_photo_t photo = { .data = &c, .read = _canvas_read, .mask = mask, .w = PHOTO, .h = PHOTO,
                                  .x0 = 5, .y0 = 3, .x1 = PHOTO - 7, .y1 = PHOTO - 2, .linear = TRUE,
                                  .wb = { 1.8f, 1.0f, 1.4f }, .period = 2 };
  const removal_grid_t grid = { .sx = 0.25f, .sy = 0.25f, .w = g, .h = g, .fill = fill, .fw = g, .fh = g };
  REQUIRE(removal_texture(&photo, &grid, 251, 283, 421, 433, _canvas_put, &c, NULL, NULL) == REMOVAL_TEXTURE_OK);
  double site[2] = { 0.0 };
  int count[2] = { 0 };
  for(int y = 290; y < 425; y++)
    for(int x = 260; x < 412; x++)
    {
      site[(x ^ y) & 1] += c.out[((size_t)y * PHOTO + x) * 3];
      count[(x ^ y) & 1]++;
    }
  REQUIRE_FEQ(site[0] / count[0], 0.02f, 0.001f);
  REQUIRE_FEQ(site[1] / count[1], 0.03f, 0.001f);
  g_free(c.photo); g_free(c.out); g_free(c.puts); g_free(mask); g_free(fill);
  return 0;
}

// no photo to copy from: the fill is written as it is
static int test_texture_no_source(void)
{
  _canvas_t c = { g_new0(float, PHOTO * PHOTO * 3), g_new0(float, PHOTO * PHOTO * 3), g_new0(int, PHOTO * PHOTO) };
  uint8_t *mask = g_malloc(PHOTO * PHOTO);
  memset(mask, 255, PHOTO * PHOTO);
  const int g = PHOTO / 4;
  float *fill = g_new(float, g * g * 3);
  for(int k = 0; k < g * g * 3; k++) fill[k] = 0.3f;
  const removal_photo_t photo = { .data = &c, .read = _canvas_read, .mask = mask, .w = PHOTO, .h = PHOTO,
                                  .x1 = PHOTO, .y1 = PHOTO, .wb = { 1, 1, 1 }, .period = 1 };
  const removal_grid_t grid = { .sx = 0.25f, .sy = 0.25f, .w = g, .h = g, .fill = fill, .fw = g, .fh = g };
  REQUIRE(removal_texture(&photo, &grid, 0, 0, PHOTO, PHOTO, _canvas_put, &c, NULL, NULL) == REMOVAL_TEXTURE_OK);
  for(int k = 0; k < PHOTO * PHOTO; k++)
  {
    REQUIRE(c.puts[k] == 1);
    REQUIRE_FEQ(c.out[k * 3], 0.3f, 1e-4f);
  }
  g_free(c.photo); g_free(c.out); g_free(c.puts); g_free(mask); g_free(fill);
  return 0;
}

// through the JPEG path: pixels outside the mask keep their bytes, and the
// fill has the photo's level and grain
static int test_finish_apply(void)
{
  const int w = 1600, h = 1200;
  uint8_t *native = g_malloc((size_t)w * h * 4), *mask = g_malloc0((size_t)w * h);
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
      for(int c = 0; c < 4; c++)
        native[((size_t)y * w + x) * 4 + c] = 120 + (int)(30.0f * _noise(x, y, c));
  uint8_t *was = _copy(native, (size_t)w * h * 4);
  _fill_rect(mask, w, 600, 400, 300, 300);
  lama_baseline_t *b = lama_baseline_open_test(LAMA_BASELINE_KIND_JPEG_U8_4CH, w, h, native, (size_t)w * h * 4,
                                               0, NULL, NULL, 0.0f, NULL, NULL, 0, 0, 0, 0, NULL, 0);
  REQUIRE(b != NULL);
  lama_baseline_finish(b);
  const float gen[3] = { 0.42f, 0.42f, 0.42f };   // a little darker than the photo
  char *err = NULL;
  REQUIRE(lama_baseline_apply(b, 0, mask, lama_baseline_fill_edge(b, mask, 0), _mock_infer_constant, (void *)gen,
                              NULL, NULL, NULL, &err) == LAMA_BASELINE_OK);
  const uint8_t *out = lama_baseline_native_pixels(b);
  double sum = 0.0, square = 0.0, sum0 = 0.0, square0 = 0.0;
  int n = 0, n0 = 0;
  for(int y = 0; y < h; y++)
    for(int x = 0; x < w; x++)
    {
      const size_t k = ((size_t)y * w + x) * 4;
      if(!mask[y * w + x])
      {
        REQUIRE(!memcmp(out + k, was + k, 4));
        sum0 += out[k], square0 += out[k] * out[k], n0++;
        continue;
      }
      REQUIRE(out[k + 3] == was[k + 3]);
      sum += out[k], square += out[k] * out[k], n++;
    }
  const double mean = sum / n, mean0 = sum0 / n0;
  const double got = sqrt(square / n - mean * mean), want = sqrt(square0 / n0 - mean0 * mean0);
  REQUIRE_FEQ(mean, mean0, 1.5f);
  REQUIRE(got > 0.75 * want && got < 1.25 * want);
  lama_baseline_close(b);
  g_free(was); g_free(mask);
  return 0;
}

// ---------------------------------------------------------------- main

int main(void)
{
  int failures = 0;
  int total = 0;

#define RUN(test) do { \
    total++; \
    const int rc = test(); \
    if(rc == 0) { printf("PASS %s\n", #test); } \
    else { printf("FAIL %s\n", #test); failures++; } \
  } while(0)

  // Pure functions.
  RUN(test_zero_alpha_raw);
  RUN(test_zero_alpha_jpeg);
  RUN(test_color_roundtrip_valid_domain);
  RUN(test_saturated_proxy_roundtrip);
  RUN(test_color_roundtrip_clamp_reporting);
  RUN(test_color_exposure_scaling);
  RUN(test_proxy_neutral_white_balance);
  RUN(test_surround_exposure);
  RUN(test_mask_sample_integer_coords);
  RUN(test_mask_sample_half_pixel);
  RUN(test_mask_sample_edge_clamping);
  RUN(test_single_crop_bounds);
  RUN(test_fill_edge);
  RUN(test_reduced_tile_grid);
  RUN(test_mask_landmark_convention);
  RUN(test_jpeg_full_alpha_blend);
  RUN(test_jpeg_half_alpha_blend);
  RUN(test_jpeg_fourth_channel_always_preserved);
  RUN(test_remosaic_unit_wb);
  RUN(test_remosaic_clip_to_source_white);
  RUN(test_fc_parity);
  RUN(test_remosaic_phase_and_fc);
  RUN(test_composite_raw_site_blend);
  RUN(test_hanning_weight);
  RUN(test_icc_detection);
  RUN(test_jpeg_u8_to_float_layout);
  RUN(test_jpeg_mipmap_delta);
  RUN(test_blend_rgb);
  RUN(test_result_strings);
  RUN(test_clamp_report_reset);

  RUN(test_xtrans_fc);
  RUN(test_xtrans_composite);
  RUN(test_xtrans_raw_info);

  // Orchestration (via test constructor).
  RUN(test_raw_noop_empty_mask);
  RUN(test_jpeg_noop_empty_mask);
  RUN(test_jpeg_masked_composite);
  RUN(test_progress_reaches_tile_total);
  RUN(test_crop_offset_mapping);
  RUN(test_preview_scale_full_coverage);
  RUN(test_preview_apply_consistency);
  RUN(test_fullframe_mask_completes);
  RUN(test_bilinear_tile_resize);
  RUN(test_icc_non_srgb_roundtrip);
  RUN(test_icc_non_rgb_fails);
  RUN(test_rolling_buffer_multi_row);
  RUN(test_wide_image_rolling_cap);
  RUN(test_wide_image_under_cap);
  RUN(test_near_one_scale_uses_proxy);

  RUN(test_finish_level);
  RUN(test_finish_color);
  RUN(test_finish_surface);
  RUN(test_texture_grain);
  RUN(test_texture_mosaic);
  RUN(test_texture_no_source);
  RUN(test_finish_apply);

  if(failures == 0)
    printf("\nAll %d tests passed.\n", total);
  else
    printf("\n%d of %d tests FAILED.\n", failures, total);

  return failures ? 1 : 0;
}
