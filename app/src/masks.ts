// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's masks: each is a set of shapes, added or subtracted, with its
// own adjustment sliders. shapes live in the shown image's units (0-1
// across its width and height; radii and brush sizes as fractions of its
// width), which the engine turns into darktable's drawn masks
import type { CustomHslColor } from "./bindings";
import type { ModuleState, Refine } from "./commands";
import { LOCAL_CONTROLS, type Control, type Params, type Values } from "./manifest";
import { fitMaskName, MASK_NAME_BYTES } from "./maskName";

type Mode = { mode?: "add" | "subtract" };
export type Ellipse = { type: "ellipse"; x: number; y: number; rx: number; ry: number; angle: number;
                        feather: number } & Mode;
// full effect on the side `angle` points away from, fading out across
// `width` (a fraction of the shown image's diagonal) toward `angle`.
// `curvature` bends it: at `across` from its center along the edge, the edge
// lies curvature * across^2 against `angle`, both in diagonals; absent is
// straight. `fade` is darktable's soft fade, absent for the linear one
export type Gradient = { type: "gradient"; x: number; y: number; angle: number; width: number;
                         curvature?: number; fade?: "sigmoid" } & Mode;
export type Brush = { type: "brush"; points: [number, number][]; size: number; hardness: number;
                      density: number } & Mode;
// a closed hand-drawn Bézier path, saved as darktable's own DT_MASKS_PATH:
// each point [x, y, ctrl1x, ctrl1y, ctrl2x, ctrl2y] in shown-image units
// (at least 3), optional `smooth` (darktable's NORMAL vs USER state), outward
// `feather` (border as a share of the input's shorter side), and optional
// per-point `borders` carried from darktable edits with uneven borders
export type Path = { type: "path"; points: number[][]; smooth?: boolean[]; feather: number;
                     borders?: [number, number][] } & Mode;
// range components narrow the drawn shapes (or, alone, the whole image) to
// a band of scene luminance in EV, or of hue (0-1 around the circle), as
// darktable's parametric masks; their values come from the engine's sample
// (an end may be open, null, as the Zone System's zones 0 and X are)
export type LuminanceRange = { type: "luminance"; lo: number | null; hi: number | null; feather: number } & Mode;
export type ColorRange = { type: "color"; hue: number; width: number; feather: number; chroma: number } & Mode;
// darktable's parametric mask: per channel of its scene-referred input tabs,
// the four markers in the boosted 0-1 scale (the outer two where the mask
// starts to rise, the inner two where it is whole), the polarity and the
// boost in EV, as its blend parameters hold them
export type BlendifChannel = "g" | "R" | "G" | "B" | "Jz" | "Cz" | "hz";
export type ChannelRange = { p: [number, number, number, number]; invert: boolean; boost: number };
export type ParametricRange = { type: "parametric"; channels: Partial<Record<BlendifChannel, ChannelRange>> } & Mode;
export type Range = LuminanceRange | ColorRange | ParametricRange;
// an AI-selected object: its outline as darktable paths, each point
// [x, y, ctrl1x, ctrl1y, ctrl2x, ctrl2y] in shown-image units; holes cut out.
// a Depth Range is one too, traced around the band of depth it covers
// (0-1, from the nearest), with its edges feathered by `feather`. one over
// a plain, colorful background (water, sky, a backdrop), as the engine
// finds it (main.c, _backdrop), carries that color's hz window and its
// outline on its edge as `backdrop`; as a mask's first shape, the engine
// makes it the edge outline less the color, or the inset `paths`
// (_object_shapes), so the adjustment ends at the color instead of
// feathering onto it as a halo. stored as `pixels`, the same from the
// matte grown and eased (masks.c, _object_pixels), and its read-back
// `backdrop.paths` is empty. `plain` is the outline as it would be
// without one, which the engine uses elsewhere in the mask or turned `off`
// (Fit to Background); none in one made before it was kept
export type ObjectPath = { hole: boolean; points: number[][] };
export type Backdrop = { range: [number, number, number, number]; paths: ObjectPath[]; plain?: ObjectPath[];
                         off?: boolean };
// a face mask's recipe (kind "face") names its `parts`; its `points` are the
// clicks that picked its faces, none for all of them
export type AiRecipe = { kind: string; points?: [number, number, number][];
                         box?: [number, number, number, number]; inset: boolean; backdrop: boolean; parts?: string[] };
// a mask stored in the photo's .dtdata sidecar as a darktable pixel form, which
// the engine writes when the model runs (ai.c, _pixels_json): its soft edge
// (hair, fur) is kept where traced paths would round it. `paths` is then only
// a coarse outline for the overlay and the panel; `missing` is set when the
// sidecar's entry cannot be found, which leaves the object out of the mask
export type PixelRef = { entry: string; width: number; height: number; bpc: number; producer: string };
export type ObjectShape = { type: "object"; paths: ObjectPath[]; ai?: AiRecipe; depth?: [number, number]; feather?: number;
                            backdrop?: Backdrop; pixels?: PixelRef | null; missing?: boolean } & Mode;
