// SPDX-License-Identifier: GPL-3.0-or-later
// Advanced mask lifecycle through the actual Session and isolated headless engine.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
    if (spec.startsWith("@tauri-apps/") || spec === "@immporter/api") return next(shim, ctx);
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
const { startEngine, stopEngine, request } = await import("./shim.mjs");

const view = () => ({ width: 128, height: 128 });
const engine = process.env.IMMAGE_TEST_ENGINE ?? join(root, "build/bin/darktable-engine");

const { replaceMasks } = await import("../app/src/batchPaste.ts");
const { localFields } = await import("../app/src/manifest.ts");
process.env.OMP_NUM_THREADS = "2";

test("AgX readouts discard replies after editor activity or engine replacement", async () => {
  const { commands } = await import("../app/src/commands.ts");
  const original = commands.agxAutoInstance;
  const instance = { priority: 3, name: "Second AgX" };
  const levels = { black_ev: -8, white_ev: 2 };
  try {
    for (const change of ["none", "edit", "epoch", "abandon", "photo"]) {
      const session = new Session(view, () => {}, assert.fail);
      session.imgid = 7;
      let epoch = 1;
      session.readoutEpoch = () => epoch;
      let ready;
      let reply;
      const sent = new Promise((resolve) => { ready = resolve; });
      commands.agxAutoInstance = (...args) => {
        assert.deepEqual(args, [7, 3, "Second AgX", 1]);
        return new Promise((resolve) => {
          reply = resolve;
          ready();
        });
      };
      const result = session.agxAutoLevels(instance);
      await sent;
      if (change === "edit") session.flushEdits();
      if (change === "epoch") epoch++;
      if (change === "abandon") session.abandon();
      if (change === "photo") session.readoutEpoch = () => null;
      reply(levels);
      assert.deepEqual(await result, change === "none" ? levels : null, change);
    }
  } finally {
    commands.agxAutoInstance = original;
  }
});

