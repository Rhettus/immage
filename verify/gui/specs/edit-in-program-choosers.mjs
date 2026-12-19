// SPDX-License-Identifier: GPL-3.0-or-later
// Program-chooser side of the Edit In overhaul (0.52.0): the Helicon Focus,
// Macro Studio and DxO PureRAW choosers, the custom-program strategies that
// reach them, and the PhotoCraft multi-photo layers chooser. Covers commits
// 91f90056 (PhotoCraft chooser for layers and large renders), 6d66db49 and
// 2d73e528 (Helicon modes and chooser states), 1de4a5c6 (Macro Studio),
// 7fd369d6 (DxO PureRAW) and the custom-program behavior of f9f18b38 (RAW
// preprocessors), 14bc1e89 (focus stackers), 02ec5673 (Generic editors),
// 0210805d (Raster editors) and 214a1475 (menu polish).
//
// On Linux the Helicon Focus preset kind is not offered (plugins.ts KINDS and
// plugins.rs plugin_helicon_focus both refuse it off macOS/Windows), so the
// Helicon chooser is driven through a custom Focus Stacker program named
// "Helicon Focus" — the same planHeliconEdit path with stacker set.
//
// CENTRAL RUNNER SETUP: exported below as programChooserFixtures({ fixtures,
// dataDir, root }) — run.mjs calls it before launch (see its doc comment) and
// uses the returned launchFile. It copies three distinct corpus RAWs as
// frame-a/b/c.<ext> plus a TIFF as frame-d.tif, writes four launch recorders
// (test-helicon, test-pureraw, test-rawproc, test-editor; mode 0700, logging
// every argument to <script>.launches) and a non-executable macro-broken file,
// and seeds data/app.immage/plugins.json with the eight programs the case
// drives (two custom Focus Stackers named "Helicon Focus" with Background Auto
// DNG on/off, a Macro Studio preset whose application cannot be executed, a
// DxO PureRAW preset, a custom RAW preprocessor, a PhotoCraft preset, and
// custom Raster and Generic editors). The case throws Blocked naming anything
// missing. Optional: a photo the library lists with dimensions over ~268 MP
// copied as huge.tif enables the large-render confirmation section; without it
// that section records a blocked measurement.
// The case runs alone after startup: it chmods the fixture folder read-only
// for the destination-refusal checks and its recorders write into that
// folder, so it must not share a launch with other cases.
import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, readFile, readdir, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reveal } from "../support/controls.mjs";
import { Blocked, textButton } from "../support/scenario.mjs";
import { until } from "../support/webdriver.mjs";

const dialog = ".edit-in-dialog";
const submenu = ".edit-in-submenu";
const menu = ".context-menu:not(.submenu)";
const KEY = { down: "\uE015", up: "\uE013", home: "\uE011", end: "\uE010", esc: "\uE00C", alt: "\uE00A" };

const thumb = (name) => `.filmstrip .thumb[title=${JSON.stringify(name)}]`;
const stem = (name) => name.replace(/\.[^.]+$/, "");
const copyOf = (name) => name.replace(/(\.[^.]+)$/, "-1$1");

// ---- read-only observation helpers ----------------------------------------

const selectedNames = (t) =>
  t.driver.observe(() => [...document.querySelectorAll(".filmstrip .thumb.selected")].map(e => e.title));

const rowState = (t, label) => t.driver.observe((s, want) => {
  const b = [...document.querySelectorAll(`${s} button`)].find(x => x.querySelector(".name")?.textContent === want);
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { disabled: b.disabled, title: b.title ?? "", hint: b.querySelector(".hint")?.textContent ?? "",
    shown: r.width > 0 && r.height > 0, x: r.x + r.width / 2, y: r.y + r.height / 2 };
}, submenu, label);

const chooserState = (t) => t.driver.observe((s) => {
  const d = document.querySelector(s);
  if (!d) return null;
  const text = (e) => e?.textContent ?? "";
  return {
    title: text(d.querySelector("#edit-in-title")),
    lead: text(d.querySelector("#edit-in-lead")),
    chips: [...d.querySelectorAll(".edit-in-chip")].map(c => ({ label: text(c), warning: c.classList.contains("warning") })),
    banners: [...d.querySelectorAll("#edit-in-banners .edit-in-warning")].map(b => ({
      kind: b.classList.contains("refusal") ? "refusal" : b.classList.contains("block") ? "block"
        : b.classList.contains("info") ? "info" : "",
      role: b.getAttribute("role"),
      bolds: [...b.children].filter(e => e.tagName === "B").map(e => e.textContent),
      text: text(b),
    })),
    modes: [...d.querySelectorAll("[role=\"radio\"]")].map(m => ({
      value: m.dataset.value,
      checked: m.getAttribute("aria-checked") === "true",
      disabled: m.getAttribute("aria-disabled") === "true",
      // the tag renders nested inside the label span (EditInChoiceDialog.tsx),
      // so read only the label's own text nodes, not the combined textContent
      // (same pattern as edit-in-plugin-prefs.mjs)
      label: (label => label ? [...label.childNodes]
        .filter(node => node.nodeType === 3)
        .map(node => node.textContent).join('').trim() : "")(m.querySelector(".edit-in-label")),
      tag: text(m.querySelector(".edit-in-tag")),
      description: text(m.querySelector(".edit-in-description")),
      reason: m.querySelector(".edit-in-reason") ? text(m.querySelector(".edit-in-reason")) : null,
      describedBy: m.getAttribute("aria-describedby") ?? "",
    })),
    verb: text(d.querySelector(".modal-foot .btn.primary")),
    verbDisabled: !!d.querySelector(".modal-foot .btn.primary")?.disabled,
    focus: document.activeElement?.dataset?.value ?? "",
  };
}, dialog);

