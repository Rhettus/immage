#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { readFile, writeFile, mkdir, copyFile, stat, access, realpath, readdir, chmod, rename, mkdtemp, rm, link, symlink, truncate, utimes } from 'node:fs/promises';
import { constants, rmSync, readFileSync, existsSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, resolve, join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppDriver, until, pause } from './support/webdriver.mjs';
import { resolveCases, suites, cases } from './suites.mjs';
import { pathFree, visiblePath } from './support/privacy.mjs';
import { availableMemory } from './support/memory.mjs';
import { diskSnapshot } from './support/disk.mjs';
import { Journal } from './support/journal.mjs';
import { parseProcessStat, sampleProcesses } from './support/process-memory.mjs';
import { implementationFor } from './registry.mjs';
import { benchmarkFilename, parseViewport } from './support/benchmark.mjs';
import { Blocked } from './support/scenario.mjs';
import { createRunAbort, failRunningCase, setUntilAbortSignal } from './support/run-lifecycle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let gitError;
const git = (...args) => {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }
  catch (e) { gitError = e; return 'unknown'; }
};
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('node verify/gui/run.mjs --config verify/gui/local.json [--suite smoke|regressions|controls|crop|workflows|inventory|all | --case NAME[,NAME...]] [--fixture NAME] [--viewport WIDTHxHEIGHT] [--failure-screenshots-only] [--export-fallback format|depth] [--list]');
  process.exit(0);
}
if (args.includes('--list')) {
  console.log(JSON.stringify({ suites, cases: Object.keys(cases) }, null, 2));
  process.exit(0);
}
let configFile = 'verify/gui/local.json', selected = 'smoke', fixtureName = 'configured', expectedViewport = null;
let failureScreenshotsOnly = false, exportFallback = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--config' && args[i + 1]) configFile = args[++i];
  else if (args[i] === '--fixture' && args[i + 1]) fixtureName = args[++i];
  else if (args[i] === '--viewport' && args[i + 1]) expectedViewport = parseViewport(args[++i]);
  else if (args[i] === '--failure-screenshots-only') failureScreenshotsOnly = true;
  else if (args[i] === '--export-fallback' && ['format', 'depth'].includes(args[i + 1])) exportFallback = args[++i];
  else if (['--suite', '--case'].includes(args[i]) && args[i + 1]) selected = args[++i];
  else throw Error(`Unknown argument: ${args[i]}`);
}
const selectedCases = resolveCases(selected);
const generativeRemove = selectedCases.includes('generative-remove');
const generativeRaw = selectedCases.includes('generative-remove-raw');
const generativeCase = generativeRemove || generativeRaw || selectedCases.includes('generative-remove-virtual-copy');
const sharedEnhanceRawCase = selectedCases.includes('shared-enhance-raw');
const removalInPlaceCase = selectedCases.includes('removal-inplace');
const removalInPlaceJpegCase = selectedCases.includes('removal-inplace-jpeg');
const generativeOrt = generativeCase || sharedEnhanceRawCase || removalInPlaceCase || removalInPlaceJpegCase
  ? process.env.DT_ORT_LIBRARY ?? join(root, 'build/_deps/onnxruntime/lib/libonnxruntime.so')
  : null;
if (exportFallback && !selectedCases.includes('export-dng'))
  throw Error('--export-fallback requires --case export-dng');
if (!['configured','landscape','portrait','endpoints','negative','fur','checker','camera-a','camera-b','camera-missing','hostile','retouch-native'].includes(fixtureName)) throw Error('Unknown synthetic fixture');
const id = `${new Date().toISOString().replaceAll(':', '-')}_${git('rev-parse', '--short', 'HEAD')}_${randomUUID().slice(0, 8)}`;
const out = join(root, 'verify/results/gui', id);
await mkdir(out, { recursive: true });
const report = { id, runnerPid: process.pid, status: 'blocked', started: new Date().toISOString(), checkout: root,
  commit: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain'),
  host: hostname(), platform: process.platform, arch: process.arch,
  display: { wayland: process.env.WAYLAND_DISPLAY, x11: process.env.DISPLAY, backend: process.env.XDG_SESSION_TYPE },
  coverage: 'Visible Linux app using system WebKit. Only selected cases are exercised; case status, subchecks, limitations and evidence are recorded below and in report.json.',
  selected, selectedCases, expectedViewport, failureScreenshotsOnly, exportFallbackRequested: exportFallback,
  actions: [], cases: [], errors: [] };
const journal = new Journal(out);
journal.checkpoint(report);
let monitor, monitoring = false, driverStart;
const runAbort = createRunAbort();
let driver, processDriver, lock, logHandle, acquired = false;
const mcpChildren = new Set(); // `immage mcp` processes this run started (t.spawnMcp)
// morfphoto-mirror: a scratch tree on the 9p host share, and (with
// morfphoto-prefs) a private session bus and keychain so a saved API key never
// reaches the user's own.
// Everything here is this run's own: the daemons are its children (each in its
// own process group) and only the one scratch tree and bus folder are removed.
const SCRATCH_PREFIX = '/mnt/mac/.immage-gui-test-';
const BUS_PREFIX = join(tmpdir(), 'immage-gui-bus-');
const mirrorRun = { scratch: null, busDir: null, address: null, children: [] };
// a path is removed only when it is exactly a run's own folder under the prefix
const removable = (path, prefix) => typeof path === 'string' && path.startsWith(prefix) && path.length > prefix.length
  && !path.slice(prefix.length).includes('/') && !path.includes('..');
