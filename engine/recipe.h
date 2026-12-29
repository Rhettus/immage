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

// the recipe of a shared AI denoise and generative removal DNG: what its
// pixels were made from, kept inside the file so the two cannot disagree.
// it is a private tag in the DNG's first IFD, not XMP: darktable copies a
// source's XMP into its exports, and one too large for a JPEG segment makes
// it drop all of the export's XMP and leave the location in
// (exif.cc, dt_exif_xmp_attach_export)
//
// the tag's bytes are RECIPE_MAGIC, its NUL included, then UTF-8 JSON:
//   { "version": 1,
//     "base": { "name": string, "size": bytes, "sha256": 64 hex digits },
//     "denoise": null | { "model": string, "strength": 0..1,
//                          "detail": 0..1, left out when 0 },
//     "removals": [ { "id": string, "model": string,
//                     "box": [ x, y, width, height ],
//                     "mask": base64 of an 8-bit gray PNG of the box } ] }
// box and mask are on the native sensor grid

#pragma once

#include <glib.h>
#include <json-glib/json-glib.h>
#include <stdint.h>

G_BEGIN_DECLS

#define RECIPE_TAG 0xfa17
#define RECIPE_TAG_KEY "Exif.Image.0xfa17"
#define RECIPE_MAGIC "immage.enhance"
#define RECIPE_VERSION 1
#define RECIPE_MAX_BYTES (1024 * 1024) // of JSON, the magic not counted

typedef enum recipe_status_t
{
  RECIPE_OK,
  RECIPE_NONE,       // the file has no recipe
  RECIPE_MALFORMED,
  RECIPE_TOO_LARGE,
  RECIPE_NEWER,      // a later version's; never rewritten
  RECIPE_IO_ERROR,   // the file cannot be read or written
} recipe_status_t;

// validates `length` bytes of recipe JSON. `recipe`, when not NULL, receives
// the object on RECIPE_OK (json_object_unref it), else NULL. every other
// status sets `err` (g_free it)
recipe_status_t recipe_parse(const char *json, size_t length, JsonObject **recipe, char **err);

// the recipe in the DNG at `path`, as recipe_parse() gives it
recipe_status_t recipe_read(const char *path, JsonObject **recipe, char **err);

// the box of one of a parsed recipe's masks as `width` * `height` gray bytes
// (g_free), or NULL when the PNG is not as Immage writes it
uint8_t *recipe_mask_decode(const char *base64, int width, int height);

// writes `recipe` into the DNG at `path`, and Xmp.darktable.neural_restore
// when its denoise is set. meant for a temp file not yet published: exiv2
// rewrites the file. refuses, leaving the file alone, an invalid or oversized
// `recipe` and a file whose own recipe this version cannot read
recipe_status_t recipe_write(const char *path, JsonObject *recipe, char **err);

G_END_DECLS
