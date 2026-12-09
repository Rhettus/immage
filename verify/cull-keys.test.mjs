// SPDX-License-Identifier: GPL-3.0-or-later
// The review's keys (app/src/cullKeys.ts) against the keys the rest of the app already uses: the letters B E N U V must
// not appear as plain keys in actions.ts, culling.ts or the key handlers of App.tsx, GridCulling.tsx and
// Filmstrip.tsx (Auto Cull reviews by set claims them while the By-set area has the keyboard; A D T are no longer claimed, and P and X are
// deliberately shared: the review's capture listener takes them first and the library flag must not change), and upstream's Ctrl+V
// must still need Shift or Alt (Ctrl+V alone drops the photos in hand). When this fails, either the new key
// collides (change it, or scope it) or the table in cullKeys.ts and BUILD-SPEC section 4 are out of date.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    return { format: 'module', source: transformSync(fileURLToPath(url), readFileSync(fileURLToPath(url), 'utf8')).code, shortCircuit: true };
  },
});
const K = await import('../app/src/cullKeys.ts');
const src = (f) => readFileSync(new URL(`../app/src/${f}`, import.meta.url), 'utf8');
const MINE = new Set('benuv'.split(''));

// a line that needs the command or Ctrl key (not one that tests for it being absent) is a chord, not a plain key
const isChord = (line) => /(?<!!)\bcmd\(e\)|(?<![!\w.])ctrlOnly\(e\)|(?<!!)e\.ctrlKey\s*&&|(?<!!)e\.metaKey\s*&&/.test(line);

