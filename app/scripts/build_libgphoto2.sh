#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

# Build the private libgphoto2 runtime used by the experimental USB driver.
# Ubuntu: libusb-1.0-0-dev, libltdl-dev, patchelf.
# macOS: Homebrew libusb, libtool and pkgconf.
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
destination=${1:-$root/build/libgphoto2}
mkdir -p "$(dirname "$destination")"
destination=$(cd "$(dirname "$destination")" && pwd)/$(basename "$destination")
version=2.5.34
archive="libgphoto2-$version.tar.bz2"
url="https://downloads.sourceforge.net/project/gphoto/libgphoto/$version/$archive"
sha=5df9e774eb4ab6087a193afff84dcafe9f666e3443fe29e73e6779f659ff7f28
script_hash=$(shasum -a 256 "$0" | cut -c1-12)
stamp_text="$version $script_hash"

if [ "$#" -lt 2 ]; then
    if [ "$(head -n 1 "$destination/.immage-libgphoto2-stamp" 2>/dev/null)" = "$stamp_text" ]; then
        echo "libgphoto2 $version already staged in $destination"
        exit 0
    fi
    prebuilt=${IMMAGE_LIBGPHOTO2_PREBUILT:-/opt/immage-deps/libgphoto2}
    if [ "$destination" != "$prebuilt" ] \
       && [ "$(head -n 1 "$prebuilt/.immage-libgphoto2-stamp" 2>/dev/null)" = "$stamp_text" ]; then
        echo "libgphoto2 $version: using prebuilt copy from $prebuilt"
        if [ -e "$destination" ]; then
            [ -f "$destination/.immage-libgphoto2" ] || { echo "refusing to overwrite non-libgphoto2 staging directory: $destination" >&2; exit 1; }
            rm -rf "$destination"
        fi
        cp -a "$prebuilt" "$destination"
        exit 0
    fi
fi

case "$(uname -s)" in
    Linux)
        jobs=$(getconf _NPROCESSORS_ONLN)
        ;;
    Darwin)
        jobs=$(sysctl -n hw.ncpu)
        libtool_prefix=$(brew --prefix libtool)
        usb_prefix=$(brew --prefix libusb)
        export LTDLINCL="-I$libtool_prefix/include"
        export LIBLTDL="-L$libtool_prefix/lib -lltdl"
        export PKG_CONFIG_PATH="$usb_prefix/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
        ;;
    *) echo "libgphoto2 staging supports Linux and macOS" >&2; exit 1 ;;
esac