// a mask darktable made from pixels (an AI object) or another module's raster
// mask: kept as it is and listed, never drawn or edited here; its pixels belong
// to this photo's sidecar, so it is not copied to other photos
export type PixelShape = { type: "pixel" | "raster"; id: number; name?: string } & Mode;
export type Shape = Ellipse | Gradient | Brush | Path | Range | ObjectShape | PixelShape;
export type Drawn = Exclude<Shape, Range | PixelShape>;
// a face the engine found, as [x, y, w, h] in fractions of the shown image,
// and the one a click at (x, y) is on: the nearest whose box, half as large
// again, holds it, as the engine picks (engine/facemask.c, facemask_pick)
export type FaceBox = [number, number, number, number];
export const faceCenter = ([x, y, w, h]: FaceBox): [number, number] => [x + w / 2, y + h / 2];
export function faceAt(faces: FaceBox[], x: number, y: number, aspect: number): number {
  let best = -1, dist = Infinity;
  faces.forEach((f, k) => {
    const [cx, cy] = faceCenter(f), dx = Math.abs(x - cx), dy = Math.abs(y - cy);
    if (dx > 0.75 * f[2] || dy > 0.75 * f[3]) return;
    const d = Math.hypot(dx * aspect, dy);
    if (d < dist) { dist = d; best = k; }
  });
  return best;
}
export const isPixel = (s: Shape): s is PixelShape => s.type === "pixel" || s.type === "raster";
export const isRange = (s: Shape): s is Range => s.type === "luminance" || s.type === "color" || s.type === "parametric";

// darktable's starting boost for Jz and Cz, whose values are small
// (blend.c's _blend_init_blendif_boost_parameters)
export const JZ_BOOST = -6.64385619;
export const defaultBoost = (c: BlendifChannel) => (c === "Jz" || c === "Cz" ? JZ_BOOST : 0);
export const neutralChannel = (c: BlendifChannel): ChannelRange =>
  ({ p: [0, 0, 1, 1], invert: false, boost: defaultBoost(c) });
// a channel that spans everything selects all, whatever its polarity
export const channelActive = (r: ChannelRange | undefined) => !!r && !(r.p[1] <= 0 && r.p[2] >= 1);

// limits in the channel's own units into a channel, boosted so they fit
// (as the engine's _set_channel)
function channel(lim: number[], invert: boolean): ChannelRange {
  const top = Math.max(lim[2], lim[3], 1e-6);
  const boost = top > 1 ? Math.ceil(Math.log2(top)) : 0;
  const k = 2 ** boost;
  return { p: lim.map((v) => Math.min(1, Math.max(0, v / k))) as ChannelRange["p"], invert, boost };
}

// a luminance or color range as the parametric channels it stands for, so
// a parametric component can take it over (the engine's _ranges_into)
export function rangeChannels(r: LuminanceRange | ColorRange): ParametricRange["channels"] {
  if (r.type === "luminance") {
    const f = Math.max(0.05, r.feather);
    const lim = [r.lo === null ? 0 : 2 ** (r.lo - f), r.lo === null ? 0 : 2 ** r.lo,
                 r.hi === null ? 2 ** 20 : 2 ** r.hi, r.hi === null ? 2 ** 20 : 2 ** (r.hi + f)];
    return { g: channel(lim, false) };
  }
  const w = Math.min(0.45, Math.max(0.005, r.width)), f = Math.min(0.25, 0.5 - w, Math.max(0.002, r.feather));
  let hz = channel([r.hue - w - f, r.hue - w, r.hue + w, r.hue + w + f], false);
  if (r.hue - w - f < 0 || r.hue + w + f > 1) {
    // a band across 0/1 cannot be one window; its complement can, inverted
    const c = r.hue < 0.5 ? r.hue + 0.5 : r.hue - 0.5, cw = 0.5 - w - f;
    hz = channel([c - cw - f, c - cw, c + cw, c + cw + f], true);
  }
  const cmin = Math.max(0, r.chroma);
  return { hz, Cz: channel([cmin * 0.5, cmin, 1e3, 1e3], false) };
}

// Minimum Chroma's slider, in thousandths of JzCzhz chroma. Ordinary colors
// read under 10 and only bright highlights pass 25, so the track is cubic:
// the low values get most of its length. A range may hold more than 100 (a
// bright highlight's pick), and then the track reaches on to it
const CHROMA_TRACK = {
  toPos: (v: number) => 1000 * Math.cbrt(Math.max(0, v) / 100),
  fromPos: (p: number) => 100 * (p / 1000) ** 3,
};
export function minChromaControl(id: string, chroma: number): Control {
  const max = Math.max(100, Math.ceil(chroma * 1000));
  return { id, label: "Minimum Chroma", min: 0, max, step: 0.01, neutral: 2,
           format: (v) => v.toFixed(v < 10 ? 2 : 1),
           slider: { min: 0, max: Math.ceil(CHROMA_TRACK.toPos(max)), step: 1, ...CHROMA_TRACK } };
}

