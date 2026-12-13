// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free catalog validation and multilingual runtime regressions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const { parseSync } = await import(require.resolve('rolldown/utils'));
const corePath = new URL('../app/src/i18nCore.ts', import.meta.url);
const code = transformSync(corePath.pathname, readFileSync(corePath, 'utf8')).code;
const { canonicalLocale, resolveLanguage, createTranslator, textDirection } =
  await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const dir = new URL('../app/src/locales/', import.meta.url);
const load = (f) => JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
const en = load('en.json');
const own = (obj, k) => Object.hasOwn(obj, k);
const plural = /_(zero|one|two|few|many|other)$/;
// A translation may repeat or reorder a variable, but must preserve its names.
const vars = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort();

function validate(dict, reference) {
  assert.ok(dict && typeof dict === 'object' && !Array.isArray(dict), 'catalog must be an object');
  for (const [key, value] of Object.entries(dict)) {
    assert.equal(typeof value, 'string', `${key}: expected text`);
    assert.ok(value.trim(), `${key}: empty translation`);
    const base = key.replace(plural, '');
    const referenceKey = own(reference, key) ? key
      : plural.test(key) && own(reference, `${base}_other`) ? `${base}_other`
      : plural.test(key) && own(reference, base) ? base : undefined;
    assert.ok(referenceKey !== undefined, `unknown key ${key}`);
    assert.deepEqual(vars(value), vars(reference[referenceKey]), `${key}: placeholders differ`);
  }
}
for (const f of readdirSync(dir).filter(f => f.endsWith('.json'))) {
  test(`${f} is a valid catalog`, () => {
    const code = f.slice(0, -5);
    assert.equal(canonicalLocale(code), code, 'filename must be a canonical BCP 47 tag');
    validate(load(f), en);
  });
}

test('catalog copy contains no internal development notes', () => {
  const internal = /\b(?:PR\s*(?:[#№]|n[º°])|pull\s+requests?\b|slice\s+\d+\b|internal\s+(?:spec(?:ification)?s?|notes?)\b|FIXME\s*:)/i;
  const hits = readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f =>
    Object.entries(load(f)).filter(([, value]) => internal.test(value) || /\bTODO\s*:/.test(value))
      .map(([key]) => `${f}: ${key}`));
  assert.deepEqual(hits, []);
});

test('validator accepts extra plural categories and checks their placeholders', () => {
  const reference = { photos_one: '{n} photo', photos_other: '{n} photos' };
  validate({ photos_few: '{n} photos', photos_many: '{n} photos' }, reference);
  assert.throws(() => validate({ photos_few: '{count} photos' }, reference), /placeholders differ/);
  assert.throws(() => validate({ unknown_few: '{n} photos' }, reference), /unknown key/);
  assert.throws(() => validate({ photos_other: 3 }, reference), /expected text/);
});

test('every literal translation key, including aliased imports, exists in English', () => {
  const walkFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walkFiles(new URL(`${e.name}/`, dir))
      : /\.tsx?$/.test(e.name) ? [new URL(e.name, dir)] : []);
  const visit = (node, callback) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child, callback); return; }
    if (typeof node.type === 'string') callback(node);
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'parent') visit(child, callback);
    }
  };
  for (const file of walkFiles(new URL('../app/src/', import.meta.url))) {
    const source = readFileSync(file, 'utf8');
    const { program, errors } = parseSync(file.pathname, source);
    assert.equal(errors.length, 0, `${file.pathname}: parse errors`);
    const aliases = new Set();
    visit(program, node => {
      if (node.type !== 'ImportDeclaration' || !String(node.source.value).endsWith('/i18n')) return;
      for (const spec of node.specifiers) {
        if (spec.imported?.name === 't') aliases.add(spec.local.name);
      }
    });
    // Splash must load i18n only after asynchronous settings initialization.
    if (file.pathname.endsWith('/Splash.tsx')) aliases.add('tr');
    visit(program, node => {
      if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || !aliases.has(node.callee.name)) return;
      const key = node.arguments[0];
      if (key?.type !== 'Literal' || typeof key.value !== 'string') return;
      assert.ok(own(en, key.value) || own(en, `${key.value}_other`), `${file.pathname}: ${key.value} missing from en.json`);
    });
  }
});

test('system language preferences, explicit choices, regional and script variants', () => {
  const catalogs = { en: {}, fr: {}, 'pt-BR': {}, 'zh-Hant': {}, sr: {}, 'sr-Latn': {} };
  assert.equal(resolveLanguage('system', ['de-DE', 'fr-CA', 'en'], catalogs), 'fr');
  assert.equal(resolveLanguage('en', ['fr'], catalogs), 'en');
  assert.equal(resolveLanguage('system', ['pt-BR'], catalogs), 'pt-BR');
  assert.equal(resolveLanguage('system', ['zh-TW'], catalogs), 'zh-Hant');
  assert.equal(resolveLanguage('system', ['sr-Latn-RS'], catalogs), 'sr-Latn');
  assert.equal(resolveLanguage('system', ['ja'], catalogs), 'en');
  assert.equal(resolveLanguage('system', ['invalid_tag', 'fr'], catalogs), 'fr');
  assert.equal(resolveLanguage('toString', ['fr'], catalogs), 'fr');
  assert.equal(resolveLanguage('system', [], catalogs), 'en');
});

