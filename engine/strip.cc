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

// what darktable's export flags cannot leave out of an exported file:
// its EXIF is the source's, less thumbnails and the raw's own layout
// (dt_exif_read_blob(), src/common/exif.cc), so serial numbers in the
// standard tags, the DNG tags, XMP and the makernotes all reach the file,
// and so do a title or keywords another program wrote into the EXIF

#include <cstring>
#include <cmath>
#include <cstdint>
#include <limits>
#include <stdexcept>
#include <string>
#include <map>
#include <memory>
#include <algorithm>
#include <initializer_list>
#include <utility>
#include <vector>
#include <glib/gstdio.h>
#include "common/image.h"

// as exif.cc includes it (XCode 15.2)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wshadow"
#include <exiv2/exiv2.hpp>
#pragma GCC diagnostic pop

#include "common/darktable.h"
#include "common/datetime.h"
#include "recipe.h"
#include "strip.h"

// exif.cc: the photo's metadata, from the start of the file alone where its
// format allows. holds darktable's exiv2 lock only while it parses
std::unique_ptr<Exiv2::Image> dt_exif_open_metadata(const char *path);

// darktable's exiv2 calls hold this lock (exif.cc's Lock): exiv2 is not
// safe to call from two threads, and the engine's prefetch reads raws on
// its own threads
namespace
{
class _lock
{
public:
  _lock() { dt_pthread_mutex_lock(&darktable.exiv2_threadsafe); }
  ~_lock() { dt_pthread_mutex_unlock(&darktable.exiv2_threadsafe); }
};
}

void metadata_register_immage_namespace(void)
{
  _lock lock;
  Exiv2::XmpProperties::registerNs("https://github.com/Rhettus/immage/ns/1.0/", "immage");
}

static bool _contains(const std::string &s, const char *needle)
{
  return s.find(needle) != std::string::npos;
}

static bool _starts(const std::string &s, const char *start)
{
  return s.rfind(start, 0) == 0;
}

static bool _one_of(const std::string &s, const std::initializer_list<const char *> names)
{
  return std::any_of(names.begin(), names.end(), [&s](const char *name) { return s == name; });
}

// a serial number or an owner's name, by tag name: the cameras name them
// SerialNumber, InternalSerialNumber, LensSerialNumber, SerialNO, OwnerName,
// CameraOwnerName, ...
static bool _personal(const std::string &tag)
{
  std::string t(tag);
  for(char &c : t) c = g_ascii_tolower(c);
  return _contains(t, "serial") || _contains(t, "ownername");
}

// Sony keeps its serial number in an enciphered block, 0x9050, that exiv2
// does not decode (ExifTool's Sony Tag9050, InternalSerialNumber at 0x88).
// the rest of it is the camera's own bookkeeping, shutter count included
static bool _personal_exif(const Exiv2::Exifdatum &d)
{
  return _personal(d.tagName()) || (d.tag() == 0x9050 && d.groupName().rfind("Sony", 0) == 0);
}

// the camera, lens and exposure settings: of Exif.Photo, only the dates
// and the image's own layout stay. the GPS tags, in a group of their own,
// are left to darktable's location flag
static bool _camera_exif(const Exiv2::Exifdatum &d)
{
  const std::string group = d.groupName();
  const std::string tag = d.tagName();
  if(Exiv2::ExifTags::isMakerGroup(group) || group == "MakerNote") return true;
  if(group == "Image")
    return tag == "Make" || tag == "Model" || tag == "UniqueCameraModel" || tag == "LocalizedCameraModel"
           || tag == "CameraSerialNumber"
           || tag == "LensInfo" || tag == "ExposureTime" || tag == "FNumber" || tag == "ExposureProgram"
           || tag == "ISOSpeedRatings" || tag == "ExposureBiasValue" || tag == "MeteringMode"
           || tag == "Flash" || tag == "FocalLength";
  if(group == "Photo")
    return !(g_str_has_prefix(tag.c_str(), "DateTime") || g_str_has_prefix(tag.c_str(), "OffsetTime")
             || g_str_has_prefix(tag.c_str(), "SubSecTime") || tag == "ColorSpace" || tag == "Gamma"
             || tag == "PixelXDimension" || tag == "PixelYDimension" || tag == "ExifVersion"
             || tag == "FlashpixVersion" || tag == "ComponentsConfiguration" || tag == "UserComment"
             || tag == "InteroperabilityTag");
  return false;
}

static bool _camera_xmp(const Exiv2::Xmpdatum &d)
{
  const std::string prefix = d.groupName();
  const std::string tag = d.tagName();
  if(prefix == "aux" || prefix == "exifEX") return true;
  if(prefix == "tiff") return tag == "Make" || tag == "Model";
  // Lightroom's record of the camera and lens its profile was made for
  if(prefix == "photoshop") return _starts(tag, "CameraProfiles");
  if(prefix == "crs") return _starts(tag, "LensProfile") || _starts(tag, "CameraProfile");
  if(prefix == "MicrosoftPhoto") return _starts(tag, "Camera") || _starts(tag, "Lens") || _starts(tag, "Flash");
  if(prefix == "exif")
    return !(g_str_has_prefix(tag.c_str(), "DateTime") || g_str_has_prefix(tag.c_str(), "GPS")
             || tag == "ColorSpace" || tag == "PixelXDimension" || tag == "PixelYDimension"
             || tag == "ExifVersion" || tag == "FlashpixVersion" || tag == "ComponentsConfiguration"
             || tag == "UserComment");
  return false;
}

// the source's own text fields, which darktable's DT_META_METADATA does
// not reach: it decides only what darktable writes
static bool _description_exif(const std::string &tag)
{
  return tag == "ImageDescription" || tag == "Artist" || tag == "Copyright" || tag == "XPTitle"
         || tag == "XPComment" || tag == "XPAuthor" || tag == "XPSubject" || tag == "UserComment"
         || tag == "ImageTitle" || tag == "Photographer" || tag == "ImageEditor";
}

static bool _description_xmp(const Exiv2::Xmpdatum &d)
{
  const std::string prefix = d.groupName();
  const std::string tag = d.tagName();
  if(prefix == "dc")
    return _one_of(tag, { "title", "description", "creator", "rights", "contributor", "publisher" });
  if(prefix == "xmpRights" || prefix == "plus") return true;
  if(prefix == "tiff") return _one_of(tag, { "ImageDescription", "Artist", "Copyright" });
  if(prefix == "exif") return tag == "UserComment";
  if(prefix == "photoshop")
    return _one_of(tag, { "Headline", "Credit", "Source", "Instructions", "AuthorsPosition", "CaptionWriter",
                          "TransmissionReference" });
  if(prefix == "acdsee") return _one_of(tag, { "caption", "author", "notes" });
  if(prefix == "digiKam") return _starts(tag, "Captions");
  if(prefix == "mediapro" || prefix == "expressionmedia") return tag == "Event";
  // exiv2's names for the prefixes Iptc4xmpCore and Iptc4xmpExt
  if(prefix == "iptc")
    return _starts(tag, "CreatorContactInfo") || _starts(tag, "AltText") || _starts(tag, "ExtDescr");
  return prefix == "iptcExt" && (_starts(tag, "Event") || _starts(tag, "ArtworkOrObject"));
}

