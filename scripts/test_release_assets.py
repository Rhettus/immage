#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

"""release downloads and updater feeds must keep each platform's architectures separate"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("release_assets.py").resolve()
VERSION = "0.40.0"


class ReleaseAssets(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="immage-release-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.artifacts = self.root / "artifacts"
        self.out = self.root / "release" / "assets"
        self.files = {}
        # the macOS artifacts as download-artifact lays them out: one folder
        # per artifact, with the build's own paths inside
        dmg, bundle = "build/dmg", "app/src-tauri/target/release/bundle/macos"
        for platform, folder, name, signed in [
            ("mac-arm64", f"immage-macos-arm64/{dmg}", f"Immage_{VERSION}_aarch64.dmg", False),
            ("mac-arm64-update", f"immage-macos-arm64/{bundle}", "Immage.app.tar.gz", True),
            ("mac-x64", f"immage-macos-x64/{dmg}", f"Immage_{VERSION}_x64.dmg", False),
            ("mac-x64-update", f"immage-macos-x64/{bundle}", "Immage.app.tar.gz", True),
            ("nsis", "nsis", f"Immage_{VERSION}_x64-setup.exe", True),
            ("nsis-arm64", "nsis-arm64", f"Immage_{VERSION}_arm64-setup.exe", True),
            ("x64", "x64", f"Immage_{VERSION}_amd64.AppImage", True),
            ("arm64", "arm64", f"Immage_{VERSION}_aarch64.AppImage", True),
            ("source", "source", f"immage-{VERSION}-source.tar.gz", False),
        ]:
            path = self.artifacts / folder / name
            path.parent.mkdir(parents=True)
            path.write_text(platform)
            if signed:
                path.with_name(name + ".sig").write_text("signature-" + platform)
            self.files[platform] = path
        (self.root / "RELEASE_NOTES.md").write_text(f"## {VERSION}\n\nTest release.\n")

    def assemble(self):
        return subprocess.run(
            [sys.executable, "-I", str(SCRIPT), str(self.artifacts), VERSION, str(self.out)],
            cwd=self.root, capture_output=True, text=True,
        )

    def test_both_linux_downloads_and_updaters(self):
        result = self.assemble()
        self.assertEqual(result.returncode, 0, result.stderr)
        platforms = json.loads((self.out / "latest.json").read_text())["platforms"]
        body = (self.out.parent / "body.md").read_text()
        for arch, filename, signature in [
            ("x86_64", f"Immage-{VERSION}-Linux-x86_64.AppImage", "signature-x64"),
            ("aarch64", f"Immage-{VERSION}-Linux-arm64.AppImage", "signature-arm64"),
        ]:
            entry = platforms[f"linux-{arch}"]
            self.assertEqual(entry, platforms[f"linux-{arch}-appimage"])
            self.assertEqual(entry["signature"], signature)
            self.assertTrue(entry["url"].endswith("/" + filename))
            self.assertIn(filename, body)
            self.assertEqual((self.out / filename).read_text(), "x64" if arch == "x86_64" else "arm64")
        self.assertIn("darwin-aarch64", platforms)
        self.assertNotIn("windows-x86_64-msi", platforms)
        self.assertEqual(platforms["windows-x86_64"], platforms["windows-x86_64-nsis"])
        self.assertTrue(platforms["windows-x86_64"]["url"].endswith("-Windows-x64-setup.exe"))
        self.assertNotIn(".msi", body)
        self.assertFalse(list(self.out.glob("*.msi")))
        self.assertFalse(list(self.out.glob("*.sig")))

    def test_both_mac_downloads_and_updaters(self):
        result = self.assemble()
        self.assertEqual(result.returncode, 0, result.stderr)
        platforms = json.loads((self.out / "latest.json").read_text())["platforms"]
        body = (self.out.parent / "body.md").read_text()
        for key, arch in [("darwin-aarch64", "arm64"), ("darwin-x86_64", "x64")]:
            update = f"Immage-{VERSION}-macOS-{arch}-update.app.tar.gz"
            entry = platforms[key]
            self.assertEqual(entry, platforms[f"{key}-app"])
            self.assertEqual(entry["signature"], f"signature-mac-{arch}-update")
            self.assertTrue(entry["url"].endswith("/" + update))
            self.assertEqual((self.out / update).read_text(), f"mac-{arch}-update")
            dmg = f"Immage-{VERSION}-macOS-{arch}.dmg"
            self.assertEqual((self.out / dmg).read_text(), f"mac-{arch}")
            self.assertIn(dmg, body)
        self.assertIn("(Intel)", body)

    def test_missing_intel_mac_build_fails(self):
        self.files["mac-x64"].unlink()
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("expected one *_x64.dmg", result.stderr)

    def test_both_windows_downloads_and_updaters(self):
        result = self.assemble()
        self.assertEqual(result.returncode, 0, result.stderr)
        platforms = json.loads((self.out / "latest.json").read_text())["platforms"]
        body = (self.out.parent / "body.md").read_text()
        for key, arch, source in [("windows-x86_64", "x64", "nsis"), ("windows-aarch64", "arm64", "nsis-arm64")]:
            name = f"Immage-{VERSION}-Windows-{arch}-setup.exe"
            self.assertEqual(platforms[key], platforms[f"{key}-nsis"])
            self.assertEqual(platforms[key]["signature"], f"signature-{source}")
            self.assertTrue(platforms[key]["url"].endswith("/" + name))
            self.assertEqual((self.out / name).read_text(), source)
            self.assertIn(name, body)

    def test_missing_windows_arm64_exe_fails(self):
        self.files["nsis-arm64"].unlink()
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("expected one *_arm64-setup.exe", result.stderr)

    def test_missing_windows_exe_fails(self):
        self.files["nsis"].unlink()
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("expected one *_x64-setup.exe", result.stderr)

    def test_missing_windows_signature_fails(self):
        path = self.files["nsis"]
        path.with_name(path.name + ".sig").unlink()
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no signature for " + path.name, result.stderr)

    def test_missing_arm64_bundle_fails(self):
        self.files["arm64"].unlink()
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("expected one *_aarch64.AppImage", result.stderr)

    def test_missing_arm64_signature_fails(self):
        path = self.files["arm64"]
        path.with_name(path.name + ".sig").unlink()
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no signature for " + path.name, result.stderr)

    def test_duplicate_architecture_fails(self):
        duplicate = self.artifacts / "duplicate" / self.files["x64"].name
        duplicate.parent.mkdir()
        duplicate.write_text("duplicate")
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("expected one *_amd64.AppImage", result.stderr)

    def test_wrong_arm64_version_fails(self):
        path = self.files["arm64"]
        path.rename(path.with_name("Immage_0.39.0_aarch64.AppImage"))
        result = self.assemble()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("is not version " + VERSION, result.stderr)


if __name__ == "__main__":
    unittest.main()
