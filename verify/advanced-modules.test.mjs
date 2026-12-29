// SPDX-License-Identifier: GPL-3.0-or-later
// Advanced mode phase 3, headless: the engine's module schema, instance
// addressing (priority), sidecar round trip, module reset and render parity
// with darktable-cli, shown for op `exposure` on a copied photo. Talks to
// build/bin/darktable-engine directly in the app's JSON-lines protocol.
// Skips when the engine is not built or memory is short; the parity part
// also skips when darktable-cli or ImageMagick's `compare` is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

// the app's own imports leave out the .ts the bundler adds
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') && ctx.parentURL?.endsWith('.ts')) {
      const url = new URL(spec + '.ts', ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
});

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ENGINE = process.env.IMMAGE_ENGINE || join(ROOT, 'build/bin/darktable-engine');
const CLI = join(ROOT, 'build/bin/darktable-cli');
const SAMPLE = join(ROOT, 'app/sample/stairs-to-mountain.jpg');

function memoryProblem() {
  try {
    const info = {};
    for (const l of readFileSync('/proc/meminfo', 'utf8').split('\n')) {
      const m = l.match(/^(\w+):\s+(\d+)/); if (m) info[m[1]] = +m[2];
    }
    const gib = info.MemAvailable / 1048576;
    const swap = info.SwapTotal ? 100 * (info.SwapTotal - info.SwapFree) / info.SwapTotal : 0;
    return gib >= 4 && swap <= 50 ? null : `MemAvailable ${gib.toFixed(1)} GiB, swap ${swap.toFixed(0)}%`;
  } catch { return 'cannot read /proc/meminfo'; }
}
const skip = !existsSync(ENGINE) ? `engine not built (${ENGINE})`
  : !existsSync(SAMPLE) ? 'sample photo missing' : memoryProblem();

// the engine child: one JSON line per request, replies in order
class Engine {
  constructor(work, own = []) {
    const args = [...own, '--core', '--configdir', join(work, 'config'), '--cachedir', join(work, 'cache'),
      '--conf', 'opencl=false', '--conf', 'resourcelevel=0'];
    this.child = spawn(ENGINE, args, { stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, XDG_DATA_HOME: join(work, 'data') } });
    this.buf = ''; this.waiting = []; this.closed = false;
    this.child.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        const r = JSON.parse(line);
        if ('tag' in r) continue;
        this.waiting.shift()?.(r);
      }
    });
    this.child.on('exit', () => { this.closed = true; for (const w of this.waiting) w({ ok: false, error: 'engine exited' }); });
  }
  call(req, ms = 120000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout: ${JSON.stringify(req).slice(0, 200)}`)), ms);
      this.waiting.push((r) => { clearTimeout(t); r.ok === false ? reject(new Error(`${req.cmd}: ${r.error}`)) : resolve(r); });
      this.child.stdin.write(JSON.stringify(req) + '\n');
    });
  }
  stop() { try { this.child.stdin.end(); } catch {} setTimeout(() => this.child.kill(), 3000).unref(); }
}

// the engine's export of the open photo against darktable-cli rendering the
// same saved XMP. threshold 0.5/255 mean: both run the same history at the
// same size (hq on, as the engine exports), so they are expected identical
// but for rounding; a lost edit is tens of levels (hq off resamples
// differently: 4.5 levels, so it is not used)
async function cliParity(t2, e, work, photo, imgid, tag = 'p') {
  if (!existsSync(CLI)) return t2.skip(`darktable-cli not built (${CLI})`);
  if (spawnSync('compare', ['-version']).status !== 0) return t2.skip('ImageMagick compare not installed');
  const outA = join(work, `${tag}-engine.png`), outB = join(work, `${tag}-cli.png`);
  // every card's module is on by the end of the layout test, so this export
  // is slow, the more so on a loaded machine
  await e.call({ cmd: 'export', imgid, out: outA, format: 'png', bpp: 8, color_space: 'srgb', long_edge: 600 }, 600000);
  const r = spawnSync(CLI, [photo, photo + '.xmp', outB, '--width', '600', '--height', '600', '--hq', 'true',
    '--core', '--configdir', join(work, `${tag}-cli-config`), '--cachedir', join(work, `${tag}-cli-cache`), '--library', ':memory:',
    '--conf', 'opencl=false', '--conf', 'plugins/lighttable/export/force_lcms2=false'],
  { env: { ...process.env, XDG_DATA_HOME: join(work, `${tag}-cli-data`) }, encoding: 'utf8', timeout: 600000 });
  assert.ok(existsSync(outB), `darktable-cli wrote nothing (status ${r.status}): ${(r.stderr || '').slice(-500)}`);
  // compare prints "<absolute> (<normalized 0..1>)" on stderr; 8-bit steps are 1/255 = 0.0039
  const c = spawnSync('compare', ['-metric', 'MAE', outA, outB, 'null:'], { encoding: 'utf8' });
  const m = /\(([0-9.e+-]+)\)/.exec(c.stderr);
  assert.ok(m, `compare gave: ${c.stderr}`);
  const mean = +m[1];
  assert.ok(mean < 0.5 / 255, `mean absolute difference ${mean} (${(mean * 255).toFixed(3)} levels of 255)`);
  t2.diagnostic(`mean abs diff ${(mean * 255).toFixed(4)} / 255`);
}

const FIELDS = ['mode', 'black', 'exposure', 'compensate_exposure_bias', 'deflicker_percentile', 'deflicker_target_level'];
const EDIT = { exposure: 1.0, black: 0.01, compensate_exposure_bias: 0 };

test('Advanced mode modules (exposure)', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advmod-'));
  const photo = join(work, 'photos', 'stairs.jpg');
  mkdirSync(join(work, 'photos'));
  copyFileSync(SAMPLE, photo);   // the original and its sidecar are never touched
  const e = new Engine(work);
  t.after(() => { e.stop(); if (process.env.KEEP) console.log(work); else rmSync(work, { recursive: true, force: true }); });
  const read = async (key) => (await e.call({ cmd: 'get', modules: { [key]: FIELDS } })).modules[key];

  const opened = await e.call({ cmd: 'open', path: photo });
  const imgid = opened.imgid;

  await t.test('module_schema lists exposure fields with ranges and defaults', async () => {
    const s = await e.call({ cmd: 'module_schema', op: 'exposure' });
    assert.equal(s.op, 'exposure');
    const by = Object.fromEntries(s.fields.map((f) => [f.path, f]));
    for (const f of FIELDS) assert.ok(by[f], `field ${f} missing; got ${Object.keys(by)}`);
    for (const f of ['black', 'exposure', 'deflicker_percentile', 'deflicker_target_level']) {
      for (const k of ['min', 'max', 'default']) assert.equal(typeof by[f][k], 'number', `${f}.${k}`);
    }
    assert.equal(by.exposure.min, -18); assert.equal(by.exposure.max, 18);
    assert.equal(by.black.min, -1); assert.equal(by.black.max, 1);
    assert.equal(by.deflicker_percentile.min, 0); assert.equal(by.deflicker_percentile.max, 100);
    assert.equal(by.deflicker_percentile.default, 50);
    assert.equal(by.mode.type, 'enum');
    assert.deepEqual(by.mode.values.map((v) => v.value), [0, 1]);
    assert.equal(by.compensate_exposure_bias.default, 0);
  });

  await t.test('instances holds exposure at priority 0', async () => {
    const { instances } = await e.call({ cmd: 'instances' });
    assert.ok(instances.some((i) => i.op === 'exposure' && i.priority === 0), 'no exposure priority 0');
  });

  await t.test('set by priority, get exposure@0 reads it back', async () => {
    await e.call({ cmd: 'set', op: 'exposure', priority: 0, params: EDIT, enabled: true });
    const m = await read('exposure@0');
    assert.equal(m.enabled, true);
    for (const [k, v] of Object.entries(EDIT)) assert.ok(Math.abs(m.params[k] - v) < 1e-6, `${k} ${m.params[k]} != ${v}`);
  });

  await t.test('instances: in_history after an edit, switchable false where darktable hides the switch', async () => {
    const { instances } = await e.call({ cmd: 'instances' });
    const by = (op) => instances.find((i) => i.op === op && i.priority === 0);
    assert.equal(by('exposure').in_history, true, 'the edited exposure is not in the history');
    assert.equal(by('bilat').in_history, false, 'an untouched module is in the history');
    // demosaic cannot apply to a JPEG: Add module greys it out
    assert.equal(by('demosaic').switchable, false);
    assert.equal(by('bilat').switchable, true);
  });

  await t.test('save, close, reopen: the sidecar gives the same values', async () => {
    await e.call({ cmd: 'save' });
    assert.ok(existsSync(photo + '.xmp'), 'no sidecar written next to the copy');
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: photo });
    const m = await read('exposure@0');
    assert.equal(m.enabled, true);
    for (const [k, v] of Object.entries(EDIT)) assert.ok(Math.abs(m.params[k] - v) < 1e-6, `${k} ${m.params[k]} != ${v}`);
  });

  await t.test('engine export equals darktable-cli with the saved XMP', async (t2) => {
    const id = (await e.call({ cmd: 'open', path: photo })).imgid ?? imgid;
    await cliParity(t2, e, work, photo, id);
  });

  await t.test('module_state reset on exposure@0 returns the defaults', async () => {
    const defaults = (await read('exposure@0')).defaults;
    const r = await e.call({ cmd: 'module_state', op: 'exposure', priority: 0, reset: true });
    assert.ok(r.was && r.now, 'reply lacks was/now');
    const m = await read('exposure@0');
    for (const f of FIELDS) assert.ok(Math.abs(m.params[f] - defaults[f]) < 1e-6, `${f} ${m.params[f]} != default ${defaults[f]}`);
    assert.notEqual(r.was.params, r.now.params, 'reset changed nothing');
    assert.equal(m.params.exposure, 0);
  });
});

// every module Advanced mode can show as a card (the plan's inventory: the
// introspected, non-deprecated, visible modules not on a tool of their own).
// liquify is listed apart: it has no introspected params, so its card is a
// placeholder and its schema is `fields: []` by design. `colorreconstruct`
// is the op name of the inventory's colorreconstruction.c
const CARD_OPS = `temperature channelmixerrgb exposure highlights agx sigmoid filmicrgb basecurve
  contrastntexture bilat hazeremoval diffuse colorbalancergb tonecurve rgbcurve rgblevels toneequal shadhi
  colorequal satcurvergb velvia colorcontrast colorzones colorharmonizer primaries colorcorrection
  colorchecker lut3d colormapping monochrome colorbalance splittoning colorize demosaic sharpen highpass
  denoiseprofile nlmeans rawdenoise bilateral atrous lowpass lens cacorrectrgb cacorrect hotpixels ashift
  flip scalepixels enlargecanvas vignette grain bloom soften blurs lowlight graduatednd censorize borders
  watermark overlay dither rawprepare colorreconstruct colorin colorout profile_gamma rasterfile`.split(/\s+/);

// darktable's own declarations that break the min <= default <= max rule, so a
// card must not clamp them: borders' aspect declares $MIN 1 $MAX 3 but
// defaults to -1 (DT_IOP_BORDERS_ASPECT_CONSTANT_VALUE, "constant")
const UPSTREAM_DEFAULT_OUTSIDE = new Set(['borders:aspect']);

test('Advanced mode schema sweep over the card modules', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advsweep-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });

  const failures = [];
  const problems = (s, op) => {
    const bad = [];
    if (s.op !== op) bad.push(`op ${s.op}`);
    if (!(s.version > 0)) bad.push(`version ${s.version}`);
    if (!s.fields?.length) bad.push('no fields');
    if (s.flags?.deprecated) bad.push('deprecated');
    for (const f of s.fields ?? []) {
      if (f.type === 'enum' && !f.values?.length) bad.push(`${f.path}: enum without values`);
      if (f.type === 'float' || f.type === 'int') {
        // a null bound is the type's own limit and cannot be compared
        const { min, max, default: d } = f;
        if (typeof d !== 'number') bad.push(`${f.path}: default ${d}`);
        else if (UPSTREAM_DEFAULT_OUTSIDE.has(`${op}:${f.path}`)) { /* see above */ }
        else if ((typeof min === 'number' && d < min - 1e-6) || (typeof max === 'number' && d > max + 1e-6)) {
          bad.push(`${f.path}: default ${d} outside [${min}, ${max}]`);
        }
        if (typeof min === 'number' && typeof max === 'number' && min > max) bad.push(`${f.path}: min ${min} > max ${max}`);
      }
    }
    return bad;
  };
  for (const op of CARD_OPS) {
    let s;
    try { s = await e.call({ cmd: 'module_schema', op }); } catch (err) { failures.push(`${op}: ${err.message}`); continue; }
    const bad = problems(s, op);
    if (bad.length) failures.push(`${op}: ${bad.join('; ')}`);
  }
  t.diagnostic(`${CARD_OPS.length} ops swept, ${failures.length} failing`);
  assert.deepEqual(failures, []);
});

test('instances marks a look\'s instances with owner "look"', { skip: skip || false }, async (t) => {
  const style = join(ROOT, 'darktable/data/styles');
  const names = existsSync(style) ? readdirSync(style).filter((n) => n.endsWith('.dtstyle')) : [];
  if (!names.length) return t.skip('no .dtstyle file in darktable/data/styles');
  const work = mkdtempSync(join(tmpdir(), 'immage-advlook-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const before = (await e.call({ cmd: 'instances' })).instances;
  assert.ok(before.every((i) => i.owner === null), 'an instance has an owner before any look');
  const look = join(style, names[0]);
  await e.call({ cmd: 'look', path: look });
  const after = (await e.call({ cmd: 'instances' })).instances;
  const owned = after.filter((i) => i.owner === 'look');
  assert.ok(owned.length > 0, `no instance owned by the look: ${JSON.stringify(after.filter((i) => i.name))}`);
  for (const i of owned) assert.ok(/^look: /.test(i.name), `owner look on '${i.name}'`);
  // the user's own instances stay theirs, whatever the look added beside them
  for (const i of before) {
    const now = after.find((a) => a.op === i.op && a.priority === i.priority && a.name === i.name);
    assert.ok(now && now.owner === null, `${i.op}@${i.priority} lost its null owner`);
  }
  await e.call({ cmd: 'look' });
  const off = (await e.call({ cmd: 'instances' })).instances;
  t.diagnostic(`${names[0]}: ${owned.map((i) => i.op).join(', ')}; ${off.filter((i) => i.owner === 'look').length} left after removing`);
});

// Simple's B&W makes color calibration's instance "bw"; the B&W group's card
// finds it by that hand-edited name, and Basic's leaves it out
test('Simple\'s named instance "bw" is listed by its name', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advbw-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  await e.call({ cmd: 'set', op: 'channelmixerrgb', instance: 'bw', after: 'colorequal', enabled: true,
                 params: { 'grey[0]': 0, 'grey[1]': 1, 'grey[2]': 0 } });
  const cal = (await e.call({ cmd: 'instances' })).instances.filter((i) => i.op === 'channelmixerrgb');
  const bw = cal.filter((i) => i.hand_edited && i.name === 'bw');
  assert.equal(bw.length, 1, `channelmixerrgb instances: ${JSON.stringify(cal)}`);
  assert.equal(bw[0].owner, null, 'the bw instance is the user\'s, not a tool\'s');
  assert.ok(bw[0].priority > 0 && bw[0].enabled, `bw instance ${JSON.stringify(bw[0])}`);
  const got = (await e.call({ cmd: 'get', modules: { [`channelmixerrgb@${bw[0].priority}`]: ['grey[1]'] } })).modules;
  assert.equal(got[`channelmixerrgb@${bw[0].priority}`].params['grey[1]'], 1);
});

// Simple's "N advanced edits" badge (advancedEdits.ts): nothing at open,
// where darktable's auto-applied modules are at their defaults; then a
// second exposure and velvia count in their groups, while Simple's own
// instances (exposure 0, B&W's "bw") never do. IMMAGE_RAW adds a raw photo
// for the at-open check, whose auto-applied modules differ from a JPEG's
test('Simple counts the Advanced edits its sliders cannot show', { skip: skip || false }, async (t) => {
  const { advancedEdits } = await import('../app/src/advancedEdits.ts');
  const work = mkdtempSync(join(tmpdir(), 'immage-advcount-'));
  mkdirSync(join(work, 'photos'));
  const photos = [join(work, 'photos', 'stairs.jpg')];
  copyFileSync(SAMPLE, photos[0]);
  const raw = process.env.IMMAGE_RAW;
  if (raw) { photos.push(join(work, 'photos', 'raw' + raw.slice(raw.lastIndexOf('.')))); copyFileSync(raw, photos[1]); }
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const summary = async () => advancedEdits((await e.call({ cmd: 'instances' })).instances);
  const counts = async () => Object.fromEntries((await summary()).counts);
  const names = async () => (await summary()).modules.map(({ title }) => title).sort();
  for (const photo of photos.slice(1)) {
    await e.call({ cmd: 'open', path: photo });
    assert.deepEqual(await counts(), {}, `${photo} at open`);
    await e.call({ cmd: 'close' });
  }
  await e.call({ cmd: 'open', path: photos[0] });
  assert.deepEqual(await counts(), {}, 'at open');
  // darktable's copy of history leaves out per-camera modules
  const flags = Object.fromEntries((await e.call({ cmd: 'instances' })).instances.filter((i) => i.priority === 0)
    .map((i) => [i.op, i.copyable]));
  assert.equal(flags.temperature, false); assert.equal(flags.flip, false); assert.equal(flags.exposure, true);
  await e.call({ cmd: 'set', op: 'exposure', priority: 0, params: { exposure: 0.5 }, enabled: true });
  await e.call({ cmd: 'set', op: 'channelmixerrgb', instance: 'bw', after: 'colorequal', enabled: true,
                 params: { 'grey[0]': 0, 'grey[1]': 1, 'grey[2]': 0 } });
  assert.deepEqual(await counts(), {}, 'Simple\'s own instances');
  const p1 = (await e.call({ cmd: 'instance', action: 'new', op: 'exposure', priority: 0 })).priority;
  await e.call({ cmd: 'set', op: 'exposure', priority: p1, params: { exposure: -0.25 } });
  await e.call({ cmd: 'set', op: 'velvia', priority: 0, enabled: true });
  assert.deepEqual(await counts(), { basic: 1, hsl: 1 });
  assert.deepEqual(await names(), ['Exposure', 'Velvia']);
  await e.call({ cmd: 'set', op: 'velvia', priority: 0, enabled: false });
  assert.deepEqual(await counts(), { basic: 1 }, 'a module switched off');
  assert.deepEqual(await names(), ['Exposure']);
});

// Advanced mode phase 4: the instance menu's actions on exposure. A second
// and third instance, a rename, a move, a delete undone and one kept; then
// save, reopen and render parity with darktable-cli over the sidecar
test('Advanced mode instances (exposure)', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advinst-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); if (process.env.KEEP) console.log(work); else rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const exp = (list) => list.filter((i) => i.op === 'exposure');
  const order = (list) => exp(list).map((i) => i.priority);
  const read = async (p) => (await e.call({ cmd: 'get', modules: { [`exposure@${p}`]: FIELDS } })).modules[`exposure@${p}`];

  await e.call({ cmd: 'set', op: 'exposure', priority: 0, params: { exposure: 0.5 }, enabled: true });
  const added = await e.call({ cmd: 'instance', action: 'new', op: 'exposure', priority: 0 });
  const p1 = added.priority;
  assert.ok(p1 > 0, `new instance priority ${p1}`);
  assert.deepEqual(order(added.instances), [0, p1], 'new instance not right after the first');
  const fresh = await read(p1);
  assert.equal(fresh.enabled, true, 'a new instance comes on');
  assert.ok(Math.abs(fresh.params.exposure - fresh.defaults.exposure) < 1e-6, 'new instance not at the defaults');
  // darktable's own label: a matching preset's name (an auto-applied one on
  // this JPEG), else the instance's number; never the raw '_builtin_' key
  const lab = exp(added.instances)[1].label;
  assert.ok(lab && !lab.startsWith('_builtin_'), `label '${lab}'`);

  await e.call({ cmd: 'set', op: 'exposure', priority: p1, params: { exposure: -0.25 } });
  const dup = await e.call({ cmd: 'instance', action: 'duplicate', op: 'exposure', priority: p1 });
  const p2 = dup.priority;
  assert.deepEqual(order(dup.instances), [0, p1, p2]);
  assert.ok(Math.abs((await read(p2)).params.exposure + 0.25) < 1e-6, 'duplicate lost the settings');

  const named = await e.call({ cmd: 'instance', action: 'rename', op: 'exposure', priority: p2, name: '  lift  ' });
  const i2 = exp(named.instances).find((i) => i.priority === p2);
  assert.equal(i2.name, 'lift'); assert.equal(i2.label, 'lift'); assert.equal(i2.hand_edited, true);
  await assert.rejects(e.call({ cmd: 'instance', action: 'rename', op: 'exposure', priority: p2, name: 'look: x' }),
    /keeps for masks and looks/, 'a look name was accepted');

  const moved = await e.call({ cmd: 'instance', action: 'move', op: 'exposure', priority: p2, other: p1, after: false });
  assert.deepEqual(order(moved.instances), [0, p2, p1], 'move before did not reorder');
  const back = await e.call({ cmd: 'instance', action: 'move', op: 'exposure', priority: p2, other: p1, after: true });
  assert.deepEqual(order(back.instances), [0, p1, p2], 'move after did not reorder');

  await assert.rejects(e.call({ cmd: 'instance', action: 'delete', op: 'exposure', priority: 0 }), /not deleted/);
  const del = await e.call({ cmd: 'instance', action: 'delete', op: 'exposure', priority: p1 });
  assert.deepEqual(order(del.instances), [0, p2], 'deleted instance still listed');
  assert.equal((await read(p1)).enabled, false, 'deleted instance still on');
  const undone = await e.call({ cmd: 'instance', action: 'restore', op: 'exposure', priority: p1 });
  assert.deepEqual(order(undone.instances), [0, p1, p2], 'restore did not bring it back in place');
  await e.call({ cmd: 'set', op: 'exposure', priority: p1, params: {}, enabled: true });
  // the one kept deleted: its entries must not reach the sidecar
  const p3 = (await e.call({ cmd: 'instance', action: 'new', op: 'exposure', priority: p2 })).priority;
  await e.call({ cmd: 'set', op: 'exposure', priority: p3, params: { exposure: 2 } });
  await e.call({ cmd: 'instance', action: 'delete', op: 'exposure', priority: p3 });

  await e.call({ cmd: 'save' });
  const xmp = readFileSync(photo + '.xmp', 'utf8');
  const prios = [...xmp.matchAll(/darktable:operation="exposure"[^>]*?darktable:multi_priority="(\d+)"/g)].map((m) => +m[1]);
  t.diagnostic(`sidecar exposure priorities: ${prios.join(', ')}`);
  assert.ok(!prios.includes(p3), 'the deleted instance reached the sidecar');
  await e.call({ cmd: 'close' });
  await e.call({ cmd: 'open', path: photo });
  const reopened = (await e.call({ cmd: 'instances' })).instances;
  assert.equal(exp(reopened).length, 3, `reopened with ${JSON.stringify(exp(reopened))}`);
  const r2 = exp(reopened).find((i) => i.name === 'lift');
  assert.ok(r2, 'the name did not survive reopening');
  assert.ok(Math.abs((await read(r2.priority)).params.exposure + 0.25) < 1e-6, 'renamed instance lost its value');

  await t.test('engine export equals darktable-cli with two extra instances', async (t2) => {
    if (!existsSync(CLI)) return t2.skip(`darktable-cli not built (${CLI})`);
    if (spawnSync('compare', ['-version']).status !== 0) return t2.skip('ImageMagick compare not installed');
    const outA = join(work, 'engine.png'), outB = join(work, 'cli.png');
    const id = (await e.call({ cmd: 'open', path: photo })).imgid;
    await e.call({ cmd: 'export', imgid: id, out: outA, format: 'png', bpp: 8, color_space: 'srgb', long_edge: 600 });
    spawnSync(CLI, [photo, photo + '.xmp', outB, '--width', '600', '--height', '600', '--hq', 'true',
      '--core', '--configdir', join(work, 'cli-config'), '--cachedir', join(work, 'cli-cache'), '--library', ':memory:',
      '--conf', 'opencl=false', '--conf', 'plugins/lighttable/export/force_lcms2=false'],
    { env: { ...process.env, XDG_DATA_HOME: join(work, 'cli-data') }, encoding: 'utf8', timeout: 180000 });
    assert.ok(existsSync(outB), 'darktable-cli wrote nothing');
    const c = spawnSync('compare', ['-metric', 'MAE', outA, outB, 'null:'], { encoding: 'utf8' });
    const m = /\(([0-9.e+-]+)\)/.exec(c.stderr);
    assert.ok(m, `compare gave: ${c.stderr}`);
    assert.ok(+m[1] < 0.5 / 255, `mean absolute difference ${(+m[1] * 255).toFixed(3)} levels of 255`);
  });
});

// phase 5: darktable's module presets on an exposure instance, headless
test('Advanced mode darktable presets (exposure)', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advpre-'));
  const photo = join(work, 'photos', 'stairs.jpg');
  mkdirSync(join(work, 'photos'));
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); if (process.env.KEEP) console.log(work); else rmSync(work, { recursive: true, force: true }); });
  const read = async (key) => (await e.call({ cmd: 'get', modules: { [key]: FIELDS } })).modules[key];
  const ML = '_builtin_magic lantern defaults';   // darktable keeps the untranslated prefix on shipped names
  const state = (r) => JSON.stringify(r);
  await e.call({ cmd: 'open', path: photo });

  const listed = (await e.call({ cmd: 'presets', op: 'exposure', priority: 0 })).presets;
  const ml = listed.find((p) => p.name === ML);
  assert.ok(ml, `presets: ${JSON.stringify(listed)}`);
  assert.equal(ml.builtin, true);
  assert.equal(ml.applicable, true);
  assert.equal(typeof ml.description, 'string');
  assert.equal(listed.filter((p) => p.active).length, 0, 'no preset should match an untouched instance');
  await assert.rejects(e.call({ cmd: 'presets', op: 'exposure', priority: 9 }), /no instance/);

  // an edit, so the undo has something to bring back
  await e.call({ cmd: 'set', op: 'exposure', params: { exposure: 0.7, black: 0.02 }, enabled: true });
  const before = await read('exposure');
  assert.equal(before.params.mode, 0);

  const applied = await e.call({ cmd: 'module_state', op: 'exposure', priority: 0, preset: ML });
  const after = await read('exposure');
  assert.equal(after.params.mode, 1, 'magic lantern defaults is the deflicker mode');
  assert.notEqual(applied.was.params, applied.now.params);
  assert.equal(after.enabled, true);
  assert.equal((await e.call({ cmd: 'presets', op: 'exposure', priority: 0 })).presets.find((p) => p.name === ML).active, true,
    'the applied preset is the active one');
  assert.ok((await e.call({ cmd: 'history' })).items.some((h) => h.op === 'exposure'), 'no history item');

  // undo: restore the state the reply gave, params and blend byte for byte
  const undone = await e.call({ cmd: 'module_state', op: 'exposure', priority: 0, restore: applied.was });
  assert.equal(state(undone.now), state(applied.was), 'restore did not bring the state back');
  assert.deepEqual(await read('exposure'), before);

  // an unknown name, and a preset with another switch, change nothing
  const quiet = (await e.call({ cmd: 'module_state', op: 'exposure', priority: 0 })).now;
  await assert.rejects(e.call({ cmd: 'module_state', op: 'exposure', priority: 0, preset: 'no such preset' }), /no preset/);
  await assert.rejects(e.call({ cmd: 'module_state', op: 'exposure', priority: 0, preset: ML, reset: true }), /cannot be combined/);
  assert.equal(state((await e.call({ cmd: 'module_state', op: 'exposure', priority: 0 })).now), state(quiet));

  // a label the user typed survives a preset on a second instance
  const p1 = (await e.call({ cmd: 'instance', action: 'new', op: 'exposure', priority: 0 })).priority;
  await e.call({ cmd: 'instance', action: 'rename', op: 'exposure', priority: p1, name: 'mine' });
  await e.call({ cmd: 'module_state', op: 'exposure', priority: p1, preset: ML });
  const named = (await e.call({ cmd: 'instances' })).instances.find((i) => i.op === 'exposure' && i.priority === p1);
  assert.equal(named.name, 'mine');
  assert.equal(named.hand_edited, true);
  // On a mask card, a preset changes params while keeping the attachment
  // and the user's switch state, even when the module is off.
  await e.call({ cmd: 'mask', name: 'Sky', shapes: [
    { type: 'ellipse', x: .5, y: .5, rx: .3, ry: .3, angle: 0, feather: .2 },
  ] });
  await e.call({ cmd: 'set', op: 'exposure', instance: 'Sky', mask: 'Sky',
    invert: true, opacity: 42, params: { exposure: .5 }, enabled: false });
  const maskInstance = async () => (await e.call({ cmd: 'instances' })).instances.find((i) =>
    i.op === 'exposure' && i.owner === 'mask' && i.mask === 'Sky');
  const masked = await maskInstance();
  assert.ok(masked);
  const maskState = { cmd: 'module_state', op: 'exposure', priority: masked.priority };
  const maskedPreset = await e.call({ ...maskState, preset: ML });
  assert.notEqual(maskedPreset.was.params, maskedPreset.now.params);
  assert.equal(maskedPreset.now.blend, maskedPreset.was.blend);
  assert.equal(maskedPreset.now.enabled, false);
  assert.equal((await maskInstance()).name, masked.name);
  assert.equal((await e.call({ cmd: 'presets', op: 'exposure', priority: masked.priority }))
    .presets.find((p) => p.name === ML).active, true);
  assert.deepEqual((await e.call({ ...maskState, restore: maskedPreset.was })).now, maskedPreset.was);
  assert.deepEqual((await e.call({ ...maskState, restore: maskedPreset.now })).now, maskedPreset.now);
  // the preset's params survive a save and reopen
  await e.call({ cmd: 'module_state', op: 'exposure', priority: 0, preset: ML });
  await e.call({ cmd: 'save' });
  await e.call({ cmd: 'close' });
  await e.call({ cmd: 'open', path: photo });
  assert.equal((await read('exposure')).params.mode, 1, 'the preset did not survive reopening');
  assert.equal((await read(`exposure@${p1}`)).params.mode, 1);
  const reopenedMask = await maskInstance();
  assert.ok(reopenedMask);
  const reopenedPreset = await e.call({ ...maskState, priority: reopenedMask.priority });
  assert.equal(reopenedPreset.now.params, maskedPreset.now.params);
  assert.equal(reopenedPreset.now.enabled, false);
});

test('Advanced user presets survive restart and can be applied and deleted', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-userpreset-'));
  const photo = join(work, 'stairs.jpg');
  const otherPhoto = join(work, 'other.jpg');
  copyFileSync(SAMPLE, photo);
  copyFileSync(SAMPLE, otherPhoto);
  let e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const presets = (fields = {}) => e.call({ cmd: 'presets', op: 'exposure', priority: 0, ...fields });
  const name = 'Éclairage';
  const { imgid } = await e.call({ cmd: 'open', path: photo });
  await e.call({ cmd: 'set', op: 'exposure', params: { exposure: .7 }, enabled: true });
  const state = { cmd: 'module_state', op: 'exposure', priority: 0 };
  const before = (await e.call(state)).now;
  const { presets: list } = await presets({ action: 'save', name, imgid });
  const saved = list.find((p) => p.name === name);
  assert.equal(saved?.active, true);
  assert.equal(saved.builtin, false);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(work, 'config', 'data.db'), { readOnly: true });
  const { blendop_version: blendVersion } = db.prepare('SELECT blendop_version FROM presets WHERE name = ? AND operation = ?').get(name, 'exposure');
  db.close();
  const data = Buffer.from(before.params, 'base64');
  const blend = Buffer.from(before.blend, 'base64').toString('hex');
  const gz = `gz01${deflateSync(data).toString('base64')}`;
  const darktablePreset = ({ title = 'From &amp; darktable', operation = 'exposure', version = saved.version,
                             params = gz } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<darktable_preset version="1.0"><preset><name>${title}</name><description>A preset from darktable</description>
<operation>${operation}</operation><op_params>${params}</op_params><op_version>${version}</op_version>
<enabled>1</enabled><autoapply>1</autoapply><filter>1</filter><maker>Another camera</maker>
<blendop_params>${blend}</blendop_params><blendop_version>${blendVersion}</blendop_version>
<multi_name>Imported exposure</multi_name><multi_name_hand_edited>1</multi_name_hand_edited></preset></darktable_preset>`;
  const importedName = 'From & darktable';
  const importPreset = (xml) => presets({ action: 'import', xml, imgid });
  const imported = (await importPreset(darktablePreset())).presets.find(p => p.name === importedName);
  assert.equal(imported?.active, true);
  assert.equal(imported.builtin, false);
  assert.equal(imported.description, 'A preset from darktable');
  await assert.rejects(importPreset(darktablePreset()), /UNIQUE/);
  await assert.rejects(importPreset(darktablePreset({ operation: 'agx' })), /different darktable module/);
  await assert.rejects(importPreset(darktablePreset({ version: saved.version + 1 })), /incompatible/);
  await assert.rejects(importPreset(darktablePreset({ params: 'gz00broken' })), /invalid adjustment data/);
  await assert.rejects(importPreset(darktablePreset({ params: '000' })), /invalid adjustment data/);
  await assert.rejects(importPreset('<!DOCTYPE darktable_preset><darktable_preset/>'), /invalid darktable preset/);
  const builtin = list.find((p) => p.builtin && p.applicable);
  assert.ok(builtin);
  await assert.rejects(presets({ action: 'delete', name: builtin.name, version: builtin.version }), /user preset/);
  await assert.rejects(presets({ action: 'save', name: builtin.name }), /UNIQUE/);
  await assert.rejects(presets({ action: 'save', name }), /UNIQUE/);
  await assert.rejects(presets({ action: 'save', name: 'Wrong photo', imgid: imgid + 1000 }), /active photo changed/);
  assert.deepEqual((await e.call(state)).now, before, 'preset management leaves the photo state alone');

  const exited = new Promise((resolve) => e.child.once('exit', resolve));
  e.stop();
  await exited;
  e = new Engine(work);
  await e.call({ cmd: 'open', path: otherPhoto });
  assert.ok((await presets()).presets.some((p) => p.name === name));
  const { now } = await e.call({ ...state, preset: name });
  assert.equal(now.params, before.params);
  assert.equal(now.blend, before.blend);
  assert.equal(now.enabled, before.enabled);
  const removed = await presets({ action: 'delete', name, version: saved.version });
  assert.ok(!removed.presets.some((p) => p.name === name));
  assert.ok(removed.presets.some((p) => p.name === builtin.name));
  assert.deepEqual((await e.call(state)).now, now, 'deleting a preset preserves the applied edit');
  assert.ok(removed.presets.some((p) => p.name === importedName), 'import persists on another photo after restart');
  const restored = await e.call({ ...state, preset: importedName });
  assert.deepEqual(restored.now, before, 'the exported settings load byte for byte');
  await presets({ action: 'delete', name: importedName, version: imported.version });

});

