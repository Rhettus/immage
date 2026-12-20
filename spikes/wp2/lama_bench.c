/* SPDX-License-Identifier: GPL-3.0-or-later
 * WP2 spike harness: LaMa ONNX inference benchmark.
 *
 * Loads ONNX Runtime exactly like the engine does (engine/device.c,
 * darktable src/ai/backend_onnx.c): g_module_open with BIND_LOCAL, then
 * OrtGetApiBase()->GetApi(ORT_API_VERSION). Runs the model on raw float32
 * tensors (CHW planar image + HW mask) read from files, or on a synthetic
 * gradient + rectangle mask when no files are given, and prints a JSON
 * benchmark record on stdout.
 *
 * Isolated spike prototype — not production code. See
 * notes/immage-generative-remove-spike.md (WP2).
 *
 * usage: lama_bench --model M.onnx [--image f32] [--mask f32] [--w W] [--h H]
 *                    [--runs N] [--provider cpu|cuda] [--out f32]
 *                    [--terminate] [--json]
 */
#include <glib.h>
#include <gmodule.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "onnxruntime_c_api.h"

static const OrtApi *ort = NULL;
static const OrtApiBase *ort_base = NULL;
static GModule *ort_mod = NULL;

static double now_ms(void)
{
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}

static int check(OrtStatus *st, const char *what)
{
  if(!st) return 0;
  fprintf(stderr, "ERROR %s: %s\n", what, ort->GetErrorMessage(st));
  ort->ReleaseStatus(st);
  return 1;
}

