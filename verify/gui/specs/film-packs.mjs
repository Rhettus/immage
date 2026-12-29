// SPDX-License-Identifier: GPL-3.0-or-later
// The Film Simulation panel's Film Packs section, on a pack added beside
// darktable's: choosing the pack for new edits, what an edited photo says of
// the other pack, and taking it. Installing and removing go through native
// dialogs, outside the app-only boundary; film_packs.rs's tests cover them.
import assert from 'node:assert/strict';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { until } from '../support/webdriver.mjs';
import { click, openTool, undoRedo } from '../support/controls.mjs';
import { choose, textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

const ID = '0edc3210', FILM = 'test_film', LACKS = 'kodak_kodachrome_64';
// a copy of an installed pack with a film of its own, without one of
// darktable's, and with the mark of a pack Immage installed
export async function addPack(packs) {
  const from = (await readdir(packs)).find(name => /^[0-9a-f]{8}$/.test(name) && name !== ID);
  assert(from, 'an installed film data pack');
  const to = join(packs, ID);
  await cp(join(packs, from), to, { recursive: true });
  const meta = JSON.parse(await readFile(join(to, 'pack.json'), 'utf8'));
  await writeFile(join(to, 'pack.json'), JSON.stringify({ ...meta, pack_hash: ID }));
  const film = JSON.parse(await readFile(join(to, 'profiles/kodak_portra_400.json'), 'utf8'));
  film.info = { ...film.info, stock: FILM, name: 'Test Film' };
  await writeFile(join(to, `profiles/${FILM}.json`), JSON.stringify(film));
  await rm(join(to, `profiles/${LACKS}.json`));
  await writeFile(join(to, 'immage-pack.json'), '{}');
}

const section = '.panel.film .film-packs', select = `${section} [data-action="film-pack"]`;
const use = `${section} [data-action="film-pack-photo"]`, tiles = '.panel.film .step[data-step="stock"] .tile';
const stockHash = stock => {
  let h = 5381n;
  for (const b of new TextEncoder().encode(stock)) h = (((h << 5n) + h) ^ BigInt(b)) & 0xffffffffffffffffn;
  return Number((h ^ (h >> 32n)) & 0xffffffffn) || 1;
};
const tile = stock => `${tiles}[data-tile="film:${stockHash(stock)}"]`;

export async function filmPacks(t) {
  const has = selector => t.driver.observe(s => !!document.querySelector(s), selector);
  const value = () => t.driver.observe(s => document.querySelector(s)?.value ?? null, select);
  const notes = () => t.driver.observe(s => [...document.querySelectorAll(`${s} .note-plain`)].map(e => e.textContent), section);
  const fits = async name => {
    const out = await t.driver.observe(s => {
      const box = document.querySelector(s).getBoundingClientRect();
      return [...document.querySelectorAll(`${s} *`)].filter(e => e.tagName !== 'OPTION').map(e => [e.textContent.slice(0, 40), e.getBoundingClientRect()])
        .filter(([, r]) => r.width && (r.left < box.left - 1 || r.right > box.right + 1)).map(([text]) => text);
    }, section);
    assert.deepEqual(out, [], `${name}: everything stays inside the section`);
  };
  const baseline = await settledPhoto(t);
  await openTool(t, 'film');
  await until(() => has(select), 'the pack menu, as a pack was added');
  assert.equal(await value(), '', 'new edits start on darktable\'s films');
  assert.equal(await has(`${section} [data-action="film-pack-remove"]`), false, 'darktable\'s own pack has no Remove');
  await fits('darktable\'s films'); await t.evidence('darktable-films');

  await choose(t, select, ID);
  await until(async () => await value() === ID && await has(`${section} .note-plain.warn`), 'the added pack chosen, with its note');
  assert(await has(`${section} [data-action="film-pack-remove"]`), 'an added pack can be removed');
  await fits('added pack');
  await textButton(t, '.panel.film', 'Convert to Film');
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await until(() => has(tile(FILM)), 'the added film is listed');
  assert.equal(await has(tile(LACKS)), false, 'the film the pack lacks is not');
  const before = await settledPhoto(t);
  await click(t, tile(FILM));
  await until(() => has(`${tile(FILM)}.on`), 'the added film chosen');
  const added = await settledPhoto(t, p => p.hash !== before.hash); await t.evidence('added-film');

  // darktable's pack again: this photo keeps its own
  await choose(t, select, '');
  await until(async () => await value() === '' && (await notes()).some(n => /does not have its film/.test(n)), 'the photo names its other pack');
  assert.equal(await has(use), false, 'no button for a pack without the photo\'s film');
  assert(await has(`${tile(FILM)}.on`), 'the photo keeps its film');
  assert.equal((await settledPhoto(t)).hash, added.hash, 'and its look');
  await fits('other pack'); await t.evidence('photo-keeps-pack');

  await click(t, tile('kodak_gold_200'));
  await until(() => has(use), 'the button, as the other pack has this film');
  const gold = await settledPhoto(t, p => p.hash !== added.hash);
  await fits('use in photo'); await t.evidence('use-in-photo');
  await click(t, use);
  await until(() => has(tile(LACKS)), 'the photo has darktable\'s films');
  await until(async () => !await has(use), 'nothing more to take');
  assert.equal(await has(tile(FILM)), false);
  await settledPhoto(t); await t.evidence('photo-moved');
  await undoRedo(t, 'undo');
  await until(() => has(tile(FILM)), 'undo brings the added pack back');
  await settledPhoto(t, p => p.hash === gold.hash);
}