// every letter key a source file tests for: `e.key === "t"`, `k === "n"`, `e.code === "KeyT"` and the letters in a
// character-class test such as /^(f|k|z)$/ or /^([zZyY\\0-9]|Arrow)$/
function letters(file, wanted) {
  const out = [];
  src(file).split('\n').forEach((line, n) => {
    if (/^\s*\/\//.test(line)) return;
    const add = (l) => { if (wanted.has(l.toLowerCase())) out.push({ file, line: n + 1, letter: l.toLowerCase(), chord: isChord(line), text: line.trim() }); };
    for (const m of line.matchAll(/\b(?:e\.key|key|k)(?:\.toLowerCase\(\))?\s*(?:===|==)\s*["']([A-Za-z])["']/g)) add(m[1]);
    for (const m of line.matchAll(/\.code\s*===\s*["']Key([A-Z])["']/g)) add(m[1]);
    for (const m of line.matchAll(/\/\^\(([^)]*)\)\$\/\.test\((?:e\.key|k)/g)) for (const l of m[1].split('|')) if (/^[A-Za-z]$/.test(l)) add(l);
    for (const m of line.matchAll(/\/\^\(\[([A-Za-z\\0-9]+)\]/g)) for (const l of m[1]) if (/[A-Za-z]/.test(l)) add(l);
  });
  return out;
}
const FILES = ['actions.ts', 'culling.ts', 'App.tsx', 'GridCulling.tsx', 'Filmstrip.tsx'];

test('upstream key handlers use none of B E N U V as a plain key', () => {
  const found = FILES.flatMap((f) => letters(f, MINE)).filter((x) => !x.chord);
  // A is the Heal panel's spot key, which never runs in the grid
  const heal = (x) => x.file === 'App.tsx' && x.letter === 'a' && /heal|spot/i.test(src('App.tsx').split('\n').slice(Math.max(0, x.line - 8), x.line + 2).join('\n'));
  assert.deepEqual(found.filter((x) => !heal(x)).map((x) => `${x.file}:${x.line} ${x.text}`), []);
});

test('the scan finds the app\'s own letters (it is not looking at nothing), and sees a new collision', () => {
  const all = new Set('abcdefghijklmnopqrstuvwxyz'.split(''));
  const plain = FILES.flatMap((f) => letters(f, all)).filter((x) => !x.chord).map((x) => x.letter);
  for (const l of ['p', 'x', 'f', 'k', 'z', 'y', 'i', 'l', 'g', 'w', 'o', 'h', 's', 'j', 'm', 'r', 'q', 'c']) assert.ok(plain.includes(l), `the scan does not see ${l}`);
  const probe = ['if (e.key === "b") run("x");', 'if ((e.key === "n" || e.key === "N") && !cmd(e)) y();', 'if (cmd(e) && e.code === "KeyV") z();', 'if (/^(f|e)$/.test(e.key)) w();'];
  const hits = [];
  for (const line of probe) {
    const chord = isChord(line);
    for (const m of line.matchAll(/\b(?:e\.key|key|k)(?:\.toLowerCase\(\))?\s*(?:===|==)\s*["']([A-Za-z])["']/g)) if (MINE.has(m[1].toLowerCase())) hits.push([m[1], chord]);
    for (const m of line.matchAll(/\.code\s*===\s*["']Key([A-Z])["']/g)) if (MINE.has(m[1].toLowerCase())) hits.push([m[1], chord]);
    for (const m of line.matchAll(/\/\^\(([^)]*)\)\$\/\.test\((?:e\.key|k)/g)) for (const l of m[1].split('|')) if (MINE.has(l)) hits.push([l, chord]);
  }
  assert.deepEqual(hits, [['b', false], ['n', false], ['N', false], ['V', true], ['e', false]]);
});

test('upstream Ctrl+V (paste settings) still needs Shift or Alt, so a plain Ctrl+V is free for a drop', () => {
  const rule = src('actions.ts').split('\n').find((l) => /code === "KeyV"/.test(l));
  assert.ok(rule, 'actions.ts has no Ctrl+V rule any more');
  assert.match(rule, /\(e\.shiftKey \|\| e\.altKey\)/);
  // and the chord table does not match a plain Ctrl+V at all
  assert.equal(src('actions.ts').split('\n').filter((l) => /KeyV/.test(l)).length, 1);
});

test('upstream Ctrl+X, Ctrl+Z, Ctrl+Y, Ctrl+Enter are the only chords the review shares, and Z is guarded by the history', () => {
  const chords = src('actions.ts');
  assert.ok(!/KeyX/.test(chords), 'Ctrl+X became an upstream chord');
  assert.ok(!/Enter/.test(chords), 'Ctrl+Enter became an upstream chord');
  // upstream's undo and redo are the fallback of Ctrl+Z when the review has nothing to undo
  assert.match(chords, /isKey\(e, "z"\), \(e\) => \(e\.shiftKey \? "redo" : "undo"\)/);
});

test('Tab is never hijacked: not by the review keys, with any modifier, in any state', () => {
  for (const shiftKey of [false, true]) for (const ctrlKey of [false, true]) for (const metaKey of [false, true]) {
    for (const tray of [0, 3]) for (const selected of [0, 2]) {
      const r = K.cullKey({ key: 'Tab', ctrlKey, metaKey, altKey: false, shiftKey }, { mac: false, focus: true, typing: false, applying: false, sets: true, tray, selected, canUndo: true, canRedo: true });
      assert.equal(r, null);
    }
  }
  // and the table never lists Tab
  assert.ok(!JSON.stringify(K.KEY_SHEET).includes('Tab'));
});

test('typing in a field never triggers a review key, for every key of the table', () => {
  const base = { mac: false, focus: true, applying: false, sets: true, tray: 2, selected: 3, canUndo: true, canRedo: true };
  const events = [];
  for (const key of ['k', 'x', 'b', 'e', 'v', 'n', 'u', 'U', ' ', 'Escape', '?', ']', '[', 'c']) events.push({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: key === 'U' || key === '?' });
  for (const key of ['x', 'v', 'z', 'y', 'Enter']) events.push({ key, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  events.push({ key: 'Z', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }, { key: 'Enter', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true });
  for (const e of events) {
    assert.notEqual(K.cullKey(e, { ...base, typing: false }), null, `${e.key} should be a review key when not typing`);
    assert.equal(K.cullKey(e, { ...base, typing: true }), null, `${e.key} while typing`);
  }
});

test('every key the table claims is in the cheat sheet, and the sheet claims nothing else', () => {
  const sheet = K.KEY_SHEET.flatMap(([, rows]) => rows.map(([k]) => k)).join(' ');
  for (const k of ['K', 'X', 'B', 'E', 'V', 'N', 'U', 'Space', 'Esc', '⌘X', '⌘V', '⌘↩', '⇧⌘↩', '⌘Z', '⇧⌘Z', '?']) assert.ok(sheet.includes(k), k);
  const en = JSON.parse(readFileSync(new URL('../app/src/locales/en.json', import.meta.url), 'utf8'));
  for (const [group, rows] of K.KEY_SHEET) { assert.ok(group in en, group); for (const [, text] of rows) assert.ok(text in en, text); }
});

test('letter keys work on a layout of non-Latin letters, by the physical key', () => {
  const ctx = { mac: false, focus: true, typing: false, applying: false, sets: true, tray: 0, selected: 0, canUndo: true, canRedo: true };
  const press = (key, code, o = {}) => K.cullKey({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o }, ctx);
  // Russian: л = KeyK, ч = KeyX, и = KeyB, у = KeyE, т = KeyN, г = KeyU, м = KeyV, с = KeyC
  assert.deepEqual([['л', 'KeyK'], ['ч', 'KeyX'], ['и', 'KeyB'], ['у', 'KeyE'], ['м', 'KeyV']].map(([k, c]) => press(k, c)),
    ['keep', 'flip', 'best', 'remove', 'moveMenu']);
  assert.equal(press('т', 'KeyN'), 'split');
  assert.equal(press('г', 'KeyU'), 'mergeNext');
  assert.equal(press('я', 'KeyZ', { ctrlKey: true }), 'undoEdit', 'a chord too');
  assert.equal(K.compareKey({ key: 'л', code: 'KeyK', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), 'keep');
  // a Latin letter is the letter typed, whatever key it is on (Dvorak's K is the V key); symbols are as typed
  assert.equal(press('k', 'KeyV'), 'keep');
  assert.equal(press('r', 'KeyK'), null);
  // the retired keys are not the review's any more
  for (const k of ['a', 'd', 't', 'y', 'p']) assert.equal(press(k, 'Key' + k.toUpperCase()), null, k);
  assert.equal(press('?', 'Slash', { shiftKey: true }), 'cheatSheet');
  assert.equal(press('ф', 'Digit1'), null, 'a local letter on a non-letter key is not ours');
  // negative control: reading only `key`, as before, finds nothing on that layout
  assert.equal('л'.toLowerCase() in { k: 1, x: 1 }, false);
});

test('C is the review\'s own key: App.tsx would take it for the editor\'s compare before the grid saw it', () => {
  assert.ok(K.OWN.has('compare'));
});

test('the lightbox runs the set keys on its photo: N V E U Shift+U, / and Ctrl+K for More', () => {
  const k = (key, o = {}) => K.lightboxKey({ key, code: o.code ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : ''),
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
  assert.deepEqual([k('n'), k('v'), k('e'), k('u'), k('U', { shiftKey: true }), k('/')],
    ['split', 'moveMenu', 'remove', 'mergeNext', 'mergePrev', 'more']);
  assert.equal(k('k', { ctrlKey: true }), 'more');
  assert.equal(k('k', { metaKey: true }), 'more');
  // K, X, B and the arrows stay the lightbox's own; a repeat, Alt or Shift+N run nothing
  assert.deepEqual([k('k'), k('x'), k('b'), k('ArrowLeft'), k('n', { repeat: true }), k('n', { altKey: true }), k('N', { shiftKey: true })],
    [null, null, null, null, null, null, null]);
  // a Russian layout: the physical key says which letter it is
  assert.equal(k('т', { code: 'KeyN' }), 'split');
});