// a range around what the engine's `sample` read, as the range tools' click
// takes it: `half` EV either side of the point's luminance, or a narrow band
// of its hue
export const sampledRange = (kind: "luminance" | "color", v: { ev: number; hue: number; chroma: number },
                             half = 1): LuminanceRange | ColorRange => kind === "luminance"
  ? { type: "luminance", lo: v.ev - half, hi: v.ev + half, feather: 1 }
  : { type: "color", hue: v.hue, width: 0.04, feather: 0.04, chroma: v.chroma * 0.5 };

// the selected mask after someone else changed the list: a renamed one keeps
// its place, so a name gone from a place where a new one stands is followed;
// a deleted one gives way to the first
export function followMaskSelection(before: Mask[], after: Mask[], selected: string | null): string | null {
  if (selected === null || after.some((m) => m.name === selected)) return selected;
  const at = before.findIndex((m) => m.name === selected);
  const renamed = after.length >= before.length ? after[at]?.name : undefined;
  if (at >= 0 && renamed !== undefined && !before.some((m) => m.name === renamed)) return renamed;
  return after[0]?.name ?? null;
}

// darktable's mask refinements, as its blend parameters hold them: feather
// and blur radii in pixels, detail and contrast -1-1 (the Rust layer's type)
export type { Refine };
export const NO_REFINE: Refine = { feather: 0, blur: 0, detail: 0, contrast: 0 };
export const isRefined = (m: Mask) => !!m.refine && Object.values(m.refine).some((v) => v !== 0);
export const hasPixels = (m: Mask) => m.shapes.some((s) => isPixel(s) || (s.type === "object" && !!s.pixels));
// a mask whose first drawn shape takes its backdrop (main.c, _object_shapes):
// its paths alone show only the inset outline, which a thin part like a beak
// lies outside, so its overlay is the engine's map
export const readsBackdrop = (m: Mask) => {
  const s = m.shapes.find((t) => !isRange(t));
  return s?.type === "object" && !!s.backdrop && !s.backdrop.off && s.mode !== "subtract" && !s.depth;
};

// what a new mask from an AI selection starts with. Sky and the Landscape
// kinds start at Edge Aware 20: their outline follows the treeline (the
// engine's _snap_edges), but only the feathering takes in the sky between
// branches, and at 20 it reaches no farther edge to halo. Edge Aware's
// slider is feather / 2.5 (MasksPanel.tsx, REFINES)
const EDGE_AWARE_KINDS = new Set(["sky", "water", "vegetation", "mountains", "ground", "architecture",
                                  "artificial_ground"]);
export const aiRefine = (kind: string): Refine | null =>
  EDGE_AWARE_KINDS.has(kind) ? { ...NO_REFINE, feather: 20 * 2.5 } : null;

// opacity 0-100, how strongly the adjustments apply; missing is 100.
// a hidden mask keeps its settings with its adjustments off
export type Mask = { name: string; shapes: Shape[]; invert: boolean; opacity?: number; hidden?: boolean;
                     refine?: Refine; values: Values; extra?: string[]; disabledModules?: string[];
                     enabledModules?: string[]; moduleStates?: Record<string, ModuleState>;
                     // Local field writes newer than the native snapshots, also carried by undo.
                     moduleEdits?: Record<string, Params>;
                     customHsl?: CustomHslColor[] };

export const neutralLocal = (): Values => Object.fromEntries(LOCAL_CONTROLS.map((c) => [c.id, c.neutral ?? 0]));

// "mask 1", "mask 2", ...: the first free one
// a new mask's name: what it is ("Sky", "Linear"), numbered from 2 when
// that name is taken (the caller renames the first to "<name> 1")
export function nextMaskName(masks: Mask[], base = "Mask"): string {
  base = fitMaskName(base, MASK_NAME_BYTES - 4);  // room for the number
  if (!masks.some((m) => m.name === base || m.name === `${base} 1`)) return base;
  for (let k = 2; ; k++) if (!masks.some((m) => m.name === `${base} ${k}`)) return `${base} ${k}`;
}

// what a mask is called after its first shape
export const MASK_KIND_NAMES: Record<Shape["type"], string> = {
  ellipse: "Radial", gradient: "Linear", brush: "Brush", path: "Path", color: "Color Range", luminance: "Luminance Range",
  parametric: "Parametric", object: "Object", pixel: "AI object", raster: "Raster mask",
};
export const maskKindName = (s: Shape) => (s.type === "object" && s.depth ? "Depth" : MASK_KIND_NAMES[s.type]);

// a shape's mode as drawn on what is shown: on an inverted mask, adding to
// what shows takes away from the shapes underneath, and the other way round
export const flipMode = (mode: Shape["mode"]): Shape["mode"] => (mode === "subtract" ? "add" : "subtract");

export const SHAPE_LABELS: Record<Shape["type"], string> = {
  ellipse: "Radial Gradient", gradient: "Linear Gradient", brush: "Brush", path: "Path",
  color: "Color Range", luminance: "Luminance Range", parametric: "Parametric", object: "Object",
  pixel: "AI object (darktable)", raster: "Raster mask (darktable)",
};
export const shapeLabel = (s: Shape) => (s.type === "object" && s.depth ? "Depth Range" : SHAPE_LABELS[s.type]);

