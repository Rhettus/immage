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

// reading and writing the shared DNG's recipe (recipe.h)

#include <cmath>
#include <cstring>
#include <string>
#include <vector>

// as exif.cc includes it (XCode 15.2)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wshadow"
#include <exiv2/exiv2.hpp>
#pragma GCC diagnostic pop

#include "common/darktable.h"
#include "recipe.h"

#include <zlib.h>

// a recipe nests four deep. json-glib's parser recurses per level, so a
// file's JSON is checked before it gets there
#define _MAX_DEPTH 16

namespace
{
// darktable's exiv2 calls hold this lock (exif.cc's Lock)
class _lock
{
public:
  _lock() { dt_pthread_mutex_lock(&darktable.exiv2_threadsafe); }
  ~_lock() { dt_pthread_mutex_unlock(&darktable.exiv2_threadsafe); }
};
}

static auto _open(const char *path)
{
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
  gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
  auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
  g_free(wide);
#else
  auto image = Exiv2::ImageFactory::open(path);
#endif
  image->readMetadata();
  return image;
}

static recipe_status_t _fail(const recipe_status_t status, char **err, const char *what)
{
  *err = g_strdup(what);
  return status;
}

static bool _too_deep(const char *json, const size_t length)
{
  int depth = 0;
  bool quoted = false;
  for(size_t i = 0; i < length; i++)
  {
    const char c = json[i];
    if(quoted)
    {
      if(c == '\\') i++;
      else if(c == '"') quoted = false;
    }
    else if(c == '"') quoted = true;
    else if(c == '{' || c == '[')
    {
      if(++depth > _MAX_DEPTH) return true;
    }
    else if(c == '}' || c == ']') depth--;
  }
  return false;
}

static JsonNode *_member(JsonObject *object, const char *name)
{
  return json_object_has_member(object, name) ? json_object_get_member(object, name) : NULL;
}

static JsonObject *_object(JsonNode *node)
{
  return node && JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
}

static const char *_string(JsonObject *object, const char *name)
{
  JsonNode *node = _member(object, name);
  if(!node || !JSON_NODE_HOLDS_VALUE(node) || json_node_get_value_type(node) != G_TYPE_STRING) return NULL;
  const char *value = json_node_get_string(node);
  return value && *value ? value : NULL;
}

static bool _integer(JsonNode *node, gint64 *value)
{
  if(!node || !JSON_NODE_HOLDS_VALUE(node) || json_node_get_value_type(node) != G_TYPE_INT64) return false;
  *value = json_node_get_int(node);
  return true;
}

static bool _sha256(const char *hex)
{
  return hex && strlen(hex) == 64 && strspn(hex, "0123456789abcdef") == 64;
}

// the mask's PNG: signature, an IHDR of the box's size in 8-bit gray, and the
// closing IEND, so a cut-off mask is not accepted
static bool _mask(const char *base64, const gint64 width, const gint64 height)
{
  if(!base64) return false;
  gsize size = 0;
  g_autofree guchar *png = g_base64_decode(base64, &size);
  static const guchar head[16] = { 0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 0, 0, 13, 'I', 'H', 'D', 'R' };
  static const guchar end[12] = { 0, 0, 0, 0, 'I', 'E', 'N', 'D', 0xae, 0x42, 0x60, 0x82 };
  if(!png || size < 33 + sizeof(end) || memcmp(png, head, sizeof(head))
     || memcmp(png + size - sizeof(end), end, sizeof(end))) return false;
  const auto be32 = [&](const int at) {
    return (gint64)png[at] << 24 | (gint64)png[at + 1] << 16 | (gint64)png[at + 2] << 8 | png[at + 3];
  };
  return be32(16) == width && be32(20) == height && png[24] == 8 && png[25] == 0;
}

