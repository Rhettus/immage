// SPDX-License-Identifier: GPL-3.0-or-later
import "./load-app-ts.mjs";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createRequire, registerHooks } from "node:module";
const { photoCraftChoiceKind, planHeliconEdit, planPhotoCraftEdit, planPureRawEdit } = await import("../app/src/editInChoice.ts");
const { photoCraftErrorText, summarizePhotoCraft } = await import("../app/src/photoCraftStatus.ts");

test("routes local PhotoCraft selections with single-file modes only for a sole RAW or TIFF to the PhotoCraft chooser", () => {
  const route = (path, imgid = 2) => photoCraftChoiceKind("photocraft", 1, [{ imgid, path }]);
  for (const path of ["first.tif", "first.TIFF", "First-Edit.TiF"]) assert.equal(route(path), "TIFF");
  for (const path of ["first.dng", "first.ARW", "first.CR3", "first.gpr"]) assert.equal(route(path), "RAW");
  for (const path of ["first.jpeg", "first.png", "first.webp", "first.jfif", "first.heic"]) assert.equal(route(path), "RASTER");
  const photo = { imgid: 2, path: "first.tif" };
  assert.equal(route(photo.path, -2), undefined);
  assert.equal(photoCraftChoiceKind("helicon", 1, [photo]), undefined);
  assert.equal(photoCraftChoiceKind("photocraft", 2, [photo]), "RASTER", "filtered down to one target");
  assert.equal(photoCraftChoiceKind("photocraft", 2, [photo, { ...photo, imgid: 3 }]), "MULTI");
});

const tiff = { kind: "TIFF", photo: {
  file: "Sample.TIFF", adjustedName: "Sample-Edit.tif", psbName: "Sample-Edit.psb", copyName: "Sample-Edit.TIFF", writable: true, folderWritable: true, volumeReadOnly: false, otherVersions: 0, canEditOriginal: true,
} };
const raw = { kind: "RAW", photo: { ...tiff.photo, file: "Sample.DNG", canEditOriginal: false } };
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

  const aliased = { ...tiff, photo: { ...tiff.photo, canEditOriginal: false } };
  const aliasSpec = planPhotoCraftEdit(aliased, "PhotoCraft", "original").spec;
  assert.match(aliasSpec.modes.find(mode => mode.value === "original").reason, /original path/);
  assert.equal(aliasSpec.defaultMode, "copy-with-adjustments");
});

test("Generic editor honors copy format, save-back, and hidden modes", () => {
  const generic = (selection, custom, saved = "ask", option = false, hiddenModes = []) =>
    planPhotoCraftEdit(selection, "Capture One", saved, option, { custom, hiddenModes });
  const ask = generic(raw, { editFormat: "original" }).spec;
  assert.equal(ask.title, "Edit in Capture One");
  assert.deepEqual(ask.modes.map(mode => mode.value), ["copy"]);
  assert.equal(ask.defaultMode, "copy");

  const prefs = { editFormat: "psd", saveBack: true };
  const { spec } = generic(raw, prefs, "original");
  assert.match(spec.banners[0].title, /Edit Original/);
  assert.match(spec.modes[0].description, /Sample-Edit.psd/);
  assert.match(spec.modes[2].reason, /RAW/);
  assert.deepEqual(generic(tiff, prefs, "original"), { launch: "original" });
  assert.deepEqual(planPhotoCraftEdit(tiff, "Capture One", "copy-with-adjustments", false, {
    custom: prefs, psbEstimate: 3,
  }), { launch: "copy-with-adjustments" });
  assert.equal(generic(tiff, prefs, "original", true).spec.defaultMode, "original");
  const unsafe = { ...tiff, photo: { ...tiff.photo, canEditOriginal: false } };
  assert.match(generic(unsafe, prefs, "original").spec.modes[2].reason, /original path/);
  assert.deepEqual(generic(tiff, prefs, "ask", false, ["copy-with-adjustments", "original"])
    .spec.modes.map(mode => mode.value), ["copy"]);
});

test("Generic rechecks Edit Original after a file-level read-only refusal", () => {
  const { spec } = planPhotoCraftEdit(tiff, "Capture One", "original", false, {
    custom: { saveBack: true }, refusal: "read-only", refusalFile: "Sample.TIFF",
  });
  assert.equal(spec.defaultMode, "copy");
  assert.match(spec.modes.find(mode => mode.value === "original").reason, /read-only/);
  assert.match(spec.banners[0].text, /Sample.TIFF/);
});