const waitingState = (t) => t.driver.observe(() => {
  const w = [...document.querySelectorAll(".activity.waiting")]
    .find(e => e.querySelector("span")?.textContent.startsWith("Waiting for "));
  if (!w) return null;
  return { text: w.querySelector("span").textContent,
    stop: !![...w.querySelectorAll("button")].find(b => b.textContent.trim() === "Stop waiting") };
});

const launchLog = (t, script) => readFile(join(t.fixtureDir, `${script}.launches`), "utf8").catch(e => {
  if (e.code === "ENOENT") return "";
  throw e;
});

// ---- input helpers (real pointer/keyboard only) ----------------------------

async function selectOnly(t, name) {
  // WebKitWebDriver intermittently drops a press that follows a right-button
  // action (documented in verify/gui/README.md); a plain click always sets the
  // selection to exactly this photo, so retry the real click a few times before
  // failing. The selection assertion itself stays strict.
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const c = await reveal(t, thumb(name));
    await t.driver.point(c.x, c.y);
    try {
      // Filmstrip marks .selected only when several photos are selected; a single
      // selection is the active photo (app/src/Filmstrip.tsx passes
      // selected={selection.size > 1 && selection.has(...)}). Wait for the active
      // thumb to be name with no multi-selection marks left.
      await until(async () => {
        const state = await t.driver.observe(() => ({
          active: document.querySelector(".filmstrip .thumb.active")?.title ?? null,
          multi: [...document.querySelectorAll(".filmstrip .thumb.selected")].map(e => e.title),
        }));
        return state.active === name && state.multi.length === 0;
      }, `only ${name} selected`, 20000);
      return;
    } catch (e) { lastError = e; }
  }
  throw lastError;
}

async function selectAlso(t, name) {
  const modifier = await t.driver.observe(() => /Mac/.test(navigator.userAgent) ? "\uE03D" : "\uE009");
  // WebKitWebDriver intermittently drops presses (see selectOnly). A modifier
  // click toggles the photo in and out of the selection, so re-click only while
  // the photo is not yet in the selection; the assertion stays strict.
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if ((await selectedNames(t)).includes(name)) return;
    const c = await reveal(t, thumb(name));
    await t.driver.modifiedPoint(modifier, c.x, c.y);
    try {
      await until(async () => (await selectedNames(t)).includes(name), `${name} added to the selection`, 20000);
      return;
    } catch (e) { lastError = e; }
  }
  throw lastError ?? new Error(`${name} added to the selection`);
}

async function openMenu(t, name) {
  const c = await reveal(t, thumb(name));
  await t.driver.rightClick(c.x, c.y);
  const editIn = await reveal(t, `${menu} .has-sub > button`, "Edit In");
  await t.driver.move(editIn.x, editIn.y);
  return editIn;
}

async function closeMenu(t) {
  await t.driver.keys(KEY.esc);
  await until(() => t.driver.observe(s => !document.querySelector(s), menu), "context menu closed");
}

// wait for an enabled submenu row; re-hover Edit In when the pointer dropped
// the submenu (WebKitGTK closes it when the pointer leaves the row)
async function programRow(t, editIn, label) {
  return until(async () => {
    const r = await rowState(t, label);
    if (r?.shown && !r.disabled) return r;
    if (!r?.shown) await t.driver.move(editIn.x, editIn.y);
    return null;
  }, `enabled Edit In row ${label}`, 60000);
}

async function clickProgram(t, editIn, label, { alt = false } = {}) {
  const r = await programRow(t, editIn, label);
  if (alt) await t.driver.modifiedPoint(KEY.alt, r.x, r.y);
  else await t.driver.point(r.x, r.y);
  await until(() => t.driver.observe(s => !!document.querySelector(s), dialog), `${label} chooser opened`, 60000);
  return chooserState(t);
}

async function closeChooser(t) {
  await t.driver.keys(KEY.esc);
  await until(() => t.driver.observe(s => !document.querySelector(s), dialog), "Escape closes the chooser");
}

async function pickMode(t, value) {
  const r = await reveal(t, `${dialog} [role="radio"][data-value=${JSON.stringify(value)}]`);
  await t.driver.point(r.x, r.y);
  await until(() => t.driver.observe((s, v) =>
    document.querySelector(`${s} [data-value=${JSON.stringify(v)}]`)?.getAttribute("aria-checked") === "true",
  dialog, value), `mode ${value} checked`);
}

const modeOf = (state, value) => state.modes.find(m => m.value === value);
const checkedOf = (state) => state.modes.find(m => m.checked)?.value;

async function stopWaiting(t, name, evidence) {
  await until(async () => (await waitingState(t))?.text.includes(`Waiting for ${name}`),
    `waiting banner for ${name}`, 60000);
  const w = await waitingState(t);
  assert.ok(w.stop, `Stop waiting is offered for ${name}`);
  if (evidence) await t.evidence(evidence);
  const b = await reveal(t, ".activity.waiting button", "Stop waiting");
  await t.driver.point(b.x, b.y);
  await until(async () => !(await waitingState(t))?.text.includes(`Waiting for ${name}`),
    `waiting banner for ${name} cleared`, 60000);
}