// what the engine's range map says over the shown image (0-255 per point)
// `at`: the part of the image the map covers, {x0, y0, x1, y1} as fractions
// of it; the whole image without
export type Region = [number, number, number, number];
export type RangeMap = { width: number; height: number; data: Uint8Array; at?: Region };

// --------------------------------------------------------- the overlay
// the mask drawn over the image as Lightroom's red overlay, computed here
// from the shapes rather than rendered by the engine. close to darktable's
// own falloffs, not identical

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// darktable's feather for an object drawn without one (main.c,
// _OBJECT_FEATHER): a share of the image's shorter side
const OBJECT_FEATHER = 0.003;

// closed Bézier paths' coverage of a grid, drawn at the grid's own size, so a
// zoomed overlay's edge is as smooth as a fitted one's: segments run from a
// corner by its ctrl2 and the next corner's ctrl1, filled by the even-odd rule
// (as darktable's path.c), with each pixel's share of the fill. darktable's
// feather then falls linearly from the outline to nothing at its width, outward
function pathsCover(paths: number[][][], feather: number, g: Grid): Uint8Array {
  const { w, h, at: [x0, y0, x1, y1], W, H } = g;
  const gx = (u: number) => ((u - x0) / (x1 - x0)) * w, gy = (v: number) => ((v - y0) / (y1 - y0)) * h;
  // the outline as straight edges, in grid pixels
  const edges: number[] = [];
  for (const pts of paths) {
    if (pts.length < 2) continue;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length];
      const P = [gx(a[0]), gy(a[1]), gx(a[4]), gy(a[5]), gx(b[2]), gy(b[3]), gx(b[0]), gy(b[1])];
      const n = Math.min(32, Math.max(1, Math.ceil((Math.hypot(P[2] - P[0], P[3] - P[1]) + Math.hypot(P[4] - P[2], P[5] - P[3])
                                                   + Math.hypot(P[6] - P[4], P[7] - P[5])) / 2)));
      let px = P[0], py = P[1];
      for (let i = 1; i <= n; i++) {
        const t = i / n, m = 1 - t;
        const c0 = m * m * m, c1 = 3 * m * m * t, c2 = 3 * m * t * t, c3 = t * t * t;
        const qx = c0 * P[0] + c1 * P[2] + c2 * P[4] + c3 * P[6], qy = c0 * P[1] + c1 * P[3] + c2 * P[5] + c3 * P[7];
        edges.push(px, py, qx, qy);
        px = qx; py = qy;
      }
    }
  }
  const acc = new Float32Array(w * h);
  // four scanlines a row; across each, a span's ends counted by the share
  // of the pixel they cover
  const S = 4, xs: number[] = [];
  for (let j = 0; j < h; j++)
    for (let k = 0; k < S; k++) {
      const y = j + (k + 0.5) / S;
      xs.length = 0;
      for (let e = 0; e < edges.length; e += 4) {
        const ay = edges[e + 1], by = edges[e + 3];
        if ((ay > y) !== (by > y)) xs.push(edges[e] + ((y - ay) / (by - ay)) * (edges[e + 2] - edges[e]));
      }
      xs.sort((a, b) => a - b);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        const a = Math.max(0, xs[q]), b = Math.min(w, xs[q + 1]);
        if (b <= a) continue;
        const ia = Math.floor(a), ib = Math.min(w - 1, Math.floor(b));
        if (ia === ib) { acc[j * w + ia] += (b - a) / S; continue; }
        acc[j * w + ia] += (ia + 1 - a) / S;
        for (let i = ia + 1; i < ib; i++) acc[j * w + i] += 1 / S;
        acc[j * w + ib] += (b - ib) / S;
      }
    }
  const border = feather * Math.min(W, H) * (w / ((x1 - x0) * W));
  if (border > 0.25) {
    // each pixel's distance to the outline, where under the feather's width
    const dist = new Float32Array(w * h).fill(border);
    for (let e = 0; e < edges.length; e += 4) {
      const ax = edges[e], ay = edges[e + 1], lx = edges[e + 2] - ax, ly = edges[e + 3] - ay, len2 = lx * lx + ly * ly;
      const i0 = Math.max(0, Math.floor(Math.min(ax, ax + lx) - border)), i1 = Math.min(w - 1, Math.ceil(Math.max(ax, ax + lx) + border));
      const j0 = Math.max(0, Math.floor(Math.min(ay, ay + ly) - border)), j1 = Math.min(h - 1, Math.ceil(Math.max(ay, ay + ly) + border));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const x = i + 0.5 - ax, y = j + 0.5 - ay;
          const t = len2 ? Math.min(1, Math.max(0, (x * lx + y * ly) / len2)) : 0;
          const d = Math.hypot(x - t * lx, y - t * ly);
          if (d < dist[j * w + i]) dist[j * w + i] = d;
        }
    }
    for (let n = 0; n < w * h; n++) acc[n] = Math.max(acc[n], 1 - dist[n] / border);
  }
  const cov = new Uint8Array(w * h);
  for (let n = 0; n < w * h; n++) cov[n] = Math.round(255 * Math.min(1, acc[n]));
  return cov;
}

