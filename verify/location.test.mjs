// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startEngine, stopEngine, request, invoke } from "./shim.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

// Minimal EXIF GPS IFD: 40 N, 70 W, altitude 50 m, without an external tool.
function makePhoto(dir, name = "photo.jpg") {
  const path = join(dir, name);
  const tiff = Buffer.alloc(160);
  tiff.write("II"); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8825, 10); tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(26, 18);
  tiff.writeUInt16LE(6, 26);
  for (let i = 0; i < 6; i++) {
    const at = 28 + i * 12, rational = i % 2 === 1;
    tiff.writeUInt16LE(i + 1, at); tiff.writeUInt16LE(rational ? 5 : i === 4 ? 1 : 2, at + 2);
    tiff.writeUInt32LE(i === 5 || i === 4 ? 1 : rational ? 3 : 2, at + 4);
    if (rational) tiff.writeUInt32LE(i === 1 ? 104 : i === 3 ? 128 : 152, at + 8);
    else if (i !== 4) tiff.write(i === 0 ? "N" : "W", at + 8);
  }
  for (let i = 0; i < 7; i++) {
    tiff.writeUInt32LE(i === 0 ? 40 : i === 3 ? 70 : i === 6 ? 50 : 0, 104 + i * 8);
    tiff.writeUInt32LE(1, 108 + i * 8);
  }
  const segment = Buffer.alloc(10);
  segment[0] = 0xff; segment[1] = 0xe1; segment.writeUInt16BE(168, 2);
  segment.write("Exif", 4);
  const jpeg = readFileSync(join(root, "app/sample/stairs-to-mountain.jpg"));
  writeFileSync(path, Buffer.concat([jpeg.subarray(0, 2), segment, tiff, jpeg.subarray(2)]));
  return path;
}

test("GPS edits survive XMP round trips and removal preserves other metadata", async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-location-"));
  const path = makePhoto(dir);
  const start = () => startEngine(join(root, "build/bin/darktable-engine"), join(dir, "runtime"));
  const meta = async (imgid) => (await request({ cmd: "meta", imgid })).image;
  const edit = (imgid, fields) => request({ cmd: "meta_set", imgid, ...fields });
  start();
  try {
    let { imgid } = await request({ cmd: "open", path });
    assert.deepEqual((await meta(imgid)).location, { latitude: 40, longitude: -70, elevation: 50 });
    await edit(imgid, { title: "GPS regression", rating: 3 });
    await edit(imgid, { location: { latitude: 40, longitude: -70 } });
    assert.match(readFileSync(path + ".xmp", "utf8"), /exif:GPSAltitude/);
    for (const location of [{ latitude: 37.7749, longitude: -122.4194 },
                            { latitude: -33.8688, longitude: 151.2093 },
                            { latitude: 0, longitude: 0 },
                            { latitude: 90, longitude: -180 }]) {
      await edit(imgid, { location });
      assert.deepEqual((await meta(imgid)).location, location);
      assert.match(readFileSync(path + ".xmp", "utf8"), /exif:GPSLatitude/);
      await stopEngine(); start();
      ({ imgid } = await request({ cmd: "open", path }));
      const roundtrip = (await meta(imgid)).location;
      assert.ok(Math.abs(roundtrip.latitude - location.latitude) < 1e-6);
      assert.ok(Math.abs(roundtrip.longitude - location.longitude) < 1e-6);
      await edit(imgid, { title: "GPS regression" });
      assert.doesNotMatch(readFileSync(path + ".xmp", "utf8"), /exif:GPSAltitude/);
    }
    for (const location of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 },
                            { latitude: "3", longitude: 0 }, { latitude: 2 }, "invalid"]) {
      await assert.rejects(edit(imgid, { location }));
      assert.deepEqual((await meta(imgid)).location, { latitude: 90, longitude: -180 });
    }
    await edit(imgid, { location: null });
    await stopEngine(); start();
    ({ imgid } = await request({ cmd: "open", path }));
    await edit(imgid, { description: "Location removed" });
    await stopEngine(); start();
    ({ imgid } = await request({ cmd: "open", path }));
    const cleared = await meta(imgid);
    assert.equal(cleared.location, null);
    assert.equal(cleared.metadata.title, "GPS regression");
    assert.equal(cleared.rating, 3);
    assert.doesNotMatch(readFileSync(path + ".xmp", "utf8"), /exif:GPS(?:Latitude|Longitude|Altitude)/);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});

