#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests for the Linux AppDir engine-private runtime check."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CHECKER = ROOT / "app/scripts/check_engine_private_runtimes.py"
spec = importlib.util.spec_from_file_location("engine_private_runtimes", CHECKER)
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class RuntimeCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="immage-runtimes-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name) / "Immage.AppDir"
        self.private = self.root / checker.PRIVATE
        self.private.mkdir(parents=True)
        self.engine = self.root / checker.ENGINE
        self.engine.parent.mkdir(parents=True)
        self.engine.write_text("fixture")
        self.engine.chmod(0o755)
        self.libs = self.root / checker.ALIASES
        self.libs.mkdir(parents=True, exist_ok=True)
        for name in checker.RUNTIMES:
            (self.private / name).write_text(name)
            (self.libs / name).symlink_to(Path("Immage/darktable/lib/darktable/deps") / name)

    def test_private_files_and_aliases_are_required(self):
        original_run = checker.run
        checker.run = lambda command, *, env: subprocess.CompletedProcess(
            command, 0, "libstdc++.so.6 => " + str(self.private / checker.RUNTIMES[0]) + " (0x1)\n"
            "libgcc_s.so.1 => " + str(self.private / checker.RUNTIMES[1]) + " (0x2)", "")
        try:
            checker.check(self.root, bundled=False)
        finally:
            checker.run = original_run
        (self.libs / checker.RUNTIMES[0]).unlink()
        (self.libs / checker.RUNTIMES[0]).symlink_to("elsewhere.so")
        with self.assertRaisesRegex(SystemExit, "missing target"):
            checker.check(self.root, bundled=False)

    def test_loader_resolution_is_checked_for_both_modes(self):
        original_run = checker.run
        calls = []

        def fake_run(command, *, env):
            calls.append((command, env))
            paths = [self.private / name for name in checker.RUNTIMES]
            return subprocess.CompletedProcess(command, 0, "\n".join(
                f"{name} => {path} (0x1)" for name, path in zip(checker.RUNTIMES, paths)), "")

        checker.run = fake_run
        try:
            checker.check(self.root, bundled=False)
            checker.check(self.root, bundled=True)
        finally:
            checker.run = original_run
        self.assertEqual(len(calls), 2)
        self.assertNotIn("LD_LIBRARY_PATH", calls[0][1])
        self.assertIn(str(self.libs.resolve()), calls[1][1]["LD_LIBRARY_PATH"])

    def test_ldd_failures_are_rejected(self):
        original_run = checker.run
        try:
            checker.run = lambda command, *, env: subprocess.CompletedProcess(
                command, 0, "libstdc++.so.6 => not found", "")
            with self.assertRaisesRegex(SystemExit, "unresolved dependency"):
                checker.check(self.root, bundled=False)
            checker.run = lambda command, *, env: subprocess.CompletedProcess(
                command, 0, "", "version `GLIBCXX_3.4.99' not found")
            with self.assertRaisesRegex(SystemExit, "version mismatch"):
                checker.check(self.root, bundled=False)
        finally:
            checker.run = original_run


if __name__ == "__main__":
    unittest.main()
