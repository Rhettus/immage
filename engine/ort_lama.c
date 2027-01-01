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
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

// CPU-only ONNX Runtime ownership for the cached LaMa removal session. The
// pinned darktable wrapper does not expose session memory options, so this
// small fixed-shape wrapper keeps the same library discovery and numerics while
// disabling memory-pattern and CPU-arena retention. All public entry points are
// called only by lama_remove.c's single export owner. Diagnostics go to stderr,
// never the engine's stdout protocol.

#include "engine.h"

#ifdef HAVE_AI

#include <gmodule.h>
#include <onnxruntime_c_api.h>

#ifdef _WIN32
#include <windows.h>
#endif

#define _ORT_LAMA_MIN_API_VERSION 18
#define _ORT_LAMA_TILE 512

typedef struct _ort_lama_context
{
  OrtSession *session;
  OrtMemoryInfo *memory_info;
  OrtAllocator *allocator;
  size_t input_count, output_count;
  char *input_names[2];
  char *output_names[1];
} _ort_lama_context_t;

static struct
{
  const OrtApi *api;
  OrtEnv *env;
  GModule *module; // process-lifetime; the same library instance as darktable
  GOnce api_once, env_once;
} _ort = { .api_once = G_ONCE_INIT, .env_once = G_ONCE_INIT };

static gboolean _ort_lama_status(const char *operation, OrtStatus *status)
{
  if(!status) return TRUE;
  fprintf(stderr, "[engine] ort lama %s: %s\n", operation,
          _ort.api->GetErrorMessage(status));
  _ort.api->ReleaseStatus(status);
  return FALSE;
}

static void ORT_API_CALL _ort_lama_log(void *param, OrtLoggingLevel severity,
                                       const char *category, const char *logid,
                                       const char *code_location, const char *message)
{
  (void)param; (void)logid; (void)code_location;
  OrtLoggingLevel filter = ORT_LOGGING_LEVEL_FATAL;
  const char *setting = g_getenv("ORT_LOGGING_LEVEL");
  if(setting)
  {
    if(!g_ascii_strcasecmp(setting, "warning")) filter = ORT_LOGGING_LEVEL_WARNING;
    else if(!g_ascii_strcasecmp(setting, "error")) filter = ORT_LOGGING_LEVEL_ERROR;
  }
  if(severity >= filter)
    fprintf(stderr, "[engine] ort lama %s: %s\n", category ? category : "onnxruntime",
            message ? message : "");
}

static const OrtApi *_ort_lama_api_from_base(const OrtApiBase *base, const char *label)
{
  if(!base) return NULL;
  const char *version = base->GetVersionString();
  fprintf(stderr, "[engine] ort lama library path='%s' version='%s'\n",
          label ? label : "unknown", version ? version : "unknown");
  const OrtApi *api = base->GetApi(ORT_API_VERSION);
  int picked = api ? ORT_API_VERSION : -1;
  for(int v = ORT_API_VERSION - 1; !api && v >= _ORT_LAMA_MIN_API_VERSION; v--)
  {
    api = base->GetApi(v);
    if(api) picked = v;
  }
  if(!api)
  {
    fprintf(stderr, "[engine] ort lama no compatible API in '%s'\n", label);
    return NULL;
  }
  fprintf(stderr, "[engine] ort lama API version %d (compiled %d)\n", picked, ORT_API_VERSION);
  return api;
}

static const OrtApi *_ort_lama_api_from_module(GModule *module, const char *label)
{
  typedef const OrtApiBase *(*OrtGetApiBaseFn)(void);
  OrtGetApiBaseFn get_api_base = NULL;
  if(!g_module_symbol(module, "OrtGetApiBase", (gpointer *)&get_api_base) || !get_api_base)
  {
    fprintf(stderr, "[engine] ort lama OrtGetApiBase missing in '%s'\n", label);
    return NULL;
  }
  return _ort_lama_api_from_base(get_api_base(), label);
}

