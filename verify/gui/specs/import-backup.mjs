// SPDX-License-Identifier: GPL-3.0-or-later
// Import > Destination > "Also copy to a backup folder" (commit 890def7d;
// immporter OptionsPanel.tsx, Immage ImportView.tsx labels). App-only coverage:
// the backup toggle, its hint, the backup folder select that appears when
// enabled (placeholder, granted destinations excluding the main destination,
// the Browse… entry), and the browse button.
//
// The canImport disabled-state isolation (Import enabled with a valid
// destination+source+selection, then disabled only when backup is enabled
// without a backupRoot) is NOT asserted here: in a fresh isolated profile
// Import is already disabled for missing source/destination/selection, so the
// observed disabled state does not isolate the backupRoot term of canImport
// (OptionsPanel.tsx: `!!settings.destRoot && (!settings.backupEnabled ||
// !!settings.backupRoot) && selected.size > 0 && ...`). Isolating it would
// need the runner to seed the immporter's own catalog (SQLite, via
// state.catalog.set_setting("ui", ...) and grant_dest in
// immporter/src-tauri/plugin/src/lib.rs) with a granted destination, a source
// folder and a selection before launch — no existing seed pattern covers the
// immporter's store. Left to headless/manual coverage; the canImport expression
// is pure frontend logic suitable for a component test.
//
// Blocked/manual (app-only WebDriver boundary, verify/gui/AGENTS.md):
// - Choosing a backup folder: the select's "Browse…" entry and the browse
//   button open a native folder chooser (api.pickDestination), which is a
//   native dialog outside the webview. Not driven; manual check.
// - Running an import with a backup folder: copies files to a second folder
//   outside the run's fixture directory, crossing the app-only boundary.
//   The verified copy (fsync, re-read, hash check, no-clobber rename), the
//   per-file failure reporting and the summary's backup counts are covered by
//   the immporter's own Rust tests (patches/immporter-workflow.patch:
//   backup_copy_is_written_and_verified, corrupt_backup_is_rejected_and_cleaned,
//   backup_failure_leaves_main_import_intact). Not driven here; manual check.
// - The backup folder validation (must not equal, sit inside or contain the
//   destination, nor be on the source card) is enforced by check_backup_root
//   in the immporter plugin; exercising it needs a chosen destination and
//   backup folder, which needs the native chooser. Manual check.
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';

const importView = '.import-view';
const immporter = `${importView} .immporter`;
// The OptionsPanel is the immporter's rightmost column. It is the only aside
// containing a button[role="switch"] (the Toggle component); VolumeList uses
// plain checkbox inputs (Check), and ImportProgressDialog/VideoThumbs render
// no aside (Overlay is a fixed div; VideoThumbs returns null). Using :has
// instead of :last-of-type is robust against future columns added after the
// OptionsPanel in the Shell's flex row.
const options = `${immporter} aside:has(button[role="switch"])`;
// the Destination section is the first section in the options scroll area
const destination = `${options} section:first-of-type`;
const has = (t, selector) => t.driver.observe(sel => !!document.querySelector(sel), selector);

// the backup toggle: the first switch button inside the Destination section
// (the destination folder select and its browse button come before it; the
// Duplicates section's switches are in a later section)
const backupToggle = `${destination} button[role="switch"]`;
// the backup folder select, shown only while the backup is enabled; its
// aria-label is the same translated label as the toggle (ImportView.tsx)
const backupSelect = `${destination} select[aria-label]`;

