// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The list behind the Lens Corrections lens menu. The lens module keeps its
// lfDatabase to itself (lens.cc, global data), so this loads one the way its
// init_global() does for Lensfun before 0.3.95, the only ones darktable
// builds with: the system database, then the copy bundled beside darktable's
// data directory.
#include "lenses.h"

#include <lensfun.h>

#include <ctype.h>
#include <math.h>
#include <mutex>
#include <string.h>

#include "common/darktable.h"
#include "common/file_location.h"

#define LENSES_STR_HELPER(x) #x
#define LENSES_STR(x) LENSES_STR_HELPER(x)

static lfDatabase *_db()
{
  static lfDatabase *db = nullptr;
  static std::once_flag once;
  std::call_once(once, []() {
    db = new lfDatabase;
    if(db->Load() == LF_NO_ERROR) return;
    char datadir[PATH_MAX] = { 0 };
    dt_loc_get_datadir(datadir, sizeof(datadir));
    GFile *file = g_file_parse_name(datadir);
    GFile *parent = g_file_get_parent(file);
    gchar *path = g_file_get_path(parent);
    g_object_unref(parent);
    g_object_unref(file);
#ifdef LF_MAX_DATABASE_VERSION
    gchar *versioned = g_build_filename(path, "lensfun", "version_" LENSES_STR(LF_MAX_DATABASE_VERSION), nullptr);
    g_free(db->HomeDataDir);
    db->HomeDataDir = g_strdup(versioned);
    g_free(versioned);
    if(db->Load() == LF_NO_ERROR)
    {
      g_free(path);
      return;
    }
#endif
    g_free(db->HomeDataDir);
    db->HomeDataDir = g_build_filename(path, "lensfun", nullptr);
    db->Load();
    g_free(path);
  });
  return db;
}

// darktable's lens types are numbered as Lensfun's
static int _geometry(const lfLens *lens)
{
  switch(lens->Type)
  {
    case LF_RECTILINEAR:
    case LF_FISHEYE:
    case LF_PANORAMIC:
    case LF_EQUIRECTANGULAR:
    case LF_FISHEYE_ORTHOGRAPHIC:
    case LF_FISHEYE_STEREOGRAPHIC:
    case LF_FISHEYE_EQUISOLID:
    case LF_FISHEYE_THOBY:
      return (int)lens->Type;
    default:
      return 0;
  }
}

// whether Lensfun will use the lens on a camera of crop factor `crop`: its
// FindLenses() drops a profile measured on a smaller sensor than the camera's
// (lfDatabase::MatchScore, 0.3.x: camera crop < lens crop x 0.96), as it does
// not cover the corners. A lens with no such profile corrects nothing there
static gboolean _covers(const lfLens *lens, float crop)
{
  return !(crop < lens->CropFactor * 0.96f);
}

unsigned lenses_hash(const char *model)
{
  unsigned h = 2166136261u;
  for(const unsigned char *c = (const unsigned char *)model; *c; c++) h = (h ^ *c) * 16777619u;
  h &= 0xffffffu;
  return h ? h : 1;
}

// the Generic camera nearest the photo's crop factor, within 6%; the caller
// holds plugin_threadsafe. The photo's factor is its camera's in the
// database, else the EXIF's. Lensfun's mount "Generic" takes every lens, and
// darktable's own lens menu stores such a camera the same way (lens.cc)
static gboolean _generic(lfDatabase *db, const char *cam_maker, const char *cam_model, float exif_crop,
                         char *model, size_t size, float *crop)
{
  float want = 0.0f;
  if(cam_model && *cam_model)
  {
    const lfCamera **cams = db->FindCamerasExt(cam_maker && *cam_maker ? cam_maker : nullptr, cam_model, 0);
    if(cams)
    {
      want = cams[0]->CropFactor;
      lf_free(cams);
    }
  }
  if(want <= 0.0f) want = exif_crop;
  if(!(want > 0.0f)) return FALSE;
  const lfCamera *best = nullptr;
  double dist = 0.0;
  const lfCamera *const *all = db->GetCameras();
  for(int i = 0; all && all[i]; i++)
  {
    // a multi-language string's first entry is its default, English name,
    // which darktable stores; lf_mlstr_get() would give the locale's
    const char *maker = (const char *)all[i]->Maker;
    if(!maker || g_strcmp0(maker, "Generic") || all[i]->CropFactor <= 0.0f) continue;
    const double d = fabs(log((double)all[i]->CropFactor / want));
    if(!best || d < dist) { best = all[i]; dist = d; }
  }
  if(!best || dist > log(1.06)) return FALSE;
  g_strlcpy(model, (const char *)best->Model, size);
  *crop = best->CropFactor;
  return TRUE;
}

gboolean lenses_generic(const char *cam_maker, const char *cam_model, float exif_crop,
                        char *model, size_t size, float *crop)
{
  lfDatabase *db = _db();
  dt_pthread_mutex_lock(&darktable.plugin_threadsafe);
  const gboolean ok = _generic(db, cam_maker, cam_model, exif_crop, model, size, crop);
  dt_pthread_mutex_unlock(&darktable.plugin_threadsafe);
  return ok;
}

