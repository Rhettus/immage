// SPDX-License-Identifier: GPL-3.0-or-later
// What the page asks of its window is allowed by the window's capability file: Tauri refuses anything else, and only
// the console says so.
//   node --test verify/capabilities.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const root = new URL("../app/", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const allowed = (name) => new Set(JSON.parse(read(`src-tauri/capabilities/${name}.json`)).permissions);
// in core:default already (tauri, permissions/window: "Default Permission")
const DEFAULT = new Set(["scaleFactor", "innerPosition", "outerPosition", "innerSize", "outerSize", "isFullscreen", "isMinimized",
  "isMaximized", "isFocused", "isDecorated", "isResizable", "isVisible", "title", "theme"]);

// the methods a file calls on getCurrentWindow(), directly or through a const
const methods = (text) => {
  const names = [...text.matchAll(/const (\w+) = getCurrentWindow\(\)/g)].map((m) => m[1]);
  const on = ["getCurrentWindow\\(\\)", ...names.map((n) => `(?<![\\w.])${n}`)].join("|");
  return [...new Set([...text.matchAll(new RegExp(`(?:${on})\\.(\\w+)\\(`, "g"))].map((m) => m[1]))];
};
const files = readdirSync(new URL("src/", root)).filter((f) => /\.tsx?$/.test(f));

for (const [window, mine] of [["splash", (f) => f === "Splash.tsx"], ["default", (f) => f !== "Splash.tsx"]]) {
  test(`${window}: every window call is permitted`, () => {
    const permissions = allowed(window), missing = [];
    let calls = 0;
    for (const f of files.filter(mine)) {
      const text = read(`src/${f}`);
      if (!text.includes("getCurrentWindow")) continue;
      for (const m of methods(text)) {
        calls++;
        // events are core:event's
        if (/^on[A-Z]/.test(m) || DEFAULT.has(m)) continue;
        const wanted = `core:window:allow-${m.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`;
        if (!permissions.has(wanted)) missing.push(`${f}: ${m} needs ${wanted}`);
      }
    }
    assert.ok(calls > 0, "no call found: the pattern above is out of date");
    assert.deepEqual(missing, []);
  });
}
