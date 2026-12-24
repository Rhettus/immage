// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Pure Liquify geometry, path/node editing helpers, and shared UI tool state
// shared between LiquifyControls (card) and LiquifyOverlay (canvas).
import type { LiquifyNode, LiquifyNodeKind } from "./commands";

export type LiquifyTool = "edit" | "point" | "line" | "curve";
export type LiquifyNodeRef = { pathIndex: number; nodeIndex: number };
export type LiquifyUiState = {
  tool: LiquifyTool;
  selection: LiquifyNodeRef | null;
  drawingPathIndex: number | null;
};

export type LiquifyChangeHandler = (
  paths: LiquifyNode[][],
  enabled: boolean | null,
  coalesce: boolean,
  editId: string,
  gesture?: number,
) => void;

export const LIQUIFY_MAX_NODES = 100;
export const DEFAULT_RADIUS_FRAC = 0.09;
export const DEFAULT_STRENGTH_FRAC = 0.03;
export const DEFAULT_CONTROL1 = 0.5;
export const DEFAULT_CONTROL2 = 0.75;

let uiState: LiquifyUiState = { tool: "edit", selection: null, drawingPathIndex: null };
const uiListeners = new Set<() => void>();

function emitUi() {
  for (const fn of uiListeners) fn();
}

export function getLiquifyUi(): LiquifyUiState {
  return uiState;
}

export function subscribeLiquifyUi(fn: () => void): () => void {
  uiListeners.add(fn);
  return () => { uiListeners.delete(fn); };
}

export function setLiquifyTool(tool: LiquifyTool) {
  if (uiState.tool === tool) return;
  uiState = { ...uiState, tool, drawingPathIndex: null };
  emitUi();
}

export function setLiquifySelection(selection: LiquifyNodeRef | null) {
  const same =
    uiState.selection?.pathIndex === selection?.pathIndex &&
    uiState.selection?.nodeIndex === selection?.nodeIndex;
  if (same) return;
  uiState = { ...uiState, selection };
  emitUi();
}

export function setLiquifyDrawingPath(drawingPathIndex: number | null) {
  if (uiState.drawingPathIndex === drawingPathIndex) return;
  uiState = { ...uiState, drawingPathIndex };
  emitUi();
}

export function finishLiquifyPath() {
  if (uiState.drawingPathIndex === null) return;
  uiState = { ...uiState, drawingPathIndex: null };
  emitUi();
}

export function resetLiquifyUi() {
  if (uiState.tool === "edit" && uiState.selection === null && uiState.drawingPathIndex === null) return;
  uiState = { tool: "edit", selection: null, drawingPathIndex: null };
  emitUi();
}

export function clampLiquifyUi(paths: LiquifyNode[][]) {
  let { selection, drawingPathIndex } = uiState;
  if (selection && !paths[selection.pathIndex]?.[selection.nodeIndex]) selection = null;
  if (drawingPathIndex !== null && !paths[drawingPathIndex]?.length) drawingPathIndex = null;
  if (selection !== uiState.selection || drawingPathIndex !== uiState.drawingPathIndex) {
    uiState = { ...uiState, selection, drawingPathIndex };
    emitUi();
  }
}

export function countLiquifyNodes(paths: LiquifyNode[][]): number {
  let total = 0;
  for (const path of paths) total += path.length;
  return total;
}

export function nodeRadiusPx(node: LiquifyNode, w: number, h: number): number {
  return Math.hypot((node.radius[0] - node.point[0]) * w, (node.radius[1] - node.point[1]) * h);
}

export function nodeStrengthPx(node: LiquifyNode, w: number, h: number): number {
  return Math.hypot((node.strength[0] - node.point[0]) * w, (node.strength[1] - node.point[1]) * h);
}