gboolean lenses_fits(const char *cam_maker, const char *cam_model, const char *lens_model)
{
  return lenses_has_profile(cam_maker, cam_model, lens_model);
}

void lenses_list(const char *cam_maker, const char *cam_model, float exif_crop, lenses_cb cb, void *user)
{
  lfDatabase *db = _db();
  dt_pthread_mutex_lock(&darktable.plugin_threadsafe);
  char gmodel[128];
  float gcrop = 0.0f;
  const gboolean generic = _generic(db, cam_maker, cam_model, exif_crop, gmodel, sizeof gmodel, &gcrop);
  const lfLens **found = nullptr;
  if(cam_model && *cam_model)
  {
    const lfCamera **cams = db->FindCamerasExt(cam_maker && *cam_maker ? cam_maker : nullptr, cam_model, 0);
    if(cams)
    {
      found = db->FindLenses(cams[0], nullptr, nullptr, 0);
      lf_free(cams);
    }
  }
  if(found)
  {
    for(int i = 0; found[i]; i++) cb(lf_mlstr_get(found[i]->Maker), found[i]->Model, TRUE, user);
    lf_free(found);
    // the rest of the database, for the generic camera of the same crop
    // factor: the lenses with a profile it can use
    const lfLens *const *all = db->GetLenses();
    for(int i = 0; generic && all && all[i]; i++)
      if(_covers(all[i], gcrop)) cb(lf_mlstr_get(all[i]->Maker), all[i]->Model, FALSE, user);
  }
  else
  {
    // no known camera: without a generic one nothing is corrected, so every
    // lens is only offered for it
    const lfLens *const *all = db->GetLenses();
    for(int i = 0; all && all[i]; i++)
      if(!generic || _covers(all[i], gcrop)) cb(lf_mlstr_get(all[i]->Maker), all[i]->Model, !generic, user);
  }
  dt_pthread_mutex_unlock(&darktable.plugin_threadsafe);
}

void lenses_match(const char *cam_maker, const char *cam_model, const char *name, char *model, size_t size)
{
  if(!name || !*name) return;
  lfDatabase *db = _db();
  dt_pthread_mutex_lock(&darktable.plugin_threadsafe);
  const lfCamera **cams = cam_model && *cam_model
    ? db->FindCamerasExt(cam_maker && *cam_maker ? cam_maker : nullptr, cam_model, 0) : nullptr;
  const lfLens **found = db->FindLenses(cams ? cams[0] : nullptr, nullptr, name, 0);
  if(found)
  {
    g_strlcpy(model, found[0]->Model, size);
    lf_free(found);
  }
  if(cams) lf_free(cams);
  dt_pthread_mutex_unlock(&darktable.plugin_threadsafe);
}

gboolean lenses_has_profile(const char *cam_maker, const char *cam_model, const char *name)
{
  if(!name || !*name || !cam_model || !*cam_model) return FALSE;
  lfDatabase *db = _db();
  dt_pthread_mutex_lock(&darktable.plugin_threadsafe);
  const lfCamera **cams = db->FindCamerasExt(cam_maker && *cam_maker ? cam_maker : nullptr, cam_model, 0);
  const lfLens **found = cams ? db->FindLenses(cams[0], nullptr, name, 0) : nullptr;
  const gboolean ok = found != nullptr;
  if(found) lf_free(found);
  if(cams) lf_free(cams);
  dt_pthread_mutex_unlock(&darktable.plugin_threadsafe);
  return ok;
}

gboolean lenses_corrects(const char *cam_maker, const char *cam_model, const char *name)
{
  if(!cam_model || !*cam_model) return FALSE;
  lfDatabase *db = _db();
  dt_pthread_mutex_lock(&darktable.plugin_threadsafe);
  const lfCamera **cams = db->FindCamerasExt(cam_maker && *cam_maker ? cam_maker : nullptr, cam_model, 0);
  const lfLens **found = cams ? db->FindLenses(cams[0], nullptr, name ? name : "", 0) : nullptr;
  if(!found && cams && islower(cams[0]->Mount[0])) found = db->FindLenses(cams[0], nullptr, "", 0);
  const gboolean ok = found != nullptr;
  if(found) lf_free(found);
  if(cams) lf_free(cams);
  dt_pthread_mutex_unlock(&darktable.plugin_threadsafe);
  return ok;
}

gboolean lenses_find(unsigned hash, char *model, size_t size, int *geom)
{
  lfDatabase *db = _db();
  gboolean ok = FALSE;
  dt_pthread_mutex_lock(&darktable.plugin_threadsafe);
  const lfLens *const *all = db->GetLenses();
  for(int i = 0; all && all[i] && !ok; i++)
    if(lenses_hash(all[i]->Model) == hash)
    {
      g_strlcpy(model, all[i]->Model, size);
      *geom = _geometry(all[i]);
      ok = TRUE;
    }
  dt_pthread_mutex_unlock(&darktable.plugin_threadsafe);
  return ok;
}