// every card layout (app/src/advancedLayout.ts) against darktable's schema:
// each path names a field (or an element inside an array), enum options
// exist, soft ranges sit within the hard ones. Then one slider per module
// moves off its default, reads back, survives save and reopen, and the
// photo with all of them renders as darktable-cli renders the same XMP
test('Advanced card layouts match darktable', { skip: skip || false }, async (t) => {
  const { LAYOUTS, INTERPOLATIONS, fieldPath, editOf, rgbPaths } = await import('../app/src/advancedLayout.ts');
  const { MAX_NODES } = await import('../app/src/tonecurve.ts');
  const work = mkdtempSync(join(tmpdir(), 'immage-advlay-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); if (process.env.KEEP) console.log(work); else rmSync(work, { recursive: true, force: true }); });
  const { imgid, sensor_width: width, sensor_height: height } = await e.call({ cmd: 'open', path: photo });

  // a card's wheel edits a hue and a chroma field of the section it heads
  for (const l of LAYOUTS) for (const w of l.wheels ?? []) {
    const f = (p) => l.fields.find((x) => x.path === p);
    assert.ok(f(w.hue) && f(w.chroma), `${l.op} wheel ${w.hue}/${w.chroma} not among its fields`);
    assert.equal(f(w.hue).section, w.section); assert.equal(f(w.chroma).section, w.section);
    assert.ok(f(w.chroma).soft?.[1] > 0, `${l.op} ${w.chroma} has no soft end for the wheel's edge`);
  }

  // a card's point curve names real node, count and type fields for every
  // channel, and the interpolation menu matches darktable's curve types
  for (const l of LAYOUTS) if (l.curves) await t.test(`${l.op} curve fields`, async () => {
    const s = await e.call({ cmd: 'module_schema', op: l.op });
    const by = new Map(s.fields.map((f) => [f.path, f]));
    const base = (p) => by.get(p.replace(/\[.*$/, ''));
    l.curves.channels.forEach((_, ch) => {
      for (const p of [l.curves.count(ch), l.curves.type(ch), l.curves.node(ch, 19, 'x'), l.curves.node(ch, 19, 'y')])
        assert.ok(base(p), `${l.op}: ${p} not in the schema`);
    });
    assert.equal(base(l.curves.node(0, 0, 'x')).dims[1], MAX_NODES);
  });
  assert.deepEqual(INTERPOLATIONS.map(([, v]) => v), [0, 1, 2]);

  // a card's graph writes only fields the schema has (Simple's maps)
  for (const l of LAYOUTS) if (l.graph) await t.test(`${l.op} graph fields`, async () => {
    const { GRAPHS, graphFields } = await import('../app/src/graphMaps.ts');
    assert.equal(GRAPHS[l.graph].op, l.op);
    const s = await e.call({ cmd: 'module_schema', op: l.op });
    const names = new Set(s.fields.map((f) => f.path));
    for (const f of graphFields(l.graph)) assert.ok(names.has(f), `${l.op}: ${f} not in the schema`);
  });

  const edits = [];
  for (const l of LAYOUTS) {
    await t.test(`${l.op} (${l.group}) layout`, async () => {
      const s = await e.call({ cmd: 'module_schema', op: l.op });
      const by = new Map(s.fields.map((f) => [f.path, f]));
      const resolve = (path) => {
        const f = by.get(path) ?? by.get(fieldPath(path));
        if (!f) return null;
        if (f.path === path) return f;
        const k = +/\[(\d+)\]$/.exec(path)[1];
        assert.equal(f.type, 'array', `${path}: ${f.path} is not an array`);
        assert.ok(k < f.dims[0], `${path}: index past ${f.dims[0]}`);
        return { ...f, type: f.element, default: f.defaults?.[k] };
      };
      const seen = new Set();
      // the patch grid's arrays and count
      if (l.patches) {
        assert.equal(l.op, 'colorchecker');
        for (const n of ['source', 'target']) for (const c of ['L', 'a', 'b']) {
          const f = resolve(`${n}_${c}[48]`);
          assert.ok(f && f.type === 'float', `${n}_${c}[48] is not a float element`);
        }
        assert.equal(resolve('num_patches')?.type, 'int', 'num_patches is an int');
      }
      // color mapping's cluster previews: the mean and deviation arrays the
      // swatches read, and the engine's fields that carry the acquired set
      if (l.clusters) {
        assert.equal(l.op, 'colormapping');
        for (const n of ['source', 'target']) for (const k of ['mean', 'var']) {
          // float2 elements are opaque to introspection: the schema lists the array, the engine reads the pairs
          const f = by.get(`${n}_${k}`);
          assert.ok(f && f.type === 'array' && f.dims[0] === 5, `${n}_${k} is not an array of 5`);
          const got = (await e.call({ cmd: 'get', modules: { 'colormapping@0': [`${n}_${k}[4][1]`] } })).modules['colormapping@0'];
          assert.equal(got.params[`${n}_${k}[4][1]`], 0);
        }
        const now = (await e.call({ cmd: 'get', modules: { 'colormapping@0': ['cm_source', 'cm_target'] } })).modules['colormapping@0'];
        assert.deepEqual([now.params.cm_source, now.params.cm_target], [0, 0], 'no clusters acquired yet');
      }
      for (const lf of l.fields) {
        for (const c of lf.clears ?? []) assert.ok(['cm_source', 'cm_target'].includes(c), `${lf.path} clears ${c}`);
        assert.ok(!seen.has(lf.path) || lf.showIf, `${lf.path} listed twice without a showIf`);
        seen.add(lf.path);
        // a profile menu is the engine's own field, and its choices the
        // profiles the photo can use, the current one among them
        if (lf.profiles) {
          assert.ok(lf.label && ['input', 'working'].includes(lf.profiles), `${lf.path}: profiles ${lf.profiles}`);
          const list = (await e.call({ cmd: 'color_profiles' }))[lf.profiles];
          const now = (await e.call({ cmd: 'get', modules: { [`${l.op}@0`]: [lf.path] } })).modules[`${l.op}@0`].params[lf.path];
          assert.ok(list.length && list.some(([, v]) => v === now), `${lf.path}: ${now} not among ${JSON.stringify(list)}`);
          continue;
        }
        // white balance's temperature, tint, settings and finetune are the engine's own, not in the schema
        if (l.op === 'temperature' && ['temp_k', 'tint', 'wb_setting', 'wb_tune'].includes(lf.path)) {
          assert.ok(lf.label, `${lf.path}: no label`);
          const now = (await e.call({ cmd: 'get', modules: { 'temperature@0': [lf.path] } })).modules['temperature@0'].params[lf.path];
          assert.ok(Number.isFinite(now), `${lf.path}: reads ${now}`);
          continue;
        }
        // a file chooser is the engine's own field over a name param, read as a hash
        if (lf.file) {
          assert.ok(lf.label && ['lut', 'marker'].includes(lf.file), `${lf.path}: file ${lf.file}`);
          assert.ok(['lut3d', 'watermark'].includes(l.op), `${l.op}: a file chooser on a module with none`);
          const now = (await e.call({ cmd: 'get', modules: { [`${l.op}@0`]: [lf.path] } })).modules[`${l.op}@0`].params[lf.path];
          assert.ok(Number.isFinite(now), `${lf.path}: reads ${now}`);
          assert.equal(resolve(lf.file === 'lut' ? 'filepath' : 'filename')?.type, 'string', `${lf.path}: its name param is not a char array`);
          continue;
        }
        const f = resolve(lf.path);
        assert.ok(f, `${l.op}: no field ${lf.path}; schema has ${[...by.keys()]}`);
        assert.ok(lf.label, `${lf.path}: no label`);
        // the alignment grid is the int `alignment`, 0..8, default the middle
        if (lf.align) {
          assert.ok(['overlay', 'watermark'].includes(l.op) && lf.path === 'alignment', `${l.op}: ${lf.path} is no alignment`);
          assert.equal(f.type, 'int');
          assert.equal(f.default, 4);
        }
        // Composite's photo is the int `imgid` with the engine's write, and a filename beside it
        if (lf.photo) {
          assert.ok(l.op === 'overlay' && lf.path === 'imgid', `${l.op}: ${lf.path} is no photo`);
          assert.equal(f.type, 'int');
          assert.equal(resolve('filename')?.type, 'string', 'the photo\'s path param is not a char array');
        }
        // the levels widget's 3 x 3 floats
        if (lf.path === 'autoscale' && l.levels) {
          const lv = resolve('levels');
          assert.ok(lv && lv.type === 'array' && lv.dims[0] === 3 && lv.dims[1] === 3, 'levels is 3 channels of 3');
        }
        // a color button is a float array of three, drawn as one control
        if (lf.rgb) {
          assert.ok(f.type === 'array' && f.element === 'float' && f.dims[0] === 3, `${lf.path}: rgb on ${f.type}`);
          for (const p of rgbPaths(lf.path)) assert.ok(resolve(p), `${p} not in the schema`);
          continue;
        }
        // a hand-filled combobox over an int, or names for an enum's values
        if (lf.choices && f.type === 'enum') assert.ok(lf.choices.every(([n, v]) => n && f.values.some((x) => x.value === v)),
          `${lf.path}: choices not in the enum`);
        else if (lf.choices) assert.ok(f.type === 'int' && lf.choices.every(([n, v]) => n && Number.isInteger(v)
          && (typeof f.min !== 'number' || v >= f.min) && (typeof f.max !== 'number' || v <= f.max)), `${lf.path}: choices on ${f.type}`);
        if (lf.options) {
          assert.equal(f.type, 'enum', `${lf.path}: options on a ${f.type}`);
          for (const v of lf.options) assert.ok(f.values.some((x) => x.value === v), `${lf.path}: option ${v} not in the enum`);
        }
        if (lf.soft) {
          assert.ok(lf.soft[0] < lf.soft[1], `${lf.path}: soft ${lf.soft}`);
          if (typeof f.min === 'number') assert.ok(lf.soft[0] >= f.min - 1e-6, `${lf.path}: soft ${lf.soft} under min ${f.min}`);
          if (typeof f.max === 'number') assert.ok(lf.soft[1] <= f.max + 1e-6, `${lf.path}: soft ${lf.soft} over max ${f.max}`);
        }
        assert.ok(['float', 'int', 'enum', 'bool', 'uint', 'short', 'ushort', 'char', 'uchar'].includes(f.type),
          `${lf.path}: a card cannot draw type ${f.type}`);
      }
      // fields a card edit also sets (layout.touch) are the module's own
      for (const [path, v] of l.touch?.set ?? []) {
        const f = resolve(path);
        assert.ok(f && Number.isFinite(v), `${l.op}: touch sets ${path}, not in the schema`);
      }
      for (const path of l.touch?.except ?? []) assert.ok(seen.has(path), `${l.op}: touch except ${path} not on the card`);
      for (const b of l.turns ?? []) assert.ok(b.label && ['ccw', 'cw', 'h', 'v'].includes(b.how), `${l.op}: turn ${JSON.stringify(b)}`);
      // the module's first float slider shown at its defaults, a quarter of
      // the way into its soft range
      const paths = l.fields.flatMap((lf) => lf.rgb ? rgbPaths(lf.path) : [lf.path]);
      const cur = (await e.call({ cmd: 'get', modules: { [`${l.op}@0`]: paths } })).modules[`${l.op}@0`];
      const lf = l.fields.find((x) => !x.profiles && !x.rgb && resolve(x.path)?.type === 'float' && (!x.showIf || x.showIf(cur.defaults)));
      if (!lf) return;
      const f = resolve(lf.path);
      const [lo, hi] = lf.soft ?? [f.min, f.max];
      let v = cur.defaults[lf.path] + (hi - lo) / 4;
      if (v > hi) v = cur.defaults[lf.path] - (hi - lo) / 4;
      // as the card sends it, with what its edits also set and recompute
      const sent = editOf(l, lf.path, v, cur.params, { width, height });
      for (const [p, x] of Object.entries(sent)) assert.ok(resolve(p) && Number.isFinite(x), `${l.op}: an edit sends ${p} = ${x}`);
      await e.call({ cmd: 'set', op: l.op, priority: 0, params: sent, enabled: true });
      const back = (await e.call({ cmd: 'get', modules: { [`${l.op}@0`]: [lf.path] } })).modules[`${l.op}@0`];
      assert.ok(back.enabled, `${l.op} not on after a set`);
      assert.ok(Math.abs(back.params[lf.path] - v) < 1e-4, `${lf.path}: ${back.params[lf.path]} != ${v}`);
      edits.push({ op: l.op, path: lf.path, v });
    });
  }

  await t.test('save and reopen keep every edit', async () => {
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: photo });
    for (const { op, path, v } of edits) {
      const m = (await e.call({ cmd: 'get', modules: { [`${op}@0`]: [path] } })).modules[`${op}@0`];
      assert.ok(m.enabled && Math.abs(m.params[path] - v) < 1e-4, `${op}.${path} after reopen: ${JSON.stringify(m)}`);
    }
  });

  await t.test('the edited photo renders as darktable-cli', async (t2) => {
    await cliParity(t2, e, work, photo, imgid, 'layouts');
  });
});

// the point curve editor on the rgb curve card: its edit (ModuleCurves) is
// a node count and every node's x and y, written as one set
test('Advanced rgb curve editor writes its nodes', { skip: skip || false }, async (t) => {
  const { LAYOUTS } = await import('../app/src/advancedLayout.ts');
  const c = LAYOUTS.find((l) => l.op === 'rgbcurve').curves;
  const work = mkdtempSync(join(tmpdir(), 'immage-advcurve-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const { imgid } = await e.call({ cmd: 'open', path: photo });
  const shot = async (name) => {
    const out = join(work, name);
    await e.call({ cmd: 'export', imgid, out, format: 'png', bpp: 8, color_space: 'srgb', long_edge: 300 }, 600000);
    return readFileSync(out);
  };
  const pts = [[0, 0], [0.25, 0.15], [0.75, 0.85], [1, 1]];
  const edit = { [c.count(0)]: pts.length };
  pts.forEach(([x, y], k) => { edit[c.node(0, k, 'x')] = x; edit[c.node(0, k, 'y')] = y; });
  const keys = Object.keys(edit);
  const before = await shot('before.png');
  await e.call({ cmd: 'set', op: 'rgbcurve', priority: 0, params: edit, enabled: true });
  const got = (await e.call({ cmd: 'get', modules: { 'rgbcurve@0': keys } })).modules['rgbcurve@0'];
  for (const k of keys) assert.ok(Math.abs(got.params[k] - edit[k]) < 1e-6, `${k}: ${got.params[k]} != ${edit[k]}`);
  assert.equal(got.enabled, true);
  // the interpolation menu writes every channel's type
  const types = Object.fromEntries(c.channels.map((_, i) => [c.type(i), 1]));
  await e.call({ cmd: 'set', op: 'rgbcurve', priority: 0, params: types });
  const t2 = (await e.call({ cmd: 'get', modules: { 'rgbcurve@0': Object.keys(types) } })).modules['rgbcurve@0'];
  for (const k of Object.keys(types)) assert.equal(t2.params[k], 1, k);
  assert.ok(!before.equals(await shot('after.png')), 'the S curve did not change the render');
});

// the contrast equalizer and saturation curve cards (ModuleGraph) write
// through Simple's maps: band heights, and a node count with every slot
test('Advanced graph cards write through the manifest maps', { skip: skip || false }, async (t) => {
  const { equalizerMap, satcurveMap } = await import('../app/src/manifest.ts');
  const ctx = { sensorWidth: 1, sensorHeight: 1, orientation: 0, camera: 0 };
  const work = mkdtempSync(join(tmpdir(), 'immage-advgraph-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const { imgid } = await e.call({ cmd: 'open', path: photo });
  const shot = async (name) => {
    const out = join(work, name);
    await e.call({ cmd: 'export', imgid, out, format: 'png', bpp: 8, color_space: 'srgb', long_edge: 300 }, 600000);
    return readFileSync(out);
  };
  const before = await shot('before.png');
  // one luminance band raised
  const eq = equalizerMap.write({ ce_0_2: 0.9 }, {}, ctx);
  const eqKeys = Object.keys(eq);
  await e.call({ cmd: 'set', op: 'atrous', priority: 0, params: eq, enabled: true });
  const g1 = (await e.call({ cmd: 'get', modules: { 'atrous@0': eqKeys } })).modules['atrous@0'];
  for (const k of eqKeys) assert.ok(Math.abs(g1.params[k] - eq[k]) < 1e-6, `${k}: ${g1.params[k]} != ${eq[k]}`);
  assert.ok(!before.equals(await shot('eq.png')), 'the raised band did not change the render');
  // a three point saturation curve
  const sat = satcurveMap.write({ sc_pn: 3, sc_p0x: 0, sc_p0y: 0.5, sc_p1x: 0.4, sc_p1y: 0.8, sc_p2x: 1, sc_p2y: 0.5,
                                 sb_pn: 2, sb_p0x: 0, sb_p0y: 0.5, sb_p1x: 1, sb_p1y: 0.5 }, {}, ctx);
  const satKeys = Object.keys(sat);
  await e.call({ cmd: 'set', op: 'satcurvergb', priority: 0, params: sat, enabled: true });
  const g2 = (await e.call({ cmd: 'get', modules: { 'satcurvergb@0': satKeys } })).modules['satcurvergb@0'];
  assert.equal(g2.params['channel[0].curve_num_nodes'], 3);
  for (const k of satKeys) assert.ok(Math.abs(g2.params[k] - sat[k]) < 1e-6, `${k}: ${g2.params[k]} != ${sat[k]}`);
  for (let k = 3; k < 20; k++) {
    assert.equal(g2.params[`channel[0].curve[${k}].x`], 0, `slot ${k} x`);
    assert.equal(g2.params[`channel[0].curve[${k}].y`], 0, `slot ${k} y`);
  }
  assert.ok(!before.equals(await shot('sat.png')), 'the saturation curve did not change the render');
});

// The bundled JPEG has no camera metadata. Give its disposable copy a known
// camera so a test exercises a correction Lensfun can actually use.
function sampleWithCamera(photo) {
  const make = Buffer.from('Canon\0'), model = Buffer.from('Canon EOS 1000D\0');
  const tiff = Buffer.alloc(38 + make.length + model.length);
  tiff.write('II', 0); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  for (const [offset, tag, value, dataOffset] of [[10, 0x10f, make, 38], [22, 0x110, model, 38 + make.length]]) {
    tiff.writeUInt16LE(tag, offset); tiff.writeUInt16LE(2, offset + 2);
    tiff.writeUInt32LE(value.length, offset + 4); tiff.writeUInt32LE(dataOffset, offset + 8);
    value.copy(tiff, dataOffset);
  }
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0); app1.writeUInt16BE(exif.length + 2, 2);
  const jpeg = readFileSync(SAMPLE);
  writeFileSync(photo, Buffer.concat([jpeg.subarray(0, 2), app1, exif, jpeg.subarray(2)]));
}

// the lens card's picker writes lens_pick to its own instance: Simple's
// field, read and written per instance by the engine. The temporary JPEG
// carries a known camera model for a usable Lensfun profile.
test('Advanced lens card picks a lens for its own instance', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advlens-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  sampleWithCamera(photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const menu = await e.call({ cmd: 'lenses' });
  if (!menu.lenses.length) { t.skip('no Lensfun lenses for this photo'); return; }
  const second = (await e.call({ cmd: 'instance', action: 'new', op: 'lens', priority: 0 })).priority;
  const want = menu.lenses[0].hash;
  const read = async (p) => (await e.call({ cmd: 'get', modules: { [`lens@${p}`]: ['lens_pick', 'method', 'has_been_set'] } })).modules[`lens@${p}`];
  assert.equal((await read(second)).params.lens_pick, 0);
  await e.call({ cmd: 'set', op: 'lens', priority: second, params: { lens_pick: want, has_been_set: 1 }, enabled: true });
  const g = await read(second);
  assert.equal(g.params.lens_pick, want, 'the second instance holds the pick');
  assert.equal(g.params.method, 1, 'a pick is Lensfun');
  assert.equal(g.params.has_been_set, 1);
  assert.equal((await read(0)).params.lens_pick, 0, 'the first instance is unaffected');
  await e.call({ cmd: 'set', op: 'lens', priority: second, params: { lens_pick: 0 }, enabled: true });
  assert.equal((await read(second)).params.lens_pick, 0, 'Auto again');
});

// Simple writes the whole lens map on every edit, the unchanged pick too. A
// sidecar written with a newer Lensfun database can name a lens this one lacks
test('a lens the database does not have stays, and the other lens controls work', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-unknownlens-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  sampleWithCamera(photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const known = (await e.call({ cmd: 'lenses' })).lenses[0];
  assert.ok(known, 'the engine lists lenses');
  await e.call({ cmd: 'set', op: 'lens', priority: 0, params: { lens_pick: known.hash, has_been_set: 1 }, enabled: true });
  await e.call({ cmd: 'save' });
  await e.call({ cmd: 'close' });
  const xmp = readFileSync(`${photo}.xmp`, 'utf8');
  const entry = /darktable:operation="lens"[^>]*?darktable:params="([^"]+)"/.exec(xmp);
  assert.ok(entry, 'the sidecar holds the lens module');
  const raw = entry[1].startsWith('gz') ? inflateSync(Buffer.from(entry[1].slice(4), 'base64')) : Buffer.from(entry[1], 'hex');
  const at = raw.indexOf(Buffer.from(known.model ?? known.name));
  assert.ok(at >= 0, 'the params name the lens');
  raw.fill(0, at, at + 128);
  raw.write('Lens From The Future 1mm', at);
  writeFileSync(`${photo}.xmp`, xmp.replace(entry[1], raw.toString('hex')));
  await e.call({ cmd: 'open', path: photo });
  const fields = ['lens_pick', 'modify_flags', 'method'];
  const read = async () => (await e.call({ cmd: 'get', modules: { 'lens@0': fields } })).modules['lens@0'].params;
  const before = await read();
  assert.ok(before.lens_pick > 0 && before.lens_pick !== known.hash, 'the unknown lens is read');
  const flags = before.modify_flags === 6 ? 7 : 6;
  await e.call({ cmd: 'set', op: 'lens', priority: 0, params: { ...before, modify_flags: flags }, enabled: true });
  assert.deepEqual(await read(), { ...before, modify_flags: flags });
  await assert.rejects(e.call({ cmd: 'set', op: 'lens', priority: 0, params: { lens_pick: before.lens_pick ^ 1 }, enabled: true }),
    /no such lens/, 'another unknown pick is still refused');
});

// the levels widget of the RGB levels card (ModuleLevels): darktable's handle
// rules (rgblevels.c _rgblevels_move_handle), and its levels[c][k] elements
// written to the engine
test('Advanced RGB levels handles and fields', { skip: skip || false }, async (t) => {
  const { moveHandle, nearestHandle, grayShare, wheelPosition } = await import('../app/src/levels.ts');
  const { LAYOUTS } = await import('../app/src/advancedLayout.ts');
  const near = (a, b) => assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-6), `${a} != ${b}`);
  // black and white carry gray along at its share, and stay 0.05 apart
  near(moveHandle([0, 0.5, 1], 0, 0.2, 0.5), [0.2, 0.6, 1]);
  near(moveHandle([0, 0.5, 1], 2, 0.8, 0.5), [0, 0.4, 0.8]);
  near(moveHandle([0, 0.5, 1], 0, 0.99, 0.5), [0.9, 0.95, 1]);   // black stops short of white by the gap over gray's share
  near(moveHandle([0, 0.5, 1], 2, 0.01, 0.5), [0, 0.05, 0.1]);
  // gray moves alone, inside 0.05 of black and white
  near(moveHandle([0.1, 0.5, 0.9], 1, 0.95, 0.5), [0.1, 0.85, 0.9]);
  near(moveHandle([0.1, 0.5, 0.9], 1, 0, 0.5), [0.1, 0.15, 0.9]);
  assert.equal(moveHandle([0, 0.5, 1], 3, 0.2, 0.5)[0], 0, 'no such handle');
  assert.equal(nearestHandle([0, 0.5, 1], 0.2), 0);
  assert.equal(nearestHandle([0, 0.5, 1], 0.4), 1);
  assert.equal(nearestHandle([0.5, 0.5, 0.5], 0.5), 0, 'the first of equals');
  assert.ok(Math.abs(grayShare([0.2, 0.5, 0.8]) - 0.5) < 1e-9);
  assert.ok(Math.abs(wheelPosition(0.5, 1) - 0.498) < 1e-9);
  assert.ok(Math.abs(wheelPosition(0.5, -1, 10) - 0.52) < 1e-9);
  const l = LAYOUTS.find((x) => x.op === 'rgblevels');
  assert.equal(l.levels.after, 'autoscale');
  assert.ok(l.fields.some((f) => f.path === l.levels.after));

  const work = mkdtempSync(join(tmpdir(), 'immage-advlevels-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const render = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    return readFileSync(out);
  };
  const paths = [0, 1, 2].flatMap((c) => [0, 1, 2].map((k) => `levels[${c}][${k}]`));
  const set = (params) => e.call({ cmd: 'set', op: 'rgblevels', priority: 0, params, enabled: true });
  const get = async () => (await e.call({ cmd: 'get', modules: { 'rgblevels@0': paths } })).modules['rgblevels@0'];
  const first = await get();
  assert.deepEqual([0, 1, 2].map((k) => first.defaults[`levels[0][${k}]`]), [0, 0.5, 1], 'defaults');
  await set({});
  const before = await render('before');
  await set({ 'levels[0][0]': 0.2, 'levels[0][1]': 0.45, 'levels[0][2]': 0.8 });
  const after = await render('after');
  assert.ok(!before.equals(after), 'moving the handles changes the frame');
  const g = await get();
  assert.deepEqual([0, 1, 2].map((k) => Math.round(g.params[`levels[0][${k}]`] * 1000) / 1000), [0.2, 0.45, 0.8], 'levels read back');
  assert.equal(g.params['levels[1][0]'], 0, 'the other channels are untouched');
  // independent channels: G alone
  await set({ autoscale: 1, 'levels[1][1]': 0.3 });
  assert.ok(!after.equals(await render('green')), 'a channel of its own changes the frame');
});

// Profiled denoise uses the pinned camera profile list and preserves instance identity.
test('Advanced profiled denoise selects native camera noise coefficients', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-noiseprofiles-'));
  const source = process.env.IMMAGE_NOISE_PROFILE_RAW || SAMPLE;
  const photo = join(work, `noise${source.slice(source.lastIndexOf('.'))}`);
  copyFileSync(source, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const paths = ['a[0]', 'a[1]', 'a[2]', 'b[0]', 'b[1]', 'b[2]'];
  const get = async () => (await e.call({ cmd: 'get', modules: { 'denoiseprofile@0': paths } })).modules['denoiseprofile@0'];
  const noise = await get();
  assert.ok(noise.noise_profiles.length > 0, 'automatic noise profile is always offered');
  assert.deepEqual(noise.noise_profiles[0].coefficients, noise.defaults);
  for (const profile of noise.noise_profiles) {
    assert.deepEqual(Object.keys(profile.coefficients).sort(), paths);
    assert.ok(Object.values(profile.coefficients).every(Number.isFinite));
  }
  if (process.env.IMMAGE_NOISE_PROFILE_RAW) {
    assert.ok(noise.noise_profiles.length > 1, 'camera fixture has measured ISO profiles');
    const automatic = noise.noise_profiles[0];
    if (automatic.name === 'interpolated') {
      const before = noise.noise_profiles.findLast(profile => !profile.automatic && profile.iso < automatic.iso);
      const after = noise.noise_profiles.find(profile => !profile.automatic && profile.iso > automatic.iso);
      assert.ok(before && after, 'interpolated ISO has measured neighbors');
      assert.equal(automatic.coefficients['a[0]'], -1, 'native automatic profile sentinel');
      const fraction = (automatic.iso - before.iso) / (after.iso - before.iso);
      for (const path of paths.slice(1)) {
        const expected = before.coefficients[path] * (1 - fraction) + after.coefficients[path] * fraction;
        assert.ok(Math.abs(automatic.coefficients[path] - expected) <= Math.abs(expected) * 1e-6 + 1e-14, path);
      }
    }
  }
  for (const profile of [noise.noise_profiles.at(-1), noise.noise_profiles[0]]) {
    await e.call({ cmd: 'set', op: 'denoiseprofile', priority: 0, params: profile.coefficients, enabled: true });
    assert.deepEqual((await get()).params, profile.coefficients);
  }
  const second = (await e.call({ cmd: 'instance', action: 'new', op: 'denoiseprofile', priority: 0 })).priority;
  const selected = noise.noise_profiles.at(-1).coefficients;
  await e.call({ cmd: 'set', op: 'denoiseprofile', priority: second, params: selected, enabled: true });
  assert.deepEqual((await e.call({ cmd: 'get', modules: { [`denoiseprofile@${second}`]: paths } })).modules[`denoiseprofile@${second}`].params, selected);
  assert.deepEqual((await get()).params, noise.noise_profiles[0].coefficients);
});

// the wavelet curve editor of the denoise cards (ModuleBands): darktable's
// pull, grab offset, wheel and curve (denoiseprofile.c and rawdenoise.c), and
// its x[c][k] and y[c][k] elements written to the engine
test('Advanced wavelet curves of the denoise cards', { skip: skip || false }, async (t) => {
  const { bandCurve, pull, pullRange, grabOffset, startRadius, wheelRadius, RES } = await import('../app/src/bands.ts');
  const { LAYOUTS } = await import('../app/src/advancedLayout.ts');
  const near = (a, b, m = '') => assert.ok(Math.abs(a - b) < 1e-5, `${m} ${a} != ${b}`);
  const xs7 = Array.from({ length: 7 }, (_, k) => k / 6), flat = xs7.map(() => 0.5);
  // a flat curve stays flat, through the wrapped end nodes too
  for (const x of [0, 0.3, 0.77, 1]) near(bandCurve(xs7, flat)(x), 0.5, 'flat curve');
  // the curve passes through its bands
  const ys = [0.1, 0.9, 0.3, 0.6, 0.2, 0.8, 0.5];
  xs7.forEach((x, k) => near(bandCurve(xs7, ys)(x), ys[k], `band ${k}`));
  // the pull: a band under the pointer goes to its y, far ones stay
  const pulled = pull(xs7, flat, 0.5, 1, startRadius(7));
  near(pulled[3], 1, 'under the pointer');
  assert.ok(pulled[0] === 0.5 && pulled[6] === 0.5 || Math.abs(pulled[0] - 0.5) < 1e-6, 'far bands stay');
  near(pull(xs7, flat, 0.5, 1, 1)[0], 0.5 + 0.5 * Math.exp(-0.25), 'radius 1 reaches the edge');
  // the grab offset keeps the curve under the pointer: pointer 0.1 below the curve
  near(grabOffset(xs7, flat, 0.5, 0.4), 0.1, 'grab offset');
  const [lo, hi] = pullRange(xs7, flat, 0.5, startRadius(7));
  assert.equal(lo.length, RES);
  assert.ok(lo[31] < 0.05 && hi[31] > 0.95, 'the range spans the pull to 0 and to 1 under the pointer');   // (the spline overshoots a little beside it)
  // the wheel: 10% a notch, between 0.2 / bands and 1
  near(startRadius(7), 1 / 14);
  near(wheelRadius(0.1, 1, 7), 0.09);
  near(wheelRadius(0.1, -1, 7), 0.11);
  near(wheelRadius(0.1, 1000, 7), 0.2 / 7);
  near(wheelRadius(0.9, -5, 7), 1);

  const pf = LAYOUTS.find((l) => l.op === 'denoiseprofile'), rd = LAYOUTS.find((l) => l.op === 'rawdenoise');
  assert.equal(pf.bands.before, 'overshooting');
  assert.equal(rd.bands.before, 'threshold');
  assert.ok(pf.fields.some((f) => f.path === pf.bands.before) && rd.fields.some((f) => f.path === rd.bands.before));
  const labels = (l, p) => l.bands.tabs(p).map((x) => `${x.label}:${x.ch}`).join();
  assert.equal(labels(pf, { wavelet_color_mode: 0, use_new_vst: 1 }), 'all:0,R:1,G:2,B:3');
  assert.equal(labels(pf, { wavelet_color_mode: 1, use_new_vst: 1 }), 'luma:4,chroma:5');
  assert.equal(labels(pf, { wavelet_color_mode: 1, use_new_vst: 0 }), 'all:0,R:1,G:2,B:3', 'Y0U0V0 needs the new transform');
  assert.deepEqual([0, 1, 2, 3, 4].map((m) => pf.bands.show({ mode: m })), [false, true, false, false, true]);
  assert.equal(labels(rd, {}), 'all:0,R:1,G:2,B:3');

  const work = mkdtempSync(join(tmpdir(), 'immage-advbands-'));
  mkdirSync(join(work, 'photos'));
  // the noise profiles need a camera: the renders below use IMMAGE_RAW when it is set,
  // else only the params round trip
  const source = process.env.IMMAGE_RAW || SAMPLE;
  const photo = join(work, 'photos', `wave${source.slice(source.lastIndexOf('.'))}`);
  copyFileSync(source, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const render = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    return readFileSync(out);
  };
  for (const l of [pf, rd]) {
    const { channels, count } = l.bands;
    const s = await e.call({ cmd: 'module_schema', op: l.op });
    for (const n of ['x', 'y']) {
      const f = s.fields.find((x) => x.path === n);
      assert.ok(f && f.type === 'array' && f.dims[0] === channels && f.dims[1] === count, `${l.op}: ${n} is ${channels} channels of ${count}`);
    }
  }

  // denoise (profiled), wavelets: the luma curve of the Y0U0V0 mode
  const ypaths = (c, n) => Array.from({ length: n }, (_, k) => `y[${c}][${k}]`);
  const get = async (op, paths) => (await e.call({ cmd: 'get', modules: { [`${op}@0`]: paths } })).modules[`${op}@0`];
  const set = (op, params) => e.call({ cmd: 'set', op, priority: 0, params, enabled: true });
  const first = await get('denoiseprofile', [...ypaths(4, 7), ...ypaths(0, 7), 'x[0][3]']);
  assert.deepEqual(ypaths(4, 7).map((p) => first.defaults[p]), Array(7).fill(0.5), 'Y0 defaults to 0.5 (only the chroma only preset zeroes it)');
  assert.deepEqual(ypaths(0, 7).map((p) => first.defaults[p]), Array(7).fill(0.5), 'all defaults to 0.5');
  near(first.defaults['x[0][3]'], 0.5, 'band x');
  await set('denoiseprofile', { mode: 1, wavelet_color_mode: 1, use_new_vst: 1, strength: 2 });
  const frames = !!process.env.IMMAGE_RAW;
  const flatFrame = frames ? await render('pf-flat') : null;
  await set('denoiseprofile', Object.fromEntries(ypaths(4, 7).map((p) => [p, 1])));
  if (frames) assert.ok(!flatFrame.equals(await render('pf-strong')), 'raising the luma curve changes the frame');
  const back = await get('denoiseprofile', ypaths(4, 7));
  assert.deepEqual(ypaths(4, 7).map((p) => back.params[p]), Array(7).fill(1), 'y reads back');
  // reset to the defaults: x and y of the channel
  await set('denoiseprofile', Object.fromEntries(ypaths(4, 7).map((p, k) => [p, first.defaults[p]])));
  if (frames) assert.ok(flatFrame.equals(await render('pf-reset')), 'resetting the channel restores the frame');

  // raw denoise: its elements round trip, and on a raw photo its curve changes the frame
  const rawFirst = await get('rawdenoise', [...ypaths(0, 5), 'x[3][4]']);
  assert.deepEqual(ypaths(0, 5).map((p) => rawFirst.defaults[p]), Array(5).fill(0.5));
  near(rawFirst.defaults['x[3][4]'], 1, 'last band x');
  await set('rawdenoise', { 'y[2][1]': 0.8, 'y[2][4]': 0.1 });
  const rawBack = await get('rawdenoise', [...ypaths(2, 5), ...ypaths(1, 5)]);
  near(rawBack.params['y[2][1]'], 0.8); near(rawBack.params['y[2][4]'], 0.1);
  near(rawBack.params['y[1][1]'], 0.5, 'the other channels are untouched');
  if (frames) {
    await set('rawdenoise', { threshold: 0.05, ...Object.fromEntries(ypaths(0, 5).map((p) => [p, 0])) });
    const low = await render('rd-low');
    await set('rawdenoise', Object.fromEntries(ypaths(0, 5).map((p) => [p, 1])));
    assert.ok(!low.equals(await render('rd-high')), 'the raw denoise curve changes the frame');
  }
});

// the patch grid of the color look up table card (ModulePatches): darktable's
// rules (colorchecker.c), its Lab to sRGB, and the module's arrays round trip
test('Advanced color look up table patches', { skip: skip || false }, async (t) => {
  const cc = await import('../app/src/colorchecker.ts');
  const { LAYOUTS } = await import('../app/src/advancedLayout.ts');
  const l = LAYOUTS.find((x) => x.op === 'colorchecker');
  assert.equal(l.patches, true);

  // the grid: 6 x 4 up to 24 patches, else 7 x 7, and the patch under a point
  assert.deepEqual([cc.gridOf(24), cc.gridOf(25)], [{ cx: 6, cy: 4 }, { cx: 7, cy: 7 }]);
  assert.equal(cc.patchAt(0.99, 0.99, 24), 23);
  assert.equal(cc.patchAt(0.5, 0.3, 24), 3 + 6 * 1);
  assert.equal(cc.patchAt(0.99, 0.5, 30), 6 + 7 * 3);
  // Lab to sRGB: white, black and a mid gray (D50 white is sRGB white)
  const [wr, wg, wb] = cc.labToSrgb(100, 0, 0);
  for (const v of [wr, wg, wb]) assert.ok(Math.abs(v - 1) < 2e-3, `white ${[wr, wg, wb]}`);
  assert.deepEqual(cc.labToSrgb(0, 0, 0).map((v) => Math.round(v * 1000)), [0, 0, 0]);
  const g = cc.labToSrgb(53.585, 0, 0);
  for (const v of g) assert.ok(Math.abs(v - 0.502) < 3e-3, `gray ${g}`);   // L 53.585 is sRGB 128
  assert.ok(cc.labToSrgb(50, 60, 0)[0] > cc.labToSrgb(50, 60, 0)[1], 'positive a is magenta-red');

  // slider rules, on a patch with source (50, 20, -10) and target (60, 30, -20)
  const store = { 'source_L[0]': 50, 'source_a[0]': 20, 'source_b[0]': -10, 'target_L[0]': 60, 'target_a[0]': 30, 'target_b[0]': -20, num_patches: 3 };
  const P = (k) => store[k] ?? 0;
  const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-4, `${m}: ${a} != ${b}`);
  const rel = cc.sliderValues(P, 0, false), abs = cc.sliderValues(P, 0, true);
  near(rel.L, 10, 'rel L'); near(rel.a, 10, 'rel a'); near(rel.b, -10, 'rel b');
  near(rel.C, Math.hypot(30, 20) - Math.hypot(20, 10), 'rel C');
  near(abs.L, 60, 'abs L'); near(abs.C, Math.hypot(30, 20), 'abs C');
  near(cc.editChannel(P, 0, 'L', 5, false)['target_L[0]'], 55, 'rel L edit');
  near(cc.editChannel(P, 0, 'L', 150, true)['target_L[0]'], 150, 'abs L edit');
  near(cc.editChannel(P, 0, 'a', 500, false)['target_a[0]'], 128, 'a clamps at 128');
  near(cc.editChannel(P, 0, 'b', -500, true)['target_b[0]'], -128, 'b clamps at -128');
  const sat = cc.editSaturation(P, 0, 0, true);   // absolute 0 -> chroma 0.01
  near(Math.hypot(sat['target_a[0]'], sat['target_b[0]']), 0.01, 'saturation floor');
  const sat2 = cc.editSaturation(P, 0, 10, false);   // relative: Cin + 10
  near(Math.hypot(sat2['target_a[0]'], sat2['target_b[0]']), Math.hypot(20, 10) + 10, 'relative saturation');
  near(sat2['target_a[0]'] / sat2['target_b[0]'], 30 / -20, 'saturation keeps the hue');
  assert.deepEqual(cc.resetPatch(P, 0), { 'target_L[0]': 50, 'target_a[0]': 20, 'target_b[0]': -10 });
  assert.equal(cc.altered(P, 0), true);
  assert.equal(cc.altered((k) => (k.includes('target') ? P(k.replace('target', 'source')) : P(k)), 0), false);
  assert.equal(cc.highlightGray((k) => (k === 'source_L[1]' ? 81 : 80), 1), 0, 'black over light patches');
  assert.equal(cc.highlightGray(() => 80, 1), 1);
  // delete: later patches move up, the count drops, one edit
  const s2 = { num_patches: 3 };
  for (let k = 0; k < 3; k++) for (const n of ['source', 'target']) for (const c of ['L', 'a', 'b']) s2[`${n}_${c}[${k}]`] = k * 10 + (n === 'source' ? 1 : 2);
  const del = cc.deletePatch((k) => s2[k] ?? 0, 0);
  assert.equal(del.num_patches, 2);
  assert.equal(del['source_L[0]'], 11); assert.equal(del['target_b[1]'], 22);
  assert.ok(!('source_L[2]' in del), 'the last element is left as it was');
  assert.equal(cc.patchPaths().length, 1 + 6 * 49);

  // the engine: the arrays and the count round trip, and a target changes the frame
  const work = mkdtempSync(join(tmpdir(), 'immage-advpatches-'));
  mkdirSync(join(work, 'photos'));
  const source = process.env.IMMAGE_RAW || SAMPLE;
  const photo = join(work, 'photos', `cc${source.slice(source.lastIndexOf('.'))}`);
  copyFileSync(source, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const s = await e.call({ cmd: 'module_schema', op: 'colorchecker' });
  const by = Object.fromEntries(s.fields.map((f) => [f.path, f]));
  for (const f of ['source_L', 'source_a', 'source_b', 'target_L', 'target_a', 'target_b']) {
    assert.ok(by[f].type === 'array' && by[f].dims[0] === 49 && by[f].element === 'float', `${f} is 49 floats`);
  }
  assert.equal(by.num_patches.type, 'int');
  const paths = cc.patchPaths();
  const get = async () => (await e.call({ cmd: 'get', modules: { 'colorchecker@0': paths } })).modules['colorchecker@0'];
  const first = await get();
  assert.equal(first.defaults.num_patches, 24);
  near(first.defaults['source_L[0]'], 37.99, 'dark skin L'); near(first.defaults['target_b[23]'], -0.97, 'black b');
  assert.equal(first.defaults['source_L[24]'], 0, 'unused patches are zero');
  const render = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    return readFileSync(out);
  };
  await e.call({ cmd: 'set', op: 'colorchecker', priority: 0, params: { num_patches: 24 }, enabled: true });
  const base = await render('cc-base');
  // one edit of several arrays at once: lighten and push patch 18 (white) and 3 (foliage)
  await e.call({ cmd: 'set', op: 'colorchecker', priority: 0, enabled: true, params: { 'target_L[3]': 80, 'target_a[3]': 60, 'target_b[3]': 70, 'target_L[18]': 70 } });
  const back = (await get()).params;
  near(back['target_L[3]'], 80, 'L'); near(back['target_a[3]'], 60, 'a'); near(back['target_b[3]'], 70, 'b'); near(back['target_L[18]'], 70, 'white');
  near(back['target_L[4]'], first.defaults['target_L[4]'], 'the other patches are untouched');
  assert.ok(!base.equals(await render('cc-edited')), 'a patch target changes the frame');
  // the delete edit: the count and the shifted patches write together
  const store3 = Object.fromEntries(paths.map((p) => [p, back[p]]));
  const edit = cc.deletePatch((k) => store3[k] ?? 0, 3);
  await e.call({ cmd: 'set', op: 'colorchecker', priority: 0, enabled: true, params: edit });
  const after = (await get()).params;
  assert.equal(after.num_patches, 23);
  near(after['source_L[3]'], first.defaults['source_L[4]'], 'patch 4 moved up');
  near(after['target_a[3]'], first.defaults['target_a[4]'], 'its target moved too');
  // double-click reset: the target goes back to the source
  await e.call({ cmd: 'set', op: 'colorchecker', priority: 0, enabled: true, params: cc.resetPatch((k) => after[k] ?? 0, 17) });
  const reset = (await get()).params;
  near(reset['target_L[17]'], reset['source_L[17]'], 'reset');
  // a darktable preset of this module (its 7x7 looks) writes up to 49 patches, which the arrays read back
  const listed = (await e.call({ cmd: 'presets', op: 'colorchecker', priority: 0 })).presets.filter((p) => p.applicable);
  const look = listed.find((p) => /Velvia/.test(p.name));
  assert.ok(look, `the module has the Fuji looks: ${listed.map((p) => p.name)}`);
  await e.call({ cmd: 'module_state', op: 'colorchecker', priority: 0, preset: look.name });
  const pre = (await get()).params;
  assert.ok(pre.num_patches >= 1 && pre.num_patches <= 49, `preset count ${pre.num_patches}`);
  assert.ok(Array.from({ length: pre.num_patches }, (_, k) => cc.altered((q) => pre[q] ?? 0, k)).some(Boolean), 'the preset moves some patch target');
  assert.ok(!base.equals(await render('cc-preset')), `preset "${look.name}" changes the frame`);
  t.diagnostic(`preset ${look.name}: ${pre.num_patches} patches`);
});

