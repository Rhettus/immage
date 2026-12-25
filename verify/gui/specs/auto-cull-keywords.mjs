// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Auto Cull's Keyword keepers: the ticked and typed words of each row are written to its keepers and to no reject, Undo
// takes them back from the message, from More once the message is closed, and with the Undo key, and Preferences'
// Language of suggested keywords changes the words offered. The sidecars are what is checked after every write.
//
// Uses the auto-cull-sets photos. The words come from the picture without a CLIP model: run.mjs stores, as each photo's
// Auto Cull embedding, the shipped vector of the word KEYWORD_SEEDS names (seedKeywordEmbeddings).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect, undoRedo } from '../support/controls.mjs';
import { choose, textButton } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { openCulling, arrange } from './auto-cull.mjs';
import { SET_PHOTOS, SET_PATTERNS, SET_SINGLE } from './auto-cull-sets.mjs';

// the row whose word is never applied in English, so German offers it translated: a word the user already has as a
// keyword is offered as they wrote it
const HELD_BACK = 'mountain', HELD_BACK_DE = 'Berg';
export const KEYWORD_SEEDS = [
  { word: 'castle', names: SET_PHOTOS },
  { word: 'bicycle', names: SET_PATTERNS[0].names },
  { word: HELD_BACK, names: SET_PATTERNS[1].names },
  { word: 'dog', names: [SET_SINGLE] },
];

// cull_store.rs embedding_name: a photo's stored vector is found by its path, copy, size and time
export async function seedKeywordEmbeddings({ root, cullDir, photos }) {
  const data = join(root, 'app/src-tauri/data');
  const rows = (await readFile(join(data, 'keyword_words.tsv'), 'utf8')).split('\n').filter(l => l && !l.startsWith('#'));
  const vectors = await readFile(join(data, 'keyword_vectors.f32'));
  const version = /EMBEDDING_VERSION: &str = "([^"]+)"/.exec(await readFile(join(root, 'app/src-tauri/src/cull_store.rs'), 'utf8'))[1];
  await mkdir(join(cullDir, 'analysis'), { recursive: true });
  for (const { path, word } of photos) {
    const at = rows.findIndex(r => r.split('\t')[0] === word);
    if (at < 0) throw Error(`${word} is not in keyword_words.tsv`);
    const s = await stat(path, { bigint: true });
    const name = createHash('sha256').update(`${path}\0${0}\0${s.size}\0${s.mtimeNs / 1000000n}\0${version}`).digest('hex');
    await writeFile(join(cullDir, 'analysis', `e-${name}.bin`), vectors.subarray(at * 2048, (at + 1) * 2048));
  }
}

const ENTER = '\uE007', RUN_MS = 300000;
const go = '.culling-card .cull-go';
const dialog = '.cull-keywords';
const apply = `${dialog} .modal-foot .btn.primary`;
const toastUndo = '.cg-toast .cg-toast-btn', toastClose = '.cg-toast .cg-toast-x';
const undoItem = '.cull-bar-menu [data-bar="undo-keywords"]';
const language = '[data-pref-label="Language of suggested keywords"] select';
const EVERY = 'gui-every-keeper', OWN = 'gui-one-row';

// read only
const readDialog = () => {
  const d = document.querySelector('.cull-keywords');
  return d && {
    rows: [...d.querySelectorAll('.cull-kw-row')].map(r => ({
      title: r.getAttribute('aria-label'),
      files: [...r.querySelectorAll('.cull-kw-thumb')].map(x => x.title),
      words: [...r.querySelectorAll('.cull-kw-word')].map(w => ({ word: w.title, on: w.getAttribute('aria-pressed') === 'true' })),
      typed: [...r.querySelectorAll('.kw-chip:not(.cull-kw-word)')].map(w => w.title),
      waiting: !!r.querySelector('.kw-status'),
    })),
    every: [...d.querySelectorAll('.cull-kw-every .kw-chip')].map(w => w.title),
    sum: d.querySelector('.cull-kw-sum')?.textContent, ready: !d.querySelector('.modal-foot .btn.primary')?.disabled,
  };
};
const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const toast = t => t.driver.observe(() => document.querySelector('.cg-toast-text span')?.textContent ?? null);