static gpointer _ort_lama_api_init(gpointer data)
{
  (void)data;
  gchar *conf = dt_conf_get_string("plugins/ai/ort_library_path");
  const char *environment = g_getenv("DT_ORT_LIBRARY");
  const char *override = (conf && conf[0]) ? conf
                       : (environment && environment[0]) ? environment : NULL;
  const OrtApi *api = NULL;

  if(override)
  {
#ifdef _WIN32
    gchar *directory = g_path_get_dirname(override);
    if(directory)
    {
      wchar_t *wide = g_utf8_to_utf16(directory, -1, NULL, NULL, NULL);
      if(wide)
      {
        SetDllDirectoryW(wide);
        g_free(wide);
      }
      g_free(directory);
    }
#endif
    GModule *module = g_module_open(override, G_MODULE_BIND_LAZY);
    if(module)
    {
      api = _ort_lama_api_from_module(module, override);
      if(api) _ort.module = module;
      else g_module_close(module);
    }
    else fprintf(stderr, "[engine] ort lama cannot load '%s': %s\n",
                 override, g_module_error());
  }
#ifdef ORT_LAZY_LOAD
  else
  {
    GModule *module = g_module_open(ORT_LIBRARY_PATH, G_MODULE_BIND_LAZY);
    gchar *bundled = NULL;
    const char *label = ORT_LIBRARY_PATH;
    if(!module && darktable.plugindir)
    {
      bundled = g_build_filename(darktable.plugindir, ORT_LIBRARY_PATH, NULL);
      module = g_module_open(bundled, G_MODULE_BIND_LAZY);
      if(module) label = bundled;
    }
    if(module)
    {
      api = _ort_lama_api_from_module(module, label);
      if(api) _ort.module = module;
      else g_module_close(module);
    }
    else fprintf(stderr, "[engine] ort lama cannot load '%s': %s\n",
                 ORT_LIBRARY_PATH, g_module_error());
    g_free(bundled);
  }
#else
  else api = _ort_lama_api_from_base(OrtGetApiBase(), "bundled");
#endif

  g_free(conf);
  _ort.api = api;
  return (gpointer)api;
}

static gpointer _ort_lama_env_init(gpointer data)
{
  (void)data;
  if(!_ort.api) return NULL;
  OrtEnv *env = NULL;
  if(!_ort_lama_status("CreateEnv",
      _ort.api->CreateEnvWithCustomLogger(_ort_lama_log, NULL,
                                          ORT_LOGGING_LEVEL_WARNING,
                                          "ImmageLama", &env)))
    return NULL;
  _ort.env = env;
  return env;
}

void ort_lama_unload(ort_lama_context_t *context)
{
  _ort_lama_context_t *ctx = (_ort_lama_context_t *)context;
  if(!ctx) return;
  if(ctx->session) _ort.api->ReleaseSession(ctx->session);
  if(ctx->memory_info) _ort.api->ReleaseMemoryInfo(ctx->memory_info);
  if(ctx->allocator)
  {
    for(size_t i = 0; i < ctx->input_count; i++)
      if(ctx->input_names[i]) ctx->allocator->Free(ctx->allocator, ctx->input_names[i]);
    for(size_t i = 0; i < ctx->output_count; i++)
      if(ctx->output_names[i]) ctx->allocator->Free(ctx->allocator, ctx->output_names[i]);
  }
  g_free(ctx);
}

