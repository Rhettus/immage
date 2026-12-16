// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Lensfun lenses Lens Corrections can be pointed at, read from the same
// database the lens module loads (lenses.cc)
#pragma once

#include <glib.h>

#ifdef __cplusplus
extern "C" {
#endif

// a lens's name as a number the front end keeps in an edit: 24 bits, never 0
unsigned lenses_hash(const char *model);

// called once per lens: its maker and model, and whether the lens fits the
// photo's camera (else it is listed for a generic camera, "other mounts")
typedef void (*lenses_cb)(const char *maker, const char *model, gboolean fits, void *user);

// the lenses that fit the camera (its maker and model as the EXIF names
// them) with fits TRUE, then, when lenses_generic() has a camera for the
// photo, every other lens with a profile measured on a sensor at least as
// large as the photo's, with fits FALSE. A camera not in the database lists
// every lens: fits TRUE, or, when a generic camera is available, those same
// lenses with fits FALSE
void lenses_list(const char *cam_maker, const char *cam_model, float exif_crop, lenses_cb cb, void *user);

// the Lensfun "Generic" camera nearest the photo's crop factor (the database
// camera's, else `exif_crop`), within 6%: its model and crop factor, as
// darktable's own lens menu stores them. Its mount takes any lens, so a lens
// listed only for other mounts corrects through it
gboolean lenses_generic(const char *cam_maker, const char *cam_model, float exif_crop,
                        char *model, size_t size, float *crop);

// whether the camera is in the database and a lens of that name fits it
gboolean lenses_fits(const char *cam_maker, const char *cam_model, const char *lens_model);

// the database's name for a lens as the EXIF names it, found as the lens
// module finds it for the camera; `model` is left alone when none matches
void lenses_match(const char *cam_maker, const char *cam_model, const char *name, char *model, size_t size);

// whether the database has a profile for the camera and the lens as the lens
// module looks it up: the camera is known and a lens of that name fits it
gboolean lenses_has_profile(const char *cam_maker, const char *cam_model, const char *name);

// whether the lens module will find a profile to correct with: as
// lenses_has_profile, and like the module a fixed-lens camera whose name
// matches nothing tries again with no lens name (lens.cc, commit_params)
gboolean lenses_corrects(const char *cam_maker, const char *cam_model, const char *name);

// the lens whose lenses_hash() is `hash`, among all of them; its model is
// copied to `model` and darktable's target geometry to `geom`
gboolean lenses_find(unsigned hash, char *model, size_t size, int *geom);

#ifdef __cplusplus
}
#endif
