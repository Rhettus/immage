// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// cli/host.ts COMMANDS is the safety boundary of `immage process` and
// `immage mcp`: the page's code in QuickJS can send the engine only what is
// listed there. The engine runs with --no-sidecars, which stops its own
// sidecar writes, but these commands write other files or change a library
// the run does not own, so none may be listed. Engine-free: it reads sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');

// the names the COMMANDS table of host.ts lists, one per line at its own indent
export function commandNames(src) {
  const start = src.indexOf('const COMMANDS');
  const end = src.indexOf('\n};', start);
  assert.ok(start >= 0 && end > start, 'host.ts has no COMMANDS table');
  return [...src.slice(start, end).matchAll(/^ {2}([a-z_0-9]+):/gm)].map((m) => m[1]);
}

const FORBIDDEN = ['rasterfile_import', 'rasterfile_clear', 'ai_object', 'ai_mask', 'ai_depth', 'ai_denoise',
  'ai_denoise_preview', 'lama_remove', 'lama_apply', 'dtdata_sweep', 'spots_fill', 'keywords_set', 'meta_set',
  'data_backup', 'forget', 'forget_folder', 'remove_copy', 'copy', 'hdr_merge', 'pano_merge', 'save'];

// listed today because `process` needs them: Session.close() sends `save`, and
// runPaste can write a preset's metadata with `meta_set`. Both write the
// private copy's in-memory library only (--no-sidecars). The MCP tools do not
// call them; a new entry here needs a reason, not just a line
const KEPT_FOR_PROCESS = ['meta_set', 'save'];

test('the detector reads the table', () => {
  assert.deepEqual(commandNames("const COMMANDS = {\n  a_b: () => 1,\n  c: ({ x }) =>\n    y(x),\n    nested: 1,\n};"), ['a_b', 'c']);
});

test('host.ts lists none of the commands that write beside the photo or to the app', () => {
  const listed = commandNames(read('app/src/cli/host.ts'));
  assert.ok(listed.includes('open_image') && listed.includes('preview'), 'the table was not read');
  assert.deepEqual(FORBIDDEN.filter((c) => listed.includes(c) && !KEPT_FOR_PROCESS.includes(c)), []);
  assert.deepEqual(KEPT_FOR_PROCESS.filter((c) => !listed.includes(c)), [], 'a kept command is gone: shorten the list');
});

test('the MCP page code never asks for a command that writes', () => {
  const src = read('app/src/cli/mcp.ts').replace(/^\s*\/\/.*$/gm, '');
  for (const name of ['save', 'metaSet', 'rasterfileImport', 'aiObject', 'lamaApply', 'dtdataSweep', 'spotsFill', 'dataBackup'])
    assert.ok(!new RegExp(`commands\\.${name}\\b`).test(src), `mcp.ts calls commands.${name}`);
});
