/* SPDX-License-Identifier: GPL-3.0-or-later
 * WP3 spike: PatchMatch NNF computer, faithful port of RapidRAW's
 * lama_patch_match (src-tauri/src/ai/lama.rs, AGPL-3.0, CyberTimon/RapidRAW).
 * Used to compare plain LaMa fill vs RapidRAW-style LaMa+detail-transfer.
 *
 * Reads raw f32 HWC target (LaMa fill) + source (downscaled input) and a
 * bool hole mask at inference scale; writes the NNF as int32 pairs
 * (su, sv) per pixel, (-1,-1) where no match. bias = 0 as in RapidRAW.
 *
 * usage: patchmatch --target t.f32 --source s.f32 --hole m.f32 --w W --h H
 *                   --out nnf.f32
 *
 * Isolated spike prototype — not production code.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <stdint.h>

#define R 3                       /* LAMA_PATCH_RADIUS */
#define ITERS 6                   /* LAMA_PATCH_MATCH_ITERS */

static uint64_t splitmix64(uint64_t z)
{
  z = (z + 0x9E3779B97F4A7C15ULL);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31);
}

static float patch_distance(const float *target, const float *source,
                            int w, int h, int tx, int ty, int sx, int sy,
                            float limit)
{
  float d = 0.0f;
  for(int dy = -R; dy <= R; dy++)
  {
    int tyc = ty + dy; if(tyc < 0) tyc = 0; if(tyc > h - 1) tyc = h - 1;
    const float *srow = source + ((sy + dy) * w) * 3;
    for(int dx = -R; dx <= R; dx++)
    {
      int txc = tx + dx; if(txc < 0) txc = 0; if(txc > w - 1) txc = w - 1;
      const float *a = target + (tyc * w + txc) * 3;
      const float *b = srow + (sx + dx) * 3;
      float e0 = a[0] - b[0], e1 = a[1] - b[1], e2 = a[2] - b[2];
      d += e0 * e0 + e1 * e1 + e2 * e2;
    }
    if(d >= limit) return d;
  }
  return d;
}

static float *read_f32(const char *path, size_t n)
{
  FILE *f = fopen(path, "rb");
  if(!f) { fprintf(stderr, "cannot open %s\n", path); exit(2); }
  float *buf = malloc(n * sizeof(float));
  if(fread(buf, sizeof(float), n, f) != n) { fprintf(stderr, "short read %s\n", path); exit(2); }
  fclose(f);
  return buf;
}

