// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { eqCurve, eqPaths, eqValue } from "../app/src/colorequal.ts";

const saturation = [1, 1.2, 1.8, 0.6, 0.1, 1.4, 0.75, 1.1];
const hue = [0, 25, 80, -40, 0, -50, 32, 0];
const samples = [0, 30, 65, 90, 150, 220, 270, 315, 359];

function close(actual, expected, tolerance = 1e-6) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
}

test("Color equalizer curves match the pinned periodic interpolation", () => {
  // Pinned darktable b06f8befde: compiled colorequal.c's
  // _periodic_RBF_interpolate and choleski.h's pseudo_solve into a C fixture.
  const satY = [0.5, 0.48691237, 0.214675307, 0.0999999642, 0.899886608, 0.331894755, 0.625000358, 0.449999988, 0.49783355];
  const hueY = [0.5, 0.46749562, 0.342452824, 0.277777731, 0.597360969, 0.637809098, 0.411111087, 0.5, 0.500638843];
  const satCurve = eqCurve(saturation, "Saturation", 0, 1);
  const hueCurve = eqCurve(hue, "Hue", 23, 0.65);
  samples.forEach((angle, i) => {
    close(satCurve(angle / 360), satY[i]);
    close(hueCurve((angle + 23) / 360), hueY[i]);
  });
  close(hueCurve(0), hueCurve(1));
  close(satCurve(0), satCurve(1));
});

test("Color equalizer graph edits use pinned vertical conversions and band order", () => {
  assert.equal(eqValue(-1, "Saturation"), 2);
  assert.equal(eqValue(0.5, "Saturation"), 1);
  assert.equal(eqValue(1.1, "Brightness"), 0);
  assert.equal(eqValue(0, "Hue"), 174.53);
  assert.equal(eqValue(0.5, "Hue"), 0);
  assert.equal(eqValue(1, "Hue"), -174.53);
  assert.deepEqual(eqPaths("Brightness"), [
    "bright_red", "bright_orange", "bright_yellow", "bright_green",
    "bright_cyan", "bright_blue", "bright_lavender", "bright_magenta",
  ]);
});
