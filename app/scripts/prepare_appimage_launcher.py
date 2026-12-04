#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Install runtime selection in an already bundled AppDir, before repacking."""
from pathlib import Path
import argparse
import os
import shutil
import subprocess


def prepare(root):
    root = Path(root)
    launcher = root / 'AppRun'
    original = root / 'AppRun.bundled'
    # Idempotent for local repackaging; never wrap our launcher recursively.
    if not original.exists():
        launcher.rename(original)
    binary = root / 'usr/bin/immage-system'
    shutil.copy2(root / 'usr/bin/immage', binary)
    subprocess.run(['patchelf', '--remove-rpath', str(binary)], check=True)
    extensions = list((root / 'usr').rglob('webext/libimmage-frames.so'))
    if len(extensions) != 1:
        raise SystemExit(f'expected one packaged frames extension, found {len(extensions)}')
    # WebKit/JSC are already loaded in the web process in either mode. The
    # extension needs no private search path; system mode must not reach the
    # packaged UI libraries through one. Keep the resource path the app knows.
    extension = extensions[0]
    subprocess.run(['patchelf', '--remove-rpath', str(extension)], check=True)
    # Use the engine's runtime in the bundled UI too. The system launcher
    # clears AppImage library paths before starting the host WebKit stack.
    libdir = root / 'usr/lib'
    deps = libdir / 'Immage/darktable/lib/darktable/deps'
    runtimes = [deps / name for name in ('libstdc++.so.6', 'libgcc_s.so.1')]
    # The launcher experiment also repacks a pinned release from before
    # these files were bundled. Current releases require both in CI.
    if any(runtime.is_file() for runtime in runtimes):
        for runtime in runtimes:
            if not runtime.is_file():
                raise SystemExit(f'missing engine runtime: {runtime}')
            alias = libdir / runtime.name
            alias.unlink(missing_ok=True)
            alias.symlink_to(os.path.relpath(runtime, libdir))
    shutil.copy2(Path(__file__).with_name('appimage-launcher.sh'), launcher)
    launcher.chmod(0o755)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('appdir', type=Path)
    prepare(parser.parse_args().appdir)
