#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

"""Put ONNX Runtime into build/_deps before darktable is configured.

Install the NuGet runtime for Linux and macOS in the build tree, with the
library names darktable installs and a license archive for the Immage bundler.
The Windows build uses darktable's DirectML NuGet download and bundles its
licenses directly from that package.

Intel Macs are the exception: NuGet's package has no osx-x64 runtime, and
Microsoft's last Intel macOS build is the 1.23.2 release archive. Its library
is installed with that archive's own headers, never the newer package's: on
macOS darktable links ONNX Runtime and asks for exactly the API version it was
compiled for (backend_onnx.c, _init_ort_api), which a 1.23 library refuses
when the version is 24.
"""

import argparse
import hashlib
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "darktable/cmake/modules/FindONNXRuntime.cmake"
VERSION = "1.24.4"
NUPKG_URL = ("https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/"
             f"{VERSION}/microsoft.ml.onnxruntime.{VERSION}.nupkg")
# packageHash in NuGet's catalog entry for this version
NUPKG_SHA512 = ("f5dd415dfcafcb3a7461f10a08f0337ea22c1ba8f8af81316daabf7496075add"
                "181aecb0de3cabebebdb9f5da3afbe507480aaf34b76e1189409088ccc5c2eac")

# (system, machine): (NuGet runtime folder, the GitHub archive's platform name)
PLATFORMS = {
    ("Linux", "x86_64"): ("linux-x64", "linux-x64"),
    ("Linux", "aarch64"): ("linux-arm64", "linux-aarch64"),
    ("Darwin", "arm64"): ("osx-arm64", "osx-arm64"),
    ("Darwin", "x86_64"): (None, "osx-x86_64"),
}
# Intel macOS: the library from Microsoft's last release archive for it
INTEL_VERSION = "1.23.2"
INTEL_URL = ("https://github.com/microsoft/onnxruntime/releases/download/"
             f"v{INTEL_VERSION}/onnxruntime-osx-x86_64-{INTEL_VERSION}.tgz")
# the release asset's digest on GitHub
INTEL_SHA256 = "d10359e16347b57d9959f7e80a225a5b4a66ed7d7e007274a15cae86836485a6"


def sha512(path):
    digest = hashlib.sha512()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(url, dest, expected, hash=sha512, label="SHA-512"):
    if dest.exists() and hash(dest) == expected:
        return
    partial = dest.with_suffix(".part")
    subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", str(partial), url], check=True)
    actual = hash(partial)
    if actual != expected:
        partial.unlink()
        sys.exit(f"ONNX Runtime package from {url} has {label} {actual}, expected {expected}")
    os.replace(partial, dest)


def write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    path.chmod(mode)


def unpack(nupkg, top, runtime, version):
    """Lay the package out as the GitHub archive does, for the libraries'
    own names: the Linux soname is libonnxruntime.so.1, and darktable installs
    macOS's libonnxruntime.<version>.dylib by that pattern"""
    lib = top / "lib"
    native = f"runtimes/{runtime}/native/"
    with zipfile.ZipFile(nupkg) as z:
        names = z.namelist()
        for name in ("LICENSE", "ThirdPartyNotices.txt"):
            write(top / name, z.read(name))
        for name in names:
            if name.startswith("build/native/include/") and not name.endswith("/"):
                write(top / "include" / os.path.basename(name), z.read(name))
        if runtime.startswith("osx"):
            write(lib / f"libonnxruntime.{version}.dylib", z.read(native + "libonnxruntime.dylib"), 0o755)
            (lib / "libonnxruntime.dylib").symlink_to(f"libonnxruntime.{version}.dylib")
        else:
            write(lib / f"libonnxruntime.so.{version}", z.read(native + "libonnxruntime.so"), 0o755)
            (lib / "libonnxruntime.so.1").symlink_to(f"libonnxruntime.so.{version}")
            (lib / "libonnxruntime.so").symlink_to("libonnxruntime.so.1")
            shared = "libonnxruntime_providers_shared.so"
            write(lib / shared, z.read(native + shared), 0o755)


