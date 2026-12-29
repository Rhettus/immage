// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The film packs a user adds (engine/film.c, spektra_packs; app/src/filmPacksModel.ts):
// which one new edits use, and that switching leaves edited photos alone.
// The first tests need no engine. The last runs the app's Session on the
// engine with packs made from darktable's own, given in IMMAGE_FILM_PACK or
// found in its data folder; nothing outside a temporary folder is written.
//   node --test verify/film-packs.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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
const { availablePresets, packIdentityValues, presetValues, SF_PACK_FIELDS, SF_PRESETS, stockHash } = await import("../app/src/spektrafilm.ts");
const { missingStocks, packErrorKey, packSiteUrl, PACK_SITE, photoPack } = await import("../app/src/filmPacksModel.ts");
const { startEngine, stopEngine, request, invoke } = await import("./shim.mjs");

const own = { id: "aaaaaaaa", dir: "/own", added: false, extra: false, current: false, stocks: ["kodak_gold_200", "kodak_2383"] };
const more = { id: "bbbbbbbb", dir: "/more", added: true, extra: true, current: true, stocks: ["ilford_hp5_plus", "kodak_2383"] };
const list = { folder: "/", chosen: "bbbbbbbb", current: { dir: "/more", pack_hash: 1, lut_hash: 2 }, packs: [own, more] };

test("the site opens with darktable's stocks and the chosen pack's ticked", () => {
  assert.equal(packSiteUrl(list), `${PACK_SITE}?pick=ilford_hp5_plus,kodak_2383,kodak_gold_200`);
  assert.equal(packSiteUrl({ ...list, chosen: "" }), `${PACK_SITE}?pick=kodak_2383,kodak_gold_200`);
  assert.equal(packSiteUrl({ ...list, chosen: "", packs: [] }), PACK_SITE);
  assert.equal(packSiteUrl(null), PACK_SITE);
});

test("a pack names the stocks of darktable's it lacks, and what the open photo can do", () => {
  assert.deepEqual(missingStocks(list, more), ["kodak_gold_200"]);
  assert.equal(photoPack(list, "/more", ["ilford_hp5_plus"]), "same");
  assert.equal(photoPack(list, undefined, []), "same");
  assert.equal(photoPack(list, "/own", ["kodak_gold_200", undefined]), "lacks");
  assert.equal(photoPack(list, "/own", ["ilford_hp5_plus", "kodak_2383"]), "canUse");
});

test("the presets offered are those whose films the pack has", () => {
  assert.equal(availablePresets({ pack: null, stocks: [] }), SF_PRESETS);
  const only = availablePresets({ pack: null, stocks: [], shipped_presets: false,
                                  default_pack: { ...list.current, stocks: ["kodak_portra_400", "kodak_endura_premier"] } });
  assert.deepEqual(only.map((p) => p.name), ["film|portrait", "film|portrait contrast"]);
  assert.deepEqual(availablePresets({ pack: null, stocks: [], shipped_presets: false }), []);
});

test("every error code of film_packs.rs has its text", () => {
  const rust = readFileSync(join(root, "app/src-tauri/src/film_packs.rs"), "utf8");
  const codes = [...rust.matchAll(/^const [A-Z_]+: &str = "([a-zA-Z]+)";/gm)].map((m) => m[1]);
  const en = JSON.parse(readFileSync(join(root, "app/src/locales/en.json"), "utf8"));
  assert.ok(codes.length >= 6);
  for (const code of codes) {
    assert.equal(packErrorKey(code), `fields.filmPacks.error.${code}`);
    assert.ok(en[packErrorKey(code)], code);
  }
  assert.equal(packErrorKey("/x: permission denied"), "fields.filmPacks.error.other");
});

const binary = process.env.IMMAGE_FILM_ENGINE ?? join(root, "build/bin/darktable-engine");
const shared = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "darktable/spektrafilm/packs");
const source = process.env.IMMAGE_FILM_PACK
  ?? (existsSync(shared) ? readdirSync(shared).map((d) => join(shared, d)).find((d) => existsSync(join(d, "profiles/kodak_gold_200.json"))) : undefined);