static bool _keywords_exif(const std::string &tag)
{
  return tag == "XPKeywords";
}

static bool _keywords_xmp(const Exiv2::Xmpdatum &d)
{
  const std::string prefix = d.groupName();
  const std::string tag = d.tagName();
  // each program's own list, and the names of the people in the picture
  if(_one_of(prefix, { "lr", "mwg-kw", "mwg-rs", "acdsee-rs", "MP", "ics" })) return true;
  if(prefix == "dc") return tag == "subject";
  if(prefix == "digiKam") return tag == "TagsList";
  if(prefix == "MicrosoftPhoto") return _starts(tag, "LastKeyword");
  if(prefix == "mediapro" || prefix == "expressionmedia") return tag == "CatalogSets" || tag == "People";
  if(prefix == "acdsee") return tag == "keywords" || tag == "categories";
  if(prefix == "photoshop") return tag == "Category" || tag == "SupplementalCategories";
  if(prefix == "iptc") return _one_of(tag, { "SubjectCode", "Scene", "IntellectualGenre" });
  return prefix == "iptcExt" && (_starts(tag, "PersonInImage") || _starts(tag, "AboutCvTerm"));
}

// the place, as coordinates or as a name
static bool _location_xmp(const Exiv2::Xmpdatum &d)
{
  const std::string prefix = d.groupName();
  const std::string tag = d.tagName();
  if(prefix == "exif") return _starts(tag, "GPS");
  if(prefix == "dc") return tag == "coverage";
  if(prefix == "photoshop") return _one_of(tag, { "City", "State", "Country" });
  if(prefix == "iptc") return tag == "Location" || tag == "CountryCode";
  if(prefix == "mediapro" || prefix == "expressionmedia") return tag == "Location";
  return prefix == "iptcExt"
         && (_starts(tag, "Location")
             || _one_of(tag, { "City", "CountryCode", "CountryName", "ProvinceState", "Sublocation", "WorldRegion" }));
}

// IPTC, which darktable copies from the source whatever its flags say
static bool _iptc_out(const Exiv2::Iptcdatum &d, const strip_t what)
{
  const std::string tag = d.tagName();
  if((what & STRIP_DESCRIPTION)
     && _one_of(tag, { "ObjectName", "Headline", "Caption", "RasterizedCaption", "Byline", "BylineTitle", "Credit",
                       "Source", "Copyright", "Contact", "Writer", "SpecialInstructions", "TransmissionReference" }))
    return true;
  if((what & STRIP_KEYWORDS) && _one_of(tag, { "Keywords", "Subject", "Category", "SuppCategory" })) return true;
  return (what & STRIP_LOCATION)
         && _one_of(tag, { "City", "SubLocation", "ProvinceState", "CountryCode", "CountryName", "LocationCode",
                           "LocationName" });
}

// a TIFF's XMP and IPTC again, undecoded, as tags of its EXIF. exiv2 writes
// them anew from what is left when the file is a TIFF
static bool _packet(const Exiv2::Exifdatum &d)
{
  return d.groupName() == "Image" && (d.tag() == 0x02bc || d.tag() == 0x83bb || d.tag() == 0x8649);
}

// a shared DNG's recipe (recipe.h), which darktable copies into an export's
// EXIF when it is small enough. it leaves every export
static bool _recipe(const Exiv2::Exifdatum &d)
{
  return d.tag() == RECIPE_TAG && !Exiv2::ExifTags::isMakerGroup(d.groupName());
}

// for a format exiv2 cannot read, whether its bytes hold a recipe. TRUE too
// when the file cannot be read to tell
static bool _holds_recipe(const char *path)
{
  g_autoptr(GMappedFile) file = g_mapped_file_new(path, FALSE, NULL);
  if(!file) return true;
  const char *bytes = g_mapped_file_get_contents(file);
  const size_t size = g_mapped_file_get_length(file);
  const char *end = bytes + size, *magic = RECIPE_MAGIC;
  return std::search(bytes, end, magic, magic + sizeof(RECIPE_MAGIC)) != end;
}

static bool _exif_out(const Exiv2::Exifdatum &d, const strip_t what)
{
  return _recipe(d) || (what && _packet(d)) || ((what & STRIP_LOCATION) && d.groupName() == "GPSInfo")
         || ((what & STRIP_SERIALS) && _personal_exif(d)) || ((what & STRIP_CAMERA) && _camera_exif(d))
         || ((what & STRIP_DESCRIPTION) && _description_exif(d.tagName()))
         || ((what & STRIP_KEYWORDS) && _keywords_exif(d.tagName()));
}

static bool _xmp_out(const Exiv2::Xmpdatum &d, const strip_t what)
{
  return d.key() == IMMAGE_LENS_OVERRIDE_XMP
         || ((what & STRIP_SERIALS) && _personal(d.tagName())) || ((what & STRIP_CAMERA) && _camera_xmp(d))
         || ((what & STRIP_DESCRIPTION) && _description_xmp(d))
         || ((what & STRIP_KEYWORDS) && _keywords_xmp(d)) || ((what & STRIP_LOCATION) && _location_xmp(d));
}

static bool _usable_lens_name(const char *name)
{
  g_autofree char *clean = g_ascii_strdown(name, -1);
  g_strstrip(clean);
  if(!*clean || !strcmp(clean, "n/a") || !strcmp(clean, "none") || !strcmp(clean, "unknown")
     || !strcmp(clean, "(unknown)") || !strcmp(clean, "other lens") || !strcmp(clean, "manual lens")
     || g_str_has_prefix(clean, "unknown lens") || g_str_has_prefix(clean, "unknown (")
     || g_str_has_prefix(clean, "no lens"))
    return false;
  if(g_str_has_prefix(clean, "0x") && clean[2] && strspn(clean + 2, "0123456789abcdef") == strlen(clean + 2))
    return false;
  return strspn(clean, "0123456789 .-+()/") != strlen(clean);
}

static bool _jpeg_lens_model(Exiv2::ExifData &exif, const char *detected, const char *override)
{
  const Exiv2::ExifKey key("Exif.Photo.LensModel");
  auto source = exif.findKey(key);
  if(override && *override)
  {
    if(source != exif.end() && source->toString() == override) return false;
    exif[key.key()] = override;
    return true;
  }
  if(source != exif.end() && _usable_lens_name(source->toString().c_str())) return false;
  if(_usable_lens_name(detected))
  {
    exif[key.key()] = detected;
    return true;
  }
  if(source == exif.end()) return false;
  exif.erase(source);
  return true;
}

