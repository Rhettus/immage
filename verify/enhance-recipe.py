#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests for the shared DNG's recipe and its replacement
(engine/recipe.cc, engine/strip.cc, engine/files.c files_publish_replace).

- files_publish_replace: success, each part of the stamp changed (size,
  modification time, inode), target moved, gone or a link, and injected
  rename and flush failures. Both files must survive every failure.
- recipe read and write on a Bayer DNG: round trip, Unicode, the 1 MiB cap,
  malformed and newer recipes, neural_restore, and sensor samples, EXIF and
  XMP unchanged by a write.
- every export format: the export succeeds, holds no recipe, and keeps the
  EXIF and XMP it has for the same photo without one.

    cmake --build build --target darktable-engine immage-recipe-check
    python3 -I verify/enhance-recipe.py [--dng PHOTO.dng]

--dng repeats the export checks on a copy of a camera's DNG. Needs the exiv2
command and build/compile_commands.json. No GUI is launched.
"""
import argparse
import base64
import json
from pathlib import Path
import re
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
foundation = __import__('lama-apply-foundation')
ROOT = background.ROOT

MAGIC = b'immage.enhance\0'
TAG = 'Exif.Image.0xfa17'
CAP = 1 << 20
MARK = 'RECIPEMARK'
check = foundation.check

# ------------------------------------------------- files_publish_replace
REPLACE_TEST = r'''
#define _GNU_SOURCE 1
#include "engine.h"
#include <assert.h>

static int failures = 0;
#define CHECK(cond) do { if(!(cond)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while(0)

static int rename_error = 0, fsync_error = 0;
static int test_rename(const char *a, const char *b)
{
  if(rename_error) { errno = rename_error; return -1; }
  return rename(a, b);
}
static int test_fsync(int fd)
{
  if(fsync_error) { errno = fsync_error; return -1; }
  return fsync(fd);
}
#define rename test_rename
#define fsync test_fsync
#include "files.c"
#undef rename
#undef fsync

static gchar *dir, *target, *temp;
static files_stamp_t stamp;

static void put(const char *path, const char *text)
{
  // in place, so the inode stays
  FILE *f = g_fopen(path, "w");
  CHECK(f && fputs(text, f) >= 0);
  if(f) fclose(f);
}

static gboolean holds(const char *path, const char *text)
{
  g_autofree char *data = NULL;
  return g_file_get_contents(path, &data, NULL, NULL) && !strcmp(data, text);
}

static void set_mtime(const char *path, const gint64 ns)
{
  const struct timespec t[2] = { { .tv_nsec = UTIME_OMIT },
                                 { .tv_sec = ns / 1000000000, .tv_nsec = ns % 1000000000 } };
  CHECK(utimensat(AT_FDCWD, path, t, 0) == 0);
}

static void reset(void)
{
  g_unlink(target);
  g_unlink(temp);
  put(target, "old");
  put(temp, "new and longer");
  char *err = NULL;
  CHECK(files_stamp(target, &stamp, &err));
}

// refused with a message naming `why`, the target holding `kept` and the temp intact
static void refused(const char *kept, const char *why, const int line)
{
  char *err = NULL;
  const gboolean ok = files_publish_replace(temp, target, &stamp, &err);
  if(ok || !err || !strstr(err, why) || (kept && !holds(target, kept)) || !holds(temp, "new and longer"))
  {
    fprintf(stderr, "FAIL line %d: ok=%d err=%s\n", line, ok, err ? err : "(none)");
    failures++;
  }
  g_free(err);
}
#define REFUSED(kept, why) refused(kept, why, __LINE__)

int main(int argc, char **argv)
{
  CHECK(argc == 2);
  dir = argv[1];
  target = g_build_filename(dir, "Ünï 写真-enhanced.dng", NULL);
  temp = g_build_filename(dir, ".immage-remove-0123456789abcdef-1.part", NULL);
  char *err = NULL;

  reset();
  CHECK(stamp.size == 3 && stamp.inode && stamp.mtime_ns > 0);
  CHECK(files_publish_replace(temp, target, &stamp, &err) && !err);
  CHECK(holds(target, "new and longer") && access(temp, F_OK));

  reset(); // size alone
  put(target, "older");
  set_mtime(target, stamp.mtime_ns);
  REFUSED("older", "was changed");

  reset(); // modification time alone, by one nanosecond
  set_mtime(target, stamp.mtime_ns + 1);
  REFUSED("old", "was changed");

  reset(); // inode alone: another file of the same size and time
  gchar *other = g_build_filename(dir, "other", NULL);
  put(other, "eve");
  set_mtime(other, stamp.mtime_ns);
  CHECK(rename(other, target) == 0);
  REFUSED("eve", "was changed");

  reset(); // moved
  CHECK(rename(target, other) == 0);
  REFUSED(NULL, "moved or removed");
  CHECK(holds(other, "old") && access(target, F_OK));

  reset(); // gone
  g_unlink(target);
  REFUSED(NULL, "moved or removed");
  CHECK(access(target, F_OK));

  reset(); // a link now stands where the file was
  CHECK(rename(target, other) == 0 && symlink(other, target) == 0);
  REFUSED("old", "not a regular file");
  g_unlink(target);

  reset();
  rename_error = EIO;
  REFUSED("old", "cannot replace");
  rename_error = EXDEV; // never copied instead
  REFUSED("old", "cannot replace");
  rename_error = 0;

  reset();
  fsync_error = ENOSPC;
  REFUSED("old", "cannot flush");
  fsync_error = EINVAL; // a drive that cannot flush
  CHECK(files_publish_replace(temp, target, &stamp, &err) && !err);
  CHECK(holds(target, "new and longer"));
  fsync_error = 0;

  reset(); // no temp
  g_unlink(temp);
  CHECK(!files_publish_replace(temp, target, &stamp, &err) && err && holds(target, "old"));
  g_clear_pointer(&err, g_free);

  reset(); // the temp is the target
  CHECK(!files_publish_replace(target, target, &stamp, &err) && err && holds(target, "old"));
  g_clear_pointer(&err, g_free);
  CHECK(!files_publish_replace(temp, target, NULL, &err) && err);
  return failures ? 1 : 0;
}
'''


def test_replace(work):
    flags, cwd = foundation.engine_flags('/engine/files.c')
    glib = shlex.split(subprocess.check_output(
        ['pkg-config', '--cflags', '--libs', 'glib-2.0', 'gio-2.0'], text=True))
    exe = work / 'replace-test'
    ok = foundation.compile_c(flags, cwd, REPLACE_TEST, exe,
                              ['-I' + str(ROOT / 'engine'), '-ffunction-sections', '-fdata-sections'],
                              ['-Wl,--gc-sections'] + glib)
    check(ok, 'files_publish_replace test compiles')
    if ok:
        (work / 'replace').mkdir()
        result = subprocess.run([str(exe), str(work / 'replace')], capture_output=True, text=True, timeout=60)
        print(result.stderr, end='')
        check(result.returncode == 0, 'files_publish_replace: success, stamp mismatches, injected failures')


# ----------------------------------------------------------- DNG fixtures
def bayer_dng(width=256, height=192):
    """An uncompressed 16-bit RGGB DNG."""
    pixels = b''.join(struct.pack('<H', 512 + (x * 61 + y * 157 + (x ^ y) * 13) % 12000)
                      for y in range(height) for x in range(width))
    matrix = [(1, 1), (0, 1), (0, 1), (0, 1), (1, 1), (0, 1), (0, 1), (0, 1), (1, 1)]
    text = lambda s: (2, len(s) + 1, s.encode() + b'\0')
    short = lambda *v: (3, len(v), struct.pack(f'<{len(v)}H', *v))
    long = lambda *v: (4, len(v), struct.pack(f'<{len(v)}I', *v))
    byte = lambda *v: (1, len(v), bytes(v))
    ratio = lambda kind, v: (kind, len(v), b''.join(struct.pack('<ii', *p) for p in v))
    tags = {254: long(0), 256: long(width), 257: long(height), 258: short(16), 259: short(1),
            262: short(32803), 271: text('Immage'), 272: text('Fixture'), 273: long(0), 274: short(1),
            277: short(1), 278: long(height), 279: long(len(pixels)), 284: short(1),
            33421: short(2, 2), 33422: byte(0, 1, 1, 2), 50706: byte(1, 4, 0, 0),
            50708: text('Immage Fixture'), 50714: long(512), 50717: long(16383),
            50721: ratio(10, matrix), 50728: ratio(5, [(1, 2), (1, 1), (2, 3)]), 50778: short(21)}
    extra_at = 8 + 2 + 12 * len(tags) + 4
    extra = b''
    offsets = {}
    for tag, (_, _, data) in sorted(tags.items()):
        if len(data) > 4:
            offsets[tag] = extra_at + len(extra)
            extra += data + b'\0' * (len(data) % 2)
    tags[273] = long(extra_at + len(extra))
    out = b'II' + struct.pack('<HIH', 42, 8, len(tags))
    for tag, (kind, count, data) in sorted(tags.items()):
        out += struct.pack('<HHI', tag, kind, count)
        out += struct.pack('<I', offsets[tag]) if tag in offsets else data.ljust(4, b'\0')
    return out + struct.pack('<I', 0) + extra + pixels


def samples(path):
    """The first IFD's strips, the sensor samples."""
    data = path.read_bytes()
    end = '<' if data[:2] == b'II' else '>'
    at = struct.unpack_from(end + 'I', data, 4)[0]
    found = {}
    for k in range(struct.unpack_from(end + 'H', data, at)[0]):
        tag, kind, count = struct.unpack_from(end + 'HHI', data, at + 2 + 12 * k)
        if tag in (273, 279):
            code = 'H' if kind == 3 else 'I'
            where = at + 2 + 12 * k + 8
            if count * struct.calcsize(code) > 4:
                where = struct.unpack_from(end + 'I', data, where)[0]
            found[tag] = struct.unpack_from(f'{end}{count}{code}', data, where)
    return b''.join(data[o:o + n] for o, n in zip(found[273], found[279]))


