// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { mkdtempSync, copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// A headless check of the roll calibration runner (app/src/rollAuto.ts)
// against the real engine and a real roll of camera-scanned negatives.
// Skipped unless IMMAGE_NEG_ROLL names a folder of raw negatives and the engine
// is built. The engine writes .xmp sidecars next to the photo it opens, so the
// roll is never opened in place: up to 6 raws are copied to a temp dir.
const root = fileURLToPath(new URL('../', import.meta.url));
const engineBinary = join(root, 'build/bin/darktable-engine');
const rollDir = process.env.IMMAGE_NEG_ROLL;
const skipReason = !rollDir ? 'set IMMAGE_NEG_ROLL to a folder of raw negatives'
  : !existsSync(rollDir) ? `IMMAGE_NEG_ROLL ${rollDir} does not exist`
  : !existsSync(engineBinary) ? 'build/bin/darktable-engine is not built' : false;
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const shim = new URL('./shim.mjs', import.meta.url).href;
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    let source = readFileSync(path, 'utf8');
    if (path === join(root, 'app/src/i18n.ts')) {
      const english = readFileSync(join(root, 'app/src/locales/en.json'), 'utf8');
      source = source.replace('import.meta.glob<Dict>("./locales/*.json", { eager: true, import: "default" })',
        `{ "./locales/en.json": ${english} }`);
    }
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
  resolve(spec, ctx, next) {
    if (spec.startsWith('@tauri-apps/') || spec === '@immporter/api') return next(shim, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});
process.env.OMP_NUM_THREADS = '2';
globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,String(v)), removeItem: k => store.delete(k) };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { Session } = await import('../app/src/session.ts');
const { runRollCalibration } = await import('../app/src/rollAuto.ts');
const { PRESETS, toValues, autoDmin } = await import('../app/src/negadoctor.ts');
const { robustBorder } = await import('../app/src/negRoll.ts');
const { commands } = await import('../app/src/commands.ts');
const { NEG_CHOICES, NEG_CONVERT_RESETS, NEG_OFF, NEG_OFF_UNMAPPED } = await import('../app/src/manifest.ts');
const { startEngine, stopEngine, requestTagged } = await import('./shim.mjs');

const FILM_COLOR = 1;
const LIN_REC2020 = 5;
// the roll's boxes as the note measured them: in the frame each raw opens with,
// which carries a default 16:9 crop (crop_t 0.1256, crop_b 0.8744 on this roll).
// runRollCalibration takes boxes in the uncropped frame the pickers show and
// bypasses the crop while it measures, so the test maps these into it
// the film's outer edge, outside the sprocket holes, is clean base; given in the
// uncropped frame, not mapped through the crop
const OUTER_EDGE = [0.40, 0.075, 0.60, 0.095];
const SHOWN_AREA = [0.22, 0.14, 0.78, 0.88];
const uncropped = (b, c) => [c.l + b[0] * (c.r - c.l), c.t + b[1] * (c.b - c.t), c.l + b[2] * (c.r - c.l), c.t + b[3] * (c.b - c.t)];
const view = () => ({ width: 64, height: 64 });
async function open(i) {
  let failure;
  const s = await Session.open(i.path, i.imgid, view, () => {}, e => { failure = e; }, true);
  await s.settled(); assert.equal(failure, undefined);
  return s;
}

// What App.tsx calibrateRoll's convert does: negConversionEntries (the
// remembered input/working profiles, then neg_on, the preset, NEG_CHOICES,
// NEG_CONVERT_RESETS) and offUnmapped(NEG_OFF, NEG_OFF_UNMAPPED). Differences:
// the remembered profiles are fixed to linear Rec2020 (id 5, negProfiles.ts) for
// input and working, what the roll's user has chosen: App-local negRemembered
// reads the saved choice, and the engine's default input profile reads this
// roll's offset out of range, so the runner (rightly) drops every frame, no Simple-film-off entries (a fresh copy has none), and
// offUnmapped is reimplemented without the App's UI revision counter.
const convert = async (s) => {
  s.setMany([['neg_input_profile', LIN_REC2020], ['neg_working_profile', LIN_REC2020],
    ['neg_on', 1], ...toValues(PRESETS[FILM_COLOR]), ...Object.entries(NEG_CHOICES), ...NEG_CONVERT_RESETS]);
  const done = new Set();
  for (const h of s.history) {
    const key = `${h.op}#${h.priority}`, op = h.label ? `${h.op}#${h.label}` : h.op;
    if (done.has(key) || h.priority == null || h.masked) continue;
    if (!NEG_OFF_UNMAPPED.has(h.op) && !(NEG_OFF.has(op) && s.isForeign(op))) continue;
    done.add(key);
    if (s.moduleStates.get(key)?.enabled ?? h.enabled) s.setModuleState(h, { enabled: false });
  }
};