static bool _jpeg_subject_distance(Exiv2::ExifData &exif, const double detected_meters)
{
  const Exiv2::ExifKey key("Exif.Photo.SubjectDistance");
  auto source = exif.findKey(key);
  if(source != exif.end())
  {
    try
    {
      const auto *rational = dynamic_cast<const Exiv2::URationalValue *>(&source->value());
      // This also preserves EXIF's explicit infinity value, 0xffffffff/1.
      if(rational && rational->value_.size() == 1
         && rational->value_.front().first && rational->value_.front().second) return false;
    }
    catch(const std::exception &) { }
  }
  if(!std::isfinite(detected_meters) || detected_meters <= 0.0) return false;

  // Millimeter precision is ample for camera focus readings. Bound both
  // operands before conversion so malformed cached values cannot overflow.
  constexpr uint32_t denominator = 1000;
  const double scaled = std::round(detected_meters * denominator);
  if(!std::isfinite(scaled) || scaled < 1.0 || scaled > std::numeric_limits<uint32_t>::max()) return false;
  const Exiv2::URationalValue value(Exiv2::URational(static_cast<uint32_t>(scaled), denominator));
  if(source != exif.end()) exif.erase(source);
  exif.add(key, &value);
  return true;
}

char *strip_metadata(const char *path, const strip_t what, const char *detected_lens, const char *lens_override,
                     const double detected_distance)
{
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(path);
#endif
    image->readMetadata();
    bool changed = false;

    Exiv2::ExifData &exif = image->exifData();
    for(auto i = exif.begin(); i != exif.end();)
      if(_exif_out(*i, what))
      {
        i = exif.erase(i);
        changed = true;
      }
      else
        ++i;

    if(detected_lens && _jpeg_lens_model(exif, detected_lens, lens_override)) changed = true;
    if(detected_lens && _jpeg_subject_distance(exif, detected_distance)) changed = true;

    Exiv2::XmpData &xmp = image->xmpData();
    for(auto i = xmp.begin(); i != xmp.end();)
      if(_xmp_out(*i, what))
      {
        i = xmp.erase(i);
        changed = true;
      }
      else
        ++i;

    // with nothing left, exiv2 puts the packet it read back into a WebP
    if(xmp.empty()) image->xmpPacket().clear();

    Exiv2::IptcData &iptc = image->iptcData();
    for(auto i = iptc.begin(); i != iptc.end();)
      if(_iptc_out(*i, what))
      {
        i = iptc.erase(i);
        changed = true;
      }
      else
        ++i;

    if(changed) image->writeMetadata();
    return NULL;
  }
  catch(const std::exception &e)
  {
    // with nothing else asked for, a format exiv2 cannot read is left as is
    if(!what && !detected_lens && !_holds_recipe(path)) return NULL;
    return g_strdup_printf("could not update metadata in '%s': %s", path, e.what());
  }
}

// JPEG XL: exiv2 reads its ISO BMFF container but cannot write it, and
// darktable's encoder puts the EXIF and the photo's whole sidecar XMP (edit
// history, location, text) into plain boxes whatever the export's flags say
// (src/imageio/format/jxl.c). so the boxes are edited here and the file
// rewritten around them

static uint32_t _be32(const unsigned char *p)
{
  return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3];
}

static void _put32(std::string &out, const uint32_t v)
{
  const char b[4] = { (char)(v >> 24), (char)(v >> 16), (char)(v >> 8), (char)v };
  out.append(b, 4);
}

static void _put_box(std::string &out, const char *type, const std::string &payload)
{
  _put32(out, (uint32_t)(payload.size() + 8));
  out.append(type, 4);
  out += payload;
}

// the Exif box: a 4 byte offset, then the TIFF data. exiv2 throws when it
// cannot be read, so the file is not delivered with what could not be checked
static void _jxl_exif(std::string &payload, const strip_t what, bool &changed, bool &keep)
{
  keep = true;
  if(payload.size() < 4) return;
  const Exiv2::byte *data = (const Exiv2::byte *)payload.data() + 4;
  const size_t size = payload.size() - 4;
  Exiv2::ExifData exif;
  const Exiv2::ByteOrder order = Exiv2::ExifParser::decode(exif, data, size);
  bool erased = false;
  for(auto i = exif.begin(); i != exif.end();)
    if(_exif_out(*i, what))
    {
      i = exif.erase(i);
      erased = true;
    }
    else
      ++i;
  if(!erased) return;
  changed = true;
  if(exif.empty())
  {
    keep = false;
    return;
  }
  Exiv2::Blob blob;
  Exiv2::ExifParser::encode(blob, data, size, order, exif);
  payload.assign(4, '\0');
  payload.append((const char *)blob.data(), blob.size());
}

static void _jxl_xmp(std::string &payload, const strip_t what, bool &changed, bool &keep)
{
  keep = true;
  Exiv2::XmpData xmp;
  if(Exiv2::XmpParser::decode(xmp, payload)) throw Exiv2::Error(Exiv2::ErrorCode::kerFailedToReadImageData);
  bool erased = false;
  for(auto i = xmp.begin(); i != xmp.end();)
    if(_xmp_out(*i, what) || ((what & STRIP_HISTORY) && i->groupName() == "darktable"))
    {
      i = xmp.erase(i);
      erased = true;
    }
    else
      ++i;
  if(!erased) return;
  changed = true;
  if(xmp.empty())
  {
    keep = false;
    return;
  }
  std::string packet;
  if(Exiv2::XmpParser::encode(packet, xmp)) throw Exiv2::Error(Exiv2::ErrorCode::kerImageWriteFailed);
  payload = packet;
}