export function scalePointOffset(
  center: [number, number],
  handle: [number, number],
  newDistPx: number,
  w: number,
  h: number,
): [number, number] {
  const dx = (handle[0] - center[0]) * w;
  const dy = (handle[1] - center[1]) * h;
  const len = Math.hypot(dx, dy);
  const ux = len > 1e-4 ? dx / len : 1;
  const uy = len > 1e-4 ? dy / len : 0;
  return [center[0] + (ux * newDistPx) / Math.max(w, 1), center[1] + (uy * newDistPx) / Math.max(h, 1)];
}

export function rotatePointOffset(
  center: [number, number],
  handle: [number, number],
  deltaRad: number,
  w: number,
  h: number,
): [number, number] {
  const dx = (handle[0] - center[0]) * w;
  const dy = (handle[1] - center[1]) * h;
  const c = Math.cos(deltaRad);
  const s = Math.sin(deltaRad);
  return [
    center[0] + (dx * c - dy * s) / Math.max(w, 1),
    center[1] + (dx * s + dy * c) / Math.max(h, 1),
  ];
}

export function makeLiquifyNode(
  x: number,
  y: number,
  w: number,
  h: number,
  opts?: { type?: LiquifyNodeKind; nodeType?: number; warpType?: number; prevPoint?: [number, number] },
): LiquifyNode {
  const type = opts?.type ?? "move";
  const scale = Math.min(w, h);
  const rx = x + (DEFAULT_RADIUS_FRAC * scale) / Math.max(w, 1);
  const sx = x + (DEFAULT_STRENGTH_FRAC * scale) / Math.max(w, 1);
  let ctrl1: [number, number] = [0, 0];
  let ctrl2: [number, number] = [0, 0];
  if (type === "curve" && opts?.prevPoint) {
    const [px, py] = opts.prevPoint;
    ctrl1 = [(2 * px + x) / 3, (2 * py + y) / 3];
    ctrl2 = [(px + 2 * x) / 3, (py + 2 * y) / 3];
  }
  return {
    type,
    node_type: opts?.nodeType ?? 0,
    point: [x, y],
    strength: [sx, y],
    radius: [rx, y],
    ctrl1,
    ctrl2,
    control1: DEFAULT_CONTROL1,
    control2: DEFAULT_CONTROL2,
    warp_type: opts?.warpType ?? 0,
  };
}

function clonePaths(paths: LiquifyNode[][]): LiquifyNode[][] {
  return paths.map((path) => path.map((node) => ({
    ...node,
    point: [...node.point] as [number, number],
    strength: [...node.strength] as [number, number],
    radius: [...node.radius] as [number, number],
    ctrl1: [...node.ctrl1] as [number, number],
    ctrl2: [...node.ctrl2] as [number, number],
  })));
}

export function moveLiquifyNode(
  paths: LiquifyNode[][],
  pathIndex: number,
  nodeIndex: number,
  newPoint: [number, number],
): LiquifyNode[][] {
  const next = clonePaths(paths);
  const path = next[pathIndex];
  const node = path?.[nodeIndex];
  if (!node) return paths;
  const dx = newPoint[0] - node.point[0];
  const dy = newPoint[1] - node.point[1];
  node.point = [newPoint[0], newPoint[1]];
  node.radius = [node.radius[0] + dx, node.radius[1] + dy];
  node.strength = [node.strength[0] + dx, node.strength[1] + dy];
  if (node.type === "curve") {
    node.ctrl2 = [node.ctrl2[0] + dx, node.ctrl2[1] + dy];
  }
  const nx = path[nodeIndex + 1];
  if (nx?.type === "curve") {
    nx.ctrl1 = [nx.ctrl1[0] + dx, nx.ctrl1[1] + dy];
  }
  return next;
}

