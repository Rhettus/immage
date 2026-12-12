// SPDX-License-Identifier: GPL-3.0-or-later
// Every `cull.*` string in the catalogs is used: by a literal key in the page, by a template key (`cull.verdict.${badge}`: every
// key under that prefix), by a key the Rust side puts in a history label or note (the page translates it), or by the shortcut
// table. A string nothing uses is dead text in five languages: remove it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../app/', import.meta.url);
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === 'locales' ? [] : walk(new URL(`${e.name}/`, dir))) : /\.tsx?$/.test(e.name) ? [new URL(e.name, dir)] : []);
const src = walk(new URL('src/', root)).map((f) => readFileSync(f, 'utf8')).join('\n');
const rust = readdirSync(new URL('src-tauri/src/', root)).filter((f) => /^cull.*\.rs$/.test(f)).map((f) => readFileSync(new URL(`src-tauri/src/${f}`, root), 'utf8')).join('\n');
const en = JSON.parse(readFileSync(new URL('src/locales/en.json', root), 'utf8'));
const base = (k) => k.replace(/_(zero|one|two|few|many|other)$/, '');

const literals = new Set([...src.matchAll(/["'`](cull\.[A-Za-z0-9_.]+)["'`]/g)].map((m) => m[1]));
const prefixes = [...src.matchAll(/`(cull\.[A-Za-z0-9_.]*)\$\{/g)].map((m) => m[1]);
// keys Rust names in a history label or a note (plural forms are built from a base: `cull.history.{base}_one`)
const emitted = new Set([...rust.matchAll(/"(cull\.(?:history|note|error)\.[A-Za-z]+)(?:_[a-z{}]*)?"/g)].map((m) => m[1]));
for (const b of ['keep', 'reject', 'flip', 'remove', 'move', 'newSet', 'revert']) emitted.add(`cull.history.${b}`);
emitted.add('cull.note.merged');

test('every cull.* string is used', () => {
  const unused = Object.keys(en).filter((k) => k.startsWith('cull.')).filter((k) => {
    const b = base(k);
    // a literal that is the start of the key is a prefix passed on to a template (`${prefix}.${name}`)
    const dotted = [...literals].some((l) => k.startsWith(`${l}.`));
    return !literals.has(k) && !literals.has(b) && !emitted.has(b) && !dotted && !prefixes.some((p) => k.startsWith(p));
  });
  assert.deepEqual(unused, []);
});

test('the check sees a string nothing uses (negative control)', () => {
  const k = 'cull.nothing.usesThis';
  assert.ok(!literals.has(k) && !emitted.has(k) && !prefixes.some((p) => k.startsWith(p)));
});