static long peak_rss_kb(void)
{
  FILE *f = fopen("/proc/self/status", "r");
  if(!f) return -1;
  char line[256];
  long kb = -1;
  while(fgets(line, sizeof line, f))
    if(sscanf(line, "VmHWM: %ld kB", &kb) == 1) break;
  fclose(f);
  return kb;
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
  const char *model = NULL, *image_path = NULL, *mask_path = NULL, *out_path = NULL;
  const char *provider = "cpu";
  int w = 512, h = 512, runs = 3, terminate = 0, want_json = 0;

  for(int i = 1; i < argc; i++)
  {
    if(!strcmp(argv[i], "--model") && i + 1 < argc) model = argv[++i];
    else if(!strcmp(argv[i], "--image") && i + 1 < argc) image_path = argv[++i];
    else if(!strcmp(argv[i], "--mask") && i + 1 < argc) mask_path = argv[++i];
    else if(!strcmp(argv[i], "--out") && i + 1 < argc) out_path = argv[++i];
    else if(!strcmp(argv[i], "--provider") && i + 1 < argc) provider = argv[++i];
    else if(!strcmp(argv[i], "--w") && i + 1 < argc) w = atoi(argv[++i]);
    else if(!strcmp(argv[i], "--h") && i + 1 < argc) h = atoi(argv[++i]);
    else if(!strcmp(argv[i], "--runs") && i + 1 < argc) runs = atoi(argv[++i]);
    else if(!strcmp(argv[i], "--terminate")) terminate = 1;
    else if(!strcmp(argv[i], "--json")) want_json = 1;
  }
  if(!model) { fprintf(stderr, "--model is required\n"); return 2; }

  /* load ORT like the engine: by name, BIND_LOCAL, then OrtGetApiBase */
  ort_mod = g_module_open("libonnxruntime.so", G_MODULE_BIND_LAZY | G_MODULE_BIND_LOCAL);
  if(!ort_mod)
  {
    /* fall back to an explicit path via LD_LIBRARY_PATH-less absolute load */
    const char *abs = g_getenv("ORT_ABSOLUTE_PATH");
    if(abs) ort_mod = g_module_open(abs, G_MODULE_BIND_LAZY | G_MODULE_BIND_LOCAL);
  }
  if(!ort_mod) { fprintf(stderr, "cannot load libonnxruntime.so: %s\n", g_module_error()); return 2; }

  const OrtApiBase *(*get_base)(void) = NULL;
  if(!g_module_symbol(ort_mod, "OrtGetApiBase", (gpointer *)&get_base) || !get_base)
  { fprintf(stderr, "OrtGetApiBase not found\n"); return 2; }
  ort_base = get_base();
  ort = ort_base->GetApi(ORT_API_VERSION);
  if(!ort) { fprintf(stderr, "GetApi(%d) failed\n", ORT_API_VERSION); return 2; }

  OrtEnv *env = NULL;
  if(check(ort->CreateEnv(ORT_LOGGING_LEVEL_WARNING, "lama_bench", &env), "CreateEnv")) return 1;

  /* available providers */
  char **provs = NULL;
  int nprovs = 0;
  if(!check(ort->GetAvailableProviders(&provs, &nprovs), "GetAvailableProviders"))
  {
    if(want_json) printf("\"providers\": [");
    for(int i = 0; i < nprovs; i++)
      printf("%s\"%s\"", i ? ", " : (want_json ? "" : "providers: "), provs[i]);
    if(want_json) printf("],\n"); else printf("\n");
  }
  fprintf(stderr, "ORT version: %s\n", ort_base->GetVersionString());

  /* session options; optionally request a GPU EP like device.c probes it */
  OrtSessionOptions *so = NULL;
  check(ort->CreateSessionOptions(&so), "CreateSessionOptions");
  int fallback = 0;
  if(strcmp(provider, "cpu"))
  {
    char sym[128];
    snprintf(sym, sizeof sym, "OrtSessionOptionsAppendExecutionProvider_%s",
             !strcmp(provider, "cuda") ? "CUDA" : provider);
    void (*append_ep)(OrtSessionOptions*, int) = NULL;
    if(!g_module_symbol(ort_mod, sym, (gpointer *)&append_ep) || !append_ep)
    {
      fprintf(stderr, "provider %s: symbol %s not in this ORT build -> CPU fallback\n", provider, sym);
      fallback = 1;
    }
    else
    {
      /* the append functions return OrtStatus* in the C API */
      typedef OrtStatus *(*append_fn)(OrtSessionOptions*, int);
      append_fn fn = (append_fn)append_ep;
      OrtStatus *st = fn(so, 0);
      if(st)
      {
        fprintf(stderr, "provider %s: append failed: %s -> CPU fallback\n",
                provider, ort->GetErrorMessage(st));
        ort->ReleaseStatus(st);
        fallback = 1;
        ort->ReleaseSessionOptions(so);
        check(ort->CreateSessionOptions(&so), "CreateSessionOptions(retry)");
      }
    }
  }

  /* cold: session creation */
  double t0 = now_ms();
  OrtSession *session = NULL;
  OrtStatus *st = ort->CreateSession(env, model, so, &session);
  double cold_ms = now_ms() - t0;
  if(st)
  {
    fprintf(stderr, "CreateSession failed: %s\n", ort->GetErrorMessage(st));
    ort->ReleaseStatus(st);
    if(!fallback && strcmp(provider, "cpu"))
    {
      /* retry once on CPU, as the spike plan requires */
      fprintf(stderr, "retrying once on CPU\n");
      fallback = 1;
      ort->ReleaseSessionOptions(so);
      check(ort->CreateSessionOptions(&so), "CreateSessionOptions(retry)");
      t0 = now_ms();
      st = ort->CreateSession(env, model, so, &session);
      cold_ms = now_ms() - t0;
      if(st) { fprintf(stderr, "CPU retry failed: %s\n", ort->GetErrorMessage(st)); return 1; }
    }
    else return 1;
  }
  fprintf(stderr, "session created in %.1f ms (fallback=%d)\n", cold_ms, fallback);

  /* inspect inputs */
  OrtAllocator *alloc = NULL;
  check(ort->GetAllocatorWithDefaultOptions(&alloc), "GetAllocator");
  size_t n_in = 0, n_out = 0;
  check(ort->SessionGetInputCount(session, &n_in), "InputCount");
  check(ort->SessionGetOutputCount(session, &n_out), "OutputCount");
  char *in_names[8] = {0};
  int64_t dims[8] = {0};
  size_t n_dims = 0, img_dims_count = 0;
  for(size_t i = 0; i < n_in && i < 8; i++)
  {
    check(ort->SessionGetInputName(session, i, alloc, &in_names[i]), "InputName");
    OrtTypeInfo *ti = NULL;
    check(ort->SessionGetInputTypeInfo(session, i, &ti), "InputTypeInfo");
    const OrtTensorTypeAndShapeInfo *tsi = NULL;
    check(ort->CastTypeInfoToTensorInfo(ti, &tsi), "CastTensorInfo");
    check(ort->GetDimensionsCount(tsi, &n_dims), "DimsCount");
    if(i == 0)
    {
      img_dims_count = n_dims;
      check(ort->GetDimensions(tsi, dims, n_dims), "GetDimensions");
      fprintf(stderr, "input 0: %s dims = [%ld %ld %ld %ld]\n", in_names[i],
              (long)dims[0], (long)dims[1], (long)dims[2], (long)dims[3]);
    }
    else
      fprintf(stderr, "input %zu: %s dims[%zu]\n", i, in_names[i], n_dims);
    ort->ReleaseTypeInfo(ti);
  }
  /* model-fixed spatial dims win; dynamic (-1) takes the --w/--h values */
  if(img_dims_count == 4 && dims[2] > 0 && dims[3] > 0) { h = (int)dims[2]; w = (int)dims[3]; }
  int64_t shape_img[4] = {1, 3, h, w};
  int64_t shape_mask[4] = {1, 1, h, w};
  fprintf(stderr, "running at %dx%d\n", w, h);

  /* inputs: raw f32 files or synthetic gradient + centered rectangle */
  size_t n_img = (size_t)3 * h * w, n_mask = (size_t)h * w;
  float *img = image_path ? read_f32(image_path, n_img) : malloc(n_img * sizeof(float));
  float *mask = mask_path ? read_f32(mask_path, n_mask) : calloc(n_mask, sizeof(float));
  if(!image_path)
    for(int y = 0; y < h; y++)
      for(int x = 0; x < w; x++)
      {
        img[(0 * h + y) * w + x] = x / (float)w;
        img[(1 * h + y) * w + x] = y / (float)h;
        img[(2 * h + y) * w + x] = 0.5f;
      }
  if(!mask_path)
    for(int y = h / 3; y < 2 * h / 3; y++)
      for(int x = w / 3; x < 2 * w / 3; x++)
        mask[y * w + x] = 1.0f;

  OrtMemoryInfo *mem = NULL;
  check(ort->CreateCpuMemoryInfo(OrtArenaAllocator, OrtMemTypeDefault, &mem), "MemoryInfo");
  OrtValue *in_tensors[2] = {0};
  check(ort->CreateTensorWithDataAsOrtValue(mem, img, n_img * sizeof(float), shape_img, 4,
        ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &in_tensors[0]), "TensorImg");
  check(ort->CreateTensorWithDataAsOrtValue(mem, mask, n_mask * sizeof(float), shape_mask, 4,
        ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &in_tensors[1]), "TensorMask");

  char *out_name = NULL;
  check(ort->SessionGetOutputName(session, 0, alloc, &out_name), "OutputName");
  const char *in_name_ptrs[2] = {in_names[0], n_in > 1 ? in_names[1] : in_names[0]};
  size_t n_inputs = n_in > 1 ? 2 : 1;

  /* cancellation mechanism: a terminated RunOptions must abort the Run */
  if(terminate)
  {
    OrtRunOptions *ro = NULL;
    check(ort->CreateRunOptions(&ro), "CreateRunOptions");
    check(ort->RunOptionsSetTerminate(ro), "SetTerminate");
    OrtValue *out = NULL;
    t0 = now_ms();
    OrtStatus *rst = ort->Run(session, ro, in_name_ptrs, (const OrtValue *const *)in_tensors, n_inputs,
                               (const char *const *)&out_name, 1, &out);
    double ms = now_ms() - t0;
    if(rst)
    {
      fprintf(stderr, "terminated run aborted after %.1f ms: %s\n", ms, ort->GetErrorMessage(rst));
      ort->ReleaseStatus(rst);
      if(want_json) printf("\"terminate\": {\"aborted\": true, \"ms\": %.1f}\n", ms);
    }
    else
    {
      fprintf(stderr, "terminated run COMPLETED (no abort) in %.1f ms\n", ms);
      if(want_json) printf("\"terminate\": {\"aborted\": false, \"ms\": %.1f}\n", ms);
      ort->ReleaseValue(out);
    }
    ort->ReleaseRunOptions(ro);
  }

  /* warm runs */
  double warm[64];
  int n_warm = runs < 64 ? runs : 64;
  float *out_data = NULL;
  for(int r = 0; r < n_warm; r++)
  {
    OrtValue *out = NULL;
    t0 = now_ms();
    OrtStatus *rst = ort->Run(session, NULL, in_name_ptrs, (const OrtValue *const *)in_tensors, n_inputs,
                              (const char *const *)&out_name, 1, &out);
    warm[r] = now_ms() - t0;
    if(check(rst, "Run")) return 1;
    if(r == 0)
    {
      check(ort->GetTensorMutableData(out, (void **)&out_data), "OutData");
      if(out_path)
      {
        /* copy out before releasing: write H*W*3 floats */
        FILE *f = fopen(out_path, "wb");
        fwrite(out_data, sizeof(float), n_img, f);
        fclose(f);
      }
    }
    ort->ReleaseValue(out);
  }

  double best = warm[0], sum = 0;
  for(int r = 0; r < n_warm; r++) { if(warm[r] < best) best = warm[r]; sum += warm[r]; }

  if(want_json)
  {
    printf("{\n");
    printf("  \"ort_version\": \"%s\",\n", ort_base->GetVersionString());
    printf("  \"model\": \"%s\",\n", model);
    printf("  \"size\": \"%dx%d\",\n", w, h);
    printf("  \"provider_requested\": \"%s\",\n", provider);
    printf("  \"fallback\": %s,\n", fallback ? "true" : "false");
    printf("  \"cold_ms\": %.1f,\n", cold_ms);
    printf("  \"warm_ms\": [");
    for(int r = 0; r < n_warm; r++) printf("%s%.1f", r ? ", " : "", warm[r]);
    printf("],\n");
    printf("  \"warm_best_ms\": %.1f,\n", best);
    printf("  \"warm_mean_ms\": %.1f,\n", sum / n_warm);
    printf("  \"peak_rss_kb\": %ld\n", peak_rss_kb());
    printf("}\n");
  }
  else
    printf("cold %.1f ms | warm best %.1f mean %.1f ms | peak RSS %ld kB\n",
           cold_ms, best, sum / n_warm, peak_rss_kb());
  return 0;
}
