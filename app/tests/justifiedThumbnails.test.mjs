import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "rolldown/experimental";

// Run the actual loader with image decoding and native commands stubbed.
const source = readFileSync(new URL("../src/library.ts", import.meta.url), "utf8");
const loaderSource = source.replace(/^(?:import|export \{).*;$/gm, "").replace(/^export /gm, "");
const { code, errors } = transformSync("library.ts", loaderSource);
assert.deepEqual(errors, []);

function fixture({ server = false, largerCached = true } = {}) {
  const calls = [];
  const image = { imgid: 1, path: "/photos/pano.jpg", filename: "pano.jpg", morfphotoPreview: server };
  const standard = { width: server ? 400 : 720, height: server ? 100 : 180, close() {} };
  const sharper = { width: 1440, height: 360, close() {} };
  const commands = {
    async thumbCached(_path, _version, size) {
      calls.push(["local cache", size]);
      return size === 240 ? standard : largerCached ? sharper : { byteLength: 0 };
    },
    async thumb(_id, size) {
      calls.push(["render", size]);
      const frame = new ArrayBuffer(8 + sharper.width * sharper.height * 4);
      const header = new DataView(frame);
      header.setUint32(0, sharper.width, true);
      header.setUint32(4, sharper.height, true);
      return frame;
    },
    async morfPhotoThumbnail(_path, edge, ask) {
      // "saved" is answered from this computer, and it has none yet
      calls.push([ask ?? "server", edge]);
      if (ask === "saved") return { byteLength: 0 };
      return edge === null ? standard : { byteLength: 0 };
    },
  };
  class BitmapBlob {
    constructor([bitmap]) { this.bitmap = bitmap; }
  }
  standard.byteLength = sharper.byteLength = 1;
  const ThumbLoader = runInNewContext(`${code}\nThumbLoader`, {
    commands, settings: { get: () => undefined }, Blob: BitmapBlob,
    bitmapAspectRatio: (bitmap) => bitmap.width / bitmap.height,
    ImageData: class {
      constructor(_pixels, width, height) { this.bitmap = { width, height, close() {} }; }
    },
    createImageBitmap: async (data) => data.bitmap,
  });
  const loader = new ThumbLoader(() => image, () => 32 * 1024 * 1024);
  return { loader, calls, standard, sharper };
}

test("visible Justified panoramas reuse the current thumbnail before loading the larger cached size", async () => {
  const { loader, calls, standard, sharper } = fixture();
  const shown = [];
  loader.watch(1, () => shown.push(loader.get(1)));
  loader.show([1], true);
  loader.requestDisplaySize(1, 1200);
  loader.request([1], true);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [["local cache", 240], ["local cache", 1200]]);
  assert.deepEqual(shown, [standard, sharper]);
});

test("a cached standard thumbnail regenerates at a larger size when the variant is missing", async () => {
  const { loader, calls, sharper } = fixture({ largerCached: false });
  loader.show([1], true);
  loader.requestDisplaySize(1, 1200);
  loader.request([1], true);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [["local cache", 240], ["local cache", 1200], ["render", 1200]]);
  assert.equal(loader.get(1)?.width, sharper.width);
});

test("a missing morfPhoto variant keeps the standard thumbnail without reading the local photo", async () => {
  const { loader, calls, standard } = fixture({ server: true });
  loader.show([1], true);
  loader.requestDisplaySize(1, 1200);
  loader.request([1], true);
  await new Promise(setImmediate);
  assert.deepEqual(calls, [["saved", null], ["server", null], ["saved", 1600], ["server", 1600]]);
  assert.equal(loader.get(1), standard);
});
