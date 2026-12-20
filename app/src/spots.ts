// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's Heal and Clone spots, and Fill and Blur ones, kept by darktable's retouch module. in
// shown-image units, as masks are: 0-1 across the width and height, sizes
// as fractions of the width. (sx, sy) is where the center, or a stroke's
// first point, copies from; a fill or blur spot has no source, but a color or
// a blur of its own, and the settings its photo's fill and blur spots share
// the types come from the Rust layer's (spots, spot_source)
import type { FillSettings, LamaRemoveReply, NewSpot as NewSpotShape, Spot } from "./commands";
import type { Mask, Shape } from "./masks";
export type { Spot };

// whether a spot copies from a source: heal and clone do, fill and blur
// (which add retouch's own color or blur) do not
export const hasSource = (s: Pick<Spot, "mode">) => s.mode === "heal" || s.mode === "clone";

// the spot's anchor (the circle's center, the stroke's first point)
export const anchorOf = (s: Spot): [number, number] => (s.type === "circle" ? [s.x, s.y] : s.points[0]);

// the spot moved by (dx, dy), its source with it or not
export function moveSpot(s: Spot, dx: number, dy: number, withSource: boolean): Spot {
  const src = withSource && s.sx != null && s.sy != null ? { sx: s.sx + dx, sy: s.sy + dy } : {};
  if (s.type === "circle") return { ...s, x: s.x + dx, y: s.y + dy, ...src };
  return { ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as [number, number]), ...src };
}

// the same spot drawn where its source is (a spot with none stays where it is)
export function sourceOf(s: Spot): Spot {
  if (s.sx == null || s.sy == null) return s;
  const [ax, ay] = anchorOf(s);
  return moveSpot(s, s.sx - ax, s.sy - ay, false);
}

// the spot's radius: a circle's, or half the stroke's width
export const radiusOf = (s: Spot) => (s.type === "circle" ? s.r : s.size / 2);

// a spot before its source is found
export type NewSpot = NewSpotShape;

// The temporary generative-removal preview, decoded from the engine's RGB
// reply. Keeping the bytes here lets the canvas stay a dumb ImageData upload.
export type LamaPreviewPixels = { pixels: Uint8ClampedArray<ArrayBuffer>; width: number; height: number };

// Match the full-frame preview to the viewer's device pixels instead of
// upscaling a fixed 768-pixel render. The cap bounds reply and render memory;
// Apply remains full-resolution. viewScale is device pixels per image pixel.
export function lamaPreviewEdge(image: { w: number; h: number }, viewScale: number): number {
  const nativeEdge = Math.max(1, Math.ceil(Math.max(image.w, image.h)));
  const scale = Number.isFinite(viewScale) && viewScale > 0 ? viewScale : 0;
  const displayedEdge = Math.max(768, Math.ceil(nativeEdge * scale));
  return Math.min(nativeEdge, 2048, displayedEdge);
}

// Whole-object AI outlines can stop just inside a high-contrast edge. This
// validated half-percent expansion covers the object without the larger cyan
// fill produced by wider masks; brush rasters never use this helper.
export function lamaObjectExpansion(maxEdge: number): number {
  return Math.max(1, Math.round(maxEdge * .005));
}

export function decodeLamaRgb(reply: LamaRemoveReply): LamaPreviewPixels {
  const { w, h } = reply;
  const count = w * h;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0
      || !Number.isSafeInteger(count) || count > 16777216)
    throw new Error("invalid lama_remove dimensions");
  const raw = atob(reply.rgb);
  if (raw.length !== count * 3) throw new Error("invalid lama_remove RGB length");
  const pixels = new Uint8ClampedArray(count * 4);
  for (let k = 0; k < count; k++) {
    pixels[4 * k] = raw.charCodeAt(3 * k);
    pixels[4 * k + 1] = raw.charCodeAt(3 * k + 1);
    pixels[4 * k + 2] = raw.charCodeAt(3 * k + 2);
    pixels[4 * k + 3] = 255;
  }
  return { pixels, width: w, height: h };
}

// Keep engine implementation details out of the user-facing model error while
// preserving other failures for the existing detailed status path.
export function isLamaModelUnavailable(error: unknown): boolean {
  const code = String(error);
  return code.includes("lama model not found") || code.includes("AI environment unavailable");
}