function mirrorOppositeHandle(
  anchor: [number, number],
  moved: [number, number],
  other: [number, number],
  nodeType: number,
  w: number,
  h: number,
): [number, number] | null {
  if (nodeType === 2) {
    return [2 * anchor[0] - moved[0], 2 * anchor[1] - moved[1]];
  }
  if (nodeType === 1) {
    const dx = (anchor[0] - moved[0]) * w;
    const dy = (anchor[1] - moved[1]) * h;
    const dirLen = Math.hypot(dx, dy);
    if (dirLen < 1e-4) return null;
    const otherLen = Math.hypot((other[0] - anchor[0]) * w, (other[1] - anchor[1]) * h);
    return [
      anchor[0] + ((dx / dirLen) * otherLen) / Math.max(w, 1),
      anchor[1] + ((dy / dirLen) * otherLen) / Math.max(h, 1),
    ];
  }
  return null;
}

export function moveLiquifyCtrl1(
  paths: LiquifyNode[][],
  pathIndex: number,
  nodeIndex: number,
  pt: [number, number],
  w: number,
  h: number,
): LiquifyNode[][] {
  const next = clonePaths(paths);
  const path = next[pathIndex];
  const node = path?.[nodeIndex];
  if (!node || node.type !== "curve") return paths;
  node.ctrl1 = [pt[0], pt[1]];
  const prev = path[nodeIndex - 1];
  if (prev) {
    if (prev.node_type === 3) prev.node_type = 1;
    if (prev.type === "curve") {
      const mirrored = mirrorOppositeHandle(prev.point, pt, prev.ctrl2, prev.node_type, w, h);
      if (mirrored) prev.ctrl2 = mirrored;
    }
  }
  return next;
}

export function moveLiquifyCtrl2(
  paths: LiquifyNode[][],
  pathIndex: number,
  nodeIndex: number,
  pt: [number, number],
  w: number,
  h: number,
): LiquifyNode[][] {
  const next = clonePaths(paths);
  const path = next[pathIndex];
  const node = path?.[nodeIndex];
  if (!node || node.type !== "curve") return paths;
  node.ctrl2 = [pt[0], pt[1]];
  if (node.node_type === 3) node.node_type = 1;
  const nx = path[nodeIndex + 1];
  if (nx?.type === "curve") {
    const mirrored = mirrorOppositeHandle(node.point, pt, nx.ctrl1, node.node_type, w, h);
    if (mirrored) nx.ctrl1 = mirrored;
  }
  return next;
}

export function updateLiquifyNode(
  paths: LiquifyNode[][],
  pathIndex: number,
  nodeIndex: number,
  updater: (node: LiquifyNode, path: LiquifyNode[]) => void,
): LiquifyNode[][] {
  const next = clonePaths(paths);
  const path = next[pathIndex];
  const node = path?.[nodeIndex];
  if (!node) return paths;
  updater(node, path);
  return next;
}

export function deleteLiquifyNode(
  paths: LiquifyNode[][],
  pathIndex: number,
  nodeIndex: number,
): { paths: LiquifyNode[][]; selection: LiquifyNodeRef | null } {
  const path = paths[pathIndex];
  if (!path?.[nodeIndex]) return { paths, selection: null };
  const next = clonePaths(paths);
  if (path.length <= 1) {
    next.splice(pathIndex, 1);
    const nextSel = next.length > 0 ? { pathIndex: Math.min(pathIndex, next.length - 1), nodeIndex: 0 } : null;
    return { paths: next, selection: nextSel };
  }
  const targetPath = next[pathIndex];
  targetPath.splice(nodeIndex, 1);
  if (nodeIndex === 0) {
    targetPath[0].type = "move";
    targetPath[0].ctrl1 = [0, 0];
    targetPath[0].ctrl2 = [0, 0];
  }
  return {
    paths: next,
    selection: { pathIndex, nodeIndex: Math.min(nodeIndex, targetPath.length - 1) },
  };
}

export function deleteLiquifyPath(
  paths: LiquifyNode[][],
  pathIndex: number,
): { paths: LiquifyNode[][]; selection: LiquifyNodeRef | null } {
  if (!paths[pathIndex]) return { paths, selection: null };
  const next = clonePaths(paths);
  next.splice(pathIndex, 1);
  const nextSel = next.length > 0 ? { pathIndex: Math.min(pathIndex, next.length - 1), nodeIndex: 0 } : null;
  return { paths: next, selection: nextSel };
}

