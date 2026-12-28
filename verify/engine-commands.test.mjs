// SPDX-License-Identifier: GPL-3.0-or-later
// Every command the Rust layer, the release checks and the benchmarks send to
// the engine must be one engine/main.c answers. Engine-free: it reads sources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (rel) => readFileSync(root + rel, 'utf8');
const ls = (dir, ext) => (existsSync(root + dir) ? readdirSync(root + dir) : [])
  .filter((f) => f.endsWith(ext)).map((f) => dir + f);

// the engine's command names, in file order (duplicates kept). Reads the
// `_commands[]` table and any additional `_read_requests()` routes when main.c
// has one, else the `!g_strcmp0(cmd, "...")` chain in both functions
export function engineCommands(src) {
  const table = src.match(/^static const eng_cmd_t _commands\[\] =[^\n]*\n([\s\S]*?)^\};/m);
  const tableNames = table
    ? [...table[1].matchAll(/^\s*\{\s*"([a-z_0-9]+)"\s*,/gm)].map((m) => m[1])
    : [];
  // _read_requests() repeats the names it routes to threads (and a few
  // `&& json_object_has_member` variants); only names _handle() lacks are new
  const body = (start) => {
    const at = src.indexOf(start);
    assert.ok(at >= 0, `engine/main.c: ${start} not found`);
    return src.slice(at, src.indexOf('\n}\n', at));
  };
  const re = /!g_strcmp0\(\s*cmd\s*,\s*"([a-z_0-9]+)"\s*\)(\s*&&)?/g;
  const readRequests = [...body('static gpointer _read_requests(').matchAll(re)].map((m) => m[1]);
  if (table) return [...tableNames, ...new Set(readRequests.filter((n) => !tableNames.includes(n)))];

  const names = [];
  const guarded = [];
  for (const m of body('static void _handle(').matchAll(re)) (m[2] ? guarded : names).push(m[1]);
  for (const n of guarded) if (!names.includes(n)) names.push(n);
  for (const n of readRequests) if (!names.includes(n)) names.push(n);
  return names;
}

test('engineCommands includes reader-routed commands alongside the table', () => {
  const src = `
static const eng_cmd_t _commands[] =
{
  { "version", _cmd_version, 0 },
};
static gpointer _read_requests(void *data)
{
  if(!g_strcmp0(cmd, "version")) { }
  else if(!g_strcmp0(cmd, "clip_embed") && json_object_has_member(req, "tag")) { }
  else if(!g_strcmp0(cmd, "clip_embed") && json_object_has_member(req, "tag")) { }
}
`;
  assert.deepEqual(engineCommands(src), ['version', 'clip_embed']);
});

test('engineCommands preserves duplicate table entries', () => {
  const src = `
static const eng_cmd_t _commands[] =
{
  { "version", _cmd_version, 0 },
  { "version", _cmd_version, 0 },
};
static gpointer _read_requests(void *data)
{
  if(!g_strcmp0(cmd, "version")) { }
}
`;
  assert.deepEqual(engineCommands(src), ['version', 'version']);
});

test('engineCommands keeps the legacy handler and reader path', () => {
  const src = `
static void _handle(JsonObject *req, FILE *out)
{
  if(!g_strcmp0(cmd, "version")) { }
  else if(!g_strcmp0(cmd, "guarded") && json_object_has_member(req, "tag")) { }
}
static gpointer _read_requests(void *data)
{
  if(!g_strcmp0(cmd, "reader_only")) { }
}
`;
  assert.deepEqual(engineCommands(src), ['version', 'guarded', 'reader_only']);
});