function objectCover(s: ObjectShape, g: Grid): Uint8Array {
  // with a backdrop, the plain outline: the engine's map shows the mask
  // that uses the backdrop (readsBackdrop)
  return pathsCover((s.backdrop?.plain ?? s.paths).map((p) => p.points), s.feather ?? OBJECT_FEATHER, g);
}

function pathCover(s: Path, g: Grid): Uint8Array {
  return pathsCover([s.points], s.feather, g);
}

// an object's or path's coverage of the whole image, small, for maskAt()
const OBJECT_RASTER = 512;
const objectRasters = new WeakMap<ObjectShape | Path, { w: number; h: number; a: Uint8Array }>();
function objectRaster(s: ObjectShape | Path, W: number, H: number) {
  const hit = objectRasters.get(s);
  if (hit) return hit;
  const w = OBJECT_RASTER, h = Math.max(1, Math.round((OBJECT_RASTER * H) / W));
  const g = gridOf(w, h, [0, 0, 1, 1], W, H);
  const r = { w, h, a: s.type === "path" ? pathCover(s, g) : objectCover(s, g) };
  objectRasters.set(s, r);
  return r;
}

// the error function, to 1.5e-7 (Numerical Recipes' erfcc), for darktable's
// soft gradient fade
function erf(x: number): number {
  const t = 1 / (1 + Math.abs(x) / 2);
  const c = [-1.26551223, 1.00002368, 0.37409196, 0.09678418, -0.18628806, 0.27886807, -1.13520398, 1.48851587,
             -0.82215223, 0.17087277].reduceRight((sum, k) => sum * t + k, 0);
  const r = 1 - t * Math.exp(-x * x + c);
  return x < 0 ? -r : r;
}

