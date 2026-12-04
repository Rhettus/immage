#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

"""Verify the Linux AppDir engine uses its private C++ runtimes."""
import argparse
import os
from pathlib import Path
import re
import subprocess


RUNTIMES = ("libstdc++.so.6", "libgcc_s.so.1")
ENGINE = Path("usr/lib/Immage/darktable/bin/darktable-engine")
PRIVATE = Path("usr/lib/Immage/darktable/lib/darktable/deps")
ALIASES = Path("usr/lib")


def run(command, *, env):
    return subprocess.run(command, text=True, capture_output=True, env=env)


def check(appdir: Path, *, bundled: bool) -> None:
    root = appdir.resolve()
    engine = root / ENGINE
    private = root / PRIVATE
    missing = [name for name in RUNTIMES if not (private / name).is_file()]
    if missing:
        raise SystemExit(f"missing engine-private runtime(s): {', '.join(missing)}")

    for name in RUNTIMES:
        alias = root / ALIASES / name
        if not alias.is_symlink() or os.path.isabs(os.readlink(alias)):
            raise SystemExit(f"{alias.relative_to(root)} must be a relative symlink")
        try:
            target = alias.resolve(strict=True)
        except FileNotFoundError:
            raise SystemExit(f"{alias.relative_to(root)} has a missing target") from None
        expected = (private / name).resolve(strict=True)
        if target != expected:
            raise SystemExit(f"{alias.relative_to(root)} resolves to {target}, expected {expected}")

    env = os.environ.copy()
    for key in ("LD_LIBRARY_PATH", "LD_PRELOAD", "LD_AUDIT"):
        env.pop(key, None)
    if bundled:
        # AppRun.bundled's GTK hook prepends usr/lib and architecture dirs.
        # Deliberately avoid running the GUI; reproduce its loader path and
        # prove that these aliases still select the engine-private copies.
        libdirs = [root / "usr/lib"] + sorted((root / "usr/lib").glob("*-linux-gnu"))
        env["LD_LIBRARY_PATH"] = ":".join(map(str, libdirs))

    result = run(["ldd", str(engine)], env=env)
    if result.returncode:
        raise SystemExit(result.stderr.strip() or "ldd failed for darktable-engine")
    if "not found" in result.stdout or "version `" in result.stdout + result.stderr:
        raise SystemExit(f"ldd reported an unresolved dependency or version mismatch:\n{result.stdout}{result.stderr}")
    resolved = {}
    for line in result.stdout.splitlines():
        match = re.match(r"\s*(lib(?:stdc\+\+|gcc_s)\.so\.[0-9]+)\s+=>\s+(\S+)", line)
        if match:
            resolved[match.group(1)] = Path(match.group(2)).resolve()
    for name in RUNTIMES:
        actual = resolved.get(name)
        expected = (private / name).resolve()
        if actual != expected:
            raise SystemExit(f"{name} resolves to {actual or 'nothing'}, expected {expected}")
    label = "bundled AppRun library path" if bundled else "clean host environment"
    print(f"darktable-engine resolves both private runtimes with {label}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("appdir", type=Path)
    parser.add_argument("--bundled", action="store_true",
                        help="also check with the AppRun.bundled library path")
    args = parser.parse_args()
    check(args.appdir, bundled=False)
    if args.bundled:
        check(args.appdir, bundled=True)


if __name__ == "__main__":
    main()
