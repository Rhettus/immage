// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for transforming photos from the grid context menu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const data = source => 'data:text/javascript,' + encodeURIComponent(source);

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: data('export const api = {};'), shortCircuit: true };
    if (spec === '@tauri-apps/api/core') {
      return { url: data('export const invoke = (...args) => globalThis.transformInvoke(...args);'), shortCircuit: true };
    }
    if (ctx.parentURL?.endsWith('/batchPaste.ts') && spec === './session') {
      return {
        url: data(`
          export class Session {
            static open(...args) { return globalThis.transformSessionOpen(...args); }
          }
          export const instanceKey = () => {}, mapOpOf = () => {};
        `),
        shortCircuit: true,
      };
    }
    if (ctx.parentURL?.endsWith('/batchPaste.ts') && spec === './pasteDefaults') {
      return { url: data('export const filterValuesForPhoto = v => v; export const withModuleChoices = v => v;'), shortCircuit: true };
    }
    if (spec === './manifest') {
      return { url: data('export const CONVERSIONS = [], PROFILE_MATCH = 20, LOCAL_CONTROLS = [], TONE_MAPPER_ALL_OPS = new Set(), TM_SIGMOID = 0, TM_AGX = 1, modules = [], mapOf = new Map(), routeForNegative = v => v;'), shortCircuit: true };
    }
    if (spec.startsWith('.') && !/\.[jt]sx?$/.test(spec)) {
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, ctx);
    return {
      format: 'module',
      source: transformSync(fileURLToPath(url), withNodeLocales(url, readFileSync(fileURLToPath(url), 'utf8'))).code,
      shortCircuit: true,
    };
  },
});

const { transformTargets, runTransform } = await import('../app/src/batchPaste.ts');

test('transformTargets excludes remote, stacked partners, and duplicates while keeping edited and unedited local photos', () => {
  const photos = [
    { imgid: 1, path: '/a.arw', edited: true, remote: false },
    { imgid: 2, path: '/b.arw', edited: false, remote: false },
    { imgid: 3, path: '/c.arw', edited: false, remote: true },
    { imgid: 4, path: '/a.jpg', edited: true, remote: false }, // stacked partner in behindRaw
    { imgid: 5, path: '/d.arw', edited: false, remote: false },
    { imgid: 1, path: '/a.arw', edited: true, remote: false }, // duplicate imgid
  ];
  const behindRaw = new Set([4]);
  const isRemote = (p) => p.remote;

  assert.deepEqual(
    transformTargets(photos, behindRaw, isRemote).map(p => p.imgid),
    [1, 2, 5],
  );
});