test("Generic disables Edit Original when the original path changes after preflight", () => {
  const { spec } = planPhotoCraftEdit(tiff, "Capture One", "original", false, {
    custom: { saveBack: true }, refusal: "original-path",
  });
  assert.equal(spec.defaultMode, "copy");
  assert.match(spec.modes.find(mode => mode.value === "original").reason, /original path/);
  const missing = planPhotoCraftEdit(tiff, "Capture One", "original", false, {
    custom: { saveBack: true }, refusal: "missing",
  }).spec;
  assert.equal(missing.defaultMode, null);
  assert.ok(missing.modes.every(mode => mode.reason));
});

test("Raster layers render together and require TIFF for direct file editing", () => {
  const custom = { strategy: "raster", editMulti: "layers", saveBack: true };
  const { spec } = planPhotoCraftEdit({ kind: "MULTI", photos: [tiff.photo, raw.photo] }, "GIMP", "copy", false, { custom });
  assert.equal(spec.modes[0].label, "Open as Layers with Immage Adjustments");
  assert.deepEqual(spec.modes.slice(1).map(mode => mode.reason), Array(2).fill(
    "Not available for several photos: GIMP stacks them as layers in one new document.",
  ));
  const single = planPhotoCraftEdit(raw, "GIMP", "original", false, { custom }).spec;
  assert.equal(single.defaultMode, "copy-with-adjustments");
  assert.match(single.modes.find(mode => mode.value === "original").reason, /requires a TIFF/);
});

