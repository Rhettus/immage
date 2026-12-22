// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Interactive on-canvas SVG overlay for Liquify paths, warps, and Bezier handles.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LiquifyNode, LiquifyState } from "./commands";
import { t } from "./i18n";
import {
  LIQUIFY_MAX_NODES,
  clampLiquifyUi,
  countLiquifyNodes,
  deleteLiquifyNode,
  deleteLiquifyPath,
  findLiquifyWheelTarget,
  finishLiquifyPath,
  getLiquifyUi,
  hitTestLiquifyPath,
  makeLiquifyNode,
  moveLiquifyCtrl1,
  moveLiquifyCtrl2,
  moveLiquifyNode,
  nodeRadiusPx,
  nodeStrengthPx,
  pathSvgD,
  rotatePointOffset,
  scalePointOffset,
  setLiquifyDrawingPath,
  setLiquifySelection,
  setLiquifyTool,
  subscribeLiquifyUi,
  updateLiquifyNode,
  type LiquifyChangeHandler,
  type LiquifyNodeRef,
} from "./liquify";

type DragKind =
  | "center"
  | "radius"
  | "strength"
  | "ctrl1"
  | "ctrl2"
  | "hardness1"
  | "hardness2"
  | "new-point"
  | "new-path-node";

interface DragState {
  kind: DragKind;
  pointerId: number;
  pathIndex: number;
  nodeIndex: number;
  gesture: number;
  startNorm: [number, number];
  moved: boolean;
  dirty: boolean;
  latestPaths: LiquifyNode[][];
  enableOnCommit: boolean | null;
}

let nextLiquifyGesture = 1;

