// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Mask names on the real engine: a name that looks like another mask's shape ("Sky #2"), and long ones.
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startEngine, stopEngine, request } from "./shim.mjs";
await import("./load-app-ts.mjs");
const { nextMaskName } = await import("../app/src/masks.ts");
import { fitMaskName, MASK_NAME_BYTES } from "../app/src/maskName.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const ellipse = (x, rx = 0.1) => ({ type: "ellipse", x, y: 0.5, rx, ry: rx, angle: 0, feather: 0.1, mode: "add" });

async function withPhoto(run) {
  const dir = mkdtempSync(join(tmpdir(), "immage-mask-names-"));
  const path = join(dir, "photo.jpg");
  copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
  startEngine(join(root, "build/bin/darktable-engine"), join(dir, "runtime"), null);
  try {
    await request({ cmd: "open", path });
    await run();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
}
const names = async () => (await request({ cmd: "masks", fields: {} })).masks.map((m) => m.name);

test("a mask named like another one's shape stays in their combined mask", () => withPhoto(async () => {
  await request({ cmd: "mask", name: "Sky", shapes: [ellipse(0.3)] });
  await request({ cmd: "mask", name: "Sky #2", shapes: [ellipse(0.7)] });
  const group = "exposure 1";
  await request({ cmd: "combine", name: group, ranges: null, members: [
    { mask: "Sky", opacity: 1, invert: false }, { mask: "Sky #2", opacity: 1, invert: false }] });
  await request({ cmd: "set", op: "exposure", instance: `immage local: ${group}`, mask: group, invert: false,
                  opacity: 100, enabled: true, params: { exposure: 1 } });
  const merged = async () => (await request({ cmd: "masks", fields: {} })).masks
    .map((m) => [m.name, JSON.stringify(m.merged_in ?? null)]);
  const before = await merged();
  assert.ok(before.every(([, m]) => m !== "null" && m !== "[]"), JSON.stringify(before));
  await request({ cmd: "mask", name: "Sky", shapes: [ellipse(0.3, 0.15)] });
  assert.deepEqual(await merged(), before);
}));

test("the engine refuses a name it could not find again, and keeps the longest it takes", () => withPhoto(async () => {
  await request({ cmd: "mask", name: "Sky", shapes: [ellipse(0.3)] });
  await assert.rejects(request({ cmd: "mask_rename", name: "Sky", to: "空".repeat(40) }), /too long/);
  await assert.rejects(request({ cmd: "mask", name: "空".repeat(40), shapes: [ellipse(0.3)] }), /too long/);
  assert.deepEqual(await names(), ["Sky"]);
  const long = "空".repeat(MASK_NAME_BYTES / 3);
  await request({ cmd: "mask_rename", name: "Sky", to: long });
  const range = { type: "luminance", lo: 0.2, hi: 0.8, feather: 0.1 };
  await request({ cmd: "mask", name: long, shapes: [ellipse(0.4), range] });
  await request({ cmd: "mask", name: long, shapes: [ellipse(0.5), range] });
  assert.deepEqual(await names(), [long]);
  const mask = (await request({ cmd: "masks", fields: {} })).masks[0];
  assert.deepEqual(mask.shapes.map((s) => s.type).sort(), ["ellipse", "luminance"]);
}));

test("a typed name is cut to what the engine takes, never inside a character", () => {
  assert.equal(fitMaskName("Sky"), "Sky");
  assert.equal(fitMaskName("a".repeat(200)), "a".repeat(MASK_NAME_BYTES));
  assert.equal(fitMaskName("空".repeat(60)), "空".repeat(MASK_NAME_BYTES / 3));
  // a copy of a mask with the longest name keeps its number
  const long = "空".repeat(MASK_NAME_BYTES / 3);
  const first = nextMaskName([{ name: long }], `${long} copy`), second = nextMaskName([{ name: first }], `${long} copy`);
  assert.notEqual(first, second);
  for (const n of [first, second]) assert.equal(fitMaskName(n), n);
  assert.equal(fitMaskName("a" + "🙂".repeat(60)), "a" + "🙂".repeat(Math.floor((MASK_NAME_BYTES - 1) / 4)));
});
