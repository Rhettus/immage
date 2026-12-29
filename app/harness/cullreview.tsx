// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Dev-only harness for Auto Cull's review by set. The loader waits for the settings store (as main.tsx does) so
// the language can be chosen, then runs cullreviewApp.tsx.
//
//   /harness/cullreview.html?size=large&theme=dark&lang=fr&width=1440&height=900
//
//   size   small (40 photos, 7 sets) | large (400 photos, 55 sets, a set of 12)
//   theme  a built-in theme id
//   lang   an interface language (en or fr)
//   dir=rtl  lays the page out right to left, in English
//   open   the set to open first (its id)
//   done=1 every set checked
//   kw=1   opens Keyword keepers; kwslow=1 leaves all but its first words loading
//   break=1  adds a style that moves things on hover, to prove the shift test fails on it
//   width, height  the page's size in CSS pixels (default 1440x900)
//
// window.__h: `state()` is the review's store, `backend` the stand-in, `select(ids, cursor)` the grid's selection.
// verify/cullreview-shift.test.mjs drives it with Playwright (real hover, focus, keys and mouse).
import "./tauriShim";
import { ready, settings } from "../src/settings";

await ready;
const q = new URLSearchParams(location.search);
if (q.get("lang")) settings.set("immage.language", q.get("lang")!);
const { run } = await import("./cullreviewApp");
// the interface sets the direction from its language as it loads: this overrides it
if (q.get("dir") === "rtl") document.documentElement.dir = "rtl";
run(q);
