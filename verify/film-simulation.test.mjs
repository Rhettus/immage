// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Run after building the engine: node --test verify/film-simulation.test.mjs
//
// the Film Simulation panel's engine side, through the app's Session: the
// data pack (downloaded into darktable's shared data folder when it is not
// there), its stock lists and their hashes, turning the simulation on and
// back, and Export to Library. skipped, saying why, when the pack is
// missing and cannot be downloaded
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withNodeLocales } from "./vite-locales.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(new URL("../app/package.json", import.meta.url));
const { transformSync } = await import(require.resolve("rolldown/experimental"));
const shim = new URL("./shim.mjs", import.meta.url).href;
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith("file:") || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: "module", source: transformSync(path, withNodeLocales(url, readFileSync(path, "utf8")), { jsx: { runtime: "automatic" } }).code,
             shortCircuit: true };
  },
  resolve(spec, ctx, next) {
    if (spec.startsWith("@tauri-apps/")) return next(shim, ctx);
    if (spec === "@immporter/api") return { url: "data:text/javascript,export const api={};", shortCircuit: true };
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of [".ts", ".tsx"]) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});
globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)),
                            removeItem: (k) => store.delete(k) };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { Session } = await import("../app/src/session.ts");
const { SF_CHOICES } = await import("../app/src/manifest.ts");
const { filmChanges, filmPackValues, presetValues, SF_PACK_FIELDS, SF_PRESETS, stockHash } = await import("../app/src/spektrafilm.ts");
const { makeClip } = await import("../app/src/CopySettings.tsx");
const { applyClip } = await import("../app/src/batchPaste.ts");
const { startEngine, stopEngine, request, requestTagged, invoke } = await import("./shim.mjs");

const binary = process.env.IMMAGE_FILM_ENGINE ?? join(root, "build/bin/darktable-engine");
const view = () => ({ width: 128, height: 128 });
const differs = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) sum += Math.abs(a[i] - b[i]);
  return sum / (a.length * 3 / 4);
};

// the pack, fetched once if it is missing; null when it cannot be
async function ensurePack() {
  let stocks = await invoke("spektra_stocks");
  if (stocks.pack) return stocks;
  const started = await invoke("spektra_fetch", { action: "start" });
  if (!started.started && started.state !== "running") return null;
  for (let i = 0; i < 600; i++) {
    const f = await invoke("spektra_fetch", { action: "status" });
    if (f.state === "failed") return null;
    if (f.state === "done") break;
    await new Promise((r) => setTimeout(r, 500));
  }
  stocks = await invoke("spektra_stocks");
  return stocks.pack ? stocks : null;
}

