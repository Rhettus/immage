// SPDX-License-Identifier: GPL-3.0-or-later
import "./load-app-ts.mjs";
import { strict as assert } from "node:assert";
import { test } from "node:test";
const { photoCraftChoiceKind, planPhotoCraftEdit } = await import("../app/src/editInChoice.ts");
const { summarizePhotoCraft } = await import("../app/src/photoCraftStatus.ts");

test("routes only a single local RAW or TIFF to the PhotoCraft chooser", () => {
  const route = (path, imgid = 2) => photoCraftChoiceKind("photocraft", 1, [{ imgid, path }]);
  for (const path of ["first.tif", "first.TIFF", "First-Edit.TiF"]) assert.equal(route(path), "TIFF");
  for (const path of ["first.dng", "first.ARW", "first.CR3", "first.gpr"]) assert.equal(route(path), "RAW");
  for (const path of ["first.jpeg", "first.png", "first.webp", "first.jfif", "first.pbm", "first.jpx", "first.hdr", "first.psb", "first.tiff.bak"]) assert.equal(route(path), undefined);
  const photo = { imgid: 2, path: "first.tif" };
  assert.equal(route(photo.path, -2), undefined);
  assert.equal(photoCraftChoiceKind("helicon", 1, [photo]), undefined);
  assert.equal(photoCraftChoiceKind("photocraft", 2, [photo]), undefined, "filtered down to one target");
  assert.equal(photoCraftChoiceKind("photocraft", 2, [photo, { ...photo, imgid: 3 }]), undefined);
});

const raw = { kind: "RAW", file: "Sample.DNG" };
const tiff = { kind: "TIFF", photo: {
  file: "Sample.TIFF", adjustedName: "Sample-Edit.tif", copyName: "Sample-Edit.TIFF", writable: true, otherVersions: 2,
} };
const plan = (photo, saved, option = false) => planPhotoCraftEdit(photo, "PhotoCraft", saved, option);

test("chooser spec uses the same anatomy for RAW and TIFF", () => {
  const { spec } = plan(raw);
  assert.equal(spec.title, "Edit in PhotoCraft");
  assert.equal(spec.verb, "Edit");
  assert.equal(spec.lead.before + spec.lead.file + spec.lead.after, "How do you want to open Sample.DNG?");
  assert.deepEqual(spec.chips, ["RAW"]);
  assert.deepEqual(spec.banners, []);
  assert.deepEqual(spec.modes.map(({ label }) => label), ["Open as Layers with Immage Adjustments"]);
  assert.equal(spec.defaultMode, "copy-with-adjustments");

  const tiffSpec = plan(tiff).spec;
  assert.deepEqual(tiffSpec.chips, ["TIFF"]);
  assert.deepEqual(tiffSpec.modes.map(({ value }) => value), ["copy-with-adjustments", "copy", "original"]);
  assert.match(tiffSpec.modes[1].description, /Sample-Edit\.TIFF/);
  assert.match(tiffSpec.banners[0], /2 other versions/);
  assert.equal(tiffSpec.defaultMode, "copy-with-adjustments");
});

test("an applicable default launches, while Option opens the chooser with that mode selected", () => {
  assert.deepEqual(plan(raw, "copy-with-adjustments"), { launch: "copy-with-adjustments" });
  for (const mode of ["copy-with-adjustments", "copy", "original"]) {
    assert.deepEqual(plan(tiff, mode), { launch: mode });
    assert.equal(plan(tiff, mode, true).spec.defaultMode, mode);
  }
  assert.equal(plan(raw, "copy-with-adjustments", true).spec.defaultMode, "copy-with-adjustments");
  assert.ok(plan(tiff, "unknown").spec, "an unrecognized setting asks");
});

test("an incompatible default opens a chooser with a reason and never starts a handoff", () => {
  for (const option of [false, true]) {
    const { spec, launch } = plan(raw, "original", option);
    assert.equal(launch, undefined);
    assert.match(spec.banners[0], /Edit Original.*requires a TIFF/);
    assert.equal(spec.defaultMode, "copy-with-adjustments");
    assert.equal(spec.modes.length, 1);
  }
  const readOnly = { ...tiff, photo: { ...tiff.photo, writable: false } };
  const { spec } = plan(readOnly, "original");
  assert.match(spec.banners[0], /Edit Original.*read-only/);
  assert.match(spec.modes[2].reason, /read-only/);
  assert.deepEqual(plan(readOnly, "copy"), { launch: "copy" });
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
