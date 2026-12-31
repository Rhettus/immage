// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Dev-only harness for Books: the real BooksView over a scripted BooksApi.
// The books are books-fixtures.json, written by the Rust layout code
// (books_cmds.rs book_fixtures), so pages are placed as in the app. Photos
// are numbered gradients drawn here; synth-12 stands for a missing photo.
//
//   /harness/books.html?state=shelf|empty|editor&binding=hardcover&lang=fr&dir=rtl
//
// window.__h.calls lists every edit the page sent.
import "./tauriShim";
import { ready, settings } from "../src/settings";

await ready;
const q = new URLSearchParams(location.search);
if (q.get("lang")) settings.set("immage.language", q.get("lang")!);
const { run } = await import("./booksApp");
if (q.get("dir") === "rtl") document.documentElement.dir = "rtl";
run(q);
