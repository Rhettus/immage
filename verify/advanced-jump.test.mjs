// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for Command/Ctrl+click jump resolution (app/src/advancedJump.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec)) {
      for (const ext of [".ts", ".tsx"]) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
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

const { resolveGlobalJump, resolveMaskJump } = await import("../app/src/advancedJump.ts");

const inst = (overrides = {}) => ({
  op: "exposure",
  priority: 0,
  name: "",
  hand_edited: false,
  label: "",
  enabled: false,
  default_enabled: false,
  changed: false,
  copyable: true,
  masked: false,
  switchable: true,
  in_history: false,
  iop_order: 10,
  owner: null,
  mask: null,
  ...overrides,
});

const emptySet = new Set();

test("resolveGlobalJump: enabled, in_history, cardsShown, pinned, and untouched", () => {
  const base = {
    moduleOp: "exposure",
    preferredGroup: "basic",
    cardsShown: emptySet,
    pinned: emptySet,
    toneMappable: true,
  };

  // Untouched module returns null
  assert.equal(resolveGlobalJump({ ...base, instances: [inst()] }), null);

  // Enabled module jumps
  assert.deepEqual(
    resolveGlobalJump({ ...base, instances: [inst({ enabled: true })] }),
    { group: "basic", op: "exposure", priority: 0 },
  );

  // in_history module jumps even when currently disabled
  assert.deepEqual(
    resolveGlobalJump({ ...base, instances: [inst({ in_history: true })] }),
    { group: "basic", op: "exposure", priority: 0 },
  );

  // cardsShown module jumps even when disabled and not in history
  assert.deepEqual(
    resolveGlobalJump({ ...base, instances: [inst()], cardsShown: new Set(["exposure#0"]) }),
    { group: "basic", op: "exposure", priority: 0 },
  );

  // Pinned module jumps when priority === 0 and switchable
  assert.deepEqual(
    resolveGlobalJump({ ...base, instances: [inst()], pinned: new Set(["basic:exposure"]) }),
    { group: "basic", op: "exposure", priority: 0 },
  );

  // Pinned module with switchable === false does not jump
  assert.equal(
    resolveGlobalJump({ ...base, instances: [inst({ switchable: false })], pinned: new Set(["basic:exposure"]) }),
    null,
  );

  // Pinned non-raw tone mapper does not jump when toneMappable is false
  assert.equal(
    resolveGlobalJump({
      moduleOp: "agx",
      preferredGroup: "basic",
      instances: [inst({ op: "agx" })],
      cardsShown: emptySet,
      pinned: new Set(["basic:agx"]),
      toneMappable: false,
    }),
    null,
  );

  // Missing moduleOp or missing layout returns null
  assert.equal(resolveGlobalJump({ ...base, moduleOp: undefined, instances: [inst({ enabled: true })] }), null);
  assert.equal(resolveGlobalJump({ ...base, moduleOp: "nonexistent_op", instances: [inst({ op: "nonexistent_op", enabled: true })] }), null);
});

test("resolveGlobalJump: named instances and unnamed layout fallbacks", () => {
  // channelmixerrgb#bw resolves to bw group only when the named instance exists
  const globalCm = inst({ op: "channelmixerrgb", priority: 0, enabled: true });
  assert.equal(
    resolveGlobalJump({
      moduleOp: "channelmixerrgb#bw",
      preferredGroup: "bw",
      instances: [globalCm],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    null,
  );

  const bwInst = inst({ op: "channelmixerrgb", priority: 1, name: "bw", hand_edited: true, enabled: true });
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "channelmixerrgb#bw",
      preferredGroup: "bw",
      instances: [globalCm, bwInst],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "bw", op: "channelmixerrgb", priority: 1 },
  );

  // Global channelmixerrgb ignores the named "bw" instance
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "channelmixerrgb",
      preferredGroup: "basic",
      instances: [bwInst, globalCm],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "basic", op: "channelmixerrgb", priority: 0 },
  );

  // diffuse#sharpen resolves to detail group
  const sharpenInst = inst({ op: "diffuse", priority: 2, name: "sharpen", hand_edited: true, enabled: true });
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "diffuse#sharpen",
      preferredGroup: "detail",
      instances: [inst({ op: "diffuse", priority: 0, enabled: true }), sharpenInst],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "detail", op: "diffuse", priority: 2 },
  );

  // Fallback for named instances without a dedicated named layout (e.g. exposure#compensation)
  const exp0 = inst({ op: "exposure", priority: 0, enabled: true });
  const expComp = inst({ op: "exposure", priority: 1, name: "compensation", hand_edited: true, enabled: true });
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "exposure#compensation",
      preferredGroup: "basic",
      instances: [exp0, expComp],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "basic", op: "exposure", priority: 1 },
  );
  // Missing compensation instance returns null even when exposure#0 is enabled
  assert.equal(
    resolveGlobalJump({
      moduleOp: "exposure#compensation",
      preferredGroup: "basic",
      instances: [exp0],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    null,
  );
});

