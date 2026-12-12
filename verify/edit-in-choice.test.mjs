// SPDX-License-Identifier: GPL-3.0-or-later
import "./load-app-ts.mjs";
import { strict as assert } from "node:assert";
import { test } from "node:test";
const { photoCraftChoiceKind, planPhotoCraftEdit } = await import("../app/src/editInChoice.ts");
const { photoCraftErrorText, summarizePhotoCraft } = await import("../app/src/photoCraftStatus.ts");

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
  file: "Sample.TIFF", adjustedName: "Sample-Edit.tif", copyName: "Sample-Edit.TIFF", writable: true, folderWritable: true, volumeReadOnly: false, otherVersions: 0,
} };
const plan = (photo, saved, option = false) => planPhotoCraftEdit(photo, "PhotoCraft", saved, option);

test("chooser spec uses the same anatomy for RAW and TIFF", () => {
  const { spec } = plan(raw);
  assert.equal(spec.title, "Edit in PhotoCraft");
  assert.equal(spec.verb, "Edit");
  assert.equal(spec.lead.before + spec.lead.file + spec.lead.after, "How do you want to open Sample.DNG?");
  assert.deepEqual(spec.chips.map(chip => chip.label), ["1 photo", "1 RAW"]);
  assert.deepEqual(spec.banners, []);
  assert.deepEqual(spec.modes.map(({ label }) => label), ["Open as Layers with Immage Adjustments"]);
  assert.equal(spec.defaultMode, "copy-with-adjustments");

  const tiffSpec = plan(tiff).spec;
  assert.deepEqual(tiffSpec.chips.map(chip => chip.label), ["1 photo", "1 TIFF"]);
  assert.deepEqual(tiffSpec.modes.map(({ value }) => value), ["copy-with-adjustments", "copy", "original"]);
  assert.match(tiffSpec.modes[1].description, /Sample-Edit\.TIFF/);
  assert.deepEqual(tiffSpec.banners, []);
  assert.equal(tiffSpec.modes[2].reason, undefined);
  assert.equal(tiffSpec.defaultMode, "copy-with-adjustments");
});

test("an applicable default launches, while Option opens the chooser with that mode selected", () => {
  assert.deepEqual(plan(raw, "copy-with-adjustments"), { launch: "copy-with-adjustments" });
  for (const mode of ["copy-with-adjustments", "copy", "original"]) {
    assert.deepEqual(plan(tiff, mode), { launch: mode });
    const { spec } = plan(tiff, mode, true);
    assert.equal(spec.defaultMode, mode);
    assert.match(spec.banners[0].text, /Opened with ⌥ Option/);
  }
  assert.equal(plan(raw, "copy-with-adjustments", true).spec.defaultMode, "copy-with-adjustments");
  assert.ok(plan(tiff, "unknown").spec, "an unrecognized setting asks");
});

test("an incompatible default opens a chooser with a reason and never starts a handoff", () => {
  for (const option of [false, true]) {
    for (const [mode, label] of [["original", "Edit Original"], ["copy", "Edit a Copy"]]) {
      const { spec, launch } = plan(raw, mode, option);
      assert.equal(launch, undefined);
      assert.equal(spec.banners[0].title, `Your default, ${label}, can’t run on this selection.`);
      assert.match(spec.banners[0].text, /requires a TIFF/);
      assert.equal(spec.defaultMode, "copy-with-adjustments");
      assert.equal(spec.modes.length, 1);
    }
  }
  const readOnly = { ...tiff, photo: { ...tiff.photo, writable: false } };
  const { spec, launch } = plan(readOnly, "original");
  assert.equal(launch, undefined);
  assert.match(spec.banners[0].title, /Edit Original/);
  assert.match(spec.banners[0].text, /read-only/);
  assert.match(spec.modes[2].reason, /read-only/);
  assert.deepEqual(plan(readOnly, "copy"), { launch: "copy" });
});

