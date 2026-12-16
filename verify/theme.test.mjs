// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'data:text/javascript,export const useSyncExternalStore=()=>{}', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', source: transformSync(path, readFileSync(path, 'utf8'), { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});

const dispatched = [];
globalThis.window = { dispatchEvent: event => { dispatched.push(event.type); return true; } };
const { settings, ready } = await import('../app/src/settings.ts');
await ready;
const { BUILTIN_THEMES, THEME_MAX_BYTES, THEME_TOKENS, parseTheme, validateTheme,
  loadThemes, themeEntries, selectedTheme, selectTheme, importTheme, removeTheme,
  isCustomTheme, themePayload, applyTheme } = await import('../app/src/themes.ts');
const KEY = 'immage.themes.v1';
const valid = { ...BUILTIN_THEMES[0], id: undefined };
delete valid.id;
const json = value => JSON.stringify(value);

test('built-in themes and strict palette schema validate', () => {
  assert.deepEqual(BUILTIN_THEMES.map(t => t.id), [
    'dark', 'graphite', 'slate', 'warm-ash', 'grey', 'classic-grey', 'soft-grey', 'light',
  ]);
  for (const { id, ...palette } of BUILTIN_THEMES) assert.deepEqual(validateTheme(palette), palette);
  assert.equal(THEME_TOKENS.length, 18);
  const normalized = parseTheme(json({ ...valid, name: '  Example  ', colors: { ...valid.colors, text: '#ABCDEF' } }));
  assert.equal(normalized.name, 'Example');
  assert.equal(normalized.colors.text, '#abcdef');
  for (const malformed of [null, [], { ...valid, version: 2 }, { ...valid, extra: true },
    { ...valid, name: '' }, { ...valid, name: 'x'.repeat(81) }, { ...valid, colorScheme: 'system' },
    { ...valid, colors: { ...valid.colors, missing: '#ffffff' } },
    { ...valid, colors: Object.fromEntries(THEME_TOKENS.slice(1).map(k => [k, valid.colors[k]])) },
    { ...valid, colors: { ...valid.colors, text: '#fff' } },
    { ...valid, colors: { ...valid.colors, text: 'red' } }]) {
    assert.throws(() => validateTheme(malformed));
  }
  assert.throws(() => parseTheme('{'), /Invalid JSON/);
  assert.throws(() => parseTheme(' '.repeat(THEME_MAX_BYTES + 1)), /64 KiB/);
  const exactLimit = json(valid) + ' '.repeat(THEME_MAX_BYTES - new TextEncoder().encode(json(valid)).length);
  assert.equal(new TextEncoder().encode(exactLimit).length, THEME_MAX_BYTES);
  assert.doesNotThrow(() => parseTheme(exactLimit));
});