test("Advanced mask Session lifecycle", { timeout: 300000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-mask-session-"));
  const errors = [];
  startEngine(engine, join(dir, "runtime"));
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    const open = async (advanced = true) => {
      const s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
      await s.settled();
      if (advanced) await s.loadInstances();
      s.endBaseline();
      return s;
    };
    let s = await open();
    const settle = async () => { await s.settled(); assert.deepEqual(errors, []); };
    const masks = async () => (await request({ cmd: "masks", fields: localFields() })).masks;
    const own = async (name, op) => (await request({ cmd: "instances" })).instances.find(i => i.mask === name && i.op === op);
    const params = async (name, op, fields) => {
      const i = await own(name, op);
      assert.ok(i, `${name}/${op} exists`);
      return (await request({ cmd: "get", modules: { [`${op}@${i.priority}`]: fields } })).modules[`${op}@${i.priority}`];
    };
    s.addMask("Sky", [{type:"ellipse", x:.5,y:.5,rx:.3,ry:.3,angle:0,feather:.2}]);
    await settle();
    s.addMaskModule("Sky", "colorzones");
    await settle();
    let i = await own("Sky", "colorzones");
    assert.ok(i, "Add module creates a mask-owned instance");
    await s.loadAdvanced("colorzones", i.priority, ["strength"]);
    s.setFields("colorzones", i.priority, { strength: .7 });
    await settle();
    assert.equal((await masks()).find(m=>m.name==="Sky").instances.colorzones.extra, true);
    assert.ok(s.masks.find(m=>m.name==="Sky").extra?.includes("colorzones"));
    assert.ok(Math.abs((await params("Sky", "colorzones", ["strength"])).params.strength-.7)<1e-5);

    s.setLocal("Sky", "l_contrast", 20);
    await settle();
    i = await own("Sky", "colorbalancergb");
    assert.ok(i);
    await s.loadAdvanced(i.op, i.priority, ["contrast", "chroma_global"]);
    s.setFields(i.op, i.priority, { chroma_global: .25, contrast: .1234567 });
    await settle();
    assert.ok(s.masks.find(m=>m.name==="Sky").extra?.includes("colorbalancergb"));
    s.setLocal("Sky", "l_exposure", 1.5);
    await settle();
    assert.ok(Math.abs((await params("Sky", "colorbalancergb", ["chroma_global"])).params.chroma_global-.25)<1e-5,
      "Simple slider preserves the unmapped card edit");
    assert.ok(Math.abs((await params("Sky", "colorbalancergb", ["contrast"])).params.contrast-.1234567)<1e-7,
      "the full card value is preserved without a Simple-slider round trip");
    s.setLocal("Sky", "l_saturation", 10); await settle();
    assert.ok(Math.abs((await params("Sky", "colorbalancergb", ["contrast"])).params.contrast-.1234567)<1e-7,
      "another Simple control on the same module preserves untouched Advanced fields");

    s.setLocalMany("Sky", [["l_cg_global_hue", 135], ["l_cg_global_sat", 42]]);
    await settle();
    const graded = (await params("Sky", "colorbalancergb", ["global_H", "global_C", "contrast"])).params;
    assert.equal(graded.global_H, 135);
    assert.ok(Math.abs(graded.global_C - .084) < 1e-7);
    assert.ok(Math.abs(graded.contrast - .1234567) < 1e-7,
      "the wheel batch preserves other edits on the same module");

    const snapshot = structuredClone(s.masks);
    for (const hide of [true,false]) {
      s.setHidden("Sky", hide); await settle();
      assert.equal((await own("Sky","colorzones")).enabled, !hide, "mask hide applies to advanced-only modules");
      assert.ok(Math.abs((await params("Sky", "colorbalancergb", ["contrast"])).params.contrast-.1234567)<1e-7,
        "mask visibility preserves exact advanced parameters");
    }
    s.showBefore(()=>false); await settle();
    assert.equal((await own("Sky","colorzones")).enabled,false);
    s.showBefore(null); await settle();
    assert.equal((await own("Sky","colorzones")).enabled,true);
    i = await own("Sky", "colorzones");
    s.setAdvancedEnabled(i.op, i.priority, false); await settle();
    s.setHidden("Sky", true); await settle();
    s.setHidden("Sky", false); await settle();
    assert.equal((await own("Sky", "colorzones")).enabled, false,
      "mask hide and unhide preserve a card switched off by the user");
    s.setAdvancedEnabled(i.op, i.priority, true); await settle();
    s.setLocal("Sky", "l_exposure", .75);
    const pendingSnapshot = structuredClone(s.masks);
    s.setLocal("Sky", "l_exposure", 1.25);
    await settle();
    replaceMasks(s, pendingSnapshot); await settle();
    assert.ok(Math.abs((await params("Sky", "exposure", ["exposure"])).params.exposure-.75)<1e-5,
      "undo preserves a local slider snapshot taken while its native write was pending");
    replaceMasks(s, snapshot); await settle();
    const beforeAdd = { masks: structuredClone(s.masks), instances: s.instanceLayout(), advanced: new Map(s.advanced) };
    s.addMaskModule("Sky", "bloom"); await settle();
    const afterAdd = { masks: structuredClone(s.masks), instances: s.instanceLayout(), advanced: new Map(s.advanced) };
    replaceMasks(s, beforeAdd.masks);
    s.restoreInstances(beforeAdd.instances);
    s.restoreAdvanced(beforeAdd.advanced);
    await settle();
    assert.equal(await own("Sky", "bloom"), undefined, "undo Add module removes the mask instance");
    replaceMasks(s, afterAdd.masks);
    s.restoreInstances(afterAdd.instances);
    s.restoreAdvanced(afterAdd.advanced);
    await settle();
    assert.ok(await own("Sky", "bloom"), "redo Add module restores the mask instance");
    replaceMasks(s, beforeAdd.masks);
    s.restoreInstances(beforeAdd.instances);
    s.restoreAdvanced(beforeAdd.advanced);
    await settle();
    s.duplicateMask("Sky","Copy",true); await settle();
    assert.ok(Math.abs((await params("Copy","colorzones",["strength"])).params.strength-.7)<1e-5,
      "duplicate preserves full advanced-only parameters");
    assert.ok(Math.abs((await params("Copy","colorbalancergb",["chroma_global"])).params.chroma_global-.25)<1e-5);
    s.renameMask("Copy","Cloud"); await settle();
    assert.ok(await own("Cloud","colorzones"));
    s.deleteMask("Cloud"); await settle();
    assert.equal(await own("Cloud","colorzones"),undefined);
    replaceMasks(s,snapshot); await settle();
    const cardSnapshot = new Map(s.advanced);
    const layoutSnapshot = s.instanceLayout();
    i = await own("Sky", "colorzones");
    s.resetAdvanced(i.op, i.priority); await settle();
    assert.equal((await params("Sky", "colorzones", ["strength"])).params.strength, 0,
      "card Reset restores darktable defaults");
    replaceMasks(s, snapshot);
    s.restoreInstances(layoutSnapshot);
    s.restoreAdvanced(cardSnapshot);
    await settle();
    assert.ok(Math.abs((await params("Sky", "colorzones", ["strength"])).params.strength-.7)<1e-5,
      "undo of card Reset restores its full parameters");
    s.resetMaskAdjustments("Sky"); await settle();
    replaceMasks(s,snapshot); await settle();
    assert.ok(Math.abs((await params("Sky","colorzones",["strength"])).params.strength-.7)<1e-5,
      "snapshot restoration preserves full advanced-only parameters");

    const beforeRemove = s.instanceLayout();
    s.removeMaskModule("Sky","colorzones"); await settle();
    assert.equal(await own("Sky","colorzones"),undefined);
    s.restoreInstances(beforeRemove); await settle();
    assert.ok(await own("Sky","colorzones"), "undo restores a removed mask module");
    s.removeMaskModule("Sky", "colorzones"); await settle();
    s.addMaskModule("Sky", "colorzones"); await settle();
    assert.ok(await own("Sky", "colorzones"), "a removed module can be added again");
    replaceMasks(s, snapshot); await settle();
    const copied = structuredClone(s.masks);
    await s.close();
    s = await open(false);
    assert.ok(Math.abs((await params("Sky","colorzones",["strength"])).params.strength-.7)<1e-5,
      "save and reopen retain advanced-only edits");
    assert.ok(s.masks.find(m=>m.name==="Sky").extra?.includes("colorbalancergb"));
    s.setHidden("Sky", true); await settle();
    s.setHidden("Sky", false); await settle();
    assert.ok(Math.abs((await params("Sky", "colorbalancergb", ["contrast"])).params.contrast-.1234567)<1e-7,
      "Simple mode preserves exact advanced edits after reopening");
    await s.close();
    const destination = join(dir, "destination.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), destination);
    s = await Session.open(destination, null, view, () => {}, e => errors.push(String(e)), true);
    await settle();
    replaceMasks(s, copied); await settle();
    assert.ok(Math.abs((await params("Sky", "colorzones", ["strength"])).params.strength-.7)<1e-5,
      "Copy Settings preserves advanced-only parameters on another photo");
    assert.ok(Math.abs((await params("Sky", "colorbalancergb", ["chroma_global"])).params.chroma_global-.25)<1e-5,
      "Copy Settings preserves unmapped parameters on another photo");
    s.addMask("Neutral", [{type:"ellipse", x:.3,y:.3,rx:.2,ry:.2,angle:0,feather:.2}]);
    await settle();
    s.addMaskModule("Neutral", "exposure"); await settle();
    assert.equal((await own("Neutral", "exposure")).enabled, true,
      "Add module enables a Simple-mapped module even before its first adjustment");
    i = await own("Neutral", "exposure");
    await s.loadAdvanced(i.op, i.priority, ["exposure", "black", "mode"]);
    assert.equal(s.advanced.get(`${i.op}#${i.priority}`).enabled, true);
    const preset = "_builtin_magic lantern defaults";
    assert.ok((await s.loadPresets(i.op, i.priority)).some((p) => p.name === preset && p.applicable));
    s.setHidden("Neutral", true); await settle();
    s.applyPreset(i.op, i.priority, preset); await settle();
    assert.equal(s.advanced.get(`${i.op}#${i.priority}`).params.mode, 1);
    assert.ok(s.masks.find((m) => m.name === "Neutral").extra?.includes("exposure"));
    assert.equal((await own("Neutral", "exposure")).enabled, false, "presets preserve hidden masks");
    s.setHidden("Neutral", false); await settle();
    assert.equal((await own("Neutral", "exposure")).enabled, true, "the card is still enabled after unhiding");
    assert.equal((await params("Neutral", "exposure", ["mode"])).params.mode, 1);
    const name = "Mask Exposure";
    const saved = (await s.loadPresets(i.op, i.priority, { action: "save", name })).find(p => p.name === name);
    assert.ok(saved?.active);
    s.applyPreset(i.op, i.priority, name); await settle();
    assert.equal((await own("Neutral", "exposure")).name, i.name);
    assert.equal((await own("Neutral", "exposure")).enabled, true);
    const remaining = await s.loadPresets(i.op, i.priority, { action: "delete", name, version: saved.version });
    assert.ok(!remaining.some(p => p.name === name));
    await s.close();
  } finally {
    await stopEngine();
    if (process.env.KEEP) console.log(dir); else rmSync(dir,{recursive:true,force:true});
  }
});