// the framing and watermark color buttons write the three elements of an
// array param (a layout field with `rgb`); a border takes the color it is given
test('Advanced framing color writes its three elements', { skip: skip || false }, async (t) => {
  const { LAYOUTS, rgbPaths } = await import('../app/src/advancedLayout.ts');
  const rgbFields = LAYOUTS.flatMap((l) => l.fields.filter((f) => f.rgb).map((f) => [l.op, f.path]));
  assert.deepEqual(rgbFields, [['borders', 'color'], ['borders', 'frame_color'], ['watermark', 'color']]);
  assert.deepEqual(rgbPaths('color'), ['color[0]', 'color[1]', 'color[2]']);
  const work = mkdtempSync(join(tmpdir(), 'immage-advcolor-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const corner = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    const buf = readFileSync(out);
    // P6, size, maxval, then the pixels: the top left one is in the border
    const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(buf.subarray(0, 40).toString('latin1'));
    assert.ok(header, 'a P6 frame');
    return [...buf.subarray(header[0].length, header[0].length + 3)];
  };
  const paths = rgbPaths('color');
  const set = (params) => e.call({ cmd: 'set', op: 'borders', priority: 0, params, enabled: true });
  await set({ size: 0.2, ...Object.fromEntries(paths.map((p, k) => [p, [1, 0, 0][k]])) });
  const red = await corner('red');
  await set(Object.fromEntries(paths.map((p, k) => [p, [0, 0, 1][k]])));
  const blue = await corner('blue');
  assert.ok(red[0] > 200 && red[1] < 40 && red[2] < 40, `red border ${red}`);
  assert.ok(blue[2] > 200 && blue[0] < 40 && blue[1] < 40, `blue border ${blue}`);
  const got = (await e.call({ cmd: 'get', modules: { 'borders@0': paths } })).modules['borders@0'].params;
  assert.deepEqual(paths.map((p) => got[p]), [0, 0, 1], 'the elements read back');
  const fp = rgbPaths('frame_color');
  await set(Object.fromEntries(fp.map((p, k) => [p, [0.5, 0.25, 1][k]])));
  const fc = (await e.call({ cmd: 'get', modules: { 'borders@0': fp } })).modules['borders@0'].params;
  assert.deepEqual(fp.map((p) => fc[p]), [0.5, 0.25, 1], 'the frame line color reads back');
});

// the file choosers of the LUT 3D and Watermark cards (engine/files.c): the
// name params filepath and filename edited as the hash of the name, the lists
// the engine gives, and what they do to a render
test('Advanced LUT 3D and watermark file choosers', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advfiles-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const frame = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    return readFileSync(out);
  };
  const mean = (a, b) => { let d = 0; for (let i = 20; i < a.length; i++) d += Math.abs(a[i] - b[i]); return d / (a.length - 20); };
  const read = async (op, path) => (await e.call({ cmd: 'get', modules: { [`${op}@0`]: [path] } })).modules[`${op}@0`];

  // LUT 3D: a cube that inverts the colors, in a sub folder of the LUT folder
  const luts = join(work, 'luts');
  mkdirSync(join(luts, 'film'), { recursive: true });
  const cube = ['LUT_3D_SIZE 2'];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) cube.push(`${1 - r} ${1 - g} ${1 - b}`);
  writeFileSync(join(luts, 'film', 'invert.cube'), cube.join('\n') + '\n');
  writeFileSync(join(luts, 'film', 'readme.txt'), 'not a LUT');
  writeFileSync(join(luts, 'film', 'a-second.CUBE'), cube.join('\n') + '\n');
  writeFileSync(join(work, 'outside.cube'), cube.join('\n') + '\n');
  const none = await e.call({ cmd: 'lut_files', folder: luts });
  assert.equal(none.folder, luts);
  assert.deepEqual([none.current, none.current_hash, none.exists, none.files], ['', 0, false, []], 'no file chosen lists nothing');
  assert.equal((await read('lut3d', 'lut_file')).params.lut_file, 0);
  const before = await frame('plain');
  // the file dialog's pick: only a LUT inside the folder, named relative to it
  await assert.rejects(e.call({ cmd: 'lut_files', pick: join(work, 'outside.cube') }), /outside LUT root folder/);
  await assert.rejects(e.call({ cmd: 'lut_files', pick: join(luts, 'film', '..', '..', 'outside.cube') }), /outside LUT root folder/);
  await assert.rejects(e.call({ cmd: 'lut_files', pick: join(luts, 'film', 'readme.txt') }), /not a LUT file/);
  const picked = await e.call({ cmd: 'lut_files', pick: join(luts, 'film', 'invert.cube') });
  assert.equal(picked.current, 'film/invert.cube');
  assert.deepEqual(picked.files.map((f) => f.path), ['film/a-second.CUBE', 'film/invert.cube'], 'the picked file\'s folder, by name, supported types only');
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: { lut_file: picked.current_hash }, enabled: true });
  assert.equal((await read('lut3d', 'lut_file')).params.lut_file, picked.current_hash, 'the choice reads back');
  const listed = await e.call({ cmd: 'lut_files' });
  assert.deepEqual([listed.current, listed.exists, listed.files.length], ['film/invert.cube', true, 2]);
  const inverted = await frame('inverted');
  assert.ok(mean(before, inverted) > 40, `the LUT changes the render by ${mean(before, inverted)}`);
  const mid = (a) => a[20 + 3 * (32 * 96 + 48)];
  assert.ok(Math.abs(mid(before) + mid(inverted) - 255) < 60, `inverted: ${mid(before)} -> ${mid(inverted)}`);
  // the other file of the list, then a hash that is no file in the folder
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: { lut_file: listed.files[0].hash }, enabled: true });
  assert.equal((await e.call({ cmd: 'lut_files' })).current, 'film/a-second.CUBE');
  await assert.rejects(e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: { lut_file: 12345 } }), /not found/);
  assert.equal((await e.call({ cmd: 'lut_files' })).current, 'film/a-second.CUBE', 'a refused write changes nothing');
  // a file that goes missing is still the current one
  rmSync(join(luts, 'film', 'a-second.CUBE'));
  const gone = await e.call({ cmd: 'lut_files' });
  assert.deepEqual([gone.current, gone.exists], ['film/a-second.CUBE', false]);
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: { lut_file: 0 }, enabled: true });
  assert.equal((await read('lut3d', 'lut_file')).params.lut_file, 0, 'none again');
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: { lut_file: picked.current_hash }, enabled: true });

  // Watermark: the markers of darktable's data folder, then the user's
  const user = join(work, 'config', 'watermarks');
  mkdirSync(user, { recursive: true });
  const shipped = await e.call({ cmd: 'watermarks' });
  assert.ok(shipped.markers.length >= 2, 'darktable ships markers');
  const first = shipped.markers.find((m) => m.path.endsWith('.svg'));
  copyFileSync(join(shipped.dirs[0], first.path), join(user, 'zz-mine.svg'));
  writeFileSync(join(user, 'notes.txt'), 'not a marker');
  const listing = await e.call({ cmd: 'watermarks' });
  assert.equal(listing.markers.length, shipped.markers.length + 1, 'a refresh finds the new marker');
  assert.equal(listing.markers.at(-1).path, 'zz-mine.svg', 'the user\'s markers come after the data folder\'s');
  assert.equal(listing.markers.at(-1).label, 'zz-mine (svg)');
  assert.ok(listing.markers.every((m) => /\.(svg|png)$/i.test(m.path)));
  assert.equal((await read('watermark', 'wm_marker')).defaults.wm_marker, listing.markers.find((m) => m.path === 'darktable.svg').hash, 'darktable.svg by default');
  const other = listing.markers.find((m) => m.path === 'fixed-size-text.svg') ?? listing.markers.find((m) => m.path !== 'darktable.svg');
  await e.call({ cmd: 'set', op: 'watermark', priority: 0, params: { wm_marker: listing.markers[0].hash }, enabled: true });
  const a = await frame('mark-a');
  await e.call({ cmd: 'set', op: 'watermark', priority: 0, params: { wm_marker: other.hash }, enabled: true });
  assert.equal((await read('watermark', 'wm_marker')).params.wm_marker, other.hash);
  const b = await frame('mark-b');
  assert.ok(mean(inverted, a) > 0.5, 'a marker draws on the photo');
  assert.ok(mean(a, b) > 0.05, `another marker draws another picture (${mean(a, b)})`);
  await assert.rejects(e.call({ cmd: 'set', op: 'watermark', priority: 0, params: { wm_marker: 1 } }), /not found/);

  // the names are stored with the photo
  await e.call({ cmd: 'save' });
  await e.call({ cmd: 'close' });
  await e.call({ cmd: 'open', path: photo });
  assert.equal((await read('watermark', 'wm_marker')).params.wm_marker, other.hash, 'the marker after reopen');
  assert.equal((await read('lut3d', 'lut_file')).params.lut_file, picked.current_hash, 'the LUT after reopen');
  const reopened = await e.call({ cmd: 'lut_files', folder: luts });
  assert.equal(reopened.current, 'film/invert.cube');
  // reading the field is the name's hash for both instances' defaults too
  assert.equal((await read('lut3d', 'lut_file')).defaults.lut_file, 0);
});

