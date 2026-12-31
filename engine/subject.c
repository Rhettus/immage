// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The subject mask for Auto Cull: BiRefNet lite run on an RGB file the client wrote, no photo open. The
// reply's file holds one byte per pixel (0-255 probability of the subject) at the input's size. On its own
// serial worker, so a cull's seconds per photo do not hold the editor.
#include "engine.h"
#include <sys/stat.h>

#ifdef HAVE_AI
#define _SUBJECT_MODEL "mask-subject-birefnet-lite"
#define _SUBJECT_SIZE 1024
#define _SUBJECT_MAX_SIDE 4096

static GMutex _subject_lock;
static GThreadPool *_subject_pool = NULL;
static int _subject_pending = 0;
static gboolean _subject_stopped = FALSE;
static FILE *_subject_out = NULL;
static dt_ai_environment_t *_subject_env = NULL;

// the model's sigmoid output, stretched back to w x h as bytes
static void _subject_bytes(const float *grid, const int w, const int h, uint8_t *dst)
{
  const int S = _SUBJECT_SIZE;
  DT_OMP_FOR()
  for(int j = 0; j < h; j++)
    for(int i = 0; i < w; i++)
    {
      const float gx = (i + 0.5f) * S / w - 0.5f, gy = (j + 0.5f) * S / h - 0.5f;
      const int x0 = CLAMP((int)floorf(gx), 0, S - 1), y0 = CLAMP((int)floorf(gy), 0, S - 1);
      const int x1 = MIN(x0 + 1, S - 1), y1 = MIN(y0 + 1, S - 1);
      const float ax = CLAMP(gx - x0, 0.0f, 1.0f), ay = CLAMP(gy - y0, 0.0f, 1.0f);
      const float v = (1 - ay) * ((1 - ax) * grid[y0 * S + x0] + ax * grid[y0 * S + x1])
                    + ay * ((1 - ax) * grid[y1 * S + x0] + ax * grid[y1 * S + x1]);
      dst[(size_t)j * w + i] = (uint8_t)CLAMP((int)lrintf(v * 255.0f), 0, 255);
    }
}

static gboolean _subject_do(JsonObject *req, JsonBuilder *reply, char **err)
{
  const char *in = json_object_get_string_member_with_default(req, "input", "");
  const char *out = json_object_get_string_member_with_default(req, "out", "");
  const int W = (int)json_object_get_int_member_with_default(req, "width", 0);
  const int H = (int)json_object_get_int_member_with_default(req, "height", 0);
  if(!ai_models_dir) { *err = g_strdup("AI models are not set up"); return FALSE; }
  if(!g_path_is_absolute(in) || !g_path_is_absolute(out) || W < 16 || H < 16 || W > _SUBJECT_MAX_SIDE
     || H > _SUBJECT_MAX_SIDE)
  { *err = g_strdup("Invalid subject mask request"); return FALSE; }
  const size_t expected = (size_t)3 * W * H;
  struct stat st;
  FILE *file = g_fopen(in, "rb");
  if(!file || fstat(fileno(file), &st) || !S_ISREG(st.st_mode) || st.st_size < 0 || (uint64_t)st.st_size != expected)
  { if(file) fclose(file); *err = g_strdup("Invalid subject input size or type"); return FALSE; }
  uint8_t *rgb = g_malloc(expected);
  const gboolean read_ok = fread(rgb, 1, expected, file) == expected;
  fclose(file);
  if(!read_ok) { g_free(rgb); *err = g_strdup("Could not read the subject input"); return FALSE; }

  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(!_subject_env) { _subject_env = dt_ai_env_init(ai_models_dir); if(_subject_env) dt_ai_env_set_provider(_subject_env, DT_AI_PROVIDER_CPU); }
  else dt_ai_env_refresh(_subject_env);
  dt_ai_context_t *ctx = _subject_env ? dt_ai_load_model(_subject_env, _SUBJECT_MODEL, NULL, DT_AI_PROVIDER_CPU) : NULL;
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(!ctx) { g_free(rgb); *err = g_strdup_printf("cannot load the '%s' model from %s", _SUBJECT_MODEL, ai_models_dir); return FALSE; }

  const int S = _SUBJECT_SIZE;
  static const float mean[3] = { 0.485f, 0.456f, 0.406f }, sd[3] = { 0.229f, 0.224f, 0.225f };
  float *tin = g_malloc((size_t)3 * S * S * sizeof(float));
  DT_OMP_FOR()
  for(int j = 0; j < S; j++)
    for(int i = 0; i < S; i++)
    {
      const float fx = (i + 0.5f) * W / S - 0.5f, fy = (j + 0.5f) * H / S - 0.5f;
      const int x0 = CLAMP((int)floorf(fx), 0, W - 1), y0 = CLAMP((int)floorf(fy), 0, H - 1);
      const int x1 = MIN(x0 + 1, W - 1), y1 = MIN(y0 + 1, H - 1);
      const float ax = CLAMP(fx - x0, 0.0f, 1.0f), ay = CLAMP(fy - y0, 0.0f, 1.0f);
      for(int c = 0; c < 3; c++)
      {
        const float v = (1 - ay) * ((1 - ax) * rgb[3 * (y0 * W + x0) + c] + ax * rgb[3 * (y0 * W + x1) + c])
                      + ay * ((1 - ax) * rgb[3 * (y1 * W + x0) + c] + ax * rgb[3 * (y1 * W + x1) + c]);
        tin[(size_t)c * S * S + (size_t)j * S + i] = (v / 255.0f - mean[c]) / sd[c];
      }
    }
  g_free(rgb);
  float *tout = g_malloc((size_t)S * S * sizeof(float));
  int64_t ishape[4] = { 1, 3, S, S }, oshape[4] = { 1, 1, S, S };
  dt_ai_tensor_t ti = { tin, DT_AI_FLOAT, ishape, 4 };
  dt_ai_tensor_t to = { tout, DT_AI_FLOAT, oshape, 4 };
  const int rc = engine_ai_run(ctx, &ti, 1, &to, 1);
  g_free(tin);
  // ONNX Runtime keeps a run's peak in its arena until the session goes (about 6.5 GB after BiRefNet, see
  // ai.c _mask_run): the model goes as soon as it has run, and loading it again costs little beside a run
  eng_lock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  dt_ai_unload_model(ctx);
  eng_unlock(&export_ai_load_lock, ENG_LOCK_AI_LOAD);
  if(rc) { g_free(tout); *err = g_strdup("the subject model failed to run"); return FALSE; }
  for(size_t q = 0; q < (size_t)S * S; q++) tout[q] = 1.0f / (1.0f + expf(-tout[q]));
  uint8_t *bytes = g_malloc((size_t)W * H);
  _subject_bytes(tout, W, H, bytes);
  g_free(tout);
  // written whole, then moved into place: the client never reads half a mask
  char *tmp = g_strdup_printf("%s.part", out);
  const gboolean wrote = g_file_set_contents(tmp, (const char *)bytes, (gssize)((size_t)W * H), NULL)
                         && g_rename(tmp, out) == 0;
  g_free(tmp);
  g_free(bytes);
  if(!wrote) { *err = g_strdup("Could not write the subject mask"); return FALSE; }
  json_builder_set_member_name(reply, "width");
  json_builder_add_int_value(reply, W);
  json_builder_set_member_name(reply, "height");
  json_builder_add_int_value(reply, H);
  return TRUE;
}
#else
static gboolean _subject_do(JsonObject *req, JsonBuilder *reply, char **err)
{ (void)req; (void)reply; *err = g_strdup("This engine was built without ONNX support"); return FALSE; }
static GMutex _subject_lock;
static GThreadPool *_subject_pool = NULL;
static int _subject_pending = 0;
static gboolean _subject_stopped = FALSE;
static FILE *_subject_out = NULL;
#endif