test('runTransform opens decoded sessions, prepares unedited photos, turns, and commits for single and multiple targets', async () => {
  for (const how of ['cw', 'ccw', 'h', 'v']) {
    const calls = [];
    const progress = [];
    const saved = [];
    const prepared = [];
    const editedById = new Map([[10, false], [11, true], [12, false]]);

    globalThis.transformInvoke = async (cmd, args) => {
      calls.push(`invoke:${cmd}:${args.action ?? args.imgid}`);
      if (cmd === 'paste_batch' && args.action === 'begin') return { token: 42 };
      if (cmd === 'paste_batch' && args.action === 'rebase') return {};
      if (cmd === 'paste_batch' && args.action === 'commit') return {};
      if (cmd === 'meta') return { image: { edited: true } };
      throw Error(`unexpected command ${cmd}`);
    };

    globalThis.transformSessionOpen = async (path, imgid, view, _onFrame, _onError, headless, editOnly) => {
      assert.deepEqual(view(), { width: 1, height: 1 });
      assert.equal(headless, true);
      assert.equal(editOnly, 'decoded');
      calls.push(`open:${imgid}:${path}:${editOnly}`);
      return {
        imgid,
        wasEdited: editedById.get(imgid),
        endBaseline() { calls.push(`endBaseline:${imgid}`); },
        turned(dir) { calls.push(`turned:${imgid}:${dir}`); return [['orient', dir === 'h' ? 2 : 6]]; },
        setMany(entries) { calls.push(`setMany:${imgid}:${JSON.stringify(entries)}`); },
        async settled() { calls.push(`settled:${imgid}`); },
        async close() { calls.push(`close:${imgid}`); },
      };
    };

    try {
      const single = await runTransform(
        [{ imgid: 10, path: '/one.arw' }],
        how,
        (done, total) => progress.push([done, total]),
        (u) => saved.push(u),
        async (s) => { prepared.push(s.imgid); calls.push(`prepare:${s.imgid}`); },
      );
      assert.deepEqual(single, { token: 42, error: null, recovery: false });
      assert.deepEqual(prepared, [10]);
      assert.deepEqual(progress, [[0, 1], [1, 1]]);
      assert.deepEqual(saved, [{ imgid: 10, edited: true, error: null }]);
      const orientVal = how === 'h' ? 2 : 6;
      assert.deepEqual(calls, [
        'invoke:paste_batch:begin',
        'open:10:/one.arw:decoded',
        'prepare:10',
        'invoke:paste_batch:rebase',
        'endBaseline:10',
        `turned:10:${how}`,
        `setMany:10:[["orient",${orientVal}]]`,
        'settled:10',
        'close:10',
        'invoke:meta:10',
        'invoke:paste_batch:commit',
      ]);

      calls.length = 0;
      progress.length = 0;
      saved.length = 0;
      prepared.length = 0;

      const multi = await runTransform(
        [{ imgid: 11, path: '/a.arw' }, { imgid: 12, path: '/b.arw' }],
        how,
        (done, total) => progress.push([done, total]),
        (u) => saved.push(u),
        async (s) => { prepared.push(s.imgid); calls.push(`prepare:${s.imgid}`); },
      );
      assert.deepEqual(multi, { token: 42, error: null, recovery: false });
      assert.deepEqual(prepared, [12]); // 11 is already edited, so prepare is skipped
      assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]]);
      assert.deepEqual(saved, [
        { imgid: 11, edited: true, error: null },
        { imgid: 12, edited: true, error: null },
      ]);
      assert.deepEqual(calls, [
        'invoke:paste_batch:begin',
        'open:11:/a.arw:decoded',
        'endBaseline:11',
        `turned:11:${how}`,
        `setMany:11:[["orient",${orientVal}]]`,
        'settled:11',
        'close:11',
        'invoke:meta:11',
        'open:12:/b.arw:decoded',
        'prepare:12',
        'invoke:paste_batch:rebase',
        'endBaseline:12',
        `turned:12:${how}`,
        `setMany:12:[["orient",${orientVal}]]`,
        'settled:12',
        'close:12',
        'invoke:meta:12',
        'invoke:paste_batch:commit',
      ]);
    } finally {
      delete globalThis.transformInvoke;
      delete globalThis.transformSessionOpen;
    }
  }
});

test('runTransform skips setMany when turned returns no changes', async () => {
  const calls = [];
  globalThis.transformInvoke = async (cmd, args) => {
    if (cmd === 'paste_batch' && args.action === 'begin') return { token: 55 };
    if (cmd === 'paste_batch' && args.action === 'commit') return {};
    if (cmd === 'meta') return { image: { edited: false } };
    throw Error(`unexpected command ${cmd}`);
  };
  globalThis.transformSessionOpen = async (_path, imgid) => ({
    imgid,
    wasEdited: true,
    endBaseline() { calls.push('endBaseline'); },
    turned() { calls.push('turned'); return []; },
    setMany() { calls.push('setMany'); },
    async settled() { calls.push('settled'); },
    async close() { calls.push('close'); },
  });
  try {
    const res = await runTransform([{ imgid: 1, path: '/noop.arw' }], 'cw', () => {}, () => {});
    assert.deepEqual(res, { token: 55, error: null, recovery: false });
    assert.deepEqual(calls, ['endBaseline', 'turned', 'settled', 'close']);
  } finally {
    delete globalThis.transformInvoke;
    delete globalThis.transformSessionOpen;
  }
});