// how strongly a shape covers the point (u, v) of a W x H image (u, v in
// 0-1); lengths are measured in pixels so circles stay round
function coverage(s: Drawn, u: number, v: number, W: number, H: number): number {
  if (s.type === "object" || s.type === "path") {
    const r = objectRaster(s, W, H);
    const i = Math.min(r.w - 1, Math.floor(u * r.w)), j = Math.min(r.h - 1, Math.floor(v * r.h));
    return r.a[j * r.w + i] / 255;
  }
  const px = u * W, py = v * H;
  if (s.type === "ellipse") {
    const a = (s.angle * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const dx = px - s.x * W, dy = py - s.y * H;
    const lx = (dx * cos + dy * sin) / (s.rx * W), ly = (-dx * sin + dy * cos) / (s.ry * W);
    const r = Math.hypot(lx, ly);
    const inner = 1 - s.feather;
    return r <= inner ? 1 : r >= 1 ? 0 : smooth((1 - r) / (1 - inner));
  }
  if (s.type === "gradient") {
    const a = (s.angle * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a), diag = Math.hypot(W, H);
    const dx = (px - s.x * W) / diag, dy = (py - s.y * H) / diag;
    const across = dy * cos - dx * sin;
    const d = (dx * cos + dy * sin + (s.curvature ?? 0) * across * across) / s.width;
    return s.fade === "sigmoid" ? 0.5 - erf(2 * d) / 2 : Math.min(1, Math.max(0, 0.5 - d));
  }
  // a brush stroke: distance to the polyline against its radius
  const r = (s.size / 2) * W;
  let best = Infinity;
  for (let k = 0; k < s.points.length; k++) {
    const [ax, ay] = s.points[k], [bx, by] = s.points[Math.min(k + 1, s.points.length - 1)];
    const x0 = ax * W, y0 = ay * H, x1 = bx * W, y1 = by * H;
    const lx = x1 - x0, ly = y1 - y0, len2 = lx * lx + ly * ly;
    const t = len2 ? Math.min(1, Math.max(0, ((px - x0) * lx + (py - y0) * ly) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (x0 + t * lx), py - (y0 + t * ly)));
  }
  const hard = s.hardness * r;
  const c = best <= hard ? 1 : best >= r ? 0 : smooth((r - best) / (r - hard));
  return c * s.density;
}

// the range map's value at (u, v), 0-1
const rangeAt = (ranges: RangeMap, u: number, v: number) => {
  const i = Math.min(ranges.width - 1, Math.floor(u * ranges.width));
  const j = Math.min(ranges.height - 1, Math.floor(v * ranges.height));
  return ranges.data[j * ranges.width + i] / 255;
};

export function maskAt(m: Mask, u: number, v: number, W: number, H: number, ranges: RangeMap | null): number {
  const drawn = m.shapes.filter((s): s is Drawn => !isRange(s) && !isPixel(s));
  // ranges alone cover the whole image, then narrow it; so does a shape
  // taking away before any adds (the engine's whole-frame base)
  let a = !drawn.length || drawn[0].mode === "subtract" ? 1 : 0;
  for (const s of drawn) {
    const c = coverage(s, u, v, W, H);
    a = s.mode === "subtract" ? a * (1 - c) : Math.max(a, c);
  }
  if (ranges && m.shapes.some(isRange)) return combineRanged(m.invert, a, rangeAt(ranges, u, v));
  return m.invert ? 1 - a : a;
}

// the shapes' value `a` with the ranges' `r`. an inverted mask with ranges is
// the shapes, inverted, inside the inverted ranges, (1 - a) * (1 - r), as the
// engine builds it (_apply_ranges in masks.c): a shape shown as taking away then
// cuts its area out of the inverted range. otherwise a * r, or 1 - a without
// ranges
const combineRanged = (invert: boolean, a: number, r: number) => (invert ? (1 - a) * (1 - r) : a * r);

// ------------------------------------------------- the overlay, kept
// each shape's coverage of an overlay's grid, kept between redraws, so a
// redraw while a shape is drawn or dragged computes that shape alone, and a
// brush stroke being painted only around its newest segment. measuring every
// pixel against every point of every stroke on each pointer move took half
// a second a move for a mask of one stroke, four for ten

// the overlay's pixels: `w` x `h` over the part `at` of a W x H image
type Grid = { w: number; h: number; at: Region; W: number; H: number; key: string };
const gridOf = (w: number, h: number, at: Region, W: number, H: number): Grid =>
  ({ w, h, at, W, H, key: `${w}x${h}@${at.join()}/${W}x${H}` });

// by the shape, or for a brush by its points, which a mask keeps when it
// takes a painted stroke as its own ({ ...stroke, mode }); a few grids each,
// the fitted overlay's and a zoomed one's
const covers = new WeakMap<object, Map<string, Uint8Array>>();
const coverKey = (s: Drawn, g: Grid) =>
  s.type === "brush" ? `${g.key}|${s.size},${s.hardness},${s.density}` : g.key;
const coverOwner = (s: Drawn): object => (s.type === "brush" ? s.points : s);
function keep(s: Drawn, g: Grid, cov: Uint8Array) {
  const byGrid = covers.get(coverOwner(s)) ?? new Map<string, Uint8Array>();
  covers.set(coverOwner(s), byGrid);
  byGrid.delete(coverKey(s, g));
  byGrid.set(coverKey(s, g), cov);
  if (byGrid.size > 2) byGrid.delete(byGrid.keys().next().value!);
}

// the brush stroke last stamped on each grid, which the next pointer move
// extends by its new points
type Stroke = { points: [number, number][]; size: number; hardness: number; density: number;
                dist: Float32Array; cov: Uint8Array };
const strokes = new Map<string, Stroke>();

// a brush's coverage as coverage() computes it, but only for the pixels
// within the brush's radius of its segments `from` on: each keeps the
// distance to the nearest segment so far
function stamp(st: Stroke, g: Grid, from: number) {
  const { w, h, at: [x0, y0, x1, y1], W, H } = g;
  const r = (st.size / 2) * W, hard = st.hardness * r;
  const pts = st.points;
  // a pixel's center in image pixels, and back
  const px = (i: number) => (x0 + ((i + 0.5) / w) * (x1 - x0)) * W;
  const py = (j: number) => (y0 + ((j + 0.5) / h) * (y1 - y0)) * H;
  const col = (x: number) => ((x / W - x0) / (x1 - x0)) * w - 0.5;
  const row = (y: number) => ((y / H - y0) / (y1 - y0)) * h - 0.5;
  for (let k = from; k < pts.length; k++) {
    const [ax, ay] = pts[k], [bx, by] = pts[Math.min(k + 1, pts.length - 1)];
    const sx = ax * W, sy = ay * H, lx = bx * W - sx, ly = by * H - sy, len2 = lx * lx + ly * ly;
    const i0 = Math.max(0, Math.floor(col(Math.min(sx, sx + lx) - r))), i1 = Math.min(w - 1, Math.ceil(col(Math.max(sx, sx + lx) + r)));
    const j0 = Math.max(0, Math.floor(row(Math.min(sy, sy + ly) - r))), j1 = Math.min(h - 1, Math.ceil(row(Math.max(sy, sy + ly) + r)));
    for (let j = j0; j <= j1; j++) {
      const y = py(j);
      for (let i = i0; i <= i1; i++) {
        const x = px(i), n = j * w + i;
        const t = len2 ? Math.min(1, Math.max(0, ((x - sx) * lx + (y - sy) * ly) / len2)) : 0;
        const d = Math.hypot(x - (sx + t * lx), y - (sy + t * ly));
        if (d >= st.dist[n]) continue;
        st.dist[n] = d;
        st.cov[n] = Math.round(255 * st.density * (d <= hard ? 1 : d >= r ? 0 : smooth((r - d) / (r - hard))));
      }
    }
  }
}

function brushCover(s: Brush, g: Grid): Uint8Array {
  let st = strokes.get(g.key);
  const n = st?.points.length ?? 0;
  const extended = !!st && s.size === st.size && s.hardness === st.hardness && s.density === st.density
    && s.points.length > n && s.points[n - 1] === st.points[n - 1];
  if (extended) {
    // its buffers move on to the longer stroke; the shorter one is gone
    covers.get(st!.points)?.delete(coverKey(s, g));
    st!.points = s.points;
  } else {
    st = { points: s.points, size: s.size, hardness: s.hardness, density: s.density,
           dist: new Float32Array(g.w * g.h).fill(Infinity), cov: new Uint8Array(g.w * g.h) };
  }
  // the fitted overlay's grid and a zoomed one's, as `covers` keeps
  strokes.delete(g.key);
  strokes.set(g.key, st!);
  if (strokes.size > 2) strokes.delete(strokes.keys().next().value!);
  stamp(st!, g, extended ? n - 1 : 0);
  return st!.cov;
}

function cover(s: Drawn, g: Grid): Uint8Array {
  const hit = covers.get(coverOwner(s))?.get(coverKey(s, g));
  if (hit) return hit;
  let cov: Uint8Array;
  if (s.type === "brush") cov = brushCover(s, g);
  else if (s.type === "object") cov = objectCover(s, g);
  else if (s.type === "path") cov = pathCover(s, g);
  else {
    const { w, h, at: [x0, y0, x1, y1], W, H } = g;
    cov = new Uint8Array(w * h);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++)
        cov[j * w + i] = Math.round(255 * coverage(s, x0 + ((i + 0.5) / w) * (x1 - x0), y0 + ((j + 0.5) / h) * (y1 - y0), W, H));
  }
  keep(s, g, cov);
  return cov;
}