static void _subject_fail(JsonObject *req, const char *error)
{
  JsonBuilder *b = json_builder_new();
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, json_object_get_int_member_with_default(req, "tag", 0));
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, FALSE);
  json_builder_set_member_name(b, "error");
  json_builder_add_string_value(b, error);
  json_builder_end_object(b);
  engine_reply(_subject_out, b);
  g_object_unref(b);
}

static void _subject_run(gpointer data, gpointer user)
{
  JsonParser *parser = data;
  JsonObject *req = json_node_get_object(json_parser_get_root(parser));
  JsonBuilder *b = json_builder_new();
  char *error = NULL;
  json_builder_begin_object(b);
  json_builder_set_member_name(b, "tag");
  json_builder_add_int_value(b, json_object_get_int_member_with_default(req, "tag", 0));
  const gboolean ok = _subject_do(req, b, &error);
  json_builder_set_member_name(b, "ok");
  json_builder_add_boolean_value(b, ok);
  if(!ok)
  {
    json_builder_set_member_name(b, "error");
    json_builder_add_string_value(b, error ? error : "subject mask failed");
  }
  json_builder_end_object(b);
  engine_reply(user, b);
  g_free(error);
  g_object_unref(b);
  g_object_unref(parser);
  g_mutex_lock(&_subject_lock);
  _subject_pending--;
  g_mutex_unlock(&_subject_lock);
  engine_trim_later();
}

void subject_start(FILE *out)
{
  _subject_out = out;
  _subject_stopped = FALSE;
}

// takes ownership of parser on every path. at most eight requests, the running one included
void subject_queue(JsonParser *parser)
{
  JsonObject *req = json_node_get_object(json_parser_get_root(parser));
  GError *error = NULL;
  g_mutex_lock(&_subject_lock);
  if(_subject_stopped || _subject_pending >= 8)
  {
    g_mutex_unlock(&_subject_lock);
    _subject_fail(req, "the subject worker is full or stopping");
    g_object_unref(parser);
    return;
  }
  if(!_subject_pool) _subject_pool = g_thread_pool_new(_subject_run, _subject_out, 1, TRUE, &error);
  if(!_subject_pool)
  {
    g_mutex_unlock(&_subject_lock);
    _subject_fail(req, error ? error->message : "could not start the subject worker");
    g_clear_error(&error);
    g_object_unref(parser);
    return;
  }
  _subject_pending++;
  const gboolean pushed = g_thread_pool_push(_subject_pool, parser, &error);
  if(!pushed) _subject_pending--;
  g_mutex_unlock(&_subject_lock);
  if(!pushed)
  {
    _subject_fail(req, error ? error->message : "the subject queue failed");
    g_clear_error(&error);
    g_object_unref(parser);
  }
}

void subject_wait(void)
{
  g_mutex_lock(&_subject_lock);
  _subject_stopped = TRUE;
  GThreadPool *pool = _subject_pool;
  _subject_pool = NULL;
  g_mutex_unlock(&_subject_lock);
  if(pool) g_thread_pool_free(pool, FALSE, TRUE);
}