static gboolean _ort_lama_float_type(OrtSession *session, const size_t index,
                                     const gboolean input)
{
  OrtTypeInfo *type_info = NULL;
  OrtStatus *status = input
    ? _ort.api->SessionGetInputTypeInfo(session, index, &type_info)
    : _ort.api->SessionGetOutputTypeInfo(session, index, &type_info);
  if(!_ort_lama_status(input ? "SessionGetInputTypeInfo" : "SessionGetOutputTypeInfo", status))
    return FALSE;
  const OrtTensorTypeAndShapeInfo *tensor_info = NULL;
  status = _ort.api->CastTypeInfoToTensorInfo(type_info, &tensor_info);
  ONNXTensorElementDataType type = ONNX_TENSOR_ELEMENT_DATA_TYPE_UNDEFINED;
  if(!status) status = _ort.api->GetTensorElementType(tensor_info, &type);
  _ort.api->ReleaseTypeInfo(type_info);
  if(!_ort_lama_status("GetTensorElementType", status)) return FALSE;
  if(type != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT)
  {
    fprintf(stderr, "[engine] ort lama IO %zu is type %d, expected float\n", index, (int)type);
    return FALSE;
  }
  return TRUE;
}

ort_lama_context_t *ort_lama_load(const char *model_path)
{
  if(!model_path || !g_file_test(model_path, G_FILE_TEST_EXISTS)) return NULL;
  g_once(&_ort.api_once, _ort_lama_api_init, NULL);
  if(!_ort.api) return NULL;
  g_once(&_ort.env_once, _ort_lama_env_init, NULL);
  if(!_ort.env) return NULL;

  _ort_lama_context_t *ctx = g_new0(_ort_lama_context_t, 1);
  OrtSessionOptions *options = NULL;
  if(!_ort_lama_status("CreateSessionOptions",
      _ort.api->CreateSessionOptions(&options))) goto fail;
  if(!_ort_lama_status("SetIntraOpNumThreads",
      _ort.api->SetIntraOpNumThreads(options, 0))) goto fail;
  if(!_ort_lama_status("SetSessionGraphOptimizationLevel",
      _ort.api->SetSessionGraphOptimizationLevel(options, ORT_ENABLE_ALL))) goto fail;
  // These two calls must precede CreateSession: they bound retained activation
  // storage without changing the model's graph optimization or thread setting.
  if(!_ort_lama_status("DisableMemPattern",
      _ort.api->DisableMemPattern(options))) goto fail;
  if(!_ort_lama_status("DisableCpuMemArena",
      _ort.api->DisableCpuMemArena(options))) goto fail;
#ifdef _WIN32
  wchar_t *wide_path = g_utf8_to_utf16(model_path, -1, NULL, NULL, NULL);
  OrtStatus *session_status = _ort.api->CreateSession(_ort.env, wide_path, options, &ctx->session);
  g_free(wide_path);
#else
  OrtStatus *session_status = _ort.api->CreateSession(_ort.env, model_path, options, &ctx->session);
#endif
  if(!_ort_lama_status("CreateSession", session_status)) goto fail;
  _ort.api->ReleaseSessionOptions(options);
  options = NULL;

  // Caller buffers are plain g_try_malloc allocations, not arena-owned memory.
  if(!_ort_lama_status("CreateCpuMemoryInfo",
      _ort.api->CreateCpuMemoryInfo(OrtDeviceAllocator, OrtMemTypeDefault,
                                    &ctx->memory_info))) goto fail;
  if(!_ort_lama_status("GetAllocatorWithDefaultOptions",
      _ort.api->GetAllocatorWithDefaultOptions(&ctx->allocator))) goto fail;
  if(!_ort_lama_status("SessionGetInputCount",
      _ort.api->SessionGetInputCount(ctx->session, &ctx->input_count))) goto fail;
  if(!_ort_lama_status("SessionGetOutputCount",
      _ort.api->SessionGetOutputCount(ctx->session, &ctx->output_count))) goto fail;
  if(ctx->input_count != 2 || ctx->output_count != 1)
  {
    fprintf(stderr, "[engine] ort lama expected 2 inputs/1 output, got %zu/%zu\n",
            ctx->input_count, ctx->output_count);
    goto fail;
  }
  for(size_t i = 0; i < ctx->input_count; i++)
  {
    if(!_ort_lama_status("SessionGetInputName",
        _ort.api->SessionGetInputName(ctx->session, i, ctx->allocator,
                                      &ctx->input_names[i]))) goto fail;
    if(!_ort_lama_float_type(ctx->session, i, TRUE)) goto fail;
  }
  for(size_t i = 0; i < ctx->output_count; i++)
  {
    if(!_ort_lama_status("SessionGetOutputName",
        _ort.api->SessionGetOutputName(ctx->session, i, ctx->allocator,
                                       &ctx->output_names[i]))) goto fail;
    if(!_ort_lama_float_type(ctx->session, i, FALSE)) goto fail;
  }
  fprintf(stderr, "[engine] ort lama session ready path='%s'\n", model_path);
  return (ort_lama_context_t *)ctx;

fail:
  if(options) _ort.api->ReleaseSessionOptions(options);
  ort_lama_unload((ort_lama_context_t *)ctx);
  return NULL;
}

