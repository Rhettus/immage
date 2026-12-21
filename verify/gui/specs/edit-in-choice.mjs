// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { chmod, readFile, readdir, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { click, reveal } from "../support/controls.mjs";
import { Blocked, choose, textButton } from "../support/scenario.mjs";
import { until } from "../support/webdriver.mjs";

const dialog = ".edit-in-dialog";
const thumb = (name) => `.thumb[data-imgid][title=${JSON.stringify(name)}]`;
const exists = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const launchLog = (t) => readFile(join(t.fixtureDir, "test-editor.launches"), "utf8").catch(e => {
  if (e.code === "ENOENT") return "";
  throw e;
});

const ALT = "\uE00A";
const DOWN = "\uE015";
const ESC = "\uE00C";
const TAB = "\uE004";
const ENTER = "\uE007";

// Navigate the context menu to the PhotoCraft row and click it, optionally
// with a modifier held (Alt for the Option-override path). Returns without
// waiting for the chooser: a runnable saved default launches directly.
async function clickPhotoCraft(t, name, modifier = null) {
  const { x, y } = await reveal(t, thumb(name));
  await t.driver.rightClick(x, y);
  const menu = ".context-menu:not(.submenu)";
  const editIn = await reveal(t, `${menu} .has-sub > button`, "Edit In");
  await t.driver.move(editIn.x, editIn.y);
  // the row's name is "PhotoCraft…" when it opens the chooser and "PhotoCraft"
  // when a saved default launches directly; the row stays disabled
  // ("Preparing...") until its menu check ends
  const row = () => t.driver.observe(s => {
    const b = [...document.querySelectorAll(`${s} button`)].find(x =>
      x.querySelector(".name")?.textContent.replace(/\u2026$/, "") === "PhotoCraft");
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
  if (modifier) await t.driver.pointWithModifier(rx, ry, modifier);
  else await t.driver.point(rx, ry);
}

async function openChoice(t, name) {
  await clickPhotoCraft(t, name);
  await until(() => exists(t, dialog), "PhotoCraft choice dialog");
}

const checked = (t) => t.driver.observe(s => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value, dialog);

// the inline refusal reason rendered inside a disabled option
const reasonText = (t, value) => t.driver.observe((s, v) =>
  document.querySelector(`${s} [data-value="${v}"] .edit-in-reason`)?.textContent ?? null, dialog, value);

// every chip with its warning state
const chips = (t) => t.driver.observe(s =>
  [...document.querySelectorAll(`${s} .edit-in-chip`)].map(c => ({
    label: c.textContent.replace(/\s+/g, " ").trim(),
    warning: c.classList.contains("warning"),
  })), dialog);

// every banner with its kind, role and text
const banners = (t) => t.driver.observe(s =>
  [...document.querySelectorAll(`${s} #edit-in-banners .edit-in-warning`)].map(b => ({
    kind: [...b.classList].find(c => c !== "edit-in-warning") ?? null,
    role: b.getAttribute("role"),
    text: b.textContent.replace(/\s+/g, " ").trim(),
  })), dialog);

// Set the PhotoCraft default action through Preferences › Plugins, then close.
// An empty value restores "Ask every time".
async function setDefaultAction(t, value) {
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, ".prefs-tabs", "Plugins");
  const select = '[data-pref-card="photocraft"] select';
  await until(() => exists(t, select), "PhotoCraft default action select");
  await choose(t, select, value);
  await click(t, ".prefs-foot button");
  await until(() => t.driver.observe(() => !document.querySelector(".prefs")), "Preferences closed");
}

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
  await t.driver.keys(DOWN);
  assert.equal(await checked(t), "copy");
  assert.ok(await t.driver.observe(() => getComputedStyle(document.activeElement).outlineWidth === "2px"));
  await t.driver.keys(ESC);
  await until(async () => !await exists(t, dialog), "Escape closes the choice");
  await until(() => t.driver.observe(s => document.activeElement.matches(s), thumb(first)), "focus returns to source");
  assert.deepEqual(await outputs(), before);
  assert.equal(await launchLog(t), "");

  await openChoice(t, "read-only.TIFF");
  assert.equal(await checked(t), "copy-with-adjustments");
  assert.ok(await exists(t, `${dialog} [data-value="original"][aria-disabled="true"]`));
  await t.driver.keys(DOWN, DOWN);
  assert.equal(await checked(t), "copy-with-adjustments", "arrow skips disabled Original");
  await t.driver.keys(TAB, ENTER);
  await until(async () => !await exists(t, dialog), "Enter on Cancel dismisses");
  assert.equal(await launchLog(t), "");

  // === Inline refusal reasons (7cae2e1a, 3b18f64b) ===
  // The read-only TIFF states its reason inside the disabled option, not only
  // through the disabled state, and carries a warning chip.
  await openChoice(t, "read-only.TIFF");
  assert.equal(await reasonText(t, "original"), "Not available: the file is read-only.");
  assert.ok((await chips(t)).some(c => c.warning && /read-only/i.test(c.label)),
    "read-only warning chip is shown");
  await t.driver.keys(ESC);
  await until(async () => !await exists(t, dialog), "Escape closes the choice");

  // A TIFF with another version's sidecar refuses Edit Original inline with
  // the version count and a shared warning chip. The preflight reads the
  // folder fresh, so the sidecar only needs to exist when the chooser opens.
  const sidecar = join(t.fixtureDir, "layered_01.tif.xmp");
  await writeFile(sidecar, "<xmp/>");
  try {
    await openChoice(t, first);
    assert.equal(await reasonText(t, "original"), "1 other version uses this file.");
    assert.ok((await chips(t)).some(c => c.warning && /shared/i.test(c.label)),
      "shared warning chip is shown");
    assert.equal(await checked(t), "copy-with-adjustments", "default skips the disabled Original");
    await t.driver.keys(ESC);
    await until(async () => !await exists(t, dialog), "Escape closes the choice");
    assert.equal(await launchLog(t), "", "no handoff from the shared chooser");
  } finally {
    await unlink(sidecar).catch(() => {});
  }

  await openChoice(t, first);
  const old = new Date(2000, 0, 1);
  await utimes(join(t.fixtureDir, first), old, old);
  await t.driver.keys(DOWN, ENTER, ENTER);
  await until(async () => (await launchLog(t)).trim() === join(t.fixtureDir, copy), "one copy handoff");
  assert.deepEqual(await readFile(join(t.fixtureDir, copy)), await readFile(join(t.fixtureDir, first)));
  await until(() => t.driver.observe(() => [...document.querySelectorAll("button")].some(b => b.textContent.trim() === "Open")),
    "Open action is offered");
  assert.ok(await exists(t, `${thumb(first)}.active`), "Immage stays on source");

  // the document watch inserts the handoff result into the filmstrip beside its
  // source; wait for that insertion so the next right-click cannot straddle the
  // re-layout and land on a neighbouring thumb (edit-in-refresh waits the same way)
  await until(() => exists(t, thumb(copy)), "the handoff copy appears in the filmstrip");

  await openChoice(t, first);
  assert.equal(await checked(t), "copy-with-adjustments", "last choice is never remembered");
  await t.driver.keys(DOWN, DOWN, ENTER);
  await until(async () => (await launchLog(t)).trimEnd() === [copy, first].map(name => join(t.fixtureDir, name)).join("\n"),
    "Original opens the source exactly once");
  assert.ok(!(await outputs()).includes("layered-Edit-1.tif"));

  // === Saved defaults (3b18f64b) ===
  // The finally restores "Ask every time" even when an assertion fails, so a
  // failed case never leaves a saved default behind in the isolated profile.
  try {
    // A runnable saved default launches without opening the chooser.
    await setDefaultAction(t, "copy");
    const logBefore = await launchLog(t);
    await clickPhotoCraft(t, first);
    await until(async () => (await launchLog(t)).length > logBefore.length,
      "saved default launches the editor directly");
    assert.ok(!await exists(t, dialog), "no chooser with a runnable saved default");

    // A saved default that cannot run on this photo opens the chooser with an
    // explanation and focuses the first runnable option instead.
    await setDefaultAction(t, "original");
    const logBeforeBlocked = await launchLog(t);
    await openChoice(t, "read-only.TIFF");
    assert.ok((await banners(t)).some(b => /can’t run/.test(b.text)),
      "unrunnable saved default explains itself in a banner");
    assert.ok((await banners(t)).some(b => /read-only/i.test(b.text)),
      "the banner names the reason");
    assert.equal(await checked(t), "copy-with-adjustments",
      "the first runnable option is focused instead");
    assert.equal(await launchLog(t), logBeforeBlocked,
      "the blocked default never launched the editor");
    await t.driver.keys(ESC);
    await until(async () => !await exists(t, dialog), "Escape closes the choice");

    // Holding Option opens the chooser even with a runnable saved default, with
    // the default selected and an info banner saying so.
    await setDefaultAction(t, "copy");
    await clickPhotoCraft(t, first, ALT);
    await until(() => exists(t, dialog), "Option opens the chooser over a saved default");
    assert.equal(await checked(t), "copy", "the saved default is selected");
    assert.ok((await banners(t)).some(b => /Option/.test(b.text)),
      "an info banner explains the Option override");
    await t.driver.keys(ESC);
    await until(async () => !await exists(t, dialog), "Escape closes the choice");
  } finally {
    await setDefaultAction(t, "").catch(() => {});
  }

  // === Read-only destination and launch recheck (b8149690) ===
  // On a read-only folder both copy options are disabled inline, while Edit
  // Original stays available for a writable file.
  const dirMode = (await stat(t.fixtureDir)).mode;
  await chmod(t.fixtureDir, 0o555);
  try {
    await openChoice(t, first);
    assert.ok(await reasonText(t, "copy-with-adjustments"),
      "adjusted copy is disabled on a read-only folder");
    assert.ok(await reasonText(t, "copy"), "byte copy is disabled on a read-only folder");
    assert.match(await reasonText(t, "copy"), /folder is read-only/);
    assert.equal(await reasonText(t, "original"), null,
      "Edit Original stays available for a writable file");
    await t.driver.keys(ESC);
    await until(async () => !await exists(t, dialog), "Escape closes the choice");
  } finally {
    await chmod(t.fixtureDir, dirMode);
  }

  // The launch rechecks the destination: making the folder read-only after the
  // chooser opened refuses the handoff with an inline alert, and nothing runs.
  const logBeforeRecheck = await launchLog(t);
  await openChoice(t, first);
  await chmod(t.fixtureDir, 0o555);
  try {
    await t.driver.keys(DOWN, ENTER);
    await until(async () => (await banners(t)).some(b => b.role === "alert"),
      "a refusal alert after the launch recheck");
    const refusal = await banners(t);
    assert.ok(refusal.some(b => /read-only|Changed since/i.test(b.text)),
      "the refusal explains what changed");
    assert.equal(await launchLog(t), logBeforeRecheck,
      "the refused handoff never launched the editor");
  } finally {
    await chmod(t.fixtureDir, dirMode);
    if (await exists(t, dialog)) {
      await t.driver.keys(ESC);
      await until(async () => !await exists(t, dialog), "Escape closes the choice");
    }
  }

  // === Symlink and hardlink TIFF refusal (b7cd2ba5) ===
  // A TIFF opened through a symbolic link or sharing its inode through a hard
  // link cannot be edited in place: Edit Original is disabled inline with the
  // original-path reason. The runner must create these beside the fixture.
  // hardlink.tif shares its inode with a separate partner copy (not with
  // layered.tif): the app shows the original-path reason before the
  // shared-version count, so layered.tif must keep a single link for the
  // shared-version check above.
  for (const name of ["alias.tif", "hardlink.tif"]) {
    if (!(await outputs()).includes(name))
      throw new Blocked(`runner must create ${name} (symlink to layered.tif, hardlink with its own inode partner) beside the fixture for the aliased-TIFF refusal check`);
    await openChoice(t, name);
    assert.ok(await exists(t, `${dialog} [data-value="original"][aria-disabled="true"]`),
      `${name}: Edit Original is disabled`);
    assert.equal(await reasonText(t, "original"),
      "Edit Original requires a supported photo file at its original path.");
    assert.equal(await checked(t), "copy-with-adjustments",
      `${name}: the default skips the disabled Original`);
    await t.driver.keys(ESC);
    await until(async () => !await exists(t, dialog), "Escape closes the choice");
    assert.equal(await launchLog(t).then(log => log.includes(join(t.fixtureDir, name))), false,
      `${name}: the aliased original was never launched`);
  }
}
