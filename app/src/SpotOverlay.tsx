// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Heal tool on the image, as Lightroom's: a click heals a round spot,
// a drag paints a stroke, and the selected spot shows where it copies from,
// both ends draggable. the others show as pins, unless Show Spots hides
// them. the pointer is the brush's circles and a center dot, with no
// crosshair to cover the spot. with Visualize Spots, the
// image is replaced by its edges, where dust and specks stand out
import { useEffect, useRef, useState } from "react";
import { overlayPixels, type Brush, type Region, type Rgb } from "./masks";
import { anchorOf, hasSource, moveSpot, radiusOf, sourceOf, type NewSpot, type Spot } from "./spots";

// the brush for new spots: heal and clone copy from a source; fill and blur
// carry settings of their own (fill_color null is the color of the photo
// where the spot is made)
export type SpotTool = {
  mode: Spot["mode"]; size: number; feather: number; opacity: number;
  fill_mode: number; fill_color: [number, number, number] | null; fill_brightness: number;
  blur_type: number; blur_radius: number;
};
// what a new fill or blur spot takes from the brush besides its shape
export type NewSpotFill = Pick<Spot, "fill_mode" | "fill_color" | "fill_brightness" | "blur_type" | "blur_radius">;
// which spots the overlay shows: all, only the selected one, or none. a
// hidden spot can't be clicked, so a click there heals a new one
export type ShowSpots = "always" | "selected" | "never";

const PIN = 6;  // a pin's radius, in CSS pixels