char *strip_jxl(const char *path, const strip_t what)
{
  try
  {
    gchar *raw = NULL;
    gsize length = 0;
    GError *error = NULL;
    if(!g_file_get_contents(path, &raw, &length, &error))
    {
      char *message = g_strdup_printf("could not read '%s': %s", path, error->message);
      g_error_free(error);
      return message;
    }
    const std::string file(raw, length);
    g_free(raw);
    const unsigned char *bytes = (const unsigned char *)file.data();
    static const unsigned char signature[12] = { 0, 0, 0, 12, 'J', 'X', 'L', ' ', 0x0D, 0x0A, 0x87, 0x0A };
    // a bare codestream has no boxes, so no metadata
    if(length < 12 || memcmp(bytes, signature, 12)) return NULL;

    std::string out;
    out.reserve(length);
    bool changed = false;
    _lock lock;
    for(size_t pos = 0; pos < length;)
    {
      if(length - pos < 8) throw std::runtime_error("truncated box header");
      uint64_t size = _be32(bytes + pos);
      const char *type = file.data() + pos + 4;
      size_t head = 8;
      if(size == 1)
      {
        if(length - pos < 16) throw std::runtime_error("truncated box header");
        size = (uint64_t)_be32(bytes + pos + 8) << 32 | _be32(bytes + pos + 12);
        head = 16;
      }
      else if(size == 0)
        size = length - pos;
      if(size < head || size > length - pos) throw std::runtime_error("box runs past the end of the file");
      std::string payload = file.substr(pos + head, size - head);
      const bool exif = !memcmp(type, "Exif", 4), xml = !memcmp(type, "xml ", 4);
      // compressed boxes cannot be read here; the file would keep them
      if(!memcmp(type, "brob", 4) && payload.size() >= 4
         && (!memcmp(payload.data(), "Exif", 4) || !memcmp(payload.data(), "xml ", 4)))
        throw std::runtime_error("compressed metadata box");
      bool keep = true, edited = false;
      if(exif) _jxl_exif(payload, what, edited, keep);
      else if(xml) _jxl_xmp(payload, what, edited, keep);
      changed |= edited;
      if(keep && edited) _put_box(out, exif ? "Exif" : "xml ", payload);
      else if(keep) out.append(file, pos, size);
      pos += size;
    }
    if(!changed) return NULL;

    gchar *part = g_strdup_printf("%s.part", path);
    gboolean ok = g_file_set_contents(part, out.data(), out.size(), &error);
    if(!ok)
    {
      char *message = g_strdup_printf("could not remove metadata from '%s': %s", path, error->message);
      g_error_free(error);
      g_free(part);
      return message;
    }
    // g_rename replaces an existing file on Windows too
    if(g_rename(part, path))
    {
      g_unlink(part);
      g_free(part);
      return g_strdup_printf("could not replace '%s'", path);
    }
    g_free(part);
    return NULL;
  }
  catch(const std::exception &e)
  {
    return g_strdup_printf("could not remove metadata from '%s': %s", path, e.what());
  }
}

char *embed_profile(const char *path, const void *icc, const size_t size)
{
  if(!icc || !size) return NULL;
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(path);
#endif
    image->readMetadata();
    if(image->iccProfileDefined()) return NULL;
    image->setIccProfile(Exiv2::DataBuf(static_cast<const Exiv2::byte *>(icc), size));
    image->writeMetadata();
    return NULL;
  }
  catch(const std::exception &e)
  {
    return g_strdup_printf("could not embed the color profile in '%s': %s", path, e.what());
  }
}

// what a maker note says of one frame's framing and lens, as exif.cc reads it
// (_check_camera_aspect, _check_lens_correction_data)
static bool _one_frame(const Exiv2::Exifdatum &d)
{
  const std::string group = d.groupName(), name = d.tagName();
  const uint16_t tag = d.tag();
  return (group == "Canon" && tag == 0x009a)
    || (group == "OlympusIp" && (tag == 0x1112 || tag == 0x150a || tag == 0x150c))
    || (group == "Fujifilm" && (name == "GeometricDistortionParams" || name == "ChromaticAberrationParams"
                                  || name == "VignettingParams"));
}

// Read the generated file before merging EXIF, retaining its ICC profile
// and, for DNG, its version and calibration tags.
static gboolean _merge_metadata(const char *path, const void *blob, const int size, const bool own_camera,
                                const bool stitched, const void *preview, const size_t preview_len)
{
  if((!blob || size <= 0) && !preview) return TRUE;
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(path);
#endif
    image->readMetadata();
    Exiv2::ExifData source;
    if(blob && size > 0) Exiv2::ExifParser::decode(source, static_cast<const uint8_t *>(blob), size);
    auto &dest = image->exifData();
    for(const auto &d : source)
    {
      // The output owns its layout, color calibration and orientation, and
      // no file made from a shared DNG is that DNG: its recipe stays behind
      if(_recipe(d) || (stitched && _one_frame(d))) continue;
      if(d.groupName() == "Image"
         && (d.tag() >= 50706 || d.tag() == 34675 || d.tagName() == "Orientation"
             || d.tagName() == "Software" || (own_camera && (d.tagName() == "Make" || d.tagName() == "Model")))) continue;
      const Exiv2::ExifKey key(d.key());
      auto old = dest.findKey(key);
      if(old != dest.end()) dest.erase(old);
      dest.add(key, &d.value());
    }
    if(preview)
    {
      // IFD1, just after IFD0: exiv2's prefix parse holds its data, so a
      // reader gets the preview without reading the rest of a large file
      // (exif.cc, _read_metadata). marked reduced-resolution, which rawspeed
      // never takes for the raw (DngDecoder.cpp, dropUnsuportedChunks)
      Exiv2::ExifThumb thumb(dest);
      thumb.erase();
      thumb.setJpegThumbnail(static_cast<const Exiv2::byte *>(preview), preview_len);
      dest["Exif.Thumbnail.NewSubfileType"] = uint32_t(1);
    }
    image->writeMetadata();
    return TRUE;
  }
  catch(const std::exception &)
  {
    return FALSE;
  }
}

gboolean rendered_metadata(const char *path, const void *blob, const int size, const gboolean own_camera,
                           const void *preview, const size_t preview_len)
{
  return _merge_metadata(path, blob, size, own_camera, false, preview, preview_len);
}

gboolean stitched_metadata(const char *path, const void *blob, const int size, const void *preview,
                           const size_t preview_len)
{
  return _merge_metadata(path, blob, size, false, true, preview, preview_len);
}

static uint16_t _exif_orientation(const int orientation)
{
  // darktable's flip bits, in EXIF's orientation order.
  switch(orientation)
  {
    case ORIENTATION_NONE: return 1; // top-left
    case ORIENTATION_FLIP_X: return 2; // top-right
    case ORIENTATION_ROTATE_180_DEG: return 3; // bottom-right
    case ORIENTATION_FLIP_Y: return 4; // bottom-left
    case ORIENTATION_TRANSPOSE: return 5; // left-top
    case ORIENTATION_ROTATE_CW_90_DEG: return 6; // right-top
    case ORIENTATION_TRANSVERSE: return 7; // right-bottom
    case ORIENTATION_ROTATE_CCW_90_DEG: return 8; // left-bottom
    default: return 1;
  }
}

gboolean dng_orientation_metadata(const char *path, const int orientation)
{
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(path);
#endif
    image->readMetadata();
    image->exifData()["Exif.Image.Orientation"] = _exif_orientation(orientation);
    image->writeMetadata();
    return TRUE;
  }
  catch(const std::exception &) { return FALSE; }
}