export function pathSvgD(path: LiquifyNode[], w: number, h: number): string {
  if (path.length === 0) return "";
  const parts = [`M ${path[0].point[0] * w} ${path[0].point[1] * h}`];
  for (let i = 1; i < path.length; i++) {
    const n = path[i];
    if (n.type === "curve") {
      parts.push(`C ${n.ctrl1[0] * w} ${n.ctrl1[1] * h}, ${n.ctrl2[0] * w} ${n.ctrl2[1] * h}, ${n.point[0] * w} ${n.point[1] * h}`);
    } else {
      parts.push(`L ${n.point[0] * w} ${n.point[1] * h}`);
    }
  }
  return parts.join(" ");
}

function pointSegmentDistPx(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function cubicAt(p0: [number, number], c1: [number, number], c2: [number, number], p1: [number, number], t: number): [number, number] {
  const u = 1 - t;
  const u2 = u * u;
  const t2 = t * t;
  return [
    u2 * u * p0[0] + 3 * u2 * t * c1[0] + 3 * u * t2 * c2[0] + t2 * t * p1[0],
    u2 * u * p0[1] + 3 * u2 * t * c1[1] + 3 * u * t2 * c2[1] + t2 * t * p1[1],
  ];
}

export function hitTestLiquifyPath(
  paths: LiquifyNode[][],
  x: number,
  y: number,
  w: number,
  h: number,
  maxDistPx: number,
): number {
  const px = x * w;
  const py = y * h;
  let bestIdx = -1;
  let bestDist = maxDistPx;
  for (let pIdx = 0; pIdx < paths.length; pIdx++) {
    const path = paths[pIdx];
    for (let i = 1; i < path.length; i++) {
      const prev = path[i - 1];
      const cur = path[i];
      if (cur.type === "curve") {
        let ax = prev.point[0] * w;
        let ay = prev.point[1] * h;
        const steps = 20;
        for (let s = 1; s <= steps; s++) {
          const [bxn, byn] = cubicAt(prev.point, cur.ctrl1, cur.ctrl2, cur.point, s / steps);
          const bx = bxn * w;
          const by = byn * h;
          const d = pointSegmentDistPx(px, py, ax, ay, bx, by);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = pIdx;
          }
          ax = bx;
          ay = by;
        }
      } else {
        const d = pointSegmentDistPx(
          px, py,
          prev.point[0] * w, prev.point[1] * h,
          cur.point[0] * w, cur.point[1] * h,
        );
        if (d < bestDist) {
          bestDist = d;
          bestIdx = pIdx;
        }
      }
    }
  }
  return bestIdx;
}

export function findLiquifyWheelTarget(
  paths: LiquifyNode[][],
  x: number,
  y: number,
  w: number,
  h: number,
  selection: LiquifyNodeRef | null,
  minHitPx: number,
): LiquifyNodeRef | null {
  const px = x * w;
  const py = y * h;
  const hitsNode = (node: LiquifyNode) => {
    const distCenter = Math.hypot(px - node.point[0] * w, py - node.point[1] * h);
    const limit = Math.max(nodeRadiusPx(node, w, h), minHitPx);
    if (distCenter <= limit) return true;
    const distStrength = Math.hypot(px - node.strength[0] * w, py - node.strength[1] * h);
    return distStrength <= minHitPx;
  };
  if (selection) {
    const sel = paths[selection.pathIndex]?.[selection.nodeIndex];
    if (sel && hitsNode(sel)) return selection;
  }
  for (let pIdx = 0; pIdx < paths.length; pIdx++) {
    const path = paths[pIdx];
    for (let nIdx = 0; nIdx < path.length; nIdx++) {
      if (hitsNode(path[nIdx])) return { pathIndex: pIdx, nodeIndex: nIdx };
    }
  }
  return null;
}
