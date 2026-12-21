// SPDX-License-Identifier: GPL-3.0-or-later
// Covers 2597e128 (refresh photos after external saves) and 59875f11 (group
// Edit In results beside their original).
//
// The external-save check opens the handoff copy in the editor, records its
// settled canvas pixels and metadata dimensions, then atomically replaces that
// same file with a visibly different TIFF built by ImageMagick. The plugin
// document watch (2597e128: watch_document) polls the result's folder, detects
// the changed stamp, emits plugin-files-changed, and the app reloads the open
// photo through refreshPluginFiles. The case asserts the canvas hash and the
// metadata dimensions both change — proof the existing result was refreshed,
// not merely that a new file arrived.
//
// Requires the same runner fixtures as edit-in-choice: layered.tif, the
// test-editor launcher and the PhotoCraft plugins.json entry. Also requires
// ImageMagick (magick) for the replacement TIFF.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { click, reveal } from "../support/controls.mjs";
import { Blocked } from "../support/scenario.mjs";
import { until } from "../support/webdriver.mjs";
import { settledPhoto } from "./smoke.mjs";

const run = promisify(execFile);

const dialog = ".edit-in-dialog";
const thumb = (name) => `.thumb[data-imgid][title=${JSON.stringify(name)}]`;
const exists = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const launchLog = (t) => readFile(join(t.fixtureDir, "test-editor.launches"), "utf8").catch(e => {
  if (e.code === "ENOENT") return "";
  throw e;
});

const DOWN = "\uE015";
const ENTER = "\uE007";