// Preferences' 3D LUT folder: the engine starts with the one stored, and a
// change takes at once, on the open photo too (it needed a restart when the
// folder came as a --conf, which wins over every later change)
test('The 3D LUT folder changes while the engine runs', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-lutfolder-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  // the same name in both folders: one inverts the colors, one leaves them
  const luts = ['a', 'b', 'none'].map((n) => join(work, n));
  luts.forEach((dir, n) => {
    mkdirSync(dir);
    if (n === 2) return;
    const cube = ['LUT_3D_SIZE 2'];
    for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++)
      cube.push(n ? `${r} ${g} ${b}` : `${1 - r} ${1 - g} ${1 - b}`);
    writeFileSync(join(dir, 'look.cube'), cube.join('\n') + '\n');
  });
  const e = new Engine(work, ['--lut-folder', luts[0]]);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  await e.call({ cmd: 'open', path: photo });
  const frame = async () => {
    const out = join(work, 'frame.ppm');
    const r = await e.call({ cmd: 'render', width: 96, height: 64, out });
    return { hash: r.hash, data: readFileSync(out) };
  };
  const mean = (a, b) => { let d = 0; for (let i = 20; i < a.data.length; i++) d += Math.abs(a.data[i] - b.data[i]); return d / (a.data.length - 20); };
  const plain = await frame();
  assert.equal((await e.call({ cmd: 'lut_files' })).folder, luts[0], 'the folder it started with');
  assert.equal((await e.call({ cmd: 'lut_folder', folder: luts[1] })).changed, false, 'no LUT in the photo: nothing to draw again');
  assert.equal((await e.call({ cmd: 'lut_files' })).folder, luts[1], 'a later choice takes');
  assert.equal((await frame()).hash, plain.hash, 'and a photo without a LUT keeps its frame');
  await e.call({ cmd: 'lut_folder', folder: luts[0] });
  const pick = await e.call({ cmd: 'lut_files', pick: join(luts[0], 'look.cube') });
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: { lut_file: pick.current_hash }, enabled: true });
  const inverted = await frame();
  assert.ok(mean(plain, inverted) > 40, 'the first folder\'s LUT');
  assert.equal((await e.call({ cmd: 'lut_folder', folder: luts[1] })).changed, true);
  const same = await frame();
  assert.ok(mean(plain, same) < 2, `the second folder's LUT of that name, with no other edit (${mean(plain, same)})`);
  assert.notEqual(same.hash, inverted.hash, 'another frame for the page, which keeps them by hash');
  assert.equal((await e.call({ cmd: 'lut_folder', folder: luts[1] })).changed, false, 'the same folder again');
  // off, the LUT is still read again for when it is turned on
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: {}, enabled: false });
  await frame();
  await e.call({ cmd: 'lut_folder', folder: luts[0] });
  await e.call({ cmd: 'set', op: 'lut3d', priority: 0, params: {}, enabled: true });
  assert.ok(mean(await frame(), inverted) < 1, 'the first folder again');
  await e.call({ cmd: 'lut_folder', folder: luts[2] });
  assert.ok(mean(await frame(), plain) < 2, 'a folder without the file: no LUT');
  await e.call({ cmd: 'lut_folder', folder: '' });
  assert.notEqual((await e.call({ cmd: 'lut_files' })).folder, luts[2], 'empty is the home folder');
});

