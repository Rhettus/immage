// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFile, readdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import { reveal } from "../support/controls.mjs";
import { until } from "../support/webdriver.mjs";

const dialog = ".edit-in-dialog";
const thumb = (name) => `.thumb[data-imgid][title=${JSON.stringify(name)}]`;
const exists = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const launchLog = (t) => readFile(join(t.fixtureDir, "test-editor.launches"), "utf8").catch(e => {
  if (e.code === "ENOENT") return "";
  throw e;
});

async function openChoice(t, name) {
  const { x, y } = await reveal(t, thumb(name));
  await t.driver.rightClick(x, y);
  const menu = ".context-menu:not(.submenu)";
  const editIn = await reveal(t, `${menu} .has-sub > button`, "Edit In");
  await t.driver.move(editIn.x, editIn.y);
  // the row's name is "PhotoCraft..." when it opens the chooser, and the row
  // stays disabled ("Preparing...") until its menu check ends
  const row = () => t.driver.observe(s => {
    const b = [...document.querySelectorAll(`${s} button`)].find(x => x.querySelector(".name")?.textContent === "PhotoCraft\u2026");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { disabled: b.disabled, shown: r.width > 0 && r.height > 0, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, `${menu} .submenu`);
  // the submenu shows while Edit In is hovered: hover it again until the row is there
  const { x: rx, y: ry } = await until(async () => {
    const r = await row();
    if (r && !r.disabled && r.shown) return r;
    if (!r?.shown) await t.driver.move(editIn.x, editIn.y);
    return null;
  }, "an enabled, visible PhotoCraft\u2026 row");
  await t.driver.point(rx, ry);
  await until(() => exists(t, dialog), "PhotoCraft choice dialog");
}

const checked = (t) => t.driver.observe(s => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value, dialog);

export async function editInChoice(t) {
  const first = "layered.tif";
  const copy = "layered-Edit.tif";
  const outputs = () => readdir(t.fixtureDir);
  await openChoice(t, first);
  assert.equal(await checked(t), "copy-with-adjustments");
  assert.equal(await t.driver.observe(() => document.activeElement?.dataset.value), "copy-with-adjustments");
  assert.ok(await t.driver.observe(s => {
    const group = document.querySelector(`${s} [role="radiogroup"]`);
    return document.getElementById(group.getAttribute("aria-labelledby"))?.textContent.includes("layered.tif");
  }, dialog));
  const before = await outputs();
  await t.driver.keys("\uE015");
  assert.equal(await checked(t), "copy");
  assert.ok(await t.driver.observe(() => getComputedStyle(document.activeElement).outlineWidth === "2px"));
  await t.driver.keys("\uE00C");
  await until(async () => !await exists(t, dialog), "Escape closes the choice");
  await until(() => t.driver.observe(s => document.activeElement.matches(s), thumb(first)), "focus returns to source");
  assert.deepEqual(await outputs(), before);
  assert.equal(await launchLog(t), "");

  await openChoice(t, "read-only.TIFF");
  assert.equal(await checked(t), "copy-with-adjustments");
  assert.ok(await exists(t, `${dialog} [data-value="original"][aria-disabled="true"]`));
  await t.driver.keys("\uE015", "\uE015");
  assert.equal(await checked(t), "copy-with-adjustments", "arrow skips disabled Original");
  await t.driver.keys("\uE004", "\uE007");
  await until(async () => !await exists(t, dialog), "Enter on Cancel dismisses");
  assert.equal(await launchLog(t), "");

  await openChoice(t, first);
  const old = new Date(2000, 0, 1);
  await utimes(join(t.fixtureDir, first), old, old);
  await t.driver.keys("\uE015", "\uE007", "\uE007");
  await until(async () => (await launchLog(t)).trim() === join(t.fixtureDir, copy), "one copy handoff");
  assert.deepEqual(await readFile(join(t.fixtureDir, copy)), await readFile(join(t.fixtureDir, first)));
  await until(() => t.driver.observe(() => [...document.querySelectorAll("button")].some(b => b.textContent.trim() === "Open")),
    "Open action is offered");
  assert.ok(await exists(t, `${thumb(first)}.active`), "Immage stays on source");

  await openChoice(t, first);
  assert.equal(await checked(t), "copy-with-adjustments", "last choice is never remembered");
  await t.driver.keys("\uE015", "\uE015", "\uE007");
  await until(async () => (await launchLog(t)).trimEnd() === [copy, first].map(name => join(t.fixtureDir, name)).join("\n"),
    "Original opens the source exactly once");
  assert.ok(!(await outputs()).includes("layered-Edit-1.tif"));
}