// a shape's coverage of the whole image on a w x h grid, 0-1, computed afresh
// without the overlay's kept grids: what maskReading.ts reads a mask from
export function shapeCoverage(s: Drawn, w: number, h: number, W: number, H: number): Float32Array {
  const g = gridOf(w, h, [0, 0, 1, 1], W, H);
  let cov: Uint8Array;
  if (s.type === "object") cov = objectCover(s, g);
  else if (s.type === "path") cov = pathCover(s, g);
  else if (s.type === "brush") {
    const st: Stroke = { points: s.points, size: s.size, hardness: s.hardness, density: s.density,
                         dist: new Float32Array(w * h).fill(Infinity), cov: new Uint8Array(w * h) };
    stamp(st, g, 0);
    cov = st.cov;
  } else {
    cov = new Uint8Array(w * h);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) cov[j * w + i] = Math.round(255 * coverage(s, (i + 0.5) / w, (j + 0.5) / h, W, H));
  }
  return Float32Array.from(cov, (v) => v / 255);
}

// the Masks panel's overlay: its toggle (O, or the panel's eye), and what
// sets aside the overlay a tool adding to the selected mask shows, toggle
// or not. O always flips what shows; an adjustment hides it until the next
// stroke, so the change can be judged with the brush still in hand. A mask
// an AI selection just made (`fresh`) shows while it is selected, so what
// was selected can be seen, until O or an adjustment
export type OverlayToggle = { on: boolean; hold: null | "key" | "adjust"; fresh?: string | null };
export const overlayShown = (t: OverlayToggle, adding: boolean, selected: string | null = null) =>
  t.on || (!!t.fresh && t.fresh === selected) || (adding && !t.hold);
export function overlayStep(t: OverlayToggle, adding: boolean, ev: "key" | "adjust" | "stroke",
                            selected: string | null = null, shown = overlayShown(t, adding, selected)): OverlayToggle {
  if (ev === "key") {
    return { on: !shown, hold: shown && adding ? "key" : null, fresh: null };
  }
  if (ev === "adjust") return { ...t, hold: adding && !t.hold ? "adjust" : t.hold, fresh: null };
  return t.hold === "adjust" ? { ...t, hold: null } : t;
}

// the overlay's color: darktable's yellow, Lightroom's red or one picked, as
// chosen in Preferences, or a parametric channel's own while it is edited
// an optional fourth entry is the overlay's opacity in percent (Preferences)
export type Rgb = [number, number, number, number?];
export const OVERLAY_OPACITY = 55;
export const OVERLAY_COLORS = { yellow: [250, 220, 20] as Rgb, red: [230, 40, 40] as Rgb };
const OVERLAY_RED = OVERLAY_COLORS.red;

// the overlay as RGBA, `w` pixels wide, for an image of aspect W:H: of the
// whole image, or of the part `at` of it. `height` is an optional exact raster
// height for callers that cap both dimensions rather than only the width.
export function overlayPixels(m: Mask, w: number, W: number, H: number, ranges: RangeMap | null = null,
                              color = OVERLAY_RED, at: Region = [0, 0, 1, 1], height?: number): ImageData {
  const [x0, y0, x1, y1] = at;
  const h = height ?? Math.max(1, Math.round((w * (y1 - y0) * H) / ((x1 - x0) * W)));
  // maskAt(), from each shape's coverage as kept (cover())
  const g = gridOf(w, h, at, W, H);
  const drawn = m.shapes.filter((s): s is Drawn => !isRange(s) && !isPixel(s));
  const covs = drawn.map((s) => cover(s, g));
  const sub = drawn.map((s) => s.mode === "subtract");
  const start = !drawn.length || sub[0] ? 1 : 0;
  const ranged = !!ranges && m.shapes.some(isRange);
  return tint(w, h, (i, j) => {
    const k = j * w + i;
    let a = start;
    for (let n = 0; n < covs.length; n++) {
      const c = covs[n][k] / 255;
      a = sub[n] ? a * (1 - c) : Math.max(a, c);
    }
    if (ranged)
      return combineRanged(m.invert, a, rangeAt(ranges!, x0 + ((i + 0.5) / w) * (x1 - x0), y0 + ((j + 0.5) / h) * (y1 - y0)));
    return m.invert ? 1 - a : a;
  }, color);
}

