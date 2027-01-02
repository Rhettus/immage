// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The grain of the paper and of the table, drawn once into small tiles. An SVG
// filter as a CSS background is run again on every repaint of what it covers,
// and with a blend mode WebKitGTK repaints the whole stage when anything over
// it changes (a hover in the strip made the book vanish for a frame), so the
// textures are plain images with their own alpha instead.

let done = false;

function tile(size: number, rgb: [number, number, number], alpha: number, seed: number): string | null {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  if (!g) return null;
  const img = g.createImageData(size, size);
  let s = seed;
  // a small fixed generator: the same grain every run
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < size * size; i++) {
    const v = rnd();
    img.data[i * 4] = rgb[0];
    img.data[i * 4 + 1] = rgb[1];
    img.data[i * 4 + 2] = rgb[2];
    img.data[i * 4 + 3] = Math.round(v * v * alpha * 255);
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}

/** Sets --bk-paper-noise and --bk-table-noise on the document, once. */
export function installNoise() {
  if (done || typeof document === "undefined") return;
  done = true;
  const paper = tile(128, [120, 104, 80], 0.10, 7);
  const table = tile(160, [128, 128, 128], 0.14, 11);
  const root = document.documentElement.style;
  if (paper) root.setProperty("--bk-paper-noise", `url(${paper})`);
  if (table) root.setProperty("--bk-table-noise", `url(${table})`);
}