function startFixtureEngine(dir, runtime = "runtime") {
  startEngine(join(root, "build/bin/darktable-engine"), join(dir, runtime));
}

function setLocation(imgid, expected, after, restoring = false, force = false) {
  return request({ cmd: "location_set", imgid, expected, after, restoring, force });
}

async function currentLocation(imgid, coordinates) {
  const reply = await setLocation(imgid, coordinates, coordinates);
  assert.equal(reply.outcome, "unchanged");
  return reply.after;
}

test("location_set compares coordinates and restores full elevation on Undo", async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-location-set-"));
  const path = makePhoto(dir);
  startFixtureEngine(dir);
  try {
    const { imgid } = await request({ cmd: "open", path });
    const initial = { latitude: 40, longitude: -70, elevation: 50 };
    assert.equal((await currentLocation(imgid, initial)).elevation, 50);
    assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
    const moved = { latitude: 37.7749, longitude: -122.4194 };
    const applied = await setLocation(imgid, initial, moved);
    assert.equal(applied.outcome, "applied");
    assert.equal(applied.before.elevation, 50);
    assert.equal(applied.after.elevation, null);
    assert.deepEqual((await invoke("location_get", { imgid })).current, { ...moved, elevation: null });
    const xmp = readFileSync(path + ".xmp");
    const repeated = await setLocation(imgid, initial, moved);
    assert.equal(repeated.outcome, "unchanged");
    assert.deepEqual(readFileSync(path + ".xmp"), xmp);
    const conflict = await setLocation(imgid, initial, { latitude: 10, longitude: 20 });
    assert.equal(conflict.outcome, "conflict");
    assert.equal(conflict.current.latitude, moved.latitude);
    assert.equal(conflict.current.longitude, moved.longitude);
    assert.deepEqual(readFileSync(path + ".xmp"), xmp);
    const tolerance = await setLocation(imgid, moved,
      { latitude: moved.latitude + 0.0000005, longitude: moved.longitude });
    assert.equal(tolerance.outcome, "unchanged");
    assert.deepEqual(readFileSync(path + ".xmp"), xmp);
    const undone = await setLocation(imgid, applied.after, applied.before, true);
    assert.equal(undone.outcome, "applied");
    assert.equal(undone.after.elevation, 50);
    assert.equal((await currentLocation(imgid, initial)).elevation, 50);
    const removed = await setLocation(imgid, initial, null);
    assert.equal(removed.outcome, "applied");
    assert.equal(removed.after, null);
    assert.deepEqual((await invoke("location_get", { imgid })).current, null);
    const reapplied = await setLocation(imgid, null, initial, true);
    assert.equal(reapplied.outcome, "applied");
    assert.equal(reapplied.after.elevation, 50);
    await assert.rejects(setLocation(imgid, initial, { latitude: 91, longitude: 0 }));
    assert.equal((await currentLocation(imgid, initial)).elevation, 50);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});