// Embedded lens corrections for a generated DNG (denoised_metadata).
// exiv2 does not write a raw's makernote into a DNG, so the Olympus and Fuji
// corrections darktable reads there (exif.cc, _check_lens_correction_data)
// are lost, and dt_exif_read_blob drops a source DNG's own OpcodeList3.
// Sony and Panasonic need nothing: dt_exif_read_blob copies theirs into IFD0.
// The rest go in as DNG WarpRectilinear and VignetteRadial opcodes, which
// darktable's lens module applies through the same embedded metadata method
// (lens.cc, CORRECTION_TYPE_DNG). Olympus distortion converts exactly; Fuji's
// splines and Olympus CA are least-squares fits of the curves lens.cc's
// _init_coeffs_md_v2 builds, with every fine-tune at 1.

namespace
{
struct LensSample
{
  double r, cor[3];
};

// lens.cc's _interpolate_linear_spline, in double
double _spline(const double *x, const double *y, const int n, const double v)
{
  if(v < x[0]) return y[0];
  for(int i = 1; i < n; i++)
    if(v >= x[i - 1] && v <= x[i]) return y[i - 1] + (v - x[i - 1]) * (y[i] - y[i - 1]) / (x[i] - x[i - 1]);
  return y[n - 1];
}

// least squares of y on r^(first + 2i), i < n, over the image (r <= 1).
// weighted by r^2: a warp error moves a pixel by r times it, and more of the
// image lies at a larger r
void _fit(const std::vector<double> &r, const std::vector<double> &y, const int first, const int n, double *k)
{
  double a[5][6] = { { 0 } };
  for(size_t s = 0; s < r.size(); s++)
  {
    if(r[s] > 1.0) continue;
    const double w = r[s] * r[s];
    double p[5];
    for(int i = 0; i < n; i++) p[i] = pow(r[s], first + 2 * i);
    for(int m = 0; m < n; m++)
    {
      for(int c = 0; c < n; c++) a[m][c] += w * p[m] * p[c];
      a[m][n] += w * p[m] * y[s];
    }
  }
  for(int c = 0; c < n; c++)
  {
    int pivot = c;
    for(int m = c + 1; m < n; m++)
      if(fabs(a[m][c]) > fabs(a[pivot][c])) pivot = m;
    for(int j = 0; j <= n; j++) std::swap(a[c][j], a[pivot][j]);
    for(int m = 0; m < n; m++)
      if(m != c && a[c][c] != 0)
      {
        const double f = a[m][c] / a[c][c];
        for(int j = c; j <= n; j++) a[m][j] -= f * a[c][j];
      }
  }
  for(int c = 0; c < n; c++) k[c] = a[c][c] != 0 ? a[c][n] / a[c][c] : 0.0;
}

constexpr int LENS_SAMPLES = 512;

// lens.cc's Olympus multipliers at output radius r
std::vector<LensSample> _olympus_samples(const dt_image_correction_data_t *cd)
{
  const auto &o = cd->olympus;
  const double drs = o.has_dist ? o.dist[3] : 1, k2 = o.has_dist ? o.dist[0] : 0,
               k4 = o.has_dist ? o.dist[1] : 0, k6 = o.has_dist ? o.dist[2] : 0;
  std::vector<LensSample> out;
  for(int i = 0; i <= LENS_SAMPLES; i++)
  {
    const double r = (double)i / LENS_SAMPLES, rs2 = (r * drs) * (r * drs);
    const double g = drs * (1 + rs2 * (k2 + rs2 * (k4 + rs2 * k6)));
    const double rd2 = (g * r) * (g * r);
    LensSample s = { r, { g, g, g } };
    if(o.has_ca)
    {
      s.cor[0] += g * (o.ca[0] + rd2 * (o.ca[1] + rd2 * o.ca[2]));
      s.cor[2] += g * (o.ca[3] + rd2 * (o.ca[4] + rd2 * o.ca[5]));
    }
    out.push_back(s);
  }
  return out;
}

// lens.cc's Fuji knots, with the zero knot it adds
int _fuji_knots(const dt_image_correction_data_t *cd, double kn[12], double dist[12], double car[12],
                double cab[12], double vig[12])
{
  const auto &f = cd->fuji;
  int n = 0;
  if(f.knots[0] > 0.f)
  {
    kn[0] = 0; dist[0] = 1; car[0] = cab[0] = 0; vig[0] = 1;
    n = 1;
  }
  for(int i = 0; i < f.nc && i < 11; i++, n++)
  {
    const float knot = f.cropf * f.knots[i]; // a float product, as in lens.cc
    kn[n] = knot;
    dist[n] = f.distortion[i] / 100.0 + 1;
    car[n] = f.ca_r[i];
    cab[n] = f.ca_b[i];
    vig[n] = f.vignetting[i] / 100.0;
  }
  return n;
}

// lens.cc maps each source radius to the output radius it lands on
std::vector<LensSample> _fuji_samples(const dt_image_correction_data_t *cd)
{
  double kn[12], dist[12], car[12], cab[12], vig[12];
  const int n = _fuji_knots(cd, kn, dist, car, cab, vig);
  std::vector<LensSample> out;
  for(int i = 0; i <= LENS_SAMPLES; i++)
  {
    const double rin = (double)i / LENS_SAMPLES, m = _spline(kn, dist, n, rin);
    out.push_back({ rin / m, { m * (1 + _spline(kn, car, n, rin)), m, m * (1 + _spline(kn, cab, n, rin)) } });
  }
  return out;
}

void _be32(std::vector<Exiv2::byte> &b, const uint32_t v)
{
  for(int s = 24; s >= 0; s -= 8) b.push_back(static_cast<Exiv2::byte>(v >> s));
}

void _be_double(std::vector<Exiv2::byte> &b, const double v)
{
  uint64_t u;
  memcpy(&u, &v, sizeof(u));
  for(int s = 56; s >= 0; s -= 8) b.push_back(static_cast<Exiv2::byte>(u >> s));
}

void _opcode(std::vector<Exiv2::byte> &b, const uint32_t id, const uint32_t size)
{
  _be32(b, id);
  _be32(b, 0x01030000); // DNG 1.3.0.0, which introduced both
  _be32(b, 0);
  _be32(b, size);
}

// planes x 6 warp terms, and 5 vignette terms; NULL leaves one out
void _write_opcodes(Exiv2::ExifData &exif, const int planes, const double warp[3][6], const double cw[2],
                    const double *vig, const double *cv)
{
  std::vector<Exiv2::byte> list;
  _be32(list, (warp ? 1 : 0) + (vig ? 1 : 0));
  if(warp)
  {
    _opcode(list, 1, 4 + 8 * (planes * 6 + 2));
    _be32(list, planes);
    for(int p = 0; p < planes; p++)
      for(int i = 0; i < 6; i++) _be_double(list, warp[p][i]);
    _be_double(list, cw[0]);
    _be_double(list, cw[1]);
  }
  if(vig)
  {
    _opcode(list, 3, 8 * 7);
    for(int i = 0; i < 5; i++) _be_double(list, vig[i]);
    _be_double(list, cv[0]);
    _be_double(list, cv[1]);
  }
  // IFD0: exiv2 cannot add a tag to the raw's SubIFD, and darktable reads
  // OpcodeList3 from IFD0 when the SubIFD has none (exif.cc, _check_dng_opcodes)
  Exiv2::DataValue value(list.data(), static_cast<long>(list.size()), Exiv2::invalidByteOrder, Exiv2::undefined);
  exif["Exif.Image.OpcodeList3"] = value;
}

void _lens_opcodes(Exiv2::ExifData &exif, const dt_image_t *src)
{
  if(!src) return;
  const dt_image_correction_data_t *cd = &src->exif_correction_data;
  const double centre[2] = { 0.5, 0.5 }; // lens.cc takes the image center
  double warp[3][6] = { { 0 } };
  if(src->exif_correction_type == CORRECTION_TYPE_DNG)
  {
    if(!cd->dng.has_warp && !cd->dng.has_vignette) return;
    const int planes = cd->dng.planes == 3 ? 3 : 1;
    for(int p = 0; p < planes; p++)
      for(int i = 0; i < 6; i++) warp[p][i] = cd->dng.cwarp[p][i];
    const double cw[2] = { cd->dng.centre_warp[0], cd->dng.centre_warp[1] };
    double vig[5], cv[2] = { cd->dng.centre_vig[0], cd->dng.centre_vig[1] };
    for(int i = 0; i < 5; i++) vig[i] = cd->dng.cvig[i];
    _write_opcodes(exif, planes, cd->dng.has_warp ? warp : NULL, cw, cd->dng.has_vignette ? vig : NULL, cv);
    return;
  }
  std::vector<LensSample> samples;
  if(src->exif_correction_type == CORRECTION_TYPE_OLYMPUS)
    samples = _olympus_samples(cd);
  else if(src->exif_correction_type == CORRECTION_TYPE_FUJI && cd->fuji.nc > 0)
    samples = _fuji_samples(cd);
  else
    return;
  std::vector<double> r, y;
  for(const auto &s : samples) r.push_back(s.r);
  for(int p = 0; p < 3; p++)
  {
    y.clear();
    for(const auto &s : samples) y.push_back(s.cor[p]);
    _fit(r, y, 0, 4, warp[p]);
  }
  double vig[5], *v = NULL;
  if(src->exif_correction_type == CORRECTION_TYPE_FUJI)
  {
    double kn[12], dist[12], car[12], cab[12], vg[12];
    const int n = _fuji_knots(cd, kn, dist, car, cab, vg);
    std::vector<double> vr, dv;
    for(int i = 0; i <= LENS_SAMPLES; i++)
    {
      const double x = (double)i / LENS_SAMPLES;
      vr.push_back(x);
      // lens.cc divides by the spline's value; VignetteRadial by 1 + its polynomial
      dv.push_back(1.0 / std::max(1e-4, _spline(kn, vg, n, x)) - 1);
    }
    _fit(vr, dv, 2, 5, vig);
    v = vig;
  }
  _write_opcodes(exif, 3, warp, centre, v, centre);
}
} // namespace