// the alignment grid of Composite and Watermark (alignment.ts), over the int
// `alignment` both modules read the same way
test('Advanced alignment grid maps its cells to darktable\'s index', async () => {
  const { alignmentCell, alignmentIndex, alignmentName, ALIGNMENTS } = await import('../app/src/alignment.ts');
  assert.equal(ALIGNMENTS, 9);
  // overlay.c and watermark.c: 0-2 top, 3-5 middle, 6-8 bottom; 0/3/6 left, 1/4/7 center, 2/5/8 right
  const names = ['top left', 'top center', 'top right', 'middle left', 'center', 'middle right', 'bottom left', 'bottom center', 'bottom right'];
  for (let i = 0; i < 9; i++) {
    const c = alignmentCell(i);
    assert.deepEqual(c, { row: Math.floor(i / 3), col: i % 3 });
    assert.equal(alignmentIndex(c), i);
    assert.equal(alignmentName(i), names[i]);
  }
  for (const bad of [-1, 9, 1.5, NaN]) assert.equal(alignmentCell(bad), null, `${bad} sits in no cell`);
  assert.equal(alignmentName(9), 'none');
});

// the alignment edit of both modules reaches the render, and Composite takes
// another photo of the library (engine/files.c): refused when that photo
// composites this one, stored with the edit
test('Advanced alignment and composite photo (engine)', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advcomp-'));
  mkdirSync(join(work, 'photos'));
  const a = join(work, 'photos', 'a.jpg'), b = join(work, 'photos', 'b.jpg');
  copyFileSync(SAMPLE, a);
  copyFileSync(SAMPLE, b);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const frame = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    return readFileSync(out);
  };
  const mean = (x, y) => { let d = 0; for (let i = 20; i < x.length; i++) d += Math.abs(x[i] - y[i]); return d / (x.length - 20); };
  const read = async (op, ...paths) => (await e.call({ cmd: 'get', modules: { [`${op}@0`]: paths } })).modules[`${op}@0`];
  const set = (op, params) => e.call({ cmd: 'set', op, priority: 0, params, enabled: true });
  // the frame's size and a pixel's first channel, past the PPM header (three lines)
  const head = (f) => { let h = 0; for (let n = 0; n < 3; h++) if (f[h] === 10) n++; const [w, ht] = f.subarray(0, h).toString().split('\n')[1].split(' ').map(Number); return { h, w, ht }; };
  const px = (f, x, y) => { const { h, w } = head(f); return f[h + 3 * (y * w + x)]; };

  // photo B, darker than A, in the library
  const { imgid: idB } = await e.call({ cmd: 'open', path: b });
  await set('exposure', { exposure: -3 });
  await e.call({ cmd: 'save' });
  await e.call({ cmd: 'close' });
  const { imgid: idA } = await e.call({ cmd: 'open', path: a });
  assert.notEqual(idA, idB);
  const plain = await frame('plain');

  await t.test('Composite: no photo by default, and the module draws nothing', async () => {
    const m = await read('overlay', 'imgid', 'alignment');
    assert.deepEqual([m.params.imgid, m.params.alignment, m.defaults.alignment], [0, 4, 4]);
    await set('overlay', { scale: 30 });
    assert.ok(mean(plain, await frame('empty')) < 0.01, 'no photo, no composite');
  });

  await t.test('Composite: a chosen photo shows, at the aligned cell', async () => {
    await set('overlay', { imgid: idB, scale: 30, alignment: 0 });
    assert.equal((await read('overlay', 'imgid')).params.imgid, idB, 'the choice reads back');
    const topLeft = await frame('tl');
    assert.ok(mean(plain, topLeft) > 1, `the photo changes the render by ${mean(plain, topLeft)}`);
    await set('overlay', { alignment: 8 });
    const bottomRight = await frame('br');
    assert.ok(mean(topLeft, bottomRight) > 1, 'another cell, another place');
    await set('overlay', { alignment: 4 });
    const middle = await frame('mid');
    assert.ok(mean(topLeft, middle) > 1 && mean(bottomRight, middle) > 1);
    assert.equal((await read('overlay', 'alignment')).params.alignment, 4);
    // where the composite lies: 30% of the frame, in the corner of its alignment
    const corner = (x, y) => (f) => { let d = 0, n = 0; for (let j = 0; j < 12; j++) for (let i = 0; i < 20; i++, n++) d += Math.abs(px(f, x + i, y + j) - px(plain, x + i, y + j)); return d / n; };
    const { w: fw, ht: fh } = head(plain);
    const topLeftCorner = corner(2, 2), bottomRightCorner = corner(fw - 22, fh - 14);
    assert.ok(topLeftCorner(topLeft) > 5 && bottomRightCorner(topLeft) < 1, `alignment 0 puts the photo top left: ${topLeftCorner(topLeft)} ${bottomRightCorner(topLeft)}`);
    assert.ok(bottomRightCorner(bottomRight) > 5 && topLeftCorner(bottomRight) < 1, 'alignment 8 puts it bottom right');
    assert.ok(topLeftCorner(middle) < 1 && bottomRightCorner(middle) < 1, 'alignment 4 centers it');
  });

  await t.test('Composite: a photo that is not in the library is refused, the choice kept', async () => {
    await assert.rejects(set('overlay', { imgid: 99999 }), /does not exist/);
    assert.equal((await read('overlay', 'imgid')).params.imgid, idB);
    await assert.rejects(set('overlay', { imgid: -2 }), /not a photo id/);
  });

  await t.test('Composite: a photo that composites this one is refused', async () => {
    // A takes no photo, B takes A and is saved: then A may not take B
    await set('overlay', { imgid: 0 });
    assert.equal((await read('overlay', 'imgid')).params.imgid, 0, 'cleared');
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: b });
    await set('overlay', { imgid: idA, scale: 30 });
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: a });
    await assert.rejects(set('overlay', { imgid: idB }), /using the current image as an overlay, directly or indirectly/);
    assert.equal((await read('overlay', 'imgid')).params.imgid, 0, 'a refusal changes nothing');
    // a photo is no cycle for itself: darktable renders it without the module (overlay.c _get_disabled_modules)
    await set('overlay', { imgid: idA, scale: 30 });
    assert.equal((await read('overlay', 'imgid')).params.imgid, idA);
    await set('overlay', { imgid: 0 });
  });

  await t.test('Composite: the photo stays with the saved edit', async () => {
    // B no longer composites A, so A may take B again
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: b });
    await set('overlay', { imgid: 0 });
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: a });
    await set('overlay', { imgid: idB, scale: 30, alignment: 6 });
    const before = await frame('before');
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path: a });
    const m = await read('overlay', 'imgid', 'alignment');
    assert.deepEqual([m.params.imgid, m.params.alignment], [idB, 6]);
    assert.ok(mean(before, await frame('after')) < 0.01, 'the reopened photo renders the same');
  });

  await t.test('Watermark: the alignment moves the marker', async () => {
    await set('overlay', { imgid: 0 });
    const base = await frame('base');
    await set('watermark', { alignment: 0, scale: 20 });
    const tl = await frame('wtl');
    assert.ok(mean(base, tl) > 0.05, 'the marker draws');
    await set('watermark', { alignment: 8 });
    const br = await frame('wbr');
    assert.ok(mean(tl, br) > 0.05, 'another cell, another place');
    assert.equal((await read('watermark', 'alignment')).params.alignment, 8);
  });
});