def unpack_intel(archive, top, version):
    """The release archive's headers, its library under its own name (its
    install name is @rpath/libonnxruntime.<version>.dylib, which the engine is
    linked to), and the licenses of that build"""
    stem = f"onnxruntime-osx-x86_64-{version}"
    with tarfile.open(archive) as t:
        def read(name):
            for prefix in ("./", ""):
                try:
                    return t.extractfile(f"{prefix}{stem}/{name}").read()
                except KeyError:
                    pass
            sys.exit(f"{archive.name} has no {stem}/{name}")
        for name in ("LICENSE", "ThirdPartyNotices.txt"):
            write(top / name, read(name))
        for m in t.getmembers():
            rel = m.name.removeprefix("./").removeprefix(f"{stem}/")
            if m.isfile() and rel.startswith("include/"):
                write(top / rel, t.extractfile(m).read())
        lib = top / "lib"
        write(lib / f"libonnxruntime.{version}.dylib", read(f"lib/libonnxruntime.{version}.dylib"), 0o755)
        (lib / "libonnxruntime.dylib").symlink_to(f"libonnxruntime.{version}.dylib")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--build", type=Path, default=ROOT / "build")
    parser.add_argument("--module", type=Path, default=MODULE)
    parser.add_argument("--url", default=NUPKG_URL)
    parser.add_argument("--sha512", default=NUPKG_SHA512)
    parser.add_argument("--system", default=platform.system())
    parser.add_argument("--machine", default=platform.machine())
    parser.add_argument("--intel-url", default=INTEL_URL)
    parser.add_argument("--intel-sha256", default=INTEL_SHA256)
    args = parser.parse_args()

    module = args.module.read_text()
    wanted = re.search(r'set\(ONNXRUNTIME_VERSION "([^"]+)"', module)
    if not wanted or wanted.group(1) != VERSION:
        found = wanted.group(1) if wanted else "an unknown version"
        sys.exit(f"darktable wants ONNX Runtime {found}, but scripts/fetch_onnxruntime.py "
                 f"pins {VERSION}: update VERSION and NUPKG_SHA512 there")

    target = PLATFORMS.get((args.system, args.machine))
    if not target:
        sys.exit(f"no ONNX Runtime in the NuGet package for {args.system} {args.machine}")
    runtime, name = target
    # the version of the library shipped, which the archive's name carries to
    # the bundler's license list
    shipped = INTEL_VERSION if runtime is None else VERSION

    deps = args.build / "_deps"
    stem = f"onnxruntime-{name}-{shipped}"
    # the archive is written last and bundle_engine.py reads the licenses from it
    archive = deps / f"{stem}.tgz"
    installed = deps / "onnxruntime"
    if archive.exists() and (installed / "include/onnxruntime_c_api.h").exists():
        return

    deps.mkdir(parents=True, exist_ok=True)
    work = deps / "onnxruntime-nuget"
    shutil.rmtree(work, ignore_errors=True)
    if runtime is None:
        fetched = deps / f"onnxruntime-osx-x86_64-{INTEL_VERSION}-release.tgz"
        print(f"ONNX Runtime: fetching {INTEL_VERSION} for Intel macOS from its release")
        download(args.intel_url, fetched, args.intel_sha256, sha256, "SHA-256")
        unpack_intel(fetched, work / stem, INTEL_VERSION)
    else:
        fetched = deps / f"microsoft.ml.onnxruntime.{VERSION}.nupkg"
        print(f"ONNX Runtime: fetching {VERSION} for {runtime} from NuGet")
        download(args.url, fetched, args.sha512)
        unpack(fetched, work / stem, runtime, VERSION)
    partial = deps / f"{stem}.tgz.part"
    with tarfile.open(partial, "w:gz") as t:
        t.add(work / stem, arcname=stem)
    shutil.rmtree(installed, ignore_errors=True)
    os.replace(work / stem, installed)
    os.replace(partial, archive)
    shutil.rmtree(work)
    fetched.unlink()


if __name__ == "__main__":
    main()
