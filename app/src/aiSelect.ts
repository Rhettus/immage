// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The parts of an AI selection that do not depend on the window: which model
// and engine kind each choice takes, the shape and recipe a result is kept
// as, and the commands that run it. The Masks panel (App.tsx) and the MCP
// mask tools (mcp/masks.ts) share it. No React, and no model download: that
// is the panel's (aiModel.ts, withModel).
import { commands } from "./commands";
import { FACE_MODEL, FACE_MODEL_MISSING } from "./aiModel";
import type { AiKind } from "./MasksPanel";
import type { AiRecipe, Backdrop, ObjectPath, PixelRef, Shape } from "./masks";

export const SUBJECT_MODEL = "mask-subject-birefnet-lite", SCENE_MODEL = "mask-scene-segformer-b2",
  OBJECT_MODEL = "mask-object-sam21-small", DEPTH_MODEL = "mask-depth-da2-small";

const scene = (what: string) => ({ model: SCENE_MODEL, working: `finding ${what}…` });
// the one-click selections: Subject, Background, and People and the parts of
// a landscape, which all come from the one scene model
export const AI_KINDS: Record<AiKind, { model: string; kind: string; working: string; label: string }> = {
  subject: { model: SUBJECT_MODEL, kind: "subject", working: "finding the subject…", label: "Subject" },
  background: { model: SUBJECT_MODEL, kind: "subject", working: "finding the background…", label: "Background" },
  people: { kind: "people", ...scene("people"), label: "People" },
  sky: { kind: "sky", ...scene("the sky"), label: "Sky" },
  water: { kind: "water", ...scene("water"), label: "Water" },
  vegetation: { kind: "vegetation", ...scene("vegetation"), label: "Vegetation" },
  mountains: { kind: "mountains", ...scene("mountains"), label: "Mountains" },
  ground: { kind: "ground", ...scene("natural ground"), label: "Natural Ground" },
  architecture: { kind: "architecture", ...scene("architecture"), label: "Architecture" },
  artificial_ground: { kind: "artificial_ground", ...scene("artificial ground"), label: "Artificial Ground" },
};

// the selections that bring a plain background's color when they start a mask
export const takesBackdrop = (kind: string) => kind === "subject" || kind === "people" || kind === "object";

export const FACE_PARTS = ["face", "skin", "eyebrows", "eyes", "nose", "lips", "mouth", "ears", "hair", "neck"] as const;
export type FacePart = typeof FACE_PARTS[number];

export type Outline = { paths: ObjectPath[]; backdrop?: Backdrop; pixels?: PixelRef };

// an AI command's reply: the paths, or with a backdrop or stored pixels, both
export function outlineReply(reply: unknown): Outline {
  if (Array.isArray(reply)) return { paths: reply as ObjectPath[] };
  const r = reply as { paths: ObjectPath[]; backdrop?: Backdrop | null; pixels?: PixelRef | null };
  return { paths: r.paths,
    ...(r.backdrop && { backdrop: { range: r.backdrop.range, paths: r.backdrop.paths, plain: r.backdrop.plain } }),
    ...(r.pixels && { pixels: r.pixels }) };
}

// a result as the mask keeps it. a mask stored as pixels keeps its own soft
// edge, so it starts with no feather
export const aiShape = (o: Outline, ai: AiRecipe): Shape => ({
  type: "object", paths: o.paths, ai, ...(o.backdrop && { backdrop: o.backdrop }),
  ...(o.pixels && { pixels: o.pixels, feather: 0 }),
});

export const objectRecipe = (prompt: Pick<AiRecipe, "points" | "box">, inset: boolean, backdrop: boolean): AiRecipe =>
  ({ kind: "object", ...structuredClone(prompt), inset, backdrop });

// `points`: the clicks that picked the faces, none for all of them
export const faceRecipe = (parts: string[], points: [number, number][] | null, inset: boolean): AiRecipe => ({
  kind: "face", parts: [...parts], inset, backdrop: false,
  ...(points && { points: points.map(([x, y]) => [x, y, 1] as [number, number, number]) }),
});

// Depth Range: the depth at a point, give or take
export function depthBandAt(map: { width: number; height: number; data: number[] }, x: number, y: number): [number, number] {
  const i = Math.min(map.width - 1, Math.floor(x * map.width)), j = Math.min(map.height - 1, Math.floor(y * map.height));
  const d = map.data[j * map.width + i] / 255;
  return [Math.max(0, d - 0.15), Math.min(1, d + 0.15)];
}
export const DEPTH_FEATHER = 0.01;
export const depthShape = (paths: ObjectPath[], depth: [number, number], feather = DEPTH_FEATHER): Shape =>
  ({ type: "object", paths, depth, feather });

// the engine's face errors (facemask.c), and the model that is not set up
export function faceFault(e: unknown): "noFaceHere" | "tooSmall" | "noFace" | "missing" | null {
  const s = String(e);
  return s.includes("no-face-here") ? "noFaceHere" : s.includes("face-too-small") ? "tooSmall"
    : s.includes("no-face") ? "noFace" : s.includes(FACE_MODEL_MISSING) ? "missing" : null;
}

export type AiAsk =
  | { ask: "mask"; kind: string; inset: boolean; backdrop: boolean }
  | { ask: "object"; points: [number, number, number][]; box: [number, number, number, number] | null; inset: boolean; backdrop: boolean }
  | { ask: "face"; parts: string[]; points: [number, number][] | null; inset: boolean }
  | { ask: "depthMap" }
  | { ask: "depth"; range: [number, number] };

export type AiHost = {
  // never downloads
  installed(model: string): Promise<boolean>;
  run(a: AiAsk): Promise<unknown>;
  // face masks can be made here
  faces: boolean;
  // edges are traced outlines, without the stored soft mask
  traced: boolean;
};

export const modelOf = (a: AiAsk) => a.ask === "object" ? OBJECT_MODEL : a.ask === "face" ? FACE_MODEL
  : a.ask === "mask" ? AI_KINDS[a.kind as AiKind].model : DEPTH_MODEL;

// the AI commands as a host runs them. `pixels`: the engine stores the mask
// as pixels in the photo's sidecar (the window); without, it traces paths
export function runAiCommand(a: AiAsk, pixels: boolean): Promise<unknown> {
  const stored = pixels ? true : null;
  switch (a.ask) {
    case "mask": return commands.aiMask(a.kind, null, a.inset, a.backdrop ? true : null, stored);
    case "object": return commands.aiObject(a.points, a.box, a.inset, a.backdrop ? true : null, stored);
    case "face": return commands.aiFace(a.parts, a.points, a.inset, stored);
    case "depthMap": return commands.aiDepth(256);
    case "depth": return commands.aiMask("depth", a.range, null, null, null);
  }
}