export async function importBackup(t) {
  // open the Import view from the rail; the immporter lazy-loads on first use
  await click(t, 'button[data-tour="import"]');
  await until(() => has(t, immporter), 'the import view loaded', 30000);
  await until(() => has(t, options), 'the importer options panel');
  await until(() => has(t, destination), 'the Destination section');

  // the backup toggle exists with its label and hint (890def7d adds the label
  // keys; ImportView.tsx passes them through t())
  await reveal(t, backupToggle);
  const label = await t.driver.observe(sel => {
    const button = document.querySelector(sel);
    const wrapper = button?.closest('label');
    const spans = wrapper?.querySelectorAll(':scope > span > span');
    return {
      checked: button?.getAttribute('aria-checked'),
      label: spans?.[0]?.textContent ?? null,
      hint: spans?.[1]?.textContent ?? null,
    };
  }, backupToggle);
  assert.equal(label.checked, 'false', 'the backup toggle starts off');
  assert(label.label && label.label.length > 0, `the backup toggle has a label: ${label.label}`);
  assert(label.hint && label.hint.length > 0, 'the backup toggle has a hint');
  t.measure({ name: 'backup-toggle', ...label });

  // the backup folder select is not shown while the toggle is off
  assert(!await has(t, backupSelect), 'no backup folder select while the toggle is off');

  // record the Import button state for the report; in a fresh isolated profile
  // it is disabled for missing source/destination/selection, which does not
  // isolate the backupRoot term of canImport (see header comment)
  const importButton = await t.driver.observe(sel => {
    const buttons = [...document.querySelectorAll(sel)];
    const button = buttons.find(b => /^import$/i.test((b.textContent ?? '').trim()));
    return button ? { disabled: button.disabled, text: button.textContent?.trim() } : null;
  }, `${options} button`);
  t.measure({ name: 'import-button-fresh-profile', ...importButton,
    note: 'disabled for missing source/destination in a fresh profile; canImport backupRoot isolation not asserted (see spec header)' });

  // turn the backup on: the backup folder select appears
  await click(t, backupToggle);
  await until(async () => (await t.driver.observe(sel => document.querySelector(sel)?.getAttribute('aria-checked'), backupToggle)) === 'true',
    'the backup toggle on');
  await until(() => has(t, backupSelect), 'the backup folder select appears');

  // the select offers the placeholder and the Browse… entry; in a fresh
  // isolated profile no destination has been granted, so no folder options
  const selectInfo = await t.driver.observe(sel => {
    const select = document.querySelector(sel);
    if (!select) return null;
    return {
      value: select.value,
      options: [...select.options].map(o => ({ value: o.value, label: o.label, disabled: o.disabled })),
    };
  }, backupSelect);
  assert(selectInfo, 'the backup folder select is readable');
  assert(selectInfo.options.length >= 2, `the backup select lists a placeholder and Browse…: ${JSON.stringify(selectInfo.options)}`);
  const values = selectInfo.options.map(o => o.value);
  assert(values.includes('__browse'), 'the backup select offers Browse… (native chooser: not driven)');
  assert(values.includes(''), 'the backup select offers a choose-a-folder placeholder');
  // any granted destination options exclude the main destination (OptionsPanel
  // filters d !== settings.destRoot); in a fresh profile there are none
  const folderOptions = selectInfo.options.filter(o => o.value !== '' && o.value !== '__browse');
  t.measure({ name: 'backup-select', ...selectInfo, folderOptions: folderOptions.length });

  // the browse button (FolderInput icon) sits beside the select; clicking it
  // opens a native folder chooser, outside the app-only boundary: not driven
  const browseButton = await t.driver.observe(sel => {
    const select = document.querySelector(sel);
    const row = select?.parentElement;
    const button = row?.querySelector('button');
    return button ? { title: button.title, exists: true } : { exists: false };
  }, backupSelect);
  assert(browseButton.exists, 'the backup browse button exists beside the select');
  t.measure({ name: 'backup-browse-button', ...browseButton });

  // record the Import button state with backup on but no folder chosen; still
  // not asserted as isolating backupRoot (fresh profile: already disabled)
  const importWithBackup = await t.driver.observe(sel => {
    const buttons = [...document.querySelectorAll(sel)];
    const button = buttons.find(b => /^import$/i.test((b.textContent ?? '').trim()));
    return button ? button.disabled : null;
  }, `${options} button`);
  t.measure({ name: 'import-button-backup-no-folder', disabled: importWithBackup,
    note: 'not asserted: fresh profile already disables Import for missing source/destination' });

  // turn the backup off again: the select disappears
  await click(t, backupToggle);
  await until(async () => (await t.driver.observe(sel => document.querySelector(sel)?.getAttribute('aria-checked'), backupToggle)) === 'false',
    'the backup toggle off');
  await until(async () => !await has(t, backupSelect), 'the backup folder select disappears');

  await t.evidence('import-backup-toggle');

  // close the Import view, leaving the editor as the case found it
  await click(t, `${importView} .import-head button.tool`);
  await until(async () => !await has(t, importView), 'the import view closed');
}
