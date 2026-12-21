// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for the Metadata panel's several-photo values (app/src/metaBatch.ts).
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

const {
  batchText, batchLens, batchRating, batchLabels, batchStarMeta,
  shouldConfirmBatchMetadata, SKIP_BATCH_METADATA_CONFIRMATION_KEY, batchLocation,
} = await import("../app/src/metaBatch.ts");

const photo = (metadata, extra = {}) => ({ rating: 0, rejected: false, labels: 0, metadata, exif: { lens: "" }, ...extra });
const detected = (lens) => lens ?? "";

test("a shared text value is shown, differing values are mixed", () => {
  assert.deepEqual(batchText([photo({ title: "A" }), photo({ title: "A" })], "title"), { value: "A", mixed: false });
  assert.deepEqual(batchText([photo({ title: "A" }), photo({ title: "B" })], "title"), { value: "", mixed: true });
});

test("a missing value equals an empty one but differs from text", () => {
  assert.deepEqual(batchText([photo(null), photo({})], "title"), { value: "", mixed: false });
  assert.equal(batchText([photo(null), photo({ title: "A" })], "title").mixed, true);
});

test("lens: override, else the shared EXIF lens, else mixed", () => {
  const a = photo({}, { exif: { lens: "L1" } }), b = photo({}, { exif: { lens: "L2" } });
  assert.deepEqual(batchLens([a, a], detected), { value: "L1", mixed: false });
  assert.equal(batchLens([a, b], detected).mixed, true);
  assert.deepEqual(batchLens([photo({ lens_override: "X" }, { exif: { lens: "L1" } }), photo({ lens_override: "X" })], detected),
    { value: "X", mixed: false });
});

test("rating is shared or null; a rejected photo shows no stars", () => {
  assert.equal(batchRating([photo({}, { rating: 3 }), photo({}, { rating: 3 })]), 3);
  assert.equal(batchRating([photo({}, { rating: 3 }), photo({}, { rating: 2 })]), null);
  assert.equal(batchRating([photo({}, { rating: 3, rejected: true }), photo({})]), 0);
});

test("a star sets all, or clears when all already show it", () => {
  const same = [photo({}, { rating: 4 }), photo({}, { rating: 4 })];
  assert.deepEqual(batchStarMeta(same, 4), { rating: 0, rejected: false });
  assert.deepEqual(batchStarMeta(same, 2), { rating: 2, rejected: false });
  assert.deepEqual(batchStarMeta([photo({}, { rating: 4 }), photo({})], 4), { rating: 4, rejected: false });
});

test("a label counts only when every photo has it", () => {
  assert.equal(batchLabels([photo({}, { labels: 3 }), photo({}, { labels: 2 })]), 2);
});

test("batch metadata confirmation asks only for multiple photos unless skipped", () => {
  assert.equal(SKIP_BATCH_METADATA_CONFIRMATION_KEY, "immage.skipBatchMetadataConfirmation");
  assert.equal(shouldConfirmBatchMetadata(0, null), false);
  assert.equal(shouldConfirmBatchMetadata(1, null), false);
  assert.equal(shouldConfirmBatchMetadata(2, null), true);
  assert.equal(shouldConfirmBatchMetadata(2, undefined), true);
  assert.equal(shouldConfirmBatchMetadata(2, "0"), true);
  assert.equal(shouldConfirmBatchMetadata(2, "1"), false);
  assert.equal(shouldConfirmBatchMetadata(5, "1"), false);
});

test("a shared location is shown, differing locations are mixed", () => {
  const at = (latitude, longitude) => ({ location: { latitude, longitude } });
  assert.deepEqual(batchLocation([at(1, 2), at(1, 2)]), { value: { latitude: 1, longitude: 2 }, mixed: false, any: true });
  assert.deepEqual(batchLocation([at(1, 2), at(1, 3)]), { value: null, mixed: true, any: true });
  assert.deepEqual(batchLocation([at(1, 2), { location: null }]), { value: null, mixed: true, any: true });
  assert.deepEqual(batchLocation([{}, { location: null }]), { value: null, mixed: false, any: false });
});