// the keywords in each sidecar, darktable's own (darktable|format|jpg) left out. dc:subject splits those into loose words
async function written(t) {
  const out = {};
  for (const { file, text } of await t.sidecarsNamed()) {
    const subject = /<lr:hierarchicalSubject>([\s\S]*?)<\/lr:hierarchicalSubject>/.exec(text)?.[1] ?? '';
    const words = [...subject.matchAll(/<rdf:li[^>]*>([^<]*)<\/rdf:li>/g)].map(m => m[1]).filter(w => !w.startsWith('darktable|'));
    if (words.length) out[file.replace(/\.xmp$/, '')] = words.sort();
  }
  return out;
}
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const sidecarsAre = (t, want, label) => until(async () => same(await written(t), want), label, 30000)
  .catch(async e => { throw Error(`${e.message}; want ${JSON.stringify(want)}, on disk ${JSON.stringify(await written(t))}`); });
// what Apply should write, from what the dialog shows
const expected = d => Object.fromEntries(d.rows.flatMap(r => r.files.map(f =>
  [f, [...new Set([...d.every, ...r.typed, ...r.words.filter(w => w.on).map(w => w.word)])].sort()])).filter(([, w]) => w.length));

async function more(t) {
  await click(t, '.cull-bar [data-bar="more"]');
  await until(() => has(t, '.cull-bar-menu [data-bar="keywords"]'), 'the More menu', 10000);
}
async function closeMore(t) {
  await t.driver.keys('\uE00C');
  await until(async () => !await has(t, '.cull-bar-menu'), 'the More menu closes', 10000);
}
async function openKeepers(t) {
  await more(t);
  await click(t, '.cull-bar-menu [data-bar="keywords"]');
  return until(async () => {
    const d = await t.driver.observe(readDialog);
    return d?.rows.length && d.rows.every(r => r.words.length && !r.waiting) && d;
  }, 'Keyword keepers offers words on every row', 30000)
    .catch(async e => { throw Error(`${e.message}; seen ${JSON.stringify(await t.driver.observe(readDialog))}`); });
}
const rowOf = (d, word) => {
  const row = d.rows.find(r => r.words.some(w => w.word === word));
  assert(row, `a row offers ${word}: ${JSON.stringify(d.rows)}`);
  return row;
};
const chip = (row, word) => `${dialog} .cull-kw-row[aria-label=${JSON.stringify(row.title)}] .cull-kw-word[title=${JSON.stringify(word)}]`;
async function untick(t, d, word) {
  await click(t, chip(rowOf(d, word), word));
  return until(async () => {
    const now = await t.driver.observe(readDialog);
    return now.rows.some(r => r.words.some(w => w.word === word && !w.on)) && now;
  }, `${word} is off`, 10000);
}
async function type(t, field, word, there) {
  await click(t, field);
  await t.driver.keys(...word, ENTER);
  await until(async () => there(await t.driver.observe(readDialog)), `${word} is a chip`, 10000);
}
// Apply, then the message and the sidecars
async function applyNow(t, d, label) {
  const want = expected(d), photos = Object.keys(want).length;
  const words = new Set(Object.values(want).flat()).size;
  const says = `${words} keyword${words === 1 ? '' : 's'}`, on = `${photos} photo${photos === 1 ? '' : 's'}`;
  assert.equal(d.sum, `${says} on ${on}`, `${label}: the foot counts what is ticked`);
  await click(t, apply);
  await until(async () => await toast(t) === `Added ${says} to ${on}`, `${label}: the message says what was added`, 30000);
  assert(!await has(t, dialog), `${label}: the dialog closed`);
  await sidecarsAre(t, want, `${label}: every keeper's sidecar has its words and no other photo has any`);
  return { want, on };
}
async function takenBack(t, { on }, label) {
  await until(async () => await toast(t) === `Removed the added keywords from ${on}`, `${label}: the message says they are gone`, 30000);
  await sidecarsAre(t, {}, `${label}: no sidecar has a keyword`);
}
async function closeToast(t) {
  await click(t, toastClose);
  await until(async () => await toast(t) === null, 'the message is closed', 10000);
}

