// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP film simulation tools (app/src/mcp/film.ts) without an engine: what
// a choice of film, paper or preset sends, and what is refused before any
// change. verify/mcp-protocol.py runs them on a real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const shim = new URL('./shim.mjs', import.meta.url).href;
const data = (src) => `data:text/javascript,${encodeURIComponent(src)}`;
const STUBS = {
  '../batchPaste': 'export const applyClip = (s, c) => globalThis.film.apply(s, c);',
  '../commands': 'export const commands = { spektraStocks: async () => globalThis.film.stocks };',
};
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', shortCircuit: true,
      source: transformSync(path, withNodeLocales(url, readFileSync(path, 'utf8')), { jsx: { runtime: 'automatic' } }).code };
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/mcp/film.ts') && STUBS[spec]) return { url: data(STUBS[spec]), shortCircuit: true };
    if (spec.startsWith('@tauri-apps/')) return next(shim, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});
const { SF_CHOICES } = await import('../app/src/manifest.ts');
const { SF_PACK_FIELDS, sfId, stockHash } = await import('../app/src/spektrafilm.ts');
const { applyFilmSimulation, filmStepDetail, listFilmSimulations } = await import('../app/src/mcp/film.ts');

const stock = (id, name, o = {}) => ({ hash: stockHash(id), stock: id, name, printing: false, positive: false, bw: false,
  target_print: '', dev_times: [], ...o });
const STOCKS = [
  stock('kodak_gold_200', 'Kodak Gold 200', { target_print: 'endura' }), stock('fujifilm_velvia_100', 'Velvia 100', { positive: true }),
  stock('kodak_trix', 'Tri-X', { bw: true, dev_times: [4, 6, 8] }), stock('endura', 'Endura', { printing: true }),
  stock('other', 'Other Paper', { printing: true }),
];
function setup(values = {}, extra = {}) {
  const applied = [];
  let touched = false, refreshed = 0;
  globalThis.film = { stocks: { pack: { dir: '/p' }, stocks: STOCKS, shipped_presets: true, ...extra },
    apply(s, c) { applied.push(c.values); Object.assign(s.values, c.values); } };
  const neutral = Object.fromEntries(Object.keys(SF_CHOICES).map((id) => [id, 0]));
  const s = { neutral, refreshFilmPackIdentity: async () => { refreshed++; },
    values: { ...neutral, neg_on: 0, sf_on: 0, sf_film_hash: 0, sf_paper_hash: 0, sf_scan_film: 0, sf_grain_amount: 0.5, ...values } };
  const ctx = { s, step: async () => {}, mutate: (f) => f(), touched: () => { touched = true; } };
  return { s, ctx, applied, touched: () => touched, refreshed: () => refreshed };
}

test('a film by name turns the simulation on with the panel\'s module choices', async () => {
  const a = setup();
  const r = await applyFilmSimulation(a.ctx, { film: 'tri-x', paper: 'Other Paper' });
  assert.deepEqual([r.enabled, r.film, r.paper], [true, 'Tri-X', 'Other Paper']);
  assert.equal(a.applied.length, 1, 'one change');
  assert.equal(a.applied[0].sf_development_min, 6);
  for (const [id, v] of Object.entries(SF_CHOICES)) assert.equal(a.s.values[id], v, id);
  assert.ok(a.touched());
  await applyFilmSimulation(a.ctx, {});
  assert.equal(a.applied.length, 1, 'already on: nothing to change');
});

test('a preset goes whole, with the pack identity, and a film replaces its own', async () => {
  const a = setup({ [sfId('pack_hash')]: 9 });
  const r = await applyFilmSimulation(a.ctx, { preset: 'Vivid', film: 'kodak_gold_200' });
  assert.equal(a.refreshed(), 1);
  for (const f of SF_PACK_FIELDS) assert.equal(a.applied[0][sfId(f)], 0, f);
  assert.equal(a.applied[0].sf_exposure_ev, 0.9);
  assert.deepEqual([r.film, r.paper, r.paper_auto], ['Kodak Gold 200', 'Endura', true]);
  const b = setup();
  assert.deepEqual([(await applyFilmSimulation(b.ctx, { preset: 'look|vivid' })).paper, b.s.values.sf_film_hash],
    ['scan', stockHash('fujifilm_velvia_100')]);
});

test('off puts the module choices back', async () => {
  const a = setup();
  await applyFilmSimulation(a.ctx, { film: 'Velvia 100' });
  assert.equal((await applyFilmSimulation(a.ctx, { enabled: false })).enabled, false);
  for (const id of Object.keys(SF_CHOICES)) assert.equal(a.s.values[id], 0, id);
});

test('refusals change nothing', async () => {
  for (const [args, values, extra, why] of [
    [{ film: 'nope' }, {}, {}, /no film is called nope/], [{ film: 'Endura' }, {}, {}, /no film/],
    [{ film: 'Velvia 100', paper: 'auto' }, {}, {}, /slide film/], [{ enabled: false, film: 'Tri-X' }, {}, {}, /turns the film simulation off/],
    [{ enabled: 'yes' }, {}, {}, /true or false/], [{ film: 'Tri-X' }, { neg_on: 1 }, {}, /converted negative/],
    [{}, {}, { pack: null, stocks: [] }, /not installed/], [{ preset: 'Vivid' }, {}, { shipped_presets: false }, /presets are not available/],
  ]) {
    const a = setup(values, extra);
    await assert.rejects(applyFilmSimulation(a.ctx, args), why);
    assert.deepEqual(a.applied, []);
  }
});

test('the list and the History detail use names', async () => {
  const r = await listFilmSimulations(setup().ctx);
  assert.deepEqual(r.films.map((f) => f.type), ['color negative', 'color slide', 'black and white negative']);
  assert.equal(r.films[0].auto_paper, 'Endura');
  assert.ok(r.presets.some((p) => p.id === 'look|vivid' && p.name === 'Vivid'));
  assert.equal((await listFilmSimulations(setup({}, { pack: null, stocks: [] }).ctx)).available, false);
  assert.equal(filmStepDetail({ preset: 'look|vivid' }), 'Vivid');
  assert.equal(filmStepDetail({}), '');
});