test('documented example and JSON schema stay aligned with the importer', () => {
  const example = readFileSync(new URL('../app/docs/themes/example.json', import.meta.url), 'utf8');
  assert.doesNotThrow(() => parseTheme(example));
  const schema = JSON.parse(readFileSync(new URL('../app/docs/themes/schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(schema.required, ['version', 'name', 'colorScheme', 'colors']);
  assert.deepEqual(schema.properties.colors.required, THEME_TOKENS);
  assert.deepEqual(Object.keys(schema.properties.colors.properties).sort(), [...THEME_TOKENS].sort());
  assert.equal(schema.properties.version.const, 1);
  assert.deepEqual(schema.properties.colorScheme.enum, ['dark', 'light']);
});

test('imports persist, duplicate names remain valid, removal falls back and publishes changes', () => {
  settings.remove(KEY);
  loadThemes();
  const beforeEvents = dispatched.length;
  try {
    const first = importTheme(json(valid));
    const second = importTheme(json(valid));
    assert.deepEqual(themeEntries().slice(-2).map(t => t.name), ['Dark (2)', 'Dark (3)']);
    assert.equal(selectedTheme().id, second);
    assert.equal(JSON.parse(settings.get(KEY)).custom.length, 2);
    assert.equal(dispatched.length - beforeEvents, 2, 'each import publishes a change');
    removeTheme(second);
    assert.equal(selectedTheme().id, 'dark');
    assert.deepEqual(themeEntries().slice(-1).map(t => t.id), [first]);
    assert.equal(dispatched.length - beforeEvents, 3);
    assert.throws(() => removeTheme('light'), /Only imported/);
    assert.throws(() => selectTheme('missing'), /Unknown theme/);
  } finally {}
});

test('long duplicate names remain within schema and survive reload', () => {
  settings.remove(KEY);
  loadThemes();
  const palette = { ...valid, name: 'n'.repeat(80) };
  importTheme(json(palette));
  importTheme(json(palette));
  const names = themeEntries().slice(-2).map(t => t.name);
  assert.equal(names[0].length, 80);
  assert.equal(names[1].length, 80);
  assert.notEqual(names[0], names[1]);
  loadThemes();
  assert.deepEqual(themeEntries().slice(-2).map(t => t.name), names);
});

test('failed persistence leaves selection and imported themes unchanged; corrupt saved data falls back', () => {
  settings.remove(KEY);
  loadThemes();
  const original = themeEntries().map(t => t.id);
  // the store's set() no longer throws on its own, so make it fail as the old storage did
  const realSet = settings.set;
  settings.set = () => { throw Error('storage unavailable'); };
  try {
    assert.throws(() => importTheme(json(valid)), /storage unavailable/);
    assert.throws(() => selectTheme('light'), /storage unavailable/);
    assert.throws(() => removeTheme('dark'), /Only imported/);
    assert.deepEqual(themeEntries().map(t => t.id), original);
    assert.equal(selectedTheme().id, 'dark');
  } finally { settings.set = realSet; }
  settings.set(KEY, JSON.stringify({ selected: 'custom-gone', custom: [
    { ...valid, id: 'custom-duplicate' }, { ...valid, id: 'custom-duplicate' },
    { ...valid, id: 'builtin-as-custom' }, { ...valid, id: 'custom-invalid', extra: true },
  ] }));
  loadThemes();
  assert.equal(selectedTheme().id, 'dark');
  assert.deepEqual(themeEntries().map(t => t.id), [...BUILTIN_THEMES.map(t => t.id), 'custom-duplicate']);
});

test('themePayload strips id and round-trips through parseTheme and validateTheme; isCustomTheme distinguishes custom themes', () => {
  settings.remove(KEY);
  loadThemes();
  for (const builtin of BUILTIN_THEMES) {
    assert.equal(isCustomTheme(builtin), false, `${builtin.id} should not be custom`);
    const payload = themePayload(builtin);
    assert.equal('id' in payload, false, `${builtin.id} payload must omit id`);
    assert.deepEqual(validateTheme(payload), payload);
    assert.deepEqual(parseTheme(json(payload)), payload);
  }
  const customId = importTheme(json({ ...valid, name: 'Exportable' }));
  const imported = themeEntries().find(t => t.id === customId);
  assert.ok(imported);
  assert.equal(isCustomTheme(imported), true);
  const customPayload = themePayload(imported);
  assert.equal('id' in customPayload, false);
  assert.deepEqual(validateTheme(customPayload), customPayload);
  assert.deepEqual(parseTheme(json(customPayload)), customPayload);
});

function contrastRatio(hexA, hexB) {
  const lum = hex => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(c => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  };
  const la = lum(hexA), lb = lum(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test('applyTheme derives --ui-locked-row from the active theme', () => {
  settings.remove(KEY);
  loadThemes();
  const prevDocument = globalThis.document;
  const props = new Map();
  globalThis.document = {
    documentElement: {
      style: { colorScheme: '', setProperty: (k, v) => props.set(k, v) },
      dataset: {},
    },
  };
  try {
    for (const theme of BUILTIN_THEMES) {
      props.clear();
      selectTheme(theme.id);
      applyTheme();
      const lockedRow = props.get('--ui-locked-row');
      assert.match(lockedRow ?? '', /^#[0-9a-f]{6}$/);
      if (theme.id === 'dark') assert.equal(lockedRow, '#1a1a1a');
      else assert.notEqual(lockedRow, '#1a1a1a', `${theme.id} must not fall back to dark locked-row color`);
      if (theme.id === 'light') assert.equal(lockedRow, '#f7f7f7');
      if (theme.id === 'grey') assert.equal(lockedRow, '#6e6e6e');
    }
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('built-in themes meet track and text-3 contrast targets', () => {
  const midGrey = new Set(['grey', 'classic-grey', 'soft-grey']);
  for (const theme of BUILTIN_THEMES) {
    const c = theme.colors;
    const trackContrast = contrastRatio(c.track, c.card);
    assert.ok(trackContrast >= 3.0, `${theme.id} track/card contrast ${trackContrast.toFixed(2)} < 3.0`);
    if (!midGrey.has(theme.id)) {
      const cardContrast = contrastRatio(c['text-3'], c.card);
      const insetContrast = contrastRatio(c['text-3'], c.inset);
      assert.ok(cardContrast >= 4.5, `${theme.id} text-3/card contrast ${cardContrast.toFixed(2)} < 4.5`);
      assert.ok(insetContrast >= 4.5, `${theme.id} text-3/inset contrast ${insetContrast.toFixed(2)} < 4.5`);
    }
  }
});
