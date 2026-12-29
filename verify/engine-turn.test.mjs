// SPDX-License-Identifier: GPL-3.0-or-later
// One queue for the engine's open photo (app/src/engineTurn.ts), and App.tsx's use of it, read from its source.
//   node --test verify/engine-turn.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { EngineTurns } from "../app/src/engineTurn.ts";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// an engine with one photo open, whose requests name none
const engine = () => {
  let open = null;
  return {
    open: async (p) => { await wait(5); open = p; },
    read: async () => { await wait(5); return open; },
    get photo() { return open; },
  };
};

test("a copy, a batch and opens asked for at once each see their own photo", async () => {
  const e = engine(), turns = new EngineTurns(), seen = [];
  const use = (p) => turns.run(async () => {
    await e.open(p);
    for (let i = 0; i < 3; i++) seen.push([p, await e.read()]);
  });
  await Promise.all([use("copied"), use("opened"), use("pasted"), use("opened again")]);
  assert.equal(seen.length, 12);
  for (const [asked, got] of seen) assert.equal(got, asked);
  assert.equal(e.photo, "opened again");
});

test("a turn starts after the one before it ends, failed or not", async () => {
  const turns = new EngineTurns(), log = [];
  const failed = turns.run(async () => { log.push("a"); await wait(10); log.push("a ends"); throw Error("no"); });
  const thrown = turns.run(() => { log.push("b"); throw Error("at once"); });
  const last = turns.run(async () => { log.push("c"); return 3; });
  await assert.rejects(failed, /no/);
  await assert.rejects(thrown, /at once/);
  assert.equal(await last, 3);
  assert.deepEqual(log, ["a", "a ends", "b", "c"]);
});

// ---- App.tsx

const { parseAst } = createRequire(new URL("../app/package.json", import.meta.url))("rolldown/parseAst");
const source = readFileSync(new URL("../app/src/App.tsx", import.meta.url), "utf8");
const tree = parseAst(source, { lang: "tsx" }, "App.tsx");
const isFunction = (n) => /^(Arrow)?Function(Expression|Declaration)$/.test(n.type);
const line = (n) => source.slice(0, n.start).split("\n").length;
const calls = [], named = new Map();
(function walk(n, parent) {
  n.parent = parent;
  if (n.type === "CallExpression") calls.push(n);
  if (n.type === "VariableDeclarator" && n.id.type === "Identifier" && n.init && isFunction(n.init)) named.set(n.id.name, n.init);
  for (const [key, child] of Object.entries(n)) {
    if (key === "parent") continue;
    for (const c of Array.isArray(child) ? child : [child]) if (typeof c?.type === "string") walk(c, n);
  }
})(tree, null);
const TURN = new Set(["engineTurn", "batchTurn"]);
const callee = (c) => source.slice(c.callee.start, c.callee.end);
// the functions a call is in, innermost first
const around = (n) => { const all = []; for (let p = n.parent; p; p = p.parent) if (isFunction(p)) all.push(p); return all; };
const isTurn = (f) => f.parent.type === "CallExpression" && TURN.has(callee(f.parent));
const nameOf = (f) => (f?.parent.type === "VariableDeclarator" ? f.parent.id.name : null);

// what uses the engine's photo directly, and the functions that are only ever part of a turn
const USES = new Set(["Session.open", "commands.closeImage", "runPaste", "runReset", "runTransform", "runRollCalibration",
  "s.compressHistory", "openFileNow", "closePhotoNow", "copySettingsNow", "pauseForPaste", "reopenAfterBatch"]);
const PART = new Set(["openFileNow", "closePhotoNow", "copySettingsNow", "pauseForPaste", "reopenAfterBatch"]);

test("App.tsx opens, closes and replaces the engine's photo only in a turn", () => {
  const found = calls.filter((c) => USES.has(callee(c)));
  assert.ok(found.length > 20, "the names above are out of date");
  const outside = found.filter((c) => !around(c).some((f) => isTurn(f) || PART.has(nameOf(f))));
  assert.deepEqual(outside.map((c) => `${line(c)}: ${callee(c)}`), []);
});

test("no turn in App.tsx waits for another turn", () => {
  // what a function waits for: not a `void` call, nor one in a function kept for later
  const waits = (f) => calls.filter((c) => {
    if (around(c)[0] !== f) return false;
    for (let p = c.parent; p && p !== f; p = p.parent) if (p.type === "UnaryExpression" && p.operator === "void") return false;
    return true;
  });
  const turns = calls.filter((c) => TURN.has(callee(c)) && nameOf(around(c)[0]) !== "batchTurn");
  assert.ok(turns.length > 12);
  const bad = [];
  for (const t of turns) {
    const body = t.arguments.find(isFunction);
    assert.ok(body, `${line(t)}: a turn is written where it is asked for`);
    const seen = new Set();
    (function follow(f, path) {
      if (seen.has(f)) return;
      seen.add(f);
      for (const c of waits(f)) {
        const name = callee(c);
        if (TURN.has(name)) bad.push([...path, name].join(" > "));
        else if (named.has(name)) follow(named.get(name), [...path, name]);
        for (const a of c.arguments) if (isFunction(a) && !TURN.has(name)) follow(a, path);
      }
    })(body, [`line ${line(t)}`]);
  }
  assert.deepEqual(bad, []);
});
