// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

#include "common/darktable.h"
#include "common/exif.h"
#include "common/image.h"
#include "imageio/imageio_common.h"
extern "C" {
#include "common/film.h"
#include "imageio/imageio_dng.h"
}
#include "imageio/imageio_jpeg.h"
#include "strip.h"
#include <exiv2/exiv2.hpp>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <vector>

static void require(bool ok, const char *message)
{
  if(!ok) throw std::runtime_error(message);
}

static std::vector<uint8_t> jpeg(const int width, const int height)
{
  std::vector<uint8_t> pixels((size_t)width * height * 4), out(pixels.size());
  for(int y = 0; y < height; y++)
    for(int x = 0; x < width; x++)
    {
      auto p = &pixels[((size_t)y * width + x) * 4];
      p[0] = x % 256; p[1] = y % 256; p[2] = (x + y) % 256; p[3] = 255;
    }
  const int size = dt_imageio_jpeg_compress(pixels.data(), out.data(), width, height, 90);
  require(size > 0, "could not encode test JPEG");
  out.resize(size);
  return out;
}

static void put16(std::vector<uint8_t> &data, size_t at, uint16_t value, bool big = false)
{
  data[at] = big ? value >> 8 : value; data[at + 1] = big ? value : value >> 8;
}

static void put32(std::vector<uint8_t> &data, size_t at, uint32_t value, bool big = false)
{
  if(big) { put16(data, at, value >> 16, true); put16(data, at + 2, value, true); }
  else { put16(data, at, value); put16(data, at + 2, value >> 16); }
}

static void entry(std::vector<uint8_t> &data, size_t at, uint16_t tag, uint16_t type,
                  uint32_t count, uint32_t value, bool big = false)
{
  put16(data, at, tag, big); put16(data, at + 2, type, big);
  put32(data, at + 4, count, big);
  if(type == 3 && count == 1)
  {
    put16(data, at + 8, value, big);
    data[at + 10] = data[at + 11] = 0;
  }
  else put32(data, at + 8, value, big);
}

static void write(const std::string &path, const std::vector<uint8_t> &data)
{
  std::ofstream out(path, std::ios::binary);
  out.write((const char *)data.data(), data.size());
  require(bool(out), "could not write fixture");
}

static void fixture(const std::string &path, bool late, bool orf = false, bool big = false,
                    bool subifd = false)
{
  const auto large = jpeg(1600, 1000), small = jpeg(400, 300);
  const size_t maker = late ? 20 * 1024 * 1024 : 1024;
  std::vector<uint8_t> data(24 * 1024 * 1024);
  if(big) { data[0] = 'M'; data[1] = 'M'; }
  else { data[0] = 'I'; data[1] = 'I'; }
  put16(data, 2, 42, big); put32(data, 4, 8, big);
  put16(data, 8, 8, big);
  entry(data, 10, 256, 4, 1, 1600, big);
  entry(data, 22, 257, 4, 1, 1000, big);
  entry(data, 34, 259, 3, 1, 6, big);
  entry(data, 46, 271, 2, 8, maker, big);
  entry(data, 58, 274, 3, 1, 6, big);
  entry(data, 70, 513, 4, 1, 2 * 1024 * 1024, big);
  entry(data, 82, 514, 4, 1, large.size(), big);
  entry(data, 94, 306, 2, 20, 1100, big);
  put32(data, 106, 512, big);
  put16(data, 512, 5, big);
  entry(data, 514, 256, 4, 1, 400, big);
  entry(data, 526, 257, 4, 1, 300, big);
  entry(data, 538, 259, 3, 1, 6, big);
  entry(data, 550, 513, 4, 1, 128 * 1024, big);
  entry(data, 562, 514, 4, 1, small.size(), big);
  memcpy(data.data() + maker, "Fixture", 8);
  memcpy(data.data() + 1100, "2026:01:02 03:04:05", 20);
  memcpy(data.data() + 2 * 1024 * 1024, large.data(), large.size());
  memcpy(data.data() + 128 * 1024, small.data(), small.size());
  if(orf)
  {
    // Olympus ORF uses IIRO / IIRS (or their MMOR / MMSR byte-order forms),
    // followed by the ordinary TIFF IFD offset at byte four.
    data[2] = big ? (subifd ? 'S' : 'O') : 'R';
    data[3] = big ? 'R' : (subifd ? 'S' : 'O');
    if(big) { data[0] = 'M'; data[1] = 'M'; }
    else { data[0] = 'I'; data[1] = 'I'; }
  }
  write(path, data);
}

static uint64_t read_chars()
{
#ifdef __linux__
  std::ifstream io("/proc/self/io");
  std::string key; uint64_t value;
  while(io >> key >> value) if(key == "rchar:") return value;
#endif
  return 0;
}

