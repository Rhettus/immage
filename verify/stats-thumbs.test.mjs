// SPDX-License-Identifier: GPL-3.0-or-later
// Statistics' picture queue (app/src/statsThumbs.tsx): a few at a time, one request for cards that show the same
// photo, and none for a card that scrolled away before its turn. No engine, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const path = fileURLToPath(new URL('../app/src/statsThumbs.tsx', import.meta.url));
// the hook at the end is React's; the queue needs none of the imports
const code = transformSync(path, readFileSync(path, 'utf8')).code.replace(/^import .*$/gm, '');
let loadId = 0;
const load = () => import(`data:text/javascript;base64,${Buffer.from(`${code}\n// ${++loadId}`).toString('base64')}`);

const photo = (i) => ({ id: String(i), path: `/p/${i}.jpg` });
const tick = () => new Promise((r) => setTimeout(r, 0));
function drive() {
  const asked = [], held = [];
  return {
    asked,
    api: { thumb: (p) => { asked.push(p.id); return new Promise((res, rej) => held.push({ res: () => res(`url-${p.id}`), rej })); } },
    release: async () => { for (const h of held.splice(0)) h.res(); await tick(); },
    fail: async () => { for (const h of held.splice(0)) h.rej(new Error('away')); await tick(); },
  };
}

test('four at a time, the rest as they finish', async () => {
  const T = await load(), d = drive(), got = [];
  for (let i = 0; i < 6; i++) T.loadThumb(d.api, photo(i), (u) => got.push(u));
  assert.deepEqual(d.asked, ['0', '1', '2', '3']);
  await d.release();
  assert.deepEqual(d.asked, ['0', '1', '2', '3', '4', '5']);
  await d.release();
  assert.deepEqual(got.sort(), [0, 1, 2, 3, 4, 5].map((i) => `url-${i}`));
});

test('a card that scrolled away before its turn is not asked for', async () => {
  const T = await load(), d = drive(), got = [];
  const leave = Array.from({ length: 8 }, (_, i) => T.loadThumb(d.api, photo(i), (u) => got.push(u)));
  for (const i of [4, 5, 6]) leave[i]();
  await d.release();
  assert.deepEqual(d.asked, ['0', '1', '2', '3', '7']);
  await d.release();
  assert.equal(got.length, 5);
  // back in view: asked for after all
  T.loadThumb(d.api, photo(4), (u) => got.push(u));
  await d.release();
  assert.equal(got.at(-1), 'url-4');
});

test('two cards of one photo share a request, and one leaving does not cost the other', async () => {
  const T = await load(), d = drive(), got = [];
  for (let i = 0; i < 4; i++) T.loadThumb(d.api, photo(i), () => {});
  const leave = T.loadThumb(d.api, photo(9), () => got.push('first'));
  T.loadThumb(d.api, photo(9), (u) => got.push(u));
  leave();
  await d.release(); await d.release();
  assert.deepEqual(d.asked.slice(4), ['9']);
  assert.deepEqual(got, ['url-9']);
});

test('a drive that is away gives no picture, and is asked again the next time', async () => {
  const T = await load(), d = drive(), got = [];
  T.loadThumb(d.api, photo(1), (u) => got.push(u));
  await d.fail();
  assert.deepEqual(got, [null]);
  T.loadThumb(d.api, photo(1), (u) => got.push(u));
  await d.release();
  assert.deepEqual(got, [null, 'url-1']);
});
