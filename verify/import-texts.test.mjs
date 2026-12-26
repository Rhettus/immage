// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Every text of the importer (immporter/src/importTexts.ts) is in Immage's catalogs, and its components show no
// text of their own. verify/locales.test.mjs then holds the other languages to en.json.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { importTexts } from '../immporter/src/importTexts.ts';

const PREFIX = 'library.import.text.';
const en = JSON.parse(readFileSync(new URL('../app/src/locales/en.json', import.meta.url), 'utf8'));

test("en.json holds the importer's texts, word for word", () => {
  const catalog = Object.fromEntries(Object.entries(en).filter(([k]) => k.startsWith(PREFIX)).map(([k, v]) => [k.slice(PREFIX.length), v]));
  assert.deepEqual(catalog, importTexts);
});

test('no component Immage shows has fixed text', () => {
  const { parseSync } = createRequire(new URL('../app/package.json', import.meta.url))('rolldown/utils');
  const dir = new URL('../immporter/src/components/', import.meta.url), found = [];
  // Immage has its own Immich settings, so this dialog is only in the importer's own app
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.tsx') && f !== 'SettingsDialog.tsx')) {
    const { program, errors } = parseSync(f, readFileSync(new URL(f, dir), 'utf8'));
    assert.equal(errors.length, 0);
    const visit = (n) => {
      if (Array.isArray(n)) return n.forEach(visit);
      if (!n || typeof n !== 'object') return;
      const attribute = n.type === 'JSXAttribute' && /^(title|label|hint|text|alt|aria-label)$/.test(n.name.name) && n.value;
      const text = n.type === 'JSXText' ? n.value : attribute?.type === 'Literal' ? String(attribute.value) : '';
      if (/\p{L}{2}/u.test(text)) found.push(`${f}: ${text.trim()}`);
      Object.values(n).forEach(visit);
    };
    visit(program);
  }
  assert.deepEqual(found, []);
});