static dt_imgid_t import_for_metadata_read(const std::string &path)
{
  gchar *directory = g_path_get_dirname(path.c_str());
  dt_film_t film;
  dt_film_init(&film);
  const dt_filmid_t film_id = dt_film_new(&film, directory);
  dt_film_cleanup(&film);
  g_free(directory);
  require(dt_is_valid_filmid(film_id), "could not create isolated test film");
  const dt_imgid_t imgid = dt_image_import(film_id, path.c_str(), TRUE, FALSE);
  require(dt_is_valid_imgid(imgid), "could not import photo into isolated test library");
  return imgid;
}

static void check(const std::string &path, bool synthetic)
{
  const dt_imgid_t imgid = import_for_metadata_read(path);
  dt_image_t image;
  dt_image_init(&image);
  image.id = imgid;
  uint64_t start = read_chars();
  require(!dt_exif_read(&image, path.c_str()), "metadata read failed");
  const uint64_t metadata_bytes = read_chars() - start;
  if(synthetic)
  {
    require(!strcmp(image.exif_maker, "Fixture"), "metadata prefix lost late maker");
    require(image.orientation == dt_image_orientation_to_flip_bits(6), "orientation changed");
  }
  auto full = Exiv2::ImageFactory::open(path);
  full->readMetadata();
  require(image.width == (int)full->pixelWidth() && image.height == (int)full->pixelHeight(),
          "metadata dimensions changed");
  uint8_t *encoded = nullptr;
  size_t size = 0; char *mime = nullptr;
  start = read_chars();
  require(!dt_exif_get_thumbnail_sized(path.c_str(), &encoded, &size, &mime, 256), "no sized preview");
  const uint64_t preview_bytes = read_chars() - start;
  Exiv2::PreviewManager previews(*full);
  bool identical = false;
  for(const auto &p : previews.getPreviewProperties())
  {
    const auto original = previews.getPreviewImage(p);
    if(original.size() == size && !memcmp(original.pData(), encoded, size)) identical = true;
  }
  require(identical, "JPEG range differs from original embedded preview");
  free(encoded); free(mime);
  for(const int target : {64, 128, 256, 512})
  {
    uint8_t *pixels = nullptr;
    int32_t width = 0, height = 0;
    dt_colorspaces_color_profile_type_t color;
    require(!dt_imageio_thumbnail(path.c_str(), &pixels, &width, &height, &color, target),
            "scaled preview decode failed");
    require(width > 0 && height > 0 && pixels, "invalid scaled image");
    if(synthetic)
    {
      const int expected = target == 64 ? 100 : target == 128 ? 200 : target == 256 ? 400 : 800;
      require(width == expected, "wrong preview selection or JPEG scale");
      require(color == DT_COLORSPACE_SRGB, "thumbnail color space changed");
    }
    dt_free_align(pixels);
  }
  std::cout << path << ": metadata and preview match; metadata read chars=" << metadata_bytes
            << ", preview read chars=" << preview_bytes << std::endl;
}

static void check_dng_orientation(const std::string &path)
{
  for(int exif = 1; exif <= 8; exif++)
  {
    const auto bits = dt_image_orientation_to_flip_bits(exif);

    // Simulate the DNG writer's TOPLEFT tag independently of the metadata
    // helper, so this check fails if denoise stamping stops preserving source orientation.
    auto reset = Exiv2::ImageFactory::open(path);
    reset->readMetadata();
    reset->exifData()["Exif.Image.Orientation"] = static_cast<uint16_t>(1);
    reset->writeMetadata();
    require(denoised_metadata(path.c_str(), bits, NULL), "could not stamp denoise orientation");
    auto image = Exiv2::ImageFactory::open(path);
    image->readMetadata();
    const auto found = image->exifData().findKey(Exiv2::ExifKey("Exif.Image.Orientation"));
    require(found != image->exifData().end() && found->toInt64() == exif,
            "denoised DNG orientation does not match the source");
    const auto marker = image->xmpData().findKey(Exiv2::XmpKey("Xmp.darktable.neural_restore"));
    require(marker != image->xmpData().end() && marker->toString() == "raw-denoise",
            "denoised DNG marker was lost");
    require(image->exifData().findKey(Exiv2::ExifKey("Exif.Image.DNGVersion")) != image->exifData().end(),
            "DNG version was lost while stamping denoise metadata");
    require(image->exifData().findKey(Exiv2::ExifKey("Exif.Image.ColorMatrix1")) != image->exifData().end(),
            "DNG color matrix was lost while stamping denoise metadata");

    dt_image_t decoded;
    dt_image_init(&decoded);
    require(!dt_exif_read(&decoded, path.c_str()), "stamped DNG metadata read failed");
    require(decoded.orientation == bits, "DNG importer did not read the stamped orientation");

    auto hdr_reset = Exiv2::ImageFactory::open(path);
    hdr_reset->readMetadata();
    hdr_reset->exifData()["Exif.Image.Orientation"] = static_cast<uint16_t>(exif == 8 ? 1 : exif + 1);
    hdr_reset->writeMetadata();
    require(dng_orientation_metadata(path.c_str(), bits), "could not stamp HDR orientation");
    auto hdr = Exiv2::ImageFactory::open(path);
    hdr->readMetadata();
    const auto hdr_orientation = hdr->exifData().findKey(Exiv2::ExifKey("Exif.Image.Orientation"));
    require(hdr_orientation != hdr->exifData().end() && hdr_orientation->toInt64() == exif,
            "HDR DNG orientation does not match the source");
  }
  std::cout << path << ": all eight denoise/HDR DNG orientations and metadata preserved" << std::endl;
}

