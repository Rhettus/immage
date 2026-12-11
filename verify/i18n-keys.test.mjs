// Every translation key the page names in full exists in en.json: a missing one shows as its raw key,
// like "catalog.act.rescan" in a menu. Keys built at run time (`fields.${id}`) are not checked here,
// nor a prefix they are built from ("dialogs.editIn.editor").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const src = new URL('../app/src/', import.meta.url);
const en = JSON.parse(readFileSync(new URL('locales/en.json', src), 'utf8'));
const known = new Set(Object.keys(en).map((k) => k.replace(/_(zero|one|two|few|many|other)$/, '')));
const isPrefix = (k) => Object.keys(en).some((e) => e.startsWith(`${k}.`));
const prefixes = [...new Set(Object.keys(en).map((k) => k.split('.')[0]))];
const key = new RegExp(`["'\`]((?:${prefixes.join('|')})(?:\\.[A-Za-z0-9_]+){2,})["'\`]`, 'g');

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'locales' ? [] : files(new URL(`${e.name}/`, dir)))
    : /\.tsx?$/.test(e.name) && e.name !== 'bindings.ts' ? [new URL(e.name, dir)] : []);

test('every translation key named in the page exists in en.json', () => {
  const missing = [];
  for (const f of files(src)) {
    for (const m of readFileSync(f, 'utf8').matchAll(key)) {
      if (!known.has(m[1]) && !(m[1] in en) && !isPrefix(m[1])) missing.push(`${m[1]} (${f.pathname.split('/app/src/')[1]})`);
    }
  }
  assert.deepEqual(missing, []);
});