export type GrayMask = { gray: string; width: number; height: number };

// base64 without a spread of the whole image (which can exceed the call
// stack); the chunks are only an encoding detail, not a second mask copy
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}

// A removal mask in the same shown-image coordinates as the editor. White
// at 100% makes overlayPixels' alpha the unscaled coverage, so its alpha
// channel is the gray raster lama_remove expects.
export function maskGrayBase64(m: Mask, maxEdge: number, W: number, H: number): GrayMask {
  const cap = Math.max(1, Math.round(maxEdge));
  const scale = Math.min(1, cap / Math.max(W, H));
  const width = Math.max(1, Math.round(W * scale));
  const height = Math.max(1, Math.round(H * scale));
  const img = overlayPixels(m, width, W, H, null, [255, 255, 255, 100], [0, 0, 1, 1], height);
  const gray = new Uint8Array(img.width * img.height);
  for (let k = 0; k < gray.length; k++) gray[k] = img.data[4 * k + 3];
  return { gray: bytesToBase64(gray), width: img.width, height: img.height };
}

// Square max-filter with zero padding, separable into two linear passes. The
// scratch buffers are shared by every row/column; no per-pixel window loop or
// full-image allocation per line is needed.
function maxLine(source: Uint8Array, dest: Uint8Array, length: number, radius: number,
                 stride: number, offset: number, values: Uint8Array, deque: Int32Array) {
  let head = 0, tail = 0;
  for (let right = 0; right < length + 2 * radius; right++) {
    values[right] = right < radius || right >= length + radius ? 0 : source[(right - radius) * stride + offset];
    while (tail > head && values[deque[tail - 1]] <= values[right]) tail--;
    deque[tail++] = right;
    const center = right - 2 * radius;
    if (center < 0 || center >= length) continue;
    while (deque[head] < center) head++;
    dest[center * stride + offset] = values[deque[head]];
  }
}

/** Expand a removal raster without changing its dimensions or normalized geometry. */
export function dilateGrayMask(mask: GrayMask, radius: number): GrayMask {
  const r = Math.max(0, Math.round(radius));
  if (!r) return mask;
  const { width, height } = mask;
  const binary = atob(mask.gray);
  if (width <= 0 || height <= 0 || binary.length !== width * height)
    throw new Error("invalid lama mask dimensions");
  const source = new Uint8Array(binary.length);
  for (let k = 0; k < binary.length; k++) source[k] = binary.charCodeAt(k);
  const horizontal = new Uint8Array(source.length), output = new Uint8Array(source.length);
  const scratch = Math.max(width, height) + 2 * r + 1;
  const values = new Uint8Array(scratch), deque = new Int32Array(scratch + 1);
  for (let y = 0; y < height; y++) maxLine(source, horizontal, width, r, 1, y * width, values, deque);
  for (let x = 0; x < width; x++) maxLine(horizontal, output, height, r, width, x, values, deque);
  return { gray: bytesToBase64(output), width, height };
}

// the overlay from a map of the whole mask, as the engine's mask_map makes it
export const mapPixels = (map: RangeMap, color = OVERLAY_RED): ImageData =>
  tint(map.width, map.height, (i, j) => map.data[j * map.width + i] / 255, color);

function tint(w: number, h: number, at: (i: number, j: number) => number, [r, g, b, pct = OVERLAY_OPACITY]: Rgb): ImageData {
  const img = new ImageData(w, h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const k = 4 * (j * w + i);
      img.data[k] = r; img.data[k + 1] = g; img.data[k + 2] = b;
      img.data[k + 3] = Math.round(at(i, j) * 2.55 * pct);
    }
  return img;
}

// a mask's thumbnail for the Masks panel, white on black, as an image URL.
// a range mask whose map has not come yet shows its ranges as half on
const thumbs = new WeakMap<Mask, { key: string; ranges: RangeMap | null; url: string }>();
const HALF: RangeMap = { width: 1, height: 1, data: new Uint8Array([128]) };
export function maskThumb(m: Mask, w: number, W: number, H: number, ranges: RangeMap | null): string {
  const key = `${w}:${W}:${H}`;
  const hit = thumbs.get(m);
  if (hit && hit.key === key && hit.ranges === ranges) return hit.url;
  const h = Math.max(1, Math.round((w * H) / W));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const img = new ImageData(w, h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const v = Math.round(255 * maskAt(m, (i + 0.5) / w, (j + 0.5) / h, W, H, ranges ?? HALF));
      const k = 4 * (j * w + i);
      img.data[k] = img.data[k + 1] = img.data[k + 2] = v;
      img.data[k + 3] = 255;
    }
  c.getContext("2d")!.putImageData(img, 0, 0);
  const url = c.toDataURL();
  thumbs.set(m, { key, ranges, url });
  return url;
}
