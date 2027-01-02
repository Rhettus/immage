// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a Fujifilm RAF's metadata read from the start of its parts (exif.cc,
// _read_raf_prefix) against Exiv2's own read of the whole file: every Exif,
// XMP and IPTC field, the size and the previews listed must be the same. the
// repository has no RAF, so the photos are given; they are only read:
//   g++ -std=c++17 -include cstring -I build/deps/include verify/raf-metadata.cc \
//     -o build/raf-metadata -L build/bin -ldarktable -L build/deps/lib -lexiv2 \
//     -Wl,-rpath,$PWD/build/bin:$PWD/build/deps/lib -Wl,--allow-shlib-undefined
//   build/raf-metadata photo.RAF ...
#include <cstdio>
#include <exiv2/exiv2.hpp>
#include <fstream>
#include <map>
#include <memory>
#include <string>

std::unique_ptr<Exiv2::Image> dt_exif_open_metadata(const char *path);

typedef std::map<std::string, std::string> Fields;

// bytes this process has read so far
static long bytes_read()
{
  std::ifstream io("/proc/self/io");
  std::string key;
  long value = 0;
  while(io >> key >> value)
    if(key == "rchar:") return value;
  return 0;
}

static Fields fields(Exiv2::Image &image)
{
  Fields all;
  int n = 0;
  for(auto &d : image.exifData())
    all[d.key() + "#" + std::to_string(n++)] = std::string(d.typeName() ? d.typeName() : "") + ":" + d.toString();
  for(auto &d : image.xmpData()) all[d.key() + "#" + std::to_string(n++)] = d.toString();
  for(auto &d : image.iptcData()) all[d.key() + "#" + std::to_string(n++)] = d.toString();
  all["size"] = std::to_string(image.pixelWidth()) + "x" + std::to_string(image.pixelHeight());
  all["mime"] = image.mimeType();
  for(auto &p : Exiv2::PreviewManager(image).getPreviewProperties())
    all["preview " + std::to_string(p.id_)] = std::to_string(p.size_) + " " + std::to_string(p.width_);
  return all;
}

int main(int argc, char **argv)
{
  int bad = 0;
  Exiv2::XmpParser::initialize();
  for(int k = 1; k < argc; k++)
  {
    try
    {
      const long before = bytes_read();
      auto part = dt_exif_open_metadata(argv[k]);
      const long after = bytes_read();
      auto whole = Exiv2::ImageFactory::open(argv[k]);
      whole->readMetadata();
      const Fields a = fields(*whole), b = fields(*part);
      if(a != b) bad++;
      printf("%s: %zu fields, %s, %.2f MB read\n", argv[k], a.size(), a == b ? "the same" : "DIFFERENT",
             (after - before) / 1e6);
    }
    catch(const std::exception &e)
    {
      bad++;
      printf("%s: %s\n", argv[k], e.what());
    }
  }
  return argc < 2 || bad > 0;
}