def exiv2(path, *commands, work):
    script = work / 'exiv2.txt'
    script.write_text('\n'.join(commands) + '\n')
    subprocess.run(['exiv2', '-m', str(script), str(path)], check=True, capture_output=True)


def tags(path):
    """{key: value} of everything exiv2 reads, unknown tags included."""
    out = subprocess.run(['exiv2', '-u', '-PEXkv', str(path)], capture_output=True).stdout
    found = {}
    for line in out.decode(errors='replace').splitlines():
        parts = line.split(None, 1)
        if parts:
            found[parts[0]] = parts[1] if len(parts) > 1 else ''
    return found


def set_tag(path, raw, work):
    exiv2(path, f'set {TAG} Undefined ' + ' '.join(map(str, raw)), work=work)


# ---------------------------------------------------------------- recipes
def png(width, height, depth=8, colour=0):
    chunk = lambda kind, body: (struct.pack('>I', len(body)) + kind + body
                                + struct.pack('>I', zlib.crc32(kind + body)))
    rows = (b'\0' + b'\x80' * width) * height
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, depth, colour, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


def b64(data):
    return base64.b64encode(data).decode()


def recipe(name=MARK + '.ORF', denoise=True):
    return {'version': 1,
            'base': {'name': name, 'size': 123456, 'sha256': 'ab' * 32},
            'denoise': {'model': MARK + '-denoise', 'strength': 0.5} if denoise else None,
            'removals': [{'id': 'r1', 'model': MARK + '-lama', 'box': [10, 20, 8, 6], 'mask': b64(png(8, 6))}]}


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def sized(length, **kw):
    """A valid recipe of exactly `length` bytes of JSON."""
    spare = length - len(encode(recipe(**kw)).encode())
    value = recipe(**kw)
    value['base']['name'] = 'q' * spare + value['base']['name']
    assert len(encode(value).encode()) == length
    return value