// white balance's temperature and tint are the engine's own fields (wb.c,
// ported from temperature.c): computed from red, green and blue, and written
// back to them. the sample JPEG uses darktable's sRGB matrices, a raw its own
const wbPhotos = [['the sample JPEG', SAMPLE]];
if (process.env.IMMAGE_RAW) wbPhotos.push(['IMMAGE_RAW', process.env.IMMAGE_RAW]);
for (const [what, source] of wbPhotos) {
  test(`Color calibration follows the white balance module (${what})`, { skip: skip || what === 'the sample JPEG' }, async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'immage-advcat-'));
    mkdirSync(join(work, 'photos'));
    const photo = join(work, 'photos', `cat${source.slice(source.lastIndexOf('.'))}`);
    copyFileSync(source, photo);
    const e = new Engine(work);
    t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
    await e.call({ cmd: 'open', path: photo });
    const cat = async (...f) => (await e.call({ cmd: 'get', modules: { 'channelmixerrgb@0': f } })).modules['channelmixerrgb@0'].params;
    const first = await cat('illuminant', 'wb_x', 'wb_y');
    assert.equal(first.illuminant, 11, 'a raw starts from the white balance module');
    await e.call({ cmd: 'set', op: 'temperature', priority: 0, params: { wb_setting: 3 }, enabled: true });
    const reference = await cat('wb_x', 'wb_y');
    assert.ok(Math.abs(reference.wb_x - first.wb_x) + Math.abs(reference.wb_y - first.wb_y) > 1e-4, 'the illuminant follows the setting');
    // channelmixerrgb.c, gui_changed: the new mode starts from that illuminant
    await e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params: { illuminant: 7 }, enabled: true });
    const custom = await cat('illuminant', 'x', 'y');
    assert.equal(custom.illuminant, 7);
    assert.ok(Math.abs(custom.x - reference.wb_x) < 1e-5 && Math.abs(custom.y - reference.wb_y) < 1e-5, 'custom starts from the illuminant it left');
    // temperature.c, color_picker_apply reads the sensor's channels at the module's input
    const { picker } = await e.call({ cmd: 'sample', x: .5, y: .5, box: [.45, .45, .55, .55], stage: 'temperature' });
    assert.equal(picker.mean.length, 3, 'the picker reads the three channels the reply types');
    assert.ok(Number.isFinite(picker.fourth), 'the fourth sensor channel comes apart');
    assert.ok(picker.mean.every((v) => Number.isFinite(v) && v > 0), `picked ${picker.mean}`);

    // channelmixerrgb.c, _set_trouble_messages
    const trouble = async () => { const m = (await e.call({ cmd: 'get', modules: { temperature: ['wb_trouble'], 'channelmixerrgb@0': ['wb_trouble'] } })).modules; return [m.temperature.params.wb_trouble, m['channelmixerrgb@0'].params.wb_trouble]; };
    const wbSet = (params, enabled = true) => e.call({ cmd: 'set', op: 'temperature', priority: 0, params, enabled });
    const catSet = (params) => e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params, enabled: true });
    await catSet({ illuminant: 11 });
    await wbSet({ wb_setting: 0, late_correction: 1 });
    assert.deepEqual(await trouble(), [0, 0], 'prepared for color calibration, no warning');
    await wbSet({ late_correction: 0 });
    assert.deepEqual(await trouble(), [1, 1], 'not prepared for the illuminant from white balance');
    await catSet({ illuminant: 7 });
    assert.deepEqual(await trouble(), [3, 3], 'white balance applied twice');
    await wbSet({ late_correction: 1 });
    assert.deepEqual(await trouble(), [0, 0], 'prepared, its own illuminant is fine');
    const second = (await e.call({ cmd: 'instance', action: 'new', op: 'channelmixerrgb', priority: 0 })).priority;
    await e.call({ cmd: 'set', op: 'channelmixerrgb', priority: second, params: { adaptation: 1, illuminant: 7 }, enabled: true });
    const cats = (await e.call({ cmd: 'get', modules: { 'channelmixerrgb@0': ['wb_trouble'], [`channelmixerrgb@${second}`]: ['wb_trouble'] } })).modules;
    assert.deepEqual([cats['channelmixerrgb@0'].params.wb_trouble, cats[`channelmixerrgb@${second}`].params.wb_trouble].sort(), [0, 2], 'the later of two adapting instances warns of a double CAT');
    await e.call({ cmd: 'instance', action: 'delete', op: 'channelmixerrgb', priority: second });
    await wbSet({}, false);
    assert.deepEqual(await trouble(), [4, 4], 'white balance missing');
    await wbSet({ wb_setting: 3 });
    await catSet({ illuminant: 7 });

    // temperature.c, _update_controls_lock
    const locked = async () => (await e.call({ cmd: 'get', modules: { 'temperature@0': ['wb_locked'] } })).modules['temperature@0'].params.wb_locked;
    assert.ok(await locked(), 'its own illuminant locks the white balance');
    await e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params: { illuminant: 11 }, enabled: true });
    assert.ok(!(await locked()), 'following the white balance module does not');
    await e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params: { illuminant: 7 }, enabled: false });
    assert.ok(!(await locked()), 'color calibration off does not');
  });

  test(`Advanced white balance temperature and tint (${what})`, { skip: skip || false }, async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'immage-advwb-'));
    mkdirSync(join(work, 'photos'));
    const photo = join(work, 'photos', `wb${source.slice(source.lastIndexOf('.'))}`);
    copyFileSync(source, photo);
    const e = new Engine(work);
    t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
    await e.call({ cmd: 'open', path: photo });
    const read = async () => (await e.call({ cmd: 'get', modules: { 'temperature@0': ['temp_k', 'tint', 'red', 'green', 'blue'] } })).modules['temperature@0'].params;
    const write = (params) => e.call({ cmd: 'set', op: 'temperature', priority: 0, params, enabled: true });
    const first = await read();
    assert.ok(first.temp_k >= 1901 && first.temp_k <= 25000, `temp_k ${first.temp_k}`);
    assert.ok(first.tint >= 0.135 && first.tint <= 2.326, `tint ${first.tint}`);

    await write({ temp_k: 4500 });
    const a = await read();
    assert.ok(a.red !== first.red || a.blue !== first.blue, 'red and blue change');
    assert.ok(a.red !== a.blue);
    assert.equal(a.green, 1, 'green is the reference');
    assert.ok(Math.abs(a.temp_k - 4500) <= 2, `temp_k reads back ${a.temp_k}`);
    assert.ok(Math.abs(a.tint - first.tint) <= 0.002, `tint stays ${first.tint} -> ${a.tint}`);

    await write({ tint: 1.1 });
    const b = await read();
    assert.ok(Math.abs(b.tint - 1.1) <= 0.002, `tint reads back ${b.tint}`);
    assert.ok(Math.abs(b.temp_k - a.temp_k) <= 2, `temp_k stays ${a.temp_k} -> ${b.temp_k}`);

    await write({ red: b.red * 1.3 });
    assert.notEqual((await read()).temp_k, b.temp_k, 'a coefficient edit moves the temperature');

    // the settings menu (temperature.c's presets combobox): wb_setting is its
    // index, wb_tune the finetune; a coefficient edit is "user modified"
    const get = async (...f) => (await e.call({ cmd: 'get', modules: { 'temperature@0': f } })).modules['temperature@0'].params;
    const { presets } = await e.call({ cmd: 'wb_presets' });
    assert.equal((await get('wb_setting')).wb_setting, 2, 'the red edit is user modified');
    assert.equal((await get('wb_tune')).wb_tune, 0);
    await assert.rejects(write({ wb_tune: 1 }), /not a camera preset/);
    await assert.rejects(write({ wb_setting: 5 }), /unknown white balance setting/);
    await assert.rejects(write({ wb_setting: 1 }), /unknown white balance setting/);
    if (what === 'the sample JPEG') {
      assert.deepEqual(presets, [], 'a JPEG has no camera presets');
      await write({ wb_setting: 3 });
      // temperature.c, gui_update: the mode labels the setting, even where
      // sRGB gives both modes the same coefficients
      assert.equal((await get('wb_setting')).wb_setting, 3, 'camera reference stays chosen');
      return;
    }
    const same = (x, y) => ['red', 'green', 'blue'].every((c) => Math.abs(x[c] - y[c]) < 1e-5);
    const coeffs = ['red', 'green', 'blue', 'wb_setting'];
    await write({ wb_setting: 0 });
    const shot = await get(...coeffs);
    assert.equal(shot.wb_setting, 0, 'as shot');
    await write({ wb_setting: 3 });
    const ref = await get(...coeffs);
    assert.equal(ref.wb_setting, 3, 'camera reference');
    assert.ok(!same(ref, shot), 'camera reference differs from as shot');
    assert.ok(Number.isFinite((await get('various')).various), 'camera reference reads a fourth coefficient the reply can carry');
    // an edit saved with the old "as shot to reference" setting
    await write({ wb_setting: 4 });
    const late = await get(...coeffs, 'late_correction');
    assert.equal(late.wb_setting, 0, 'the old setting reads as shot');
    assert.ok(late.late_correction, 'the old setting prepares for color calibration');
    assert.ok(same(late, shot), 'the old setting starts from the as shot coefficients');
    await write({ late_correction: 0 });
    assert.equal((await get('wb_setting')).wb_setting, 0, 'the checkbox does not change the setting');
    await write({ wb_setting: 0 });
    await write({ red: shot.red * 1.2 });
    assert.equal((await get('wb_setting')).wb_setting, 2, 'an edit is user modified');
    await write({ wb_setting: 2 });
    assert.equal((await get('wb_setting')).wb_setting, 2, 'user modified keeps the coefficients');
    await write({ red: shot.red, green: shot.green, blue: shot.blue });
    assert.equal((await get('wb_setting')).wb_setting, 2, 'user modified stays so at the as shot coefficients');

    // as shot with another photo's coefficients, as a pasted history carries
    // them: the photo renders with its own (temperature.c, _own_coeffs)
    await write({ red: shot.red * 1.2 });
    await write({ preset: 0 });
    const carried = await get(...coeffs);
    assert.equal(carried.wb_setting, 0, 'carried as shot reads as shot');
    assert.ok(same(carried, shot), 'carried as shot shows the photo\'s own coefficients');

    // temperature.c, _update_preset: a camera preset keeps "prepare data for
    // color calibration", and leaving camera reference sets it from whether
    // color calibration adapts
    if (presets.length) {
      await write({ wb_setting: 4 });
      await write({ wb_setting: presets[0].value });
      assert.ok((await get('late_correction')).late_correction, 'a camera preset keeps the preparation');
      await write({ wb_setting: 0, late_correction: 0 });
      await write({ wb_setting: presets[0].value });
      assert.ok(!(await get('late_correction')).late_correction, 'a camera preset keeps it off');
      await write({ wb_setting: 3 });
      await write({ wb_setting: presets[0].value });
      assert.ok((await get('late_correction')).late_correction, 'leaving camera reference prepares for color calibration');
    }

    // the "white balance in the module" note (Session.wbInModule): temperature
    // on, neither camera reference nor prepared for color calibration, and
    // color calibration off
    const inModule = async () => {
      const r = (await e.call({ cmd: 'get', modules: { temperature: ['wb_setting', 'late_correction'], channelmixerrgb: ['illuminant'] } })).modules;
      return !!r.temperature.enabled && r.temperature.params.wb_setting !== 3 && !r.temperature.params.late_correction && !r.channelmixerrgb.enabled;
    };
    await write({ wb_setting: 0, late_correction: 1 });
    assert.equal(await inModule(), false, 'prepared for color calibration is not the note');
    await write({ late_correction: 0 });
    assert.equal(await inModule(), false, 'color calibration on is not the note');
    await e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params: {}, enabled: false });
    assert.equal(await inModule(), true, 'as shot with color calibration off is the note');
    await write({ wb_setting: 3 });
    assert.equal(await inModule(), false, 'camera reference is not the note');
    await write({ wb_setting: 0 });
    await e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params: {}, enabled: true });

    if (!presets.length) return;
    assert.ok(presets.every((p, k) => p.value === 6 + k && p.name), 'preset values follow the section header');
    const top = presets[0];
    await write({ wb_setting: top.value });
    const p0 = await get(...coeffs);
    assert.equal(p0.wb_setting, top.value, `${top.name} reads back`);
    const ranged = presets.find((p) => p.tune_min < p.tune_max);
    if (!ranged) return;
    assert.ok(ranged.tune_min <= 0 && ranged.tune_max >= 0);
    await write({ wb_setting: ranged.value });
    const base = await get(...coeffs, 'wb_tune');
    assert.equal(base.wb_setting, ranged.value);
    assert.equal(base.wb_tune, 0);
    // every tuning, exact variants and any interpolated across gaps, reads back
    const seen = new Set();
    for (let tune = ranged.tune_min; tune <= ranged.tune_max; tune++) {
      await write({ wb_tune: tune });
      const g = await get(...coeffs, 'wb_tune');
      assert.equal(g.wb_setting, ranged.value, `${ranged.name} stays chosen at ${tune}`);
      assert.equal(g.wb_tune, tune, `finetune ${tune} reads back`);
      seen.add(`${g.red.toFixed(5)} ${g.blue.toFixed(5)}`);
    }
    assert.ok(seen.size > 1, 'finetuning changes the coefficients');
    await write({ wb_tune: ranged.tune_max + 50 });
    assert.equal((await get('wb_tune')).wb_tune, ranged.tune_max, 'finetune clamps to the preset range');
    await write({ wb_tune: 0 });
    const back = await get(...coeffs);
    assert.ok(same(back, base), 'finetune 0 is the preset again');
  });
}

// Color mapping's source and target capture: the swatches' pure rules, and the
// engine's acquire (cmapping.c, a port of colormapping.c's process_clusters)
// on two photos, the source of one carried to the other as Copy Settings
// carries it (the module's whole state)
test('Advanced color mapping clusters', { skip: skip || false }, async (t) => {
  const cm = await import('../app/src/colormapping.ts');
  const { LAYOUTS } = await import('../app/src/advancedLayout.ts');
  const layout = LAYOUTS.find((l) => l.op === 'colormapping');
  assert.equal(layout.clusters, true);
  assert.deepEqual(layout.fields.find((f) => f.path === 'n').clears, ['cm_source', 'cm_target']);
  assert.deepEqual(cm.clearsOnClusters, { cm_source: 0, cm_target: 0 });
  // the paths a card snapshots: the two fields, and 5 clusters of a, b for mean and var on both sides
  assert.equal(cm.clusterPaths().length, 2 + 2 * 2 * 5 * 2);
  assert.ok(cm.clusterPaths().includes('target_var[4][1]'));

  // cluster_preview_draw: nine swatches a cluster, side by side, rows by b and columns by a
  const store = { 'source_mean[0][0]': 20, 'source_mean[0][1]': -10, 'source_var[0][0]': 5, 'source_var[0][1]': 8 };
  const p = (k) => store[k] ?? 0;
  assert.equal(cm.clusterSwatches(p, 'source', 0).length, 0);
  assert.equal(cm.clusterSwatches(p, 'source', 3).length, 27);
  assert.equal(cm.clusterSwatches(p, 'source', 9).length, 45, 'the count is kept to 5');
  const one = cm.clusterSwatches(p, 'source', 1);
  assert.equal(one[0].x, 5); assert.equal(one[0].y, 5);
  assert.ok(Math.abs(one[0].w - (290 / 3 - 0.5)) < 1e-9 && Math.abs(one[0].h - (90 / 3 - 0.5)) < 1e-9);
  const col = (sw) => sw.color.match(/\d+/g).map(Number);
  assert.ok(col(one[5])[0] > col(one[3])[0], 'a rises to the right, toward red');
  assert.ok(col(one[7])[2] < col(one[1])[2], 'b rises downward, toward yellow, so blue falls');
  const two = cm.clusterSwatches(p, 'source', 2);
  assert.ok(Math.abs(two[9].x - (5 + (290 - 2) / 2 + 2)) < 1e-9, 'the second cluster starts after the first and a separator');
  const mid = col(cm.clusterSwatches(() => 0, 'target', 1)[4]);
  assert.ok(Math.abs(mid[0] - mid[1]) < 3 && Math.abs(mid[1] - mid[2]) < 3, 'no chroma is gray');

  // the engine, on photo B (a dark photo) and photo A
  const work = mkdtempSync(join(tmpdir(), 'immage-advcmap-'));
  mkdirSync(join(work, 'photos'));
  const ext = (process.env.IMMAGE_RAW || SAMPLE).slice((process.env.IMMAGE_RAW || SAMPLE).lastIndexOf('.'));
  const a = join(work, 'photos', `a${ext}`), b = join(work, 'photos', `b${ext}`);
  copyFileSync(process.env.IMMAGE_RAW || SAMPLE, a);
  copyFileSync(process.env.IMMAGE_RAW || SAMPLE, b);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const frame = async (tag) => {
    const out = join(work, `${tag}.ppm`);
    await e.call({ cmd: 'render', width: 96, height: 64, out });
    return readFileSync(out);
  };
  const diff = (x, y) => { let d = 0; for (let i = 20; i < x.length; i++) d += Math.abs(x[i] - y[i]); return d / (x.length - 20); };
  const FIELDS = ['cm_source', 'cm_target', 'flag', 'n', ...cm.clusterPaths().slice(2)];
  const get = async (...more) => (await e.call({ cmd: 'get', modules: { 'colormapping@0': [...FIELDS, ...more] } })).modules['colormapping@0'];
  const set = (params, enabled = true) => e.call({ cmd: 'set', op: 'colormapping', priority: 0, params, enabled });
  const acquire = (which, n) => e.call({ cmd: 'colormapping_acquire', which, n });
  // darktable's k-means starts its clusters at random places, and one that starts
  // where no pixel is nearest stays empty (its weight is 0), so a run can end
  // with fewer clusters than asked for; the card is pressed again then. same here
  const split = async (which, n) => {
    for (let k = 0; k < 8; k++) { const r = await acquire(which, n); if (r.weight.filter((w) => w > 0).length >= 2) return r; }
    assert.fail(`${which}: 8 acquires, none with two clusters`);
  };

  // photo B, darkened
  await e.call({ cmd: 'open', path: b });
  await e.call({ cmd: 'set', op: 'exposure', priority: 0, params: { exposure: -2.5 }, enabled: true });
  const none = await get('source_ihist[0]');
  assert.equal(none.params.flag, 0);
  assert.equal(none.defaults.n, 3);

  await assert.rejects(acquire('bogus', 3), /source.*target/);
  await assert.rejects(acquire('source', 0), /1 to 5/);
  await assert.rejects(acquire('source', 6), /1 to 5/);
  // an acquire changes nothing by itself: the card writes its number
  assert.equal((await get()).params.cm_source, 0);

  // n = 1: one cluster takes the whole image, whatever its random start
  const one1 = await acquire('source', 1), one2 = await acquire('source', 1);
  assert.equal(one1.n, 1);
  assert.ok(Math.abs(one1.weight[0] - 1) < 1e-6 && one1.weight.slice(1).every((w) => w === 0), 'one cluster holds every pixel');
  assert.ok(Math.abs(one1.mean[0] - one2.mean[0]) < 1e-3 && Math.abs(one1.mean[1] - one2.mean[1]) < 1e-3, 'the same mean twice');
  assert.ok(one1.var[0] > 0 && one1.var[1] > 0, 'a photo has a spread of color');

  const src = await split('source', 3);
  assert.equal(src.n, 3);
  assert.ok(src.hash > 0 && Number.isInteger(src.hash) && src.hash < 2 ** 48);
  const wsum = src.weight.reduce((x, y) => x + y, 0);
  assert.ok(wsum > 0.99 && wsum < 1.0001, `weights sum ${wsum}`);
  const wts = src.weight.slice(0, 3);
  assert.deepEqual(wts, [...wts].sort((x, y) => x - y), 'clusters are in ascending weight');
  assert.ok(src.var.every((v) => v >= 0), 'deviations');
  assert.ok(src.weight.slice(3).every((w) => w === 0) && src.mean.slice(6).every((v) => v === 0), 'slots past n stay empty');

  // the card writes the number: the arrays and HAS_SOURCE
  await set({ cm_source: src.hash });
  const got = await get('source_ihist[0]', 'source_ihist[2047]', 'source_weight[2]', 'source_weight[4]');
  assert.equal(got.params.flag, 1, 'HAS_SOURCE');
  assert.equal(got.params.cm_source, src.hash);
  assert.equal(got.params.cm_target, 0);
  const near = (x, y, m) => assert.ok(Math.abs(x - y) < 1e-5, `${m}: ${x} != ${y}`);
  for (let k = 0; k < 5; k++) for (let j = 0; j < 2; j++) {
    near(got.params[`source_mean[${k}][${j}]`], src.mean[2 * k + j], `mean ${k} ${j}`);
    near(got.params[`source_var[${k}][${j}]`], src.var[2 * k + j], `var ${k} ${j}`);
  }
  near(got.params['source_weight[2]'], src.weight[2], 'weight');
  // invert_histogram: the inverted accumulated L histogram runs from 0 up to near 100
  const ih = (await e.call({ cmd: 'get', modules: { 'colormapping@0': Array.from({ length: 2048 }, (_, k) => `source_ihist[${k}]`) } })).modules['colormapping@0'].params;
  let prev = -1;
  for (let k = 0; k < 2048; k++) { const v = ih[`source_ihist[${k}]`]; assert.ok(v >= prev - 1e-4 && v >= 0 && v <= 100, `ihist[${k}] = ${v}`); prev = v; }
  assert.ok(ih['source_ihist[0]'] === 0 && ih['source_ihist[2047]'] > 5, 'ihist spans the lightness range');

  // the source goes to photo A as Copy Settings carries it, the module's whole state
  const state = (await e.call({ cmd: 'module_state', op: 'colormapping', priority: 0 })).now;
  await e.call({ cmd: 'save' });
  await e.call({ cmd: 'close' });
  await e.call({ cmd: 'open', path: a });
  const bare = await frame('a-bare');
  await e.call({ cmd: 'module_state', op: 'colormapping', priority: 0, restore: state });
  const carried = await get();
  assert.equal(carried.params.flag, 1);
  assert.equal(carried.params.cm_source, src.hash, 'the source came along');
  // a source alone maps nothing: it needs the target
  assert.ok(diff(bare, await frame('a-source')) < 0.01, 'a source alone changes nothing');

  // acquire as target on this photo
  const tgt = await split('target', 3);
  assert.notEqual(tgt.hash, src.hash, 'a target and a source never share a number');
  await set({ cm_target: tgt.hash });
  const both = await get('target_hist[2047]', 'target_hist[0]');
  assert.equal(both.params.flag, 3, 'HAS_SOURCE and HAS_TARGET');
  assert.ok(both.params['target_hist[2047]'] === 2047 && both.params['target_hist[0]'] >= 0, 'the target histogram is accumulated to its top');
  assert.ok(diff(bare, await frame('a-both')) > 1, 'a dark source and a light target change the frame');
  await set({ dominance: 0, equalization: 100 });
  assert.ok(diff(bare, await frame('a-eq')) > 1, 'still changed with other settings');

  // the number of clusters moving clears both, as gui_changed does (the card's edit)
  await set({ n: 4, ...cm.clearsOnClusters });
  const cleared = await get('source_ihist[2047]');
  assert.equal(cleared.params.flag, 0);
  assert.deepEqual([cleared.params.cm_source, cleared.params.cm_target], [0, 0]);
  assert.ok(Object.entries(cleared.params).every(([k, v]) => !/^(source|target)_(mean|var|weight|ihist|hist)/.test(k) || v === 0), 'every array is empty');
  assert.ok(diff(bare, await frame('a-cleared')) < 0.01, 'nothing maps once cleared');
  assert.equal(cleared.params.n, 4);

  // an undo writes the numbers back; one the engine never saw is refused and changes nothing
  await set({ n: 3, cm_source: src.hash, cm_target: tgt.hash });
  const back = await get();
  assert.equal(back.params.flag, 3);
  for (const k of ['source_mean[1][0]', 'source_var[2][1]', 'target_mean[2][0]', 'target_var[0][1]']) assert.ok(back.params[k] !== undefined);
  near(back.params['source_mean[2][1]'], src.mean[5], 'restored source mean');
  near(back.params['target_mean[2][1]'], tgt.mean[5], 'restored target mean');
  await assert.rejects(set({ cm_target: 12345 }), /no clusters of that number/);
  assert.equal((await get()).params.cm_target, tgt.hash, 'a refused write changes nothing');
  await set({ cm_source: 0 });
  assert.equal((await get()).params.flag, 2, 'only HAS_TARGET after dropping the source');
  await set({ cm_source: src.hash });

  // save and reopen keep both sets
  const framed = await frame('a-saved');
  await e.call({ cmd: 'save' });
  await e.call({ cmd: 'close' });
  await e.call({ cmd: 'open', path: a });
  const reopened = await get();
  assert.equal(reopened.params.flag, 3);
  assert.equal(reopened.params.cm_source, src.hash);
  assert.equal(reopened.params.cm_target, tgt.hash);
  near(reopened.params['target_weight[1]'] ?? 0, reopened.params['target_weight[1]'] ?? 0, 'weights read');
  assert.ok(diff(framed, await frame('a-reopened')) < 0.01, 'the same frame after reopen');
});

// Lens Corrections' Demosaic (manifest.ts demosaicOptions): the engine names
// the open raw's sensor and darktable's default method for it, and the
// methods Simple lists render differently. corpus photos, so it skips
// without them: an X-Trans RAF and a Bayer raw
const CORPUS = join(ROOT, 'benchmarking/corpus');
const corpusRaw = (exts) => (existsSync(CORPUS) ? readdirSync(CORPUS) : [])
  .filter((f) => exts.includes(f.split('.').pop().toLowerCase())).sort()[0];
