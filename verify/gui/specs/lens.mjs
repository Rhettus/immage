// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, reveal, inspect, openTool } from '../support/controls.mjs';
import { Blocked, panel, expandSections, textButton, choose } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

// Lens Corrections > Enable Profile Corrections changes the picture on a raw
// whose camera is in the lens database. a camera missing from it (the Sony
// ZV-1 before the database was updated) leaves the picture unchanged, which
// fails here. run it on a ZV-1 raw: --fixture configured, with the raw as the
// config's fixture
export async function lensProfile(t) {
  if (!t.fixture.raw) throw new Blocked('Lens profile needs a raw fixture whose camera is in the lensfun database (a Sony ZV-1 raw)');
  // a case before may have left another tool open (the mask cases leave Masks)
  await openTool(t, 'adjust');
  const root = await panel(t, 'lens');
  await expandSections(t, root);
  const selector = `${root} [data-control-id="lens_profile"] input[type=checkbox]`;
  const initial = await reveal(t, selector), first = await settledPhoto(t);
  await t.evidence('lens-initial');
  const flip = async (want, previous, what) => {
    await click(t, selector);
    await until(async () => (await t.driver.observe(inspect, selector)).checked === want, `profile corrections ${want ? 'on' : 'off'}`);
    const after = await settledPhoto(t, p => p.hash !== previous.hash).catch(() => null);
    assert(after, `${what}: the picture did not change, so the camera has no lens profile in the database`);
    return after;
  };
  const second = await flip(!initial.checked, first, 'toggling Enable Profile Corrections');
  t.measure({ name: 'lens-profile', initial: initial.checked, hashes: [first.hash, second.hash] });
  await t.evidence('lens-toggled');
  // back to the starting state restores the starting picture
  const third = await flip(initial.checked, second, 'toggling it back');
  assert.equal(third.hash, first.hash, 'switching the profile back restores the first picture');
}

// Lens Corrections > Lens: the drop-down shows the lens matched from the
// file, its search box filters ("12-32" keeps the 12-32mm lenses), picking a
// very different lens changes the picture, and Auto restores it
export async function lensPick(t) {
  if (!t.fixture.raw) throw new Blocked('Lens pick needs a raw fixture whose camera is in the lensfun database');
  // a case before may have left another tool open (the mask cases leave Masks)
  await openTool(t, 'adjust');
  const root = await panel(t, 'lens');
  await expandSections(t, root);
  const toggle = `${root} [data-control-id="lens_profile"] input[type=checkbox]`;
  const button = `${root} .lens-button`, search = ".lens-menu input", options = ".lens-list button[role=option]";
  const names = () => t.driver.observe(s => [...document.querySelectorAll(s)].map(b => b.textContent.trim()), options);
  if (!(await reveal(t, toggle)).checked) {
    const before = await settledPhoto(t);
    await click(t, toggle);
    await settledPhoto(t, p => p.hash !== before.hash).catch(() => null);
  }
  const first = await settledPhoto(t);
  const label = async () => (await t.driver.observe(inspect, button)).text;
  // 120b8b69: the Correction method control is always shown, and an Auto lens
  // with no Lensfun profile for the camera reads "(no profile for this camera)".
  // The fixture's camera is in the database, so the message is only checked
  // for consistency (a raw whose lens Lensfun lists only for other mounts is
  // needed to see it)
  const method = await reveal(t, `${root} [data-control-id="lens_method"]`);
  assert(method.visible, 'the Correction method control is shown');
  const shownLabel = await label();
  const noProfile = /\(no profile for this camera\)$/.test(shownLabel);
  t.measure({ name: 'lens-method-shown', label: shownLabel, noProfile });
  assert(/^Auto/.test(shownLabel) && (noProfile || /^Auto(: .+)?$/.test(shownLabel)), `Auto label reads sensibly: "${shownLabel}"`);
  await t.evidence('lens-method-shown');
  assert(/^Auto/.test(await label()), `starts on Auto, shows "${await label()}"`);
  const open = async () => {
    await click(t, button);
    await until(() => t.driver.observe(s => !!document.querySelector(s), search), 'lens search opens');
  };
  const typeQuery = async text => {
    await t.driver.keys(...text.split(''));
    await until(async () => { const n = await names(); return n.length > 0 && n.every(x => x.toLowerCase().includes(text.toLowerCase())); }, `lenses matching ${text}`);
  };
  await open();
  // the lens list arrives after the menu opens (the engine's lenses reply)
  const all = await until(async () => { const n = await names(); return n.length > 5 && n; }, 'the lens list loads').catch(() => names());
  assert(/^Auto/.test(all[0]) && all.length > 5, `the list leads with Auto and holds the camera's lenses: ${all.length}`);
  await typeQuery('12-32');
  const filtered = await names();
  assert(filtered.every(n => n.includes('12-32')), `every match has 12-32: ${filtered}`);
  assert(filtered.some(n => /12-32mm/i.test(n)), `the 12-32mm lens is listed: ${filtered}`);
  await t.evidence('lens-search');
  // clear the query, then search for a fisheye
  await t.driver.keys(...Array(5).fill(''));
  await typeQuery('fish');
  const fish = (await names())[0];
  await textButton(t, ".lens-list", fish);
  await until(async () => (await label()) === fish, 'the chosen lens is shown');
  const second = await settledPhoto(t, p => p.hash !== first.hash).catch(() => null);
  assert(second, 'choosing a fisheye lens changes the picture');
  await t.evidence('lens-chosen');
  t.measure({ name: 'lens-pick', chosen: fish, hashes: [first.hash, second.hash] });
  await open();
  await textButton(t, ".lens-list", (await names())[0]);
  await until(async () => /^Auto/.test(await label()), 'Auto is shown again');
  const third = await settledPhoto(t, p => p.hash !== second.hash).catch(() => null);
  assert(third, 'Auto changes the picture back');
  assert.equal(third.hash, first.hash, 'Auto restores the first picture');
}