typedef struct
{
  _ort_lama_context_t *ctx;
  OrtValue **inputs, **outputs;
  OrtStatus *status;
} _ort_lama_own_t;

static void _ort_lama_own(gpointer data)
{
  _ort_lama_own_t *own = data;
  own->status = _ort.api->Run(own->ctx->session, NULL, (const char **)own->ctx->input_names,
                              (const OrtValue *const *)own->inputs, 2,
                              (const char **)own->ctx->output_names, 1, own->outputs);
}

int ort_lama_run(ort_lama_context_t *context, const float *image,
                 const float *mask, float *output)
{
  _ort_lama_context_t *ctx = (_ort_lama_context_t *)context;
  if(!ctx || !ctx->session || !image || !mask || !output) return -1;
  int64_t image_shape[4] = { 1, 3, _ORT_LAMA_TILE, _ORT_LAMA_TILE };
  int64_t mask_shape[4] = { 1, 1, _ORT_LAMA_TILE, _ORT_LAMA_TILE };
  int64_t output_shape[4] = { 1, 3, _ORT_LAMA_TILE, _ORT_LAMA_TILE };
  OrtValue *inputs[2] = { NULL, NULL };
  OrtValue *outputs[1] = { NULL };
  int result = 0;

  OrtStatus *status = _ort.api->CreateTensorWithDataAsOrtValue(
    ctx->memory_info, (void *)image, 3 * _ORT_LAMA_TILE * _ORT_LAMA_TILE * sizeof(float),
    image_shape, 4, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &inputs[0]);
  if(!_ort_lama_status("CreateTensor image", status)) { result = -4; goto done; }
  status = _ort.api->CreateTensorWithDataAsOrtValue(
    ctx->memory_info, (void *)mask, _ORT_LAMA_TILE * _ORT_LAMA_TILE * sizeof(float),
    mask_shape, 4, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &inputs[1]);
  if(!_ort_lama_status("CreateTensor mask", status)) { result = -4; goto done; }
  status = _ort.api->CreateTensorWithDataAsOrtValue(
    ctx->memory_info, output, 3 * _ORT_LAMA_TILE * _ORT_LAMA_TILE * sizeof(float),
    output_shape, 4, ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT, &outputs[0]);
  if(!_ort_lama_status("CreateTensor output", status)) { result = -4; goto done; }

  _ort_lama_own_t own = { .ctx = ctx, .inputs = inputs, .outputs = outputs };
  engine_on_own_thread(_ort_lama_own, &own);
  if(!_ort_lama_status("Run", own.status)) result = -3;

done:
  for(size_t i = 0; i < 2; i++) if(inputs[i]) _ort.api->ReleaseValue(inputs[i]);
  if(outputs[0]) _ort.api->ReleaseValue(outputs[0]);
  return result;
}

#else

ort_lama_context_t *ort_lama_load(const char *model_path)
{
  (void)model_path;
  return NULL;
}

int ort_lama_run(ort_lama_context_t *context, const float *image,
                 const float *mask, float *output)
{
  (void)context; (void)image; (void)mask; (void)output;
  return -1;
}

void ort_lama_unload(ort_lama_context_t *context)
{
  (void)context;
}

#endif
