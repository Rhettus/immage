// SPDX-License-Identifier: GPL-3.0-or-later
import "./load-app-ts.mjs";
import { strict as assert } from "node:assert";
import { test } from "node:test";
const { asksHowToEdit } = await import("../app/src/editInChoice.ts");
const { summarizePhotoCraft } = await import("../app/src/photoCraftStatus.ts");

test("single_tiff_only", () => {
  for (const path of ["first.tif", "first.TIFF", "First-Edit.TiF"]) {
    assert.equal(asksHowToEdit("photocraft", 1, [{ imgid: 2, path }]), true);
  }
  for (const path of ["first.dng", "first.jpeg", "first.png", "first.psb", "first.tiff.bak"]) {
    assert.equal(asksHowToEdit("photocraft", 1, [{ imgid: 2, path }]), false, path);
  }
  const photo = { imgid: 2, path: "first.tif" };
  assert.equal(asksHowToEdit("photocraft", 1, [{ ...photo, imgid: -2 }]), false);
  assert.equal(asksHowToEdit("helicon", 1, [photo]), false);
  assert.equal(asksHowToEdit("photocraft", 2, [photo]), false, "filtered down to one target");
  assert.equal(asksHowToEdit("photocraft", 2, [photo, { ...photo, imgid: 3 }]), false, "two versions");
  assert.equal(asksHowToEdit("photocraft", 2, [photo, { imgid: 4, path: "second.dng" }]), false);
});

test("rendered TIFF waits for an explicit Open, even with auto-open enabled", () => {
  const opened = [];
  const calls = [];
  const generatedAction = (path, imgid, auto = true) => {
    calls.push([path, imgid, auto]);
    const open = () => opened.push(path);
    if (auto) return open();
    return { label: "Open", run: open };
  };
  for (const choice of [null, "copy-with-adjustments"]) {
    const path = "/scratch/rendered-Edit.TIFF";
    const result = summarizePhotoCraft(path, "PhotoCraft", choice, generatedAction);
    assert.equal(result.ok, true);
    assert.deepEqual(calls.pop(), [path, undefined, false]);
    assert.deepEqual(opened, []);
    assert.equal(result.action.label, "Open");
    result.action.run();
    assert.equal(opened.pop(), path);
  }
  assert.equal(summarizePhotoCraft("/scratch/rendered.psb", "PhotoCraft", null, generatedAction).action, undefined);
  assert.equal(summarizePhotoCraft("/scratch/original.tif", "PhotoCraft", "original", generatedAction).action, undefined);
  assert.deepEqual(calls, []);
});