async function cleanupMirror() {
  for (const child of mirrorRun.children.splice(0)) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  for (const [key, prefix] of [['scratch', SCRATCH_PREFIX], ['busDir', BUS_PREFIX]]) {
    const path = mirrorRun[key];
    if (!path) continue;
    mirrorRun[key] = null;
    if (!removable(path, prefix)) { report.errors.push(`Refused to remove ${path}: not a folder this run made`); continue; }
    // Cleanup must finish after an abort; do not inherit the run's signal here.
    await pause(1500, null); // the app and its engine may still be flushing
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
      report.mirrorCleanup = { ...report.mirrorCleanup, [key]: { path, removed: !(await stat(path).then(() => true, () => false)) } };
    } catch (e) { report.errors.push(`Could not remove ${path}: ${e.message}`); }
  }
  journal.checkpoint(report);
}
// last resort if the runner dies without reaching its cleanup
process.once('exit', () => {
  for (const child of mirrorRun.children) { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
  for (const [key, prefix] of [['scratch', SCRATCH_PREFIX], ['busDir', BUS_PREFIX]])
    if (removable(mirrorRun[key], prefix)) { try { rmSync(mirrorRun[key], { recursive: true, force: true }); } catch {} }
});
function requireHostShare() {
  const mounts = readFileSync('/proc/self/mounts', 'utf8').split('\n').map(l => l.split(' '));
  if (!mounts.some(m => m[1] === '/mnt/mac' && m[2] === '9p'))
    throw new Blocked('morfphoto-mirror needs /mnt/mac to be a 9p mount (the host share used as the network mount)');
}
async function startPrivateKeychain(profile, out) {
  const { open } = await import('node:fs/promises');
  mirrorRun.busDir = await mkdtemp(BUS_PREFIX);
  await chmod(mirrorRun.busDir, 0o700);
  const address = `unix:path=${join(mirrorRun.busDir, 'bus')}`;
  // XDG_RUNTIME_DIR here is the bus folder for the two daemons only; the app keeps its own
  const env = { ...process.env, XDG_RUNTIME_DIR: mirrorRun.busDir, XDG_DATA_HOME: join(profile, 'data'),
    DBUS_SESSION_BUS_ADDRESS: address };
  // a fresh keyring has no default collection, and creating one asks for a
  // password through a prompter. An unencrypted (empty password) default
  // keyring written first opens unlocked without any prompt.
  const keyrings = join(profile, 'data', 'keyrings');
  await mkdir(keyrings, { recursive: true, mode: 0o700 });
  await writeFile(join(keyrings, 'default'), 'immage_gui');
  await writeFile(join(keyrings, 'immage_gui.keyring'),
    '[keyring]\ndisplay-name=immage-gui\nctime=0\nmtime=0\nlock-on-idle=false\nlock-after=false\n', { mode: 0o600 });
  const busLog = await open(join(out, 'private-dbus.log'), 'w'), keyLog = await open(join(out, 'private-keyring.log'), 'w');
  const bus = spawn('dbus-daemon', ['--session', '--nofork', '--print-address=1', `--address=${address}`],
    { env, detached: true, stdio: ['ignore', 'pipe', busLog.fd] });
  mirrorRun.children.push(bus);
  const failed = new Promise((_, no) => { bus.once('error', e => no(new Blocked(`private session bus did not start: ${e.message}`)));
    bus.once('exit', c => no(new Blocked(`private session bus exited at once (${c})`))); });
  const printed = new Promise(yes => bus.stdout.once('data', d => yes(String(d).trim())));
  const said = await Promise.race([printed, failed, pause(5000).then(() => null)]);
  if (!said) throw new Blocked('private session bus did not print its address');
  mirrorRun.address = address;
  // empty password on stdin, then closed: unlocks a fresh login keyring
  const keyring = spawn('gnome-keyring-daemon', ['--foreground', '--components=secrets', '--unlock'],
    { env, detached: true, stdio: ['pipe', keyLog.fd, keyLog.fd] });
  mirrorRun.children.push(keyring);
  let keyringExit = null;
  keyring.once('error', e => { keyringExit = `did not start: ${e.message}`; });
  keyring.once('exit', c => { keyringExit = `exited (${c})`; });
  keyring.stdin.on('error', () => {});
  keyring.stdin.end();
  const owned = () => { try {
    return /boolean true/.test(execFileSync('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus',
      'org.freedesktop.DBus.NameHasOwner', 'string:org.freedesktop.secrets'], { env, encoding: 'utf8', timeout: 3000 }));
  } catch { return false; } };
  const deadline = Date.now() + 15000;
  while (!owned()) {
    if (keyringExit) throw new Blocked(`private keyring daemon ${keyringExit}`);
    if (Date.now() > deadline) throw new Blocked('private keyring daemon never claimed org.freedesktop.secrets on the private bus');
    await pause(250);
  }
  await busLog.close(); await keyLog.close();
  report.privateKeychain = { bus: address, busPid: bus.pid, keyringPid: keyring.pid,
    commands: ['dbus-daemon --session --nofork --print-address=1 --address=<bus>', 'gnome-keyring-daemon --foreground --components=secrets --unlock (empty password on stdin, closed)',
      'an unencrypted default keyring written to <profile>/data/keyrings first'] };
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  const previousFailure = runAbort.error;
  const interruption = Error(`Interrupted by ${signal}`);
  runAbort.abort(previousFailure ?? interruption);
  report.status = 'failure';
  if (previousFailure) report.errors.push(previousFailure.message);
  report.errors.push(interruption.message);
  for (const c of mcpChildren) { try { c.kill('SIGTERM'); } catch {} }
  if (processDriver?.pid) { try { process.kill(-processDriver.pid, 'SIGTERM'); } catch {} }
  await cleanupMirror();
  if (acquired) lock.stdin.end();
  await finishReport();
  process.exit(signal === 'SIGINT' ? 130 : 143);
});
const log = step => { const action = { at: new Date().toISOString(), ...step }; report.actions.push(action); journal.event('action', action); };
const freePort = () => new Promise((yes, no) => {
  const s = createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => yes(p)); });
});
async function memoryPreflight(stage) {
  const snapshot = await availableMemory();
  (report.memoryPreflight ??= []).push({ stage, ...snapshot });
  journal.checkpoint(report);
  if (!snapshot.allowed) throw Error(`GUI launch blocked by memory preflight: ${snapshot.reasons.join('; ')}. No app was launched; do not stop unrelated processes automatically.`);
}
async function diskPreflight(stage) {
  const snapshot = await diskSnapshot('/');
  (report.diskPreflight ??= []).push({ stage, ...snapshot });
  journal.checkpoint(report);
}
async function executable(path) {
  const full = await realpath(resolve(root, path));
  await access(full, constants.X_OK);
  if (!(await stat(full)).isFile()) throw Error(`Not an executable file: ${full}`);
  return full;
}
async function finishReport() {
  if (monitor) clearInterval(monitor);
  failRunningCase(report, runAbort.error ?? Error(report.errors.at(-1) ?? 'GUI run ended before the active case finished.'), journal);
  report.diskFinal = await diskSnapshot('/');
  report.finished = new Date().toISOString();
  journal.checkpoint(report);
  const md = [`# GUI verification: ${report.status}`, '', `Run: ${id}`, '',
    `Checkout: ${report.commit}${report.dirty ? ' (dirty)' : ''}`,
    `Disk available at finish: ${report.diskFinal.availableBytes} bytes on ${report.diskFinal.path}`, '',
    report.coverage, '',
    ...report.cases.flatMap(c => [
      `- ${c.name}: ${c.status}${c.error ? ` — ${c.error}` : ''}`,
      ...c.subchecks.filter(check => check.status === 'failure').map(check => `  - failed subcheck ${check.name}: expected ${check.expected ?? 'pass'}; observed ${check.observed ?? 'failure'}`),
    ]),
    ...report.errors.map(e => `- ${e}`), '', 'Evidence and action log: see report.json and case directories.', ''];
  await writeFile(join(out, 'report.md'), md.join('\n'));
  journal.event('finished', { status: report.status });
  console.log(`${report.status.toUpperCase()}: ${out}/report.md`);
}
try {
  if (gitError) throw Error(`Git metadata is unavailable: ${gitError.message}`);
  if (process.platform !== 'linux') throw Error('This initial runner supports Linux only.');
  await memoryPreflight('before-setup');
  await diskPreflight('before-setup');
  if (!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY) throw Error('A visible desktop is required.');
  const config = JSON.parse(await readFile(resolve(root, configFile), 'utf8'));
  const allowed = ['binary', 'engine', 'tauriDriver', 'nativeDriver', 'fixture', 'binaryRevision', 'negativeRoll'];
  for (const key of Object.keys(config)) if (!allowed.includes(key)) throw Error(`Unsupported configuration key: ${key}`);
  for (const key of ['binary', 'engine', 'tauriDriver', 'nativeDriver', 'fixture'])
    if (typeof config[key] !== 'string' || !config[key]) throw Error(`Missing configuration path: ${key}`);
  const binary = await executable(config.binary), engine = await executable(config.engine);
  const supportedBinary = await realpath(join(root, 'app/src-tauri/target/release/immage'));
  if (binary !== supportedBinary) throw Error('This initial runner supports only this checkout’s release binary; debug and installed builds are blocked to protect shared app state.');
  const tauriDriver = await executable(config.tauriDriver), nativeDriver = await executable(config.nativeDriver);
  const fixture = await realpath(resolve(root, config.fixture));
  if (!(await stat(fixture)).isFile()) throw Error('Fixture must be a file.');
  const bytes = await readFile(fixture), binaryBytes = await readFile(binary);
  for (const path of [binary, engine, tauriDriver, nativeDriver]) {
    const magic = (await readFile(path)).subarray(0, 4);
    if (!magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) throw Error(`Expected a native ELF executable, not a script: ${path}`);
  }
  report.drivers = { tauri: { path: tauriDriver, sha256: hash(await readFile(tauriDriver)) },
    native: { path: nativeDriver, sha256: hash(await readFile(nativeDriver)) },
    installedWebKit: execFileSync('pkg-config', ['--modversion', 'webkit2gtk-4.1'], { encoding: 'utf8' }).trim() };
  report.binary = { path: binary, sha256: hash(binaryBytes), modified: (await stat(binary)).mtime.toISOString(),
    declaredRevision: config.binaryRevision || 'unknown — executable may predate checkout',
    runtime: 'system WebKit (not the CI AppImage)' };
  report.engine = { path: engine, sha256: hash(await readFile(engine)) };
  report.fixture = { name: basename(fixture), sha256: hash(bytes) };
  // flock is held by a live child, so the kernel releases it even after a crash.
  // The lock lives outside the checkout: separate worktrees share the desktop.
  const displayKey = hash(`${process.env.XDG_RUNTIME_DIR}:${process.env.WAYLAND_DISPLAY || process.env.DISPLAY}`).slice(0, 20);
  const lockFile = join(tmpdir(), `immage-gui-${process.getuid()}-${displayKey}.lock`);
  lock = spawn('flock', ['--nonblock', '--exclusive', lockFile, 'sh', '-c', 'printf "locked\\n"; cat >/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'] });
  await new Promise((yes, no) => {
    lock.once('error', no);
    lock.once('exit', code => { if (!acquired) no(Error(`Desktop lock is occupied or unavailable (${code}); no app was launched.`)); });
    lock.stdout.once('data', () => { acquired = true; yes(); });
  });
  report.lock = { path: lockFile, ownerPid: process.pid, machine: hostname(), run: id };
  const profile = join(out, 'profile'), fixtures = join(out, 'fixtures');
  // Linux Edit In discovery reads fixed paths below HOME. Give the Add
  // Program and Plugins Preferences cases a disposable home; XDG
  // data/config/cache/state stay isolated for every case, and the real home
  // is never written or scanned by these cases.
  const isolatedHome = selectedCases.some(name => ['edit-in-plugin-add', 'edit-in-plugin-prefs', 'first-export-walkthrough'].includes(name)) ? join(out, 'home') : null;
  if (isolatedHome) await mkdir(isolatedHome, { recursive: true });
  await mkdir(fixtures);
  for (const part of ['data', 'config', 'cache', 'state']) await mkdir(join(profile, part), { recursive: true });
  let copiedFixture = join(fixtures, basename(fixture));
  if (selectedCases.includes('shared-cache-prefs')) {
    const { LOCAL_STORAGE_FILE } = await import('./specs/settings-store.mjs');
    const values = join(out, 'seed-cache-limits.json');
    await writeFile(values, JSON.stringify({ 'immage.cacheLimits': JSON.stringify({
      thumbs: 2 * 1024 ** 3, immichThumbs: 512 * 1024 ** 2, immichOriginals: 5 * 1024 ** 3,
    }) }));
    execFileSync('python3', ['-I', join(root, 'verify/gui/support/seed-localstorage.py'),
      join(profile, 'data', 'app.immage', 'localstorage', LOCAL_STORAGE_FILE), values], { stdio: 'pipe' });
    const cache = join(profile, 'cache', 'app.immage');
    for (const [file, mib] of [
      ['thumbs/plain.jpg', 2], ['thumbs/edit-fixture.jpg', 3],
      ['morfphoto-offline/offline.jpg', 4], ['immich-thumbs/remote.jpg', 5],
      ['immich-originals/edited/photo.raw', 6], ['immich-originals/edited/photo.raw.xmp', 0],
      ['immich-originals/unedited/photo.raw', 7],
    ]) {
      const path = join(cache, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "");
      await truncate(path, mib * 64 * 1024 ** 2);
    }
  }
  if (selectedCases.includes('startup-restore')) {
    copiedFixture = join(fixtures, 'stairs-to-mountain.jpg');
    await copyFile(join(root, 'app/sample/stairs-to-mountain.jpg'), copiedFixture);
  } else if (selectedCases.includes('photo-filter')) {
    const ext = basename(fixture).match(/\.[^.]+$/)?.[0] ?? '';
    copiedFixture = join(fixtures, `filter-fixture${ext}`);
    await copyFile(fixture, copiedFixture);
    for (const name of ['notes.txt', 'bad-image.jpg.xmp', 'partial.immage-part', 'document.pdf'])
      await writeFile(join(fixtures, name), 'not a photo');
  } else if (selectedCases.includes('heal-native-forms')) {
    if (selectedCases.some(n => !['startup', 'heal-native-forms'].includes(n)))
      throw Error('heal-native-forms edits a pristine native-sidecar fixture and must run alone (after startup)');
    if (fixtureName !== 'retouch-native')
      throw new Blocked('heal-native-forms requires --fixture retouch-native so the runner generates its disposable TIFF and native XMP');
    try {
      const output = execFileSync('python3', ['-I', join(root, 'verify/gui/support/retouch-native-fixture.py'),
        '--out', fixtures, '--engine', engine], { stdio: 'pipe', encoding: 'utf8', timeout: 180000 });
      const setup = JSON.parse(output.trim().split('\n').at(-1));
      copiedFixture = setup.photo;
      report.retouchNativeFixture = setup;
    } catch (error) {
      throw new Blocked(`heal-native-forms fixture generation failed: ${String(error.stderr ?? error.message).trim()}`);
    }
  } else if (selectedCases.includes('edit-in-program-choosers')) {
    if (selectedCases.some(n => !['startup', 'edit-in-program-choosers'].includes(n)))
      throw Error('edit-in-program-choosers chmods its fixture folder and must run alone (after startup)');
    const { programChooserFixtures } = await import('./specs/edit-in-program-choosers.mjs');
    const setup = await programChooserFixtures({ fixtures, dataDir: join(profile, 'data', 'app.immage'), root });
    copiedFixture = setup.launchFile;
    report.programChooserFixtures = setup.report;
  } else if (selectedCases.includes('edit-in-choice') || selectedCases.includes('edit-in-refresh')) {
    const layered = join(root, 'app/src-tauri/tests/fixtures/layered.tif');
    copiedFixture = join(fixtures, 'layered.tif');
    const readOnly = join(fixtures, 'read-only.TIFF');
    await copyFile(layered, copiedFixture);
    await copyFile(layered, readOnly);
    await chmod(readOnly, 0o444);
    await symlink('layered.tif', join(fixtures, 'alias.tif'));
    // hardlink.tif must share its inode with a partner other than layered.tif:
    // the app refuses Edit Original on any multiply-linked file (b7cd2ba5,
    // single_link) and shows that original-path reason before the shared-version
    // count, so layered.tif itself must keep nlink == 1 for the spec's
    // shared-version inline reason check.
    const hardlinkPartner = join(fixtures, 'hardlink-partner.tif');
    await copyFile(layered, hardlinkPartner);
    await link(hardlinkPartner, join(fixtures, 'hardlink.tif'));
    const editor = join(fixtures, 'test-editor');
    await writeFile(editor, '#!/bin/sh\nprintf "%s\\n" "$1" >> "$0.launches"\n', { mode: 0o700 });
    const data = join(profile, 'data', 'app.immage');
    await mkdir(data, { recursive: true });
    await writeFile(join(data, 'plugins.json'), JSON.stringify([
      { id: 'photocraft', kind: 'photocraft', name: 'PhotoCraft', app: editor },
    ]));
  } else if (selectedCases.includes('dng-thumbnail')) {
    copiedFixture = join(fixtures, 'fallback-preview.dng');
    execFileSync('python3', [join(root, 'verify/gui/support/dng-fixture.py'), copiedFixture], { stdio: 'pipe' });
    report.dngFixture = 'Generated DNG with unsupported main-image compression and a four-color embedded TIFF preview';
  } else if(fixtureName==='configured') await copyFile(fixture, copiedFixture);
  else {
    execFileSync('python3',[join(root,'verify/gui/fixtures.py'),fixtures],{stdio:'pipe'});
    const generated=JSON.parse(await readFile(join(fixtures,'fixtures.json'),'utf8'));
    copiedFixture=join(fixtures,generated[fixtureName].file);
    report.syntheticFixture={name:fixtureName,...generated[fixtureName]};
  }
  // edited-culling-preview: the feature is RAW-only, so two copies of a corpus
  // RAW (never the configured fixture, which may be a JPEG) are the launch photo
  // and its neighbour. It needs the launch file to itself: run it alone.
  if (selectedCases.includes('edited-culling-preview')) {
    if (selectedCases.some(n => !['startup', 'edited-culling-preview'].includes(n)))
      throw Error('edited-culling-preview launches with its own RAW copies and must run alone (after startup)');
    const corpus = join(root, 'benchmarking/corpus');
    const names = await readdir(corpus).catch(() => []);
    const source = names.includes('P6060404.ORF') ? 'P6060404.ORF' : names.find(n => /\.(orf|arw|cr2|rw2)$/i.test(n));
    if (!source) throw new Blocked('edited-culling-preview needs a RAW (*.ORF, *.ARW, *.CR2 or *.RW2) in the local benchmarking/corpus/');
    const ext = source.match(/\.[^.]+$/)[0];
    for (const stem of ['ecp-a', 'ecp-b', 'ecp-c']) await copyFile(join(corpus, source), join(fixtures, stem + ext));
    copiedFixture = join(fixtures, 'ecp-a' + ext);
    report.editedCullingPreviewFixture = { source, copies: ['ecp-a' + ext, 'ecp-b' + ext, 'ecp-c' + ext] };
  }
  // compare-zoom: two unedited RAWs of one camera, A launches and B is its neighbour
  if (selectedCases.includes('compare-zoom')) {
    if (selectedCases.some(n => !['startup', 'compare-zoom'].includes(n)))
      throw Error('compare-zoom launches with its own RAW copies and must run alone (after startup)');
    const { COMPARE_ZOOM_RAWS, COMPARE_ZOOM_COPIES } = await import('./specs/compare-zoom.mjs');
    const corpus = join(root, 'benchmarking/corpus'), have = await readdir(corpus).catch(() => []);
    if (!COMPARE_ZOOM_RAWS.every(n => have.includes(n))) throw new Blocked('compare-zoom needs ' + COMPARE_ZOOM_RAWS.join(' and ') + ' in the local benchmarking/corpus/');
    await rm(copiedFixture, { force: true });
    for (const [i, src] of COMPARE_ZOOM_RAWS.entries()) await copyFile(join(corpus, src), join(fixtures, COMPARE_ZOOM_COPIES[i] + '.ARW'));
    copiedFixture = join(fixtures, COMPARE_ZOOM_COPIES[0] + '.ARW');
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
    report.compareZoomFixture = { sources: COMPARE_ZOOM_RAWS, copies: COMPARE_ZOOM_COPIES.map(n => n + '.ARW') };
  }
  // compare-zoom-sizes: one picture twice, A full size and B resized small; A launches, B is its neighbour
  if (selectedCases.includes('compare-zoom-sizes')) {
    if (selectedCases.some(n => !['startup', 'compare-zoom-sizes'].includes(n)))
      throw Error('compare-zoom-sizes launches with its own JPEG copies and must run alone (after startup)');
    const { COMPARE_SIZES_SOURCE, COMPARE_SIZES_COPIES, COMPARE_SIZES_B_LONG_EDGE } = await import('./specs/compare-zoom-sizes.mjs');
    const src = join(root, 'benchmarking/corpus', COMPARE_SIZES_SOURCE);
    if (!(await access(src).then(() => true, () => false))) throw new Blocked('compare-zoom-sizes needs ' + COMPARE_SIZES_SOURCE + ' in the local benchmarking/corpus/');
    await rm(copiedFixture, { force: true });
    await copyFile(src, join(fixtures, COMPARE_SIZES_COPIES[0]));
    try { execFileSync('magick', [src, '-auto-orient', '-resize', `${COMPARE_SIZES_B_LONG_EDGE}x${COMPARE_SIZES_B_LONG_EDGE}`, '-quality', '90', join(fixtures, COMPARE_SIZES_COPIES[1])], { stdio: 'pipe' }); }
    catch { throw new Blocked('compare-zoom-sizes needs ImageMagick (magick) to resize its second photo'); }
    copiedFixture = join(fixtures, COMPARE_SIZES_COPIES[0]);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
    report.compareZoomSizesFixture = { source: COMPARE_SIZES_SOURCE, copies: COMPARE_SIZES_COPIES };
  }
  // negative-roll: five camera RAWs of one color negative roll, from the folder
  // local.json names under negativeRoll, spread across its sorted list and
  // copied WITHOUT sidecars; the originals are never opened. roll-1 launches.
  if (selectedCases.includes('negative-roll')) {
    if (selectedCases.some(n => !['startup', 'negative-roll'].includes(n)))
      throw Error('negative-roll launches with its own RAW copies and must run alone (after startup)');
    if (typeof config.negativeRoll !== 'string' || !config.negativeRoll)
      throw new Blocked('negative-roll needs "negativeRoll" in local.json: an absolute folder of camera-scanned color negative RAWs');
    const roll = resolve(root, config.negativeRoll);
    const names = (await readdir(roll).catch(() => [])).filter(n => /\.(orf|arw|cr2|cr3|nef|rw2|raf|dng)$/i.test(n)).sort();
    if (names.length < 5) throw new Blocked(`negative-roll needs at least 5 RAW files in negativeRoll (${roll}); found ${names.length}`);
    const picked = [0, 1, 2, 3, 4].map(i => names[Math.round(i * (names.length - 1) / 4)]);
    const copies = [];
    for (const [i, source] of picked.entries()) {
      const copy = `roll-${i + 1}${extname(source).toLowerCase()}`;
      await copyFile(join(roll, source), join(fixtures, copy));
      copies.push(copy);
    }
    await rm(copiedFixture, { force: true });
    copiedFixture = join(fixtures, copies[0]);
    report.negativeRollFixture = { sources: picked, copies };
  }
  if (selectedCases.includes('advanced-presets')) {
    await copyFile(join(root, 'verify/gui/support/exposure.dtpreset'), join(fixtures, 'exposure.dtpreset'));
    report.modulePresetFixture = 'Exposure preset from the darktable exporter';
  }
  if (selectedCases.includes('color-profiles')) {
    const { narrowPrinterProfile } = await import('./support/icc.mjs');
    for (const [role, name] of [['in', 'scanner'], ['out', 'working']]) {
      const dir = join(profile, 'data', 'app.immage', 'config', 'color', role);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `immage-test-${name}.icc`), narrowPrinterProfile(`Immage test ${name}`));
    }
    report.colorProfilesFixture = 'Generated RGB matrix ICC files for input and working roles';
  }
  if (selectedCases.includes('agx-presets')) {
    execFileSync('python3', [join(root, 'verify/gui/support/agx-fixture.py'),
      join(profile, 'config', 'darktable', 'data.db')], { stdio: 'pipe' });
    report.agxFixture = 'Generated AgX v8 database: user preset plus excluded builtin and non-AgX rows';
  }
  const pixelMaskCases = ['pixel-mask-select', 'pixel-mask-subtract', 'pixel-mask-persist', 'pixel-mask-darktable'];
  const pixelMask = pixelMaskCases.some(c => selectedCases.includes(c));
  if (selectedCases.includes('ai-mask-paste') || pixelMask) {
    const { cp } = await import('node:fs/promises');
    const model = 'mask-object-sam21-small';
    await cp(join(root,'build/ai-models',model),join(profile,'data','app.immage','models','darktable',model),{recursive:true,dereference:true});
    report.aiMaskModel = model;
    report.aiMaskRuntime = process.env.DT_ORT_LIBRARY ?? 'engine default';
  }
  // mask-match reads a brushed sky with the landscape model, and pastes onto a photo with sky and one without.
  // the Subject model is left out: its run beside the app passes the memory guard on a 12 GB machine, and
  // verify/mask-match-engine.test.mjs covers it
  if (selectedCases.includes('mask-match')) {
    const { cp } = await import('node:fs/promises');
    const { matchPhotos, MATCH_SKY, MATCH_GROUND } = await import('./specs/mask-match.mjs');
    if (report.fixture.name !== 'stairs-to-mountain.jpg') throw new Blocked('mask-match needs app/sample/stairs-to-mountain.jpg');
    for (const model of ['mask-scene-segformer-b2']) {
      const source = join(root, 'build/ai-models', model);
      try { for (const file of ['config.json', 'model.onnx']) await access(join(source, file), constants.R_OK); }
      catch (error) { throw new Blocked(`mask-match needs ${model} in build/ai-models (config.json, model.onnx): ${error.message}`); }
      await cp(source, join(profile, 'data', 'app.immage', 'models', 'darktable', model), { recursive: true, dereference: true });
    }
    matchPhotos(copiedFixture, join(fixtures, MATCH_SKY), join(fixtures, MATCH_GROUND));
  }
  // Face masks: the portrait must be the configured fixture (calibrated to its bytes: the assertions read
  // where the face, lips and corners are), the no-face photo is app/sample/stairs-to-mountain.jpg copied beside it
  // and the model folder is staged like the other masks' models. face-mask-setup runs WITHOUT the model.
  const faceCases = ['face-mask-all', 'face-mask-pick', 'face-mask-none'];
  if (faceCases.some(c => selectedCases.includes(c))) {
    if (selectedCases.includes('face-mask-setup')) throw Error('face-mask-setup needs a profile without the face model: run it in its own launch');
    const portrait = '2a6402981b3568837ca029b32e72d372ab50281d41e827a864b28d1baa43fe5b';
    if (hash(await readFile(copiedFixture)) !== portrait)
      throw new Blocked('the face-mask cases require the calibrated portrait woman_red_hair.jpg (1024x1024, sha256 ' + portrait + ') as the configured fixture: https://raw.githubusercontent.com/yakhyo/face-parsing/main/assets/inputs/woman_red_hair.jpg');
    const model = 'mask-face-parsing', source = join(root, 'build/ai-models', model);
    for (const file of ['config.json', 'model.onnx', 'yunet.onnx'])
      if (!(await stat(join(source, file)).catch(() => null))?.isFile())
        throw new Blocked(`the face-mask cases need ${join('build/ai-models', model, file)}; fetch the face model into build/ai-models first`);
    const { cp } = await import('node:fs/promises');
    await cp(source, join(profile, 'data', 'app.immage', 'models', 'darktable', model), { recursive: true, dereference: true });
    await copyFile(join(root, 'app/sample/stairs-to-mountain.jpg'), join(fixtures, 'no-face.jpg'));
    // the portrait beside itself, for picking one of two faces
    try { execFileSync('magick', [copiedFixture, copiedFixture, '+append', '-quality', '95', join(fixtures, 'two-faces.jpg')], { stdio: 'pipe' }); }
    catch { throw new Blocked('the face-mask cases need ImageMagick (magick) to make two-faces.jpg'); }
    report.faceMaskModel = model;
    report.faceMaskFixtures = { portrait, noFace: 'no-face.jpg (app/sample/stairs-to-mountain.jpg)', twoFaces: 'two-faces.jpg (the portrait twice, side by side)' };
  }
  if (generativeCase) {
    // Each case is calibrated to exact fixture bytes, never an arbitrary
    // configured image. Only the original JPEG case needs the pristine second
    // photo for its stale-reply switch.
    if (generativeRaw) {
      const calibrated = '5fc43fcad2c871e43284fe0134acf91eae2525f1f898f5bc1da8ad1859aa702d';
      if (hash(await readFile(copiedFixture)) !== calibrated)
        throw new Blocked('generative-remove-raw requires the calibrated PC160631.ORF configured fixture');
      report.generativeRemoveFixture = { raw: 'PC160631.ORF', sha256: calibrated,
        objects: [[.894, .397], [.824, .471]] };
    } else {
      const sample = join(root, 'app/sample/stairs-to-mountain.jpg');
      if (hash(await readFile(copiedFixture)) !== hash(await readFile(sample)))
        throw new Blocked('generative-remove cases require app/sample/stairs-to-mountain.jpg as the configured fixture');
      report.generativeRemoveFixture = { sample: 'app/sample/stairs-to-mountain.jpg' };
      if (generativeRemove) {
        const stalePhoto = 'generative-remove-stale.jpg';
        await copyFile(copiedFixture, join(fixtures, stalePhoto));
        report.generativeRemoveFixture.stalePhoto = stalePhoto;
      }
    }

    // The release app reads darktable's models from models/darktable in its
    // isolated app-data folder.
    // Copy both pinned/local packages into that profile; never download or use
    // the user's model directory. DT_ORT_LIBRARY defaults to this build's ORT
    // only for this case and an explicit environment selection still wins.
    const { cp } = await import('node:fs/promises');
    const required = {
      lama: ['config.json', 'model.onnx'],
      'mask-object-sam21-small': ['config.json', 'encoder.onnx', 'decoder.onnx'],
    };
    const models = {};
    for (const [model, files] of Object.entries(required)) {
      const source = join(root, 'build/ai-models', model);
      const destination = join(profile, 'data', 'app.immage', 'models', 'darktable', model);
      try {
        for (const file of files) await access(join(source, file), constants.R_OK);
        await cp(source, destination, { recursive: true, dereference: true });
        models[model] = { source, destination, files };
      } catch (error) {
        throw new Blocked(`generative-remove cases need ${model} in build/ai-models (${files.join(', ')}): ${error.message}`);
      }
    }
    try { await access(generativeOrt, constants.R_OK); }
    catch (error) { throw new Blocked(`generative-remove cases need ONNX Runtime at ${generativeOrt}: ${error.message}`); }
    report.generativeRemove = { models, onnxRuntime: generativeOrt,
      runtimeSource: process.env.DT_ORT_LIBRARY ? 'environment' : 'worktree build default' };
  }
  // assistant-mask-ai: only the object model, so that Subject stays missing; without it the case reports Blocked
  if (selectedCases.includes('assistant-mask-ai')) {
    const { cp } = await import('node:fs/promises');
    const model = 'mask-object-sam21-small', source = join(root, 'build/ai-models', model);
    try {
      for (const file of ['config.json', 'encoder.onnx', 'decoder.onnx']) await access(join(source, file), constants.R_OK);
      await cp(source, join(profile, 'data', 'app.immage', 'models', 'darktable', model), { recursive: true, dereference: true });
      report.assistantAiModel = model;
    } catch (error) { report.assistantAiModel = { missing: error.message }; }
  }
  if (selectedCases.includes('batch-denoise')) {
    const ext = extname(copiedFixture);
    if (!/\.(orf|arw|cr2|nef|rw2|dng)$/i.test(ext))
      throw new Blocked('batch-denoise needs a configured Bayer RAW fixture');
    const { cp } = await import('node:fs/promises');
    const model = 'rawdenoise-nind';
    try {
      await cp(join(root, 'build/ai-models', model), join(profile, 'data', 'app.immage', 'models', 'darktable', model),
        { recursive: true, dereference: true });
    } catch (error) {
      throw new Blocked(`batch-denoise needs the pinned rawdenoise-nind model in build/ai-models/: ${error.message}`);
    }
    for (const stem of ['denoise-first', 'denoise-second'])
      await copyFile(copiedFixture, join(fixtures, stem + ext));
    await rm(copiedFixture);
    copiedFixture = join(fixtures, 'denoise-skip.jpg');
    await copyFile(join(root, 'app/sample/stairs-to-mountain.jpg'), copiedFixture);
    report.batchDenoiseFixture = { extension: ext, model };
  }
  if (selectedCases.includes('aidenoise-mode')) {
    if (!/\.(orf|arw|cr2|nef|rw2|dng)$/i.test(extname(copiedFixture)))
      throw new Blocked('aidenoise-mode needs a configured Bayer RAW fixture');
    const { cp } = await import('node:fs/promises');
    const model = 'rawdenoise-nind';
    try {
      await cp(join(root, 'build/ai-models', model), join(profile, 'data', 'app.immage', 'models', 'darktable', model),
        { recursive: true, dereference: true });
    } catch (error) {
      throw new Blocked(`aidenoise-mode needs the pinned rawdenoise-nind model in build/ai-models/: ${error.message}`);
    }
  }
  if (removalInPlaceCase) {
    const ext = extname(copiedFixture);
    if (!/\.(orf|arw|cr2|nef|rw2|dng)$/i.test(ext))
      throw new Blocked('removal-inplace needs a configured Bayer RAW fixture');
    const { cp } = await import('node:fs/promises');
    const models = { 'rawdenoise-nind': ['config.json', 'model_bayer.onnx'], lama: ['config.json', 'model.onnx'] };
    for (const [model, files] of Object.entries(models)) {
      const source = join(root, 'build/ai-models', model);
      try {
        for (const file of files) await access(join(source, file), constants.R_OK);
        await cp(source, join(profile, 'data', 'app.immage', 'models', 'darktable', model),
          { recursive: true, dereference: true });
      } catch (error) {
        throw new Blocked(`removal-inplace needs ${model} in build/ai-models (${files.join(', ')}): ${error.message}`);
      }
    }
    try { await access(generativeOrt, constants.R_OK); }
    catch (error) { throw new Blocked(`removal-inplace needs ONNX Runtime at ${generativeOrt}: ${error.message}`); }
    // the case switches to this copy and back, and previews on it in DNG mode
    await copyFile(copiedFixture, join(fixtures, `removal-second${ext}`));
    report.removalInPlaceFixture = { extension: ext, second: `removal-second${ext}`, models: Object.keys(models), onnxRuntime: generativeOrt };
  }
  if (removalInPlaceJpegCase) {
    const ext = extname(copiedFixture);
    if (!/^\.jpe?g$/i.test(ext))
      throw new Blocked('removal-inplace-jpeg needs a configured JPEG fixture');
    const { cp } = await import('node:fs/promises');
    const source = join(root, 'build/ai-models/lama');
    try {
      for (const file of ['config.json', 'model.onnx']) await access(join(source, file), constants.R_OK);
      await cp(source, join(profile, 'data', 'app.immage', 'models', 'darktable', 'lama'),
        { recursive: true, dereference: true });
    } catch (error) {
      throw new Blocked(`removal-inplace-jpeg needs lama in build/ai-models (config.json, model.onnx): ${error.message}`);
    }
    try { await access(generativeOrt, constants.R_OK); }
    catch (error) { throw new Blocked(`removal-inplace-jpeg needs ONNX Runtime at ${generativeOrt}: ${error.message}`); }
    await copyFile(copiedFixture, join(fixtures, `removal-second${ext}`));
    report.removalInPlaceFixture = { extension: ext, second: `removal-second${ext}`, models: ['lama'], onnxRuntime: generativeOrt };
  }
  if (selectedCases.includes('shared-enhance-raw')) {
    const ext = extname(copiedFixture);
    if (!/\.(orf|arw|cr2|nef|rw2|raf|dng)$/i.test(ext))
      throw new Blocked('shared-enhance-raw needs a configured Bayer or X-Trans RAW fixture');
    const { cp } = await import('node:fs/promises');
    const models = { 'rawdenoise-nind': ['config.json', 'model_bayer.onnx'], lama: ['config.json', 'model.onnx'] };
    for (const [model, files] of Object.entries(models)) {
      const source = join(root, 'build/ai-models', model);
      try {
        for (const file of files) await access(join(source, file), constants.R_OK);
        await cp(source, join(profile, 'data', 'app.immage', 'models', 'darktable', model),
          { recursive: true, dereference: true });
      } catch (error) {
        throw new Blocked(`shared-enhance-raw needs ${model} in build/ai-models (${files.join(', ')}): ${error.message}`);
      }
    }
    try { await access(generativeOrt, constants.R_OK); }
    catch (error) { throw new Blocked(`shared-enhance-raw needs ONNX Runtime at ${generativeOrt}: ${error.message}`); }
    report.sharedEnhanceRaw = { extension: ext, models: Object.keys(models), onnxRuntime: generativeOrt };
  }
  if (selectedCases.includes('pixel-mask-darktable')) {
    // a copy of the launch photo carries an XMP and .dtdata whose mask holds an object darktable made (no Immage
    // recipe); a copy, so that no other case sees that mask
    const object = join(fixtures, 'darktable-object' + extname(copiedFixture));
    await copyFile(copiedFixture, object);
    try { execFileSync('python3', ['-I', join(root, 'verify/gui/support/pixel-object-fixture.py'), object], { stdio: 'pipe' }); }
    catch (e) { throw new Blocked(`pixel-mask-darktable fixture: ${String(e.stderr ?? e.message).trim()}`); }
    report.pixelObjectFixture = 'Sidecars written by verify/gui/support/pixel-object-fixture.py';
  }
  const batchFixtureCase = ['batch-paste', 'ai-mask-paste', 'editing-presets'].find(name => selectedCases.includes(name));
  if (batchFixtureCase || pixelMask) {
    if (batchFixtureCase && !/\.jpe?g$/i.test(copiedFixture)) throw Error(`${batchFixtureCase} requires a JPEG fixture`);
    // the pixel-mask cases only switch photos, so another fixture (fur) gets copies of its own kind;
    // pixel-mask-persist switches to batch-untouched.jpg, so it runs on a JPEG fixture
    const ext = /\.jpe?g$/i.test(copiedFixture) ? '.jpg' : extname(copiedFixture);
    const names = ['batch-target-1', 'batch-target-2', 'batch-untouched'].map(n => n + ext);
    for (const name of names) await copyFile(copiedFixture, join(fixtures, name));
    report.batchFixtures = names;
  }
  if (selectedCases.includes('advanced-sync')) {
    if (!/\.jpe?g$/i.test(copiedFixture)) throw Error('advanced-sync requires a JPEG fixture');
    await copyFile(copiedFixture, join(fixtures, 'advanced-target.jpg'));
  }
  // the Advanced file cards: a second photo for Composite's picker, and a LUT
  // folder whose first file the photo's sidecar already uses (made by a
  // separate headless engine in this run's own folders, before the app starts)
  if (selectedCases.includes('advanced-file-cards')) {
    if (!/\.jpe?g$/i.test(copiedFixture)) throw Error('advanced-file-cards requires a JPEG fixture');
    await copyFile(copiedFixture, join(fixtures, 'advanced-second.jpg'));
    const { prepareLutFixture } = await import('./support/lut-fixture.mjs');
    report.lutFixture = await prepareLutFixture({ engine, work: join(out, 'lut-prep'), folder: join(fixtures, 'luts'), photo: copiedFixture });
  }
  // a second photo to switch to, or to turn beside the open one
  if (['photo-switch', 'grid-hidden-photo', 'match-camera'].some(name => selectedCases.includes(name))) {
    const { secondPhoto } = await import('./specs/photo-switch.mjs');
    await copyFile(copiedFixture, join(fixtures, secondPhoto(basename(copiedFixture))));
  }
  if (selectedCases.includes('look-pad-leave')) {
    const { dragSecond } = await import('./specs/look-pad.mjs');
    await copyFile(copiedFixture, join(fixtures, dragSecond(basename(copiedFixture))));
  }
  if (selectedCases.includes('panel-follows')) {
    const { followsSecond } = await import('./specs/panel-follows.mjs');
    await copyFile(copiedFixture, join(fixtures, followsSecond(basename(copiedFixture))));
  }
  if (selectedCases.includes('quit-saves')) {
    const { quitSecond } = await import('./specs/quit-saves.mjs');
    await copyFile(copiedFixture, join(fixtures, quitSecond(basename(copiedFixture))));
  }
  // a second photo, whose History card has no snapshots of the first's
  if (selectedCases.includes('snapshots'))
    await copyFile(copiedFixture, join(fixtures, `snapshots-second${extname(copiedFixture)}`));
  if (selectedCases.includes('jpeg-preset')) {
    if (!/\.jpe?g$/i.test(copiedFixture)) throw Error('jpeg-preset requires a JPEG fixture');
    for (const name of ['preset-jpeg-1.jpg', 'preset-jpeg-2.jpg']) await copyFile(copiedFixture, join(fixtures, name));
  }
  if (selectedCases.includes('shift-range')) {
    if (!/\.jpe?g$/i.test(copiedFixture)) throw Error('shift-range requires a JPEG fixture');
    for (let i = 1; i <= 8; i++) await copyFile(copiedFixture, join(fixtures, `shift-${i}.jpg`));
  }
  // grid zoom needs enough photos for the grid to scroll: copies of the fixture
  if (selectedCases.includes('grid-zoom')) {
    const { gridZoomFixtures } = await import('./specs/grid-zoom.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of gridZoomFixtures) await copyFile(copiedFixture, join(fixtures, name + ext));
    report.gridZoomFixtures = gridZoomFixtures.length;
  }
  // A scrollable library and a real RAW+JPEG pair for re-entering the grid.
  if (selectedCases.includes('grid-return')) {
    const { gridReturnFixtures, gridReturnPair } = await import('./specs/grid-return.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of gridReturnFixtures) await link(copiedFixture, join(fixtures, name + ext));
    const corpus = join(root, 'benchmarking/corpus');
    const names = await readdir(corpus).catch(() => []);
    const raw = names.includes('P6060404.ORF') ? 'P6060404.ORF' : names.find(name => /\.(orf|arw|cr2|rw2)$/i.test(name));
    if (!raw) throw new Blocked('grid-return needs a RAW photo in benchmarking/corpus/');
    await copyFile(join(corpus, raw), join(fixtures, gridReturnPair + raw.match(/\.[^.]+$/)[0]));
    execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', copiedFixture,
      '-frames:v', '1', '-q:v', '3', join(fixtures, gridReturnPair + '.JPG')], { stdio: 'pipe', timeout: 60000 });
    report.gridReturnFixtures = gridReturnFixtures.length;
  }
  // Search in must stay on the browsed folder after editing: two subfolders with different photos
  if (selectedCases.includes('find-folder-return')) {
    const { findFolderReturnFixtures } = await import('./specs/find-folder-return.mjs');
    report.findFolderReturnFixtures = await findFolderReturnFixtures(fixtures, copiedFixture);
  }
  if (selectedCases.includes('statistics')) {
    const { statisticsFixtures } = await import('./specs/statistics.mjs');
    report.statisticsFixtures = await statisticsFixtures(fixtures, copiedFixture);
  }
  if (selectedCases.includes('justified-layout')) {
    const { justifiedFixtures } = await import('./specs/justified-layout.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of justifiedFixtures) await copyFile(copiedFixture, join(fixtures, name + ext));
    report.justifiedFixtures = justifiedFixtures.length;
  }
  if (selectedCases.includes('grid-timeline')) {
    const { timelineFixtures, timelineDate } = await import('./specs/grid-timeline.mjs');
    // the photo the app opens is the oldest, so the dated ones keep their order
    await utimes(copiedFixture, timelineDate(0), new Date(2022, 5, 1));
    for (const [i, name] of timelineFixtures.entries()) {
      const file = join(fixtures, name + extname(copiedFixture));
      await copyFile(copiedFixture, file);
      await utimes(file, timelineDate(i), timelineDate(i));
    }
  }
  if (['map-view', 'map-one-place', 'geotag-strip', 'geotag-apply', 'geotag-replace'].some(c => selectedCases.includes(c))) {
    const { mapFixtures } = await import('./specs/map-view.mjs');
    report.mapFixtures = await mapFixtures(fixtures, copiedFixture);
    if (selectedCases.includes('map-one-place')) await (await import('./specs/map-geotag.mjs')).onePlaceFixtures(fixtures, copiedFixture);
  }
  if (selectedCases.includes('fit-preview')) {
    const { fitPreviewFixtures } = await import('./specs/fit-preview.mjs');
    for (const name of fitPreviewFixtures) await copyFile(copiedFixture, join(fixtures, name + extname(copiedFixture)));
  }
  // a folder of 20,000 photos: hard links to the run's own copy, never the original
  if (selectedCases.includes('large-folder')) {
    const { largeFolderCount, largeFolderName } = await import('./specs/large-folder.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (let i = 0; i < largeFolderCount; i++) await link(copiedFixture, join(fixtures, largeFolderName(i) + ext));
    report.largeFolderFixtures = largeFolderCount;
  }
  // a folder read again after a relaunch: hard links to the run's own copy
  if (selectedCases.includes('grid-return-reading')) {
    const { readingCount, readingName } = await import('./specs/grid-return-reading.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (let i = 0; i < readingCount; i++) await link(copiedFixture, join(fixtures, readingName(i) + ext));
    report.gridReturnReadingFixtures = readingCount;
  }
  if (selectedCases.includes('crop-from-grid-info')) {
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    await copyFile(copiedFixture, join(fixtures, `crop-grid-2${ext}`));
  }
  if (selectedCases.includes('library-menu-rate')) {
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (let i = 1; i <= 3; i++) await copyFile(copiedFixture, join(fixtures, `rate-menu-${i}${ext}`));
  }
  // 0.51.0 Library cases: copies beside the fixture for the transform, batch metadata and Crop-rating cases
  {
    const { release0510Fixtures } = await import('./specs/release-0510.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const [name, stems] of Object.entries(release0510Fixtures))
      if (selectedCases.includes(name)) for (const stem of stems) await copyFile(copiedFixture, join(fixtures, stem + ext));
  }
  if (selectedCases.includes('grid-culling') || selectedCases.includes('grid-culling-controls') || selectedCases.includes('culling-panel') || selectedCases.includes('culling-auto-advance')) {
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (let i = 1; i <= 3; i++) await copyFile(copiedFixture, join(fixtures, `culling-${String(i).padStart(2, '0')}${ext}`));
    report.cullingFixtures = 3;
  }
  if (selectedCases.includes('culling-pair-format')) {
    const corpus = join(root, 'benchmarking/corpus');
    const names = await readdir(corpus).catch(() => []);
    const raw = names.includes('P6060404.ORF') ? 'P6060404.ORF' : names.find(n => /\.(orf|arw|cr2|rw2)$/i.test(n));
    if (!raw) throw new Blocked('culling-pair-format needs a RAW (*.ORF, *.ARW, *.CR2 or *.RW2) in benchmarking/corpus/');
    const ext = raw.match(/\.[^.]+$/)[0].toUpperCase();
    const sampleJpg = join(root, 'app/sample/stairs-to-mountain.jpg');
    for (const stem of ['pair-01', 'pair-02']) {
      await copyFile(join(corpus, raw), join(fixtures, stem + ext));
      await copyFile(sampleJpg, join(fixtures, stem + '.JPG'));
    }
    await copyFile(join(corpus, raw), join(fixtures, 'solo-03' + ext));
    report.cullingPairFormatFixtures = { raw, pairs: [`pair-01${ext}`, `pair-02${ext}`], solo: `solo-03${ext}` };
  }
  // auto-cull: sharp copies and two blurred copies (ffmpeg's gblur) so a run has something to reject as blurry.
  // Every run also groups look-alikes, and a photo in a set is rejected as a duplicate, never as blurry
  // (cull_plan.rs), so each blurred copy is also turned (flipped, inverted) until it looks like no other photo
  if (selectedCases.includes('auto-cull-learning')) {
    // Seed an already useful model, then exercise new reviews through the app.
    const cull = join(profile, 'data', 'app.immage', 'cull');
    await mkdir(cull, { recursive: true });
    execFileSync('python3', ['-I', '-c', `
import json
import sqlite3
import sys

with sqlite3.connect(sys.argv[1]) as db:
    db.executescript("""
        CREATE TABLE learning_state (id INTEGER PRIMARY KEY, generation INTEGER NOT NULL);
        INSERT INTO learning_state VALUES (1, 0);
        CREATE TABLE learning_examples (
            ordinal INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE,
            set_key TEXT NOT NULL, active INTEGER NOT NULL, example TEXT NOT NULL
        );
        PRAGMA user_version = 1;
    """)
    for i in range(48):
        key = f'{i:032x}'
        example = dict(key=key, session=1000 + i, at=i, version='learn-v2/culling-v7-immage',
                       merit=[0.81, 0.8], x=[[0] * 7, [2, 2, 2, 2, 1, 0, 1]], planned=0, chosen=1)
        db.execute("INSERT INTO learning_examples (token, set_key, active, example) VALUES (?, ?, 1, ?)",
                   (f'gui:{i}', key, json.dumps(example)))
`, join(cull, 'learning.sqlite')], { stdio: 'pipe' });
  }
  if (selectedCases.includes('auto-cull-grid-position')) {
    const { gridPositionFillers } = await import('./specs/auto-cull-grid-position.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of gridPositionFillers) await copyFile(copiedFixture, join(fixtures, name + ext));
    report.gridPositionFillers = gridPositionFillers.length;
  }
  // auto-cull-sets: three sets of look-alikes (copies of the fixture, of one generated pattern and of another) and one
  // photo like none of them (the fixture flipped and inverted)
  if (selectedCases.includes('auto-cull-sets') || selectedCases.includes('auto-cull-sections') || selectedCases.includes('auto-cull-section-drag') || selectedCases.includes('auto-cull-resume') || selectedCases.includes('auto-cull-keywords') || selectedCases.includes('auto-cull-set-marks')) {
    const { SET_PHOTOS, SET_PATTERNS, SET_SINGLE } = await import('./specs/auto-cull-sets.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of SET_PHOTOS) await copyFile(copiedFixture, join(fixtures, name + ext));
    const ffmpeg = args => execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'pipe', timeout: 60000 });
    try {
      for (const { names, source } of SET_PATTERNS) {
        const first = join(fixtures, names[0] + '.jpg');
        ffmpeg(['-f', 'lavfi', '-i', source, '-frames:v', '1', '-q:v', '3', first]);
        for (const name of names.slice(1)) await copyFile(first, join(fixtures, name + '.jpg'));
      }
      ffmpeg(['-i', copiedFixture, '-vf', 'vflip,negate', '-frames:v', '1', '-q:v', '3', join(fixtures, SET_SINGLE + '.jpg')]);
      // auto-cull-section-drag: more photos like none of the others, so No look-alikes scrolls
      if (selectedCases.includes('auto-cull-section-drag')) {
        const { DRAG_SINGLES } = await import('./specs/auto-cull-section-drag.mjs');
        for (const { name, source, filter } of DRAG_SINGLES)
          ffmpeg(['-f', 'lavfi', '-i', source, '-vf', [filter, 'scale=1600:1000:flags=neighbor'].filter(Boolean).join(','), '-frames:v', '1', '-q:v', '3', join(fixtures, name + '.jpg')]);
      }
    } catch (e) {
      throw new Blocked(`auto-cull-sets needs ffmpeg to make its photos (${e.message.split('\n')[0]}); use a JPEG/PNG/TIFF fixture if ffmpeg cannot read this format`);
    }
    report.autoCullSetsFixtures = { photos: SET_PHOTOS.length, patterns: SET_PATTERNS.map(p => p.names.length), single: SET_SINGLE };
    // auto-cull-keywords: each photo's stored CLIP vector is one of the shipped words', so words are offered without a model
    if (selectedCases.includes('auto-cull-keywords')) {
      const { KEYWORD_SEEDS, seedKeywordEmbeddings } = await import('./specs/auto-cull-keywords.mjs');
      const files = await readdir(fixtures);
      const photos = KEYWORD_SEEDS.flatMap(({ word, names }) => files
        .filter(f => names.includes(basename(f, extname(f))) || names === SET_PHOTOS && f === basename(copiedFixture))
        .map(f => ({ path: join(fixtures, f), word })));
      await seedKeywordEmbeddings({ root, cullDir: join(profile, 'data', 'app.immage', 'cull'), photos });
      report.keywordEmbeddings = photos.length;
    }
  }
  // auto-cull-resume: those sets are folder A; folder B, a subfolder, has three copies of the photo
  if (selectedCases.includes('auto-cull-resume')) {
    const { RESUME_SECOND, RESUME_B } = await import('./specs/auto-cull-resume.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    await mkdir(join(fixtures, RESUME_SECOND));
    for (const name of RESUME_B) await copyFile(copiedFixture, join(fixtures, RESUME_SECOND, name + ext));
  }
  if (selectedCases.includes('auto-cull') || selectedCases.includes('auto-cull-apply')
      || selectedCases.includes('auto-cull-learning') || selectedCases.includes('auto-cull-grid-position')
      || selectedCases.includes('auto-cull-leave') || selectedCases.some(name => /^segmented-fit-(de|en|es|fr|it|ja|pt)$/.test(name))) {
    const { SHARP, WIDE, SOFT, NEXT } = await import('./specs/auto-cull.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    const sharp = selectedCases.includes('auto-cull') ? [...SHARP, ...WIDE] : SHARP;
    for (const name of sharp) await copyFile(copiedFixture, join(fixtures, name + ext));
    try {
      const unlike = ['vflip', 'negate'];
      for (const [i, name] of SOFT.entries()) execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', copiedFixture,
        '-vf', `gblur=sigma=12,${unlike[i % unlike.length]}`, '-frames:v', '1', '-q:v', '3', join(fixtures, name + '.jpg')], { stdio: 'pipe', timeout: 60000 });
    } catch (e) {
      throw new Blocked(`auto-cull needs ffmpeg to blur the fixture (${e.message.split('\n')[0]}); use a JPEG/PNG/TIFF fixture if ffmpeg cannot read this format`);
    }
    report.autoCullFixtures = { sharp: sharp.length, soft: SOFT.length };
    if (selectedCases.includes('auto-cull')) {
      const second = join(fixtures, NEXT[0] + '.jpg');
      execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
        'testsrc2=size=1600x1000:rate=1', '-frames:v', '1', '-q:v', '3', second], { stdio: 'pipe', timeout: 60000 });
      await copyFile(second, join(fixtures, NEXT[1] + '.jpg'));
      report.autoCullFixtures.nextSet = NEXT.length;
    }
    // auto-cull-apply: two RAW+JPEG pairs, as a camera writes them (PAIRS.ORF with a .JPG of the same name). Both
    // are copies of one corpus RAW, so they form a set and one pair is a duplicate reject: Apply flags both its files
    if (selectedCases.includes('auto-cull-apply')) {
      const { PAIRS, STARRED_PAIRS, STACK_DENOISE } = await import('./specs/auto-cull-apply.mjs');
      const corpus = join(root, 'benchmarking/corpus');
      const names = await readdir(corpus).catch(() => []);
      const raw = names.includes('P6060404.ORF') ? 'P6060404.ORF' : names.find(n => /\.(orf|arw|cr2|rw2)$/i.test(n));
      if (!raw) throw new Blocked('auto-cull-apply needs a RAW (*.ORF, *.ARW, *.CR2 or *.RW2) in the local benchmarking/corpus/ for its RAW+JPEG pairs');
      const denoise = names.find(n => /\.dng$/i.test(n));
      if (!denoise) throw new Blocked('auto-cull-apply needs a valid DNG in benchmarking/corpus/ for the denoise-stack selector fixture');
      const ext = raw.match(/\.[^.]+$/)[0].toUpperCase();
      for (const stem of [...PAIRS, ...STARRED_PAIRS]) {
        await copyFile(join(corpus, raw), join(fixtures, stem + ext));
        execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', copiedFixture, '-frames:v', '1', '-q:v', '3',
          join(fixtures, stem + '.JPG')], { stdio: 'pipe', timeout: 60000 });
      }
      await copyFile(join(corpus, denoise), join(fixtures, STACK_DENOISE));
      report.autoCullApplyPairs = { raw, pairs: [...PAIRS, ...STARRED_PAIRS].map(s => [s + ext, s + '.JPG']), denoiseFixture: denoise, denoiseOutput: STACK_DENOISE };
    }
  }
  if (selectedCases.includes('library-video')) {
    const { videoFixtureName } = await import('./specs/library-video.mjs');
    execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-filter_threads', '1',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=5',
      '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5',
      '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      '-movflags', '+faststart', join(fixtures, videoFixtureName)], { stdio: 'pipe', timeout: 30000 });
  }
  if (selectedCases.includes('photo-marks')) {
    const ext = extname(copiedFixture);
    for (const name of ['mark-a', 'mark-b']) await copyFile(copiedFixture, join(fixtures, name + ext));
  }
  if (selectedCases.includes('thumbnail-backgrounds')) {
    const ext = extname(copiedFixture);
    for (const name of ['thumb-bg-1', 'thumb-bg-2', 'thumb-bg-3'])
      await copyFile(copiedFixture, join(fixtures, name + ext));
  }
  // These cases need a particular profile failure or a real completed export.
  // Their notices are time-dependent, so each gets a fresh launch by itself.
  for (const name of ['preset-error-copy', 'job-notices']) {
    if (selectedCases.includes(name) && selectedCases.some(n => !['startup', name].includes(n)))
      throw Error(`${name} seeds a time-dependent profile/job fixture and must run alone (after startup)`);
  }
  if (selectedCases.includes('preset-error-copy')) {
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
    report.presetErrorFixture = 'The case makes this isolated runtime directory read-only for a real preset save failure, then restores it';
  }
  if (selectedCases.includes('job-notices')) {
    const dest = join(fixtures, 'job-notice-export');
    await mkdir(dest);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.export': JSON.stringify({ dir: dest, sourceFolder: false, useSubfolder: false,
        conflict: 'unique', askMigrated: true, reveal: false, scope: 'current' }) }, null, 2));
    report.jobNoticeFixture = { dest };
  }
  // Local Library Index only. The Immich-mapping drive-away variant is part of
  // the user's excluded Immich integration scope and is not seeded here.
  if (selectedCases.includes('library-index')) {
    if (selectedCases.some(n => !['startup', 'library-index'].includes(n)))
      throw Error('library-index needs a fresh catalog and must run alone (after startup)');
    const { libraryIndexFixtures } = await import('./specs/library-index.mjs');
    const paths = await libraryIndexFixtures(fixtures, copiedFixture);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.catalog': JSON.stringify({ autoIndex: false }),
      'immage.library': JSON.stringify({ folders: [fixtures, paths.second, paths.gamma], expanded: [] }) }, null, 2));
    report.libraryIndexFixtures = { root: paths.root, second: paths.second, gamma: paths.gamma,
      first: paths.first, small: paths.small, bulk: paths.bulk, bulkCount: paths.bulkCount };
  }
  if (selectedCases.includes('keyword-selection')) {
    const { KEYWORD_FIXTURES } = await import('./specs/release-0490.mjs');
    for (const name of KEYWORD_FIXTURES) await copyFile(copiedFixture, join(fixtures, name + extname(copiedFixture)));
  }
  if (selectedCases.includes('pick-flag')) await copyFile(copiedFixture, join(fixtures, `unpicked${extname(copiedFixture)}`));
  if (selectedCases.includes('history-row-actions')) {
    // Seed one saved edit on the disposable photo before launch. The GUI case
    // only measures the History buttons and does not need to edit the photo.
    const work = join(out, 'history-prep');
    await mkdir(work, { recursive: true });
    const input = [
      { cmd: 'open', path: copiedFixture },
      { cmd: 'set', op: 'exposure', enabled: true, params: { exposure: 0.25 } },
      { cmd: 'save' },
    ].map(request => JSON.stringify(request)).join('\n') + '\n';
    const output = execFileSync(engine, ['--core', '--configdir', join(work, 'config'), '--cachedir', join(work, 'cache'),
      '--conf', 'opencl=false', '--conf', 'resourcelevel=0'], {
      input, timeout: 60000, encoding: 'utf8', env: { ...process.env, XDG_DATA_HOME: join(work, 'data') },
    });
    const replies = output.trim().split('\n').map(line => JSON.parse(line)).filter(reply => !('tag' in reply));
    if (replies.length < 3 || replies.some(reply => reply.ok === false)) throw Error('Could not seed the History fixture');
    await access(`${copiedFixture}.xmp`);
  }
  // Local Find over the Library Index: a never-opened subfolder with a good
  // copy and two corrupt-header copies judged by their valid sidecars. The
  // cases add it to the index through the visible Folders row themselves.
  if (selectedCases.includes('local-search-index') || selectedCases.includes('find-missing')) {
    const { libraryIndexSearchFixtures } = await import('./specs/local-search.mjs');
    report.libraryIndexSearchFixtures = await libraryIndexSearchFixtures(fixtures, copiedFixture);
    if (selectedCases.includes('local-search-index')) {
      const runtime = join(profile, 'data', 'app.immage');
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, 'settings.json'), JSON.stringify({
        'immage.tour.done': '1',
        'immage.catalog': JSON.stringify({ autoIndex: false }),
      }, null, 2));
    }
  }
  // find-ranges: three copies of a sample that differ in exposure settings and focal length
  if (selectedCases.includes('find-ranges')) {
    const { rangeFixtures, writeWithExif } = await import('./support/exif-fixture.mjs');
    for (const { name, ...settings } of rangeFixtures)
      await writeWithExif(join(root, 'app/sample/stairs-to-mountain.jpg'), join(fixtures, name), settings);
    report.findRangeFixtures = rangeFixtures;
  }
  // find-ranges-exposure: only its own three photos are in the folder, so each range's result is exact
  if (selectedCases.includes('find-ranges-exposure')) {
    const { exposureFixtures, writeWithExif } = await import('./support/exif-fixture.mjs');
    await rm(copiedFixture);
    for (const { name, size, ...settings } of exposureFixtures) {
      const sized = join(out, `sized-${name}`);
      try { execFileSync('magick', [join(root, 'app/sample/stairs-to-mountain.jpg'), '-resize', `${size}!`, sized], { stdio: 'pipe' }); }
      catch { throw new Blocked('find-ranges-exposure needs ImageMagick (magick) to size its photos'); }
      await writeWithExif(sized, join(fixtures, name), settings);
      await rm(sized);
    }
    copiedFixture = join(fixtures, exposureFixtures[0].name);
    report.exposureRangeFixtures = exposureFixtures;
  }
  // marks-in-stack: a RAW+JPEG pair, with Stack RAW+JPEG pairs on
  if (selectedCases.includes('marks-in-stack')) {
    const isRaw = n => /\.(orf|arw|cr2|cr3|nef|raf|rw2)$/i.test(n);
    const corpus = join(root, 'benchmarking/corpus');
    const found = (await readdir(corpus).catch(() => [])).find(isRaw);
    const raw = isRaw(copiedFixture) ? copiedFixture : found && join(corpus, found);
    if (!raw) throw new Blocked('marks-in-stack needs a RAW: a configured RAW fixture or one in benchmarking/corpus/');
    const pair = ['stack-01' + extname(raw).toUpperCase(), 'stack-01.JPG'];
    await copyFile(raw, join(fixtures, pair[0]));
    await copyFile(join(root, 'app/sample/stairs-to-mountain.jpg'), join(fixtures, pair[1]));
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1', 'immage.stackPairs': '1' }, null, 2));
    report.stackMarkFixtures = { source: basename(raw), pair };
  }
  // dng-stacks*: RAWs, a JPEG and DNGs the headless engine made from them, with stacking on
  if (selectedCases.some(n => n.startsWith('dng-stacks'))) {
    const { dngStackFixtures } = await import('./specs/dng-stacks.mjs');
    report.dngStackFixtures = await dngStackFixtures(selectedCases.find(n => n.startsWith('dng-stacks')), fixtures, root, join(out, 'dng-prep'));
    if (report.dngStackFixtures.blocked) throw new Blocked(`dng-stacks ${report.dngStackFixtures.blocked}`);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1', 'immage.stackPairs': '1' }, null, 2));
  }
  // ai-models-moved: models where releases before 0.53.0 kept them, loose in `models`
  let stagedModels;
  if (selectedCases.includes('ai-models-moved')) {
    const { cp } = await import('node:fs/promises');
    const models = join(profile, 'data', 'app.immage', 'models');
    stagedModels = {};
    for (const [model, files] of Object.entries({ 'mask-object-sam21-small': ['config.json', 'encoder.onnx', 'decoder.onnx'],
      lama: ['config.json', 'model.onnx'] })) {
      try {
        for (const file of files) await access(join(root, 'build/ai-models', model, file), constants.R_OK);
        await cp(join(root, 'build/ai-models', model), join(models, model), { recursive: true, dereference: true });
      } catch (error) {
        throw new Blocked(`ai-models-moved needs ${model} in build/ai-models (${files.join(', ')}): ${error.message}`);
      }
      stagedModels[model] = {};
      for (const file of files) {
        const { ino, size } = await stat(join(models, model, file));
        stagedModels[model][file] = { ino, size };
      }
    }
    report.movedModelsFixture = { stagedIn: 'data/app.immage/models', models: Object.keys(stagedModels) };
  }
  // rasterfile-loaded: the photo's sidecars already hold an imported raster mask (written by a
  // separate headless engine in this run's own folders, before the app starts)
  let rasterFixture;
  if (selectedCases.includes('rasterfile-loaded')) {
    const { prepareRasterFixture } = await import('./support/raster-fixture.mjs');
    rasterFixture = await prepareRasterFixture({ engine, work: join(out, 'raster-prep'), photo: copiedFixture });
    report.rasterFixture = rasterFixture;
  }
  // find-live: copies of the fixture, one of which the case rates
  if (selectedCases.includes('find-live') || selectedCases.includes('find-no-clip') || selectedCases.includes('find-missing')) {
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (let i = 1; i <= 3; i++) await copyFile(copiedFixture, join(fixtures, `find-${String(i).padStart(2, '0')}${ext}`));
  }
  // open-failure-recovery: two more good copies and a truncated one (made from
  // the run's own copy, never the original), so a failed open sits between opens
  if (selectedCases.includes('open-failure-recovery')) {
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of ['open-b', 'open-c']) await copyFile(copiedFixture, join(fixtures, name + ext));
    const whole = await readFile(copiedFixture);
    // a raw loses its tail past 100 KB; a small JPEG is cut to its first 64 bytes, before the frame header, so no decoder can open it
    const keep = /\.(jpe?g|png|tiff?)$/i.test(ext) ? 64 : 100 * 1024;
    await writeFile(join(fixtures, `open-bad${ext}`), whole.subarray(0, Math.min(keep, Math.floor(whole.length / 2))));
    report.openFailureFixtures = { good: ['open-b' + ext, 'open-c' + ext], truncated: `open-bad${ext}`, keptBytes: Math.min(keep, Math.floor(whole.length / 2)) };
  }
  // grid-culling-priority: many copies so thumbnails are still pending when the lightbox opens
  if (selectedCases.includes('grid-culling-priority')) {
    const { priorityFixtures } = await import('./specs/grid-culling.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of priorityFixtures) await copyFile(copiedFixture, join(fixtures, name + ext));
    report.cullingPriorityFixtures = priorityFixtures.length;
  }
  // moving photos by drag: copies beside the fixture, and folders to drop on
  if (selectedCases.includes('move-photos') || selectedCases.includes('move-copy')) {
    const { moveFixtures } = await import('./specs/move-photos.mjs');
    report.moveFixtures = { ext: await moveFixtures(fixtures, copiedFixture),
      files: ['move-a', 'move-b', 'move-c', 'dest/inner/', 'clash/move-b (other content)', 'clash/move-c (identical)'] };
  }
  // move options: raw+JPEG pairs (and the stacking preference), dated JPEGs, destination folders
  if (['move-companions', 'move-subfolders'].some(n => selectedCases.includes(n))) {
    const { moveOptionFixtures } = await import('./specs/move-options.mjs');
    report.moveOptionFixtures = await moveOptionFixtures(fixtures, root,
      { companions: selectedCases.includes('move-companions'), subfolders: selectedCases.includes('move-subfolders') });
    if (selectedCases.includes('move-companions')) {
      const runtime = join(profile, 'data', 'app.immage');
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1', 'immage.stackPairs': '1' }, null, 2));
    }
  }
  // export-subfolders: dated JPEGs, and the export destination seeded in the saved export settings
  // (the native folder chooser is never operated)
  if (selectedCases.includes('export-subfolders')) {
    const { exportSubfolderFixtures } = await import('./specs/export-subfolders.mjs');
    const dest = await exportSubfolderFixtures(fixtures, root);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.export': JSON.stringify({ dir: dest, conflict: 'unique', askMigrated: true }) }, null, 2));
    report.exportSubfolderFixtures = { dest, dated: ['dated-a.jpg', 'dated-b.jpg'] };
  }
  // export-hdr: an empty export destination seeded in the saved export settings (no native chooser)
  if (selectedCases.includes('export-hdr')) {
    const { exportHdrFixtures } = await import('./specs/export-hdr.mjs');
    const dest = await exportHdrFixtures(fixtures);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.export': JSON.stringify({ dir: dest, conflict: 'unique', askMigrated: true }) }, null, 2));
    report.exportHdrFixtures = { dest };
  }
  let crossFolderTarget = null;
  if (selectedCases.includes('move-folders')) {
    const { folderMoveFixtures } = await import('./specs/move-folders.mjs');
    await folderMoveFixtures(fixtures, copiedFixture);
    if ((await stat(tmpdir())).dev !== (await stat(fixtures)).dev) {
      crossFolderTarget = await mkdtemp(join(tmpdir(), 'immage-folder-destination-'));
      const runtime = join(profile, 'data', 'app.immage');
      await mkdir(runtime, { recursive: true });
      await writeFile(join(runtime, 'settings.json'), JSON.stringify({
        'immage.library': JSON.stringify({ folders: [fixtures, crossFolderTarget], expanded: [fixtures] }),
      }));
      report.folderMoveCrossFilesystem = crossFolderTarget;
    }
  }
  // unmounted-share: nas and local scratch folders beside the fixtures, both
  // seeded as library folders (no Immich mapping: the case sets it live)
  if (selectedCases.includes('unmounted-share')) {
    const { unmountedShareFixtures } = await import('./specs/unmounted-share.mjs');
    const share = await unmountedShareFixtures(fixtures, copiedFixture);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.library': JSON.stringify({ folders: [fixtures, share.nas, share.local], expanded: [] }) }, null, 2));
    report.unmountedShareFixtures = share;
  }
  if (selectedCases.includes('remove-drive')) {
    const { driveFixtures } = await import('./specs/remove-drive.mjs');
    const { share, roots } = await driveFixtures(fixtures, copiedFixture);
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({
      'immage.tour.done': '1',
      'immage.immichPathMap': JSON.stringify({ immich: '/photos', local: share }),
      'immage.library': JSON.stringify({ folders: [fixtures, ...roots], foldedVolumes: [share] }),
    }, null, 2));
  }
  // morfphoto-mirror: photos on a scratch folder of the 9p host share (the network
  // mount), the same names in a plain local twin, both seeded as library folders;
  // the private keychain starts here too, before the app is launched
  let mirrorFixtures = null;
  if (selectedCases.includes('morfphoto-mirror')) {
    if (selectedCases.some(n => !['startup', 'morfphoto-mirror'].includes(n)))
      throw Error('morfphoto-mirror gives the app a private keychain and must run alone (after startup)');
    requireHostShare();
    mirrorRun.scratch = `${SCRATCH_PREFIX}${id}`;
    const { morfphotoMirrorFixtures } = await import('./specs/morfphoto-mirror.mjs');
    try { mirrorFixtures = await morfphotoMirrorFixtures(fixtures, copiedFixture, mirrorRun.scratch); }
    catch (e) { throw new Blocked(`cannot make the scratch folder on /mnt/mac: ${e.message}`); }
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.library': JSON.stringify({ folders: [fixtures, mirrorFixtures.share, mirrorFixtures.twin], expanded: [] }) }, null, 2));
    report.morfphotoMirrorFixtures = { ...mirrorFixtures, created: new Date().toISOString() };
    journal.checkpoint(report);
    await startPrivateKeychain(profile, out);
  }
  if (selectedCases.includes('tethering-preferences')) {
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }));
  }
  // These cases save credentials into the test profile's private keychain.
  if (['morfphoto-prefs', 'tethering-preferences'].some(name => selectedCases.includes(name)) && !mirrorRun.address)
    await startPrivateKeychain(profile, out);
  if (selectedCases.includes('rename-photos')) {
    const { renameFixtures } = await import('./specs/rename-photos.mjs');
    report.renameFixtures = await renameFixtures(fixtures, copiedFixture);
  }
  // the guide's Library grid shot needs a folder of photos: copies of the fixture
  const siteSteps = process.env.SITE_SHOTS?.split(',').map(s => s.trim());
  if (selectedCases.includes('site-shots') && (!siteSteps || siteSteps.some(s => ['library-grid', 'auto-cull-sets'].includes(s)))) {
    const stem = basename(copiedFixture).replace(/\.[^.]+$/, ''), ext = basename(copiedFixture).slice(stem.length);
    const m = stem.match(/^(.*?)(\d+)$/);
    report.gridFixtures = [];
    for (let i = 1; i <= 5; i++) {
      const name = m ? `${m[1]}${String(Number(m[2]) + i).padStart(m[2].length, '0')}${ext}` : `${stem}-${i}${ext}`;
      await copyFile(copiedFixture, join(fixtures, name)); report.gridFixtures.push(name);
    }
  }
  // the Auto Cull shot culls a burst: SITE_BURST is a folder whose raws are
  // copied in beside the fixture (sidecars are left behind)
  if (selectedCases.includes('site-shots') && process.env.SITE_BURST && (!siteSteps || siteSteps.some(s => s.startsWith('auto-cull')))) {
    report.burstFixtures = [];
    for (const name of (await readdir(process.env.SITE_BURST)).filter(n => !/\.xmp$/i.test(n)).sort()) {
      await copyFile(join(process.env.SITE_BURST, name), join(fixtures, name)); report.burstFixtures.push(name);
    }
  }
  // By set: the bundled sample is the photo with no look-alikes
  if (selectedCases.includes('site-shots') && siteSteps?.includes('auto-cull-sets'))
    await copyFile(join(root, 'app/sample/stairs-to-mountain.jpg'), join(fixtures, 'stairs-to-mountain.jpg'));
  // the removal brush's shot needs its models in the isolated profile
  if (selectedCases.includes('site-shots') && (!siteSteps || siteSteps.some(s => ['heal', 'heal-remove'].includes(s)))) {
    const { cp } = await import('node:fs/promises');
    for (const model of ['lama', 'mask-object-sam21-small'])
      await cp(join(root, 'build/ai-models', model), join(profile, 'data', 'app.immage', 'models', 'darktable', model), { recursive: true, dereference: true });
  }
  // the demo's merge segment needs several photos in the folder: DEMO_PHOTOS
  // lists copies to add (comma separated paths), never opened in place
  if (selectedCases.includes('demo') && process.env.DEMO_PHOTOS) {
    report.demoPhotos = [];
    for (const path of process.env.DEMO_PHOTOS.split(',').map(s => s.trim()).filter(Boolean)) {
      await copyFile(resolve(root, path), join(fixtures, basename(path))); report.demoPhotos.push(basename(path));
    }
  }
  // the film cases need the spektrafilm data pack, and the isolated profile
  // has none: copy the installed one in, never the user's folder itself
  if (selectedCases.includes('film') || selectedCases.includes('film-packs')) {
    const { cp } = await import('node:fs/promises');
    const src = join(process.env.XDG_DATA_HOME || join(process.env.HOME, '.local/share'), 'darktable', 'spektrafilm');
    try { await access(join(src, 'packs')); } catch { throw new Blocked('film needs the spektrafilm data pack installed (Film Simulation, Download Film Data)'); }
    await cp(src, join(profile, 'data', 'darktable', 'spektrafilm'), { recursive: true });
    report.filmPack = 'copied from the installed data folder';
    if (selectedCases.includes('film-packs')) await (await import('./specs/film-packs.mjs')).addPack(join(profile, 'data', 'darktable', 'spektrafilm', 'packs'));
  }
  if (selectedCases.includes('people-view')) {
    if (selectedCases.some(n => !['startup', 'people-view'].includes(n)))
      throw Error('people-view scans its fixture folder and right-clicks: it must run alone (after startup)');
    const { peopleFixtures } = await import('./specs/people-view.mjs');
    report.peopleFixtures = await peopleFixtures(root, fixtures, join(profile, 'data', 'app.immage', 'models'));
  }
  // the print case proofs against a made-up printer profile, put among the
  // engine's own (engine/print.c reads config/color/out in its runtime folder)
  if (selectedCases.includes('print')) {
    // the Cells layout needs several photos to select: copies of the fixture
    const stem = basename(copiedFixture).replace(/\.[^.]+$/, ''), ext = basename(copiedFixture).slice(stem.length);
    report.printFixtures = [];
    for (let i = 1; i <= 6; i++) {
      const name = `${stem}-print-${i}${ext}`;
      await copyFile(copiedFixture, join(fixtures, name)); report.printFixtures.push(name);
    }
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { narrowPrinterProfile } = await import('./support/icc.mjs');
    const dir = join(profile, 'data', 'app.immage', 'config', 'color', 'out');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'immage-test-narrow.icc'), narrowPrinterProfile());
    report.printProfile = 'immage-test-narrow.icc, generated';
  }
  // settings-store starts from a profile made by an older build: values in the
  // web view's localStorage and loose one-value files in the data folder. Seeded
  // here, in this run's own profile, before the first launch.
  if (selectedCases.includes('settings-store')) {
    const { SEED, LOCAL_STORAGE_FILE } = await import('./specs/settings-store.mjs');
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    const values = join(out, 'seed-localstorage.json');
    await writeFile(values, JSON.stringify(SEED.localStorage, null, 2));
    execFileSync('python3', ['-I', join(root, 'verify/gui/support/seed-localstorage.py'),
      join(runtime, 'localstorage', LOCAL_STORAGE_FILE), values], { stdio: 'pipe' });
    for (const [name, text] of Object.entries(SEED.loose)) await writeFile(join(runtime, name), text);
    report.settingsStoreSeed = { localStorage: Object.keys(SEED.localStorage), loose: Object.keys(SEED.loose) };
  }
  if (selectedCases.includes('startup-restore')) {
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    const library = { folders: [fixtures], current: fixtures, image: copiedFixture, version: 0,
      expanded: [fixtures], hidden: [], sampled: true, grid: false, recent: [fixtures] };
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({
      'immage.tour.done': '1', 'immage.library': JSON.stringify(library) }, null, 2));
    report.startupRestoreSeed = library;
  }
  if (selectedCases.includes('reset-photo-sidecar')) {
    const { RESET_KEYWORD, RESET_META } = await import('./specs/reset-photo-sidecar.mjs');
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.editedMeta': JSON.stringify(RESET_META), 'immage.editedKeywords': JSON.stringify([RESET_KEYWORD]) }, null, 2));
  }
  if (selectedCases.includes('dng-thumbnail')) {
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
  }
  // jpeg-crop: the configured raw's camera JPEG of the same name, copied beside it
  if (selectedCases.includes('jpeg-crop')) {
    const stem = basename(fixture).replace(/\.[^.]+$/, ''), dir = dirname(fixture);
    const jpeg = (await readdir(dir)).find(n => n.replace(/\.[^.]+$/, '') === stem && /\.jpe?g$/i.test(n));
    if (!/\.(?:cr2|cr3|nef|arw|raf|dng|orf|rw2)$/i.test(fixture) || !jpeg)
      throw new Blocked('jpeg-crop needs a raw fixture with its camera JPEG of the same name beside it');
    await copyFile(join(dir, jpeg), join(fixtures, jpeg));
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
    report.jpegCropPair = { jpeg, sha256: hash(await readFile(join(dir, jpeg))) };
  }
  // compare-pan: two more copies of the photo for Compare's candidate
  if (selectedCases.includes('compare-pan')) {
    const { COMPARE_COPIES } = await import('./specs/compare-pan.mjs');
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    for (const name of COMPARE_COPIES) await copyFile(copiedFixture, join(fixtures, name + ext));
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
  }
  // assistant-window cases: a second photo beside the fixture (a copy, with no sidecar), for the cases
  // that open another photo; the sha-256 of both is in the report. The assistant switch starts off.
  if (selectedCases.some(n => n.startsWith('assistant-'))) {
    const ext = basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '';
    const second = join(fixtures, 'assistant-second' + ext);
    await copyFile(copiedFixture, second);
    report.assistantWindowFixtures = { first: { name: basename(copiedFixture), sha256: hash(await readFile(copiedFixture)) },
      second: { name: basename(second), sha256: hash(await readFile(second)) } };
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
  }
  // new-photo-defaults: a second raw, and a profile seeded with Preferences'
  // Profile = Standard and a New photos preset holding profile AgX Default
  if (selectedCases.includes('new-photo-defaults')) {
    await copyFile(copiedFixture, join(fixtures, 'second-raw' + (basename(copiedFixture).match(/\.[^.]+$/)?.[0] ?? '')));
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
      'immage.newPhotosProfile': '1', 'immage.newPhotosPreset': 'seed:agx-default', 'native.darktable-resources': 'small' }, null, 2));
    await writeFile(join(runtime, 'presets.json'), JSON.stringify({ version: 3, presets: [{ id: 'seed:agx-default',
      name: 'Seeded AgX', group: 'Import', rawOnly: true, values: { profile: 0, lens_profile: 1, lens_ca: 1 } }] }, null, 2));
    report.newPhotoDefaultsSeed = 'Profile Standard (1); New photos preset with profile AgX Default (0)';
  }
  if (selectedCases.includes('library-video')) {
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    const settings = join(runtime, 'settings.json');
    const existing = await readFile(settings, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    await writeFile(settings, JSON.stringify({ ...JSON.parse(existing), 'immage.tour.done': '1' }, null, 2));
  }
  // italian-screens, japanese-screens, portuguese-screens: the isolated profile starts in that language
  const screenLanguage = { 'italian-screens': 'it', 'japanese-screens': 'ja', 'portuguese-screens': 'pt' };
  const screenCase = selectedCases.find(name => screenLanguage[name]);
  if (screenCase) {
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({
      'immage.language': screenLanguage[screenCase], 'immage.tour.done': '1',
    }));
  }
  if (selectedCases.includes('metadata-labels')) {
    if (!/\.jpe?g$/i.test(copiedFixture)) throw Error('The metadata-labels case requires a JPEG fixture.');
    execFileSync('exiftool', ['-overwrite_original', '-FocalLength=25',
      '-FocalLengthIn35mmFormat=50', copiedFixture], { stdio: 'pipe' });
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({
      'immage.language': 'fr', 'immage.tour.done': '1',
    }));
  }
  if (selectedCases.includes('export-dng')) {
    const probeWork = await mkdtemp(join(out, 'export-probe-'));
    const replyPath = join(out, 'export-formats-reply.json');
    execFileSync('python3', ['-I', join(root, 'verify/gui/support/export-formats-probe.py'),
      '--engine', engine, '--work', probeWork, '--output', replyPath], { stdio: 'pipe', timeout: 180000 });
    const reply = JSON.parse(await readFile(replyPath, 'utf8'));
    report.exportFormats = reply;
    const maxima = { avif: [8, 10, 12], heif: [8, 10, 12], exr: [16, 32] };
    const candidates = [];
    for (const [format, depths] of Object.entries(maxima)) {
      const offered = Array.isArray(reply.formats[format]) ? reply.formats[format] : [];
      if (!offered.length) candidates.push({ format, bpp: depths[0], kind: 'format' });
      else for (const bpp of depths.filter(depth => !offered.includes(depth)))
        candidates.push({ format, bpp, kind: 'depth' });
    }
    const seed = exportFallback ? candidates.find(candidate => candidate.kind === exportFallback) : candidates[0];
    if (exportFallback && !seed)
      throw new Blocked(`export-dng --export-fallback ${exportFallback}: the engine reply proves no unavailable ${exportFallback} candidate; refusing to claim that fallback as passed`);
    if (seed) {
      const runtime = join(profile, 'data', 'app.immage');
      await mkdir(runtime, { recursive: true });
      const settingsPath = join(runtime, 'settings.json');
      const existing = JSON.parse(await readFile(settingsPath, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '{}';
        throw error;
      }));
      const saved = existing['immage.export'] ? JSON.parse(existing['immage.export']) : {};
      await writeFile(settingsPath, JSON.stringify({ ...existing, 'immage.tour.done': '1',
        'immage.export': JSON.stringify({ ...saved, format: seed.format, bpp: seed.bpp, askMigrated: true }) }, null, 2));
      report.exportFallbackSeed = seed;
    } else report.exportFallbackSeed = { blocked: 'the engine offers every probed format and depth' };
  }
  let importFixture = null;
  if (selectedCases.includes('import-precull')) {
    const sourceDir = join(fixtures, 'import-card');
    const destDir = join(fixtures, 'import-dest');
    await mkdir(sourceDir, { recursive: true });
    await mkdir(destDir, { recursive: true });
    const corpusDir = join(root, 'benchmarking/corpus');
    const rawNames = ['IMG_2586.CR2', 'IMG_2587.CR2', 'IMG_2588.CR2', 'IMG_2589.CR2'];
    const copied = [];
    for (const raw of rawNames) {
      const srcPath = join(corpusDir, raw);
      if (existsSync(srcPath)) {
        await copyFile(srcPath, join(sourceDir, raw));
        copied.push(raw);
      }
    }
    if (copied.length < 4) {
      for (let i = copied.length; i < 4; i++) {
        const name = `SAMPLE_${i + 1}.JPG`;
        await copyFile(join(root, 'app/sample/stairs-to-mountain.jpg'), join(sourceDir, name));
        copied.push(name);
      }
    }
    importFixture = { source: sourceDir, dest: destDir, files: copied };
  }
  const port = await freePort(); let nativePort = await freePort(); while (nativePort === port) nativePort = await freePort();
  const env = { ...process.env,
    XDG_DATA_HOME: join(profile, 'data'), XDG_CONFIG_HOME: join(profile, 'config'),
    XDG_CACHE_HOME: join(profile, 'cache'), XDG_STATE_HOME: join(profile, 'state'),
    ...(isolatedHome ? { HOME: isolatedHome } : {}),
    DT_ENGINE_BIN: engine, TAURI_WEBVIEW_AUTOMATION: 'true',
    ...(importFixture ? { SDI_AUTOLOAD_SOURCE: importFixture.source, SDI_AUTOLOAD_DEST: importFixture.dest } : {}),
    ...(generativeOrt ? { DT_ORT_LIBRARY: generativeOrt } : {}),
    ...(mirrorRun.address ? { DBUS_SESSION_BUS_ADDRESS: mirrorRun.address } : {}) };
  report.profile = { path: profile, variables: Object.fromEntries(Object.entries(env).filter(([k]) =>
    /^XDG_(DATA|CONFIG|CACHE|STATE)_HOME$/.test(k) || (k === 'HOME' && isolatedHome))) };
  await memoryPreflight('before-launch');
  await diskPreflight('before-launch');
  const { open } = await import('node:fs/promises'); logHandle = await open(join(out, 'driver-app.log'), 'w');
  processDriver = spawn(tauriDriver, ['--port', String(port), '--native-port', String(nativePort), '--native-driver', nativeDriver],
    { cwd: root, env, detached: true, stdio: ['ignore', logHandle.fd, logHandle.fd] });
  let launchError; processDriver.on('error', e => { launchError = e; });
  const sample = async () => {
    if (monitoring || !processDriver.pid) return;
    monitoring = true;
    try {
      const [system, children] = await Promise.all([availableMemory(), sampleProcesses(processDriver.pid,'/proc',driverStart)]);
      driverStart ??= children.processes.find(p=>p.pid===processDriver.pid)?.started;
      const reading = { system, children, case: report.cases.at(-1)?.name ?? 'launch' };
      journal.event('memory', reading);
      report.memory = { last: reading, peakRssSum: Math.max(report.memory?.peakRssSum ?? 0, children.rssSum) };
      journal.checkpoint(report);
      if (system.MemAvailable < 1024 ** 3 || system.swapUsedFraction > .85) {
        const failure = Error('GUI run stopped: available RAM below 1 GiB or swap usage above 85%.');
        journal.event('resource-stop', { error: failure.message });
        runAbort.abort(failure);
        try { process.kill(-processDriver.pid, 'SIGTERM'); } catch {}
      }
      if (driverStart && children.identityLost) {
        const failure = Error('GUI run stopped: tauri-driver process identity was lost; the app/driver exited or the PID was reused.');
        journal.event('driver-identity-lost', { error: failure.message });
        runAbort.abort(failure);
      }
    } catch (error) { journal.event('memory-error', { message: error.message }); }
    finally { monitoring = false; }
  };
  setUntilAbortSignal(runAbort.signal);
  await sample();
  if (runAbort.error) throw runAbort.error;
  monitor = setInterval(sample, 2000);
  driver = new AppDriver(`http://127.0.0.1:${port}`, log);
  await until(async () => { if (launchError) throw launchError; return driver.request('GET', '/status'); }, 'Tauri driver', 15000);
  // the notice about the camera's exposure compensation is answered already, or
  // it would lie over the photo of any case with such a RAW
  if (selectedCases.includes('camera-bias')) {
    // a profile that finished the quick start guide in an earlier version
    const runtime = join(profile, 'data', 'app.immage');
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1' }, null, 2));
  } else {
    const file = join(profile, 'data', 'app.immage', 'settings.json');
    const seeded = await readFile(file, 'utf8').then(JSON.parse, e => { if (e.code === 'ENOENT') return null; throw e; });
    if (seeded) await writeFile(file, JSON.stringify({ 'immage.cameraBiasNotice': 'done', ...seeded }, null, 2));
  }
  await driver.open(binary, selectedCases.some(n => ['startup-restore', 'first-export-walkthrough'].includes(n)) ? undefined : copiedFixture);
  report.capabilities = driver.capabilities;
  await driver.command('POST', '/timeouts', { script: 10000, pageLoad: 15000, implicit: 0 });
  console.log(`Visible app launched; evidence: ${out}`);
  report.status = 'running';
  const prepareViewport = async () => {
    const nativeGate = process.env.IMMAGE_GUI_NATIVE_GATE;
    if ((!expectedViewport && !nativeGate) || report.viewportPrepared) return;
    // External authorized preparation may size only this test app. The runner
    // itself only observes and enforces the requested logical viewport.
    report.preparingViewport = true; journal.checkpoint(report);
    try { await until(async () => {
      await driver.guard();
      const actual = await driver.observe(() => ({ width: innerWidth, height: innerHeight }));
      if (JSON.stringify(actual) !== JSON.stringify(report.viewportPreparation)) {
        report.viewportPreparation = actual; journal.checkpoint(report);
      }
      let nativeWindowPreparation = null;
      if (nativeGate) {
        try { nativeWindowPreparation = JSON.parse(await readFile(nativeGate, 'utf8')); }
        catch { return false; }
        report.nativeWindowPreparation = nativeWindowPreparation;
      }
      return (!expectedViewport || (actual.width === expectedViewport.width && actual.height === expectedViewport.height))
        && (!nativeGate || (!!nativeWindowPreparation
          && actual.width >= (nativeWindowPreparation.minimumViewport?.[0] ?? 0)
          && actual.height >= (nativeWindowPreparation.minimumViewport?.[1] ?? 0)));
    }, expectedViewport ? `prepared viewport ${expectedViewport.width}x${expectedViewport.height}` : 'prepared native window', 30000); }
    catch (error) {
      // Retain app-only evidence if the known main URL/handle still match,
      // even when the viewer disappears during external sizing preparation.
      try {
        const handle = await driver.command('GET', '/window');
        const observation = await driver.observe(() => ({ url: location.href, title: document.title,
          width: innerWidth, height: innerHeight, ready: document.readyState,
          viewer: !!document.querySelector('main.viewer'), text: document.body?.innerText.slice(0, 2000) }));
        if (handle === driver.mainHandle && observation.url === driver.mainUrl) {
          report.viewportFailureObservation = observation;
          if (!await pathFree(driver)) await driver.screenshot(join(out, 'viewport-preparation-failure.png'));
        }
      } catch (capture) { report.viewportCaptureError = capture.message; }
      journal.checkpoint(report);
      throw error;
    }
    report.preparingViewport = false; report.viewportPrepared = true; journal.checkpoint(report);
  };
  // If requested, do not send even the startup Escape/file-open keys until
  // the dedicated native window has reached the externally prepared size.
  await prepareViewport();
  for (const name of selectedCases) {
    // Finish startup/tour/first photo before external sizing. Early sizing can
    // otherwise race the splash/main-window transition and initial layout.
    if (name !== 'startup') await prepareViewport();
    const run = implementationFor(name);
    if (runAbort.error) throw runAbort.error;
    const c = { name, definition: cases[name], status: 'running', measurements: [], subchecks: [], started: new Date().toISOString() };
    report.cases.push(c); journal.event('case-start', { name }); journal.checkpoint(report);
    const caseDir = join(out, name); await mkdir(caseDir);
    const t = { driver, caseDir,
      // `quit`: ends the app itself, given a way to kill this run's own one
      restart: async (between, { restoreLibrary = false, quit } = {}) => {
        // Only this runner's app/session, preserving its isolated profile.
        const viewport = await driver.observe(() => ({ width: innerWidth, height: innerHeight }));
        const closing = (await sampleProcesses(processDriver.pid, '/proc', driverStart)).processes
          .filter(p => !['tauri-driver', 'WebKitWebDriver'].includes(p.name));
        if (quit) await quit({ kill: async () => {
          const wanted = await realpath(binary), mine = [];
          for (const p of closing) try { if (await realpath(`/proc/${p.pid}/exe`) === wanted) mine.push(p); } catch {}
          if (mine.length !== 1) throw Error(`Expected exactly one test app process, found ${mine.length}`);
          const now = parseProcessStat(await readFile(`/proc/${mine[0].pid}/stat`, 'utf8'));
          if (now.started !== mine[0].started) throw Error('Test app process changed before it was stopped');
          process.kill(mine[0].pid, 'SIGKILL');
          journal.event('app-killed', { case: name, pid: mine[0].pid });
        } });
        else await driver.close();
        // DELETE session returns before all of its old engine/webview children
        // have exited. Do not admit another app while those still own RAM.
        await until(async () => (await Promise.all(closing.map(async p => {
          try {
            const stat = await readFile(`/proc/${p.pid}/stat`, 'utf8');
            return parseProcessStat(stat).started !== p.started
              || stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z ');
          } catch (error) {
            if (error.code === 'ENOENT' || error.code === 'ESRCH') return true;
            throw error;
          }
        }))).every(Boolean), 'previous test app processes to exit',
          // quitting may take 15 s for a photo that is opening and as long for the save (quit.rs)
          quit ? 45000 : 15000);
        // the session of an app that ended by itself
        if (quit) await driver.close().catch(() => {});
        driver.mainHandle = null; driver.mainUrl = null;
        if (between) await between();
        await memoryPreflight('before-restart-launch');
        await diskPreflight('before-restart-launch');
        await driver.open(binary, restoreLibrary ? undefined : copiedFixture);
        await driver.command('POST', '/timeouts', { script: 10000, pageLoad: 15000, implicit: 0 });
        await until(async () => {
          try {
            await driver.guard();
            return driver.observe(v => innerWidth === v.width && innerHeight === v.height, viewport);
          } catch { return false; }
        }, 'original test viewport restored after restart', 30000);
        report.viewportPrepared = false;
        journal.event('app-restarted', { case: name });
      },
      // SIGKILL this run's own darktable-engine child (never another process):
      // it must be a descendant of the runner's tauri-driver and its exe must
      // be the configured engine. Exactly one such process, or throw.
      killEngine: async () => {
        const wanted = await realpath(engine);
        const owned = (await sampleProcesses(processDriver.pid, '/proc', driverStart)).processes;
        const matches = [];
        for (const p of owned) {
          try { if (await realpath(`/proc/${p.pid}/exe`) === wanted) matches.push(p); } catch {}
        }
        if (matches.length !== 1) throw Error(`Expected exactly one test engine process, found ${matches.length}`);
        const [victim] = matches;
        // recheck identity just before the signal against PID reuse
        const now = parseProcessStat(await readFile(`/proc/${victim.pid}/stat`, 'utf8'));
        if (now.started !== victim.started) throw Error('Test engine process changed before it was stopped');
        process.kill(victim.pid, 'SIGKILL');
        journal.event('engine-killed', { case: name, pid: victim.pid });
        return victim.pid;
      },
      fixture:{name:fixtureName,generated:fixtureName!=='configured',file:basename(copiedFixture),raw:/\.(?:cr2|cr3|nef|arw|raf|dng|orf|rw2)$/i.test(copiedFixture)},
      sidecars:async()=>Promise.all((await readdir(fixtures)).filter(n=>n.endsWith('.xmp')).map(n=>readFile(join(fixtures,n),'utf8'))),
      sidecarsNamed:async()=>Promise.all((await readdir(fixtures)).filter(n=>n.endsWith('.xmp')).map(async file=>({file,text:await readFile(join(fixtures,file),'utf8')}))),
      // only this run's copied fixture folder and its sidecars: a save into it then fails as on a read-only share
      fixturesWritable:async on=>{ if(on) await chmod(fixtures,0o755); for(const n of (await readdir(fixtures)).filter(n=>n.endsWith('.xmp'))) await chmod(join(fixtures,n),on?0o644:0o444); if(!on) await chmod(fixtures,0o555); journal.event('fixtures-writable',{case:name,on}); },
      // plain file names in this run's own app data folder (app.immage), nothing else
      runtimeFile: file => { if (!/^[A-Za-z0-9._-]+$/.test(file) || file.startsWith('..')) throw Error(`Not a plain file name: ${file}`); return join(profile, 'data', 'app.immage', file); },
      runtimeRead: async function (file) { try { return await readFile(this.runtimeFile(file), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
      stagedModels, rasterFixture, stagedPair: report.stackMarkFixtures?.pair,
      // inode and size of each file of one model, where releases before 0.53.0 kept it and where it is now; null without the folder
      modelFolders: async model => {
        if (!/^[a-z0-9-]+$/.test(model)) throw Error(`Not a model name: ${model}`);
        const read = async dir => {
          const names = await readdir(dir).catch(e => { if (e.code === 'ENOENT') return null; throw e; });
          return names && Object.fromEntries(await Promise.all(names.map(async file => {
            const { ino, size } = await stat(join(dir, file)); return [file, { ino, size }];
          })));
        };
        const models = join(profile, 'data', 'app.immage', 'models');
        return { old: await read(join(models, model)), moved: await read(join(models, 'darktable', model)) };
      },
      engineExportFormats: async () => JSON.parse(await readFile(join(out, 'export-formats-reply.json'), 'utf8')),
      // move one such file into this case's evidence folder (the profile is on the same filesystem)
      runtimeAside: async function (file, to) { const dest = join(caseDir, to); await rename(this.runtimeFile(file), dest); journal.event('runtime-file-moved', { case: name, file, to: dest }); return dest; },
      // `immage mcp` of this same binary, with this run's isolated XDG folders (the app's own `env`), so the
      // only window.json it can find is the test app's. It is the assistant's side of the link, not UI input;
      // the runner ends every one it started when the run ends.
      spawnMcp: (args = []) => {
        const child = spawn(binary, ['mcp', ...args], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
        mcpChildren.add(child); child.once('exit', () => mcpChildren.delete(child));
        journal.event('mcp-spawned', { case: name, pid: child.pid, args });
        return child;
      },
      mcpEnvironment: () => Object.fromEntries(Object.entries(env).filter(([k]) => /^XDG_(DATA|CONFIG|CACHE|STATE)_HOME$/.test(k))),
      // this run's own copied fixture folder and darktable config folder, for cases that add files to them
      fixtureDir: fixtures, importFixture, crossFolderTarget, morfphotoMirror: mirrorFixtures, configDir: join(profile, 'data', 'app.immage', 'config'),
      isolatedHome,
      fixtureFiles:()=>readdir(fixtures), engineLog:()=>readFile(join(profile,'data','app.immage','engine.log'),'utf8'),
      // names in this run's own thumbnail cache folder (cache.rs, XDG_CACHE_HOME/app.immage/thumbs); empty before it exists
      thumbCacheNames: () => readdir(join(profile, 'cache', 'app.immage', 'thumbs')).catch(() => []),
      thumbnailCacheEntry: async (path, version) => {
        if (!path.startsWith(fixtures + '/')) throw Error('Thumbnail probe must use a disposable fixture');
        const cache = join(profile, 'cache', 'app.immage', 'thumbs');
        const key = hash(Buffer.from([path, version, 240, 'srgb'].join('\0'))); // cache.rs known_name
        const name = await readFile(join(cache, key + '.last'), 'utf8').catch(() => '');
        if (!/^[a-f0-9]{64}\.jpg$/.test(name)) return null;
        return stat(join(cache, name)).then(({ ino }) => ino, () => null);
      },
      benchmarkReport: async filename => {
        // Read only the known report folder inside this run's isolated profile.
        // Never follow an arbitrary path supplied by the app's status text.
        const directory = await realpath(join(profile, 'data', 'app.immage', 'benchmarks'));
        const source = await realpath(join(directory, benchmarkFilename(filename)));
        if (dirname(source) !== directory) throw Error('Benchmark report escaped its profile directory');
        const bytes = await readFile(source);
        await writeFile(join(caseDir, 'benchmark.json'), bytes);
        journal.event('benchmark-report', { case: name, file: join(caseDir, 'benchmark.json'), sha256: hash(bytes) });
        return { file: join(caseDir, 'benchmark.json'), report: JSON.parse(bytes) };
      },
      measure: m => { c.measurements.push(m); journal.event('measurement', { case: name, ...m }); journal.checkpoint(report); },
      subcheck: (check, passed, details = {}) => {
        const result = { name: check, status: passed ? 'pass' : 'failure', ...details };
        c.subchecks.push(result); journal.event('subcheck', { case: name, ...result }); journal.checkpoint(report);
        return passed;
    }, evidence: async (label, selector, failure = false) => {
      if (failureScreenshotsOnly && !failure) return;
      const withheld = selector ? await driver.observe(visiblePath, selector) : await pathFree(driver);
      if (withheld) { c.measurements.push({ name: label, screenshot: `withheld: ${withheld}` }); journal.event('screenshot-withheld', { case: name, label }); return; }
      const path = join(caseDir, `${label}.png`);
      if (selector) await driver.screenshotElement(path, selector);
      else await driver.screenshot(path);
      const environment=await driver.observe(()=>({userAgent:navigator.userAgent,viewport:[innerWidth,innerHeight],scale:devicePixelRatio,theme:document.documentElement.className,canvasTheme:document.querySelector('main.viewer')?.className,font:getComputedStyle(document.body).fontFamily,fonts:document.fonts.status}));
      await writeFile(join(caseDir,`${label}.png.json`),JSON.stringify({run:id,case:name,environment:{platform:process.platform,arch:process.arch,webview:report.drivers.installedWebKit,...environment}},null,2)+'\n');
      journal.event('screenshot', { case: name, label });
    } };
    try {
      if (runAbort.error) throw runAbort.error;
      await runAbort.race(run(t));
      if (runAbort.error) throw runAbort.error;
      if (c.finished) throw Error('Case was already finalized during shutdown.');
      const failed = c.subchecks.filter(check => check.status === 'failure');
      if (failed.length) {
        c.status = 'failure'; c.error = `Failed subchecks: ${failed.map(check => check.name).join(', ')}`;
        if (failureScreenshotsOnly) {
          try { await t.evidence('failure', undefined, true); } catch (capture) { c.captureError = capture.message; }
        }
      }
      else c.status = 'pass';
    }
    catch (e) {
      const failure = runAbort.error ?? e;
      if (!c.finished) {
        c.status = failure.name === 'Blocked' ? 'blocked' : 'failure'; c.error = failure.stack;
        try { await t.evidence('failure', undefined, true); } catch (capture) { c.captureError = capture.message; }
      }
      throw failure;
    } finally {
      if (!c.finished) {
        c.finished = new Date().toISOString(); journal.event('case-finished', { name, status: c.status }); journal.checkpoint(report);
      }
    }
  }
  await prepareViewport(); // Also enforce the requirement for startup-only runs.
  // App and engine output must have landed in this run's XDG profile.
  const engineLog = join(profile, 'data', 'app.immage', 'engine.log');
  await access(engineLog);
  report.isolation = { engineLog, fixtureOriginalUnchanged: hash(await readFile(fixture)) === report.fixture.sha256 };
  if (!report.isolation.fixtureOriginalUnchanged) throw Error('Original fixture changed.');
  if (runAbort.error) throw runAbort.error;
  const failedCases = report.cases.filter(c => c.status === 'failure');
  if (failedCases.length) {
    report.status = 'failure';
    report.errors.push(`Failed cases: ${failedCases.map(c => c.name).join(', ')}`);
  } else report.status = 'pass';
} catch (error) {
  if (runAbort.error) report.errors.push(runAbort.error.message);
  if (report.status === 'running') report.status = error.name === 'Blocked' ? 'blocked' : 'failure';
  report.errors.push(error.stack ?? error.message);
} finally {
  if (monitor) clearInterval(monitor);
  if (driver?.session) { try { await driver.close(); } catch (e) { report.errors.push(`Session cleanup: ${e.message}`); if (report.status === 'pass') report.status = 'failure'; } }
  for (const c of mcpChildren) { try { c.kill('SIGTERM'); } catch {} }
  if (processDriver?.pid) { try { process.kill(-processDriver.pid, 'SIGTERM'); } catch {} }
  await cleanupMirror();
  // Content security policy violations (main.rs, csp_violation) fail the run,
  // checked whatever the outcome, so a blocked or failed run still reports them.
  {
    const violations = (await readFile(join(out, 'profile', 'data', 'app.immage', 'webview.log'), 'utf8').catch(() => ''))
      .split('\n').filter(l => l.includes('csp violation'));
    report.cspViolations = violations;
    if (violations.length) {
      report.errors.push(`${violations.length} content security policy violation(s):\n${violations.join('\n')}`);
      report.status = 'failure';
    }
  }
  await logHandle?.close();
  if (acquired) lock.stdin.end();
  await finishReport();
}
process.exitCode = report.status === 'pass' ? 0 : 1;