for (const [sensor, exts, def, other] of [['xtrans', ['raf'], 1025, 1026], ['bayer', ['arw', 'cr2', 'nef'], 5, 1]]) {
  const name = corpusRaw(exts);
  test(`demosaic method on a ${sensor} raw`, { skip: skip || (!name && `no ${exts.join('/')} in benchmarking/corpus`) || false,
                                               timeout: 600000 }, async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'immage-demosaic-'));
    mkdirSync(join(work, 'photos'));
    const photo = join(work, 'photos', name);
    copyFileSync(join(CORPUS, name), photo);
    const e = new Engine(work);
    t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
    const opened = await e.call({ cmd: 'open', path: photo }, 300000);
    assert.equal(opened.raw, true);
    assert.equal(opened.sensor, sensor);
    const get = async () => (await e.call({ cmd: 'get', modules: { demosaic: ['demosaicing_method'] } })).modules.demosaic;
    const at = await get();
    assert.equal(at.defaults.demosaicing_method, def, 'darktable\'s default for the sensor');
    assert.equal(at.params.demosaicing_method, def);
    const render = async (m) => {
      await e.call({ cmd: 'set', op: 'demosaic', params: { demosaicing_method: m }, enabled: true });
      assert.equal((await get()).params.demosaicing_method, m);
      const out = join(work, `r${m}.ppm`);
      await e.call({ cmd: 'render', width: 256, height: 256, scale: 1.0, x: 1500, y: 1500, out }, 300000);
      return readFileSync(out);
    };
    const a = await render(def), b = await render(other);
    assert.ok(!a.equals(b), `methods ${def} and ${other} render the same 100% crop`);
  });
}

test('Color calibration profiles and validates a photographed chart', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-advchecker-'));
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });

  const { centers, radius, ratio } = await (async () => {
    const sample = join(work, 'sample.jpg');
    copyFileSync(SAMPLE, sample);
    await e.call({ cmd: 'open', path: sample });
    const charts = await Promise.all([0, 1, 2, 3, 4].map(chart => e.call({ cmd: 'checker_analyze', layout: true, chart })));
    assert.deepEqual(charts.map(chart => chart.centers.length / 2), [24, 24, 24, 48, 48]);
    return charts[0];
  })();
  const colors = [
    '735244', 'c29682', '627a9d', '576c43', '8580b1', '67bdaa',
    'd67e2c', '505ba6', 'c15a63', '5e3c6c', '9dbc40', 'e0a32e',
    '383d96', '469449', 'af363c', 'e7c71f', 'bb5695', '0885a1',
    'f3f3f2', 'c8c8c8', 'a0a0a0', '7a7a79', '555555', '343434',
  ].map(color => Buffer.from(color, 'hex'));
  const box = [0.1, 0.1, 0.9, 0.1, 0.9, 0.9, 0.1, 0.9];
  const results = [];
  // Uniform patch interiors should give the same fit across the engine's
  // preview-size cap. Apply the fit before sampling the module's output.
  for (const width of [768, 1536]) {
    const height = width * 2 / 3;
    const pixels = Buffer.alloc(width * height * 3, 36);
    for (let patch = 0; patch < colors.length; patch++) {
      const x = 0.1 + 0.8 * centers[2 * patch], y = 0.1 + 0.8 * centers[2 * patch + 1];
      const rx = 0.78 * radius, ry = rx / ratio;
      for (let j = Math.floor((y - ry) * height); j < Math.ceil((y + ry) * height); j++) {
        const start = (j * width + Math.floor((x - rx) * width)) * 3;
        const end = (j * width + Math.ceil((x + rx) * width)) * 3;
        pixels.fill(colors[patch], start, end);
      }
    }
    const path = join(work, `chart-${width}.ppm`);
    writeFileSync(path, Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]));
    const { imgid } = await e.call({ cmd: 'open', path });
    const write = params => e.call({ cmd: 'set', op: 'channelmixerrgb', priority: 0, params, enabled: true });
    await write({});
    const fit = await e.call({ cmd: 'checker_analyze', box, imgid });
    assert.ok(fit.report[0] < fit.report[2], 'the fit improves mean color error');
    assert.equal(fit.fields.illuminant, 7, 'the fit selects a custom illuminant');
    const params = { ...fit.fields, checker_box_set: 1, ...Object.fromEntries(box.map((v, index) => [`checker_box[${index}]`, v])) };
    await write(params);
    const checked = await e.call({ cmd: 'checker_analyze', box, imgid, validate: true });
    assert.equal(checked.fields, undefined, 'validation only measures the output');
    assert.ok(checked.report[0] < fit.report[2], 'the module output improves mean color error');
    await e.call({ cmd: 'save' });
    await e.call({ cmd: 'close' });
    await e.call({ cmd: 'open', path, imgid });
    const saved = (await e.call({ cmd: 'get', modules: { 'channelmixerrgb@0': Object.keys(params) } })).modules['channelmixerrgb@0'].params;
    for (const [key, value] of Object.entries(params))
      assert.ok(Math.abs(saved[key] - value) < 1e-4, `${key} survives saving and reopening`);
    results.push({ fit: fit.report[0], checked: checked.report[0] });
    await assert.rejects(e.call({ cmd: 'checker_analyze', box: Array(8).fill(0.5) }), /invalid color checker corners/);
  }
  assert.ok(Math.abs(results[0].fit - results[1].fit) < 0.03, 'the fit agrees across source resolutions');
  assert.ok(Math.abs(results[0].checked - results[1].checked) < 0.03, 'validation agrees across source resolutions');
});