test("shared and unknown-sharing TIFFs disable Original and block its saved default", () => {
  for (const [otherVersions, reason] of [
    [1, "1 other version uses this file."],
    [2, "2 other versions use this file."],
    [null, "Immage couldn’t check whether other versions use this file."],
  ]) {
    const photo = { ...tiff, photo: { ...tiff.photo, otherVersions } };
    for (const [saved, option] of [[null, false], ["original", false], ["original", true]]) {
      const { spec, launch } = plan(photo, saved, option);
      assert.equal(launch, undefined);
      assert.equal(spec.defaultMode, "copy-with-adjustments");
      assert.equal(spec.modes.find(mode => mode.value === "original").reason, reason);
      assert.deepEqual(spec.chips.at(-1), { label: "shared original ×1", warning: true });
      if (saved) {
        assert.equal(spec.banners[0].title, "Your default, Edit Original, can’t run on this selection.");
        assert.ok(spec.banners[0].text.startsWith(reason));
        assert.match(spec.banners[0].text, /Nothing has started\. Choose another option/);
      } else assert.deepEqual(spec.banners, []);
    }
    for (const mode of ["copy-with-adjustments", "copy"]) {
      assert.deepEqual(plan(photo, mode), { launch: mode });
    }
  }
});

test("launch refusal opens the chooser with a focused copy default and an inline alert", () => {
  for (const otherVersions of [1, null, 0]) {
    const photo = { ...tiff, photo: { ...tiff.photo, otherVersions } };
    const { spec, launch } = planPhotoCraftEdit(photo, "PhotoCraft", "original", false, {
      volume: "Studio_SSD", refusal: "shared",
    });
    assert.equal(launch, undefined);
    assert.equal(spec.defaultMode, "copy-with-adjustments");
    assert.ok(spec.modes[2].reason);
    assert.deepEqual(spec.chips.map(chip => chip.label), ["1 photo", "1 TIFF", "Studio_SSD", "shared original ×1"]);
    assert.deepEqual(spec.banners, [{
      kind: "refusal",
      title: "Changed since you opened this.",
      text: otherVersions
        ? "Sample.TIFF now shares its file with another version, so Edit Original is no longer available. Nothing was started. Choose another option."
        : "Immage couldn’t check whether other versions use Sample.TIFF. Nothing was started. Choose another option.",
    }]);
  }
  assert.match(photoCraftErrorText({ kind: "shared", file: "Sample.TIFF" }), /Sample\.TIFF.*Choose another option/);
});

test("a read-only destination disables both copies and Original, including saved defaults", () => {
  const photo = { ...tiff, photo: { ...tiff.photo, folderWritable: false, volumeReadOnly: true } };
  for (const saved of [undefined, "copy-with-adjustments", "copy", "original"]) {
    const { spec, launch } = planPhotoCraftEdit(photo, "PhotoCraft", saved, false, { volume: "Archive_RO" });
    assert.equal(launch, undefined);
    assert.equal(spec.defaultMode, null);
    assert.deepEqual(spec.chips.at(-1), { label: "read-only: Archive_RO", warning: true });
    assert.equal(spec.banners.at(-1).title, "Nothing can run on this read-only volume.");
    assert.equal(spec.banners.at(-1).kind, "block");
    const copyReason = "Not available: the folder is read-only (Archive_RO), so a copy can’t be saved beside the photo.";
    assert.deepEqual(spec.modes.map(mode => mode.reason), [
      copyReason, copyReason, "Not available: the file is on a read-only volume (Archive_RO).",
    ]);
  }
  const { spec } = planPhotoCraftEdit(photo, "PhotoCraft", "copy", false, {
    volume: "Archive_RO", refusal: "folder-read-only",
  });
  assert.deepEqual(spec.banners.map(banner => banner.kind), ["refusal", "block"]);
  assert.equal(spec.banners[0].title, "Changed since you opened this.");
  assert.equal(spec.defaultMode, null);
});

test("a read-only folder on a writable volume leaves Original available for explicit selection", () => {
  const photo = { ...tiff, photo: { ...tiff.photo, folderWritable: false } };
  const { spec } = plan(photo);
  assert.equal(spec.defaultMode, null);
  assert.equal(spec.modes[2].reason, undefined);
  assert.ok(spec.modes[0].reason);
  assert.ok(spec.modes[1].reason);
  assert.deepEqual(plan(photo, "original"), { launch: "original" });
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