test("film simulation: stocks, on and back, and Export to Library", { timeout: 600000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "immage-film-"));
  startEngine(binary, join(dir, "runtime"));
  try {
    const stocks = await ensurePack();
    if (!stocks) { t.skip("no spektrafilm data pack, and it could not be downloaded"); return; }
    const films = stocks.stocks.filter((s) => !s.printing), papers = stocks.stocks.filter((s) => s.printing);
    assert.ok(films.length > 4 && papers.length > 2, "the pack lists films and papers");
    // the panel's hash must be the module's, or a preset names no stock
    for (const s of stocks.stocks) assert.equal(stockHash(s.stock), s.hash, `hash of ${s.stock}`);

    // Minimal linear-float PFM (non-LDR) so AgX runs ahead of Film Simulation.
    const path = join(dir, "photo.pfm");
    {
      const w = 96, h = 64;
      const head = Buffer.from(`PF\n${w} ${h}\n-1.0\n`, "ascii");
      const data = Buffer.alloc(w * h * 12);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 12;
        data.writeFloatLE(0.04 + 0.8 * (x / (w - 1)), o);
        data.writeFloatLE(0.04 + 0.8 * (y / (h - 1)), o + 4);
        data.writeFloatLE(0.04 + 0.8 * (1 - x / (w - 1)), o + 8);
      }
      writeFileSync(path, Buffer.concat([head, data]));
    }
    const { imgid } = await request({ cmd: "open", path });
    let s = await Session.open(path, imgid, view, () => {}, () => {}, true);
    await s.settled();
    s.endBaseline();
    const rgba = join(dir, "frame.rgba");
    const render = async () => {
      await s.settled();
      await request({ cmd: "render", width: 192, height: 128, rgba });
      return readFileSync(rgba);
    };
    const get = () => request({ cmd: "get", modules: { agx: [], sigmoid: [], exposure: ["exposure"],
                                                       spektrafilm: ["film_hash"] } });
    // AgX with Contrast and Exposure on, as a new raw photo in the app has
    s.setMany([["tm_mode", 1], ["exposure", 0.1], ["contrast", 20]]);
    const plain = await render();
    const tmOn = "agx";
    assert.ok((await get()).modules.agx.enabled, "the photo starts on AgX");

    // on, as the panel turns it on
    s.setMany([["sf_on", 1], ...Object.entries(SF_CHOICES)]);
    const gold = await render();
    let m = (await get()).modules;
    assert.ok(m.spektrafilm.enabled, "spektrafilm on");
    assert.ok(!m.agx.enabled && !m.sigmoid.enabled, "the tone mappers off");
    assert.ok(m.exposure.enabled, "exposure stays on");
    assert.ok(differs(plain, gold) > 2, "the simulation changes the photo (the pack is loaded)");

    // a stock by its hash renders that stock
    const portra = films.find((f) => f.stock === "kodak_portra_400") ?? films.find((f) => f.hash !== films[0].hash);
    s.setMany(filmChanges(stocks.stocks, s.values, portra));
    const other = await render();
    assert.equal((await get()).modules.spektrafilm.params.film_hash, portra.hash);
    assert.ok(differs(gold, other) > 0.5, "another film renders differently");
    // a preset sets every param, its stocks by hash
    const preset = SF_PRESETS.find((p) => p.name === "film|portrait");
    s.setMany(presetValues(preset));
    await render();
    assert.equal((await get()).modules.spektrafilm.params.film_hash, stockHash("kodak_portra_400"));

    // saved and opened again, the simulation and its tone mappers' settings hold
    await s.close();
    s = await Session.open(path, imgid, view, () => {}, () => {}, true);
    await s.settled();
    assert.equal(s.values.sf_on, 1, "opened again, it is a film simulation");
    assert.equal(s.values.sf_film_hash, stockHash("kodak_portra_400"));
    for (const [id, v] of Object.entries(SF_CHOICES)) assert.equal(s.values[id], v, `${id} on its film module`);

    // Export to Library: a positive with a neutral history
    const job = 301;
    await request({ cmd: "export_hold", job, imgids: [imgid] });
    const out = join(dir, "photo-film.tif");
    const exported = await requestTagged({ cmd: "export", job, imgid, out, format: "tiff", bpp: 32,
                                           positive_copy: true, history: false });
    await requestTagged({ cmd: "export_release", job });
    assert.equal(exported.path, out);
    assert.ok(readFileSync(out + ".xmp").length > 0, "the positive's neutral history is in its sidecar");

    // turned back, the tone mapper returns
    s.setMany([["sf_on", 0], ...Object.keys(SF_CHOICES).map((id) => [id, s.neutral[id]])]);
    await render();
    m = (await get()).modules;
    assert.ok(!m.spektrafilm.enabled, "spektrafilm off");
    assert.ok(m[tmOn].enabled, `${tmOn} back on`);
    await s.close();

    // the positive opens with nothing on that would apply the film twice
    await request({ cmd: "open", path: out });
    const pos = (await request({ cmd: "get", modules: { spektrafilm: [], agx: [], sigmoid: [] } })).modules;
    assert.ok(!pos.spektrafilm.enabled && !pos.agx.enabled && !pos.sigmoid.enabled, "the positive starts neutral");
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