int main(int argc, char **argv)
{
  const char *tp = NULL, *sp = NULL, *mp = NULL, *op = NULL;
  int w = 0, h = 0;
  for(int i = 1; i < argc; i++)
  {
    if(!strcmp(argv[i], "--target") && i + 1 < argc) tp = argv[++i];
    else if(!strcmp(argv[i], "--source") && i + 1 < argc) sp = argv[++i];
    else if(!strcmp(argv[i], "--hole") && i + 1 < argc) mp = argv[++i];
    else if(!strcmp(argv[i], "--out") && i + 1 < argc) op = argv[++i];
    else if(!strcmp(argv[i], "--w") && i + 1 < argc) w = atoi(argv[++i]);
    else if(!strcmp(argv[i], "--h") && i + 1 < argc) h = atoi(argv[++i]);
  }
  if(!tp || !sp || !mp || !op || !w || !h) { fprintf(stderr, "missing args\n"); return 2; }

  size_t npix = (size_t)w * h;
  float *target = read_f32(tp, npix * 3);
  float *source = read_f32(sp, npix * 3);
  float *hole = read_f32(mp, npix);

  /* is_target = hole dilated 1; is_source = outside hole dilated R+2 and
     away from edges by R (RapidRAW: dilate_mask(hole,1) / dilate_mask(hole,R+2)) */
  uint8_t *is_target = calloc(npix, 1), *blocked = calloc(npix, 1), *is_source = calloc(npix, 1);
  for(int y = 0; y < h; y++) for(int x = 0; x < w; x++)
  {
    size_t i = (size_t)y * w + x;
    if(hole[i] <= 0) continue;
    for(int dy = -1; dy <= 1; dy++) for(int dx = -1; dx <= 1; dx++)
    {
      int nx = x + dx, ny = y + dy;
      if(nx >= 0 && ny >= 0 && nx < w && ny < h) is_target[(size_t)ny * w + nx] = 1;
    }
    for(int dy = -(R + 2); dy <= R + 2; dy++) for(int dx = -(R + 2); dx <= R + 2; dx++)
    {
      int nx = x + dx, ny = y + dy;
      if(nx >= 0 && ny >= 0 && nx < w && ny < h) blocked[(size_t)ny * w + nx] = 1;
    }
  }
  for(int y = 0; y < h; y++) for(int x = 0; x < w; x++)
  {
    size_t i = (size_t)y * w + x;
    is_source[i] = !blocked[i] && x >= R && y >= R && x < w - R && y < h - R;
  }

  /* source list + target list */
  int *sources = malloc(npix * 2 * sizeof(int)); int ns = 0;
  int *targets = malloc(npix * sizeof(int)); int nt = 0;
  for(int y = 0; y < h; y++) for(int x = 0; x < w; x++)
  {
    size_t i = (size_t)y * w + x;
    if(is_source[i]) { sources[2 * ns] = x; sources[2 * ns + 1] = y; ns++; }
    if(is_target[i]) targets[nt++] = (int)i;
  }
  fprintf(stderr, "sources %d targets %d\n", ns, nt);
  if(!ns || !nt) { fprintf(stderr, "empty sources or targets\n"); return 1; }

  int *nnf = malloc(npix * 2 * sizeof(int));
  float *cost = malloc(npix * sizeof(float));
  for(size_t i = 0; i < npix; i++) { nnf[2 * i] = nnf[2 * i + 1] = -1; cost[i] = INFINITY; }

  #define VALID(cx, cy) ((cx) >= 0 && (cy) >= 0 && (cx) < w && (cy) < h && is_source[(size_t)(cy) * w + (cx)])

  /* random init */
  for(int t = 0; t < nt; t++)
  {
    int i = targets[t];
    int tx = i % w, ty = i / w;
    uint64_t seed = splitmix64((uint64_t)i);
    int si = (int)(seed % (uint64_t)ns);
    int sx = sources[2 * si], sy = sources[2 * si + 1];
    nnf[2 * i] = sx; nnf[2 * i + 1] = sy;
    cost[i] = patch_distance(target, source, w, h, tx, ty, sx, sy, INFINITY);
  }

  for(int iter = 0; iter < ITERS; iter++)
  {
    int jump = 1 << ((ITERS - 1 - iter) < 3 ? (ITERS - 1 - iter) : 3);
    for(int t = 0; t < nt; t++)
    {
      int i = targets[t];
      int tx = i % w, ty = i / w;
      int bx = nnf[2 * i], by = nnf[2 * i + 1];
      float bc = cost[i];

      /* propagation: neighbor's match shifted back */
      const int dirs[4][2] = {{-jump, 0}, {jump, 0}, {0, -jump}, {0, jump}};
      for(int d = 0; d < 4; d++)
      {
        int nx = tx + dirs[d][0], ny = ty + dirs[d][1];
        if(nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        size_t n = (size_t)ny * w + nx;
        if(!is_target[n]) continue;
        int cx = nnf[2 * n] - dirs[d][0], cy = nnf[2 * n + 1] - dirs[d][1];
        if(!VALID(cx, cy) || (cx == bx && cy == by)) continue;
        float limit = bc;
        float dd = patch_distance(target, source, w, h, tx, ty, cx, cy, limit);
        if(dd < limit) { bx = cx; by = cy; bc = dd; }
      }

      /* random search with shrinking radius */
      uint64_t seed = splitmix64((uint64_t)i ^ (((uint64_t)iter + 1) << 40));
      int radius = w > h ? w : h;
      while(radius >= 1)
      {
        seed = splitmix64(seed);
        int span = 2 * radius + 1;
        int cx = bx + (int)(seed % (uint64_t)span) - radius;
        int cy = by + (int)((seed >> 32) % (uint64_t)span) - radius;
        if(VALID(cx, cy) && !(cx == bx && cy == by))
        {
          float limit = bc;
          float dd = patch_distance(target, source, w, h, tx, ty, cx, cy, limit);
          if(dd < limit) { bx = cx; by = cy; bc = dd; }
        }
        radius /= 2;
      }
      /* one more random source */
      seed = splitmix64(seed);
      int si = (int)(seed % (uint64_t)ns);
      int cx = sources[2 * si], cy = sources[2 * si + 1];
      if(!(cx == bx && cy == by))
      {
        float limit = bc;
        float dd = patch_distance(target, source, w, h, tx, ty, cx, cy, limit);
        if(dd < limit) { bx = cx; by = cy; bc = dd; }
      }

      nnf[2 * i] = bx; nnf[2 * i + 1] = by; cost[i] = bc;
    }
    fprintf(stderr, "iter %d done\n", iter);
  }

  /* emit: only target pixels with finite cost keep their match */
  int32_t *out = malloc(npix * 2 * sizeof(int32_t));
  for(size_t i = 0; i < npix; i++)
  {
    if(is_target[i] && isfinite(cost[i])) { out[2 * i] = nnf[2 * i]; out[2 * i + 1] = nnf[2 * i + 1]; }
    else { out[2 * i] = -1; out[2 * i + 1] = -1; }
  }
  FILE *f = fopen(op, "wb");
  fwrite(out, sizeof(int32_t), npix * 2, f);
  fclose(f);
  fprintf(stderr, "wrote %s\n", op);
  return 0;
}
