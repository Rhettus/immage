// SPDX-License-Identifier: GPL-3.0-or-later
// Custom HSL on a mask follows the mask's eye and the Before view (#114), and
// its Invert, Opacity and Refine, through the actual Session and an isolated headless engine.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(new URL("../app/package.json", import.meta.url));
const { transformSync } = await import(require.resolve("rolldown/experimental"));
const shim = new URL("./shim.mjs", import.meta.url).href;
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith("file:") || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: "module", source: transformSync(path, readFileSync(path, "utf8"), { jsx: { runtime: "automatic" } }).code,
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

process.env.OMP_NUM_THREADS = "2";
process.env.OMP_NUM_THREADS = "2";

test("mask eye and Before view switch a mask's custom HSL off and back", { timeout: 300000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-hsl-mask-"));
  const errors = [];
  let s;
  startEngine(engine, join(dir, "runtime"));
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
    await s.settled();
    s.endBaseline();
    const settle = async () => { await s.settled(); assert.deepEqual(errors, []); };
    // the mask's custom HSL instances that are on
    const on = async () => (await request({ cmd: "instances" })).instances
      .filter((i) => i.mask === "Sky" && i.op === "colorbalancergb" && i.enabled).length;
    const colors = async () => (await request({ cmd: "hsl_custom", mask: "Sky" })).colors;

    s.addMask("Sky", [{ type: "ellipse", x: .5, y: .5, rx: .3, ry: .3, angle: 0, feather: .2 }]);
    await settle();
    const color = { id: 1, ucsHue: .6, fulcrum: .18, hue: 0, saturation: 40, lightness: 20, uniformity: 0, hidden: false,
                    range: { type: "color", hue: .6, width: .04, feather: .04, chroma: .002 } };
    s.setCustomHsl([color], "Sky");
    await settle();
    assert.equal(await on(), 1, "the custom color is applied");

    s.setHidden("Sky", true); await settle();
    assert.equal(await on(), 0, "hiding the mask switches its custom HSL off");
    assert.ok(Math.abs((await colors())[0].saturation - 40) < 1e-4, "the color's settings are kept while hidden");
    assert.equal(s.masks.find((m) => m.name === "Sky").customHsl[0].hidden, false, "the page keeps the color shown");
    s.setHidden("Sky", false); await settle();
    assert.equal(await on(), 1, "showing the mask brings the custom HSL back");

    s.showBefore(() => false); await settle();
    assert.equal(await on(), 0, "the Before view switches the mask's custom HSL off");
    s.showBefore(null); await settle();
    assert.equal(await on(), 1, "leaving the Before view brings it back");

    // a color the user hid stays hidden through the mask's eye
    s.setCustomHsl([{ ...color, hidden: true }], "Sky"); await settle();
    s.setHidden("Sky", true); await settle();
    s.setHidden("Sky", false); await settle();
    assert.equal(await on(), 0);
    assert.equal(s.masks.find((m) => m.name === "Sky").customHsl[0].hidden, true);
  } finally {
    await s?.close?.();
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a mask's custom HSL follows its Invert, Opacity and Refine", { timeout: 300000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-hsl-mask-"));
  const errors = [];
  let s;
  startEngine(engine, join(dir, "runtime"));
  try {
    const path = join(dir, "photo.jpg");
    copyFileSync(join(root, "app/sample/stairs-to-mountain.jpg"), path);
    s = await Session.open(path, null, view, () => {}, (e) => errors.push(String(e)), true);
    await s.settled();
    s.endBaseline();
    const settle = async () => { await s.settled(); assert.deepEqual(errors, []); };
    // as the mask reads back with nothing but its custom color to read from,
    // which is what reopening the photo shows
    const sky = async () => (await request({ cmd: "masks" })).masks.find((m) => m.name === "Sky");

    s.addMask("Sky", [{ type: "ellipse", x: .5, y: .5, rx: .3, ry: .3, angle: 0, feather: .2 }]);
    await settle();
    s.setCustomHsl([{ id: 1, ucsHue: .6, fulcrum: .18, hue: 0, saturation: 40, lightness: 20, uniformity: 0,
                      hidden: false, range: { type: "color", hue: .6, width: .04, feather: .04, chroma: .002 } }], "Sky");
    await settle();
    assert.deepEqual(Object.keys((await sky()).instances), [], "the custom color is the mask's only adjustment");

    s.setInvert("Sky", true); await settle();
    assert.equal((await sky()).invert, true, "Invert reaches the custom color");
    s.setOpacity("Sky", 40); await settle();
    assert.equal((await sky()).opacity, 40, "Opacity reaches the custom color");
    s.setRefine("Sky", { feather: 12, blur: 3, detail: .25, contrast: .5 }); await settle();
    assert.deepEqual((await sky()).refine, { feather: 12, blur: 3, detail: .25, contrast: .5 },
                     "Refine reaches the custom color");
    s.setInvert("Sky", false); await settle();
    assert.equal((await sky()).invert, false, "and so does turning Invert off");
  } finally {
    await s?.close?.();
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