const KEYS = [...toValues(PRESETS[FILM_COLOR]).map(([k]) => k), 'neg_temp', 'neg_tint', 'neg_on', 'neg_input_profile', 'neg_working_profile'];
const snapshot = async (i) => {
  const s = await open(i);
  const out = { values: Object.fromEntries(KEYS.map(k => [k, s.values[k]])),
    history: s.history.map(h => `${h.op}#${h.priority}:${h.enabled}`).join('|') };
  await s.close();
  return out;
};

test('roll calibration gives every frame one negadoctor set and balance, and a cancel restores all', {
  timeout: 900000, skip: skipReason,
}, async (t) => {
  const names = readdirSync(rollDir).filter(n => !/\.(xmp|xml)$/i.test(n) && !/\.xmp\./i.test(n)
    && /\.(orf|cr2|cr3|nef|arw|dng|raf|rw2|pef|raw)$/i.test(n)).sort()
    // six frames spread over the roll: neighbors are often one subject, and a
    // roll balance taken from one kind of scene is that scene's, not the film's
    .filter((_, i, all) => all.length <= 6 || i % Math.floor(all.length / 6) === 0).slice(0, 6);
  if (names.length < 3) return t.skip(`only ${names.length} raw files in ${rollDir}`);
  const dir = mkdtempSync(join(tmpdir(), 'immage-negroll-'));
  const t0 = Date.now(), lap = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
  try {
    const files = names.map(n => { const p = join(dir, n); copyFileSync(join(rollDir, n), p); return p; });
    startEngine(engineBinary, join(dir, 'runtime'), null);
    const imported = (await requestTagged({ cmd: 'import', files })).images;
    const targets = files.map((path, k) => ({ path, imgid: imported[k].imgid }));
    lap(`imported ${targets.length} copies`);
    const first = await open(targets[0]);
    const crop = { l: first.values.crop_l, t: first.values.crop_t, r: first.values.crop_r, b: first.values.crop_b };
    // the reference photo: its film border picked once, as the Negative
    // panel's picker does; no other frame's border is read
    await convert(first);
    first.bypass('crop', true);
    await first.settled();
    const sampleAt = async (b) => (await commands.sample((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, b, 'negadoctor', null, null)).picker;
    const reference = autoDmin(PRESETS[FILM_COLOR], await robustBorder(sampleAt, OUTER_EDGE));
    first.bypass('crop', false);
    await first.settled();
    await first.close();
    const BORDER = OUTER_EDGE, AREA = uncropped(SHOWN_AREA, crop);
    lap(`default crop ${JSON.stringify(crop)}, border ${JSON.stringify(BORDER)}, area ${JSON.stringify(AREA)}`);
    const phases = new Set(), calls = [];
    const saved = [];
    const result = await runRollCalibration(targets, {
      reference, area: AREA, convert, prepare: async () => {},
      progress: (phase, done, total) => { phases.add(phase); calls.push([phase, done, total]); },
      saved: u => saved.push(u), canceled: () => false,
    });
    lap(`run 1: ${JSON.stringify({ ...result, error: result.error })}`);
    assert.equal(result.error, null);
    assert.equal(result.tooFew, false);
    assert.notEqual(result.token, null);
    assert.ok(result.kept >= 3, `kept ${result.kept}`);
    assert.deepEqual([...phases].sort(), ['apply', 'balance', 'measure']);
    assert.equal(saved.length, targets.length);

    const snaps = [];
    for (const [k, i] of targets.entries()) { snaps.push(await snapshot(i)); lap(`frame ${k}: ${JSON.stringify(snaps[k].values)}`); }
    for (const [k, snap] of snaps.entries()) {
      assert.equal(snap.values.neg_on, 1, `frame ${k} converted`);
      assert.deepEqual(snap.values, snaps[0].values, `frame ${k} has the roll's set and balance`);
    }
    assert.ok(snaps[0].values.neg_temp !== 0 || snaps[0].values.neg_tint !== 0, 'a balance was found');
    ['r', 'g', 'b'].forEach((c, i) => assert.ok(Math.abs(snaps[0].values[`neg_dmin_${c}`] - reference.dmin[i]) < 1e-3,
      `the roll's film base is the reference photo's (${c})`));

    // a cancel after the second progress call puts every frame back
    let n = 0, calls2 = 0;
    const canceled = await runRollCalibration(targets, {
      reference, area: AREA, convert, prepare: async () => {},
      progress: () => { n++; }, saved: () => {}, canceled: () => { calls2++; return n >= 2; },
    });
    lap(`run 2: ${JSON.stringify(canceled)}`);
    assert.equal(canceled.canceled, true);
    assert.equal(canceled.error, null);
    for (const [k, i] of targets.entries()) assert.deepEqual(await snapshot(i), snaps[k], `frame ${k} restored after cancel`);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});
