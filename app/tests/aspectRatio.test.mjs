import test from "node:test";
import assert from "node:assert/strict";
import { bitmapAspectRatio, displayAspectRatio } from "../src/aspectRatio.ts";

test("metadata dimensions provide a temporary displayed-ratio estimate", () => {
  assert.equal(displayAspectRatio({ width: 6000, height: 4000 }), 1.5);
  assert.equal(displayAspectRatio({ width: 1, height: 17 }), 1 / 17);
  assert.equal(displayAspectRatio({ width: 0, height: 0, exif: { file_width: 9, file_height: 16 } }), 9 / 16);
});

test("invalid dimensions use a safe fallback", () => {
  assert.equal(displayAspectRatio({ width: 0, height: 8 }, 1.25), 1.25);
  assert.equal(displayAspectRatio({ width: Number.NaN, height: 8 }, 0), 1);
});

test("bitmap dimensions are the authoritative displayed ratio", () => {
  assert.equal(bitmapAspectRatio({ width: 1000, height: 1500 }), 2 / 3);
  assert.equal(bitmapAspectRatio({ width: 0, height: 1500 }), undefined);
});
