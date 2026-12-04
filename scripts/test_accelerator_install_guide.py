#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Run the documented fresh-install command against a fake release."""

import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest


GUIDE = Path(__file__).resolve().parents[1] / "app/docs/immage-accelerator.md"
RELEASE = "https://github.com/Rhettus/immage-accelerator/releases/tag/v0.99.0"
FILES = {
    "docker-compose.yml",
    "docker-compose.thumbnails.yml",
    "docker-compose.clip.yml",
    "docker-compose.tls.yml",
    ".env.example",
}


class InstallGuideTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.deploy = self.root / "immage-accelerator"
        section = GUIDE.read_text().split("### Manual install", 1)[1]
        self.command = re.search(r"```bash\n(.*?)```", section, re.S)[1].replace(
            "/storage/immage-accelerator", '"$TEST_DEPLOY"'
        )
        curl = self.root / "curl"
        curl.write_text(r"""#!/bin/sh
case "$*" in
  "-fsSL -o /dev/null -w %{url_effective} https://github.com/Rhettus/immage-accelerator/releases/latest")
    printf '%s' "$TEST_RELEASE"
    ;;
  *)
    [ "$1" = "-fSLo" ] && [ "$3" = "https://raw.githubusercontent.com/Rhettus/immage-accelerator/v0.99.0/$2" ] || exit 22
    [ "$2" != "$TEST_FAILED_FILE" ] || exit 22
    printf '%s\n' "$2" > "$2"
    ;;
esac
""")
        curl.chmod(0o755)

    def install(self, release=RELEASE, failed_file=""):
        env = os.environ | {
            "PATH": f"{self.root}:{os.environ['PATH']}",
            "TEST_DEPLOY": str(self.deploy),
            "TEST_RELEASE": release,
            "TEST_FAILED_FILE": failed_file,
        }
        return subprocess.run(
            ["bash", "-c", self.command], capture_output=True, text=True,
            cwd=self.root, env=env, timeout=10,
        )

    def test_downloads_all_files_from_resolved_tag_and_preserves_existing_env(self):
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        env = self.deploy / ".env"
        self.assertEqual({file.name for file in self.deploy.iterdir()}, FILES | {".env"})
        self.assertEqual(env.read_text(), (self.deploy / ".env.example").read_text())
        env.write_text("existing local settings\n")
        result = self.install()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(env.read_text(), "existing local settings\n")

    def test_invalid_release_does_not_download_files(self):
        result = self.install("https://github.com/Rhettus/immage-accelerator/releases")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Could not resolve the latest Immage Accelerator release", result.stderr)
        self.assertEqual(list(self.deploy.iterdir()), [])

    def test_failed_download_stops_before_creating_env(self):
        result = self.install(failed_file="docker-compose.clip.yml")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.deploy / "docker-compose.tls.yml").exists())
        self.assertFalse((self.deploy / ".env").exists())


if __name__ == "__main__":
    unittest.main()