test("Raster offers a size-specific fallback before running an oversized layer export", () => {
  const selection = { kind: "MULTI", photos: [tiff.photo, raw.photo] };
  const custom = { strategy: "raster", editMulti: "layers" };
  for (const options of [{ editorTooLarge: true }, { refusal: "editor-size" }]) {
    const { spec } = planPhotoCraftEdit(selection, "GIMP", "copy-with-adjustments", false, { ...options, custom });
    assert.equal(spec.defaultMode, null);
    assert.match(spec.modes[0].reason, /too large/);
    assert.match(spec.banners[0].text, /too large/);
  }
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
      volumes: ["Studio_SSD"], refusal: "shared",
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
    const { spec, launch } = planPhotoCraftEdit(photo, "PhotoCraft", saved, false, { volumes: ["Archive_RO"] });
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
    volumes: ["Archive_RO"], refusal: "folder-read-only",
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

test("multi-photo layers are checked against the first folder and name affected files", () => {
  const photo = tiff.photo;
  const photos = [photo, { ...photo, file: "Shared.TIF", otherVersions: 1 }, {
    ...photo, file: "Archive.TIF", folderWritable: false, writable: false,
  }];
  const { spec } = plan({ kind: "MULTI", photos });
  assert.equal(spec.lead.before, "How do you want to send these 3 photos?");
  assert.deepEqual(spec.modes.filter(mode => !mode.reason).map(mode => mode.label),
    ["Open as Layers with Immage Adjustments"]);
  assert.match(spec.modes[1].reason, /Not available for several photos/);
  assert.match(spec.modes[2].reason, /Not available for several photos/);
  for (const { file } of photos) assert.ok(spec.chips.some(chip => chip.label === file));
  assert.ok(spec.banners.some(banner => /1 of 3.*shares.*Shared.TIF/i.test(banner.text)));
  assert.ok(spec.banners.some(banner => /1 of 3.*read-only folder.*Archive.TIF/.test(banner.text)));
  const blocked = plan({ kind: "MULTI", photos: [...photos].reverse() }, "copy-with-adjustments");
  assert.equal(blocked.spec.defaultMode, null);
  assert.match(blocked.spec.modes[0].reason, /Archive.TIF.*folder is read-only/);
  assert.match(plan({ kind: "MULTI", photos }, "original").spec.banners[0].title, /can’t run/);
  assert.ok(plan({ kind: "MULTI", photos }, "copy-with-adjustments").spec, "a small selection still opens the chooser");
});

test("an estimated PSB needs confirmation even with a runnable saved default", () => {
  for (const [selection, label, output] of [
    [{ kind: "MULTI", photos: [tiff.photo, tiff.photo] }, "Open as Layers with Immage Adjustments", "Sample-Edit.psb"],
    [tiff, "Edit a Copy with Immage Adjustments", "Sample-Edit.psb"],
    [{ kind: "RASTER", photo: { ...tiff.photo, file: "Sample.PNG" } },
      "Edit a Copy with Immage Adjustments", "Sample-Edit.psb"],
  ]) {
    const { spec, launch } = planPhotoCraftEdit(selection, "PhotoCraft", "copy-with-adjustments", false, { psbEstimate: 2.6 });
    assert.equal(launch, undefined);
    assert.equal(spec.defaultMode, "copy-with-adjustments");
    assert.equal(spec.modes[0].tag, ".psb");
    assert.match(spec.modes[0].description, new RegExp(output));
    assert.equal(spec.banners[0].title, `Your default, ${label}, can run, but it would be saved as .psb.`);
    assert.match(spec.banners[1].title, /2.6 GiB estimated/);
  }
  assert.deepEqual(planPhotoCraftEdit(tiff, "PhotoCraft", "copy", false, { psbEstimate: 2.6 }), { launch: "copy" });
});

test("rendered-only inputs and TIFF writer fallback can be confirmed without a size claim", () => {
  const raster = { kind: "RASTER", photo: { ...tiff.photo, file: "Sample.PNG" } };
  assert.deepEqual(plan(raster, "original"), { launch: "copy-with-adjustments" });
  const { spec } = planPhotoCraftEdit(raster, "PhotoCraft", "original", false, { psbEstimate: 2.6 });
  assert.equal(spec.modes[0].tag, ".psb");
  assert.equal(spec.modes.length, 1);
  assert.match(spec.banners[0].title, /rendered copy exceeds/);
  const fallback = planPhotoCraftEdit(tiff, "PhotoCraft", "copy-with-adjustments", false, { psbEstimate: "tiff-rejected" }).spec;
  assert.equal(fallback.modes[0].tag, ".psb");
  assert.match(fallback.banners[1].title, /couldn’t save.*layered TIFF/);
  assert.doesNotMatch(fallback.modes[0].description, /over 2 GiB/);
});

test("Helicon explains selection limits and accepts mixed frames as rendered TIFFs", () => {
  const first = { file: "Frame01.DNG", path: "/studio/Frame01.DNG", raw: true };
  const second = { ...first, file: "Frame02.DNG", path: "/studio/Frame02.DNG" };
  const plan = (frames, writable = true, confirmed) => planHeliconEdit(frames.map(frame => ({ ...frame, writable })), {}, false, confirmed).spec;
  const enabled = (spec) => spec.modes.filter(mode => !mode.reason).map(mode => mode.value);
  assert.deepEqual(enabled(plan([first])), []);
  assert.match(plan([first]).modes[0].reason, /select at least 2 photos/i);
  assert.equal(plan([first]).lead.before, "How should Helicon Focus get this 1 frame?");
  assert.deepEqual(enabled(plan([first, second])), ["raw", "tiff", "auto-dng"]);
  assert.match(plan([first, second]).modes[2].description, /Frame01-Helicon\.dng/);
  assert.deepEqual(enabled(plan([first, { ...second, file: "Frame02.TIF", raw: false }])), ["tiff"]);
  assert.deepEqual(enabled(plan([first, { ...second, copy: true }])), ["tiff"]);
  assert.deepEqual(enabled(plan([first, first])), ["tiff"]);
  const paired = plan([first, { ...first, copy: true }]);
  const reason = "Not available: select distinct RAW files, not virtual copies. Frame01.DNG (virtual copy) uses the same file as another selected photo. Use 16-bit TIFFs to stack virtual copies.";
  assert.deepEqual(paired.modes.map(mode => mode.reason), [reason, undefined, reason]);
  const gpr = plan([first, { ...second, file: "Frame02.GPR", path: "/studio/Frame02.GPR", raw: false }]);
  assert.deepEqual(enabled(gpr), ["tiff"]);
  assert.match(gpr.modes[0].reason, /doesn’t support/i);
  assert.deepEqual(enabled(plan([first, second], false)), []);
  const blocked = plan([{ ...first, volume: "Archive" }, { ...second, volume: "Archive" }], false);
  assert.equal(blocked.banners[0].title, "Nothing can run on this read-only volume.");
  assert.match(blocked.banners[0].text, /copy the photos to a local folder/);
  assert.deepEqual(blocked.chips.at(-1), { label: "read-only: Archive ×2" });
  assert.deepEqual(blocked.modes.filter(mode => mode.hideReason).map(mode => mode.value), ["auto-dng"]);
  assert(!plan([first, { ...second, copy: true }], false).modes[2].hideReason);
  assert.equal(plan([first, second], false, "tiff").banners[0].kind, "refusal");
});

const stack = [
  { file: "Frame-01.ARW", path: "/sample/one/Frame-01.ARW", raw: true, writable: true },
  { file: "Frame-02.ARW", path: "/sample/two/Frame-02.ARW", raw: true, writable: true },
];

test("Helicon runs every eligible saved mode and Option opens the chooser with that mode selected", () => {
  for (const defaultAction of ["raw", "tiff", "auto-dng"]) {
    assert.deepEqual(planHeliconEdit(stack, { defaultAction }), { launch: defaultAction });
    const { spec } = planHeliconEdit(stack, { defaultAction }, true);
    assert.equal(spec.defaultMode, defaultAction);
    assert.match(spec.banners[0].text, /Opened with ⌥ Option/);
  }
  assert.ok(planHeliconEdit(stack, {}).spec);
});

test("Helicon shows the saved-default fallback with the reason and waits for a choice", () => {
  const mixed = [stack[0], { ...stack[1], file: "Frame-02.TIF", raw: false }];
  const copy = [stack[0], { ...stack[1], copy: true }];
  for (const [photos, settings, reason] of [
    [mixed, { defaultAction: "raw" }, /1 of 2 selected files isn’t a RAW file/],
    [copy, { defaultAction: "raw" }, /Select distinct RAW files/],
    [stack.slice(0, 1), { defaultAction: "tiff" }, /Select at least 2 photos/],
    [stack, { defaultAction: "auto-dng", autoDng: false }, /Background Auto DNG is off/],
    [[{ ...stack[0], writable: false }, stack[1]], { defaultAction: "raw" }, /read-only/],
  ]) {
    const result = planHeliconEdit(photos, settings);
    assert.equal(result.launch, undefined);
    assert.match(result.spec.banners[0].title, /Your default, .+, can’t run on this selection/);
    assert.match(result.spec.banners[0].text, reason);
    assert.match(result.spec.banners[0].text, /Nothing has started/);
  }
});

test("Helicon checks non-first source folders only for beside-source TIFFs, including on confirm", () => {
  const photos = [stack[0], { ...stack[1], writable: false }];
  assert.deepEqual(planHeliconEdit(photos, { defaultAction: "tiff" }), { launch: "tiff" });
  const prefs = { defaultAction: "tiff", tiffWhere: "beside" };
  const { spec } = planHeliconEdit(photos, prefs);
  assert.match(spec.banners[0].text, /1 of 2 selected files is in a read-only folder \(Frame-02.ARW\)/);
  assert.equal(spec.defaultMode, "raw");
  assert.ok(spec.modes.find(mode => mode.value === "tiff").reason);
  const recheck = planHeliconEdit(photos, prefs, false, "tiff");
  assert.equal(recheck.launch, undefined);
  assert.equal(recheck.spec.banners[0].kind, "refusal");
});

const macro = (photos, defaultAction = "ask", optionHeld = false, confirmed, refusal) =>
  planHeliconEdit(photos, { defaultAction }, optionHeld, confirmed, { macro: true, refusal });

test("Macro Studio offers Raws and TIFFs with distinct sources and destination-specific checks", () => {
  const enabled = photos => macro(photos).spec.modes.filter(mode => !mode.reason).map(mode => mode.value);
  assert.deepEqual(enabled(stack), ["raw", "tiff"]);
  assert.deepEqual(enabled(stack.slice(0, 1)), []);
  assert.deepEqual(enabled([stack[0], { ...stack[1], file: "Frame-02.TIF", raw: false }]), ["tiff"]);
  assert.deepEqual(enabled([stack[0], { ...stack[1], writable: false }]), ["raw"]);
  assert.deepEqual(enabled([{ ...stack[0], writable: false }, stack[1]]), []);
  assert.deepEqual(enabled([stack[0], { ...stack[0], copy: true }]), []);
});

test("Macro Studio launches eligible defaults and waits for an explicit fallback or Option choice", () => {
  assert.deepEqual(macro(stack, "raw"), { launch: "raw" });
  assert.deepEqual(macro(stack, "tiff"), { launch: "tiff" });
  const forced = macro(stack, "tiff", true).spec;
  assert.equal(forced.defaultMode, "tiff");
  assert.equal(forced.modes.find(mode => mode.tag).value, "tiff");
  assert.equal(forced.banners[0].text, "Opened with ⌥ Option. Your default, 16-bit TIFFs, is selected.");

  const mixed = [stack[0], { ...stack[1], file: "Frame-02.TIF", raw: false }];
  const fallback = macro(mixed, "raw");
  assert.equal(fallback.launch, undefined);
  assert.equal(fallback.spec.defaultMode, "tiff");
  assert.deepEqual(fallback.spec.banners[0], {
    title: "Your default, RAWs, can’t run on this selection.",
    text: "1 of 2 selected files isn’t a RAW file (Frame-02.TIF). Nothing has started. Choose another option, or change the default in Preferences › Plugins.",
  });
});

test("Macro Studio keeps the chooser open and selects an eligible mode after refusal", () => {
  const nowReadOnly = [stack[0], { ...stack[1], writable: false }];
  const refused = macro(nowReadOnly, "ask", false, "tiff");
  assert.equal(refused.launch, undefined);
  assert.equal(refused.spec.defaultMode, "raw");
  assert.equal(refused.spec.banners[0].kind, "refusal");
  const blocked = macro(stack.map(frame => ({ ...frame, writable: false })), "ask", false, "tiff").spec;
  assert.equal(blocked.defaultMode, null);
  assert.doesNotMatch(blocked.banners[0].text, /Choose another option/);

  const failed = macro(stack, "ask", false, "tiff", "The editor failed to open.");
  assert.equal(failed.spec.defaultMode, "raw");
  assert.match(failed.spec.banners[0].text, /editor failed to open/);
});

test("Macro Studio distinguishes folder permissions from a read-only volume", () => {
  const frames = stack.map(frame => ({ ...frame, volume: "Studio" }));
  const lockedFolder = [frames[0], { ...frames[1], writable: false }];
  const folder = macro(lockedFolder).spec;
  assert.equal(folder.defaultMode, "raw");
  assert.deepEqual(folder.chips.at(-1), { label: "Studio ×2" });
  assert.match(folder.modes[1].reason, /1 of 2 selected files is in a read-only folder/);
  assert.equal(folder.banners.length, 0);

  const archive = frames.map(frame => ({ ...frame, writable: false, volumeReadOnly: true }));
  const volume = macro(archive).spec;
  assert.deepEqual(volume.chips.at(-1), { label: "read-only: Studio ×2", warning: true });
  assert.equal(volume.banners[0].title, "Nothing can run on this read-only volume.");
});


async function renderPreset(plugin) {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./immich" && context.parentURL?.endsWith("/library.ts")) {
        return { url: "data:text/javascript,export const fetchImmichThumb = () => {};", shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  const { PluginPrefs } = await import("../app/src/PluginPrefs.tsx").finally(() => hooks.deregister());
  const require = createRequire(new URL("../app/package.json", import.meta.url));
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const html = renderToStaticMarkup(createElement(PluginPrefs, { plugins: [plugin], onPlugins: () => {} }));
  return html.match(new RegExp(`<section[^>]+data-pref-card="${plugin.kind}">.*?</section>`, "u"))?.[0] ?? "";
}

function segments(card, label) {
  const group = [...card.matchAll(/role="radiogroup" aria-label="([^"]+)"[^>]*>(.*?)<\/div>/gu)].find(([, name]) => name === label);
  assert.ok(group, label);
  return [...group[2].matchAll(/aria-checked="(true|false)"[^>]*>([^<]+)<\/button>/gu)]
    .map(([, checked, text]) => [text, checked === "true"]);
}

function selectOptions(card, label) {
  const select = [...card.matchAll(/<select aria-label="([^"]+)"[^>]*>(.*?)<\/select>/gu)]
    .find(([, name]) => name === label);
  assert.ok(select, label);
  return [...select[2].matchAll(/<option value="[^"]*"( selected="")?>([^<]+)<\/option>/gu)]
    .map(([, selected, text]) => [text, Boolean(selected)]);
}

test("Macro Studio's preset card exposes its supported controls and reflects saved choices", async () => {
  const render = (preferences) => renderPreset({ id: "macro", kind: "macro-studio", name: "Macro Studio",
    app: "/Applications/Macro Studio.app", onReturn: {}, ...preferences });
  const legacy = await render({});
  assert.deepEqual([...legacy.matchAll(/data-pref-label="([^"]*)"/gu)].map(([, label]) => label), [
    "Name", "Application", "Processing strategy", "Look", "Default action", "If the default can’t run", "",
  ]);
  assert.match(legacy, /Macro Studio\.app.*Choose…/u);
  assert.match(legacy, /Set by the Macro Studio preset\..*Focus Stacker/u);
  assert.match(legacy, /Edit In › Macro Studio runs RAWs immediately\. Hold ⌥ Option to choose instead\./u);
  assert.match(legacy, /The chooser opens and says why\. Immage never switches to another option on its own\./u);
  assert.deepEqual(segments(legacy, "Look"), [["Natural", false], ["Enhanced", false], ["Default", true]]);
  assert.deepEqual(selectOptions(legacy, "Default action for Macro Studio"), [
    ["Ask every time", false], ["RAWs", true], ["16-bit TIFFs", false],
  ]);
  const edited = await render({ name: "Studio Stacking", app: "/Applications/Macro Studio Copy.app", look: "enhanced", defaultAction: "tiff" });
  assert.match(edited, /<h4>Studio Stacking<\/h4>.*value="Studio Stacking"/u);
  assert.match(edited, /Macro Studio Copy\.app.*Macro Studio Copy<\/span>/u);
  assert.deepEqual(segments(edited, "Look"), [["Natural", false], ["Enhanced", true], ["Default", false]]);
  assert.deepEqual(selectOptions(edited, "Default action for Studio Stacking"), [
    ["Ask every time", false], ["RAWs", false], ["16-bit TIFFs", true],
  ]);
  assert.match(edited, /Edit In › Studio Stacking runs 16-bit TIFFs immediately/u);
  const ask = await render({ defaultAction: "ask", look: "natural" });
  assert.deepEqual(selectOptions(ask, "Default action for Macro Studio"), [
    ["Ask every time", true], ["RAWs", false], ["16-bit TIFFs", false],
  ]);
  assert.match(ask, /Edit In › Macro Studio opens the chooser\./u);
  assert.deepEqual(segments(ask, "Look"), [["Natural", true], ["Enhanced", false], ["Default", false]]);
});

test("PureRAW's preset card reflects the default, results folder, and adjustment settings", async () => {
  const render = (preferences) => renderPreset({ id: "pureraw", kind: "dxo-pureraw", name: "DxO PureRAW",
    app: "/Applications/DxO PureRAW 4.app", outputDir: "", onReturn: { lens: true, noise: true, sharpen: false },
    ...preferences });
  const defaults = await render({});
  assert.deepEqual([...defaults.matchAll(/data-pref-label="([^"]*)"/gu)].map(([, label]) => label), [
    "Name", "Application", "Processing strategy", "Offer Process a RAW Copy", "Results folder",
    "Turn off lens corrections", "Turn off noise reduction", "Turn off sharpening", "Default action",
    "If the default can’t run", "",
  ]);
  assert.deepEqual(selectOptions(defaults, "Default action for DxO PureRAW"), [
    ["Ask every time", false], ["Process Original RAW", true], ["Process a RAW Copy", false],
  ]);
  assert.match(defaults, /Set by the DxO PureRAW preset\..*RAW Preprocessor/u);
  assert.match(defaults, /Immage looks for results beside each RAW and in its DxO subfolder/u);
  assert.match(defaults, /Hold ⌥ Option to choose instead\. Default is Process Original RAW/u);
  assert.match(defaults, /aria-label="Offer Process a RAW Copy" checked/u);
  const edited = await render({ name: "RAW Processing", outputDir: "/Results", rawCopy: false,
    defaultAction: "ask", onReturn: { lens: false, noise: false, sharpen: true } });
  assert.match(edited, /<h4>RAW Processing<\/h4>/u);
  assert.match(edited, /Results go to this folder\..*value="\/Results"/u);
  assert.match(edited, /aria-label="Turn off sharpening" checked/u);
  assert.doesNotMatch(edited, /aria-label="(?:Offer Process a RAW Copy|Turn off lens corrections|Turn off noise reduction)" checked/u);
  assert.deepEqual(selectOptions(edited, "Default action for RAW Processing"), [
    ["Ask every time", true], ["Process Original RAW", false],
  ]);
  assert.match(edited, /Edit In › RAW Processing opens the chooser/u);
});

test("PureRAW offers only Original when the preset disables RAW copies", () => {
  const prefs = { rawCopy: false, outputDir: "" };
  assert.deepEqual(planPureRawEdit([pureRaw], prefs, false), { launch: "original" });
  for (const [defaultAction, optionHeld] of [["ask", false], ["rawcopy", false], ["original", true]]) {
    const { spec } = planPureRawEdit([pureRaw], { ...prefs, defaultAction }, optionHeld);
    assert.equal(spec.defaultMode, "original");
    assert.deepEqual(spec.modes.map(mode => mode.value), ["original"]);
  }
});

const pureRaw = { file: "DSC04812.ARW", volume: "Studio_SSD", sourceWritable: true, resultsWritable: true, volumeReadOnly: false };
const pureRawPlan = (photos = [pureRaw], defaultAction, option = false, refused, outputDir = "") =>
  planPureRawEdit(photos, { defaultAction, outputDir }, option, refused);

test("PureRAW runs Original by default and opens the same chooser for Ask or Option", () => {
  assert.deepEqual(pureRawPlan(), { launch: "original" });
  assert.deepEqual(pureRawPlan(undefined, "rawcopy"), { launch: "rawcopy" });
  const { spec } = pureRawPlan(undefined, "ask");
  assert.equal(spec.title, "Process in DxO PureRAW");
  assert.equal(spec.verb, "Process");
  assert.equal(spec.defaultMode, "original");
  assert.deepEqual(spec.modes.map(mode => mode.label), ["Process Original RAW", "Process a RAW Copy"]);
  assert.match(spec.modes[1].description, /DSC04812-1\.ARW/);
  const nextName = pureRawPlan([{ ...pureRaw, copyName: "DSC04812-2.ARW" }], "ask").spec;
  assert.match(nextName.modes[1].description, /DSC04812-2\.ARW/);
  assert.deepEqual(spec.banners, []);
  const override = pureRawPlan(undefined, "rawcopy", true).spec;
  assert.equal(override.defaultMode, "rawcopy");
  assert.match(override.banners[0].text, /Opened with ⌥ Option/);
});

test("a custom RAW preprocessor asks with its own name and offers only enabled modes", () => {
  const prefs = { kind: "custom", name: "My Preprocessor", outputDir: "" };
  const { spec } = planPureRawEdit([pureRaw], prefs, false);
  assert.equal(spec.title, "Process in My Preprocessor");
  assert.equal(spec.verb, "Process");
  assert.equal(spec.defaultMode, "original");
  assert.deepEqual(spec.modes.map(mode => mode.label), ["Process Original RAW"]);
  assert.equal(spec.modes[0].description,
    "My Preprocessor reads DSC04812.ARW and saves a DNG beside each RAW or in its DxO subfolder. The RAW is never changed.");

  const copy = { ...prefs, rawCopy: true, defaultAction: "rawcopy" };
  assert.deepEqual(planPureRawEdit([pureRaw], copy, false), { launch: "rawcopy" });
  assert.equal(planPureRawEdit([pureRaw], copy, true).spec.defaultMode, "rawcopy");
  const blocked = planPureRawEdit([{ ...pureRaw, sourceWritable: false }], { ...copy, outputDir: "/Results" }, false);
  assert.match(blocked.spec.banners[0].title, /your default, Process a RAW Copy, can’t run/i);
  assert.equal(blocked.spec.defaultMode, "original");
  assert.match(blocked.spec.modes[0].description, /in \/Results/);
});

test("PureRAW requires a writable destination for both modes and a writable source folder for copies", () => {
  const resultOnly = pureRawPlan([{ ...pureRaw, resultsWritable: false }], "ask").spec;
  assert.ok(resultOnly.modes.every(mode => mode.reason.includes("the results folder isn’t writable")));
  const blocked = { ...pureRaw, sourceWritable: false, resultsWritable: false, volume: "Archive_RO", volumeReadOnly: true };
  const { spec } = pureRawPlan([blocked], "ask");
  assert.equal(spec.defaultMode, null);
  assert.ok(spec.modes.every(mode => mode.reason.includes("Archive_RO")));
  assert.deepEqual(spec.chips.at(-1), { label: "read-only: Archive_RO", warning: true });
  assert.equal(spec.banners[0].title, "Nothing can run on this read-only volume.");
  const source = { ...pureRaw, sourceWritable: false };
  assert.deepEqual(pureRawPlan([source], "original", false, undefined, "/Results"), { launch: "original" });
  const copyBlocked = pureRawPlan([source], "rawcopy", false, undefined, "/Results").spec;
  assert.equal(copyBlocked.defaultMode, "original");
  assert.match(copyBlocked.modes[0].description, /in the results folder/);
  assert.match(copyBlocked.modes[1].reason, /read-only/);
  assert.match(copyBlocked.banners[0].title, /default.*can’t run/);
});

test("PureRAW opens the chooser on native refusal and chooses the safe action without launching it", () => {
  const source = { ...pureRaw, sourceWritable: false };
  const { spec } = pureRawPlan([source], "ask", false, "rawcopy", "/Results");
  assert.equal(spec.defaultMode, "original");
  assert.equal(spec.banners[0].kind, "refusal");
  assert.match(spec.banners[0].text, /Nothing was started/);
  const allBlocked = pureRawPlan([{ ...source, resultsWritable: false }], "ask", false, "original").spec;
  assert.equal(allBlocked.defaultMode, null);
  assert.ok(allBlocked.modes.every(mode => mode.reason));
});

test("hidden actions are absent from the chooser and never run as saved defaults", () => {
  const photoCraft = planPhotoCraftEdit(tiff, "PhotoCraft", "copy", false, { hiddenModes: ["copy"] });
  assert.deepEqual(photoCraft.spec.modes.map(mode => mode.value), ["copy-with-adjustments", "original"]);
  const renderedOnly = planPhotoCraftEdit({ ...raw, kind: "RASTER" }, "PhotoCraft", "copy-with-adjustments", false, {
    hiddenModes: ["copy-with-adjustments"],
  });
  assert.deepEqual(renderedOnly.spec.modes, []);
  assert.equal(renderedOnly.spec.defaultMode, null);

  const helicon = planHeliconEdit(stack, { hiddenModes: ["raw", "auto-dng"], defaultAction: "auto-dng" });
  assert.deepEqual(helicon.spec.modes.map(mode => mode.value), ["tiff"]);
  const macro = planHeliconEdit(stack, { hiddenModes: ["raw"] }, false, undefined, { macro: true });
  assert.deepEqual(macro.spec.modes.map(mode => mode.value), ["tiff"]);

  const processed = planPureRawEdit([pureRaw], { hiddenModes: ["original"], outputDir: "" }, false);
  assert.deepEqual(processed.spec.modes.map(mode => mode.value), ["rawcopy"]);
  assert.equal(processed.spec.defaultMode, "rawcopy");
});

test("the offered modes disclosure protects the last mode and filters the Default action select", async () => {
  const card = await renderPreset({ id: "macro", kind: "macro-studio", name: "Macro Studio",
    app: "/Applications/Macro Studio.app", look: "natural", defaultAction: "ask", hiddenModes: ["raw"], onReturn: {} });
  assert.match(card, /Customized<\/span>.*Reset to preset<\/button>/u);
  assert.match(card, /<details class="pref-reveal"><summary>Choose what the chooser offers/u);
  assert.match(card, /disabled="" title="At least one option stays on" aria-label="Offer 16-bit TIFFs" checked/u);
  assert.deepEqual(selectOptions(card, "Default action for Macro Studio"), [
    ["Ask every time", true], ["16-bit TIFFs", false],
  ]);
});

test("the chooser restores a saved visibility choice when a capability returns", () => {
  const prefs = { defaultAction: "ask", hiddenModes: ["original"], outputDir: "" };
  const withoutCopy = planPureRawEdit([pureRaw], { ...prefs, rawCopy: false }, false);
  assert.deepEqual(withoutCopy.spec.modes.map(mode => mode.value), ["original"]);
  const withCopy = planPureRawEdit([pureRaw], { ...prefs, rawCopy: true }, false);
  assert.deepEqual(withCopy.spec.modes.map(mode => mode.value), ["rawcopy"]);
});

test("custom Focus Stacker offers its own modes, default and fallback", async () => {
  const plugin = { id: "custom:one", kind: "custom", strategy: "stacker", name: "Zerene Stacker",
    app: "/Applications/Zerene Stacker.app", onReturn: {}, autoDng: false, tiffWhere: "beside" };
  const card = await renderPreset(plugin);
  assert.match(card, /Processing strategy for Zerene Stacker/u);
  assert.match(card, /Preview Edit In/u);
  assert.doesNotMatch(card, /Results folder/u);
  const photos = ["left.ARW", "right.ARW"].map(file => ({ file, path: file, raw: true, writable: true }));
  const plan = (prefs = plugin, option = false) => planHeliconEdit(photos, prefs, option, undefined, { stacker: { name: plugin.name, renderedOnly: false } });
  assert.equal(plan().spec.title, "Stack in Zerene Stacker");
  assert.deepEqual(plan().spec.modes.map(mode => mode.value), ["raw", "tiff"]);
  assert.ok(plan({ ...plugin, autoDng: undefined, defaultAction: "auto-dng" }).spec);
  assert.deepEqual(plan({ ...plugin, defaultAction: "raw" }), { launch: "raw" });
  assert.equal(plan({ ...plugin, autoDng: true, defaultAction: "auto-dng" }, true).spec.defaultMode, "auto-dng");
  photos[1].writable = false;
  const fallback = plan({ ...plugin, defaultAction: "tiff" }).spec;
  assert.equal(fallback.defaultMode, "raw");
  assert.match(fallback.banners[0].title, /can’t run/u);
  photos[1].writable = true;
  const renderedOnly = planHeliconEdit(photos, { ...plugin, defaultAction: "raw" }, false, undefined,
    { stacker: { name: plugin.name, renderedOnly: true } }).spec;
  assert.deepEqual(renderedOnly.modes.map(mode => mode.value), ["tiff"]);
  photos[0].writable = false;
  const recovery = planHeliconEdit(photos, plugin, false, "auto-dng",
    { stacker: { name: plugin.name, renderedOnly: true }, refusal: "Stack saved in /tmp/result.dng" }).spec;
  assert.match(recovery.banners[0].text, /Stack saved in \/tmp\/result\.dng/u);
});
