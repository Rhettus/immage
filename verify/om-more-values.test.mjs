// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// omMoreValues.ts: names for the values of More settings (tethering).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { rolldown } = await import(require.resolve('rolldown'));
const bundle = await rolldown({ input: fileURLToPath(new URL('../app/src/omMoreValues.ts', import.meta.url)),
  plugins: [{ name: 'services', resolveId(id) {
    if (id.startsWith('@tauri-apps/')) return '\0' + id;
  }, load(id) {
    if (id.startsWith('\0')) return 'export const api = {}; export async function invoke() {} export async function listen() {}';
  }, transform(code, id) {
    if (!id.endsWith('/i18n.ts')) return;
    const dir = new URL('./locales/', pathToFileURL(id));
    const catalogs = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.json'))
      .map(f => [`./locales/${f}`, JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]));
    return code.replace(/import\.meta\.glob<Dict>\([^;]+\)/, JSON.stringify(catalogs));
  } }] });
const { output } = await bundle.generate({ format: 'esm' });
await bundle.close();
const { moreLabel } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));
const L = (hex, n, text = null) => moreLabel(hex, { code: String(n), text });

test('on and off, and the reversed ones', () => {
  assert.equal(L('d01f', 1), 'On');
  assert.equal(L('d01f', 2), 'Off');
  assert.equal(L('d1bf', 1), 'Off');
  assert.equal(L('d1cb', 2), 'No');
});

test('bracketing, aspect, flash and shutter values', () => {
  assert.equal(L('d0a7', 1), 'Off');
  assert.equal(L('d0a7', 12), '5 frames, 0.7 EV');
  assert.equal(L('d0a9', 3), '3 frames, 4 steps');
  assert.equal(L('d01b', 0x40003), '4:3');
  assert.equal(L('d04c', (10 << 16) | 13), '1/1.3');
  assert.equal(L('d04c', 0xffffffff), '1/1');
  assert.equal(L('d04c', (1 << 16) | 2), '1/2');
  assert.equal(L('d00f', 700, '700'), '+0.7 EV');
  assert.equal(L('d00f', 0xfc18, '-1000'), '−1.0 EV');
  assert.equal(L('d00f', 0, '0'), '0.0 EV');
  assert.equal(L('d07a', (1 << 16) | 250), '1/250 s');
  assert.equal(L('d07a', 0), '0 s');
  assert.equal(L('d0a4', 3), '1/1.3 s');
  assert.equal(L('d0ad', 7), '3 frames, 3.0 EV');
  assert.equal(L('d0c7', 296), '80 MP RAW');
  assert.equal(L('d00c', 0x8902), 'C2');
});

test('unknown codes and values fall back to the number', () => {
  assert.equal(L('d005', 5), '5');
  assert.equal(L('d0a7', 99), '99');
  
  assert.equal(L('d0a7', 99, '-3'), '-3');
  assert.equal(L('zzzz', 4000000000), '4000000000');
});
