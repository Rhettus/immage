// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// drawing and editing a mask's shapes over the image, and its overlay.
// the container is placed over the whole image by the viewer (App's
// placeLayers), so a point here is simply a fraction of the image
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { flipMode, isRange, mapPixels, overlayPixels, type Rgb, type Brush, type Ellipse, type Gradient, type Mask, type Path,
         type RangeMap, isPixel, type FaceBox, type Region, type Shape } from "./masks";
import { DEFAULT_PATH_FEATHER, deletePoint, insertPointOnSegment, makePath, MAX_FREEHAND_POINTS, moveHandle, movePath,
         movePoint, nearestOnPath, openPreviewPoints, pathCenter, simplifyFreehand, svgFeatherGuideD, svgPathD, toggleSmooth,
         type Pt } from "./pathModel";

// parametric is made from the menu at once; picker is its set range picker
// face opens the Face card, and picks its faces by a click on each
export type MaskTool = "ellipse" | "gradient" | "brush" | "path" | "color" | "luminance" | "parametric" | "object" | "depth"
  | "picker" | "face";
// Keyboard actions claimed by Path drawing/editing while Masks is active.
export type PathKeyActions = {
  drawing: () => boolean;
  hasSelectedPoint: () => boolean;
  finish: () => boolean;
  undoPoint: () => boolean;
  cancel: () => boolean;
  deleteSelectedPoint: () => boolean;
};
// what the AI object tool asks for: a click, or a box dragged around it
export type ObjectPrompt = { points?: [number, number, number][]; box?: [number, number, number, number] };
// the faces the Face card outlines, those it masks marked; onToggle while
// they are picked one by one
export type FaceOutlines = { boxes: FaceBox[]; on: (k: number) => boolean; onToggle: ((k: number) => void) | null };
export type BrushSettings = { size: number; hardness: number; density: number; erase: boolean };

const HANDLE = 6; // CSS pixels
const BEND_MAX = 2; // a gradient's curvature either way, darktable's own limit