class Check:
    def __init__(self, work):
        self.exe = ROOT / 'build/bin/immage-recipe-check'
        self.input = work / 'recipe.json'

    def run(self, *args):
        result = subprocess.run([str(self.exe), *map(str, args)], capture_output=True, text=True, timeout=60)
        if result.returncode:
            return f'exit {result.returncode}', None
        lines = result.stdout.split('\n')
        return lines[0], json.loads(lines[1]) if len(lines) > 1 and lines[1] else None

    def read(self, path):
        return self.run('read', path)

    def write(self, path, value):
        self.input.write_text(encode(value))
        return self.run('write', path, self.input)[0]


def test_recipe(work, tool):
    base = work / 'base.dng'
    base.write_bytes(bayer_dng())
    exiv2(base, 'set Xmp.dc.subject XmpBag kept-keyword', 'set Exif.Image.Artist Kept Artist', work=work)
    pixels = samples(base)
    fresh = lambda name: Path(shutil.copy(base, work / name))

    path = fresh('round.dng')
    check(tool.read(path)[0] == 'none', 'a DNG without a recipe reads as none')
    check(tool.write(path, recipe()) == 'ok', 'a recipe is written')
    check(tool.read(path) == ('ok', recipe()), 'it reads back the same')
    found = tags(path)
    check(found.get('Xmp.darktable.neural_restore') == 'raw-denoise', 'denoise writes neural_restore')
    check(found.get('Xmp.dc.subject') == 'kept-keyword' and found.get('Exif.Image.Artist') == 'Kept Artist',
          'the XMP and EXIF already there are kept')
    check(samples(path) == pixels, 'sensor samples are bit-identical after a write')
    update = recipe(denoise=False)
    update['removals'].append(dict(update['removals'][0], id='r2'))
    check(tool.write(path, update) == 'ok' and tool.read(path) == ('ok', update), 'a recipe is replaced')
    check(samples(path) == pixels, 'sensor samples are bit-identical after a rewrite')
    check(tags(path).get('Xmp.darktable.neural_restore') == 'raw-denoise', 'neural_restore is never removed')

    path = fresh('removals.dng')
    check(tool.write(path, recipe(denoise=False)) == 'ok'
          and 'Xmp.darktable.neural_restore' not in tags(path), 'no denoise, no neural_restore')

    odd = recipe(name='Ünïcode 写真 🎞 <&"\'\\ ]}.ORF')
    path = fresh('unicode.dng')
    check(tool.write(path, odd) == 'ok' and tool.read(path) == ('ok', odd), 'Unicode and XML characters survive')

    path = fresh('cap.dng')
    full = sized(CAP)
    check(tool.write(path, full) == 'ok' and tool.read(path) == ('ok', full), 'exactly 1 MiB is written and read')
    check(samples(path) == pixels, 'sensor samples are bit-identical with a 1 MiB recipe')
    path = fresh('over.dng')
    before = path.read_bytes()
    check(tool.write(path, sized(CAP + 1)) == 'too-large' and path.read_bytes() == before,
          'a byte over 1 MiB is refused, the file untouched')
    set_tag(path, MAGIC + encode(sized(CAP + 1)).encode(), work)
    check(tool.read(path)[0] == 'too-large', 'an oversized recipe in a file reads as too large')

    def reads(label, raw, want):
        target = fresh('case.dng')
        set_tag(target, raw, work)
        before = target.read_bytes()
        got = tool.read(target)[0]
        check(got == want, f'{label}: reads as {want}' + ('' if got == want else f' (got {got})'))
        check(tool.write(target, recipe()) == want and target.read_bytes() == before,
              f'{label}: not rewritten')

    def variant(edit):
        value = recipe()
        edit(value)
        return MAGIC + encode(value).encode()

    removal = lambda v: v['removals'][0]
    broken = {
        'not JSON': MAGIC + b'not json',
        'cut off': MAGIC + encode(recipe()).encode()[:40],
        'empty': MAGIC,
        'another program\'s tag': b'something else entirely',
        'a NUL inside': MAGIC + b'{"version":1\0}',
        'bad UTF-8': MAGIC + b'{"version":1,"base":"\xff\xfe"}',
        'deeply nested': MAGIC + b'[' * 200000,
        'an array': MAGIC + b'[1]',
        'no version': variant(lambda v: v.pop('version')),
        'version 0': variant(lambda v: v.update(version=0)),
        'version text': variant(lambda v: v.update(version='1')),
        'no base': variant(lambda v: v.pop('base')),
        'bad hash': variant(lambda v: v['base'].update(sha256='xy' * 32)),
        'no denoise entry': variant(lambda v: v.pop('denoise')),
        'strength over 1': variant(lambda v: v['denoise'].update(strength=2)),
        'removals not a list': variant(lambda v: v.update(removals={})),
        'a removal not an object': variant(lambda v: v.update(removals=[None])),
        'a short box': variant(lambda v: removal(v).update(box=[1, 2, 3])),
        'a negative box': variant(lambda v: removal(v).update(box=[-1, 0, 8, 6])),
        'two ids alike': variant(lambda v: v['removals'].append(dict(removal(v)))),
        'a mask that is no PNG': variant(lambda v: removal(v).update(mask=b64(b'x' * 100))),
        'a mask of another size': variant(lambda v: removal(v).update(mask=b64(png(6, 8)))),
        'a 16-bit mask': variant(lambda v: removal(v).update(mask=b64(png(8, 6, depth=16)))),
        'a cut-off mask': variant(lambda v: removal(v).update(mask=b64(png(8, 6)[:-6]))),
    }
    for label, raw in broken.items():
        reads(label, raw, 'malformed')
    reads('a newer version', MAGIC + b'{"version":2,"something":"else"}', 'newer')

    path = fresh('invalid.dng')
    before = path.read_bytes()
    check(tool.write(path, dict(recipe(), version=2)) == 'newer'
          and tool.write(path, {'version': 1}) == 'malformed' and path.read_bytes() == before,
          'an invalid recipe is not written')
    junk = work / 'junk.dng'
    junk.write_bytes(b'not an image')
    check(tool.read(junk)[0] == 'io-error' and tool.read(work / 'missing.dng')[0] == 'io-error'
          and tool.write(junk, recipe()) == 'io-error', 'a file that cannot be read or written says so')