export async function autoCullKeywords(t) {
  const names = KEYWORD_SEEDS.flatMap(s => s.names);
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, names.length),
    'the test photos are listed', 120000);
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');
  await openCulling(t);
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  await until(async () => {
    if (await has(t, '.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn')) throw Error('the Auto Cull run failed');
    return t.driver.observe(() => !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-bar'));
  }, 'the run finishes', RUN_MS);
  await arrange(t, 'set');
  await sidecarsAre(t, {}, 'no photo starts with a keyword');

  // 1. the rows: keepers only, each with the word of its own picture ticked
  let d = await openKeepers(t);
  await t.evidence('keywords-1-dialog');
  console.log('ROWS', JSON.stringify(d.rows));
  const shown = d.rows.flatMap(r => r.files);
  assert.equal(new Set(shown).size, shown.length, 'no photo is in two rows');
  assert(shown.length < names.length, 'the rejected look-alikes are not in the dialog');
  for (const { word, names: seeded } of KEYWORD_SEEDS) {
    const row = rowOf(d, word);
    assert(row.words.find(w => w.word === word).on, `${word} starts ticked`);
    assert(row.files.every(f => seeded.includes(f.replace(/\.[^.]+$/, '')) || f === t.fixture.file), `${word} is offered to its own photos ${JSON.stringify(row)}`);
  }

  // 2. a word turned off, one typed for every keeper and one for a row; Apply, and Undo in the message
  d = await untick(t, d, HELD_BACK);
  await type(t, `${dialog} .cull-kw-every .kw-add input`, EVERY, x => x.every.includes(EVERY));
  const row = rowOf(d, 'castle');
  await type(t, `${dialog} .cull-kw-row[aria-label=${JSON.stringify(row.title)}] .kw-add input`, OWN,
    x => x.rows.find(r => r.title === row.title).typed.includes(OWN));
  d = await t.driver.observe(readDialog);
  await t.evidence('keywords-2-typed');
  let done = await applyNow(t, d, 'message');
  assert.equal(Object.keys(done.want).length, shown.length, 'the word for every keeper reaches every keeper');
  assert(!Object.values(done.want).flat().includes(HELD_BACK), 'the word turned off is not written');
  await t.evidence('keywords-2-applied');
  await click(t, toastUndo);
  await takenBack(t, done, 'message');
  await t.evidence('keywords-2-undone');
  await more(t);
  assert(!await has(t, undoItem), 'nothing is left to undo in More');
  await closeMore(t);

  // 3. More keeps Undo after the message is closed
  d = await untick(t, await openKeepers(t), HELD_BACK);
  done = await applyNow(t, d, 'More');
  await closeToast(t);
  await more(t);
  assert(await has(t, undoItem), 'More has Undo keywords');
  await t.evidence('keywords-3-more');
  await click(t, undoItem);
  await takenBack(t, done, 'More');

  // 4. so does the Undo key
  d = await untick(t, await openKeepers(t), HELD_BACK);
  done = await applyNow(t, d, 'Undo key');
  await closeToast(t);
  await undoRedo(t, 'undo');
  await takenBack(t, done, 'Undo key');
  await closeToast(t);

  // 5. German words; one already used as a keyword stays as it was written
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', 'New Photos');
  await until(() => has(t, language), 'the Language of suggested keywords setting', 10000);
  assert.equal((await t.driver.observe(inspect, language)).value, 'interface', 'Same as Immage is the default');
  await choose(t, language, 'de');
  await waitSetting(t, 'immage.keywordLanguage', v => v === 'de', 'German is saved');
  await t.evidence('keywords-5-preference');
  await click(t, '.prefs-foot button');
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');
  d = await openKeepers(t);
  await t.evidence('keywords-5-german');
  assert(rowOf(d, HELD_BACK_DE).words.find(w => w.word === HELD_BACK_DE).on, `${HELD_BACK_DE} starts ticked`);
  assert(!d.rows.some(r => r.words.some(w => w.word === HELD_BACK)), `${HELD_BACK} is not offered beside ${HELD_BACK_DE}`);
  rowOf(d, 'castle');
  done = await applyNow(t, d, 'German');
  assert(Object.values(done.want).flat().includes(HELD_BACK_DE), 'the German word is written');
  await click(t, toastUndo);
  await takenBack(t, done, 'German');
  await pause(500);
  await t.evidence('keywords-5-end');
  t.measure({ name: 'auto-cull-keywords', rows: d.rows.length, keepers: shown.length });
}