// whether an Apply's derivative was made from an earlier edit: the engine's
// stale flag, or the hold-time and current history hashes differing. The page
// labels such a derivative as created from the earlier edit and does not open
// it over a newer one
export function lamaApplyStale(reply: { stale: boolean; snapshot_hash: string; current_hash: string }): boolean {
  return reply.stale || reply.snapshot_hash !== reply.current_hash;
}

// Convert the Heal brush's shown-image spots to the existing mask shapes.
// Both ellipse radii and brush size are fractions of the image width in
// masks.ts, so a circle keeps rx == ry == r; its normalized y extent is
// handled by the rasterizer's image aspect.
export function spotsToMask(spots: Spot[]): Mask {
  // This is a full-strength removal preview. Retouch opacity controls the
  // normal Heal edit, not the shape or feather of this temporary mask.
  const shapes: Shape[] = [];
  for (const spot of spots) {
    if (spot.type === "circle") {
      shapes.push({ type: "ellipse", x: spot.x, y: spot.y, rx: spot.r, ry: spot.r,
                    angle: 0, feather: spot.feather, mode: "add" });
    } else if (spot.points.length) {
      shapes.push({ type: "brush", points: spot.points, size: spot.size,
                    hardness: 1 - spot.feather, density: 1, mode: "add" });
    }
  }
  return { name: "", shapes, invert: false, values: {} };
}

// Accumulated AI detections are independent additive outlines. Keeping them
// as shapes until Remove lets the overlay and the preview/Apply raster share
// exactly the same selection without creating a saved retouch mask.
export function aiObjectsToMask(objects: Mask[]): Mask {
  return { name: "", shapes: objects.flatMap((object) => object.shapes), invert: false, values: {} };
}

// the settings a fill and blur layer's spots share (one retouch instance in
// darktable): "chromaticity" changes only the color, "normal" color and tone;
// strength is 0-100; ranges limit it to a color, as a mask's do (masks.ts)
export type { FillSettings };
export const DEFAULT_FILL: FillSettings = { blend: "chromaticity", opacity: 100, ranges: [] };
// the most layers a photo holds (MASKS_FILL_LAYERS in the engine)
export const FILL_LAYERS = 8;

// the engine keeps heal and clone spots first, then fill and blur ones by
// layer, so the page does too (a spot is then at the same place in both,
// whatever the order it was made in)
export const orderSpots = (spots: Spot[]): Spot[] =>
  [...spots.filter((s) => hasSource(s)),
   ...spots.filter((s) => !hasSource(s)).map((s, i) => ({ s, i }))
     .sort((a, b) => (a.s.layer ?? 0) - (b.s.layer ?? 0) || a.i - b.i).map(({ s }) => s)];

// the layer a new fill or blur spot goes to: the active one when it is
// empty or holds only spots of this mode, else the last layer holding only
// this mode; null when none does, and a new layer is wanted, so that fill
// and blur, which do not share settings well, keep apart
export function layerFor(spots: Spot[], layers: number, active: number, mode: Spot["mode"]): number | null {
  const modes = (k: number) => new Set(spots.filter((s) => !hasSource(s) && (s.layer ?? 0) === k).map((s) => s.mode));
  const fits = (k: number) => { const m = modes(k); return !m.size || (m.size === 1 && m.has(mode)); };
  if (active < layers && fits(active)) return active;
  for (let k = layers - 1; k >= 0; k--) if (modes(k).size === 1 && modes(k).has(mode)) return k;
  return null;
}

type RGB = [number, number, number];

export function fillColorHsl(rgb: RGB, grayHue: number) {
  const [r, g, b] = rgb.map((value) => Math.min(1, Math.max(0, value)));
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const chroma = max - min, lightness = (max + min) / 2;
  if (!chroma) return { hue: grayHue, saturation: 0, lightness };
  const sector = max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
  return {
    hue: (sector * 60 + 360) % 360,
    saturation: chroma / Math.min(max + min, 2 - max - min),
    lightness,
  };
}

export function fillColorRgb({ hue, saturation, lightness }: ReturnType<typeof fillColorHsl>): RGB {
  const amplitude = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    return lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}
