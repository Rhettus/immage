// SPDX-License-Identifier: GPL-3.0-or-later
/*
    This file is part of Immage, built on darktable,
    Copyright (C) 2026 the Immage authors.

    Immage is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    Immage is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with Immage.  If not, see <http://www.gnu.org/licenses/>.
*/

#pragma once

#include <glib.h>
#include "common/image.h"

G_BEGIN_DECLS

#define IMMAGE_LENS_OVERRIDE_XMP "Xmp.immage.lensOverride"

void metadata_register_immage_namespace(void);

// whether the JPEG is the camera's own of the raw's shot, by the camera, the time taken
// and the firmware both name: an export of the raw names the program that made it
gboolean metadata_same_shot(const char *raw, const char *jpeg);

// what strip_metadata() takes out of an exported file
typedef enum strip_t
{
  STRIP_SERIALS = 1 << 0,     // the camera's, lens's and accessories' serial numbers, the owner's name
  STRIP_CAMERA = 1 << 1,      // the camera, lens and exposure settings, makernotes included
  STRIP_DESCRIPTION = 1 << 2, // the source's own title, description, creator and copyright, in EXIF, XMP and IPTC
  STRIP_KEYWORDS = 1 << 3,    // the source's own keywords and the names of people in the picture
  STRIP_HISTORY = 1 << 4,     // darktable's edit history in XMP; strip_jxl() only
  STRIP_LOCATION = 1 << 5,    // GPS and the names of places
  STRIP_LENS_OVERRIDE = 1 << 6, // the sidecar's private lens name; strip_jxl() only
} strip_t;

// takes out of an exported file what darktable's export flags cannot
// (src/common/metadata_export.h), and a shared DNG's recipe (recipe.h)
// whatever `what` says. the date taken and the orientation stay.
// A non-NULL detected_lens enables JPEG LensModel normalization,
// preferring lens_override, then usable source EXIF, then the detected name.
// detected_distance is in meters; finite positive values may fill a missing
// or unusable standard SubjectDistance value. NULL when done, else a message
// to g_free().
char *strip_metadata(const char *path, strip_t what, const char *detected_lens, const char *lens_override,
                     double detected_distance);

// the same for a JPEG XL, whose metadata boxes exiv2 cannot rewrite, the
// recipe included; also takes out the history and location the bits above
// name. Fails if a box is
// compressed. NULL when done, else a message to g_free()
char *strip_jxl(const char *path, strip_t what);

// puts an ICC profile into an exported JPEG, TIFF or WebP that has none:
// darktable's format writers embed it, then its EXIF writer reopens the file
// without reading its metadata and rewrites it without the profile
// (exif.cc, dt_exif_write_blob). NULL when done, else a message to g_free()
char *embed_profile(const char *path, const void *icc, size_t size);

// Merge export EXIF while preserving the rendered file's layout and color tags.
// `own_camera` keeps the file's Make and Model too: a converted positive is not
// its camera's raw. A file of the camera's own pixels passes FALSE, or its maker
// notes no longer decode.
// `preview`, a JPEG of `preview_len` bytes or NULL, becomes the file's EXIF
// thumbnail (IFD1), in the same rewrite
gboolean rendered_metadata(const char *path, const void *blob, int size, gboolean own_camera,
                           const void *preview, size_t preview_len);

// The same for a panorama of the camera's own pixels, with its first frame's EXIF:
// the source's Make and Model, and its maker notes less what they say of that one
// frame's framing and lens.
gboolean stitched_metadata(const char *path, const void *blob, int size, const void *preview, size_t preview_len);

// the marks of a shared DNG after an update: what its recipe now has, or its
// `base` already had. without a `base` marks are only added
gboolean enhance_marks(const char *path, const char *base, gboolean denoised, gboolean removed);

// Stamp the source orientation and raw denoise marker without replacing the
// generated DNG's existing metadata. orientation is darktable's flip bits.
// `src`, the raw denoised, gives its embedded lens correction where the
// source's own tags cannot follow into a DNG.
gboolean denoised_metadata(const char *path, int orientation, const dt_image_t *src);
// the metadata of a new shared DNG made from `source` (enhance.c)
gboolean enhance_metadata(const char *path, int orientation, const dt_image_t *src, const char *source,
                          const void *blob, int size, gboolean removed);

// The generative removal Apply derivative (design rev 4): the same source
// orientation stamp and embedded lens opcodes as denoised_metadata, but
// WITHOUT Xmp.darktable.neural_restore -- the destination keeps the source's
// complete history, raw denoise included. A distinct Immage provenance
// marker (Xmp.immage.generativeRemove) is written instead. Call it after
// rendered_metadata(), which preserves the generated DNG's calibration,
// layout and color tags. The source EXIF blob restores its original Make and
// Model so maker-note lens names still decode; this is only for native CFA
// output, never a camera-labelled rendered positive.
gboolean generative_remove_metadata(const char *path, int orientation, const dt_image_t *src,
                                    const void *blob, int size);

// Stamp a source orientation on a generated DNG while preserving its metadata.
gboolean dng_orientation_metadata(const char *path, int orientation);

// marks a sidecar's GPS as authoritative, including removed source fields
// missing returns bit 1 for coordinates and bit 2 for altitude, or 0 if unmanaged
gboolean location_sidecar_mark(const char *path);
int location_sidecar_missing(const char *path);

// TRUE when the sidecar `path` of a photo without history says nothing that
// `fresh`, one written for the same file as newly imported, does not
gboolean sidecar_adds_nothing(const char *path, const char *fresh);

// Camera body serial from standard EXIF/DNG or recognized maker notes; caller frees.
// The issue mask retains every bad source field, including on a cached reread;
// issue remains the last field for the existing log message.
enum {
  CAMERA_SOURCE_ISSUE_EXIF = 1u << 0,
  CAMERA_SOURCE_ISSUE_CAPTURE_TIME = 1u << 1,
  CAMERA_SOURCE_ISSUE_SUBSEC = 1u << 2,
  CAMERA_SOURCE_ISSUE_OFFSET = 1u << 3,
  CAMERA_SOURCE_ISSUE_SERIAL = 1u << 4
};
char *camera_body_serial(const char *path);
char *camera_source_metadata(const char *path, char **capture, char **offset, const char **issue, guint *issues);
gboolean metadata_text_valid(const char *text, gssize length);

G_END_DECLS
