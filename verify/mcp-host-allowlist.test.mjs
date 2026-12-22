// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// cli/host.ts COMMANDS is the safety boundary of `immage process` and
// `immage mcp`: the page's code in QuickJS can send the engine only what is
// listed there. The engine runs with --no-sidecars, which stops its own
// sidecar writes, but these commands write other files or change a library
// the run does not own, so none may be listed. Engine-free: it reads sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

// listed for the MCP tools, which read the engine's answer and change no file:
// a module's field layout, the tone equalizer's measured boost
const READ_ONLY_FOR_MCP = ['module_schema', 'toneequal_auto'];

// the page code of `immage mcp`
// (app/src/mcp/*.ts is globbed so a new tool file is covered; assistantLive.ts
// is the window host and is scanned once it exists)
const mcpDir = readdirSync(root + 'app/src/mcp').filter((f) => f.endsWith('.ts')).sort().map((f) => `app/src/mcp/${f}`);
const MCP_FILES = ['app/src/cli/mcp.ts', ...mcpDir,
  ...(existsSync(root + 'app/src/assistantLive.ts') ? ['app/src/assistantLive.ts'] : [])];

test('the detector reads the table', () => {
  assert.deepEqual(commandNames("const COMMANDS = {\n  a_b: () => 1,\n  c: ({ x }) =>\n    y(x),\n    nested: 1,\n};"), ['a_b', 'c']);
});

test('host.ts lists none of the commands that write beside the photo or to the app', () => {
  const listed = commandNames(read('app/src/cli/host.ts'));
  assert.ok(listed.includes('open_image') && listed.includes('preview'), 'the table was not read');
  assert.deepEqual(FORBIDDEN.filter((c) => listed.includes(c) && !KEPT_FOR_PROCESS.includes(c)), []);
  assert.deepEqual(KEPT_FOR_PROCESS.filter((c) => !listed.includes(c)), [], 'a kept command is gone: shorten the list');
});

test('what the MCP tools were given is listed, and is read-only', () => {
  const listed = commandNames(read('app/src/cli/host.ts'));
  assert.deepEqual(READ_ONLY_FOR_MCP.filter((c) => !listed.includes(c)), []);
  assert.deepEqual(READ_ONLY_FOR_MCP.filter((c) => FORBIDDEN.includes(c)), []);
});

test('the MCP page code never asks for a command that writes', () => {
  for (const file of MCP_FILES) {
    const src = read(file).replace(/^\s*\/\/.*$/gm, '');
    for (const name of ['save', 'metaSet', 'rasterfileImport', 'rasterfileClear', 'aiObject', 'aiMask', 'aiDepth', 'aiDenoise',
      'lamaRemove', 'lamaApply', 'dtdataSweep', 'spotsFill', 'keywordsSet', 'dataBackup', 'forget', 'removeCopy', 'copy'])
      assert.ok(!new RegExp(`commands\\.${name}\\b`).test(src), `${file} calls commands.${name}`);
    // module presets are only read: loadPresets takes a change as its third argument
    assert.ok(!/loadPresets\([^()]*,[^()]*,/.test(src), `${file} changes a module preset`);
    assert.ok(!/commands\.presets\(/.test(src), `${file} calls commands.presets itself`);
    assert.ok(!/importModulePreset|setModuleOrder|instanceAction/.test(src), `${file} changes the instances or their order`);
  }
});
