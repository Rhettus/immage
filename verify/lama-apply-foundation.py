#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Focused headless tests for the generative removal Apply foundation helpers
(engine/files.c, engine/strip.cc, engine/library.c; design rev 4).

Runtime, with failure injection:

  - files.c naming: the shared SHA-256 prefix vector (SHA-256("abc") ->
    ba7816bf8f01cfea, the vector export_cmds.rs remove_hash shares), the
    fixed-length reservation/part names, NAME_MAX rejection of an overlong
    target or <target>.xmp sidecar name.
  - files.c sweep: only exact .immage-remove-<16 hex>.reserve and
    .immage-remove-<16 hex>-<job>.part names older than one hour are removed;
    regular export .immage-<hash>.part temps, recent files, visible targets,
    directories and near-miss names are kept.
  - files.c files_publish_no_replace: success, existing-target failure (target
    untouched, temp kept), missing temp, and injected failures -- renameat2
    rejecting RENAME_NOREPLACE (hard-link fallback), link rejected too
    (checksum-verified exclusive-copy fallback), write() returning 0 (must
    fail, not spin), write() failing ENOSPC (no partial target left), and a
    target appearing before the copy (create_new refuses).
  - the dtdata dual-read contract library.c's _entry_identical() relies on,
    exercised through the same file-level primitives dt_dtdata_read_gray()
    calls: a zeroed ref naming only the entry reads back at both sides with
    identical dimensions and pixel bytes after dt_dtdata_file_merge(); a
    missing entry and a checksum-mismatched entry both read NULL with
    dimensions 0; an injected posix_memalign failure (LD_PRELOAD shim) reads
    NULL with dimensions set -- the OOM signal, distinct from missing.

Source checks (no compile): strip.cc's generative_remove_metadata stamps
orientation and lens opcodes without Xmp.darktable.neural_restore while
denoised_metadata keeps it; library.c's import helper takes the rank-2 import
lock, fails on stale rows and verifies the returned row; the inherit helper
requires the dtdata merge before the history copy, copies with
(FALSE, NULL, TRUE, TRUE, FALSE), adds no DELETE/renumber SQL, compares
history rows including op_params and masks_history rows including points
both ways, dual-reads every source entry, and treats library_write_sidecar()'s
TRUE as failure (its documented inverted contract).

    python3 -I verify/lama-apply-foundation.py [--engine build/bin/darktable-engine]