export function LiquifyOverlay({
  image,
  state,
  onChange,
  onRegisterWheel,
}: {
  image: { w: number; h: number };
  state: LiquifyState;
  onChange: LiquifyChangeHandler;
  onRegisterWheel?: (fn: ((e: WheelEvent) => boolean) | null) => void;
}) {
  const W = image.w;
  const H = image.h;
  const minDim = Math.min(W, H);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [cssWidth, setCssWidth] = useState(1);
  const [localPaths, setLocalPaths] = useState<LiquifyNode[][] | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const ui = useSyncExternalStore(subscribeLiquifyUi, getLiquifyUi);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const update = () => setCssWidth(el.clientWidth || 1);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [W]);

  const paths = localPaths ?? state.paths;

  useEffect(() => {
    if (!dragRef.current) clampLiquifyUi(state.paths);
  }, [state.paths]);

  const unit = W / Math.max(cssWidth, 1);

  const toNorm = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svgRef.current!.getBoundingClientRect();
    return [
      (e.clientX - r.left) / Math.max(r.width, 1),
      (e.clientY - r.top) / Math.max(r.height, 1),
    ];
  };

  const wheelRef = useRef<(e: WheelEvent) => boolean>(() => false);
  wheelRef.current = (e: WheelEvent) => {
    if (!state.enabled && ui.tool === "edit") return false;
    const el = svgRef.current;
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      return false;
    }
    const [x, y] = toNorm(e);
    const target = findLiquifyWheelTarget(paths, x, y, W, H, ui.selection, 18 * unit);
    if (!target) return false;

    const d = Math.max(-50, Math.min(50, e.deltaY || e.deltaX));
    if (!d) return true;
    const notches = -d / 40;
    const next = updateLiquifyNode(paths, target.pathIndex, target.nodeIndex, (n) => {
      if (e.ctrlKey || e.metaKey) {
        n.strength = rotatePointOffset(n.point, n.strength, notches * (Math.PI / 36), W, H);
      } else if (e.shiftKey) {
        const cur = nodeStrengthPx(n, W, H);
        const minS = 0.002 * minDim;
        const nextPx = cur < minS && notches > 0
          ? minS * Math.pow(1.12, notches)
          : Math.max(0, Math.min(minDim * 0.75, cur * Math.pow(1.08, notches)));
        n.strength = scalePointOffset(n.point, n.strength, nextPx, W, H);
      } else {
        const cur = nodeRadiusPx(n, W, H);
        const nextPx = Math.max(0.005 * minDim, Math.min(minDim * 0.75, cur * Math.pow(1.06, notches)));
        n.radius = scalePointOffset(n.point, n.radius, nextPx, W, H);
      }
    });
    setLiquifySelection(target);
    onChange(next, null, true, "wheel");
    return true;
  };

  useEffect(() => {
    if (!onRegisterWheel) return;
    const fn = (e: WheelEvent) => wheelRef.current(e);
    onRegisterWheel(fn);
    return () => onRegisterWheel(null);
  }, [onRegisterWheel]);

  const startDrag = (
    kind: DragKind,
    pathIndex: number,
    nodeIndex: number,
    e: React.PointerEvent,
    initialPaths: LiquifyNode[][],
    enableOnCommit: boolean | null = null,
    gesture = nextLiquifyGesture++,
    dirty = false,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startNorm = toNorm(e);
    dragRef.current = {
      kind,
      pointerId: e.pointerId,
      pathIndex,
      nodeIndex,
      gesture,
      startNorm,
      moved: false,
      dirty,
      latestPaths: initialPaths,
      enableOnCommit,
    };
    svgRef.current?.setPointerCapture(e.pointerId);
    setLocalPaths(initialPaths);
    setLiquifySelection({ pathIndex, nodeIndex });
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (ui.tool === "edit") return;
    e.preventDefault();
    e.stopPropagation();

    if (e.button === 2) {
      if (ui.drawingPathIndex !== null) finishLiquifyPath();
      else setLiquifyTool("edit");
      return;
    }
    if (e.button !== 0) return;

    const total = countLiquifyNodes(paths);
    const maxNodes = state.max_nodes ?? LIQUIFY_MAX_NODES;
    if (total >= maxNodes) return;

    const [x, y] = toNorm(e);
    const clampedX = Math.max(0, Math.min(1, x));
    const clampedY = Math.max(0, Math.min(1, y));

    if (ui.tool === "point") {
      const node = makeLiquifyNode(clampedX, clampedY, W, H, { type: "move", nodeType: 0, warpType: 0 });
      const nextPaths = [...paths, [node]];
      const pathIndex = nextPaths.length - 1;
      const gesture = nextLiquifyGesture++;
      onChange(nextPaths, true, true, "point", gesture);
      startDrag("new-point", pathIndex, 0, e, nextPaths, true, gesture, true);
      return;
    }

    const isCurve = ui.tool === "curve";
    const nodeType = isCurve ? 3 : 0;
    const activeIdx = ui.drawingPathIndex !== null && paths[ui.drawingPathIndex]
      ? ui.drawingPathIndex
      : null;

    let nextPaths: LiquifyNode[][];
    let pathIndex: number;
    let nodeIndex: number;

    if (activeIdx === null) {
      const node = makeLiquifyNode(clampedX, clampedY, W, H, { type: "move", nodeType, warpType: 0 });
      nextPaths = [...paths, [node]];
      pathIndex = nextPaths.length - 1;
      nodeIndex = 0;
      setLiquifyDrawingPath(pathIndex);
    } else {
      const activePath = paths[activeIdx];
      const prev = activePath[activePath.length - 1];
      const node = makeLiquifyNode(clampedX, clampedY, W, H, {
        type: isCurve ? "curve" : "line",
        nodeType,
        warpType: prev?.warp_type ?? 0,
        prevPoint: prev?.point,
      });
      nextPaths = paths.map((p, idx) => (idx === activeIdx ? [...p, node] : p));
      pathIndex = activeIdx;
      nodeIndex = nextPaths[activeIdx].length - 1;
    }

    const gesture = nextLiquifyGesture++;
    onChange(nextPaths, true, true, "draw-node", gesture);
    startDrag("new-path-node", pathIndex, nodeIndex, e, nextPaths, true, gesture, true);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    const [x, y] = toNorm(e);
    const distStartPx = Math.hypot((x - d.startNorm[0]) * W, (y - d.startNorm[1]) * H);
    if (distStartPx > 4 * unit) d.moved = true;

    let next = d.latestPaths;
    const path = d.latestPaths[d.pathIndex];
    const node = path?.[d.nodeIndex];
    if (!node) return;

    if (d.kind === "center" || (d.kind === "new-path-node" && d.moved)) {
      next = moveLiquifyNode(d.latestPaths, d.pathIndex, d.nodeIndex, [x, y]);
    } else if (d.kind === "new-point") {
      if (d.moved) {
        next = updateLiquifyNode(d.latestPaths, d.pathIndex, d.nodeIndex, (n) => {
          n.strength = [x, y];
        });
      }
    } else if (d.kind === "strength") {
      next = updateLiquifyNode(d.latestPaths, d.pathIndex, d.nodeIndex, (n) => {
        n.strength = [x, y];
      });
    } else if (d.kind === "radius") {
      next = updateLiquifyNode(d.latestPaths, d.pathIndex, d.nodeIndex, (n) => {
        n.radius = [x, y];
      });
    } else if (d.kind === "hardness1" || d.kind === "hardness2") {
      const rPx = Math.max(nodeRadiusPx(node, W, H), 1e-4);
      const frac = Math.max(0, Math.min(1, Math.hypot((x - node.point[0]) * W, (y - node.point[1]) * H) / rPx));
      next = updateLiquifyNode(d.latestPaths, d.pathIndex, d.nodeIndex, (n) => {
        if (d.kind === "hardness1") n.control1 = frac;
        else n.control2 = frac;
      });
    } else if (d.kind === "ctrl1") {
      next = moveLiquifyCtrl1(d.latestPaths, d.pathIndex, d.nodeIndex, [x, y], W, H);
    } else if (d.kind === "ctrl2") {
      next = moveLiquifyCtrl2(d.latestPaths, d.pathIndex, d.nodeIndex, [x, y], W, H);
    }

    if (next === d.latestPaths) return;
    d.dirty = true;
    d.latestPaths = next;
    setLocalPaths(next);
    onChange(next, d.enableOnCommit, true, d.kind, d.gesture);
  };

  const endDrag = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (svgRef.current?.hasPointerCapture(e.pointerId)) {
      svgRef.current.releasePointerCapture(e.pointerId);
    }
    const finalPaths = d.latestPaths;
    setLocalPaths(null);
    if (d.dirty) {
      onChange(finalPaths, d.enableOnCommit, false, d.kind, d.gesture);
    }
  };

  const handleNodePointerDown = (ref: LiquifyNodeRef, e: React.PointerEvent) => {
    if (ui.tool !== "edit") return;
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
      const res = deleteLiquifyNode(paths, ref.pathIndex, ref.nodeIndex);
      setLiquifySelection(res.selection);
      onChange(res.paths, null, false, `delete-node:${performance.now()}`);
      return;
    }
    if (e.button !== 0) return;
    startDrag("center", ref.pathIndex, ref.nodeIndex, e, paths);
  };

  const handlePathPointerDown = (pathIndex: number, e: React.PointerEvent) => {
    if (ui.tool !== "edit") return;
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
      const res = deleteLiquifyPath(paths, pathIndex);
      setLiquifySelection(res.selection);
      onChange(res.paths, null, false, `delete-path:${performance.now()}`);
      return;
    }
    if (e.button === 0 && paths[pathIndex]?.length) {
      e.stopPropagation();
      const [x, y] = toNorm(e);
      let bestIdx = 0;
      let bestDist = Infinity;
      paths[pathIndex].forEach((n, idx) => {
        const d = Math.hypot((x - n.point[0]) * W, (y - n.point[1]) * H);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = idx;
        }
      });
      setLiquifySelection({ pathIndex, nodeIndex: bestIdx });
    }
  };

  if (W <= 0 || H <= 0) return null;

  const showGuides = state.enabled || ui.tool !== "edit";
  const isDrawing = ui.tool !== "edit";
  const selRef = showGuides && ui.selection && paths[ui.selection.pathIndex]?.[ui.selection.nodeIndex]
    ? ui.selection
    : null;
  const selPath = selRef ? paths[selRef.pathIndex] : null;
  const selNode = selRef && selPath ? selPath[selRef.nodeIndex] : null;
  const prevNode = selRef && selPath && selRef.nodeIndex > 0 ? selPath[selRef.nodeIndex - 1] : null;
  const nextNode = selRef && selPath && selRef.nodeIndex + 1 < selPath.length ? selPath[selRef.nodeIndex + 1] : null;

  const hr = 5 * unit;
  const selR = 6 * unit;
  const nodeR = 4.2 * unit;

  const strengthArrowPoints = (n: LiquifyNode) => {
    const px = n.point[0] * W;
    const py = n.point[1] * H;
    const sx = n.strength[0] * W;
    const sy = n.strength[1] * H;
    const dx = sx - px;
    const dy = sy - py;
    const len = Math.hypot(dx, dy);
    if (len < 2 * unit) return null;
    const ux = dx / len;
    const uy = dy / len;
    const head = Math.min(8 * unit, len * 0.45);
    const wing = 4 * unit;
    return `M ${sx - ux * head + uy * wing} ${sy - uy * head - ux * wing} L ${sx} ${sy} L ${sx - ux * head - uy * wing} ${sy - uy * head + ux * wing}`;
  };

  return (
    <svg
      ref={svgRef}
      className={`mask-svg liquify-svg${isDrawing ? " drawing" : ""}`}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      aria-label={t("fields.liquify.overlayLabel")}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onContextMenu={(e) => {
        if (isDrawing || hitTestLiquifyPath(paths, ...toNorm(e), W, H, 12 * unit) >= 0) {
          e.preventDefault();
        }
      }}
    >
      {isDrawing && <rect className="mask-catch" x={0} y={0} width={W} height={H} />}

      {showGuides && paths.map((path, pIdx) => {
        const d = pathSvgD(path, W, H);
        if (!d || path.length < 2) return null;
        return (
          <g key={`path-${pIdx}`}>
            <path className="liq-line under" d={d} />
            <path className="liq-line" d={d} />
            {!isDrawing && (
              <path
                className="liq-path-hit"
                d={d}
                strokeWidth={14 * unit}
                onPointerDown={(e) => handlePathPointerDown(pIdx, e)}
                onContextMenu={(e) => e.preventDefault()}
              />
            )}
          </g>
        );
      })}

      {showGuides && selNode && selRef && (() => {
        const cx = selNode.point[0] * W;
        const cy = selNode.point[1] * H;
        const rPx = nodeRadiusPx(selNode, W, H);
        const rx = selNode.radius[0] * W;
        const ry = selNode.radius[1] * H;
        const sx = selNode.strength[0] * W;
        const sy = selNode.strength[1] * H;
        const sPx = nodeStrengthPx(selNode, W, H);
        const h1x = cx + (rx - cx) * selNode.control1;
        const h1y = cy + (ry - cy) * selNode.control1;
        const h2x = cx + (rx - cx) * selNode.control2;
        const h2y = cy + (ry - cy) * selNode.control2;
        const arrow = selNode.warp_type === 0 ? strengthArrowPoints(selNode) : null;

        return (
          <g className="liq-gizmo">
            {/* Outer radius and dashed hardness rings */}
            <circle className="liq-ring under" cx={cx} cy={cy} r={rPx} />
            <circle className="liq-ring" cx={cx} cy={cy} r={rPx} />
            <circle className="liq-ring hardness under" cx={cx} cy={cy} r={rPx * selNode.control1} />
            <circle className="liq-ring hardness" cx={cx} cy={cy} r={rPx * selNode.control1} />
            <circle className="liq-ring hardness under" cx={cx} cy={cy} r={rPx * selNode.control2} />
            <circle className="liq-ring hardness" cx={cx} cy={cy} r={rPx * selNode.control2} />

            {/* Radius ray & hardness handles */}
            <line className="liq-spoke under" x1={cx} y1={cy} x2={rx} y2={ry} />
            <line className="liq-spoke" x1={cx} y1={cy} x2={rx} y2={ry} />

            {/* Linear strength arrow or radial Grow/Shrink ring */}
            {selNode.warp_type === 0 ? (
              <>
                <line className="liq-strength under" x1={cx} y1={cy} x2={sx} y2={sy} />
                <line className="liq-strength" x1={cx} y1={cy} x2={sx} y2={sy} />
                {arrow && (
                  <>
                    <path className="liq-strength under" d={arrow} />
                    <path className="liq-strength" d={arrow} />
                  </>
                )}
              </>
            ) : (
              <>
                <circle
                  className={`liq-ring radial under${selNode.warp_type === 1 ? " grow" : " shrink"}`}
                  cx={cx}
                  cy={cy}
                  r={sPx}
                />
                <circle
                  className={`liq-ring radial${selNode.warp_type === 1 ? " grow" : " shrink"}`}
                  cx={cx}
                  cy={cy}
                  r={sPx}
                />
                <line className="liq-strength under" x1={cx} y1={cy} x2={sx} y2={sy} />
                <line className="liq-strength" x1={cx} y1={cy} x2={sx} y2={sy} />
              </>
            )}

            {/* Bezier control handles for curve segments touching this node */}
            {selNode.type === "curve" && prevNode && (
              <>
                <line
                  className="liq-tangent under"
                  x1={prevNode.point[0] * W}
                  y1={prevNode.point[1] * H}
                  x2={selNode.ctrl1[0] * W}
                  y2={selNode.ctrl1[1] * H}
                />
                <line
                  className="liq-tangent"
                  x1={prevNode.point[0] * W}
                  y1={prevNode.point[1] * H}
                  x2={selNode.ctrl1[0] * W}
                  y2={selNode.ctrl1[1] * H}
                />
                <line className="liq-tangent under" x1={cx} y1={cy} x2={selNode.ctrl2[0] * W} y2={selNode.ctrl2[1] * H} />
                <line className="liq-tangent" x1={cx} y1={cy} x2={selNode.ctrl2[0] * W} y2={selNode.ctrl2[1] * H} />
                <circle
                  className="liq-handle ctrl"
                  cx={selNode.ctrl1[0] * W}
                  cy={selNode.ctrl1[1] * H}
                  r={hr}
                  onPointerDown={(e) => {
                    if (ui.tool === "edit" && e.button === 0) startDrag("ctrl1", selRef.pathIndex, selRef.nodeIndex, e, paths);
                  }}
                />
                <circle
                  className="liq-handle ctrl"
                  cx={selNode.ctrl2[0] * W}
                  cy={selNode.ctrl2[1] * H}
                  r={hr}
                  onPointerDown={(e) => {
                    if (ui.tool === "edit" && e.button === 0) startDrag("ctrl2", selRef.pathIndex, selRef.nodeIndex, e, paths);
                  }}
                />
              </>
            )}

            {nextNode && nextNode.type === "curve" && (
              <>
                <line className="liq-tangent under" x1={cx} y1={cy} x2={nextNode.ctrl1[0] * W} y2={nextNode.ctrl1[1] * H} />
                <line className="liq-tangent" x1={cx} y1={cy} x2={nextNode.ctrl1[0] * W} y2={nextNode.ctrl1[1] * H} />
                <circle
                  className="liq-handle ctrl"
                  cx={nextNode.ctrl1[0] * W}
                  cy={nextNode.ctrl1[1] * H}
                  r={hr}
                  onPointerDown={(e) => {
                    if (ui.tool === "edit" && e.button === 0) startDrag("ctrl1", selRef.pathIndex, selRef.nodeIndex + 1, e, paths);
                  }}
                />
              </>
            )}

            {/* Hardness, radius, and strength draggable handles */}
            <circle
              className="liq-handle hardness"
              cx={h1x}
              cy={h1y}
              r={hr * 0.85}
              onPointerDown={(e) => {
                if (ui.tool === "edit" && e.button === 0) startDrag("hardness1", selRef.pathIndex, selRef.nodeIndex, e, paths);
              }}
            />
            <circle
              className="liq-handle hardness"
              cx={h2x}
              cy={h2y}
              r={hr * 0.85}
              onPointerDown={(e) => {
                if (ui.tool === "edit" && e.button === 0) startDrag("hardness2", selRef.pathIndex, selRef.nodeIndex, e, paths);
              }}
            />
            <circle
              className="liq-handle radius"
              cx={rx}
              cy={ry}
              r={hr}
              onPointerDown={(e) => {
                if (ui.tool === "edit" && e.button === 0) startDrag("radius", selRef.pathIndex, selRef.nodeIndex, e, paths);
              }}
            />
            <circle
              className="liq-handle strength"
              cx={sx}
              cy={sy}
              r={hr}
              onPointerDown={(e) => {
                if (ui.tool === "edit" && e.button === 0) startDrag("strength", selRef.pathIndex, selRef.nodeIndex, e, paths);
              }}
            />
          </g>
        );
      })()}

      {/* All node centers */}
      {showGuides && paths.map((path, pIdx) =>
        path.map((node, nIdx) => {
          const isSel = selRef?.pathIndex === pIdx && selRef?.nodeIndex === nIdx;
          const cx = node.point[0] * W;
          const cy = node.point[1] * H;
          return (
            <g key={`node-${pIdx}-${nIdx}`} className={`liq-node-group${isSel ? " selected" : ""}`}>
              <circle className="liq-node under" cx={cx} cy={cy} r={(isSel ? selR : nodeR) + 1.5 * unit} />
              <circle
                className={`liq-node${isSel ? " selected" : ""}`}
                cx={cx}
                cy={cy}
                r={isSel ? selR : nodeR}
                onPointerDown={(e) => handleNodePointerDown({ pathIndex: pIdx, nodeIndex: nIdx }, e)}
                onContextMenu={(e) => e.preventDefault()}
              />
            </g>
          );
        }),
      )}
    </svg>
  );
}