test("location_set restoring compares full elevation while ordinary writes compare coordinates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-location-elevation-"));
  const path = makePhoto(dir);
  startFixtureEngine(dir);
  try {
    const { imgid } = await request({ cmd: "open", path });
    const initial = { latitude: 40, longitude: -70, elevation: 50 };
    const elevated = { ...initial, elevation: 60 };
    assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
    await request({ cmd: "meta_set", imgid, title: "elevation baseline" });
    const baselineXmp = readFileSync(path + ".xmp");

    const ordinary = await setLocation(imgid, initial, elevated);
    assert.equal(ordinary.outcome, "unchanged");
    assert.equal(ordinary.after.elevation, 50);
    assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
    assert.deepEqual(readFileSync(path + ".xmp"), baselineXmp);

    const changed = await setLocation(imgid, initial, elevated, true);
    assert.equal(changed.outcome, "applied");
    assert.equal(changed.before.elevation, 50);
    assert.equal(changed.after.elevation, 60);
    assert.deepEqual((await invoke("location_get", { imgid })).current, elevated);
    const changedXmp = readFileSync(path + ".xmp");
    const repeated = await setLocation(imgid, initial, elevated, true);
    assert.equal(repeated.outcome, "unchanged");
    assert.equal(repeated.after.elevation, 60);
    assert.deepEqual(readFileSync(path + ".xmp"), changedXmp);

    const undone = await setLocation(imgid, elevated, initial, true);
    assert.equal(undone.outcome, "applied");
    assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
    const withoutElevation = { latitude: 40, longitude: -70, elevation: null };
    const cleared = await setLocation(imgid, initial, withoutElevation, true);
    assert.equal(cleared.outcome, "applied");
    assert.equal(cleared.after.elevation, null);
    assert.deepEqual((await invoke("location_get", { imgid })).current, withoutElevation);
    const restored = await setLocation(imgid, withoutElevation, initial, true);
    assert.equal(restored.outcome, "applied");
    assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});

test("location_set treats dateline equivalents and tolerance as unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-location-dateline-"));
  const path = makePhoto(dir);
  startFixtureEngine(dir);
  try {
    const { imgid } = await request({ cmd: "open", path });
    const initial = { latitude: 40, longitude: -70, elevation: 50 };
    assert.equal((await currentLocation(imgid, initial)).elevation, 50);
    const applied = await setLocation(imgid, initial, { latitude: 10, longitude: 180 });
    assert.equal(applied.outcome, "applied");
    const xmp = readFileSync(path + ".xmp");
    const equivalent = await setLocation(imgid, { latitude: 0, longitude: 0 }, { latitude: 10, longitude: -180 });
    assert.equal(equivalent.outcome, "unchanged", "unchanged wins even over a stale expected value");
    assert.deepEqual(readFileSync(path + ".xmp"), xmp);
    const tolerance = await setLocation(imgid, { latitude: 10, longitude: 180 },
      { latitude: 10, longitude: -179.9999996 });
    assert.equal(tolerance.outcome, "unchanged");
    assert.deepEqual(readFileSync(path + ".xmp"), xmp);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});

test("location_set failed write restores the full value and Retry succeeds",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "requires an unprivileged user on a POSIX filesystem" : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "immage-location-retry-"));
    const path = makePhoto(dir);
    startFixtureEngine(dir);
    try {
      const { imgid } = await request({ cmd: "open", path });
      await request({ cmd: "meta_set", imgid, title: "rollback baseline" });
      const initial = { latitude: 40, longitude: -70, elevation: 50 };
      assert.equal((await currentLocation(imgid, initial)).elevation, 50);
      const xmp = readFileSync(path + ".xmp");
      const proposed = { latitude: 10, longitude: 20 };
      chmodSync(dir, 0o555);
      const failed = await setLocation(imgid, initial, proposed);
      assert.equal(failed.outcome, "failed");
      assert.equal(failed.before.elevation, 50);
      assert.equal(failed.after.elevation, 50);
      assert.equal(failed.after.latitude, initial.latitude);
      assert.equal(failed.after.longitude, initial.longitude);
      assert.equal((await currentLocation(imgid, initial)).elevation, 50);
      assert.deepEqual(readFileSync(path + ".xmp"), xmp);
      chmodSync(dir, 0o755);
      const retried = await setLocation(imgid, initial, proposed);
      assert.equal(retried.outcome, "applied");
      assert.equal((await currentLocation(imgid, proposed)).elevation, null);
    } finally {
      chmodSync(dir, 0o755);
      await stopEngine(); rmSync(dir, { recursive: true, force: true });
    }
  });

