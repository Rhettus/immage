// SPDX-License-Identifier: GPL-3.0-or-later
// Regression test for #112: deleting, re-adding, and deleting again Simple's
// named instances in Advanced mode (B&W's Color calibration "bw" and Detail's
// Diffuse or sharpen "sharpen"), plus mask cards revived at the same priority.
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
    return {
      format: "module",
      source: transformSync(path, readFileSync(path, "utf8"), { jsx: { runtime: "automatic" } }).code,
      shortCircuit: true,
    };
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
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;

const { Session } = await import("../app/src/session.ts");
const { startEngine, stopEngine } = await import("./shim.mjs");

const view = () => ({ width: 128, height: 128 });
const engine = process.env.IMMAGE_TEST_ENGINE ?? join(root, "build/bin/darktable-engine");
process.env.OMP_NUM_THREADS = "2";

test("Advanced named instances can be deleted, re-added, and deleted again (#112)", { timeout: 120000 }, async (t) => {
  if (!existsSync(engine)) { t.skip(`no engine at ${engine}`); return; }
  const dir = mkdtempSync(join(tmpdir(), "immage-named-inst-"));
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
    const findNamed = (op, name) =>
      s.instances.find((i) => i.owner === null && i.op === op && i.hand_edited && i.name === name);

    const cases = [
      {
        label: "Color calibration bw",
        op: "channelmixerrgb",
        name: "bw",
        add: [["bw_mode", 1], ["mod_bw", 0]],
        offCheck: () => s.values.bw_mode === 0,
      },
      {
        label: "Diffuse or sharpen",
        op: "diffuse",
        name: "sharpen",
        add: [["mod_sharpening", 1], ["sharp_amount", 3]],
        offCheck: () => s.values.sharp_amount === 0,
      },
    ];

    for (const c of cases) {
      // 1. Activate
      s.setMany(c.add);
      await settle();
      let inst = findNamed(c.op, c.name);
      assert.ok(inst, `${c.label}: added on first activation`);

      // 2. First delete
      s.instanceAction({ action: "delete", op: c.op, priority: inst.priority });
      await settle();
      assert.equal(findNamed(c.op, c.name), undefined, `${c.label}: hidden after first delete`);
      assert.ok(c.offCheck(), `${c.label}: Simple state reads off after first delete`);

      // 3. Re-activate (revives the held instance at the same priority)
      const beforeReadd = s.instanceLayout();
      s.setMany(c.add);
      await settle();
      const revived = findNamed(c.op, c.name);
      assert.ok(revived, `${c.label}: added back after delete`);
      assert.equal(revived.priority, inst.priority, `${c.label}: revived at same priority`);

      // 4. Second delete (must not be ignored by stale instancesDeleted)
      const beforeDelete = s.instanceLayout();
      s.instanceAction({ action: "delete", op: c.op, priority: revived.priority });
      await settle();
      assert.equal(findNamed(c.op, c.name), undefined, `${c.label}: hidden after second delete`);
      assert.ok(c.offCheck(), `${c.label}: Simple state reads off after second delete`);

      // 4b. Undo the second delete as App's restore() does: the Simple
      // values go to the engine first and revive the instance, then the
      // restore follows; it must not be refused
      s.setMany(c.add);
      s.restoreInstances(beforeDelete);
      await settle();
      assert.ok(findNamed(c.op, c.name), `${c.label}: back after undoing the second delete`);
      s.instanceAction({ action: "delete", op: c.op, priority: revived.priority });
      await settle();
      assert.equal(findNamed(c.op, c.name), undefined, `${c.label}: hidden after deleting it again`);

      // 5. Third activation + undo via restoreInstances
      s.setMany(c.add);
      await settle();
      assert.ok(findNamed(c.op, c.name), `${c.label}: added back a third time`);
      s.restoreInstances(beforeReadd);
      await settle();
      assert.equal(findNamed(c.op, c.name), undefined, `${c.label}: undo after re-add deletes it again`);
    }

    // Mask card delete -> re-add -> delete again (revived at same priority)
    s.addMask("Sky", [{ type: "ellipse", x: 0.5, y: 0.5, rx: 0.3, ry: 0.3, angle: 0, feather: 0.2 }]);
    await settle();
    const findMaskInst = () => s.instances.find((i) => i.owner === "mask" && i.mask === "Sky" && i.op === "colorzones");
    s.addMaskModule("Sky", "colorzones");
    await settle();
    let mi = findMaskInst();
    assert.ok(mi, "mask module added");
    s.removeMaskModule("Sky", "colorzones");
    await settle();
    assert.equal(findMaskInst(), undefined, "mask module removed once");
    s.addMaskModule("Sky", "colorzones");
    await settle();
    mi = findMaskInst();
    assert.ok(mi, "mask module re-added");
    s.removeMaskModule("Sky", "colorzones");
    await settle();
    assert.equal(findMaskInst(), undefined, "mask module removed a second time");

    await s.close();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
