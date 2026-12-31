// SPDX-License-Identifier: GPL-3.0-or-later
// The Rust layer reaches the engine's main loop without holding up the
// async runtime (AGENTS.md, Threads and blocking): a single request goes
// through AppState::request, which imports cached photos before the engine
// lock and waits for it off the runtime's workers; the lock itself is taken
// only through AppState::engine or crate::blocking. Engine-free: it reads
// sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = 'app/src-tauri/src/';

// code without comments, so a note that names a call is not one
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// Skip block closures only through their matching brace. A following lock
// in the same function still needs its own blocking scope.
function withoutBlockingBodies(text) {
  for (const match of text.matchAll(/crate::blocking\(\|\|\s*(?:-> [^{\n]+)?\{/g)) {
    let depth = 1, end = match.index + match[0].length;
    for (; end < text.length && depth; end++) {
      if (text[end] === '{') depth++;
      if (text[end] === '}') depth--;
    }
    if (!depth) text = text.slice(0, match.index) + ' '.repeat(end - match.index) + text.slice(end);
  }
  return text;
}

// what a Rust source does that these rules forbid
export function blockingUses(name, src) {
  const text = code(src);
  const found = [];
  // one request: AppState::request, which imports first and settles after
  if (/\.engine\(\s*"[^"]*"\s*\)\s*\.request\(/.test(text)) found.push('engine(..).request( instead of request(');
  // the mutex itself (TracedMutex::lock takes the operation; a plain
  // Mutex's lock() takes nothing): only AppState in main.rs, or inside blocking()
  if (name !== 'main.rs') {
    const outside = withoutBlockingBodies(text);
    for (const line of outside.split('\n')) {
      if (/\bengine\.lock\(\s*[^)\s]/.test(line) && !/blocking\(\s*\|\|\s*\w+\.engine\.lock\(/.test(line))
        found.push(`engine.lock( outside blocking(): ${line.trim()}`);
    }
  }
  return found;
}

test('the detector sees a direct request and a bare lock, and ignores comments', () => {
  assert.deepEqual(blockingUses('x.rs', 'state.engine("meta").request(json!({}))'), ['engine(..).request( instead of request(']);
  assert.deepEqual(blockingUses('x.rs', 'state.engine("meta")\n    .request(req)'), ['engine(..).request( instead of request(']);
  assert.equal(blockingUses('x.rs', 'let mut e = state.engine.lock(op, None);').length, 1);
  assert.deepEqual(blockingUses('x.rs', 'let mut e = crate::blocking(|| state.engine.lock(op, None));'), []);
  const block = 'crate::blocking(|| { if ok { state.engine.lock(op, None) } });';
  assert.deepEqual(blockingUses('x.rs', block), []);
  assert.equal(blockingUses('x.rs', block + '\nstate.engine.lock(op, None);').length, 1);
  assert.equal(blockingUses('x.rs', 'crate::blocking(|| work());\nstate.engine.lock(op, None);').length, 1);
  assert.deepEqual(blockingUses('x.rs', '// state.engine("x").request(y)\nstate.request("x", y)'), []);
  assert.deepEqual(blockingUses('main.rs', 'let mut engine = self.engine.lock(operation, None);'), []);
  assert.deepEqual(blockingUses('x.rs', 'engine.lock().unwrap().request(req)'), []);
});

// commands that wait for the system's keyring on the window's event loop, which every non-async command runs on:
// a locked keyring asks the user, and the window would hang meanwhile
export function keyringOnTheLoop(src) {
  const found = [];
  for (const m of code(src).matchAll(/#\[tauri::command\][\s\S]*?\n\}/g)) {
    const [, isAsync, name] = m[0].match(/pub(?:\([^)]*\))?\s+(async\s+)?fn\s+(\w+)/) ?? [];
    if (name && !isAsync && /\b(get_password|set_password|delete_credential)\(|\bentry\(/.test(m[0])) found.push(name);
  }
  return found;
}

test('no command waits for the keyring on the event loop', () => {
  const command = (async, body) => `#[tauri::command]\n#[specta::specta]\npub ${async}fn key(app: AppHandle) -> bool {\n    ${body}\n}\n`;
  assert.deepEqual(keyringOnTheLoop(command('', 'entry(&app)?.get_password().is_ok()')), ['key']);
  assert.deepEqual(keyringOnTheLoop(command('async ', 'entry(&app)?.get_password().is_ok()')), []);
  assert.deepEqual(keyringOnTheLoop(command('', 'true')), []);
  const found = readdirSync(root + dir).filter((f) => f.endsWith('.rs')).flatMap((f) =>
    keyringOnTheLoop(readFileSync(root + dir + f, 'utf8')).map((name) => `${f}: ${name}`));
  assert.deepEqual(found, []);
});

test('the Rust layer reaches the engine without holding up the runtime', () => {
  const found = readdirSync(root + dir).filter((f) => f.endsWith('.rs')).flatMap((f) =>
    blockingUses(f, readFileSync(root + dir + f, 'utf8')).map((u) => `${f}: ${u}`));
  assert.deepEqual(found, []);
});

test('render keeps the engine request and output read inside blocking work', () => {
  const src = code(readFileSync(root + dir + 'session_cmds.rs', 'utf8'));
  const body = src.match(/pub\(crate\) async fn render\([\s\S]*?\n\}/)?.[0] ?? '';
  const start = body.indexOf('crate::blocking(||');
  assert.notEqual(start, -1);
  const open = body.indexOf('{', start);
  assert.notEqual(open, -1);
  let depth = 1;
  let end = open + 1;
  for (; end < body.length && depth > 0; end++) {
    if (body[end] === '{') depth++;
    else if (body[end] === '}') depth--;
  }
  const work = body.slice(open + 1, end - 1);
  for (const operation of ['state.engine.lock(', 'engine.request(req)', 'FrameOutput::append(&state.frame_path']) {
    assert.ok(work.includes(operation), `${operation} must stay inside blocking work`);
  }
  assert.ok(body.indexOf('shared_frame::post') > end, 'shared transport must happen after the engine guard is released');
  assert.ok(body.includes('crate::blocking(|| shared_frame::post('));
  assert.ok(body.includes('crate::blocking(|| shm_frame::write('));
});

// People's commands read or write faces.sqlite, files or the mount table: none of them runs on the window's
// event loop (faces_cmds.rs `blocking`)
export function syncCommands(src) {
  const found = [];
  for (const m of code(src).matchAll(/#\[tauri::command\][\s\S]*?\n\}/g)) {
    const [, isAsync, name] = m[0].match(/pub(?:\([^)]*\))?\s+(async\s+)?fn\s+(\w+)/) ?? [];
    if (name && !isAsync) found.push(name);
  }
  return found;
}

test('every People command runs off the event loop', () => {
  assert.deepEqual(syncCommands('#[tauri::command]\n#[specta::specta]\npub fn faces_x(app: AppHandle) -> u32 {\n    1\n}\n'), ['faces_x']);
  assert.deepEqual(syncCommands('#[tauri::command]\n#[specta::specta]\npub async fn faces_x(app: AppHandle) -> u32 {\n    1\n}\n'), []);
  assert.deepEqual(syncCommands(readFileSync(root + dir + 'faces_cmds.rs', 'utf8')), []);
});