// Lens Corrections > Lens > Other mounts: a lens Lensfun lists only for other
// mounts (the Meike 35mm f/1.7 for Fujifilm X and Sony E) sits under an
// "Other mounts" heading on a Micro Four Thirds raw, choosing it changes the
// picture (it is corrected through a Generic camera of the same crop factor)
// and Auto restores it. run it with a Panasonic raw as the config's fixture
// (benchmarking/corpus/P1030105.RW2)
export async function lensOtherMount(t) {
  if (!t.fixture.raw) throw new Blocked('Lens other mount needs a Panasonic Micro Four Thirds raw fixture (P1030105.RW2)');
  await openTool(t, 'adjust');
  const root = await panel(t, 'lens');
  await expandSections(t, root);
  const toggle = `${root} [data-control-id="lens_profile"] input[type=checkbox]`;
  const button = `${root} .lens-button`, search = ".lens-menu input", options = ".lens-list button[role=option]";
  const LENS = 'Meike 35mm f/1.7';
  if (!(await reveal(t, toggle)).checked) {
    const before = await settledPhoto(t);
    await click(t, toggle);
    await settledPhoto(t, p => p.hash !== before.hash).catch(() => null);
  }
  const first = await settledPhoto(t);
  const label = async () => (await t.driver.observe(inspect, button)).text;
  await click(t, button);
  await until(() => t.driver.observe(s => !!document.querySelector(s), search), 'lens search opens');
  await t.driver.keys(...'Meike 35'.split(''));
  // the options after the Other mounts heading, in document order
  const afterHeading = () => t.driver.observe((o, h) => {
    const head = document.querySelector(h);
    if (!head) return null;
    return [...document.querySelectorAll(o)].filter(b => b.dataset.lensOther === '1'
      && (head.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)).map(b => b.textContent.trim());
  }, options, '[data-lens-other-heading]');
  const listed = await until(async () => { const a = await afterHeading(); return a && a.length && a; }, 'the Other mounts group lists the Meike lens').catch(() => null);
  if (!listed || !listed.includes(LENS)) throw new Blocked(`${LENS} is not listed under Other mounts: ${JSON.stringify(listed)} (a different lens database, or not a Micro Four Thirds raw)`);
  await t.evidence('lens-other-mounts');
  await textButton(t, ".lens-list", LENS);
  await until(async () => (await label()).includes(LENS), 'the chosen lens is shown');
  const second = await settledPhoto(t, p => p.hash !== first.hash).catch(() => null);
  assert(second, 'choosing a lens listed for another mount changes the picture');
  t.measure({ name: 'lens-other-mount', chosen: await label(), hashes: [first.hash, second.hash] });
  await t.evidence('lens-other-chosen');
  await click(t, button);
  await until(() => t.driver.observe(s => !!document.querySelector(s), search), 'lens search opens again');
  await textButton(t, ".lens-list", (await t.driver.observe(s => [...document.querySelectorAll(s)].map(b => b.textContent.trim()), options))[0]);
  await until(async () => /^Auto/.test(await label()), 'Auto is shown again');
  const third = await settledPhoto(t, p => p.hash !== second.hash).catch(() => null);
  assert(third, 'Auto changes the picture back');
  assert.equal(third.hash, first.hash, 'Auto restores the first picture');
}

// Lens Corrections > Demosaic: on an X-Trans raw the Method drop-down lists
// the X-Trans methods with darktable's default (Markesteijn 1-pass) first
// and chosen; Markesteijn 3-pass changes the picture and choosing 1-pass
// again restores it. run it with a Fujifilm RAF as the config's fixture
const XTRANS = [['Markesteijn 1-pass', '1025'], ['Markesteijn 3-pass', '1026'],
                ['Frequency domain chroma', '1028'], ['VNG', '1024']];
export async function demosaicMethod(t) {
  if (!/\.raf$/i.test(t.fixture.file)) throw new Blocked('Demosaic needs a Fujifilm X-Trans RAF as the fixture');
  await openTool(t, 'adjust');
  const root = await panel(t, 'lens');
  await expandSections(t, root);
  const select = `${root} [data-control-id="demosaic_method"] select`;
  const c = await reveal(t, select);
  assert(!c.disabled, 'the Method drop-down is enabled on a raw');
  assert.deepEqual(c.options.map(o => [o.label, o.value]), XTRANS, 'the X-Trans methods, the default first');
  assert.equal(c.value, '1025', 'a new photo is on darktable\'s default');
  const first = await settledPhoto(t);
  await t.evidence('demosaic-default');
  await choose(t, select, '1026');
  const second = await settledPhoto(t, p => p.hash !== first.hash).catch(() => null);
  assert(second, 'Markesteijn 3-pass changes the picture');
  await t.evidence('demosaic-3pass');
  t.measure({ name: 'demosaic', hashes: [first.hash, second.hash] });
  await choose(t, select, '1025');
  const third = await settledPhoto(t, p => p.hash !== second.hash).catch(() => null);
  assert(third, 'Markesteijn 1-pass changes the picture back');
  assert.equal(third.hash, first.hash, 'Markesteijn 1-pass restores the first picture');
}