# ---------------------------------------------------------------- exports
FORMATS = ('jpeg', 'tiff', 'png', 'webp', 'jxl', 'avif', 'heif', 'exr', 'dng', 'j2k', 'pdf', 'ppm',
           'pfm', 'xcf')
# formats whose exports carry the source's metadata
CARRIES = ('jpeg', 'tiff', 'png', 'webp', 'jxl', 'dng', 'j2k')
OUT = dict(location=False, camera=False, serials=False, description=False, tags=False, history=False)


def unpacked(data):
    """The bytes, with a PNG's compressed text chunks expanded."""
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        return data
    out, at = [data], 8
    while at + 8 <= len(data):
        length, kind = struct.unpack_from('>I4s', data, at)
        body = data[at + 8:at + 8 + length]
        at += 12 + length
        text = None
        if kind == b'zTXt':
            text = zlib.decompress(body.split(b'\0', 1)[1][1:])
        elif kind == b'iTXt':
            rest = body.split(b'\0', 1)[1]
            if rest[0]:
                text = zlib.decompress(rest[2:].split(b'\0', 2)[2])
        if text is not None:
            out.append(text)
            if body.startswith(b'Raw profile type'):
                out.append(bytes.fromhex(b''.join(text.split()[2:]).decode()))
    return b''.join(out)


