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
import { createRequire } from 'node:module';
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

const FORBIDDEN = ['rasterfile_import', 'rasterfile_clear', 'ai_denoise',
  'ai_denoise_preview', 'lama_remove', 'lama_apply', 'dtdata_sweep', 'spots_fill', 'keywords_set', 'meta_set',
  'data_backup', 'ai_face', 'ai_faces', 'ai_model_ensure', 'ai_model_reinstall', 'ai_model_download', 'forget', 'forget_folder', 'remove_copy', 'copy', 'hdr_merge', 'pano_merge', 'save'];

// listed today because `process` needs them: Session.close() sends `save`, and
// runPaste can write a preset's metadata with `meta_set`. Both write the
// private copy's in-memory library only (--no-sidecars). The MCP tools do not
// call them; a new entry here needs a reason, not just a line
const KEPT_FOR_PROCESS = ['meta_set', 'save'];

// listed for the MCP tools, which read the engine's answer and change no file:
// a module's field layout, the tone equalizer's measured boost, what the masks
// see at a point
const READ_ONLY_FOR_MCP = ['module_schema', 'toneequal_auto', 'sample'];

// the AI selections, for the MCP mask tools: a model the app already has reads
// the open photo and the reply is traced paths. Without `pixels` and a tag the
// engine stores nothing (ai.c), which the request test below holds
const AI_FOR_MCP = ['ai_mask', 'ai_object', 'ai_depth'];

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

test('a headless AI request never asks the engine to store pixels, whatever it is given', async () => {
  const require = createRequire(new URL('../app/package.json', import.meta.url));
  const { transformSync } = await import(require.resolve('rolldown/experimental'));
  const listed = commandNames(read('app/src/cli/host.ts'));
  assert.deepEqual(AI_FOR_MCP.filter((c) => !listed.includes(c)), []);
  assert.deepEqual(listed.filter((c) => c.startsWith('ai_')), AI_FOR_MCP);
  const sent = [];
  globalThis.__engine = (line) => { sent.push(JSON.parse(line)); return '{"ok":true,"paths":[]}'; };
  const code = transformSync('host.ts', read('app/src/cli/host.ts')).code;
  const { invoke } = await import('data:text/javascript,' + encodeURIComponent(code));
  const extra = { pixels: true, tag: 7, out: '/tmp/x' };
  await invoke('ai_mask', { kind: 'sky', range: null, inset: true, backdrop: true, ...extra });
  await invoke('ai_object', { points: [[0.5, 0.5, 1]], box: null, inset: false, backdrop: null, ...extra });
  await invoke('ai_depth', { size: 256, ...extra });
  assert.deepEqual(sent, [
    { cmd: 'ai_mask', kind: 'sky', inset: true, backdrop: true },
    { cmd: 'ai_object', points: [[0.5, 0.5, 1]], inset: false },
    { cmd: 'ai_depth', size: 256 },
  ]);
});

test('the MCP page code never reaches a model download', () => {
  for (const file of [...MCP_FILES, 'app/src/aiSelect.ts', 'app/src/cli/host.ts']) {
    const code = read(file).replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/aiModelEnsure|aiModelReinstall|aiModelDownload|\bwithModel\b|ai_model_(ensure|reinstall|download)/.test(code),
      `${file} reaches a model download`);
  }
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

// Session's mutating methods, and the batchPaste function that calls several of them.
// Every call in app/src/mcp/*.ts is inside `ctx.mutate(...)`, so a host can wrap an edit
const MUTATORS = ['set', 'setMany', 'setFields', 'setAdvancedEnabled', 'applyPreset', 'setLook', 'setLookAmount',
  'disableOtherToneMappers', 'endBaseline', 'commitBaseline', 'flushEdits', 'turned', 'turnedTo', 'inheritUndo',
  'setSpots', 'setFill', 'setLayers', 'addLayer', 'removeLayer', 'addMask', 'setShapes', 'setLocal', 'setLocalMany',
  'setInvert', 'setOpacity', 'setHidden', 'addMaskModule', 'removeMaskModule', 'setRefine', 'duplicateMask',
  'resetMaskAdjustments', 'setMaskStates', 'setMaskModuleFlags', 'renameMask', 'deleteMask', 'setCustomHsl',
  'resetModules', 'setModuleState', 'setLiquify', 'restoreLiquify', 'restoreAdvanced', 'addModule', 'addNamedModule',
  'switchModule', 'resetAdvanced', 'importModulePreset', 'instanceAction', 'restoreInstances', 'setModuleOrder',
  'pasteAdvanced', 'rgbcurveSetValues', 'bypass', 'compressHistory', 'abandon', 'close'];

// the source with comments and string contents blanked, same length, so offsets
// and parentheses are the code's own
export function blank(src) {
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++; } }
    else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2), stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' '); i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      out += c; i++;
      while (i < src.length && src[i] !== c) { if (src[i] === '\\') { out += ' '; i++; } out += src[i] === '\n' ? '\n' : ' '; i++; }
      out += c; i++;
    } else { out += c; i++; }
  }
  return out;
}

// the [start, end) spans of the arguments of every `mutate(` call
export function mutateSpans(code) {
  const spans = [];
  for (const m of code.matchAll(/\bmutate\s*\(/g)) {
    let depth = 1, i = m.index + m[0].length;
    const start = i;
    while (i < code.length && depth > 0) { if (code[i] === '(') depth++; else if (code[i] === ')') depth--; i++; }
    spans.push([start, i]);
  }
  return spans;
}

export function unguarded(src) {
  const code = blank(src), spans = mutateSpans(code);
  const names = MUTATORS.join('|');
  const calls = [...code.matchAll(new RegExp(`\\b(?:ctx\\s*\\.\\s*)?s\\s*\\.\\s*(${names})\\s*\\(|\\bapplyClip\\s*\\(`, 'g'))];
  return calls.filter((m) => !spans.some(([a, b]) => m.index >= a && m.index < b))
    .map((m) => code.slice(0, m.index).split('\n').length + ': ' + m[0].trim());
}

test('the mutate scan reads formatting and comments', () => {
  assert.deepEqual(unguarded('ctx.mutate(() => s.setMany([["a", 1]]));'), []);
  assert.deepEqual(unguarded('ctx.mutate(() => {\n s.endBaseline();\n  ctx\n .s\n.setFields(a, (b), c);\n});'), []);
  assert.deepEqual(unguarded('s.setMany(x);'), ['1: s.setMany(']);
  assert.deepEqual(unguarded('ctx.s\n  .setLook(a, b);'), ['1: ctx.s\n  .setLook(']);
  assert.deepEqual(unguarded('applyClip(s, c);'), ['1: applyClip(']);
  assert.deepEqual(unguarded('// s.setMany(1)\nconst t = "s.setMany(";\nschemas.set(a, b);'), []);
  assert.deepEqual(unguarded('ctx.mutate(() => 1);\ns.setMany(x);'), ['2: s.setMany(']);
});

test('no Session mutator is called outside ctx.mutate in app/src/mcp', () => {
  for (const file of mcpDir) assert.deepEqual(unguarded(read(file)), [], `${file} changes the Session outside ctx.mutate`);
});