test("switching packs changes new edits and leaves edited photos alone", {
  skip: !existsSync(binary) ? "no engine built" : source ? false : "no film data pack; set IMMAGE_FILM_PACK", timeout: 120000,
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-film-packs-")), data = join(dir, "data");
  const packs = join(data, "darktable/spektrafilm/packs");
  // darktable's pack, published, and one added with a film of its own
  const install = (id, added) => {
    const to = join(packs, id);
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(source)) cpSync(join(source, name), join(to, name), { recursive: true });
    const pack = JSON.parse(readFileSync(join(to, "pack.json"), "utf8"));
    writeFileSync(join(to, "pack.json"), JSON.stringify({ ...pack, pack_hash: id }));
    if (!added) return;
    const film = JSON.parse(readFileSync(join(to, "profiles/kodak_portra_400.json"), "utf8"));
    film.info = { ...film.info, stock: "test_film", name: "Test Film" };
    writeFileSync(join(to, "profiles/test_film.json"), JSON.stringify(film));
    rmSync(join(to, "profiles/kodak_kodachrome_64.json"));
    writeFileSync(join(to, "immage-pack.json"), "{}");
  };
  const A = "a1234567", B = "0edc3210";
  const config = join(dir, "runtime/config");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "darktablerc"), `plugins/darkroom/spektrafilm/published_packs=${A}\n`);
  const start = (filmPack = null) => startEngine(binary, join(dir, "runtime"), null, { env: { XDG_DATA_HOME: data }, filmPack });
  const photo = (name) => {
    const path = join(dir, `${name}.pfm`), w = 96, h = 64, px = Buffer.alloc(w * h * 12);
    for (let i = 0; i < w * h * 3; i++) px.writeFloatLE(0.05 + 0.5 * ((i % 97) / 97), i * 4);
    writeFileSync(path, Buffer.concat([Buffer.from(`PF\n${w} ${h}\n-1.0\n`), px]));
    return path;
  };
  const open = async (path) => {
    const s = await Session.open(path, null, () => ({ width: 96, height: 64 }), () => {}, () => {}, true);
    await s.settled();
    s.endBaseline();
    return s;
  };
  const rgba = join(dir, "frame.rgba");
  const render = async (s) => {
    await s.settled();
    await request({ cmd: "render", width: 96, height: 64, rgba });
    return readFileSync(rgba);
  };
  const native = async () => (await request({ cmd: "get", modules: { spektrafilm: SF_PACK_FIELDS } })).modules.spektrafilm.params;
  const packsNow = (pick) => invoke("film_packs", { pick: pick ?? null });
  const names = async () => new Set((await invoke("spektra_stocks")).stocks.map((x) => x.stock));
  try {
    install(A, false);
    install(B, true);
    start();
    let now = await packsNow();
    assert.equal(now.chosen, "");
    assert.equal(now.current.dir, join(packs, A), "darktable's pack until another is chosen");
    assert.deepEqual(now.packs.map((p) => [p.id, p.added, p.extra, p.current]).sort(), [[B, true, true, false], [A, false, false, true]]);
    assert.deepEqual(missingStocks(now, now.packs.find((p) => p.id === B)), ["kodak_kodachrome_64"]);
    for (const bad of ["ffffffff", "../a", "A1234567"]) await assert.rejects(packsNow(bad), /not installed/);

    // a preset records the pack it starts on
    const before = photo("before"), preset = SF_PRESETS.find((p) => p.name === "film|portrait");
    let s = await open(before);
    const stocks = await invoke("spektra_stocks");
    assert.equal(stocks.shipped_presets, true);
    s.setMany([["sf_on", 1], ...presetValues(preset, stocks.default_pack), ...Object.entries(SF_CHOICES)], false, undefined, true);
    const look = await render(s);
    const bound = await native();
    assert.equal(bound.pack_hash, parseInt(A, 16));
    s.setMany(presetValues(preset), false, undefined, true);
    assert.deepEqual(await render(s), look, "it renders as darktable's unbound preset does");
    s.setMany(packIdentityValues(stocks.default_pack), false, undefined, true);
    await s.settled();
    await s.close();

    // the added pack: new edits get its film, and the edited photo keeps its pack
    now = await packsNow(B);
    assert.equal(now.chosen, B);
    assert.equal(now.current.dir, join(packs, B));
    s = await open(before);
    assert.deepEqual(await render(s), look, "an edited photo does not change");
    assert.ok(!(await names()).has("test_film"), "its lists stay its own pack's");
    s.setMany(packIdentityValues(now.current), false, undefined, true);
    await s.settled();
    assert.equal((await native()).pack_hash, parseInt(B, 16), "moved to the new pack when asked");
    assert.ok((await names()).has("test_film"));
    await s.close();
    const after = photo("after");
    s = await open(after);
    const list = await invoke("spektra_stocks");
    assert.equal(list.shipped_presets, false);
    const offered = availablePresets(list).map((p) => p.name);
    assert.ok(offered.includes("film|portrait") && !offered.includes("look|skodachrome"));
    s.setMany([["sf_on", 1], ["sf_film_hash", stockHash("test_film")], ...Object.entries(SF_CHOICES)]);
    const film = await render(s);
    await s.settled();
    assert.equal((await native()).pack_hash, parseInt(B, 16));
    await s.close();

    // back to darktable's, at once
    now = await packsNow("");
    assert.equal(now.current.dir, join(packs, A));
    s = await open(after);
    assert.deepEqual(await render(s), film, "its own pack still renders it");
    await s.close();
    await stopEngine();

    // as the app starts the engine; a later choice still wins
    start(B);
    assert.equal((await packsNow()).current.dir, join(packs, B));
    assert.equal((await packsNow("")).current.dir, join(packs, A));
    await stopEngine();
    // a pack removed while chosen falls back to darktable's
    rmSync(join(packs, B), { recursive: true });
    start(B);
    now = await packsNow();
    assert.equal(now.current.dir, join(packs, A));
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
