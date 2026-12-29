// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Tests for app/src/libraryFacets.ts: useLibraryFacets debounce, cancellation,
// stale-reply guarding, error recovery, and shownValues filtering/truncation.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = resolve(ROOT, "app/src");
const LIB_FACETS_URL = pathToFileURL(resolve(SRC, "libraryFacets.ts")).href;
const COMMANDS_URL = pathToFileURL(resolve(SRC, "commands.ts")).href;
const IMMICH_URL = pathToFileURL(resolve(SRC, "immich.ts")).href;

globalThis.__hooks = null;
globalThis.__facetsMock = {
  findFacets: () => Promise.resolve({}),
  localSearchCancel: () => Promise.resolve(null),
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react" && context.parentURL === LIB_FACETS_URL) {
      return { url: "mock:react-hooks", shortCircuit: true };
    }
    if (specifier === "./commands" && context.parentURL === LIB_FACETS_URL) {
      return { url: "mock:commands", shortCircuit: true };
    }
    if (specifier === "./immich" && context.parentURL === LIB_FACETS_URL) {
      return { url: "mock:immich", shortCircuit: true };
    }
    if (specifier === "@immporter/api" || specifier.startsWith("@tauri-apps/")) {
      return { url: "mock:empty", shortCircuit: true };
    }
    if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith("file:")) {
      for (const ext of [".ts", ".tsx"]) {
        try { return nextResolve(specifier + ext, context); } catch {}
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:empty") {
      return {
        format: "module",
        shortCircuit: true,
        source: `export const api = {}; export const invoke = () => Promise.resolve(null); export const listen = () => Promise.resolve(() => {}); export const Channel = class {};`,
      };
    }
    if (url === "mock:react-hooks") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export function useState(init) { return globalThis.__hooks.useState(init); }
          export function useRef(init) { return globalThis.__hooks.useRef(init); }
          export function useEffect(fn, deps) { return globalThis.__hooks.useEffect(fn, deps); }
        `,
      };
    }
    if (url === "mock:commands") {
      return {
        format: "module",
        shortCircuit: true,
        source: `
          export const commands = {
            findFacets: (...a) => globalThis.__facetsMock.findFacets(...a),
            localSearchCancel: (...a) => globalThis.__facetsMock.localSearchCancel(...a),
          };
        `,
      };
    }
    if (url === "mock:immich") {
      return {
        format: "module",
        shortCircuit: true,
        source: `export function localSearchArgs(s) { return { ...s }; }`,
      };
    }
    return nextLoad(url, context);
  },
});

const { useLibraryFacets, shownValues, MOST_USED } = await import(LIB_FACETS_URL);

function mountHook(fn) {
  const states = [];
  const refs = [];
  const effects = [];
  let si = 0, ri = 0, ei = 0;

  const hooks = {
    useState(init) {
      const i = si++;
      if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
      return [states[i], (v) => { states[i] = typeof v === "function" ? v(states[i]) : v; }];
    },
    useRef(init) {
      const i = ri++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useEffect(cb, deps) {
      const i = ei++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) effects[i] = { cb, deps, cleanup: prev?.cleanup, pending: true };
    },
  };

  let last;
  function render(...args) {
    globalThis.__hooks = hooks;
    si = 0; ri = 0; ei = 0;
    last = fn(...args);
    for (const e of effects) {
      if (e?.pending) {
        e.pending = false;
        e.cleanup?.();
        e.cleanup = e.cb() || undefined;
      }
    }
    return last;
  }
  function unmount() {
    for (const e of effects) e?.cleanup?.();
  }
  return { render, unmount };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const EMPTY_FILTER = { rating: 0 };
const EMPTY_SEARCH = { text: "" };

test("useLibraryFacets counts again when the faces change, only under a People filter", async () => {
  const calls = [];
  globalThis.__facetsMock = {
    findFacets: (req) => { calls.push(req); return Promise.resolve({ cameras: [] }); },
    localSearchCancel: () => Promise.resolve(null),
  };
  const h = mountHook(useLibraryFacets);
  const people = { include: [{ source: "local", id: "ann" }], exclude: [], together: false, none: false, unnamed: false };
  for (const [filter, faces, want] of [[EMPTY_FILTER, 1, 1], [EMPTY_FILTER, 2, 1], [{ ...EMPTY_FILTER, people }, 2, 2], [{ ...EMPTY_FILTER, people }, 3, 3]]) {
    h.render(true, "cameras", filter, EMPTY_SEARCH, faces);
    await wait(280);
    assert.equal(calls.length, want);
  }
  h.unmount();
});

test("useLibraryFacets debounces, merges replies, and ignores text-only changes", async () => {
  const calls = [];
  const cancels = [];
  let d1 = deferred();
  globalThis.__facetsMock = {
    findFacets: (req, id) => {
      calls.push({ req, id });
      return d1.promise;
    },
    localSearchCancel: (id) => {
      cancels.push(id);
      return Promise.resolve(null);
    },
  };

  const h = mountHook(useLibraryFacets);
  // Off: returns null / not busy and sends nothing
  assert.deepEqual(h.render(false, "cameras", EMPTY_FILTER, EMPTY_SEARCH), { lists: null, busy: false });
  await wait(280);
  assert.equal(calls.length, 0);

  // Turn on with "cameras" open: busy becomes true immediately after effect
  h.render(true, "cameras", EMPTY_FILTER, EMPTY_SEARCH);
  assert.equal(h.render(true, "cameras", EMPTY_FILTER, EMPTY_SEARCH).busy, true);
  assert.equal(calls.length, 0, "debounced before 250ms");

  // Changing only search text does not restart the timer or re-request
  h.render(true, "cameras", EMPTY_FILTER, { text: "sunset" });
  await wait(280);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].req.lists, ["cameras"]);
  assert.equal(calls[0].req.remote.text, "");

  d1.resolve({ cameras: [["Sony A7", 12]] });
  await flush();
  const after1 = h.render(true, "cameras", EMPTY_FILTER, { text: "sunset" });
  assert.equal(after1.busy, false);
  assert.deepEqual(after1.lists, { cameras: [["Sony A7", 12]] });

  // Opening a second category merges its lists with previously fetched ones
  const d2 = deferred();
  globalThis.__facetsMock.findFacets = (req, id) => {
    calls.push({ req, id });
    return d2.promise;
  };
  h.render(true, "exposure", EMPTY_FILTER, EMPTY_SEARCH);
  await wait(280);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].req.lists, ["iso", "aperture", "shutter"]);
  d2.resolve({ iso: [["100", 5]], aperture: [["2.8", 4]], shutter: [["1/250", 3]] });
  await flush();
  const after2 = h.render(true, "exposure", EMPTY_FILTER, EMPTY_SEARCH);
  assert.deepEqual(after2.lists.cameras, [["Sony A7", 12]]);
  assert.deepEqual(after2.lists.iso, [["100", 5]]);

  h.unmount();
  assert.equal(cancels.length, 2, "cleanup cancels previous id on category change and unmount");
});

test("useLibraryFacets cancels superseded request, drops stale reply, and clears busy on error", async () => {
  const cancels = [];
  const d1 = deferred();
  const d2 = deferred();
  let callN = 0;
  globalThis.__facetsMock = {
    findFacets: () => (++callN === 1 ? d1.promise : d2.promise),
    localSearchCancel: (id) => {
      cancels.push(id);
      return Promise.resolve(null);
    },
  };

  const h = mountHook(useLibraryFacets);
  h.render(true, "keywords", { rating: 1 }, EMPTY_SEARCH);
  await wait(280);
  assert.equal(callN, 1);

  // Supersede with a new filter before d1 resolves -> cancels request 1
  h.render(true, "keywords", { rating: 2 }, EMPTY_SEARCH);
  assert.equal(cancels.length, 1);
  await wait(280);
  assert.equal(callN, 2);

  // Late reply from d1 must be ignored
  d1.resolve({ keywords: [["stale", 99]] });
  await flush();
  assert.equal(h.render(true, "keywords", { rating: 2 }, EMPTY_SEARCH).lists, null);
  assert.equal(h.render(true, "keywords", { rating: 2 }, EMPTY_SEARCH).busy, true);

  // d2 rejects -> busy clears without throwing
  d2.reject(new Error("backend busy"));
  await flush();
  assert.equal(h.render(true, "keywords", { rating: 2 }, EMPTY_SEARCH).busy, false);

  h.unmount();
});

test("shownValues retains missing chosen values, filters, sorts, and caps at MOST_USED", () => {
  const items = [["beta", 2], ["alpha", 5], ["gamma", 1]];
  // Missing chosen value "delta" is prepended with count 0; byName sorts by collator
  const r1 = shownValues(items, ["delta"], "", (v) => v, true);
  assert.equal(r1.cut, false);
  assert.deepEqual(r1.shown.map(([v]) => v), ["alpha", "beta", "delta", "gamma"]);
  assert.equal(r1.shown.find(([v]) => v === "delta")[1], 0);

  // Words filter matches lowercased show(v) against lowercased query
  const r2 = shownValues(items, [], "alp", (v) => v.toUpperCase(), false);
  assert.deepEqual(r2.shown, [["alpha", 5]]);

  // Past MOST_USED: keeps chosen values plus highest-count remaining items
  const many = Array.from({ length: MOST_USED + 15 }, (_, i) => [`k${String(i).padStart(3, "0")}`, i]);
  const r3 = shownValues(many, ["k000"], "", (v) => v, false);
  assert.equal(r3.cut, true);
  assert.equal(r3.shown.length, MOST_USED);
  assert.ok(r3.shown.some(([v]) => v === "k000"), "low-count chosen value is kept");
  assert.ok(r3.shown.some(([v]) => v === `k${MOST_USED + 14}`), "highest-count value is kept");
  assert.ok(!r3.shown.some(([v]) => v === "k001"), "low-count unchosen value is dropped");
});