Needs a configured engine build (build/compile_commands.json) and, for the
dtdata runtime test, build/bin/libdarktable.so. No GUI is launched.
"""
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import hashlib

ROOT = Path(__file__).resolve().parent.parent

FAILURES = []


def check(ok, what):
    print(("PASS " if ok else "FAIL ") + what)
    if not ok:
        FAILURES.append(what)


def engine_flags(suffix):
    commands = json.loads((ROOT / "build/compile_commands.json").read_text())
    entry = next(c for c in commands if c["file"].endswith(suffix))
    flags = shlex.split(entry["command"])
    out = flags.index("-o")
    del flags[out:out + 2]
    flags.remove("-c")
    flags.remove(entry["file"])
    return flags, entry["directory"]


def run(args, cwd=None, env=None, timeout=120):
    return subprocess.run(args, cwd=cwd, env=env, timeout=timeout,
                          capture_output=True, text=True)


# ---------------------------------------------------------------- C test: files.c
FILES_TEST = r'''
#define _GNU_SOURCE 1
#include "engine.h"
#include <utime.h>
#include <assert.h>

static int failures = 0;
#define CHECK(cond) do { if(!(cond)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while(0)

// failure injection for files.c: a share rejecting the no-replace rename
// flag, a drive without hard links, and a target whose writes fail. the
// shims call the real functions until the macros below redirect files.c
static int shim_rename_einval = 0;
static int shim_link_eperm = 0;
static int shim_write_mode = 0; // 1: write returns 0, 2: write fails ENOSPC
static char shim_write_match[PATH_MAX] = { 0 };

static int test_renameat2(int o, const char *op, int n, const char *np, unsigned f)
{
  if(shim_rename_einval) { errno = EINVAL; return -1; }
  return renameat2(o, op, n, np, f);
}
static int test_link(const char *a, const char *b)
{
  if(shim_link_eperm) { errno = EPERM; return -1; }
  return link(a, b);
}
static ssize_t test_write(int fd, const void *buf, size_t n)
{
  if(shim_write_mode && shim_write_match[0])
  {
    char proc[64], path[PATH_MAX];
    snprintf(proc, sizeof proc, "/proc/self/fd/%d", fd);
    const ssize_t len = readlink(proc, path, sizeof path - 1);
    if(len > 0)
    {
      path[len] = '\0';
      if(strstr(path, shim_write_match))
      {
        if(shim_write_mode == 1) return 0;
        errno = ENOSPC;
        return -1;
      }
    }
  }
  return write(fd, buf, n);
}
#define renameat2 test_renameat2
#define link test_link
#define write test_write
#include "files.c"
#undef renameat2
#undef link
#undef write

static void put(const char *path, const char *content, const int old)
{
  CHECK(g_file_set_contents(path, content, -1, NULL));
  if(old)
  {
    struct utimbuf t = { time(NULL) - 7200, time(NULL) - 7200 };
    CHECK(utime(path, &t) == 0);
  }
}

static char *slurp(const char *path)
{
  gchar *data = NULL;
  CHECK(g_file_get_contents(path, &data, NULL, NULL));
  return data;
}

int main(int argc, char **argv)
{
  CHECK(argc == 4);
  const char *dir = argv[1], *want_hash = argv[2], *hash_path = argv[3];
  char hash[FILES_REMOVE_HASH_LEN + 1];

  // the shared vector: SHA-256("abc") -> ba7816bf8f01cfea (export_cmds.rs)
  CHECK(files_remove_hash("abc", hash) && !strcmp(hash, "ba7816bf8f01cfea"));
  CHECK(strlen(hash) == FILES_REMOVE_HASH_LEN);
  // an absolute target path, the vector python computed with hashlib
  CHECK(files_remove_hash(hash_path, hash) && !strcmp(hash, want_hash));
  CHECK(!files_remove_hash(NULL, hash) && !files_remove_hash("", hash));

  // the fixed-length hidden names beside a target
  gchar *target = g_build_filename(dir, "IMG_1-removed.dng", NULL);
  CHECK(files_remove_hash(target, hash));
  gchar *want_res = g_strdup_printf(".immage-remove-%s.reserve", hash);
  gchar *want_part = g_strdup_printf(".immage-remove-%s-42.part", hash);
  gchar *res = files_remove_reservation_path(target);
  gchar *part = files_remove_part_path(target, "42");
  CHECK(res && part);
  gchar *rb = g_path_get_basename(res), *pb = g_path_get_basename(part);
  CHECK(!strcmp(rb, want_res) && !strcmp(pb, want_part));
  CHECK(strlen(rb) == strlen(".immage-remove-") + FILES_REMOVE_HASH_LEN + strlen(".reserve"));
  CHECK(!strcmp(g_path_get_dirname(res), dir));
  CHECK(files_remove_part_path(target, "") == NULL);
  char bigjob[300];
  memset(bigjob, 'j', sizeof bigjob - 1);
  bigjob[sizeof bigjob - 1] = '\0';
  CHECK(files_remove_part_path(target, bigjob) == NULL); // would exceed NAME_MAX
  CHECK(files_remove_reservation_path(NULL) == NULL);

  // NAME_MAX validation of the target and its exact <target>.xmp sidecar
  char *err = NULL;
  char name[300];
  memset(name, 'a', 251); memcpy(name + 247, ".dng", 4); name[251] = '\0'; // 251 bytes
  gchar *p251 = g_build_filename(dir, name, NULL);
  CHECK(files_remove_target_name_valid(p251, &err) && err == NULL); // 251 + .xmp = 255
  name[251] = 'a'; name[252] = '\0';                                 // 252 bytes
  gchar *p252 = g_build_filename(dir, name, NULL);
  CHECK(!files_remove_target_name_valid(p252, &err) && err && strstr(err, "sidecar"));
  g_free(err); err = NULL;
  memset(name, 'a', 256); name[256] = '\0';
  gchar *p256 = g_build_filename(dir, name, NULL);
  CHECK(!files_remove_target_name_valid(p256, &err) && err && strstr(err, "too long"));
  g_free(err); err = NULL;
  CHECK(!files_remove_target_name_valid("", &err) && err);
  g_free(err); err = NULL;

  // the sweep: only exact hidden names older than one hour
  gchar *sweep = g_build_filename(dir, "sweep", NULL);
  CHECK(g_mkdir_with_parents(sweep, 0700) == 0);
  char h2[FILES_REMOVE_HASH_LEN + 1], h3[FILES_REMOVE_HASH_LEN + 1];
  CHECK(files_remove_hash("/other/target-a.dng", h2));
  CHECK(files_remove_hash("/other/target-b.dng", h3));
  gchar *f;
  f = g_strdup_printf("%s/.immage-remove-%s.reserve", sweep, hash);   put(f, "x", 1); g_free(f); // swept
  f = g_strdup_printf("%s/.immage-remove-%s-7.part", sweep, hash);     put(f, "x", 1); g_free(f); // swept
  f = g_strdup_printf("%s/.immage-remove-%s.reserve", sweep, h2);      put(f, "x", 0); g_free(f); // recent: kept
  f = g_strdup_printf("%s/.immage-remove-%s-7.part", sweep, h2);       put(f, "x", 0); g_free(f); // recent: kept
  f = g_strdup_printf("%s/.immage-%s.part", sweep, hash);              put(f, "x", 1); g_free(f); // export temp: kept
  f = g_strdup_printf("%s/.immage-remove-%.15s.reserve", sweep, hash); put(f, "x", 1); g_free(f); // short hash: kept
  f = g_strdup_printf("%s/.immage-remove-zzzzzzzzzzzzzzzz.reserve", sweep); put(f, "x", 1); g_free(f); // kept
  f = g_strdup_printf("%s/.immage-remove-%s.reserve.xmp", sweep, hash); put(f, "x", 1); g_free(f); // kept
  f = g_strdup_printf("%s/photo-removed.dng", sweep);                  put(f, "x", 1); g_free(f); // visible: kept
  f = g_strdup_printf("%s/.immage-remove-%s-a.b.part", sweep, hash);   put(f, "x", 1); g_free(f); // dotted job: kept
  f = g_strdup_printf("%s/.immage-remove-%s-.part", sweep, hash);      put(f, "x", 1); g_free(f); // empty job: kept
  f = g_strdup_printf("%s/.immage-remove-%s.reserve", sweep, h3);
  CHECK(g_mkdir_with_parents(f, 0700) == 0);                          // directory: kept
  struct utimbuf old = { time(NULL) - 7200, time(NULL) - 7200 };
  CHECK(utime(f, &old) == 0);
  g_free(f);
  CHECK(files_remove_sweep(sweep) == 2);
  f = g_strdup_printf("%s/.immage-remove-%s.reserve", sweep, hash);
  CHECK(!g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%s-7.part", sweep, hash);
  CHECK(!g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%s.reserve", sweep, h2);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-%s.part", sweep, hash);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/photo-removed.dng", sweep);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%s.reserve", sweep, h3);
  CHECK(g_file_test(f, G_FILE_TEST_IS_DIR)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%.15s.reserve", sweep, hash);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-zzzzzzzzzzzzzzzz.reserve", sweep);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%s.reserve.xmp", sweep, hash);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%s-a.b.part", sweep, hash);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  f = g_strdup_printf("%s/.immage-remove-%s-.part", sweep, hash);
  CHECK(g_file_test(f, G_FILE_TEST_EXISTS)); g_free(f);
  CHECK(files_remove_sweep("/nonexistent/dir") == 0);

  // publication: success consumes the temp and lands the content
  gchar *t1 = g_build_filename(dir, "t1.part", NULL);
  gchar *g1 = g_build_filename(dir, "g1.dng", NULL);
  put(t1, "hello world", 0);
  CHECK(files_publish_no_replace(t1, g1, &err) && err == NULL);
  CHECK(!g_file_test(t1, G_FILE_TEST_EXISTS));
  gchar *data = slurp(g1);
  CHECK(data && !strcmp(data, "hello world"));
  g_free(data);

  // an existing target is never replaced; the temp stays for the caller
  gchar *t2 = g_build_filename(dir, "t2.part", NULL);
  gchar *g2 = g_build_filename(dir, "g2.dng", NULL);
  put(g2, "original", 0);
  put(t2, "new", 0);
  CHECK(!files_publish_no_replace(t2, g2, &err) && err && strstr(err, "already exists"));
  g_free(err); err = NULL;
  data = slurp(g2);
  CHECK(data && !strcmp(data, "original"));
  g_free(data);
  data = slurp(t2);
  CHECK(data && !strcmp(data, "new"));
  g_free(data);

  // a missing temp fails clearly
  CHECK(!files_publish_no_replace("/nonexistent/temp.part", g2, &err) && err);
  g_free(err); err = NULL;
  CHECK(!files_publish_no_replace(NULL, g2, &err) && err);
  g_free(err); err = NULL;

  // injected: renameat2 rejects the flag -> the hard-link fallback publishes
  shim_rename_einval = 1;
  gchar *t3 = g_build_filename(dir, "t3.part", NULL);
  gchar *g3 = g_build_filename(dir, "g3.dng", NULL);
  put(t3, "via link", 0);
  CHECK(files_publish_no_replace(t3, g3, &err) && err == NULL);
  CHECK(!g_file_test(t3, G_FILE_TEST_EXISTS));
  data = slurp(g3);
  CHECK(data && !strcmp(data, "via link"));
  g_free(data);

  // injected: link rejected too -> the checksum-verified exclusive copy
  shim_link_eperm = 1;
  gchar *t4 = g_build_filename(dir, "t4.part", NULL);
  gchar *g4 = g_build_filename(dir, "g4.dng", NULL);
  put(t4, "via verified copy", 0);
  CHECK(files_publish_no_replace(t4, g4, &err) && err == NULL);
  CHECK(!g_file_test(t4, G_FILE_TEST_EXISTS));
  data = slurp(g4);
  CHECK(data && !strcmp(data, "via verified copy"));
  g_free(data);

  // injected: write() returns 0 -> fails, never spins, no partial target
  gchar *t5 = g_build_filename(dir, "t5.part", NULL);
  gchar *g5 = g_build_filename(dir, "g5.dng", NULL);
  put(t5, "zero write", 0);
  shim_write_mode = 1;
  g_strlcpy(shim_write_match, "g5.dng", sizeof shim_write_match);
  CHECK(!files_publish_no_replace(t5, g5, &err) && err);
  g_free(err); err = NULL;
  CHECK(!g_file_test(g5, G_FILE_TEST_EXISTS));
  CHECK(g_file_test(t5, G_FILE_TEST_EXISTS));

  // injected: write() fails ENOSPC -> no partial target, temp kept
  gchar *t6 = g_build_filename(dir, "t6.part", NULL);
  gchar *g6 = g_build_filename(dir, "g6.dng", NULL);
  put(t6, "full disk", 0);
  shim_write_mode = 2;
  g_strlcpy(shim_write_match, "g6.dng", sizeof shim_write_match);
  CHECK(!files_publish_no_replace(t6, g6, &err) && err);
  g_free(err); err = NULL;
  CHECK(!g_file_test(g6, G_FILE_TEST_EXISTS));
  CHECK(g_file_test(t6, G_FILE_TEST_EXISTS));
  shim_write_mode = 0;
  shim_write_match[0] = '\0';

  // injected: the target appears before the copy -> create_new refuses
  gchar *t7 = g_build_filename(dir, "t7.part", NULL);
  gchar *g7 = g_build_filename(dir, "g7.dng", NULL);
  put(t7, "racer", 0);
  put(g7, "won the race", 0);
  CHECK(!files_publish_no_replace(t7, g7, &err) && err && strstr(err, "already exists"));
  g_free(err); err = NULL;
  data = slurp(g7);
  CHECK(data && !strcmp(data, "won the race"));
  g_free(data);
  CHECK(g_file_test(t7, G_FILE_TEST_EXISTS));
  shim_link_eperm = 0;
  shim_rename_einval = 0;

  if(failures) fprintf(stderr, "%d checks failed\n", failures);
  return failures ? 1 : 0;
}
'''

# ------------------------------------------------------- C test: dtdata contract
DTDATA_TEST = r'''
#include "common/dtdata.h"
#include <glib.h>
#include <glib/gstdio.h>
#include <archive.h>
#include <archive_entry.h>
#include <string.h>
#include <stdio.h>

static int failures = 0;
#define CHECK(cond) do { if(!(cond)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #cond); failures++; } } while(0)

// read one zip entry's bytes (for building the checksum-mismatched sidecar)
static GBytes *zip_entry(const char *path, const char *name)
{
  struct archive *r = archive_read_new();
  archive_read_support_format_zip(r);
  GBytes *out = NULL;
  if(archive_read_open_filename(r, path, 10240) == ARCHIVE_OK)
  {
    struct archive_entry *e;
    while(archive_read_next_header(r, &e) == ARCHIVE_OK)
    {
      const char *n = archive_entry_pathname(e);
      if(!n || strcmp(n, name)) continue;
      GByteArray *buf = g_byte_array_new();
      const void *blk;
      size_t size;
      int64_t off;
      while(archive_read_data_block(r, &blk, &size, &off) == ARCHIVE_OK)
        g_byte_array_append(buf, blk, size);
      out = g_byte_array_free_to_bytes(buf);
      break;
    }
    archive_read_close(r);
  }
  archive_read_free(r);
  return out;
}

// write a zip holding `name` with `bytes` -- a name whose SHA-1 does not
// match its content, the checksum-mismatch case
static gboolean write_zip(const char *path, const char *name, const void *bytes, const gsize len)
{
  struct archive *w = archive_write_new();
  archive_write_set_format_zip(w);
  gboolean ok = archive_write_open_filename(w, path) == ARCHIVE_OK;
  if(ok)
  {
    struct archive_entry *e = archive_entry_new();
    archive_entry_set_pathname(e, name);
    archive_entry_set_size(e, (int64_t)len);
    archive_entry_set_filetype(e, AE_IFREG);
    archive_entry_set_perm(e, 0644);
    ok = archive_write_header(w, e) == ARCHIVE_OK
         && archive_write_data(w, bytes, len) == (ssize_t)len;
    archive_entry_free(e);
    archive_write_close(w);
  }
  archive_write_free(w);
  return ok;
}

int main(int argc, char **argv)
{
  CHECK(argc >= 2);
  const char *dir = argv[1];
  const gboolean oom_only = argc > 2 && !strcmp(argv[2], "oom");
  gchar *src = g_build_filename(dir, "src.dtdata", NULL);
  gchar *dst = g_build_filename(dir, "dst.dtdata", NULL);
  gchar *corrupt = g_build_filename(dir, "corrupt.dtdata", NULL);

  const int w = 37, h = 23;
  float *m1 = g_new(float, (size_t)w * h), *m2 = g_new(float, (size_t)w * h);
  for(int i = 0; i < w * h; i++)
  {
    m1[i] = (float)(i % 251) / 250.0f;
    m2[i] = (float)((i * 7) % 253) / 252.0f;
  }
  dt_dtdata_ref_t ref1 = { 0 }, ref2 = { 0 };
  CHECK(dt_dtdata_file_write_gray(src, DT_DTDATA_KIND_MASK, DT_DTDATA_ORIGIN_AUTHORITATIVE,
                                  "test", m1, w, h, 8, &ref1));
  CHECK(dt_dtdata_file_write_gray(src, DT_DTDATA_KIND_MASK, DT_DTDATA_ORIGIN_AUTHORITATIVE,
                                  "test", m2, w, h, 16, &ref2));
  CHECK(ref1.entry[0] && ref2.entry[0] && strcmp(ref1.entry, ref2.entry));

  if(oom_only)
  {
    // the trigger file arms the LD_PRELOAD posix_memalign shim; the read must
    // fail with dimensions SET (the OOM signal), not dimensions 0
    gchar *trigger = g_build_filename(dir, "oom.armed", NULL);
    CHECK(g_file_set_contents(trigger, "1", -1, NULL));
    int ww = 0, hh = 0;
    float *mask = dt_dtdata_file_read_gray(src, &ref1, &ww, &hh);
    CHECK(!mask);
    CHECK(ww == w && hh == h); // intact entry, no memory: dimensions set
    g_unlink(trigger);
    g_free(trigger);
    g_free(src); g_free(dst); g_free(corrupt);
    g_free(m1); g_free(m2);
    if(failures) fprintf(stderr, "%d checks failed\n", failures);
    return failures ? 1 : 0;
  }

  // the merge dt_dtdata_merge() performs, then the dual read _entry_identical()
  // does: a zeroed ref naming only the entry, read at both sides
  CHECK(dt_dtdata_file_merge(src, dst));
  GList *se = dt_dtdata_file_list_entries(src);
  GList *de = dt_dtdata_file_list_entries(dst);
  CHECK(g_list_length(se) == 2 && g_list_length(de) == 2);
  for(GList *l = se; l; l = g_list_next(l))
  {
    const char *name = l->data;
    CHECK(g_list_find_custom(de, name, (GCompareFunc)g_strcmp0) != NULL);
    dt_dtdata_ref_t ref = { 0 };
    g_strlcpy(ref.entry, name, sizeof ref.entry);
    int sw = 0, sh = 0, dw = 0, dh = 0;
    float *sm = dt_dtdata_file_read_gray(src, &ref, &sw, &sh);
    float *dm = dt_dtdata_file_read_gray(dst, &ref, &dw, &dh);
    CHECK(sm && dm);
    CHECK(sw == dw && sh == dh && sw == w && sh == h);
    if(sm && dm)
      CHECK(!memcmp(sm, dm, (size_t)sw * (size_t)sh * sizeof(float)));
    dt_free_align(sm);
    dt_free_align(dm);
  }

  // missing entry: NULL with dimensions 0
  dt_dtdata_ref_t bogus = { 0 };
  g_strlcpy(bogus.entry, "mask-0000000000000000000000000000000000000000.png", sizeof bogus.entry);
  int bw = 0, bh = 0;
  float *bm = dt_dtdata_file_read_gray(dst, &bogus, &bw, &bh);
  CHECK(!bm && bw == 0 && bh == 0);

  // checksum mismatch: src's entry name holding the other entry's bytes
  GBytes *other = zip_entry(src, ref2.entry);
  CHECK(other != NULL);
  if(other)
  {
    gsize len = 0;
    const void *bytes = g_bytes_get_data(other, &len);
    CHECK(write_zip(corrupt, ref1.entry, bytes, len));
    int cw = 0, ch = 0;
    float *cm = dt_dtdata_file_read_gray(corrupt, &ref1, &cw, &ch);
    CHECK(!cm && cw == 0 && ch == 0);
    g_bytes_unref(other);
  }

  g_list_free_full(se, g_free);
  g_list_free_full(de, g_free);
  g_free(src); g_free(dst); g_free(corrupt);
  g_free(m1); g_free(m2);
  if(failures) fprintf(stderr, "%d checks failed\n", failures);
  return failures ? 1 : 0;
}
'''

OOM_SHIM = r'''
#define _GNU_SOURCE 1
#include <stdlib.h>
#include <unistd.h>
#include <errno.h>
#include <dlfcn.h>

// fails posix_memalign while the trigger file named by IMMAGE_TEST_OOM_FILE
// exists, so a decode hits its out-of-memory path on demand
int posix_memalign(void **memptr, size_t alignment, size_t size)
{
  static int (*real)(void **, size_t, size_t) = NULL;
  if(!real) real = (int (*)(void **, size_t, size_t))dlsym(RTLD_NEXT, "posix_memalign");
  const char *trigger = getenv("IMMAGE_TEST_OOM_FILE");
  if(trigger && access(trigger, F_OK) == 0) return ENOMEM;
  return real(memptr, alignment, size);
}
'''


def compile_c(flags, cwd, source, output, extra_flags, libs):
    with tempfile.TemporaryDirectory(prefix="immage-apply-foundation-") as tmp:
        src = Path(tmp) / "test.c"
        src.write_text(source)
        cmd = flags + extra_flags + [str(src), "-o", str(output)] + libs
        result = run(cmd, cwd=cwd)
        if result.returncode != 0:
            print(result.stderr[-4000:])
            return False
        return True


def main():
    flags, cwd = engine_flags("/engine/files.c")
    glib = shlex.split(subprocess.check_output(
        ["pkg-config", "--cflags", "--libs", "glib-2.0", "gio-2.0"], text=True))
    engine_inc = ["-I" + str(ROOT / "engine")]

    with tempfile.TemporaryDirectory(prefix="immage-apply-foundation-run-") as work:
        work = Path(work)

        # ---- runtime: files.c helpers, with injected failures
        test_a = work / "files-test"
        ok = compile_c(flags, cwd, FILES_TEST, test_a,
                       engine_inc + ["-ffunction-sections", "-fdata-sections"],
                       ["-Wl,--gc-sections"] + glib)
        check(ok, "files.c helper test compiles with the engine's flags")
        if ok:
            target = str(work / "IMG_1-removed.dng")
            want = hashlib.sha256(target.encode()).hexdigest()[:16]
            result = run([str(test_a), str(work), want, target], timeout=60)
            print(result.stderr[-3000:] if result.returncode else "", end="")
            check(result.returncode == 0,
                  "files.c naming, sweep and no-replace publication incl. injected failures"
                  + ("" if result.returncode == 0 else f" (rc={result.returncode})"))

        # ---- runtime: the dtdata dual-read contract through libdarktable.so
        libdt = ROOT / "build/bin/libdarktable.so"
        check(libdt.exists(), "build/bin/libdarktable.so exists for the dtdata runtime test")
        test_b = work / "dtdata-test"
        ok = False
        if libdt.exists():
            ok = compile_c(flags, cwd, DTDATA_TEST, test_b,
                           ["-I" + str(ROOT / "darktable/src"), "-I" + str(ROOT / "build/bin")],
                           ["-L" + str(ROOT / "build/bin"), "-ldarktable",
                            "-Wl,-rpath," + str(ROOT / "build/bin"),
                            "-larchive"] + glib)
        check(ok, "dtdata contract test compiles and links against libdarktable.so")
        if ok:
            result = run([str(test_b), str(work)], timeout=60)
            print(result.stderr[-3000:] if result.returncode else "", end="")
            check(result.returncode == 0,
                  "dtdata merge + dual read identical; missing and checksum-mismatch read NULL with dimensions 0")

            # injected OOM: an LD_PRELOAD posix_memalign shim, armed by a file
            shim_src = work / "oom-shim.c"
            shim_src.write_text(OOM_SHIM)
            shim = work / "oom-shim.so"
            result = run(["cc", "-shared", "-fPIC", "-o", str(shim), str(shim_src), "-ldl"])
            check(result.returncode == 0, "OOM injection shim compiles")
            if result.returncode == 0:
                env = dict(os.environ)
                env["LD_PRELOAD"] = str(shim)
                env["IMMAGE_TEST_OOM_FILE"] = str(work / "oom.armed")
                result = run([str(test_b), str(work), "oom"], env=env, timeout=60)
                print(result.stderr[-3000:] if result.returncode else "", end="")
                check(result.returncode == 0,
                      "injected OOM reads NULL with dimensions set (distinct from missing/checksum)")

    # ---- source checks
    strip = (ROOT / "engine/strip.cc").read_text()
    strip_h = (ROOT / "engine/strip.h").read_text()
    library = (ROOT / "engine/library.c").read_text()
    files = (ROOT / "engine/files.c").read_text()
    engine_h = (ROOT / "engine/engine.h").read_text()
    baseline = (ROOT / "engine/lama_baseline.c").read_text()
    remove = (ROOT / "engine/lama_remove.c").read_text()

    check(baseline.count('if(!*err) *err = g_strdup("LaMa inference callback failed");') == 4
          and '*err = g_strdup("LaMa inference callback failed");' in baseline,
          "all inference paths preserve the callback's specific error")
    check('only JPEG LDR images are supported for generative removal' in baseline
          and 'g_ascii_strcasecmp(extension, ".jpg")' in baseline
          and 'g_ascii_strcasecmp(extension, ".jpeg")' in baseline,
          "non-JPEG LDR sources are refused before the JPEG decoder")
    jpeg_start = remove.index("else // LAMA_BASELINE_KIND_JPEG_U8_4CH")
    jpeg_body = remove[jpeg_start:remove.index("// Check cancellation before publication", jpeg_start)]
    write_at = jpeg_body.index("dt_imageio_jpeg_write")
    exif_at = jpeg_body.index("dt_exif_write_blob")
    icc_at = jpeg_body.index("embed_profile")
    check("native_w, native_h, 95, NULL, 0" in jpeg_body
          and write_at < exif_at < icc_at
          and "native_h, 95, exif, exif_len" not in jpeg_body,
          "JPEG Apply writes pixels, merges EXIF through exiv2, then embeds ICC")
    check("gboolean generative_remove_metadata(const char *path, const int orientation, const dt_image_t *src,"
          in strip and "const void *blob, const int size)" in strip
          and "generative_remove_metadata" in strip_h,
          "strip.cc/h declare and define generative_remove_metadata with the source EXIF blob")
    gen_start = strip.index("gboolean generative_remove_metadata")
    gen_body = strip[gen_start:strip.index("\n}", gen_start)]
    check("neural_restore" not in gen_body,
          "generative_remove_metadata does not write Xmp.darktable.neural_restore")
    check('"Xmp.immage.generativeRemove"' in gen_body,
          "generative_remove_metadata writes the distinct Immage provenance marker")
    check("_generated_camera_ids(path, blob, size)" in gen_body
          and 'std::string("Exif.Image.") + tag' in strip
          and 'for(const char *tag : { "Make", "Model" })' in strip,
          "native CFA removal restores only the source Make/Model for maker-note lens detection")
    shared_start = strip.index("_generated_metadata(const char *path")
    shared_body = strip[shared_start:strip.index("gboolean denoised_metadata")]
    check('Exif.Image.Orientation' in shared_body and "_lens_opcodes" in shared_body,
          "the shared stamp writes the source orientation and embedded lens opcodes")
    den_start = strip.index("gboolean denoised_metadata")
    den_body = strip[den_start:strip.index("\n}", den_start)]
    check('"Xmp.darktable.neural_restore", "raw-denoise"' in den_body,
          "denoised_metadata keeps its existing neural_restore behavior")

    check("dt_imgid_t library_import_generated(const char *path, char **err)" in library
          and "gboolean library_generated_name_stale(const char *path, char **err)" in library
          and "gboolean library_inherit_generative_remove(const dt_imgid_t src, const dt_imgid_t dst, char **err)" in library
          and all(name in engine_h for name in
                  ["library_import_generated", "library_generated_name_stale",
                   "library_inherit_generative_remove", "files_publish_no_replace",
                   "files_remove_sweep", "files_remove_hash",
                   "files_remove_reservation_path", "files_remove_part_path",
                   "files_remove_target_name_valid"])
          and "generative_remove_metadata" in strip_h,
          "engine.h and strip.h declare every new helper")

    imp_start = library.index("dt_imgid_t library_import_generated(const char *path, char **err)")
    imp_body = library[imp_start:library.index("\ngboolean library_is_snapshot", imp_start)]
    check("eng_lock(&_import_lock, ENG_LOCK_IMPORT)" in imp_body,
          "library_import_generated keeps the existing rank-2 import ownership")
    check("G_FILE_TEST_EXISTS" in imp_body and "stale library row" in imp_body,
          "library_import_generated fails clearly on a stale row whose file is absent")
    check("dt_image_full_path(real" in imp_body and "not inheriting onto it" in imp_body,
          "library_import_generated verifies the returned row before inheritance")

    inh_start = library.index("gboolean library_inherit_generative_remove(const dt_imgid_t src")
    inh_body = library[inh_start:]
    inh_body = inh_body[:inh_body.index("\ngboolean library_is_snapshot")]
    merge_at = inh_body.index("dt_dtdata_merge(src, dst)")
    copy_at = inh_body.index("dt_history_copy_and_paste_on_image(src, dst, FALSE, NULL, TRUE, TRUE, FALSE)")
    check(merge_at < copy_at,
          "the checked dtdata merge is required BEFORE the history copy")
    check(copy_at < inh_body.index("_history_flags_copy(src, dst, &msg)")
          < inh_body.index('_rows_identical(src, dst, "history"'),
          "history-related flags are restored after replacement and before verification")
    snapshot_start = library.index("dt_imgid_t library_snapshot(const dt_imgid_t imgid)")
    snapshot_body = library[snapshot_start:library.index("\nvoid library_snapshot_remove", snapshot_start)]
    check("_history_flags_copy(imgid, snap, NULL)" in snapshot_body,
          "the hold-time snapshot preserves the source's automatic-preset state")
    check("DELETE" not in inh_body and "UPDATE main.history" not in inh_body
          and "dt_history_compress_on_image" not in inh_body,
          "the inherit helper adds no DELETE/strip/renumber SQL")
    check('_rows_identical(src, dst, "history"' in inh_body and "op_params" in inh_body
          and '_rows_identical(src, dst, "masks_history"' in inh_body and "points" in inh_body
          and "EXCEPT" in library,
          "history rows (op_params included) and masks_history rows (points included) are compared both ways")
    check(library.count("dt_dtdata_read_gray(") >= 2 and "_entry_identical(src, dst" in inh_body,
          "every source entry is dual-read at src and dst with identical dimensions and pixels")
    check("if(library_write_sidecar(dst))" in inh_body
          and "if(!library_write_sidecar" not in inh_body,
          "library_write_sidecar()'s TRUE-means-failure contract is honored")
    check(inh_body.index("dt_history_hash_write_from_history") < inh_body.index("library_write_sidecar(dst)"),
          "the history hash and sidecar are written only after every check passes")
    check("eng_lock" not in inh_body,
          "the inherit helper takes no engine lock")

    check("renameat2(AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE)" in files
          and "renamex_np(from, to, RENAME_EXCL)" in files
          and "MoveFileW" in files
          and "O_WRONLY | O_CREAT | O_EXCL" in files,
          "files.c mirrors rename_no_replace on Linux, macOS and Windows plus the exclusive-copy fallback")
    check("if(w <= 0)" in files,
          "the exclusive-copy write loop treats write()==0 as an error, not a spin")
    check('".immage-remove-"' in files and "FILES_REMOVE_HASH_LEN" in engine_h,
          "the sweep and names use the exact .immage-remove- prefix and 16-hex hash")

    print()
    if FAILURES:
        print(f"{len(FAILURES)} check(s) FAILED:")
        for failure in FAILURES:
            print("  - " + failure)
        return 1
    print("all lama-apply-foundation checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