static void dng_fixture(const std::string &path)
{
  dt_image_t meta;
  dt_image_init(&meta);
  meta.buf_dsc.filters = 0x94949494;
  meta.raw_white_point = 65535;
  for(int i = 0; i < 4; i++) meta.wb_coeffs[i] = 1.0f;
  std::strcpy(meta.camera_maker, "Fixture");
  std::strcpy(meta.camera_model, "Orientation Test");
  const uint16_t cfa[16] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 };
  require(!dt_imageio_dng_write_cfa_bayer(path.c_str(), cfa, 4, 4, &meta, nullptr, 0, nullptr),
          "could not write orientation DNG fixture");
}

static void capture_metadata_check(const std::string &dir)
{
  const auto path = dir + "/capture.jpg";
  write(path, jpeg(32, 24));
  {
    auto image = Exiv2::ImageFactory::open(path); image->readMetadata();
    auto &exif = image->exifData();
    exif["Exif.Photo.BodySerialNumber"] = "BODY-123";
    exif["Exif.Photo.DateTimeOriginal"] = "2026:11:15 12:34:56";
    exif["Exif.Photo.SubSecTimeOriginal"] = "123456789";
    exif["Exif.Photo.OffsetTimeOriginal"] = "-07:30";
    image->writeMetadata();
    write(dir + "/no-tags.jpg", jpeg(32, 24));
    const auto bad = dir + "/bad-offset.jpg";
    write(bad, jpeg(32, 24));
    auto malformed = Exiv2::ImageFactory::open(bad);
    exif["Exif.Photo.OffsetTimeOriginal"] = "-07:00\xde";
    malformed->setExifData(exif);
    malformed->writeMetadata();
  }
  for(int n = 0; n < 2; n++)
  {
    char *raw = nullptr, *offset = nullptr;
    char *serial = camera_source_metadata(path.c_str(), &raw, &offset, nullptr, nullptr);
    require(!g_strcmp0(serial, "BODY-123"), "capture read lost body serial");
    require(!g_strcmp0(raw, "2026:11:15 12:34:56.123456789"), "capture fraction lost");
    require(!g_strcmp0(offset, "-07:30"), "capture offset lost");
    g_free(serial); g_free(raw); g_free(offset);
  }
  // No terminating NUL is present in `bounded`: length 3 must not inspect the
  // control byte at index 3, while length 4 must reject it. The -1 case keeps
  // the old stop-at-NUL behavior for C strings.
  const char bounded[4] = { 'A', 'B', 'C', '\x01' };
  require(metadata_text_valid(bounded, 3), "validator read past its explicit length");
  require(!metadata_text_valid(bounded, 4), "validator missed a bounded control byte");
  const char terminated[] = { 'A', 'B', 0, '\x01' };
  require(metadata_text_valid(terminated, -1), "validator changed C-string NUL semantics");
  require(!metadata_text_valid(terminated, 4), "validator accepted a NUL inside its explicit length");
  require(metadata_text_valid(terminated, 2), "validator read past the bound before a NUL");
  const char control[] = { 'A', '\x01', 0 };
  require(!metadata_text_valid(control, -1), "validator missed a C-string control byte before NUL");
  // A tiny file makes Exiv2 fail its short probe with kerInputDataReadFailed.
  // This is large enough to reach the unknown-image-type response instead.
  const uint8_t header[] = {
    'P', '6', '\n', '1', '6', ' ', '1', '6', '\n', '2', '5', '5', '\n'
  };
  std::vector<uint8_t> ppm(sizeof(header) + 16 * 16 * 3, 127);
  memcpy(ppm.data(), header, sizeof(header));
  const auto plain = dir + "/plain.ppm";
  write(plain, ppm);
  for(int n = 0; n < 2; n++)
  {
    const char *issue = nullptr;
    guint issues = 0;
    char *capture = nullptr, *offset = nullptr;
    char *serial = camera_source_metadata(plain.c_str(), &capture, &offset, &issue, &issues);
    require(!issue && issues == 0 && !g_strcmp0(serial, "") && !g_strcmp0(capture, "")
            && !g_strcmp0(offset, ""), "Exiv2-unknown valid PPM was marked as damage");
    g_free(serial); g_free(capture); g_free(offset);
  }
  auto truncated = jpeg(32, 24);
  truncated.resize(truncated.size() / 2);
  const auto broken = dir + "/truncated.jpg";
  write(broken, truncated);
  const char *issue = nullptr;
  guint issues = 0;
  char *serial = camera_source_metadata(broken.c_str(), nullptr, nullptr, &issue, &issues);
  require(!g_strcmp0(issue, "EXIF") && issues == CAMERA_SOURCE_ISSUE_EXIF,
          "a real Exiv2 read failure was not marked");
  g_free(serial);
  std::cout << "PASS precise capture source metadata, bounded validation and cached reread" << std::endl;
}

