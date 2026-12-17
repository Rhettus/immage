// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import { dragToneBands, fitToneBands, smoothingPosition, smoothingSigma, toneCorrection } from "../app/src/toneEqualizer.ts";

const bands = [-0.8, -0.4, 0, 0.4, 0.65, 0.2, -0.1, 0, 0.3];
const samples = [-8, -7.6, -6.1, -4.5, -2.3, -0.3, 0];

// From pinned darktable b06f8befde: compiled toneequal.c's Gaussian basis,
// pixel_correction and choleski.h's pseudo_solve as a standalone C program.
// The drag reference blends +0.25 EV at -3.5 EV and samples the result at
// the nine band centers. expf rounding is amplified at wider smoothing.
const reference = [
  [-2.33, 0.63068873,
    [-0.808921814, -0.585100591, -0.0911766961, 0.620401382, -0.0735309795, 0.322546691, 0.295844585],
    [-0.809126079, -0.374540746, -0.0487433039, 0.460956633, 0.597027063, 0.279910356, -0.15230605, 0.0193355326, 0.295749605]],
  [0, 1.4142135,
    [-0.816513181, -0.573219061, -0.0920614675, 0.594647408, -0.0760178268, 0.253526092, 0.292319804],
    [-0.821281791, -0.353450507, -0.0509278774, 0.53751266, 0.822112858, 0.479340047, -0.0820708349, 0.0457323343, 0.290656626]],
  [1.67, 2.5227547,
    [-0.806023955, -0.532671928, -0.092747964, 0.587518096, -0.0677451417, 0.245897919, 0.297245443],
    [-0.714758813, -0.238887385, 0.13733016, 0.67765826, 0.842791617, 0.507679582, 0.0755752772, 0.201614395, 0.433507502]],
];

function close(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
}

test("Tone equalizer fit and graph drag follow pinned darktable across the smoothing range", () => {
  for (const [position, sigmaReference, curve, drag] of reference) {
    const sigma = smoothingSigma(position);
    close(sigma, sigmaReference, 3e-7);
    close(smoothingPosition(sigma), position, 3e-7);
    const weights = fitToneBands(bands, sigma);
    assert.ok(weights);
    samples.forEach((ev, i) => close(toneCorrection(ev, weights, sigma), curve[i], 1e-4));
    const edited = dragToneBands(bands, sigma, -3.5, 0.25);
    assert.ok(edited);
    edited.forEach((ev, i) => close(ev, drag[i], 1e-4));
  }
});

test("Tone equalizer rejects singular fits and clamps resampled corrections", () => {
  assert.equal(fitToneBands(bands, 10000), null);
  assert.equal(dragToneBands(bands, 10000, -3.5, 0.25), null);
  const edited = dragToneBands(bands, smoothingSigma(0), -3.5, 20);
  assert.ok(edited.includes(2));
  assert.ok(edited.every((ev) => ev >= -2 && ev <= 2));
});