test("resolveGlobalJump: multi-group ops prefer preferredGroup and fall back", () => {
  const cbrgb = inst({ op: "colorbalancergb", priority: 0, enabled: true });
  const cbrgbDup = inst({ op: "colorbalancergb", priority: 1, name: "extra", hand_edited: true, enabled: true });

  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "colorbalancergb",
      preferredGroup: "basic",
      instances: [cbrgbDup, cbrgb],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "basic", op: "colorbalancergb", priority: 0 },
  );

  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "colorbalancergb",
      preferredGroup: "colorgrading",
      instances: [cbrgbDup, cbrgb],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "colorgrading", op: "colorbalancergb", priority: 0 },
  );

  // Falls back to first matching unnamed layout (basic) if preferredGroup has no layout for the op
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "colorbalancergb",
      preferredGroup: "hsl",
      instances: [cbrgb],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "basic", op: "colorbalancergb", priority: 0 },
  );
});

test("resolveGlobalJump: tone mapper family hidden when another tone mapper is enabled", () => {
  const agxOn = inst({ op: "agx", priority: 0, enabled: true });
  const sigmoidHist = inst({ op: "sigmoid", priority: 0, enabled: false, in_history: true });

  // sigmoid is in_history, but agx is enabled -> sigmoid card is hidden in Advanced
  assert.equal(
    resolveGlobalJump({
      moduleOp: "sigmoid",
      preferredGroup: "basic",
      instances: [agxOn, sigmoidHist],
      cardsShown: emptySet,
      pinned: new Set(["basic:sigmoid"]),
      toneMappable: true,
    }),
    null,
  );

  // When agx is off too, sigmoid in_history is shown
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "sigmoid",
      preferredGroup: "basic",
      instances: [inst({ op: "agx", enabled: false }), sigmoidHist],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "basic", op: "sigmoid", priority: 0 },
  );

  // When both agx and sigmoid are enabled, sigmoid is shown
  assert.deepEqual(
    resolveGlobalJump({
      moduleOp: "sigmoid",
      preferredGroup: "basic",
      instances: [agxOn, inst({ op: "sigmoid", priority: 0, enabled: true })],
      cardsShown: emptySet,
      pinned: emptySet,
      toneMappable: true,
    }),
    { group: "basic", op: "sigmoid", priority: 0 },
  );
});

test("resolveMaskJump: owned, untouched, tagged, and other masks", () => {
  const globalExp = inst({ op: "exposure", priority: 0, owner: null, enabled: true });
  const mask0Exp = inst({ op: "exposure", priority: 3, owner: "mask", mask: "mask0", name: "mask0", enabled: true });
  const mask1Exp = inst({ op: "exposure", priority: 4, owner: "mask", mask: "mask1", name: "mask1", enabled: true });
  const mask0Sharpen = inst({ op: "diffuse", priority: 5, owner: "mask", mask: "mask0", name: "mask0#sharpen", enabled: true });
  const mask0Texture = inst({ op: "diffuse", priority: 6, owner: "mask", mask: "mask0", name: "mask0", enabled: true });
  const instances = [globalExp, mask0Exp, mask1Exp, mask0Sharpen, mask0Texture];

  // Owned mask instance found
  assert.deepEqual(
    resolveMaskJump({ moduleOp: "exposure", maskName: "mask0", instances }),
    { mask: "mask0", op: "exposure", priority: 3 },
  );

  // Untouched mask module returns null
  assert.equal(
    resolveMaskJump({ moduleOp: "colorbalancergb", maskName: "mask0", instances }),
    null,
  );

  // Tagged mask instance (diffuse#sharpen)
  assert.deepEqual(
    resolveMaskJump({ moduleOp: "diffuse#sharpen", maskName: "mask0", instances }),
    { mask: "mask0", op: "diffuse", priority: 5 },
  );

  // Untapped diffuse on mask0 still matches diffuse without tag
  assert.deepEqual(
    resolveMaskJump({ moduleOp: "diffuse", maskName: "mask0", instances }),
    { mask: "mask0", op: "diffuse", priority: 6 },
  );

  // Different mask ignored
  assert.equal(
    resolveMaskJump({ moduleOp: "diffuse#sharpen", maskName: "mask1", instances }),
    null,
  );
  assert.deepEqual(
    resolveMaskJump({ moduleOp: "exposure", maskName: "mask1", instances }),
    { mask: "mask1", op: "exposure", priority: 4 },
  );

  // Missing moduleOp or maskName returns null
  assert.equal(resolveMaskJump({ moduleOp: undefined, maskName: "mask0", instances }), null);
  assert.equal(resolveMaskJump({ moduleOp: "exposure", maskName: null, instances }), null);
});