// stamp a generated file with the source orientation and its embedded lens
// corrections, preserving the metadata the writer put there (the generated
// DNG's calibration, layout and color tags). `xmp_key`/`xmp_value` add the
// caller's provenance marker, NULL for none
static gboolean _generated_metadata(const char *path, const int orientation, const dt_image_t *src,
                                    const char *xmp_key, const char *xmp_value)
{
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(path);
#endif
    image->readMetadata();
    image->exifData()["Exif.Image.Orientation"] = _exif_orientation(orientation);
    _lens_opcodes(image->exifData(), src);
    if(xmp_key) image->xmpData()[xmp_key] = xmp_value;
    image->writeMetadata();
    return TRUE;
  }
  catch(const std::exception &) { return FALSE; }
}

gboolean denoised_metadata(const char *path, const int orientation, const dt_image_t *src)
{
  // Keep the source ISO, but prevent automatic denoise presets from
  // processing pixels that the model has already denoised.
  return _generated_metadata(path, orientation, src, "Xmp.darktable.neural_restore", "raw-denoise");
}

// rendered_metadata() deliberately keeps a generated DNG's normalized camera
// IDs so a camera-labelled rendered positive is not mistaken for that camera's
// raw. A native CFA removal is different: it is the same camera's raw pixels,
// and exiv2 needs the original Make/Model to decode maker-note lens names.
// Restore just those two source tags, not the output's calibration or layout.
static gboolean _generated_camera_ids(const char *path, const void *blob, const int size)
{
  if(!blob || size <= 0) return TRUE;
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(path, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(path);
#endif
    image->readMetadata();
    Exiv2::ExifData source;
    Exiv2::ExifParser::decode(source, static_cast<const uint8_t *>(blob), size);
    auto &dest = image->exifData();
    for(const char *tag : { "Make", "Model" })
    {
      const Exiv2::ExifKey key((std::string("Exif.Image.") + tag).c_str());
      auto source_datum = source.findKey(key);
      if(source_datum == source.end()) continue;
      auto old = dest.findKey(key);
      if(old != dest.end()) dest.erase(old);
      dest.add(key, &source_datum->value());
    }
    image->writeMetadata();
    return TRUE;
  }
  catch(const std::exception &) { return FALSE; }
}

// the generative removal Apply derivative (design rev 4, "RAW writer and
// metadata sequence"): the same source orientation and embedded lens
// opcodes as denoised_metadata, but no Xmp.darktable.neural_restore -- the
// destination keeps the source's complete history, raw denoise included, so
// nothing may mark its pixels as already denoised. a distinct Immage
// provenance marker takes its place
gboolean generative_remove_metadata(const char *path, const int orientation, const dt_image_t *src,
                                    const void *blob, const int size)
{
  return _generated_metadata(path, orientation, src, "Xmp.immage.generativeRemove", "generative-remove")
         && _generated_camera_ids(path, blob, size);
}