export function MaskOverlay({ boxRef, image, region, mask, peek, ranges, final, awaitFinal, shaping, tool, brush, showOverlay, adding, newMask, subtract, selected,
                              onSelect, onChange, onCreate, onPick, onObject, onPickArea, onHoverPick, color, overlayColor, faces, pathActionsRef, photoKey }: {
  boxRef: React.RefObject<HTMLDivElement | null>;
  image: { w: number; h: number };       // the shown image at 100%, for its aspect
  region: Region | null;                 // zoomed in, the part of the image the sharp render shows
  mask: Mask | null;
  peek: Mask | null;                     // a mask whose name the pointer rests on: its overlay shows
  ranges: RangeMap | null;               // the engine's map of the shown mask's ranges
  final: RangeMap | null;                // darktable's mask, refinements and all, when it has some (or of `at`)
  awaitFinal: boolean;                   // a refined mask whose `final` is still to come
  shaping: boolean;                      // a slider shaping the mask is moving: its overlay shows
  tool: MaskTool | null;                 // drawing a new shape
  brush: BrushSettings;
  showOverlay: boolean;
  adding: boolean;                       // a tool in hand adds to this mask or takes from it
  newMask: boolean;                      // a drawn shape starts a mask of its own
  subtract: boolean;                     // a drawn shape takes away from the mask
  selected: number;                      // the shape with handles
  onSelect: (k: number) => void;
  onChange: (shapes: Shape[], done: boolean) => void;
  onCreate: (shape: Shape) => void;
  onPick: (x: number, y: number) => void; // a range tool's click
  onObject: (prompt: ObjectPrompt) => void;
  onPickArea: (area: [number, number, number, number] | null, at: [number, number]) => void; // the set range picker
  onHoverPick: ((at: [number, number] | null) => void) | null;  // the show picker: the pointer over the image, or off it
  color: Rgb | null;                     // the selected mask's overlay in another color than its own
  overlayColor: Rgb;                     // the overlay's color, from Preferences
  faces?: FaceOutlines | null;           // the Face card is open
  pathActionsRef?: React.MutableRefObject<PathKeyActions | null>;
  photoKey?: string | number;
}) {
  const W = image.w, H = image.h, diag = Math.hypot(W, H);
  const svg = useRef<SVGSVGElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const fine = useRef<HTMLCanvasElement>(null);
  const [cssWidth, setCssWidth] = useState(1);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [cursor, setCursor] = useState<[number, number] | null>(null);
  // Path drawing state (page-only until closed; never reaches the engine)
  const [drawPts, setDrawPts] = useState<Pt[]>([]);
  const [freehand, setFreehand] = useState<Pt[] | null>(null);
  const freehandRef = useRef<Pt[]>([]);
  // Selected vertex index of the currently selected Path shape (only its curve handles show)
  const [selPt, setSelPt] = useState<number | null>(null);
  // ⌥ held: the brush takes away, as its erase switch does
  const [alt, setAlt] = useState(false);
  // a press on the image or a handle: the overlay shows whatever its toggle
  // says until the release
  const [pressed, setPressed] = useState(false);
  // Handles can extend into the blank space around the photo.
  const [viewerHovered, setViewerHovered] = useState(false);
  const hoverPick = useRef(onHoverPick);
  hoverPick.current = onHoverPick;
  useEffect(() => {
    const viewer = boxRef.current?.closest(".viewer");
    const onMove = (e: PointerEvent) => {
      const r = boxRef.current?.getBoundingClientRect();
      const overViewer = !!viewer && e.target instanceof Node && viewer.contains(e.target);
      setViewerHovered(overViewer);
      const overPhoto = overViewer && r && r.width > 0 && r.height > 0
        && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      hoverPick.current?.(overPhoto ? [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] : null);
    };
    const onLeave = () => {
      setViewerHovered(false);
      hoverPick.current?.(null);
    };
    viewer?.addEventListener("pointerleave", onLeave);
    window.addEventListener("pointermove", onMove);
    return () => {
      viewer?.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("pointermove", onMove);
    };
  }, [boxRef]);
  const drag = useRef<{ kind: string; k: number; start: [number, number]; shape: Shape; pt?: number } | null>(null);

  // Drop unfinished path when switching photo, tool, or mask
  useEffect(() => {
    if (tool !== "path") {
      setDrawPts([]);
      setFreehand(null);
      freehandRef.current = [];
    }
  }, [tool]);
  useEffect(() => {
    setDrawPts([]);
    setFreehand(null);
    freehandRef.current = [];
    setSelPt(null);
  }, [photoKey, mask?.name]);
  useEffect(() => {
    setSelPt(null);
  }, [selected]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCssWidth(el.clientWidth || 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxRef]);

  // the overlay: of the whole image, computed small and stretched, and
  // zoomed in, a sharper one of the part shown, cut out of the other
  useEffect(() => {
    const c = overlay.current, fc = fine.current;
    if (!c || !fc) return;
    const clear = () => { c.width = 0; fc.width = 0; };
    const base = newMask || !mask ? { name: "", shapes: [], invert: false, values: {} } : mask;
    // the draft's mode reads on what shows; an inverted mask turns it round
    const d = draft && base.invert ? { ...draft, mode: flipMode(draft.mode) } : draft;
    const shapes = d ? [...base.shapes, d] : base.shapes;
    const peeking = peek && !draft && !pressed;
    const shown = peeking ? peek
      : (showOverlay || pressed || draft) && (mask || draft) ? { ...base, shapes } : null;
    // a hidden mask does nothing to the photo, so neither does its overlay,
    // until a shape is drawn or dragged on it, a tool adds to it, or a slider shapes it
    if (shown?.hidden && !draft && !pressed && !shaping && !(adding && !peeking)) { clear(); return; }
    if (!shown || !shown.shapes.length) { clear(); return; }
    // a range mask waits for its map: without one it would read as the whole image
    const ranged = shown.shapes.some(isRange);
    // a peeked mask is not the one being edited: it keeps the overlay's color
    const tone = (!peeking && color) || overlayColor;
    // shapes being drawn or dragged show as drawn; the engine's map would lag
    const engine = final && !draft && !pressed ? final : null;
    // a refined mask shows once, as darktable refines it: its shapes alone
    // would show first, then change as the map came in
    if (awaitFinal && !engine && !draft && !pressed) { clear(); return; }
    const at: Region | null = engine ? engine.at ?? [0, 0, 1, 1] : region && (!ranged || ranges) ? region : null;
    // a fitted view's map is the whole image, give or take its rounding
    const whole = !!at && at[0] < 0.005 && at[1] < 0.005 && at[2] > 0.995 && at[3] > 0.995;
    const paint = (cv: HTMLCanvasElement, img: ImageData) => {
      cv.width = img.width;
      cv.height = img.height;
      cv.getContext("2d")!.putImageData(img, 0, 0);
    };
    if (at) {
      paint(fc, engine ? mapPixels(engine, tone) : overlayPixels(shown, 640, W, H, ranges, tone, at));
      Object.assign(fc.style, { left: `${100 * at[0]}%`, top: `${100 * at[1]}%`,
                                width: `${100 * (at[2] - at[0])}%`, height: `${100 * (at[3] - at[1])}%` });
    } else fc.width = 0;
    if (whole || (ranged && !ranges)) { c.width = 0; return; }
    paint(c, overlayPixels(shown, 320, W, H, ranges, tone));
    // the sharp part shows through a hole, so the two tints never add up
    c.style.clipPath = at ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${100 * at[0]}% ${100 * at[1]}%, `
      + `${100 * at[2]}% ${100 * at[1]}%, ${100 * at[2]}% ${100 * at[3]}%, ${100 * at[0]}% ${100 * at[3]}%, `
      + `${100 * at[0]}% ${100 * at[1]}%)` : "";
  }, [mask, peek, ranges, final, awaitFinal, region?.join(), shaping, adding, draft, showOverlay, pressed, newMask, W, H, color?.join(), overlayColor.join()]);

  const unit = W / cssWidth;     // image pixels per CSS pixel
  const hr = HANDLE * unit;
  const at = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
  };

  // a drag may overshoot the photo into the blank space; on release what
  // must stay on the photo snaps back to its nearest point
  const onPhoto = ([x, y]: [number, number]): [number, number] => [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];

  // a new shape from a drag between two points
  const fromDrag = (t: MaskTool, [x0, y0]: [number, number], [x1, y1]: [number, number]): Shape | null => {
    if (t === "ellipse") {
      const rx = Math.max(0.02, Math.abs(x1 - x0)), ry = Math.max(0.02, (Math.abs(y1 - y0) * H) / W);
      const moved = Math.abs(x1 - x0) + Math.abs(y1 - y0) > 0.01;
      return { type: "ellipse", x: x0, y: y0, rx: moved ? rx : 0.15, ry: moved ? ry : 0.15, angle: 0, feather: 0.5 };
    }
    if (t === "gradient") {
      const dx = (x1 - x0) * W, dy = (y1 - y0) * H, len = Math.hypot(dx, dy);
      if (len < 4 * unit) return null;
      return { type: "gradient", x: (x0 + x1) / 2, y: (y0 + y1) / 2,
               angle: (Math.atan2(dy, dx) * 180) / Math.PI, width: len / diag };
    }
    return null;
  };

  const shapes = mask?.shapes ?? [];
  const sel = shapes[selected];

  // Wire keyboard actions for App.tsx (Enter, Backspace/Undo, Escape, Delete)
  const commitDrawPath = (pts: Pt[]) => {
    if (pts.length < 3) return false;
    const p = makePath(pts, DEFAULT_PATH_FEATHER, subtract ? "subtract" : "add");
    setDrawPts([]);
    setFreehand(null);
    freehandRef.current = [];
    onCreate(p);
    return true;
  };
  useEffect(() => {
    if (!pathActionsRef) return;
    pathActionsRef.current = {
      drawing: () => tool === "path" && drawPts.length > 0,
      hasSelectedPoint: () => !tool && sel?.type === "path" && selPt !== null && selPt < sel.points.length,
      finish: () => (tool === "path" && drawPts.length >= 3 ? commitDrawPath(drawPts) : false),
      undoPoint: () => {
        if (tool !== "path" || drawPts.length === 0) return false;
        setDrawPts((prev) => prev.slice(0, -1));
        return true;
      },
      cancel: () => {
        if (tool !== "path" || (drawPts.length === 0 && !freehand)) return false;
        setDrawPts([]);
        setFreehand(null);
        freehandRef.current = [];
        drag.current = null;
        return true;
      },
      deleteSelectedPoint: () => {
        if (tool || sel?.type !== "path" || selPt === null || selPt >= sel.points.length) return false;
        if (sel.points.length <= 3) return true; // claim Delete so it never deletes the mask/photo
        const nextPath = deletePoint(sel, selPt);
        const next = shapes.slice();
        next[selected] = nextPath;
        setSelPt(Math.min(selPt, nextPath.points.length - 1));
        onChange(next, true);
        return true;
      },
    };
    return () => { pathActionsRef.current = null; };
  });

  // where along a gradient's edge its bend handle sits, in diagonals from the
  // center: halfway to the photo's border on the side with more photo, clear
  // of the other handles
  const bendAt = (s: Gradient): number => {
    const a = (s.angle * Math.PI) / 180, x = s.x * W, y = s.y * H, vx = -Math.sin(a), vy = Math.cos(a);
    const room = (dir: 1 | -1) => Math.min(
      Math.abs(vx) < 1e-6 ? Infinity : ((vx * dir > 0 ? W : 0) - x) / (vx * dir),
      Math.abs(vy) < 1e-6 ? Infinity : ((vy * dir > 0 ? H : 0) - y) / (vy * dir));
    const fore = room(1), back = room(-1);
    return ((back > fore ? -1 : 1) * Math.max(Math.max(fore, back) / 2, 6 * hr)) / diag;
  };

  // dragging a handle of the selected shape
  const editShape = (kind: string, s: Shape, from: [number, number], to: [number, number], ptIdx?: number, altKey = false): Shape => {
    const dx = to[0] - from[0], dy = to[1] - from[1];
    if (isRange(s) || isPixel(s) || s.type === "object") return s;
    if (s.type === "path") {
      if (kind === "move") return movePath(s, dx, dy);
      if (kind === "pt" && ptIdx !== undefined) return movePoint(s, ptIdx, to[0], to[1]);
      if (kind === "c1" && ptIdx !== undefined) return moveHandle(s, ptIdx, 1, to[0], to[1], !altKey);
      if (kind === "c2" && ptIdx !== undefined) return moveHandle(s, ptIdx, 2, to[0], to[1], !altKey);
      return s;
    }
    if (kind === "move" && s.type !== "brush") return { ...s, x: s.x + dx, y: s.y + dy };
    if (kind === "move" && s.type === "brush")
      return { ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as [number, number]) };
    if (s.type === "ellipse") {
      const a = (s.angle * Math.PI) / 180, px = (to[0] - s.x) * W, py = (to[1] - s.y) * H;
      const along = (px * Math.cos(a) + py * Math.sin(a)) / W, across = (-px * Math.sin(a) + py * Math.cos(a)) / W;
      if (kind === "rx") return { ...s, rx: Math.max(0.01, Math.abs(along)) };
      if (kind === "ry") return { ...s, ry: Math.max(0.01, Math.abs(across)) };
      if (kind === "rotate") return { ...s, angle: (Math.atan2(py, px) * 180) / Math.PI + 90 };
      if (kind === "feather") return { ...s, feather: Math.min(0.95, Math.max(0, 1 - Math.abs(along) / s.rx)) };
    }
    if (s.type === "gradient" && kind === "bend") {
      const a = (s.angle * Math.PI) / 180, across = bendAt(s), was = s.curvature ?? 0;
      // the handle keeps its place along the edge and moves across it. a crop
      // can have taken the bend past the limit: it may stay, but grow no more
      const max = Math.max(BEND_MAX, Math.abs(was));
      const c = was - (dx * W * Math.cos(a) + dy * H * Math.sin(a)) / diag / (across * across);
      return { ...s, curvature: Math.abs(c) < 0.01 ? undefined : Math.min(max, Math.max(-max, c)) };
    }
    if (s.type === "gradient" && kind === "end") {
      const px = (to[0] - s.x) * W, py = (to[1] - s.y) * H;
      return { ...s, angle: (Math.atan2(py, px) * 180) / Math.PI, width: Math.max(0.005, (2 * Math.hypot(px, py)) / diag) };
    }
    return s;
  };

  const handle = (kind: string, x: number, y: number, k: number, cls = "", hint?: string, onReset?: () => void,
                  ptIdx?: number, r = hr) => (
    <circle key={ptIdx !== undefined ? `${kind}-${ptIdx}` : kind} className={`mh ${cls}`} cx={x} cy={y} r={r}
            onDoubleClick={onReset && ((e) => { e.stopPropagation(); onReset(); })}
            onPointerDown={(e) => {
              e.stopPropagation();
              (e.target as Element).setPointerCapture(e.pointerId);
              setPressed(true);
              onSelect(k);
              if (ptIdx !== undefined) setSelPt(ptIdx);
              else if (shapes[k]?.type === "path") setSelPt(null);
              drag.current = { kind, k, start: at(e), shape: shapes[k], pt: ptIdx };
            }}>
      {hint && <title>{hint}</title>}
    </circle>
  );

  // the rotate handle: a curved double arrow around its point, along the
  // circle it turns on
  const rotateHandle = (x: number, y: number, k: number, angle: number) => {
    const r = hr * 2.2;
    const a0 = -0.55, a1 = 0.55;
    const pt = (t: number) => [x + r * Math.sin(t), y - r * Math.cos(t) + r] as const;
    const [sx, sy] = pt(a0), [ex, ey] = pt(a1);
    const head = (px: number, py: number, dir: number) => {
      const t = Math.atan2(py - (y + r), px - x) + (dir * Math.PI) / 2;
      const h = hr * 1.1;
      return `M${px + h * Math.cos(t + 2.6)},${py + h * Math.sin(t + 2.6)} L${px},${py} L${px + h * Math.cos(t - 2.6)},${py + h * Math.sin(t - 2.6)}`;
    };
    return (
      <g key="rotate" transform={`rotate(${angle} ${x} ${y})`}>
        <path className="rot-arrow" d={`M${sx},${sy} A${r},${r} 0 0 1 ${ex},${ey} ${head(sx, sy, -1)} ${head(ex, ey, 1)}`} />
        {handle("rotate", x, y, k, "rot")}
      </g>
    );
  };

  // the selected shape's outline and feather, while the pointer is near
  const guides = (s: Shape) => {
    if (s.type === "ellipse") {
      const tr = `rotate(${s.angle} ${s.x * W} ${s.y * H})`, inner = 1 - s.feather;
      return (
        <g className="guide">
          <ellipse cx={s.x * W} cy={s.y * H} rx={s.rx * W} ry={s.ry * W} transform={tr} />
          <ellipse className="feather" cx={s.x * W} cy={s.y * H} rx={s.rx * W * inner} ry={s.ry * W * inner} transform={tr} />
        </g>
      );
    }
    if (s.type === "gradient") {
      const a = (s.angle * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a), half = (s.width * diag) / 2;
      const line = (off: number, cls: string) => {
        const cx = s.x * W + c * off, cy = s.y * H + sn * off;
        if (s.curvature) {
          // each edge of the fade bends as the middle does: a parabola, which
          // one quadratic curve draws exactly, its control point as far
          // beyond the middle as the ends fall short of it
          const pt = (across: number, along: number) =>
            `${cx + (c * along - sn * across) * diag},${cy + (sn * along + c * across) * diag}`;
          return <path key={off} className={cls} d={`M${pt(-1, -s.curvature)} Q${pt(0, s.curvature)} ${pt(1, -s.curvature)}`} />;
        }
        return <line key={off} className={cls} x1={cx - sn * diag} y1={cy + c * diag} x2={cx + sn * diag} y2={cy - c * diag} />;
      };
      return <g className="guide">{line(-half, "")}{line(0, "feather")}{line(half, "")}</g>;
    }
    if (s.type === "path") {
      const outline = svgPathD(s.points, W, H, true);
      const featherD = svgFeatherGuideD(s, W, H);
      return (
        <g className="guide">
          <path className="path-outline" d={outline} />
          {featherD && <path className="feather" d={featherD} />}
          {!tool && (
            <path className="path-hit" d={outline}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    const p = at(e);
                    const hit = nearestOnPath(s, p[0], p[1], W / H);
                    const { path: nextPath, index } = insertPointOnSegment(s, hit.seg, hit.t);
                    const next = shapes.slice();
                    next[selected] = nextPath;
                    setSelPt(index);
                    onChange(next, true);
                  }} />
          )}
        </g>
      );
    }
    return null;
  };

  const handles = (s: Shape, k: number) => {
    if (isRange(s) || isPixel(s) || s.type === "object") return [];
    if (s.type === "path") {
      const [cx, cy] = pathCenter(s);
      const out: React.ReactNode[] = [handle("move", cx * W, cy * H, k, "center")];
      if (selPt !== null && selPt >= 0 && selPt < s.points.length) {
        const pt = s.points[selPt];
        const ax = pt[0] * W, ay = pt[1] * H;
        const c1x = pt[2] * W, c1y = pt[3] * H, c2x = pt[4] * W, c2y = pt[5] * H;
        const hasC1 = Math.hypot(c1x - ax, c1y - ay) > 0.5 * unit;
        const hasC2 = Math.hypot(c2x - ax, c2y - ay) > 0.5 * unit;
        if (hasC1) {
          out.push(<line key="arm1" className="path-arm" x1={ax} y1={ay} x2={c1x} y2={c1y} />);
          out.push(handle("c1", c1x, c1y, k, "path-ctrl", undefined, undefined, selPt, hr * 0.8));
        }
        if (hasC2) {
          out.push(<line key="arm2" className="path-arm" x1={ax} y1={ay} x2={c2x} y2={c2y} />);
          out.push(handle("c2", c2x, c2y, k, "path-ctrl", undefined, undefined, selPt, hr * 0.8));
        }
      }
      s.points.forEach((pt, i) => {
        const isSmooth = Boolean(s.smooth?.[i]);
        const cls = `path-pt${selPt === i ? " sel" : ""}${isSmooth ? "" : " corner"}`;
        out.push(handle("pt", pt[0] * W, pt[1] * H, k, cls, undefined, () => {
          const next = shapes.slice();
          next[k] = toggleSmooth(s, i);
          setSelPt(i);
          onChange(next, true);
        }, i));
      });
      return out;
    }
    if (s.type === "ellipse") {
      const a = (s.angle * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
      const cx = s.x * W, cy = s.y * H, rx = s.rx * W, ry = s.ry * W, inner = 1 - s.feather;
      return [
        handle("move", cx, cy, k, "center"),
        handle("rx", cx + c * rx, cy + sn * rx, k),
        handle("ry", cx - sn * ry, cy + c * ry, k),
        rotateHandle(cx + sn * ry * 1.25, cy - c * ry * 1.25, k, s.angle),
        handle("feather", cx - c * rx * inner, cy - sn * rx * inner, k, "feather"),
      ];
    }
    if (s.type === "gradient") {
      const a = (s.angle * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a), half = (s.width * diag) / 2;
      // on the middle line, wherever the bend takes it
      const across = bendAt(s), along = -(s.curvature ?? 0) * across * across;
      return [handle("move", s.x * W, s.y * H, k, "center"),
              handle("end", s.x * W + c * half, s.y * H + sn * half, k),
              handle("bend", s.x * W + (c * along - sn * across) * diag, s.y * H + (sn * along + c * across) * diag, k, "bend",
                     t("fields.masks.bendHint"),
                     () => onChange(shapes.map((x, i) => (i === k ? { ...x, curvature: undefined } as Shape : x)), true))];
    }
    const [x, y] = s.points[0];
    return [handle("move", x * W, y * H, k, "center")];
  };

  const painting = tool === "brush";
  const pathDrawing = tool === "path";
  const boxing = tool === "object" || tool === "picker";
  const [box, setBox] = useState<[number, number, number, number] | null>(null);
  const picking = tool === "color" || tool === "luminance" || tool === "depth" || tool === "face";
  const closeHover = pathDrawing && drawPts.length >= 3 && !!cursor
    && Math.hypot((cursor[0] - drawPts[0][0]) * W, (cursor[1] - drawPts[0][1]) * H) <= Math.max(12, HANDLE * 2) * unit;
  return (
    <>
      <canvas ref={overlay} className="mask-tint" />
      <canvas ref={fine} className="mask-tint" />
      <svg ref={svg} className={`mask-svg${tool ? " drawing" : ""}${picking ? " picking" : ""}`} viewBox={`0 0 ${W} ${H}`}
           preserveAspectRatio="none"
           onDoubleClick={(e) => {
             if (pathDrawing) e.stopPropagation();
           }}
           onPointerDown={(e) => {
             if (!tool) return;
             // drawing, not panning the viewer underneath
             e.stopPropagation();
             if (picking) {
               const [x, y] = at(e);
               onPick(x, y);
               return;
             }
             if (boxing) {
               const p = at(e);
               // the pointer may run on past the photo's edge
               (e.target as Element).setPointerCapture(e.pointerId);
               drag.current = { kind: "box", k: -1, start: p, shape: shapes[0] };
               setBox([p[0], p[1], p[0], p[1]]);
               return;
             }
             if (pathDrawing) {
               const p = at(e);
               // Click near the first point closes the path (3+ points)
               if (drawPts.length >= 3
                   && Math.hypot((p[0] - drawPts[0][0]) * W, (p[1] - drawPts[0][1]) * H) <= Math.max(12, HANDLE * 2) * unit) {
                 commitDrawPath(drawPts);
                 return;
               }
               // Double-click closes the path (3+ points)
               if (e.detail >= 2 && drawPts.length >= 3) {
                 const last = drawPts[drawPts.length - 1], prev = drawPts[drawPts.length - 2];
                 const trimmed = drawPts.length > 3 && Math.hypot((last[0] - prev[0]) * W, (last[1] - prev[1]) * H) < 6 * unit
                   ? drawPts.slice(0, -1) : drawPts;
                 commitDrawPath(trimmed);
                 return;
               }
               if (drawPts.length === 0) {
                 // First press may become a freehand drag or a single click point
                 (e.target as Element).setPointerCapture(e.pointerId);
                 freehandRef.current = [p];
                 drag.current = { kind: "path-start", k: -1, start: p, shape: shapes[0] };
                 return;
               }
               // Avoid adding a duplicate point on the second click of a double-click
               const last = drawPts[drawPts.length - 1];
               if (Math.hypot((p[0] - last[0]) * W, (p[1] - last[1]) * H) >= 2 * unit) {
                 setDrawPts([...drawPts, p]);
               }
               return;
             }
             (e.target as Element).setPointerCapture(e.pointerId);
             const p = at(e);
             // marked from the start, so the overlay clears as it is painted
             const start: Shape = painting
               ? { type: "brush", points: [p], size: brush.size, hardness: brush.hardness, density: brush.density,
                   mode: subtract || brush.erase || e.altKey ? "subtract" : "add" }
               : fromDrag(tool, p, p) ?? { type: "gradient", x: p[0], y: p[1], angle: 90, width: 0.001 };
             drag.current = { kind: "create", k: -1, start: p, shape: start };
             setPressed(true);
             setDraft(painting ? start : null);
           }}
           onPointerMove={(e) => {
             const p = at(e);
             if (painting || pathDrawing) { setCursor(p); setAlt(e.altKey); }
             const d = drag.current;
             if (!d) return;
             if (d.kind === "path-start" || d.kind === "path-freehand") {
               if (d.kind === "path-start") {
                 if (Math.hypot((p[0] - d.start[0]) * W, (p[1] - d.start[1]) * H) < 6 * unit) return;
                 d.kind = "path-freehand";
               }
               const pts = freehandRef.current;
               const last = pts[pts.length - 1];
               if (Math.hypot((p[0] - last[0]) * W, (p[1] - last[1]) * H) >= 3 * unit) {
                 pts.push(p);
                 setFreehand(pts.slice());
               }
               return;
             }
             if (d.kind === "box") {
               setBox([d.start[0], d.start[1], p[0], p[1]]);
               return;
             }
             if (d.kind === "create") {
               if (painting) {
                 const b = d.shape as Brush;
                 const [lx, ly] = b.points[b.points.length - 1];
                 // a point every quarter brush width keeps the stroke smooth and small
                 if (Math.hypot((p[0] - lx) * W, (p[1] - ly) * H) >= (b.size * W) / 4) {
                   d.shape = { ...b, points: [...b.points, p] };
                   setDraft(d.shape);
                 }
               } else {
                 const s = fromDrag(tool!, d.start, p);
                 setDraft(s && subtract ? { ...s, mode: "subtract" } : s);
               }
               return;
             }
             const next = shapes.slice();
             next[d.k] = editShape(d.kind, d.shape, d.start, p, d.pt, e.altKey);
             onChange(next, false);
           }}
           onPointerUp={(e) => {
             const d = drag.current;
             drag.current = null;
             setPressed(false);
             if (!d) return;
             if (d.kind === "path-start") {
               freehandRef.current = [];
               setFreehand(null);
               setDrawPts([d.start]);
               return;
             }
             if (d.kind === "path-freehand") {
               const pts = freehandRef.current.slice();
               freehandRef.current = [];
               setFreehand(null);
               const s = simplifyFreehand(pts, W / H, 0.008, MAX_FREEHAND_POINTS, DEFAULT_PATH_FEATHER,
                                          subtract ? "subtract" : "add");
               if (s) onCreate(s);
               return;
             }
             if (d.kind === "box") {
               const [x0, y0] = onPhoto(d.start), [x1, y1] = onPhoto(at(e));
               setBox(null);
               // a click picks what is under it, a drag what is inside
               const click = Math.abs(x1 - x0) * W + Math.abs(y1 - y0) * H < 8 * unit;
               if (tool === "picker") {
                 onPickArea(click ? null : [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)], [x0, y0]);
                 return;
               }
               if (click) onObject({ points: [[x0, y0, 1]] });
               else onObject({ box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)] });
               return;
             }
             if (d.kind === "create") {
               // only the center snaps back: the far end may set a radius or
               // a gradient's angle and width from off the photo
               const f = painting ? null : fromDrag(tool!, d.start, at(e));
               const c = f && (f.type === "ellipse" || f.type === "gradient") ? onPhoto([f.x, f.y]) : null;
               const s = painting ? d.shape : f && c ? { ...f, x: c[0], y: c[1] } : f;
               setDraft(null);
               if (s) onCreate(s);
               return;
             }
             const done = shapes.slice();
             const m = done[d.k];
             if (d.kind === "move" && m && m.type !== "brush" && m.type !== "path" && !isRange(m) && !isPixel(m) && m.type !== "object") {
               const [x, y] = onPhoto([m.x, m.y]);
               done[d.k] = { ...m, x, y };
             }
             onChange(done, true);
           }}
           onPointerLeave={() => setCursor(null)}>
        {tool && <rect className="mask-catch" x={0} y={0} width={W} height={H} />}
        {/* the overlay shows the mask; guides only while the pointer is
            near, for the feather and edges the handles move */}
        {!tool && !faces && sel && (viewerHovered || pressed) && !isRange(sel) && guides(sel)}
        {!tool && !faces && sel && (viewerHovered || pressed) && handles(sel, selected)}
        {/* a gradient being dragged out shows its guides and handles as it
            grows, for show only: the drag is still drawing it */}
        {tool && !painting && draft && (draft.type === "gradient" || draft.type === "ellipse") && (
          <g className="draft-handles">{guides(draft)}{handles(draft, -1)}</g>
        )}
        {/* a click on one goes to onPick, which takes one near a face too */}
        {faces?.boxes.map(([x, y, w, h], k) => {
          const on = faces.on(k), toggle = faces.onToggle;
          return (
            <rect key={k} className={`face-box${on ? " on" : ""}`} x={x * W} y={y * H} width={w * W} height={h * H}
                  data-face-box={k} {...(toggle ? {
                    role: "checkbox", tabIndex: 0, "aria-checked": on, "aria-label": t("fields.masks.faceNth", { n: k + 1 }),
                    onKeyDown: (e: React.KeyboardEvent) => {
                      if (e.code !== "Space" && e.code !== "Enter") return;
                      e.preventDefault();
                      e.stopPropagation();
                      toggle(k);
                    },
                  } : { "aria-hidden": true })} />
          );
        })}
        {box && (
          <rect className="object-box" x={Math.min(box[0], box[2]) * W} y={Math.min(box[1], box[3]) * H}
                width={Math.abs(box[2] - box[0]) * W} height={Math.abs(box[3] - box[1]) * H} />
        )}
        {/* Path being drawn: open click-by-click curve or live freehand loop */}
        {pathDrawing && drawPts.length > 0 && (
          <g className="guide path-drawing">
            <path className="path-draft"
                  d={svgPathD(openPreviewPoints(cursor && !closeHover ? [...drawPts, cursor] : drawPts), W, H, closeHover)} />
            {drawPts.map(([px, py], i) => (
              <circle key={i} className={`mh path-pt${i === 0 && closeHover ? " path-close" : ""}`}
                      cx={px * W} cy={py * H} r={i === 0 && closeHover ? hr * 1.45 : hr} />
            ))}
          </g>
        )}
        {pathDrawing && freehand && freehand.length > 1 && (
          <g className="guide path-drawing">
            <path className="path-draft"
                  d={freehand.map(([px, py], i) => `${i ? "L" : "M"}${px * W},${py * H}`).join(" ") + " Z"} />
          </g>
        )}
        {/* Lightroom's brush: its edge, the inner circle where the feather
            starts, and a minus while it takes away */}
        {painting && cursor && (
          <g className="brush-cursor">
            <circle cx={cursor[0] * W} cy={cursor[1] * H} r={(brush.size / 2) * W} />
            {brush.hardness < 0.98 && (
              <circle className="inner" cx={cursor[0] * W} cy={cursor[1] * H} r={(brush.size / 2) * W * brush.hardness} />
            )}
            {(subtract || brush.erase || alt) && (
              <line x1={cursor[0] * W - 5 * unit} y1={cursor[1] * H} x2={cursor[0] * W + 5 * unit} y2={cursor[1] * H} />
            )}
          </g>
        )}
      </svg>
    </>
  );
}

export type { Brush, Ellipse, Gradient };
