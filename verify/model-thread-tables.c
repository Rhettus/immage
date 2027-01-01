/* SPDX-License-Identifier: GPL-3.0-or-later
   Stands in for what ONNX Runtime does on CPUs with SME (Apple M4): a model
   run leaves tables to its thread, which only the thread's end frees. Loaded
   into the engine with LD_PRELOAD by model-idle-release.py; it logs how many
   threads still have some. darktable and the engine both look ONNX Runtime up
   with g_module_symbol, so every run comes through here. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <onnxruntime_c_api.h>

static pthread_key_t key;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static atomic_int left;
static const OrtApiBase *real_base;
static OrtStatus *(ORT_API_CALL *real_run)(OrtSession *, const OrtRunOptions *, const char *const *,
                                           const OrtValue *const *, size_t, const char *const *, size_t, OrtValue **);

static void ended(void *data)
{
  (void)data;
  fprintf(stderr, "[tables] a thread ended, left %d\n", atomic_fetch_sub(&left, 1) - 1);
}

static void init(void) { pthread_key_create(&key, ended); }

static OrtStatus *ORT_API_CALL run(OrtSession *s, const OrtRunOptions *o, const char *const *in, const OrtValue *const *iv,
                                   size_t ni, const char *const *on, size_t no, OrtValue **ov)
{
  pthread_once(&once, init);
  if(!pthread_getspecific(key))
  {
    pthread_setspecific(key, &key);
    fprintf(stderr, "[tables] a model on a thread, left %d\n", atomic_fetch_add(&left, 1) + 1);
  }
  return real_run(s, o, in, iv, ni, on, no, ov);
}

static const OrtApi *ORT_API_CALL get_api(uint32_t version)
{
  static struct { const OrtApi *real; OrtApi mine; } apis[8];
  const OrtApi *real = real_base->GetApi(version), *mine = real;
  pthread_mutex_lock(&lock);
  for(int i = 0; real && i < 8; i++)
  {
    if(apis[i].real && apis[i].real != real) continue;
    if(!apis[i].real)
    {
      memcpy(&apis[i].mine, real, sizeof(OrtApi));
      real_run = real->Run;
      apis[i].mine.Run = run;
      apis[i].real = real;
    }
    mine = &apis[i].mine;
    break;
  }
  pthread_mutex_unlock(&lock);
  return mine;
}

static const OrtApiBase *ORT_API_CALL get_base(void)
{
  static OrtApiBase mine;
  mine = *real_base;
  mine.GetApi = get_api;
  return &mine;
}

int g_module_symbol(void *module, const char *name, void **symbol)
{
  static int (*next)(void *, const char *, void **);
  if(!next) next = (int (*)(void *, const char *, void **))dlsym(RTLD_NEXT, "g_module_symbol");
  const int ok = next(module, name, symbol);
  if(ok && *symbol && !strcmp(name, "OrtGetApiBase"))
  {
    real_base = ((const OrtApiBase *(*)(void))*symbol)();
    *symbol = (void *)get_base;
  }
  return ok;
}