// a shared DNG made from `source` (enhance.c): as the writers above leave a
// generated DNG, with the camera's own Make and Model. a `source` denoised
// before stays marked so, whatever the recipe adds
gboolean enhance_metadata(const char *path, const int orientation, const dt_image_t *src, const char *source,
                          const void *blob, const int size, const gboolean removed)
{
  bool denoised = false;
  try
  {
    _lock lock;
#if defined(_WIN32) && defined(EXV_UNICODE_PATH)
    gunichar2 *wide = g_utf8_to_utf16(source, -1, NULL, NULL, NULL);
    auto image = Exiv2::ImageFactory::open(std::wstring((const wchar_t *)wide));
    g_free(wide);
#else
    auto image = Exiv2::ImageFactory::open(source);
#endif
    image->readMetadata();
    const auto &xmp = image->xmpData();
    denoised = xmp.findKey(Exiv2::XmpKey("Xmp.darktable.neural_restore")) != xmp.end();
  }
  catch(const std::exception &) {}
  return _generated_metadata(path, orientation, src, removed ? "Xmp.immage.generativeRemove" : NULL,
                             "generative-remove")
         && (!denoised || _generated_metadata(path, orientation, src, "Xmp.darktable.neural_restore",
                                              "raw-denoise"))
         && _generated_camera_ids(path, blob, size);
}

static auto _open_image(const char *path)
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

gboolean enhance_marks(const char *path, const char *base, const gboolean denoised, const gboolean removed)
{
  try
  {
    _lock lock;
    const struct { const char *key, *value; gboolean set; } marks[] = {
      { "Xmp.darktable.neural_restore", "raw-denoise", denoised },
      { "Xmp.immage.generativeRemove", "generative-remove", removed },
    };
    auto image = _open_image(path);
    Exiv2::XmpData &xmp = image->xmpData();
    Exiv2::XmpData inherited;
    if(base) inherited = _open_image(base)->xmpData();
    bool changed = false;
    for(const auto &mark : marks)
    {
      const Exiv2::XmpKey key(mark.key);
      const auto found = xmp.findKey(key);
      const bool wanted = mark.set || (base && inherited.findKey(key) != inherited.end());
      if(wanted && found == xmp.end())
        xmp[mark.key] = mark.value;
      else if(!wanted && base && found != xmp.end())
        xmp.erase(found);
      else
        continue;
      changed = true;
    }
    if(changed) image->writeMetadata();
    return TRUE;
  }
  catch(const std::exception &) { return FALSE; }
}

// XMP has no standard deletion value for GPS. Mark Immage sidecars as
// authoritative so missing fields override GPS embedded in the source.
gboolean location_sidecar_mark(const char *path)
{
  try
  {
    _lock lock;
    auto image = Exiv2::ImageFactory::open(path);
    if(!image.get()) return FALSE;
    image->readMetadata();
    image->xmpData()["Xmp.immage.locationManaged"] = "True";
    image->writeMetadata();
    return TRUE;
  }
  catch(const std::exception &) { return FALSE; }
}

int location_sidecar_missing(const char *path)
{
  try
  {
    _lock lock;
    auto image = Exiv2::ImageFactory::open(path);
    if(!image.get()) return 0;
    image->readMetadata();
    auto &xmp = image->xmpData();
    auto managed = xmp.findKey(Exiv2::XmpKey("Xmp.immage.locationManaged"));
    if(managed == xmp.end() || managed->toString() != "True") return 0;
    int missing = 0;
    if(xmp.findKey(Exiv2::XmpKey("Xmp.exif.GPSLatitude")) == xmp.end()
       || xmp.findKey(Exiv2::XmpKey("Xmp.exif.GPSLongitude")) == xmp.end()) missing |= 1;
    if(xmp.findKey(Exiv2::XmpKey("Xmp.exif.GPSAltitude")) == xmp.end()) missing |= 2;
    return missing;
  }
  catch(const std::exception &) { return 0; }
}

// what a sidecar says beyond the edit and darktable's own bookkeeping
static bool _sidecar_content(const char *path, std::map<std::string, std::string> &content)
{
  // keys an unedited photo can lose: its (empty) history and pipe order, the
  // formats' versions, and when darktable imported, wrote or exported it
  static const char *bookkeeping[] = {
    "history", "masks_history", "iop_order", "xmp_version", "raw_params", "auto_presets_applied",
    "import_timestamp", "change_timestamp", "export_timestamp", "print_timestamp"
  };
  gchar *data = NULL;
  gsize len = 0;
  if(!g_file_get_contents(path, &data, &len, NULL)) return false;
  const std::string packet(data, len);
  g_free(data);
  Exiv2::XmpData xmp;
  if(Exiv2::XmpParser::decode(xmp, packet) != 0) return false;
  const std::string dt = "Xmp.darktable.";
  for(const auto &datum : xmp)
  {
    const std::string key = datum.key();
    if(key == "Xmp.xmpMM.DerivedFrom") continue;
    bool skip = false;
    for(const char *name : bookkeeping) skip = skip || key.compare(0, dt.size() + strlen(name), dt + name) == 0;
    if(!skip) content[key] += datum.toString() + "\n";
  }
  return true;
}

gboolean metadata_same_shot(const char *raw, const char *jpeg)
{
  try
  {
    _lock lock;
    auto a = Exiv2::ImageFactory::open(raw), b = Exiv2::ImageFactory::open(jpeg);
    a->readMetadata();
    b->readMetadata();
    for(const char *name : { "Exif.Image.Model", "Exif.Photo.DateTimeOriginal", "Exif.Image.Software" })
    {
      const auto x = a->exifData().findKey(Exiv2::ExifKey(name)), y = b->exifData().findKey(Exiv2::ExifKey(name));
      const std::string p = x == a->exifData().end() ? "" : x->toString(), q = y == b->exifData().end() ? "" : y->toString();
      // some cameras pad their names with spaces or NULs, in one of the two
      const auto end = [](const std::string &s) { return s.find_last_not_of(std::string(" \0", 2)) + 1; };
      if(p.substr(0, end(p)) != q.substr(0, end(q))) return FALSE;
    }
    return TRUE;
  }
  catch(const std::exception &) { return FALSE; }
}

gboolean sidecar_adds_nothing(const char *path, const char *fresh)
{
  try
  {
    _lock lock;
    std::map<std::string, std::string> have, base;
    return _sidecar_content(path, have) && _sidecar_content(fresh, base) && have == base;
  }
  catch(const std::exception &) { return FALSE; }
}

// Called on request/import threads. Cache source metadata across virtual copies
// and repeated meta replies; source changes invalidate it, sidecar edits do not.
// Exiv2 strings are byte sequences. Check their length before converting to
// C strings, where an embedded NUL would silently truncate the value.
gboolean metadata_text_valid(const char *text, gssize length)
{
  if(!text || !g_utf8_validate(text, length, nullptr)) return FALSE;
  // An explicit length is a bound, not a promise of a terminating NUL;
  // g_utf8_validate rejects a NUL inside that bound. Keep the old stop-at-NUL
  // control scan for C strings without reading past either form.
  if(length < 0)
  {
    for(const char *p = text; *p; p++)
      if(g_ascii_iscntrl(*p) && *p != '\n' && *p != '\r' && *p != '\t') return FALSE;
  }
  else
  {
    for(gssize i = 0; i < length && text[i]; i++)
      if(g_ascii_iscntrl(text[i]) && text[i] != '\n' && text[i] != '\r' && text[i] != '\t') return FALSE;
  }
  return TRUE;
}