work=$(mktemp -d "$(dirname "$destination")/.libgphoto2.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
if [ "$#" -ge 2 ]; then
    cp "$2" "$work/$archive"
else
    curl -fsSL --retry 3 "$url" -o "$work/$archive"
fi
(
    cd "$work"
    printf '%s  %s\n' "$sha" "$archive" | shasum -a 256 -c -
    tar -xf "$archive"
    cd "libgphoto2-$version"
    # Look beside the loaded libraries when the user has not set a module path.
    # The normal prefix lookup cannot find modules after an AppImage or DMG moves.
    python3 -I - <<'PY'
from pathlib import Path

helper = """
/* Immage's portable runtime puts driver modules beside the library. */
static const char *
immage_driver_directory (const char *override, const char *fallback,
                         const char *subdir, char *result, size_t capacity)
{
    static const char image_anchor = 1;
    Dl_info info;
    const char *slash;
    int length;

    if (override)
        return override;
    if (!dladdr (&image_anchor, &info) || !info.dli_fname)
        return fallback;
    slash = strrchr (info.dli_fname, '/');
    if (!slash)
        return fallback;
    length = snprintf (result, capacity, "%.*s/%s",
                       (int) (slash - info.dli_fname), info.dli_fname, subdir);
    return length >= 0 && (size_t)length < capacity ? result : fallback;
}
"""
drivers = (
    ("libgphoto2/gphoto2-abilities-list.c", "camlib_env", "CAMLIBS", "camlibs"),
    ("libgphoto2_port/libgphoto2_port/gphoto2-port-info-list.c",
     "iolibs_env", "IOLIBS", "iolibs"),
)
for name, env, fallback, group in drivers:
    path = Path(name)
    content = path.read_text()
    include = "#include <ltdl.h>"
    declaration = f"const char *{group} = ({env} != NULL)?{env}:{fallback};"
    assert content.count(include) == 1 and content.count(declaration) == 1, path
    content = content.replace(include, include + "\n#include <dlfcn.h>\n#include <limits.h>\n" + helper)
    if "#define _GNU_SOURCE" not in content:
        content = content.replace("#define _DARWIN_C_SOURCE", "#define _GNU_SOURCE\n#define _DARWIN_C_SOURCE", 1)
    content = content.replace(
        declaration,
        f'char module_dir[PATH_MAX];\n\tconst char *{group} = immage_driver_directory '
        f'({env}, {fallback}, "{group}", module_dir, sizeof (module_dir));',
    )
    path.write_text(content)
PY
    prefix="$work/install"
    ./configure --prefix="$prefix" --libdir="$prefix/lib" \
        camlibdir="$prefix/camlibs" iolibdir="$prefix/iolibs" \
        --with-camlibs=ptp2 --disable-static --disable-nls \
        --disable-serial --disable-disk --disable-ptpip --without-libusb \
        --without-jpeg --without-libxml-2.0 --without-libcurl \
        --without-gdlib --without-libtiff-4 --without-libexif
    make -j"$jobs"
    make install
)

python3 -I - "$work" "$destination" "$version" "$url" "$root/app/scripts/check_libgphoto2.py" <<'PY'
import os
import platform
from pathlib import Path
import shutil
import subprocess
import sys

work, destination = map(Path, sys.argv[1:3])
version, source_url, check_runtime = sys.argv[3:]
source = work / f"libgphoto2-{version}"
prefix = work / "install"
stage = work / "runtime"
licenses = stage / "licenses"
licenses.mkdir(parents=True)
shutil.copyfile(source / "COPYING", licenses / "libgphoto2.txt")
shutil.copyfile(source / "libgphoto2_port" / "COPYING.LIB", licenses / "libgphoto2_port.txt")
shutil.copyfile(source / "AUTHORS", licenses / "libgphoto2-AUTHORS.txt")

mac = platform.system() == "Darwin"
core = "libgphoto2.6.dylib" if mac else "libgphoto2.so.6"
port = "libgphoto2_port.12.dylib" if mac else "libgphoto2_port.so.12"


def copy(path, target):
    shutil.copyfile(path, target)
    target.chmod(0o755)
    return target


def output(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs)


def run(*args):
    subprocess.run(args, check=True)


def copy_module(group, name):
    (stage / group).mkdir()
    for suffix in ("so", "dylib"):
        path = prefix / group / f"{name}.{suffix}"
        if path.is_file():
            return copy(path, stage / group / path.name)
    raise RuntimeError(f"missing libgphoto2 module: {group}/{name}")


binaries = [
    copy(prefix / "lib" / core, stage / core),
    copy(prefix / "lib" / port, stage / port),
    copy_module("camlibs", "ptp2"),
    copy_module("iolibs", "usb1"),
]
notice = [
    f"libgphoto2 {version} (LGPL-2.1-or-later)",
    f"Source: {source_url}",
    "The port library also contains LGPL-2.0-or-later code.",
    "Immage relocates the default camera and port module directories.",
    "Source for the relocation: https://github.com/Rhettus/immage/blob/main/app/scripts/build_libgphoto2.sh",
]
dependencies = {
    "libltdl": ("libtool", "https://www.gnu.org/software/libtool/"),
    "libusb-1.0": ("libusb", "https://github.com/libusb/libusb"),
}
copied = set()


def copy_dependency(name, path):
    key = next((key for key in dependencies if name.startswith(key + ".")), None)
    if key is None:
        raise RuntimeError(f"unexpected libgphoto2 dependency: {name} ({path})")
    if name in copied:
        return
    copied.add(name)
    package, url = dependencies[key]
    binaries.append(copy(path, stage / name))
    notice.extend(("", f"{name} (LGPL-2.1-or-later)", f"Source: {url}"))
    if mac:
        package_prefix = Path(output("brew", "--prefix", package).strip())
        candidates = sorted(package_prefix.glob("COPYING*"))
    else:
        deb = {"libtool": "libltdl7", "libusb": "libusb-1.0-0"}[package]
        candidates = [Path(f"/usr/share/doc/{deb}/copyright")]
        if package == "libtool":
            candidates.append(Path("/usr/share/libtool/COPYING.LIB"))
    for item in candidates:
        if item.is_file():
            shutil.copyfile(item, licenses / f"{package}-{item.name}")
    shutil.copyfile(source / "COPYING", licenses / f"{package}-LGPL-2.1.txt")


if mac:
    for binary in binaries:
        local = "@loader_path" if binary.parent == stage else "@loader_path/.."
        for entry in output("otool", "-L", binary).splitlines()[1:]:
            ref = entry.strip().split(" (", 1)[0]
            name = Path(ref).name
            if binary.parent == stage and name == binary.name:
                run("install_name_tool", "-id", f"@rpath/{name}", binary)
                continue
            if ref.startswith(("/usr/lib/", "/System/Library/")):
                continue
            if name not in (core, port):
                copy_dependency(name, Path(ref))
            run("install_name_tool", "-change", ref, f"{local}/{name}", binary)
        run("codesign", "--force", "--sign", "-", binary)
else:
    # Keep the Linux host's glibc and udev. Load the two portable
    # dependencies from the same directory as the camera library.
    system = ("ld-linux", "libc.so.", "libdl.so.", "libm.so.", "libpthread.so.",
              "librt.so.", "libudev.so.", "libgcc_s.so.", "linux-vdso")
    env = dict(os.environ, LD_LIBRARY_PATH=str(stage))
    for binary in binaries:
        for entry in output("ldd", binary, env=env).splitlines():
            name, arrow, path = entry.strip().partition(" => ")
            if not arrow:
                name = Path(name.split()[0]).name
                if name.startswith(system):
                    continue
                raise RuntimeError(f"unresolved runtime dependency: {entry}")
            if name in (core, port) or name.startswith(system):
                if path.startswith("not found"):
                    raise RuntimeError(f"missing runtime dependency: {name}")
                continue
            path = path.rsplit(" (", 1)[0]
            copy_dependency(name, Path(path))
        origin = "$ORIGIN" if binary.parent == stage else "$ORIGIN/.."
        run("patchelf", "--set-rpath", origin, binary)

# Check the staged runtime before publishing it.
run(sys.executable, "-I", check_runtime, stage)

(licenses / "README.txt").write_text("\n".join(notice) + "\n")
(stage / ".immage-libgphoto2").write_text(version + "\n")
if destination.exists():
    if not (destination / ".immage-libgphoto2").is_file():
        raise RuntimeError(f"refusing to overwrite non-libgphoto2 staging directory: {destination}")
    shutil.rmtree(destination)
stage.rename(destination)
print(f"Staged libgphoto2 {version} in {destination}")
PY
printf '%s\n' "$stamp_text" > "$destination/.immage-libgphoto2-stamp"