export function SpotOverlay({ boxRef, image, region, spots, selected, selection, tool, show, showOverlay, visualize, base, baseTick,
                              overlayColor, picking, onSelect, onCreate, onChange, onPickPoint }: {
  boxRef: React.RefObject<HTMLDivElement | null>;
  image: { w: number; h: number };       // the shown image at 100%, for its aspect
  region: Region | null;                 // zoomed in, the part of the image the sharp render shows
  spots: Spot[];
  selected: number | null;
  selection: number[];
  tool: SpotTool;
  show: ShowSpots;
  showOverlay: boolean;
  visualize: number | null;              // Visualize Spots' threshold, 0-100, or off
  base: React.RefObject<HTMLCanvasElement | null>;  // the whole image as shown
  baseTick: number;                      // bumped when the base is redrawn
  overlayColor: Rgb;                     // the stroke's color, the masks' overlay's
  picking: boolean;                      // the eyedropper is on: a click reads the photo, no spot is made
  onPickPoint: (x: number, y: number) => void;
  onSelect: (k: number | null) => void;
  onCreate: (spot: NewSpot) => void;
  onChange: (spots: Spot[], done: boolean) => void;
}) {
  const W = image.w, H = image.h;
  const svg = useRef<SVGSVGElement>(null);
  const edges = useRef<HTMLCanvasElement>(null);
  const paint = useRef<HTMLCanvasElement>(null);
  const fine = useRef<HTMLCanvasElement>(null);
  const [cssWidth, setCssWidth] = useState(1);
  const [cursor, setCursor] = useState<[number, number] | null>(null);
  const [stroke, setStroke] = useState<[number, number][] | null>(null);
  const drag = useRef<{ kind: "new" | "target" | "source"; start: [number, number]; k: number; spot?: Spot;
                        points: [number, number][] } | null>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCssWidth(el.clientWidth || 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxRef]);

  // Visualize Spots: a high-pass of the image's gray, light where it
  // changes; the threshold sets how faint a change shows
  useEffect(() => {
    const c = edges.current, b = base.current;
    if (!c) return;
    if (visualize === null || !b || !b.width) { c.width = 0; return; }
    const scale = Math.min(1, 1600 / b.width);
    const w = Math.max(1, Math.round(b.width * scale)), h = Math.max(1, Math.round(b.height * scale));
    const tmp = new OffscreenCanvas(w, h), tctx = tmp.getContext("2d")!;
    tctx.drawImage(b, 0, 0, w, h);
    const px = tctx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);
    for (let k = 0; k < w * h; k++) gray[k] = 0.299 * px[4 * k] + 0.587 * px[4 * k + 1] + 0.114 * px[4 * k + 2];
    // a 5x5 box mean, from running sums along rows then columns
    const mean = new Float32Array(w * h), row = new Float32Array(w * h), R = 2;
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let s = 0;
        for (let d = -R; d <= R; d++) s += gray[j * w + Math.min(w - 1, Math.max(0, i + d))];
        row[j * w + i] = s / (2 * R + 1);
      }
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        let s = 0;
        for (let d = -R; d <= R; d++) s += row[Math.min(h - 1, Math.max(0, j + d)) * w + i];
        mean[j * w + i] = s / (2 * R + 1);
      }
    // low thresholds show only strong edges, high ones every speck
    const gain = 2 + (visualize / 100) * 30;
    c.width = w;
    c.height = h;
    const out = new ImageData(w, h);
    for (let k = 0; k < w * h; k++) {
      const v = Math.min(255, Math.abs(gray[k] - mean[k]) * gain);
      out.data[4 * k] = out.data[4 * k + 1] = out.data[4 * k + 2] = v;
      out.data[4 * k + 3] = 255;
    }
    c.getContext("2d")!.putImageData(out, 0, 0);
  }, [visualize, baseTick, base]);

  const sel = show !== "never" && selected !== null ? spots[selected] : undefined;
  // the visible spots and live stroke, as soft as they will heal, drawn as the masks'
  // brush overlay is: an SVG blur filter in the image's coordinates came out
  // blocky. zoomed in, a sharper one of the part shown is cut out of the
  // whole image's
  useEffect(() => {
    const c = paint.current, fc = fine.current;
    if (!c || !fc) return;
    const brush = (points: Brush["points"], size: number, feather: number): Brush =>
      ({ type: "brush", mode: "add", points, size, hardness: 1 - feather, density: 1 });
    const shapes = showOverlay && show !== "never"
      ? spots.filter((_, k) => show === "always" || selection.includes(k)).map((spot) => (
        spot.type === "circle" ? brush([anchorOf(spot)], spot.r * 2, spot.feather)
          : brush(spot.points, spot.size, spot.feather)
      ))
      : [];
    if (stroke) shapes.push(brush(stroke, tool.size, tool.feather));
    if (!shapes.length) { c.width = 0; fc.width = 0; return; }
    const m = { name: "", invert: false, values: {}, shapes };
    const put = (cv: HTMLCanvasElement, img: ImageData) => {
      cv.width = img.width;
      cv.height = img.height;
      cv.getContext("2d")!.putImageData(img, 0, 0);
    };
    if (region) {
      put(fc, overlayPixels(m, 640, W, H, null, overlayColor, region));
      Object.assign(fc.style, { left: `${100 * region[0]}%`, top: `${100 * region[1]}%`,
                                width: `${100 * (region[2] - region[0])}%`, height: `${100 * (region[3] - region[1])}%` });
    } else fc.width = 0;
    put(c, overlayPixels(m, 320, W, H, null, overlayColor));
    c.style.clipPath = region ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${100 * region[0]}% ${100 * region[1]}%, `
      + `${100 * region[2]}% ${100 * region[1]}%, ${100 * region[2]}% ${100 * region[3]}%, ${100 * region[0]}% ${100 * region[3]}%, `
      + `${100 * region[0]}% ${100 * region[1]}%)` : "";
  }, [stroke, spots, selection, show, showOverlay, tool.size, tool.feather, region?.join(), W, H, overlayColor.join()]);

  const unit = W / cssWidth;  // image pixels per CSS pixel
  const at = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };
  const near = (p: [number, number], s: Spot) => {
    const r = radiusOf(s) * W;
    if (s.type === "circle") return Math.hypot((p[0] - s.x) * W, (p[1] - s.y) * H) <= Math.max(r, PIN * unit);
    return s.points.some(([x, y]) => Math.hypot((p[0] - x) * W, (p[1] - y) * H) <= Math.max(r, PIN * unit));
  };

  // a round spot's outline; a stroke has none, as a band of its width hid
  // the very area being healed. its ends show as pins, still draggable
  // along the whole stroke (near)
  const outline = (s: Spot, cls: string) => s.type === "circle"
    ? <circle className={cls} cx={s.x * W} cy={s.y * H} r={s.r * W} />
    : null;

  return (
    <>
      <canvas ref={edges} className="spot-edges" />
      <canvas ref={paint} className="mask-tint" />
      <canvas ref={fine} className="mask-tint" />
      <svg ref={svg} className={`mask-svg drawing spot-svg${picking ? " picking" : ""}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
           onPointerDown={(e) => {
             e.stopPropagation();
             const p = at(e);
             if (picking) {
               onPickPoint(Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1])));
               return;
             }
             (e.target as Element).setPointerCapture(e.pointerId);
             // the selected spot's ends first, then any pin, then a new spot
             if (showOverlay && sel && hasSource(sel) && near(p, sourceOf(sel))) {
               drag.current = { kind: "source", start: p, k: selected!, spot: sel, points: [] };
               return;
             }
             if (showOverlay && sel && near(p, sel)) {
               drag.current = { kind: "target", start: p, k: selected!, spot: sel, points: [] };
               return;
             }
             const hit = show === "never" ? -1 : spots.findIndex((s, index) => {
               if (show === "selected" && !selection.includes(index)) return false;
               const [x, y] = anchorOf(s);
               return Math.hypot((p[0] - x) * W, (p[1] - y) * H) <= PIN * 1.5 * unit;
             });
             if (hit >= 0) {
               onSelect(hit);
               drag.current = { kind: "target", start: p, k: hit, spot: spots[hit], points: [] };
               return;
             }
             // the overlay shows from the press, so a click shows the spot it heals
             drag.current = { kind: "new", start: p, k: -1, points: [p] };
             setStroke(drag.current.points);
           }}
           onPointerMove={(e) => {
             const p = at(e);
             setCursor(p);
             const d = drag.current;
             if (!d) return;
             if (d.kind === "new") {
               const [lx, ly] = d.points[d.points.length - 1];
               // a point every quarter brush width keeps the stroke smooth and small
               if (Math.hypot((p[0] - lx) * W, (p[1] - ly) * H) >= (tool.size * W) / 4) {
                 d.points = [...d.points, p];
                 setStroke(d.points);
               }
               return;
             }
             const dx = p[0] - d.start[0], dy = p[1] - d.start[1];
             const moved = d.kind === "target"
               ? moveSpot(d.spot!, dx, dy, false)
               : { ...d.spot!, sx: (d.spot!.sx ?? 0) + dx, sy: (d.spot!.sy ?? 0) + dy };
             const next = spots.slice();
             next[d.k] = moved;
             onChange(next, false);
           }}
           onPointerUp={() => {
             const d = drag.current;
             drag.current = null;
             setStroke(null);
             if (!d) return;
             // a drag may overshoot the photo; what is released off it snaps back to its edge
             const on = (v: number) => Math.min(1, Math.max(0, v));
             if (d.kind !== "new") {
               const done = spots.slice();
               const m = done[d.k];
               if (m) {
                 const moved = m.type === "circle" ? { ...m, x: on(m.x), y: on(m.y) } : m;
                 done[d.k] = hasSource(m) && m.sx != null && m.sy != null ? { ...moved, sx: on(m.sx), sy: on(m.sy) } : moved;
               }
               onChange(done, true);
               return;
             }
             const { mode, feather, opacity, size } = tool;
             if (d.points.length < 2) onCreate({ type: "circle", x: on(d.start[0]), y: on(d.start[1]), r: size / 2, mode, feather, opacity });
             else onCreate({ type: "brush", points: d.points, size, mode, feather, opacity });
           }}
           onPointerCancel={() => { drag.current = null; setStroke(null); }}
           onPointerLeave={() => setCursor(null)}>
        <rect className="mask-catch" x={0} y={0} width={W} height={H} />
        {show !== "never" && spots.map((s, k) => {
          const active = selection.includes(k);
          if ((showOverlay && k === selected) || (show === "selected" && !active)) return null;
          const [x, y] = anchorOf(s);
          return <g key={k} className={active ? "spot-sel" : undefined}>
            {showOverlay && outline(s, "spot-target")}
            <circle className={showOverlay && active ? "spot-target" : "spot-pin"} cx={x * W} cy={y * H} r={PIN * unit} />
          </g>;
        })}
        {showOverlay && sel && (
          <g className="spot-sel">
            {hasSource(sel) && sel.sx != null && sel.sy != null && (
              <>
                <line className="spot-link" x1={sel.sx * W} y1={sel.sy * H} x2={anchorOf(sel)[0] * W} y2={anchorOf(sel)[1] * H} />
                {outline(sourceOf(sel), "spot-source")}
              </>
            )}
            {outline(sel, "spot-target")}
            {hasSource(sel) && sel.sx != null && sel.sy != null && sel.type !== "circle"
              && <circle className="spot-pin source" cx={sel.sx * W} cy={sel.sy * H} r={PIN * unit} />}
            <circle className="spot-pin on" cx={anchorOf(sel)[0] * W} cy={anchorOf(sel)[1] * H} r={PIN * unit} />
          </g>
        )}
        {/* the brush's edge, the inner circle where its feather starts, and its center */}
        {cursor && !picking && (!drag.current || drag.current.kind === "new") && (
          <g className="brush-cursor">
            <circle cx={cursor[0] * W} cy={cursor[1] * H} r={(tool.size / 2) * W} />
            {tool.feather > 0.02 && (
              <circle className="inner" cx={cursor[0] * W} cy={cursor[1] * H} r={(tool.size / 2) * W * (1 - tool.feather)} />
            )}
            <circle className="dot" cx={cursor[0] * W} cy={cursor[1] * H} r={1.5 * unit} />
          </g>
        )}
      </svg>
    </>
  );
}