static bool valid_offset(const std::string &s)
{
  return s.size() == 6 && (s[0] == '+' || s[0] == '-') && s[3] == ':'
         && g_ascii_isdigit(s[1]) && g_ascii_isdigit(s[2]) && s.compare(1, 2, "23") <= 0
         && g_ascii_isdigit(s[4]) && s[4] <= '5' && g_ascii_isdigit(s[5]);
}

char *camera_source_metadata(const char *path, char **capture, char **offset, const char **issue, guint *issues)
{
  if(capture) *capture = g_strdup("");
  if(offset) *offset = g_strdup("");
  if(issues) *issues = 0;
  // A stale or offline NAS path can block in stat; do not hold the global
  // Exiv2/cache lock while waiting on filesystem metadata.
  GStatBuf st;
  if(g_stat(path, &st)) return g_strdup("");
  struct Entry { std::string stamp, serial, capture, offset; const char *issue; guint issues; };
  static std::map<std::string, Entry> cache;
  std::string stamp = std::to_string(st.st_mtime) + ":" + std::to_string(st.st_ctime) + ":" + std::to_string(st.st_size);
#if defined(__APPLE__)
  stamp += ":" + std::to_string(st.st_mtimespec.tv_nsec) + ":" + std::to_string(st.st_ctimespec.tv_nsec);
#elif defined(G_OS_UNIX)
  stamp += ":" + std::to_string(st.st_mtim.tv_nsec) + ":" + std::to_string(st.st_ctim.tv_nsec);
#endif
  {
    _lock lock; // the cache is shared by the request and import threads
    const auto hit = cache.find(path);
    if(hit != cache.end() && hit->second.stamp == stamp)
    {
      if(issue && hit->second.issue) *issue = hit->second.issue;
      if(issues) *issues = hit->second.issues;
      if(capture) { g_free(*capture); *capture = g_strdup(hit->second.capture.c_str()); }
      if(offset) { g_free(*offset); *offset = g_strdup(hit->second.offset.c_str()); }
      return g_strdup(hit->second.serial.c_str());
    }
  }
  // takes Exiv2's lock itself, and only while it parses, not while it reads
  std::unique_ptr<Exiv2::Image> image;
  bool unread = false;
  try { image = dt_exif_open_metadata(path); }
  catch(const Exiv2::Error &e)
  {
    unread = e.code() != Exiv2::ErrorCode::kerFileContainsUnknownImageType;
  }
  catch(const std::exception &) { unread = true; }
  _lock lock; // Protect both Exiv2 and the cache across request/import threads.
  std::string serial, raw, zone;
  const char *bad = nullptr;
  guint found = 0;
  const auto mark = [&](const char *field, guint bit) { bad = field; found |= bit; };
  // Immage can read formats Exiv2 does not know. Missing metadata support is
  // not damage; genuine Exiv2 read/parse failures still mark the source.
  if(unread) mark("EXIF", CAMERA_SOURCE_ISSUE_EXIF);
  try
  {
    if(image)
    {
      const auto &exif = image->exifData();
      auto it = exif.findKey(Exiv2::ExifKey("Exif.Photo.BodySerialNumber"));
      if(it == exif.end()) it = exif.findKey(Exiv2::ExifKey("Exif.Image.CameraSerialNumber"));
      if(it == exif.end()) it = Exiv2::serialNumber(exif);
      if(it != exif.end()) serial = it->print(&exif);
      auto text = [&exif](const char *key) {
        auto at = exif.findKey(Exiv2::ExifKey(key));
        return at == exif.end() ? std::string() : at->toString();
      };
      raw = text("Exif.Photo.DateTimeOriginal");
      if(raw.empty()) raw = text("Exif.Image.DateTimeOriginal");
      auto subsec = text("Exif.Photo.SubSecTimeOriginal");
      // A camera whose clock was never set uses either all zeroes or blanks.
      // These are absent values, not damage; library.c supplies file mtime.
      if(raw == "0000:00:00 00:00:00" || raw == "    :  :     :  :  ") raw.clear();
      if(!raw.empty())
      {
        dt_datetime_t date;
        if(raw.size() != 19 || raw[4] != ':' || raw[7] != ':' || raw[10] != ' '
           || !metadata_text_valid(raw.c_str(), raw.size()) || !dt_datetime_exif_to_numbers(&date, raw.c_str()))
        {
          mark("capture_time_raw", CAMERA_SOURCE_ISSUE_CAPTURE_TIME);
          raw.clear();
        }
        else if(!subsec.empty())
        {
          if(subsec.size() <= 32 && subsec.find_first_not_of("0123456789") == std::string::npos)
            raw += "." + subsec;
          else mark("SubSecTimeOriginal", CAMERA_SOURCE_ISSUE_SUBSEC);
        }
      }
      zone = text("Exif.Photo.OffsetTimeOriginal");

    }
  }
  catch(const std::exception &) { mark("EXIF", CAMERA_SOURCE_ISSUE_EXIF); }
  // EXIF uses spaces for an unknown offset. Preserve the original sentinel.
  if(!zone.empty() && zone != "   :  " && !valid_offset(zone))
  {
    zone.clear();
    mark("capture_offset", CAMERA_SOURCE_ISSUE_OFFSET);
  }
  if(!metadata_text_valid(serial.c_str(), serial.size()))
  {
    serial.clear();
    mark("body_serial", CAMERA_SOURCE_ISSUE_SERIAL);
  }
  if(issue && bad) *issue = bad;
  if(issues) *issues = found;
  gchar *trimmed = g_strdup(serial.c_str());
  g_strstrip(trimmed);
  serial = trimmed;
  g_free(trimmed);
  // Common placeholders must not pretend to identify a physical body.
  if(serial == "n/a" || serial == "Unknown" || serial == "unknown"
     || (!serial.empty() && serial.find_first_not_of("0 ") == std::string::npos)) serial.clear();
  if(cache.size() >= 4096) cache.clear();
  cache[path] = { stamp, serial, raw, zone, bad, found };
  if(capture) { g_free(*capture); *capture = g_strdup(raw.c_str()); }
  if(offset) { g_free(*offset); *offset = g_strdup(zone.c_str()); }
  return g_strdup(serial.c_str());
}

char *camera_body_serial(const char *path) { return camera_source_metadata(path, nullptr, nullptr, nullptr, nullptr); }