test("location_set refuses sidecar writes disabled at launch unless forced",
  { skip: process.platform === "win32" ? "requires a POSIX launcher" : false },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "immage-location-no-sidecars-"));
    const path = makePhoto(dir);
    const launcher = join(dir, "engine-no-sidecars.sh");
    writeFileSync(launcher, "#!/bin/sh\nexec \"$IMMAGE_TEST_ENGINE\" --no-sidecars \"$@\"\n");
    chmodSync(launcher, 0o755);
    startEngine(launcher, join(dir, "runtime"), null, {
      env: { IMMAGE_TEST_ENGINE: join(root, "build/bin/darktable-engine") },
    });
    try {
      const { imgid } = await request({ cmd: "open", path });
      const initial = { latitude: 40, longitude: -70, elevation: 50 };
      const proposed = { latitude: 10, longitude: 20 };
      assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
      assert.equal(existsSync(path + ".xmp"), false);

      const refused = await setLocation(imgid, initial, proposed);
      assert.equal(refused.outcome, "not_attempted");
      assert.match(refused.reason, /sidecar writes are disabled/);
      assert.deepEqual(refused.before, initial);
      assert.deepEqual(refused.after, initial);
      assert.deepEqual((await invoke("location_get", { imgid })).current, initial);
      assert.equal(existsSync(path + ".xmp"), false);

      const forced = await setLocation(imgid, initial, proposed, false, true);
      assert.equal(forced.outcome, "applied");
      assert.deepEqual(forced.before, initial);
      assert.deepEqual(forced.after, { ...proposed, elevation: null });
      assert.deepEqual((await invoke("location_get", { imgid })).current,
        { ...proposed, elevation: null });
      assert.equal(existsSync(path + ".xmp"), true);
    } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
  });

test("location_set Retry and Undo after restart use the path-resolved id, never a reused imgid", async () => {
  const dir = mkdtempSync(join(tmpdir(), "immage-location-restart-"));
  const a = makePhoto(dir, "a.jpg");
  const b = makePhoto(dir, "b.jpg");
  startFixtureEngine(dir, "runtime-a");
  try {
    const oldA = (await request({ cmd: "open", path: a })).imgid;
    const oldB = (await request({ cmd: "open", path: b })).imgid;
    const initial = { latitude: 40, longitude: -70, elevation: 50 };
    const other = { latitude: 30, longitude: 40, elevation: 60 };
    const otherApplied = await setLocation(oldB, initial, other, true);
    assert.equal(otherApplied.outcome, "applied");
    const otherXmp = readFileSync(b + ".xmp");

    // A fresh runtime imports in the opposite order, so the old numeric ids
    // now name the other files. The app resolves these new ids from path+version.
    await stopEngine();
    startFixtureEngine(dir, "runtime-b");
    const newB = (await request({ cmd: "open", path: b })).imgid;
    const newA = (await request({ cmd: "open", path: a })).imgid;
    assert.equal(newB, oldA);
    assert.equal(newA, oldB);

    // The re-read matches the expected value: the old write was not made, so
    // Retry is allowed. A stale id would target B and must conflict, not write.
    assert.deepEqual((await invoke("location_get", { imgid: newA })).current, initial);
    const proposed = { latitude: 10, longitude: 20 };
    const stale = await setLocation(oldA, proposed, initial, true);
    assert.equal(stale.outcome, "conflict");
    assert.equal(stale.current.latitude, other.latitude);
    assert.equal(stale.current.longitude, other.longitude);
    assert.deepEqual(readFileSync(b + ".xmp"), otherXmp);

    const retried = await setLocation(newA, initial, proposed);
    assert.equal(retried.outcome, "applied");
    assert.equal((await currentLocation(newA, proposed)).elevation, null);
    const undone = await setLocation(newA, proposed, initial, true);
    assert.equal(undone.outcome, "applied");
    assert.equal(undone.after.elevation, 50);
    assert.equal((await currentLocation(newA, initial)).elevation, 50);
    assert.match(readFileSync(a + ".xmp", "utf8"), /exif:GPSAltitude/);

    assert.deepEqual((await invoke("location_get", { imgid: newB })).current, other);
    assert.deepEqual(readFileSync(b + ".xmp"), otherXmp, "the other photo's sidecar is untouched");
    assert.equal(existsSync(a + ".xmp"), true);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});