// wait for the chooser to reopen with a refusal banner after a failed confirm
async function untilRefusal(t, what) {
  await until(async () => {
    const s = await chooserState(t);
    return s && s.banners.some(b => b.kind === "refusal") ? s : null;
  }, what, 60000);
  return chooserState(t);
}

// ---- central fixture setup (called from run.mjs before launch) --------------

// Builds the isolated fixture folder and seeds plugins.json for the case.
// run.mjs integration (before the generic configured-fixture copy):
//   if (selectedCases.includes('edit-in-program-choosers')) {
//     if (selectedCases.some(n => n !== 'startup' && n !== 'edit-in-program-choosers'))
//       throw Error('edit-in-program-choosers chmods its fixture folder and must run alone (after startup)');
//     const { programChooserFixtures } = await import('./specs/edit-in-program-choosers.mjs');
//     const setup = await programChooserFixtures({ fixtures, dataDir: join(profile, 'data', 'app.immage'), root });
//     copiedFixture = setup.launchFile;
//     report.programChooserFixtures = setup.report;
//   }
export async function programChooserFixtures({ fixtures, dataDir, root }) {
  const corpus = join(root, "benchmarking/corpus");
  const names = await readdir(corpus).catch(() => []);
  // three distinct non-DNG RAWs, preferring one extension group (one camera)
  const raws = names.filter(n => /\.(arw|orf|cr2|cr3|nef|rw2|raf|pef|srw)$/i.test(n));
  const byExt = new Map();
  for (const n of raws) {
    const ext = n.match(/\.[^.]+$/)[0].toLowerCase();
    if (!byExt.has(ext)) byExt.set(ext, []);
    byExt.get(ext).push(n);
  }
  const group = [...byExt.values()].find(list => list.length >= 3) ?? raws;
  if (group.length < 3)
    throw new Blocked("edit-in-program-choosers needs three distinct RAWs (*.ARW/*.ORF/*.CR2/*.NEF/*.RW2/…) in benchmarking/corpus/");
  const picks = group.slice(0, 3);
  const frames = {};
  for (const [i, src] of picks.entries()) {
    const name = `frame-${"abc"[i]}${src.match(/\.[^.]+$/)[0]}`;
    await copyFile(join(corpus, src), join(fixtures, name));
    frames["abc"[i]] = name;
  }
  await copyFile(join(root, "app/src-tauri/tests/fixtures/layered.tif"), join(fixtures, "frame-d.tif"));
  // launch recorders: log every argument on its own line beside the script
  const recorder = '#!/bin/sh\nprintf "%s\\n" "$@" >> "$0.launches"\n';
  for (const name of ["test-helicon", "test-pureraw", "test-rawproc", "test-editor"])
    await writeFile(join(fixtures, name), recorder, { mode: 0o700 });
  // exists but cannot be executed: the Macro Studio spawn fails with EACCES
  await writeFile(join(fixtures, "macro-broken"), "not an executable\n", { mode: 0o644 });
  const app = (name) => join(fixtures, name);
  const plugins = [
    { id: "helicon:1", kind: "custom", strategy: "stacker", name: "Helicon Focus",
      app: app("test-helicon"), defaultAction: "ask", autoDng: true, tiffWhere: "beside", onReturn: {} },
    { id: "helicon:2", kind: "custom", strategy: "stacker", name: "Helicon Focus (no Auto DNG)",
      app: app("test-helicon"), defaultAction: "ask", autoDng: false, tiffWhere: "beside", onReturn: {} },
    { id: "macro:1", kind: "macro-studio", name: "Macro Studio",
      app: app("macro-broken"), defaultAction: "raw", look: "natural", onReturn: {} },
    { id: "pureraw:1", kind: "dxo-pureraw", name: "DxO PureRAW",
      app: app("test-pureraw"), defaultAction: "ask", outputDir: "", rawCopy: true,
      onReturn: { lens: true, noise: true, sharpen: false } },
    { id: "rawproc:1", kind: "custom", strategy: "raw", name: "RAW Preprocessor",
      app: app("test-rawproc"), defaultAction: "ask", outputDir: "", rawCopy: true, onReturn: {} },
    { id: "photocraft:1", kind: "photocraft", name: "PhotoCraft", app: app("test-editor"), onReturn: {} },
    { id: "raster:1", kind: "custom", strategy: "raster", name: "Layer Editor",
      app: app("test-editor"), defaultAction: "ask", editFormat: "16tiff", editMulti: "layers",
      saveBack: false, onReturn: {} },
    { id: "generic:1", kind: "custom", strategy: "generic", name: "Generic Editor",
      app: app("test-editor"), defaultAction: "ask", editFormat: "original", editMulti: "each",
      saveBack: false, onReturn: {} },
  ];
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, "plugins.json"), JSON.stringify(plugins, null, 2));
  return { launchFile: join(fixtures, frames.a),
    report: { raws: picks, frames, plugins: plugins.map(p => p.id) } };
}

// ---- the case ---------------------------------------------------------------