test('English fallback uses English plural rules, including French zero and Russian few', () => {
  const catalogs = { en: { photos_one: '{n} photo', photos_other: '{n} photos' }, fr: {}, ru: {} };
  assert.equal(createTranslator('fr', catalogs)('photos', { n: 0 }), '0 photos');
  assert.equal(createTranslator('ru', catalogs)('photos', { n: 2 }), '2 photos');
  assert.equal(createTranslator('ru', catalogs)('photos', { n: 1 }), '1 photo');
});

test('Arabic six-way plurals and language-specific categories are usable', () => {
  const categories = ['zero', 'one', 'two', 'few', 'many', 'other'];
  const ar = Object.fromEntries(categories.map(c => [`photos_${c}`, c]));
  const t = createTranslator('ar', { en: { photos_other: 'English' }, ar });
  assert.deepEqual([0, 1, 2, 3, 11, 100].map(n => t('photos', { n })), categories);
});

test('partial regional catalogs fall back through parent locale before English', () => {
  const t = createTranslator('fr-CA', { en: { hello: 'Hello', done: 'Done' }, fr: { hello: 'Bonjour' }, 'fr-CA': { own: 'Québec' } });
  assert.equal(t('own'), 'Québec');
  assert.equal(t('hello'), 'Bonjour');
  assert.equal(t('done'), 'Done');
  assert.equal(t('missing'), 'missing');
});

test('interpolation preserves missing variables and literal values', () => {
  const t = createTranslator('en', { en: { hello: '{name} {name} {missing}', inherited: '{toString}' } });
  assert.equal(t('hello', { name: '$& <hello>' }), '$& <hello> $& <hello> {missing}');
  assert.equal(t('inherited', {}), '{toString}');
  assert.equal(t('toString'), 'toString');
});

test('text direction follows the language script', () => {
  for (const code of ['ar', 'he', 'fa', 'ur', 'az-Arab']) assert.equal(textDirection(code), 'rtl', code);
  for (const code of ['en', 'fr', 'ja', 'az-Latn']) assert.equal(textDirection(code), 'ltr', code);
});

// Every shipped catalog carries exactly English's keys, with the same
// placeholder names per key. A fallback after the name (`{lens, unknown lens}`)
// is translated text, so only the name is compared.
const tokens = (s) => [...new Set([...s.matchAll(/\{(\w+)(?:,[^{}]*)?\}/g)].map(m => m[1]))].sort();
for (const f of readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'en.json')) {
  test(`${f} has the same keys and placeholder names as en.json`, () => {
    const cat = load(f);
    const missing = Object.keys(en).filter(k => !own(cat, k));
    const extra = Object.keys(cat).filter(k => !own(en, k));
    assert.deepEqual(missing, [], `${f}: keys missing from the catalog`);
    assert.deepEqual(extra, [], `${f}: keys not in en.json`);
    for (const key of Object.keys(en)) {
      assert.deepEqual(tokens(cat[key]), tokens(en[key]), `${f}: ${key}: placeholder names differ`);
    }
  });
}

// every key a source file passes to t("...") exists in en.json (a plural key by its _other form), so a typo or a
// key written without its _one/_other forms shows as a test failure, not as the raw key on screen
import { readdirSync as listDir } from 'node:fs';
test('every literal t() key in app/src exists in en.json', () => {
  const src = new URL('../app/src/', import.meta.url);
  const files = (function walk(u) {
    return listDir(u, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(new URL(`${e.name}/`, u)) : /\.tsx?$/.test(e.name) ? [new URL(e.name, u)] : []);
  })(src);
  const missing = [];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(?<![\w.$])t\(\s*(["'`])([a-z][\w.-]*(?:\$\{[^}]*\}[\w.-]*)*)\1/g)) {
      const key = m[2];
      // t("a.b." + name) builds its key like a template does: only its prefix is literal
      const joined = /^\s*\+/.test(text.slice(m.index + m[0].length));
      if (key.includes('${') || joined) {
        const prefix = key.split('${')[0];
        if (!Object.keys(en).some((k) => k.startsWith(prefix))) missing.push(`${f.pathname.split('/src/')[1]}: ${key}`);
      } else if (key.includes('.') && !own(en, key) && !own(en, `${key}_other`)) missing.push(`${f.pathname.split('/src/')[1]}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});

// a key that exists only in plural forms is picked by the numeric variable `n` (i18nCore.ts), so its call must pass one
test('plural-only keys are called with n', () => {
  const src = new URL('../app/src/', import.meta.url);
  const files = (function walk(u) {
    return listDir(u, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(new URL(`${e.name}/`, u)) : /\.tsx?$/.test(e.name) ? [new URL(e.name, u)] : []);
  })(src);
  const bad = [];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(?<![\w.$])t\(\s*"([a-z][\w.-]*)"\s*(?:,\s*\{([^}]*)\})?/g)) {
      const key = m[1];
      if (own(en, key) || !own(en, `${key}_other`)) continue;
      if (!m[2] || !/(^|[\s,{])n\s*(:\s*(?![\s]*formatNumber)|,|$)/.test(m[2])) bad.push(`${f.pathname.split('/src/')[1]}: ${key}`);
    }
  }
  assert.deepEqual(bad, []);
});