static const char *_invalid(JsonObject *root)
{
  JsonObject *base = _object(_member(root, "base"));
  gint64 size = 0;
  if(!base || !_string(base, "name") || !_integer(_member(base, "size"), &size) || size <= 0
     || !_sha256(_string(base, "sha256")))
    return "the recipe's base is not a name, size and SHA-256";

  JsonNode *node = _member(root, "denoise");
  if(!node) return "the recipe has no denoise entry";
  if(!JSON_NODE_HOLDS_NULL(node))
  {
    JsonObject *denoise = _object(node);
    JsonNode *strength = denoise ? _member(denoise, "strength") : NULL;
    const GType type = strength && JSON_NODE_HOLDS_VALUE(strength) ? json_node_get_value_type(strength)
                                                                   : G_TYPE_INVALID;
    const double value = type == G_TYPE_DOUBLE || type == G_TYPE_INT64 ? json_node_get_double(strength) : -1.0;
    if(!denoise || !_string(denoise, "model") || !std::isfinite(value) || value < 0.0 || value > 1.0)
      return "the recipe's denoise is not a model and a strength from 0 to 1";
    JsonNode *detail = _member(denoise, "detail");
    if(detail)
    {
      const GType kind = JSON_NODE_HOLDS_VALUE(detail) ? json_node_get_value_type(detail) : G_TYPE_INVALID;
      const double back = kind == G_TYPE_DOUBLE || kind == G_TYPE_INT64 ? json_node_get_double(detail) : -1.0;
      if(!std::isfinite(back) || back < 0.0 || back > 1.0) return "the recipe's denoise detail is not from 0 to 1";
    }
  }

  node = _member(root, "removals");
  if(!node || !JSON_NODE_HOLDS_ARRAY(node)) return "the recipe has no list of removals";
  JsonArray *removals = json_node_get_array(node);
  g_autoptr(GHashTable) ids = g_hash_table_new(g_str_hash, g_str_equal);
  for(guint i = 0; i < json_array_get_length(removals); i++)
  {
    JsonObject *removal = _object(json_array_get_element(removals, i));
    if(!removal || !_string(removal, "id") || !_string(removal, "model"))
      return "a removal is missing its id or model";
    if(!g_hash_table_add(ids, (gpointer)_string(removal, "id"))) return "two removals have the same id";
    JsonNode *box = _member(removal, "box");
    JsonArray *sides = box && JSON_NODE_HOLDS_ARRAY(box) ? json_node_get_array(box) : NULL;
    gint64 v[4] = { 0 };
    if(!sides || json_array_get_length(sides) != 4) return "a removal's box is not four numbers";
    for(int k = 0; k < 4; k++)
      if(!_integer(json_array_get_element(sides, k), &v[k]) || v[k] < (k < 2 ? 0 : 1) || v[k] > G_MAXINT32)
        return "a removal's box is out of range";
    if(!_mask(_string(removal, "mask"), v[2], v[3])) return "a removal's mask is not an 8-bit PNG of its box";
  }
  return NULL;
}

uint8_t *recipe_mask_decode(const char *base64, const int width, const int height)
{
  if(width < 1 || height < 1 || !_mask(base64, width, height)) return NULL;
  gsize size = 0;
  g_autofree guchar *png = g_base64_decode(base64, &size);
  // the IDAT chunks' bytes, one zlib stream
  g_autoptr(GByteArray) packed = g_byte_array_new();
  for(size_t at = 8; at + 12 <= size;)
  {
    const size_t length = (size_t)png[at] << 24 | (size_t)png[at + 1] << 16 | (size_t)png[at + 2] << 8 | png[at + 3];
    if(length > size - at - 12) return NULL;
    if(!memcmp(png + at + 4, "IDAT", 4)) g_byte_array_append(packed, png + at + 8, length);
    at += 12 + length;
  }
  // each row behind its filter byte
  const size_t row = (size_t)width + 1;
  uLongf raw_size = row * height;
  uint8_t *raw = (uint8_t *)g_try_malloc(raw_size);
  if(!raw || uncompress(raw, &raw_size, packed->data, packed->len) != Z_OK || raw_size != row * height)
  {
    g_free(raw);
    return NULL;
  }
  // unfiltered rows only, as written (enhance.c, _mask_png); closed up in place
  for(int y = 0; y < height; y++)
  {
    if(raw[y * row])
    {
      g_free(raw);
      return NULL;
    }
    memmove(raw + (size_t)y * width, raw + y * row + 1, width);
  }
  return raw;
}