static void iptc_fixture(const std::string &path, const std::string &raw)
{
  write(path, jpeg(32, 24));
  auto image = Exiv2::ImageFactory::open(path);
  image->readMetadata();
  auto &iptc = image->iptcData();
  iptc["Iptc.Application2.Copyright"].setValue(raw);
  iptc["Iptc.Application2.Byline"].setValue(raw);
  image->writeMetadata();
}

static void iptc_fixtures(const std::string &dir)
{
  iptc_fixture(dir + "/latin1.jpg", std::string("A\xe9" "B", 3));
  iptc_fixture(dir + "/control.jpg", std::string("A\x01" "B", 3));
  std::cout << "PASS actual IPTC Latin-1 and control-character fixtures" << std::endl;
}

int main(int argc, char **argv)
{
  if(argc < 2) return 2;
  const std::string dir = argv[1];
  if(g_mkdir_with_parents(dir.c_str(), 0700)) return 2;
  const std::string config = dir + "/config", cache = dir + "/cache";
  char *args[] = { argv[0], (char *)"--library", (char *)":memory:", (char *)"--configdir",
                   (char *)config.c_str(), (char *)"--cachedir", (char *)cache.c_str(),
                   (char *)"--conf", (char *)"write_sidecar_files=never",
                   (char *)"--conf", (char *)"opencl=false", (char *)"--disable-opencl" };
  if(dt_init(12, args, FALSE, TRUE, nullptr)) return 3;
  int result = 0;
  try
  {
    if(argc == 3 && !g_strcmp0(argv[2], "--capture-only"))
    { capture_metadata_check(dir); dt_cleanup(); return 0; }
    if(argc == 3 && !g_strcmp0(argv[2], "--iptc-only"))
    { iptc_fixtures(dir); dt_cleanup(); return 0; }
    for(const bool late : {false, true})
    {
      const auto path = dir + (late ? "/late.tif" : "/bounded.tif");
      fixture(path, late);
      check(path, true);
    }
    for(const bool big : {false, true})
      for(const bool subifd : {false, true})
        for(const bool late : {false, true})
        {
          const std::string sig = subifd ? (big ? "MMSR" : "IIRS")
                                         : (big ? "MMOR" : "IIRO");
          const auto path = dir + "/orf-" + (big ? "big-" : "little-") + sig
                            + (late ? "-late.orf" : "-early.orf");
          fixture(path, late, true, big, subifd);
          check(path, true);
        }
    capture_metadata_check(dir);
    const auto dng = dir + "/orientation.dng";
    dng_fixture(dng);
    check_dng_orientation(dng);
    for(int i = 2; i < argc; i++) check(argv[i], false);
    const auto broken = dir + "/truncated.tif";
    write(broken, {'I', 'I', 42, 0, 8, 0, 0, 0, 255, 255});
    for(const auto &path : {broken, dir + "/missing.raw"})
    {
      uint8_t *pixels = nullptr;
      int32_t width = 0, height = 0;
      dt_colorspaces_color_profile_type_t color;
      require(dt_imageio_thumbnail(path.c_str(), &pixels, &width, &height, &color, 256),
              "invalid image accepted");
      dt_free_align(pixels);
    }
  }
  catch(const std::exception &e) { std::cerr << e.what() << std::endl; result = 1; }
  dt_cleanup();
  return result;
}