export async function editInProgramChoosers(t) {
  // Central fixture discovery: anything missing is a blocked prerequisite,
  // not a failure of the app.
  const files = await t.fixtureFiles();
  const pick = (re, what) => {
    const name = files.find(f => re.test(f));
    if (!name) throw new Blocked(`edit-in-program-choosers needs ${what} in the run's fixture folder ` +
      `(central run.mjs setup for this case; see the spec header)`);
    return name;
  };
  const frameA = pick(/^frame-a\./i, "frame-a.<raw-ext> (a corpus RAW copy, the launch photo)");
  const frameB = pick(/^frame-b\./i, "frame-b.<raw-ext> (a second, distinct corpus RAW copy)");
  const frameC = pick(/^frame-c\./i, "frame-c.<raw-ext> (a third, distinct corpus RAW copy)");
  const frameD = pick(/^frame-d\.tiff?$/i, "frame-d.tif (a TIFF copy)");
  for (const script of ["test-helicon", "test-pureraw", "test-rawproc", "test-editor"])
    pick(new RegExp(`^${script}$`), `the ${script} launch recorder (mode 0700)`);
  pick(/^macro-broken$/, "macro-broken (a plain non-executable file, mode 0644)");
  const huge = files.find(f => /^huge\./i.test(f));
  const aStem = stem(frameA), dStem = stem(frameD);
  t.measure({ name: "fixtures", frameA, frameB, frameC, frameD, huge: huge ?? null });

  await until(() => t.driver.observe(() => ["frame-a", "frame-b", "frame-c", "frame-d"]
    .every(p => !!document.querySelector(`.filmstrip .thumb[title^=${JSON.stringify(p)}]`))),
  "all four frame thumbs listed", 120000);

  // ---- A. Edit In menu rows (214a1475): ellipsis, hints, disabled reasons --
  await selectOnly(t, frameA);
  await selectAlso(t, frameB);
  let editIn = await openMenu(t, frameA);
  const seen = await t.driver.observe((s) =>
    [...document.querySelectorAll(`${s} button`)].map(b => b.querySelector(".name")?.textContent), submenu);
  if (!seen.some(label => label === "Macro Studio" || label === "Macro Studio…"))
    throw new Blocked("edit-in-program-choosers needs the seeded plugins.json programs " +
      "(central run.mjs setup; see the spec header) — the Edit In submenu lists no program rows");
  for (const [label, hint] of [
    ["Helicon Focus…", "asks"], ["Helicon Focus (no Auto DNG)…", "asks"],
    ["DxO PureRAW…", "asks"], ["RAW Preprocessor…", "asks"],
    ["PhotoCraft…", "asks"], ["Layer Editor…", "asks"], ["Generic Editor…", "asks"],
  ]) {
    assert.ok(seen.includes(label), `Edit In lists ${label} (saw ${JSON.stringify(seen)})`);
    const r = await programRow(t, editIn, label);
    assert.equal(r.hint, hint, `${label} hint`);
  }
  // Macro Studio keeps a saved default: the row preflights, then offers the
  // default's mode as its hint and no ellipsis (a plain click would run it).
  const macroRow = await programRow(t, editIn, "Macro Studio");
  assert.equal(macroRow.hint, "RAWs", "Macro Studio row hints its saved default");
  await closeMenu(t);

  // a TIFF alone: RAW-only programs are refused with their reason
  await selectOnly(t, frameD);
  editIn = await openMenu(t, frameD);
  for (const [label, why] of [
    // a disabled row renders its plain name: the app appends the ellipsis only
    // when the row opens a chooser (App.tsx: label = name + (opensChooser ? "…" : ""))
    ["DxO PureRAW", "raw files only"], ["RAW Preprocessor", "raw files only"],
    ["Macro Studio", "select at least 2 photos"],
    ["Helicon Focus", "select at least 2 photos"],
    ["Helicon Focus (no Auto DNG)", "select at least 2 photos"],
  ]) {
    const r = await until(async () => {
      const row = await rowState(t, label);
      if (row?.shown) return row;
      await t.driver.move(editIn.x, editIn.y);
      return null;
    }, `Edit In row ${label}`, 60000);
    assert.ok(r.disabled, `${label} is disabled for a lone TIFF`);
    assert.equal(r.title, why, `${label} refusal reason`);
  }
  await closeMenu(t);

  // ---- B. Helicon Focus chooser through a custom Focus Stacker (6d66db49,
  // ---- 2d73e528, 14bc1e89) ------------------------------------------------
  await selectOnly(t, frameA);
  await selectAlso(t, frameB);
  editIn = await openMenu(t, frameA);
  let state = await clickProgram(t, editIn, "Helicon Focus…");
  assert.equal(state.title, "Stack in Helicon Focus");
  assert.equal(state.lead, "How should Helicon Focus get these 2 frames?");
  assert.equal(state.verb, "Stack");
  assert.deepEqual(state.modes.map(m => m.value), ["raw", "tiff", "auto-dng"]);
  assert.deepEqual(state.modes.map(m => m.label), ["RAWs", "16-bit TIFFs", "Auto DNG"]);
  assert.ok(state.modes.every(m => !m.disabled), "all three Helicon modes run on two distinct RAWs");
  assert.equal(checkedOf(state), "raw", "the first eligible mode is selected");
  await until(async () => (await chooserState(t)).focus === "raw", "focus starts on the selected mode");
  assert.equal(modeOf(state, "raw").description,
    "Sends the RAW files as they are, without your Immage edits. Save the stack beside the first frame.");
  assert.equal(modeOf(state, "tiff").description,
    "Renders each frame with its Immage edits as a 16-bit TIFF beside each photo. Save the composite beside the first frame.");
  assert.equal(modeOf(state, "auto-dng").description,
    `Stacks the RAW files in the background with Helicon Focus’s current settings and saves ${aStem}-stacked.dng beside the first frame.`);
  assert.deepEqual(state.chips.slice(0, 2).map(c => c.label), ["2 photos", "2 RAW"]);
  assert.deepEqual(state.banners, []);
  t.measure({ name: "helicon-chips", chips: state.chips });
  await t.evidence("helicon-chooser");
  // keyboard: arrows cycle the enabled modes, Home/End jump
  await t.driver.keys(KEY.down);
  assert.equal(checkedOf(await chooserState(t)), "tiff");
  await t.driver.keys(KEY.down);
  assert.equal(checkedOf(await chooserState(t)), "auto-dng");
  await t.driver.keys(KEY.home);
  assert.equal(checkedOf(await chooserState(t)), "raw");
  await t.driver.keys(KEY.end);
  assert.equal(checkedOf(await chooserState(t)), "auto-dng");
  await closeChooser(t);

  // a mixed RAW+TIFF bracket: only the rendered mode runs (6d66db49)
  await selectOnly(t, frameA);
  await selectAlso(t, frameD);
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Helicon Focus…");
  assert.equal(modeOf(state, "tiff").disabled, false, "16-bit TIFFs accepts a mixed bracket");
  for (const value of ["raw", "auto-dng"]) {
    const m = modeOf(state, value);
    assert.ok(m.disabled, `${value} is disabled for a mixed bracket`);
    assert.equal(m.reason, `Not available: 1 of 2 selected files isn’t a RAW file (${frameD}).`);
  }
  assert.equal(checkedOf(state), "tiff");
  await closeChooser(t);

  // Background Auto DNG off: the mode is absent, not disabled (custom stacker)
  await selectOnly(t, frameA);
  await selectAlso(t, frameB);
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Helicon Focus (no Auto DNG)…");
  assert.equal(state.title, "Stack in Helicon Focus (no Auto DNG)");
  assert.deepEqual(state.modes.map(m => m.value), ["raw", "tiff"],
    "no Auto DNG row when Background Auto DNG is off for a custom stacker");
  await closeChooser(t);

  // destination refusal: a read-only first folder disables every mode; the
  // Auto DNG row hides its inline reason and points at the banners instead
  // (2d73e528 hideReason)
  await t.fixturesWritable(false);
  try {
    editIn = await openMenu(t, frameA);
    state = await clickProgram(t, editIn, "Helicon Focus…");
    assert.ok(state.modes.every(m => m.disabled), "no Helicon mode runs in a read-only folder");
    assert.ok(modeOf(state, "raw").reason.includes(`the result is saved beside ${frameA}, and its folder is read-only (`),
      `raw reason names the folder (${modeOf(state, "raw").reason})`);
    assert.ok(modeOf(state, "tiff").reason.includes("read-only"), "tiff reason names the folder");
    const auto = modeOf(state, "auto-dng");
    assert.equal(auto.reason, null, "Auto DNG hides its inline reason");
    assert.ok(auto.describedBy.includes("edit-in-banners"), "Auto DNG is described by the banners");
    assert.equal(state.verbDisabled, true, "Stack is disabled");
    const block = state.banners.find(b => b.kind === "block");
    assert.equal(block?.bolds[0], "Nothing can run on this read-only volume.");
    assert.ok(block.text.includes("can’t save the result beside the first photo on"), "block banner explains");
    for (const c of state.chips.filter(c => !["2 photos", "2 RAW"].includes(c.label)))
      assert.ok(c.label.startsWith("read-only: "), `volume chip marked read-only (${c.label})`);
    t.measure({ name: "helicon-read-only", chips: state.chips, banners: state.banners });
    await t.evidence("helicon-read-only");
    await closeChooser(t);
  } finally {
    await t.fixturesWritable(true);
  }

  // recheck on confirm: the folder turns read-only while the chooser is open
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Helicon Focus…");
  assert.equal(checkedOf(state), "raw");
  const logBefore = await launchLog(t, "test-helicon");
  await t.fixturesWritable(false);
  try {
    await textButton(t, `${dialog} .modal-foot`, "Stack");
    state = await untilRefusal(t, "the chooser reopens with a refusal");
    const refusal = state.banners.find(b => b.kind === "refusal");
    assert.equal(refusal.role, "alert");
    assert.equal(refusal.bolds[0], "Changed since you opened this.");
    assert.ok(refusal.text.includes(`The folder for ${frameA} is now read-only`), refusal.text);
    assert.ok(refusal.text.includes("Nothing was started"), refusal.text);
    assert.equal(state.verbDisabled, true, "nothing can start now");
    assert.equal(await launchLog(t, "test-helicon"), logBefore, "no handoff was launched");
    await t.evidence("helicon-recheck-refusal");
    await closeChooser(t);
  } finally {
    await t.fixturesWritable(true);
  }

  // a real RAW handoff through the launch recorder (custom stacker, Linux)
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Helicon Focus…");
  assert.equal(checkedOf(state), "raw");
  await textButton(t, `${dialog} .modal-foot`, "Stack");
  await until(() => t.driver.observe(s => !document.querySelector(s), dialog), "the chooser closes on handoff", 60000);
  await until(async () => (await launchLog(t, "test-helicon")).trim().split("\n").filter(Boolean).length >= 2,
    "the recorder logged both RAW paths", 60000);
  const heliconLog = (await launchLog(t, "test-helicon")).trim().split("\n").filter(Boolean);
  assert.deepEqual(new Set(heliconLog.slice(-2)), new Set([join(t.fixtureDir, frameA), join(t.fixtureDir, frameB)]),
    "the custom stacker received both original RAW paths");

  // Auto DNG launch failure: the recorder exits without saving a DNG, so the
  // chooser reopens with the refusal and moves to a runnable mode
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Helicon Focus…");
  await pickMode(t, "auto-dng");
  await textButton(t, `${dialog} .modal-foot`, "Stack");
  state = await untilRefusal(t, "the Auto DNG refusal reopens the chooser");
  const dngRefusal = state.banners.find(b => b.kind === "refusal");
  assert.equal(dngRefusal.bolds[0], "Changed since you opened this.");
  assert.ok(dngRefusal.text.includes("Helicon Focus didn’t save a DNG"), dngRefusal.text);
  assert.ok(dngRefusal.text.includes("Background Auto DNG"), dngRefusal.text);
  assert.equal(checkedOf(state), "raw", "the safe mode is selected after the refusal");
  const dngLog = (await launchLog(t, "test-helicon")).trim().split("\n").filter(Boolean);
  assert.ok(dngLog.includes("-silent"), "Auto DNG ran the recorder with -silent");
  assert.ok(dngLog.some(l => l.startsWith("-save:")), "Auto DNG passed a -save: output path");
  await t.evidence("helicon-auto-dng-refusal");
  await closeChooser(t);

  // ---- C. Macro Studio (1de4a5c6) ------------------------------------------
  await selectOnly(t, frameA);
  await selectAlso(t, frameB);
  editIn = await openMenu(t, frameA);
  // Option (Alt) opens the chooser even though the saved default can run
  state = await clickProgram(t, editIn, "Macro Studio", { alt: true });
  assert.equal(state.title, "Stack in Macro Studio");
  assert.equal(state.lead, "How should Macro Studio get these 2 frames?");
  assert.equal(state.verb, "Stack");
  assert.deepEqual(state.modes.map(m => m.value), ["raw", "tiff"], "Macro Studio offers Raws and 16-bit TIFFs, never Auto DNG");
  assert.equal(modeOf(state, "raw").label, "Raws");
  assert.equal(modeOf(state, "raw").tag, "Preferences default");
  assert.equal(modeOf(state, "raw").description,
    `Sends the RAW files as they are, with nothing clipped. The stack comes back as ${aStem}-stacked.dng beside the first frame. Your Immage edits don’t go with them.`);
  assert.equal(modeOf(state, "tiff").label, "16-bit TIFFs");
  assert.equal(modeOf(state, "tiff").description,
    "Writes each frame with its edit as a -Edit TIFF beside each photo, then stacks those. Very saturated colors can clip. Takes photos that aren’t RAWs.");
  assert.equal(checkedOf(state), "raw", "the saved default is selected");
  const option = state.banners.find(b => b.kind === "info");
  assert.equal(option?.text, "Opened with ⌥ Option. Your default, RAWs, is selected.");
  await t.evidence("macro-chooser");

  // launch failure: the seeded application exists but cannot be executed, so
  // the spawn fails and the chooser reopens with the refusal
  const fixturesBefore = (await t.fixtureFiles()).sort();
  await textButton(t, `${dialog} .modal-foot`, "Stack");
  state = await untilRefusal(t, "the Macro Studio launch refusal reopens the chooser");
  const macroRefusal = state.banners.find(b => b.kind === "refusal");
  assert.equal(macroRefusal.role, "alert");
  assert.equal(macroRefusal.bolds[0], "Changed since you opened this.");
  assert.ok(macroRefusal.text.includes("could not start Macro Studio"), macroRefusal.text);
  assert.equal(checkedOf(state), "tiff", "another runnable mode is selected after the failure");
  assert.equal(state.verbDisabled, false, "the fallback mode can still start");
  assert.deepEqual((await t.fixtureFiles()).sort(), fixturesBefore,
    "a failed RAW handoff writes nothing beside the photos");
  await t.evidence("macro-launch-refusal");
  await closeChooser(t);

  // a mixed bracket: the saved RAW default cannot run, the chooser says why;
  // the row itself switches to the asking form (214a1475)
  await selectOnly(t, frameA);
  await selectAlso(t, frameD);
  editIn = await openMenu(t, frameA);
  const mixedRow = await programRow(t, editIn, "Macro Studio…");
  assert.equal(mixedRow.hint, "asks", "the row asks when its saved default cannot run");
  await t.driver.point(mixedRow.x, mixedRow.y);
  await until(() => t.driver.observe(s => !!document.querySelector(s), dialog), "Macro Studio chooser opened", 60000);
  state = await chooserState(t);
  assert.ok(modeOf(state, "raw").disabled, "Raws is disabled for a mixed bracket");
  assert.equal(modeOf(state, "raw").reason, `Not available: 1 of 2 selected files isn’t a RAW file (${frameD}).`);
  assert.equal(modeOf(state, "tiff").disabled, false, "16-bit TIFFs takes photos that aren’t RAWs");
  assert.equal(checkedOf(state), "tiff");
  const unavailable = state.banners.find(b => b.bolds[0]?.startsWith("Your default,"));
  assert.equal(unavailable?.bolds[0], "Your default, RAWs, can’t run on this selection.");
  assert.ok(unavailable.text.includes("Nothing has started. Choose another option"), unavailable.text);
  await closeChooser(t);

  // recheck on confirm: the destination turns read-only before Stack
  await selectOnly(t, frameA);
  await selectAlso(t, frameB);
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Macro Studio", { alt: true });
  assert.equal(checkedOf(state), "raw");
  await t.fixturesWritable(false);
  try {
    await textButton(t, `${dialog} .modal-foot`, "Stack");
    state = await untilRefusal(t, "the Macro Studio recheck refusal");
    const refusal = state.banners.find(b => b.kind === "refusal");
    assert.equal(refusal.bolds[0], "Changed since you opened this.");
    assert.ok(refusal.text.includes("read-only"), refusal.text);
    assert.ok(refusal.text.includes("Nothing was started"), refusal.text);
    assert.equal(state.verbDisabled, true, "no Macro Studio mode can start");
    const block = state.banners.find(b => b.kind === "block");
    assert.equal(block?.bolds[0], "No option can run for this selection.");
    await closeChooser(t);
  } finally {
    await t.fixturesWritable(true);
  }

  // ---- D. DxO PureRAW (7fd369d6) -------------------------------------------
  await selectOnly(t, frameA);
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "DxO PureRAW…");
  assert.equal(state.title, "Process in DxO PureRAW");
  assert.equal(state.verb, "Process");
  assert.equal(state.lead, `How do you want to open ${frameA}?`);
  assert.deepEqual(state.modes.map(m => m.value), ["original", "rawcopy"]);
  assert.equal(modeOf(state, "original").label, "Process Original RAW");
  assert.equal(modeOf(state, "original").description,
    `PureRAW reads ${frameA} and saves a DNG in a DxO folder beside it. The RAW is never changed.`);
  assert.equal(modeOf(state, "rawcopy").label, "Process a RAW Copy");
  assert.equal(modeOf(state, "rawcopy").description,
    `Duplicates ${frameA} as ${copyOf(frameA)} beside the original, then sends the copy. The returned DNG is named after the copy.`);
  assert.equal(checkedOf(state), "original");
  assert.deepEqual(state.banners, []);
  await t.driver.keys(KEY.down);
  assert.equal(checkedOf(await chooserState(t)), "rawcopy", "arrows move between the two PureRAW actions");
  await t.driver.keys(KEY.up);
  assert.equal(checkedOf(await chooserState(t)), "original");
  await closeChooser(t);

  // results preflight: a read-only DxO results folder disables both actions
  const dxo = join(t.fixtureDir, "DxO");
  await mkdir(dxo);
  await chmod(dxo, 0o555);
  try {
    editIn = await openMenu(t, frameA);
    state = await clickProgram(t, editIn, "DxO PureRAW…");
    assert.ok(state.modes.every(m => m.disabled), "no PureRAW action runs into a read-only results folder");
    for (const m of state.modes)
      assert.equal(m.reason, "Not available: the results folder isn’t writable.");
    assert.equal(state.verbDisabled, true, "Process is disabled");
    const block = state.banners.find(b => b.kind === "block");
    assert.equal(block?.bolds[0], "No option can run for this selection.");
    assert.ok(block.text.includes("Each option says why below"), block.text);
    await t.evidence("pureraw-results-refusal");
    await closeChooser(t);
  } finally {
    await chmod(dxo, 0o755);
    await rmdir(dxo);
  }

  // Process Original RAW: a real handoff through the recorder, then Stop waiting
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "DxO PureRAW…");
  assert.equal(checkedOf(state), "original");
  await textButton(t, `${dialog} .modal-foot`, "Process");
  await until(() => t.driver.observe(s => !document.querySelector(s), dialog), "the PureRAW chooser closes", 60000);
  await until(async () => (await launchLog(t, "test-pureraw")).includes(join(t.fixtureDir, frameA)),
    "the recorder logged the original RAW", 60000);
  await stopWaiting(t, "DxO PureRAW", "pureraw-waiting");

  // Process a RAW Copy on a different RAW (a cancelled handoff reserves its
  // filenames for three hours, so the copy test uses frame-b): the byte copy
  // appears beside the original and is what the recorder receives
  await selectOnly(t, frameB);
  editIn = await openMenu(t, frameB);
  state = await clickProgram(t, editIn, "DxO PureRAW…");
  await pickMode(t, "rawcopy");
  assert.ok(modeOf(state, "rawcopy").description.includes(copyOf(frameB)), "the copy name is offered");
  await textButton(t, `${dialog} .modal-foot`, "Process");
  const copyName = copyOf(frameB);
  await until(async () => (await t.fixtureFiles()).includes(copyName), "the RAW copy appears beside its original", 60000);
  assert.deepEqual(await readFile(join(t.fixtureDir, copyName)), await readFile(join(t.fixtureDir, frameB)),
    "the copy is byte-identical to its original");
  await until(async () => (await launchLog(t, "test-pureraw")).includes(join(t.fixtureDir, copyName)),
    "the recorder received the copy, not the original", 60000);
  await stopWaiting(t, "DxO PureRAW");

  // ---- E. custom RAW preprocessor (f9f18b38) --------------------------------
  await selectOnly(t, frameC);
  editIn = await openMenu(t, frameC);
  state = await clickProgram(t, editIn, "RAW Preprocessor…");
  assert.equal(state.title, "Process in RAW Preprocessor");
  assert.equal(state.verb, "Process");
  assert.deepEqual(state.modes.map(m => m.value), ["original", "rawcopy"]);
  assert.equal(modeOf(state, "original").description,
    `RAW Preprocessor reads ${frameC} and saves a DNG beside each RAW or in its DxO subfolder. The RAW is never changed.`);
  assert.equal(modeOf(state, "rawcopy").description,
    `Duplicates the RAW beside the original as ${copyOf(frameC)}, then sends the copy. The returned DNG is named after the copy.`);
  assert.equal(checkedOf(state), "original");
  await textButton(t, `${dialog} .modal-foot`, "Process");
  await until(() => t.driver.observe(s => !document.querySelector(s), dialog), "the preprocessor chooser closes", 60000);
  await until(async () => (await launchLog(t, "test-rawproc")).includes(join(t.fixtureDir, frameC)),
    "the recorder logged the preprocessor handoff", 60000);
  await stopWaiting(t, "RAW Preprocessor");

  // ---- F. PhotoCraft layers and the custom Raster/Generic choosers
  // ---- (91f90056, 0210805d, 02ec5673) ---------------------------------------
  await selectOnly(t, frameA);
  await selectAlso(t, frameB);
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "PhotoCraft…");
  assert.equal(state.title, "Edit in PhotoCraft");
  assert.equal(state.lead, "How do you want to send these 2 photos?");
  assert.equal(state.verb, "Edit");
  assert.deepEqual(state.modes.map(m => m.value), ["copy-with-adjustments", "copy", "original"]);
  const layers = modeOf(state, "copy-with-adjustments");
  assert.equal(layers.label, "Open as Layers with Immage Adjustments");
  assert.equal(layers.description,
    `Renders 2 photos with your Immage edits into one 16-bit ProPhoto RGB document (TIFF, or PSB over 2 GiB) saved beside ${frameA}.`);
  assert.equal(layers.disabled, false);
  assert.equal(checkedOf(state), "copy-with-adjustments");
  for (const value of ["copy", "original"]) {
    const m = modeOf(state, value);
    assert.ok(m.disabled, `${value} is disabled for several photos`);
    assert.equal(m.reason, "Not available for several photos: PhotoCraft stacks them as layers in one new document.");
  }
  for (const name of [frameA, frameB])
    assert.ok(state.chips.some(c => c.label === name), `the chips name ${name}`);
  await t.evidence("photocraft-layers");
  await closeChooser(t);

  // the same selection through a custom Raster editor set to layers
  editIn = await openMenu(t, frameA);
  state = await clickProgram(t, editIn, "Layer Editor…");
  assert.equal(state.title, "Edit in Layer Editor");
  assert.deepEqual(state.modes.map(m => m.value), ["copy-with-adjustments", "copy"],
    "a Raster editor without save-back offers no Edit Original");
  assert.equal(modeOf(state, "copy-with-adjustments").label, "Open as Layers with Immage Adjustments");
  assert.equal(modeOf(state, "copy-with-adjustments").description,
    `Renders 2 photos with your Immage edits as layers in one 16-bit TIFF document beside ${frameA}.`);
  assert.equal(modeOf(state, "copy").reason,
    "Not available for several photos: Layer Editor stacks them as layers in one new document.");
  await closeChooser(t);

  // a Generic editor with Sends = Original file offers only Edit a Copy
  await selectOnly(t, frameD);
  editIn = await openMenu(t, frameD);
  state = await clickProgram(t, editIn, "Generic Editor…");
  assert.equal(state.title, "Edit in Generic Editor");
  assert.equal(state.lead, `How do you want to open ${frameD}?`);
  assert.deepEqual(state.modes.map(m => m.value), ["copy"]);
  assert.equal(modeOf(state, "copy").label, "Edit a Copy");
  assert.equal(modeOf(state, "copy").description,
    `Saves ${dStem}-Edit.tif beside this photo with its layers and metadata. It starts without your Immage edits.`);
  assert.equal(modeOf(state, "copy").disabled, false);
  assert.equal(checkedOf(state), "copy");
  await closeChooser(t);

  // ---- G. large-render confirmation (91f90056), guarded on a central fixture
  if (!huge) {
    t.measure({ name: "large-render-confirmation", status: "blocked",
      reason: "needs a central huge-dimension fixture (huge.tif) that the library lists with " +
        "layer+canvas bytes over 2 GiB (~268 MP); the PSB estimate reads the photo's dimensions, " +
        "not its file size, so a sparse file alone does not trigger it" });
  } else {
    await selectOnly(t, huge);
    editIn = await openMenu(t, huge);
    state = await clickProgram(t, editIn, "PhotoCraft…");
    const rendered = modeOf(state, "copy-with-adjustments");
    assert.equal(rendered.tag, ".psb", "the rendered action is tagged .psb over the 2 GiB estimate");
    assert.ok(state.banners.some(b => b.text.includes("2 GiB")), "a banner states the 2 GiB limit");
    assert.ok(state.banners.some(b => b.text.includes(".psb")), "a banner explains the .psb handoff");
    await t.evidence("photocraft-psb");
    await closeChooser(t);
  }
}