// a slider moved after Reset Mask Adjustments does what it does on a new mask:
// the same settings in the engine, and the same picture. alone, and beside a
// mask it shares its instance with; at once after the reset, and later
test("mask sliders work after Reset Mask Adjustments", { timeout: 300000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-mask-reset-"));
  const errors = [];
  startEngine(engine, join(dir, "runtime"));
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    const s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
    await s.settled();
    await s.loadInstances();
    s.endBaseline();
    const settle = async () => { await s.settled(); assert.deepEqual(errors, []); };
    const held = async (name) => Object.fromEntries(Object.entries((await request({ cmd: "masks", fields: localFields() })).masks
      .find((m) => m.name === name).instances).map(([op, i]) => [op, i.params]));
    const picture = async () => Buffer.from((await s.preview(256, {})).pixels);
    const apart = (a, b) => a.reduce((most, v, k) => Math.max(most, Math.abs(v - b[k])), 0);
    const shape = (x) => [{ type: "ellipse", x, y: .5, rx: .3, ry: .3, angle: 0, feather: .2 }];
    const SLIDERS = [["l_temp", 60], ["l_exposure", 1.5], ["l_contrast", 40], ["l_dehaze", 50]];
    for (const beside of [false, true]) {
      if (beside) { s.addMask("Other", shape(.7)); s.setLocalMany("Other", SLIDERS); await settle(); }
      for (const [id, value] of SLIDERS) {
        // a name of its own: the engine keeps a deleted mask's modules, off
        const name = `${id} ${beside}`;
        s.addMask(name, shape(.4)); await settle();
        const start = await picture();
        s.setLocal(name, id, value); await settle();
        const fresh = await picture(), params = await held(name);
        assert.ok(apart(start, fresh) > 3, `${id} changes the photo`);
        for (const wait of [true, false]) {
          const at = `${id}${beside ? ", beside another mask" : ""}${wait ? "" : ", moved at once"}`;
          s.resetMaskAdjustments(name);
          if (wait) { await settle(); assert.ok(apart(start, await picture()) <= 1, `${at}: the reset takes the change away`); }
          s.setLocal(name, id, value); await settle();
          assert.deepEqual(await held(name), params, `${at}: the modules' settings`);
          assert.ok(apart(fresh, await picture()) <= 1, `${at}: the picture`);
        }
        s.deleteMask(name); await settle();
      }
    }
    await s.close();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

// undo restores a mask's module states, which say the modules are off when
// they date from the reset
test("undo after Reset Mask Adjustments keeps the sliders moved before it", { timeout: 120000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-mask-undo-"));
  const errors = [];
  startEngine(engine, join(dir, "runtime"));
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    const s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
    await s.settled();
    await s.loadInstances();
    s.endBaseline();
    const settle = async () => { await s.settled(); assert.deepEqual(errors, []); };
    const picture = async () => Buffer.from((await s.preview(256, {})).pixels);
    const apart = (a, b) => a.reduce((most, v, k) => Math.max(most, Math.abs(v - b[k])), 0);
    s.addMask("A", [{ type: "ellipse", x: .4, y: .5, rx: .3, ry: .3, angle: 0, feather: .2 }]);
    s.setLocalMany("A", [["l_exposure", .5], ["l_temp", 40]]); await settle();
    s.resetMaskAdjustments("A"); await settle();
    const steps = [[await picture(), structuredClone(s.masks)]];
    for (const [id, v] of [["l_exposure", 1.5], ["l_temp", 60]]) {
      s.setLocal("A", id, v); await settle();
      steps.push([await picture(), structuredClone(s.masks)]);
    }
    assert.ok(apart(steps[1][0], steps[0][0]) > 3 && apart(steps[2][0], steps[1][0]) > 3);
    for (const k of [1, 0, 1, 2]) {
      replaceMasks(s, structuredClone(steps[k][1])); await settle();
      assert.ok(apart(steps[k][0], await picture()) <= 1, `step ${k}`);
    }
    // a module the user switched off stays off through undo
    s.setMaskModuleFlags("A", ["exposure"], []); await settle();
    const off = [await picture(), structuredClone(s.masks)];
    assert.ok(apart(off[0], steps[2][0]) > 3);
    replaceMasks(s, structuredClone(steps[2][1])); await settle();
    replaceMasks(s, off[1]); await settle();
    assert.ok(apart(off[0], await picture()) <= 1, "a module switched off");
    await s.close();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

// what Immage itself writes to a mask's modules is no Advanced edit, so a mask
// whose sliders are back at zero is not taken for a hidden one
test("a reopened mask shows its sliders' edits as its only ones", { timeout: 180000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-mask-reopen-"));
  const errors = [];
  startEngine(engine, join(dir, "runtime"));
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    const open = async () => {
      const s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
      await s.settled(); await s.loadInstances(); s.endBaseline();
      return s;
    };
    const settle = async (s) => { await s.settled(); assert.deepEqual(errors, []); };
    const picture = async (s) => Buffer.from((await s.preview(256, {})).pixels);
    const apart = (a, b) => a.reduce((most, v, k) => Math.max(most, Math.abs(v - b[k])), 0);
    const SLIDERS = [["l_exposure", 1], ["l_temp", 40], ["l_contrast", 20], ["l_dehaze", 20], ["l_highlights", -20],
                     ["l_texture", 20], ["l_noise", 20], ["l_sharpness", 1]];
    let s = await open();
    const plain = await picture(s);
    s.addMask("A", [{ type: "ellipse", x: .4, y: .5, rx: .3, ry: .3, angle: 0, feather: .2 }]);
    for (const [id] of SLIDERS) assert.ok(id in s.masks[0].values, id);
    s.setLocalMany("A", SLIDERS); await settle(s);
    await s.close(); s = await open();
    assert.deepEqual([s.masks[0].extra, s.masks[0].hidden, s.masks[0].values.l_exposure], [undefined, undefined, 1]);
    for (const how of ["zeroed", "reset"]) {
      if (how === "reset") s.resetMaskAdjustments("A"); else s.setLocalMany("A", SLIDERS.map(([id]) => [id, 0]));
      await settle(s);
      await s.close(); s = await open();
      assert.deepEqual([s.masks[0].extra, s.masks[0].hidden], [undefined, undefined], how);
      assert.ok(apart(plain, await picture(s)) <= 1, how);
      s.setLocalMany("A", SLIDERS); await settle(s);
      assert.ok(apart(plain, await picture(s)) > 3, `${how}: the sliders work after reopening`);
    }
    // an edit of the user's own in one of those modules still counts, on or off
    const i = (await request({ cmd: "instances" })).instances.find((x) => x.op === "exposure" && x.mask === "A");
    await request({ cmd: "set", op: "exposure", priority: i.priority, params: { compensate_hilite_pres: 1 } });
    await s.close(); s = await open();
    assert.deepEqual(s.masks[0].extra, ["exposure"]);
    await s.close();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("abandoned Session ignores teardown calls without touching the engine", async () => {
  const s = new Session(view, () => {}, () => {}, true);
  assert.equal(s.abandoned, false);
  s.abandon();
  assert.equal(s.abandoned, true);
  await s.refreshMaskStates();
  assert.deepEqual(await s.copyAdvanced(), []);
  await s.close();
});

test("Retouch preserves shapes across pending Basic edits and history crossings", { timeout: 120000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-retouch-session-"));
  const errors = [];
  startEngine(engine, join(dir, "runtime"));
  let s;
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
    await s.settled();
    s.endBaseline();
    const circle = { type: "circle", mode: "heal", form_id: 12345,
      x: .3, y: .4, r: .02, sx: .35, sy: .45, feather: .5, opacity: 1 };
    const other = { ...circle, mode: "clone", form_id: 12346, x: .65, sx: .61 };
    s.setSpots([circle, other]);
    await s.settled();
    await s.loadAdvanced("retouch", 0, ["num_scales", "shape_scales"]);
    const field = `shape_scale:${circle.form_id}`;
    s.setFields("retouch", 0, { num_scales: 3, [field]: 2 });
    await s.settled();
    assert.deepEqual(s.spots.map((spot) => spot.form_id), [other.form_id]);

    s.setFields("retouch", 0, { [field]: 0 }, true);
    const before = { spots: s.spots, revision: s.spotsRevision, presence: s.spotPresence };
    s.setSpots([{ ...s.spots[0], opacity: .75 }]);
    const after = { spots: s.spots, revision: s.spotsRevision, presence: s.spotPresence };
    await s.settled();
    assert.deepEqual(s.spots.map((spot) => spot.form_id), [circle.form_id, other.form_id]);
    assert.equal(s.spots[1].opacity, .75);
    s.setSpots(before.spots, before);
    await s.settled();
    assert.deepEqual(s.spots.map((spot) => spot.form_id), [circle.form_id, other.form_id]);
    assert.equal(s.spots[1].opacity, 1);
    s.setSpots(after.spots, after);
    await s.settled();
    assert.deepEqual(s.spots.map((spot) => spot.form_id), [circle.form_id, other.form_id]);
    assert.equal(s.spots[1].opacity, .75);

    const original = s.historyAdvanced();
    s.setFields("retouch", 0, { [field]: 2 });
    await s.settled();
    const detail = s.historyAdvanced();
    s.setFields("retouch", 0, { [field]: 0 });
    await s.settled();
    const beforeDelete = { spots: s.spots, revision: s.spotsRevision, presence: s.spotPresence };
    s.setSpots(s.spots.filter((spot) => spot.form_id !== circle.form_id));
    await s.settled();
    assert.equal(field in s.advanced.get("retouch#0").params, false);

    // Restore the Basic spot and then the detail assignment before the pump
    // has refreshed the Advanced card with the recreated ID.
    s.setSpots(beforeDelete.spots, beforeDelete);
    const restored = s.historyAdvanced();
    assert.equal(restored.get("retouch#0").params[field], 0);
    s.restoreAdvanced(detail, new Set(), false);
    await s.settled();
    assert.equal(s.advanced.get("retouch#0").params[field], 2);
    assert.deepEqual(s.spots.map((spot) => spot.form_id), [other.form_id]);

    s.restoreAdvanced(restored, new Set(), false);
    await s.settled();
    assert.deepEqual(new Set(s.spots.map((spot) => spot.form_id)), new Set([circle.form_id, other.form_id]));

    // Block the pump behind a preceding Advanced write so the Basic update
    // and the outgoing layer move are both queued at its next iteration.
    s.setFields("retouch", 0, { num_scales: 4 });
    s.setSpots(s.spots.map((spot) => spot.form_id === circle.form_id ? { ...spot, r: .04 } : spot));
    s.setFields("retouch", 0, { [field]: 2 });
    await s.settled();
    assert.deepEqual(s.spots.map((spot) => spot.form_id), [other.form_id]);
    s.restoreAdvanced(original, new Set(), false);
    await s.settled();
    assert.ok(Math.abs(s.spots.find((spot) => spot.form_id === circle.form_id).r - .04) < 1e-6);

    s.setSpots(s.spots.filter((spot) => spot.form_id !== circle.form_id));
    await s.settled();
    s.setFields("retouch", 0, { num_scales: 4 });
    s.setSpots(beforeDelete.spots, beforeDelete);
    s.restoreAdvanced(detail, new Set(), false);
    s.restoreAdvanced(restored, new Set(), false);
    await s.settled();
    assert.equal(s.advanced.get("retouch#0").params[field], 0);

    const otherField = `shape_scale:${other.form_id}`;
    s.setFields("retouch", 0, { [otherField]: 2 });
    await s.settled();
    s.setFields("retouch", 0, { num_scales: 4 });
    s.setSpots([{ ...circle, r: .06 }, { ...other, opacity: .5 }]);
    s.setFields("retouch", 0, { [field]: 2, [otherField]: 0 });
    await s.settled();
    assert.deepEqual(s.spots.map((spot) => [spot.form_id, spot.opacity]), [[other.form_id, .5]]);
    s.setFields("retouch", 0, { [field]: 0 });
    await s.settled();
    assert.ok(Math.abs(s.spots.find((spot) => spot.form_id === circle.form_id).r - .06) < 1e-6);
    assert.deepEqual(errors, []);
  } finally {
    s?.abandon();
    stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