def has_recipe(path):
    data = unpacked(path.read_bytes())
    return MAGIC in data or MARK.encode() in data or '0xfa17' in ' '.join(tags(path))


def kept(found):
    """The tags an export should share with the same photo's without a recipe."""
    volatile = re.compile(r'Date|Time|Offset|Software|DocumentID|InstanceID|DerivedFrom|neural_restore'
                          r'|history|0xfa17|Strip|XMLPacket|ExifTag|GPSTag|PreservedFileName|RawFileName')
    return {k for k in found if not volatile.search(k)}


def export_matrix(work, tool, source, sizes, formats, label):
    engine = background.Engine(ROOT / 'build/bin/darktable-engine', work)
    try:
        photos = {}
        for size in [0, *sizes]:
            folder = work / str(size)
            folder.mkdir()
            photo = folder / 'photo.dng'
            shutil.copy(source, photo)
            if size:
                assert tool.write(photo, sized(size)) == 'ok', size
                assert has_recipe(photo), 'the detector must see the source\'s recipe'
            photos[size] = engine.call({'cmd': 'open', 'path': str(photo)}, 300)['imgid']
        for fmt in formats:
            for variant, asked in (('all', {'history': True}), ('none', OUT)):
                problems, reference, refused = [], None, False
                for size, imgid in photos.items():
                    out = work / str(size) / f'{variant}.{fmt}'
                    request = {'cmd': 'export', 'imgid': imgid, 'out': str(out), 'format': fmt,
                               'long_edge': 64, 'draft': True} | asked
                    try:
                        engine.call(request, 300)
                    except AssertionError as error:
                        # exiv2 cannot open these to strip what was asked: as
                        # before, the export fails with or without a recipe
                        if size == 0:
                            refused = str(error).split("'error': ")[-1]
                        elif not refused:
                            problems.append(f'{size}: failed: {str(error)[-200:]}')
                        continue
                    if size == 0:
                        reference = tags(out)
                        continue
                    if refused:
                        problems.append(f'{size}: succeeds, but the photo without a recipe failed')
                    if has_recipe(out):
                        problems.append(f'{size}: the recipe is in the export')
                    found = tags(out)
                    lost, gained = kept(reference) - kept(found), kept(found) - kept(reference)
                    if lost or gained:
                        problems.append(f'{size}: lost {sorted(lost)} gained {sorted(gained)}')
                    gps = [k for k in found if 'GPSL' in k]
                    if variant == 'none' and gps:
                        problems.append(f'{size}: location left out, yet {gps}')
                    if variant == 'all' and fmt in CARRIES and label == 'fixture':
                        if 'Xmp.dc.subject' not in found or (fmt in ('jpeg', 'tiff') and not gps):
                            problems.append(f'{size}: keyword or location missing')
                for problem in problems:
                    print('  ' + problem)
                note = f' (refused with or without a recipe: {refused})' if refused else ''
                check(not problems, f'{label} {fmt} {variant}: no recipe, nothing else changed{note}')
        if label == 'fixture':
            for fmt in ('tiff', 'dng'):
                for size, imgid in photos.items():
                    out = work / str(size) / f'positive.{fmt}'
                    engine.call({'cmd': 'export', 'imgid': imgid, 'out': str(out), 'format': fmt,
                                 'positive_copy': True, 'long_edge': 64}, 300)
                    if size:
                        check(not has_recipe(out), f'positive copy {fmt}, {size} bytes: no recipe')
    finally:
        engine.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--dng', type=Path, help="a camera's DNG, copied, for the export checks")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='immage-enhance-') as tmp:
        work = Path(tmp)
        tool = Check(work)
        test_replace(work)
        if not tool.exe.exists():
            check(False, 'build/bin/immage-recipe-check is built')
        else:
            test_recipe(work, tool)
            source = work / 'source.dng'
            source.write_bytes(bayer_dng())
            exiv2(source, 'set Xmp.dc.subject XmpBag exportkeyword', 'set Xmp.dc.title LangAlt exporttitle',
                  'set Exif.GPSInfo.GPSLatitudeRef N', 'set Exif.GPSInfo.GPSLatitude 51/1 30/1 0/1',
                  'set Exif.GPSInfo.GPSLongitudeRef E', 'set Exif.GPSInfo.GPSLongitude 1/1 0/1 0/1', work=work)
            (work / 'matrix').mkdir()
            # small ones reach an export's EXIF; large ones broke XMP storage
            export_matrix(work / 'matrix', tool, source, (600, 40000, 65000, 70000, CAP), FORMATS, 'fixture')
            if args.dng:
                (work / 'camera').mkdir()
                export_matrix(work / 'camera', tool, args.dng, (600, 40000, 65000, CAP),
                              ('jpeg', 'tiff', 'png', 'webp', 'jxl'), 'camera')
    print(f'{len(foundation.FAILURES)} failures')
    sys.exit(1 if foundation.FAILURES else 0)


if __name__ == '__main__':
    main()