const installedPack = process.env.IMMAGE_FILM_PACK;
test("film copy, preset and missing-pack fallback preserve native pack identity", {
  skip: installedPack ? false : "set IMMAGE_FILM_PACK to an installed data pack",
  timeout: 60000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-film-identity-"));
  const data = join(dir, "data");
  const packA = join(data, "darktable", "spektrafilm");
  const idA = 0xa1234567, idB = 0xfedc3210;
  const packB = join(packA, "packs", idB.toString(16));
  const install = (dest, identity) => {
    mkdirSync(dest, { recursive: true });
    for (const name of ["pack.json", "profiles", "spectra_lut.f32"]) cpSync(join(installedPack, name), join(dest, name), { recursive: true });
    const manifest = join(dest, "pack.json");
    const pack = JSON.parse(readFileSync(manifest, "utf8"));
    writeFileSync(manifest, JSON.stringify({ ...pack, pack_hash: identity.toString(16) }));
  };
  const photo = (name) => {
    const path = join(dir, `${name}.pfm`);
    const w = 96, h = 64;
    const pixels = Buffer.alloc(w * h * 12);
    for (let i = 0; i < w * h * 3; i++) pixels.writeFloatLE(0.2, i * 4);
    writeFileSync(path, Buffer.concat([Buffer.from(`PF\n${w} ${h}\n-1.0\n`), pixels]));
    return path;
  };
  const start = () => startEngine(binary, join(dir, "runtime"), null, { env: { XDG_DATA_HOME: data } });
  const open = async (path) => {
    const s = await Session.open(path, null, view, () => {}, () => {}, true);
    await s.settled();
    s.endBaseline();
    return s;
  };
  const native = async () => (await request({ cmd: "get", modules: { spektrafilm: SF_PACK_FIELDS } })).modules.spektrafilm.params;
  const stocks = async () => request({ cmd: "spektra_stocks" });
  const clip = (s) => makeClip(new Set(["film"]), s.values, undefined, []);
  const set = (s, values, explicit = false) => s.setMany(Object.entries(values), false, undefined, explicit);
  try {
    install(packA, idA);
    install(packB, idB);
    const removedProfile = "kodak_portra_400";
    rmSync(join(packB, "profiles", `${removedProfile}.json`));
    start();

    let s = await open(photo("converted"));
    set(s, { sf_on: 1 });
    await s.settled();
    await s.refreshFilmPackIdentity();
    const identityA = await native();
    assert.equal(identityA.pack_hash, idA, "ordinary conversion binds the default pack");
    assert.equal(clip(s).values.sf_pack_hash, idA);
    const identityB = { ...identityA, pack_hash: idB, upsampling_hash: identityA.lut_hash };
    set(s, filmPackValues(identityB), true);
    await s.settled();
    assert.equal((await stocks()).pack.dir, packB);
    assert.equal((await stocks()).stocks.some((stock) => stock.stock === removedProfile), false);
    set(s, { sf_exposure_ev: 0.5, sf_film_hash: stockHash("kodak_gold_200") });
    await s.settled();
    assert.deepEqual(await native(), identityB, "stock and slider edits keep all identity fields");
    const fromB = clip(s);
    assert.equal(fromB.values.sf_upsampling_hash, identityB.upsampling_hash);
    await s.close();

    const target = photo("target");
    s = await open(target);
    applyClip(s, fromB);
    await s.settled();
    assert.deepEqual(await native(), identityB);
    assert.equal((await stocks()).pack.dir, packB, "copy uses the source pack");
    await s.close();

    s = await open(target);
    assert.equal(s.values.sf_pack_hash, idB, "reopening preserves the pack in the editor");
    const preset = SF_PRESETS.find((item) => item.name === "film|portrait");
    set(s, Object.fromEntries(presetValues(preset)), true);
    await s.settled();
    const unbound = { lut_hash: 0, pack_hash: 0, upsampling_hash: 0 };
    assert.deepEqual(await native(), unbound, "a shipped preset resets pack and table identity");
    assert.equal((await stocks()).pack.dir, packA, "a shipped preset uses the default pack");
    const legacy = clip(s);
    await s.close();

    s = await open(photo("legacy-target"));
    applyClip(s, legacy);
    await s.settled();
    assert.deepEqual(await native(), unbound, "copying an unbound edit does not stamp the destination");
    await s.close();

    const fallback = photo("fallback");
    s = await open(fallback);
    applyClip(s, fromB);
    await s.settled();
    await s.close();
    await stopEngine();
    renameSync(packB, join(dir, "missing-pack"));
    start();
    s = await open(fallback);
    assert.equal((await stocks()).pack.dir, packA, "missing original uses available substitute");
    set(s, { sf_exposure_ev: 0.8 });
    await s.settled();
    assert.deepEqual(await native(), identityB, "fallback does not replace recorded identity");
    await s.close();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