// command names a source file sends: {"cmd": "name"}, { cmd: "name" } and the
// like in Rust, JS and Python, plus the two names Rust picks with an if. with
// `args` beside it, it is a page call that a test's stand-in for Tauri noted
function sentCommands(file, src) {
  if (file.endsWith('.rs')) src = src.replace(/^mod tests \{[\s\S]*$/m, ''); // tests send placeholders
  const names = [...src.matchAll(/["']?\bcmd["']?\s*:\s*["']([a-z_0-9]+)["'](?!\s*,\s*args\b)/g)].map((m) => m[1]);
  if (file.endsWith('.rs')) {
    for (const m of src.matchAll(/let cmd = if \w+ \{ "([a-z_0-9]+)" \} else \{ "([a-z_0-9]+)" \}/g)) names.push(m[1], m[2]);
    for (const m of src.matchAll(/\["cmd"\]\s*=\s*json!\("([a-z_0-9]+)"\)/g)) names.push(m[1]);
  }
  return names;
}

const engineList = engineCommands(read('engine/main.c'));
const engine = new Set(engineList);

// not engine commands: the benchmark edit server's own protocol, and the
// unknown name request-ids.py and hostile-inputs.py send on purpose
const notEngine = new Set(['benchmarking/lib/edits.mjs']);
const deliberate = new Set(['no_such_command']);
const sources = [
  ...ls('app/src-tauri/src/', '.rs'),
  ...ls('verify/', '.mjs').filter((f) => f !== 'verify/engine-commands.test.mjs'),
  ...ls('verify/', '.py'),
  ...ls('benchmarking/', '.mjs'), ...ls('benchmarking/', '.py'), ...ls('benchmarking/lib/', '.mjs'),
];
const sent = new Map(); // name -> files
for (const f of sources) {
  if (notEngine.has(f)) continue;
  for (const n of sentCommands(f, read(f))) {
    if (deliberate.has(n)) continue;
    if (!sent.has(n)) sent.set(n, new Set());
    sent.get(n).add(f);
  }
}

test('engine command list is found', () => {
  assert.ok(engineList.length > 50, `only ${engineList.length} commands found in engine/main.c`);
});

test('engine/main.c names no command twice', () => {
  const dup = engineList.filter((n, i) => engineList.indexOf(n) !== i);
  assert.deepEqual([...new Set(dup)], [], 'engine/main.c: duplicate commands');
});

test('every command sent to the engine exists in engine/main.c', () => {
  const missing = [];
  for (const [n, files] of sent) if (!engine.has(n)) missing.push(`${[...files].join(', ')}: sends "${n}", which engine/main.c does not handle`);
  assert.deepEqual(missing, []);
});

// Tagged::request waits for a reply with its tag. The main loop's replies have
// none, so a command only it answers would leave the caller waiting for good,
// and fail the next ordinary request with "engine reply without rid"
function taggedCommands(src) {
  src = src.replace(/^mod tests \{[\s\S]*$/m, '');
  return [...src.matchAll(/\.request(?:_with_progress)?\(\s*tag\s*,\s*json!\(\{\s*"cmd"\s*:\s*"([a-z_0-9]+)"/g)].map((m) => m[1]);
}

test('a tagged request goes only to a command that replies with its tag', () => {
  const main = read('engine/main.c');
  const at = main.indexOf('static gpointer _read_requests(');
  const routed = new Set([...main.slice(at, main.indexOf('\n}\n', at))
    .matchAll(/!g_strcmp0\(\s*cmd\s*,\s*"([a-z_0-9]+)"\s*\)/g)].map((m) => m[1]));
  const found = ls('app/src-tauri/src/', '.rs').flatMap((f) => taggedCommands(read(f)).map((n) => [f, n]));
  assert.ok(found.length > 5, `only ${found.length} tagged requests found in app/src-tauri/src/`);
  assert.deepEqual(found.filter(([, n]) => !routed.has(n)).map(([f, n]) => `${f}: sends "${n}" tagged`), []);
});

test('engine commands nobody sends (informational)', (t) => {
  const unused = engineList.filter((n) => !sent.has(n));
  t.diagnostic(`${unused.length} of ${engine.size} unsent: ${unused.join(' ')}`);
});

test('LaMa cached ownership and idle sentinel preserve counter and session invariants', () => {
  const body = (src, signature) => {
    const start = src.indexOf(signature);
    assert.ok(start >= 0, `missing ${signature}`);
    const end = src.indexOf('\n}', start);
    assert.ok(end > start, `unterminated ${signature}`);
    return src.slice(start, end);
  };

  const lama = read('engine/lama_remove.c');
  assert.doesNotMatch(lama, /eng_lock\(&export_ai_load_lock/,
    'LaMa model-file I/O must not be covered by the AI load lock');
  assert.doesNotMatch(lama, /dt_ai_env_destroy\(_lr_env\)/,
    'the wrapper environment is process-lifetime');
  assert.match(lama, /__atomic_store_n\(value, now, __ATOMIC_RELEASE\)/);
  assert.match(lama, /_lr_time_set\(&_lr_used, g_get_monotonic_time\(\)\)/);
  assert.match(lama, /void lama_remove_idle_release\(void\)/);
  assert.match(lama, /ort_lama_load\(path\)/);
  assert.match(lama, /ort_lama_run\(_lr_ctx, chw, m1, out_chw\)/);
  assert.doesNotMatch(lama, /dt_ai_load_model\(|dt_ai_run\(/,
    'LaMa must use the Immage-owned session wrapper');

  const ort = read('engine/ort_lama.c');
  assert.match(ort, /dt_conf_get_string\("plugins\/ai\/ort_library_path"\)/);
  assert.match(ort, /g_getenv\("DT_ORT_LIBRARY"\)/);
  const memPattern = ort.indexOf('_ort.api->DisableMemPattern(options)');
  const cpuArena = ort.indexOf('_ort.api->DisableCpuMemArena(options)');
  const createSession = ort.indexOf('_ort.api->CreateSession(_ort.env');
  assert.ok(memPattern >= 0 && cpuArena > memPattern && createSession > cpuArena,
    'both memory options must precede CreateSession');
  assert.match(ort, /CreateCpuMemoryInfo\(OrtDeviceAllocator, OrtMemTypeDefault/);
  assert.doesNotMatch(ort, /CreateCpuMemoryInfo\(OrtArenaAllocator/);
  assert.doesNotMatch(ort, /(?<!f)printf\s*\(|g_print\s*\(|puts\s*\(/,
    'wrapper diagnostics must not write to the stdout protocol');

  const exportSource = read('engine/export.c');
  const start = exportSource.indexOf('else if(!g_strcmp0(cmd, "lama_remove")');
  assert.ok(start >= 0, 'tagged LaMa preview/identity/Apply export branch exists');
  const end = exportSource.indexOf('\n  }', start);
  const branch = exportSource.slice(start, end);
  assert.match(branch, /lama_identity_check_run\(req, b, &err\)/,
    'identity probe uses the same hold-time export owner');
  assert.doesNotMatch(branch, /lama_remove_cleanup\(\);/,
    'successful and failed requests must not destroy the cached context');
  const snapshot = branch.indexOf('library_snapshot_remove(snap);');
  const trim = branch.indexOf('engine_trim_memory();');
  assert.ok(snapshot >= 0 && trim > snapshot,
    'snapshot removal must precede the ordinary job-buffer trim');
  const fullEvict = branch.indexOf('dt_mipmap_cache_evict_at_size(snap, DT_MIPMAP_FULL);');
  const floatEvict = branch.indexOf('dt_mipmap_cache_evict_at_size(snap, DT_MIPMAP_F);');
  assert.ok(fullEvict >= 0 && floatEvict > fullEvict && snapshot > floatEvict,
    'R4 must evict FULL then F float mips before removing the snapshot');
  assert.match(branch.slice(floatEvict, snapshot),
    /fprintf\(stderr, "\[engine\] lama snapshot float cache evicted\\n"\);/,
    'R4 positive eviction evidence must be stderr-only');
  assert.ok(branch.indexOf('lama_remove_activity();') >= 0
    && branch.lastIndexOf('lama_remove_activity();') > trim,
    'export start and end must both record activity');

  const runStart = exportSource.indexOf('void export_run(gpointer data, gpointer user_data)');
  const parserAt = exportSource.indexOf('JsonParser *parser = data;', runStart);
  const prologue = exportSource.slice(runStart, parserAt);
  assert.ok(prologue.trimStart().startsWith('void export_run(gpointer data, gpointer user_data)\n{\n  if(data == &_lama_release_job)'),
    'sentinel pointer equality must be the first statement before parser dereference');
  const sentinelStart = exportSource.indexOf('if(data == &_lama_release_job)');
  const sentinelEnd = exportSource.indexOf('\n  }', sentinelStart);
  const sentinel = exportSource.slice(sentinelStart, sentinelEnd);
  assert.match(sentinel, /g_atomic_int_set\(&_lama_release_queued, 0\)/);
  assert.match(sentinel, /lama_remove_idle_release\(\);/);
  assert.match(sentinel, /return;/);
  assert.doesNotMatch(sentinel, /engine_reply|g_object_unref|export_jobs|JsonParser/);

  const watcher = body(exportSource, 'gpointer export_lama_idle_watch(gpointer data)');
  assert.match(watcher, /eng_lock\(&_export_pool_lock, ENG_LOCK_POOL\)/);
  assert.match(watcher, /g_atomic_int_compare_and_exchange\(&_lama_release_queued, 0, 1\)/);
  assert.match(watcher, /g_thread_pool_push\(export_pool, &_lama_release_job, NULL\)/);
  assert.match(watcher, /g_thread_pool_push\(export_pool, &_lama_release_job, NULL\);\s*fprintf\(stderr, "\[engine\] lama idle sentinel queued\\n"\);/,
    'D2 queued-sentinel evidence must be emitted at the push on stderr');
  assert.doesNotMatch(watcher, /export_queue\(|g_atomic_int_inc\(&export_jobs\)/);
  assert.equal([...exportSource.matchAll(/g_atomic_int_inc\(&export_jobs\)/g)].length, 1,
    'only real parser jobs may increment export_jobs');
  assert.equal([...exportSource.matchAll(/lama_remove_cleanup\(\);/g)].length, 1,
    'export_wait must be the only export.c cleanup call site');

  const main = read('engine/main.c');
  assert.match(main, /dt_conf_set_bool\("cache_disk_backend", FALSE\)/);
  assert.match(main, /dt_conf_set_bool\("cache_disk_backend_full", FALSE\)/,
    'R4 disk-orphan validation relies on both disk backends being disabled');
  assert.match(main, /if\(export_queue\(parser\)\)\s*\{\s*if\(!g_strcmp0\(cmd, "lama_remove"\) \|\| !g_strcmp0\(cmd, "lama_apply"\)\s*\|\| !g_strcmp0\(cmd, "enhance_apply"\) \|\| !g_strcmp0\(cmd, "remove_inplace"\)\)\s*lama_remove_activity\(\);\s*parser = NULL;\s*\}/,
    'reader activity follows successful tagged LaMa preview/Apply/in-place queueing only');
  assert.match(main, /g_thread_new\("lama idle", export_lama_idle_watch, NULL\)/);
  const helper = main.match(/void engine_trim_memory\(void\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(helper, 'platform memory trim helper exists');
  assert.doesNotMatch(helper[1], /_s\b|_trim_pipe|eng_lock/,
    'the shared helper must not touch session state or take engine locks');
  assert.match(helper[1], /malloc_trim\(0\)/);
});