test('runTransform rolls back via abort and release on failure, and keeps token for recovery when abort fails', async () => {
  const calls = [];
  const saved = [];
  globalThis.transformInvoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'paste_batch' && args.action === 'begin') return { token: 77 };
    if (cmd === 'meta' && args.imgid === 1) return { image: { edited: true } };
    if (cmd === 'paste_batch' && args.action === 'abort') {
      return { updates: [{ imgid: 1, edited: false, error: null }, { imgid: 2, edited: false, error: null }] };
    }
    if (cmd === 'paste_batch' && args.action === 'release') return {};
    throw Error(`unexpected command ${cmd}`);
  };
  globalThis.transformSessionOpen = async (_path, imgid, _view, _onFrame, onError) => ({
    imgid,
    wasEdited: true,
    endBaseline() {},
    turned() {
      if (imgid === 2) onError('write error');
      return [['orient', 6]];
    },
    setMany() {},
    async settled() {},
    async close() {},
  });

  try {
    const rolledBack = await runTransform(
      [{ imgid: 1, path: '/1.arw' }, { imgid: 2, path: '/2.arw' }],
      'cw',
      () => {},
      (u) => saved.push(u),
    );
    assert.equal(rolledBack.token, null);
    assert.equal(rolledBack.recovery, false);
    assert.match(rolledBack.error, /write error/);
    assert.match(rolledBack.error, /batch rolled back/);
    assert.deepEqual(calls.map(c => `${c.cmd}:${c.args.action ?? c.args.imgid}`), [
      'paste_batch:begin',
      'meta:1',
      'paste_batch:abort',
      'paste_batch:release',
    ]);
    assert.deepEqual(saved, [
      { imgid: 1, edited: true, error: null },
      { imgid: 1, edited: false, error: null },
      { imgid: 2, edited: false, error: null },
    ]);

    calls.length = 0;
    saved.length = 0;
    globalThis.transformInvoke = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'paste_batch' && args.action === 'begin') return { token: 88 };
      if (cmd === 'paste_batch' && args.action === 'abort') {
        return { updates: [{ imgid: 1, edited: true, error: 'read-only sidecar' }] };
      }
      throw Error(`unexpected command ${cmd}`);
    };
    globalThis.transformSessionOpen = async (_path, imgid, _view, _onFrame, onError) => ({
      imgid,
      wasEdited: true,
      endBaseline() {},
      turned() { return [['orient', 6]]; },
      setMany() {},
      async settled() {},
      async close() { onError('io error'); },
    });
    const failedRecovery = await runTransform(
      [{ imgid: 1, path: '/1.arw' }],
      'ccw',
      () => {},
      (u) => saved.push(u),
    );
    assert.equal(failedRecovery.token, 88);
    assert.equal(failedRecovery.recovery, true);
    assert.match(failedRecovery.error, /recovery failed for 1 photo\(s\)/);
    assert.equal(calls.some(c => c.cmd === 'paste_batch' && c.args.action === 'release'), false);
    assert.deepEqual(saved, [{ imgid: 1, edited: true, error: 'read-only sidecar' }]);
  } finally {
    delete globalThis.transformInvoke;
    delete globalThis.transformSessionOpen;
  }
});

test('App closes the active engine session and paints progress before transforming', () => {
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const batchTurnMatch = app.match(/const batchTurn = async [\s\S]*?\n  \};/);
  assert.ok(batchTurnMatch, 'batchTurn found in App.tsx');
  assert.match(batchTurnMatch[0], /setPasting\([\s\S]*return await run\(\);/);
  const transformMatch = app.match(/const transformPhotos = async \([\s\S]*?\n  \};/);
  assert.ok(transformMatch, 'transformPhotos found in App.tsx');
  assert.match(transformMatch[0], /await batchTurn\([\s\S]*if \(hadSession\) await pauseForPaste\(\);\s*else await commands\.closeImage\(\);/);
});
