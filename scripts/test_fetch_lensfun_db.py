#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

"""Tests for app/scripts/fetch_lensfun_db.py against a local HTTP server."""

import contextlib
import http.server
import io
import json
import runpy
import sys
import tarfile
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
import urllib.request
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "app" / "scripts" / "fetch_lensfun_db.py"


def make_tar_bz2(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:bz2") as t:
        for name, data in entries.items():
            raw = data.encode("utf-8") if isinstance(data, str) else data
            info = tarfile.TarInfo(name)
            info.size = len(raw)
            t.addfile(info, io.BytesIO(raw))
    return buf.getvalue()


class LocalServer:
    def __init__(self, routes):
        self.routes = routes
        self.seen = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.seen.append(self.path)
                payload = outer.routes.get(self.path)
                if payload is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Served:
    """The local server's reply, under the address the script asked for."""

    def __init__(self, reply, url):
        self.reply, self.url = reply, url

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.reply.close()

    def read(self):
        return self.reply.read()

    def geturl(self):
        return self.url


def run_script(dest, server, redirect=None):
    real_urlopen = urllib.request.urlopen

    def local_urlopen(url, timeout=None):
        if url.startswith("https://lensfun.sourceforge.net/db/"):
            path = "/" + url.split("/db/", 1)[1]
            return Served(real_urlopen(f"http://127.0.0.1:{server.port}{path}", timeout=timeout), redirect or url)
        raise urllib.error.URLError(f"unexpected URL in test: {url}")

    prev_argv = sys.argv
    out = io.StringIO()
    sys.argv = [str(SCRIPT), str(dest)]
    try:
        with unittest.mock.patch("urllib.request.urlopen", side_effect=local_urlopen), \
                unittest.mock.patch("time.sleep"):
            with contextlib.redirect_stdout(out):
                runpy.run_path(str(SCRIPT), run_name="__main__")
        return 0, out.getvalue()
    except SystemExit as e:
        return (e.code if isinstance(e.code, int) else 1), str(e.code)
    finally:
        sys.argv = prev_argv


class FetchLensfunDbTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="immage-lensfun-test-")
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name) / "lensfun"

    def test_valid_snapshot_extracts_and_clears_stale_dest(self):
        stale = self.dest / "version_1" / "stale.xml"
        stale.parent.mkdir(parents=True)
        stale.write_text("old")

        stamp = 1760000000
        archive = make_tar_bz2({
            "compact-sony.xml": "<lensdatabase><camera><model>ZV-1</model></camera></lensdatabase>",
        })
        srv = LocalServer({
            "/versions.json": json.dumps([stamp, 1]).encode(),
            "/version_1.tar.bz2": archive,
        })
        self.addCleanup(srv.close)

        code, out = run_script(self.dest, srv)
        self.assertEqual(code, 0, out)
        self.assertIn(f"timestamp {stamp}", out)
        self.assertFalse(stale.exists(), "stale destination files must be removed")
        self.assertEqual((self.dest / "version_1" / "timestamp.txt").read_text(), f"{stamp}\n")
        self.assertIn("<model>ZV-1</model>", (self.dest / "version_1" / "compact-sony.xml").read_text())

    def test_missing_required_camera_exits_nonzero(self):
        archive = make_tar_bz2({
            "compact-sony.xml": "<lensdatabase><camera><model>RX100</model></camera></lensdatabase>",
        })
        srv = LocalServer({
            "/versions.json": json.dumps([1760000000, 1]).encode(),
            "/version_1.tar.bz2": archive,
        })
        self.addCleanup(srv.close)

        code, msg = run_script(self.dest, srv)
        self.assertNotEqual(code, 0)
        self.assertIn("<model>ZV-1</model>", msg)

    def test_download_failure_exits_nonzero(self):
        srv = LocalServer({})
        self.addCleanup(srv.close)

        code, msg = run_script(self.dest, srv)
        self.assertNotEqual(code, 0)
        self.assertIn("cannot download the lensfun database", msg)

    def test_plain_http_is_never_used(self):
        asked = []

        def blocked(url, timeout=None):
            asked.append(url)
            raise urllib.error.URLError("blocked")

        with unittest.mock.patch("urllib.request.urlopen", side_effect=blocked), \
                unittest.mock.patch("time.sleep"), \
                unittest.mock.patch.object(sys, "argv", [str(SCRIPT), str(self.dest)]), \
                self.assertRaises(SystemExit):
            runpy.run_path(str(SCRIPT), run_name="__main__")
        self.assertTrue(asked)
        self.assertEqual([u for u in asked if not u.startswith("https://")], [])

    def test_redirect_to_plain_http_is_refused(self):
        srv = LocalServer({"/versions.json": b"[1760000000, 1]", "/version_1.tar.bz2": b""})
        self.addCleanup(srv.close)
        code, msg = run_script(self.dest, srv, redirect="http://mirror.example/db")
        self.assertNotEqual(code, 0)
        self.assertIn("redirected", msg)

    def test_members_other_than_plain_files_are_refused(self):
        good = "<lensdatabase><camera><model>ZV-1</model></camera></lensdatabase>"
        for bad in ("../escaped.xml", "/escaped.xml", "sub/escaped.xml", "..", ".hidden"):
            srv = LocalServer({
                "/versions.json": b"[1760000000, 1]",
                "/version_1.tar.bz2": make_tar_bz2({"compact-sony.xml": good, bad: good}),
            })
            self.addCleanup(srv.close)
            code, msg = run_script(self.dest, srv)
            self.assertNotEqual(code, 0, bad)
            self.assertIn("unexpected entry", msg)
            self.assertFalse((self.dest / "escaped.xml").exists())


if __name__ == "__main__":
    unittest.main()