async function openChoice(t, name) {
  const { x, y } = await reveal(t, thumb(name));
  await t.driver.rightClick(x, y);
  const menu = ".context-menu:not(.submenu)";
  const editIn = await reveal(t, `${menu} .has-sub > button`, "Edit In");
  await t.driver.move(editIn.x, editIn.y);
  const row = () => t.driver.observe(s => {
    const b = [...document.querySelectorAll(`${s} button`)].find(x =>
      x.querySelector(".name")?.textContent.replace(/\u2026$/, "") === "PhotoCraft");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { disabled: b.disabled, shown: r.width > 0 && r.height > 0, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, `${menu} .submenu`);
  const { x: rx, y: ry } = await until(async () => {
    const r = await row();
    if (r && !r.disabled && r.shown) return r;
    if (!r?.shown) await t.driver.move(editIn.x, editIn.y);
    return null;
  }, "an enabled, visible PhotoCraft\u2026 row");
  await t.driver.point(rx, ry);
  await until(() => exists(t, dialog), "PhotoCraft choice dialog");
}

// the grid's photo order, as displayed
const gridOrder = (t) => t.driver.observe(() =>
  [...document.querySelectorAll(".filmstrip.grid .thumb[data-imgid]")].map(el => el.title));

// open the Metadata card if it is not already showing its grid
async function openMetadata(t) {
  if (!await exists(t, ".metadata .meta-grid")) await click(t, ".metadata .panel-title");
  await until(() => exists(t, ".metadata .meta-grid"), "Metadata card open");
}

// the "File Dimensions" row text from the Metadata card, e.g. "200 × 150"
const metaDimensions = (t) => t.driver.observe(() => {
  const grid = document.querySelector(".metadata .meta-grid");
  if (!grid) return null;
  for (const k of grid.querySelectorAll(".k")) {
    if (k.textContent.trim() !== "File Dimensions") continue;
    const v = k.nextElementSibling;
    return v?.classList.contains("v") ? v.textContent.trim() : null;
  }
  return null;
});

export async function editInRefresh(t) {
  const first = "layered.tif";
  const copy = "layered-Edit.tif";
  const marker = "refresh-marker.tif";

  // ImageMagick builds the visibly different replacement TIFF.
  try {
    await run("magick", ["-version"], { timeout: 10000 });
  } catch {
    throw new Blocked("edit-in-refresh needs ImageMagick (magick) to build the external-save replacement TIFF");
  }

  // === Copy handoff creates the result and starts the document watch (2597e128) ===
  await openChoice(t, first);
  await t.driver.keys(DOWN, ENTER, ENTER);
  await until(async () => (await launchLog(t)).trim() === join(t.fixtureDir, copy), "one copy handoff");
  assert.deepEqual(await readFile(join(t.fixtureDir, copy)), await readFile(join(t.fixtureDir, first)),
    "the handoff copy is byte-identical");

  // The post-handoff refresh shows the new file without user action.
  await until(() => exists(t, thumb(copy)), "the copy appears in the filmstrip after the handoff");

  // === Open the existing result and record its settled state ===
  // Clicking the filmstrip thumb in the editor view opens the photo.
  await click(t, thumb(copy));
  const baseline = await settledPhoto(t);
  await openMetadata(t);
  const baselineDims = await until(() => metaDimensions(t), "baseline file dimensions in Metadata");

  // === External save: atomically replace the SAME file with a different TIFF ===
  // A solid-colour 200×150 TIFF is visibly different from the 3×2 layered
  // source in both pixels and dimensions. The hidden temp name keeps the
  // watcher's directory scan from seeing it before the atomic rename; the
  // rename changes the inode, which the document watch's FileStamp includes.
  const temp = join(t.fixtureDir, ".immage-refresh-replacement.tif");
  await run("magick", ["-size", "200x150", "xc:#3366cc", "-strip", temp], { timeout: 30000 });
  await rename(temp, join(t.fixtureDir, copy));

  // === The document watch detects the change and the app refreshes the open photo ===
  // The watch polls every 2 s and needs two stable scans (~4-6 s) before it
  // emits plugin-files-changed; refreshPluginFiles then reloads the open photo.
  // Wait for a settled frame whose pixels differ from the baseline.
  const refreshed = await settledPhoto(t, p => p.hash !== baseline.hash);
  assert.notEqual(refreshed.hash, baseline.hash,
    "the open photo's rendered pixels changed after the external save");

  // The metadata dimensions follow the replacement file.
  const refreshedDims = await until(async () => {
    const d = await metaDimensions(t);
    return d && d !== baselineDims ? d : null;
  }, "metadata dimensions update after the external save", 30000);
  assert.match(refreshedDims, /200\s*×\s*150/,
    `metadata shows the replacement dimensions (was ${baselineDims}, now ${refreshedDims})`);

  // === Result grouping beside the original (59875f11) ===
  await t.driver.keys("g");
  await until(() => t.driver.observe(() => !!document.querySelector(".filmstrip.grid")), "grid view");
  await until(async () => (await gridOrder(t)).includes(copy), "the copy reaches the grid");
  const order = await gridOrder(t);
  const sourceAt = order.indexOf(first);
  const copyAt = order.indexOf(copy);
  assert.ok(sourceAt >= 0, "the original is in the grid");
  assert.ok(copyAt >= 0, "the Edit In result is in the grid");
  assert.equal(copyAt, sourceAt + 1,
    `the Edit In result sits immediately beside its original (order: ${order.join(", ")})`);

  // === Additional: a new file arriving also triggers the watch ===
  // Kept as a secondary check; the primary external-save assertion above
  // replaces the existing result and proves the open photo refreshes.
  await copyFile(join(t.fixtureDir, first), join(t.fixtureDir, marker));
  await until(() => exists(t, thumb(marker)),
    "an externally added photo appears after the document watch refreshes the folder", 20000);

  // The refresh keeps the grouping: the result still sits beside its original.
  const after = await gridOrder(t);
  const newSourceAt = after.indexOf(first);
  const newCopyAt = after.indexOf(copy);
  assert.ok(newSourceAt >= 0 && newCopyAt >= 0, "both photos survive the refresh");
  assert.equal(newCopyAt, newSourceAt + 1,
    `grouping survives the external-save refresh (order: ${after.join(", ")})`);
  assert.ok(after.includes(marker), "the externally added photo is listed");
}