recipe_status_t recipe_parse(const char *json, const size_t length, JsonObject **recipe, char **err)
{
  if(recipe) *recipe = NULL;
  if(length > RECIPE_MAX_BYTES) return _fail(RECIPE_TOO_LARGE, err, "the recipe is larger than 1 MiB");
  if(!length || !g_utf8_validate(json, length, NULL))
    return _fail(RECIPE_MALFORMED, err, "the recipe is not UTF-8 text");
  if(_too_deep(json, length)) return _fail(RECIPE_MALFORMED, err, "the recipe is nested too deeply");

  g_autoptr(JsonParser) parser = json_parser_new();
  if(!json_parser_load_from_data(parser, json, length, NULL))
    return _fail(RECIPE_MALFORMED, err, "the recipe is not JSON");
  JsonObject *root = _object(json_parser_get_root(parser));
  gint64 version = 0;
  if(!root || !_integer(_member(root, "version"), &version) || version < 1)
    return _fail(RECIPE_MALFORMED, err, "the recipe has no version");
  // before anything else: a later version may hold nothing this one expects
  if(version > RECIPE_VERSION)
    return _fail(RECIPE_NEWER, err, "the recipe was written by a newer version of Immage");
  const char *why = _invalid(root);
  if(why) return _fail(RECIPE_MALFORMED, err, why);
  if(recipe) *recipe = json_object_ref(root);
  return RECIPE_OK;
}

static recipe_status_t _from_exif(const Exiv2::ExifData &exif, JsonObject **recipe, char **err)
{
  if(recipe) *recipe = NULL;
  const auto found = exif.findKey(Exiv2::ExifKey(RECIPE_TAG_KEY));
  if(found == exif.end()) return _fail(RECIPE_NONE, err, "the file has no recipe");
  const size_t size = found->size(), magic = sizeof(RECIPE_MAGIC);
  if(size > magic + RECIPE_MAX_BYTES) return _fail(RECIPE_TOO_LARGE, err, "the recipe is larger than 1 MiB");
  std::vector<Exiv2::byte> bytes(size);
  if(size) found->copy(bytes.data(), Exiv2::littleEndian);
  if(size < magic || memcmp(bytes.data(), RECIPE_MAGIC, magic))
    return _fail(RECIPE_MALFORMED, err, "the file's recipe tag is not a recipe");
  return recipe_parse((const char *)bytes.data() + magic, size - magic, recipe, err);
}

recipe_status_t recipe_read(const char *path, JsonObject **recipe, char **err)
{
  if(recipe) *recipe = NULL;
  try
  {
    _lock lock;
    auto image = _open(path);
    return _from_exif(image->exifData(), recipe, err);
  }
  catch(const std::exception &e)
  {
    *err = g_strdup_printf("cannot read the recipe in '%s': %s", path, e.what());
    return RECIPE_IO_ERROR;
  }
}

recipe_status_t recipe_write(const char *path, JsonObject *recipe, char **err)
{
  g_autoptr(JsonGenerator) generator = json_generator_new();
  g_autoptr(JsonNode) root = json_node_new(JSON_NODE_OBJECT);
  json_node_set_object(root, recipe);
  json_generator_set_root(generator, root);
  gsize length = 0;
  g_autofree char *json = json_generator_to_data(generator, &length);
  // the reader's checks, so nothing is written that would not be read back
  recipe_status_t status = recipe_parse(json, length, NULL, err);
  if(status != RECIPE_OK) return status;

  try
  {
    _lock lock;
    auto image = _open(path);
    Exiv2::ExifData &exif = image->exifData();
    char *why = NULL;
    status = _from_exif(exif, NULL, &why);
    if(status != RECIPE_OK && status != RECIPE_NONE)
    {
      *err = why;
      return status;
    }
    g_free(why);

    std::string bytes(RECIPE_MAGIC, sizeof(RECIPE_MAGIC));
    bytes.append(json, length);
    Exiv2::DataValue value(Exiv2::undefined);
    value.read((const Exiv2::byte *)bytes.data(), bytes.size(), Exiv2::littleEndian);
    exif[RECIPE_TAG_KEY] = value;
    // never removed: a base that was denoised before stays so
    if(!json_node_is_null(json_object_get_member(recipe, "denoise")))
      image->xmpData()["Xmp.darktable.neural_restore"] = "raw-denoise";
    image->writeMetadata();
    return RECIPE_OK;
  }
  catch(const std::exception &e)
  {
    *err = g_strdup_printf("cannot write the recipe to '%s': %s", path, e.what());
    return RECIPE_IO_ERROR;
  }
}