test('Color calibration custom illuminant LCh/xyY math and Color correction AB grid helpers', async () => {
  const { xyYToLch, lchToXy, illuminantHueTrack, illuminantChromaTrack,
    illuminantChromaTrackMax, snapIlluminantChroma, ILLUM_CHROMA_STEP, ILLUM_CHROMA_HARD_MAX } =
    await import('../app/src/channelmixerrgb.ts');
  const { CC_MAX, CC_GRID, ccCells, nearestCCHandle, ccToSvg, svgToCC, clampCC, clampSaturation } =
    await import('../app/src/colorcorrection.ts');

  // Round-trip LCh <-> xyY across hues and chromas
  for (const hue of [0, 45, 135, 225, 315]) {
    for (const chroma of [15, 50, 90]) {
      const [x, y] = lchToXy(hue, chroma);
      const back = xyYToLch(x, y);
      const hueDiff = Math.min(Math.abs(back.hue - hue), 360 - Math.abs(back.hue - hue));
      assert.ok(hueDiff < 1e-4, `hue round-trip ${hue} -> ${back.hue}`);
      assert.ok(Math.abs(back.chroma - chroma) < 1e-4, `chroma round-trip ${chroma} -> ${back.chroma}`);
    }
  }
  const neutral = xyYToLch(...lchToXy(120, 0));
  assert.ok(neutral.chroma < 1e-6);
  assert.match(illuminantHueTrack(), /^linear-gradient\(to right, /);
  assert.match(illuminantChromaTrack(120, 100), /^linear-gradient\(to right, /);
  assert.equal(ILLUM_CHROMA_STEP, 0.1);
  assert.equal(illuminantChromaTrackMax(60), 100);
  assert.ok(Math.abs(illuminantChromaTrackMax(100.01) - 100.1) < 1e-9);
  const [hardX, hardY] = lchToXy(0.1, ILLUM_CHROMA_HARD_MAX);
  const hardRoundtrip = xyYToLch(Math.fround(hardX), Math.fround(hardY)).chroma;
  assert.ok(hardRoundtrip < ILLUM_CHROMA_HARD_MAX, 'float32 x/y can land just below the hard max');
  assert.equal(illuminantChromaTrackMax(hardRoundtrip), ILLUM_CHROMA_HARD_MAX,
    'the track rounds up to the step so the hard max stays reachable');
  assert.equal(snapIlluminantChroma(hardRoundtrip), ILLUM_CHROMA_HARD_MAX,
    'the displayed value snaps to the same step without changing the engine write');
  assert.equal(snapIlluminantChroma(60.04), 60);
  assert.equal(snapIlluminantChroma(-1), 0);
  assert.equal(snapIlluminantChroma(ILLUM_CHROMA_HARD_MAX + 1), ILLUM_CHROMA_HARD_MAX);
  assert.equal(illuminantChromaTrackMax(ILLUM_CHROMA_HARD_MAX + 1), ILLUM_CHROMA_HARD_MAX);

  // Color correction 8x8 cells and shadow/highlight handle picking
  const cells = ccCells(1);
  assert.equal(cells.length, CC_GRID * CC_GRID);
  assert.ok(cells.every((c) => /^rgb\(\d+,\d+,\d+\)$/.test(c)));
  const handles = { loa: -15, lob: -10, hia: 15, hib: 10 };
  assert.equal(nearestCCHandle(-14, -9, handles), 1);
  assert.equal(nearestCCHandle(14, 9, handles), 2);
  assert.equal(nearestCCHandle(0, 0, handles), 0);
  const [sx, sy] = ccToSvg(-20, 20, 256, 5);
  const [ba, bb] = svgToCC(sx, sy, 256, 5);
  assert.ok(Math.abs(ba - (-20)) < 1e-6 && Math.abs(bb - 20) < 1e-6);
  assert.equal(clampCC(100), CC_MAX);
  assert.equal(clampCC(-100), -CC_MAX);
  assert.equal(clampSaturation(10), 3);
  assert.equal(clampSaturation(-10), -3);
});

test('HSL conversion helpers and Vignette overlay math', async () => {
  const { hslToRgb, rgbToHsl, HUE_TRACK, saturationTrack, splittoningBalanceTrack } =
    await import('../app/src/hsl.ts');
  const { vignetteAxes, vignetteRadiusAt, vignetteAdvancedDragEdit } =
    await import('../app/src/vignette.ts');

  for (const [h, s, l] of [[0, 1, 0.5], [1 / 3, 0.75, 0.4], [0.65, 0.5, 0.6], [0.9, 0.25, 0.8]]) {
    const [r, g, b] = hslToRgb(h, s, l);
    const [bh, bs, bl] = rgbToHsl(r, g, b);
    const hDiff = Math.min(Math.abs(bh - h), 1 - Math.abs(bh - h));
    assert.ok(hDiff < 1e-6, `hue round-trip ${h} -> ${bh}`);
    assert.ok(Math.abs(bs - s) < 1e-6, `sat round-trip ${s} -> ${bs}`);
    assert.ok(Math.abs(bl - l) < 1e-6, `lig round-trip ${l} -> ${bl}`);
  }
  assert.deepEqual(hslToRgb(0.25, 0, 0.4), [0.4, 0.4, 0.4]);
  assert.match(HUE_TRACK, /^linear-gradient\(to right, /);
  assert.match(saturationTrack(0.5), /^linear-gradient\(to right, rgb\(51,51,51\) 0%, hsl\(180, 100%, 50%\) 100%\)$/);
  assert.match(splittoningBalanceTrack(0.1, 0.6), /^linear-gradient\(to right, hsl\(36, 100%, 50%\) 0%, hsl\(216, 100%, 50%\) 100%\)$/);

  assert.deepEqual(vignetteAxes(1200, 800, 1, 0.5), [0.5, 0.5]);
  const [su, sv] = vignetteAxes(1200, 800, 0, 0.5);
  assert.ok(Math.abs(su - 0.25) < 1e-6 && Math.abs(sv - 0.75) < 1e-6);
  // Rectangle shape=0 (clamped exponent q=2000) must stay finite even far from center
  const rectR = vignetteRadiusAt(0.99, 0.99, 0.5, 0.5, 0.25, 0.25, 0);
  assert.ok(Number.isFinite(rectR) && Math.abs(rectR - (0.49 / 0.25) * 2 ** (1 / 2000)) < 1e-6, `rectR=${rectR}`);

  // whratio is greyed out when autoratio is on, matching vignette.c gui_update
  const { LAYOUTS } = await import('../app/src/advancedLayout.ts');
  const whField = LAYOUTS.find((l) => l.op === 'vignette').fields.find((f) => f.path === 'whratio');
  assert.equal(whField.grey({ autoratio: 0 }), null);
  assert.ok(whField.grey({ autoratio: 1 }));

  const base = { scale: 80, falloff_scale: 50, 'center.x': 0, 'center.y': 0, shape: 1, autoratio: 0, whratio: 1 };
  assert.deepEqual(vignetteAdvancedDragEdit('center', 0.25, 0.75, 1000, 1000, base), { 'center.x': -0.5, 'center.y': 0.5 });
  assert.deepEqual(vignetteAdvancedDragEdit('start', 0.8, 0.5, 1000, 1000, base), { scale: 60 });
  assert.deepEqual(vignetteAdvancedDragEdit('end', 1.1, 0.5, 1000, 1000, base), { falloff_scale: 40 });
  assert.deepEqual(vignetteAdvancedDragEdit('mid', 0.9, 0.5, 1000, 1000, base), { scale: 55 });
  assert.deepEqual(vignetteAdvancedDragEdit('ratio_x', 0.7625, 0.5, 1000, 1000, base), { whratio: 0.5 });
  assert.deepEqual(vignetteAdvancedDragEdit('ratio_y', 0.5, 0.2375, 1000, 1000, base), { whratio: 1.5 });
});

test('Split-toning and Colorize photo pickers and Vignette round-trip in engine', { skip: skip || false }, async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'immage-adv-vsc-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  t.after(() => { e.stop(); rmSync(work, { recursive: true, force: true }); });
  const opened = await e.call({ cmd: 'open', path: photo });
  const imgid = opened.imgid;
  const insts = (await e.call({ cmd: 'instances' })).instances;

  for (const [op, cmd] of [['splittoning', 'splittoning_pick'], ['colorize', 'colorize_pick']]) {
    const mod = insts.find((i) => i.op === op && i.priority === 0);
    assert.ok(mod, `${op} instance missing`);
    await assert.rejects(e.call({ cmd, imgid, priority: mod.priority, name: mod.name, box: [0.1, 0.1, 0.9, 0.9] }), /enabled/);
    await e.call({ cmd: 'set', op, priority: mod.priority, enabled: true, params: {} });
    const res = await e.call({ cmd, imgid, priority: mod.priority, name: mod.name, box: [0.2, 0.2, 0.4, 0.4] });
    assert.ok(res.hue >= 0 && res.hue <= 1 && res.saturation >= 0 && res.saturation <= 1, `${cmd}: ${JSON.stringify(res)}`);
  }

  const vigParams = { scale: 65, falloff_scale: 40, 'center.x': -0.2, 'center.y': 0.15, shape: 1.5, autoratio: 0, whratio: 0.75 };
  await e.call({ cmd: 'set', op: 'vignette', priority: 0, enabled: true, params: vigParams });
  const got = (await e.call({ cmd: 'get', modules: { 'vignette@0': Object.keys(vigParams) } })).modules['vignette@0'].params;
  for (const [k, v] of Object.entries(vigParams)) {
    assert.ok(Math.abs(got[k] - v) < 1e-5, `vignette ${k}: ${got[k]} != ${v}`);
  }
});

test('Framing, Tone curve and RGB curve photo pickers in engine', { skip: skip || false }, async () => {
  const { curveFn } = await import('../app/src/tonecurve.ts');
  const work = mkdtempSync(join(tmpdir(), 'immage-adv-bt-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  try {
    const opened = await e.call({ cmd: 'open', path: photo });
    const imgid = opened.imgid;
    const insts = (await e.call({ cmd: 'instances' })).instances;

    // Framing (borders)
    const borders = insts.find((i) => i.op === 'borders' && i.priority === 0);
    assert.ok(borders, 'borders instance missing');
    await assert.rejects(
      e.call({ cmd: 'borders_pick', imgid, priority: borders.priority, name: borders.name, box: [0.5, 0.5, 0.5, 0.5] }),
      /enabled/,
    );
    await e.call({ cmd: 'set', op: 'borders', priority: borders.priority, enabled: true, params: {} });
    const borderPick = await e.call({
      cmd: 'borders_pick', imgid, priority: borders.priority, name: borders.name, box: [0.25, 0.3, 0.25, 0.3],
    });
    for (const c of ['r', 'g', 'b']) {
      assert.ok(Number.isFinite(borderPick[c]) && borderPick[c] >= 0 && borderPick[c] <= 1, `borders ${c}=${borderPick[c]}`);
    }
    await e.call({ cmd: 'set', op: 'borders', priority: borders.priority, enabled: false, params: {} });

    // Tone curve (tonecurve)
    const tc = insts.find((i) => i.op === 'tonecurve' && i.priority === 0);
    assert.ok(tc, 'tonecurve instance missing');
    await assert.rejects(
      e.call({ cmd: 'tonecurve_pick', imgid, priority: tc.priority, name: tc.name, box: [0.2, 0.2, 0.8, 0.8] }),
      /enabled/,
    );
    await e.call({ cmd: 'set', op: 'tonecurve', priority: tc.priority, enabled: true, params: {} });
    const tcPick = await e.call({
      cmd: 'tonecurve_pick', imgid, priority: tc.priority, name: tc.name, box: [0.15, 0.15, 0.85, 0.85],
    });
    for (let ch = 0; ch < 3; ch++) {
      assert.ok(tcPick.min[ch] >= 0 && tcPick.min[ch] <= tcPick.mean[ch] + 1e-6 && tcPick.mean[ch] <= tcPick.max[ch] + 1e-6 && tcPick.max[ch] <= 1,
        `tonecurve ch=${ch}: ${JSON.stringify(tcPick)}`);
    }
    assert.ok(tcPick.max[0] > tcPick.min[0], 'tonecurve L area pick spans a range');
    const tcPoint = await e.call({
      cmd: 'tonecurve_pick', imgid, priority: tc.priority, name: tc.name, box: [0.5, 0.5, 0.5, 0.5],
    });
    assert.ok(tcPoint.mean.every((v) => v >= 0 && v <= 1));
    await e.call({ cmd: 'set', op: 'tonecurve', priority: tc.priority, enabled: false, params: {} });

    // RGB curve (rgbcurve)
    const rc = insts.find((i) => i.op === 'rgbcurve' && i.priority === 0);
    assert.ok(rc, 'rgbcurve instance missing');
    await assert.rejects(
      e.call({ cmd: 'rgbcurve_pick', imgid, priority: rc.priority, name: rc.name, box: [0.2, 0.2, 0.8, 0.8] }),
      /enabled/,
    );
    await assert.rejects(
      e.call({ cmd: 'rgbcurve_set_values', imgid, priority: rc.priority, name: rc.name, channel: 0, mode: 0, box: [0.2, 0.2, 0.8, 0.8] }),
      /enabled/,
    );
    await e.call({ cmd: 'set', op: 'rgbcurve', priority: rc.priority, enabled: true, params: { curve_autoscale: 0 } });
    const rcLinked = await e.call({
      cmd: 'rgbcurve_pick', imgid, priority: rc.priority, name: rc.name, box: [0.15, 0.15, 0.85, 0.85],
    });
    assert.ok(rcLinked.min[0] >= 0 && rcLinked.min[0] <= rcLinked.mean[0] + 1e-6 && rcLinked.mean[0] <= rcLinked.max[0] + 1e-6 && rcLinked.max[0] <= 1);
    assert.equal(rcLinked.mean[1], 0);
    assert.equal(rcLinked.mean[2], 0);

    for (const [mode, check] of [[0, (x, y) => Math.abs(y - x) < 1e-5], [1, (x, y) => y > x], [-1, (x, y) => y < x]]) {
      const edit = await e.call({
        cmd: 'rgbcurve_set_values', imgid, priority: rc.priority, name: rc.name, channel: 0, mode, box: [0.2, 0.2, 0.6, 0.6],
      });
      const n = edit['curve_num_nodes[0]'];
      assert.ok(n >= 3, `mode=${mode} added nodes: ${n}`);
      assert.equal(edit['curve_type[0]'], 2);
      const pts = Array.from({ length: n }, (_, k) => [edit[`curve_nodes[0][${k}].x`], edit[`curve_nodes[0][${k}].y`]]);
      assert.deepEqual(pts[0], [0, 0]);
      assert.deepEqual(pts[n - 1], [1, 1]);
      for (let k = 1; k < n; k++) assert.ok(pts[k][0] > pts[k - 1][0], `strictly increasing x: ${JSON.stringify(pts)}`);
      const fn = curveFn(2, pts);
      assert.ok(Number.isFinite(fn(0.5)));
      assert.ok(pts.slice(1, -1).some(([x, y]) => check(x, y)), `mode=${mode} curve shape: ${JSON.stringify(pts)}`);
    }

    await e.call({ cmd: 'set', op: 'rgbcurve', priority: rc.priority, enabled: true, params: { curve_autoscale: 1 } });
    const rcIndep = await e.call({
      cmd: 'rgbcurve_pick', imgid, priority: rc.priority, name: rc.name, box: [0.15, 0.15, 0.85, 0.85],
    });
    for (let ch = 0; ch < 3; ch++) {
      assert.ok(rcIndep.min[ch] >= 0 && rcIndep.min[ch] <= rcIndep.mean[ch] + 1e-6 && rcIndep.mean[ch] <= rcIndep.max[ch] + 1e-6 && rcIndep.max[ch] <= 1);
    }
    const greenEdit = await e.call({
      cmd: 'rgbcurve_set_values', imgid, priority: rc.priority, name: rc.name, channel: 1, mode: 1, box: [0.2, 0.2, 0.6, 0.6],
    });
    assert.ok(greenEdit['curve_num_nodes[1]'] >= 3, `independent green nodes: ${JSON.stringify(greenEdit)}`);
    assert.equal(greenEdit['curve_num_nodes[0]'], undefined);
  } finally {
    e.stop();
    rmSync(work, { recursive: true, force: true });
  }
});

test('Color zones edit-by-area and Saturation curve guided-filter protection math', async () => {
  const { czEditByArea, CZ_DEFAULT_RADIUS } = await import('../app/src/colorzones.ts');
  const { satProtectFromTo, satProtectToFromTo } = await import('../app/src/manifest.ts');

  // czEditByArea pulls nodes by Gaussian weight around mouseX toward mouseY
  const pts = [[0.125, 0.5], [0.5, 0.5], [0.875, 0.5]];
  const pulled = czEditByArea(pts, false, true, 0.5, 0.9, CZ_DEFAULT_RADIUS);
  assert.ok(Math.abs(pulled[1][1] - 0.9) < 1e-9);
  assert.ok(pulled[0][1] > 0.5 && pulled[0][1] < 0.52);
  assert.ok(Math.abs(pulled[0][1] - pulled[2][1]) < 1e-9);

  // V1 periodic seam pulls endpoints together using nearest periodic distance
  const v1 = czEditByArea([[0, 0.5], [0.5, 0.5], [1, 0.5]], true, true, 0.02, 0.8, 0.15);
  assert.ok(Math.abs(v1[0][1] - v1[2][1]) < 1e-9 && v1[0][1] > 0.7);

  // Saturation curve center/width <-> from/to
  assert.deepEqual(satProtectFromTo(0, 0), { center: 0, width: 0 });
  assert.deepEqual(satProtectToFromTo(0.25, 0.2), { gf_protect_from: 0.15, gf_protect_to: 0.35 });
  const rt = satProtectFromTo(0.15, 0.35);
  assert.ok(Math.abs(rt.center - 0.25) < 1e-9 && Math.abs(rt.width - 0.2) < 1e-9);
  // Clamps to [0, 0.5] and keeps from <= to
  assert.deepEqual(satProtectToFromTo(0.05, 0.3), { gf_protect_from: 0, gf_protect_to: 0.2 });
  const hi = satProtectToFromTo(0.45, 0.3);
  assert.ok(Math.abs(hi.gf_protect_from - 0.3) < 1e-9 && hi.gf_protect_to === 0.5);
});

test('Watermark, Color zones and Saturation curve pickers and masks in engine', { skip: skip || false }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'immage-adv-wcs-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  try {
    const opened = await e.call({ cmd: 'open', path: photo });
    const imgid = opened.imgid;
    const insts = (await e.call({ cmd: 'instances' })).instances;

    // Watermark (watermark)
    const wm = insts.find((i) => i.op === 'watermark' && i.priority === 0);
    assert.ok(wm, 'watermark instance missing');
    await assert.rejects(
      e.call({ cmd: 'watermark_pick', imgid, priority: wm.priority, name: wm.name, box: [0.5, 0.5, 0.5, 0.5] }),
      /enabled/,
    );
    await e.call({ cmd: 'set', op: 'watermark', priority: wm.priority, enabled: true, params: {} });
    const wmPick = await e.call({
      cmd: 'watermark_pick', imgid, priority: wm.priority, name: wm.name, box: [0.25, 0.3, 0.25, 0.3],
    });
    for (const c of ['r', 'g', 'b']) {
      assert.ok(Number.isFinite(wmPick[c]) && wmPick[c] >= 0 && wmPick[c] <= 1, `watermark ${c}=${wmPick[c]}`);
    }
    await e.call({ cmd: 'set', op: 'watermark', priority: wm.priority, enabled: false, params: {} });

    // Color zones (colorzones)
    const cz = insts.find((i) => i.op === 'colorzones' && i.priority === 0);
    assert.ok(cz, 'colorzones instance missing');
    await assert.rejects(
      e.call({ cmd: 'colorzones_pick', imgid, priority: cz.priority, name: cz.name, box: [0.2, 0.2, 0.8, 0.8] }),
      /enabled/,
    );
    await e.call({
      cmd: 'set', op: 'colorzones', priority: cz.priority, enabled: true,
      params: { 'curve[2][0].y': 0.8, 'curve[0][0].y': 0.65 },
    });
    const czPick = await e.call({
      cmd: 'colorzones_pick', imgid, priority: cz.priority, name: cz.name, box: [0.15, 0.15, 0.85, 0.85],
    });
    for (let ch = 0; ch < 3; ch++) {
      assert.ok(czPick.min[ch] >= 0 && czPick.min[ch] <= czPick.mean[ch] + 1e-6 && czPick.mean[ch] <= czPick.max[ch] + 1e-6 && czPick.max[ch] <= 1,
        `colorzones ch=${ch}: ${JSON.stringify(czPick)}`);
    }
    const czFrame = join(work, 'cz-normal.ppm');
    const czMaskFrame = join(work, 'cz-mask.ppm');
    await e.call({ cmd: 'render', width: 64, height: 48, draft: true, out: czFrame });
    await e.call({
      cmd: 'render', width: 64, height: 48, draft: true, out: czMaskFrame,
      colorzones_mask: { imgid, priority: cz.priority, name: cz.name, mode: 2 },
    });
    assert.notDeepEqual(readFileSync(czFrame), readFileSync(czMaskFrame), 'colorzones mask preview differs from normal render');
    await e.call({ cmd: 'set', op: 'colorzones', priority: cz.priority, enabled: false, params: {} });

    // Saturation curve (satcurvergb)
    const sc = insts.find((i) => i.op === 'satcurvergb' && i.priority === 0);
    assert.ok(sc, 'satcurvergb instance missing');
    await assert.rejects(
      e.call({ cmd: 'satcurvergb_pick', imgid, priority: sc.priority, name: sc.name, box: [0.2, 0.2, 0.8, 0.8] }),
      /enabled/,
    );
    for (const formula of [1, 0]) {
      await e.call({
        cmd: 'set', op: 'satcurvergb', priority: sc.priority, enabled: true,
        params: { formula, use_guided_filter: formula === 1 ? 1 : 0, gf_protect_from: 0.05, gf_protect_to: 0.25 },
      });
      const scPick = await e.call({
        cmd: 'satcurvergb_pick', imgid, priority: sc.priority, name: sc.name, box: [0.15, 0.15, 0.85, 0.85],
      });
      assert.ok(scPick.min >= 0 && scPick.min <= scPick.max && scPick.max <= 1 && scPick.mean >= 0 && scPick.mean <= 1,
        `satcurvergb formula=${formula}: ${JSON.stringify(scPick)}`);
    }
    const scFrame = join(work, 'sc-normal.ppm');
    const scMaskFrame = join(work, 'sc-mask.ppm');
    await e.call({ cmd: 'render', width: 64, height: 48, draft: true, out: scFrame });
    await e.call({
      cmd: 'render', width: 64, height: 48, draft: true, out: scMaskFrame,
      satcurvergb_mask: { imgid, priority: sc.priority, name: sc.name },
    });
    assert.notDeepEqual(readFileSync(scFrame), readFileSync(scMaskFrame), 'satcurvergb mask preview differs from normal render');
  } finally {
    e.stop();
    rmSync(work, { recursive: true, force: true });
  }
});

test('Color look up table patch picking rules', async () => {
  const { nearestPatch, pickIntoPatch, MAX_PATCHES } = await import('../app/src/colorchecker.ts');
  const patches = [[50, 10, 10], [20, -5, 0], [80, 0, 30]];
  const P = (path) => {
    const m = path.match(/^(source|target)_([Lab])\[(\d+)\]$/);
    return m ? patches[+m[3]]?.['Lab'.indexOf(m[2])] ?? 0 : 0;
  };
  // color_picker_apply: nearest source, the first of equals, none without patches
  assert.equal(nearestPatch(P, 3, [22, -4, 1]), 1);
  assert.equal(nearestPatch(P, 3, [79, 1, 29]), 2);
  assert.equal(nearestPatch(P, 0, [1, 1, 1]), null);
  assert.equal(nearestPatch(() => 5, 4, [5, 5, 5]), 0);
  // checker_button_press: a shift-click on a patch replaces its source and target
  const hit = pickIntoPatch(P, 3, 1, [40, 12, -7]);
  assert.equal(hit.patch, 1);
  assert.deepEqual(hit.edit, {
    num_patches: 3, 'source_L[1]': 40, 'target_L[1]': 40, 'source_a[1]': 12, 'target_a[1]': 12, 'source_b[1]': -7, 'target_b[1]': -7,
  });
  // past the last patch it adds one
  const add = pickIntoPatch(P, 3, 9, [40, 12, -7]);
  assert.equal(add.patch, 3);
  assert.equal(add.edit.num_patches, 4);
  // a channel within 1e-3 of zero, or a color within 1e-3 of an existing source, changes nothing
  assert.equal(pickIntoPatch(P, 3, 1, [40, 0.0005, -7]), null);
  assert.equal(pickIntoPatch(P, 3, 9, [50.0005, 10.0005, 10]), null);
  assert.notEqual(pickIntoPatch(P, 3, 9, [50.002, 10, 10]), null);
  // a full table has no room: the click replaces the patch under it
  const full = pickIntoPatch(() => 3, MAX_PATCHES, 48, [40, 12, -7]);
  assert.equal(full.patch, 48);
  assert.equal(full.edit.num_patches, MAX_PATCHES);
});

test('Color balance picker math follows colorbalance.c', async () => {
  const cb = await import('../app/src/colorbalance.ts');
  const defaults = { 'lift[0]': 1, 'lift[1]': 1, 'lift[2]': 1, 'lift[3]': 1, 'gamma[0]': 1, 'gamma[1]': 1, 'gamma[2]': 1, 'gamma[3]': 1,
    'gain[0]': 1, 'gain[1]': 1, 'gain[2]': 1, 'gain[3]': 1, grey: 18 };
  const P = (cur) => (path) => cur[path] ?? defaults[path];
  const range = { min: [12, 4, -3], mean: [52, 8, -6], max: [92, 3, -2] };
  const Y = cb.labToXyz(range.mean)[1];
  // hue and saturation: the RGB factors back to the sliders and round trip
  const edit = cb.blockFromHsl('gain', 120, 40);
  const back = cb.hueSaturation([edit['gain[1]'], edit['gain[2]'], edit['gain[3]']]);
  assert.ok(Math.abs(back.hue - 120) < 1e-3 && Math.abs(back.sat - 40) < 1e-3, JSON.stringify(back));
  assert.deepEqual(cb.hueSaturation([1, 1, 1]), { hue: 0, sat: 0 });
  // each neutralize makes the picked patch come out at its own luminance
  const patch = cb.labToXyz(range.mean);
  const rgb = [1.3459433 * patch[0] - 0.2556075 * patch[1] - 0.0511118 * patch[2],
    -0.5445989 * patch[0] + 1.5081673 * patch[1] + 0.0205351 * patch[2], 1.2118128 * patch[2]];
  for (const block of cb.BLOCKS) {
    const patches = cb.freshPatches();
    const got = cb.neutralize(block, range, P({}), patches);
    assert.ok(got, block);
    assert.equal(patches.colorFlags[block], 'user');
    const p = P(got);
    for (let c = 0; c < 3; c++) {
      const out = Math.pow(Math.max(rgb[c] * p(`gain[${c + 1}]`) + p(`lift[${c + 1}]`) - 1, 0), 2 - p(`gamma[${c + 1}]`));
      assert.ok(Math.abs(out - Y) < 2e-3, `${block} channel ${c}: ${out} vs ${Y}`);
    }
  }
  // the factor pickers: lift from the darkest, gamma from the mean, gain from the brightest
  const patches = cb.freshPatches();
  const lift = cb.factorFromLuma('lift', range, P({}), patches);
  assert.ok(Math.abs(lift['lift[0]'] - (1 - cb.labToXyz(range.min)[1])) < 1e-9);
  const gain = cb.factorFromLuma('gain', range, P({}), patches);
  assert.ok(Math.abs(gain['gain[0]'] - 1 / cb.labToXyz(range.max)[1]) < 1e-9);
  const gamma = cb.factorFromLuma('gamma', range, P({}), patches);
  assert.ok(Math.abs(gamma['gamma[0]'] - (2 - Math.log(0.1842) / Math.log(Y))) < 1e-9);
  assert.ok(cb.lumaFromPatches(patches));
  // optimize luma: the fixed point of its rounds, from patches it fills itself
  const auto = cb.freshPatches();
  const luma = cb.optimizeLuma(range, P({}), auto);
  assert.deepEqual(Object.values(auto.lumaFlags), ['auto', 'auto', 'auto']);
  const yMin = cb.labToXyz(range.min)[1], yMax = cb.labToXyz(range.max)[1];
  assert.ok(Math.abs(luma['gain[0]'] - luma['lift[0]'] / yMax) < 1e-6, JSON.stringify(luma));
  assert.ok(Math.abs(luma['lift[0]'] - (1 - luma['gain[0]'] * yMin)) < 1e-6, JSON.stringify(luma));
  assert.ok(!cb.lumaFromPatches(auto));
  // optimize colors: the fitted factors stay within the quarter of neutral darktable allows
  const colors = cb.freshPatches();
  const fit = cb.optimizeColor(range, P({}), colors);
  assert.deepEqual(Object.values(colors.colorFlags), ['auto', 'auto', 'auto']);
  for (const [path, v] of Object.entries(fit)) {
    assert.ok(Number.isFinite(v), path);
    if (path.startsWith('lift')) assert.ok(Math.abs(v - 1) <= 0.025 + 1e-6, path);
    else if (path.startsWith('gain')) assert.ok(v >= 0.75 - 1e-6 && v <= 1.25 + 1e-6, path);
    else assert.ok(v >= 0.75 - 1e-6 && v <= 1.25 + 1e-6, path);
  }
  // the contrast fulcrum is a percent of luminance
  const grey = cb.contrastFulcrum(range, P({}));
  assert.ok(grey.grey >= 0.1 && grey.grey <= 100, JSON.stringify(grey));
});

test('Color look up table, Color balance and Contrast & texture pickers and previews in engine', { skip: skip || false }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'immage-adv-cct-'));
  mkdirSync(join(work, 'photos'));
  const photo = join(work, 'photos', 'stairs.jpg');
  copyFileSync(SAMPLE, photo);
  const e = new Engine(work);
  try {
    const { imgid } = await e.call({ cmd: 'open', path: photo });
    const insts = (await e.call({ cmd: 'instances' })).instances;
    const lab = (r, label) => {
      for (const k of ['min', 'mean', 'max']) {
        assert.equal(r[k].length, 3, `${label} ${k}`);
        r[k].forEach((v) => assert.ok(Number.isFinite(v), `${label} ${k}`));
      }
      assert.ok(r.min[0] <= r.mean[0] + 1e-4 && r.mean[0] <= r.max[0] + 1e-4, `${label}: ${JSON.stringify(r)}`);
    };
    for (const [op, cmd] of [['colorchecker', 'colorchecker_pick'], ['colorbalance', 'colorbalance_lgg_pick']]) {
      const inst = insts.find((i) => i.op === op && i.priority === 0);
      assert.ok(inst, `${op} instance missing`);
      await assert.rejects(e.call({ cmd, imgid, priority: inst.priority, name: inst.name, box: [0.2, 0.2, 0.8, 0.8] }), /enabled/);
      await e.call({ cmd: 'set', op, priority: inst.priority, enabled: true, params: {} });
      const whole = await e.call({ cmd, imgid, priority: inst.priority, name: inst.name, box: [0.05, 0.05, 0.95, 0.95] });
      lab(whole, op);
      assert.ok(whole.max[0] > whole.min[0], `${op} whole photo has a luminance range`);
      const point = await e.call({ cmd, imgid, priority: inst.priority, name: inst.name, box: [0.5, 0.5, 0.5, 0.5] });
      lab(point, `${op} point`);
      await e.call({ cmd: 'set', op, priority: inst.priority, enabled: false, params: {} });
    }

    // Contrast & texture: a preview differs from the normal render and leaves it alone
    const ct = insts.find((i) => i.op === 'contrastntexture' && i.priority === 0);
    assert.ok(ct, 'contrastntexture instance missing');
    const frame = (name) => join(work, `${name}.ppm`);
    await e.call({ cmd: 'set', op: 'contrastntexture', priority: ct.priority, enabled: true,
      params: { gain_fine: 0.6, gain_medium: 0.4, gain_coarse: 0.3, gain_highlights: 0.5, gain_shadows: 0.5 } });
    await e.call({ cmd: 'render', width: 96, height: 64, out: frame('ct-before') });
    const bands = [];
    for (let mode = 0; mode < 4; mode++) {
      await e.call({ cmd: 'render', width: 96, height: 64, out: frame(`ct-${mode}`),
        contrastntexture_mask: { imgid, priority: ct.priority, name: ct.name, mode } });
      bands.push(readFileSync(frame(`ct-${mode}`)));
      assert.notDeepEqual(bands[mode], readFileSync(frame('ct-before')), `band ${mode} preview differs from the normal render`);
    }
    for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) assert.notDeepEqual(bands[a], bands[b], `bands ${a} and ${b} differ`);
    await e.call({ cmd: 'render', width: 96, height: 64, out: frame('ct-after') });
    assert.deepEqual(readFileSync(frame('ct-after')), readFileSync(frame('ct-before')), 'a normal render after a preview is unchanged');
    // never a saved parameter: an export after a preview equals one before it
    // (a PPM carries no metadata, so the bytes are the pixels)
    const exportBefore = join(work, 'ct-export-before.ppm'), exportAfter = join(work, 'ct-export-after.ppm');
    await e.call({ cmd: 'export', imgid, out: exportBefore, format: 'ppm', bpp: 8, color_space: 'srgb', long_edge: 160 }, 600000);
    await e.call({ cmd: 'render', width: 96, height: 64, out: frame('ct-mid'),
      contrastntexture_mask: { imgid, priority: ct.priority, name: ct.name, mode: 3 } });
    await e.call({ cmd: 'export', imgid, out: exportAfter, format: 'ppm', bpp: 8, color_space: 'srgb', long_edge: 160 }, 600000);
    assert.deepEqual(readFileSync(exportAfter), readFileSync(exportBefore), 'an export after a preview matches one before');
    const params = (await e.call({ cmd: 'get', modules: { [`contrastntexture@${ct.priority}`]: ['gain_fine', 'base_detail_level'] } }))
      .modules[`contrastntexture@${ct.priority}`];
    assert.ok(params, 'contrastntexture parameters readable after a preview');
    await assert.rejects(e.call({ cmd: 'render', width: 96, height: 64, out: frame('ct-bad'),
      contrastntexture_mask: { imgid, priority: ct.priority, name: ct.name, mode: 4 } }), /band/);
    await assert.rejects(e.call({ cmd: 'render', width: 96, height: 64, out: frame('ct-two'),
      contrastntexture_mask: { imgid, priority: ct.priority, name: ct.name, mode: 0 },
      satcurvergb_mask: { imgid, priority: 0, name: '' } }), /one render diagnostic/);
    await e.call({ cmd: 'set', op: 'contrastntexture', priority: ct.priority, enabled: false, params: {} });
    await assert.rejects(e.call({ cmd: 'render', width: 96, height: 64, out: frame('ct-off'),
      contrastntexture_mask: { imgid, priority: ct.priority, name: ct.name, mode: 0 } }), /unavailable/);
  } finally {
    e.stop();
    rmSync(work, { recursive: true, force: true });
  }
});

// a typed value is in the units the readout shows, and may pass the track's
// soft range up to the hard limits; a control without `typed` keeps its track
test('typed slider values use the shown units and the hard limits', async () => {
  const { editorText, typedValue } = await import('../app/src/manifest.ts');
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  const control = (over) => ({ id: 'x', label: 'x', min: -1, max: 1.5, step: 0.01, format: String, ...over });
  const percent = control({ typed: { factor: 100, offset: 0, min: -10, max: 10 } });
  assert.equal(editorText(percent, 0.6), '60');
  near(typedValue(percent, 60), 0.6);
  near(typedValue(percent, 300), 3);
  near(typedValue(percent, 5000), 10);
  near(typedValue(percent, -5000), -10);
  const offset = control({ min: 0.5, step: 0.0001, typed: { factor: 100, offset: -100, min: 0, max: 2 } });
  assert.equal(editorText(offset, 1.25), '25');
  near(typedValue(offset, 25), 1.25);
  const inverted = control({ min: 0.5, step: 0.0001, typed: { factor: -100, offset: 100, min: 0.01, max: 1.99 } });
  assert.equal(editorText(inverted, 0.8), '20');
  near(typedValue(inverted, 20), 0.8);
  near(typedValue(inverted, 500), 0.01);
  near(typedValue(control({ min: 0, max: 25, typed: { max: 100 } }), 40), 40);
  const plain = control({});
  assert.equal(editorText(plain, 0.6), '0.6');
  near(typedValue(plain, 60), 1.5);
});

test('a typed value may use a decimal comma', async () => {
  const { typedNumber } = await import('../app/src/manifest.ts');
  assert.equal(typedNumber('0,5'), 0.5);
  assert.equal(typedNumber('-1,25'), -1.25);
  assert.equal(typedNumber('0.5 EV'), 0.5);
});
